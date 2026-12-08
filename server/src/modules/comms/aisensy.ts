import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { normalizeMobile } from '../../lib/phone.js';

/**
 * AiSensy WhatsApp, backend only. The API key is read from the environment, sent only to AiSensy,
 * and never logged, returned, or stored.
 */
export interface SendInput { destination: string; campaignName: string; userName: string; templateParams: string[]; language?: string | null;
  /** Phase 45: an AUTHENTICATION template's one-time code, also filled into its copy-code button. */
  codeButton?: string | null }
/** The body (and, for a one-time code, the copy-code button) of a template message. */
const templateComponents = (m: SendInput, fmt: (v: string) => string) => {
  const c: any[] = [];
  if (m.templateParams.length) c.push({ type: 'body', parameters: m.templateParams.map((t) => ({ type: 'text', text: fmt(t) })) });
  if (m.codeButton) c.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: m.codeButton }] });
  return c;
};
export type SendResult =
  | { ok: true; providerId: string | null; via?: string }
  | { ok: false; retriable: boolean; code: string; message: string; via?: string };

/**
 * Phase 38: an organization's own connected numbers (WhatsApp Engage). The engage module registers these hooks; when the current work belongs to
 * an organization with a connected number, messages go out from it. Otherwise the number configured on the server is used, as before.
 */
export interface ConnCreds { id: string; orgId: string; provider: 'meta' | 'aisensy'; phoneNumberId: string | null; wabaId: string | null; token: string }
interface ConnHooks { resolve: (to: string, session: boolean) => Promise<ConnCreds | null>; send: (c: ConnCreds, to: string, payload: Record<string, unknown>) => Promise<SendResult>; hasSession: () => boolean; hasAny: () => boolean }
let hooks: ConnHooks | null = null;
export const setConnectionHooks = (h: ConnHooks | null) => { hooks = h; };

export interface WhatsAppProvider { send(m: SendInput): Promise<SendResult> }

export const isMeta = () => env.WHATSAPP_PROVIDER === 'meta';
export const isConfigured = () => (isMeta() ? !!(env.META_WA_TOKEN && env.META_PHONE_NUMBER_ID) : !!env.AISENSY_API_KEY) || !!hooks?.hasAny();
export const isWebhookConfigured = () => (isMeta() ? !!(env.META_APP_SECRET && env.META_VERIFY_TOKEN) : !!env.AISENSY_WEBHOOK_SECRET);
export const senderNumberSet = () => (isMeta() ? !!env.META_PHONE_NUMBER_ID : !!env.AISENSY_WA_NUMBER);

/** AiSensy wants the number as digits with the country code (no +). Returns null when it is not a valid mobile. */
export function validateRecipient(phone: string | null | undefined): { e164: string; digits: string } | null {
  const e164 = normalizeMobile(phone);
  return e164 ? { e164, digits: e164.slice(1) } : null;
}

const redact = (s: string) => ([env.AISENSY_API_KEY, env.META_WA_TOKEN, env.META_APP_SECRET] as (string | undefined)[]).reduce<string>((t, k) => (k ? t.split(k).join('[redacted]') : t), s).slice(0, 300);

class AiSensyProvider implements WhatsAppProvider {
  async send(m: SendInput): Promise<SendResult> {
    if (!env.AISENSY_API_KEY) return { ok: false, retriable: false, code: 'NOT_CONFIGURED', message: 'WhatsApp is not configured.' };
    const body = { apiKey: env.AISENSY_API_KEY, campaignName: m.campaignName, destination: m.destination, userName: m.userName.slice(0, 100) || 'Learner', source: 'robokalam-learner-os', templateParams: m.templateParams };
    let res: Response;
    try {
      res = await fetch(new URL(env.AISENSY_CAMPAIGN_PATH, env.AISENSY_BASE_URL), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    } catch (e: any) {
      return { ok: false, retriable: true, code: e?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', message: redact(String(e?.message ?? 'Network error')) };
    }
    const text = await res.text().catch(() => '');
    let j: any = null; try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (res.ok && !(j && (j.success === false || j.success === 'false'))) {
      return { ok: true, providerId: String(j?.submitted_message_id ?? j?.messageId ?? j?.id ?? '') || null };
    }
    const message = redact(String(j?.message ?? j?.error ?? text ?? `HTTP ${res.status}`));
    // Rate limits and provider outages are worth retrying; a rejected number, template or key is not.
    const retriable = res.status === 429 || res.status >= 500;
    logger.warn({ status: res.status, retriable }, 'AiSensy rejected a message');
    return { ok: false, retriable, code: `HTTP_${res.status}`, message };
  }
}

/**
 * WhatsApp Cloud API (Meta) directly: no platform fee, free webhooks. The template name is the one approved in WhatsApp Manager
 * (stored in the same field as an AiSensy campaign name). The access token is read from the environment, sent only to Meta, never logged.
 */
const metaText = (v: string) => (v.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 1000) || '-');
export class MetaProvider implements WhatsAppProvider {
  async send(m: SendInput): Promise<SendResult> {
    if (!(env.META_WA_TOKEN && env.META_PHONE_NUMBER_ID)) return { ok: false, retriable: false, code: 'NOT_CONFIGURED', message: 'WhatsApp is not configured.' };
    const template: any = { name: m.campaignName, language: { code: m.language || env.META_TEMPLATE_LANGUAGE } };
    const comps = templateComponents(m, metaText); if (comps.length) template.components = comps;
    let res: Response;
    try {
      res = await fetch(`${env.META_API_BASE}/${env.META_API_VERSION}/${env.META_PHONE_NUMBER_ID}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.META_WA_TOKEN}` }, body: JSON.stringify({ messaging_product: 'whatsapp', to: m.destination, type: 'template', template }), signal: AbortSignal.timeout(15_000) });
    } catch (e: any) { return { ok: false, retriable: true, code: e?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', message: redact(String(e?.message ?? 'Network error')) }; }
    const text = await res.text().catch(() => '');
    let j: any = null; try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    const id = j?.messages?.[0]?.id;
    if (res.ok && id) return { ok: true, providerId: String(id) };
    const code = j?.error?.code;
    const message = redact(String(j?.error?.error_data?.details ?? j?.error?.message ?? text ?? `HTTP ${res.status}`));
    // 4 / 80007 / 130429 / 131048 / 131056 = rate limits; 131016 = temporary service problem. Everything else (bad number, template, token) is permanent.
    const retriable = res.status === 429 || res.status >= 500 || [4, 80007, 130429, 131016, 131048, 131056].includes(Number(code));
    logger.warn({ status: res.status, code, retriable }, 'WhatsApp Cloud API rejected a message');
    return { ok: false, retriable, code: code ? `META_${code}` : `HTTP_${res.status}`, message };
  }
}

/**
 * Phase 29: a free-form reply inside the 24-hour window that opens when a person messages us (Meta Cloud API only; AiSensy has no
 * equivalent here). Plain text, or a list of up to 10 choices. Tests swap the sender with setSessionSender.
 */
export type SessionMessage = { type: 'text'; text: string } | { type: 'list'; body: string; button: string; rows: { id: string; title: string; description?: string }[] } | { type: 'buttons'; body: string; buttons: { id: string; title: string }[] }
  | { type: 'media'; kind: 'image' | 'document' | 'video'; url: string; caption?: string; filename?: string }
  | { type: 'flow'; body: string; button: string; flow_id: string; token: string };
export const metaReady = () => isMeta() && !!(env.META_WA_TOKEN && env.META_PHONE_NUMBER_ID);
export const sessionPayload = (m: SessionMessage): Record<string, unknown> => m.type === 'text'
    ? { type: 'text', text: { body: m.text.slice(0, 4000), preview_url: true } }
    : m.type === 'media'
    ? { type: m.kind, [m.kind]: { link: m.url, ...(m.caption ? { caption: m.caption.slice(0, 1024) } : {}), ...(m.kind === 'document' && m.filename ? { filename: m.filename.slice(0, 120) } : {}) } }
    : m.type === 'flow'                                                   // Phase 33: a native WhatsApp form (Meta "Flow")
    ? { type: 'interactive', interactive: { type: 'flow', body: { text: m.body.slice(0, 1024) }, action: { name: 'flow', parameters: { flow_message_version: '3', flow_token: m.token, flow_id: m.flow_id, flow_cta: m.button.slice(0, 20), flow_action: 'navigate', flow_action_payload: { screen: 'FORM' } } } } }
    : m.type === 'buttons'
    ? { type: 'interactive', interactive: { type: 'button', body: { text: m.body.slice(0, 1024) }, action: { buttons: m.buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) } })) } } }
    : { type: 'interactive', interactive: { type: 'list', body: { text: m.body.slice(0, 1000) }, action: { button: m.button.slice(0, 20), sections: [{ title: 'Choose one', rows: m.rows.slice(0, 10).map((r) => ({ id: r.id.slice(0, 200), title: r.title.slice(0, 24), ...(r.description ? { description: r.description.slice(0, 72) } : {}) })) }] } } };
const metaSession = async (to: string, m: SessionMessage): Promise<SendResult> => {
  if (!metaReady()) return { ok: false, retriable: false, code: 'NOT_CONFIGURED', message: 'Replies need the WhatsApp Cloud API.' };
  const payload = sessionPayload(m);
  try {
    const res = await fetch(`${env.META_API_BASE}/${env.META_API_VERSION}/${env.META_PHONE_NUMBER_ID}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.META_WA_TOKEN}` }, body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: to.replace(/\D/g, ''), ...payload }), signal: AbortSignal.timeout(15_000) });
    const j: any = await res.json().catch(() => null);
    if (res.ok && j?.messages?.[0]?.id) return { ok: true, providerId: String(j.messages[0].id) };
    return { ok: false, retriable: res.status >= 500, code: j?.error?.code ? `META_${j.error.code}` : `HTTP_${res.status}`, message: redact(String(j?.error?.message ?? `HTTP ${res.status}`)) };
  } catch (e: any) { return { ok: false, retriable: true, code: 'NETWORK', message: redact(String(e?.message ?? 'Network error')) }; }
};
let sessionSender: (to: string, m: SessionMessage) => Promise<SendResult> = metaSession;
export async function sendSessionMessage(to: string, m: SessionMessage): Promise<SendResult> {
  if (sessionSender === metaSession && hooks) { const c = await hooks.resolve(to, true); if (c) return hooks.send(c, to, sessionPayload(m)); }
  return sessionSender(to, m);
}
export const sessionReplies = () => metaReady() || sessionSender !== metaSession || !!hooks?.hasSession();
/** Tests inject a fake; production never calls this. */
export function setSessionSender(f: ((to: string, m: SessionMessage) => Promise<SendResult>) | null) { sessionSender = f ?? metaSession; }

const serverProvider = (): WhatsAppProvider => (isMeta() ? new MetaProvider() : new AiSensyProvider());
/** Phase 38: templates go out from the organization's own number when it has one (in the template's language), else the server's. */
class RoutingProvider implements WhatsAppProvider {
  private fallback = serverProvider();
  async send(m: SendInput): Promise<SendResult> {
    const c = hooks ? await hooks.resolve(m.destination, false) : null;
    if (!c) return this.fallback.send(m);
    const template: any = { name: m.campaignName, language: { code: m.language || env.META_TEMPLATE_LANGUAGE } };
    const comps = templateComponents(m, metaText); if (comps.length) template.components = comps;
    return hooks!.send(c, m.destination, { type: 'template', template });
  }
}
const builtIn = (): WhatsAppProvider => new RoutingProvider();
let provider: WhatsAppProvider = builtIn();
export const getProvider = () => provider;
/** Tests inject a fake; production never calls this. */
export function setProvider(p: WhatsAppProvider | null) { provider = p ?? builtIn(); }

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function sendTemplateMessage(m: SendInput, p: WhatsAppProvider = provider) { return p.send(m); }

/** Many messages, never in one request: one HTTP call each, paced to the configured rate. */
export async function sendBulkTemplateMessages(items: (SendInput & { key: string })[], opts: { perSecond?: number; p?: WhatsAppProvider } = {}) {
  const gap = 1000 / (opts.perSecond ?? env.WHATSAPP_RATE_PER_SECOND);
  const out: { key: string; result: SendResult }[] = [];
  for (const it of items) { const t = Date.now(); out.push({ key: it.key, result: await sendTemplateMessage(it, opts.p) }); const left = gap - (Date.now() - t); if (left > 0) await sleep(left); }
  return out;
}

// ------------------------------------------------------------------ webhook parsing
export type DeliveryStatus = 'sent' | 'delivered' | 'read' | 'failed';
export interface ParsedEvent { eventKey: string | null; providerId: string | null; status: DeliveryStatus | null; error: string | null }

const pick = (o: any, paths: string[]): unknown => { for (const p of paths) { let v = o; for (const k of p.split('.')) v = v?.[k]; if (v !== undefined && v !== null && v !== '') return v; } return undefined; };
const mapStatus = (raw: unknown): DeliveryStatus | null => {
  const s = String(raw ?? '').toLowerCase();
  if (!s) return null;
  if (/(fail|undeliver|reject|error)/.test(s)) return 'failed';
  if (/read|seen/.test(s)) return 'read';
  if (/deliver/.test(s)) return 'delivered';
  if (/sent|submitted|accepted/.test(s)) return 'sent';
  return null;
};

/**
 * Reads a delivery-status event. The field names AiSensy uses can differ by account/version, so several
 * common spellings are accepted; anything unrecognised is stored as ignored (never guessed).
 */
export function parseWebhook(body: any): ParsedEvent[] {
  const items: any[] = Array.isArray(body) ? body : Array.isArray(body?.events) ? body.events : [body];
  return items.filter((x) => x && typeof x === 'object').map((x) => {
    const providerId = pick(x, ['data.message.id', 'data.messageId', 'data.id', 'message.id', 'messageId', 'message_id', 'submitted_message_id', 'whatsappMessageId', 'id']);
    const status = mapStatus(pick(x, ['data.message.status', 'data.status', 'data.delivery_status', 'message.status', 'status', 'delivery_status', 'deliveryStatus', 'topic']));
    const error = pick(x, ['data.message.error', 'data.error.message', 'data.error', 'error.message', 'error', 'reason', 'failure_reason']);
    const eventKey = pick(x, ['event_id', 'eventId', 'webhook_id']);
    return { eventKey: eventKey ? String(eventKey) : null, providerId: providerId ? String(providerId) : null, status, error: error ? redact(typeof error === 'string' ? error : JSON.stringify(error)).slice(0, 500) : null };
  });
}

/** Meta's delivery callbacks: entry[].changes[].value.statuses[]. Incoming customer messages are ignored. */
export function parseMetaWebhook(body: any): ParsedEvent[] {
  const out: ParsedEvent[] = [];
  for (const e of Array.isArray(body?.entry) ? body.entry : []) for (const c of Array.isArray(e?.changes) ? e.changes : []) for (const st of Array.isArray(c?.value?.statuses) ? c.value.statuses : []) {
    const status = mapStatus(st?.status); const id = st?.id ? String(st.id) : null;
    const err = st?.errors?.[0]; const error = err ? redact(`${err.code ?? ''} ${err.title ?? ''} ${err.error_data?.details ?? err.message ?? ''}`.trim()).slice(0, 500) : null;
    out.push({ eventKey: id && status ? `meta:${id}:${status}` : null, providerId: id, status, error });
  }
  return out;
}
