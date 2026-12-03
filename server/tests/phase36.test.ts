import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { exec, queryOne } from '../src/db/pool.js';
import { buildWorld, client, login, mobile, newLearner, PASSWORD, uniq, type World } from './helpers.js';

let w: World; let other: World; let adminId = '';
let teacher: ReturnType<typeof client>; let acct: ReturnType<typeof client>;
const month = new Date().toISOString().slice(0, 7);
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });   // the organization's day (IST), not UTC

beforeAll(async () => {
  w = await buildWorld(); other = await buildWorld();
  adminId = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail]))!.id;
  teacher = client(await login(w.teachers.t1.email));
  const au = `ac-${uniq()}@test.dev`; await w.admin.post('/api/users', { full_name: 'Accountant A', email: au, password: PASSWORD, roles: [{ role: 'accountant' }] }); acct = client(await login(au));
});

describe('inventory', () => {
  it('receives, issues to a child, transfers between branches and never goes below zero', async () => {
    const it1 = await w.admin.post('/api/ops/inventory/items', { name: 'Robotics starter kit', sku: 'kit-01', cost: 1200, price: 1800, reorder_level: 3 });
    expect(it1.status).toBe(201); const id = it1.body.data.id;
    expect((await w.admin.post('/api/ops/inventory/items', { name: 'Copy', sku: 'KIT-01' })).status).toBe(409);
    expect((await teacher.post('/api/ops/inventory/items', { name: 'Nope', sku: 'X1' })).status).toBe(403);
    expect((await w.admin.post('/api/ops/inventory/moves', { kind: 'receive', item_id: id, qty: 10, unit_cost: 1100 })).status).toBe(201);
    const kid = await newLearner(w, { full_name: 'Aarav Rao', parent: { full_name: 'Kavya Rao', mobile: mobile() }, batch_ids: [w.batches.roboA] });
    expect((await w.admin.post('/api/ops/inventory/moves', { kind: 'issue', item_id: id, qty: 2, learner_id: kid.id })).status).toBe(201);
    expect((await w.admin.post('/api/ops/inventory/moves', { kind: 'transfer', item_id: id, qty: 5, to_branch_id: w.branchA })).status).toBe(201);
    expect((await w.admin.post('/api/ops/inventory/moves', { kind: 'transfer', item_id: id, qty: 1, to_branch_id: '' })).status).toBe(400);
    const tooMany = await w.admin.post('/api/ops/inventory/moves', { kind: 'issue', item_id: id, qty: 4 });
    expect(tooMany.status).toBe(409); expect(tooMany.body.error.code).toBe('NOT_ENOUGH_STOCK');
    expect((await w.admin.post('/api/ops/inventory/moves', { kind: 'adjust', item_id: id, branch_id: w.branchA, counted: 4 })).status).toBe(400);   // a reason is required
    expect((await w.admin.post('/api/ops/inventory/moves', { kind: 'adjust', item_id: id, branch_id: w.branchA, counted: 4, note: 'One broken' })).status).toBe(201);
    const inv = (await teacher.get('/api/ops/inventory')).body.data; const row = inv.items.find((i: any) => i.id === id);
    expect(row).toMatchObject({ sku: 'KIT-01', cost: 1100, total: 7, issued_30d: 2, low: false }); expect(row.by_place).toMatchObject({ '': 3, [w.branchA]: 4 });
    expect(inv.places[0]).toMatchObject({ id: '', name: 'Main store' });
    const moves = (await w.admin.get(`/api/ops/inventory/moves?learner_id=${kid.id}`)).body.data; expect(moves).toHaveLength(1);
    expect((await other.admin.get('/api/ops/inventory')).body.data.items).toHaveLength(0);
    expect((await other.admin.post('/api/ops/inventory/moves', { kind: 'receive', item_id: id, qty: 1 })).status).toBe(404);
    await w.admin.post('/api/ops/inventory/moves', { kind: 'issue', item_id: id, qty: 3 });
    await w.admin.post('/api/ops/inventory/moves', { kind: 'issue', item_id: id, branch_id: w.branchA, qty: 2 });   // 2 left in all, at or under the reorder level of 3
    expect((await w.admin.get('/api/ops/inventory')).body.data.items.find((i: any) => i.id === id).low).toBe(true);
  });
});

describe('payroll runs', () => {
  it('builds a run from held classes, takes adjustments, locks once approved and gives payslips', async () => {
    const start = new Date(); start.setUTCDate(1); start.setUTCHours(5, 0, 0, 0);
    await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Held',$4,DATE_ADD($4, INTERVAL 120 MINUTE),'completed',$5)`, [randomUUID(), w.orgId, w.batches.roboA, start, adminId]);
    await w.admin.post(`/api/batches/${w.batches.roboA}/teachers`, { teacher_id: w.teachers.t1.id, role: 'lead' });
    await exec(`UPDATE teacher_batch_memberships SET assigned_at = DATE_SUB(assigned_at, INTERVAL 60 DAY) WHERE teacher_user_id = $1`, [w.teachers.t1.id]);
    await w.admin.put(`/api/payroll/rates/${w.teachers.t1.id}`, { rate_per_hour: 500, effective_from: `${month}-01` });
    expect((await teacher.post('/api/ops/payroll/runs', { month })).status).toBe(403);
    expect((await w.admin.post('/api/ops/payroll/runs', { month: '2099-01' })).status).toBe(400);
    const r = await w.admin.post('/api/ops/payroll/runs', { month }); expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await w.admin.post('/api/ops/payroll/runs', { month })).status).toBe(409);
    const line = r.body.data.lines.find((l: any) => l.teacher_id === w.teachers.t1.id);
    expect(line).toMatchObject({ classes: 1, hours: 2, rate_per_hour: 500, base: 1000, total: 1000 });
    expect((await w.admin.put(`/api/ops/payroll/lines/${line.id}`, { adjustments: [{ label: 'Advance', amount: -5000 }] })).status).toBe(400);
    expect((await w.admin.put(`/api/ops/payroll/lines/${line.id}`, { adjustments: [{ label: 'Travel', amount: 250 }, { label: 'Advance', amount: -100 }] })).status).toBe(200);
    let v = (await w.admin.post(`/api/ops/payroll/runs/${r.body.data.id}/refresh`)).body.data;   // refresh keeps adjustments
    expect(v.lines.find((l: any) => l.id === line.id || l.teacher_id === w.teachers.t1.id).total).toBe(1150);
    expect((await w.admin.put(`/api/ops/payroll/runs/${r.body.data.id}/status`, { status: 'paid' })).status).toBe(409);
    expect((await w.admin.put(`/api/ops/payroll/runs/${r.body.data.id}/status`, { status: 'approved' })).status).toBe(200);
    expect((await w.admin.put(`/api/ops/payroll/lines/${line.id}`, { adjustments: [] })).status).toBe(409);
    expect((await w.admin.del(`/api/ops/payroll/runs/${r.body.data.id}`)).status).toBe(409);
    expect((await w.admin.put(`/api/ops/payroll/runs/${r.body.data.id}/status`, { status: 'paid', reference: 'NEFT-778' })).status).toBe(200);
    v = (await acct.get(`/api/ops/payroll/runs/${r.body.data.id}`)).body.data; expect(v.status).toBe('paid'); expect(v.total).toBeGreaterThanOrEqual(1150);
    const pdf = await w.admin.get(`/api/ops/payroll/lines/${line.id}/payslip.pdf`); expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((await other.admin.get(`/api/ops/payroll/runs/${r.body.data.id}`)).status).toBe(404);
    // and it reaches the accounts export
    const x = await acct.get(`/api/ops/export?kind=payroll&format=zoho&from=${month}-01&to=${today}`);
    expect(x.status).toBe(200); expect(x.text).toContain('Trainer Salaries'); expect(x.text).toContain('NEFT-778');
  });
});

describe('school programmes', () => {
  it('tracks an agreement, links batches, invoices the school and flags renewals', async () => {
    const p = (await w.admin.post('/api/demo/partners', { name: 'Sunrise High School', code: `sun${uniq()}`, contact_name: 'Principal' })).body.data;
    const end = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    expect((await w.admin.post('/api/ops/agreements', { partner_id: p.id, title: 'After-school robotics', start_date: today, end_date: '2020-01-01', students: 40, rate: 600, billing: 'monthly' })).status).toBe(400);
    expect((await teacher.post('/api/ops/agreements', { partner_id: p.id, title: 'X', start_date: today, end_date: end, students: 1, rate: 1, billing: 'monthly' })).status).toBe(403);
    const a = await w.admin.post('/api/ops/agreements', { partner_id: p.id, title: 'After-school robotics', start_date: today, end_date: end, students: 40, rate: 600, billing: 'monthly', batch_ids: [w.batches.roboB] });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    await newLearner(w, { full_name: 'School Kid', parent: { full_name: 'Parent One', mobile: mobile() }, batch_ids: [w.batches.roboB] });
    const inv = await w.admin.post(`/api/ops/agreements/${a.body.data.id}/invoices`, { period_label: 'December', due_date: today });
    expect(inv.status).toBe(201); expect(inv.body.data.amount).toBe(24000); expect(inv.body.data.invoice_no).toMatch(/-SCH-0001$/);
    const inv2 = await w.admin.post(`/api/ops/agreements/${a.body.data.id}/invoices`, { period_label: 'Extra kits', amount: 1500, due_date: today });
    expect(inv2.body.data.invoice_no).toMatch(/-SCH-0002$/);
    expect((await w.admin.put(`/api/ops/partner-invoices/${inv2.body.data.id}`, { status: 'paid', reference: 'CHQ 1122' })).status).toBe(200);
    let d = (await acct.get('/api/ops/partners')).body.data; let ag = d.agreements.find((x: any) => x.id === a.body.data.id);
    expect(ag).toMatchObject({ students: 40, rate: 600, per_period: 24000, invoiced: 25500, paid: 1500, outstanding: 24000, renewal_due: true });
    expect(ag.enrolled).toBeGreaterThanOrEqual(1); expect(typeof ag.batches).toBe('string');
    const pdf = await w.admin.get(`/api/ops/partner-invoices/${inv.body.data.id}/pdf`); expect(pdf.status).toBe(200);
    expect((await w.admin.put(`/api/ops/partner-invoices/${inv.body.data.id}`, { status: 'void' })).status).toBe(200);
    expect((await w.admin.put(`/api/ops/partner-invoices/${inv.body.data.id}`, { status: 'paid' })).status).toBe(409);
    const x = await w.admin.get(`/api/ops/export?kind=partner_invoices&format=tally&from=${new Date().toISOString().slice(0, 10) < today ? new Date().toISOString().slice(0, 10) : today}&to=${today}`);
    expect(x.status).toBe(200); expect(x.text).toContain('<VOUCHER VCHTYPE="Sales"'); expect(x.text).toContain('Sunrise High School'); expect(x.headers['x-rows']).toBe('1');   // the void one is left out
    const ren = await w.admin.post(`/api/ops/agreements/${a.body.data.id}/renew`, { end_date: new Date(Date.now() + 400 * 86_400_000).toISOString().slice(0, 10), rate: 650 });
    expect(ren.status).toBe(201);
    d = (await w.admin.get('/api/ops/partners')).body.data; ag = d.agreements.find((x: any) => x.id === ren.body.data.id);
    expect(ag).toMatchObject({ status: 'active', rate: 650, renewal_due: false }); expect(ag.enrolled).toBeGreaterThanOrEqual(1);
    expect(d.agreements.find((x: any) => x.id === a.body.data.id).status).toBe('ended');
    expect((await other.admin.get('/api/ops/partners')).body.data.agreements).toHaveLength(0);
  });
});

/** Give a child a fee to owe, so a payment can be recorded against it. */
async function owe(id: string) {
  const plan = (await w.admin.post('/api/fees/plans', { name: `Term ${uniq()}`, items: [{ label: 'Term 1', amount: 9000, due_days: 0 }] })).body.data;
  expect((await w.admin.post('/api/fees/assign', { plan_id: plan.id, selector: { learner_ids: [id] }, start_date: today, confirm: true })).status).toBe(201);
}

describe('branches and accounts', () => {
  it('shows each branch this month against last month', async () => {
    const kid = await newLearner(w, { full_name: 'Branch Kid', branch_id: w.branchA, parent: { full_name: 'Parent One', mobile: mobile() }, batch_ids: [w.batches.roboA] });
    await owe(kid.id);
    const pay = await w.admin.post('/api/fees/payments', { learner_id: kid.id, amount: 3000, method: 'cash', reference: 'R-1' }); expect(pay.status, JSON.stringify(pay.body)).toBe(201);
    expect((await teacher.get('/api/ops/branches')).status).toBe(403);
    expect((await w.admin.get('/api/ops/branches?month=2026-13')).status).toBe(400);
    const d = (await acct.get(`/api/ops/branches?month=${month}`)).body.data;
    expect(d.month).toBe(month); const a = d.branches.find((b: any) => b.id === w.branchA);
    expect(a.now.active).toBeGreaterThanOrEqual(1); expect(a.now.collected).toBeGreaterThanOrEqual(3000); expect(a.before).toBeTruthy();
    expect(d.totals.now.collected).toBeGreaterThanOrEqual(3000);
  });
  it('exports fee receipts to Tally and Zoho with the ledger names you set', async () => {
    expect((await acct.put('/api/ops/accounting', { income_ledger: 'Tuition', cash_ledger: 'Cash', bank_ledger: 'HDFC', salary_ledger: 'Salaries', partner_ledger: 'Schools' })).status).toBe(403);
    expect((await w.admin.put('/api/ops/accounting', { income_ledger: 'Fees <x>', cash_ledger: 'Cash', bank_ledger: 'HDFC', salary_ledger: 'Salaries', partner_ledger: 'Schools' })).status).toBe(400);
    expect((await w.admin.put('/api/ops/accounting', { income_ledger: 'Tuition Fees', cash_ledger: 'Cash-in-hand', bank_ledger: 'HDFC Current', salary_ledger: 'Trainer Salaries', partner_ledger: 'Schools' })).status).toBe(200);
    expect((await acct.get('/api/ops/accounting')).body.data).toMatchObject({ income_ledger: 'Tuition Fees', bank_ledger: 'HDFC Current' });
    const kid = await newLearner(w, { full_name: '=Danger & Co', parent: { full_name: 'Parent One', mobile: mobile() }, batch_ids: [w.batches.pyB] });
    await owe(kid.id);
    expect((await w.admin.post('/api/fees/payments', { learner_id: kid.id, amount: 2500, method: 'upi', reference: 'UTR9' })).status).toBe(201);
    const t = await acct.get(`/api/ops/export?kind=receipts&format=tally&from=${today}&to=${today}`);
    expect(t.status).toBe(200); expect(t.headers['content-type']).toContain('xml'); expect(t.headers['content-disposition']).toContain('.xml');
    expect(t.text).toContain('<LEDGERNAME>HDFC Current</LEDGERNAME>'); expect(t.text).toContain('<LEDGERNAME>Cash-in-hand</LEDGERNAME>'); expect(t.text).toContain('Danger &amp; Co');
    expect(t.text).toContain('<AMOUNT>-2500.00</AMOUNT>'); expect(t.text).toContain('<AMOUNT>2500.00</AMOUNT>');
    const z = await acct.get(`/api/ops/export?kind=receipts&format=zoho&from=${today}&to=${today}`);
    expect(z.status).toBe(200); expect(z.text.split('\r\n')[0]).toContain('Payment Date'); expect(z.text).toContain("'=Danger & Co"); expect(z.text).toContain('UTR9');
    expect((await acct.get(`/api/ops/export?kind=receipts&format=zoho&from=${today}&to=2020-01-01`)).status).toBe(400);
    expect((await teacher.get(`/api/ops/export?kind=receipts&format=zoho&from=${today}&to=${today}`)).status).toBe(403);
    expect((await other.admin.get(`/api/ops/export?kind=receipts&format=tally&from=${today}&to=${today}`)).headers['x-rows']).toBe('0');
  });
});
