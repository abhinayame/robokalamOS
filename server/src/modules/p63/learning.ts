import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { runAi, aiConfigured } from '../../lib/ai.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { learnerScope } from '../../lib/scope.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { bytesOf } from '../files/store.js';
import { saveSettings, settingsOf } from './settings.js';
import { walletBalance } from './growth.js';

/**
 * Phase 63, learning and families:
 * 12. The parent app: the installable app (PWA, push) already had attendance, fees and classes; this adds one "family" summary per child with
 *     homework due, class recordings, the wallet and the homework helper.
 * 13. A child's own portfolio page to share with family: only while the parent's showcase consent stands; photos only with photo consent.
 * 14. Skill levels: a track has levels, each a list of skills a trainer ticks off; a level is reached when all its skills (and all lower
 *     levels') are verified, and its certificate (if one is chosen) is issued then.
 * 15. AI homework helper: answers only from the child's own course material, says so when the material does not cover it, explains rather
 *     than hands over answers, and every question and answer is visible to the parent.
 * 16. Class recordings library: Zoom recordings (already saved) and links a trainer adds for other classes, for the batch only.
 */
export const p63LearningRouter = Router();
export const p63LearningPublic = Router();

async function visibleLearner(req: Request, id: string) {
  const p = new Params(); const sc = learnerScope(req.user!, p, 'l');
  const l = await queryOne(`SELECT l.id, l.full_name, l.org_id, l.showcase_consent, l.photo_consent FROM learners l WHERE l.id = ${p.add(id)} AND l.org_id = ${p.add(orgIdOf(req))} AND l.deleted_at IS NULL ${sc ? `AND ${sc}` : ''}`, p.values);
  if (!l) throw notFound('Learner');
  return l;
}
const isFamily = (req: Request) => req.user!.roles.includes('parent') || req.user!.roles.includes('learner');
async function canManageBatch(req: Request, batchId: string) {
  const a = req.user!.access; const b = await queryOne(`SELECT id, branch_id FROM batches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [batchId, orgIdOf(req)]);
  if (!b) throw notFound('Batch');
  if (a.orgWide || (b.branch_id && a.branchIds.includes(b.branch_id))) return b;
  if (a.teacher && await queryOne(`SELECT 1 AS x FROM teacher_batch_memberships WHERE batch_id = $1 AND teacher_user_id = $2 AND status = 'active'`, [batchId, req.user!.id])) return b;
  throw forbidden('You can only manage your own batches.');
}

// =============================================================================== 12. the family summary
async function homeworkOf(orgId: string, learnerId: string) {
  return query(`SELECT a.id, a.title, a.due_at, b.name AS batch_name, s.status AS submission_status, s.submitted_at FROM assignments a
      JOIN learner_batch_memberships m ON m.batch_id = a.batch_id AND m.learner_id = $2 AND m.status = 'active' JOIN batches b ON b.id = a.batch_id
      LEFT JOIN submissions s ON s.assignment_id = a.id AND s.learner_id = $2
      WHERE a.org_id = $1 AND a.deleted_at IS NULL AND (a.due_at IS NULL OR a.due_at > DATE_SUB(NOW(3), INTERVAL 14 DAY)) ORDER BY a.due_at IS NULL, a.due_at LIMIT 20`, [orgId, learnerId]);
}
async function recordingsOf(orgId: string, learnerId: string) {
  return query(`SELECT r.id, COALESCE(r.title, s.title) AS title, r.share_url, r.passcode, r.duration_min, COALESCE(r.recorded_at, s.starts_at) AS recorded_at, b.name AS batch_name FROM class_recordings r
      JOIN class_sessions s ON s.id = r.session_id JOIN batches b ON b.id = s.batch_id JOIN learner_batch_memberships m ON m.batch_id = s.batch_id AND m.learner_id = $2 AND m.status = 'active'
      WHERE r.org_id = $1 ORDER BY COALESCE(r.recorded_at, s.starts_at) DESC LIMIT 50`, [orgId, learnerId]);
}
p63LearningRouter.get('/family/:learnerId', requireAnyPerm('portal:parent', 'portal:learner', 'learner:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const l = await visibleLearner(req, parse(uuid, req.params.learnerId)); const s = await settingsOf(orgId);
  const page = await queryOne(`SELECT token, enabled FROM portfolio_pages WHERE learner_id = $1`, [l.id]);
  ok(res, { learner: { id: l.id, full_name: l.full_name }, homework: await homeworkOf(orgId, l.id), recordings: await recordingsOf(orgId, l.id),
    wallet: s.wallet_on ? { balance: (await walletBalance(orgId, l.id)) / 100 } : null,
    helper: s.helper_on ? { on: true, daily_limit: s.helper_daily_limit, recent: await query(`SELECT id, question, answer, answered, created_at FROM homework_chats WHERE org_id = $1 AND learner_id = $2 ORDER BY created_at DESC LIMIT 10`, [orgId, l.id]) } : { on: false },
    levels: await levelsOf(orgId, l.id),
    portfolio_page: { consent: !!l.showcase_consent, url: page?.enabled ? `${appUrl()}/kid/${page.token}` : null } });
}));

// =============================================================================== 13. a child's portfolio page
p63LearningRouter.put('/portfolio-page/:learnerId', requireAnyPerm('portal:parent', 'portfolio:review'), wrap(async (req, res) => {
  const b = parse(z.object({ enabled: z.boolean() }), req.body); const orgId = orgIdOf(req);
  const l = await visibleLearner(req, parse(uuid, req.params.learnerId));
  if (b.enabled && !l.showcase_consent) throw conflict('The parent has not agreed to share this child\'s work (showcase consent). They can agree on their family page.', 'NO_CONSENT');
  const token = crypto.randomBytes(12).toString('base64url');
  await exec(`INSERT INTO portfolio_pages (learner_id, org_id, token, enabled, created_by) VALUES ($1,$2,$3,$4,$5) ON DUPLICATE KEY UPDATE enabled = VALUES(enabled)`, [l.id, orgId, token, b.enabled ? 1 : 0, req.user!.id]);
  const page = await queryOne(`SELECT token, enabled FROM portfolio_pages WHERE learner_id = $1`, [l.id]);
  await audit({ orgId, actor: req.user, action: b.enabled ? 'portfolio.page_shared' : 'portfolio.page_unshared', entityType: 'learner', entityId: l.id, req });
  ok(res, { url: page?.enabled ? `${appUrl()}/kid/${page.token}` : null });
}));
async function pageByToken(token: string) {
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(token)) throw notFound('Page');
  const p = await queryOne(`SELECT pp.learner_id, pp.org_id, l.full_name, l.showcase_consent, l.photo_consent, o.name AS org_name, o.brand_app_name, o.brand_color, o.slug FROM portfolio_pages pp
      JOIN learners l ON l.id = pp.learner_id AND l.deleted_at IS NULL JOIN organizations o ON o.id = pp.org_id WHERE pp.token = $1 AND pp.enabled = TRUE`, [token]);
  if (!p || !p.showcase_consent) throw notFound('Page');   // consent taken back = the page is gone at once
  return p;
}
p63LearningPublic.get('/kid/:token', limit('portfolio page', 120), wrap(async (req, res) => {
  const p = await pageByToken(String(req.params.token));
  await exec(`UPDATE portfolio_pages SET views = views + 1 WHERE learner_id = $1`, [p.learner_id]);
  const items = await query(`SELECT i.id, i.title, i.description, i.video_url, i.created_at, b.name AS batch_name FROM portfolio_items i LEFT JOIN batches b ON b.id = i.batch_id WHERE i.learner_id = $1 AND i.status = 'published' AND i.deleted_at IS NULL ORDER BY i.created_at DESC LIMIT 60`, [p.learner_id]);
  const files = p.photo_consent && items.length ? await query(`SELECT id, owner_id, original_name, mime_type FROM files WHERE owner_type = 'portfolio' AND owner_id IN (${items.map((_, i) => `$${i + 1}`).join(',')}) AND deleted_at IS NULL AND (mime_type LIKE 'image/%' OR mime_type LIKE 'video/%')`, items.map((i) => i.id)) : [];
  const certs = await query(`SELECT title, course_name, issued_on, code FROM certificates WHERE learner_id = $1 AND revoked_at IS NULL ORDER BY issued_on DESC LIMIT 20`, [p.learner_id]);
  ok(res, { name: String(p.full_name).split(/\s+/)[0], school: p.brand_app_name || p.org_name, color: p.brand_color, photos_allowed: !!p.photo_consent,
    items: items.map((i) => ({ ...i, files: files.filter((f) => f.owner_id === i.id).map((f) => ({ id: f.id, name: f.original_name, mime: f.mime_type, url: `/api/public/kid/${req.params.token}/files/${f.id}` })) })),
    certificates: certs, levels: (await levelsOf(p.org_id, p.learner_id)).filter((t) => t.reached > 0).map((t) => ({ track: t.name, level: t.reached, title: t.levels.find((x: any) => x.level === t.reached)?.title ?? null })) });
}));
p63LearningPublic.get('/kid/:token/files/:fileId', limit('portfolio file', 300), wrap(async (req, res) => {
  const p = await pageByToken(String(req.params.token)); if (!p.photo_consent) throw notFound('File');
  const f = await queryOne(`SELECT f.id, f.mime_type, f.data, f.storage_key FROM files f JOIN portfolio_items i ON i.id = f.owner_id AND f.owner_type = 'portfolio' AND i.status = 'published' AND i.deleted_at IS NULL
      WHERE f.id = $1 AND i.learner_id = $2 AND f.deleted_at IS NULL AND (f.mime_type LIKE 'image/%' OR f.mime_type LIKE 'video/%')`, [parse(uuid, req.params.fileId), p.learner_id]);
  if (!f) throw notFound('File');
  const buf = await bytesOf(f); if (!buf) throw notFound('File');
  res.setHeader('Content-Type', f.mime_type); res.setHeader('Cache-Control', 'private, max-age=300'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.end(buf);
}));

// =============================================================================== 14. skill levels
const skillKey = z.string().trim().regex(/^[a-z0-9_]{2,40}$/, 'Keys use a-z, 0-9 and _.');
const trackBody = z.object({ name: z.string().trim().min(2).max(120), levels: z.array(z.object({ level: z.number().int().min(1).max(10), title: z.string().trim().min(2).max(80),
  skills: z.array(z.object({ key: skillKey, label: z.string().trim().min(2).max(120) })).min(1).max(30), certificate_design_id: uuid.nullish() })).min(1).max(10) })
  .superRefine((b, ctx) => {
    const lv = b.levels.map((x) => x.level); if (new Set(lv).size !== lv.length) ctx.addIssue({ code: 'custom', path: ['levels'], message: 'Each level number once.' });
    const keys = b.levels.flatMap((x) => x.skills.map((s) => s.key)); if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', path: ['levels'], message: 'Each skill key once in the track.' });
  });
const manageSkills = requireAnyPerm('lms:manage', 'classroom:manage');
p63LearningRouter.get('/skill-tracks', requireAnyPerm('classroom:read', 'lms:read', 'portal:parent', 'portal:learner'), wrap(async (req, res) => {
  ok(res, (await query(`SELECT id, name, levels, status, created_at FROM skill_tracks WHERE org_id = $1 AND status = 'active' ORDER BY name`, [orgIdOf(req)])).map((t) => ({ ...t, levels: typeof t.levels === 'string' ? JSON.parse(t.levels) : t.levels })));
}));
async function checkDesigns(orgId: string, b: z.infer<typeof trackBody>) {
  for (const l of b.levels) if (l.certificate_design_id && !(await queryOne(`SELECT 1 AS x FROM certificate_designs WHERE id = $1 AND org_id = $2 AND status = 'active'`, [l.certificate_design_id, orgId]))) throw notFound('Certificate design');
}
p63LearningRouter.post('/skill-tracks', manageSkills, wrap(async (req, res) => {
  const b = parse(trackBody, req.body); const orgId = orgIdOf(req); await checkDesigns(orgId, b); const id = newId();
  await exec(`INSERT INTO skill_tracks (id, org_id, name, levels, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, b.name, JSON.stringify([...b.levels].sort((x, y) => x.level - y.level)), req.user!.id]);
  ok(res, { id }, undefined, 201);
}));
p63LearningRouter.put('/skill-tracks/:id', manageSkills, wrap(async (req, res) => {
  const b = parse(trackBody, req.body); const orgId = orgIdOf(req); await checkDesigns(orgId, b);
  const r: any = await exec(`UPDATE skill_tracks SET name = $3, levels = $4 WHERE id = $1 AND org_id = $2 AND status = 'active'`, [parse(uuid, req.params.id), orgId, b.name, JSON.stringify([...b.levels].sort((x, y) => x.level - y.level))]);
  if (!r.affectedRows) throw notFound('Skill track'); ok(res, { saved: true });
}));
p63LearningRouter.delete('/skill-tracks/:id', manageSkills, wrap(async (req, res) => {
  const r: any = await exec(`UPDATE skill_tracks SET status = 'archived' WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r.affectedRows) throw notFound('Skill track'); ok(res, { archived: true });
}));
export async function levelsOf(orgId: string, learnerId: string) {
  const tracks = await query(`SELECT id, name, levels FROM skill_tracks WHERE org_id = $1 AND status = 'active' ORDER BY name`, [orgId]);
  const checks = await query(`SELECT track_id, skill_key, verified_at FROM learner_skill_checks WHERE learner_id = $1`, [learnerId]);
  const reached = await query(`SELECT track_id, level, reached_at, certificate_id FROM learner_skill_levels WHERE learner_id = $1`, [learnerId]);
  return tracks.map((t) => {
    const levels = (typeof t.levels === 'string' ? JSON.parse(t.levels) : t.levels) as any[];
    const done = new Set(checks.filter((c) => c.track_id === t.id).map((c) => c.skill_key));
    const top = reached.filter((r) => r.track_id === t.id).reduce((m, r) => Math.max(m, Number(r.level)), 0);
    return { id: t.id, name: t.name, reached: top, levels: levels.map((l) => ({ level: l.level, title: l.title, skills: l.skills.map((s: any) => ({ ...s, verified: done.has(s.key) })), done: l.skills.every((s: any) => done.has(s.key)) })) };
  });
}
p63LearningRouter.get('/skills/:learnerId', requireAnyPerm('classroom:read', 'portal:parent', 'portal:learner', 'learner:read'), wrap(async (req, res) => {
  const l = await visibleLearner(req, parse(uuid, req.params.learnerId)); ok(res, await levelsOf(orgIdOf(req), l.id));
}));
p63LearningRouter.post('/skills/:learnerId/verify', requireAnyPerm('classroom:manage', 'attendance:manage', 'lms:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ track_id: uuid, skill_key: skillKey, verified: z.boolean() }), req.body); const orgId = orgIdOf(req);
  if (isFamily(req)) throw forbidden('Only trainers verify skills.');
  const l = await visibleLearner(req, parse(uuid, req.params.learnerId));
  const t = await queryOne(`SELECT id, name, levels FROM skill_tracks WHERE id = $1 AND org_id = $2 AND status = 'active'`, [b.track_id, orgId]); if (!t) throw notFound('Skill track');
  const levels = (typeof t.levels === 'string' ? JSON.parse(t.levels) : t.levels) as any[];
  if (!levels.some((x) => x.skills.some((s: any) => s.key === b.skill_key))) throw notFound('Skill');
  const newLevels = await tx(async (db) => {
    if (b.verified) await exec(`INSERT IGNORE INTO learner_skill_checks (org_id, learner_id, track_id, skill_key, verified_by) VALUES ($1,$2,$3,$4,$5)`, [orgId, l.id, t.id, b.skill_key, req.user!.id], db);
    else await exec(`DELETE FROM learner_skill_checks WHERE learner_id = $1 AND track_id = $2 AND skill_key = $3`, [l.id, t.id, b.skill_key], db);
    // a level is reached when it and every lower level are complete; reached levels are kept (a certificate is not taken back by an untick)
    const done = new Set((await query(`SELECT skill_key FROM learner_skill_checks WHERE learner_id = $1 AND track_id = $2`, [l.id, t.id], db)).map((r) => r.skill_key));
    const got: number[] = [];
    for (const lv of [...levels].sort((x, y) => x.level - y.level)) {
      if (!lv.skills.every((s: any) => done.has(s.key))) break;
      const ins: any = await exec(`INSERT IGNORE INTO learner_skill_levels (org_id, learner_id, track_id, level) VALUES ($1,$2,$3,$4)`, [orgId, l.id, t.id, lv.level], db);
      if (!ins.affectedRows) continue;
      got.push(lv.level);
      if (lv.certificate_design_id) {
        const design = await queryOne(`SELECT * FROM certificate_designs WHERE id = $1 AND org_id = $2 AND status = 'active'`, [lv.certificate_design_id, orgId], db);
        const org = await queryOne(`SELECT name, brand_app_name, timezone FROM organizations WHERE id = $1`, [orgId], db);
        if (design) {
          const { issueCertificate } = await import('../certificates/service.js');
          const certId = await issueCertificate(db, { orgId, orgName: org?.brand_app_name || org?.name, design, learner: { id: l.id, full_name: l.full_name }, date: new Date().toISOString().slice(0, 10), issuedBy: req.user!.id, courseName: `${t.name}: Level ${lv.level} (${lv.title})` });
          if (certId) await exec(`UPDATE learner_skill_levels SET certificate_id = $4 WHERE learner_id = $1 AND track_id = $2 AND level = $3`, [l.id, t.id, lv.level, certId], db);
        }
      }
    }
    return got;
  });
  ok(res, { saved: true, new_levels: newLevels, tracks: await levelsOf(orgId, l.id) });
}));

// =============================================================================== 15. AI homework helper
const HelperAnswer = z.object({ in_material: z.boolean(), answer: z.string().max(3000), used_sections: z.array(z.string().max(160)).max(8) });
async function materialFor(orgId: string, learnerId: string) {
  const parts: { title: string; text: string }[] = [];
  const batches = await query(`SELECT b.id, b.name, b.course_id FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id WHERE m.learner_id = $1 AND m.status = 'active' AND b.org_id = $2`, [learnerId, orgId]);
  for (const b of batches) {
    if (b.course_id) for (const t of await query(`SELECT title, objectives FROM course_topics WHERE course_id = $1 AND deleted_at IS NULL ORDER BY position LIMIT 60`, [b.course_id])) parts.push({ title: `Topic: ${t.title}`, text: String(t.objectives ?? '') });
    for (const m of await query(`SELECT title, description FROM materials WHERE batch_id = $1 AND deleted_at IS NULL ORDER BY position LIMIT 60`, [b.id])) parts.push({ title: `Material: ${m.title}`, text: String(m.description ?? '') });
    for (const a of await query(`SELECT title, description, instructions FROM assignments WHERE batch_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 20`, [b.id])) parts.push({ title: `Assignment: ${a.title}`, text: `${a.description ?? ''}\n${a.instructions ?? ''}` });
  }
  for (const x of await query(`SELECT c.title AS course, ls.title, ls.body FROM lms_enrollments e JOIN lms_courses c ON c.id = e.course_id AND c.deleted_at IS NULL JOIN lms_lessons ls ON ls.course_id = c.id AND ls.deleted_at IS NULL
      WHERE e.learner_id = $1 AND e.org_id = $2 AND ls.kind IN ('text','article','reading') ORDER BY c.title, ls.position LIMIT 80`, [learnerId, orgId]).catch(() => [])) parts.push({ title: `${x.course}: ${x.title}`, text: String(x.body ?? '') });
  return parts.filter((p) => p.title.trim());
}
/** The parts of the material that share the most words with the question, up to ~12,000 characters. */
export function pickMaterial(parts: { title: string; text: string }[], question: string, budget = 12_000) {
  const words = new Set(question.toLowerCase().match(/[a-zऀ-ॿఀ-౿0-9]{3,}/g) ?? []);
  const scored = parts.map((p) => { const t = `${p.title} ${p.text}`.toLowerCase(); let n = 0; for (const w of words) if (t.includes(w)) n++; return { p, n }; }).sort((a, b) => b.n - a.n);
  const out: typeof parts = []; let used = 0;
  for (const s of scored) { const len = s.p.title.length + s.p.text.length; if (used + len > budget) continue; out.push({ title: s.p.title, text: s.p.text.slice(0, 3000) }); used += len; }
  return out;
}
p63LearningRouter.post('/helper/ask', requireAnyPerm('portal:learner', 'portal:parent'), limit('homework helper', 30), wrap(async (req, res) => {
  const b = parse(z.object({ learner_id: uuid, question: z.string().trim().min(5, 'Ask a full question.').max(1000) }), req.body);
  const orgId = orgIdOf(req); const s = await settingsOf(orgId); if (!s.helper_on) throw forbidden('The homework helper is not switched on by the school.');
  const l = await visibleLearner(req, b.learner_id);
  const today = Number((await queryOne(`SELECT COUNT(*) AS n FROM homework_chats WHERE learner_id = $1 AND created_at > DATE_SUB(NOW(3), INTERVAL 1 DAY)`, [l.id]))?.n ?? 0);
  if (today >= s.helper_daily_limit) throw conflict(`That is ${s.helper_daily_limit} questions today, the daily limit. Ask your trainer in class, or come back tomorrow.`, 'DAILY_LIMIT');
  const mat = pickMaterial(await materialFor(orgId, l.id), b.question);
  let answer: string; let answered = false; let sources: string[] = [];
  if (!aiConfigured()) answer = 'The homework helper is not set up yet (no AI key on the server). Please ask your trainer.';
  else if (!mat.length) answer = 'Your course material has nothing I can answer from yet. Please ask your trainer in the next class.';
  else {
    const r = await runAi({ maxTokens: 1500, schema: HelperAnswer,
      system: 'You help a school child with robotics / coding homework. Use ONLY the course material given. If the material does not cover the question, set in_material to false and say kindly that the trainer will help; do not answer from general knowledge. Explain step by step and ask a guiding question so the child thinks; do not simply hand over the finished homework answer. Simple words, short sentences. Never ask for personal details.',
      user: `Course material:\n${mat.map((m) => `### ${m.title}\n${m.text}`).join('\n\n')}\n\nThe child asks: ${b.question}` });
    if (!r) answer = 'The homework helper could not answer just now. Please try again later or ask your trainer.';
    else { answered = r.in_material; answer = r.in_material ? r.answer : (r.answer || 'That is not in your course material yet. Please ask your trainer in the next class.'); sources = r.used_sections.filter((x) => mat.some((m) => m.title === x)); }
  }
  const id = newId();
  await exec(`INSERT INTO homework_chats (id, org_id, learner_id, asked_by, question, answer, sources, answered) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, orgId, l.id, req.user!.id, b.question, answer, JSON.stringify(sources), answered ? 1 : 0]);
  ok(res, { id, answer, answered, sources, left_today: Math.max(0, s.helper_daily_limit - today - 1) });
}));
p63LearningRouter.get('/helper/history/:learnerId', requireAnyPerm('portal:learner', 'portal:parent', 'learner:read'), wrap(async (req, res) => {
  const l = await visibleLearner(req, parse(uuid, req.params.learnerId));
  ok(res, await query(`SELECT h.id, h.question, h.answer, h.answered, h.sources, h.created_at, u.full_name AS asked_by FROM homework_chats h LEFT JOIN users u ON u.id = h.asked_by WHERE h.learner_id = $1 AND h.org_id = $2 ORDER BY h.created_at DESC LIMIT 100`, [l.id, orgIdOf(req)]));
}));
p63LearningRouter.put('/helper/settings', requireAnyPerm('lms:manage', 'org:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ on: z.boolean(), daily_limit: z.number().int().min(1).max(100) }), req.body);
  await saveSettings(orgIdOf(req), req.user!.id, { helper_on: b.on, helper_daily_limit: b.daily_limit }); ok(res, { saved: true, ai_configured: aiConfigured() });
}));
p63LearningRouter.get('/helper/settings', requireAnyPerm('lms:read', 'org:manage'), wrap(async (req, res) => {
  const s = await settingsOf(orgIdOf(req)); ok(res, { on: s.helper_on, daily_limit: s.helper_daily_limit, ai_configured: aiConfigured() });
}));

// =============================================================================== 16. recordings library
p63LearningRouter.get('/recordings', requireAnyPerm('classroom:read', 'portal:parent', 'portal:learner'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ learner_id: uuid.optional(), batch_id: uuid.optional() }), req.query);
  if (q.learner_id) { const l = await visibleLearner(req, q.learner_id); return void ok(res, await recordingsOf(orgId, l.id)); }
  if (!q.batch_id) throw badRequest('Choose a batch or a learner.');
  if (isFamily(req)) throw forbidden(); await canManageBatch(req, q.batch_id).catch(async (e) => { if (!req.user!.permissions.has('classroom:read')) throw e; });
  ok(res, await query(`SELECT r.id, COALESCE(r.title, s.title) AS title, r.share_url, r.passcode, r.duration_min, r.provider, COALESCE(r.recorded_at, s.starts_at) AS recorded_at, s.id AS session_id FROM class_recordings r JOIN class_sessions s ON s.id = r.session_id
      WHERE r.org_id = $1 AND s.batch_id = $2 ORDER BY COALESCE(r.recorded_at, s.starts_at) DESC LIMIT 200`, [orgId, q.batch_id]));
}));
p63LearningRouter.post('/recordings', requireAnyPerm('classroom:manage', 'attendance:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ session_id: uuid, share_url: z.string().trim().url().startsWith('https://', 'Use an https:// link.').max(1000), title: z.string().trim().max(160).nullish(), passcode: z.string().trim().max(100).nullish() }), req.body);
  const orgId = orgIdOf(req); if (isFamily(req)) throw forbidden();
  const s = await queryOne(`SELECT id, batch_id, starts_at FROM class_sessions WHERE id = $1 AND org_id = $2`, [b.session_id, orgId]); if (!s) throw notFound('Class');
  await canManageBatch(req, s.batch_id);
  const id = newId();
  await exec(`INSERT INTO class_recordings (id, org_id, session_id, provider, share_url, passcode, recorded_at, event_key, title, added_by) VALUES ($1,$2,$3,'link',$4,$5,$6,$7,$8,$9)`, [id, orgId, s.id, b.share_url, b.passcode ?? null, new Date(s.starts_at), `link:${id}`, b.title ?? null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'class.recording_added', entityType: 'class_session', entityId: s.id, next: { recording: id }, req });
  ok(res, { id }, undefined, 201);
}));
p63LearningRouter.delete('/recordings/:id', requireAnyPerm('classroom:manage', 'attendance:manage'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r = await queryOne(`SELECT r.id, r.provider, s.batch_id FROM class_recordings r JOIN class_sessions s ON s.id = r.session_id WHERE r.id = $1 AND r.org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!r) throw notFound('Recording'); if (r.provider !== 'link') throw conflict('Zoom recordings are managed in Zoom.', 'ZOOM');
  await canManageBatch(req, r.batch_id); await exec(`DELETE FROM class_recordings WHERE id = $1`, [r.id]); ok(res, { deleted: true });
}));
