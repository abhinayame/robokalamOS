import { Router } from 'express';
import { z } from 'zod';
import { Params, exec, newId, pool, query, queryOne, tx } from '../../db/pool.js';
import { aiConfigured, runAi } from '../../lib/ai.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { ownsNumber } from '../../lib/phone.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';
import { fromPaise, rupees, toPaise } from './money.js';
import { applyPayment } from './service.js';
import { withBytes } from '../files/store.js';

/**
 * Payment screenshots sent on WhatsApp. The picture is kept for the accounts team with what the AI could read from it (amount,
 * UTR / reference, date) — a reading to save typing, never a confirmation. A person records it as a payment, matches it to a payment
 * the bank or Razorpay already confirmed, or rejects it. The bot only says the screenshot was received and is being checked.
 */
export const proofsRouter = Router();

const RECEIVED: Record<string, string> = {
  en: 'Thank you! 🙏 We have received your payment screenshot. Our accounts team will check it with the bank and confirm here. Please keep the transaction ID handy in case we need it.',
  te: 'ధన్యవాదాలు! 🙏 మీ చెల్లింపు స్క్రీన్‌షాట్ అందింది. మా అకౌంట్స్ టీమ్ బ్యాంక్‌తో సరిచూసి ఇక్కడే నిర్ధారిస్తారు. అవసరమైతే ట్రాన్సాక్షన్ ID దగ్గర ఉంచుకోండి.',
  hi: 'धन्यवाद! 🙏 आपका भुगतान स्क्रीनशॉट मिल गया है। हमारी अकाउंट्स टीम बैंक से जाँच कर यहीं पुष्टि करेगी। ज़रूरत पड़ने पर ट्रांज़ैक्शन ID पास रखें।',
};
const ALREADY = 'Thank you! We already have this payment screenshot and our accounts team is checking it. You will get a message here once it is confirmed.';

const readSchema = z.object({
  is_payment: z.boolean().describe('true only if the picture is a payment confirmation screen or receipt (UPI app, bank, card)'),
  status_shown: z.enum(['success', 'pending', 'failed', 'unknown']),
  amount: z.number().nullable().describe('amount in rupees as shown, or null'),
  reference: z.string().nullable().describe('UTR / UPI reference / transaction ID exactly as shown, or null'),
  paid_at: z.string().nullable().describe('date and time as shown, or null'),
  payee: z.string().nullable().describe('who was paid, as shown, or null'),
});
export type ProofRead = z.infer<typeof readSchema>;

/** What the picture shows, read by AI. Null when AI is not set up, the picture cannot be used, or the AI did not answer. */
export async function readProofImage(data: Buffer, mime: string): Promise<ProofRead | null> {
  if (!aiConfigured() || !/^image\/(jpeg|png|webp|gif)$/.test(mime) || data.length > 4_500_000) return null;
  return runAi({ fast: true,
    system: 'You read payment screenshots for an education centre in India. Report only what is printed in the picture. Never guess or fill in a value that is not visible. Amounts are in Indian rupees.',
    user: 'Is this a payment confirmation? If so, read the amount, the UTR / UPI reference / transaction ID, the date and time, the payee and whether it shows success, pending or failed.',
    schema: readSchema, maxTokens: 600, image: { data, mime },
  }).catch(() => null);
}

/** The family this number belongs to, and whether it has something to pay right now. */
async function payContext(orgId: string, phone: string) {
  const learner = await queryOne(`SELECT l.id FROM learners l WHERE l.org_id = $1 AND ${ownsNumber('$2')} AND l.deleted_at IS NULL ORDER BY l.created_at DESC LIMIT 1`, [orgId, phone]);
  const strong = await queryOne(`SELECT 1 AS x FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE b.org_id = $1 AND ${ownsNumber('$2')} AND b.payment_status = 'pending' AND b.created_at > DATE_SUB(NOW(3), INTERVAL 3 DAY)
      UNION ALL SELECT 1 FROM payment_links pl JOIN learners l ON l.id = pl.learner_id WHERE pl.org_id = $1 AND ${ownsNumber('$2')} AND pl.created_at > DATE_SUB(NOW(3), INTERVAL 7 DAY) LIMIT 1`, [orgId, phone]);
  const dues = learner ? await queryOne(`SELECT 1 AS x FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active' JOIN learners l ON l.id = i.learner_id
      WHERE i.org_id = $1 AND ${ownsNumber('$2')} AND i.status IN ('pending','partial') LIMIT 1`, [orgId, phone]) : null;
  return { learnerId: (learner?.id as string) ?? null, strong: !!strong, dues: !!dues };
}

/**
 * Called for every picture that arrives on WhatsApp. Keeps it as a payment proof when it looks like one (the caption says "paid",
 * the family has a payment open, or the AI reads it as a payment screen) and returns the reply; returns null for other pictures.
 */
export async function takeProof(o: { id: string }, phone: string, caption: string, mediaId: string, media: { data: Buffer | null; mime: string }): Promise<string | null> {
  if (!media.data) return null;
  const { saysPaid } = await import('../demo/paycheck.js');
  const said = saysPaid(caption);
  const ctx = await payContext(o.id, phone);
  if (!said && !ctx.strong && !(ctx.dues && aiConfigured())) return null;
  const read = await readProofImage(media.data, media.mime);
  if (read && !read.is_payment && !said) return null;                  // a photo of a robot, not a payment
  const reference = read?.reference ? read.reference.replace(/\s+/g, '').slice(0, 60) : null;
  if (reference && await queryOne(`SELECT 1 AS x FROM payment_proofs WHERE org_id = $1 AND read_reference = $2 AND status <> 'rejected'`, [o.id, reference])) return ALREADY;
  const id = newId();
  await exec(`INSERT INTO payment_proofs (id, org_id, phone, media_id, learner_id, read_status, read_amount, read_reference, read_paid_at, read_payee, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [
    id, o.id, phone, mediaId, ctx.learnerId, !aiConfigured() ? 'off' : read && read.is_payment && read.status_shown === 'success' ? 'read' : read ? 'unclear' : 'none',
    read?.amount != null && read.amount > 0 && read.amount < 10_000_000 ? fromPaise(Math.round(read.amount * 100)) : null, reference, read?.paid_at?.slice(0, 40) ?? null, read?.payee?.slice(0, 120) ?? null,
    read && read.status_shown !== 'success' && read.status_shown !== 'unknown' ? `The screenshot shows the payment as ${read.status_shown}.` : null]);
  const staff = await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'payment:record'
      WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL LIMIT 50`, [o.id]);
  if (staff.length) await notifyUsers(pool, { orgId: o.id, userIds: staff.map((s) => s.id), kind: 'fee', title: '🧾 Payment screenshot to check', body: `${phone}${read?.amount ? ` · ₹${read.amount}` : ''}${reference ? ` · ref ${reference}` : ''}`, link: '/fees/proofs', learnerId: ctx.learnerId }).catch(() => undefined);
  const lang = (await queryOne(`SELECT lang FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [o.id, phone]))?.lang ?? 'en';
  return RECEIVED[String(lang)] ?? RECEIVED.en!;
}

// ------------------------------------------------------------------ the accounts queue
const read = requirePerm('fee:read');
const record = requirePerm('payment:record');

const shape = (r: any) => ({
  id: r.id, phone: r.phone, learner_id: r.learner_id, learner_name: r.learner_name ?? null, learner_code: r.learner_code ?? null, has_image: !!r.media_id,
  read_status: r.read_status, read_amount: r.read_amount, read_reference: r.read_reference, read_paid_at: r.read_paid_at, read_payee: r.read_payee,
  status: r.status, payment_id: r.payment_id, receipt_no: r.receipt_no ?? null, decided_by_name: r.decided_by_name ?? null, decided_at: r.decided_at, note: r.note, created_at: r.created_at,
});
const SELECT = `SELECT pp.*, l.full_name AS learner_name, l.learner_code, p.receipt_no, u.full_name AS decided_by_name FROM payment_proofs pp LEFT JOIN learners l ON l.id = pp.learner_id
  LEFT JOIN payments p ON p.id = pp.payment_id LEFT JOIN users u ON u.id = pp.decided_by`;

proofsRouter.get('/proofs', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const status = z.enum(['new', 'recorded', 'matched', 'rejected', 'all']).default('new').parse(req.query.status ?? 'new');
  const rows = await query(`${SELECT} WHERE pp.org_id = $1 ${status === 'all' ? '' : 'AND pp.status = $2'} ORDER BY pp.created_at DESC LIMIT 200`, status === 'all' ? [orgId] : [orgId, status]);
  const counts = await query(`SELECT status, COUNT(*) AS n FROM payment_proofs WHERE org_id = $1 GROUP BY status`, [orgId]);
  ok(res, { ai: aiConfigured(), counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])), items: rows.map(shape) });
}));

async function proofOf(orgId: string, id: string) { const p = await queryOne(`${SELECT} WHERE pp.id = $1 AND pp.org_id = $2`, [id, orgId]); if (!p) throw notFound('Screenshot'); return p; }

proofsRouter.get('/proofs/:id/image', read, wrap(async (req, res) => {
  const p = await proofOf(orgIdOf(req), parse(uuid, req.params.id));
  const m = p.media_id ? await withBytes(await queryOne(`SELECT mime_type, data, storage_key FROM wa_media WHERE id = $1 AND org_id = $2`, [p.media_id, p.org_id])) : null;
  if (!m?.data || !/^image\//.test(m.mime_type)) throw notFound('Image');
  res.setHeader('Content-Type', m.mime_type); res.setHeader('Cache-Control', 'private, max-age=3600'); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(m.data);
}));

/** Payments that may be this one: the same reference, or the same amount for this family within a few days. Razorpay ones are confirmed by Razorpay. */
proofsRouter.get('/proofs/:id/matches', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const p = await proofOf(orgId, parse(uuid, req.params.id));
  const prm = new Params(); const conds: string[] = [];
  if (p.read_reference) { const r = prm.add(p.read_reference); conds.push(`p.reference = ${r} OR p.provider_payment_id = ${r}`); }
  if (p.read_amount != null) conds.push(`(p.amount = ${prm.add(p.read_amount)} AND p.paid_at > DATE_SUB(${prm.add(p.created_at)}, INTERVAL 4 DAY) AND (l.mobile = ${prm.add(p.phone)} OR l.id IN (SELECT lp.learner_id FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE pa.mobile = ${prm.add(p.phone)})))`);
  if (p.learner_id) conds.push(`(p.learner_id = ${prm.add(p.learner_id)} AND p.paid_at > DATE_SUB(${prm.add(p.created_at)}, INTERVAL 4 DAY))`);
  if (!conds.length) return ok(res, []);
  const rows = await query(`SELECT p.id, p.receipt_no, p.amount, p.method, p.provider, p.reference, p.paid_at, l.full_name AS learner_name FROM payments p JOIN learners l ON l.id = p.learner_id
      WHERE p.org_id = ${prm.add(orgId)} AND p.voided_at IS NULL AND (${conds.join(' OR ')}) ORDER BY p.paid_at DESC LIMIT 20`, prm.values);
  ok(res, rows.map((r) => ({ ...r, confirmed_by: r.provider === 'razorpay' ? 'Razorpay' : 'Recorded by staff', same_reference: !!p.read_reference && r.reference === p.read_reference })));
}));

proofsRouter.post('/proofs/:id/record', limit('bulk', 60), record, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const b = parse(z.object({
    learner_id: uuid, amount: z.number({ message: 'Enter the amount.' }).positive('Enter an amount greater than zero.').max(10_000_000),
    reference: z.string().trim().min(4, 'Enter the UTR / reference from the bank.').max(60), paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.'),
    method: z.enum(['upi', 'bank_transfer', 'card', 'cheque', 'other']).default('upi'), checked_with_bank: z.literal(true, { message: 'Tick that you saw this money in the bank or UPI statement.' }),
  }), req.body);
  const out = await tx(async (db) => {
    const p = await queryOne(`SELECT * FROM payment_proofs WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db); if (!p) throw notFound('Screenshot');
    if (p.status !== 'new') throw conflict('This screenshot has already been handled.', 'ALREADY_DONE');
    const dup = await queryOne(`SELECT receipt_no FROM payments WHERE org_id = $1 AND (reference = $2 OR provider_payment_id = $2) AND voided_at IS NULL`, [orgId, b.reference], db);
    if (dup) throw conflict(`This reference is already recorded as receipt ${dup.receipt_no}. Use "It is this payment" instead.`, 'DUPLICATE_REFERENCE', [{ field: 'reference', message: `Already on receipt ${dup.receipt_no}.` }]);
    const pay = await applyPayment(db, orgId, { learnerId: b.learner_id, amountPaise: toPaise(b.amount), method: b.method, provider: 'manual', paidAt: new Date(`${b.paid_on}T12:00:00+05:30`), reference: b.reference,
      note: 'From a WhatsApp payment screenshot, checked with the bank', requestId: id, allowCredit: true, recordedBy: req.user!.id, actor: req.user, req });
    await exec(`UPDATE payment_proofs SET status = 'recorded', payment_id = $2, learner_id = $3, decided_by = $4, decided_at = NOW(3) WHERE id = $1`, [id, pay.payment.id, b.learner_id, req.user!.id], db);
    return { pay, phone: p.phone as string };
  });
  const told = await tellPhone(orgId, out.phone, `✅ Payment of ${rupees(toPaise(b.amount))} received and checked. Receipt ${out.pay.payment.receipt_no}. Thank you!`);
  ok(res, { ...shape(await proofOf(orgId, id)), whatsapp_sent: told }, undefined, 201);
}));

proofsRouter.post('/proofs/:id/match', record, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const b = parse(z.object({ payment_id: uuid }), req.body);
  const r = await tx(async (db) => {
    const p = await queryOne(`SELECT * FROM payment_proofs WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db); if (!p) throw notFound('Screenshot');
    if (p.status !== 'new') throw conflict('This screenshot has already been handled.', 'ALREADY_DONE');
    const pay = await queryOne(`SELECT id, learner_id, receipt_no, amount FROM payments WHERE id = $1 AND org_id = $2 AND voided_at IS NULL`, [b.payment_id, orgId], db); if (!pay) throw notFound('Payment');
    await exec(`UPDATE payment_proofs SET status = 'matched', payment_id = $2, learner_id = COALESCE(learner_id, $3), decided_by = $4, decided_at = NOW(3) WHERE id = $1`, [id, pay.id, pay.learner_id, req.user!.id], db);
    return { pay, phone: p.phone as string };
  });
  await audit({ orgId, actor: req.user, action: 'payment.proof_matched', entityType: 'payment', entityId: r.pay.id, req });
  const told = await tellPhone(orgId, r.phone, `✅ Your payment of ${rupees(toPaise(r.pay.amount))} is confirmed. Receipt ${r.pay.receipt_no}. Thank you!`);
  ok(res, { ...shape(await proofOf(orgId, id)), whatsapp_sent: told });
}));

proofsRouter.post('/proofs/:id/reject', record, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const b = parse(z.object({ note: z.string().trim().min(3, 'Say why, so the team knows.').max(300), tell_family: z.boolean().default(false) }), req.body);
  const p = await queryOne(`SELECT * FROM payment_proofs WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!p) throw notFound('Screenshot');
  if (p.status !== 'new') throw conflict('This screenshot has already been handled.', 'ALREADY_DONE');
  await exec(`UPDATE payment_proofs SET status = 'rejected', note = $2, decided_by = $3, decided_at = NOW(3) WHERE id = $1 AND status = 'new'`, [id, b.note, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'payment.proof_rejected', entityType: 'payment_proof', entityId: id, next: { note: b.note }, req });
  const told = b.tell_family ? await tellPhone(orgId, p.phone, `We could not find this payment in our account yet. ${b.note} Please reply here and our team will help.`) : false;
  ok(res, { ...shape(await proofOf(orgId, id)), whatsapp_sent: told });
}));

async function tellPhone(orgId: string, phone: string, text: string) {
  const open = await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2 AND last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)`, [orgId, phone]);
  if (!open) return false;
  try {
    const { runWithCtx } = await import('../engage/context.js'); const { send } = await import('../bots/runtime.js');
    return (await runWithCtx({ orgId }, () => send(phone, { type: 'text', text }, { orgId }))).ok;
  } catch (e) { logger.warn({ err: e }, 'proof reply not sent'); return false; }
}
