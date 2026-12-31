import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';
import { credsOf, type ConnRow } from './connections.js';
import { graph } from './providers.js';

/**
 * Phase 62: the WhatsApp Engage tools other platforms (AiSensy, Cheerio) put in their menus, in our own design and within Meta's rules:
 *  - opt-in / opt-out keywords and their replies (STOP / START always keep working), welcome and away auto-replies;
 *  - usage & spend: what Meta reports as billable for each message (real data), with an estimate from the rate card and a monthly budget alert;
 *  - the WhatsApp Business profile of each connected Meta number, read from and saved to Meta;
 *  - tags: counts, rename / merge, remove from everyone;
 *  - API campaigns: a named template other systems send through the API, with its own report;
 *  - e-mail campaigns to contacts, through the existing e-mail outbox (unsubscribe links and opt-outs apply).
 */
export const revampRouter = Router();
const read = requirePerm('engage:read'); const admin = requirePerm('engage:manage'); const manage = requirePerm('comms:campaign');
const uuid = z.string().uuid();

// ------------------------------------------------------------------ keywords and auto-replies
export const norm = (t: string) => t.toLowerCase().replace(/[^a-zऀ-ॿ0-9 ]+/g, ' ').trim().replace(/\s+/g, ' ');
const BUILT_IN_OUT = ['stop', 'stop all', 'unsubscribe', 'cancel', 'opt out', 'optout', 'do not message', 'dont message', 'remove me'];
const BUILT_IN_IN = ['start', 'subscribe', 'opt in', 'optin', 'unstop'];
export type AutoSettings = { optout_keywords: string[]; optin_keywords: string[]; optout_reply: string | null; optin_reply: string | null; welcome_on: boolean; welcome_text: string | null; away_on: boolean; away_text: string | null; auto_gap_hours: number; budget_monthly: number | null };
const words = (s: string | null | undefined) => String(s ?? '').split(',').map(norm).filter(Boolean);
export async function autoSettingsOf(orgId: string): Promise<AutoSettings> {
  const r = await queryOne(`SELECT optout_keywords, optin_keywords, optout_reply, optin_reply, welcome_on, welcome_text, away_on, away_text, auto_gap_hours, budget_monthly FROM wa_engage_settings WHERE org_id = $1`, [orgId]);
  return { optout_keywords: words(r?.optout_keywords), optin_keywords: words(r?.optin_keywords), optout_reply: r?.optout_reply ?? null, optin_reply: r?.optin_reply ?? null,
    welcome_on: !!r?.welcome_on, welcome_text: r?.welcome_text ?? null, away_on: !!r?.away_on, away_text: r?.away_text ?? null, auto_gap_hours: Number(r?.auto_gap_hours ?? 12), budget_monthly: r?.budget_monthly == null ? null : Number(r.budget_monthly) };
}
const keyword = z.string().trim().min(2, 'Keywords need at least 2 letters.').max(30).transform(norm).refine((w) => w.length >= 2, 'Use letters or numbers.');
const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => v || null);
const autoBody = z.object({
  optout_keywords: z.array(keyword).max(10).default([]), optin_keywords: z.array(keyword).max(10).default([]),
  optout_reply: text(600), optin_reply: text(600),
  welcome_on: z.boolean(), welcome_text: text(1000), away_on: z.boolean(), away_text: text(1000),
  auto_gap_hours: z.number().int().min(1).max(168), budget_monthly: z.number().min(1).max(100_000_000).nullable(),
}).superRefine((b, ctx) => {
  if (b.welcome_on && !b.welcome_text) ctx.addIssue({ code: 'custom', path: ['welcome_text'], message: 'Write the welcome message, or switch it off.' });
  if (b.away_on && !b.away_text) ctx.addIssue({ code: 'custom', path: ['away_text'], message: 'Write the away message, or switch it off.' });
  const both = b.optout_keywords.filter((w) => b.optin_keywords.includes(w) || BUILT_IN_IN.includes(w)); const both2 = b.optin_keywords.filter((w) => BUILT_IN_OUT.includes(w));
  if (both.length || both2.length) ctx.addIssue({ code: 'custom', path: ['optout_keywords'], message: `"${[...both, ...both2][0]}" cannot mean both opt in and opt out.` });
});
revampRouter.get('/auto-settings', read, wrap(async (req, res) => ok(res, { ...(await autoSettingsOf(orgIdOf(req))), built_in: { optout: BUILT_IN_OUT, optin: BUILT_IN_IN } })));
revampRouter.put('/auto-settings', admin, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(autoBody, req.body); const prev = await autoSettingsOf(orgId);
  const out = [...new Set(b.optout_keywords)].filter((w) => !BUILT_IN_OUT.includes(w)); const inn = [...new Set(b.optin_keywords)].filter((w) => !BUILT_IN_IN.includes(w));
  await exec(`INSERT INTO wa_engage_settings (org_id, optout_keywords, optin_keywords, optout_reply, optin_reply, welcome_on, welcome_text, away_on, away_text, auto_gap_hours, budget_monthly, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON DUPLICATE KEY UPDATE optout_keywords = VALUES(optout_keywords), optin_keywords = VALUES(optin_keywords), optout_reply = VALUES(optout_reply), optin_reply = VALUES(optin_reply), welcome_on = VALUES(welcome_on), welcome_text = VALUES(welcome_text),
        away_on = VALUES(away_on), away_text = VALUES(away_text), auto_gap_hours = VALUES(auto_gap_hours), budget_monthly = VALUES(budget_monthly), budget_alerted = IF(VALUES(budget_monthly) <=> budget_monthly, budget_alerted, NULL), updated_by = VALUES(updated_by)`,
    [orgId, out.join(',') || null, inn.join(',') || null, b.optout_reply, b.optin_reply, b.welcome_on ? 1 : 0, b.welcome_text, b.away_on ? 1 : 0, b.away_text, b.auto_gap_hours, b.budget_monthly, req.user!.id]);
  lastCheck.delete(orgId);
  await audit({ orgId, actor: req.user, action: 'engage.auto_settings_saved', entityType: 'wa_engage_settings', entityId: orgId, previous: prev, next: b, req });
  ok(res, await autoSettingsOf(orgId));
}));

/** An organization's own extra opt-out / opt-in words (the built-in STOP / START are matched before this). */
export async function customIntent(orgId: string, raw: string): Promise<'stop' | 'start' | null> {
  const t = norm(raw); if (!t || t.length > 30) return null;
  const s = await autoSettingsOf(orgId);
  return s.optout_keywords.includes(t) ? 'stop' : s.optin_keywords.includes(t) ? 'start' : null;
}

const recently = async (orgId: string, phone: string, kind: string, hours: number) => !!(await queryOne(`SELECT 1 AS x FROM wa_auto_reply_log WHERE org_id = $1 AND phone = $2 AND kind = $3 AND sent_at > DATE_SUB(NOW(3), INTERVAL $4 HOUR) LIMIT 1`, [orgId, phone, kind, hours]));
async function sendAuto(orgId: string, phone: string, kind: string, body: string) {
  const { sessionReplies } = await import('../comms/aisensy.js'); if (!sessionReplies()) return false;
  const { send } = await import('../bots/runtime.js');
  const r = await send(phone, { type: 'text', text: body }, { orgId });
  if (!r.ok) { logger.warn({ code: r.code, kind }, 'auto-reply not sent'); return false; }
  await exec(`INSERT INTO wa_auto_reply_log (org_id, phone, kind) VALUES ($1,$2,$3)`, [orgId, phone, kind]);
  return true;
}
const fill = (t: string, name: string | null) => t.replace(/\{name\}/gi, name?.trim() || 'there');

/** The confirmation after an opt-out / opt-in keyword, when the organization wrote one. Sent once a day at most. */
export async function keywordReply(orgId: string, phone: string, intent: 'stop' | 'start') {
  if (!/^\+\d{10,15}$/.test(phone)) return false;
  const s = await autoSettingsOf(orgId); const body = intent === 'stop' ? s.optout_reply : s.optin_reply; if (!body) return false;
  const kind = intent === 'stop' ? 'optout' : 'optin'; if (await recently(orgId, phone, kind, 24)) return false;
  return sendAuto(orgId, phone, kind, body);
}

/**
 * Welcome (a new contact's first message) or away (outside office hours), only when no bot, AI agent or person answered: the
 * caller runs this last. Free-form text is allowed because the person has just written to us (the 24-hour window is open).
 */
export async function autoReply(org: { id: string }, phone: string, first: boolean) {
  if (!/^\+\d{10,15}$/.test(phone)) return false;
  const s = await autoSettingsOf(org.id); if (!s.welcome_on && !s.away_on) return false;
  if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [org.id, phone])) return false;
  const c = await queryOne(`SELECT name, paused_until FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [org.id, phone]);
  if (c?.paused_until && new Date(c.paused_until) > new Date()) return false;   // a person is handling the chat
  if (first && s.welcome_on && s.welcome_text) {
    if (await recently(org.id, phone, 'welcome', 24 * 365)) return false;
    return sendAuto(org.id, phone, 'welcome', fill(s.welcome_text, c?.name ?? null));
  }
  if (s.away_on && s.away_text) {
    const o = await queryOne(`SELECT timezone, office_days, office_open, office_close FROM organizations WHERE id = $1`, [org.id]);
    const { isOfficeHours } = await import('../bots/runtime.js'); if (isOfficeHours(o ?? {})) return false;
    if (await recently(org.id, phone, 'away', s.auto_gap_hours)) return false;
    return sendAuto(org.id, phone, 'away', fill(s.away_text, c?.name ?? null));
  }
  return false;
}

// ------------------------------------------------------------------ usage and spend
/** Meta's status webhooks carry "pricing" for each message: whether it is billable and its category. Kept as reported. */
export async function recordBilling(orgId: string | null, providerId: string, st: any) {
  const p = st?.pricing; if (!providerId || !p || typeof p !== 'object' || !p.category) return 0;
  const org = orgId ?? (await queryOne(`SELECT org_id FROM wa_conversation WHERE provider_message_id = $1 LIMIT 1`, [providerId]))?.org_id; if (!org) return 0;
  const ts = Number(st?.timestamp); const at = ts > 0 ? new Date(ts * 1000) : new Date();
  const phone = st?.recipient_id ? `+${String(st.recipient_id).replace(/\D/g, '')}`.slice(0, 40) : null;
  const billable = p.billable === true || p.billable === 'true' ? 1 : 0;
  await exec(`INSERT INTO wa_billing_events (provider_message_id, org_id, phone, category, billable, pricing_type, model, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON DUPLICATE KEY UPDATE category = VALUES(category), billable = VALUES(billable), pricing_type = VALUES(pricing_type), model = VALUES(model)`,
    [providerId.slice(0, 190), org, phone, String(p.category).toLowerCase().slice(0, 30), billable, p.type ? String(p.type).slice(0, 40) : null, p.pricing_model ? String(p.pricing_model).slice(0, 10) : null, at]);
  if (billable) checkBudget(org).catch((e) => logger.warn({ err: e }, 'budget check failed'));
  return 1;
}

const monthRe = /^\d{4}-(0[1-9]|1[0-2])$/;
const thisMonth = () => new Date().toISOString().slice(0, 7);
const nextMonth = (m: string) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y! + 1}-01` : `${y}-${String(mo! + 1).padStart(2, '0')}`; };
const RATED = ['marketing', 'utility', 'authentication'];
export async function usageOf(orgId: string, month: string) {
  const from = `${month}-01`; const to = `${nextMonth(month)}-01`;
  const rows = await query(`SELECT category, billable, COUNT(*) AS n FROM wa_billing_events WHERE org_id = $1 AND at >= $2 AND at < $3 GROUP BY category, billable`, [orgId, from, to]);
  const cats = new Map<string, { category: string; billable: number; free: number }>();
  for (const r of rows) { const c = cats.get(r.category) ?? { category: r.category, billable: 0, free: 0 }; if (Number(r.billable)) c.billable += Number(r.n); else c.free += Number(r.n); cats.set(r.category, c); }
  const { estimateCost } = await import('./campaigns.js');
  const out: any[] = []; let total = 0; let currency: string | null = null; let complete = true;
  for (const c of cats.values()) {
    let est: any = null;
    if (c.billable && RATED.includes(c.category)) {
      const phones = (await query(`SELECT COALESCE(phone, '') AS phone FROM wa_billing_events WHERE org_id = $1 AND at >= $2 AND at < $3 AND category = $4 AND billable = 1 LIMIT 200000`, [orgId, from, to, c.category])).map((r) => String(r.phone));
      est = await estimateCost(orgId, phones, c.category.toUpperCase());
      if (est.amount == null || (currency && est.currency !== currency)) complete = false; else { total += est.amount; currency = est.currency; }
    } else if (c.billable) complete = false;
    out.push({ ...c, estimate: est ? { amount: est.amount, currency: est.currency, note: est.note } : null });
  }
  const daily = await query(`SELECT DATE(at) AS day, SUM(billable) AS billable, SUM(1 - billable) AS free FROM wa_billing_events WHERE org_id = $1 AND at >= $2 AND at < $3 GROUP BY DATE(at) ORDER BY day`, [orgId, from, to]);
  const s = await autoSettingsOf(orgId);
  return { month, categories: out.sort((a, b) => b.billable + b.free - a.billable - a.free), daily: daily.map((d: any) => ({ day: d.day, billable: Number(d.billable), free: Number(d.free) })),
    estimate: { amount: Math.round(total * 100) / 100, currency, complete }, budget: s.budget_monthly,
    basis: 'Counts are what Meta reported for each message (billable or free, and its category). Amounts are an estimate from your rate card; Meta\'s invoice is final.' };
}
const lastCheck = new Map<string, number>();
async function checkBudget(orgId: string) {
  if (Date.now() - (lastCheck.get(orgId) ?? 0) < 10 * 60_000) return;
  const r = await queryOne(`SELECT budget_monthly, budget_alerted FROM wa_engage_settings WHERE org_id = $1`, [orgId]); const m = thisMonth();
  if (!r?.budget_monthly || r.budget_alerted === m) return;
  lastCheck.set(orgId, Date.now());   // the estimate is worked out at most every 10 minutes per organization
  const u = await usageOf(orgId, m); if (u.estimate.amount < Number(r.budget_monthly)) return;
  const users = (await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'engage:manage'
      WHERE u.org_id = $1 AND u.deleted_at IS NULL AND u.status = 'active' LIMIT 10`, [orgId])).map((x) => String(x.id));
  await tx(async (db) => {
    const claimed: any = await exec(`UPDATE wa_engage_settings SET budget_alerted = $2 WHERE org_id = $1 AND (budget_alerted IS NULL OR budget_alerted <> $2)`, [orgId, m], db);
    if (Number(claimed?.affectedRows ?? 0) && users.length) await notifyUsers(db, { orgId, userIds: users, kind: 'engage.budget', title: 'WhatsApp spend has reached this month\'s budget', body: `Estimated ${u.estimate.currency ?? ''} ${u.estimate.amount} against a budget of ${r.budget_monthly}. This is an estimate from your rate card; Meta's invoice is final.`, link: '/engage/usage' });
  });
}
revampRouter.get('/usage', read, wrap(async (req, res) => {
  const q = parse(z.object({ month: z.string().regex(monthRe, 'Use a month like 2026-12.').default(thisMonth()) }), req.query);
  ok(res, await usageOf(orgIdOf(req), q.month));
}));

// ------------------------------------------------------------------ business profile
const VERTICALS = ['UNDEFINED', 'OTHER', 'AUTO', 'BEAUTY', 'APPAREL', 'EDU', 'ENTERTAIN', 'EVENT_PLAN', 'FINANCE', 'GROCERY', 'GOVT', 'HOTEL', 'HEALTH', 'NONPROFIT', 'PROF_SERVICES', 'RETAIL', 'TRAVEL', 'RESTAURANT', 'NOT_A_BIZ'] as const;
const FIELDS = 'about,address,description,email,profile_picture_url,websites,vertical';
async function metaConn(orgId: string, id: string) {
  const c = await queryOne(`SELECT * FROM wa_connections WHERE id = $1 AND org_id = $2 AND status <> 'disconnected'`, [id, orgId]) as ConnRow | null;
  if (!c) throw notFound('Number');
  if (c.provider !== 'meta') throw badRequest('The business profile can be edited here only for numbers connected through Meta\'s Cloud API. For other providers, edit it in their dashboard.');
  const creds = credsOf(c); if (!creds?.phoneNumberId) throw badRequest('This number has no phone number id or token. Reconnect it first.');
  return creds;
}
revampRouter.get('/numbers/:id/profile', read, wrap(async (req, res) => {
  const creds = await metaConn(orgIdOf(req), parse(uuid, req.params.id));
  const r = await graph(creds, 'GET', `${creds.phoneNumberId}/whatsapp_business_profile?fields=${FIELDS}`);
  if (!r.ok) throw badRequest(`Meta did not return the profile: ${r.error ?? 'unknown error'}`);
  const p = r.json?.data?.[0] ?? {};
  ok(res, { about: p.about ?? '', address: p.address ?? '', description: p.description ?? '', email: p.email ?? '', websites: Array.isArray(p.websites) ? p.websites : [], vertical: p.vertical ?? 'UNDEFINED', profile_picture_url: p.profile_picture_url ?? null, verticals: VERTICALS });
}));
const site = z.string().trim().url('Use a full web address, e.g. https://example.com').max(256).refine((u) => /^https?:\/\//i.test(u), 'Use http:// or https://');
revampRouter.put('/numbers/:id/profile', admin, limit('business profile', 20), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const creds = await metaConn(orgId, id);
  const b = parse(z.object({ about: z.string().trim().min(1, 'Write the About line.').max(139), address: z.string().trim().max(256).default(''), description: z.string().trim().max(512).default(''),
    email: z.union([z.literal(''), z.string().trim().email().max(128)]).default(''), websites: z.array(site).max(2, 'Up to 2 websites.').default([]), vertical: z.enum(VERTICALS) }), req.body);
  const r = await graph(creds, 'POST', `${creds.phoneNumberId}/whatsapp_business_profile`, { messaging_product: 'whatsapp', ...b });
  if (!r.ok) throw badRequest(`Meta did not save the profile: ${r.error ?? 'unknown error'}`);
  await audit({ orgId, actor: req.user, action: 'engage.business_profile_saved', entityType: 'wa_connection', entityId: id, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ tags
const tagName = z.string().trim().min(1).max(30);
const tagsOf = (labels: unknown): string[] => { try { const a = typeof labels === 'string' ? JSON.parse(labels) : labels; return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };
revampRouter.get('/tags', read, wrap(async (req, res) => {
  const rows = await query(`SELECT jt.tag, COUNT(*) AS n FROM wa_contacts c, JSON_TABLE(COALESCE(c.labels, '[]'), '$[*]' COLUMNS (tag VARCHAR(60) PATH '$')) jt WHERE c.org_id = $1 AND jt.tag IS NOT NULL GROUP BY jt.tag ORDER BY n DESC, jt.tag`, [orgIdOf(req)]);
  ok(res, rows.map((r: any) => ({ name: r.tag, contacts: Number(r.n) })));
}));
/** Rename a tag on every contact (or merge it into an existing tag of the new name). */
async function retag(orgId: string, from: string, to: string | null) {
  const rows = await query(`SELECT phone, labels FROM wa_contacts WHERE org_id = $1 AND JSON_CONTAINS(COALESCE(labels, '[]'), JSON_QUOTE($2)) LIMIT 50000`, [orgId, from]);
  let changed = 0; let skipped = 0;
  for (const r of rows) {
    const next = [...new Set(tagsOf(r.labels).flatMap((t) => (t === from ? (to ? [to] : []) : [t])))]; const json = next.length ? JSON.stringify(next) : null;
    if (json && json.length > 500) { skipped++; continue; }
    await exec(`UPDATE wa_contacts SET labels = $3 WHERE org_id = $1 AND phone = $2`, [orgId, r.phone, json]); changed++;
  }
  return { changed, skipped };
}
revampRouter.post('/tags/rename', manage, limit('tags', 30), wrap(async (req, res) => {
  const b = parse(z.object({ from: tagName, to: tagName }), req.body); if (b.from === b.to) throw badRequest('The new name is the same.');
  const orgId = orgIdOf(req); const r = await retag(orgId, b.from, b.to);
  await audit({ orgId, actor: req.user, action: 'engage.tag_renamed', entityType: 'wa_contacts', entityId: orgId, previous: { tag: b.from }, next: { tag: b.to, ...r }, req });
  ok(res, r);
}));
revampRouter.post('/tags/remove', manage, limit('tags', 30), wrap(async (req, res) => {
  const b = parse(z.object({ name: tagName }), req.body); const orgId = orgIdOf(req); const r = await retag(orgId, b.name, null);
  await audit({ orgId, actor: req.user, action: 'engage.tag_removed', entityType: 'wa_contacts', entityId: orgId, previous: { tag: b.name }, next: r, req });
  ok(res, r);
}));

// ------------------------------------------------------------------ API campaigns
const campName = z.string().trim().min(2).max(60).regex(/^[A-Za-z0-9 _-]+$/, 'Use letters, numbers, spaces, - and _.');
revampRouter.get('/api-campaigns', read, wrap(async (req, res) => {
  const rows = await query(`SELECT a.*, t.name AS template_name, t.meta_status, u.full_name AS created_by_name,
      (SELECT COUNT(*) FROM wa_api_campaign_sends s WHERE s.campaign_id = a.id AND s.ok = 1) AS sent,
      (SELECT COUNT(*) FROM wa_api_campaign_sends s WHERE s.campaign_id = a.id AND s.ok = 0) AS failed,
      (SELECT COUNT(*) FROM wa_api_campaign_sends s JOIN wa_conversation w ON w.provider_message_id = s.provider_message_id AND w.direction = 'out' WHERE s.campaign_id = a.id AND w.delivered_at IS NOT NULL) AS delivered,
      (SELECT COUNT(*) FROM wa_api_campaign_sends s JOIN wa_conversation w ON w.provider_message_id = s.provider_message_id AND w.direction = 'out' WHERE s.campaign_id = a.id AND w.read_at IS NOT NULL) AS read_count,
      (SELECT MAX(s.created_at) FROM wa_api_campaign_sends s WHERE s.campaign_id = a.id) AS last_sent_at
      FROM wa_api_campaigns a LEFT JOIN whatsapp_templates t ON t.id = a.template_id LEFT JOIN users u ON u.id = a.created_by WHERE a.org_id = $1 ORDER BY a.created_at DESC`, [orgIdOf(req)]);
  ok(res, rows.map((r: any) => ({ id: r.id, name: r.name, status: r.status, template_id: r.template_id, template_name: r.template_name, template_approved: r.meta_status === 'APPROVED', created_by_name: r.created_by_name, created_at: r.created_at, last_sent_at: r.last_sent_at,
    sent: Number(r.sent), failed: Number(r.failed), delivered: Number(r.delivered), read: Number(r.read_count) })));
}));
revampRouter.post('/api-campaigns', manage, wrap(async (req, res) => {
  const b = parse(z.object({ name: campName, template_id: uuid }), req.body); const orgId = orgIdOf(req);
  if (!(await queryOne(`SELECT 1 AS x FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [b.template_id, orgId]))) throw notFound('Template');
  if (Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_api_campaigns WHERE org_id = $1`, [orgId]))!.n) >= 100) throw badRequest('Up to 100 API campaigns.');
  const id = newId();
  try { await exec(`INSERT INTO wa_api_campaigns (id, org_id, name, template_id, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, b.name, b.template_id, req.user!.id]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict('An API campaign with this name already exists.', 'DUPLICATE'); throw e; }
  await audit({ orgId, actor: req.user, action: 'engage.api_campaign_created', entityType: 'wa_api_campaign', entityId: id, next: b, req });
  ok(res, { id, ...b, status: 'live' }, undefined, 201);
}));
revampRouter.patch('/api-campaigns/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['live', 'paused']) }), req.body); const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const r: any = await exec(`UPDATE wa_api_campaigns SET status = $3 WHERE id = $1 AND org_id = $2`, [id, orgId, b.status]); if (!r.affectedRows) throw notFound('API campaign');
  await audit({ orgId, actor: req.user, action: 'engage.api_campaign_status', entityType: 'wa_api_campaign', entityId: id, next: b, req });
  ok(res, { id, ...b });
}));
revampRouter.get('/api-campaigns/:id/sends', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  if (!(await queryOne(`SELECT 1 AS x FROM wa_api_campaigns WHERE id = $1 AND org_id = $2`, [id, orgId]))) throw notFound('API campaign');
  const rows = await query(`SELECT s.phone, s.ok, s.error, s.created_at, w.status AS wa_status, w.delivered_at, w.read_at FROM wa_api_campaign_sends s
      LEFT JOIN wa_conversation w ON w.provider_message_id = s.provider_message_id AND w.direction = 'out' WHERE s.campaign_id = $1 ORDER BY s.id DESC LIMIT 200`, [id]);
  ok(res, rows.map((r: any) => ({ phone: String(r.phone).replace(/\d(?=\d{4})/g, '•'), ok: !!r.ok, error: r.error, created_at: r.created_at, status: r.ok ? r.wa_status ?? 'sent' : 'failed', delivered_at: r.delivered_at, read_at: r.read_at })));
}));
/** Called by the public API (POST /api/v1/campaigns/:name/send). */
export async function sendApiCampaign(orgId: string, name: string, phone: string, values: string[]) {
  const c = await queryOne(`SELECT id, template_id, status FROM wa_api_campaigns WHERE org_id = $1 AND name = $2`, [orgId, name]);
  if (!c) return { found: false as const };
  if (c.status !== 'live') return { found: true as const, paused: true as const };
  const { sendTemplateTo } = await import('./campaigns.js');
  const r = await sendTemplateTo(orgId, phone, c.template_id, values);
  await exec(`INSERT INTO wa_api_campaign_sends (campaign_id, org_id, phone, provider_message_id, ok, error) VALUES ($1,$2,$3,$4,$5,$6)`,
    [c.id, orgId, phone, r.ok ? r.providerId ?? null : null, r.ok ? 1 : 0, r.ok ? null : `${r.code}: ${r.message}`.slice(0, 300)]);
  return { found: true as const, paused: false as const, result: r };
}

// ------------------------------------------------------------------ e-mail campaigns
const emailBody = z.object({
  name: z.string().trim().min(2).max(80), subject: z.string().trim().min(2).max(200), body: z.string().trim().min(5).max(10_000),
  button_label: z.string().trim().max(40).nullable().optional().transform((v) => v || null), button_url: z.string().trim().max(500).nullable().optional().transform((v) => v || null),
  label: z.string().trim().max(30).nullable().optional().transform((v) => v || null), opted_in_only: z.boolean().default(true),
}).refine((b) => !b.button_label === !b.button_url, { message: 'Give the button both a label and a link, or neither.', path: ['button_url'] })
  .refine((b) => !b.button_url || /^https:\/\//i.test(b.button_url), { message: 'The button link must start with https://', path: ['button_url'] });
const audienceSql = (c: { label: string | null; opted_in_only: boolean | number }) => {
  const p: unknown[] = []; let w = `c.org_id = $1 AND c.email IS NOT NULL AND c.email <> ''`;
  if (c.label) { p.push(c.label); w += ` AND JSON_CONTAINS(COALESCE(c.labels, '[]'), JSON_QUOTE($2))`; }
  if (Number(c.opted_in_only)) w += ` AND c.opted_in_at IS NOT NULL`;
  return { w, p };
};
async function ownEmail(orgId: string, id: string) { const c = await queryOne(`SELECT * FROM engage_email_campaigns WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!c) throw notFound('E-mail campaign'); return c; }
async function stats(id: string) {
  const rows = await query(`SELECT status, COUNT(*) AS n FROM email_outbox WHERE dedupe_key LIKE $1 GROUP BY status`, [`ecamp:${id}:%`]);
  const s: Record<string, number> = { pending: 0, sending: 0, sent: 0, failed: 0, skipped: 0 }; for (const r of rows) s[r.status] = Number(r.n); return s;
}
revampRouter.get('/email-campaigns', read, wrap(async (req, res) => {
  const { isConfigured } = await import('../email/provider.js');
  const rows = await query(`SELECT e.*, u.full_name AS created_by_name FROM engage_email_campaigns e LEFT JOIN users u ON u.id = e.created_by WHERE e.org_id = $1 ORDER BY e.created_at DESC LIMIT 200`, [orgIdOf(req)]);
  const out = []; for (const r of rows) out.push({ ...r, opted_in_only: !!r.opted_in_only, outbox: r.status === 'sent' ? await stats(r.id) : null });
  ok(res, out, { email_configured: isConfigured() });
}));
revampRouter.post('/email-campaigns/preview', read, wrap(async (req, res) => {
  const b = parse(z.object({ label: z.string().trim().max(30).nullable().optional(), opted_in_only: z.boolean().default(true) }), req.body);
  const { w, p } = audienceSql({ label: b.label || null, opted_in_only: b.opted_in_only });
  ok(res, { people: Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_contacts c WHERE ${w}`, [orgIdOf(req), ...p]))!.n) });
}));
revampRouter.post('/email-campaigns', manage, wrap(async (req, res) => {
  const b = parse(emailBody, req.body); const orgId = orgIdOf(req); const id = newId();
  await exec(`INSERT INTO engage_email_campaigns (id, org_id, name, subject, body, button_label, button_url, label, opted_in_only, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, orgId, b.name, b.subject, b.body, b.button_label, b.button_url, b.label, b.opted_in_only ? 1 : 0, req.user!.id]);
  ok(res, await ownEmail(orgId, id), undefined, 201);
}));
revampRouter.put('/email-campaigns/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const c = await ownEmail(orgId, id); if (c.status !== 'draft') throw conflict('A sent campaign cannot be changed. Duplicate it instead.', 'SENT');
  const b = parse(emailBody, req.body);
  await exec(`UPDATE engage_email_campaigns SET name = $3, subject = $4, body = $5, button_label = $6, button_url = $7, label = $8, opted_in_only = $9 WHERE id = $1 AND org_id = $2 AND status = 'draft'`,
    [id, orgId, b.name, b.subject, b.body, b.button_label, b.button_url, b.label, b.opted_in_only ? 1 : 0]);
  ok(res, await ownEmail(orgId, id));
}));
revampRouter.delete('/email-campaigns/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const c = await ownEmail(orgId, id); if (c.status !== 'draft') throw conflict('A sent campaign is kept for its report.', 'SENT');
  await exec(`DELETE FROM engage_email_campaigns WHERE id = $1 AND org_id = $2 AND status = 'draft'`, [id, orgId]); ok(res, { deleted: true });
}));
const paragraphs = (body: string, name: string | null) => body.replace(/\{name\}/gi, name?.trim() || 'there').split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean).slice(0, 40);
async function orgBrand(orgId: string) { const o = await queryOne(`SELECT name, brand_color FROM organizations WHERE id = $1`, [orgId]); return { name: String(o?.name ?? 'Robokalam'), color: o?.brand_color ?? undefined }; }
revampRouter.post('/email-campaigns/:id/test', manage, limit('email test', 20), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const c = await ownEmail(orgId, parse(uuid, req.params.id));
  const { isConfigured } = await import('../email/provider.js'); if (!isConfigured()) throw badRequest('E-mail sending is not set up on this server (SMTP).');
  const me = await queryOne(`SELECT email, full_name FROM users WHERE id = $1`, [req.user!.id]); if (!me?.email) throw badRequest('Your account has no e-mail address.');
  const { queueMessage } = await import('../email/outbox.js'); const brand = await orgBrand(orgId);
  const qid = await queueMessage({ orgId, orgName: brand.name, color: brand.color, to: me.email, toName: me.full_name, subject: `[Test] ${c.subject}`, paragraphs: paragraphs(c.body, me.full_name), button: c.button_label ? { label: c.button_label, url: c.button_url } : null, category: 'transactional' });
  ok(res, { queued: !!qid, to: me.email });
}));
revampRouter.post('/email-campaigns/:id/send', manage, limit('email campaign', 10), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const c = await ownEmail(orgId, id);
  if (c.status !== 'draft') throw conflict('This campaign was already sent.', 'SENT');
  const { isConfigured } = await import('../email/provider.js'); if (!isConfigured()) throw badRequest('E-mail sending is not set up on this server (SMTP). Nothing was sent.');
  const claimed: any = await exec(`UPDATE engage_email_campaigns SET status = 'sent', sent_at = NOW(3) WHERE id = $1 AND org_id = $2 AND status = 'draft'`, [id, orgId]);
  if (!Number(claimed?.affectedRows ?? 0)) throw conflict('This campaign was already sent.', 'SENT');
  const { w, p } = audienceSql(c);
  const people = await query(`SELECT c.email, c.name FROM wa_contacts c WHERE ${w} ORDER BY c.email LIMIT 5001`, [orgId, ...p]);
  if (people.length > 5000) { await exec(`UPDATE engage_email_campaigns SET status = 'draft', sent_at = NULL WHERE id = $1`, [id]); throw badRequest('More than 5,000 people match. Pick a tag to send to fewer people at a time.'); }
  const { queueMessage } = await import('../email/outbox.js'); const brand = await orgBrand(orgId);
  let queued = 0; let skipped = 0; const seen = new Set<string>();
  for (const x of people) {
    const to = String(x.email).trim().toLowerCase(); if (seen.has(to)) { skipped++; continue; } seen.add(to);
    const qid = await queueMessage({ orgId, orgName: brand.name, color: brand.color, to, toName: x.name, subject: c.subject, paragraphs: paragraphs(c.body, x.name), button: c.button_label ? { label: c.button_label, url: c.button_url } : null, category: 'notification', dedupeKey: `ecamp:${id}:${to}` });
    if (qid) queued++; else skipped++;   // an invalid address, or someone who unsubscribed from e-mails
  }
  await exec(`UPDATE engage_email_campaigns SET queued = $2, skipped = $3 WHERE id = $1`, [id, queued, skipped]);
  await audit({ orgId, actor: req.user, action: 'engage.email_campaign_sent', entityType: 'engage_email_campaign', entityId: id, next: { queued, skipped }, req });
  ok(res, { queued, skipped, note: 'Queued in the e-mail outbox; the sender works through it in the background. Opened / clicked are not tracked.' });
}));
