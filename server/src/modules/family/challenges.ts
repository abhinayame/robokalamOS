import { Router } from 'express';
import { z } from 'zod';
import { Params, exec, newId, pool, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { tr } from '../../lib/familyLang.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { ownsNumber } from '../../lib/phone.js';
import { batchScope } from '../../lib/scope.js';
import { recordActivity } from '../../lib/timeline.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { assertManage, openRoom } from '../classroom/access.js';
import { ALLOWED, VIDEO, withBytes } from '../files/store.js';
import { addXp } from '../gamification/xp.js';
import { familyOf, reachFamily } from './reach.js';

/**
 * Phase 48: build-at-home challenges. A trainer sets a small thing to build between classes; the families of the batch get it
 * (WhatsApp inside the open window, else e-mail, with a link to their family page). The child sends a photo or a short video
 * back on WhatsApp or uploads it on the family page; the trainer approves it with one tap and the child gets the challenge's XP
 * through the normal points ledger (once per entry, never twice). "Not yet" sends the trainer's note back so they can try again.
 */
const GRACE_DAYS = 3;          // entries are still taken a few days after the due date
const MAX_UPLOAD = 16 * 1024 * 1024;
const first = (n: unknown) => String(n ?? '').split(/\s+/)[0] ?? '';
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

// ------------------------------------------------------------------ staff (mounted at /api/challenges)
export const challengesRouter = Router();
challengesRouter.use(requireOrg, requirePerm('classroom:manage'));

const body = z.object({
  batch_id: uuid, title: z.string().trim().min(3, 'Name the challenge.').max(120), brief: z.string().trim().min(10, 'Say what to build (a sentence or two).').max(1000),
  xp: z.number().int().min(0).max(500).default(30), due_date: dateStr,
});
const shape = (r: any) => ({ id: r.id, batch_id: r.batch_id, batch: r.batch, title: r.title, brief: r.brief, xp: Number(r.xp), due_date: String(r.due_date).slice(0, 10), status: r.status, created_at: r.created_at, sent_at: r.sent_at,
  members: Number(r.members ?? 0), told: Number(r.told ?? 0), entries: Number(r.entries ?? 0), waiting: Number(r.waiting ?? 0), approved: Number(r.approved ?? 0) });
const COUNTS = `(SELECT COUNT(*) FROM learner_batch_memberships m WHERE m.batch_id = c.batch_id AND m.status = 'active') AS members,
  (SELECT COUNT(*) FROM challenge_sends s WHERE s.challenge_id = c.id) AS told,
  (SELECT COUNT(*) FROM challenge_entries e WHERE e.challenge_id = c.id) AS entries,
  (SELECT COUNT(*) FROM challenge_entries e WHERE e.challenge_id = c.id AND e.status = 'pending') AS waiting,
  (SELECT COUNT(*) FROM challenge_entries e WHERE e.challenge_id = c.id AND e.status = 'approved') AS approved`;

async function ownChallenge(req: any, id: string) {
  const c = await queryOne(`SELECT c.*, b.name AS batch FROM challenges c JOIN batches b ON b.id = c.batch_id WHERE c.id = $1 AND c.org_id = $2`, [id, orgIdOf(req)]);
  if (!c) throw notFound('Challenge');
  assertManage(await openRoom(req, c.batch_id).catch(() => { throw notFound('Challenge'); }));
  return c;
}

challengesRouter.get('/', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const p = new Params(); const sc = batchScope(req.user!, p, 'b');
  const batchId = req.query.batch_id ? parse(uuid, req.query.batch_id) : null;
  const rows = await query(`SELECT c.*, b.name AS batch, ${COUNTS} FROM challenges c JOIN batches b ON b.id = c.batch_id AND b.deleted_at IS NULL
     WHERE c.org_id = ${p.add(orgId)} ${batchId ? `AND c.batch_id = ${p.add(batchId)}` : ''} ${sc ? `AND ${sc}` : ''} ORDER BY c.status = 'closed', c.created_at DESC LIMIT 100`, p.values);
  const bp = new Params(); const bsc = batchScope(req.user!, bp, 'b');
  const batches = await query(`SELECT b.id, b.name FROM batches b WHERE b.org_id = ${bp.add(orgId)} AND b.deleted_at IS NULL AND b.status = 'active' ${bsc ? `AND ${bsc}` : ''} ORDER BY b.name LIMIT 300`, bp.values);
  ok(res, { challenges: rows.map(shape), batches });
}));

challengesRouter.post('/', limit('challenge', 60), wrap(async (req, res) => {
  const b = parse(body, req.body); const orgId = orgIdOf(req);
  assertManage(await openRoom(req, b.batch_id));
  const id = newId();
  await exec(`INSERT INTO challenges (id, org_id, batch_id, title, brief, xp, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, orgId, b.batch_id, b.title, b.brief, b.xp, b.due_date, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'challenge.created', entityType: 'challenge', entityId: id, next: b, req });
  ok(res, { id }, undefined, 201);
}));

challengesRouter.put('/:id', limit('challenge', 60), wrap(async (req, res) => {
  const c = await ownChallenge(req, parse(uuid, req.params.id)); const b = parse(body.omit({ batch_id: true }), req.body);
  if (c.status !== 'draft') throw conflict('This challenge has gone out to families, so it can no longer be changed. Close it and set a new one.', 'ALREADY_SENT');
  await exec(`UPDATE challenges SET title = $2, brief = $3, xp = $4, due_date = $5 WHERE id = $1`, [c.id, b.title, b.brief, b.xp, b.due_date]);
  await audit({ orgId: c.org_id, actor: req.user, action: 'challenge.updated', entityType: 'challenge', entityId: c.id, previous: { title: c.title }, next: b, req });
  ok(res, { saved: true });
}));

challengesRouter.delete('/:id', wrap(async (req, res) => {
  const c = await ownChallenge(req, parse(uuid, req.params.id));
  if (c.status !== 'draft') throw conflict('Only a challenge that has not gone out can be deleted. Close it instead.', 'ALREADY_SENT');
  await exec(`DELETE FROM challenges WHERE id = $1 AND status = 'draft'`, [c.id]);
  await audit({ orgId: c.org_id, actor: req.user, action: 'challenge.deleted', entityType: 'challenge', entityId: c.id, previous: { title: c.title }, req });
  ok(res, { deleted: true });
}));

challengesRouter.post('/:id/close', wrap(async (req, res) => {
  const c = await ownChallenge(req, parse(uuid, req.params.id));
  await exec(`UPDATE challenges SET status = 'closed' WHERE id = $1`, [c.id]);
  await audit({ orgId: c.org_id, actor: req.user, action: 'challenge.closed', entityType: 'challenge', entityId: c.id, req });
  ok(res, { closed: true });
}));

/** Send to every child of the batch not told yet. Pressing it again later reaches families who could not be reached before. */
challengesRouter.post('/:id/send', limit('challenge send', 20), wrap(async (req, res) => {
  const c = await ownChallenge(req, parse(uuid, req.params.id));
  if (c.status === 'closed') throw conflict('This challenge is closed.', 'CLOSED');
  ok(res, await sendChallenge(c, req.user!.id, req.user!.fullName ?? ''));
  await audit({ orgId: c.org_id, actor: req.user, action: 'challenge.sent', entityType: 'challenge', entityId: c.id, req });
}));

export async function sendChallenge(c: any, userId: string, trainerName: string) {
  const out = { whatsapp: 0, email: 0, not_reached: 0, already: 0 };
  const { homeUrl } = await import('./routes.js');
  const kids = await query(`SELECT l.id, (s.learner_id IS NOT NULL) AS told FROM learner_batch_memberships m JOIN learners l ON l.id = m.learner_id AND l.deleted_at IS NULL
      LEFT JOIN challenge_sends s ON s.challenge_id = $2 AND s.learner_id = l.id WHERE m.batch_id = $1 AND m.status = 'active' ORDER BY l.full_name`, [c.batch_id, c.id]);
  const due = new Date(`${String(c.due_date).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const trainer = first(trainerName) || 'Your trainer';
  for (const k of kids) {
    if (Number(k.told)) { out.already++; continue; }
    const f = await familyOf(c.org_id, k.id); if (!f) continue;
    const t = (s: string, v?: Record<string, string | number>) => tr(f.lang, s, v);
    const url = f.parentId ? homeUrl(f.parentId) : null;
    const head = t('🛠️ Build-at-home challenge for {child}: {title}', { child: f.first, title: c.title });
    const how = url ? t('Do it by {due}. Send a photo or a short video of it here on WhatsApp, or on your family page: {url}', { due, url }) : '';
    const xp = Number(c.xp) ? t('{trainer} will check it and {child} earns {xp} XP.', { trainer, child: f.first, xp: Number(c.xp) }) : '';
    const channel = await reachFamily(c.org_id, f, { text: [head, String(c.brief), how, xp].filter(Boolean).join('\n'), subject: t('Build-at-home challenge: {title}', { title: c.title }),
      paragraphs: [head, String(c.brief), how.replace(/:\s*\S+$/, '.'), xp].filter(Boolean), button: url ? { label: t('Open the family page'), url } : null, dedupeKey: `challenge:${c.id}:${k.id}` });
    if (channel === 'none') { out.not_reached++; continue; }
    out[channel]++;
    await exec(`INSERT IGNORE INTO challenge_sends (challenge_id, learner_id, channel) VALUES ($1,$2,$3)`, [c.id, k.id, channel]);
  }
  await exec(`UPDATE challenges SET status = 'sent', sent_at = COALESCE(sent_at, NOW(3)) WHERE id = $1 AND status = 'draft'`, [c.id]);
  return out;
}

const ENTRY = `SELECT e.id, e.challenge_id, e.learner_id, e.kind, e.caption, e.status, e.note, e.xp_awarded, e.source, e.created_at, e.updated_at, e.decided_at, u.full_name AS decided_by,
    c.title, c.xp, c.batch_id, b.name AS batch, l.full_name AS learner FROM challenge_entries e JOIN challenges c ON c.id = e.challenge_id JOIN batches b ON b.id = c.batch_id
    JOIN learners l ON l.id = e.learner_id LEFT JOIN users u ON u.id = e.decided_by`;

challengesRouter.get('/entries', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const st = parse(z.enum(['pending', 'approved', 'returned', 'all']).default('pending'), req.query.status);
  const p = new Params(); const sc = batchScope(req.user!, p, 'b');
  const cid = req.query.challenge_id ? parse(uuid, req.query.challenge_id) : null;
  const rows = await query(`${ENTRY} WHERE e.org_id = ${p.add(orgId)} ${st === 'all' ? '' : `AND e.status = ${p.add(st)}`} ${cid ? `AND e.challenge_id = ${p.add(cid)}` : ''} ${sc ? `AND ${sc}` : ''}
    ORDER BY e.status = 'pending' DESC, e.updated_at ${st === 'pending' ? 'ASC' : 'DESC'} LIMIT 200`, p.values);
  ok(res, rows.map((r) => ({ ...r, xp: Number(r.xp), xp_awarded: Number(r.xp_awarded) })));
}));

async function ownEntry(req: any, id: string) {
  const e = await queryOne(`${ENTRY} WHERE e.id = $1 AND e.org_id = $2`, [id, orgIdOf(req)]);
  if (!e) throw notFound('Entry');
  assertManage(await openRoom(req, e.batch_id).catch(() => { throw notFound('Entry'); }));
  return e;
}

challengesRouter.get('/entries/:id/media', wrap(async (req, res) => {
  const e = await ownEntry(req, parse(uuid, req.params.id));
  const m = await withBytes(await queryOne(`SELECT w.mime_type, w.data, w.storage_key FROM challenge_entries e JOIN wa_media w ON w.id = e.media_id WHERE e.id = $1`, [e.id]));
  if (!m?.data) throw notFound('Photo');
  res.setHeader('Content-Type', m.mime_type); res.setHeader('Cache-Control', 'private, max-age=300'); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(m.data);
}));

/** One tap: approve (gives the XP once) or "not yet" with a word for the family. */
challengesRouter.post('/entries/:id/decide', limit('challenge decide', 300), wrap(async (req, res) => {
  const e = await ownEntry(req, parse(uuid, req.params.id));
  const b = parse(z.object({ status: z.enum(['approved', 'returned']), note: z.string().trim().max(300).nullish() }), req.body);
  if (b.status === 'returned' && !b.note) throw badRequest('Tell the child what to change.', [{ field: 'note', message: 'This is required.' }]);
  if (e.status === 'approved') throw conflict('This one is already approved.', 'ALREADY_APPROVED');
  const xp = b.status === 'approved' ? Number(e.xp) : 0;
  await tx(async (db) => {
    const r = await exec(`UPDATE challenge_entries SET status = $2, note = $3, decided_by = $4, decided_at = NOW(3) WHERE id = $1 AND status <> 'approved'`, [e.id, b.status, b.note ?? null, req.user!.id], db);
    if (!Number(r.affectedRows)) throw conflict('This one is already approved.', 'ALREADY_APPROVED');
    if (xp && await addXp(db, { orgId: orgIdOf(req), learnerId: e.learner_id, batchId: e.batch_id, points: xp, reason: `Build-at-home challenge: ${e.title}`, sourceType: 'challenge', sourceId: e.id, userId: req.user!.id, dedupeKey: `challenge:${e.id}` } as any))
      await exec(`UPDATE challenge_entries SET xp_awarded = $2 WHERE id = $1`, [e.id, xp], db);
    else if (b.status === 'approved') await recordActivity(db, { orgId: orgIdOf(req), learnerId: e.learner_id, batchId: e.batch_id, type: 'challenge.approved', title: `🛠️ Build-at-home challenge done: ${e.title}`, actorUserId: req.user!.id });
    await audit({ orgId: orgIdOf(req), actor: req.user, action: `challenge.entry_${b.status}`, entityType: 'challenge_entry', entityId: e.id, previous: { status: e.status }, next: { status: b.status, xp }, req }, db);
  });
  // tell the family (WhatsApp inside the window, else e-mail); the decision stands whether or not they are reached
  const f = await familyOf(orgIdOf(req), e.learner_id);
  let told: string = 'none';
  if (f) {
    const t = (s: string, v?: Record<string, string | number>) => tr(f.lang, s, v); const trainer = first(req.user!.fullName ?? '') || 'Your trainer';
    const text = b.status === 'approved' ? [t('⭐ {trainer} approved {child}\'s "{title}"! +{xp} XP.', { trainer, child: f.first, title: e.title, xp }), b.note ?? ''].filter(Boolean).join(' ')
      : t('{trainer} looked at {child}\'s "{title}": {note} Send a new photo or video when it is ready.', { trainer, child: f.first, title: e.title, note: b.note ?? '' });
    told = await reachFamily(orgIdOf(req), f, { text, subject: t('Build-at-home challenge: {title}', { title: e.title }), paragraphs: [text], dedupeKey: `challenge-decide:${e.id}:${b.status}:${Date.now()}` });
  }
  ok(res, { status: b.status, xp_awarded: xp, family_told: told });
}));

// ------------------------------------------------------------------ what the family sends back
/** Open challenges of a child: sent, within the grace days after the due date, not approved yet. */
export async function openFor(orgId: string, learnerId: string) {
  return query(`SELECT c.id, c.title, c.brief, c.xp, c.due_date, e.status AS entry_status, e.note AS entry_note, e.updated_at AS entry_at FROM challenges c
      JOIN learner_batch_memberships m ON m.batch_id = c.batch_id AND m.learner_id = $2 AND m.status = 'active'
      LEFT JOIN challenge_entries e ON e.challenge_id = c.id AND e.learner_id = $2
     WHERE c.org_id = $1 AND c.status = 'sent' AND c.due_date >= DATE_SUB(CURDATE(), INTERVAL ${GRACE_DAYS} DAY) ORDER BY c.sent_at DESC LIMIT 5`, [orgId, learnerId]);
}

async function keepEntry(orgId: string, challengeId: string, learnerId: string, mediaId: string, kind: 'image' | 'video', caption: string | null, source: 'whatsapp' | 'family_page') {
  const r = await exec(`INSERT INTO challenge_entries (id, org_id, challenge_id, learner_id, source, media_id, kind, caption) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON DUPLICATE KEY UPDATE source = IF(status = 'approved', source, VALUES(source)), media_id = IF(status = 'approved', media_id, VALUES(media_id)), kind = IF(status = 'approved', kind, VALUES(kind)),
        caption = IF(status = 'approved', caption, VALUES(caption)), note = IF(status = 'approved', note, NULL), status = IF(status = 'approved', status, 'pending')`,
    [newId(), orgId, challengeId, learnerId, source, mediaId, kind, caption ? caption.slice(0, 500) : null]);
  const c = await queryOne(`SELECT c.title, c.batch_id, l.full_name FROM challenges c JOIN learners l ON l.id = $2 WHERE c.id = $1`, [challengeId, learnerId]);
  const trainers = (await query(`SELECT teacher_user_id FROM teacher_batch_memberships WHERE batch_id = $1 AND status = 'active'`, [c!.batch_id])).map((t) => t.teacher_user_id as string);
  if (trainers.length) await notifyUsers(pool, { orgId, userIds: trainers, kind: 'challenge.entry', title: `🛠️ ${first(c!.full_name)} sent "${c!.title}"`, body: kind === 'video' ? 'A video to check' : 'A photo to check', link: '/family?tab=challenges', learnerId }).catch(() => undefined);
  return { changed: Number(r.affectedRows) > 0, title: c!.title as string };
}

/**
 * A photo or video arriving on WhatsApp from a family with an open challenge becomes the child's entry. Returns the reply
 * (in the family's language) or null when it is not a challenge entry (a payment screenshot, or no open challenge).
 */
export async function takeEntry(orgId: string, phone: string, caption: string, mediaId: string, kind: string): Promise<string | null> {
  if (kind !== 'image' && kind !== 'video') return null;
  const { saysPaid } = await import('../demo/paycheck.js'); if (saysPaid(caption)) return null;
  const stored = await queryOne(`SELECT status FROM wa_media WHERE id = $1 AND org_id = $2`, [mediaId, orgId]); if (stored?.status === 'too_big') return null;
  const kids = await query(`SELECT l.id, l.full_name FROM learners l WHERE l.org_id = $1 AND l.deleted_at IS NULL AND ${ownsNumber('$2')} LIMIT 8`, [orgId, phone]);
  const open: { learner: any; c: any }[] = [];
  for (const k of kids) for (const c of await openFor(orgId, k.id)) if (c.entry_status !== 'approved') open.push({ learner: k, c });
  if (!open.length) return null;
  const words = String(caption ?? '').toLowerCase();
  const pick = open.find((o) => words.includes(first(o.learner.full_name).toLowerCase()) && first(o.learner.full_name).length > 1) ?? open[0]!;
  const r = await keepEntry(orgId, pick.c.id, pick.learner.id, mediaId, kind, caption?.trim() || null, 'whatsapp');
  const f = await familyOf(orgId, pick.learner.id);
  const trainer = await queryOne(`SELECT u.full_name FROM challenges c JOIN users u ON u.id = c.created_by WHERE c.id = $1`, [pick.c.id]);
  return tr(f?.lang ?? 'en', 'Got it! 🎉 {trainer} will look at {child}\'s "{title}" soon.', { trainer: first(trainer?.full_name) || 'Your trainer', child: first(pick.learner.full_name), title: r.title });
}

/** The family page upload: a photo (JPG / PNG / WebP) or a short video (MP4 / MOV / WebM / 3GP), checked from its bytes. */
export async function uploadEntry(orgId: string, learnerId: string, challengeId: string, phone: string | null, buf: Buffer, caption: string | null) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw badRequest('Choose a photo or a video.');
  if (buf.length > MAX_UPLOAD) throw badRequest('That file is too big. Send a video shorter than a minute, or a photo.');
  const c = (await openFor(orgId, learnerId)).find((x) => x.id === challengeId);
  if (!c) throw notFound('Challenge');
  if (c.entry_status === 'approved') throw conflict('This challenge is already approved. Well done!', 'ALREADY_APPROVED');
  const img = Object.values(ALLOWED).find((a) => a.kind === 'image' && a.mime !== 'image/gif' && a.magic(buf));
  const vid = img ? null : [...Object.values(VIDEO), { mime: 'video/3gpp', magic: (b: Buffer) => b.subarray(4, 8).toString('latin1') === 'ftyp' && b.subarray(8, 11).toString('latin1') === '3gp' }].find((v) => v.magic(buf));
  if (!img && !vid) throw badRequest('Send a photo (JPG, PNG or WebP) or a video (MP4 or MOV).');
  const mime = (img ?? vid)!.mime; const kind = img ? 'image' : 'video';
  const id = newId(); const { placeBytes } = await import('../files/store.js');
  let at: { data: Buffer | null; storage: string; storage_key: string | null } = { data: buf, storage: 'db', storage_key: null };
  try { at = await placeBytes(orgId, 'wa_media', id, buf, mime); } catch (e) { logger.warn({ err: e }, 'bucket unreachable, kept in the database'); }
  await exec(`INSERT INTO wa_media (id, org_id, phone, kind, mime_type, size_bytes, file_name, data, storage, storage_key, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'stored')`,
    [id, orgId, phone ?? 'family-page', kind, mime, buf.length, `challenge.${mime.split('/')[1]}`, at.data, at.storage, at.storage_key]);
  await keepEntry(orgId, challengeId, learnerId, id, kind, caption, 'family_page');
  return { kind };
}
