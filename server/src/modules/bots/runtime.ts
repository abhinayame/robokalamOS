import { exec, query, queryOne, tx } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { sendSessionMessage, type SessionMessage } from '../comms/aisensy.js';
import { alertTeam, publicEnquiry } from '../demo/funnel.js';
import { definitionSchema, run, triggers, type Action, type Definition, type Out, type State } from './engine.js';

/**
 * Phase 31: running the bots on real WhatsApp messages, the conversation log and the hand-over to people.
 * Called from the demo WhatsApp handler (after STOP/START and the confirm buttons), so bots never get in the way of opt-outs.
 */
export interface Incoming { phone: string; text: string; replyId?: string | null; name?: string | null; adRef?: unknown }
interface Org { id: string; name: string; brand_app_name?: string | null; slug?: string }

const summary = (m: SessionMessage) => m.type === 'text' ? m.text : m.type === 'buttons' ? `${m.body}\n[${m.buttons.map((b) => b.title).join(' | ')}]` : `${m.body}\n[${m.rows.map((r) => r.title).join(' | ')}]`;
/** Every reply the business sends in a chat is logged for the team inbox (the organization is the one this number last wrote to). */
export async function logOut(phone: string, m: SessionMessage, opts: { flowId?: string | null; userId?: string | null; orgId?: string } = {}) {
  const org = opts.orgId ?? (await queryOne(`SELECT org_id FROM wa_contacts WHERE phone = $1 ORDER BY last_in_at DESC LIMIT 1`, [phone]))?.org_id;
  if (org) await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body, flow_id, by_user_id) VALUES ($1,$2,'out',$3,$4,$5)`, [org, phone, summary(m).slice(0, 4000), opts.flowId ?? null, opts.userId ?? null]).catch(() => undefined);
}
export async function send(phone: string, m: SessionMessage, opts: { flowId?: string | null; userId?: string | null; orgId?: string } = {}) {
  const r = await sendSessionMessage(phone, m);
  if (!r.ok) logger.warn({ code: r.code }, 'WhatsApp reply not sent');
  await logOut(phone, m, opts);
  return r;
}

/** Note the person and their message. Returns whether this is the first time they ever wrote, and whether a person has taken over. */
export async function noteIncoming(orgId: string, m: Incoming) {
  const name = m.name ? String(m.name).slice(0, 80) : null;
  const r: any = await exec(`INSERT INTO wa_contacts (org_id, phone, name, last_in_at, unread) VALUES ($1,$2,$3,NOW(3),1)
      ON DUPLICATE KEY UPDATE name = COALESCE(VALUES(name), name), last_in_at = NOW(3), unread = unread + 1`, [orgId, m.phone, name]);
  await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body) VALUES ($1,$2,'in',$3)`, [orgId, m.phone, String(m.text).slice(0, 4000)]);
  const c = await queryOne(`SELECT paused_until > NOW(3) AS paused FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, m.phone]);
  return { first: Number(r?.affectedRows ?? 0) === 1, paused: !!c?.paused };
}

interface FlowRow { id: string; name: string; trigger_type: string; keywords: string[]; match_mode: string; definition: Definition; priority: number }
async function activeFlows(orgId: string): Promise<FlowRow[]> {
  const rows = await query(`SELECT id, name, trigger_type, keywords, match_mode, definition, priority FROM wa_flows WHERE org_id = $1 AND active = TRUE ORDER BY priority DESC, created_at`, [orgId]);
  const out: FlowRow[] = [];
  for (const r of rows) {
    const d = definitionSchema.safeParse(typeof r.definition === 'string' ? JSON.parse(r.definition) : r.definition);
    if (!d.success) continue;                                                       // a broken flow is skipped, never half-run
    out.push({ ...r, keywords: typeof r.keywords === 'string' ? JSON.parse(r.keywords || '[]') : r.keywords ?? [], definition: d.data });
  }
  return out;
}
const toSession = (o: Out): SessionMessage => o;

async function execute(o: Org, phone: string, flow: FlowRow, state: State | null, input: { text: string; replyId?: string | null }, base: Record<string, string>) {
  const res = run(flow.definition, state, input, base);
  for (const m of res.out) await send(phone, toSession(m), { flowId: flow.id, orgId: o.id });
  if (res.state) await exec(`INSERT INTO wa_flow_sessions (phone, org_id, flow_id, step_id, vars, tries) VALUES ($1,$2,$3,$4,$5,$6)
      ON DUPLICATE KEY UPDATE org_id = VALUES(org_id), flow_id = VALUES(flow_id), step_id = VALUES(step_id), vars = VALUES(vars), tries = VALUES(tries), updated_at = NOW(3)`,
    [phone, o.id, flow.id, res.state.step, JSON.stringify(res.state.vars), res.state.tries]);
  else await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [phone]);
  for (const a of res.actions) await doAction(o, phone, flow, a);
}

async function doAction(o: Org, phone: string, flow: FlowRow, a: Action) {
  try {
    if (a.action === 'booking') await (await import('../demo/chat.js')).startBooking(phone, o);
    else if (a.action === 'handoff') await handOff(o, phone, `${flow.name}${a.vars.message ? `: "${a.vars.message}"` : ''}`);
    else if (a.action === 'enquiry') {
      const g = Number(a.vars.grade);
      const extra = Object.entries(a.vars).filter(([k]) => !['name', 'phone', 'org', 'child_name', 'grade', 'parent_name', 'email', 'interest', 'message'].includes(k)).map(([k, v]) => `${k.replace(/_choice$/, '').replace(/_/g, ' ')}: ${v}`).join(' · ');
      await publicEnquiry(o as any, {
        child_name: (a.vars.child_name || 'Child').slice(0, 80), parent_name: (a.vars.parent_name || a.vars.name || 'Parent').replace(/[^\p{L} .'-]/gu, '').trim().slice(0, 80) || 'Parent',
        mobile: phone, email: a.vars.email || null, grade: g >= 1 && g <= 12 ? g : null, interest: (a.vars.interest || a.vars.interest_choice || '').slice(0, 60) || null,
        message: [a.vars.message, extra].filter(Boolean).join(' · ').slice(0, 500) || null, source: 'WhatsApp bot', campaign: flow.name.replace(/[^\w .:/@-]/g, '').slice(0, 80) || null,
      } as any);
    }
  } catch (e) {
    if (e instanceof AppError) logger.info({ code: e.code }, `bot action ${a.action} skipped`);
    else logger.error({ err: e }, `bot action ${a.action} failed`);
  }
}

/** A person takes over: the bots stay quiet for this number for 24 hours (or until someone resumes them), and the team is told. */
export async function handOff(o: Org, phone: string, why: string) {
  await exec(`UPDATE wa_contacts SET paused_until = DATE_ADD(NOW(3), INTERVAL 24 HOUR) WHERE org_id = $1 AND phone = $2`, [o.id, phone]);
  await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [phone]);
  const c = await queryOne(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [o.id, phone]);
  await tx((db) => alertTeam(db, o.id, { key: `handoff:${phone}:${new Date().toISOString().slice(0, 13)}`, subject: `🙋 WhatsApp: ${c?.name ?? phone} wants to talk to a person`, paragraphs: [`Number: ${phone}`, `From: ${why}`, 'Reply in Robokalam OS → WhatsApp inbox (bots are paused for this number for 24 hours).'] })).catch(() => undefined);
}

/**
 * Bots for one incoming message. `stage` 'main' continues a conversation or starts a flow whose trigger matches; 'fallback' runs the
 * fallback flow (when nothing else answered). Returns true when a bot replied.
 */
export async function botsHandle(o: Org, m: Incoming, ctx: { first: boolean }, stage: 'main' | 'fallback'): Promise<boolean> {
  const flows = await activeFlows(o.id); if (!flows.length) return false;
  const base = { name: String(m.name ?? '').split(/\s+/)[0] || 'there', phone: m.phone, org: o.brand_app_name || o.name };
  const input = { text: m.text, replyId: m.replyId ?? null };
  if (stage === 'fallback') {
    const f = flows.find((x) => x.trigger_type === 'fallback'); if (!f) return false;
    await exec(`UPDATE wa_flows SET runs = runs + 1 WHERE id = $1`, [f.id]);
    await execute(o, m.phone, f, null, input, base); return true;
  }
  const msg = { text: m.text, firstMessage: ctx.first, fromAd: !!m.adRef };
  const starting = !m.replyId ? flows.find((f) => f.trigger_type !== 'fallback' && triggers(f, msg)) : undefined;
  const sess = await queryOne(`SELECT flow_id, step_id, vars, tries FROM wa_flow_sessions WHERE phone = $1 AND org_id = $2 AND updated_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR)`, [m.phone, o.id]);
  const inFlow = sess ? flows.find((f) => f.id === sess.flow_id) : undefined;
  // a keyword that starts a bot (e.g. "menu") wins over an open question; otherwise the open conversation continues
  if (inFlow && !(starting && starting.trigger_type === 'keyword' && starting.id !== inFlow.id)) {
    await execute(o, m.phone, inFlow, { step: sess!.step_id, vars: JSON.parse(String(sess!.vars || '{}')), tries: Number(sess!.tries) }, input, base); return true;
  }
  if (starting) { await exec(`UPDATE wa_flows SET runs = runs + 1 WHERE id = $1`, [starting.id]); await execute(o, m.phone, starting, null, input, base); return true; }
  return false;
}
