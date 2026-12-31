import { exec, query, queryOne, type Db } from '../../db/pool.js';
import { badRequest } from '../../lib/errors.js';
import { BALANCE_TYPES, addDays, allotmentOf, holidaySet, localHM, monthDays, toMin, weekOffs, weekday, workingDates, type HrSettings, type LeaveType } from './common.js';

/** Phase 56: the rules shared by the employee's pages, HR's pages and payroll. */

// ------------------------------------------------------------------ leave
export async function ensureBalances(orgId: string, userId: string, year: number, s: HrSettings, db?: Db) {
  for (const t of BALANCE_TYPES)
    await exec(`INSERT IGNORE INTO hr_leave_balances (org_id, user_id, year, leave_type, allotted) VALUES ($1,$2,$3,$4,$5)`, [orgId, userId, year, t, allotmentOf(s, t)], db);
}
export async function balances(orgId: string, userId: string, year: number, s: HrSettings, db?: Db) {
  await ensureBalances(orgId, userId, year, s, db);
  const rows = await query(`SELECT leave_type, allotted, used FROM hr_leave_balances WHERE org_id = $1 AND user_id = $2 AND year = $3`, [orgId, userId, year], db);
  const pending = await query(`SELECT leave_type, COALESCE(SUM(days),0) AS d FROM hr_leaves WHERE org_id = $1 AND user_id = $2 AND status = 'pending' AND YEAR(from_date) = $3 GROUP BY leave_type`, [orgId, userId, year], db);
  const pend = new Map(pending.map((p: any) => [p.leave_type, Number(p.d)]));
  const out = rows.map((r: any) => ({ leave_type: r.leave_type as LeaveType, allotted: Number(r.allotted), used: Number(r.used), pending: pend.get(r.leave_type) ?? 0,
    left: Math.max(Number(r.allotted) - Number(r.used), 0) }));
  // comp-off: days earned by working on a holiday or week-off, until they expire
  const co = await queryOne(`SELECT COALESCE(SUM(CASE WHEN status = 'available' AND expires_on >= CURDATE() THEN days END),0) AS left_d, COALESCE(SUM(CASE WHEN status = 'used' AND YEAR(worked_on) = $3 THEN days END),0) AS used_d
     FROM hr_comp_offs WHERE org_id = $1 AND user_id = $2`, [orgId, userId, year], db);
  const left = Number(co.left_d); const used = Number(co.used_d);
  if (left || used || pend.get('comp_off')) out.push({ leave_type: 'comp_off', allotted: left + used, used, pending: pend.get('comp_off') ?? 0, left });
  return out;
}
/** How many working days a leave takes for this employee (week-offs and holidays do not count). */
export async function leaveDays(orgId: string, emp: { week_offs: string }, from: string, to: string, halfDay: boolean, db?: Db) {
  if (to < from) throw badRequest('The end date is before the start date.');
  if (halfDay && from !== to) throw badRequest('A half day is for one date only.');
  const dates = workingDates(from, to, weekOffs(emp.week_offs), await holidaySet(orgId, from, to, db));
  if (!dates.length) throw badRequest('Those dates are all week-offs or holidays, so no leave is needed.');
  return { days: halfDay ? 0.5 : dates.length, dates };
}

// ------------------------------------------------------------------ attendance month view
export interface DayView { date: string; status: 'present' | 'wfh' | 'leave' | 'half_leave' | 'half_day' | 'holiday' | 'weekoff' | 'absent' | 'upcoming' | 'untracked'; late: boolean;
  first_in: string | null; last_out: string | null; minutes: number; sessions: number; leave_type: string | null; holiday: string | null; open: boolean;
  /** set when HR chose this day's status on the attendance calendar (it wins over check-ins, leave and holidays) */
  mark: DayMark | null; mark_note: string | null }

/** What HR can set for a day, and the status each one shows as everywhere else (dashboards, exports, payroll). */
export const DAY_MARKS = ['present', 'absent', 'half_day', 'early_leave', 'permission', 'on_duty', 'wfh', 'paid_holiday', 'week_off', 'paid_leave', 'unpaid_leave'] as const;
export type DayMark = typeof DAY_MARKS[number];
const MARK_STATUS: Record<DayMark, DayView['status']> = {
  present: 'present', early_leave: 'present', permission: 'present', on_duty: 'present', wfh: 'wfh', absent: 'absent', half_day: 'half_day',
  paid_holiday: 'holiday', week_off: 'weekoff', paid_leave: 'leave', unpaid_leave: 'leave',
};

export async function monthView(orgId: string, emp: any, month: string, tz: string, todayYmd: string, db?: Db) {
  const days = monthDays(month); const from = days[0]!; const to = days[days.length - 1]!;
  const sessions = await query(`SELECT DATE_FORMAT(work_date, '%Y-%m-%d') AS d, kind, check_in_at, check_out_at, minutes FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND work_date BETWEEN $3 AND $4 ORDER BY check_in_at`,
    [orgId, emp.user_id, from, to], db);
  const leaves = await query(`SELECT leave_type, half_day, DATE_FORMAT(from_date, '%Y-%m-%d') AS f, DATE_FORMAT(to_date, '%Y-%m-%d') AS t FROM hr_leaves WHERE org_id = $1 AND user_id = $2 AND status = 'approved' AND from_date <= $4 AND to_date >= $3`,
    [orgId, emp.user_id, from, to], db);
  const hols = new Map((await query(`SELECT DATE_FORMAT(holiday_on, '%Y-%m-%d') AS d, name, kind FROM hr_holidays WHERE org_id = $1 AND holiday_on BETWEEN $2 AND $3`, [orgId, from, to], db))
    .filter((h: any) => h.kind !== 'optional').map((h: any) => [h.d, h.name]));
  const weekly = weekOffs(emp.week_offs); const defStart = toMin(String(emp.shift_start).slice(0, 5)); const defGrace = Number(emp.grace_minutes ?? 0);
  // Phase 59: a roster entry for the day wins over the person's usual shift and week-offs (no shift on the roster = day off)
  const roster = new Map((await query(`SELECT DATE_FORMAT(r.work_date, '%Y-%m-%d') AS d, r.shift_id, TIME_FORMAT(s.start_time, '%H:%i') AS st, s.grace_minutes FROM hr_roster r LEFT JOIN hr_shifts s ON s.id = r.shift_id
     WHERE r.org_id = $1 AND r.user_id = $2 AND r.work_date BETWEEN $3 AND $4`, [orgId, emp.user_id, from, to], db)).map((r: any) => [r.d, r]));
  const offs = { has: (wd: number, d?: string) => { const r = d ? roster.get(d) : undefined; return r ? !r.shift_id : weekly.has(wd); } };
  const startOf = (d: string) => { const r = roster.get(d); return r?.shift_id && r.st ? { start: toMin(r.st), grace: Number(r.grace_minutes ?? 0) } : { start: defStart, grace: defGrace }; };
  const joined = emp.join_date ? String(emp.join_date instanceof Date ? emp.join_date.toISOString().slice(0, 10) : emp.join_date).slice(0, 10) : null;
  // Days before the person was added to HRMS SJ have no check-ins to go by: they are shown as "before HRMS" and never counted as absent.
  const trackedFrom = emp.created_at ? new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(emp.created_at)) : null;
  const marks = new Map((await query(`SELECT DATE_FORMAT(work_date, '%Y-%m-%d') AS d, mark, note FROM hr_day_marks WHERE org_id = $1 AND user_id = $2 AND work_date BETWEEN $3 AND $4`,
    [orgId, emp.user_id, from, to], db)).map((m: any) => [m.d, m]));
  const out: DayView[] = [];
  for (const d of days) {
    const ss = sessions.filter((s: any) => s.d === d);
    const lv = leaves.find((l: any) => d >= l.f && d <= l.t);
    const v: DayView = { date: d, status: 'absent', late: false, first_in: null, last_out: null, minutes: 0, sessions: ss.length, leave_type: lv?.leave_type ?? null, holiday: hols.get(d) ?? null, open: false, mark: null, mark_note: null };
    if (ss.length) {
      v.first_in = localHM(ss[0].check_in_at, tz); const outs = ss.filter((s: any) => s.check_out_at); v.last_out = outs.length ? localHM(outs[outs.length - 1].check_out_at, tz) : null;
      v.minutes = ss.reduce((a: number, s: any) => a + Number(s.minutes ?? 0), 0); v.open = ss.some((s: any) => !s.check_out_at);
      const office = ss.find((s: any) => s.kind === 'office');
      v.status = office ? 'present' : 'wfh';
      const firstOffice = office ? localHM(office.check_in_at, tz) : null;
      const sh = startOf(d); v.late = !!firstOffice && toMin(firstOffice) > sh.start + sh.grace && !hols.has(d) && !offs.has(weekday(d), d);
    } else if (lv) v.status = lv.half_day ? 'half_leave' : 'leave';
    else if (hols.has(d)) v.status = 'holiday';
    else if (offs.has(weekday(d), d)) v.status = 'weekoff';
    else if (d > todayYmd || (joined && d < joined)) v.status = 'upcoming';
    else if (trackedFrom && d < trackedFrom) v.status = 'untracked';
    const m = marks.get(d);
    if (m && (DAY_MARKS as readonly string[]).includes(m.mark)) {
      const mk = m.mark as DayMark; v.mark = mk; v.mark_note = m.note ?? null; v.status = MARK_STATUS[mk];
      if (v.status !== 'present') v.late = false;
      v.leave_type = mk === 'unpaid_leave' ? 'unpaid' : mk === 'paid_leave' ? (lv && lv.leave_type !== 'unpaid' ? lv.leave_type : null) : null;
      if (mk === 'paid_holiday' && !v.holiday) v.holiday = 'Paid holiday';
    }
    out.push(v);
  }
  const working = out.filter((x) => !hols.has(x.date) && !offs.has(weekday(x.date), x.date) && !(joined && x.date < joined));
  const totals = {
    working_days: working.length,
    present: out.filter((x) => x.status === 'present').length, wfh: out.filter((x) => x.status === 'wfh').length,
    leave: out.filter((x) => x.status === 'leave').length + out.filter((x) => x.status === 'half_leave').length * 0.5 + out.filter((x) => x.sessions && x.leave_type).length * 0.5,
    absent: out.filter((x) => x.status === 'absent').length, half_day: out.filter((x) => x.status === 'half_day').length, late: out.filter((x) => x.late).length,
    early_leave: out.filter((x) => x.mark === 'early_leave' || x.mark === 'permission').length, marked: out.filter((x) => x.mark).length,
    minutes: out.reduce((a, x) => a + x.minutes, 0), upcoming: working.filter((x) => x.status === 'upcoming').length, untracked: working.filter((x) => x.status === 'untracked').length,
  };
  return { days: out, totals };
}

/** Days for payroll from the month view: worked, paid leave, unpaid (loss of pay). Days still to come in the current month are not loss of pay. */
export async function payDays(orgId: string, emp: any, month: string, tz: string, todayYmd: string, db?: Db) {
  const { days, totals } = await monthView(orgId, emp, month, tz, todayYmd, db);
  let present = 0; let paidLeave = 0; let lop = 0; let untracked = 0; let upcoming = totals.upcoming;
  for (const d of days) {
    if (d.mark) {      // HR's choice for the day decides its pay
      if (['present', 'early_leave', 'permission', 'on_duty', 'wfh'].includes(d.mark)) present += 1;
      else if (d.mark === 'half_day') { present += 0.5; lop += 0.5; }
      else if (d.mark === 'absent' || d.mark === 'unpaid_leave') lop += 1;
      else if (d.mark === 'paid_leave') paidLeave += 1;
      continue;
    }
    if (d.status === 'holiday' || d.status === 'weekoff' || d.status === 'upcoming') continue;
    if (d.status === 'untracked') { present += 1; untracked += 1; continue; }        // before HRMS SJ: paid as worked
    if (d.status === 'absent' && d.date === todayYmd) { upcoming += 1; continue; }      // today is not over yet
    const unpaid = d.leave_type === 'unpaid';
    if (d.sessions) { if (d.leave_type) { present += 0.5; if (unpaid) lop += 0.5; else paidLeave += 0.5; } else present += 1; }
    else if (d.status === 'leave') { if (unpaid) lop += 1; else paidLeave += 1; }
    else if (d.status === 'half_leave') { if (unpaid) lop += 1; else { paidLeave += 0.5; lop += 0.5; } }
    else if (d.status === 'absent') lop += 1;
  }
  return { working_days: totals.working_days, present_days: present, paid_leave_days: paidLeave, lop_days: lop, upcoming, untracked };
}

// ------------------------------------------------------------------ recognition wallet
export async function wallet(orgId: string, userId: string, month: string, s: HrSettings, db?: Db) {
  await exec(`INSERT IGNORE INTO hr_wallets (org_id, user_id, balance, allowance_month, allowance_left) VALUES ($1,$2,0,$3,$4)`, [orgId, userId, month, s.recognition_allowance], db);
  await exec(`UPDATE hr_wallets SET allowance_month = $3, allowance_left = $4 WHERE org_id = $1 AND user_id = $2 AND allowance_month <> $3`, [orgId, userId, month, s.recognition_allowance], db);
  const w = await queryOne(`SELECT balance, allowance_left, allowance_month FROM hr_wallets WHERE org_id = $1 AND user_id = $2`, [orgId, userId], db);
  return { balance: Number(w.balance), allowance_left: Number(w.allowance_left), month: w.allowance_month as string };
}
export const nextDay = addDays;

// ------------------------------------------------------------------ comp-off credits
export async function compOffLeft(orgId: string, userId: string, db?: Db) {
  return Number((await queryOne(`SELECT COALESCE(SUM(days),0) AS d FROM hr_comp_offs WHERE org_id = $1 AND user_id = $2 AND status = 'available' AND expires_on >= CURDATE()`, [orgId, userId], db)).d);
}
/** Use the oldest credits that have not expired for an approved comp-off leave (a credit is split when only part of it is needed). */
export async function useCompOff(orgId: string, userId: string, leaveId: string, days: number, db: Db) {
  const credits = await query(`SELECT id, days, worked_on, expires_on, request_id FROM hr_comp_offs WHERE org_id = $1 AND user_id = $2 AND status = 'available' AND expires_on >= CURDATE() ORDER BY expires_on, created_at FOR UPDATE`, [orgId, userId], db);
  const left = credits.reduce((a: number, c: any) => a + Number(c.days), 0);
  if (left < days) throw badRequest(`Only ${left} comp-off day(s) left.`);
  let need = days;
  for (const c of credits) {
    if (need <= 0) break;
    const d = Number(c.days);
    if (d <= need) { await exec(`UPDATE hr_comp_offs SET status = 'used', leave_id = $2 WHERE id = $1`, [c.id, leaveId], db); need -= d; }
    else {
      await exec(`UPDATE hr_comp_offs SET days = $2 WHERE id = $1`, [c.id, d - need], db);
      await exec(`INSERT INTO hr_comp_offs (id, org_id, user_id, request_id, worked_on, days, expires_on, status, leave_id) SELECT UUID(), org_id, user_id, request_id, worked_on, $2, expires_on, 'used', $3 FROM hr_comp_offs WHERE id = $1`, [c.id, need, leaveId], db);
      need = 0;
    }
  }
}
/** Give comp-off credits back when an approved comp-off leave is cancelled. */
export async function returnCompOff(leaveId: string, db: Db) {
  await exec(`UPDATE hr_comp_offs SET status = 'available', leave_id = NULL WHERE leave_id = $1`, [leaveId], db);
}
