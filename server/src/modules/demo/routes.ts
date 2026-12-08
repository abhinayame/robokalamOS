import { whatsappNumber } from '../../lib/waNumber.js';
import { Router } from 'express';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { appUrl } from '../../lib/appurl.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { normalizeMobile } from '../../lib/phone.js';
import { notifyUsers } from '../../lib/notify.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm, type AuthUser } from '../../middleware/auth.js';
import { queueMessage } from '../email/outbox.js';
import { isConfigured as emailConfigured } from '../email/provider.js';
import { createFollowUp, ensureLead, logCrmActivity } from '../crm/service.js';
import { changeStatus } from '../crm/routes.js';
import { assertBranch, createLearner } from '../learners/service.js';
import { createSeatLink, holdMinutesOf, manageUrl } from './funnel.js';
import { OFFERS, discountFor, lockPromo, recordReferral, referrerOf, usePromo } from './growth.js';
import { issueDemoCertificate } from './after.js';
import { adIdsSchema, adsConfigured, trackAd } from './ads.js';
import { partnerByCode } from './more.js';
import { getPaymentProvider, isConfigured as paymentsConfigured, isWebhookConfigured } from '../fees/razorpay.js';
import { isConfigured as whatsappConfigured } from '../comms/aisensy.js';
import { linkParent, upsertParent } from '../parents/service.js';

const BEFORE_DEMO = ['new', 'contacted', 'interested', 'follow_up', 'demo_scheduled'];
const isoDt = z.string().datetime({ offset: true }).transform((s) => new Date(s));
const slotBody = z.object({
  title: z.string().trim().min(2, 'Name the demo.').max(120), starts_at: isoDt, ends_at: isoDt, capacity: z.number().int().min(1).max(500).default(10),
  branch_id: uuid.nullish(), course_id: uuid.nullish(), meeting_url: z.string().trim().max(500).url().refine((u) => /^https?:\/\//i.test(u), 'Use a link that starts with https://').nullish().or(z.literal('').transform(() => null)),
  location: z.string().trim().max(200).nullish(), host_user_id: uuid.nullish(),
  price: z.number().min(0).max(100000).default(0),               // rupees; 0 = free (Phase 14), e.g. 299 for the paid workshop
  grade_min: z.number().int().min(1).max(12).nullish(), grade_max: z.number().int().min(1).max(12).nullish(),
  kind: z.enum(['demo', 'camp']).default('demo'), camp_days: z.number().int().min(1).max(30).nullish(), sibling_discount: z.number().min(0).max(100000).default(0),   // Phase 30: holiday camps
}).refine((b) => b.kind !== 'camp' || !!b.camp_days, { message: 'Say how many days the camp runs.', path: ['camp_days'] })
  .refine((b) => b.ends_at > b.starts_at, { message: 'The demo must end after it starts.', path: ['ends_at'] })
  .refine((b) => !b.grade_min || !b.grade_max || b.grade_max >= b.grade_min, { message: 'The highest grade must be at least the lowest.', path: ['grade_max'] });
const toPaise = (r: number) => Math.round(r * 100);

const SEATS = `(SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.status IN ('pending_payment','booked','attended'))`;

// ------------------------------------------------------------------ staff
const router = Router(); // mounted at /api/demo
router.use(requireOrg, requirePerm('crm:read'));
const manage = requirePerm('crm:manage');

router.get('/settings', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const o = await queryOne(`SELECT slug, demo_booking_enabled, demo_alert_emails, demo_hold_minutes, demo_default_price_paise FROM organizations WHERE id = $1`, [orgId]);
  // Automations status for the /demo page: what is connected on the server, and which demo-journey rules are on.
  const j = await queryOne(`SELECT COUNT(*) AS total, COALESCE(SUM(enabled = TRUE), 0) AS enabled, COALESCE(SUM(enabled = TRUE AND channel = 'whatsapp'), 0) AS whatsapp
      FROM reminder_rules WHERE org_id = $1 AND kind IN ('demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback')`, [orgId]);
  ok(res, { enabled: !!o?.demo_booking_enabled, public_url: `${appUrl()}/book-demo/${o?.slug}`, alert_emails: o?.demo_alert_emails ?? '', hold_minutes: Number(o?.demo_hold_minutes ?? 20),
    payments_configured: paymentsConfigured(), webhook_configured: isWebhookConfigured(), ads: adsConfigured(), default_price: Number(o?.demo_default_price_paise ?? 0) / 100, email_configured: emailConfigured(), whatsapp_configured: whatsappConfigured(),
    journey: { total: Number(j?.total ?? 0), enabled: Number(j?.enabled ?? 0), whatsapp: Number(j?.whatsapp ?? 0) } });
}));
router.put('/settings', manage, wrap(async (req, res) => {
  const b = parse(z.object({
    enabled: z.boolean().optional(), hold_minutes: z.number().int().min(5).max(240).optional(),
    alert_emails: z.string().trim().max(500).optional().refine((v) => !v || v.split(',').map((x) => x.trim()).filter(Boolean).every((x) => z.string().email().safeParse(x).success), 'Use e-mail addresses separated by commas.'),
  }), req.body); const orgId = orgIdOf(req);
  if (b.enabled !== undefined) {
    await exec(`UPDATE organizations SET demo_booking_enabled = $2 WHERE id = $1`, [orgId, b.enabled]);
    await audit({ orgId, actor: req.user, action: b.enabled ? 'demo.public_page_enabled' : 'demo.public_page_disabled', entityType: 'organization', entityId: orgId, req });
  }
  if (b.hold_minutes !== undefined || b.alert_emails !== undefined) {
    const emails = b.alert_emails === undefined ? undefined : (b.alert_emails.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).join(', ') || null);
    await exec(`UPDATE organizations SET demo_hold_minutes = COALESCE($2, demo_hold_minutes), demo_alert_emails = IF($3, $4, demo_alert_emails) WHERE id = $1`, [orgId, b.hold_minutes ?? null, emails !== undefined, emails ?? null]);
    await audit({ orgId, actor: req.user, action: 'demo.settings_updated', entityType: 'organization', entityId: orgId, next: { hold_minutes: b.hold_minutes, alert_emails: emails }, req });
  }
  const o = await queryOne(`SELECT demo_booking_enabled, demo_alert_emails, demo_hold_minutes FROM organizations WHERE id = $1`, [orgId]);
  ok(res, { enabled: !!o?.demo_booking_enabled, alert_emails: o?.demo_alert_emails ?? '', hold_minutes: Number(o?.demo_hold_minutes) });
}));

router.get('/slots', wrap(async (req, res) => {
  const upcoming = req.query.when !== 'past';
  ok(res, await query(`SELECT s.id, s.title, s.starts_at, s.ends_at, s.capacity, s.status, s.meeting_url, s.location, s.branch_id, s.course_id, s.price_paise / 100 AS price, s.grade_min, s.grade_max, s.kind, s.camp_days, s.sibling_discount_paise / 100 AS sibling_discount, ${SEATS} AS booked,
      (SELECT COUNT(*) FROM demo_waitlist w WHERE w.slot_id = s.id AND w.status IN ('waiting','offered')) AS waiting,
      (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.status = 'pending_payment') AS awaiting_payment,
      (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.payment_status = 'paid') AS paid,
      (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.status = 'attended') AS attended
    FROM demo_slots s WHERE s.org_id = $1 AND s.starts_at ${upcoming ? '>=' : '<'} DATE_SUB(NOW(3), INTERVAL 2 HOUR) ORDER BY s.starts_at ${upcoming ? 'ASC' : 'DESC'} LIMIT 200`, [orgIdOf(req)]));
}));
router.post('/slots', manage, wrap(async (req, res) => {
  const b = parse(slotBody, req.body); const orgId = orgIdOf(req); const id = newId();
  if (b.starts_at.getTime() < Date.now() - 60_000) throw badRequest('A demo cannot start in the past.', [{ field: 'starts_at', message: 'Pick a future time.' }]);
  await tx(async (db) => {
    await assertBranch(db, orgId, b.branch_id);
    if (b.host_user_id && !(await queryOne(`SELECT 1 FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.host_user_id, orgId], db))) throw badRequest('Unknown host.');
    await exec(`INSERT INTO demo_slots (id, org_id, branch_id, course_id, title, starts_at, ends_at, capacity, meeting_url, location, host_user_id, created_by, price_paise, grade_min, grade_max, kind, camp_days, sibling_discount_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [id, orgId, b.branch_id ?? null, b.course_id ?? null, b.title, b.starts_at, b.ends_at, b.capacity, b.meeting_url ?? null, b.location ?? null, b.host_user_id ?? null, req.user!.id, toPaise(b.price), b.grade_min ?? null, b.grade_max ?? null, b.kind, b.kind === 'camp' ? b.camp_days : null, b.kind === 'camp' ? toPaise(b.sibling_discount) : 0], db);
    await audit({ orgId, actor: req.user, action: 'demo.slot_created', entityType: 'demo_slot', entityId: id, next: { title: b.title, starts_at: b.starts_at, price: b.price }, req }, db);
  });
  ok(res, { id }, undefined, 201);
}));
router.patch('/slots/:id', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const b = parse(z.object({ capacity: z.number().int().min(1).max(500).optional(), status: z.enum(['open', 'cancelled']).optional(), meeting_url: z.string().trim().url().max(500).nullish(), location: z.string().trim().max(200).nullish(),
    price: z.number().min(0).max(100000).optional(), grade_min: z.number().int().min(1).max(12).nullish(), grade_max: z.number().int().min(1).max(12).nullish() }), req.body);
  const links: string[] = [];
  await tx(async (db) => {
    const s = await queryOne(`SELECT id, title, status, capacity FROM demo_slots WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db);
    if (!s) throw notFound('Demo slot');
    if (b.capacity !== undefined) {
      const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM demo_bookings WHERE slot_id = $1 AND status IN ('pending_payment','booked','attended')`, [id], db))!.n);
      if (b.capacity < n) throw conflict(`${n} seat(s) are already booked. Capacity cannot go below that.`, 'CAPACITY_BELOW_BOOKED');
    }
    const sets: string[] = []; const vals: unknown[] = [];
    for (const k of ['capacity', 'status', 'meeting_url', 'location', 'grade_min', 'grade_max'] as const) if (b[k] !== undefined) { vals.push(b[k] ?? null); sets.push(`${k} = $${vals.length + 2}`); }
    if (b.price !== undefined) { vals.push(toPaise(b.price)); sets.push(`price_paise = $${vals.length + 2}`); }   // seats already taken keep the amount they were booked at
    if (sets.length) await exec(`UPDATE demo_slots SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2`, [id, orgId, ...vals], db);
    if (b.status === 'cancelled' && s.status !== 'cancelled') {
      const aff = await query(`SELECT learner_id, payment_status, amount_paise, provider_link_id, status FROM demo_bookings WHERE slot_id = $1 AND status IN ('pending_payment','booked')`, [id], db);
      await exec(`UPDATE demo_bookings SET status = 'cancelled', hold_expires_at = NULL, payment_status = IF(payment_status = 'pending', 'none', payment_status), status_changed_at = NOW(3) WHERE slot_id = $1 AND status IN ('pending_payment','booked')`, [id], db);
      for (const a of aff) {
        if (a.status === 'pending_payment' && a.provider_link_id) links.push(a.provider_link_id);
        await logCrmActivity(db, { orgId, learnerId: a.learner_id, type: 'note', description: `Demo "${s.title}" was cancelled; the family needs a new slot${a.payment_status === 'paid' ? ` (they paid ₹${Number(a.amount_paise) / 100}: move them to another slot or refund)` : ''}`, staffId: req.user!.id });
      }
    }
    await audit({ orgId, actor: req.user, action: 'demo.slot_updated', entityType: 'demo_slot', entityId: id, next: b, req }, db);
  });
  for (const l of links) await getPaymentProvider().cancelLink(l).catch(() => undefined);
  ok(res, { id });
}));

router.get('/bookings', wrap(async (req, res) => {
  const q = parse(z.object({ slot_id: uuid.optional(), status: z.enum(['pending_payment', 'booked', 'attended', 'no_show', 'cancelled', 'expired']).optional() }), req.query);
  const p = new Params(); const w = [`b.org_id = ${p.add(orgIdOf(req))}`];
  if (q.slot_id) w.push(`b.slot_id = ${p.add(q.slot_id)}`); if (q.status) w.push(`b.status = ${p.add(q.status)}`);
  ok(res, await query(`SELECT b.id, b.status, b.booked_via, b.created_at, b.slot_id, b.payment_status, b.amount_paise / 100 AS amount, b.paid_at, b.hold_expires_at, b.grade, b.source, b.campaign, b.reschedule_count, b.confirmed_at IS NOT NULL AS confirmed, s.title AS slot_title, s.starts_at, l.id AS learner_id, l.full_name, l.learner_code,
      (SELECT pa.full_name FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent_name,
      (SELECT pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent_mobile
    FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id WHERE ${w.join(' AND ')} ORDER BY s.starts_at DESC, b.created_at LIMIT 300`, p.values));
}));

router.post('/bookings', manage, wrap(async (req, res) => {
  const b = parse(z.object({ slot_id: uuid, learner_id: uuid }), req.body); const orgId = orgIdOf(req);
  const id = await tx(async (db) => {
    const l = await queryOne(`SELECT id FROM learners WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.learner_id, orgId], db);
    if (!l) throw notFound('Learner');
    return book(db, orgId, b.slot_id, b.learner_id, 'staff', req.user!.id);
  });
  ok(res, { id }, undefined, 201);
}));

router.post('/bookings/:id/status', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id);
  const b = parse(z.object({ status: z.enum(['attended', 'no_show', 'cancelled']) }), req.body);
  await setBookingStatus(req, id, b.status);
  ok(res, { id, status: b.status });
}));

/** Attended / no-show / cancelled for one booking (staff route, and the teacher's own sessions in Phase 28). */
export async function setBookingStatus(req: any, id: string, status: 'attended' | 'no_show' | 'cancelled') {
  const orgId = orgIdOf(req); const b = { status };
  let releasedLink: string | null = null;
  await tx(async (db) => {
    const bk = await queryOne(`SELECT b.id, b.status, b.learner_id, b.provider_link_id, s.title, s.starts_at FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.id = $1 AND b.org_id = $2 FOR UPDATE`, [id, orgId], db);
    if (!bk) throw notFound('Booking');
    if (bk.status === b.status) return;
    if (bk.status === 'cancelled' || bk.status === 'expired') throw conflict('A cancelled booking cannot be changed. Book a new slot instead.', 'BOOKING_CANCELLED');
    if (bk.status === 'pending_payment' && b.status !== 'cancelled') throw conflict('This seat is waiting for payment. Mark it after the payment arrives, or cancel it.', 'AWAITING_PAYMENT');
    if (b.status === 'attended' && new Date(bk.starts_at).getTime() > Date.now() + 15 * 60_000) throw badRequest('This demo has not started yet.');
    if (bk.status === 'pending_payment' && bk.provider_link_id) releasedLink = bk.provider_link_id;   // stop the parent paying for a seat that is gone
    await exec(`UPDATE demo_bookings SET status = $2, status_changed_at = NOW(3), hold_expires_at = NULL, payment_status = IF(payment_status = 'pending', 'none', payment_status) WHERE id = $1`, [id, b.status], db);
    if (b.status === 'attended') {
      const lead = await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [bk.learner_id], db);
      if (lead && BEFORE_DEMO.includes(lead.lead_status)) await changeStatus(db, { orgId, learnerId: bk.learner_id, to: 'demo_attended', actorId: req.user!.id });
      await logCrmActivity(db, { orgId, learnerId: bk.learner_id, type: 'demo_attended', description: `Attended the demo "${bk.title}"`, staffId: req.user!.id });
      await issueDemoCertificate(db, orgId, id, req.user!.id);   // Phase 25: only when a certificate design is chosen
    } else if (b.status === 'no_show') {
      await logCrmActivity(db, { orgId, learnerId: bk.learner_id, type: 'note', description: `Did not come to the demo "${bk.title}"`, staffId: req.user!.id });
      const lead = await queryOne(`SELECT counsellor_user_id FROM crm_leads WHERE learner_id = $1 AND lead_status NOT IN ('converted','not_interested','lost')`, [bk.learner_id], db);
      if (lead?.counsellor_user_id) await createFollowUp(db, { orgId, learnerId: bk.learner_id, assignedTo: lead.counsellor_user_id, dueAt: new Date(Date.now() + 24 * 3600_000), note: `Missed the demo "${bk.title}": offer another slot`, actorId: req.user!.id });
    } else {
      await logCrmActivity(db, { orgId, learnerId: bk.learner_id, type: 'note', description: `Demo booking "${bk.title}" cancelled`, staffId: req.user!.id });
    }
    await audit({ orgId, actor: req.user, action: `demo.booking_${b.status}`, entityType: 'demo_booking', entityId: id, req }, db);
  });
  if (releasedLink) await getPaymentProvider().cancelLink(releasedLink).catch(() => undefined);
}

/** Take one seat. The slot row is locked, so two people can never take the last seat together. */
export interface BookExtras { grade?: number | null; source?: string | null; campaign?: string | null; promo?: { id: string; kind: string; value: number } | null; discountPaise?: number; partnerId?: string | null; adIds?: unknown; userAgent?: string | null }
/** Take one seat. On a paid slot booked online the seat is only held (pending_payment) until the parent pays. */
export async function book(db: any, orgId: string, slotId: string, learnerId: string, via: 'public' | 'staff', actorId: string | null, extras: BookExtras = {}) {
  const s = await queryOne(`SELECT id, title, status, starts_at, capacity, host_user_id, created_by, price_paise FROM demo_slots WHERE id = $1 AND org_id = $2 FOR UPDATE`, [slotId, orgId], db);
  if (!s) throw notFound('Demo slot');
  if (s.status !== 'open' || new Date(s.starts_at).getTime() < Date.now()) throw conflict('This demo is no longer open for booking.', 'SLOT_CLOSED');
  const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM demo_bookings WHERE slot_id = $1 AND status IN ('pending_payment','booked','attended')`, [slotId], db))!.n);
  // seats offered to waitlisted families (Phase 25) are kept for them while the offer is open
  const held4others = Number((await queryOne(`SELECT ${OFFERS('$1', '$2')} AS n`, [slotId, learnerId], db))!.n);
  if (n + held4others >= s.capacity) throw conflict('This demo is full. Please choose another time.', 'SLOT_FULL');
  const live = await queryOne(`SELECT COUNT(*) AS n FROM demo_bookings b JOIN demo_slots x ON x.id = b.slot_id WHERE b.learner_id = $1 AND b.status IN ('pending_payment','booked') AND x.starts_at > NOW(3)`, [learnerId], db);
  if (Number(live!.n) >= 2) throw conflict('This child already has two upcoming demos booked.', 'TOO_MANY_BOOKINGS');
  const id = newId();
  const price = Number(s.price_paise ?? 0);
  const discount = Math.min(price, extras.promo ? discountFor(extras.promo, price) : Math.max(0, extras.discountPaise ?? 0));
  const net = price - discount; const held = via === 'public' && net > 0;
  const hold = held ? await holdMinutesOf(orgId, db) : 0;
  const adIds = extras.adIds ? { ...(extras.adIds as object), ...(extras.userAgent ? { ua: extras.userAgent.slice(0, 300) } : {}) } : null;
  try {
    await exec(`INSERT INTO demo_bookings (id, org_id, slot_id, learner_id, booked_via, status, amount_paise, payment_status, hold_expires_at, grade, source, campaign, list_price_paise, promo_id, discount_paise, partner_id, ad_ids)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,${held ? `DATE_ADD(NOW(3), INTERVAL ${Number(hold)} MINUTE)` : 'NULL'},$9,$10,$11,$12,$13,$14,$15,$16)`,
      [id, orgId, slotId, learnerId, via, held ? 'pending_payment' : 'booked', net, held ? 'pending' : 'none', extras.grade ?? null, extras.source ?? null, extras.campaign ?? null, price, extras.promo?.id ?? null, discount, extras.partnerId ?? null, adIds ? JSON.stringify(adIds) : null], db);
    if (extras.promo) await usePromo(db, extras.promo.id);
    await exec(`UPDATE demo_waitlist SET status = 'booked' WHERE slot_id = $1 AND learner_id = $2 AND status IN ('waiting','offered')`, [slotId, learnerId], db);
  } catch (e: any) { if (e?.errno === 1062) throw conflict('This child is already booked for this demo.', 'ALREADY_BOOKED'); throw e; }
  if (held) {
    // Not a confirmed seat yet: the lead stays "interested" until the money arrives (applyDemoPayment moves it on).
    await ensureLead(db, { orgId, learnerId, actorId, fields: { lead_status: 'interested', lead_source: 'Demo booking page' } });
    await logCrmActivity(db, { orgId, learnerId, type: 'note', description: `Held a seat in the paid demo "${s.title}" (₹${net / 100}${discount ? `, ₹${discount / 100} off` : ''}); waiting for payment (${hold} min)`, staffId: actorId });
    return id;
  }
  const lead = await ensureLead(db, { orgId, learnerId, actorId, fields: { lead_status: 'demo_scheduled', lead_source: via === 'public' ? 'Demo booking page' : null } });
  if (!lead) { const cur = await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [learnerId], db); if (cur && ['new', 'contacted', 'interested', 'follow_up'].includes(cur.lead_status)) await changeStatus(db, { orgId, learnerId, to: 'demo_scheduled', actorId }); }
  if (via === 'public') await trackAd(db, { orgId, eventId: `booked:${id}`, name: 'booked', valuePaise: 0, learnerId, adIds });
  await logCrmActivity(db, { orgId, learnerId, type: 'demo_scheduled', description: `Booked the demo "${s.title}" (${via === 'public' ? 'online booking page' : 'by staff'})${discount ? ` with ₹${discount / 100} off${extras.promo ? ` (code ${(extras.promo as any).code ?? ''})` : ''}` : ''}`, staffId: actorId });
  const notify = [s.host_user_id, s.created_by].filter((x) => x && x !== actorId) as string[];
  if (notify.length) await notifyUsers(db, { orgId, userIds: notify, kind: 'demo.booked', title: `New demo booking: ${s.title}`, body: `${n + 1} of ${s.capacity} seats taken`, link: '/demo' });
  return id;
}
export default router;

// ------------------------------------------------------------------ public booking page (opt-in per organization)
export const publicDemo = Router();
publicDemo.use(limit('public demo', 60));
const slugRe = /^[a-z0-9][a-z0-9-]{1,48}$/;
async function openOrg(slug: string) {
  if (!slugRe.test(slug)) return null;
  return queryOne(`SELECT id, name, brand_app_name, brand_color, support_phone FROM organizations WHERE slug = $1 AND status = 'active' AND deleted_at IS NULL AND demo_booking_enabled = TRUE`, [slug]);
}
publicDemo.get('/demo/:slug/slots', wrap(async (req, res) => {
  const o = await openOrg(String(req.params.slug)); if (!o) throw notFound('Demo page');
  const rows = await query(`SELECT s.id, s.title, s.starts_at, s.ends_at, s.location, s.meeting_url IS NOT NULL AS online, s.price_paise / 100 AS price, s.grade_min, s.grade_max, s.kind, s.camp_days, s.sibling_discount_paise / 100 AS sibling_discount, s.capacity - ${SEATS} - ${OFFERS('s.id')} AS seats_left
      FROM demo_slots s WHERE s.org_id = $1 AND s.status = 'open' AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 30 MINUTE) AND s.starts_at < DATE_ADD(NOW(3), INTERVAL 60 DAY) HAVING seats_left > 0 ORDER BY s.starts_at LIMIT 400`, [o.id]);
  const full = await query(`SELECT s.id, s.title, s.starts_at, s.ends_at, s.location, s.meeting_url IS NOT NULL AS online, s.price_paise / 100 AS price, s.grade_min, s.grade_max,
        (SELECT COUNT(*) FROM demo_waitlist w WHERE w.slot_id = s.id AND w.status IN ('waiting','offered')) AS waiting, s.capacity - ${SEATS} - ${OFFERS('s.id')} AS seats_left
      FROM demo_slots s WHERE s.org_id = $1 AND s.status = 'open' AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 90 MINUTE) AND s.starts_at < DATE_ADD(NOW(3), INTERVAL 60 DAY) HAVING seats_left <= 0 ORDER BY s.starts_at LIMIT 20`, [o.id]);
  res.set('Cache-Control', 'no-store');
  const visible = (r: any) => Number(r.price) === 0 || paymentsConfigured();
  ok(res, { organization: o.brand_app_name || o.name, support_phone: o.support_phone ?? null, whatsapp_phone: await whatsappNumber(o.id, o.support_phone), payments: paymentsConfigured(), slots: rows.map((r) => ({ ...r, online: !!r.online, price: Number(r.price), sibling_discount: Number(r.sibling_discount ?? 0), seats_left: Number(r.seats_left) })).filter(visible),
    full: full.filter(visible).map((r) => ({ id: r.id, title: r.title, starts_at: r.starts_at, ends_at: r.ends_at, location: r.location, online: !!r.online, price: Number(r.price), grade_min: r.grade_min, grade_max: r.grade_max, waiting: Number(r.waiting) })) });
}));

const publicBody = z.object({
  slot_id: uuid, child_name: z.string().trim().min(2, 'Enter the child\'s name.').max(80), parent_name: z.string().trim().min(2, 'Enter the parent\'s name.').max(80),
  mobile: z.string().trim().min(10, 'Enter a 10 digit mobile number.').max(20), email: z.string().trim().toLowerCase().email().max(160).nullish().or(z.literal('').transform(() => null)),
  website: z.string().max(200).optional(),                       // honeypot: people never see or fill it
  grade: z.number().int().min(1).max(12).nullish(),
  source: z.string().trim().max(80).regex(/^[\w .:/@-]*$/).nullish(), campaign: z.string().trim().max(120).regex(/^[\w .:/@-]*$/).nullish(),
  promo_code: z.string().trim().max(40).nullish(), invite: z.string().trim().max(40).nullish(),     // Phase 25
  school: z.string().trim().max(30).nullish(), ad: adIdsSchema,                                       // Phase 26
});
publicDemo.post('/demo/:slug/book', limit('demo booking', 6), wrap(async (req, res) => {
  const o = await openOrg(String(req.params.slug)); if (!o) throw notFound('Demo page');
  const b = parse(publicBody, req.body);
  const confirmation = { booked: true };
  if (b.website) return void ok(res, confirmation, undefined, 201);            // a bot: look successful, do nothing
  ok(res, await publicBook(o, b, req.get('user-agent') ?? null), undefined, 201);
}));

type PublicBody = z.infer<typeof publicBody>;
/** The public booking, shared by the booking page and booking inside WhatsApp (Phase 29): same checks, seat hold, payment link and journey. */
export async function publicBook(o: { id: string; name: string; brand_app_name: string | null; brand_color: string | null }, b: PublicBody, userAgent: string | null) {
  const mobile = normalizeMobile(b.mobile);
  if (!mobile) throw badRequest('Enter a valid 10 digit mobile number.', [{ field: 'mobile', message: 'Invalid mobile number.' }]);
  const recent = await queryOne(`SELECT COUNT(*) AS n FROM demo_bookings bk JOIN learner_parents lp ON lp.learner_id = bk.learner_id JOIN parents pa ON pa.id = lp.parent_id WHERE bk.org_id = $1 AND bk.booked_via = 'public' AND pa.mobile = $2 AND bk.created_at > DATE_SUB(NOW(3), INTERVAL 1 DAY)`, [o.id, mobile]);
  if (Number(recent!.n) >= 4) throw conflict('Too many bookings from this number today. Please call us instead.', 'RATE_LIMITED');

  const slot = await queryOne(`SELECT id, title, starts_at, ends_at, meeting_url, location, branch_id, created_by, price_paise, kind, sibling_discount_paise FROM demo_slots WHERE id = $1 AND org_id = $2`, [b.slot_id, o.id]);
  if (!slot) throw notFound('Demo slot');
  const ref = await referrerOf(o.id, b.invite);
  const school = await partnerByCode(o.id, b.school);
  if (school?.promo_active && school.promo_code && !b.promo_code) b.promo_code = school.promo_code;   // the school's offer applies by itself
  const listPaid = Number(slot.price_paise) > 0;
  if (listPaid && !paymentsConfigured() && !b.promo_code && !(school?.promo_active && school.promo_code)) throw conflict('Online payment is not available for this session right now. Please call us to book.', 'PAYMENTS_OFF');
  const creator = slot.created_by ? await queryOne(`SELECT id, email, full_name FROM users WHERE id = $1`, [slot.created_by]) : null;
  if (!creator) throw conflict('Booking is not available right now. Please call us.', 'UNAVAILABLE');
  // the lead is created on behalf of whoever published the slot (visible in the audit trail), never anonymously
  const actor = { id: creator.id, email: creator.email, fullName: creator.full_name, userOrgId: o.id, roles: ['org_admin'], isSuperAdmin: false, permissions: new Set<string>(), access: { orgWide: true, branchIds: [], teacher: false, ownLearnerIds: [] }, sessionId: '' } as unknown as AuthUser;

  const bookingId = await tx(async (db) => {
    // an existing child of this parent with the same name is reused; otherwise a new profile (siblings share the parent)
    const sameChild = await queryOne(`SELECT l.id FROM learners l JOIN learner_parents lp ON lp.learner_id = l.id JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL
        WHERE l.org_id = $1 AND l.deleted_at IS NULL AND pa.mobile = $2 AND LOWER(TRIM(l.full_name)) = LOWER($3) LIMIT 1`, [o.id, mobile, b.child_name], db);
    let learnerId = sameChild?.id as string | undefined;
    if (!learnerId) {
      const l = await createLearner(db, { user: actor, orgId: o.id }, { full_name: b.child_name, branch_id: slot.branch_id ?? null, parent: { full_name: b.parent_name, mobile, email: b.email ?? null, relationship: 'guardian' } }, null);
      learnerId = l.id;
    }
    // Phase 25: a promo code, or else the invite link's friend discount (never both)
    const promo = b.promo_code ? await lockPromo(db, o.id, b.promo_code) : null;
    let refDisc = !promo && ref && ref.learner_id !== learnerId ? Number((await queryOne(`SELECT demo_referral_discount FROM organizations WHERE id = $1`, [o.id], db))!.demo_referral_discount) : 0;
    // Phase 30: a brother or sister on the same camp gets the sibling discount (never on top of a promo code)
    if (!promo && Number(slot.sibling_discount_paise ?? 0) > 0) {
      const sib = await queryOne(`SELECT 1 FROM demo_bookings bk JOIN learner_parents lp ON lp.learner_id = bk.learner_id JOIN parents pa ON pa.id = lp.parent_id
          WHERE bk.slot_id = $1 AND pa.mobile = $2 AND bk.learner_id <> $3 AND bk.status IN ('pending_payment','booked') LIMIT 1`, [slot.id, mobile, learnerId], db);
      if (sib) refDisc = Math.max(refDisc, Number(slot.sibling_discount_paise));
    }
    const net = Number(slot.price_paise) - Math.min(Number(slot.price_paise), promo ? discountFor(promo, Number(slot.price_paise)) : refDisc);
    if (net > 0 && !paymentsConfigured()) throw conflict('Online payment is not available for this session right now. Please call us to book.', 'PAYMENTS_OFF');
    const bookingId = await book(db, o.id, b.slot_id, learnerId!, 'public', null, { grade: b.grade ?? null, source: b.source ?? (school ? `school:${school.code}`.toLowerCase() : ref ? 'referral' : null), campaign: b.campaign ?? (ref ? `invite:${b.invite}`.slice(0, 120) : null), promo, discountPaise: refDisc, partnerId: school?.id ?? null, adIds: b.ad ?? null, userAgent });
    await recordReferral(db, o.id, learnerId!, ref);
    if (school) await exec(`UPDATE crm_leads SET partner_id = COALESCE(partner_id, $2) WHERE learner_id = $1`, [learnerId, school.id], db);
    if (net === 0 && b.email && emailConfigured()) {
      await queueMessage({ orgId: o.id, orgName: o.brand_app_name || o.name, color: o.brand_color ?? undefined, to: b.email, toName: b.parent_name, subject: `Your demo class is booked: ${slot.title}`, category: 'transactional', learnerId,
        paragraphs: [`Hi ${b.parent_name}, ${b.child_name}'s demo class is booked.`, `${slot.title} · ${new Date(slot.starts_at).toUTCString().replace(' GMT', ' UTC')}`, slot.meeting_url ? `Join online: ${slot.meeting_url}` : (slot.location ? `Where: ${slot.location}` : 'We will share the details before the class.'), 'Please arrive 10 minutes early. See you there!'], button: { label: 'View my booking', url: manageUrl(bookingId) }, dedupeKey: `demo:${b.slot_id}:${learnerId}` }, db);
    }
    await audit({ orgId: o.id, actor: creator as any, action: 'demo.booked_publicly', entityType: 'learner', entityId: learnerId!, next: { slot_id: b.slot_id, paid: listPaid, source: b.source ?? null, promo: b.promo_code ?? null, invite: b.invite ?? null }, }, db);
    return bookingId;
  });
  const bk = await queryOne(`SELECT status, amount_paise, discount_paise FROM demo_bookings WHERE id = $1`, [bookingId]);
  const paid = bk!.status === 'pending_payment';
  const payUrl = paid ? await createSeatLink(bookingId) : null;   // outside the transaction: it calls Razorpay
  return { booked: true, status: paid ? 'pending_payment' : 'booked', pay_url: payUrl, manage_url: manageUrl(bookingId), price: Number(bk!.amount_paise) / 100, discount: Number(bk!.discount_paise) / 100, title: slot.title, starts_at: slot.starts_at, ends_at: slot.ends_at, online: !!slot.meeting_url, location: slot.location, join_url: paid ? null : (slot.meeting_url ?? null) };
}
