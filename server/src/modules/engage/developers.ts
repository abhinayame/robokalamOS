import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { callOut, OutboundError } from '../../lib/outbound.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { toE164 } from './contacts.js';
import { runWithCtx } from './context.js';
import { recordConsent } from './overview.js';
import { hint, open, seal } from './secrets.js';
import { emit, EVENTS } from './workflows.js';
import { beat } from '../system/ops.js';
import { assertWithin } from '../billing/plans.js';

/**
 * Phase 43: for developers. API keys (shown once, stored as a SHA-256 hash, limited to scopes, one organization each) for a small REST
 * API at /api/v1; outgoing webhooks that POST every chosen event to an HTTPS endpoint, signed, with retries and a delivery log — or append
 * it as a row to a Google Sheet (with a Google service account). API keys are machine credentials for the API only: they cannot sign
 * in to Robokalam OS or reach any other route.
 */
export const devRouter = Router();          // under /api/engage (staff)
export const apiV1 = Router();               // /api/v1 (API keys)
const manage = requireAnyPerm('engage:manage', 'engage:developer');
const uuid = z.string().uuid();
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };
export const SCOPES = ['contacts:read', 'contacts:write', 'messages:send', 'orders:read', 'orders:write', 'events:write'] as const;
export const HOOK_EVENTS = [...EVENTS.filter((e) => e !== 'custom'), 'custom'] as const;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

// ------------------------------------------------------------------ API keys
devRouter.get('/dev/api-keys', manage, wrap(async (req, res) => ok(res, (await query(`SELECT k.id, k.name, k.prefix, k.scopes, k.last_used_at, k.revoked_at, k.created_at, u.full_name AS created_by_name FROM dev_api_keys k LEFT JOIN users u ON u.id = k.created_by WHERE k.org_id = $1 ORDER BY k.revoked_at IS NULL DESC, k.created_at DESC`, [orgIdOf(req)])).map((k: any) => ({ ...k, scopes: j(k.scopes, []) })))));
devRouter.post('/dev/api-keys', manage, limit('api key', 20), wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(80), scopes: z.array(z.enum(SCOPES)).min(1, 'Pick at least one permission.') }), req.body); const orgId = orgIdOf(req);
  await assertWithin(orgId, 'api_keys');
  if (Number((await queryOne(`SELECT COUNT(*) AS n FROM dev_api_keys WHERE org_id = $1 AND revoked_at IS NULL`, [orgId])).n) >= 20) throw conflict('An organization can have at most 20 active keys. Revoke one first.', 'TOO_MANY');
  const key = `rkos_live_${crypto.randomBytes(24).toString('base64url')}`; const id = newId();
  await exec(`INSERT INTO dev_api_keys (id, org_id, name, prefix, key_hash, scopes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, b.name, key.slice(0, 12), sha(key), JSON.stringify([...new Set(b.scopes)]), req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.api_key_created', entityType: 'dev_api_key', entityId: id, next: { name: b.name, scopes: b.scopes }, req });
  ok(res, { id, key, note: 'Copy this key now. It is not shown again.' }, undefined, 201);
}));
devRouter.delete('/dev/api-keys/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r: any = await exec(`UPDATE dev_api_keys SET revoked_at = NOW(3) WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL`, [parse(uuid, req.params.id), orgId]);
  if (!r.affectedRows) throw notFound('Key');
  await audit({ orgId, actor: req.user, action: 'engage.api_key_revoked', entityType: 'dev_api_key', entityId: String(req.params.id), req });
  ok(res, { revoked: true });
}));

/** /api/v1 authentication: a live key with the scope this route needs. Errors use the same JSON shape as the rest of the API. */
function apiKey(scope: (typeof SCOPES)[number]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const tok = /^Bearer (rkos_live_[A-Za-z0-9_-]{20,60})$/.exec(req.get('authorization') ?? '')?.[1];
      const k = tok ? await queryOne(`SELECT id, org_id, scopes, last_used_at FROM dev_api_keys WHERE key_hash = $1 AND revoked_at IS NULL`, [sha(tok)]) : null;
      if (!k) throw new AppError(401, 'UNAUTHENTICATED', 'Send a valid API key: Authorization: Bearer rkos_live_…');
      if (!j<string[]>(k.scopes, []).includes(scope)) throw new AppError(403, 'FORBIDDEN', `This key does not have the "${scope}" permission.`);
      if (!k.last_used_at || Date.now() - new Date(k.last_used_at).getTime() > 60_000) await exec(`UPDATE dev_api_keys SET last_used_at = NOW(3) WHERE id = $1`, [k.id]);
      (req as any).apiOrg = k.org_id; (req as any).apiKeyId = k.id;
      runWithCtx({ orgId: k.org_id }, async () => next());
    } catch (e) { next(e); }
  };
}
const org = (req: Request) => (req as any).apiOrg as string;
const apiLimit = limit('api v1', 240);
const shapeContact = (c: any, optedOut: boolean) => ({ phone: c.phone, name: c.name, email: c.email, city: c.city, labels: j<string[]>(c.labels, []), custom: j(c.custom, {}), opted_out: optedOut, first_seen_at: c.first_seen_at, last_message_at: c.last_in_at });
apiV1.get('/contacts', apiLimit, apiKey('contacts:read'), wrap(async (req, res) => {
  const q = parse(z.object({ phone: z.string().max(24).optional(), label: z.string().max(30).optional(), page: z.coerce.number().int().min(1).max(10_000).default(1), per_page: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
  const p: unknown[] = [org(req)]; let w = `c.org_id = $1 AND c.phone LIKE '+%'`;
  if (q.phone) { const e = toE164(q.phone); if (!e) throw badRequest('Invalid phone.'); p.push(e); w += ` AND c.phone = $${p.length}`; }
  if (q.label) { p.push(JSON.stringify(q.label)); w += ` AND JSON_CONTAINS(COALESCE(c.labels, '[]'), $${p.length})`; }
  const rows = await query(`SELECT c.*, EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = c.org_id AND o.phone = c.phone) AS opted_out FROM wa_contacts c WHERE ${w} ORDER BY c.first_seen_at DESC LIMIT ${q.per_page} OFFSET ${(q.page - 1) * q.per_page}`, p);
  const total = Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_contacts c WHERE ${w}`, p)).n);
  ok(res, rows.map((c: any) => shapeContact(c, !!c.opted_out)), { page: q.page, page_size: q.per_page, total });
}));
/** Creates a contact, or updates its name, e-mail and city and adds labels. An opt-in is recorded only when a purpose is given. */
apiV1.post('/contacts', apiLimit, apiKey('contacts:write'), wrap(async (req, res) => {
  const b = parse(z.object({ phone: z.string().trim().min(8).max(24), name: z.string().trim().max(120).nullish(), email: z.string().trim().email().max(200).nullish(), city: z.string().trim().max(80).nullish(), labels: z.array(z.string().trim().min(1).max(30)).max(20).optional(), opt_in_purpose: z.string().trim().min(2).max(120).nullish() }), req.body);
  const orgId = org(req); const phone = toE164(b.phone); if (!phone) throw badRequest('Send the phone with the country code, e.g. +919876543210.');
  const cur = await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  const had = j<string[]>(cur?.labels, []); const added = (b.labels ?? []).filter((l) => !had.includes(l)); const labels = [...had, ...added];
  if (!cur) await assertWithin(orgId, 'contacts');
  if (!cur) await exec(`INSERT INTO wa_contacts (org_id, phone, name, email, city, labels, channel, source) VALUES ($1,$2,$3,$4,$5,$6,'whatsapp','api')`, [orgId, phone, b.name ?? null, b.email ?? null, b.city ?? null, labels.length ? JSON.stringify(labels) : null]);
  else await exec(`UPDATE wa_contacts SET name = COALESCE($3, name), email = COALESCE($4, email), city = COALESCE($5, city), labels = $6 WHERE org_id = $1 AND phone = $2`, [orgId, phone, b.name ?? null, b.email ?? null, b.city ?? null, labels.length ? JSON.stringify(labels) : null]);
  if (b.opt_in_purpose) await recordConsent(orgId, phone, 'opt_in', 'api', b.opt_in_purpose, `API key ${(req as any).apiKeyId}`, null);
  if (!cur) await emit(orgId, 'contact.created', phone, { source: 'api' });
  for (const l of added) await emit(orgId, 'contact.label_added', phone, { label: l });
  ok(res, { phone, created: !cur, labels }, undefined, cur ? 200 : 201);
}));
/** Sends an approved template (the only message WhatsApp allows outside the 24-hour window). Opted-out numbers are refused. */
apiV1.post('/messages/template', limit('api send', 120), apiKey('messages:send'), wrap(async (req, res) => {
  const b = parse(z.object({ phone: z.string().trim().min(8).max(24), template: z.string().trim().min(1).max(120), values: z.array(z.string().max(1000)).max(20).default([]) }), req.body);
  const orgId = org(req); const phone = toE164(b.phone); if (!phone) throw badRequest('Send the phone with the country code.');
  const t = await queryOne(`SELECT id FROM whatsapp_templates WHERE org_id = $1 AND (id = $2 OR name = $2 OR aisensy_campaign_name = $2) ORDER BY meta_status = 'APPROVED' DESC LIMIT 1`, [orgId, b.template]);
  if (!t) throw notFound('Template');
  const { sendTemplateTo } = await import('./campaigns.js');
  const r = await sendTemplateTo(orgId, phone, t.id, b.values);
  if (!r.ok) throw new AppError(r.code === 'OPTED_OUT' ? 409 : r.retriable ? 503 : 400, r.code, r.message);
  ok(res, { sent: true, message_id: r.providerId ?? null, status: 'sent', note: 'Delivery and read statuses arrive later from WhatsApp; subscribe to webhooks or check the inbox.' }, undefined, 202);
}));
/** Phase 62: an API campaign: a named, approved template; the campaign keeps its own report in Engage. */
apiV1.post('/campaigns/:name/send', limit('api send', 120), apiKey('messages:send'), wrap(async (req, res) => {
  const b = parse(z.object({ phone: z.string().trim().min(8).max(24), values: z.array(z.string().max(1000)).max(20).default([]) }), req.body);
  const orgId = org(req); const phone = toE164(b.phone); if (!phone) throw badRequest('Send the phone with the country code.');
  const { sendApiCampaign } = await import('./revamp.js');
  const r = await sendApiCampaign(orgId, String(req.params.name).slice(0, 60), phone, b.values);
  if (!r.found) throw notFound('API campaign');
  if (r.paused) throw new AppError(409, 'PAUSED', 'This API campaign is paused in Engage.');
  if (!r.result.ok) throw new AppError(r.result.code === 'OPTED_OUT' ? 409 : r.result.retriable ? 503 : 400, r.result.code, r.result.message);
  ok(res, { sent: true, message_id: r.result.providerId ?? null, status: 'sent', note: 'Delivery and read statuses arrive later from WhatsApp.' }, undefined, 202);
}));
const shapeOrder = (o: any) => ({ id: o.id, number: o.number, phone: o.phone, name: o.name, items: j(o.items, []), total: Number(o.total), currency: o.currency, status: o.status, payment_method: o.payment_method, pay_url: o.status === 'awaiting_payment' ? o.pay_url : null, paid_amount: o.paid_amount == null ? null : Number(o.paid_amount), paid_at: o.paid_at, source: o.source, created_at: o.created_at });
apiV1.get('/orders', apiLimit, apiKey('orders:read'), wrap(async (req, res) => {
  const q = parse(z.object({ status: z.string().max(20).optional(), phone: z.string().max(24).optional(), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const p: unknown[] = [org(req)]; let w = 'org_id = $1';
  if (q.status) { p.push(q.status); w += ` AND status = $${p.length}`; }
  if (q.phone) { p.push(toE164(q.phone)); w += ` AND phone = $${p.length}`; }
  ok(res, (await query(`SELECT * FROM shop_orders WHERE ${w} ORDER BY created_at DESC LIMIT 50 OFFSET ${(q.page - 1) * 50}`, p)).map(shapeOrder));
}));
apiV1.get('/orders/:number', apiLimit, apiKey('orders:read'), wrap(async (req, res) => {
  const o = await queryOne(`SELECT * FROM shop_orders WHERE org_id = $1 AND (number = $2 OR id = $2)`, [org(req), String(req.params.number).slice(0, 40)]); if (!o) throw notFound('Order');
  ok(res, shapeOrder(o));
}));
apiV1.post('/orders', limit('api order', 60), apiKey('orders:write'), wrap(async (req, res) => {
  const shop = await import('./shop/index.js'); const b = shop.parseOrderBody(req.body);
  const phone = toE164(b.phone); if (!phone) throw badRequest('Send the phone with the country code.');
  const o = await shop.createOrder(org(req), { ...b, phone, source: 'api' });
  ok(res, shapeOrder(o), undefined, 201);
}));
/** A custom event for workflows (trigger "A custom event", or a step waiting for one) and for outgoing webhooks. */
apiV1.post('/events', apiLimit, apiKey('events:write'), wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(1).max(60), phone: z.string().trim().max(24).nullish(), data: z.record(z.string(), z.union([z.string().max(500), z.number(), z.boolean()])).optional() }), req.body);
  const phone = b.phone ? toE164(b.phone) : null; if (b.phone && !phone) throw badRequest('Send the phone with the country code.');
  await emit(org(req), 'custom', phone, { ...(b.data ?? {}), name: b.name });
  ok(res, { accepted: true }, undefined, 202);
}));

// ------------------------------------------------------------------ outgoing webhooks
const hookBody = z.object({ name: z.string().trim().min(2).max(80), kind: z.enum(['http', 'google_sheets']).default('http'), url: z.string().trim().url().max(1000).nullish(), events: z.array(z.enum(HOOK_EVENTS)).min(1, 'Pick at least one event.'),
  sheet_id: z.string().trim().regex(/^[A-Za-z0-9_-]{20,100}$/, 'Paste the spreadsheet id from its address (between /d/ and /edit).').nullish(), sheet_tab: z.string().trim().min(1).max(100).nullish(), service_account: z.string().trim().max(10_000).nullish(), active: z.boolean().default(true) });
function serviceAccount(raw: string) {
  let sa: any; try { sa = JSON.parse(raw); } catch { throw badRequest('Paste the whole service account key file (JSON).'); }
  if (sa?.type !== 'service_account' || !/@/.test(String(sa.client_email)) || !String(sa.private_key ?? '').includes('PRIVATE KEY')) throw badRequest('This is not a Google service account key (it needs client_email and private_key).');
  return { client_email: String(sa.client_email), private_key: String(sa.private_key), token_uri: String(sa.token_uri || 'https://oauth2.googleapis.com/token') };
}
const shapeHook = (h: any) => ({ id: h.id, name: h.name, kind: h.kind, url: h.url, events: j(h.events, []), sheet_id: h.sheet_id, sheet_tab: h.sheet_tab, active: !!h.active, created_at: h.created_at,
  secret_hint: h.kind === 'http' && h.secret_enc ? hint(open(h.secret_enc)) : null, service_account: h.kind === 'google_sheets' && h.secret_enc ? (j<any>(open(h.secret_enc), {})?.client_email ?? null) : null,
  delivered: Number(h.delivered ?? 0), pending: Number(h.pending ?? 0), dead: Number(h.dead ?? 0), last_at: h.last_at ?? null });
devRouter.get('/dev/webhooks', manage, wrap(async (req, res) => {
  ok(res, (await query(`SELECT w.*, (SELECT COUNT(*) FROM dev_deliveries d WHERE d.webhook_id = w.id AND d.status = 'delivered') AS delivered, (SELECT COUNT(*) FROM dev_deliveries d WHERE d.webhook_id = w.id AND d.status = 'pending') AS pending,
      (SELECT COUNT(*) FROM dev_deliveries d WHERE d.webhook_id = w.id AND d.status = 'dead') AS dead, (SELECT MAX(created_at) FROM dev_deliveries d WHERE d.webhook_id = w.id) AS last_at FROM dev_webhooks w WHERE w.org_id = $1 ORDER BY w.created_at`, [orgIdOf(req)])).map(shapeHook));
}));
async function checkHook(b: z.infer<typeof hookBody>, existing?: any) {
  if (b.kind === 'http') {
    if (!b.url) throw badRequest('Enter the address to send events to.');
    if (!/^https:\/\//.test(b.url) && process.env.OUTBOUND_ALLOW_LOCAL !== '1') throw badRequest('Use an https:// address.');
    try { const { checkUrl } = await import('../../lib/outbound.js'); await checkUrl(b.url); } catch (e) { if (e instanceof OutboundError) throw badRequest(e.message); throw e; }
    return { secret: existing?.secret_enc ?? seal(`whsec_${crypto.randomBytes(24).toString('base64url')}`), url: b.url };
  }
  if (!b.sheet_id || !b.sheet_tab) throw badRequest('Enter the spreadsheet id and the sheet (tab) name.');
  if (!b.service_account && !existing?.secret_enc) throw badRequest('Paste the Google service account key, and share the spreadsheet with its e-mail address as an editor.');
  return { secret: b.service_account ? seal(JSON.stringify(serviceAccount(b.service_account))) : existing.secret_enc, url: null };
}
devRouter.post('/dev/webhooks', manage, wrap(async (req, res) => {
  const b = parse(hookBody, req.body); const orgId = orgIdOf(req); const c = await checkHook(b); const id = newId();
  await exec(`INSERT INTO dev_webhooks (id, org_id, name, kind, url, events, secret_enc, sheet_id, sheet_tab, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, orgId, b.name, b.kind, c.url, JSON.stringify([...new Set(b.events)]), c.secret, b.kind === 'google_sheets' ? b.sheet_id : null, b.kind === 'google_sheets' ? b.sheet_tab : null, b.active, req.user!.id]);
  hookCache.delete(orgId);
  await audit({ orgId, actor: req.user, action: 'engage.webhook_created', entityType: 'dev_webhook', entityId: id, next: { kind: b.kind, events: b.events }, req });
  ok(res, { id, signing_secret: b.kind === 'http' ? open(c.secret) : null, note: b.kind === 'http' ? 'Copy the signing secret now; only a hint is shown later.' : null }, undefined, 201);
}));
async function ownHook(req: Request) { const h = await queryOne(`SELECT * FROM dev_webhooks WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!h) throw notFound('Webhook'); return h; }
devRouter.put('/dev/webhooks/:id', manage, wrap(async (req, res) => {
  const h = await ownHook(req); const b = parse(hookBody, req.body); if (b.kind !== h.kind) throw badRequest('The kind of a webhook cannot change. Make a new one.');
  const c = await checkHook(b, h);
  await exec(`UPDATE dev_webhooks SET name = $2, url = $3, events = $4, secret_enc = $5, sheet_id = $6, sheet_tab = $7, active = $8 WHERE id = $1`, [h.id, b.name, c.url, JSON.stringify([...new Set(b.events)]), c.secret, b.kind === 'google_sheets' ? b.sheet_id : null, b.kind === 'google_sheets' ? b.sheet_tab : null, b.active]);
  hookCache.delete(h.org_id); ok(res, { saved: true });
}));
devRouter.delete('/dev/webhooks/:id', manage, wrap(async (req, res) => {
  const h = await ownHook(req); await exec(`DELETE FROM dev_webhooks WHERE id = $1`, [h.id]); hookCache.delete(h.org_id);
  await audit({ orgId: h.org_id, actor: req.user, action: 'engage.webhook_deleted', entityType: 'dev_webhook', entityId: h.id, next: { name: h.name }, req });
  ok(res, { deleted: true });
}));
devRouter.post('/dev/webhooks/:id/rotate', manage, wrap(async (req, res) => {
  const h = await ownHook(req); if (h.kind !== 'http') throw badRequest('Only HTTPS webhooks have a signing secret.');
  const s = `whsec_${crypto.randomBytes(24).toString('base64url')}`; await exec(`UPDATE dev_webhooks SET secret_enc = $2 WHERE id = $1`, [h.id, seal(s)]);
  await audit({ orgId: h.org_id, actor: req.user, action: 'engage.webhook_secret_rotated', entityType: 'dev_webhook', entityId: h.id, req });
  ok(res, { signing_secret: s });
}));
/** Sends a test event now and returns what the endpoint answered. */
devRouter.post('/dev/webhooks/:id/test', manage, limit('webhook test', 20), wrap(async (req, res) => {
  const h = await ownHook(req); const id = await enqueue(h, 'test', null, { message: 'A test event from Robokalam OS' });
  await deliver(id); ok(res, await queryOne(`SELECT id, status, attempts, response_status, response_body, error, ms FROM dev_deliveries WHERE id = $1`, [id]));
}));
devRouter.get('/dev/webhooks/:id/deliveries', manage, wrap(async (req, res) => {
  const h = await ownHook(req); const q = parse(z.object({ status: z.enum(['pending', 'delivered', 'dead']).optional() }), req.query);
  ok(res, await query(`SELECT id, event, status, attempts, next_at, response_status, response_body, error, ms, created_at, delivered_at, payload FROM dev_deliveries WHERE webhook_id = $1 ${q.status ? 'AND status = $2' : ''} ORDER BY id DESC LIMIT 100`, q.status ? [h.id, q.status] : [h.id]));
}));
devRouter.post('/dev/deliveries/:id/retry', manage, wrap(async (req, res) => {
  const d = await queryOne(`SELECT d.id FROM dev_deliveries d WHERE d.id = $1 AND d.org_id = $2 AND d.status <> 'delivered'`, [parse(z.coerce.number().int(), req.params.id), orgIdOf(req)]); if (!d) throw notFound('Failed delivery');
  await exec(`UPDATE dev_deliveries SET status = 'pending', attempts = 0, next_at = NOW(3) WHERE id = $1`, [d.id]); await deliver(Number(d.id));
  ok(res, await queryOne(`SELECT id, status, attempts, response_status, error FROM dev_deliveries WHERE id = $1`, [d.id]));
}));

// queueing: called for every Engage event (from workflows.emit)
const hookCache = new Map<string, { at: number; hooks: any[] }>();
async function enqueue(h: any, event: string, phone: string | null, data: Record<string, unknown>) {
  const deliveryId = newId();
  const payload = JSON.stringify({ id: deliveryId, event, created_at: new Date().toISOString(), phone, data });
  const r: any = await exec(`INSERT INTO dev_deliveries (org_id, webhook_id, event, payload) VALUES ($1,$2,$3,$4)`, [h.org_id, h.id, event, payload]);
  return Number(r.insertId);
}
export async function queueWebhooks(orgId: string, event: string, phone: string | null, data: Record<string, unknown>) {
  try {
    let c = hookCache.get(orgId);
    if (!c || Date.now() - c.at > 30_000) { c = { at: Date.now(), hooks: await query(`SELECT id, org_id, events FROM dev_webhooks WHERE org_id = $1 AND active = TRUE`, [orgId]) }; hookCache.set(orgId, c); }
    const ids: number[] = [];
    for (const h of c.hooks) if (j<string[]>(h.events, []).includes(event)) ids.push(await enqueue(h, event, phone, data));
    if (ids.length && env.NODE_ENV !== 'test') setTimeout(() => { void runDeliveriesOnce().then(() => beat('webhooks')).catch(() => undefined); }, 200);
    return ids;
  } catch (e) { logger.warn({ err: e }, 'webhook not queued'); return []; }
}

// delivery
export const BACKOFF_MIN = [1, 5, 30, 120, 360];                // then dead (6 attempts in all)
const tokens = new Map<string, { token: string; until: number }>();
let sheetsBase = 'https://sheets.googleapis.com';
/** Tests point Google Sheets at a stand-in; production never calls this. */
export const setSheetsBase = (u: string | null) => { sheetsBase = u ?? 'https://sheets.googleapis.com'; tokens.clear(); };
async function googleToken(hookId: string, sa: { client_email: string; private_key: string; token_uri: string }) {
  const c = tokens.get(hookId); if (c && c.until > Date.now()) return c.token;
  const now = Math.floor(Date.now() / 1000); const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: sa.token_uri, iat: now, exp: now + 3600 })}`;
  const jwt = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url')}`;
  const r = await callOut(sa.token_uri, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString() });
  const tok = (r.json as any)?.access_token; if (!r.ok || !tok) throw new OutboundError('GOOGLE_AUTH', `Google refused the service account (${r.status}).`, r.status >= 500);
  tokens.set(hookId, { token: tok, until: Date.now() + 50 * 60_000 }); return tok as string;
}
const flat = (o: unknown, pre = ''): [string, string][] => (o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? flat(v, `${pre}${k}.`) : [[`${pre}${k}`, Array.isArray(v) ? JSON.stringify(v) : String(v ?? '')] as [string, string]])) : []);
async function deliver(id: number) {
  const d = await queryOne(`SELECT d.*, w.kind, w.url, w.secret_enc, w.sheet_id, w.sheet_tab, w.active FROM dev_deliveries d JOIN dev_webhooks w ON w.id = d.webhook_id WHERE d.id = $1 AND d.status = 'pending'`, [id]);
  if (!d) return;
  const payload = typeof d.payload === 'string' ? d.payload : JSON.stringify(d.payload);      // the driver may hand JSON-looking text back parsed
  const attempt = Number(d.attempts) + 1; let status = 0; let body = ''; let error: string | null = null; let okd = false; let retriable = true; const t0 = Date.now();
  try {
    if (d.kind === 'http') {
      const secret = open(d.secret_enc) ?? ''; const ts = String(Math.floor(Date.now() / 1000));
      const sig = crypto.createHmac('sha256', secret).update(`${ts}.${payload}`).digest('hex');
      const r = await callOut(d.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Robokalam-Event': d.event, 'X-Robokalam-Delivery': String(d.id), 'X-Robokalam-Timestamp': ts, 'X-Robokalam-Signature': `t=${ts},v1=${sig}` }, body: payload });
      status = r.status; body = r.text.slice(0, 500); okd = r.ok; retriable = r.status === 429 || r.status >= 500 || r.status === 408;
      if (!okd) error = `The endpoint answered ${r.status}.`;
    } else {
      const sa = JSON.parse(open(d.secret_enc) ?? '{}'); const p = JSON.parse(payload);
      const row = [p.created_at, p.event, p.phone ?? '', ...flat(p.data).map(([k, v]) => `${k}: ${v}`)];
      const tok = await googleToken(d.webhook_id, sa);
      const r = await callOut(`${sheetsBase}/v4/spreadsheets/${encodeURIComponent(d.sheet_id)}/values/${encodeURIComponent(`${d.sheet_tab}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify({ values: [row] }) });
      status = r.status; body = r.text.slice(0, 500); okd = r.ok; retriable = r.status === 429 || r.status >= 500;
      if (r.status === 401) tokens.delete(d.webhook_id);
      if (!okd) error = r.status === 403 || r.status === 404 ? 'Google refused: share the spreadsheet with the service account e-mail as an editor, and check the id and tab name.' : `Google Sheets answered ${r.status}.`;
    }
  } catch (e: any) { error = e instanceof OutboundError ? e.message : 'Could not deliver.'; retriable = e instanceof OutboundError ? e.retriable || e.code === 'GOOGLE_AUTH' : true; }
  const ms = Date.now() - t0;
  if (okd) { await exec(`UPDATE dev_deliveries SET status = 'delivered', attempts = $2, response_status = $3, response_body = $4, error = NULL, ms = $5, delivered_at = NOW(3) WHERE id = $1`, [id, attempt, status, body, ms]); return; }
  const dead = !retriable || attempt > BACKOFF_MIN.length || !d.active;
  await exec(`UPDATE dev_deliveries SET status = $2, attempts = $3, response_status = $4, response_body = $5, error = $6, ms = $7, next_at = DATE_ADD(NOW(3), INTERVAL $8 MINUTE) WHERE id = $1`,
    [id, dead ? 'dead' : 'pending', attempt, status || null, body || null, (error ?? '').slice(0, 300), ms, dead ? 0 : BACKOFF_MIN[attempt - 1]]);
}
export async function runDeliveriesOnce(limitN = 50) {
  const due = await query(`SELECT id FROM dev_deliveries WHERE status = 'pending' AND next_at <= NOW(3) ORDER BY id LIMIT ${limitN}`);
  for (const d of due) await deliver(Number(d.id)).catch((e) => logger.warn({ err: e }, 'webhook delivery failed'));
  return due.length;
}
let timer: NodeJS.Timeout | null = null;
export function startDeliveryWorker() { if (!timer) timer = setInterval(() => { void runDeliveriesOnce().catch(() => undefined); }, 30_000); }
export function stopDeliveryWorker() { if (timer) clearInterval(timer); timer = null; }
