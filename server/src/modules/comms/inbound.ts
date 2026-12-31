import { createHash } from 'node:crypto';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { notifyUsers } from '../../lib/notify.js';
import { changeStatus } from '../crm/routes.js';
import { createFollowUp, logCrmActivity } from '../crm/service.js';
import { runWithCtx } from '../engage/context.js';
import { mediaText, placeholder, prepareMedia, type InboundMedia, type PreparedMedia } from '../bots/media.js';

export type Intent = 'stop' | 'start' | 'interested' | 'other';
export interface InboundMessage { providerId: string; phone: string; text: string; replyId?: string | null; name?: string | null; adRef?: { ctwa_clid?: string; ad_id?: string; headline?: string } | null; media?: InboundMedia | null; orgId?: string | null; connectionId?: string | null; teamOnly?: boolean }

/** Plain keywords only: a message is a STOP only when that is all it says, so "please don't stop the class" is never an opt-out. */
export function classify(text: string): Intent {
  const t = text.toLowerCase().replace(/[^a-zऀ-ॿ ]+/g, ' ').trim().replace(/\s+/g, ' ');
  if (/^(stop|stop all|unsubscribe|cancel|opt out|optout|do not message|dont message|remove me)$/.test(t)) return 'stop';
  if (/^(start|subscribe|opt in|optin|unstop)$/.test(t)) return 'start';
  if (/^(yes|y|interested|demo|info|details|offer|book|call me|callback|schedule|fees|price)$/.test(t)) return 'interested';
  return 'other';
}

interface Match { org_id: string; learner_id: string }
/** Everyone in any organization that this phone number belongs to: as the learner's own number, or as a parent's. */
async function who(e164: string, db: Db): Promise<Match[]> {
  return query(`SELECT l.org_id, l.id AS learner_id FROM learners l WHERE l.mobile = $1 AND l.deleted_at IS NULL
      UNION SELECT l.org_id, l.id FROM parents pa JOIN learner_parents lp ON lp.parent_id = pa.id JOIN learners l ON l.id = lp.learner_id AND l.deleted_at IS NULL WHERE pa.mobile = $1 AND pa.deleted_at IS NULL`, [e164], db) as Promise<Match[]>;
}

/**
 * Act on messages people send us. STOP / START change the opt-out list in every organization that knows the number; a keyword like YES or
 * DEMO from a lead is logged on the CRM record, moves the lead to "interested" and hands the counsellor a follow-up due now. Anything else
 * is logged on the lead (if there is one) and shown in the Replies tab. A repeat of the same provider message is ignored.
 */
export async function processInbound(messages: InboundMessage[]) {
  const out = { received: messages.length, duplicate: 0, opted_out: 0, opted_in: 0, lead_updates: 0, logged: 0, demo: 0, replied: 0 };
  for (const m of messages) {
    // Phase 38: a message that arrived on an organization's own number belongs to that organization only (replies go out from that number)
    if (m.orgId) await runWithCtx({ orgId: m.orgId, connectionId: m.connectionId ?? undefined }, () => one(m)); else await one(m);
  }
  return out;
  async function one(m: InboundMessage) {
    const digits = m.phone.replace(/\D/g, ''); if (digits.length < 10) { out.logged++; return; }
    const e164 = `+${digits}`; let intent = classify(m.text);
    // Phase 62: the organization's own opt-out / opt-in words (on its own number); STOP / START always keep their meaning
    if (intent === 'other' && m.orgId && !m.replyId) intent = (await (await import('../engage/revamp.js')).customIntent(m.orgId, m.text)) ?? intent; const key = `meta-in:${m.providerId}`.slice(0, 190);
    const fresh = await tx(async (db) => {
      try { await exec(`INSERT INTO webhook_events (provider, event_key, payload, outcome) VALUES ('meta',$1,$2,'inbound')`, [key, JSON.stringify({ phone: e164.replace(/\d(?=\d{4})/g, '•'), intent })], db); return true; }
      catch (e: any) { if (e?.errno === 1062) { out.duplicate++; return false; } throw e; }
    });
    if (!fresh) return;
    // Phase 37: photos / voice notes / documents are fetched (Meta keeps them only briefly); a voice note becomes text the bots can read
    let prepared: PreparedMedia | null = null;
    if (m.media) { prepared = await prepareMedia(m.media, m.connectionId ?? null); m.text = mediaText(m.media, prepared); }
    const mediaOnly = (!!m.media && !prepared?.transcript && !m.media.caption?.trim()) || !!m.teamOnly;   // locations, contacts, reactions and messages WhatsApp does not pass on: for the team too      // a photo with no words: for the team, not the bots
    // Phase 29: button taps ("We'll be there" / "Can't make it"), booking inside WhatsApp and AI answers. STOP / START always keep their meaning.
    if (intent !== 'stop' && intent !== 'start') {
      // Phase 51: a tap on the satisfaction survey buttons is recorded, not answered by the bots
      if (m.replyId?.startsWith('csat:') && await (await import('../engage/sendrules.js')).answerCsat(e164, m.replyId, m.orgId ?? null)) { out.replied++; return; }
      // Phase 59: "HR ..." from an employee's own opted-in number is staff self-service, not a parent or lead conversation
      if (!mediaOnly && await (await import('../hr/wa_self.js')).handleHrInbound({ phone: e164, text: m.text, orgId: m.orgId ?? null })) { out.replied++; return; }
      const demo = await (await import('../demo/chat.js')).handleDemoInbound({ phone: e164, text: m.text, replyId: m.replyId ?? null, name: m.name ?? null, adRef: m.adRef ?? null, media: prepared, mediaOnly, orgId: m.orgId ?? null });
      if (demo.replied) out.replied++;
      if (demo.handled) {
        out.demo++;
        // shown in Communication → Replies, so the team can see what the assistant handled
        if (demo.orgId) await exec(`INSERT IGNORE INTO whatsapp_inbound (id, org_id, phone, learner_id, provider_message_id, body, intent, outcome) VALUES ($1,$2,$3,NULL,$4,$5,$6,'assistant')`, [newId(), demo.orgId, e164, m.providerId, m.text.slice(0, 1000), intent]).catch(() => undefined);
        return;
      }
    }
    const replyTo: (readonly [string, 'stop' | 'start'])[] = [];
    await tx(async (db) => {
      const people = (await who(e164, db)).filter((p) => !m.orgId || p.org_id === m.orgId); const orgs = [...new Set(people.map((p) => p.org_id))];
      const body = m.text.slice(0, 1000);
      const log = async (orgId: string | null, learnerId: string | null, outcome: string) => exec(`INSERT INTO whatsapp_inbound (id, org_id, phone, learner_id, provider_message_id, body, intent, outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [newId(), orgId, e164, learnerId, m.providerId, body, intent, outcome], db);
      if (!people.length && m.orgId && (intent === 'stop' || intent === 'start')) { people.push({ org_id: m.orgId, learner_id: '' } as Match); orgs.push(m.orgId); }   // a contact of this number, not a learner
      if (!people.length) { await log(m.orgId ?? null, null, 'unknown_number'); out.logged++; return; }
      if (intent === 'stop') {
        for (const o of orgs) { await exec(`INSERT IGNORE INTO whatsapp_optouts (id, org_id, phone, reason) VALUES ($1,$2,$3,'Replied STOP on WhatsApp')`, [newId(), o, e164], db); await consent(db, o, e164, 'opt_out'); await log(o, null, 'opted_out'); }
        out.opted_out++; replyTo.push(...orgs.map((o) => [o, 'stop'] as const)); return;
      }
      if (intent === 'start') {
        for (const o of orgs) { await exec(`DELETE FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [o, e164], db); await consent(db, o, e164, 'opt_in'); await log(o, null, 'opted_in'); }
        out.opted_in++; replyTo.push(...orgs.map((o) => [o, 'start'] as const)); return;
      }
      // Only STOP and START apply across schools. Anything else is shown only when exactly one school knows this number, so one school never reads another's conversation.
      if (orgs.length > 1) { await log(null, null, 'ambiguous_school'); out.logged++; return; }
      for (const p of people) {
        const lead = await queryOne(`SELECT lead_status, counsellor_user_id FROM crm_leads WHERE learner_id = $1`, [p.learner_id], db);
        if (!lead) { await log(p.org_id, p.learner_id, 'logged'); out.logged++; continue; }
        await logCrmActivity(db, { orgId: p.org_id, learnerId: p.learner_id, type: 'whatsapp_reply', description: `Replied on WhatsApp: "${body.slice(0, 200)}"` });
        if (intent === 'interested' && ['new', 'contacted'].includes(lead.lead_status)) await changeStatus(db, { orgId: p.org_id, learnerId: p.learner_id, to: 'interested', actorId: lead.counsellor_user_id ?? null });
        const closed = ['converted', 'not_interested', 'lost'].includes(lead.lead_status);
        if (lead.counsellor_user_id && !closed) {
          const open = await queryOne(`SELECT 1 FROM follow_ups WHERE learner_id = $1 AND status = 'open' AND note LIKE 'Replied on WhatsApp%' AND created_at > DATE_SUB(NOW(3), INTERVAL 1 DAY)`, [p.learner_id], db);
          if (!open) await createFollowUp(db, { orgId: p.org_id, learnerId: p.learner_id, assignedTo: lead.counsellor_user_id, dueAt: new Date(), note: `Replied on WhatsApp: "${body.slice(0, 120)}"`, actorId: lead.counsellor_user_id, quiet: true });
          await notifyUsers(db, { orgId: p.org_id, userIds: [lead.counsellor_user_id], kind: 'lead.replied', title: 'A lead replied on WhatsApp', body: body.slice(0, 200), link: `/learners/${p.learner_id}`, learnerId: null });
        }
        await log(p.org_id, p.learner_id, intent === 'interested' ? 'lead_interested' : 'lead_logged'); out.lead_updates++;
      }
    });
    // Phase 62: the organization's confirmation reply, when it wrote one (only for its own number, or when one organization knows this number)
    if (replyTo.length === 1 || m.orgId) {
      const { keywordReply } = await import('../engage/revamp.js');
      for (const [o, i] of replyTo.filter(([o]) => !m.orgId || o === m.orgId)) await runWithCtx({ orgId: o, connectionId: m.connectionId ?? undefined }, () => keywordReply(o, e164, i)).catch(() => false);
    }
  }
}
/** Phase 38: every opt-in / opt-out is kept with where it came from. */
const consent = (db: Db, orgId: string, phone: string, status: 'opt_in' | 'opt_out') => exec(`INSERT INTO wa_consents (org_id, phone, status, source, purpose) VALUES ($1,$2,$3,'whatsapp_keyword',$4)`, [orgId, phone, status, status === 'opt_out' ? 'Replied STOP' : 'Replied START'], db);

/** Meta: entry[].changes[].value.messages[]. Text, button and quick-reply messages carry text; media carries its id (Phase 37). */
export function parseMetaInbound(body: any): InboundMessage[] {
  const out: InboundMessage[] = [];
  for (const e of Array.isArray(body?.entry) ? body.entry : []) for (const c of Array.isArray(e?.changes) ? e.changes : []) for (const m of Array.isArray(c?.value?.messages) ? c.value.messages : []) {
    if (!m?.from) continue;
    // Phase 33: a submitted WhatsApp form arrives as nfm_reply; its flow_token says which bot step it answers
    const nfm = m.interactive?.nfm_reply?.response_json ? (() => { try { const j = JSON.parse(String(m.interactive.nfm_reply.response_json)); return j && typeof j === 'object' ? j : null; } catch { return null; } })() : null;
    // Phase 37: photos, voice notes, videos, documents and stickers carry a media id (fetched later) and maybe a caption
    const mk = ['image', 'audio', 'video', 'document', 'sticker'].includes(m.type) && m[m.type]?.id ? m.type as InboundMedia['kind'] : null;
    const media: InboundMedia | null = mk ? { kind: mk, id: String(m[mk].id).slice(0, 128), mime: m[mk].mime_type ? String(m[mk].mime_type).slice(0, 100) : null, caption: m[mk].caption ? String(m[mk].caption).slice(0, 1000) : null, filename: m[mk].filename ? String(m[mk].filename).slice(0, 200) : null, voice: !!m[mk].voice } : null;
    // Phase 43: a cart sent from the WhatsApp catalog
    const cart = m.type === 'order' && Array.isArray(m.order?.product_items) ? { order: { catalog_id: String(m.order.catalog_id ?? ''), product_items: m.order.product_items.slice(0, 50).map((p: any) => ({ product_retailer_id: String(p.product_retailer_id ?? '').slice(0, 64), quantity: Number(p.quantity) || 1 })) } } : null;
    const other = cart || nfm || media || m.text?.body != null || m.button?.text != null || m.interactive?.button_reply || m.interactive?.list_reply ? null : describeOther(m);
    const text = cart ? JSON.stringify(cart) : nfm ? JSON.stringify(nfm).slice(0, 4000) : m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? (media ? media.caption ?? placeholder(media.kind, media.voice) : other!);
    const replyId = cart ? 'order:cart' : nfm ? (typeof nfm.flow_token === 'string' && /^form:[\w-]{1,40}$/.test(nfm.flow_token) ? nfm.flow_token : null) : m.interactive?.list_reply?.id ?? m.interactive?.button_reply?.id ?? m.button?.payload ?? null;
    const name = (Array.isArray(c?.value?.contacts) ? c.value.contacts : []).find((x: any) => String(x?.wa_id) === String(m.from))?.profile?.name ?? null;
    // Click-to-WhatsApp ads: the first message carries the ad it came from
    const ref = m.referral && (m.referral.ctwa_clid || m.referral.source_type === 'ad') ? { ctwa_clid: m.referral.ctwa_clid ? String(m.referral.ctwa_clid).slice(0, 300) : undefined, ad_id: /^\d+$/.test(String(m.referral.source_id ?? '')) ? String(m.referral.source_id) : undefined, headline: m.referral.headline ? String(m.referral.headline).slice(0, 120) : undefined } : null;
    out.push({ providerId: String(m.id ?? createHash('sha256').update(JSON.stringify(m)).digest('hex')), phone: String(m.from), text: String(text).slice(0, 4000), replyId: replyId ? String(replyId) : null, name: name ? String(name).slice(0, 80) : null, adRef: ref, media, ...(other ? { teamOnly: true } : {}) });
  }
  return out;
}

/** Messages that are not text, a tap or a file: shown to the team as what they are, never as a bare "[media]". */
export function describeOther(m: any): string {
  const t = String(m?.type ?? '');
  const s = (v: unknown, n = 200) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, n);
  if (t === 'location' && m.location) {
    const { latitude: lat, longitude: lng } = m.location; const at = [s(m.location.name), s(m.location.address)].filter(Boolean).join(', ');
    return `📍 Location${at ? `: ${at}` : ''}${Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) ? `\nhttps://maps.google.com/?q=${Number(lat)},${Number(lng)}` : ''}`;
  }
  if (t === 'contacts' && Array.isArray(m.contacts)) return `👤 Shared contact${m.contacts.length > 1 ? 's' : ''}: ${m.contacts.slice(0, 5).map((c: any) => [s(c?.name?.formatted_name, 80), ...(Array.isArray(c?.phones) ? c.phones.slice(0, 2).map((p: any) => s(p?.phone, 30)) : [])].filter(Boolean).join(' ')).join('; ')}`;
  if (t === 'reaction') return m.reaction?.emoji ? `Reacted ${s(m.reaction.emoji, 16)} to a message` : 'Removed a reaction';
  if (t === 'system') return `ℹ️ ${s(m.system?.body, 300) || 'WhatsApp system message'}`;
  if (t === 'request_welcome') return '👋 Opened the chat';
  if (t === 'interactive') return `[${s(m.interactive?.type, 40) || 'interactive'} reply]`;
  const why = Array.isArray(m?.errors) && m.errors[0] ? s(m.errors[0].title ?? m.errors[0].message, 120) : '';
  // Meta does not pass some messages on to apps (a message from another business, a poll, a view-once photo, an edited or deleted message …)
  return `⚠️ WhatsApp did not pass this message on to the app${why ? ` (${why})` : t && t !== 'unsupported' ? ` (type: ${s(t, 30)})` : ''}. Open WhatsApp on the phone to see it.`;
}
