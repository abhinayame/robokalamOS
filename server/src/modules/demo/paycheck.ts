import { query, queryOne } from '../../db/pool.js';
import { ownsNumber } from '../../lib/phone.js';
import { manageUrl } from './funnel.js';

/**
 * A parent who has just paid often writes "paid" or "payment done" and worries while nothing happens. The reply is honest: a payment
 * is called confirmed only after the payment provider has confirmed it (the webhook marks it paid); until then the parent is told
 * it is being checked, that it takes 5–10 minutes, and that they will hear back here.
 */
const PAID = /\b(paid|payed|payment (is )?(done|made|completed|successful|success|sent)|done (the )?payment|made (the )?payment|i have paid|amount (paid|sent|transferred)|money (sent|transferred)|transferred|paid (the )?(amount|fee|fees))\b|చెల్లించా|పే చేశా|పేమెంట్ చేశా|भुगतान कर|पेमेंट कर|पैसे भेज/i;

export const REASSURE = 'Thank you! 🙏 We are checking your payment with the bank. It usually takes 5–10 minutes. Please don\'t worry: you will get a message here as soon as it is confirmed.';
const REASSURE_LANG: Record<string, string> = {
  te: 'ధన్యవాదాలు! 🙏 మీ చెల్లింపును బ్యాంక్‌తో సరిచూస్తున్నాం. సాధారణంగా 5–10 నిమిషాలు పడుతుంది. దయచేసి కంగారు పడకండి: నిర్ధారణ కాగానే ఇక్కడే మెసేజ్ వస్తుంది.',
  hi: 'धन्यवाद! 🙏 हम बैंक से आपके भुगतान की जाँच कर रहे हैं। आमतौर पर 5–10 मिनट लगते हैं। कृपया चिंता न करें: पुष्टि होते ही आपको यहीं संदेश मिलेगा।',
};
/** The line sent with every payment link, so the wait after paying is expected. */
export const AFTER_PAY_NOTE = 'After you pay, we check the payment with the bank. This takes 5–10 minutes, and you will get a message here once it is confirmed.';

const when = (d: unknown, tz: string) => new Intl.DateTimeFormat('en-IN', { timeZone: tz || 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(String(d)));

export const saysPaid = (text: string) => PAID.test(String(text ?? '').slice(0, 300));

/** The reply to "I paid", or null when this number has nothing to pay for (other bots then answer). */
export async function paymentCheck(o: { id: string; timezone?: string | null }, phone: string, text: string, lang = 'en'): Promise<string | null> {
  if (!saysPaid(text)) return null;
  const b = await queryOne(`SELECT b.id, b.status, b.payment_status, s.title, s.starts_at, l.full_name AS child FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id
      WHERE b.org_id = $1 AND ${ownsNumber('$2')} AND b.payment_status IN ('pending','paid') AND b.created_at > DATE_SUB(NOW(3), INTERVAL 3 DAY) ORDER BY b.created_at DESC LIMIT 1`, [o.id, phone]);
  const links = await query(`SELECT pl.status, pl.amount FROM payment_links pl JOIN learners l ON l.id = pl.learner_id
      WHERE pl.org_id = $1 AND ${ownsNumber('$2')} AND pl.created_at > DATE_SUB(NOW(3), INTERVAL 3 DAY) ORDER BY pl.created_at DESC LIMIT 3`, [o.id, phone]);
  if (!b && !links.length) return null;
  const first = b ? String(b.child).split(/\s+/)[0] : '';
  // confirmed by the payment provider: say so
  if (b && b.payment_status === 'paid' && b.status === 'booked') return `✅ Your payment is confirmed. ${first}'s seat for ${b.title} on ${when(b.starts_at, o.timezone ?? 'Asia/Kolkata')} is booked. Your booking details: ${manageUrl(b.id)}`;
  if (!b && links.length && links.every((l: any) => l.status === 'paid')) return '✅ Your fee payment is confirmed. Thank you!';
  return REASSURE_LANG[lang] ?? REASSURE;
}

/**
 * After the payment provider has confirmed a demo payment (webhook or the hold check): the WhatsApp confirmation, so the parent who
 * was told "we are checking" hears back. Sent only while WhatsApp's 24-hour chat window is open for one of the family's numbers;
 * otherwise the e-mail confirmation (already sent) is the message. Call after the payment's transaction has committed.
 */
export async function tellPaidOnWhatsApp(providerLinkId: string) {
  const b = await queryOne(`SELECT b.id, b.org_id, b.learner_id, s.title, s.starts_at, l.full_name AS child, o.timezone FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id
      JOIN learners l ON l.id = b.learner_id JOIN organizations o ON o.id = b.org_id WHERE b.provider_link_id = $1 AND b.payment_status = 'paid' AND b.status = 'booked'`, [providerLinkId]);
  if (!b) return false;
  const c = await queryOne(`SELECT c.phone FROM wa_contacts c WHERE c.org_id = $1 AND c.last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)
      AND c.phone IN (SELECT l.mobile FROM learners l WHERE l.id = $2 UNION SELECT pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $2)
      ORDER BY c.last_in_at DESC LIMIT 1`, [b.org_id, b.learner_id]);
  if (!c) return false;
  const { runWithCtx } = await import('../engage/context.js'); const { send } = await import('../bots/runtime.js');
  const first = String(b.child).split(/\s+/)[0];
  const r = await runWithCtx({ orgId: b.org_id }, () => send(c.phone, { type: 'text', text: `✅ Payment confirmed. Thank you! ${first}'s seat for ${b.title} on ${when(b.starts_at, b.timezone ?? 'Asia/Kolkata')} is booked. Your booking details: ${manageUrl(b.id)}` }, { orgId: b.org_id }));
  return r.ok;
}
