import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { exec, queryOne } from '../src/db/pool.js';
import { pfPaise, yearlyTaxPaise, DEFAULT_SLABS } from '../src/modules/hr/common.js';
import { todayIn } from '../src/modules/fees/money.js';
import { PASSWORD, app, buildWorld, client, login, uniq, type World } from './helpers.js';

/** Phase 56: HRMS SJ: employees from existing staff, attendance, requests, leave, documents, tasks, payroll, recognition, analytics. */
let w: World; let other: World;
let hr: ReturnType<typeof client>; let hrId = '';
let t1: ReturnType<typeof client>; let t2: ReturnType<typeof client>;
let today = '';
const ymdAdd = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const nextWorkday = (from: string) => { let d = ymdAdd(from, 1); while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = ymdAdd(d, 1); return d; };

beforeAll(async () => {
  w = await buildWorld(); other = await buildWorld();
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Priya HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); hrId = r.body.data.id;
  hr = client(await login(email)); t1 = client(await login(w.teachers.t1.email)); t2 = client(await login(w.teachers.t2.email));
  today = todayIn('Asia/Kolkata');
});

describe('roles and permissions', () => {
  it('an hr_manager can open HR pages; a teacher only their own', async () => {
    expect((await hr.get('/api/hr/dashboard')).status).toBe(200);
    expect((await t1.get('/api/hr/dashboard')).status).toBe(403);
    expect((await t1.get('/api/hr/employees')).status).toBe(403);
    const me = await t1.get('/api/hr/me'); expect(me.status).toBe(200); expect(me.body.data.employee).toBeNull();
    expect((await t1.post('/api/hr/me/check-in', {})).body.error.message).toMatch(/HR has not added you/);
  });
});

describe('employees', () => {
  it('lists staff without a profile and adds them (no new login, auto employee ID)', async () => {
    const s = await hr.get('/api/hr/staff-without-profile'); expect(s.status).toBe(200);
    const ids = s.body.data.map((u: any) => u.id); expect(ids).toContain(w.teachers.t1.id); expect(ids).toContain(hrId);
    const before = await queryOne(`SELECT COUNT(*) AS n FROM users WHERE org_id = $1`, [w.orgId]);
    const a = await hr.post('/api/hr/employees', { user_id: w.teachers.t1.id, department: 'Teaching', designation: 'Robotics trainer', join_date: '2025-01-06', basic: 30000, hra: 12000, allowances: 3000, week_offs: [0, 6] });
    expect(a.status).toBe(201); expect(a.body.data.employee_code).toMatch(/^EMP-\d{4}-\d{3}$/);
    expect((await hr.post('/api/hr/employees', { user_id: w.teachers.t1.id })).status).toBe(409);
    const b = await hr.post('/api/hr/employees', { user_id: w.teachers.t2.id, department: 'Teaching', basic: 20000, reporting_manager_id: w.teachers.t1.id, employee_code: 'T-002' });
    expect(b.status).toBe(201);
    expect((await hr.post('/api/hr/employees', { user_id: hrId, employee_code: 'T-002' })).status).toBe(409);
    expect((await hr.post('/api/hr/employees', { user_id: other.teachers.t1.id })).status).toBe(404);   // another organization's staff
    const after = await queryOne(`SELECT COUNT(*) AS n FROM users WHERE org_id = $1`, [w.orgId]); expect(Number(after.n)).toBe(Number(before.n));
    const l = await hr.get('/api/hr/employees'); expect(l.body.data.map((e: any) => e.full_name).sort()).toEqual(['Teacher t1', 'Teacher t2']);
    expect((await other.admin.get('/api/hr/employees')).body.data).toEqual([]);
    const n = await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND kind = 'hr'`, [w.teachers.t1.id]); expect(Number(n.n)).toBeGreaterThan(0);
  });
  it('the employee edits only contact details; HR edits salary and the change lands on the timeline', async () => {
    expect((await t1.put('/api/hr/me', { phone: '9000000001', address: 'Hyderabad' })).status).toBe(200);
    const e = (await hr.get(`/api/hr/employees/${w.teachers.t1.id}`)).body.data;
    expect(e.employee.phone).toBe('9000000001'); expect(e.employee.pay.basic).toBe(30000);
    const u = await hr.put(`/api/hr/employees/${w.teachers.t1.id}`, { ...e.employee, ...e.employee.shift, shift_name: 'General', shift_start: '09:00', shift_end: '18:00', week_offs: [0, 6], basic: 32000, hra: 12000, allowances: 3000, pf_applicable: true, employee_code: e.employee.employee_code, reporting_manager_id: null, join_date: '2025-01-06' });
    expect(u.status).toBe(200);
    const after = (await hr.get(`/api/hr/employees/${w.teachers.t1.id}`)).body.data;
    expect(after.employee.pay.basic).toBe(32000); expect(after.activity[0]).toMatchObject({ action: 'employee_updated', detail: 'Changed: salary' });
    expect((await t1.put(`/api/hr/employees/${w.teachers.t1.id}`, { basic: 99999 })).status).toBe(403);
  });
});

describe('attendance', () => {
  it('checks in and out, refuses a second check-in, shows on the HR board', async () => {
    const i = await t1.post('/api/hr/me/check-in', { kind: 'office' }); expect(i.status).toBe(201);
    expect((await t1.post('/api/hr/me/check-in', { kind: 'office' })).body.error.code).toBe('ALREADY_IN');
    await exec(`UPDATE hr_attendance SET check_in_at = NOW(3) - INTERVAL 95 MINUTE WHERE id = $1`, [i.body.data.id]);
    const o = await t1.post('/api/hr/me/check-out'); expect(o.status).toBe(200); expect(o.body.data.minutes).toBeGreaterThanOrEqual(94);
    expect((await t1.post('/api/hr/me/check-out')).body.error.code).toBe('NOT_IN');
    const home = (await t1.get('/api/hr/me/home')).body.data; expect(home.sessions).toHaveLength(1);
    const board = (await hr.get(`/api/hr/attendance/daily?date=${today}`)).body.data;
    const row = board.rows.find((r: any) => r.user_id === w.teachers.t1.id);
    if (![0, 6].includes(new Date(`${today}T00:00:00Z`).getUTCDay())) expect(row.status).toBe('present');
    expect(row.minutes).toBeGreaterThanOrEqual(94);
  });
  it('WFH needs approval when HR turns that on', async () => {
    const s = (await hr.get('/api/hr/settings')).body.data;
    expect((await hr.put('/api/hr/settings', { ...s, wfh_needs_approval: true })).status).toBe(200);
    expect((await t2.post('/api/hr/me/check-in', { kind: 'wfh' })).body.error.code).toBe('WFH_NOT_APPROVED');
    const r = await t2.post('/api/hr/me/requests', { kind: 'wfh', work_date: today, reason: 'Plumber visit' }); expect(r.status).toBe(201);
    expect((await t2.post('/api/hr/me/requests', { kind: 'wfh', work_date: today, reason: 'again' })).status).toBe(409);
    expect((await t2.post(`/api/hr/requests/${r.body.data.id}/decide`, { decision: 'approved' })).status).toBe(403);
    expect((await hr.post(`/api/hr/requests/${r.body.data.id}/decide`, { decision: 'approved' })).status).toBe(200);
    expect((await hr.post(`/api/hr/requests/${r.body.data.id}/decide`, { decision: 'approved' })).status).toBe(409);
    expect((await t2.post('/api/hr/me/check-in', { kind: 'wfh' })).status).toBe(201);
    expect((await t2.post('/api/hr/me/check-out')).status).toBe(200);
  });
  it('an approved correction replaces the day with the corrected times', async () => {
    const d = ymdAdd(today, -1);
    const r = await t1.post('/api/hr/me/requests', { kind: 'regularization', work_date: d, check_in: '09:10', check_out: '18:05', reason: 'Forgot to check in' });
    expect(r.status).toBe(201);
    expect((await t1.post('/api/hr/me/requests', { kind: 'regularization', work_date: d, check_in: '18:00', check_out: '09:00', reason: 'bad times' })).status).toBe(400);
    expect((await hr.post(`/api/hr/requests/${r.body.data.id}/decide`, { decision: 'approved', note: 'OK' })).status).toBe(200);
    const s = (await hr.get(`/api/hr/attendance/sessions/${w.teachers.t1.id}?date=${d}`)).body.data;
    expect(s).toHaveLength(1); expect(s[0]).toMatchObject({ source: 'regularized', minutes: 535 });
  });
});

describe('leave', () => {
  let leaveId = ''; let leaveYear = '';
  it('counts only working days, checks the balance, and HR approval uses it up', async () => {
    const from = nextWorkday(ymdAdd(today, 14)); let to = from; for (let i = 0; i < 2; i++) to = nextWorkday(to);   // three working days, maybe over a weekend
    const p = await t1.post('/api/hr/me/leaves/preview', { leave_type: 'casual', from_date: from, to_date: to }); expect(p.body.data.days).toBe(3);
    expect((await t1.post('/api/hr/me/leaves', { leave_type: 'casual', from_date: from, to_date: ymdAdd(from, 60), reason: 'Long trip' })).status).toBe(400);   // > 8 casual days
    const a = await t1.post('/api/hr/me/leaves', { leave_type: 'casual', from_date: from, to_date: to, reason: 'Family function' });
    expect(a.status).toBe(201); expect(a.body.data.days).toBe(3); leaveId = a.body.data.id;
    expect((await t1.post('/api/hr/me/leaves', { leave_type: 'sick', from_date: from, to_date: from, reason: 'overlap' })).body.error.code).toBe('OVERLAP');
    const q = (await hr.get('/api/hr/approvals')).body.data.leaves; expect(q.map((l: any) => l.id)).toContain(leaveId);
    expect((await hr.post(`/api/hr/leaves/${leaveId}/decide`, { decision: 'approved' })).status).toBe(200);
    leaveYear = from.slice(0, 4);
    const bal = (await t1.get(`/api/hr/me/leaves?year=${leaveYear}`)).body.data.balances.find((b: any) => b.leave_type === 'casual');
    expect(bal).toMatchObject({ allotted: 8, used: 3, left: 5 });
  });
  it('cancelling an upcoming approved leave gives the days back', async () => {
    expect((await t1.post(`/api/hr/me/leaves/${leaveId}/cancel`)).status).toBe(200);
    const bal = (await t1.get(`/api/hr/me/leaves?year=${leaveYear}`)).body.data.balances.find((b: any) => b.leave_type === 'casual');
    expect(bal.used).toBe(0);
    expect((await t2.post(`/api/hr/me/leaves/${leaveId}/cancel`)).status).toBe(404);
  });
  it('a holiday is not counted as leave', async () => {
    const d = nextWorkday(ymdAdd(today, 40));
    expect((await hr.post('/api/hr/holidays', { date: d, name: 'Test festival', kind: 'festival' })).status).toBe(201);
    expect((await hr.post('/api/hr/holidays', { date: d, name: 'Dup' })).status).toBe(409);
    const r = await t1.post('/api/hr/me/leaves/preview', { leave_type: 'casual', from_date: d, to_date: d });
    expect(r.status).toBe(400);
    expect((await t1.get(`/api/hr/me/holidays?year=${d.slice(0, 4)}`)).body.data.map((h: any) => h.name)).toContain('Test festival');
  });
});

describe('documents', () => {
  it('the employee uploads a file; HR issues a requested letter; others cannot download', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    const tok1 = await login(w.teachers.t1.email);
    const up = await request(app).post('/api/hr/me/documents?name=pan.pdf&category=PAN%20card').set('Authorization', `Bearer ${tok1}`).set('Content-Type', 'application/octet-stream').send(pdf);
    expect(up.status).toBe(201);
    const t2tok = await login(w.teachers.t2.email);
    expect((await request(app).get(`/api/hr/files/${up.body.data.file_id}`).set('Authorization', `Bearer ${t2tok}`)).status).toBe(403);
    const own = await request(app).get(`/api/hr/files/${up.body.data.file_id}`).set('Authorization', `Bearer ${tok1}`); expect(own.status).toBe(200);
    const rq = await t1.post('/api/hr/me/doc-requests', { doc_type: 'Salary certificate', reason: 'Bank loan' }); expect(rq.status).toBe(201);
    expect((await t1.post('/api/hr/me/doc-requests', { doc_type: 'Salary certificate' })).status).toBe(409);
    const hrTok = await login((await queryOne(`SELECT email FROM users WHERE id = $1`, [hrId])).email);
    const iss = await request(app).post(`/api/hr/doc-requests/${rq.body.data.id}/issue?name=salary.pdf`).set('Authorization', `Bearer ${hrTok}`).set('Content-Type', 'application/octet-stream').send(pdf);
    expect(iss.status).toBe(200);
    const mine = (await t1.get('/api/hr/me/documents')).body.data;
    expect(mine.requests[0]).toMatchObject({ status: 'issued', file_name: 'salary.pdf' }); expect(mine.uploads).toHaveLength(2);
  });
});

describe('tasks and announcements', () => {
  it('HR assigns a task; the employee logs time and finishes it', async () => {
    const a = await hr.post('/api/hr/tasks', { user_ids: [w.teachers.t1.id], title: 'Prepare Arduino kit list', due_date: ymdAdd(today, 3), priority: 'high' });
    expect(a.status).toBe(201);
    const mine = (await t1.get('/api/hr/me/tasks')).body.data.tasks; const t = mine.find((x: any) => x.title === 'Prepare Arduino kit list'); expect(t.assigned_by_name).toBe('Priya HR');
    expect((await t1.post('/api/hr/me/time-logs', { task_id: t.id, work_date: today, minutes: 90 })).status).toBe(201);
    expect((await t2.patch(`/api/hr/me/tasks/${t.id}`, { status: 'completed' })).status).toBe(404);
    expect((await t1.patch(`/api/hr/me/tasks/${t.id}`, { status: 'completed' })).status).toBe(200);
    const hrView = (await hr.get(`/api/hr/tasks?user_id=${w.teachers.t1.id}&status=all`)).body.data.find((x: any) => x.id === t.id);
    expect(hrView).toMatchObject({ status: 'completed', minutes_logged: 90 });
  });
  it('an announcement for one department reaches only that department', async () => {
    await hr.put(`/api/hr/employees/${w.teachers.t2.id}`, { department: 'Sales', basic: 20000, employee_code: 'T-002' });
    const r = await hr.post('/api/hr/announcements', { title: 'Sales meet', message: 'Friday 4pm', department: 'Sales' }); expect(r.body.data.recipients).toBe(1);
    expect((await t2.get('/api/hr/me/announcements')).body.data.map((a: any) => a.title)).toContain('Sales meet');
    expect((await t1.get('/api/hr/me/announcements')).body.data.map((a: any) => a.title)).not.toContain('Sales meet');
  });
});

describe('payroll', () => {
  it('estimates tax and PF from the settings', () => {
    const s = { tds_slabs: DEFAULT_SLABS, tds_rebate_upto_paise: 120000000, tds_standard_deduction_paise: 7500000 };
    expect(yearlyTaxPaise(12_00_000_00, s)).toBe(0);                                   // ₹12L: under the rebate after the standard deduction
    expect(yearlyTaxPaise(18_00_000_00, s)).toBe(Math.round((20000 + 40000 + 60000 + 25000) * 104));   // ₹18L - 75k = 17.25L taxable: 5% + 10% + 15% + 20% of 1.25L, plus 4% cess
    expect(pfPaise(3000000, { pf_percent: 12, pf_wage_cap_paise: 1500000 })).toBe(180000);   // capped at ₹15,000 basic
    expect(pfPaise(1000000, { pf_percent: 12, pf_wage_cap_paise: null })).toBe(120000);
  });
  it('HR prepares, sends; only an admin marks paid; the employee then sees the payslip', async () => {
    const month = today.slice(0, 7);
    const g = await hr.post('/api/hr/payroll/generate', { month }); expect(g.status).toBe(200); expect(g.body.data.made).toBe(2);
    expect((await hr.post('/api/hr/payroll/generate', { month: ymdAdd(today, 40).slice(0, 7) })).status).toBe(400);
    const v = (await hr.get(`/api/hr/payroll?month=${month}`)).body.data; const row = v.rows.find((r: any) => r.user_id === w.teachers.t1.id);
    expect(row.gross).toBe(47000); expect(row.status).toBe('draft');
    // days not worked and not on leave are loss of pay; PF is 12% of the basic actually earned, capped at ₹15,000
    // loss of pay is never more than the days not worked and not on leave (days still ahead in the month are not loss of pay)
    expect(row.lop_days).toBeLessThanOrEqual(row.working_days - row.present_days - row.paid_leave_days);
    expect(row.lop_days).toBe(0);   // added to HRMS SJ today: earlier days are not counted as absent, today she checked in
    expect(row.lop).toBeCloseTo(Math.round((4700000 / row.working_days) * row.lop_days) / 100, 2);
    expect(row.pf).toBeCloseTo(Math.round(Math.min(Math.round(3200000 * (row.working_days - row.lop_days) / row.working_days), 1500000) * 0.12) / 100, 2);
    expect(row.net).toBeCloseTo(row.gross - row.pf - row.tds - row.lop - row.other_deduction, 2);
    const adj = await hr.patch(`/api/hr/payroll/${row.id}`, { other_deduction: 500, lop_days: 0, note: 'Advance' }); expect(adj.status).toBe(200);
    expect((await t1.get(`/api/hr/me/payslips/${month}`)).status).toBe(404);
    expect((await hr.post('/api/hr/payroll/submit', { ids: v.rows.map((r: any) => r.id) })).body.data.submitted).toBe(2);
    expect((await hr.patch(`/api/hr/payroll/${row.id}`, { other_deduction: 0 })).status).toBe(409);
    expect((await hr.post('/api/hr/payroll/mark-paid', { ids: [row.id], payment_ref: 'UTR123' })).status).toBe(403);   // HR cannot confirm its own payroll
    expect((await w.admin.post('/api/hr/payroll/mark-paid', { ids: [row.id], payment_ref: 'UTR123' })).body.data.paid).toBe(1);
    const slip = await t1.get(`/api/hr/me/payslips/${month}`); expect(slip.status).toBe(200);
    expect(slip.body.data.net).toBeCloseTo(Math.max(row.gross - Math.round((4700000 / row.working_days) * 0) / 100 - row.pf - row.tds - 500, 0), 2);
    expect(slip.body.data).toMatchObject({ payment_ref: 'UTR123', earnings: { gross: 47000 } });
    expect((await t2.get(`/api/hr/me/payslips/${month}`)).status).toBe(404);   // t2's row is sent but not paid yet
    const csv = await request(app).get(`/api/hr/payroll/export.csv?month=${month}`).set('Authorization', `Bearer ${await login(w.adminEmail)}`);
    expect(csv.status).toBe(200); expect(csv.text.split('\n')[0]).toMatch(/^employee_code,full_name/);
  });
});

describe('recognition', () => {
  it('limits, self-recognition, approval above the threshold, rewards', async () => {
    expect((await t1.post('/api/hr/me/recognition', { receiver_id: w.teachers.t1.id, reason: 'Myself!', points: 5 })).status).toBe(400);
    const a = await t1.post('/api/hr/me/recognition', { receiver_id: w.teachers.t2.id, reason: 'Covered my class on Monday', points: 20, value_tag: 'Teamwork' });
    expect(a.status).toBe(201); expect(a.body.data.status).toBe('approved');
    expect((await t1.post('/api/hr/me/recognition', { receiver_id: w.teachers.t2.id, reason: 'Another great job', points: 5 })).body.error.code).toBe('TOO_SOON');
    const big = await t2.post('/api/hr/me/recognition', { receiver_id: w.teachers.t1.id, reason: 'Ran the whole robotics fair', points: 60 });
    expect(big.body.data.status).toBe('pending');
    expect((await t2.post('/api/hr/me/recognition', { receiver_id: w.teachers.t1.id, reason: 'x'.repeat(10), points: 500 })).status).toBe(409);   // same colleague within 7 days
    expect((await hr.post(`/api/hr/recognition/${big.body.data.id}/decide`, { decision: 'rejected' })).status).toBe(200);
    const w2 = (await t2.get('/api/hr/me/recognition')).body.data.wallet; expect(w2).toMatchObject({ balance: 20, allowance_left: 100 });   // rejected points come back
    const rw = await hr.post('/api/hr/recognition/rewards', { name: 'Amazon voucher ₹250', point_cost: 15 }); expect(rw.status).toBe(201);
    const red = await t2.post('/api/hr/me/redeem', { reward_id: rw.body.data.id }); expect(red.status).toBe(201);
    expect((await t2.post('/api/hr/me/redeem', { reward_id: rw.body.data.id })).status).toBe(400);   // 5 left
    const adm = (await hr.get('/api/hr/recognition')).body.data; const rd = adm.redemptions.find((x: any) => x.reward_name.startsWith('Amazon'));
    expect((await hr.post(`/api/hr/recognition/redemptions/${rd.id}/decide`, { decision: 'rejected' })).status).toBe(200);
    expect((await t2.get('/api/hr/me/recognition')).body.data.wallet.balance).toBe(20);
  });
});

describe('analytics, exports, activity and settings', () => {
  it('returns real counts and CSVs', async () => {
    const o = (await hr.get('/api/hr/analytics/overview')).body.data; expect(o.employees).toBe(2); expect(o.tasks.completed).toBeGreaterThanOrEqual(1);
    expect((await hr.get('/api/hr/analytics/attendance/daily')).body.data.length).toBeGreaterThanOrEqual(28);
    expect((await hr.get('/api/hr/analytics/attendance/trend?months=3')).body.data).toHaveLength(3);
    const perf = (await hr.get('/api/hr/analytics/performance')).body.data; expect(perf.rows).toHaveLength(2); expect(perf.rule).toMatch(/60%/);
    expect((await hr.get('/api/hr/analytics/departments')).body.data.map((d: any) => d.department).sort()).toEqual(['Sales', 'Teaching']);
    expect((await hr.get('/api/hr/analytics/leave')).status).toBe(200);
    expect((await hr.get('/api/hr/analytics/workforce')).body.data.by_department.length).toBe(2);
    const tok = await login((await queryOne(`SELECT email FROM users WHERE id = $1`, [hrId])).email);
    for (const k of ['attendance', 'leave', 'employees', 'departments']) {
      const r = await request(app).get(`/api/hr/analytics/export/${k}`).set('Authorization', `Bearer ${tok}`); expect(r.status).toBe(200); expect(r.headers['content-type']).toMatch(/csv/);
    }
    expect((await t1.get('/api/hr/analytics/overview')).status).toBe(403);
  });
  it('keeps a per-employee activity timeline', async () => {
    const a = (await hr.get(`/api/hr/activity?user_id=${w.teachers.t1.id}`)).body.data.map((x: any) => x.action);
    for (const k of ['employee_added', 'checked_in', 'checked_out', 'leave_applied', 'leave_approved', 'document_uploaded', 'task_assigned', 'salary_paid']) expect(a).toContain(k);
  });
  it('rejects tax slabs without a top slab and exits an employee', async () => {
    const s = (await hr.get('/api/hr/settings')).body.data;
    expect((await hr.put('/api/hr/settings', { ...s, tds_slabs: [{ upto: 100, rate: 5 }] })).status).toBe(400);
    expect((await hr.post(`/api/hr/employees/${w.teachers.t2.id}/exit`, { exit_date: today })).status).toBe(200);
    expect((await t2.post('/api/hr/me/check-in', {})).status).toBeGreaterThanOrEqual(400);
    expect((await hr.get('/api/hr/employees')).body.data).toHaveLength(1);
  });
});
