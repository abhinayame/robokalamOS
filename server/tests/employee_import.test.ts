import { beforeAll, describe, expect, it } from 'vitest';
import { queryOne } from '../src/db/pool.js';
import { PASSWORD, buildWorld, client, login, uniq, type World } from './helpers.js';

/** Bulk add employees from a CSV file: check first, then import; no duplicates; logins only for people allowed to make them. */
let w: World; let hr: ReturnType<typeof client>; let hrEmail = '';
const HEAD = 'email,full_name,mobile,role,employee_code,department,designation,join_date,reporting_manager_email,basic,hra,allowances,pf_applicable,shift_start,shift_end,grace_minutes,week_offs';

beforeAll(async () => {
  w = await buildWorld();
  hrEmail = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Imran HR', email: hrEmail, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  hr = client(await login(hrEmail));
});

describe('employee import from a CSV file', () => {
  it('checks every row and saves nothing on "check the file"', async () => {
    const code = `E${uniq()}`.slice(0, 20);
    const csv = `\uFEFF${HEAD}\n`
      + `${w.teachers.t1.email},,,,${code},Training,Trainer,05/01/2026,,"25,000",10000,3000,yes,9:00 AM,6:00 PM,10,Sun|Sat\n`
      + `${w.teachers.t1.email},,,,,,,,,,,,,,,,\n`
      + `nobody-${uniq()}@test.dev,New Person,,teacher,,,,,,,,,,,,,\n`
      + `not-an-email,,,,,,,,,,,,,,,,\n`
      + `${w.teachers.t2.email},,,,,,,2026-02-30,,abc,,,maybe,,,,Funday\n`;
    const r = await hr.post('/api/hr/employees/import', { csv, dry_run: true });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ dry_run: true, add: 1, add_with_login: 0, already_employee: 0, problem: 4 });
    const rows = r.body.data.rows;
    expect(rows[0]).toMatchObject({ row: 2, status: 'add' });
    expect(rows[1].reason).toMatch(/earlier row/);
    expect(rows[2].reason).toMatch(/No staff login/);
    expect(rows[3].reason).toMatch(/not an email/);
    expect(rows[4].reason).toMatch(/join_date.*basic.*pf_applicable.*week_offs/);
    expect(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE user_id = $1`, [w.teachers.t1.id])).toBeFalsy();

    const done = await hr.post('/api/hr/employees/import', { csv, dry_run: false });
    expect(done.body.data).toMatchObject({ add: 1, problem: 4 });
    const e = await queryOne(`SELECT employee_code, department, DATE_FORMAT(join_date, '%Y-%m-%d') AS jd, basic_paise, pf_applicable, shift_start, shift_end, grace_minutes, week_offs FROM hr_employees WHERE user_id = $1`, [w.teachers.t1.id]);
    expect(e).toMatchObject({ employee_code: code, department: 'Training', jd: '2026-01-05', grace_minutes: 10, week_offs: '0,6' });
    expect(Number(e.basic_paise)).toBe(2_500_000); expect(String(e.shift_start).slice(0, 5)).toBe('09:00'); expect(String(e.shift_end).slice(0, 5)).toBe('18:00');
    // the same checks as the one-person form: welcome note and audit
    expect(await queryOne(`SELECT 1 AS x FROM notifications WHERE user_id = $1 AND title = 'Welcome to HRMS SJ'`, [w.teachers.t1.id])).toBeTruthy();
    expect(await queryOne(`SELECT 1 AS x FROM audit_logs WHERE org_id = $1 AND action = 'hr.employees_imported'`, [w.orgId])).toBeTruthy();
  });

  it('importing again skips people who are already employees and never changes them', async () => {
    const r = await hr.post('/api/hr/employees/import', { csv: `email,department\n${w.teachers.t1.email},Changed`, dry_run: false });
    expect(r.body.data).toMatchObject({ add: 0, already_employee: 1 });
    expect((await queryOne(`SELECT department FROM hr_employees WHERE user_id = $1`, [w.teachers.t1.id])).department).toBe('Training');
  });

  it('only people who may manage staff can create logins; then logins are made with a temporary password', async () => {
    const a = `new-${uniq()}@test.dev`; const b = `new-${uniq()}@test.dev`;
    const csv = `${HEAD}\n${a},Anil Kumar,9876501234,teacher,,,,,,,,,,,,,\n${b},Bhavna,,counsellor,,,,,${a},,,,,,,,\n${`new-${uniq()}@test.dev`},No Role,,,,,,,,,,,,,,,\n`;
    expect((await hr.post('/api/hr/employees/import', { csv, create_logins: true, dry_run: true })).status).toBe(403);
    const check = await w.admin.post('/api/hr/employees/import', { csv, create_logins: true, dry_run: true });
    expect(check.body.data).toMatchObject({ add_with_login: 2, problem: 1 });
    expect(check.body.data.rows[2].reason).toMatch(/role is needed/);
    expect(await queryOne(`SELECT 1 AS x FROM users WHERE email = $1`, [a])).toBeFalsy();

    const r = await w.admin.post('/api/hr/employees/import', { csv, create_logins: true });
    expect(r.body.data).toMatchObject({ add_with_login: 2, problem: 1 });
    expect(r.body.data.rows[0].temporary_password).toBeTruthy();
    const ua = await queryOne(`SELECT id, must_change_password FROM users WHERE email = $1`, [a]); expect(Boolean(ua.must_change_password)).toBe(true);
    const ub = await queryOne(`SELECT id FROM users WHERE email = $1`, [b]);
    // the manager named in the file is linked, even though both were created in the same import
    expect((await queryOne(`SELECT reporting_manager_id FROM hr_employees WHERE user_id = $1`, [ub.id])).reporting_manager_id).toBe(ua.id);
    expect(await queryOne(`SELECT 1 AS x FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND r.code = 'counsellor'`, [ub.id])).toBeTruthy();
  });

  it('a file without an email column, and a role without HR permission, are refused', async () => {
    expect((await hr.post('/api/hr/employees/import', { csv: 'name,department\nX,Y', dry_run: true })).status).toBe(400);
    const t = client(await login(w.teachers.t2.email));
    expect((await t.post('/api/hr/employees/import', { csv: `email\n${w.teachers.t2.email}`, dry_run: true })).status).toBe(403);
  });
});
