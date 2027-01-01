import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Params, exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { toPaise } from '../fees/money.js';
import { BALANCE_TYPES, BANK_COLUMNS, DOC_TYPES, LEAVE_LABEL, WA_EVENTS, WA_EVENT_VALUES, act, addDays, employeeOf, settingsOf, tell, today, tzOf, type LeaveType } from './common.js';
import { DAY_MARKS, balances, ensureBalances, monthView, returnCompOff, useCompOff } from './logic.js';
import { hrAlert } from './alerts.js';
import { startChecklist } from './people.js';
import { docsOf, shapeEmployee, storeHrFile, uploadMeta } from './self.js';
import { importEmployees } from './empimport.js';
import { chainGate } from './chain.js';

/**
 * Phase 56: HRMS SJ for HR (hr:read to look, hr:manage to change). Employees are existing staff users; adding one attaches an HR profile,
 * it never creates a second login. Mounted at /api/hr.
 */
export const hrRouter = Router();
hrRouter.use(requireOrg);
export const read = requirePerm('hr:read');
export const manage = requirePerm('hr:manage');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour).');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const uid = (req: Request) => req.user!.id;

// ------------------------------------------------------------------ dashboard
hrRouter.get('/dashboard', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await today(orgId);
  const n = async (sql: string, p: unknown[] = []) => Number((await queryOne(sql, [orgId, ...p]))?.n ?? 0);
  const total = await n(`SELECT COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND status = 'active'`);
  const present = await n(`SELECT COUNT(DISTINCT a.user_id) AS n FROM hr_attendance a JOIN hr_employees e ON e.org_id = a.org_id AND e.user_id = a.user_id AND e.status = 'active' WHERE a.org_id = $1 AND a.work_date = $2 AND a.kind = 'office'`, [d]);
  const wfh = await n(`SELECT COUNT(DISTINCT a.user_id) AS n FROM hr_attendance a JOIN hr_employees e ON e.org_id = a.org_id AND e.user_id = a.user_id AND e.status = 'active' WHERE a.org_id = $1 AND a.work_date = $2 AND a.kind = 'wfh'
     AND NOT EXISTS (SELECT 1 FROM hr_attendance o WHERE o.org_id = a.org_id AND o.user_id = a.user_id AND o.work_date = a.work_date AND o.kind = 'office')`, [d]);
  const onLeave = await n(`SELECT COUNT(DISTINCT user_id) AS n FROM hr_leaves WHERE org_id = $1 AND status = 'approved' AND $2 BETWEEN from_date AND to_date`, [d]);
  const holiday = await queryOne(`SELECT name FROM hr_holidays WHERE org_id = $1 AND holiday_on = $2 AND kind <> 'optional'`, [orgId, d]);
  const pending = { leaves: await n(`SELECT COUNT(*) AS n FROM hr_leaves WHERE org_id = $1 AND status = 'pending'`), requests: await n(`SELECT COUNT(*) AS n FROM hr_requests WHERE org_id = $1 AND status = 'pending'`),
    documents: await n(`SELECT COUNT(*) AS n FROM hr_doc_requests WHERE org_id = $1 AND status IN ('pending','approved')`), recognitions: await n(`SELECT COUNT(*) AS n FROM hr_recognitions WHERE org_id = $1 AND status = 'pending'`),
    rewards: await n(`SELECT COUNT(*) AS n FROM hr_redemptions WHERE org_id = $1 AND status = 'pending'`) };
  const todayRows = await query(`SELECT u.full_name, e.department, e.employee_code, a.kind, MIN(a.check_in_at) AS first_in, MAX(a.check_out_at) AS last_out, SUM(a.check_out_at IS NULL) AS still_in
     FROM hr_attendance a JOIN hr_employees e ON e.org_id = a.org_id AND e.user_id = a.user_id JOIN users u ON u.id = a.user_id WHERE a.org_id = $1 AND a.work_date = $2 GROUP BY a.user_id, u.full_name, e.department, e.employee_code, a.kind ORDER BY first_in`, [orgId, d]);
  const expiring = await query(`SELECT d.id, u.full_name, d.category, DATE_FORMAT(d.expires_on, '%Y-%m-%d') AS expires_on FROM hr_documents d JOIN users u ON u.id = d.user_id
     WHERE d.org_id = $1 AND d.expires_on IS NOT NULL AND d.expires_on <= $2 ORDER BY d.expires_on LIMIT 20`, [orgId, addDays(d, 30)]);
  const birthdaysJoin = await query(`SELECT u.full_name, DATE_FORMAT(e.join_date, '%Y-%m-%d') AS join_date, TIMESTAMPDIFF(YEAR, e.join_date, $2) AS years FROM hr_employees e JOIN users u ON u.id = e.user_id
     WHERE e.org_id = $1 AND e.status = 'active' AND e.join_date IS NOT NULL AND e.join_date < $2 AND DATE_FORMAT(e.join_date, '%m') = DATE_FORMAT($2, '%m') ORDER BY DAY(e.join_date)`, [orgId, d]);
  const recent = await query(`SELECT a.action, a.detail, a.created_at, u.full_name AS employee, x.full_name AS actor FROM hr_activity a JOIN users u ON u.id = a.user_id LEFT JOIN users x ON x.id = a.actor_id WHERE a.org_id = $1 ORDER BY a.id DESC LIMIT 15`, [orgId]);
  ok(res, { today: d, holiday: holiday?.name ?? null, total, present, wfh, on_leave: onLeave, absent: holiday ? 0 : Math.max(total - present - wfh - onLeave, 0),
    attendance_rate: total ? Math.round(((present + wfh) / total) * 100) : 0, pending, pending_total: Object.values(pending).reduce((a, b) => a + b, 0),
    today_rows: todayRows, expiring_documents: expiring, work_anniversaries: birthdaysJoin, recent_activity: recent });
}));

// ------------------------------------------------------------------ employees
const LIST_SQL = `SELECT e.*, u.full_name, u.email, u.status AS login_status, m.full_name AS manager_name FROM hr_employees e JOIN users u ON u.id = e.user_id LEFT JOIN users m ON m.id = e.reporting_manager_id`;
hrRouter.get('/employees', read, wrap(async (req, res) => {
  const q = parse(z.object({ q: z.string().max(80).optional(), department: z.string().max(80).optional(), status: z.enum(['active', 'inactive', 'exited', 'all']).default('active') }), req.query);
  const p = new Params(); let w = `e.org_id = ${p.add(orgIdOf(req))}`;
  if (q.status !== 'all') w += ` AND e.status = ${p.add(q.status)}`;
  if (q.department) w += ` AND e.department = ${p.add(q.department)}`;
  if (q.q) { const like = `%${q.q}%`; w += ` AND (u.full_name LIKE ${p.add(like)} OR u.email LIKE ${p.add(like)} OR e.employee_code LIKE ${p.add(like)})`; }
  ok(res, (await query(`${LIST_SQL} WHERE ${w} ORDER BY u.full_name`, p.values)).map((e: any) => shapeEmployee(e)));
}));
/** Staff logins of this organization that do not have an HR profile yet (to add as employees). */
hrRouter.get('/staff-without-profile', manage, wrap(async (req, res) => {
  ok(res, await query(`SELECT DISTINCT u.id, u.full_name, u.email, u.mobile, GROUP_CONCAT(DISTINCT r.name ORDER BY r.name SEPARATOR ', ') AS roles FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
    WHERE u.org_id = $1 AND u.deleted_at IS NULL AND r.code NOT IN ('learner','parent') AND NOT EXISTS (SELECT 1 FROM hr_employees e WHERE e.org_id = u.org_id AND e.user_id = u.id)
    GROUP BY u.id, u.full_name, u.email, u.mobile ORDER BY u.full_name`, [orgIdOf(req)]));
}));
/**
 * Existing staff logins become employees in one go (staff added before HRMS existed). Each goes through addEmployee, so the
 * employee ID, leave balances, probation, welcome note and audit entry are the same as adding one person. Nobody is added twice.
 */
hrRouter.post('/employees/from-staff', manage, limit('hr employee import', 20), wrap(async (req, res) => {
  const b = parse(z.object({
    user_ids: z.array(uuid).min(1, 'Pick at least one person.').max(500),
    join_date: z.union([z.literal('login_created'), date]).nullish(),     // the day their login was made, a date for everyone, or left empty
    start_onboarding: z.boolean().default(false),                          // they already work here: no joining checklist unless asked
  }), req.body);
  const orgId = orgIdOf(req); const added: { user_id: string; full_name: string; employee_code: string }[] = []; const skipped: { user_id: string; full_name: string | null; reason: string }[] = [];
  for (const userId of [...new Set(b.user_ids)]) {
    const u = await queryOne(`SELECT id, full_name, created_at FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [userId, orgId]);
    if (!u) { skipped.push({ user_id: userId, full_name: null, reason: 'Not a staff login of this organization' }); continue; }
    const join = b.join_date === 'login_created' ? new Intl.DateTimeFormat('en-CA', { timeZone: await tzOf(orgId), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(u.created_at)) : (b.join_date ?? null);
    try {
      const r = await addEmployee(req, parse(newEmpBody, { user_id: u.id, join_date: join, start_onboarding: b.start_onboarding }));
      added.push({ user_id: u.id, full_name: u.full_name, employee_code: r.employee_code });
    } catch (e: any) { skipped.push({ user_id: u.id, full_name: u.full_name, reason: e?.message ?? 'Could not add' }); }
  }
  ok(res, { added, skipped }, undefined, added.length ? 201 : 200);
}));
const money = z.coerce.number().min(0).max(100_000_000);
export const empBody = z.object({
  employee_code: z.string().trim().max(30).nullish(), department: z.string().trim().max(80).nullish(), designation: z.string().trim().max(80).nullish(), join_date: date.nullish(),
  reporting_manager_id: uuid.nullish(), phone: z.string().trim().max(20).nullish(), address: z.string().trim().max(400).nullish(), emergency_contact: z.string().trim().max(200).nullish(),
  basic: money.default(0), hra: money.default(0), allowances: money.default(0), pf_applicable: z.boolean().default(true),
  shift_name: z.string().trim().min(1).max(40).default('General'), shift_start: time.default('09:00'), shift_end: time.default('18:00'), grace_minutes: z.coerce.number().int().min(0).max(180).default(15),
  week_offs: z.array(z.coerce.number().int().min(0).max(6)).max(6).default([0, 6]),
});
export async function nextCode(orgId: string) {
  const year = (await today(orgId)).slice(0, 4);
  const r = await queryOne(`SELECT COUNT(*) AS n FROM hr_employees WHERE org_id = $1`, [orgId]);
  for (let i = Number(r.n) + 1; ; i++) { const code = `EMP-${year}-${String(i).padStart(3, '0')}`; if (!(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND employee_code = $2`, [orgId, code]))) return code; }
}
export const newEmpBody = empBody.extend({ user_id: uuid, start_onboarding: z.boolean().optional() });
hrRouter.post('/employees', manage, wrap(async (req, res) => {
  ok(res, await addEmployee(req, parse(newEmpBody, req.body)), undefined, 201);
}));
/** One employee joins HRMS: the same checks, welcome note, leave balances and onboarding for the form and the bulk import. */
export async function addEmployee(req: Request, b: z.infer<typeof newEmpBody>) {
  const orgId = orgIdOf(req);
  const u = await queryOne(`SELECT id, full_name, mobile FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.user_id, orgId]);
  if (!u) throw notFound('Staff login (add the person in Settings → Staff & Roles first)');
  if (await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, b.user_id])) throw conflict('This person is already an employee in HRMS SJ.', 'EXISTS');
  if (b.shift_end <= b.shift_start) throw badRequest('The shift must end after it starts.');
  const code = b.employee_code || await nextCode(orgId);
  if (await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND employee_code = $2`, [orgId, code])) throw conflict('That employee ID is already used.', 'CODE_TAKEN');
  const id = newId();
  await exec(`INSERT INTO hr_employees (id, org_id, user_id, employee_code, department, designation, join_date, reporting_manager_id, phone, address, emergency_contact, basic_paise, hra_paise, allowances_paise, pf_applicable, shift_name, shift_start, shift_end, grace_minutes, week_offs)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [id, orgId, b.user_id, code, b.department || null, b.designation || null, b.join_date ?? null, b.reporting_manager_id ?? null, b.phone || u.mobile || null, b.address || null, b.emergency_contact || null,
      toPaise(b.basic), toPaise(b.hra), toPaise(b.allowances), b.pf_applicable, b.shift_name, b.shift_start, b.shift_end, b.grace_minutes, [...new Set(b.week_offs)].sort().join(',')]);
  await ensureBalances(orgId, b.user_id, Number((await today(orgId)).slice(0, 4)), await settingsOf(orgId));
  await (await import('./lifecycle.js')).setProbation(orgId, b.user_id);     // phase 60: probation end from the company default
  await act(orgId, b.user_id, uid(req), 'employee_added', `Added to HRMS SJ as ${code}${b.designation ? `, ${b.designation}` : ''}`);
  await audit({ orgId, actor: req.user, action: 'hr.employee_added', entityType: 'hr_employee', entityId: id, next: { user_id: b.user_id, code }, req });
  await tell(orgId, [b.user_id], 'Welcome to HRMS SJ', `Your employee ID is ${code}. Check in, apply for leave and see payslips under HRMS SJ.`, '/hrms/me');
  const steps = b.start_onboarding === false ? 0 : await startChecklist(orgId, b.user_id, 'onboarding', b.join_date ?? await today(orgId), uid(req)).catch(() => 0);
  return { id, employee_code: code, onboarding_steps: steps };
}
hrRouter.post('/employees/import', manage, limit('hr employee import', 20), wrap(async (req, res) => ok(res, await importEmployees(req))));
hrRouter.get('/employees/:userId', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await queryOne(`${LIST_SQL} WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, parse(uuid, req.params.userId)]); if (!e) throw notFound('Employee');
  const d = await today(orgId); const s = await settingsOf(orgId);
  ok(res, { employee: { ...shapeEmployee(e), login_status: e.login_status },
    month: (await monthView(orgId, e, d.slice(0, 7), await tzOf(orgId), d)).totals,
    balances: await balances(orgId, e.user_id, Number(d.slice(0, 4)), s),
    leaves: await query(`SELECT id, leave_type, DATE_FORMAT(from_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(to_date, '%Y-%m-%d') AS to_date, days, status, reason FROM hr_leaves WHERE org_id = $1 AND user_id = $2 ORDER BY from_date DESC LIMIT 20`, [orgId, e.user_id]),
    documents: await docsOf(orgId, e.user_id),
    tasks: await query(`SELECT id, title, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date, priority, status FROM hr_tasks WHERE org_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 20`, [orgId, e.user_id]),
    payroll: await query(`SELECT id, pay_month, net_paise / 100 AS net, status, paid_at FROM hr_payroll WHERE org_id = $1 AND user_id = $2 ORDER BY pay_month DESC LIMIT 12`, [orgId, e.user_id]),
    activity: await query(`SELECT a.action, a.detail, a.created_at, x.full_name AS actor FROM hr_activity a LEFT JOIN users x ON x.id = a.actor_id WHERE a.org_id = $1 AND a.user_id = $2 ORDER BY a.id DESC LIMIT 100`, [orgId, e.user_id]) });
}));
hrRouter.put('/employees/:userId', manage, wrap(async (req, res) => {
  const b = parse(empBody.extend({ status: z.enum(['active', 'inactive']).optional() }), req.body); const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId));
  if (b.shift_end <= b.shift_start) throw badRequest('The shift must end after it starts.');
  const code = b.employee_code || e.employee_code;
  if (code !== e.employee_code && await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND employee_code = $2`, [orgId, code])) throw conflict('That employee ID is already used.', 'CODE_TAKEN');
  if (b.reporting_manager_id === e.user_id) throw badRequest('An employee cannot report to themselves.');
  await exec(`UPDATE hr_employees SET employee_code = $3, department = $4, designation = $5, join_date = $6, reporting_manager_id = $7, phone = $8, address = $9, emergency_contact = $10, basic_paise = $11, hra_paise = $12, allowances_paise = $13,
      pf_applicable = $14, shift_name = $15, shift_start = $16, shift_end = $17, grace_minutes = $18, week_offs = $19, status = COALESCE($20, status) WHERE org_id = $1 AND user_id = $2`,
    [orgId, e.user_id, code, b.department || null, b.designation || null, b.join_date ?? null, b.reporting_manager_id ?? null, b.phone || null, b.address || null, b.emergency_contact || null,
      toPaise(b.basic), toPaise(b.hra), toPaise(b.allowances), b.pf_applicable, b.shift_name, b.shift_start, b.shift_end, b.grace_minutes, [...new Set(b.week_offs)].sort().join(','), e.status === 'exited' ? null : (b.status ?? null)]);
  const changed: string[] = [];
  if (Number(e.basic_paise) !== toPaise(b.basic) || Number(e.hra_paise) !== toPaise(b.hra) || Number(e.allowances_paise) !== toPaise(b.allowances)) changed.push('salary');
  if (String(e.shift_start).slice(0, 5) !== b.shift_start || String(e.shift_end).slice(0, 5) !== b.shift_end || e.week_offs !== [...new Set(b.week_offs)].sort().join(',')) changed.push('shift');
  if ((e.department ?? '') !== (b.department ?? '') || (e.designation ?? '') !== (b.designation ?? '')) changed.push('role');
  await act(orgId, e.user_id, uid(req), 'employee_updated', changed.length ? `Changed: ${changed.join(', ')}` : 'Profile updated');
  await audit({ orgId, actor: req.user, action: 'hr.employee_updated', entityType: 'hr_employee', entityId: e.id, previous: { basic: Number(e.basic_paise) / 100, department: e.department }, next: { basic: b.basic, department: b.department }, req });
  ok(res, { saved: true });
}));
/** The employee leaves the organization. Their login is not touched here (switch it off in Staff & Roles if needed). */
hrRouter.post('/employees/:userId/exit', manage, wrap(async (req, res) => {
  const b = parse(z.object({ exit_date: date, note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId));
  await exec(`UPDATE hr_employees SET status = 'exited', exit_date = $3 WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id, b.exit_date]);
  await act(orgId, e.user_id, uid(req), 'employee_exited', `Last working day ${b.exit_date}${b.note ? `: ${b.note}` : ''}`);
  await startChecklist(orgId, e.user_id, 'exit', b.exit_date, uid(req)).catch(() => 0);
  {   // phase 60: the company assets still with them, as one exit checklist item
    const { assetsHeld } = await import('./lifecycle.js'); const held = await assetsHeld(orgId, e.user_id);
    if (held.length) await exec(`INSERT INTO hr_checklist_items (id, org_id, user_id, kind, title, owner, position, due_on) VALUES ($1,$2,$3,'exit',$4,'hr',999,$5)`,
      [newId(), orgId, e.user_id, `Collect company assets: ${held.map((x: any) => `${x.tag} ${x.name}`).join(', ')}`.slice(0, 200), b.exit_date]).catch(() => 0);
  }
  await audit({ orgId, actor: req.user, action: 'hr.employee_exited', entityType: 'hr_employee', entityId: e.id, next: b, req });
  ok(res, { saved: true });
}));
hrRouter.post('/employees/:userId/rejoin', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId));
  await exec(`UPDATE hr_employees SET status = 'active', exit_date = NULL WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id]);
  await act(orgId, e.user_id, uid(req), 'employee_rejoined', null); ok(res, { saved: true });
}));
hrRouter.put('/employees/:userId/leave-balance', manage, wrap(async (req, res) => {
  const b = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100), leave_type: z.enum(BALANCE_TYPES), allotted: z.coerce.number().min(0).max(366) }), req.body);
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId));
  await ensureBalances(orgId, e.user_id, b.year, await settingsOf(orgId));
  await exec(`UPDATE hr_leave_balances SET allotted = $5 WHERE org_id = $1 AND user_id = $2 AND year = $3 AND leave_type = $4`, [orgId, e.user_id, b.year, b.leave_type, b.allotted]);
  await act(orgId, e.user_id, uid(req), 'leave_balance_set', `${LEAVE_LABEL[b.leave_type as LeaveType]} ${b.year}: ${b.allotted} days`);
  ok(res, { saved: true });
}));
hrRouter.post('/employees/:userId/documents', manage, limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  const q = parse(uploadMeta, req.query); const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId));
  const f = await storeHrFile(req, e.user_id); const id = newId();
  await exec(`INSERT INTO hr_documents (id, org_id, user_id, category, file_id, uploaded_by, expires_on, is_compliance) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, orgId, e.user_id, q.category, f.id, uid(req), q.expires_on ?? null, q.compliance === '1' || !!q.expires_on]);
  await act(orgId, e.user_id, uid(req), 'document_added_by_hr', `${q.category}: ${f.name}`);
  ok(res, { id }, undefined, 201);
}));
hrRouter.delete('/documents/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await queryOne(`SELECT id, user_id, file_id, category FROM hr_documents WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!d) throw notFound('Document');
  await exec(`DELETE FROM hr_documents WHERE id = $1`, [d.id]); await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1`, [d.file_id]);
  await act(orgId, d.user_id, uid(req), 'document_removed_by_hr', d.category); ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ attendance
hrRouter.get('/attendance/daily', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ date: date.optional(), department: z.string().max(80).optional() }), req.query); const d = q.date ?? await today(orgId); const tz = await tzOf(orgId);
  const p = new Params(); let w = `e.org_id = ${p.add(orgId)} AND e.status = 'active'`; if (q.department) w += ` AND e.department = ${p.add(q.department)}`;
  const emps = await query(`SELECT e.*, u.full_name, u.email FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE ${w} ORDER BY e.department, u.full_name`, p.values);
  const rows: any[] = [];
  for (const e of emps) { const mv = await monthView(orgId, e, d.slice(0, 7), tz, d); const day = mv.days.find((x) => x.date === d)!; rows.push({ user_id: e.user_id, full_name: e.full_name, employee_code: e.employee_code, department: e.department, ...day }); }
  // where they checked in (work locations, attendance machine) and any location warning
  const where = await query(`SELECT a.user_id, a.source, a.note, a.distance_m, l.name AS location_name FROM hr_attendance a LEFT JOIN hr_locations l ON l.id = a.location_id WHERE a.org_id = $1 AND a.work_date = $2 AND a.kind = 'office' ORDER BY a.check_in_at`, [orgId, d]);
  for (const r of rows) { const w0 = where.find((x: any) => x.user_id === r.user_id); r.place = w0 ? { location: w0.location_name, source: w0.source, warning: w0.source === 'self' && w0.note && /^(Outside|Location not shared)/.test(w0.note) ? w0.note : null } : null; }
  const c = (s: string) => rows.filter((r) => r.status === s).length;
  ok(res, { date: d, summary: { total: rows.length, present: c('present'), wfh: c('wfh'), leave: c('leave') + c('half_leave'), absent: c('absent'), late: rows.filter((r) => r.late).length }, rows });
}));
/** The monthly attendance calendar: every active employee × every day of the month, with HR's marks. */
hrRouter.get('/attendance/grid', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ month: monthQ.optional(), department: z.string().max(80).optional() }), req.query);
  const d = await today(orgId); const month = q.month ?? d.slice(0, 7); const tz = await tzOf(orgId);
  const p = new Params(); let w = `e.org_id = ${p.add(orgId)} AND (e.status = 'active' OR (e.status = 'exited' AND e.exit_date >= ${p.add(`${month}-01`)}))`;
  if (q.department) w += ` AND e.department = ${p.add(q.department)}`;
  const emps = await query(`SELECT e.*, u.full_name, u.email FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE ${w} ORDER BY e.department, u.full_name`, p.values);
  const paid = new Set((await query(`SELECT user_id FROM hr_payroll WHERE org_id = $1 AND pay_month = $2 AND status = 'paid'`, [orgId, month])).map((r: any) => r.user_id));
  const rows = [];
  for (const e of emps) {
    const mv = await monthView(orgId, e, month, tz, d);
    rows.push({ user_id: e.user_id, full_name: e.full_name, employee_code: e.employee_code, department: e.department, designation: e.designation, locked: paid.has(e.user_id),
      days: mv.days.map((x) => ({ date: x.date, status: x.status, mark: x.mark, mark_note: x.mark_note, late: x.late, first_in: x.first_in, last_out: x.last_out, minutes: x.minutes, leave_type: x.leave_type, holiday: x.holiday })),
      totals: mv.totals });
  }
  ok(res, { month, today: d, marks: DAY_MARKS, rows });
}));
const MARK_LABEL: Record<string, string> = { present: 'Present', absent: 'Absent', half_day: 'Half day', early_leave: 'Left early', permission: 'Permission', on_duty: 'On duty', wfh: 'Work from home',
  paid_holiday: 'Paid holiday', week_off: 'Week off', paid_leave: 'Paid leave', unpaid_leave: 'Unpaid leave' };
/** HR sets (or clears, with mark: null) the status of one or many days for one or many employees. Months already paid are locked. */
hrRouter.put('/attendance/marks', manage, limit('hr day marks', 120), wrap(async (req, res) => {
  const b = parse(z.object({ user_ids: z.array(uuid).min(1).max(300), dates: z.array(date).min(1).max(31), mark: z.enum(DAY_MARKS).nullable(), note: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req); const users = [...new Set(b.user_ids)]; const dates = [...new Set(b.dates)].sort();
  const months = [...new Set(dates.map((x) => x.slice(0, 7)))];
  const emps: any[] = []; for (const u of users) emps.push(await employeeOf(orgId, u));
  const pp = new Params();
  const paid = await query(`SELECT p.user_id, u.full_name, p.pay_month FROM hr_payroll p JOIN users u ON u.id = p.user_id WHERE p.org_id = ${pp.add(orgId)} AND p.status = 'paid' AND p.user_id IN ${pp.in(users)} AND p.pay_month IN ${pp.in(months)}`, pp.values);
  if (paid.length) throw conflict(`Salary for ${paid.map((x: any) => `${x.full_name} (${x.pay_month})`).slice(0, 5).join(', ')} is already paid, so those days are locked.`, 'PAYROLL_PAID');
  // days before someone joined are skipped (a whole day column can include people who joined later); all skipped = refused
  const joinOf = (e: any) => (e.join_date ? String(e.join_date instanceof Date ? e.join_date.toISOString() : e.join_date).slice(0, 10) : null);
  const cells = emps.flatMap((e) => dates.filter((dt) => { const jd = joinOf(e); return !jd || dt >= jd; }).map((dt) => ({ e, dt })));
  if (!cells.length) throw badRequest(emps.length === 1 ? `${emps[0].full_name} joined on ${joinOf(emps[0])}: days before that cannot be marked.` : 'All those days are before the people joined.');
  const skipped = emps.length * dates.length - cells.length;
  let changed = 0;
  const label = b.mark ? MARK_LABEL[b.mark]! : 'automatic (from check-ins and leave)';
  const span = dates.length === 1 ? dates[0]! : `${dates.length} days (${dates[0]} to ${dates[dates.length - 1]})`;
  await tx(async (db) => {
    for (const { e, dt } of cells) {
      const r: any = b.mark
        ? await exec(`INSERT INTO hr_day_marks (org_id, user_id, work_date, mark, note, marked_by) VALUES ($1,$2,$3,$4,$5,$6) ON DUPLICATE KEY UPDATE mark = VALUES(mark), note = VALUES(note), marked_by = VALUES(marked_by)`,
            [orgId, e.user_id, dt, b.mark, b.note || null, uid(req)], db)
        : await exec(`DELETE FROM hr_day_marks WHERE org_id = $1 AND user_id = $2 AND work_date = $3`, [orgId, e.user_id, dt], db);
      if (Number(r?.affectedRows ?? 0) > 0) changed += 1;
    }
    for (const e of emps) await act(orgId, e.user_id, uid(req), 'attendance_marked', `${span}: ${label}${b.note ? `. ${b.note}` : ''}`, db);
    await audit({ orgId, actor: req.user, action: b.mark ? 'hr.attendance_marked' : 'hr.attendance_mark_cleared', entityType: 'hr_day_marks', entityId: null, next: { users, dates, mark: b.mark, note: b.note ?? null }, req }, db);
  });
  await tell(orgId, users, 'Attendance updated by HR', `${span} is now marked ${b.mark ? label : 'automatic'}.${b.note ? ` Note: ${b.note}` : ''}`, '/hrms/me/attendance');
  const mp = new Params();
  const drafts = await queryOne(`SELECT COUNT(*) AS n FROM hr_payroll WHERE org_id = ${mp.add(orgId)} AND status <> 'paid' AND pay_month IN ${mp.in(months)}`, mp.values);
  ok(res, { cells: cells.length, changed, skipped_before_joining: skipped, payroll_needs_rerun: Number(drafts?.n ?? 0) > 0 });
}));
hrRouter.get('/attendance/employee/:userId', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId)); const d = await today(orgId);
  const m = parse(z.object({ month: monthQ.optional() }), req.query).month ?? d.slice(0, 7);
  ok(res, { employee: { user_id: e.user_id, full_name: e.full_name, employee_code: e.employee_code }, month: m, ...(await monthView(orgId, e, m, await tzOf(orgId), d)) });
}));
/** HR records a day for someone (e.g. forgot to check in, or a field day). */
hrRouter.post('/attendance', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, work_date: date, kind: z.enum(['office', 'wfh']).default('office'), check_in: time, check_out: time, note: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, b.user_id); if (b.check_out <= b.check_in) throw badRequest('Check-out must be after check-in.');
  if (b.work_date > await today(orgId)) throw badRequest('You can record only today or earlier days.');
  const { zonedToUtc } = await import('../attendance/time.js'); const tz = await tzOf(orgId);
  const inAt = zonedToUtc(b.work_date, b.check_in, tz); const outAt = zonedToUtc(b.work_date, b.check_out, tz);
  await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at, check_out_at, minutes, source, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'hr',$9)`,
    [newId(), orgId, e.user_id, b.work_date, b.kind, inAt, outAt, Math.round((outAt.getTime() - inAt.getTime()) / 60000), b.note || null]);
  await act(orgId, e.user_id, uid(req), 'attendance_added_by_hr', `${b.work_date} ${b.check_in}–${b.check_out}${b.note ? `: ${b.note}` : ''}`);
  ok(res, { saved: true }, undefined, 201);
}));
hrRouter.delete('/attendance/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const a = await queryOne(`SELECT id, user_id, DATE_FORMAT(work_date, '%Y-%m-%d') AS d FROM hr_attendance WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!a) throw notFound('Attendance entry');
  await exec(`DELETE FROM hr_attendance WHERE id = $1`, [a.id]); await act(orgId, a.user_id, uid(req), 'attendance_removed_by_hr', a.d); ok(res, { deleted: true });
}));
hrRouter.get('/attendance/sessions/:userId', read, wrap(async (req, res) => {
  const q = parse(z.object({ date }), req.query); const orgId = orgIdOf(req);
  ok(res, await query(`SELECT id, kind, check_in_at, check_out_at, minutes, source, note FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND work_date = $3 ORDER BY check_in_at`, [orgId, parse(uuid, req.params.userId), q.date]));
}));

// ------------------------------------------------------------------ approvals: leave, WFH, corrections, documents
hrRouter.get('/approvals', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const st = parse(z.object({ status: z.enum(['pending', 'done']).default('pending') }), req.query).status;
  const open = st === 'pending';
  ok(res, {
    leaves: await query(`SELECT l.id, l.user_id, u.full_name, e.employee_code, e.department, l.leave_type, DATE_FORMAT(l.from_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(l.to_date, '%Y-%m-%d') AS to_date, l.half_day, l.days, l.reason, l.status, l.decision_note, l.created_at, x.full_name AS decided_by_name
      FROM hr_leaves l JOIN users u ON u.id = l.user_id LEFT JOIN hr_employees e ON e.org_id = l.org_id AND e.user_id = l.user_id LEFT JOIN users x ON x.id = l.decided_by
      WHERE l.org_id = $1 AND ${open ? `l.status = 'pending'` : `l.status <> 'pending'`} ORDER BY ${open ? 'l.from_date' : 'l.decided_at DESC'} LIMIT 200`, [orgId]),
    requests: await query(`SELECT r.id, r.user_id, u.full_name, e.employee_code, r.kind, DATE_FORMAT(r.work_date, '%Y-%m-%d') AS work_date, TIME_FORMAT(r.check_in, '%H:%i') AS check_in, TIME_FORMAT(r.check_out, '%H:%i') AS check_out, r.minutes, r.days, r.reason, r.status, r.decision_note, r.created_at, x.full_name AS decided_by_name
      FROM hr_requests r JOIN users u ON u.id = r.user_id LEFT JOIN hr_employees e ON e.org_id = r.org_id AND e.user_id = r.user_id LEFT JOIN users x ON x.id = r.decided_by
      WHERE r.org_id = $1 AND ${open ? `r.status = 'pending'` : `r.status <> 'pending'`} ORDER BY ${open ? 'r.work_date' : 'r.decided_at DESC'} LIMIT 200`, [orgId]),
    documents: await query(`SELECT r.id, r.user_id, u.full_name, e.employee_code, r.doc_type, r.reason, r.status, r.decision_note, r.created_at, r.file_id, f.original_name AS file_name, x.full_name AS decided_by_name
      FROM hr_doc_requests r JOIN users u ON u.id = r.user_id LEFT JOIN hr_employees e ON e.org_id = r.org_id AND e.user_id = r.user_id LEFT JOIN files f ON f.id = r.file_id LEFT JOIN users x ON x.id = r.decided_by
      WHERE r.org_id = $1 AND ${open ? `r.status IN ('pending','approved')` : `r.status IN ('issued','rejected')`} ORDER BY r.created_at ${open ? '' : 'DESC'} LIMIT 200`, [orgId]),
  });
}));
const REQ_LABEL: Record<string, string> = { wfh: 'WFH', regularization: 'Attendance correction', comp_off: 'Comp-off', overtime: 'Overtime' };
const decision = z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).nullish() });
/** Phase 59: HR decides; a reporting manager may decide their own direct reports' leave and requests when HR switched that on. Nobody decides their own. */
const decider = requireAnyPerm('hr:manage', 'hr:self');
async function mayDecide(req: Request, orgId: string, userId: string, db?: Db) {
  if (userId === uid(req) && !req.user!.permissions.has('hr:manage')) throw forbidden('You cannot decide your own request.');
  if (req.user!.permissions.has('hr:manage')) return;
  const s = await settingsOf(orgId, db);
  const e = await queryOne(`SELECT reporting_manager_id FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId], db);
  if (!s.manager_approvals || e?.reporting_manager_id !== uid(req)) throw forbidden('Only HR, or this person\'s reporting manager when HR allows it, can decide this.');
}
/** Phase 59: how many of the same department are away on each day of a leave (approved leave), to warn before approving. */
export async function leaveImpact(orgId: string, leave: { user_id: string; from_date: any; to_date: any; id?: string }, db?: Db) {
  const fd = (v: any) => String(v instanceof Date ? v.toISOString() : v).slice(0, 10);
  const from = fd(leave.from_date); const to = fd(leave.to_date); const s = await settingsOf(orgId, db);
  const e = await queryOne(`SELECT department FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, leave.user_id], db);
  const team = Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND status = 'active' AND department <=> $2`, [orgId, e?.department ?? null], db)).n);
  const away = await query(`SELECT l.user_id, u.full_name, DATE_FORMAT(l.from_date, '%Y-%m-%d') AS f, DATE_FORMAT(l.to_date, '%Y-%m-%d') AS t FROM hr_leaves l JOIN users u ON u.id = l.user_id
     JOIN hr_employees x ON x.org_id = l.org_id AND x.user_id = l.user_id WHERE l.org_id = $1 AND l.status = 'approved' AND l.user_id <> $2 AND x.department <=> $3 AND l.from_date <= $5 AND l.to_date >= $4`,
    [orgId, leave.user_id, e?.department ?? null, from, to], db);
  const days: { date: string; away: number; names: string[] }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) { const on = away.filter((a: any) => d >= a.f && d <= a.t); days.push({ date: d, away: on.length + 1, names: on.map((a: any) => a.full_name) }); }
  const worst = days.reduce((m, d) => Math.max(m, d.away), 0);
  const pct = team ? Math.round(worst / team * 100) : 0;
  return { department: e?.department ?? null, team_size: team, days, worst_away: worst, worst_pct: pct, warn_pct: s.leave_away_warn_pct,
    warning: team > 1 && pct >= s.leave_away_warn_pct ? `${worst} of ${team} in ${e?.department ?? 'this team'} would be away on the busiest day (${pct}%).` : null };
}
hrRouter.get('/leaves/:id/impact', decider, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const l = await queryOne(`SELECT id, user_id, from_date, to_date FROM hr_leaves WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!l) throw notFound('Leave'); await mayDecide(req, orgId, l.user_id); ok(res, await leaveImpact(orgId, l));
}));
hrRouter.post('/leaves/:id/decide', decider, wrap(async (req, res) => {
  const b = parse(decision, req.body); ok(res, await decideLeave(req, orgIdOf(req), parse(uuid, req.params.id), b));
}));
/** Phase 61: shared by HR's page and the approvals inbox. A multi-step rule, when one applies, decides who may act and when it is final. */
export async function decideLeave(req: Request, orgId: string, id: string, b: { decision: 'approved' | 'rejected'; note?: string | null }) {
  const pre = await queryOne(`SELECT l.id, l.user_id, l.days, l.status, l.leave_type, u.full_name FROM hr_leaves l JOIN users u ON u.id = l.user_id WHERE l.id = $1 AND l.org_id = $2`, [id, orgId]);
  if (!pre) throw notFound('Leave'); if (pre.status !== 'pending') throw conflict('This leave was already decided.', 'DECIDED');
  const g = await chainGate(req, orgId, 'leave', id, pre.user_id, { days: Number(pre.days) }, b.decision, b.note, `${LEAVE_LABEL[pre.leave_type as LeaveType]} of ${pre.full_name} (${Number(pre.days)} day(s))`);
  if (!g.final) return { saved: true, waiting_for: g.waiting_for, step_no: g.step_no, of: g.of, warning: null };
  let leave: any;
  await tx(async (db) => {
    leave = await queryOne(`SELECT * FROM hr_leaves WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db);
    if (!leave) throw notFound('Leave'); if (!g.chain) await mayDecide(req, orgId, leave.user_id, db); if (leave.status !== 'pending') throw conflict('This leave was already decided.', 'DECIDED');
    const year = Number(String(leave.from_date instanceof Date ? leave.from_date.toISOString() : leave.from_date).slice(0, 4));
    if (b.decision === 'approved' && leave.leave_type === 'comp_off') await useCompOff(orgId, leave.user_id, leave.id, Number(leave.days), db);
    else if (b.decision === 'approved' && leave.leave_type !== 'unpaid') {
      const s = await settingsOf(orgId, db); await ensureBalances(orgId, leave.user_id, year, s, db);
      const bal = await queryOne(`SELECT allotted, used FROM hr_leave_balances WHERE org_id = $1 AND user_id = $2 AND year = $3 AND leave_type = $4 FOR UPDATE`, [orgId, leave.user_id, year, leave.leave_type], db);
      if (Number(bal.allotted) - Number(bal.used) < Number(leave.days)) throw conflict(`Only ${Number(bal.allotted) - Number(bal.used)} day(s) of ${LEAVE_LABEL[leave.leave_type as LeaveType].toLowerCase()} left. Reject it, or raise the balance first.`, 'NO_BALANCE');
      await exec(`UPDATE hr_leave_balances SET used = used + $5 WHERE org_id = $1 AND user_id = $2 AND year = $3 AND leave_type = $4`, [orgId, leave.user_id, year, leave.leave_type, leave.days], db);
    }
    await exec(`UPDATE hr_leaves SET status = $2, decided_by = $3, decided_at = NOW(3), decision_note = $4 WHERE id = $1`, [leave.id, b.decision, uid(req), b.note || null], db);
    await act(orgId, leave.user_id, uid(req), `leave_${b.decision}`, `${LEAVE_LABEL[leave.leave_type as LeaveType]} (${Number(leave.days)} day(s))${b.note ? `: ${b.note}` : ''}`, db);
  });
  await tell(orgId, [leave.user_id], `Your leave was ${b.decision}`, `${LEAVE_LABEL[leave.leave_type as LeaveType]}, ${Number(leave.days)} day(s)${b.note ? `. ${b.note}` : ''}`, '/hrms/me/leave');
  const fd = (v: any) => String(v instanceof Date ? v.toISOString() : v).slice(0, 10);
  void hrAlert(orgId, leave.user_id, 'leave_decided', [(await queryOne(`SELECT full_name FROM users WHERE id = $1`, [leave.user_id]))?.full_name ?? '',
    `${LEAVE_LABEL[leave.leave_type as LeaveType]} ${fd(leave.from_date)}${fd(leave.to_date) !== fd(leave.from_date) ? ` to ${fd(leave.to_date)}` : ''}`, b.decision]);
  const impact = b.decision === 'approved' ? await leaveImpact(orgId, leave) : null;
  // Phase 61: classes and workshops of a trainer on leave are offered to free trainers with the right skills
  let subs: { needs: number; offered: number } | null = null;
  if (b.decision === 'approved') subs = await (await import('./timex.js')).planSubstitutes(orgId, leave).catch(() => null);
  return { saved: true, warning: impact?.warning ?? null, substitutes: subs };
}
/** HR cancels an approved leave (e.g. the employee came in after all); the days go back. */
hrRouter.post('/leaves/:id/revoke', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); let leave: any;
  await tx(async (db) => {
    leave = await queryOne(`SELECT * FROM hr_leaves WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db);
    if (!leave || leave.status !== 'approved') throw notFound('Approved leave');
    const year = Number(String(leave.from_date instanceof Date ? leave.from_date.toISOString() : leave.from_date).slice(0, 4));
    if (leave.leave_type === 'comp_off') await returnCompOff(leave.id, db);
    else if (leave.leave_type !== 'unpaid') await exec(`UPDATE hr_leave_balances SET used = GREATEST(used - $5, 0) WHERE org_id = $1 AND user_id = $2 AND year = $3 AND leave_type = $4`, [orgId, leave.user_id, year, leave.leave_type, leave.days], db);
    await exec(`UPDATE hr_leaves SET status = 'cancelled', decision_note = CONCAT(COALESCE(decision_note, ''), ' (cancelled by HR)') WHERE id = $1`, [leave.id], db);
    await act(orgId, leave.user_id, uid(req), 'leave_cancelled_by_hr', LEAVE_LABEL[leave.leave_type as LeaveType], db);
  });
  await tell(orgId, [leave.user_id], 'HR cancelled one of your leaves', LEAVE_LABEL[leave.leave_type as LeaveType], '/hrms/me/leave');
  await (await import('./timex.js')).cancelSubstitutes(orgId, leave.id).catch(() => undefined);
  ok(res, { saved: true });
}));
hrRouter.post('/requests/:id/decide', decider, wrap(async (req, res) => {
  const b = parse(decision, req.body); ok(res, await decideRequest(req, orgIdOf(req), parse(uuid, req.params.id), b));
}));
export async function decideRequest(req: Request, orgId: string, id: string, b: { decision: 'approved' | 'rejected'; note?: string | null }) {
  const pre = await queryOne(`SELECT r.id, r.user_id, r.kind, r.status, DATE_FORMAT(r.work_date, '%Y-%m-%d') AS d, u.full_name FROM hr_requests r JOIN users u ON u.id = r.user_id WHERE r.id = $1 AND r.org_id = $2`, [id, orgId]);
  if (!pre) throw notFound('Request'); if (pre.status !== 'pending') throw conflict('This request was already decided.', 'DECIDED');
  const g = await chainGate(req, orgId, 'request', id, pre.user_id, {}, b.decision, b.note, `${REQ_LABEL[pre.kind] ?? pre.kind} of ${pre.full_name} for ${pre.d}`);
  if (!g.final) return { saved: true, waiting_for: g.waiting_for, step_no: g.step_no, of: g.of };
  let r: any;
  await tx(async (db) => {
    r = await queryOne(`SELECT *, DATE_FORMAT(work_date, '%Y-%m-%d') AS d, TIME_FORMAT(check_in, '%H:%i') AS ci, TIME_FORMAT(check_out, '%H:%i') AS co FROM hr_requests WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db);
    if (!r) throw notFound('Request'); if (!g.chain) await mayDecide(req, orgId, r.user_id, db); if (r.status !== 'pending') throw conflict('This request was already decided.', 'DECIDED');
    await exec(`UPDATE hr_requests SET status = $2, decided_by = $3, decided_at = NOW(3), decision_note = $4 WHERE id = $1`, [r.id, b.decision, uid(req), b.note || null], db);
    if (b.decision === 'approved' && r.kind === 'regularization') {
      const { zonedToUtc } = await import('../attendance/time.js'); const tz = await tzOf(orgId);
      const inAt = zonedToUtc(r.d, r.ci, tz); const outAt = zonedToUtc(r.d, r.co, tz);
      // the corrected times replace that day's own office entries (an open check-in included)
      await exec(`DELETE FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND work_date = $3 AND kind = 'office' AND source = 'self'`, [orgId, r.user_id, r.d], db);
      await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at, check_out_at, minutes, source, note) VALUES ($1,$2,$3,$4,'office',$5,$6,$7,'regularized',$8)`,
        [newId(), orgId, r.user_id, r.d, inAt, outAt, Math.round((outAt.getTime() - inAt.getTime()) / 60000), String(r.reason).slice(0, 300)], db);
    }
    if (b.decision === 'approved' && r.kind === 'comp_off') {
      const s = await settingsOf(orgId, db);
      await exec(`INSERT INTO hr_comp_offs (id, org_id, user_id, request_id, worked_on, days, expires_on) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [newId(), orgId, r.user_id, r.id, r.d, Number(r.days), addDays(r.d, s.comp_off_expiry_days)], db);
    }
    await act(orgId, r.user_id, uid(req), `${r.kind}_${b.decision}`, `${REQ_LABEL[r.kind] ?? r.kind} for ${r.d}${r.kind === 'overtime' ? ` (${Math.floor(r.minutes / 60)}h ${r.minutes % 60}m)` : r.kind === 'comp_off' ? ` (${Number(r.days)} day)` : ''}${b.note ? `: ${b.note}` : ''}`, db);
  });
  await tell(orgId, [r.user_id], `Your ${(REQ_LABEL[r.kind] ?? r.kind).toLowerCase()} request was ${b.decision}`, `${r.d}${b.note ? `. ${b.note}` : ''}`, r.kind === 'comp_off' ? '/hrms/me/leave' : '/hrms/me/attendance');
  return { saved: true };
}
hrRouter.post('/doc-requests/:id/decide', manage, wrap(async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const r = await queryOne(`SELECT * FROM hr_doc_requests WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!r) throw notFound('Document request');
  if (!['pending', 'approved'].includes(r.status)) throw conflict('This request is closed.', 'DECIDED');
  await exec(`UPDATE hr_doc_requests SET status = $2, decided_by = $3, decided_at = NOW(3), decision_note = $4 WHERE id = $1`, [r.id, b.decision, uid(req), b.note || null]);
  await act(orgId, r.user_id, uid(req), `document_request_${b.decision}`, `${r.doc_type}${b.note ? `: ${b.note}` : ''}`);
  await tell(orgId, [r.user_id], `Document request ${b.decision === 'approved' ? 'accepted, being prepared' : 'declined'}`, `${r.doc_type}${b.note ? `. ${b.note}` : ''}`, '/hrms/me/documents');
  ok(res, { saved: true });
}));
/** HR uploads the letter: the request is issued and the employee can download it. */
hrRouter.post('/doc-requests/:id/issue', manage, limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  parse(z.object({ name: z.string().min(1).max(200) }), req.query); const orgId = orgIdOf(req);
  const r = await queryOne(`SELECT * FROM hr_doc_requests WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!r) throw notFound('Document request');
  if (!['pending', 'approved'].includes(r.status)) throw conflict('This request is closed.', 'DECIDED');
  const f = await storeHrFile(req, r.user_id);
  await exec(`UPDATE hr_doc_requests SET status = 'issued', file_id = $2, decided_by = $3, decided_at = NOW(3) WHERE id = $1`, [r.id, f.id, uid(req)]);
  await exec(`INSERT INTO hr_documents (id, org_id, user_id, category, file_id, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, r.user_id, String(r.doc_type).slice(0, 40), f.id, uid(req)]);
  await act(orgId, r.user_id, uid(req), 'document_issued', r.doc_type);
  await tell(orgId, [r.user_id], `Your ${r.doc_type} is ready`, 'Download it under HRMS SJ → My documents.', '/hrms/me/documents');
  ok(res, { saved: true, file_id: f.id });
}));

// ------------------------------------------------------------------ tasks
hrRouter.get('/tasks', read, wrap(async (req, res) => {
  const q = parse(z.object({ user_id: uuid.optional(), status: z.enum(['pending', 'in_progress', 'completed', 'open', 'all']).default('open') }), req.query);
  const p = new Params(); let w = `t.org_id = ${p.add(orgIdOf(req))}`;
  if (q.user_id) w += ` AND t.user_id = ${p.add(q.user_id)}`;
  if (q.status === 'open') w += ` AND t.status <> 'completed'`; else if (q.status !== 'all') w += ` AND t.status = ${p.add(q.status)}`;
  ok(res, await query(`SELECT t.id, t.user_id, u.full_name, e.department, t.title, t.detail, DATE_FORMAT(t.due_date, '%Y-%m-%d') AS due_date, t.priority, t.status, t.completed_at, t.created_at, a.full_name AS assigned_by_name,
      (SELECT COALESCE(SUM(minutes),0) FROM hr_time_logs l WHERE l.task_id = t.id) AS minutes_logged
    FROM hr_tasks t JOIN users u ON u.id = t.user_id LEFT JOIN hr_employees e ON e.org_id = t.org_id AND e.user_id = t.user_id LEFT JOIN users a ON a.id = t.assigned_by WHERE ${w} ORDER BY t.status = 'completed', t.due_date IS NULL, t.due_date LIMIT 500`, p.values));
}));
hrRouter.post('/tasks', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_ids: z.array(uuid).min(1, 'Choose who does it.').max(200), title: z.string().trim().min(2).max(200), detail: z.string().trim().max(1000).nullish(), due_date: date.nullish(), priority: z.enum(['low', 'medium', 'high']).default('medium') }), req.body);
  const orgId = orgIdOf(req); const ids = [...new Set(b.user_ids)];
  const p = new Params(); const found = await query(`SELECT user_id FROM hr_employees WHERE org_id = ${p.add(orgId)} AND status = 'active' AND user_id IN ${p.in(ids)}`, p.values);
  if (found.length !== ids.length) throw badRequest('One of the people is not an active employee.');
  for (const u of ids) {
    await exec(`INSERT INTO hr_tasks (id, org_id, user_id, title, detail, assigned_by, due_date, priority) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [newId(), orgId, u, b.title, b.detail || null, uid(req), b.due_date ?? null, b.priority]);
    await act(orgId, u, uid(req), 'task_assigned', `${b.title}${b.due_date ? ` (due ${b.due_date})` : ''}`);
  }
  await tell(orgId, ids, `New task: ${b.title}`, b.due_date ? `Due ${b.due_date}` : null, '/hrms/me/tasks');
  for (const u of ids) void hrAlert(orgId, u, 'task_assigned', [(await queryOne(`SELECT full_name FROM users WHERE id = $1`, [u]))?.full_name ?? '', b.title, b.due_date ?? 'no due date']);
  ok(res, { created: ids.length }, undefined, 201);
}));
hrRouter.patch('/tasks/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['pending', 'in_progress', 'completed']).optional(), due_date: date.nullish(), priority: z.enum(['low', 'medium', 'high']).optional() }), req.body); const orgId = orgIdOf(req);
  const t = await queryOne(`SELECT * FROM hr_tasks WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!t) throw notFound('Task');
  const st = b.status ?? t.status;
  await exec(`UPDATE hr_tasks SET status = $2, due_date = $3, priority = $4, completed_at = IF($2 = 'completed', COALESCE(completed_at, NOW(3)), NULL) WHERE id = $1`, [t.id, st, b.due_date === undefined ? t.due_date : b.due_date, b.priority ?? t.priority]);
  await act(orgId, t.user_id, uid(req), 'task_changed_by_hr', `${t.title}: ${st.replace('_', ' ')}`); ok(res, { saved: true });
}));
hrRouter.delete('/tasks/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const t = await queryOne(`SELECT id, user_id, title FROM hr_tasks WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!t) throw notFound('Task');
  await exec(`UPDATE hr_time_logs SET task_id = NULL WHERE task_id = $1`, [t.id]); await exec(`DELETE FROM hr_tasks WHERE id = $1`, [t.id]);
  await act(orgId, t.user_id, uid(req), 'task_removed', t.title); ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ announcements and holidays
hrRouter.get('/announcements', read, wrap(async (req, res) => ok(res, await query(`SELECT a.*, u.full_name AS posted_by_name FROM hr_announcements a LEFT JOIN users u ON u.id = a.posted_by WHERE a.org_id = $1 ORDER BY a.created_at DESC LIMIT 200`, [orgIdOf(req)]))));
hrRouter.post('/announcements', manage, limit('hr announce', 20), wrap(async (req, res) => {
  const b = parse(z.object({ title: z.string().trim().min(2).max(160), message: z.string().trim().min(2).max(5000), department: z.string().trim().max(80).nullish(), priority: z.enum(['low', 'medium', 'high']).default('medium'), tag: z.string().trim().max(40).nullish() }), req.body);
  const orgId = orgIdOf(req); const id = newId();
  await exec(`INSERT INTO hr_announcements (id, org_id, title, message, department, priority, tag, posted_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, orgId, b.title, b.message, b.department || null, b.priority, b.tag || null, uid(req)]);
  const p = new Params(); let w = `org_id = ${p.add(orgId)} AND status = 'active'`; if (b.department) w += ` AND department = ${p.add(b.department)}`;
  const to = (await query(`SELECT user_id FROM hr_employees WHERE ${w}`, p.values)).map((r: any) => r.user_id).filter((u: string) => u !== uid(req));
  await tell(orgId, to, `Announcement: ${b.title}`, b.message.slice(0, 200), '/hrms/me/announcements');
  await audit({ orgId, actor: req.user, action: 'hr.announcement_posted', entityType: 'hr_announcement', entityId: id, next: { title: b.title, department: b.department ?? 'all', recipients: to.length }, req });
  ok(res, { id, recipients: to.length }, undefined, 201);
}));
hrRouter.delete('/announcements/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_announcements WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!r.affectedRows) throw notFound('Announcement'); ok(res, { deleted: true });
}));
hrRouter.get('/holidays', read, wrap(async (req, res) => {
  const y = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }), req.query).year ?? Number((await today(orgIdOf(req))).slice(0, 4));
  ok(res, await query(`SELECT id, DATE_FORMAT(holiday_on, '%Y-%m-%d') AS date, name, kind FROM hr_holidays WHERE org_id = $1 AND YEAR(holiday_on) = $2 ORDER BY holiday_on`, [orgIdOf(req), y]));
}));
hrRouter.post('/holidays', manage, wrap(async (req, res) => {
  const b = parse(z.object({ date, name: z.string().trim().min(2).max(120), kind: z.enum(['national', 'festival', 'optional', 'company']).default('national') }), req.body); const orgId = orgIdOf(req);
  if (await queryOne(`SELECT 1 AS x FROM hr_holidays WHERE org_id = $1 AND holiday_on = $2`, [orgId, b.date])) throw conflict('There is already a holiday on that date.', 'EXISTS');
  const id = newId(); await exec(`INSERT INTO hr_holidays (id, org_id, holiday_on, name, kind) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, b.date, b.name, b.kind]);
  await audit({ orgId, actor: req.user, action: 'hr.holiday_added', entityType: 'hr_holiday', entityId: id, next: b, req });
  ok(res, { id }, undefined, 201);
}));
hrRouter.delete('/holidays/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_holidays WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!r.affectedRows) throw notFound('Holiday'); ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ shifts (several people at once)
hrRouter.put('/shifts', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_ids: z.array(uuid).min(1).max(500), shift_name: z.string().trim().min(1).max(40), shift_start: time, shift_end: time, grace_minutes: z.coerce.number().int().min(0).max(180), week_offs: z.array(z.coerce.number().int().min(0).max(6)).max(6) }), req.body);
  if (b.shift_end <= b.shift_start) throw badRequest('The shift must end after it starts.');
  const orgId = orgIdOf(req); const p = new Params();
  const r: any = await exec(`UPDATE hr_employees SET shift_name = ${p.add(b.shift_name)}, shift_start = ${p.add(b.shift_start)}, shift_end = ${p.add(b.shift_end)}, grace_minutes = ${p.add(b.grace_minutes)}, week_offs = ${p.add([...new Set(b.week_offs)].sort().join(','))}
     WHERE org_id = ${p.add(orgId)} AND user_id IN ${p.in(b.user_ids)}`, p.values);
  for (const u of b.user_ids) await act(orgId, u, uid(req), 'shift_assigned', `${b.shift_name} ${b.shift_start}–${b.shift_end}`);
  ok(res, { updated: r.affectedRows });
}));

// ------------------------------------------------------------------ settings and activity
hrRouter.get('/settings', read, wrap(async (req, res) => {
  const s = await settingsOf(orgIdOf(req));
  ok(res, { ...s, pf_wage_cap: s.pf_wage_cap_paise == null ? null : s.pf_wage_cap_paise / 100, tds_rebate_upto: s.tds_rebate_upto_paise / 100, tds_standard_deduction: s.tds_standard_deduction_paise / 100,
    pt_february_amount: s.pt_february_amount_paise == null ? null : s.pt_february_amount_paise / 100, esi_wage_limit: s.esi_wage_limit_paise / 100,
    wa_events: WA_EVENTS.map((e) => ({ event: e, values: WA_EVENT_VALUES[e], template_id: s.wa_alerts[e] ?? null })), bank_columns: BANK_COLUMNS,
    wa_templates: await query(`SELECT id, name, language, variable_names FROM whatsapp_templates WHERE org_id = $1 AND status = 'active' AND (meta_status IS NULL OR meta_status = 'APPROVED') AND connection_id IS NOT NULL ORDER BY name`, [orgIdOf(req)]).catch(() => []) });
}));
/** Phase 57: payroll extras (professional tax, ESI, overtime, comp-off, encashment, bank file), payslip e-mails and WhatsApp alerts. */
hrRouter.put('/settings/extra', manage, wrap(async (req, res) => {
  const b = parse(z.object({
    pt_enabled: z.boolean(), pt_slabs: z.array(z.object({ upto: z.coerce.number().positive().nullable(), amount: z.coerce.number().min(0).max(100000) })).max(15), pt_february_amount: z.coerce.number().min(0).max(100000).nullable(),
    esi_enabled: z.boolean(), esi_employee_percent: z.coerce.number().min(0).max(10), esi_employer_percent: z.coerce.number().min(0).max(20), esi_wage_limit: z.coerce.number().min(0).max(10_000_000),
    bank_file_columns: z.array(z.enum(BANK_COLUMNS)).min(1).max(8), encash_divisor: z.coerce.number().int().min(1).max(31), comp_off_expiry_days: z.coerce.number().int().min(1).max(730),
    ot_enabled: z.boolean(), ot_multiplier: z.coerce.number().min(0.5).max(5), payslip_email: z.boolean(),
    wa_alerts: z.object(Object.fromEntries(WA_EVENTS.map((e) => [e, uuid.nullish()])) as Record<string, z.ZodType<string | null | undefined>>),
  }), req.body);
  if (b.pt_enabled && !b.pt_slabs.length) throw badRequest('Add your state\'s professional tax slabs, or switch professional tax off.');
  if (b.pt_slabs.length && b.pt_slabs.filter((x) => x.upto == null).length !== 1) throw badRequest('Exactly one professional tax slab must have no upper limit.');
  const orgId = orgIdOf(req); const alerts: Record<string, string> = {};
  for (const ev of WA_EVENTS) {
    const id = (b.wa_alerts as any)[ev]; if (!id) continue;
    const t = await queryOne(`SELECT name, status, meta_status, connection_id, variable_names FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [id, orgId]);
    if (!t) throw notFound('WhatsApp template');
    if (t.status !== 'active' || (t.meta_status && t.meta_status !== 'APPROVED') || !t.connection_id) throw badRequest(`"${t.name}" is not an approved template on a connected number.`);
    const n = (typeof t.variable_names === 'string' ? JSON.parse(t.variable_names || '[]') : t.variable_names ?? []).length;
    if (n !== WA_EVENT_VALUES[ev].length) throw badRequest(`"${t.name}" has ${n} variable(s); the ${ev.replace(/_/g, ' ')} alert fills ${WA_EVENT_VALUES[ev].length}: ${WA_EVENT_VALUES[ev].join(', ')}.`);
    alerts[ev] = id;
  }
  const prev = await settingsOf(orgId);
  await exec(`UPDATE hr_settings SET pt_enabled = $2, pt_slabs = $3, pt_february_amount_paise = $4, esi_enabled = $5, esi_employee_percent = $6, esi_employer_percent = $7, esi_wage_limit_paise = $8, bank_file_columns = $9,
      encash_divisor = $10, comp_off_expiry_days = $11, ot_enabled = $12, ot_multiplier = $13, payslip_email = $14, wa_alerts = $15 WHERE org_id = $1`,
    [orgId, b.pt_enabled, JSON.stringify(b.pt_slabs), b.pt_february_amount == null ? null : toPaise(b.pt_february_amount), b.esi_enabled, b.esi_employee_percent, b.esi_employer_percent, toPaise(b.esi_wage_limit),
      JSON.stringify(b.bank_file_columns), b.encash_divisor, b.comp_off_expiry_days, b.ot_enabled, b.ot_multiplier, b.payslip_email, JSON.stringify(alerts)]);
  await audit({ orgId, actor: req.user, action: 'hr.settings_changed', entityType: 'hr_settings', entityId: orgId, previous: { pt_enabled: prev.pt_enabled, esi_enabled: prev.esi_enabled, ot_enabled: prev.ot_enabled }, next: b, req });
  ok(res, { saved: true });
}));
hrRouter.put('/settings', manage, wrap(async (req, res) => {
  const list = z.array(z.string().trim().min(1).max(80)).max(100);
  const b = parse(z.object({
    company_name: z.string().trim().max(160).nullish(), company_email: z.string().trim().max(190).nullish(), company_phone: z.string().trim().max(40).nullish(), company_address: z.string().trim().max(400).nullish(), company_website: z.string().trim().max(200).nullish(),
    departments: list, designations: list,
    earned_leave_days: z.coerce.number().min(0).max(366), sick_leave_days: z.coerce.number().min(0).max(366), casual_leave_days: z.coerce.number().min(0).max(366), maternity_leave_days: z.coerce.number().min(0).max(366),
    wfh_needs_approval: z.boolean(), pf_percent: z.coerce.number().min(0).max(100), pf_wage_cap: z.coerce.number().min(0).nullable(),
    tds_slabs: z.array(z.object({ upto: z.coerce.number().positive().nullable(), rate: z.coerce.number().min(0).max(100) })).min(1).max(15),
    tds_rebate_upto: z.coerce.number().min(0), tds_standard_deduction: z.coerce.number().min(0),
    recognition_allowance: z.coerce.number().int().min(0).max(100000), recognition_approval_over: z.coerce.number().int().min(0).max(100000),
  }), req.body);
  if (b.tds_slabs.filter((s) => s.upto == null).length !== 1) throw badRequest('Exactly one tax slab must have no upper limit (the top slab).');
  const orgId = orgIdOf(req); const prev = await settingsOf(orgId);
  await exec(`UPDATE hr_settings SET company_name = $2, company_email = $3, company_phone = $4, company_address = $5, company_website = $6, departments = $7, designations = $8, earned_leave_days = $9, sick_leave_days = $10, casual_leave_days = $11,
      maternity_leave_days = $12, wfh_needs_approval = $13, pf_percent = $14, pf_wage_cap_paise = $15, tds_slabs = $16, tds_rebate_upto_paise = $17, tds_standard_deduction_paise = $18, recognition_allowance = $19, recognition_approval_over = $20 WHERE org_id = $1`,
    [orgId, b.company_name || null, b.company_email || null, b.company_phone || null, b.company_address || null, b.company_website || null, JSON.stringify([...new Set(b.departments)]), JSON.stringify([...new Set(b.designations)]),
      b.earned_leave_days, b.sick_leave_days, b.casual_leave_days, b.maternity_leave_days, b.wfh_needs_approval, b.pf_percent, b.pf_wage_cap == null ? null : toPaise(b.pf_wage_cap),
      JSON.stringify(b.tds_slabs), toPaise(b.tds_rebate_upto), toPaise(b.tds_standard_deduction), b.recognition_allowance, b.recognition_approval_over]);
  await audit({ orgId, actor: req.user, action: 'hr.settings_changed', entityType: 'hr_settings', entityId: orgId, previous: prev, next: b, req });
  ok(res, { saved: true, note: 'New leave allowances apply to balances created from now on (next year, or new employees). Change an existing balance on the employee page.' });
}));
hrRouter.get('/activity', read, wrap(async (req, res) => {
  const q = parse(z.object({ user_id: uuid.optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
  const p = new Params(); let w = `a.org_id = ${p.add(orgIdOf(req))}`; if (q.user_id) w += ` AND a.user_id = ${p.add(q.user_id)}`;
  ok(res, await query(`SELECT a.id, a.user_id, u.full_name AS employee, a.action, a.detail, a.created_at, x.full_name AS actor FROM hr_activity a JOIN users u ON u.id = a.user_id LEFT JOIN users x ON x.id = a.actor_id WHERE ${w} ORDER BY a.id DESC LIMIT ${q.limit}`, p.values));
}));
export const _docTypes = DOC_TYPES;
