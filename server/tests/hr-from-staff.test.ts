import { beforeAll, describe, expect, it } from 'vitest';
import { queryOne } from '../src/db/pool.js';
import { PASSWORD, buildWorld, client, login, uniq, type World } from './helpers.js';

/** Staff logins made before HRMS become employees in one go, through the same steps as adding one person. */
let w: World; let other: World; let hr: ReturnType<typeof client>; let hrId = '';
beforeAll(async () => {
  w = await buildWorld(); other = await buildWorld();
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Priya HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  hrId = r.body.data.id; hr = client(await login(email));
});

describe('add existing staff as employees', () => {
  it('adds the chosen staff with IDs and leave balances, keeps their logins, and never adds anyone twice', async () => {
    const waiting = (await hr.get('/api/hr/staff-without-profile')).body.data.map((u: any) => u.id);
    expect(waiting).toEqual(expect.arrayContaining([w.teachers.t1.id, w.teachers.t2.id, hrId]));
    const users = await queryOne(`SELECT COUNT(*) AS n FROM users WHERE org_id = $1`, [w.orgId]);
    const created = await queryOne(`SELECT created_at FROM users WHERE id = $1`, [w.teachers.t1.id]);

    const r = await hr.post('/api/hr/employees/from-staff', { user_ids: [w.teachers.t1.id, w.teachers.t2.id, w.teachers.t1.id, other.teachers.t1.id], join_date: 'login_created' });
    expect(r.status).toBe(201);
    expect(r.body.data.added.map((a: any) => a.user_id).sort()).toEqual([w.teachers.t1.id, w.teachers.t2.id].sort());
    expect(r.body.data.added.every((a: any) => /^EMP-\d{4}-\d{3}$/.test(a.employee_code))).toBe(true);
    expect(r.body.data.skipped).toEqual([{ user_id: other.teachers.t1.id, full_name: null, reason: 'Not a staff login of this organization' }]);

    const e = await queryOne(`SELECT join_date, status FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [w.orgId, w.teachers.t1.id]);
    expect(e.status).toBe('active');
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(e.join_date))).toBe(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(created.created_at)));
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_leave_balances WHERE user_id = $1`, [w.teachers.t1.id])).n)).toBeGreaterThan(0);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM users WHERE org_id = $1`, [w.orgId])).n)).toBe(Number(users.n));
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_checklist_items WHERE user_id = $1 AND kind = 'onboarding'`, [w.teachers.t1.id])).n)).toBe(0);
    const withList = await hr.post('/api/hr/employees/from-staff', { user_ids: [hrId], start_onboarding: true }); expect(withList.status).toBe(201);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_checklist_items WHERE user_id = $1 AND kind = 'onboarding'`, [hrId])).n)).toBeGreaterThan(0);

    const again = await hr.post('/api/hr/employees/from-staff', { user_ids: [w.teachers.t1.id] });
    expect(again.status).toBe(200); expect(again.body.data.added).toEqual([]); expect(again.body.data.skipped[0].reason).toMatch(/already an employee/);
    const left = (await hr.get('/api/hr/staff-without-profile')).body.data.map((u: any) => u.id);
    expect(left).not.toContain(w.teachers.t1.id); expect(left).not.toContain(hrId);
  });
  it('needs HR rights and at least one person', async () => {
    expect((await client(await login(w.teachers.t2.email)).post('/api/hr/employees/from-staff', { user_ids: [hrId] })).status).toBe(403);
    expect((await hr.post('/api/hr/employees/from-staff', { user_ids: [] })).status).toBe(400);
    expect((await hr.post('/api/hr/employees/from-staff', { user_ids: [w.teachers.t1.id], join_date: '2025-13-99x' })).status).toBe(400);
  });
});
