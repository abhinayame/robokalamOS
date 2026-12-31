import { Router, type Request } from 'express';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { act, addDays, employeeOf, hasRole, hrPeople, selfOf, tell, today } from './common.js';

/**
 * Phase 57, items 7, 8, 9, 11 and 16.
 *  7. Onboarding (and exit) checklists: a template of steps (who does each, due how many days after joining or leaving) is copied for
 *     each person; HR sees who is stuck where. Employees tick their own steps.
 *  8. Reviews and goals: a review cycle, goals per person with progress, self rating, the reporting manager's rating, a meeting note and
 *     a final rating. The reporting manager reviews their own team; HR can review anyone.
 *  9. Staff training: courses from the existing courses section (staff or both audiences) assigned to employees; completion per person.
 * 11. Org chart from the reporting manager on each profile.
 * 16. HR helpdesk: questions and complaints tracked to the end. Harassment (or anything marked confidential) is visible only to the person
 *     who raised it and the owner (and the platform's super admin), never to other HR staff.
 * Mounted at /api/hr/people.
 */
export const peopleRouter = Router();
peopleRouter.use(requireOrg);
const self = requirePerm('hr:self'); const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const ymdOf = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const me = (req: Request) => req.user!.id;

// ------------------------------------------------------------------ 7. checklists
const ITEM = z.object({ title: z.string().trim().min(2).max(200), owner: z.enum(['hr', 'employee', 'manager']), due_days: z.coerce.number().int().min(-60).max(365).default(0) });
const STARTER_ONBOARDING = [
  { title: 'Collect ID proof, address proof and certificates', owner: 'hr', due_days: 0 }, { title: 'Upload your documents in HRMS SJ', owner: 'employee', due_days: 1 },
  { title: 'Add bank details for salary', owner: 'hr', due_days: 2 }, { title: 'Issue appointment letter', owner: 'hr', due_days: 3 },
  { title: 'Hand over ID card', owner: 'hr', due_days: 3 }, { title: 'Hand over robotics kit / laptop', owner: 'manager', due_days: 1 },
  { title: 'Finish the staff training courses', owner: 'employee', due_days: 14 }, { title: 'First-week check-in meeting', owner: 'manager', due_days: 7 },
];
const STARTER_EXIT = [
  { title: 'Return robotics kit / laptop', owner: 'employee', due_days: 0 }, { title: 'Return ID card', owner: 'employee', due_days: 0 },
  { title: 'Hand over classes and batches', owner: 'manager', due_days: -3 }, { title: 'Exit interview', owner: 'hr', due_days: -1 },
  { title: 'Full and final settlement', owner: 'hr', due_days: 30 }, { title: 'Disable the staff login', owner: 'hr', due_days: 1 },
];
async function ensureChecklistTemplates(orgId: string) {
  if (await queryOne(`SELECT 1 AS x FROM hr_checklist_templates WHERE org_id = $1 LIMIT 1`, [orgId])) return;
  await exec(`INSERT INTO hr_checklist_templates (id, org_id, kind, name, items, is_default) VALUES ($1,$2,'onboarding','Standard onboarding',$3,TRUE), ($4,$2,'exit','Standard exit',$5,TRUE)`,
    [newId(), orgId, JSON.stringify(STARTER_ONBOARDING), newId(), JSON.stringify(STARTER_EXIT)]);
}
const items = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v) as z.infer<typeof ITEM>[];
/** Copy a checklist template for one person. Starts from their joining date (onboarding) or exit date (exit). Does nothing if they already have one. */
export async function startChecklist(orgId: string, userId: string, kind: 'onboarding' | 'exit', fromDate: string, actorId: string | null, templateId?: string | null, db?: Db) {
  await ensureChecklistTemplates(orgId);
  if (await queryOne(`SELECT 1 AS x FROM hr_checklist_items WHERE org_id = $1 AND user_id = $2 AND kind = $3 LIMIT 1`, [orgId, userId, kind], db)) return 0;
  const t = templateId ? await queryOne(`SELECT items FROM hr_checklist_templates WHERE id = $1 AND org_id = $2 AND kind = $3`, [templateId, orgId, kind], db)
    : await queryOne(`SELECT items FROM hr_checklist_templates WHERE org_id = $1 AND kind = $2 ORDER BY is_default DESC, created_at LIMIT 1`, [orgId, kind], db);
  if (!t) return 0;
  const list = items(t.items); let i = 0;
  for (const it of list) await exec(`INSERT INTO hr_checklist_items (id, org_id, user_id, kind, title, owner, position, due_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [newId(), orgId, userId, kind, it.title, it.owner, i++, addDays(fromDate, it.due_days)], db);
  await act(orgId, userId, actorId, `${kind}_started`, `${list.length} steps`, db);
  return list.length;
}
peopleRouter.get('/checklists/templates', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); await ensureChecklistTemplates(orgId);
  ok(res, (await query(`SELECT id, kind, name, items, is_default FROM hr_checklist_templates WHERE org_id = $1 ORDER BY kind, is_default DESC, name`, [orgId])).map((t: any) => ({ ...t, items: items(t.items) })));
}));
const tplBody = z.object({ kind: z.enum(['onboarding', 'exit']), name: z.string().trim().min(2).max(120), items: z.array(ITEM).min(1).max(60), is_default: z.boolean().default(false) });
peopleRouter.post('/checklists/templates', manage, wrap(async (req, res) => {
  const b = parse(tplBody, req.body); const orgId = orgIdOf(req); const id = newId();
  await tx(async (db) => {
    if (b.is_default) await exec(`UPDATE hr_checklist_templates SET is_default = FALSE WHERE org_id = $1 AND kind = $2`, [orgId, b.kind], db);
    await exec(`INSERT INTO hr_checklist_templates (id, org_id, kind, name, items, is_default) VALUES ($1,$2,$3,$4,$5,$6)`, [id, orgId, b.kind, b.name, JSON.stringify(b.items), b.is_default], db);
  });
  ok(res, { id }, undefined, 201);
}));
peopleRouter.put('/checklists/templates/:id', manage, wrap(async (req, res) => {
  const b = parse(tplBody, req.body); const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  await tx(async (db) => {
    if (b.is_default) await exec(`UPDATE hr_checklist_templates SET is_default = FALSE WHERE org_id = $1 AND kind = $2`, [orgId, b.kind], db);
    const r: any = await exec(`UPDATE hr_checklist_templates SET kind = $3, name = $4, items = $5, is_default = $6 WHERE id = $1 AND org_id = $2`, [id, orgId, b.kind, b.name, JSON.stringify(b.items), b.is_default], db);
    if (!r.affectedRows) throw notFound('Checklist template');
  });
  ok(res, { saved: true });
}));
/** Who is where: every open checklist with steps done, overdue steps and the next step. */
peopleRouter.get('/checklists', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await today(orgId);
  const rows = await query(`SELECT i.*, u.full_name, e.employee_code, e.department, x.full_name AS done_by_name FROM hr_checklist_items i JOIN users u ON u.id = i.user_id LEFT JOIN hr_employees e ON e.org_id = i.org_id AND e.user_id = i.user_id LEFT JOIN users x ON x.id = i.done_by
     WHERE i.org_id = $1 ORDER BY u.full_name, i.kind, i.position`, [orgId]);
  const groups = new Map<string, any>();
  for (const r of rows) {
    const k = `${r.user_id}:${r.kind}`; if (!groups.has(k)) groups.set(k, { user_id: r.user_id, full_name: r.full_name, employee_code: r.employee_code, department: r.department, kind: r.kind, items: [] as any[] });
    groups.get(k).items.push({ id: r.id, title: r.title, owner: r.owner, due_on: ymdOf(r.due_on), done_at: r.done_at, done_by_name: r.done_by_name, note: r.note, overdue: !r.done_at && !!r.due_on && ymdOf(r.due_on)! < d });
  }
  const list = [...groups.values()].map((g) => ({ ...g, done: g.items.filter((i: any) => i.done_at).length, total: g.items.length, overdue: g.items.filter((i: any) => i.overdue).length, next: g.items.find((i: any) => !i.done_at) ?? null }));
  ok(res, { open: list.filter((g) => g.done < g.total), finished: list.filter((g) => g.done === g.total) });
}));
peopleRouter.post('/checklists/:userId/start', manage, wrap(async (req, res) => {
  const b = parse(z.object({ kind: z.enum(['onboarding', 'exit']), template_id: uuid.nullish() }), req.body); const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId));
  const from = b.kind === 'exit' ? ymdOf(e.exit_date) ?? await today(orgId) : ymdOf(e.join_date) ?? await today(orgId);
  const n = await startChecklist(orgId, e.user_id, b.kind, from, me(req), b.template_id);
  if (!n) throw conflict(`${e.full_name} already has an ${b.kind} checklist.`, 'EXISTS');
  await tell(orgId, [e.user_id], b.kind === 'onboarding' ? 'Welcome! Your joining checklist is ready' : 'Your exit checklist is ready', 'Open HRMS SJ → My HR to see your steps.', '/hrms/me');
  ok(res, { steps: n }, undefined, 201);
}));
peopleRouter.post('/checklists/items', manage, wrap(async (req, res) => {
  const b = parse(ITEM.extend({ user_id: uuid, kind: z.enum(['onboarding', 'exit']), due_on: date.nullish() }), req.body); const orgId = orgIdOf(req); await employeeOf(orgId, b.user_id);
  const pos = Number((await queryOne(`SELECT COALESCE(MAX(position),0) + 1 AS p FROM hr_checklist_items WHERE org_id = $1 AND user_id = $2 AND kind = $3`, [orgId, b.user_id, b.kind])).p);
  const id = newId(); await exec(`INSERT INTO hr_checklist_items (id, org_id, user_id, kind, title, owner, position, due_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, orgId, b.user_id, b.kind, b.title, b.owner, pos, b.due_on ?? null]);
  ok(res, { id }, undefined, 201);
}));
/** Tick or untick a step: HR any step; the employee their own steps; the reporting manager the manager steps of their team. */
peopleRouter.post('/checklists/items/:id/toggle', requireAnyPerm('hr:self', 'hr:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ done: z.boolean(), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const it = await queryOne(`SELECT i.*, e.reporting_manager_id FROM hr_checklist_items i LEFT JOIN hr_employees e ON e.org_id = i.org_id AND e.user_id = i.user_id WHERE i.id = $1 AND i.org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!it) throw notFound('Step');
  const isHr = req.user!.isSuperAdmin || req.user!.permissions.has('hr:manage');
  const mine = it.owner === 'employee' && it.user_id === me(req); const asManager = it.owner === 'manager' && it.reporting_manager_id === me(req);
  if (!isHr && !mine && !asManager) throw forbidden('This step is for someone else.');
  await exec(`UPDATE hr_checklist_items SET done_at = ${b.done ? 'NOW(3)' : 'NULL'}, done_by = $2, note = COALESCE($3, note) WHERE id = $1`, [it.id, b.done ? me(req) : null, b.note || null]);
  await act(orgId, it.user_id, me(req), b.done ? 'checklist_step_done' : 'checklist_step_reopened', it.title);
  ok(res, { saved: true });
}));
peopleRouter.get('/checklists/mine', self, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const own = await query(`SELECT id, kind, title, owner, DATE_FORMAT(due_on, '%Y-%m-%d') AS due_on, done_at FROM hr_checklist_items WHERE org_id = $1 AND user_id = $2 ORDER BY kind, position`, [orgId, me(req)]);
  const team = await query(`SELECT i.id, i.kind, i.title, i.owner, DATE_FORMAT(i.due_on, '%Y-%m-%d') AS due_on, i.done_at, u.full_name FROM hr_checklist_items i JOIN hr_employees e ON e.org_id = i.org_id AND e.user_id = i.user_id JOIN users u ON u.id = i.user_id
     WHERE i.org_id = $1 AND e.reporting_manager_id = $2 AND i.owner = 'manager' AND i.done_at IS NULL ORDER BY i.due_on`, [orgId, me(req)]);
  ok(res, { mine: own, for_my_team: team });
}));

// ------------------------------------------------------------------ 8. reviews and goals
peopleRouter.get('/reviews/cycles', requireAnyPerm('hr:self', 'hr:read'), wrap(async (req, res) => {
  ok(res, await query(`SELECT c.id, c.name, DATE_FORMAT(c.period_from, '%Y-%m-%d') AS period_from, DATE_FORMAT(c.period_to, '%Y-%m-%d') AS period_to, c.status, c.created_at,
     (SELECT COUNT(*) FROM hr_reviews r WHERE r.cycle_id = c.id) AS reviews, (SELECT COUNT(*) FROM hr_reviews r WHERE r.cycle_id = c.id AND r.status = 'done') AS done FROM hr_review_cycles c WHERE c.org_id = $1 ORDER BY c.period_from DESC`, [orgIdOf(req)]));
}));
/** Open a cycle: a review is created for every active employee, with their reporting manager as the reviewer. */
peopleRouter.post('/reviews/cycles', manage, wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(120), period_from: date, period_to: date }), req.body); const orgId = orgIdOf(req);
  if (b.period_to < b.period_from) throw badRequest('The end is before the start.');
  const id = newId(); let n = 0;
  await tx(async (db) => {
    await exec(`INSERT INTO hr_review_cycles (id, org_id, name, period_from, period_to, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [id, orgId, b.name, b.period_from, b.period_to, me(req)], db);
    for (const e of await query(`SELECT user_id, reporting_manager_id FROM hr_employees WHERE org_id = $1 AND status = 'active'`, [orgId], db)) {
      await exec(`INSERT INTO hr_reviews (id, org_id, cycle_id, user_id, reviewer_id) VALUES ($1,$2,$3,$4,$5)`, [newId(), orgId, id, e.user_id, e.reporting_manager_id ?? null], db); n++;
    }
  });
  await tell(orgId, (await query(`SELECT user_id FROM hr_reviews WHERE cycle_id = $1`, [id])).map((r: any) => r.user_id), `Review "${b.name}" has started`, 'Add your goals and your self review in HRMS SJ → My reviews.', '/hrms/me/reviews');
  await audit({ orgId, actor: req.user, action: 'hr.review_cycle_opened', entityType: 'hr_review_cycle', entityId: id, next: { ...b, reviews: n }, req });
  ok(res, { id, reviews: n }, undefined, 201);
}));
peopleRouter.post('/reviews/cycles/:id/close', manage, wrap(async (req, res) => {
  const r: any = await exec(`UPDATE hr_review_cycles SET status = 'closed' WHERE id = $1 AND org_id = $2 AND status = 'open'`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r.affectedRows) throw notFound('Open cycle'); ok(res, { saved: true });
}));
const shapeReview = (r: any, goals: any[]) => ({ id: r.id, cycle_id: r.cycle_id, cycle_name: r.cycle_name, cycle_status: r.cycle_status, user_id: r.user_id, full_name: r.full_name, department: r.department,
  reviewer_id: r.reviewer_id, reviewer_name: r.reviewer_name, self_rating: r.self_rating, self_note: r.self_note, self_at: r.self_at, manager_rating: r.manager_rating, manager_note: r.manager_note, manager_at: r.manager_at,
  meeting_on: ymdOf(r.meeting_on), meeting_note: r.meeting_note, final_rating: r.final_rating, status: r.status,
  goals: goals.filter((g) => g.user_id === r.user_id && g.cycle_id === r.cycle_id).map((g) => ({ id: g.id, title: g.title, target: g.target, weight: g.weight, progress: g.progress })),
  goal_score: (() => { const gs = goals.filter((g) => g.user_id === r.user_id && g.cycle_id === r.cycle_id); const w = gs.reduce((a, g) => a + g.weight, 0); return w ? Math.round(gs.reduce((a, g) => a + g.progress * g.weight, 0) / w) : null; })() });
const reviewSql = `SELECT r.*, c.name AS cycle_name, c.status AS cycle_status, u.full_name, e.department, v.full_name AS reviewer_name FROM hr_reviews r JOIN hr_review_cycles c ON c.id = r.cycle_id JOIN users u ON u.id = r.user_id
  LEFT JOIN hr_employees e ON e.org_id = r.org_id AND e.user_id = r.user_id LEFT JOIN users v ON v.id = r.reviewer_id`;
async function reviewsWhere(where: string, params: unknown[]) {
  const rows = await query(`${reviewSql} WHERE ${where} ORDER BY c.period_from DESC, u.full_name`, params);
  const cycles = [...new Set(rows.map((r: any) => r.cycle_id as string))];
  let goals: any[] = [];
  if (cycles.length) { const p = new Params(); goals = await query(`SELECT * FROM hr_goals WHERE cycle_id IN ${p.in(cycles)} ORDER BY created_at`, p.values); }
  return rows.map((r: any) => shapeReview(r, goals));
}
peopleRouter.get('/reviews', read, wrap(async (req, res) => {
  const q = parse(z.object({ cycle_id: uuid }), req.query); ok(res, await reviewsWhere(`r.org_id = $1 AND r.cycle_id = $2`, [orgIdOf(req), q.cycle_id]));
}));
peopleRouter.get('/reviews/mine', self, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, { mine: await reviewsWhere(`r.org_id = $1 AND r.user_id = $2`, [orgId, me(req)]), to_review: await reviewsWhere(`r.org_id = $1 AND r.reviewer_id = $2 AND c.status = 'open'`, [orgId, me(req)]) });
}));
async function reviewFor(req: Request, id: string) {
  const r = await queryOne(`SELECT r.*, c.status AS cycle_status FROM hr_reviews r JOIN hr_review_cycles c ON c.id = r.cycle_id WHERE r.id = $1 AND r.org_id = $2`, [id, orgIdOf(req)]); if (!r) throw notFound('Review');
  const isHr = req.user!.isSuperAdmin || req.user!.permissions.has('hr:manage');
  return { r, isHr, isSelf: r.user_id === me(req), isReviewer: r.reviewer_id === me(req) };
}
peopleRouter.post('/reviews/:id/goals', requireAnyPerm('hr:self', 'hr:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ title: z.string().trim().min(2).max(200), target: z.string().trim().max(300).nullish(), weight: z.coerce.number().int().min(1).max(10).default(1) }), req.body);
  const { r, isHr, isSelf, isReviewer } = await reviewFor(req, parse(uuid, req.params.id)); if (!isHr && !isSelf && !isReviewer) throw forbidden();
  if (r.cycle_status !== 'open') throw conflict('This review cycle is closed.', 'CLOSED');
  const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_goals WHERE cycle_id = $1 AND user_id = $2`, [r.cycle_id, r.user_id])).n); if (n >= 15) throw badRequest('At most 15 goals.');
  const id = newId(); await exec(`INSERT INTO hr_goals (id, org_id, cycle_id, user_id, title, target, weight, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, r.org_id, r.cycle_id, r.user_id, b.title, b.target || null, b.weight, me(req)]);
  await act(r.org_id, r.user_id, me(req), 'goal_added', b.title); ok(res, { id }, undefined, 201);
}));
peopleRouter.patch('/goals/:id', requireAnyPerm('hr:self', 'hr:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ progress: z.coerce.number().int().min(0).max(100).optional(), title: z.string().trim().min(2).max(200).optional(), target: z.string().trim().max(300).nullish(), weight: z.coerce.number().int().min(1).max(10).optional(), remove: z.boolean().optional() }), req.body);
  const orgId = orgIdOf(req); const g = await queryOne(`SELECT g.*, r.id AS review_id FROM hr_goals g JOIN hr_reviews r ON r.cycle_id = g.cycle_id AND r.user_id = g.user_id WHERE g.id = $1 AND g.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!g) throw notFound('Goal');
  const { r, isHr, isSelf, isReviewer } = await reviewFor(req, g.review_id); if (!isHr && !isSelf && !isReviewer) throw forbidden();
  if (r.cycle_status !== 'open') throw conflict('This review cycle is closed.', 'CLOSED');
  if (b.remove) { await exec(`DELETE FROM hr_goals WHERE id = $1`, [g.id]); return ok(res, { deleted: true }); }
  await exec(`UPDATE hr_goals SET progress = $2, title = $3, target = $4, weight = $5 WHERE id = $1`, [g.id, b.progress ?? g.progress, b.title ?? g.title, b.target === undefined ? g.target : (b.target || null), b.weight ?? g.weight]);
  ok(res, { saved: true });
}));
/** One step of the review. The employee rates themselves; the reviewer (manager or HR) rates; then the meeting note and final rating. */
peopleRouter.post('/reviews/:id/step', requireAnyPerm('hr:self', 'hr:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ step: z.enum(['self', 'manager', 'meeting']), rating: z.coerce.number().int().min(1).max(5).optional(), note: z.string().trim().max(2000).nullish(), meeting_on: date.nullish() }), req.body);
  const { r, isHr, isSelf, isReviewer } = await reviewFor(req, parse(uuid, req.params.id));
  if (r.cycle_status !== 'open') throw conflict('This review cycle is closed.', 'CLOSED');
  if (b.step === 'self') {
    if (!isSelf) throw forbidden('Only the employee writes the self review.'); if (!b.rating) throw badRequest('Choose a rating from 1 to 5.');
    await exec(`UPDATE hr_reviews SET self_rating = $2, self_note = $3, self_at = NOW(3), status = IF(status = 'self', 'manager', status) WHERE id = $1`, [r.id, b.rating, b.note || null]);
    await tell(r.org_id, r.reviewer_id ? [r.reviewer_id] : await hrPeople(r.org_id), 'A self review is ready for you', null, r.reviewer_id ? '/hrms/me/reviews' : '/hrms/reviews');
  } else {
    if (isSelf && !req.user!.isSuperAdmin) throw forbidden('You cannot review yourself.');
    if (!isReviewer && !isHr) throw forbidden('Only the reviewer or HR does this.');
    if (b.step === 'manager') {
      if (!b.rating) throw badRequest('Choose a rating from 1 to 5.');
      await exec(`UPDATE hr_reviews SET manager_rating = $2, manager_note = $3, manager_at = NOW(3), reviewer_id = COALESCE(reviewer_id, $4), status = IF(status IN ('self','manager'), 'meeting', status) WHERE id = $1`, [r.id, b.rating, b.note || null, me(req)]);
    } else {
      if (!b.rating) throw badRequest('Choose the final rating from 1 to 5.');
      await exec(`UPDATE hr_reviews SET meeting_on = $2, meeting_note = $3, final_rating = $4, status = 'done' WHERE id = $1`, [r.id, b.meeting_on ?? await today(r.org_id), b.note || null, b.rating]);
      await tell(r.org_id, [r.user_id], 'Your review is complete', `Final rating: ${b.rating} of 5`, '/hrms/me/reviews');
    }
  }
  await act(r.org_id, r.user_id, me(req), `review_${b.step}`, b.rating ? `Rating ${b.rating}/5` : null);
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ 9. staff training (the existing courses)
peopleRouter.get('/training', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const courses = await query(`SELECT c.id, c.title, c.audience, (SELECT COUNT(*) FROM lms_lessons l WHERE l.course_id = c.id AND l.deleted_at IS NULL) AS lessons FROM lms_courses c WHERE c.org_id = $1 AND c.status = 'published' AND c.deleted_at IS NULL AND c.audience IN ('staff','both') ORDER BY c.title`, [orgId]);
  const rows = await query(`SELECT en.id, en.course_id, en.user_id, en.status, en.due_at, en.started_at, en.completed_at, u.full_name, c.title,
      (SELECT COUNT(*) FROM lms_progress p WHERE p.enrollment_id = en.id AND p.completed_at IS NOT NULL) AS done,
      (SELECT COUNT(*) FROM lms_lessons l WHERE l.course_id = en.course_id AND l.deleted_at IS NULL AND l.required = TRUE) AS required
     FROM lms_enrollments en JOIN users u ON u.id = en.user_id JOIN lms_courses c ON c.id = en.course_id JOIN hr_employees e ON e.org_id = en.org_id AND e.user_id = en.user_id
     WHERE en.org_id = $1 AND en.user_id IS NOT NULL AND en.status <> 'removed' ORDER BY u.full_name, c.title`, [orgId]);
  const d = new Date();
  ok(res, { courses, assignments: rows.map((r: any) => ({ ...r, overdue: r.status !== 'completed' && r.due_at && new Date(r.due_at) < d })),
    note: courses.length ? null : 'No published courses for staff yet. Make one in Courses and set its audience to staff (or both).' });
}));
peopleRouter.post('/training/assign', manage, wrap(async (req, res) => {
  const b = parse(z.object({ course_id: uuid, user_ids: z.array(uuid).min(1).max(500), due_on: date.nullish() }), req.body); const orgId = orgIdOf(req);
  const c = await queryOne(`SELECT id, title FROM lms_courses WHERE id = $1 AND org_id = $2 AND status = 'published' AND deleted_at IS NULL AND audience IN ('staff','both')`, [b.course_id, orgId]);
  if (!c) throw notFound('Published staff course');
  const p = new Params(); const ok2 = (await query(`SELECT user_id FROM hr_employees WHERE org_id = ${p.add(orgId)} AND status <> 'exited' AND user_id IN ${p.in(b.user_ids)}`, p.values)).map((r: any) => r.user_id);
  let added = 0;
  for (const u of ok2) {
    const r: any = await exec(`INSERT IGNORE INTO lms_enrollments (id, org_id, course_id, user_id, assigned_by, due_at) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, c.id, u, me(req), b.due_on ? `${b.due_on} 23:59:59` : null]);
    if (r.affectedRows) { added++; await act(orgId, u, me(req), 'training_assigned', `${c.title}${b.due_on ? ` (by ${b.due_on})` : ''}`); }
  }
  if (added) await tell(orgId, ok2, `Training assigned: ${c.title}`, b.due_on ? `Finish by ${b.due_on}` : null, '/learn');
  ok(res, { added, already: ok2.length - added });
}));

// ------------------------------------------------------------------ 11. org chart
peopleRouter.get('/org-chart', requireAnyPerm('hr:self', 'hr:read'), wrap(async (req, res) => {
  const rows = await query(`SELECT e.user_id, u.full_name, e.designation, e.department, e.reporting_manager_id, e.employee_code FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status <> 'exited' ORDER BY u.full_name`, [orgIdOf(req)]);
  const ids = new Set(rows.map((r: any) => r.user_id));
  const kids = new Map<string | null, any[]>();
  for (const r of rows) { const m = r.reporting_manager_id && ids.has(r.reporting_manager_id) && r.reporting_manager_id !== r.user_id ? r.reporting_manager_id : null; if (!kids.has(m)) kids.set(m, []); kids.get(m)!.push(r); }
  const seen = new Set<string>();
  const build = (r: any): any => { seen.add(r.user_id); return { user_id: r.user_id, full_name: r.full_name, designation: r.designation, department: r.department, employee_code: r.employee_code, reports: (kids.get(r.user_id) ?? []).filter((k) => !seen.has(k.user_id)).map(build) }; };
  const roots = (kids.get(null) ?? []).map(build);
  for (const r of rows) if (!seen.has(r.user_id)) roots.push(build(r));      // a loop in reporting lines: shown at the top level
  ok(res, { roots, people: rows.length });
}));

// ------------------------------------------------------------------ 16. HR helpdesk
const CATS = ['payroll', 'leave', 'it', 'facilities', 'documents', 'harassment', 'other'] as const;
const canSeeConfidential = (req: Request) => hasRole(req, 'owner', 'super_admin');
peopleRouter.get('/tickets/mine', self, wrap(async (req, res) => {
  ok(res, await query(`SELECT t.id, t.category, t.subject, t.confidential, t.status, t.priority, t.created_at, t.updated_at, t.resolved_at FROM hr_tickets t WHERE t.org_id = $1 AND t.user_id = $2 ORDER BY t.updated_at DESC LIMIT 200`, [orgIdOf(req), me(req)]));
}));
peopleRouter.post('/tickets', self, limit('hr ticket', 10), wrap(async (req, res) => {
  const b = parse(z.object({ category: z.enum(CATS), subject: z.string().trim().min(3).max(160), body: z.string().trim().min(5, 'Describe the issue.').max(4000), confidential: z.boolean().default(false) }), req.body);
  const orgId = orgIdOf(req); await selfOf(orgId, me(req)); const conf = b.confidential || b.category === 'harassment';
  const id = newId();
  await tx(async (db) => {
    await exec(`INSERT INTO hr_tickets (id, org_id, user_id, category, subject, confidential, priority) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, me(req), b.category, b.subject, conf, b.category === 'harassment' ? 'high' : 'normal'], db);
    await exec(`INSERT INTO hr_ticket_messages (id, ticket_id, author_id, body) VALUES ($1,$2,$3,$4)`, [newId(), id, me(req), b.body], db);
  });
  // confidential issues go only to the owner(s); others to HR
  const owners = (await query(`SELECT DISTINCT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.org_id = $1 AND r.code = 'owner'`, [orgId])).map((x: any) => x.user_id);
  await tell(orgId, (conf ? owners : await hrPeople(orgId)).filter((u: string) => u !== me(req)), conf ? 'A confidential HR issue was raised' : `HR helpdesk: ${b.subject}`, conf ? 'Only owners can see it.' : null, '/hrms/helpdesk');
  if (!conf) await act(orgId, me(req), me(req), 'ticket_raised', b.subject);
  ok(res, { id, confidential: conf }, undefined, 201);
}));
peopleRouter.get('/tickets', read, wrap(async (req, res) => {
  const q = parse(z.object({ status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional() }), req.query); const orgId = orgIdOf(req);
  const p = new Params(); let w = `t.org_id = ${p.add(orgId)}`;
  if (!canSeeConfidential(req)) w += ` AND (t.confidential = FALSE OR t.user_id = ${p.add(me(req))})`;     // confidential: the owner only
  if (q.status) w += ` AND t.status = ${p.add(q.status)}`;
  const rows = await query(`SELECT t.*, u.full_name, a.full_name AS assigned_name FROM hr_tickets t JOIN users u ON u.id = t.user_id LEFT JOIN users a ON a.id = t.assigned_to
     WHERE ${w} ORDER BY t.status IN ('resolved','closed'), t.priority = 'high' DESC, t.updated_at DESC LIMIT 300`, p.values);
  ok(res, { rows, hidden_confidential: canSeeConfidential(req) ? 0 : Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_tickets WHERE org_id = $1 AND confidential = TRUE AND status IN ('open','in_progress') AND user_id <> $2`, [orgId, me(req)])).n) });
}));
async function ticketFor(req: Request, id: string) {
  const t = await queryOne(`SELECT t.*, u.full_name FROM hr_tickets t JOIN users u ON u.id = t.user_id WHERE t.id = $1 AND t.org_id = $2`, [id, orgIdOf(req)]); if (!t) throw notFound('Ticket');
  const isOwn = t.user_id === me(req); const isHr = req.user!.isSuperAdmin || req.user!.permissions.has('hr:read');
  if (!isOwn && (!isHr || (t.confidential && !canSeeConfidential(req)))) throw notFound('Ticket');
  return { t, isOwn, isHr: isHr && (!t.confidential || canSeeConfidential(req)) };
}
peopleRouter.get('/tickets/:id', requireAnyPerm('hr:self', 'hr:read'), wrap(async (req, res) => {
  const { t, isHr } = await ticketFor(req, parse(uuid, req.params.id));
  const msgs = await query(`SELECT m.id, m.body, m.internal, m.created_at, m.author_id, u.full_name AS author FROM hr_ticket_messages m JOIN users u ON u.id = m.author_id WHERE m.ticket_id = $1 ${isHr ? '' : 'AND m.internal = FALSE'} ORDER BY m.created_at`, [t.id]);
  ok(res, { ticket: t, messages: msgs, can_manage: isHr && req.user!.permissions.has('hr:manage') || (isHr && canSeeConfidential(req)) });
}));
peopleRouter.post('/tickets/:id/messages', requireAnyPerm('hr:self', 'hr:read'), limit('hr ticket msg', 30), wrap(async (req, res) => {
  const b = parse(z.object({ body: z.string().trim().min(1).max(4000), internal: z.boolean().default(false) }), req.body);
  const { t, isOwn, isHr } = await ticketFor(req, parse(uuid, req.params.id));
  if (b.internal && !isHr) throw forbidden('Only HR can add internal notes.');
  if (t.status === 'closed') throw conflict('This issue is closed. Raise a new one.', 'CLOSED');
  await exec(`INSERT INTO hr_ticket_messages (id, ticket_id, author_id, body, internal) VALUES ($1,$2,$3,$4,$5)`, [newId(), t.id, me(req), b.body, b.internal]);
  await exec(`UPDATE hr_tickets SET updated_at = NOW(3), status = IF($2 AND status = 'resolved', 'open', status) WHERE id = $1`, [t.id, isOwn]);
  if (!b.internal) {
    if (isOwn) await tell(t.org_id, t.assigned_to ? [t.assigned_to] : t.confidential ? [] : await hrPeople(t.org_id), `Reply on: ${t.subject}`, null, '/hrms/helpdesk');
    else await tell(t.org_id, [t.user_id], `HR replied: ${t.subject}`, b.body.slice(0, 140), '/hrms/me/helpdesk');
  }
  ok(res, { saved: true }, undefined, 201);
}));
peopleRouter.patch('/tickets/:id', requireAnyPerm('hr:manage', 'hr:read'), wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(), priority: z.enum(['low', 'normal', 'high']).optional(), assigned_to: uuid.nullish() }), req.body);
  const { t, isHr } = await ticketFor(req, parse(uuid, req.params.id));
  if (!isHr || (!req.user!.permissions.has('hr:manage') && !canSeeConfidential(req))) throw forbidden();
  if (b.assigned_to && t.confidential) {
    const okOwner = await queryOne(`SELECT 1 AS x FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND ur.org_id = $2 AND r.code = 'owner'`, [b.assigned_to, t.org_id]);
    if (!okOwner) throw badRequest('A confidential issue can only be given to an owner.');
  }
  const status = b.status ?? t.status;
  await exec(`UPDATE hr_tickets SET status = $2, priority = $3, assigned_to = $4, resolved_at = ${status === 'resolved' || status === 'closed' ? 'COALESCE(resolved_at, NOW(3))' : 'NULL'} WHERE id = $1`,
    [t.id, status, b.priority ?? t.priority, b.assigned_to === undefined ? t.assigned_to : (b.assigned_to ?? null)]);
  if (b.status && b.status !== t.status) await tell(t.org_id, [t.user_id], `Your HR issue is ${b.status.replace('_', ' ')}`, t.subject, '/hrms/me/helpdesk');
  ok(res, { saved: true });
}));
