import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { sessionReplies } from '../comms/aisensy.js';
import { definitionSchema, run, stepSchema, type State } from './engine.js';
import { send } from './runtime.js';
import { TEMPLATES } from './templates.js';

/**
 * Phase 31 (staff, mounted at /api/bots): the bot builder (flows, templates, a simulator) and the WhatsApp team inbox.
 * Reading needs comms:manage or crm:read; building bots needs comms:manage; replying in the inbox needs crm:manage.
 */
const router = Router();
router.use(requireOrg, requireAnyPerm('comms:manage', 'crm:read'));
const build = requirePerm('comms:manage');
const TRIGGERS = ['keyword', 'first_message', 'ad', 'fallback'] as const;
const flowBody = z.object({
  name: z.string().trim().min(2, 'Name the bot.').max(120), description: z.string().trim().max(300).nullish(),
  trigger_type: z.enum(TRIGGERS), keywords: z.array(z.string().trim().min(1).max(60)).max(40).default([]), match_mode: z.enum(['exact', 'contains']).default('exact'),
  priority: z.number().int().min(-100).max(100).default(0), definition: definitionSchema, active: z.boolean().optional(),
}).refine((b) => b.trigger_type !== 'keyword' || b.keywords.length > 0, { message: 'Add at least one keyword.', path: ['keywords'] });
const shape = (r: any) => ({ ...r, active: !!r.active, keywords: typeof r.keywords === 'string' ? JSON.parse(r.keywords || '[]') : r.keywords ?? [], definition: typeof r.definition === 'string' ? JSON.parse(r.definition) : r.definition, runs: Number(r.runs) });
async function own(req: any, id: string) {
  const f = await queryOne(`SELECT * FROM wa_flows WHERE id = $1 AND org_id = $2`, [id, orgIdOf(req)]); if (!f) throw notFound('Bot'); return shape(f);
}

router.get('/templates', wrap(async (_req, res) => ok(res, TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description, icon: t.icon, trigger_type: t.trigger_type, keywords: t.keywords, steps: t.definition.steps.length })))));
router.get('/flows', wrap(async (req, res) => {
  const rows = await query(`SELECT * FROM wa_flows WHERE org_id = $1 ORDER BY active DESC, priority DESC, created_at`, [orgIdOf(req)]);
  ok(res, { flows: rows.map(shape), replies_possible: sessionReplies() });
}));
router.get('/flows/:id', wrap(async (req, res) => ok(res, await own(req, parse(uuid, req.params.id)))));
router.post('/flows', build, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = newId();
  const t = req.body?.template_key ? TEMPLATES.find((x) => x.key === String(req.body.template_key)) : null;
  if (req.body?.template_key && !t) throw badRequest('Unknown template.');
  const b = t ? { name: t.name, description: t.description, trigger_type: t.trigger_type, keywords: t.keywords, match_mode: t.match_mode, priority: t.priority, definition: t.definition }
    : parse(flowBody, { name: 'New bot', trigger_type: 'keyword', keywords: ['hello'], definition: { steps: [{ id: 'start', type: 'message', text: 'Hi {name}! 👋', next: null }] }, ...req.body });
  await exec(`INSERT INTO wa_flows (id, org_id, name, description, trigger_type, keywords, match_mode, definition, active, priority, template_key, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$11)`,
    [id, orgId, b.name, b.description ?? null, b.trigger_type, JSON.stringify(b.keywords), b.match_mode, JSON.stringify(b.definition), b.priority, t?.key ?? null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'bot.created', entityType: 'wa_flow', entityId: id, next: { name: b.name, template: t?.key ?? null }, req });
  ok(res, { id }, undefined, 201);
}));
router.put('/flows/:id', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const b = parse(flowBody, req.body);
  if (b.active && b.trigger_type === 'fallback') await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1 AND trigger_type = 'fallback' AND id <> $2`, [orgIdOf(req), f.id]);   // one fallback at a time
  await exec(`UPDATE wa_flows SET name = $2, description = $3, trigger_type = $4, keywords = $5, match_mode = $6, definition = $7, priority = $8, active = COALESCE($9, active) WHERE id = $1`,
    [f.id, b.name, b.description ?? null, b.trigger_type, JSON.stringify(b.keywords), b.match_mode, JSON.stringify(b.definition), b.priority, b.active ?? null]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.updated', entityType: 'wa_flow', entityId: f.id, next: { name: b.name, steps: b.definition.steps.length, active: b.active }, req });
  ok(res, { saved: true });
}));
router.post('/flows/:id/active', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const on = parse(z.object({ active: z.boolean() }), req.body).active;
  if (on) { const d = definitionSchema.safeParse(f.definition); if (!d.success) throw badRequest(d.error.issues[0]?.message ?? 'Fix the bot before switching it on.'); }
  if (on && /\[Edit:/i.test(JSON.stringify(f.definition))) throw conflict('Some answers still say [Edit: …]. Fill them in before switching the bot on.', 'NEEDS_EDIT');
  if (on && f.trigger_type === 'fallback') await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1 AND trigger_type = 'fallback' AND id <> $2`, [orgIdOf(req), f.id]);
  await exec(`UPDATE wa_flows SET active = $2 WHERE id = $1`, [f.id, on]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: on ? 'bot.switched_on' : 'bot.switched_off', entityType: 'wa_flow', entityId: f.id, req });
  ok(res, { active: on });
}));
router.post('/flows/:id/duplicate', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const id = newId();
  await exec(`INSERT INTO wa_flows (id, org_id, name, description, trigger_type, keywords, match_mode, definition, active, priority, template_key, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$11)`,
    [id, f.org_id, `${f.name} (copy)`.slice(0, 120), f.description, f.trigger_type, JSON.stringify(f.keywords), f.match_mode, JSON.stringify(f.definition), f.priority, f.template_key, req.user!.id]);
  ok(res, { id }, undefined, 201);
}));
router.delete('/flows/:id', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id));
  await exec(`DELETE FROM wa_flow_sessions WHERE flow_id = $1`, [f.id]); await exec(`DELETE FROM wa_flows WHERE id = $1`, [f.id]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.deleted', entityType: 'wa_flow', entityId: f.id, previous: { name: f.name }, req });
  ok(res, { deleted: true });
}));
/** Try a bot without WhatsApp: the same engine, no messages sent and no actions carried out (they are listed instead). */
router.post('/simulate', limit('bot simulate', 300), wrap(async (req, res) => {
  const b = parse(z.object({ definition: z.object({ steps: z.array(stepSchema).min(1).max(60) }), state: z.object({ step: z.string().nullable(), vars: z.record(z.string(), z.string()), tries: z.number().int() }).nullable(), input: z.object({ text: z.string().max(1000), replyId: z.string().max(260).nullish() }) }), req.body);
  const d = definitionSchema.safeParse(b.definition); if (!d.success) throw badRequest(d.error.issues[0]?.message ?? 'The bot has a problem.');
  const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name FROM organizations WHERE id = $1`, [orgIdOf(req)]);
  const r = run(d.data, b.state as State | null, b.input, { name: (req.user as any).fullName?.split(' ')[0] ?? 'there', phone: '+910000000000', org: org?.name ?? '' });
  ok(res, r);
}));

// ------------------------------------------------------------------ team inbox
const phoneRe = /^\+\d{10,15}$/;
router.get('/inbox', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT c.phone, c.name, c.last_in_at, c.unread, c.paused_until > NOW(3) AS paused, c.paused_until,
      (SELECT body FROM wa_conversation w WHERE w.org_id = c.org_id AND w.phone = c.phone ORDER BY w.id DESC LIMIT 1) AS last_body,
      (SELECT direction FROM wa_conversation w WHERE w.org_id = c.org_id AND w.phone = c.phone ORDER BY w.id DESC LIMIT 1) AS last_dir,
      (SELECT l.id FROM learners l JOIN learner_parents lp ON lp.learner_id = l.id JOIN parents pa ON pa.id = lp.parent_id WHERE pa.mobile = c.phone AND l.org_id = c.org_id AND l.deleted_at IS NULL LIMIT 1) AS learner_id
    FROM wa_contacts c WHERE c.org_id = $1 AND c.last_in_at > DATE_SUB(NOW(3), INTERVAL 30 DAY) ORDER BY c.last_in_at DESC LIMIT 200`, [orgId]);
  ok(res, rows.map((r: any) => ({ ...r, paused: !!r.paused, unread: Number(r.unread), open: !!r.last_in_at && new Date(r.last_in_at).getTime() > Date.now() - 24 * 3600_000 })));
}));
router.get('/inbox/:phone', wrap(async (req, res) => {
  const phone = parse(z.string().regex(phoneRe), String(req.params.phone)); const orgId = orgIdOf(req);
  const c = await queryOne(`SELECT phone, name, last_in_at, paused_until, paused_until > NOW(3) AS paused FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]); if (!c) throw notFound('Conversation');
  const msgs = await query(`SELECT w.id, w.direction, w.body, w.created_at, f.name AS bot, u.full_name AS by_user FROM wa_conversation w LEFT JOIN wa_flows f ON f.id = w.flow_id LEFT JOIN users u ON u.id = w.by_user_id
      WHERE w.org_id = $1 AND w.phone = $2 ORDER BY w.id DESC LIMIT 200`, [orgId, phone]);
  await exec(`UPDATE wa_contacts SET unread = 0 WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  ok(res, { contact: { ...c, paused: !!c.paused, open: !!c.last_in_at && new Date(c.last_in_at).getTime() > Date.now() - 24 * 3600_000 }, messages: msgs.reverse() });
}));
router.post('/inbox/:phone/reply', requirePerm('crm:manage'), limit('inbox reply', 120), wrap(async (req, res) => {
  const phone = parse(z.string().regex(phoneRe), String(req.params.phone)); const orgId = orgIdOf(req);
  const b = parse(z.object({ text: z.string().trim().min(1, 'Write a message.').max(4000) }), req.body);
  const c = await queryOne(`SELECT last_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]); if (!c) throw notFound('Conversation');
  if (!c.last_in_at || new Date(c.last_in_at).getTime() < Date.now() - 24 * 3600_000) throw conflict('More than 24 hours since they last wrote. WhatsApp only allows an approved template now (use a campaign or reminder).', 'WINDOW_CLOSED');
  if (!sessionReplies()) throw conflict('Replies need the WhatsApp Cloud API (Meta) on the server.', 'NOT_CONFIGURED');
  const r = await send(phone, { type: 'text', text: b.text }, { orgId, userId: req.user!.id });
  if (!r.ok) throw conflict(`WhatsApp did not accept the message (${r.code}).`, 'SEND_FAILED');
  await exec(`UPDATE wa_contacts SET paused_until = GREATEST(COALESCE(paused_until, NOW(3)), DATE_ADD(NOW(3), INTERVAL 24 HOUR)) WHERE org_id = $1 AND phone = $2`, [orgId, phone]);   // a person is talking: bots wait
  await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [phone]);
  ok(res, { sent: true });
}));
router.post('/inbox/:phone/pause', requirePerm('crm:manage'), wrap(async (req, res) => {
  const phone = parse(z.string().regex(phoneRe), String(req.params.phone)); const orgId = orgIdOf(req);
  const h = parse(z.object({ hours: z.number().int().min(0).max(720) }), req.body).hours;
  await exec(`UPDATE wa_contacts SET paused_until = IF($3 = 0, NULL, DATE_ADD(NOW(3), INTERVAL $3 HOUR)) WHERE org_id = $1 AND phone = $2`, [orgId, phone, h]);
  if (h) await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [phone]);
  ok(res, { paused: h > 0 });
}));

export default router;
