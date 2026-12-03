import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, query, queryOne, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';

/**
 * Phase 26: ad conversions sent from the server, and a cost-per-enrolment report.
 * No contact details are ever sent: only the browser/ad ids the booking page captured (Meta fbp/fbc, the GA client id),
 * the event, its value and an event id that lets Meta/GA4 drop duplicates.
 */
export type AdEvent = 'lead' | 'booked' | 'paid' | 'enrolled';
const META_NAME: Record<AdEvent, string> = { lead: 'Lead', booked: 'Schedule', paid: 'Purchase', enrolled: 'Subscribe' };
const GA_NAME: Record<AdEvent, string> = { lead: 'generate_lead', booked: 'book_demo', paid: 'purchase', enrolled: 'enrol' };

export const adIdsSchema = z.object({
  fbp: z.string().max(120).regex(/^fb\.\d\.\d+\.\d+$/).nullish(), fbc: z.string().max(300).regex(/^fb\.\d\.\d+\.[\w-]+$/).nullish(),
  gclid: z.string().max(200).regex(/^[\w-]+$/).nullish(), ga: z.string().max(60).regex(/^\d+\.\d+$/).nullish(), url: z.string().max(300).nullish(),
  ctwa_clid: z.string().max(300).regex(/^[\w.-]+$/).nullish(), ad_id: z.string().max(40).regex(/^\d+$/).nullish(),   // Phase 30: Click-to-WhatsApp ads
}).partial().nullish();
export type AdIds = z.infer<typeof adIdsSchema>;
export const adsConfigured = () => ({ meta: !!(env.META_PIXEL_ID && env.META_CAPI_TOKEN), ga4: !!(env.GA4_MEASUREMENT_ID && env.GA4_API_SECRET) });
const anyAds = () => { const c = adsConfigured(); return c.meta || c.ga4; };

/** Queue one conversion (inside the caller's transaction; the same event id twice is ignored). Nothing is queued when no ad platform is set up. */
export async function trackAd(db: Db | undefined, a: { orgId: string; eventId: string; name: AdEvent; valuePaise?: number; learnerId?: string | null; adIds?: any; userAgent?: string | null }) {
  if (!anyAds()) return;
  const ids = { ...(typeof a.adIds === 'string' ? JSON.parse(a.adIds) : a.adIds ?? {}), ...(a.userAgent ? { ua: a.userAgent.slice(0, 300) } : {}) };
  await exec(`INSERT IGNORE INTO ad_events (org_id, event_id, name, value_paise, learner_id, ad_ids) VALUES ($1,$2,$3,$4,$5,$6)`, [a.orgId, a.eventId.slice(0, 80), a.name, a.valuePaise ?? 0, a.learnerId ?? null, JSON.stringify(ids)], db);
}
/** The ad ids remembered for this child (from their booking or enquiry). */
export async function adIdsOf(learnerId: string, db?: Db) {
  const r = await queryOne(`SELECT COALESCE((SELECT b.ad_ids FROM demo_bookings b WHERE b.learner_id = $1 AND b.ad_ids IS NOT NULL ORDER BY b.created_at DESC LIMIT 1), (SELECT ad_ids FROM crm_leads WHERE learner_id = $1)) AS ids`, [learnerId], db);
  return r?.ids ? (typeof r.ids === 'string' ? JSON.parse(r.ids) : r.ids) : null;
}

// ------------------------------------------------------------------ sending (worker)
export interface AdSender { send(platform: 'meta' | 'ga4', body: unknown, url: string): Promise<{ ok: boolean; status: number; text: string }> }
let sender: AdSender = { async send(_p, body, url) { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) }); return { ok: r.ok, status: r.status, text: (await r.text()).slice(0, 300) }; } };
export function setAdSender(s: AdSender | null) { sender = s ?? { async send(_p, body, url) { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) }); return { ok: r.ok, status: r.status, text: (await r.text()).slice(0, 300) }; } }; }

export async function runAdEventsOnce() {
  const c = adsConfigured(); if (!c.meta && !c.ga4) return { sent: 0, failed: 0 };
  const rows = await query(`SELECT * FROM ad_events WHERE status = 'pending' AND attempts < 5 ORDER BY id LIMIT 50`);
  let sent = 0; let failed = 0;
  for (const e of rows) {
    const ids = (typeof e.ad_ids === 'string' ? JSON.parse(e.ad_ids) : e.ad_ids) ?? {};
    const value = Number(e.value_paise) / 100; const errors: string[] = [];
    try {
      if (c.meta) {
        const user_data: Record<string, unknown> = {};
        if (ids.fbp) user_data.fbp = ids.fbp; if (ids.fbc) user_data.fbc = ids.fbc; if (ids.ua) user_data.client_user_agent = ids.ua;
        // A family that came from a Click-to-WhatsApp ad is reported as a business-messaging conversion with the ad's click id.
        const ctwa = !!ids.ctwa_clid;
        if (ctwa) { user_data.ctwa_clid = ids.ctwa_clid; if (env.META_WABA_ID) user_data.whatsapp_business_account_id = env.META_WABA_ID; }
        const body = { data: [{ event_name: META_NAME[e.name as AdEvent], event_time: Math.floor(new Date(e.created_at).getTime() / 1000), event_id: e.event_id, action_source: ctwa ? 'business_messaging' : 'website', ...(ctwa ? { messaging_channel: 'whatsapp' } : { event_source_url: ids.url ?? undefined }), user_data, custom_data: value ? { currency: 'INR', value } : undefined }], ...(env.META_TEST_EVENT_CODE ? { test_event_code: env.META_TEST_EVENT_CODE } : {}) };
        const r = await sender.send('meta', body, `${env.META_API_BASE}/${env.META_API_VERSION}/${env.META_PIXEL_ID}/events?access_token=${encodeURIComponent(env.META_CAPI_TOKEN!)}`);
        if (!r.ok) errors.push(`meta ${r.status}`);
      }
      if (c.ga4) {
        const clientId = ids.ga ?? `${Math.abs(hash(e.event_id))}.${Math.floor(new Date(e.created_at).getTime() / 1000)}`;
        const body = { client_id: clientId, events: [{ name: GA_NAME[e.name as AdEvent], params: { ...(value ? { currency: 'INR', value } : {}), transaction_id: e.event_id, ...(ids.gclid ? { gclid: ids.gclid } : {}) } }] };
        const r = await sender.send('ga4', body, `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(env.GA4_MEASUREMENT_ID!)}&api_secret=${encodeURIComponent(env.GA4_API_SECRET!)}`);
        if (!r.ok) errors.push(`ga4 ${r.status}`);
      }
    } catch (err: any) { errors.push(String(err?.message ?? err).slice(0, 120)); }
    if (errors.length) { failed++; await exec(`UPDATE ad_events SET attempts = attempts + 1, last_error = $2, status = IF(attempts + 1 >= 5, 'failed', 'pending') WHERE id = $1`, [e.id, errors.join('; ').slice(0, 300)]); }
    else { sent++; await exec(`UPDATE ad_events SET status = 'sent', sent_at = NOW(3), attempts = attempts + 1 WHERE id = $1`, [e.id]); }
  }
  if (failed) logger.warn({ failed }, 'ad conversions: some events could not be sent');
  return { sent, failed };
}
const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(31, h) + c.charCodeAt(0)) | 0, 7);

// ------------------------------------------------------------------ cost per enrolment
/** The channel a family came from: the booking's source (utm_source / referral / school), else the enquiry source, else "direct". */
export const channelSql = `LOWER(COALESCE(
  (SELECT IF(b.partner_id IS NOT NULL, 'school', b.source) FROM demo_bookings b WHERE b.learner_id = cl.learner_id AND (b.source IS NOT NULL OR b.partner_id IS NOT NULL) ORDER BY b.created_at LIMIT 1),
  IF(cl.partner_id IS NOT NULL, 'school', NULL),
  IF(cl.lead_source LIKE 'Enquiry: %', NULLIF(TRIM(SUBSTRING_INDEX(SUBSTRING_INDEX(cl.lead_source, 'Enquiry: ', -1), ' ·', 1)), ''), NULL),
  'direct'))`;

export const staffAds = Router();
staffAds.use(requireOrg, requirePerm('crm:read'));
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');

staffAds.get('/roi', wrap(async (req, res) => {
  const m = parse(month.default(new Date().toISOString().slice(0, 7)), req.query.month);
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT x.channel, COUNT(*) AS leads, SUM(x.booked) AS booked, SUM(x.paid) AS paid, SUM(x.attended) AS attended, SUM(x.enrolled) AS enrolled,
      COALESCE(SUM(x.demo_paise), 0) AS demo_paise, COALESCE(SUM(x.enrol_paise), 0) AS enrol_paise
    FROM (SELECT ${channelSql} AS channel,
        EXISTS (SELECT 1 FROM demo_bookings b WHERE b.learner_id = cl.learner_id AND b.status IN ('booked','attended','no_show')) AS booked,
        EXISTS (SELECT 1 FROM demo_bookings b WHERE b.learner_id = cl.learner_id AND b.payment_status = 'paid') AS paid,
        EXISTS (SELECT 1 FROM demo_bookings b WHERE b.learner_id = cl.learner_id AND b.status = 'attended') AS attended,
        cl.lead_status = 'converted' AS enrolled,
        (SELECT SUM(b.amount_paise) FROM demo_bookings b WHERE b.learner_id = cl.learner_id AND b.payment_status = 'paid') AS demo_paise,
        (SELECT SUM(e.amount_paise + e.credit_paise) FROM demo_enrolments e WHERE e.learner_id = cl.learner_id AND e.status = 'enrolled') AS enrol_paise
      FROM crm_leads cl WHERE cl.org_id = $1 AND DATE_FORMAT(cl.created_at, '%Y-%m') = $2) x GROUP BY x.channel`, [orgId, m]);
  const spend = await query(`SELECT channel, amount_paise FROM demo_ad_spend WHERE org_id = $1 AND month = $2`, [orgId, m]);
  const by = new Map<string, any>();
  for (const r of rows) by.set(r.channel, { channel: r.channel, leads: Number(r.leads), booked: Number(r.booked), paid: Number(r.paid), attended: Number(r.attended), enrolled: Number(r.enrolled), revenue: (Number(r.demo_paise) + Number(r.enrol_paise)) / 100, spend: 0 });
  for (const s of spend) { const x = by.get(s.channel) ?? { channel: s.channel, leads: 0, booked: 0, paid: 0, attended: 0, enrolled: 0, revenue: 0, spend: 0 }; x.spend = Number(s.amount_paise) / 100; by.set(s.channel, x); }
  const list = [...by.values()].map((x) => ({ ...x, cost_per_booking: x.spend && x.booked ? Math.round(x.spend / x.booked) : null, cost_per_enrolment: x.spend && x.enrolled ? Math.round(x.spend / x.enrolled) : null })).sort((a, b) => b.spend - a.spend || b.leads - a.leads);
  const t = list.reduce((a, x) => ({ leads: a.leads + x.leads, booked: a.booked + x.booked, enrolled: a.enrolled + x.enrolled, spend: a.spend + x.spend, revenue: a.revenue + x.revenue }), { leads: 0, booked: 0, enrolled: 0, spend: 0, revenue: 0 });
  const ev = await queryOne(`SELECT COALESCE(SUM(status = 'sent'), 0) AS sent, COALESCE(SUM(status = 'failed'), 0) AS failed, COALESCE(SUM(status = 'pending'), 0) AS pending FROM ad_events WHERE org_id = $1 AND created_at > DATE_SUB(NOW(3), INTERVAL 30 DAY)`, [orgId]);
  ok(res, { month: m, channels: list, totals: { ...t, cost_per_enrolment: t.spend && t.enrolled ? Math.round(t.spend / t.enrolled) : null }, tracking: { ...adsConfigured(), sent_30d: Number(ev?.sent ?? 0), failed_30d: Number(ev?.failed ?? 0), pending: Number(ev?.pending ?? 0) } });
}));
staffAds.put('/ad-spend', requirePerm('crm:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ month, channel: z.string().trim().toLowerCase().min(2).max(40).regex(/^[\w .:/@-]+$/), amount: z.number().min(0).max(100_000_000) }), req.body);
  if (b.channel === 'direct') throw badRequest('"direct" has no ad spend.');
  const orgId = orgIdOf(req);
  await exec(`INSERT INTO demo_ad_spend (org_id, month, channel, amount_paise) VALUES ($1,$2,$3,$4) ON DUPLICATE KEY UPDATE amount_paise = VALUES(amount_paise)`, [orgId, b.month, b.channel, Math.round(b.amount * 100)]);
  await audit({ orgId, actor: req.user, action: 'demo.ad_spend_set', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));
