import { Router } from 'express';
import { z } from 'zod';
import { exec, query, queryOne, tx, type Db } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { notifyUsers } from '../../lib/notify.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { fromPaise, rupees } from '../fees/money.js';
import { getPaymentProvider, isConfigured as paymentsConfigured } from '../fees/razorpay.js';

/**
 * Phase 54: yearly school contracts.
 *  - GST on invoices to schools when the organization has GST switched on (Fees → GST): the contract rate is before tax and GST is
 *    added. Same state as the organization, or a school with no GSTIN: CGST + SGST; another state: IGST.
 *  - A Razorpay payment link per invoice. The invoice shows as paid only when Razorpay's signed webhook says so.
 *  - Reminders to the people who manage schools 60, 30 and 7 days before an agreement ends.
 *  - Invoices due to raise: active agreements whose billing period has come round without an invoice.
 * Mounted at /api/ops.
 */
export const partnerBilling = Router();
partnerBilling.use(requireOrg);
const read = requireAnyPerm('partner:manage', 'ops:read', 'crm:read'); const manage = requirePerm('partner:manage');
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const d10 = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10));
const money = (p: number) => Number(fromPaise(p));

/** GST to add to a school invoice, or null when the organization has GST switched off. */
export async function gstFor(orgId: string, partnerId: string, taxablePaise: number, db?: Db) {
  const o = await queryOne(`SELECT gst_enabled, gst_rate, gst_state_code, receipt_tax_id FROM organizations WHERE id = $1`, [orgId], db);
  if (!o?.gst_enabled) return null;
  const rate = Number(o.gst_rate); const school = await queryOne(`SELECT gstin FROM demo_partners WHERE id = $1`, [partnerId], db);
  const tax = Math.round((taxablePaise * rate) / 100);
  const ours = String(o.gst_state_code ?? o.receipt_tax_id ?? '').slice(0, 2);
  const theirs = school?.gstin ? String(school.gstin).slice(0, 2) : null;
  const inter = !!theirs && !!ours && theirs !== ours;
  const cgst = inter ? 0 : Math.floor(tax / 2);
  return { rate, total: taxablePaise + tax, cgst, sgst: inter ? 0 : tax - cgst, igst: inter ? tax : 0, school_gstin: school?.gstin ?? null };
}

partnerBilling.put('/partners/:id/gstin', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ gstin: z.string().trim().toUpperCase().nullable() }), req.body);
  if (b.gstin && !GSTIN.test(b.gstin)) throw badRequest('That does not look like a GSTIN (15 characters, e.g. 36ABCDE1234F1Z5).');
  const r: any = await exec(`UPDATE demo_partners SET gstin = $3 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId, b.gstin || null]);
  if (!Number(r?.affectedRows)) throw notFound('School');
  await audit({ orgId, actor: req.user, action: 'partner.gstin_saved', entityType: 'demo_partner', entityId: String(req.params.id), next: b, req });
  ok(res, { gstin: b.gstin || null });
}));

// ------------------------------------------------------------------ payment link per invoice
partnerBilling.post('/partner-invoices/:id/pay-link', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const i = await queryOne(`SELECT i.*, p.name AS school, p.contact_name, p.contact_phone, p.contact_email FROM partner_invoices i JOIN partner_agreements a ON a.id = i.agreement_id JOIN demo_partners p ON p.id = a.partner_id WHERE i.id = $1 AND i.org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!i) throw notFound('Invoice');
  if (i.status !== 'unpaid') throw conflict(`This invoice is ${i.status}.`, 'NOT_UNPAID');
  if (!paymentsConfigured()) throw conflict('Online payments are not set up (Razorpay keys), so no link was made.', 'NOT_CONFIGURED');
  if (i.provider_link_id) await getPaymentProvider().cancelLink(i.provider_link_id).catch(() => undefined);
  const phone = String(i.contact_phone ?? '').replace(/\D/g, '');
  const link = await getPaymentProvider().createLink({
    amountPaise: Number(i.amount_paise), referenceId: `pinv_${String(i.id).replace(/-/g, '').slice(0, 30)}`, description: `Invoice ${i.invoice_no}: ${i.school}, ${i.period_label}`.slice(0, 250),
    expiresAt: new Date(Date.now() + 30 * 86_400_000), customer: { name: String(i.contact_name || i.school).slice(0, 100), contact: phone.length >= 10 ? phone : null, email: i.contact_email ?? null },
    callbackUrl: `${appUrl()}/paid`,
  });
  if (!link.ok) throw conflict(`Razorpay did not create the payment link: ${link.message}`, 'LINK_FAILED');
  await exec(`UPDATE partner_invoices SET provider_link_id = $2, pay_url = $3 WHERE id = $1`, [i.id, link.id, link.shortUrl]);
  await audit({ orgId, actor: req.user, action: 'partner.invoice_link', entityType: 'partner_invoice', entityId: i.id, next: { amount: money(Number(i.amount_paise)) }, req });
  ok(res, { pay_url: link.shortUrl, message: `Invoice ${i.invoice_no} from us for ${i.period_label}: ${rupees(Number(i.amount_paise))}. Pay securely on Razorpay: ${link.shortUrl}` });
}));
/** Razorpay's signed webhook: the only way an invoice is marked paid online. The same event twice changes nothing. */
export async function applyPartnerInvoicePayment(db: Db, linkId: string, pay: { id: string; amount: number }): Promise<string | null> {
  const i = await queryOne(`SELECT id, status, amount_paise FROM partner_invoices WHERE provider_link_id = $1 FOR UPDATE`, [linkId], db);
  if (!i) return null;
  if (i.status === 'paid') return 'duplicate';
  if (i.status === 'void') return 'invoice_void';
  await exec(`UPDATE partner_invoices SET status = 'paid', paid_on = CURDATE(), reference = $2, paid_via = 'razorpay' WHERE id = $1`, [i.id, pay.id], db);
  return 'partner_invoice_paid';
}
export async function expirePartnerInvoiceLink(db: Db, linkId: string) {
  await exec(`UPDATE partner_invoices SET pay_url = NULL WHERE provider_link_id = $1 AND status = 'unpaid'`, [linkId], db);
}
export async function tellPartnerInvoicePaid(linkId: string) {
  const i = await queryOne(`SELECT i.id, i.org_id, i.invoice_no, i.amount_paise, i.created_by, p.name AS school FROM partner_invoices i JOIN partner_agreements a ON a.id = i.agreement_id JOIN demo_partners p ON p.id = a.partner_id WHERE i.provider_link_id = $1 AND i.status = 'paid'`, [linkId]);
  if (!i?.created_by) return;
  await tx((db) => notifyUsers(db, { orgId: i.org_id, userIds: [i.created_by], kind: 'partner.invoice_paid', title: `💰 ${i.school} paid invoice ${i.invoice_no} (${rupees(Number(i.amount_paise))})`, body: 'Confirmed by Razorpay.', link: '/ops' }));
}

// ------------------------------------------------------------------ invoices due to raise
const MONTHS: Record<string, number> = { monthly: 1, term: 4, annual: 12 };
const addMonths = (ymd: string, n: number) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
const labelFor = (from: string, billing: string) => {
  const d = new Date(`${from}T00:00:00Z`); const m = d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  if (billing === 'monthly') return m;
  const to = new Date(`${addMonths(from, MONTHS[billing]!)}T00:00:00Z`); to.setUTCDate(to.getUTCDate() - 1);
  return `${m} – ${to.toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' })}`;
};
/** Active agreements whose next billing period has started, with no invoice raised in it. The team raises them; nothing is sent by itself. */
export async function invoicesDue(orgId: string, today = new Date().toISOString().slice(0, 10)) {
  const ags = await query(`SELECT a.id, a.title, a.start_date, a.end_date, a.students, a.rate_paise, a.billing, a.partner_id, p.name AS school,
      (SELECT MAX(issued_on) FROM partner_invoices i WHERE i.agreement_id = a.id AND i.status <> 'void') AS last_issued, (SELECT COUNT(*) FROM partner_invoices i WHERE i.agreement_id = a.id AND i.status <> 'void') AS n
    FROM partner_agreements a JOIN demo_partners p ON p.id = a.partner_id WHERE a.org_id = $1 AND a.status = 'active' AND a.start_date <= $2 AND a.end_date >= $2 AND a.rate_paise > 0`, [orgId, today]);
  const out = [];
  for (const a of ags) {
    const step = MONTHS[a.billing] ?? 1; const start = d10(a.start_date);
    // the period containing today
    let from = start; while (addMonths(from, step) <= today) from = addMonths(from, step);
    const periodsSoFar = Math.round((Number(from.slice(0, 4)) * 12 + Number(from.slice(5, 7)) - (Number(start.slice(0, 4)) * 12 + Number(start.slice(5, 7)))) / step) + 1;
    if (Number(a.n) >= periodsSoFar) continue;
    if (a.last_issued && d10(a.last_issued) >= from) continue;
    const taxable = Number(a.students) * Number(a.rate_paise); const gst = await gstFor(orgId, a.partner_id, taxable);
    out.push({ agreement_id: a.id, school: a.school, title: a.title, billing: a.billing, period_label: labelFor(from, a.billing), period_from: from, students: Number(a.students),
      amount: money(gst ? gst.total : taxable), taxable: money(taxable), invoices_raised: Number(a.n), periods_so_far: periodsSoFar, suggested_due: new Date(Date.parse(`${today}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10) });
  }
  return out;
}
partnerBilling.get('/partner-invoices/due', read, wrap(async (req, res) => ok(res, await invoicesDue(orgIdOf(req)))));

// ------------------------------------------------------------------ renewal reminders (60, 30 and 7 days before the end)
export async function renewalRemindersOnce() {
  const ags = await query(`SELECT a.id, a.org_id, a.title, a.end_date, a.renewal_stage, DATEDIFF(a.end_date, CURDATE()) AS days_left, p.name AS school FROM partner_agreements a JOIN demo_partners p ON p.id = a.partner_id
    WHERE a.status = 'active' AND a.end_date >= CURDATE() AND DATEDIFF(a.end_date, CURDATE()) <= 60`);
  let sent = 0;
  for (const a of ags) {
    const left = Number(a.days_left); const stage = left <= 7 ? 7 : left <= 30 ? 30 : 60;
    if (a.renewal_stage != null && Number(a.renewal_stage) <= stage) continue;
    const who = (await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'partner:manage' WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL`, [a.org_id])).map((r: any) => r.id);
    if (who.length) await tx((db) => notifyUsers(db, { orgId: a.org_id, userIds: who, kind: 'partner.renewal', title: `🔁 ${a.school}: agreement ends in ${left} day${left === 1 ? '' : 's'}`, body: `"${a.title}" ends on ${d10(a.end_date)}. Talk to the school and renew it from Operations → Schools.`, link: '/ops' }));
    await exec(`UPDATE partner_agreements SET renewal_stage = $2 WHERE id = $1`, [a.id, stage]); sent++;
  }
  return sent;
}
