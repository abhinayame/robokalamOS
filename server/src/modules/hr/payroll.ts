import { Router } from 'express';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { toPaise } from '../fees/money.js';
import { act, esiPaise, hrPeople, lwfFor, pfPaise, ptFor, settingsOf, tell, toMin, today, tzOf } from './common.js';
import { advanceDue, afterPaid, payClaim, recoverAdvances } from './money.js';
import { payDays } from './logic.js';
import { payslipOf } from './self.js';

/**
 * Phase 56: payroll and recognition administration. HR (hr:manage) prepares the month from the salary structure and attendance, may adjust
 * a row, and sends it; an owner or admin (hr:payroll_confirm) marks it paid with the bank reference, and only then does the employee see the
 * payslip. The tax figure is an ESTIMATE from the slabs in Settings, not a tax computation; the accountant should confirm it.
 * Mounted at /api/hr/payroll and /api/hr/recognition.
 */
export const payrollRouter = Router();
payrollRouter.use(requireOrg);
const look = requireAnyPerm('hr:read', 'hr:payroll_confirm');
const manage = requirePerm('hr:manage');
const confirm = requirePerm('hr:payroll_confirm');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const rs = (p: unknown) => Number(p ?? 0) / 100;
const shapeRow = (r: any) => ({ id: r.id, user_id: r.user_id, full_name: r.full_name, employee_code: r.employee_code, department: r.department, designation: r.designation, pay_month: r.pay_month,
  basic: rs(r.basic_paise), hra: rs(r.hra_paise), allowances: rs(r.allowances_paise), gross: rs(r.gross_paise), pf: rs(r.pf_paise), tds: rs(r.tds_paise), other_deduction: rs(r.other_deduction_paise), lop: rs(r.lop_paise),
  working_days: Number(r.working_days), present_days: Number(r.present_days), paid_leave_days: Number(r.paid_leave_days), lop_days: Number(r.lop_days), net: rs(r.net_paise), note: r.note, status: r.status,
  pt: rs(r.pt_paise), esi: rs(r.esi_paise), esi_employer: rs(r.esi_employer_paise), lwf: rs(r.lwf_paise), lwf_employer: rs(r.lwf_employer_paise), work_state: r.work_state ?? null, advance: rs(r.advance_paise), reimbursement: rs(r.reimbursement_paise), ot_minutes: Number(r.ot_minutes ?? 0), ot: rs(r.ot_paise), payslip_file_id: r.payslip_file_id ?? null,
  submitted_at: r.submitted_at, paid_at: r.paid_at, payment_ref: r.payment_ref, paid_by_name: r.paid_by_name ?? null });

payrollRouter.get('/', look, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const m = parse(z.object({ month: monthQ.optional() }), req.query).month ?? (await today(orgId)).slice(0, 7);
  const rows = await query(`SELECT p.*, u.full_name, e.employee_code, e.department, e.designation, x.full_name AS paid_by_name FROM hr_payroll p JOIN users u ON u.id = p.user_id LEFT JOIN hr_employees e ON e.org_id = p.org_id AND e.user_id = p.user_id
     LEFT JOIN users x ON x.id = p.paid_by WHERE p.org_id = $1 AND p.pay_month = $2 ORDER BY u.full_name`, [orgId, m]);
  const missing = await query(`SELECT e.user_id, u.full_name, e.employee_code, e.department FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status <> 'exited'
     AND (e.join_date IS NULL OR e.join_date <= LAST_DAY($3)) AND NOT EXISTS (SELECT 1 FROM hr_payroll p WHERE p.org_id = e.org_id AND p.user_id = e.user_id AND p.pay_month = $2) ORDER BY u.full_name`, [orgId, m, `${m}-01`]);
  const sum = (k: string, st?: string) => rows.filter((r: any) => !st || r.status === st).reduce((a: number, r: any) => a + Number(r[k]), 0) / 100;
  ok(res, { month: m, rows: rows.map(shapeRow), not_generated: missing,
    totals: { count: rows.length, gross: sum('gross_paise'), net: sum('net_paise'), draft: rows.filter((r: any) => r.status === 'draft').length, submitted: rows.filter((r: any) => r.status === 'submitted').length,
      paid: rows.filter((r: any) => r.status === 'paid').length, net_to_pay: sum('net_paise', 'submitted') },
    note: 'Tax (TDS) is an estimate from the slabs in HR settings. Confirm it with your accountant before paying.' });
}));

/** Work out (or work out again) the month for the chosen employees, or everyone. Rows already sent or paid are left alone. */
payrollRouter.post('/generate', manage, wrap(async (req, res) => {
  const b = parse(z.object({ month: monthQ, user_ids: z.array(uuid).max(1000).optional() }), req.body); const orgId = orgIdOf(req);
  const d = await today(orgId); if (b.month > d.slice(0, 7)) throw badRequest('You cannot prepare payroll for a month that has not started.');
  await (await import('./lifecycle.js')).applyDueRevisions(orgId, req.user!.id);   // phase 60: approved salary changes whose date has come
  const s = await settingsOf(orgId); const tz = await tzOf(orgId);
  const p = new Params(); let w = `e.org_id = ${p.add(orgId)} AND e.status <> 'exited' AND (e.join_date IS NULL OR e.join_date <= LAST_DAY(${p.add(`${b.month}-01`)}))`;
  if (b.user_ids?.length) w += ` AND e.user_id IN ${p.in(b.user_ids)}`;
  const emps = await query(`SELECT e.* FROM hr_employees e WHERE ${w}`, p.values);
  let made = 0; let skipped = 0; let upcoming = 0; let untracked = 0;
  for (const e of emps) {
    const cur = await queryOne(`SELECT id, status, other_deduction_paise, note FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND pay_month = $3`, [orgId, e.user_id, b.month]);
    if (cur && cur.status !== 'draft') { skipped++; continue; }
    const days = await payDays(orgId, e, b.month, tz, d); upcoming = Math.max(upcoming, days.upcoming); untracked += days.untracked ? 1 : 0;
    const basic = Number(e.basic_paise); const hra = Number(e.hra_paise); const allow = Number(e.allowances_paise); const gross = basic + hra + allow;
    const lop = days.working_days > 0 && days.lop_days > 0 ? Math.round((gross / days.working_days) * days.lop_days) : 0;
    const pf = e.pf_applicable ? pfPaise(Math.round(basic * (days.working_days ? Math.max(days.working_days - days.lop_days, 0) / days.working_days : 1)), s) : 0;
    // Phase 59: the person's tax regime (and checked declarations under the old one), plus the extra tax on this month's bonus
    const { yearlyTaxFor, fyOfMonth } = await import('./workforce.js'); const fy = fyOfMonth(b.month);
    if (cur) await exec(`UPDATE hr_bonuses SET payroll_id = NULL WHERE payroll_id = $1`, [cur.id]);
    const bonus = Number((await queryOne(`SELECT COALESCE(SUM(amount_paise),0) AS t FROM hr_bonuses WHERE org_id = $1 AND user_id = $2 AND pay_month = $3 AND payroll_id IS NULL`, [orgId, e.user_id, b.month])).t);
    const base = await yearlyTaxFor(orgId, e.user_id, fy, gross * 12, s);
    const withBonus = bonus ? (await yearlyTaxFor(orgId, e.user_id, fy, gross * 12 + bonus, s)).tax : base.tax;
    const tds = Math.round(base.tax / 12) + Math.max(withBonus - base.tax, 0);
    const earned = Math.max(gross - lop, 0);
    const pt = ptFor(e.work_state, earned, b.month, s); const esi = esiPaise(gross, earned, s); const lwf = lwfFor(e.work_state, b.month, earned, s);   // phase 61: state PT and LWF
    // overtime approved for the month (when the organization pays it): hourly rate from the gross and the shift length
    let otMin = 0; let ot = 0;
    if (s.ot_enabled) {
      otMin = Number((await queryOne(`SELECT COALESCE(SUM(minutes),0) AS m FROM hr_requests WHERE org_id = $1 AND user_id = $2 AND kind = 'overtime' AND status = 'approved' AND work_date BETWEEN $3 AND LAST_DAY($3)`, [orgId, e.user_id, `${b.month}-01`])).m);
      const shiftH = Math.max(toMin(String(e.shift_end).slice(0, 5)) - toMin(String(e.shift_start).slice(0, 5)), 60) / 60;
      ot = otMin && days.working_days ? Math.round(gross / (days.working_days * shiftH) * (otMin / 60) * s.ot_multiplier) : 0;
    }
    const advance = (await advanceDue(orgId, e.user_id, b.month)).reduce((a: number, x: any) => a + x.amount, 0);
    const rowId = cur?.id ?? newId();
    // approved expense claims up to the month end are paid back with this salary (they stay linked to this draft until it is paid)
    await exec(`UPDATE hr_claims SET payroll_id = NULL WHERE payroll_id = $1 AND status = 'approved'`, [rowId]);
    await exec(`UPDATE hr_claims SET payroll_id = $1 WHERE org_id = $2 AND user_id = $3 AND status = 'approved' AND payroll_id IS NULL AND spent_on <= LAST_DAY($4)`, [rowId, orgId, e.user_id, `${b.month}-01`]);
    const reimb = Number((await queryOne(`SELECT COALESCE(SUM(amount_paise),0) AS t FROM hr_claims WHERE payroll_id = $1 AND status = 'approved'`, [rowId])).t);
    const other = Number(cur?.other_deduction_paise ?? 0);
    const net = Math.max(gross - lop - pf - tds - pt - esi.employee - lwf.employee - advance - other + ot + reimb + bonus, 0);
    const vals = [basic, hra, allow, gross, pf, tds, lop, days.working_days, days.present_days, days.paid_leave_days, days.lop_days, net, pt, esi.employee, esi.employer, advance, reimb, otMin, ot];
    if (cur) await exec(`UPDATE hr_payroll SET basic_paise = $2, hra_paise = $3, allowances_paise = $4, gross_paise = $5, pf_paise = $6, tds_paise = $7, lop_paise = $8, working_days = $9, present_days = $10, paid_leave_days = $11, lop_days = $12, net_paise = $13,
        pt_paise = $14, esi_paise = $15, esi_employer_paise = $16, advance_paise = $17, reimbursement_paise = $18, ot_minutes = $19, ot_paise = $20, generated_by = $21, generated_at = NOW(3) WHERE id = $1`, [cur.id, ...vals, req.user!.id]);
    else await exec(`INSERT INTO hr_payroll (id, org_id, user_id, pay_month, basic_paise, hra_paise, allowances_paise, gross_paise, pf_paise, tds_paise, lop_paise, working_days, present_days, paid_leave_days, lop_days, net_paise,
        pt_paise, esi_paise, esi_employer_paise, advance_paise, reimbursement_paise, ot_minutes, ot_paise, generated_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`, [rowId, orgId, e.user_id, b.month, ...vals, req.user!.id]);
    await exec(`UPDATE hr_payroll SET bonus_paise = $2, tax_regime = $3, lwf_paise = $4, lwf_employer_paise = $5, work_state = $6 WHERE id = $1`, [rowId, bonus, base.regime, lwf.employee, lwf.employer, e.work_state ?? null]);
    if (bonus) await exec(`UPDATE hr_bonuses SET payroll_id = $1 WHERE org_id = $2 AND user_id = $3 AND pay_month = $4 AND payroll_id IS NULL`, [rowId, orgId, e.user_id, b.month]);
    made++;
  }
  await audit({ orgId, actor: req.user, action: 'hr.payroll_generated', entityType: 'hr_payroll', entityId: b.month, next: { made, skipped }, req });
  const notes = [upcoming ? `${upcoming} working day(s) of this month are still to come; they are not counted as loss of pay. Prepare it again at month end.` : '',
    untracked ? `${untracked} employee(s) were added to HRMS SJ during or after this month: days before that have no check-ins and are paid as worked. Adjust a row if someone was actually absent.` : ''].filter(Boolean);
  ok(res, { made, skipped, note: notes.join(' ') || null });
}));
/** HR adjusts a draft row: another deduction (advance, fine...), a different loss-of-pay figure, or a note. */
payrollRouter.patch('/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ other_deduction: z.coerce.number().min(0).max(10_000_000).optional(), lop_days: z.coerce.number().min(0).max(31).optional(), tds: z.coerce.number().min(0).max(10_000_000).optional(),
    advance: z.coerce.number().min(0).max(10_000_000).optional(), note: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req); const r = await queryOne(`SELECT * FROM hr_payroll WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!r) throw notFound('Payroll row');
  if (r.status !== 'draft') throw conflict('Only a draft can be changed. It has been sent already.', 'NOT_DRAFT');
  const gross = Number(r.gross_paise); const wd = Number(r.working_days);
  const lopDays = b.lop_days ?? Number(r.lop_days); if (lopDays > wd) throw badRequest(`Loss-of-pay days cannot be more than the ${wd} working days.`);
  const lop = wd > 0 ? Math.round((gross / wd) * lopDays) : 0;
  const tds = b.tds == null ? Number(r.tds_paise) : toPaise(b.tds); const other = b.other_deduction == null ? Number(r.other_deduction_paise) : toPaise(b.other_deduction);
  const advance = b.advance == null ? Number(r.advance_paise) : toPaise(b.advance);
  if (b.advance != null) { const due = (await advanceDue(orgId, r.user_id, r.pay_month)).reduce((a: number, x: any) => a + x.amount, 0); if (advance > due) throw badRequest(`At most ₹${(due / 100).toLocaleString('en-IN')} of advances can be recovered this month.`); }
  const s = await settingsOf(orgId); const earned = Math.max(gross - lop, 0);
  const pt = ptFor(r.work_state, earned, r.pay_month, s); const esi = esiPaise(gross, earned, s); const lwf = lwfFor(r.work_state, r.pay_month, earned, s);
  const net = Math.max(gross - lop - Number(r.pf_paise) - tds - pt - esi.employee - lwf.employee - advance - other + Number(r.ot_paise) + Number(r.reimbursement_paise) + Number(r.bonus_paise ?? 0), 0);
  await exec(`UPDATE hr_payroll SET lop_days = $2, lop_paise = $3, tds_paise = $4, other_deduction_paise = $5, net_paise = $6, note = $7, advance_paise = $8, pt_paise = $9, esi_paise = $10, esi_employer_paise = $11, lwf_paise = $12, lwf_employer_paise = $13 WHERE id = $1`,
    [r.id, lopDays, lop, tds, other, net, b.note === undefined ? r.note : (b.note || null), advance, pt, esi.employee, esi.employer, lwf.employee, lwf.employer]);
  await act(orgId, r.user_id, req.user!.id, 'payroll_adjusted', `${r.pay_month}: net ₹${(net / 100).toFixed(2)}${b.note ? ` (${b.note})` : ''}`);
  await audit({ orgId, actor: req.user, action: 'hr.payroll_adjusted', entityType: 'hr_payroll', entityId: r.id, previous: { net: rs(r.net_paise) }, next: { net: net / 100, ...b }, req });
  ok(res, { saved: true, net: net / 100 });
}));
payrollRouter.post('/submit', manage, wrap(async (req, res) => {
  const b = parse(z.object({ ids: z.array(uuid).min(1).max(1000) }), req.body); const orgId = orgIdOf(req);
  const p = new Params(); const r: any = await exec(`UPDATE hr_payroll SET status = 'submitted', submitted_by = ${p.add(req.user!.id)}, submitted_at = NOW(3) WHERE org_id = ${p.add(orgId)} AND status = 'draft' AND id IN ${p.in(b.ids)}`, p.values);
  if (!r.affectedRows) throw conflict('Nothing to send: the rows are already sent or paid.', 'NOTHING');
  const confirmers = (await query(`SELECT DISTINCT ur.user_id FROM user_roles ur JOIN roles ro ON ro.id = ur.role_id JOIN role_permissions rp ON rp.role_id = ro.id JOIN permissions pe ON pe.id = rp.permission_id
     WHERE ur.org_id = $1 AND pe.code = 'hr:payroll_confirm'`, [orgId])).map((x: any) => x.user_id);
  await tell(orgId, confirmers.filter((u: string) => u !== req.user!.id), 'Payroll waiting for your confirmation', `${r.affectedRows} salary row(s) sent by HR.`, '/hrms/payroll');
  await audit({ orgId, actor: req.user, action: 'hr.payroll_submitted', entityType: 'hr_payroll', entityId: null, next: { count: r.affectedRows }, req });
  ok(res, { submitted: r.affectedRows });
}));
/** The confirmer sends a row back to HR to correct. */
payrollRouter.post('/:id/return', confirm, wrap(async (req, res) => {
  const b = parse(z.object({ note: z.string().trim().min(2, 'Say what to correct.').max(300) }), req.body); const orgId = orgIdOf(req);
  const r = await queryOne(`SELECT * FROM hr_payroll WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!r) throw notFound('Payroll row');
  if (r.status !== 'submitted') throw conflict('Only a sent row can be returned.', 'NOT_SUBMITTED');
  await exec(`UPDATE hr_payroll SET status = 'draft', submitted_by = NULL, submitted_at = NULL, note = $2 WHERE id = $1`, [r.id, `Returned: ${b.note}`.slice(0, 300)]);
  await tell(orgId, await hrPeople(orgId), 'Payroll row returned for correction', b.note, '/hrms/payroll');
  ok(res, { saved: true });
}));
payrollRouter.post('/mark-paid', confirm, wrap(async (req, res) => {
  const b = parse(z.object({ ids: z.array(uuid).min(1).max(1000), payment_ref: z.string().trim().min(2, 'Enter the bank / UPI reference of the payment.').max(80) }), req.body); const orgId = orgIdOf(req);
  const p = new Params();
  const rows = await query(`SELECT id, user_id, pay_month, net_paise FROM hr_payroll WHERE org_id = ${p.add(orgId)} AND status = 'submitted' AND id IN ${p.in(b.ids)}`, p.values);
  if (!rows.length) throw conflict('Nothing to mark: only rows sent by HR can be marked paid.', 'NOTHING');
  await tx(async (db) => {
    for (const r of rows) {
      await exec(`UPDATE hr_payroll SET status = 'paid', paid_by = $2, paid_at = NOW(3), payment_ref = $3 WHERE id = $1`, [r.id, req.user!.id, b.payment_ref], db);
      await act(orgId, r.user_id, req.user!.id, 'salary_paid', `${r.pay_month}: ₹${(Number(r.net_paise) / 100).toFixed(2)} (ref ${b.payment_ref})`, db);
      // advance instalments taken from this salary, and expense claims paid back with it
      const full = await queryOne(`SELECT advance_paise FROM hr_payroll WHERE id = $1`, [r.id], db);
      let left = Number(full.advance_paise);
      if (left > 0) { const due = await advanceDue(orgId, r.user_id, r.pay_month, db); const take = due.map((x: any) => { const a = Math.min(x.amount, left); left -= a; return { id: x.id, amount: a }; }).filter((x: any) => x.amount > 0); await recoverAdvances(take, { payroll_id: r.id }, db); }
      for (const c of await query(`SELECT id, category, amount_paise, spent_on, description FROM hr_claims WHERE payroll_id = $1 AND status = 'approved'`, [r.id], db)) await payClaim(orgId, c, r.id, req.user!.id, db);
    }
  });
  for (const r of rows) await tell(orgId, [r.user_id], `Payslip for ${r.pay_month} is ready`, `Net pay ₹${(Number(r.net_paise) / 100).toLocaleString('en-IN')}`, '/hrms/me/payslips');
  const after = await afterPaid(orgId, rows.map((r: any) => r.id), req.user!.id);
  await audit({ orgId, actor: req.user, action: 'hr.payroll_paid', entityType: 'hr_payroll', entityId: null, next: { count: rows.length, payment_ref: b.payment_ref }, req });
  ok(res, { paid: rows.length, emailed: after.emailed });
}));
payrollRouter.delete('/:id', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id);
  const r: any = await exec(`DELETE FROM hr_payroll WHERE id = $1 AND org_id = $2 AND status = 'draft'`, [id, orgIdOf(req)]); if (!r.affectedRows) throw notFound('Draft payroll row');
  await exec(`UPDATE hr_claims SET payroll_id = NULL WHERE payroll_id = $1 AND status = 'approved'`, [id]); ok(res, { deleted: true });
}));
payrollRouter.get('/:id/payslip', look, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r = await queryOne(`SELECT * FROM hr_payroll WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!r) throw notFound('Payroll row');
  ok(res, await payslipOf(orgId, r));
}));
payrollRouter.get('/export.csv', look, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const m = parse(z.object({ month: monthQ }), req.query).month;
  const rows = (await query(`SELECT p.*, u.full_name, e.employee_code, e.department, e.designation FROM hr_payroll p JOIN users u ON u.id = p.user_id LEFT JOIN hr_employees e ON e.org_id = p.org_id AND e.user_id = p.user_id WHERE p.org_id = $1 AND p.pay_month = $2 ORDER BY u.full_name`, [orgId, m])).map(shapeRow);
  const head = ['employee_code', 'full_name', 'department', 'designation', 'basic', 'hra', 'allowances', 'gross', 'ot', 'reimbursement', 'pf', 'esi', 'esi_employer', 'pt', 'tds', 'advance', 'lop_days', 'lop', 'other_deduction', 'net', 'working_days', 'present_days', 'paid_leave_days', 'status', 'payment_ref'] as const;
  sendCsv(res, `payroll-${m}.csv`, head as unknown as string[], rows as any[]);
}));

export function sendCsv(res: any, filename: string, head: string[], rows: Record<string, unknown>[]) {
  const cell = (v: unknown) => { if (v == null) return ''; let s = v instanceof Date ? v.toISOString() : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send([head.join(','), ...rows.map((r) => head.map((h) => cell(r[h])).join(','))].join('\n'));
}

// ------------------------------------------------------------------ recognition administration
export const recognitionAdmin = Router();
recognitionAdmin.use(requireOrg);
const hrRead = requirePerm('hr:read'); const hrManage = requirePerm('hr:manage');
recognitionAdmin.get('/', hrRead, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const totals = await queryOne(`SELECT COUNT(*) AS n, COALESCE(SUM(points),0) AS pts FROM hr_recognitions WHERE org_id = $1 AND status = 'approved'`, [orgId]);
  ok(res, {
    totals: { recognitions: Number(totals.n), points: Number(totals.pts) },
    pending: await query(`SELECT r.id, r.reason, r.value_tag, r.points, r.created_at, IF(r.auto_kind IS NULL, s.full_name, 'Automatic milestone') AS sender_name, v.full_name AS receiver_name FROM hr_recognitions r JOIN users s ON s.id = r.sender_id JOIN users v ON v.id = r.receiver_id WHERE r.org_id = $1 AND r.status = 'pending' ORDER BY r.created_at`, [orgId]),
    all: await query(`SELECT r.id, r.reason, r.value_tag, r.points, r.status, r.created_at, IF(r.auto_kind IS NULL, s.full_name, 'Automatic milestone') AS sender_name, v.full_name AS receiver_name FROM hr_recognitions r JOIN users s ON s.id = r.sender_id JOIN users v ON v.id = r.receiver_id WHERE r.org_id = $1 ORDER BY r.created_at DESC LIMIT 200`, [orgId]),
    top_senders: await query(`SELECT u.full_name, COUNT(*) AS count FROM hr_recognitions r JOIN users u ON u.id = r.sender_id WHERE r.org_id = $1 AND r.status = 'approved' GROUP BY u.id, u.full_name ORDER BY count DESC LIMIT 5`, [orgId]),
    top_receivers: await query(`SELECT u.full_name, SUM(r.points) AS points FROM hr_recognitions r JOIN users u ON u.id = r.receiver_id WHERE r.org_id = $1 AND r.status = 'approved' GROUP BY u.id, u.full_name ORDER BY points DESC LIMIT 5`, [orgId]),
    rewards: await query(`SELECT id, name, description, point_cost, active FROM hr_rewards WHERE org_id = $1 ORDER BY active DESC, point_cost`, [orgId]),
    redemptions: await query(`SELECT d.id, u.full_name, w.name AS reward_name, d.points_used, d.status, d.created_at FROM hr_redemptions d JOIN users u ON u.id = d.user_id JOIN hr_rewards w ON w.id = d.reward_id WHERE d.org_id = $1 ORDER BY d.status = 'pending' DESC, d.created_at DESC LIMIT 200`, [orgId]),
    wallets: await query(`SELECT w.user_id, u.full_name, w.balance, w.allowance_left, w.allowance_month FROM hr_wallets w JOIN users u ON u.id = w.user_id WHERE w.org_id = $1 ORDER BY u.full_name`, [orgId]),
  });
}));
recognitionAdmin.post('/:id/decide', hrManage, wrap(async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['approved', 'rejected']) }), req.body); const orgId = orgIdOf(req); let r: any;
  await tx(async (db) => {
    r = await queryOne(`SELECT * FROM hr_recognitions WHERE id = $1 AND org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db);
    if (!r || r.status !== 'pending') throw notFound('Recognition waiting for approval');
    await exec(`UPDATE hr_recognitions SET status = $2, decided_by = $3, decided_at = NOW(3) WHERE id = $1`, [r.id, b.decision, req.user!.id], db);
    if (b.decision === 'approved') await exec(`UPDATE hr_wallets SET balance = balance + $3 WHERE org_id = $1 AND user_id = $2`, [orgId, r.receiver_id, r.points], db);
    else await exec(`UPDATE hr_wallets SET allowance_left = allowance_left + $3 WHERE org_id = $1 AND user_id = $2`, [orgId, r.sender_id, r.points], db);   // give the reserved points back
    await act(orgId, r.receiver_id, req.user!.id, `recognition_${b.decision}`, `${r.points} points`, db);
  });
  if (b.decision === 'approved') await tell(orgId, [r.receiver_id], `You were recognised (+${r.points} points)`, r.reason, '/hrms/recognition');
  await tell(orgId, [r.sender_id], `Your recognition was ${b.decision}`, `${r.points} points`, '/hrms/recognition');
  ok(res, { saved: true });
}));
recognitionAdmin.post('/rewards', hrManage, wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(120), description: z.string().trim().max(300).nullish(), point_cost: z.coerce.number().int().min(1).max(1_000_000) }), req.body);
  const id = newId(); await exec(`INSERT INTO hr_rewards (id, org_id, name, description, point_cost) VALUES ($1,$2,$3,$4,$5)`, [id, orgIdOf(req), b.name, b.description || null, b.point_cost]);
  ok(res, { id }, undefined, 201);
}));
recognitionAdmin.patch('/rewards/:id', hrManage, wrap(async (req, res) => {
  const b = parse(z.object({ active: z.boolean().optional(), point_cost: z.coerce.number().int().min(1).max(1_000_000).optional(), name: z.string().trim().min(2).max(120).optional(), description: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req); const r = await queryOne(`SELECT * FROM hr_rewards WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!r) throw notFound('Reward');
  await exec(`UPDATE hr_rewards SET active = $2, point_cost = $3, name = $4, description = $5 WHERE id = $1`, [r.id, b.active ?? !!r.active, b.point_cost ?? r.point_cost, b.name ?? r.name, b.description === undefined ? r.description : (b.description || null)]);
  ok(res, { saved: true });
}));
recognitionAdmin.post('/redemptions/:id/decide', hrManage, wrap(async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['fulfilled', 'rejected']) }), req.body); const orgId = orgIdOf(req); let r: any;
  await tx(async (db) => {
    r = await queryOne(`SELECT d.*, w.name FROM hr_redemptions d JOIN hr_rewards w ON w.id = d.reward_id WHERE d.id = $1 AND d.org_id = $2 FOR UPDATE`, [parse(uuid, req.params.id), orgId], db);
    if (!r || r.status !== 'pending') throw notFound('Pending reward');
    await exec(`UPDATE hr_redemptions SET status = $2, decided_by = $3, decided_at = NOW(3) WHERE id = $1`, [r.id, b.decision, req.user!.id], db);
    if (b.decision === 'rejected') await exec(`UPDATE hr_wallets SET balance = balance + $3 WHERE org_id = $1 AND user_id = $2`, [orgId, r.user_id, r.points_used], db);
    await act(orgId, r.user_id, req.user!.id, `reward_${b.decision}`, r.name, db);
  });
  await tell(orgId, [r.user_id], b.decision === 'fulfilled' ? `Your reward is on its way: ${r.name}` : `Your reward request was declined; ${r.points_used} points are back`, null, '/hrms/recognition');
  ok(res, { saved: true });
}));
recognitionAdmin.put('/allowance', hrManage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, allowance_left: z.coerce.number().int().min(0).max(100000) }), req.body); const orgId = orgIdOf(req);
  const s = await settingsOf(orgId); const { wallet } = await import('./logic.js'); await wallet(orgId, b.user_id, (await today(orgId)).slice(0, 7), s);
  await exec(`UPDATE hr_wallets SET allowance_left = $3 WHERE org_id = $1 AND user_id = $2`, [orgId, b.user_id, b.allowance_left]);
  await act(orgId, b.user_id, req.user!.id, 'allowance_set', `${b.allowance_left} points to give this month`); ok(res, { saved: true });
}));
