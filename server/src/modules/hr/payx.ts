import { Router, type Request } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { toPaise } from '../fees/money.js';
import { FONT } from '../fees/receipt.js';
import { act, employeeOf, selfOf, settingsOf, today, type BankLayout, type HrSettings } from './common.js';
import { ensureTemplates, fill, fmtDate, issueLetter, letterValues } from './letters.js';
import { SECTIONS, fyOfMonth, oldRegimeDeductions, yearlyTaxFor } from './workforce.js';

/**
 * Phase 61, pay and compliance:
 *  1. Bank salary files in a bank's own layout (starting layouts for some banks, each editable: banks change their formats).
 *  2. State-wise professional tax, labour welfare fund and the month's challan figures (PF, ESI, PT, LWF, TDS).
 *  3. Form 24Q figures for a quarter (Annexure I, and Annexure II in the last quarter). The return itself is filed with the
 *     government's own utility; these are the numbers to put in it.
 *  4. Form 12BB: the employee completes and signs it online; it is checked against the proofs already uploaded with the tax declaration.
 *  5. The full-and-final settlement statement as a PDF, and the settlement, relieving and experience letters issued in one step.
 * Mounted at /api/hr/payx (HR) and /api/hr/payx-me (the employee).
 */
export const payxRouter = Router();
export const payxMe = Router();
payxRouter.use(requireOrg); payxMe.use(requireOrg, requirePerm('hr:self'));
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage'); const confirm = requirePerm('hr:payroll_confirm');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const fyQ = z.string().regex(/^\d{4}-\d{2}$/, 'Use a financial year like 2026-27.').refine((v) => (Number(v.slice(0, 4)) + 1) % 100 === Number(v.slice(5)), 'Use a financial year like 2026-27.');
const pan = z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'A PAN looks like ABCDE1234F.');
const rs = (p: unknown) => Number(p ?? 0) / 100;
const inr = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ymdOf = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const fyMonths = (fy: string) => { const y = Number(fy.slice(0, 4)); return Array.from({ length: 12 }, (_, i) => { const m = ((i + 3) % 12) + 1; return `${m >= 4 ? y : y + 1}-${String(m).padStart(2, '0')}`; }); };
/** Taxable pay in a salary row: the salary earned, overtime and bonus (claims paid back are not income). */
const taxablePay = (r: any) => Number(r.gross_paise) - Number(r.lop_paise) + Number(r.ot_paise ?? 0) + Number(r.bonus_paise ?? 0);

function pdfDoc(title: string, margin = 48) {
  const doc = new PDFDocument({ size: 'A4', margin, info: { Title: title } });
  doc.registerFont('R', FONT.r); doc.registerFont('B', FONT.b);
  const chunks: Buffer[] = []; doc.on('data', (c) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  return { doc, done };
}
const sendPdf = (res: any, name: string, buf: Buffer) => res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'private, no-store' }).send(buf);
async function companyOf(orgId: string, s?: HrSettings) {
  const st = s ?? await settingsOf(orgId); const org = await queryOne(`SELECT name FROM organizations WHERE id = $1`, [orgId]);
  return { name: st.company_name || org?.name || '', address: st.company_address ?? '' };
}

// ================================================================== 1. bank salary file layouts
export const BANK_FIELDS = ['beneficiary_name', 'account_no', 'ifsc', 'amount', 'narration', 'employee_code', 'email', 'payment_mode', 'txn_type', 'debit_account', 'value_date', 'blank'] as const;
const FIELD_LABEL: Record<string, string> = { beneficiary_name: 'Beneficiary name', account_no: 'Account number', ifsc: 'IFSC', amount: 'Amount', narration: 'Narration', employee_code: 'Employee code', email: 'Email',
  payment_mode: 'Payment mode (NEFT / RTGS / same bank)', txn_type: 'Transaction code (same as payment mode, the bank\'s code)', debit_account: 'Your debit account', value_date: 'Value date (DD/MM/YYYY)', blank: '(empty column)' };
/**
 * Starting layouts. They follow the usual shape of these banks' bulk-upload sheets, but banks change their formats and set them per
 * customer: compare with the sample file your bank gave you and edit the layout before the first upload.
 */
export const BANK_PRESETS: BankLayout[] = [
  { id: 'preset:generic', name: 'Simple (any bank)', delimiter: ',', header: true, columns: [{ label: 'Beneficiary Name', field: 'beneficiary_name' }, { label: 'Account Number', field: 'account_no' }, { label: 'IFSC', field: 'ifsc' }, { label: 'Amount', field: 'amount' }, { label: 'Narration', field: 'narration' }] },
  { id: 'preset:hdfc', name: 'HDFC Bank (starting layout)', delimiter: ',', header: false, ifsc_prefix: 'HDFC', codes: { same: 'I', neft: 'N', rtgs: 'R' },
    columns: [{ label: 'Transaction Type', field: 'txn_type' }, { label: 'Beneficiary Code', field: 'employee_code' }, { label: 'Beneficiary Account Number', field: 'account_no' }, { label: 'Instrument Amount', field: 'amount' },
      { label: 'Beneficiary Name', field: 'beneficiary_name' }, { label: 'Transaction Date', field: 'value_date' }, { label: 'IFSC Code', field: 'ifsc' }, { label: 'Beneficiary Email', field: 'email' }, { label: 'Narration', field: 'narration' }] },
  { id: 'preset:icici', name: 'ICICI Bank (starting layout)', delimiter: ',', header: true, ifsc_prefix: 'ICIC', codes: { same: 'FT', neft: 'NEFT', rtgs: 'RTGS' },
    columns: [{ label: 'Debit Ac No', field: 'debit_account' }, { label: 'Beneficiary Ac No', field: 'account_no' }, { label: 'Beneficiary Name', field: 'beneficiary_name' }, { label: 'Amt', field: 'amount' },
      { label: 'Pay Mod', field: 'payment_mode' }, { label: 'Date', field: 'value_date' }, { label: 'IFSC', field: 'ifsc' }, { label: 'Remarks', field: 'narration' }] },
  { id: 'preset:sbi', name: 'State Bank of India (starting layout)', delimiter: ',', header: true, ifsc_prefix: 'SBIN', codes: { same: 'SBI', neft: 'NEFT', rtgs: 'RTGS' },
    columns: [{ label: 'Beneficiary Account No', field: 'account_no' }, { label: 'IFSC', field: 'ifsc' }, { label: 'Beneficiary Name', field: 'beneficiary_name' }, { label: 'Amount', field: 'amount' }, { label: 'Mode', field: 'payment_mode' }, { label: 'Remarks', field: 'narration' }] },
  { id: 'preset:axis', name: 'Axis Bank (starting layout)', delimiter: ',', header: true, ifsc_prefix: 'UTIB', codes: { same: 'I', neft: 'N', rtgs: 'R' },
    columns: [{ label: 'Payment Method', field: 'payment_mode' }, { label: 'Amount', field: 'amount' }, { label: 'Value Date', field: 'value_date' }, { label: 'Beneficiary Name', field: 'beneficiary_name' },
      { label: 'Beneficiary Account Number', field: 'account_no' }, { label: 'Beneficiary Email', field: 'email' }, { label: 'Remarks', field: 'narration' }, { label: 'IFSC Code', field: 'ifsc' }, { label: 'Debit Account', field: 'debit_account' }] },
];
const layoutIn = z.object({ id: z.string().trim().min(1).max(40), name: z.string().trim().min(2).max(80), delimiter: z.enum([',', '|', '\\t']), header: z.boolean(),
  columns: z.array(z.object({ label: z.string().trim().min(1).max(60), field: z.enum(BANK_FIELDS) })).min(1).max(20),
  codes: z.object({ same: z.string().trim().min(1).max(10), neft: z.string().trim().min(1).max(10), rtgs: z.string().trim().min(1).max(10) }).nullish(), ifsc_prefix: z.string().trim().toUpperCase().regex(/^[A-Z]{4}$/).nullish() });

payxRouter.get('/bank-layouts', requireAnyPerm('hr:read', 'hr:payroll_confirm'), wrap(async (req, res) => {
  const s = await settingsOf(orgIdOf(req));
  ok(res, { presets: BANK_PRESETS, saved: s.bank_layouts, debit_account: s.bank_debit_account, fields: BANK_FIELDS.map((f) => ({ key: f, label: FIELD_LABEL[f] })),
    note: 'The bank layouts are starting points. Check the column order and codes against your bank\'s sample file before the first upload, and edit them to match.' });
}));
payxRouter.put('/bank-layouts', manage, wrap(async (req, res) => {
  const b = parse(z.object({ layouts: z.array(layoutIn).max(10), debit_account: z.string().trim().regex(/^\d{6,20}$/, 'Enter the account number, digits only.').nullish() }), req.body);
  const ids = b.layouts.map((l) => l.id); if (new Set(ids).size !== ids.length) throw badRequest('Two layouts have the same id.');
  if (ids.some((i) => i.startsWith('preset:'))) throw badRequest('Give your own layout an id that does not start with "preset:".');
  const orgId = orgIdOf(req); await settingsOf(orgId);
  await exec(`UPDATE hr_settings SET bank_layouts = $2, bank_debit_account = $3 WHERE org_id = $1`, [orgId, JSON.stringify(b.layouts), b.debit_account || null]);
  await audit({ orgId, actor: req.user, action: 'hr.bank_layouts_saved', entityType: 'hr_settings', entityId: orgId, next: { layouts: ids }, req });
  ok(res, { saved: true });
}));
const cell = (v: string, d: string) => (v.includes(d) || v.includes('"') || v.includes('\n') ? `"${v.replace(/"/g, '""')}"` : v);
/** The salaries sent for payment that month, in the chosen layout. Only the confirmer (owner/admin) downloads it, like the plain bank file. */
payxRouter.get('/bank-file', confirm, wrap(async (req, res) => {
  const q = parse(z.object({ month: monthQ, layout: z.string().min(1).max(40) }), req.query); const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  const layout = [...BANK_PRESETS, ...s.bank_layouts].find((l) => l.id === q.layout); if (!layout) throw notFound('Bank layout');
  const rows = await query(`SELECT p.id, p.net_paise, u.full_name, u.email, e.employee_code, e.bank_account_name, e.bank_account_no, e.bank_ifsc FROM hr_payroll p JOIN users u ON u.id = p.user_id LEFT JOIN hr_employees e ON e.org_id = p.org_id AND e.user_id = p.user_id
     WHERE p.org_id = $1 AND p.pay_month = $2 AND p.status = 'submitted' AND p.net_paise > 0 ORDER BY u.full_name`, [orgId, q.month]);
  if (!rows.length) throw badRequest('No salaries are waiting to be paid for that month. HR sends them first.');
  const missing = rows.filter((r: any) => !r.bank_account_no || !r.bank_ifsc).map((r: any) => r.full_name);
  if (missing.length) throw badRequest(`Bank details are missing for: ${missing.join(', ')}. Add them on the employee page first.`, { missing });
  if (layout.columns.some((c) => c.field === 'debit_account') && !s.bank_debit_account) throw badRequest('This layout needs your debit account number. Add it under Bank layouts.');
  const d = await today(orgId); const valueDate = `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  const codes = layout.codes ?? { same: 'IFT', neft: 'NEFT', rtgs: 'RTGS' };
  const delim = layout.delimiter === '\\t' ? '\t' : layout.delimiter;
  const lines: string[] = [];
  if (layout.header) lines.push(layout.columns.map((c) => cell(c.label, delim)).join(delim));
  for (const r of rows) {
    const ifsc = String(r.bank_ifsc).toUpperCase(); const amt = Number(r.net_paise);
    const mode = layout.ifsc_prefix && ifsc.startsWith(layout.ifsc_prefix) ? codes.same : amt >= 2_00_000_00 ? codes.rtgs : codes.neft;
    const v: Record<string, string> = { beneficiary_name: String(r.bank_account_name || r.full_name), account_no: String(r.bank_account_no), ifsc, amount: (amt / 100).toFixed(2), narration: `Salary ${q.month}`,
      employee_code: String(r.employee_code ?? ''), email: String(r.email ?? ''), payment_mode: mode, txn_type: mode, debit_account: s.bank_debit_account ?? '', value_date: valueDate, blank: '' };
    lines.push(layout.columns.map((c) => cell(v[c.field] ?? '', delim)).join(delim));
  }
  await audit({ orgId, actor: req.user, action: 'hr.bank_file_downloaded', entityType: 'hr_payroll', entityId: q.month, next: { rows: rows.length, layout: layout.id }, req });
  const ext = delim === ',' ? 'csv' : 'txt';
  res.setHeader('Content-Type', ext === 'csv' ? 'text/csv; charset=utf-8' : 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="salary-${layout.id.replace(/[^a-z0-9]+/gi, '-')}-${q.month}.${ext}"`);
  res.send(lines.join('\r\n'));
}));

// ================================================================== 2. state PT, LWF, challans
const slabIn = z.object({ upto: z.coerce.number().min(0).max(100_000_000).nullable(), amount: z.coerce.number().min(0).max(100_000) });
const statutoryIn = z.object({
  pt_state_slabs: z.record(z.string().trim().min(2).max(40), z.object({ slabs: z.array(slabIn).max(12), february_amount: z.coerce.number().min(0).max(100_000).nullable() })).default({}),
  lwf_enabled: z.boolean(), lwf_rules: z.record(z.string().trim().min(1).max(40), z.object({ employee: z.coerce.number().min(0).max(10_000), employer: z.coerce.number().min(0).max(10_000), months: z.array(z.number().int().min(1).max(12)).min(1).max(12) })).default({}),
  challan_rates: z.object({ pf_admin_percent: z.coerce.number().min(0).max(5), edli_percent: z.coerce.number().min(0).max(5) }),
  tan: z.string().trim().toUpperCase().regex(/^[A-Z]{4}\d{5}[A-Z]$/, 'A TAN looks like ABCD12345E.').nullish(),
});
payxRouter.get('/statutory', read, wrap(async (req, res) => {
  const s = await settingsOf(orgIdOf(req));
  ok(res, { pt_enabled: s.pt_enabled, pt_slabs: s.pt_slabs, pt_state_slabs: s.pt_state_slabs, lwf_enabled: s.lwf_enabled, lwf_rules: s.lwf_rules, challan_rates: s.challan_rates, tan: s.tan,
    esi_enabled: s.esi_enabled, pf_percent: s.pf_percent,
    states: (await query(`SELECT work_state AS state, COUNT(*) AS people FROM hr_employees WHERE org_id = $1 AND status <> 'exited' GROUP BY work_state ORDER BY work_state`, [orgIdOf(req)])).map((r: any) => ({ state: r.state, people: Number(r.people) })),
    note: 'Rates and slabs change by state and by year. Enter the ones that apply to you now; nothing here is a built-in official rate.' });
}));
payxRouter.put('/statutory', manage, wrap(async (req, res) => {
  const b = parse(statutoryIn, req.body); const orgId = orgIdOf(req); await settingsOf(orgId);
  await exec(`UPDATE hr_settings SET pt_state_slabs = $2, lwf_enabled = $3, lwf_rules = $4, challan_rates = $5, tan = $6 WHERE org_id = $1`,
    [orgId, JSON.stringify(b.pt_state_slabs), b.lwf_enabled, JSON.stringify(b.lwf_rules), JSON.stringify(b.challan_rates), b.tan || null]);
  await audit({ orgId, actor: req.user, action: 'hr.statutory_saved', entityType: 'hr_settings', entityId: orgId, next: { states: Object.keys(b.pt_state_slabs), lwf: b.lwf_enabled }, req });
  ok(res, { saved: true, note: 'New rates apply when payroll is worked out (again). Rows already sent or paid are not changed.' });
}));
payxRouter.put('/employees/:userId/statutory', manage, wrap(async (req, res) => {
  const b = parse(z.object({ work_state: z.string().trim().max(40).nullish(), esic_no: z.string().trim().regex(/^\d{10,17}$/, 'An ESIC number is 10 to 17 digits.').nullish() }), req.body);
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId));
  await exec(`UPDATE hr_employees SET work_state = $3, esic_no = $4 WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id, b.work_state || null, b.esic_no || null]);
  await act(orgId, e.user_id, req.user!.id, 'statutory_changed', `Work state ${b.work_state || 'not set'}`);
  ok(res, { saved: true });
}));
payxRouter.get('/employees-statutory', read, wrap(async (req, res) => ok(res, (await query(`SELECT e.user_id, u.full_name, e.employee_code, e.department, e.work_state, e.esic_no, e.uan, e.pan FROM hr_employees e JOIN users u ON u.id = e.user_id
   WHERE e.org_id = $1 AND e.status <> 'exited' ORDER BY u.full_name`, [orgIdOf(req)])))));

/** The month's figures for each challan, from the salary rows. Pay them on the government portals; this only adds them up. */
export async function challansOf(orgId: string, month: string) {
  const s = await settingsOf(orgId);
  const rows = await query(`SELECT p.*, u.full_name, e.uan, e.esic_no FROM hr_payroll p JOIN users u ON u.id = p.user_id LEFT JOIN hr_employees e ON e.org_id = p.org_id AND e.user_id = p.user_id WHERE p.org_id = $1 AND p.pay_month = $2`, [orgId, month]);
  const EPS_CAP = 15000_00; const r2 = (x: number) => Math.round(x);
  const pf = { members: 0, wages: 0, employee: 0, employer_eps: 0, employer_epf: 0, admin: 0, edli: 0, missing_uan: [] as string[] };
  const esi = { members: 0, wages: 0, employee: 0, employer: 0, missing_esic: [] as string[] };
  const pt = new Map<string, { state: string; people: number; amount: number }>(); const lwf = new Map<string, { state: string; people: number; employee: number; employer: number }>();
  let tds = 0; let draft = 0;
  for (const r of rows) {
    if (r.status === 'draft') draft++;
    const p = Number(r.pf_paise);
    if (p > 0) {
      const wages = s.pf_percent > 0 ? Math.round(p * 100 / s.pf_percent) : 0; const eps = r2(Math.min(wages, EPS_CAP) * 0.0833);
      pf.members++; pf.wages += wages; pf.employee += p; pf.employer_eps += eps; pf.employer_epf += Math.max(p - eps, 0);
      pf.admin += r2(wages * s.challan_rates.pf_admin_percent / 100); pf.edli += r2(Math.min(wages, EPS_CAP) * s.challan_rates.edli_percent / 100);
      if (!r.uan) pf.missing_uan.push(r.full_name);
    }
    if (Number(r.esi_paise) > 0 || Number(r.esi_employer_paise) > 0) {
      esi.members++; esi.wages += Math.max(Number(r.gross_paise) - Number(r.lop_paise), 0); esi.employee += Number(r.esi_paise); esi.employer += Number(r.esi_employer_paise);
      if (!r.esic_no) esi.missing_esic.push(r.full_name);
    }
    const st = r.work_state || 'Not set (organization slabs)';
    if (Number(r.pt_paise) > 0) { const x = pt.get(st) ?? { state: st, people: 0, amount: 0 }; x.people++; x.amount += Number(r.pt_paise); pt.set(st, x); }
    if (Number(r.lwf_paise) > 0 || Number(r.lwf_employer_paise) > 0) { const x = lwf.get(st) ?? { state: st, people: 0, employee: 0, employer: 0 }; x.people++; x.employee += Number(r.lwf_paise); x.employer += Number(r.lwf_employer_paise); lwf.set(st, x); }
    tds += Number(r.tds_paise);
  }
  const deposits = await query(`SELECT * FROM hr_tds_deposits WHERE org_id = $1 AND pay_month = $2 ORDER BY deposited_on`, [orgId, month]);
  const deposited = deposits.reduce((a: number, d: any) => a + Number(d.amount_paise), 0);
  const P = (x: number) => x / 100;
  return {
    month, salary_rows: rows.length, draft_rows: draft,
    pf: { members: pf.members, wages: P(pf.wages), employee: P(pf.employee), employer_eps: P(pf.employer_eps), employer_epf: P(pf.employer_epf), admin_charges: P(pf.admin), edli: P(pf.edli),
      total: P(pf.employee + pf.employer_eps + pf.employer_epf + pf.admin + pf.edli), missing_uan: pf.missing_uan },
    esi: { members: esi.members, wages: P(esi.wages), employee: P(esi.employee), employer: P(esi.employer), total: P(esi.employee + esi.employer), missing_esic: esi.missing_esic },
    pt: [...pt.values()].map((x) => ({ ...x, amount: P(x.amount) })), lwf: [...lwf.values()].map((x) => ({ ...x, employee: P(x.employee), employer: P(x.employer), total: P(x.employee + x.employer) })),
    tds: { deducted: P(tds), deposited: P(deposited), deposits: deposits.map((d: any) => ({ id: d.id, amount: rs(d.amount_paise), bsr_code: d.bsr_code, challan_serial: d.challan_serial, deposited_on: ymdOf(d.deposited_on) })) },
    notes: [draft ? `${draft} salary row(s) of ${month} are still drafts: the figures can change until they are sent.` : '',
      'PF employer share is split as EPS 8.33% of wages up to ₹15,000 and the rest to EPF; admin and EDLI use the rates in Statutory settings. Members over 58 or outside EPS need a manual change.',
      'These are figures for your challans. Pay them on the EPFO, ESIC, state and income-tax portals.'].filter(Boolean),
  };
}
payxRouter.get('/challans', read, wrap(async (req, res) => ok(res, await challansOf(orgIdOf(req), parse(z.object({ month: monthQ }), req.query).month))));

// ================================================================== 3. TDS deposits and Form 24Q figures
payxRouter.get('/tds-deposits', read, wrap(async (req, res) => {
  const fy = parse(z.object({ fy: fyQ }), req.query).fy; const m = fyMonths(fy);
  ok(res, (await query(`SELECT * FROM hr_tds_deposits WHERE org_id = $1 AND pay_month BETWEEN $2 AND $3 ORDER BY pay_month, deposited_on`, [orgIdOf(req), m[0], m[11]]))
    .map((d: any) => ({ id: d.id, pay_month: d.pay_month, amount: rs(d.amount_paise), bsr_code: d.bsr_code, challan_serial: d.challan_serial, deposited_on: ymdOf(d.deposited_on), note: d.note })));
}));
payxRouter.post('/tds-deposits', manage, wrap(async (req, res) => {
  const b = parse(z.object({ pay_month: monthQ, amount: z.coerce.number().positive().max(100_000_000), bsr_code: z.string().trim().regex(/^\d{7}$/, 'The BSR code is 7 digits.'),
    challan_serial: z.string().trim().regex(/^\d{1,5}$/, 'The challan serial number is up to 5 digits.'), deposited_on: date, note: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req); if (b.deposited_on > await today(orgId)) throw badRequest('The deposit date cannot be in the future.');
  const id = newId();
  try {
    await exec(`INSERT INTO hr_tds_deposits (id, org_id, pay_month, amount_paise, bsr_code, challan_serial, deposited_on, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, orgId, b.pay_month, toPaise(b.amount), b.bsr_code, b.challan_serial.padStart(5, '0'), b.deposited_on, b.note || null, req.user!.id]);
  } catch (e: any) { if (e?.errno === 1062) throw conflict('That challan is already recorded.', 'DUPLICATE'); throw e; }
  await audit({ orgId, actor: req.user, action: 'hr.tds_deposit_added', entityType: 'hr_tds_deposit', entityId: id, next: { month: b.pay_month, amount: b.amount }, req });
  ok(res, { id }, undefined, 201);
}));
payxRouter.delete('/tds-deposits/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_tds_deposits WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r.affectedRows) throw notFound('Deposit'); ok(res, { deleted: true });
}));
const QUARTERS: Record<number, number[]> = { 1: [0, 1, 2], 2: [3, 4, 5], 3: [6, 7, 8], 4: [9, 10, 11] };
export async function form24qOf(orgId: string, fy: string, quarter: number) {
  const s = await settingsOf(orgId); const all = fyMonths(fy); const months = QUARTERS[quarter]!.map((i) => all[i]!);
  const rows = await query(`SELECT p.*, u.full_name, e.pan, e.employee_code FROM hr_payroll p JOIN users u ON u.id = p.user_id LEFT JOIN hr_employees e ON e.org_id = p.org_id AND e.user_id = p.user_id
     WHERE p.org_id = $1 AND p.pay_month IN ($2,$3,$4) AND p.status IN ('submitted','paid') ORDER BY p.pay_month, u.full_name`, [orgId, ...months]);
  const annex1 = rows.map((r: any) => ({ user_id: r.user_id, employee_code: r.employee_code, name: r.full_name, pan: r.pan ?? null, month: r.pay_month, paid_on: r.paid_at ? ymdOf(r.paid_at) : null,
    amount_paid: taxablePay(r) / 100, tds: rs(r.tds_paise), status: r.status }));
  const deposits = await query(`SELECT * FROM hr_tds_deposits WHERE org_id = $1 AND pay_month IN ($2,$3,$4) ORDER BY pay_month, deposited_on`, [orgId, ...months]);
  const byMonth = months.map((m) => ({ month: m, tds_deducted: annex1.filter((x) => x.month === m).reduce((a, x) => a + x.tds, 0),
    deposited: deposits.filter((d: any) => d.pay_month === m).reduce((a: number, d: any) => a + rs(d.amount_paise), 0),
    challans: deposits.filter((d: any) => d.pay_month === m).map((d: any) => ({ bsr_code: d.bsr_code, challan_serial: d.challan_serial, deposited_on: ymdOf(d.deposited_on), amount: rs(d.amount_paise) })) }));
  const missingPan = [...new Set(annex1.filter((x) => !x.pan && x.tds > 0).map((x) => x.name))];
  let annex2: any[] | null = null;
  if (quarter === 4) {
    const yr = await query(`SELECT p.user_id, u.full_name, e.pan, e.employee_code, SUM(p.gross_paise - p.lop_paise + p.ot_paise + p.bonus_paise) AS pay, SUM(p.tds_paise) AS tds, SUM(p.pf_paise) AS pf, SUM(p.pt_paise) AS pt
       FROM hr_payroll p JOIN users u ON u.id = p.user_id LEFT JOIN hr_employees e ON e.org_id = p.org_id AND e.user_id = p.user_id
       WHERE p.org_id = $1 AND p.pay_month BETWEEN $2 AND $3 AND p.status IN ('submitted','paid') GROUP BY p.user_id, u.full_name, e.pan, e.employee_code ORDER BY u.full_name`, [orgId, all[0], all[11]]);
    annex2 = [];
    for (const y of yr) {
      const dec = await queryOne(`SELECT id, regime FROM hr_tax_declarations WHERE org_id = $1 AND user_id = $2 AND fy = $3 AND status IN ('submitted','verified')`, [orgId, y.user_id, fy]);
      const regime = dec?.regime === 'old' ? 'old' : 'new';
      const deductions = regime === 'old' && dec ? oldRegimeDeductions(await query(`SELECT section, declared_paise, allowed_paise FROM hr_tax_items WHERE declaration_id = $1`, [dec.id])) : 0;
      const std = regime === 'old' ? s.tds_old_standard_deduction_paise : s.tds_standard_deduction_paise;
      const tax = (await yearlyTaxFor(orgId, y.user_id, fy, Number(y.pay), s)).tax;
      annex2.push({ user_id: y.user_id, employee_code: y.employee_code, name: y.full_name, pan: y.pan ?? null, regime, salary: Number(y.pay) / 100, standard_deduction: std / 100,
        professional_tax: Number(y.pt) / 100, chapter_via: deductions / 100, taxable: Math.max(Number(y.pay) - std - deductions - (regime === 'old' ? Number(y.pt) : 0), 0) / 100,
        tax_worked_out: tax / 100, tds_deducted: Number(y.tds) / 100, difference: (tax - Number(y.tds)) / 100 });
    }
  }
  return { fy, quarter, months, tan: s.tan, deductor: (await companyOf(orgId, s)).name, annexure_1: annex1, by_month: byMonth, annexure_2: annex2,
    totals: { amount_paid: annex1.reduce((a, x) => a + x.amount_paid, 0), tds: annex1.reduce((a, x) => a + x.tds, 0), deposited: byMonth.reduce((a, x) => a + x.deposited, 0) },
    missing_pan: missingPan,
    notes: [!s.tan ? 'Add your TAN under Statutory settings.' : '', missingPan.length ? `PAN missing for ${missingPan.join(', ')}: TDS without a PAN is at a higher rate.` : '',
      byMonth.some((m) => Math.abs(m.tds_deducted - m.deposited) > 0.5) ? 'TDS deducted and deposited differ in some months: record the challans (or check the salary rows).' : '',
      'These are the figures for Form 24Q. Prepare and file the return with the government\'s return utility (or your tax consultant); HRMS SJ does not file it.'].filter(Boolean) };
}
const csvLine = (vals: (string | number | null)[]) => vals.map((v) => cell(v == null ? '' : String(v), ',')).join(',');
payxRouter.get('/24q', read, wrap(async (req, res) => {
  const q = parse(z.object({ fy: fyQ, quarter: z.coerce.number().int().min(1).max(4), format: z.enum(['json', 'csv']).default('json'), part: z.enum(['1', '2']).default('1') }), req.query);
  const f = await form24qOf(orgIdOf(req), q.fy, q.quarter);
  if (q.format === 'json') return ok(res, f);
  let out: string[];
  if (q.part === '2') {
    if (!f.annexure_2) throw badRequest('Annexure II is part of the last quarter (Q4) only.');
    out = [csvLine(['Employee code', 'Name', 'PAN', 'Regime', 'Salary', 'Standard deduction', 'Professional tax', 'Chapter VI-A', 'Taxable income', 'Tax worked out', 'TDS deducted', 'Difference'])];
    for (const x of f.annexure_2) out.push(csvLine([x.employee_code, x.name, x.pan, x.regime, x.salary.toFixed(2), x.standard_deduction.toFixed(2), x.professional_tax.toFixed(2), x.chapter_via.toFixed(2), x.taxable.toFixed(2), x.tax_worked_out.toFixed(2), x.tds_deducted.toFixed(2), x.difference.toFixed(2)]));
  } else {
    out = [csvLine(['Employee code', 'Name', 'PAN', 'Month', 'Paid on', 'Amount paid', 'TDS'])];
    for (const x of f.annexure_1) out.push(csvLine([x.employee_code, x.name, x.pan, x.month, x.paid_on, x.amount_paid.toFixed(2), x.tds.toFixed(2)]));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="24Q-${q.fy}-Q${q.quarter}-annexure-${q.part}.csv"`);
  res.send(out.join('\r\n'));
}));

// ================================================================== 4. Form 12BB
const bbIn = z.object({ fy: fyQ, rent_monthly: z.coerce.number().min(0).max(10_000_000).nullish(), rent_months: z.coerce.number().int().min(0).max(12).nullish(),
  landlord_name: z.string().trim().max(120).nullish(), landlord_pan: pan.nullish().or(z.literal('')), landlord_address: z.string().trim().max(300).nullish(),
  lta: z.coerce.number().min(0).max(10_000_000).nullish(), lta_note: z.string().trim().max(300).nullish(),
  lender_name: z.string().trim().max(120).nullish(), lender_pan: pan.nullish().or(z.literal('')), lender_address: z.string().trim().max(300).nullish(), place: z.string().trim().max(80).nullish() });
async function bbOf(orgId: string, userId: string, fy: string) {
  const f = await queryOne(`SELECT * FROM hr_form12bb WHERE org_id = $1 AND user_id = $2 AND fy = $3`, [orgId, userId, fy]);
  const d = await queryOne(`SELECT * FROM hr_tax_declarations WHERE org_id = $1 AND user_id = $2 AND fy = $3`, [orgId, userId, fy]);
  const items = d ? await query(`SELECT i.*, f.original_name AS proof_name FROM hr_tax_items i LEFT JOIN files f ON f.id = i.proof_file_id WHERE i.declaration_id = $1 ORDER BY i.section, i.label`, [d.id]) : [];
  const form = f ? { rent_monthly: f.rent_monthly_paise == null ? null : rs(f.rent_monthly_paise), rent_months: f.rent_months, landlord_name: f.landlord_name, landlord_pan: f.landlord_pan, landlord_address: f.landlord_address,
    lta: f.lta_paise == null ? null : rs(f.lta_paise), lta_note: f.lta_note, lender_name: f.lender_name, lender_pan: f.lender_pan, lender_address: f.lender_address, place: f.place,
    signed_name: f.signed_name, signed_at: f.signed_at } : null;
  const its = items.map((i: any) => ({ id: i.id, section: i.section, label: i.label, declared: rs(i.declared_paise), allowed: i.allowed_paise == null ? null : rs(i.allowed_paise), has_proof: !!i.proof_file_id, proof_name: i.proof_name }));
  // the checks against the proofs and the rules for the form
  const checks: { level: 'block' | 'warn' | 'info'; text: string }[] = [];
  const rentYear = form?.rent_monthly != null ? form.rent_monthly * (form.rent_months ?? 12) : 0;
  const hraDeclared = its.filter((i) => i.section === 'HRA').reduce((a, i) => a + i.declared, 0);
  const loan = its.filter((i) => i.section === '24B').reduce((a, i) => a + i.declared, 0);
  if (!d) checks.push({ level: 'block', text: 'Fill in your tax declaration (Tax page) first: Form 12BB is built from it.' });
  if (d && d.regime !== 'old') checks.push({ level: 'info', text: 'You chose the new tax regime: most of these deductions do not apply, but the form can still be filed.' });
  if (hraDeclared > 0 && !rentYear) checks.push({ level: 'block', text: 'HRA is declared, so enter the rent you pay and the months.' });
  if (rentYear > 100000 && !form?.landlord_pan) checks.push({ level: 'block', text: 'Rent is more than ₹1,00,000 a year, so the landlord\'s PAN is needed.' });
  if (rentYear > 0 && !form?.landlord_name) checks.push({ level: 'block', text: 'Enter the landlord\'s name and address.' });
  if (hraDeclared > 0 && rentYear > 0 && Math.abs(hraDeclared - rentYear) > 1) checks.push({ level: 'warn', text: `The HRA line declares ₹${hraDeclared.toLocaleString('en-IN')} but the rent here adds up to ₹${rentYear.toLocaleString('en-IN')}.` });
  if (loan > 0 && (!form?.lender_name || !form?.lender_address)) checks.push({ level: 'block', text: 'Home loan interest is declared, so enter the lender\'s name and address.' });
  for (const i of its) if (i.declared > 0 && !i.has_proof) checks.push({ level: 'warn', text: `${i.section} "${i.label}" has no proof uploaded yet.` });
  const checked = its.filter((i) => i.allowed != null).length;
  if (its.length && checked < its.length) checks.push({ level: 'info', text: `HR has checked ${checked} of ${its.length} line(s) against the proofs.` });
  return { fy, form, declaration: d ? { id: d.id, regime: d.regime, status: d.status } : null, items: its, checks, can_sign: !checks.some((c) => c.level === 'block'), rent_year: rentYear };
}
payxMe.get('/12bb', wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, req.user!.id); const fy = parse(z.object({ fy: fyQ.optional() }), req.query).fy ?? fyOfMonth((await today(orgId)).slice(0, 7));
  ok(res, await bbOf(orgId, req.user!.id, fy));
}));
payxMe.put('/12bb', wrap(async (req, res) => {
  const b = parse(bbIn, req.body); const orgId = orgIdOf(req); await selfOf(orgId, req.user!.id);
  const vals = [b.rent_monthly == null ? null : toPaise(b.rent_monthly), b.rent_months ?? null, b.landlord_name || null, b.landlord_pan || null, b.landlord_address || null, b.lta == null ? null : toPaise(b.lta), b.lta_note || null,
    b.lender_name || null, b.lender_pan || null, b.lender_address || null, b.place || null];
  // any change clears the signature: the employee signs again
  await exec(`INSERT INTO hr_form12bb (id, org_id, user_id, fy, rent_monthly_paise, rent_months, landlord_name, landlord_pan, landlord_address, lta_paise, lta_note, lender_name, lender_pan, lender_address, place)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     ON DUPLICATE KEY UPDATE rent_monthly_paise = VALUES(rent_monthly_paise), rent_months = VALUES(rent_months), landlord_name = VALUES(landlord_name), landlord_pan = VALUES(landlord_pan), landlord_address = VALUES(landlord_address),
       lta_paise = VALUES(lta_paise), lta_note = VALUES(lta_note), lender_name = VALUES(lender_name), lender_pan = VALUES(lender_pan), lender_address = VALUES(lender_address), place = VALUES(place), signed_name = NULL, signed_at = NULL, signed_ip = NULL`,
    [newId(), orgId, req.user!.id, b.fy, ...vals]);
  ok(res, await bbOf(orgId, req.user!.id, b.fy));
}));
payxMe.post('/12bb/sign', wrap(async (req, res) => {
  const b = parse(z.object({ fy: fyQ, name: z.string().trim().min(2).max(120), place: z.string().trim().min(2).max(80) }), req.body);
  const orgId = orgIdOf(req); const e = await selfOf(orgId, req.user!.id); const cur = await bbOf(orgId, req.user!.id, b.fy);
  if (!cur.form) throw badRequest('Save the form first.');
  if (!cur.can_sign) throw badRequest(`Fix these first: ${cur.checks.filter((c) => c.level === 'block').map((c) => c.text).join(' ')}`);
  if (b.name.toLowerCase() !== String(e.full_name).trim().toLowerCase()) throw badRequest(`Type your name exactly as it is in HR: ${e.full_name}.`);
  await exec(`UPDATE hr_form12bb SET signed_name = $4, signed_at = NOW(3), signed_ip = $5, place = $6 WHERE org_id = $1 AND user_id = $2 AND fy = $3`, [orgId, req.user!.id, b.fy, b.name, String(req.ip ?? '').slice(0, 45), b.place]);
  await act(orgId, req.user!.id, req.user!.id, 'form12bb_signed', b.fy);
  ok(res, { signed: true });
}));
async function bbPdf(orgId: string, userId: string, fy: string) {
  const x = await bbOf(orgId, userId, fy); if (!x.form) throw notFound('Form 12BB');
  const e = await queryOne(`SELECT e.pan, e.address, e.designation, u.full_name FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, userId]);
  const c = await companyOf(orgId); const f = x.form; const { doc, done } = pdfDoc(`Form 12BB ${fy}`);
  const sum = (sec: string) => x.items.filter((i) => i.section === sec).reduce((a, i) => a + i.declared, 0);
  const rupees = (v: number | null | undefined) => (v == null ? '—' : `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  doc.font('B').fontSize(14).fillColor('#111').text('FORM NO. 12BB', { align: 'center' }).font('R').fontSize(9).fillColor('#444').text('(See rule 26C) Statement showing particulars of claims by an employee for deduction of tax', { align: 'center' });
  doc.moveDown(0.8).fontSize(10).fillColor('#222');
  doc.text(`1. Name and address of the employee: ${e?.full_name ?? ''}${e?.address ? `, ${e.address}` : ''}`).text(`2. PAN of the employee: ${e?.pan ?? 'not given'}`).text(`3. Financial year: ${fy}`).text(`Employer: ${c.name}${c.address ? `, ${c.address}` : ''}`);
  doc.moveDown(0.6).font('B').text('Details of claims and evidence').font('R');
  const line = (n: string, what: string, amt: string, ev: string) => { doc.moveDown(0.3).font('B').text(`${n}. ${what}`).font('R').text(`Amount: ${amt}`).text(ev); };
  const rentYear = f.rent_monthly != null ? f.rent_monthly * (f.rent_months ?? 12) : null;
  line('1', 'House rent allowance', rupees(rentYear), `Rent paid to the landlord: ${f.landlord_name ?? '—'}${f.landlord_address ? `, ${f.landlord_address}` : ''}. PAN of the landlord: ${f.landlord_pan ?? (rentYear && rentYear > 100000 ? 'required' : 'not needed (rent up to ₹1,00,000 a year)')}.`);
  line('2', 'Leave travel concession or assistance', rupees(f.lta), f.lta_note ?? '');
  line('3', 'Deduction of interest on borrowing (section 24(b))', rupees(sum('24B') || null), `Lender: ${f.lender_name ?? '—'}${f.lender_address ? `, ${f.lender_address}` : ''}. PAN of the lender: ${f.lender_pan ?? '—'}.`);
  doc.moveDown(0.3).font('B').text('4. Deductions under Chapter VI-A').font('R');
  for (const i of x.items.filter((i) => !['HRA', '24B'].includes(i.section))) doc.text(`   ${i.section} — ${i.label}: ${rupees(i.declared)}${i.has_proof ? ' (proof attached in HRMS SJ)' : ' (proof not attached)'}`);
  if (!x.items.some((i) => !['HRA', '24B'].includes(i.section))) doc.text('   None declared.');
  doc.moveDown(0.8).font('B').text('Verification').font('R').text(`I, ${f.signed_name ?? e?.full_name ?? ''}, do hereby certify that the information given above is complete and correct.`);
  doc.text(`Place: ${f.place ?? ''}`).text(`Date: ${f.signed_at ? fmtDate(f.signed_at) : 'not signed yet'}`).text(`Designation: ${e?.designation ?? ''}`);
  doc.text(f.signed_at ? `Signed electronically in HRMS SJ by ${f.signed_name} on ${new Date(f.signed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} (India time).` : 'NOT SIGNED: this is a draft.');
  doc.moveDown(0.8).fontSize(8).fillColor('#777').text(`Section caps used by HRMS SJ when working out tax: ${Object.entries(SECTIONS).filter(([, v]) => v != null).map(([k, v]) => `${k} ₹${((v as number) / 100).toLocaleString('en-IN')}`).join(', ')}.`);
  doc.end(); return done;
}
payxMe.get('/12bb/pdf', wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, req.user!.id); const fy = parse(z.object({ fy: fyQ }), req.query).fy;
  sendPdf(res, `form-12bb-${fy}.pdf`, await bbPdf(orgId, req.user!.id, fy));
}));
payxRouter.get('/12bb', read, wrap(async (req, res) => {
  const fy = parse(z.object({ fy: fyQ }), req.query).fy; const orgId = orgIdOf(req);
  const people = await query(`SELECT e.user_id, u.full_name, e.employee_code, d.regime, d.status AS declaration_status, f.signed_at FROM hr_employees e JOIN users u ON u.id = e.user_id
     LEFT JOIN hr_tax_declarations d ON d.org_id = e.org_id AND d.user_id = e.user_id AND d.fy = $2 LEFT JOIN hr_form12bb f ON f.org_id = e.org_id AND f.user_id = e.user_id AND f.fy = $2
     WHERE e.org_id = $1 AND e.status <> 'exited' ORDER BY u.full_name`, [orgId, fy]);
  const out = [];
  for (const p of people) {
    const x = p.declaration_status ? await bbOf(orgId, p.user_id, fy) : null;
    out.push({ user_id: p.user_id, full_name: p.full_name, employee_code: p.employee_code, regime: p.regime ?? null, declaration_status: p.declaration_status ?? 'none', signed_at: p.signed_at ?? null,
      blocking: x ? x.checks.filter((c) => c.level === 'block').length : 0, warnings: x ? x.checks.filter((c) => c.level === 'warn').length : 0 });
  }
  ok(res, out);
}));
payxRouter.get('/12bb/:userId', read, wrap(async (req, res) => ok(res, await bbOf(orgIdOf(req), parse(uuid, req.params.userId), parse(z.object({ fy: fyQ }), req.query).fy))));
payxRouter.get('/12bb/:userId/pdf', read, wrap(async (req, res) => {
  const fy = parse(z.object({ fy: fyQ }), req.query).fy; sendPdf(res, `form-12bb-${fy}.pdf`, await bbPdf(orgIdOf(req), parse(uuid, req.params.userId), fy));
}));

// ================================================================== 5. settlement statement PDF and exit letters in one step
async function settlementOf(orgId: string, userId: string) {
  const x = await queryOne(`SELECT s.*, u.full_name, e.employee_code, e.designation, e.department, e.join_date FROM hr_settlements s JOIN users u ON u.id = s.user_id LEFT JOIN hr_employees e ON e.org_id = s.org_id AND e.user_id = s.user_id WHERE s.org_id = $1 AND s.user_id = $2`, [orgId, userId]);
  if (!x) throw notFound('Settlement');
  const P = (k: string) => Number(x[k] ?? 0);
  const add: [string, number][] = [[`Salary for ${Number(x.salary_days)} day(s) of the last month`, P('salary_paise')], [`Leave encashment (${Number(x.encash_days)} day(s))`, P('encash_paise')], ['Gratuity', P('gratuity_paise')], ['Expense claims paid back', P('claims_paise')], ['Other additions', P('other_add_paise')]];
  const ded: [string, number][] = [['Advances and loans still owed', P('advance_paise')], ['Notice period not served', P('notice_recovery_paise')], ['Other deductions', P('other_deduct_paise')]];
  return { x, add: add.filter(([, v]) => v), ded: ded.filter(([, v]) => v), net: P('net_paise') };
}
function settlementText(st: Awaited<ReturnType<typeof settlementOf>>, company: string) {
  const { x } = st;
  return [`This letter confirms the full and final settlement of ${x.full_name}${x.employee_code ? ` (${x.employee_code})` : ''}${x.designation ? `, ${x.designation}` : ''}, whose last working day with ${company} was ${fmtDate(x.exit_date)}.`, '',
    'Amounts payable:', ...(st.add.length ? st.add.map(([k, v]) => `  ${k}: ${inr(v)}`) : ['  None']), '', 'Amounts recovered:', ...(st.ded.length ? st.ded.map(([k, v]) => `  ${k}: ${inr(v)}`) : ['  None']), '',
    `Net amount ${st.net >= 0 ? 'payable to you' : 'payable by you'}: ${inr(Math.abs(st.net))}`,
    x.status === 'paid' ? `Paid on ${fmtDate(x.paid_at)}, reference ${x.payment_ref}.` : 'To be paid on the date of settlement.', '',
    'With this, there are no further dues between you and the company, other than any statutory benefits (such as provident fund) that are paid by the government bodies concerned.', '', `For ${company}`].join('\n');
}
payxRouter.get('/settlements/:userId/pdf', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const st = await settlementOf(orgId, parse(uuid, req.params.userId)); const c = await companyOf(orgId);
  const { doc, done } = pdfDoc(`Full and final settlement ${st.x.full_name}`);
  doc.fillColor('#E8352A').font('B').fontSize(16).text(c.name); if (c.address) doc.fillColor('#555').font('R').fontSize(9).text(c.address);
  doc.moveDown(0.8).fillColor('#111').font('B').fontSize(13).text('Full and final settlement statement');
  if (st.x.status === 'draft') doc.fillColor('#B00').font('B').fontSize(10).text('DRAFT: not approved yet');
  doc.moveDown(0.4).fillColor('#222').font('R').fontSize(10).text(`${st.x.full_name} · ${st.x.employee_code ?? ''} · ${st.x.designation ?? ''}${st.x.department ? `, ${st.x.department}` : ''}`)
    .text(`Joined ${fmtDate(st.x.join_date)} · Last working day ${fmtDate(st.x.exit_date)}`);
  const table = (title: string, rows: [string, number][]) => {
    doc.moveDown(0.6).font('B').fontSize(11).fillColor('#111').text(title);
    for (const [k, v] of rows.length ? rows : [['None', 0] as [string, number]]) { const y = doc.y; doc.font('R').fontSize(10).fillColor('#222').text(k, 48, y, { width: 360 }); doc.text(rows.length ? inr(v) : '', 410, y, { width: 137, align: 'right' }); doc.y = Math.max(doc.y, y + 14); }
    doc.x = 48;
  };
  table('Payable', st.add); table('Recovered', st.ded);
  doc.moveDown(0.6).font('B').fontSize(12).fillColor('#111').text(`Net ${st.net >= 0 ? 'payable to the employee' : 'payable by the employee'}: ${inr(Math.abs(st.net))}`);
  doc.moveDown(0.3).font('R').fontSize(9).fillColor('#555').text(st.x.status === 'paid' ? `Paid on ${fmtDate(st.x.paid_at)} · Reference ${st.x.payment_ref}` : `Status: ${st.x.status}`);
  if (Number(st.x.gratuity_paise)) doc.text('Gratuity is worked out with the usual formula as an estimate; it was checked before approval.');
  doc.end(); sendPdf(res, `settlement-${String(st.x.full_name).replace(/[^a-z0-9]+/gi, '-')}.pdf`, await done);
}));
/** Issue the settlement letter, the relieving letter and the experience letter together (each once). */
payxRouter.post('/settlements/:userId/exit-letters', confirm, wrap(async (req: Request, res) => {
  const orgId = orgIdOf(req); const userId = parse(uuid, req.params.userId); const st = await settlementOf(orgId, userId);
  if (!['approved', 'paid'].includes(st.x.status)) throw conflict('Approve the settlement first.', 'NOT_APPROVED');
  const c = await companyOf(orgId); await ensureTemplates(orgId);
  const issued: { kind: string; id: string }[] = []; const skipped: { kind: string; reason: string }[] = [];
  if (st.x.statement_letter_id) skipped.push({ kind: 'settlement', reason: 'Already issued.' });
  else {
    const l = await issueLetter(req, orgId, { kind: 'settlement', title: 'Full and final settlement', text: settlementText(st, c.name), template_id: null, needs_signature: false, user_id: userId, candidate_id: null });
    await exec(`UPDATE hr_settlements SET statement_letter_id = $2 WHERE id = $1`, [st.x.id, l.id]); issued.push({ kind: 'settlement', id: l.id });
  }
  const values = await letterValues(orgId, { user_id: userId });
  for (const kind of ['relieving', 'experience'] as const) {
    const col = kind === 'relieving' ? 'letter_id' : 'experience_letter_id';
    if (st.x[col]) { skipped.push({ kind, reason: 'Already issued.' }); continue; }
    const t = await queryOne(`SELECT id, name, body, needs_signature FROM hr_letter_templates WHERE org_id = $1 AND kind = $2 AND active = TRUE ORDER BY created_at LIMIT 1`, [orgId, kind]);
    if (!t) { skipped.push({ kind, reason: `There is no active ${kind} letter template.` }); continue; }
    const f = fill(t.body, values);
    if (f.missing.length) { skipped.push({ kind, reason: `The template needs: ${f.missing.join(', ')}. Issue it from Letters and type them in.` }); continue; }
    const l = await issueLetter(req, orgId, { kind, title: t.name, text: f.text, template_id: t.id, needs_signature: !!t.needs_signature, user_id: userId, candidate_id: null });
    await exec(`UPDATE hr_settlements SET ${col} = $2 WHERE id = $1`, [st.x.id, l.id]); issued.push({ kind, id: l.id });
  }
  await audit({ orgId, actor: req.user, action: 'hr.exit_letters_issued', entityType: 'hr_settlement', entityId: st.x.id, next: { issued: issued.map((i) => i.kind) }, req });
  ok(res, { issued, skipped });
}));
// helper used by the web for the settlements list (letters already issued)
payxRouter.get('/settlements-letters', read, wrap(async (req, res) => {
  const p = new Params(); const rows = await query(`SELECT user_id, letter_id, statement_letter_id, experience_letter_id FROM hr_settlements WHERE org_id = ${p.add(orgIdOf(req))}`, p.values);
  ok(res, rows);
}));
