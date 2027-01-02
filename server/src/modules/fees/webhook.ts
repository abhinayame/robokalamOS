import crypto from 'node:crypto';
import { Router } from 'express';
import { Params, exec, query, queryOne, tx } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { toPaise } from './money.js';
import { verifySignature } from './razorpay.js';
import { applyPayment } from './service.js';
import { applyDemoPayment, expireDemoLink } from '../demo/funnel.js';
import { applyEnrolPayment, expireEnrolLink } from '../demo/enrol.js';

/**
 * Razorpay webhooks. Public by necessity, so a request is trusted only when X-Razorpay-Signature matches an HMAC of the exact
 * raw body made with RAZORPAY_WEBHOOK_SECRET. Anything else looks like a 404. Handling is idempotent: the same event twice, or the same
 * payment twice, never records money twice.
 */
const router = Router();

const methodOf = (m: unknown) => ({ upi: 'upi', card: 'card', netbanking: 'bank_transfer', bank_transfer: 'bank_transfer' } as Record<string, string>)[String(m)] ?? 'online';

router.post('/razorpay', limit('webhook', 600), async (req, res) => {
  const raw = (req as any).rawBody as Buffer | undefined;
  if (!verifySignature(raw, req.get('x-razorpay-signature'))) return void res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found.' } });
  const body = req.body as any;
  const event = String(body?.event ?? '');
  const key = (req.get('x-razorpay-event-id') || crypto.createHash('sha256').update(raw!).digest('hex')).slice(0, 190);
  try {
    const out = await tx(async (db) => {
      try {
        await exec(`INSERT INTO webhook_events (provider, event_key, payload, provider_message_id) VALUES ('razorpay',$1,$2,$3)`, [key, JSON.stringify(body ?? null).slice(0, 60000), body?.payload?.payment_link?.entity?.id ?? null], db);
      } catch (e: any) { if (e?.errno === 1062) return 'duplicate'; throw e; }
      let outcome = 'ignored';
      const link = body?.payload?.payment_link?.entity; const pay = body?.payload?.payment?.entity;
      if (event === 'payment_link.paid' && link?.id && pay?.id) {
        const l = await queryOne(`SELECT id, org_id, learner_id, installment_ids, status FROM payment_links WHERE provider = 'razorpay' AND provider_link_id = $1 FOR UPDATE`, [String(link.id)], db);
        if (!l) outcome = (await applyDemoPayment(db, String(link.id), { id: String(pay.id), amount: Number(pay.amount) || toPaise(link.amount_paid) || 0, method: pay.method })) ?? (await applyEnrolPayment(db, String(link.id), { id: String(pay.id), amount: Number(pay.amount) || toPaise(link.amount_paid) || 0, method: pay.method }))
          ?? (await (await import('../events/index.js')).applyEventPayment(db, String(link.id), { id: String(pay.id), amount: Number(pay.amount) || 0, method: pay.method }))   // Phase 45: an event team
          ?? (await (await import('../ops/workshops.js')).applyWorkshopPayment(db, String(link.id), { id: String(pay.id), amount: Number(pay.amount) || 0 }))   // Phase 53: a school workshop quote
          ?? (await (await import('../ops/partnerbilling.js')).applyPartnerInvoicePayment(db, String(link.id), { id: String(pay.id), amount: Number(pay.amount) || 0 }))   // Phase 54: a school contract invoice
          ?? (await (await import('../engage/shop/index.js')).applyServerLinkPaid(String(link.id), { id: String(pay.id), amount: Number(pay.amount) || 0 })) ?? 'unmatched';   // Phase 43: an Engage order   // a paid demo seat (Phase 24)
        else if (l.status === 'paid') outcome = 'duplicate';
        else {
          const sp = new Params();
          const still = await query(`SELECT i.id FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active' WHERE i.learner_id = ${sp.add(l.learner_id)} AND i.status IN ('pending','partial') AND i.id IN ${sp.in(l.installment_ids as string[])}`, sp.values, db);
          await applyPayment(db, l.org_id, { learnerId: l.learner_id, amountPaise: Number(pay.amount) || toPaise(link.amount_paid) || 0, method: methodOf(pay.method) as any, provider: 'razorpay', providerPaymentId: String(pay.id), linkId: l.id, paidAt: new Date(), reference: String(pay.id), note: 'Paid online through a payment link', installmentIds: still.length ? still.map((x) => x.id as string) : undefined, allowCredit: true, recordedBy: null });
          await exec(`UPDATE payment_links SET status = 'paid', paid_at = NOW(3) WHERE id = $1`, [l.id], db);
          if (pay.method) await exec(`UPDATE payments SET gateway_method = $3 WHERE provider = 'razorpay' AND provider_payment_id = $1 AND org_id = $2`, [String(pay.id), l.org_id, String(pay.method).slice(0, 20)], db);   // Phase 64: EMI / pay-later uptake
          outcome = 'applied';
        }
      } else if (event === 'qr_code.credited') {
        outcome = await (await import('../p63/money.js')).applyQrPayment(db, body?.payload?.qr_code?.entity, pay);   // Phase 63: UPI QR for a learner's dues
      } else if (event.startsWith('subscription.')) {
        outcome = (await (await import('./autopay.js')).applyAutopayEvent(db, event, body)) ?? 'unmatched';     // Phase 45: fee autopay
      } else if ((event === 'payment_link.expired' || event === 'payment_link.cancelled') && link?.id) {
        await exec(`UPDATE payment_links SET status = $2 WHERE provider = 'razorpay' AND provider_link_id = $1 AND status = 'created'`, [String(link.id), event.endsWith('expired') ? 'expired' : 'cancelled'], db);
        await expireDemoLink(db, String(link.id));
        await expireEnrolLink(db, String(link.id));
        await (await import('../events/index.js')).expireEventLink(db, String(link.id));
        await (await import('../ops/workshops.js')).expireWorkshopLink(db, String(link.id));
        await (await import('../ops/partnerbilling.js')).expirePartnerInvoiceLink(db, String(link.id));
        outcome = 'applied';
      }
      await exec(`UPDATE webhook_events SET outcome = $1 WHERE provider = 'razorpay' AND event_key = $2`, [outcome, key], db);
      return outcome;
    });
    // a paid demo seat: the parent hears it on WhatsApp too (after the commit, and never blocking the webhook's answer)
    if (out === 'demo_paid' && body?.payload?.payment_link?.entity?.id) void (await import('../demo/paycheck.js')).tellPaidOnWhatsApp(String(body.payload.payment_link.entity.id)).catch((e) => logger.warn({ err: e }, 'paid WhatsApp not sent'));
    if (out === 'partner_invoice_paid' && body?.payload?.payment_link?.entity?.id) void (await import('../ops/partnerbilling.js')).tellPartnerInvoicePaid(String(body.payload.payment_link.entity.id)).catch((e) => logger.warn({ err: e }, 'invoice paid notice not sent'));
    if (out === 'workshop_paid' && body?.payload?.payment_link?.entity?.id) void (await import('../ops/workshops.js')).tellWorkshopPaid(String(body.payload.payment_link.entity.id)).catch((e) => logger.warn({ err: e }, 'workshop paid message not sent'));
    res.json({ ok: true, data: { outcome: out } });
  } catch (e) {
    logger.error({ err: e }, 'razorpay webhook processing failed');
    res.status(500).json({ ok: false, error: { code: 'INTERNAL', message: 'Could not process the event.' } });   // Razorpay retries
  }
});

export default router;
