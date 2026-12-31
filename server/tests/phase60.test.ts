import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { todayIn } from '../src/modules/fees/money.js';
import { runLifecycleOnce, scheduleOf, settleBy } from '../src/modules/hr/lifecycle.js';
import { rollPulsesOnce } from '../src/modules/hr/talent.js';
import { PASSWORD, app, buildWorld, client, login, uniq, type World } from './helpers.js';

/** Phase 60: Form 16, loans, salary changes, assets, 360° feedback and pulse, probation and notice, careers page and offer approval. */
let w: World; let hr: ReturnType<typeof client>; let t1: ReturnType<typeof client>; let t2: ReturnType<typeof client>;
let t1Id = ''; let t2Id = ''; let adminId = ''; let hrId = ''; let today = ''; let tokHr = ''; let tokT1 = '';
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const prevMonth = (m: string) => { const [y, mm] = m.split('-').map(Number); return mm === 1 ? `${y! - 1}-12` : `${y}-${String(mm! - 1).padStart(2, '0')}`; };
const nextMonth = (m: string) => { const [y, mm] = m.split('-').map(Number); return mm === 12 ? `${y! + 1}-01` : `${y}-${String(mm! + 1).padStart(2, '0')}`; };
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const raw = (tok: string, url: string, body: Buffer) => request(app).post(url).set('Authorization', `Bearer ${tok}`).set('Content-Type', 'application/octet-stream').send(body);
const notes = async (userId: string, like: string) => Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE $2`, [userId, like])).n);

beforeAll(async () => {
  w = await buildWorld();
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Priya HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); hrId = r.body.data.id;
  tokHr = await login(email); tokT1 = await login(w.teachers.t1.email);
  hr = client(tokHr); t1 = client(tokT1); t2 = client(await login(w.teachers.t2.email)); t1Id = w.teachers.t1.id; t2Id = w.teachers.t2.id;
  adminId = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail])).id;
  for (const uid of [t1Id, t2Id, adminId]) {
    const a = await hr.post('/api/hr/employees', { user_id: uid, department: 'Teaching', designation: 'Trainer', week_offs: [], join_date: '2024-01-01', basic: 20000, hra: 5000, allowances: 5000 });
    if (a.status !== 201) throw new Error(JSON.stringify(a.body));
  }
  today = todayIn('Asia/Kolkata');
});

describe('1. Form 16', () => {
  it('HR uploads by PAN in the file name; the employee sees it in their documents; a second upload replaces it', async () => {
    await exec(`UPDATE hr_employees SET pan = 'ABCDE1234F' WHERE user_id = $1`, [t1Id]);
    const bad = await raw(tokHr, `/api/hr/life/form16/upload?fy=2025-26&part=A&name=ABCDE1234F_2025-26.pdf`, Buffer.from('not a pdf')); expect(bad.status).toBe(400);
    const nopan = await raw(tokHr, `/api/hr/life/form16/upload?fy=2025-26&part=A&name=form16.pdf`, pdf); expect(nopan.body.error.message).toMatch(/No PAN/);
    const up = await raw(tokHr, `/api/hr/life/form16/upload?fy=2025-26&part=A&name=ABCDE1234F_2025-26.pdf`, pdf);
    expect(up.status).toBe(201); expect(up.body.data).toMatchObject({ user_id: t1Id, part: 'A', replaced: false });
    const b = await raw(tokHr, `/api/hr/life/form16/upload?fy=2025-26&part=B&name=partb.pdf&user_id=${t1Id}`, pdf); expect(b.status).toBe(201);
    const again = await raw(tokHr, `/api/hr/life/form16/upload?fy=2025-26&part=A&name=ABCDE1234F.pdf`, pdf); expect(again.body.data.replaced).toBe(true);
    const list = (await hr.get('/api/hr/life/form16?fy=2025-26')).body.data.people;
    expect(list.find((p: any) => p.user_id === t1Id)).toMatchObject({ complete: true }); expect(list.find((p: any) => p.user_id === t2Id).complete).toBe(false);
    const mine = (await t1.get('/api/hr/life-me/form16')).body.data; expect(mine.map((f: any) => f.part).sort()).toEqual(['A', 'B']);
    const docs = (await t1.get('/api/hr/me/documents')).body.data.uploads.filter((d: any) => d.category.startsWith('Form 16'));
    expect(docs).toHaveLength(2);                                     // the replaced file is gone from their documents
    expect(await notes(t1Id, 'Your Form 16 for 2025-26 is ready')).toBe(3);
    expect((await t1.del(`/api/hr/me/documents/${docs[0].id}`)).status).toBe(403);   // HR added it: the employee cannot remove it
    expect((await raw(tokT1, `/api/hr/life/form16/upload?fy=2025-26&part=A&name=x.pdf&user_id=${t1Id}`, pdf)).status).toBe(403);
  });
});

describe('2. loans repaid from salary', () => {
  let loanId = '';
  it('the employee asks; HR approves; the schedule shows the months; one request at a time', async () => {
    const r = await t1.post('/api/hr/life-me/loans', { kind: 'loan', amount: 30000, instalments: 6, purpose: 'Two-wheeler repair' });
    expect(r.status).toBe(201); loanId = r.body.data.id;
    expect((await t1.post('/api/hr/life-me/loans', { kind: 'advance', amount: 1000, instalments: 1, purpose: 'Rent' })).status).toBe(409);
    expect(await notes(hrId, 'Loan request:%')).toBeGreaterThan(0);
    expect((await hr.post(`/api/hr/life/loans/${loanId}/decide`, { approve: false })).status).toBe(400);     // a reason is needed to say no
    const ok = await hr.post(`/api/hr/life/loans/${loanId}/decide`, { approve: true, given_on: today, start_month: nextMonth(today.slice(0, 7)), payment_ref: 'UPI-123' }); expect(ok.status).toBe(200);
    const mine = (await t1.get('/api/hr/life-me/loans')).body.data[0];
    expect(mine).toMatchObject({ kind: 'loan', status: 'active', instalment: 5000, outstanding: 30000 });
    expect(mine.schedule).toHaveLength(6); expect(mine.schedule[0].month).toBe(nextMonth(today.slice(0, 7)));
  });
  it('a direct repayment is recorded, shortens the schedule, and closes the loan when it is all paid', async () => {
    expect((await hr.post(`/api/hr/life/loans/${loanId}/prepay`, { amount: 40000, paid_on: today, reference: 'NEFT1' })).status).toBe(400);
    const p = await hr.post(`/api/hr/life/loans/${loanId}/prepay`, { amount: 12000, paid_on: today, reference: 'NEFT1' }); expect(p.body.data).toMatchObject({ outstanding: 18000, closed: false });
    let l = (await hr.get(`/api/hr/life/loans?user_id=${t1Id}`)).body.data[0];
    expect(l.schedule.map((s: any) => s.amount)).toEqual([5000, 5000, 5000, 3000]); expect(l.repayments[0]).toMatchObject({ kind: 'prepay', reference: 'NEFT1' });
    const plan = await hr.post(`/api/hr/life/loans/${loanId}/plan`, { start_month: nextMonth(nextMonth(today.slice(0, 7))) }); expect(plan.status).toBe(200);   // a pause
    l = (await hr.get(`/api/hr/life/loans?user_id=${t1Id}`)).body.data[0]; expect(l.schedule[0].month).toBe(nextMonth(nextMonth(today.slice(0, 7))));
    const all = await hr.post(`/api/hr/life/loans/${loanId}/prepay`, { amount: 18000, paid_on: today, reference: 'NEFT2' }); expect(all.body.data.closed).toBe(true);
    expect((await queryOne(`SELECT status FROM hr_advances WHERE id = $1`, [loanId])).status).toBe('closed');
  });
  it('the schedule starts after the last salary already recovered', () => {
    const a = { status: 'active', amount_paise: 300000, recovered_paise: 100000, instalment_paise: 100000, start_month: '2026-01' };
    expect(scheduleOf(a, '2026-02', '2026-02').map((x) => x.month)).toEqual(['2026-03', '2026-04']);
  });
  it('HR giving an advance directly still works as before, now with a kind', async () => {
    const r = await hr.post('/api/hr/money/advances', { user_id: t2Id, amount: 5000, instalments: 1, given_on: today, start_month: today.slice(0, 7) }); expect(r.status).toBe(201);
    const a = (await hr.get(`/api/hr/money/advances?user_id=${t2Id}`)).body.data[0]; expect(a).toMatchObject({ kind: 'advance', status: 'active' });
    await exec(`UPDATE hr_advances SET status = 'closed', recovered_paise = amount_paise WHERE id = $1`, [a.id]);
  });
});

describe('3. salary revisions with approval, history and arrears', () => {
  it('HR proposes; only an owner/admin approves; applied on its date with arrears for salaries already sent', async () => {
    const pm = prevMonth(today.slice(0, 7));
    const g = await hr.post('/api/hr/payroll/generate', { month: pm, user_ids: [t2Id] }); expect(g.status).toBe(200);
    const row = (await query(`SELECT id, working_days, present_days, paid_leave_days FROM hr_payroll WHERE user_id = $1 AND pay_month = $2`, [t2Id, pm]))[0];
    await exec(`UPDATE hr_payroll SET working_days = 26, present_days = 24, paid_leave_days = 2 WHERE id = $1`, [row.id]);
    expect((await hr.post('/api/hr/payroll/submit', { ids: [row.id] })).status).toBe(200);
    expect((await hr.post('/api/hr/life/revisions', { user_id: t2Id, effective_from: `${pm}-15`, basic: 22000 })).status).toBe(400);   // the 1st of a month only
    const p = await hr.post('/api/hr/life/revisions', { user_id: t2Id, effective_from: `${pm}-01`, kind: 'promotion', basic: 24000, hra: 6000, allowances: 6000, new_designation: 'Senior trainer', reason: 'Yearly review' });
    expect(p.status).toBe(201); expect(p.body.data.status).toBe('pending');
    expect((await hr.post('/api/hr/life/revisions', { user_id: t2Id, effective_from: `${pm}-01`, basic: 1 })).status).toBe(409);       // one change at a time
    expect(await notes(adminId, '%waiting for your approval')).toBeGreaterThan(0);
    expect((await hr.post('/api/hr/life/revisions/decide', { ids: [p.body.data.id], approve: true })).status).toBe(403);
    const d = await w.admin.post('/api/hr/life/revisions/decide', { ids: [p.body.data.id], approve: true }); expect(d.body.data).toMatchObject({ decided: 1, applied: 1 });
    const e = await queryOne(`SELECT basic_paise, hra_paise, allowances_paise, designation FROM hr_employees WHERE user_id = $1`, [t2Id]);
    expect(e).toMatchObject({ basic_paise: 2400000, hra_paise: 600000, allowances_paise: 600000, designation: 'Senior trainer' });
    const rev = (await hr.get(`/api/hr/life/revisions?user_id=${t2Id}`)).body.data[0];
    expect(rev).toMatchObject({ status: 'applied', change_pct: 20, arrears: 6000, arrears_month: today.slice(0, 7) });   // ₹6,000 more for a full month already sent
    const bonus = await queryOne(`SELECT kind, amount_paise, pay_month FROM hr_bonuses WHERE user_id = $1 AND kind = 'arrears'`, [t2Id]); expect(bonus).toMatchObject({ amount_paise: 600000, pay_month: today.slice(0, 7) });
    const hist = (await t2.get('/api/hr/life-me/revisions')).body.data; expect(hist[0].new.gross).toBe(36000);
    const l = await hr.post(`/api/hr/life/revisions/${rev.id}/letter`, {}); expect(l.status).toBe(201);
    const letter = await queryOne(`SELECT kind, body FROM hr_letters WHERE id = $1`, [l.body.data.letter_id]); expect(letter.kind).toBe('increment'); expect(letter.body).toMatch(/36,000/);
  });
  it('a future change waits for its date; an increment cycle adds the same percentage for a group; an owner proposing approves it', async () => {
    const nm = nextMonth(today.slice(0, 7));
    const c = await w.admin.post('/api/hr/life/revisions/bulk', { user_ids: [t1Id, adminId], effective_from: `${nm}-01`, percent: 10, cycle_name: 'Next month increments' });
    expect(c.body.data).toMatchObject({ created: 2, status: 'approved', applied: 0 });
    const r = (await hr.get(`/api/hr/life/revisions?user_id=${t1Id}`)).body.data[0]; expect(r).toMatchObject({ status: 'approved', new: { basic: 22000, gross: 33000 } });
    expect(Number((await queryOne(`SELECT basic_paise FROM hr_employees WHERE user_id = $1`, [t1Id])).basic_paise)).toBe(2000000);   // not yet
    expect((await hr.post(`/api/hr/life/revisions/${r.id}/cancel`, {})).status).toBe(200);
  });
});

describe('4. company assets', () => {
  let laptop = '';
  it('issue, acknowledge, the settlement waits until it is returned', async () => {
    const a = await hr.post('/api/hr/life/assets', { tag: 'LAP-001', name: 'Dell Latitude', category: 'laptop', serial_no: 'SN1', cost: 45000 }); expect(a.status).toBe(201); laptop = a.body.data.id;
    expect((await hr.post('/api/hr/life/assets', { tag: 'LAP-001', name: 'Other' })).status).toBe(409);
    expect((await hr.post(`/api/hr/life/assets/${laptop}/issue`, { user_id: t1Id, issued_on: today })).status).toBe(200);
    expect((await hr.post(`/api/hr/life/assets/${laptop}/issue`, { user_id: t2Id, issued_on: today })).status).toBe(409);
    const mine = (await t1.get('/api/hr/life-me/assets')).body.data; expect(mine[0]).toMatchObject({ tag: 'LAP-001', acknowledged_at: null });
    expect((await t1.post(`/api/hr/life-me/assets/${laptop}/acknowledge`, {})).status).toBe(200);
    expect((await t2.post(`/api/hr/life-me/assets/${laptop}/acknowledge`, {})).status).toBe(409);
    const list = (await hr.get('/api/hr/life/assets')).body.data; expect(list.counts.issued).toBe(1);
  });
  it('probation, resignation with notice, exit checklist lists the assets, settlement suggests notice recovery and waits for the laptop', async () => {
    // probation set from the company default for new joiners; HR confirms with a letter
    expect((await hr.get('/api/hr/life/settings')).body.data).toMatchObject({ probation_months: 6, notice_days: 30, settle_within_days: 2, offer_approval: false });
    await exec(`UPDATE hr_employees SET probation_end = $2 WHERE user_id = $1`, [t2Id, addDays(today, 5)]);
    const lc = (await hr.get('/api/hr/life/lifecycle')).body.data; expect(lc.probation.find((p: any) => p.user_id === t2Id)).toMatchObject({ days_left: 5, due: true });
    await runLifecycleOnce(w.orgId); await runLifecycleOnce(w.orgId);
    expect(await notes(hrId, '%probation ends on%')).toBe(1);                                                      // once only
    const conf = await hr.post(`/api/hr/life/employees/${t2Id}/probation`, { action: 'confirm', letter: true }); expect(conf.status).toBe(200); expect(conf.body.data.letter_id).toBeTruthy();
    expect((await queryOne(`SELECT kind FROM hr_letters WHERE id = $1`, [conf.body.data.letter_id])).kind).toBe('confirmation');
    // t1 resigns: 30 days' notice, then leaves 10 days early
    const rs = await t1.post('/api/hr/life-me/resign', { reason: 'Moving to another city' }); expect(rs.status).toBe(201); expect(rs.body.data).toMatchObject({ notice_days: 30, last_day: addDays(today, 30) });
    expect((await t1.post('/api/hr/life-me/resign', { reason: 'Again' })).status).toBe(409);
    expect(await notes(hrId, '%has resigned')).toBe(1);
    expect((await hr.post(`/api/hr/life/employees/${t1Id}/resignation`, { action: 'accept' })).body.data.last_day).toBe(addDays(today, 30));
    expect((await t1.post('/api/hr/life-me/resign/withdraw', {})).status).toBe(409);                               // accepted: talk to HR
    const exit = addDays(today, 20);
    expect((await hr.post(`/api/hr/employees/${t1Id}/exit`, { exit_date: exit })).status).toBe(200);
    const items = await query(`SELECT title FROM hr_checklist_items WHERE user_id = $1 AND kind = 'exit'`, [t1Id]); expect(items.map((i: any) => i.title)).toContain('Collect company assets: LAP-001 Dell Latitude');
    const c = await hr.post(`/api/hr/money/settlements/${t1Id}/compute`, {}); expect(c.status).toBe(200);
    expect(c.body.data.note).toMatch(/Notice recovery of ₹10,000 is suggested for 10 day/); expect(c.body.data.note).toMatch(/LAP-001/);
    expect((await hr.get(`/api/hr/money/settlements/${t1Id}`)).body.data.notice_recovery).toBe(10000);            // ₹30,000 gross / 30 × 10 days
    const ap = await w.admin.post(`/api/hr/money/settlements/${t1Id}/approve`, {}); expect(ap.status).toBe(409); expect(ap.body.error.message).toMatch(/LAP-001/);
    expect((await hr.post(`/api/hr/life/assets/${laptop}/return`, { condition: 'damaged', note: 'Cracked screen' })).status).toBe(200);
    expect((await hr.get(`/api/hr/life/assets/${laptop}/history`)).body.data.asset.status).toBe('repair');
    expect((await w.admin.post(`/api/hr/money/settlements/${t1Id}/approve`, {})).status).toBe(200);
  });
  it('the settlement deadline is two working days after the last day, Sundays and holidays skipped', () => {
    expect(settleBy('2026-01-09', 2)).toBe('2026-01-12');                         // Friday → Saturday, (Sunday skipped) Monday
    expect(settleBy('2026-01-09', 2, new Set(['2026-01-10']))).toBe('2026-01-13');
  });
  it('an overdue settlement alerts HR and the owner once', async () => {
    await exec(`UPDATE hr_employees SET exit_date = $2 WHERE user_id = $1`, [t1Id, addDays(today, -6)]);
    const lc = (await hr.get('/api/hr/life/lifecycle')).body.data.settlements.find((s: any) => s.user_id === t1Id); expect(lc).toMatchObject({ overdue: true, status: 'approved' });
    await runLifecycleOnce(w.orgId); await runLifecycleOnce(w.orgId);
    expect(await notes(adminId, 'Final settlement overdue:%')).toBe(1);
  });
});

describe('5. 360° feedback and pulse surveys', () => {
  let reviewId = '';
  it('peers give feedback; the employee sees only an anonymous summary from two answers; HR sees names', async () => {
    const cyc = await hr.post('/api/hr/people/reviews/cycles', { name: `H1 ${uniq()}`, period_from: addDays(today, -90), period_to: today, user_ids: [t2Id] });
    expect(cyc.status).toBe(201);
    reviewId = (await queryOne(`SELECT id FROM hr_reviews WHERE cycle_id = $1 AND user_id = $2`, [cyc.body.data.id, t2Id])).id;
    expect((await t2.post(`/api/hr/talent/reviews/${reviewId}/feedback`, { giver_ids: [adminId], relation: 'manager' })).status).toBe(403);   // peers only for the employee
    expect((await t2.post(`/api/hr/talent/reviews/${reviewId}/feedback`, { giver_ids: [t2Id] })).status).toBe(400);                         // not themselves
    const ask = await hr.post(`/api/hr/talent/reviews/${reviewId}/feedback`, { giver_ids: [adminId, hrId === adminId ? t1Id : adminId], relation: 'peer' });
    expect(ask.status).toBe(201);
    await exec(`INSERT INTO hr_employees (id, org_id, user_id, employee_code, status) VALUES (UUID(), $1, $2, $3, 'active')`, [w.orgId, hrId, `HR${uniq()}`.slice(0, 20)]);
    expect((await hr.post(`/api/hr/talent/reviews/${reviewId}/feedback`, { giver_ids: [hrId], relation: 'other' })).body.data.added).toBe(1);
    const reqs = (await w.admin.get('/api/hr/talent-me/feedback')).body.data.to_give; const mine = reqs.find((x: any) => x.status === 'requested');
    expect(mine.about_name).toBeTruthy();
    expect((await w.admin.post(`/api/hr/talent-me/feedback/${mine.id}`, { rating: 4 })).status).toBe(400);          // a line of text too
    expect((await w.admin.post(`/api/hr/talent-me/feedback/${mine.id}`, { rating: 4, strengths: 'Great with kids' })).status).toBe(200);
    let sum = (await t2.get(`/api/hr/talent/reviews/${reviewId}/feedback`)).body.data; expect(sum).toMatchObject({ answered: 1, hidden: true });
    const hrReq = (await hr.get('/api/hr/talent-me/feedback')).body.data.to_give[0];
    expect((await hr.post(`/api/hr/talent-me/feedback/${hrReq.id}`, { rating: 2, improve: 'Start classes on time' })).status).toBe(200);
    sum = (await t2.get(`/api/hr/talent/reviews/${reviewId}/feedback`)).body.data;
    expect(sum).toMatchObject({ answered: 2, hidden: false, average: 3 }); expect(sum.givers).toBeUndefined(); expect(sum.strengths).toEqual(['Great with kids']);
    const full = (await hr.get(`/api/hr/talent/reviews/${reviewId}/feedback`)).body.data; expect(full.givers.filter((g: any) => g.status === 'submitted').map((g: any) => g.giver_name)).toContain('Priya HR');
    expect((await t1.get(`/api/hr/talent/reviews/${reviewId}/feedback`)).status).toBe(403);
  });
  it('a pulse opens a new round when the last one closes, and the trend hides rounds under 3 answers', async () => {
    const p = await hr.post('/api/hr/talent/pulse', { repeat_days: 7 }); expect(p.status).toBe(201); const sid = p.body.data.series_id;
    for (const c of [t2, w.admin, hr]) expect((await c.post(`/api/hr/my/surveys/${sid}`, { answers: { enps: 9, workload: 4, support: 5 } })).status).toBe(201);
    let tr = (await hr.get(`/api/hr/talent/pulse/${sid}/trend`)).body.data; expect(tr.rounds[0]).toMatchObject({ answers: 3, hidden: false, scores: { enps: 100, workload: 4, support: 5 } });
    await exec(`UPDATE hr_surveys SET closes_on = $2 WHERE id = $1`, [sid, addDays(today, -1)]);
    expect((await rollPulsesOnce(w.orgId)).opened).toBe(1); expect((await rollPulsesOnce(w.orgId)).opened).toBe(0);
    tr = (await hr.get(`/api/hr/talent/pulse/${sid}/trend`)).body.data; expect(tr.rounds.map((r: any) => [r.round_no, r.status, r.hidden])).toEqual([[1, 'closed', false], [2, 'open', true]]);
    const list = (await hr.get('/api/hr/talent/pulse')).body.data.find((s: any) => s.series_id === sid); expect(list).toMatchObject({ rounds: 2, running: true });
    expect((await hr.post(`/api/hr/talent/pulse/${sid}/stop`, {})).status).toBe(200);
    expect((await hr.get('/api/hr/talent/pulse')).body.data.find((s: any) => s.series_id === sid).running).toBe(false);
  });
});

describe('7. careers page and offer approval', () => {
  let slug = ''; let jobId = ''; let candId = '';
  it('a public job is listed; people apply with a CV; applying again does not add a second candidate', async () => {
    slug = (await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [w.orgId])).slug;
    const hidden = await hr.post('/api/hr/hiring/jobs', { title: 'Internal role', openings: 1 }); expect(hidden.status).toBe(201);
    const j = await hr.post('/api/hr/hiring/jobs', { title: 'Robotics trainer', department: 'Teaching', location: 'Hyderabad', openings: 2, is_public: true, employment_type: 'full_time', salary_range: '₹20,000 – ₹28,000' });
    jobId = j.body.data.id;
    const page = await request(app).get(`/api/public/careers/${slug}`); expect(page.status).toBe(200);
    expect(page.body.data.jobs.map((x: any) => x.title)).toEqual(['Robotics trainer']);
    expect((await request(app).get(`/api/public/careers/${slug}/jobs/${hidden.body.data.id}`)).status).toBe(404);
    expect((await request(app).get('/api/public/careers/no-such-org')).status).toBe(404);
    const noConsent = await request(app).post(`/api/public/careers/${slug}/jobs/${jobId}/apply`).send({ full_name: 'Ravi Kumar', email: 'ravi@example.com', phone: '9876543210' }); expect(noConsent.status).toBe(400);
    const ap = await request(app).post(`/api/public/careers/${slug}/jobs/${jobId}/apply`).send({ full_name: 'Ravi Kumar', email: 'Ravi@Example.com', phone: '9876543210', note: 'I teach Arduino', consent: true });
    expect(ap.status).toBe(201);
    const cv = await request(app).post(`/api/public/careers/cv/${ap.body.data.upload_token}?name=ravi.pdf`).set('Content-Type', 'application/octet-stream').send(pdf); expect(cv.status).toBe(201);
    expect((await request(app).post(`/api/public/careers/cv/${ap.body.data.upload_token}?name=ravi.pdf`).set('Content-Type', 'application/octet-stream').send(pdf)).status).toBe(404);   // used once
    const again = await request(app).post(`/api/public/careers/${slug}/jobs/${jobId}/apply`).send({ full_name: 'Ravi K', email: 'ravi@example.com', phone: '9876543210', consent: true }); expect(again.status).toBe(201);
    const bot = await request(app).post(`/api/public/careers/${slug}/jobs/${jobId}/apply`).send({ full_name: 'Spam', email: 'spam@example.com', phone: '9876543210', consent: true, website: 'http://x' }); expect(bot.status).toBe(201);
    const cands = await query(`SELECT id, full_name, source, resume_file_id, cover_note FROM hr_candidates WHERE job_id = $1`, [jobId]);
    expect(cands).toHaveLength(1); expect(cands[0]).toMatchObject({ full_name: 'Ravi K', source: 'Careers page', cover_note: 'I teach Arduino' }); expect(cands[0].resume_file_id).toBeTruthy();
    candId = cands[0].id;
    expect(await notes(hrId, 'New application: Ravi Kumar')).toBe(1);
  });
  it('with approval switched on, HR cannot issue the offer until an owner/admin approves; changing the offer asks again', async () => {
    expect((await hr.put('/api/hr/life/settings', { probation_months: 6, notice_days: 30, probation_notice_days: 15, settle_within_days: 2, offer_approval: true })).status).toBe(403);
    expect((await w.admin.put('/api/hr/life/settings', { probation_months: 6, notice_days: 30, probation_notice_days: 15, settle_within_days: 2, offer_approval: true })).status).toBe(200);
    await hr.patch(`/api/hr/hiring/candidates/${candId}`, { stage: 'offer', email: 'ravi@example.com', offer: { basic: 18000, hra: 6000, allowances: 1000, join_date: addDays(today, 10) } });
    const tpl = (await hr.get('/api/hr/letters/templates')).body.data.templates.find((x: any) => x.kind === 'offer');
    const blocked = await hr.post('/api/hr/letters', { template_id: tpl.id, candidate_id: candId, values: {} }); expect(blocked.status).toBe(409); expect(blocked.body.error.code).toBe('OFFER_NOT_APPROVED');
    expect((await hr.post(`/api/hr/hiring/candidates/${candId}/offer/request`, { note: 'Strong demo class' })).status).toBe(200);
    expect(await notes(adminId, 'Offer to approve: Ravi K')).toBe(1);
    expect((await hr.post(`/api/hr/hiring/candidates/${candId}/offer/decide`, { approve: true })).status).toBe(403);
    expect((await w.admin.post(`/api/hr/hiring/candidates/${candId}/offer/decide`, { approve: true })).status).toBe(200);
    await hr.patch(`/api/hr/hiring/candidates/${candId}`, { offer: { basic: 19000, hra: 6000, allowances: 1000, join_date: addDays(today, 10) } });
    expect((await hr.get(`/api/hr/hiring/candidates/${candId}`)).body.data.candidate.offer_status).toBeNull();     // terms changed: ask again
    expect((await hr.post('/api/hr/letters', { template_id: tpl.id, candidate_id: candId, values: {} })).status).toBe(409);
    const own = await w.admin.post('/api/hr/letters', { template_id: tpl.id, candidate_id: candId, values: {} }); expect(own.status).toBe(201);   // an owner issuing it approves it
    expect((await hr.get(`/api/hr/hiring/candidates/${candId}`)).body.data.candidate.offer_status).toBe('approved');
    await w.admin.put('/api/hr/life/settings', { probation_months: 6, notice_days: 30, probation_notice_days: 15, settle_within_days: 2, offer_approval: false });
  });
});

describe('email worker and unreadable attachments', () => {
  it('a message whose attachment cannot be read (file store not set up) is retried later and does not stop the other messages', async () => {
    const { runEmailWorkerOnce } = await import('../src/modules/email/outbox.js');
    const fileId = (await queryOne(`SELECT UUID() AS id`)).id as string;
    await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key) VALUES ($1,$2,$3,'slip.pdf','application/pdf',10,$4,NULL,'s3',$5)`,
      [fileId, w.orgId, adminId, 'a'.repeat(64), `${w.orgId}/files/${fileId}`]);
    const bad = (await queryOne(`SELECT UUID() AS id`)).id as string; const good = (await queryOne(`SELECT UUID() AS id`)).id as string;
    await exec(`INSERT INTO email_outbox (id, org_id, to_email, subject, body_text, category, attachments, created_at) VALUES ($1,$2,'a@example.test','With file','x','transactional',$3, NOW(3) - INTERVAL 1 SECOND)`, [bad, w.orgId, JSON.stringify([{ file_id: fileId, name: 'slip.pdf' }])]);
    await exec(`INSERT INTO email_outbox (id, org_id, to_email, subject, body_text, category) VALUES ($1,$2,'b@example.test','Plain','x','transactional')`, [good, w.orgId]);
    const sent: string[] = []; const provider = { name: 'test', send: async (m: any) => { sent.push(m.subject); return { ok: true as const, id: 'x' }; } };
    await expect(runEmailWorkerOnce({ provider: provider as any, limit: 200 })).resolves.toBeTruthy();
    expect(sent).toContain('Plain'); expect(sent).not.toContain('With file');
    const row = await queryOne(`SELECT status, attempts, last_error, next_attempt_at FROM email_outbox WHERE id = $1`, [bad]);
    expect(row.status).toBe('pending'); expect(row.attempts).toBe(1); expect(row.last_error).toMatch(/Attachment could not be read/); expect(row.next_attempt_at).not.toBeNull();
  });
});
