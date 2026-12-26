import { Router } from 'express';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { batchScope, learnerScope } from '../../lib/scope.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { assertManage, openRoom } from '../classroom/access.js';

/**
 * Phase 46: the class log. A catalog course carries its syllabus (ordered topics, each with the class number by which it should be done).
 * After each class the trainer ticks the topics covered, adds a note for families, a note for the team and optionally a photo. From that:
 * - the families of children marked absent get ONE "what you missed" message (WhatsApp inside the 24-hour window, else e-mail), with a
 *   make-up link when make-up classes are open;
 * - a cover trainer sees where the batch got to (coverage, next topic, the last few logs with the team notes);
 * - a batch whose held classes have passed topics it has not covered yet is flagged as behind, and its trainers are told once a week.
 */
export const BEHIND_AFTER = 2;                       // topics overdue before a batch counts as behind

// ------------------------------------------------------------------ coverage
export async function coverage(batchId: string, db?: Db) {
  const b = await queryOne(`SELECT id, org_id, name, course_id FROM batches WHERE id = $1`, [batchId], db);
  if (!b) throw notFound('Batch');
  const topics = await query(`SELECT t.id, t.position, t.title, t.objectives, t.planned_session,
        (SELECT MIN(s.starts_at) FROM class_log_topics x JOIN class_sessions s ON s.id = x.session_id WHERE x.batch_id = $2 AND x.topic_id = t.id) AS covered_on
      FROM course_topics t WHERE t.course_id = $1 AND t.deleted_at IS NULL ORDER BY t.position`, [b.course_id, batchId], db);
  const held = Number((await queryOne(`SELECT COUNT(*) AS n FROM class_sessions WHERE batch_id = $1 AND status <> 'cancelled' AND starts_at < NOW(3)`, [batchId], db))!.n);
  const logged = Number((await queryOne(`SELECT COUNT(*) AS n FROM class_logs WHERE batch_id = $1`, [batchId], db))!.n);
  const shaped = topics.map((t: any) => ({ id: t.id, position: Number(t.position), title: t.title, objectives: t.objectives, planned_session: Number(t.planned_session), covered_on: t.covered_on ?? null,
    overdue: !t.covered_on && Number(t.planned_session) <= held }));
  const covered = shaped.filter((t) => t.covered_on).length;
  const overdue = shaped.filter((t) => t.overdue);
  return {
    batch: { id: b.id, name: b.name, course_id: b.course_id }, has_syllabus: shaped.length > 0,
    held, logged, unlogged: Math.max(0, held - logged), total: shaped.length, covered, expected: shaped.filter((t) => t.planned_session <= held).length,
    behind_by: overdue.length, behind: overdue.length >= BEHIND_AFTER,
    next_topic: shaped.find((t) => !t.covered_on) ?? null, topics: shaped,
  };
}

async function recentLogs(batchId: string, n: number, team: boolean, db?: Db) {
  const logs = await query(`SELECT c.session_id, c.summary, c.staff_note, c.photo_file_id, c.logged_at, s.starts_at, s.title, u.full_name AS logged_by
      FROM class_logs c JOIN class_sessions s ON s.id = c.session_id LEFT JOIN users u ON u.id = c.logged_by WHERE c.batch_id = $1 ORDER BY s.starts_at DESC LIMIT ${Math.min(50, n)}`, [batchId], db);
  return withTopics(logs, team);
}
async function withTopics(logs: any[], team: boolean) {
  if (!logs.length) return [];
  const p = new Params();
  const ts = await query(`SELECT x.session_id, t.title FROM class_log_topics x JOIN course_topics t ON t.id = x.topic_id WHERE x.session_id IN ${p.in(logs.map((l) => l.session_id))} ORDER BY t.position`, p.values);
  return logs.map((l) => ({ session_id: l.session_id, starts_at: l.starts_at, title: l.title, summary: l.summary, has_photo: !!l.photo_file_id, logged_by: l.logged_by, logged_at: l.logged_at,
    ...(team ? { staff_note: l.staff_note, photo_file_id: l.photo_file_id } : {}),
    topics: ts.filter((t) => t.session_id === l.session_id).map((t) => t.title) }));
}

// ------------------------------------------------------------------ syllabus per course (mounted at /api/syllabus)
export const syllabusRouter = Router();
syllabusRouter.use(requireOrg);
syllabusRouter.get('/:courseId', requireAnyPerm('catalog:read', 'attendance:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const courseId = parse(uuid, req.params.courseId);
  const c = await queryOne(`SELECT id, name FROM courses WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [courseId, orgId]); if (!c) throw notFound('Course');
  const topics = await query(`SELECT id, position, title, objectives, planned_session FROM course_topics WHERE course_id = $1 AND deleted_at IS NULL ORDER BY position`, [courseId]);
  ok(res, { course: c, topics: topics.map((t: any) => ({ ...t, position: Number(t.position), planned_session: Number(t.planned_session) })) });
}));
const topicIn = z.object({ id: uuid.nullish(), title: z.string().trim().min(2, 'Name the topic.').max(200), objectives: z.string().trim().max(1000).nullish(), planned_session: z.number().int().min(1).max(500).nullish() });
/** Replace the syllabus. Topics keep their id (and so their place in old logs); removed ones are hidden, never deleted. */
syllabusRouter.put('/:courseId', requirePerm('catalog:manage'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const courseId = parse(uuid, req.params.courseId);
  const b = parse(z.object({ topics: z.array(topicIn).max(300) }), req.body);
  const out = await tx(async (db) => {
    const c = await queryOne(`SELECT id FROM courses WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL FOR UPDATE`, [courseId, orgId], db); if (!c) throw notFound('Course');
    const current = new Set((await query(`SELECT id FROM course_topics WHERE course_id = $1 AND deleted_at IS NULL`, [courseId], db)).map((r) => r.id as string));
    const keep = new Set<string>(); let added = 0;
    for (const [i, t] of b.topics.entries()) {
      const planned = t.planned_session ?? i + 1;
      if (t.id) {
        if (!current.has(t.id)) throw badRequest('One of the topics is not part of this course.', [{ field: `topics.${i}.id`, message: 'Unknown topic.' }]);
        if (keep.has(t.id)) throw badRequest('A topic appears twice.', [{ field: `topics.${i}.id`, message: 'Duplicate.' }]);
        keep.add(t.id);
        await exec(`UPDATE course_topics SET position = $2, title = $3, objectives = $4, planned_session = $5 WHERE id = $1`, [t.id, i + 1, t.title, t.objectives ?? null, planned], db);
      } else {
        await exec(`INSERT INTO course_topics (id, org_id, course_id, position, title, objectives, planned_session) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [newId(), orgId, courseId, i + 1, t.title, t.objectives ?? null, planned], db);
        added++;
      }
    }
    const removed = [...current].filter((id) => !keep.has(id));
    if (removed.length) { const p = new Params(); await exec(`UPDATE course_topics SET deleted_at = NOW(3) WHERE id IN ${p.in(removed)}`, p.values, db); }
    return { topics: b.topics.length, added, removed: removed.length };
  });
  await audit({ orgId, actor: req.user, action: 'syllabus.saved', entityType: 'course', entityId: courseId, next: out, req });
  ok(res, out);
}));

// ------------------------------------------------------------------ the log of one class (mounted at /api/classrooms)
export const classLogRouter = Router();
classLogRouter.use(requireOrg, requirePerm('attendance:read'));

async function sessionOf(batchId: string, id: string, db?: Db) {
  const s = await queryOne(`SELECT id, org_id, batch_id, title, starts_at, status FROM class_sessions WHERE id = $1 AND batch_id = $2`, [id, batchId], db);
  if (!s) throw notFound('Class');
  return s;
}

classLogRouter.get('/:batchId/sessions/:id/log', wrap(async (req, res) => {
  const room = await openRoom(req, parse(uuid, req.params.batchId)); assertManage(room);
  const s = await sessionOf(room.batch.id, parse(uuid, req.params.id));
  const log = await queryOne(`SELECT c.summary, c.staff_note, c.photo_file_id, c.logged_at, u.full_name AS logged_by FROM class_logs c LEFT JOIN users u ON u.id = c.logged_by WHERE c.session_id = $1`, [s.id]);
  const mine = new Set((await query(`SELECT topic_id FROM class_log_topics WHERE session_id = $1`, [s.id])).map((r) => r.topic_id as string));
  const cov = await coverage(room.batch.id);
  const absent = await query(`SELECT a.learner_id, l.full_name, n.channel AS sent, n.sent_at FROM attendance a JOIN learners l ON l.id = a.learner_id
      LEFT JOIN class_missed_notes n ON n.session_id = a.session_id AND n.learner_id = a.learner_id WHERE a.session_id = $1 AND a.status = 'absent' ORDER BY l.full_name`, [s.id]);
  ok(res, {
    session: { id: s.id, title: s.title, starts_at: s.starts_at, status: s.status },
    log: log ? { ...log, topic_ids: [...mine] } : null,
    topics: cov.topics.map((t) => ({ ...t, here: mine.has(t.id) })),
    coverage: { held: cov.held, total: cov.total, covered: cov.covered, behind_by: cov.behind_by, behind: cov.behind, next_topic: cov.next_topic },
    absent: absent.map((a: any) => ({ learner_id: a.learner_id, full_name: a.full_name, sent: a.sent ?? null, sent_at: a.sent_at ?? null })),
  });
}));

const logBody = z.object({
  topic_ids: z.array(uuid).max(50).default([]),
  summary: z.string().trim().max(1000).nullish(),
  staff_note: z.string().trim().max(1000).nullish(),
  photo_file_id: uuid.nullish(),
  photo_consent_checked: z.boolean().optional(),   // Phase 55: the trainer confirmed children whose families said no are not in the photo
});
classLogRouter.put('/:batchId/sessions/:id/log', wrap(async (req, res) => {
  const room = await openRoom(req, parse(uuid, req.params.batchId)); assertManage(room);
  const b = parse(logBody, req.body); const orgId = orgIdOf(req);
  if (!b.topic_ids.length && !b.summary && !b.staff_note) throw badRequest('Tick the topics covered or write what the class did.', [{ field: 'topic_ids', message: 'Nothing to save.' }]);
  const out = await tx(async (db) => {
    const s = await queryOne(`SELECT id, status, starts_at, title FROM class_sessions WHERE id = $1 AND batch_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), room.batch.id], db);
    if (!s) throw notFound('Class');
    if (s.status === 'cancelled') throw conflict('This class was cancelled, so there is nothing to log.', 'SESSION_CANCELLED');
    if (new Date(s.starts_at).getTime() > Date.now() + 3600_000) throw conflict('This class has not happened yet.', 'NOT_YET');
    const ids = [...new Set(b.topic_ids)];
    if (ids.length) {
      const p = new Params();
      const valid = await query(`SELECT id FROM course_topics WHERE course_id = ${p.add(room.batch.course_id)} AND org_id = ${p.add(orgId)} AND id IN ${p.in(ids)}`, p.values, db);
      if (valid.length !== ids.length) throw badRequest('One of the topics is not in this course\'s syllabus.', [{ field: 'topic_ids', message: 'Unknown topic.' }]);
    }
    const prev = await queryOne(`SELECT photo_file_id FROM class_logs WHERE session_id = $1 FOR UPDATE`, [s.id], db);
    if (b.photo_file_id && b.photo_file_id !== prev?.photo_file_id) {
      // Phase 55: families see class photos, so children whose families said "no photos" must not be in it
      const { batchPhotoConsent } = await import('../privacy/index.js');
      const pc = await batchPhotoConsent(orgId, room.batch.id);
      if (pc.no_photo.length && !b.photo_consent_checked) throw new AppError(409, 'PHOTO_CONSENT', `These children's families said no to photos: ${pc.no_photo.map((x) => x.full_name).join(', ')}. Make sure they are not in the photo, then confirm.`, pc.no_photo.map((x) => ({ field: 'photo_consent_checked', message: x.full_name })));
      const f = await queryOne(`SELECT id, owner_type, owner_id FROM files WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL AND mime_type LIKE 'image/%' AND upload_status = 'ready'`, [b.photo_file_id, orgId], db);
      if (!f || (f.owner_type && !(f.owner_type === 'class_log' && f.owner_id === s.id))) throw badRequest('Upload a photo first.', [{ field: 'photo_file_id', message: 'Not an uploaded photo.' }]);
      await exec(`UPDATE files SET owner_type = 'class_log', owner_id = $2 WHERE id = $1`, [f.id, s.id], db);
    }
    const photo = b.photo_file_id === undefined ? prev?.photo_file_id ?? null : b.photo_file_id;
    if (prev?.photo_file_id && prev.photo_file_id !== photo) await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1 AND owner_type = 'class_log'`, [prev.photo_file_id], db);
    await exec(`INSERT INTO class_logs (session_id, org_id, batch_id, summary, staff_note, photo_file_id, logged_by, photo_consent_checked) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
                ON DUPLICATE KEY UPDATE summary = VALUES(summary), staff_note = VALUES(staff_note), photo_file_id = VALUES(photo_file_id), logged_by = VALUES(logged_by), photo_consent_checked = IF(VALUES(photo_file_id) <=> photo_file_id, photo_consent_checked, VALUES(photo_consent_checked))`,
      [s.id, orgId, room.batch.id, b.summary ?? null, b.staff_note ?? null, photo, req.user!.id, b.photo_consent_checked ? 1 : 0], db);
    await exec(`DELETE FROM class_log_topics WHERE session_id = $1`, [s.id], db);
    if (ids.length) { const p = new Params(); await exec(`INSERT INTO class_log_topics (session_id, topic_id, batch_id) VALUES ${ids.map((t) => `(${p.add(s.id)}, ${p.add(t)}, ${p.add(room.batch.id)})`).join(', ')}`, p.values, db); }
    if (['scheduled', 'started'].includes(s.status)) await exec(`UPDATE class_sessions SET status = 'completed' WHERE id = $1`, [s.id], db);
    return { created: !prev, topics: ids.length };
  });
  await audit({ orgId, actor: req.user, action: out.created ? 'class_log.created' : 'class_log.updated', entityType: 'class_session', entityId: String(req.params.id), next: { ...out, summary: !!b.summary }, req });
  const cov = await coverage(room.batch.id);
  ok(res, { ...out, coverage: { held: cov.held, total: cov.total, covered: cov.covered, behind_by: cov.behind_by, behind: cov.behind, next_topic: cov.next_topic } });
}));

/** "What you missed": one message per absent child's family, never twice for the same class. */
classLogRouter.post('/:batchId/sessions/:id/log/missed', wrap(async (req, res) => {
  const room = await openRoom(req, parse(uuid, req.params.batchId)); assertManage(room);
  const orgId = orgIdOf(req);
  const s = await sessionOf(room.batch.id, parse(uuid, req.params.id));
  const log = await queryOne(`SELECT summary FROM class_logs WHERE session_id = $1`, [s.id]);
  if (!log) throw conflict('Save the class log first, so the message can say what was covered.', 'NO_LOG');
  const out = await sendMissed(orgId, s, room.batch.name);
  await audit({ orgId, actor: req.user, action: 'class_log.missed_sent', entityType: 'class_session', entityId: s.id, next: out, req });
  ok(res, out);
}));

export async function sendMissed(orgId: string, s: { id: string; starts_at: any; title: string | null }, batchName: string) {
  const out = { whatsapp: 0, email: 0, not_reached: 0, already: 0 };
  const org = (await queryOne(`SELECT COALESCE(brand_app_name, name) AS name, brand_color, timezone, makeup_enabled, makeup_per_month FROM organizations WHERE id = $1`, [orgId]))!;
  const log = await queryOne(`SELECT summary FROM class_logs WHERE session_id = $1`, [s.id]);
  const topics = (await query(`SELECT t.title FROM class_log_topics x JOIN course_topics t ON t.id = x.topic_id WHERE x.session_id = $1 ORDER BY t.position`, [s.id])).map((t) => t.title as string);
  const kids = await query(`SELECT l.id, l.full_name, COALESCE(pa.mobile, l.mobile) AS phone, COALESCE(pa.email, l.email) AS email, pa.id AS parent_id, pa.full_name AS parent_name,
        (n.learner_id IS NOT NULL) AS done
      FROM attendance a JOIN learners l ON l.id = a.learner_id AND l.deleted_at IS NULL
      LEFT JOIN learner_parents lp ON lp.learner_id = l.id AND lp.is_primary = TRUE LEFT JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL
      LEFT JOIN class_missed_notes n ON n.session_id = a.session_id AND n.learner_id = a.learner_id
     WHERE a.session_id = $1 AND a.status = 'absent'`, [s.id]);
  const { runWithCtx } = await import('../engage/context.js'); const { send } = await import('../bots/runtime.js');
  const { isConfigured: emailOn } = await import('../email/provider.js'); const { queueMessage } = await import('../email/outbox.js');
  const { homeUrl, makeupOptions, makeupsThisMonth } = await import('../family/routes.js');
  const day = new Date(s.starts_at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: org.timezone || 'Asia/Kolkata' });
  for (const k of kids) {
    if (Number(k.done)) { out.already++; continue; }
    let channel: 'whatsapp' | 'email' | 'none' = 'none';
    try {
      const first = String(k.full_name).split(/\s+/)[0];
      let makeup: string | null = null;
      if (org.makeup_enabled && k.parent_id && (await makeupsThisMonth(orgId, k.id, org.timezone || 'Asia/Kolkata')) < Number(org.makeup_per_month) && (await makeupOptions(orgId, k.id, s.id)).length)
        makeup = homeUrl(k.parent_id);
      const lines = [`${first} missed ${batchName} on ${day}.`,
        topics.length ? `In class we covered: ${topics.join(', ')}.` : '', log?.summary ? String(log.summary) : '',
        makeup ? `Book a make-up class here: ${makeup}` : 'Reply here and we will help them catch up.'].filter(Boolean);
      const text = lines.join('\n');
      const optedOut = k.phone ? !!(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, k.phone])) : true;
      const open = !optedOut && !!(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2 AND last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)`, [orgId, k.phone]));
      if (open && (await runWithCtx({ orgId }, () => send(k.phone, { type: 'text', text }, { orgId }))).ok) channel = 'whatsapp';
      else if (k.email && emailOn()) {
        await queueMessage({ orgId, orgName: org.name, color: org.brand_color ?? undefined, to: k.email, toName: k.parent_name ?? k.full_name, subject: `What ${first} missed in class`,
          category: 'transactional', learnerId: k.id, dedupeKey: `missed:${s.id}:${k.id}`, paragraphs: lines.slice(0, 3), button: makeup ? { label: 'Book a make-up class', url: makeup } : null } as any);
        channel = 'email';
      }
    } catch (e) { logger.warn({ err: e }, 'missed-class message not sent'); }
    if (channel === 'none') out.not_reached++; else out[channel]++;
    // Only a delivered message is recorded, so a family not reached can be tried again later (e.g. once they message the centre).
    if (channel !== 'none') await exec(`INSERT IGNORE INTO class_missed_notes (session_id, learner_id, org_id, channel) VALUES ($1,$2,$3,$4)`, [s.id, k.id, orgId, channel]);
  }
  return out;
}

/** Where the batch got to: for its trainers and a cover trainer. */
classLogRouter.get('/:batchId/coverage', wrap(async (req, res) => {
  const room = await openRoom(req, parse(uuid, req.params.batchId)); assertManage(room);
  ok(res, { ...(await coverage(room.batch.id)), recent: await recentLogs(room.batch.id, 5, true) });
}));

// ------------------------------------------------------------------ across batches, and per learner (mounted at /api/class-log)
export const classLogAdmin = Router();
classLogAdmin.use(requireOrg);

/** Active batches with a syllabus, worst first: which are behind, and how many held classes have no log yet. */
classLogAdmin.get('/batches', requirePerm('attendance:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const user = req.user!;
  const p = new Params(); const scope = batchScope(user, p, 'b');
  const rows = await query(`SELECT b.id FROM batches b WHERE b.org_id = ${p.add(orgId)} AND b.deleted_at IS NULL AND b.status = 'active' ${scope ? `AND ${scope}` : ''}
      AND EXISTS (SELECT 1 FROM course_topics t WHERE t.course_id = b.course_id AND t.deleted_at IS NULL) ORDER BY b.name LIMIT 300`, p.values);
  const out = [];
  for (const r of rows) {
    const c = await coverage(r.id);
    out.push({ batch: c.batch, held: c.held, unlogged: c.unlogged, total: c.total, covered: c.covered, expected: c.expected, behind_by: c.behind_by, behind: c.behind, next_topic: c.next_topic?.title ?? null });
  }
  out.sort((a, b) => b.behind_by - a.behind_by || b.unlogged - a.unlogged);
  ok(res, out);
}));

/** The classes of one learner's batches, with what was covered and whether they were there (staff view, Learner 360). */
classLogAdmin.get('/learners/:id', requirePerm('learner:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const p = new Params(); const scope = learnerScope(req.user!, p, 'l');
  const l = await queryOne(`SELECT l.id FROM learners l WHERE l.id = ${p.add(id)} AND l.org_id = ${p.add(orgId)} AND l.deleted_at IS NULL ${scope ? `AND ${scope}` : ''}`, p.values);
  if (!l) throw notFound('Learner');
  ok(res, await learnerLogs(id, 10, true));
}));

export async function learnerLogs(learnerId: string, n: number, team: boolean) {
  const logs = await query(`SELECT c.session_id, c.summary, c.staff_note, c.photo_file_id, c.logged_at, s.starts_at, s.title, b.name AS batch, u.full_name AS logged_by, a.status
      FROM class_logs c JOIN class_sessions s ON s.id = c.session_id JOIN batches b ON b.id = c.batch_id
      JOIN learner_batch_memberships m ON m.batch_id = c.batch_id AND m.learner_id = $1 AND s.starts_at >= m.joined_at
      LEFT JOIN attendance a ON a.session_id = c.session_id AND a.learner_id = $1 LEFT JOIN users u ON u.id = c.logged_by
     ORDER BY s.starts_at DESC LIMIT ${Math.min(30, n)}`, [learnerId]);
  const shaped = await withTopics(logs, team);
  return shaped.map((x: any, i: number) => ({ ...x, batch: logs[i].batch, my_status: logs[i].status ?? null }));
}

// ------------------------------------------------------------------ weekly "behind the syllabus" alert to the batch's trainers
export async function syllabusAlerts() {
  const batches = await query(`SELECT b.id, b.org_id, b.name FROM batches b WHERE b.deleted_at IS NULL AND b.status = 'active'
      AND EXISTS (SELECT 1 FROM course_topics t WHERE t.course_id = b.course_id AND t.deleted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM syllabus_alerts a WHERE a.batch_id = b.id AND a.alerted_at > DATE_SUB(NOW(3), INTERVAL 7 DAY)) LIMIT 2000`);
  let sent = 0;
  for (const b of batches) {
    try {
      const c = await coverage(b.id);
      if (!c.behind) continue;
      const teachers = (await query(`SELECT teacher_user_id FROM teacher_batch_memberships WHERE batch_id = $1 AND status = 'active'`, [b.id])).map((t) => t.teacher_user_id as string);
      await tx(async (db) => {
        if (teachers.length) await notifyUsers(db, { orgId: b.org_id, userIds: teachers, kind: 'syllabus.behind', title: `${b.name} is ${c.behind_by} topics behind the syllabus`,
          body: `After ${c.held} classes, ${c.covered} of ${c.total} topics are logged. Next up: ${c.next_topic?.title ?? '—'}.`, link: `/classroom/${b.id}?tab=attendance` });
        await exec(`INSERT INTO syllabus_alerts (batch_id, org_id, behind_by) VALUES ($1,$2,$3) ON DUPLICATE KEY UPDATE behind_by = VALUES(behind_by), alerted_at = NOW(3)`, [b.id, b.org_id, c.behind_by], db);
      });
      sent++;
    } catch (e) { logger.warn({ err: e }, 'syllabus alert failed'); }
  }
  return sent;
}

