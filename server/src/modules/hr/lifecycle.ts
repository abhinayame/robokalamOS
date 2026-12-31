import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { Params, exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { toPaise } from '../fees/money.js';
import { act, addDays, confirmers, employeeOf, hrPeople, selfOf, settingsOf, tell, today, weekday } from './common.js';
import { ensureTemplates, fill, fmtDate, issueLetter, letterValues } from './letters.js';
import { storeHrFile } from './self.js';

/**
 * Phase 60: the HR pieces that were missing next to the big HR suites.
 *  1. Form 16: HR uploads the files downloaded from TRACES (Part A, Part B, or one file with both); each lands in the employee's documents.
 *  2. Loans: the salary-advance record, extended with loans, requests from the employee, early repayment and a pause.
 *  3. Salary revisions: one record per change, approved by an owner/admin, applied on its date, arrears added to the next salary.
 *  4. Company assets: issued, acknowledged by the employee, returned; the final settlement waits until everything is back.
 *  6. Probation and notice: confirmation, resignation, the notice period, and the final-settlement deadline.
 * Mounted at /api/hr/life (HR) and /api/hr/life-me (the employee).
 */
export const lifeRouter = Router();
export const lifeMe = Router();
lifeRouter.use(requireOrg); lifeMe.use(requireOrg, requirePerm('hr:self'));
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage'); const confirm = requirePerm('hr:payroll_confirm');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const fyQ = z.string().regex(/^\d{4}-\d{2}$/, 'Use a financial year like 2025-26.').refine((v) => (Number(v.slice(0, 4)) + 1) % 100 === Number(v.slice(5)), 'Use a financial year like 2025-26.');
const money = z.coerce.number().min(0).max(10_000_000);
const me = (req: Request) => req.user!.id;
const rs = (p: unknown) => (p == null ? null : Number(p) / 100);
const ymdOf = (v: unknown) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const inr = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const nextMonth = (m: string) => addDays(`${m}-01`, 32).slice(0, 7);
const canConfirm = (req: Request) => req.user!.isSuperAdmin || req.user!.permissions.has('hr:payroll_confirm');

// ================================================================== 1. Form 16
const PAN = /[A-Z]{5}[0-9]{4}[A-Z]/;
const PART_LABEL: Record<string, string> = { A: 'Part A', B: 'Part B', AB: 'Part A and B' };
lifeRouter.get('/form16', read, wrap(async (req, res) => {
  const q = parse(z.object({ fy: fyQ }), req.query); const orgId = orgIdOf(req); const from = `${q.fy.slice(0, 4)}-04-01`;
  const people = await query(`SELECT e.user_id, u.full_name, e.employee_code, e.pan, e.status FROM hr_employees e JOIN users u ON u.id = e.user_id
     WHERE e.org_id = $1 AND (e.status <> 'exited' OR e.exit_date >= $2) ORDER BY u.full_name`, [orgId, from]);
  const files = await query(`SELECT f.id, f.user_id, f.part, f.file_id, f.created_at, x.original_name AS name FROM hr_form16 f JOIN files x ON x.id = f.file_id WHERE f.org_id = $1 AND f.fy = $2`, [orgId, q.fy]);
  ok(res, { fy: q.fy, people: people.map((p: any) => {
    const mine = files.filter((f: any) => f.user_id === p.user_id);
    return { user_id: p.user_id, full_name: p.full_name, employee_code: p.employee_code, pan: p.pan, status: p.status, files: mine.map((f: any) => ({ id: f.id, part: f.part, file_id: f.file_id, name: f.name, at: f.created_at })),
      complete: mine.some((f: any) => f.part === 'AB') || (mine.some((f: any) => f.part === 'A') && mine.some((f: any) => f.part === 'B')) };
  }) });
}));
/**
 * Upload one Form 16 file. Give user_id, or leave it out and the PAN in the file name (TRACES names Part A files by PAN) finds the person.
 * Uploading the same part again replaces the old file.
 */
lifeRouter.post('/form16/upload', manage, limit('upload', 120), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  const q = parse(z.object({ fy: fyQ, part: z.enum(['A', 'B', 'AB']), name: z.string().min(1).max(200), user_id: uuid.optional() }), req.query); const orgId = orgIdOf(req);
  const buf = req.body as Buffer; if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw badRequest('Form 16 must be a PDF file.');
  let userId = q.user_id;
  if (!userId) {
    const pan = q.name.toUpperCase().match(PAN)?.[0]; if (!pan) throw badRequest(`No PAN found in the file name "${q.name}". Pick the employee instead.`);
    const hit = await query(`SELECT user_id FROM hr_employees WHERE org_id = $1 AND UPPER(pan) = $2`, [orgId, pan]);
    if (hit.length !== 1) throw badRequest(hit.length ? `More than one employee has PAN ${pan}.` : `No employee has PAN ${pan}. Add the PAN on their profile, or pick the employee.`);
    userId = hit[0].user_id as string;
  }
  const e = await employeeOf(orgId, userId);
  const f = await storeHrFile(req, e.user_id); const docId = newId(); const category = `Form 16 ${q.fy} ${PART_LABEL[q.part]}`.slice(0, 40);
  let replaced = false;
  await tx(async (db) => {
    const old = await queryOne(`SELECT id, document_id, file_id FROM hr_form16 WHERE org_id = $1 AND user_id = $2 AND fy = $3 AND part = $4 FOR UPDATE`, [orgId, e.user_id, q.fy, q.part], db);
    if (old) {
      replaced = true; await exec(`DELETE FROM hr_form16 WHERE id = $1`, [old.id], db); await exec(`DELETE FROM hr_documents WHERE id = $1`, [old.document_id], db);
      await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1`, [old.file_id], db);
    }
    await exec(`INSERT INTO hr_documents (id, org_id, user_id, category, file_id, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)`, [docId, orgId, e.user_id, category, f.id, me(req)], db);
    await exec(`INSERT INTO hr_form16 (id, org_id, user_id, fy, part, document_id, file_id, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [newId(), orgId, e.user_id, q.fy, q.part, docId, f.id, me(req)], db);
    await act(orgId, e.user_id, me(req), 'form16_uploaded', `${q.fy} ${PART_LABEL[q.part]}${replaced ? ' (replaced)' : ''}`, db);
  });
  await tell(orgId, [e.user_id], `Your Form 16 for ${q.fy} is ready`, `${PART_LABEL[q.part]}: download it from My documents.`, '/hrms/me/documents');
  ok(res, { user_id: e.user_id, full_name: e.full_name, part: q.part, replaced }, undefined, 201);
}));
lifeRouter.delete('/form16/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const x = await queryOne(`SELECT * FROM hr_form16 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!x) throw notFound('Form 16 file');
  await tx(async (db) => {
    await exec(`DELETE FROM hr_form16 WHERE id = $1`, [x.id], db); await exec(`DELETE FROM hr_documents WHERE id = $1`, [x.document_id], db); await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1`, [x.file_id], db);
    await act(orgId, x.user_id, me(req), 'form16_removed', `${x.fy} ${PART_LABEL[x.part]}`, db);
  });
  ok(res, { deleted: true });
}));
lifeMe.get('/form16', wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  ok(res, await query(`SELECT f.id, f.fy, f.part, f.file_id, f.created_at, x.original_name AS name FROM hr_form16 f JOIN files x ON x.id = f.file_id WHERE f.org_id = $1 AND f.user_id = $2 ORDER BY f.fy DESC, f.part`, [orgId, me(req)]));
}));

// ================================================================== 2. loans (and advances)
/** The months still to be recovered, from the next salary not yet recovered. */
export function scheduleOf(a: any, lastMonth: string | null, thisMonth: string) {
  if (a.status !== 'active') return [];
  let left = Number(a.amount_paise) - Number(a.recovered_paise); const inst = Number(a.instalment_paise); const out: { month: string; amount: number }[] = [];
  let m = [a.start_month, thisMonth, lastMonth ? nextMonth(lastMonth) : ''].sort().at(-1)!;
  while (left > 0 && out.length < 120) { const take = Math.min(inst, left); out.push({ month: m, amount: take / 100 }); left -= take; m = nextMonth(m); }
  return out;
}
const loanSql = `SELECT a.*, u.full_name, x.full_name AS decided_by_name,
  (SELECT MAX(p.pay_month) FROM hr_advance_recoveries r JOIN hr_payroll p ON p.id = r.payroll_id WHERE r.advance_id = a.id) AS last_month
  FROM hr_advances a JOIN users u ON u.id = a.user_id LEFT JOIN users x ON x.id = a.decided_by`;
async function shapeLoans(orgId: string, rows: any[]) {
  const d = await today(orgId); const ids = rows.map((r) => r.id); let recov: any[] = [];
  if (ids.length) { const p = new Params(); recov = await query(`SELECT r.advance_id, r.amount_paise, r.kind, r.paid_on, r.reference, r.created_at, pr.pay_month FROM hr_advance_recoveries r LEFT JOIN hr_payroll pr ON pr.id = r.payroll_id WHERE r.advance_id IN ${p.in(ids)} ORDER BY r.created_at`, p.values); }
  return rows.map((a) => ({ id: a.id, user_id: a.user_id, full_name: a.full_name, kind: a.kind, purpose: a.purpose, amount: rs(a.amount_paise), instalment: rs(a.instalment_paise), instalments: a.instalments == null ? null : Number(a.instalments),
    recovered: rs(a.recovered_paise), outstanding: rs(Number(a.amount_paise) - Number(a.recovered_paise)), given_on: ymdOf(a.given_on), start_month: a.start_month, status: a.status, note: a.note, payment_ref: a.payment_ref,
    decision_note: a.decision_note, decided_by_name: a.decided_by_name ?? null, decided_at: a.decided_at, created_at: a.created_at,
    repayments: recov.filter((r) => r.advance_id === a.id).map((r) => ({ amount: rs(r.amount_paise), kind: r.kind, month: r.pay_month ?? null, paid_on: ymdOf(r.paid_on), reference: r.reference, at: r.created_at })),
    schedule: scheduleOf(a, a.last_month ?? null, d.slice(0, 7)) }));
}
lifeRouter.get('/loans', read, wrap(async (req, res) => {
  const q = parse(z.object({ status: z.enum(['requested', 'active', 'closed', 'rejected', 'all']).default('all'), user_id: uuid.optional() }), req.query); const orgId = orgIdOf(req);
  const p = new Params(); let w = `a.org_id = ${p.add(orgId)}`; if (q.status !== 'all') w += ` AND a.status = ${p.add(q.status)}`; if (q.user_id) w += ` AND a.user_id = ${p.add(q.user_id)}`;
  ok(res, await shapeLoans(orgId, await query(`${loanSql} WHERE ${w} ORDER BY FIELD(a.status, 'requested', 'active', 'closed', 'rejected'), a.created_at DESC LIMIT 500`, p.values)));
}));
lifeMe.get('/loans', wrap(async (req, res) => { const orgId = orgIdOf(req); ok(res, await shapeLoans(orgId, await query(`${loanSql} WHERE a.org_id = $1 AND a.user_id = $2 ORDER BY a.created_at DESC`, [orgId, me(req)]))); }));
/** The employee asks for a loan or an advance. HR approves it with the date it is paid and the first salary to recover from. */
lifeMe.post('/loans', limit('hr request', 10), wrap(async (req, res) => {
  const b = parse(z.object({ kind: z.enum(['advance', 'loan']), amount: z.coerce.number().positive().max(10_000_000), instalments: z.coerce.number().int().min(1).max(60), purpose: z.string().trim().min(3).max(120) }), req.body);
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req));
  if (await queryOne(`SELECT 1 AS x FROM hr_advances WHERE org_id = $1 AND user_id = $2 AND status = 'requested'`, [orgId, me(req)])) throw conflict('You already have a request waiting. HR will reply to it first.', 'PENDING');
  const d = await today(orgId); const amount = toPaise(b.amount); const id = newId();
  await exec(`INSERT INTO hr_advances (id, org_id, user_id, kind, purpose, amount_paise, instalment_paise, instalments, given_on, start_month, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'requested',$3)`,
    [id, orgId, me(req), b.kind, b.purpose, amount, Math.ceil(amount / b.instalments), b.instalments, d, nextMonth(d.slice(0, 7))]);
  await act(orgId, me(req), me(req), `${b.kind}_requested`, `${inr(amount)} over ${b.instalments} month(s): ${b.purpose}`);
  await tell(orgId, await hrPeople(orgId), `${b.kind === 'loan' ? 'Loan' : 'Advance'} request: ${e.full_name}`, `${inr(amount)} over ${b.instalments} month(s)`, '/hrms/loans');
  ok(res, { id }, undefined, 201);
}));
lifeMe.post('/loans/:id/cancel', wrap(async (req, res) => {
  const r: any = await exec(`UPDATE hr_advances SET status = 'rejected', decision_note = 'Cancelled by the employee', decided_at = NOW(3) WHERE id = $1 AND org_id = $2 AND user_id = $3 AND status = 'requested'`, [parse(uuid, req.params.id), orgIdOf(req), me(req)]);
  if (!r.affectedRows) throw conflict('Only a request that is still waiting can be cancelled.', 'NOT_PENDING'); ok(res, { saved: true });
}));
lifeRouter.post('/loans/:id/decide', manage, wrap(async (req, res) => {
  const b = parse(z.object({ approve: z.boolean(), note: z.string().trim().max(300).nullish(), amount: z.coerce.number().positive().max(10_000_000).optional(), instalments: z.coerce.number().int().min(1).max(60).optional(),
    given_on: date.optional(), start_month: monthQ.optional(), payment_ref: z.string().trim().max(80).nullish() }), req.body);
  const orgId = orgIdOf(req); const a = await queryOne(`SELECT * FROM hr_advances WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!a) throw notFound('Request');
  if (a.status !== 'requested') throw conflict('This request is already decided.', 'DECIDED');
  if (!b.approve) {
    if (!b.note) throw badRequest('Give a short reason for saying no.');
    await exec(`UPDATE hr_advances SET status = 'rejected', decided_by = $2, decided_at = NOW(3), decision_note = $3 WHERE id = $1`, [a.id, me(req), b.note]);
    await tell(orgId, [a.user_id], `Your ${a.kind} request was not approved`, b.note, '/hrms/me/loans');
  } else {
    const d = await today(orgId); const given = b.given_on ?? d; const start = b.start_month ?? nextMonth(given.slice(0, 7));
    if (start < given.slice(0, 7)) throw badRequest('Recovery cannot start before the money is given.');
    const amount = b.amount != null ? toPaise(b.amount) : Number(a.amount_paise); const n = b.instalments ?? Number(a.instalments ?? 1); const inst = Math.ceil(amount / n);
    await exec(`UPDATE hr_advances SET status = 'active', amount_paise = $2, instalments = $3, instalment_paise = $4, given_on = $5, start_month = $6, payment_ref = $7, decided_by = $8, decided_at = NOW(3), decision_note = $9 WHERE id = $1`,
      [a.id, amount, n, inst, given, start, b.payment_ref || null, me(req), b.note || null]);
    await act(orgId, a.user_id, me(req), `${a.kind}_given`, `${inr(amount)}, ${n} instalment(s) of ${inr(inst)} from ${start}`);
    await tell(orgId, [a.user_id], `Your ${a.kind} is approved`, `${inr(amount)}: ${inr(inst)} a month is taken from your salary from ${start}.`, '/hrms/me/loans');
  }
  await audit({ orgId, actor: req.user, action: `hr.${a.kind}_${b.approve ? 'approved' : 'rejected'}`, entityType: 'hr_advance', entityId: a.id, next: b, req });
  ok(res, { saved: true });
}));
/** The employee pays some or all of it back directly (cash, bank or UPI). */
lifeRouter.post('/loans/:id/prepay', manage, wrap(async (req, res) => {
  const b = parse(z.object({ amount: z.coerce.number().positive().max(10_000_000), paid_on: date, reference: z.string().trim().min(2, 'Enter the payment reference.').max(80) }), req.body);
  const orgId = orgIdOf(req); let left = 0; let a: any;
  await tx(async (db) => {
    a = await queryOne(`SELECT * FROM hr_advances WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db); if (!a) throw notFound('Loan');
    if (a.status !== 'active') throw conflict('Only an active loan or advance can be repaid.', 'NOT_ACTIVE');
    const out = Number(a.amount_paise) - Number(a.recovered_paise); const take = toPaise(b.amount);
    if (take > out) throw badRequest(`Only ${inr(out)} is still to be repaid.`);
    await exec(`INSERT INTO hr_advance_recoveries (id, advance_id, amount_paise, kind, paid_on, reference, recorded_by) VALUES ($1,$2,$3,'prepay',$4,$5,$6)`, [newId(), a.id, take, b.paid_on, b.reference, me(req)], db);
    await exec(`UPDATE hr_advances SET recovered_paise = recovered_paise + $2, status = IF(recovered_paise + $2 >= amount_paise, 'closed', status) WHERE id = $1`, [a.id, take], db);
    left = out - take; await act(orgId, a.user_id, me(req), `${a.kind}_prepaid`, `${inr(take)} paid back directly (ref ${b.reference}); ${inr(left)} left`, db);
  });
  await tell(orgId, [a.user_id], left ? `Repayment of ${inr(toPaise(b.amount))} recorded` : `Your ${a.kind} is fully repaid`, left ? `${inr(left)} is left.` : null, '/hrms/me/loans');
  await audit({ orgId, actor: req.user, action: 'hr.loan_prepaid', entityType: 'hr_advance', entityId: a.id, next: b, req });
  ok(res, { saved: true, outstanding: left / 100, closed: left === 0 });
}));
/** Pause recovery until a later month (e.g. a festival month), or change the monthly cut. */
lifeRouter.post('/loans/:id/plan', manage, wrap(async (req, res) => {
  const b = parse(z.object({ start_month: monthQ.optional(), instalment: z.coerce.number().positive().max(10_000_000).optional() }), req.body); const orgId = orgIdOf(req);
  const a = await queryOne(`SELECT * FROM hr_advances WHERE id = $1 AND org_id = $2 AND status = 'active'`, [parse(uuid, req.params.id), orgId]); if (!a) throw notFound('Active loan');
  const d = await today(orgId); if (b.start_month && b.start_month < d.slice(0, 7)) throw badRequest('Pick this month or a later one.');
  await exec(`UPDATE hr_advances SET start_month = $2, instalment_paise = $3 WHERE id = $1`, [a.id, b.start_month ?? a.start_month, b.instalment != null ? toPaise(b.instalment) : a.instalment_paise]);
  await act(orgId, a.user_id, me(req), 'loan_plan_changed', [b.start_month ? `recovery from ${b.start_month}` : '', b.instalment ? `${inr(toPaise(b.instalment))} a month` : ''].filter(Boolean).join(', '));
  ok(res, { saved: true });
}));

// ================================================================== 3. salary revisions
const REV_KINDS = ['increment', 'promotion', 'correction', 'other'] as const;
const firstOfMonth = date.refine((v) => v.endsWith('-01'), 'A revision starts on the 1st of a month.');
const grossOf = (r: any, w: 'old' | 'new') => Number(r[`${w}_basic_paise`]) + Number(r[`${w}_hra_paise`]) + Number(r[`${w}_allow_paise`]);
const shapeRev = (r: any) => ({ id: r.id, user_id: r.user_id, full_name: r.full_name, employee_code: r.employee_code ?? null, effective_from: ymdOf(r.effective_from), kind: r.kind, cycle_name: r.cycle_name, reason: r.reason, status: r.status,
  old: { basic: rs(r.old_basic_paise), hra: rs(r.old_hra_paise), allowances: rs(r.old_allow_paise), gross: rs(grossOf(r, 'old')), designation: r.old_designation },
  new: { basic: rs(r.new_basic_paise), hra: rs(r.new_hra_paise), allowances: rs(r.new_allow_paise), gross: rs(grossOf(r, 'new')), designation: r.new_designation },
  change_pct: grossOf(r, 'old') ? Math.round((grossOf(r, 'new') - grossOf(r, 'old')) / grossOf(r, 'old') * 1000) / 10 : null,
  arrears: rs(r.arrears_paise), arrears_month: r.arrears_month, letter_id: r.letter_id, created_by_name: r.created_by_name ?? null, created_at: r.created_at,
  decided_by_name: r.decided_by_name ?? null, decided_at: r.decided_at, decision_note: r.decision_note, applied_at: r.applied_at });
const revSql = `SELECT r.*, u.full_name, e.employee_code, c.full_name AS created_by_name, d.full_name AS decided_by_name FROM hr_salary_revisions r JOIN users u ON u.id = r.user_id
  LEFT JOIN hr_employees e ON e.org_id = r.org_id AND e.user_id = r.user_id LEFT JOIN users c ON c.id = r.created_by LEFT JOIN users d ON d.id = r.decided_by`;
lifeRouter.get('/revisions', read, wrap(async (req, res) => {
  const q = parse(z.object({ user_id: uuid.optional(), status: z.enum(['pending', 'approved', 'applied', 'rejected', 'cancelled', 'all']).default('all') }), req.query); const orgId = orgIdOf(req);
  await applyDueRevisions(orgId, null);
  const p = new Params(); let w = `r.org_id = ${p.add(orgId)}`; if (q.user_id) w += ` AND r.user_id = ${p.add(q.user_id)}`; if (q.status !== 'all') w += ` AND r.status = ${p.add(q.status)}`;
  ok(res, (await query(`${revSql} WHERE ${w} ORDER BY FIELD(r.status, 'pending', 'approved', 'applied', 'rejected', 'cancelled'), r.effective_from DESC, u.full_name LIMIT 1000`, p.values)).map(shapeRev));
}));
lifeMe.get('/revisions', wrap(async (req, res) => {
  const orgId = orgIdOf(req); await applyDueRevisions(orgId, null);
  ok(res, (await query(`${revSql} WHERE r.org_id = $1 AND r.user_id = $2 AND r.status = 'applied' ORDER BY r.effective_from DESC`, [orgIdOf(req), me(req)])).map(shapeRev));
}));
async function proposeRevision(req: Request, orgId: string, e: any, x: { effective_from: string; kind: string; basic: number; hra: number; allowances: number; new_designation?: string | null; reason?: string | null; cycle_name?: string | null }) {
  if (e.status === 'exited') throw badRequest(`${e.full_name} has left.`);
  if (await queryOne(`SELECT 1 AS x FROM hr_salary_revisions WHERE org_id = $1 AND user_id = $2 AND status IN ('pending','approved')`, [orgId, e.user_id])) throw conflict(`${e.full_name} already has a salary change waiting.`, 'PENDING');
  const id = newId();
  await exec(`INSERT INTO hr_salary_revisions (id, org_id, user_id, effective_from, kind, cycle_name, old_basic_paise, old_hra_paise, old_allow_paise, new_basic_paise, new_hra_paise, new_allow_paise, old_designation, new_designation, reason, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [id, orgId, e.user_id, x.effective_from, x.kind, x.cycle_name || null, e.basic_paise ?? 0, e.hra_paise ?? 0, e.allowances_paise ?? 0, toPaise(x.basic), toPaise(x.hra), toPaise(x.allowances), e.designation, x.new_designation || null, x.reason || null, me(req)]);
  await act(orgId, e.user_id, me(req), 'salary_revision_proposed', `From ${x.effective_from}: gross ${inr(Number(e.basic_paise) + Number(e.hra_paise) + Number(e.allowances_paise))} → ${inr(toPaise(x.basic) + toPaise(x.hra) + toPaise(x.allowances))}`);
  return id;
}
lifeRouter.post('/revisions', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, effective_from: firstOfMonth, kind: z.enum(REV_KINDS).default('increment'), basic: money, hra: money.default(0), allowances: money.default(0),
    new_designation: z.string().trim().max(80).nullish(), reason: z.string().trim().max(300).nullish(), cycle_name: z.string().trim().max(80).nullish() }), req.body);
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, b.user_id);
  const id = await proposeRevision(req, orgId, e, b);
  const out = await afterPropose(req, orgId, [id], `Salary change for ${e.full_name}`);
  ok(res, { id, ...out }, undefined, 201);
}));
/** An increment cycle: the same percentage for a group of people (each a separate change, approved together). */
lifeRouter.post('/revisions/bulk', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_ids: z.array(uuid).min(1).max(500), effective_from: firstOfMonth, percent: z.coerce.number().min(-50).max(200), cycle_name: z.string().trim().min(2).max(80), reason: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req); const ids: string[] = []; const skipped: { full_name: string; reason: string }[] = [];
  const up = (p: unknown) => Math.round(Number(p ?? 0) * (1 + b.percent / 100) / 100);   // whole rupees
  for (const u of [...new Set(b.user_ids)]) {
    const e = await employeeOf(orgId, u);
    if (!Number(e.basic_paise)) { skipped.push({ full_name: e.full_name, reason: 'No salary on the profile' }); continue; }
    try { ids.push(await proposeRevision(req, orgId, e, { effective_from: b.effective_from, kind: 'increment', basic: up(e.basic_paise), hra: up(e.hra_paise), allowances: up(e.allowances_paise), reason: b.reason, cycle_name: b.cycle_name })); }
    catch (err: any) { skipped.push({ full_name: e.full_name, reason: err?.message ?? 'Could not add' }); }
  }
  const out = ids.length ? await afterPropose(req, orgId, ids, `${b.cycle_name}: ${ids.length} salary change(s)`) : { status: 'pending' };
  ok(res, { created: ids.length, skipped, ...out }, undefined, 201);
}));
/** An owner/admin proposing it approves it at the same time; otherwise the owners and admins are asked. */
async function afterPropose(req: Request, orgId: string, ids: string[], title: string) {
  if (canConfirm(req)) {
    const p = new Params(); await exec(`UPDATE hr_salary_revisions SET status = 'approved', decided_by = ${p.add(me(req))}, decided_at = NOW(3) WHERE id IN ${p.in(ids)}`, p.values);
    const applied = await applyDueRevisions(orgId, me(req)); return { status: 'approved', applied };
  }
  await tell(orgId, (await confirmers(orgId)).filter((u) => u !== me(req)), `${title}: waiting for your approval`, 'Open HRMS → Pay → Salary changes.', '/hrms/salary-changes');
  return { status: 'pending' };
}
lifeRouter.post('/revisions/decide', confirm, wrap(async (req, res) => {
  const b = parse(z.object({ ids: z.array(uuid).min(1).max(500), approve: z.boolean(), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  if (!b.approve && !b.note) throw badRequest('Give a short reason for saying no.');
  const p = new Params();
  const rows = await query(`SELECT id, user_id FROM hr_salary_revisions WHERE org_id = ${p.add(orgId)} AND status = 'pending' AND id IN ${p.in(b.ids)}`, p.values);
  if (!rows.length) throw conflict('Nothing waiting: these are already decided.', 'DECIDED');
  const p2 = new Params(); await exec(`UPDATE hr_salary_revisions SET status = ${p2.add(b.approve ? 'approved' : 'rejected')}, decided_by = ${p2.add(me(req))}, decided_at = NOW(3), decision_note = ${p2.add(b.note || null)} WHERE id IN ${p2.in(rows.map((r: any) => r.id))}`, p2.values);
  for (const r of rows) await act(orgId, r.user_id, me(req), b.approve ? 'salary_revision_approved' : 'salary_revision_rejected', b.note || null);
  const applied = b.approve ? await applyDueRevisions(orgId, me(req)) : 0;
  await audit({ orgId, actor: req.user, action: `hr.salary_revision_${b.approve ? 'approved' : 'rejected'}`, entityType: 'hr_salary_revision', entityId: null, next: { count: rows.length, note: b.note }, req });
  ok(res, { decided: rows.length, applied });
}));
lifeRouter.post('/revisions/:id/cancel', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r: any = await exec(`UPDATE hr_salary_revisions SET status = 'cancelled' WHERE id = $1 AND org_id = $2 AND status IN ('pending','approved')`, [parse(uuid, req.params.id), orgId]);
  if (!r.affectedRows) throw conflict('Only a change that is not applied yet can be cancelled.', 'APPLIED'); ok(res, { saved: true });
}));
/** The increment letter, from the letter template, once the new salary is in place. */
lifeRouter.post('/revisions/:id/letter', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r = await queryOne(`SELECT * FROM hr_salary_revisions WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!r) throw notFound('Salary change');
  if (r.status !== 'applied') throw conflict('The letter is issued once the new salary is in place (on its start date).', 'NOT_APPLIED');
  if (r.letter_id) throw conflict('The letter was already issued.', 'ISSUED');
  await ensureTemplates(orgId);
  const t = await queryOne(`SELECT id, name, body, needs_signature FROM hr_letter_templates WHERE org_id = $1 AND kind = 'increment' AND active = TRUE ORDER BY created_at LIMIT 1`, [orgId]);
  if (!t) throw badRequest('There is no active increment letter template. Add one in Letters → Templates.');
  const vals = { ...(await letterValues(orgId, { user_id: r.user_id })), effective_from: fmtDate(r.effective_from) };
  const f = fill(t.body, vals); if (f.missing.length) throw badRequest(`The letter needs: ${f.missing.join(', ')}. Fill them on the employee's profile first.`);
  const out = await issueLetter(req, orgId, { kind: 'increment', title: t.name, text: f.text, template_id: t.id, needs_signature: !!t.needs_signature, user_id: r.user_id, candidate_id: null });
  await exec(`UPDATE hr_salary_revisions SET letter_id = $2 WHERE id = $1`, [r.id, out.id]);
  ok(res, { letter_id: out.id }, undefined, 201);
}));
/**
 * Put approved changes in place once their date has come: the profile gets the new pay (and designation), and the difference for salaries
 * already sent or paid from that month is added to the next salary as arrears. Returns how many were applied.
 */
export async function applyDueRevisions(orgId: string, actorId: string | null) {
  const d = await today(orgId);
  const due = await query(`SELECT id FROM hr_salary_revisions WHERE org_id = $1 AND status = 'approved' AND effective_from <= $2 ORDER BY effective_from`, [orgId, d]);
  let n = 0;
  for (const { id } of due) {
    const done = await tx(async (db) => {
      const r = await queryOne(`SELECT * FROM hr_salary_revisions WHERE id = $1 AND status = 'approved' FOR UPDATE`, [id], db); if (!r) return null;
      const e = await queryOne(`SELECT user_id, status FROM hr_employees WHERE org_id = $1 AND user_id = $2 FOR UPDATE`, [orgId, r.user_id], db);
      if (!e || e.status === 'exited') { await exec(`UPDATE hr_salary_revisions SET status = 'cancelled', decision_note = 'The person left before the start date' WHERE id = $1`, [r.id], db); return null; }
      await exec(`UPDATE hr_employees SET basic_paise = $3, hra_paise = $4, allowances_paise = $5, designation = COALESCE($6, designation) WHERE org_id = $1 AND user_id = $2`,
        [orgId, r.user_id, r.new_basic_paise, r.new_hra_paise, r.new_allow_paise, r.new_designation], db);
      const from = ymdOf(r.effective_from)!.slice(0, 7); const diff = grossOf(r, 'new') - grossOf(r, 'old');
      const rows = await query(`SELECT pay_month, working_days, present_days, paid_leave_days FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND pay_month >= $3 AND status IN ('submitted','paid') ORDER BY pay_month`, [orgId, r.user_id, from], db);
      let arrears = 0; for (const p of rows) if (Number(p.working_days) > 0) arrears += Math.round(diff * (Number(p.present_days) + Number(p.paid_leave_days)) / Number(p.working_days));
      let bonusId: string | null = null; let month: string | null = null;
      if (arrears > 0) {
        const last = rows.length ? String(rows.at(-1)!.pay_month) : null; month = last ? [nextMonth(last), d.slice(0, 7)].sort().at(-1)! : d.slice(0, 7);
        bonusId = newId();
        await exec(`INSERT INTO hr_bonuses (id, org_id, user_id, pay_month, kind, amount_paise, note, created_by) VALUES ($1,$2,$3,$4,'arrears',$5,$6,$7)`,
          [bonusId, orgId, r.user_id, month, arrears, `Salary arrears from ${from} (${rows.length} month(s))`, actorId ?? r.decided_by ?? r.created_by], db);
      }
      await exec(`UPDATE hr_salary_revisions SET status = 'applied', applied_at = NOW(3), arrears_paise = $2, arrears_month = $3, bonus_id = $4 WHERE id = $1`, [r.id, Math.max(arrears, 0), month, bonusId], db);
      await act(orgId, r.user_id, actorId, 'salary_revised', `From ${ymdOf(r.effective_from)}: gross ${inr(grossOf(r, 'old'))} → ${inr(grossOf(r, 'new'))}${arrears > 0 ? `; arrears ${inr(arrears)} with the ${month} salary` : ''}`, db);
      return r;
    });
    if (done) { n++; await tell(orgId, [done.user_id], 'Your salary has been revised', `From ${ymdOf(done.effective_from)}. See My profile → Salary history.`, '/hrms/me/salary'); }
  }
  return n;
}

// ================================================================== 4. company assets
const ASSET_CATS = ['laptop', 'phone', 'tablet', 'sim', 'vehicle', 'id_card', 'robot_kit', 'furniture', 'other'] as const;
const shapeAsset = (a: any) => ({ id: a.id, tag: a.tag, name: a.name, category: a.category, serial_no: a.serial_no, purchase_date: ymdOf(a.purchase_date), cost: rs(a.cost_paise), status: a.status,
  assigned_to: a.assigned_to, assigned_name: a.assigned_name ?? null, issued_on: ymdOf(a.issued_on), acknowledged_at: a.acknowledged_at, notes: a.notes, updated_at: a.updated_at });
const assetSql = `SELECT a.*, u.full_name AS assigned_name FROM hr_assets a LEFT JOIN users u ON u.id = a.assigned_to`;
async function assetEvent(orgId: string, assetId: string, kind: string, userId: string | null, note: string | null, actorId: string | null, db?: Db) {
  await exec(`INSERT INTO hr_asset_events (id, org_id, asset_id, kind, user_id, note, actor_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [newId(), orgId, assetId, kind, userId, note?.slice(0, 300) ?? null, actorId], db);
}
lifeRouter.get('/assets', read, wrap(async (req, res) => {
  const q = parse(z.object({ status: z.enum(['available', 'issued', 'repair', 'retired', 'lost', 'all']).default('all'), user_id: uuid.optional(), q: z.string().trim().max(80).optional() }), req.query); const orgId = orgIdOf(req);
  const p = new Params(); let w = `a.org_id = ${p.add(orgId)}`;
  if (q.status !== 'all') w += ` AND a.status = ${p.add(q.status)}`; if (q.user_id) w += ` AND a.assigned_to = ${p.add(q.user_id)}`;
  if (q.q) { const s = p.add(`%${q.q}%`); w += ` AND (a.tag LIKE ${s} OR a.name LIKE ${s} OR a.serial_no LIKE ${s} OR u.full_name LIKE ${s})`; }
  const rows = (await query(`${assetSql} WHERE ${w} ORDER BY FIELD(a.status, 'issued', 'available', 'repair', 'lost', 'retired'), a.tag LIMIT 2000`, p.values)).map(shapeAsset);
  const counts = await query(`SELECT status, COUNT(*) AS n FROM hr_assets WHERE org_id = $1 GROUP BY status`, [orgId]);
  ok(res, { assets: rows, counts: Object.fromEntries(counts.map((c: any) => [c.status, Number(c.n)])) });
}));
const assetIn = z.object({ tag: z.string().trim().min(1).max(40), name: z.string().trim().min(2).max(120), category: z.enum(ASSET_CATS).default('other'), serial_no: z.string().trim().max(80).nullish(),
  purchase_date: date.nullish(), cost: money.nullish(), notes: z.string().trim().max(500).nullish() });
lifeRouter.post('/assets', manage, wrap(async (req, res) => {
  const b = parse(assetIn, req.body); const orgId = orgIdOf(req);
  if (await queryOne(`SELECT 1 AS x FROM hr_assets WHERE org_id = $1 AND tag = $2`, [orgId, b.tag])) throw conflict(`Asset number ${b.tag} is already used.`, 'TAG_TAKEN');
  const id = newId();
  await exec(`INSERT INTO hr_assets (id, org_id, tag, name, category, serial_no, purchase_date, cost_paise, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, orgId, b.tag, b.name, b.category, b.serial_no || null, b.purchase_date || null, b.cost == null ? null : toPaise(b.cost), b.notes || null, me(req)]);
  await assetEvent(orgId, id, 'added', null, null, me(req)); ok(res, { id }, undefined, 201);
}));
lifeRouter.put('/assets/:id', manage, wrap(async (req, res) => {
  const b = parse(assetIn, req.body); const orgId = orgIdOf(req); const a = await queryOne(`SELECT * FROM hr_assets WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!a) throw notFound('Asset');
  if (b.tag !== a.tag && await queryOne(`SELECT 1 AS x FROM hr_assets WHERE org_id = $1 AND tag = $2`, [orgId, b.tag])) throw conflict(`Asset number ${b.tag} is already used.`, 'TAG_TAKEN');
  await exec(`UPDATE hr_assets SET tag = $2, name = $3, category = $4, serial_no = $5, purchase_date = $6, cost_paise = $7, notes = $8 WHERE id = $1`,
    [a.id, b.tag, b.name, b.category, b.serial_no || null, b.purchase_date || null, b.cost == null ? null : toPaise(b.cost), b.notes || null]);
  await assetEvent(orgId, a.id, 'edited', null, null, me(req)); ok(res, { saved: true });
}));
lifeRouter.get('/assets/:id/history', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const a = await queryOne(`${assetSql} WHERE a.id = $1 AND a.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!a) throw notFound('Asset');
  ok(res, { asset: shapeAsset(a), events: await query(`SELECT ev.kind, ev.note, ev.created_at, u.full_name AS person, x.full_name AS by_name FROM hr_asset_events ev LEFT JOIN users u ON u.id = ev.user_id LEFT JOIN users x ON x.id = ev.actor_id WHERE ev.asset_id = $1 ORDER BY ev.created_at DESC`, [a.id]) });
}));
lifeRouter.post('/assets/:id/issue', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, issued_on: date, note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  const e = await employeeOf(orgId, b.user_id); if (e.status === 'exited') throw badRequest(`${e.full_name} has left.`);
  await tx(async (db) => {
    const a = await queryOne(`SELECT * FROM hr_assets WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db); if (!a) throw notFound('Asset');
    if (a.status !== 'available') throw conflict(a.status === 'issued' ? 'It is with someone already. Take it back first.' : `It is marked ${a.status}.`, 'NOT_AVAILABLE');
    await exec(`UPDATE hr_assets SET status = 'issued', assigned_to = $2, issued_on = $3, acknowledged_at = NULL WHERE id = $1`, [a.id, e.user_id, b.issued_on], db);
    await assetEvent(orgId, a.id, 'issued', e.user_id, b.note || null, me(req), db);
    await act(orgId, e.user_id, me(req), 'asset_issued', `${a.tag} ${a.name}`, db);
  });
  await tell(orgId, [e.user_id], 'A company asset was issued to you', 'Please confirm you received it in My assets.', '/hrms/me/assets');
  ok(res, { saved: true });
}));
lifeRouter.post('/assets/:id/return', manage, wrap(async (req, res) => {
  const b = parse(z.object({ condition: z.enum(['good', 'damaged']).default('good'), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  await tx(async (db) => {
    const a = await queryOne(`SELECT * FROM hr_assets WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db); if (!a) throw notFound('Asset');
    if (a.status !== 'issued') throw conflict('It is not with anyone.', 'NOT_ISSUED');
    await exec(`UPDATE hr_assets SET status = $2, assigned_to = NULL, issued_on = NULL, acknowledged_at = NULL WHERE id = $1`, [a.id, b.condition === 'damaged' ? 'repair' : 'available'], db);
    await assetEvent(orgId, a.id, 'returned', a.assigned_to, [b.condition === 'damaged' ? 'Returned damaged' : 'Returned in good condition', b.note].filter(Boolean).join(': '), me(req), db);
    await act(orgId, a.assigned_to, me(req), 'asset_returned', `${a.tag} ${a.name}${b.condition === 'damaged' ? ' (damaged)' : ''}`, db);
  });
  ok(res, { saved: true });
}));
/** Repair, repaired, lost, found, retired. A lost asset keeps the person's name, so a recovery can be added to their settlement. */
lifeRouter.post('/assets/:id/status', manage, wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['available', 'repair', 'retired', 'lost']), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  await tx(async (db) => {
    const a = await queryOne(`SELECT * FROM hr_assets WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db); if (!a) throw notFound('Asset');
    if (a.status === b.status) throw conflict(`It is already ${b.status}.`, 'SAME');
    if (a.status === 'issued' && b.status !== 'lost') throw conflict('Take it back from the person first.', 'ISSUED');
    if (b.status === 'lost' && !b.note) throw badRequest('Say what happened.');
    const kind = b.status === 'repair' ? 'repair' : b.status === 'retired' ? 'retired' : b.status === 'lost' ? 'lost' : a.status === 'lost' ? 'found' : 'repaired';
    await exec(`UPDATE hr_assets SET status = $2, assigned_to = IF($2 = 'lost', assigned_to, NULL), issued_on = IF($2 = 'lost', issued_on, NULL) WHERE id = $1`, [a.id, b.status], db);
    await assetEvent(orgId, a.id, kind, a.assigned_to, b.note || null, me(req), db);
    if (a.assigned_to && b.status === 'lost') await act(orgId, a.assigned_to, me(req), 'asset_lost', `${a.tag} ${a.name}: ${b.note}`, db);
  });
  ok(res, { saved: true });
}));
lifeMe.get('/assets', wrap(async (req, res) => {
  const orgId = orgIdOf(req); ok(res, (await query(`${assetSql} WHERE a.org_id = $1 AND a.assigned_to = $2 AND a.status IN ('issued','lost') ORDER BY a.issued_on DESC`, [orgId, me(req)])).map(shapeAsset));
}));
lifeMe.post('/assets/:id/acknowledge', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const r: any = await exec(`UPDATE hr_assets SET acknowledged_at = NOW(3) WHERE id = $1 AND org_id = $2 AND assigned_to = $3 AND status = 'issued' AND acknowledged_at IS NULL`, [id, orgId, me(req)]);
  if (!r.affectedRows) throw conflict('Nothing to confirm.', 'NOTHING');
  await assetEvent(orgId, id, 'acknowledged', me(req), null, me(req)); ok(res, { saved: true });
}));
/** What a leaving person still holds (used by the exit checklist and the final settlement). */
export async function assetsHeld(orgId: string, userId: string, db?: Db) {
  return query(`SELECT id, tag, name, status FROM hr_assets WHERE org_id = $1 AND assigned_to = $2 AND status = 'issued' ORDER BY tag`, [orgId, userId], db);
}

// ================================================================== 6. probation, resignation, notice period, settlement deadline
/** The day the final settlement must be paid by: N working days after the last working day (Sundays and holidays skipped). */
export function settleBy(exit: string, n: number, holidays: Set<string> = new Set()) {
  let d = exit; let left = n; while (left > 0) { d = addDays(d, 1); if (weekday(d) !== 0 && !holidays.has(d)) left--; } return d;
}
export async function holidaysAfter(orgId: string, from: string) {
  return new Set((await query(`SELECT DATE_FORMAT(holiday_on, '%Y-%m-%d') AS d FROM hr_holidays WHERE org_id = $1 AND holiday_on BETWEEN $2 AND $3 AND kind <> 'optional'`, [orgId, from, addDays(from, 30)])).map((r: any) => r.d as string));
}
const noticeOf = (e: any, s: { notice_days: number; probation_notice_days: number }, on: string) =>
  e.notice_days != null ? Number(e.notice_days) : (!e.confirmed_on && e.probation_end && ymdOf(e.probation_end)! >= on) ? s.probation_notice_days : s.notice_days;
/** The probation end for a new joiner (company default months), unless HR set one. */
export async function setProbation(orgId: string, userId: string, db?: Db) {
  const s = await settingsOf(orgId, db); if (!s.probation_months) return;
  await exec(`UPDATE hr_employees SET probation_end = DATE_SUB(DATE_ADD(join_date, INTERVAL $3 MONTH), INTERVAL 1 DAY) WHERE org_id = $1 AND user_id = $2 AND join_date IS NOT NULL AND probation_end IS NULL AND confirmed_on IS NULL`, [orgId, userId, s.probation_months], db);
}
lifeRouter.get('/settings', read, wrap(async (req, res) => {
  const s = await settingsOf(orgIdOf(req));
  ok(res, { probation_months: s.probation_months, notice_days: s.notice_days, probation_notice_days: s.probation_notice_days, settle_within_days: s.settle_within_days, offer_approval: s.offer_approval });
}));
lifeRouter.put('/settings', manage, wrap(async (req, res) => {
  const b = parse(z.object({ probation_months: z.coerce.number().int().min(0).max(24), notice_days: z.coerce.number().int().min(0).max(180), probation_notice_days: z.coerce.number().int().min(0).max(180),
    settle_within_days: z.coerce.number().int().min(1).max(60), offer_approval: z.boolean() }), req.body);
  const orgId = orgIdOf(req); const cur = await settingsOf(orgId);
  if (b.offer_approval !== cur.offer_approval && !canConfirm(req)) throw forbidden('Only an owner or admin can change whether offers need approval.');
  await exec(`UPDATE hr_settings SET probation_months = $2, notice_days = $3, probation_notice_days = $4, settle_within_days = $5, offer_approval = $6 WHERE org_id = $1`,
    [orgId, b.probation_months, b.notice_days, b.probation_notice_days, b.settle_within_days, b.offer_approval]);
  await audit({ orgId, actor: req.user, action: 'hr.settings_60', entityType: 'hr_settings', entityId: null, next: b, req });
  ok(res, { saved: true });
}));
/** One screen: probations ending, people serving notice, and final settlements with their deadline. */
lifeRouter.get('/lifecycle', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await today(orgId); const s = await settingsOf(orgId); const hol = await holidaysAfter(orgId, addDays(d, -60));
  const prob = await query(`SELECT e.user_id, u.full_name, e.employee_code, e.designation, DATE_FORMAT(e.join_date, '%Y-%m-%d') AS join_date, DATE_FORMAT(e.probation_end, '%Y-%m-%d') AS probation_end, m.full_name AS manager_name
     FROM hr_employees e JOIN users u ON u.id = e.user_id LEFT JOIN users m ON m.id = e.reporting_manager_id
     WHERE e.org_id = $1 AND e.status <> 'exited' AND e.probation_end IS NOT NULL AND e.confirmed_on IS NULL ORDER BY e.probation_end`, [orgId]);
  const notice = await query(`SELECT e.*, u.full_name FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status <> 'exited' AND e.resign_status IN ('submitted','accepted') ORDER BY e.last_day_planned`, [orgId]);
  const exits = await query(`SELECT e.user_id, u.full_name, DATE_FORMAT(e.exit_date, '%Y-%m-%d') AS exit_date, s.status AS settlement_status, s.net_paise FROM hr_employees e JOIN users u ON u.id = e.user_id
     LEFT JOIN hr_settlements s ON s.org_id = e.org_id AND s.user_id = e.user_id WHERE e.org_id = $1 AND e.status = 'exited' AND e.exit_date >= $2 AND (s.id IS NULL OR s.status <> 'paid') ORDER BY e.exit_date`, [orgId, addDays(d, -60)]);
  const held = await query(`SELECT assigned_to, COUNT(*) AS n FROM hr_assets WHERE org_id = $1 AND status = 'issued' GROUP BY assigned_to`, [orgId]); const heldBy = new Map(held.map((h: any) => [h.assigned_to, Number(h.n)]));
  const daysTo = (x: string) => Math.round((new Date(x).getTime() - new Date(d).getTime()) / 86400_000);
  ok(res, {
    today: d, settings: { notice_days: s.notice_days, probation_notice_days: s.probation_notice_days, settle_within_days: s.settle_within_days },
    probation: prob.map((p: any) => ({ ...p, days_left: daysTo(p.probation_end), due: daysTo(p.probation_end) <= 15 })),
    notice: notice.map((e: any) => ({ user_id: e.user_id, full_name: e.full_name, resign_status: e.resign_status, resigned_on: ymdOf(e.resigned_on), reason: e.resign_reason, notice_days: noticeOf(e, s, ymdOf(e.resigned_on) ?? d),
      last_day: ymdOf(e.last_day_planned), days_left: e.last_day_planned ? daysTo(ymdOf(e.last_day_planned)!) : null, notice_waived: !!e.notice_waived, assets_held: heldBy.get(e.user_id) ?? 0 })),
    settlements: exits.map((x: any) => { const by = settleBy(x.exit_date, s.settle_within_days, hol); return { user_id: x.user_id, full_name: x.full_name, exit_date: x.exit_date, settle_by: by, days_left: daysTo(by), overdue: d > by,
      status: x.settlement_status ?? 'not_started', net: rs(x.net_paise), assets_held: heldBy.get(x.user_id) ?? 0 }; }),
  });
}));
lifeRouter.post('/employees/:userId/probation', manage, wrap(async (req, res) => {
  const b = parse(z.object({ action: z.enum(['set', 'extend', 'confirm']), probation_end: date.optional(), confirmed_on: date.optional(), reason: z.string().trim().max(300).nullish(), letter: z.boolean().default(false) }), req.body);
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId)); if (e.status === 'exited') throw badRequest(`${e.full_name} has left.`);
  let letterId: string | null = null; let note: string | null = null;
  if (b.action === 'confirm') {
    if (e.confirmed_on) throw conflict('Already confirmed.', 'CONFIRMED');
    const on = b.confirmed_on ?? await today(orgId);
    await exec(`UPDATE hr_employees SET confirmed_on = $3 WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id, on]);
    await act(orgId, e.user_id, me(req), 'probation_confirmed', `Confirmed from ${on}`);
    await tell(orgId, [e.user_id], 'Your probation is complete', `You are confirmed from ${on}. Congratulations!`, '/hrms/me');
    if (b.letter) {
      await ensureTemplates(orgId); await ensureConfirmationTemplate(orgId);
      const t = await queryOne(`SELECT id, name, body, needs_signature FROM hr_letter_templates WHERE org_id = $1 AND kind = 'confirmation' AND active = TRUE ORDER BY created_at LIMIT 1`, [orgId]);
      const f = t ? fill(t.body, { ...(await letterValues(orgId, { user_id: e.user_id })), confirmed_on: fmtDate(on) }) : null;
      if (t && f && !f.missing.length) letterId = (await issueLetter(req, orgId, { kind: 'confirmation', title: t.name, text: f.text, template_id: t.id, needs_signature: !!t.needs_signature, user_id: e.user_id, candidate_id: null })).id;
      else note = f?.missing.length ? `No letter: fill ${f.missing.join(', ')} on the profile, then issue it from Letters.` : 'No active confirmation letter template.';
    }
  } else {
    if (!b.probation_end) throw badRequest('Pick the probation end date.');
    if (b.action === 'extend' && !b.reason) throw badRequest('Give a reason for extending the probation.');
    if (e.join_date && b.probation_end < ymdOf(e.join_date)!) throw badRequest('Probation cannot end before the joining date.');
    await exec(`UPDATE hr_employees SET probation_end = $3, confirmed_on = NULL WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id, b.probation_end]);
    await act(orgId, e.user_id, me(req), b.action === 'extend' ? 'probation_extended' : 'probation_set', `Until ${b.probation_end}${b.reason ? `: ${b.reason}` : ''}`);
    if (b.action === 'extend') await tell(orgId, [e.user_id], 'Your probation was extended', `Until ${b.probation_end}.`, '/hrms/me');
  }
  ok(res, { saved: true, letter_id: letterId, note });
}));
async function ensureConfirmationTemplate(orgId: string) {
  if (await queryOne(`SELECT 1 AS x FROM hr_letter_templates WHERE org_id = $1 AND kind = 'confirmation'`, [orgId])) return;
  await exec(`INSERT INTO hr_letter_templates (id, org_id, kind, name, body, needs_signature) VALUES ($1,$2,'confirmation','Confirmation letter',$3,FALSE)`, [newId(), orgId,
    `Dear {{name}},\n\nWe are pleased to confirm your employment as {{designation}} in the {{department}} team at {{company}}, with effect from {{confirmed_on}}, on successful completion of your probation.\n\nYour other terms of employment stay the same. We look forward to your continued contribution.\n\nWith best wishes,\n{{company}}`]);
}
async function resignation(orgId: string, e: any, x: { resigned_on: string; reason: string | null; last_day?: string | null }) {
  const s = await settingsOf(orgId); const days = noticeOf(e, s, x.resigned_on); const planned = x.last_day ?? addDays(x.resigned_on, days);
  if (planned < x.resigned_on) throw badRequest('The last day cannot be before the resignation date.');
  return { days, planned };
}
/** HR records, accepts or withdraws a resignation, sets the last working day, and can waive the remaining notice. */
lifeRouter.post('/employees/:userId/resignation', manage, wrap(async (req, res) => {
  const b = parse(z.object({ action: z.enum(['record', 'accept', 'withdraw']), resigned_on: date.optional(), last_day: date.nullish(), reason: z.string().trim().max(500).nullish(), waive_notice: z.boolean().optional() }), req.body);
  const orgId = orgIdOf(req); const e = await employeeOf(orgId, parse(uuid, req.params.userId)); if (e.status === 'exited') throw badRequest(`${e.full_name} has left.`);
  if (b.action === 'withdraw') {
    if (!e.resign_status || e.resign_status === 'withdrawn') throw conflict('There is no resignation to withdraw.', 'NONE');
    await exec(`UPDATE hr_employees SET resign_status = 'withdrawn', last_day_planned = NULL, notice_waived = FALSE WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id]);
    await act(orgId, e.user_id, me(req), 'resignation_withdrawn', b.reason || null); return ok(res, { saved: true });
  }
  const on = b.resigned_on ?? ymdOf(e.resigned_on) ?? await today(orgId);
  const { planned, days } = await resignation(orgId, e, { resigned_on: on, reason: b.reason ?? e.resign_reason ?? null, last_day: b.last_day ?? (b.action === 'accept' ? ymdOf(e.last_day_planned) : null) });
  const status = b.action === 'accept' ? 'accepted' : (e.resign_status === 'accepted' ? 'accepted' : 'submitted');
  await exec(`UPDATE hr_employees SET resign_status = $3, resigned_on = $4, resign_reason = $5, last_day_planned = $6, notice_waived = $7 WHERE org_id = $1 AND user_id = $2`,
    [orgId, e.user_id, status, on, b.reason ?? e.resign_reason ?? null, planned, b.waive_notice ?? !!e.notice_waived]);
  await act(orgId, e.user_id, me(req), b.action === 'accept' ? 'resignation_accepted' : 'resignation_recorded', `Resigned ${on}; last working day ${planned} (notice ${days} day(s))${b.waive_notice ? ', notice waived' : ''}`);
  if (b.action === 'accept') await tell(orgId, [e.user_id], 'Your resignation is accepted', `Your last working day is ${planned}.`, '/hrms/me');
  ok(res, { saved: true, last_day: planned, notice_days: days });
}));
lifeMe.get('/status', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req)); const s = await settingsOf(orgId); const d = await today(orgId);
  ok(res, { join_date: ymdOf(e.join_date), probation_end: ymdOf(e.probation_end), confirmed_on: ymdOf(e.confirmed_on), notice_days: noticeOf(e, s, d),
    resign_status: e.resign_status, resigned_on: ymdOf(e.resigned_on), last_day: ymdOf(e.last_day_planned), reason: e.resign_reason });
}));
lifeMe.post('/resign', limit('hr request', 5), wrap(async (req, res) => {
  const b = parse(z.object({ reason: z.string().trim().min(3, 'Give a short reason.').max(500), last_day: date.nullish() }), req.body);
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req));
  if (e.resign_status === 'submitted' || e.resign_status === 'accepted') throw conflict('Your resignation is already with HR.', 'DUPLICATE');
  const d = await today(orgId); const { planned, days } = await resignation(orgId, e, { resigned_on: d, reason: b.reason });
  await exec(`UPDATE hr_employees SET resign_status = 'submitted', resigned_on = $3, resign_reason = $4, last_day_planned = $5, notice_waived = FALSE WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id, d, b.reason, planned]);
  await act(orgId, e.user_id, e.user_id, 'resigned', `Notice ${days} day(s); last working day ${planned}${b.last_day && b.last_day !== planned ? ` (asked for ${b.last_day})` : ''}`);
  await tell(orgId, [...await hrPeople(orgId), ...(e.reporting_manager_id ? [e.reporting_manager_id] : [])].filter((u) => u !== e.user_id), `${e.full_name} has resigned`,
    `Last working day ${planned} after a ${days}-day notice${b.last_day && b.last_day !== planned ? `; they asked for ${b.last_day}` : ''}.`, '/hrms/lifecycle');
  ok(res, { saved: true, last_day: planned, notice_days: days }, undefined, 201);
}));
lifeMe.post('/resign/withdraw', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req));
  if (e.resign_status !== 'submitted') throw conflict(e.resign_status === 'accepted' ? 'HR has accepted your resignation. Talk to HR to withdraw it.' : 'There is no resignation to withdraw.', 'NOT_SUBMITTED');
  await exec(`UPDATE hr_employees SET resign_status = 'withdrawn', last_day_planned = NULL WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id]);
  await act(orgId, e.user_id, e.user_id, 'resignation_withdrawn', null);
  await tell(orgId, await hrPeople(orgId), `${e.full_name} withdrew their resignation`, null, '/hrms/lifecycle');
  ok(res, { saved: true });
}));
/** Notice-period recovery to suggest in the settlement: gross per day × the days of notice not served (unless waived). */
export function noticeShortfall(e: any, exit: string) {
  if (!e.last_day_planned || e.notice_waived || e.resign_status === 'withdrawn') return { days: 0, paise: 0 };
  const planned = ymdOf(e.last_day_planned)!; if (exit >= planned) return { days: 0, paise: 0 };
  const days = Math.round((new Date(planned).getTime() - new Date(exit).getTime()) / 86400_000);
  const gross = Number(e.basic_paise ?? 0) + Number(e.hra_paise ?? 0) + Number(e.allowances_paise ?? 0);
  return { days, paise: Math.round(gross / 30 * days) };
}

// ------------------------------------------------------------------ reminders (hourly; each one goes once)
const seen = (e: any, key: string) => String(e.lifecycle_reminded ?? '').split('|').includes(key);
const remember = (e: any, key: string) => [...String(e.lifecycle_reminded ?? '').split('|').filter(Boolean), key].slice(-3).join('|').slice(-60);
export async function runLifecycleOnce(orgFilter?: string) {
  const orgs = orgFilter ? [{ org_id: orgFilter }] : await query(`SELECT DISTINCT org_id FROM hr_employees`);
  let sent = 0;
  for (const { org_id: orgId } of orgs) {
    await applyDueRevisions(orgId, null).catch((err) => logger.warn({ err, orgId }, 'salary revisions failed'));
    const d = await today(orgId); const s = await settingsOf(orgId); const hr = await hrPeople(orgId);
    const mark = async (e: any, key: string) => { await exec(`UPDATE hr_employees SET lifecycle_reminded = $3 WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id, remember(e, key)]); e.lifecycle_reminded = remember(e, key); sent++; };
    const probs = await query(`SELECT e.user_id, e.reporting_manager_id, e.lifecycle_reminded, u.full_name, DATE_FORMAT(e.probation_end, '%Y-%m-%d') AS pe FROM hr_employees e JOIN users u ON u.id = e.user_id
       WHERE e.org_id = $1 AND e.status <> 'exited' AND e.confirmed_on IS NULL AND e.probation_end IS NOT NULL AND e.probation_end <= $2`, [orgId, addDays(d, 7)]);
    for (const e of probs) {
      const key = `p${e.pe}`; if (seen(e, key)) continue;
      await tell(orgId, [...hr, ...(e.reporting_manager_id ? [e.reporting_manager_id] : [])].filter((u) => u !== e.user_id), `${e.full_name}: probation ${e.pe < d ? `ended on ${e.pe}` : `ends on ${e.pe}`}`, 'Confirm it or extend it.', '/hrms/lifecycle');
      await mark(e, key);
    }
    const leaving = await query(`SELECT e.user_id, e.lifecycle_reminded, u.full_name, DATE_FORMAT(e.last_day_planned, '%Y-%m-%d') AS ld FROM hr_employees e JOIN users u ON u.id = e.user_id
       WHERE e.org_id = $1 AND e.status <> 'exited' AND e.resign_status IN ('submitted','accepted') AND e.last_day_planned <= $2`, [orgId, addDays(d, 3)]);
    for (const e of leaving) {
      const key = `n${e.ld}`; if (seen(e, key)) continue;
      const assets = await assetsHeld(orgId, e.user_id);
      await tell(orgId, hr, `${e.full_name}: last working day ${e.ld}`, `Mark the exit and prepare the final settlement${assets.length ? `; ${assets.length} company asset(s) to collect` : ''}.`, '/hrms/lifecycle');
      await mark(e, key);
    }
    const hol = await holidaysAfter(orgId, addDays(d, -30)); const payers = [...new Set([...hr, ...await confirmers(orgId)])];
    const exits = await query(`SELECT e.user_id, e.lifecycle_reminded, u.full_name, DATE_FORMAT(e.exit_date, '%Y-%m-%d') AS ed FROM hr_employees e JOIN users u ON u.id = e.user_id
       LEFT JOIN hr_settlements st ON st.org_id = e.org_id AND st.user_id = e.user_id WHERE e.org_id = $1 AND e.status = 'exited' AND e.exit_date >= $2 AND (st.id IS NULL OR st.status <> 'paid')`, [orgId, addDays(d, -30)]);
    for (const e of exits) {
      const by = settleBy(e.ed, s.settle_within_days, hol); if (d < addDays(by, -1)) continue;
      const key = `s${d > by ? 'late' : 'due'}${e.ed}`; if (seen(e, key)) continue;
      await tell(orgId, payers, d > by ? `Final settlement overdue: ${e.full_name}` : `Final settlement due by ${by}: ${e.full_name}`,
        `Your rule (HR → Probation, notice & exits → Rules) is to pay it within ${s.settle_within_days} working day(s) of the last day (${e.ed}).`, '/hrms/money');
      await exec(`UPDATE hr_settlements SET deadline_alerted = TRUE WHERE org_id = $1 AND user_id = $2`, [orgId, e.user_id]);
      await mark(e, key);
    }
  }
  return { sent };
}
let timer: NodeJS.Timeout | null = null;
export function startLifecycleWorker() {
  if (timer) return; let busy = false;
  const run = () => { if (busy) return; busy = true; Promise.all([runLifecycleOnce(), import('./talent.js').then((m) => m.rollPulsesOnce())]).catch((e) => logger.warn({ err: e }, 'HR lifecycle reminders failed')).finally(() => { busy = false; }); };
  timer = setInterval(run, 60 * 60_000); timer.unref?.(); setTimeout(run, 45_000).unref?.();
}
