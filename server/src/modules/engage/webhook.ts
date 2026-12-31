import crypto from 'node:crypto';
import { Router } from 'express';
import { env } from '../../config/env.js';
import { exec, query, queryOne } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { processWebhook } from '../comms/delivery.js';
import { parseMetaInbound, processInbound } from '../comms/inbound.js';
import { connByPhoneId, loadConn, type ConnRow } from './connections.js';
import { open } from './secrets.js';
import { publish } from './events.js';
import { applyCampaignStatus } from './campaigns.js';
import { applyCategoryEvent, applyTemplateEvent } from './templates.js';
import { recordBilling } from './revamp.js';

/**
 * Phase 38: everything Meta sends about WhatsApp, routed to the organization that owns the number:
 * - messages: the phone number id in the event picks the connection (its organization handles the chat, replies go out from it);
 * - statuses: sent / delivered / read / failed for chat messages (and campaigns, as before), never moving backwards;
 * - template status and number quality changes keep the local copies current.
 * Each connection also has its own webhook URL (/api/webhooks/meta/c/:id) for organizations that use their own Meta app: signatures are then
 * checked with that app's secret.
 */
const RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3 };
export async function applyStatus(providerId: string, status: string, at: Date | null, error: string | null) {
  if (!providerId || !(status in RANK || status === 'failed')) return 0;
  const when = at ?? new Date();
  const r: any = status === 'failed'
    ? await exec(`UPDATE wa_conversation SET status = 'failed', status_at = $2, error = $3 WHERE provider_message_id = $1 AND direction = 'out' AND (status IS NULL OR status <> 'read')`, [providerId, when, error])
    : await exec(`UPDATE wa_conversation SET status = $2, status_at = $3, delivered_at = IF($2 IN ('delivered','read'), COALESCE(delivered_at, $3), delivered_at), read_at = IF($2 = 'read', COALESCE(read_at, $3), read_at)
        WHERE provider_message_id = $1 AND direction = 'out' AND (status IS NULL OR status = 'failed' OR FIELD(status, 'queued','sent','delivered','read') < FIELD($2, 'queued','sent','delivered','read'))`, [providerId, status, when]);
  const n = Number(r?.affectedRows ?? 0);
  await applyCampaignStatus(providerId, status, when, error).catch(() => 0);   // Phase 40: campaign recipients
  if (n) { const m = await queryOne(`SELECT org_id, phone FROM wa_conversation WHERE provider_message_id = $1 AND direction = 'out' LIMIT 1`, [providerId]).catch(() => null); if (m) publish(m.org_id, { type: 'status', phone: m.phone, detail: status }); }
  return n;
}

export async function handleMetaBody(body: any, fixed: ConnRow | null) {
  const out = { statuses: 0, templates: 0, quality: 0, misrouted: 0 };
  const inbound: ReturnType<typeof parseMetaInbound> = []; const seen = new Set<string>();
  for (const e of Array.isArray(body?.entry) ? body.entry : []) for (const c of Array.isArray(e?.changes) ? e.changes : []) {
    const v = c?.value ?? {}; const field = String(c?.field ?? 'messages');
    if (field === 'messages') {
      const pnid = v.metadata?.phone_number_id ? String(v.metadata.phone_number_id) : null;
      if (fixed && pnid && fixed.phone_number_id && pnid !== fixed.phone_number_id) { out.misrouted++; continue; }   // a connection's URL only carries its own number
      const conn = fixed ?? (pnid ? await connByPhoneId(pnid) : null);
      if (conn) seen.add(conn.id);
      for (const st of Array.isArray(v.statuses) ? v.statuses : []) {
        const err = st?.errors?.[0]; const ts = Number(st?.timestamp);
        out.statuses += await applyStatus(String(st?.id ?? ''), String(st?.status ?? ''), ts > 0 ? new Date(ts * 1000) : null, err ? `${err.code ?? ''} ${err.title ?? err.message ?? ''}`.trim().slice(0, 300) : null);
        if (st?.pricing) await recordBilling(conn?.org_id ?? null, String(st?.id ?? ''), st).catch((e) => logger.warn({ err: e }, 'billing record failed'));   // Phase 62: usage & spend
      }
      for (const m of parseMetaInbound({ entry: [{ changes: [c] }] })) inbound.push(conn ? { ...m, orgId: conn.org_id, connectionId: conn.id } : m);
    } else if (field === 'message_template_status_update') {
      const wabaConn = fixed ?? (await query(`SELECT * FROM wa_connections WHERE waba_id = $1 AND status <> 'disconnected' LIMIT 1`, [String(e?.id ?? '')]))[0] as ConnRow | undefined;
      if (!wabaConn || !v.message_template_id) continue;
      out.templates += await applyTemplateEvent(wabaConn.org_id, String(v.message_template_id), String(v.event ?? '').toUpperCase(), v.reason && v.reason !== 'NONE' ? String(v.reason).slice(0, 300) : null);
    } else if (field === 'template_category_update') {
      const wabaConn = fixed ?? (await query(`SELECT * FROM wa_connections WHERE waba_id = $1 AND status <> 'disconnected' LIMIT 1`, [String(e?.id ?? '')]))[0] as ConnRow | undefined;
      if (!wabaConn || !v.message_template_id) continue;
      out.templates += await applyCategoryEvent(wabaConn.org_id, String(v.message_template_id), String(v.new_category ?? v.correct_category ?? '').toUpperCase());
    } else if (field === 'phone_number_quality_update') {
      const r: any = await exec(`UPDATE wa_connections SET messaging_tier = COALESCE($3, messaging_tier), last_check_at = last_check_at WHERE waba_id = $1 AND REPLACE(REPLACE(display_phone, ' ', ''), '+', '') LIKE CONCAT('%', $2) AND status <> 'disconnected'`,
        [String(e?.id ?? ''), String(v.display_phone_number ?? '').replace(/\D/g, '').slice(-10), v.current_limit ? String(v.current_limit).slice(0, 30) : null]);
      out.quality += Number(r?.affectedRows ?? 0);
    }
  }
  if (seen.size) await exec(`UPDATE wa_connections SET last_webhook_at = NOW(3) WHERE id IN (${[...seen].map((_, i) => `$${i + 1}`).join(',')})`, [...seen]);
  const campaigns = await processWebhook(body, 'meta');
  return { ...campaigns, engage: out, inbound: inbound.length ? await processInbound(inbound) : null };
}

const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const connWebhookRouter = Router();
connWebhookRouter.get('/meta/c/:id', limit('webhook', 60), async (req, res) => {
  const c = /^[0-9a-f-]{36}$/.test(String(req.params.id)) ? await loadConn(String(req.params.id)) : null;
  if (c?.verify_token && c.status !== 'disconnected' && req.query['hub.mode'] === 'subscribe' && same(String(req.query['hub.verify_token'] ?? ''), c.verify_token)) return void res.status(200).type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
  res.status(403).json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not allowed.' } });
});
connWebhookRouter.post('/meta/c/:id', limit('webhook', 600), async (req, res) => {
  const c = /^[0-9a-f-]{36}$/.test(String(req.params.id)) ? await loadConn(String(req.params.id)) : null;
  const secret = c && c.status !== 'disconnected' ? open(c.app_secret_enc) ?? env.META_APP_SECRET : null; const raw: Buffer | undefined = (req as any).rawBody;
  const want = secret && raw ? `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}` : null;
  if (!c || !want || !same(String(req.get('x-hub-signature-256') ?? ''), want)) return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found.' } });
  try { res.json({ ok: true, data: await handleMetaBody(req.body, c) }); }
  catch (e) { logger.error({ err: e }, 'connection webhook failed'); res.status(500).json({ ok: false, error: { code: 'INTERNAL', message: 'Could not process the event.' } }); }
});
