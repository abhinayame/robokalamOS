import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { csvCell } from '../../lib/security.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';

/**
 * Phase 55: what the centre spends, and profit per branch.
 * - Expenses are entered by staff with expense:manage (rent, kits, salaries outside payroll, marketing …), optionally with a receipt photo.
 * - Profit for a month, per branch: fees collected (after refunds, without the GST on tax invoices) minus that branch's expenses.
 *   Money that is not tied to a branch sits in a "Head office" row: expenses entered without a branch, school programme invoices paid
 *   that month, and trainer payroll for that month (approved or paid). Every figure is a sum of records; nothing is estimated.
 * Mounted at /api/ops.
 */
export const expenses = Router();
expenses.use(requireOrg);
const read = requireAnyPerm('expense:manage', 'ops:read'); const manage = requirePerm('expense:manage');
export const CATEGORIES = ['rent', 'salaries', 'kits', 'marketing', 'utilities', 'travel', 'repairs', 'software', 'other'] as const;
const monthRe = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const nextMonth = (m: string) => { const [y, mm] = m.split('-').map(Number); return mm === 12 ? `${y! + 1}-01` : `${y}-${String(mm! + 1).padStart(2, '0')}`; };
const d10 = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10));
const LBRANCH = `COALESCE(l.branch_id, (SELECT b2.branch_id FROM learner_batch_memberships m2 JOIN batches b2 ON b2.id = m2.batch_id WHERE m2.learner_id = l.id AND m2.status = 'active' ORDER BY m2.joined_at LIMIT 1), '')`;

const body = z.object({
  category: z.enum(CATEGORIES), amount: z.number().positive('Enter the amount.').max(100_000_000), spent_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick the date.'),
  paid_from: z.enum(['cash', 'bank']).default('bank'), branch_id: uuid.nullish(), vendor: z.string().trim().max(120).nullish(), note: z.string().trim().max(500).nullish(),
  receipt_file_id: uuid.nullish(),
});
async function check(orgId: string, b: z.infer<typeof body>, expenseId: string) {
  if (b.branch_id && !(await queryOne(`SELECT 1 AS x FROM branches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.branch_id, orgId]))) throw badRequest('Unknown branch.', [{ field: 'branch_id', message: 'Unknown branch.' }]);
  if (b.spent_on > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) throw badRequest('The date is in the future.', [{ field: 'spent_on', message: 'In the future.' }]);
  if (b.receipt_file_id) {
    const f = await queryOne(`SELECT id, owner_type, owner_id FROM files WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.receipt_file_id, orgId]);
    if (!f || (f.owner_type && !(f.owner_type === 'expense' && f.owner_id === expenseId))) throw badRequest('Upload the receipt first.', [{ field: 'receipt_file_id', message: 'Not an uploaded file.' }]);
    await exec(`UPDATE files SET owner_type = 'expense', owner_id = $2 WHERE id = $1`, [f.id, expenseId]);
  }
}
expenses.get('/expenses', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ month: monthRe, branch_id: z.string().optional() }), req.query);
  const args: unknown[] = [orgId, `${q.month}-01`, `${nextMonth(q.month)}-01`]; let extra = '';
  if (q.branch_id === 'none') extra = ' AND e.branch_id IS NULL'; else if (q.branch_id) { args.push(parse(uuid, q.branch_id)); extra = ` AND e.branch_id = $${args.length}`; }
  const rows = await query(`SELECT e.*, b.name AS branch_name, u.full_name AS created_by_name FROM org_expenses e LEFT JOIN branches b ON b.id = e.branch_id LEFT JOIN users u ON u.id = e.created_by
      WHERE e.org_id = $1 AND e.deleted_at IS NULL AND e.spent_on >= $2 AND e.spent_on < $3${extra} ORDER BY e.spent_on DESC, e.created_at DESC`, args);
  const list = rows.map((r: any) => ({ id: r.id, category: r.category, amount: (Number(r.amount_paise) / 100).toFixed(2), spent_on: d10(r.spent_on), paid_from: r.paid_from, branch_id: r.branch_id, branch_name: r.branch_name,
    vendor: r.vendor, note: r.note, receipt_file_id: r.receipt_file_id, created_by_name: r.created_by_name }));
  const byCat = CATEGORIES.map((c) => ({ category: c, amount: (rows.filter((r: any) => r.category === c).reduce((a: number, r: any) => a + Number(r.amount_paise), 0) / 100).toFixed(2) })).filter((c) => Number(c.amount) > 0);
  ok(res, { expenses: list, total: (rows.reduce((a: number, r: any) => a + Number(r.amount_paise), 0) / 100).toFixed(2), by_category: byCat,
    branches: await query(`SELECT id, name FROM branches WHERE org_id = $1 AND deleted_at IS NULL ORDER BY name`, [orgId]) });
}));
expenses.post('/expenses', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(body, req.body); const id = newId();
  await check(orgId, b, id);
  await exec(`INSERT INTO org_expenses (id, org_id, branch_id, category, amount_paise, spent_on, paid_from, vendor, note, receipt_file_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, orgId, b.branch_id ?? null, b.category, Math.round(b.amount * 100), b.spent_on, b.paid_from, b.vendor || null, b.note || null, b.receipt_file_id ?? null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'expense.created', entityType: 'expense', entityId: id, next: b, req });
  ok(res, { id }, undefined, 201);
}));
expenses.put('/expenses/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const b = parse(body, req.body);
  const prev = await queryOne(`SELECT * FROM org_expenses WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [id, orgId]); if (!prev) throw notFound('Expense');
  await check(orgId, b, id);
  await exec(`UPDATE org_expenses SET branch_id = $3, category = $4, amount_paise = $5, spent_on = $6, paid_from = $7, vendor = $8, note = $9, receipt_file_id = $10 WHERE id = $1 AND org_id = $2`,
    [id, orgId, b.branch_id ?? null, b.category, Math.round(b.amount * 100), b.spent_on, b.paid_from, b.vendor || null, b.note || null, b.receipt_file_id ?? null]);
  if (prev.receipt_file_id && prev.receipt_file_id !== (b.receipt_file_id ?? null)) await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1 AND owner_type = 'expense'`, [prev.receipt_file_id]);
  await audit({ orgId, actor: req.user, action: 'expense.updated', entityType: 'expense', entityId: id, previous: { amount_paise: Number(prev.amount_paise), category: prev.category, spent_on: d10(prev.spent_on) }, next: b, req });
  ok(res, { saved: true });
}));
expenses.delete('/expenses/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const r: any = await exec(`UPDATE org_expenses SET deleted_at = NOW(3) WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [id, orgId]);
  if (!Number(r?.affectedRows)) throw notFound('Expense');
  await audit({ orgId, actor: req.user, action: 'expense.deleted', entityType: 'expense', entityId: id, req });
  ok(res, { deleted: true });
}));
expenses.get('/expense-settings', read, wrap(async (req, res) => {
  const o = await queryOne(`SELECT acct_expense_ledger FROM organizations WHERE id = $1`, [orgIdOf(req)]);
  ok(res, { expense_ledger: o?.acct_expense_ledger ?? '' });
}));
expenses.put('/expense-settings', requirePerm('org:manage'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ expense_ledger: z.string().trim().max(80).regex(/^[^<>&"]*$/, 'Do not use < > & or ".') }), req.body);
  await exec(`UPDATE organizations SET acct_expense_ledger = $2 WHERE id = $1`, [orgId, b.expense_ledger || null]);
  ok(res, { saved: true });
}));

/** Income, expenses and profit per branch for one month. Amounts in rupees as strings with two decimals. */
export async function profitFor(orgId: string, month: string) {
  const o = await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]); const tz = o?.timezone || 'Asia/Kolkata';
  const from = zonedToUtc(`${month}-01`, '00:00', tz); const to = zonedToUtc(`${nextMonth(month)}-01`, '00:00', tz);
  const m = (rows: any[], f: string) => new Map(rows.map((r) => [String(r.branch ?? ''), Number(r[f] ?? 0)]));
  // fees in rupees (payments keep rupees), after refunds
  const fees = m(await query(`SELECT ${LBRANCH} AS branch, COALESCE(SUM(p.amount - p.refunded_amount), 0) AS v FROM payments p JOIN learners l ON l.id = p.learner_id
      WHERE p.org_id = $1 AND p.status <> 'voided' AND p.paid_at >= $2 AND p.paid_at < $3 GROUP BY ${LBRANCH}`, [orgId, from, to]), 'v');
  const gst = m(await query(`SELECT ${LBRANCH} AS branch, COALESCE(SUM(t.cgst + t.sgst + t.igst), 0) AS v FROM tax_invoices t JOIN payments p ON p.id = t.payment_id AND p.status <> 'voided'
      JOIN learners l ON l.id = t.learner_id WHERE t.org_id = $1 AND t.issued_at >= $2 AND t.issued_at < $3 GROUP BY ${LBRANCH}`, [orgId, from, to]), 'v');
  const spent = await query(`SELECT COALESCE(branch_id, '') AS branch, category, SUM(amount_paise) AS v FROM org_expenses WHERE org_id = $1 AND deleted_at IS NULL AND spent_on >= $2 AND spent_on < $3 GROUP BY COALESCE(branch_id, ''), category`,
    [orgId, `${month}-01`, `${nextMonth(month)}-01`]);
  const schools = await queryOne(`SELECT COALESCE(SUM(COALESCE(taxable_paise, amount_paise)), 0) AS v FROM partner_invoices WHERE org_id = $1 AND status = 'paid' AND paid_on >= $2 AND paid_on < $3`, [orgId, `${month}-01`, `${nextMonth(month)}-01`]);
  const payroll = await queryOne(`SELECT COALESCE(SUM(total_paise), 0) AS v FROM payroll_runs WHERE org_id = $1 AND month = $2 AND status IN ('approved','paid')`, [orgId, month]);
  const branches = await query(`SELECT id, name FROM branches WHERE org_id = $1 AND deleted_at IS NULL ORDER BY name`, [orgId]);
  const ids = new Set<string>([...branches.map((b: any) => b.id), ...fees.keys(), ...spent.map((s: any) => String(s.branch))]); ids.add('');
  const name = new Map(branches.map((b: any) => [b.id, b.name]));
  const p2 = (n: number) => n.toFixed(2);
  const rows = [...ids].map((id) => {
    const feesNet = (fees.get(id) ?? 0) - (gst.get(id) ?? 0);
    const schoolIncome = id === '' ? Number(schools?.v ?? 0) / 100 : 0;
    const mine = spent.filter((s: any) => String(s.branch) === id);
    const exp = mine.reduce((a: number, s: any) => a + Number(s.v), 0) / 100;
    const pay = id === '' ? Number(payroll?.v ?? 0) / 100 : 0;
    const income = feesNet + schoolIncome; const cost = exp + pay;
    return { branch_id: id || null, branch: id ? name.get(id) ?? 'Branch removed' : 'Head office / no branch', fees: p2(feesNet), gst_excluded: p2(gst.get(id) ?? 0), school_programmes: p2(schoolIncome), income: p2(income),
      expenses: p2(exp), payroll: p2(pay), costs: p2(cost), profit: p2(income - cost), margin_pct: income > 0 ? Math.round(((income - cost) / income) * 1000) / 10 : null,
      by_category: mine.map((s: any) => ({ category: s.category, amount: p2(Number(s.v) / 100) })) };
  }).filter((r) => r.branch_id || Number(r.income) || Number(r.costs));
  const sum = (f: 'income' | 'costs' | 'profit' | 'expenses' | 'payroll') => p2(rows.reduce((a, r) => a + Number(r[f]), 0));
  return { month, branches: rows, totals: { income: sum('income'), expenses: sum('expenses'), payroll: sum('payroll'), costs: sum('costs'), profit: sum('profit') } };
}
expenses.get('/profit', read, wrap(async (req, res) => {
  const q = parse(z.object({ month: monthRe }), req.query);
  ok(res, await profitFor(orgIdOf(req), q.month));
}));

/**
 * Phase 59: branches side by side over several months: income, costs and profit (as above), plus new leads, paid enrolments and
 * HRMS SJ salaries by the branch set on each employee. HRMS salaries are a separate column (not inside "costs"), because an
 * organization that also records salaries as Operations payroll runs would otherwise count them twice.
 */
export async function branchCompare(orgId: string, from: string, to: string) {
  const months: string[] = []; for (let m = from; m <= to; m = nextMonth(m)) months.push(m);
  const o = await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]); const tz = o?.timezone || 'Asia/Kolkata';
  const all = new Map<string, any>();
  const row = (id: string, name: string) => { if (!all.has(id)) all.set(id, { branch_id: id || null, branch: name, months: {} as Record<string, any> }); return all.get(id); };
  const branches = await query(`SELECT id, name FROM branches WHERE org_id = $1 AND deleted_at IS NULL ORDER BY name`, [orgId]);
  for (const b of branches) row(b.id, b.name);
  for (const m of months) {
    const p = await profitFor(orgId, m);
    const f = zonedToUtc(`${m}-01`, '00:00', tz); const t = zonedToUtc(`${nextMonth(m)}-01`, '00:00', tz);
    const leads = new Map((await query(`SELECT ${LBRANCH} AS branch, COUNT(*) AS n FROM crm_leads c JOIN learners l ON l.id = c.learner_id WHERE c.org_id = $1 AND c.created_at >= $2 AND c.created_at < $3 GROUP BY ${LBRANCH}`, [orgId, f, t])).map((r: any) => [String(r.branch ?? ''), Number(r.n)]));
    const enrol = new Map((await query(`SELECT ${LBRANCH} AS branch, COUNT(*) AS n FROM demo_enrolments x JOIN learners l ON l.id = x.learner_id WHERE x.org_id = $1 AND x.status = 'enrolled' AND x.paid_at >= $2 AND x.paid_at < $3 GROUP BY ${LBRANCH}`, [orgId, f, t])).map((r: any) => [String(r.branch ?? ''), Number(r.n)]));
    const hr = new Map((await query(`SELECT COALESCE(e.branch_id, '') AS branch, SUM(p.gross_paise - p.lop_paise + p.ot_paise + p.bonus_paise + p.esi_employer_paise) AS v FROM hr_payroll p
        JOIN hr_employees e ON e.org_id = p.org_id AND e.user_id = p.user_id WHERE p.org_id = $1 AND p.pay_month = $2 AND p.status IN ('sent','paid') GROUP BY COALESCE(e.branch_id, '')`, [orgId, m])).map((r: any) => [String(r.branch), Number(r.v) / 100]));
    const ids = new Set<string>([...p.branches.map((b) => b.branch_id ?? ''), ...leads.keys(), ...enrol.keys(), ...hr.keys()]);
    for (const id of ids) {
      const pb = p.branches.find((b) => (b.branch_id ?? '') === id);
      const r = row(id, pb?.branch ?? (id ? branches.find((b: any) => b.id === id)?.name ?? 'Branch removed' : 'Head office / no branch'));
      const income = Number(pb?.income ?? 0); const costs = Number(pb?.costs ?? 0); const hrPay = hr.get(id) ?? 0;
      r.months[m] = { income, costs, profit: Math.round((income - costs) * 100) / 100, hr_salaries: Math.round(hrPay * 100) / 100, profit_after_hr: Math.round((income - costs - hrPay) * 100) / 100,
        leads: leads.get(id) ?? 0, enrolments: enrol.get(id) ?? 0 };
    }
  }
  const out = [...all.values()].map((r) => {
    const vals = Object.values(r.months) as any[]; const sum = (k: string) => Math.round(vals.reduce((a, v) => a + Number(v[k] ?? 0), 0) * 100) / 100;
    const totals = { income: sum('income'), costs: sum('costs'), profit: sum('profit'), hr_salaries: sum('hr_salaries'), profit_after_hr: sum('profit_after_hr'), leads: sum('leads'), enrolments: sum('enrolments') };
    return { ...r, totals: { ...totals, margin_pct: totals.income > 0 ? Math.round(totals.profit_after_hr / totals.income * 1000) / 10 : null, per_enrolment_income: totals.enrolments ? Math.round(totals.income / totals.enrolments) : null } };
  }).filter((r) => r.branch_id || Object.values(r.totals).some((v) => v));
  return { from, to, months, branches: out };
}
expenses.get('/branch-compare', read, wrap(async (req, res) => {
  const q = parse(z.object({ from: monthRe, to: monthRe, format: z.enum(['json', 'csv']).default('json') }), req.query);
  if (q.to < q.from) throw badRequest('The end month is before the start month.');
  const n = (Number(q.to.slice(0, 4)) - Number(q.from.slice(0, 4))) * 12 + Number(q.to.slice(5)) - Number(q.from.slice(5)) + 1;
  if (n > 12) throw badRequest('Choose at most 12 months.');
  const r = await branchCompare(orgIdOf(req), q.from, q.to);
  if (q.format === 'csv') {
    const head = ['Branch', 'Month', 'Income', 'Costs', 'Profit', 'HRMS salaries', 'Profit after HRMS salaries', 'New leads', 'Paid enrolments'];
    const lines = r.branches.flatMap((b) => r.months.map((m) => { const v = b.months[m] ?? {}; return [b.branch, m, v.income ?? 0, v.costs ?? 0, v.profit ?? 0, v.hr_salaries ?? 0, v.profit_after_hr ?? 0, v.leads ?? 0, v.enrolments ?? 0].map((x) => csvCell(x)).join(','); }));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="branches-${q.from}-to-${q.to}.csv"`);
    return res.send(`\ufeff${[head.join(','), ...lines].join('\r\n')}`);
  }
  ok(res, r);
}));
