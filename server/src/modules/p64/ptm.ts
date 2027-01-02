import { Router, type Request } from 'express';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { normalizeMobile } from '../../lib/phone.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { limit } from '../../middleware/limits.js';
import { zonedToUtc } from '../attendance/time.js';
import { renewalUrl } from '../demo/growtokens.js';
import { queueMessage, validEmail } from '../email/outbox.js';
import { addDays, todayIn } from '../fees/money.js';
import { p64Settings, templateOf, waSend } from './shared.js';

/**
 * Phase 64 (5): parent–teacher meetings.
 * Trainers (or admins for them) open slots; families book one from their parent home link (no login); a reminder goes out the day
 * before (WhatsApp in the 24-hour window or the chosen approved template, else e-mail); afterwards the trainer writes a progress note
 * and can suggest the next course, which is sent to the family with the renewal link. One family per slot (database constraint).
 */
export const ptmRouter = Router();   // /api/ptm
export const publicPtm = Router();   // /api/public/home/:token/ptm
ptmRouter.use(requireOrg);
const staff = requirePerm('classroom:manage');
const isAdmin = (req: Request) => !!req.user!.isSuperAdmin || req.user!.permissions.has('batch:assign_teacher') || req.user!.permissions.has('org:manage');
async function orgTz(orgId: string) { return ((await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone as string) || 'Asia/Kolkata'; }

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
ptmRouter.post('/slots', staff, limit('ptm slots', 30), wrap(async (req, res) => {
  const b = parse(z.object({
    teacher_user_id: uuid.optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), from: hhmm, to: hhmm, minutes: z.number().int().min(5).max(120).default(15),
    mode: z.enum(['in_person', 'online']).default('in_person'), location: z.string().trim().max(255).nullish(), meeting_url: z.string().trim().url().max(1000).refine((u) => u.startsWith('https://'), 'Use an https:// link.').nullish(),
  }), req.body);
  const orgId = orgIdOf(req); const tz = await orgTz(orgId);
  const teacher = b.teacher_user_id ?? req.user!.id;
  if (teacher !== req.user!.id && !isAdmin(req)) throw forbidden('You can open slots only for yourself.');
  if (!(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2 AND status = 'active' AND deleted_at IS NULL`, [teacher, orgId]))) throw badRequest('Choose a trainer of this organization.');
  if (b.date < todayIn(tz) || b.date > addDays(todayIn(tz), 120)) throw badRequest('Pick a date from today up to 4 months ahead.');
  if (b.mode === 'online' && !b.meeting_url) throw badRequest('Add the meeting link for online meetings.', [{ field: 'meeting_url', message: 'Required for online.' }]);
  const start = zonedToUtc(b.date, b.from, tz).getTime(); const end = zonedToUtc(b.date, b.to, tz).getTime();
  if (end <= start) throw badRequest('"To" must be after "from".');
  const n = Math.floor((end - start) / (b.minutes * 60_000)); if (n < 1) throw badRequest('The window is shorter than one meeting.'); if (n > 48) throw badRequest('That is more than 48 meetings. Use a shorter window.');
  let created = 0;
  for (let i = 0; i < n; i++) {
    const s = new Date(start + i * b.minutes * 60_000); const e = new Date(s.getTime() + b.minutes * 60_000);
    if (s.getTime() < Date.now()) continue;
    const r: any = await exec(`INSERT IGNORE INTO ptm_slots (id, org_id, teacher_user_id, starts_at, ends_at, mode, location, meeting_url, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [newId(), orgId, teacher, s, e, b.mode, b.location ?? null, b.meeting_url ?? null, req.user!.id]);
    created += r?.affectedRows ? 1 : 0;
  }
  await audit({ orgId, actor: req.user, action: 'ptm.slots_created', entityType: 'user', entityId: teacher, next: { date: b.date, from: b.from, to: b.to, created }, req });
  ok(res, { created, skipped: n - created }, undefined, 201);
}));

ptmRouter.get('/slots', staff, wrap(async (req, res) => {
  const q = parse(z.object({ teacher: uuid.optional(), days: z.coerce.number().int().min(1).max(120).default(30), past: z.coerce.boolean().optional() }), req.query);
  const orgId = orgIdOf(req); const p = new Params(); const w = [`s.org_id = ${p.add(orgId)}`, `s.status <> 'cancelled'`];
  const teacher = isAdmin(req) ? q.teacher : req.user!.id; if (teacher) w.push(`s.teacher_user_id = ${p.add(teacher)}`);
  w.push(q.past ? `s.starts_at BETWEEN DATE_SUB(NOW(3), INTERVAL ${p.add(q.days)} DAY) AND NOW(3)` : `s.ends_at >= DATE_SUB(NOW(3), INTERVAL 1 DAY) AND s.starts_at <= DATE_ADD(NOW(3), INTERVAL ${p.add(q.days)} DAY)`);
  const rows = await query(`SELECT s.*, u.full_name AS teacher, b.id AS booking_id, b.status AS booking_status, b.parent_note, b.progress_note, b.next_course_id, b.summary_sent_at, l.id AS learner_id, l.full_name AS learner, pa.full_name AS parent
      FROM ptm_slots s JOIN users u ON u.id = s.teacher_user_id
      LEFT JOIN ptm_bookings b ON b.slot_id = s.id AND b.status <> 'cancelled' LEFT JOIN learners l ON l.id = b.learner_id LEFT JOIN parents pa ON pa.id = b.parent_id
      WHERE ${w.join(' AND ')} ORDER BY s.starts_at LIMIT 500`, p.values);
  ok(res, rows.map((r: any) => ({ id: r.id, teacher_user_id: r.teacher_user_id, teacher: r.teacher, starts_at: r.starts_at, ends_at: r.ends_at, mode: r.mode, location: r.location, meeting_url: r.meeting_url, status: r.status,
    booking: r.booking_id ? { id: r.booking_id, status: r.booking_status, learner_id: r.learner_id, learner: r.learner, parent: r.parent, parent_note: r.parent_note, progress_note: r.progress_note, next_course_id: r.next_course_id, summary_sent: !!r.summary_sent_at } : null })));
}));

async function slotFor(req: Request, id: string) {
  const s = await queryOne(`SELECT * FROM ptm_slots WHERE id = $1 AND org_id = $2`, [id, orgIdOf(req)]); if (!s) throw notFound('Slot');
  if (s.teacher_user_id !== req.user!.id && !isAdmin(req)) throw forbidden('This is another trainer\'s slot.');
  return s;
}
ptmRouter.delete('/slots/:id', staff, wrap(async (req, res) => {
  const s = await slotFor(req, parse(uuid, req.params.id));
  const bk = await queryOne(`SELECT b.*, pa.mobile, pa.email, pa.full_name AS parent, l.full_name AS learner FROM ptm_bookings b JOIN parents pa ON pa.id = b.parent_id JOIN learners l ON l.id = b.learner_id WHERE b.slot_id = $1 AND b.status = 'booked'`, [s.id]);
  await tx(async (db) => {
    await exec(`UPDATE ptm_slots SET status = 'cancelled' WHERE id = $1`, [s.id], db);
    if (bk) await exec(`UPDATE ptm_bookings SET status = 'cancelled' WHERE id = $1`, [bk.id], db);
  });
  let told: string | null = null;
  if (bk) told = await tellFamily(s.org_id, bk, `Sorry, the parent–teacher meeting for ${bk.learner} on ${when(s.starts_at, await orgTz(s.org_id))} had to be cancelled. Please pick another time from your parent page.`, 'Meeting cancelled');
  await audit({ orgId: s.org_id, actor: req.user, action: 'ptm.slot_cancelled', entityType: 'ptm_slot', entityId: s.id, next: { had_booking: !!bk, told }, req });
  ok(res, { cancelled: true, family_told: told });
}));

/** After the meeting: attended or not, the progress note and the suggested next course; optionally sent to the family. */
ptmRouter.post('/bookings/:id/outcome', staff, limit('ptm outcome', 60), wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['done', 'no_show']), progress_note: z.string().trim().max(1500).nullish(), next_course_id: uuid.nullish(), send: z.boolean().default(false) }), req.body);
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const bk = await queryOne(`SELECT b.*, pa.mobile, pa.email, pa.full_name AS parent, l.full_name AS learner FROM ptm_bookings b JOIN parents pa ON pa.id = b.parent_id JOIN learners l ON l.id = b.learner_id WHERE b.id = $1 AND b.org_id = $2`, [id, orgId]);
  if (!bk || bk.status === 'cancelled') throw notFound('Booking');
  const s = await slotFor(req, bk.slot_id);
  if (new Date(s.starts_at).getTime() > Date.now()) throw conflict('The meeting has not started yet.', 'NOT_YET');
  const course = b.next_course_id ? await queryOne(`SELECT id, name FROM courses WHERE id = $1 AND org_id = $2`, [b.next_course_id, orgId]) : null;
  if (b.next_course_id && !course) throw badRequest('Choose a course of this organization.');
  if (b.send && b.status === 'done' && !b.progress_note) throw badRequest('Write the progress note before sending it.');
  await exec(`UPDATE ptm_bookings SET status = $2, progress_note = $3, next_course_id = $4 WHERE id = $1`, [id, b.status, b.progress_note ?? null, course?.id ?? null]);
  let sent: string | null = null;
  if (b.send && b.status === 'done' && !bk.summary_sent_at) {
    const first = String(bk.learner).split(/\s+/)[0];
    const lines = [`Thank you for meeting us about ${first}.`, `Trainer's note: ${b.progress_note}`, ...(course ? [`Suggested next step: ${course.name}. See the options here: ${renewalUrl(bk.learner_id)}`] : [])];
    sent = await tellFamily(orgId, bk, lines.join('\n\n'), `Notes from ${first}'s parent–teacher meeting`, course ? { label: 'See the next course', url: renewalUrl(bk.learner_id) } : null);
    if (sent !== 'not_sent' && sent !== 'opted_out') await exec(`UPDATE ptm_bookings SET summary_sent_at = NOW(3) WHERE id = $1`, [id]);
  }
  await audit({ orgId, actor: req.user, action: 'ptm.outcome', entityType: 'ptm_booking', entityId: id, next: { status: b.status, next_course: course?.id ?? null, sent }, req });
  ok(res, { saved: true, sent });
}));

ptmRouter.get('/settings', staff, wrap(async (req, res) => {
  const s = await p64Settings(orgIdOf(req)); ok(res, { ptm_minutes: Number(s.ptm_minutes), ptm_template_id: s.ptm_template_id ?? null });
}));
ptmRouter.put('/settings', requirePerm('org:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ ptm_minutes: z.number().int().min(5).max(120), ptm_template_id: uuid.nullish() }), req.body); const orgId = orgIdOf(req);
  if (b.ptm_template_id && !(await templateOf(orgId, b.ptm_template_id))) throw badRequest('Choose an active WhatsApp template.');
  await p64Settings(orgId); await exec(`UPDATE org_p64_settings SET ptm_minutes = $2, ptm_template_id = $3 WHERE org_id = $1`, [orgId, b.ptm_minutes, b.ptm_template_id ?? null]);
  ok(res, { saved: true });
}));

const when = (d: Date | string, tz: string) => new Date(d).toLocaleString('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** WhatsApp (session, else the chosen template with [parent, message]), else e-mail. Returns the channel used. */
async function tellFamily(orgId: string, bk: any, text: string, subject: string, button: { label: string; url: string } | null = null): Promise<string> {
  const s = await p64Settings(orgId); const tpl = await templateOf(orgId, s.ptm_template_id);
  const phone = normalizeMobile(bk.mobile);
  if (phone) {
    const how = await waSend(orgId, phone, text, tpl, [String(bk.parent ?? 'Parent').split(/\s+/)[0]!, text.replace(/\s*\n+\s*/g, ' ').slice(0, 900)], bk.parent ?? '');
    if (how === 'session' || how === 'template') return how;
    if (how === 'opted_out' && !validEmail(bk.email)) return 'opted_out';
  }
  if (validEmail(bk.email)) {
    const o = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name, brand_color FROM organizations WHERE id = $1`, [orgId]);
    const q = await queueMessage({ orgId, orgName: o?.name ?? '', color: o?.brand_color ?? undefined, to: bk.email, toName: bk.parent, learnerId: bk.learner_id, category: 'transactional', subject, paragraphs: text.split('\n\n'), button, dedupeKey: `ptm:${bk.id}:${subject}`.slice(0, 190) });
    if (q) return 'email';
  }
  return 'not_sent';
}

// ------------------------------------------------------------------ families (parent home link)
publicPtm.get('/home/:token/ptm', limit('parent home', 60), wrap(async (req, res) => {
  const { family } = await import('../family/routes.js'); const f = await family(String(req.params.token));
  const kidIds = f.kids.map((k: any) => k.id); if (!kidIds.length) return void ok(res, { slots: [], bookings: [] });
  const p = new Params();
  const slots = await query(`SELECT DISTINCT s.id, s.starts_at, s.ends_at, s.mode, s.location, u.full_name AS teacher, tbm.batch_id, bt.name AS batch, e.learner_id
      FROM ptm_slots s JOIN users u ON u.id = s.teacher_user_id
      JOIN teacher_batch_memberships tbm ON tbm.teacher_user_id = s.teacher_user_id AND tbm.status = 'active'
      JOIN batches bt ON bt.id = tbm.batch_id
      JOIN learner_batch_memberships e ON e.batch_id = tbm.batch_id AND e.status = 'active' AND e.learner_id IN ${p.in(kidIds)}
      WHERE s.org_id = ${p.add(f.org_id)} AND s.status = 'open' AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 2 HOUR) AND s.starts_at < DATE_ADD(NOW(3), INTERVAL 45 DAY)
        AND NOT EXISTS (SELECT 1 FROM ptm_bookings b WHERE b.slot_id = s.id AND b.status <> 'cancelled') ORDER BY s.starts_at LIMIT 200`, p.values);
  const p2 = new Params();
  const bookings = await query(`SELECT b.id, b.status, b.learner_id, b.progress_note, s.starts_at, s.ends_at, s.mode, s.location, s.meeting_url, u.full_name AS teacher
      FROM ptm_bookings b JOIN ptm_slots s ON s.id = b.slot_id JOIN users u ON u.id = s.teacher_user_id WHERE b.parent_id = ${p2.add(f.id)} AND b.learner_id IN ${p2.in(kidIds)} AND b.status <> 'cancelled' AND s.starts_at > DATE_SUB(NOW(3), INTERVAL 60 DAY) ORDER BY s.starts_at DESC LIMIT 20`, p2.values);
  ok(res, { slots: slots.map((s: any) => ({ id: s.id, starts_at: s.starts_at, ends_at: s.ends_at, mode: s.mode, location: s.location, teacher: s.teacher, batch: s.batch, learner_id: s.learner_id })),
    bookings: bookings.map((b: any) => ({ ...b, meeting_url: b.status === 'booked' ? b.meeting_url : null, progress_note: b.summary_sent_at || b.status === 'done' ? b.progress_note : null })) });
}));
publicPtm.post('/home/:token/ptm', limit('ptm booking', 10), wrap(async (req, res) => {
  const { family, kidOf } = await import('../family/routes.js'); const f = await family(String(req.params.token));
  const b = parse(z.object({ slot_id: uuid, learner_id: uuid, note: z.string().trim().max(500).nullish() }), req.body); const k = kidOf(f, b.learner_id);
  const s = await queryOne(`SELECT s.* FROM ptm_slots s WHERE s.id = $1 AND s.org_id = $2 AND s.status = 'open' AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 2 HOUR)`, [b.slot_id, f.org_id]);
  if (!s) throw notFound('Slot');
  const teaches = await queryOne(`SELECT 1 AS x FROM teacher_batch_memberships tbm JOIN learner_batch_memberships e ON e.batch_id = tbm.batch_id AND e.status = 'active' AND e.learner_id = $2 WHERE tbm.teacher_user_id = $1 AND tbm.status = 'active' LIMIT 1`, [s.teacher_user_id, k.id]);
  if (!teaches) throw badRequest('Pick a slot with one of your child\'s trainers.');
  if (await queryOne(`SELECT 1 AS x FROM ptm_bookings b JOIN ptm_slots s2 ON s2.id = b.slot_id WHERE b.learner_id = $1 AND b.status = 'booked' AND s2.teacher_user_id = $2 AND s2.starts_at > NOW(3)`, [k.id, s.teacher_user_id]))
    throw conflict('You already have a meeting booked with this trainer. Cancel it first to pick another time.', 'ALREADY_BOOKED');
  const id = newId();
  try {
    await tx(async (db) => {
      await exec(`INSERT INTO ptm_bookings (id, org_id, slot_id, learner_id, parent_id, parent_note) VALUES ($1,$2,$3,$4,$5,$6)`, [id, f.org_id, s.id, k.id, f.id, b.note ?? null], db);
      await exec(`UPDATE ptm_slots SET status = 'booked' WHERE id = $1`, [s.id], db);
      await notifyUsers(db, { orgId: f.org_id, userIds: [s.teacher_user_id], kind: 'ptm.booked', title: `🗓️ Parent meeting booked: ${k.full_name}`, body: `${when(s.starts_at, f.tz)}${b.note ? ` · "${b.note}"` : ''}`, link: '/ptm', learnerId: k.id });
    });
  } catch (e: any) { if (e?.errno === 1062) throw conflict('Someone just booked that slot. Please pick another.', 'TAKEN'); throw e; }
  ok(res, { id, starts_at: s.starts_at }, undefined, 201);
}));
publicPtm.delete('/home/:token/ptm/:id', limit('ptm booking', 10), wrap(async (req, res) => {
  const { family } = await import('../family/routes.js'); const f = await family(String(req.params.token));
  const bk = await queryOne(`SELECT b.*, s.starts_at, s.teacher_user_id FROM ptm_bookings b JOIN ptm_slots s ON s.id = b.slot_id WHERE b.id = $1 AND b.parent_id = $2`, [parse(uuid, req.params.id), f.id]);
  if (!bk || bk.status !== 'booked') throw notFound('Booking');
  if (new Date(bk.starts_at).getTime() < Date.now() + 3_600_000) throw conflict('The meeting is less than an hour away. Please message the centre instead.', 'TOO_LATE');
  await tx(async (db) => {
    await exec(`UPDATE ptm_bookings SET status = 'cancelled' WHERE id = $1`, [bk.id], db);
    await exec(`UPDATE ptm_slots SET status = 'open' WHERE id = $1 AND status = 'booked'`, [bk.slot_id], db);
    await notifyUsers(db, { orgId: f.org_id, userIds: [bk.teacher_user_id], kind: 'ptm.cancelled', title: 'Parent meeting cancelled by the family', body: when(bk.starts_at, f.tz), link: '/ptm', learnerId: bk.learner_id });
  });
  ok(res, { cancelled: true });
}));

/** Reminders the day before (between 2 and 26 hours ahead), once per booking. */
export async function runPtmRemindersOnce() {
  const rows = await query(`SELECT b.*, s.starts_at, s.mode, s.location, s.meeting_url, s.org_id AS sorg, u.full_name AS teacher, pa.mobile, pa.email, pa.full_name AS parent, l.full_name AS learner, o.timezone
      FROM ptm_bookings b JOIN ptm_slots s ON s.id = b.slot_id JOIN users u ON u.id = s.teacher_user_id JOIN parents pa ON pa.id = b.parent_id JOIN learners l ON l.id = b.learner_id JOIN organizations o ON o.id = b.org_id
      WHERE b.status = 'booked' AND b.reminded_at IS NULL AND s.starts_at BETWEEN DATE_ADD(NOW(3), INTERVAL 2 HOUR) AND DATE_ADD(NOW(3), INTERVAL 26 HOUR) LIMIT 50`);
  let sent = 0;
  for (const r of rows) {
    const claim: any = await exec(`UPDATE ptm_bookings SET reminded_at = NOW(3) WHERE id = $1 AND reminded_at IS NULL`, [r.id]); if (!claim?.affectedRows) continue;
    try {
      const where = r.mode === 'online' ? `online: ${r.meeting_url}` : r.location ? `at ${r.location}` : 'at the centre';
      const how = await tellFamily(r.org_id, r, `Reminder: your parent–teacher meeting with ${r.teacher} about ${String(r.learner).split(/\s+/)[0]} is on ${when(r.starts_at, r.timezone || 'Asia/Kolkata')}, ${where}.`, 'Parent–teacher meeting reminder');
      if (how !== 'not_sent' && how !== 'opted_out') sent++;
    } catch (e) { logger.warn({ err: (e as Error)?.message }, 'ptm reminder failed'); }
  }
  return { sent };
}
