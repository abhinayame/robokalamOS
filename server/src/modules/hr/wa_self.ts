import { query, queryOne } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { LEAVE_LABEL, LEAVE_TYPES, settingsOf, today, tzOf, type LeaveType } from './common.js';
import { balances, monthView } from './logic.js';

/**
 * Phase 59: staff self-service on WhatsApp. Only for a message that starts with "HR", from a number an employee saved in HRMS SJ and
 * switched WhatsApp on for themselves, in an organization where HR turned self-service on. The reply is a normal reply inside the
 * 24-hour window the employee's own message opened (no template, no bulk sending). Leave goes through the same rules as the website.
 */
const HELP = ['HR BALANCE – leave left', 'HR LEAVE casual 2027-01-05 2027-01-06 reason – apply for leave (dates YYYY-MM-DD or DD-MM-YYYY; one date for one day)',
  'HR ATTENDANCE – this month so far', 'HR PAYSLIP – your last salary'].join('\n');
const dateIn = (s: string) => { let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/); if (m) return `${m[1]}-${m[2]}-${m[3]}`; m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/); return m ? `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : null; };
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** Who this number is, if it is an opted-in employee where self-service is on. */
async function employeeByPhone(phone: string, orgId: string | null) {
  const digits = phone.replace(/\D/g, '').slice(-10); if (digits.length < 10) return null;
  const rows = await query(`SELECT e.org_id, e.user_id, u.full_name, e.wa_phone FROM hr_employees e JOIN users u ON u.id = e.user_id
     WHERE e.wa_opt_in_at IS NOT NULL AND e.status = 'active' AND u.status = 'active' AND u.deleted_at IS NULL AND RIGHT(REGEXP_REPLACE(e.wa_phone, '[^0-9]', ''), 10) = $1 ${orgId ? 'AND e.org_id = $2' : ''}`,
    [digits, ...(orgId ? [orgId] : [])]);
  for (const r of rows) if ((await settingsOf(r.org_id)).wa_self_service) return r;
  return null;
}

/** The reply text for one command (pure enough to test without WhatsApp). */
export async function answerHr(orgId: string, userId: string, fullName: string, text: string): Promise<string> {
  const words = text.trim().split(/\s+/); const cmd = (words[1] ?? '').toUpperCase();
  const first = fullName.split(' ')[0];
  if (cmd === 'BALANCE') {
    const s = await settingsOf(orgId); const year = Number((await today(orgId)).slice(0, 4));
    const b = await balances(orgId, userId, year, s);
    return [`Hi ${first}, your leave left in ${year}:`, ...b.filter((x) => x.allotted > 0 || x.used > 0).map((x) => `• ${LEAVE_LABEL[x.leave_type as LeaveType]}: ${x.left} day(s)${x.pending ? ` (${x.pending} waiting for approval)` : ''}`)].join('\n');
  }
  if (cmd === 'LEAVE') {
    const type = (words[2] ?? '').toLowerCase().replace(/[^a-z_]/g, '').replace(/^comp$|^compoff$/, 'comp_off') as LeaveType;
    if (!(LEAVE_TYPES as readonly string[]).includes(type)) return `Say the kind of leave: ${LEAVE_TYPES.join(', ')}.\nExample: HR LEAVE casual 2027-01-05 2027-01-06 family function`;
    const from = dateIn(words[3] ?? ''); if (!from) return 'Give the first day as YYYY-MM-DD or DD-MM-YYYY.\nExample: HR LEAVE sick 05-01-2027 fever';
    const maybeTo = dateIn(words[4] ?? ''); const to = maybeTo ?? from; const reason = words.slice(maybeTo ? 5 : 4).join(' ').trim();
    if (reason.length < 3) return 'Add a short reason at the end.\nExample: HR LEAVE casual 2027-01-05 family function';
    if (to < from) return 'The last day is before the first day.';
    if (from < await today(orgId)) return 'Apply for today or a later day. For past days, ask HR.';
    try {
      const { applyLeave } = await import('./self.js');
      const r = await applyLeave(orgId, userId, { leave_type: type, from_date: from, to_date: to, half_day: false, reason: reason.slice(0, 500) });
      return `Applied: ${LEAVE_LABEL[type]} ${from}${to !== from ? ` to ${to}` : ''} (${r.days} working day(s)). It is waiting for approval; you will be told when it is decided.`;
    } catch (e: any) { return `Not applied: ${e?.message ?? 'something went wrong'}`; }
  }
  if (cmd === 'ATTENDANCE') {
    const e = await queryOne(`SELECT e.*, u.full_name FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, userId]);
    const d = await today(orgId); const v = await monthView(orgId, e, d.slice(0, 7), await tzOf(orgId), d);
    return `${first}, ${d.slice(0, 7)} so far: ${v.totals.present} present, ${v.totals.wfh} WFH, ${v.totals.leave} leave, ${v.totals.absent} absent, ${v.totals.late} late.`;
  }
  if (cmd === 'PAYSLIP' || cmd === 'SALARY') {
    const p = await queryOne(`SELECT pay_month, net_paise, paid_at FROM hr_payroll WHERE org_id = $1 AND user_id = $2 AND status = 'paid' ORDER BY pay_month DESC LIMIT 1`, [orgId, userId]);
    if (!p) return 'No paid salary is recorded yet.';
    return `Your ${p.pay_month} salary: net ${rupees(Number(p.net_paise))}, paid. Download the payslip in HRMS SJ → My pay (it is not sent over WhatsApp).`;
  }
  return `Hi ${first}. You can send:\n${HELP}`;
}

/** The inbound hook: returns true when the message was an HR command from an opted-in employee and was answered. */
export async function handleHrInbound(m: { phone: string; text: string; orgId: string | null }) {
  if (!/^\s*hr\b/i.test(m.text ?? '')) return false;
  try {
    const e = await employeeByPhone(m.phone, m.orgId); if (!e) return false;
    const reply = await answerHr(e.org_id, e.user_id, e.full_name, m.text);
    const { send } = await import('../bots/runtime.js');
    await send(m.phone, { type: 'text', text: reply }, { orgId: e.org_id });
    return true;
  } catch (err: any) { logger.warn({ err: err?.message }, 'HR WhatsApp self-service failed'); return false; }
}
