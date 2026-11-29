import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';

/**
 * Phase 27: recurring demo availability. A rule says "on these weekdays, from this time to that time, sessions of N minutes";
 * the generator opens those slots for the coming days (and keeps them topped up). Admins set rules for anyone; a teacher
 * with demo:host sets their own. Slots that already have bookings are never changed or removed.
 */
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = 86_400_000;

/** UTC instant of a wall-clock time in a time zone (handles any fixed or DST zone by checking the offset twice). */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number); const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!, hh!, mm!);
  const off = (t: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).map((x) => [x.type, x.value])); return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!) - t; };
  let t = guess - off(guess); t = guess - off(t);
  return new Date(t);
}
const localDate = (t: number, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(t));
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const toMin = (t: string) => { const [h, m] = String(t).slice(0, 5).split(':').map(Number); return h! * 60 + m!; };
const fromMin = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

/** The session start times one rule gives on one day (local "HH:MM"). */
export function timesFor(rule: { start_time: string; end_time: string; slot_minutes: number; gap_minutes: number }) {
  const out: string[] = []; const end = toMin(rule.end_time); const step = Number(rule.slot_minutes) + Number(rule.gap_minutes);
  for (let t = toMin(rule.start_time); t + Number(rule.slot_minutes) <= end; t += step) out.push(fromMin(t));
  return out;
}

/** Open the slots of one rule (or of every active rule). Safe to repeat: existing slots are skipped. Returns how many were made. */
export async function generateSlots(ruleId?: string) {
  const rules = await query(`SELECT a.*, o.timezone FROM demo_availability a JOIN organizations o ON o.id = a.org_id AND o.status = 'active' WHERE a.active = TRUE ${ruleId ? 'AND a.id = $1' : ''}`, ruleId ? [ruleId] : []);
  let made = 0;
  for (const r of rules) {
    try {
      const tz = r.timezone || 'Asia/Kolkata'; const days = String(r.days).split(',').map(Number);
      const skips = new Set<string>((typeof r.skip_dates === 'string' ? JSON.parse(r.skip_dates) : r.skip_dates) ?? []);
      const from = r.valid_from ? String(r.valid_from).slice(0, 10) : null; const until = r.valid_until ? String(r.valid_until).slice(0, 10) : null;
      for (let i = 0; i <= Number(r.horizon_days); i++) {
        const date = localDate(Date.now() + i * DAY, tz);
        if (!days.includes(weekday(date)) || skips.has(date) || (from && date < from) || (until && date > until)) continue;
        for (const t of timesFor(r)) {
          const start = zonedToUtc(date, t, tz);
          if (start.getTime() < Date.now() + 60 * 60_000) continue;                       // never open a slot that starts within the hour
          const end = new Date(start.getTime() + Number(r.slot_minutes) * 60_000);
          if (r.host_user_id && await queryOne(`SELECT 1 FROM demo_slots WHERE org_id = $1 AND host_user_id = $2 AND status = 'open' AND starts_at < $4 AND ends_at > $3 AND (availability_id IS NULL OR availability_id <> $5) LIMIT 1`, [r.org_id, r.host_user_id, start, end, r.id])) continue;   // the teacher is busy then
          if (r.host_user_id && await queryOne(`SELECT 1 FROM class_sessions cs JOIN teacher_batch_memberships t ON t.batch_id = cs.batch_id AND t.teacher_user_id = $1 AND t.status = 'active'
              WHERE cs.status IN ('scheduled','started') AND cs.starts_at < $3 AND COALESCE(cs.ends_at, DATE_ADD(cs.starts_at, INTERVAL 1 HOUR)) > $2 LIMIT 1`, [r.host_user_id, start, end])) continue;   // or teaching a class
          const res = await exec(`INSERT IGNORE INTO demo_slots (id, org_id, branch_id, course_id, title, starts_at, ends_at, capacity, meeting_url, location, host_user_id, created_by, price_paise, grade_min, grade_max, availability_id)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
            [newId(), r.org_id, r.branch_id, r.course_id, r.title, start, end, r.capacity, r.meeting_url, r.location, r.host_user_id, r.created_by, r.price_paise, r.grade_min, r.grade_max, r.id]);
          made += res.affectedRows;
        }
      }
    } catch (e) { logger.error({ err: e, rule: r.id }, 'demo availability: could not open slots'); }
  }
  return made;
}
/** Remove a rule's future slots that nobody booked or waits for (before a change, or when the rule is switched off). */
async function clearOpenSlots(db: Db, ruleId: string) {
  const r = await exec(`DELETE s FROM demo_slots s WHERE s.availability_id = $1 AND s.starts_at > NOW(3)
      AND NOT EXISTS (SELECT 1 FROM demo_bookings b WHERE b.slot_id = s.id) AND NOT EXISTS (SELECT 1 FROM demo_waitlist w WHERE w.slot_id = s.id)`, [ruleId], db);
  return r.affectedRows;
}

let lastRun = 0;
/** Called by the demo worker every minute; tops slots up at most every 30 minutes. */
export async function runAvailabilityOnce(force = false) {
  if (!force && Date.now() - lastRun < 30 * 60_000) return 0;
  lastRun = Date.now();
  return generateSlots();
}

// ------------------------------------------------------------------ staff and teachers (mounted at /api/demo)
export const staffAvail = Router();
staffAvail.use(requireOrg);
const canAll = (req: any) => req.user.isSuperAdmin || req.user.permissions.has('crm:manage');

const ruleBody = z.object({
  title: z.string().trim().min(2).max(120).default('Build Your First Robot'),
  days: z.array(z.number().int().min(0).max(6)).min(1, 'Pick at least one day.').max(7),
  start_time: z.string().regex(HHMM, 'Use HH:MM.'), end_time: z.string().regex(HHMM, 'Use HH:MM.'),
  slot_minutes: z.number().int().min(15).max(480).default(60), gap_minutes: z.number().int().min(0).max(240).default(0),
  capacity: z.number().int().min(1).max(500).default(10), price: z.number().min(0).max(100000).optional(),
  grade_min: z.number().int().min(1).max(12).nullish(), grade_max: z.number().int().min(1).max(12).nullish(),
  location: z.string().trim().max(200).nullish(), meeting_url: z.string().trim().max(500).url().refine((u) => /^https:\/\//i.test(u), 'Use an https:// link.').nullish().or(z.literal('').transform(() => null)),
  branch_id: uuid.nullish(), course_id: uuid.nullish(), host_user_id: uuid.nullish(),
  horizon_days: z.number().int().min(1).max(60).default(14),
  valid_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), valid_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  skip_dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(200).default([]), active: z.boolean().default(true),
}).refine((b) => toMin(b.end_time) - toMin(b.start_time) >= b.slot_minutes, { message: 'The hours must fit at least one session.', path: ['end_time'] })
  .refine((b) => !b.grade_min || !b.grade_max || b.grade_max >= b.grade_min, { message: 'Check the grades.', path: ['grade_max'] })
  .refine((b) => !b.valid_from || !b.valid_until || b.valid_until >= b.valid_from, { message: 'The end date is before the start date.', path: ['valid_until'] });

async function checkRefs(orgId: string, b: { branch_id?: string | null; course_id?: string | null; host_user_id?: string | null }) {
  if (b.branch_id && !(await queryOne(`SELECT 1 FROM branches WHERE id = $1 AND org_id = $2`, [b.branch_id, orgId]))) throw notFound('Branch');
  if (b.course_id && !(await queryOne(`SELECT 1 FROM courses WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.course_id, orgId]))) throw notFound('Course');
  if (b.host_user_id && !(await queryOne(`SELECT 1 FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL AND status = 'active'`, [b.host_user_id, orgId]))) throw notFound('Teacher');
}
const shape = (r: any) => ({ ...r, days: String(r.days).split(',').map(Number), start_time: String(r.start_time).slice(0, 5), end_time: String(r.end_time).slice(0, 5), price: Number(r.price_paise) / 100, active: !!r.active,
  skip_dates: (typeof r.skip_dates === 'string' ? JSON.parse(r.skip_dates) : r.skip_dates) ?? [], valid_from: r.valid_from ? String(r.valid_from).slice(0, 10) : null, valid_until: r.valid_until ? String(r.valid_until).slice(0, 10) : null, sessions_per_day: timesFor(r).length });

staffAvail.get('/availability', requireAnyPerm('crm:read', 'demo:host'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const all = canAll(req) || req.user!.permissions.has('crm:read');
  const rows = await query(`SELECT a.*, u.full_name AS host_name,
      (SELECT COUNT(*) FROM demo_slots s WHERE s.availability_id = a.id AND s.starts_at > NOW(3) AND s.status = 'open') AS open_slots,
      (SELECT COUNT(*) FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE s.availability_id = a.id AND s.starts_at > NOW(3) AND b.status IN ('pending_payment','booked')) AS upcoming_bookings
    FROM demo_availability a LEFT JOIN users u ON u.id = a.host_user_id WHERE a.org_id = $1 ${all ? '' : 'AND a.host_user_id = $2'} ORDER BY a.active DESC, a.created_at`, all ? [orgId] : [orgId, req.user!.id]);
  const o = await queryOne(`SELECT demo_default_price_paise, timezone FROM organizations WHERE id = $1`, [orgId]);
  const hosts = canAll(req) ? await query(`SELECT DISTINCT u.id, u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'demo:host'
      WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL ORDER BY u.full_name`, [orgId]) : [{ id: req.user!.id, full_name: req.user!.fullName }];
  ok(res, { rules: rows.map((r) => ({ ...shape(r), open_slots: Number(r.open_slots), upcoming_bookings: Number(r.upcoming_bookings) })), default_price: Number(o?.demo_default_price_paise ?? 0) / 100, timezone: o?.timezone ?? 'Asia/Kolkata', hosts, can_manage_all: canAll(req), me: req.user!.id });
}));

async function saveRule(req: any, id: string | null) {
  const orgId = orgIdOf(req); const b = parse(ruleBody, req.body);
  if (!canAll(req)) {
    if (!req.user.permissions.has('demo:host')) throw forbidden('You cannot set demo hours.');
    if (b.host_user_id && b.host_user_id !== req.user.id) throw forbidden('You can set only your own hours.');
    b.host_user_id = req.user.id;
  }
  await checkRefs(orgId, b);
  const o = await queryOne(`SELECT demo_default_price_paise FROM organizations WHERE id = $1`, [orgId]);
  const price = b.price === undefined ? Number(o?.demo_default_price_paise ?? 0) : Math.round(b.price * 100);
  const vals = [orgId, b.host_user_id ?? null, b.title, [...new Set(b.days)].sort().join(','), b.start_time, b.end_time, b.slot_minutes, b.gap_minutes, b.capacity, price, b.grade_min ?? null, b.grade_max ?? null, b.location ?? null, b.meeting_url ?? null, b.branch_id ?? null, b.course_id ?? null, b.horizon_days, b.valid_from ?? null, b.valid_until ?? null, JSON.stringify([...new Set(b.skip_dates)].sort()), b.active];
  const out = await tx(async (db) => {
    let ruleId = id;
    if (!ruleId) {
      ruleId = newId();
      await exec(`INSERT INTO demo_availability (org_id, host_user_id, title, days, start_time, end_time, slot_minutes, gap_minutes, capacity, price_paise, grade_min, grade_max, location, meeting_url, branch_id, course_id, horizon_days, valid_from, valid_until, skip_dates, active, id, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`, [...vals, ruleId, req.user.id], db);
      return { id: ruleId, removed: 0 };
    }
    const cur = await queryOne(`SELECT host_user_id FROM demo_availability WHERE id = $1 AND org_id = $2 FOR UPDATE`, [ruleId, orgId], db);
    if (!cur) throw notFound('Demo hours');
    if (!canAll(req) && cur.host_user_id !== req.user.id) throw forbidden('You can change only your own hours.');
    await exec(`UPDATE demo_availability SET org_id = $1, host_user_id = $2, title = $3, days = $4, start_time = $5, end_time = $6, slot_minutes = $7, gap_minutes = $8, capacity = $9, price_paise = $10, grade_min = $11, grade_max = $12, location = $13, meeting_url = $14, branch_id = $15, course_id = $16, horizon_days = $17, valid_from = $18, valid_until = $19, skip_dates = $20, active = $21 WHERE id = $22`, [...vals, ruleId], db);
    // future slots nobody booked are re-made from the new hours; booked ones stay exactly as they are
    return { id: ruleId, removed: await clearOpenSlots(db, ruleId) };
  });
  const opened = b.active ? await generateSlots(out.id) : 0;
  await audit({ orgId, actor: req.user, action: id ? 'demo.availability_updated' : 'demo.availability_created', entityType: 'demo_availability', entityId: out.id, next: { days: b.days, from: b.start_time, to: b.end_time, minutes: b.slot_minutes, price, host: b.host_user_id ?? null, opened }, req });
  return { id: out.id, opened, removed: out.removed };
}
staffAvail.post('/availability', requireAnyPerm('crm:manage', 'demo:host'), wrap(async (req, res) => ok(res, await saveRule(req, null), undefined, 201)));
staffAvail.put('/availability/:id', requireAnyPerm('crm:manage', 'demo:host'), wrap(async (req, res) => ok(res, await saveRule(req, parse(uuid, req.params.id)))));
staffAvail.delete('/availability/:id', requireAnyPerm('crm:manage', 'demo:host'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const removed = await tx(async (db) => {
    const cur = await queryOne(`SELECT host_user_id FROM demo_availability WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db);
    if (!cur) throw notFound('Demo hours');
    if (!canAll(req) && cur.host_user_id !== req.user!.id) throw forbidden('You can remove only your own hours.');
    await exec(`UPDATE demo_availability SET active = FALSE WHERE id = $1`, [id], db);
    return clearOpenSlots(db, id);
  });
  await audit({ orgId, actor: req.user, action: 'demo.availability_removed', entityType: 'demo_availability', entityId: id, next: { removed }, req });
  ok(res, { removed, note: 'Sessions that already have bookings stay on the calendar.' });
}));
/** Preview: the session times a rule would give on its first matching day, without saving. */
staffAvail.post('/availability/preview', requireAnyPerm('crm:read', 'demo:host'), wrap(async (req, res) => {
  const b = parse(ruleBody, req.body);
  const times = timesFor({ start_time: b.start_time, end_time: b.end_time, slot_minutes: b.slot_minutes, gap_minutes: b.gap_minutes });
  if (!times.length) throw badRequest('No session fits these hours.');
  ok(res, { times, per_week: times.length * new Set(b.days).size });
}));

/** The school's default demo fee (new slots and new hours start with it; 0 = free by default). */
staffAvail.put('/default-price', requirePerm('crm:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ price: z.number().min(0).max(100000) }), req.body); const orgId = orgIdOf(req);
  await exec(`UPDATE organizations SET demo_default_price_paise = $2 WHERE id = $1`, [orgId, Math.round(b.price * 100)]);
  await audit({ orgId, actor: req.user, action: 'demo.default_price_set', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { price: b.price });
}));
