import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { assignTeam, changeLabels, emailStep, fillVars, httpStep, setContactField, templateStep, type StepResult } from './actions.js';
import { toE164 } from './contacts.js';
import { publish } from './events.js';
import { hint, open, seal } from './secrets.js';
import { beat } from '../system/ops.js';
import { assertWithin } from '../billing/plans.js';

/**
 * Phase 41: workflows. Things that happen (a message, a new contact, a label, an opt-in, a chat resolved, a campaign link clicked, or a
 * custom event from another system) are written to an event bus (wf_events). An active workflow whose trigger matches starts a run for that
 * contact (respecting its re-entry rule: once, always, or again after N days; never two runs of one workflow for one person at a time).
 * A run walks the workflow's nodes: it can wait, wait for another event (with a timeout branch), branch on conditions, send templates and
 * messages, change the contact, route the chat, call APIs, e-mail and start a bot. Every step is logged. A step that fails for a temporary
 * reason is retried after 1, 5 and 15 minutes; then the run goes to its error branch if it has one, or to the dead-letter list, where staff
 * can retry or discard it. Workflows are edited as a draft and published as a new version.
 */
export const workflowsRouter = Router();
const read = requirePerm('engage:read'); const manage = requireAnyPerm('engage:manage', 'engage:marketing');
const uuid = z.string().uuid();
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };

export const EVENTS = ['message.received', 'contact.created', 'contact.label_added', 'contact.opted_in', 'contact.opted_out', 'conversation.status_changed', 'campaign.link_clicked', 'order.created', 'order.paid', 'form.submitted', 'custom'] as const;
export type EventType = (typeof EVENTS)[number];
const matchSchema = z.object({ keyword: z.string().trim().max(60).nullish(), label: z.string().trim().max(30).nullish(), status: z.enum(['open', 'pending', 'resolved']).nullish(), name: z.string().trim().max(60).nullish(), campaign_id: uuid.nullish() }).nullish();
type Match = z.infer<typeof matchSchema>;
const norm = (s: string) => ` ${String(s ?? '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;
/** Does this event's data satisfy a trigger's (or a wait's) filter? Everything given must match. */
export function matches(m: Match, data: Record<string, unknown>): boolean {
  if (!m) return true;
  if (m.keyword && !norm(String(data.text ?? '')).includes(norm(m.keyword))) return false;
  if (m.label && String(data.label ?? '').toLowerCase() !== m.label.toLowerCase()) return false;
  if (m.status && data.status !== m.status) return false;
  if (m.name && String(data.name ?? '').toLowerCase() !== m.name.toLowerCase()) return false;
  if (m.campaign_id && data.campaign_id !== m.campaign_id) return false;
  return true;
}

// ------------------------------------------------------------------ nodes
const id = z.string().trim().min(1).max(40).regex(/^[\w-]+$/, 'Node ids use letters, digits, - and _.');
const next = id.nullish();
const pos = z.object({ x: z.number().finite(), y: z.number().finite() }).nullish();
const name = z.string().max(60).nullish();
const varName = z.string().trim().regex(/^[a-z_][a-z0-9_]{0,29}$/, 'Use lowercase letters, digits and _.');
const httpsUrl = z.string().trim().min(10).max(1000).refine((u) => /^https:\/\/\S+$/i.test(u) || (process.env.OUTBOUND_ALLOW_LOCAL === '1' && /^http:\/\/127\.0\.0\.1[:/]/.test(u)), 'Use an address that starts with https://');
const minutes = z.number().int().min(1, 'At least 1 minute.').max(60 * 24 * 60, 'At most 60 days.');
const COND_FIELD = /^(label|consent|window_open|contact\.(name|first_name|email|city|phone|custom\.[a-z][a-z0-9_]{0,39})|event\.[a-z_][a-z0-9_]{0,29}|var\.[a-z_][a-z0-9_]{0,29})$/;
const rule = z.object({ field: z.string().regex(COND_FIELD, 'Choose what to check.'), op: z.enum(['is', 'is_not', 'contains', 'is_set', 'not_set', 'gt', 'lt', 'has', 'not_has']), value: z.string().trim().max(120).nullish(), next });
export const nodeSchema = z.discriminatedUnion('type', [
  z.object({ id, pos, name, type: z.literal('send_template'), template_id: uuid, params: z.array(z.object({ type: z.enum(['text', 'var']), value: z.string().trim().max(500) })).max(10).default([]), next, error_next: next }),
  z.object({ id, pos, name, type: z.literal('send_text'), text: z.string().trim().min(1).max(1000), next, error_next: next }),
  z.object({ id, pos, name, type: z.literal('wait'), minutes, next }),
  z.object({ id, pos, name, type: z.literal('wait_for'), event: z.enum(EVENTS), match: matchSchema, timeout_minutes: minutes, next, timeout_next: next }),
  z.object({ id, pos, name, type: z.literal('condition'), rules: z.array(rule).min(1).max(8), else_next: next }),
  z.object({ id, pos, name, type: z.literal('add_label'), label: z.string().trim().min(1).max(30), next }),
  z.object({ id, pos, name, type: z.literal('remove_label'), label: z.string().trim().min(1).max(30), next }),
  z.object({ id, pos, name, type: z.literal('set_field'), field: z.string().regex(/^(name|email|city|custom\.[a-z][a-z0-9_]{0,39})$/, 'Choose a contact field.'), value: z.string().trim().max(200), next }),
  z.object({ id, pos, name, type: z.literal('assign_team'), team_id: uuid, auto: z.boolean().default(true), next }),
  z.object({ id, pos, name, type: z.literal('set_status'), status: z.enum(['open', 'pending', 'resolved']).nullish(), priority: z.enum(['low', 'normal', 'high', 'urgent']).nullish(), next }),
  z.object({ id, pos, name, type: z.literal('http'), method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('POST'), url: httpsUrl, headers: z.array(z.object({ name: z.string().regex(/^[A-Za-z0-9-]{1,60}$/), value: z.string().max(500) })).max(10).default([]),
    body: z.string().max(4000).nullish(), save: z.array(z.object({ var: varName, path: z.string().trim().min(1).max(120) })).max(10).default([]), sign_with: z.string().regex(/^[A-Za-z0-9_]{1,40}$/).nullish(), next, error_next: next }),
  z.object({ id, pos, name, type: z.literal('email'), to: z.string().trim().min(3).max(200).refine((v) => v === 'contact' || v === 'assignee' || /^[^\s@{}]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Send to the contact, the assigned person, or an address.'), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(4000), next, error_next: next }),
  z.object({ id, pos, name, type: z.literal('start_bot'), flow_id: uuid, next }),
  z.object({ id, pos, name, type: z.literal('end') }),
]);
export type WfNode = z.infer<typeof nodeSchema>;
const targets = (n: WfNode): string[] => [('next' in n ? n.next : null), ('error_next' in n ? n.error_next : null), ('timeout_next' in n ? n.timeout_next : null), ...(n.type === 'condition' ? [...n.rules.map((r) => r.next), n.else_next] : [])].filter(Boolean) as string[];
const draftSchema = z.object({ nodes: z.array(nodeSchema).max(60) });
export const publishSchema = z.object({ nodes: z.array(nodeSchema).min(1, 'Add at least one step.').max(60) }).superRefine((d, ctx) => {
  const ids = new Set<string>();
  d.nodes.forEach((n, i) => { if (ids.has(n.id)) ctx.addIssue({ code: 'custom', message: `Two steps are called "${n.id}".`, path: ['nodes', i] }); ids.add(n.id); });
  d.nodes.forEach((n, i) => { for (const t of targets(n)) if (!ids.has(t)) ctx.addIssue({ code: 'custom', message: `Step "${n.name || n.id}" goes to "${t}", which does not exist.`, path: ['nodes', i] }); if (targets(n).includes(n.id) && n.type !== 'condition') ctx.addIssue({ code: 'custom', message: `Step "${n.name || n.id}" goes to itself.`, path: ['nodes', i] }); });
});

// ------------------------------------------------------------------ the event bus
const hasWorkflows = new Map<string, number>();       // org → time of the last check that found none (skip writing events nobody listens to)
let kickTimer: NodeJS.Timeout | null = null;
/** Records an event. Workflows react to it on the next pass (straight away outside tests). Never throws. */
export async function emit(orgId: string | null | undefined, type: EventType, phone: string | null, data: Record<string, unknown> = {}) {
  if (!orgId) return;
  await (await import('./developers.js')).queueWebhooks(orgId, type, phone, data);   // Phase 43: outgoing webhooks get every event
  try {
    const none = hasWorkflows.get(orgId);
    if (none && Date.now() - none < 30_000) return;
    const any = await queryOne(`SELECT 1 AS x FROM wa_workflows WHERE org_id = $1 AND status = 'active' LIMIT 1`, [orgId])
      ?? await queryOne(`SELECT 1 AS x FROM wf_runs WHERE org_id = $1 AND status = 'waiting' AND wait_event = $2 LIMIT 1`, [orgId, type]);
    if (!any) { hasWorkflows.set(orgId, Date.now()); return; }
    await exec(`INSERT INTO wf_events (org_id, type, phone, data) VALUES ($1,$2,$3,$4)`, [orgId, type, phone, JSON.stringify(data).slice(0, 8000)]);
    if (env.NODE_ENV !== 'test' && !kickTimer) kickTimer = setTimeout(() => { kickTimer = null; void runWorkflowsOnce().then(() => beat('workflows')).catch((e) => logger.warn({ err: e }, 'workflow pass failed')); }, 300);
  } catch (e) { logger.warn({ err: e }, 'workflow event not recorded'); }
}
export const forgetWorkflowCache = (orgId: string) => hasWorkflows.delete(orgId);

// ------------------------------------------------------------------ runs
const log = (runId: string, step: string | null, kind: string, detail: string | null = null) =>
  exec(`INSERT INTO wf_run_logs (run_id, step_id, kind, detail) VALUES ($1,$2,$3,$4)`, [runId, step, kind, detail ? detail.slice(0, 500) : null]).catch(() => undefined);
async function contactVars(orgId: string, phone: string) {
  const c = await queryOne(`SELECT name, email, city, custom, labels, opted_in_at, last_in_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR) AS window_open,
      EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = $1 AND o.phone = $2) AS opted_out FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  const v: Record<string, string> = { phone, 'contact.phone': phone };
  if (!c) return { v, labels: [] as string[], optedOut: false, optedIn: false, windowOpen: false };
  const nm = String(c.name ?? '').trim();
  Object.assign(v, { name: nm.split(/\s+/)[0] || 'there', 'contact.name': nm, 'contact.first_name': nm.split(/\s+/)[0] ?? '', 'contact.email': c.email ?? '', 'contact.city': c.city ?? '', email: c.email ?? '', city: c.city ?? '' });
  for (const [k, x] of Object.entries(j<Record<string, unknown>>(c.custom, {}))) v[`contact.custom.${k}`] = x == null ? '' : String(x);
  return { v, labels: j<string[]>(c.labels, []), optedOut: !!Number(c.opted_out), optedIn: !!c.opted_in_at, windowOpen: !!Number(c.window_open) };
}
function checkRule(r: z.infer<typeof rule>, ctx: Awaited<ReturnType<typeof contactVars>>, vars: Record<string, string>) {
  const want = String(r.value ?? '');
  if (r.field === 'label') { const has = ctx.labels.some((l) => l.toLowerCase() === want.toLowerCase()); return r.op === 'not_has' ? !has : has; }
  if (r.field === 'consent') { const st = ctx.optedOut ? 'opted_out' : ctx.optedIn ? 'opted_in' : 'unknown'; return r.op === 'is_not' ? st !== want : want === 'not_opted_out' ? !ctx.optedOut : st === want; }
  if (r.field === 'window_open') return (want === 'false') !== ctx.windowOpen;
  const v = r.field.startsWith('var.') ? vars[r.field.slice(4)] ?? '' : r.field.startsWith('event.') ? vars[r.field] ?? '' : ctx.v[r.field] ?? '';
  switch (r.op) {
    case 'is': return v.toLowerCase() === want.toLowerCase(); case 'is_not': return v.toLowerCase() !== want.toLowerCase();
    case 'contains': return !!want && v.toLowerCase().includes(want.toLowerCase());
    case 'is_set': return v !== ''; case 'not_set': return v === '';
    case 'gt': return v !== '' && Number(v) > Number(want); case 'lt': return v !== '' && Number(v) < Number(want);
    default: return false;
  }
}
const BACKOFF = [1, 5, 15]; export const WF_MAX_ATTEMPTS = BACKOFF.length + 1;

/** Runs one node. Returns where to go next, or that the run must wait / retry / stop. */
type Step = { go: string | null; saved?: Record<string, string>; detail?: string } | { wait: Date; go: string | null; event?: string; detail: string } | { fail: StepResult & { ok: false }; error_next?: string | null };
async function step(orgId: string, phone: string, n: WfNode, vars: Record<string, string>, ctx: Awaited<ReturnType<typeof contactVars>>): Promise<Step> {
  const res = (r: StepResult, go: string | null | undefined, err?: string | null): Step => (r.ok ? { go: go ?? null, saved: r.saved, detail: r.detail } : { fail: r, error_next: err ?? null });
  switch (n.type) {
    case 'send_template': return res(await templateStep(orgId, phone, n.template_id, n.params, vars), n.next, n.error_next);
    case 'send_text': {
      if (!/^\+\d{10,15}$/.test(phone) || ctx.optedOut) return res({ ok: false, retriable: false, error: ctx.optedOut ? 'The contact opted out.' : 'Not a WhatsApp number.' }, null, n.error_next);
      if (!ctx.windowOpen) return res({ ok: false, retriable: false, error: 'WhatsApp only allows a free message within 24 hours of the person\'s last message. Use a template.' }, null, n.error_next);
      const { send } = await import('../bots/runtime.js');
      const r = await send(phone, { type: 'text', text: fillVars(n.text, vars) }, { orgId });
      return res(r.ok ? { ok: true, detail: 'message sent' } : { ok: false, retriable: (r as any).retriable ?? false, error: `${(r as any).code ?? ''} ${(r as any).message ?? 'Not sent.'}`.trim() }, n.next, n.error_next);
    }
    case 'wait': return { wait: new Date(Date.now() + n.minutes * 60_000), go: n.next ?? null, detail: `waiting ${n.minutes} min` };
    case 'wait_for': return { wait: new Date(Date.now() + n.timeout_minutes * 60_000), go: n.id, event: n.event, detail: `waiting up to ${n.timeout_minutes} min for ${n.event}` };
    case 'condition': { const i = n.rules.findIndex((r) => checkRule(r, ctx, vars)); return { go: (i >= 0 ? n.rules[i]!.next : n.else_next) ?? null, detail: i >= 0 ? `rule ${i + 1} matched` : 'no rule matched (else)' }; }
    case 'add_label': return res(await changeLabels(orgId, phone, [fillVars(n.label, vars)], []), n.next);
    case 'remove_label': return res(await changeLabels(orgId, phone, [], [fillVars(n.label, vars)]), n.next);
    case 'set_field': return res(await setContactField(orgId, phone, n.field, fillVars(n.value, vars)), n.next);
    case 'assign_team': return res(await assignTeam(orgId, phone, n.team_id, n.auto), n.next);
    case 'set_status': {
      const sets: string[] = []; const p: unknown[] = [orgId, phone];
      if (n.status) { p.push(n.status); sets.push(`conv_status = $${p.length}`, `resolved_at = IF($${p.length} = 'resolved', NOW(3), NULL)`); }
      if (n.priority) { p.push(n.priority); sets.push(`priority = $${p.length}`); }
      if (sets.length) await exec(`UPDATE wa_contacts SET ${sets.join(', ')} WHERE org_id = $1 AND phone = $2`, p);
      publish(orgId, { type: 'chat', phone, detail: 'status' });
      return { go: n.next ?? null, detail: [n.status, n.priority].filter(Boolean).join(', ') || 'no change' };
    }
    case 'http': return res(await httpStep(orgId, { method: n.method, url: n.url, headers: n.headers, body: n.body ?? null, save: n.save, sign_with: n.sign_with ?? null }, vars), n.next, n.error_next);
    case 'email': return res(await emailStep(orgId, phone, n, vars), n.next, n.error_next);
    case 'start_bot': {
      if (!ctx.windowOpen) return res({ ok: false, retriable: false, error: 'A bot can only start within 24 hours of the person\'s last message.' }, null);
      const { startFlowFor } = await import('../bots/runtime.js');
      return res((await startFlowFor(orgId, phone, n.flow_id)) ? { ok: true, detail: 'bot started' } : { ok: false, retriable: false, error: 'The bot is switched off or no longer exists.' }, n.next);
    }
    case 'end': return { go: null, detail: 'end' };
  }
}

/** Walks one run as far as it can go now. */
async function advance(runId: string) {
  const r = await queryOne(`SELECT r.*, w.definition, w.status AS wf_status, w.name AS wf_name FROM wf_runs r JOIN wa_workflows w ON w.id = r.workflow_id WHERE r.id = $1`, [runId]);
  if (!r || !['running', 'waiting'].includes(r.status)) return;
  if (r.wf_status !== 'active') { await exec(`UPDATE wf_runs SET claim_token = NULL WHERE id = $1`, [runId]); return; }   // a paused workflow's runs wait
  const nodes = new Map(j<{ nodes: WfNode[] }>(r.definition, { nodes: [] }).nodes.map((n) => [n.id, n]));
  const vars: Record<string, string> = j(r.vars, {});
  let cur: string | null = r.step_id; let attempts = Number(r.attempts);
  // a wait-for whose time ran out goes to its timeout branch
  if (r.status === 'waiting' && r.wait_event && cur) { const n = nodes.get(cur); await log(runId, cur, 'woke', 'timed out'); cur = n && n.type === 'wait_for' ? n.timeout_next ?? null : null; }
  else if (r.status === 'waiting') await log(runId, cur, 'woke', 'wait over');
  const finish = async (status: 'completed' | 'failed' | 'dead', err: string | null = null) => {
    await exec(`UPDATE wf_runs SET status = $2, step_id = $3, vars = $4, last_error = $5, finished_at = NOW(3), wake_at = NULL, wait_event = NULL, claim_token = NULL WHERE id = $1`, [runId, status, cur, JSON.stringify(vars), err]);
    await log(runId, cur, status === 'completed' ? 'done' : status === 'dead' ? 'dead' : 'error', err);
  };
  for (let guard = 0; guard < 50; guard++) {
    if (!cur) return finish('completed');
    const n = nodes.get(cur); if (!n) return finish('failed', `The step "${cur}" no longer exists in the published workflow.`);
    const ctx = await contactVars(r.org_id, r.phone); Object.assign(vars, ctx.v);
    await log(runId, n.id, 'step', n.name || n.type);
    const out = await step(r.org_id, r.phone, n, vars, ctx);
    if ('wait' in out) {
      await exec(`UPDATE wf_runs SET status = 'waiting', step_id = $2, wake_at = $3, wait_event = $4, vars = $5, attempts = 0, claim_token = NULL WHERE id = $1`, [runId, out.go, out.wait, out.event ?? null, JSON.stringify(vars)]);
      await log(runId, n.id, 'wait', out.detail);
      if (!out.go && !out.event) return finish('completed');
      return;
    }
    if ('fail' in out) {
      attempts++;
      if (out.fail.retriable && attempts < WF_MAX_ATTEMPTS) {
        await exec(`UPDATE wf_runs SET status = 'running', step_id = $2, attempts = $3, last_error = $4, wake_at = DATE_ADD(NOW(3), INTERVAL $5 MINUTE), vars = $6, claim_token = NULL WHERE id = $1`, [runId, n.id, attempts, out.fail.error.slice(0, 500), BACKOFF[attempts - 1], JSON.stringify(vars)]);
        await log(runId, n.id, 'retry', `${out.fail.error} (try ${attempts} of ${WF_MAX_ATTEMPTS}, again in ${BACKOFF[attempts - 1]} min)`); return;
      }
      if (out.error_next) { await log(runId, n.id, 'error', `${out.fail.error} → error branch`); cur = out.error_next; attempts = 0; continue; }
      return finish(out.fail.retriable ? 'dead' : 'failed', out.fail.error);
    }
    Object.assign(vars, Object.fromEntries(Object.entries(out.saved ?? {}).map(([k, v]) => [k, v])));
    await log(runId, n.id, n.type === 'condition' ? 'branch' : 'ok', out.detail ?? null);
    attempts = 0; cur = out.go;
    await exec(`UPDATE wf_runs SET step_id = $2, vars = $3, attempts = 0, last_error = NULL WHERE id = $1`, [runId, cur, JSON.stringify(vars)]);
  }
  await finish('failed', 'More than 50 steps in a row without a wait; the workflow may loop.');
}

async function startRun(wf: any, phone: string, eventId: number | null, data: Record<string, unknown>, note: string | null = null) {
  const nodes = j<{ nodes: WfNode[] }>(wf.definition, { nodes: [] }).nodes; if (!nodes.length) return null;
  const runId = newId(); const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) if (v != null && typeof v !== 'object') vars[`event.${k}`] = String(v).slice(0, 500);
  await exec(`INSERT INTO wf_runs (id, org_id, workflow_id, version, phone, status, step_id, vars, event_id) VALUES ($1,$2,$3,$4,$5,'running',$6,$7,$8)`, [runId, wf.org_id, wf.id, wf.version, phone, nodes[0]!.id, JSON.stringify(vars), eventId]);
  await log(runId, null, 'start', note ?? `started by ${wf.trigger_event}`);
  return runId;
}
/** Re-entry: never two live runs for one person; "once" ever; "after_days" N days after the last start. */
async function mayStart(wf: any, phone: string) {
  if (await queryOne(`SELECT 1 AS x FROM wf_runs WHERE workflow_id = $1 AND phone = $2 AND status IN ('running','waiting') LIMIT 1`, [wf.id, phone])) return false;
  if (wf.reentry === 'always') return true;
  const last = await queryOne(`SELECT started_at FROM wf_runs WHERE workflow_id = $1 AND phone = $2 ORDER BY started_at DESC LIMIT 1`, [wf.id, phone]);
  if (!last) return true;
  if (wf.reentry === 'once') return false;
  return new Date(last.started_at).getTime() < Date.now() - Number(wf.reentry_days ?? 1) * 86400_000;
}

/** One pass: hand new events to workflows (start runs, wake waiting runs), then move every run that is due. Safe to run in several processes. */
export async function runWorkflowsOnce() {
  const stats = { events: 0, started: 0, woken: 0, advanced: 0 };
  const events = await query(`SELECT id, org_id, type, phone, data FROM wf_events WHERE processed_at IS NULL ORDER BY id LIMIT 200`);
  for (const e of events) {
    const claimed: any = await exec(`UPDATE wf_events SET processed_at = NOW(3) WHERE id = $1 AND processed_at IS NULL`, [e.id]); if (!claimed.affectedRows) continue;
    stats.events++; const data = j<Record<string, unknown>>(e.data, {});
    if (!e.phone) continue;
    for (const w of await query(`SELECT r.id, r.step_id, w.definition FROM wf_runs r JOIN wa_workflows w ON w.id = r.workflow_id WHERE r.org_id = $1 AND r.phone = $2 AND r.status = 'waiting' AND r.wait_event = $3`, [e.org_id, e.phone, e.type])) {
      const n = j<{ nodes: WfNode[] }>(w.definition, { nodes: [] }).nodes.find((x) => x.id === w.step_id);
      if (!n || n.type !== 'wait_for' || !matches(n.match, data)) continue;
      const vars = Object.fromEntries(Object.entries(data).filter(([, v]) => v != null && typeof v !== 'object').map(([k, v]) => [`event.${k}`, String(v).slice(0, 500)]));
      const r: any = await exec(`UPDATE wf_runs SET status = 'running', step_id = $2, wake_at = NULL, wait_event = NULL, vars = JSON_MERGE_PATCH(COALESCE(vars, JSON_OBJECT()), $3) WHERE id = $1 AND status = 'waiting'`, [w.id, n.next ?? null, JSON.stringify(vars)]);
      if (r.affectedRows) { stats.woken++; await log(w.id, n.id, 'woke', `${e.type} arrived`); }
    }
    for (const wf of await query(`SELECT * FROM wa_workflows WHERE org_id = $1 AND status = 'active' AND trigger_event = $2`, [e.org_id, e.type])) {
      if (!matches(j(wf.trigger_match, null), data) || !(await mayStart(wf, e.phone))) continue;
      if (await startRun(wf, e.phone, Number(e.id), data)) stats.started++;
    }
  }
  await exec(`UPDATE wf_runs SET claim_token = NULL WHERE claim_token IS NOT NULL AND claimed_at < DATE_SUB(NOW(3), INTERVAL 5 MINUTE)`);
  const token = newId();
  await exec(`UPDATE wf_runs r JOIN wa_workflows w ON w.id = r.workflow_id AND w.status = 'active' SET r.claim_token = $1, r.claimed_at = NOW(3)
      WHERE r.claim_token IS NULL AND ((r.status = 'running' AND (r.wake_at IS NULL OR r.wake_at <= NOW(3))) OR (r.status = 'waiting' AND r.wake_at <= NOW(3)))`, [token]);
  for (const r of await query(`SELECT id FROM wf_runs WHERE claim_token = $1 ORDER BY started_at LIMIT 200`, [token])) {
    try { await advance(r.id); stats.advanced++; } catch (e) { logger.error({ err: e }, 'workflow run failed'); await exec(`UPDATE wf_runs SET status = 'dead', last_error = 'Unexpected error', claim_token = NULL WHERE id = $1`, [r.id]); await log(r.id, null, 'dead', 'Unexpected error'); }
  }
  await exec(`UPDATE wf_runs SET claim_token = NULL WHERE claim_token = $1`, [token]);
  if (Math.random() < 0.02) await exec(`DELETE FROM wf_events WHERE created_at < DATE_SUB(NOW(3), INTERVAL 30 DAY) LIMIT 5000`).catch(() => undefined);
  return stats;
}
let timer: NodeJS.Timeout | null = null; let busy = false;
export function startWorkflowWorker(everyMs = 15_000) {
  if (timer) return; timer = setInterval(() => { if (busy) return; busy = true; runWorkflowsOnce().catch((e) => logger.warn({ err: e }, 'workflow pass failed')).finally(() => { busy = false; }); }, everyMs); timer.unref?.();
}
export function stopWorkflowWorker() { if (timer) clearInterval(timer); timer = null; }

// ------------------------------------------------------------------ API
const wfBody = z.object({ name: z.string().trim().min(2).max(120), description: z.string().trim().max(300).nullish(), trigger_event: z.enum(EVENTS), trigger_match: matchSchema,
  reentry: z.enum(['once', 'always', 'after_days']).default('once'), reentry_days: z.number().int().min(1).max(365).nullish(), draft: draftSchema.nullish() });
const shape = (r: any) => ({ ...r, trigger_match: j(r.trigger_match, null), definition: j(r.definition, { nodes: [] }), draft_definition: j(r.draft_definition, null), has_draft: !!r.draft_definition });
async function own(req: any, wid: string) { const w = await queryOne(`SELECT * FROM wa_workflows WHERE id = $1 AND org_id = $2`, [wid, orgIdOf(req)]); if (!w) throw notFound('Workflow'); return w; }
async function checkRefs(orgId: string, nodes: WfNode[]) {
  for (const n of nodes) {
    if (n.type === 'send_template' && !(await queryOne(`SELECT 1 AS x FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [n.template_id, orgId]))) throw badRequest(`Step "${n.name || n.id}": unknown template.`);
    if (n.type === 'assign_team' && !(await queryOne(`SELECT 1 AS x FROM inbox_teams WHERE id = $1 AND org_id = $2`, [n.team_id, orgId]))) throw badRequest(`Step "${n.name || n.id}": unknown team.`);
    if (n.type === 'start_bot' && !(await queryOne(`SELECT 1 AS x FROM wa_flows WHERE id = $1 AND org_id = $2`, [n.flow_id, orgId]))) throw badRequest(`Step "${n.name || n.id}": unknown bot.`);
  }
}

workflowsRouter.get('/workflows', read, wrap(async (req, res) => {
  const rows = await query(`SELECT w.id, w.name, w.description, w.status, w.trigger_event, w.trigger_match, w.reentry, w.reentry_days, w.version, w.published_at, w.updated_at, w.draft_definition IS NOT NULL AS has_draft,
      (SELECT COUNT(*) FROM wf_runs r WHERE r.workflow_id = w.id AND r.status IN ('running','waiting')) AS live,
      (SELECT COUNT(*) FROM wf_runs r WHERE r.workflow_id = w.id AND r.status = 'completed') AS completed,
      (SELECT COUNT(*) FROM wf_runs r WHERE r.workflow_id = w.id AND r.status IN ('failed','dead')) AS problems
      FROM wa_workflows w WHERE w.org_id = $1 ORDER BY w.status = 'active' DESC, w.updated_at DESC`, [orgIdOf(req)]);
  ok(res, rows.map((r: any) => ({ ...r, trigger_match: j(r.trigger_match, null), has_draft: !!Number(r.has_draft), live: Number(r.live), completed: Number(r.completed), problems: Number(r.problems) })));
}));
workflowsRouter.post('/workflows', manage, wrap(async (req, res) => {
  const b = parse(wfBody, req.body); const orgId = orgIdOf(req); const wid = newId();
  if (b.reentry === 'after_days' && !b.reentry_days) throw badRequest('Say after how many days a person can go through it again.');
  if (b.draft) await checkRefs(orgId, b.draft.nodes);
  await exec(`INSERT INTO wa_workflows (id, org_id, name, description, trigger_event, trigger_match, definition, draft_definition, reentry, reentry_days, created_by) VALUES ($1,$2,$3,$4,$5,$6,'{"nodes":[]}',$7,$8,$9,$10)`,
    [wid, orgId, b.name, b.description ?? null, b.trigger_event, b.trigger_match ? JSON.stringify(b.trigger_match) : null, JSON.stringify(b.draft ?? { nodes: [] }), b.reentry, b.reentry_days ?? null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.workflow_created', entityType: 'wa_workflow', entityId: wid, next: { name: b.name, trigger: b.trigger_event }, req });
  ok(res, { id: wid }, undefined, 201);
}));
workflowsRouter.get('/workflows/:id', read, wrap(async (req, res) => ok(res, shape(await own(req, parse(uuid, req.params.id))))));
/** Saves the settings and the draft. The published version keeps running until "Publish". */
workflowsRouter.put('/workflows/:id', manage, wrap(async (req, res) => {
  const w = await own(req, parse(uuid, req.params.id)); const b = parse(wfBody, req.body);
  if (b.reentry === 'after_days' && !b.reentry_days) throw badRequest('Say after how many days a person can go through it again.');
  if (b.draft) await checkRefs(w.org_id, b.draft.nodes);
  await exec(`UPDATE wa_workflows SET name = $2, description = $3, trigger_event = $4, trigger_match = $5, reentry = $6, reentry_days = $7, draft_definition = COALESCE($8, draft_definition) WHERE id = $1`,
    [w.id, b.name, b.description ?? null, b.trigger_event, b.trigger_match ? JSON.stringify(b.trigger_match) : null, b.reentry, b.reentry_days ?? null, b.draft ? JSON.stringify(b.draft) : null]);
  ok(res, { id: w.id, saved: true });
}));
workflowsRouter.post('/workflows/:id/publish', manage, wrap(async (req, res) => {
  const w = await own(req, parse(uuid, req.params.id)); const draft = j(w.draft_definition, null);
  if (!draft) throw conflict('There are no unpublished changes.', 'NO_DRAFT');
  const d = publishSchema.safeParse(draft); if (!d.success) throw badRequest(d.error.issues[0]?.message ?? 'The workflow has a problem.');
  await checkRefs(w.org_id, d.data.nodes);
  if (w.status !== 'active' && w.status !== 'paused') await assertWithin(w.org_id, 'workflows');
  await exec(`UPDATE wa_workflows SET definition = $2, draft_definition = NULL, version = version + 1, status = IF(status = 'paused', 'paused', 'active'), published_at = NOW(3), published_by = $3 WHERE id = $1`, [w.id, JSON.stringify(d.data), req.user!.id]);
  forgetWorkflowCache(w.org_id);
  await audit({ orgId: w.org_id, actor: req.user, action: 'engage.workflow_published', entityType: 'wa_workflow', entityId: w.id, next: { version: Number(w.version) + 1, nodes: d.data.nodes.length }, req });
  ok(res, { version: Number(w.version) + 1, status: w.status === 'paused' ? 'paused' : 'active' });
}));
workflowsRouter.delete('/workflows/:id/draft', manage, wrap(async (req, res) => { const w = await own(req, parse(uuid, req.params.id)); await exec(`UPDATE wa_workflows SET draft_definition = NULL WHERE id = $1`, [w.id]); ok(res, { discarded: true }); }));
workflowsRouter.post('/workflows/:id/status', manage, wrap(async (req, res) => {
  const w = await own(req, parse(uuid, req.params.id)); const b = parse(z.object({ status: z.enum(['active', 'paused']) }), req.body);
  if (b.status === 'active' && !Number(w.version)) throw conflict('Publish the workflow first.', 'NOT_PUBLISHED');
  if (b.status === 'active' && w.status !== 'active') await assertWithin(w.org_id, 'workflows');
  await exec(`UPDATE wa_workflows SET status = $2 WHERE id = $1`, [w.id, b.status]); forgetWorkflowCache(w.org_id);
  await audit({ orgId: w.org_id, actor: req.user, action: b.status === 'active' ? 'engage.workflow_resumed' : 'engage.workflow_paused', entityType: 'wa_workflow', entityId: w.id, req });
  ok(res, { status: b.status });
}));
workflowsRouter.delete('/workflows/:id', manage, wrap(async (req, res) => {
  const w = await own(req, parse(uuid, req.params.id));
  if (w.status === 'active') throw conflict('Pause the workflow before deleting it.', 'ACTIVE');
  if (await queryOne(`SELECT 1 AS x FROM wf_runs WHERE workflow_id = $1 AND status IN ('running','waiting') LIMIT 1`, [w.id])) throw conflict('Some people are still part-way through it. Cancel their runs first.', 'LIVE_RUNS');
  await exec(`DELETE FROM wa_workflows WHERE id = $1`, [w.id]);
  await audit({ orgId: w.org_id, actor: req.user, action: 'engage.workflow_deleted', entityType: 'wa_workflow', entityId: w.id, next: { name: w.name }, req });
  ok(res, { deleted: true });
}));
/** Start the published workflow for one contact now (to try it, or by hand). Re-entry rules are skipped; a live run is not doubled. */
workflowsRouter.post('/workflows/:id/start', manage, limit('workflow start', 60), wrap(async (req, res) => {
  const w = await own(req, parse(uuid, req.params.id)); const b = parse(z.object({ phone: z.string().trim().min(8).max(20), data: z.record(z.string(), z.union([z.string().max(500), z.number(), z.boolean()])).default({}) }), req.body);
  if (!Number(w.version)) throw conflict('Publish the workflow first.', 'NOT_PUBLISHED');
  const phone = toE164(b.phone); if (!phone) throw badRequest('Enter a valid mobile number with the country code.');
  if (await queryOne(`SELECT 1 AS x FROM wf_runs WHERE workflow_id = $1 AND phone = $2 AND status IN ('running','waiting')`, [w.id, phone])) throw conflict('This person is already part-way through this workflow.', 'LIVE_RUN');
  const runId = await startRun(w, phone, null, b.data, `started by ${req.user!.fullName ?? 'a team member'}`);
  await audit({ orgId: w.org_id, actor: req.user, action: 'engage.workflow_started', entityType: 'wa_workflow', entityId: w.id, next: { phone: phone.replace(/\d(?=\d{4})/g, '•') }, req });
  if (env.NODE_ENV !== 'test' && runId) void advance(runId).catch(() => undefined);
  ok(res, { run_id: runId }, undefined, 201);
}));
workflowsRouter.get('/workflows/:id/runs', read, wrap(async (req, res) => {
  const w = await own(req, parse(uuid, req.params.id)); const q = parse(z.object({ status: z.string().max(10).optional() }), req.query);
  const p: unknown[] = [w.id]; let where = 'r.workflow_id = $1'; if (q.status) { p.push(q.status); where += ` AND r.status = $${p.length}`; }
  ok(res, await query(`SELECT r.id, r.phone, c.name, r.status, r.step_id, r.version, r.attempts, r.last_error, r.wake_at, r.wait_event, r.started_at, r.finished_at FROM wf_runs r LEFT JOIN wa_contacts c ON c.org_id = r.org_id AND c.phone = r.phone WHERE ${where} ORDER BY r.started_at DESC LIMIT 200`, p));
}));
workflowsRouter.get('/workflow-runs/:id', read, wrap(async (req, res) => {
  const r = await queryOne(`SELECT r.*, w.name AS workflow, c.name FROM wf_runs r JOIN wa_workflows w ON w.id = r.workflow_id LEFT JOIN wa_contacts c ON c.org_id = r.org_id AND c.phone = r.phone WHERE r.id = $1 AND r.org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r) throw notFound('Run');
  const { claim_token, claimed_at, vars, ...rest } = r;
  ok(res, { ...rest, vars: Object.fromEntries(Object.entries(j<Record<string, string>>(vars, {})).filter(([k]) => !k.startsWith('_'))), logs: await query(`SELECT step_id, kind, detail, at FROM wf_run_logs WHERE run_id = $1 ORDER BY id`, [r.id]) });
}));
/** The dead-letter list: runs that stopped on an error. */
workflowsRouter.get('/workflow-dead-letter', read, wrap(async (req, res) => {
  ok(res, await query(`SELECT r.id, r.workflow_id, w.name AS workflow, r.phone, c.name, r.status, r.step_id, r.attempts, r.last_error, r.finished_at FROM wf_runs r JOIN wa_workflows w ON w.id = r.workflow_id LEFT JOIN wa_contacts c ON c.org_id = r.org_id AND c.phone = r.phone
      WHERE r.org_id = $1 AND r.status IN ('failed','dead') ORDER BY r.finished_at DESC LIMIT 200`, [orgIdOf(req)]));
}));
workflowsRouter.post('/workflow-runs/:id/retry', manage, wrap(async (req, res) => {
  const r = await queryOne(`SELECT id, org_id, status FROM wf_runs WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!r) throw notFound('Run');
  if (!['failed', 'dead'].includes(r.status)) throw conflict('Only a run that stopped on an error can be retried.', 'BAD_STATE');
  await exec(`UPDATE wf_runs SET status = 'running', attempts = 0, wake_at = NULL, finished_at = NULL, claim_token = NULL WHERE id = $1`, [r.id]);
  await log(r.id, null, 'note', `retried by ${req.user!.fullName ?? 'a team member'}`);
  await audit({ orgId: r.org_id, actor: req.user, action: 'engage.workflow_run_retried', entityType: 'wf_run', entityId: r.id, req });
  ok(res, { status: 'running' });
}));
workflowsRouter.post('/workflow-runs/:id/cancel', manage, wrap(async (req, res) => {
  const r = await queryOne(`SELECT id, org_id, status FROM wf_runs WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!r) throw notFound('Run');
  if (!['running', 'waiting', 'failed', 'dead'].includes(r.status)) throw conflict('This run has already ended.', 'BAD_STATE');
  await exec(`UPDATE wf_runs SET status = 'cancelled', finished_at = NOW(3), wake_at = NULL, wait_event = NULL, claim_token = NULL WHERE id = $1`, [r.id]);
  await log(r.id, null, 'note', `cancelled by ${req.user!.fullName ?? 'a team member'}`); ok(res, { status: 'cancelled' });
}));
/** Another system (or a person) reports something that happened to a contact: a custom event workflows can start from or wait for. */
workflowsRouter.post('/workflow-events', manage, limit('workflow event', 300), wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(1).max(60).regex(/^[\w.:-]+$/, 'Event names use letters, digits, _ . : and -.'), phone: z.string().trim().min(8).max(20), data: z.record(z.string(), z.union([z.string().max(500), z.number(), z.boolean()])).default({}) }), req.body);
  const phone = toE164(b.phone); if (!phone) throw badRequest('Enter a valid mobile number with the country code.');
  forgetWorkflowCache(orgIdOf(req));
  await emit(orgIdOf(req), 'custom', phone, { ...b.data, name: b.name });
  ok(res, { accepted: true }, undefined, 202);
}));
workflowsRouter.get('/workflow-events', read, wrap(async (req, res) => {
  ok(res, (await query(`SELECT id, type, phone, data, processed_at, created_at FROM wf_events WHERE org_id = $1 ORDER BY id DESC LIMIT 100`, [orgIdOf(req)])).map((e: any) => ({ ...e, data: j(e.data, {}) })));
}));
// secrets: names and a hint only, ever
workflowsRouter.get('/workflow-secrets', read, wrap(async (req, res) => ok(res, (await query(`SELECT name, value_enc, updated_at FROM wf_secrets WHERE org_id = $1 ORDER BY name`, [orgIdOf(req)])).map((s: any) => ({ name: s.name, hint: hint(open(s.value_enc)), updated_at: s.updated_at })))));
workflowsRouter.put('/workflow-secrets', manage, wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{0,39}$/, 'Use capital letters, digits and _ (e.g. CRM_TOKEN).'), value: z.string().min(1).max(2000) }), req.body); const orgId = orgIdOf(req);
  await exec(`INSERT INTO wf_secrets (id, org_id, name, value_enc, created_by) VALUES ($1,$2,$3,$4,$5) ON DUPLICATE KEY UPDATE value_enc = VALUES(value_enc)`, [newId(), orgId, b.name, seal(b.value), req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.secret_saved', entityType: 'wf_secret', entityId: b.name, req });
  ok(res, { name: b.name, hint: hint(b.value) });
}));
workflowsRouter.delete('/workflow-secrets/:name', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const n = String(req.params.name).toUpperCase().slice(0, 40);
  const r: any = await exec(`DELETE FROM wf_secrets WHERE org_id = $1 AND name = $2`, [orgId, n]); if (!r.affectedRows) throw notFound('Secret');
  await audit({ orgId, actor: req.user, action: 'engage.secret_deleted', entityType: 'wf_secret', entityId: n, req }); ok(res, { deleted: true });
}));
