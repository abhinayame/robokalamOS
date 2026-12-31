import { beforeAll, describe, expect, it } from 'vitest';
import { exec, newId, queryOne } from '../src/db/pool.js';
import { todayIn } from '../src/modules/fees/money.js';
import { PASSWORD, buildWorld, client, login, newLearner, uniq, type World } from './helpers.js';

/** Click a number, see the records behind it: /api/owner/list returns exactly the rows the count counts, with the count's permission. */
let w: World; let hr: ReturnType<typeof client>; let t1: ReturnType<typeof client>;
let today = ''; let t1Id = ''; let t2Id = ''; let adminId = ''; let learnerId = ''; let n1 = ''; let n2 = '';

beforeAll(async () => {
  w = await buildWorld();
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Priya HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  hr = client(await login(email)); t1 = client(await login(w.teachers.t1.email));
  t1Id = w.teachers.t1.id; t2Id = w.teachers.t2.id; adminId = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail])).id;
  for (const uid of [t1Id, t2Id, adminId]) {
    const a = await hr.post('/api/hr/employees', { user_id: uid, department: 'Field', designation: 'Trainer', week_offs: [], join_date: '2024-01-01', basic: 20000, hra: 0, allowances: 0 });
    if (a.status !== 201) throw new Error(JSON.stringify(a.body));
  }
  today = todayIn('Asia/Kolkata');
  n1 = (await queryOne(`SELECT full_name FROM users WHERE id = $1`, [t1Id])).full_name; n2 = (await queryOne(`SELECT full_name FROM users WHERE id = $1`, [t2Id])).full_name;
  // t1 checked in from the office and is still in; t2 on approved leave today; admin has not checked in
  await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at) VALUES ($1,$2,$3,$4,'office',NOW())`, [newId(), w.orgId, t1Id, today]);
  await exec(`INSERT INTO hr_leaves (id, org_id, user_id, leave_type, from_date, to_date, days, status, reason) VALUES ($1,$2,$3,'casual',$4,$4,1,'approved','Family')`, [newId(), w.orgId, t2Id, today]);
  await exec(`INSERT INTO hr_leaves (id, org_id, user_id, leave_type, from_date, to_date, days, status, reason) VALUES ($1,$2,$3,'sick',$4,$4,1,'pending','Fever')`, [newId(), w.orgId, adminId, today]);
  learnerId = (await newLearner(w)).id;
  await exec(`INSERT INTO crm_leads (id, org_id, learner_id, counsellor_user_id) VALUES ($1,$2,$3,$4)`, [newId(), w.orgId, learnerId, t1Id]);
});

const list = async (c: ReturnType<typeof client>, key: string, extra = '') => c.get(`/api/owner/list?key=${key}${extra}`);
const names = (r: any) => r.body.data.rows.map((x: any) => x.cells.name);

describe('the people behind the HR numbers', () => {
  it('each count opens exactly the people it counts, and their rows open the employee', async () => {
    const dash = (await hr.get('/api/hr/dashboard')).body.data;
    const inNow = await list(hr, 'staff_in_now'); expect(inNow.status).toBe(200);
    expect(names(inNow)).toEqual([n1]); expect(inNow.body.data.rows[0].to).toBe(`/hrms/employees/${t1Id}`);
    const office = await list(hr, 'staff_came', '&filter=office'); expect(office.body.data.rows.length).toBe(dash.present);
    expect((await list(hr, 'staff_came', '&filter=wfh')).body.data.rows.length).toBe(dash.wfh);
    const leave = await list(hr, 'staff_on_leave'); expect(names(leave)).toEqual([n2]); expect(leave.body.data.rows.length).toBe(dash.on_leave);
    expect(leave.body.data.rows[0].cells.leave_type).toBe('casual');
    const notIn = await list(hr, 'staff_not_in'); expect(names(notIn)).not.toContain(n1); expect(names(notIn)).not.toContain(n2);
    expect(notIn.body.data.rows.length).toBe(dash.absent);
    expect((await list(hr, 'staff_active')).body.data.rows.length).toBe(dash.total);
  });
  it('approvals and the yearly leave counts list the requests', async () => {
    const a = await list(hr, 'approvals'); expect(a.body.data.rows.some((r: any) => r.cells.kind === 'Leave' && r.cells.detail.startsWith('sick'))).toBe(true);
    const y = today.slice(0, 4); const sum = (await hr.get(`/api/hr/analytics/leave?year=${y}`)).body.data.summary;
    for (const st of ['approved', 'pending', 'rejected', 'cancelled']) expect((await list(hr, 'leaves_year', `&filter=${st}&year=${y}`)).body.data.rows.length).toBe(sum[st]);
  });
});

describe('permissions and the other lists', () => {
  it('a list needs the same permission as its number', async () => {
    expect((await list(t1, 'staff_active')).status).toBe(403);
    expect((await list(t1, 'payments_today')).status).toBe(403);
    expect((await list(hr, 'nonsense')).status).toBe(400);
  });
  it('enquiries today link to the learner; every list answers for the admin', async () => {
    const l = await list(w.admin, 'leads_today'); expect(l.status).toBe(200);
    expect(l.body.data.rows.find((r: any) => r.to === `/learners/${learnerId}`)).toBeTruthy();
    for (const k of ['payments_today', 'payments_month', 'followups_today', 'followups_overdue', 'demos_today', 'enrolled_today', 'classes_today', 'visits_today', 'alerts_today']) {
      const r = await list(w.admin, k); expect(r.status, k).toBe(200); expect(Array.isArray(r.body.data.rows)).toBe(true); expect(r.body.data.columns.length).toBeGreaterThan(1);
    }
  });
  it('a teacher only sees lists for what their role allows', async () => {
    const r = await list(t1, 'classes_today'); expect([200, 403]).toContain(r.status);
    const today2 = await t1.get('/api/owner/today'); if (today2.status === 200 && today2.body.data.classes) expect(r.status).toBe(200);
  });
});
