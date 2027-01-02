import { BrandMark, useBrand, useInstall } from '../brand';
import { setStaffLang, st, staffLang } from '../staffLang';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Bell } from './Bell';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { HrModuleBar } from '../pages/hrms/HrShell';
import { EngageModuleBar, isEngagePath } from '../pages/EngageShell';
import { SectionBar, SectionCtx, type Section } from './section';
import { api } from '../api';
import { useAuth } from '../auth';
import { Avatar } from './ui';
import { Icon, iconFor } from './Icon';
import { useTableCards } from './tableCards';
import { flushQueue, onQueueChange, queued, type FlushResult } from '../offlineQueue';

const mainEl = () => document.getElementById('main');

interface Item { to: string; label: string; icon: string; perm?: string; roles?: string[]; end?: boolean }
interface Group { label: string; items: Item[] }

/** Each part of the menu has its own colour (heading, icon tile, highlight), so people find their way by colour as well as by name. */
const HUE: Record<string, string> = {
  Overview: '#4f46e5', Learners: '#2563eb', Batches: '#0d9488', Classroom: '#ea580c', 'My learning': '#9333ea', Certificates: '#e11d48',
  Finance: '#a16207', CRM: '#c026d3', 'WhatsApp Engage': '#15803d', Communication: '#0284c7', Insights: '#4338ca', Operations: '#78716c',
  People: '#b45309', 'HRMS SJ': '#E8352A', Settings: '#475569', Platform: '#334155',
};
const STAFF = ['super_admin', 'owner', 'org_admin', 'branch_admin', 'counsellor', 'accountant', 'teacher', 'marketing_manager', 'sales_manager', 'support_manager', 'agent', 'analyst', 'developer', 'hr_manager'];
const GROUPS: Group[] = [
  { label: 'Overview', items: [{ to: '/', label: 'Dashboard', icon: '▦', end: true }, { to: '/owner-alerts', label: 'Owner alerts', icon: '🚨', perm: 'org:manage' }, { to: '/owner', label: 'Today (phone view)', icon: '📱', perm: 'dashboard:view|fee:read|crm:read|hr:read' }] },
  { label: 'Learners', items: [
    { to: '/learners', label: 'All Learners', icon: '👥', perm: 'learner:read' },
    { to: '/school-grades', label: 'School grades', icon: '🎒', perm: 'learner:read' },
    { to: '/parents', label: 'Parents', icon: '🧑‍🧒', perm: 'parent:read' },
    { to: '/family', label: 'Family desk', icon: '👨‍👩‍👧', perm: 'attendance:read' },
    { to: '/syllabus-progress', label: 'Syllabus progress', icon: '📘', perm: 'attendance:read' },
    { to: '/learners/import', label: 'Import learners', icon: '📥', perm: 'learner:create' },
  ] },
  { label: 'Batches', items: [
    { to: '/batches', label: 'All Batches', icon: '🗂️', perm: 'batch:read', end: true },
    { to: '/batches?status=active', label: 'Active', icon: 'play', perm: 'batch:read' },
    { to: '/batches?status=upcoming', label: 'Upcoming', icon: 'calendar', perm: 'batch:read' },
    { to: '/batches?status=completed', label: 'Completed', icon: 'check', perm: 'batch:read' },
  ] },
  { label: 'Classroom', items: [{ to: '/messages', label: 'Messages', icon: '💬', perm: 'chat:use' }, { to: '/classroom', label: 'Classroom', icon: '🏫', perm: 'classroom:read' }, { to: '/assignments', label: 'Assignments', icon: '📝', roles: ['learner', 'parent'] }, { to: '/portal', label: 'Family portal', icon: '👨‍👩‍👧', roles: ['parent'] }, { to: '/achievements', label: 'Achievements', icon: '🏅', roles: ['learner', 'parent'] }, { to: '/gamification', label: 'Gamification', icon: '🏅', perm: 'gamification:award' }, { to: '/progress', label: 'Progress reports', icon: '📊', perm: 'classroom:manage' }, { to: '/term-reports', label: 'Term report cards', icon: '📄', perm: 'classroom:read' }, { to: '/ptm', label: 'Parent meetings', icon: '🤝', perm: 'classroom:manage' }, { to: '/lesson-plans', label: 'Lesson plans (AI)', icon: '🧑‍🏫', perm: 'classroom:manage' }, { to: '/highlights', label: 'Weekly highlights', icon: '✨', perm: 'classroom:manage' }, { to: '/portfolio/review', label: 'Portfolio review', icon: '🖼️', perm: 'portfolio:review' }, { to: '/tools/skills', label: 'Skill levels', icon: '🏅', perm: 'classroom:read|lms:read' }, { to: '/tools/recordings', label: 'Class recordings', icon: '🎬', perm: 'classroom:read' }, { to: '/tools/helper', label: 'Homework helper', icon: '🤖', perm: 'lms:read|org:manage' } ] },
  { label: 'My learning', items: [{ to: '/learn', label: 'My courses', icon: '📚', roles: ['learner', 'teacher', 'counsellor', 'accountant', 'org_admin', 'branch_admin', 'super_admin'] }, { to: '/catalog', label: 'Course catalog', icon: '🔎', perm: 'lms:learn' }, { to: '/timetable', label: 'Timetable', icon: '🗓️' }, { to: '/classes', label: 'My Classes', icon: '📅', roles: ['learner', 'parent'] }, { to: '/my-certificates', label: 'My certificates', icon: '🎓', roles: ['learner', 'parent'] }, { to: '/my-report', label: 'Progress report', icon: '📊', roles: ['learner', 'parent'] }, { to: '/my-portfolio', label: 'My projects', icon: '🤖', roles: ['learner', 'parent'] }] },
  { label: 'Certificates', items: [{ to: '/question-bank', label: 'Question bank', icon: '❓', perm: 'qbank:manage' }, { to: '/courses', label: 'Courses (LMS)', icon: '📚', perm: 'lms:read' }, { to: '/certificates', label: 'Certificates', icon: '🎓', perm: 'cert:read' }] },
  { label: 'Finance', items: [{ to: '/fees', label: 'Fees', icon: '💰', perm: 'fee:read' }, { to: '/emi', label: 'EMI options', icon: '💳', perm: 'fee:read' }, { to: '/my-fees', label: 'My fees', icon: '🧾', roles: ['learner', 'parent'] }, { to: '/expenses', label: 'Expenses & profit', icon: '🧮', perm: 'ops:read' }, { to: '/branch-compare', label: 'Branch comparison', icon: '🏢', perm: 'ops:read' }, { to: '/franchise', label: 'Franchise centres', icon: '🏬', perm: 'ops:read' }, { to: '/tools/wallet', label: 'Wallet & UPI QR', icon: '👛', perm: 'fee:read' }, { to: '/tools/discounts', label: 'Discount approvals', icon: '🏷️', perm: 'fee:discount|fee:discount_approve' }, { to: '/tools/forecast', label: 'Cash-flow forecast', icon: '📉', perm: 'fee:read|report:read' }, { to: '/tools/einvoices', label: 'E-invoices (IRN)', icon: '🧾', perm: 'fee:read' } ] },
  { label: 'CRM', items: [{ to: '/sales', label: 'Sales hub', icon: '🚀', perm: 'crm:read' }, { to: '/calls', label: 'Calls & Lead Ads', icon: '☁️', perm: 'crm:read' }, { to: '/ad-autopilot', label: 'Ad Autopilot', icon: '🎯', perm: 'crm:read' }, { to: '/crm', label: 'Leads', icon: '🎯', perm: 'crm:read', end: true }, { to: '/crm/follow-ups', label: 'Follow-ups', icon: '🔁', perm: 'crm:read' }, { to: '/demo', label: 'Demo classes', icon: '🎈', perm: 'crm:read', end: true }, { to: '/demo/keep', label: 'Keep families', icon: '🔁', perm: 'crm:read' }, { to: '/schools-pipeline', label: 'School pipeline', icon: '🏫', perm: 'crm:read' }, { to: '/growth/pages', label: 'Landing pages', icon: '🌐', perm: 'crm:read' }, { to: '/growth/campaigns', label: 'Campaign results', icon: '📈', perm: 'crm:read' }, { to: '/demo/my', label: 'My demo sessions', icon: '👩‍🏫', perm: 'demo:host' }, { to: '/demo/hours', label: 'Demo hours', icon: '🗓️', perm: 'demo:host' }, { to: '/tools/lead-roi', label: 'Lead source return', icon: '💹', perm: 'crm:read' }, { to: '/tools/counselling', label: 'Counselling booking', icon: '🗓️', perm: 'crm:read' }, { to: '/tools/duplicates', label: 'Duplicate learners', icon: '🧬', perm: 'learner:read' } ] },
  { label: 'WhatsApp Engage', items: [{ to: '/engage', label: 'Overview', icon: '📊', perm: 'engage:read', end: true }, { to: '/engage/contacts', label: 'Contacts', icon: 'phone', perm: 'engage:read' }, { to: '/engage/campaigns', label: 'Campaigns', icon: '🚀', perm: 'engage:read' }, { to: '/engage/workflows', label: 'Workflows', icon: '🧭', perm: 'engage:read' }, { to: '/engage/agents', label: 'AI agents', icon: '✨', perm: 'engage:read' }, { to: '/engage/shop', label: 'Shop & orders', icon: '🛒', perm: 'engage:read' }, { to: '/engage/links', label: 'Links & QR', icon: '🔗', perm: 'engage:read' }, { to: '/engage/forms', label: 'Form answers', icon: '📝', perm: 'engage:read' }, { to: '/engage/usage', label: 'Usage & spend', icon: '💳', perm: 'engage:read' }, { to: '/engage/reports', label: 'Reports', icon: '📈', perm: 'engage:read' }, { to: '/engage/api-campaigns', label: 'API campaigns', icon: '🔌', perm: 'engage:read' }, { to: '/engage/email', label: 'E-mail campaigns', icon: '✉️', perm: 'engage:read' }, { to: '/engage/auto-replies', label: 'Keywords & auto-replies', icon: '⚡', perm: 'engage:read' }, { to: '/engage/tags', label: 'Tags', icon: '🏷️', perm: 'engage:read' }, { to: '/engage/developers', label: 'Developers', icon: '🧩', perm: 'engage:manage|engage:developer' }, { to: '/bots/inbox', label: 'Team inbox', icon: '💬', perm: 'crm:read' }, { to: '/workshops', label: 'School workshops', icon: '🏫', perm: 'crm:read' }, { to: '/bots', label: 'WhatsApp bots', icon: '🤖', perm: 'crm:read', end: true }, { to: '/bots/broadcasts', label: 'Broadcasts', icon: '📣', perm: 'comms:read' }, { to: '/bots/sequences', label: 'Drip sequences', icon: '💧', perm: 'crm:read' }, { to: '/engage/templates', label: 'Templates', icon: '🧾', perm: 'engage:read' }, { to: '/engage/numbers', label: 'Numbers', icon: '📱', perm: 'engage:read' }, { to: '/engage/consent', label: 'Consent', icon: '✅', perm: 'engage:read' }, { to: '/engage/teams', label: 'Teams', icon: '🧑‍🤝‍🧑', perm: 'engage:read' }, { to: '/bots/scorecard', label: 'Team scorecard', icon: '⏱', perm: 'crm:read' }] },
  { label: 'Communication', items: [{ to: '/communication', label: 'Communication', icon: 'megaphone', perm: 'comms:announce' }] },
  { label: 'Insights', items: [{ to: '/analytics', label: 'Compare batches', icon: '📈', perm: 'report:read' }, { to: '/reports', label: 'Reports', icon: 'bars', perm: 'report:read' }] },
  { label: 'Operations', items: [{ to: '/ops?tab=branches', label: 'Branches', icon: '🏢', perm: 'ops:read' }, { to: '/holidays', label: 'Holiday calendar', icon: '🏖️', perm: 'calendar:manage' }, { to: '/competitions', label: 'Competitions & events', icon: '🏆', perm: 'events:manage' }, { to: '/ops?tab=stock', label: 'Kits & stock', icon: '📦', perm: 'inventory:read' }, { to: '/ops?tab=schools', label: 'School programmes', icon: '🏫', perm: 'ops:read' }, { to: '/ops?tab=accounts', label: 'Tally / Zoho export', icon: '📒', perm: 'ops:read' }, { to: '/tools/barcodes', label: 'Scan kits', icon: '🏷️', perm: 'inventory:read' }, { to: '/tools/audits', label: 'Branch audits', icon: '✅', perm: 'ops:audit|ops:read' } ] },
  { label: 'People', items: [{ to: '/teachers', label: 'Teachers', icon: '🎓', perm: 'teacher:read' }, { to: '/payroll', label: 'Teacher pay', icon: '💼', perm: 'payroll:read' }, { to: '/my-workshops', label: 'My school workshops', icon: '🏫', roles: ['teacher'] }, { to: '/library', label: 'Company library', icon: '📚', perm: 'library:read' }] },
  { label: 'HRMS SJ', items: [
    { to: '/hrms/me', label: 'My HR', icon: '🏠', perm: 'hr:self', end: true },
    { to: '/hrms/me/attendance', label: 'My attendance', icon: '🕘', perm: 'hr:self' },
    { to: '/hrms/me/leave', label: 'My leave', icon: '🏖️', perm: 'hr:self' },
    { to: '/hrms/me/documents', label: 'My documents', icon: '📄', perm: 'hr:self' },
    { to: '/hrms/me/tasks', label: 'My tasks', icon: '✅', perm: 'hr:self' },
    { to: '/hrms/me/payslips', label: 'My payslips', icon: '🧾', perm: 'hr:self' },
    { to: '/hrms/me/announcements', label: 'Notices & holidays', icon: '📣', perm: 'hr:self' },
    { to: '/hrms/me/claims', label: 'My expense claims', icon: '🧾', perm: 'hr:self' },
    { to: '/hrms/me/letters', label: 'My letters', icon: '✍️', perm: 'hr:self' },
    { to: '/hrms/me/reviews', label: 'My reviews', icon: '⭐', perm: 'hr:self' },
    { to: '/hrms/me/checklist', label: 'My checklist', icon: '☑️', perm: 'hr:self' },
    { to: '/hrms/me/interviews', label: 'Interviews I take', icon: '🎤', perm: 'hr:self' },
    { to: '/hrms/me/helpdesk', label: 'Ask HR', icon: '💬', perm: 'hr:self' },
    { to: '/hrms/me/tracking', label: 'My tracking & visits', icon: '📍', perm: 'hr:self' },
    { to: '/hrms/me/plan', label: 'My plan today', icon: '🗺️', perm: 'hr:self' },
    { to: '/hrms/me/team', label: 'My team', icon: '🧑‍🤝‍🧑', perm: 'hr:self' },
    { to: '/hrms/me/roster', label: 'My roster & team leave', icon: '📆', perm: 'hr:self' },
    { to: '/hrms/me/tax', label: 'My tax', icon: '🧮', perm: 'hr:self' },
    { to: '/hrms/me/targets', label: 'My targets', icon: '🎯', perm: 'hr:self' },
    { to: '/hrms/me/surveys', label: 'Surveys', icon: '🗳️', perm: 'hr:self' },
    { to: '/hrms/me/salary', label: 'My salary & Form 16', icon: '📈', perm: 'hr:self' },
    { to: '/hrms/me/loans', label: 'My loans & advances', icon: '💳', perm: 'hr:self' },
    { to: '/hrms/me/assets', label: 'My company assets', icon: '💻', perm: 'hr:self' },
    { to: '/hrms/me/feedback', label: 'Feedback', icon: '💬', perm: 'hr:self' },
    { to: '/hrms/me/exit', label: 'Probation & notice', icon: '📤', perm: 'hr:self' },
    { to: '/hrms/me/timesheet', label: 'My timesheet', icon: '⏱️', perm: 'hr:self' },
    { to: '/hrms/me/extra-time', label: 'My extra time', icon: '⏰', perm: 'hr:self' },
    { to: '/hrms/me/travel', label: 'My travel', icon: '🧳', perm: 'hr:self' },
    { to: '/hrms/me/cover', label: 'Cover a class', icon: '🔁', perm: 'hr:self' },
    { to: '/hrms/me/12bb', label: 'My Form 12BB', icon: '🧾', perm: 'hr:self' },
    { to: '/hrms/me/skills', label: 'My skills', icon: '🛠️', perm: 'hr:self' },
    { to: '/hrms/me/exit-interview', label: 'Exit interview', icon: '👋', perm: 'hr:self' },
    { to: '/hrms/okrs', label: 'OKRs', icon: '🎯', perm: 'hr:self|hr:read' },
    { to: '/hrms/approval-chains', label: 'Approval chains', icon: '⛓️', perm: 'hr:self|hr:read' },
    { to: '/hrms/org-chart', label: 'Org chart', icon: '🌳', perm: 'hr:self|hr:read' },
    { to: '/hrms/recognition', label: 'Recognition', icon: '🏅', perm: 'hr:self|hr:read' },
    { to: '/hrms/dashboard', label: 'HR dashboard', icon: '▦', perm: 'hr:read' },
    { to: '/hrms/employees', label: 'Employees', icon: '👥', perm: 'hr:read' },
    { to: '/hrms/attendance', label: 'Attendance board', icon: '🗓️', perm: 'hr:read' },
    { to: '/hrms/attendance-calendar', label: 'Attendance calendar', icon: '🟩', perm: 'hr:read' },
    { to: '/hrms/approvals', label: 'Approvals', icon: '✔️', perm: 'hr:read' },
    { to: '/hrms/tasks', label: 'Team tasks', icon: '📝', perm: 'hr:read' },
    { to: '/hrms/payroll', label: 'Payroll', icon: '💰', perm: 'hr:read|hr:payroll_confirm' },
    { to: '/hrms/tracking', label: 'Live tracking', icon: '🛰️', perm: 'hr:read' },
    { to: '/hrms/beats', label: 'Day plans', icon: '🗺️', perm: 'hr:read' },
    { to: '/hrms/field-setup', label: 'Field setup', icon: '🧭', perm: 'hr:read' },
    { to: '/hrms/roster', label: 'Shifts & roster', icon: '📆', perm: 'hr:read' },
    { to: '/hrms/leave-calendar', label: 'Leave calendar', icon: '🗓️', perm: 'hr:read' },
    { to: '/hrms/tax', label: 'Tax, bonuses & PF', icon: '🧮', perm: 'hr:read' },
    { to: '/hrms/targets', label: 'Targets & incentives', icon: '🎯', perm: 'hr:read' },
    { to: '/hrms/surveys', label: 'Staff surveys', icon: '🗳️', perm: 'hr:read' },
    { to: '/hrms/money', label: 'Claims, advances & exits', icon: '💳', perm: 'hr:read' },
    { to: '/hrms/loans', label: 'Loans & advances', icon: '🏦', perm: 'hr:read' },
    { to: '/hrms/salary-changes', label: 'Salary changes', icon: '📈', perm: 'hr:read' },
    { to: '/hrms/form16', label: 'Form 16', icon: '📄', perm: 'hr:read' },
    { to: '/hrms/assets', label: 'Company assets', icon: '💻', perm: 'hr:read' },
    { to: '/hrms/lifecycle', label: 'Probation, notice & exits', icon: '⏳', perm: 'hr:read' },
    { to: '/hrms/pulse', label: 'Pulse surveys', icon: '💓', perm: 'hr:read' },
    { to: '/hrms/hiring', label: 'Hiring', icon: '🧑‍💼', perm: 'hr:read' },
    { to: '/hrms/onboarding', label: 'Joining & exit checklists', icon: '📋', perm: 'hr:read' },
    { to: '/hrms/reviews', label: 'Reviews & goals', icon: '🎯', perm: 'hr:read' },
    { to: '/hrms/training', label: 'Staff training', icon: '🎓', perm: 'hr:read' },
    { to: '/hrms/letters', label: 'Letters', icon: '✉️', perm: 'hr:read' },
    { to: '/hrms/helpdesk', label: 'HR helpdesk', icon: '🛟', perm: 'hr:read' },
    { to: '/hrms/places', label: 'Work locations & machines', icon: '📍', perm: 'hr:read' },
    { to: '/tools/face', label: 'Face attendance', icon: '🙂', perm: 'hr:read' },
    { to: '/hrms/announcements', label: 'Post notices', icon: '📢', perm: 'hr:read' },
    { to: '/hrms/analytics', label: 'HR analytics', icon: '📈', perm: 'hr:read' },
    { to: '/hrms/settings', label: 'HR settings', icon: '⚙️', perm: 'hr:read' },
    { to: '/hrms/people-rules', label: 'People rules', icon: '📏', perm: 'hr:read' },
    { to: '/hrms/bank-file', label: 'Bank salary file', icon: '🏦', perm: 'hr:read|hr:payroll_confirm' },
    { to: '/hrms/statutory', label: 'Statutory & 24Q', icon: '🧾', perm: 'hr:read' },
    { to: '/hrms/12bb', label: 'Form 12BB', icon: '📑', perm: 'hr:read' },
    { to: '/hrms/timesheets', label: 'Timesheets', icon: '⏱️', perm: 'hr:read' },
    { to: '/hrms/extra-time', label: 'Extra time', icon: '⏰', perm: 'hr:read' },
    { to: '/hrms/travel', label: 'Travel', icon: '🧳', perm: 'hr:read' },
    { to: '/hrms/substitutes', label: 'Substitutes', icon: '🔁', perm: 'hr:read' },
    { to: '/hrms/nine-box', label: 'Talent grid & succession', icon: '🔲', perm: 'hr:read' },
    { to: '/hrms/headcount', label: 'Headcount plan', icon: '📊', perm: 'hr:read' },
    { to: '/hrms/skills', label: 'Skills & certificates', icon: '🛠️', perm: 'hr:read' },
    { to: '/hrms/milestones', label: 'Milestones', icon: '🎉', perm: 'hr:read' },
    { to: '/hrms/attrition', label: 'Exits & attrition', icon: '📉', perm: 'hr:read' },
    { to: '/hrms/trainer-profit', label: 'Trainer profit', icon: '💹', perm: 'hr:read|hr:payroll_confirm' },
  ] },
  { label: 'Settings', items: [
    { to: '/settings/catalog', label: 'Programs & Courses', icon: '📚', perm: 'catalog:read', roles: STAFF },
    { to: '/settings/tags', label: 'Tags', icon: '🏷️', perm: 'tag:read', roles: STAFF },
    { to: '/settings/users', label: 'Staff & Roles', icon: '🔑', perm: 'user:manage' },
    { to: '/settings/branding', label: 'Branding', icon: '🎨', perm: 'org:manage' },
    { to: '/settings/whatsapp-sign-in', label: 'WhatsApp sign-in', icon: '🔐', perm: 'org:manage' },
    { to: '/settings/reminders', label: 'Auto reminders', icon: '⏰', perm: 'comms:read' },
    { to: '/settings/privacy', label: "Children's data", icon: '🛡', perm: 'privacy:manage' },
    { to: '/settings/alerts', label: 'Alerts', icon: '🔔', perm: 'org:manage' },
    { to: '/settings/security', label: 'Sign-in security', icon: '🔐', perm: 'org:manage' },
    { to: '/settings/audit', label: 'Audit Log', icon: 'history', perm: 'audit:read' },
    { to: '/settings/billing', label: 'Plan & billing', icon: '💳', perm: 'billing:read' },
    { to: '/settings/system', label: 'System Status', icon: '🩺', perm: 'system:read' },
    { to: '/tools/import', label: 'Import wizard', icon: '🧩', perm: 'learner:create|hr:manage' },
    { to: '/tools/export', label: 'Download all data', icon: '📦', perm: 'data:export' },
    { to: '/tools/preferences', label: 'My preferences', icon: '🧑‍💻' },
  ] },
  { label: 'Platform', items: [{ to: '/organizations', label: 'Organizations', icon: '🏢', roles: ['super_admin'] }, { to: '/platform/billing', label: 'Plans & subscriptions', icon: '💳', roles: ['super_admin'] }, { to: '/platform/health', label: 'Platform health', icon: '📡', roles: ['super_admin'] }, { to: '/tools/status', label: 'Status page notices', icon: '🟢', roles: ['super_admin'] } ] },
];

export default function Layout(): ReactNode {
  useTableCards(mainEl);
  // Phase 63: the staff language saved on the account (My preferences) follows the person to a new browser
  useEffect(() => { let gone = false; api.get('/api/p63/me/prefs').then((r) => { const l = r.data?.ui_lang; if (!gone && l && l !== staffLang()) { setStaffLang(l); window.location.reload(); } }).catch(() => undefined); return () => { gone = true; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const { me, can, canAny, hasRole, logout, offline, activeOrg, chooseOrg } = useAuth();
  const { brand } = useBrand();
  const inst = useInstall();
  const [open, setOpen] = useState(false);
  // desktop: the menu can shrink to an icon rail for more room (bot builder, inbox …); remembered per browser
  const [mini, setMini] = useState(() => { try { return localStorage.getItem('rk-nav-mini') === '1'; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem('rk-nav-mini', mini ? '1' : '0'); } catch { /* private mode */ } }, [mini]);
  const loc = useLocation(); const isHr = /^\/hrms(\/|$)/i.test(loc.pathname); const isEg = !isHr && isEngagePath(loc.pathname);
  const nav = useNavigate();
  const [orgs, setOrgs] = useState<any[]>([]);
  useEffect(() => { setOpen(false); }, [loc.pathname, loc.search]);
  useEffect(() => { if (hasRole('super_admin')) api.get('/api/organizations?page_size=100').then((r) => setOrgs(r.data)).catch(() => {}); }, []); // eslint-disable-line

  const visible = (i: Item) => (i.perm ? canAny(...i.perm.split('|')) : true) && (i.roles ? hasRole(...i.roles) : true) && !(i.to === '/settings/catalog' && !can('catalog:read'));
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter(visible) })).filter((g) => g.items.length);
  const isActive = (i: Item) => {
    const [path, search] = i.to.split('?');
    return i.end ? loc.pathname === path && (loc.search === (search ? `?${search}` : '')) : search ? loc.pathname === path && loc.search === `?${search}` : (loc.pathname === path || loc.pathname.startsWith(`${path}/`)) && !(path === '/batches' && loc.search);
  };
  // the menu part the open page belongs to (longest matching link wins), for the page header and the section bar
  const section: Section | null = (() => {
    let best: { g: Group; i: Item } | null = null;
    for (const g of groups) for (const i of g.items) if (isActive(i) && (!best || i.to.length > best.i.to.length)) best = { g, i };
    if (!best) return null;
    return { group: best.g.label, page: best.i.label, hue: HUE[best.g.label] ?? '#4f46e5', pages: best.g.items.map((i) => ({ to: i.to, label: i.label, end: i.end })), activeTo: best.i.to };
  })();

  const isStaff = hasRole('super_admin', 'owner', 'org_admin', 'branch_admin', 'counsellor', 'accountant', 'marketing_manager', 'sales_manager', 'support_manager', 'agent', 'analyst', 'developer');
  const isTeacher = hasRole('teacher');
  const bottom: Item[] = isStaff
    ? [{ to: '/', label: 'Dashboard', icon: '▦', end: true }, { to: '/learners', label: 'Learners', icon: '👥' }, { to: '/batches', label: 'Batches', icon: '🗂️' }, ...(can('crm:read') ? [{ to: '/crm', label: 'CRM', icon: '🎯' }] : [])]
    : isTeacher
      ? [{ to: '/', label: 'Home', icon: '▦', end: true }, { to: '/classroom', label: 'Classroom', icon: '🏫' }, { to: '/learners', label: 'Learners', icon: '👥' }]
      : [{ to: '/', label: 'Home', icon: '▦', end: true }, { to: '/classroom', label: 'Classroom', icon: '🏫' }, { to: '/assignments', label: 'Work', icon: '📝' }, { to: '/account', label: 'Profile', icon: '🙂' }];
  const cols = bottom.length + 1;

  return (
    <div className={`app ${mini ? 'nav-mini' : ''}`}>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation">
        <div className="brand"><BrandMark /><div className="nav-text"><b>{brand.app_name}</b><span>{brand.default ? 'Learner OS' : (brand.tagline ?? 'Learner OS')}</span></div>
          <button className="nav-collapse" onClick={() => setMini(!mini)} aria-label={mini ? 'Expand the menu' : 'Collapse the menu'} title={mini ? 'Expand the menu' : 'Collapse the menu'} aria-expanded={!mini}>{mini ? '»' : '«'}</button></div>
        {groups.map((g) => (
          <nav key={g.label} className="nav-group hued" aria-label={g.label} style={{ '--g': HUE[g.label] ?? 'var(--brand)' } as CSSProperties}>
            <div className="nav-label">{st(g.label)}</div>
            {g.items.map((i) => {
              const active = isActive(i);
              return <NavLink key={i.to} to={i.to} title={mini ? i.label : undefined} aria-label={mini ? i.label : undefined} className={`nav-link ${active ? 'active' : ''}`}><span className="nav-ico" aria-hidden><Icon name={iconFor(i.icon)} size={19} /></span><span className="nav-text">{st(i.label)}</span></NavLink>;
            })}
          </nav>
        ))}
        <div className="nav-group"><NavLink to="/account" className="nav-link" title={mini ? 'My account' : undefined}><span className="nav-ico" aria-hidden><Icon name="gear" size={19} /></span><span className="nav-text">My account</span></NavLink></div>
      </aside>
      <div className="main">
        {offline && <div className="offline-bar" role="status">You’re offline. Attendance you mark is kept on this phone and uploads when the connection returns; other changes can’t be saved until then.</div>}
        <OfflinePending offline={offline} />
        <header className="topbar">
          <button className="btn menu-btn" onClick={() => setOpen(true)} aria-label="Open menu"><Icon name="menu" size={20} /></button>
          <div className="grow" style={{ fontWeight: 700 }}>{me?.organization?.name ?? (hasRole('super_admin') ? 'Platform' : '')}</div>
          {hasRole('super_admin') && (
            <select className="select" style={{ width: 200, maxWidth: '34vw', minWidth: 0 }} value={activeOrg ?? ''} aria-label="Active organization" onChange={(e) => { chooseOrg(e.target.value || null); nav('/'); setTimeout(() => location.reload(), 0); }}>
              <option value="">Select organization…</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          )}
          <Bell />
          <div className="row gap-s"><Avatar name={me?.full_name ?? '?'} /><div className="small user-meta" style={{ lineHeight: 1.2 }}><b>{me?.full_name}</b><br /><span className="muted">{me?.roles.map((r) => r.replace('_', ' ')).join(', ')}</span></div></div>
          {inst.canInstall && !inst.standalone && <button className="btn sm" onClick={inst.install} title="Install this app on your device"><Icon name="download" size={15} /> Install app</button>}
          <button className="btn sm" onClick={() => logout().then(() => nav('/login'))}><Icon name="logout" size={15} /> Sign out</button>
        </header>
        <main className={`content look${isHr ? ' hrms' : ''}${isEg ? ' engage' : ''}`} id="main" style={{ '--acc': isHr ? '#E8352A' : isEg ? '#15803d' : section?.hue ?? '#4f46e5' } as CSSProperties}>
          <SectionCtx.Provider value={section}>{isHr ? <HrModuleBar /> : isEg ? <EngageModuleBar /> : section && <SectionBar s={section} />}<div className="page" key={loc.pathname}><Outlet /></div></SectionCtx.Provider></main>
      </div>
      <nav className="bottom-nav" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }} aria-label="Quick navigation">
        {bottom.map((b) => <NavLink key={b.to} to={b.to} end={b.end} className={({ isActive }) => (isActive ? 'active' : '')}><span className="ico" aria-hidden><Icon name={iconFor(b.icon)} size={22} /></span>{b.label}</NavLink>)}
        <button onClick={() => setOpen(true)}><span className="ico" aria-hidden><Icon name="menu" size={22} /></span>More</button>
      </nav>
    </div>
  );
}

/** Phase 55: attendance saved on this phone while offline, waiting to upload. */
function OfflinePending({ offline }: { offline: boolean }) {
  const [n, setN] = useState(() => queued().length); const [last, setLast] = useState<FlushResult | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => onQueueChange(() => setN(queued().length)), []);
  useEffect(() => { const f = (e: Event) => setLast((e as CustomEvent<FlushResult>).detail); window.addEventListener('rk-offline-flushed', f); return () => window.removeEventListener('rk-offline-flushed', f); }, []);
  if (!n && !last) return null;
  return <div className="offline-bar" role="status" style={{ background: n ? undefined : 'var(--ok-bg, #e7f6ec)', color: n ? undefined : 'var(--ok, #1a7f37)' }}>
    {n > 0 ? <>{n} attendance save{n > 1 ? 's' : ''} waiting to upload. {!offline && <button className="btn sm" disabled={busy} onClick={async () => { setBusy(true); try { await flushQueue(); } finally { setBusy(false); } }}>Upload now</button>}</>
      : last && <>Uploaded {last.sent} attendance save{last.sent === 1 ? '' : 's'} made offline.{last.refused.length > 0 && <> Not accepted: {last.refused.map((r) => `${r.label} (${r.reason})`).join('; ')}.</>} <button className="btn sm" onClick={() => setLast(null)}>OK</button></>}
  </div>;
}
