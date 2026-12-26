import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { orgInfo } from '../fees/service.js';
import { fromPaise, rupees, toPaise } from '../fees/money.js';

/**
 * Phase 36: school programmes. The Phase 26 partner schools send families to workshops; here a school can also run our classes inside
 * the school under an agreement (students × rate per month / term / year), with its own batches, invoices to the school and renewals.
 */
export const partnerOps = Router(); // mounted at /api/ops
partnerOps.use(requireOrg);
const read = requireAnyPerm('partner:manage', 'ops:read', 'crm:read'); const manage = requirePerm('partner:manage');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = (p: number) => Number(fromPaise(p));
const d10 = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10));
async function ownAgreement(orgId: string, id: string, db?: Db) { const a = await queryOne(`SELECT a.*, p.name AS school FROM partner_agreements a JOIN demo_partners p ON p.id = a.partner_id WHERE a.id = $1 AND a.org_id = $2`, [id, orgId], db); if (!a) throw notFound('Agreement'); return a; }

partnerOps.get('/partners', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const schools = await query(`SELECT id, name, code, contact_name, contact_phone, active, gstin FROM demo_partners WHERE org_id = $1 ORDER BY active DESC, name`, [orgId]);
  const ags = await query(`SELECT a.*, DATEDIFF(a.end_date, CURDATE()) AS days_left,
      (SELECT COUNT(DISTINCT m.learner_id) FROM batches b JOIN learner_batch_memberships m ON m.batch_id = b.id AND m.status = 'active' WHERE b.partner_agreement_id = a.id AND b.deleted_at IS NULL) AS enrolled,
      (SELECT GROUP_CONCAT(b.name ORDER BY b.name SEPARATOR ', ') FROM batches b WHERE b.partner_agreement_id = a.id AND b.deleted_at IS NULL) AS batches,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM partner_invoices i WHERE i.agreement_id = a.id AND i.status <> 'void') AS invoiced,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM partner_invoices i WHERE i.agreement_id = a.id AND i.status = 'paid') AS paid,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM partner_invoices i WHERE i.agreement_id = a.id AND i.status = 'unpaid' AND i.due_date < CURDATE()) AS overdue,
      (SELECT ROUND(100 * SUM(at.status IN ('present','late')) / NULLIF(SUM(at.status IN ('present','late','absent')), 0), 1) FROM attendance at JOIN class_sessions s ON s.id = at.session_id JOIN batches b ON b.id = s.batch_id
        WHERE b.partner_agreement_id = a.id AND s.starts_at > DATE_SUB(NOW(3), INTERVAL 30 DAY)) AS attendance_pct
    FROM partner_agreements a WHERE a.org_id = $1 ORDER BY a.status = 'active' DESC, a.end_date`, [orgId]);
  const list = ags.map((a) => ({ id: a.id, partner_id: a.partner_id, title: a.title, start_date: d10(a.start_date), end_date: d10(a.end_date), students: Number(a.students), rate: money(Number(a.rate_paise)), billing: a.billing, status: a.status, notes: a.notes, workshop_id: a.workshop_id ?? null,
    // Phase 55: signed online
    signing: a.signed_at ? { signed_at: a.signed_at, signer_name: a.signer_name, signer_title: a.signer_title, via: a.signed_via } : a.sign_sent_at && a.sign_expires_at && new Date(a.sign_expires_at) > new Date() ? { sent_at: a.sign_sent_at, expires_at: a.sign_expires_at } : null,
    days_left: Number(a.days_left), renewal_due: a.status === 'active' && Number(a.days_left) <= 60, enrolled: Number(a.enrolled), batches: a.batches, attendance_pct: a.attendance_pct === null ? null : Number(a.attendance_pct),
    per_period: money(Number(a.students) * Number(a.rate_paise)), invoiced: money(Number(a.invoiced)), paid: money(Number(a.paid)), outstanding: money(Number(a.invoiced) - Number(a.paid)), overdue: money(Number(a.overdue)) }));
  const invoices = await query(`SELECT i.id, i.agreement_id, i.invoice_no, i.period_label, i.students, i.amount_paise, i.issued_on, i.due_date, i.status, i.paid_on, i.reference, i.taxable_paise, i.cgst_paise, i.sgst_paise, i.igst_paise, i.gst_rate, i.pay_url, i.paid_via, p.name AS school
    FROM partner_invoices i JOIN partner_agreements a ON a.id = i.agreement_id JOIN demo_partners p ON p.id = a.partner_id WHERE i.org_id = $1 ORDER BY i.issued_on DESC, i.invoice_no DESC LIMIT 200`, [orgId]);
  ok(res, { schools, agreements: list,
    invoices: invoices.map((i) => ({ ...i, amount: money(Number(i.amount_paise)), tax: i.taxable_paise == null ? null : money(Number(i.amount_paise) - Number(i.taxable_paise)), taxable: i.taxable_paise == null ? null : money(Number(i.taxable_paise)), issued_on: d10(i.issued_on), due_date: d10(i.due_date), paid_on: i.paid_on ? d10(i.paid_on) : null, overdue: i.status === 'unpaid' && d10(i.due_date) < new Date().toISOString().slice(0, 10) })),
    totals: { active: list.filter((a) => a.status === 'active').length, students: list.filter((a) => a.status === 'active').reduce((s, a) => s + a.students, 0), outstanding: list.reduce((s, a) => s + a.outstanding, 0), overdue: list.reduce((s, a) => s + a.overdue, 0), renewals_due: list.filter((a) => a.renewal_due).length } });
}));
const agBody = z.object({ partner_id: uuid, title: z.string().trim().min(2).max(120), start_date: date, end_date: date, students: z.number().int().min(0).max(100_000), rate: z.number().min(0).max(1_000_000),
  billing: z.enum(['monthly', 'term', 'annual']), status: z.enum(['active', 'ended']).default('active'), notes: z.string().trim().max(500).nullish(), batch_ids: z.array(uuid).max(50).default([]), workshop_id: uuid.nullish() });   // Phase 54: started from a workshop
async function saveBatches(db: Db, orgId: string, id: string, ids: string[]) {
  if (ids.length) { const ok_ = await query(`SELECT id FROM batches WHERE org_id = $1 AND deleted_at IS NULL AND id IN (${ids.map((_, i) => `$${i + 2}`).join(',')})`, [orgId, ...ids], db); if (ok_.length !== new Set(ids).size) throw notFound('Batch'); }
  await exec(`UPDATE batches SET partner_agreement_id = NULL WHERE partner_agreement_id = $1`, [id], db);
  for (const b of ids) await exec(`UPDATE batches SET partner_agreement_id = $1 WHERE id = $2`, [id, b], db);
}
partnerOps.post('/agreements', manage, wrap(async (req, res) => {
  const b = parse(agBody, req.body); const orgId = orgIdOf(req);
  if (b.end_date < b.start_date) throw badRequest('The end date must be after the start date.');
  if (!(await queryOne(`SELECT 1 AS x FROM demo_partners WHERE id = $1 AND org_id = $2`, [b.partner_id, orgId]))) throw notFound('School');
  if (b.workshop_id) { const w = await queryOne(`SELECT partner_id FROM school_workshops WHERE id = $1 AND org_id = $2`, [b.workshop_id, orgId]); if (!w) throw notFound('Workshop'); if (w.partner_id && w.partner_id !== b.partner_id) throw badRequest('That workshop was for a different school.'); }
  const id = newId();
  await tx(async (db) => {
    await exec(`INSERT INTO partner_agreements (id, org_id, partner_id, title, start_date, end_date, students, rate_paise, billing, status, notes, created_by, workshop_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [id, orgId, b.partner_id, b.title, b.start_date, b.end_date, b.students, toPaise(b.rate), b.billing, b.status, b.notes || null, req.user!.id, b.workshop_id ?? null], db);
    if (b.workshop_id) await exec(`UPDATE school_workshops SET partner_id = COALESCE(partner_id, $2) WHERE id = $1`, [b.workshop_id, b.partner_id], db);
    await saveBatches(db, orgId, id, b.batch_ids);
  });
  if (b.status === 'active') await (await import('./schoolpipeline.js')).advanceStage(orgId, b.partner_id, 'contract');
  await audit({ orgId, actor: req.user, action: 'partner.agreement_created', entityType: 'partner_agreement', entityId: id, next: b, req });
  ok(res, { id }, undefined, 201);
}));
partnerOps.put('/agreements/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const a = await ownAgreement(orgId, parse(uuid, req.params.id)); const b = parse(agBody, req.body);
  if (b.end_date < b.start_date) throw badRequest('The end date must be after the start date.');
  // Phase 55: what the school signed cannot be changed afterwards (ending it, notes and batches still can)
  if (a.signed_at && (b.title !== a.title || b.start_date !== d10(a.start_date) || b.end_date !== d10(a.end_date) || b.students !== Number(a.students) || toPaise(b.rate) !== Number(a.rate_paise) || b.billing !== a.billing))
    throw conflict('The school signed these terms, so they cannot be changed. Use Renew to make a new programme with the new terms and send it for signing.', 'SIGNED');
  // terms changed after a signing link went out: the old link stops working
  if (!a.signed_at && a.sign_token_hash) await exec(`UPDATE partner_agreements SET sign_token_hash = NULL, sign_expires_at = NULL WHERE id = $1`, [a.id]);
  await tx(async (db) => {
    await exec(`UPDATE partner_agreements SET title = $2, start_date = $3, end_date = $4, students = $5, rate_paise = $6, billing = $7, status = $8, notes = $9 WHERE id = $1`, [a.id, b.title, b.start_date, b.end_date, b.students, toPaise(b.rate), b.billing, b.status, b.notes || null], db);
    await saveBatches(db, orgId, a.id, b.batch_ids);
  });
  await audit({ orgId, actor: req.user, action: 'partner.agreement_updated', entityType: 'partner_agreement', entityId: a.id, next: b, req });
  ok(res, { saved: true });
}));
/** Renew: a new agreement for the next period with the same terms (the old one ends). */
partnerOps.post('/agreements/:id/renew', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const a = await ownAgreement(orgId, parse(uuid, req.params.id));
  const b = parse(z.object({ end_date: date, students: z.number().int().min(0).max(100_000).optional(), rate: z.number().min(0).max(1_000_000).optional() }), req.body);
  const start = new Date(`${d10(a.end_date)}T00:00:00Z`); start.setUTCDate(start.getUTCDate() + 1); const s = start.toISOString().slice(0, 10);
  if (b.end_date <= s) throw badRequest('The new end date must be after the current one.');
  const id = newId();
  await tx(async (db) => {
    await exec(`INSERT INTO partner_agreements (id, org_id, partner_id, title, start_date, end_date, students, rate_paise, billing, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, orgId, a.partner_id, a.title, s, b.end_date, b.students ?? a.students, b.rate === undefined ? a.rate_paise : toPaise(b.rate), a.billing, a.notes, req.user!.id], db);
    await exec(`UPDATE partner_agreements SET status = 'ended' WHERE id = $1`, [a.id], db);
    await exec(`UPDATE batches SET partner_agreement_id = $1 WHERE partner_agreement_id = $2`, [id, a.id], db);
  });
  await audit({ orgId, actor: req.user, action: 'partner.agreement_renewed', entityType: 'partner_agreement', entityId: id, previous: { id: a.id }, next: b, req });
  ok(res, { id }, undefined, 201);
}));

partnerOps.post('/agreements/:id/invoices', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const a = await ownAgreement(orgId, parse(uuid, req.params.id));
  const b = parse(z.object({ period_label: z.string().trim().min(2).max(60), students: z.number().int().min(1).max(100_000).optional(), amount: z.number().positive().max(100_000_000).optional(), issued_on: date.optional(), due_date: date }), req.body);
  const students = b.students ?? Number(a.students); const taxable = b.amount === undefined ? students * Number(a.rate_paise) : toPaise(b.amount);
  if (taxable <= 0) throw badRequest('The invoice amount must be more than zero (set the students and rate).');
  // Phase 54: with GST switched on, the rate is before tax and GST is added: CGST + SGST when the school is in the same state (or has no GSTIN), IGST otherwise
  const gst = await (await import('./partnerbilling.js')).gstFor(orgId, a.partner_id, taxable);
  const amount = gst ? gst.total : taxable;
  const issued = b.issued_on ?? new Date().toISOString().slice(0, 10); if (b.due_date < issued) throw badRequest('The due date must be on or after the invoice date.');
  const { prefix } = await orgInfo(orgId); const id = newId();
  const no = await tx(async (db) => {
    const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM partner_invoices WHERE org_id = $1 FOR UPDATE`, [orgId], db))?.n ?? 0) + 1;
    const invoiceNo = `${prefix}-SCH-${String(n).padStart(4, '0')}`;
    await exec(`INSERT INTO partner_invoices (id, org_id, agreement_id, invoice_no, period_label, students, amount_paise, issued_on, due_date, created_by, taxable_paise, gst_rate, cgst_paise, sgst_paise, igst_paise, school_gstin) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [id, orgId, a.id, invoiceNo, b.period_label, students, amount, issued, b.due_date, req.user!.id, gst ? taxable : null, gst?.rate ?? null, gst?.cgst ?? null, gst?.sgst ?? null, gst?.igst ?? null, gst?.school_gstin ?? null], db);
    return invoiceNo;
  });
  await audit({ orgId, actor: req.user, action: 'partner.invoice_created', entityType: 'partner_invoice', entityId: id, next: { invoice_no: no, amount: money(amount) }, req });
  ok(res, { id, invoice_no: no, amount: money(amount), taxable: money(taxable), gst: gst ? { rate: gst.rate, cgst: money(gst.cgst), sgst: money(gst.sgst), igst: money(gst.igst) } : null }, undefined, 201);
}));
partnerOps.put('/partner-invoices/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['unpaid', 'paid', 'void']), paid_on: date.nullish(), reference: z.string().trim().max(100).nullish() }), req.body); const orgId = orgIdOf(req);
  const i = await queryOne(`SELECT * FROM partner_invoices WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!i) throw notFound('Invoice');
  if (i.status === 'void') throw conflict('A void invoice cannot be changed. Make a new one.', 'VOID');
  if (i.paid_via === 'razorpay' && i.status === 'paid') throw conflict('Razorpay confirmed this payment, so it cannot be changed here. Refunds are made in Razorpay.', 'PAID_ONLINE');
  await exec(`UPDATE partner_invoices SET status = $2, paid_on = $3, reference = $4, paid_via = $5 WHERE id = $1`, [i.id, b.status, b.status === 'paid' ? b.paid_on ?? new Date().toISOString().slice(0, 10) : null, b.status === 'paid' ? b.reference || null : null, b.status === 'paid' ? 'manual' : null]);
  if (b.status !== 'unpaid' && i.provider_link_id && !i.paid_via) await (await import('../fees/razorpay.js')).getPaymentProvider().cancelLink(i.provider_link_id).catch(() => undefined);
  await audit({ orgId, actor: req.user, action: `partner.invoice_${b.status}`, entityType: 'partner_invoice', entityId: i.id, previous: { status: i.status }, next: b, req });
  ok(res, { status: b.status });
}));
partnerOps.get('/partner-invoices/:id/pdf', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const i = await queryOne(`SELECT i.*, a.title, a.billing, a.rate_paise, p.name AS school, p.contact_name, COALESCE(o.brand_app_name, o.name) AS org_name, o.brand_color, o.receipt_tax_id AS org_gstin, o.gst_legal_name, o.gst_sac FROM partner_invoices i JOIN partner_agreements a ON a.id = i.agreement_id
      JOIN demo_partners p ON p.id = a.partner_id JOIN organizations o ON o.id = i.org_id WHERE i.id = $1 AND i.org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!i) throw notFound('Invoice');
  const color = /^#[0-9a-f]{6}$/i.test(i.brand_color ?? '') ? i.brand_color : '#12263f';
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Invoice ${i.invoice_no}` } });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${i.invoice_no}.pdf"`); res.setHeader('Cache-Control', 'private, no-store');
  doc.pipe(res); const W = doc.page.width - 96;
  doc.fillColor(color).font('Helvetica-Bold').fontSize(18).text(i.org_name, 48, 48); doc.fillColor('#555').font('Helvetica').fontSize(11).text(`${i.taxable_paise != null ? 'Tax invoice' : 'Invoice'} ${i.invoice_no}${i.status === 'void' ? ' · VOID' : i.status === 'paid' ? ' · PAID' : ''}`, 48, 72);
  doc.moveTo(48, 96).lineTo(48 + W, 96).lineWidth(2).strokeColor(color).stroke();
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(12).text('Bill to', 48, 112); doc.font('Helvetica').fontSize(11).text(`${i.school}${i.contact_name ? `\nAttn: ${i.contact_name}` : ''}`, 48, 128);
  doc.text(`Invoice date: ${d10(i.issued_on)}\nDue date: ${d10(i.due_date)}`, 48 + W - 180, 112, { width: 180, align: 'right' });
  if (i.taxable_paise != null) { doc.fontSize(9).fillColor('#555').text(`${i.gst_legal_name ? `${i.gst_legal_name} · ` : ''}GSTIN ${i.org_gstin ?? ''}${i.gst_sac ? ` · SAC ${i.gst_sac}` : ''}${i.school_gstin ? `\nSchool GSTIN ${i.school_gstin}` : ''}`, 48, 165, { width: W }); doc.fontSize(11).fillColor('#000'); }
  let y = 190;
  doc.font('Helvetica-Bold').fontSize(11).text('Description', 58, y); doc.text('Amount', 48 + W - 140, y, { width: 130, align: 'right' }); y += 20;
  doc.moveTo(58, y).lineTo(48 + W - 10, y).lineWidth(1).strokeColor('#ccc').stroke(); y += 8;
  doc.font('Helvetica').text(`${i.title} — ${i.period_label}\n${i.students} students${Number(i.rate_paise) ? ` × ${rupees(Number(i.rate_paise))} per ${i.billing === 'monthly' ? 'month' : i.billing === 'annual' ? 'year' : 'term'}` : ''}`, 58, y, { width: W - 180 });
  doc.text(rupees(Number(i.taxable_paise ?? i.amount_paise)), 48 + W - 140, y, { width: 130, align: 'right' }); y = doc.y + 16;
  if (i.taxable_paise != null) {
    const r = Number(i.gst_rate); const lines: [string, number][] = Number(i.igst_paise) ? [[`IGST @ ${r}%`, Number(i.igst_paise)]] : [[`CGST @ ${r / 2}%`, Number(i.cgst_paise)], [`SGST @ ${r / 2}%`, Number(i.sgst_paise)]];
    for (const [label, v] of lines) { doc.text(label, 58, y); doc.text(rupees(v), 48 + W - 140, y, { width: 130, align: 'right' }); y += 18; }
  }
  doc.moveTo(58, y).lineTo(48 + W - 10, y).stroke(); y += 8;
  doc.font('Helvetica-Bold').text('Total', 58, y); doc.text(rupees(Number(i.amount_paise)), 48 + W - 140, y, { width: 130, align: 'right' });
  if (i.status === 'paid') doc.font('Helvetica').fillColor('#1a7f37').text(`Paid on ${d10(i.paid_on)}${i.reference ? ` · ${i.reference}` : ''}${i.paid_via === 'razorpay' ? ' (confirmed by Razorpay)' : ''}`, 58, y + 30);
  else if (i.status === 'unpaid' && i.pay_url) doc.font('Helvetica').fillColor('#12263f').text(`Pay online: ${i.pay_url}`, 58, y + 30, { link: i.pay_url, underline: true });
  doc.end();
}));
