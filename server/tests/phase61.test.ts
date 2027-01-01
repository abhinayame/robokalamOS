import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { setAiRunner } from '../src/lib/ai.js';
import { todayIn } from '../src/modules/fees/money.js';
import { zonedToUtc } from '../src/modules/attendance/time.js';
import { runMilestonesOnce } from '../src/modules/hr/grow.js';
import { cleanBill, runSubstitutesOnce } from '../src/modules/hr/timex.js';
import { PASSWORD, app, buildWorld, client, login, uniq, type World } from './helpers.js';

/** Phase 61: bank files, statutory challans, 24Q, 12BB, exit letters, timesheets, extra time, approval chains, OKRs, 9-box, headcount,
 *  skills, travel, bill reading, milestones, exit interviews, trainer profit and substitutes. */
let w: World; let hr: ReturnType<typeof client>; let t1: ReturnType<typeof client>; let t2: ReturnType<typeof client>; let t3: ReturnType<typeof client>;
let t1Id = ''; let t2Id = ''; let t3Id = ''; let hrId = ''; let adminId = ''; let today = ''; let tokT1 = '';
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const prevMonth = (m: string) => { const [y, mm] = m.split('-').map(Number); return mm === 1 ? `${y! - 1}-12` : `${y}-${String(mm! - 1).padStart(2, '0')}`; };
const fyOf = (m: string) => { const y = Number(m.slice(0, 4)); const s = Number(m.slice(5)) >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 1)]);
const raw = (tok: string, url: string, body: Buffer) => request(app).post(url).set('Authorization', `Bearer ${tok}`).set('Content-Type', 'application/octet-stream').send(body);
const notes = async (userId: string, like: string) => Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE $2`, [userId, like])).n);

beforeAll(async () => {
  w = await buildWorld();
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Priya HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); hrId = r.body.data.id;
  hr = client(await login(email)); tokT1 = await login(w.teachers.t1.email); t1 = client(tokT1); t2 = client(await login(w.teachers.t2.email));
  t1Id = w.teachers.t1.id; t2Id = w.teachers.t2.id;
  const t3r = await w.admin.post('/api/teachers', { full_name: 'Teacher Three', email: `t3-${uniq()}@test.dev`, password: PASSWORD }); t3Id = t3r.body.data.id; t3 = client(await login(t3r.body.data.email));
  adminId = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail])).id;
  for (const uid of [t1Id, t2Id, t3Id, adminId, hrId]) {
    const a = await hr.post('/api/hr/employees', { user_id: uid, department: uid === hrId || uid === adminId ? 'Office' : 'Teaching', designation: 'Trainer', week_offs: [], join_date: '2024-01-01', basic: 20000, hra: 5000, allowances: 5000 });
    if (a.status !== 201) throw new Error(JSON.stringify(a.body));
  }
  today = todayIn('Asia/Kolkata');
});
afterAll(() => setAiRunner(null));

describe('1. bank salary file', () => {
  it('builds the file in a bank layout from salaries that were sent, with the right transfer codes; drafts are not paid', async () => {
    const month = prevMonth(today.slice(0, 7));
    await hr.put(`/api/hr/money/bank/${t1Id}`, { bank_account_name: 'T One', bank_account_no: '123456789012', bank_ifsc: 'HDFC0001234' });
    await hr.put(`/api/hr/money/bank/${t2Id}`, { bank_account_name: 'T Two', bank_account_no: '998877665544', bank_ifsc: 'SBIN0004321' });
    const layouts = (await hr.get('/api/hr/payx/bank-layouts')).body.data;
    expect(layouts.presets.map((p: any) => p.id)).toEqual(expect.arrayContaining(['preset:hdfc', 'preset:icici', 'preset:sbi', 'preset:axis']));
    expect((await hr.get(`/api/hr/payx/bank-file?month=${month}&layout=preset:hdfc`)).status).toBe(403);   // only the payroll confirmer downloads it
    expect((await w.admin.get(`/api/hr/payx/bank-file?month=${month}&layout=preset:hdfc`)).status).toBe(400);   // nothing sent yet
    expect((await hr.post('/api/hr/payroll/generate', { month })).status).toBe(200);
    const rows = (await hr.get(`/api/hr/payroll?month=${month}`)).body.data.rows.filter((r: any) => [t1Id, t2Id].includes(r.user_id));
    expect((await hr.post('/api/hr/payroll/submit', { ids: rows.map((r: any) => r.id) })).status).toBe(200);
    const f = await w.admin.get(`/api/hr/payx/bank-file?month=${month}&layout=preset:hdfc`);
    expect(f.status).toBe(200); const text = String(f.text);
    const lines = text.trim().split(/\r?\n/);
    expect(lines).toHaveLength(2);                                      // HDFC layout has no header; only the two sent salaries
    expect(lines.find((l) => l.includes('123456789012'))!.startsWith('I')).toBe(true);    // HDFC to HDFC: same-bank transfer
    expect(lines.find((l) => l.includes('998877665544'))!.startsWith('N')).toBe(true);    // to SBI: NEFT
    // a custom layout
    const bad = await hr.put('/api/hr/payx/bank-layouts', { layouts: [{ id: 'mine', name: 'Mine', delimiter: ';', header: true, columns: [{ label: 'A', field: 'amount' }] }] });
    expect(bad.status).toBe(400);
    expect((await hr.put('/api/hr/payx/bank-layouts', { layouts: [{ id: 'mine', name: 'My bank', delimiter: '|', header: true, columns: [{ label: 'Name', field: 'beneficiary_name' }, { label: 'Amt', field: 'amount' }] }] })).status).toBe(200);
    const c = String((await w.admin.get(`/api/hr/payx/bank-file?month=${month}&layout=mine`)).text).trim().split(/\r?\n/);
    expect(c[0]).toBe('Name|Amt'); expect(c).toHaveLength(3);
  });
});

describe('2. state PT, LWF and challans', () => {
  it('uses the state slabs and LWF rule of the person\'s work state; the challan adds them up by state', async () => {
    const month = today.slice(0, 7); const mm = Number(month.slice(5));
    await exec(`UPDATE hr_settings SET pt_enabled = TRUE WHERE org_id = $1`, [w.orgId]);   // the state slabs apply when PT is on
    const s = await hr.put('/api/hr/payx/statutory', { pt_state_slabs: { Telangana: { slabs: [{ upto: 15000, amount: 0 }, { upto: 20000, amount: 150 }, { upto: null, amount: 200 }], february_amount: null } },
      lwf_enabled: true, lwf_rules: { Telangana: { employee: 2, employer: 5, months: [mm] } }, challan_rates: { pf_admin_percent: 0.5, edli_percent: 0.5 }, tan: 'HYDA12345B' });
    expect(s.status).toBe(200);
    expect((await hr.put(`/api/hr/payx/employees/${t1Id}/statutory`, { work_state: 'Telangana', esic_no: '1234' })).status).toBe(400);
    expect((await hr.put(`/api/hr/payx/employees/${t1Id}/statutory`, { work_state: 'Telangana', esic_no: '1234567890' })).status).toBe(200);
    expect((await hr.post('/api/hr/payroll/generate', { month })).status).toBe(200);
    const rows = (await hr.get(`/api/hr/payroll?month=${month}`)).body.data.rows;
    const r1 = rows.find((r: any) => r.user_id === t1Id); const r2 = rows.find((r: any) => r.user_id === t2Id);
    expect(r1).toMatchObject({ work_state: 'Telangana', pt: 200, lwf: 2, lwf_employer: 5 });
    expect(r2.lwf).toBe(0);                                              // no work state: no state rule applies
    const c = (await hr.get(`/api/hr/payx/challans?month=${month}`)).body.data;
    expect(c.lwf).toEqual([expect.objectContaining({ state: 'Telangana', people: 1, employee: 2, employer: 5, total: 7 })]);
    expect(c.pt.find((p: any) => p.state === 'Telangana')).toMatchObject({ people: 1, amount: 200 });
    expect(c.draft_rows).toBeGreaterThan(0); expect(c.notes.join(' ')).toMatch(/drafts/);
  });
});

describe('3. TDS deposits and 24Q figures', () => {
  it('records challans and gives the quarter\'s deductee rows; the CSV downloads', async () => {
    const month = prevMonth(today.slice(0, 7)); const fy = fyOf(month);
    await exec(`UPDATE hr_payroll SET tds_paise = 150000 WHERE org_id = $1 AND user_id = $2 AND pay_month = $3`, [w.orgId, t1Id, month]);
    await exec(`UPDATE hr_employees SET pan = 'ABCDE1234F' WHERE user_id = $1`, [t1Id]);
    expect((await hr.post('/api/hr/payx/tds-deposits', { pay_month: month, amount: 1500, bsr_code: '12345', challan_serial: '00001', deposited_on: today })).status).toBe(400);
    const d = await hr.post('/api/hr/payx/tds-deposits', { pay_month: month, amount: 1500, bsr_code: '0510308', challan_serial: '00001', deposited_on: today }); expect(d.status).toBe(201);
    const q = Math.floor(((Number(month.slice(5)) + 8) % 12) / 3) + 1;
    const r = (await hr.get(`/api/hr/payx/24q?fy=${fy}&quarter=${q}`)).body.data;
    expect(r.annexure_1.find((x: any) => x.pan === 'ABCDE1234F' && x.month === month)).toMatchObject({ tds: 1500 });
    expect(r.by_month.find((m: any) => m.month === month)).toMatchObject({ tds_deducted: 1500, deposited: 1500 });
    expect(r.by_month.find((m: any) => m.month === month).challans[0].bsr_code).toBe('0510308');
    const csv = await hr.get(`/api/hr/payx/24q?fy=${fy}&quarter=${q}&format=csv`); expect(csv.status).toBe(200); expect(String(csv.text)).toContain('ABCDE1234F');
    expect(JSON.stringify(r)).toMatch(/not filed|file it|figures/i);
  });
});

describe('4. Form 12BB', () => {
  it('checks the form against the declaration and proofs; signing needs the person\'s own name; the PDF downloads', async () => {
    const fy = fyOf(today.slice(0, 7));
    expect((await t1.get(`/api/hr/payx-me/12bb?fy=${fy}`)).body.data.checks.some((c: any) => c.level === 'block')).toBe(true);   // no declaration yet
    expect((await t1.put('/api/hr/my/tax', { fy, regime: 'old', items: [{ section: 'HRA', label: 'Rent', declared: 180000 }, { section: '80C', label: 'PPF', declared: 50000 }] })).status).toBe(200);
    let bb = (await t1.get(`/api/hr/payx-me/12bb?fy=${fy}`)).body.data;
    expect(bb.checks.map((c: any) => c.text).join(' ')).toMatch(/rent you pay/);
    expect((await t1.put('/api/hr/payx-me/12bb', { fy, rent_monthly: 15000, rent_months: 12, landlord_name: 'Ravi', landlord_address: 'Hyderabad' })).status).toBe(200);
    bb = (await t1.get(`/api/hr/payx-me/12bb?fy=${fy}`)).body.data;
    expect(bb.checks.map((c: any) => c.text).join(' ')).toMatch(/landlord's PAN/);
    expect((await t1.post('/api/hr/payx-me/12bb/sign', { fy, name: 'Teacher t1', place: 'Hyderabad' })).status).toBe(400);   // still blocked
    expect((await t1.put('/api/hr/payx-me/12bb', { fy, rent_monthly: 15000, rent_months: 12, landlord_name: 'Ravi', landlord_address: 'Hyderabad', landlord_pan: 'PQRSX6789K' })).status).toBe(200);
    bb = (await t1.get(`/api/hr/payx-me/12bb?fy=${fy}`)).body.data;
    expect(bb.checks.filter((c: any) => c.level === 'block')).toEqual([]);
    expect(bb.checks.some((c: any) => /no proof/.test(c.text))).toBe(true);
    expect((await t1.post('/api/hr/payx-me/12bb/sign', { fy, name: 'Someone Else', place: 'Hyderabad' })).status).toBe(400);
    expect((await t1.post('/api/hr/payx-me/12bb/sign', { fy, name: 'Teacher t1', place: 'Hyderabad' })).status).toBe(200);
    const pdf = await hr.get(`/api/hr/payx/12bb/${t1Id}/pdf?fy=${fy}`); expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toMatch(/pdf/);
    expect((await t2.get(`/api/hr/payx/12bb/${t1Id}?fy=${fy}`)).status).toBe(403);
    // a change after signing clears the signature
    expect((await t1.put('/api/hr/payx-me/12bb', { fy, rent_monthly: 16000, rent_months: 12, landlord_name: 'Ravi', landlord_address: 'Hyderabad', landlord_pan: 'PQRSX6789K' })).status).toBe(200);
    expect((await t1.get(`/api/hr/payx-me/12bb?fy=${fy}`)).body.data.form.signed_at).toBeNull();
  });
});

describe('6. timesheets', () => {
  let partnerId = ''; let wsId = '';
  it('staff log time per school or workshop; HR approves; the report prices time and billing', async () => {
    partnerId = newId(); await exec(`INSERT INTO demo_partners (id, org_id, name, code) VALUES ($1,$2,'Green Valley School',$3)`, [partnerId, w.orgId, `GV${uniq()}`.slice(0, 20)]);
    wsId = newId(); await exec(`INSERT INTO school_workshops (id, org_id, partner_id, school_name, workshop_date, trainer_id, status, pay_status, paid_paise, quote_total_paise, trainer_travel_paise) VALUES ($1,$2,$3,'Green Valley School',$4,$5,'done','paid',5000000,5000000,50000)`,
      [wsId, w.orgId, partnerId, today, t1Id]);
    expect((await t1.post('/api/hr/timex-me/timesheets', { work_date: addDays(today, 1), project_kind: 'internal', label: 'x', minutes: 60 })).status).toBe(400);   // future
    expect((await t1.post('/api/hr/timex-me/timesheets', { work_date: today, project_kind: 'school', minutes: 60 })).status).toBe(400);   // which school?
    const a = await t1.post('/api/hr/timex-me/timesheets', { work_date: today, project_kind: 'workshop', project_id: wsId, minutes: 240, billable: true }); expect(a.status).toBe(201);
    const b = await t1.post('/api/hr/timex-me/timesheets', { work_date: today, project_kind: 'internal', label: 'Lesson planning', minutes: 120 }); expect(b.status).toBe(201);
    expect((await t1.post('/api/hr/timex-me/timesheets', { work_date: today, project_kind: 'internal', label: 'Too much', minutes: 1200 })).status).toBe(400);   // over 24h
    expect((await t1.post('/api/hr/timex/timesheets/decide', { ids: [a.body.data.id], decision: 'approved' })).status).toBe(403);
    expect((await hr.put('/api/hr/timex/bill-rates', { project_kind: 'school', project_id: partnerId, rate: 1000 })).status).toBe(200);
    expect((await hr.post('/api/hr/timex/timesheets/decide', { ids: [a.body.data.id, b.body.data.id], decision: 'approved' })).body.data.decided).toBe(2);
    expect((await t1.del(`/api/hr/timex-me/timesheets/${a.body.data.id}`)).status).toBe(404);   // approved entries stay
    const rep = (await hr.get(`/api/hr/timex/timesheets/report?from=${today}&to=${today}`)).body.data;
    const school = rep.schools.find((s: any) => s.key === `p:${partnerId}`);
    expect(school).toMatchObject({ hours: 4, billable_hours: 4, billing: 4000 });    // school rate used for its workshop
    expect(school.cost).toBeGreaterThan(0);
    expect(rep.people.find((p: any) => p.key === t1Id).hours).toBe(6);
  });
  it('17. trainer profit counts only paid workshop revenue and the workshop share of pay', async () => {
    const quoted = newId(); await exec(`INSERT INTO school_workshops (id, org_id, school_name, workshop_date, trainer_id, status, pay_status, quote_total_paise) VALUES ($1,$2,'Hill School',$3,$4,'confirmed','none',3000000)`, [quoted, w.orgId, today, t1Id]);
    const m = today.slice(0, 7);
    const r = (await hr.get(`/api/hr/grow/trainer-profit?from=${m}&to=${m}`)).body.data;
    const me = r.trainers.find((t: any) => t.user_id === t1Id);
    expect(me).toMatchObject({ workshops: 2, revenue: 50000, quoted_unpaid: 30000, travel_workshops: 500, uses_timesheets: true, workshop_share_percent: 67 });
    expect(me.profit).toBeCloseTo(me.revenue - me.cost, 2);
    expect(r.schools.find((s: any) => s.key === `p:${partnerId}`)).toMatchObject({ revenue: 50000, travel: 500 });
    expect(r.notes.join(' ')).toMatch(/Razorpay/);
    expect((await t1.get(`/api/hr/grow/trainer-profit?from=${m}&to=${m}`)).status).toBe(403);
  });
});

describe('7. extra time from attendance', () => {
  it('finds days worked beyond the shift and shows them claimed after a request', async () => {
    const d = addDays(today, -3); const tz = 'Asia/Kolkata';
    await exec(`UPDATE hr_employees SET shift_start = '09:00', shift_end = '17:00' WHERE user_id = $1`, [t2Id]);
    await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at, check_out_at, minutes, source) VALUES ($1,$2,$3,$4,'office',$5,$6,600,'self')`,
      [newId(), w.orgId, t2Id, d, zonedToUtc(d, '09:00', tz), zonedToUtc(d, '19:00', tz)]);
    const month = d.slice(0, 7);
    let x = (await t2.get(`/api/hr/timex-me/extra-time?month=${month}`)).body.data.days.find((y: any) => y.date === d);
    expect(x).toMatchObject({ extra_minutes: 120, off_day: false, claimed: [] });
    await exec(`UPDATE hr_settings SET ot_enabled = TRUE WHERE org_id = $1`, [w.orgId]);   // overtime claims need overtime pay on
    const r = await t2.post('/api/hr/me/requests', { kind: 'overtime', work_date: d, minutes: 120, reason: 'Parent meeting ran late' });
    expect(r.status).toBe(201);
    x = (await t2.get(`/api/hr/timex-me/extra-time?month=${month}`)).body.data.days.find((y: any) => y.date === d);
    expect(x.claimed[0]).toMatchObject({ kind: 'overtime', status: 'pending' });
    expect((await t2.post(`/api/hr/me/requests/${r.body.data.id}/cancel`)).status).toBe(200);
    const all = (await hr.get(`/api/hr/timex/extra-time?month=${month}`)).body.data.people.find((p: any) => p.user_id === t2Id);
    expect(all.days.length).toBeGreaterThan(0);
  });
});

describe('8. multi-step approvals', () => {
  let claimId = ''; let ruleId = '';
  it('a claim over the threshold needs the manager, then HR; the inbox shows it to whoever is next', async () => {
    await exec(`UPDATE hr_employees SET reporting_manager_id = $2 WHERE user_id = $1`, [t1Id, t2Id]);
    const rule = await hr.post('/api/hr/timex/approval-rules', { kind: 'claim', min_amount: 2000, steps: ['manager', 'hr'] }); expect(rule.status).toBe(201); ruleId = rule.body.data.id;
    expect((await hr.post('/api/hr/timex/approval-rules', { kind: 'claim', min_amount: 2000, steps: ['hr'] })).status).toBe(409);
    expect((await hr.post('/api/hr/timex/approval-rules', { kind: 'claim', steps: ['hr', 'hr'] })).status).toBe(400);
    const small = await t1.post('/api/hr/money/claims/mine', { category: 'food', amount: 300, spent_on: today, description: 'Lunch at camp' }); expect(small.status).toBe(201);
    const c = await t1.post('/api/hr/money/claims/mine', { category: 'kits', amount: 4500, spent_on: today, description: 'Robot kit parts' }); expect(c.status).toBe(201); claimId = c.body.data.id;
    // small claim: no chain, HR decides it as before
    expect((await hr.post(`/api/hr/money/claims/${small.body.data.id}/decide`, { decision: 'approved' })).body.data).toEqual({ saved: true });
    // big claim: HR cannot jump the manager step
    expect((await hr.post(`/api/hr/money/claims/${claimId}/decide`, { decision: 'approved' })).status).toBe(403);
    const inbox2 = (await t2.get('/api/hr/timex/approvals/inbox')).body.data; expect(inbox2.find((i: any) => i.id === claimId)).toMatchObject({ mine: true, step_no: 1, of: 2 });
    expect((await t3.post(`/api/hr/timex/approvals/claim/${claimId}/decide`, { decision: 'approved' })).status).toBe(403);
    expect((await t1.post(`/api/hr/timex/approvals/claim/${claimId}/decide`, { decision: 'approved' })).status).toBe(403);   // own claim
    const s1 = await t2.post(`/api/hr/timex/approvals/claim/${claimId}/decide`, { decision: 'approved', note: 'Kit was needed' });
    expect(s1.body.data).toMatchObject({ saved: true, waiting_for: 'HR', step_no: 2 });
    expect((await queryOne(`SELECT status FROM hr_claims WHERE id = $1`, [claimId])).status).toBe('pending');
    expect(await notes(hrId, 'Waiting for your approval:%')).toBeGreaterThan(0);
    expect((await t2.post(`/api/hr/timex/approvals/claim/${claimId}/decide`, { decision: 'approved' })).status).toBe(403);   // step 2 is HR's
    expect((await hr.get('/api/hr/timex/approvals/inbox')).body.data.find((i: any) => i.id === claimId)).toMatchObject({ mine: true, waiting_for: 'HR' });
    expect((await hr.post(`/api/hr/timex/approvals/claim/${claimId}/decide`, { decision: 'approved' })).body.data).toEqual({ saved: true });
    expect((await queryOne(`SELECT status FROM hr_claims WHERE id = $1`, [claimId])).status).toBe('approved');
    const st = (await hr.get(`/api/hr/timex/approvals/status?kind=claim&ids=${claimId}`)).body.data[claimId];
    expect(st.steps.map((s: any) => s.status)).toEqual(['approved', 'approved']); expect(st.waiting_for).toBeNull();
  });
  it('a rejection at the first step rejects the request; switching the rule off brings back the single decision', async () => {
    const c = await t1.post('/api/hr/money/claims/mine', { category: 'travel', amount: 2500, spent_on: today, description: 'Cab to school' });
    expect((await t2.post(`/api/hr/timex/approvals/claim/${c.body.data.id}/decide`, { decision: 'rejected', note: 'Use the bus' })).body.data).toEqual({ saved: true });
    expect((await queryOne(`SELECT status FROM hr_claims WHERE id = $1`, [c.body.data.id])).status).toBe('rejected');
    expect((await hr.patch(`/api/hr/timex/approval-rules/${ruleId}`, { active: false })).status).toBe(200);
    const d = await t1.post('/api/hr/money/claims/mine', { category: 'travel', amount: 2600, spent_on: today, description: 'Cab again' });
    expect((await hr.post(`/api/hr/money/claims/${d.body.data.id}/decide`, { decision: 'rejected' })).body.data).toEqual({ saved: true });
    await exec(`UPDATE hr_employees SET reporting_manager_id = NULL WHERE user_id = $1`, [t1Id]);
  });
});

describe('13. travel and advances', () => {
  it('request, approve, pay the advance, add bills to the trip, settle: the advance is recovered with salary', async () => {
    expect((await t1.post('/api/hr/timex-me/travel', { purpose: 'Workshop at Warangal', from_place: 'Hyderabad', to_place: 'Warangal', depart_on: addDays(today, 2), return_on: addDays(today, 1), mode: 'bus', estimate: 3000 })).status).toBe(400);
    expect((await t1.post('/api/hr/timex-me/travel', { purpose: 'Workshop at Warangal', from_place: 'Hyderabad', to_place: 'Warangal', depart_on: today, return_on: today, mode: 'bus', estimate: 3000, advance: 5000 })).status).toBe(400);
    const t = await t1.post('/api/hr/timex-me/travel', { purpose: 'Workshop at Warangal', from_place: 'Hyderabad', to_place: 'Warangal', depart_on: today, return_on: addDays(today, 1), mode: 'bus', estimate: 3000, advance: 2000 });
    expect(t.status).toBe(201); const id = t.body.data.id;
    expect((await t1.post('/api/hr/money/claims/mine', { category: 'travel', amount: 800, spent_on: today, description: 'Bus', travel_id: id })).status).toBe(400);   // trip not approved yet
    expect((await w.admin.post(`/api/hr/timex/travel/${id}/pay-advance`, { amount: 2000, paid_on: today, reference: 'UPI123' })).status).toBe(409);
    expect((await hr.post(`/api/hr/timex/travel/${id}/decide`, { decision: 'approved' })).body.data).toEqual({ saved: true });
    expect((await hr.post(`/api/hr/timex/travel/${id}/pay-advance`, { amount: 2000, paid_on: today, reference: 'UPI123' })).status).toBe(403);   // the confirmer pays
    expect((await w.admin.post(`/api/hr/timex/travel/${id}/pay-advance`, { amount: 2000, paid_on: today, reference: 'UPI123' })).status).toBe(200);
    expect((await t1.post(`/api/hr/timex-me/travel/${id}/cancel`)).status).toBe(409);
    const c1 = await t1.post('/api/hr/money/claims/mine', { category: 'travel', amount: 800, spent_on: today, description: 'Bus both ways', travel_id: id }); expect(c1.status).toBe(201);
    const c2 = await t1.post('/api/hr/money/claims/mine', { category: 'food', amount: 700, spent_on: today, description: 'Meals', travel_id: id }); expect(c2.status).toBe(201);
    expect((await hr.post(`/api/hr/timex/travel/${id}/settle`, {})).status).toBe(409);   // bills still waiting
    await hr.post(`/api/hr/money/claims/${c1.body.data.id}/decide`, { decision: 'approved' }); await hr.post(`/api/hr/money/claims/${c2.body.data.id}/decide`, { decision: 'approved' });
    const d = (await hr.get(`/api/hr/timex/travel/${id}`)).body.data; expect(d.claims).toMatchObject({ approved: 1500, pending: 0, count: 2 }); expect(d.claim_list).toHaveLength(2);
    const s = await hr.post(`/api/hr/timex/travel/${id}/settle`, { note: 'All bills in' });
    expect(s.body.data).toMatchObject({ bills: 1500, advance: 2000, balance: -500 });
    const adv = await queryOne(`SELECT * FROM hr_advances WHERE id = (SELECT settle_advance_id FROM hr_travel WHERE id = $1)`, [id]);
    expect(adv).toMatchObject({ kind: 'advance', status: 'active', instalments: 1 }); expect(Number(adv.amount_paise)).toBe(200000);
    expect((await hr.post(`/api/hr/timex/travel/${id}/settle`, {})).status).toBe(409);
    expect((await t1.get('/api/hr/timex-me/travel')).body.data.find((x: any) => x.id === id).status).toBe('settled');
  });
});

describe('14. reading a bill photo', () => {
  it('without the AI key the photo is attached and nothing is filled in', async () => {
    const r = await raw(tokT1, '/api/hr/timex-me/bill-read?name=bill.png', png);
    expect(r.status).toBe(201);
    if (r.body.data.ai === false) expect(r.body.data.read).toBeNull();
  });
  it('with AI, only checked values are kept; the claim uses the photo and the read can be used once', async () => {
    setAiRunner((async () => ({ readable: true, amount: 1234.5, date: '2099-01-01', gstin: '36ABCDE1234F1Z5', vendor: '  Sri Ganesh Stores ' })) as any);
    const r = await raw(tokT1, '/api/hr/timex-me/bill-read?name=bill.png', png);
    expect(r.body.data).toMatchObject({ ai: true, read: { amount: 1234.5, date: null, gstin: '36ABCDE1234F1Z5', vendor: 'Sri Ganesh Stores' } });   // a future date is dropped
    expect(r.body.data.note).toMatch(/Check every value/);
    const c = await t1.post('/api/hr/money/claims/mine', { category: 'kits', amount: 1200, spent_on: today, description: 'Batteries', bill_read_id: r.body.data.bill_read_id, gstin: '36ABCDE1234F1Z5', vendor: 'Sri Ganesh Stores' });
    expect(c.status).toBe(201);
    const mine = (await t1.get('/api/hr/money/claims/mine')).body.data.find((x: any) => x.id === c.body.data.id);
    expect(mine.bill_read).toMatchObject({ amount: 1234.5, differs: true }); expect(mine.receipt_file_id).toBe(r.body.data.file_id);
    expect((await t1.post('/api/hr/money/claims/mine', { category: 'kits', amount: 1200, spent_on: today, description: 'Again', bill_read_id: r.body.data.bill_read_id })).status).toBe(409);
    expect((await t2.post('/api/hr/money/claims/mine', { category: 'kits', amount: 1200, spent_on: today, description: 'Not mine', bill_read_id: r.body.data.bill_read_id })).status).toBe(404);
    setAiRunner((async () => ({ readable: false, amount: null, date: null, gstin: null, vendor: null })) as any);
    expect((await raw(tokT1, '/api/hr/timex-me/bill-read?name=x.png', png)).body.data.read).toBeNull();
    setAiRunner(null);
  });
  it('cleanBill drops what fails a check', () => {
    expect(cleanBill({ readable: true, amount: -5, date: '2026-13-40', gstin: 'XYZ', vendor: '' }, '2026-06-01')).toBeNull();
    expect(cleanBill({ readable: true, amount: 99, date: '2026-05-31', gstin: null, vendor: null }, '2026-06-01')).toEqual({ amount: 99, date: '2026-05-31', gstin: null, vendor: null });
  });
});

describe('18. substitutes for a trainer on leave', () => {
  let sessionId = ''; let needId = ''; let leaveId = '';
  it('approving the leave offers the class and workshop to free trainers; the first to accept takes it and can open the batch', async () => {
    const day = addDays(today, 5); const tz = 'Asia/Kolkata';
    expect((await w.admin.post(`/api/batches/${w.batches.pyB}/teachers`, { teacher_id: t1Id, role: 'lead' })).status).toBeLessThan(300);
    sessionId = newId();
    await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Python class',$4,$5,'scheduled',$6)`,
      [sessionId, w.orgId, w.batches.pyB, zonedToUtc(day, '17:00', tz), zonedToUtc(day, '18:30', tz), adminId]);
    const ws = newId(); await exec(`INSERT INTO school_workshops (id, org_id, school_name, workshop_date, trainer_id, status) VALUES ($1,$2,'Lake School',$3,$4,'confirmed')`, [ws, w.orgId, day, t1Id]);
    // t3 is busy at that time with another class: not offered
    expect((await w.admin.post(`/api/batches/${w.batches.aiC}/teachers`, { teacher_id: t3Id, role: 'lead' })).status).toBeLessThan(300);
    await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'AI class',$4,$5,'scheduled',$6)`,
      [newId(), w.orgId, w.batches.aiC, zonedToUtc(day, '17:30', tz), zonedToUtc(day, '18:30', tz), adminId]);
    const l = await t1.post('/api/hr/me/leaves', { leave_type: 'casual', from_date: day, to_date: day, reason: 'Wedding' }); expect(l.status).toBe(201); leaveId = l.body.data.id;
    const d = await hr.post(`/api/hr/leaves/${leaveId}/decide`, { decision: 'approved' });
    expect(d.status).toBe(200); expect(d.body.data.substitutes).toMatchObject({ needs: 2 });
    const needs = (await hr.get('/api/hr/timex/substitutes')).body.data.filter((n: any) => n.absent_user_id === t1Id);
    const cls = needs.find((n: any) => n.kind === 'class'); needId = cls.id;
    expect(cls.offers.map((o: any) => o.user_id)).toContain(t2Id); expect(cls.offers.map((o: any) => o.user_id)).not.toContain(t3Id);
    const offers = (await t2.get('/api/hr/timex-me/substitute')).body.data; const mine = offers.find((o: any) => o.id === needId);
    expect(mine).toMatchObject({ open: true, offer_status: 'offered' });
    // t2 cannot see the batch before accepting
    expect((await t2.get(`/api/batches/${w.batches.pyB}`)).status).not.toBe(200);
    expect((await t2.post(`/api/hr/timex-me/substitute/${mine.offer_id}/accept`)).status).toBe(200);
    expect((await t2.post(`/api/hr/timex-me/substitute/${mine.offer_id}/accept`)).status).toBe(409);
    expect((await queryOne(`SELECT substitute_user_id FROM class_sessions WHERE id = $1`, [sessionId])).substitute_user_id).toBe(t2Id);
    expect((await queryOne(`SELECT status, role FROM teacher_batch_memberships WHERE batch_id = $1 AND teacher_user_id = $2`, [w.batches.pyB, t2Id]))).toMatchObject({ status: 'active', role: 'co' });
    expect((await queryOne(`SELECT status, access_mode FROM hr_sub_needs WHERE id = $1`, [needId]))).toMatchObject({ status: 'filled', access_mode: 'added' });
    expect(await notes(t1Id, '% will take %')).toBeGreaterThan(0);
    // the workshop goes to whoever accepts it
    const wsNeed = needs.find((n: any) => n.kind === 'workshop');
    const wsOffer = (await t2.get('/api/hr/timex-me/substitute')).body.data.find((o: any) => o.id === wsNeed.id);
    if (wsOffer) { expect((await t2.post(`/api/hr/timex-me/substitute/${wsOffer.offer_id}/accept`)).status).toBe(200); expect((await queryOne(`SELECT trainer_id FROM school_workshops WHERE id = $1`, [ws])).trainer_id).toBe(t2Id); }
  });
  it('after the class the temporary access is removed; approving the same leave twice is impossible', async () => {
    await exec(`UPDATE class_sessions SET starts_at = DATE_SUB(NOW(3), INTERVAL 50 HOUR), ends_at = DATE_SUB(NOW(3), INTERVAL 48 HOUR) WHERE id = $1`, [sessionId]);
    const r = await runSubstitutesOnce(); expect(r.access_removed).toBeGreaterThanOrEqual(1);
    expect((await queryOne(`SELECT status FROM teacher_batch_memberships WHERE batch_id = $1 AND teacher_user_id = $2`, [w.batches.pyB, t2Id])).status).toBe('removed');
    expect((await hr.post(`/api/hr/leaves/${leaveId}/decide`, { decision: 'approved' })).status).toBe(409);
  });
});

describe('9. OKRs', () => {
  it('company → team → personal; key results roll up; a person updates their own; reviews show them', async () => {
    const from = `${today.slice(0, 4)}-01-01`; const to = `${today.slice(0, 4)}-12-31`;
    expect((await t1.post('/api/hr/grow/okrs', { level: 'company', title: 'Grow schools', period_label: 'FY', period_from: from, period_to: to })).status).toBe(403);
    const co = await hr.post('/api/hr/grow/okrs', { level: 'company', title: 'Reach 50 partner schools', period_label: today.slice(0, 4), period_from: from, period_to: to }); expect(co.status).toBe(201);
    const team = await hr.post('/api/hr/grow/okrs', { level: 'team', parent_id: co.body.data.id, department: 'Teaching', title: 'Run great workshops', period_label: today.slice(0, 4), period_from: from, period_to: to });
    const mine = await t1.post('/api/hr/grow/okrs', { level: 'personal', parent_id: team.body.data.id, title: 'Run 10 workshops', period_label: today.slice(0, 4), period_from: from, period_to: to });
    expect(mine.status).toBe(201);
    const kr = await t1.post(`/api/hr/grow/okrs/${mine.body.data.id}/key-results`, { title: 'Workshops run', start_value: 0, target_value: 10, unit: 'workshops' }); expect(kr.status).toBe(201);
    expect((await t2.post(`/api/hr/grow/key-results/${kr.body.data.id}/check-in`, { value: 9 })).status).toBe(403);
    expect((await t1.post(`/api/hr/grow/key-results/${kr.body.data.id}/check-in`, { value: 4, note: 'Four done' })).body.data.progress).toBe(40);
    const tree = (await hr.get(`/api/hr/grow/okrs?from=${today}&to=${today}`)).body.data.tree;
    const c = tree.find((o: any) => o.id === co.body.data.id); expect(c.progress).toBe(40); expect(c.children[0].children[0].key_results[0].progress).toBe(40);
    expect(JSON.stringify((await t2.get(`/api/hr/grow/okrs?from=${today}&to=${today}`)).body.data.tree)).not.toContain('Run 10 workshops');   // others' personal objectives are private
    expect((await hr.del(`/api/hr/grow/okrs/${team.body.data.id}`)).status).toBe(409);
    const cyc = newId(); await exec(`INSERT INTO hr_review_cycles (id, org_id, name, period_from, period_to, status, created_by) VALUES ($1,$2,'Mid-year',$3,$4,'open',$5)`, [cyc, w.orgId, from, to, hrId]);
    const rv = newId(); await exec(`INSERT INTO hr_reviews (id, org_id, cycle_id, user_id, reviewer_id, status) VALUES ($1,$2,$3,$4,$5,'self')`, [rv, w.orgId, cyc, t1Id, t2Id]);
    expect((await t1.get(`/api/hr/grow/okrs/review/${rv}`)).body.data).toMatchObject({ average: 40 });
    expect((await t3.get(`/api/hr/grow/okrs/review/${rv}`)).status).toBe(403);
    await exec(`UPDATE hr_reviews SET final_rating = 5 WHERE id = $1`, [rv]);
  });
});

describe('10. 9-box and succession', () => {
  it('rates performance × potential; suggests performance from the review; key roles list back-ups', async () => {
    const nb = (await hr.get('/api/hr/grow/nine-box?period=2026')).body.data;
    expect(nb.rows.find((r: any) => r.user_id === t1Id)).toMatchObject({ last_review_rating: 5, suggested_performance: 3, box: null });
    expect((await hr.put('/api/hr/grow/nine-box', { user_id: t1Id, period: '2026', performance: 3, potential: 3 })).body.data.box).toBe('Star');
    expect((await hr.get('/api/hr/grow/nine-box?period=2026')).body.data.grid.find((g: any) => g.label === 'Star').people[0].user_id).toBe(t1Id);
    const role = await hr.post('/api/hr/grow/key-roles', { title: 'Head trainer', department: 'Teaching', holder_user_id: t2Id, risk: 'high' }); expect(role.status).toBe(201);
    expect((await hr.post(`/api/hr/grow/key-roles/${role.body.data.id}/successors`, { user_id: t2Id, readiness: 'now' })).status).toBe(400);
    expect((await hr.post(`/api/hr/grow/key-roles/${role.body.data.id}/successors`, { user_id: t1Id, readiness: 'now' })).status).toBe(200);
    expect((await hr.get('/api/hr/grow/key-roles')).body.data.find((r: any) => r.id === role.body.data.id)).toMatchObject({ bench: 'ready', successors: [expect.objectContaining({ user_id: t1Id })] });
    expect((await t1.get('/api/hr/grow/nine-box?period=2026')).status).toBe(403);
  });
});

describe('11. headcount plan', () => {
  it('openings stay within the approved plan once HR switches it on', async () => {
    const fy = fyOf(today.slice(0, 7));
    expect((await hr.put('/api/hr/grow/headcount', { fy, department: 'Teaching', positions: 4, budget: 2000000 })).status).toBe(200);
    expect((await hr.put('/api/hr/grow/headcount-rule', { enforce: true })).status).toBe(200);
    expect((await hr.post('/api/hr/hiring/jobs', { title: 'Trainer', department: 'Teaching', openings: 1, status: 'open' })).body.error.code).toBe('NO_PLAN');   // not approved yet
    const plan = (await hr.get(`/api/hr/grow/headcount?fy=${fy}`)).body.data.rows.find((r: any) => r.department === 'Teaching');
    expect(plan).toMatchObject({ positions: 4, filled: 3, status: 'proposed' });
    expect((await hr.post(`/api/hr/grow/headcount/${plan.id}/approve`)).status).toBe(403);
    expect((await w.admin.post(`/api/hr/grow/headcount/${plan.id}/approve`)).status).toBe(200);
    // saving the same plan again keeps the approval; changing it sends it back for approval
    expect((await hr.put('/api/hr/grow/headcount', { fy, department: 'Teaching', positions: 4, budget: 2000000, note: 'same' })).status).toBe(200);
    expect((await hr.get(`/api/hr/grow/headcount?fy=${fy}`)).body.data.rows.find((r: any) => r.department === 'Teaching').status).toBe('approved');
    expect((await hr.post('/api/hr/hiring/jobs', { title: 'Trainer', department: 'Teaching', openings: 2, status: 'open' })).body.error.code).toBe('OVER_PLAN');
    const j = await hr.post('/api/hr/hiring/jobs', { title: 'Trainer', department: 'Teaching', openings: 1, status: 'open' }); expect(j.status).toBe(201);
    expect((await hr.post('/api/hr/hiring/jobs', { title: 'Trainer 2', department: 'Teaching', openings: 1, status: 'open' })).body.error.code).toBe('OVER_PLAN');
    expect((await hr.post('/api/hr/hiring/jobs', { title: 'Draft', department: 'Teaching', openings: 3, status: 'on_hold' })).status).toBe(201);   // on hold is fine
    expect((await hr.post('/api/hr/hiring/jobs', { title: 'No dept', openings: 1, status: 'open' })).status).toBe(400);
    expect((await hr.put('/api/hr/grow/headcount-rule', { enforce: false })).status).toBe(200);
  });
});

describe('12. skills and certificates', () => {
  it('courses need skills; trainers add theirs (HR verifies); a batch gets trainer suggestions; expiries warn once', async () => {
    const s1 = await hr.post('/api/hr/grow/skills', { name: 'Python', category: 'Coding' }); const s2 = await hr.post('/api/hr/grow/skills', { name: 'First aid', category: 'Safety' });
    expect((await hr.post('/api/hr/grow/skills', { name: 'Python' })).status).toBe(409);
    expect((await hr.put(`/api/hr/grow/courses/${w.coursePython}/skills`, { skills: [{ skill_id: s1.body.data.id, min_level: 3 }] })).status).toBe(200);
    expect((await t3.put('/api/hr/grow-me/skills', { skill_id: s1.body.data.id, level: 4 })).status).toBe(200);
    expect((await t2.put('/api/hr/grow-me/skills', { skill_id: s1.body.data.id, level: 2 })).status).toBe(200);
    expect((await t3.put('/api/hr/grow-me/skills', { skill_id: s2.body.data.id, level: 3, cert_name: 'Red Cross', issued_on: '2024-01-01', expires_on: addDays(today, 10) })).status).toBe(200);
    expect((await t3.get('/api/hr/grow-me/skills')).body.data.find((x: any) => x.skill === 'First aid')).toMatchObject({ verified: false, expiry: 'soon' });
    expect((await raw(await login((await queryOne(`SELECT email FROM users WHERE id = $1`, [t3Id])).email), `/api/hr/grow-me/skills/${s2.body.data.id}/certificate?name=cert.png`, png)).status).toBe(200);
    expect((await hr.post('/api/hr/grow/people-skills/verify', { user_id: t3Id, skill_id: s1.body.data.id })).status).toBe(200);
    const sug = (await hr.get(`/api/hr/grow/skills/suggest?batch_id=${w.batches.pyB}`)).body.data;
    expect(sug.needs).toBe(1); expect(sug.candidates[0].user_id).toBe(t3Id);                    // has the level the course needs
    expect(sug.candidates.find((c: any) => c.user_id === t2Id).fit.missing.length).toBe(1);
    expect((await hr.get('/api/hr/grow/skills/expiring?days=30')).body.data.some((x: any) => x.user_id === t3Id)).toBe(true);
    await exec(`UPDATE hr_settings SET milestones_on = TRUE WHERE org_id = $1`, [w.orgId]);
    await runMilestonesOnce(w.orgId); await runMilestonesOnce(w.orgId);
    expect(await notes(t3Id, 'Your First aid certificate expires%')).toBe(1);
  });
});

describe('15. milestones', () => {
  it('posts a work anniversary to Recognition once, with the reward added to the next open salary', async () => {
    const md = today.slice(5); const join = `${Number(today.slice(0, 4)) - 2}-${md === '02-29' ? '02-28' : md}`;
    await exec(`UPDATE hr_employees SET join_date = $2 WHERE user_id = $1`, [t2Id, join]);
    // the test people join on 1 January, so on that day an earlier run in this file has already posted their anniversary: start clean
    await exec(`DELETE FROM hr_recognitions WHERE receiver_id = $1 AND auto_kind IS NOT NULL`, [t2Id]);
    await exec(`DELETE FROM hr_milestones WHERE user_id = $1`, [t2Id]);
    expect((await hr.put('/api/hr/grow/milestones', { on: true, rewards: { '2': 1000, bad: 1 } })).status).toBe(400);
    expect((await hr.put('/api/hr/grow/milestones', { on: true, rewards: { '2': 1000, confirmed: 500 } })).status).toBe(200);
    const r = await hr.post('/api/hr/grow/milestones/run'); expect(r.body.data.posted).toBeGreaterThanOrEqual(1);
    expect((await hr.post('/api/hr/grow/milestones/run')).body.data.posted).toBe(0);
    const rec = await queryOne(`SELECT * FROM hr_recognitions WHERE receiver_id = $1 AND auto_kind = 'anniversary'`, [t2Id]);
    expect(rec).toMatchObject({ status: 'approved', points: 10 }); expect(rec.reason).toMatch(/2 years/);
    const bonus = await queryOne(`SELECT b.* FROM hr_bonuses b JOIN hr_milestones m ON m.bonus_id = b.id WHERE m.user_id = $1`, [t2Id]);
    expect(Number(bonus.amount_paise)).toBe(100000);
    const feed = (await t1.get('/api/hr/me/recognition')).body.data.feed.find((f: any) => f.id === rec.id);
    expect(feed.sender_name).toBe('Automatic milestone');
  });
});

describe('16. exit interviews and attrition', () => {
  it('opens once the person resigns; HR sees reasons by department and manager', async () => {
    expect((await t3.post('/api/hr/grow-me/exit-interview', { reason: 'studies' })).status).toBe(400);
    await exec(`UPDATE hr_employees SET resign_status = 'submitted', reporting_manager_id = $2 WHERE user_id = $1`, [t3Id, t2Id]);
    expect((await t3.get('/api/hr/grow-me/exit-interview')).body.data.allowed).toBe(true);
    expect((await t3.post('/api/hr/grow-me/exit-interview', { reason: 'studies', would_rejoin: 'yes', ratings: { manager: 4, pay: 2 }, improve: 'Better pay' })).status).toBe(200);
    expect((await hr.put(`/api/hr/grow/exit-interviews/${t3Id}`, { reason: 'studies', voluntary: true, would_rejoin: 'yes', ratings: { manager: 4, pay: 2 } })).status).toBe(200);
    expect((await t3.post('/api/hr/grow-me/exit-interview', { reason: 'studies' })).status).toBe(409);   // HR has recorded it
    await exec(`UPDATE hr_employees SET exit_date = $2, status = 'exited' WHERE user_id = $1`, [t3Id, addDays(today, -1)]);
    const a = (await hr.get(`/api/hr/grow/attrition?from=${addDays(today, -30)}&to=${today}`)).body.data;
    expect(a.exits).toBeGreaterThanOrEqual(1); expect(a.by_reason.find((x: any) => x.key === 'studies').exits).toBe(1);
    expect(a.by_manager.find((x: any) => x.key === 'Teacher t2')).toBeTruthy(); expect(a.average_ratings.pay).toBe(2); expect(a.would_rejoin.yes).toBe(1);
    expect(a.attrition_percent).toBeGreaterThan(0);
    expect(a.voluntary).toBe(1);
    expect((await t1.get(`/api/hr/grow/attrition?from=${today}&to=${today}`)).status).toBe(403);
  });
});

describe('5. full and final with letters', () => {
  it('the settlement statement PDF downloads; exit letters are issued together once it is approved', async () => {
    const c = await hr.post(`/api/hr/money/settlements/${t3Id}/compute`); expect(c.status).toBe(200);
    const pdf = await hr.get(`/api/hr/payx/settlements/${t3Id}/pdf`); expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toMatch(/pdf/);
    expect((await w.admin.post(`/api/hr/payx/settlements/${t3Id}/exit-letters`)).status).toBe(409);   // still a draft
    expect((await w.admin.post(`/api/hr/money/settlements/${t3Id}/approve`)).status).toBe(200);
    expect((await hr.post(`/api/hr/payx/settlements/${t3Id}/exit-letters`)).status).toBe(403);
    const l = await w.admin.post(`/api/hr/payx/settlements/${t3Id}/exit-letters`); expect(l.status).toBe(200);
    expect(l.body.data.issued.map((x: any) => x.kind)).toEqual(expect.arrayContaining(['settlement']));
    const again = await w.admin.post(`/api/hr/payx/settlements/${t3Id}/exit-letters`);
    expect(again.body.data.issued).toEqual([]);                       // nothing issued twice
    const x = await queryOne(`SELECT statement_letter_id FROM hr_settlements WHERE user_id = $1`, [t3Id]); expect(x.statement_letter_id).toBeTruthy();
  });
});
