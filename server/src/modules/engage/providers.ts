import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

/**
 * Phase 38: the provider layer. Each connected number is reached through an adapter with the same calls; what a provider cannot do is declared
 * in its capabilities so the UI hides it instead of failing. Meta's WhatsApp Cloud API is the primary adapter; AiSensy sends approved
 * templates only. Tests point META_API_BASE at a stand-in server.
 */
export type ProviderName = 'meta' | 'aisensy';
export interface Creds { id: string; orgId: string; provider: ProviderName; phoneNumberId: string | null; wabaId: string | null; token: string }
export interface Caps { session: boolean; templatesApi: boolean; health: boolean; media: boolean }
export const CAPS: Record<ProviderName, Caps> = {
  meta: { session: true, templatesApi: true, health: true, media: true },
  aisensy: { session: false, templatesApi: false, health: false, media: false },
};
export type Result = { ok: true; providerId: string | null; via?: string } | { ok: false; retriable: boolean; code: string; message: string; via?: string };

const base = () => `${env.META_API_BASE}/${env.META_API_VERSION}`;
const redact = (s: string, c: Creds) => s.split(c.token).join('[redacted]').slice(0, 300);
const RETRY = [4, 80007, 130429, 131016, 131048, 131056];

/** One Graph API call with the connection's token. Never throws; never logs the token. */
export async function graph(c: Creds, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, timeoutMs = 15_000): Promise<{ ok: boolean; status: number; json: any; error: string | null; code: number | null }> {
  try {
    const res = await fetch(`${base()}/${path.replace(/^\//, '')}`, { method, headers: { Authorization: `Bearer ${c.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text().catch(() => ''); let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    const e = json?.error; return { ok: res.ok && !e, status: res.status, json, error: e ? redact(String(e.error_user_msg ?? e.error_data?.details ?? e.message ?? `HTTP ${res.status}`), c) : res.ok ? null : `HTTP ${res.status}`, code: e?.code != null ? Number(e.code) : null };
  } catch (e: any) { return { ok: false, status: 0, json: null, error: e?.name === 'TimeoutError' ? 'Meta did not answer in time.' : redact(String(e?.message ?? 'Network error'), c), code: null }; }
}

/** Send any Cloud API message body ({type, text|template|image|interactive…}) from this number. */
export async function sendRaw(c: Creds, to: string, payload: Record<string, unknown>): Promise<Result> {
  if (c.provider === 'aisensy') return sendAisensy(c, to, payload);
  if (!c.phoneNumberId) return { ok: false, retriable: false, code: 'NOT_CONFIGURED', message: 'This number has no phone number id.', via: c.id };
  const r = await graph(c, 'POST', `${c.phoneNumberId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to: to.replace(/^\+/, ''), ...payload });
  const id = r.json?.messages?.[0]?.id;
  if (r.ok && id) return { ok: true, providerId: String(id), via: c.id };
  const retriable = r.status === 0 || r.status === 429 || r.status >= 500 || (r.code != null && RETRY.includes(r.code));
  if (!retriable) logger.warn({ status: r.status, code: r.code, connection: c.id }, 'WhatsApp Cloud API rejected a message');
  return { ok: false, retriable, code: r.code != null ? `META_${r.code}` : `HTTP_${r.status}`, message: r.error ?? 'Not sent.', via: c.id };
}

/** AiSensy (per-organization API key): approved templates only, addressed by AiSensy campaign name. */
async function sendAisensy(c: Creds, to: string, payload: Record<string, unknown>): Promise<Result> {
  const t: any = payload.template; if (payload.type !== 'template' || !t?.name) return { ok: false, retriable: false, code: 'NOT_SUPPORTED', message: 'AiSensy numbers can only send approved templates.', via: c.id };
  const params = (t.components ?? []).find((x: any) => x.type === 'body')?.parameters?.map((p: any) => String(p.text ?? '')) ?? [];
  try {
    const res = await fetch(new URL(env.AISENSY_CAMPAIGN_PATH, env.AISENSY_BASE_URL), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey: c.token, campaignName: t.name, destination: to.replace(/^\+/, ''), userName: 'Customer', source: 'robokalam-engage', templateParams: params }), signal: AbortSignal.timeout(15_000) });
    const j: any = await res.json().catch(() => null);
    if (res.ok && j?.success !== false) return { ok: true, providerId: j?.submitted_message_id ?? j?.messageId ?? null, via: c.id };
    return { ok: false, retriable: res.status >= 500 || res.status === 429, code: `HTTP_${res.status}`, message: redact(String(j?.message ?? j?.error ?? `HTTP ${res.status}`), c), via: c.id };
  } catch (e: any) { return { ok: false, retriable: true, code: 'NETWORK', message: redact(String(e?.message ?? 'Network error'), c), via: c.id }; }
}

export interface Health { ok: boolean; error: string | null; display_phone: string | null; verified_name: string | null; quality_rating: string | null; messaging_tier: string | null; name_status: string | null; verification: string | null; token_expires_at: Date | null; webhook_subscribed: boolean | null }
/** What Meta says about the number: display name and its approval, quality rating, messaging limit, and whether the token still works. */
export async function health(c: Creds): Promise<Health> {
  const empty: Health = { ok: false, error: null, display_phone: null, verified_name: null, quality_rating: null, messaging_tier: null, name_status: null, verification: null, token_expires_at: null, webhook_subscribed: null };
  if (c.provider !== 'meta') return { ...empty, ok: true };
  if (!c.phoneNumberId) return { ...empty, error: 'Phone number id is missing.' };
  const p = await graph(c, 'GET', `${c.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,name_status,code_verification_status`);
  if (!p.ok) return { ...empty, error: p.error ?? 'Meta refused the token or the number id.' };
  const out: Health = { ...empty, ok: true, display_phone: p.json?.display_phone_number ?? null, verified_name: p.json?.verified_name ?? null, quality_rating: p.json?.quality_rating ?? null, messaging_tier: p.json?.messaging_limit_tier ?? null, name_status: p.json?.name_status ?? null, verification: p.json?.code_verification_status ?? null };
  const d = await graph(c, 'GET', `debug_token?input_token=${encodeURIComponent(c.token)}`);          // works for system-user tokens; optional
  const exp = Number(d.json?.data?.expires_at); if (d.ok && exp > 0) out.token_expires_at = new Date(exp * 1000);
  if (c.wabaId) { const s = await graph(c, 'GET', `${c.wabaId}/subscribed_apps`); if (s.ok) out.webhook_subscribed = Array.isArray(s.json?.data) && s.json.data.length > 0; }
  return out;
}
/** Subscribe the app that owns the token to this account's webhooks (messages and statuses start arriving). */
export const subscribeWebhooks = (c: Creds) => graph(c, 'POST', `${c.wabaId}/subscribed_apps`);

export interface MetaTemplate { id: string; name: string; language: string; status: string; category: string; components: any[]; quality: string | null; rejected_reason: string | null }
/** All templates of the account (follows paging, at most 20 pages). */
export async function listTemplates(c: Creds): Promise<{ ok: boolean; error: string | null; items: MetaTemplate[] }> {
  if (!c.wabaId) return { ok: false, error: 'The WhatsApp Business Account id is missing.', items: [] };
  const items: MetaTemplate[] = []; let after: string | null = null;
  for (let i = 0; i < 20; i++) {
    const r = await graph(c, 'GET', `${c.wabaId}/message_templates?fields=id,name,language,status,category,components,quality_score,rejected_reason&limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`);
    if (!r.ok) return { ok: false, error: r.error, items };
    for (const t of Array.isArray(r.json?.data) ? r.json.data : []) items.push({ id: String(t.id), name: String(t.name), language: String(t.language ?? 'en'), status: String(t.status ?? 'PENDING'), category: String(t.category ?? 'UTILITY'), components: Array.isArray(t.components) ? t.components : [], quality: t.quality_score?.score ?? null, rejected_reason: t.rejected_reason && t.rejected_reason !== 'NONE' ? String(t.rejected_reason) : null });
    after = r.json?.paging?.next ? r.json?.paging?.cursors?.after ?? null : null; if (!after) break;
  }
  return { ok: true, error: null, items };
}
export const createTemplate = (c: Creds, body: unknown) => graph(c, 'POST', `${c.wabaId}/message_templates`, body);
export const deleteTemplate = (c: Creds, name: string) => graph(c, 'DELETE', `${c.wabaId}/message_templates?name=${encodeURIComponent(name)}`);

/** Phase 39: upload a file to Meta for this number (returns a media id to send). Files go to Meta only; nothing is made public. */
export async function uploadMedia(c: Creds, data: Buffer, mime: string, fileName: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (c.provider !== 'meta' || !c.phoneNumberId) return { ok: false, error: 'This number cannot send files.' };
  try {
    const form = new FormData(); form.append('messaging_product', 'whatsapp'); form.append('type', mime);
    form.append('file', new Blob([new Uint8Array(data)], { type: mime }), fileName);
    const res = await fetch(`${base()}/${c.phoneNumberId}/media`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}` }, body: form, signal: AbortSignal.timeout(60_000) });
    const j: any = await res.json().catch(() => null);
    if (res.ok && j?.id) return { ok: true, id: String(j.id) };
    return { ok: false, error: redact(String(j?.error?.error_user_msg ?? j?.error?.message ?? `HTTP ${res.status}`), c) };
  } catch (e: any) { return { ok: false, error: e?.name === 'TimeoutError' ? 'Meta did not answer in time.' : redact(String(e?.message ?? 'Network error'), c) }; }
}
