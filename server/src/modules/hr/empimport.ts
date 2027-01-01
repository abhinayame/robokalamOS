/**
 * Bulk add employees from a CSV file (HRMS → Employees → Import from a file).
 *
 * One row per person, matched to a staff login by email. "Check the file" (dry_run) reads every row and saves nothing.
 * The import then adds each good row through the same addEmployee() as the one-person form (welcome note, leave
 * balances, onboarding checklist, audit). People who are already employees are skipped, never changed or duplicated.
 * A row whose email has no staff login is a problem, unless the person importing may manage staff and ticks
 * "create logins": then the login is made through the same createStaff() as Settings → Staff & Roles (role checks,
 * plan seats, audit), with a temporary password that must be changed at first sign-in.
 */
import type { Request } from 'express';
import { parse as parseCsv } from 'csv-parse/sync';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, forbidden } from '../../lib/errors.js';
import { parse } from '../../lib/http.js';
import { normalizeMobile } from '../../lib/phone.js';
import { orgIdOf } from '../../middleware/auth.js';
import { assertWithin } from '../billing/plans.js';
import { STAFF_ROLES, createStaff } from '../users/routes.js';
import { addEmployee, newEmpBody } from './admin.js';

/** The columns, in the order of the sample file. Header names are matched loosely (case, spaces, _ and - do not matter). */
export const EMPLOYEE_COLUMNS = ['email', 'full_name', 'mobile', 'role', 'employee_code', 'department', 'designation', 'join_date', 'reporting_manager_email',
  'basic', 'hra', 'allowances', 'pf_applicable', 'shift_start', 'shift_end', 'grace_minutes', 'week_offs'] as const;
type Col = typeof EMPLOYEE_COLUMNS[number];
export const ALIASES: Record<string, Col> = {
  'email': 'email', 'email address': 'email', 'e mail': 'email', 'login email': 'email',
  'full name': 'full_name', 'name': 'full_name', 'employee name': 'full_name',
  'mobile': 'mobile', 'phone': 'mobile', 'mobile number': 'mobile', 'phone number': 'mobile',
  'role': 'role', 'employee code': 'employee_code', 'employee id': 'employee_code', 'emp id': 'employee_code', 'code': 'employee_code',
  'department': 'department', 'designation': 'designation', 'join date': 'join_date', 'joining date': 'join_date', 'date of joining': 'join_date',
  'reporting manager email': 'reporting_manager_email', 'manager email': 'reporting_manager_email', 'reports to': 'reporting_manager_email',
  'basic': 'basic', 'basic salary': 'basic', 'hra': 'hra', 'allowances': 'allowances', 'other allowances': 'allowances',
  'pf applicable': 'pf_applicable', 'pf': 'pf_applicable', 'shift start': 'shift_start', 'shift end': 'shift_end',
  'grace minutes': 'grace_minutes', 'grace': 'grace_minutes', 'week offs': 'week_offs', 'weekly off': 'week_offs', 'weekly offs': 'week_offs',
};
const DAY: Record<string, number> = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 2026-01-05, 05/01/2026 or 5-1-2026 (day first, as in India) → 2026-01-05. Excel often turns dates into the second form. */
function toYmd(v: string): string | null {
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v); let y: string, mo: string, d: string;
  if (m) { [, y, mo, d] = m as unknown as [string, string, string, string]; }
  else { m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v); if (!m) return null; [, d, mo, y] = m as unknown as [string, string, string, string]; }
  const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`; const t = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === iso ? iso : null;
}
/** 9:00, 09:00, 9:00 AM, 18:30:00 → HH:MM. */
function toHm(v: string): string | null {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(v.trim()); if (!m) return null;
  let h = Number(m[1]); const ap = m[3]?.toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
  return h <= 23 && Number(m[2]) <= 59 ? `${String(h).padStart(2, '0')}:${m[2]}` : null;
}
const toMoney = (v: string) => { const n = Number(v.replace(/[₹,\s]/g, '')); return Number.isFinite(n) && n >= 0 ? n : null; };

type Status = 'add' | 'add_with_login' | 'already_employee' | 'problem';
type RowOut = { row: number; email: string; full_name: string | null; status: Status; reason?: string; employee_code?: string; temporary_password?: string };

export async function importEmployees(req: Request) {
  const b = parse(z.object({ csv: z.string().min(5).max(900_000), dry_run: z.boolean().default(false), create_logins: z.boolean().default(false), start_onboarding: z.boolean().default(true) }), req.body);
  const orgId = orgIdOf(req);
  const mayCreate = req.user!.permissions.has('user:manage') || req.user!.isSuperAdmin;
  if (b.create_logins && !mayCreate) throw forbidden('Creating staff logins needs the "manage staff" permission. Ask an admin, or add the logins in Settings → Staff & Roles first.');

  let table: string[][];
  try { table = parseCsv(b.csv, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true, relax_quotes: true }) as string[][]; }
  catch (e: any) { throw badRequest(`That file could not be read as CSV (${String(e?.message ?? e).slice(0, 100)}). In Excel use File → Save As → "CSV UTF-8", then try again.`); }
  if (table.length < 2) throw badRequest('The file has no rows: keep the header row, then one employee per row.');
  if (table.length - 1 > 1000) throw badRequest('Import at most 1,000 employees at a time.');
  const norm = (h: string) => h.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  const cols = new Map<number, Col>(); const ignored: string[] = [];
  table[0]!.forEach((h, i) => { const c = ALIASES[norm(h)]; if (c && ![...cols.values()].includes(c)) cols.set(i, c); else if (h.trim()) ignored.push(h.trim()); });
  if (![...cols.values()].includes('email')) throw badRequest('The header row needs an "email" column. Download the sample file to see the columns.');

  // what already exists: logins anywhere (an email is one login across the platform), employees and codes in this organization
  const rows = table.slice(1).map((r, k) => { const c: Partial<Record<Col, string>> = {}; for (const [i, key] of cols) c[key] = (r[i] ?? '').trim(); return { row: k + 2, c }; })
    .filter((x) => Object.values(x.c).some(Boolean));
  const emails = [...new Set(rows.map((x) => (x.c.email ?? '').toLowerCase()).filter((e) => EMAIL.test(e)))];
  const mgrEmails = [...new Set(rows.map((x) => (x.c.reporting_manager_email ?? '').toLowerCase()).filter((e) => EMAIL.test(e)))];
  const lookup = [...new Set([...emails, ...mgrEmails])];
  const users = lookup.length ? await query(`SELECT id, org_id, LOWER(email) AS email, full_name FROM users WHERE deleted_at IS NULL AND LOWER(email) IN (${lookup.map((_, i) => `$${i + 1}`).join(',')})`, lookup) : [];
  const userBy = new Map<string, any>(users.map((u: any) => [u.email, u]));
  const emps = await query(`SELECT user_id, employee_code FROM hr_employees WHERE org_id = $1`, [orgId]);
  const empUsers = new Set(emps.map((e: any) => e.user_id)); const codes = new Set(emps.map((e: any) => String(e.employee_code).toLowerCase()));

  const out: RowOut[] = []; const plan: { r: RowOut; input: any; login: any | null; mgrEmail: string | null }[] = [];
  const seenEmail = new Set<string>(); const seenCode = new Set<string>();
  const fileEmails = new Set(emails);
  for (const { row, c } of rows) {
    const email = (c.email ?? '').toLowerCase(); const full_name = c.full_name || null;
    const bad = (reason: string) => { out.push({ row, email, full_name, status: 'problem', reason }); };
    if (!EMAIL.test(email)) { bad(email ? `"${email.slice(0, 60)}" is not an email address.` : 'The email is empty.'); continue; }
    if (seenEmail.has(email)) { bad('This email is on an earlier row of the file too.'); continue; }
    seenEmail.add(email);
    const u = userBy.get(email);
    if (u && u.org_id !== orgId) { bad('This email belongs to a login outside your organization. Use a different email.'); continue; }
    if (u && empUsers.has(u.id)) { out.push({ row, email, full_name: u.full_name, status: 'already_employee' }); continue; }

    // the HR fields, in the same shape as the one-person form
    const problems: string[] = [];
    const join_date = c.join_date ? toYmd(c.join_date) : null; if (c.join_date && !join_date) problems.push(`join_date "${c.join_date}" is not a date (use YYYY-MM-DD or DD/MM/YYYY)`);
    const money = (k: 'basic' | 'hra' | 'allowances') => { if (!c[k]) return 0; const n = toMoney(c[k]!); if (n === null) problems.push(`${k} "${c[k]}" is not an amount`); return n ?? 0; };
    const basic = money('basic'), hra = money('hra'), allowances = money('allowances');
    const shift_start = c.shift_start ? toHm(c.shift_start) : '09:00'; if (!shift_start) problems.push(`shift_start "${c.shift_start}" is not a time (use 09:00)`);
    const shift_end = c.shift_end ? toHm(c.shift_end) : '18:00'; if (!shift_end) problems.push(`shift_end "${c.shift_end}" is not a time (use 18:00)`);
    if (shift_start && shift_end && shift_end <= shift_start) problems.push('the shift must end after it starts');
    let pf = true; if (c.pf_applicable) { if (/^(y|yes|true|1)$/i.test(c.pf_applicable)) pf = true; else if (/^(n|no|false|0)$/i.test(c.pf_applicable)) pf = false; else problems.push(`pf_applicable "${c.pf_applicable}" must be yes or no`); }
    let week_offs = [0, 6];
    if (c.week_offs) { const parts = c.week_offs.split(/[|;,/\s]+/).filter(Boolean).map((d) => d.toLowerCase()); const nums = parts.map((d) => DAY[d]);
      if (/^(none|no|-)$/i.test(c.week_offs.trim())) week_offs = []; else if (nums.some((n) => n === undefined)) problems.push(`week_offs "${c.week_offs}" must be day names like Sun|Sat`); else week_offs = nums as number[]; }
    const grace = c.grace_minutes ? Number(c.grace_minutes) : 15; if (!Number.isInteger(grace) || grace < 0 || grace > 180) problems.push('grace_minutes must be a whole number from 0 to 180');
    const code = c.employee_code || null;
    if (code && (codes.has(code.toLowerCase()) || seenCode.has(code.toLowerCase()))) problems.push(`employee_code ${code} is already used`);
    if (code) seenCode.add(code.toLowerCase());
    const mgrEmail = (c.reporting_manager_email ?? '').toLowerCase() || null;
    if (mgrEmail) { const m = userBy.get(mgrEmail);
      if (mgrEmail === email) problems.push('an employee cannot report to themselves');
      else if (!(m && m.org_id === orgId) && !fileEmails.has(mgrEmail)) problems.push(`reporting manager ${mgrEmail} is not a staff login here or a row in this file`); }
    const mobile = c.mobile ? normalizeMobile(c.mobile) : null; if (c.mobile && !mobile) problems.push(`mobile "${c.mobile}" is not a 10 digit Indian mobile number`);

    // a login is needed when the email has none yet
    let login: any = null;
    if (!u) {
      if (!b.create_logins) { bad(mayCreate ? 'No staff login uses this email. Tick "Create logins for new emails", or add them in Settings → Staff & Roles first.' : 'No staff login uses this email. Ask an admin to add them in Settings → Staff & Roles first.'); continue; }
      if (!full_name || full_name.length < 2) problems.push('full_name is needed to create the login');
      const role = (c.role ?? '').toLowerCase().replace(/[\s-]+/g, '_');
      if (!role) problems.push(`role is needed to create the login (one of: ${STAFF_ROLES.filter((r) => r !== 'owner').join(', ')})`);
      else if (!(STAFF_ROLES as readonly string[]).includes(role)) problems.push(`role "${c.role}" is not one of: ${STAFF_ROLES.filter((r) => r !== 'owner').join(', ')}`);
      login = { full_name, email, mobile: mobile ?? undefined, roles: [{ role, branch_id: null }] };
    }
    if (problems.length) { bad(problems.join('; ') + '.'); continue; }
    const input = { employee_code: code, department: c.department || null, designation: c.designation || null, join_date, phone: mobile, basic, hra, allowances,
      pf_applicable: pf, shift_name: 'General', shift_start, shift_end, grace_minutes: grace, week_offs, start_onboarding: b.start_onboarding };
    const r: RowOut = { row, email, full_name: u?.full_name ?? full_name, status: u ? 'add' : 'add_with_login' };
    out.push(r); plan.push({ r, input: { ...input, user_id: u?.id }, login, mgrEmail });
  }

  const count = (s: Status) => out.filter((r) => r.status === s).length;
  const summary = () => ({ add: count('add'), add_with_login: count('add_with_login'), already_employee: count('already_employee'), problem: count('problem') });
  if (b.dry_run) return { dry_run: true, ...summary(), ignored_columns: ignored, rows: out.sort((x, y) => x.row - y.row) };

  // logins first (the whole set must fit the plan, or nothing is created), then employees, then reporting managers
  const newLogins = plan.filter((p) => p.login).length;
  if (newLogins) await assertWithin(orgId, 'staff_users', newLogins);
  const added: { userId: string; mgrEmail: string | null }[] = [];
  for (const p of plan) {
    try {
      if (p.login) { const made: any = await createStaff(req, undefined, p.login); p.input.user_id = made.id; p.r.temporary_password = made.temporary_password; userBy.set(p.r.email, { id: made.id, org_id: orgId }); }
      const e = await addEmployee(req, parse(newEmpBody, p.input)); p.r.employee_code = e.employee_code; added.push({ userId: p.input.user_id, mgrEmail: p.mgrEmail });
    } catch (e: any) {
      // a login made for this row stays (it is a real staff login now); the row is reported so it can be fixed and imported again
      p.r.status = 'problem'; p.r.reason = `${String(e?.message ?? e).slice(0, 200)}${p.r.temporary_password ? ' The login was created; import the row again to add the HR profile.' : ''}`;
    }
  }
  for (const a of added) {
    if (!a.mgrEmail) continue; const m = userBy.get(a.mgrEmail); if (!m || m.org_id !== orgId) continue;
    await query(`UPDATE hr_employees SET reporting_manager_id = $3 WHERE org_id = $1 AND user_id = $2`, [orgId, a.userId, m.id]);
  }
  const s = summary();
  await audit({ orgId, actor: req.user, action: 'hr.employees_imported', entityType: 'hr_employee', entityId: null, next: { added: s.add + s.add_with_login, logins_created: plan.filter((p) => p.r.temporary_password).length, skipped: s.already_employee, problems: s.problem }, req });
  return { dry_run: false, ...s, ignored_columns: ignored, rows: out.sort((x, y) => x.row - y.row) };
}
