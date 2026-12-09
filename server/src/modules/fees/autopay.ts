import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { fromPaise, rupees, toPaise } from './money.js';
import { getPaymentProvider, isConfigured } from './razorpay.js';
import { applyPayment } from './service.js';

/**
 * Fee autopay through Razorpay Subscriptions (UPI AutoPay, card or bank e-mandate). Staff set the amount and how often; the parent
 * approves the mandate once on Razorpay's page. Money is recorded only when Razorpay's signed webhook says a charge was captured
 * (subscription.charged), through the same applyPayment as every other payment: oldest dues first, receipt, idempotent on the
 * provider's payment id. Nothing here marks anything paid on its own.
 */
export const autopayRouter = Router();
const LIVE = ['created', 'authenticated', 'active', 'paused', 'halted'];

const shape = (r: any) => ({
  id: r.id, learner_id: r.learner_id, learner_name: r.learner_name ?? undefined, amount: fromPaise(Number(r.amount_paise)), period: r.period, total_count: Number(r.total_count),
  charged_count: Number(r.charged_count), status: r.status, short_url: LIVE.includes(r.status) && r.status === 'created' ? r.short_url : null, last_charged_at: r.last_charged_at,
  last_error: r.last_error, cancelled_at: r.cancelled_at, created_at: r.created_at,
});

async function learnerVisible(req: any, id: string) { const { visibleLearner } = await import('./routes.js'); return visibleLearner(req, id); }

autopayRouter.get('/autopay', requireAnyPerm('fee:read', 'portal:parent', 'portal:learner'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const learnerId = req.query.learner_id ? parse(uuid, req.query.learner_id) : null;
  if (learnerId) await learnerVisible(req, learnerId);
  else if (!req.user!.permissions.has('fee:read')) throw badRequest('Choose a learner.');
  const rows = await query(`SELECT a.*, l.full_name AS learner_name FROM fee_autopay a JOIN learners l ON l.id = a.learner_id WHERE a.org_id = $1 ${learnerId ? 'AND a.learner_id = $2' : ''}
      ORDER BY FIELD(a.status, 'active','authenticated','created','halted','paused') DESC, a.created_at DESC LIMIT 300`, learnerId ? [orgId, learnerId] : [orgId]);
  ok(res, { configured: isConfigured(), items: rows.map(shape) });
}));

autopayRouter.post('/autopay', limit('paylink', 20), requirePerm('fee:manage'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const b = parse(z.object({
    learner_id: uuid,
    amount: z.number({ message: 'Enter an amount.' }).positive('Enter an amount greater than zero.').max(500_000, 'That amount is too large for autopay.'),
    period: z.enum(['weekly', 'monthly', 'yearly']).default('monthly'),
    total_count: z.number().int().min(1, 'At least 1 payment.').max(60, 'At most 60 payments.').default(12),
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.').nullable().optional(),
    send_whatsapp: z.boolean().default(false),
  }), req.body);
  if (!isConfigured()) throw conflict('Online payments (Razorpay) are not set up yet, so autopay cannot start.', 'NOT_CONFIGURED');
  const provider = getPaymentProvider();
  if (!provider.createSubscription) throw conflict('This payment provider does not support autopay.', 'NOT_SUPPORTED');
  const l = await learnerVisible(req, b.learner_id);
  if (await queryOne(`SELECT 1 FROM fee_autopay WHERE org_id = $1 AND learner_id = $2 AND status IN ('created','authenticated','active','paused','halted')`, [orgId, b.learner_id]))
    throw conflict(`${l.full_name} already has autopay set up. Cancel it first to change the amount.`, 'AUTOPAY_EXISTS');
  const startAt = b.start_date ? new Date(`${b.start_date}T09:00:00+05:30`) : null;
  if (startAt && startAt.getTime() < Date.now() + 10 * 60_000) throw badRequest('The first charge date must be in the future.', [{ field: 'start_date', message: 'Choose a later date.' }]);
  const amountPaise = toPaise(b.amount);
  const id = newId();
  const r = await provider.createSubscription({ amountPaise, period: b.period, totalCount: b.total_count, name: `Fees — ${l.full_name}`.slice(0, 100), notes: { kind: 'fee_autopay', autopay_id: id, learner: String(l.learner_code ?? '') }, startAt });
  if (!r.ok) throw conflict(`Razorpay did not accept the autopay: ${r.message}`, 'PROVIDER_ERROR');
  await exec(`INSERT INTO fee_autopay (id, org_id, learner_id, provider_plan_id, provider_subscription_id, amount_paise, period, total_count, status, short_url, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'created',$9,$10)`, [id, orgId, b.learner_id, r.planId, r.id, amountPaise, b.period, b.total_count, r.shortUrl, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'fee.autopay_created', entityType: 'learner', entityId: b.learner_id, next: { amount: b.amount, period: b.period, total_count: b.total_count }, req });
  let whatsapp = false;
  if (b.send_whatsapp) whatsapp = await tellFamily(orgId, b.learner_id, `To pay ${l.full_name.split(/\s+/)[0]}'s fees automatically (${rupees(amountPaise)} ${b.period === 'weekly' ? 'every week' : b.period === 'yearly' ? 'every year' : 'every month'}), approve autopay once here: ${r.shortUrl}\nYou can cancel it any time by messaging us.`).catch(() => false);
  ok(res, { ...shape(await queryOne(`SELECT * FROM fee_autopay WHERE id = $1`, [id])), whatsapp_sent: whatsapp }, undefined, 201);
}));

autopayRouter.post('/autopay/:id/cancel', requireAnyPerm('fee:manage', 'portal:parent'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const a = await queryOne(`SELECT * FROM fee_autopay WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!a) throw notFound('Autopay');
  await learnerVisible(req, a.learner_id);              // a parent may cancel only their own child's mandate
  if (!LIVE.includes(a.status)) throw conflict('This autopay has already ended.', 'NOT_LIVE');
  const provider = getPaymentProvider();
  const done = a.provider_subscription_id && provider.cancelSubscription ? await provider.cancelSubscription(a.provider_subscription_id) : false;
  if (!done && a.status !== 'created') throw conflict('Razorpay could not cancel it right now. Please try again in a minute.', 'PROVIDER_ERROR');
  await exec(`UPDATE fee_autopay SET status = 'cancelled', cancelled_at = NOW(3) WHERE id = $1 AND status IN ('created','authenticated','active','paused','halted')`, [a.id]);
  await audit({ orgId, actor: req.user, action: 'fee.autopay_cancelled', entityType: 'learner', entityId: a.learner_id, req });
  ok(res, shape(await queryOne(`SELECT * FROM fee_autopay WHERE id = $1`, [a.id])));
}));

/** A WhatsApp message to the family, only while the 24-hour window is open for one of its numbers. */
async function tellFamily(orgId: string, learnerId: string, text: string) {
  const c = await queryOne(`SELECT c.phone FROM wa_contacts c WHERE c.org_id = $1 AND c.last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)
      AND c.phone IN (SELECT l.mobile FROM learners l WHERE l.id = $2 UNION SELECT pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $2)
      ORDER BY c.last_in_at DESC LIMIT 1`, [orgId, learnerId]);
  if (!c) return false;
  const { runWithCtx } = await import('../engage/context.js'); const { send } = await import('../bots/runtime.js');
  return (await runWithCtx({ orgId }, () => send(c.phone, { type: 'text', text }, { orgId }))).ok;
}

const methodOf = (m: unknown) => ({ upi: 'upi', card: 'card', netbanking: 'bank_transfer', emandate: 'bank_transfer', nach: 'bank_transfer' } as Record<string, string>)[String(m)] ?? 'online';
const STATUS_OF: Record<string, string> = {
  'subscription.authenticated': 'authenticated', 'subscription.activated': 'active', 'subscription.resumed': 'active', 'subscription.paused': 'paused',
  'subscription.pending': 'halted', 'subscription.halted': 'halted', 'subscription.cancelled': 'cancelled', 'subscription.completed': 'completed',
};

/**
 * Razorpay subscription.* webhooks for fee autopay (inside the webhook's transaction; the signature is already checked).
 * Returns null when the subscription is not a fee autopay, so other handlers (Robokalam's own plan billing) can take it.
 */
export async function applyAutopayEvent(db: Db, event: string, body: any): Promise<string | null> {
  const sub = body?.payload?.subscription?.entity; if (!sub?.id || !event.startsWith('subscription.')) return null;
  const a = await queryOne(`SELECT * FROM fee_autopay WHERE provider_subscription_id = $1 FOR UPDATE`, [String(sub.id)], db);
  if (!a) return null;
  if (event === 'subscription.charged') {
    const pay = body?.payload?.payment?.entity;
    if (!pay?.id || pay.status !== 'captured') return 'autopay_not_captured';
    const amountPaise = Number(pay.amount) || 0; if (amountPaise <= 0) return 'autopay_no_amount';
    const r = await applyPayment(db, a.org_id, { learnerId: a.learner_id, amountPaise, method: methodOf(pay.method) as any, provider: 'razorpay', providerPaymentId: String(pay.id),
      paidAt: pay.created_at ? new Date(Number(pay.created_at) * 1000) : new Date(), note: 'Autopay', reference: String(sub.id), allowCredit: true, recordedBy: null });
    if (!r.duplicate) await exec(`UPDATE fee_autopay SET charged_count = charged_count + 1, last_charged_at = NOW(3), last_error = NULL, status = IF(status IN ('created','authenticated','halted'), 'active', status) WHERE id = $1`, [a.id], db);
    return r.duplicate ? 'duplicate' : 'autopay_charged';
  }
  const next = STATUS_OF[event];
  if (!next) return 'ignored';
  if (['cancelled', 'completed'].includes(a.status) && next !== a.status) return 'autopay_already_ended';
  await exec(`UPDATE fee_autopay SET status = $2, cancelled_at = IF($2 = 'cancelled', COALESCE(cancelled_at, NOW(3)), cancelled_at), last_error = $3 WHERE id = $1`,
    [a.id, next, next === 'halted' ? 'The bank declined the last charges. Ask the family to check the mandate or pay another way.' : null], db);
  if (next === 'halted') logger.info({ autopay: a.id }, 'fee autopay halted by Razorpay');
  return `autopay_${next}`;
}
