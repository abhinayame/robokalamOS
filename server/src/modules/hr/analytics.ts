import { Router } from 'express';
import { z } from 'zod';
import { Params, query } from '../../db/pool.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { LEAVE_LABEL, addDays, monthDays, today, tzOf, type LeaveType } from './common.js';
import { monthView } from './logic.js';
import { sendCsv } from './payroll.js';

/**
 * Phase 56: HR analytics. Every number is counted from the HR records (check-ins, leave, tasks); nothing is estimated except the
 * "performance score", which is labelled as a simple mix of attendance (60%) and finished tasks (40%), the same rule the source HRMS used.
 * Mounted at /api/hr/analytics (hr:read).
 */
export const analyticsRouter = Router();
analyticsRouter.use(requireOrg, requirePerm('hr:read'));
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

async function activeEmployees(orgId: string, department?: string) {
  const p = new Params(); let w = `e.org_id = ${p.add(orgId)} AND e.status = 'active'`; if (department) w += ` AND e.department = ${p.add(department)}`;
  return query(`SELECT e.*, u.full_name, u.email FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE ${w} ORDER BY u.full_name`, p.values);
}
/** The month view for every active employee (the base of most charts). */
async function monthAll(orgId: string, month: string, department?: string) {
  const tz = await tzOf(orgId); const d = await today(orgId); const emps = await activeEmployees(orgId, department);
  const out = [];
  for (const e of emps) out.push({ e, mv: await monthView(orgId, e, month, tz, d) });
  return out;
}
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);

analyticsRouter.get('/overview', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ month: monthQ.optional(), department: z.string().max(80).optional() }), req.query);
  const d = await today(orgId); const month = q.month ?? d.slice(0, 7);
  const all = await monthAll(orgId, month, q.department);
  // attendance %: (present + wfh + paid leave counted as present? no) worked days over working days that have passed
  let worked = 0; let due = 0; let late = 0; let minutes = 0; let wfh = 0; let leaveDays = 0;
  for (const { mv } of all) { const t = mv.totals; worked += t.present + t.wfh; due += t.working_days - t.upcoming - t.untracked; late += t.late; minutes += t.minutes; wfh += t.wfh; leaveDays += t.leave; }
  const tasks = await query(`SELECT t.status, COUNT(*) AS n FROM hr_tasks t WHERE t.org_id = $1 AND DATE_FORMAT(t.created_at, '%Y-%m') = $2 GROUP BY t.status`, [orgId, month]);
  const tn = (s: string) => Number(tasks.find((x: any) => x.status === s)?.n ?? 0);
  const totalTasks = tasks.reduce((a: number, x: any) => a + Number(x.n), 0);
  const leaves = await query(`SELECT status, COUNT(*) AS n FROM hr_leaves WHERE org_id = $1 AND DATE_FORMAT(from_date, '%Y-%m') = $2 GROUP BY status`, [orgId, month]);
  const joins = await query(`SELECT COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND DATE_FORMAT(join_date, '%Y-%m') = $2`, [orgId, month]);
  const exits = await query(`SELECT COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND DATE_FORMAT(exit_date, '%Y-%m') = $2`, [orgId, month]);
  ok(res, { month, employees: all.length, attendance_rate: pct(worked, due), late_arrivals: late, wfh_days: wfh, leave_days: leaveDays,
    avg_hours_per_day: worked ? Math.round((minutes / worked / 60) * 10) / 10 : 0,
    tasks: { total: totalTasks, completed: tn('completed'), in_progress: tn('in_progress'), pending: tn('pending'), completion_rate: pct(tn('completed'), totalTasks) },
    leaves: Object.fromEntries(leaves.map((l: any) => [l.status, Number(l.n)])), joined: Number(joins[0]?.n ?? 0), exited: Number(exits[0]?.n ?? 0) });
}));

/** Day by day for a month: present, WFH, on leave, absent, late. */
analyticsRouter.get('/attendance/daily', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ month: monthQ.optional(), department: z.string().max(80).optional() }), req.query);
  const month = q.month ?? (await today(orgId)).slice(0, 7); const all = await monthAll(orgId, month, q.department);
  ok(res, monthDays(month).map((d) => {
    const c = { date: d, present: 0, wfh: 0, leave: 0, absent: 0, late: 0, off: 0 };
    for (const { mv } of all) {
      const x = mv.days.find((y) => y.date === d)!;
      if (x.status === 'present') c.present++; else if (x.status === 'wfh') c.wfh++; else if (x.status === 'leave' || x.status === 'half_leave') c.leave++;
      else if (x.status === 'absent') c.absent++; else c.off++;
      if (x.late) c.late++;
    }
    return c;
  }));
}));
/** The last N months: attendance %, late arrivals, WFH days, leave days. */
analyticsRouter.get('/attendance/trend', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ months: z.coerce.number().int().min(2).max(12).default(6), department: z.string().max(80).optional() }), req.query);
  const d = await today(orgId); const out = [];
  for (let i = q.months - 1; i >= 0; i--) {
    const dt = new Date(`${d.slice(0, 7)}-01T00:00:00Z`); dt.setUTCMonth(dt.getUTCMonth() - i); const m = dt.toISOString().slice(0, 7);
    const all = await monthAll(orgId, m, q.department);
    let worked = 0; let due = 0; let late = 0; let wfh = 0; let leave = 0;
    for (const { mv } of all) { const t = mv.totals; worked += t.present + t.wfh; due += t.working_days - t.upcoming - t.untracked; late += t.late; wfh += t.wfh; leave += t.leave; }
    out.push({ month: m, attendance_rate: pct(worked, due), late, wfh, leave, employees: all.length });
  }
  ok(res, out);
}));
/** Who comes in late, and by how much (against each person's own shift and grace time). */
analyticsRouter.get('/attendance/late', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ month: monthQ.optional(), department: z.string().max(80).optional() }), req.query);
  const month = q.month ?? (await today(orgId)).slice(0, 7); const all = await monthAll(orgId, month, q.department);
  const rows = all.map(({ e, mv }) => {
    const lates = mv.days.filter((x) => x.late);
    const start = String(e.shift_start).slice(0, 5); const [sh, sm] = start.split(':').map(Number); const base = sh! * 60 + sm!;
    const mins = lates.map((x) => { const [h, m] = x.first_in!.split(':').map(Number); return h! * 60 + m! - base; });
    return { user_id: e.user_id, full_name: e.full_name, department: e.department, shift_start: start, grace_minutes: Number(e.grace_minutes), late_days: lates.length,
      avg_minutes_late: mins.length ? Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) : 0, dates: lates.map((x) => x.date) };
  }).filter((r) => r.late_days).sort((a, b) => b.late_days - a.late_days);
  ok(res, rows);
}));
analyticsRouter.get('/wfh', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const month = parse(z.object({ month: monthQ.optional() }), req.query).month ?? (await today(orgId)).slice(0, 7);
  const all = await monthAll(orgId, month);
  const reqs = await query(`SELECT status, COUNT(*) AS n FROM hr_requests WHERE org_id = $1 AND kind = 'wfh' AND DATE_FORMAT(work_date, '%Y-%m') = $2 GROUP BY status`, [orgId, month]);
  ok(res, { month, requests: Object.fromEntries(reqs.map((r: any) => [r.status, Number(r.n)])),
    by_employee: all.map(({ e, mv }) => ({ full_name: e.full_name, department: e.department, wfh: mv.totals.wfh, office: mv.totals.present })).filter((x) => x.wfh).sort((a, b) => b.wfh - a.wfh) });
}));

// ------------------------------------------------------------------ leave
analyticsRouter.get('/leave', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const y = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }), req.query).year ?? Number((await today(orgId)).slice(0, 4));
  const byType = await query(`SELECT leave_type, status, COUNT(*) AS requests, COALESCE(SUM(days),0) AS days FROM hr_leaves WHERE org_id = $1 AND YEAR(from_date) = $2 GROUP BY leave_type, status`, [orgId, y]);
  const byDept = await query(`SELECT COALESCE(e.department, 'No department') AS department, COALESCE(SUM(l.days),0) AS days, COUNT(*) AS requests FROM hr_leaves l LEFT JOIN hr_employees e ON e.org_id = l.org_id AND e.user_id = l.user_id
     WHERE l.org_id = $1 AND YEAR(l.from_date) = $2 AND l.status = 'approved' GROUP BY e.department ORDER BY days DESC`, [orgId, y]);
  const trend = await query(`SELECT DATE_FORMAT(from_date, '%Y-%m') AS month, COALESCE(SUM(days),0) AS days, COUNT(*) AS requests FROM hr_leaves WHERE org_id = $1 AND YEAR(from_date) = $2 AND status = 'approved' GROUP BY month ORDER BY month`, [orgId, y]);
  const balances = await query(`SELECT u.full_name, b.leave_type, b.allotted, b.used FROM hr_leave_balances b JOIN users u ON u.id = b.user_id JOIN hr_employees e ON e.org_id = b.org_id AND e.user_id = b.user_id AND e.status = 'active'
     WHERE b.org_id = $1 AND b.year = $2 ORDER BY u.full_name, b.leave_type`, [orgId, y]);
  const people = new Map<string, any>();
  for (const b of balances) { const r = people.get(b.full_name) ?? { full_name: b.full_name }; r[b.leave_type] = { allotted: Number(b.allotted), used: Number(b.used), left: Number(b.allotted) - Number(b.used) }; people.set(b.full_name, r); }
  const types = [...new Set(byType.map((r: any) => r.leave_type))].map((t) => {
    const rows = byType.filter((r: any) => r.leave_type === t); const s = (st: string) => rows.filter((r: any) => r.status === st);
    return { leave_type: t, label: LEAVE_LABEL[t as LeaveType], requests: rows.reduce((a: number, r: any) => a + Number(r.requests), 0), approved_days: s('approved').reduce((a: number, r: any) => a + Number(r.days), 0),
      pending: s('pending').reduce((a: number, r: any) => a + Number(r.requests), 0), rejected: s('rejected').reduce((a: number, r: any) => a + Number(r.requests), 0) };
  });
  const st = (x: string) => byType.filter((r: any) => r.status === x).reduce((a: number, r: any) => a + Number(r.requests), 0);
  ok(res, { year: y, summary: { approved: st('approved'), pending: st('pending'), rejected: st('rejected'), cancelled: st('cancelled') }, by_type: types,
    by_department: byDept.map((r: any) => ({ ...r, days: Number(r.days), requests: Number(r.requests) })), trend: trend.map((r: any) => ({ ...r, days: Number(r.days), requests: Number(r.requests) })), balances: [...people.values()] });
}));

// ------------------------------------------------------------------ departments, people, productivity
analyticsRouter.get('/departments', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const month = parse(z.object({ month: monthQ.optional() }), req.query).month ?? (await today(orgId)).slice(0, 7);
  const all = await monthAll(orgId, month);
  const tasks = await query(`SELECT t.user_id, COUNT(*) AS total, SUM(t.status = 'completed') AS done FROM hr_tasks t WHERE t.org_id = $1 AND DATE_FORMAT(t.created_at, '%Y-%m') = $2 GROUP BY t.user_id`, [orgId, month]);
  const tm = new Map(tasks.map((t: any) => [t.user_id, t]));
  const depts = new Map<string, any>();
  for (const { e, mv } of all) {
    const k = e.department || 'No department'; const r = depts.get(k) ?? { department: k, headcount: 0, worked: 0, due: 0, late: 0, tasks: 0, done: 0, salary: 0 };
    r.headcount++; r.worked += mv.totals.present + mv.totals.wfh; r.due += mv.totals.working_days - mv.totals.upcoming - mv.totals.untracked; r.late += mv.totals.late;
    const t: any = tm.get(e.user_id); r.tasks += Number(t?.total ?? 0); r.done += Number(t?.done ?? 0);
    r.salary += (Number(e.basic_paise) + Number(e.hra_paise) + Number(e.allowances_paise)) / 100; depts.set(k, r);
  }
  ok(res, [...depts.values()].map((r) => ({ department: r.department, headcount: r.headcount, attendance_rate: pct(r.worked, r.due), late: r.late, tasks: r.tasks, tasks_completed: r.done,
    task_completion: pct(r.done, r.tasks), monthly_salary: Math.round(r.salary) })).sort((a, b) => b.headcount - a.headcount));
}));
/** Ranking by a simple score: 60% attendance + 40% task completion. It is a guide, not an appraisal. */
analyticsRouter.get('/performance', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ month: monthQ.optional(), department: z.string().max(80).optional() }), req.query);
  const month = q.month ?? (await today(orgId)).slice(0, 7); const all = await monthAll(orgId, month, q.department);
  const tasks = await query(`SELECT user_id, COUNT(*) AS total, SUM(status = 'completed') AS done FROM hr_tasks WHERE org_id = $1 AND (DATE_FORMAT(created_at, '%Y-%m') = $2 OR DATE_FORMAT(completed_at, '%Y-%m') = $2) GROUP BY user_id`, [orgId, month]);
  const logs = await query(`SELECT user_id, SUM(minutes) AS m FROM hr_time_logs WHERE org_id = $1 AND DATE_FORMAT(work_date, '%Y-%m') = $2 GROUP BY user_id`, [orgId, month]);
  const tm = new Map(tasks.map((t: any) => [t.user_id, t])); const lm = new Map(logs.map((l: any) => [l.user_id, Number(l.m)]));
  // Phase 57: the latest finished review, where there is one, is shown and ranks first
  const revs = await query(`SELECT r.user_id, r.final_rating, c.name FROM hr_reviews r JOIN hr_review_cycles c ON c.id = r.cycle_id WHERE r.org_id = $1 AND r.status = 'done' ORDER BY c.period_to DESC`, [orgId]);
  const rv = new Map<string, any>(); for (const r of revs) if (!rv.has(r.user_id)) rv.set(r.user_id, r);
  const rows = all.map(({ e, mv }) => {
    const due = mv.totals.working_days - mv.totals.upcoming - mv.totals.untracked; const att = pct(mv.totals.present + mv.totals.wfh + mv.totals.leave, due);   // approved leave is not held against anyone
    const t: any = tm.get(e.user_id); const total = Number(t?.total ?? 0); const done = Number(t?.done ?? 0); const tc = total ? pct(done, total) : null;
    return { user_id: e.user_id, full_name: e.full_name, department: e.department, designation: e.designation, attendance_rate: Math.min(att, 100), late: mv.totals.late,
      tasks: total, tasks_completed: done, task_completion: tc, hours_worked: Math.round(mv.totals.minutes / 6) / 10, hours_logged: Math.round((lm.get(e.user_id) ?? 0) / 6) / 10,
      score: Math.round(Math.min(att, 100) * 0.6 + (tc ?? Math.min(att, 100)) * 0.4),
      review_rating: rv.get(e.user_id)?.final_rating ?? null, review_cycle: rv.get(e.user_id)?.name ?? null };
  }).sort((a, b) => (b.review_rating ?? 0) - (a.review_rating ?? 0) || b.score - a.score);
  ok(res, { month, rule: 'People with a finished review are ranked by their final review rating (1 to 5). The activity score is 60% attendance (approved leave counts as present) + 40% tasks completed; with no tasks, attendance alone. The activity score is a guide, not an appraisal.', rows });
}));
analyticsRouter.get('/workforce', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const g = (col: string) => query(`SELECT COALESCE(${col}, 'Not set') AS label, COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND status = 'active' GROUP BY label ORDER BY n DESC`, [orgId]);
  const tenure = await query(`SELECT CASE WHEN join_date IS NULL THEN 'Not set' WHEN TIMESTAMPDIFF(MONTH, join_date, CURDATE()) < 6 THEN 'Under 6 months' WHEN TIMESTAMPDIFF(MONTH, join_date, CURDATE()) < 12 THEN '6–12 months'
      WHEN TIMESTAMPDIFF(YEAR, join_date, CURDATE()) < 3 THEN '1–3 years' ELSE '3+ years' END AS label, COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND status = 'active' GROUP BY label`, [orgId]);
  const status = await query(`SELECT status AS label, COUNT(*) AS n FROM hr_employees WHERE org_id = $1 GROUP BY status`, [orgId]);
  const n = (rows: any[]) => rows.map((r) => ({ label: r.label, count: Number(r.n) }));
  ok(res, { by_department: n(await g('department')), by_designation: n(await g('designation')), by_shift: n(await g('shift_name')), by_tenure: n(tenure), by_status: n(status) });
}));
analyticsRouter.get('/productivity', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ from: date.optional(), to: date.optional() }), req.query); const d = await today(orgId);
  const from = q.from ?? addDays(d, -29); const to = q.to ?? d;
  const byDay = await query(`SELECT DATE_FORMAT(work_date, '%Y-%m-%d') AS date, SUM(minutes) AS minutes FROM hr_time_logs WHERE org_id = $1 AND work_date BETWEEN $2 AND $3 GROUP BY date ORDER BY date`, [orgId, from, to]);
  const done = await query(`SELECT DATE_FORMAT(completed_at, '%Y-%m-%d') AS date, COUNT(*) AS n FROM hr_tasks WHERE org_id = $1 AND status = 'completed' AND DATE(completed_at) BETWEEN $2 AND $3 GROUP BY date ORDER BY date`, [orgId, from, to]);
  const overdue = await query(`SELECT t.id, u.full_name, t.title, DATE_FORMAT(t.due_date, '%Y-%m-%d') AS due_date, t.priority FROM hr_tasks t JOIN users u ON u.id = t.user_id WHERE t.org_id = $1 AND t.status <> 'completed' AND t.due_date < $2 ORDER BY t.due_date LIMIT 50`, [orgId, d]);
  ok(res, { from, to, hours_logged_by_day: byDay.map((r: any) => ({ date: r.date, hours: Math.round(Number(r.minutes) / 6) / 10 })), tasks_completed_by_day: done.map((r: any) => ({ date: r.date, count: Number(r.n) })), overdue });
}));

// ------------------------------------------------------------------ CSV exports
analyticsRouter.get('/export/:kind', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const kind = parse(z.enum(['attendance', 'leave', 'employees', 'departments']), req.params.kind);
  const q = parse(z.object({ month: monthQ.optional(), year: z.coerce.number().int().min(2000).max(2100).optional() }), req.query); const d = await today(orgId); const month = q.month ?? d.slice(0, 7);
  if (kind === 'attendance') {
    const all = await monthAll(orgId, month); const rows: Record<string, unknown>[] = [];
    for (const { e, mv } of all) for (const x of mv.days) rows.push({ employee_code: e.employee_code, full_name: e.full_name, department: e.department, date: x.date, status: x.status, late: x.late ? 'yes' : '', first_in: x.first_in, last_out: x.last_out, hours: Math.round(x.minutes / 6) / 10, leave_type: x.leave_type, holiday: x.holiday });
    return sendCsv(res, `attendance-${month}.csv`, ['employee_code', 'full_name', 'department', 'date', 'status', 'late', 'first_in', 'last_out', 'hours', 'leave_type', 'holiday'], rows);
  }
  if (kind === 'leave') {
    const y = q.year ?? Number(d.slice(0, 4));
    const rows = await query(`SELECT e.employee_code, u.full_name, e.department, l.leave_type, DATE_FORMAT(l.from_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(l.to_date, '%Y-%m-%d') AS to_date, l.days, l.status, l.reason, x.full_name AS decided_by, l.decision_note
      FROM hr_leaves l JOIN users u ON u.id = l.user_id LEFT JOIN hr_employees e ON e.org_id = l.org_id AND e.user_id = l.user_id LEFT JOIN users x ON x.id = l.decided_by WHERE l.org_id = $1 AND YEAR(l.from_date) = $2 ORDER BY l.from_date`, [orgId, y]);
    return sendCsv(res, `leave-${y}.csv`, ['employee_code', 'full_name', 'department', 'leave_type', 'from_date', 'to_date', 'days', 'status', 'reason', 'decided_by', 'decision_note'], rows);
  }
  if (kind === 'employees') {
    const rows = await query(`SELECT e.employee_code, u.full_name, u.email, e.phone, e.department, e.designation, DATE_FORMAT(e.join_date, '%Y-%m-%d') AS join_date, m.full_name AS reporting_manager, e.status, DATE_FORMAT(e.exit_date, '%Y-%m-%d') AS exit_date,
      e.shift_name, TIME_FORMAT(e.shift_start, '%H:%i') AS shift_start, TIME_FORMAT(e.shift_end, '%H:%i') AS shift_end, (e.basic_paise + e.hra_paise + e.allowances_paise) / 100 AS monthly_gross
      FROM hr_employees e JOIN users u ON u.id = e.user_id LEFT JOIN users m ON m.id = e.reporting_manager_id WHERE e.org_id = $1 ORDER BY u.full_name`, [orgId]);
    return sendCsv(res, 'employees.csv', ['employee_code', 'full_name', 'email', 'phone', 'department', 'designation', 'join_date', 'reporting_manager', 'status', 'exit_date', 'shift_name', 'shift_start', 'shift_end', 'monthly_gross'], rows);
  }
  const all = await monthAll(orgId, month); const depts = new Map<string, any>();
  for (const { e, mv } of all) { const k = e.department || 'No department'; const r = depts.get(k) ?? { department: k, headcount: 0, worked: 0, due: 0, late: 0, wfh: 0, leave: 0 };
    r.headcount++; r.worked += mv.totals.present + mv.totals.wfh; r.due += mv.totals.working_days - mv.totals.upcoming - mv.totals.untracked; r.late += mv.totals.late; r.wfh += mv.totals.wfh; r.leave += mv.totals.leave; depts.set(k, r); }
  sendCsv(res, `departments-${month}.csv`, ['department', 'headcount', 'attendance_rate', 'late', 'wfh', 'leave'], [...depts.values()].map((r) => ({ ...r, attendance_rate: pct(r.worked, r.due) })));
}));
