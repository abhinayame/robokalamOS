import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { normalizeMobile, ownsNumber } from '../../lib/phone.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm, type AuthUser } from '../../middleware/auth.js';
import { addDaysYmd, orgTz, partsIn, saveSettings, settingsOf, zoned } from './settings.js';

/**
 * Phase 63, admissions:
 *  8. Lead source ROI: enquiries, admissions and fees collected per source, against what each source cost (ad spend already recorded,
 *     plus costs typed in for fairs, print, school events…).
 *  9. Family wallet: referral rewards become credit that is used on the family's next fee as a recorded discount (never as a fake payment).
 * 10. Online counselling: a public page to book a counsellor's free slot; a Google Meet link is created when Google is set up, else the
 *     school's fixed meeting link is used; the counsellor is told.
 * 11. Possible duplicate learners (same name and family number, same e-mail, same name and birthday) and a merge that moves the records to
 *     the kept learner. The other record is kept, marked deleted, and the merge is logged; records that would clash stay on it.
 */
export const p63GrowthRouter = Router();
export const p63GrowthPublic = Router();
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// =============================================================================== 8. lead source ROI
const srcKey = (s: string | null | undefined) => String(s ?? '').split('·')[0]!.trim().toLowerCase() || 'unknown';
p63GrowthRouter.get('/lead-roi', requirePerm('crm:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const q = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}$/) }).refine((x) => x.from <= x.to, 'From must be before to.'), { from: req.query.from, to: req.query.to });
  const start = `${q.from}-01`; const end = addDaysYmd(`${q.to}-01`, 32).slice(0, 7) + '-01';
  const leads = await query(`SELECT cl.learner_id, cl.lead_source, cl.lead_status FROM crm_leads cl WHERE cl.org_id = $1 AND COALESCE(cl.enquiry_at, cl.created_at) >= $2 AND COALESCE(cl.enquiry_at, cl.created_at) < $3`, [orgId, start, end]);
  const paid = new Map((await query(`SELECT p.learner_id, SUM(p.amount - p.refunded_amount) AS amt FROM payments p JOIN crm_leads cl ON cl.learner_id = p.learner_id AND cl.org_id = p.org_id
      WHERE p.org_id = $1 AND p.status <> 'voided' AND p.voided_at IS NULL AND COALESCE(cl.enquiry_at, cl.created_at) >= $2 AND COALESCE(cl.enquiry_at, cl.created_at) < $3 GROUP BY p.learner_id`, [orgId, start, end])).map((r) => [r.learner_id, Math.round(Number(r.amt) * 100)]));
  const by = new Map<string, { source: string; leads: number; admissions: number; revenue_paise: number; cost_paise: number; label: string }>();
  const row = (k: string, label: string) => { let x = by.get(k); if (!x) { x = { source: k, label, leads: 0, admissions: 0, revenue_paise: 0, cost_paise: 0 }; by.set(k, x); } return x; };
  for (const l of leads) { const k = srcKey(l.lead_source); const x = row(k, String(l.lead_source ?? 'Unknown').split('·')[0]!.trim() || 'Unknown'); x.leads++; if (l.lead_status === 'converted') x.admissions++; x.revenue_paise += paid.get(l.learner_id) ?? 0; }
  const costs = [
    ...(await query(`SELECT channel AS source, SUM(amount_paise) AS p FROM ad_campaign_spend WHERE org_id = $1 AND month BETWEEN $2 AND $3 GROUP BY channel`, [orgId, q.from, q.to])),
    ...(await query(`SELECT channel AS source, SUM(amount_paise) AS p FROM demo_ad_spend WHERE org_id = $1 AND month BETWEEN $2 AND $3 GROUP BY channel`, [orgId, q.from, q.to])),
    ...(await query(`SELECT source, SUM(amount_paise) AS p FROM lead_source_costs WHERE org_id = $1 AND month BETWEEN $2 AND $3 GROUP BY source`, [orgId, q.from, q.to])),
  ];
  for (const c of costs) row(srcKey(c.source), String(c.source)).cost_paise += Number(c.p);
  const rows = [...by.values()].map((x) => ({ ...x, revenue: x.revenue_paise / 100, cost: x.cost_paise / 100, conversion: x.leads ? Math.round((x.admissions / x.leads) * 1000) / 10 : null,
    cost_per_lead: x.cost_paise && x.leads ? Math.round(x.cost_paise / x.leads) / 100 : null, cost_per_admission: x.cost_paise && x.admissions ? Math.round(x.cost_paise / x.admissions) / 100 : null,
    roi: x.cost_paise ? Math.round(((x.revenue_paise - x.cost_paise) / x.cost_paise) * 1000) / 10 : null })).sort((a, b) => b.revenue - a.revenue || b.leads - a.leads);
  ok(res, { from: q.from, to: q.to, rows, typed_costs: await query(`SELECT month, source, amount_paise / 100 AS amount, note FROM lead_source_costs WHERE org_id = $1 AND month BETWEEN $2 AND $3 ORDER BY month, source`, [orgId, q.from, q.to]),
    note: 'Revenue is fees actually received from people who enquired in these months (refunds taken off). Costs are ad spend already recorded plus costs typed in here.' });
}));
p63GrowthRouter.put('/lead-roi/costs', requirePerm('crm:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), source: z.string().trim().min(2).max(80), amount: z.number().min(0).max(100_000_000), note: z.string().trim().max(200).nullish() }), req.body);
  const orgId = orgIdOf(req);
  if (b.amount === 0) await exec(`DELETE FROM lead_source_costs WHERE org_id = $1 AND month = $2 AND source = $3`, [orgId, b.month, b.source]);
  else await exec(`INSERT INTO lead_source_costs (org_id, month, source, amount_paise, note, updated_by) VALUES ($1,$2,$3,$4,$5,$6) ON DUPLICATE KEY UPDATE amount_paise = VALUES(amount_paise), note = VALUES(note), updated_by = VALUES(updated_by)`,
    [orgId, b.month, b.source, Math.round(b.amount * 100), b.note ?? null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'crm.source_cost_saved', entityType: 'lead_source_costs', entityId: `${b.month}:${b.source}`.slice(0, 36), next: b, req });
  ok(res, { saved: true });
}));

// =============================================================================== 9. family wallet
export async function walletBalance(orgId: string, learnerId: string, db?: Db) {
  return Number((await queryOne(`SELECT COALESCE(SUM(amount_paise), 0) AS b FROM family_wallet WHERE org_id = $1 AND learner_id = $2`, [orgId, learnerId], db))?.b ?? 0);
}
/** Use the wallet on the learner's open fees (oldest first) as a discount. `by` is the staff member on whose behalf it runs. */
export async function applyWallet(db: Db, orgId: string, learnerId: string, by: AuthUser) {
  let bal = await walletBalance(orgId, learnerId, db); if (bal <= 0) return { used_paise: 0, fees: 0 };
  const { setFeeDiscount } = await import('../fees/adjust.js');
  const fees = await query(`SELECT f.id, f.title, f.discount_amount, f.gross_amount, f.net_amount, COALESCE((SELECT SUM(i.paid_amount) FROM fee_installments i WHERE i.learner_fee_id = f.id), 0) AS paid
      FROM learner_fees f WHERE f.org_id = $1 AND f.learner_id = $2 AND f.status = 'active' ORDER BY f.start_date, f.created_at FOR UPDATE`, [orgId, learnerId], db);
  // the wallet was earned under the school's referral rules, so the staff discount limit does not apply to using it
  const actor: AuthUser = { ...by, permissions: new Set([...by.permissions, 'fee:discount', 'fee:discount_unlimited']) };
  let used = 0; let n = 0;
  for (const f of fees) {
    if (bal <= 0) break;
    const open = Math.round((Number(f.net_amount) - Number(f.paid)) * 100); if (open <= 0) continue;
    const take = Math.min(open, bal); const newDiscount = Math.round(Number(f.discount_amount) * 100) + take;
    await setFeeDiscount(db, { orgId, user: actor }, { feeId: f.id, type: 'amount', value: newDiscount / 100, reason: `Family wallet credit used: ${rupees(take)}` });
    await exec(`INSERT INTO family_wallet (id, org_id, learner_id, amount_paise, kind, ref_id, note, created_by) VALUES ($1,$2,$3,$4,'used',$5,$6,$7)`, [newId(), orgId, learnerId, -take, f.id, `Used on ${String(f.title).slice(0, 200)}`, by.id], db);
    bal -= take; used += take; n++;
  }
  return { used_paise: used, fees: n };
}
/** Called when a referral reward is given (Phase 25 referrals): the reward goes to the referrer's wallet when the school uses the wallet. */
export async function creditReferral(db: Db, orgId: string, referrerId: string, friendId: string, friendName: string, amountPaise: number, by: AuthUser) {
  const s = await settingsOf(orgId, db); if (!s.wallet_on || amountPaise <= 0) return null;
  const r: any = await exec(`INSERT IGNORE INTO family_wallet (id, org_id, learner_id, amount_paise, kind, ref_id, note, created_by) VALUES ($1,$2,$3,$4,'referral',$5,$6,$7)`,
    [newId(), orgId, referrerId, amountPaise, friendId, `Referral reward for inviting ${friendName}`.slice(0, 300), by.id], db);
  if (!r.affectedRows) return null;
  return applyWallet(db, orgId, referrerId, by);
}
const canSeeLearner = async (req: any, learnerId: string) => {
  if (req.user.permissions.has('fee:read') || req.user.isSuperAdmin) return true;
  return req.user.access?.ownLearnerIds?.includes(learnerId) ?? false;
};
p63GrowthRouter.get('/wallet/:learnerId', requireAnyPerm('fee:read', 'portal:parent', 'portal:learner'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.learnerId);
  if (!(await canSeeLearner(req, id))) throw notFound('Learner');
  const s = await settingsOf(orgId);
  ok(res, { on: s.wallet_on, balance: (await walletBalance(orgId, id)) / 100, entries: await query(`SELECT id, amount_paise / 100 AS amount, kind, note, created_at FROM family_wallet WHERE org_id = $1 AND learner_id = $2 ORDER BY created_at DESC LIMIT 100`, [orgId, id]) });
}));
p63GrowthRouter.put('/wallet-settings', requirePerm('fee:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ on: z.boolean() }), req.body); await saveSettings(orgIdOf(req), req.user!.id, { wallet_on: b.on }); ok(res, { saved: true });
}));
p63GrowthRouter.post('/wallet/:learnerId/credit', requirePerm('fee:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ amount: z.number().min(1).max(1_000_000), note: z.string().trim().min(3).max(300), apply_now: z.boolean().default(true) }), req.body);
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.learnerId);
  if (!(await queryOne(`SELECT 1 AS x FROM learners WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [id, orgId]))) throw notFound('Learner');
  const out = await tx(async (db) => {
    await exec(`INSERT INTO family_wallet (id, org_id, learner_id, amount_paise, kind, note, created_by) VALUES ($1,$2,$3,$4,'manual',$5,$6)`, [newId(), orgId, id, Math.round(b.amount * 100), b.note, req.user!.id], db);
    return b.apply_now ? applyWallet(db, orgId, id, req.user!) : { used_paise: 0, fees: 0 };
  });
  await audit({ orgId, actor: req.user, action: 'fee.wallet_credit', entityType: 'learner', entityId: id, next: { amount: b.amount, note: b.note, used: out.used_paise / 100 }, req });
  ok(res, { balance: (await walletBalance(orgId, id)) / 100, used: out.used_paise / 100, fees: out.fees }, undefined, 201);
}));
p63GrowthRouter.post('/wallet/:learnerId/apply', requirePerm('fee:manage'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.learnerId);
  const out = await tx((db) => applyWallet(db, orgId, id, req.user!));
  if (!out.used_paise) throw badRequest('There is no wallet balance, or no open fee to use it on.');
  ok(res, { used: out.used_paise / 100, fees: out.fees, balance: (await walletBalance(orgId, id)) / 100 });
}));

// =============================================================================== 10. online counselling
type Meet = (a: { summary: string; description: string; start: Date; end: Date; attendee: string | null }) => Promise<{ ok: true; url: string; eventId: string } | { ok: false; error: string }>;
export const googleMeetConfigured = () => !!(env.GOOGLE_SA_EMAIL && env.GOOGLE_SA_KEY && env.GOOGLE_IMPERSONATE) || meetMaker !== googleMeet;
let tokenCache: { token: string; exp: number } | null = null;
async function googleToken() {
  if (tokenCache && tokenCache.exp > Date.now() + 60_000) return tokenCache.token;
  const now = Math.floor(Date.now() / 1000); const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'RS256', typ: 'JWT' }); const claims = b64({ iss: env.GOOGLE_SA_EMAIL, sub: env.GOOGLE_IMPERSONATE, scope: 'https://www.googleapis.com/auth/calendar.events', aud: env.GOOGLE_OAUTH_URL, iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(`${head}.${claims}`).sign(String(env.GOOGLE_SA_KEY).replace(/\\n/g, '\n')).toString('base64url');
  const r = await fetch(env.GOOGLE_OAUTH_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${sig}` }), signal: AbortSignal.timeout(10_000) });
  const jb: any = await r.json().catch(() => null);
  if (!r.ok || !jb?.access_token) throw new Error(String(jb?.error_description ?? jb?.error ?? `Google sign-in failed (HTTP ${r.status})`).slice(0, 200));
  tokenCache = { token: jb.access_token, exp: Date.now() + Number(jb.expires_in ?? 3600) * 1000 }; return tokenCache.token;
}
const googleMeet: Meet = async (a) => {
  if (!(env.GOOGLE_SA_EMAIL && env.GOOGLE_SA_KEY && env.GOOGLE_IMPERSONATE)) return { ok: false, error: 'Google Meet is not set up.' };
  try {
    const token = await googleToken();
    const r = await fetch(`${env.GOOGLE_API_BASE}/calendar/v3/calendars/${encodeURIComponent(env.GOOGLE_CALENDAR_ID)}/events?conferenceDataVersion=1&sendUpdates=${a.attendee ? 'all' : 'none'}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ summary: a.summary, description: a.description, start: { dateTime: a.start.toISOString() }, end: { dateTime: a.end.toISOString() }, attendees: a.attendee ? [{ email: a.attendee }] : [],
        conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } }) });
    const jb: any = await r.json().catch(() => null);
    const url = jb?.hangoutLink ?? jb?.conferenceData?.entryPoints?.find((e: any) => e.entryPointType === 'video')?.uri;
    return r.ok && url ? { ok: true, url: String(url), eventId: String(jb.id ?? '') } : { ok: false, error: String(jb?.error?.message ?? `HTTP ${r.status}`).slice(0, 300) };
  } catch (e: any) { return { ok: false, error: String(e?.message ?? 'Network error').slice(0, 300) }; }
};
let meetMaker: Meet = googleMeet;
export function setMeetMaker(f: Meet | null) { meetMaker = f ?? googleMeet; }

async function counsellorsOf(orgId: string) {
  const byRole = await query(`SELECT DISTINCT u.id, u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = 'counsellor' ORDER BY u.full_name`, [orgId]);
  if (byRole.length) return byRole;
  return query(`SELECT DISTINCT u.id, u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id
      WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND p.code = 'crm:manage' ORDER BY u.full_name LIMIT 10`, [orgId]);
}
export async function counselSlots(orgId: string, days = 7, now = new Date()) {
  const s = await settingsOf(orgId); const tz = await orgTz(orgId); const people = await counsellorsOf(orgId);
  if (!people.length) return [];
  const booked = await query(`SELECT counsellor_id, starts_at FROM counsel_bookings WHERE org_id = $1 AND status = 'booked' AND starts_at > NOW(3)`, [orgId]);
  const busy = new Set(booked.map((b) => `${b.counsellor_id}|${new Date(b.starts_at).getTime()}`));
  const out: { at: string; free: number }[] = []; let ymd = partsIn(now, tz).ymd;
  for (let d = 0; d < days; d++, ymd = addDaysYmd(ymd, 1)) {
    const dow = new Date(`${ymd}T12:00:00Z`).getUTCDay(); if (!s.counsel_days.includes(dow)) continue;
    for (let m = s.counsel_from * 60; m + s.counsel_slot_min <= s.counsel_to * 60; m += s.counsel_slot_min) {
      const at = zoned(ymd, Math.floor(m / 60), m % 60, tz); if (at.getTime() < now.getTime() + 60 * 60_000) continue;
      const free = people.filter((p) => !busy.has(`${p.id}|${at.getTime()}`)).length; if (free) out.push({ at: at.toISOString(), free });
    }
  }
  return out;
}
async function orgBySlug(slug: string) {
  const o = await queryOne(`SELECT id, name, slug, timezone, brand_color, brand_app_name FROM organizations WHERE slug = $1 AND deleted_at IS NULL AND status = 'active'`, [slug]);
  if (!o) throw notFound('School'); const s = await settingsOf(o.id); if (!s.counsel_on) throw notFound('Counselling booking');
  return { o, s };
}
p63GrowthPublic.get('/counsel/:slug', limit('counsel page', 120), wrap(async (req, res) => {
  const { o, s } = await orgBySlug(String(req.params.slug));
  ok(res, { school: o.brand_app_name || o.name, color: o.brand_color, timezone: o.timezone, slot_minutes: s.counsel_slot_min, slots: await counselSlots(o.id), online: googleMeetConfigured() || !!s.counsel_meeting_url });
}));
p63GrowthPublic.post('/counsel/:slug/book', limit('counsel booking', 10), wrap(async (req, res) => {
  const { o, s } = await orgBySlug(String(req.params.slug));
  const b = parse(z.object({ name: z.string().trim().min(2).max(120), phone: z.string().trim().min(8).max(20), email: z.string().trim().email().max(190).nullish().or(z.literal('')), child_name: z.string().trim().max(120).nullish(),
    note: z.string().trim().max(500).nullish(), at: z.string().datetime(), website: z.string().max(0).optional() }), req.body);
  const phone = normalizeMobile(b.phone); if (!phone) throw badRequest('Enter a valid mobile number.', [{ field: 'phone', message: 'A 10-digit mobile number.' }]);
  const at = new Date(b.at); const slots = await counselSlots(o.id);
  if (!slots.some((x) => x.at === at.toISOString())) throw conflict('That time is no longer free. Pick another.', 'SLOT_TAKEN');
  if (await queryOne(`SELECT 1 AS x FROM counsel_bookings WHERE org_id = $1 AND phone = $2 AND status = 'booked' AND starts_at > NOW(3)`, [o.id, phone])) throw conflict('You already have a counselling session booked. We will see you then.', 'ALREADY_BOOKED');
  const people = await counsellorsOf(o.id); const end = new Date(at.getTime() + s.counsel_slot_min * 60_000);
  // the free counsellor with the fewest sessions that day
  const dayLoad = new Map((await query(`SELECT counsellor_id, COUNT(*) AS n FROM counsel_bookings WHERE org_id = $1 AND status = 'booked' AND DATE(starts_at) = DATE($2) GROUP BY counsellor_id`, [o.id, at])).map((r) => [r.counsellor_id, Number(r.n)]));
  const id = newId(); let chosen: { id: string; full_name: string } | null = null;
  for (const p of [...people].sort((a, c) => (dayLoad.get(a.id) ?? 0) - (dayLoad.get(c.id) ?? 0))) {
    try {
      await exec(`INSERT INTO counsel_bookings (id, org_id, counsellor_id, starts_at, ends_at, name, phone, email, child_name, note, slot_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, o.id, p.id, at, end, b.name, phone, b.email || null, b.child_name ?? null, b.note ?? null, `${p.id}|${at.getTime()}`]);
      chosen = p; break;
    } catch (e: any) { if (e?.errno !== 1062) throw e; }
  }
  if (!chosen) throw conflict('That time is no longer free. Pick another.', 'SLOT_TAKEN');
  const learner = await queryOne(`SELECT l.id FROM learners l WHERE l.org_id = $1 AND l.deleted_at IS NULL AND ${ownsNumber('$2')} ORDER BY l.created_at LIMIT 1`, [o.id, phone]);
  let meetUrl: string | null = null; let source: string | null = null; let meetError: string | null = null; let eventId: string | null = null;
  if (googleMeetConfigured()) {
    const m = await meetMaker({ summary: `Counselling: ${b.name}${b.child_name ? ` (for ${b.child_name})` : ''}`, description: `Booked online with ${o.brand_app_name || o.name}. Phone ${phone}.${b.note ? ` Note: ${b.note}` : ''}`, start: at, end, attendee: b.email || null });
    if (m.ok) { meetUrl = m.url; source = 'google'; eventId = m.eventId; } else meetError = m.error;
  }
  if (!meetUrl && s.counsel_meeting_url) { meetUrl = s.counsel_meeting_url; source = 'fixed'; }
  await exec(`UPDATE counsel_bookings SET learner_id = $2, meet_url = $3, meet_source = $4, meet_error = $5, calendar_event_id = $6 WHERE id = $1`, [id, learner?.id ?? null, meetUrl, source, meetError, eventId]);
  const tz = o.timezone || 'Asia/Kolkata'; const when = new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(at);
  await notifyUsers(undefined as any, { orgId: o.id, userIds: [chosen.id], kind: 'crm', title: `Counselling with ${b.name}: ${when}`, body: `${phone}${b.child_name ? ` · for ${b.child_name}` : ''}${meetUrl ? ` · ${meetUrl}` : ''}`, link: '/crm?tab=counselling', learnerId: learner?.id ?? null }).catch(() => undefined);
  let whatsapp = false;
  try { const { runWithCtx } = await import('../engage/context.js'); const { send } = await import('../bots/runtime.js');
    const r = await runWithCtx({ orgId: o.id }, () => send(phone, { type: 'text', text: `Your counselling session with ${o.brand_app_name || o.name} is booked for ${when} with ${chosen!.full_name}.${meetUrl ? ` Join here: ${meetUrl}` : ' We will call you on this number.'}` }, { orgId: o.id }));
    whatsapp = !!r.ok; } catch (e) { logger.warn({ err: e }, 'counselling confirmation not sent on WhatsApp'); }
  if (b.email) { const { queueMessage } = await import('../email/outbox.js'); await queueMessage({ orgId: o.id, orgName: o.brand_app_name || o.name, to: b.email, toName: b.name, subject: `Counselling booked: ${when}`, category: 'transactional',
    paragraphs: [`Hello ${b.name}, your counselling session is booked for ${when} with ${chosen.full_name}.`, meetUrl ? 'Join with the button below at that time.' : 'We will call you on your mobile number at that time.'], button: meetUrl ? { label: 'Join the session', url: meetUrl } : null }).catch(() => null); }
  ok(res, { id, when, counsellor: chosen.full_name, meet_url: meetUrl, whatsapp_sent: whatsapp }, undefined, 201);
}));
p63GrowthRouter.get('/counsel', requirePerm('crm:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId); const o = await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [orgId]);
  ok(res, { settings: { on: s.counsel_on, days: s.counsel_days, from: s.counsel_from, to: s.counsel_to, slot_minutes: s.counsel_slot_min, meeting_url: s.counsel_meeting_url }, google_meet: googleMeetConfigured(), page_url: `${appUrl()}/counsel/${o?.slug}`,
    counsellors: await counsellorsOf(orgId),
    bookings: await query(`SELECT b.id, b.starts_at, b.ends_at, b.name, b.phone, b.email, b.child_name, b.note, b.learner_id, b.meet_url, b.meet_source, b.meet_error, b.status, u.full_name AS counsellor FROM counsel_bookings b JOIN users u ON u.id = b.counsellor_id
      WHERE b.org_id = $1 AND b.starts_at > DATE_SUB(NOW(3), INTERVAL 30 DAY) ORDER BY b.starts_at DESC LIMIT 200`, [orgId]) });
}));
p63GrowthRouter.put('/counsel/settings', requirePerm('crm:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ on: z.boolean(), days: z.array(z.number().int().min(0).max(6)).min(1).max(7), from: z.number().int().min(0).max(23), to: z.number().int().min(1).max(24), slot_minutes: z.number().int().refine((n) => [20, 30, 45, 60].includes(n), 'Use 20, 30, 45 or 60 minutes.'),
    meeting_url: z.string().trim().url().startsWith('https://', 'Use an https:// link.').max(500).nullable() }).refine((x) => x.to > x.from, { message: 'The end must be after the start.', path: ['to'] }), req.body);
  await saveSettings(orgIdOf(req), req.user!.id, { counsel_on: b.on, counsel_days: [...new Set(b.days)].sort(), counsel_from: b.from, counsel_to: b.to, counsel_slot_min: b.slot_minutes, counsel_meeting_url: b.meeting_url }); ok(res, { saved: true });
}));
p63GrowthRouter.post('/counsel/:id/status', requirePerm('crm:read'), wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['done', 'no_show', 'cancelled']) }), req.body);
  const r: any = await exec(`UPDATE counsel_bookings SET status = $3, slot_key = NULL WHERE id = $1 AND org_id = $2 AND status = 'booked'`, [parse(uuid, req.params.id), orgIdOf(req), b.status]);
  if (!r.affectedRows) throw conflict('This booking is already closed.', 'CLOSED'); ok(res, { saved: true });
}));

// =============================================================================== 11. duplicate learners
const nameKey = (s: string) => String(s ?? '').toLowerCase().replace(/[^a-z0-9ऀ-ॿఀ-౿]+/g, '');
export async function findDuplicates(orgId: string) {
  const ls = await query(`SELECT l.id, l.full_name, l.mobile, l.email, l.date_of_birth, l.learner_code, l.created_at, l.branch_id,
      (SELECT GROUP_CONCAT(pa.mobile) FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = l.id) AS parent_mobiles
      FROM learners l WHERE l.org_id = $1 AND l.deleted_at IS NULL LIMIT 20000`, [orgId]);
  const skip = new Set((await query(`SELECT a_id, b_id FROM learner_not_duplicates WHERE org_id = $1`, [orgId])).map((r) => `${r.a_id}|${r.b_id}`));
  const groups = new Map<string, any[]>();
  for (const l of ls) groups.set(nameKey(l.full_name), [...(groups.get(nameKey(l.full_name)) ?? []), l]);
  const pairs: { a: any; b: any; reasons: string[] }[] = []; const seen = new Set<string>();
  const add = (a: any, b: any, why: string) => {
    const [x, y] = a.id < b.id ? [a, b] : [b, a]; const k = `${x.id}|${y.id}`; if (skip.has(k)) return;
    const p = pairs.find((q) => q.a.id === x.id && q.b.id === y.id); if (p) { if (!p.reasons.includes(why)) p.reasons.push(why); return; }
    if (seen.size > 500) return; seen.add(k); pairs.push({ a: x, b: y, reasons: [why] });
  };
  for (const [, g] of groups) {
    if (g.length < 2) continue;
    for (let i = 0; i < g.length; i++) for (let k = i + 1; k < g.length; k++) {
      const a = g[i]; const b = g[k]; const am = new Set([a.mobile, ...String(a.parent_mobiles ?? '').split(',')].filter(Boolean)); const bm = [b.mobile, ...String(b.parent_mobiles ?? '').split(',')].filter(Boolean);
      if (bm.some((m) => am.has(m))) add(a, b, 'Same name and family number');
      if (a.date_of_birth && b.date_of_birth && String(a.date_of_birth).slice(0, 10) === String(b.date_of_birth).slice(0, 10)) add(a, b, 'Same name and birthday');
    }
  }
  const byEmail = new Map<string, any>();
  for (const l of ls) { const e = String(l.email ?? '').trim().toLowerCase(); if (!e) continue; const o = byEmail.get(e); if (o) add(o, l, 'Same e-mail'); else byEmail.set(e, l); }
  const shape = (l: any) => ({ id: l.id, full_name: l.full_name, learner_code: l.learner_code, mobile: l.mobile, email: l.email, date_of_birth: l.date_of_birth, created_at: l.created_at });
  return pairs.slice(0, 200).map((p) => ({ a: shape(p.a), b: shape(p.b), reasons: p.reasons }));
}
p63GrowthRouter.get('/duplicates', requirePerm('learner:read'), wrap(async (req, res) => ok(res, await findDuplicates(orgIdOf(req)))));
p63GrowthRouter.post('/duplicates/not-same', requirePerm('learner:update'), wrap(async (req, res) => {
  const b = parse(z.object({ a_id: uuid, b_id: uuid }), req.body); const [x, y] = b.a_id < b.b_id ? [b.a_id, b.b_id] : [b.b_id, b.a_id];
  await exec(`INSERT IGNORE INTO learner_not_duplicates (org_id, a_id, b_id, marked_by) VALUES ($1,$2,$3,$4)`, [orgIdOf(req), x, y, req.user!.id]); ok(res, { saved: true });
}));
const NEVER_MOVE = new Set(['learners', 'learner_merges', 'audit_logs', 'learner_not_duplicates', 'data_access_log']);
p63GrowthRouter.post('/duplicates/merge', requirePerm('learner:delete'), limit('learner merge', 30), wrap(async (req, res) => {
  const b = parse(z.object({ keep_id: uuid, merge_id: uuid, confirm: z.literal(true, { message: 'Confirm the merge.' }) }), req.body);
  if (b.keep_id === b.merge_id) throw badRequest('Pick two different learners.');
  const orgId = orgIdOf(req);
  const cols = await query(`SELECT c.table_name, c.column_name, EXISTS (SELECT 1 FROM information_schema.columns o WHERE o.table_schema = c.table_schema AND o.table_name = c.table_name AND o.column_name = 'org_id') AS has_org
      FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = DATABASE() AND c.column_name IN ('learner_id','referred_by_learner_id') ORDER BY c.table_name`);
  const out = await tx(async (db) => {
    const keep = await queryOne(`SELECT * FROM learners WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL FOR UPDATE`, [b.keep_id, orgId], db);
    const gone = await queryOne(`SELECT * FROM learners WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL FOR UPDATE`, [b.merge_id, orgId], db);
    if (!keep || !gone) throw notFound('Learner');
    const moved: Record<string, number> = {}; const left: Record<string, number> = {};
    for (const c of cols) {
      if (NEVER_MOVE.has(c.table_name)) continue;
      const where = `${c.column_name} = $2${Number(c.has_org) ? ' AND org_id = $3' : ''}`;
      const r: any = await exec(`UPDATE IGNORE \`${c.table_name}\` SET ${c.column_name} = $1 WHERE ${where}`, Number(c.has_org) ? [b.keep_id, b.merge_id, orgId] : [b.keep_id, b.merge_id], db);
      if (r.affectedRows) moved[`${c.table_name}.${c.column_name}`] = Number(r.affectedRows);
      const stay = await queryOne(`SELECT COUNT(*) AS n FROM \`${c.table_name}\` WHERE ${where}`, Number(c.has_org) ? [b.merge_id, b.merge_id, orgId] : [b.merge_id, b.merge_id], db);
      if (Number(stay?.n)) left[`${c.table_name}.${c.column_name}`] = Number(stay!.n);
    }
    // fill gaps on the kept record from the other one (never overwrite what the kept record has)
    await exec(`UPDATE learners SET email = COALESCE(email, $2), date_of_birth = COALESCE(date_of_birth, $3), school = COALESCE(school, $4), grade = COALESCE(grade, $5), photo_url = COALESCE(photo_url, $6) WHERE id = $1`,
      [b.keep_id, gone.email, gone.date_of_birth, gone.school, gone.grade, gone.photo_url], db);
    await exec(`UPDATE learners SET deleted_at = NOW(3), status = 'inactive' WHERE id = $1`, [b.merge_id], db);   // the unique mobile / e-mail keys free themselves once deleted
    await exec(`INSERT INTO learner_merges (id, org_id, kept_id, merged_id, moved, left_behind, merged_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [newId(), orgId, b.keep_id, b.merge_id, JSON.stringify(moved), JSON.stringify(left), req.user!.id], db);
    await audit({ orgId, actor: req.user, action: 'learner.merged', entityType: 'learner', entityId: b.keep_id, previous: { merged: b.merge_id, name: gone.full_name, code: gone.learner_code }, next: { moved, left_behind: left }, req }, db);
    return { moved, left_behind: left };
  });
  ok(res, { kept: b.keep_id, ...out });
}));

export { forbidden as _forbidden };
