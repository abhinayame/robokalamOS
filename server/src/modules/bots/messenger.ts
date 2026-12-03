import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import type { SendResult, SessionMessage } from '../comms/aisensy.js';

/**
 * Phase 32: Instagram and Facebook Page messages (Meta Messenger Platform). People are stored as "ig:<id>" or "fb:<id>".
 * Replies go through the Page access token (META_PAGE_TOKEN), which is read from the environment, sent only to Meta, never logged.
 * Buttons and lists become quick replies (up to 13, 20 characters each). Tests swap the sender with setMessengerSender.
 */
export const isSocial = (who: string) => who.startsWith('ig:') || who.startsWith('fb:');
export const channelOf = (who: string): 'instagram' | 'facebook' | 'whatsapp' => (who.startsWith('ig:') ? 'instagram' : who.startsWith('fb:') ? 'facebook' : 'whatsapp');
export const messengerConfigured = () => !!env.META_PAGE_TOKEN || sender !== real;

function payload(m: SessionMessage) {
  if (m.type === 'text') return { text: m.text.slice(0, 2000) };
  if (m.type === 'flow') return { text: m.body.slice(0, 2000) };            // forms are WhatsApp only (the engine asks field by field elsewhere)
  if (m.type === 'media') return { attachment: { type: m.kind === 'document' ? 'file' : m.kind, payload: { url: m.url, is_reusable: true } } };
  const opts = m.type === 'buttons' ? m.buttons.map((b) => ({ id: b.id, title: b.title })) : m.rows.map((r) => ({ id: r.id, title: r.title }));
  return { text: m.body.slice(0, 2000), quick_replies: opts.slice(0, 13).map((o) => ({ content_type: 'text', title: o.title.slice(0, 20), payload: o.id.slice(0, 1000) })) };
}
const real = async (who: string, m: SessionMessage): Promise<SendResult> => {
  if (!env.META_PAGE_TOKEN) return { ok: false, retriable: false, code: 'NOT_CONFIGURED', message: 'Instagram / Facebook replies need META_PAGE_TOKEN.' };
  const id = who.slice(3);
  try {
    const res = await fetch(`${env.META_API_BASE}/${env.META_API_VERSION}/me/messages?access_token=${encodeURIComponent(env.META_PAGE_TOKEN)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id }, messaging_type: 'RESPONSE', message: payload(m) }), signal: AbortSignal.timeout(15_000) });
    const j: any = await res.json().catch(() => null);
    if (res.ok && j?.message_id) {
      // a caption cannot ride along with an attachment: send it as its own message
      if (m.type === 'media' && m.caption) await real(who, { type: 'text', text: m.caption });
      return { ok: true, providerId: String(j.message_id) };
    }
    logger.warn({ status: res.status, code: j?.error?.code }, 'Messenger rejected a message');
    return { ok: false, retriable: res.status >= 500, code: j?.error?.code ? `META_${j.error.code}` : `HTTP_${res.status}`, message: String(j?.error?.message ?? `HTTP ${res.status}`).replace(env.META_PAGE_TOKEN, '[redacted]').slice(0, 300) };
  } catch (e: any) { return { ok: false, retriable: true, code: 'NETWORK', message: String(e?.message ?? 'Network error').slice(0, 200) }; }
};
let sender: (who: string, m: SessionMessage) => Promise<SendResult> = real;
export const sendMessenger = (who: string, m: SessionMessage) => sender(who, m);
/** Tests inject a fake; production never calls this. */
export function setMessengerSender(f: ((who: string, m: SessionMessage) => Promise<SendResult>) | null) { sender = f ?? real; }

export interface SocialMessage { who: string; mid: string; text: string; replyId: string | null }
/** Meta webhook for a Page or Instagram account: entry[].messaging[] with sender.id and message.{mid,text,quick_reply}. Echoes are ignored. */
export function parseSocial(body: any): SocialMessage[] {
  const prefix = body?.object === 'instagram' ? 'ig:' : body?.object === 'page' ? 'fb:' : null; if (!prefix) return [];
  const out: SocialMessage[] = [];
  for (const e of Array.isArray(body?.entry) ? body.entry : []) for (const ev of Array.isArray(e?.messaging) ? e.messaging : []) {
    const m = ev?.message; const sid = ev?.sender?.id;
    if (!m || m.is_echo || !sid || !/^\d{5,30}$/.test(String(sid))) continue;
    out.push({ who: `${prefix}${sid}`, mid: String(m.mid ?? `${sid}:${ev.timestamp}`), text: String(m.text ?? (m.attachments ? '[media]' : '')).slice(0, 4000), replyId: m.quick_reply?.payload ? String(m.quick_reply.payload) : null });
  }
  return out;
}
