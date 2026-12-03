import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { appUrl } from '../../lib/appurl.js';
import { conflict, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';
import { limit } from '../../middleware/limits.js';
import { currentCtx } from './context.js';
import { CAPS, health, subscribeWebhooks, type Creds, type ProviderName } from './providers.js';
import { hint, open, seal } from './secrets.js';
import { assertWithin } from '../billing/plans.js';

/**
 * Phase 38: WhatsApp numbers an organization connects (manual connect: WhatsApp Business Account id, phone number id and a system-user token).
 * Routing: an incoming message belongs to the organization whose connection owns the phone number id it arrived on; a reply goes out from
 * the number the person last wrote to, else the organization's default number. Organizations with no connection keep using the number
 * configured on the server (the setup before Phase 38), so nothing changes for them.
 */
const read = requirePerm('engage:read');
const manage = requirePerm('engage:manage');
export const connRouter = Router();

export interface ConnRow { id: string; org_id: string; provider: ProviderName; label: string; waba_id: string | null; phone_number_id: string | null; token_enc: string | null; app_secret_enc: string | null; verify_token: string | null; status: string; is_default: number | boolean; token_expires_at?: Date | string | null }
export const credsOf = (r: ConnRow): Creds | null => { const token = open(r.token_enc); return token ? { id: r.id, orgId: r.org_id, provider: r.provider, phoneNumberId: r.phone_number_id, wabaId: r.waba_id, token } : null; };
export const loadConn = (id: string) => queryOne(`SELECT * FROM wa_connections WHERE id = $1`, [id]) as Promise<ConnRow | null>;
export const connByPhoneId = (phoneNumberId: string) => queryOne(`SELECT * FROM wa_connections WHERE phone_number_id = $1 AND status <> 'disconnected' LIMIT 1`, [phoneNumberId]) as Promise<ConnRow | null>;

// ------------------------------------------------------------------ which number sends (kept in memory: one process)
const live = new Map<string, { meta: number; any: number }>();     // org id -> live connections (Meta / any provider)
export async function refreshConnCache() {
  const rows = await query(`SELECT org_id, SUM(provider = 'meta') AS meta, COUNT(*) AS n FROM wa_connections WHERE status <> 'disconnected' AND token_enc IS NOT NULL GROUP BY org_id`).catch(() => [] as any[]);
  live.clear(); for (const r of rows as any[]) live.set(r.org_id, { meta: Number(r.meta), any: Number(r.n) });
}
export const orgHasSession = (orgId?: string) => !!orgId && (live.get(orgId)?.meta ?? 0) > 0;
export const orgHasAny = (orgId?: string) => !!orgId && (live.get(orgId)?.any ?? 0) > 0;

/** The connection to send from for this recipient, from the current context (org / connection); null = use the server's own number. */
export async function resolveSender(to: string, wantSession = true): Promise<Creds | null> {
  const ctx = currentCtx();
  const pick = async (sql: string, p: unknown[]) => { const r = await queryOne(sql, p) as ConnRow | null; return r ? credsOf(r) : null; };
  const usable = `status <> 'disconnected' AND token_enc IS NOT NULL${wantSession ? ` AND provider = 'meta'` : ''}`;
  if (ctx.connectionId) { const c = await pick(`SELECT * FROM wa_connections WHERE id = $1 AND ${usable}`, [ctx.connectionId]); if (c) return c; }
  if (!ctx.orgId) return null;
  const phone = to.startsWith('+') ? to : `+${to.replace(/\D/g, '')}`;
  return (await pick(`SELECT w.* FROM wa_contacts c JOIN wa_connections w ON w.id = c.connection_id AND w.org_id = c.org_id WHERE c.org_id = $1 AND c.phone = $2 AND w.${usable.replace(/ AND /g, ' AND w.')}`, [ctx.orgId, phone]))
    ?? (await pick(`SELECT * FROM wa_connections WHERE org_id = $1 AND ${usable} ORDER BY is_default DESC, created_at LIMIT 1`, [ctx.orgId]));
}

// ------------------------------------------------------------------ checks
async function checkAndSave(r: ConnRow) {
  const c = credsOf(r);
  if (!c) { await exec(`UPDATE wa_connections SET status = 'error', last_error = 'The token could not be read. Enter it again.', last_check_at = NOW(3) WHERE id = $1`, [r.id]); return null; }
  const h = await health(c);
  await exec(`UPDATE wa_connections SET status = $2, last_error = $3, last_check_at = NOW(3), display_phone = COALESCE($4, display_phone), verified_name = COALESCE($5, verified_name),
      quality_rating = COALESCE($6, quality_rating), messaging_tier = COALESCE($7, messaging_tier), name_status = COALESCE($8, name_status), verification = COALESCE($9, verification), token_expires_at = COALESCE($10, token_expires_at) WHERE id = $1`,
    [r.id, h.ok ? 'connected' : 'error', h.error, h.display_phone, h.verified_name, h.quality_rating, h.messaging_tier, h.name_status, h.verification, h.token_expires_at]);
  return h;
}

const SHOW = `id, provider, label, waba_id, phone_number_id, display_phone, verified_name, status, is_default, quality_rating, messaging_tier, name_status, verification, token_expires_at, last_check_at, last_error, last_webhook_at, created_at, token_enc, app_secret_enc, verify_token`;
const shape = (r: any, canManage: boolean) => {
  const { token_enc, app_secret_enc, verify_token, ...rest } = r;
  return { ...rest, is_default: !!r.is_default, caps: CAPS[r.provider as ProviderName], token_hint: hint(open(token_enc)), own_app_secret: !!app_secret_enc,
    webhook_url: `${appUrl()}/api/webhooks/meta/c/${r.id}`, verify_token: canManage ? verify_token : null };
};
const canManage = (req: any) => !!req.user?.isSuperAdmin || !!req.user?.permissions?.has?.('engage:manage');

connRouter.get('/connections', read, wrap(async (req, res) => {
  const rows = await query(`SELECT ${SHOW} FROM wa_connections WHERE org_id = $1 AND status <> 'disconnected' ORDER BY is_default DESC, created_at`, [orgIdOf(req)]);
  const past = await query(`SELECT id, label, display_phone, updated_at FROM wa_connections WHERE org_id = $1 AND status = 'disconnected' ORDER BY updated_at DESC LIMIT 10`, [orgIdOf(req)]);
  ok(res, { connections: rows.map((r) => shape(r, canManage(req))), disconnected: past, server_number: { configured: !!(process.env.META_PHONE_NUMBER_ID || process.env.AISENSY_API_KEY) } });
}));

const digits = z.string().trim().regex(/^\d{5,25}$/, 'digits only');
const body = z.object({
  provider: z.enum(['meta', 'aisensy']).default('meta'),
  label: z.string().trim().min(2).max(80),
  waba_id: digits.optional().nullable(),
  phone_number_id: digits.optional().nullable(),
  display_phone: z.string().trim().max(30).optional().nullable(),
  token: z.string().trim().min(20, 'Paste the full access token').max(1000),
  app_secret: z.string().trim().min(16).max(200).optional().nullable(),
  subscribe: z.boolean().default(true),
}).superRefine((b, ctx) => { if (b.provider === 'meta' && (!b.waba_id || !b.phone_number_id)) ctx.addIssue({ code: 'custom', message: 'Meta numbers need the WhatsApp Business Account id and the phone number id.', path: ['phone_number_id'] }); });

connRouter.post('/connections', manage, limit('engage connect', 20), wrap(async (req, res) => {
  const b = parse(body, req.body); const orgId = orgIdOf(req); const id = newId();
  await assertWithin(orgId, 'wa_numbers');             // Phase 44: plan limit
  if (b.phone_number_id && await connByPhoneId(b.phone_number_id)) throw conflict('This number is already connected (here or in another organization). Disconnect it there first.', 'NUMBER_TAKEN');
  const creds: Creds = { id, orgId, provider: b.provider, phoneNumberId: b.phone_number_id ?? null, wabaId: b.waba_id ?? null, token: b.token };
  const h = await health(creds);
  if (!h.ok) throw conflict(`Meta did not accept these details: ${h.error}`, 'META_REJECTED');
  const first = !(await queryOne(`SELECT 1 FROM wa_connections WHERE org_id = $1 AND status <> 'disconnected' LIMIT 1`, [orgId]));
  try {
    await exec(`INSERT INTO wa_connections (id, org_id, provider, label, waba_id, phone_number_id, display_phone, verified_name, token_enc, app_secret_enc, verify_token, status, is_default, quality_rating, messaging_tier, name_status, verification, token_expires_at, last_check_at, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'connected',$12,$13,$14,$15,$16,$17,NOW(3),$18)`,
      [id, orgId, b.provider, b.label, b.waba_id ?? null, b.phone_number_id ?? null, h.display_phone ?? b.display_phone ?? null, h.verified_name, seal(b.token), b.app_secret ? seal(b.app_secret) : null, crypto.randomBytes(18).toString('base64url'), first, h.quality_rating, h.messaging_tier, h.name_status, h.verification, h.token_expires_at, req.user!.id]);
  } catch (e: any) { if (e?.errno === 1062) throw conflict('This number is already connected.', 'NUMBER_TAKEN'); throw e; }
  let subscribed: boolean | null = null;
  if (b.provider === 'meta' && b.subscribe) { const s = await subscribeWebhooks(creds); subscribed = s.ok; if (!s.ok) logger.warn({ connection: id }, 'could not subscribe webhooks'); }
  await refreshConnCache();
  await audit({ orgId, actor: req.user, action: 'engage.number_connected', entityType: 'wa_connection', entityId: id, next: { label: b.label, provider: b.provider, phone: h.display_phone ?? b.display_phone ?? null }, req });
  ok(res, { ...shape(await queryOne(`SELECT ${SHOW} FROM wa_connections WHERE id = $1`, [id]), true), webhooks_subscribed: subscribed }, undefined, 201);
}));

const own = async (req: any) => { const r = await queryOne(`SELECT * FROM wa_connections WHERE id = $1 AND org_id = $2`, [String(req.params.id), orgIdOf(req)]) as ConnRow | null; if (!r) throw notFound('WhatsApp number'); return r; };

/** Rename, or reconnect with a new token / app secret (the number itself cannot change: connect it as a new one). */
connRouter.put('/connections/:id', manage, limit('engage connect', 20), wrap(async (req, res) => {
  const r = await own(req);
  const b = parse(z.object({ label: z.string().trim().min(2).max(80).optional(), token: z.string().trim().min(20).max(1000).optional(), app_secret: z.string().trim().min(16).max(200).nullable().optional() }), req.body);
  if (b.token) {
    if (r.phone_number_id && r.status === 'disconnected' && await connByPhoneId(r.phone_number_id)) throw conflict('This number is connected elsewhere now.', 'NUMBER_TAKEN');
    const h = await health({ ...(credsOf(r) ?? { id: r.id, orgId: r.org_id, provider: r.provider, phoneNumberId: r.phone_number_id, wabaId: r.waba_id }), token: b.token } as Creds);
    if (!h.ok) throw conflict(`Meta did not accept the new token: ${h.error}`, 'META_REJECTED');
    await exec(`UPDATE wa_connections SET token_enc = $2, status = 'connected', last_error = NULL WHERE id = $1`, [r.id, seal(b.token)]);
  }
  if (b.label) await exec(`UPDATE wa_connections SET label = $2 WHERE id = $1`, [r.id, b.label]);
  if (b.app_secret !== undefined) await exec(`UPDATE wa_connections SET app_secret_enc = $2 WHERE id = $1`, [r.id, b.app_secret ? seal(b.app_secret) : null]);
  if (b.token) await checkAndSave((await loadConn(r.id))!);
  await refreshConnCache();
  await audit({ orgId: r.org_id, actor: req.user, action: b.token ? 'engage.number_reconnected' : 'engage.number_updated', entityType: 'wa_connection', entityId: r.id, req });
  ok(res, shape(await queryOne(`SELECT ${SHOW} FROM wa_connections WHERE id = $1`, [r.id]), true));
}));

connRouter.post('/connections/:id/default', manage, wrap(async (req, res) => {
  const r = await own(req); if (r.status === 'disconnected') throw conflict('Reconnect this number first.', 'DISCONNECTED');
  await tx(async (db) => { await exec(`UPDATE wa_connections SET is_default = (id = $2) WHERE org_id = $1`, [r.org_id, r.id], db); });
  ok(res, { default: r.id });
}));

connRouter.post('/connections/:id/disconnect', manage, wrap(async (req, res) => {
  const r = await own(req);
  await exec(`UPDATE wa_connections SET status = 'disconnected', is_default = FALSE, token_enc = NULL, app_secret_enc = NULL WHERE id = $1`, [r.id]);
  await exec(`UPDATE wa_connections SET is_default = TRUE WHERE id = (SELECT id FROM (SELECT id FROM wa_connections WHERE org_id = $1 AND status <> 'disconnected' ORDER BY created_at LIMIT 1) x) AND NOT EXISTS (SELECT 1 FROM (SELECT 1 FROM wa_connections WHERE org_id = $1 AND is_default = TRUE AND status <> 'disconnected') y)`, [r.org_id]);
  await refreshConnCache();
  await audit({ orgId: r.org_id, actor: req.user, action: 'engage.number_disconnected', entityType: 'wa_connection', entityId: r.id, req });
  ok(res, { disconnected: true });
}));

connRouter.post('/connections/:id/subscribe', manage, limit('engage check', 30), wrap(async (req, res) => {
  const r = await own(req); const c = credsOf(r); if (!c || r.provider !== 'meta' || !r.waba_id) throw conflict('Only connected Meta numbers can subscribe to webhooks.', 'NOT_SUPPORTED');
  const s = await subscribeWebhooks(c); if (!s.ok) throw conflict(`Meta refused: ${s.error}`, 'META_REJECTED');
  ok(res, { subscribed: true });
}));

/** Diagnostics: each check with a plain answer and what to do about it. */
connRouter.post('/connections/:id/check', read, limit('engage check', 30), wrap(async (req, res) => {
  const r = await own(req); if (r.status === 'disconnected') throw conflict('This number is disconnected.', 'DISCONNECTED');
  const h = await checkAndSave(r); const now = await queryOne(`SELECT * FROM wa_connections WHERE id = $1`, [r.id]);
  const tpl = await queryOne(`SELECT COUNT(*) AS n, MAX(synced_at) AS at FROM whatsapp_templates WHERE org_id = $1 AND connection_id = $2`, [r.org_id, r.id]);
  const checks: { key: string; ok: boolean | null; label: string; detail: string }[] = [];
  const add = (key: string, okv: boolean | null, label: string, detail: string) => checks.push({ key, ok: okv, label, detail });
  add('token', !!h?.ok, 'Token and number', h?.ok ? 'Meta accepted the token and found the number.' : `Not working: ${h?.error ?? 'the token could not be read'}. Paste a new system-user token.`);
  if (r.provider === 'meta' && h?.ok) {
    add('name', now.name_status ? now.name_status === 'APPROVED' : null, 'Display name', now.name_status ? `Meta says ${now.name_status.toLowerCase().replace(/_/g, ' ')}.` : 'Meta did not say.');
    add('quality', now.quality_rating ? now.quality_rating === 'GREEN' : null, 'Quality rating', now.quality_rating ? `${now.quality_rating}${now.quality_rating === 'GREEN' ? '' : ': fewer marketing messages and better targeting help it recover.'}` : 'Not rated yet.');
    add('tier', now.messaging_tier ? true : null, 'Messaging limit', now.messaging_tier ? `${String(now.messaging_tier).replace('TIER_', '')} people a day can be messaged first.` : 'Not reported.');
    add('expiry', now.token_expires_at ? new Date(now.token_expires_at).getTime() > Date.now() + 7 * 86400_000 : true, 'Token expiry', now.token_expires_at ? `Expires ${new Date(now.token_expires_at).toISOString().slice(0, 10)}.` : 'Does not expire (or Meta did not say).');
    add('subscribed', h.webhook_subscribed, 'Webhooks subscribed', h.webhook_subscribed === null ? 'Could not check.' : h.webhook_subscribed ? 'Meta sends messages and statuses for this account.' : 'Not subscribed: use "Subscribe webhooks".');
  }
  add('webhook', now.last_webhook_at ? new Date(now.last_webhook_at).getTime() > Date.now() - 7 * 86400_000 : null, 'Webhook traffic', now.last_webhook_at ? `Last event ${new Date(now.last_webhook_at).toISOString().replace('T', ' ').slice(0, 16)} UTC.` : 'Nothing received yet. Send a message to the number to test.');
  add('templates', Number(tpl?.n) > 0, 'Templates', Number(tpl?.n) ? `${tpl.n} synced.` : 'None synced yet: open Templates and press "Sync from Meta".');
  ok(res, { connection: shape({ ...now }, canManage(req)), checks });
}));

// ------------------------------------------------------------------ monitor: tokens about to expire, numbers that stopped working
export async function runConnectionMonitorOnce() {
  const rows = await query(`SELECT * FROM wa_connections WHERE status <> 'disconnected' AND provider = 'meta' AND (last_check_at IS NULL OR last_check_at < DATE_SUB(NOW(3), INTERVAL 6 HOUR)) LIMIT 50`) as ConnRow[];
  let warned = 0;
  for (const r of rows) {
    const before = r.status; const h = await checkAndSave(r); const now = await loadConn(r.id);
    const soon = now?.token_expires_at && new Date(now.token_expires_at as any).getTime() < Date.now() + 7 * 86400_000;
    if ((before !== 'error' && !h?.ok) || soon) {
      const admins = await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'engage:manage' WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL`, [r.org_id]);
      await tx((db) => notifyUsers(db, { orgId: r.org_id, userIds: admins.map((a: any) => a.id), kind: 'engage.number', title: h?.ok ? `WhatsApp token for ${r.label} expires soon` : `WhatsApp number ${r.label} stopped working`, body: h?.error ?? 'Open WhatsApp Engage → Numbers and enter a new token.', link: '/engage/numbers' })).catch(() => undefined);
      warned++;
    }
  }
  return { checked: rows.length, warned };
}
let timer: NodeJS.Timeout | null = null;
export function startEngageMonitor() {
  if (timer) return; void refreshConnCache();
  timer = setInterval(() => { runConnectionMonitorOnce().catch((e) => logger.warn({ err: e }, 'connection monitor failed')); }, 30 * 60_000); timer.unref();
}
export function stopEngageMonitor() { if (timer) clearInterval(timer); timer = null; }
