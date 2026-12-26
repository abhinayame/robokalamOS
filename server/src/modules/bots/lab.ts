import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { sessionReplies } from '../comms/aisensy.js';
import { definitionSchema } from './engine.js';
import { inlineSafe, retryMedia, transcribe, transcribeConfigured } from './media.js';
import { messengerConfigured } from './messenger.js';
import { startFlowFor } from './runtime.js';
import { withBytes } from '../files/store.js';

/**
 * Phase 37 (mounted inside /api/bots): bot versions and undo, A/B tests, bots started by staff from the inbox, photos and voice notes
 * in the inbox, and each person's language.
 */
export const labRouter = Router();
const read = requireAnyPerm('comms:manage', 'crm:read');
const build = requirePerm('comms:manage');
const manageInbox = requirePerm('crm:manage');
const phoneRe = /^(\+\d{10,15}|(ig|fb):\d{5,30})$/;
const KEEP = 50;

async function ownFlow(req: any, id: string) {
  const f = await queryOne(`SELECT * FROM wa_flows WHERE id = $1 AND org_id = $2`, [id, orgIdOf(req)]); if (!f) throw notFound('Bot');
  return { ...f, keywords: typeof f.keywords === 'string' ? JSON.parse(f.keywords || '[]') : f.keywords ?? [], definition: typeof f.definition === 'string' ? JSON.parse(f.definition) : f.definition, ab_split: Number(f.ab_split ?? 0) };
}

// ------------------------------------------------------------------ versions and undo
/** Keep the bot as it is now, before it changes. The newest 50 are kept. */
export async function snapshot(f: any, note: string, userId: string | null) {
  const n = Number((await queryOne(`SELECT COALESCE(MAX(version), 0) AS n FROM wa_flow_versions WHERE flow_id = $1`, [f.id]))?.n ?? 0) + 1;
  await exec(`INSERT INTO wa_flow_versions (id, org_id, flow_id, version, name, trigger_type, keywords, match_mode, priority, lang, definition, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [newId(), f.org_id, f.id, n, f.name, f.trigger_type, JSON.stringify(f.keywords ?? []), f.match_mode, Number(f.priority ?? 0), f.lang ?? 'en', JSON.stringify(f.definition), note, userId]);
  await exec(`DELETE FROM wa_flow_versions WHERE flow_id = $1 AND version <= $2`, [f.id, n - KEEP]);
  return n;
}
async function apply(f: any, v: any) {
  const d = definitionSchema.safeParse(JSON.parse(v.definition)); if (!d.success) throw conflict('That version no longer passes the checks, so it cannot be restored.', 'INVALID_VERSION');
  await exec(`UPDATE wa_flows SET name = $2, trigger_type = $3, keywords = $4, match_mode = $5, priority = $6, lang = $7, definition = $8 WHERE id = $1`, [f.id, v.name, v.trigger_type, v.keywords ?? '[]', v.match_mode, v.priority, v.lang, JSON.stringify(d.data)]);
  await exec(`DELETE FROM wa_flow_sessions WHERE flow_id = $1`, [f.id]);       // conversations mid-way may point at steps that no longer exist
}
labRouter.get('/flows/:id/versions', read, wrap(async (req, res) => {
  const f = await ownFlow(req, parse(uuid, req.params.id));
  const rows = await query(`SELECT v.id, v.version, v.name, v.trigger_type, v.lang, v.note, v.created_at, v.definition, u.full_name AS by_user FROM wa_flow_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.flow_id = $1 ORDER BY v.version DESC`, [f.id]);
  ok(res, { can_undo: rows.some((r: any) => r.note !== 'Undone change'),
    versions: rows.map((r: any) => { const d = JSON.parse(r.definition); return { id: r.id, version: r.version, name: r.name, trigger_type: r.trigger_type, lang: r.lang, note: r.note, created_at: r.created_at, by_user: r.by_user, steps: d.steps?.length ?? 0 }; }) });
}));
labRouter.get('/flows/:id/versions/:vid', read, wrap(async (req, res) => {
  const f = await ownFlow(req, parse(uuid, req.params.id));
  const v = await queryOne(`SELECT * FROM wa_flow_versions WHERE id = $1 AND flow_id = $2`, [parse(uuid, req.params.vid), f.id]); if (!v) throw notFound('Version');
  ok(res, { ...v, keywords: JSON.parse(v.keywords || '[]'), definition: JSON.parse(v.definition) });
}));
labRouter.post('/flows/:id/versions/:vid/restore', build, wrap(async (req, res) => {
  const f = await ownFlow(req, parse(uuid, req.params.id));
  const v = await queryOne(`SELECT * FROM wa_flow_versions WHERE id = $1 AND flow_id = $2`, [parse(uuid, req.params.vid), f.id]); if (!v) throw notFound('Version');
  await snapshot(f, 'Before restore', req.user!.id); await apply(f, v);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.version_restored', entityType: 'wa_flow', entityId: f.id, next: { version: v.version }, req });
  ok(res, { restored: v.version });
}));
/** Undo the last change. Each undo goes one step further back; what was undone stays in the history ("Undone change"). */
labRouter.post('/flows/:id/undo', build, wrap(async (req, res) => {
  const f = await ownFlow(req, parse(uuid, req.params.id));
  const v = await queryOne(`SELECT * FROM wa_flow_versions WHERE flow_id = $1 AND (note IS NULL OR note <> 'Undone change') ORDER BY version DESC LIMIT 1`, [f.id]);
  if (!v) throw conflict('There is nothing to undo.', 'NOTHING_TO_UNDO');
  await snapshot(f, 'Undone change', req.user!.id); await apply(f, v);
  await exec(`DELETE FROM wa_flow_versions WHERE id = $1`, [v.id]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.undo', entityType: 'wa_flow', entityId: f.id, next: { to_version: v.version }, req });
  ok(res, { restored: v.version });
}));

// ------------------------------------------------------------------ A/B tests
labRouter.put('/flows/:id/ab', build, wrap(async (req, res) => {
  const f = await ownFlow(req, parse(uuid, req.params.id));
  const b = parse(z.object({ definition: definitionSchema, split: z.number().int().min(5).max(95), restart: z.boolean().default(false) }), req.body);
  const fresh = !f.ab_split || b.restart;
  await exec(`UPDATE wa_flows SET ab_definition = $2, ab_split = $3, ab_started_at = ${fresh ? 'NOW(3)' : 'COALESCE(ab_started_at, NOW(3))'} WHERE id = $1`, [f.id, JSON.stringify(b.definition), b.split]);
  if (b.restart) await exec(`DELETE FROM wa_flow_sessions WHERE flow_id = $1 AND variant = 'B'`, [f.id]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: fresh ? 'bot.ab_started' : 'bot.ab_updated', entityType: 'wa_flow', entityId: f.id, next: { split: b.split, steps_b: b.definition.steps.length }, req });
  ok(res, { split: b.split });
}));
labRouter.delete('/flows/:id/ab', build, wrap(async (req, res) => {
  const f = await ownFlow(req, parse(uuid, req.params.id));
  await exec(`UPDATE wa_flows SET ab_definition = NULL, ab_split = 0, ab_started_at = NULL WHERE id = $1`, [f.id]);
  await exec(`DELETE FROM wa_flow_sessions WHERE flow_id = $1 AND variant = 'B'`, [f.id]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.ab_stopped', entityType: 'wa_flow', entityId: f.id, req });
  ok(res, { stopped: true });
}));
/** End the test with a winner. If B wins, B becomes the bot (the old one is kept as a version). */
labRouter.post('/flows/:id/ab/winner', build, wrap(async (req, res) => {
  const f = await ownFlow(req, parse(uuid, req.params.id)); const w = parse(z.object({ variant: z.enum(['A', 'B']) }), req.body).variant;
  if (!f.ab_split || !f.ab_definition) throw conflict('This bot has no A/B test running.', 'NO_TEST');
  if (w === 'B') {
    await snapshot(f, 'Before A/B winner', req.user!.id);
    await exec(`UPDATE wa_flows SET definition = ab_definition WHERE id = $1`, [f.id]);
    await exec(`DELETE FROM wa_flow_sessions WHERE flow_id = $1 AND (variant IS NULL OR variant = 'A')`, [f.id]);
    await exec(`UPDATE wa_flow_sessions SET variant = NULL WHERE flow_id = $1`, [f.id]);
  } else await exec(`DELETE FROM wa_flow_sessions WHERE flow_id = $1 AND variant = 'B'`, [f.id]);
  await exec(`UPDATE wa_flows SET ab_definition = NULL, ab_split = 0, ab_started_at = NULL WHERE id = $1`, [f.id]);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'bot.ab_winner', entityType: 'wa_flow', entityId: f.id, next: { winner: w }, req });
  ok(res, { winner: w });
}));
labRouter.get('/flows/:id/ab', read, wrap(async (req, res) => {
  const f = await ownFlow(req, parse(uuid, req.params.id));
  if (!f.ab_split) return ok(res, { running: false });
  const rows = await query(`SELECT variant, kind, detail, COUNT(DISTINCT phone) AS people FROM wa_flow_events WHERE flow_id = $1 AND variant IS NOT NULL AND created_at >= $2 AND kind IN ('start','finish','action') GROUP BY variant, kind, detail`, [f.id, f.ab_started_at]);
  const goals = await query(`SELECT variant, COUNT(DISTINCT phone) AS people FROM wa_flow_events WHERE flow_id = $1 AND variant IS NOT NULL AND created_at >= $2 AND kind = 'action' AND detail IN ('enquiry','booking','camps') GROUP BY variant`, [f.id, f.ab_started_at]);
  const n = (v: string, kind: string, detail?: string) => rows.filter((r: any) => r.variant === v && r.kind === kind && (detail === undefined || r.detail === detail)).reduce((s: number, r: any) => s + Number(r.people), 0);
  const hasGoal = /"action":"(enquiry|booking|camps)"/.test(JSON.stringify(f.definition) + String(f.ab_definition ?? ''));   // a bot that collects leads is judged on leads, else on finishing
  const metric = hasGoal ? 'lead' : 'finish';
  const variants = Object.fromEntries((['A', 'B'] as const).map((v) => {
    const started = n(v, 'start'); const finished = n(v, 'finish'); const leads = Number(goals.find((g: any) => g.variant === v)?.people ?? 0); const handoffs = n(v, 'action', 'handoff');
    const wins = metric === 'lead' ? leads : finished;
    return [v, { started, finished, leads, handoffs, rate: started ? Math.round((wins / started) * 1000) / 10 : null }];
  }));
  // two-proportion z-test on the goal: is the difference likely to be real?
  const A = variants.A as any; const B = variants.B as any; const wa = metric === 'lead' ? A.leads : A.finished; const wb = metric === 'lead' ? B.leads : B.finished;
  let verdict: { leader: 'A' | 'B' | null; confident: boolean; message: string };
  if (A.started < 20 || B.started < 20) verdict = { leader: null, confident: false, message: `Too early: each version needs at least 20 conversations (A ${A.started}, B ${B.started}).` };
  else {
    const p = (wa + wb) / (A.started + B.started); const se = Math.sqrt(p * (1 - p) * (1 / A.started + 1 / B.started));
    const z = se > 0 ? (wb / B.started - wa / A.started) / se : 0; const leader = z > 0 ? 'B' : z < 0 ? 'A' : null;
    verdict = Math.abs(z) >= 1.96 ? { leader, confident: true, message: `${leader} is ahead and the difference is very likely real (95% confidence).` }
      : { leader, confident: false, message: leader ? `${leader} is ahead, but it could still be chance. Let it run longer.` : 'No difference so far.' };
  }
  ok(res, { running: true, split: f.ab_split, started_at: f.ab_started_at, metric, variants, verdict });
}));

// ------------------------------------------------------------------ inbox: run a bot, language, photos and voice notes
labRouter.post('/inbox/:phone/run-bot', manageInbox, limit('inbox run bot', 60), wrap(async (req, res) => {
  const phone = parse(z.string().regex(phoneRe), String(req.params.phone)); const orgId = orgIdOf(req);
  const flowId = parse(z.object({ flow_id: uuid }), req.body).flow_id;
  const c = await queryOne(`SELECT last_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]); if (!c) throw notFound('Conversation');
  if (!c.last_in_at || new Date(c.last_in_at).getTime() < Date.now() - 24 * 3600_000) throw conflict('More than 24 hours since they last wrote. WhatsApp only allows an approved template now.', 'WINDOW_CLOSED');
  if (phone.includes(':') ? !messengerConfigured() : !sessionReplies()) throw conflict('Sending replies is not set up on the server.', 'NOT_CONFIGURED');
  const f = await queryOne(`SELECT name, active FROM wa_flows WHERE id = $1 AND org_id = $2`, [flowId, orgId]); if (!f) throw notFound('Bot');
  if (!f.active) throw conflict('Switch the bot on first.', 'NOT_ACTIVE');
  await startFlowFor(orgId, phone, flowId);
  await audit({ orgId, actor: req.user, action: 'bot.started_by_staff', entityType: 'wa_flow', entityId: flowId, next: { phone: phone.replace(/\d(?=\d{4})/g, '•') }, req });
  ok(res, { started: f.name });
}));
labRouter.put('/inbox/:phone/lang', manageInbox, wrap(async (req, res) => {
  const phone = parse(z.string().regex(phoneRe), String(req.params.phone));
  const lang = parse(z.object({ lang: z.enum(['en', 'te', 'hi']).nullable() }), req.body).lang;
  const r: any = await exec(`UPDATE wa_contacts SET lang = $3 WHERE org_id = $1 AND phone = $2`, [orgIdOf(req), phone, lang]);
  if (!Number(r?.affectedRows)) throw notFound('Conversation');
  ok(res, { lang });
}));
labRouter.get('/inbox/media/:id', read, wrap(async (req, res) => {
  const m = await withBytes(await queryOne(`SELECT kind, mime_type, file_name, data, storage_key FROM wa_media WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]));
  if (!m?.data) throw notFound('File');
  const inline = inlineSafe(m.mime_type, m.kind);
  res.setHeader('Content-Type', inline ? m.mime_type : 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${String(m.file_name || `whatsapp-${m.kind}`).replace(/[^\w.-]/g, '_')}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox"); res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(m.data);
}));
/** A photo / video / document that could not be downloaded when it arrived: try again (Meta keeps it for about 30 days). */
labRouter.post('/inbox/media/:id/retry', manageInbox, limit('media retry', 30), wrap(async (req, res) => {
  const status = await retryMedia(orgIdOf(req), parse(uuid, req.params.id));
  if (!status) throw notFound('File');
  if (status === 'failed') throw conflict('WhatsApp did not give the file. It may be older than 30 days, or the number\'s token cannot read it.', 'MEDIA_UNAVAILABLE');
  if (status === 'too_big') throw conflict('The file is larger than the server keeps (WA_MEDIA_MAX_MB).', 'TOO_BIG');
  ok(res, { status });
}));
labRouter.post('/inbox/media/:id/transcribe', manageInbox, limit('transcribe', 30), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const m = await withBytes(await queryOne(`SELECT md.id, md.kind, md.mime_type, md.data, md.storage_key, md.phone, c.lang FROM wa_media md LEFT JOIN wa_contacts c ON c.org_id = md.org_id AND c.phone = md.phone WHERE md.id = $1 AND md.org_id = $2`, [parse(uuid, req.params.id), orgId]));
  if (!m) throw notFound('File');
  if (m.kind !== 'audio' || !m.data) throw badRequest('Only voice notes and audio can be written out.');
  if (!transcribeConfigured()) throw conflict('Voice notes cannot be written out yet: set TRANSCRIBE_PROVIDER (sarvam or openai) and its key on the server.', 'NOT_CONFIGURED');
  const t = await transcribe(m.data, m.mime_type, m.lang ?? null);
  if (!t) { await exec(`UPDATE wa_media SET status = 'failed' WHERE id = $1`, [m.id]); throw conflict('The voice note could not be written out. Try again later.', 'TRANSCRIBE_FAILED'); }
  await exec(`UPDATE wa_media SET transcript = $2, transcript_lang = $3, status = 'transcribed' WHERE id = $1`, [m.id, t.text, t.lang]);
  await exec(`UPDATE wa_conversation SET body = $2 WHERE media_id = $1 AND org_id = $3`, [m.id, t.text, orgId]);
  ok(res, { transcript: t.text, lang: t.lang });
}));
