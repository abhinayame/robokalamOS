import { Router, type Request, type Response } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { orgIdOf, requireOrg, requirePerm, requireSuperAdmin } from '../../middleware/auth.js';
import { limit } from '../../middleware/limits.js';
import { razorpaySigned } from '../engage/shop/gateways.js';
import { onSubscriptionStatus, runDunningOnce } from './dunning.js';
import { METRICS, METRIC_LABEL, MONTHLY, planColumn, planOf, plans, snapshotUsageOnce, subscriptionOf, usageAll, usageOf } from './plans.js';

/**
 * Phase 44: Robokalam OS's own subscription billing. An organization pays Robokalam for its plan through Razorpay Subscriptions, on a
 * Razorpay account kept only for this (SAAS_RAZORPAY_*), separate from any school's fee collection. WhatsApp conversation charges are
 * not part of it: Meta bills those to the organization's own WhatsApp Business Account. A plan changes only when Razorpay confirms it
 * (its signed webhook, or reading the subscription back from its API); an invoice is made only for a payment Razorpay reports as made.
 */
export const billingRouter = Router();       // /api/billing
export const platformRouter = Router();      // /api/platform (super admin)
export const billingHooks = Router();        // /api/webhooks/billing/razorpay

const read = requirePerm('billing:read'); const manage = requirePerm('billing:manage');
billingRouter.use(requireOrg);
platformRouter.use(requireSuperAdmin);

// ------------------------------------------------------------------ Razorpay Subscriptions
export const saasConfigured = () => !!(env.SAAS_RAZORPAY_KEY_ID && env.SAAS_RAZORPAY_KEY_SECRET);
async function rzp(method: string, path: string, body?: unknown) {
  if (!saasConfigured()) throw conflict('Online payment for plans is not set up on this server yet (SAAS_RAZORPAY_KEY_ID / SAAS_RAZORPAY_KEY_SECRET).', 'BILLING_NOT_CONFIGURED');
  const auth = `Basic ${Buffer.from(`${env.SAAS_RAZORPAY_KEY_ID}:${env.SAAS_RAZORPAY_KEY_SECRET}`).toString('base64')}`;
  let res: globalThis.Response;
  try { res = await fetch(new URL(path, env.RAZORPAY_BASE_URL).toString(), { method, headers: { Authorization: auth, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) }); }
  catch { throw new AppError(502, 'RAZORPAY_UNREACHABLE', 'Could not reach Razorpay. Try again in a minute.'); }
  const json: any = await res.json().catch(() => null);
  if (!res.ok) throw new AppError(502, 'RAZORPAY_ERROR', `Razorpay: ${String(json?.error?.description ?? res.status).replace(String(env.SAAS_RAZORPAY_KEY_SECRET), '[redacted]').slice(0, 200)}`);
  return json;
}
const RZP_STATUS: Record<string, string> = { active: 'active', pending: 'past_due', halted: 'halted', paused: 'halted', cancelled: 'cancelled', completed: 'expired', expired: 'expired' };
const unix = (v: unknown) => (v ? new Date(Number(v) * 1000) : null);
async function planForRzp(planId: string | null | undefined) {
  if (!planId) return null;
  const p = await queryOne(`SELECT code, rzp_plan_monthly, rzp_plan_yearly FROM saas_plans WHERE rzp_plan_monthly = $1 OR rzp_plan_yearly = $1`, [planId]);
  return p ? { code: p.code as string, cycle: p.rzp_plan_monthly === planId ? 'monthly' : 'yearly' } : null;
}
const event = (orgId: string, kind: string, detail: string) => exec(`INSERT INTO saas_events (org_id, kind, detail) VALUES ($1,$2,$3)`, [orgId, kind, detail.slice(0, 500)]);

/** Apply what Razorpay says about a subscription (from its signed webhook or its API). Only our own stored subscription id is trusted. */
export async function applySubscription(e: any, source: string) {
  const s = await queryOne(`SELECT * FROM org_subscriptions WHERE rzp_subscription_id = $1`, [String(e?.id ?? '')]); if (!s) return 'unmatched';
  const status = RZP_STATUS[String(e.status)]; const mapped = await planForRzp(e.plan_id);
  await exec(`UPDATE org_subscriptions SET rzp_status = $2 WHERE org_id = $1`, [s.org_id, String(e.status).slice(0, 20)]);
  if (!status) return 'noted';                       // created / authenticated: still waiting for the first payment
  if (status === 'active' && mapped) {
    await exec(`UPDATE org_subscriptions SET plan_code = $2, billing_cycle = $3, status = 'active', current_start = COALESCE($4, current_start), current_end = COALESCE($5, current_end), trial_ends_at = NULL, manual = FALSE,
        pending_plan = IF(pending_plan = $2, NULL, pending_plan), pending_cycle = IF(pending_plan IS NULL OR pending_plan = $2, NULL, pending_cycle), checkout_url = NULL WHERE org_id = $1`, [s.org_id, mapped.code, mapped.cycle, unix(e.current_start), unix(e.current_end)]);
    if (s.plan_code !== mapped.code || s.status !== 'active') await event(s.org_id, 'plan_active', `${mapped.code} (${mapped.cycle}) confirmed by Razorpay (${source})`);
    await onSubscriptionStatus(s.org_id, s.status, 'active').catch((err) => logger.warn({ err }, 'dunning end failed'));
    return 'active';
  }
  await exec(`UPDATE org_subscriptions SET status = $2, current_end = COALESCE($3, current_end), checkout_url = IF($2 IN ('cancelled','expired'), NULL, checkout_url) WHERE org_id = $1`, [s.org_id, status, unix(e.current_end) ?? unix(e.end_at)]);
  if (s.status !== status) await event(s.org_id, `status_${status}`, `Razorpay reports the subscription as ${e.status} (${source})`);
  await onSubscriptionStatus(s.org_id, s.status, status).catch((err) => logger.warn({ err }, 'dunning start failed'));
  return status;
}

/** An invoice for one payment Razorpay collected (idempotent on the payment id). The price paid includes GST. */
export async function recordInvoice(orgId: string, p: { paymentId: string; rzpInvoiceId?: string | null; amountPaise: number; paidAt: Date; planCode: string; cycle: string | null; start: Date | null; end: Date | null }) {
  if (await queryOne(`SELECT id FROM saas_invoices WHERE rzp_payment_id = $1`, [p.paymentId])) return null;
  return tx(async (db) => {
    const st = await queryOne(`SELECT * FROM saas_settings WHERE id = 1 FOR UPDATE`, [], db);
    const sub = await queryOne(`SELECT o.name, s.billing_name, s.billing_email, s.billing_gstin, s.billing_address FROM organizations o LEFT JOIN org_subscriptions s ON s.org_id = o.id WHERE o.id = $1`, [orgId], db);
    const total = p.amountPaise / 100; const pct = Number(st.gst_percent); const amount = Math.round((total / (1 + pct / 100)) * 100) / 100; const tax = Math.round((total - amount) * 100) / 100;
    const number = `${st.invoice_prefix}-${p.paidAt.getUTCFullYear()}-${String(st.next_invoice_no).padStart(5, '0')}`; const id = newId();
    await exec(`UPDATE saas_settings SET next_invoice_no = next_invoice_no + 1 WHERE id = 1`, [], db);
    await exec(`INSERT INTO saas_invoices (id, org_id, number, plan_code, billing_cycle, period_start, period_end, amount, tax_percent, tax, total, rzp_payment_id, rzp_invoice_id, paid_at, buyer, seller)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`, [id, orgId, number, p.planCode, p.cycle, p.start, p.end, amount.toFixed(2), pct.toFixed(2), tax.toFixed(2), total.toFixed(2), p.paymentId, p.rzpInvoiceId ?? null, p.paidAt,
      JSON.stringify({ name: sub?.billing_name || sub?.name, email: sub?.billing_email ?? null, gstin: sub?.billing_gstin ?? null, address: sub?.billing_address ?? null }),
      JSON.stringify({ name: st.seller_name, gstin: st.seller_gstin, address: st.seller_address, sac: st.sac_code })], db);
    await exec(`INSERT INTO saas_events (org_id, kind, detail) VALUES ($1, 'invoice', $2)`, [orgId, `${number}: ₹${total.toFixed(2)} paid (Razorpay ${p.paymentId})`], db);
    return id;
  });
}

billingHooks.post('/billing/razorpay', async (req: Request, res: Response) => {
  try {
    if (!razorpaySigned((req as any).rawBody, req.get('x-razorpay-signature'), env.SAAS_RAZORPAY_WEBHOOK_SECRET ?? null)) return void res.status(400).json({ ok: false });
    const b = req.body ?? {}; const sub = b.payload?.subscription?.entity; const pay = b.payload?.payment?.entity;
    if (!sub?.id) return void res.json({ ok: true, data: 'ignored' });
    const outcome = await applySubscription(sub, `webhook ${b.event}`);
    if (b.event === 'subscription.charged' && pay?.id && pay.status === 'captured' && outcome !== 'unmatched') {
      const s = await queryOne(`SELECT org_id, plan_code, billing_cycle FROM org_subscriptions WHERE rzp_subscription_id = $1`, [String(sub.id)]);
      const mapped = await planForRzp(sub.plan_id);
      await recordInvoice(s.org_id, { paymentId: String(pay.id), rzpInvoiceId: pay.invoice_id ?? null, amountPaise: Number(pay.amount), paidAt: unix(pay.created_at) ?? new Date(), planCode: mapped?.code ?? s.plan_code, cycle: mapped?.cycle ?? s.billing_cycle, start: unix(sub.current_start), end: unix(sub.current_end) });
    }
    res.json({ ok: true, data: outcome });
  } catch (e) { logger.error({ err: e }, 'billing webhook failed'); res.status(500).json({ ok: false }); }
});

// ------------------------------------------------------------------ the organization's billing page
const shapeSub = (s: any) => s.legacy ? { legacy: true, plan_code: null, status: 'active' } : {
  legacy: false, plan_code: s.plan_code, status: s.status, billing_cycle: s.billing_cycle, trial_ends_at: s.trial_ends_at, current_start: s.current_start, current_end: s.current_end,
  pending_plan: s.pending_plan, pending_cycle: s.pending_cycle, checkout_url: s.checkout_url, cancel_at_period_end: s.cancel_at_period_end, manual: s.manual, has_razorpay: !!s.rzp_subscription_id, rzp_status: s.rzp_status,
  billing_name: s.billing_name, billing_email: s.billing_email, billing_gstin: s.billing_gstin, billing_address: s.billing_address };
billingRouter.get('/', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const month = new Date(); month.setUTCDate(1); month.setUTCHours(0, 0, 0, 0);
  // independent reads, run together (this page is opened often; see docs/LOAD-TEST.md)
  const [s, usage, st, meta, rc, history, allPlans, invoices, events] = await Promise.all([
    subscriptionOf(orgId) as Promise<any>, usageAll(orgId), queryOne(`SELECT gst_percent FROM saas_settings WHERE id = 1`),
    query(`SELECT est_currency AS currency, SUM(est_cost) AS amount, COUNT(*) AS campaigns FROM wa_campaigns WHERE org_id = $1 AND launched_at >= $2 AND est_cost IS NOT NULL GROUP BY est_currency`, [orgId, month]),
    queryOne(`SELECT COUNT(*) AS n FROM wa_rate_cards WHERE org_id = $1`, [orgId]),
    query(`SELECT period, metric, value FROM usage_snapshots WHERE org_id = $1 AND period >= DATE_FORMAT(DATE_SUB(NOW(), INTERVAL 6 MONTH), '%Y-%m') ORDER BY period`, [orgId]),
    plans(),
    query(`SELECT id, number, plan_code, billing_cycle, period_start, period_end, amount, tax, total, currency, status, paid_at FROM saas_invoices WHERE org_id = $1 ORDER BY created_at DESC LIMIT 50`, [orgId]),
    query(`SELECT kind, detail, at FROM saas_events WHERE org_id = $1 ORDER BY id DESC LIMIT 20`, [orgId]),
  ]);
  const plan = s.legacy ? null : allPlans.find((p) => p.code === s.plan_code) ?? null; const rateCards = Number(rc?.n ?? 0);
  ok(res, {
    subscription: shapeSub(s), plan, gst_percent: Number(st?.gst_percent ?? 18), online_payment: saasConfigured(),
    usage: METRICS.map((m) => ({ metric: m, label: METRIC_LABEL[m], used: usage[m], limit: plan ? plan.limits[m] : null, monthly: MONTHLY.includes(m) })),
    plans: allPlans.filter((p) => p.active && p.public).map((p) => ({ ...p, buy_monthly: !!p.rzp_plan_monthly && saasConfigured(), buy_yearly: !!p.rzp_plan_yearly && saasConfigured() })),
    invoices, events,
    history: history.map((h: any) => ({ ...h, value: Number(h.value) })),
    meta_charges: { estimate: meta.map((m: any) => ({ currency: m.currency, amount: Number(m.amount), campaigns: Number(m.campaigns) })), rate_card_entries: rateCards,
      note: 'Meta bills WhatsApp conversation charges directly to your WhatsApp Business Account. They are not part of your Robokalam OS plan or invoices. The figure is an estimate for campaigns launched this month, from your own rate card.' },
  });
}));
const details = z.object({ billing_name: z.string().trim().min(2).max(160), billing_email: z.string().trim().toLowerCase().email().max(190).nullish(),
  billing_gstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'That is not a valid GSTIN (15 characters).').nullish().or(z.literal('')), billing_address: z.string().trim().max(400).nullish() });
async function ensureRow(orgId: string) {
  if (await queryOne(`SELECT 1 AS x FROM org_subscriptions WHERE org_id = $1`, [orgId])) return;
  // An organization from before plans: it keeps no limits until a plan is confirmed; we only need a row to hold details and the Razorpay id.
  await exec(`INSERT INTO org_subscriptions (org_id, plan_code, status, manual, notes) VALUES ($1, 'enterprise', 'active', TRUE, 'Existing organization (before plans)')`, [orgId]);
}
billingRouter.put('/details', manage, wrap(async (req, res) => {
  const b = parse(details, req.body); const orgId = orgIdOf(req); await ensureRow(orgId);
  await exec(`UPDATE org_subscriptions SET billing_name = $2, billing_email = $3, billing_gstin = $4, billing_address = $5 WHERE org_id = $1`, [orgId, b.billing_name, b.billing_email || null, b.billing_gstin || null, b.billing_address || null]);
  await audit({ orgId, actor: req.user, action: 'billing.details_updated', entityType: 'org_subscription', entityId: orgId, req });
  ok(res, { saved: true });
}));
billingRouter.post('/subscribe', manage, limit('billing', 10), wrap(async (req, res) => {
  const b = parse(z.object({ plan: z.string().min(2).max(20), cycle: z.enum(['monthly', 'yearly']) }), req.body); const orgId = orgIdOf(req);
  const p = await planOf(b.plan); if (!p || !p.active || !p.public) throw notFound('Plan');
  const rzpPlan = b.cycle === 'monthly' ? p.rzp_plan_monthly : p.rzp_plan_yearly;
  if (!rzpPlan) throw conflict(`The ${p.name} plan can't be bought online ${b.cycle === 'monthly' ? 'monthly' : 'yearly'} yet. Contact Robokalam.`, 'NOT_PURCHASABLE');
  await ensureRow(orgId); const s = await queryOne(`SELECT * FROM org_subscriptions WHERE org_id = $1`, [orgId]);
  const u = await usageAll(orgId); const over = METRICS.filter((m) => !MONTHLY.includes(m) && p.limits[m] != null && u[m] > p.limits[m]!);
  if (over.length) throw conflict(`You use more than the ${p.name} plan allows: ${over.map((m) => `${METRIC_LABEL[m].toLowerCase()} ${u[m]} of ${p.limits[m]}`).join(', ')}. Remove some first or choose a bigger plan.`, 'OVER_LIMIT', { over });
  if (s.rzp_subscription_id && ['active', 'past_due'].includes(s.status) && ['active', 'pending'].includes(String(s.rzp_status))) {
    // change plan on the running subscription from the next billing cycle (Razorpay charges the new plan then)
    await rzp('PATCH', `/v1/subscriptions/${encodeURIComponent(s.rzp_subscription_id)}`, { plan_id: rzpPlan, quantity: 1, schedule_change_at: 'cycle_end' });
    await exec(`UPDATE org_subscriptions SET pending_plan = $2, pending_cycle = $3 WHERE org_id = $1`, [orgId, p.code, b.cycle]);
    await event(orgId, 'plan_change_scheduled', `${p.name} (${b.cycle}) from the next billing date`);
    await audit({ orgId, actor: req.user, action: 'billing.plan_change_scheduled', entityType: 'org_subscription', entityId: orgId, next: { plan: p.code, cycle: b.cycle }, req });
    return ok(res, { scheduled: true, from: s.current_end });
  }
  const sub = await rzp('POST', '/v1/subscriptions', { plan_id: rzpPlan, total_count: b.cycle === 'monthly' ? 120 : 10, quantity: 1, customer_notify: 1, notes: { org_id: orgId, plan: p.code, cycle: b.cycle } });
  if (!sub?.id || !sub?.short_url) throw new AppError(502, 'RAZORPAY_ERROR', 'Razorpay did not return a payment page.');
  await exec(`UPDATE org_subscriptions SET rzp_subscription_id = $2, rzp_status = $3, checkout_url = $4, pending_plan = $5, pending_cycle = $6, cancel_at_period_end = FALSE WHERE org_id = $1`, [orgId, sub.id, String(sub.status ?? 'created'), sub.short_url, p.code, b.cycle]);
  await event(orgId, 'checkout_started', `${p.name} (${b.cycle}): waiting for the first payment on Razorpay`);
  await audit({ orgId, actor: req.user, action: 'billing.checkout_started', entityType: 'org_subscription', entityId: orgId, next: { plan: p.code, cycle: b.cycle }, req });
  ok(res, { checkout_url: sub.short_url });
}));
billingRouter.post('/cancel', manage, limit('billing', 10), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await queryOne(`SELECT * FROM org_subscriptions WHERE org_id = $1`, [orgId]);
  if (!s?.rzp_subscription_id || !['active', 'past_due', 'halted'].includes(s.status)) throw conflict('There is no paid subscription to cancel.', 'NOTHING_TO_CANCEL');
  await rzp('POST', `/v1/subscriptions/${encodeURIComponent(s.rzp_subscription_id)}/cancel`, { cancel_at_cycle_end: 1 });
  await exec(`UPDATE org_subscriptions SET cancel_at_period_end = TRUE WHERE org_id = $1`, [orgId]);
  await event(orgId, 'cancel_requested', 'Cancels at the end of the paid period');
  await audit({ orgId, actor: req.user, action: 'billing.cancel_requested', entityType: 'org_subscription', entityId: orgId, req });
  ok(res, { cancel_at_period_end: true, until: s.current_end });
}));
/** Ask Razorpay for the subscription and its paid invoices now (in case a webhook was missed). */
export async function refreshFromRazorpay(orgId: string) {
  const s = await queryOne(`SELECT * FROM org_subscriptions WHERE org_id = $1`, [orgId]); if (!s?.rzp_subscription_id) return { status: s?.status ?? null, invoices_added: 0 };
  const sub = await rzp('GET', `/v1/subscriptions/${encodeURIComponent(s.rzp_subscription_id)}`); const outcome = await applySubscription(sub, 'API check');
  const inv = await rzp('GET', `/v1/invoices?subscription_id=${encodeURIComponent(s.rzp_subscription_id)}&count=50`); let added = 0;
  const mapped = await planForRzp(sub.plan_id);
  for (const i of (Array.isArray(inv?.items) ? inv.items : []).filter((x: any) => x.status === 'paid' && x.payment_id)) {
    if (await recordInvoice(orgId, { paymentId: String(i.payment_id), rzpInvoiceId: i.id ?? null, amountPaise: Number(i.amount_paid ?? i.amount), paidAt: unix(i.paid_at) ?? new Date(), planCode: mapped?.code ?? s.plan_code, cycle: mapped?.cycle ?? s.billing_cycle, start: unix(i.billing_start), end: unix(i.billing_end) })) added++;
  }
  return { status: outcome, invoices_added: added };
}
billingRouter.post('/refresh', manage, limit('billing', 20), wrap(async (req, res) => ok(res, await refreshFromRazorpay(orgIdOf(req)))));

// ------------------------------------------------------------------ invoice PDF
const rs = (n: unknown) => `Rs ${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const j = (v: unknown) => { if (v == null) return {}; if (typeof v !== 'string') return v as any; try { return JSON.parse(v); } catch { return {}; } };
export function invoicePdf(i: any): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Invoice ${i.number}` } }); const parts: Buffer[] = [];
    doc.on('data', (b) => parts.push(b)); doc.on('end', () => resolve(Buffer.concat(parts))); doc.on('error', reject);
    const seller = j(i.seller); const buyer = j(i.buyer); const d = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : '—');
    doc.font('Helvetica-Bold').fontSize(18).text('Tax invoice', { align: 'right' }).fontSize(10).font('Helvetica').text(`${i.number}`, { align: 'right' }).text(`Paid on ${d(i.paid_at)}`, { align: 'right' });
    doc.moveDown(1).font('Helvetica-Bold').text(seller.name || 'Robokalam OS').font('Helvetica');
    if (seller.address) doc.text(seller.address); if (seller.gstin) doc.text(`GSTIN: ${seller.gstin}`);
    doc.moveDown(1).font('Helvetica-Bold').text('Billed to').font('Helvetica').text(buyer.name ?? '');
    if (buyer.address) doc.text(buyer.address); if (buyer.gstin) doc.text(`GSTIN: ${buyer.gstin}`); if (buyer.email) doc.text(buyer.email);
    doc.moveDown(1.2); const y = doc.y; const row = (a: string, b: string, bold = false) => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(a, 50, doc.y, { continued: false, width: 330 }); doc.moveUp().text(b, 380, doc.y, { width: 165, align: 'right' }); };
    doc.moveTo(50, y).lineTo(545, y).strokeColor('#ccc').stroke(); doc.moveDown(0.4);
    row(`Robokalam OS — ${i.plan_name ?? i.plan_code} plan${i.billing_cycle ? ` (${i.billing_cycle})` : ''}${seller.sac ? `, SAC ${seller.sac}` : ''}\nPeriod ${d(i.period_start)} to ${d(i.period_end)}`, rs(i.amount));
    doc.moveDown(0.6); row(`GST ${Number(i.tax_percent)}%`, rs(i.tax)); doc.moveDown(0.6); row('Total paid', rs(i.total), true);
    doc.moveDown(0.4).moveTo(50, doc.y).lineTo(545, doc.y).stroke();
    doc.moveDown(1).fontSize(9).fillColor('#555').font('Helvetica').text(`Paid through Razorpay (payment ${i.rzp_payment_id ?? '—'}).`, 50)
      .text('WhatsApp conversation charges are billed by Meta directly to your WhatsApp Business Account and are not part of this invoice.')
      .text(Number(i.tax) > 0 ? 'Prices include GST at the rate shown. CGST/SGST or IGST applies according to the place of supply.' : '');
    doc.end();
  });
}
billingRouter.get('/invoices/:id/pdf', read, wrap(async (req, res) => {
  const i = await queryOne(`SELECT i.*, p.name AS plan_name FROM saas_invoices i LEFT JOIN saas_plans p ON p.code = i.plan_code WHERE i.id = $1 AND i.org_id = $2`, [parse(z.string().uuid(), req.params.id), orgIdOf(req)]); if (!i) throw notFound('Invoice');
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `attachment; filename="${i.number}.pdf"`); res.send(await invoicePdf(i));
}));

// ------------------------------------------------------------------ platform owner: plans, settings, every organization's subscription
const lim = z.number().int().min(0).max(100_000_000).nullable();
const limitsSchema = z.object({ staff_users: lim, wa_numbers: lim, contacts: lim, campaign_messages: lim, ai_answers: lim, workflows: lim, api_keys: lim });
const planBody = z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(300).nullish(), price_monthly: z.number().min(0).max(10_000_000).nullable(), price_yearly: z.number().min(0).max(100_000_000).nullable(),
  rzp_plan_monthly: z.string().trim().regex(/^plan_[A-Za-z0-9]{6,30}$/, 'A Razorpay plan id looks like plan_XXXXXXXX.').nullish().or(z.literal('')), rzp_plan_yearly: z.string().trim().regex(/^plan_[A-Za-z0-9]{6,30}$/, 'A Razorpay plan id looks like plan_XXXXXXXX.').nullish().or(z.literal('')),
  limits: limitsSchema, public: z.boolean(), active: z.boolean() });
platformRouter.get('/plans', wrap(async (_req, res) => ok(res, { plans: await plans(), settings: await queryOne(`SELECT * FROM saas_settings WHERE id = 1`), online_payment: saasConfigured(),
  webhook_url: `${appUrl()}/api/webhooks/billing/razorpay`, webhook_configured: !!env.SAAS_RAZORPAY_WEBHOOK_SECRET })));
platformRouter.put('/plans/:code', wrap(async (req, res) => {
  const code = String(req.params.code); const cur = await planOf(code); if (!cur) throw notFound('Plan'); const b = parse(planBody, req.body);
  if (code === 'trial' && (b.rzp_plan_monthly || b.rzp_plan_yearly)) throw badRequest('The trial is free and cannot be bought.');
  await exec(`UPDATE saas_plans SET name = $2, description = $3, price_monthly = $4, price_yearly = $5, rzp_plan_monthly = $6, rzp_plan_yearly = $7, public = $8, active = $9, ${METRICS.map((m, k) => `${planColumn(m)} = $${10 + k}`).join(', ')} WHERE code = $1`,
    [code, b.name, b.description || null, b.price_monthly, b.price_yearly, b.rzp_plan_monthly || null, b.rzp_plan_yearly || null, b.public, b.active, ...METRICS.map((m) => b.limits[m])]);
  await audit({ orgId: null, actor: req.user, action: 'platform.plan_updated', entityType: 'saas_plan', entityId: code, previous: { prices: [cur.price_monthly, cur.price_yearly], limits: cur.limits }, next: { prices: [b.price_monthly, b.price_yearly], limits: b.limits }, req });
  ok(res, await planOf(code));
}));
const settingsBody = z.object({ trial_days: z.number().int().min(1).max(90), trial_on_create: z.boolean(), gst_percent: z.number().min(0).max(40), seller_name: z.string().trim().max(160).nullish(),
  seller_gstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'That is not a valid GSTIN.').nullish().or(z.literal('')), seller_address: z.string().trim().max(400).nullish(),
  sac_code: z.string().trim().regex(/^\d{4,8}$/).nullish().or(z.literal('')), invoice_prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/), alert_emails: z.string().trim().max(500).nullish() });
platformRouter.put('/settings', wrap(async (req, res) => {
  const b = parse(settingsBody, req.body);
  const emails = (b.alert_emails ?? '').split(/[,\s]+/).filter(Boolean); const { validEmail } = await import('../email/outbox.js'); const bad = emails.filter((e) => !validEmail(e)); if (bad.length) throw badRequest(`Not an e-mail address: ${bad.join(', ')}`);
  await exec(`UPDATE saas_settings SET trial_days = $1, trial_on_create = $2, gst_percent = $3, seller_name = $4, seller_gstin = $5, seller_address = $6, sac_code = $7, invoice_prefix = $8, alert_emails = $9 WHERE id = 1`,
    [b.trial_days, b.trial_on_create, b.gst_percent, b.seller_name || null, b.seller_gstin || null, b.seller_address || null, b.sac_code || null, b.invoice_prefix, emails.join(', ') || null]);
  await audit({ orgId: null, actor: req.user, action: 'platform.billing_settings_updated', entityType: 'saas_settings', entityId: '1', next: { ...b, alert_emails: emails.length }, req });
  ok(res, { saved: true });
}));
platformRouter.get('/subscriptions', wrap(async (_req, res) => {
  const rows = await query(`SELECT o.id AS org_id, o.name, o.slug, o.status AS org_status, s.plan_code, s.status, s.billing_cycle, s.trial_ends_at, s.current_end, s.manual, s.cancel_at_period_end, s.rzp_subscription_id IS NOT NULL AS has_razorpay,
      (SELECT COALESCE(SUM(total), 0) FROM saas_invoices i WHERE i.org_id = o.id AND i.status = 'paid') AS paid_total
      FROM organizations o LEFT JOIN org_subscriptions s ON s.org_id = o.id WHERE o.deleted_at IS NULL ORDER BY o.name LIMIT 500`);
  const out = [];
  for (const r of rows as any[]) {
    const s: any = await subscriptionOf(r.org_id); const p = s.legacy ? null : await planOf(s.plan_code);
    const usage: Record<string, { used: number; limit: number | null }> = {};
    for (const m of ['staff_users', 'contacts', 'campaign_messages'] as const) usage[m] = { used: await usageOf(r.org_id, m), limit: p?.limits[m] ?? null };
    out.push({ ...r, status: s.legacy ? 'legacy' : s.status, manual: !!r.manual, has_razorpay: !!r.has_razorpay, cancel_at_period_end: !!r.cancel_at_period_end, paid_total: Number(r.paid_total), usage });
  }
  ok(res, out);
}));
platformRouter.put('/subscriptions/:orgId', wrap(async (req, res) => {
  const orgId = parse(z.string().uuid(), req.params.orgId); const b = parse(z.object({ plan_code: z.string().min(2).max(20), status: z.enum(['trialing', 'active', 'past_due', 'halted', 'cancelled', 'expired']),
    trial_ends_at: z.coerce.date().nullish(), current_end: z.coerce.date().nullish(), notes: z.string().trim().max(500).nullish() }), req.body);
  if (!(await queryOne(`SELECT 1 AS x FROM organizations WHERE id = $1 AND deleted_at IS NULL`, [orgId]))) throw notFound('Organization');
  if (!(await planOf(b.plan_code))) throw notFound('Plan');
  if (b.status === 'trialing' && !b.trial_ends_at) throw badRequest('Set when the trial ends.');
  const prev = await queryOne(`SELECT plan_code, status FROM org_subscriptions WHERE org_id = $1`, [orgId]);
  await exec(`INSERT INTO org_subscriptions (org_id, plan_code, status, trial_ends_at, current_end, manual, notes) VALUES ($1,$2,$3,$4,$5,TRUE,$6)
    ON DUPLICATE KEY UPDATE plan_code = VALUES(plan_code), status = VALUES(status), trial_ends_at = VALUES(trial_ends_at), current_end = COALESCE(VALUES(current_end), current_end), manual = TRUE, notes = VALUES(notes)`,
    [orgId, b.plan_code, b.status, b.trial_ends_at ?? null, b.current_end ?? null, b.notes ?? null]);
  await event(orgId, 'set_by_platform', `${b.plan_code}, ${b.status}${b.notes ? `: ${b.notes}` : ''}`);
  await audit({ orgId, actor: req.user, action: 'platform.subscription_set', entityType: 'org_subscription', entityId: orgId, previous: prev ?? null, next: { plan: b.plan_code, status: b.status }, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ hourly worker: usage history
let timer: NodeJS.Timeout | null = null;
export function startBillingWorker() {
  if (timer) return;
  const run = () => { void snapshotUsageOnce().then(() => runDunningOnce()).then(async () => (await import('../system/ops.js')).beat('billing', 'usage snapshot, payment reminders')).catch((e) => logger.warn({ err: e }, 'billing worker')); };
  timer = setInterval(run, 3600_000); timer.unref?.(); setTimeout(run, 30_000).unref?.();
}
export function stopBillingWorker() { if (timer) clearInterval(timer); timer = null; }
