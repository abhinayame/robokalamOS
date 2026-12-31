import { beforeAll, describe, expect, it } from 'vitest';
import { exec, queryOne } from '../src/db/pool.js';
import { todayIn } from '../src/modules/fees/money.js';
import { payDays } from '../src/modules/hr/logic.js';
import { PASSWORD, buildWorld, client, login, uniq, type World } from './helpers.js';

/** The monthly attendance calendar: HR sets a day's status; it wins over the automatic one and decides pay. */
let w: World; let hr: ReturnType<typeof client>; let t1: ReturnType<typeof client>; let month = ''; let days = 0;
const t1Id = () => w.teachers.t1.id;

beforeAll(async () => {
  w = await buildWorld();
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Asha HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  hr = client(await login(email)); t1 = client(await login(w.teachers.t1.email));
  for (const u of [w.teachers.t1.id, w.teachers.t2.id]) {
    const a = await hr.post('/api/hr/employees', { user_id: u, department: 'Training', week_offs: [], join_date: '2024-01-01', basic: 30000 });
    if (a.status !== 201) throw new Error(JSON.stringify(a.body));
  }
  // tracked since long ago, so last month's days without check-ins are absent (not "before HRMS")
  await exec(`UPDATE hr_employees SET created_at = '2024-01-01 00:00:00' WHERE org_id = $1`, [w.orgId]);
  const t = todayIn('Asia/Kolkata'); const d = new Date(`${t.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1);
  month = d.toISOString().slice(0, 7); days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
});
const day = (n: number) => `${month}-${String(n).padStart(2, '0')}`;

describe('attendance calendar', () => {
  it('shows everyone × every day with the automatic status', async () => {
    const r = await hr.get(`/api/hr/attendance/grid?month=${month}`);
    expect(r.status).toBe(200);
    const row = r.body.data.rows.find((x: any) => x.user_id === t1Id());
    expect(row.days).toHaveLength(days);
    expect(row.days[0]).toMatchObject({ status: 'absent', mark: null });
    expect(r.body.data.marks).toContain('early_leave');
  });

  it('HR marks days; the mark wins, the employee is told, and it is audited', async () => {
    const set = async (n: number, mark: string | null, note?: string) => hr.put('/api/hr/attendance/marks', { user_ids: [t1Id()], dates: [day(n)], mark, note });
    expect((await set(1, 'present')).status).toBe(200);
    expect((await set(2, 'half_day')).status).toBe(200);
    expect((await set(3, 'paid_leave')).status).toBe(200);
    expect((await set(4, 'paid_holiday', 'Office closed')).status).toBe(200);
    expect((await set(5, 'unpaid_leave')).status).toBe(200);
    expect((await set(6, 'early_leave', 'Left at 3 pm')).status).toBe(200);
    const row = (await hr.get(`/api/hr/attendance/grid?month=${month}`)).body.data.rows.find((x: any) => x.user_id === t1Id());
    expect(row.days.slice(0, 6).map((x: any) => [x.status, x.mark])).toEqual([
      ['present', 'present'], ['half_day', 'half_day'], ['leave', 'paid_leave'], ['holiday', 'paid_holiday'], ['leave', 'unpaid_leave'], ['present', 'early_leave']]);
    expect(row.days[3].holiday).toBe('Paid holiday'); expect(row.days[5].mark_note).toBe('Left at 3 pm');
    expect(row.totals).toMatchObject({ present: 2, half_day: 1, early_leave: 1, marked: 6 });
    expect(await queryOne(`SELECT 1 AS x FROM notifications WHERE user_id = $1 AND title = 'Attendance updated by HR'`, [t1Id()])).toBeTruthy();
    expect(await queryOne(`SELECT 1 AS x FROM audit_logs WHERE org_id = $1 AND action = 'hr.attendance_marked'`, [w.orgId])).toBeTruthy();
    // the employee sees it on their own calendar
    const mine = (await t1.get(`/api/hr/me/attendance?month=${month}`)).body.data;
    expect(mine.days[5]).toMatchObject({ mark: 'early_leave', mark_note: 'Left at 3 pm' });
  });

  it('pay follows the marks: half day is half loss of pay, paid leave and paid holiday are paid, unpaid leave is not', async () => {
    const e = await queryOne(`SELECT * FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [w.orgId, t1Id()]);
    const p = await payDays(w.orgId, e, month, 'Asia/Kolkata', todayIn('Asia/Kolkata'));
    // all other days have no check-in, so they are absent (loss of pay)
    expect(p).toMatchObject({ present_days: 2.5, paid_leave_days: 1, lop_days: days - 4.5 });
  });

  it('"back to automatic" removes the mark; a whole day column can be set for many people at once', async () => {
    expect((await hr.put('/api/hr/attendance/marks', { user_ids: [t1Id()], dates: [day(1)], mark: null })).body.data.changed).toBe(1);
    const bulk = await hr.put('/api/hr/attendance/marks', { user_ids: [t1Id(), w.teachers.t2.id], dates: [day(10), day(11)], mark: 'paid_holiday', note: 'Festival' });
    expect(bulk.body.data).toMatchObject({ cells: 4, changed: 4 });
    const rows = (await hr.get(`/api/hr/attendance/grid?month=${month}`)).body.data.rows;
    for (const r of rows.filter((x: any) => [t1Id(), w.teachers.t2.id].includes(x.user_id))) expect(r.days[9].mark).toBe('paid_holiday');
    expect(rows.find((x: any) => x.user_id === t1Id()).days[0]).toMatchObject({ status: 'absent', mark: null });
  });

  it('a day column that includes someone who joined later skips their days instead of refusing', async () => {
    await exec(`UPDATE hr_employees SET join_date = $3 WHERE org_id = $1 AND user_id = $2`, [w.orgId, w.teachers.t2.id, day(15)]);
    const r = await hr.put('/api/hr/attendance/marks', { user_ids: [t1Id(), w.teachers.t2.id], dates: [day(12)], mark: 'present' });
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ cells: 1, skipped_before_joining: 1 });
    expect((await hr.put('/api/hr/attendance/marks', { user_ids: [w.teachers.t2.id], dates: [day(12)], mark: 'present' })).status).toBe(400);
  });
  it('days of a paid month, days before joining, unknown statuses and people without HR rights are refused', async () => {
    expect((await hr.put('/api/hr/attendance/marks', { user_ids: [t1Id()], dates: ['2023-12-31'], mark: 'present' })).status).toBe(400);
    expect((await hr.put('/api/hr/attendance/marks', { user_ids: [t1Id()], dates: [day(7)], mark: 'party' })).status).toBe(400);
    expect((await t1.put('/api/hr/attendance/marks', { user_ids: [t1Id()], dates: [day(7)], mark: 'present' })).status).toBe(403);
    expect((await t1.get(`/api/hr/attendance/grid?month=${month}`)).status).toBe(403);
    await exec(`INSERT INTO hr_payroll (id, org_id, user_id, pay_month, basic_paise, hra_paise, allowances_paise, gross_paise, pf_paise, tds_paise, lop_paise, working_days, present_days, paid_leave_days, lop_days, net_paise, generated_by, status)
      VALUES (UUID(), $1, $2, $3, 0,0,0,0,0,0,0,0,0,0,0,0, $2, 'paid')`, [w.orgId, t1Id(), month]);
    const r = await hr.put('/api/hr/attendance/marks', { user_ids: [t1Id()], dates: [day(8)], mark: 'present' });
    expect(r.status).toBe(409); expect(r.body.error.message).toMatch(/already paid/);
    expect((await hr.get(`/api/hr/attendance/grid?month=${month}`)).body.data.rows.find((x: any) => x.user_id === t1Id()).locked).toBe(true);
  });
});
