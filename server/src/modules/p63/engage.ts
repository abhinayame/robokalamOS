import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { ownsNumber } from '../../lib/phone.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';
import { credsOf, type ConnRow } from '../engage/connections.js';
import { graph } from '../engage/providers.js';
import { open, seal } from '../engage/secrets.js';
import { addDaysYmd, orgTz, partsIn, saveSettings, settingsOf, zoned } from './settings.js';

/**
 * Phase 63, Engage:
 *  1. SMS fallback (MSG91, DLT templates): a WhatsApp template message Meta could not deliver because the number is not on WhatsApp
 *     goes out once as the matching SMS. Never for rate / quality limits (those are Meta's rules to respect, not to route around),
 *     and marketing only when the school switched it on (promotional DLT templates and consent are the school's responsibility).
 *  2. Instagram / Facebook comment keywords: a comment with the keyword gets a private reply (Meta's official private-replies API) and an
 *     optional public reply. One reply per comment.
 *  3. WhatsApp catalogue: the Shop products are pushed to the Meta catalogue linked to the number (items_batch, upsert; inactive = removed).
 *  4. Best time to send: from when people actually read our messages (Meta's read receipts), per hour of the day in the school's time zone.
 *  5. A/B tests: two draft campaigns; a test share goes half to each; after the wait, the one with more replies / reads / clicks goes
 *     to everyone else in the audience (opt-outs and opt-in rules are checked again at that moment).
 *  6. Call-me requests: "call me" on WhatsApp offers the next free slots; the pick becomes a callback for the sales team.
 *  7. Quick replies with fields: {name}, {child}, {batch}, {fee_due}, {next_class} filled from the person's records.
 */
export const p63EngageRouter = Router();
const read = requirePerm('engage:read'); const admin = requirePerm('engage:manage'); const manage = requirePerm('comms:campaign');
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };

// =============================================================================== 1. SMS fallback
/** Meta error codes meaning "this number cannot get WhatsApp messages". Limits (131048, 131049, 130429, 131056) are deliberately absent. */
export const NOT_ON_WHATSAPP = ['131026'];
p63EngageRouter.get('/sms', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  const templates = await query(`SELECT s.id, s.wa_template_id, s.dlt_template_id, s.body_preview, s.active, t.name AS wa_template_name, t.category FROM sms_templates s LEFT JOIN whatsapp_templates t ON t.id = s.wa_template_id WHERE s.org_id = $1 ORDER BY t.name`, [orgId]);
  const stats = await queryOne(`SELECT COALESCE(SUM(status = 'sent'), 0) AS sent, COALESCE(SUM(status = 'failed'), 0) AS failed, COALESCE(SUM(status = 'queued'), 0) AS queued FROM sms_outbox WHERE org_id = $1 AND created_at > DATE_SUB(NOW(3), INTERVAL 30 DAY)`, [orgId]);
  const recent = await query(`SELECT phone, status, error, wa_error, created_at, sent_at FROM sms_outbox WHERE org_id = $1 ORDER BY created_at DESC LIMIT 30`, [orgId]);
  ok(res, { provider: s.sms_provider, key_saved: !!s.sms_authkey_enc, sender: s.sms_sender, fallback_on: s.sms_fallback_on, marketing_on: s.sms_marketing_on, templates,
    last_30_days: { sent: Number(stats?.sent ?? 0), failed: Number(stats?.failed ?? 0), queued: Number(stats?.queued ?? 0) }, recent });
}));
p63EngageRouter.put('/sms', admin, wrap(async (req, res) => {
  const b = parse(z.object({ authkey: z.string().trim().min(10).max(200).optional(), sender: z.string().trim().regex(/^[A-Z]{6}$/, 'A DLT sender id is 6 capital letters.').nullable(), fallback_on: z.boolean(), marketing_on: z.boolean() }), req.body);
  const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  if (b.fallback_on && !b.authkey && !s.sms_authkey_enc) throw badRequest('Enter the MSG91 auth key first.', [{ field: 'authkey', message: 'Required to switch SMS fallback on.' }]);
  await saveSettings(orgId, req.user!.id, { sms_provider: 'msg91', ...(b.authkey ? { sms_authkey_enc: seal(b.authkey) } : {}), sms_sender: b.sender, sms_fallback_on: b.fallback_on, sms_marketing_on: b.marketing_on });
  await audit({ orgId, actor: req.user, action: 'engage.sms_settings_saved', entityType: 'org_p63_settings', entityId: orgId, next: { sender: b.sender, fallback_on: b.fallback_on, marketing_on: b.marketing_on, key_changed: !!b.authkey }, req });
  ok(res, { saved: true });
}));
p63EngageRouter.post('/sms/templates', admin, wrap(async (req, res) => {
  const b = parse(z.object({ wa_template_id: uuid, dlt_template_id: z.string().trim().regex(/^[A-Za-z0-9_-]{6,60}$/, 'Paste the MSG91 template id.'), body_preview: z.string().trim().max(500).nullish() }), req.body);
  const orgId = orgIdOf(req);
  if (!(await queryOne(`SELECT 1 AS x FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [b.wa_template_id, orgId]))) throw notFound('WhatsApp template');
  const id = newId();
  await exec(`INSERT INTO sms_templates (id, org_id, wa_template_id, dlt_template_id, body_preview, created_by) VALUES ($1,$2,$3,$4,$5,$6)
      ON DUPLICATE KEY UPDATE dlt_template_id = VALUES(dlt_template_id), body_preview = VALUES(body_preview), active = TRUE`, [id, orgId, b.wa_template_id, b.dlt_template_id, b.body_preview ?? null, req.user!.id]);
  ok(res, { saved: true }, undefined, 201);
}));
p63EngageRouter.delete('/sms/templates/:id', admin, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM sms_templates WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r.affectedRows) throw notFound('SMS template'); ok(res, { deleted: true });
}));

type SmsSend = (authkey: string, a: { templateId: string; mobile: string; vars: string[] }) => Promise<{ ok: true; id: string | null } | { ok: false; retriable: boolean; message: string }>;
const msg91: SmsSend = async (authkey, a) => {
  try {
    const rec: Record<string, string> = { mobiles: a.mobile.replace(/^\+/, '') }; a.vars.forEach((v, i) => { rec[`var${i + 1}`] = v.slice(0, 30); });
    const r = await fetch(`${env.MSG91_API_BASE}/api/v5/flow/`, { method: 'POST', headers: { authkey, 'Content-Type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ template_id: a.templateId, short_url: '0', recipients: [rec] }), signal: AbortSignal.timeout(15_000) });
    const jb: any = await r.json().catch(() => null);
    if (r.ok && jb?.type === 'success') return { ok: true, id: jb?.message ? String(jb.message).slice(0, 120) : null };
    return { ok: false, retriable: r.status >= 500 || r.status === 429, message: String(jb?.message ?? `HTTP ${r.status}`).split(authkey).join('[redacted]').slice(0, 300) };
  } catch (e: any) { return { ok: false, retriable: true, message: String(e?.message ?? 'Network error').slice(0, 200) }; }
};
let smsSender: SmsSend = msg91;
export function setSmsSender(f: SmsSend | null) { smsSender = f ?? msg91; }

/** Campaign and API-campaign recipients that failed as "not on WhatsApp" in the last 2 days get their SMS, once. */
export async function runSmsFallbackOnce() {
  const out = { queued: 0, sent: 0, failed: 0 };
  const orgs = await query(`SELECT org_id FROM org_p63_settings WHERE sms_fallback_on = TRUE AND sms_authkey_enc IS NOT NULL`);
  for (const { org_id: orgId } of orgs) {
    const s = await settingsOf(orgId); const key = open(s.sms_authkey_enc); if (!key) continue;
    const codes = NOT_ON_WHATSAPP.map((c) => `r.error LIKE '${c}%' OR r.error LIKE '%(#${c})%'`).join(' OR ');
    const due = await query(`SELECT r.id, r.phone, r.params, r.error, c.template_id, t.category, st.id AS sms_id, st.dlt_template_id FROM wa_campaign_recipients r
        JOIN wa_campaigns c ON c.id = r.campaign_id JOIN whatsapp_templates t ON t.id = c.template_id JOIN sms_templates st ON st.org_id = r.org_id AND st.wa_template_id = c.template_id AND st.active = TRUE
        LEFT JOIN sms_outbox o ON o.org_id = r.org_id AND o.source_key = CONCAT('cr:', r.id)
        WHERE r.org_id = $1 AND r.status = 'failed' AND (${codes}) AND o.id IS NULL AND COALESCE(r.sent_at, c.started_at) > DATE_SUB(NOW(3), INTERVAL 2 DAY) LIMIT 200`, [orgId]);
    for (const d of due) {
      if (String(d.category ?? '').toUpperCase() === 'MARKETING' && !s.sms_marketing_on) continue;
      if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, d.phone])) continue;   // an opt-out covers SMS from us too
      const vars = (j<{ values?: string[] }>(d.params, {}).values ?? []).map(String); const id = newId();
      const ins: any = await exec(`INSERT IGNORE INTO sms_outbox (id, org_id, phone, source_key, sms_template_id, vars, wa_error) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, d.phone, `cr:${d.id}`, d.sms_id, JSON.stringify(vars), String(d.error ?? '').slice(0, 300)]);
      if (!ins.affectedRows) continue; out.queued++;
      const r = await smsSender(key, { templateId: d.dlt_template_id, mobile: d.phone, vars });
      if (r.ok) { out.sent++; await exec(`UPDATE sms_outbox SET status = 'sent', provider_id = $2, sent_at = NOW(3), attempts = attempts + 1 WHERE id = $1`, [id, r.id]); }
      else { out.failed++; await exec(`UPDATE sms_outbox SET status = $2, error = $3, attempts = attempts + 1 WHERE id = $1`, [id, r.retriable ? 'queued' : 'failed', r.message]); }
    }
    // retry the ones that failed for a passing reason (network, provider busy), three tries in all
    for (const q of await query(`SELECT o.id, o.phone, o.vars, st.dlt_template_id FROM sms_outbox o JOIN sms_templates st ON st.id = o.sms_template_id WHERE o.org_id = $1 AND o.status = 'queued' AND o.attempts BETWEEN 1 AND 2 LIMIT 50`, [orgId])) {
      const r = await smsSender(key, { templateId: q.dlt_template_id, mobile: q.phone, vars: j<string[]>(q.vars, []) });
      if (r.ok) { out.sent++; await exec(`UPDATE sms_outbox SET status = 'sent', provider_id = $2, sent_at = NOW(3), attempts = attempts + 1 WHERE id = $1`, [q.id, r.id]); }
      else await exec(`UPDATE sms_outbox SET status = IF(attempts >= 2 OR $2 = 0, 'failed', 'queued'), error = $3, attempts = attempts + 1 WHERE id = $1`, [q.id, r.retriable ? 1 : 0, r.message]);
    }
  }
  return out;
}
p63EngageRouter.post('/sms/run', admin, limit('sms fallback', 20), wrap(async (_req, res) => ok(res, await runSmsFallbackOnce())));

// =============================================================================== 2. comment keywords on Instagram / Facebook
const cnorm = (t: string) => t.toLowerCase().replace(/[^a-z0-9ऀ-ॿఀ-౿ ]+/g, ' ').replace(/\s+/g, ' ').trim();
p63EngageRouter.get('/comments', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  ok(res, { on: s.ig_comments_on, page_token_set: !!env.META_PAGE_TOKEN,
    rules: await query(`SELECT id, keyword, dm_text, public_reply, active, hits, created_at FROM social_comment_rules WHERE org_id = $1 ORDER BY keyword`, [orgId]),
    recent: await query(`SELECT comment_id, channel, author, text, dm_status, reply_status, error, at FROM social_comment_log WHERE org_id = $1 ORDER BY at DESC LIMIT 40`, [orgId]) });
}));
p63EngageRouter.put('/comments/settings', admin, wrap(async (req, res) => {
  const b = parse(z.object({ on: z.boolean() }), req.body); await saveSettings(orgIdOf(req), req.user!.id, { ig_comments_on: b.on }); ok(res, { saved: true });
}));
const ruleBody = z.object({ keyword: z.string().trim().min(2).max(40).transform(cnorm).refine((k) => k.length >= 2, 'Use letters or numbers.'), dm_text: z.string().trim().min(2).max(1000), public_reply: z.string().trim().max(300).nullish().transform((v) => v || null), active: z.boolean().default(true) });
p63EngageRouter.post('/comments/rules', admin, wrap(async (req, res) => {
  const b = parse(ruleBody, req.body); const orgId = orgIdOf(req); const id = newId();
  try { await exec(`INSERT INTO social_comment_rules (id, org_id, keyword, dm_text, public_reply, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, b.keyword, b.dm_text, b.public_reply, b.active ? 1 : 0, req.user!.id]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict(`There is already a rule for "${b.keyword}".`, 'DUPLICATE'); throw e; }
  ok(res, { id }, undefined, 201);
}));
p63EngageRouter.put('/comments/rules/:id', admin, wrap(async (req, res) => {
  const b = parse(ruleBody, req.body);
  const r: any = await exec(`UPDATE social_comment_rules SET keyword = $3, dm_text = $4, public_reply = $5, active = $6 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req), b.keyword, b.dm_text, b.public_reply, b.active ? 1 : 0]);
  if (!r.affectedRows) throw notFound('Rule'); ok(res, { saved: true });
}));
p63EngageRouter.delete('/comments/rules/:id', admin, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM social_comment_rules WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r.affectedRows) throw notFound('Rule'); ok(res, { deleted: true });
}));

export interface SocialComment { id: string; channel: 'instagram' | 'facebook'; text: string; author: string | null; authorId: string | null }
/** Comments in a Meta webhook body: Instagram "comments" changes, and Page "feed" changes for new comments. Our own replies are skipped. */
export function parseComments(body: any): SocialComment[] {
  const out: SocialComment[] = [];
  for (const e of Array.isArray(body?.entry) ? body.entry : []) for (const c of Array.isArray(e?.changes) ? e.changes : []) {
    const v = c?.value ?? {};
    if (body?.object === 'instagram' && c?.field === 'comments' && v.id && typeof v.text === 'string') {
      if (v.from?.id && String(v.from.id) === String(e?.id ?? '')) continue;
      out.push({ id: String(v.id), channel: 'instagram', text: v.text, author: v.from?.username ? String(v.from.username) : null, authorId: v.from?.id ? String(v.from.id) : null });
    }
    if (body?.object === 'page' && c?.field === 'feed' && v.item === 'comment' && v.verb === 'add' && v.comment_id && typeof v.message === 'string') {
      if (v.from?.id && String(v.from.id) === String(e?.id ?? '')) continue;
      out.push({ id: String(v.comment_id), channel: 'facebook', text: v.message, author: v.from?.name ? String(v.from.name) : null, authorId: v.from?.id ? String(v.from.id) : null });
    }
  }
  return out;
}
type CommentApi = (kind: 'private' | 'public', commentId: string, channel: 'instagram' | 'facebook', text: string) => Promise<{ ok: boolean; error: string | null }>;
const realCommentApi: CommentApi = async (kind, commentId, channel, text) => {
  if (!env.META_PAGE_TOKEN) return { ok: false, error: 'Comment replies need META_PAGE_TOKEN.' };
  const base = `${env.META_API_BASE}/${env.META_API_VERSION}`;
  const url = kind === 'private' ? `${base}/me/messages` : channel === 'instagram' ? `${base}/${encodeURIComponent(commentId)}/replies` : `${base}/${encodeURIComponent(commentId)}/comments`;
  const body = kind === 'private' ? { recipient: { comment_id: commentId }, message: { text: text.slice(0, 1000) } } : { message: text.slice(0, 300) };
  try {
    const r = await fetch(`${url}?access_token=${encodeURIComponent(env.META_PAGE_TOKEN)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    const jb: any = await r.json().catch(() => null);
    return r.ok && !jb?.error ? { ok: true, error: null } : { ok: false, error: String(jb?.error?.message ?? `HTTP ${r.status}`).split(env.META_PAGE_TOKEN).join('[redacted]').slice(0, 300) };
  } catch (e: any) { return { ok: false, error: String(e?.message ?? 'Network error').slice(0, 200) }; }
};
let commentApi: CommentApi = realCommentApi;
export function setCommentApi(f: CommentApi | null) { commentApi = f ?? realCommentApi; }

export async function handleComments(orgId: string, comments: SocialComment[]) {
  const out = { received: comments.length, replied: 0, no_match: 0, duplicate: 0 };
  const s = await settingsOf(orgId); if (!s.ig_comments_on || !comments.length) return out;
  const rules = await query(`SELECT id, keyword, dm_text, public_reply FROM social_comment_rules WHERE org_id = $1 AND active = TRUE ORDER BY CHAR_LENGTH(keyword) DESC`, [orgId]);
  for (const c of comments) {
    const text = ` ${cnorm(c.text)} `; const rule = rules.find((r) => text.includes(` ${r.keyword} `));
    const ins: any = await exec(`INSERT IGNORE INTO social_comment_log (comment_id, org_id, channel, rule_id, author, text, dm_status) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [c.id.slice(0, 80), orgId, c.channel, rule?.id ?? null, c.author?.slice(0, 120) ?? null, c.text.slice(0, 500), rule ? 'pending' : 'no_match']);
    if (!ins.affectedRows) { out.duplicate++; continue; }
    if (!rule) { out.no_match++; continue; }
    const dm = await commentApi('private', c.id, c.channel, rule.dm_text);
    const pub = rule.public_reply ? await commentApi('public', c.id, c.channel, rule.public_reply) : null;
    await exec(`UPDATE social_comment_log SET dm_status = $2, reply_status = $3, error = $4 WHERE comment_id = $1`, [c.id.slice(0, 80), dm.ok ? 'sent' : 'failed', pub ? (pub.ok ? 'sent' : 'failed') : null, dm.error ?? pub?.error ?? null]);
    if (dm.ok) { out.replied++; await exec(`UPDATE social_comment_rules SET hits = hits + 1 WHERE id = $1`, [rule.id]); }
  }
  return out;
}

// =============================================================================== 3. WhatsApp catalogue sync
async function catalogConn(orgId: string) {
  const r = await queryOne(`SELECT * FROM wa_connections WHERE org_id = $1 AND provider = 'meta' AND status <> 'disconnected' AND token_enc IS NOT NULL ORDER BY is_default DESC, created_at LIMIT 1`, [orgId]) as ConnRow | null;
  return r ? credsOf(r) : null;
}
p63EngageRouter.get('/catalog', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  const p = await queryOne(`SELECT COUNT(*) AS n, COALESCE(SUM(active = TRUE), 0) AS active, COALESCE(SUM(wa_synced_at IS NOT NULL), 0) AS synced, COALESCE(SUM(wa_sync_error IS NOT NULL), 0) AS errors FROM shop_products WHERE org_id = $1`, [orgId]);
  ok(res, { catalog_id: s.wa_catalog_id, synced_at: s.wa_catalog_synced_at, error: s.wa_catalog_error, connected: !!(await catalogConn(orgId)),
    products: { total: Number(p?.n ?? 0), active: Number(p?.active ?? 0), synced: Number(p?.synced ?? 0), errors: Number(p?.errors ?? 0) },
    problems: await query(`SELECT id, name, sku, wa_sync_error FROM shop_products WHERE org_id = $1 AND wa_sync_error IS NOT NULL ORDER BY name LIMIT 30`, [orgId]) });
}));
p63EngageRouter.put('/catalog', admin, wrap(async (req, res) => {
  const b = parse(z.object({ catalog_id: z.string().trim().regex(/^\d{6,25}$/, 'The catalogue id is a number from Meta Commerce Manager.').nullable() }), req.body);
  await saveSettings(orgIdOf(req), req.user!.id, { wa_catalog_id: b.catalog_id, wa_catalog_error: null }); ok(res, { saved: true });
}));
export async function syncCatalog(orgId: string) {
  const s = await settingsOf(orgId); if (!s.wa_catalog_id) throw badRequest('Enter the Meta catalogue id first (Commerce Manager → Catalogue → Settings).');
  const c = await catalogConn(orgId); if (!c) throw badRequest('Connect a Meta WhatsApp number first: the catalogue is updated with its token.');
  const currency = 'INR';   // Shop prices are in rupees
  const products = await query(`SELECT id, sku, name, description, price, stock, image_url, url, active FROM shop_products WHERE org_id = $1 ORDER BY created_at LIMIT 1000`, [orgId]);
  const problems = new Map<string, string>(); const requests: any[] = []; const sent: string[] = [];
  for (const p of products) {
    const rid = String(p.sku || p.id).slice(0, 100);
    if (!p.active) { requests.push({ method: 'DELETE', data: { id: rid } }); sent.push(p.id); continue; }
    if (!p.image_url || !/^https:\/\//.test(String(p.image_url))) { problems.set(p.id, 'Meta needs an https image for each product.'); continue; }
    if (!p.url || !/^https:\/\//.test(String(p.url))) { problems.set(p.id, 'Meta needs an https web page link for each product.'); continue; }
    requests.push({ method: 'UPDATE', data: { id: rid, title: String(p.name).slice(0, 150), description: String(p.description || p.name).slice(0, 5000), availability: p.stock === 0 ? 'out of stock' : 'in stock',
      condition: 'new', price: `${Number(p.price).toFixed(2)} ${currency}`, link: p.url, image_link: p.image_url, brand: 'Robokalam' } });
    sent.push(p.id);
  }
  let error: string | null = null; let handles: string[] = [];
  for (let i = 0; i < requests.length; i += 500) {
    const r = await graph(c, 'POST', `${s.wa_catalog_id}/items_batch`, { item_type: 'PRODUCT_ITEM', allow_upsert: true, requests: requests.slice(i, i + 500) });
    if (!r.ok) { error = r.error ?? 'Meta refused the update.'; break; }
    handles = handles.concat((r.json?.handles ?? []).map(String));
  }
  await tx(async (db) => {
    if (!error) for (const id of sent) await exec(`UPDATE shop_products SET wa_synced_at = NOW(3), wa_sync_error = NULL WHERE id = $1`, [id], db);
    for (const [id, msg] of problems) await exec(`UPDATE shop_products SET wa_sync_error = $2 WHERE id = $1`, [id, msg], db);
    await exec(`UPDATE org_p63_settings SET wa_catalog_synced_at = IF($2 IS NULL, NOW(3), wa_catalog_synced_at), wa_catalog_error = $2 WHERE org_id = $1`, [orgId, error], db);
  });
  if (error) throw badRequest(`Meta did not accept the catalogue update: ${error}`);
  return { sent: sent.length, skipped: problems.size, handles };
}
p63EngageRouter.post('/catalog/sync', admin, limit('catalog sync', 10), wrap(async (req, res) => {
  const r = await syncCatalog(orgIdOf(req));
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'engage.catalog_synced', entityType: 'shop_products', entityId: orgIdOf(req), next: { sent: r.sent, skipped: r.skipped }, req });
  ok(res, r);
}));

// =============================================================================== 4. best time to send
export async function readHours(orgId: string, days = 90) {
  const tz = await orgTz(orgId);
  const rows = await query(`SELECT read_at FROM wa_campaign_recipients WHERE org_id = $1 AND read_at > DATE_SUB(NOW(3), INTERVAL ${days} DAY)
      UNION ALL SELECT read_at FROM wa_conversation WHERE org_id = $1 AND direction = 'out' AND read_at > DATE_SUB(NOW(3), INTERVAL ${days} DAY) LIMIT 200000`, [orgId]);
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, reads: 0 })); const dows = Array.from({ length: 7 }, (_, d) => ({ dow: d, reads: 0 }));
  for (const r of rows) { const p = partsIn(new Date(r.read_at), tz); hours[p.hour]!.reads++; dows[p.dow]!.reads++; }
  const total = rows.length;
  // the best 2-hour window, during waking hours (8:00–21:00) so nobody is woken up
  let best: { hour: number; reads: number } | null = null;
  for (let h = 8; h <= 20; h++) { const n = hours[h]!.reads + hours[h + 1]!.reads; if (!best || n > best.reads) best = { hour: h, reads: n }; }
  return { timezone: tz, days, total_reads: total, enough_data: total >= 50, hours, weekdays: dows, best_hour: total >= 50 && best ? best.hour : null };
}
p63EngageRouter.get('/send-time', read, wrap(async (req, res) => {
  const days = parse(z.coerce.number().int().min(7).max(365).default(90), req.query.days ?? 90);
  const r = await readHours(orgIdOf(req), days);
  let next_best: string | null = null;
  if (r.best_hour != null) { const now = new Date(); const p = partsIn(now, r.timezone); let d = zoned(p.ymd, r.best_hour, 0, r.timezone); if (d <= now) d = zoned(addDaysYmd(p.ymd, 1), r.best_hour, 0, r.timezone); next_best = d.toISOString(); }
  ok(res, { ...r, next_best, note: 'Based on Meta read receipts for messages we sent. People who switched read receipts off are not counted.' });
}));

// =============================================================================== 5. A/B tests
const abBody = z.object({ name: z.string().trim().min(2).max(160), campaign_a: uuid, campaign_b: uuid, test_pct: z.number().int().min(10).max(50).default(20), metric: z.enum(['replies', 'reads', 'clicks']).default('replies'), wait_hours: z.number().int().min(1).max(72).default(4) });
p63EngageRouter.get('/ab-tests', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT t.*, a.name AS a_name, b.name AS b_name FROM wa_ab_tests t LEFT JOIN wa_campaigns a ON a.id = t.campaign_a LEFT JOIN wa_campaigns b ON b.id = t.campaign_b WHERE t.org_id = $1 ORDER BY t.created_at DESC LIMIT 100`, [orgId]);
  const out = [];
  for (const t of rows) out.push({ ...t, result: j(t.result, null), live: t.status === 'testing' ? await abScore(t) : null });
  ok(res, out);
}));
p63EngageRouter.post('/ab-tests', manage, wrap(async (req, res) => {
  const b = parse(abBody, req.body); const orgId = orgIdOf(req);
  if (b.campaign_a === b.campaign_b) throw badRequest('Pick two different campaigns.');
  const cs = await query(`SELECT id, status, template_id, audience FROM wa_campaigns WHERE org_id = $1 AND id IN ($2,$3)`, [orgId, b.campaign_a, b.campaign_b]);
  if (cs.length !== 2) throw notFound('Campaign');
  if (cs.some((c) => c.status !== 'draft')) throw conflict('Both campaigns must be drafts (not launched yet).', 'NOT_DRAFT');
  if (await queryOne(`SELECT 1 AS x FROM wa_ab_tests WHERE org_id = $1 AND status IN ('draft','testing') AND (campaign_a IN ($2,$3) OR campaign_b IN ($2,$3))`, [orgId, b.campaign_a, b.campaign_b])) throw conflict('One of these campaigns is already in an A/B test.', 'IN_TEST');
  const id = newId();
  await exec(`INSERT INTO wa_ab_tests (id, org_id, name, campaign_a, campaign_b, test_pct, metric, wait_hours, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, orgId, b.name, b.campaign_a, b.campaign_b, b.test_pct, b.metric, b.wait_hours, req.user!.id]);
  ok(res, { id }, undefined, 201);
}));
const shuffle = <T>(a: T[]) => { for (let i = a.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [a[i], a[k]] = [a[k]!, a[i]!]; } return a; };
async function insertRecipients(c: any, people: any[], db: any) {
  const { bodyParams } = await import('../engage/campaigns.js');
  const params = j<any[]>(c.params, []);
  for (let i = 0; i < people.length; i += 500) {
    const chunk = people.slice(i, i + 500); const p: unknown[] = [];
    const rows = chunk.map((x) => { p.push(c.org_id, c.id, x.phone, x.name ? String(x.name).slice(0, 120) : null, JSON.stringify({ values: bodyParams(params, x, null, null) })); const n = p.length; return `($${n - 4},$${n - 3},$${n - 2},$${n - 1},$${n},'pending')`; });
    if (rows.length) await exec(`INSERT IGNORE INTO wa_campaign_recipients (org_id, campaign_id, phone, name, params, status) VALUES ${rows.join(',')}`, p, db);
  }
}
p63EngageRouter.post('/ab-tests/:id/start', manage, limit('campaign', 20), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const t = await queryOne(`SELECT * FROM wa_ab_tests WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!t) throw notFound('A/B test'); if (t.status !== 'draft') throw conflict('This test has already started.', 'STARTED');
  const { review, resolveAudience, audienceSchema, kick } = await import('../engage/campaigns.js');
  const a = await queryOne(`SELECT * FROM wa_campaigns WHERE id = $1 AND org_id = $2`, [t.campaign_a, orgId]); const b = await queryOne(`SELECT * FROM wa_campaigns WHERE id = $1 AND org_id = $2`, [t.campaign_b, orgId]);
  if (!a || !b || a.status !== 'draft' || b.status !== 'draft') throw conflict('Both campaigns must still be drafts.', 'NOT_DRAFT');
  for (const [label, c] of [['A', a], ['B', b]] as const) { const r = await review({ ...c, audience: c.audience ?? a.audience, send_at: null, recurrence: 'none' }); if (r.problems.length) throw badRequest(`Campaign ${label}: ${r.problems[0]}`); }
  const aud = await resolveAudience(orgId, audienceSchema.parse(j(a.audience, {})));
  const people = shuffle([...aud.eligible]); const testN = Math.max(2, Math.round(people.length * t.test_pct / 100));
  if (people.length < 10) throw badRequest('An A/B test needs at least 10 people in the audience.');
  const half = Math.floor(testN / 2); const ga = people.slice(0, half); const gb = people.slice(half, half * 2);
  const { assertWithin } = await import('../billing/plans.js'); await assertWithin(orgId, 'campaign_messages', ga.length + gb.length);
  await tx(async (db) => {
    const claimed: any = await exec(`UPDATE wa_ab_tests SET status = 'testing', started_at = NOW(3), decide_at = DATE_ADD(NOW(3), INTERVAL wait_hours HOUR) WHERE id = $1 AND status = 'draft'`, [t.id], db);
    if (!claimed.affectedRows) throw conflict('This test has already started.', 'STARTED');
    for (const [c, g] of [[a, ga], [b, gb]] as const) {
      await exec(`UPDATE wa_campaigns SET status = 'running', audience = $2, launched_by = $3, launched_at = NOW(3), started_at = NOW(3), total_recipients = $4, est_recipients = $4, send_at = NULL, recurrence = 'none' WHERE id = $1 AND status = 'draft'`,
        [c.id, a.audience, req.user!.id, g.length], db);
      await insertRecipients({ ...c, org_id: orgId }, g, db);
    }
  });
  kick(a.id); kick(b.id);
  await audit({ orgId, actor: req.user, action: 'engage.ab_test_started', entityType: 'wa_ab_test', entityId: t.id, next: { a: ga.length, b: gb.length, rest: people.length - ga.length - gb.length }, req });
  ok(res, { a: ga.length, b: gb.length, rest: people.length - ga.length - gb.length, decide_at: new Date(Date.now() + t.wait_hours * 3600_000).toISOString() });
}));
async function abScore(t: any) {
  const score = async (cid: string) => {
    const r = await queryOne(`SELECT COUNT(*) AS sent, COALESCE(SUM(read_at IS NOT NULL), 0) AS n_reads, COALESCE(SUM(clicks > 0), 0) AS n_clicks,
        COALESCE(SUM(EXISTS (SELECT 1 FROM wa_conversation w WHERE w.org_id = r.org_id AND w.phone = r.phone AND w.direction = 'in' AND w.created_at > r.sent_at)), 0) AS replies
        FROM wa_campaign_recipients r WHERE r.campaign_id = $1 AND r.sent_at IS NOT NULL`, [cid]);
    const sent = Number(r?.sent ?? 0); const v = { sent, reads: Number(r?.n_reads ?? 0), clicks: Number(r?.n_clicks ?? 0), replies: Number(r?.replies ?? 0) };
    return { ...v, rate: sent ? Math.round((v[t.metric as 'reads'] / sent) * 1000) / 10 : 0 };
  };
  return { a: await score(t.campaign_a), b: await score(t.campaign_b) };
}
/** Tests whose wait is over: pick the winner and send it to the rest of the audience. */
export async function runAbTestsOnce(onlyId?: string) {
  const out = { decided: 0, sent: 0 };
  const due = await query(`SELECT * FROM wa_ab_tests WHERE status = 'testing' AND ${onlyId ? 'id = $1' : 'decide_at <= NOW(3)'} LIMIT 20`, onlyId ? [onlyId] : []);
  const { resolveAudience, audienceSchema, kick } = await import('../engage/campaigns.js');
  for (const t of due) {
    const s = await abScore(t); const winner = s.b.rate > s.a.rate ? 'B' : 'A';   // a tie keeps A
    const wid = winner === 'A' ? t.campaign_a : t.campaign_b; const w = await queryOne(`SELECT * FROM wa_campaigns WHERE id = $1`, [wid]);
    const claimed: any = await exec(`UPDATE wa_ab_tests SET status = 'done', winner = $2, result = $3, decided_at = NOW(3) WHERE id = $1 AND status = 'testing'`, [t.id, winner, JSON.stringify(s)]);
    if (!claimed.affectedRows || !w) continue;
    const aud = await resolveAudience(t.org_id, audienceSchema.parse(j(w.audience, {})));
    const had = new Set((await query(`SELECT phone FROM wa_campaign_recipients WHERE campaign_id IN ($1,$2)`, [t.campaign_a, t.campaign_b])).map((r) => r.phone));
    const rest = aud.eligible.filter((x) => !had.has(x.phone));
    await tx(async (db) => {
      await insertRecipients({ ...w, org_id: t.org_id }, rest, db);
      await exec(`UPDATE wa_campaigns SET total_recipients = total_recipients + $2, status = IF(status IN ('completed','running'), 'running', status), finished_at = NULL WHERE id = $1`, [wid, rest.length], db);
      await exec(`UPDATE wa_ab_tests SET rest_sent = $2 WHERE id = $1`, [t.id, rest.length], db);
    });
    kick(wid); out.decided++; out.sent += rest.length;
    if (t.created_by) await notifyUsers(undefined as any, { orgId: t.org_id, userIds: [t.created_by], kind: 'engage', title: `A/B test "${t.name}": ${winner} won`, body: `${winner === 'A' ? s.a.rate : s.b.rate}% ${t.metric} vs ${winner === 'A' ? s.b.rate : s.a.rate}%. Sending it to the other ${rest.length} people.`, link: '/engage?tab=ab' }).catch(() => undefined);
  }
  return out;
}
p63EngageRouter.post('/ab-tests/:id/decide', manage, wrap(async (req, res) => {
  const t = await queryOne(`SELECT id, status FROM wa_ab_tests WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!t) throw notFound('A/B test'); if (t.status !== 'testing') throw conflict('Only a running test can be decided.', 'NOT_TESTING');
  ok(res, await runAbTestsOnce(t.id));
}));
p63EngageRouter.post('/ab-tests/:id/cancel', manage, wrap(async (req, res) => {
  const r: any = await exec(`UPDATE wa_ab_tests SET status = 'cancelled' WHERE id = $1 AND org_id = $2 AND status IN ('draft','testing')`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r.affectedRows) throw conflict('This test cannot be cancelled now.', 'NOT_OPEN'); ok(res, { cancelled: true });
}));

// =============================================================================== 6. call-me requests
const CALL_WORDS = /^(please\s+)?(call\s*me|call\s*back|callback|call\s*me\s*back|need\s+a\s+call|talk\s+to\s+(someone|a\s+person|counsellor))\b/i;
export async function freeSlots(orgId: string, count = 3, now = new Date()) {
  const s = await settingsOf(orgId); const tz = await orgTz(orgId); const out: Date[] = [];
  const taken = new Set((await query(`SELECT slot_at FROM callback_requests WHERE org_id = $1 AND status = 'open' AND slot_at > NOW(3)`, [orgId])).map((r) => new Date(r.slot_at).getTime()));
  let ymd = partsIn(now, tz).ymd;
  for (let d = 0; d < 7 && out.length < count; d++, ymd = addDaysYmd(ymd, 1)) {
    for (let m = s.callback_from * 60; m + s.callback_slot_min <= s.callback_to * 60 && out.length < count; m += s.callback_slot_min) {
      const at = zoned(ymd, Math.floor(m / 60), m % 60, tz);
      if (at.getTime() > now.getTime() + 20 * 60_000 && !taken.has(at.getTime())) out.push(at);
    }
  }
  return out;
}
const slotLabel = (d: Date, tz: string) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(d);
/** In the WhatsApp chat: "call me" offers slots; a tapped slot books it. Returns true when it answered. */
export async function callbackHandle(orgId: string, phone: string, text: string, replyId: string | null, reply: (m: any) => Promise<unknown>) {
  const s = await settingsOf(orgId); if (!s.callback_on) return false;
  const tz = await orgTz(orgId);
  if (replyId?.startsWith('cb:')) {
    const at = new Date(Number(replyId.slice(3)));
    if (!Number.isFinite(at.getTime()) || at <= new Date()) { await reply({ type: 'text', text: 'That time has passed. Type "call me" to see the next free times.' }); return true; }
    const open = await queryOne(`SELECT id FROM callback_requests WHERE org_id = $1 AND phone = $2 AND status = 'open' AND slot_at > NOW(3)`, [orgId, phone]);
    if (open) { await reply({ type: 'text', text: 'You already have a call booked with us. We will call you then.' }); return true; }
    if (await queryOne(`SELECT 1 AS x FROM callback_requests WHERE org_id = $1 AND status = 'open' AND slot_at = $2`, [orgId, at])) { await reply({ type: 'text', text: 'Someone just took that time. Type "call me" to see the next free times.' }); return true; }
    const team = await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id
        WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND p.code IN ('engage:sales','crm:manage') ORDER BY u.id`, [orgId]);
    // the person with the fewest open callbacks takes it
    let assignee: string | null = null; let least = Infinity;
    for (const u of team) { const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM callback_requests WHERE org_id = $1 AND assigned_to = $2 AND status = 'open'`, [orgId, u.id]))?.n ?? 0); if (n < least) { least = n; assignee = u.id; } }
    const name = (await queryOne(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]))?.name ?? null;
    const id = newId();
    await exec(`INSERT INTO callback_requests (id, org_id, phone, name, slot_at, source, assigned_to) VALUES ($1,$2,$3,$4,$5,'whatsapp',$6)`, [id, orgId, phone, name, at, assignee]);
    if (assignee) await notifyUsers(undefined as any, { orgId, userIds: [assignee], kind: 'crm', title: `Call ${name ?? phone} at ${slotLabel(at, tz)}`, body: 'Asked for a call on WhatsApp.', link: '/engage?tab=callbacks' }).catch(() => undefined);
    await reply({ type: 'text', text: `Done. We will call you on ${slotLabel(at, tz)}.` });
    return true;
  }
  if (!CALL_WORDS.test(text.trim())) return false;
  const slots = await freeSlots(orgId, 3);
  if (!slots.length) { await reply({ type: 'text', text: 'Our team will call you back as soon as possible.' }); return true; }
  await reply({ type: 'list', body: 'When should we call you? Pick a time.', button: 'Pick a time', rows: slots.map((d) => ({ id: `cb:${d.getTime()}`, title: slotLabel(d, tz).slice(0, 24) })) });
  return true;
}
p63EngageRouter.get('/callbacks', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const status = parse(z.enum(['open', 'done', 'missed', 'cancelled', 'all']).default('open'), req.query.status ?? 'open');
  const s = await settingsOf(orgId);
  ok(res, { settings: { on: s.callback_on, from: s.callback_from, to: s.callback_to, slot_minutes: s.callback_slot_min },
    rows: await query(`SELECT c.id, c.phone, c.name, c.slot_at, c.note, c.source, c.status, c.outcome, c.assigned_to, u.full_name AS assignee, c.created_at, c.done_at FROM callback_requests c LEFT JOIN users u ON u.id = c.assigned_to
      WHERE c.org_id = $1 ${status === 'all' ? '' : 'AND c.status = $2'} ORDER BY c.slot_at ${status === 'open' ? 'ASC' : 'DESC'} LIMIT 200`, status === 'all' ? [orgId] : [orgId, status]) });
}));
p63EngageRouter.put('/callbacks/settings', admin, wrap(async (req, res) => {
  const b = parse(z.object({ on: z.boolean(), from: z.number().int().min(0).max(23), to: z.number().int().min(1).max(24), slot_minutes: z.number().int().refine((n) => [15, 20, 30, 45, 60].includes(n), 'Use 15, 20, 30, 45 or 60 minutes.') }).refine((b) => b.to > b.from, { message: 'The end must be after the start.', path: ['to'] }), req.body);
  await saveSettings(orgIdOf(req), req.user!.id, { callback_on: b.on, callback_from: b.from, callback_to: b.to, callback_slot_min: b.slot_minutes }); ok(res, { saved: true });
}));
p63EngageRouter.post('/callbacks', read, wrap(async (req, res) => {
  const b = parse(z.object({ phone: z.string().trim().min(8).max(20), name: z.string().trim().max(120).nullish(), slot_at: z.string().datetime(), note: z.string().trim().max(500).nullish(), assigned_to: uuid.nullish() }), req.body);
  const orgId = orgIdOf(req); const id = newId();
  if (b.assigned_to && !(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2`, [b.assigned_to, orgId]))) throw notFound('User');
  await exec(`INSERT INTO callback_requests (id, org_id, phone, name, slot_at, note, source, assigned_to, created_by) VALUES ($1,$2,$3,$4,$5,$6,'staff',$7,$8)`, [id, orgId, b.phone, b.name ?? null, new Date(b.slot_at), b.note ?? null, b.assigned_to ?? req.user!.id, req.user!.id]);
  ok(res, { id }, undefined, 201);
}));
p63EngageRouter.post('/callbacks/:id/close', read, wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['done', 'missed', 'cancelled']), outcome: z.string().trim().max(300).nullish() }), req.body);
  const r: any = await exec(`UPDATE callback_requests SET status = $3, outcome = $4, done_at = NOW(3), done_by = $5 WHERE id = $1 AND org_id = $2 AND status = 'open'`, [parse(uuid, req.params.id), orgIdOf(req), b.status, b.outcome ?? null, req.user!.id]);
  if (!r.affectedRows) throw conflict('This callback is already closed.', 'CLOSED'); ok(res, { saved: true });
}));

// =============================================================================== 7. quick replies with fields
export const QR_FIELDS = ['name', 'first_name', 'child', 'batch', 'fee_due', 'next_class'] as const;
export async function fieldsFor(orgId: string, phone: string) {
  const tz = await orgTz(orgId);
  const c = await queryOne(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  const l = await queryOne(`SELECT l.id, l.full_name FROM learners l WHERE l.org_id = $1 AND l.deleted_at IS NULL AND ${ownsNumber('$2')} ORDER BY l.created_at LIMIT 1`, [orgId, phone]);
  const parent = await queryOne(`SELECT full_name FROM parents WHERE org_id = $1 AND mobile = $2 AND deleted_at IS NULL LIMIT 1`, [orgId, phone]);
  const v: Record<string, string | null> = { name: parent?.full_name ?? c?.name ?? null, first_name: null, child: null, batch: null, fee_due: null, next_class: null };
  v.first_name = v.name ? v.name.split(/\s+/)[0]! : null;
  if (l) {
    v.child = String(l.full_name).split(/\s+/)[0]!;
    const b = await queryOne(`SELECT b.id, b.name FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id WHERE m.learner_id = $1 AND m.status = 'active' ORDER BY m.joined_at DESC LIMIT 1`, [l.id]);
    v.batch = b?.name ?? null;
    const due = await queryOne(`SELECT COALESCE(SUM(i.amount - i.paid_amount), 0) AS due FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active' WHERE i.learner_id = $1 AND i.status IN ('pending','partial') AND i.due_date <= CURDATE()`, [l.id]);
    v.fee_due = Number(due?.due ?? 0) > 0 ? `₹${Number(due!.due).toLocaleString('en-IN')}` : '₹0';
    const nx = await queryOne(`SELECT s.starts_at FROM class_sessions s JOIN learner_batch_memberships m ON m.batch_id = s.batch_id AND m.learner_id = $1 AND m.status = 'active' WHERE s.starts_at > NOW(3) AND s.status <> 'cancelled' ORDER BY s.starts_at LIMIT 1`, [l.id]);
    v.next_class = nx ? slotLabel(new Date(nx.starts_at), tz) : null;
  }
  return v;
}
p63EngageRouter.post('/quick-replies/render', read, wrap(async (req, res) => {
  const b = parse(z.object({ body: z.string().max(4000), phone: z.string().trim().min(5).max(40) }), req.body);
  const v = await fieldsFor(orgIdOf(req), b.phone); const missing: string[] = [];
  const text = b.body.replace(/\{(\w+)\}/g, (m, k: string) => { if (!(QR_FIELDS as readonly string[]).includes(k)) return m; const x = v[k]; if (x == null) { missing.push(k); return m; } return x; });
  ok(res, { text, missing: [...new Set(missing)], fields: v });
}));

/** Comments from a Page / Instagram webhook: they belong to the school named in META_PAGE_ORG, else the one school that switched this on. */
export async function handleCommentsFromWebhook(body: any) {
  const comments = parseComments(body); if (!comments.length) return null;
  const o = env.META_PAGE_ORG ? await queryOne(`SELECT id FROM organizations WHERE slug = $1 AND deleted_at IS NULL`, [env.META_PAGE_ORG])
    : await queryOne(`SELECT o.id FROM organizations o JOIN org_p63_settings s ON s.org_id = o.id AND s.ig_comments_on = TRUE WHERE o.deleted_at IS NULL ORDER BY o.created_at LIMIT 1`);
  if (!o) return null;
  try { return await handleComments(o.id, comments); } catch (e) { logger.error({ err: e }, 'comment auto-reply failed'); return null; }
}
