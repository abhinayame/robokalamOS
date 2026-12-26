import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { appUrl } from '../../lib/appurl.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { isConfigured as waConfigured, sendTemplateMessage } from '../comms/aisensy.js';
import { render, resolvePeople } from '../comms/audience.js';
import { logOut, templateLogMessage } from './runtime.js';

/**
 * Phase 33 (mounted inside /api/bots): drip sequences. A sequence is a few approved WhatsApp templates sent on set days after a trigger
 * (a new enquiry, a workshop no-show, a workshop attended, or adding a family by hand). Each family stops getting it as soon as they book,
 * reply (optional), join a batch, are marked lost, or reply STOP. Only families who trigger it after it was switched on are enrolled.
 */
export const sequencesRouter = Router();
const read = requireAnyPerm('comms:manage', 'crm:read');
const manage = requirePerm('comms:manage');

export const TRIGGERS = ['new_enquiry', 'demo_no_show', 'demo_attended', 'manual'] as const;
export const SEQ_TOKENS = ['parent_name', 'learner_first_name', 'learner_name', 'org_name', 'booking_link', 'next_demo'] as const;
const stepSchema = z.object({ day: z.number().int().min(0).max(90), hour: z.number().int().min(6).max(21), template_id: uuid, variables: z.array(z.string().trim().max(500)).max(10).default([]) });
const seqSchema = z.object({
  name: z.string().trim().min(2).max(120), trigger_type: z.enum(TRIGGERS), stop_on_reply: z.boolean().default(true),
  steps: z.array(stepSchema).min(1).max(10).refine((s) => s.every((x, i) => i === 0 || x.day >= s[i - 1]!.day), 'Steps must be in order of day.'),
});
type SeqStep = z.infer<typeof stepSchema>;
const stepsOf = (v: unknown): SeqStep[] => (typeof v === 'string' ? JSON.parse(v || '[]') : (v as SeqStep[]) ?? []);

// ------------------------------------------------------------------ time: "day N at H o'clock" in the school's time zone
function tzOffsetMs(at: number, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour! % 24, +p.minute!, +p.second!) - Math.floor(at / 1000) * 1000;
}
/** The moment for a step: the start day (local) plus `day` days, at `hour` local. Never before the start itself. */
export function stepAt(start: Date, day: number, hour: number, tz: string) {
  const local = new Date(start.getTime() + tzOffsetMs(start.getTime(), tz));
  const guess = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + day, hour);
  const at = new Date(guess - tzOffsetMs(guess, tz));
  return at < start ? start : at;
}

// ------------------------------------------------------------------ API
const load = async (orgId: string, id: string) => { const s = await queryOne(`SELECT * FROM wa_sequences WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!s) throw notFound('Sequence'); return { ...s, steps: stepsOf(s.steps), stop_on_reply: !!s.stop_on_reply, active: !!s.active }; };
async function checkTemplates(orgId: string, steps: SeqStep[]) {
  for (const [i, s] of steps.entries()) {
    const t = await queryOne(`SELECT name, status, aisensy_campaign_name, variable_names FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [s.template_id, orgId]);
    if (!t) throw badRequest(`Step ${i + 1}: choose a template.`);
    const need = (typeof t.variable_names === 'string' ? JSON.parse(t.variable_names || '[]') : t.variable_names ?? []).length;
    if (s.variables.length !== need || s.variables.some((v) => !v)) throw badRequest(`Step ${i + 1}: "${t.name}" needs ${need} value${need === 1 ? '' : 's'}.`);
    const bad = s.variables.flatMap((v) => [...v.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]!)).find((k) => !(SEQ_TOKENS as readonly string[]).includes(k));
    if (bad) throw badRequest(`Step ${i + 1}: {${bad}} is not available here.`);
  }
}

sequencesRouter.get('/sequences', read, wrap(async (req, res) => {
  const rows = await query(`SELECT s.id, s.name, s.trigger_type, s.steps, s.stop_on_reply, s.active, s.activated_at, s.updated_at, r.running, r.finished, r.stopped, r.sent, r.booked, r.enrolled, r.replied
      FROM wa_sequences s LEFT JOIN (SELECT sequence_id, SUM(status = 'active') AS running, SUM(status = 'done') AS finished, SUM(status = 'stopped') AS stopped, SUM(sent) AS sent,
        SUM(stop_reason = 'booked') AS booked, SUM(stop_reason = 'enrolled') AS enrolled, SUM(stop_reason = 'replied') AS replied FROM wa_sequence_runs WHERE org_id = $1 GROUP BY sequence_id) r ON r.sequence_id = s.id
      WHERE s.org_id = $1 ORDER BY s.created_at DESC`, [orgIdOf(req)]);
  ok(res, rows.map((r: any) => ({ ...r, steps: stepsOf(r.steps), stop_on_reply: !!r.stop_on_reply, active: !!r.active,
    stats: { running: Number(r.running ?? 0), finished: Number(r.finished ?? 0), stopped: Number(r.stopped ?? 0), sent: Number(r.sent ?? 0), booked: Number(r.booked ?? 0), enrolled: Number(r.enrolled ?? 0), replied: Number(r.replied ?? 0) } })));
}));
sequencesRouter.get('/sequences/:id', read, wrap(async (req, res) => {
  const s = await load(orgIdOf(req), parse(uuid, req.params.id));
  const runs = await query(`SELECT r.id, r.learner_id, l.full_name AS learner, r.phone, r.sent, r.status, r.stop_reason, r.next_at, r.started_at, r.last_sent_at
      FROM wa_sequence_runs r JOIN learners l ON l.id = r.learner_id WHERE r.sequence_id = $1 ORDER BY r.started_at DESC LIMIT 200`, [s.id]);
  ok(res, { ...s, runs });
}));
sequencesRouter.post('/sequences', manage, wrap(async (req, res) => {
  const b = parse(seqSchema, req.body); const orgId = orgIdOf(req); await checkTemplates(orgId, b.steps); const id = newId();
  await exec(`INSERT INTO wa_sequences (id, org_id, name, trigger_type, steps, stop_on_reply, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, b.name, b.trigger_type, JSON.stringify(b.steps), b.stop_on_reply, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'sequence.created', entityType: 'wa_sequence', entityId: id, next: { name: b.name, trigger: b.trigger_type }, req });
  ok(res, { id }, undefined, 201);
}));
sequencesRouter.put('/sequences/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await load(orgId, parse(uuid, req.params.id)); const b = parse(seqSchema, req.body); await checkTemplates(orgId, b.steps);
  await exec(`UPDATE wa_sequences SET name = $3, trigger_type = $4, steps = $5, stop_on_reply = $6 WHERE id = $1 AND org_id = $2`, [s.id, orgId, b.name, b.trigger_type, JSON.stringify(b.steps), b.stop_on_reply]);
  // families part-way through keep their progress; any beyond the new last step finish
  await exec(`UPDATE wa_sequence_runs SET status = 'done', next_at = NULL WHERE sequence_id = $1 AND status = 'active' AND step_index >= $2`, [s.id, b.steps.length]);
  ok(res, { saved: true });
}));
sequencesRouter.put('/sequences/:id/active', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await load(orgId, parse(uuid, req.params.id)); const on = parse(z.object({ active: z.boolean() }), req.body).active;
  if (on && !waConfigured()) throw conflict('WhatsApp is not connected on the server.', 'NOT_CONFIGURED');
  if (on) await checkTemplates(orgId, s.steps);
  // switching on starts a fresh window: only families who trigger it from now on are enrolled
  await exec(`UPDATE wa_sequences SET active = $3, activated_at = IF($3, NOW(3), activated_at) WHERE id = $1 AND org_id = $2`, [s.id, orgId, on]);
  await audit({ orgId, actor: req.user, action: on ? 'sequence.started' : 'sequence.paused', entityType: 'wa_sequence', entityId: s.id, next: { active: on }, req });
  ok(res, { active: on });
}));
sequencesRouter.delete('/sequences/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await load(orgId, parse(uuid, req.params.id));
  await exec(`DELETE FROM wa_sequence_runs WHERE sequence_id = $1`, [s.id]); await exec(`DELETE FROM wa_sequences WHERE id = $1`, [s.id]);
  ok(res, { deleted: true });
}));
/** Add families by hand (any trigger): learner ids, e.g. from a lead list. Already-enrolled families are skipped. */
sequencesRouter.post('/sequences/:id/enrol', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await load(orgId, parse(uuid, req.params.id));
  const ids = parse(z.object({ learner_ids: z.array(uuid).min(1).max(500) }), req.body).learner_ids;
  const tz = await tzOf(orgId); let added = 0;
  for (const id of ids) {
    if (!(await queryOne(`SELECT 1 AS x FROM learners WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [id, orgId]))) continue;
    added += await enrol(orgId, s, id, tz);
  }
  ok(res, { added });
}));
sequencesRouter.post('/sequences/:id/runs/:run/stop', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await load(orgId, parse(uuid, req.params.id));
  await exec(`UPDATE wa_sequence_runs SET status = 'stopped', stop_reason = 'manual', next_at = NULL WHERE id = $1 AND sequence_id = $2 AND status = 'active'`, [parse(uuid, req.params.run), s.id]);
  ok(res, { stopped: true });
}));

// ------------------------------------------------------------------ the worker
const tzOf = async (orgId: string) => String((await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone || 'Asia/Kolkata');
async function enrol(orgId: string, s: { id: string; steps: SeqStep[] }, learnerId: string, tz: string, start = new Date()) {
  const first = s.steps[0]; if (!first) return 0;
  const r = await exec(`INSERT IGNORE INTO wa_sequence_runs (id, org_id, sequence_id, learner_id, next_at, started_at) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, s.id, learnerId, stepAt(start, first.day, first.hour, tz), start]);
  return r.affectedRows > 0 ? 1 : 0;
}

/** New families for each switched-on sequence: only events since it was switched on, at most 7 days back. */
async function enrolNew() {
  const seqs = await query(`SELECT s.id, s.org_id, s.trigger_type, s.steps, s.activated_at FROM wa_sequences s WHERE s.active = TRUE AND s.trigger_type <> 'manual'`);
  let added = 0;
  for (const raw of seqs) {
    const s = { ...raw, steps: stepsOf(raw.steps) }; const tz = await tzOf(s.org_id);
    const since = `GREATEST($2, DATE_SUB(NOW(3), INTERVAL 7 DAY))`; const notIn = `NOT EXISTS (SELECT 1 FROM wa_sequence_runs x WHERE x.sequence_id = $3 AND x.learner_id = t.learner_id)`;
    const sql = s.trigger_type === 'new_enquiry'
      ? `SELECT t.learner_id, t.enquiry_at AS at FROM crm_leads t WHERE t.org_id = $1 AND t.enquiry_at >= ${since} AND ${notIn}`
      : `SELECT t.learner_id, MAX(COALESCE(t.status_changed_at, t.created_at)) AS at FROM demo_bookings t WHERE t.org_id = $1 AND t.status = '${s.trigger_type === 'demo_no_show' ? 'no_show' : 'attended'}' AND COALESCE(t.status_changed_at, t.created_at) >= ${since} AND ${notIn} GROUP BY t.learner_id`;
    for (const r of await query(`${sql} LIMIT 500`, [s.org_id, s.activated_at, s.id])) added += await enrol(s.org_id, s, r.learner_id, tz, new Date(Math.min(Date.now(), new Date(r.at).getTime())));
  }
  return added;
}

/** Why a family should stop getting a sequence now, if they should. */
async function stopReason(run: any, trigger: string, stopOnReply: boolean, phone: string | null) {
  const l = run.learner_id;
  if (await queryOne(`SELECT 1 AS x FROM learner_batch_memberships WHERE learner_id = $1 AND status = 'active' LIMIT 1`, [l]) || await queryOne(`SELECT 1 AS x FROM crm_leads WHERE learner_id = $1 AND converted_at IS NOT NULL LIMIT 1`, [l])) return 'enrolled';
  if (await queryOne(`SELECT 1 AS x FROM crm_leads WHERE learner_id = $1 AND lead_status IN ('not_interested','lost') LIMIT 1`, [l])) return 'closed';
  if (trigger !== 'demo_attended' && await queryOne(`SELECT 1 AS x FROM demo_bookings WHERE learner_id = $1 AND created_at > $2 AND status IN ('pending_payment','booked','attended') LIMIT 1`, [l, run.started_at])) return 'booked';
  if (stopOnReply && phone && await queryOne(`SELECT 1 AS x FROM wa_conversation WHERE org_id = $1 AND phone = $2 AND direction = 'in' AND created_at > $3 LIMIT 1`, [run.org_id, phone, run.started_at])) return 'replied';
  return null;
}

async function nextDemo(orgId: string, tz: string) {
  const n = await queryOne(`SELECT s.starts_at FROM demo_slots s WHERE s.org_id = $1 AND s.status = 'open' AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 30 MINUTE)
      AND s.capacity > (SELECT COUNT(*) FROM demo_bookings x WHERE x.slot_id = s.id AND x.status IN ('pending_payment','booked','attended')) ORDER BY s.starts_at LIMIT 1`, [orgId]);
  return n ? new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(n.starts_at)) : 'coming soon';
}

/** Sends every step that is due (one per family per pass) and moves each family on, or stops them. */
export async function runSequencesOnce() {
  const added = await enrolNew();
  const due = await query(`SELECT r.*, s.steps, s.trigger_type, s.stop_on_reply, s.name AS seq_name, o.name AS org_name, o.slug, o.timezone FROM wa_sequence_runs r
      JOIN wa_sequences s ON s.id = r.sequence_id AND s.active = TRUE JOIN organizations o ON o.id = r.org_id
     WHERE r.status = 'active' AND r.next_at <= NOW(3) ORDER BY r.next_at LIMIT 200`);
  let sent = 0; let stopped = 0;
  const finish = async (id: string, status: 'done' | 'stopped', why: string | null) => { await exec(`UPDATE wa_sequence_runs SET status = $2, stop_reason = $3, next_at = NULL WHERE id = $1`, [id, status, why]); if (status === 'stopped') stopped++; };
  for (const r of due) {
    const steps = stepsOf(r.steps); const step = steps[r.step_index]; const tz = String(r.timezone || 'Asia/Kolkata');
    if (!step) { await finish(r.id, 'done', null); continue; }
    const people = await resolvePeople(r.org_id, [r.learner_id], 'parents', undefined, { oneMessagePerPhone: false });
    const who = people.recipients[0];
    if (!who) { await finish(r.id, 'stopped', people.skipped[0]?.reason === 'opted_out' ? 'opted_out' : 'no_phone'); continue; }
    const why = await stopReason(r, r.trigger_type, !!r.stop_on_reply, who.phone);
    if (why) { await finish(r.id, 'stopped', why); continue; }
    const t = await queryOne(`SELECT name, status, aisensy_campaign_name, variable_names, body_preview, components FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [step.template_id, r.org_id]);
    if (!t || t.status !== 'active' || !t.aisensy_campaign_name) { await finish(r.id, 'stopped', 'failed'); logger.warn({ sequence: r.sequence_id }, 'sequence template is not active'); continue; }
    const ctx = { parent_name: who.parent_name ?? 'Parent', learner_name: who.learner_name, learner_first_name: who.learner_name.split(/\s+/)[0] ?? who.learner_name, org_name: r.org_name,
      booking_link: `${appUrl()}/book-demo/${r.slug ?? ''}`, next_demo: step.variables.some((v) => v.includes('{next_demo}')) ? await nextDemo(r.org_id, tz) : '' };
    const params = step.variables.map((v) => render(v, ctx) || '-');
    const res = await sendTemplateMessage({ destination: who.phone.replace(/^\+/, ''), campaignName: t.aisensy_campaign_name, userName: ctx.parent_name, templateParams: params });
    if (!res.ok) {
      if (res.retriable) await exec(`UPDATE wa_sequence_runs SET next_at = DATE_ADD(NOW(3), INTERVAL 30 MINUTE), phone = $2 WHERE id = $1`, [r.id, who.phone]);
      else await finish(r.id, 'stopped', 'failed');
      continue;
    }
    await logOut(who.phone, templateLogMessage(t, params, { label: `${r.seq_name} · step ${r.step_index + 1}: ${t.name}` }), { orgId: r.org_id, result: res });
    const next = steps[r.step_index + 1];
    await exec(`UPDATE wa_sequence_runs SET phone = $2, sent = sent + 1, step_index = step_index + 1, last_sent_at = NOW(3), next_at = $3, status = $4 WHERE id = $1`,
      [r.id, who.phone, next ? stepAt(new Date(r.started_at), next.day, next.hour, tz) : null, next ? 'active' : 'done']);
    sent++;
  }
  return { added, sent, stopped };
}
