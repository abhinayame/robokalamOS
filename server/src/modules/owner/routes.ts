import { Router } from 'express';
import { query, queryOne } from '../../db/pool.js';
import { forbidden, badRequest } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { z } from 'zod';
import { orgIdOf, requireAnyPerm, requireOrg } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';

/**
 * Phase 59: the owner's phone page. One call, today's numbers from the records; each section only for someone with the permission
 * that section needs elsewhere in the OS (no new access). Money is what payments recorded (verified online payments or receipts
 * staff entered), refunds taken off.
 */
const router = Router();
router.use(requireOrg);
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

router.get('/today', requireAnyPerm('dashboard:view', 'fee:read', 'crm:read', 'hr:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const has = (p: string) => req.user!.isSuperAdmin || req.user!.permissions.has(p);
  const org = await queryOne(`SELECT name, timezone FROM organizations WHERE id = $1`, [orgId]); const tz = org?.timezone || 'Asia/Kolkata';
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()); const m = d.slice(0, 7);
  const from = zonedToUtc(d, '00:00', tz); const to = zonedToUtc(addDays(d, 1), '00:00', tz); const mFrom = zonedToUtc(`${m}-01`, '00:00', tz);
  const out: Record<string, unknown> = { date: d, org: org?.name ?? '', generated_at: new Date().toISOString() };
  if (has('fee:read')) {
    const sum = async (a: Date, b: Date) => queryOne(`SELECT COALESCE(SUM(amount - refunded_amount),0) AS v, COUNT(*) AS n FROM payments WHERE org_id = $1 AND status <> 'voided' AND paid_at >= $2 AND paid_at < $3`, [orgId, a, b]);
    const t = await sum(from, to); const mo = await sum(mFrom, to);
    const online = await queryOne(`SELECT COALESCE(SUM(amount - refunded_amount),0) AS v FROM payments WHERE org_id = $1 AND status <> 'voided' AND provider = 'razorpay' AND paid_at >= $2 AND paid_at < $3`, [orgId, from, to]);
    out.money = { today: Number(t.v), today_payments: Number(t.n), today_online: Number(online.v), month: Number(mo.v), month_payments: Number(mo.n) };
  }
  if (has('crm:read')) {
    const leads = await queryOne(`SELECT COUNT(*) AS n FROM crm_leads WHERE org_id = $1 AND created_at >= $2 AND created_at < $3`, [orgId, from, to]);
    const fu = await queryOne(`SELECT SUM(due_at >= $2 AND due_at < $3) AS today, SUM(due_at < $2) AS overdue FROM follow_ups WHERE org_id = $1 AND status = 'open'`, [orgId, from, to]);
    const demos = await queryOne(`SELECT COUNT(DISTINCT s.id) AS slots, SUM(b.status IN ('booked','attended','no_show')) AS booked, SUM(b.status = 'attended') AS attended, SUM(b.status = 'no_show') AS no_show
       FROM demo_slots s LEFT JOIN demo_bookings b ON b.slot_id = s.id WHERE s.org_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3`, [orgId, from, to]);
    const conv = await queryOne(`SELECT COUNT(*) AS n FROM demo_enrolments WHERE org_id = $1 AND status = 'enrolled' AND paid_at >= $2 AND paid_at < $3`, [orgId, from, to]);
    out.sales = { new_leads: Number(leads.n), follow_ups_today: Number(fu?.today ?? 0), follow_ups_overdue: Number(fu?.overdue ?? 0), demo_slots: Number(demos?.slots ?? 0),
      demo_booked: Number(demos?.booked ?? 0), demo_attended: Number(demos?.attended ?? 0), demo_no_show: Number(demos?.no_show ?? 0), enrolled_today: Number(conv.n) };
  }
  if (has('attendance:read') || has('dashboard:view')) {
    const cls = await queryOne(`SELECT COUNT(*) AS total, SUM(status = 'completed') AS done, SUM(status = 'cancelled') AS cancelled, SUM(status = 'started') AS live FROM class_sessions WHERE org_id = $1 AND starts_at >= $2 AND starts_at < $3`, [orgId, from, to]);
    out.classes = { total: Number(cls?.total ?? 0), done: Number(cls?.done ?? 0), live: Number(cls?.live ?? 0), cancelled: Number(cls?.cancelled ?? 0) };
  }
  if (has('hr:read')) {
    const staff = await queryOne(`SELECT COUNT(*) AS n FROM hr_employees WHERE org_id = $1 AND status = 'active'`, [orgId]);
    const inNow = await queryOne(`SELECT COUNT(DISTINCT user_id) AS n FROM hr_attendance WHERE org_id = $1 AND check_out_at IS NULL`, [orgId]);
    const came = await queryOne(`SELECT COUNT(DISTINCT user_id) AS n FROM hr_attendance WHERE org_id = $1 AND work_date = $2`, [orgId, d]);
    const away = await queryOne(`SELECT COUNT(DISTINCT user_id) AS n FROM hr_leaves WHERE org_id = $1 AND status = 'approved' AND from_date <= $2 AND to_date >= $2`, [orgId, d]);
    const pend = await queryOne(`SELECT (SELECT COUNT(*) FROM hr_leaves WHERE org_id = $1 AND status = 'pending') + (SELECT COUNT(*) FROM hr_requests WHERE org_id = $1 AND status = 'pending') + (SELECT COUNT(*) FROM hr_claims WHERE org_id = $1 AND status = 'pending') AS n`, [orgId]);
    const visits = await queryOne(`SELECT COUNT(*) AS n FROM hr_visits WHERE org_id = $1 AND started_at >= $2 AND started_at < $3`, [orgId, from, to]);
    const alerts = await query(`SELECT e.kind, COUNT(*) AS n FROM hr_track_events e WHERE e.org_id = $1 AND e.at >= $2 AND e.kind IN ('gps_off','permission_off','mock','no_signal','outside_area') GROUP BY e.kind`, [orgId, from]);
    out.staff = { active: Number(staff.n), checked_in_now: Number(inNow.n), came_today: Number(came.n), on_leave: Number(away.n), approvals_waiting: Number(pend.n), visits_today: Number(visits.n),
      tracking_alerts: Object.fromEntries(alerts.map((a: any) => [a.kind, Number(a.n)])) };
  }
  if (has('expense:manage') || has('ops:read')) {
    const { profitFor } = await import('../ops/expenses.js'); const p = await profitFor(orgId, m);
    out.profit = { month: m, income: Number(p.totals.income), costs: Number(p.totals.costs), profit: Number(p.totals.profit), note: 'Month so far, from recorded payments and expenses.' };
  }
  ok(res, out);
}));

// ------------------------------------------------------------------ the records behind each number (click a number, see its list)
type Col = { key: string; label: string; kind?: 'money' | 'datetime' | 'date' | 'text' };
type ListOut = { title: string; columns: Col[]; rows: { cells: Record<string, unknown>; to?: string }[]; link?: string };
const LIST_KEYS = ['payments_today', 'payments_month', 'leads_today', 'followups_today', 'followups_overdue', 'demos_today', 'enrolled_today', 'classes_today',
  'staff_in_now', 'staff_came', 'staff_on_leave', 'staff_not_in', 'staff_active', 'approvals', 'visits_today', 'alerts_today', 'leaves_year'] as const;
/** Which permission each list needs: the same one its number needs on the page. */
const LIST_PERM: Record<typeof LIST_KEYS[number], string[]> = {
  payments_today: ['fee:read'], payments_month: ['fee:read'], leads_today: ['crm:read'], followups_today: ['crm:read'], followups_overdue: ['crm:read'], demos_today: ['crm:read'],
  enrolled_today: ['crm:read'], classes_today: ['attendance:read', 'dashboard:view'], staff_in_now: ['hr:read'], staff_came: ['hr:read'], staff_on_leave: ['hr:read'], staff_not_in: ['hr:read'],
  staff_active: ['hr:read'], approvals: ['hr:read'], visits_today: ['hr:read'], alerts_today: ['hr:read'], leaves_year: ['hr:read'],
};
const MAX = 500;
router.get('/list', requireAnyPerm('dashboard:view', 'fee:read', 'crm:read', 'hr:read', 'attendance:read'), wrap(async (req, res) => {
  const q = parse(z.object({ key: z.enum(LIST_KEYS), filter: z.string().max(20).optional(), year: z.coerce.number().int().min(2000).max(2100).optional() }), req.query);
  const has = (p: string) => req.user!.isSuperAdmin || req.user!.permissions.has(p);
  if (!LIST_PERM[q.key].some(has)) throw forbidden('Your role cannot see this list.');
  const orgId = orgIdOf(req);
  const org = await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]); const tz = org?.timezone || 'Asia/Kolkata';
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()); const m = d.slice(0, 7);
  const from = zonedToUtc(d, '00:00', tz); const to = zonedToUtc(addDays(d, 1), '00:00', tz); const mFrom = zonedToUtc(`${m}-01`, '00:00', tz);
  const person = (r: any) => ({ cells: r, to: r.learner_id ? `/learners/${r.learner_id}` : undefined });
  const staffRow = (r: any) => ({ cells: r, to: `/hrms/employees/${r.user_id}` });
  let out: ListOut;
  switch (q.key) {
    case 'payments_today': case 'payments_month': {
      const rows = await query(`SELECT p.learner_id, l.full_name AS name, (p.amount - p.refunded_amount) AS amount, COALESCE(p.provider, p.method) AS how, p.receipt_no, p.paid_at
         FROM payments p LEFT JOIN learners l ON l.id = p.learner_id WHERE p.org_id = $1 AND p.status <> 'voided' AND p.paid_at >= $2 AND p.paid_at < $3 ORDER BY p.paid_at DESC LIMIT ${MAX}`,
        [orgId, q.key === 'payments_today' ? from : mFrom, to]);
      out = { title: q.key === 'payments_today' ? 'Payments today' : 'Payments this month', link: '/fees', rows: rows.map(person),
        columns: [{ key: 'name', label: 'Learner' }, { key: 'amount', label: 'Amount', kind: 'money' }, { key: 'how', label: 'How' }, { key: 'receipt_no', label: 'Receipt' }, { key: 'paid_at', label: 'When', kind: 'datetime' }] };
      break;
    }
    case 'leads_today': {
      const rows = await query(`SELECT c.learner_id, l.full_name AS name, l.mobile, c.lead_source AS source, c.lead_status AS status, u.full_name AS counsellor, c.created_at
         FROM crm_leads c JOIN learners l ON l.id = c.learner_id LEFT JOIN users u ON u.id = c.counsellor_user_id WHERE c.org_id = $1 AND c.created_at >= $2 AND c.created_at < $3 ORDER BY c.created_at DESC LIMIT ${MAX}`, [orgId, from, to]);
      out = { title: 'New enquiries today', link: '/crm', rows: rows.map(person),
        columns: [{ key: 'name', label: 'Name' }, { key: 'mobile', label: 'Mobile' }, { key: 'source', label: 'Source' }, { key: 'status', label: 'Status' }, { key: 'counsellor', label: 'Counsellor' }, { key: 'created_at', label: 'When', kind: 'datetime' }] };
      break;
    }
    case 'followups_today': case 'followups_overdue': {
      const cond = q.key === 'followups_today' ? 'f.due_at >= $2 AND f.due_at < $3' : 'f.due_at < $2';
      const rows = await query(`SELECT f.learner_id, l.full_name AS name, l.mobile, f.due_at, f.note, u.full_name AS assigned FROM follow_ups f JOIN learners l ON l.id = f.learner_id LEFT JOIN users u ON u.id = f.assigned_to
         WHERE f.org_id = $1 AND f.status = 'open' AND ${cond} ORDER BY f.due_at LIMIT ${MAX}`, q.key === 'followups_today' ? [orgId, from, to] : [orgId, from]);
      out = { title: q.key === 'followups_today' ? 'Follow-ups due today' : 'Overdue follow-ups', link: '/crm/follow-ups', rows: rows.map(person),
        columns: [{ key: 'name', label: 'Name' }, { key: 'mobile', label: 'Mobile' }, { key: 'due_at', label: 'Due', kind: 'datetime' }, { key: 'note', label: 'Note' }, { key: 'assigned', label: 'Assigned to' }] };
      break;
    }
    case 'demos_today': {
      const st = q.filter && ['booked', 'attended', 'no_show'].includes(q.filter) ? q.filter : null;
      const rows = await query(`SELECT b.learner_id, l.full_name AS name, l.mobile, s.title, s.starts_at, b.status FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id LEFT JOIN learners l ON l.id = b.learner_id
         WHERE s.org_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3 AND b.status IN ('booked','attended','no_show') ${st ? 'AND b.status = $4' : ''} ORDER BY s.starts_at LIMIT ${MAX}`, st ? [orgId, from, to, st] : [orgId, from, to]);
      out = { title: `Demo classes today${st ? `: ${st.replace('_', '-')}` : ''}`, link: '/demo', rows: rows.map(person),
        columns: [{ key: 'starts_at', label: 'Time', kind: 'datetime' }, { key: 'title', label: 'Demo' }, { key: 'name', label: 'Child' }, { key: 'mobile', label: 'Mobile' }, { key: 'status', label: 'Status' }] };
      break;
    }
    case 'enrolled_today': {
      const rows = await query(`SELECT e.learner_id, l.full_name AS name, b.name AS batch, e.amount_paise / 100 AS amount, e.paid_at FROM demo_enrolments e JOIN learners l ON l.id = e.learner_id LEFT JOIN batches b ON b.id = e.batch_id
         WHERE e.org_id = $1 AND e.status = 'enrolled' AND e.paid_at >= $2 AND e.paid_at < $3 ORDER BY e.paid_at DESC LIMIT ${MAX}`, [orgId, from, to]);
      out = { title: 'Enrolled today', link: '/demo', rows: rows.map(person),
        columns: [{ key: 'name', label: 'Learner' }, { key: 'batch', label: 'Batch' }, { key: 'amount', label: 'Paid', kind: 'money' }, { key: 'paid_at', label: 'When', kind: 'datetime' }] };
      break;
    }
    case 'classes_today': {
      const st: Record<string, string> = { done: 'completed', live: 'started', cancelled: 'cancelled' }; const f = q.filter ? st[q.filter] : undefined;
      const rows = await query(`SELECT s.batch_id, s.title, b.name AS batch, s.starts_at, s.status FROM class_sessions s LEFT JOIN batches b ON b.id = s.batch_id
         WHERE s.org_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3 ${f ? 'AND s.status = $4' : ''} ORDER BY s.starts_at LIMIT ${MAX}`, f ? [orgId, from, to, f] : [orgId, from, to]);
      out = { title: `Classes today${q.filter ? `: ${q.filter}` : ''}`, link: '/classes', rows: rows.map((r: any) => ({ cells: r, to: r.batch_id ? `/batches/${r.batch_id}` : undefined })),
        columns: [{ key: 'starts_at', label: 'Time', kind: 'datetime' }, { key: 'title', label: 'Class' }, { key: 'batch', label: 'Batch' }, { key: 'status', label: 'Status' }] };
      break;
    }
    case 'staff_in_now': case 'staff_came': case 'staff_on_leave': case 'staff_not_in': case 'staff_active': {
      const base = `SELECT e.user_id, u.full_name AS name, e.employee_code, e.department, e.designation,
          (SELECT MIN(a.check_in_at) FROM hr_attendance a WHERE a.org_id = e.org_id AND a.user_id = e.user_id AND a.work_date = $2) AS first_in,
          (SELECT GROUP_CONCAT(DISTINCT a.kind) FROM hr_attendance a WHERE a.org_id = e.org_id AND a.user_id = e.user_id AND a.work_date = $2) AS kind,
          (SELECT lv.leave_type FROM hr_leaves lv WHERE lv.org_id = e.org_id AND lv.user_id = e.user_id AND lv.status = 'approved' AND $2 BETWEEN lv.from_date AND lv.to_date LIMIT 1) AS leave_type
        FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status = 'active'`;
      const extra: Record<string, string> = {
        staff_in_now: `AND EXISTS (SELECT 1 FROM hr_attendance a WHERE a.org_id = e.org_id AND a.user_id = e.user_id AND a.check_out_at IS NULL)`,
        staff_came: `AND EXISTS (SELECT 1 FROM hr_attendance a WHERE a.org_id = e.org_id AND a.user_id = e.user_id AND a.work_date = $2)`,
        staff_on_leave: `AND EXISTS (SELECT 1 FROM hr_leaves lv WHERE lv.org_id = e.org_id AND lv.user_id = e.user_id AND lv.status = 'approved' AND $2 BETWEEN lv.from_date AND lv.to_date)`,
        staff_not_in: `AND NOT EXISTS (SELECT 1 FROM hr_attendance a WHERE a.org_id = e.org_id AND a.user_id = e.user_id AND a.work_date = $2)
                       AND NOT EXISTS (SELECT 1 FROM hr_leaves lv WHERE lv.org_id = e.org_id AND lv.user_id = e.user_id AND lv.status = 'approved' AND $2 BETWEEN lv.from_date AND lv.to_date)`,
        staff_active: '',
      };
      let sql = `${base} ${extra[q.key]}`;
      // HR dashboard: office or home only
      if (q.key === 'staff_came' && (q.filter === 'office' || q.filter === 'wfh')) sql += q.filter === 'office'
        ? ` AND EXISTS (SELECT 1 FROM hr_attendance a WHERE a.org_id = e.org_id AND a.user_id = e.user_id AND a.work_date = $2 AND a.kind = 'office')`
        : ` AND NOT EXISTS (SELECT 1 FROM hr_attendance a WHERE a.org_id = e.org_id AND a.user_id = e.user_id AND a.work_date = $2 AND a.kind = 'office')`;
      const rows = await query(`${sql} ORDER BY u.full_name LIMIT ${MAX}`, [orgId, d]);
      const titles: Record<string, string> = { staff_in_now: 'Checked in now', staff_came: q.filter === 'office' ? 'In the office today' : q.filter === 'wfh' ? 'Working from home today' : 'Came today',
        staff_on_leave: 'On leave today', staff_not_in: 'Not checked in today (and not on leave)', staff_active: 'Active employees' };
      out = { title: titles[q.key]!, link: '/hrms/attendance', rows: rows.map((r: any) => staffRow({ ...r, kind: r.kind ? String(r.kind).split(',').map((k: string) => (k === 'wfh' ? 'Home' : 'Office')).join(' + ') : null })),
        columns: [{ key: 'name', label: 'Employee' }, { key: 'employee_code', label: 'ID' }, { key: 'department', label: 'Department' }, { key: 'first_in', label: 'First check-in', kind: 'datetime' }, { key: 'kind', label: 'Where' }, { key: 'leave_type', label: 'Leave' }] };
      break;
    }
    case 'approvals': {
      const rows = await query(`SELECT * FROM (
          SELECT l.user_id, u.full_name AS name, 'Leave' AS kind, CONCAT(l.leave_type, ' ', DATE_FORMAT(l.from_date, '%d %b'), IF(l.to_date <> l.from_date, CONCAT(' to ', DATE_FORMAT(l.to_date, '%d %b')), '')) AS detail, l.created_at FROM hr_leaves l JOIN users u ON u.id = l.user_id WHERE l.org_id = $1 AND l.status = 'pending'
          UNION ALL SELECT r.user_id, u.full_name, REPLACE(r.kind, '_', ' '), DATE_FORMAT(r.work_date, '%d %b'), r.created_at FROM hr_requests r JOIN users u ON u.id = r.user_id WHERE r.org_id = $1 AND r.status = 'pending'
          UNION ALL SELECT c.user_id, u.full_name, 'Expense claim', CONCAT('₹', FORMAT(c.amount_paise / 100, 0), ' ', c.category), c.created_at FROM hr_claims c JOIN users u ON u.id = c.user_id WHERE c.org_id = $1 AND c.status = 'pending'
        ) x ORDER BY created_at LIMIT ${MAX}`, [orgId]);
      out = { title: 'Waiting for approval', link: '/hrms/approvals', rows: rows.map((r: any) => ({ cells: r, to: '/hrms/approvals' })),
        columns: [{ key: 'name', label: 'Employee' }, { key: 'kind', label: 'What' }, { key: 'detail', label: 'Details' }, { key: 'created_at', label: 'Asked', kind: 'datetime' }] };
      break;
    }
    case 'visits_today': {
      const rows = await query(`SELECT v.user_id, u.full_name AS name, v.client_name AS place, v.purpose, v.started_at, v.ended_at, v.outcome FROM hr_visits v JOIN users u ON u.id = v.user_id
         WHERE v.org_id = $1 AND v.started_at >= $2 AND v.started_at < $3 ORDER BY v.started_at DESC LIMIT ${MAX}`, [orgId, from, to]);
      out = { title: 'Field visits today', link: '/hrms/tracking', rows: rows.map(staffRow),
        columns: [{ key: 'name', label: 'Employee' }, { key: 'place', label: 'Where' }, { key: 'purpose', label: 'Purpose' }, { key: 'started_at', label: 'Started', kind: 'datetime' }, { key: 'ended_at', label: 'Ended', kind: 'datetime' }, { key: 'outcome', label: 'Outcome' }] };
      break;
    }
    case 'alerts_today': {
      const rows = await query(`SELECT e.user_id, u.full_name AS name, REPLACE(e.kind, '_', ' ') AS kind, e.detail, e.at FROM hr_track_events e JOIN users u ON u.id = e.user_id
         WHERE e.org_id = $1 AND e.at >= $2 AND e.kind IN ('gps_off','permission_off','mock','no_signal','outside_area') ORDER BY e.at DESC LIMIT ${MAX}`, [orgId, from]);
      out = { title: 'Tracking alerts today', link: '/hrms/tracking', rows: rows.map(staffRow),
        columns: [{ key: 'at', label: 'When', kind: 'datetime' }, { key: 'name', label: 'Employee' }, { key: 'kind', label: 'Alert' }, { key: 'detail', label: 'Details' }] };
      break;
    }
    case 'leaves_year': {
      // HR analytics: the leave requests behind "Approved / Waiting / Rejected / Cancelled" for a year
      const y = q.year ?? Number(d.slice(0, 4)); const st = ['approved', 'pending', 'rejected', 'cancelled'].includes(q.filter ?? '') ? q.filter! : 'approved';
      const rows = await query(`SELECT l.user_id, u.full_name AS name, e.department, l.leave_type, l.from_date, l.to_date, l.days, l.reason FROM hr_leaves l JOIN users u ON u.id = l.user_id
         LEFT JOIN hr_employees e ON e.org_id = l.org_id AND e.user_id = l.user_id WHERE l.org_id = $1 AND YEAR(l.from_date) = $2 AND l.status = $3 ORDER BY l.from_date DESC LIMIT ${MAX}`, [orgId, y, st]);
      const label: Record<string, string> = { approved: 'Approved', pending: 'Waiting', rejected: 'Rejected', cancelled: 'Cancelled' };
      out = { title: `${label[st]} leave, ${y}`, link: st === 'pending' ? '/hrms/approvals' : '/hrms/leave-calendar', rows: rows.map(staffRow),
        columns: [{ key: 'name', label: 'Employee' }, { key: 'department', label: 'Department' }, { key: 'leave_type', label: 'Type' }, { key: 'from_date', label: 'From', kind: 'date' }, { key: 'to_date', label: 'To', kind: 'date' }, { key: 'days', label: 'Days' }, { key: 'reason', label: 'Reason' }] };
      break;
    }
    default: throw badRequest('Unknown list.');
  }
  ok(res, { ...out, truncated: out.rows.length >= MAX });
}));

export default router;
