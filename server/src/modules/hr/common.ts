import { exec, pool, query, queryOne, type Db } from '../../db/pool.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { notifyUsers } from '../../lib/notify.js';
import { todayIn } from '../fees/money.js';
import { orgInfo } from '../fees/service.js';

/**
 * Phase 56: HRMS SJ, shared pieces. An employee is a staff user of the organization with an HR profile (hr_employees). Dates are the
 * organization's local dates; times are stored in UTC and shown in local time.
 */
export const LEAVE_TYPES = ['earned', 'sick', 'casual', 'maternity', 'unpaid', 'comp_off'] as const;
/** Leave types with a yearly allowance in hr_leave_balances (comp-off comes from credits, unpaid has none). */
export const BALANCE_TYPES = ['earned', 'sick', 'casual', 'maternity'] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];
export const LEAVE_LABEL: Record<LeaveType, string> = { earned: 'Earned leave', sick: 'Sick leave', casual: 'Casual leave', maternity: 'Maternity leave', unpaid: 'Unpaid leave', comp_off: 'Comp-off' };
export const DOC_TYPES = ['Experience letter', 'Salary certificate', 'Employment verification letter', 'Address proof letter', 'Relieving letter', 'Offer letter copy', 'Form 16', 'Other'] as const;

/** India new tax regime slabs (FY 2025-26), used only until HR changes them in Settings. Upper limits in rupees; null = no limit. */
export const DEFAULT_SLABS = [{ upto: 400000, rate: 0 }, { upto: 800000, rate: 5 }, { upto: 1200000, rate: 10 }, { upto: 1600000, rate: 15 },
  { upto: 2000000, rate: 20 }, { upto: 2400000, rate: 25 }, { upto: null, rate: 30 }];
export const DEFAULT_DEPARTMENTS = ['Teaching', 'Operations', 'Sales', 'Marketing', 'Finance', 'HR', 'Technology'];
export const DEFAULT_DESIGNATIONS = ['Robotics trainer', 'Senior trainer', 'Centre manager', 'Counsellor', 'Accountant', 'HR executive', 'Developer'];

const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };

export interface HrSettings {
  company_name: string | null; company_email: string | null; company_phone: string | null; company_address: string | null; company_website: string | null;
  departments: string[]; designations: string[];
  earned_leave_days: number; sick_leave_days: number; casual_leave_days: number; maternity_leave_days: number;
  wfh_needs_approval: boolean; pf_percent: number; pf_wage_cap_paise: number | null;
  tds_slabs: { upto: number | null; rate: number }[]; tds_rebate_upto_paise: number; tds_standard_deduction_paise: number;
  recognition_allowance: number; recognition_approval_over: number;
  geofence_mode: 'off' | 'warn' | 'enforce';
  pt_enabled: boolean; pt_slabs: { upto: number | null; amount: number }[]; pt_february_amount_paise: number | null;
  esi_enabled: boolean; esi_employee_percent: number; esi_employer_percent: number; esi_wage_limit_paise: number;
  bank_file_columns: string[]; encash_divisor: number; comp_off_expiry_days: number; ot_enabled: boolean; ot_multiplier: number;
  payslip_email: boolean; wa_alerts: Partial<Record<WaEvent, string>>;
  track_ping_seconds: number; track_offline_alert_min: number; track_keep_days: number; track_km_rate_paise: number | null; selfie_check_in: boolean;
  // phase 59
  track_rates_paise: Partial<Record<Vehicle, number>>; daily_summary_manager: boolean; leave_away_warn_pct: number; regularization_limit: number | null; manager_approvals: boolean;
  tds_old_slabs: { upto: number | null; rate: number }[]; tds_old_rebate_upto_paise: number; tds_old_standard_deduction_paise: number; wa_self_service: boolean; doc_remind_days: number[];
  // phase 60
  probation_months: number; notice_days: number; probation_notice_days: number; settle_within_days: number; offer_approval: boolean;
  // phase 61
  bank_layouts: BankLayout[]; bank_debit_account: string | null;
  pt_state_slabs: Record<string, { slabs: { upto: number | null; amount: number }[]; february_amount: number | null }>;
  lwf_enabled: boolean; lwf_rules: Record<string, { employee: number; employer: number; months: number[] }>;
  challan_rates: { pf_admin_percent: number; edli_percent: number }; tan: string | null; ot_min_minutes: number; headcount_enforce: boolean;
  milestones_on: boolean; milestone_rewards: Record<string, number>;
}
/** Phase 61: a bank's bulk-payment layout. The fields come from the salary rows; labels and order are the bank's. */
export interface BankLayout { id: string; name: string; delimiter: ',' | '|' | '\\t'; header: boolean; columns: { label: string; field: string }[]; codes?: { same: string; neft: string; rtgs: string }; ifsc_prefix?: string | null }
export const VEHICLES = ['two_wheeler', 'car', 'public'] as const;
export type Vehicle = (typeof VEHICLES)[number];
/** Old tax regime defaults (editable in HR settings; an estimate only, confirm with your accountant). */
export const DEFAULT_OLD_SLABS = [{ upto: 250000, rate: 0 }, { upto: 500000, rate: 5 }, { upto: 1000000, rate: 20 }, { upto: null, rate: 30 }];
export const WA_EVENTS = ['leave_decided', 'payslip_ready', 'task_assigned', 'daily_summary'] as const;
export type WaEvent = (typeof WA_EVENTS)[number];
/** The values each WhatsApp alert fills in, in order: the approved template must have exactly this many body variables. */
export const WA_EVENT_VALUES: Record<WaEvent, string[]> = {
  leave_decided: ['Employee name', 'Leave (type and dates)', 'Decision (approved / rejected)'],
  payslip_ready: ['Employee name', 'Month', 'Net pay'],
  task_assigned: ['Employee name', 'Task title', 'Due date'],
  daily_summary: ['Employee name', 'Date', 'Km travelled', 'Visits', 'Hours worked'],
};
export const BANK_COLUMNS = ['beneficiary_name', 'account_no', 'ifsc', 'amount', 'narration', 'employee_code', 'email', 'payment_mode'] as const;
export const DEFAULT_BANK_COLUMNS = ['beneficiary_name', 'account_no', 'ifsc', 'amount', 'narration'];

export async function settingsOf(orgId: string, db?: Db): Promise<HrSettings> {
  let s = await queryOne(`SELECT * FROM hr_settings WHERE org_id = $1`, [orgId], db);
  if (!s) { await exec(`INSERT IGNORE INTO hr_settings (org_id) VALUES ($1)`, [orgId], db); s = await queryOne(`SELECT * FROM hr_settings WHERE org_id = $1`, [orgId], db); }
  return {
    company_name: s.company_name, company_email: s.company_email, company_phone: s.company_phone, company_address: s.company_address, company_website: s.company_website,
    departments: j<string[]>(s.departments, DEFAULT_DEPARTMENTS), designations: j<string[]>(s.designations, DEFAULT_DESIGNATIONS),
    earned_leave_days: Number(s.earned_leave_days), sick_leave_days: Number(s.sick_leave_days), casual_leave_days: Number(s.casual_leave_days), maternity_leave_days: Number(s.maternity_leave_days),
    wfh_needs_approval: !!s.wfh_needs_approval, pf_percent: Number(s.pf_percent), pf_wage_cap_paise: s.pf_wage_cap_paise == null ? null : Number(s.pf_wage_cap_paise),
    tds_slabs: j(s.tds_slabs, DEFAULT_SLABS), tds_rebate_upto_paise: Number(s.tds_rebate_upto_paise), tds_standard_deduction_paise: Number(s.tds_standard_deduction_paise),
    recognition_allowance: Number(s.recognition_allowance), recognition_approval_over: Number(s.recognition_approval_over),
    geofence_mode: (s.geofence_mode ?? 'off'), pt_enabled: !!s.pt_enabled, pt_slabs: j(s.pt_slabs, [] as { upto: number | null; amount: number }[]),
    pt_february_amount_paise: s.pt_february_amount_paise == null ? null : Number(s.pt_february_amount_paise),
    esi_enabled: !!s.esi_enabled, esi_employee_percent: Number(s.esi_employee_percent ?? 0.75), esi_employer_percent: Number(s.esi_employer_percent ?? 3.25), esi_wage_limit_paise: Number(s.esi_wage_limit_paise ?? 2100000),
    bank_file_columns: j<string[]>(s.bank_file_columns, DEFAULT_BANK_COLUMNS), encash_divisor: Number(s.encash_divisor ?? 30), comp_off_expiry_days: Number(s.comp_off_expiry_days ?? 60),
    ot_enabled: !!s.ot_enabled, ot_multiplier: Number(s.ot_multiplier ?? 1), payslip_email: !!s.payslip_email, wa_alerts: j(s.wa_alerts, {}),
    track_ping_seconds: Number(s.track_ping_seconds ?? 60), track_offline_alert_min: Number(s.track_offline_alert_min ?? 15), track_keep_days: Number(s.track_keep_days ?? 90),
    track_km_rate_paise: s.track_km_rate_paise == null ? null : Number(s.track_km_rate_paise), selfie_check_in: !!s.selfie_check_in,
    track_rates_paise: j(s.track_rates_paise, {}), daily_summary_manager: !!s.daily_summary_manager, leave_away_warn_pct: Number(s.leave_away_warn_pct ?? 30),
    regularization_limit: s.regularization_limit == null ? null : Number(s.regularization_limit), manager_approvals: !!s.manager_approvals,
    tds_old_slabs: j(s.tds_old_slabs, DEFAULT_OLD_SLABS), tds_old_rebate_upto_paise: Number(s.tds_old_rebate_upto_paise ?? 50000000), tds_old_standard_deduction_paise: Number(s.tds_old_standard_deduction_paise ?? 5000000),
    wa_self_service: !!s.wa_self_service, doc_remind_days: String(s.doc_remind_days ?? '30,7,0').split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 365),
    probation_months: Number(s.probation_months ?? 6), notice_days: Number(s.notice_days ?? 30), probation_notice_days: Number(s.probation_notice_days ?? 15),
    settle_within_days: Number(s.settle_within_days ?? 2), offer_approval: !!s.offer_approval,
    bank_layouts: j<BankLayout[]>(s.bank_layouts, []), bank_debit_account: s.bank_debit_account ?? null,
    pt_state_slabs: j(s.pt_state_slabs, {}), lwf_enabled: !!s.lwf_enabled, lwf_rules: j(s.lwf_rules, {}),
    challan_rates: { pf_admin_percent: 0.5, edli_percent: 0.5, ...j<Partial<{ pf_admin_percent: number; edli_percent: number }>>(s.challan_rates, {}) }, tan: s.tan ?? null,
    ot_min_minutes: Number(s.ot_min_minutes ?? 30), headcount_enforce: !!s.headcount_enforce,
    milestones_on: !!s.milestones_on, milestone_rewards: j(s.milestone_rewards, {}),
  };
}

export const allotmentOf = (s: HrSettings, t: LeaveType | (typeof BALANCE_TYPES)[number]) => t === 'earned' ? s.earned_leave_days : t === 'sick' ? s.sick_leave_days : t === 'casual' ? s.casual_leave_days : t === 'maternity' ? s.maternity_leave_days : 0;

export async function tzOf(orgId: string) { return (await orgInfo(orgId)).tz; }
export async function today(orgId: string) { return todayIn(await tzOf(orgId)); }

/** The employee's HR profile, or 404. Only active/inactive profiles of this organization. */
export async function employeeOf(orgId: string, userId: string, db?: Db) {
  const e = await queryOne(`SELECT e.*, u.full_name, u.email FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, userId], db);
  if (!e) throw notFound('Employee profile');
  return e;
}
/** For the employee's own pages: a clear message when HR has not added them yet. */
export async function selfOf(orgId: string, userId: string) {
  const e = await queryOne(`SELECT e.*, u.full_name, u.email FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, userId]);
  if (!e) throw badRequest('HR has not added you as an employee yet. Ask your HR manager to add you in HRMS SJ.');
  if (e.status === 'exited') throw badRequest('Your employee profile is closed.');
  return e;
}

/** One line in the employee's activity timeline. */
export async function act(orgId: string, userId: string, actorId: string | null, action: string, detail?: string | null, db?: Db) {
  await exec(`INSERT INTO hr_activity (org_id, user_id, actor_id, action, detail) VALUES ($1,$2,$3,$4,$5)`, [orgId, userId, actorId, action, detail?.slice(0, 500) ?? null], db);
}
export async function tell(orgId: string, userIds: string[], title: string, body?: string | null, link = '/hrms') {
  if (userIds.length) await notifyUsers(pool, { orgId, userIds, kind: 'hr', title, body, link }).catch(() => undefined);
}
/** Everyone who runs HR in the organization (to tell them about new requests). */
export async function hrPeople(orgId: string): Promise<string[]> {
  return (await query(`SELECT DISTINCT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id
     WHERE ur.org_id = $1 AND r.code IN ('hr_manager','org_admin','owner') AND u.status = 'active' AND u.deleted_at IS NULL`, [orgId])).map((r: any) => r.user_id);
}

/** Everyone who may confirm payroll (owners and admins by default): they approve salary changes, loans and offers. */
export async function confirmers(orgId: string): Promise<string[]> {
  return (await query(`SELECT DISTINCT ur.user_id FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions pe ON pe.id = rp.permission_id JOIN users u ON u.id = ur.user_id
     WHERE ur.org_id = $1 AND pe.code = 'hr:payroll_confirm' AND u.status = 'active' AND u.deleted_at IS NULL`, [orgId])).map((r: any) => r.user_id);
}

// ------------------------------------------------------------------ dates
export const ymd = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (date: string, n: number) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
export const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const weekOffs = (csv: string | null | undefined) => new Set(String(csv ?? '').split(',').filter((x) => x !== '').map(Number));
export const monthDays = (m: string) => { const [y, mm] = m.split('-').map(Number); const n = new Date(Date.UTC(y!, mm!, 0)).getUTCDate(); return Array.from({ length: n }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`); };
export async function holidaySet(orgId: string, from: string, to: string, db?: Db) {
  return new Set((await query(`SELECT DATE_FORMAT(holiday_on, '%Y-%m-%d') AS d FROM hr_holidays WHERE org_id = $1 AND holiday_on BETWEEN $2 AND $3 AND kind <> 'optional'`, [orgId, from, to], db)).map((r: any) => r.d as string));
}
/** Working days between two dates (inclusive) for an employee: not a week-off, not a holiday. */
export function workingDates(from: string, to: string, offs: Set<number>, holidays: Set<string>) {
  const out: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) if (!offs.has(weekday(d)) && !holidays.has(d)) out.push(d);
  return out;
}
/** Local HH:MM of a UTC instant. */
export const localHM = (at: Date | string, tz: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(at));
export const toMin = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h! * 60 + (m ?? 0); };

// ------------------------------------------------------------------ pay
/** Yearly income tax estimate under the slabs in Settings (with the standard deduction and the rebate limit). Rupee amounts in paise. */
export function yearlyTaxPaise(grossYearPaise: number, s: Pick<HrSettings, 'tds_slabs' | 'tds_rebate_upto_paise' | 'tds_standard_deduction_paise'>) {
  const taxable = Math.max(grossYearPaise - s.tds_standard_deduction_paise, 0);
  if (taxable <= s.tds_rebate_upto_paise) return 0;
  let tax = 0; let lower = 0;
  for (const slab of [...s.tds_slabs].sort((a, b) => (a.upto ?? Infinity) - (b.upto ?? Infinity))) {
    const upper = slab.upto == null ? Infinity : slab.upto * 100;
    if (taxable > lower) tax += (Math.min(taxable, upper) - lower) * (slab.rate / 100);
    lower = upper; if (taxable <= upper) break;
  }
  return Math.round(tax * 1.04);                     // with 4% health and education cess
}
export function pfPaise(basicPaise: number, s: Pick<HrSettings, 'pf_percent' | 'pf_wage_cap_paise'>) {
  const base = s.pf_wage_cap_paise == null ? basicPaise : Math.min(basicPaise, s.pf_wage_cap_paise);
  return Math.round(base * s.pf_percent / 100);
}

/** Professional tax for a month's gross, from the state's slabs in Settings (none when switched off). February may differ. */
export function ptPaise(grossPaise: number, month: string, s: Pick<HrSettings, 'pt_enabled' | 'pt_slabs' | 'pt_february_amount_paise'>) {
  if (!s.pt_enabled || !s.pt_slabs.length) return 0;
  const slab = [...s.pt_slabs].sort((a, b) => (a.upto ?? Infinity) - (b.upto ?? Infinity)).find((x) => x.upto == null || grossPaise <= x.upto * 100);
  const amount = slab ? Math.round(slab.amount * 100) : 0;
  return amount > 0 && month.endsWith('-02') && s.pt_february_amount_paise != null ? s.pt_february_amount_paise : amount;
}
/** Phase 61: professional tax by the employee's work state when HR set slabs for it; otherwise the organization's own slabs. */
export function ptFor(state: string | null | undefined, grossPaise: number, month: string, s: HrSettings) {
  const st = state ? s.pt_state_slabs[state] : undefined;
  if (s.pt_enabled && st && st.slabs?.length) return ptPaise(grossPaise, month, { pt_enabled: true, pt_slabs: st.slabs, pt_february_amount_paise: st.february_amount == null ? null : Math.round(st.february_amount * 100) });
  return ptPaise(grossPaise, month, s);
}
/** Phase 61: labour welfare fund for the month: the state's rule (or the "*" rule), only in the months it is due. */
export function lwfFor(state: string | null | undefined, month: string, earnedPaise: number, s: HrSettings) {
  if (!s.lwf_enabled || earnedPaise <= 0) return { employee: 0, employer: 0 };
  const r = (state && s.lwf_rules[state]) || s.lwf_rules['*'];
  if (!r || !r.months?.includes(Number(month.slice(5, 7)))) return { employee: 0, employer: 0 };
  return { employee: Math.round(Number(r.employee) * 100), employer: Math.round(Number(r.employer) * 100) };
}
/** ESI on the gross actually earned, for people whose full monthly gross is within the wage limit. Employee share and employer share. */
export function esiPaise(fullGrossPaise: number, earnedPaise: number, s: Pick<HrSettings, 'esi_enabled' | 'esi_employee_percent' | 'esi_employer_percent' | 'esi_wage_limit_paise'>) {
  if (!s.esi_enabled || fullGrossPaise > s.esi_wage_limit_paise || earnedPaise <= 0) return { employee: 0, employer: 0 };
  return { employee: Math.ceil(earnedPaise * s.esi_employee_percent / 100 / 100) * 100, employer: Math.ceil(earnedPaise * s.esi_employer_percent / 100 / 100) * 100 };
}
/** Does the caller hold the role? (roles come with the signed-in user) */
export const hasRole = (req: { user?: { roles?: string[]; isSuperAdmin?: boolean } }, ...codes: string[]) => !!req.user?.isSuperAdmin || codes.some((c) => req.user?.roles?.includes(c));
export const mask = (acct: string | null | undefined) => (acct ? `••••${String(acct).slice(-4)}` : null);
