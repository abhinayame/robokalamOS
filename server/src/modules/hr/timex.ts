import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Params, exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { aiConfigured, runAi } from '../../lib/ai.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';
import { toPaise } from '../fees/money.js';
import { APPROVER_LABEL, chainGate, chainStatus, currentStep, mayDecideStep, shapeSteps, stepsOf, type Approver, type ChainKind } from './chain.js';
import { act, addDays, holidaySet, hrPeople, localHM, selfOf, settingsOf, tell, toMin, today, tzOf, weekOffs, weekday } from './common.js';
import { storeHrFile } from './self.js';
import { busyReasons, loadAround, skillFit, trainers } from './staffing.js';

/**
 * Phase 61, time and requests:
 *  6. Timesheets per workshop, partner school, batch or internal work: cost per project and billing per school.
 *  7. Extra time: the days attendance shows work beyond the shift (or on a holiday / week-off), ready to claim as overtime or comp-off
 *     through the existing request (HR still approves it).
 *  8. Multi-step approvals: the rules, the approvals inbox and one place to decide.
 * 13. Travel requests and advances, settled against the trip's expense claims.
 * 14. Reading a bill photo with the AI service to fill the claim; the staff member checks every value before saving.
 * 18. Substitutes: when a trainer's leave is approved, their classes and workshops are offered to free trainers with the right skills.
 * Mounted at /api/hr/timex (HR and approvers) and /api/hr/timex-me (the employee).
 */
export const timexRouter = Router();
export const timexMe = Router();
timexRouter.use(requireOrg); timexMe.use(requireOrg, requirePerm('hr:self'));
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage'); const confirm = requirePerm('hr:payroll_confirm');
const approver = requireAnyPerm('hr:self', 'hr:manage', 'hr:payroll_confirm');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const me = (req: Request) => req.user!.id;
const rs = (p: unknown) => (p == null ? null : Number(p) / 100);
const ymdOf = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const monthEnd = (m: string) => addDays(`${addDays(`${m}-01`, 32).slice(0, 7)}-01`, -1);
const localDay = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);

// ================================================================== 6. timesheets
const KINDS = ['workshop', 'school', 'batch', 'internal'] as const;
type Kind = (typeof KINDS)[number];
async function projectName(orgId: string, kind: Kind, id: string | null | undefined) {
  if (kind === 'internal') return null;
  if (!id) throw badRequest('Choose the workshop, school or batch.');
  const r = kind === 'workshop' ? await queryOne(`SELECT CONCAT(school_name, ' workshop, ', DATE_FORMAT(workshop_date, '%d %b %Y')) AS n FROM school_workshops WHERE id = $1 AND org_id = $2`, [id, orgId])
    : kind === 'school' ? await queryOne(`SELECT name AS n FROM demo_partners WHERE id = $1 AND org_id = $2`, [id, orgId])
      : await queryOne(`SELECT name AS n FROM batches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [id, orgId]);
  if (!r) throw notFound(kind === 'workshop' ? 'Workshop' : kind === 'school' ? 'School' : 'Batch');
  return String(r.n);
}
const shapeTs = (t: any) => ({ id: t.id, user_id: t.user_id, full_name: t.full_name ?? null, work_date: ymdOf(t.work_date), project_kind: t.project_kind, project_id: t.project_id, label: t.label, minutes: Number(t.minutes),
  billable: !!t.billable, note: t.note, status: t.status, decision_note: t.decision_note, created_at: t.created_at });
timexMe.get('/timesheet-projects', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await today(orgId);
  ok(res, {
    workshops: await query(`SELECT id, school_name, DATE_FORMAT(workshop_date, '%Y-%m-%d') AS workshop_date FROM school_workshops WHERE org_id = $1 AND status <> 'cancelled' AND workshop_date BETWEEN $2 AND $3 ORDER BY workshop_date DESC LIMIT 200`, [orgId, addDays(d, -90), addDays(d, 30)]),
    schools: await query(`SELECT id, name FROM demo_partners WHERE org_id = $1 AND active = TRUE ORDER BY name LIMIT 500`, [orgId]),
    batches: await query(`SELECT b.id, b.name FROM batches b WHERE b.org_id = $1 AND b.deleted_at IS NULL AND b.status IN ('upcoming','active') ORDER BY b.name LIMIT 500`, [orgId]),
  });
}));
timexMe.get('/timesheets', wrap(async (req, res) => {
  const q = parse(z.object({ from: date.optional(), to: date.optional() }), req.query); const orgId = orgIdOf(req); const d = await today(orgId);
  const from = q.from ?? `${d.slice(0, 7)}-01`; const to = q.to ?? d;
  ok(res, (await query(`SELECT * FROM hr_timesheets WHERE org_id = $1 AND user_id = $2 AND work_date BETWEEN $3 AND $4 ORDER BY work_date DESC, created_at DESC`, [orgId, me(req), from, to])).map(shapeTs));
}));
timexMe.post('/timesheets', limit('hr timesheet', 60), wrap(async (req, res) => {
  const b = parse(z.object({ work_date: date, project_kind: z.enum(KINDS), project_id: uuid.nullish(), label: z.string().trim().max(160).nullish(), minutes: z.coerce.number().int().min(15, 'At least 15 minutes.').max(1440),
    billable: z.boolean().default(false), note: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req); await selfOf(orgId, me(req)); const d = await today(orgId);
  if (b.work_date > d) throw badRequest('Log time for today or an earlier day.');
  if (b.work_date < addDays(d, -45)) throw badRequest('Time older than 45 days cannot be added. Ask HR.');
  const name = await projectName(orgId, b.project_kind, b.project_id);
  const label = b.label || name; if (!label) throw badRequest('Say what the internal work was.');
  const day = Number((await queryOne(`SELECT COALESCE(SUM(minutes),0) AS m FROM hr_timesheets WHERE org_id = $1 AND user_id = $2 AND work_date = $3 AND status <> 'rejected'`, [orgId, me(req), b.work_date])).m);
  if (day + b.minutes > 1440) throw badRequest(`That day already has ${Math.floor(day / 60)}h ${day % 60}m logged.`);
  const id = newId();
  await exec(`INSERT INTO hr_timesheets (id, org_id, user_id, work_date, project_kind, project_id, label, minutes, billable, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, orgId, me(req), b.work_date, b.project_kind, b.project_kind === 'internal' ? null : b.project_id, label.slice(0, 160), b.minutes, b.billable && b.project_kind !== 'internal', b.note || null]);
  ok(res, { id }, undefined, 201);
}));
timexMe.delete('/timesheets/:id', wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_timesheets WHERE id = $1 AND org_id = $2 AND user_id = $3 AND status = 'submitted'`, [parse(uuid, req.params.id), orgIdOf(req), me(req)]);
  if (!r.affectedRows) throw notFound('Entry waiting for approval'); ok(res, { deleted: true });
}));
timexRouter.get('/timesheets', read, wrap(async (req, res) => {
  const q = parse(z.object({ from: date.optional(), to: date.optional(), status: z.enum(['submitted', 'approved', 'rejected']).optional(), user_id: uuid.optional() }), req.query);
  const orgId = orgIdOf(req); const d = await today(orgId); const p = new Params();
  let w = `t.org_id = ${p.add(orgId)} AND t.work_date BETWEEN ${p.add(q.from ?? `${d.slice(0, 7)}-01`)} AND ${p.add(q.to ?? d)}`;
  if (q.status) w += ` AND t.status = ${p.add(q.status)}`; if (q.user_id) w += ` AND t.user_id = ${p.add(q.user_id)}`;
  ok(res, (await query(`SELECT t.*, u.full_name FROM hr_timesheets t JOIN users u ON u.id = t.user_id WHERE ${w} ORDER BY t.status = 'submitted' DESC, t.work_date DESC LIMIT 1000`, p.values)).map(shapeTs));
}));
timexRouter.post('/timesheets/decide', manage, wrap(async (req, res) => {
  const b = parse(z.object({ ids: z.array(uuid).min(1).max(500), decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const p = new Params();
  const r: any = await exec(`UPDATE hr_timesheets SET status = ${p.add(b.decision)}, decided_by = ${p.add(me(req))}, decided_at = NOW(3), decision_note = ${p.add(b.note || null)}
     WHERE org_id = ${p.add(orgId)} AND status = 'submitted' AND user_id <> ${p.add(me(req))} AND id IN ${p.in(b.ids)}`, p.values);
  ok(res, { decided: Number(r.affectedRows), note: Number(r.affectedRows) < b.ids.length ? 'Entries already decided, or your own, were left alone.' : null });
}));
timexRouter.get('/bill-rates', read, wrap(async (req, res) => ok(res, (await query(`SELECT project_kind, project_id, rate_paise FROM hr_bill_rates WHERE org_id = $1`, [orgIdOf(req)])).map((r: any) => ({ project_kind: r.project_kind, project_id: r.project_id, rate: rs(r.rate_paise) })))));
timexRouter.put('/bill-rates', manage, wrap(async (req, res) => {
  const b = parse(z.object({ project_kind: z.enum(['workshop', 'school', 'batch']), project_id: uuid, rate: z.coerce.number().min(0).max(1_000_000).nullable() }), req.body); const orgId = orgIdOf(req);
  await projectName(orgId, b.project_kind, b.project_id);
  if (b.rate == null) await exec(`DELETE FROM hr_bill_rates WHERE org_id = $1 AND project_kind = $2 AND project_id = $3`, [orgId, b.project_kind, b.project_id]);
  else await exec(`INSERT INTO hr_bill_rates (id, org_id, project_kind, project_id, rate_paise, updated_by) VALUES ($1,$2,$3,$4,$5,$6) ON DUPLICATE KEY UPDATE rate_paise = VALUES(rate_paise), updated_by = VALUES(updated_by)`,
    [newId(), orgId, b.project_kind, b.project_id, toPaise(b.rate), me(req)]);
  ok(res, { saved: true });
}));
/** What an hour of this person costs: monthly pay over their usual working hours in a month (shift length × working days). */
export async function hourlyCosts(orgId: string, userIds: string[]) {
  const out = new Map<string, number | null>(); if (!userIds.length) return out;
  const rows = await query(`SELECT user_id, basic_paise, hra_paise, allowances_paise, shift_start, shift_end, week_offs FROM hr_employees WHERE org_id = $1 AND user_id IN (${userIds.map((_, i) => `$${i + 2}`).join(',')})`, [orgId, ...userIds]);
  for (const u of userIds) {
    const e = rows.find((r: any) => r.user_id === u); if (!e) { out.set(u, null); continue; }
    const gross = Number(e.basic_paise) + Number(e.hra_paise) + Number(e.allowances_paise);
    const shiftH = Math.max(toMin(String(e.shift_end).slice(0, 5)) - toMin(String(e.shift_start).slice(0, 5)), 60) / 60;
    const days = 30.4 * (7 - weekOffs(e.week_offs).size) / 7;
    out.set(u, gross > 0 ? Math.round(gross / (days * shiftH)) : null);
  }
  return out;
}
export async function timesheetReport(orgId: string, from: string, to: string) {
  const rows = await query(`SELECT t.*, u.full_name, w.partner_id, w.school_name FROM hr_timesheets t JOIN users u ON u.id = t.user_id LEFT JOIN school_workshops w ON t.project_kind = 'workshop' AND w.id = t.project_id
     WHERE t.org_id = $1 AND t.work_date BETWEEN $2 AND $3 AND t.status IN ('approved','submitted')`, [orgId, from, to]);
  const rates = await query(`SELECT project_kind, project_id, rate_paise FROM hr_bill_rates WHERE org_id = $1`, [orgId]);
  const rateOf = (k: string, id: string | null) => { const r = rates.find((x: any) => x.project_kind === k && x.project_id === id); return r ? Number(r.rate_paise) : null; };
  const partners = new Map((await query(`SELECT id, name FROM demo_partners WHERE org_id = $1`, [orgId])).map((p: any) => [p.id, p.name]));
  const cost = await hourlyCosts(orgId, [...new Set(rows.map((r: any) => r.user_id as string))]);
  type Acc = { key: string; name: string; kind?: string; minutes: number; billable_minutes: number; pending_minutes: number; cost: number; billing: number; unpriced_minutes: number; unrated_minutes: number };
  const blank = (key: string, name: string, kind?: string): Acc => ({ key, name, kind, minutes: 0, billable_minutes: 0, pending_minutes: 0, cost: 0, billing: 0, unpriced_minutes: 0, unrated_minutes: 0 });
  const projects = new Map<string, Acc>(); const schools = new Map<string, Acc>(); const people = new Map<string, Acc>();
  for (const r of rows) {
    const m = Number(r.minutes); const approved = r.status === 'approved';
    const pk = `${r.project_kind}:${r.project_id ?? r.label}`;
    const sk = r.project_kind === 'school' ? `p:${r.project_id}` : r.project_kind === 'workshop' ? (r.partner_id ? `p:${r.partner_id}` : `n:${r.school_name}`) : null;
    const sname = sk?.startsWith('p:') ? partners.get(sk.slice(2)) ?? 'School' : r.school_name;
    const targets = [projects.get(pk) ?? blank(pk, r.label, r.project_kind), people.get(r.user_id) ?? blank(r.user_id, r.full_name), ...(sk ? [schools.get(sk) ?? blank(sk, sname)] : [])];
    projects.set(pk, targets[0]!); people.set(r.user_id, targets[1]!); if (sk) schools.set(sk, targets[2]!);
    const hour = cost.get(r.user_id) ?? null;
    const rate = r.billable ? (rateOf(r.project_kind, r.project_id) ?? (r.partner_id ? rateOf('school', r.partner_id) : null)) : null;
    for (const a of targets) {
      if (!approved) { a.pending_minutes += m; continue; }
      a.minutes += m;
      if (hour == null) a.unpriced_minutes += m; else a.cost += hour * m / 60;
      if (r.billable) { a.billable_minutes += m; if (rate == null) a.unrated_minutes += m; else a.billing += rate * m / 60; }
    }
  }
  const out = (a: Acc) => ({ ...a, hours: +(a.minutes / 60).toFixed(2), billable_hours: +(a.billable_minutes / 60).toFixed(2), pending_hours: +(a.pending_minutes / 60).toFixed(2), cost: Math.round(a.cost) / 100, billing: Math.round(a.billing) / 100 });
  const sum = (k: 'cost' | 'billing') => Math.round([...people.values()].reduce((t, a) => t + a[k], 0)) / 100;
  return { from, to, projects: [...projects.values()].map(out).sort((a, b) => b.cost - a.cost), schools: [...schools.values()].map(out).sort((a, b) => b.billing - a.billing), people: [...people.values()].map(out),
    totals: { cost: sum('cost'), billing: sum('billing'), hours: +([...people.values()].reduce((t, a) => t + a.minutes, 0) / 60).toFixed(2) },
    notes: ['Only approved entries are counted; entries waiting for approval are shown as "pending".', 'An hour costs the person\'s monthly pay over their usual working hours in a month.',
      'Billing uses the hourly rate set for the workshop or school; billable time without a rate is listed as "no rate".'] };
}
timexRouter.get('/timesheets/report', read, wrap(async (req, res) => {
  const q = parse(z.object({ from: date, to: date }), req.query); if (q.to < q.from) throw badRequest('The end date is before the start date.');
  ok(res, await timesheetReport(orgIdOf(req), q.from, q.to));
}));

// ================================================================== 7. extra time from attendance
async function extraTime(orgId: string, emp: any, month: string, minExtra: number) {
  const from = `${month}-01`; const to = monthEnd(month);
  const days = await query(`SELECT DATE_FORMAT(work_date, '%Y-%m-%d') AS d, COALESCE(SUM(minutes),0) AS m, SUM(check_out_at IS NULL) AS open FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND work_date BETWEEN $3 AND $4 GROUP BY work_date ORDER BY work_date`,
    [orgId, emp.user_id, from, to]);
  const hol = await holidaySet(orgId, from, to); const offs = weekOffs(emp.week_offs);
  const shift = Math.max(toMin(String(emp.shift_end).slice(0, 5)) - toMin(String(emp.shift_start).slice(0, 5)), 0);
  const asked = await query(`SELECT DATE_FORMAT(work_date, '%Y-%m-%d') AS d, kind, status, minutes, days FROM hr_requests WHERE org_id = $1 AND user_id = $2 AND kind IN ('overtime','comp_off') AND status IN ('pending','approved') AND work_date BETWEEN $3 AND $4`, [orgId, emp.user_id, from, to]);
  const out = [];
  for (const x of days) {
    if (Number(x.open)) continue;
    const off = offs.has(weekday(x.d)) || hol.has(x.d); const worked = Number(x.m); const extra = off ? worked : worked - shift;
    if (extra < minExtra) continue;
    out.push({ date: x.d, worked_minutes: worked, shift_minutes: shift, extra_minutes: extra, off_day: off, claimed: asked.filter((a: any) => a.d === x.d).map((a: any) => ({ kind: a.kind, status: a.status })) });
  }
  return out;
}
timexMe.get('/extra-time', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req)); const s = await settingsOf(orgId);
  const month = parse(z.object({ month: monthQ.optional() }), req.query).month ?? (await today(orgId)).slice(0, 7);
  ok(res, { month, days: await extraTime(orgId, e, month, s.ot_min_minutes), overtime_paid: s.ot_enabled, min_minutes: s.ot_min_minutes, comp_off_expiry_days: s.comp_off_expiry_days,
    note: 'From your check-ins. Claim a day as overtime or (for a holiday or week-off) as a comp-off; HR approves it as usual.' });
}));
timexRouter.get('/extra-time', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId); const month = parse(z.object({ month: monthQ }), req.query).month;
  const emps = await query(`SELECT e.*, u.full_name FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status <> 'exited' ORDER BY u.full_name`, [orgId]);
  const out = [];
  for (const e of emps) {
    const days = await extraTime(orgId, e, month, s.ot_min_minutes); if (!days.length) continue;
    const open = days.filter((d) => !d.claimed.length);
    out.push({ user_id: e.user_id, full_name: e.full_name, employee_code: e.employee_code, days, unclaimed_days: open.length, unclaimed_minutes: open.reduce((a, d) => a + d.extra_minutes, 0) });
  }
  ok(res, { month, people: out, min_minutes: s.ot_min_minutes, overtime_paid: s.ot_enabled });
}));

// ================================================================== 8. approval rules, inbox, decisions
const ruleIn = z.object({ kind: z.enum(['leave', 'claim', 'travel', 'request']), min_amount: z.coerce.number().min(0).max(10_000_000).nullish(), min_days: z.coerce.number().min(0).max(365).nullish(),
  steps: z.array(z.enum(['manager', 'hr', 'owner'])).min(1).max(3).refine((a) => new Set(a).size === a.length, 'Each approver can be in the chain once.') });
const shapeRule = (r: any) => ({ id: r.id, kind: r.kind, min_amount: rs(r.min_amount_paise), min_days: r.min_days == null ? null : Number(r.min_days), steps: typeof r.steps === 'string' ? JSON.parse(r.steps) : r.steps, active: !!r.active, created_at: r.created_at });
timexRouter.get('/approval-rules', read, wrap(async (req, res) => ok(res, (await query(`SELECT * FROM hr_approval_rules WHERE org_id = $1 ORDER BY kind, COALESCE(min_amount_paise, 0), COALESCE(min_days, 0)`, [orgIdOf(req)])).map(shapeRule))));
timexRouter.post('/approval-rules', manage, wrap(async (req, res) => {
  const b = parse(ruleIn, req.body); const orgId = orgIdOf(req);
  if (b.kind === 'leave' && b.min_amount != null) throw badRequest('A leave rule uses days, not an amount.');
  if (b.kind !== 'leave' && b.min_days != null) throw badRequest('Only a leave rule uses days.');
  const t = b.kind === 'leave' ? b.min_days ?? 0 : b.min_amount ?? 0;
  const same = (await query(`SELECT * FROM hr_approval_rules WHERE org_id = $1 AND kind = $2 AND active = TRUE`, [orgId, b.kind])).find((r: any) => (b.kind === 'leave' ? Number(r.min_days ?? 0) : rs(r.min_amount_paise) ?? 0) === t);
  if (same) throw conflict('A rule with the same threshold exists. Switch it off first, or change its threshold.', 'DUPLICATE');
  const id = newId();
  await exec(`INSERT INTO hr_approval_rules (id, org_id, kind, min_amount_paise, min_days, steps, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [id, orgId, b.kind, b.min_amount == null ? null : toPaise(b.min_amount), b.min_days ?? null, JSON.stringify(b.steps), me(req)]);
  await audit({ orgId, actor: req.user, action: 'hr.approval_rule_added', entityType: 'hr_approval_rule', entityId: id, next: b, req });
  ok(res, { id, note: 'Requests already waiting keep the steps they have; new decisions use the rule.' }, undefined, 201);
}));
timexRouter.patch('/approval-rules/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ active: z.boolean() }), req.body); const orgId = orgIdOf(req);
  const r: any = await exec(`UPDATE hr_approval_rules SET active = $3 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId, b.active]);
  if (!r.affectedRows) throw notFound('Rule');
  await audit({ orgId, actor: req.user, action: 'hr.approval_rule_changed', entityType: 'hr_approval_rule', entityId: String(req.params.id), next: b, req });
  ok(res, { saved: true });
}));
const KIND_TITLE: Record<ChainKind, string> = { leave: 'Leave', claim: 'Expense claim', travel: 'Travel', request: 'Attendance request' };
async function pendingOf(orgId: string) {
  const leaves = (await query(`SELECT l.id, l.user_id, u.full_name, l.days, l.leave_type, DATE_FORMAT(l.from_date, '%Y-%m-%d') AS f, DATE_FORMAT(l.to_date, '%Y-%m-%d') AS t, l.reason, l.created_at FROM hr_leaves l JOIN users u ON u.id = l.user_id WHERE l.org_id = $1 AND l.status = 'pending'`, [orgId]))
    .map((l: any) => ({ kind: 'leave' as const, id: l.id, user_id: l.user_id, full_name: l.full_name, m: { days: Number(l.days) }, summary: `${l.leave_type} leave, ${Number(l.days)} day(s): ${l.f}${l.t !== l.f ? ` to ${l.t}` : ''}`, detail: l.reason, created_at: l.created_at }));
  const claims = (await query(`SELECT c.id, c.user_id, u.full_name, c.amount_paise, c.category, c.description, c.created_at FROM hr_claims c JOIN users u ON u.id = c.user_id WHERE c.org_id = $1 AND c.status = 'pending'`, [orgId]))
    .map((c: any) => ({ kind: 'claim' as const, id: c.id, user_id: c.user_id, full_name: c.full_name, m: { amount_paise: Number(c.amount_paise) }, summary: `₹${(Number(c.amount_paise) / 100).toLocaleString('en-IN')} ${c.category}`, detail: c.description, created_at: c.created_at }));
  const trips = (await query(`SELECT t.id, t.user_id, u.full_name, t.estimate_paise, t.advance_paise, t.to_place, t.purpose, DATE_FORMAT(t.depart_on, '%Y-%m-%d') AS d, t.created_at FROM hr_travel t JOIN users u ON u.id = t.user_id WHERE t.org_id = $1 AND t.status = 'pending'`, [orgId]))
    .map((t: any) => ({ kind: 'travel' as const, id: t.id, user_id: t.user_id, full_name: t.full_name, m: { amount_paise: Math.max(Number(t.estimate_paise), Number(t.advance_paise)) }, summary: `Trip to ${t.to_place} on ${t.d}, about ₹${(Number(t.estimate_paise) / 100).toLocaleString('en-IN')}${Number(t.advance_paise) ? `, advance ₹${(Number(t.advance_paise) / 100).toLocaleString('en-IN')}` : ''}`, detail: t.purpose, created_at: t.created_at }));
  const reqs = (await query(`SELECT r.id, r.user_id, u.full_name, r.kind, DATE_FORMAT(r.work_date, '%Y-%m-%d') AS d, r.reason, r.created_at FROM hr_requests r JOIN users u ON u.id = r.user_id WHERE r.org_id = $1 AND r.status = 'pending'`, [orgId]))
    .map((r: any) => ({ kind: 'request' as const, id: r.id, user_id: r.user_id, full_name: r.full_name, m: {}, summary: `${r.kind.replace('_', ' ')} for ${r.d}`, detail: r.reason, created_at: r.created_at }));
  return [...leaves, ...claims, ...trips, ...reqs];
}
/** Requests with a multi-step chain: the ones whose current step is the caller's, and (for HR) every chain still running. */
timexRouter.get('/approvals/inbox', approver, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const all = await pendingOf(orgId); const out = []; const seesAll = req.user!.permissions.has('hr:read');
  for (const x of all) {
    const steps = await stepsOf(orgId, x.kind, x.id, x.user_id, x.m); if (!steps.length) continue;
    const cur = currentStep(steps); if (!cur) continue;
    const mine = x.user_id !== me(req) && await mayDecideStep(req, orgId, cur.approver as Approver, x.user_id);
    if (!mine && !seesAll) continue;
    out.push({ kind: x.kind, kind_label: KIND_TITLE[x.kind], id: x.id, user_id: x.user_id, full_name: x.full_name, summary: x.summary, detail: x.detail, created_at: x.created_at,
      steps: shapeSteps(steps), step_no: cur.step_no, of: steps.length, waiting_for: APPROVER_LABEL[cur.approver as Approver], mine });
  }
  out.sort((a, b) => Number(b.mine) - Number(a.mine) || String(a.created_at).localeCompare(String(b.created_at)));
  ok(res, out);
}));
timexRouter.get('/approvals/status', approver, wrap(async (req, res) => {
  const q = parse(z.object({ kind: z.enum(['leave', 'claim', 'travel', 'request']), ids: z.string().max(4000) }), req.query);
  const ids = q.ids.split(',').filter(Boolean).slice(0, 200).map((i) => parse(uuid, i));
  // only requests of this organization
  const table = { leave: 'hr_leaves', claim: 'hr_claims', travel: 'hr_travel', request: 'hr_requests' }[q.kind];
  const own = ids.length ? (await query(`SELECT id FROM ${table} WHERE org_id = $1 AND id IN (${ids.map((_, i) => `$${i + 2}`).join(',')})`, [orgIdOf(req), ...ids])).map((r: any) => r.id) : [];
  ok(res, await chainStatus(q.kind, own));
}));
timexRouter.post('/approvals/:kind/:id/decide', approver, wrap(async (req, res) => {
  const kind = parse(z.enum(['leave', 'claim', 'travel', 'request']), req.params.kind); const id = parse(uuid, req.params.id);
  const b = parse(z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const out = kind === 'leave' ? await (await import('./admin.js')).decideLeave(req, orgId, id, b)
    : kind === 'claim' ? await (await import('./money.js')).decideClaim(req, orgId, id, b)
      : kind === 'request' ? await (await import('./admin.js')).decideRequest(req, orgId, id, b)
        : await decideTravel(req, orgId, id, b);
  ok(res, out);
}));

// ================================================================== 13. travel requests and advances
const MODES = ['bus', 'train', 'flight', 'car', 'bike', 'other'] as const;
async function tripClaims(tripIds: string[]) {
  if (!tripIds.length) return [];
  return query(`SELECT travel_id, status, COUNT(*) AS n, COALESCE(SUM(amount_paise),0) AS t FROM hr_claims WHERE travel_id IN (${tripIds.map((_, i) => `$${i + 1}`).join(',')}) GROUP BY travel_id, status`, tripIds);
}
const shapeTrip = (t: any, claims: any[]) => {
  const mine = claims.filter((c: any) => c.travel_id === t.id); const sum = (st: string[]) => mine.filter((c: any) => st.includes(c.status)).reduce((a: number, c: any) => a + Number(c.t), 0) / 100;
  return { id: t.id, user_id: t.user_id, full_name: t.full_name ?? null, purpose: t.purpose, from_place: t.from_place, to_place: t.to_place, depart_on: ymdOf(t.depart_on), return_on: ymdOf(t.return_on), mode: t.mode,
    estimate: rs(t.estimate_paise), advance_asked: rs(t.advance_paise), status: t.status, decision_note: t.decision_note, decided_at: t.decided_at,
    advance_paid: rs(t.advance_paid_paise), advance_paid_on: ymdOf(t.advance_paid_on), advance_ref: t.advance_ref, settled_at: t.settled_at, settle_note: t.settle_note,
    claims: { approved: sum(['approved', 'paid']), pending: sum(['pending']), count: mine.filter((c: any) => c.status !== 'cancelled' && c.status !== 'rejected').reduce((a: number, c: any) => a + Number(c.n), 0) }, created_at: t.created_at };
};
timexMe.get('/travel', wrap(async (req, res) => {
  const rows = await query(`SELECT * FROM hr_travel WHERE org_id = $1 AND user_id = $2 ORDER BY depart_on DESC LIMIT 100`, [orgIdOf(req), me(req)]);
  const c = await tripClaims(rows.map((r: any) => r.id)); ok(res, rows.map((r: any) => shapeTrip(r, c)));
}));
timexMe.post('/travel', limit('hr request', 20), wrap(async (req, res) => {
  const b = parse(z.object({ purpose: z.string().trim().min(3, 'Say what the trip is for.').max(300), from_place: z.string().trim().min(2).max(120), to_place: z.string().trim().min(2).max(120), depart_on: date, return_on: date,
    mode: z.enum(MODES), estimate: z.coerce.number().min(0).max(10_000_000), advance: z.coerce.number().min(0).max(10_000_000).default(0) }), req.body);
  const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  if (b.return_on < b.depart_on) throw badRequest('The return date is before the departure.');
  if (b.advance > b.estimate) throw badRequest('The advance cannot be more than the estimated cost.');
  const id = newId();
  await exec(`INSERT INTO hr_travel (id, org_id, user_id, purpose, from_place, to_place, depart_on, return_on, mode, estimate_paise, advance_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, orgId, me(req), b.purpose, b.from_place, b.to_place, b.depart_on, b.return_on, b.mode, toPaise(b.estimate), toPaise(b.advance)]);
  await act(orgId, me(req), me(req), 'travel_requested', `${b.from_place} to ${b.to_place}, ${b.depart_on}`);
  await tell(orgId, (await hrPeople(orgId)).filter((u) => u !== me(req)), `Travel request from ${req.user!.fullName ?? req.user!.email}`, `${b.to_place} on ${b.depart_on}: ${b.purpose}`, '/hrms/travel');
  ok(res, { id }, undefined, 201);
}));
timexMe.post('/travel/:id/cancel', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const t = await queryOne(`SELECT * FROM hr_travel WHERE id = $1 AND org_id = $2 AND user_id = $3`, [parse(uuid, req.params.id), orgId, me(req)]); if (!t) throw notFound('Trip');
  if (!['pending', 'approved'].includes(t.status) || t.advance_paid_paise != null) throw conflict('This trip cannot be cancelled now (an advance was paid, or it is closed). Ask HR.', 'LOCKED');
  if (await queryOne(`SELECT 1 AS x FROM hr_claims WHERE travel_id = $1 AND status IN ('pending','approved','paid')`, [t.id])) throw conflict('Bills are already added to this trip. Ask HR.', 'HAS_CLAIMS');
  await exec(`UPDATE hr_travel SET status = 'cancelled' WHERE id = $1`, [t.id]);
  await exec(`UPDATE hr_approval_steps SET status = 'skipped' WHERE kind = 'travel' AND ref_id = $1 AND status = 'pending'`, [t.id]);
  ok(res, { cancelled: true });
}));
timexRouter.get('/travel', read, wrap(async (req, res) => {
  const q = parse(z.object({ status: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'settled']).optional() }), req.query); const orgId = orgIdOf(req);
  const rows = await query(`SELECT t.*, u.full_name FROM hr_travel t JOIN users u ON u.id = t.user_id WHERE t.org_id = $1 ${q.status ? 'AND t.status = $2' : ''} ORDER BY t.status = 'pending' DESC, t.depart_on DESC LIMIT 300`, [orgId, ...(q.status ? [q.status] : [])]);
  const c = await tripClaims(rows.map((r: any) => r.id)); ok(res, rows.map((r: any) => shapeTrip(r, c)));
}));
timexRouter.get('/travel/:id', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const t = await queryOne(`SELECT t.*, u.full_name FROM hr_travel t JOIN users u ON u.id = t.user_id WHERE t.id = $1 AND t.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!t) throw notFound('Trip');
  const claims = await query(`SELECT id, category, amount_paise, DATE_FORMAT(spent_on, '%Y-%m-%d') AS spent_on, description, status, receipt_file_id FROM hr_claims WHERE travel_id = $1 ORDER BY spent_on`, [t.id]);
  ok(res, { ...shapeTrip(t, await tripClaims([t.id])), claim_list: claims.map((c: any) => ({ ...c, amount: rs(c.amount_paise), amount_paise: undefined })),
    approval: (await chainStatus('travel', [t.id]))[t.id] ?? null });
}));
export async function decideTravel(req: Request, orgId: string, id: string, b: { decision: 'approved' | 'rejected'; note?: string | null }) {
  const t = await queryOne(`SELECT t.*, u.full_name FROM hr_travel t JOIN users u ON u.id = t.user_id WHERE t.id = $1 AND t.org_id = $2`, [id, orgId]); if (!t) throw notFound('Trip');
  if (t.status !== 'pending') throw conflict('This trip was already decided.', 'DECIDED');
  const g = await chainGate(req, orgId, 'travel', id, t.user_id, { amount_paise: Math.max(Number(t.estimate_paise), Number(t.advance_paise)) }, b.decision, b.note, `Trip of ${t.full_name} to ${t.to_place}`);
  if (!g.final) return { saved: true, waiting_for: g.waiting_for, step_no: g.step_no, of: g.of };
  if (!g.chain) {
    if (!req.user!.permissions.has('hr:manage')) throw forbidden('Only HR can decide travel requests.');
    if (t.user_id === me(req) && !req.user!.permissions.has('hr:payroll_confirm')) throw forbidden('Someone else must approve your own trip.');
  }
  const r: any = await exec(`UPDATE hr_travel SET status = $2, decided_by = $3, decided_at = NOW(3), decision_note = $4 WHERE id = $1 AND status = 'pending'`, [t.id, b.decision, me(req), b.note || null]);
  if (!r.affectedRows) throw conflict('This trip was already decided.', 'DECIDED');
  await act(orgId, t.user_id, me(req), `travel_${b.decision}`, `${t.to_place}${b.note ? `: ${b.note}` : ''}`);
  await tell(orgId, [t.user_id], `Your trip to ${t.to_place} was ${b.decision}`, b.decision === 'approved' && Number(t.advance_paise) ? 'The advance will be paid by the accounts team.' : (b.note ?? null), '/hrms/me/travel');
  return { saved: true };
}
timexRouter.post('/travel/:id/decide', manage, wrap(async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).nullish() }), req.body);
  ok(res, await decideTravel(req, orgIdOf(req), parse(uuid, req.params.id), b));
}));
timexRouter.post('/travel/:id/pay-advance', confirm, wrap(async (req, res) => {
  const b = parse(z.object({ amount: z.coerce.number().positive().max(10_000_000), paid_on: date, reference: z.string().trim().min(2, 'Enter the bank / UPI reference.').max(80) }), req.body); const orgId = orgIdOf(req);
  const t = await queryOne(`SELECT * FROM hr_travel WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!t) throw notFound('Trip');
  if (t.status !== 'approved') throw conflict('Approve the trip first.', 'NOT_APPROVED'); if (t.advance_paid_paise != null) throw conflict('The advance is already recorded.', 'PAID');
  if (b.paid_on > await today(orgId)) throw badRequest('The payment date cannot be in the future.');
  await exec(`UPDATE hr_travel SET advance_paid_paise = $2, advance_paid_on = $3, advance_ref = $4 WHERE id = $1`, [t.id, toPaise(b.amount), b.paid_on, b.reference]);
  await act(orgId, t.user_id, me(req), 'travel_advance_paid', `₹${b.amount.toLocaleString('en-IN')} (ref ${b.reference})`);
  await tell(orgId, [t.user_id], 'Travel advance paid', `₹${b.amount.toLocaleString('en-IN')} for your trip to ${t.to_place}. Add your bills to the trip when you are back.`, '/hrms/me/travel');
  await audit({ orgId, actor: req.user, action: 'hr.travel_advance_paid', entityType: 'hr_travel', entityId: t.id, next: { amount: b.amount, ref: b.reference }, req });
  ok(res, { saved: true });
}));
/**
 * Settle a trip: the advance is recovered with the next open salary (one instalment, an advance record HR can change), while the trip's
 * approved bills are paid back with salary as usual. So the person ends up paid the bills minus the advance.
 */
timexRouter.post('/travel/:id/settle', manage, wrap(async (req, res) => {
  const b = parse(z.object({ note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  let summary: any;
  await tx(async (db) => {
    const t = await queryOne(`SELECT * FROM hr_travel WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db); if (!t) throw notFound('Trip');
    if (t.status !== 'approved') throw conflict('Only an approved trip can be settled.', 'NOT_APPROVED');
    if (await queryOne(`SELECT 1 AS x FROM hr_claims WHERE travel_id = $1 AND status = 'pending'`, [t.id], db)) throw conflict('Some bills of this trip are still waiting. Decide them first.', 'PENDING_CLAIMS');
    const bills = Number((await queryOne(`SELECT COALESCE(SUM(amount_paise),0) AS t FROM hr_claims WHERE travel_id = $1 AND status IN ('approved','paid')`, [t.id], db)).t);
    const adv = Number(t.advance_paid_paise ?? 0); let advId: string | null = null; let month: string | null = null;
    if (adv > 0) {
      month = (await today(orgId)).slice(0, 7);
      for (let i = 0; i < 12; i++) {
        const row = await queryOne(`SELECT status FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND pay_month = $3`, [orgId, t.user_id, month], db);
        if (!row || row.status === 'draft') break; month = addDays(`${month}-01`, 32).slice(0, 7);
      }
      advId = newId();
      await exec(`INSERT INTO hr_advances (id, org_id, user_id, amount_paise, instalment_paise, given_on, start_month, payment_ref, note, created_by, kind, purpose, instalments, decided_by, decided_at)
         VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9,'advance',$10,1,$9,NOW(3))`,
        [advId, orgId, t.user_id, adv, ymdOf(t.advance_paid_on), month, t.advance_ref, `Travel advance for the trip to ${t.to_place}, recovered on settlement`, me(req), `Travel advance: ${t.to_place}`.slice(0, 120)], db);
    }
    await exec(`UPDATE hr_travel SET status = 'settled', settled_at = NOW(3), settled_by = $2, settle_advance_id = $3, settle_note = $4 WHERE id = $1`, [t.id, me(req), advId, b.note || null], db);
    await act(orgId, t.user_id, me(req), 'travel_settled', `Bills ₹${(bills / 100).toLocaleString('en-IN')}, advance ₹${(adv / 100).toLocaleString('en-IN')}`, db);
    summary = { bills: bills / 100, advance: adv / 100, balance: (bills - adv) / 100, recovery_month: month, user_id: t.user_id, to: t.to_place };
  });
  await tell(orgId, [summary.user_id], `Your trip to ${summary.to} is settled`, summary.advance ? `Bills ₹${summary.bills.toLocaleString('en-IN')} are paid back with salary and the advance of ₹${summary.advance.toLocaleString('en-IN')} is taken back in ${summary.recovery_month}.` : `Bills ₹${summary.bills.toLocaleString('en-IN')} are paid back with salary.`, '/hrms/me/travel');
  ok(res, { saved: true, bills: summary.bills, advance: summary.advance, balance: summary.balance, recovery_month: summary.recovery_month });
}));

// ================================================================== 14. read a bill photo
const imageMime = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b.subarray(0, 4).toString('hex') === '89504e47' ? 'image/png'
  : b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null;
const billSchema = z.object({ readable: z.boolean(), amount: z.number().nullable(), date: z.string().nullable(), gstin: z.string().nullable(), vendor: z.string().nullable() });
/** Only what is printed and passes a check is kept; everything else is left empty for the person to type. */
export function cleanBill(r: z.infer<typeof billSchema> | null, todayYmd: string) {
  if (!r || !r.readable) return null;
  const amount = typeof r.amount === 'number' && Number.isFinite(r.amount) && r.amount > 0 && r.amount <= 1_000_000 ? Math.round(r.amount * 100) / 100 : null;
  const d = r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.date <= todayYmd && r.date >= '2000-01-01' && !Number.isNaN(new Date(`${r.date}T00:00:00Z`).getTime()) ? r.date : null;
  const g = r.gstin ? r.gstin.replace(/\s+/g, '').toUpperCase() : null;
  const gstin = g && /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g) ? g : null;
  const vendor = r.vendor ? r.vendor.trim().slice(0, 120) || null : null;
  if (amount == null && !d && !gstin && !vendor) return null;
  return { amount, date: d, gstin, vendor };
}
timexMe.post('/bill-read', limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const f = await storeHrFile(req, me(req)); const buf = req.body as Buffer; const mime = imageMime(buf);
  let result: ReturnType<typeof cleanBill> = null; let note: string | null = null; let ai = false;
  if (!mime) note = 'Photos (JPG, PNG or WebP) can be read. The file is attached; type the details yourself.';
  else if (!aiConfigured()) note = 'Bill reading is not set up (no AI key). The photo is attached; type the details yourself.';
  else {
    ai = true;
    const raw = await runAi({ fast: true, system: 'You read Indian shop bills, invoices and receipts from a photo. Report only values that are clearly printed on the bill. If a value is missing, cut off or unclear, return null for it. Never guess or calculate a value that is not printed. The amount is the final total paid, in rupees. The date is the bill date as YYYY-MM-DD. The GSTIN is the seller\'s 15-character GST number. The vendor is the shop or company name.',
      user: 'Read this bill. Set readable to false if it is not a bill or cannot be read.', schema: billSchema, maxTokens: 600, image: { data: buf, mime } });
    result = cleanBill(raw, await today(orgId));
    note = result ? 'Read by AI. Check every value against the bill before saving: you are responsible for the claim.' : 'The bill could not be read clearly. Type the details yourself.';
  }
  const id = newId();
  await exec(`INSERT INTO hr_bill_reads (id, org_id, user_id, file_id, result) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, me(req), f.id, result ? JSON.stringify(result) : null]);
  ok(res, { bill_read_id: id, file_id: f.id, ai, read: result, note }, undefined, 201);
}));

// ================================================================== 18. substitutes
/** After a trainer's leave is approved: their classes and workshops in those days are offered to up to three free trainers with the skills. */
export async function planSubstitutes(orgId: string, leave: any) {
  const tz = await tzOf(orgId); const from = ymdOf(leave.from_date)!; const to = ymdOf(leave.to_date)!;
  const start = zonedToUtc(from, '00:00', tz); const end = zonedToUtc(addDays(to, 1), '00:00', tz);
  const absent = leave.user_id as string; const who = (await queryOne(`SELECT full_name FROM users WHERE id = $1`, [absent]))?.full_name ?? 'A trainer';
  const sessions = await query(`SELECT s.id, s.starts_at, s.ends_at, s.batch_id, b.name, b.course_id FROM class_sessions s JOIN batches b ON b.id = s.batch_id
     JOIN teacher_batch_memberships t ON t.batch_id = s.batch_id AND t.teacher_user_id = $2 AND t.status = 'active'
     WHERE s.org_id = $1 AND s.status = 'scheduled' AND s.substitute_user_id IS NULL AND s.starts_at >= $3 AND s.starts_at < $4 ORDER BY s.starts_at`, [orgId, absent, start, end]);
  const shops = await query(`SELECT id, school_name, DATE_FORMAT(workshop_date, '%Y-%m-%d') AS d FROM school_workshops WHERE org_id = $1 AND trainer_id = $2 AND status IN ('requested','confirmed') AND workshop_date BETWEEN $3 AND $4`, [orgId, absent, from, to]);
  if (!sessions.length && !shops.length) return { needs: 0, offered: 0 };
  const pool = (await trainers(orgId)).filter((t: any) => t.id !== absent);
  let needs = 0; let offered = 0;
  const offer = async (needId: string, title: string, when: string, ymd: string, s: Date, e: Date, courseId: string | null, except: { sessionId?: string; workshopId?: string }) => {
    const free = [];
    for (const t of pool) if (!(await busyReasons(orgId, t.id, s, e, ymd, except)).length) free.push(t);
    const fit = await skillFit(orgId, courseId, free.map((t: any) => t.id), ymd);
    const ranked = [];
    for (const t of free) {
      const f = fit.get(t.id)!; if (f.needed && f.met < f.needed) continue;
      ranked.push({ t, f, load: await loadAround(orgId, t.id, ymd) });
    }
    ranked.sort((a, b) => b.f.score - a.f.score || a.load - b.load);
    const top = ranked.slice(0, 3);
    if (!top.length) {
      await exec(`UPDATE hr_sub_needs SET status = 'none_found' WHERE id = $1`, [needId]);
      await tell(orgId, await hrPeople(orgId), 'No substitute found', `${title} on ${when}: ${who} is on leave and no free trainer with the right skills was found.`, '/hrms/substitutes');
      return;
    }
    for (const x of top) {
      const reasons = [x.f.needed ? `has all ${x.f.needed} skill(s) the course needs` : 'free at that time', `${x.load} class(es) that week`].join(', ');
      await exec(`INSERT IGNORE INTO hr_sub_offers (id, org_id, need_id, user_id, score, reasons) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, needId, x.t.id, x.f.score, reasons]);
      offered++;
    }
    await tell(orgId, top.map((x) => x.t.id), 'Can you take a class?', `${title} on ${when}. ${who} is on leave. The first to accept takes it.`, '/hrms/me/substitute');
  };
  for (const s of sessions) {
    const st = new Date(s.starts_at); const en = s.ends_at ? new Date(s.ends_at) : new Date(st.getTime() + 3600_000); const ymd = localDay(st, tz);
    const id = newId();
    const r: any = await exec(`INSERT IGNORE INTO hr_sub_needs (id, org_id, leave_id, absent_user_id, kind, session_id, work_date, title) VALUES ($1,$2,$3,$4,'class',$5,$6,$7)`, [id, orgId, leave.id, absent, s.id, ymd, `${s.name} class`]);
    if (!r.affectedRows) continue; needs++;
    await offer(id, `${s.name} class`, `${ymd} at ${localHM(st, tz)}`, ymd, st, en, s.course_id, { sessionId: s.id });
  }
  for (const w of shops) {
    const id = newId();
    const r: any = await exec(`INSERT IGNORE INTO hr_sub_needs (id, org_id, leave_id, absent_user_id, kind, workshop_id, work_date, title) VALUES ($1,$2,$3,$4,'workshop',$5,$6,$7)`, [id, orgId, leave.id, absent, w.id, w.d, `Workshop at ${w.school_name}`]);
    if (!r.affectedRows) continue; needs++;
    await offer(id, `Workshop at ${w.school_name}`, w.d, w.d, zonedToUtc(w.d, '00:00', tz), zonedToUtc(addDays(w.d, 1), '00:00', tz), null, { workshopId: w.id });
  }
  if (needs) await tell(orgId, await hrPeople(orgId), `Substitutes being found for ${who}`, `${needs} class(es) or workshop(s) during the approved leave were offered to free trainers.`, '/hrms/substitutes');
  return { needs, offered };
}
/** Leave cancelled: needs not yet filled are closed (filled ones stay until HR undoes them). */
export async function cancelSubstitutes(orgId: string, leaveId: string) {
  const open = await query(`SELECT id FROM hr_sub_needs WHERE org_id = $1 AND leave_id = $2 AND status IN ('open','none_found')`, [orgId, leaveId]);
  for (const n of open) { await exec(`UPDATE hr_sub_needs SET status = 'cancelled' WHERE id = $1`, [n.id]); await exec(`UPDATE hr_sub_offers SET status = 'closed' WHERE need_id = $1 AND status = 'offered'`, [n.id]); }
  return open.length;
}
const shapeNeed = (n: any) => ({ id: n.id, kind: n.kind, title: n.title, work_date: ymdOf(n.work_date), status: n.status, absent_user_id: n.absent_user_id, absent_name: n.absent_name ?? null,
  filled_by: n.filled_by, filled_name: n.filled_name ?? null, filled_at: n.filled_at, starts_at: n.starts_at ?? null, meeting_url: n.meeting_url ?? null, session_id: n.session_id, workshop_id: n.workshop_id });
const needSql = `SELECT n.*, a.full_name AS absent_name, f.full_name AS filled_name, s.starts_at, s.meeting_url FROM hr_sub_needs n JOIN users a ON a.id = n.absent_user_id LEFT JOIN users f ON f.id = n.filled_by LEFT JOIN class_sessions s ON s.id = n.session_id`;
timexMe.get('/substitute', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT o.id AS offer_id, o.status AS offer_status, o.reasons, n.*, a.full_name AS absent_name, s.starts_at, s.meeting_url FROM hr_sub_offers o JOIN hr_sub_needs n ON n.id = o.need_id JOIN users a ON a.id = n.absent_user_id LEFT JOIN class_sessions s ON s.id = n.session_id
     WHERE o.org_id = $1 AND o.user_id = $2 AND (o.status = 'offered' OR (o.status = 'accepted' AND n.work_date >= DATE_SUB(CURDATE(), INTERVAL 7 DAY))) ORDER BY n.work_date`, [orgId, me(req)]);
  const tz = await tzOf(orgId);
  ok(res, rows.map((r: any) => ({ offer_id: r.offer_id, offer_status: r.offer_status, reasons: r.reasons, ...shapeNeed(r), time: r.starts_at ? localHM(new Date(r.starts_at), tz) : null, open: r.status === 'open' })));
}));
timexMe.post('/substitute/:offerId/:answer', wrap(async (req, res) => {
  const answer = parse(z.enum(['accept', 'decline']), req.params.answer); const orgId = orgIdOf(req); const offerId = parse(uuid, req.params.offerId);
  let need: any;
  await tx(async (db) => {
    const o = await queryOne(`SELECT * FROM hr_sub_offers WHERE id = $1 AND org_id = $2 AND user_id = $3 FOR UPDATE`, [offerId, orgId, me(req)], db); if (!o) throw notFound('Offer');
    if (o.status !== 'offered') throw conflict('You already answered this.', 'ANSWERED');
    need = await queryOne(`SELECT n.*, s.batch_id, s.starts_at, s.ends_at FROM hr_sub_needs n LEFT JOIN class_sessions s ON s.id = n.session_id WHERE n.id = $1 FOR UPDATE`, [o.need_id], db);
    if (answer === 'decline') {
      await exec(`UPDATE hr_sub_offers SET status = 'declined', answered_at = NOW(3) WHERE id = $1`, [o.id], db);
      const left = Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_sub_offers WHERE need_id = $1 AND status = 'offered'`, [o.need_id], db)).n);
      if (!left && need.status === 'open') { await exec(`UPDATE hr_sub_needs SET status = 'none_found' WHERE id = $1`, [need.id], db); need.none = true; }
      return;
    }
    if (need.status !== 'open') throw conflict('Someone else has taken it already. Thank you!', 'FILLED');
    let mode: string | null = null;
    if (need.kind === 'class') {
      // the substitute can open the class register: they join the batch until the class is over, then are taken off again
      const m = await queryOne(`SELECT status FROM teacher_batch_memberships WHERE batch_id = $1 AND teacher_user_id = $2`, [need.batch_id, me(req)], db);
      if (!m) { await exec(`INSERT INTO teacher_batch_memberships (id, org_id, batch_id, teacher_user_id, role, status, assigned_by) VALUES ($1,$2,$3,$4,'co','active',$5)`, [newId(), orgId, need.batch_id, me(req), need.absent_user_id], db); mode = 'added'; }
      else if (m.status !== 'active') { await exec(`UPDATE teacher_batch_memberships SET status = 'active', removed_at = NULL WHERE batch_id = $1 AND teacher_user_id = $2`, [need.batch_id, me(req)], db); mode = 'reactivated'; }
      else mode = 'existing';
      await exec(`UPDATE class_sessions SET substitute_user_id = $2 WHERE id = $1`, [need.session_id, me(req)], db);
    } else {
      const r: any = await exec(`UPDATE school_workshops SET trainer_id = $2 WHERE id = $1 AND trainer_id = $3 AND status IN ('requested','confirmed')`, [need.workshop_id, me(req), need.absent_user_id], db);
      if (!r.affectedRows) throw conflict('The workshop has changed in the meantime. Ask HR.', 'CHANGED');
    }
    await exec(`UPDATE hr_sub_offers SET status = 'accepted', answered_at = NOW(3) WHERE id = $1`, [o.id], db);
    await exec(`UPDATE hr_sub_offers SET status = 'closed' WHERE need_id = $1 AND id <> $2 AND status = 'offered'`, [need.id, o.id], db);
    await exec(`UPDATE hr_sub_needs SET status = 'filled', filled_by = $2, filled_at = NOW(3), access_mode = $3 WHERE id = $1`, [need.id, me(req), mode], db);
  });
  const name = req.user!.fullName ?? req.user!.email;
  if (answer === 'accept') await tell(orgId, [...new Set([need.absent_user_id, ...(await hrPeople(orgId))])].filter((u) => u !== me(req)), `${name} will take ${need.title}`, `On ${ymdOf(need.work_date)}.`, '/hrms/substitutes');
  else if (need.none) await tell(orgId, await hrPeople(orgId), 'No substitute yet', `Everyone offered ${need.title} on ${ymdOf(need.work_date)} said no. Offer it to someone else.`, '/hrms/substitutes');
  ok(res, { saved: true });
}));
timexRouter.get('/substitutes', read, wrap(async (req, res) => {
  const q = parse(z.object({ status: z.enum(['open', 'filled', 'none_found', 'cancelled']).optional() }), req.query); const orgId = orgIdOf(req);
  const needs = await query(`${needSql} WHERE n.org_id = $1 ${q.status ? 'AND n.status = $2' : 'AND n.work_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)'} ORDER BY n.status = 'none_found' DESC, n.status = 'open' DESC, n.work_date LIMIT 300`, [orgId, ...(q.status ? [q.status] : [])]);
  const offers = needs.length ? await query(`SELECT o.*, u.full_name FROM hr_sub_offers o JOIN users u ON u.id = o.user_id WHERE o.need_id IN (${needs.map((_: any, i: number) => `$${i + 1}`).join(',')}) ORDER BY o.score DESC`, needs.map((n: any) => n.id)) : [];
  ok(res, needs.map((n: any) => ({ ...shapeNeed(n), offers: offers.filter((o: any) => o.need_id === n.id).map((o: any) => ({ id: o.id, user_id: o.user_id, full_name: o.full_name, status: o.status, reasons: o.reasons, answered_at: o.answered_at })) })));
}));
/** Who else could take it (free at that time; skills shown), for HR to offer by hand. */
timexRouter.get('/substitutes/:id/candidates', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const n = await queryOne(`SELECT n.*, s.starts_at, s.ends_at, b.course_id FROM hr_sub_needs n LEFT JOIN class_sessions s ON s.id = n.session_id LEFT JOIN batches b ON b.id = s.batch_id WHERE n.id = $1 AND n.org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!n) throw notFound('Substitute request'); const tz = await tzOf(orgId); const ymd = ymdOf(n.work_date)!;
  const st = n.starts_at ? new Date(n.starts_at) : zonedToUtc(ymd, '00:00', tz); const en = n.ends_at ? new Date(n.ends_at) : n.starts_at ? new Date(st.getTime() + 3600_000) : zonedToUtc(addDays(ymd, 1), '00:00', tz);
  const pool = (await trainers(orgId)).filter((t: any) => t.id !== n.absent_user_id); const fit = await skillFit(orgId, n.course_id ?? null, pool.map((t: any) => t.id), ymd);
  const out = [];
  for (const t of pool) out.push({ user_id: t.id, full_name: t.full_name, busy: await busyReasons(orgId, t.id, st, en, ymd, { sessionId: n.session_id, workshopId: n.workshop_id }), fit: fit.get(t.id) });
  ok(res, out.sort((a, b) => a.busy.length - b.busy.length || (b.fit?.score ?? 0) - (a.fit?.score ?? 0)));
}));
timexRouter.post('/substitutes/:id/offer', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid }), req.body); const orgId = orgIdOf(req);
  const n = await queryOne(`SELECT * FROM hr_sub_needs WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!n) throw notFound('Substitute request');
  if (!['open', 'none_found'].includes(n.status)) throw conflict('This one is already filled or closed.', 'CLOSED');
  if (!(await trainers(orgId)).some((t: any) => t.id === b.user_id) || b.user_id === n.absent_user_id) throw badRequest('Choose another active trainer.');
  await exec(`INSERT INTO hr_sub_offers (id, org_id, need_id, user_id, reasons) VALUES ($1,$2,$3,$4,'offered by HR') ON DUPLICATE KEY UPDATE status = 'offered', answered_at = NULL`, [newId(), orgId, n.id, b.user_id]);
  await exec(`UPDATE hr_sub_needs SET status = 'open' WHERE id = $1`, [n.id]);
  await tell(orgId, [b.user_id], 'Can you take a class?', `${n.title} on ${ymdOf(n.work_date)}. Open HRMS SJ to accept.`, '/hrms/me/substitute');
  ok(res, { saved: true });
}));
timexRouter.post('/substitutes/:id/cancel', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const r: any = await exec(`UPDATE hr_sub_needs SET status = 'cancelled' WHERE id = $1 AND org_id = $2 AND status IN ('open','none_found')`, [id, orgId]);
  if (!r.affectedRows) throw conflict('Only an open request can be closed. Undo a filled one instead.', 'NOT_OPEN');
  await exec(`UPDATE hr_sub_offers SET status = 'closed' WHERE need_id = $1 AND status = 'offered'`, [id]); ok(res, { saved: true });
}));
/** Undo a filled substitute (e.g. the leave was cancelled): the class or workshop goes back to the original trainer. */
timexRouter.post('/substitutes/:id/undo', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  await tx(async (db) => {
    const n = await queryOne(`SELECT n.*, s.batch_id FROM hr_sub_needs n LEFT JOIN class_sessions s ON s.id = n.session_id WHERE n.id = $1 AND n.org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db);
    if (!n) throw notFound('Substitute request'); if (n.status !== 'filled') throw conflict('Only a filled one can be undone.', 'NOT_FILLED');
    if (n.kind === 'class') {
      await exec(`UPDATE class_sessions SET substitute_user_id = NULL WHERE id = $1 AND substitute_user_id = $2`, [n.session_id, n.filled_by], db);
      if (['added', 'reactivated'].includes(n.access_mode) && !n.access_removed_at) await exec(`UPDATE teacher_batch_memberships SET status = 'removed', removed_at = NOW(3) WHERE batch_id = $1 AND teacher_user_id = $2 AND status = 'active'`, [n.batch_id, n.filled_by], db);
    } else await exec(`UPDATE school_workshops SET trainer_id = $2 WHERE id = $1 AND trainer_id = $3`, [n.workshop_id, n.absent_user_id, n.filled_by], db);
    await exec(`UPDATE hr_sub_needs SET status = 'cancelled', access_removed_at = COALESCE(access_removed_at, NOW(3)) WHERE id = $1`, [n.id], db);
    await tell(orgId, [n.filled_by], `You are no longer needed for ${n.title}`, `On ${ymdOf(n.work_date)}. Thank you for offering.`, '/hrms/me/substitute');
  });
  ok(res, { saved: true });
}));
/** After a class is over the substitute is taken off the batch again (only when they were added for it); offers for past classes close. */
export async function runSubstitutesOnce() {
  const done = await query(`SELECT n.id, n.filled_by, s.batch_id FROM hr_sub_needs n JOIN class_sessions s ON s.id = n.session_id
     WHERE n.kind = 'class' AND n.status = 'filled' AND n.access_mode IN ('added','reactivated') AND n.access_removed_at IS NULL AND COALESCE(s.ends_at, DATE_ADD(s.starts_at, INTERVAL 2 HOUR)) < DATE_SUB(NOW(3), INTERVAL 6 HOUR)`);
  for (const n of done) {
    await exec(`UPDATE teacher_batch_memberships SET status = 'removed', removed_at = NOW(3) WHERE batch_id = $1 AND teacher_user_id = $2 AND status = 'active'`, [n.batch_id, n.filled_by]);
    await exec(`UPDATE hr_sub_needs SET access_removed_at = NOW(3) WHERE id = $1`, [n.id]);
  }
  const stale = await query(`SELECT n.id FROM hr_sub_needs n LEFT JOIN class_sessions s ON s.id = n.session_id WHERE n.status = 'open' AND ((n.kind = 'class' AND s.starts_at < NOW(3)) OR (n.kind = 'workshop' AND n.work_date < CURDATE()))`);
  for (const n of stale) { await exec(`UPDATE hr_sub_needs SET status = 'none_found' WHERE id = $1`, [n.id]); await exec(`UPDATE hr_sub_offers SET status = 'closed' WHERE need_id = $1 AND status = 'offered'`, [n.id]); }
  return { access_removed: done.length, closed: stale.length };
}
export function startSubstitutesWorker() {
  const t = setInterval(() => { runSubstitutesOnce().catch((e) => logger.warn({ err: (e as Error).message }, 'substitutes worker failed')); }, 30 * 60_000);
  t.unref?.(); return t;
}
