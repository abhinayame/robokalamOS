import express, { Router, type Request } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Params, exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { toPaise } from '../fees/money.js';
import { FONT } from '../fees/receipt.js';
import { BANK_COLUMNS, act, employeeOf, hrPeople, mask, selfOf, settingsOf, tell, today, tzOf } from './common.js';
import { balances, payDays } from './logic.js';
import { ensureTemplates, issueLetter, letterValues, fill, storeGenerated } from './letters.js';
import { payslipOf, storeHrFile } from './self.js';
import { sendCsv } from './payroll.js';

/**
 * Phase 57, items 2, 4, 5, 13 and 14.
 *  5. Expense claims: staff send a bill, HR approves, the amount is paid back with the next salary (and written to the branch expenses
 *     when that salary is marked paid).
 * 13. Salary advances and loans, recovered in instalments from the salaries that follow.
 *  4. Final settlement when someone leaves: salary up to the exit date, earned leave encashed, gratuity (an estimate, shown separately),
 *     claims and advances, notice recovery. The owner/admin approves and marks it paid; the relieving letter is then issued.
 *  2. Bank payment file of the salaries waiting to be paid, in the column order set in HR settings.
 * 14. The payslip as a PDF (saved under the employee's documents, and e-mailed when switched on).
 * Mounted at /api/hr/money.
 */
export const moneyRouter = Router();
moneyRouter.use(requireOrg);
const self = requirePerm('hr:self'); const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage'); const confirm = requirePerm('hr:payroll_confirm');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const rs = (p: unknown) => Number(p ?? 0) / 100;
const ymdOf = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);

// ------------------------------------------------------------------ 5. expense claims
export const CLAIM_CATS = ['travel', 'kits', 'food', 'phone', 'stationery', 'fuel', 'toll', 'other'] as const;
const EXPENSE_CAT: Record<string, string> = { travel: 'travel', kits: 'kits', food: 'other', phone: 'utilities', stationery: 'other', other: 'other' };
const shapeClaim = (c: any) => ({ id: c.id, user_id: c.user_id, full_name: c.full_name, category: c.category, amount: rs(c.amount_paise), spent_on: ymdOf(c.spent_on), description: c.description, receipt_file_id: c.receipt_file_id,
  status: c.status, decision_note: c.decision_note, decided_at: c.decided_at, decided_by_name: c.decided_by_name ?? null, pay_month: c.pay_month ?? null, created_at: c.created_at,
  // phase 61: trip, GST details, and what the AI read from the bill photo (staff typed the amounts; this is only for comparing)
  travel_id: c.travel_id ?? null, gstin: c.gstin ?? null, vendor: c.vendor ?? null, bill_read: billReadOf(c.bill_read, c.amount_paise, c.spent_on) });
const claimSql = `SELECT c.*, u.full_name, x.full_name AS decided_by_name, p.pay_month, br.result AS bill_read FROM hr_claims c JOIN users u ON u.id = c.user_id LEFT JOIN users x ON x.id = c.decided_by LEFT JOIN hr_payroll p ON p.id = c.payroll_id LEFT JOIN hr_bill_reads br ON br.id = c.bill_read_id`;
function billReadOf(v: unknown, amountPaise: unknown, spentOn: unknown) {
  if (v == null) return null; let r: any = v; if (typeof v === 'string') { try { r = JSON.parse(v); } catch { return null; } }
  if (!r) return null;
  const amount = r.amount == null ? null : Number(r.amount); const day = ymdOf(spentOn);
  return { amount, date: r.date ?? null, gstin: r.gstin ?? null, vendor: r.vendor ?? null,
    differs: (amount != null && Math.round(amount * 100) !== Number(amountPaise)) || (r.date != null && r.date !== day) };
}

moneyRouter.get('/claims/mine', self, wrap(async (req, res) => ok(res, (await query(`${claimSql} WHERE c.org_id = $1 AND c.user_id = $2 ORDER BY c.created_at DESC LIMIT 200`, [orgIdOf(req), req.user!.id])).map(shapeClaim))));
moneyRouter.post('/claims/mine', self, limit('hr claim', 20), wrap(async (req, res) => {
  const b = parse(z.object({ category: z.enum(CLAIM_CATS), amount: z.coerce.number().positive().max(1_000_000), spent_on: date, description: z.string().trim().min(3, 'Say what it was for.').max(500),
    // phase 61 (all optional): the trip it belongs to, the bill photo that was read, and the bill's GST details
    travel_id: uuid.nullish(), bill_read_id: uuid.nullish(), vendor: z.string().trim().max(120).nullish(),
    gstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'That GST number does not look right (15 characters, like 36ABCDE1234F1Z5).').nullish().or(z.literal('')) }), req.body);
  const orgId = orgIdOf(req); await selfOf(orgId, req.user!.id); const d = await today(orgId);
  if (b.spent_on > d) throw badRequest('The date cannot be in the future.');
  if (b.travel_id) {
    const t = await queryOne(`SELECT status FROM hr_travel WHERE id = $1 AND org_id = $2 AND user_id = $3`, [b.travel_id, orgId, req.user!.id]);
    if (!t) throw notFound('Trip'); if (t.status !== 'approved') throw badRequest('Bills can be added to an approved trip that is not settled yet.');
  }
  let fileId: string | null = null;
  if (b.bill_read_id) {
    const br = await queryOne(`SELECT file_id FROM hr_bill_reads WHERE id = $1 AND org_id = $2 AND user_id = $3`, [b.bill_read_id, orgId, req.user!.id]);
    if (!br) throw notFound('Bill photo'); fileId = br.file_id;
    if (await queryOne(`SELECT 1 AS x FROM hr_claims WHERE bill_read_id = $1 AND status <> 'cancelled'`, [b.bill_read_id])) throw conflict('That bill is already on another claim.', 'DUPLICATE');
  }
  const id = newId(); await exec(`INSERT INTO hr_claims (id, org_id, user_id, category, amount_paise, spent_on, description, receipt_file_id, travel_id, bill_read_id, vendor, gstin) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, orgId, req.user!.id, b.category, toPaise(b.amount), b.spent_on, b.description, fileId, b.travel_id ?? null, b.bill_read_id ?? null, b.vendor || null, b.gstin || null]);
  await act(orgId, req.user!.id, req.user!.id, 'claim_submitted', `₹${b.amount.toLocaleString('en-IN')} ${b.category}: ${b.description}`);
  await tell(orgId, (await hrPeople(orgId)).filter((u) => u !== req.user!.id), `Expense claim from ${req.user!.fullName ?? req.user!.email}`, `₹${b.amount.toLocaleString('en-IN')}: ${b.description}`, '/hrms/claims');
  ok(res, { id }, undefined, 201);
}));
moneyRouter.post('/claims/mine/:id/receipt', self, limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  parse(z.object({ name: z.string().min(1).max(200) }), req.query); const orgId = orgIdOf(req);
  const c = await queryOne(`SELECT id, status FROM hr_claims WHERE id = $1 AND org_id = $2 AND user_id = $3`, [parse(uuid, req.params.id), orgId, req.user!.id]); if (!c) throw notFound('Claim');
  if (c.status !== 'pending') throw conflict('The bill can be changed only while the claim is waiting.', 'DECIDED');
  const f = await storeHrFile(req, req.user!.id); await exec(`UPDATE hr_claims SET receipt_file_id = $2 WHERE id = $1`, [c.id, f.id]);
  ok(res, { file_id: f.id });
}));
moneyRouter.post('/claims/mine/:id/cancel', self, wrap(async (req, res) => {
  const r: any = await exec(`UPDATE hr_claims SET status = 'cancelled' WHERE id = $1 AND org_id = $2 AND user_id = $3 AND status = 'pending'`, [parse(uuid, req.params.id), orgIdOf(req), req.user!.id]);
  if (!r.affectedRows) throw notFound('Waiting claim'); ok(res, { cancelled: true });
}));
moneyRouter.get('/claims', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ status: z.enum(['pending', 'approved', 'rejected', 'paid', 'cancelled']).optional(), user_id: uuid.optional() }), req.query);
  const p = new Params(); let w = `c.org_id = ${p.add(orgId)}`; if (q.status) w += ` AND c.status = ${p.add(q.status)}`; if (q.user_id) w += ` AND c.user_id = ${p.add(q.user_id)}`;
  const rows = (await query(`${claimSql} WHERE ${w} ORDER BY c.status = 'pending' DESC, c.created_at DESC LIMIT 300`, p.values)).map(shapeClaim);
  const t = await queryOne(`SELECT COALESCE(SUM(CASE WHEN status = 'pending' THEN amount_paise END),0) AS pending, COALESCE(SUM(CASE WHEN status = 'approved' THEN amount_paise END),0) AS approved FROM hr_claims WHERE org_id = $1`, [orgId]);
  ok(res, { rows, totals: { pending: rs(t.pending), approved_to_pay: rs(t.approved) } });
}));
moneyRouter.post('/claims/:id/decide', manage, wrap(async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).nullish() }), req.body);
  ok(res, await decideClaim(req, orgIdOf(req), parse(uuid, req.params.id), b));
}));
/** Phase 61: shared by HR's page and the approvals inbox; a multi-step rule (e.g. claims of ₹5,000 or more also go to the owner) may apply. */
export async function decideClaim(req: Request, orgId: string, id: string, b: { decision: 'approved' | 'rejected'; note?: string | null }) {
  const c = await queryOne(`SELECT c.*, u.full_name FROM hr_claims c JOIN users u ON u.id = c.user_id WHERE c.id = $1 AND c.org_id = $2`, [id, orgId]); if (!c) throw notFound('Claim');
  if (c.status !== 'pending') throw conflict('This claim was already decided.', 'DECIDED');
  if (c.user_id === req.user!.id && !req.user!.permissions.has('hr:payroll_confirm')) throw forbidden('Someone else must approve your own claim.');
  const { chainGate } = await import('./chain.js');
  const g = await chainGate(req, orgId, 'claim', c.id, c.user_id, { amount_paise: Number(c.amount_paise) }, b.decision, b.note, `Expense claim of ${c.full_name}, ₹${rs(c.amount_paise).toLocaleString('en-IN')}`);
  if (!g.final) return { saved: true, waiting_for: g.waiting_for, step_no: g.step_no, of: g.of };
  if (!g.chain && !req.user!.permissions.has('hr:manage')) throw forbidden('Only HR can decide this claim.');
  const r0: any = await exec(`UPDATE hr_claims SET status = $2, decided_by = $3, decided_at = NOW(3), decision_note = $4 WHERE id = $1 AND status = 'pending'`, [c.id, b.decision, req.user!.id, b.note || null]);
  if (!r0.affectedRows) throw conflict('This claim was already decided.', 'DECIDED');
  await act(orgId, c.user_id, req.user!.id, `claim_${b.decision}`, `₹${rs(c.amount_paise).toLocaleString('en-IN')}${b.note ? `: ${b.note}` : ''}`);
  await tell(orgId, [c.user_id], `Your expense claim was ${b.decision}`, `₹${rs(c.amount_paise).toLocaleString('en-IN')}${b.decision === 'approved' ? ', paid back with your next salary' : ''}${b.note ? `. ${b.note}` : ''}`, '/hrms/me/claims');
  await audit({ orgId, actor: req.user, action: `hr.claim_${b.decision}`, entityType: 'hr_claim', entityId: c.id, next: { amount: rs(c.amount_paise) }, req });
  return { saved: true };
}

// ------------------------------------------------------------------ 13. advances and loans
const shapeAdv = (a: any) => ({ id: a.id, user_id: a.user_id, full_name: a.full_name, amount: rs(a.amount_paise), instalment: rs(a.instalment_paise), recovered: rs(a.recovered_paise), outstanding: rs(Number(a.amount_paise) - Number(a.recovered_paise)),
  given_on: ymdOf(a.given_on), start_month: a.start_month, payment_ref: a.payment_ref, note: a.note, status: a.status, created_at: a.created_at, kind: a.kind ?? 'advance', purpose: a.purpose ?? null });
moneyRouter.get('/advances/mine', self, wrap(async (req, res) => ok(res, (await query(`SELECT a.*, u.full_name FROM hr_advances a JOIN users u ON u.id = a.user_id WHERE a.org_id = $1 AND a.user_id = $2 ORDER BY a.created_at DESC`, [orgIdOf(req), req.user!.id])).map(shapeAdv))));
moneyRouter.get('/advances', read, wrap(async (req, res) => {
  const q = parse(z.object({ user_id: uuid.optional() }), req.query); const orgId = orgIdOf(req);
  const rows = await query(`SELECT a.*, u.full_name FROM hr_advances a JOIN users u ON u.id = a.user_id WHERE a.org_id = $1 ${q.user_id ? 'AND a.user_id = $2' : ''} ORDER BY a.status, a.created_at DESC LIMIT 300`, [orgId, ...(q.user_id ? [q.user_id] : [])]);
  const recov = await query(`SELECT r.advance_id, r.amount_paise, r.created_at, p.pay_month FROM hr_advance_recoveries r JOIN hr_advances a ON a.id = r.advance_id LEFT JOIN hr_payroll p ON p.id = r.payroll_id WHERE a.org_id = $1 ORDER BY r.created_at`, [orgId]);
  ok(res, rows.map((a: any) => ({ ...shapeAdv(a), recoveries: recov.filter((r: any) => r.advance_id === a.id).map((r: any) => ({ amount: rs(r.amount_paise), month: r.pay_month, at: r.created_at })) })));
}));
moneyRouter.post('/advances', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, amount: z.coerce.number().positive().max(10_000_000), instalments: z.coerce.number().int().min(1).max(60), given_on: date, start_month: monthQ,
    payment_ref: z.string().trim().max(80).nullish(), note: z.string().trim().max(300).nullish(), kind: z.enum(['advance', 'loan']).default('advance'), purpose: z.string().trim().max(120).nullish() }), req.body);
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, b.user_id); if (e.status === 'exited') throw badRequest('This person has left.');
  if (b.start_month < b.given_on.slice(0, 7)) throw badRequest('Recovery cannot start before the advance is given.');
  const amount = toPaise(b.amount); const inst = Math.ceil(amount / b.instalments); const id = newId();
  await exec(`INSERT INTO hr_advances (id, org_id, user_id, amount_paise, instalment_paise, given_on, start_month, payment_ref, note, created_by, kind, purpose, instalments, decided_by, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$10,NOW(3))`,
    [id, orgId, b.user_id, amount, inst, b.given_on, b.start_month, b.payment_ref || null, b.note || null, req.user!.id, b.kind, b.purpose || null, b.instalments]);
  await act(orgId, b.user_id, req.user!.id, 'advance_given', `₹${b.amount.toLocaleString('en-IN')}, ${b.instalments} instalment(s) of ₹${(inst / 100).toLocaleString('en-IN')} from ${b.start_month}`);
  await tell(orgId, [b.user_id], 'Salary advance recorded', `₹${b.amount.toLocaleString('en-IN')}, recovered ₹${(inst / 100).toLocaleString('en-IN')} a month from ${b.start_month}`, '/hrms/me/claims');
  await audit({ orgId, actor: req.user, action: 'hr.advance_given', entityType: 'hr_advance', entityId: id, next: { amount: b.amount, instalments: b.instalments }, req });
  ok(res, { id, instalment: inst / 100 }, undefined, 201);
}));
/** Change the instalment (e.g. the employee asks for smaller cuts). Recovered amounts stay as they are. */
moneyRouter.patch('/advances/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ instalment: z.coerce.number().positive().max(10_000_000) }), req.body); const orgId = orgIdOf(req);
  const a = await queryOne(`SELECT * FROM hr_advances WHERE id = $1 AND org_id = $2 AND status = 'active'`, [parse(uuid, req.params.id), orgId]); if (!a) throw notFound('Active advance');
  await exec(`UPDATE hr_advances SET instalment_paise = $2 WHERE id = $1`, [a.id, toPaise(b.instalment)]);
  await act(orgId, a.user_id, req.user!.id, 'advance_changed', `Instalment now ₹${b.instalment.toLocaleString('en-IN')}`); ok(res, { saved: true });
}));
/** How much to recover in a month from each active advance. */
export async function advanceDue(orgId: string, userId: string, month: string, db?: Db) {
  const rows = await query(`SELECT id, amount_paise, instalment_paise, recovered_paise FROM hr_advances WHERE org_id = $1 AND user_id = $2 AND status = 'active' AND start_month <= $3`, [orgId, userId, month], db);
  return rows.map((a: any) => ({ id: a.id, amount: Math.min(Number(a.instalment_paise), Number(a.amount_paise) - Number(a.recovered_paise)) })).filter((x: any) => x.amount > 0);
}
export async function recoverAdvances(advs: { id: string; amount: number }[], ref: { payroll_id?: string; settlement_id?: string }, db: Db) {
  let total = 0;
  for (const x of advs) {
    const a = await queryOne(`SELECT amount_paise, recovered_paise FROM hr_advances WHERE id = $1 FOR UPDATE`, [x.id], db); if (!a) continue;
    const take = Math.min(x.amount, Number(a.amount_paise) - Number(a.recovered_paise)); if (take <= 0) continue;
    await exec(`INSERT INTO hr_advance_recoveries (id, advance_id, payroll_id, settlement_id, amount_paise, kind) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), x.id, ref.payroll_id ?? null, ref.settlement_id ?? null, take, ref.settlement_id ? 'settlement' : 'salary'], db);
    await exec(`UPDATE hr_advances SET recovered_paise = recovered_paise + $2, status = IF(recovered_paise + $2 >= amount_paise, 'closed', status) WHERE id = $1`, [x.id, take], db);
    total += take;
  }
  return total;
}

// ------------------------------------------------------------------ 14. payslip PDF
export async function payslipPdf(slip: Awaited<ReturnType<typeof payslipOf>>) {
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Payslip ${slip.month}` } });
  doc.registerFont('R', FONT.r); doc.registerFont('B', FONT.b);
  const chunks: Buffer[] = []; doc.on('data', (c) => chunks.push(c)); const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  const money = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  doc.fillColor('#E8352A').font('B').fontSize(16).text(slip.company ?? '');
  if (slip.company_address) doc.fillColor('#555').font('R').fontSize(9).text(slip.company_address);
  doc.moveDown(0.6).fillColor('#111').font('B').fontSize(13).text(`Payslip for ${new Date(`${slip.month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`);
  const e: any = slip.employee ?? {};
  doc.moveDown(0.4).font('R').fontSize(10).fillColor('#333').text(`${e.full_name ?? ''}  ·  ${e.employee_code ?? ''}  ·  ${e.designation ?? ''}${e.department ? `, ${e.department}` : ''}`);
  doc.text(`Days: ${slip.days.working} working · ${slip.days.present} worked · ${slip.days.paid_leave} paid leave · ${slip.days.loss_of_pay} unpaid`);
  const table = (title: string, rows: [string, number][], x: number, y: number) => {
    doc.font('B').fontSize(11).fillColor('#111').text(title, x, y); let yy = y + 18;
    for (const [k, v] of rows) { doc.font('R').fontSize(10).fillColor('#333').text(k, x, yy, { width: 150 }); doc.text(money(v), x + 150, yy, { width: 90, align: 'right' }); yy += 16; }
    return yy;
  };
  const top = doc.y + 14;
  const earn: [string, number][] = [['Basic', slip.earnings.basic], ['House rent allowance', slip.earnings.hra], ['Other allowances', slip.earnings.allowances]];
  if (slip.earnings.overtime) earn.push(['Overtime', slip.earnings.overtime]);
  if (slip.earnings.reimbursement) earn.push(['Expense claims paid back', slip.earnings.reimbursement]);
  if (slip.earnings.bonus) earn.push(['Bonus and incentives', slip.earnings.bonus]);
  const ded: [string, number][] = [['Loss of pay', slip.deductions.loss_of_pay], ['Provident fund', slip.deductions.pf], ['Professional tax', slip.deductions.pt], ['ESI', slip.deductions.esi], ['Labour welfare fund', (slip.deductions as any).lwf ?? 0],
    ['Income tax (TDS, estimate)', slip.deductions.tds], ['Advance recovery', slip.deductions.advance], ['Other', slip.deductions.other]].filter(([k, v]) => v || ['Loss of pay', 'Provident fund', 'Income tax (TDS, estimate)'].includes(k as string)) as [string, number][];
  const y1 = table('Earnings', earn, 48, top); const y2 = table('Deductions', ded, 310, top);
  doc.y = Math.max(y1, y2) + 10; doc.x = 48;
  doc.strokeColor('#ddd').moveTo(48, doc.y).lineTo(547, doc.y).stroke().moveDown(0.6);
  doc.font('B').fontSize(13).fillColor('#111').text(`Net pay: ${money(slip.net)}`, 48);
  doc.moveDown(0.4).font('R').fontSize(9).fillColor('#555').text(`${slip.paid_at ? `Paid on ${new Date(slip.paid_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ''}${slip.payment_ref ? ` · Reference ${slip.payment_ref}` : ''}`);
  if (slip.employer?.esi) doc.text(`Employer's ESI contribution (not deducted from you): ${money(slip.employer.esi)}`);
  doc.moveDown(1).fontSize(8).fillColor('#888').text('The income tax figure is an estimate from the slabs in HR settings. This payslip was generated by HRMS SJ.');
  doc.end(); return done;
}
moneyRouter.get('/payslips/:id/pdf', requireAnyPerm('hr:self', 'hr:read', 'hr:payroll_confirm'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const p = await queryOne(`SELECT * FROM hr_payroll WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!p) throw notFound('Payslip');
  const u = req.user!; const isHr = u.isSuperAdmin || u.permissions.has('hr:read') || u.permissions.has('hr:payroll_confirm');
  if (!isHr && (p.user_id !== u.id || p.status !== 'paid')) throw notFound('Payslip');
  const pdf = await payslipPdf(await payslipOf(orgId, p));
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="payslip-${p.pay_month}.pdf"`, 'Cache-Control': 'private, no-store' }).send(pdf);
}));

/** After a salary is marked paid: file the payslip PDF under the employee's documents, e-mail it if switched on, and alert on WhatsApp. */
export async function afterPaid(orgId: string, payrollIds: string[], actorId: string) {
  const s = await settingsOf(orgId); const org = await queryOne(`SELECT name FROM organizations WHERE id = $1`, [orgId]);
  const { isConfigured } = await import('../email/provider.js'); const { queueMessage } = await import('../email/outbox.js'); const { hrAlert } = await import('./alerts.js');
  let emailed = 0;
  for (const id of payrollIds) {
    const p = await queryOne(`SELECT p.*, u.full_name, u.email FROM hr_payroll p JOIN users u ON u.id = p.user_id WHERE p.id = $1 AND p.org_id = $2 AND p.status = 'paid'`, [id, orgId]); if (!p) continue;
    const slip = await payslipOf(orgId, p); const pdf = await payslipPdf(slip); const name = `Payslip ${p.pay_month}.pdf`;
    const fileId = await tx(async (db) => {
      const f = await storeGenerated(orgId, p.user_id, name, pdf, actorId, db);
      await exec(`UPDATE hr_payroll SET payslip_file_id = $2 WHERE id = $1`, [p.id, f], db);
      await exec(`INSERT INTO hr_documents (id, org_id, user_id, category, file_id, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, p.user_id, `Payslip ${p.pay_month}`, f, actorId], db);
      return f;
    });
    if (s.payslip_email && isConfigured() && p.email) {
      await queueMessage({ orgId, orgName: s.company_name || org?.name, to: p.email, toName: p.full_name, subject: `Your payslip for ${p.pay_month}`, category: 'transactional', dedupeKey: `payslip:${p.id}`,
        title: `Payslip for ${p.pay_month}`, paragraphs: [`Dear ${p.full_name},`, `Your salary for ${p.pay_month} has been paid. Net pay: ₹${rs(p.net_paise).toLocaleString('en-IN')}.`, 'Your payslip is attached as a PDF. It is also under HRMS SJ → My payslips.'],
        attachments: [{ file_id: fileId, name }] });
      emailed++;
    }
    void hrAlert(orgId, p.user_id, 'payslip_ready', [p.full_name, p.pay_month, `₹${rs(p.net_paise).toLocaleString('en-IN')}`]);
  }
  return { emailed };
}

// ------------------------------------------------------------------ 2. bank payment file
const BANK_LABEL: Record<string, string> = { beneficiary_name: 'Beneficiary Name', account_no: 'Account Number', ifsc: 'IFSC', amount: 'Amount', narration: 'Narration', employee_code: 'Employee Code', email: 'Email', payment_mode: 'Payment Mode' };
moneyRouter.get('/bank-file', confirm, wrap(async (req, res) => {
  const q = parse(z.object({ month: monthQ, check: z.enum(['0', '1']).optional() }), req.query); const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  const rows = await query(`SELECT p.id, p.net_paise, u.full_name, u.email, e.employee_code, e.bank_account_name, e.bank_account_no, e.bank_ifsc FROM hr_payroll p JOIN users u ON u.id = p.user_id LEFT JOIN hr_employees e ON e.org_id = p.org_id AND e.user_id = p.user_id
     WHERE p.org_id = $1 AND p.pay_month = $2 AND p.status = 'submitted' AND p.net_paise > 0 ORDER BY u.full_name`, [orgId, q.month]);
  const missing = rows.filter((r: any) => !r.bank_account_no || !r.bank_ifsc).map((r: any) => r.full_name);
  if (q.check === '1') return ok(res, { count: rows.length, total: rows.reduce((a: number, r: any) => a + Number(r.net_paise), 0) / 100, missing_bank_details: missing, columns: s.bank_file_columns.map((c) => BANK_LABEL[c] ?? c) });
  if (!rows.length) throw badRequest('No salaries are waiting to be paid for that month. HR sends them first.');
  if (missing.length) throw badRequest(`Bank details are missing for: ${missing.join(', ')}. Add them on the employee page first.`, { missing });
  const head = s.bank_file_columns.filter((c) => (BANK_COLUMNS as readonly string[]).includes(c));
  const out = rows.map((r: any) => ({ beneficiary_name: r.bank_account_name || r.full_name, account_no: r.bank_account_no, ifsc: String(r.bank_ifsc).toUpperCase(), amount: (Number(r.net_paise) / 100).toFixed(2),
    narration: `Salary ${q.month}`, employee_code: r.employee_code, email: r.email, payment_mode: 'NEFT' }));
  await audit({ orgId, actor: req.user, action: 'hr.bank_file_downloaded', entityType: 'hr_payroll', entityId: q.month, next: { rows: out.length }, req });
  // header row uses the labels; values keep the key order chosen in settings
  const labelled = out.map((r: any) => Object.fromEntries(head.map((h) => [BANK_LABEL[h] ?? h, r[h]])));
  sendCsv(res, `salary-bank-file-${q.month}.csv`, head.map((h) => BANK_LABEL[h] ?? h), labelled);
}));

// ------------------------------------------------------------------ 4. final settlement
const shapeSet = (x: any) => ({ id: x.id, user_id: x.user_id, full_name: x.full_name, exit_date: ymdOf(x.exit_date), salary_days: Number(x.salary_days), salary: rs(x.salary_paise), encash_days: Number(x.encash_days), encash: rs(x.encash_paise),
  gratuity: rs(x.gratuity_paise), claims: rs(x.claims_paise), other_add: rs(x.other_add_paise), advance: rs(x.advance_paise), notice_recovery: rs(x.notice_recovery_paise), other_deduct: rs(x.other_deduct_paise), net: rs(x.net_paise),
  note: x.note, status: x.status, approved_at: x.approved_at, paid_at: x.paid_at, payment_ref: x.payment_ref, letter_id: x.letter_id });
const netOf = (x: any) => Number(x.salary_paise) + Number(x.encash_paise) + Number(x.gratuity_paise) + Number(x.claims_paise) + Number(x.other_add_paise) - Number(x.advance_paise) - Number(x.notice_recovery_paise) - Number(x.other_deduct_paise);
/** Gratuity (Payment of Gratuity Act formula, as an estimate): 15/26 of the monthly basic for each completed year, a part-year over six months counted; only after five years; capped at ₹20 lakh. */
export function gratuityPaise(basicPaise: number, join: string | null, exit: string) {
  if (!join) return 0;
  const months = (Number(exit.slice(0, 4)) - Number(join.slice(0, 4))) * 12 + (Number(exit.slice(5, 7)) - Number(join.slice(5, 7))) - (Number(exit.slice(8, 10)) < Number(join.slice(8, 10)) ? 1 : 0);
  if (months < 60) return 0;
  const years = Math.floor(months / 12) + (months % 12 > 6 ? 1 : 0);
  return Math.min(Math.round(basicPaise * 15 / 26 * years), 2_000_000_00);
}
moneyRouter.get('/settlements', read, wrap(async (req, res) => ok(res, (await query(`SELECT s.*, u.full_name FROM hr_settlements s JOIN users u ON u.id = s.user_id WHERE s.org_id = $1 ORDER BY s.status = 'paid', s.exit_date DESC`, [orgIdOf(req)])).map(shapeSet))));
moneyRouter.get('/settlements/:userId', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const x = await queryOne(`SELECT s.*, u.full_name FROM hr_settlements s JOIN users u ON u.id = s.user_id WHERE s.org_id = $1 AND s.user_id = $2`, [orgId, parse(uuid, req.params.userId)]);
  ok(res, x ? shapeSet(x) : null);
}));
/** Work out (or work out again) the settlement from the records. Manual amounts already typed in are kept. */
moneyRouter.post('/settlements/:userId/compute', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId)); const exit = ymdOf(e.exit_date);
  if (!exit) throw badRequest('Set the exit date first (mark the person as leaving on their page).');
  const cur = await queryOne(`SELECT * FROM hr_settlements WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id]);
  if (cur && cur.status !== 'draft') throw conflict('The settlement is already approved. It cannot be worked out again.', 'NOT_DRAFT');
  const s = await settingsOf(orgId); const tz = await tzOf(orgId); const month = exit.slice(0, 7);
  const gross = Number(e.basic_paise) + Number(e.hra_paise) + Number(e.allowances_paise);
  const paidRow = await queryOne(`SELECT status FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND pay_month = $3`, [orgId, e.user_id, month]);
  let salaryDays = 0; let salary = 0;
  if (!paidRow || paidRow.status === 'draft') {
    const days = await payDays(orgId, { ...e, status: 'active' }, month, tz, exit);
    salaryDays = days.present_days + days.paid_leave_days; salary = days.working_days ? Math.round(gross / days.working_days * salaryDays) : 0;
  }
  const el = (await balances(orgId, e.user_id, Number(exit.slice(0, 4)), s)).find((b) => b.leave_type === 'earned');
  const encashDays = el ? Math.max(el.left, 0) : 0; const encash = Math.round(Number(e.basic_paise) / s.encash_divisor * encashDays);
  const gratuity = gratuityPaise(Number(e.basic_paise), ymdOf(e.join_date), exit);
  const claims = Number((await queryOne(`SELECT COALESCE(SUM(amount_paise),0) AS t FROM hr_claims WHERE org_id = $1 AND user_id = $2 AND status = 'approved' AND payroll_id IS NULL`, [orgId, e.user_id])).t);
  const advance = Number((await queryOne(`SELECT COALESCE(SUM(amount_paise - recovered_paise),0) AS t FROM hr_advances WHERE org_id = $1 AND user_id = $2 AND status = 'active'`, [orgId, e.user_id])).t);
  const { assetsHeld, noticeShortfall } = await import('./lifecycle.js');
  const short = noticeShortfall(e, exit); const keptNotice = Number(cur?.notice_recovery_paise ?? 0);
  const row: any = { salary_days: salaryDays, salary_paise: salary, encash_days: encashDays, encash_paise: encash, gratuity_paise: gratuity, claims_paise: claims, advance_paise: advance,
    other_add_paise: Number(cur?.other_add_paise ?? 0), notice_recovery_paise: keptNotice || short.paise, other_deduct_paise: Number(cur?.other_deduct_paise ?? 0) };
  const held = await assetsHeld(orgId, e.user_id);
  row.net_paise = netOf(row);
  if (cur) await exec(`UPDATE hr_settlements SET exit_date = $2, salary_days = $3, salary_paise = $4, encash_days = $5, encash_paise = $6, gratuity_paise = $7, claims_paise = $8, advance_paise = $9, net_paise = $10, notice_recovery_paise = $11 WHERE id = $1`,
    [cur.id, exit, salaryDays, salary, encashDays, encash, gratuity, claims, advance, row.net_paise, row.notice_recovery_paise]);
  else await exec(`INSERT INTO hr_settlements (id, org_id, user_id, exit_date, salary_days, salary_paise, encash_days, encash_paise, gratuity_paise, claims_paise, advance_paise, net_paise, created_by, notice_recovery_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [newId(), orgId, e.user_id, exit, salaryDays, salary, encashDays, encash, gratuity, claims, advance, row.net_paise, req.user!.id, row.notice_recovery_paise]);
  await act(orgId, e.user_id, req.user!.id, 'settlement_prepared', `Net ₹${rs(row.net_paise).toLocaleString('en-IN')}`);
  ok(res, { saved: true, note: [paidRow && paidRow.status !== 'draft' ? `The ${month} salary is already sent or paid, so it is not counted again.` : '', gratuity ? 'Gratuity is an estimate under the usual formula; check it with your accountant.' : '',
    !keptNotice && short.paise ? `Notice recovery of ₹${rs(short.paise).toLocaleString('en-IN')} is suggested for ${short.days} day(s) of notice not served; change or clear it if it does not apply.` : '',
    held.length ? `${held.length} company asset(s) are still with them (${held.map((a: any) => a.tag).join(', ')}): take them back before approving.` : ''].filter(Boolean).join(' ') || null });
}));
moneyRouter.put('/settlements/:userId', manage, wrap(async (req, res) => {
  const b = parse(z.object({ other_add: z.coerce.number().min(0).max(100_000_000).optional(), notice_recovery: z.coerce.number().min(0).max(100_000_000).optional(), other_deduct: z.coerce.number().min(0).max(100_000_000).optional(),
    gratuity: z.coerce.number().min(0).max(100_000_000).optional(), note: z.string().trim().max(500).nullish() }), req.body);
  const orgId = orgIdOf(req); const x = await queryOne(`SELECT * FROM hr_settlements WHERE org_id = $1 AND user_id = $2`, [orgId, parse(uuid, req.params.userId)]); if (!x) throw notFound('Settlement');
  if (x.status !== 'draft') throw conflict('Only a draft settlement can be changed.', 'NOT_DRAFT');
  const row = { ...x, other_add_paise: b.other_add == null ? x.other_add_paise : toPaise(b.other_add), notice_recovery_paise: b.notice_recovery == null ? x.notice_recovery_paise : toPaise(b.notice_recovery),
    other_deduct_paise: b.other_deduct == null ? x.other_deduct_paise : toPaise(b.other_deduct), gratuity_paise: b.gratuity == null ? x.gratuity_paise : toPaise(b.gratuity) };
  const net = netOf(row);
  await exec(`UPDATE hr_settlements SET other_add_paise = $2, notice_recovery_paise = $3, other_deduct_paise = $4, gratuity_paise = $5, net_paise = $6, note = $7 WHERE id = $1`,
    [x.id, row.other_add_paise, row.notice_recovery_paise, row.other_deduct_paise, row.gratuity_paise, net, b.note === undefined ? x.note : (b.note || null)]);
  await audit({ orgId, actor: req.user, action: 'hr.settlement_changed', entityType: 'hr_settlement', entityId: x.id, previous: { net: rs(x.net_paise) }, next: { net: net / 100, ...b }, req });
  ok(res, { saved: true, net: net / 100 });
}));
moneyRouter.post('/settlements/:userId/approve', confirm, wrap(async (req, res) => {
  const { assetsHeld } = await import('./lifecycle.js'); const held = await assetsHeld(orgIdOf(req), parse(uuid, req.params.userId));
  if (held.length) throw conflict(`Company assets are still with them: ${held.map((a: any) => `${a.tag} ${a.name}`).join(', ')}. Mark them returned (or lost) first.`, 'ASSETS_HELD');
  const orgId = orgIdOf(req); const r: any = await exec(`UPDATE hr_settlements SET status = 'approved', approved_by = $3, approved_at = NOW(3) WHERE org_id = $1 AND user_id = $2 AND status = 'draft'`, [orgId, parse(uuid, req.params.userId), req.user!.id]);
  if (!r.affectedRows) throw conflict('Only a draft settlement can be approved.', 'NOT_DRAFT');
  await act(orgId, String(req.params.userId), req.user!.id, 'settlement_approved', null); ok(res, { saved: true });
}));
/** Mark the settlement paid: advances are closed, claims marked paid, and the relieving letter is issued from its template. */
moneyRouter.post('/settlements/:userId/mark-paid', confirm, wrap(async (req, res) => {
  const b = parse(z.object({ payment_ref: z.string().trim().min(2, 'Enter the bank / UPI reference (or "nothing to pay").').max(80) }), req.body);
  const orgId = orgIdOf(req); const userId = parse(uuid, req.params.userId); let x: any;
  await tx(async (db) => {
    x = await queryOne(`SELECT * FROM hr_settlements WHERE org_id = $1 AND user_id = $2 FOR UPDATE`, [orgId, userId], db);
    if (!x || x.status !== 'approved') throw conflict('Approve the settlement first.', 'NOT_APPROVED');
    const advs = (await query(`SELECT id, amount_paise - recovered_paise AS left_p FROM hr_advances WHERE org_id = $1 AND user_id = $2 AND status = 'active'`, [orgId, userId], db)).map((a: any) => ({ id: a.id, amount: Number(a.left_p) }));
    await recoverAdvances(advs, { settlement_id: x.id }, db);
    const claims = await query(`SELECT id, category, amount_paise, spent_on, description FROM hr_claims WHERE org_id = $1 AND user_id = $2 AND status = 'approved' AND payroll_id IS NULL`, [orgId, userId], db);
    for (const c of claims) await payClaim(orgId, c, null, req.user!.id, db);
    await exec(`UPDATE hr_settlements SET status = 'paid', paid_at = NOW(3), payment_ref = $2 WHERE id = $1`, [x.id, b.payment_ref], db);
    await act(orgId, userId, req.user!.id, 'settlement_paid', `₹${rs(x.net_paise).toLocaleString('en-IN')} (ref ${b.payment_ref})`, db);
  });
  // the relieving letter, if a relieving template can be filled from the records
  let letter: string | null = null;
  try {
    await ensureTemplates(orgId);
    const t = await queryOne(`SELECT id, name, body, needs_signature FROM hr_letter_templates WHERE org_id = $1 AND kind = 'relieving' AND active = TRUE ORDER BY created_at LIMIT 1`, [orgId]);
    if (t) {
      const f = fill(t.body, await letterValues(orgId, { user_id: userId }));
      if (!f.missing.length) { const out = await issueLetter(req, orgId, { kind: 'relieving', title: t.name, text: f.text, template_id: t.id, needs_signature: !!t.needs_signature, user_id: userId, candidate_id: null }); letter = out.id; await exec(`UPDATE hr_settlements SET letter_id = $2 WHERE id = $1`, [x.id, letter]); }
    }
  } catch { letter = null; }
  await tell(orgId, [userId], 'Your full and final settlement is paid', `₹${rs(x.net_paise).toLocaleString('en-IN')}`, '/hrms/me/documents');
  await audit({ orgId, actor: req.user, action: 'hr.settlement_paid', entityType: 'hr_settlement', entityId: x.id, next: { net: rs(x.net_paise), ref: b.payment_ref }, req });
  ok(res, { saved: true, relieving_letter_id: letter, note: letter ? null : 'No relieving letter was issued automatically: issue one from Letters.' });
}));
/** A claim is paid back: mark it, and record it in the organization's expenses (so branch profit includes it). */
export async function payClaim(orgId: string, c: any, payrollId: string | null, actorId: string, db: Db) {
  const exp = newId(); const who = await queryOne(`SELECT full_name FROM users WHERE id = (SELECT user_id FROM hr_claims WHERE id = $1)`, [c.id], db);
  await exec(`INSERT INTO org_expenses (id, org_id, branch_id, category, amount_paise, spent_on, paid_from, vendor, note, created_by) VALUES ($1,$2,NULL,$3,$4,$5,'bank',$6,$7,$8)`,
    [exp, orgId, EXPENSE_CAT[c.category] ?? 'other', c.amount_paise, ymdOf(c.spent_on), (who?.full_name ?? 'Staff').slice(0, 120), `Expense claim: ${c.description}`.slice(0, 500), actorId], db);
  await exec(`UPDATE hr_claims SET status = 'paid', payroll_id = COALESCE(payroll_id, $2), expense_id = $3 WHERE id = $1`, [c.id, payrollId, exp], db);
}

// ------------------------------------------------------------------ employee bank details (HR only; the employee sees them masked)
moneyRouter.get('/bank/:userId', read, wrap(async (req, res) => {
  const e = await employeeOf(orgIdOf(req), parse(uuid, req.params.userId));
  ok(res, { bank_account_name: e.bank_account_name, bank_account_no: e.bank_account_no, bank_ifsc: e.bank_ifsc, device_user_id: e.device_user_id });
}));
moneyRouter.put('/bank/:userId', manage, wrap(async (req, res) => {
  const b = parse(z.object({ bank_account_name: z.string().trim().max(120).nullish(), bank_account_no: z.string().trim().regex(/^\d{6,20}$/, 'Account number: 6 to 20 digits.').nullish().or(z.literal('')),
    bank_ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC looks like ABCD0123456.').nullish().or(z.literal('')), device_user_id: z.string().trim().max(40).nullish() }), req.body);
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId));
  try {
    // only the fields sent are changed (sending just the machine number keeps the bank details)
    const keep = (k: keyof typeof b) => (b[k] === undefined ? (e as any)[k] ?? null : (b[k] || null));
    for (const k of ['bank_account_name', 'bank_account_no', 'bank_ifsc', 'device_user_id'] as const) (b as any)[k] = keep(k);
    await exec(`UPDATE hr_employees SET bank_account_name = $3, bank_account_no = $4, bank_ifsc = $5, device_user_id = $6 WHERE org_id = $1 AND user_id = $2`,
      [orgId, e.user_id, b.bank_account_name, b.bank_account_no, b.bank_ifsc, b.device_user_id]);
  } catch (err: any) { if (err?.errno === 1062) throw conflict('Another employee already has that attendance machine number.', 'DUPLICATE'); throw err; }
  if ((b.bank_account_no || null) !== (e.bank_account_no ?? null) || (b.bank_ifsc || null) !== (e.bank_ifsc ?? null)) {
    await act(orgId, e.user_id, req.user!.id, 'bank_details_changed', `Account ${mask(b.bank_account_no) ?? 'removed'}`);
    await tell(orgId, [e.user_id], 'Your salary bank account was changed by HR', `Now ${mask(b.bank_account_no) ?? 'not set'}. Tell HR straight away if you did not ask for this.`, '/hrms/me');
    await audit({ orgId, actor: req.user, action: 'hr.bank_details_changed', entityType: 'hr_employee', entityId: e.user_id, previous: { account: mask(e.bank_account_no), ifsc: e.bank_ifsc }, next: { account: mask(b.bank_account_no), ifsc: b.bank_ifsc || null }, req });
  }
  ok(res, { saved: true });
}));
