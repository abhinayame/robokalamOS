import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { csvCell } from '../../lib/security.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';
import { credsOf, type ConnRow } from './connections.js';
import { toE164 } from './contacts.js';
import { sendRaw, type Result } from './providers.js';
import { beat } from '../system/ops.js';
import { assertWithin } from '../billing/plans.js';
import { inQuietHours, isMarketing, restingPhones } from './sendrules.js';
import { countryOf, CURRENCIES, loadMarkets, PricingError, pricingPageUrl, rateSource, syncMetaRates } from './pricing.js';

/**
 * Phase 40: campaigns v2. Any contact (wa_contacts), chosen by a saved segment or rules, is sent an approved template from one of the
 * organization's own numbers. A run is frozen when it starts (who gets it, with what values); it sends at the campaign's rate per minute
 * and never past the number's daily messaging limit as Meta reports it (the lowest limit is assumed until Meta reports one).
 * Delivered / read / failed come only from WhatsApp's own status webhooks. Clicks (tracked links) and replies are counted separately and
 * shown as engagement estimates, never mixed with WhatsApp's statuses. Costs are estimates from the organization's own rate card.
 */
export const campaignsRouter = Router();
const read = requirePerm('engage:read'); const manage = requirePerm('comms:campaign'); const admin = requirePerm('engage:manage');
const uuid = z.string().uuid();
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };
const mask = (p: string) => p.replace(/\d(?=\d{4})/g, '•');

// ------------------------------------------------------------------ time zones and repeats
/** A wall-clock time ("2026-12-05T10:00") in a time zone, as a UTC Date. */
export function zonedToUtc(local: string, tz: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw badRequest('Use a date and time like 2026-12-05T10:00.');
  const naive = Date.parse(`${local}:00Z`);
  let t = naive - offsetMin(new Date(naive), tz) * 60_000;
  const o2 = offsetMin(new Date(t), tz); if (naive - o2 * 60_000 !== t) t = naive - o2 * 60_000;   // daylight-saving edge
  return new Date(t);
}
function offsetMin(d: Date, tz: string) {
  const v = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(v); return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
}
/** The same wall-clock time, one day / week / month later, in the campaign's time zone. */
export function nextOccurrence(from: Date, rec: string, tz: string): Date {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(from);
  const g = (t: string) => Number(f.find((p) => p.type === t)!.value);
  const d = new Date(Date.UTC(g('year'), g('month') - 1, g('day')));
  if (rec === 'daily') d.setUTCDate(d.getUTCDate() + 1); else if (rec === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
  else { const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); d.setUTCDate(Math.min(day, last)); }
  return zonedToUtc(`${d.toISOString().slice(0, 10)}T${String(g('hour')).padStart(2, '0')}:${String(g('minute')).padStart(2, '0')}`, tz);
}
const validTz = (tz: string) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };

// ------------------------------------------------------------------ segments
const keyRe = /^[a-z][a-z0-9_]{0,39}$/;
const cond = z.object({
  field: z.string().regex(/^(label|list|city|email|source|channel|consent|last_message|added|campaign|custom\.[a-z][a-z0-9_]{0,39})$/, 'Unknown field.'),
  op: z.enum(['has', 'not_has', 'in', 'not_in', 'is', 'is_not', 'contains', 'is_set', 'not_set', 'within_days', 'older_than_days', 'never', 'gt', 'lt',
    'got', 'not_read', 'read_no_reply', 'replied', 'clicked']),   // Phase 51: retargeting by what people did with an earlier campaign
  value: z.union([z.string().trim().max(120), z.number()]).nullish(),
});
export const rulesSchema = z.object({ match: z.enum(['all', 'any']).default('all'), conditions: z.array(cond).max(20).default([]) });
type Rules = z.infer<typeof rulesSchema>;

const REPLY_DAYS = 3;   // a reply within this many days of a campaign message is attributed to it (an estimate)
export const RETARGET_OPS = ['got', 'not_read', 'read_no_reply', 'replied', 'clicked'] as const;
/** Rules as SQL over wa_contacts c (WhatsApp contacts only, linked duplicates excluded). */
function compile(orgId: string, rules: Rules) {
  const p: unknown[] = [orgId]; const add = (v: unknown) => { p.push(v); return `$${p.length}`; };
  const parts: string[] = [];
  const optedOut = `EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = c.org_id AND o.phone = c.phone)`;
  for (const c of rules.conditions) {
    const v = c.value == null ? '' : String(c.value); const n = Number(c.value);
    const days = () => { if (!Number.isInteger(n) || n < 0 || n > 3650) throw badRequest('Enter a number of days (0–3650).'); return n; };
    const textOp = (col: string) => {
      if (c.op === 'is') return `${col} = ${add(v)}`; if (c.op === 'is_not') return `(${col} IS NULL OR ${col} <> ${add(v)})`;
      if (c.op === 'contains') return `${col} LIKE ${add(`%${v.replace(/[%_\\]/g, '\\$&')}%`)}`;
      if (c.op === 'is_set') return `(${col} IS NOT NULL AND ${col} <> '')`; if (c.op === 'not_set') return `(${col} IS NULL OR ${col} = '')`;
      throw badRequest(`"${c.op}" does not apply to ${c.field}.`);
    };
    let s: string;
    if (c.field === 'label') {
      if (!v) throw badRequest('Choose a label.');
      const has = `c.labels LIKE ${add(`%${JSON.stringify(v).replace(/[%_\\]/g, '\\$&')}%`)}`;
      if (c.op === 'has') s = has; else if (c.op === 'not_has') s = `NOT (COALESCE(${has}, FALSE))`; else throw badRequest('Use "has" or "does not have" for labels.');
    } else if (c.field === 'list') {
      if (!z.string().uuid().safeParse(v).success) throw badRequest('Choose a list.');
      const inn = `EXISTS (SELECT 1 FROM wa_list_members m WHERE m.list_id = ${add(v)} AND m.org_id = c.org_id AND m.phone = c.phone)`;
      if (c.op === 'in') s = inn; else if (c.op === 'not_in') s = `NOT ${inn}`; else throw badRequest('Use "in" or "not in" for lists.');
    } else if (c.field === 'city' || c.field === 'email' || c.field === 'source' || c.field === 'channel') s = textOp(`c.${c.field}`);
    else if (c.field === 'consent') {
      if (c.op !== 'is') throw badRequest('Use "is" for consent.');
      if (v === 'opted_in') s = `(c.opted_in_at IS NOT NULL AND NOT ${optedOut})`; else if (v === 'opted_out') s = optedOut; else if (v === 'not_opted_out') s = `NOT ${optedOut}`;
      else throw badRequest('Consent is opted_in, not_opted_out or opted_out.');
    } else if (c.field === 'last_message') {
      if (c.op === 'never') s = `c.last_in_at IS NULL`;
      else if (c.op === 'within_days') s = `c.last_in_at >= DATE_SUB(NOW(3), INTERVAL ${days()} DAY)`;
      else if (c.op === 'older_than_days') s = `(c.last_in_at IS NULL OR c.last_in_at < DATE_SUB(NOW(3), INTERVAL ${days()} DAY))`;
      else throw badRequest('Use "within", "more than … ago" or "never" for the last message.');
    } else if (c.field === 'campaign') {
      // Phase 51: retargeting. The campaign and its repeat runs; statuses are WhatsApp's own, replies and clicks are estimates.
      if (!z.string().uuid().safeParse(v).success) throw badRequest('Choose a campaign.');
      const id = add(v);
      const of = (cond: string) => `EXISTS (SELECT 1 FROM wa_campaign_recipients r WHERE r.org_id = c.org_id AND r.phone = c.phone AND r.campaign_id IN (SELECT k.id FROM wa_campaigns k WHERE k.org_id = c.org_id AND (k.id = ${id} OR k.parent_id = ${id})) AND ${cond})`;
      const got = of(`r.status IN ('sent','delivered','read')`); const read = of(`r.status = 'read'`);
      const replied = of(`r.sent_at IS NOT NULL AND EXISTS (SELECT 1 FROM wa_conversation v WHERE v.org_id = r.org_id AND v.phone = r.phone AND v.direction = 'in' AND v.created_at BETWEEN r.sent_at AND DATE_ADD(r.sent_at, INTERVAL ${REPLY_DAYS} DAY))`);
      if (c.op === 'got') s = got; else if (c.op === 'not_read') s = `${got} AND NOT ${read}`;
      else if (c.op === 'read_no_reply') s = `${read} AND NOT ${replied}`; else if (c.op === 'replied') s = replied;
      else if (c.op === 'clicked') s = of('r.clicked_at IS NOT NULL');
      else throw badRequest('For a campaign, use: received it, did not read it, read but did not reply, replied, or clicked a link.');
    } else if (c.field === 'added') {
      if (c.op === 'within_days') s = `c.first_seen_at >= DATE_SUB(NOW(3), INTERVAL ${days()} DAY)`;
      else if (c.op === 'older_than_days') s = `c.first_seen_at < DATE_SUB(NOW(3), INTERVAL ${days()} DAY)`;
      else throw badRequest('Use "within" or "more than … ago" for when a contact was added.');
    } else {
      const key = c.field.slice(7); if (!keyRe.test(key)) throw badRequest('Unknown custom field.');
      const col = `JSON_UNQUOTE(JSON_EXTRACT(c.custom, '$.${key}'))`;
      if (c.op === 'gt' || c.op === 'lt') { if (!Number.isFinite(n)) throw badRequest('Enter a number.'); s = `CAST(${col} AS DECIMAL(20,4)) ${c.op === 'gt' ? '>' : '<'} ${add(n)}`; }
      else s = textOp(col);
    }
    parts.push(`(${s})`);
  }
  const rule = parts.length ? `AND (${parts.join(rules.match === 'any' ? ' OR ' : ' AND ')})` : '';
  return { where: `c.org_id = $1 AND c.merged_into IS NULL AND c.phone LIKE '+%' ${rule}`, params: p };
}

export const audienceSchema = z.object({ segment_id: uuid.nullish(), rules: rulesSchema.nullish(), require_opt_in: z.boolean().default(true) });
type Audience = z.infer<typeof audienceSchema>;
const rulesOf = async (orgId: string, a: Audience): Promise<Rules> => {
  if (a.segment_id) { const s = await queryOne(`SELECT rules FROM wa_segments WHERE id = $1 AND org_id = $2`, [a.segment_id, orgId]); if (!s) throw badRequest('That segment no longer exists.'); return rulesSchema.parse(j(s.rules, {})); }
  return a.rules ?? { match: 'all', conditions: [] };
};

/** Who matches, who can be messaged, and why anyone cannot. */
export async function resolveAudience(orgId: string, a: Audience, cap = 50_000) {
  const { where, params } = compile(orgId, await rulesOf(orgId, a));
  const rows = await query(`SELECT c.phone, c.name, c.email, c.city, c.custom, c.opted_in_at,
      EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = c.org_id AND o.phone = c.phone) AS opted_out
      FROM wa_contacts c WHERE ${where} ORDER BY c.phone LIMIT ${cap + 1}`, params);
  if (rows.length > cap) throw badRequest(`More than ${cap.toLocaleString('en-IN')} people match. Narrow the audience.`);
  const eligible: any[] = []; const skipped = { opted_out: 0, no_opt_in: 0, invalid_number: 0 };
  for (const r of rows) {
    if (Number(r.opted_out)) skipped.opted_out++;
    else if (!toE164(r.phone)) skipped.invalid_number++;
    else if (a.require_opt_in && !r.opted_in_at) skipped.no_opt_in++;
    else eligible.push({ ...r, custom: j<Record<string, unknown>>(r.custom, {}) });
  }
  return { matched: rows.length, eligible, skipped };
}

campaignsRouter.get('/segments', read, wrap(async (req, res) => {
  const rows = await query(`SELECT s.id, s.name, s.rules, s.created_at, s.updated_at, u.full_name AS created_by_name FROM wa_segments s LEFT JOIN users u ON u.id = s.created_by WHERE s.org_id = $1 ORDER BY s.name`, [orgIdOf(req)]);
  ok(res, rows.map((r: any) => ({ ...r, rules: j(r.rules, {}) })));
}));
campaignsRouter.post('/segments/preview', read, limit('segment preview', 120), wrap(async (req, res) => {
  const b = parse(z.object({ rules: rulesSchema.nullish(), segment_id: uuid.nullish(), require_opt_in: z.boolean().default(true) }), req.body);
  const r = await resolveAudience(orgIdOf(req), b);
  ok(res, { matched: r.matched, eligible: r.eligible.length, skipped: r.skipped, sample: r.eligible.slice(0, 5).map((x) => ({ name: x.name, phone: mask(x.phone), city: x.city })) });
}));
const segBody = z.object({ name: z.string().trim().min(2).max(80), rules: rulesSchema });
campaignsRouter.post('/segments', manage, wrap(async (req, res) => {
  const b = parse(segBody, req.body); const orgId = orgIdOf(req); compile(orgId, b.rules);
  if ((await queryOne(`SELECT COUNT(*) AS n FROM wa_segments WHERE org_id = $1`, [orgId]))!.n >= 200) throw badRequest('Up to 200 segments.');
  const id = newId();
  try { await exec(`INSERT INTO wa_segments (id, org_id, name, rules, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, b.name, JSON.stringify(b.rules), req.user!.id]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict('A segment with this name already exists.', 'DUPLICATE'); throw e; }
  ok(res, { id, ...b }, undefined, 201);
}));
campaignsRouter.put('/segments/:id', manage, wrap(async (req, res) => {
  const b = parse(segBody, req.body); const orgId = orgIdOf(req); compile(orgId, b.rules);
  try { const r: any = await exec(`UPDATE wa_segments SET name = $3, rules = $4 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId, b.name, JSON.stringify(b.rules)]); if (!r.affectedRows) throw notFound('Segment'); }
  catch (e: any) { if (e?.errno === 1062) throw conflict('A segment with this name already exists.', 'DUPLICATE'); throw e; }
  ok(res, { id: req.params.id, ...b });
}));
campaignsRouter.delete('/segments/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const using = await queryOne(`SELECT name FROM wa_campaigns WHERE org_id = $1 AND status IN ('draft','scheduled','repeating') AND JSON_UNQUOTE(JSON_EXTRACT(audience, '$.segment_id')) = $2 LIMIT 1`, [orgId, id]);
  if (using) throw conflict(`The campaign "${using.name}" still uses this segment.`, 'IN_USE');
  const r: any = await exec(`DELETE FROM wa_segments WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!r.affectedRows) throw notFound('Segment');
  ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ rate card and cost estimates
/** The country of a number, from Meta's calling-code table once its rate card has been read (Phase 50), else a built-in list. */
export const marketOf = countryOf;
const CATS = ['MARKETING', 'UTILITY', 'AUTHENTICATION'] as const;
/** The rate in force today for each market and category. */
async function ratesNow(orgId: string) {
  const rows = await query(`SELECT r.market, r.category, r.price, r.currency FROM wa_rate_cards r
      WHERE r.org_id = $1 AND r.effective_from <= CURDATE() AND r.effective_from = (SELECT MAX(x.effective_from) FROM wa_rate_cards x WHERE x.org_id = r.org_id AND x.market = r.market AND x.category = r.category AND x.effective_from <= CURDATE())`, [orgId]);
  const m = new Map<string, { price: number; currency: string }>(); for (const r of rows) m.set(`${r.market}|${r.category}`, { price: Number(r.price), currency: r.currency });
  return m;
}
export async function estimateCost(orgId: string, phones: string[], category: string | null) {
  const cat = String(category ?? '').toUpperCase();
  if (!(CATS as readonly string[]).includes(cat)) return { amount: null, currency: null, by_market: [], missing: [], category: null, note: 'The template has no category from Meta yet. Sync templates first.' };
  await loadMarkets(); const rates = await ratesNow(orgId); const by = new Map<string, number>(); for (const p of phones) { const mk = marketOf(p); by.set(mk, (by.get(mk) ?? 0) + 1); }
  const out: { market: string; people: number; rate: number | null; currency: string | null; amount: number | null }[] = []; const missing: string[] = []; const currencies = new Set<string>();
  for (const [mk, n] of by) {
    const r = rates.get(`${mk}|${cat}`) ?? rates.get(`*|${cat}`);
    if (!r) { missing.push(mk); out.push({ market: mk, people: n, rate: null, currency: null, amount: null }); continue; }
    currencies.add(r.currency); out.push({ market: mk, people: n, rate: r.price, currency: r.currency, amount: Math.round(r.price * n * 10000) / 10000 });
  }
  const single = currencies.size === 1 ? [...currencies][0] : null;
  return { amount: missing.length || !single ? null : Math.round(out.reduce((a, x) => a + (x.amount ?? 0), 0) * 100) / 100, currency: single, by_market: out.sort((a, b) => b.people - a.people), missing, category: cat,
    note: missing.length ? `No rate entered for ${missing.join(', ')} (${cat}). Add it in Rate card.` : currencies.size > 1 ? 'Rates are in more than one currency; see the breakdown.' : 'An estimate from your rate card (Meta\'s list rates). Meta bills you directly, only for delivered messages.' };
}
// Phase 50: Meta's published rate card. The page link is shown wherever costs are; an update reads the rate card from it.
campaignsRouter.get('/pricing', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); await loadMarkets();
  const today = (await queryOne(`SELECT COUNT(*) AS n, SUM(source = 'meta') AS meta FROM wa_rate_cards WHERE org_id = $1`, [orgId]))!;
  const manualNewer = await query(`SELECT m.market, m.category, m.price, m.currency, m.effective_from FROM wa_rate_cards m WHERE m.org_id = $1 AND m.source = 'manual' AND m.effective_from <= CURDATE()
      AND m.effective_from >= COALESCE((SELECT MAX(x.effective_from) FROM wa_rate_cards x WHERE x.org_id = m.org_id AND x.market = m.market AND x.category = m.category AND x.source = 'meta' AND x.effective_from <= CURDATE()), '1000-01-01')
      AND EXISTS (SELECT 1 FROM wa_rate_cards y WHERE y.org_id = m.org_id AND y.source = 'meta') ORDER BY m.market, m.category`, [orgId]);
  const countries = await query(`SELECT country, country_name AS name, meta_market FROM wa_pricing_markets ORDER BY country_name`);
  ok(res, { page_url: pricingPageUrl(), currencies: CURRENCIES, source: await rateSource(orgId), rates: Number(today.n), from_meta: Number(today.meta ?? 0), manual_overrides: manualNewer, countries });
}));
campaignsRouter.post('/pricing/sync', admin, limit('meta rate card', 10), wrap(async (req, res) => {
  const b = parse(z.object({ currency: z.enum(CURRENCIES).default('INR'), auto_update: z.boolean().optional() }), req.body); const orgId = orgIdOf(req);
  let out; try { out = await syncMetaRates(orgId, b.currency, req.user!.id); } catch (e) { if (e instanceof PricingError) throw badRequest(e.message, 'META_PRICING'); throw e; }
  if (b.auto_update != null) await exec(`UPDATE wa_rate_sources SET auto_update = $2 WHERE org_id = $1`, [orgId, b.auto_update ? 1 : 0]);
  await audit({ orgId, actor: req.user, action: 'engage.rate_card_synced', entityType: 'wa_rate_source', entityId: orgId, next: { currency: out.currency, effective_from: out.effective_from, next_effective_from: out.next_effective_from, rows: out.rows }, req });
  ok(res, out);
}));
campaignsRouter.put('/pricing/settings', admin, wrap(async (req, res) => {
  const b = parse(z.object({ auto_update: z.boolean() }), req.body); const orgId = orgIdOf(req);
  await exec(`INSERT INTO wa_rate_sources (org_id, auto_update, updated_by) VALUES ($1,$2,$3) ON DUPLICATE KEY UPDATE auto_update = VALUES(auto_update)`, [orgId, b.auto_update ? 1 : 0, req.user!.id]);
  ok(res, await rateSource(orgId));
}));
/** Cost calculator: how much a template message to this many people in a country costs at today's rate. */
campaignsRouter.get('/pricing/calc', read, wrap(async (req, res) => {
  const q = parse(z.object({ country: z.string().trim().toUpperCase().regex(/^([A-Z]{2}|\*)$/).default('IN'), category: z.enum(CATS).default('MARKETING'), people: z.coerce.number().int().min(1).max(10_000_000).default(1000) }), req.query);
  const rates = await ratesNow(orgIdOf(req)); const r = rates.get(`${q.country}|${q.category}`) ?? rates.get(`*|${q.category}`);
  const row: any = r ? await queryOne(`SELECT effective_from, note, source FROM wa_rate_cards WHERE org_id = $1 AND market IN ($2, '*') AND category = $3 AND price = $4 AND effective_from <= CURDATE() ORDER BY market = '*', effective_from DESC LIMIT 1`, [orgIdOf(req), q.country, q.category, r.price]) : null;
  ok(res, { ...q, rate: r?.price ?? null, currency: r?.currency ?? null, amount: r ? Math.round(r.price * q.people * 100) / 100 : null, effective_from: row?.effective_from ?? null, source: row?.source ?? null, note: row?.note ?? null });
}));
campaignsRouter.get('/rate-cards', read, wrap(async (req, res) => {
  ok(res, await query(`SELECT r.id, r.market, r.category, r.price, r.currency, r.effective_from, r.note, r.source, r.updated_at, u.full_name AS updated_by_name FROM wa_rate_cards r LEFT JOIN users u ON u.id = r.updated_by WHERE r.org_id = $1 ORDER BY r.market = '*', r.market, r.category, r.effective_from DESC`, [orgIdOf(req)]));
}));
const rateBody = z.object({ market: z.string().trim().toUpperCase().regex(/^([A-Z]{2}|\*)$/, 'Use a two-letter country code, or * for all other countries.'), category: z.enum(CATS),
  price: z.number().min(0).max(1000), currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a currency code like INR or USD.'), effective_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().trim().max(200).nullish() });
campaignsRouter.post('/rate-cards', admin, wrap(async (req, res) => {
  const b = parse(rateBody, req.body); const orgId = orgIdOf(req); const id = newId();
  await exec(`INSERT INTO wa_rate_cards (id, org_id, market, category, price, currency, effective_from, note, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON DUPLICATE KEY UPDATE price = VALUES(price), currency = VALUES(currency), note = VALUES(note), updated_by = VALUES(updated_by)`, [id, orgId, b.market, b.category, b.price, b.currency, b.effective_from, b.note ?? null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.rate_card_saved', entityType: 'wa_rate_card', entityId: `${b.market}/${b.category}`, next: b, req });
  ok(res, b, undefined, 201);
}));
campaignsRouter.delete('/rate-cards/:id', admin, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r: any = await exec(`DELETE FROM wa_rate_cards WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!r.affectedRows) throw notFound('Rate'); await audit({ orgId, actor: req.user, action: 'engage.rate_card_deleted', entityType: 'wa_rate_card', entityId: String(req.params.id), req }); ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ campaigns: drafts
const param = z.object({ type: z.enum(['text', 'field', 'link']), value: z.string().trim().min(1).max(1000), fallback: z.string().trim().max(200).nullish() });
const FIELDS = /^(name|first_name|city|email|phone|custom\.[a-z][a-z0-9_]{0,39})$/;
const draftBody = z.object({
  name: z.string().trim().min(2).max(160), connection_id: uuid.nullish(), template_id: uuid.nullish(), params: z.array(param).max(20).default([]),
  extra: z.object({ header_url: z.string().trim().url().max(1000).nullish(), button_suffix: z.array(z.string().trim().max(200)).max(3).nullish() }).nullish(),
  audience: audienceSchema.nullish(),
  send_at_local: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).nullish(), timezone: z.string().max(40).nullish(),
  recurrence: z.enum(['none', 'daily', 'weekly', 'monthly']).default('none'), repeat_until_local: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).nullish(),
  rate_per_minute: z.number().int().min(1).max(6000).default(60), track_links: z.boolean().default(true),
});
type Draft = z.infer<typeof draftBody>;
async function orgTz(orgId: string) { return (await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone ?? 'Asia/Kolkata'; }
async function columns(orgId: string, b: Draft) {
  const tz = b.timezone ?? await orgTz(orgId); if (!validTz(tz)) throw badRequest('Unknown time zone.');
  for (const p of b.params) {
    if (p.type === 'field' && !FIELDS.test(p.value)) throw badRequest(`Unknown contact field "${p.value}".`);
    if (p.type === 'field' && !p.fallback) throw badRequest('Give a fallback for every contact field (used when a contact has no value).');
    if (p.type === 'link' && !/^https?:\/\/\S+$/i.test(p.value)) throw badRequest('A link must start with https://');
  }
  if (b.connection_id && !(await queryOne(`SELECT 1 AS x FROM wa_connections WHERE id = $1 AND org_id = $2`, [b.connection_id, orgId]))) throw badRequest('Unknown number.');
  if (b.template_id && !(await queryOne(`SELECT 1 AS x FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [b.template_id, orgId]))) throw badRequest('Unknown template.');
  if (b.audience?.segment_id && !(await queryOne(`SELECT 1 AS x FROM wa_segments WHERE id = $1 AND org_id = $2`, [b.audience.segment_id, orgId]))) throw badRequest('Unknown segment.');
  if (b.audience?.rules) compile(orgId, b.audience.rules);
  const sendAt = b.send_at_local ? zonedToUtc(b.send_at_local, tz) : null;
  const until = b.repeat_until_local ? zonedToUtc(b.repeat_until_local, tz) : null;
  return [b.name, b.connection_id ?? null, b.template_id ?? null, JSON.stringify(b.params), b.extra ? JSON.stringify(b.extra) : null, b.audience ? JSON.stringify(b.audience) : null, sendAt, tz, b.recurrence, until, b.rate_per_minute, b.track_links];
}
const COLS = `name, connection_id, template_id, params, extra, audience, send_at, timezone, recurrence, repeat_until, rate_per_minute, track_links`;
async function own(req: Request, id: string) {
  const c = await queryOne(`SELECT * FROM wa_campaigns WHERE id = $1 AND org_id = $2`, [id, orgIdOf(req)]); if (!c) throw notFound('Campaign'); return c;
}
campaignsRouter.post('/campaigns', manage, wrap(async (req, res) => {
  const b = parse(draftBody, req.body); const orgId = orgIdOf(req); const id = newId();
  await exec(`INSERT INTO wa_campaigns (id, org_id, created_by, ${COLS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`, [id, orgId, req.user!.id, ...(await columns(orgId, b))]);
  await audit({ orgId, actor: req.user, action: 'engage.campaign_created', entityType: 'wa_campaign', entityId: id, next: { name: b.name }, req });
  ok(res, { id }, undefined, 201);
}));
campaignsRouter.put('/campaigns/:id', manage, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id)); if (c.status !== 'draft') throw conflict('Only a draft can be edited. Duplicate it to change it.', 'NOT_DRAFT');
  const b = parse(draftBody, req.body);
  await exec(`UPDATE wa_campaigns SET ${COLS.split(', ').map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [c.id, ...(await columns(c.org_id, b))]);
  ok(res, { id: c.id });
}));
campaignsRouter.delete('/campaigns/:id', manage, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id)); if (c.status !== 'draft') throw conflict('Only a draft can be deleted. Cancel it instead.', 'NOT_DRAFT');
  await exec(`DELETE FROM wa_campaigns WHERE id = $1`, [c.id]);
  await audit({ orgId: c.org_id, actor: req.user, action: 'engage.campaign_deleted', entityType: 'wa_campaign', entityId: c.id, req }); ok(res, { deleted: true });
}));
campaignsRouter.post('/campaigns/:id/duplicate', manage, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id)); const id = newId();
  await exec(`INSERT INTO wa_campaigns (id, org_id, created_by, ${COLS}) SELECT $1, org_id, $2, CONCAT(LEFT(name, 150), ' (copy)'), connection_id, template_id, params, extra, audience, NULL, timezone, recurrence, NULL, rate_per_minute, track_links FROM wa_campaigns WHERE id = $3`, [id, req.user!.id, c.id]);
  ok(res, { id }, undefined, 201);
}));

// ------------------------------------------------------------------ checks before launch
const TIERS: Record<string, number> = { TIER_50: 50, TIER_250: 250, TIER_1K: 1000, TIER_2K: 2000, TIER_10K: 10_000, TIER_100K: 100_000, TIER_UNLIMITED: Number.POSITIVE_INFINITY };
export const dailyLimit = (tier: string | null) => TIERS[String(tier ?? '').toUpperCase()] ?? 250;
type Tpl = { id: string; name: string; aisensy_campaign_name: string; language: string | null; category: string | null; status: string; meta_status: string | null; connection_id: string | null; variable_names: unknown; components: unknown; body_preview: string | null };
function templateNeeds(t: Tpl) {
  const comps = j<any[]>(t.components, []);
  const header = comps.find((x) => String(x.type).toUpperCase() === 'HEADER');
  const buttons = (comps.find((x) => String(x.type).toUpperCase() === 'BUTTONS')?.buttons ?? []) as any[];
  return {
    body: j<string[]>(t.variable_names, []).length,
    header_media: header && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(header.format).toUpperCase()) ? String(header.format).toLowerCase() as 'image' | 'video' | 'document' : null,
    header_text_var: !!header && String(header.format).toUpperCase() === 'TEXT' && /\{\{1\}\}/.test(String(header.text ?? '')),
    url_buttons: buttons.map((b, i) => ({ i, dyn: String(b.type).toUpperCase() === 'URL' && /\{\{1\}\}/.test(String(b.url ?? '')) })).filter((b) => b.dyn).map((b) => b.i),
  };
}
/** Everything that must be true to send; returns the parts needed to do it. */
async function readyToSend(c: any) {
  const problems: string[] = [];
  const conn = c.connection_id ? await queryOne(`SELECT * FROM wa_connections WHERE id = $1 AND org_id = $2`, [c.connection_id, c.org_id]) as ConnRow & { messaging_tier: string | null; waba_id: string | null; quality_rating: string | null } | null : null;
  if (!conn) problems.push('Choose the number to send from.');
  else if (conn.status === 'disconnected') problems.push('That number is disconnected.');
  else if (!credsOf(conn)) problems.push('That number has no usable access token. Reconnect it.');
  const t = c.template_id ? await queryOne(`SELECT * FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [c.template_id, c.org_id]) as Tpl | null : null;
  if (!t) problems.push('Choose an approved template.');
  else {
    if (t.status !== 'active' || (t.meta_status && t.meta_status !== 'APPROVED')) problems.push(`The template "${t.name}" is not approved by Meta (${t.meta_status ?? t.status}).`);
    if (conn && t.connection_id && t.connection_id !== conn.id) {
      const tc = await queryOne(`SELECT waba_id FROM wa_connections WHERE id = $1`, [t.connection_id]);
      if (!tc || tc.waba_id !== conn.waba_id) problems.push('That template belongs to a different WhatsApp Business account than the number.');
    }
    if (!t.connection_id) problems.push('That template is not from a connected number. Sync templates from Engage → Templates.');
    const need = templateNeeds(t); const params = j<any[]>(c.params, []); const extra = j<any>(c.extra, {});
    if (params.length !== need.body) problems.push(`The template needs ${need.body} value${need.body === 1 ? '' : 's'}; ${params.length} given.`);
    if (need.header_media && !extra.header_url) problems.push(`The template has a ${need.header_media} header: give a link to the ${need.header_media}.`);
    if (need.header_text_var) problems.push('Templates with a variable in a text header are not supported in campaigns.');
    if (need.url_buttons.length && (extra.button_suffix ?? []).filter((x: string) => x).length < need.url_buttons.length) problems.push('The template has a link button that needs its ending filled in.');
  }
  if (!c.audience) problems.push('Choose who receives it.');
  if (c.recurrence !== 'none' && !c.send_at) problems.push('A repeating campaign needs a first send time.');
  if (c.send_at && new Date(c.send_at) <= new Date(Date.now() - 60_000)) problems.push('The send time has passed. Pick a new time or send now.');
  if (c.repeat_until && c.send_at && new Date(c.repeat_until) <= new Date(c.send_at)) problems.push('"Repeat until" must be after the first send.');
  return { problems, conn, t };
}

/** Review: how many get it, who is skipped and why, the estimated cost, and whether the number's daily limit covers it. */
export async function review(c: any) {
  const { problems, conn, t } = await readyToSend(c);
  const aud = c.audience ? await resolveAudience(c.org_id, audienceSchema.parse(j(c.audience, {}))) : null;
  const phones = aud?.eligible.map((x) => x.phone) ?? [];
  // Phase 51: marketing only: people at the frequency cap or recently limited by Meta are left out when sending
  let rules: any = null; let toSend = phones;
  if (isMarketing(t?.category)) {
    const rest = await restingPhones(c.org_id);
    const cap = phones.filter((p) => rest.cap.has(p) && !rest.meta.has(p)).length; const meta = phones.filter((p) => rest.meta.has(p)).length;
    toSend = phones.filter((p) => !rest.cap.has(p) && !rest.meta.has(p));
    rules = { frequency_cap: cap, meta_limited: meta, will_send: toSend.length, cap: rest.settings.freq_cap, cap_days: rest.settings.freq_days, meta_rest_days: rest.settings.meta_rest_days,
      quiet_hours: rest.settings.quiet_on ? { from: rest.settings.quiet_from, to: rest.settings.quiet_to, tz: rest.settings.quiet_tz, now: inQuietHours(rest.settings) } : null };
  }
  const cost = await estimateCost(c.org_id, toSend, t?.category ?? null);
  let limitInfo: any = null;
  if (conn) {
    const lim = dailyLimit(conn.messaging_tier); const used = await usedToday(conn.id);
    limitInfo = { tier: conn.messaging_tier ?? null, daily_limit: Number.isFinite(lim) ? lim : null, used_last_24h: used, assumed: !TIERS[String(conn.messaging_tier ?? '').toUpperCase()],
      days_needed: Number.isFinite(lim) ? Math.max(1, Math.ceil(phones.length / lim)) : 1, quality: conn.quality_rating ?? null };
  }
  const warnings: string[] = [];
  if (aud?.skipped.no_opt_in) warnings.push(`${aud.skipped.no_opt_in} contact(s) have no recorded opt-in and are skipped.`);
  if (aud?.skipped.opted_out) warnings.push(`${aud.skipped.opted_out} contact(s) opted out and are skipped.`);
  if (limitInfo && limitInfo.days_needed > 1) warnings.push(`This number can start conversations with ${limitInfo.daily_limit} people a day, so sending takes about ${limitInfo.days_needed} days.`);
  if (rules?.frequency_cap) warnings.push(`${rules.frequency_cap} contact(s) already got ${rules.cap} marketing message(s) in the last ${rules.cap_days} days and will be skipped (your frequency cap).`);
  if (rules?.meta_limited) warnings.push(`${rules.meta_limited} contact(s) were recently not sent a marketing message by Meta (Meta limits how much marketing one person gets) and will be skipped for ${rules.meta_rest_days} days.`);
  if (rules?.quiet_hours?.now) warnings.push(`It is quiet hours now (${rules.quiet_hours.from}–${rules.quiet_hours.to}). Sending will start at ${rules.quiet_hours.to}.`);
  if (limitInfo?.quality === 'RED') warnings.push('This number\'s quality rating is low (red). Sending marketing now can get the number restricted.');
  if (!aud?.eligible.length && c.audience) problems.push('Nobody in this audience can be messaged.');
  return { problems, warnings, matched: aud?.matched ?? 0, recipients: phones.length, skipped: aud?.skipped ?? null, send_rules: rules, cost, limit: limitInfo,
    template: t ? { id: t.id, name: t.name, category: t.category, language: t.language, body: t.body_preview, needs: templateNeeds(t) } : null,
    sample: aud?.eligible.slice(0, 3).map((x) => ({ name: x.name, phone: mask(x.phone), params: bodyParams(j(c.params, []), x, null, null) })) ?? [] };
}
campaignsRouter.post('/campaigns/:id/review', manage, limit('campaign review', 120), wrap(async (req, res) => ok(res, await review(await own(req, parse(uuid, req.params.id))))));

// ------------------------------------------------------------------ values for one person
function fieldValue(key: string, x: any): string {
  if (key === 'name') return String(x.name ?? '').trim(); if (key === 'first_name') return String(x.name ?? '').trim().split(/\s+/)[0] ?? '';
  if (key === 'city' || key === 'email' || key === 'phone') return String(x[key] ?? '').trim();
  const v = (x.custom ?? {})[key.slice(7)]; return v == null ? '' : String(v).trim();
}
/** One person's template values. Links become tracked links when a token is given. */
export function bodyParams(params: { type: string; value: string; fallback?: string | null }[], x: any, links: Map<string, string> | null, token: string | null) {
  return params.map((p) => {
    if (p.type === 'text') return p.value;
    if (p.type === 'field') return (fieldValue(p.value, x) || p.fallback || '').slice(0, 200);
    const code = links?.get(p.value); return code && token ? `${appUrl()}/r/${code}/${token}` : p.value;
  }).map((s) => s.replace(/[\r\n\t]+/g, ' ').replace(/ {5,}/g, '    '));
}
const linkSecret = () => env.ENGAGE_SECRET_KEY ?? env.JWT_SECRET;
const sig = (rid: string, code: string) => crypto.createHmac('sha256', linkSecret()).update(`${code}.${rid}`).digest('base64url').slice(0, 10);
export const linkToken = (rid: number, code: string) => `${rid.toString(36)}.${sig(rid.toString(36), code)}`;
function payloadFor(t: Tpl, values: string[], extra: any) {
  const need = templateNeeds(t); const comps: any[] = [];
  if (need.header_media && extra?.header_url) comps.push({ type: 'header', parameters: [{ type: need.header_media, [need.header_media]: { link: extra.header_url } }] });
  if (values.length) comps.push({ type: 'body', parameters: values.map((v) => ({ type: 'text', text: v })) });
  need.url_buttons.forEach((i, k) => comps.push({ type: 'button', sub_type: 'url', index: String(i), parameters: [{ type: 'text', text: String(extra?.button_suffix?.[k] ?? '') }] }));
  return { type: 'template', template: { name: t.aisensy_campaign_name, language: { code: t.language ?? 'en' }, ...(comps.length ? { components: comps } : {}) } };
}

// ------------------------------------------------------------------ test send
campaignsRouter.post('/campaigns/:id/test', manage, limit('campaign test', 30), wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id)); const b = parse(z.object({ phone: z.string().trim().min(8).max(20) }), req.body);
  const to = toE164(b.phone); if (!to) throw badRequest('Enter a valid mobile number with the country code.');
  const { problems, conn, t } = await readyToSend({ ...c, audience: c.audience ?? '{}', send_at: null });
  const blocking = problems.filter((p) => !/receives it|send time|first send|Repeat until/.test(p)); if (blocking.length) throw badRequest(blocking[0]);
  if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [c.org_id, to])) throw conflict('This number has opted out of WhatsApp messages.', 'OPTED_OUT');
  const contact = await queryOne(`SELECT phone, name, email, city, custom FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [c.org_id, to]);
  const values = bodyParams(j(c.params, []), contact ? { ...contact, custom: j(contact.custom, {}) } : { phone: to }, null, null);
  const r = await sendRaw(credsOf(conn!)!, to, payloadFor(t!, values, j(c.extra, {})));
  const { logOut, templateLogMessage } = await import('../bots/runtime.js');
  await logOut(to, templateLogMessage(t, values, { headerUrl: j<any>(c.extra, {}).header_url, label: `test of campaign "${c.name}" · template: ${t!.name}` }), { orgId: c.org_id, userId: req.user!.id, result: r });
  if (!r.ok) throw conflict(`WhatsApp did not accept it: ${r.message}`, 'SEND_FAILED');
  ok(res, { sent: true, message_id: r.providerId, values });
}));

// ------------------------------------------------------------------ launch, pause, resume, cancel, retry
/** Freeze who gets this run, with their values; skipped people are kept with the reason. */
async function snapshot(c: any) {
  const aud = await resolveAudience(c.org_id, audienceSchema.parse(j(c.audience, {})));
  const params = j<any[]>(c.params, []);
  const links = new Map<string, string>();
  if (c.track_links) for (const p of params.filter((x) => x.type === 'link')) if (!links.has(p.value)) {
    const code = crypto.randomBytes(6).toString('base64url').slice(0, 8); links.set(p.value, code);
    await exec(`INSERT INTO wa_links (code, org_id, campaign_id, url) VALUES ($1,$2,$3,$4)`, [code, c.org_id, c.id, p.value]);
  }
  await tx(async (db) => {
    for (let i = 0; i < aud.eligible.length; i += 500) {
      const chunk = aud.eligible.slice(i, i + 500); const p: unknown[] = [];
      const rows = chunk.map((x) => { p.push(c.org_id, c.id, x.phone, x.name ? String(x.name).slice(0, 120) : null, JSON.stringify({ values: bodyParams(params, x, null, null) })); const n = p.length; return `($${n - 4},$${n - 3},$${n - 2},$${n - 1},$${n},'pending')`; });
      await exec(`INSERT IGNORE INTO wa_campaign_recipients (org_id, campaign_id, phone, name, params, status) VALUES ${rows.join(',')}`, p, db);
    }
    await exec(`UPDATE wa_campaigns SET total_recipients = $2, skipped = $3, started_at = COALESCE(started_at, NOW(3)), status = 'running', waiting_reason = NULL WHERE id = $1`,
      [c.id, aud.eligible.length, aud.skipped.opted_out + aud.skipped.no_opt_in + aud.skipped.invalid_number], db);
  });
  return { recipients: aud.eligible.length, skipped: aud.skipped };
}

campaignsRouter.post('/campaigns/:id/launch', manage, limit('campaign', 20), wrap(async (req, res) => {
  const b = parse(z.object({ confirm: z.literal(true, { message: 'Review the campaign and confirm.' }), expected_recipients: z.number().int().min(0) }), req.body);
  const c = await own(req, parse(uuid, req.params.id)); if (c.status !== 'draft') throw conflict('This campaign has already been launched.', 'NOT_DRAFT');
  const r = await review(c); if (r.problems.length) throw badRequest(r.problems[0], r.problems.map((m) => ({ field: 'campaign', message: m })));
  if (r.recipients !== b.expected_recipients) throw conflict(`The audience changed since you reviewed it: it is now ${r.recipients} people, not ${b.expected_recipients}. Review it again.`, 'AUDIENCE_CHANGED', { recipients: r.recipients });
  await assertWithin(c.org_id, 'campaign_messages', r.recipients);   // Phase 44: this month's campaign messages
  const repeating = c.recurrence !== 'none';
  const status = repeating ? 'repeating' : c.send_at && new Date(c.send_at) > new Date() ? 'scheduled' : 'running';
  const claimed: any = await exec(`UPDATE wa_campaigns SET status = $2, launched_by = $3, launched_at = NOW(3), est_recipients = $4, est_cost = $5, est_currency = $6, next_run_at = $7 WHERE id = $1 AND status = 'draft'`,
    [c.id, status === 'running' ? 'scheduled' : status, req.user!.id, r.recipients, r.cost.amount, r.cost.currency, repeating ? new Date(c.send_at) : null]);
  if (!claimed.affectedRows) throw conflict('This campaign has already been launched.', 'NOT_DRAFT');
  let out: any = { status };
  if (status === 'running') out = { status, ...(await snapshot({ ...c, status: 'running' })) };
  await audit({ orgId: c.org_id, actor: req.user, action: 'engage.campaign_launched', entityType: 'wa_campaign', entityId: c.id, next: { status, recipients: r.recipients, est_cost: r.cost.amount, currency: r.cost.currency }, req });
  if (status === 'running') kick(c.id);
  ok(res, { id: c.id, ...out, estimate: r.cost });
}));
campaignsRouter.post('/campaigns/:id/pause', manage, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id));
  const r: any = await exec(`UPDATE wa_campaigns SET status = 'paused', paused_at = NOW(3) WHERE id = $1 AND status IN ('running','scheduled','repeating')`, [c.id]);
  if (!r.affectedRows) throw conflict(`A ${c.status} campaign cannot be paused.`, 'BAD_STATE');
  await exec(`UPDATE wa_campaigns SET waiting_reason = $2 WHERE id = $1`, [c.id, `was:${c.status}`]);
  await audit({ orgId: c.org_id, actor: req.user, action: 'engage.campaign_paused', entityType: 'wa_campaign', entityId: c.id, req }); ok(res, { status: 'paused' });
}));
campaignsRouter.post('/campaigns/:id/resume', manage, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id)); if (c.status !== 'paused') throw conflict('Only a paused campaign can be resumed.', 'BAD_STATE');
  const was = String(c.waiting_reason ?? '').startsWith('was:') ? String(c.waiting_reason).slice(4) : 'running';
  const next = was === 'repeating' || was === 'scheduled' ? was : 'running';
  if (next === 'running') { const { problems } = await readyToSend({ ...c, send_at: null }); if (problems.length) throw badRequest(problems[0]); }
  await exec(`UPDATE wa_campaigns SET status = $2, paused_at = NULL, waiting_reason = NULL WHERE id = $1 AND status = 'paused'`, [c.id, next]);
  await audit({ orgId: c.org_id, actor: req.user, action: 'engage.campaign_resumed', entityType: 'wa_campaign', entityId: c.id, req });
  if (next === 'running') kick(c.id);
  ok(res, { status: next });
}));
campaignsRouter.post('/campaigns/:id/cancel', manage, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id)); if (!['running', 'scheduled', 'repeating', 'paused'].includes(c.status)) throw conflict(`A ${c.status} campaign cannot be cancelled.`, 'BAD_STATE');
  const n = await tx(async (db) => {
    const r: any = await exec(`UPDATE wa_campaign_recipients SET status = 'cancelled', claim_token = NULL WHERE campaign_id = $1 AND status IN ('pending','sending')`, [c.id], db);
    await exec(`UPDATE wa_campaigns SET status = 'cancelled', finished_at = NOW(3), next_run_at = NULL, waiting_reason = NULL WHERE id = $1`, [c.id], db); return r.affectedRows;
  });
  await audit({ orgId: c.org_id, actor: req.user, action: 'engage.campaign_cancelled', entityType: 'wa_campaign', entityId: c.id, next: { not_sent: n }, req });
  ok(res, { status: 'cancelled', not_sent: n });
}));
campaignsRouter.post('/campaigns/:id/retry-failed', manage, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id)); if (!['completed', 'failed'].includes(c.status)) throw conflict('Only a finished campaign can be retried.', 'BAD_STATE');
  const { problems } = await readyToSend({ ...c, send_at: null }); if (problems.length) throw badRequest(problems[0]);
  // opted-out numbers, and errors WhatsApp says will not change (not on WhatsApp, blocked marketing, re-engagement), are never retried.
  // Phase 51: nor Meta's marketing limit (131049): retrying it would work around Meta's limit, which we never do.
  const r: any = await exec(`UPDATE wa_campaign_recipients r SET status = 'pending', attempts = 0, next_attempt_at = NULL, error = NULL, claim_token = NULL
      WHERE r.campaign_id = $1 AND r.status = 'failed' AND NOT EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = r.org_id AND o.phone = r.phone)
        AND (r.error IS NULL OR (r.error NOT LIKE 'META_131026%' AND r.error NOT LIKE 'META_131050%' AND r.error NOT LIKE '%131026%' AND r.error NOT LIKE '%131050%' AND r.error NOT LIKE '%131049%'))`, [c.id]);
  if (r.affectedRows) await exec(`UPDATE wa_campaigns SET status = 'running', finished_at = NULL WHERE id = $1`, [c.id]);
  await audit({ orgId: c.org_id, actor: req.user, action: 'engage.campaign_retried', entityType: 'wa_campaign', entityId: c.id, next: { requeued: r.affectedRows }, req });
  if (r.affectedRows) kick(c.id);
  ok(res, { requeued: r.affectedRows });
}));

// ------------------------------------------------------------------ the sender
const BACKOFF_MIN = [1, 5, 15]; export const MAX_ATTEMPTS = BACKOFF_MIN.length + 1;
/** Distinct people this number started a campaign conversation with in the last 24 hours (Meta's messaging limit counts people). */
async function usedToday(connectionId: string) {
  return Number((await queryOne(`SELECT COUNT(DISTINCT r.phone) AS n FROM wa_campaign_recipients r JOIN wa_campaigns c ON c.id = r.campaign_id
      WHERE c.connection_id = $1 AND r.sent_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR)`, [connectionId]))!.n);
}
async function sentLastMinute(connectionId: string) {
  return Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_campaign_recipients r JOIN wa_campaigns c ON c.id = r.campaign_id WHERE c.connection_id = $1 AND r.sent_at > DATE_SUB(NOW(3), INTERVAL 60 SECOND)`, [connectionId]))!.n);
}
let sender: (c: ReturnType<typeof credsOf>, to: string, payload: Record<string, unknown>) => Promise<Result> = (c, to, p) => sendRaw(c!, to, p);
export const setCampaignSender = (f: typeof sender | null) => { sender = f ?? ((c, to, p) => sendRaw(c!, to, p)); };

/** One pass: start what is due, send what the rate and the daily limit allow, close finished runs. Safe to run in several processes. */
export async function runCampaignsOnce(opts: { only?: string } = {}) {
  const stats = { started: 0, sent: 0, failed: 0, retried: 0, waiting: 0, finished: 0 };
  const scope = opts.only ? ` AND id = '${opts.only.replace(/[^0-9a-f-]/gi, '')}'` : '';
  // 1. scheduled one-off campaigns that are due
  for (const c of await query(`SELECT * FROM wa_campaigns WHERE status = 'scheduled' AND send_at <= NOW(3)${scope} LIMIT 20`)) {
    const r: any = await exec(`UPDATE wa_campaigns SET status = 'running' WHERE id = $1 AND status = 'scheduled'`, [c.id]);
    if (r.affectedRows) { await snapshot(c); stats.started++; }
  }
  // 2. repeating campaigns: each due occurrence becomes its own run (with its own report)
  for (const c of await query(`SELECT * FROM wa_campaigns WHERE status = 'repeating' AND next_run_at <= NOW(3)${scope} LIMIT 20`)) {
    const next = nextOccurrence(new Date(c.next_run_at), c.recurrence, c.timezone);
    const done = c.repeat_until && next > new Date(c.repeat_until);
    const r: any = await exec(`UPDATE wa_campaigns SET next_run_at = $2, status = $3, finished_at = IF($3 = 'completed', NOW(3), NULL) WHERE id = $1 AND status = 'repeating' AND next_run_at = $4`,
      [c.id, done ? null : next, done ? 'completed' : 'repeating', new Date(c.next_run_at)]);
    if (!r.affectedRows) continue;
    const runId = newId(); const when = new Intl.DateTimeFormat('en-IN', { timeZone: c.timezone, day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(c.next_run_at));
    await exec(`INSERT INTO wa_campaigns (id, org_id, parent_id, created_by, launched_by, launched_at, status, ${COLS}) SELECT $1, org_id, id, created_by, launched_by, NOW(3), 'running', CONCAT(LEFT(name, 140), ' · ', $2), connection_id, template_id, params, extra, audience, next_run_at, timezone, 'none', NULL, rate_per_minute, track_links FROM wa_campaigns WHERE id = $3`,
      [runId, when, c.id]);
    await snapshot({ ...c, id: runId }); stats.started++;
  }
  // 3. send
  await exec(`UPDATE wa_campaign_recipients SET status = 'pending', claim_token = NULL WHERE status = 'sending' AND claimed_at < DATE_SUB(NOW(3), INTERVAL 5 MINUTE)`);
  const running = await query(`SELECT * FROM wa_campaigns WHERE status = 'running'${scope} ORDER BY launched_at LIMIT 50`);
  const budgets = new Map<string, { minute: number; day: number }>();
  for (const c of running) {
    const { problems, conn, t } = await readyToSend({ ...c, send_at: null, recurrence: 'none' });
    if (problems.length) { await exec(`UPDATE wa_campaigns SET status = 'paused', paused_at = NOW(3), waiting_reason = $2 WHERE id = $1 AND status = 'running'`, [c.id, `Paused: ${problems[0]}`.slice(0, 200)]); continue; }
    const creds = credsOf(conn!)!;
    // Phase 51: marketing waits during quiet hours, and leaves out people at the frequency cap or limited by Meta
    let rest: Awaited<ReturnType<typeof restingPhones>> | null = null;
    if (isMarketing(t!.category)) {
      rest = await restingPhones(c.org_id);
      if (inQuietHours(rest.settings)) {
        stats.waiting++;
        await exec(`UPDATE wa_campaigns SET waiting_reason = $2 WHERE id = $1`, [c.id, `Waiting: quiet hours (${rest.settings.quiet_from}–${rest.settings.quiet_to}). Sending continues automatically at ${rest.settings.quiet_to}.`]);
        continue;
      }
    }
    if (!budgets.has(conn!.id)) { const lim = dailyLimit(conn!.messaging_tier); budgets.set(conn!.id, { minute: Math.max(0, 6000 - (await sentLastMinute(conn!.id))), day: Number.isFinite(lim) ? Math.max(0, lim - (await usedToday(conn!.id))) : Number.POSITIVE_INFINITY }); }
    const bud = budgets.get(conn!.id)!;
    const mine = Math.max(0, c.rate_per_minute - Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE campaign_id = $1 AND sent_at > DATE_SUB(NOW(3), INTERVAL 60 SECOND)`, [c.id]))!.n));
    const take = Math.min(mine, bud.minute, bud.day, 500);
    if (bud.day <= 0) {
      const pending = await queryOne(`SELECT 1 AS x FROM wa_campaign_recipients WHERE campaign_id = $1 AND status = 'pending' LIMIT 1`, [c.id]);
      if (pending) { stats.waiting++; await exec(`UPDATE wa_campaigns SET waiting_reason = $2 WHERE id = $1`, [c.id, `Waiting: the number's daily limit (${dailyLimit(conn!.messaging_tier)} people in 24 hours) is used up. Sending continues automatically.`]); }
    } else if (c.waiting_reason) await exec(`UPDATE wa_campaigns SET waiting_reason = NULL WHERE id = $1`, [c.id]);
    if (take > 0) {
      const token = newId();
      const claimed: any = await exec(`UPDATE wa_campaign_recipients SET status = 'sending', claim_token = $2, claimed_at = NOW(3)
          WHERE campaign_id = $1 AND status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= NOW(3)) ORDER BY id LIMIT ${take}`, [c.id, token]);
      if (claimed.affectedRows) {
        const linkRows = await query(`SELECT code, url FROM wa_links WHERE campaign_id = $1`, [c.id]); const links = new Map<string, string>(linkRows.map((l: any) => [l.url, l.code]));
        const params = j<any[]>(c.params, []); const extra = j<any>(c.extra, {});
        const { logOut, templateLogMessage } = await import('../bots/runtime.js');
        for (const r of await query(`SELECT * FROM wa_campaign_recipients WHERE claim_token = $1 ORDER BY id`, [token])) {
          if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [r.org_id, r.phone])) {
            await exec(`UPDATE wa_campaign_recipients SET status = 'skipped', skip_reason = 'opted_out', claim_token = NULL WHERE id = $1`, [r.id]); continue;
          }
          const resting = rest?.meta.has(r.phone) ? 'meta_limited' : rest?.cap.has(r.phone) ? 'frequency_cap' : null;
          if (resting) { await exec(`UPDATE wa_campaign_recipients SET status = 'skipped', skip_reason = $2, claim_token = NULL WHERE id = $1`, [r.id, resting]); continue; }
          const frozen = j<any>(r.params, {}).values as string[] ?? [];
          // tracked links are filled in now (the token needs this row's id); everything else is what was frozen at the start
          const values = c.track_links && links.size ? params.map((p, i) => p.type === 'link' && links.get(p.value) ? `${appUrl()}/r/${links.get(p.value)}/${linkToken(Number(r.id), links.get(p.value)!)}` : frozen[i] ?? '') : frozen;
          const res = await sender(creds, r.phone, payloadFor(t!, values, extra));
          const attempts = r.attempts + 1;
          if (res.ok) {
            await exec(`UPDATE wa_campaign_recipients SET status = 'sent', attempts = $2, provider_message_id = $3, sent_at = NOW(3), error = NULL, claim_token = NULL WHERE id = $1`, [r.id, attempts, res.providerId]);
            await logOut(r.phone, templateLogMessage(t, values, { headerUrl: extra.header_url, label: `campaign "${c.name}" · template: ${t!.name}` }), { orgId: c.org_id, result: res });
            stats.sent++; bud.day--; bud.minute--;
          } else if (res.retriable && attempts < MAX_ATTEMPTS) {
            await exec(`UPDATE wa_campaign_recipients SET status = 'pending', attempts = $2, error = $3, next_attempt_at = DATE_ADD(NOW(3), INTERVAL $4 MINUTE), claim_token = NULL WHERE id = $1`, [r.id, attempts, `${res.code}: ${res.message}`.slice(0, 300), BACKOFF_MIN[attempts - 1]]);
            stats.retried++;
          } else {
            await exec(`UPDATE wa_campaign_recipients SET status = 'failed', attempts = $2, error = $3, claim_token = NULL WHERE id = $1`, [r.id, attempts, `${res.code}: ${res.message}`.slice(0, 300)]);
            stats.failed++;
          }
        }
      }
    }
  }
  // 4. close runs with nothing left to send
  for (const c of await query(`SELECT c.id FROM wa_campaigns c WHERE c.status = 'running'${scope.replace('id =', 'c.id =')} AND NOT EXISTS (SELECT 1 FROM wa_campaign_recipients r WHERE r.campaign_id = c.id AND r.status IN ('pending','sending'))`)) {
    const s = await queryOne(`SELECT COALESCE(SUM(status IN ('sent','delivered','read')),0) AS okn, COALESCE(SUM(status = 'failed'),0) AS bad FROM wa_campaign_recipients WHERE campaign_id = $1`, [c.id]);
    const r: any = await exec(`UPDATE wa_campaigns SET status = $2, finished_at = NOW(3) WHERE id = $1 AND status = 'running'`, [c.id, Number(s!.okn) === 0 && Number(s!.bad) > 0 ? 'failed' : 'completed']);
    stats.finished += r.affectedRows;
  }
  return stats;
}
/** Start sending straight away after a launch (the timer would otherwise pick it up within 15 seconds). Tests drive passes themselves. */
export function kick(id: string) { if (env.NODE_ENV !== 'test') void runCampaignsOnce({ only: id }).catch((e) => logger.warn({ err: e }, 'campaign send pass failed')); }
let timer: NodeJS.Timeout | null = null; let busy = false;
export function startCampaignSender(everyMs = 15_000) {
  if (timer) return; timer = setInterval(() => { if (busy) return; busy = true; runCampaignsOnce().then(() => beat('campaigns')).catch((e) => logger.warn({ err: e }, 'campaign sender pass failed')).finally(() => { busy = false; }); }, everyMs); timer.unref?.();
}
export function stopCampaignSender() { if (timer) clearInterval(timer); timer = null; }

/** WhatsApp's status reports for campaign messages (called from the Meta webhook). Never moves a status backwards. */
export async function applyCampaignStatus(providerId: string, status: string, at: Date, error: string | null) {
  if (status === 'failed') return Number(((await exec(`UPDATE wa_campaign_recipients SET status = 'failed', error = $2 WHERE provider_message_id = $1 AND status NOT IN ('delivered','read')`, [providerId, error ?? 'Not delivered'])) as any).affectedRows ?? 0);
  if (!['sent', 'delivered', 'read'].includes(status)) return 0;
  const r: any = await exec(`UPDATE wa_campaign_recipients SET status = $2, error = NULL, delivered_at = IF($2 IN ('delivered','read'), COALESCE(delivered_at, $3), delivered_at), read_at = IF($2 = 'read', COALESCE(read_at, $3), read_at)
      WHERE provider_message_id = $1 AND (status = 'failed' OR FIELD(status, 'sending','sent','delivered','read') < FIELD($2, 'sending','sent','delivered','read'))`, [providerId, status, at]);
  return Number(r?.affectedRows ?? 0);
}

// ------------------------------------------------------------------ tracked links (public)
const BOT_UA = /(whatsapp|facebookexternalhit|facebot|bot\b|crawler|spider|preview|slackbot|telegrambot|twitterbot|linkedinbot)/i;
export async function linkRedirect(req: Request, res: Response) {
  const code = String(req.params.code ?? '').slice(0, 12); const tok = String(req.params.token ?? '');
  const l = /^[A-Za-z0-9_-]{4,12}$/.test(code) ? await queryOne(`SELECT code, url, campaign_id FROM wa_links WHERE code = $1`, [code]) : null;
  if (!l) { res.status(404).type('text').send('This link is not valid.'); return; }
  const [rid36, s] = tok.split('.');
  // link-preview fetchers (WhatsApp shows a preview card) are redirected but not counted
  if (rid36 && s && s === sig(rid36, code) && !BOT_UA.test(String(req.headers['user-agent'] ?? ''))) {
    const rid = parseInt(rid36, 36);
    const r: any = await exec(`UPDATE wa_campaign_recipients SET clicks = clicks + 1, clicked_at = COALESCE(clicked_at, NOW(3)) WHERE id = $1 AND campaign_id = $2`, [rid, l.campaign_id]).catch(() => null);
    if (r?.affectedRows) {
      await exec(`UPDATE wa_links SET clicks = clicks + 1 WHERE code = $1`, [code]).catch(() => undefined);
      const who = await queryOne(`SELECT c.org_id, r.phone FROM wa_campaign_recipients r JOIN wa_campaigns c ON c.id = r.campaign_id WHERE r.id = $1`, [rid]).catch(() => null);
      if (who) { const { emit } = await import('./workflows.js'); await emit(who.org_id, 'campaign.link_clicked', who.phone, { campaign_id: l.campaign_id, url: l.url }); }   // Phase 41
    }
  }
  res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').redirect(302, l.url);
}

// ------------------------------------------------------------------ lists, reports, export
const counts = async (ids: string[]) => {
  if (!ids.length) return new Map<string, any>();
  const rows = await query(`SELECT campaign_id, status, COUNT(*) AS n, SUM(clicked_at IS NOT NULL) AS clicked FROM wa_campaign_recipients WHERE campaign_id IN (${ids.map((_, i) => `$${i + 1}`).join(',')}) GROUP BY campaign_id, status`, ids);
  const m = new Map<string, any>();
  for (const r of rows) { const o = m.get(r.campaign_id) ?? { pending: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0, skipped: 0, cancelled: 0, clicked: 0 }; o[r.status] = Number(r.n); o.clicked += Number(r.clicked ?? 0); m.set(r.campaign_id, o); }
  for (const o of m.values()) { o.accepted = o.sent + o.delivered + o.read; o.delivered_total = o.delivered + o.read; }
  return m;
};
campaignsRouter.get('/campaigns', read, wrap(async (req, res) => {
  const q = parse(z.object({ status: z.string().max(12).optional(), parent: uuid.optional() }), req.query);
  const p: unknown[] = [orgIdOf(req)]; let w = 'c.org_id = $1';
  if (q.parent) { p.push(q.parent); w += ` AND c.parent_id = $${p.length}`; } else w += ' AND c.parent_id IS NULL';
  if (q.status) { p.push(q.status); w += ` AND c.status = $${p.length}`; }
  const rows = await query(`SELECT c.id, c.name, c.status, c.send_at, c.timezone, c.recurrence, c.next_run_at, c.total_recipients, c.skipped, c.est_cost, c.est_currency, c.waiting_reason, c.launched_at, c.finished_at, c.created_at,
      t.name AS template, w.label AS number_label, w.display_phone, u.full_name AS created_by_name, (SELECT COUNT(*) FROM wa_campaigns k WHERE k.parent_id = c.id) AS runs
      FROM wa_campaigns c LEFT JOIN whatsapp_templates t ON t.id = c.template_id LEFT JOIN wa_connections w ON w.id = c.connection_id LEFT JOIN users u ON u.id = c.created_by
      WHERE ${w} ORDER BY c.created_at DESC LIMIT 200`, p);
  const m = await counts(rows.map((r: any) => r.id));
  ok(res, rows.map((r: any) => ({ ...r, runs: Number(r.runs), est_cost: r.est_cost == null ? null : Number(r.est_cost), waiting_reason: String(r.waiting_reason ?? '').startsWith('was:') ? null : r.waiting_reason, counts: m.get(r.id) ?? null })));
}));
campaignsRouter.get('/campaigns/:id', read, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id));
  const [m, links, runs, tpl, conn, replied, errors, timeline] = await Promise.all([
    counts([c.id]),
    query(`SELECT code, url, clicks FROM wa_links WHERE campaign_id = $1`, [c.id]),
    query(`SELECT id, name, status, launched_at, finished_at, total_recipients FROM wa_campaigns WHERE parent_id = $1 ORDER BY launched_at DESC LIMIT 50`, [c.id]),
    c.template_id ? queryOne(`SELECT id, name, category, language, body_preview, meta_status FROM whatsapp_templates WHERE id = $1`, [c.template_id]) : null,
    c.connection_id ? queryOne(`SELECT id, label, display_phone, messaging_tier, quality_rating FROM wa_connections WHERE id = $1`, [c.connection_id]) : null,
    // replies: people who wrote back within 3 days of their message (an attribution estimate, not a WhatsApp status)
    queryOne(`SELECT COUNT(DISTINCT r.phone) AS n FROM wa_campaign_recipients r WHERE r.campaign_id = $1 AND r.sent_at IS NOT NULL AND EXISTS (SELECT 1 FROM wa_conversation v WHERE v.org_id = r.org_id AND v.phone = r.phone AND v.direction = 'in' AND v.created_at BETWEEN r.sent_at AND DATE_ADD(r.sent_at, INTERVAL 3 DAY))`, [c.id]),
    query(`SELECT LEFT(error, 120) AS error, COUNT(*) AS n FROM wa_campaign_recipients WHERE campaign_id = $1 AND status = 'failed' GROUP BY LEFT(error, 120) ORDER BY n DESC LIMIT 8`, [c.id]),
    query(`SELECT DATE_FORMAT(sent_at, '%Y-%m-%d %H:00') AS hour, COUNT(*) AS n FROM wa_campaign_recipients WHERE campaign_id = $1 AND sent_at IS NOT NULL GROUP BY DATE_FORMAT(sent_at, '%Y-%m-%d %H:00') ORDER BY hour LIMIT 200`, [c.id]),
  ]);
  const co = m.get(c.id) ?? null;
  const delivered = co ? co.delivered + co.read : 0;
  const actualEst = tpl && co ? await estimateCost(c.org_id, (await query(`SELECT phone FROM wa_campaign_recipients WHERE campaign_id = $1 AND status IN ('delivered','read')`, [c.id])).map((r: any) => r.phone), tpl.category) : null;
  const skips = await query(`SELECT skip_reason, COUNT(*) AS n FROM wa_campaign_recipients WHERE campaign_id = $1 AND status = 'skipped' GROUP BY skip_reason`, [c.id]);
  // Phase 51: how many people each follow-up audience has (before opt-out and opt-in checks, which the new campaign applies)
  const followUp: Record<string, number> = {};
  if (!['draft', 'scheduled'].includes(c.status)) for (const op of RETARGET_OPS) {
    const { where, params } = compile(c.org_id, { match: 'all', conditions: [{ field: 'campaign', op, value: c.parent_id ?? c.id }] });
    followUp[op] = Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_contacts c WHERE ${where}`, params))!.n);
  }
  ok(res, {
    ...c, params: j(c.params, []), extra: j(c.extra, null), audience: j(c.audience, null), est_cost: c.est_cost == null ? null : Number(c.est_cost), track_links: !!c.track_links,
    waiting_reason: String(c.waiting_reason ?? '').startsWith('was:') ? null : c.waiting_reason,
    template: tpl, number: conn, counts: co, runs, follow_up: { campaign_id: c.parent_id ?? c.id, counts: followUp, note: 'Received and read are WhatsApp\'s statuses; replied and clicked are estimates. A follow-up campaign still skips opted-out people.' },
    engagement: { clicked: co?.clicked ?? 0, replied: Number(replied?.n ?? 0), links: links.map((l: any) => ({ ...l, clicks: Number(l.clicks) })), note: 'Clicks and replies are engagement estimates: link previews are not counted, and a reply within 3 days is attributed to the campaign.' },
    delivery: { note: 'Sent, delivered, read and failed are WhatsApp\'s own status reports.', delivered, errors: errors.map((e: any) => ({ error: e.error, count: Number(e.n) })), skipped_while_sending: skips.map((s: any) => ({ reason: s.skip_reason, count: Number(s.n) })), timeline: timeline.map((t: any) => ({ hour: t.hour, sent: Number(t.n) })) },
    cost: { estimated_at_launch: c.est_cost == null ? null : Number(c.est_cost), currency: c.est_currency, delivered_estimate: actualEst?.amount ?? null, delivered_currency: actualEst?.currency ?? null, note: 'Estimates from your rate card. Meta bills you directly.' },
  });
}));
campaignsRouter.get('/campaigns/:id/recipients', read, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id));
  const q = parse(z.object({ status: z.enum(['pending', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped', 'cancelled', 'clicked']).optional(), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const p: unknown[] = [c.id]; let w = 'campaign_id = $1';
  if (q.status === 'clicked') w += ' AND clicked_at IS NOT NULL'; else if (q.status) { p.push(q.status); w += ` AND status = $${p.length}`; }
  const total = Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE ${w}`, p))!.n);
  const rows = await query(`SELECT id, phone, name, status, skip_reason, attempts, error, sent_at, delivered_at, read_at, clicked_at, clicks FROM wa_campaign_recipients WHERE ${w} ORDER BY id LIMIT 50 OFFSET ${(q.page - 1) * 50}`, p);
  ok(res, rows, { page: q.page, page_size: 50, total });
}));
campaignsRouter.get('/campaigns/:id/export.csv', manage, wrap(async (req, res) => {
  const c = await own(req, parse(uuid, req.params.id));
  const rows = await query(`SELECT phone, name, status, skip_reason, attempts, error, sent_at, delivered_at, read_at, clicked_at, clicks FROM wa_campaign_recipients WHERE campaign_id = $1 ORDER BY id`, [c.id]);
  const iso = (d: any) => (d ? new Date(d).toISOString() : '');
  const lines = [['phone', 'name', 'whatsapp_status', 'skip_reason', 'attempts', 'error', 'sent_at', 'delivered_at', 'read_at', 'clicked_at_estimate', 'clicks_estimate'].join(','),
    ...rows.map((r: any) => [r.phone, r.name, r.status, r.skip_reason, r.attempts, r.error, iso(r.sent_at), iso(r.delivered_at), iso(r.read_at), iso(r.clicked_at), r.clicks].map(csvCell).join(','))];
  await audit({ orgId: c.org_id, actor: req.user, action: 'engage.campaign_exported', entityType: 'wa_campaign', entityId: c.id, next: { rows: rows.length }, req });
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="campaign-${c.id.slice(0, 8)}.csv"`).send('﻿' + lines.join('\r\n'));
}));

// ------------------------------------------------------------------ one template to one person (Phase 41: bots and workflows)
/** Sends an approved template from its own number. Never to an opted-out number. The chat shows what was sent. */
export async function sendTemplateTo(orgId: string, phone: string, templateId: string, values: string[], extra: { header_url?: string | null; button_suffix?: string[] | null; userId?: string | null } = {}): Promise<Result> {
  const t = await queryOne(`SELECT * FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [templateId, orgId]) as Tpl | null;
  if (!t) return { ok: false, retriable: false, code: 'NO_TEMPLATE', message: 'The template no longer exists.' };
  if (t.status !== 'active' || (t.meta_status && t.meta_status !== 'APPROVED')) return { ok: false, retriable: false, code: 'NOT_APPROVED', message: `The template "${t.name}" is not approved by Meta.` };
  if (!t.connection_id) return { ok: false, retriable: false, code: 'NO_NUMBER', message: 'The template is not from a connected number.' };
  if (!/^\+\d{10,15}$/.test(phone)) return { ok: false, retriable: false, code: 'NOT_WHATSAPP', message: 'Templates can only be sent to WhatsApp numbers.' };
  if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone])) return { ok: false, retriable: false, code: 'OPTED_OUT', message: 'This number has opted out.' };
  const need = templateNeeds(t); if (values.length !== need.body) return { ok: false, retriable: false, code: 'BAD_VALUES', message: `The template needs ${need.body} value(s).` };
  const conn = await queryOne(`SELECT * FROM wa_connections WHERE id = $1 AND org_id = $2 AND status <> 'disconnected'`, [t.connection_id, orgId]) as ConnRow | null;
  const creds = conn ? credsOf(conn) : null; if (!creds) return { ok: false, retriable: false, code: 'NO_NUMBER', message: 'The template\'s number is not connected.' };
  const clean = values.map((v) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim() || '-').map((v) => v.slice(0, 1000));
  const r = await sender(creds, phone, payloadFor(t, clean, extra));
  const { logOut, templateLogMessage } = await import('../bots/runtime.js');
  await logOut(phone, templateLogMessage(t, clean, { headerUrl: extra.header_url }), { orgId, result: r, userId: extra.userId ?? null });
  return r;
}
