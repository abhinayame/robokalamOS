import { randomBytes } from 'node:crypto';
import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Params, exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { inspectFile, placeBytes, sanitizeName, sha256 } from '../files/store.js';
import { act, addDays, hrPeople, settingsOf, tell, today } from './common.js';

/**
 * Phase 60, the people side:
 *  5. 360° feedback inside a review: peers, reports and others are asked; the employee sees only an anonymous summary (from 2 answers),
 *     HR and the reviewer see who said what. And pulse surveys: a short anonymous survey that opens a new round every week, fortnight or month,
 *     with the trend across rounds (results stay hidden under 3 answers, as for every anonymous survey).
 *  7. A public careers page: open jobs marked public are listed at /careers/<organization>; people apply with their CV, which lands in hiring.
 * Mounted at /api/hr/talent (HR and reviewers), /api/hr/talent-me (the employee) and /api/public/careers (no sign-in).
 */
export const talentRouter = Router();
export const talentMe = Router();
export const publicCareers = Router();
talentRouter.use(requireOrg); talentMe.use(requireOrg, requirePerm('hr:self'));
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage');
const me = (req: Request) => req.user!.id;
const ymdOf = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const json = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };
const MIN_FEEDBACK = 2; const MIN_ANSWERS = 3;

// ================================================================== 5a. 360° feedback
const RELATIONS = ['peer', 'report', 'manager', 'other'] as const;
async function reviewOf(req: Request, id: string) {
  const r = await queryOne(`SELECT r.*, c.name AS cycle_name, c.status AS cycle_status, u.full_name FROM hr_reviews r JOIN hr_review_cycles c ON c.id = r.cycle_id JOIN users u ON u.id = r.user_id WHERE r.id = $1 AND r.org_id = $2`, [id, orgIdOf(req)]);
  if (!r) throw notFound('Review');
  const isHr = req.user!.isSuperAdmin || req.user!.permissions.has('hr:manage'); const canRead = isHr || req.user!.permissions.has('hr:read');
  return { r, isHr, canRead, isSelf: r.user_id === me(req), isReviewer: r.reviewer_id === me(req) };
}
/** HR, the reviewer or the employee asks people for feedback. The employee can ask peers; HR and the reviewer can ask anyone. */
talentRouter.post('/reviews/:id/feedback', requireAnyPerm('hr:self', 'hr:manage'), limit('hr feedback ask', 30), wrap(async (req, res) => {
  const b = parse(z.object({ giver_ids: z.array(uuid).min(1).max(10), relation: z.enum(RELATIONS).default('peer') }), req.body);
  const { r, isHr, isSelf, isReviewer } = await reviewOf(req, parse(uuid, req.params.id));
  if (!isHr && !isSelf && !isReviewer) throw forbidden();
  if (isSelf && !isHr && !isReviewer && b.relation !== 'peer') throw forbidden('You can ask your peers. HR or your reviewer adds the others.');
  if (r.cycle_status !== 'open') throw conflict('This review cycle is closed.', 'CLOSED');
  const have = Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_review_feedback WHERE review_id = $1`, [r.id])).n);
  const ids = [...new Set(b.giver_ids)].filter((u) => u !== r.user_id); if (!ids.length) throw badRequest('Nobody gives feedback about themselves. Pick other people.');
  if (have + ids.length > 12) throw badRequest('At most 12 people per review.');
  const p = new Params(); const staff = await query(`SELECT e.user_id, u.full_name FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = ${p.add(r.org_id)} AND e.status = 'active' AND e.user_id IN ${p.in(ids)}`, p.values);
  if (staff.length !== ids.length) throw badRequest('Everyone asked must be a current employee.');
  let added = 0;
  for (const g of staff) {
    const x: any = await exec(`INSERT IGNORE INTO hr_review_feedback (id, org_id, review_id, giver_id, relation, requested_by) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), r.org_id, r.id, g.user_id, b.relation, me(req)]);
    if (x.affectedRows) { added++; await tell(r.org_id, [g.user_id], `Feedback requested about ${r.full_name}`, `For "${r.cycle_name}". It takes two minutes.`, '/hrms/me/feedback'); }
  }
  await act(r.org_id, r.user_id, me(req), 'feedback_requested', `${added} person(s) asked (${b.relation})`);
  ok(res, { added }, undefined, 201);
}));
/** HR and the reviewer see each answer with the name; nobody else can. */
talentRouter.get('/reviews/:id/feedback', requireAnyPerm('hr:self', 'hr:read'), wrap(async (req, res) => {
  const { r, canRead, isReviewer, isSelf } = await reviewOf(req, parse(uuid, req.params.id));
  if (!canRead && !isReviewer) { if (isSelf) return ok(res, await summaryFor(r.id)); throw forbidden(); }
  const rows = await query(`SELECT f.id, f.relation, f.status, f.rating, f.strengths, f.improve, f.created_at, f.submitted_at, u.full_name AS giver_name FROM hr_review_feedback f JOIN users u ON u.id = f.giver_id WHERE f.review_id = $1 ORDER BY f.status, u.full_name`, [r.id]);
  ok(res, { ...(await summaryFor(r.id, true)), givers: rows });
}));
talentRouter.delete('/feedback/:id', requireAnyPerm('hr:self', 'hr:manage'), wrap(async (req, res) => {
  const f = await queryOne(`SELECT f.*, r.reviewer_id FROM hr_review_feedback f JOIN hr_reviews r ON r.id = f.review_id WHERE f.id = $1 AND f.org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!f) throw notFound('Request');
  const isHr = req.user!.isSuperAdmin || req.user!.permissions.has('hr:manage');
  if (!isHr && f.requested_by !== me(req) && f.reviewer_id !== me(req)) throw forbidden();
  if (f.status !== 'requested') throw conflict('Only a request that is not answered yet can be removed.', 'ANSWERED');
  await exec(`DELETE FROM hr_review_feedback WHERE id = $1`, [f.id]); ok(res, { deleted: true });
}));
/** The anonymous view: counts, average rating and the comments shuffled, only once at least two people answered. */
async function summaryFor(reviewId: string, full = false) {
  const rows = await query(`SELECT relation, status, rating, strengths, improve FROM hr_review_feedback WHERE review_id = $1`, [reviewId]);
  const done = rows.filter((x: any) => x.status === 'submitted'); const rated = done.filter((x: any) => x.rating != null);
  const base = { asked: rows.length, answered: done.length, declined: rows.filter((x: any) => x.status === 'declined').length, min: MIN_FEEDBACK };
  if (!full && done.length < MIN_FEEDBACK) return { ...base, hidden: true };
  const shuffle = <T>(a: T[]) => a.map((v) => [Math.random(), v] as const).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
  return { ...base, hidden: false, average: rated.length ? Math.round(rated.reduce((t: number, x: any) => t + Number(x.rating), 0) / rated.length * 10) / 10 : null,
    by_relation: Object.fromEntries(RELATIONS.map((k) => [k, done.filter((x: any) => x.relation === k).length])),
    strengths: shuffle(done.map((x: any) => x.strengths).filter(Boolean)), improve: shuffle(done.map((x: any) => x.improve).filter(Boolean)) };
}
talentMe.get('/feedback', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const toGive = await query(`SELECT f.id, f.relation, f.status, f.rating, f.strengths, f.improve, f.created_at, f.submitted_at, u.full_name AS about_name, c.name AS cycle_name, c.status AS cycle_status
     FROM hr_review_feedback f JOIN hr_reviews r ON r.id = f.review_id JOIN hr_review_cycles c ON c.id = r.cycle_id JOIN users u ON u.id = r.user_id WHERE f.org_id = $1 AND f.giver_id = $2 ORDER BY f.status = 'requested' DESC, f.created_at DESC LIMIT 100`, [orgId, me(req)]);
  const mine = await query(`SELECT r.id, c.name AS cycle_name, c.status AS cycle_status FROM hr_reviews r JOIN hr_review_cycles c ON c.id = r.cycle_id WHERE r.org_id = $1 AND r.user_id = $2 ORDER BY c.period_from DESC LIMIT 10`, [orgId, me(req)]);
  const about: any[] = []; for (const r of mine) about.push({ review_id: r.id, cycle_name: r.cycle_name, cycle_status: r.cycle_status, ...(await summaryFor(r.id)) });
  ok(res, { to_give: toGive, about_me: about });
}));
talentMe.post('/feedback/:id', limit('hr feedback', 30), wrap(async (req, res) => {
  const b = parse(z.object({ decline: z.boolean().default(false), rating: z.coerce.number().int().min(1).max(5).optional(), strengths: z.string().trim().max(2000).nullish(), improve: z.string().trim().max(2000).nullish() }), req.body);
  const orgId = orgIdOf(req);
  const f = await queryOne(`SELECT f.*, c.status AS cycle_status FROM hr_review_feedback f JOIN hr_reviews r ON r.id = f.review_id JOIN hr_review_cycles c ON c.id = r.cycle_id WHERE f.id = $1 AND f.org_id = $2 AND f.giver_id = $3`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!f) throw notFound('Feedback request'); if (f.status !== 'requested') throw conflict('You have already answered this.', 'DONE');
  if (f.cycle_status !== 'open') throw conflict('This review cycle is closed.', 'CLOSED');
  if (b.decline) { await exec(`UPDATE hr_review_feedback SET status = 'declined', submitted_at = NOW(3) WHERE id = $1`, [f.id]); return ok(res, { saved: true }); }
  if (!b.rating) throw badRequest('Choose a rating from 1 to 5.');
  if (!b.strengths && !b.improve) throw badRequest('Write at least one line: what they do well, or what could be better.');
  await exec(`UPDATE hr_review_feedback SET status = 'submitted', rating = $2, strengths = $3, improve = $4, submitted_at = NOW(3) WHERE id = $1`, [f.id, b.rating, b.strengths || null, b.improve || null]);
  ok(res, { saved: true });
}));

// ================================================================== 5b. pulse surveys
const PULSE_QUESTIONS: { key: string; text: string; type: 'enps' | 'scale' | 'choice' | 'text'; options?: string[] }[] = [
  { key: 'enps', text: 'How likely are you to recommend working here to a friend?', type: 'enps' },
  { key: 'workload', text: 'My workload this period was manageable.', type: 'scale' },
  { key: 'support', text: 'I got the help I needed from my manager.', type: 'scale' },
  { key: 'one_thing', text: 'One thing that would make work better:', type: 'text' },
];
const questionIn = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), text: z.string().trim().min(3).max(300), type: z.enum(['enps', 'scale', 'choice', 'text']), options: z.array(z.string().trim().min(1).max(80)).max(10).optional() });
async function staffOf(orgId: string) { return (await query(`SELECT user_id FROM hr_employees WHERE org_id = $1 AND status = 'active'`, [orgId])).map((r: any) => r.user_id as string); }
async function openRound(orgId: string, x: { title: string; questions: unknown; repeat_days: number; series_id: string | null; round_no: number; created_by: string | null }) {
  const id = newId(); const d = await today(orgId);
  await exec(`INSERT INTO hr_surveys (id, org_id, title, questions, anonymous, status, closes_on, created_by, repeat_days, series_id, round_no) VALUES ($1,$2,$3,$4,TRUE,'open',$5,$6,$7,$8,$9)`,
    [id, orgId, x.title, typeof x.questions === 'string' ? x.questions : JSON.stringify(x.questions), addDays(d, x.repeat_days - 1), x.created_by, x.repeat_days, x.series_id ?? id, x.round_no]);
  await tell(orgId, await staffOf(orgId), `Pulse: ${x.title}`, 'Two minutes, anonymous: HR sees only totals, and only once at least 3 people answered.', '/hrms/me/surveys');
  return id;
}
talentRouter.post('/pulse', manage, wrap(async (req, res) => {
  const b = parse(z.object({ title: z.string().trim().min(3).max(160).default('Team pulse'), repeat_days: z.union([z.literal(7), z.literal(14), z.literal(30)]), questions: z.array(questionIn).min(1).max(8).optional() }), req.body);
  const orgId = orgIdOf(req); const qs = b.questions ?? PULSE_QUESTIONS;
  if (new Set(qs.map((q) => q.key)).size !== qs.length) throw badRequest('Each question needs its own key.');
  for (const q of qs) if (q.type === 'choice' && (q.options?.length ?? 0) < 2) throw badRequest(`Give at least two choices for "${q.text}".`);
  const id = await openRound(orgId, { title: b.title, questions: qs, repeat_days: b.repeat_days, series_id: null, round_no: 1, created_by: me(req) });
  await audit({ orgId, actor: req.user, action: 'hr.pulse_started', entityType: 'hr_survey', entityId: id, next: { title: b.title, every: b.repeat_days }, req });
  ok(res, { id, series_id: id }, undefined, 201);
}));
talentRouter.get('/pulse', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT s.series_id, s.id, s.title, s.round_no, s.status, s.repeat_days, DATE_FORMAT(s.closes_on, '%Y-%m-%d') AS closes_on, (SELECT COUNT(*) FROM hr_survey_done d WHERE d.survey_id = s.id) AS answers
     FROM hr_surveys s WHERE s.org_id = $1 AND s.series_id IS NOT NULL ORDER BY s.series_id, s.round_no DESC`, [orgId]);
  const series = new Map<string, any>();
  for (const r of rows) {
    if (!series.has(r.series_id)) series.set(r.series_id, { series_id: r.series_id, title: r.title, rounds: 0, current: { id: r.id, round_no: r.round_no, status: r.status, closes_on: r.closes_on, answers: Number(r.answers) }, repeat_days: r.repeat_days == null ? null : Number(r.repeat_days), running: r.status === 'open' && r.repeat_days != null });
    series.get(r.series_id).rounds++;
  }
  ok(res, [...series.values()]);
}));
/** Each round: answers, eNPS and the average of each 1-5 question (a round with fewer than 3 answers shows no figures). */
talentRouter.get('/pulse/:seriesId/trend', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const sid = parse(uuid, req.params.seriesId);
  const rounds = await query(`SELECT * FROM hr_surveys WHERE org_id = $1 AND series_id = $2 ORDER BY round_no`, [orgId, sid]); if (!rounds.length) throw notFound('Pulse');
  const out = [];
  for (const s of rounds) {
    const qs = json<any[]>(s.questions, []);
    const ans = (await query(`SELECT answers FROM hr_survey_answers WHERE survey_id = $1`, [s.id])).map((a: any) => json<Record<string, unknown>>(a.answers, {}));
    const row: any = { id: s.id, round_no: Number(s.round_no), status: s.status, opened: ymdOf(s.created_at), closes_on: ymdOf(s.closes_on), answers: ans.length, hidden: ans.length < MIN_ANSWERS, scores: {} as Record<string, number | null> };
    if (!row.hidden) for (const q of qs) {
      const nums = ans.map((a) => Number(a[q.key])).filter((n) => !Number.isNaN(n) && a_valid(q.type, n));
      if (q.type === 'enps') row.scores[q.key] = nums.length ? Math.round((nums.filter((n) => n >= 9).length - nums.filter((n) => n <= 6).length) / nums.length * 100) : null;
      else if (q.type === 'scale') row.scores[q.key] = nums.length ? Math.round(nums.reduce((t, n) => t + n, 0) / nums.length * 10) / 10 : null;
    }
    out.push(row);
  }
  const qs = json<any[]>(rounds.at(-1)!.questions, []).filter((q) => q.type === 'enps' || q.type === 'scale').map((q) => ({ key: q.key, text: q.text, type: q.type }));
  ok(res, { series_id: sid, title: rounds.at(-1)!.title, questions: qs, rounds: out, min: MIN_ANSWERS });
}));
function a_valid(type: string, n: number) { return type === 'enps' ? n >= 0 && n <= 10 : type === 'scale' ? n >= 1 && n <= 5 : false; }
talentRouter.post('/pulse/:seriesId/stop', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r: any = await exec(`UPDATE hr_surveys SET repeat_days = NULL WHERE org_id = $1 AND series_id = $2 AND repeat_days IS NOT NULL`, [orgId, parse(uuid, req.params.seriesId)]);
  if (!r.affectedRows) throw conflict('This pulse is already stopped.', 'STOPPED');
  ok(res, { saved: true, note: 'No new rounds will open. The current round stays open until its closing date.' });
}));
/** Close rounds whose date has passed, and open the next round of each repeating pulse. */
export async function rollPulsesOnce(orgFilter?: string) {
  const orgs = orgFilter ? [{ org_id: orgFilter }] : await query(`SELECT DISTINCT org_id FROM hr_surveys WHERE series_id IS NOT NULL AND status = 'open'`);
  let opened = 0;
  for (const { org_id: orgId } of orgs) {
    const d = await today(orgId);
    const due = await query(`SELECT * FROM hr_surveys WHERE org_id = $1 AND series_id IS NOT NULL AND status = 'open' AND closes_on < $2`, [orgId, d]);
    for (const s of due) {
      const r: any = await exec(`UPDATE hr_surveys SET status = 'closed' WHERE id = $1 AND status = 'open'`, [s.id]); if (!r.affectedRows) continue;
      if (s.repeat_days == null) continue;
      if (await queryOne(`SELECT 1 AS x FROM hr_surveys WHERE series_id = $1 AND round_no > $2`, [s.series_id, s.round_no])) continue;
      await openRound(orgId, { title: s.title, questions: s.questions, repeat_days: Number(s.repeat_days), series_id: s.series_id, round_no: Number(s.round_no) + 1, created_by: s.created_by }); opened++;
    }
  }
  return { opened };
}

// ================================================================== 7. public careers page
const gone = new AppError(404, 'NOT_FOUND', 'This page is not available.');
async function orgBySlug(slug: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(slug)) return null;
  return queryOne(`SELECT id, name, slug, brand_color, brand_logo_file_id FROM organizations WHERE slug = $1 AND status = 'active' AND deleted_at IS NULL`, [slug.toLowerCase()]);
}
const openJobsSql = `SELECT id, title, department, location, openings, description, employment_type, salary_range, DATE_FORMAT(closes_on, '%Y-%m-%d') AS closes_on, created_at FROM hr_jobs
  WHERE org_id = $1 AND status = 'open' AND is_public = TRUE AND (closes_on IS NULL OR closes_on >= $2)`;
publicCareers.get('/careers/:slug', limit('careers page', 60), wrap(async (req, res) => {
  const o = await orgBySlug(String(req.params.slug)); if (!o) throw gone;
  const s = await settingsOf(o.id); const d = await today(o.id);
  ok(res, { company: s.company_name || o.name, website: s.company_website, brand_color: o.brand_color, jobs: await query(`${openJobsSql} ORDER BY created_at DESC`, [o.id, d]) });
}));
publicCareers.get('/careers/:slug/jobs/:id', limit('careers page', 60), wrap(async (req, res) => {
  const o = await orgBySlug(String(req.params.slug)); if (!o) throw gone; const id = String(req.params.id); if (!uuid.safeParse(id).success) throw gone;
  const j = await queryOne(`${openJobsSql} AND id = $3`, [o.id, await today(o.id), id]); if (!j) throw new AppError(404, 'NOT_FOUND', 'This job is closed or no longer listed.');
  const s = await settingsOf(o.id); ok(res, { company: s.company_name || o.name, job: j });
}));
/**
 * Apply for a job. The same e-mail applying again for the same job updates the application instead of adding a second one.
 * The reply carries a short-lived upload code for the CV (sent next, as a file).
 */
publicCareers.post('/careers/:slug/jobs/:id/apply', limit('careers apply', 5), wrap(async (req, res) => {
  const b = parse(z.object({ full_name: z.string().trim().min(2, 'Enter your name.').max(120), email: z.string().trim().toLowerCase().email('Enter a valid e-mail.').max(160),
    phone: z.string().trim().regex(/^[+0-9 ()-]{7,20}$/, 'Enter a valid phone number.'), note: z.string().trim().max(2000).nullish(), consent: z.literal(true, { message: 'Please agree so we can keep your details for this job.' }),
    website: z.string().max(200).optional() }), req.body);
  const o = await orgBySlug(String(req.params.slug)); if (!o) throw gone; const jobId = String(req.params.id); if (!uuid.safeParse(jobId).success) throw gone;
  const j = await queryOne(`${openJobsSql} AND id = $3`, [o.id, await today(o.id), jobId]); if (!j) throw new AppError(404, 'NOT_FOUND', 'This job is closed or no longer listed.');
  if (b.website) return ok(res, { received: true, upload_token: null }, undefined, 201);   // a bot filled the hidden field
  const token = randomBytes(24).toString('base64url'); const hash = sha256(Buffer.from(token));
  const owner = await queryOne(`SELECT created_by FROM hr_jobs WHERE id = $1`, [jobId]);
  let id: string; let again = false;
  await tx(async (db) => {
    const cur = await queryOne(`SELECT id, stage FROM hr_candidates WHERE org_id = $1 AND job_id = $2 AND email = $3 FOR UPDATE`, [o.id, jobId, b.email], db);
    if (cur) {
      again = true; id = cur.id;
      await exec(`UPDATE hr_candidates SET full_name = $2, phone = $3, cover_note = COALESCE($4, cover_note), consent_at = NOW(3), upload_token_hash = $5, upload_token_until = DATE_ADD(NOW(3), INTERVAL 30 MINUTE) WHERE id = $1`,
        [cur.id, b.full_name, b.phone, b.note || null, hash], db);
    } else {
      id = newId();
      await exec(`INSERT INTO hr_candidates (id, org_id, job_id, full_name, email, phone, source, stage, cover_note, consent_at, upload_token_hash, upload_token_until, created_by) VALUES ($1,$2,$3,$4,$5,$6,'Careers page','applied',$7,NOW(3),$8,DATE_ADD(NOW(3), INTERVAL 30 MINUTE),$9)`,
        [id, o.id, jobId, b.full_name, b.email, b.phone, b.note || null, hash, owner?.created_by ?? null], db);
    }
  });
  if (!again) await tell(o.id, await hrPeople(o.id), `New application: ${b.full_name}`, `${j.title}, from the careers page`, `/hrms/hiring?candidate=${id!}`);
  ok(res, { received: true, upload_token: token }, undefined, 201);
}));
publicCareers.post('/careers/cv/:token', limit('careers apply', 5), express.raw({ type: () => true, limit: `${Math.min(env.UPLOAD_MAX_MB, 10)}mb` }), wrap(async (req, res) => {
  const token = String(req.params.token); if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw gone;
  const c = await queryOne(`SELECT c.id, c.org_id, j.created_by FROM hr_candidates c JOIN hr_jobs j ON j.id = c.job_id WHERE c.upload_token_hash = $1 AND c.upload_token_until > NOW(3)`, [sha256(Buffer.from(token))]);
  if (!c) throw new AppError(404, 'NOT_FOUND', 'This upload link has expired. Apply again to attach your CV.');
  const name = sanitizeName(String(req.query.name ?? 'cv.pdf')); const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || !buf.length) throw badRequest('Attach your CV.');
  const info = inspectFile(name, buf); if (!['application/pdf', 'image/png', 'image/jpeg'].includes(info.mime)) throw badRequest('Send your CV as a PDF (or a photo).');
  const id = newId(); const at = await placeBytes(c.org_id, 'files', id, buf, info.mime);
  await tx(async (db) => {
    await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key, owner_type, owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'hr_document',$11)`,
      [id, c.org_id, c.created_by, name, info.mime, buf.length, sha256(buf), at.data, at.storage, at.storage_key, c.id], db);
    await exec(`UPDATE hr_candidates SET resume_file_id = $2, upload_token_hash = NULL, upload_token_until = NULL WHERE id = $1`, [c.id, id], db);
  });
  ok(res, { saved: true }, undefined, 201);
}));
