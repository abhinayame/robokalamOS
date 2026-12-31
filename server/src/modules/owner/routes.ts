import { Router } from 'express';
import { query, queryOne } from '../../db/pool.js';
import { ok, wrap } from '../../lib/http.js';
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

export default router;
