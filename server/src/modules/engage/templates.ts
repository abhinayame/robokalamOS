import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { normalizeMobile } from '../../lib/phone.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { limit } from '../../middleware/limits.js';
import { credsOf, type ConnRow } from './connections.js';
import { createTemplate, deleteTemplate, graph, listTemplates, sendRaw, type Creds, type MetaTemplate } from './providers.js';

/**
 * Phase 38: message templates. Sync pulls every template of a connected account from Meta (status, category, language, parts) into the
 * existing template list, so campaigns, sequences and the inbox can use them; create builds a template and submits it to Meta for approval;
 * approval / rejection arrives by webhook (and on the next sync). Only APPROVED templates are active for sending.
 */
const read = requirePerm('engage:read');
const manage = requireAnyPerm('engage:manage', 'engage:marketing');
export const tplRouter = Router();

const bodyText = (components: any[]) => String(components.find((c) => c.type === 'BODY')?.text ?? '');
const varCount = (text: string) => { const n = [...text.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])); return n.length ? Math.max(...n) : 0; };
async function connOf(orgId: string, id: string) {
  const r = await queryOne(`SELECT * FROM wa_connections WHERE id = $1 AND org_id = $2 AND status <> 'disconnected'`, [id, orgId]) as ConnRow | null;
  if (!r) throw notFound('WhatsApp number'); const c = credsOf(r); if (!c || r.provider !== 'meta') throw conflict('Templates are managed for connected Meta numbers.', 'NOT_SUPPORTED'); return c;
}

/** Insert or update the local copy of one Meta template. Returns 'added' | 'updated'. */
async function upsert(orgId: string, c: Creds, t: MetaTemplate, userId: string | null) {
  const text = bodyText(t.components); const vars = Array.from({ length: varCount(text) }, (_, i) => `Value ${i + 1}`);
  const status = t.status === 'APPROVED' ? 'active' : 'inactive';
  const have = await queryOne(`SELECT id, meta_status FROM whatsapp_templates WHERE org_id = $1 AND (meta_template_id = $2 OR (meta_template_id IS NULL AND aisensy_campaign_name = $3 AND COALESCE(language, $4) = $4)) LIMIT 1`, [orgId, t.id, t.name, t.language]);
  if (have) {
    await exec(`UPDATE whatsapp_templates SET meta_template_id = $2, connection_id = $3, language = $4, category = $5, components = $6, meta_status = $7, rejection_reason = $8, quality = $9, body_preview = $10, variable_names = $11, status = $12, aisensy_campaign_name = $13, synced_at = NOW(3) WHERE id = $1`,
      [have.id, t.id, c.id, t.language, t.category, JSON.stringify(t.components), t.status, t.rejected_reason, t.quality, text.slice(0, 2000), JSON.stringify(vars), status, t.name]);
    if (have.meta_status !== t.status) await tellTeam(orgId, t.id, t.status, t.rejected_reason);
    return 'updated';
  }
  let name = t.language === 'en' || t.language === 'en_US' ? t.name : `${t.name} (${t.language})`;
  if (await queryOne(`SELECT 1 FROM whatsapp_templates WHERE org_id = $1 AND name = $2`, [orgId, name])) name = `${name} · ${t.id.slice(-4)}`;
  await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status, created_by, connection_id, meta_template_id, language, category, components, meta_status, rejection_reason, quality, synced_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,NOW(3))`,
    [newId(), orgId, name.slice(0, 120), t.name, t.category.toLowerCase().slice(0, 40), text.slice(0, 2000), JSON.stringify(vars), status, userId, c.id, t.id, t.language, t.category, JSON.stringify(t.components), t.status, t.rejected_reason, t.quality]);
  return 'added';
}
// ------------------------------------------------------------------ status changes (webhook, sync) and the background sync
const NOTIFY: Record<string, string> = { APPROVED: 'approved by Meta ✅', REJECTED: 'rejected by Meta', PAUSED: 'paused by Meta (low quality)', DISABLED: 'disabled by Meta' };
/** Tell whoever submitted the template, and the organization's Engage managers, that Meta approved / rejected / paused it. */
async function tellTeam(orgId: string, metaId: string, metaStatus: string, reason: string | null) {
  const what = NOTIFY[metaStatus]; if (!what) return;
  const t = await queryOne(`SELECT aisensy_campaign_name AS name, language, created_by FROM whatsapp_templates WHERE org_id = $1 AND meta_template_id = $2`, [orgId, metaId]); if (!t) return;
  const managers = await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id
    WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND p.code IN ('engage:manage', 'engage:marketing')`, [orgId]);
  const ids = [...(t.created_by ? [t.created_by as string] : []), ...managers.map((m: any) => m.id as string)];
  if (!ids.length) return;
  await tx((db) => notifyUsers(db, { orgId, userIds: ids, kind: 'engage.template', title: `Template ${t.name} (${t.language}) was ${what}`,
    body: metaStatus === 'APPROVED' ? 'It can now be used in campaigns, workflows and the inbox.' : reason ? `Meta's reason: ${reason}` : 'Open WhatsApp Engage → Templates for details.', link: '/engage/templates' })).catch((e) => logger.warn({ err: e }, 'template notice not saved'));
}
/** Meta's `message_template_status_update` webhook. REINSTATED means approved again. Only APPROVED templates can be sent. */
export async function applyTemplateEvent(orgId: string, metaId: string, event: string, reason: string | null) {
  const st = event === 'REINSTATED' ? 'APPROVED' : event;
  const usable = st === 'APPROVED' ? 'active' : ['REJECTED', 'PAUSED', 'DISABLED', 'PENDING_DELETION', 'DELETED'].includes(st) ? 'inactive' : null;   // FLAGGED, IN_APPEAL…: leave as is
  const before = await queryOne(`SELECT meta_status FROM whatsapp_templates WHERE org_id = $1 AND meta_template_id = $2`, [orgId, metaId]); if (!before) return 0;
  const r: any = await exec(`UPDATE whatsapp_templates SET meta_status = $3, rejection_reason = $4, status = COALESCE($5, status), synced_at = NOW(3) WHERE org_id = $1 AND meta_template_id = $2`,
    [orgId, metaId, st.slice(0, 20), st === 'APPROVED' ? null : reason, usable]);
  if (before.meta_status !== st) await tellTeam(orgId, metaId, st, reason);
  return Number(r?.affectedRows ?? 0);
}
/** Meta's `template_category_update` webhook: Meta moved a template to another category (this changes its price). */
export async function applyCategoryEvent(orgId: string, metaId: string, category: string) {
  if (!['MARKETING', 'UTILITY', 'AUTHENTICATION'].includes(category)) return 0;
  const r: any = await exec(`UPDATE whatsapp_templates SET category = $3, use_case = LOWER($3), synced_at = NOW(3) WHERE org_id = $1 AND meta_template_id = $2`, [orgId, metaId, category]);
  return Number(r?.affectedRows ?? 0);
}
/**
 * Background sync, in case a webhook is missed or not set up: every pass re-reads Meta for numbers that have templates waiting for review
 * (at most every 10 minutes each), and does a full sync of every Meta number every 6 hours (this also picks up templates made in Meta's
 * WhatsApp Manager).
 */
const lastFull = new Map<string, number>();
export async function runTemplateSyncOnce() {
  const conns = await query(`SELECT c.*, EXISTS (SELECT 1 FROM whatsapp_templates t WHERE t.connection_id = c.id AND t.meta_status IN ('PENDING','IN_APPEAL') AND (t.synced_at IS NULL OR t.synced_at < DATE_SUB(NOW(3), INTERVAL 10 MINUTE))) AS waiting
    FROM wa_connections c WHERE c.provider = 'meta' AND c.status <> 'disconnected' AND c.token_enc IS NOT NULL AND c.waba_id IS NOT NULL LIMIT 200`) as (ConnRow & { waiting: number })[];
  let synced = 0;
  for (const r of conns) {
    const full = Date.now() - (lastFull.get(r.id) ?? 0) > 6 * 3600_000;
    if (!Number(r.waiting) && !full) continue;
    const c = credsOf(r); if (!c) continue;
    try { await syncTemplates(r.org_id, c, null); lastFull.set(r.id, Date.now()); synced++; }
    catch (e) { logger.warn({ err: e, connection: r.id }, 'template sync failed'); }
    if (synced >= 20) break;
  }
  return { synced };
}
export const resetTemplateSync = () => lastFull.clear();
let syncTimer: NodeJS.Timeout | null = null;
export function startTemplateSync() { if (!syncTimer) { syncTimer = setInterval(() => { void runTemplateSyncOnce().then(async () => (await import('../system/ops.js')).beat('templates')).catch((e) => logger.warn({ err: e }, 'template sync pass failed')); }, 5 * 60_000); syncTimer.unref?.(); } }
export function stopTemplateSync() { if (syncTimer) clearInterval(syncTimer); syncTimer = null; }

export async function syncTemplates(orgId: string, c: Creds, userId: string | null) {
  const r = await listTemplates(c); if (!r.ok) throw conflict(`Meta did not return the templates: ${r.error}`, 'META_REJECTED');
  let added = 0; let updated = 0;
  for (const t of r.items) (await upsert(orgId, c, t, userId)) === 'added' ? added++ : updated++;
  // templates deleted at Meta stop being usable here (kept for history: campaigns refer to them)
  const ids = r.items.map((t) => t.id); let gone = 0;
  if (ids.length) { const x: any = await exec(`UPDATE whatsapp_templates SET status = 'inactive', meta_status = 'DELETED' WHERE org_id = $1 AND connection_id = $2 AND meta_template_id IS NOT NULL AND meta_template_id NOT IN (${ids.map((_, i) => `$${i + 3}`).join(',')}) AND COALESCE(meta_status,'') <> 'DELETED'`, [orgId, c.id, ...ids]); gone = Number(x?.affectedRows ?? 0); }
  return { total: r.items.length, added, updated, removed: gone };
}

tplRouter.get('/templates', read, wrap(async (req, res) => {
  const rows = await query(`SELECT t.id, t.name, t.aisensy_campaign_name AS meta_name, t.use_case, t.body_preview, t.variable_names, t.status, t.connection_id, w.label AS number_label, t.meta_template_id, t.language, t.category, t.components, t.meta_status, t.rejection_reason, t.quality, t.synced_at, t.created_at,
      (SELECT COUNT(*) FROM whatsapp_recipients r JOIN whatsapp_campaigns c ON c.id = r.campaign_id WHERE c.template_id = t.id) AS sent_in_campaigns
    FROM whatsapp_templates t LEFT JOIN wa_connections w ON w.id = t.connection_id WHERE t.org_id = $1 ORDER BY (t.meta_status = 'DELETED'), t.name`, [orgIdOf(req)]);
  const j = (v: any, d: any) => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return d; } })() : v ?? d);
  ok(res, rows.map((r: any) => ({ ...r, variable_names: j(r.variable_names, []), components: j(r.components, null), sent_in_campaigns: Number(r.sent_in_campaigns ?? 0) })));
}));

tplRouter.post('/templates/sync', manage, limit('engage sync', 20), wrap(async (req, res) => {
  const b = parse(z.object({ connection_id: uuid }), req.body); const orgId = orgIdOf(req);
  const r = await syncTemplates(orgId, await connOf(orgId, b.connection_id), req.user!.id);
  await audit({ orgId, actor: req.user, action: 'engage.templates_synced', entityType: 'wa_connection', entityId: b.connection_id, next: r, req });
  ok(res, r);
}));

const btn = z.discriminatedUnion('type', [
  z.object({ type: z.literal('QUICK_REPLY'), text: z.string().trim().min(1).max(25) }),
  z.object({ type: z.literal('URL'), text: z.string().trim().min(1).max(25), url: z.string().trim().url().max(2000), example: z.string().trim().max(2000).optional() }),
  z.object({ type: z.literal('PHONE_NUMBER'), text: z.string().trim().min(1).max(25), phone_number: z.string().trim().min(8).max(20) }),
]);
const createBody = z.object({
  connection_id: uuid,
  name: z.string().trim().toLowerCase().min(1).max(512).regex(/^[a-z0-9_]+$/, 'Lowercase letters, digits and _ only (e.g. fee_reminder).'),
  language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'A language code such as en, en_US, hi or te.'),
  category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']),
  header: z.discriminatedUnion('format', [
    z.object({ format: z.literal('TEXT'), text: z.string().trim().min(1).max(60), example: z.string().trim().max(60).optional() }),
    z.object({ format: z.enum(['IMAGE', 'VIDEO', 'DOCUMENT']), sample_base64: z.string().max(7_000_000), mime: z.string().max(100) }),
  ]).nullable().optional(),
  body: z.string().trim().max(1024).default(''),
  /** AUTHENTICATION only: Meta writes the text itself ("<code> is your verification code."); the school picks these two things. */
  security_note: z.boolean().default(true),
  code_expiry_minutes: z.number().int().min(1).max(90).nullable().optional(),
  copy_button_text: z.string().trim().min(1).max(25).default('Copy code'),
  examples: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  footer: z.string().trim().max(60).nullable().optional(),
  buttons: z.array(btn).max(10).default([]),
}).refine((b) => b.category === 'AUTHENTICATION' || b.body.length > 0, { message: 'Write the message.', path: ['body'] });
/** Meta needs a sample of a media header uploaded first (Resumable Upload API, which needs the app id). */
async function uploadSample(c: Creds, data: Buffer, mime: string) {
  if (!env.META_APP_ID) throw badRequest('Photo, video and document headers need META_APP_ID set on the server (Meta uses it to take the sample file).');
  const s = await graph(c, 'POST', `${env.META_APP_ID}/uploads?file_length=${data.length}&file_type=${encodeURIComponent(mime)}`);
  if (!s.ok || !s.json?.id) throw conflict(`Meta did not accept the sample file: ${s.error}`, 'META_REJECTED');
  const res = await fetch(`${env.META_API_BASE}/${env.META_API_VERSION}/${String(s.json.id)}`, { method: 'POST', headers: { Authorization: `OAuth ${c.token}`, file_offset: '0' }, body: new Uint8Array(data), signal: AbortSignal.timeout(60_000) }).catch(() => null);
  const j: any = await res?.json().catch(() => null);
  if (!res?.ok || !j?.h) throw conflict('Meta did not accept the sample file.', 'META_REJECTED');
  return String(j.h);
}
/** Phase 45: a codes (OTP) template in Meta's fixed form — body with an optional security note, an optional expiry line, and a copy-code button. */
export function authComponents(b: Pick<z.infer<typeof createBody>, 'security_note' | 'code_expiry_minutes' | 'copy_button_text'>) {
  return [
    { type: 'BODY', add_security_recommendation: b.security_note },
    ...(b.code_expiry_minutes ? [{ type: 'FOOTER', code_expiration_minutes: b.code_expiry_minutes }] : []),
    { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: b.copy_button_text }] },
  ];
}
export async function buildComponents(c: Creds, b: z.infer<typeof createBody>) {
  const need = varCount(b.body);
  if (need && b.examples.length < need) throw badRequest(`Give a sample value for each of the ${need} variables ({{1}}…{{${need}}}): Meta needs them to review the template.`);
  const comps: any[] = [];
  if (b.header?.format === 'TEXT') comps.push({ type: 'HEADER', format: 'TEXT', text: b.header.text, ...(/\{\{1\}\}/.test(b.header.text) ? { example: { header_text: [b.header.example || 'Sample'] } } : {}) });
  else if (b.header) comps.push({ type: 'HEADER', format: b.header.format, example: { header_handle: [await uploadSample(c, Buffer.from(b.header.sample_base64, 'base64'), b.header.mime)] } });
  comps.push({ type: 'BODY', text: b.body, ...(need ? { example: { body_text: [b.examples.slice(0, need)] } } : {}) });
  if (b.footer) comps.push({ type: 'FOOTER', text: b.footer });
  if (b.buttons.length) comps.push({ type: 'BUTTONS', buttons: b.buttons.map((x) => x.type === 'URL' ? { type: 'URL', text: x.text, url: x.url, ...(/\{\{1\}\}/.test(x.url) ? { example: [x.example || x.url.replace('{{1}}', 'sample')] } : {}) } : x) });
  return comps;
}
tplRouter.post('/templates', manage, limit('engage template', 30), wrap(async (req, res) => {
  const b = parse(createBody, req.body); const orgId = orgIdOf(req);
  const c = await connOf(orgId, b.connection_id);
  const auth = b.category === 'AUTHENTICATION';
  const components = auth ? authComponents(b) : await buildComponents(c, b);
  const r = await createTemplate(c, { name: b.name, language: b.language, category: b.category, components });
  if (!r.ok || !r.json?.id) throw conflict(`Meta did not accept the template: ${r.error}`, 'META_REJECTED');
  // Our copy shows Meta's fixed wording until the next sync brings Meta's own text.
  const local = auth ? components.map((x: any) => x.type === 'BODY' ? { ...x, text: `{{1}} is your verification code.${b.security_note ? ' For your security, do not share this code.' : ''}` } : x.type === 'FOOTER' ? { ...x, text: `This code expires in ${b.code_expiry_minutes} minutes.` } : x) : components;
  const t: MetaTemplate = { id: String(r.json.id), name: b.name, language: b.language, status: String(r.json.status ?? 'PENDING'), category: String(r.json.category ?? b.category), components: local, quality: null, rejected_reason: null };
  await upsert(orgId, c, t, req.user!.id);
  await audit({ orgId, actor: req.user, action: 'engage.template_submitted', entityType: 'whatsapp_template', entityId: t.id, next: { name: b.name, language: b.language, category: b.category }, req });
  ok(res, { meta_template_id: t.id, status: t.status }, undefined, 201);
}));

tplRouter.delete('/templates/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const t = await queryOne(`SELECT id, connection_id, aisensy_campaign_name, meta_template_id FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!t) throw notFound('Template');
  if (t.meta_template_id && t.connection_id) {
    const c = await connOf(orgId, t.connection_id); const r = await deleteTemplate(c, t.aisensy_campaign_name);
    if (!r.ok && r.status !== 404) throw conflict(`Meta did not delete it: ${r.error}`, 'META_REJECTED');
  }
  await exec(`UPDATE whatsapp_templates SET status = 'inactive', meta_status = IF(meta_template_id IS NULL, meta_status, 'DELETED') WHERE id = $1`, [t.id]);
  await audit({ orgId, actor: req.user, action: 'engage.template_deleted', entityType: 'whatsapp_template', entityId: t.id, req });
  ok(res, { deleted: true });
}));

/** Send one approved template to a number (a test, or a one-off), from the template's own number. Checks opt-out first. */
tplRouter.post('/templates/:id/send', manage, limit('engage send', 60), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const b = parse(z.object({ to: z.string().trim().min(8).max(20), params: z.array(z.string().trim().min(1).max(1000)).max(20).default([]) }), req.body);
  const to = normalizeMobile(b.to); if (!to) throw badRequest('Enter a valid mobile number with the country code.');
  const t = await queryOne(`SELECT * FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!t) throw notFound('Template');
  if (t.status !== 'active') throw conflict('Only approved templates can be sent.', 'NOT_APPROVED');
  if (!t.connection_id) throw conflict('This template is not linked to a connected number. Use it from Communication.', 'NO_NUMBER');
  const need = (typeof t.variable_names === 'string' ? JSON.parse(t.variable_names || '[]') : t.variable_names ?? []).length;
  if (b.params.length !== need) throw badRequest(`This template needs ${need} value${need === 1 ? '' : 's'}.`);
  if (await queryOne(`SELECT 1 FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, to])) throw conflict('This number has opted out of WhatsApp messages.', 'OPTED_OUT');
  const c = await connOf(orgId, t.connection_id);
  const r = await sendRaw(c, to, { type: 'template', template: { name: t.aisensy_campaign_name, language: { code: t.language ?? 'en' }, ...(b.params.length ? { components: [{ type: 'body', parameters: b.params.map((p) => ({ type: 'text', text: p.replace(/[\r\n\t]+/g, ' ') })) }] } : {}) } });
  const { logOut } = await import('../bots/runtime.js');
  await logOut(to, { type: 'text', text: `[template: ${t.name}] ${b.params.join(' · ')}` }, { orgId, userId: req.user!.id, result: r });
  if (!r.ok) throw conflict(`WhatsApp did not accept it: ${r.message}`, 'SEND_FAILED');
  ok(res, { sent: true, message_id: r.providerId });
}));
