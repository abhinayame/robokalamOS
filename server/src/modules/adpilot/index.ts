import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, Params, query, queryOne } from '../../db/pool.js';
import { aiConfigured, runAi } from '../../lib/ai.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { seal } from '../engage/secrets.js';
import { orgAdmins } from '../p64/shared.js';
import { act, graph, MetaError, pageToken, reachEstimate, searchInterests, targetingOf, uploadImage } from './meta.js';

/**
 * Ad Autopilot: Meta ads that fill weekend batches.
 *  - Audiences are parents (21+) around chosen places (Hanamkonda, Warangal, Kazipet by default), one per grade band.
 *    Meta does not allow targeting children, so the grade is asked on the instant form and used to route the lead.
 *  - The AI writes ads only from the real facts of the chosen weekend batches (course, grades, days, times, branch, fee, seats).
 *    Any number, price or claim that is not in those facts is rejected before a person even sees the ad.
 *  - A person approves each ad; "Create in Meta" makes everything PAUSED; "Start ads" (with the daily budget typed back) spends.
 *  - Rules run by themselves: stop a campaign when its batches are full or the monthly cap is reached, pause ads that spend without
 *    leads or above the cost-per-lead cap. Raising a budget is only a suggestion unless auto-scale is on, and never passes the caps.
 *  - The AI agent reads the real numbers (Meta's spend and leads, and the OS's own demos and enrolments) and suggests changes
 *    that a person applies or dismisses.
 */
export const adPilotRouter = Router();
adPilotRouter.use(requireOrg);
const read = requirePerm('crm:read'); const manage = requirePerm('crm:manage'); const money = requirePerm('org:manage');

const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const rupees = (p: number | string | null | undefined) => Math.round(Number(p ?? 0)) / 100;
const j = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v);

async function settingsOf(orgId: string) { return queryOne(`SELECT * FROM ad_autopilot_settings WHERE org_id = $1`, [orgId]); }
const metaReady = (s: any) => !!(s?.token_sealed && s.ad_account_id && s.page_id);
function need(s: any) { if (!metaReady(s)) throw conflict('Connect the Meta ad account first (Ad Autopilot → Setup).', 'NOT_CONFIGURED'); return s; }
function metaFail(e: any): never {
  if (e instanceof MetaError) throw new AppError(e.status === 400 ? 400 : 502, 'META_ERROR', `Meta: ${e.message}`);
  throw e;
}

// ---------------------------------------------------------------- setup
adPilotRouter.get('/settings', read, wrap(async (req, res) => {
  const s = await settingsOf(orgIdOf(req));
  ok(res, {
    meta_ready: metaReady(s), ai_ready: aiConfigured(), token_set: !!s?.token_sealed,
    ad_account_id: s?.ad_account_id ?? '', page_id: s?.page_id ?? '', instagram_user_id: s?.instagram_user_id ?? '', wa_number: s?.wa_number ?? '', privacy_url: s?.privacy_url ?? '',
    monthly_cap: rupees(s?.monthly_cap_paise), max_daily: rupees(s?.max_daily_paise), cpl_cap: rupees(s?.cpl_cap_paise), judge_after: rupees(s?.judge_after_paise ?? 50000),
    auto_pause: s ? !!s.auto_pause : true, auto_scale: !!s?.auto_scale, month_spend: await monthSpend(orgIdOf(req)) / 100,
  });
}));
const digits = (n: number) => z.string().trim().regex(new RegExp(`^\\d{5,${n}}$`), 'Digits only.');
adPilotRouter.put('/settings', money, limit('ad settings', 30), wrap(async (req, res) => {
  const b = parse(z.object({
    ad_account_id: z.string().trim().transform((v) => v.replace(/^act_/, '')).pipe(digits(25)), page_id: digits(25), instagram_user_id: digits(25).or(z.literal('')).optional(),
    token: z.string().trim().min(20).max(2000).optional(), wa_number: z.string().trim().regex(/^\+?\d{10,15}$/).or(z.literal('')).optional(),
    privacy_url: z.string().trim().url().refine((u) => u.startsWith('https://'), 'Use an https:// address.').or(z.literal('')).optional(),
    monthly_cap: z.number().min(0).max(10_000_000), max_daily: z.number().min(0).max(1_000_000), cpl_cap: z.number().min(0).max(100_000), judge_after: z.number().min(50).max(100_000),
    auto_pause: z.boolean(), auto_scale: z.boolean(),
  }), req.body);
  const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  if (!b.token && !s?.token_sealed) throw badRequest('Enter the Meta system-user token.', [{ field: 'token', message: 'Required.' }]);
  if (b.max_daily > b.monthly_cap && b.monthly_cap > 0) throw badRequest('The highest daily budget cannot be more than the monthly cap.');
  await exec(`INSERT INTO ad_autopilot_settings (org_id, ad_account_id, page_id, instagram_user_id, token_sealed, wa_number, privacy_url, monthly_cap_paise, max_daily_paise, cpl_cap_paise, judge_after_paise, auto_pause, auto_scale, updated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON DUPLICATE KEY UPDATE ad_account_id = VALUES(ad_account_id), page_id = VALUES(page_id), instagram_user_id = VALUES(instagram_user_id),
      token_sealed = VALUES(token_sealed), wa_number = VALUES(wa_number), privacy_url = VALUES(privacy_url), monthly_cap_paise = VALUES(monthly_cap_paise), max_daily_paise = VALUES(max_daily_paise),
      cpl_cap_paise = VALUES(cpl_cap_paise), judge_after_paise = VALUES(judge_after_paise), auto_pause = VALUES(auto_pause), auto_scale = VALUES(auto_scale), updated_by = VALUES(updated_by)`,
    [orgId, b.ad_account_id, b.page_id, b.instagram_user_id || null, b.token ? seal(b.token) : s.token_sealed, b.wa_number || null, b.privacy_url || null,
      Math.round(b.monthly_cap * 100), Math.round(b.max_daily * 100), Math.round(b.cpl_cap * 100), Math.round(b.judge_after * 100), b.auto_pause ? 1 : 0, b.auto_scale ? 1 : 0, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'ads.settings_updated', entityType: 'organization', entityId: orgId, next: { ...b, token: undefined, token_changed: !!b.token }, req });
  ok(res, { saved: true });
}));

// ---------------------------------------------------------------- weekend batches and their facts
/** Open batches that meet only on Saturday and/or Sunday, with the facts an ad may use. */
export async function weekendBatches(orgId: string, ids?: string[]) {
  const p = new Params(); p.add(orgId);
  const rows = await query(`SELECT b.id, b.name, b.start_date, b.schedule, b.capacity, c.name AS course, c.grade_min, c.grade_max, br.name AS branch, br.city, br.address, fp.total_amount AS fee,
      (SELECT COUNT(*) FROM learner_batch_memberships m WHERE m.batch_id = b.id AND m.status = 'active') AS filled
    FROM batches b JOIN courses c ON c.id = b.course_id AND c.deleted_at IS NULL LEFT JOIN branches br ON br.id = b.branch_id
    LEFT JOIN course_enrol_plans cep ON cep.course_id = c.id AND cep.org_id = b.org_id AND cep.enabled = 1 LEFT JOIN fee_plans fp ON fp.id = cep.fee_plan_id AND fp.status = 'active'
    WHERE b.org_id = $1 AND b.deleted_at IS NULL AND b.status IN ('active','upcoming') ${ids ? `AND b.id IN ${p.in(ids)}` : ''} ORDER BY c.grade_min, b.name LIMIT 300`, p.values);
  return rows.map((r: any) => {
    const sc = j(r.schedule) ?? {}; const days: number[] = Array.isArray(sc.days) ? sc.days : [];
    return {
      id: r.id, name: r.name, course: r.course, grade_min: r.grade_min, grade_max: r.grade_max, branch: r.branch, city: r.city, address: r.address,
      days: days.map((d) => DAY[d]), weekend: days.length > 0 && days.every((d) => d === 0 || d === 6), start: sc.start ?? null, end: sc.end ?? null, mode: sc.mode ?? null,
      starts_on: r.start_date ? new Date(r.start_date).toISOString().slice(0, 10) : null, fee: r.fee == null ? null : Math.round(Number(r.fee)),
      seats_left: r.capacity == null ? null : Math.max(0, Number(r.capacity) - Number(r.filled)),
    };
  });
}
adPilotRouter.get('/weekend-batches', read, wrap(async (req, res) => { ok(res, (await weekendBatches(orgIdOf(req))).filter((b) => b.weekend)); }));

const to12 = (t: string | null) => { if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return null; const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
async function factsFor(orgId: string, c: any) {
  const org = await queryOne(`SELECT name, brand_app_name FROM organizations WHERE id = $1`, [orgId]);
  const aud = await queryOne(`SELECT * FROM ad_audiences WHERE id = $1`, [c.audience_id]);
  const batches = (await weekendBatches(orgId, j(c.batch_ids))).filter((b) => b.weekend);
  const freeDemo = !!(await queryOne(`SELECT 1 AS x FROM demo_slots WHERE org_id = $1 AND status = 'open' AND price_paise = 0 AND starts_at > NOW(3) LIMIT 1`, [orgId]));
  return {
    organization: org?.brand_app_name || org?.name, grades: aud ? `${aud.grade_min}–${aud.grade_max}` : null, grade_min: aud?.grade_min, grade_max: aud?.grade_max,
    areas: aud ? j(aud.places).map((p: any) => p.name) : [], free_demo_class: freeDemo,
    next_step: c.destination === 'whatsapp' ? 'Parents tap to chat on WhatsApp' : 'Parents fill a short form and the centre calls back',
    batches: batches.map((b) => ({ course: b.course, grades: b.grade_min != null ? `${b.grade_min}–${b.grade_max}` : null, days: b.days, time: b.start ? `${to12(b.start)}${b.end ? ` – ${to12(b.end)}` : ''}` : null,
      mode: b.mode, branch: b.branch, city: b.city, address: b.address, starts_on: b.starts_on, fee_rupees: b.fee, seats_left: b.seats_left })),
  };
}

/**
 * Checks ad text against the facts. Every number must come from the facts (grades, times, fees, seats, start date), any ₹ amount must
 * be a real fee, and claims Meta or honesty rule out are refused. Returns the problems (empty = fine).
 */
export function checkAd(texts: string[], f: any): string[] {
  const text = texts.filter(Boolean).join('\n'); const out: string[] = [];
  const allowed = new Set<number>(); const fees = new Set<number>();
  for (let g = Number(f.grade_min ?? 0); g <= Number(f.grade_max ?? -1); g++) allowed.add(g);
  allowed.add(Number(f.batches.length)); allowed.add(2);   // "2 days" (Saturday and Sunday)
  for (const b of f.batches) {
    if (b.fee_rupees != null) { fees.add(b.fee_rupees); allowed.add(b.fee_rupees); }
    if (b.seats_left != null) allowed.add(b.seats_left);
    for (const g of String(b.grades ?? '').match(/\d+/g) ?? []) { for (let x = Number(g); x <= Number(String(b.grades).match(/\d+$/)?.[0] ?? g); x++) allowed.add(x); }
    for (const t of String(b.time ?? '').match(/\d{1,2}:\d{2}/g) ?? []) { const [h, m] = t.split(':').map(Number); allowed.add(h); allowed.add(m); allowed.add(h % 12 || 12); allowed.add(h + 12); }
    if (b.starts_on) { const [y, mo, d] = b.starts_on.split('-').map(Number); allowed.add(y); allowed.add(mo); allowed.add(d); }
  }
  const nums = text.replace(/(\d),(?=\d{2,3}\b)/g, '$1').match(/\d+(?:\.\d+)?/g) ?? [];
  const bad = [...new Set(nums.filter((n) => !allowed.has(Number(n))))];
  if (bad.length) out.push(`Numbers not in the batch facts: ${bad.join(', ')}.`);
  for (const m of text.matchAll(/(?:₹|rs\.?|inr)\s*([\d,]+)/gi)) { const v = Number(m[1].replace(/,/g, '')); if (!fees.has(v)) out.push(`₹${v} is not a fee in the facts.`); }
  if (/(?:₹|rs\.?|inr)\s*[\d,]+/i.test(text) && !fees.size) out.push('No fee is set for these courses, so the ad cannot mention a price.');
  if (/\bfree\b|ఉచిత|मुफ्त|फ्री/i.test(text) && !f.free_demo_class) out.push('"Free" is only allowed when a free demo class is open.');
  const claims: [RegExp, string][] = [
    [/guarantee|గ్యారంటీ|गारंटी/i, 'guarantees'], [/100\s*%/, '"100%" claims'], [/\bbest\b|\bno\.?\s*1\b|#\s*1\b|number one|top[- ]?ranked|నంబర్ 1/i, '"best / No.1" claims'],
    [/discount|% off|cashback|scholarship|offer ends|limited[- ]time|today only|hurry/i, 'offers or urgency that are not in the facts'],
    [/\b(is|are)\s+your\s+(child|kid|son|daughter)s?\b[^.?!]*\b(weak|struggl|fail|behind|slow|poor)/i, 'statements about the reader\'s child (Meta personal-attributes policy)'],
    [/\byour\s+(child|kid|son|daughter)\s+(is|seems)\s+(weak|struggl|fail|behind|slow|poor)/i, 'statements about the reader\'s child (Meta personal-attributes policy)'],
    [/\bare you an?\s+(parent|mother|father|mom|dad|mum)\b/i, 'asking if the reader is a parent (Meta personal-attributes policy)'],
  ];
  for (const [re, what] of claims) if (re.test(text)) out.push(`Not allowed: ${what}.`);
  return [...new Set(out)];
}

// ---------------------------------------------------------------- audiences
const placeSchema = z.object({ name: z.string().trim().min(2).max(60), lat: z.number().min(6).max(37), lng: z.number().min(68).max(98), radius_km: z.number().min(1).max(50) });   // within India
const audienceSchema = z.object({
  name: z.string().trim().min(3).max(120), grade_min: z.number().int().min(1).max(12), grade_max: z.number().int().min(1).max(12),
  age_min: z.number().int().min(21, 'Ads are shown to parents: 21 or older.').max(65), age_max: z.number().int().min(21).max(65),
  places: z.array(placeSchema).min(1).max(20), interests: z.array(z.object({ id: z.string().regex(/^\d{5,25}$/), name: z.string().max(120) })).max(20).default([]),
}).refine((a) => a.grade_max >= a.grade_min, 'Grade "to" must be at least grade "from".').refine((a) => a.age_max >= a.age_min, 'Age "to" must be at least age "from".');
/** Pins to check on a map before the first campaign; radius in km. */
export const TRICITY = [
  { name: 'Hanamkonda', lat: 18.0109, lng: 79.5570, radius_km: 5 },
  { name: 'Warangal', lat: 17.9689, lng: 79.5941, radius_km: 5 },
  { name: 'Kazipet', lat: 17.9806, lng: 79.5126, radius_km: 3 },
];
const STARTER_AUDIENCES = [
  { name: 'Parents · grades 3–5 · Hanamkonda–Warangal', grade_min: 3, grade_max: 5, age_min: 27, age_max: 45 },
  { name: 'Parents · grades 6–8 · Hanamkonda–Warangal', grade_min: 6, grade_max: 8, age_min: 30, age_max: 50 },
  { name: 'Parents · grades 9–12 · Hanamkonda–Warangal', grade_min: 9, grade_max: 12, age_min: 33, age_max: 55 },
];
const audRow = (a: any) => ({ ...a, places: j(a.places), interests: j(a.interests) ?? [] });
adPilotRouter.get('/audiences', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  if (!(await queryOne(`SELECT 1 AS x FROM ad_audiences WHERE org_id = $1 LIMIT 1`, [orgId])))
    for (const a of STARTER_AUDIENCES) await exec(`INSERT INTO ad_audiences (id, org_id, name, grade_min, grade_max, age_min, age_max, places, interests) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'[]')`,
      [newId(), orgId, a.name, a.grade_min, a.grade_max, a.age_min, a.age_max, JSON.stringify(TRICITY)]);
  ok(res, (await query(`SELECT * FROM ad_audiences WHERE org_id = $1 AND deleted_at IS NULL ORDER BY grade_min, name`, [orgId])).map(audRow));
}));
adPilotRouter.post('/audiences', manage, wrap(async (req, res) => {
  const b = parse(audienceSchema, req.body); const id = newId(); const orgId = orgIdOf(req);
  await exec(`INSERT INTO ad_audiences (id, org_id, name, grade_min, grade_max, age_min, age_max, places, interests, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, orgId, b.name, b.grade_min, b.grade_max, b.age_min, b.age_max, JSON.stringify(b.places), JSON.stringify(b.interests), req.user!.id]);
  ok(res, { id }, undefined, 201);
}));
adPilotRouter.put('/audiences/:id', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const b = parse(audienceSchema, req.body);
  const r: any = await exec(`UPDATE ad_audiences SET name = $3, grade_min = $4, grade_max = $5, age_min = $6, age_max = $7, places = $8, interests = $9, reach_low = NULL, reach_high = NULL, reach_at = NULL WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`,
    [id, orgIdOf(req), b.name, b.grade_min, b.grade_max, b.age_min, b.age_max, JSON.stringify(b.places), JSON.stringify(b.interests)]);
  if (!r.affectedRows) throw notFound('Audience');
  ok(res, { saved: true });
}));
adPilotRouter.delete('/audiences/:id', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  if (await queryOne(`SELECT 1 AS x FROM ad_campaigns WHERE audience_id = $1 AND status IN ('ready','live','paused')`, [id])) throw conflict('A campaign in Meta uses this audience.');
  await exec(`UPDATE ad_audiences SET deleted_at = NOW(3) WHERE id = $1 AND org_id = $2`, [id, orgId]);
  ok(res, { deleted: true });
}));
adPilotRouter.post('/audiences/:id/reach', manage, limit('ad reach', 20), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = need(await settingsOf(orgId));
  const a = await queryOne(`SELECT * FROM ad_audiences WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [parse(uuid, req.params.id), orgId]); if (!a) throw notFound('Audience');
  const r = await reachEstimate(s, targetingOf(a)).catch(metaFail);
  await exec(`UPDATE ad_audiences SET reach_low = $2, reach_high = $3, reach_at = NOW(3) WHERE id = $1`, [a.id, r.low, r.high]);
  ok(res, r);
}));
adPilotRouter.get('/interests', manage, limit('ad interests', 30), wrap(async (req, res) => {
  const q = parse(z.string().trim().min(2).max(60), req.query.q); const s = need(await settingsOf(orgIdOf(req)));
  ok(res, await searchInterests(s, q).catch(metaFail));
}));

// ---------------------------------------------------------------- campaigns
const campaignSchema = z.object({
  name: z.string().trim().min(3).max(120), audience_id: uuid, batch_ids: z.array(uuid).min(1).max(12), destination: z.enum(['lead_form', 'whatsapp']),
  image_url: z.string().trim().url().refine((u) => u.startsWith('https://') || (process.env.NODE_ENV === 'test' && process.env.OUTBOUND_ALLOW_LOCAL === '1'), 'Use an https:// picture address.'),
  daily_budget: z.number().min(1).max(1_000_000), start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  lead_form_id: z.string().regex(/^\d{5,30}$/).nullish(),
});
async function checkCampaign(orgId: string, b: z.infer<typeof campaignSchema>) {
  const s = await settingsOf(orgId);
  if (!s?.max_daily_paise) throw badRequest('Set the highest daily budget in Setup first.');
  if (b.daily_budget * 100 > Number(s.max_daily_paise)) throw badRequest(`The daily budget is above your limit of ₹${rupees(s.max_daily_paise)}.`);
  if (b.end_date && b.end_date < b.start_date) throw badRequest('The end date is before the start date.');
  if (!(await queryOne(`SELECT 1 AS x FROM ad_audiences WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.audience_id, orgId]))) throw notFound('Audience');
  const bs = await weekendBatches(orgId, b.batch_ids);
  if (bs.length !== new Set(b.batch_ids).size) throw badRequest('One of the batches is not open.');
  const notWeekend = bs.filter((x) => !x.weekend); if (notWeekend.length) throw badRequest(`Not a weekend batch: ${notWeekend.map((x) => x.name).join(', ')}.`);
  if (b.destination === 'whatsapp' && !s.wa_number) throw badRequest('Add the WhatsApp number in Setup for click-to-WhatsApp ads.');
}
adPilotRouter.post('/campaigns', manage, wrap(async (req, res) => {
  const b = parse(campaignSchema, req.body); const orgId = orgIdOf(req); await checkCampaign(orgId, b); const id = newId();
  await exec(`INSERT INTO ad_campaigns (id, org_id, audience_id, name, batch_ids, destination, lead_form_id, image_url, daily_paise, start_date, end_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, orgId, b.audience_id, b.name, JSON.stringify(b.batch_ids), b.destination, b.lead_form_id ?? null, b.image_url, Math.round(b.daily_budget * 100), b.start_date, b.end_date ?? null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'ads.campaign_created', entityType: 'ad_campaign', entityId: id, next: b, req });
  ok(res, { id }, undefined, 201);
}));
async function campaignOf(orgId: string, id: string) {
  const c = await queryOne(`SELECT * FROM ad_campaigns WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!c) throw notFound('Campaign'); return c;
}
adPilotRouter.put('/campaigns/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const c = await campaignOf(orgId, parse(uuid, req.params.id));
  if (!['draft', 'failed'].includes(c.status) || c.meta_campaign_id) throw conflict('This campaign is already in Meta; change its budget or pause it instead.');
  const b = parse(campaignSchema, req.body); await checkCampaign(orgId, b);
  await exec(`UPDATE ad_campaigns SET audience_id = $2, name = $3, batch_ids = $4, destination = $5, lead_form_id = $6, image_url = $7, daily_paise = $8, start_date = $9, end_date = $10, status = 'draft', error = NULL WHERE id = $1`,
    [c.id, b.audience_id, b.name, JSON.stringify(b.batch_ids), b.destination, b.lead_form_id ?? null, b.image_url, Math.round(b.daily_budget * 100), b.start_date, b.end_date ?? null]);
  ok(res, { saved: true });
}));

/** Per ad: Meta's numbers (spend, impressions, clicks, leads) and the OS's own (leads, demos booked, enrolled) for its Meta ad id. */
async function statsFor(orgId: string, campaignIds: string[]) {
  if (!campaignIds.length) return new Map<string, any>();
  const p = new Params(); p.add(orgId);
  const meta = await query(`SELECT creative_id, SUM(spend_paise) AS spend, SUM(impressions) AS impressions, SUM(clicks) AS clicks, SUM(meta_leads) AS meta_leads,
      SUM(IF(day >= DATE_SUB(CURDATE(), INTERVAL 3 DAY), spend_paise, 0)) AS spend3, SUM(IF(day >= DATE_SUB(CURDATE(), INTERVAL 3 DAY), meta_leads, 0)) AS leads3
    FROM ad_insights_daily WHERE org_id = $1 AND campaign_id IN ${p.in(campaignIds)} GROUP BY creative_id`, p.values);
  const pa = new Params(); const ads = await query(`SELECT id, meta_ad_id FROM ad_creatives WHERE campaign_id IN ${pa.in(campaignIds)} AND meta_ad_id IS NOT NULL`, pa.values);
  const byAd = new Map<string, any>();
  if (ads.length) {
    const q = new Params(); q.add(orgId); const list = q.in(ads.map((a: any) => a.meta_ad_id));
    const rows = await query(`SELECT t.ad_id, COUNT(*) AS leads,
        SUM(EXISTS (SELECT 1 FROM demo_bookings b WHERE b.learner_id = t.learner_id AND b.status IN ('booked','attended','no_show'))) AS booked,
        SUM(COALESCE(cl.lead_status = 'converted', 0)) AS enrolled
      FROM (SELECT DISTINCT ad_id, learner_id FROM (
          SELECT e.ad_id, e.learner_id FROM lead_ad_events e WHERE e.org_id = $1 AND e.learner_id IS NOT NULL AND e.ad_id IN ${list}
          UNION SELECT JSON_UNQUOTE(JSON_EXTRACT(c.ad_ids, '$.ad_id')), c.learner_id FROM crm_leads c WHERE c.org_id = $1 AND JSON_UNQUOTE(JSON_EXTRACT(c.ad_ids, '$.ad_id')) IN ${list}) u) t
      LEFT JOIN crm_leads cl ON cl.learner_id = t.learner_id GROUP BY t.ad_id`, q.values);
    for (const r of rows) byAd.set(String(r.ad_id), r);
  }
  const m = new Map<string, any>();
  for (const a of ads) { const r = byAd.get(String(a.meta_ad_id)); m.set(a.id, { leads: Number(r?.leads ?? 0), booked: Number(r?.booked ?? 0), enrolled: Number(r?.enrolled ?? 0) }); }
  for (const r of meta) m.set(r.creative_id, { ...(m.get(r.creative_id) ?? { leads: 0, booked: 0, enrolled: 0 }), spend: Number(r.spend) / 100, impressions: Number(r.impressions), clicks: Number(r.clicks), meta_leads: Number(r.meta_leads), spend3: Number(r.spend3) / 100, leads3: Number(r.leads3) });
  return m;
}
const zero = { spend: 0, impressions: 0, clicks: 0, meta_leads: 0, leads: 0, booked: 0, enrolled: 0, spend3: 0, leads3: 0 };
function sum(list: any[]) {
  const t = list.reduce((a, x) => { for (const k of Object.keys(zero)) a[k] += Number(x[k] ?? 0); return a; }, { ...zero });
  const leads = Math.max(t.meta_leads, t.leads);
  return { ...t, spend: Math.round(t.spend * 100) / 100, ctr: t.impressions ? Math.round((t.clicks / t.impressions) * 10000) / 100 : null, cost_per_lead: leads ? Math.round(t.spend / leads) : null, cost_per_enrolment: t.enrolled ? Math.round(t.spend / t.enrolled) : null };
}
async function campaignView(orgId: string, rows: any[]) {
  const stats = await statsFor(orgId, rows.map((c) => c.id));
  const creatives = rows.length ? await query(`SELECT * FROM ad_creatives WHERE campaign_id IN ${new Params().in(rows.map((c) => c.id))} ORDER BY created_at`, rows.map((c) => c.id)) : [];
  const auds = new Map((await query(`SELECT id, name, grade_min, grade_max FROM ad_audiences WHERE org_id = $1`, [orgId])).map((a: any) => [a.id, a]));
  return rows.map((c) => {
    const cr = creatives.filter((x: any) => x.campaign_id === c.id).map((x: any) => ({ ...x, stats: { ...zero, ...(stats.get(x.id) ?? {}) } }));
    return { ...c, batch_ids: j(c.batch_ids), daily_budget: rupees(c.daily_paise), audience: auds.get(c.audience_id) ?? null, creatives: cr, totals: sum(cr.map((x: any) => x.stats)) };
  });
}
adPilotRouter.get('/campaigns', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, await campaignView(orgId, await query(`SELECT * FROM ad_campaigns WHERE org_id = $1 ORDER BY FIELD(status,'live','ready','paused','draft','failed','ended'), created_at DESC LIMIT 100`, [orgId])));
}));
adPilotRouter.get('/campaigns/:id', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const c = await campaignOf(orgId, parse(uuid, req.params.id));
  ok(res, { ...(await campaignView(orgId, [c]))[0], facts: await factsFor(orgId, c) });
}));

// ---------------------------------------------------------------- ads (creatives)
const adOut = z.object({ variants: z.array(z.object({
  language: z.enum(['en', 'te']), angle: z.string().max(80), headline: z.string().max(80), primary_text: z.string().max(700), description: z.string().max(80),
})).max(12) });
/** The AI writes ad variants from the facts only; anything that fails the fact check is dropped and reported. */
export async function writeAds(orgId: string, c: any, o: { languages: ('en' | 'te')[]; per: number; note?: string | null }) {
  if (!aiConfigured()) throw conflict('AI is not set up: add ANTHROPIC_API_KEY on the server.', 'AI_OFF');
  const f = await factsFor(orgId, c);
  if (!f.batches.length) throw conflict('None of this campaign\'s batches is an open weekend batch any more.');
  const out = await runAi({
    system: `You write Facebook and Instagram ads for ${f.organization}, a robotics and coding centre. Readers are parents living in ${f.areas.join(', ')} (Telangana) whose children are in grades ${f.grades}.
Rules:
- Use ONLY the facts given (courses, grades, days, times, branch, fee, seats, start date). Never invent prices, discounts, offers, results, rankings, awards, years of experience, or urgency.
- Mention a fee only exactly as given; if fee_rupees is null do not mention any price. Say "free" only if free_demo_class is true.
- Do not say anything about the reader's own child (no "is your child struggling/weak"), and do not ask "are you a parent" — Meta's personal-attributes policy.
- Make the weekend timing the hook: learning on Saturday/Sunday without clashing with school. Be warm, concrete and local (name the branch / area).
- Telugu ("te") is natural Telugu in Telugu script; common English words like robotics, coding, AI may stay in English. English ("en") is simple Indian English.
- headline up to 40 characters, primary_text up to 280 characters (2–4 short lines, at most 2 emoji), description up to 30 characters.
- Each variant takes a different angle (e.g. hands-on robot building, future skills, weekend convenience, seats left / small batch).`,
    user: `Facts (JSON):\n${JSON.stringify(f, null, 1)}\n\nWrite ${o.per} variant(s) for each language: ${o.languages.join(', ')}. ${o.note ? `Extra direction from the team (must still follow the rules): ${o.note}` : ''}`,
    schema: adOut, maxTokens: 3000,
  });
  if (!out) throw new AppError(502, 'AI_FAILED', 'The AI could not write ads just now. Try again.');
  const made: string[] = []; const rejected: { headline: string; why: string[] }[] = [];
  for (const v of out.variants.slice(0, o.per * o.languages.length)) {
    const why = checkAd([v.headline, v.primary_text, v.description], f);
    if (v.headline.length > 40) why.push('Headline longer than 40 characters.');
    if (v.primary_text.length > 300) why.push('Text longer than 300 characters.');
    if (v.description.length > 30) why.push('Description longer than 30 characters.');
    if (why.length) { rejected.push({ headline: v.headline, why }); continue; }
    const id = newId(); made.push(id);
    await exec(`INSERT INTO ad_creatives (id, org_id, campaign_id, language, angle, headline, primary_text, description, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ai')`,
      [id, orgId, c.id, v.language, v.angle.slice(0, 80), v.headline, v.primary_text, v.description || null]);
  }
  return { created: made.length, rejected };
}
adPilotRouter.post('/campaigns/:id/write', manage, limit('ad writer', 10), wrap(async (req, res) => {
  const b = parse(z.object({ languages: z.array(z.enum(['en', 'te'])).min(1).max(2).default(['en', 'te']), per: z.number().int().min(1).max(4).default(2), note: z.string().trim().max(300).nullish() }), req.body ?? {});
  const orgId = orgIdOf(req); const c = await campaignOf(orgId, parse(uuid, req.params.id));
  if (c.status === 'ended') throw conflict('This campaign has ended.');
  const r = await writeAds(orgId, c, b);
  await audit({ orgId, actor: req.user, action: 'ads.ai_written', entityType: 'ad_campaign', entityId: c.id, next: { created: r.created, rejected: r.rejected.length }, req });
  ok(res, r, undefined, 201);
}));
const creativeText = z.object({ language: z.enum(['en', 'te']), headline: z.string().trim().min(3).max(40), primary_text: z.string().trim().min(10).max(300), description: z.string().trim().max(30).nullish() });
adPilotRouter.post('/campaigns/:id/creatives', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const c = await campaignOf(orgId, parse(uuid, req.params.id)); const b = parse(creativeText, req.body);
  const why = checkAd([b.headline, b.primary_text, b.description ?? ''], await factsFor(orgId, c));
  if (why.length) throw badRequest(`This ad does not match the batch facts: ${why.join(' ')}`);
  const id = newId();
  await exec(`INSERT INTO ad_creatives (id, org_id, campaign_id, language, angle, headline, primary_text, description, source) VALUES ($1,$2,$3,$4,'Written by the team',$5,$6,$7,'staff')`, [id, orgId, c.id, b.language, b.headline, b.primary_text, b.description || null]);
  ok(res, { id }, undefined, 201);
}));
adPilotRouter.put('/creatives/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const cr = await queryOne(`SELECT * FROM ad_creatives WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!cr) throw notFound('Ad');
  const b = parse(z.object({ status: z.enum(['approved', 'rejected', 'draft']).optional(), text: creativeText.partial().optional() }), req.body);
  if (cr.meta_ad_id) throw conflict('This ad is already in Meta. Pause it and write a new one instead.');
  const next = { ...cr, ...(b.text ?? {}) };
  if (b.text) {
    const why = checkAd([next.headline, next.primary_text, next.description ?? ''], await factsFor(orgId, await campaignOf(orgId, cr.campaign_id)));
    if (why.length) throw badRequest(`This ad does not match the batch facts: ${why.join(' ')}`);
  }
  await exec(`UPDATE ad_creatives SET language = $2, headline = $3, primary_text = $4, description = $5, status = $6, source = IF($7, 'staff', source), approved_by = IF($6 = 'approved', $8, approved_by) WHERE id = $1`,
    [id, next.language, next.headline, next.primary_text, next.description ?? null, b.status ?? (b.text ? 'draft' : cr.status), b.text ? 1 : 0, req.user!.id]);
  if (b.status) await audit({ orgId, actor: req.user, action: `ads.creative_${b.status}`, entityType: 'ad_creative', entityId: id, req });
  ok(res, { saved: true });
}));

// ---------------------------------------------------------------- instant form
adPilotRouter.post('/campaigns/:id/lead-form', money, limit('ad lead form', 10), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = need(await settingsOf(orgId)); const c = await campaignOf(orgId, parse(uuid, req.params.id));
  if (!s.privacy_url) throw badRequest('Add your privacy policy address in Setup: Meta requires it on instant forms.');
  const a = await queryOne(`SELECT * FROM ad_audiences WHERE id = $1`, [c.audience_id]);
  const branches = [...new Set((await weekendBatches(orgId, j(c.batch_ids))).map((b) => b.branch).filter(Boolean))] as string[];
  const grades = Array.from({ length: a.grade_max - a.grade_min + 1 }, (_x, i) => a.grade_min + i);
  const token = await pageToken(s).catch(metaFail);
  const form = await graph(s, `${s.page_id}/leadgen_forms`, { method: 'POST', token, params: {
    name: `${c.name} · ${new Date().toISOString().slice(0, 10)}`.slice(0, 100), locale: 'EN_US', block_display_for_non_targeted_viewer: true,
    questions: [{ type: 'FULL_NAME' }, { type: 'PHONE' },
      { type: 'CUSTOM', key: 'child_name', label: "Child's name" },
      { type: 'CUSTOM', key: 'child_grade', label: "Child's grade (class)", options: grades.map((g) => ({ key: `g${g}`, value: `Grade ${g}` })) },
      ...(branches.length > 1 ? [{ type: 'CUSTOM', key: 'preferred_branch', label: 'Preferred centre', options: branches.map((b, i) => ({ key: `b${i}`, value: b })) }] : [])],
    privacy_policy: { url: s.privacy_url, link_text: 'Privacy policy' },
    thank_you_page: { title: 'Thank you!', body: 'Our team will call you to find a weekend slot for your child.', button_type: 'VIEW_WEBSITE', button_text: 'Done', website_url: s.privacy_url.replace(/(https:\/\/[^/]+).*/, '$1') },
  } }).catch(metaFail);
  await exec(`UPDATE ad_campaigns SET lead_form_id = $2 WHERE id = $1`, [c.id, String(form.id)]);
  await audit({ orgId, actor: req.user, action: 'ads.lead_form_created', entityType: 'ad_campaign', entityId: c.id, next: { form_id: form.id }, req });
  ok(res, { lead_form_id: String(form.id) }, undefined, 201);
}));

// ---------------------------------------------------------------- Meta: create (paused), start, pause
const ist = (d: string, end = false) => `${d}T${end ? '23:59:00' : '00:00:00'}+0530`;
/** Creates the campaign, ad set and one ad per approved text in Meta, all PAUSED. Safe to re-run after a failure: finished steps are kept. */
export async function createInMeta(orgId: string, c: any) {
  const s = need(await settingsOf(orgId));
  const ads = await query(`SELECT * FROM ad_creatives WHERE campaign_id = $1 AND status = 'approved' AND meta_ad_id IS NULL ORDER BY created_at`, [c.id]);
  if (!ads.length && !(await queryOne(`SELECT 1 AS x FROM ad_creatives WHERE campaign_id = $1 AND meta_ad_id IS NOT NULL`, [c.id]))) throw badRequest('Approve at least one ad first.');
  if (c.destination === 'lead_form' && !c.lead_form_id) throw badRequest('Create the instant form first (or paste its id).');
  if (Number(c.daily_paise) > Number(s.max_daily_paise)) throw badRequest(`The daily budget is above your limit of ₹${rupees(s.max_daily_paise)}.`);
  const a = await queryOne(`SELECT * FROM ad_audiences WHERE id = $1`, [c.audience_id]);
  const f = await factsFor(orgId, c);
  for (const cr of ads) { const why = checkAd([cr.headline, cr.primary_text, cr.description], f); if (why.length) throw badRequest(`"${cr.headline}" no longer matches the batch facts (${why.join(' ')}). Edit or reject it.`); }
  try {
    const wa = c.destination === 'whatsapp';
    if (!c.meta_campaign_id) {
      const r = await graph(s, `${act(s)}/campaigns`, { method: 'POST', params: { name: c.name, objective: wa ? 'OUTCOME_ENGAGEMENT' : 'OUTCOME_LEADS', status: 'PAUSED', special_ad_categories: [], is_adset_budget_sharing_enabled: false } });
      c.meta_campaign_id = String(r.id); await exec(`UPDATE ad_campaigns SET meta_campaign_id = $2 WHERE id = $1`, [c.id, c.meta_campaign_id]);
    }
    if (!c.meta_adset_id) {
      const today = new Date().toISOString().slice(0, 10); const start = String(c.start_date instanceof Date ? c.start_date.toISOString().slice(0, 10) : c.start_date).slice(0, 10);
      const end = c.end_date ? String(c.end_date instanceof Date ? c.end_date.toISOString().slice(0, 10) : c.end_date).slice(0, 10) : null;
      const r = await graph(s, `${act(s)}/adsets`, { method: 'POST', params: {
        name: `${c.name} · ${a.name}`.slice(0, 200), campaign_id: c.meta_campaign_id, status: 'PAUSED', daily_budget: String(c.daily_paise), billing_event: 'IMPRESSIONS', bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
        optimization_goal: wa ? 'CONVERSATIONS' : 'LEAD_GENERATION', destination_type: wa ? 'WHATSAPP' : 'ON_AD',
        promoted_object: wa ? { page_id: s.page_id, whatsapp_phone_number: s.wa_number } : { page_id: s.page_id },
        targeting: targetingOf(a), ...(start > today ? { start_time: ist(start) } : {}), ...(end ? { end_time: ist(end, true) } : {}),
      } });
      c.meta_adset_id = String(r.id); await exec(`UPDATE ad_campaigns SET meta_adset_id = $2 WHERE id = $1`, [c.id, c.meta_adset_id]);
    }
    const hash = ads.length ? await uploadImage(s, c.image_url) : null;
    for (const cr of ads) {
      const link = wa ? 'https://api.whatsapp.com/send' : (s.privacy_url ? s.privacy_url.replace(/(https:\/\/[^/]+).*/, '$1') : 'https://www.facebook.com/');
      const cta = wa ? { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } } : { type: 'SIGN_UP', value: { lead_gen_form_id: c.lead_form_id } };
      const creative = await graph(s, `${act(s)}/adcreatives`, { method: 'POST', params: {
        name: `${c.name} · ${cr.language} · ${cr.headline}`.slice(0, 100),
        object_story_spec: { page_id: s.page_id, ...(s.instagram_user_id ? { instagram_user_id: s.instagram_user_id } : {}), link_data: { image_hash: hash, message: cr.primary_text, name: cr.headline, description: cr.description ?? undefined, link, call_to_action: cta } },
      } });
      const ad = await graph(s, `${act(s)}/ads`, { method: 'POST', params: { name: `${cr.language.toUpperCase()} · ${cr.headline}`.slice(0, 100), adset_id: c.meta_adset_id, creative: { creative_id: String(creative.id) }, status: 'PAUSED' } });
      await exec(`UPDATE ad_creatives SET meta_creative_id = $2, meta_ad_id = $3, status = IF($4, 'live', 'approved') WHERE id = $1`, [cr.id, String(creative.id), String(ad.id), c.status === 'live' ? 1 : 0]);
      if (c.status === 'live') await graph(s, String(ad.id), { method: 'POST', params: { status: 'ACTIVE' } });
    }
    if (c.status !== 'live' && c.status !== 'paused') await exec(`UPDATE ad_campaigns SET status = 'ready', error = NULL WHERE id = $1`, [c.id]);
    else await exec(`UPDATE ad_campaigns SET error = NULL WHERE id = $1`, [c.id]);
    return { created_ads: ads.length };
  } catch (e: any) {
    if (e instanceof MetaError) { await exec(`UPDATE ad_campaigns SET status = IF(status IN ('live','paused'), status, 'failed'), error = $2 WHERE id = $1`, [c.id, e.message.slice(0, 500)]); }
    metaFail(e);
  }
}
adPilotRouter.post('/campaigns/:id/create-in-meta', money, limit('ad create', 10), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const c = await campaignOf(orgId, parse(uuid, req.params.id));
  if (c.status === 'ended') throw conflict('This campaign has ended.');
  const r = await createInMeta(orgId, c);
  await audit({ orgId, actor: req.user, action: 'ads.created_in_meta', entityType: 'ad_campaign', entityId: c.id, next: r, req });
  ok(res, { ...r, status: (await campaignOf(orgId, c.id)).status });
}));

export async function monthSpend(orgId: string) {
  return Number((await queryOne(`SELECT COALESCE(SUM(spend_paise), 0) AS s FROM ad_insights_daily WHERE org_id = $1 AND day >= DATE_FORMAT(CURDATE(), '%Y-%m-01')`, [orgId]))?.s ?? 0);
}
adPilotRouter.post('/campaigns/:id/start', money, limit('ad start', 10), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = need(await settingsOf(orgId)); const c = await campaignOf(orgId, parse(uuid, req.params.id));
  const b = parse(z.object({ confirm_daily_budget: z.number() }), req.body);
  if (!['ready', 'paused'].includes(c.status)) throw conflict('Create the campaign in Meta first.');
  if (Math.round(b.confirm_daily_budget * 100) !== Number(c.daily_paise)) throw badRequest(`Type the daily budget (₹${rupees(c.daily_paise)}) to confirm.`);
  if (!Number(s.monthly_cap_paise)) throw badRequest('Set a monthly ad cap in Setup first.');
  const spent = await monthSpend(orgId);
  if (spent + Number(c.daily_paise) > Number(s.monthly_cap_paise)) throw conflict(`This month's ads have spent ₹${rupees(spent)} of the ₹${rupees(s.monthly_cap_paise)} cap: not enough left for a day of this campaign.`);
  const full = await batchesFull(orgId, c); if (full) throw conflict('All the batches in this campaign are full.');
  const ads = await query(`SELECT * FROM ad_creatives WHERE campaign_id = $1 AND meta_ad_id IS NOT NULL AND status IN ('approved','live','paused') AND paused_reason IS NULL`, [c.id]);
  if (!ads.length) throw conflict('There is no ad in Meta to start.');
  try {
    for (const a of ads) await graph(s, a.meta_ad_id, { method: 'POST', params: { status: 'ACTIVE' } });
    await graph(s, c.meta_adset_id, { method: 'POST', params: { status: 'ACTIVE' } });
    await graph(s, c.meta_campaign_id, { method: 'POST', params: { status: 'ACTIVE' } });
  } catch (e) { metaFail(e); }
  await exec(`UPDATE ad_creatives SET status = 'live' WHERE campaign_id = $1 AND meta_ad_id IS NOT NULL AND status IN ('approved','live','paused') AND paused_reason IS NULL`, [c.id]);
  await exec(`UPDATE ad_campaigns SET status = 'live', paused_reason = NULL, launched_by = COALESCE(launched_by, $2), launched_at = COALESCE(launched_at, NOW(3)) WHERE id = $1`, [c.id, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'ads.started', entityType: 'ad_campaign', entityId: c.id, next: { daily_budget: rupees(c.daily_paise) }, req });
  ok(res, { status: 'live' });
}));
async function pauseCampaign(orgId: string, c: any, reason: string) {
  const s = need(await settingsOf(orgId));
  if (c.meta_campaign_id) await graph(s, c.meta_campaign_id, { method: 'POST', params: { status: 'PAUSED' } });
  await exec(`UPDATE ad_campaigns SET status = 'paused', paused_reason = $2 WHERE id = $1`, [c.id, reason.slice(0, 300)]);
}
adPilotRouter.post('/campaigns/:id/pause', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const c = await campaignOf(orgId, parse(uuid, req.params.id));
  if (c.status !== 'live') throw conflict('This campaign is not running.');
  await pauseCampaign(orgId, c, 'Paused by the team').catch(metaFail);
  await audit({ orgId, actor: req.user, action: 'ads.paused', entityType: 'ad_campaign', entityId: c.id, req });
  ok(res, { status: 'paused' });
}));

// ---------------------------------------------------------------- sync + rules
async function batchesFull(orgId: string, c: any) {
  const bs = await weekendBatches(orgId, j(c.batch_ids));
  return bs.length > 0 && bs.every((b) => b.seats_left === 0);
}
const LEAD_ACTIONS = { lead_form: ['onsite_conversion.lead_grouped', 'lead', 'leadgen_grouped'], whatsapp: ['onsite_conversion.messaging_conversation_started_7d'] } as const;
export async function syncInsights(orgId: string, s: any) {
  const cs = await query(`SELECT * FROM ad_campaigns WHERE org_id = $1 AND meta_adset_id IS NOT NULL AND (status IN ('live','paused','ready') OR updated_at > DATE_SUB(NOW(3), INTERVAL 8 DAY))`, [orgId]);
  let rows = 0;
  for (const c of cs) {
    const ads = new Map((await query(`SELECT id, meta_ad_id FROM ad_creatives WHERE campaign_id = $1 AND meta_ad_id IS NOT NULL`, [c.id])).map((a: any) => [String(a.meta_ad_id), a.id]));
    if (!ads.size) continue;
    const r = await graph(s, `${c.meta_adset_id}/insights`, { params: { level: 'ad', fields: 'ad_id,spend,impressions,reach,clicks,actions', time_increment: '1', date_preset: 'last_7d', limit: '500' } });
    for (const x of r.data ?? []) {
      const cid = ads.get(String(x.ad_id)); if (!cid || !/^\d{4}-\d{2}-\d{2}$/.test(String(x.date_start))) continue;
      const types: readonly string[] = LEAD_ACTIONS[c.destination as 'lead_form' | 'whatsapp'];
      const leads = Math.max(0, ...((x.actions ?? []) as any[]).filter((a) => types.includes(a.action_type)).map((a) => Number(a.value) || 0));
      await exec(`INSERT INTO ad_insights_daily (creative_id, day, org_id, campaign_id, spend_paise, impressions, reach, clicks, meta_leads) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON DUPLICATE KEY UPDATE spend_paise = VALUES(spend_paise), impressions = VALUES(impressions), reach = VALUES(reach), clicks = VALUES(clicks), meta_leads = VALUES(meta_leads)`,
        [cid, x.date_start, orgId, c.id, Math.round(Number(x.spend ?? 0) * 100), Number(x.impressions ?? 0), Number(x.reach ?? 0), Number(x.clicks ?? 0), leads]);
      rows++;
    }
  }
  return rows;
}
async function log(orgId: string, l: { campaign_id?: string | null; creative_id?: string | null; source: 'rule' | 'agent' | 'staff'; action: string; reason: string; numbers?: any; budget_paise?: number | null; state: string }) {
  if (l.state === 'suggested' && await queryOne(`SELECT 1 AS x FROM ad_autopilot_log WHERE org_id = $1 AND state = 'suggested' AND action = $2 AND COALESCE(campaign_id,'') = $3 AND COALESCE(creative_id,'') = $4 AND created_at > DATE_SUB(NOW(3), INTERVAL 1 DAY)`,
    [orgId, l.action, l.campaign_id ?? '', l.creative_id ?? ''])) return null;
  const id = newId();
  await exec(`INSERT INTO ad_autopilot_log (id, org_id, campaign_id, creative_id, source, action, reason, numbers, budget_paise, state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, orgId, l.campaign_id ?? null, l.creative_id ?? null, l.source, l.action, l.reason.slice(0, 600), l.numbers ? JSON.stringify(l.numbers) : null, l.budget_paise ?? null, l.state]);
  return id;
}
async function tellAdmins(orgId: string, title: string, body: string) {
  await notifyUsers(undefined as any, { orgId, userIds: await orgAdmins(orgId), kind: 'ads.autopilot', title, body, link: '/ad-autopilot' });
}
async function pauseAd(orgId: string, s: any, cr: any, reason: string) {
  await graph(s, cr.meta_ad_id, { method: 'POST', params: { status: 'PAUSED' } });
  await exec(`UPDATE ad_creatives SET status = 'paused', paused_reason = $2 WHERE id = $1`, [cr.id, reason.slice(0, 300)]);
}
async function setBudget(orgId: string, s: any, c: any, paise: number) {
  if (paise > Number(s.max_daily_paise)) throw badRequest(`₹${rupees(paise)} is above the highest daily budget of ₹${rupees(s.max_daily_paise)}.`);
  await graph(s, c.meta_adset_id, { method: 'POST', params: { daily_budget: String(paise) } });
  await exec(`UPDATE ad_campaigns SET daily_paise = $2 WHERE id = $1`, [c.id, paise]);
}

/** The rules. Saving money (pausing) happens by itself when auto-pause is on; spending more is a suggestion unless auto-scale is on. */
export async function runRules(orgId: string, s: any) {
  const done: string[] = [];
  const live = await query(`SELECT * FROM ad_campaigns WHERE org_id = $1 AND status = 'live'`, [orgId]);
  if (!live.length) return done;
  const spent = await monthSpend(orgId); const cap = Number(s.monthly_cap_paise);
  if (spent >= cap) {
    for (const c of live) { await pauseCampaign(orgId, c, 'Monthly ad cap reached'); await log(orgId, { campaign_id: c.id, source: 'rule', action: 'pause_campaign', reason: `This month's ad spend (₹${rupees(spent)}) reached the cap of ₹${rupees(cap)}.`, numbers: { spent: rupees(spent), cap: rupees(cap) }, state: 'done' }); done.push(`cap:${c.id}`); }
    await tellAdmins(orgId, '⏸️ Ads paused: monthly cap reached', `₹${rupees(spent)} spent of ₹${rupees(cap)}. Raise the cap in Ad Autopilot → Setup to continue.`);
    return done;
  }
  const stats = await statsFor(orgId, live.map((c) => c.id));
  const today = new Date(); const daysLeft = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate() - today.getDate() + 1;
  for (const c of live) {
    if (c.end_date && String(c.end_date instanceof Date ? c.end_date.toISOString() : c.end_date).slice(0, 10) < today.toISOString().slice(0, 10)) {
      await exec(`UPDATE ad_campaigns SET status = 'ended' WHERE id = $1`, [c.id]); done.push(`ended:${c.id}`); continue;
    }
    if (await batchesFull(orgId, c)) {
      if (s.auto_pause) { await pauseCampaign(orgId, c, 'All batches are full'); await log(orgId, { campaign_id: c.id, source: 'rule', action: 'pause_campaign', reason: 'Every batch in this campaign is full, so the ads were stopped.', state: 'done' }); await tellAdmins(orgId, `⏸️ "${c.name}" paused`, 'All its weekend batches are full.'); done.push(`full:${c.id}`); }
      else await log(orgId, { campaign_id: c.id, source: 'rule', action: 'pause_campaign', reason: 'Every batch in this campaign is full. Pause the ads?', state: 'suggested' });
      continue;
    }
    const ads = await query(`SELECT * FROM ad_creatives WHERE campaign_id = $1 AND status = 'live'`, [c.id]);
    let running = ads.length;
    for (const cr of ads) {
      const st = { ...zero, ...(stats.get(cr.id) ?? {}) }; const leads = Math.max(st.meta_leads, st.leads); const spendP = Math.round(st.spend * 100);
      if (spendP < Number(s.judge_after_paise)) continue;
      let why: string | null = null;
      if (!leads) why = `Spent ₹${st.spend} with no leads.`;
      else if (Number(s.cpl_cap_paise) && spendP / leads > Number(s.cpl_cap_paise)) why = `Cost per lead ₹${Math.round(st.spend / leads)} is above the cap of ₹${rupees(s.cpl_cap_paise)}.`;
      if (!why) continue;
      const numbers = { spend: st.spend, leads, clicks: st.clicks, impressions: st.impressions };
      if (s.auto_pause && running > 1) { await pauseAd(orgId, s, cr, why); running--; await log(orgId, { campaign_id: c.id, creative_id: cr.id, source: 'rule', action: 'pause_ad', reason: `"${cr.headline}": ${why}`, numbers, state: 'done' }); done.push(`ad:${cr.id}`); }
      else await log(orgId, { campaign_id: c.id, creative_id: cr.id, source: 'rule', action: running > 1 ? 'pause_ad' : 'new_ads', reason: running > 1 ? `"${cr.headline}": ${why}` : `"${cr.headline}" is the last running ad and ${why.toLowerCase()} Write new ads for this campaign?`, numbers, state: 'suggested' });
    }
    // Scale up only what works: ≥ 5 leads in 3 days at ≤ 60% of the cost-per-lead cap, +20%, within the caps and the month.
    const t = sum(ads.map((cr: any) => ({ ...zero, ...(stats.get(cr.id) ?? {}) })));
    if (Number(s.cpl_cap_paise) && t.leads3 >= 5 && (t.spend3 * 100) / t.leads3 <= 0.6 * Number(s.cpl_cap_paise)) {
      const next = Math.min(Math.round(Number(c.daily_paise) * 1.2), Number(s.max_daily_paise));
      const others = live.filter((x) => x.id !== c.id).reduce((a, x) => a + Number(x.daily_paise), 0);
      if (next > Number(c.daily_paise) && spent + (next + others) * daysLeft <= cap) {
        const reason = `${t.leads3} leads in 3 days at ₹${Math.round(t.spend3 / t.leads3)} each (cap ₹${rupees(s.cpl_cap_paise)}): daily budget ₹${rupees(c.daily_paise)} → ₹${rupees(next)}.`;
        if (s.auto_scale) { await setBudget(orgId, s, c, next); await log(orgId, { campaign_id: c.id, source: 'rule', action: 'set_budget', reason, budget_paise: next, state: 'done' }); done.push(`budget:${c.id}`); }
        else await log(orgId, { campaign_id: c.id, source: 'rule', action: 'set_budget', reason, budget_paise: next, state: 'suggested' });
      }
    }
  }
  return done;
}

const lastRun = new Map<string, number>();
/** From the one-minute loop: each organization with ads in Meta is synced and checked every 3 hours. */
export async function adAutopilotTick(o: { force?: string } = {}) {
  const orgs = await query(`SELECT DISTINCT s.* FROM ad_autopilot_settings s JOIN ad_campaigns c ON c.org_id = s.org_id AND c.meta_adset_id IS NOT NULL AND c.status IN ('live','paused','ready') WHERE s.token_sealed IS NOT NULL ${o.force ? 'AND s.org_id = $1' : ''}`, o.force ? [o.force] : []);
  const out = { synced: 0, actions: 0, failed: 0 };
  for (const s of orgs) {
    if (!o.force && Date.now() - (lastRun.get(s.org_id) ?? 0) < 3 * 3600_000) continue;
    lastRun.set(s.org_id, Date.now());
    try { out.synced += await syncInsights(s.org_id, s); out.actions += (await runRules(s.org_id, s)).length; }
    catch (e: any) { out.failed++; logger.warn({ org: s.org_id, err: e?.message }, 'ad autopilot run failed'); }
  }
  return out;
}
adPilotRouter.post('/sync', manage, limit('ad sync', 6), wrap(async (req, res) => {
  const orgId = orgIdOf(req); need(await settingsOf(orgId));
  try { ok(res, await adAutopilotTick({ force: orgId })); } catch (e) { metaFail(e); }
}));

// ---------------------------------------------------------------- log, agent, apply
adPilotRouter.get('/log', read, wrap(async (req, res) => {
  ok(res, (await query(`SELECT l.*, c.name AS campaign_name, cr.headline FROM ad_autopilot_log l LEFT JOIN ad_campaigns c ON c.id = l.campaign_id LEFT JOIN ad_creatives cr ON cr.id = l.creative_id
    WHERE l.org_id = $1 ORDER BY (l.state = 'suggested') DESC, l.created_at DESC LIMIT 100`, [orgIdOf(req)])).map((l: any) => ({ ...l, numbers: j(l.numbers), budget: l.budget_paise == null ? null : rupees(l.budget_paise) })));
}));
const agentOut = z.object({
  summary: z.string().max(1200),
  suggestions: z.array(z.object({ action: z.enum(['pause_ad', 'set_budget', 'new_ads', 'keep']), campaign_id: z.string(), creative_id: z.string().nullable(), daily_budget_rupees: z.number().nullable(), reason: z.string().max(400) })).max(6),
});
adPilotRouter.post('/agent', manage, limit('ad agent', 6), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  if (!aiConfigured()) throw conflict('AI is not set up: add ANTHROPIC_API_KEY on the server.', 'AI_OFF');
  const cs = await campaignView(orgId, await query(`SELECT * FROM ad_campaigns WHERE org_id = $1 AND status IN ('live','paused','ready') ORDER BY created_at DESC LIMIT 12`, [orgId]));
  if (!cs.length) throw conflict('There is no campaign in Meta to review yet.');
  const data = {
    caps: { monthly_cap: rupees(s?.monthly_cap_paise), spent_this_month: (await monthSpend(orgId)) / 100, max_daily: rupees(s?.max_daily_paise), cost_per_lead_cap: rupees(s?.cpl_cap_paise) || null },
    campaigns: await Promise.all(cs.map(async (c: any) => ({
      campaign_id: c.id, name: c.name, status: c.status, audience: c.audience?.name, daily_budget: c.daily_budget, launched_at: c.launched_at,
      seats_left: (await weekendBatches(orgId, c.batch_ids)).map((b) => ({ batch: b.name, seats_left: b.seats_left })),
      totals: c.totals, ads: c.creatives.filter((x: any) => x.meta_ad_id).map((x: any) => ({ creative_id: x.id, language: x.language, angle: x.angle, headline: x.headline, status: x.status, ...x.stats })),
    }))),
  };
  const out = await runAi({
    system: `You are the ad manager for a robotics centre's weekend-batch Meta ads in Hanamkonda–Warangal. Read the numbers and suggest at most 5 concrete changes.
Rules: base every statement on the numbers given and quote them; never invent figures. "leads" are the OS's own leads, "meta_leads" are what Meta reports; enrolments are what matter most, then demos booked, then leads.
Do not judge an ad that has spent little (under about ₹500) — say it needs more time. A budget must stay at or under max_daily and keep the month under the monthly cap.
Use only the campaign_id / creative_id values given. Use "keep" when the best move is to wait. Write plainly for a busy owner.`,
    user: JSON.stringify(data), schema: agentOut, maxTokens: 2500,
  });
  if (!out) throw new AppError(502, 'AI_FAILED', 'The AI agent could not review the ads just now. Try again.');
  const ids = new Map(cs.map((c: any) => [c.id, new Set(c.creatives.map((x: any) => x.id))]));
  let kept = 0;
  for (const g of out.suggestions) {
    const crs = ids.get(g.campaign_id); if (!crs) continue;
    if (g.action === 'pause_ad' && (!g.creative_id || !crs.has(g.creative_id))) continue;
    let budget: number | null = null;
    if (g.action === 'set_budget') { if (g.daily_budget_rupees == null || g.daily_budget_rupees <= 0) continue; budget = Math.min(Math.round(g.daily_budget_rupees * 100), Number(s?.max_daily_paise ?? 0)); if (!budget) continue; }
    if (await log(orgId, { campaign_id: g.campaign_id, creative_id: g.action === 'pause_ad' ? g.creative_id : null, source: 'agent', action: g.action, reason: g.reason, budget_paise: budget, state: g.action === 'keep' ? 'done' : 'suggested' })) kept++;
  }
  await log(orgId, { source: 'agent', action: 'note', reason: out.summary, state: 'done' });
  ok(res, { summary: out.summary, suggestions: kept });
}));
adPilotRouter.post('/log/:id/dismiss', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r: any = await exec(`UPDATE ad_autopilot_log SET state = 'dismissed', decided_by = $3, decided_at = NOW(3) WHERE id = $1 AND org_id = $2 AND state = 'suggested'`, [parse(uuid, req.params.id), orgId, req.user!.id]);
  if (!r.affectedRows) throw conflict('This suggestion was already handled.');
  ok(res, { state: 'dismissed' });
}));
adPilotRouter.post('/log/:id/apply', money, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const l = await queryOne(`SELECT * FROM ad_autopilot_log WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!l) throw notFound('Suggestion'); if (l.state !== 'suggested') throw conflict('This suggestion was already handled.');
  const s = need(await settingsOf(orgId)); const c = l.campaign_id ? await campaignOf(orgId, l.campaign_id) : null;
  let result: any = {};
  try {
    if (l.action === 'pause_ad') { const cr = await queryOne(`SELECT * FROM ad_creatives WHERE id = $1 AND org_id = $2`, [l.creative_id, orgId]); if (!cr?.meta_ad_id || cr.status !== 'live') throw conflict('This ad is not running.'); await pauseAd(orgId, s, cr, l.reason); }
    else if (l.action === 'pause_campaign') { if (c?.status !== 'live') throw conflict('This campaign is not running.'); await pauseCampaign(orgId, c, l.reason); }
    else if (l.action === 'set_budget') {
      if (!c?.meta_adset_id) throw conflict('This campaign is not in Meta.');
      const others = Number((await queryOne(`SELECT COALESCE(SUM(daily_paise),0) AS d FROM ad_campaigns WHERE org_id = $1 AND status = 'live' AND id <> $2`, [orgId, c.id]))?.d ?? 0);
      const today = new Date(); const daysLeft = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate() - today.getDate() + 1;
      if ((await monthSpend(orgId)) + (Number(l.budget_paise) + others) * daysLeft > Number(s.monthly_cap_paise)) throw conflict('At this budget the month would go over the monthly cap.');
      await setBudget(orgId, s, c, Number(l.budget_paise));
    } else if (l.action === 'new_ads') { if (!c) throw conflict('No campaign.'); result = await writeAds(orgId, c, { languages: ['en', 'te'], per: 1, note: l.reason }); }
    else throw conflict('Nothing to apply.');
  } catch (e) { metaFail(e); }
  await exec(`UPDATE ad_autopilot_log SET state = 'applied', decided_by = $2, decided_at = NOW(3) WHERE id = $1`, [l.id, req.user!.id]);
  await audit({ orgId, actor: req.user, action: `ads.suggestion_applied`, entityType: 'ad_campaign', entityId: l.campaign_id ?? orgId, next: { action: l.action, budget: l.budget_paise == null ? undefined : rupees(l.budget_paise) }, req });
  ok(res, { state: 'applied', ...result });
}));
