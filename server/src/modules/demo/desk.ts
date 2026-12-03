import express, { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { appUrl } from '../../lib/appurl.js';
import { notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { queueMessage, validEmail } from '../email/outbox.js';
import { isConfigured as emailConfigured } from '../email/provider.js';
import { rupees } from '../fees/money.js';
import { setBookingStatus } from './routes.js';
import { savePhoto, savePlan } from './after.js';

/**
 * Phase 28: the teacher's demo desk (their own sessions, roster, attendance, notes and photos without CRM access),
 * the evening digest for trainers, the Monday summary for the owner, smart-capacity suggestions and the WhatsApp journey set-up.
 */
const isStaff = (req: any) => req.user.isSuperAdmin || req.user.permissions.has('crm:read');
const isManager = (req: any) => req.user.isSuperAdmin || req.user.permissions.has('crm:manage');
/** The slot of a booking, checked: staff see everything, a teacher only the sessions they host. */
async function ownBooking(req: any, bookingId: string, write: boolean) {
  const b = await queryOne(`SELECT b.id, s.host_user_id FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.id = $1 AND b.org_id = $2`, [bookingId, orgIdOf(req)]);
  if (!b) throw notFound('Booking');
  if (write ? isManager(req) : isStaff(req)) return b;
  if (b.host_user_id !== req.user.id) throw notFound('Booking');
  return b;
}
const tz = async (orgId: string) => ((await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone as string) || 'Asia/Kolkata';
const fmt = (d: unknown, zone: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { timeZone: zone, ...o }).format(new Date(String(d)));

// ------------------------------------------------------------------ teacher desk (mounted at /api/demo, before demoRoutes)
export const hostDesk = Router();
hostDesk.use('/host', requireOrg, requireAnyPerm('crm:read', 'demo:host'));

hostDesk.get('/host/sessions', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const all = req.query.all === '1' && isStaff(req);
  const rows = await query(`SELECT s.id, s.title, s.starts_at, s.ends_at, s.location, s.meeting_url, s.capacity, s.status, s.price_paise / 100 AS price, u.full_name AS host_name,
      (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.status IN ('booked','attended','no_show')) AS booked,
      (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.status = 'pending_payment') AS paying,
      (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.status = 'attended') AS attended
    FROM demo_slots s LEFT JOIN users u ON u.id = s.host_user_id
    WHERE s.org_id = $1 ${all ? '' : 'AND s.host_user_id = $2'} AND s.status = 'open' AND s.starts_at > DATE_SUB(NOW(3), INTERVAL 1 DAY) AND s.starts_at < DATE_ADD(NOW(3), INTERVAL 15 DAY)
    ORDER BY s.starts_at LIMIT 400`, all ? [orgId] : [orgId, req.user!.id]);
  const withKids = rows.filter((r) => Number(r.booked) || Number(r.paying)).map((r) => r.id as string);
  const kids = withKids.length ? await query(`SELECT b.slot_id, l.full_name, b.grade, b.status FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE b.slot_id IN (${withKids.map((_, i) => `$${i + 1}`).join(',')}) AND b.status IN ('pending_payment','booked','attended','no_show') ORDER BY l.full_name`, withKids) : [];
  ok(res, { timezone: await tz(orgId), sessions: rows.map((r) => ({ ...r, price: Number(r.price), booked: Number(r.booked), paying: Number(r.paying), attended: Number(r.attended), online: !!r.meeting_url,
    children: kids.filter((k) => k.slot_id === r.id).map((k) => ({ first_name: String(k.full_name).split(/\s+/)[0], grade: k.grade, status: k.status })) })) });
}));

hostDesk.get('/host/slots/:id/roster', wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const s = await queryOne(`SELECT s.id, s.title, s.starts_at, s.ends_at, s.location, s.meeting_url IS NOT NULL AS online, s.capacity, s.course_id, s.host_user_id, s.kind, s.camp_days, o.demo_share_phone_with_host FROM demo_slots s JOIN organizations o ON o.id = s.org_id WHERE s.id = $1 AND s.org_id = $2`, [id, orgId]);
  if (!s || (!isStaff(req) && s.host_user_id !== req.user!.id)) throw notFound('Demo slot');
  const phones = isStaff(req) || !!s.demo_share_phone_with_host;
  const kids = await query(`SELECT b.id, b.status, b.grade, b.trainer_interests, b.trainer_note, b.robot_photo_id IS NOT NULL AS has_photo, b.confirmed_at IS NOT NULL AS confirmed, b.certificate_id IS NOT NULL AS has_certificate, b.payment_status, l.id AS learner_id, l.full_name,
      (SELECT pa.full_name FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent_name,
      (SELECT pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent_mobile
    FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE b.slot_id = $1 AND b.status IN ('booked','attended','no_show') ORDER BY l.full_name`, [id]);
  const courses = await query(`SELECT id, name FROM courses WHERE org_id = $1 AND deleted_at IS NULL AND status = 'active' ORDER BY name`, [orgId]);
  ok(res, { slot: { id: s.id, title: s.title, starts_at: s.starts_at, ends_at: s.ends_at, location: s.location, online: !!s.online, capacity: s.capacity, course_id: s.course_id, kind: s.kind, camp_days: s.camp_days == null ? null : Number(s.camp_days) }, courses, can_manage: isManager(req) || s.host_user_id === req.user!.id,
    children: kids.map((k) => ({ ...k, learner_id: isStaff(req) ? k.learner_id : undefined, parent_name: phones ? k.parent_name : null, parent_mobile: phones ? k.parent_mobile : null, interests: String(k.trainer_interests ?? '').split(',').filter(Boolean), has_photo: !!k.has_photo, has_certificate: !!k.has_certificate, confirmed: !!k.confirmed })) });
}));
hostDesk.post('/host/bookings/:id/status', limit('demo host', 120), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); await ownBooking(req, id, true);
  const b = parse(z.object({ status: z.enum(['attended', 'no_show']) }), req.body);
  await setBookingStatus(req, id, b.status);
  ok(res, { id, status: b.status });
}));
hostDesk.put('/host/bookings/:id/plan', limit('demo host', 120), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); await ownBooking(req, id, true);
  await savePlan(req, id); ok(res, { saved: true });
}));
hostDesk.post('/host/bookings/:id/photo', limit('demo photo', 30), express.raw({ type: () => true, limit: '6mb' }), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); await ownBooking(req, id, true);
  await savePhoto(req, id); ok(res, { saved: true }, undefined, 201);
}));

// ------------------------------------------------------------------ settings (staff)
export const staffDesk = Router();
staffDesk.use(requireOrg, requirePerm('crm:read'));
staffDesk.get('/desk-settings', wrap(async (req, res) => {
  const o = await queryOne(`SELECT demo_share_phone_with_host, demo_weekly_summary, demo_host_digest FROM organizations WHERE id = $1`, [orgIdOf(req)]);
  ok(res, { share_phone_with_host: !!o?.demo_share_phone_with_host, weekly_summary: !!o?.demo_weekly_summary, host_digest: !!o?.demo_host_digest });
}));
staffDesk.put('/desk-settings', requirePerm('crm:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ share_phone_with_host: z.boolean().optional(), weekly_summary: z.boolean().optional(), host_digest: z.boolean().optional() }), req.body); const orgId = orgIdOf(req);
  await exec(`UPDATE organizations SET demo_share_phone_with_host = COALESCE($2, demo_share_phone_with_host), demo_weekly_summary = COALESCE($3, demo_weekly_summary), demo_host_digest = COALESCE($4, demo_host_digest) WHERE id = $1`, [orgId, b.share_phone_with_host ?? null, b.weekly_summary ?? null, b.host_digest ?? null]);
  await audit({ orgId, actor: req.user, action: 'demo.desk_settings_updated', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ weekly owner summary
export async function weeklySummary(orgId: string) {
  const r = await queryOne(`SELECT
      (SELECT COUNT(*) FROM crm_leads WHERE org_id = $1 AND created_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY)) AS families,
      (SELECT COUNT(*) FROM crm_leads WHERE org_id = $1 AND enquiry_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY)) AS enquiries,
      (SELECT COUNT(*) FROM demo_bookings WHERE org_id = $1 AND created_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) AND status IN ('booked','attended','no_show')) AS booked,
      (SELECT COUNT(*) FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.org_id = $1 AND s.starts_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) AND s.starts_at < NOW(3) AND b.status = 'attended') AS attended,
      (SELECT COUNT(*) FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.org_id = $1 AND s.starts_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) AND s.starts_at < NOW(3) AND b.status = 'no_show') AS missed,
      (SELECT COUNT(*) FROM crm_leads WHERE org_id = $1 AND converted_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY)) AS enrolled,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM demo_bookings WHERE org_id = $1 AND paid_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) AND payment_status = 'paid') AS demo_paise,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM demo_enrolments WHERE org_id = $1 AND paid_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) AND status = 'enrolled') AS enrol_paise,
      (SELECT COUNT(*) FROM demo_bookings WHERE org_id = $1 AND feedback_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) AND feedback_score <= 6) AS unhappy,
      (SELECT COUNT(*) FROM demo_bookings WHERE org_id = $1 AND feedback_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) AND feedback_score >= 9) AS happy,
      (SELECT COUNT(*) FROM crm_leads cl WHERE cl.org_id = $1 AND cl.lead_status = 'new' AND cl.created_at >= DATE_SUB(NOW(3), INTERVAL 14 DAY)
         AND NOT EXISTS (SELECT 1 FROM crm_activities a WHERE a.learner_id = cl.learner_id AND a.type IN ('called_parent','called_learner','whatsapp_sent'))) AS never_called,
      (SELECT COUNT(*) FROM demo_slots WHERE org_id = $1 AND status = 'open' AND starts_at BETWEEN NOW(3) AND DATE_ADD(NOW(3), INTERVAL 7 DAY)) AS sessions_next_week,
      (SELECT COUNT(*) FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.org_id = $1 AND s.starts_at BETWEEN NOW(3) AND DATE_ADD(NOW(3), INTERVAL 7 DAY) AND b.status IN ('pending_payment','booked')) AS booked_next_week`, [orgId]);
  const school = await queryOne(`SELECT p.name, COUNT(*) AS n FROM crm_leads cl JOIN demo_partners p ON p.id = cl.partner_id WHERE cl.org_id = $1 AND cl.created_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) GROUP BY p.id, p.name ORDER BY n DESC LIMIT 1`, [orgId]);
  const ref = await queryOne(`SELECT l.full_name, COUNT(*) AS n FROM crm_leads cl JOIN learners l ON l.id = cl.referred_by_learner_id WHERE cl.org_id = $1 AND cl.created_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) GROUP BY l.id, l.full_name ORDER BY n DESC LIMIT 1`, [orgId]);
  const month = new Date().toISOString().slice(0, 7);
  const spend = await queryOne(`SELECT COALESCE(SUM(amount_paise), 0) AS p FROM demo_ad_spend WHERE org_id = $1 AND month = $2`, [orgId, month]);
  const enrolledMonth = await queryOne(`SELECT COUNT(*) AS n FROM crm_leads WHERE org_id = $1 AND DATE_FORMAT(converted_at, '%Y-%m') = $2`, [orgId, month]);
  const n = (k: string) => Number(r?.[k] ?? 0);
  return {
    families: n('families'), enquiries: n('enquiries'), booked: n('booked'), attended: n('attended'), missed: n('missed'), enrolled: n('enrolled'),
    revenue: (n('demo_paise') + n('enrol_paise')) / 100, happy: n('happy'), unhappy: n('unhappy'), never_called: n('never_called'),
    next_week: { sessions: n('sessions_next_week'), booked: n('booked_next_week') },
    top_school: school ? { name: school.name, families: Number(school.n) } : null, top_referrer: ref ? { name: String(ref.full_name).split(/\s+/)[0], families: Number(ref.n) } : null,
    cost_per_enrolment_month: Number(spend?.p) && Number(enrolledMonth?.n) ? Math.round(Number(spend!.p) / Number(enrolledMonth!.n)) / 100 : null,
  };
}
export async function sendWeeklySummary(orgId: string, force = false) {
  const o = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name, brand_color, demo_alert_emails, demo_weekly_summary, timezone FROM organizations WHERE id = $1`, [orgId]);
  if (!o || (!force && !o.demo_weekly_summary) || !emailConfigured()) return 0;
  const to = String(o.demo_alert_emails ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(validEmail);
  if (!to.length) return 0;
  const s = await weeklySummary(orgId); const week = fmt(new Date(), o.timezone || 'Asia/Kolkata', { day: 'numeric', month: 'short' });
  const paras = [
    `Last 7 days: ${s.families} new famil${s.families === 1 ? 'y' : 'ies'} (${s.enquiries} enquiries), ${s.booked} seats booked, ${s.attended} attended${s.missed ? `, ${s.missed} missed` : ''}, ${s.enrolled} enrolled.`,
    `Money in: ${rupees(s.revenue * 100)} (demo fees and online enrolments).${s.cost_per_enrolment_month ? ` Cost per enrolment this month: ${rupees(s.cost_per_enrolment_month * 100)}.` : ''}`,
    [s.top_school && `Top school: ${s.top_school.name} (${s.top_school.families}).`, s.top_referrer && `Top referrer: ${s.top_referrer.name}'s family (${s.top_referrer.families}).`, `Feedback: ${s.happy} happy, ${s.unhappy} unhappy.`].filter(Boolean).join(' '),
    s.never_called ? `⚠️ ${s.never_called} new famil${s.never_called === 1 ? 'y has' : 'ies have'} not been called yet: open the call queue.` : '✅ Every new family has been called.',
    `Coming week: ${s.next_week.sessions} demo sessions open, ${s.next_week.booked} seats booked so far.`,
  ];
  let n = 0;
  for (const addr of to) { await queueMessage({ orgId, orgName: o.name, color: o.brand_color ?? undefined, to: addr, subject: `📊 ${o.name}: demo week to ${week}`, paragraphs: paras, button: { label: 'Open workshops & demos', url: `${appUrl()}/demo` }, category: 'transactional', dedupeKey: `weekly:${orgId}:${new Date().toISOString().slice(0, 10)}:${addr}${force ? `:${Date.now()}` : ''}` }); n++; }
  return n;
}

/** Each trainer, the evening before: tomorrow's demo sessions with how many children are coming. */
export async function sendHostDigests(orgId: string, forDate?: string) {
  const o = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name, brand_color, timezone, demo_host_digest FROM organizations WHERE id = $1`, [orgId]);
  if (!o?.demo_host_digest || !emailConfigured()) return 0;
  const zone = o.timezone || 'Asia/Kolkata';
  const day = forDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(Date.now() + 86_400_000));
  const rows = await query(`SELECT s.id, s.title, s.starts_at, s.location, s.meeting_url, s.host_user_id, u.email, u.full_name AS host_name,
      (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.status IN ('booked','pending_payment')) AS kids
    FROM demo_slots s JOIN users u ON u.id = s.host_user_id WHERE s.org_id = $1 AND s.status = 'open' AND s.starts_at BETWEEN DATE_SUB($2, INTERVAL 1 DAY) AND DATE_ADD($2, INTERVAL 2 DAY) ORDER BY s.starts_at`, [orgId, `${day} 00:00:00`]);
  const mine = new Map<string, any[]>();
  for (const r of rows) if (Number(r.kids) > 0 && new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(r.starts_at)) === day) mine.set(r.host_user_id, [...(mine.get(r.host_user_id) ?? []), r]);
  let n = 0;
  for (const [, list] of mine) {
    const h = list[0]; if (!validEmail(h.email)) continue;
    await queueMessage({ orgId, orgName: o.name, color: o.brand_color ?? undefined, to: h.email, toName: h.host_name, subject: `Tomorrow: ${list.length} demo session${list.length === 1 ? '' : 's'}`, category: 'transactional', dedupeKey: `host-digest:${h.host_user_id}:${day}`,
      paragraphs: [`Hi ${String(h.host_name).split(/\s+/)[0]}, here are your demo sessions for tomorrow:`, ...list.map((x) => `• ${fmt(x.starts_at, zone, { hour: 'numeric', minute: '2-digit', hour12: true })} · ${x.title} · ${x.kids} child${Number(x.kids) === 1 ? '' : 'ren'} · ${x.meeting_url ? 'online' : x.location || 'at the centre'}`), 'Open My demo sessions to see the names and run each session.'],
      button: { label: 'My demo sessions', url: `${appUrl()}/demo/my` } });
    n++;
  }
  return n;
}
const lastRun = new Map<string, string>();
/** Called by the demo worker every minute: the Monday summary after 9 am, trainer digests after 6 pm (school time), once each. */
export async function runDigestsOnce() {
  const orgs = await query(`SELECT id, timezone FROM organizations WHERE status = 'active' AND deleted_at IS NULL AND demo_booking_enabled = TRUE`);
  for (const o of orgs) {
    try {
      const zone = o.timezone || 'Asia/Kolkata'; const now = new Date();
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now);
      const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(now));
      const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
      if (wd === 1 && hour >= 9 && lastRun.get(`w:${o.id}`) !== date) { lastRun.set(`w:${o.id}`, date); await sendWeeklySummary(o.id); }
      if (hour >= 18 && lastRun.get(`h:${o.id}`) !== date) { lastRun.set(`h:${o.id}`, date); await sendHostDigests(o.id); }
    } catch (e) { logger.error({ err: e, org: o.id }, 'demo digests failed'); }
  }
}
staffDesk.get('/weekly-summary', wrap(async (req, res) => ok(res, await weeklySummary(orgIdOf(req)))));
staffDesk.post('/weekly-summary/send', requirePerm('crm:manage'), limit('weekly summary', 5), wrap(async (req, res) => {
  const n = await sendWeeklySummary(orgIdOf(req), true);
  ok(res, { sent: n, note: n ? null : (emailConfigured() ? 'Add a team inbox under Booking page settings first.' : 'E-mail (SMTP) is not configured on the server.') });
}));

// ------------------------------------------------------------------ smart capacity
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
staffDesk.get('/capacity', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const zone = await tz(orgId);
  const past = await query(`SELECT s.id, s.starts_at, s.capacity,
      (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.status IN ('booked','attended','no_show')) AS taken,
      (SELECT COUNT(*) FROM demo_waitlist w WHERE w.slot_id = s.id) AS waited
    FROM demo_slots s WHERE s.org_id = $1 AND s.status = 'open' AND s.starts_at BETWEEN DATE_SUB(NOW(3), INTERVAL 28 DAY) AND DATE_ADD(NOW(3), INTERVAL 14 DAY)`, [orgId]);
  const buckets = new Map<string, { day: number; hour: number; seats: number; taken: number; waited: number; sessions: number }>();
  for (const s of past) {
    const d = new Date(s.starts_at); const day = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(d)}T12:00:00Z`).getUTCDay();
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(d));
    const k = `${day}:${hour}`; const b = buckets.get(k) ?? { day, hour, seats: 0, taken: 0, waited: 0, sessions: 0 };
    b.seats += Number(s.capacity); b.taken += Number(s.taken); b.waited += Number(s.waited); b.sessions++; buckets.set(k, b);
  }
  const ampm = (h: number) => `${((h + 11) % 12) + 1} ${h < 12 ? 'am' : 'pm'}`;
  const busy = [...buckets.values()].map((b) => ({ ...b, fill: b.seats ? Math.round((100 * b.taken) / b.seats) : 0 }))
    .filter((b) => b.waited > 0 || (b.fill >= 80 && b.taken >= 3)).sort((a, b) => b.waited - a.waited || b.fill - a.fill).slice(0, 6)
    .map((b) => ({ day: DAYS[b.day], hour: ampm(b.hour), fill: b.fill, waiting: b.waited, text: `${DAYS[b.day]} ${ampm(b.hour)} is ${b.fill}% full${b.waited ? ` with ${b.waited} waiting` : ''}: add a session or seats around then.` }));
  const empty = await query(`SELECT s.id, s.title, s.starts_at, u.full_name AS host_name FROM demo_slots s LEFT JOIN users u ON u.id = s.host_user_id
      WHERE s.org_id = $1 AND s.status = 'open' AND s.starts_at BETWEEN DATE_ADD(NOW(3), INTERVAL 2 HOUR) AND DATE_ADD(NOW(3), INTERVAL 30 HOUR)
        AND NOT EXISTS (SELECT 1 FROM demo_bookings b WHERE b.slot_id = s.id AND b.status IN ('pending_payment','booked')) ORDER BY s.starts_at LIMIT 40`, [orgId]);
  const clashes = await query(`SELECT s.id, s.title, s.starts_at, u.full_name AS host_name, cs.title AS class_title, bt.name AS batch_name, cs.starts_at AS class_starts
      FROM demo_slots s JOIN users u ON u.id = s.host_user_id
      JOIN teacher_batch_memberships t ON t.teacher_user_id = s.host_user_id AND t.status = 'active'
      JOIN class_sessions cs ON cs.batch_id = t.batch_id AND cs.status IN ('scheduled','started') AND cs.starts_at < s.ends_at AND COALESCE(cs.ends_at, DATE_ADD(cs.starts_at, INTERVAL 1 HOUR)) > s.starts_at
      JOIN batches bt ON bt.id = cs.batch_id
      WHERE s.org_id = $1 AND s.status = 'open' AND s.starts_at > NOW(3) ORDER BY s.starts_at LIMIT 40`, [orgId]);
  ok(res, { busy, empty_soon: empty.map((e) => ({ ...e, text: `${fmt(e.starts_at, zone, { weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true })} · ${e.title}${e.host_name ? ` (${e.host_name})` : ''}: nobody booked yet` })),
    clashes: clashes.map((c) => ({ ...c, text: `${c.host_name} has "${c.title}" at ${fmt(c.starts_at, zone, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })} but also teaches ${c.batch_name}${c.class_title ? ` (${c.class_title})` : ''} then` })) });
}));

// ------------------------------------------------------------------ WhatsApp journey (Meta Cloud API or AiSensy)
/**
 * Ready-to-submit WhatsApp templates for the demo journey. The {{n}} placeholders map, in order, to the tokens. Each body ends with text, not a
 * variable, because Meta rejects templates that end on one. `template` is the suggested template name to submit (and to save here).
 */
export const WA_JOURNEY = [
  { key: 'booked', kind: 'demo_booked', offset: 0, label: 'Booking confirmed', use_case: 'event_reminder',
    template: 'demo_booking_confirmed_v2',
    body: 'Hi {{1}}, {{2}}\'s seat is confirmed for "{{3}}" on {{4}} at {{5}} ({{6}}). Your booking details: {{7}}. See you there!', tokens: ['parent_name', 'learner_first_name', 'demo_title', 'demo_date', 'demo_time', 'demo_where', 'manage_link'] },
  { key: 'day_before', kind: 'demo_upcoming', offset: 24, label: 'Reminder the day before', use_case: 'event_reminder', template: 'demo_reminder_confirm', buttons: ["Yes, we'll be there", "Can't make it"],
    body: 'Hi {{1}}, a reminder: {{2}}\'s workshop "{{3}}" is tomorrow, {{4}} at {{5}}. Please tap a button below to let us know you are coming. See you there!', tokens: ['parent_name', 'learner_first_name', 'demo_title', 'demo_date', 'demo_time'] },
  { key: 'two_hours', kind: 'demo_upcoming', offset: 2, label: 'Reminder 2 hours before (with map)', use_case: 'event_reminder',
    template: 'demo_reminder_2_hours',
    body: 'Hi {{1}}, see you soon! {{2}}\'s demo starts at {{3}} today. Directions: {{4}}. Please come 10 minutes early.', tokens: ['parent_name', 'learner_first_name', 'demo_time', 'map_link'] },
  { key: 'thanks', kind: 'demo_followup', offset: 2, label: 'Thank you and next step', use_case: 'follow_up',
    template: 'demo_thank_you_next_step',
    body: 'Hi {{1}}, thank you for coming! {{2}} did great today. See the course we recommend and book a seat here: {{3}}. Reply to this message if you have any questions.', tokens: ['parent_name', 'learner_first_name', 'next_step_link'] },
  { key: 'missed', kind: 'demo_no_show', offset: 2, label: 'Missed the demo', use_case: 'follow_up',
    template: 'demo_missed',
    body: 'Hi {{1}}, we missed {{2}} today. No problem, you can pick another time here: {{3}}. We hope to see you soon!', tokens: ['parent_name', 'learner_first_name', 'manage_link'] },
  { key: 'unpaid', kind: 'demo_unpaid', offset: 1, label: 'Seat not paid', use_case: 'follow_up',
    template: 'demo_seat_not_paid',
    body: 'Hi {{1}}, the seat we held for {{2}} was released because the payment did not go through. You can book again here: {{3}}. Reply here if you need any help.', tokens: ['parent_name', 'learner_first_name', 'booking_link'] },
  { key: 'feedback', kind: 'demo_feedback', offset: 3, label: 'How was the workshop?', use_case: 'follow_up',
    template: 'demo_feedback',
    body: 'Hi {{1}}, how was {{2}}\'s workshop? Tell us in 10 seconds here: {{3}}. Thank you for helping us improve!', tokens: ['parent_name', 'learner_first_name', 'feedback_link'] },
  { key: 'enrol', kind: 'demo_enrol_pending', offset: 3, label: 'Finish enrolling', use_case: 'follow_up', template: 'demo_enrol_reminder',
    body: 'Hi {{1}}, {{2}}\'s seat in {{3}} is waiting. You can finish enrolling here: {{4}}. Reply here if you have any questions.', tokens: ['parent_name', 'learner_first_name', 'course_name', 'enrol_link'] },
  // Phase 30
  { key: 'review', kind: 'demo_review_ask', offset: 24, label: 'Google review request', use_case: 'follow_up', template: 'demo_review_request',
    body: 'Hi {{1}}, thank you for the kind rating for {{2}}\'s workshop! Would you share it on Google? It takes a minute: {{3}}. It helps other parents find us.', tokens: ['parent_name', 'learner_first_name', 'review_link'] },
  { key: 'renewal', kind: 'course_renewal', offset: 21, label: 'Course renewal', use_case: 'follow_up', template: 'course_renewal_offer',
    body: 'Hi {{1}}, {{2}}\'s {{3}} batch ends on {{4}}. The next step is {{5}}, and you can keep the seat here: {{6}}. Reply here if you have any questions.', tokens: ['parent_name', 'learner_first_name', 'course_name', 'batch_end_date', 'next_course_name', 'renewal_link'] },
  { key: 'progress', kind: 'weekly_progress', offset: 0, label: 'Weekly progress note', use_case: 'follow_up', template: 'weekly_progress_note',
    body: 'Hi {{1}}, here is {{2}}\'s update from this week: {{3}} See the photo and attendance here: {{4}}. Have a great week!', tokens: ['parent_name', 'learner_first_name', 'progress_note', 'progress_link'] },
  { key: 'winback_enquired', kind: 'reengage_enquired', offset: 30, label: 'Win back: enquired, never booked', use_case: 'follow_up', template: 'winback_next_workshop', manual: true, category: 'Marketing',
    body: 'Hi {{1}}, our next robot workshop for {{2}} is on {{3}}. Book a seat here: {{4}}. Reply STOP if you do not want these messages.', tokens: ['parent_name', 'learner_first_name', 'next_demo', 'booking_link'] },
  { key: 'winback_no_show', kind: 'reengage_no_show', offset: 30, label: 'Win back: missed or did not pay', use_case: 'follow_up', template: 'winback_next_workshop', manual: true, category: 'Marketing',
    body: 'Hi {{1}}, our next robot workshop for {{2}} is on {{3}}. Book a seat here: {{4}}. Reply STOP if you do not want these messages.', tokens: ['parent_name', 'learner_first_name', 'next_demo', 'booking_link'] },
  { key: 'winback_attended', kind: 'reengage_attended', offset: 30, label: 'Win back: attended, did not join', use_case: 'follow_up', template: 'winback_next_workshop', manual: true, category: 'Marketing',
    body: 'Hi {{1}}, our next robot workshop for {{2}} is on {{3}}. Book a seat here: {{4}}. Reply STOP if you do not want these messages.', tokens: ['parent_name', 'learner_first_name', 'next_demo', 'booking_link'] },
  { key: 'winback_alumni', kind: 'reengage_alumni', offset: 60, label: 'Win back: past students', use_case: 'follow_up', template: 'winback_next_workshop', manual: true, category: 'Marketing',
    body: 'Hi {{1}}, our next robot workshop for {{2}} is on {{3}}. Book a seat here: {{4}}. Reply STOP if you do not want these messages.', tokens: ['parent_name', 'learner_first_name', 'next_demo', 'booking_link'] },
  // Phase 33: fees on WhatsApp
  { key: 'fee_due', kind: 'fee_due', offset: 3, label: 'Fee due soon (with pay link)', use_case: 'fee_reminder', template: 'fee_due_pay_link',
    body: 'Hi {{1}}, {{2}}\'s {{3}} of {{4}} is due on {{5}}. You can pay online here: {{6}}. Thank you!', tokens: ['parent_name', 'learner_first_name', 'installment_label', 'amount_due', 'due_date', 'pay_link'] },
  { key: 'fee_overdue', kind: 'fee_overdue', offset: 2, label: 'Fee overdue (with pay link)', use_case: 'fee_reminder', template: 'fee_overdue_pay_link',
    body: 'Hi {{1}}, a gentle reminder that {{2}}\'s {{3}} of {{4}} was due on {{5}}. You can pay online here: {{6}}. Please ignore this if you have already paid.', tokens: ['parent_name', 'learner_first_name', 'installment_label', 'amount_due', 'due_date', 'pay_link'] },
  { key: 'receipt', kind: 'fee_paid', offset: 0, label: 'Payment receipt', use_case: 'fee_reminder', template: 'fee_payment_receipt',
    body: 'Hi {{1}}, thank you! We received {{2}} for {{3}} (receipt {{4}}). Still due: {{5}}. Download your receipt here: {{6}}. Thank you for learning with us!', tokens: ['parent_name', 'amount_paid', 'learner_first_name', 'receipt_no', 'balance_due', 'receipt_link'] },
  { key: 'referral_invite', kind: 'referral_invite', offset: 30, label: 'Invite a friend', use_case: 'follow_up', template: 'referral_invite_friend', manual: true, category: 'Marketing',
    body: 'Hi {{1}}, we love having {{2}} with us! Know a family who would enjoy robotics? Share your invite link: {{3}}. They get {{4}}, and when they join a course you get {{5}}. Reply STOP to opt out.', tokens: ['parent_name', 'learner_first_name', 'referral_link', 'friend_offer', 'reward'] },
  { key: 'referral_reward', kind: 'referral_reward', offset: 1, label: 'Referral reward: friend joined', use_case: 'follow_up', template: 'referral_friend_joined',
    body: 'Hi {{1}}, great news! {{2}} joined a course thanks to your invite. As promised, you get {{3}}. Our team will be in touch. Thank you for spreading the word!', tokens: ['parent_name', 'friend_first_name', 'reward'] },
  { key: 'student_review', kind: 'student_review_ask', offset: 8, label: 'Google review (current families)', use_case: 'follow_up', template: 'student_google_review',
    body: 'Hi {{1}}, {{2}} has been doing great in class! If you are happy with us, would you share a Google review? It takes a minute and helps other parents find us: {{3}}. Thank you!', tokens: ['parent_name', 'learner_first_name', 'review_link'] },
  { key: 'monthly_report', kind: 'monthly_report', offset: 3, label: 'Monthly report card', use_case: 'progress', template: 'monthly_report_card',
    body: 'Hi {{1}}, {{2}}\'s report card for {{3}} is ready (attendance {{4}}): {{5}}. Your family page has classes, fees, leave and make-up classes: {{6}} (just for your family).', tokens: ['parent_name', 'learner_first_name', 'month_name', 'attendance_pct', 'report_link', 'home_link'] },
] as const;
const TOKEN_LABEL: Record<string, string> = { parent_name: 'Parent name', learner_first_name: 'Child first name', demo_title: 'Session', demo_date: 'Date', demo_time: 'Time', demo_where: 'Place', manage_link: 'Booking link', map_link: 'Map link', next_step_link: 'Next-step link', booking_link: 'Booking page link', feedback_link: 'Feedback link', course_name: 'Course', enrol_link: 'Enrolment payment link', review_link: 'Google review link', batch_end_date: 'Batch end date', next_course_name: 'Next course', renewal_link: 'Renewal link', progress_note: 'Trainer\'s note', progress_link: 'Progress page link', next_demo: 'Next workshop date', installment_label: 'Instalment', amount_due: 'Amount due', due_date: 'Due date', pay_link: 'Payment link', amount_paid: 'Amount paid', receipt_no: 'Receipt number', balance_due: 'Still due', receipt_link: 'Receipt link', referral_link: 'Invite link', friend_offer: 'What the friend gets', reward: 'Referral reward', friend_first_name: 'Friend\'s child', month_name: 'Month', report_link: 'Report card link', attendance_pct: 'Attendance %', home_link: 'Family page link' };
const waRuleName = (label: string) => `Demo WhatsApp: ${label}`;

staffDesk.get('/whatsapp-journey', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rules = await query(`SELECT r.name, r.enabled, t.aisensy_campaign_name FROM reminder_rules r LEFT JOIN whatsapp_templates t ON t.id = r.template_id WHERE r.org_id = $1 AND r.channel = 'whatsapp' AND r.name LIKE 'Demo WhatsApp: %'`, [orgId]);
  const { isConfigured } = await import('../comms/aisensy.js');
  ok(res, { whatsapp_configured: isConfigured(), messages: WA_JOURNEY.map((m) => { const r = rules.find((x) => x.name === waRuleName(m.label)); return { key: m.key, label: m.label, template: m.template, buttons: (m as any).buttons ?? [], category: (m as any).category ?? 'Utility', manual: !!(m as any).manual, body: m.body, variables: m.tokens.map((t) => TOKEN_LABEL[t] ?? t), set_up: !!r, enabled: !!r?.enabled, campaign: r?.aisensy_campaign_name ?? null, update: !!r && r.aisensy_campaign_name !== m.template }; }) });
}));
staffDesk.post('/whatsapp-journey', requirePerm('comms:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ items: z.array(z.object({ key: z.string(), campaign: z.string().trim().min(2).max(160).regex(/^[\w .-]+$/, 'Use the template name exactly as approved (letters, digits and underscores).') })).min(1).max(10) }), req.body);
  const orgId = orgIdOf(req); const done: string[] = [];
  for (const it of b.items) {
    const m = WA_JOURNEY.find((x) => x.key === it.key); if (!m) continue;
    const tplName = `Demo: ${m.label}`.slice(0, 120);
    let tpl = await queryOne(`SELECT id FROM whatsapp_templates WHERE org_id = $1 AND name = $2`, [orgId, tplName]);
    if (tpl) await exec(`UPDATE whatsapp_templates SET aisensy_campaign_name = $2, body_preview = $3, variable_names = $4, status = 'active' WHERE id = $1`, [tpl.id, it.campaign, m.body, JSON.stringify(m.tokens.map((t) => TOKEN_LABEL[t] ?? t))]);
    else { tpl = { id: newId() }; await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'active',$8)`, [tpl.id, orgId, tplName, it.campaign, m.use_case, m.body, JSON.stringify(m.tokens.map((t) => TOKEN_LABEL[t] ?? t)), req.user!.id]); }
    const vars = JSON.stringify(m.tokens.map((t) => `{${t}}`));
    const rule = await queryOne(`SELECT id FROM reminder_rules WHERE org_id = $1 AND name = $2`, [orgId, waRuleName(m.label)]);
    const on = !(m as any).manual;    // win-back messages are sent with Run now (or switched on later), never by just saving the name
    if (rule) await exec(`UPDATE reminder_rules SET template_id = $2, variables = $3, enabled = IF($4, TRUE, enabled) WHERE id = $1`, [rule.id, tpl.id, vars, on]);
    else await exec(`INSERT INTO reminder_rules (id, org_id, name, kind, channel, email_subject, email_body, template_id, audience, variables, offset_value, repeat_days, max_sends, send_from_hour, send_to_hour, enabled, created_by) VALUES ($1,$2,$3,$4,'whatsapp',NULL,NULL,$5,'parents',$6,$7,NULL,1,8,21,$9,$8)`,
      [newId(), orgId, waRuleName(m.label), m.kind, tpl.id, vars, m.offset, req.user!.id, on]);
    done.push(m.label);
  }
  await audit({ orgId, actor: req.user, action: 'demo.whatsapp_journey_set', entityType: 'organization', entityId: orgId, next: { messages: done }, req });
  ok(res, { set_up: done });
}));

