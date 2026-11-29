import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { appUrl } from '../../lib/appurl.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { enrollLearners } from '../batches/enrollment.js';
import { changeStatus } from '../crm/routes.js';
import { ensureLead, logCrmActivity } from '../crm/service.js';
import { queueMessage, validEmail } from '../email/outbox.js';
import { isConfigured as emailConfigured } from '../email/provider.js';
import { rupees, toPaise, todayIn } from '../fees/money.js';
import { getPaymentProvider, isConfigured as paymentsConfigured } from '../fees/razorpay.js';
import { allocateCredit, applyPayment, assignPlan, orgInfo } from '../fees/service.js';
import { actingAdmin, alertTeam, asActor, manageUrl, parseManageToken } from './funnel.js';
import { adIdsOf, trackAd } from './ads.js';

/**
 * Phase 26: enrol and pay online. A course can have a fee plan for online enrolment. After the workshop the parent picks a batch,
 * sees the first instalment (with the demo fee taken off while the credit window is open) and pays it with Razorpay.
 * The payment does the admission: seat in the batch, the fee plan, the demo credit and the payment applied, lead converted.
 */
const methodOf = (m: unknown) => ({ upi: 'upi', card: 'card', netbanking: 'bank_transfer', bank_transfer: 'bank_transfer' } as Record<string, string>)[String(m)] ?? 'online';

/** The plan for online enrolment in a course, with its first instalment. Null when the school has not switched it on. */
export async function enrolPlanFor(orgId: string, courseId: string, db?: Db) {
  const p = await queryOne(`SELECT fp.id, fp.name, fp.total_amount, (SELECT amount FROM fee_plan_items i WHERE i.plan_id = fp.id ORDER BY i.position, i.id LIMIT 1) AS first_amount,
        (SELECT COUNT(*) FROM fee_plan_items i WHERE i.plan_id = fp.id) AS parts
      FROM course_enrol_plans c JOIN fee_plans fp ON fp.id = c.fee_plan_id AND fp.status = 'active' WHERE c.org_id = $1 AND c.course_id = $2 AND c.enabled = TRUE`, [orgId, courseId], db);
  if (!p?.first_amount) return null;
  return { plan_id: p.id as string, name: p.name as string, total_paise: toPaise(p.total_amount), first_paise: toPaise(p.first_amount), parts: Number(p.parts) };
}
/** The demo fee that can be taken off: the paid demo's unallocated credit, while the credit window is open. */
export async function creditFor(bookingId: string, db?: Db) {
  const b = await queryOne(`SELECT b.payment_id, b.payment_status, s.starts_at, o.demo_credit_days, p.unallocated_amount FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN organizations o ON o.id = b.org_id
      LEFT JOIN payments p ON p.id = b.payment_id AND p.status <> 'voided' WHERE b.id = $1`, [bookingId], db);
  if (!b || b.payment_status !== 'paid' || !b.payment_id || !Number(b.demo_credit_days)) return { paise: 0, payment_id: null as string | null, until: null as string | null };
  const until = new Date(new Date(b.starts_at).getTime() + Number(b.demo_credit_days) * 86_400_000);
  if (until.getTime() < Date.now()) return { paise: 0, payment_id: null, until: null };
  return { paise: toPaise(b.unallocated_amount ?? 0), payment_id: b.payment_id as string, until: until.toISOString() };
}
/** For the parent's page: what enrolling online in each batch costs now. */
export async function enrolOffers(orgId: string, bookingId: string, batches: { id: string; course_id: string; seats_left: number | null }[]) {
  const credit = await creditFor(bookingId);
  const plans = new Map<string, Awaited<ReturnType<typeof enrolPlanFor>>>();
  const out: Record<string, unknown> = {};
  for (const b of batches) {
    if (!plans.has(b.course_id)) plans.set(b.course_id, await enrolPlanFor(orgId, b.course_id));
    const p = plans.get(b.course_id);
    if (!p || b.seats_left === 0 || !paymentsConfigured()) continue;
    const take = Math.min(credit.paise, p.first_paise);
    out[b.id] = { plan: p.name, total: p.total_paise / 100, parts: p.parts, first: p.first_paise / 100, credit: take / 100, pay_now: (p.first_paise - take) / 100 };
  }
  const pending = await queryOne(`SELECT id, batch_id, status, pay_url, created_at FROM demo_enrolments WHERE booking_id = $1 AND status IN ('pending','enrolled','failed') ORDER BY created_at DESC LIMIT 1`, [bookingId]);
  return { offers: out, enrolment: pending ? { status: pending.status, batch_id: pending.batch_id, pay_url: pending.status === 'pending' && Date.now() - new Date(pending.created_at).getTime() < 23 * 3600_000 ? pending.pay_url : null } : null };
}

/** The admission itself, after the money arrived (or when the credit covers the whole first instalment). Idempotent. */
export async function completeEnrolment(db: Db, enrolmentId: string, pay: { id: string; amount: number; method?: string | null } | null) {
  const e = await queryOne(`SELECT * FROM demo_enrolments WHERE id = $1 FOR UPDATE`, [enrolmentId], db);
  if (!e) return null;
  if (e.status === 'enrolled' || (e.status === 'failed' && e.payment_id)) return 'duplicate';
  const admin = await actingAdmin(e.org_id, db); if (!admin) throw new Error('No admin to act for the enrolment');
  const actor = asActor(admin, e.org_id);
  const batch = await queryOne(`SELECT b.id, b.name, b.capacity, b.status, c.name AS course_name, (SELECT COUNT(*) FROM learner_batch_memberships m WHERE m.batch_id = b.id AND m.status = 'active') AS seated,
      (SELECT 1 FROM learner_batch_memberships m WHERE m.batch_id = b.id AND m.learner_id = $2 AND m.status = 'active') AS member
    FROM batches b JOIN courses c ON c.id = b.course_id WHERE b.id = $1 FOR UPDATE`, [e.batch_id, e.learner_id], db);
  const learner = await queryOne(`SELECT full_name FROM learners WHERE id = $1`, [e.learner_id], db);
  const parent = await queryOne(`SELECT pa.full_name, pa.email, pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $1 ORDER BY lp.is_primary DESC LIMIT 1`, [e.learner_id], db);
  const amount = pay ? (Number(pay.amount) || Number(e.amount_paise)) : 0;
  const full = !batch || batch.status === 'completed' || batch.status === 'archived' || (!batch.member && batch.capacity != null && Number(batch.seated) >= Number(batch.capacity));
  if (full) {
    // Money is never lost: keep it as credit, tell the team to place the child by hand.
    const p = amount ? await applyPayment(db, e.org_id, { learnerId: e.learner_id, amountPaise: amount, method: methodOf(pay!.method) as any, provider: 'razorpay', providerPaymentId: pay!.id, paidAt: new Date(), reference: pay!.id, note: `Online enrolment: ${batch?.name ?? 'batch'} (batch full, kept as credit)`, creditOnly: true, allowCredit: true, recordedBy: null }) : null;
    await exec(`UPDATE demo_enrolments SET status = 'failed', failure_reason = 'The batch filled up before the payment arrived', payment_id = $2, paid_at = NOW(3) WHERE id = $1`, [e.id, p?.payment?.id ?? null], db);
    await logCrmActivity(db, { orgId: e.org_id, learnerId: e.learner_id, type: 'fee_discussion', description: `Paid ${rupees(amount)} to enrol in ${batch?.name ?? 'a batch'} online, but the batch was full: kept as credit. Offer another batch.`, staffId: null });
    await alertTeam(db, e.org_id, { key: `enrol-full:${e.id}`, subject: `⚠️ Online enrolment needs you: ${learner?.full_name ?? ''}`, paragraphs: [`They paid ${rupees(amount)} for ${batch?.name ?? 'a batch'}, but it filled up. The money is kept as credit.`, 'Call the family and place the child in another batch (Learner 360 → Admit).'], link: `${appUrl()}/learners/${e.learner_id}` });
    return 'batch_full';
  }
  const start = todayIn((await orgInfo(e.org_id, db)).tz);
  await enrollLearners({ db, user: actor, orgId: e.org_id }, e.batch_id, [e.learner_id]);
  const fee = await assignPlan(db, { orgId: e.org_id, user: actor }, { planId: e.fee_plan_id, learnerIds: [e.learner_id], batchId: e.batch_id, startDate: start, discountPaise: 0 }, false);
  const bk = e.booking_id ? await queryOne(`SELECT payment_id FROM demo_bookings WHERE id = $1`, [e.booking_id], db) : null;
  const credited = Number(e.credit_paise) && bk?.payment_id ? await allocateCredit(db, e.org_id, e.learner_id, [bk.payment_id], Number(e.credit_paise)) : 0;
  const p = amount ? await applyPayment(db, e.org_id, { learnerId: e.learner_id, amountPaise: amount, method: methodOf(pay!.method) as any, provider: 'razorpay', providerPaymentId: pay!.id, paidAt: new Date(), reference: pay!.id, note: `Online enrolment: ${batch.name}`, allowCredit: true, recordedBy: null }) : null;
  await ensureLead(db, { orgId: e.org_id, learnerId: e.learner_id, actorId: null });
  await exec(`UPDATE crm_leads SET interested_batch_id = $1, temperature = 'hot' WHERE learner_id = $2`, [e.batch_id, e.learner_id], db);
  await changeStatus(db, { orgId: e.org_id, learnerId: e.learner_id, to: 'converted', actorId: null });
  await exec(`UPDATE demo_enrolments SET status = 'enrolled', payment_id = $2, paid_at = NOW(3) WHERE id = $1`, [e.id, p?.payment?.id ?? null], db);
  const desc = `Enrolled online in ${batch.name} (${batch.course_name})${p ? `, paid ${rupees(amount)} (receipt ${p.payment.receipt_no})` : ''}${credited ? `, demo fee ${rupees(credited)} adjusted` : ''}`;
  await logCrmActivity(db, { orgId: e.org_id, learnerId: e.learner_id, type: 'admission_confirmed', description: desc, staffId: null });
  const lead = await queryOne(`SELECT counsellor_user_id FROM crm_leads WHERE learner_id = $1`, [e.learner_id], db);
  if (lead?.counsellor_user_id) await notifyUsers(db, { orgId: e.org_id, userIds: [lead.counsellor_user_id], kind: 'crm.converted', title: `🎉 ${learner?.full_name ?? 'A family'} enrolled online`, body: desc.slice(0, 200), link: `/learners/${e.learner_id}` });
  await alertTeam(db, e.org_id, { key: `enrolled:${e.id}`, subject: `🎉 Enrolled online: ${learner?.full_name ?? ''} → ${batch.name}`, paragraphs: [desc, 'Check the fee plan in Fees and welcome the family.'], link: `${appUrl()}/learners/${e.learner_id}` });
  if (parent?.email && validEmail(parent.email) && emailConfigured()) {
    const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name, brand_color FROM organizations WHERE id = $1`, [e.org_id], db);
    await queueMessage({ orgId: e.org_id, orgName: org!.name, color: org!.brand_color ?? undefined, to: parent.email, toName: parent.full_name, subject: `Welcome to ${batch.course_name}! 🎉`, category: 'transactional', learnerId: e.learner_id, dedupeKey: `enrolled:${e.id}`,
      paragraphs: [`Hi ${parent.full_name}, ${String(learner?.full_name ?? '').split(/\s+/)[0]} is enrolled in ${batch.name} (${batch.course_name}).`, p ? `We received ${rupees(amount)}${credited ? ` and adjusted the ${rupees(credited)} workshop fee` : ''}. Your receipt is on its way.` : `The workshop fee of ${rupees(credited)} covered the first instalment.`, 'A counsellor will call you with the class details. Welcome aboard!'] }, db);
  }
  await trackAd(db, { orgId: e.org_id, eventId: `enrolled:${e.id}`, name: 'enrolled', valuePaise: amount + credited, learnerId: e.learner_id, adIds: await adIdsOf(e.learner_id, db) });
  await audit({ orgId: e.org_id, actor: null, action: 'demo.enrolled_online', entityType: 'learner', entityId: e.learner_id, next: { batch_id: e.batch_id, plan_id: e.fee_plan_id, paid: amount, credited, fee_created: fee?.created ?? null } }, db);
  return 'enrolled';
}

/** Webhook: a paid link that is an online enrolment. Null when it is not one. */
export async function applyEnrolPayment(db: Db, linkId: string, pay: { id: string; amount: number; method?: string | null }) {
  const e = await queryOne(`SELECT id FROM demo_enrolments WHERE provider_link_id = $1`, [linkId], db);
  if (!e) return null;
  const r = await completeEnrolment(db, e.id, pay);
  return r === 'duplicate' ? 'duplicate' : 'enrolment_paid';
}
export async function expireEnrolLink(db: Db, linkId: string) {
  await exec(`UPDATE demo_enrolments SET status = 'expired' WHERE provider_link_id = $1 AND status = 'pending'`, [linkId], db);
}
/** Worker pass: catch payments whose webhook never came, and expire day-old unpaid requests. */
export async function runEnrolOnce() {
  const provider = getPaymentProvider(); let enrolled = 0;
  const due = await query(`SELECT id, provider_link_id, created_at FROM demo_enrolments WHERE status = 'pending' AND provider_link_id IS NOT NULL AND created_at < DATE_SUB(NOW(3), INTERVAL 20 MINUTE) ORDER BY created_at LIMIT 50`);
  for (const e of due) {
    try {
      const st = provider.getLink ? await provider.getLink(e.provider_link_id) : null;
      const cap = st?.payments.find((p) => p.status === 'captured');
      if (st && (st.status === 'paid' || cap)) { await tx((db) => completeEnrolment(db, e.id, { id: cap?.id ?? `link:${e.provider_link_id}`, amount: cap?.amount ?? 0, method: cap?.method })); enrolled++; continue; }
      if (Date.now() - new Date(e.created_at).getTime() > 24 * 3600_000) { await exec(`UPDATE demo_enrolments SET status = 'expired' WHERE id = $1 AND status = 'pending'`, [e.id]); await provider.cancelLink(e.provider_link_id).catch(() => undefined); }
    } catch (err) { logger.error({ err, enrolment: e.id }, 'online enrolment: could not reconcile'); }
  }
  return { enrolled };
}

// ------------------------------------------------------------------ public (mounted at /api/public)
export const publicEnrol = Router();
publicEnrol.use('/demo', limit('public demo enrol', 60));
publicEnrol.post('/demo/manage/:token/enrol', limit('demo enrol', 6), wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  const b = parse(z.object({ batch_id: uuid }), req.body);
  if (!paymentsConfigured()) throw conflict('Online enrolment is not available right now. Please ask us to call you.', 'PAYMENTS_OFF');
  const made = await tx(async (db) => {
    const bk = await queryOne(`SELECT id, org_id, learner_id, status FROM demo_bookings WHERE id = $1 FOR UPDATE`, [id], db);
    if (!bk || bk.status !== 'attended') throw conflict('Online enrolment opens after the workshop.', 'NOT_ATTENDED');
    const already = await queryOne(`SELECT id, status, pay_url, created_at, batch_id FROM demo_enrolments WHERE booking_id = $1 AND status IN ('pending','enrolled') ORDER BY created_at DESC LIMIT 1`, [id], db);
    if (already?.status === 'enrolled') throw conflict('You are already enrolled. Welcome aboard!', 'ALREADY_ENROLLED');
    if (already?.status === 'pending' && already.batch_id === b.batch_id && already.pay_url && Date.now() - new Date(already.created_at).getTime() < 23 * 3600_000) return { id: already.id, pay_url: already.pay_url as string, amount: -1 };
    if (already?.status === 'pending') await exec(`UPDATE demo_enrolments SET status = 'cancelled' WHERE id = $1`, [already.id], db);
    const batch = await queryOne(`SELECT b.id, b.course_id, b.capacity, b.status, (SELECT COUNT(*) FROM learner_batch_memberships m WHERE m.batch_id = b.id AND m.status = 'active') AS seated FROM batches b WHERE b.id = $1 AND b.org_id = $2 AND b.deleted_at IS NULL`, [b.batch_id, bk.org_id], db);
    if (!batch || !['upcoming', 'active'].includes(batch.status)) throw badRequest('That batch is not open.');
    if (batch.capacity != null && Number(batch.seated) >= Number(batch.capacity)) throw conflict('That batch just filled up. Please pick another, or ask us to call you.', 'BATCH_FULL');
    const plan = await enrolPlanFor(bk.org_id, batch.course_id, db);
    if (!plan) throw conflict('Online enrolment is not open for this course. Ask us to call you.', 'NOT_OFFERED');
    const credit = await creditFor(id, db);
    const take = Math.min(credit.paise, plan.first_paise); const amount = plan.first_paise - take;
    const eid = newId();
    await exec(`INSERT INTO demo_enrolments (id, org_id, learner_id, booking_id, batch_id, fee_plan_id, first_paise, credit_paise, amount_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [eid, bk.org_id, bk.learner_id, id, batch.id, plan.plan_id, plan.first_paise, take, amount], db);
    await logCrmActivity(db, { orgId: bk.org_id, learnerId: bk.learner_id, type: 'follow_up', description: `Started online enrolment (${plan.name}): first instalment ${rupees(plan.first_paise)}${take ? `, ${rupees(take)} demo fee taken off` : ''}`, staffId: null });
    if (amount === 0) { await completeEnrolment(db, eid, null); return { id: eid, pay_url: null, amount: 0 }; }
    return { id: eid, pay_url: null as string | null, amount };
  });
  if (made.amount === 0) return void ok(res, { enrolled: true });
  if (made.amount === -1) return void ok(res, { pay_url: made.pay_url });
  const e = await queryOne(`SELECT e.*, l.full_name, b.name AS batch_name FROM demo_enrolments e JOIN learners l ON l.id = e.learner_id JOIN batches b ON b.id = e.batch_id WHERE e.id = $1`, [made.id]);
  const parent = await queryOne(`SELECT pa.full_name, pa.mobile, pa.email FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = $1 ORDER BY lp.is_primary DESC LIMIT 1`, [e!.learner_id]);
  const r = await getPaymentProvider().createLink({ amountPaise: Number(e!.amount_paise), referenceId: `enrol-${e!.id.replace(/-/g, '').slice(0, 28)}`, description: `First instalment: ${e!.batch_name} (${e!.full_name})`, expiresAt: new Date(Date.now() + 24 * 3600_000), customer: { name: parent?.full_name ?? e!.full_name, contact: parent?.mobile ?? null, email: parent?.email ?? null }, callbackUrl: manageUrl(id) });
  if (!r.ok) { await exec(`UPDATE demo_enrolments SET status = 'cancelled', failure_reason = 'payment link failed' WHERE id = $1`, [made.id]); throw conflict('Online payment is not available right now. Please try again in a few minutes or ask us to call you.', 'PAYMENT_UNAVAILABLE'); }
  await exec(`UPDATE demo_enrolments SET provider_link_id = $2, pay_url = $3 WHERE id = $1`, [made.id, r.id, r.shortUrl]);
  ok(res, { pay_url: r.shortUrl });
}));

// ------------------------------------------------------------------ staff (mounted at /api/demo)
export const staffEnrol = Router();
staffEnrol.use(requireOrg, requirePerm('crm:read'));
staffEnrol.get('/enrol-plans', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const courses = await query(`SELECT c.id, c.name, cep.fee_plan_id, cep.enabled FROM courses c LEFT JOIN course_enrol_plans cep ON cep.course_id = c.id AND cep.org_id = c.org_id WHERE c.org_id = $1 AND c.deleted_at IS NULL AND c.status = 'active' ORDER BY c.name`, [orgId]);
  const plans = await query(`SELECT fp.id, fp.name, fp.total_amount, (SELECT amount FROM fee_plan_items i WHERE i.plan_id = fp.id ORDER BY i.position, i.id LIMIT 1) AS first_amount FROM fee_plans fp WHERE fp.org_id = $1 AND fp.status = 'active' ORDER BY fp.name`, [orgId]);
  ok(res, { courses: courses.map((c) => ({ ...c, enabled: !!c.enabled })), plans: plans.map((p) => ({ id: p.id, name: p.name, total: Number(p.total_amount), first: Number(p.first_amount ?? 0) })), payments_configured: paymentsConfigured() });
}));
staffEnrol.put('/enrol-plans/:courseId', requirePerm('crm:manage'), requirePerm('fee:manage'), wrap(async (req, res) => {
  const courseId = parse(uuid, req.params.courseId); const orgId = orgIdOf(req);
  const b = parse(z.object({ fee_plan_id: uuid.nullable(), enabled: z.boolean().default(true) }), req.body);
  if (!(await queryOne(`SELECT 1 FROM courses WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [courseId, orgId]))) throw notFound('Course');
  if (!b.fee_plan_id) await exec(`DELETE FROM course_enrol_plans WHERE org_id = $1 AND course_id = $2`, [orgId, courseId]);
  else {
    if (!(await queryOne(`SELECT 1 FROM fee_plans WHERE id = $1 AND org_id = $2 AND status = 'active'`, [b.fee_plan_id, orgId]))) throw notFound('Fee plan');
    await exec(`INSERT INTO course_enrol_plans (org_id, course_id, fee_plan_id, enabled, updated_by) VALUES ($1,$2,$3,$4,$5) ON DUPLICATE KEY UPDATE fee_plan_id = VALUES(fee_plan_id), enabled = VALUES(enabled), updated_by = VALUES(updated_by)`, [orgId, courseId, b.fee_plan_id, b.enabled, req.user!.id]);
  }
  await audit({ orgId, actor: req.user, action: 'demo.enrol_plan_set', entityType: 'course', entityId: courseId, next: b, req });
  ok(res, { saved: true });
}));
staffEnrol.get('/enrolments', wrap(async (req, res) => {
  ok(res, await query(`SELECT e.id, e.status, e.failure_reason, e.amount_paise / 100 AS amount, e.credit_paise / 100 AS credit, e.first_paise / 100 AS first, e.created_at, e.paid_at, l.id AS learner_id, l.full_name, b.name AS batch_name, fp.name AS plan_name
    FROM demo_enrolments e JOIN learners l ON l.id = e.learner_id JOIN batches b ON b.id = e.batch_id JOIN fee_plans fp ON fp.id = e.fee_plan_id WHERE e.org_id = $1 ORDER BY e.created_at DESC LIMIT 200`, [orgIdOf(req)]));
}));
