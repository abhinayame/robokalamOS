import { ownsNumber } from '../../lib/phone.js';
import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { sendTemplateMessage, sessionReplies, isConfigured as waConfigured } from '../comms/aisensy.js';
import { segmentSql } from '../demo/growkinds.js';
import { messengerConfigured } from './messenger.js';
import { definitionSchema, run, stepSchema, type Result, type State } from './engine.js';
import { assign, logOut, send } from './runtime.js';
import { TEMPLATES } from './templates.js';
import { sequencesRouter } from './sequences.js';
import { labRouter, snapshot } from './lab.js';
import { teamRouter } from './team.js';

/**
 * Phase 31 (staff, mounted at /api/bots): the bot builder (flows, templates, a simulator) and the WhatsApp team inbox.
 * Reading needs comms:manage or crm:read; building bots needs comms:manage; replying in the inbox needs crm:manage.
 */
const router = Router();
router.use(requireOrg, requireAnyPerm('comms:manage', 'crm:read'));
const build = requirePerm('comms:manage');
const TRIGGERS = ['keyword', 'first_message', 'ad', 'fallback', 'manual'] as const;   // manual (Phase 37): only started by staff from the inbox
const flowBody = z.object({
  name: z.string().trim().min(2, 'Name the bot.').max(120), description: z.string().trim().max(300).nullish(),
  trigger_type: z.enum(TRIGGERS), keywords: z.array(z.string().trim().min(1).max(60)).max(40).default([]), match_mode: z.enum(['exact', 'contains']).default('exact'),
  priority: z.number().int().min(-100).max(100).default(0), definition: definitionSchema, active: z.boolean().optional(), lang: z.enum(['en', 'te', 'hi']).default('en'),
}).refine((b) => b.trigger_type !== 'keyword' || b.keywords.length > 0, { message: 'Add at least one keyword.', path: ['keywords'] });
const shape = (r: any) => ({ ...r, draft_definition: r.draft_definition ? JSON.parse(r.draft_definition) : null, has_draft: !!r.draft_definition, ab_definition: r.ab_definition ? JSON.parse(r.ab_definition) : null, ab_split: Number(r.ab_split ?? 0), active: !!r.active, keywords: typeof r.keywords === 'string' ? JSON.parse(r.keywords || '[]') : r.keywords ?? [], definition: typeof r.definition === 'string' ? JSON.parse(r.definition) : r.definition, runs: Number(r.runs) });
async function own(req: any, id: string) {
  const f = await queryOne(`SELECT * FROM wa_flows WHERE id = $1 AND org_id = $2`, [id, orgIdOf(req)]); if (!f) throw notFound('Bot'); return shape(f);
}

router.get('/templates', wrap(async (_req, res) => ok(res, TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description, icon: t.icon, trigger_type: t.trigger_type, keywords: t.keywords, lang: t.lang ?? 'en', industry: t.industry ?? 'education', steps: t.definition.steps.length })))));
router.get('/flows', wrap(async (req, res) => {
  const rows = await query(`SELECT * FROM wa_flows WHERE org_id = $1 ORDER BY active DESC, priority DESC, created_at`, [orgIdOf(req)]);
  ok(res, { flows: rows.map(shape), replies_possible: sessionReplies() });
}));
router.get('/flows/:id', wrap(async (req, res) => ok(res, await own(req, parse(uuid, req.params.id)))));
router.post('/flows', build, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = newId();
  const t = req.body?.template_key ? TEMPLATES.find((x) => x.key === String(req.body.template_key)) : null;
  if (req.body?.template_key && !t) throw badRequest('Unknown template.');
  const b = t ? { name: t.name, description: t.description, trigger_type: t.trigger_type, keywords: t.keywords, match_mode: t.match_mode, priority: t.priority, definition: t.definition, lang: t.lang ?? 'en' }
    : parse(flowBody, { name: 'New bot', trigger_type: 'keyword', keywords: ['hello'], definition: { steps: [{ id: 'start', type: 'message', text: 'Hi {name}! 👋', next: null }] }, ...req.body });
  await exec(`INSERT INTO wa_flows (id, org_id, name, description, trigger_type, keywords, match_mode, definition, active, priority, template_key, created_by, lang) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$11,$12)`,
    [id, orgId, b.name, b.description ?? null, b.trigger_type, JSON.stringify(b.keywords), b.match_mode, JSON.stringify(b.definition), b.priority, t?.key ?? null, req.user!.id, b.lang]);
  await audit({ orgId, actor: req.user, action: 'bot.created', entityType: 'wa_flow', entityId: id, next: { name: b.name, template: t?.key ?? null }, req });
  ok(res, { id }, undefined, 201);
}));
router.put('/flows/:id', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const b = parse(flowBody, req.body);
  if (b.active && b.trigger_type === 'fallback') await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1 AND trigger_type = 'fallback' AND lang = $3 AND id <> $2`, [orgIdOf(req), f.id, b.lang]);   // one fallback per language
  const changed = JSON.stringify([f.name, f.trigger_type, f.keywords, f.match_mode, f.priority, f.lang, f.definition]) !== JSON.stringify([b.name, b.trigger_type, b.keywords, b.match_mode, b.priority, b.lang, b.definition]);
  if (changed) await snapshot(f, 'Before edit', req.user!.id);                                // Phase 37: every change can be undone
  await exec(`UPDATE wa_flows SET name = $2, description = $3, trigger_type = $4, keywords = $5, match_mode = $6, definition = $7, priority = $8, active = COALESCE($9, active), lang = $10, published_at = IF($11, NOW(3), published_at), draft_definition = IF($11, NULL, draft_definition) WHERE id = $1`,
    [f.id, b.name, b.description ?? null, b.trigger_type, JSON.stringify(b.keywords), b.match_mode, JSON.stringify(b.definition), b.priority, b.active ?? null, b.lang, JSON.stringify(f.definition) !== JSON.stringify(b.definition)]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.updated', entityType: 'wa_flow', entityId: f.id, next: { name: b.name, steps: b.definition.steps.length, active: b.active }, req });
  ok(res, { saved: true });
}));
/**
 * Phase 41: draft and publish. "Save draft" keeps changes to the steps without touching the live bot (people chatting keep getting the
 * published version); "Publish" checks the draft fully, keeps the live version in the history and makes the draft live. A draft may be
 * unfinished (a step can point nowhere yet); publishing refuses until every link is fixed. Saving the whole bot (PUT above) still publishes.
 */
const draftBody = z.object({ definition: z.object({ steps: z.array(stepSchema).max(80) }) });
router.put('/flows/:id/draft', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const b = parse(draftBody, req.body);
  await exec(`UPDATE wa_flows SET draft_definition = $2, draft_updated_at = NOW(3), draft_by = $3 WHERE id = $1`, [f.id, JSON.stringify(b.definition), req.user!.id]);
  ok(res, { saved: true, has_draft: true });
}));
router.post('/flows/:id/publish', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id));
  if (!f.draft_definition) throw conflict('There are no unpublished changes.', 'NO_DRAFT');
  const d = definitionSchema.safeParse(f.draft_definition);
  if (!d.success) throw badRequest(d.error.issues[0]?.message ?? 'The draft has a problem.');
  await snapshot(f, 'Before publish', req.user!.id);
  await exec(`UPDATE wa_flows SET definition = $2, draft_definition = NULL, draft_updated_at = NULL, draft_by = NULL, published_at = NOW(3), published_by = $3 WHERE id = $1`, [f.id, JSON.stringify(d.data), req.user!.id]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.published', entityType: 'wa_flow', entityId: f.id, next: { steps: d.data.steps.length }, req });
  ok(res, { published: true, steps: d.data.steps.length });
}));
router.delete('/flows/:id/draft', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id));
  await exec(`UPDATE wa_flows SET draft_definition = NULL, draft_updated_at = NULL, draft_by = NULL WHERE id = $1`, [f.id]);
  ok(res, { discarded: true });
}));
/** Phase 33: publish a form step as a native WhatsApp form. The bot is saved with the Meta form id on that step. */
router.post('/flows/:id/forms/:step/publish', build, limit('form publish', 20), wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const stepId = String(req.params.step);
  const d = definitionSchema.safeParse(f.definition); if (!d.success) throw badRequest(d.error.issues[0]?.message ?? 'Fix the bot first.');
  const s = d.data.steps.find((x) => x.id === stepId); if (!s || s.type !== 'form') throw notFound('Form step');
  const { publishForm, FormPublishError } = await import('./waforms.js');
  let metaId: string;
  try { metaId = await publishForm(s, f.name); } catch (e) { if (e instanceof FormPublishError) throw conflict(e.message, 'FORM_PUBLISH_FAILED'); throw e; }
  const def = { steps: d.data.steps.map((x) => (x.id === stepId ? { ...x, meta_flow_id: metaId } : x)) };
  await exec(`UPDATE wa_flows SET definition = $2 WHERE id = $1`, [f.id, JSON.stringify(def)]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.form_published', entityType: 'wa_flow', entityId: f.id, next: { step: stepId, meta_flow_id: metaId }, req });
  ok(res, { meta_flow_id: metaId });
}));
router.get('/forms-status', wrap(async (_req, res) => { const { formsConfigured } = await import('./waforms.js'); ok(res, { can_publish: formsConfigured(), sends_native: (await import('../comms/aisensy.js')).metaReady() }); }));
router.post('/flows/:id/active', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const on = parse(z.object({ active: z.boolean() }), req.body).active;
  if (on) { const d = definitionSchema.safeParse(f.definition); if (!d.success) throw badRequest(d.error.issues[0]?.message ?? 'Fix the bot before switching it on.'); }
  if (on && /\[Edit:/i.test(JSON.stringify(f.definition))) throw conflict('Some answers still say [Edit: …]. Fill them in before switching the bot on.', 'NEEDS_EDIT');
  if (on && f.trigger_type === 'fallback') await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1 AND trigger_type = 'fallback' AND lang = $3 AND id <> $2`, [orgIdOf(req), f.id, f.lang]);
  await exec(`UPDATE wa_flows SET active = $2 WHERE id = $1`, [f.id, on]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: on ? 'bot.switched_on' : 'bot.switched_off', entityType: 'wa_flow', entityId: f.id, req });
  ok(res, { active: on });
}));
router.post('/flows/:id/duplicate', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const id = newId();
  await exec(`INSERT INTO wa_flows (id, org_id, name, description, trigger_type, keywords, match_mode, definition, active, priority, template_key, created_by, lang) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$11,$12)`,
    [id, f.org_id, `${f.name} (copy)`.slice(0, 120), f.description, f.trigger_type, JSON.stringify(f.keywords), f.match_mode, JSON.stringify(f.definition), f.priority, f.template_key, req.user!.id, f.lang]);
  ok(res, { id }, undefined, 201);
}));
router.delete('/flows/:id', build, wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id));
  await exec(`DELETE FROM wa_flow_sessions WHERE flow_id = $1`, [f.id]); await exec(`DELETE FROM wa_flow_versions WHERE flow_id = $1`, [f.id]); await exec(`DELETE FROM wa_flows WHERE id = $1`, [f.id]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.deleted', entityType: 'wa_flow', entityId: f.id, previous: { name: f.name }, req });
  ok(res, { deleted: true });
}));
/** Try a bot without WhatsApp: the same engine, no messages sent and no actions carried out (they are described instead). */
router.post('/simulate', limit('bot simulate', 300), wrap(async (req, res) => {
  const b = parse(z.object({ definition: z.object({ steps: z.array(stepSchema).min(1).max(80) }), state: z.object({ step: z.string().nullable(), vars: z.record(z.string(), z.string()), tries: z.number().int(), enter: z.boolean().optional() }).nullable(),
    input: z.object({ text: z.string().max(1000), replyId: z.string().max(260).nullish() }), context: z.object({ known_parent: z.boolean().default(false), office_hours: z.boolean().default(true) }).default({ known_parent: false, office_hours: true }) }), req.body);
  const d = definitionSchema.safeParse(b.definition); if (!d.success) throw badRequest(d.error.issues[0]?.message ?? 'The bot has a problem.');
  const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name FROM organizations WHERE id = $1`, [orgIdOf(req)]);
  const base = { name: (req.user as any).fullName?.split(' ')[0] ?? 'there', phone: '+910000000000', org: org?.name ?? '', _known: b.context.known_parent ? '1' : '0', _office: b.context.office_hours ? '1' : '0' };
  let r: Result = run(d.data, b.state as State | null, b.input, base); const out = [...r.out]; const actions = [...r.actions]; const visited = [...r.visited]; const waits: number[] = [];
  const timeline: unknown[] = [...r.out.map((m) => ({ kind: 'out', m })), ...r.actions.map((a) => ({ kind: 'action', a }))];   // the order things happen in, for the phone preview
  for (let i = 0; i < 10 && r.state && r.resume !== undefined; i++) {                       // the simulator carries on straight away (a wait is only noted)
    if (typeof r.resume === 'number') { waits.push(r.resume); timeline.push({ kind: 'wait', seconds: r.resume }); }
    r = run(d.data, r.state, b.input, base); out.push(...r.out); actions.push(...r.actions); visited.push(...r.visited);
    timeline.push(...r.out.map((m) => ({ kind: 'out', m })), ...r.actions.map((a) => ({ kind: 'action', a })));
  }
  ok(res, { out, actions, state: r.state, vars: r.vars ?? {}, visited, waits, timeline });
}));

// ------------------------------------------------------------------ team inbox
const phoneRe = /^(\+\d{10,15}|(ig|fb):\d{5,30})$/;
router.get('/inbox', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const view = String(req.query.view ?? 'all'); const label = String(req.query.label ?? '').slice(0, 40);
  const p: unknown[] = [orgId]; let extra = '';
  if (view === 'mine') { p.push(req.user!.id); extra += ` AND c.assigned_to = $${p.length}`; }
  if (view === 'unassigned') extra += ' AND c.assigned_to IS NULL';
  if (view === 'team') extra += ' AND c.paused_until > NOW(3)';
  // Phase 39 folders: by conversation status, priority and team
  if (view === 'open' || view === 'pending' || view === 'resolved') { p.push(view); extra += ` AND c.conv_status = $${p.length}`; }
  if (view === 'urgent') extra += " AND c.priority IN ('high','urgent') AND c.conv_status <> 'resolved'";
  if (view === 'my_teams') { p.push(req.user!.id); extra += ` AND c.team_id IN (SELECT team_id FROM inbox_team_members WHERE user_id = $${p.length})`; }
  if (view.startsWith('team:')) { p.push(parse(uuid, view.slice(5))); extra += ` AND c.team_id = $${p.length}`; }
  if (label) { p.push(`%${JSON.stringify(label).slice(1, -1)}%`); extra += ` AND c.labels LIKE $${p.length}`; }
  const rows = await query(`SELECT c.phone, c.name, c.channel, c.last_in_at, c.started_at, c.unread, c.paused_until > NOW(3) AS paused, c.paused_until, c.assigned_to, u.full_name AS assignee, c.labels, c.intent,
      c.conv_status, c.priority, c.team_id, t.name AS team, IF(c.locked_until > NOW(3), c.locked_by, NULL) AS locked_by, lu.full_name AS locked_by_name,
      (SELECT status FROM wa_conversation w WHERE w.org_id = c.org_id AND w.phone = c.phone ORDER BY w.id DESC LIMIT 1) AS last_status,
      (SELECT body FROM wa_conversation w WHERE w.org_id = c.org_id AND w.phone = c.phone ORDER BY w.id DESC LIMIT 1) AS last_body,
      (SELECT direction FROM wa_conversation w WHERE w.org_id = c.org_id AND w.phone = c.phone ORDER BY w.id DESC LIMIT 1) AS last_dir,
      (SELECT l.id FROM learners l WHERE ${ownsNumber('c.phone')} AND l.org_id = c.org_id AND l.deleted_at IS NULL LIMIT 1) AS learner_id
    FROM wa_contacts c LEFT JOIN users u ON u.id = c.assigned_to LEFT JOIN inbox_teams t ON t.id = c.team_id LEFT JOIN users lu ON lu.id = c.locked_by AND c.locked_until > NOW(3)
    WHERE c.org_id = $1 AND (c.last_in_at > DATE_SUB(NOW(3), INTERVAL 30 DAY) OR c.started_at > DATE_SUB(NOW(3), INTERVAL 30 DAY))${extra} ORDER BY FIELD(c.priority, 'high', 'urgent') DESC, GREATEST(COALESCE(c.last_in_at, '1970-01-01'), COALESCE(c.started_at, '1970-01-01')) DESC LIMIT 200`, p);
  ok(res, rows.map((r: any) => ({ ...r, paused: !!r.paused, unread: Number(r.unread), labels: r.labels ? JSON.parse(r.labels) : [], open: !!r.last_in_at && new Date(r.last_in_at).getTime() > Date.now() - 24 * 3600_000 })));
}));
router.get('/inbox/:phone', wrap(async (req, res) => {
  const phone = parse(z.string().regex(phoneRe), String(req.params.phone)); const orgId = orgIdOf(req);
  const c = await queryOne(`SELECT c.phone, c.name, c.channel, c.lang, c.last_in_at, c.paused_until, c.paused_until > NOW(3) AS paused, c.assigned_to, u.full_name AS assignee, c.labels, c.intent,
      c.conv_status, c.priority, c.team_id, c.email, c.merged_into, IF(c.locked_until > NOW(3), c.locked_by, NULL) AS locked_by, lu.full_name AS locked_by_name
    FROM wa_contacts c LEFT JOIN users u ON u.id = c.assigned_to LEFT JOIN users lu ON lu.id = c.locked_by AND c.locked_until > NOW(3) WHERE c.org_id = $1 AND c.phone = $2`, [orgId, phone]); if (!c) throw notFound('Conversation');
  const notes = await query(`SELECT n.id, n.body, n.created_at, u.full_name AS by_user FROM wa_notes n JOIN users u ON u.id = n.user_id WHERE n.org_id = $1 AND n.phone = $2 ORDER BY n.created_at DESC LIMIT 50`, [orgId, phone]);
  const msgs = await query(`SELECT w.id, w.direction, w.body, w.created_at, w.status, w.error, f.name AS bot, u.full_name AS by_user, w.media_id, md.kind AS media_kind, md.mime_type AS media_mime, md.size_bytes AS media_size, md.file_name AS media_name, md.transcript, md.status AS media_status
      FROM wa_conversation w LEFT JOIN wa_flows f ON f.id = w.flow_id LEFT JOIN users u ON u.id = w.by_user_id LEFT JOIN wa_media md ON md.id = w.media_id
      WHERE w.org_id = $1 AND w.phone = $2 ORDER BY w.id DESC LIMIT 200`, [orgId, phone]);
  await exec(`UPDATE wa_contacts SET unread = 0 WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  ok(res, { contact: { ...c, paused: !!c.paused, labels: c.labels ? JSON.parse(c.labels) : [], open: !!c.last_in_at && new Date(c.last_in_at).getTime() > Date.now() - 24 * 3600_000 }, messages: msgs.reverse(), notes });
}));
router.post('/inbox/:phone/reply', requirePerm('crm:manage'), limit('inbox reply', 120), wrap(async (req, res) => {
  const phone = parse(z.string().regex(phoneRe), String(req.params.phone)); const orgId = orgIdOf(req);
  const b = parse(z.object({ text: z.string().trim().min(1, 'Write a message.').max(4000), force: z.boolean().default(false) }), req.body);
  const c = await queryOne(`SELECT c.last_in_at, IF(c.locked_until > NOW(3), c.locked_by, NULL) AS locked_by, u.full_name AS locked_name FROM wa_contacts c LEFT JOIN users u ON u.id = c.locked_by WHERE c.org_id = $1 AND c.phone = $2`, [orgId, phone]); if (!c) throw notFound('Conversation');
  // Phase 39: a colleague is typing a reply to this chat right now (send anyway with force)
  if (c.locked_by && c.locked_by !== req.user!.id && !b.force) throw conflict(`${c.locked_name ?? 'A colleague'} is replying to this chat right now.`, 'LOCKED', { locked_by: c.locked_by, name: c.locked_name });
  if (!c.last_in_at || new Date(c.last_in_at).getTime() < Date.now() - 24 * 3600_000) throw conflict('More than 24 hours since they last wrote. WhatsApp only allows an approved template now (use a campaign or reminder).', 'WINDOW_CLOSED');
  if (phone.startsWith('ig:') || phone.startsWith('fb:') ? !messengerConfigured() : !sessionReplies()) throw conflict(phone.includes(':') ? 'Instagram / Facebook replies need META_PAGE_TOKEN on the server.' : 'Replies need the WhatsApp Cloud API (Meta) on the server.', 'NOT_CONFIGURED');
  const r = await send(phone, { type: 'text', text: b.text }, { orgId, userId: req.user!.id });
  if (!r.ok) throw conflict(`WhatsApp did not accept the message (${r.code}).`, 'SEND_FAILED');
  await exec(`UPDATE wa_contacts SET paused_until = GREATEST(COALESCE(paused_until, NOW(3)), DATE_ADD(NOW(3), INTERVAL 24 HOUR)), assigned_to = COALESCE(assigned_to, $3), locked_by = IF(locked_by = $3, NULL, locked_by), conv_status = IF(conv_status = 'resolved', 'open', conv_status) WHERE org_id = $1 AND phone = $2`, [orgId, phone, req.user!.id]);   // a person is talking: bots wait, and the chat is theirs if nobody had it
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


// ------------------------------------------------------------------ team inbox: assignment, labels, notes, quick replies, templates, settings
const manageInbox = requirePerm('crm:manage');
const phoneOf = (req: any) => parse(z.string().regex(phoneRe), String(req.params.phone));
async function contactOf(req: any) { const phone = phoneOf(req); const c = await queryOne(`SELECT phone FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgIdOf(req), phone]); if (!c) throw notFound('Conversation'); return phone; }
router.get('/team', wrap(async (req, res) => {
  ok(res, await query(`SELECT DISTINCT u.id, u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'crm:manage'
      WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL ORDER BY u.full_name`, [orgIdOf(req)]));
}));
router.put('/inbox/:phone/assign', manageInbox, wrap(async (req, res) => {
  const phone = await contactOf(req); const orgId = orgIdOf(req);
  const b = parse(z.object({ user_id: uuid.nullable() }), req.body);
  if (b.user_id && !(await queryOne(`SELECT 1 FROM users WHERE id = $1 AND org_id = $2 AND status = 'active'`, [b.user_id, orgId]))) throw badRequest('Unknown team member.');
  await assign(orgId, phone, b.user_id, { why: `Assigned by ${(req.user as any).fullName ?? 'a colleague'}`, notify: b.user_id !== req.user!.id });
  ok(res, { assigned_to: b.user_id });
}));
router.put('/inbox/:phone/labels', manageInbox, wrap(async (req, res) => {
  const phone = await contactOf(req);
  const b = parse(z.object({ labels: z.array(z.string().trim().min(1).max(30)).max(8) }), req.body);
  await exec(`UPDATE wa_contacts SET labels = $3 WHERE org_id = $1 AND phone = $2`, [orgIdOf(req), phone, b.labels.length ? JSON.stringify([...new Set(b.labels)]) : null]);
  ok(res, { labels: b.labels });
}));
router.post('/inbox/:phone/notes', manageInbox, wrap(async (req, res) => {
  const phone = await contactOf(req); const b = parse(z.object({ body: z.string().trim().min(1).max(1000) }), req.body);
  await exec(`INSERT INTO wa_notes (id, org_id, phone, user_id, body) VALUES ($1,$2,$3,$4,$5)`, [newId(), orgIdOf(req), phone, req.user!.id, b.body]);
  ok(res, { saved: true }, undefined, 201);
}));
/** An approved template, which WhatsApp allows at any time (also after the 24-hour window has closed). */
router.post('/inbox/:phone/template', manageInbox, limit('inbox template', 60), wrap(async (req, res) => {
  const phone = await contactOf(req); const orgId = orgIdOf(req);
  if (phone.includes(':')) throw badRequest('Templates are for WhatsApp chats.');
  const b = parse(z.object({ template_id: uuid, params: z.array(z.string().trim().max(1000)).max(10).default([]) }), req.body);
  const t = await queryOne(`SELECT name, aisensy_campaign_name, variable_names, status FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [b.template_id, orgId]);
  if (!t || t.status !== 'active' || !t.aisensy_campaign_name) throw badRequest('Choose an active template.');
  const need = (typeof t.variable_names === 'string' ? JSON.parse(t.variable_names || '[]') : t.variable_names ?? []).length;
  if (b.params.length !== need || b.params.some((x) => !x)) throw badRequest(`This template needs ${need} value${need === 1 ? '' : 's'}.`);
  if (!waConfigured()) throw conflict('WhatsApp is not connected on the server.', 'NOT_CONFIGURED');
  const opted = await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  if (opted) throw conflict('This number replied STOP. WhatsApp messages are switched off for it.', 'OPTED_OUT');
  const name = (await queryOne(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]))?.name ?? 'Parent';
  const r = await sendTemplateMessage({ destination: phone.slice(1), campaignName: t.aisensy_campaign_name, userName: name, templateParams: b.params });
  if (!r.ok) throw conflict(`WhatsApp did not accept the template (${r.code}).`, 'SEND_FAILED');
  await logOut(phone, { type: 'text', text: `[template: ${t.name}] ${b.params.join(' · ')}` }, { orgId, userId: req.user!.id });
  ok(res, { sent: true });
}));
// ------------------------------------------------------------------ Phase 52: start a chat with any number
/** What a template needs filled in before it can be sent: body values, a header photo/video/document link, the end of a link button. */
function needsOf(t: any) {
  const j = (v: unknown, d: any) => { if (v == null) return d; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return d; } };
  const comps = j(t.components, []) as any[]; const h = comps.find((x) => String(x?.type).toUpperCase() === 'HEADER');
  const btns = (comps.find((x) => String(x?.type).toUpperCase() === 'BUTTONS')?.buttons ?? []) as any[];
  const body = comps.find((x) => String(x?.type).toUpperCase() === 'BODY')?.text as string | undefined;
  return {
    variable_names: j(t.variable_names, []) as string[],
    header_media: t.connection_id && h && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(h.format).toUpperCase()) ? String(h.format).toLowerCase() : null,
    url_buttons: t.connection_id ? btns.filter((b) => String(b.type).toUpperCase() === 'URL' && /\{\{1\}\}/.test(String(b.url ?? ''))).map((b) => ({ text: String(b.text ?? ''), url: String(b.url ?? '') })) : [],
    preview: (t.body_preview as string | null) ?? body ?? null,
  };
}
/** Templates a team member can send to start a chat: approved by Meta on a connected number, or set up with the WhatsApp provider. */
router.get('/new-chat/templates', manageInbox, wrap(async (req, res) => {
  const rows = await query(`SELECT id, name, category, language, connection_id, aisensy_campaign_name, variable_names, body_preview, components FROM whatsapp_templates
    WHERE org_id = $1 AND status = 'active' AND ((connection_id IS NOT NULL AND (meta_status IS NULL OR meta_status = 'APPROVED')) OR (connection_id IS NULL AND aisensy_campaign_name IS NOT NULL)) ORDER BY name`, [orgIdOf(req)]);
  ok(res, rows.map((t: any) => ({ id: t.id, name: t.name, category: t.category ?? null, language: t.language ?? null, ...needsOf(t) })));
}));
/**
 * Start a WhatsApp chat with a number that may not be a contact yet (a principal met today, a parent who called). WhatsApp allows
 * only an approved template as the first message. The contact is created if new (never duplicated), the team member confirms the
 * person agreed to get WhatsApp messages (recorded as consent), the chat is assigned to them and shows in the inbox before any reply.
 * A number that replied STOP is never messaged, and marketing respects the frequency cap and Meta's own limit (Sending rules).
 */
router.post('/new-chat', manageInbox, limit('inbox new chat', 30), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const userId = req.user!.id;
  const b = parse(z.object({
    phone: z.string().trim().min(8, 'Enter the mobile number.').max(24),
    name: z.string().trim().max(80).nullish(),
    template_id: uuid,
    params: z.array(z.string().trim().max(1000)).max(10).default([]),
    header_url: z.string().trim().url('Give a full link to the file.').max(1000).refine((u) => /^https:\/\//i.test(u), 'Use a link that starts with https://').nullish(),
    button_suffix: z.array(z.string().trim().max(200)).max(3).nullish(),
    consent: z.literal(true, { error: 'Confirm that they agreed to get WhatsApp messages from you.' }),
  }), req.body);
  const { toE164 } = await import('../engage/contacts.js');
  const phone = toE164(b.phone); if (!phone) throw badRequest('Enter a mobile number: 10 digits for India, or + and the country code (e.g. +971 50 123 4567).');
  const t = await queryOne(`SELECT id, name, category, status, meta_status, connection_id, aisensy_campaign_name, variable_names, components, body_preview FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [b.template_id, orgId]);
  if (!t || t.status !== 'active' || (t.connection_id ? (t.meta_status && t.meta_status !== 'APPROVED') : !t.aisensy_campaign_name)) throw badRequest('Choose an approved template.');
  const need = needsOf(t);
  if (b.params.length !== need.variable_names.length || b.params.some((x) => !x)) throw badRequest(`Fill in all ${need.variable_names.length} value${need.variable_names.length === 1 ? '' : 's'} of the template.`);
  if (need.header_media && !b.header_url) throw badRequest(`This template starts with a ${need.header_media}: give an https link to it.`);
  if (need.url_buttons.length && (b.button_suffix ?? []).filter(Boolean).length < need.url_buttons.length) throw badRequest('Fill in the end of the link for each button.');
  if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone])) throw conflict('This number replied STOP earlier, so WhatsApp messages to it are switched off. They can message you to start again.', 'OPTED_OUT');
  const { isMarketing, restingPhones } = await import('../engage/sendrules.js');
  if (isMarketing(t.category)) {
    const r = await restingPhones(orgId);
    if (r.meta.has(phone)) throw conflict(`Meta held back a marketing message to this number in the last ${r.settings.meta_rest_days} days because of its own limit. Try again later or use a utility template.`, 'META_LIMITED');
    if (r.cap.has(phone)) throw conflict(`This number already got ${r.settings.freq_cap} marketing message(s) in the last ${r.settings.freq_days} days (your frequency cap in Sending rules).`, 'FREQUENCY_CAP');
  }
  if (!t.connection_id && !waConfigured()) throw conflict('WhatsApp is not connected on the server.', 'NOT_CONFIGURED');
  // the contact: created if new, never a duplicate; a name typed here fills an empty name only
  const existing = await queryOne(`SELECT phone, name, opted_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  if (!existing) {
    const { assertWithin } = await import('../billing/plans.js'); await assertWithin(orgId, 'contacts');
    await exec(`INSERT IGNORE INTO wa_contacts (org_id, phone, name, channel, source) VALUES ($1,$2,$3,'whatsapp','inbox')`, [orgId, phone, b.name || null]);
  } else if (b.name && !existing.name) await exec(`UPDATE wa_contacts SET name = $3 WHERE org_id = $1 AND phone = $2`, [orgId, phone, b.name]);
  if (!existing?.opted_in_at) await (await import('../engage/overview.js')).recordConsent(orgId, phone, 'opt_in', 'staff', 'Agreed to WhatsApp messages from the team', 'Chat started from the team inbox', userId);
  // send
  if (t.connection_id) {
    const { sendTemplateTo } = await import('../engage/campaigns.js');
    const r = await sendTemplateTo(orgId, phone, t.id, b.params, { header_url: b.header_url ?? null, button_suffix: need.url_buttons.length ? b.button_suffix ?? [] : null, userId });
    if (!r.ok) throw conflict(`WhatsApp did not accept the message: ${r.message}`, 'SEND_FAILED');
  } else {
    const name = (await queryOne(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]))?.name ?? 'there';
    const r = await sendTemplateMessage({ destination: phone.slice(1), campaignName: t.aisensy_campaign_name, userName: name, templateParams: b.params });
    if (!r.ok) throw conflict(`WhatsApp did not accept the template (${r.code}).`, 'SEND_FAILED');
    await logOut(phone, { type: 'text', text: `[template: ${t.name}] ${b.params.join(' · ')}` }, { orgId, userId });
  }
  await exec(`UPDATE wa_contacts SET started_at = NOW(3), started_by = $3, assigned_to = COALESCE(assigned_to, $3), conv_status = 'open', resolved_at = NULL WHERE org_id = $1 AND phone = $2`, [orgId, phone, userId]);
  await audit({ orgId, actor: req.user, action: 'inbox.new_chat', entityType: 'wa_contact', entityId: phone, next: { template: t.name, created: !existing }, req });
  if (!existing) await (await import('../engage/workflows.js')).emit(orgId, 'contact.created', phone, { source: 'inbox' });
  ok(res, { phone, created: !existing }, undefined, 201);
}));
router.get('/templates-active', wrap(async (req, res) => {
  ok(res, (await query(`SELECT id, name, aisensy_campaign_name, variable_names, body_preview FROM whatsapp_templates WHERE org_id = $1 AND status = 'active' AND aisensy_campaign_name IS NOT NULL ORDER BY name`, [orgIdOf(req)]))
    .map((t: any) => ({ ...t, variable_names: typeof t.variable_names === 'string' ? JSON.parse(t.variable_names || '[]') : t.variable_names ?? [] })));
}));
router.get('/quick-replies', wrap(async (req, res) => ok(res, await query(`SELECT id, shortcut, body FROM wa_quick_replies WHERE org_id = $1 ORDER BY shortcut`, [orgIdOf(req)]))));
router.post('/quick-replies', manageInbox, wrap(async (req, res) => {
  const b = parse(z.object({ shortcut: z.string().trim().toLowerCase().min(2).max(30).regex(/^[a-z0-9_-]+$/, 'Use letters, digits, - and _ (e.g. fees).'), body: z.string().trim().min(1).max(2000) }), req.body); const id = newId();
  try { await exec(`INSERT INTO wa_quick_replies (id, org_id, shortcut, body, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, orgIdOf(req), b.shortcut, b.body, req.user!.id]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict(`/${b.shortcut} already exists.`, 'DUPLICATE'); throw e; }
  ok(res, { id }, undefined, 201);
}));
router.delete('/quick-replies/:id', manageInbox, wrap(async (req, res) => { await exec(`DELETE FROM wa_quick_replies WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); ok(res, { deleted: true }); }));
router.get('/inbox-settings', wrap(async (req, res) => {
  const o = await queryOne(`SELECT office_days, office_open, office_close, inbox_auto_assign FROM organizations WHERE id = $1`, [orgIdOf(req)]);
  ok(res, { office_days: String(o?.office_days ?? '1,2,3,4,5,6').split(',').map(Number), office_open: o?.office_open ?? '09:00', office_close: o?.office_close ?? '19:00', auto_assign: !!o?.inbox_auto_assign, messenger: messengerConfigured() });
}));
router.put('/inbox-settings', build, wrap(async (req, res) => {
  const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM.');
  const b = parse(z.object({ office_days: z.array(z.number().int().min(1).max(7)).min(1).max(7), office_open: hm, office_close: hm, auto_assign: z.boolean() }).refine((x) => x.office_close > x.office_open, { message: 'Closing time must be after opening time.', path: ['office_close'] }), req.body);
  await exec(`UPDATE organizations SET office_days = $2, office_open = $3, office_close = $4, inbox_auto_assign = $5 WHERE id = $1`, [orgIdOf(req), [...new Set(b.office_days)].sort().join(','), b.office_open, b.office_close, b.auto_assign]);
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ bot analytics
router.get('/flows/:id/stats', wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const rows = await query(`SELECT kind, step_id, detail, COUNT(DISTINCT phone) AS people, COUNT(*) AS n FROM wa_flow_events WHERE org_id = $1 AND flow_id = $2 AND created_at > DATE_SUB(NOW(3), INTERVAL $3 DAY) GROUP BY kind, step_id, detail`, [f.org_id, f.id, days]);
  const sum = (k: string) => rows.filter((r: any) => r.kind === k).reduce((a: number, r: any) => a + Number(r.n), 0);
  const steps: Record<string, number> = {}; for (const r of rows.filter((x: any) => x.kind === 'step')) steps[r.step_id] = Number(r.people);
  const actions: Record<string, number> = {}; for (const r of rows.filter((x: any) => x.kind === 'action')) actions[r.detail] = (actions[r.detail] ?? 0) + Number(r.n);
  ok(res, { days, starts: sum('start'), finishes: sum('finish'), steps, actions });
}));
/**
 * Phase 45: bot results by option. For every menu option: how often it was chosen, and what happened in the next 24 hours: a demo was booked
 * for the family, the chat was handed to a person, or the family went quiet (no further message, the bot did not finish). These outcomes
 * are estimates from timing (attribution), not WhatsApp delivery statuses.
 */
router.get('/flows/:id/options', wrap(async (req, res) => {
  const f = await own(req, parse(uuid, req.params.id)); const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const win = `BETWEEN e.created_at AND DATE_ADD(e.created_at, INTERVAL 1 DAY)`;
  const handed = `EXISTS (SELECT 1 FROM wa_flow_events x WHERE x.org_id = e.org_id AND x.phone = e.phone AND x.kind = 'action' AND x.detail = 'handoff' AND x.created_at ${win})`;
  const booked = `EXISTS (SELECT 1 FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE b.org_id = e.org_id AND ${ownsNumber('e.phone')} AND b.created_at ${win})`;
  const later = `EXISTS (SELECT 1 FROM wa_conversation c WHERE c.org_id = e.org_id AND c.phone = e.phone AND c.direction = 'in' AND c.created_at > DATE_ADD(e.created_at, INTERVAL 2 SECOND) AND c.created_at <= DATE_ADD(e.created_at, INTERVAL 1 DAY))`;
  const finished = `EXISTS (SELECT 1 FROM wa_flow_events x WHERE x.org_id = e.org_id AND x.phone = e.phone AND x.flow_id = e.flow_id AND x.kind = 'finish' AND x.created_at ${win})`;
  const rows = await query(`SELECT e.step_id, e.detail, COUNT(*) AS chosen, COUNT(DISTINCT e.phone) AS people, SUM(${booked}) AS booked, SUM(${handed}) AS handed,
      SUM(NOT ${later} AND NOT ${finished} AND NOT ${handed} AND NOT ${booked}) AS quiet
    FROM wa_flow_events e WHERE e.org_id = $1 AND e.flow_id = $2 AND e.kind = 'choice' AND e.created_at > DATE_SUB(NOW(3), INTERVAL $3 DAY) GROUP BY e.step_id, e.detail`, [f.org_id, f.id, days]);
  const steps: any[] = Array.isArray((f as any).definition?.steps) ? (f as any).definition.steps : [];
  const out: any[] = [];
  for (const st of steps.filter((x) => x.type === 'buttons' || x.type === 'list')) {
    (st.options ?? []).forEach((o: any, i: number) => {
      const r = rows.find((x: any) => x.step_id === st.id && String(x.detail) === String(i));
      const n = Number(r?.chosen ?? 0);
      out.push({ step_id: st.id, step_name: st.name || st.id, option: i, label: o.label, chosen: n, people: Number(r?.people ?? 0), booked: Number(r?.booked ?? 0), handed_over: Number(r?.handed ?? 0), went_quiet: Number(r?.quiet ?? 0),
        booked_pct: n ? Math.round((Number(r?.booked ?? 0) / n) * 100) : null, quiet_pct: n ? Math.round((Number(r?.quiet ?? 0) / n) * 100) : null });
    });
  }
  ok(res, { days, basis: 'Outcomes are counted when they happen within 24 hours after the choice. They are estimates of what followed, not WhatsApp delivery statuses.', options: out });
}));

router.get('/unmatched', wrap(async (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const rows = await query(`SELECT LOWER(TRIM(detail)) AS text, COUNT(*) AS n, MAX(created_at) AS last_at FROM wa_flow_events WHERE org_id = $1 AND kind = 'unmatched' AND created_at > DATE_SUB(NOW(3), INTERVAL $2 DAY) AND detail IS NOT NULL AND detail <> '' AND detail <> '[media]'
      GROUP BY LOWER(TRIM(detail)) ORDER BY n DESC, last_at DESC LIMIT 30`, [orgIdOf(req), days]);
  ok(res, rows.map((r: any) => ({ text: r.text, count: Number(r.n), last_at: r.last_at })));
}));

// ------------------------------------------------------------------ broadcasts: a segment becomes a normal campaign (preview, confirm, schedule, delivery)
const GROUPS = ['active_learners', 'leads', 'reengage_enquired', 'reengage_no_show', 'reengage_attended', 'reengage_alumni'] as const;
const segmentBody = z.object({ group: z.enum(GROUPS), lead_status: z.array(z.string().max(20)).max(10).default([]), grade_min: z.number().int().min(1).max(12).nullish(), grade_max: z.number().int().min(1).max(12).nullish(),
  branch_ids: z.array(uuid).max(50).default([]), course_ids: z.array(uuid).max(50).default([]), label: z.string().trim().max(30).nullish() });
async function segment(orgId: string, s: z.infer<typeof segmentBody>): Promise<string[]> {
  const p: unknown[] = [orgId]; const w: string[] = [];
  const add = (v: unknown) => { p.push(v); return `$${p.length}`; };
  const inList = (vals: string[]) => `(${vals.map((v) => add(v)).join(',')})`;
  if (s.group === 'active_learners') {
    let m = `SELECT 1 FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id WHERE m.learner_id = l.id AND m.status = 'active'`;
    if (s.course_ids.length) m += ` AND b.course_id IN ${inList(s.course_ids)}`;
    if (s.branch_ids.length) m += ` AND b.branch_id IN ${inList(s.branch_ids)}`;
    w.push(`EXISTS (${m})`);
  } else if (s.group === 'leads') {
    w.push(`cl.learner_id IS NOT NULL`);
    w.push(s.lead_status.length ? `cl.lead_status IN ${inList(s.lead_status)}` : `cl.lead_status NOT IN ('converted','not_interested','lost')`);
    if (s.branch_ids.length) w.push(`l.branch_id IN ${inList(s.branch_ids)}`);
  } else w.push(segmentSql(s.group)!);
  if (s.grade_min || s.grade_max) w.push(`COALESCE(l.grade, (SELECT z.grade FROM demo_bookings z WHERE z.learner_id = l.id AND z.grade IS NOT NULL ORDER BY z.created_at DESC LIMIT 1)) BETWEEN ${add(s.grade_min ?? 1)} AND ${add(s.grade_max ?? 12)}`);
  if (s.label) w.push(`EXISTS (SELECT 1 FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id JOIN wa_contacts c ON c.org_id = l.org_id AND c.phone = pa.mobile WHERE lp.learner_id = l.id AND c.labels LIKE ${add(`%${JSON.stringify(s.label).slice(1, -1)}%`)})`);
  const rows = await query(`SELECT l.id FROM learners l LEFT JOIN crm_leads cl ON cl.learner_id = l.id WHERE l.org_id = $1 AND l.deleted_at IS NULL AND ${w.join(' AND ')} LIMIT 10000`, p);
  return rows.map((r: any) => r.id);
}
router.post('/segments/count', wrap(async (req, res) => { const ids = await segment(orgIdOf(req), parse(segmentBody, req.body)); ok(res, { learners: ids.length }); }));
const campaignPerm = requirePerm('comms:campaign');
async function draftCampaign(req: any, name: string, templateId: string, variables: string[], learnerIds: string[], scheduledAt: string | null) {
  const orgId = orgIdOf(req);
  const t = await queryOne(`SELECT id, variable_names, status FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [templateId, orgId]);
  if (!t || t.status !== 'active') throw badRequest('Choose an active template.');
  const need = (typeof t.variable_names === 'string' ? JSON.parse(t.variable_names || '[]') : t.variable_names ?? []).length;
  if (variables.length !== need) throw badRequest(`This template needs ${need} value${need === 1 ? '' : 's'}.`);
  if (!learnerIds.length) throw badRequest('Nobody is in this group.');
  const id = newId();
  await exec(`INSERT INTO whatsapp_campaigns (id, org_id, name, template_id, audience, selector, variables, scheduled_at, created_by) VALUES ($1,$2,$3,$4,'parents',$5,$6,$7,$8)`,
    [id, orgId, name, templateId, JSON.stringify({ learner_ids: learnerIds }), JSON.stringify(variables), scheduledAt ? new Date(scheduledAt) : null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'whatsapp.broadcast_drafted', entityType: 'whatsapp_campaign', entityId: id, next: { name, learners: learnerIds.length }, req });
  return id;
}
router.post('/broadcasts', campaignPerm, wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(160), template_id: uuid, variables: z.array(z.string().max(1000)).max(10).default([]), scheduled_at: z.string().datetime({ offset: true }).nullish(), segment: segmentBody }), req.body);
  if (b.scheduled_at && new Date(b.scheduled_at) <= new Date()) throw badRequest('Pick a time in the future.');
  const ids = await segment(orgIdOf(req), b.segment);
  ok(res, { campaign_id: await draftCampaign(req, b.name, b.template_id, b.variables, ids, b.scheduled_at ?? null), learners: ids.length }, undefined, 201);
}));
/** Recent campaigns with what happened: read, replied within 3 days, booked a workshop within 7 days. */
router.get('/broadcasts', wrap(async (req, res) => {
  const rows = await query(`SELECT c.id, c.name, c.status, c.started_at, c.scheduled_at, c.total_recipients, t.name AS template,
      (SELECT COUNT(*) FROM whatsapp_recipients r WHERE r.campaign_id = c.id AND r.status IN ('sent','delivered','read')) AS sent,
      (SELECT COUNT(*) FROM whatsapp_recipients r WHERE r.campaign_id = c.id AND r.read_at IS NOT NULL) AS read_n,
      (SELECT COUNT(DISTINCT r.phone) FROM whatsapp_recipients r JOIN wa_conversation w ON w.org_id = c.org_id AND w.phone = r.phone AND w.direction = 'in' AND w.created_at BETWEEN c.started_at AND DATE_ADD(c.started_at, INTERVAL 3 DAY) WHERE r.campaign_id = c.id) AS replied,
      (SELECT COUNT(DISTINCT b.learner_id) FROM whatsapp_recipients r JOIN demo_bookings b ON b.learner_id = r.learner_id AND b.created_at BETWEEN c.started_at AND DATE_ADD(c.started_at, INTERVAL 7 DAY) WHERE r.campaign_id = c.id) AS booked
    FROM whatsapp_campaigns c JOIN whatsapp_templates t ON t.id = c.template_id WHERE c.org_id = $1 AND (c.kind IS NULL OR c.kind <> 'auto') ORDER BY c.created_at DESC LIMIT 30`, [orgIdOf(req)]);
  ok(res, rows.map((r: any) => ({ ...r, total_recipients: Number(r.total_recipients ?? 0), sent: Number(r.sent), read: Number(r.read_n), replied: Number(r.replied), booked: Number(r.booked) })));
}));
router.post('/broadcasts/:id/resend-unread', campaignPerm, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const c = await queryOne(`SELECT id, name, template_id, variables, started_at FROM whatsapp_campaigns WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!c || !c.started_at) throw notFound('Campaign');
  const ids = (await query(`SELECT DISTINCT learner_id FROM whatsapp_recipients WHERE campaign_id = $1 AND status IN ('sent','delivered') AND read_at IS NULL AND learner_id IS NOT NULL`, [c.id])).map((r: any) => r.learner_id);
  if (!ids.length) throw badRequest('Everyone who received it has read it.');
  const vars = typeof c.variables === 'string' ? JSON.parse(c.variables || '[]') : c.variables ?? [];
  ok(res, { campaign_id: await draftCampaign(req, `${c.name} (resend to unread)`.slice(0, 160), c.template_id, vars, ids, null), learners: ids.length }, undefined, 201);
}));

router.use(teamRouter);
router.use(labRouter);
router.use(sequencesRouter);

export default router;
