import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { nextCounter } from '../../lib/codes.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { fromPaise, rupees, toPaise } from './money.js';
import { FONT, amountInWords } from './receipt.js';
import { addDays, zonedToUtc } from '../attendance/time.js';

/**
 * Phase 45: GST for the accountant. When GST is switched on, every payment gets a tax invoice with its own number in the financial year
 * (at most 16 characters, as GST rules ask), the fee treated as tax-inclusive: taxable value = amount × 100 / (100 + rate), split into
 * CGST and SGST (an intra-state supply to the family). The accountant downloads the GST register (CSV) here; Tally / Zoho sales vouchers
 * with the tax lines and the per-branch tax totals live in the existing accounts screen (ops/accounts.ts). The rate and SAC are settings the school enters; nothing is assumed about its registration.
 */
export const gstRouter = Router();
const read = requirePerm('fee:read');
const manage = requirePerm('fee:manage');
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const SETTINGS = `gst_enabled, receipt_tax_id AS gstin, gst_rate, gst_sac, gst_state, gst_state_code, gst_legal_name, invoice_prefix, tally_sales_ledger, code_prefix, COALESCE(brand_app_name, name) AS name, receipt_address AS address, timezone`;
const shapeSettings = (o: any) => ({ gst_enabled: !!o.gst_enabled, gstin: o.gstin, gst_rate: Number(o.gst_rate), gst_sac: o.gst_sac, gst_state: o.gst_state, gst_state_code: o.gst_state_code, gst_legal_name: o.gst_legal_name, invoice_prefix: o.invoice_prefix, tally_sales_ledger: o.tally_sales_ledger });

gstRouter.get('/gst-settings', read, wrap(async (req, res) => ok(res, shapeSettings(await queryOne(`SELECT ${SETTINGS} FROM organizations WHERE id = $1`, [orgIdOf(req)])))));
gstRouter.put('/gst-settings', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const b = parse(z.object({
    gst_enabled: z.boolean(),
    gstin: z.string().trim().toUpperCase().nullish(),
    gst_rate: z.number().min(0).max(28),
    gst_sac: z.string().trim().regex(/^\d{4,8}$/, 'A SAC code is 4 to 8 digits, e.g. 999293.'),
    gst_state: z.string().trim().max(60).nullish(),
    gst_legal_name: z.string().trim().max(200).nullish(),
    invoice_prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,6}$/, 'Up to 6 letters or digits.').nullish(),
    tally_sales_ledger: z.string().trim().min(1).max(80).default('Course Fees'),
  }).superRefine((v, c) => {
    if (v.gst_enabled && !(v.gstin && GSTIN.test(v.gstin))) c.addIssue({ code: 'custom', path: ['gstin'], message: 'Enter the 15-character GSTIN to switch GST invoices on.' });
    if (v.gstin && !GSTIN.test(v.gstin)) c.addIssue({ code: 'custom', path: ['gstin'], message: 'That does not look like a GSTIN (15 characters, e.g. 36ABCDE1234F1Z5).' });
    if (v.gst_enabled && !v.gst_state) c.addIssue({ code: 'custom', path: ['gst_state'], message: 'Enter the state (place of supply).' });
  }), req.body);
  const prev = await queryOne(`SELECT ${SETTINGS} FROM organizations WHERE id = $1`, [orgId]);
  await exec(`UPDATE organizations SET gst_enabled = $2, receipt_tax_id = $3, gst_rate = $4, gst_sac = $5, gst_state = $6, gst_state_code = $7, gst_legal_name = $8, invoice_prefix = $9, tally_sales_ledger = $10 WHERE id = $1`,
    [orgId, b.gst_enabled, b.gstin || null, b.gst_rate, b.gst_sac, b.gst_state || null, b.gstin ? b.gstin.slice(0, 2) : null, b.gst_legal_name || null, b.invoice_prefix || null, b.tally_sales_ledger]);
  await audit({ orgId, actor: req.user, action: 'fees.gst_settings', entityType: 'organization', entityId: orgId, previous: shapeSettings(prev), next: b, req });
  ok(res, shapeSettings(await queryOne(`SELECT ${SETTINGS} FROM organizations WHERE id = $1`, [orgId])));
}));

/** The tax inside an inclusive amount, in paise: CGST + SGST halves (the odd paisa goes to SGST so the parts always add up). */
export function splitTax(totalPaise: number, rate: number) {
  const taxable = Math.round((totalPaise * 100) / (100 + rate));
  const tax = totalPaise - taxable; const cgst = Math.floor(tax / 2);
  return { taxable, cgst, sgst: tax - cgst, igst: 0, total: totalPaise };
}
const fyOf = (d: Date, tz: string) => {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).format(d).split('-').map(Number) as [number, number];
  const start = m >= 4 ? y : y - 1;
  return { fy: `${start}-${String((start + 1) % 100).padStart(2, '0')}`, short: `${String(start % 100).padStart(2, '0')}${String((start + 1) % 100).padStart(2, '0')}` };
};

/** The payment's tax invoice (made now if GST is on and it has none). Inside the caller's transaction; null when GST is off. */
export async function ensureInvoice(db: Db, orgId: string, paymentId: string): Promise<any | null> {
  const have = await queryOne(`SELECT * FROM tax_invoices WHERE payment_id = $1`, [paymentId], db); if (have) return have;
  const o = await queryOne(`SELECT ${SETTINGS} FROM organizations WHERE id = $1`, [orgId], db);
  if (!o?.gst_enabled || !o.gstin) return null;
  const p = await queryOne(`SELECT p.id, p.amount, p.paid_at, p.learner_id, l.full_name, l.branch_id, pa.full_name AS parent FROM payments p JOIN learners l ON l.id = p.learner_id
      LEFT JOIN learner_parents lp ON lp.learner_id = l.id AND lp.is_primary = TRUE LEFT JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE p.id = $1 AND p.org_id = $2`, [paymentId, orgId], db);
  if (!p) throw notFound('Payment');
  const tz = o.timezone || 'Asia/Kolkata';
  const { fy, short } = fyOf(new Date(p.paid_at), tz);
  const seq = await nextCounter(db, orgId, `gst_invoice:${fy}`);
  const num = String(seq).padStart(4, '0');
  const prefix = String(o.invoice_prefix || o.code_prefix || 'INV').slice(0, Math.max(1, 16 - short.length - num.length - 2));
  const invoiceNo = `${prefix}/${short}/${num}`;
  const t = splitTax(toPaise(p.amount), Number(o.gst_rate));
  const id = newId();
  await exec(`INSERT INTO tax_invoices (id, org_id, payment_id, learner_id, branch_id, invoice_no, fy, seq, buyer_name, sac, rate, taxable, cgst, sgst, igst, total, place_of_supply, issued_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [id, orgId, p.id, p.learner_id, p.branch_id, invoiceNo, fy, seq, p.parent ? `${p.parent} (for ${p.full_name})`.slice(0, 200) : p.full_name, o.gst_sac, o.gst_rate, fromPaise(t.taxable), fromPaise(t.cgst), fromPaise(t.sgst), 0, fromPaise(t.total), o.gst_state, new Date(p.paid_at)], db);
  return queryOne(`SELECT * FROM tax_invoices WHERE id = $1`, [id], db);
}

/** A corrected payment amount carries through to its invoice (same number and date; the tax is worked out again at the invoice's own rate). */
export async function refreshInvoice(db: Db, paymentId: string) {
  const inv = await queryOne(`SELECT t.id, t.rate, p.amount FROM tax_invoices t JOIN payments p ON p.id = t.payment_id WHERE t.payment_id = $1`, [paymentId], db); if (!inv) return;
  const t = splitTax(toPaise(inv.amount), Number(inv.rate));
  await exec(`UPDATE tax_invoices SET taxable = $2, cgst = $3, sgst = $4, total = $5 WHERE id = $1`, [inv.id, fromPaise(t.taxable), fromPaise(t.cgst), fromPaise(t.sgst), fromPaise(t.total)], db);
}

/** Whole local days [from, to] in the school's time zone, as UTC instants. */
async function localRange(orgId: string, from: string, to: string) {
  const tz = (await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone || 'Asia/Kolkata';
  return [zonedToUtc(from, '00:00', tz), zonedToUtc(addDays(to, 1), '00:00', tz)] as const;
}

/** Invoices for payments made while GST was off (or before it was switched on), for a date range. */
gstRouter.post('/invoices/issue-missing', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const b = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.body);
  if (!(await queryOne(`SELECT gst_enabled FROM organizations WHERE id = $1`, [orgId]))?.gst_enabled) throw conflict('Switch GST invoices on first.', 'GST_OFF');
  const [from, to] = await localRange(orgId, b.from, b.to);
  const ids = await query(`SELECT p.id FROM payments p WHERE p.org_id = $1 AND p.status <> 'voided' AND p.paid_at >= $2 AND p.paid_at < $3
      AND NOT EXISTS (SELECT 1 FROM tax_invoices t WHERE t.payment_id = p.id) ORDER BY p.paid_at, p.created_at LIMIT 5000`, [orgId, from, to]);
  let issued = 0;
  for (const r of ids) if (await tx((db) => ensureInvoice(db, orgId, r.id))) issued++;
  await audit({ orgId, actor: req.user, action: 'fees.invoices_issued', entityType: 'organization', entityId: orgId, next: { ...b, issued }, req });
  ok(res, { issued });
}));

export async function gstRegister(orgId: string, fromYmd: string, toYmd: string) {
  const [from, to] = await localRange(orgId, fromYmd, toYmd);
  return query(`SELECT t.*, p.receipt_no, p.method, p.reference, p.status = 'voided' AS voided, p.refunded_amount, l.learner_code, l.full_name AS learner_name, b.name AS branch_name
      FROM tax_invoices t JOIN payments p ON p.id = t.payment_id JOIN learners l ON l.id = t.learner_id LEFT JOIN branches b ON b.id = t.branch_id
     WHERE t.org_id = $1 AND t.issued_at >= $2 AND t.issued_at < $3 ORDER BY t.fy, t.seq LIMIT 20000`, [orgId, from, to]);
}
const range = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.'), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.') }).refine((r) => r.to >= r.from, { message: '"To" must be on or after "from".', path: ['to'] });
export const csvCell = (v: unknown) => { const s = v == null ? '' : String(v); return /^[=+\-@\t\r]/.test(s) ? `"'${s.replace(/"/g, '""')}"` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const m2 = (v: unknown) => Number(v ?? 0).toFixed(2);
const ymd = (d: unknown) => new Date(String(d)).toISOString().slice(0, 10);

gstRouter.get('/gst-register.csv', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r = parse(range, req.query);
  const rows = await gstRegister(orgId, r.from, r.to);
  const head = ['Invoice no', 'Date', 'Buyer', 'Learner code', 'Branch', 'SAC', 'Rate %', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Invoice total', 'Place of supply', 'Receipt no', 'Method', 'Reference', 'Refunded', 'Cancelled'];
  const lines = rows.map((x) => [x.invoice_no, ymd(x.issued_at), x.buyer_name, x.learner_code, x.branch_name ?? '', x.sac, Number(x.rate), m2(x.taxable), m2(x.cgst), m2(x.sgst), m2(x.igst), m2(x.total), x.place_of_supply ?? '', x.receipt_no, x.method, x.reference ?? '', m2(x.refunded_amount), x.voided ? 'Yes' : ''].map(csvCell).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="gst-register-${r.from}-to-${r.to}.csv"`);
  res.send(`﻿${[head.join(','), ...lines].join('\r\n')}\r\n`);
}));

/** The tax invoice PDF for one payment (staff, or the family it belongs to). */
gstRouter.get('/payments/:id/invoice.pdf', requireAnyPerm('fee:read', 'portal:learner', 'portal:parent'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const { visiblePayment } = await import('./routes.js'); await visiblePayment(req, id);
  const inv = await tx((db) => ensureInvoice(db, orgId, id));
  if (!inv) throw badRequest('GST invoices are not switched on. Use the receipt instead.');
  const o = await queryOne(`SELECT ${SETTINGS}, brand_color FROM organizations WHERE id = $1`, [orgId]);
  const p = await queryOne(`SELECT receipt_no, method, reference, status = 'voided' AS voided FROM payments WHERE id = $1`, [id]);
  const accent = /^#[0-9a-f]{6}$/i.test(o?.brand_color ?? '') ? o!.brand_color : '#12263f';
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Tax invoice ${inv.invoice_no}`, Author: o?.name ?? '' } });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="invoice-${String(inv.invoice_no).replace(/\//g, '-')}.pdf"`); res.setHeader('Cache-Control', 'private, no-store');
  doc.pipe(res);
  doc.registerFont('R', FONT.r); doc.registerFont('B', FONT.b);
  const W = doc.page.width - 96;
  doc.rect(0, 0, doc.page.width, 8).fill(accent);
  doc.fillColor('#111').font('B').fontSize(18).text('TAX INVOICE', 48, 36, { width: W, align: 'right' });
  doc.font('B').fontSize(14).text(o?.gst_legal_name || o?.name || '', 48, 36, { width: W * 0.6 });
  doc.font('R').fontSize(9).fillColor('#444');
  if (o?.address) doc.text(o.address, { width: W * 0.6 });
  doc.text(`GSTIN: ${o?.gstin ?? ''}`, { width: W * 0.6 }); if (o?.gst_state) doc.text(`State: ${o.gst_state}${o.gst_state_code ? ` (${o.gst_state_code})` : ''}`, { width: W * 0.6 });
  let y = Math.max(doc.y, 110) + 16;
  const kv = (k: string, val: string, x: number, yy: number) => { doc.font('R').fontSize(8).fillColor('#777').text(k, x, yy); doc.font('B').fontSize(10).fillColor('#111').text(val, x, yy + 11, { width: W / 2 - 10 }); };
  kv('Invoice no', inv.invoice_no, 48, y); kv('Invoice date', new Date(inv.issued_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: o?.timezone || 'Asia/Kolkata' }), 48 + W / 2, y);
  y += 34; kv('Billed to', inv.buyer_name, 48, y); kv('Place of supply', inv.place_of_supply ?? '', 48 + W / 2, y);
  y += 44;
  const cols = [{ t: 'Description', w: 0.46 }, { t: 'SAC', w: 0.12 }, { t: 'Taxable value', w: 0.2 }, { t: 'Amount', w: 0.22 }];
  doc.rect(48, y, W, 22).fill(accent); let x = 48;
  doc.fillColor('#fff').font('B').fontSize(9); for (const c of cols) { doc.text(c.t, x + 6, y + 7, { width: c.w * W - 12, align: c.t === 'Description' ? 'left' : 'right' }); x += c.w * W; }
  y += 28; x = 48; doc.fillColor('#111').font('R').fontSize(10);
  const cells = ['Course fees (education and training services)', inv.sac, rupees(toPaise(inv.taxable)), rupees(toPaise(inv.taxable))];
  cols.forEach((c, i) => { doc.text(cells[i]!, x + 6, y, { width: c.w * W - 12, align: i === 0 ? 'left' : 'right' }); x += c.w * W; });
  y += 30; doc.moveTo(48, y).lineTo(48 + W, y).strokeColor('#ddd').stroke(); y += 8;
  const line = (k: string, v: string, bold = false) => { doc.font(bold ? 'B' : 'R').fontSize(bold ? 11 : 10).fillColor('#111').text(k, 48 + W * 0.5, y, { width: W * 0.28, align: 'right' }).text(v, 48 + W * 0.78, y, { width: W * 0.22 - 6, align: 'right' }); y += bold ? 20 : 16; };
  line('Taxable value', rupees(toPaise(inv.taxable)));
  line(`CGST @ ${Number(inv.rate) / 2}%`, rupees(toPaise(inv.cgst))); line(`SGST @ ${Number(inv.rate) / 2}%`, rupees(toPaise(inv.sgst)));
  if (Number(inv.igst)) line(`IGST @ ${Number(inv.rate)}%`, rupees(toPaise(inv.igst)));
  line('Invoice total', rupees(toPaise(inv.total)), true);
  doc.font('R').fontSize(9).fillColor('#444').text(amountInWords(toPaise(inv.total)), 48, y + 6, { width: W });
  doc.text(`Paid in full · receipt ${p?.receipt_no ?? ''} · ${String(p?.method ?? '').replace('_', ' ')}${p?.reference ? ` · ref ${p.reference}` : ''}`, 48, doc.y + 4, { width: W });
  if (p?.voided) { doc.save(); doc.rotate(-28, { origin: [doc.page.width / 2, 400] }).font('B').fontSize(70).fillColor('#c0392b').opacity(0.15).text('CANCELLED', 0, 360, { width: doc.page.width, align: 'center' }); doc.restore(); doc.opacity(1); }
  doc.font('R').fontSize(8).fillColor('#888').text('This is a computer-generated invoice.', 48, doc.page.height - 70, { width: W, align: 'center' });
  doc.end();
}));
