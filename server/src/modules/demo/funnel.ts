import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Params, exec, newId, pool, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { appUrl } from '../../lib/appurl.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { normalizeMobile } from '../../lib/phone.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm, type AuthUser } from '../../middleware/auth.js';
import { queueMessage, validEmail } from '../email/outbox.js';
import { isConfigured as emailConfigured } from '../email/provider.js';
import { applyPayment, orgInfo } from '../fees/service.js';
import { getPaymentProvider, isConfigured as paymentsConfigured } from '../fees/razorpay.js';
import { rupees } from '../fees/money.js';
import { createFollowUp, ensureLead, logCrmActivity, CLOSED_STATUSES } from '../crm/service.js';
import { changeStatus } from '../crm/routes.js';
import { createLearner } from '../learners/service.js';

/**
 * Phase 24 — the demo funnel on top of Phase 14 demo classes:
 *  • paid demo workshops (Razorpay payment link, seat held while the parent pays, money recorded in Fees as credit),
 *  • website enquiries that start a nurture journey, round-robin counsellor assignment,
 *  • a signed self-service link for parents (see the booking, pay, reschedule, cancel, ask for the next step, add to calendar),
 *  • team alert e-mails, funnel numbers, and one-click set-up of the recommended automatic-journey rules.
 */

// ------------------------------------------------------------------ signed manage links (no token is stored: an HMAC of the booking id)
const sign = (id: string) => crypto.createHmac('sha256', env.JWT_SECRET).update(`demo-manage|${id}`).digest('base64url').slice(0, 24);
export const manageToken = (bookingId: string) => `${bookingId}.${sign(bookingId)}`;
export const manageUrl = (bookingId: string) => `${appUrl()}/book-demo/manage/${manageToken(bookingId)}`;
export function parseManageToken(token: string): string | null {
  const [id, s] = String(token).split('.');
  if (!id || !s || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const want = sign(id);
  return s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)) ? id : null;
}

// ------------------------------------------------------------------ helpers
const fmtWhen = (d: unknown, tz: string) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(String(d)));
const priceLabel = (paise: number) => (paise > 0 ? rupees(paise).replace(/\.00$/, '') : 'Free');
const methodOf = (m: unknown) => ({ upi: 'upi', card: 'card', netbanking: 'bank_transfer', bank_transfer: 'bank_transfer' } as Record<string, string>)[String(m)] ?? 'online';

async function brandOf(orgId: string, db?: Db) {
  const o = await queryOne(`SELECT name, slug, brand_app_name, brand_color, demo_alert_emails, demo_hold_minutes, timezone FROM organizations WHERE id = $1`, [orgId], db);
  return { name: (o?.brand_app_name || o?.name) as string, slug: o?.slug as string, color: (o?.brand_color ?? undefined) as string | undefined, alerts: String(o?.demo_alert_emails ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(validEmail), hold: Number(o?.demo_hold_minutes ?? 20), tz: (o?.timezone as string) || 'Asia/Kolkata' };
}

/** E-mail the team inboxes set in Demo classes → Settings (transactional: staff always get these). */
export async function alertTeam(db: Db, orgId: string, a: { subject: string; paragraphs: string[]; link?: string; key: string }) {
  if (!emailConfigured()) return;
  const b = await brandOf(orgId, db);
  for (const to of b.alerts) {
    await queueMessage({ orgId, orgName: b.name, color: b.color, to, subject: a.subject, paragraphs: a.paragraphs, button: a.link ? { label: 'Open in Robokalam OS', url: a.link } : null, category: 'transactional', dedupeKey: `alert:${a.key}:${to}` }, db);
  }
}

/** Primary parent of a learner (name, mobile, e-mail). */
async function parentOf(learnerId: string, db?: Db) {
  return queryOne(`SELECT pa.full_name, pa.mobile, pa.email FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $1 ORDER BY lp.is_primary DESC, lp.created_at LIMIT 1`, [learnerId], db);
}

/** An org admin to act for public requests that have no slot (enquiries), so the audit trail always names a person. */
export async function actingAdmin(orgId: string, db?: Db) {
  const u = await queryOne(`SELECT u.id, u.email, u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
    WHERE u.org_id = $1 AND r.code = 'org_admin' AND u.status = 'active' AND u.deleted_at IS NULL ORDER BY u.created_at LIMIT 1`, [orgId], db);
  return u as { id: string; email: string; full_name: string } | null;
}
export const asActor = (u: { id: string; email: string; full_name: string }, orgId: string) =>
  ({ id: u.id, email: u.email, fullName: u.full_name, userOrgId: orgId, roles: ['org_admin'], isSuperAdmin: false, permissions: new Set<string>(), access: { orgWide: true, branchIds: [], teacher: false, ownLearnerIds: [] }, sessionId: '' } as unknown as AuthUser);

/** Counsellor with the fewest open leads (round-robin by load). Null when the school has no active counsellor. */
async function nextCounsellor(orgId: string, db: Db): Promise<string | null> {
  const c = await queryOne(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id AND r.code = 'counsellor'
      WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL
      ORDER BY (SELECT COUNT(*) FROM crm_leads l WHERE l.counsellor_user_id = u.id AND l.lead_status NOT IN ('converted','not_interested','lost')), u.created_at LIMIT 1`, [orgId], db);
  return (c?.id as string) ?? null;
}

// ------------------------------------------------------------------ payments
/**
 * A Razorpay payment link for a held seat was paid (webhook, or found by the reconciliation pass). Idempotent.
 * Returns null when the link is not a demo seat (so the fees webhook keeps its own handling).
 */
export async function applyDemoPayment(db: Db, linkId: string, pay: { id: string; amount: number; method?: string | null }): Promise<string | null> {
  const b = await queryOne(`SELECT b.*, s.title, s.starts_at, s.ends_at, s.meeting_url, s.location, s.host_user_id, s.created_by AS slot_creator FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.provider_link_id = $1 FOR UPDATE`, [linkId], db);
  if (!b) return null;
  if (b.payment_status === 'paid') return 'duplicate';
  const brand = await brandOf(b.org_id, db);
  const applied = await applyPayment(db, b.org_id, { learnerId: b.learner_id, amountPaise: Number(pay.amount) || Number(b.amount_paise), method: methodOf(pay.method) as any, provider: 'razorpay', providerPaymentId: String(pay.id), linkId: null, paidAt: new Date(), reference: String(pay.id), note: `Demo workshop: ${b.title}`, creditOnly: true, allowCredit: true, recordedBy: null });
  const payment = applied.payment as { id: string; receipt_no: string };
  // Money that arrives after the hold expired still gets its seat back (a paying family is never turned away for a few minutes).
  const late = b.status === 'expired' || b.status === 'cancelled';
  await exec(`UPDATE demo_bookings SET status = 'booked', payment_status = 'paid', paid_at = NOW(3), payment_id = $2, hold_expires_at = NULL, status_changed_at = NOW(3) WHERE id = $1`, [b.id, payment.id], db);
  const lead = await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [b.learner_id], db);
  if (lead && ['new', 'contacted', 'interested', 'follow_up'].includes(lead.lead_status)) await changeStatus(db, { orgId: b.org_id, learnerId: b.learner_id, to: 'demo_scheduled', actorId: null });
  await logCrmActivity(db, { orgId: b.org_id, learnerId: b.learner_id, type: 'demo_scheduled', description: `Paid ${rupees(Number(pay.amount) || Number(b.amount_paise))} for the demo "${b.title}" (receipt ${payment.receipt_no})${late ? ' after the seat hold had expired' : ''}`, staffId: null });
  const notify = [b.host_user_id, b.slot_creator].filter(Boolean) as string[];
  if (notify.length) await notifyUsers(db, { orgId: b.org_id, userIds: [...new Set(notify)], kind: 'demo.paid', title: `Demo paid: ${b.title}`, body: `${rupees(Number(pay.amount) || Number(b.amount_paise))} received`, link: '/demo' });
  const parent = await parentOf(b.learner_id, db);
  const child = await queryOne(`SELECT full_name FROM learners WHERE id = $1`, [b.learner_id], db);
  if (parent?.email && emailConfigured()) {
    await queueMessage({ orgId: b.org_id, orgName: brand.name, color: brand.color, to: parent.email, toName: parent.full_name, subject: `Confirmed: ${b.title}`, category: 'transactional', learnerId: b.learner_id, dedupeKey: `demo-paid:${b.id}`,
      paragraphs: [`Hi ${parent.full_name}, thank you! ${child?.full_name ?? 'Your child'}'s seat is confirmed.`, `${b.title} · ${fmtWhen(b.starts_at, brand.tz)}`, b.meeting_url ? 'The online link is on your booking page.' : (b.location ? `Where: ${b.location}` : 'We will share the details before the class.'), `Paid ${rupees(Number(pay.amount) || Number(b.amount_paise))} · receipt ${payment.receipt_no}.`],
      button: { label: 'View my booking', url: manageUrl(b.id) } }, db);
  }
  await alertTeam(db, b.org_id, { key: `paid:${b.id}`, subject: `💰 Demo paid: ${child?.full_name ?? 'a child'} — ${b.title}`, paragraphs: [`${rupees(Number(pay.amount) || Number(b.amount_paise))} received (receipt ${payment.receipt_no}).`, `${b.title} · ${fmtWhen(b.starts_at, brand.tz)}`, `Parent: ${parent?.full_name ?? '—'} · ${parent?.mobile ?? ''}`], link: `${appUrl()}/learners/${b.learner_id}` });
  await (await import('./ads.js')).trackAd(db, { orgId: b.org_id, eventId: `paid:${b.id}`, name: 'paid', valuePaise: Number(pay.amount) || Number(b.amount_paise), learnerId: b.learner_id, adIds: b.ad_ids });
  await audit({ orgId: b.org_id, actor: null, action: 'demo.booking_paid', entityType: 'demo_booking', entityId: b.id, next: { payment_id: payment.id, late } }, db);
  return 'demo_paid';
}

/** The provider says a link expired or was cancelled: release a seat that is still only held. */
export async function expireDemoLink(db: Db, linkId: string) {
  const r = await exec(`UPDATE demo_bookings SET status = 'expired', payment_status = 'none', hold_expires_at = NULL, status_changed_at = NOW(3) WHERE provider_link_id = $1 AND status = 'pending_payment'`, [linkId], db);
  return r.affectedRows > 0;
}

/** One pass: release seats whose hold ran out — after first asking the provider whether the money actually arrived. */
/**
 * A parent picked a time but has not paid yet: one WhatsApp message while the seat is still held, with the same payment link.
 * Sent once per booking, only while WhatsApp's 24-hour window is open for one of the family's numbers (no template needed),
 * and never after the hold has run out. Set organizations.demo_nudge_minutes to 0 to switch it off.
 */
export async function runBookingNudgeOnce() {
  const due = await query(`SELECT b.id, b.org_id, b.learner_id, b.pay_url, b.hold_expires_at, s.title, s.starts_at, l.full_name AS child, o.timezone
      FROM demo_bookings b JOIN organizations o ON o.id = b.org_id JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id
     WHERE b.status = 'pending_payment' AND b.nudged_at IS NULL AND b.pay_url IS NOT NULL AND o.demo_nudge_minutes > 0
       AND b.created_at <= DATE_SUB(NOW(3), INTERVAL o.demo_nudge_minutes MINUTE) AND b.hold_expires_at > DATE_ADD(NOW(3), INTERVAL 2 MINUTE)
     ORDER BY b.created_at LIMIT 100`);
  let sent = 0;
  for (const b of due) {
    try {
      // claim it first, so two workers (or a slow send) can never message twice
      const claimed = await exec(`UPDATE demo_bookings SET nudged_at = NOW(3) WHERE id = $1 AND nudged_at IS NULL AND status = 'pending_payment'`, [b.id]);
      if (!claimed.affectedRows) continue;
      const c = await queryOne(`SELECT c.phone FROM wa_contacts c WHERE c.org_id = $1 AND c.last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)
          AND c.phone IN (SELECT l.mobile FROM learners l WHERE l.id = $2 UNION SELECT pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $2)
          ORDER BY c.last_in_at DESC LIMIT 1`, [b.org_id, b.learner_id]);
      if (!c) continue;
      const tz = b.timezone || 'Asia/Kolkata';
      const at = (d: unknown, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, ...o }).format(new Date(String(d)));
      const first = String(b.child).split(/\s+/)[0];
      const { AFTER_PAY_NOTE } = await import('./paycheck.js');
      const text = `${first}'s seat for ${b.title} on ${at(b.starts_at, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })} is still held for you until ${at(b.hold_expires_at, { hour: 'numeric', minute: '2-digit', hour12: true })}. Pay here to confirm it: ${b.pay_url}\n${AFTER_PAY_NOTE}`;
      const { runWithCtx } = await import('../engage/context.js'); const { send } = await import('../bots/runtime.js');
      const r = await runWithCtx({ orgId: b.org_id }, () => send(c.phone, { type: 'text', text }, { orgId: b.org_id }));
      if (r.ok) { sent++; await logCrmActivity(pool, { orgId: b.org_id, learnerId: b.learner_id, type: 'note', description: 'Reminded on WhatsApp to finish paying for the held demo seat', staffId: null }).catch(() => undefined); }
    } catch (e) { logger.error({ err: e, booking: b.id }, 'demo funnel: could not send the unpaid-seat reminder'); }
  }
  return { nudged: sent };
}

export async function runDemoFunnelOnce() {
  await runBookingNudgeOnce().catch((e) => logger.error({ err: e }, 'demo funnel: unpaid-seat reminders failed'));
  await (await import('../events/index.js')).runEventsOnce().catch((e) => logger.error({ err: e }, 'events: worker failed'));   // Phase 45
  const due = await query(`SELECT id, org_id, learner_id, provider_link_id FROM demo_bookings WHERE status = 'pending_payment' AND hold_expires_at < NOW(3) ORDER BY hold_expires_at LIMIT 100`);
  const out = { checked: due.length, paid: 0, released: 0 };
  const provider = getPaymentProvider();
  for (const b of due) {
    try {
      const st = b.provider_link_id && provider.getLink ? await provider.getLink(b.provider_link_id) : null;
      const captured = st?.payments.find((p) => p.status === 'captured');
      if (st && (st.status === 'paid' || captured)) {
        const r = await tx((db) => applyDemoPayment(db, b.provider_link_id, { id: captured?.id ?? `link:${b.provider_link_id}`, amount: captured?.amount ?? 0, method: captured?.method }));
        if (r === 'demo_paid') { out.paid++; await (await import('./paycheck.js')).tellPaidOnWhatsApp(b.provider_link_id).catch(() => false); }
        continue;
      }
      const released = await tx(async (db) => {
        const r = await exec(`UPDATE demo_bookings SET status = 'expired', payment_status = 'none', hold_expires_at = NULL, status_changed_at = NOW(3) WHERE id = $1 AND status = 'pending_payment'`, [b.id], db);
        if (r.affectedRows) await logCrmActivity(db, { orgId: b.org_id, learnerId: b.learner_id, type: 'note', description: 'Seat hold expired: the demo was not paid in time', staffId: null });
        return r.affectedRows > 0;
      });
      if (released) { out.released++; if (b.provider_link_id) await provider.cancelLink(b.provider_link_id); }
    } catch (e) { logger.error({ err: e, booking: b.id }, 'demo funnel: could not process a held seat'); }
  }
  return out;
}

let timer: NodeJS.Timeout | null = null; let busy = false;
export function startDemoFunnelWorker() {
  if (env.NODE_ENV === 'test' || timer) return;
  timer = setInterval(async () => { if (busy) return; busy = true; try { const r = await runDemoFunnelOnce(); if (r.paid || r.released) logger.info(r, 'demo seat holds processed'); const w = await (await import('./growth.js')).runWaitlistOnce(); if (w.offered) logger.info(w, 'waitlist seats offered'); await (await import('./enrol.js')).runEnrolOnce(); await (await import('./ads.js')).runAdEventsOnce(); const n = await (await import('./avail.js')).runAvailabilityOnce(); if (n) logger.info({ opened: n }, 'demo hours: slots opened'); await (await import('./desk.js')).runDigestsOnce(); await (await import('../bots/runtime.js')).runBotWaitsOnce(); const team = await import('../bots/team.js'); await team.runInboxSlaOnce(); await team.runInboxAiOnce(); const q = await (await import('../bots/sequences.js')).runSequencesOnce(); if (q.sent || q.added) logger.info(q, 'drip sequences'); const cr = await (await import('../sales/index.js')).runCallRemindersOnce(); if (cr.sent) logger.info(cr, 'call reminders sent'); const p64 = await import('../p64/index.js'); await p64.runP64Once(); } catch (e) { logger.error({ err: e }, 'demo funnel pass failed'); } finally { busy = false; } }, 60_000);
  timer.unref();
}
export function stopDemoFunnelWorker() { if (timer) clearInterval(timer); timer = null; }

/** Make the Razorpay link for a held seat (outside any transaction: it calls out to Razorpay). On failure the seat is released. */
export async function createSeatLink(bookingId: string) {
  const b = await queryOne(`SELECT b.id, b.org_id, b.amount_paise, b.hold_expires_at, s.title, l.full_name AS child FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id WHERE b.id = $1`, [bookingId]);
  if (!b) throw notFound('Booking');
  const parent = await parentOf(b.learner_id ?? '') ?? await queryOne(`SELECT pa.full_name, pa.mobile, pa.email FROM demo_bookings bk JOIN learner_parents lp ON lp.learner_id = bk.learner_id JOIN parents pa ON pa.id = lp.parent_id WHERE bk.id = $1 ORDER BY lp.is_primary DESC LIMIT 1`, [bookingId]);
  // Razorpay needs a link to live at least ~15 minutes; the seat itself is released by our own hold timer.
  const expiresAt = new Date(Math.max(new Date(b.hold_expires_at).getTime(), Date.now() + 16 * 60_000) + 5 * 60_000);
  const r = await getPaymentProvider().createLink({ amountPaise: Number(b.amount_paise), referenceId: `demo-${b.id.replace(/-/g, '').slice(0, 30)}`, description: `${b.title} — ${b.child}`, expiresAt, customer: { name: parent?.full_name ?? b.child, contact: parent?.mobile ?? null, email: parent?.email ?? null }, callbackUrl: manageUrl(b.id) });
  if (!r.ok) {
    await exec(`UPDATE demo_bookings SET status = 'expired', payment_status = 'none', hold_expires_at = NULL, status_changed_at = NOW(3) WHERE id = $1 AND status = 'pending_payment'`, [b.id]);
    logger.warn({ code: r.code }, 'demo: could not create a payment link; seat released');
    throw conflict('Online payment is not available right now. Please try again in a few minutes or call us.', 'PAYMENT_UNAVAILABLE');
  }
  await exec(`UPDATE demo_bookings SET provider_link_id = $2, pay_url = $3 WHERE id = $1`, [b.id, r.id, r.shortUrl]);
  return r.shortUrl;
}

// ------------------------------------------------------------------ public routes (mounted at /api/public)
export const publicFunnel = Router();
publicFunnel.use('/demo', limit('public demo funnel', 60));
const slugRe = /^[a-z0-9][a-z0-9-]{1,48}$/;
async function openOrg(slug: string) {
  if (!slugRe.test(slug)) return null;
  return queryOne(`SELECT id, name, brand_app_name, brand_color FROM organizations WHERE slug = $1 AND status = 'active' AND deleted_at IS NULL AND demo_booking_enabled = TRUE`, [slug]);
}
const sourceSchema = z.string().trim().max(80).regex(/^[\w .:/@-]*$/).nullish().or(z.literal('').transform(() => null));

export const enquiryBody = z.object({
  child_name: z.string().trim().min(2, 'Enter the child\'s name.').max(80), parent_name: z.string().trim().min(2, 'Enter the parent\'s name.').max(80),
  mobile: z.string().trim().min(10, 'Enter a 10 digit mobile number.').max(20), email: z.string().trim().toLowerCase().email().max(160).nullish().or(z.literal('').transform(() => null)),
  grade: z.number().int().min(1).max(12).nullish(), interest: z.string().trim().max(60).nullish(), message: z.string().trim().max(500).nullish(),
  source: sourceSchema, campaign: sourceSchema, website: z.string().max(200).optional(),
  school: z.string().trim().max(30).nullish(), ad: z.any().optional(),   // Phase 26
});

/** Find the parent's child by name or create the learner + parent (siblings share the parent). Mirrors the Phase 14 booking. */
export async function findOrCreateChild(db: Db, orgId: string, actor: AuthUser, a: { child_name: string; parent_name: string; mobile: string; email: string | null; branch_id?: string | null }) {
  const same = await queryOne(`SELECT l.id FROM learners l JOIN learner_parents lp ON lp.learner_id = l.id JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL
      WHERE l.org_id = $1 AND l.deleted_at IS NULL AND pa.mobile = $2 AND LOWER(TRIM(l.full_name)) = LOWER($3) LIMIT 1`, [orgId, a.mobile, a.child_name], db);
  if (same) return same.id as string;
  const l = await createLearner(db, { user: actor, orgId }, { full_name: a.child_name, branch_id: a.branch_id ?? null, parent: { full_name: a.parent_name, mobile: a.mobile, email: a.email, relationship: 'guardian' } } as any, null);
  return l.id as string;
}

publicFunnel.post('/demo/:slug/enquire', limit('demo enquiry', 6), wrap(async (req, res) => {
  const o = await openOrg(String(req.params.slug)); if (!o) throw notFound('Demo page');
  const b = parse(enquiryBody, req.body);
  if (b.website) return void ok(res, { received: true }, undefined, 201);                       // honeypot
  await publicEnquiry(o, b, req.get('user-agent') ?? null);
  ok(res, { received: true }, undefined, 201);
}));

/** What a parent sees on the self-service page. Only this booking, nothing about anyone else. */
async function loadManaged(bookingId: string) {
  return queryOne(`SELECT b.id, b.org_id, b.learner_id, b.status, b.payment_status, b.amount_paise, b.hold_expires_at, b.pay_url, b.paid_at, b.reschedule_count, b.slot_id, b.confirmed_at,
      s.title, s.starts_at, s.ends_at, s.meeting_url, s.location, s.price_paise, s.course_id, l.full_name AS child, o.slug, COALESCE(o.brand_app_name, o.name) AS org_name, o.timezone, o.id AS org_id_, o.support_phone
    FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id JOIN organizations o ON o.id = b.org_id WHERE b.id = $1`, [bookingId]);
}
export const canReschedule = (m: any) => (m.status === 'booked' && new Date(m.starts_at).getTime() > Date.now() + 2 * 3600_000 && m.reschedule_count < 2) || m.status === 'no_show';

/** Other open sessions at the same price this booking may move to (none when it can no longer be moved). */
export async function otherSlots(m: any): Promise<any[]> {
  return canReschedule(m) ? query(`SELECT s.id, s.title, s.starts_at, s.location, s.meeting_url IS NOT NULL AS online, s.capacity - (SELECT COUNT(*) FROM demo_bookings x WHERE x.slot_id = s.id AND x.status IN ('pending_payment','booked','attended')) AS seats_left
      FROM demo_slots s WHERE s.org_id = $1 AND s.status = 'open' AND s.id <> $2 AND s.price_paise = $3 AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 2 HOUR) AND s.starts_at < DATE_ADD(NOW(3), INTERVAL 60 DAY) HAVING seats_left > 0 ORDER BY s.starts_at LIMIT 30`,
    [m.org_id, m.slot_id, m.payment_status === 'paid' ? Number(m.amount_paise) : Number(m.price_paise)]) : [];
}

publicFunnel.get('/demo/manage/:token', wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  const m = await loadManaged(id); if (!m) throw notFound('Booking');
  const live = ['booked', 'attended'].includes(m.status);
  const slots = await otherSlots(m);
  const courses = m.status === 'attended' ? await query(`SELECT c.id, c.name FROM courses c WHERE c.org_id = $1 AND c.deleted_at IS NULL AND c.status = 'active' ORDER BY c.name LIMIT 50`, [m.org_id]).catch(() => query(`SELECT c.id, c.name FROM courses c WHERE c.org_id = $1 ORDER BY c.name LIMIT 50`, [m.org_id])) : [];
  const asked = m.status === 'attended' ? !!(await queryOne(`SELECT 1 FROM crm_activities WHERE learner_id = $1 AND type = 'follow_up' AND description LIKE 'Asked for the next step%' LIMIT 1`, [m.learner_id])) : false;
  res.set('Cache-Control', 'no-store');
  const extra = await (await import('./after.js')).afterBlocks({ id: m.id, org_id: m.org_id, learner_id: m.learner_id, status: m.status, payment_status: m.payment_status, amount_paise: Number(m.amount_paise), starts_at: m.starts_at });
  ok(res, {
    ...extra,
    organization: m.org_name, whatsapp_phone: await (await import('../../lib/waNumber.js')).whatsappNumber(m.org_id_, m.support_phone), slug: m.slug, child_first_name: String(m.child).split(/\s+/)[0],
    booking: { status: m.status, payment_status: m.payment_status, amount: Number(m.amount_paise) / 100, title: m.title, starts_at: m.starts_at, ends_at: m.ends_at, online: !!m.meeting_url, location: m.location,
      join_url: live && m.payment_status !== 'pending' ? m.meeting_url : null, pay_url: m.status === 'pending_payment' && m.pay_url && new Date(m.hold_expires_at).getTime() > Date.now() ? m.pay_url : null, hold_expires_at: m.status === 'pending_payment' ? m.hold_expires_at : null, confirmed: !!m.confirmed_at },
    can_reschedule: canReschedule(m), can_cancel: m.status === 'booked' && new Date(m.starts_at).getTime() > Date.now(), slots: slots.map((s) => ({ ...s, online: !!s.online, seats_left: Number(s.seats_left) })),
    next_step: m.status === 'attended' ? { courses, already_requested: asked } : null,
  });
}));

publicFunnel.post('/demo/manage/:token/reschedule', limit('demo change', 10), wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  const b = parse(z.object({ slot_id: uuid }), req.body);
  ok(res, await moveBooking(id, b.slot_id, 'page'));
}));

export async function moveBooking(id: string, slotId: string, via: 'page' | 'whatsapp') {
  return tx(async (db) => {
    const m = await queryOne(`SELECT b.*, s.starts_at, s.title, s.price_paise FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.id = $1 FOR UPDATE`, [id], db);
    if (!m) throw notFound('Booking');
    if (!canReschedule(m)) throw conflict('This booking can no longer be moved online. Please call us.', 'CANNOT_RESCHEDULE');
    const s = await queryOne(`SELECT id, title, status, starts_at, capacity, price_paise FROM demo_slots WHERE id = $1 AND org_id = $2 FOR UPDATE`, [slotId, m.org_id], db);
    if (!s || s.status !== 'open' || new Date(s.starts_at).getTime() < Date.now() + 2 * 3600_000) throw conflict('That time is no longer available.', 'SLOT_CLOSED');
    const price = m.payment_status === 'paid' ? Number(m.amount_paise) : Number(m.price_paise);
    if (Number(s.price_paise) !== price) throw conflict('Choose a session with the same price.', 'PRICE_MISMATCH');
    const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM demo_bookings WHERE slot_id = $1 AND status IN ('pending_payment','booked','attended')`, [s.id], db))!.n);
    if (n >= s.capacity) throw conflict('That session just filled up. Please choose another.', 'SLOT_FULL');
    try { await exec(`UPDATE demo_bookings SET slot_id = $2, status = 'booked', reschedule_count = reschedule_count + 1, status_changed_at = NOW(3) WHERE id = $1`, [id, s.id], db); }
    catch (e: any) { if (e?.errno === 1062) throw conflict('Your child is already booked for that session.', 'ALREADY_BOOKED'); throw e; }
    await logCrmActivity(db, { orgId: m.org_id, learnerId: m.learner_id, type: 'demo_scheduled', description: `Parent moved the demo${via === 'whatsapp' ? ' on WhatsApp' : ''} from "${m.title}" to "${s.title}" (${new Date(s.starts_at).toISOString().slice(0, 16).replace('T', ' ')} UTC)`, staffId: null });
    const lead = await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [m.learner_id], db);
    if (lead && ['new', 'contacted', 'interested', 'follow_up'].includes(lead.lead_status)) await changeStatus(db, { orgId: m.org_id, learnerId: m.learner_id, to: 'demo_scheduled', actorId: null });
    await audit({ orgId: m.org_id, actor: null, action: 'demo.booking_rescheduled', entityType: 'demo_booking', entityId: id, previous: { slot_id: m.slot_id }, next: { slot_id: s.id } }, db);
    return { title: s.title, starts_at: s.starts_at };
  });
}

/** The family cancels (booking page link, or "Can't make it" on WhatsApp): the seat goes back (the waitlist picks it up) and the counsellor follows up. */
export async function cancelByParent(db: Db, id: string, via: 'page' | 'whatsapp') {
  const m = await queryOne(`SELECT b.*, s.starts_at, s.title FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.id = $1 FOR UPDATE`, [id], db);
  if (!m) throw notFound('Booking');
  if (m.status !== 'booked' || new Date(m.starts_at).getTime() < Date.now()) throw conflict('This booking cannot be cancelled online.', 'CANNOT_CANCEL');
  await exec(`UPDATE demo_bookings SET status = 'cancelled', status_changed_at = NOW(3) WHERE id = $1`, [id], db);
  await logCrmActivity(db, { orgId: m.org_id, learnerId: m.learner_id, type: 'note', description: `Parent cancelled the demo "${m.title}"${via === 'whatsapp' ? ' on WhatsApp' : ''}${m.payment_status === 'paid' ? ` (paid ${rupees(Number(m.amount_paise))}: refund or keep as credit)` : ''}`, staffId: null });
  const lead = await queryOne(`SELECT counsellor_user_id FROM crm_leads WHERE learner_id = $1 AND lead_status NOT IN ('converted','not_interested','lost')`, [m.learner_id], db);
  if (lead?.counsellor_user_id) await createFollowUp(db, { orgId: m.org_id, learnerId: m.learner_id, assignedTo: lead.counsellor_user_id, dueAt: new Date(Date.now() + 3600_000), note: m.payment_status === 'paid' ? `Cancelled a paid demo: offer another slot, or refund ${rupees(Number(m.amount_paise))}` : 'Cancelled the demo: offer another slot', actorId: lead.counsellor_user_id, quiet: true });
  const child = await queryOne(`SELECT full_name FROM learners WHERE id = $1`, [m.learner_id], db);
  await alertTeam(db, m.org_id, { key: `cancel:${id}`, subject: `Demo cancelled by parent: ${child?.full_name ?? ''} — ${m.title}`, paragraphs: [m.payment_status === 'paid' ? `They paid ${rupees(Number(m.amount_paise))}. Offer another slot or refund it (Fees → Payments).` : 'Offer another slot.'], link: `${appUrl()}/learners/${m.learner_id}` });
  await audit({ orgId: m.org_id, actor: null, action: 'demo.booking_cancelled_by_parent', entityType: 'demo_booking', entityId: id, next: { via } }, db);
  return m;
}

publicFunnel.post('/demo/manage/:token/cancel', limit('demo change', 10), wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  await tx((db) => cancelByParent(db, id, 'page'));
  ok(res, { cancelled: true });
}));

/** "We'll be there": the family confirms a live booking (page button or WhatsApp tap). Idempotent. */
export async function confirmBooking(db: Db, id: string, via: 'page' | 'whatsapp' | 'staff') {
  const m = await queryOne(`SELECT b.id, b.org_id, b.learner_id, b.status, b.confirmed_at, s.starts_at, s.title FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.id = $1 FOR UPDATE`, [id], db);
  if (!m || m.status !== 'booked' || new Date(m.starts_at).getTime() < Date.now()) return null;
  if (!m.confirmed_at) {
    await exec(`UPDATE demo_bookings SET confirmed_at = NOW(3), confirm_via = $2 WHERE id = $1`, [id, via], db);
    await logCrmActivity(db, { orgId: m.org_id, learnerId: m.learner_id, type: 'note', description: `Confirmed they are coming to "${m.title}"${via === 'whatsapp' ? ' (WhatsApp)' : via === 'page' ? ' (booking page)' : ''}`, staffId: null });
  }
  return m;
}
publicFunnel.post('/demo/manage/:token/confirm', limit('demo change', 10), wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  const m = await tx((db) => confirmBooking(db, id, 'page'));
  if (!m) throw conflict('This booking cannot be confirmed now.', 'CANNOT_CONFIRM');
  ok(res, { confirmed: true });
}));

publicFunnel.post('/demo/manage/:token/next-step', limit('demo change', 10), wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  const b = parse(z.object({ course_id: uuid.nullish(), batch_id: uuid.nullish(), call_time: z.enum(['morning', 'afternoon', 'evening', 'any']).default('any'), note: z.string().trim().max(300).nullish() }), req.body);
  await tx(async (db) => {
    const m = await queryOne(`SELECT b.org_id, b.learner_id, b.status, s.title FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.id = $1`, [id], db);
    if (!m || m.status !== 'attended') throw conflict('This is available after the demo.', 'NOT_ATTENDED');
    const course = b.course_id ? await queryOne(`SELECT id, name FROM courses WHERE id = $1 AND org_id = $2`, [b.course_id, m.org_id], db) : null;
    if (b.course_id && !course) throw badRequest('Unknown course.');
    const batch = b.batch_id ? await queryOne(`SELECT bt.id, bt.name, bt.course_id, c.name AS course_name FROM batches bt JOIN courses c ON c.id = bt.course_id WHERE bt.id = $1 AND bt.org_id = $2 AND bt.deleted_at IS NULL AND bt.status IN ('upcoming','active')`, [b.batch_id, m.org_id], db) : null;
    if (b.batch_id && !batch) throw badRequest('That batch is not open.');
    if (batch) await exec(`UPDATE demo_bookings SET requested_batch_id = $2 WHERE id = $1`, [id, batch.id], db);
    await ensureLead(db, { orgId: m.org_id, learnerId: m.learner_id, actorId: null, fields: { lead_status: 'demo_attended' } });
    const courseId = course?.id ?? batch?.course_id ?? null;
    await exec(`UPDATE crm_leads SET temperature = 'hot'${courseId ? ', interested_course_id = $2' : ''} WHERE learner_id = $1`, courseId ? [m.learner_id, courseId] : [m.learner_id], db);
    const lead = await queryOne(`SELECT counsellor_user_id FROM crm_leads WHERE learner_id = $1`, [m.learner_id], db);
    const owner = lead?.counsellor_user_id ?? (await actingAdmin(m.org_id, db))?.id;
    const note = `Asked for the next step after the demo: ${batch ? `${batch.course_name}, batch ${batch.name}` : course ? course.name : 'help choosing a course'} · call ${b.call_time}${b.note ? ` · "${b.note}"` : ''}`;
    await logCrmActivity(db, { orgId: m.org_id, learnerId: m.learner_id, type: 'follow_up', description: note, staffId: null });
    if (owner) await createFollowUp(db, { orgId: m.org_id, learnerId: m.learner_id, assignedTo: owner, dueAt: new Date(), note: `🔥 ${note}`, actorId: owner, quiet: true });
    if (owner) await notifyUsers(db, { orgId: m.org_id, userIds: [owner], kind: 'crm.hot', title: '🔥 A family wants to continue after the demo', body: note.slice(0, 200), link: `/learners/${m.learner_id}` });
    const child = await queryOne(`SELECT full_name FROM learners WHERE id = $1`, [m.learner_id], db);
    await alertTeam(db, m.org_id, { key: `next:${id}`, subject: `🔥 Hot lead: ${child?.full_name ?? ''} wants ${course ? course.name : 'a course'}`, paragraphs: [note], link: `${appUrl()}/learners/${m.learner_id}` });
  });
  ok(res, { requested: true });
}));

const ics = (s: string) => s.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');
const icsTime = (d: unknown) => new Date(String(d)).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
publicFunnel.get('/demo/manage/:token/calendar.ics', wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  const m = await loadManaged(id); if (!m || !['booked', 'attended'].includes(m.status)) throw notFound('Booking');
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Robokalam Learner OS//Demo//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', `UID:demo-${m.id}@robokalam`, `DTSTAMP:${icsTime(new Date())}`, `DTSTART:${icsTime(m.starts_at)}`, `DTEND:${icsTime(m.ends_at)}`,
    `SUMMARY:${ics(`${m.title} (${m.org_name})`)}`, `LOCATION:${ics(m.meeting_url ? 'Online' : m.location || m.org_name)}`, `DESCRIPTION:${ics(`Booking: ${manageUrl(m.id)}`)}`, 'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', 'DESCRIPTION:Demo class', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="demo-class.ics"', 'Cache-Control': 'no-store' }).send(body);
}));

// ------------------------------------------------------------------ staff routes (mounted at /api/demo, after the Phase 14 router)
export const staffFunnel = Router();
staffFunnel.use(requireOrg, requirePerm('crm:read'));

staffFunnel.get('/funnel', wrap(async (req, res) => {
  const days = parse(z.coerce.number().int().min(1).max(365).default(30), req.query.days ?? 30); const orgId = orgIdOf(req);
  const p = new Params(); const since = `DATE_SUB(NOW(3), INTERVAL ${p.add(days)} DAY)`; const o = p.add(orgId);
  const r = await queryOne(`SELECT
      (SELECT COUNT(*) FROM crm_leads WHERE org_id = ${o} AND enquiry_at >= ${since}) AS enquiries,
      (SELECT COUNT(*) FROM demo_bookings WHERE org_id = ${o} AND created_at >= ${since}) AS bookings,
      (SELECT COUNT(*) FROM demo_bookings WHERE org_id = ${o} AND created_at >= ${since} AND status IN ('booked','attended','no_show')) AS confirmed,
      (SELECT COUNT(*) FROM demo_bookings WHERE org_id = ${o} AND created_at >= ${since} AND status = 'expired') AS unpaid_released,
      (SELECT COUNT(*) FROM demo_bookings WHERE org_id = ${o} AND created_at >= ${since} AND status = 'attended') AS attended,
      (SELECT COUNT(*) FROM demo_bookings WHERE org_id = ${o} AND created_at >= ${since} AND status = 'no_show') AS no_show,
      (SELECT COUNT(DISTINCT b.learner_id) FROM demo_bookings b JOIN crm_leads l ON l.learner_id = b.learner_id AND l.lead_status = 'converted' WHERE b.org_id = ${o} AND b.created_at >= ${since}) AS converted,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM demo_bookings WHERE org_id = ${o} AND paid_at >= ${since} AND payment_status = 'paid') AS paid_paise`, p.values);
  ok(res, { days, enquiries: Number(r!.enquiries), bookings: Number(r!.bookings), confirmed: Number(r!.confirmed), unpaid_released: Number(r!.unpaid_released), attended: Number(r!.attended), no_show: Number(r!.no_show), converted: Number(r!.converted), revenue: Number(r!.paid_paise) / 100 });
}));

/** The recommended journey as e-mail rules (idempotent by name). WhatsApp versions are made in Automatic reminders with an approved template. */
const JOURNEY: { name: string; kind: string; offset: number; subject: string; body: string; off?: boolean }[] = [
  { name: 'Demo journey: reminder 24h before', kind: 'demo_upcoming', offset: 24, subject: 'Tomorrow: {learner_first_name}\'s demo class', body: 'Hi {parent_name}, a quick reminder: {learner_first_name}\'s demo "{demo_title}" is on {demo_date} at {demo_time} ({demo_where}).\n\nPlease arrive 10 minutes early. See you there!' },
  { name: 'Demo journey: thank you and next step', kind: 'demo_followup', offset: 2, subject: '{learner_first_name} built something today! Here is what comes next', body: 'Hi {parent_name}, thank you for coming to "{demo_title}". {learner_first_name} did great!\n\nSee the course path we recommend and ask us to call you: {next_step_link}' },
  { name: 'Demo journey: missed demo, book again', kind: 'demo_no_show', offset: 2, subject: 'We missed {learner_first_name} today', body: 'Hi {parent_name}, we missed {learner_first_name} at "{demo_title}". No problem: pick another time here: {manage_link}' },
  { name: 'Demo journey: seat not paid', kind: 'demo_unpaid', offset: 1, subject: '{learner_first_name}\'s seat was released', body: 'Hi {parent_name}, the seat we held for {learner_first_name} was released because the payment did not go through. You can book again here: {booking_link}' },
  { name: 'Demo journey: how was the workshop?', kind: 'demo_feedback', offset: 3, subject: 'How was {learner_first_name}\'s workshop?', body: 'Hi {parent_name}, thank you for coming to "{demo_title}"! How was it? It takes 10 seconds: {feedback_link}' },
  { name: 'Demo journey: finish enrolling', kind: 'demo_enrol_pending', offset: 3, subject: '{learner_first_name}\'s seat in {course_name} is waiting', body: 'Hi {parent_name}, you started enrolling {learner_first_name} in {course_name}. The seat is still held for you: finish here {enrol_link}\n\nReply to this e-mail if you have any questions.' },
  // Phase 30: reviews, renewals, weekly progress, and win-back (win-back starts switched off: send with Run now, or switch on to repeat)
  { name: 'Demo journey: Google review request', kind: 'demo_review_ask', offset: 24, subject: 'Would you share {learner_first_name}\'s workshop on Google?', body: 'Hi {parent_name}, thank you for the kind rating! Would you share it on Google? It takes a minute and helps other parents find us: {review_link}' },
  { name: 'Keep families: course renewal', kind: 'course_renewal', offset: 21, subject: 'What comes next for {learner_first_name}', body: 'Hi {parent_name}, {learner_first_name}\'s {course_name} batch ends on {batch_end_date}. The next step is {next_course_name}.\n\nKeep {learner_first_name}\'s seat here: {renewal_link}' },
  { name: 'Keep families: weekly progress', kind: 'weekly_progress', offset: 0, subject: '{learner_first_name}\'s week in {batch_name}', body: 'Hi {parent_name}, here is {learner_first_name}\'s update from this week:\n\n{progress_note}\n\nSee the photo and attendance: {progress_link}' },
  { name: 'Win back: enquired, never booked', kind: 'reengage_enquired', offset: 30, subject: 'A hands-on robot workshop for {learner_first_name}', body: 'Hi {parent_name}, you asked about our robot workshops a while ago. The next one is on {next_demo}. Book {learner_first_name}\'s seat: {booking_link}', off: true },
  { name: 'Win back: missed or did not pay', kind: 'reengage_no_show', offset: 30, subject: 'We saved a spot for {learner_first_name}', body: 'Hi {parent_name}, we missed {learner_first_name} last time. The next robot workshop is on {next_demo}. Book a seat: {booking_link}', off: true },
  { name: 'Win back: attended, did not join', kind: 'reengage_attended', offset: 30, subject: 'Keep {learner_first_name} building', body: 'Hi {parent_name}, {learner_first_name} enjoyed the robot workshop. New batches are starting: come to the next session on {next_demo}, or talk to us about the course: {booking_link}', off: true },
  { name: 'Win back: past students', kind: 'reengage_alumni', offset: 60, subject: 'New things to build at {org_name}', body: 'Hi {parent_name}, we have new robotics and coding sessions for {learner_first_name}. The next one is on {next_demo}: {booking_link}', off: true },
  { name: 'Demo journey: enquiry day 1', kind: 'enquiry_nurture', offset: 1, subject: 'A hands-on demo for {learner_first_name}', body: 'Hi {parent_name}, thank you for your interest in {org_name}. In our demo class {learner_first_name} builds and codes something real.\n\nNext session: {next_demo}. Book a seat: {booking_link}' },
  { name: 'Demo journey: enquiry day 3', kind: 'enquiry_nurture', offset: 3, subject: 'Seats are filling up', body: 'Hi {parent_name}, seats for our next demo ({next_demo}) are filling up. Reserve {learner_first_name}\'s seat: {booking_link}' },
  { name: 'Demo journey: enquiry day 7', kind: 'enquiry_nurture', offset: 7, subject: 'Come and see our lab', body: 'Hi {parent_name}, still deciding? You are welcome to visit us and see the robots. Or book the next demo for {learner_first_name}: {booking_link}' },
];
staffFunnel.post('/journey', requirePerm('comms:manage'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const created: string[] = []; const existing: string[] = [];
  for (const j of JOURNEY) {
    try {
      await exec(`INSERT INTO reminder_rules (id, org_id, name, kind, channel, email_subject, email_body, template_id, audience, variables, offset_value, repeat_days, max_sends, send_from_hour, send_to_hour, enabled, created_by) VALUES ($1,$2,$3,$4,'email',$5,$6,NULL,'parents',$7,$8,NULL,1,9,20,$10,$9)`,
        [newId(), orgId, j.name, j.kind, j.subject, j.body, JSON.stringify([j.subject, j.body]), j.offset, req.user!.id, !j.off]);
      created.push(j.name);
    } catch (e: any) { if (e?.errno === 1062) existing.push(j.name); else throw e; }
  }
  await audit({ orgId, actor: req.user, action: 'demo.journey_created', entityType: 'organization', entityId: orgId, next: { created }, req });
  ok(res, { created, existing, email_configured: emailConfigured() }, undefined, created.length ? 201 : 200);
}));

export const holdMinutesOf = async (orgId: string, db?: Db) => (await brandOf(orgId, db)).hold;
export { paymentsConfigured, orgInfo };

/** The public enquiry, shared by the website form and the WhatsApp bot builder (Phase 31). */
export async function publicEnquiry(o: { id: string; name: string; brand_app_name?: string | null }, b: z.infer<typeof enquiryBody>, userAgent: string | null = null) {
  const mobile = normalizeMobile(b.mobile);
  if (!mobile) throw badRequest('Enter a valid 10 digit mobile number.', [{ field: 'mobile', message: 'Invalid mobile number.' }]);
  const recent = await queryOne(`SELECT COUNT(*) AS n FROM crm_leads cl JOIN learner_parents lp ON lp.learner_id = cl.learner_id JOIN parents pa ON pa.id = lp.parent_id WHERE cl.org_id = $1 AND pa.mobile = $2 AND cl.enquiry_at > DATE_SUB(NOW(3), INTERVAL 1 DAY)`, [o.id, mobile]);
  if (Number(recent!.n) >= 4) throw conflict('We already have your details. Our team will call you soon.', 'RATE_LIMITED');
  const admin = await actingAdmin(o.id); if (!admin) throw conflict('Enquiries are not available right now. Please call us.', 'UNAVAILABLE');
  const actor = asActor(admin, o.id);
  const source = [b.source ?? 'Website', b.campaign].filter(Boolean).join(' · ').slice(0, 80);
  return tx(async (db) => {
    const learnerId = await findOrCreateChild(db, o.id, actor, { child_name: b.child_name, parent_name: b.parent_name, mobile, email: b.email ?? null });
    const created = await ensureLead(db, { orgId: o.id, learnerId, actorId: admin.id, fields: { lead_status: 'new', lead_source: `Enquiry: ${source}`.slice(0, 80) } });
    await exec(`UPDATE crm_leads SET enquiry_at = COALESCE(enquiry_at, NOW(3)) WHERE learner_id = $1`, [learnerId], db);
    { // Phase 26: the partner school and the ad ids (no contact details) for conversion tracking
      const { adIdsSchema, trackAd } = await import('./ads.js'); const { partnerByCode } = await import('./more.js');
      const ad = adIdsSchema.safeParse(b.ad).success ? adIdsSchema.parse(b.ad) : null; const school = await partnerByCode(o.id, b.school, db);
      const ids = ad ? { ...ad, ua: (userAgent ?? '').slice(0, 300) || undefined } : null;
      await exec(`UPDATE crm_leads SET ad_ids = COALESCE(ad_ids, $2), partner_id = COALESCE(partner_id, $3) WHERE learner_id = $1`, [learnerId, ids ? JSON.stringify(ids) : null, school?.id ?? null], db);
      await trackAd(db, { orgId: o.id, eventId: `lead:${learnerId}`, name: 'lead', learnerId, adIds: ids });
    }
    const lead = await queryOne(`SELECT counsellor_user_id, lead_status FROM crm_leads WHERE learner_id = $1`, [learnerId], db);
    if (lead && !lead.counsellor_user_id && !CLOSED_STATUSES.includes(lead.lead_status)) {
      const c = await nextCounsellor(o.id, db);
      if (c) { await exec(`UPDATE crm_leads SET counsellor_user_id = $2 WHERE learner_id = $1`, [learnerId, c], db); await notifyUsers(db, { orgId: o.id, userIds: [c], kind: 'crm.assigned', title: `New enquiry: ${b.child_name}`, body: `${b.parent_name} · ${mobile}${b.grade ? ` · Grade ${b.grade}` : ''}`, link: `/learners/${learnerId}` }); }
    }
    await logCrmActivity(db, { orgId: o.id, learnerId, type: 'note', description: `Website enquiry${b.grade ? ` · Grade ${b.grade}` : ''}${b.interest ? ` · interested in ${b.interest}` : ''}${b.message ? ` · "${b.message}"` : ''} (source: ${source})`, staffId: null, nextFollowUpAt: created ? new Date(Date.now() + 2 * 3600_000) : null });
    await alertTeam(db, o.id, { key: `enq:${learnerId}:${new Date().toISOString().slice(0, 13)}`, subject: `🎯 New enquiry: ${b.child_name}${b.grade ? ` (Grade ${b.grade})` : ''}`, paragraphs: [`Parent: ${b.parent_name} · ${mobile}${b.email ? ` · ${b.email}` : ''}`, `Source: ${source}`, ...(b.interest ? [`Interest: ${b.interest}`] : []), ...(b.message ? [`Message: ${b.message}`] : [])], link: `${appUrl()}/learners/${learnerId}` });
    await audit({ orgId: o.id, actor: admin as any, action: 'demo.enquiry_received', entityType: 'learner', entityId: learnerId, next: { source } }, db);
    return learnerId;
  });
}
