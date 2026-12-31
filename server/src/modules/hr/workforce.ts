import express, { Router, type Request } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Params, exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';
import { toPaise } from '../fees/money.js';
import { FONT } from '../fees/receipt.js';
import { act, addDays, hrPeople, selfOf, settingsOf, tell, today, tzOf, yearlyTaxPaise, type HrSettings } from './common.js';
import { storeHrFile } from './self.js';

/**
 * Phase 59, people operations:
 *  11 shifts, a day-by-day roster and shift swaps (colleague agrees, then HR approves); late marks follow the roster (logic.ts)
 *  12 team leave calendar (HR: everything; staff: who in their department is away, no reasons)
 *  14 tax regime + investment declarations with proofs, bonus runs, PF ECR file, yearly salary and TDS statement (not Form 16)
 *  16 targets from real records, with an incentive paid through payroll
 *  17 staff surveys (anonymous answers keep no user; results only from 3 answers)
 *  18 document and contract expiry reminders
 */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const fyQ = z.string().regex(/^\d{4}-\d{2}$/, 'Use a financial year like 2026-27.').refine((v) => (Number(v.slice(0, 4)) + 1) % 100 === Number(v.slice(5)), 'Use a financial year like 2026-27.');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM.');
const me = (req: Request) => req.user!.id;
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage');
const rs = (p: number | string | null | undefined) => (p == null ? null : Number(p) / 100);
const json = <T>(v: unknown, d: T): T => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : (v as T));
export const fyOfMonth = (m: string) => { const y = Number(m.slice(0, 4)); const start = Number(m.slice(5, 7)) >= 4 ? y : y - 1; return `${start}-${String((start + 1) % 100).padStart(2, '0')}`; };
const fyMonths = (fy: string) => { const y = Number(fy.slice(0, 4)); return Array.from({ length: 12 }, (_, i) => { const m = ((i + 3) % 12) + 1; return `${m >= 4 ? y : y + 1}-${String(m).padStart(2, '0')}`; }); };
const monthEnd = (m: string) => addDays(`${addDays(`${m}-01`, 32).slice(0, 7)}-01`, -1);

export const workRouter = Router();          // HR, at /api/hr/work
workRouter.use(requireOrg);
export const mySelfRouter = Router();        // the employee, at /api/hr/my
mySelfRouter.use(requireOrg, requirePerm('hr:self'));

// ================================================================== 11. shifts, roster, swaps
const shiftIn = z.object({ name: z.string().trim().min(1).max(40), start_time: time, end_time: time, grace_minutes: z.coerce.number().int().min(0).max(180).default(10),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#e8352a'), active: z.boolean().default(true) });
const shapeShift = (s: any) => ({ id: s.id, name: s.name, start_time: String(s.start_time).slice(0, 5), end_time: String(s.end_time).slice(0, 5), grace_minutes: Number(s.grace_minutes), color: s.color, active: !!s.active });
workRouter.get('/shifts', read, wrap(async (req, res) => ok(res, (await query(`SELECT * FROM hr_shifts WHERE org_id = $1 ORDER BY start_time, name`, [orgIdOf(req)])).map(shapeShift))));
workRouter.post('/shifts', manage, wrap(async (req, res) => {
  const b = parse(shiftIn, req.body); const orgId = orgIdOf(req); const id = newId();
  if (await queryOne(`SELECT 1 AS x FROM hr_shifts WHERE org_id = $1 AND name = $2`, [orgId, b.name])) throw conflict('A shift with this name exists.', 'DUPLICATE');
  await exec(`INSERT INTO hr_shifts (id, org_id, name, start_time, end_time, grace_minutes, color, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, orgId, b.name, b.start_time, b.end_time, b.grace_minutes, b.color, b.active]);
  await audit({ orgId, actor: req.user, action: 'hr.shift_created', entityType: 'hr_shift', entityId: id, next: b, req });
  ok(res, { id }, undefined, 201);
}));
workRouter.put('/shifts/:id', manage, wrap(async (req, res) => {
  const b = parse(shiftIn, req.body); const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  if (await queryOne(`SELECT 1 AS x FROM hr_shifts WHERE org_id = $1 AND name = $2 AND id <> $3`, [orgId, b.name, id])) throw conflict('A shift with this name exists.', 'DUPLICATE');
  const r = await exec(`UPDATE hr_shifts SET name = $3, start_time = $4, end_time = $5, grace_minutes = $6, color = $7, active = $8 WHERE id = $1 AND org_id = $2`, [id, orgId, b.name, b.start_time, b.end_time, b.grace_minutes, b.color, b.active]);
  if (!r.affectedRows) throw notFound('Shift');
  await audit({ orgId, actor: req.user, action: 'hr.shift_updated', entityType: 'hr_shift', entityId: id, next: b, req });
  ok(res, { saved: true });
}));
async function rosterGrid(orgId: string, from: string, to: string, userIds: string[] | null) {
  if (to < from) throw badRequest('The end date is before the start date.');
  if ((new Date(to).getTime() - new Date(from).getTime()) / 86400_000 > 41) throw badRequest('Choose at most six weeks.');
  const p = new Params(); let w = `e.org_id = ${p.add(orgId)} AND e.status <> 'exited'`; if (userIds) w += userIds.length ? ` AND e.user_id IN ${p.in(userIds)}` : ' AND 1 = 0';
  const people = await query(`SELECT e.user_id, u.full_name, e.department, e.shift_name, TIME_FORMAT(e.shift_start, '%H:%i') AS shift_start, TIME_FORMAT(e.shift_end, '%H:%i') AS shift_end, e.week_offs
     FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE ${w} ORDER BY e.department, u.full_name`, p.values);
  const entries = people.length ? await query(`SELECT user_id, DATE_FORMAT(work_date, '%Y-%m-%d') AS d, shift_id FROM hr_roster WHERE org_id = $1 AND work_date BETWEEN $2 AND $3 AND user_id IN (${people.map((_, i) => `$${i + 4}`).join(',')})`,
    [orgId, from, to, ...people.map((x: any) => x.user_id)]) : [];
  const days: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return { from, to, days, people: people.map((x: any) => ({ ...x, cells: Object.fromEntries(entries.filter((e: any) => e.user_id === x.user_id).map((e: any) => [e.d, e.shift_id ?? 'off'])) })) };
}
workRouter.get('/roster', read, wrap(async (req, res) => {
  const q = parse(z.object({ from: date, to: date }), req.query); const orgId = orgIdOf(req);
  ok(res, { ...(await rosterGrid(orgId, q.from, q.to, null)), shifts: (await query(`SELECT * FROM hr_shifts WHERE org_id = $1 ORDER BY start_time`, [orgId])).map(shapeShift) });
}));
/** Set cells: a shift id, 'off' (day off) or null (back to the person's usual shift and week-offs). */
workRouter.put('/roster', manage, wrap(async (req, res) => {
  const b = parse(z.object({ entries: z.array(z.object({ user_id: uuid, work_date: date, shift: z.union([uuid, z.literal('off'), z.null()]) })).min(1).max(2000) }), req.body); const orgId = orgIdOf(req);
  const shifts = new Set((await query(`SELECT id FROM hr_shifts WHERE org_id = $1 AND active = TRUE`, [orgId])).map((s: any) => s.id));
  const users = [...new Set(b.entries.map((e) => e.user_id))]; const p = new Params();
  const known = new Set((await query(`SELECT user_id FROM hr_employees WHERE org_id = ${p.add(orgId)} AND user_id IN ${p.in(users)}`, p.values)).map((r: any) => r.user_id));
  for (const e of b.entries) { if (!known.has(e.user_id)) throw notFound('Employee'); if (e.shift && e.shift !== 'off' && !shifts.has(e.shift)) throw notFound('Shift'); }
  await tx(async (db) => {
    for (const e of b.entries) {
      if (e.shift === null) await exec(`DELETE FROM hr_roster WHERE user_id = $1 AND work_date = $2 AND org_id = $3`, [e.user_id, e.work_date, orgId], db);
      else await exec(`INSERT INTO hr_roster (org_id, user_id, work_date, shift_id, updated_by) VALUES ($1,$2,$3,$4,$5) ON DUPLICATE KEY UPDATE shift_id = VALUES(shift_id), updated_by = VALUES(updated_by)`,
        [orgId, e.user_id, e.work_date, e.shift === 'off' ? null : e.shift, me(req)], db);
    }
  });
  await audit({ orgId, actor: req.user, action: 'hr.roster_saved', entityType: 'hr_roster', entityId: null, next: { cells: b.entries.length }, req });
  const d = await today(orgId); const soon = users.filter((u) => b.entries.some((e) => e.user_id === u && e.work_date >= d && e.work_date <= addDays(d, 14)));
  if (soon.length) await tell(orgId, soon, 'Your roster changed', 'HR changed your shifts in the next two weeks. Open My roster to see them.', '/hrms/me/roster');
  ok(res, { saved: b.entries.length });
}));
/** Copy one week of the roster onto the following weeks. */
workRouter.post('/roster/repeat', manage, wrap(async (req, res) => {
  const b = parse(z.object({ week_start: date, weeks: z.coerce.number().int().min(1).max(8) }), req.body); const orgId = orgIdOf(req);
  const src = await query(`SELECT user_id, DATE_FORMAT(work_date, '%Y-%m-%d') AS d, shift_id FROM hr_roster WHERE org_id = $1 AND work_date BETWEEN $2 AND $3`, [orgId, b.week_start, addDays(b.week_start, 6)]);
  if (!src.length) throw badRequest('That week has nothing on the roster.');
  let n = 0;
  await tx(async (db) => {
    for (let w = 1; w <= b.weeks; w++) for (const e of src) {
      await exec(`INSERT INTO hr_roster (org_id, user_id, work_date, shift_id, updated_by) VALUES ($1,$2,$3,$4,$5) ON DUPLICATE KEY UPDATE shift_id = VALUES(shift_id), updated_by = VALUES(updated_by)`,
        [orgId, e.user_id, addDays(e.d, 7 * w), e.shift_id, me(req)], db); n++;
    }
  });
  await audit({ orgId, actor: req.user, action: 'hr.roster_repeated', entityType: 'hr_roster', entityId: null, next: b, req });
  ok(res, { saved: n });
}));
mySelfRouter.get('/roster', wrap(async (req, res) => {
  const q = parse(z.object({ from: date.optional(), to: date.optional() }), req.query); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const from = q.from ?? await today(orgId); const to = q.to ?? addDays(from, 13);
  const g = await rosterGrid(orgId, from, to, [me(req)]);
  const shifts = (await query(`SELECT * FROM hr_shifts WHERE org_id = $1`, [orgId])).map(shapeShift);
  const swaps = await swapList(orgId, `(w.from_user_id = $2 OR w.to_user_id = $2)`, [me(req)]);
  const colleagues = await query(`SELECT e.user_id, u.full_name FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status = 'active' AND e.user_id <> $2
     AND e.department <=> (SELECT department FROM hr_employees WHERE org_id = $1 AND user_id = $2) ORDER BY u.full_name`, [orgId, me(req)]);
  ok(res, { ...g, me: g.people[0] ?? null, shifts, swaps, colleagues });
}));
async function swapList(orgId: string, where: string, vals: unknown[]) {
  return query(`SELECT w.id, w.from_user_id, a.full_name AS from_name, w.to_user_id, b.full_name AS to_name, DATE_FORMAT(w.work_date, '%Y-%m-%d') AS work_date, w.reason, w.status, w.created_at, w.decided_at
     FROM hr_shift_swaps w JOIN users a ON a.id = w.from_user_id JOIN users b ON b.id = w.to_user_id WHERE w.org_id = $1 AND ${where} ORDER BY w.work_date DESC, w.created_at DESC LIMIT 100`, [orgId, ...vals]);
}
const cellOf = async (orgId: string, userId: string, d: string, db?: any) => queryOne(`SELECT shift_id FROM hr_roster WHERE org_id = $1 AND user_id = $2 AND work_date = $3`, [orgId, userId, d], db);
mySelfRouter.post('/swaps', limit('hr request', 20), wrap(async (req, res) => {
  const b = parse(z.object({ to_user_id: uuid, work_date: date, reason: z.string().trim().min(3, 'Give a short reason.').max(300) }), req.body); const orgId = orgIdOf(req);
  const mine = await selfOf(orgId, me(req)); if (b.to_user_id === me(req)) throw badRequest('Pick a colleague.');
  if (b.work_date < await today(orgId)) throw badRequest('Swap today or a later day.');
  const other = await queryOne(`SELECT u.full_name FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2 AND e.status = 'active'`, [orgId, b.to_user_id]); if (!other) throw notFound('Colleague');
  if (!(await cellOf(orgId, me(req), b.work_date)) || !(await cellOf(orgId, b.to_user_id, b.work_date))) throw badRequest('Both of you must be on the roster for that day. Ask HR to put the day on the roster.');
  if (await queryOne(`SELECT 1 AS x FROM hr_shift_swaps WHERE org_id = $1 AND work_date = $2 AND status IN ('asked','agreed') AND (from_user_id IN ($3,$4) OR to_user_id IN ($3,$4))`, [orgId, b.work_date, me(req), b.to_user_id]))
    throw conflict('There is already a swap waiting for one of you on that day.', 'SWAP_OPEN');
  const id = newId();
  await exec(`INSERT INTO hr_shift_swaps (id, org_id, from_user_id, to_user_id, work_date, reason) VALUES ($1,$2,$3,$4,$5,$6)`, [id, orgId, me(req), b.to_user_id, b.work_date, b.reason]);
  await tell(orgId, [b.to_user_id], `${mine.full_name} asks to swap shifts on ${b.work_date}`, b.reason, '/hrms/me/roster');
  ok(res, { id }, undefined, 201);
}));
mySelfRouter.post('/swaps/:id/answer', wrap(async (req, res) => {
  const b = parse(z.object({ agree: z.boolean() }), req.body); const orgId = orgIdOf(req);
  const w = await queryOne(`SELECT * FROM hr_shift_swaps WHERE id = $1 AND org_id = $2 AND to_user_id = $3`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!w) throw notFound('Swap'); if (w.status !== 'asked') throw conflict('This swap was already answered.', 'DECIDED');
  await exec(`UPDATE hr_shift_swaps SET status = $2, peer_at = NOW(3) WHERE id = $1`, [w.id, b.agree ? 'agreed' : 'declined']);
  await tell(orgId, [w.from_user_id], b.agree ? 'Your colleague agreed to swap; HR will approve' : 'Your colleague declined the swap', String(w.work_date).slice(0, 10), '/hrms/me/roster');
  if (b.agree) await tell(orgId, await hrPeople(orgId), 'Shift swap to approve', `Both colleagues agreed. ${w.reason}`, '/hrms/roster');
  ok(res, { saved: true });
}));
mySelfRouter.post('/swaps/:id/cancel', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r = await exec(`UPDATE hr_shift_swaps SET status = 'cancelled' WHERE id = $1 AND org_id = $2 AND from_user_id = $3 AND status IN ('asked','agreed')`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!r.affectedRows) throw notFound('Open swap'); ok(res, { saved: true });
}));
workRouter.get('/swaps', read, wrap(async (req, res) => ok(res, await swapList(orgIdOf(req), `w.status IN ('agreed','asked','approved','rejected','declined')`, []))));
workRouter.post('/swaps/:id/decide', manage, wrap(async (req, res) => {
  const b = parse(z.object({ approve: z.boolean() }), req.body); const orgId = orgIdOf(req);
  const w = await tx(async (db) => {
    const w = await queryOne(`SELECT *, DATE_FORMAT(work_date, '%Y-%m-%d') AS d FROM hr_shift_swaps WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db);
    if (!w) throw notFound('Swap'); if (w.status !== 'agreed') throw conflict('Only a swap both colleagues agreed to can be decided.', 'NOT_AGREED');
    if (b.approve) {
      const a = await cellOf(orgId, w.from_user_id, w.d, db); const c = await cellOf(orgId, w.to_user_id, w.d, db);
      if (!a || !c) throw conflict('The roster for that day changed. Ask them to request again.', 'ROSTER_CHANGED');
      await exec(`UPDATE hr_roster SET shift_id = $3, updated_by = $4 WHERE org_id = $5 AND user_id = $1 AND work_date = $2`, [w.from_user_id, w.d, c.shift_id, me(req), orgId], db);
      await exec(`UPDATE hr_roster SET shift_id = $3, updated_by = $4 WHERE org_id = $5 AND user_id = $1 AND work_date = $2`, [w.to_user_id, w.d, a.shift_id, me(req), orgId], db);
    }
    await exec(`UPDATE hr_shift_swaps SET status = $2, decided_by = $3, decided_at = NOW(3) WHERE id = $1`, [w.id, b.approve ? 'approved' : 'rejected', me(req)], db);
    return w;
  });
  await tell(orgId, [w.from_user_id, w.to_user_id], `Shift swap on ${w.d} ${b.approve ? 'approved' : 'not approved'}`, b.approve ? 'Your roster is updated.' : 'Your shifts stay as they were.', '/hrms/me/roster');
  await audit({ orgId, actor: req.user, action: b.approve ? 'hr.swap_approved' : 'hr.swap_rejected', entityType: 'hr_shift_swap', entityId: w.id, req });
  ok(res, { saved: true });
}));

// ================================================================== 12. leave calendar
async function calendar(orgId: string, month: string, department: string | null | undefined, full: boolean) {
  const from = `${month}-01`; const to = monthEnd(month);
  const rows = await query(`SELECT l.id, l.user_id, u.full_name, e.department, l.leave_type, l.status, l.half_day, DATE_FORMAT(l.from_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(l.to_date, '%Y-%m-%d') AS to_date
     FROM hr_leaves l JOIN users u ON u.id = l.user_id JOIN hr_employees e ON e.org_id = l.org_id AND e.user_id = l.user_id
     WHERE l.org_id = $1 AND l.status IN (${full ? `'approved','pending'` : `'approved'`}) AND l.from_date <= $3 AND l.to_date >= $2 ${department !== undefined ? 'AND e.department <=> $4' : ''} ORDER BY l.from_date`,
    [orgId, from, to, ...(department !== undefined ? [department] : [])]);
  const hol = await query(`SELECT DATE_FORMAT(holiday_on, '%Y-%m-%d') AS d, name FROM hr_holidays WHERE org_id = $1 AND holiday_on BETWEEN $2 AND $3 AND kind <> 'optional'`, [orgId, from, to]);
  const days: any[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const on = rows.filter((r: any) => d >= r.from_date && d <= r.to_date);
    days.push({ date: d, holiday: hol.find((h: any) => h.d === d)?.name ?? null, away: on.map((r: any) => full ? { id: r.id, user_id: r.user_id, full_name: r.full_name, department: r.department, leave_type: r.leave_type, status: r.status, half_day: !!r.half_day } : { full_name: r.full_name, half_day: !!r.half_day }) });
  }
  return { month, days };
}
workRouter.get('/leave-calendar', read, wrap(async (req, res) => {
  const q = parse(z.object({ month: monthQ, department: z.string().max(80).optional() }), req.query); ok(res, await calendar(orgIdOf(req), q.month, q.department, true));
}));
mySelfRouter.get('/leave-calendar', wrap(async (req, res) => {
  const q = parse(z.object({ month: monthQ }), req.query); const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req));
  ok(res, { ...(await calendar(orgId, q.month, e.department ?? null, false)), department: e.department ?? null });
}));
/** A reporting manager's queue (when HR allows managers to approve): their direct reports' pending leave and requests. */
mySelfRouter.get('/team-approvals', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  const reports = await query(`SELECT user_id FROM hr_employees WHERE org_id = $1 AND reporting_manager_id = $2 AND status <> 'exited'`, [orgId, me(req)]);
  if (!reports.length) return ok(res, { enabled: s.manager_approvals, reports: 0, leaves: [], requests: [] });
  const ids = reports.map((r: any) => r.user_id); const ph = ids.map((_, i) => `$${i + 2}`).join(',');
  const leaves = await query(`SELECT l.id, l.user_id, u.full_name, l.leave_type, DATE_FORMAT(l.from_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(l.to_date, '%Y-%m-%d') AS to_date, l.days, l.half_day, l.reason, l.created_at
     FROM hr_leaves l JOIN users u ON u.id = l.user_id WHERE l.org_id = $1 AND l.status = 'pending' AND l.user_id IN (${ph}) ORDER BY l.from_date`, [orgId, ...ids]);
  const requests = await query(`SELECT r.id, r.user_id, u.full_name, r.kind, DATE_FORMAT(r.work_date, '%Y-%m-%d') AS work_date, TIME_FORMAT(r.check_in, '%H:%i') AS check_in, TIME_FORMAT(r.check_out, '%H:%i') AS check_out, r.minutes, r.days, r.reason, r.created_at
     FROM hr_requests r JOIN users u ON u.id = r.user_id WHERE r.org_id = $1 AND r.status = 'pending' AND r.user_id IN (${ph}) ORDER BY r.work_date`, [orgId, ...ids]);
  ok(res, { enabled: s.manager_approvals, reports: ids.length, leaves, requests });
}));

// ================================================================== 14a. tax regime and investment declarations
export const SECTIONS = { '80C': 15000000, '80D': 10000000, '80CCD1B': 5000000, '24B': 20000000, HRA: null, '80E': null, '80G': null, OTHER: null } as Record<string, number | null>;
const SECTION_LABEL: Record<string, string> = { '80C': '80C (PF, PPF, ELSS, LIC, tuition fees…)', '80D': '80D (health insurance)', '80CCD1B': '80CCD(1B) (NPS)', '24B': '24(b) (home loan interest)', HRA: 'HRA exemption (rent paid)', '80E': '80E (education loan interest)', '80G': '80G (donations)', OTHER: 'Other' };
async function declarationOf(orgId: string, userId: string, fy: string) {
  const d = await queryOne(`SELECT * FROM hr_tax_declarations WHERE org_id = $1 AND user_id = $2 AND fy = $3`, [orgId, userId, fy]);
  if (!d) return { fy, regime: 'new', status: 'none', items: [] as any[], id: null };
  const items = await query(`SELECT i.*, f.original_name AS proof_name FROM hr_tax_items i LEFT JOIN files f ON f.id = i.proof_file_id WHERE i.declaration_id = $1 ORDER BY i.section, i.label`, [d.id]);
  return { id: d.id, fy, regime: d.regime, status: d.status, verified_at: d.verified_at, items: items.map((i: any) => ({ id: i.id, section: i.section, label: i.label, declared: rs(i.declared_paise), allowed: rs(i.allowed_paise), proof_file_id: i.proof_file_id, proof_name: i.proof_name })) };
}
/** The deductions counted under the old regime: HR's allowed amount once checked, else what was declared, each section capped. */
export function oldRegimeDeductions(items: { section: string; declared_paise: number; allowed_paise: number | null }[]) {
  const by: Record<string, number> = {};
  for (const i of items) by[i.section] = (by[i.section] ?? 0) + Number(i.allowed_paise ?? i.declared_paise);
  return Object.entries(by).reduce((t, [k, v]) => t + (SECTIONS[k] == null ? v : Math.min(v, SECTIONS[k]!)), 0);
}
/** Yearly tax for a person in a financial year (paise), with their regime. An estimate, like the rest of TDS here. */
export async function yearlyTaxFor(orgId: string, userId: string, fy: string, grossYearPaise: number, s: HrSettings) {
  const d = await queryOne(`SELECT id, regime FROM hr_tax_declarations WHERE org_id = $1 AND user_id = $2 AND fy = $3 AND status IN ('submitted','verified')`, [orgId, userId, fy]);
  if (!d || d.regime !== 'old') return { regime: 'new' as const, tax: yearlyTaxPaise(grossYearPaise, s) };
  const items = await query(`SELECT section, declared_paise, allowed_paise FROM hr_tax_items WHERE declaration_id = $1`, [d.id]);
  const taxable = Math.max(grossYearPaise - oldRegimeDeductions(items), 0);
  return { regime: 'old' as const, tax: yearlyTaxPaise(taxable, { tds_slabs: s.tds_old_slabs, tds_rebate_upto_paise: s.tds_old_rebate_upto_paise, tds_standard_deduction_paise: s.tds_old_standard_deduction_paise }) };
}
const itemIn = z.object({ section: z.enum(Object.keys(SECTIONS) as [string, ...string[]]), label: z.string().trim().min(2).max(160), declared: z.coerce.number().min(0).max(100000000) });
mySelfRouter.get('/tax', wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, me(req)); const fy = parse(z.object({ fy: fyQ.optional() }), req.query).fy ?? fyOfMonth((await today(orgId)).slice(0, 7));
  ok(res, { ...(await declarationOf(orgId, me(req), fy)), sections: Object.entries(SECTIONS).map(([k, cap]) => ({ key: k, label: SECTION_LABEL[k], cap: rs(cap) })) });
}));
mySelfRouter.put('/tax', wrap(async (req, res) => {
  const b = parse(z.object({ fy: fyQ, regime: z.enum(['new', 'old']), items: z.array(itemIn.extend({ id: uuid.optional() })).max(40), submit: z.boolean().default(false) }), req.body);
  const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const cur = await queryOne(`SELECT id, status FROM hr_tax_declarations WHERE org_id = $1 AND user_id = $2 AND fy = $3`, [orgId, me(req), b.fy]);
  if (cur?.status === 'verified') throw conflict('HR has already checked this declaration. Ask HR to reopen it.', 'VERIFIED');
  const id = await tx(async (db) => {
    const id = cur?.id ?? newId();
    if (!cur) await exec(`INSERT INTO hr_tax_declarations (id, org_id, user_id, fy, regime, status) VALUES ($1,$2,$3,$4,$5,$6)`, [id, orgId, me(req), b.fy, b.regime, b.submit ? 'submitted' : 'draft'], db);
    else await exec(`UPDATE hr_tax_declarations SET regime = $2, status = $3 WHERE id = $1`, [id, b.regime, b.submit ? 'submitted' : 'draft'], db);
    const keep = b.items.filter((i) => i.id).map((i) => i.id!);
    const existing = await query(`SELECT id FROM hr_tax_items WHERE declaration_id = $1`, [id], db);
    for (const e of existing) if (!keep.includes(e.id)) await exec(`DELETE FROM hr_tax_items WHERE id = $1`, [e.id], db);
    for (const i of b.regime === 'old' ? b.items : []) {
      if (i.id && existing.some((e: any) => e.id === i.id)) await exec(`UPDATE hr_tax_items SET section = $2, label = $3, declared_paise = $4, allowed_paise = NULL WHERE id = $1`, [i.id, i.section, i.label, toPaise(i.declared)], db);
      else await exec(`INSERT INTO hr_tax_items (id, declaration_id, section, label, declared_paise) VALUES ($1,$2,$3,$4,$5)`, [newId(), id, i.section, i.label, toPaise(i.declared)], db);
    }
    if (b.regime === 'new') await exec(`DELETE FROM hr_tax_items WHERE declaration_id = $1`, [id], db);
    return id;
  });
  await act(orgId, me(req), me(req), b.submit ? 'tax_declaration_submitted' : 'tax_declaration_saved', `${b.fy}: ${b.regime} regime${b.regime === 'old' ? `, ${b.items.length} item(s)` : ''}`);
  if (b.submit) await tell(orgId, await hrPeople(orgId), 'Tax declaration to check', `${req.user!.fullName}: ${b.fy}, ${b.regime} regime`, '/hrms/tax');
  ok(res, await declarationOf(orgId, me(req), b.fy));
}));
mySelfRouter.post('/tax/items/:id/proof', limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const i = await queryOne(`SELECT i.id, d.status FROM hr_tax_items i JOIN hr_tax_declarations d ON d.id = i.declaration_id WHERE i.id = $1 AND d.org_id = $2 AND d.user_id = $3`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!i) throw notFound('Declaration item'); if (i.status === 'verified') throw conflict('HR has already checked this declaration.', 'VERIFIED');
  const f = await storeHrFile(req, me(req)); await exec(`UPDATE hr_tax_items SET proof_file_id = $2 WHERE id = $1`, [i.id, f.id]);
  ok(res, { file_id: f.id });
}));
workRouter.get('/tax', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const fy = parse(z.object({ fy: fyQ.optional() }), req.query).fy ?? fyOfMonth((await today(orgId)).slice(0, 7));
  const rows = await query(`SELECT d.id, d.user_id, u.full_name, e.employee_code, d.regime, d.status, d.updated_at, (SELECT COUNT(*) FROM hr_tax_items i WHERE i.declaration_id = d.id) AS items,
      (SELECT COALESCE(SUM(declared_paise),0) FROM hr_tax_items i WHERE i.declaration_id = d.id) AS declared, (SELECT COUNT(*) FROM hr_tax_items i WHERE i.declaration_id = d.id AND i.proof_file_id IS NULL) AS no_proof
     FROM hr_tax_declarations d JOIN users u ON u.id = d.user_id LEFT JOIN hr_employees e ON e.org_id = d.org_id AND e.user_id = d.user_id WHERE d.org_id = $1 AND d.fy = $2 ORDER BY d.status, u.full_name`, [orgId, fy]);
  ok(res, { fy, rows: rows.map((r: any) => ({ ...r, items: Number(r.items), declared: rs(r.declared), no_proof: Number(r.no_proof) })) });
}));
workRouter.get('/tax/:id', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await queryOne(`SELECT user_id, fy FROM hr_tax_declarations WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!d) throw notFound('Declaration');
  ok(res, { ...(await declarationOf(orgId, d.user_id, d.fy)), user_id: d.user_id, employee: await queryOne(`SELECT full_name FROM users WHERE id = $1`, [d.user_id]) });
}));
/** HR checks the proofs: sets what is allowed per item, then marks it verified (or reopens it for the employee). */
workRouter.post('/tax/:id/verify', manage, wrap(async (req, res) => {
  const b = parse(z.object({ allowed: z.array(z.object({ id: uuid, allowed: z.coerce.number().min(0).max(100000000) })).max(40).default([]), reopen: z.boolean().default(false) }), req.body); const orgId = orgIdOf(req);
  const d = await queryOne(`SELECT * FROM hr_tax_declarations WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!d) throw notFound('Declaration');
  if (d.status === 'draft' && !b.reopen) throw conflict('The employee has not submitted it yet.', 'DRAFT');
  await tx(async (db) => {
    for (const a of b.allowed) await exec(`UPDATE hr_tax_items SET allowed_paise = $3 WHERE id = $1 AND declaration_id = $2`, [a.id, d.id, toPaise(a.allowed)], db);
    await exec(`UPDATE hr_tax_declarations SET status = $2, verified_by = $3, verified_at = ${b.reopen ? 'NULL' : 'NOW(3)'} WHERE id = $1`, [d.id, b.reopen ? 'draft' : 'verified', b.reopen ? null : me(req)], db);
  });
  await tell(orgId, [d.user_id], b.reopen ? 'HR reopened your tax declaration' : 'HR checked your tax declaration', `${d.fy}. ${b.reopen ? 'Change it and submit again.' : 'It is used for TDS from the next payroll.'}`, '/hrms/me/tax');
  await audit({ orgId, actor: req.user, action: b.reopen ? 'hr.tax_reopened' : 'hr.tax_verified', entityType: 'hr_tax_declaration', entityId: d.id, req });
  ok(res, { saved: true });
}));

// ================================================================== 14b. bonus runs (and incentives, see targets)
workRouter.get('/bonuses', read, wrap(async (req, res) => {
  const q = parse(z.object({ month: monthQ }), req.query);
  ok(res, (await query(`SELECT b.*, u.full_name, p.status AS payroll_status FROM hr_bonuses b JOIN users u ON u.id = b.user_id LEFT JOIN hr_payroll p ON p.id = b.payroll_id WHERE b.org_id = $1 AND b.pay_month = $2 ORDER BY u.full_name`, [orgIdOf(req), q.month]))
    .map((b: any) => ({ id: b.id, user_id: b.user_id, full_name: b.full_name, pay_month: b.pay_month, kind: b.kind, amount: rs(b.amount_paise), note: b.note, target_id: b.target_id, payroll_status: b.payroll_status ?? null, created_at: b.created_at })));
}));
/** A bonus run: an amount per person, or a percentage of each person's monthly basic. Paid with that month's salary (prepare payroll again). */
workRouter.post('/bonuses', manage, wrap(async (req, res) => {
  const b = parse(z.object({ month: monthQ, note: z.string().trim().min(2).max(300), rows: z.array(z.object({ user_id: uuid, amount: z.coerce.number().positive().max(10000000) })).max(1000).optional(),
    percent_of_basic: z.coerce.number().positive().max(1000).optional(), user_ids: z.array(uuid).max(1000).optional() }), req.body); const orgId = orgIdOf(req);
  let rows: { user_id: string; paise: number }[] = [];
  if (b.rows?.length) rows = b.rows.map((r) => ({ user_id: r.user_id, paise: toPaise(r.amount) }));
  else if (b.percent_of_basic) {
    const p = new Params(); let w = `org_id = ${p.add(orgId)} AND status <> 'exited'`; if (b.user_ids?.length) w += ` AND user_id IN ${p.in(b.user_ids)}`;
    rows = (await query(`SELECT user_id, basic_paise FROM hr_employees WHERE ${w}`, p.values)).map((e: any) => ({ user_id: e.user_id, paise: Math.round(Number(e.basic_paise) * b.percent_of_basic! / 100) })).filter((r) => r.paise > 0);
  } else throw badRequest('Give amounts per person, or a percentage of basic.');
  const known = new Set((await query(`SELECT user_id FROM hr_employees WHERE org_id = $1`, [orgId])).map((r: any) => r.user_id));
  if (rows.some((r) => !known.has(r.user_id))) throw notFound('Employee');
  const closed = await query(`SELECT user_id FROM hr_payroll WHERE org_id = $1 AND pay_month = $2 AND status <> 'draft'`, [orgId, b.month]);
  if (closed.some((c: any) => rows.some((r) => r.user_id === c.user_id))) throw conflict(`Some people's ${b.month} salary is already sent or paid. Choose the next month.`, 'PAYROLL_CLOSED');
  await tx(async (db) => { for (const r of rows) await exec(`INSERT INTO hr_bonuses (id, org_id, user_id, pay_month, kind, amount_paise, note, created_by) VALUES ($1,$2,$3,$4,'bonus',$5,$6,$7)`, [newId(), orgId, r.user_id, b.month, r.paise, b.note, me(req)], db); });
  await audit({ orgId, actor: req.user, action: 'hr.bonus_run', entityType: 'hr_bonuses', entityId: b.month, next: { people: rows.length, total: rows.reduce((t, r) => t + r.paise, 0) / 100 }, req });
  ok(res, { made: rows.length, total: rows.reduce((t, r) => t + r.paise, 0) / 100 }, undefined, 201);
}));
workRouter.delete('/bonuses/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const x = await queryOne(`SELECT b.id, p.status FROM hr_bonuses b LEFT JOIN hr_payroll p ON p.id = b.payroll_id WHERE b.id = $1 AND b.org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!x) throw notFound('Bonus'); if (x.status && x.status !== 'draft') throw conflict('This bonus is in a salary already sent or paid.', 'PAID');
  await exec(`DELETE FROM hr_bonuses WHERE id = $1`, [x.id]);
  await audit({ orgId, actor: req.user, action: 'hr.bonus_deleted', entityType: 'hr_bonus', entityId: x.id, req });
  ok(res, { deleted: true });
}));

// ================================================================== 14c. PF ECR file and the yearly statement
/** EPFO ECR 2.0 text (one line per member, fields joined by #~#). Check it in the EPFO portal's validator before uploading. */
workRouter.get('/ecr', read, wrap(async (req, res) => {
  const q = parse(z.object({ month: monthQ, format: z.enum(['txt', 'json']).default('txt') }), req.query); const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  const rows = await query(`SELECT p.*, u.full_name, e.uan FROM hr_payroll p JOIN users u ON u.id = p.user_id JOIN hr_employees e ON e.org_id = p.org_id AND e.user_id = p.user_id
     WHERE p.org_id = $1 AND p.pay_month = $2 AND p.pf_paise > 0 ORDER BY u.full_name`, [orgId, q.month]);
  const lines: string[] = []; const missing: string[] = []; const EPS_CAP = 1500000;
  for (const r of rows) {
    if (!r.uan) { missing.push(r.full_name); continue; }
    const pf = Number(r.pf_paise); const epfWages = s.pf_percent > 0 ? Math.round(pf * 100 / s.pf_percent) : 0;
    const epsWages = Math.min(epfWages, EPS_CAP); const eps = Math.round(epsWages * 0.0833); const gross = Math.max(Number(r.gross_paise) - Number(r.lop_paise), 0);
    const R = (p: number) => String(Math.round(p / 100));
    lines.push([r.uan, String(r.full_name).replace(/#~#/g, ' ').toUpperCase().slice(0, 85), R(gross), R(epfWages), R(epsWages), R(epsWages), R(pf), R(eps), R(Math.max(pf - eps, 0)), String(Math.round(Number(r.lop_days))), '0'].join('#~#'));
  }
  const notes = [missing.length ? `Left out (no UAN in HR): ${missing.join(', ')}.` : '', 'EPS is worked out at 8.33% of wages up to ₹15,000; members aged 58+ or not in EPS need a manual change.'].filter(Boolean);
  if (q.format === 'json') return ok(res, { month: q.month, members: lines.length, missing, notes, preview: lines.slice(0, 5) });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="ECR-${q.month}.txt"`); res.setHeader('X-Notes', encodeURIComponent(notes.join(' ')));
  res.send(lines.join('\n'));
}));
async function statementOf(orgId: string, userId: string, fy: string) {
  const months = fyMonths(fy);
  const rows = await query(`SELECT * FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND pay_month BETWEEN $3 AND $4 AND status IN ('sent','paid') ORDER BY pay_month`, [orgId, userId, months[0], months[11]]);
  const e = await queryOne(`SELECT u.full_name, e.employee_code, e.designation, e.pan, e.uan FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, userId]);
  const s = await settingsOf(orgId); const org = await queryOne(`SELECT name FROM organizations WHERE id = $1`, [orgId]);
  const m = rows.map((r: any) => ({ month: r.pay_month, gross: Number(r.gross_paise) - Number(r.lop_paise) + Number(r.ot_paise ?? 0) + Number(r.bonus_paise ?? 0), pf: Number(r.pf_paise), pt: Number(r.pt_paise ?? 0), tds: Number(r.tds_paise), net: Number(r.net_paise), regime: r.tax_regime ?? 'new' }));
  const sum = (k: 'gross' | 'pf' | 'pt' | 'tds' | 'net') => m.reduce((t, x) => t + x[k], 0);
  return { fy, company: s.company_name ?? org?.name ?? '', company_address: s.company_address, employee: e, months: m, totals: { gross: sum('gross'), pf: sum('pf'), pt: sum('pt'), tds: sum('tds'), net: sum('net') }, regime: m.at(-1)?.regime ?? 'new' };
}
async function statementPdf(st: Awaited<ReturnType<typeof statementOf>>) {
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Salary and TDS statement ${st.fy}` } });
  doc.registerFont('R', FONT.r); doc.registerFont('B', FONT.b);
  const chunks: Buffer[] = []; doc.on('data', (c) => chunks.push(c)); const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  const money = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  doc.fillColor('#E8352A').font('B').fontSize(16).text(st.company); if (st.company_address) doc.fillColor('#555').font('R').fontSize(9).text(st.company_address);
  doc.moveDown(0.6).fillColor('#111').font('B').fontSize(13).text(`Salary and TDS statement, financial year ${st.fy}`);
  const e: any = st.employee ?? {};
  doc.moveDown(0.3).font('R').fontSize(10).fillColor('#333').text(`${e.full_name ?? ''} · ${e.employee_code ?? ''} · ${e.designation ?? ''}`).text(`PAN: ${e.pan ?? 'not given'} · UAN: ${e.uan ?? 'not given'} · Tax regime: ${st.regime}`);
  doc.moveDown(0.6); const cols = [48, 150, 250, 330, 410, 480]; const head = ['Month', 'Taxable pay', 'PF', 'Prof. tax', 'TDS', 'Net paid'];
  const row = (vals: string[], bold = false) => { const y = doc.y; vals.forEach((v, i) => doc.font(bold ? 'B' : 'R').fontSize(9.5).fillColor('#222').text(v, cols[i], y, { width: i ? 70 : 100, align: i ? 'right' : 'left' })); doc.y = y + 15; };
  row(head, true);
  for (const x of st.months) row([x.month, money(x.gross), money(x.pf), money(x.pt), money(x.tds), money(x.net)]);
  row(['Total', money(st.totals.gross), money(st.totals.pf), money(st.totals.pt), money(st.totals.tds), money(st.totals.net)], true);
  doc.x = 48; doc.moveDown(1).font('R').fontSize(8.5).fillColor('#666').text('This statement lists the salary and the tax deducted at source as recorded in HRMS SJ for salaries sent or paid. It is not Form 16: Part A of Form 16 (the TDS deposited and the TDS certificate) must be downloaded from TRACES by the employer after filing the quarterly TDS returns. TDS here was worked out from the slabs in HR settings and the declarations HR checked, and is an estimate until the returns are filed.', { width: 500 });
  doc.end(); return done;
}
workRouter.get('/statement/:userId', read, wrap(async (req, res) => {
  const q = parse(z.object({ fy: fyQ }), req.query); const orgId = orgIdOf(req); const userId = parse(uuid, req.params.userId);
  if (!(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId]))) throw notFound('Employee');
  const pdf = await statementPdf(await statementOf(orgId, userId, q.fy));
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="salary-statement-${q.fy}.pdf"`, 'Cache-Control': 'private, no-store' }).send(pdf);
}));
mySelfRouter.get('/statement', wrap(async (req, res) => {
  const q = parse(z.object({ fy: fyQ, format: z.enum(['pdf', 'json']).default('pdf') }), req.query); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const st = await statementOf(orgId, me(req), q.fy);
  if (q.format === 'json') return ok(res, { ...st, months: st.months.map((m) => ({ ...m, gross: m.gross / 100, pf: m.pf / 100, pt: m.pt / 100, tds: m.tds / 100, net: m.net / 100 })) });
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="salary-statement-${q.fy}.pdf"`, 'Cache-Control': 'private, no-store' }).send(await statementPdf(st));
}));

// ================================================================== 16. targets and incentives
export const METRICS = ['visits', 'demos_attended', 'enrolments', 'leads_converted', 'school_contracts'] as const;
const METRIC_LABEL: Record<string, string> = { visits: 'Field visits finished', demos_attended: 'Demo classes held (attended)', enrolments: 'Paid enrolments of my leads', leads_converted: 'Leads marked converted', school_contracts: 'School contracts added' };
/** What each person actually did in the month, from the records (no self-reported numbers). */
export async function achieved(orgId: string, userId: string, metric: string, month: string) {
  const tz = await tzOf(orgId); const from = zonedToUtc(`${month}-01`, '00:00', tz); const to = zonedToUtc(addDays(monthEnd(month), 1), '00:00', tz);
  const n = async (sql: string) => Number((await queryOne(sql, [orgId, userId, from, to]))?.n ?? 0);
  switch (metric) {
    case 'visits': return n(`SELECT COUNT(*) AS n FROM hr_visits WHERE org_id = $1 AND user_id = $2 AND ended_at IS NOT NULL AND started_at >= $3 AND started_at < $4`);
    case 'demos_attended': return n(`SELECT COUNT(*) AS n FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE s.org_id = $1 AND s.host_user_id = $2 AND b.status = 'attended' AND s.starts_at >= $3 AND s.starts_at < $4`);
    case 'enrolments': return n(`SELECT COUNT(*) AS n FROM demo_enrolments x JOIN crm_leads c ON c.learner_id = x.learner_id AND c.org_id = x.org_id WHERE x.org_id = $1 AND c.counsellor_user_id = $2 AND x.status = 'enrolled' AND x.paid_at >= $3 AND x.paid_at < $4`);
    case 'leads_converted': return n(`SELECT COUNT(*) AS n FROM crm_leads WHERE org_id = $1 AND counsellor_user_id = $2 AND converted_at >= $3 AND converted_at < $4`);
    case 'school_contracts': return n(`SELECT COUNT(*) AS n FROM partner_agreements WHERE org_id = $1 AND created_by = $2 AND status <> 'cancelled' AND created_at >= $3 AND created_at < $4`);
    default: return 0;
  }
}
const incentiveOf = (t: any, done: number) => t.incentive === 'flat' ? (done >= Number(t.target) ? Number(t.amount_paise) : 0) : t.incentive === 'per_unit' ? Number(t.amount_paise) * done : 0;
async function targetRows(orgId: string, where: string, vals: unknown[]) {
  const rows = await query(`SELECT t.*, u.full_name, b.id AS bonus_id FROM hr_targets t JOIN users u ON u.id = t.user_id LEFT JOIN hr_bonuses b ON b.target_id = t.id WHERE t.org_id = $1 AND ${where} ORDER BY u.full_name, t.metric`, [orgId, ...vals]);
  const out = [];
  for (const t of rows) {
    const done = await achieved(orgId, t.user_id, t.metric, t.month);
    out.push({ id: t.id, user_id: t.user_id, full_name: t.full_name, month: t.month, metric: t.metric, metric_label: METRIC_LABEL[t.metric], target: Number(t.target), achieved: done,
      pct: Math.round(done / Number(t.target) * 100), incentive: t.incentive, amount: rs(t.amount_paise), earned: rs(incentiveOf(t, done)), settled: !!t.bonus_id });
  }
  return out;
}
workRouter.get('/targets', read, wrap(async (req, res) => {
  const q = parse(z.object({ month: monthQ }), req.query); ok(res, { metrics: METRICS.map((m) => ({ key: m, label: METRIC_LABEL[m] })), rows: await targetRows(orgIdOf(req), 't.month = $2', [q.month]) });
}));
workRouter.put('/targets', manage, wrap(async (req, res) => {
  const b = parse(z.object({ month: monthQ, user_ids: z.array(uuid).min(1).max(500), metric: z.enum(METRICS), target: z.coerce.number().int().min(1).max(100000),
    incentive: z.enum(['none', 'flat', 'per_unit']).default('none'), amount: z.coerce.number().min(0).max(10000000).default(0) }), req.body); const orgId = orgIdOf(req);
  if (b.incentive !== 'none' && !b.amount) throw badRequest('Enter the incentive amount.');
  const p = new Params(); const known = (await query(`SELECT user_id FROM hr_employees WHERE org_id = ${p.add(orgId)} AND user_id IN ${p.in(b.user_ids)}`, p.values)).length;
  if (known !== new Set(b.user_ids).size) throw notFound('Employee');
  for (const u of new Set(b.user_ids)) {
    const cur = await queryOne(`SELECT t.id, b.id AS bonus FROM hr_targets t LEFT JOIN hr_bonuses b ON b.target_id = t.id WHERE t.org_id = $1 AND t.user_id = $2 AND t.month = $3 AND t.metric = $4`, [orgId, u, b.month, b.metric]);
    if (cur?.bonus) throw conflict('An incentive for this target is already in payroll; it cannot change.', 'SETTLED');
    await exec(`INSERT INTO hr_targets (id, org_id, user_id, month, metric, target, incentive, amount_paise, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON DUPLICATE KEY UPDATE target = VALUES(target), incentive = VALUES(incentive), amount_paise = VALUES(amount_paise)`, [newId(), orgId, u, b.month, b.metric, b.target, b.incentive, toPaise(b.amount), me(req)]);
  }
  await tell(orgId, [...new Set(b.user_ids)], `Your target for ${b.month}`, `${METRIC_LABEL[b.metric]}: ${b.target}${b.incentive !== 'none' ? ` (incentive ₹${b.amount}${b.incentive === 'per_unit' ? ' each' : ' on reaching it'})` : ''}`, '/hrms/me/targets');
  await audit({ orgId, actor: req.user, action: 'hr.targets_set', entityType: 'hr_targets', entityId: b.month, next: b, req });
  ok(res, { saved: true });
}));
workRouter.delete('/targets/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const t = await queryOne(`SELECT t.id, b.id AS bonus FROM hr_targets t LEFT JOIN hr_bonuses b ON b.target_id = t.id WHERE t.id = $1 AND t.org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!t) throw notFound('Target'); if (t.bonus) throw conflict('Its incentive is already in payroll.', 'SETTLED');
  await exec(`DELETE FROM hr_targets WHERE id = $1`, [t.id]); ok(res, { deleted: true });
}));
/** After the month: add the earned incentives to a pay month's salary (once per target). */
workRouter.post('/targets/settle', manage, wrap(async (req, res) => {
  const b = parse(z.object({ month: monthQ, pay_month: monthQ }), req.body); const orgId = orgIdOf(req); const d = await today(orgId);
  if (b.month >= d.slice(0, 7)) throw badRequest('Settle a month once it is over.');
  if (b.pay_month < b.month) throw badRequest('Pay it in the same month or later.');
  const rows = (await targetRows(orgId, 't.month = $2', [b.month])).filter((r) => !r.settled && (r.earned ?? 0) > 0);
  const closed = new Set((await query(`SELECT user_id FROM hr_payroll WHERE org_id = $1 AND pay_month = $2 AND status <> 'draft'`, [orgId, b.pay_month])).map((r: any) => r.user_id));
  const made: any[] = []; const skipped: any[] = [];
  for (const r of rows) {
    if (closed.has(r.user_id)) { skipped.push({ full_name: r.full_name, reason: `${b.pay_month} salary already sent` }); continue; }
    await exec(`INSERT IGNORE INTO hr_bonuses (id, org_id, user_id, pay_month, kind, amount_paise, note, target_id, created_by) VALUES ($1,$2,$3,$4,'incentive',$5,$6,$7,$8)`,
      [newId(), orgId, r.user_id, b.pay_month, toPaise(r.earned!), `Incentive ${b.month}: ${r.metric_label} ${r.achieved}/${r.target}`, r.id, me(req)]);
    made.push({ full_name: r.full_name, amount: r.earned });
  }
  await audit({ orgId, actor: req.user, action: 'hr.incentives_settled', entityType: 'hr_targets', entityId: b.month, next: { made: made.length }, req });
  ok(res, { made, skipped });
}));
mySelfRouter.get('/targets', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const m = parse(z.object({ month: monthQ.optional() }), req.query).month ?? (await today(orgId)).slice(0, 7);
  ok(res, { month: m, rows: await targetRows(orgId, 't.month = $2 AND t.user_id = $3', [m, me(req)]) });
}));

// ================================================================== 17. staff surveys
const MIN_ANSWERS = 3;
const questionIn = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), text: z.string().trim().min(3).max(300), type: z.enum(['enps', 'scale', 'choice', 'text']), options: z.array(z.string().trim().min(1).max(80)).max(10).optional() });
const surveyIn = z.object({ title: z.string().trim().min(3).max(160), questions: z.array(questionIn).min(1).max(20), anonymous: z.boolean().default(true), closes_on: date.nullish() });
const shapeSurvey = (s: any) => ({ id: s.id, title: s.title, questions: json<any[]>(s.questions, []), anonymous: !!s.anonymous, status: s.status, closes_on: s.closes_on ? String(s.closes_on instanceof Date ? s.closes_on.toISOString() : s.closes_on).slice(0, 10) : null, created_at: s.created_at });
workRouter.get('/surveys', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, (await query(`SELECT s.*, (SELECT COUNT(*) FROM hr_survey_done d WHERE d.survey_id = s.id) AS answers FROM hr_surveys s WHERE s.org_id = $1 ORDER BY s.created_at DESC`, [orgId])).map((s: any) => ({ ...shapeSurvey(s), answers: Number(s.answers) })));
}));
workRouter.post('/surveys', manage, wrap(async (req, res) => {
  const b = parse(surveyIn, req.body); const orgId = orgIdOf(req);
  if (new Set(b.questions.map((q) => q.key)).size !== b.questions.length) throw badRequest('Each question needs its own key.');
  for (const q of b.questions) if (q.type === 'choice' && (q.options?.length ?? 0) < 2) throw badRequest(`Give at least two choices for "${q.text}".`);
  const id = newId();
  await exec(`INSERT INTO hr_surveys (id, org_id, title, questions, anonymous, closes_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, b.title, JSON.stringify(b.questions), b.anonymous, b.closes_on ?? null, me(req)]);
  await audit({ orgId, actor: req.user, action: 'hr.survey_created', entityType: 'hr_survey', entityId: id, next: { title: b.title }, req });
  ok(res, { id }, undefined, 201);
}));
workRouter.post('/surveys/:id/status', manage, wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['open', 'closed']) }), req.body); const orgId = orgIdOf(req);
  const s = await queryOne(`SELECT * FROM hr_surveys WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!s) throw notFound('Survey');
  if (s.status === 'closed') throw conflict('A closed survey stays closed. Make a new one.', 'CLOSED');
  if (b.status === 'open' && s.status !== 'draft') throw conflict('It is already open.', 'OPEN');
  await exec(`UPDATE hr_surveys SET status = $2 WHERE id = $1`, [s.id, b.status]);
  if (b.status === 'open') {
    const staff = (await query(`SELECT user_id FROM hr_employees WHERE org_id = $1 AND status = 'active'`, [orgId])).map((r: any) => r.user_id);
    await tell(orgId, staff, `Survey: ${s.title}`, s.anonymous ? 'Your answers are anonymous: HR sees only totals, and only once at least 3 people answered.' : 'Your name is shown with your answers.', '/hrms/me/surveys');
  }
  await audit({ orgId, actor: req.user, action: `hr.survey_${b.status}`, entityType: 'hr_survey', entityId: s.id, req });
  ok(res, { saved: true });
}));
/** Totals per question. For anonymous surveys nothing is shown under 3 answers, and text answers are shuffled with no names or dates. */
workRouter.get('/surveys/:id/results', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await queryOne(`SELECT * FROM hr_surveys WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!s) throw notFound('Survey');
  const sv = shapeSurvey(s);
  const answers = await query(`SELECT a.answers, a.user_id, u.full_name FROM hr_survey_answers a LEFT JOIN users u ON u.id = a.user_id WHERE a.survey_id = $1`, [s.id]);
  const invited = Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND status = 'active'`, [orgId])).n);
  if (sv.anonymous && answers.length < MIN_ANSWERS) return ok(res, { survey: sv, answers: answers.length, invited, hidden: true, min: MIN_ANSWERS, questions: [] });
  const list = answers.map((a: any) => ({ ...json<Record<string, unknown>>(a.answers, {}), _name: a.full_name }));
  const questions = sv.questions.map((q: any) => {
    const vals = list.map((a: any) => a[q.key]).filter((v: unknown) => v != null && v !== '');
    if (q.type === 'enps' || q.type === 'scale') {
      const nums = vals.map(Number).filter((n: number) => !Number.isNaN(n)); const avg = nums.length ? Math.round(nums.reduce((t: number, n: number) => t + n, 0) / nums.length * 10) / 10 : null;
      const out: any = { key: q.key, text: q.text, type: q.type, count: nums.length, average: avg, spread: Object.fromEntries((q.type === 'enps' ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [1, 2, 3, 4, 5]).map((k) => [k, nums.filter((n: number) => n === k).length])) };
      if (q.type === 'enps' && nums.length) { const pro = nums.filter((n: number) => n >= 9).length; const det = nums.filter((n: number) => n <= 6).length; out.enps = Math.round((pro - det) / nums.length * 100); out.promoters = pro; out.detractors = det; out.passives = nums.length - pro - det; }
      return out;
    }
    if (q.type === 'choice') return { key: q.key, text: q.text, type: q.type, count: vals.length, options: Object.fromEntries((q.options ?? []).map((o: string) => [o, vals.filter((v: unknown) => v === o).length])) };
    const texts = sv.anonymous ? [...vals].sort(() => Math.random() - 0.5) : list.filter((a: any) => a[q.key]).map((a: any) => `${a._name}: ${a[q.key]}`);
    return { key: q.key, text: q.text, type: q.type, count: vals.length, texts: texts.map(String) };
  });
  ok(res, { survey: sv, answers: answers.length, invited, hidden: false, questions });
}));
mySelfRouter.get('/surveys', wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, me(req)); const d = await today(orgId);
  const rows = await query(`SELECT s.*, (SELECT 1 FROM hr_survey_done x WHERE x.survey_id = s.id AND x.user_id = $2) AS done FROM hr_surveys s WHERE s.org_id = $1 AND s.status = 'open' AND (s.closes_on IS NULL OR s.closes_on >= $3) ORDER BY s.created_at DESC`, [orgId, me(req), d]);
  ok(res, rows.map((s: any) => ({ ...shapeSurvey(s), done: !!s.done })));
}));
mySelfRouter.post('/surveys/:id', limit('hr survey', 10), wrap(async (req, res) => {
  const b = parse(z.object({ answers: z.record(z.string().max(40), z.union([z.string().max(2000), z.number()])) }), req.body); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const s = await queryOne(`SELECT * FROM hr_surveys WHERE id = $1 AND org_id = $2 AND status = 'open'`, [parse(uuid, req.params.id), orgId]); if (!s) throw notFound('Open survey');
  const d = await today(orgId); if (s.closes_on && String(s.closes_on instanceof Date ? s.closes_on.toISOString() : s.closes_on).slice(0, 10) < d) throw conflict('This survey has closed.', 'CLOSED');
  const clean: Record<string, unknown> = {};
  for (const q of shapeSurvey(s).questions) {
    const v = b.answers[q.key]; if (v == null || v === '') continue;
    if (q.type === 'enps' && !(Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 10)) throw badRequest(`Pick 0 to 10 for "${q.text}".`);
    if (q.type === 'scale' && !(Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 5)) throw badRequest(`Pick 1 to 5 for "${q.text}".`);
    if (q.type === 'choice' && !(q.options ?? []).includes(String(v))) throw badRequest(`Pick one of the choices for "${q.text}".`);
    clean[q.key] = q.type === 'enps' || q.type === 'scale' ? Number(v) : String(v).slice(0, 2000);
  }
  if (!Object.keys(clean).length) throw badRequest('Answer at least one question.');
  await tx(async (db) => {
    const r = await exec(`INSERT IGNORE INTO hr_survey_done (survey_id, user_id) VALUES ($1,$2)`, [s.id, me(req)], db);
    if (!r.affectedRows) throw conflict('You have already answered this survey.', 'DONE');
    await exec(`INSERT INTO hr_survey_answers (id, survey_id, user_id, answers, created_on) VALUES ($1,$2,$3,$4,$5)`, [newId(), s.id, s.anonymous ? null : me(req), JSON.stringify(clean), d], db);
  });
  ok(res, { saved: true }, undefined, 201);
}));

// ================================================================== 18. document and contract expiry reminders
/** One pass: remind the employee and HR at each reminder point (default 30, 7 and 0 days before), once per point. */
export async function runExpiryOnce(orgFilter?: string) {
  const orgs = orgFilter ? [{ org_id: orgFilter }] : await query(`SELECT DISTINCT org_id FROM hr_employees`);
  let sent = 0;
  for (const { org_id: orgId } of orgs) {
    const s = await settingsOf(orgId); const stages = [...new Set(s.doc_remind_days)].sort((a, b) => b - a); if (!stages.length) continue;
    const d = await today(orgId); const horizon = addDays(d, stages[0]!);
    const stageFor = (exp: string) => { const left = Math.round((new Date(exp).getTime() - new Date(d).getTime()) / 86400_000); let st: number | null = null; for (const x of stages) if (left <= x) st = x; return { left, st }; };
    const hr = await hrPeople(orgId);
    const docs = await query(`SELECT d.id, d.user_id, d.category, DATE_FORMAT(d.expires_on, '%Y-%m-%d') AS exp, d.reminded_stage, u.full_name FROM hr_documents d JOIN users u ON u.id = d.user_id
       JOIN hr_employees e ON e.org_id = d.org_id AND e.user_id = d.user_id WHERE d.org_id = $1 AND d.expires_on IS NOT NULL AND d.expires_on <= $2 AND e.status <> 'exited'`, [orgId, horizon]);
    for (const x of docs) {
      const { left, st } = stageFor(x.exp); if (st == null || (x.reminded_stage != null && Number(x.reminded_stage) <= st)) continue;
      await exec(`UPDATE hr_documents SET reminded_stage = $2 WHERE id = $1`, [x.id, st]);
      const when = left < 0 ? `expired on ${x.exp}` : left === 0 ? 'expires today' : `expires in ${left} day(s), on ${x.exp}`;
      await tell(orgId, [x.user_id], `Your ${x.category} ${when}`, 'Upload the renewed document in My documents.', '/hrms/me/documents');
      await tell(orgId, hr.filter((u) => u !== x.user_id), `${x.full_name}: ${x.category} ${when}`, 'Document expiry reminder.', `/hrms/employees/${x.user_id}`);
      await act(orgId, x.user_id, null, 'document_expiry_reminder', `${x.category} ${when}`); sent++;
    }
    const cons = await query(`SELECT e.user_id, u.full_name, DATE_FORMAT(e.contract_end, '%Y-%m-%d') AS exp, e.contract_reminded_stage, e.reporting_manager_id FROM hr_employees e JOIN users u ON u.id = e.user_id
       WHERE e.org_id = $1 AND e.contract_end IS NOT NULL AND e.contract_end <= $2 AND e.status <> 'exited'`, [orgId, horizon]);
    for (const c of cons) {
      const { left, st } = stageFor(c.exp); if (st == null || (c.contract_reminded_stage != null && Number(c.contract_reminded_stage) <= st)) continue;
      await exec(`UPDATE hr_employees SET contract_reminded_stage = $3 WHERE org_id = $1 AND user_id = $2`, [orgId, c.user_id, st]);
      const when = left < 0 ? `ended on ${c.exp}` : left === 0 ? 'ends today' : `ends in ${left} day(s), on ${c.exp}`;
      await tell(orgId, [...hr, ...(c.reporting_manager_id ? [c.reporting_manager_id] : [])].filter((u) => u !== c.user_id), `${c.full_name}'s contract ${when}`, 'Renew it or plan the exit.', `/hrms/employees/${c.user_id}`);
      await act(orgId, c.user_id, null, 'contract_end_reminder', `Contract ${when}`); sent++;
    }
  }
  return { sent };
}
let timer: NodeJS.Timeout | null = null;
export function startExpiryWorker() {
  if (timer) return; let busy = false;
  const run = () => { if (busy) return; busy = true; runExpiryOnce().catch((e) => logger.warn({ err: e }, 'expiry reminders failed')).finally(() => { busy = false; }); };
  timer = setInterval(run, 60 * 60_000); timer.unref?.(); setTimeout(run, 30_000).unref?.();
}

// ================================================================== Phase 59 settings (kept apart from the older settings form)
workRouter.get('/settings', read, wrap(async (req, res) => {
  const s = await settingsOf(orgIdOf(req));
  ok(res, { regularization_limit: s.regularization_limit, manager_approvals: s.manager_approvals, leave_away_warn_pct: s.leave_away_warn_pct, wa_self_service: s.wa_self_service,
    doc_remind_days: s.doc_remind_days, tds_old_slabs: s.tds_old_slabs, tds_old_rebate_upto: s.tds_old_rebate_upto_paise / 100, tds_old_standard_deduction: s.tds_old_standard_deduction_paise / 100 });
}));
workRouter.put('/settings', manage, wrap(async (req, res) => {
  const b = parse(z.object({ regularization_limit: z.coerce.number().int().min(0).max(31).nullable(), manager_approvals: z.boolean(), leave_away_warn_pct: z.coerce.number().int().min(1).max(100),
    wa_self_service: z.boolean(), doc_remind_days: z.array(z.coerce.number().int().min(0).max(365)).min(1).max(6),
    tds_old_slabs: z.array(z.object({ upto: z.coerce.number().positive().nullable(), rate: z.coerce.number().min(0).max(50) })).min(1).max(10),
    tds_old_rebate_upto: z.coerce.number().min(0).max(100000000), tds_old_standard_deduction: z.coerce.number().min(0).max(10000000) }), req.body);
  const orgId = orgIdOf(req); await settingsOf(orgId);
  if (b.tds_old_slabs.filter((x) => x.upto == null).length !== 1) throw badRequest('Exactly one tax slab must be open-ended (no upper limit).');
  await exec(`UPDATE hr_settings SET regularization_limit = $2, manager_approvals = $3, leave_away_warn_pct = $4, wa_self_service = $5, doc_remind_days = $6, tds_old_slabs = $7, tds_old_rebate_upto_paise = $8, tds_old_standard_deduction_paise = $9 WHERE org_id = $1`,
    [orgId, b.regularization_limit, b.manager_approvals, b.leave_away_warn_pct, b.wa_self_service, [...new Set(b.doc_remind_days)].sort((x, y) => y - x).join(','), JSON.stringify(b.tds_old_slabs), toPaise(b.tds_old_rebate_upto), toPaise(b.tds_old_standard_deduction)]);
  await audit({ orgId, actor: req.user, action: 'hr.settings_59', entityType: 'hr_settings', entityId: null, next: b, req });
  ok(res, { saved: true });
}));
