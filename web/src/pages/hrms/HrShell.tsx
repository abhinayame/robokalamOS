import { Link, NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../../auth';

/**
 * The HRMS frame: a module bar across the top of every HRMS page (My space, Overview, People, Time & leave, Payroll, Performance,
 * Field, Settings), with the open module's pages as a second row. Pages are the same routes as the sidebar; only people allowed
 * to open a page see it here. The sidebar is unchanged.
 */
type Page = { to: string; label: string; perm: string; end?: boolean };
type Module = { id: string; label: string; icon: string; pages: Page[] };
const SELF = 'hr:self'; const READ = 'hr:read';
export const HR_MODULES: Module[] = [
  { id: 'me', label: 'My space', icon: '🏠', pages: [
    { to: '/hrms/me', label: 'Home', perm: SELF, end: true }, { to: '/hrms/me/attendance', label: 'Attendance', perm: SELF }, { to: '/hrms/me/leave', label: 'Leave', perm: SELF },
    { to: '/hrms/me/payslips', label: 'Payslips', perm: SELF }, { to: '/hrms/me/claims', label: 'Claims', perm: SELF }, { to: '/hrms/me/tax', label: 'Tax', perm: SELF }, { to: '/hrms/me/salary', label: 'Salary & Form 16', perm: SELF }, { to: '/hrms/me/loans', label: 'Loans', perm: SELF },
    { to: '/hrms/me/documents', label: 'Documents', perm: SELF }, { to: '/hrms/me/letters', label: 'Letters', perm: SELF }, { to: '/hrms/me/tasks', label: 'Tasks', perm: SELF },
    { to: '/hrms/me/targets', label: 'Targets', perm: SELF }, { to: '/hrms/me/reviews', label: 'Reviews', perm: SELF }, { to: '/hrms/me/feedback', label: 'Feedback', perm: SELF }, { to: '/hrms/me/roster', label: 'Roster', perm: SELF },
    { to: '/hrms/me/team', label: 'My team', perm: SELF }, { to: '/hrms/me/plan', label: 'Plan today', perm: SELF }, { to: '/hrms/me/tracking', label: 'Tracking & visits', perm: SELF },
    { to: '/hrms/me/checklist', label: 'Checklist', perm: SELF }, { to: '/hrms/me/assets', label: 'Assets', perm: SELF }, { to: '/hrms/me/exit', label: 'Probation & notice', perm: SELF }, { to: '/hrms/me/interviews', label: 'Interviews', perm: SELF }, { to: '/hrms/me/surveys', label: 'Surveys', perm: SELF },
    { to: '/hrms/me/announcements', label: 'Notices', perm: SELF }, { to: '/hrms/me/helpdesk', label: 'Ask HR', perm: SELF },
    { to: '/hrms/me/timesheet', label: 'Timesheet', perm: SELF }, { to: '/hrms/me/extra-time', label: 'Extra time', perm: SELF }, { to: '/hrms/me/travel', label: 'Travel', perm: SELF }, { to: '/hrms/me/cover', label: 'Cover a class', perm: SELF },
    { to: '/hrms/me/12bb', label: 'Form 12BB', perm: SELF }, { to: '/hrms/me/skills', label: 'Skills', perm: SELF }, { to: '/hrms/me/exit-interview', label: 'Exit interview', perm: SELF }] },
  { id: 'overview', label: 'Overview', icon: '▦', pages: [
    { to: '/hrms/dashboard', label: 'Dashboard', perm: READ }, { to: '/hrms/analytics', label: 'Analytics', perm: READ }, { to: '/hrms/org-chart', label: 'Org chart', perm: `${SELF}|${READ}` },
    { to: '/hrms/recognition', label: 'Recognition', perm: `${SELF}|${READ}` }, { to: '/hrms/announcements', label: 'Notices', perm: READ }, { to: '/hrms/attrition', label: 'Exits & attrition', perm: READ }, { to: '/hrms/trainer-profit', label: 'Trainer profit', perm: `${READ}|hr:payroll_confirm` }] },
  { id: 'people', label: 'People', icon: '👥', pages: [
    { to: '/hrms/employees', label: 'Employees', perm: READ }, { to: '/hrms/hiring', label: 'Hiring', perm: READ }, { to: '/hrms/onboarding', label: 'Joining & exit', perm: READ }, { to: '/hrms/lifecycle', label: 'Probation & notice', perm: READ }, { to: '/hrms/assets', label: 'Assets', perm: READ },
    { to: '/hrms/letters', label: 'Letters', perm: READ }, { to: '/hrms/helpdesk', label: 'Helpdesk', perm: READ }, { to: '/hrms/surveys', label: 'Surveys', perm: READ }, { to: '/hrms/pulse', label: 'Pulse', perm: READ }, { to: '/hrms/headcount', label: 'Headcount plan', perm: READ }, { to: '/hrms/skills', label: 'Skills', perm: READ }, { to: '/hrms/milestones', label: 'Milestones', perm: READ }] },
  { id: 'time', label: 'Time & leave', icon: '🗓️', pages: [
    { to: '/hrms/attendance', label: 'Attendance board', perm: READ }, { to: '/hrms/attendance-calendar', label: 'Month calendar', perm: READ }, { to: '/hrms/approvals', label: 'Approvals', perm: READ },
    { to: '/hrms/leave-calendar', label: 'Leave calendar', perm: READ }, { to: '/hrms/roster', label: 'Shifts & roster', perm: READ }, { to: '/hrms/places', label: 'Locations & machines', perm: READ },
    { to: '/hrms/approval-chains', label: 'Approval chains', perm: `${SELF}|${READ}` }, { to: '/hrms/timesheets', label: 'Timesheets', perm: READ }, { to: '/hrms/extra-time', label: 'Extra time', perm: READ }, { to: '/hrms/travel', label: 'Travel', perm: READ }, { to: '/hrms/substitutes', label: 'Substitutes', perm: READ }] },
  { id: 'pay', label: 'Payroll', icon: '💰', pages: [
    { to: '/hrms/payroll', label: 'Payroll', perm: `${READ}|hr:payroll_confirm` }, { to: '/hrms/money', label: 'Claims, advances & exits', perm: READ }, { to: '/hrms/loans', label: 'Loans', perm: READ },
    { to: '/hrms/salary-changes', label: 'Salary changes', perm: READ }, { to: '/hrms/tax', label: 'Tax, bonuses & PF', perm: READ }, { to: '/hrms/form16', label: 'Form 16', perm: READ },
    { to: '/hrms/bank-file', label: 'Bank file', perm: `${READ}|hr:payroll_confirm` }, { to: '/hrms/statutory', label: 'Statutory & 24Q', perm: READ }, { to: '/hrms/12bb', label: 'Form 12BB', perm: READ }] },
  { id: 'perf', label: 'Performance', icon: '🎯', pages: [
    { to: '/hrms/reviews', label: 'Reviews & goals', perm: READ }, { to: '/hrms/targets', label: 'Targets & incentives', perm: READ }, { to: '/hrms/tasks', label: 'Team tasks', perm: READ },
    { to: '/hrms/training', label: 'Training', perm: READ }, { to: '/hrms/okrs', label: 'OKRs', perm: `${SELF}|${READ}` }, { to: '/hrms/nine-box', label: 'Talent grid', perm: READ }] },
  { id: 'field', label: 'Field', icon: '🛰️', pages: [
    { to: '/hrms/tracking', label: 'Live tracking', perm: READ }, { to: '/hrms/beats', label: 'Day plans', perm: READ }, { to: '/hrms/field-setup', label: 'Field setup', perm: READ }] },
  { id: 'settings', label: 'Settings', icon: '⚙️', pages: [
    { to: '/hrms/settings', label: 'HR settings', perm: READ }, { to: '/hrms/people-rules', label: 'People rules', perm: READ }] },
];

const matches = (path: string, p: Page) => (p.end ? path === p.to : path === p.to || path.startsWith(`${p.to}/`));
/** The module and page a path belongs to (longest match wins, so /hrms/me/leave is "Leave", not "Home"). */
export function hrWhere(path: string): { module?: Module; page?: Page } {
  let best: { module?: Module; page?: Page } = {};
  for (const m of HR_MODULES) for (const p of m.pages) if (matches(path, p) && (!best.page || p.to.length > best.page.to.length)) best = { module: m, page: p };
  return best;
}

export function HrModuleBar() {
  const { canAny } = useAuth(); const { pathname } = useLocation();
  const path = pathname.toLowerCase().replace(/\/$/, '');
  const ok = (p: Page) => canAny(...p.perm.split('|'));
  const mods = HR_MODULES.map((m) => ({ ...m, pages: m.pages.filter(ok) })).filter((m) => m.pages.length);
  if (!mods.length) return null;
  const here = hrWhere(path).module; const open = mods.find((m) => m.id === here?.id);
  return <nav className="hr-modbar" aria-label="HRMS modules">
    <div className="hr-mods" role="tablist">
      <span className="hr-logo" aria-hidden>HR</span>
      {mods.map((m) => <Link key={m.id} to={m.pages[0]!.to} role="tab" aria-selected={open?.id === m.id} className={`hr-mod${open?.id === m.id ? ' on' : ''}`}>
        <span aria-hidden>{m.icon}</span>{m.label}</Link>)}
    </div>
    {open && open.pages.length > 1 && <div className="hr-subs">{open.pages.map((p) =>
      <NavLink key={p.to} to={p.to} end={p.end} className={({ isActive }) => `hr-sub${isActive ? ' on' : ''}`}>{p.label}</NavLink>)}</div>}
  </nav>;
}

const AV_COLORS = ['#2563eb', '#7c3aed', '#0891b2', '#059669', '#d97706', '#db2777', '#4f46e5', '#0d9488'];
/** Initials on a colour picked from the name, so the same person always gets the same colour. */
export function HrAvatar({ name, size = 34 }: { name: string; size?: number }) {
  const parts = (name || '?').trim().split(/\s+/); const ini = ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1]![0] : '')).toUpperCase();
  let h = 0; for (const c of name || '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return <span className="hr-av" aria-hidden style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: AV_COLORS[h % AV_COLORS.length] }}>{ini}</span>;
}
