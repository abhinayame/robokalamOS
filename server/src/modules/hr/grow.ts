import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';
import { toPaise } from '../fees/money.js';
import { act, addDays, confirmers, hrPeople, selfOf, settingsOf, tell, today, tzOf } from './common.js';
import { storeHrFile } from './self.js';
import { busyReasons, loadAround, skillFit, trainers } from './staffing.js';
import { fyOfMonth } from './workforce.js';

/**
 * Phase 61, people and growth:
 *  9. OKRs: company, team and personal objectives with key results; progress rolls up and is shown in reviews.
 * 10. The 9-box grid (performance × potential) and succession: named back-ups for key roles.
 * 11. Headcount plan: approved positions and budget per department; new openings stay within it when HR switches that on.
 * 12. Skills and certificates per person: expiry warnings, the skills each course needs, and trainer suggestions for a batch.
 * 15. Work anniversaries and milestones posted to Recognition, with an optional reward added to the next salary.
 * 16. Exit interviews and the attrition report.
 * 17. Trainer cost against workshop revenue: profit per trainer and per school (revenue only from payments Razorpay confirmed).
 * Mounted at /api/hr/grow (HR, and employees for what is theirs) and /api/hr/grow-me (the employee).
 */
export const growRouter = Router();
export const growMe = Router();
growRouter.use(requireOrg); growMe.use(requireOrg, requirePerm('hr:self'));
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage'); const confirm = requirePerm('hr:payroll_confirm');
const selfOrRead = requireAnyPerm('hr:self', 'hr:read');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const fyQ = z.string().regex(/^\d{4}-\d{2}$/, 'Use a financial year like 2026-27.').refine((v) => (Number(v.slice(0, 4)) + 1) % 100 === Number(v.slice(5)), 'Use a financial year like 2026-27.');
const me = (req: Request) => req.user!.id;
const has = (req: Request, p: string) => !!req.user!.isSuperAdmin || req.user!.permissions.has(p);
const rs = (p: unknown) => (p == null ? null : Number(p) / 100);
const ymdOf = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const monthEnd = (m: string) => addDays(`${addDays(`${m}-01`, 32).slice(0, 7)}-01`, -1);
const managerOf = async (orgId: string, userId: string) => (await queryOne(`SELECT reporting_manager_id FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId]))?.reporting_manager_id ?? null;

// ================================================================== 9. OKRs
const krProgress = (k: any) => { const s = Number(k.start_value); const t = Number(k.target_value); const c = Number(k.current_value); return t === s ? 0 : Math.max(0, Math.min(1, (c - s) / (t - s))); };
function rollUp(okrs: any[], krs: any[]) {
  const byParent = new Map<string, any[]>(); for (const o of okrs) { const k = o.parent_id ?? ''; byParent.set(k, [...(byParent.get(k) ?? []), o]); }
  const memo = new Map<string, number>();
  const prog = (o: any): number => {
    if (memo.has(o.id)) return memo.get(o.id)!;
    const mine = krs.filter((k) => k.okr_id === o.id); let p = 0;
    if (mine.length) { const w = mine.reduce((a, k) => a + Number(k.weight), 0); p = mine.reduce((a, k) => a + krProgress(k) * Number(k.weight), 0) / (w || 1); }
    else { const kids = byParent.get(o.id) ?? []; p = kids.length ? kids.reduce((a, c) => a + prog(c), 0) / kids.length : 0; }
    memo.set(o.id, p); return p;
  };
  const shape = (o: any): any => ({ id: o.id, level: o.level, parent_id: o.parent_id, department: o.department, owner_user_id: o.owner_user_id, owner_name: o.owner_name ?? null, title: o.title, description: o.description,
    period_label: o.period_label, period_from: ymdOf(o.period_from), period_to: ymdOf(o.period_to), status: o.status, progress: Math.round(prog(o) * 100),
    key_results: krs.filter((k) => k.okr_id === o.id).map((k) => ({ id: k.id, title: k.title, start_value: Number(k.start_value), target_value: Number(k.target_value), current_value: Number(k.current_value), unit: k.unit, weight: Number(k.weight), progress: Math.round(krProgress(k) * 100), updated_at: k.updated_at })),
    children: (byParent.get(o.id) ?? []).map(shape) });
  const ids = new Set(okrs.map((o) => o.id));
  return okrs.filter((o) => !o.parent_id || !ids.has(o.parent_id)).map(shape);
}
async function loadOkrs(orgId: string, from: string, to: string, extra = '', params: unknown[] = []) {
  const okrs = await query(`SELECT o.*, u.full_name AS owner_name FROM hr_okrs o LEFT JOIN users u ON u.id = o.owner_user_id WHERE o.org_id = $1 AND o.period_from <= $3 AND o.period_to >= $2 ${extra} ORDER BY FIELD(o.level, 'company', 'team', 'personal'), o.created_at`, [orgId, from, to, ...params]);
  const krs = okrs.length ? await query(`SELECT * FROM hr_key_results WHERE okr_id IN (${okrs.map((_: any, i: number) => `$${i + 1}`).join(',')}) ORDER BY title`, okrs.map((o: any) => o.id)) : [];
  return { okrs, krs };
}
/** Can the caller change this objective? Company and team: HR (or the named owner of a team objective). Personal: the person, their manager, HR. */
async function mayEditOkr(req: Request, orgId: string, o: { level: string; owner_user_id: string | null }) {
  if (has(req, 'hr:manage')) return true;
  if (o.level === 'company') return false;
  if (o.owner_user_id === me(req)) return true;
  return o.level === 'personal' && !!o.owner_user_id && (await managerOf(orgId, o.owner_user_id)) === me(req);
}
growRouter.get('/okrs', selfOrRead, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await today(orgId); const q = parse(z.object({ from: date.optional(), to: date.optional() }), req.query);
  const from = q.from ?? d; const to = q.to ?? d;
  const all = await loadOkrs(orgId, from, to);
  // personal objectives are seen by the person, their manager and HR
  let okrs = all.okrs;
  if (!has(req, 'hr:read')) {
    const reports = new Set((await query(`SELECT user_id FROM hr_employees WHERE org_id = $1 AND reporting_manager_id = $2`, [orgId, me(req)])).map((r: any) => r.user_id));
    okrs = okrs.filter((o: any) => o.level !== 'personal' || o.owner_user_id === me(req) || reports.has(o.owner_user_id));
  }
  ok(res, { from, to, tree: rollUp(okrs, all.krs), can_manage: has(req, 'hr:manage') });
}));
const okrIn = z.object({ level: z.enum(['company', 'team', 'personal']), parent_id: uuid.nullish(), department: z.string().trim().max(80).nullish(), owner_user_id: uuid.nullish(), title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(1000).nullish(), period_label: z.string().trim().min(2).max(30), period_from: date, period_to: date });
growRouter.post('/okrs', selfOrRead, wrap(async (req, res) => {
  const b = parse(okrIn, req.body); const orgId = orgIdOf(req);
  if (b.period_to < b.period_from) throw badRequest('The period ends before it starts.');
  const owner = b.level === 'personal' ? (b.owner_user_id ?? me(req)) : (b.owner_user_id ?? null);
  if (!(await mayEditOkr(req, orgId, { level: b.level, owner_user_id: owner })) && !(b.level === 'personal' && owner === me(req))) throw forbidden(b.level === 'personal' ? 'You can add objectives for yourself and your team.' : 'HR sets company and team objectives.');
  if (b.level === 'team' && !b.department) throw badRequest('Choose the team (department).');
  if (owner && !(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, owner]))) throw notFound('Employee');
  if (b.parent_id && !(await queryOne(`SELECT 1 AS x FROM hr_okrs WHERE id = $1 AND org_id = $2`, [b.parent_id, orgId]))) throw notFound('Parent objective');
  const id = newId();
  await exec(`INSERT INTO hr_okrs (id, org_id, level, parent_id, department, owner_user_id, title, description, period_label, period_from, period_to, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, orgId, b.level, b.parent_id ?? null, b.department || null, owner, b.title, b.description || null, b.period_label, b.period_from, b.period_to, me(req)]);
  if (owner && owner !== me(req)) await tell(orgId, [owner], 'A new objective for you', b.title, '/hrms/okrs');
  ok(res, { id }, undefined, 201);
}));
growRouter.put('/okrs/:id', selfOrRead, wrap(async (req, res) => {
  const b = parse(z.object({ title: z.string().trim().min(3).max(200), description: z.string().trim().max(1000).nullish(), status: z.enum(['active', 'done', 'dropped']), parent_id: uuid.nullish() }), req.body); const orgId = orgIdOf(req);
  const o = await queryOne(`SELECT * FROM hr_okrs WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!o) throw notFound('Objective');
  if (!(await mayEditOkr(req, orgId, o))) throw forbidden('You cannot change this objective.');
  if (b.parent_id === o.id) throw badRequest('An objective cannot be its own parent.');
  await exec(`UPDATE hr_okrs SET title = $2, description = $3, status = $4, parent_id = $5 WHERE id = $1`, [o.id, b.title, b.description || null, b.status, b.parent_id ?? null]);
  ok(res, { saved: true });
}));
growRouter.delete('/okrs/:id', selfOrRead, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const o = await queryOne(`SELECT * FROM hr_okrs WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!o) throw notFound('Objective');
  if (!(await mayEditOkr(req, orgId, o))) throw forbidden('You cannot remove this objective.');
  if (await queryOne(`SELECT 1 AS x FROM hr_okrs WHERE parent_id = $1`, [o.id])) throw conflict('Other objectives hang under this one. Move or remove them first.', 'HAS_CHILDREN');
  await exec(`DELETE FROM hr_okrs WHERE id = $1`, [o.id]); ok(res, { deleted: true });
}));
growRouter.post('/okrs/:id/key-results', selfOrRead, wrap(async (req, res) => {
  const b = parse(z.object({ title: z.string().trim().min(3).max(200), start_value: z.coerce.number().min(-1e9).max(1e9).default(0), target_value: z.coerce.number().min(-1e9).max(1e9), unit: z.string().trim().max(20).nullish(), weight: z.coerce.number().int().min(1).max(10).default(1) }), req.body);
  const orgId = orgIdOf(req); const o = await queryOne(`SELECT * FROM hr_okrs WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!o) throw notFound('Objective');
  if (!(await mayEditOkr(req, orgId, o))) throw forbidden('You cannot change this objective.');
  if (b.target_value === b.start_value) throw badRequest('The target must differ from the starting value.');
  const id = newId();
  await exec(`INSERT INTO hr_key_results (id, org_id, okr_id, title, start_value, target_value, current_value, unit, weight) VALUES ($1,$2,$3,$4,$5,$6,$5,$7,$8)`, [id, orgId, o.id, b.title, b.start_value, b.target_value, b.unit || null, b.weight]);
  ok(res, { id }, undefined, 201);
}));
growRouter.post('/key-results/:id/check-in', selfOrRead, wrap(async (req, res) => {
  const b = parse(z.object({ value: z.coerce.number().min(-1e9).max(1e9), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const k = await queryOne(`SELECT k.*, o.level, o.owner_user_id, o.title AS okr_title FROM hr_key_results k JOIN hr_okrs o ON o.id = k.okr_id WHERE k.id = $1 AND k.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!k) throw notFound('Key result');
  if (!(await mayEditOkr(req, orgId, k))) throw forbidden('You cannot update this key result.');
  await exec(`UPDATE hr_key_results SET current_value = $2 WHERE id = $1`, [k.id, b.value]);
  await exec(`INSERT INTO hr_kr_checkins (id, org_id, kr_id, value, note, by_user_id) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, k.id, b.value, b.note || null, me(req)]);
  ok(res, { saved: true, progress: Math.round(krProgress({ ...k, current_value: b.value }) * 100) });
}));
growRouter.get('/key-results/:id/check-ins', selfOrRead, wrap(async (req, res) => ok(res, await query(`SELECT c.value, c.note, c.created_at, u.full_name FROM hr_kr_checkins c JOIN users u ON u.id = c.by_user_id JOIN hr_key_results k ON k.id = c.kr_id
   WHERE c.kr_id = $1 AND k.org_id = $2 ORDER BY c.created_at DESC LIMIT 50`, [parse(uuid, req.params.id), orgIdOf(req)]))));
growRouter.delete('/key-results/:id', selfOrRead, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const k = await queryOne(`SELECT k.id, o.level, o.owner_user_id FROM hr_key_results k JOIN hr_okrs o ON o.id = k.okr_id WHERE k.id = $1 AND k.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!k) throw notFound('Key result');
  if (!(await mayEditOkr(req, orgId, k))) throw forbidden('You cannot change this objective.');
  await exec(`DELETE FROM hr_key_results WHERE id = $1`, [k.id]); ok(res, { deleted: true });
}));
/** A person's own objectives in a review's period, with the average progress: shown next to the review so ratings can use it. */
export async function okrsForPerson(orgId: string, userId: string, from: string, to: string) {
  const { okrs, krs } = await loadOkrs(orgId, from, to, `AND o.level = 'personal' AND o.owner_user_id = $4 AND o.status <> 'dropped'`, [userId]);
  const tree = rollUp(okrs, krs); const flat = tree.map((t: any) => t.progress);
  return { objectives: tree, average: flat.length ? Math.round(flat.reduce((a: number, b: number) => a + b, 0) / flat.length) : null };
}
growRouter.get('/okrs/review/:reviewId', selfOrRead, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const r = await queryOne(`SELECT r.user_id, r.reviewer_id, DATE_FORMAT(c.period_from, '%Y-%m-%d') AS f, DATE_FORMAT(c.period_to, '%Y-%m-%d') AS t FROM hr_reviews r JOIN hr_review_cycles c ON c.id = r.cycle_id WHERE r.id = $1 AND r.org_id = $2`, [parse(uuid, req.params.reviewId), orgId]);
  if (!r) throw notFound('Review');
  if (!has(req, 'hr:read') && r.user_id !== me(req) && r.reviewer_id !== me(req) && (await managerOf(orgId, r.user_id)) !== me(req)) throw forbidden('This review is not yours.');
  ok(res, { from: r.f, to: r.t, ...(await okrsForPerson(orgId, r.user_id, r.f, r.t)) });
}));

// ================================================================== 10. 9-box and succession
const BOX: Record<string, string> = { '3-3': 'Star', '2-3': 'Future star', '1-3': 'Rough diamond', '3-2': 'High performer', '2-2': 'Core player', '1-2': 'Inconsistent', '3-1': 'Trusted professional', '2-1': 'Effective', '1-1': 'Talent risk' };
const fromRating = (r: number | null) => (r == null ? null : r <= 2 ? 1 : r < 4 ? 2 : 3);
growRouter.get('/nine-box', read, wrap(async (req, res) => {
  const period = parse(z.object({ period: z.string().trim().min(2).max(20) }), req.query).period; const orgId = orgIdOf(req);
  const people = await query(`SELECT e.user_id, u.full_name, e.department, e.designation, t.performance, t.potential, t.note, t.updated_at,
      (SELECT COALESCE(r.final_rating, r.manager_rating) FROM hr_reviews r WHERE r.org_id = e.org_id AND r.user_id = e.user_id AND COALESCE(r.final_rating, r.manager_rating) IS NOT NULL ORDER BY r.updated_at DESC LIMIT 1) AS last_rating
     FROM hr_employees e JOIN users u ON u.id = e.user_id LEFT JOIN hr_talent_ratings t ON t.org_id = e.org_id AND t.user_id = e.user_id AND t.period = $2 WHERE e.org_id = $1 AND e.status <> 'exited' ORDER BY u.full_name`, [orgId, period]);
  const rows = people.map((p: any) => ({ user_id: p.user_id, full_name: p.full_name, department: p.department, designation: p.designation, performance: p.performance == null ? null : Number(p.performance),
    potential: p.potential == null ? null : Number(p.potential), note: p.note, box: p.performance ? BOX[`${p.performance}-${p.potential}`] : null,
    last_review_rating: p.last_rating == null ? null : Number(p.last_rating), suggested_performance: fromRating(p.last_rating == null ? null : Number(p.last_rating)) }));
  const grid = Object.entries(BOX).map(([k, label]) => ({ performance: Number(k[0]), potential: Number(k[2]), label, people: rows.filter((r) => r.box === label).map((r) => ({ user_id: r.user_id, full_name: r.full_name })) }));
  ok(res, { period, rows, grid, not_rated: rows.filter((r) => !r.box).length, note: 'Performance can follow the last review rating (1–2 low, 3 middle, 4–5 high); potential is HR\'s and the manager\'s judgement.' });
}));
growRouter.put('/nine-box', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, period: z.string().trim().min(2).max(20), performance: z.number().int().min(1).max(3), potential: z.number().int().min(1).max(3), note: z.string().trim().max(500).nullish() }), req.body);
  const orgId = orgIdOf(req); if (!(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, b.user_id]))) throw notFound('Employee');
  await exec(`INSERT INTO hr_talent_ratings (id, org_id, user_id, period, performance, potential, note, rated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON DUPLICATE KEY UPDATE performance = VALUES(performance), potential = VALUES(potential), note = VALUES(note), rated_by = VALUES(rated_by)`, [newId(), orgId, b.user_id, b.period, b.performance, b.potential, b.note || null, me(req)]);
  ok(res, { saved: true, box: BOX[`${b.performance}-${b.potential}`] });
}));
growRouter.get('/key-roles', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const roles = await query(`SELECT k.*, u.full_name AS holder_name FROM hr_key_roles k LEFT JOIN users u ON u.id = k.holder_user_id WHERE k.org_id = $1 ORDER BY FIELD(k.risk, 'high', 'medium', 'low'), k.title`, [orgId]);
  const succ = roles.length ? await query(`SELECT s.*, u.full_name FROM hr_successors s JOIN users u ON u.id = s.user_id WHERE s.org_id = $1 ORDER BY FIELD(s.readiness, 'now', '1_2_years', 'later')`, [orgId]) : [];
  ok(res, roles.map((r: any) => { const mine = succ.filter((s: any) => s.role_id === r.id);
    return { id: r.id, title: r.title, department: r.department, holder_user_id: r.holder_user_id, holder_name: r.holder_name, risk: r.risk, note: r.note,
      successors: mine.map((s: any) => ({ id: s.id, user_id: s.user_id, full_name: s.full_name, readiness: s.readiness, note: s.note })),
      bench: mine.some((s: any) => s.readiness === 'now') ? 'ready' : mine.length ? 'developing' : 'none' }; }));
}));
const roleIn = z.object({ title: z.string().trim().min(2).max(120), department: z.string().trim().max(80).nullish(), holder_user_id: uuid.nullish(), risk: z.enum(['low', 'medium', 'high']), note: z.string().trim().max(500).nullish() });
growRouter.post('/key-roles', manage, wrap(async (req, res) => {
  const b = parse(roleIn, req.body); const id = newId(); const orgId = orgIdOf(req);
  await exec(`INSERT INTO hr_key_roles (id, org_id, title, department, holder_user_id, risk, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, orgId, b.title, b.department || null, b.holder_user_id ?? null, b.risk, b.note || null, me(req)]);
  ok(res, { id }, undefined, 201);
}));
growRouter.put('/key-roles/:id', manage, wrap(async (req, res) => {
  const b = parse(roleIn, req.body);
  const r: any = await exec(`UPDATE hr_key_roles SET title = $3, department = $4, holder_user_id = $5, risk = $6, note = $7 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req), b.title, b.department || null, b.holder_user_id ?? null, b.risk, b.note || null]);
  if (!r.affectedRows) throw notFound('Key role'); ok(res, { saved: true });
}));
growRouter.delete('/key-roles/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_key_roles WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!r.affectedRows) throw notFound('Key role'); ok(res, { deleted: true });
}));
growRouter.post('/key-roles/:id/successors', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, readiness: z.enum(['now', '1_2_years', 'later']), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const role = await queryOne(`SELECT * FROM hr_key_roles WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!role) throw notFound('Key role');
  if (role.holder_user_id === b.user_id) throw badRequest('The person in the role cannot be their own back-up.');
  if (!(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND user_id = $2 AND status <> 'exited'`, [orgId, b.user_id]))) throw notFound('Employee');
  await exec(`INSERT INTO hr_successors (id, org_id, role_id, user_id, readiness, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) ON DUPLICATE KEY UPDATE readiness = VALUES(readiness), note = VALUES(note)`,
    [newId(), orgId, role.id, b.user_id, b.readiness, b.note || null, me(req)]);
  ok(res, { saved: true });
}));
growRouter.delete('/successors/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_successors WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!r.affectedRows) throw notFound('Back-up'); ok(res, { deleted: true });
}));

// ================================================================== 11. headcount plan
async function headcountOf(orgId: string, fy: string) {
  const plans = await query(`SELECT * FROM hr_headcount_plans WHERE org_id = $1 AND fy = $2`, [orgId, fy]);
  const staff = await query(`SELECT COALESCE(department, '') AS d, COUNT(*) AS n, COALESCE(SUM(basic_paise + hra_paise + allowances_paise),0) AS pay FROM hr_employees WHERE org_id = $1 AND status <> 'exited' GROUP BY COALESCE(department, '')`, [orgId]);
  const jobs = await query(`SELECT COALESCE(department, '') AS d, COALESCE(SUM(openings),0) AS n FROM hr_jobs WHERE org_id = $1 AND status = 'open' GROUP BY COALESCE(department, '')`, [orgId]);
  const depts = [...new Set([...plans.map((p: any) => p.department as string), ...staff.map((s: any) => s.d as string), ...jobs.map((j: any) => j.d as string)])].sort();
  return depts.map((d) => {
    const p = plans.find((x: any) => x.department === d); const st = staff.find((x: any) => x.d === d); const j = jobs.find((x: any) => x.d === d);
    const filled = Number(st?.n ?? 0); const open = Number(j?.n ?? 0); const yearly = Number(st?.pay ?? 0) * 12;
    return { id: p?.id ?? null, department: d || null, positions: p ? Number(p.positions) : null, status: p?.status ?? null, budget: rs(p?.budget_paise), note: p?.note ?? null, approved_at: p?.approved_at ?? null,
      filled, open_openings: open, available: p ? Number(p.positions) - filled - open : null, current_yearly_pay: yearly / 100,
      over_positions: p ? filled + open > Number(p.positions) : false, over_budget: p?.budget_paise != null ? yearly > Number(p.budget_paise) : false };
  });
}
growRouter.get('/headcount', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const fy = parse(z.object({ fy: fyQ.optional() }), req.query).fy ?? fyOfMonth((await today(orgId)).slice(0, 7)); const s = await settingsOf(orgId);
  ok(res, { fy, rows: await headcountOf(orgId, fy), enforce: s.headcount_enforce, note: 'Pay is the monthly salary (basic + HRA + allowances) of people in place, × 12. Employer PF, ESI and bonuses are not in it.' });
}));
growRouter.put('/headcount', manage, wrap(async (req, res) => {
  const b = parse(z.object({ fy: fyQ, department: z.string().trim().min(1).max(80), positions: z.coerce.number().int().min(0).max(100000), budget: z.coerce.number().min(0).max(10_000_000_000).nullish(), note: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req); const cur = await queryOne(`SELECT * FROM hr_headcount_plans WHERE org_id = $1 AND fy = $2 AND department = $3`, [orgId, b.fy, b.department]);
  const budget = b.budget == null ? null : toPaise(b.budget);
  if (cur) {
    const changed = Number(cur.positions) !== b.positions || (cur.budget_paise == null ? null : Number(cur.budget_paise)) !== budget;
    // a changed plan goes back to proposed; an unchanged one keeps its approval as it is
    if (changed) await exec(`UPDATE hr_headcount_plans SET positions = $2, budget_paise = $3, note = $4, status = 'proposed', approved_by = NULL, approved_at = NULL WHERE id = $1`, [cur.id, b.positions, budget, b.note || null]);
    else await exec(`UPDATE hr_headcount_plans SET note = $2 WHERE id = $1`, [cur.id, b.note || null]);
    if (changed && cur.status === 'approved') await tell(orgId, (await confirmers(orgId)).filter((u) => u !== me(req)), 'Headcount plan changed', `${b.department} ${b.fy}: ${b.positions} position(s). Approve it again.`, '/hrms/headcount');
  } else {
    await exec(`INSERT INTO hr_headcount_plans (id, org_id, fy, department, positions, budget_paise, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [newId(), orgId, b.fy, b.department, b.positions, budget, b.note || null, me(req)]);
    await tell(orgId, (await confirmers(orgId)).filter((u) => u !== me(req)), 'Headcount plan to approve', `${b.department} ${b.fy}: ${b.positions} position(s).`, '/hrms/headcount');
  }
  ok(res, { saved: true });
}));
growRouter.post('/headcount/:id/approve', confirm, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r: any = await exec(`UPDATE hr_headcount_plans SET status = 'approved', approved_by = $3, approved_at = NOW(3) WHERE id = $1 AND org_id = $2 AND status = 'proposed'`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!r.affectedRows) throw conflict('Only a proposed plan can be approved.', 'NOT_PROPOSED');
  await audit({ orgId, actor: req.user, action: 'hr.headcount_approved', entityType: 'hr_headcount_plan', entityId: String(req.params.id), req });
  ok(res, { saved: true });
}));
growRouter.delete('/headcount/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_headcount_plans WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!r.affectedRows) throw notFound('Plan'); ok(res, { deleted: true });
}));
growRouter.put('/headcount-rule', manage, wrap(async (req, res) => {
  const b = parse(z.object({ enforce: z.boolean() }), req.body); const orgId = orgIdOf(req); await settingsOf(orgId);
  await exec(`UPDATE hr_settings SET headcount_enforce = $2 WHERE org_id = $1`, [orgId, b.enforce]);
  await audit({ orgId, actor: req.user, action: 'hr.headcount_rule', entityType: 'hr_settings', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));
/** When HR switched it on: an opening can be opened only within the department's approved plan for this financial year. */
export async function checkHeadcount(orgId: string, department: string | null, openings: number, exceptJobId: string | null) {
  const s = await settingsOf(orgId); if (!s.headcount_enforce) return;
  if (!department) throw badRequest('Choose a department: openings follow the approved headcount plan.');
  const fy = fyOfMonth((await today(orgId)).slice(0, 7));
  const p = await queryOne(`SELECT positions FROM hr_headcount_plans WHERE org_id = $1 AND fy = $2 AND department = $3 AND status = 'approved'`, [orgId, fy, department]);
  if (!p) throw conflict(`There is no approved headcount plan for ${department} in ${fy}. Add it under Headcount plan and have it approved first.`, 'NO_PLAN');
  const filled = Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND department = $2 AND status <> 'exited'`, [orgId, department])).n);
  const open = Number((await queryOne(`SELECT COALESCE(SUM(openings),0) AS n FROM hr_jobs WHERE org_id = $1 AND department = $2 AND status = 'open' AND id <> $3`, [orgId, department, exceptJobId ?? ''])).n);
  const left = Number(p.positions) - filled - open;
  if (openings > left) throw conflict(`The ${fy} plan for ${department} has ${Number(p.positions)} position(s): ${filled} are filled and ${open} other opening(s) are open, so at most ${Math.max(left, 0)} more can be opened.`, 'OVER_PLAN');
}

// ================================================================== 12. skills and certificates
growRouter.get('/skills', selfOrRead, wrap(async (req, res) => ok(res, await query(`SELECT s.id, s.name, s.category, (SELECT COUNT(*) FROM hr_person_skills p WHERE p.skill_id = s.id) AS people FROM hr_skills s WHERE s.org_id = $1 ORDER BY s.category, s.name`, [orgIdOf(req)]))));
growRouter.post('/skills', manage, wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(80), category: z.string().trim().max(40).nullish() }), req.body); const id = newId();
  try { await exec(`INSERT INTO hr_skills (id, org_id, name, category) VALUES ($1,$2,$3,$4)`, [id, orgIdOf(req), b.name, b.category || null]); } catch (e: any) { if (e?.errno === 1062) throw conflict('That skill is already in the list.', 'DUPLICATE'); throw e; }
  ok(res, { id }, undefined, 201);
}));
growRouter.delete('/skills/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_skills WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!r.affectedRows) throw notFound('Skill'); ok(res, { deleted: true });
}));
growRouter.get('/courses', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const courses = await query(`SELECT id, name, code FROM courses WHERE org_id = $1 ORDER BY name LIMIT 500`, [orgId]);
  const needs = await query(`SELECT cs.course_id, cs.skill_id, cs.min_level, s.name FROM hr_course_skills cs JOIN hr_skills s ON s.id = cs.skill_id WHERE cs.org_id = $1`, [orgId]);
  ok(res, courses.map((c: any) => ({ ...c, skills: needs.filter((n: any) => n.course_id === c.id).map((n: any) => ({ skill_id: n.skill_id, name: n.name, min_level: Number(n.min_level) })) })));
}));
growRouter.put('/courses/:id/skills', manage, wrap(async (req, res) => {
  const b = parse(z.object({ skills: z.array(z.object({ skill_id: uuid, min_level: z.number().int().min(1).max(5) })).max(20) }), req.body); const orgId = orgIdOf(req); const courseId = parse(uuid, req.params.id);
  if (!(await queryOne(`SELECT 1 AS x FROM courses WHERE id = $1 AND org_id = $2`, [courseId, orgId]))) throw notFound('Course');
  for (const s of b.skills) if (!(await queryOne(`SELECT 1 AS x FROM hr_skills WHERE id = $1 AND org_id = $2`, [s.skill_id, orgId]))) throw notFound('Skill');
  await exec(`DELETE FROM hr_course_skills WHERE org_id = $1 AND course_id = $2`, [orgId, courseId]);
  for (const s of b.skills) await exec(`INSERT IGNORE INTO hr_course_skills (id, org_id, course_id, skill_id, min_level) VALUES ($1,$2,$3,$4,$5)`, [newId(), orgId, courseId, s.skill_id, s.min_level]);
  ok(res, { saved: true });
}));
const skillIn = z.object({ skill_id: uuid, level: z.number().int().min(1).max(5), cert_name: z.string().trim().max(160).nullish(), issued_on: date.nullish(), expires_on: date.nullish() });
const shapePs = (p: any, d: string) => ({ user_id: p.user_id, full_name: p.full_name ?? null, skill_id: p.skill_id, skill: p.skill, category: p.category, level: Number(p.level), cert_name: p.cert_name, cert_file_id: p.cert_file_id,
  issued_on: ymdOf(p.issued_on), expires_on: ymdOf(p.expires_on), verified: !!p.verified_at, verified_at: p.verified_at,
  expiry: !p.expires_on ? null : ymdOf(p.expires_on)! < d ? 'expired' : ymdOf(p.expires_on)! <= addDays(d, 30) ? 'soon' : 'ok' });
const psSql = `SELECT p.*, s.name AS skill, s.category, u.full_name FROM hr_person_skills p JOIN hr_skills s ON s.id = p.skill_id JOIN users u ON u.id = p.user_id`;
async function saveSkill(orgId: string, userId: string, b: z.infer<typeof skillIn>, verifiedBy: string | null) {
  if (!(await queryOne(`SELECT 1 AS x FROM hr_skills WHERE id = $1 AND org_id = $2`, [b.skill_id, orgId]))) throw notFound('Skill');
  if (b.issued_on && b.expires_on && b.expires_on < b.issued_on) throw badRequest('The certificate expires before it was issued.');
  await exec(`INSERT INTO hr_person_skills (id, org_id, user_id, skill_id, level, cert_name, issued_on, expires_on, verified_by, verified_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, ${verifiedBy ? 'NOW(3)' : 'NULL'})
     ON DUPLICATE KEY UPDATE level = VALUES(level), cert_name = VALUES(cert_name), issued_on = VALUES(issued_on), expires_on = VALUES(expires_on), verified_by = VALUES(verified_by), verified_at = VALUES(verified_at), expiry_alerted = NULL`,
    [newId(), orgId, userId, b.skill_id, b.level, b.cert_name || null, b.issued_on ?? null, b.expires_on ?? null, verifiedBy]);
}
growMe.get('/skills', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await today(orgId);
  ok(res, (await query(`${psSql} WHERE p.org_id = $1 AND p.user_id = $2 ORDER BY s.category, s.name`, [orgId, me(req)])).map((p: any) => shapePs(p, d)));
}));
growMe.put('/skills', wrap(async (req, res) => {
  const b = parse(skillIn, req.body); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  await saveSkill(orgId, me(req), b, null);   // what the person enters is unverified until HR checks it
  ok(res, { saved: true });
}));
growMe.delete('/skills/:skillId', wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_person_skills WHERE org_id = $1 AND user_id = $2 AND skill_id = $3`, [orgIdOf(req), me(req), parse(uuid, req.params.skillId)]); if (!r.affectedRows) throw notFound('Skill'); ok(res, { deleted: true });
}));
growMe.post('/skills/:skillId/certificate', limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const skillId = parse(uuid, req.params.skillId);
  if (!(await queryOne(`SELECT 1 AS x FROM hr_person_skills WHERE org_id = $1 AND user_id = $2 AND skill_id = $3`, [orgId, me(req), skillId]))) throw notFound('Add the skill first');
  const f = await storeHrFile(req, me(req));
  await exec(`UPDATE hr_person_skills SET cert_file_id = $4, verified_by = NULL, verified_at = NULL WHERE org_id = $1 AND user_id = $2 AND skill_id = $3`, [orgId, me(req), skillId, f.id]);
  ok(res, { file_id: f.id });
}));
growRouter.get('/people-skills', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await today(orgId);
  ok(res, (await query(`${psSql} WHERE p.org_id = $1 ORDER BY u.full_name, s.name`, [orgId])).map((p: any) => shapePs(p, d)));
}));
growRouter.put('/people-skills', manage, wrap(async (req, res) => {
  const b = parse(skillIn.extend({ user_id: uuid }), req.body); const orgId = orgIdOf(req);
  if (!(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2`, [b.user_id, orgId]))) throw notFound('Person');
  await saveSkill(orgId, b.user_id, b, me(req)); ok(res, { saved: true });
}));
growRouter.post('/people-skills/verify', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, skill_id: uuid }), req.body);
  const r: any = await exec(`UPDATE hr_person_skills SET verified_by = $4, verified_at = NOW(3) WHERE org_id = $1 AND user_id = $2 AND skill_id = $3`, [orgIdOf(req), b.user_id, b.skill_id, me(req)]);
  if (!r.affectedRows) throw notFound('Skill'); ok(res, { saved: true });
}));
/** Who could teach this batch: skills for its course, and whether they are free at its next classes. */
growRouter.get('/skills/suggest', read, wrap(async (req, res) => {
  const batchId = parse(z.object({ batch_id: uuid }), req.query).batch_id; const orgId = orgIdOf(req); const tz = await tzOf(orgId); const d = await today(orgId);
  const b = await queryOne(`SELECT id, name, course_id FROM batches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [batchId, orgId]); if (!b) throw notFound('Batch');
  const next = await query(`SELECT id, starts_at, ends_at FROM class_sessions WHERE batch_id = $1 AND status = 'scheduled' AND starts_at >= $2 ORDER BY starts_at LIMIT 8`, [b.id, zonedToUtc(d, '00:00', tz)]);
  const current = new Set((await query(`SELECT teacher_user_id FROM teacher_batch_memberships WHERE batch_id = $1 AND status = 'active'`, [b.id])).map((t: any) => t.teacher_user_id));
  const pool = await trainers(orgId); const fit = await skillFit(orgId, b.course_id, pool.map((t: any) => t.id), d);
  const out = [];
  for (const t of pool) {
    let clashes = 0; const reasons = new Set<string>();
    for (const s of next) { const st = new Date(s.starts_at); const en = s.ends_at ? new Date(s.ends_at) : new Date(st.getTime() + 3600_000);
      const why = await busyReasons(orgId, t.id, st, en, new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(st), { sessionId: s.id }); if (why.length) { clashes++; why.forEach((w) => reasons.add(w)); } }
    out.push({ user_id: t.id, full_name: t.full_name, teaches_it: current.has(t.id), fit: fit.get(t.id), classes_checked: next.length, clashes, clash_reasons: [...reasons].slice(0, 3), load_this_week: await loadAround(orgId, t.id, d) });
  }
  out.sort((a, b2) => (b2.fit?.score ?? 0) - (a.fit?.score ?? 0) || a.clashes - b2.clashes || a.load_this_week - b2.load_this_week);
  ok(res, { batch: { id: b.id, name: b.name }, needs: fit.values().next().value?.needed ?? 0, candidates: out, note: next.length ? null : 'No classes are scheduled for this batch yet, so free time was not checked.' });
}));
growRouter.get('/skills/expiring', read, wrap(async (req, res) => {
  const days = parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(60) }), req.query).days; const orgId = orgIdOf(req); const d = await today(orgId);
  ok(res, (await query(`${psSql} WHERE p.org_id = $1 AND p.expires_on IS NOT NULL AND p.expires_on <= $2 ORDER BY p.expires_on`, [orgId, addDays(d, days)])).map((p: any) => shapePs(p, d)));
}));

// ================================================================== 15. milestones posted to Recognition
const MILESTONE_POINTS = 10;
const rewardOf = (s: { milestone_rewards: Record<string, number> }, kind: string, years: number) => Number((kind === 'anniversary' ? s.milestone_rewards[String(years)] ?? s.milestone_rewards.every_year : s.milestone_rewards[kind]) ?? 0);
/** Once a day (or when HR presses "run now"): anniversaries, 100 days in, and probation confirmations of today. Each is posted once. */
export async function runMilestonesOnce(orgFilter?: string, onDate?: string) {
  const orgs = await query(`SELECT org_id FROM hr_settings WHERE milestones_on = TRUE ${orgFilter ? 'AND org_id = $1' : ''}`, orgFilter ? [orgFilter] : []);
  let posted = 0; let rewards = 0;
  for (const { org_id: orgId } of orgs) {
    const s = await settingsOf(orgId); const d = onDate ?? await today(orgId); const md = d.slice(5);
    const sender = (await confirmers(orgId))[0] ?? null;
    const emps = await query(`SELECT e.user_id, u.full_name, DATE_FORMAT(e.join_date, '%Y-%m-%d') AS j, DATE_FORMAT(e.confirmed_on, '%Y-%m-%d') AS c FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status = 'active'`, [orgId]);
    const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    for (const e of emps) {
      const found: { kind: 'anniversary' | 'days_100' | 'confirmed'; key: string; years: number; text: string }[] = [];
      if (e.j) {
        const jmd = e.j.slice(5) === '02-29' && !leap(Number(d.slice(0, 4))) ? '02-28' : e.j.slice(5); const years = Number(d.slice(0, 4)) - Number(e.j.slice(0, 4));
        if (jmd === md && years >= 1) found.push({ kind: 'anniversary', key: d.slice(0, 4), years, text: `${years} year${years > 1 ? 's' : ''} with the team today. Happy work anniversary, ${e.full_name}!` });
        if (addDays(e.j, 100) === d) found.push({ kind: 'days_100', key: '100', years: 0, text: `100 days with the team today. Welcome aboard properly, ${e.full_name}!` });
      }
      if (e.c === d) found.push({ kind: 'confirmed', key: d, years: 0, text: `${e.full_name} completed probation and is now confirmed. Congratulations!` });
      for (const m of found) {
        const id = newId();
        const r: any = await exec(`INSERT IGNORE INTO hr_milestones (id, org_id, user_id, kind, mkey, on_date) VALUES ($1,$2,$3,$4,$5,$6)`, [id, orgId, e.user_id, m.kind, m.key, d]);
        if (!r.affectedRows) continue;
        let recId: string | null = null;
        if (sender && sender !== e.user_id) {
          recId = newId();
          await exec(`INSERT INTO hr_recognitions (id, org_id, sender_id, receiver_id, reason, value_tag, points, status, auto_kind) VALUES ($1,$2,$3,$4,$5,'Milestone',$6,'approved',$7)`, [recId, orgId, sender, e.user_id, m.text, MILESTONE_POINTS, m.kind]);
        }
        const amount = rewardOf(s, m.kind, m.years); let bonusId: string | null = null;
        if (amount > 0) {
          // the next salary that is still open (not sent or paid)
          let month = d.slice(0, 7);
          for (let i = 0; i < 12; i++) { const row = await queryOne(`SELECT status FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND pay_month = $3`, [orgId, e.user_id, month]); if (!row || row.status === 'draft') break; month = addDays(`${month}-01`, 32).slice(0, 7); }
          bonusId = newId();
          await exec(`INSERT INTO hr_bonuses (id, org_id, user_id, pay_month, kind, amount_paise, note, created_by) VALUES ($1,$2,$3,$4,'bonus',$5,$6,$7)`,
            [bonusId, orgId, e.user_id, month, toPaise(amount), m.kind === 'anniversary' ? `Work anniversary: ${m.years} year(s)` : m.kind === 'days_100' ? 'First 100 days' : 'Probation confirmed', sender]);
          rewards++;
        }
        await exec(`UPDATE hr_milestones SET recognition_id = $2, bonus_id = $3 WHERE id = $1`, [id, recId, bonusId]);
        await tell(orgId, [e.user_id], m.kind === 'anniversary' ? 'Happy work anniversary!' : m.kind === 'days_100' ? '100 days with us!' : 'You are confirmed!', `${m.text}${amount > 0 ? ` A reward of ₹${amount.toLocaleString('en-IN')} is added to your salary.` : ''}`, '/hrms/recognition');
        posted++;
      }
    }
    // certificates expiring within 30 days: tell the person and HR once
    const exp = await query(`SELECT p.id, p.user_id, s.name, DATE_FORMAT(p.expires_on, '%Y-%m-%d') AS e, u.full_name FROM hr_person_skills p JOIN hr_skills s ON s.id = p.skill_id JOIN users u ON u.id = p.user_id
       WHERE p.org_id = $1 AND p.expires_on IS NOT NULL AND p.expires_on BETWEEN $2 AND $3 AND p.expiry_alerted IS NULL`, [orgId, d, addDays(d, 30)]);
    for (const x of exp) {
      await tell(orgId, [x.user_id], `Your ${x.name} certificate expires on ${x.e}`, 'Renew it and upload the new one under My skills.', '/hrms/me/skills');
      await tell(orgId, (await hrPeople(orgId)).filter((u) => u !== x.user_id), `${x.full_name}: ${x.name} certificate expires on ${x.e}`, null, '/hrms/skills');
      await exec(`UPDATE hr_person_skills SET expiry_alerted = $2 WHERE id = $1`, [x.id, d]);
    }
  }
  return { posted, rewards };
}
export function startMilestonesWorker() {
  const t = setInterval(() => { runMilestonesOnce().catch((e) => logger.warn({ err: (e as Error).message }, 'milestones worker failed')); }, 60 * 60_000);
  t.unref?.(); return t;
}
growRouter.get('/milestones', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  ok(res, { on: s.milestones_on, rewards: s.milestone_rewards,
    recent: await query(`SELECT m.kind, m.mkey, DATE_FORMAT(m.on_date, '%Y-%m-%d') AS on_date, u.full_name, b.amount_paise / 100 AS reward, b.pay_month FROM hr_milestones m JOIN users u ON u.id = m.user_id LEFT JOIN hr_bonuses b ON b.id = m.bonus_id
       WHERE m.org_id = $1 ORDER BY m.on_date DESC, m.created_at DESC LIMIT 100`, [orgId]),
    upcoming: await query(`SELECT u.full_name, DATE_FORMAT(e.join_date, '%Y-%m-%d') AS join_date FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status = 'active' AND e.join_date IS NOT NULL
       AND DATE_FORMAT(e.join_date, '%m-%d') BETWEEN DATE_FORMAT(CURDATE(), '%m-%d') AND DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 30 DAY), '%m-%d') AND YEAR(e.join_date) < YEAR(CURDATE()) ORDER BY DATE_FORMAT(e.join_date, '%m-%d')`, [orgId]) });
}));
growRouter.put('/milestones', manage, wrap(async (req, res) => {
  const b = parse(z.object({ on: z.boolean(), rewards: z.record(z.string().regex(/^(\d{1,2}|every_year|days_100|confirmed)$/, 'Use a number of years, every_year, days_100 or confirmed.'), z.coerce.number().min(0).max(1_000_000)).default({}) }), req.body);
  const orgId = orgIdOf(req); await settingsOf(orgId);
  await exec(`UPDATE hr_settings SET milestones_on = $2, milestone_rewards = $3 WHERE org_id = $1`, [orgId, b.on, JSON.stringify(b.rewards)]);
  await audit({ orgId, actor: req.user, action: 'hr.milestones_saved', entityType: 'hr_settings', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));
growRouter.post('/milestones/run', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); if (!(await settingsOf(orgId)).milestones_on) throw badRequest('Switch milestones on first.');
  ok(res, await runMilestonesOnce(orgId));
}));

// ================================================================== 16. exit interviews and attrition
const REASONS = ['better_pay', 'growth', 'manager', 'relocation', 'studies', 'health', 'family', 'workload', 'culture', 'contract_end', 'performance', 'other'] as const;
const rating = z.number().int().min(1).max(5).nullish();
const exitIn = z.object({ reason: z.enum(REASONS), would_rejoin: z.enum(['yes', 'no', 'maybe']).nullish(), ratings: z.object({ manager: rating, growth: rating, pay: rating, culture: rating, workload: rating }).default({}),
  liked: z.string().trim().max(1000).nullish(), improve: z.string().trim().max(1000).nullish(), comments: z.string().trim().max(2000).nullish() });
const shapeExit = (x: any) => ({ user_id: x.user_id, full_name: x.full_name ?? null, reason: x.reason, voluntary: !!x.voluntary, would_rejoin: x.would_rejoin, ratings: typeof x.ratings === 'string' ? JSON.parse(x.ratings) : x.ratings ?? {},
  liked: x.liked, improve: x.improve, comments: x.comments, source: x.source, department: x.department, manager_id: x.manager_id, manager_name: x.manager_name ?? null, submitted_at: x.submitted_at, exit_date: ymdOf(x.exit_date) });
async function saveExit(orgId: string, userId: string, b: z.infer<typeof exitIn>, source: 'self' | 'hr', by: string, voluntary: boolean) {
  const e = await queryOne(`SELECT department, reporting_manager_id FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId]);
  await exec(`INSERT INTO hr_exit_interviews (id, org_id, user_id, reason, voluntary, would_rejoin, ratings, liked, improve, comments, source, filled_by, department, manager_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ON DUPLICATE KEY UPDATE reason = VALUES(reason), voluntary = VALUES(voluntary), would_rejoin = VALUES(would_rejoin), ratings = VALUES(ratings), liked = VALUES(liked), improve = VALUES(improve), comments = VALUES(comments), source = VALUES(source), filled_by = VALUES(filled_by)`,
    [newId(), orgId, userId, b.reason, voluntary, b.would_rejoin ?? null, JSON.stringify(b.ratings), b.liked || null, b.improve || null, b.comments || null, source, by, e?.department ?? null, e?.reporting_manager_id ?? null]);
}
growMe.get('/exit-interview', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req));
  const allowed = ['submitted', 'accepted'].includes(e.resign_status) || !!e.exit_date;
  const x = await queryOne(`SELECT * FROM hr_exit_interviews WHERE org_id = $1 AND user_id = $2`, [orgId, me(req)]);
  ok(res, { allowed, form: x ? shapeExit(x) : null, reasons: REASONS });
}));
growMe.post('/exit-interview', wrap(async (req, res) => {
  const b = parse(exitIn, req.body); const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req));
  if (!(['submitted', 'accepted'].includes(e.resign_status) || e.exit_date)) throw badRequest('The exit interview opens once your resignation is in, or HR has set your last day.');
  const x = await queryOne(`SELECT source FROM hr_exit_interviews WHERE org_id = $1 AND user_id = $2`, [orgId, me(req)]);
  if (x?.source === 'hr') throw conflict('HR has already recorded your exit interview.', 'DONE');
  await saveExit(orgId, me(req), b, 'self', me(req), true);
  await tell(orgId, await hrPeople(orgId), `Exit interview from ${req.user!.fullName ?? req.user!.email}`, null, '/hrms/attrition');
  ok(res, { saved: true });
}));
growRouter.get('/exit-interviews', read, wrap(async (req, res) => ok(res, (await query(`SELECT x.*, u.full_name, m.full_name AS manager_name, e.exit_date FROM hr_exit_interviews x JOIN users u ON u.id = x.user_id LEFT JOIN users m ON m.id = x.manager_id
   LEFT JOIN hr_employees e ON e.org_id = x.org_id AND e.user_id = x.user_id WHERE x.org_id = $1 ORDER BY x.submitted_at DESC LIMIT 300`, [orgIdOf(req)])).map(shapeExit))));
growRouter.put('/exit-interviews/:userId', manage, wrap(async (req, res) => {
  const b = parse(exitIn.extend({ voluntary: z.boolean().default(true) }), req.body); const orgId = orgIdOf(req); const userId = parse(uuid, req.params.userId);
  if (!(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId]))) throw notFound('Employee');
  await saveExit(orgId, userId, b, 'hr', me(req), b.voluntary); await act(orgId, userId, me(req), 'exit_interview_recorded', b.reason); ok(res, { saved: true });
}));
export async function attritionOf(orgId: string, from: string, to: string) {
  const exits = await query(`SELECT e.user_id, u.full_name, DATE_FORMAT(e.exit_date, '%Y-%m-%d') AS exit_date, DATE_FORMAT(e.join_date, '%Y-%m-%d') AS join_date, e.department, e.reporting_manager_id,
      x.reason, x.voluntary, x.would_rejoin, x.ratings, x.department AS x_dept, x.manager_id AS x_mgr, m.full_name AS mgr_name, m2.full_name AS mgr2_name
     FROM hr_employees e JOIN users u ON u.id = e.user_id LEFT JOIN hr_exit_interviews x ON x.org_id = e.org_id AND x.user_id = e.user_id
     LEFT JOIN users m ON m.id = x.manager_id LEFT JOIN users m2 ON m2.id = e.reporting_manager_id
     WHERE e.org_id = $1 AND e.exit_date BETWEEN $2 AND $3 AND (e.status = 'exited' OR e.exit_date <= CURDATE()) ORDER BY e.exit_date`, [orgId, from, to]);
  const hc = async (d: string) => Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND (join_date IS NULL OR join_date <= $2) AND (exit_date IS NULL OR exit_date > $2) AND (status <> 'exited' OR exit_date IS NOT NULL)`, [orgId, d])).n);
  const start = await hc(from); const end = await hc(to); const avg = (start + end) / 2;
  const group = (key: (x: any) => string) => { const m = new Map<string, number>(); for (const x of exits) m.set(key(x), (m.get(key(x)) ?? 0) + 1); return [...m.entries()].map(([k, n]) => ({ key: k, exits: n })).sort((a, b) => b.exits - a.exits); };
  const ratings: Record<string, number[]> = {};
  for (const x of exits) { const r = typeof x.ratings === 'string' ? JSON.parse(x.ratings) : x.ratings ?? {}; for (const [k, v] of Object.entries(r)) if (typeof v === 'number') (ratings[k] ??= []).push(v); }
  const tenureDays = (x: any) => (x.join_date ? Math.round((new Date(`${x.exit_date}T00:00:00Z`).getTime() - new Date(`${x.join_date}T00:00:00Z`).getTime()) / 86400000) : null);
  return { from, to, exits: exits.length, headcount_start: start, headcount_end: end, attrition_percent: avg ? Math.round(exits.length / avg * 1000) / 10 : null,
    voluntary: exits.filter((x: any) => x.reason && x.voluntary).length, involuntary: exits.filter((x: any) => x.reason && !x.voluntary).length, no_interview: exits.filter((x: any) => !x.reason).length,
    early_exits: exits.filter((x: any) => { const t = tenureDays(x); return t != null && t < 365; }).length,
    by_reason: group((x) => x.reason ?? 'not recorded'), by_department: group((x) => x.x_dept ?? x.department ?? 'No department'), by_manager: group((x) => x.mgr_name ?? x.mgr2_name ?? 'No manager'),
    by_month: group((x) => String(x.exit_date).slice(0, 7)).sort((a, b) => a.key.localeCompare(b.key)),
    would_rejoin: { yes: exits.filter((x: any) => x.would_rejoin === 'yes').length, maybe: exits.filter((x: any) => x.would_rejoin === 'maybe').length, no: exits.filter((x: any) => x.would_rejoin === 'no').length },
    average_ratings: Object.fromEntries(Object.entries(ratings).map(([k, v]) => [k, Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10])),
    people: exits.map((x: any) => ({ user_id: x.user_id, full_name: x.full_name, exit_date: x.exit_date, department: x.x_dept ?? x.department, manager: x.mgr_name ?? x.mgr2_name, reason: x.reason, tenure_days: tenureDays(x) })),
    note: 'Attrition % = people who left in the period ÷ the average headcount at its start and end.' };
}
growRouter.get('/attrition', read, wrap(async (req, res) => {
  const q = parse(z.object({ from: date, to: date }), req.query); if (q.to < q.from) throw badRequest('The end date is before the start date.');
  ok(res, await attritionOf(orgIdOf(req), q.from, q.to));
}));

// ================================================================== 17. trainer cost against workshop revenue
export async function trainerProfitOf(orgId: string, fromM: string, toM: string) {
  const from = `${fromM}-01`; const to = monthEnd(toM);
  const ws = await query(`SELECT id, trainer_id, partner_id, school_name, status, pay_status, COALESCE(paid_paise,0) AS paid, COALESCE(quote_total_paise,0) AS quoted, COALESCE(trainer_travel_paise,0) AS travel
     FROM school_workshops WHERE org_id = $1 AND workshop_date BETWEEN $2 AND $3 AND status <> 'cancelled'`, [orgId, from, to]);
  const people = new Map<string, string>((await trainers(orgId)).map((t: any) => [t.id, t.full_name]));
  for (const id of new Set(ws.filter((w: any) => w.trainer_id).map((w: any) => w.trainer_id as string))) if (!people.has(id)) people.set(id, (await queryOne(`SELECT full_name FROM users WHERE id = $1`, [id]))?.full_name ?? 'Trainer');
  const { hourlyCosts, timesheetReport } = await import('./timex.js');
  const out = [];
  for (const [uid, name] of people) {
    const mine = ws.filter((w: any) => w.trainer_id === uid);
    const revenue = mine.filter((w: any) => w.pay_status === 'paid').reduce((a: number, w: any) => a + Number(w.paid), 0);
    const quoted = mine.filter((w: any) => w.pay_status !== 'paid').reduce((a: number, w: any) => a + Number(w.quoted), 0);
    const travelWs = mine.reduce((a: number, w: any) => a + Number(w.travel), 0);
    const hr = await queryOne(`SELECT COALESCE(SUM(gross_paise - lop_paise + ot_paise + bonus_paise + esi_employer_paise + pf_paise + lwf_employer_paise),0) AS t FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND pay_month BETWEEN $3 AND $4 AND status IN ('submitted','paid')`, [orgId, uid, fromM, toM]);
    const hourly = await queryOne(`SELECT COALESCE(SUM(l.total_paise),0) AS t FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE r.org_id = $1 AND l.teacher_user_id = $2 AND r.month BETWEEN $3 AND $4 AND r.status IN ('approved','paid')`, [orgId, uid, fromM, toM]);
    const claims = await queryOne(`SELECT COALESCE(SUM(amount_paise),0) AS t FROM hr_claims WHERE org_id = $1 AND user_id = $2 AND status IN ('approved','paid') AND category IN ('travel','fuel','toll') AND spent_on BETWEEN $3 AND $4`, [orgId, uid, from, to]);
    const ts = await queryOne(`SELECT COALESCE(SUM(minutes),0) AS total, COALESCE(SUM(CASE WHEN project_kind IN ('workshop','school') THEN minutes END),0) AS ws FROM hr_timesheets WHERE org_id = $1 AND user_id = $2 AND status = 'approved' AND work_date BETWEEN $3 AND $4`, [orgId, uid, from, to]);
    const pay = Number(hr.t) + Number(hourly.t); const total = Number(ts.total); const share = total ? Number(ts.ws) / total : null;
    if (!mine.length && !pay && !Number(claims.t)) continue;
    const payShare = share == null ? pay : Math.round(pay * share);
    const cost = payShare + travelWs + Number(claims.t);
    out.push({ user_id: uid, full_name: name, workshops: mine.length, revenue: revenue / 100, quoted_unpaid: quoted / 100, pay: pay / 100, workshop_share_percent: share == null ? null : Math.round(share * 100),
      pay_counted: payShare / 100, travel_workshops: travelWs / 100, travel_claims: Number(claims.t) / 100, cost: cost / 100, profit: (revenue - cost) / 100, uses_timesheets: share != null });
  }
  // per school: paid revenue against travel and the trainer time logged on its workshops
  const rep = await timesheetReport(orgId, from, to); void hourlyCosts;
  const schools = new Map<string, any>();
  for (const w of ws) {
    const key = w.partner_id ? `p:${w.partner_id}` : `n:${w.school_name}`;
    const s = schools.get(key) ?? { key, name: w.school_name, workshops: 0, revenue: 0, quoted_unpaid: 0, travel: 0, time_cost: 0, hours: 0 };
    s.workshops++; if (w.pay_status === 'paid') s.revenue += Number(w.paid); else s.quoted_unpaid += Number(w.quoted); s.travel += Number(w.travel); schools.set(key, s);
  }
  for (const r of rep.schools) { const s = schools.get(r.key); if (s) { s.time_cost += Math.round(r.cost * 100); s.hours += r.hours; } }
  return { from: fromM, to: toM, trainers: out.sort((a, b) => b.profit - a.profit),
    schools: [...schools.values()].map((s) => ({ ...s, revenue: s.revenue / 100, quoted_unpaid: s.quoted_unpaid / 100, travel: s.travel / 100, time_cost: s.time_cost / 100, profit: (s.revenue - s.travel - s.time_cost) / 100 })).sort((a, b) => b.profit - a.profit),
    notes: ['Revenue is only workshop payments confirmed by Razorpay. Quoted amounts not yet paid are shown separately and not counted.',
      'Pay is the salary sent or paid, with employer ESI and LWF (employer PF is taken as equal to the employee PF) plus approved hourly teacher pay. When the trainer logs timesheets, only the share of time on workshops and schools is counted; otherwise all pay is counted.',
      'Travel is the travel cost entered on the workshops plus approved travel, fuel and toll claims.', 'Per school, trainer time counts only where timesheets were logged against the school or its workshops.'] };
}
growRouter.get('/trainer-profit', requireAnyPerm('hr:read', 'hr:payroll_confirm'), wrap(async (req, res) => {
  const q = parse(z.object({ from: monthQ, to: monthQ }), req.query); if (q.to < q.from) throw badRequest('The end month is before the start month.');
  ok(res, await trainerProfitOf(orgIdOf(req), q.from, q.to));
}));
