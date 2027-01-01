import { Router, type Request } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Params, exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { learnerScope } from '../../lib/scope.js';
import { notifyUsers } from '../../lib/notify.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { addDaysYmd, orgTz, partsIn } from './settings.js';

/**
 * Phase 63, money:
 * 17. A UPI QR code for what a learner owes (Razorpay QR Codes, single use, exact amount). The payment is recorded only when Razorpay's
 *     signed webhook (qr_code.credited) says so, and it is put on exactly those installments.
 * 18. Discount requests: a discount above the school's limit is asked for, an approver (not the person asking) approves or rejects it, and
 *     on approval it is applied through the normal discount path (recorded in the fee's history with the reason).
 * 19. Cash-flow forecast: fees due in the next months (at the collection rate actually seen), against salaries and expenses of recent months.
 * 20. E-invoicing: the government e-invoice JSON (IRP schema 1.1) for B2B invoices, to upload on the IRP; the IRN, acknowledgement and signed
 *     QR the portal returns are saved on the invoice. (Direct API filing needs a GSP account; this works with the free IRP upload.)
 */
export const p63MoneyRouter = Router();
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const toP = (x: unknown) => Math.round(Number(x) * 100);

async function visibleLearner(req: Request, id: string) {
  const p = new Params(); const sc = learnerScope(req.user!, p, 'l');
  const l = await queryOne(`SELECT l.id, l.full_name, l.mobile, l.email FROM learners l WHERE l.id = ${p.add(id)} AND l.org_id = ${p.add(orgIdOf(req))} AND l.deleted_at IS NULL ${sc ? `AND ${sc}` : ''}`, p.values);
  if (!l) throw notFound('Learner'); return l;
}

// =============================================================================== 17. UPI QR
type QrMaker = (a: { amountPaise: number; name: string; description: string; closeBy: Date; notes: Record<string, string> }) => Promise<{ ok: true; id: string; imageUrl: string } | { ok: false; message: string }>;
const razorpayQr: QrMaker = async (a) => {
  if (!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET)) return { ok: false, message: 'Razorpay is not set up on this server.' };
  try {
    const r = await fetch(`${env.RAZORPAY_BASE_URL}/v1/payments/qr_codes`, { method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'upi_qr', name: a.name.slice(0, 80), usage: 'single_use', fixed_amount: true, payment_amount: a.amountPaise, description: a.description.slice(0, 100), close_by: Math.floor(a.closeBy.getTime() / 1000), notes: a.notes }) });
    const jb: any = await r.json().catch(() => null);
    return r.ok && jb?.id && jb?.image_url ? { ok: true, id: String(jb.id), imageUrl: String(jb.image_url) } : { ok: false, message: String(jb?.error?.description ?? `HTTP ${r.status}`).slice(0, 300) };
  } catch (e: any) { return { ok: false, message: String(e?.message ?? 'Network error').slice(0, 200) }; }
};
let qrMaker: QrMaker = razorpayQr;
export function setQrMaker(f: QrMaker | null) { qrMaker = f ?? razorpayQr; }
export const qrConfigured = () => !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET) || qrMaker !== razorpayQr;

const canPay = requireAnyPerm('fee:manage', 'payment:record', 'portal:parent');
p63MoneyRouter.get('/qr', requireAnyPerm('fee:read', 'portal:parent'), wrap(async (req, res) => {
  const l = await visibleLearner(req, parse(uuid, req.query.learner_id));
  ok(res, { configured: qrConfigured(), rows: await query(`SELECT id, amount_paise / 100 AS amount, image_url, status, close_by, created_at, paid_at, payment_id FROM fee_qr_codes WHERE org_id = $1 AND learner_id = $2 ORDER BY created_at DESC LIMIT 30`, [orgIdOf(req), l.id]) });
}));
p63MoneyRouter.post('/qr', canPay, limit('upi qr', 30), wrap(async (req, res) => {
  const b = parse(z.object({ learner_id: uuid, installment_ids: z.array(uuid).max(50).optional() }), req.body);
  const orgId = orgIdOf(req); const l = await visibleLearner(req, b.learner_id);
  if (!qrConfigured()) throw badRequest('UPI QR codes need Razorpay set up on the server.');
  const p = new Params(); const only = b.installment_ids?.length ? `AND i.id IN ${p.in(b.installment_ids)}` : 'AND i.due_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)';
  const open = await query(`SELECT i.id, i.amount, i.paid_amount, i.label FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active'
      WHERE i.learner_id = ${p.add(l.id)} AND i.org_id = ${p.add(orgId)} AND i.status IN ('pending','partial') ${only} ORDER BY i.due_date`, p.values);
  if (b.installment_ids?.length && open.length !== new Set(b.installment_ids).size) throw badRequest('One of the chosen installments is already paid or not this learner\'s.');
  const amount = open.reduce((s, i) => s + toP(i.amount) - toP(i.paid_amount), 0);
  if (amount <= 0) throw badRequest('Nothing is due right now.');
  const ids = open.map((i) => i.id).sort();
  // the same dues already have a live QR: show that one instead of a second
  const live = await queryOne(`SELECT id, image_url, amount_paise, close_by FROM fee_qr_codes WHERE org_id = $1 AND learner_id = $2 AND status = 'active' AND close_by > NOW(3) AND amount_paise = $3 AND JSON_LENGTH(installment_ids) = $4 ORDER BY created_at DESC LIMIT 1`, [orgId, l.id, amount, ids.length]);
  if (live) return void ok(res, { id: live.id, image_url: live.image_url, amount: amount / 100, close_by: live.close_by, reused: true });
  const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name FROM organizations WHERE id = $1`, [orgId]);
  const closeBy = new Date(Date.now() + 3 * 86_400_000); const id = newId();
  const r = await qrMaker({ amountPaise: amount, name: String(org?.name ?? 'School'), description: `Fees for ${l.full_name}`.slice(0, 100), closeBy, notes: { org_id: orgId, learner_id: l.id, qr_id: id } });
  if (!r.ok) throw badRequest(`Razorpay could not make the QR code: ${r.message}`);
  await exec(`INSERT INTO fee_qr_codes (id, org_id, learner_id, installment_ids, amount_paise, provider_qr_id, image_url, close_by, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, orgId, l.id, JSON.stringify(ids), amount, r.id, r.imageUrl, closeBy, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'fee.upi_qr_created', entityType: 'learner', entityId: l.id, next: { amount: amount / 100, installments: ids.length }, req });
  ok(res, { id, image_url: r.imageUrl, amount: amount / 100, close_by: closeBy.toISOString(), reused: false }, undefined, 201);
}));
/** Razorpay's signed "qr_code.credited" event (called from the fees webhook inside its transaction). */
export async function applyQrPayment(db: Db, qr: any, pay: any): Promise<string> {
  if (!qr?.id || !pay?.id) return 'ignored';
  const q = await queryOne(`SELECT * FROM fee_qr_codes WHERE provider_qr_id = $1 FOR UPDATE`, [String(qr.id)], db);
  if (!q) return 'unmatched';
  if (q.status === 'paid') return 'duplicate';
  const { applyPayment } = await import('../fees/service.js');
  const ids: string[] = typeof q.installment_ids === 'string' ? JSON.parse(q.installment_ids) : q.installment_ids;
  const sp = new Params();
  const still = ids.length ? (await query(`SELECT i.id FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active' WHERE i.learner_id = ${sp.add(q.learner_id)} AND i.status IN ('pending','partial') AND i.id IN ${sp.in(ids)}`, sp.values, db)).map((r) => r.id) : [];
  const p = await applyPayment(db, q.org_id, { learnerId: q.learner_id, amountPaise: Number(pay.amount) || Number(qr.payments_amount_received) || q.amount_paise, method: 'upi', provider: 'razorpay', providerPaymentId: String(pay.id),
    paidAt: pay.created_at ? new Date(Number(pay.created_at) * 1000) : new Date(), reference: pay.acquirer_data?.rrn ? `UPI ${pay.acquirer_data.rrn}` : `Razorpay QR ${qr.id}`, installmentIds: still.length ? still : undefined, allowCredit: true, recordedBy: null });
  await exec(`UPDATE fee_qr_codes SET status = 'paid', paid_at = NOW(3), payment_id = $2 WHERE id = $1`, [q.id, p.payment?.id ?? null], db);
  return 'applied';
}

// =============================================================================== 18. discount requests
p63MoneyRouter.post('/discount-requests', requirePerm('fee:discount'), wrap(async (req, res) => {
  const b = parse(z.object({ fee_id: uuid, type: z.enum(['percent', 'amount']), value: z.number().positive(), reason: z.string().trim().min(5, 'Say why.').max(300) }), req.body);
  const orgId = orgIdOf(req);
  const f = await queryOne(`SELECT f.id, f.learner_id, f.title, f.gross_amount, f.status, l.full_name FROM learner_fees f JOIN learners l ON l.id = f.learner_id WHERE f.id = $1 AND f.org_id = $2`, [b.fee_id, orgId]);
  if (!f) throw notFound('Fee'); if (f.status !== 'active') throw conflict('This fee is cancelled.', 'CANCELLED');
  await visibleLearner(req, f.learner_id);
  const gross = toP(f.gross_amount); const disc = b.type === 'percent' ? Math.round(gross * Math.min(b.value, 100) / 100) : Math.round(b.value * 100);
  if (disc > gross) throw badRequest(`The discount can be at most ${rupees(gross)}, the full fee.`);
  const pct = gross ? Math.round((disc / gross) * 10000) / 100 : 0;
  const org = await queryOne(`SELECT discount_limit_percent FROM organizations WHERE id = $1`, [orgId]);
  const lim = org?.discount_limit_percent == null ? null : Number(org.discount_limit_percent);
  if (lim === null || pct <= lim || req.user!.permissions.has('fee:discount_unlimited')) throw badRequest('This discount is within what you can give: apply it on the fee directly.', [{ field: 'value', message: 'No approval needed.' }]);
  if (await queryOne(`SELECT 1 AS x FROM fee_discount_requests WHERE learner_fee_id = $1 AND status = 'pending'`, [f.id])) throw conflict('There is already a pending request for this fee.', 'PENDING');
  const id = newId();
  await exec(`INSERT INTO fee_discount_requests (id, org_id, learner_fee_id, learner_id, type, value, percent, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, orgId, f.id, f.learner_id, b.type, b.value, pct, b.reason, req.user!.id]);
  const approvers = await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND p.code = 'fee:discount_approve' AND u.id <> $2`, [orgId, req.user!.id]);
  await notifyUsers(undefined as any, { orgId, userIds: approvers.map((a) => a.id), kind: 'fee', title: `Discount to approve: ${pct}% for ${f.full_name}`, body: `${f.title}. ${b.reason}`, link: '/fees?tab=discount-requests', learnerId: f.learner_id });
  await audit({ orgId, actor: req.user, action: 'fee.discount_requested', entityType: 'learner_fee', entityId: f.id, next: { type: b.type, value: b.value, percent: pct, reason: b.reason }, req });
  ok(res, { id, percent: pct, limit: lim }, undefined, 201);
}));
p63MoneyRouter.get('/discount-requests', requireAnyPerm('fee:discount', 'fee:discount_approve'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const status = parse(z.enum(['pending', 'approved', 'rejected', 'cancelled', 'all']).default('pending'), req.query.status ?? 'pending');
  const approver = req.user!.isSuperAdmin || req.user!.permissions.has('fee:discount_approve');
  const p: unknown[] = [orgId]; let w = 'r.org_id = $1';
  if (status !== 'all') { p.push(status); w += ` AND r.status = $${p.length}`; }
  if (!approver) { p.push(req.user!.id); w += ` AND r.requested_by = $${p.length}`; }
  ok(res, { can_approve: approver, rows: await query(`SELECT r.id, r.learner_fee_id, r.learner_id, l.full_name AS learner_name, f.title AS fee_title, f.gross_amount, r.type, r.value, r.percent, r.reason, r.status, r.created_at, r.decided_at, r.decision_note,
      r.requested_by, u.full_name AS requested_by_name, d.full_name AS decided_by_name FROM fee_discount_requests r JOIN learners l ON l.id = r.learner_id JOIN learner_fees f ON f.id = r.learner_fee_id
      JOIN users u ON u.id = r.requested_by LEFT JOIN users d ON d.id = r.decided_by WHERE ${w} ORDER BY r.created_at DESC LIMIT 200`, p) });
}));
p63MoneyRouter.post('/discount-requests/:id/decide', requirePerm('fee:discount_approve'), wrap(async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const out = await tx(async (db) => {
    const r = await queryOne(`SELECT * FROM fee_discount_requests WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db);
    if (!r) throw notFound('Discount request'); if (r.status !== 'pending') throw conflict('This request has already been decided.', 'DECIDED');
    if (r.requested_by === req.user!.id && !req.user!.isSuperAdmin) throw forbidden('Someone else has to approve your own request.');
    let applied: any = null;
    if (b.decision === 'approved') {
      const { setFeeDiscount } = await import('../fees/adjust.js');
      // the approval is the permission: the limit check is satisfied by this approver's decision
      const actor = { ...req.user!, permissions: new Set([...req.user!.permissions, 'fee:discount', 'fee:discount_unlimited']) };
      applied = await setFeeDiscount(db, { orgId, user: actor, req }, { feeId: r.learner_fee_id, type: r.type, value: Number(r.value), reason: `${r.reason} (approved by ${req.user!.fullName})`.slice(0, 300) });
    }
    await exec(`UPDATE fee_discount_requests SET status = $2, decided_by = $3, decided_at = NOW(3), decision_note = $4 WHERE id = $1`, [r.id, b.decision, req.user!.id, b.note ?? null], db);
    await notifyUsers(db, { orgId, userIds: [r.requested_by], kind: 'fee', title: `Discount ${b.decision}: ${Number(r.percent)}%`, body: b.note ?? null, link: '/fees?tab=discount-requests', learnerId: r.learner_id });
    await audit({ orgId, actor: req.user, action: `fee.discount_${b.decision}`, entityType: 'learner_fee', entityId: r.learner_fee_id, next: { request: r.id, note: b.note ?? null, applied }, req }, db);
    return applied;
  });
  ok(res, { decided: b.decision, applied: out });
}));
p63MoneyRouter.post('/discount-requests/:id/cancel', requirePerm('fee:discount'), wrap(async (req, res) => {
  const r: any = await exec(`UPDATE fee_discount_requests SET status = 'cancelled' WHERE id = $1 AND org_id = $2 AND requested_by = $3 AND status = 'pending'`, [parse(uuid, req.params.id), orgIdOf(req), req.user!.id]);
  if (!r.affectedRows) throw conflict('Only your own pending request can be cancelled.', 'NOT_PENDING'); ok(res, { cancelled: true });
}));

// =============================================================================== 19. cash-flow forecast
export async function forecast(orgId: string, months = 3) {
  const tz = await orgTz(orgId); const today = partsIn(new Date(), tz).ymd; const thisMonth = today.slice(0, 7);
  const monthAdd = (m: string, n: number) => { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  // what share of fees due in each of the last 3 months was actually paid
  const hist = await queryOne(`SELECT COALESCE(SUM(i.amount), 0) AS due, COALESCE(SUM(i.paid_amount), 0) AS paid FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active'
      WHERE i.org_id = $1 AND i.status <> 'cancelled' AND i.due_date >= $2 AND i.due_date < $3`, [orgId, `${monthAdd(thisMonth, -3)}-01`, `${thisMonth}-01`]);
  const rate = Number(hist?.due) > 0 ? Math.min(1, Number(hist!.paid) / Number(hist!.due)) : null;
  const overdue = await queryOne(`SELECT COALESCE(SUM(i.amount - i.paid_amount), 0) AS v FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active' WHERE i.org_id = $1 AND i.status IN ('pending','partial') AND i.due_date < $2`, [orgId, today]);
  const exp = await queryOne(`SELECT COALESCE(SUM(amount_paise), 0) AS v FROM org_expenses WHERE org_id = $1 AND deleted_at IS NULL AND spent_on >= $2 AND spent_on < $3`, [orgId, `${monthAdd(thisMonth, -3)}-01`, `${thisMonth}-01`]);
  const pay = await query(`SELECT pay_month, SUM(net_paise + pf_paise + tds_paise + COALESCE(esi_employer_paise, 0) + COALESCE(lwf_employer_paise, 0)) AS v FROM hr_payroll WHERE org_id = $1 AND pay_month >= $2 AND pay_month < $3 GROUP BY pay_month`, [orgId, monthAdd(thisMonth, -3), thisMonth]);
  const salaryAvg = pay.length ? Math.round(pay.reduce((s, r) => s + Number(r.v), 0) / pay.length) : 0;
  const expenseAvg = Math.round(Number(exp?.v ?? 0) / 3);
  const out = [];
  for (let k = 0; k < months; k++) {
    const m = monthAdd(thisMonth, k); const from = k === 0 ? today : `${m}-01`; const to = `${monthAdd(m, 1)}-01`;
    const due = await queryOne(`SELECT COALESCE(SUM(i.amount - i.paid_amount), 0) AS v, COUNT(*) AS n FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active' WHERE i.org_id = $1 AND i.status IN ('pending','partial') AND i.due_date >= $2 AND i.due_date < $3`, [orgId, from, to]);
    const dueP = toP(due?.v ?? 0); const expected = rate == null ? dueP : Math.round(dueP * rate);
    out.push({ month: m, fees_due: dueP / 100, installments: Number(due?.n ?? 0), expected_in: expected / 100, salaries: salaryAvg / 100, expenses: expenseAvg / 100, net: (expected - salaryAvg - expenseAvg) / 100 });
  }
  return { months: out, collection_rate: rate == null ? null : Math.round(rate * 1000) / 10, overdue: Number(overdue?.v ?? 0), based_on: { salary_months: pay.length, expense_months: 3 },
    note: 'Fees due come from the instalment plans. "Expected in" applies the share of fees actually collected over the last 3 months. Salaries and expenses are averages of recent months, not commitments.' };
}
p63MoneyRouter.get('/cash-forecast', requireAnyPerm('fee:read', 'report:read'), wrap(async (req, res) => ok(res, await forecast(orgIdOf(req), parse(z.coerce.number().int().min(1).max(12).default(3), req.query.months ?? 3)))));

// =============================================================================== 20. e-invoicing (IRP JSON, IRN saved back)
const gstinRe = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const ddmmyyyy = (d: Date, tz: string) => { const p = partsIn(d, tz).ymd; return `${p.slice(8, 10)}/${p.slice(5, 7)}/${p.slice(0, 4)}`; };
p63MoneyRouter.get('/einvoices', requirePerm('fee:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, await query(`SELECT id, invoice_no, buyer_name, buyer_gstin, total, issued_at, irn, irn_ack_no, irn_ack_at FROM tax_invoices WHERE org_id = $1 AND buyer_gstin IS NOT NULL AND buyer_gstin <> '' ORDER BY issued_at DESC LIMIT 300`, [orgId]));
}));
export async function einvoiceJson(orgId: string, invoiceId: string, buyer: { address: string; city: string; pin: string }) {
  const inv = await queryOne(`SELECT * FROM tax_invoices WHERE id = $1 AND org_id = $2`, [invoiceId, orgId]); if (!inv) throw notFound('Invoice');
  const o = await queryOne(`SELECT receipt_tax_id AS gstin, gst_legal_name, COALESCE(brand_app_name, name) AS trade_name, receipt_address, gst_state_code, timezone FROM organizations WHERE id = $1`, [orgId]);
  const problems: string[] = [];
  if (!o?.gstin || !gstinRe.test(String(o.gstin))) problems.push('The school\'s GSTIN is missing or not valid (Fees → GST settings).');
  if (!inv.buyer_gstin || !gstinRe.test(String(inv.buyer_gstin))) problems.push('E-invoices are for business buyers: this invoice has no valid buyer GSTIN.');
  const sPin = String(o?.receipt_address ?? '').match(/\b(\d{6})\b/)?.[1];
  if (!sPin) problems.push('Add the 6-digit PIN code to the school address on receipts.');
  if (!/^\d{6}$/.test(buyer.pin)) problems.push('Enter the buyer\'s 6-digit PIN code.');
  if (problems.length) throw badRequest(problems[0]!, problems.map((m) => ({ field: 'einvoice', message: m })));
  const sState = String(o!.gst_state_code || String(o!.gstin).slice(0, 2)).padStart(2, '0'); const bState = String(inv.buyer_gstin).slice(0, 2);
  const addr = String(o!.receipt_address).replace(/\s+/g, ' ').trim();
  const n = (x: unknown) => Math.round(Number(x) * 100) / 100;
  return {
    Version: '1.1',
    TranDtls: { TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N', IgstOnIntra: 'N' },
    DocDtls: { Typ: 'INV', No: String(inv.invoice_no).slice(0, 16), Dt: ddmmyyyy(new Date(inv.issued_at), o!.timezone || 'Asia/Kolkata') },
    SellerDtls: { Gstin: o!.gstin, LglNm: String(o!.gst_legal_name || o!.trade_name).slice(0, 100), TrdNm: String(o!.trade_name).slice(0, 100), Addr1: addr.slice(0, 100), Loc: (addr.split(',').slice(-2, -1)[0] ?? addr).trim().slice(0, 50) || 'NA', Pin: Number(sPin), Stcd: sState },
    BuyerDtls: { Gstin: inv.buyer_gstin, LglNm: String(inv.buyer_name).slice(0, 100), Pos: bState, Addr1: buyer.address.slice(0, 100), Loc: buyer.city.slice(0, 50), Pin: Number(buyer.pin), Stcd: bState },
    ItemList: [{ SlNo: '1', PrdDesc: 'Education and training services', IsServc: 'Y', HsnCd: String(inv.sac), Qty: 1, Unit: 'OTH', UnitPrice: n(inv.taxable), TotAmt: n(inv.taxable), Discount: 0, AssAmt: n(inv.taxable), GstRt: n(inv.rate),
      IgstAmt: n(inv.igst), CgstAmt: n(inv.cgst), SgstAmt: n(inv.sgst), TotItemVal: n(inv.total) }],
    ValDtls: { AssVal: n(inv.taxable), CgstVal: n(inv.cgst), SgstVal: n(inv.sgst), IgstVal: n(inv.igst), TotInvVal: n(inv.total) },
  };
}
p63MoneyRouter.post('/einvoices/:id/json', requirePerm('fee:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ address: z.string().trim().min(3).max(100), city: z.string().trim().min(2).max(50), pin: z.string().trim() }), req.body);
  const j = await einvoiceJson(orgIdOf(req), parse(uuid, req.params.id), b);
  res.setHeader('Content-Disposition', `attachment; filename="einvoice-${j.DocDtls.No.replace(/[^A-Za-z0-9-]/g, '_')}.json"`);
  ok(res, [j]);   // the IRP bulk upload takes a list
}));
const irpBody = z.object({ Irn: z.string().trim().regex(/^[0-9a-f]{64}$/i, 'The IRN is 64 letters and numbers.'), AckNo: z.union([z.string(), z.number()]).transform(String), AckDt: z.string().trim().min(8).max(30), SignedQRCode: z.string().trim().min(20).max(4000) });
p63MoneyRouter.post('/einvoices/:id/irn', requirePerm('fee:manage'), wrap(async (req, res) => {
  const raw = typeof req.body?.response === 'string' ? (() => { try { return JSON.parse(req.body.response); } catch { throw badRequest('That is not the JSON the portal gave.'); } })() : req.body;
  const one = Array.isArray(raw) ? raw[0] : raw?.Data ?? raw?.data ?? raw;
  const b = parse(irpBody, one); const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const at = new Date(b.AckDt.replace(' ', 'T') + (/[zZ+]/.test(b.AckDt) ? '' : '+05:30'));
  const r: any = await exec(`UPDATE tax_invoices SET irn = $3, irn_ack_no = $4, irn_ack_at = $5, irn_signed_qr = $6, irn_recorded_by = $7 WHERE id = $1 AND org_id = $2 AND (irn IS NULL OR irn = $3)`,
    [id, orgId, b.Irn.toLowerCase(), b.AckNo.slice(0, 30), Number.isFinite(at.getTime()) ? at : null, b.SignedQRCode, req.user!.id]);
  if (!r.affectedRows) throw conflict('This invoice already has a different IRN.', 'HAS_IRN');
  await audit({ orgId, actor: req.user, action: 'fee.einvoice_irn_saved', entityType: 'tax_invoice', entityId: id, next: { irn: b.Irn, ack_no: b.AckNo }, req });
  ok(res, { saved: true });
}));
p63MoneyRouter.get('/einvoices/:id/qr.png', requirePerm('fee:read'), wrap(async (req, res) => {
  const inv = await queryOne(`SELECT irn_signed_qr FROM tax_invoices WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!inv?.irn_signed_qr) throw notFound('E-invoice QR');
  res.type('png').send(await QRCode.toBuffer(inv.irn_signed_qr, { errorCorrectionLevel: 'M', margin: 2, width: 360 }));
}));

export { addDaysYmd as _addDays };
