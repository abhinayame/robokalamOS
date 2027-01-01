import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { esiPaise, ptPaise } from '../src/modules/hr/common.js';
import { gratuityPaise } from '../src/modules/hr/money.js';
import { todayIn } from '../src/modules/fees/money.js';
import { PASSWORD, app, buildWorld, client, login, uniq, type World } from './helpers.js';

/** Phase 57: the 17 HRMS SJ extras. */
let w: World; let other: World;
let hr: ReturnType<typeof client>; let hrId = '';
let t1: ReturnType<typeof client>; let t2: ReturnType<typeof client>;
let today = ''; let month = ''; let otDay = '';
let srv: http.Server; const sends: any[] = [];
const ymdAdd = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const baseSettings = { pt_enabled: false, pt_slabs: [], pt_february_amount: null, esi_enabled: false, esi_employee_percent: 0.75, esi_employer_percent: 3.25, esi_wage_limit: 21000,
  bank_file_columns: ['beneficiary_name', 'account_no', 'ifsc', 'amount', 'narration'], encash_divisor: 30, comp_off_expiry_days: 60, ot_enabled: false, ot_multiplier: 2, payslip_email: false, wa_alerts: {} };

beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      const send = (status: number, j: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const p = new URL(req.url!, 'http://x').pathname.split('/').slice(2);
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'messages') { sends.push(body); return send(200, { messages: [{ id: `wamid.hr.${sends.length}.${uniq()}` }] }); }
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 57575', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(srv.address() as any).port}`;
  w = await buildWorld(); other = await buildWorld();
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Priya HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); hrId = r.body.data.id;
  hr = client(await login(email)); t1 = client(await login(w.teachers.t1.email)); t2 = client(await login(w.teachers.t2.email));
  today = todayIn('Asia/Kolkata'); month = today.slice(0, 7);
  // t1 joined years ago (gratuity applies); t2 recently, reporting to t1; the HR person reports to nobody
  for (const [uid, extra] of [[w.teachers.t1.id, { join_date: '2019-01-07', basic: 30000, hra: 10000, allowances: 2000 }], [w.teachers.t2.id, { join_date: `${month}-01`, basic: 9000, hra: 3000, allowances: 0, reporting_manager_id: w.teachers.t1.id }],
    [hrId, { join_date: '2024-04-01', basic: 25000 }]] as const) {
    const a = await hr.post('/api/hr/employees', { user_id: uid, department: 'Teaching', designation: 'Trainer', week_offs: [], ...extra });
    if (a.status !== 201) throw new Error(JSON.stringify(a.body));
  }
});
afterAll(async () => { srv.close(); await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]); });

describe('1. check-in only at the office or school', () => {
  it('off by default; enforce mode refuses far-away or missing locations; WFH is not affected', async () => {
    const l = await hr.post('/api/hr/places', { name: 'Kukatpally centre', map: 'https://www.google.com/maps/@17.4948,78.3996,17z', radius_m: 200 });
    expect(l.status).toBe(201); expect(l.body.data.lat).toBeCloseTo(17.4948, 3);
    expect((await hr.post('/api/hr/places', { name: 'Short', map: 'https://maps.app.goo.gl/abc' })).status).toBe(400);
    expect((await t1.put('/api/hr/places/settings/mode', { mode: 'enforce' })).status).toBe(403);
    expect((await hr.put('/api/hr/places/settings/mode', { mode: 'enforce' })).status).toBe(200);
    expect((await t1.post('/api/hr/me/check-in', { kind: 'office' })).body.error.code).toBe('LOCATION_NEEDED');
    expect((await t1.post('/api/hr/me/check-in', { kind: 'office', lat: 17.40, lng: 78.48, accuracy: 20 })).body.error.code).toBe('OUTSIDE_LOCATION');
    expect((await t1.post('/api/hr/me/check-in', { kind: 'office', lat: 17.4949, lng: 78.3997, accuracy: 900 })).body.error.code).toBe('LOCATION_ROUGH');
    const ok1 = await t1.post('/api/hr/me/check-in', { kind: 'office', lat: 17.4950, lng: 78.3998, accuracy: 15 });
    expect(ok1.status).toBe(201); expect(ok1.body.data.place).toMatchObject({ location_name: 'Kukatpally centre', inside: true });
    const row = await queryOne(`SELECT location_id, distance_m, lat FROM hr_attendance WHERE id = $1`, [ok1.body.data.id]);
    expect(row.location_id).toBe(l.body.data.id); expect(Number(row.distance_m)).toBeLessThan(50);
    expect((await t2.post('/api/hr/me/check-in', { kind: 'wfh' })).status).toBe(201);     // WFH: no location needed
    // warn mode lets it through and records a warning
    expect((await hr.put('/api/hr/places/settings/mode', { mode: 'warn' })).status).toBe(200);
    await exec(`DELETE FROM hr_attendance WHERE org_id = $1 AND user_id = $2`, [w.orgId, hrId]);
    const far = await hr.post('/api/hr/me/check-in', { kind: 'office', lat: 17.40, lng: 78.48, accuracy: 20 });
    expect(far.status).toBe(201); expect(far.body.data.place.warning).toMatch(/m away/);
    const board = (await hr.get(`/api/hr/attendance/daily?date=${today}`)).body.data.rows.find((r: any) => r.user_id === hrId);
    expect(board.place.warning).toBeTruthy();
    expect((await other.admin.get('/api/hr/places')).body.data.locations).toEqual([]);
    await hr.put('/api/hr/places/settings/mode', { mode: 'off' });
    await exec(`DELETE FROM hr_attendance WHERE org_id = $1`, [w.orgId]);
  });
});

describe('17. attendance machine', () => {
  it('a machine key posts punches; they become check-ins; CSV import does the same; bad keys are refused', async () => {
    const d = await hr.post('/api/hr/places/devices', { name: 'Front door' }); expect(d.status).toBe(201);
    const key = d.body.data.key; expect(key).toMatch(/^rkdev_/);
    expect((await hr.get('/api/hr/places')).body.data.devices[0]).not.toHaveProperty('key');
    const bk = await hr.put(`/api/hr/money/bank/${w.teachers.t2.id}`, { device_user_id: '1002' }); expect(bk.body.error).toBeUndefined();
    const day = ymdAdd(today, -1);
    expect((await request(app).post('/api/public/hr-device/punches').set('X-Device-Key', 'rkdev_nope').send({ punches: [{ user: '1002', at: `${day} 09:00` }] })).status).toBe(401);
    const p = await request(app).post('/api/public/hr-device/punches').set('X-Device-Key', key).send({ punches: [{ user: '1002', at: `${day} 09:02` }, { user: '1002', at: `${day} 17:32` }, { user: '1002', at: `${day} 17:32` }, { user: '9999', at: `${day} 10:00` }] });
    expect(p.body.error).toBeUndefined(); expect(p.body.data).toMatchObject({ stored: 2, repeated: 1, unknown: ['9999'] });
    const a = await query(`SELECT source, minutes FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND work_date = $3`, [w.orgId, w.teachers.t2.id, day]);
    expect(a).toHaveLength(1); expect(a[0].source).toBe('device'); expect(Number(a[0].minutes)).toBe(510);
    const code = (await queryOne(`SELECT employee_code FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [w.orgId, w.teachers.t1.id])).employee_code;
    const csv = `code,datetime\n${code},${ymdAdd(today, -2)} 09:00\n${code},${ymdAdd(today, -2)} 13:00\n`;
    const im = await request(app).post('/api/hr/places/punches/import').set('Authorization', `Bearer ${await login((await queryOne(`SELECT email FROM users WHERE id = $1`, [hrId])).email)}`).set('Content-Type', 'text/csv').send(csv);
    expect(im.status).toBe(200); expect(im.body.data.stored).toBe(2);
    expect((await hr.patch(`/api/hr/places/devices/${d.body.data.id}`, { active: false })).status).toBe(200);
    expect((await request(app).post('/api/public/hr-device/punches').set('X-Device-Key', key).send({ punches: [{ user: '1002', at: `${day} 18:00` }] })).status).toBe(401);
    await exec(`DELETE FROM hr_attendance WHERE org_id = $1`, [w.orgId]);
  });
});

describe('3. professional tax and ESI (rates from settings)', () => {
  it('works out PT by slab with the February amount, and ESI under the wage limit', () => {
    const s: any = { pt_enabled: true, pt_slabs: [{ upto: 15000, amount: 0 }, { upto: 20000, amount: 150 }, { upto: null, amount: 200 }], pt_february_amount: null, pt_february_amount_paise: 30000,
      esi_enabled: true, esi_employee_percent: 0.75, esi_employer_percent: 3.25, esi_wage_limit_paise: 2_100_000 };
    expect(ptPaise(1_200_000, '2026-05', s)).toBe(0); expect(ptPaise(1_800_000, '2026-05', s)).toBe(15000); expect(ptPaise(4_000_000, '2026-05', s)).toBe(20000);
    expect(ptPaise(4_000_000, '2027-02', s)).toBe(30000); expect(ptPaise(4_000_000, '2026-05', { ...s, pt_enabled: false })).toBe(0);
    expect(esiPaise(1_200_000, 1_200_000, s)).toEqual({ employee: 9000, employer: 39000 }); expect(esiPaise(3_000_000, 3_000_000, s)).toEqual({ employee: 0, employer: 0 });
  });
  it('HR saves the rates; PT must have one open slab; WhatsApp alert templates are checked', async () => {
    expect((await t1.put('/api/hr/settings/extra', baseSettings)).status).toBe(403);
    expect((await hr.put('/api/hr/settings/extra', { ...baseSettings, pt_enabled: true })).status).toBe(400);
    const r = await hr.put('/api/hr/settings/extra', { ...baseSettings, pt_enabled: true, pt_slabs: [{ upto: 15000, amount: 0 }, { upto: null, amount: 200 }], pt_february_amount: 300, esi_enabled: true, ot_enabled: true });
    expect(r.status).toBe(200);
    const s = (await hr.get('/api/hr/settings')).body.data; expect(s.pt_enabled).toBe(true); expect(s.esi_wage_limit).toBe(21000); expect(s.wa_events.map((e: any) => e.event)).toContain('payslip_ready');
  });
});

describe('6. comp-off and overtime', () => {
  it('work on a week-off earns a comp-off after approval; it can be spent as leave and returns when cancelled', async () => {
    const off = ymdAdd(today, -7); const offDow = dow(off);
    await exec(`UPDATE hr_employees SET week_offs = $3 WHERE org_id = $1 AND user_id = $2`, [w.orgId, w.teachers.t2.id, String(offDow)]);
    const work = ymdAdd(today, -6);
    expect((await t2.post('/api/hr/me/requests', { kind: 'comp_off', work_date: off, days: 1, reason: 'Weekend workshop' })).body.error.message).toMatch(/no finished check-in/);
    await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at, check_out_at, minutes, source) VALUES ($1,$2,$3,$4,'office', $5, $6, 300, 'hr')`,
      [newId(), w.orgId, w.teachers.t2.id, off, `${off} 04:00:00`, `${off} 09:00:00`]);
    await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at, check_out_at, minutes, source) VALUES ($1,$2,$3,$4,'office', $5, $6, 300, 'hr')`,
      [newId(), w.orgId, w.teachers.t2.id, work, `${work} 04:00:00`, `${work} 09:00:00`]);
    expect((await t2.post('/api/hr/me/requests', { kind: 'comp_off', work_date: work, days: 1, reason: 'Not an off day' })).body.error.message).toMatch(/holiday or your week-off/);
    const c = await t2.post('/api/hr/me/requests', { kind: 'comp_off', work_date: off, days: 1, reason: 'Weekend workshop' }); expect(c.status).toBe(201);
    expect((await hr.post(`/api/hr/requests/${c.body.data.id}/decide`, { decision: 'approved' })).status).toBe(200);
    const bal = (await t2.get('/api/hr/me/home')).body.data.balances ?? (await t2.get('/api/hr/me/leaves')).body.data.balances;
    expect(bal.find((b: any) => b.leave_type === 'comp_off').left).toBe(1);
    let leaveDay = ymdAdd(today, 3); while (dow(leaveDay) === offDow) leaveDay = ymdAdd(leaveDay, 1);
    expect((await t2.post('/api/hr/me/leaves', { leave_type: 'comp_off', from_date: leaveDay, to_date: ymdAdd(leaveDay, 1), reason: 'Rest' })).status).toBe(400);   // 2 days > 1 left (unless the second is an off day)
    const lv = await t2.post('/api/hr/me/leaves', { leave_type: 'comp_off', from_date: leaveDay, to_date: leaveDay, reason: 'Rest' }); expect(lv.status).toBe(201);
    expect((await hr.post(`/api/hr/leaves/${lv.body.data.id}/decide`, { decision: 'approved' })).status).toBe(200);
    expect(Number((await queryOne(`SELECT COALESCE(SUM(days),0) AS l FROM hr_comp_offs WHERE org_id = $1 AND user_id = $2 AND status = 'available'`, [w.orgId, w.teachers.t2.id])).l)).toBe(0);
    expect((await hr.post(`/api/hr/leaves/${lv.body.data.id}/revoke`, { note: 'Changed plan' })).status).toBe(200);
    expect(Number((await queryOne(`SELECT COALESCE(SUM(days),0) AS l FROM hr_comp_offs WHERE org_id = $1 AND user_id = $2 AND status = 'available'`, [w.orgId, w.teachers.t2.id])).l)).toBe(1);
  });
  it('overtime is limited to minutes worked beyond the shift and is paid in payroll', async () => {
    const d = ymdAdd(today, -5); otDay = d;
    await exec(`UPDATE hr_employees SET week_offs = '' WHERE org_id = $1 AND user_id = $2`, [w.orgId, w.teachers.t1.id]);
    await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at, check_out_at, minutes, source) VALUES ($1,$2,$3,$4,'office', $5, $6, 660, 'hr')`,
      [newId(), w.orgId, w.teachers.t1.id, d, `${d} 03:00:00`, `${d} 14:00:00`]);
    expect((await t1.post('/api/hr/me/requests', { kind: 'overtime', work_date: d, minutes: 300, reason: 'Exam prep' })).body.error.message).toMatch(/minute\(s\) beyond your shift/);
    const o = await t1.post('/api/hr/me/requests', { kind: 'overtime', work_date: d, minutes: 120, reason: 'Exam prep' }); expect(o.status).toBe(201);
    expect((await hr.post(`/api/hr/requests/${o.body.data.id}/decide`, { decision: 'approved' })).status).toBe(200);
  });
});

describe('5. expense claims and 13. advances', () => {
  let claimId = '';
  it('an employee claims an expense with a receipt; HR approves; it cannot approve its own', async () => {
    const c = await t1.post('/api/hr/money/claims/mine', { category: 'travel', amount: 450, spent_on: ymdAdd(today, -1), description: 'Auto to school' }); expect(c.status).toBe(201); claimId = c.body.data.id;
    expect((await t1.post('/api/hr/money/claims/mine', { category: 'travel', amount: 10, spent_on: ymdAdd(today, 2), description: 'Future' })).status).toBe(400);
    const up = await request(app).post(`/api/hr/money/claims/mine/${claimId}/receipt?name=bill.png`).set('Authorization', `Bearer ${await login(w.teachers.t1.email)}`).set('Content-Type', 'image/png')
      .send(Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8FFFF3F0005FE02FEA7D605A40000000049454E44AE426082', 'hex'));
    expect(up.status).toBe(200);
    expect((await t2.get('/api/hr/money/claims')).status).toBe(403);
    const own = await hr.post('/api/hr/money/claims/mine', { category: 'phone', amount: 300, spent_on: today, description: 'Recharge' });
    expect((await hr.post(`/api/hr/money/claims/${own.body.data.id}/decide`, { decision: 'approved' })).status).toBe(403);
    expect((await hr.post(`/api/hr/money/claims/${claimId}/decide`, { decision: 'approved' })).status).toBe(200);
    expect((await other.admin.post(`/api/hr/money/claims/${claimId}/decide`, { decision: 'rejected' })).status).toBe(404);
  });
  it('an advance is given and recovered in instalments', async () => {
    const a = await hr.post('/api/hr/money/advances', { user_id: w.teachers.t1.id, amount: 3000, instalments: 3, given_on: today, start_month: month, payment_ref: 'UPI-1' });
    expect(a.status).toBe(201);
    expect((await hr.post('/api/hr/money/advances', { user_id: w.teachers.t1.id, amount: 100, instalments: 1, given_on: today, start_month: ymdAdd(today, -40).slice(0, 7) })).status).toBe(400);
    expect((await t1.get('/api/hr/money/advances/mine')).body.data[0]).toMatchObject({ status: 'active' });
  });
  it('payroll adds the claim and overtime, takes the advance, PT and ESI; bank file and payslip e-mail follow', async () => {
    await hr.put(`/api/hr/money/bank/${w.teachers.t1.id}`, { bank_account_name: 'T One', bank_account_no: '123456789012', bank_ifsc: 'SBIN0001234' });
    const ss = (await hr.get('/api/hr/settings')).body.data;
    expect((await hr.put('/api/hr/settings/extra', { ...baseSettings, pt_enabled: true, pt_slabs: ss.pt_slabs, pt_february_amount: 300, esi_enabled: true, ot_enabled: true, payslip_email: true })).status).toBe(200);
    const g = await hr.post('/api/hr/payroll/generate', { month }); expect(g.status).toBe(200);
    const rows = (await hr.get(`/api/hr/payroll?month=${month}`)).body.data.rows;
    const r1 = rows.find((r: any) => r.user_id === w.teachers.t1.id); const r2 = rows.find((r: any) => r.user_id === w.teachers.t2.id);
    expect(r1.reimbursement).toBe(450); expect(r1.advance).toBe(1000);
    // overtime is paid in the salary of the month it was worked (early in a month, 5 days ago is still last month)
    if (otDay.slice(0, 7) === month) { expect(r1.ot_minutes).toBe(120); expect(r1.ot).toBeGreaterThan(0); }
    else {
      expect(r1.ot_minutes).toBe(0);
      expect((await hr.post('/api/hr/payroll/generate', { month: otDay.slice(0, 7) })).status).toBe(200);
      const prev = (await hr.get(`/api/hr/payroll?month=${otDay.slice(0, 7)}`)).body.data.rows.find((r: any) => r.user_id === w.teachers.t1.id);
      expect(prev.ot_minutes).toBe(120); expect(prev.ot).toBeGreaterThan(0);
    }
    expect(r1.pt).toBe(month.endsWith('-02') ? 300 : 200); expect(r1.esi).toBe(0);   // above the ESI wage limit
    expect(r2.esi).toBeGreaterThan(0); expect(r2.esi_employer).toBeGreaterThan(r2.esi);
    expect(r1.net).toBeCloseTo(r1.gross - r1.lop - r1.pf - r1.tds - r1.pt - r1.esi - r1.advance - r1.other_deduction + r1.ot + r1.reimbursement, 1);
    expect((await hr.post('/api/hr/payroll/submit', { ids: rows.map((r: any) => r.id) })).body.data.submitted).toBe(rows.length);
    expect((await hr.get(`/api/hr/money/bank-file?month=${month}`)).status).toBe(403);   // only the owner/admin
    const chk = (await w.admin.get(`/api/hr/money/bank-file?month=${month}&check=1`)).body.data; expect(chk.missing_bank_details).toContain('Teacher t2');
    expect((await w.admin.get(`/api/hr/money/bank-file?month=${month}`)).status).toBe(400);
    const paid = await w.admin.post('/api/hr/payroll/mark-paid', { ids: [r1.id], payment_ref: 'UTR-57' }); expect(paid.status).toBe(200); expect(paid.body.data.emailed).toBe(1);
    expect((await t1.get(`/api/hr/me/payslips/${month}`)).body.data).toMatchObject({ deductions: { advance: 1000 }, earnings: { reimbursement: 450 } });
    const mail = await queryOne(`SELECT attachments FROM email_outbox WHERE org_id = $1 AND to_email = $2 ORDER BY created_at DESC LIMIT 1`, [w.orgId, w.teachers.t1.email]);
    expect(JSON.stringify(mail.attachments)).toMatch(/file_id/);
    const pdf = await request(app).get(`/api/hr/money/payslips/${r1.id}/pdf`).set('Authorization', `Bearer ${await login(w.teachers.t1.email)}`);
    expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toMatch(/pdf/);
    expect((await request(app).get(`/api/hr/money/payslips/${r1.id}/pdf`).set('Authorization', `Bearer ${await login(w.teachers.t2.email)}`)).status).toBe(404);
    expect((await queryOne(`SELECT status FROM hr_claims WHERE id = $1`, [claimId])).status).toBe('paid');
    const exp = await queryOne(`SELECT amount_paise FROM org_expenses WHERE org_id = $1 AND note LIKE '%Auto to school%'`, [w.orgId]); expect(Number(exp.amount_paise)).toBe(45000);
    expect(Number((await queryOne(`SELECT recovered_paise FROM hr_advances WHERE org_id = $1 AND user_id = $2`, [w.orgId, w.teachers.t1.id])).recovered_paise)).toBe(100000);
    expect((await hr.get(`/api/hr/employees/${w.teachers.t1.id}`)).body.data.documents.some((d: any) => /payslip/i.test(d.category + (d.name ?? '')))).toBe(true);
  });
});

describe('15. WhatsApp alerts for staff', () => {
  it('needs an approved template with the right variables and the employee\'s own opt-in', async () => {
    const c = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '777000157', phone_number_id: String(6_300_000 + Math.floor(Math.random() * 3e6)) + String(Date.now()).slice(-5), token: `EAAG${'h'.repeat(40)}` });
    expect(c.body.error).toBeUndefined();
    const [good, bad] = [newId(), newId()];
    for (const [id, name, vars] of [[good, 'hr_task', '["name","task","due"]'], [bad, 'hr_two', '["name","task"]']] as const)
      await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status, connection_id, meta_template_id, language, category, components, meta_status)
        VALUES ($1,$2,$3,$3,'utility','Hi {{1}}, new task {{2}} due {{3}}',$4,'active',$5,$6,'en','UTILITY',$7,'APPROVED')`, [id, w.orgId, name, vars, c.body.data.id, String(9700 + Math.floor(Math.random() * 1e6)), JSON.stringify([{ type: 'BODY', text: 'Hi {{1}}, new task {{2}} due {{3}}' }])]);
    expect((await hr.put('/api/hr/settings/extra', { ...baseSettings, wa_alerts: { task_assigned: bad } })).body.error.message).toMatch(/variable/);
    expect((await hr.put('/api/hr/settings/extra', { ...baseSettings, wa_alerts: { task_assigned: good } })).status).toBe(200);
    const n0 = sends.length;
    await hr.post('/api/hr/tasks', { user_ids: [w.teachers.t2.id], title: 'Prepare kit list', due_date: ymdAdd(today, 3) });
    await new Promise((r) => setTimeout(r, 400));                    // alerts are sent in the background
    expect(sends.length).toBe(n0);                                   // not opted in: nothing sent
    expect((await t2.put('/api/hr/me/whatsapp', { on: true, phone: '98765 43210' })).status).toBe(200);
    const t = await hr.post('/api/hr/tasks', { user_ids: [w.teachers.t2.id], title: 'Charge robots', due_date: ymdAdd(today, 3) }); expect(t.status).toBe(201);
    await new Promise((r) => setTimeout(r, 300));
    expect(sends.length).toBe(n0 + 1); expect(sends.at(-1).to).toMatch(/9876543210$/);
    expect((await t2.put('/api/hr/me/whatsapp', { on: false })).status).toBe(200);
    expect((await queryOne(`SELECT wa_opt_in_at FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [w.orgId, w.teachers.t2.id])).wa_opt_in_at).toBeNull();
  });
});

describe('7. onboarding checklist, 11. org chart', () => {
  it('a checklist starts on its own when someone is added; the employee ticks their own steps only', async () => {
    const list = (await hr.get('/api/hr/people/checklists')).body.data;
    const mine = list.open.find((g: any) => g.user_id === w.teachers.t2.id && g.kind === 'onboarding'); expect(mine.total).toBeGreaterThan(4);
    const empStep = mine.items.find((i: any) => i.owner === 'employee'); const hrStep = mine.items.find((i: any) => i.owner === 'hr'); const mgrStep = mine.items.find((i: any) => i.owner === 'manager');
    expect((await t2.post(`/api/hr/people/checklists/items/${hrStep.id}/toggle`, { done: true })).status).toBe(403);
    expect((await t2.post(`/api/hr/people/checklists/items/${empStep.id}/toggle`, { done: true })).status).toBe(200);
    expect((await t1.post(`/api/hr/people/checklists/items/${mgrStep.id}/toggle`, { done: true })).status).toBe(200);   // t1 is t2's manager
    expect((await hr.post(`/api/hr/people/checklists/items/${hrStep.id}/toggle`, { done: true })).status).toBe(200);
    expect((await hr.post(`/api/hr/people/checklists/${w.teachers.t2.id}/start`, { kind: 'onboarding' })).status).toBe(409);
    expect((await t2.get('/api/hr/people/checklists/mine')).body.data.mine.filter((i: any) => i.done_at)).toHaveLength(3);
  });
  it('the org chart follows reporting managers', async () => {
    const c = (await t2.get('/api/hr/people/org-chart')).body.data;
    const top = c.roots.find((r: any) => r.user_id === w.teachers.t1.id); expect(top.reports.map((r: any) => r.user_id)).toContain(w.teachers.t2.id);
    expect(c.roots.map((r: any) => r.user_id)).not.toContain(w.teachers.t2.id);
  });
});

describe('8. reviews and goals', () => {
  it('self → manager → final; the final rating is shown in performance', async () => {
    const c = await hr.post('/api/hr/people/reviews/cycles', { name: `H1 ${today.slice(0, 4)}`, period_from: `${today.slice(0, 4)}-01-01`, period_to: `${today.slice(0, 4)}-06-30` });
    expect(c.status).toBe(201); expect(c.body.data.reviews).toBe(3);
    const mine = (await t2.get('/api/hr/people/reviews/mine')).body.data.mine[0]; expect(mine.reviewer_id).toBe(w.teachers.t1.id);
    const g = await t2.post(`/api/hr/people/reviews/${mine.id}/goals`, { title: 'Run 20 classes', weight: 2 }); expect(g.status).toBe(201);
    expect((await t2.patch(`/api/hr/people/goals/${g.body.data.id}`, { progress: 80 })).status).toBe(200);
    expect((await t2.post(`/api/hr/people/reviews/${mine.id}/step`, { step: 'manager', rating: 5 })).status).toBe(403);
    expect((await t2.post(`/api/hr/people/reviews/${mine.id}/step`, { step: 'self', rating: 4, note: 'Good half' })).status).toBe(200);
    const toReview = (await t1.get('/api/hr/people/reviews/mine')).body.data.to_review; expect(toReview.map((r: any) => r.user_id)).toContain(w.teachers.t2.id);
    expect((await t1.post(`/api/hr/people/reviews/${mine.id}/step`, { step: 'manager', rating: 4 })).status).toBe(200);
    expect((await t1.post(`/api/hr/people/reviews/${mine.id}/step`, { step: 'meeting', rating: 4, note: 'Agreed' })).status).toBe(200);
    const done = (await t2.get('/api/hr/people/reviews/mine')).body.data.mine[0]; expect(done).toMatchObject({ status: 'done', final_rating: 4, goal_score: 80 });
    const perf = (await hr.get(`/api/hr/analytics/performance?month=${month}`)).body.data.rows;
    expect(perf[0]).toMatchObject({ user_id: w.teachers.t2.id, review_rating: 4 });
  });
});

describe('9. staff training', () => {
  it('assigns a published staff course and tracks it', async () => {
    const course = newId();
    await exec(`INSERT INTO lms_courses (id, org_id, title, audience, status, created_by) VALUES ($1,$2,'Teaching robotics safely','staff','published',$3)`, [course, w.orgId, hrId]);
    const learnersOnly = newId();
    await exec(`INSERT INTO lms_courses (id, org_id, title, audience, status, created_by) VALUES ($1,$2,'Kids course','learners','published',$3)`, [learnersOnly, w.orgId, hrId]);
    expect((await hr.post('/api/hr/people/training/assign', { course_id: learnersOnly, user_ids: [w.teachers.t1.id] })).status).toBe(404);
    const a = await hr.post('/api/hr/people/training/assign', { course_id: course, user_ids: [w.teachers.t1.id, w.teachers.t2.id, other.teachers.t1.id], due_on: ymdAdd(today, 14) });
    expect(a.status).toBe(200); expect(a.body.data.added).toBe(2);
    expect((await hr.post('/api/hr/people/training/assign', { course_id: course, user_ids: [w.teachers.t1.id] })).body.data.already).toBe(1);
    const t = (await hr.get('/api/hr/people/training')).body.data; expect(t.courses.map((c: any) => c.title)).toEqual(['Teaching robotics safely']); expect(t.assignments).toHaveLength(2);
  });
});

describe('16. HR helpdesk', () => {
  it('ordinary issues go to HR; harassment is visible only to the person and the owner', async () => {
    const a = await t1.post('/api/hr/people/tickets', { category: 'payroll', subject: 'PF number', body: 'Please share my PF number.' }); expect(a.status).toBe(201); expect(a.body.data.confidential).toBe(false);
    const b = await t2.post('/api/hr/people/tickets', { category: 'harassment', subject: 'Private matter', body: 'I need to report something.' }); expect(b.body.data.confidential).toBe(true);
    const seen = (await hr.get('/api/hr/people/tickets')).body.data; expect(seen.rows.map((r: any) => r.id)).toEqual([a.body.data.id]); expect(seen.hidden_confidential).toBe(1);
    expect((await hr.get(`/api/hr/people/tickets/${b.body.data.id}`)).status).toBe(404);
    expect((await w.admin.get('/api/hr/people/tickets')).body.data.rows.map((r: any) => r.id)).toContain(b.body.data.id);   // the owner
    expect((await t2.get(`/api/hr/people/tickets/${b.body.data.id}`)).status).toBe(200);
    expect((await hr.post(`/api/hr/people/tickets/${a.body.data.id}/messages`, { body: 'Checking with accounts', internal: true })).status).toBe(201);
    expect((await hr.post(`/api/hr/people/tickets/${a.body.data.id}/messages`, { body: 'It is MH/123/456' })).status).toBe(201);
    const view = (await t1.get(`/api/hr/people/tickets/${a.body.data.id}`)).body.data; expect(view.messages.map((m: any) => m.body)).toEqual(['Please share my PF number.', 'It is MH/123/456']);
    expect((await hr.patch(`/api/hr/people/tickets/${a.body.data.id}`, { status: 'resolved' })).status).toBe(200);
    expect((await hr.patch(`/api/hr/people/tickets/${b.body.data.id}`, { assigned_to: hrId })).status).toBe(404);
    expect((await w.admin.patch(`/api/hr/people/tickets/${b.body.data.id}`, { assigned_to: hrId })).status).toBe(400);   // only to an owner
  });
});

describe('12. letters and e-sign (employee)', () => {
  it('issues a salary certificate from a template and the employee signs a letter that needs signing', async () => {
    const t = (await hr.get('/api/hr/letters/templates')).body.data.templates; expect(t.length).toBeGreaterThanOrEqual(7);
    const appt = t.find((x: any) => x.kind === 'appointment'); const cert = t.find((x: any) => x.kind === 'salary_certificate');
    const pre = await hr.post('/api/hr/letters/preview', { template_id: cert.id, user_id: w.teachers.t1.id }); expect(pre.status).toBe(200); expect(pre.body.data.text).toMatch(/Teacher t1/);
    const c = await hr.post('/api/hr/letters', { template_id: cert.id, user_id: w.teachers.t1.id, values: { purpose: 'bank loan' } }); expect(c.status).toBe(201);
    const l = await hr.post('/api/hr/letters', { template_id: appt.id, user_id: w.teachers.t2.id, values: {} }); expect(l.status).toBe(201);
    const mine = (await t2.get('/api/hr/letters/mine/list')).body.data.find((x: any) => x.id === l.body.data.id); expect(mine.status).toBe('issued');
    expect((await t2.post(`/api/hr/letters/mine/${mine.id}/sign`, { signed_name: 'Someone Else', agree: true, body_sha256: mine.body_sha256 })).status).toBe(400);
    expect((await t1.post(`/api/hr/letters/mine/${mine.id}/sign`, { signed_name: 'Teacher t2', agree: true, body_sha256: mine.body_sha256 })).status).toBe(404);
    expect((await t2.post(`/api/hr/letters/mine/${mine.id}/sign`, { signed_name: 'teacher T2', agree: true, body_sha256: mine.body_sha256 })).status).toBe(200);
    const after = await queryOne(`SELECT status, signed_name, file_id FROM hr_letters WHERE id = $1`, [mine.id]); expect(after.status).toBe('signed'); expect(after.file_id).toBeTruthy();
  });
});

describe('10. hiring, offer signed online, hire in one step; 4. exit and settlement', () => {
  let candId = ''; let newUser = '';
  it('job → candidate → interview → offer letter signed by link and e-mailed code → hire creates the login and profile', async () => {
    const j = await hr.post('/api/hr/hiring/jobs', { title: 'Robotics trainer', department: 'Teaching', openings: 2 }); expect(j.status).toBe(201);
    const email = `cand-${uniq()}@test.dev`;
    const c = await hr.post('/api/hr/hiring/candidates', { job_id: j.body.data.id, full_name: 'Anil Kumar', email, phone: '9123456780', source: 'Referral' }); expect(c.status).toBe(201); candId = c.body.data.id;
    expect((await hr.post('/api/hr/hiring/candidates', { job_id: j.body.data.id, full_name: 'Anil again', email })).status).toBe(409);
    const iv = await hr.post(`/api/hr/hiring/candidates/${candId}/interviews`, { scheduled_at: `${ymdAdd(today, 1)}T11:00`, mode: 'video', interviewer_id: w.teachers.t1.id }); expect(iv.status).toBe(201);
    expect((await t2.post(`/api/hr/hiring/interviews/${iv.body.data.id}/feedback`, { rating: 5, feedback: 'Great', result: 'pass' })).status).toBe(403);
    expect((await t1.post(`/api/hr/hiring/interviews/${iv.body.data.id}/feedback`, { rating: 4, feedback: 'Strong with kids', result: 'pass' })).status).toBe(200);
    expect((await hr.post(`/api/hr/hiring/candidates/${candId}/hire`, {})).status).toBe(403);     // HR alone cannot create logins
    expect((await w.admin.post(`/api/hr/hiring/candidates/${candId}/hire`, {})).body.error.message).toMatch(/offer/);
    expect((await hr.patch(`/api/hr/hiring/candidates/${candId}`, { stage: 'offer', offer: { basic: 18000, hra: 6000, allowances: 1000, join_date: ymdAdd(today, 10) } })).status).toBe(200);
    const offerTpl = (await hr.get('/api/hr/letters/templates')).body.data.templates.find((x: any) => x.kind === 'offer');
    const of = await hr.post('/api/hr/letters', { template_id: offerTpl.id, candidate_id: candId, values: {} }); expect(of.status).toBe(201);
    expect((await w.admin.post(`/api/hr/hiring/candidates/${candId}/hire`, {})).body.error.code).toBe('NOT_SIGNED');
    // the link was e-mailed; find the token from the e-mail and use it
    const linkMail = await queryOne(`SELECT body_text, body_html FROM email_outbox WHERE org_id = $1 AND to_email = $2 ORDER BY created_at DESC LIMIT 1`, [w.orgId, email]);
    const token = String(linkMail.body_text ?? linkMail.body_html).match(/hr-letter\/([A-Za-z0-9_-]{20,64})/)![1];
    const page = await request(app).get(`/api/public/hr-letter/${token}`); expect(page.status).toBe(200); expect(page.body.data.body).toMatch(/Anil Kumar/);
    expect((await request(app).post(`/api/public/hr-letter/${token}/code`)).status).toBe(200);
    const codeMail = await queryOne(`SELECT subject FROM email_outbox WHERE org_id = $1 AND to_email = $2 AND subject LIKE 'Your signing code%' ORDER BY created_at DESC LIMIT 1`, [w.orgId, email]);
    const code = codeMail.subject.match(/(\d{6})/)[1]; const wrong = code === '000000' ? '111111' : '000000';
    const bad = await request(app).post(`/api/public/hr-letter/${token}`).send({ signed_name: 'Anil Kumar', code: wrong, agree: true, body_sha256: page.body.data.body_sha256 }); expect(bad.status).toBe(400);
    expect(Number((await queryOne(`SELECT attempts FROM hr_sign_codes WHERE letter_id = $1 ORDER BY created_at DESC LIMIT 1`, [of.body.data.id])).attempts)).toBe(1);
    const good = await request(app).post(`/api/public/hr-letter/${token}`).send({ signed_name: 'Anil Kumar', code, agree: true, body_sha256: page.body.data.body_sha256 }); expect(good.body.error).toBeUndefined();
    expect((await request(app).get(`/api/public/hr-letter/${token}/pdf`)).headers['content-type']).toMatch(/pdf/);
    const usersBefore = Number((await queryOne(`SELECT COUNT(*) AS n FROM users WHERE org_id = $1`, [w.orgId])).n);
    const h = await w.admin.post(`/api/hr/hiring/candidates/${candId}/hire`, { role: 'teacher', reporting_manager_id: w.teachers.t1.id }); expect(h.status).toBe(201);
    expect(h.body.data.temporary_password).toBeTruthy(); newUser = h.body.data.user_id; expect(h.body.data.onboarding_steps).toBeGreaterThan(0);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM users WHERE org_id = $1`, [w.orgId])).n)).toBe(usersBefore + 1);
    const e = (await hr.get(`/api/hr/employees/${newUser}`)).body.data; expect(e.employee.pay.basic).toBe(18000); expect(e.employee.designation).toBe('Robotics trainer');
    expect(e.documents.length).toBeGreaterThan(0);     // the signed offer moved to their documents
    expect((await w.admin.post(`/api/hr/hiring/candidates/${candId}/hire`, {})).status).toBe(409);
    const fresh = client(await login(e.employee.email ?? (await queryOne(`SELECT email FROM users WHERE id = $1`, [newUser])).email, h.body.data.temporary_password));
    expect((await fresh.get('/api/hr/me')).body.data.employee.employee_code).toBe(h.body.data.employee_code);
  });
  it('exit: checklist, settlement worked out with leave encashment, gratuity and the advance; paying it issues the relieving letter', async () => {
    const exit = ymdAdd(today, 5);
    expect((await hr.post(`/api/hr/employees/${w.teachers.t1.id}/exit`, { exit_date: exit })).status).toBe(200);
    expect((await hr.get('/api/hr/people/checklists')).body.data.open.some((g: any) => g.user_id === w.teachers.t1.id && g.kind === 'exit')).toBe(true);
    const c = await hr.post(`/api/hr/money/settlements/${w.teachers.t1.id}/compute`); expect(c.status).toBe(200);
    const s = (await hr.get(`/api/hr/money/settlements/${w.teachers.t1.id}`)).body.data;
    expect(s.gratuity).toBeGreaterThan(0); expect(s.advance).toBe(2000); expect(s.encash_days).toBeGreaterThan(0);
    expect(s.net).toBeCloseTo(s.salary + s.encash + s.gratuity + s.claims + s.other_add - s.advance - s.notice_recovery - s.other_deduct, 1);
    expect((await hr.post(`/api/hr/money/settlements/${w.teachers.t1.id}/approve`)).status).toBe(403);
    expect((await w.admin.post(`/api/hr/money/settlements/${w.teachers.t1.id}/approve`)).status).toBe(200);
    expect((await hr.post(`/api/hr/money/settlements/${w.teachers.t1.id}/compute`)).status).toBe(409);
    const p = await w.admin.post(`/api/hr/money/settlements/${w.teachers.t1.id}/mark-paid`, { payment_ref: 'UTR-FNF' }); expect(p.status).toBe(200);
    const rel = await queryOne(`SELECT status, kind FROM hr_letters WHERE org_id = $1 AND user_id = $2 AND kind = 'relieving'`, [w.orgId, w.teachers.t1.id]); expect(rel).toBeTruthy();
    expect((await queryOne(`SELECT status FROM hr_advances WHERE org_id = $1 AND user_id = $2`, [w.orgId, w.teachers.t1.id])).status).toBe('closed');
  });
  it('gratuity follows the five-year rule and the cap', () => {
    expect(gratuityPaise(3_000_000, '2022-01-01', '2026-12-31')).toBe(0);
    expect(gratuityPaise(2_600_000, '2019-01-01', '2026-01-01')).toBe(Math.round(2_600_000 * 15 / 26 * 7));
    expect(gratuityPaise(1_000_000_00, '1990-01-01', '2026-01-01')).toBe(2_000_000_00);
  });
});
