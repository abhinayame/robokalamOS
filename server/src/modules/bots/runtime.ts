import { exec, query, queryOne, tx } from '../../db/pool.js';
import { env } from '../../config/env.js';
import { appUrl } from '../../lib/appurl.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { currentCtx } from '../engage/context.js';
import { publish } from '../engage/events.js';
import { metaReady, sendSessionMessage, type SendResult, type SessionMessage } from '../comms/aisensy.js';
import { alertTeam, publicEnquiry } from '../demo/funnel.js';
import { progressUrl } from '../demo/growtokens.js';
import { createPayLink } from '../fees/paylinks.js';
import { isConfigured as paymentsConfigured } from '../fees/razorpay.js';
import { definitionSchema, run, triggers, type Action, type Definition, type Result, type State } from './engine.js';
import { channelOf, isSocial, sendMessenger } from './messenger.js';
import { detectLang, langCommand, placeholder, saveMedia, type PreparedMedia } from './media.js';
import { createHash } from 'node:crypto';
import { ownsNumber } from '../../lib/phone.js';
import { AFTER_PAY_NOTE } from '../demo/paycheck.js';

/**
 * Phase 31 / 32: running bots on real messages (WhatsApp, Instagram, Facebook), the conversation log, the team inbox (assignment, alerts)
 * and the hand-over to people. Called after STOP/START and the confirm buttons, so bots never get in the way of opt-outs.
 */
export interface Incoming { phone: string; text: string; replyId?: string | null; name?: string | null; adRef?: unknown; media?: PreparedMedia | null }
interface Org { id: string; name: string; brand_app_name?: string | null; slug?: string; timezone?: string; demo_ai_facts?: string | null }

const summary = (m: SessionMessage) => m.type === 'text' ? m.text : m.type === 'flow' ? `${m.body}\n[form: ${m.button}]` : m.type === 'media' ? (m.caption?.trim() || (m.kind === 'document' && m.filename ? `📄 ${m.filename}` : placeholder(m.kind))) : m.type === 'buttons' ? `${m.body}\n[${m.buttons.map((b) => b.title).join(' | ')}]` : `${m.body}\n[${m.rows.map((r) => r.title).join(' | ')}]`;
/** Every reply the business sends in a chat is logged for the team inbox (the organization is the one this person last wrote to). */
export async function logOut(phone: string, m: SessionMessage, opts: { flowId?: string | null; userId?: string | null; orgId?: string; result?: SendResult | null } = {}) {
  const org = opts.orgId ?? currentCtx().orgId ?? (await queryOne(`SELECT org_id FROM wa_contacts WHERE phone = $1 ORDER BY last_in_at DESC LIMIT 1`, [phone]))?.org_id;
  // Phase 38: the message id WhatsApp gave it, so delivered / read / failed can be shown on it
  const r = opts.result; const status = !r ? null : r.ok ? 'sent' : 'failed';
  // the photo / video / document link is kept with the message, so the chat shows what was sent (not only its caption)
  const media = m.type === 'media' && /^https:\/\//i.test(m.url) ? { url: m.url.slice(0, 1000), type: m.kind } : null;
  if (org) await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body, flow_id, by_user_id, connection_id, provider_message_id, status, status_at, error, media_url, media_type) VALUES ($1,$2,'out',$3,$4,$5,$6,$7,$8,IF($8 IS NULL, NULL, NOW(3)),$9,$10,$11)`,
    [org, phone, summary(m).slice(0, 4000), opts.flowId ?? null, opts.userId ?? null, r?.via ?? null, r?.ok ? r.providerId : null, status, r && !r.ok ? `${r.code}: ${r.message}`.slice(0, 300) : null, media?.url ?? null, media?.type ?? null]).catch((e) => logger.warn({ err: e }, 'chat message not logged'));
  publish(org, { type: 'message', phone, by: opts.userId ?? null, detail: 'out' });
}
/** What a template said, for the chat: its header, its text with the values filled in, and the header photo / video / document when it had one. */
export function templateLogMessage(t: any, values: string[], opts: { headerUrl?: string | null; label?: string } = {}): SessionMessage {
  const parse = (v: unknown, d: any) => { if (v == null) return d; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return d; } };
  const comps = (Array.isArray(parse(t?.components, [])) ? parse(t?.components, []) : []) as any[];
  const of = (type: string) => comps.find((x) => String(x?.type).toUpperCase() === type);
  const names = (parse(t?.variable_names, []) ?? []) as string[];
  const body: string | null = of('BODY')?.text ?? t?.body_preview ?? null;
  const fill = (s: string) => s.replace(/\{\{\s*([\w]+)\s*\}\}/g, (all, k: string) => { const i = /^\d+$/.test(k) ? Number(k) - 1 : names.indexOf(k); return i >= 0 && values[i] != null && values[i] !== '' ? values[i]! : all; });
  const h = of('HEADER'); const fmt = h ? String(h.format ?? '').toUpperCase() : '';
  const lines = [`[${opts.label ?? `template: ${t?.name ?? ''}`}]`];
  if (fmt === 'TEXT' && h?.text) lines.push(`*${fill(String(h.text))}*`);
  lines.push(body ? fill(String(body)) : values.join(' · '));
  const text = lines.filter(Boolean).join('\n').slice(0, 4000);
  const kind = fmt === 'IMAGE' ? 'image' : fmt === 'VIDEO' ? 'video' : fmt === 'DOCUMENT' ? 'document' : null;
  return kind && opts.headerUrl && /^https:\/\//i.test(opts.headerUrl) ? { type: 'media', kind, url: opts.headerUrl, caption: text } : { type: 'text', text };
}
export async function send(phone: string, m: SessionMessage, opts: { flowId?: string | null; userId?: string | null; orgId?: string } = {}): Promise<SendResult> {
  const r = isSocial(phone) ? await sendMessenger(phone, m) : await sendSessionMessage(phone, m);
  if (!r.ok) logger.warn({ code: r.code }, 'reply not sent');
  await logOut(phone, m, { ...opts, result: r });
  return r;
}

// ------------------------------------------------------------------ people, assignment, alerts
export const pushTo = async (userIds: string[], title: string, body: string, url: string) => {
  try { const { pushToUser } = await import('../push/service.js'); for (const u of userIds) await pushToUser(u, { title, body, url }).catch(() => undefined); } catch { /* push is optional */ }
};
/** Team members who handle chats (crm:manage), the one with the fewest open chats first. Phase 39: only people who are available
 *  (not marked busy or away), and only the team's members when the chat belongs to a team. */
export async function nextAgent(orgId: string, teamId: string | null = null): Promise<string | null> {
  const p: unknown[] = [orgId]; let team = '';
  if (teamId) { p.push(teamId); team = ` AND u.id IN (SELECT user_id FROM inbox_team_members WHERE team_id = $${p.length})`; }
  const r = await queryOne(`SELECT u.id, (SELECT COUNT(*) FROM wa_contacts c WHERE c.org_id = $1 AND c.assigned_to = u.id AND c.conv_status <> 'resolved' AND c.last_in_at > DATE_SUB(NOW(3), INTERVAL 7 DAY)) AS open_chats
      FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'crm:manage'
      LEFT JOIN inbox_agent_status st ON st.org_id = $1 AND st.user_id = u.id
     WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND COALESCE(st.status, 'available') = 'available'${team} GROUP BY u.id, u.created_at ORDER BY open_chats, u.created_at LIMIT 1`, p).catch(() => null);
  return r?.id ?? null;
}
/** Phase 39: the team whose keywords appear in a new chat's first message. */
export async function teamFor(orgId: string, text: string): Promise<string | null> {
  const teams = await query(`SELECT id, keywords FROM inbox_teams WHERE org_id = $1 AND keywords IS NOT NULL ORDER BY created_at`, [orgId]).catch(() => [] as any[]);
  const t = ` ${String(text).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')} `;
  for (const r of teams as any[]) for (const k of String(r.keywords).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) if (t.includes(` ${k} `)) return r.id;
  return null;
}
async function counsellorFor(orgId: string, phone: string): Promise<string | null> {
  if (isSocial(phone)) return null;
  const r = await queryOne(`SELECT cl.counsellor_user_id FROM crm_leads cl JOIN learners l ON l.id = cl.learner_id
      WHERE cl.org_id = $1 AND ${ownsNumber('$2')} AND cl.counsellor_user_id IS NOT NULL ORDER BY cl.updated_at DESC LIMIT 1`, [orgId, phone]);
  return r?.counsellor_user_id ?? null;
}
export async function assign(orgId: string, phone: string, userId: string | null, opts: { why?: string; notify?: boolean } = {}) {
  await exec(`UPDATE wa_contacts SET assigned_to = $3 WHERE org_id = $1 AND phone = $2`, [orgId, phone, userId]);
  publish(orgId, { type: 'chat', phone, detail: 'assigned' });
  if (userId && opts.notify !== false) {
    const c = await queryOne(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
    const who = c?.name ?? phone; const title = `💬 Chat assigned to you: ${who}`;
    await tx((db) => notifyUsers(db, { orgId, userIds: [userId], kind: 'inbox.assigned', title, body: opts.why ?? null, link: `/bots/inbox?c=${encodeURIComponent(phone)}` })).catch(() => undefined);
    await pushTo([userId], title, opts.why ?? 'Open the WhatsApp inbox', `/bots/inbox?c=${encodeURIComponent(phone)}`);
  }
}

/** Note the person and their message. Returns whether this is the first time they wrote, and whether a person has taken over. */
export async function noteIncoming(orgId: string, m: Incoming) {
  const name = m.name ? String(m.name).slice(0, 80) : null;
  const conn = currentCtx().connectionId ?? null;     // Phase 38: the number they wrote to (replies go out from it)
  const r: any = await exec(`INSERT INTO wa_contacts (org_id, phone, name, last_in_at, unread, channel, connection_id, source) VALUES ($1,$2,$3,NOW(3),1,$4,$5,$4)
      ON DUPLICATE KEY UPDATE name = COALESCE(name, VALUES(name)), last_in_at = NOW(3), unread = unread + 1, connection_id = COALESCE(VALUES(connection_id), connection_id),
        conv_status = 'open', resolved_at = NULL`, [orgId, m.phone, name, channelOf(m.phone), conn]);   // Phase 39: a message reopens a resolved or pending chat
  const mediaId = m.media ? await saveMedia(orgId, m.phone, m.media).catch((e) => { logger.warn({ err: e }, 'media not saved'); return null; }) : null;
  await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body, media_id, connection_id) VALUES ($1,$2,'in',$3,$4,$5)`, [orgId, m.phone, String(m.text).slice(0, 4000), mediaId, conn]);
  // Phase 37: the language they write in (Telugu / Hindi script, a voice note, or "Telugu" / "Hindi" / "English") picks the bots they get
  const lang = langCommand(m.text) ?? detectLang(m.text) ?? (m.media?.transcriptLang === 'te' || m.media?.transcriptLang === 'hi' ? m.media.transcriptLang : null);
  if (lang) await exec(`UPDATE wa_contacts SET lang = $3 WHERE org_id = $1 AND phone = $2`, [orgId, m.phone, lang]);
  const first = Number(r?.affectedRows ?? 0) === 1;
  // Phase 53: a reply ends the follow-up waiting on it; a chat started from a QR code or chat link is matched by its "(ref …)"
  await (await import('./outreach.js')).noteReplyToStart(orgId, m.phone).catch((e) => logger.warn({ err: e }, 'follow-up not updated'));
  // Phase 54: a parent writing from a workshop certificate's QR page becomes an enquiry and gets the team's offer
  if (/\(cert RKC-/i.test(String(m.text))) await (await import('../ops/workshopextras.js')).noteCertificateChat(orgId, m.phone, String(m.text), name).catch((e) => logger.warn({ err: e }, 'certificate chat not noted'));
  if (/\(ref [A-Za-z0-9]{4,8}\)/.test(String(m.text))) await (await import('../engage/links.js')).noteLinkStart(orgId, m.phone, String(m.text)).catch((e) => logger.warn({ err: e }, 'link start not noted'));
  const c = await queryOne(`SELECT c.paused_until > NOW(3) AS paused, c.assigned_to, o.inbox_auto_assign FROM wa_contacts c JOIN organizations o ON o.id = c.org_id WHERE c.org_id = $1 AND c.phone = $2`, [orgId, m.phone]);
  const team = first ? await teamFor(orgId, m.text) : null;
  if (team) await exec(`UPDATE wa_contacts SET team_id = $3 WHERE org_id = $1 AND phone = $2 AND team_id IS NULL`, [orgId, m.phone, team]);
  if (first && c && !c.assigned_to && c.inbox_auto_assign) { const a = (await counsellorFor(orgId, m.phone)) ?? (await nextAgent(orgId, team)) ?? (team ? await nextAgent(orgId) : null); if (a) await assign(orgId, m.phone, a, { why: 'New chat' }); }
  else if (c?.assigned_to && c.paused) await pushTo([c.assigned_to], `💬 ${name ?? m.phone}`, String(m.text).slice(0, 120), `/bots/inbox?c=${encodeURIComponent(m.phone)}`);   // they are waiting for a person
  publish(orgId, { type: 'message', phone: m.phone, detail: 'in' });
  { const { emit } = await import('../engage/workflows.js');   // Phase 41: workflows can start from (or wait for) a message
    if (first) await emit(orgId, 'contact.created', m.phone, { source: channelOf(m.phone) });
    await emit(orgId, 'message.received', m.phone, { text: String(m.text).slice(0, 500) }); }
  return { first, paused: !!c?.paused, mediaId };
}
/** Phase 37: a photo or file with no words goes to the team (no bot answers it); the person the chat is assigned to gets a push. */
export async function mediaForTeam(orgId: string, phone: string, what: string) {
  const c = await queryOne(`SELECT name, assigned_to FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  if (c?.assigned_to) await pushTo([c.assigned_to], `${what} from ${c.name ?? phone}`, 'Open the WhatsApp inbox', `/bots/inbox?c=${encodeURIComponent(phone)}`);
}

// ------------------------------------------------------------------ flows
interface FlowRow { id: string; name: string; trigger_type: string; keywords: string[]; match_mode: string; definition: Definition; priority: number; active?: boolean; lang: string; ab?: Definition | null; ab_split?: number; ab_started_at?: unknown; variant?: 'A' | 'B' | null }
const FLOW_COLS = 'id, name, trigger_type, keywords, match_mode, definition, priority, lang, ab_definition, ab_split, ab_started_at';
const parseDef = (v: unknown) => { try { const d = definitionSchema.safeParse(typeof v === 'string' ? JSON.parse(v) : v); return d.success ? d.data : null; } catch { return null; } };
const parseFlow = (r: any): FlowRow | null => {
  const d = parseDef(r.definition); if (!d) return null;                              // a broken flow is skipped, never half-run
  const ab = r.ab_definition && Number(r.ab_split) > 0 ? parseDef(r.ab_definition) : null;
  return { ...r, lang: r.lang ?? 'en', keywords: typeof r.keywords === 'string' ? JSON.parse(r.keywords || '[]') : r.keywords ?? [], definition: d, ab, ab_split: ab ? Number(r.ab_split) : 0, variant: null };
};
/** Phase 37: the version of a bot a conversation gets. B for the test's share of new conversations (the same person always gets the same one). */
export function pickVariant(flow: { id: string; ab_started_at?: unknown }, phone: string, split: number): 'A' | 'B' {
  const h = createHash('sha256').update(`${flow.id}:${String(flow.ab_started_at ?? '')}:${phone}`).digest().readUInt16BE(0) % 100;
  return h < split ? 'B' : 'A';
}
const withVariant = (f: FlowRow, v: string | null | undefined): FlowRow => (v === 'B' && f.ab ? { ...f, definition: f.ab, variant: 'B' } : { ...f, variant: f.ab ? 'A' : (v === 'A' ? 'A' : null) });
async function activeFlows(orgId: string): Promise<FlowRow[]> {
  const rows = await query(`SELECT ${FLOW_COLS} FROM wa_flows WHERE org_id = $1 AND active = TRUE ORDER BY priority DESC, created_at`, [orgId]);
  return rows.map(parseFlow).filter(Boolean) as FlowRow[];
}
const event = (orgId: string, flowId: string | null, phone: string, kind: string, step: string | null = null, detail: string | null = null, variant: string | null = null) =>
  exec(`INSERT INTO wa_flow_events (org_id, flow_id, step_id, phone, kind, detail, variant) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [orgId, flowId, step, phone, kind, detail ? detail.slice(0, 300) : null, variant]).catch(() => undefined);
export const logUnmatched = (orgId: string, phone: string, text: string) => event(orgId, null, phone, 'unmatched', null, text);

/** Is it within the school's office hours right now (in its time zone)? */
export function isOfficeHours(org: { timezone?: string | null; office_days?: string | null; office_open?: string | null; office_close?: string | null }, at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: org.timezone || 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.find((p) => p.type === 'weekday')!.value) + 1;
  const hm = `${parts.find((p) => p.type === 'hour')!.value}:${parts.find((p) => p.type === 'minute')!.value}`;
  return String(org.office_days ?? '1,2,3,4,5,6').split(',').includes(String(wd)) && hm >= String(org.office_open ?? '09:00') && hm < String(org.office_close ?? '19:00');
}

/** Office hours, and whether this number belongs to a family the school already knows (for condition steps). */
async function baseVars(o: Org, phone: string, name?: string | null) {
  const org = await queryOne(`SELECT timezone, office_days, office_open, office_close FROM organizations WHERE id = $1`, [o.id]);
  const office = isOfficeHours(org ?? {});
  // the learner's own number or a parent's: either one is an existing family's number
  const known = isSocial(phone) ? null : await queryOne(`SELECT 1 AS x FROM learners l
      JOIN learner_batch_memberships m ON m.learner_id = l.id AND m.status = 'active' WHERE l.org_id = $1 AND ${ownsNumber('$2')} AND l.deleted_at IS NULL LIMIT 1`, [o.id, phone]);
  const lang = (await queryOne(`SELECT lang FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [o.id, phone]))?.lang ?? 'en';
  return { name: String(name ?? '').split(/\s+/)[0] || 'there', phone, org: o.brand_app_name || o.name, _known: known ? '1' : '0', _office: office ? '1' : '0', _flows: !isSocial(phone) && metaReady() ? '1' : '0', _lang: String(lang) };
}

async function saveSession(o: Org, phone: string, flowId: string, st: State | null, resumeAt: Date | null, variant: string | null = null) {
  if (!st) return exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [phone]);
  return exec(`INSERT INTO wa_flow_sessions (phone, org_id, flow_id, step_id, vars, tries, resume_at, enter_step, variant) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON DUPLICATE KEY UPDATE org_id = VALUES(org_id), flow_id = VALUES(flow_id), step_id = VALUES(step_id), vars = VALUES(vars), tries = VALUES(tries), resume_at = VALUES(resume_at), enter_step = VALUES(enter_step), variant = VALUES(variant), updated_at = NOW(3)`,
    [phone, o.id, flowId, st.step, JSON.stringify(st.vars), st.tries, resumeAt, !!st.enter, variant]);
}

/** The menu option this message chooses: a tapped option id (on any menu of the flow), or the label of an option on the step the bot waits on. */
export function choiceOf(def: any, state: State | null, input: { text: string; replyId?: string | null }): { step: string; i: number } | null {
  const steps: any[] = Array.isArray(def?.steps) ? def.steps : [];
  const m = /^opt:(.+):(\d+)$/.exec(input.replyId ?? '');
  if (m) { const st = steps.find((x) => x.id === m[1]); const i = Number(m[2]); return st && Array.isArray(st.options) && st.options[i] ? { step: st.id, i } : null; }
  if (!state?.step || input.replyId) return null;
  const st = steps.find((x) => x.id === state.step && (x.type === 'buttons' || x.type === 'list'));
  const t = String(input.text ?? '').trim().toLowerCase(); if (!st || !t) return null;
  const i = (st.options as any[]).findIndex((o) => String(o.label ?? '').trim().toLowerCase() === t);
  return i >= 0 ? { step: st.id, i } : null;
}

/** Run one flow from a state; keeps going through actions that answer straight away (fees, AI …); a wait stores when to carry on. */
async function execute(o: Org, phone: string, flow: FlowRow, state: State | null, input: { text: string; replyId?: string | null }, base: Record<string, string>, depth = 0): Promise<void> {
  if (depth > 5) return;                                                         // jump loops stop here
  if (!state) {
    if (flow.ab && !flow.variant) flow = withVariant(flow, pickVariant(flow, phone, flow.ab_split ?? 0));   // Phase 37: A/B test
    await event(o.id, flow.id, phone, 'start', null, null, flow.variant ?? null); await exec(`UPDATE wa_flows SET runs = runs + 1 WHERE id = $1`, [flow.id]);
  }
  const v = flow.variant ?? null;
  // Phase 45: which menu option was chosen (a tap, or the option's words typed), for "bot results by option"
  const chosen = choiceOf(flow.definition, state, input);
  if (chosen) await event(o.id, flow.id, phone, 'choice', chosen.step, String(chosen.i), v);
  let res: Result = run(flow.definition, state, input, base);
  if (res.nav) await event(o.id, flow.id, phone, res.nav, null, input.replyId ?? null, v);      // 'switch': an earlier menu was tapped; 'menu': started over
  for (let loop = 0; loop < 10; loop++) {
    for (const s of res.visited) await event(o.id, flow.id, phone, 'step', s, null, v);
    for (const m of res.out) await send(phone, m as SessionMessage, { flowId: flow.id, orgId: o.id });
    let stop = false;
    for (const a of res.actions) { await event(o.id, flow.id, phone, 'action', a.step ?? null, a.action, v); if (await doAction(o, phone, flow, a, depth, res.state)) stop = true; }
    if (stop) { await saveSession(o, phone, flow.id, null, null); return; }
    if (typeof res.resume === 'number' && res.state) { await saveSession(o, phone, flow.id, res.state, new Date(Date.now() + res.resume * 1000), v); return; }
    if (res.resume === 'now' && res.state) { res = run(flow.definition, res.state, input, base); continue; }
    if (!res.state && !res.actions.some((a) => a.action === 'handoff' || a.action === 'booking' || a.action === 'jump')) await event(o.id, flow.id, phone, 'finish', null, null, v);
    await saveSession(o, phone, flow.id, res.state, null, v);
    return;
  }
  await saveSession(o, phone, flow.id, null, null);
}

/** Carries out one action. Returns true when the chat is now someone else's (a person, the booking, another bot). */
async function doAction(o: Org, phone: string, flow: FlowRow, a: Action, depth: number, state: State | null = null): Promise<boolean> {
  try {
    switch (a.action) {
      // Phase 41: shared with workflows. A failed API request goes to its error step when it has one; the answer can be saved into variables.
      case 'http': {
        const { httpStep } = await import('../engage/actions.js'); const p = a.params ?? {};
        const r = await httpStep(o.id, { method: p.method as any, url: String(p.url), headers: p.headers as any, body: (p.body as string | null) ?? null, save: p.save as any, sign_with: (p.sign_with as string | null) ?? null }, a.vars);
        await event(o.id, flow.id, phone, r.ok ? 'action' : 'error', a.step ?? null, r.ok ? (r.detail ?? 'http ok') : r.error);
        if (r.ok && state) Object.assign(state.vars, r.saved ?? {});
        if (!r.ok && state && p.error_next) state.step = String(p.error_next);
        return false;
      }
      case 'set_field': { const { setContactField } = await import('../engage/actions.js'); const r = await setContactField(o.id, phone, String(a.params?.field), String(a.params?.value ?? '')); if (!r.ok) await event(o.id, flow.id, phone, 'error', a.step ?? null, r.error); return false; }
      case 'assign_team': { const { assignTeam } = await import('../engage/actions.js'); const r = await assignTeam(o.id, phone, String(a.params?.team_id), !!a.params?.auto); if (!r.ok) await event(o.id, flow.id, phone, 'error', a.step ?? null, r.error); return false; }
      case 'email': { const { emailStep } = await import('../engage/actions.js'); const r = await emailStep(o.id, phone, a.params as any, a.vars); if (!r.ok) await event(o.id, flow.id, phone, 'error', a.step ?? null, r.error); return false; }
      case 'template': { const { templateStep } = await import('../engage/actions.js'); const r = await templateStep(o.id, phone, String(a.params?.template_id), (a.params?.params as any) ?? [], a.vars); if (!r.ok) await event(o.id, flow.id, phone, 'error', a.step ?? null, r.error); return false; }
      case 'booking':
        if (isSocial(phone)) await send(phone, { type: 'text', text: `Pick a time and book here: ${appUrl()}/book-demo/${o.slug ?? (await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [o.id]))?.slug ?? ''}` }, { flowId: flow.id, orgId: o.id });
        else await (await import('../demo/chat.js')).startBooking(phone, o);
        return true;
      case 'camps':                                                                     // Phase 34: holiday camps only, booked inside WhatsApp
        if (isSocial(phone)) await send(phone, { type: 'text', text: `See the camp dates and book here: ${appUrl()}/book-demo/${o.slug ?? (await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [o.id]))?.slug ?? ''}?utm_source=${channelOf(phone)}&utm_campaign=camps` }, { flowId: flow.id, orgId: o.id });
        else await (await import('../demo/chat.js')).startBooking(phone, o, 'camp');
        return true;
      case 'home': {                                                                    // Phase 35: the family page link
        const msg = isSocial(phone) ? null : await (await import('../family/routes.js')).homeMessage(o.id, phone);
        await send(phone, { type: 'text', text: msg ?? 'The family page is for families registered with us. Please message us from the number you registered with.' }, { flowId: flow.id, orgId: o.id });
        return false;
      }
      case 'refer': {                                                                   // Phase 34: the family's invite link
        const msg = isSocial(phone) ? null : await (await import('../growth/kinds.js')).referralMessage(o.id, phone);
        await send(phone, { type: 'text', text: msg ?? 'Invite links are for families registered with us. Please message us from the number you registered with.' }, { flowId: flow.id, orgId: o.id });
        return false;
      }
      case 'handoff': await handOff(o, phone, `${flow.name}${a.vars.last_message ? `: "${a.vars.last_message}"` : ''}`); return true;
      case 'jump': {
        const r = await queryOne(`SELECT ${FLOW_COLS} FROM wa_flows WHERE id = $1 AND org_id = $2 AND active = TRUE`, [String(a.params?.flow_id ?? ''), o.id]);
        const f = r ? parseFlow(r) : null; if (!f) return true;
        await saveSession(o, phone, flow.id, null, null);
        await execute(o, phone, f, null, { text: a.vars.last_message ?? '' }, a.vars, depth + 1); return true;
      }
      case 'workshop_dates': {                                                          // Phase 53: real free dates from the workshop calendar
        const v = await (await import('../ops/workshops.js')).datesForBot(o.id);
        if (state) Object.assign(state.vars, v);
        await event(o.id, flow.id, phone, 'action', a.step ?? null, `${v.wd_count} free dates offered`);
        return false;
      }
      case 'workshop_request': {                                                        // Phase 53: the principal confirmed: save the request
        const id = await (await import('../ops/workshops.js')).requestFromBot(o.id, phone, { ...a.vars, ...(state?.vars ?? {}) });
        if (state) state.vars.workshop_id = id;
        await event(o.id, flow.id, phone, 'action', a.step ?? null, 'workshop requested');
        return false;
      }
      case 'enquiry': await enquiry(o, phone, flow, a.vars); return false;
      case 'crm': await updateCrm(o, phone, a.params ?? {}, flow.name); return false;
      case 'form': {                                                                    // Phase 52: answers to a form asked in the chat
        const { saveForm } = await import('../engage/forms.js');
        await saveForm(o.id, phone, flow.id, a.step ?? 'form', `${flow.name} · ${String(a.params?.name ?? 'Form')}`, (a.params?.data as Record<string, unknown>) ?? {});
        return false;
      }
      case 'ai': {
        const full = await queryOne(`SELECT id, name, brand_app_name, slug, timezone, demo_ai_facts FROM organizations WHERE id = $1`, [o.id]);
        const out = full ? await (await import('../demo/chat.js')).askAi(full, String(a.params?.question ?? a.vars.last_message ?? '')) : null;
        if (!out?.reply) { await send(phone, { type: 'text', text: 'Thanks! Our team will get back to you shortly.' }, { flowId: flow.id, orgId: o.id }); return false; }
        await send(phone, { type: 'text', text: out.reply.trim().slice(0, 1500) }, { flowId: flow.id, orgId: o.id });
        if (out.handoff) { await handOff(o, phone, `AI step in ${flow.name}`); return true; }
        return false;
      }
      default: await selfService(o, phone, flow, a.action); return false;
    }
  } catch (e) {
    if (e instanceof AppError) logger.info({ code: e.code }, `bot action ${a.action} skipped`);
    else logger.error({ err: e }, `bot action ${a.action} failed`);
    return false;
  }
}

async function enquiry(o: Org, phone: string, flow: FlowRow, vars: Record<string, string>) {
  const mobile = isSocial(phone) ? vars.mobile || vars.phone_number || '' : phone;
  if (!mobile || isSocial(mobile)) { logger.info('bot enquiry skipped: no mobile number collected'); return; }
  const g = Number(vars.grade);
  const extra = Object.entries(vars).filter(([k]) => !k.startsWith('_') && !['name', 'phone', 'org', 'child_name', 'grade', 'parent_name', 'email', 'interest', 'message', 'mobile', 'last_message'].includes(k)).map(([k, v]) => `${k.replace(/_choice$/, '').replace(/_/g, ' ')}: ${v}`).join(' · ');
  await publicEnquiry(o as any, {
    child_name: (vars.child_name || 'Child').slice(0, 80), parent_name: (vars.parent_name || vars.name || 'Parent').replace(/[^\p{L} .'-]/gu, '').trim().slice(0, 80) || 'Parent',
    mobile, email: vars.email || null, grade: g >= 1 && g <= 12 ? g : null, interest: (vars.interest || vars.interest_choice || '').slice(0, 60) || null,
    message: [vars.message, extra].filter(Boolean).join(' · ').slice(0, 500) || null, source: isSocial(phone) ? `${channelOf(phone)} bot` : 'WhatsApp bot', campaign: flow.name.replace(/[^\w .:/@-]/g, '').slice(0, 80) || null,
  } as any);
}

/** The families this number belongs to (enrolled children first). */
const childrenOf = (orgId: string, phone: string) => query(`SELECT DISTINCT l.id, l.full_name FROM learners l
    WHERE l.org_id = $1 AND ${ownsNumber('$2')} AND l.deleted_at IS NULL AND l.status = 'active' ORDER BY l.full_name LIMIT 5`, [orgId, phone]);
async function updateCrm(o: Org, phone: string, p: Record<string, unknown>, flowName: string) {
  if (isSocial(phone)) return;
  const kids = await childrenOf(o.id, phone);
  await tx(async (db) => {
    const { changeStatus } = await import('../crm/routes.js'); const { logCrmActivity } = await import('../crm/service.js');
    for (const k of kids) {
      const lead = await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [k.id], db); if (!lead) continue;
      if (p.status && p.status !== lead.lead_status) await changeStatus(db, { orgId: o.id, learnerId: k.id, to: String(p.status), actorId: null }).catch(() => undefined);
      if (p.hot) await exec(`UPDATE crm_leads SET temperature = 'hot' WHERE learner_id = $1`, [k.id], db);
      await logCrmActivity(db, { orgId: o.id, learnerId: k.id, type: 'note', description: `WhatsApp bot "${flowName}"${p.note ? `: ${p.note}` : ''}${p.status ? ` · status ${p.status}` : ''}${p.hot ? ' · marked hot' : ''}`.slice(0, 500), staffId: null });
    }
  });
}

const money = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
/** Parent self-service: answers only about the children registered to this number. */
async function selfService(o: Org, phone: string, flow: FlowRow, what: string) {
  const reply = (text: string) => send(phone, { type: 'text', text }, { flowId: flow.id, orgId: o.id });
  if (isSocial(phone)) { await reply('This works on WhatsApp from the number you registered with us.'); return; }
  const kids = await childrenOf(o.id, phone);
  if (!kids.length) { await reply("I couldn't find a child registered with this number. Please message us from the number you registered with, or reply \"talk to us\"."); return; }
  const tz = (await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [o.id]))?.timezone || 'Asia/Kolkata';
  const when = (d: unknown) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(String(d)));
  const lines: string[] = [];
  for (const k of kids) {
    const first = String(k.full_name).split(/\s+/)[0];
    if (what === 'fees') {
      const due = await query(`SELECT id, label, amount - paid_amount AS left_amount, due_date, due_date < CURDATE() AS overdue FROM fee_installments WHERE learner_id = $1 AND org_id = $2 AND status IN ('pending','partial') AND due_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) ORDER BY due_date`, [k.id, o.id]);
      if (!due.length) { lines.push(`✅ ${first}: no fees due right now.`); continue; }
      const total = due.reduce((s: number, d: any) => s + Number(d.left_amount), 0); const late = due.filter((d: any) => d.overdue).reduce((s: number, d: any) => s + Number(d.left_amount), 0);
      let link = '';
      if (paymentsConfigured()) { try { link = (await createPayLink({ orgId: o.id, userId: null }, k.id, due.map((d: any) => d.id))).short_url; } catch { /* the amount is still shown */ } }
      lines.push(`💰 ${first}: ${money(total)} due${late ? ` (${money(late)} overdue)` : ''}, next on ${new Date(String(due[0].due_date)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}.${link ? ` Pay here: ${link}\n${AFTER_PAY_NOTE}` : ''}`);
    } else if (what === 'next_class') {
      const c = await queryOne(`SELECT s.title, s.starts_at, s.meeting_url, b.name AS batch FROM class_sessions s JOIN learner_batch_memberships m ON m.batch_id = s.batch_id AND m.learner_id = $1 AND m.status = 'active' JOIN batches b ON b.id = s.batch_id
          WHERE s.org_id = $2 AND s.starts_at > NOW(3) AND s.status <> 'cancelled' ORDER BY s.starts_at LIMIT 1`, [k.id, o.id]);
      lines.push(c ? `📅 ${first}: ${c.title || c.batch} on ${when(c.starts_at)}${c.meeting_url ? `. Join: ${c.meeting_url}` : ''}` : `📅 ${first}: no class scheduled yet.`);
    } else if (what === 'attendance') {
      const a = await queryOne(`SELECT SUM(status IN ('present','late')) AS present, COUNT(*) AS total FROM attendance WHERE learner_id = $1 AND org_id = $2 AND marked_at > DATE_SUB(NOW(3), INTERVAL 30 DAY)`, [k.id, o.id]);
      lines.push(Number(a?.total) ? `✅ ${first}: came to ${Number(a!.present)} of ${Number(a!.total)} classes in the last 30 days.` : `✅ ${first}: no classes marked in the last 30 days.`);
    } else if (what === 'progress') {
      const h = await queryOne(`SELECT id, note FROM learner_highlights WHERE learner_id = $1 AND org_id = $2 AND status = 'ready' ORDER BY week_start DESC LIMIT 1`, [k.id, o.id]);
      lines.push(h ? `✨ ${first}: ${String(h.note).slice(0, 300)}\nSee the photo: ${progressUrl(h.id)}` : `✨ ${first}: no progress note yet this term.`);
    }
  }
  await reply(lines.join('\n\n'));
}

/** A person takes over: the bots stay quiet for this number for 24 hours (or until someone resumes them), and the team is told. */
export async function handOff(o: Org, phone: string, why: string) {
  await exec(`UPDATE wa_contacts SET paused_until = DATE_ADD(NOW(3), INTERVAL 24 HOUR) WHERE org_id = $1 AND phone = $2`, [o.id, phone]);
  await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [phone]);
  const c = await queryOne(`SELECT name, assigned_to FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [o.id, phone]);
  const owner = c?.assigned_to ?? (await counsellorFor(o.id, phone)) ?? (await nextAgent(o.id));
  if (owner) await assign(o.id, phone, owner, { why: `Wants to talk to a person (${why})` });
  await tx((db) => alertTeam(db, o.id, { key: `handoff:${phone}:${new Date().toISOString().slice(0, 13)}`, subject: `🙋 ${channelOf(phone) === 'whatsapp' ? 'WhatsApp' : channelOf(phone) === 'instagram' ? 'Instagram' : 'Facebook'}: ${c?.name ?? phone} wants to talk to a person`, paragraphs: [`From: ${phone}`, `Context: ${why}`, 'Reply in Robokalam OS → WhatsApp inbox (bots are paused for this chat for 24 hours).'] })).catch(() => undefined);
}

/**
 * Bots for one incoming message. 'main' continues a conversation or starts a flow whose trigger matches; 'fallback' runs the fallback flow
 * (when nothing else answered). Returns true when a bot replied.
 */
export async function botsHandle(o: Org, m: Incoming, ctx: { first: boolean }, stage: 'main' | 'fallback'): Promise<boolean> {
  const flows = await activeFlows(o.id); if (!flows.length) return false;
  const base: Record<string, string> = await baseVars(o, m.phone, m.name);
  const input = { text: m.text, replyId: m.replyId ?? null };
  // Phase 37: among the bots that match, the one in the person's language wins (then English, then any)
  const lang = base._lang || 'en';
  const pick = (list: FlowRow[]) => list.find((f) => f.lang === lang) ?? list.find((f) => f.lang === 'en') ?? list[0];
  if (stage === 'fallback') {
    const f = pick(flows.filter((x) => x.trigger_type === 'fallback')); if (!f) return false;
    await execute(o, m.phone, f, null, input, base); return true;
  }
  const msg = { text: m.text, firstMessage: ctx.first, fromAd: !!m.adRef };
  const starting = !/^(opt|fld|form|nav):/.test(m.replyId ?? '') ? pick(flows.filter((f) => f.trigger_type !== 'fallback' && triggers(f, msg))) : undefined;
  const sess = await queryOne(`SELECT flow_id, step_id, vars, tries, resume_at, enter_step, variant FROM wa_flow_sessions WHERE phone = $1 AND org_id = $2 AND updated_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR)`, [m.phone, o.id]);
  const inFlow = sess && !sess.resume_at ? flows.find((f) => f.id === sess.flow_id) : undefined;       // a bot that is only waiting a few minutes does not take the message
  // A tap on a menu shown earlier (the parent scrolled up), or on "Main menu" / "Talk to a person": answered by the bot that sent it,
  // even when that bot had finished. How many times they have hopped between options recently decides when the bot offers help.
  const nav = /^(opt:|nav:)/.test(m.replyId ?? '');
  if (nav) {
    const sw = await queryOne(`SELECT COUNT(*) AS n FROM wa_flow_events WHERE org_id = $1 AND phone = $2 AND kind = 'switch' AND created_at > DATE_SUB(NOW(3), INTERVAL 2 HOUR)
        AND id > COALESCE((SELECT MAX(id) FROM wa_flow_events WHERE org_id = $1 AND phone = $2 AND kind = 'menu'), 0)`, [o.id, m.phone]);
    base._switches = String(Number(sw?.n ?? 0));
  }
  const tapStep = /^opt:(.+):\d+$/.exec(m.replyId ?? '')?.[1];
  const hasStep = (f: FlowRow) => !!tapStep && f.definition.steps.some((s) => s.id === tapStep);
  const waitingHere = inFlow && (!tapStep || hasStep(inFlow));
  if (nav && !waitingHere && !(inFlow && m.replyId?.startsWith('nav:'))) {
    const last = await query(`SELECT DISTINCT flow_id FROM wa_flow_events WHERE org_id = $1 AND phone = $2 AND flow_id IS NOT NULL AND created_at > DATE_SUB(NOW(3), INTERVAL 7 DAY) ORDER BY flow_id`, [o.id, m.phone]);
    const recent = await queryOne(`SELECT flow_id FROM wa_flow_events WHERE org_id = $1 AND phone = $2 AND flow_id IS NOT NULL ORDER BY id DESC LIMIT 1`, [o.id, m.phone]);
    const used = new Set(last.map((r: any) => r.flow_id));
    const cands = flows.filter((f) => f.trigger_type !== 'fallback' && (tapStep ? hasStep(f) : f.id === recent?.flow_id));
    const f = cands.find((x) => x.id === recent?.flow_id) ?? cands.find((x) => used.has(x.id)) ?? (cands.length === 1 ? cands[0] : undefined);
    if (f) { await execute(o, m.phone, f, { step: '_ended', vars: { ...base }, tries: 0 }, input, base); return true; }
  }
  if (inFlow && !(starting && starting.trigger_type === 'keyword' && starting.id !== inFlow.id)) {
    await execute(o, m.phone, withVariant(inFlow, sess!.variant), { step: sess!.step_id, vars: { ...JSON.parse(String(sess!.vars || '{}')), ...base }, tries: Number(sess!.tries) }, input, base); return true;
  }
  if (starting) { await execute(o, m.phone, starting, null, input, base); return true; }
  return false;
}

/**
 * Phase 37: a team member starts a bot for one person from the inbox (a fee reminder, a feedback survey, the enquiry questions …).
 * WhatsApp only allows it while the 24-hour window is open. Any pause is lifted, so the bot can hear the answers.
 */
export async function startFlowFor(orgId: string, phone: string, flowId: string) {
  const o = await queryOne(`SELECT id, name, brand_app_name, slug, timezone FROM organizations WHERE id = $1`, [orgId]);
  const r = await queryOne(`SELECT ${FLOW_COLS} FROM wa_flows WHERE id = $1 AND org_id = $2 AND active = TRUE`, [flowId, orgId]);
  const f = r ? parseFlow(r) : null;
  if (!o || !f) return false;
  const c = await queryOne(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  await exec(`UPDATE wa_contacts SET paused_until = NULL WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [phone]);
  const base = await baseVars(o, phone, c?.name);
  await execute(o, phone, f, null, { text: '' }, base);
  return true;
}

/** The worker: carries on bots whose wait step is over. Runs every minute. */
export async function runBotWaitsOnce() {
  const due = await query(`SELECT s.phone, s.org_id, s.flow_id, s.step_id, s.vars, s.variant, o.name, o.brand_app_name, o.slug, o.timezone, c.name AS contact_name, c.paused_until > NOW(3) AS paused
      FROM wa_flow_sessions s JOIN organizations o ON o.id = s.org_id LEFT JOIN wa_contacts c ON c.org_id = s.org_id AND c.phone = s.phone
     WHERE s.resume_at IS NOT NULL AND s.resume_at <= NOW(3) ORDER BY s.resume_at LIMIT 100`);
  let n = 0;
  for (const d of due) {
    await exec(`UPDATE wa_flow_sessions SET resume_at = NULL WHERE phone = $1 AND resume_at IS NOT NULL`, [d.phone]);
    if (d.paused) { await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [d.phone]); continue; }
    const r = await queryOne(`SELECT ${FLOW_COLS} FROM wa_flows WHERE id = $1 AND active = TRUE`, [d.flow_id]);
    const f = r ? withVariant(parseFlow(r)!, d.variant) : null; if (!f) { await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [d.phone]); continue; }
    // the 24-hour window must still be open for a free-form message
    const open = await queryOne(`SELECT last_in_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR) AS open FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [d.org_id, d.phone]);
    if (!open?.open) { await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [d.phone]); continue; }
    const o = { id: d.org_id, name: d.name, brand_app_name: d.brand_app_name, slug: d.slug, timezone: d.timezone };
    const base = await baseVars(o, d.phone, d.contact_name);
    await execute(o, d.phone, f, { step: d.step_id, vars: { ...JSON.parse(String(d.vars || '{}')), ...base }, tries: 0, enter: true }, { text: '' }, base).catch((e) => logger.error({ err: e }, 'bot wait resume failed'));
    n++;
  }
  return { resumed: n };
}

/** Instagram / Facebook messages: same bots, same inbox. The school is the one that has bots switched on. */
export async function handleSocial(msgs: { who: string; mid: string; text: string; replyId: string | null }[], opts: { orgId?: string } = {}) {
  const out = { received: msgs.length, duplicate: 0, replied: 0 };
  const pinned = opts.orgId ? ['id', opts.orgId] : env.META_PAGE_ORG ? ['slug', env.META_PAGE_ORG] : null;
  const o = pinned ? await queryOne(`SELECT id, name, brand_app_name, slug, timezone FROM organizations WHERE ${pinned[0]} = $1 AND deleted_at IS NULL`, [pinned[1]]) : (await queryOne(`SELECT o.id, o.name, o.brand_app_name, o.slug, o.timezone FROM organizations o WHERE o.status = 'active' AND o.deleted_at IS NULL AND EXISTS (SELECT 1 FROM wa_flows f WHERE f.org_id = o.id AND f.active = TRUE) ORDER BY o.created_at LIMIT 1`)
    ?? await queryOne(`SELECT id, name, brand_app_name, slug, timezone FROM organizations WHERE status = 'active' AND deleted_at IS NULL AND demo_booking_enabled = TRUE ORDER BY created_at LIMIT 1`));
  if (!o) return out;
  for (const m of msgs) {
    try { await exec(`INSERT INTO webhook_events (provider, event_key, payload, outcome) VALUES ('meta',$1,'{}','social')`, [`social:${m.mid}`.slice(0, 190)]); }
    catch (e: any) { if (e?.errno === 1062) { out.duplicate++; continue; } throw e; }
    const inc = { phone: m.who, text: m.text, replyId: m.replyId, name: null };
    const note = await noteIncoming(o.id, inc);
    if (note.paused) continue;
    let replied = await botsHandle(o, inc, { first: note.first }, 'main');
    if (!replied) { await logUnmatched(o.id, m.who, m.text); replied = await botsHandle(o, inc, { first: note.first }, 'fallback'); }
    if (replied) out.replied++;
  }
  return out;
}
