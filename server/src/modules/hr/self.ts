import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { bytesOf, inspectFile, placeBytes, sanitizeName, sha256 } from '../files/store.js';
import { DOC_TYPES, LEAVE_LABEL, LEAVE_TYPES, act, hrPeople, mask, selfOf, settingsOf, tell, today, tzOf } from './common.js';
import { placeCheck } from './places.js';
import { balances, compOffLeft, leaveDays, monthView, returnCompOff, wallet } from './logic.js';

/**
 * Phase 56: HRMS SJ for every staff member (permission hr:self): check in and out at the office or from home, ask for WFH or a correction,
 * apply for leave, request letters, keep documents, work on tasks and log time, read announcements, see payslips, and recognise colleagues.
 * Mounted at /api/hr/me. Nobody can see another employee's data here.
 */
export const selfRouter = Router();
selfRouter.use(requireOrg, requirePerm('hr:self'));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour).');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const me = (req: Request) => req.user!.id;

// ------------------------------------------------------------------ profile and home
selfRouter.get('/', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await queryOne(`SELECT e.*, u.full_name, u.email, m.full_name AS manager_name FROM hr_employees e JOIN users u ON u.id = e.user_id LEFT JOIN users m ON m.id = e.reporting_manager_id
     WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, me(req)]);
  const s = await settingsOf(orgId);
  if (!e) return ok(res, { employee: null, company: s.company_name });
  ok(res, { employee: { ...shapeEmployee(e), bank_account: mask(e.bank_account_no), bank_ifsc: e.bank_ifsc ?? null, wa_phone: e.wa_phone ?? null, wa_alerts_on: !!e.wa_opt_in_at },
    company: s.company_name, wfh_needs_approval: s.wfh_needs_approval, geofence_mode: s.geofence_mode, wa_alerts_offered: Object.keys(s.wa_alerts).length > 0,
    selfie_check_in: s.selfie_check_in, track_on: !!e.track_on, track_consent: !!e.track_consent_at });
}));
export const shapeEmployee = (e: any, withPay = true) => ({
  user_id: e.user_id, full_name: e.full_name, email: e.email, employee_code: e.employee_code, department: e.department, designation: e.designation,
  join_date: e.join_date, reporting_manager_id: e.reporting_manager_id, manager_name: e.manager_name ?? null, phone: e.phone, address: e.address, emergency_contact: e.emergency_contact,
  status: e.status, exit_date: e.exit_date, shift: { name: e.shift_name, start: String(e.shift_start).slice(0, 5), end: String(e.shift_end).slice(0, 5), grace_minutes: Number(e.grace_minutes), week_offs: String(e.week_offs).split(',').filter(Boolean).map(Number) },
  ...(withPay ? { pay: { basic: Number(e.basic_paise) / 100, hra: Number(e.hra_paise) / 100, allowances: Number(e.allowances_paise) / 100, pf_applicable: !!e.pf_applicable } } : {}),
});
selfRouter.put('/', wrap(async (req, res) => {
  const b = parse(z.object({ phone: z.string().trim().max(20).nullish(), address: z.string().trim().max(400).nullish(), emergency_contact: z.string().trim().max(200).nullish() }), req.body);
  const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  await exec(`UPDATE hr_employees SET phone = $3, address = $4, emergency_contact = $5 WHERE org_id = $1 AND user_id = $2`, [orgId, me(req), b.phone || null, b.address || null, b.emergency_contact || null]);
  await act(orgId, me(req), me(req), 'profile_updated', 'Updated phone, address or emergency contact');
  ok(res, { saved: true });
}));

/** Phase 57: the employee switches HR alerts on WhatsApp on or off themselves (their consent, with the time). */
selfRouter.put('/whatsapp', wrap(async (req, res) => {
  const b = parse(z.object({ on: z.boolean(), phone: z.string().trim().max(20).nullish() }), req.body); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  let phone: string | null = null;
  if (b.on) {
    const digits = String(b.phone ?? '').replace(/[^\d+]/g, ''); phone = /^\+\d{10,15}$/.test(digits) ? digits : /^\d{10}$/.test(digits) ? `+91${digits}` : null;
    if (!phone) throw badRequest('Enter your WhatsApp number (10 digits, or with the country code).');
  }
  await exec(`UPDATE hr_employees SET wa_phone = $3, wa_opt_in_at = ${b.on ? 'NOW(3)' : 'NULL'} WHERE org_id = $1 AND user_id = $2`, [orgId, me(req), phone]);
  await act(orgId, me(req), me(req), b.on ? 'whatsapp_alerts_on' : 'whatsapp_alerts_off', b.on ? `On ${phone!.slice(0, 3)}••••${phone!.slice(-3)}` : null);
  ok(res, { saved: true });
}));
selfRouter.get('/home', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req)); const tz = await tzOf(orgId); const d = await today(orgId); const s = await settingsOf(orgId);
  const open = await query(`SELECT id, kind, check_in_at FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND check_out_at IS NULL ORDER BY check_in_at DESC`, [orgId, me(req)]);
  const todays = await query(`SELECT kind, check_in_at, check_out_at, minutes, source FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND work_date = $3 ORDER BY check_in_at`, [orgId, me(req), d]);
  const mv = await monthView(orgId, e, d.slice(0, 7), tz, d);
  const tasks = await query(`SELECT id, title, due_date, priority, status FROM hr_tasks WHERE org_id = $1 AND user_id = $2 AND status <> 'completed' ORDER BY due_date IS NULL, due_date LIMIT 5`, [orgId, me(req)]);
  const ann = await query(`SELECT id, title, message, priority, tag, created_at FROM hr_announcements WHERE org_id = $1 AND (department IS NULL OR department = $2) ORDER BY created_at DESC LIMIT 3`, [orgId, e.department ?? '']);
  const hols = await query(`SELECT DATE_FORMAT(holiday_on, '%Y-%m-%d') AS date, name, kind FROM hr_holidays WHERE org_id = $1 AND holiday_on >= $2 ORDER BY holiday_on LIMIT 3`, [orgId, d]);
  const wfhOk = !s.wfh_needs_approval || !!(await queryOne(`SELECT 1 AS x FROM hr_requests WHERE org_id = $1 AND user_id = $2 AND kind = 'wfh' AND work_date = $3 AND status = 'approved'`, [orgId, me(req), d]));
  ok(res, { today: d, open, sessions: todays, month: mv.totals, leave: await balances(orgId, me(req), Number(d.slice(0, 4)), s), tasks, announcements: ann, holidays: hols, wfh_allowed_today: wfhOk,
    shift: shapeEmployee(e, false).shift });
}));

// ------------------------------------------------------------------ check in / out
selfRouter.post('/check-in', limit('hr check', 20), wrap(async (req, res) => {
  const b = parse(z.object({ kind: z.enum(['office', 'wfh']).default('office'), lat: z.coerce.number().min(-90).max(90).nullish(), lng: z.coerce.number().min(-180).max(180).nullish(),
    accuracy: z.coerce.number().min(0).max(100000).nullish() }), req.body); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const d = await today(orgId); const s = await settingsOf(orgId);
  if (b.kind === 'wfh' && s.wfh_needs_approval && !(await queryOne(`SELECT 1 AS x FROM hr_requests WHERE org_id = $1 AND user_id = $2 AND kind = 'wfh' AND work_date = $3 AND status = 'approved'`, [orgId, me(req), d])))
    throw conflict('Working from home today needs HR approval first. Send a WFH request.', 'WFH_NOT_APPROVED');
  const open = await queryOne(`SELECT id FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND check_out_at IS NULL`, [orgId, me(req)]);
  if (open) throw conflict('You are already checked in. Check out first.', 'ALREADY_IN');
  const pos = b.lat != null && b.lng != null ? { lat: b.lat, lng: b.lng, accuracy: b.accuracy ?? null } : null;
  const place = b.kind === 'office' ? await placeCheck(orgId, s, pos) : { location_id: null, location_name: null, distance_m: null, inside: null, warning: null };
  const id = newId(); await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at, lat, lng, accuracy_m, location_id, distance_m, note) VALUES ($1,$2,$3,$4,$5,NOW(3),$6,$7,$8,$9,$10,$11)`,
    [id, orgId, me(req), d, b.kind, b.kind === 'office' ? pos?.lat ?? null : null, b.kind === 'office' ? pos?.lng ?? null : null, b.kind === 'office' && pos?.accuracy != null ? Math.round(pos.accuracy) : null,
      place.location_id, place.distance_m, place.warning]);
  await act(orgId, me(req), me(req), 'checked_in', b.kind === 'wfh' ? 'Checked in (work from home)' : `Checked in at ${place.inside ? place.location_name : 'the office'}${place.warning ? ` (${place.warning})` : ''}`);
  ok(res, { ...(await queryOne(`SELECT id, kind, check_in_at FROM hr_attendance WHERE id = $1`, [id])), place }, undefined, 201);
}));
selfRouter.post('/check-out', limit('hr check', 20), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const open = await queryOne(`SELECT id, kind, check_in_at FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND check_out_at IS NULL ORDER BY check_in_at DESC LIMIT 1`, [orgId, me(req)]);
  if (!open) throw conflict('You are not checked in.', 'NOT_IN');
  await exec(`UPDATE hr_attendance SET check_out_at = NOW(3), minutes = GREATEST(TIMESTAMPDIFF(MINUTE, check_in_at, NOW(3)), 0) WHERE id = $1`, [open.id]);
  const r = await queryOne(`SELECT id, kind, check_in_at, check_out_at, minutes FROM hr_attendance WHERE id = $1`, [open.id]);
  await act(orgId, me(req), me(req), 'checked_out', `Checked out after ${Math.floor(r.minutes / 60)}h ${r.minutes % 60}m`);
  const { daySummary } = await import('./field.js');           // Phase 59: the day summary (in the app; WhatsApp only with opt-in)
  const summary = await daySummary(orgId, me(req));
  ok(res, { ...r, summary: summary?.values ?? null });
}));
selfRouter.get('/attendance', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req)); const d = await today(orgId);
  const m = parse(z.object({ month: monthQ.optional() }), req.query).month ?? d.slice(0, 7);
  ok(res, { month: m, ...(await monthView(orgId, e, m, await tzOf(orgId), d)) });
}));

// ------------------------------------------------------------------ WFH requests and corrections
selfRouter.get('/requests', wrap(async (req, res) => ok(res, await query(`SELECT id, kind, DATE_FORMAT(work_date, '%Y-%m-%d') AS work_date, TIME_FORMAT(check_in, '%H:%i') AS check_in, TIME_FORMAT(check_out, '%H:%i') AS check_out, minutes, days, reason, status, decision_note, decided_at, created_at
   FROM hr_requests WHERE org_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 100`, [orgIdOf(req), me(req)]))));
selfRouter.post('/requests', limit('hr request', 20), wrap(async (req, res) => {
  const b = parse(z.object({ kind: z.enum(['wfh', 'regularization', 'comp_off', 'overtime']), work_date: date, check_in: time.nullish(), check_out: time.nullish(),
    minutes: z.coerce.number().int().min(15).max(960).nullish(), days: z.union([z.literal(1), z.literal(0.5)]).nullish(), reason: z.string().trim().min(3, 'Give a short reason.').max(500) }), req.body);
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req)); const d = await today(orgId);
  if (b.kind === 'comp_off' || b.kind === 'overtime') {
    if (b.work_date > d) throw badRequest('Ask for this after the day is worked.');
    const { holidaySet, weekOffs, weekday, toMin } = await import('./common.js');
    const off = weekOffs(e.week_offs).has(weekday(b.work_date)) || (await holidaySet(orgId, b.work_date, b.work_date)).has(b.work_date);
    const worked = Number((await queryOne(`SELECT COALESCE(SUM(minutes),0) AS m FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND work_date = $3 AND check_out_at IS NOT NULL`, [orgId, me(req), b.work_date])).m);
    if (!worked) throw badRequest('There is no finished check-in on that day. Check in and out (or ask for a correction) first.');
    if (b.kind === 'comp_off') {
      if (!off) throw badRequest('Comp-off is for work on a holiday or your week-off.');
      if (!b.days) throw badRequest('Choose a full day or half a day.');
    } else {
      if (!(await settingsOf(orgId)).ot_enabled) throw badRequest('Overtime is not paid in this organization.');
      if (!b.minutes) throw badRequest('Enter the overtime minutes.');
      const shift = Math.max(toMin(String(e.shift_end).slice(0, 5)) - toMin(String(e.shift_start).slice(0, 5)), 0);
      const extra = off ? worked : worked - shift;
      if (b.minutes > extra) throw badRequest(`Your check-ins show ${Math.max(extra, 0)} minute(s) beyond your shift that day.`);
    }
  } else if (b.kind === 'regularization') {
    if (!b.check_in || !b.check_out) throw badRequest('Enter the check-in and check-out times to correct.');
    if (b.check_out <= b.check_in) throw badRequest('Check-out must be after check-in.');
    if (b.work_date > d) throw badRequest('You can correct only today or earlier days.');
    const lim = (await settingsOf(orgId)).regularization_limit;      // Phase 59: corrections allowed per month
    if (lim != null) {
      const used = Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_requests WHERE org_id = $1 AND user_id = $2 AND kind = 'regularization' AND status IN ('pending','approved') AND DATE_FORMAT(work_date, '%Y-%m') = $3`, [orgId, me(req), b.work_date.slice(0, 7)])).n);
      if (used >= lim) throw conflict(`You can ask for ${lim} attendance correction(s) a month, and ${b.work_date.slice(0, 7)} already has ${used}. Speak to HR.`, 'LIMIT');
    }
  } else if (b.work_date < d) throw badRequest('Ask for WFH for today or a later day.');
  if (await queryOne(`SELECT 1 AS x FROM hr_requests WHERE org_id = $1 AND user_id = $2 AND kind = $3 AND work_date = $4 AND status IN ('pending','approved')`, [orgId, me(req), b.kind, b.work_date]))
    throw conflict('You already have a request for that day.', 'DUPLICATE');
  const id = newId();
  await exec(`INSERT INTO hr_requests (id, org_id, user_id, kind, work_date, check_in, check_out, minutes, days, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, orgId, me(req), b.kind, b.work_date, b.kind === 'regularization' ? b.check_in ?? null : null, b.kind === 'regularization' ? b.check_out ?? null : null, b.kind === 'overtime' ? b.minutes : null, b.kind === 'comp_off' ? b.days : null, b.reason]);
  const label = ({ wfh: 'WFH request', regularization: 'Attendance correction', comp_off: 'Comp-off request', overtime: 'Overtime claim' } as const)[b.kind];
  await act(orgId, me(req), me(req), `${b.kind}_requested`, `${label} for ${b.work_date}`);
  await tell(orgId, await hrPeople(orgId), `${label} from ${req.user!.email}`, `${b.work_date}: ${b.reason}`, '/hrms/approvals');
  if (e.reporting_manager_id && e.reporting_manager_id !== me(req) && (await settingsOf(orgId)).manager_approvals)
    await tell(orgId, [e.reporting_manager_id], `${label} from ${e.full_name ?? req.user!.email}`, `${b.work_date}: ${b.reason}`, '/hrms/me/team');
  ok(res, { id }, undefined, 201);
}));
selfRouter.post('/requests/:id/cancel', wrap(async (req, res) => {
  const r: any = await exec(`UPDATE hr_requests SET status = 'cancelled' WHERE id = $1 AND org_id = $2 AND user_id = $3 AND status = 'pending'`, [parse(uuid, req.params.id), orgIdOf(req), me(req)]);
  if (!r.affectedRows) throw notFound('Pending request'); ok(res, { cancelled: true });
}));

// ------------------------------------------------------------------ leave
selfRouter.get('/leaves', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await today(orgId); const s = await settingsOf(orgId);
  const year = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }), req.query).year ?? Number(d.slice(0, 4));
  ok(res, { year, balances: await balances(orgId, me(req), year, s),
    leaves: await query(`SELECT id, leave_type, DATE_FORMAT(from_date, '%Y-%m-%d') AS from_date, DATE_FORMAT(to_date, '%Y-%m-%d') AS to_date, half_day, days, reason, status, decision_note, decided_at, created_at
      FROM hr_leaves WHERE org_id = $1 AND user_id = $2 ORDER BY from_date DESC LIMIT 200`, [orgId, me(req)]) });
}));
export const leaveBody = z.object({ leave_type: z.enum(LEAVE_TYPES), from_date: date, to_date: date, half_day: z.boolean().default(false), reason: z.string().trim().min(3, 'Give a short reason.').max(500) });
selfRouter.post('/leaves/preview', wrap(async (req, res) => {
  const b = parse(leaveBody.partial({ reason: true }), req.body); const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req));
  ok(res, await leaveDays(orgId, e, b.from_date, b.to_date, b.half_day));
}));
selfRouter.post('/leaves', limit('hr leave', 20), wrap(async (req, res) => {
  ok(res, await applyLeave(orgIdOf(req), me(req), parse(leaveBody, req.body)), undefined, 201);
}));
/** Apply for leave (the website and Phase 59 WhatsApp self-service use the same rules). */
export async function applyLeave(orgId: string, userId: string, b: z.infer<typeof leaveBody>) {
  const e = await selfOf(orgId, userId); const s = await settingsOf(orgId);
  if (b.from_date.slice(0, 4) !== b.to_date.slice(0, 4)) throw badRequest('Apply separately for each calendar year.');
  const { days } = await leaveDays(orgId, e, b.from_date, b.to_date, b.half_day);
  if (await queryOne(`SELECT 1 AS x FROM hr_leaves WHERE org_id = $1 AND user_id = $2 AND status IN ('pending','approved') AND from_date <= $4 AND to_date >= $3`, [orgId, userId, b.from_date, b.to_date]))
    throw conflict('You already have leave on some of those dates.', 'OVERLAP');
  if (b.leave_type === 'comp_off') {
    const pend = Number((await queryOne(`SELECT COALESCE(SUM(days),0) AS d FROM hr_leaves WHERE org_id = $1 AND user_id = $2 AND leave_type = 'comp_off' AND status = 'pending'`, [orgId, userId])).d);
    const left = await compOffLeft(orgId, userId);
    if (days > left - pend) throw badRequest(`Not enough comp-off: ${Math.max(left - pend, 0)} day(s) left (counting requests waiting for approval).`);
  } else if (b.leave_type !== 'unpaid') {
    const bal = (await balances(orgId, userId, Number(b.from_date.slice(0, 4)), s)).find((x) => x.leave_type === b.leave_type)!;
    if (days > bal.left - bal.pending) throw badRequest(`Not enough ${LEAVE_LABEL[b.leave_type].toLowerCase()}: ${Math.max(bal.left - bal.pending, 0)} day(s) left (counting requests waiting for approval). Choose unpaid leave for the rest.`);
  }
  const id = newId();
  await exec(`INSERT INTO hr_leaves (id, org_id, user_id, leave_type, from_date, to_date, half_day, days, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, orgId, userId, b.leave_type, b.from_date, b.to_date, b.half_day, days, b.reason]);
  await act(orgId, userId, userId, 'leave_applied', `${LEAVE_LABEL[b.leave_type]}: ${b.from_date}${b.to_date !== b.from_date ? ` to ${b.to_date}` : ''} (${days} day${days === 1 ? '' : 's'})`);
  await tell(orgId, [...(await hrPeople(orgId)), ...(e.reporting_manager_id ? [e.reporting_manager_id] : [])].filter((u) => u !== userId),
    `Leave request: ${e.full_name}`, `${LEAVE_LABEL[b.leave_type]}, ${b.from_date} to ${b.to_date} (${days} day(s)): ${b.reason}`, '/hrms/approvals');
  return { id, days };
}
/** Cancel a pending leave, or an approved one that has not started yet (the days go back to the balance). */
selfRouter.post('/leaves/:id/cancel', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await today(orgId);
  await tx(async (db) => {
    const l = await queryOne(`SELECT * FROM hr_leaves WHERE id = $1 AND org_id = $2 AND user_id = $3 FOR UPDATE`, [parse(uuid, req.params.id), orgId, me(req)], db);
    if (!l) throw notFound('Leave');
    const from = String(l.from_date instanceof Date ? l.from_date.toISOString() : l.from_date).slice(0, 10);
    if (l.status === 'approved' && from <= d) throw conflict('This leave has started. Ask HR to change it.', 'STARTED');
    if (!['pending', 'approved'].includes(l.status)) throw conflict('Only pending or upcoming approved leave can be cancelled.', 'NOT_CANCELLABLE');
    if (l.status === 'approved' && l.leave_type === 'comp_off') await returnCompOff(l.id, db);
    else if (l.status === 'approved' && l.leave_type !== 'unpaid')
      await exec(`UPDATE hr_leave_balances SET used = GREATEST(used - $5, 0) WHERE org_id = $1 AND user_id = $2 AND year = $3 AND leave_type = $4`, [orgId, me(req), Number(from.slice(0, 4)), l.leave_type, l.days], db);
    await exec(`UPDATE hr_leaves SET status = 'cancelled' WHERE id = $1`, [l.id], db);
    await act(orgId, me(req), me(req), 'leave_cancelled', `${LEAVE_LABEL[l.leave_type as keyof typeof LEAVE_LABEL]} from ${from} cancelled`, db);
  });
  ok(res, { cancelled: true });
}));

// ------------------------------------------------------------------ documents
selfRouter.get('/documents', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, {
    types: DOC_TYPES,
    requests: await query(`SELECT r.id, r.doc_type, r.reason, r.status, r.decision_note, r.decided_at, r.created_at, r.file_id, f.original_name AS file_name FROM hr_doc_requests r LEFT JOIN files f ON f.id = r.file_id
      WHERE r.org_id = $1 AND r.user_id = $2 ORDER BY r.created_at DESC`, [orgId, me(req)]),
    uploads: await docsOf(orgId, me(req)),
  });
}));
export const docsOf = (orgId: string, userId: string) => query(`SELECT d.id, d.category, d.is_compliance, DATE_FORMAT(d.expires_on, '%Y-%m-%d') AS expires_on, d.created_at, d.file_id, f.original_name AS name, f.size_bytes AS size, u.full_name AS uploaded_by_name, d.uploaded_by
   FROM hr_documents d JOIN files f ON f.id = d.file_id LEFT JOIN users u ON u.id = d.uploaded_by WHERE d.org_id = $1 AND d.user_id = $2 AND f.deleted_at IS NULL ORDER BY d.created_at DESC`, [orgId, userId]);
selfRouter.post('/doc-requests', limit('hr request', 20), wrap(async (req, res) => {
  const b = parse(z.object({ doc_type: z.enum(DOC_TYPES), reason: z.string().trim().max(500).nullish() }), req.body); const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req));
  if (await queryOne(`SELECT 1 AS x FROM hr_doc_requests WHERE org_id = $1 AND user_id = $2 AND doc_type = $3 AND status IN ('pending','approved')`, [orgId, me(req), b.doc_type]))
    throw conflict('You already asked for this document. HR will reply.', 'DUPLICATE');
  const id = newId(); await exec(`INSERT INTO hr_doc_requests (id, org_id, user_id, doc_type, reason) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, me(req), b.doc_type, b.reason || null]);
  await act(orgId, me(req), me(req), 'document_requested', b.doc_type);
  await tell(orgId, await hrPeople(orgId), `Document request: ${e.full_name}`, b.doc_type, '/hrms/approvals');
  ok(res, { id }, undefined, 201);
}));

/** Store an uploaded HR file (raw body; type checked from the content). Used by the employee and by HR. */
export async function storeHrFile(req: Request, ownerUserId: string) {
  const name = sanitizeName(String(req.query.name ?? '')); const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) throw badRequest('Send the file bytes as the request body.');
  const info = inspectFile(name, buf); const id = newId(); const orgId = orgIdOf(req);
  const at = await placeBytes(orgId, 'files', id, buf, info.mime);
  await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key, owner_type, owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'hr_document',$11)`,
    [id, orgId, req.user!.id, name, info.mime, buf.length, sha256(buf), at.data, at.storage, at.storage_key, ownerUserId]);
  await audit({ orgId, actor: req.user, action: 'hr.file_uploaded', entityType: 'file', entityId: id, next: { name, size: buf.length, for: ownerUserId }, req });
  return { id, name };
}
export const uploadMeta = z.object({ name: z.string().min(1).max(200), category: z.string().trim().min(2).max(40).default('Other'), expires_on: date.optional(), compliance: z.enum(['0', '1']).optional() });
selfRouter.post('/documents', limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  const q = parse(uploadMeta, req.query); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const f = await storeHrFile(req, me(req)); const id = newId();
  await exec(`INSERT INTO hr_documents (id, org_id, user_id, category, file_id, uploaded_by, expires_on, is_compliance) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, orgId, me(req), q.category, f.id, me(req), q.expires_on ?? null, q.compliance === '1' || !!q.expires_on]);
  await act(orgId, me(req), me(req), 'document_uploaded', `${q.category}: ${f.name}`);
  ok(res, { id, file_id: f.id, name: f.name }, undefined, 201);
}));
selfRouter.delete('/documents/:id', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = await queryOne(`SELECT id, file_id, uploaded_by FROM hr_documents WHERE id = $1 AND org_id = $2 AND user_id = $3`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!d) throw notFound('Document'); if (d.uploaded_by !== me(req)) throw forbidden('HR added this document. Ask HR to remove it.');
  await exec(`DELETE FROM hr_documents WHERE id = $1`, [d.id]); await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1`, [d.file_id]);
  await act(orgId, me(req), me(req), 'document_removed', null); ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ tasks and time
selfRouter.get('/tasks', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, { tasks: await query(`SELECT t.id, t.title, t.detail, DATE_FORMAT(t.due_date, '%Y-%m-%d') AS due_date, t.priority, t.status, t.completed_at, t.created_at, u.full_name AS assigned_by_name,
      (SELECT COALESCE(SUM(minutes),0) FROM hr_time_logs l WHERE l.task_id = t.id) AS minutes_logged
      FROM hr_tasks t LEFT JOIN users u ON u.id = t.assigned_by WHERE t.org_id = $1 AND t.user_id = $2 ORDER BY t.status = 'completed', t.due_date IS NULL, t.due_date LIMIT 300`, [orgId, me(req)]),
    logs: await query(`SELECT l.id, l.task_id, t.title AS task_title, DATE_FORMAT(l.work_date, '%Y-%m-%d') AS work_date, l.minutes, l.note FROM hr_time_logs l LEFT JOIN hr_tasks t ON t.id = l.task_id
      WHERE l.org_id = $1 AND l.user_id = $2 ORDER BY l.work_date DESC, l.created_at DESC LIMIT 200`, [orgId, me(req)]) });
}));
selfRouter.post('/tasks', wrap(async (req, res) => {
  const b = parse(z.object({ title: z.string().trim().min(2).max(200), detail: z.string().trim().max(1000).nullish(), due_date: date.nullish(), priority: z.enum(['low', 'medium', 'high']).default('medium') }), req.body);
  const orgId = orgIdOf(req); await selfOf(orgId, me(req)); const id = newId();
  await exec(`INSERT INTO hr_tasks (id, org_id, user_id, title, detail, due_date, priority) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, me(req), b.title, b.detail || null, b.due_date ?? null, b.priority]);
  await act(orgId, me(req), me(req), 'task_added', b.title); ok(res, { id }, undefined, 201);
}));
selfRouter.patch('/tasks/:id', wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['pending', 'in_progress', 'completed']) }), req.body); const orgId = orgIdOf(req);
  const t = await queryOne(`SELECT id, title FROM hr_tasks WHERE id = $1 AND org_id = $2 AND user_id = $3`, [parse(uuid, req.params.id), orgId, me(req)]); if (!t) throw notFound('Task');
  await exec(`UPDATE hr_tasks SET status = $2, completed_at = IF($2 = 'completed', NOW(3), NULL) WHERE id = $1`, [t.id, b.status]);
  await act(orgId, me(req), me(req), 'task_status', `${t.title}: ${b.status.replace('_', ' ')}`); ok(res, { saved: true });
}));
selfRouter.post('/time-logs', wrap(async (req, res) => {
  const b = parse(z.object({ task_id: uuid.nullish(), work_date: date, minutes: z.coerce.number().int().min(1).max(1440), note: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req); await selfOf(orgId, me(req)); if (b.work_date > await today(orgId)) throw badRequest('You can log time only for today or earlier.');
  if (b.task_id && !(await queryOne(`SELECT 1 AS x FROM hr_tasks WHERE id = $1 AND org_id = $2 AND user_id = $3`, [b.task_id, orgId, me(req)]))) throw notFound('Task');
  const id = newId(); await exec(`INSERT INTO hr_time_logs (id, org_id, user_id, task_id, work_date, minutes, note) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, me(req), b.task_id ?? null, b.work_date, b.minutes, b.note || null]);
  await act(orgId, me(req), me(req), 'time_logged', `${b.minutes} min on ${b.work_date}`); ok(res, { id }, undefined, 201);
}));
selfRouter.delete('/time-logs/:id', wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM hr_time_logs WHERE id = $1 AND org_id = $2 AND user_id = $3`, [parse(uuid, req.params.id), orgIdOf(req), me(req)]);
  if (!r.affectedRows) throw notFound('Time entry'); ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ announcements, holidays, payslips, insights
selfRouter.get('/announcements', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await queryOne(`SELECT department FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, me(req)]);
  ok(res, await query(`SELECT a.id, a.title, a.message, a.department, a.priority, a.tag, a.created_at, u.full_name AS posted_by_name FROM hr_announcements a LEFT JOIN users u ON u.id = a.posted_by
    WHERE a.org_id = $1 AND (a.department IS NULL OR a.department = $2) ORDER BY a.created_at DESC LIMIT 100`, [orgId, e?.department ?? '']));
}));
selfRouter.get('/holidays', wrap(async (req, res) => {
  const y = parse(z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }), req.query).year ?? Number((await today(orgIdOf(req))).slice(0, 4));
  ok(res, await query(`SELECT id, DATE_FORMAT(holiday_on, '%Y-%m-%d') AS date, name, kind FROM hr_holidays WHERE org_id = $1 AND YEAR(holiday_on) = $2 ORDER BY holiday_on`, [orgIdOf(req), y]));
}));
selfRouter.get('/payslips', wrap(async (req, res) => ok(res, await query(`SELECT id, pay_month, gross_paise / 100 AS gross, net_paise / 100 AS net, paid_at FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND status = 'paid' ORDER BY pay_month DESC`, [orgIdOf(req), me(req)]))));
selfRouter.get('/payslips/:month', wrap(async (req, res) => {
  const m = parse(monthQ, req.params.month); const orgId = orgIdOf(req);
  const p = await queryOne(`SELECT * FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND pay_month = $3 AND status = 'paid'`, [orgId, me(req), m]);
  if (!p) throw notFound('Payslip for that month (it appears once the salary is marked paid)');
  ok(res, await payslipOf(orgId, p));
}));
export async function payslipOf(orgId: string, p: any) {
  const e = await queryOne(`SELECT e.employee_code, e.department, e.designation, DATE_FORMAT(e.join_date, '%Y-%m-%d') AS join_date, u.full_name, u.email FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, p.user_id]);
  const s = await settingsOf(orgId); const org = await queryOne(`SELECT name FROM organizations WHERE id = $1`, [orgId]);
  const r = (k: string) => Number(p[k]) / 100;
  return { company: s.company_name || org?.name, company_address: s.company_address, month: p.pay_month, employee: e,
    earnings: { basic: r('basic_paise'), hra: r('hra_paise'), allowances: r('allowances_paise'), gross: r('gross_paise'), overtime: r('ot_paise'), overtime_minutes: Number(p.ot_minutes ?? 0), reimbursement: r('reimbursement_paise'), bonus: r('bonus_paise') },
    deductions: { pf: r('pf_paise'), tds: r('tds_paise'), loss_of_pay: r('lop_paise'), pt: r('pt_paise'), esi: r('esi_paise'), lwf: r('lwf_paise'), advance: r('advance_paise'), other: r('other_deduction_paise') },
    employer: { esi: r('esi_employer_paise'), lwf: r('lwf_employer_paise') }, payslip_file_id: p.payslip_file_id ?? null, id: p.id,
    days: { working: Number(p.working_days), present: Number(p.present_days), paid_leave: Number(p.paid_leave_days), loss_of_pay: Number(p.lop_days) },
    net: r('net_paise'), status: p.status, paid_at: p.paid_at, payment_ref: p.payment_ref, note: p.note };
}
selfRouter.get('/insights', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await selfOf(orgId, me(req)); const tz = await tzOf(orgId); const d = await today(orgId);
  const months: any[] = [];
  for (let i = 5; i >= 0; i--) { const dt = new Date(`${d.slice(0, 7)}-01T00:00:00Z`); dt.setUTCMonth(dt.getUTCMonth() - i); const m = dt.toISOString().slice(0, 7); months.push({ month: m, ...(await monthView(orgId, e, m, tz, d)).totals }); }
  const t = await queryOne(`SELECT COUNT(*) AS total, SUM(status = 'completed') AS done FROM hr_tasks WHERE org_id = $1 AND user_id = $2 AND created_at >= NOW() - INTERVAL 30 DAY`, [orgId, me(req)]);
  const lv = await query(`SELECT status, COUNT(*) AS n FROM hr_leaves WHERE org_id = $1 AND user_id = $2 GROUP BY status`, [orgId, me(req)]);
  ok(res, { months, tasks: { total: Number(t.total), completed: Number(t.done ?? 0) }, leaves: lv });
}));

// ------------------------------------------------------------------ recognition
selfRouter.get('/recognition', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId); const d = await today(orgId);
  const w = await wallet(orgId, me(req), d.slice(0, 7), s);
  ok(res, {
    wallet: w, approval_over: s.recognition_approval_over,
    colleagues: await query(`SELECT e.user_id, u.full_name, e.department FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status = 'active' AND e.user_id <> $2 ORDER BY u.full_name`, [orgId, me(req)]),
    received: await query(`SELECT r.id, r.reason, r.value_tag, r.points, r.status, r.created_at, IF(r.auto_kind IS NULL, u.full_name, 'Automatic milestone') AS sender_name FROM hr_recognitions r JOIN users u ON u.id = r.sender_id WHERE r.org_id = $1 AND r.receiver_id = $2 ORDER BY r.created_at DESC LIMIT 50`, [orgId, me(req)]),
    sent: await query(`SELECT r.id, r.reason, r.value_tag, r.points, r.status, r.created_at, u.full_name AS receiver_name FROM hr_recognitions r JOIN users u ON u.id = r.receiver_id WHERE r.org_id = $1 AND r.sender_id = $2 ORDER BY r.created_at DESC LIMIT 50`, [orgId, me(req)]),
    feed: await query(`SELECT r.id, r.reason, r.value_tag, r.points, r.created_at, IF(r.auto_kind IS NULL, s.full_name, 'Automatic milestone') AS sender_name, v.full_name AS receiver_name FROM hr_recognitions r JOIN users s ON s.id = r.sender_id JOIN users v ON v.id = r.receiver_id
      WHERE r.org_id = $1 AND r.status = 'approved' ORDER BY r.created_at DESC LIMIT 30`, [orgId]),
    leaderboard: await leaderboard(orgId),
    rewards: await query(`SELECT id, name, description, point_cost FROM hr_rewards WHERE org_id = $1 AND active = 1 ORDER BY point_cost`, [orgId]),
    redemptions: await query(`SELECT d.id, w.name AS reward_name, d.points_used, d.status, d.created_at FROM hr_redemptions d JOIN hr_rewards w ON w.id = d.reward_id WHERE d.org_id = $1 AND d.user_id = $2 ORDER BY d.created_at DESC`, [orgId, me(req)]),
  });
}));
export const leaderboard = (orgId: string) => query(`SELECT u.id AS user_id, u.full_name, SUM(r.points) AS points, COUNT(*) AS count FROM hr_recognitions r JOIN users u ON u.id = r.receiver_id
   WHERE r.org_id = $1 AND r.status = 'approved' GROUP BY u.id, u.full_name ORDER BY points DESC LIMIT 10`, [orgId]);
selfRouter.post('/recognition', limit('hr recognition', 10), wrap(async (req, res) => {
  const b = parse(z.object({ receiver_id: uuid, reason: z.string().trim().min(5, 'Say what they did.').max(500), value_tag: z.string().trim().max(40).nullish(), points: z.coerce.number().int().min(1).max(1000) }), req.body);
  const orgId = orgIdOf(req); const sender = await selfOf(orgId, me(req)); const s = await settingsOf(orgId); const d = await today(orgId);
  if (b.receiver_id === me(req)) throw badRequest('You cannot recognise yourself.');
  const rcv = await queryOne(`SELECT e.user_id, u.full_name FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2 AND e.status = 'active'`, [orgId, b.receiver_id]);
  if (!rcv) throw notFound('Colleague');
  const status = b.points > s.recognition_approval_over ? 'pending' : 'approved'; const id = newId();
  await tx(async (db) => {
    const w = await wallet(orgId, me(req), d.slice(0, 7), s, db);
    await queryOne(`SELECT allowance_left FROM hr_wallets WHERE org_id = $1 AND user_id = $2 FOR UPDATE`, [orgId, me(req)], db);
    if (await queryOne(`SELECT 1 AS x FROM hr_recognitions WHERE org_id = $1 AND sender_id = $2 AND receiver_id = $3 AND status <> 'rejected' AND created_at >= NOW() - INTERVAL 7 DAY`, [orgId, me(req), b.receiver_id], db))
      throw conflict('You can recognise the same colleague once every 7 days.', 'TOO_SOON');
    if (b.points > w.allowance_left) throw badRequest(`You have ${w.allowance_left} points left to give this month.`);
    await wallet(orgId, b.receiver_id, d.slice(0, 7), s, db);
    await exec(`UPDATE hr_wallets SET allowance_left = allowance_left - $3 WHERE org_id = $1 AND user_id = $2`, [orgId, me(req), b.points], db);   // reserved now, returned if HR rejects
    await exec(`INSERT INTO hr_recognitions (id, org_id, sender_id, receiver_id, reason, value_tag, points, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, orgId, me(req), b.receiver_id, b.reason, b.value_tag || null, b.points, status], db);
    if (status === 'approved') await exec(`UPDATE hr_wallets SET balance = balance + $3 WHERE org_id = $1 AND user_id = $2`, [orgId, b.receiver_id, b.points], db);
    await act(orgId, b.receiver_id, me(req), 'recognised', `${b.points} points from ${sender.full_name}: ${b.reason}${status === 'pending' ? ' (waiting for HR)' : ''}`, db);
  });
  if (status === 'approved') await tell(orgId, [b.receiver_id], `${sender.full_name} recognised you (+${b.points} points)`, b.reason, '/hrms/recognition');
  else await tell(orgId, await hrPeople(orgId), `Recognition to approve: ${sender.full_name} → ${rcv.full_name}`, `${b.points} points: ${b.reason}`, '/hrms/recognition');
  ok(res, { id, status }, undefined, 201);
}));
selfRouter.post('/redeem', limit('hr recognition', 10), wrap(async (req, res) => {
  const b = parse(z.object({ reward_id: uuid }), req.body); const orgId = orgIdOf(req); await selfOf(orgId, me(req)); const s = await settingsOf(orgId); const d = await today(orgId);
  const rw = await queryOne(`SELECT id, name, point_cost FROM hr_rewards WHERE id = $1 AND org_id = $2 AND active = 1`, [b.reward_id, orgId]); if (!rw) throw notFound('Reward');
  const id = newId();
  await tx(async (db) => {
    await wallet(orgId, me(req), d.slice(0, 7), s, db);
    const w = await queryOne(`SELECT balance FROM hr_wallets WHERE org_id = $1 AND user_id = $2 FOR UPDATE`, [orgId, me(req)], db);
    if (Number(w.balance) < rw.point_cost) throw badRequest(`This reward needs ${rw.point_cost} points; you have ${w.balance}.`);
    await exec(`UPDATE hr_wallets SET balance = balance - $3 WHERE org_id = $1 AND user_id = $2`, [orgId, me(req), rw.point_cost], db);
    await exec(`INSERT INTO hr_redemptions (id, org_id, user_id, reward_id, points_used) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, me(req), rw.id, rw.point_cost], db);
    await act(orgId, me(req), me(req), 'reward_redeemed', `${rw.name} (${rw.point_cost} points)`, db);
  });
  await tell(orgId, await hrPeople(orgId), 'Reward to hand over', `${req.user!.email}: ${rw.name}`, '/hrms/recognition');
  ok(res, { id }, undefined, 201);
}));

// ------------------------------------------------------------------ files: the employee's own, or anyone's for HR
export const hrFileRouter = Router();
hrFileRouter.use(requireOrg);
const fileAccess = requireAnyPerm('hr:self', 'hr:read');
hrFileRouter.get('/:id', fileAccess, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const f = await queryOne(`SELECT id, owner_id, original_name, mime_type, data, storage_key FROM files WHERE id = $1 AND org_id = $2 AND owner_type = 'hr_document' AND deleted_at IS NULL`, [parse(uuid, req.params.id), orgId]);
  if (!f) throw notFound('File');
  const u = req.user!; const isHr = u.isSuperAdmin || u.permissions.has('hr:read');
  if (!isHr && f.owner_id !== u.id) throw forbidden('This file belongs to another employee.');
  const buf = await bytesOf(f); if (!buf) throw notFound('File content');
  res.setHeader('Content-Type', f.mime_type); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(f.original_name)}"`); res.send(buf);
}));
