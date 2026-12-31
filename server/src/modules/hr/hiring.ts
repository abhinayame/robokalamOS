import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Params, exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { toPaise } from '../fees/money.js';
import { act, confirmers, settingsOf, tell, today } from './common.js';

/**
 * Phase 57, item 10: hiring. Job openings, candidates moving through stages (applied → screening → interview → offer → hired), interviews
 * with feedback, the offer letter (a letter template, signed online by the candidate), and "Hire": one step that creates the staff login
 * (through the same code as Settings → Staff & Roles, so seats, role rules and the audit log apply) and the HR profile with the offered pay,
 * then starts the onboarding checklist. Creating a login needs the user:manage permission (owner or admin), as everywhere else.
 * Mounted at /api/hr/hiring.
 */
export const hiringRouter = Router();
hiringRouter.use(requireOrg);
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const STAGES = ['applied', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn'] as const;
const rs = (p: unknown) => (p == null ? null : Number(p) / 100);
const ymdOf = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);

// ------------------------------------------------------------------ jobs
const jobBody = z.object({ title: z.string().trim().min(2).max(120), department: z.string().trim().max(80).nullish(), location: z.string().trim().max(120).nullish(), openings: z.coerce.number().int().min(1).max(500).default(1),
  description: z.string().trim().max(4000).nullish(), status: z.enum(['open', 'on_hold', 'closed']).default('open'),
  // phase 60: the public careers page
  is_public: z.boolean().default(false), employment_type: z.enum(['full_time', 'part_time', 'contract', 'internship']).nullish(), salary_range: z.string().trim().max(60).nullish(), closes_on: date.nullish() });
hiringRouter.get('/jobs', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const jobs = await query(`SELECT j.*, (SELECT COUNT(*) FROM hr_candidates c WHERE c.job_id = j.id AND c.stage NOT IN ('rejected','withdrawn')) AS active, (SELECT COUNT(*) FROM hr_candidates c WHERE c.job_id = j.id AND c.stage = 'hired') AS hired
     FROM hr_jobs j WHERE j.org_id = $1 ORDER BY j.status = 'open' DESC, j.created_at DESC`, [orgId]);
  const funnel = await query(`SELECT stage, COUNT(*) AS n FROM hr_candidates WHERE org_id = $1 GROUP BY stage`, [orgId]);
  ok(res, { jobs, funnel: Object.fromEntries(STAGES.map((st) => [st, Number(funnel.find((f: any) => f.stage === st)?.n ?? 0)])) });
}));
hiringRouter.post('/jobs', manage, wrap(async (req, res) => {
  const b = parse(jobBody, req.body); const id = newId(); const orgId = orgIdOf(req);
  if (b.status === 'open') await (await import('./grow.js')).checkHeadcount(orgId, b.department || null, b.openings, null);   // phase 61: within the approved plan
  await exec(`INSERT INTO hr_jobs (id, org_id, title, department, location, openings, description, status, created_by, is_public, employment_type, salary_range, closes_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [id, orgId, b.title, b.department || null, b.location || null, b.openings, b.description || null, b.status, req.user!.id, b.is_public, b.employment_type || null, b.salary_range || null, b.closes_on || null]);
  await audit({ orgId, actor: req.user, action: 'hr.job_opened', entityType: 'hr_job', entityId: id, next: { title: b.title }, req });
  ok(res, { id }, undefined, 201);
}));
hiringRouter.put('/jobs/:id', manage, wrap(async (req, res) => {
  const b = parse(jobBody.extend({ is_public: z.boolean().optional() }), req.body);
  const cur = await queryOne(`SELECT * FROM hr_jobs WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!cur) throw notFound('Job');
  const keep = <T>(v: T | undefined, c: T) => (v === undefined ? c : v);
  if (b.status === 'open') await (await import('./grow.js')).checkHeadcount(orgIdOf(req), b.department || null, b.openings, cur.id);
  await exec(`UPDATE hr_jobs SET title = $2, department = $3, location = $4, openings = $5, description = $6, status = $7, is_public = $8, employment_type = $9, salary_range = $10, closes_on = $11 WHERE id = $1`,
    [cur.id, b.title, b.department || null, b.location || null, b.openings, b.description || null, b.status, keep(b.is_public, !!cur.is_public),
      keep(b.employment_type, cur.employment_type) || null, keep(b.salary_range, cur.salary_range) || null, b.closes_on === undefined ? cur.closes_on : (b.closes_on || null)]);
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ candidates
const shapeCand = (c: any) => ({ id: c.id, job_id: c.job_id, job_title: c.job_title, full_name: c.full_name, email: c.email, phone: c.phone, source: c.source, stage: c.stage, resume_file_id: c.resume_file_id, notes: c.notes,
  offer: { basic: rs(c.offer_basic_paise), hra: rs(c.offer_hra_paise), allowances: rs(c.offer_allow_paise), join_date: ymdOf(c.offer_join_date) }, hired_user_id: c.hired_user_id, rejected_reason: c.rejected_reason,
  created_at: c.created_at, updated_at: c.updated_at, interviews: Number(c.interviews ?? 0), avg_rating: c.avg_rating == null ? null : Math.round(Number(c.avg_rating) * 10) / 10,
  offer_letter: c.letter_id ? { id: c.letter_id, status: c.letter_status } : null,
  cover_note: c.cover_note ?? null, offer_status: c.offer_status ?? null, offer_note: c.offer_note ?? null, offer_decided_at: c.offer_decided_at ?? null });
const candSql = `SELECT c.*, j.title AS job_title, (SELECT COUNT(*) FROM hr_interviews i WHERE i.candidate_id = c.id) AS interviews, (SELECT AVG(rating) FROM hr_interviews i WHERE i.candidate_id = c.id) AS avg_rating,
  (SELECT l.id FROM hr_letters l WHERE l.candidate_id = c.id AND l.kind = 'offer' AND l.status <> 'withdrawn' ORDER BY l.created_at DESC LIMIT 1) AS letter_id,
  (SELECT l.status FROM hr_letters l WHERE l.candidate_id = c.id AND l.kind = 'offer' AND l.status <> 'withdrawn' ORDER BY l.created_at DESC LIMIT 1) AS letter_status
  FROM hr_candidates c JOIN hr_jobs j ON j.id = c.job_id`;
hiringRouter.get('/candidates', read, wrap(async (req, res) => {
  const q = parse(z.object({ job_id: uuid.optional(), stage: z.enum(STAGES).optional(), q: z.string().trim().max(100).optional() }), req.query);
  const p = new Params(); let w = `c.org_id = ${p.add(orgIdOf(req))}`;
  if (q.job_id) w += ` AND c.job_id = ${p.add(q.job_id)}`; if (q.stage) w += ` AND c.stage = ${p.add(q.stage)}`;
  if (q.q) { const k = p.add(`%${q.q}%`); w += ` AND (c.full_name LIKE ${k} OR c.email LIKE ${k} OR c.phone LIKE ${k})`; }
  ok(res, (await query(`${candSql} WHERE ${w} ORDER BY c.updated_at DESC LIMIT 500`, p.values)).map(shapeCand));
}));
const candBody = z.object({ job_id: uuid, full_name: z.string().trim().min(2).max(120), email: z.string().trim().toLowerCase().email().nullish().or(z.literal('')), phone: z.string().trim().max(20).nullish(),
  source: z.string().trim().max(40).nullish(), notes: z.string().trim().max(2000).nullish() });
hiringRouter.post('/candidates', manage, wrap(async (req, res) => {
  const b = parse(candBody, req.body); const orgId = orgIdOf(req);
  if (!(await queryOne(`SELECT 1 AS x FROM hr_jobs WHERE id = $1 AND org_id = $2`, [b.job_id, orgId]))) throw notFound('Job');
  if (b.email && await queryOne(`SELECT 1 AS x FROM hr_candidates WHERE org_id = $1 AND job_id = $2 AND email = $3 AND stage NOT IN ('rejected','withdrawn')`, [orgId, b.job_id, b.email])) throw conflict('This candidate is already on this job.', 'DUPLICATE');
  const id = newId(); await exec(`INSERT INTO hr_candidates (id, org_id, job_id, full_name, email, phone, source, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, orgId, b.job_id, b.full_name, b.email || null, b.phone || null, b.source || null, b.notes || null, req.user!.id]);
  ok(res, { id }, undefined, 201);
}));
hiringRouter.get('/candidates/:id', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const c = await queryOne(`${candSql} WHERE c.id = $1 AND c.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!c) throw notFound('Candidate');
  ok(res, { candidate: shapeCand(c),
    interviews: await query(`SELECT i.*, u.full_name AS interviewer_name FROM hr_interviews i LEFT JOIN users u ON u.id = i.interviewer_id WHERE i.candidate_id = $1 ORDER BY i.scheduled_at`, [c.id]),
    letters: await query(`SELECT id, kind, title, status, signed_name, signed_at, file_id, created_at FROM hr_letters WHERE candidate_id = $1 ORDER BY created_at DESC`, [c.id]) });
}));
hiringRouter.patch('/candidates/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ stage: z.enum(['applied', 'screening', 'interview', 'offer', 'rejected', 'withdrawn']).optional(), notes: z.string().trim().max(2000).nullish(), rejected_reason: z.string().trim().max(300).nullish(),
    email: z.string().trim().toLowerCase().email().nullish().or(z.literal('')), phone: z.string().trim().max(20).nullish(),
    offer: z.object({ basic: z.coerce.number().min(0).max(10_000_000), hra: z.coerce.number().min(0).max(10_000_000).default(0), allowances: z.coerce.number().min(0).max(10_000_000).default(0), join_date: date }).optional() }), req.body);
  const orgId = orgIdOf(req); const c = await queryOne(`SELECT * FROM hr_candidates WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!c) throw notFound('Candidate');
  if (c.stage === 'hired') throw conflict('This candidate is already hired.', 'HIRED');
  if (b.stage === 'rejected' && !b.rejected_reason && !c.rejected_reason) throw badRequest('Give a short reason for not going ahead.');
  await exec(`UPDATE hr_candidates SET stage = $2, notes = $3, rejected_reason = $4, email = $5, phone = $6, offer_basic_paise = $7, offer_hra_paise = $8, offer_allow_paise = $9, offer_join_date = $10 WHERE id = $1`,
    [c.id, b.stage ?? c.stage, b.notes === undefined ? c.notes : (b.notes || null), b.rejected_reason === undefined ? c.rejected_reason : (b.rejected_reason || null), b.email === undefined ? c.email : (b.email || null), b.phone === undefined ? c.phone : (b.phone || null),
      b.offer ? toPaise(b.offer.basic) : c.offer_basic_paise, b.offer ? toPaise(b.offer.hra) : c.offer_hra_paise, b.offer ? toPaise(b.offer.allowances) : c.offer_allow_paise, b.offer ? b.offer.join_date : c.offer_join_date]);
  const termsChanged = b.offer && (toPaise(b.offer.basic) !== Number(c.offer_basic_paise ?? -1) || toPaise(b.offer.hra) !== Number(c.offer_hra_paise ?? -1) || toPaise(b.offer.allowances) !== Number(c.offer_allow_paise ?? -1) || b.offer.join_date !== ymdOf(c.offer_join_date));
  if (termsChanged && c.offer_status) await exec(`UPDATE hr_candidates SET offer_status = NULL, offer_note = 'The offer changed after it was decided' WHERE id = $1`, [c.id]);
  if (b.stage && b.stage !== c.stage) await audit({ orgId, actor: req.user, action: 'hr.candidate_stage', entityType: 'hr_candidate', entityId: c.id, previous: { stage: c.stage }, next: { stage: b.stage }, req });
  ok(res, { saved: true });
}));
hiringRouter.post('/candidates/:id/resume', manage, limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  parse(z.object({ name: z.string().min(1).max(200) }), req.query); const orgId = orgIdOf(req);
  const c = await queryOne(`SELECT id FROM hr_candidates WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!c) throw notFound('Candidate');
  const { storeHrFile } = await import('./self.js'); const f = await storeHrFile(req, c.id);
  await exec(`UPDATE hr_candidates SET resume_file_id = $2 WHERE id = $1`, [c.id, f.id]); ok(res, { file_id: f.id });
}));

// ------------------------------------------------------------------ phase 60: offer approval
/**
 * When HR settings say offers need approval, the offer letter and "Hire" wait for an owner or admin (hr:payroll_confirm) to approve the
 * salary and joining date. An owner or admin doing it themselves counts as the approval.
 */
export async function offerCleared(req: Request, orgId: string, c: any) {
  if (!(await settingsOf(orgId)).offer_approval || c.offer_status === 'approved') return;
  if (req.user!.isSuperAdmin || req.user!.permissions.has('hr:payroll_confirm')) {
    await exec(`UPDATE hr_candidates SET offer_status = 'approved', offer_decided_by = $2, offer_decided_at = NOW(3) WHERE id = $1`, [c.id, req.user!.id]); return;
  }
  throw conflict(c.offer_status === 'pending' ? 'The offer is waiting for an owner or admin to approve it.' : 'Offers need approval first: press "Ask for approval" on the candidate.', 'OFFER_NOT_APPROVED');
}
hiringRouter.post('/candidates/:id/offer/request', manage, wrap(async (req, res) => {
  const b = parse(z.object({ note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const c = await queryOne(`${candSql} WHERE c.id = $1 AND c.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!c) throw notFound('Candidate');
  if (c.stage === 'hired' || c.stage === 'rejected' || c.stage === 'withdrawn') throw conflict('This candidate is not open.', 'CLOSED');
  if (c.offer_basic_paise == null || !c.offer_join_date) throw badRequest('Set the offer (salary and joining date) first.');
  if (c.offer_status === 'approved') throw conflict('The offer is already approved.', 'APPROVED');
  await exec(`UPDATE hr_candidates SET offer_status = 'pending', offer_requested_by = $2, offer_note = $3, offer_decided_by = NULL, offer_decided_at = NULL WHERE id = $1`, [c.id, req.user!.id, b.note || null]);
  const gross = Number(c.offer_basic_paise) + Number(c.offer_hra_paise ?? 0) + Number(c.offer_allow_paise ?? 0);
  await tell(orgId, (await confirmers(orgId)).filter((u) => u !== req.user!.id), `Offer to approve: ${c.full_name}`, `${c.job_title}, ₹${(gross / 100).toLocaleString('en-IN')} a month, joining ${ymdOf(c.offer_join_date)}`, `/hrms/hiring?candidate=${c.id}`);
  await audit({ orgId, actor: req.user, action: 'hr.offer_approval_requested', entityType: 'hr_candidate', entityId: c.id, next: { gross: gross / 100 }, req });
  ok(res, { saved: true });
}));
hiringRouter.post('/candidates/:id/offer/decide', requirePerm('hr:payroll_confirm'), wrap(async (req, res) => {
  const b = parse(z.object({ approve: z.boolean(), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const c = await queryOne(`SELECT * FROM hr_candidates WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!c) throw notFound('Candidate');
  if (c.offer_status !== 'pending') throw conflict('No offer is waiting for approval.', 'NOT_PENDING');
  if (!b.approve && !b.note) throw badRequest('Say what to change.');
  await exec(`UPDATE hr_candidates SET offer_status = $2, offer_decided_by = $3, offer_decided_at = NOW(3), offer_note = $4 WHERE id = $1`, [c.id, b.approve ? 'approved' : 'rejected', req.user!.id, b.note || null]);
  if (c.offer_requested_by) await tell(orgId, [c.offer_requested_by], `Offer for ${c.full_name} ${b.approve ? 'approved' : 'sent back'}`, b.note || (b.approve ? 'You can issue the offer letter now.' : null), `/hrms/hiring?candidate=${c.id}`);
  await audit({ orgId, actor: req.user, action: `hr.offer_${b.approve ? 'approved' : 'rejected'}`, entityType: 'hr_candidate', entityId: c.id, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ interviews
hiringRouter.post('/candidates/:id/interviews', manage, wrap(async (req, res) => {
  const b = parse(z.object({ scheduled_at: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)), mode: z.enum(['in_person', 'phone', 'video']).default('in_person'), interviewer_id: uuid.nullish() }), req.body);
  const orgId = orgIdOf(req); const c = await queryOne(`SELECT id, full_name, stage FROM hr_candidates WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!c) throw notFound('Candidate');
  let at: Date;
  if (/[zZ]|[+-]\d{2}:\d{2}$/.test(b.scheduled_at)) at = new Date(b.scheduled_at);
  else { const { zonedToUtc } = await import('../attendance/time.js'); const { tzOf } = await import('./common.js'); at = zonedToUtc(b.scheduled_at.slice(0, 10), b.scheduled_at.slice(11, 16), await tzOf(orgId)); }
  if (b.interviewer_id && !(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2`, [b.interviewer_id, orgId]))) throw notFound('Interviewer');
  const id = newId(); await exec(`INSERT INTO hr_interviews (id, org_id, candidate_id, scheduled_at, mode, interviewer_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, c.id, at, b.mode, b.interviewer_id ?? null, req.user!.id]);
  if (['applied', 'screening'].includes(c.stage)) await exec(`UPDATE hr_candidates SET stage = 'interview' WHERE id = $1`, [c.id]);
  if (b.interviewer_id) { const { tell } = await import('./common.js'); await tell(orgId, [b.interviewer_id], `Interview: ${c.full_name}`, at.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }), '/hrms/hiring'); }
  ok(res, { id }, undefined, 201);
}));
/** Feedback: HR, or the interviewer named on the interview. */
hiringRouter.post('/interviews/:id/feedback', requirePerm('hr:self'), wrap(async (req, res) => {
  const b = parse(z.object({ rating: z.coerce.number().int().min(1).max(5), feedback: z.string().trim().min(3).max(2000), result: z.enum(['pass', 'fail', 'hold']) }), req.body);
  const orgId = orgIdOf(req); const i = await queryOne(`SELECT * FROM hr_interviews WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!i) throw notFound('Interview');
  if (i.interviewer_id !== req.user!.id && !req.user!.permissions.has('hr:manage') && !req.user!.isSuperAdmin) throw forbidden('Only the interviewer or HR gives feedback.');
  await exec(`UPDATE hr_interviews SET rating = $2, feedback = $3, result = $4 WHERE id = $1`, [i.id, b.rating, b.feedback, b.result]); ok(res, { saved: true });
}));
hiringRouter.get('/my-interviews', requirePerm('hr:self'), wrap(async (req, res) => {
  ok(res, await query(`SELECT i.id, i.scheduled_at, i.mode, i.rating, i.feedback, i.result, c.full_name AS candidate, j.title AS job_title FROM hr_interviews i JOIN hr_candidates c ON c.id = i.candidate_id JOIN hr_jobs j ON j.id = c.job_id
     WHERE i.org_id = $1 AND i.interviewer_id = $2 ORDER BY i.scheduled_at DESC LIMIT 100`, [orgIdOf(req), req.user!.id]));
}));

// ------------------------------------------------------------------ hire
/** Create the staff login and HR profile from the candidate and their offer. Needs user:manage too. */
hiringRouter.post('/candidates/:id/hire', manage, requirePerm('user:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ role: z.string().min(2).max(30).default('teacher'), employee_code: z.string().trim().max(30).nullish(), department: z.string().trim().max(80).nullish(), reporting_manager_id: uuid.nullish(), allow_unsigned: z.boolean().default(false) }), req.body);
  const orgId = orgIdOf(req); const c = await queryOne(`${candSql} WHERE c.id = $1 AND c.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!c) throw notFound('Candidate');
  if (c.stage === 'hired') throw conflict('Already hired.', 'HIRED');
  if (!c.email) throw badRequest('Add the candidate\'s e-mail first: it becomes their sign-in.');
  if (c.offer_basic_paise == null || !c.offer_join_date) throw badRequest('Set the offer (salary and joining date) first.');
  await offerCleared(req, orgId, c);
  if (c.letter_status !== 'signed' && !b.allow_unsigned) throw conflict('The offer letter is not signed yet. Tick "hire without a signed offer" if it was accepted another way.', 'NOT_SIGNED');
  const { createStaff } = await import('../users/routes.js');
  const user: any = await createStaff(req, undefined, { full_name: c.full_name, email: c.email, mobile: c.phone || undefined, roles: [{ role: b.role, branch_id: null }] });
  const { nextCode } = await import('./admin.js'); const { ensureBalances } = await import('./logic.js'); const { startChecklist } = await import('./people.js');
  const code = b.employee_code || await nextCode(orgId);
  if (await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND employee_code = $2`, [orgId, code])) throw conflict('That employee ID is already used.', 'CODE_TAKEN');
  await exec(`INSERT INTO hr_employees (id, org_id, user_id, employee_code, department, designation, join_date, reporting_manager_id, phone, basic_paise, hra_paise, allowances_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [newId(), orgId, user.id, code, b.department || (await queryOne(`SELECT department FROM hr_jobs WHERE id = $1`, [c.job_id]))?.department || null, c.job_title, ymdOf(c.offer_join_date), b.reporting_manager_id ?? null, c.phone || null,
      Number(c.offer_basic_paise), Number(c.offer_hra_paise ?? 0), Number(c.offer_allow_paise ?? 0)]);
  await (await import('./lifecycle.js')).setProbation(orgId, user.id);     // phase 60
  await ensureBalances(orgId, user.id, Number((await today(orgId)).slice(0, 4)), await settingsOf(orgId));
  await exec(`UPDATE hr_candidates SET stage = 'hired', hired_user_id = $2 WHERE id = $1`, [c.id, user.id]);
  // the signed offer letter moves to the new employee's documents
  if (c.letter_id) {
    const l = await queryOne(`SELECT file_id, title FROM hr_letters WHERE id = $1`, [c.letter_id]);
    if (l?.file_id) { await exec(`UPDATE files SET owner_id = $2 WHERE id = $1`, [l.file_id, user.id]); await exec(`INSERT INTO hr_documents (id, org_id, user_id, category, file_id, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, user.id, `${l.title}`.slice(0, 40), l.file_id, req.user!.id]); }
  }
  await act(orgId, user.id, req.user!.id, 'employee_added', `Hired as ${c.job_title} (${code}) from the candidate list`);
  const steps = await startChecklist(orgId, user.id, 'onboarding', ymdOf(c.offer_join_date)!, req.user!.id).catch(() => 0);
  await audit({ orgId, actor: req.user, action: 'hr.candidate_hired', entityType: 'hr_candidate', entityId: c.id, next: { user_id: user.id, code }, req });
  ok(res, { user_id: user.id, employee_code: code, temporary_password: user.temporary_password ?? null, onboarding_steps: steps }, undefined, 201);
}));
