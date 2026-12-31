# Phase 56: HRMS SJ (human resources inside Robokalam OS)

HRMS SJ brings the HR system that SJ Solutions' developers built (two Google Drive copies: Node/Express + React) into Robokalam OS.
It is a native part of OS, not a second app: it has the same sign-in, the same staff list, the same roles and audit log, and it uses
the existing files store and notifications. It appears as the red **HRMS SJ** section of the menu. **`/HRMS`** (any letter case, for
example `os.robokalam.in/HRMS`) opens it.

## Who sees what

| Permission | Given to | What it opens |
|---|---|---|
| `hr:self` | every staff role (owner, admins, teachers, counsellors, accountants, managers, agents, analysts, developers, HR manager) | My HR, my attendance, leave, documents, tasks, payslips, notices and holidays, recognition |
| `hr:read` | super admin, owner, org admin, **HR manager** (new role) | HR dashboard, employees, attendance board, approvals, team tasks, payroll, notices, analytics, HR settings (read) |
| `hr:manage` | super admin, owner, org admin, HR manager | Every change above |
| `hr:payroll_confirm` | super admin, owner, org admin | Marking salaries paid, or returning a row to HR. This replaces the source app's hard-coded admin PIN. |

The new **HR manager** role is granted in Settings → Staff & Roles like any other role.

## No duplicate people

An employee is an existing staff login with an HR profile (`hr_employees`). HR adds employees by choosing from staff logins that do
not have a profile yet. A new person is first created in Settings → Staff & Roles. HRMS SJ never creates a login or a second
password, so the source app's default password `Welcome@123` has no equivalent here.

## Features (everything found in the source code)

| Area | Employee | HR |
|---|---|---|
| Employees | Own profile; can edit phone, address and emergency contact | Add from staff, edit department, designation, manager, salary (basic, HRA, allowances, PF on/off), shift, week-offs; mark as left or rejoined; per-employee page with a full **activity timeline** |
| Attendance | Check in and out at the office or from home, several sessions a day; month calendar (present, home, leave, half day, holiday, week off, absent, late) | Daily board for everyone, any date, by department; record or remove a day; month calendar per person |
| WFH and corrections | Ask to work from home (required only if HR switches approval on); ask to correct a day's times | Approve or reject; an approved correction replaces that day's own office check-ins |
| Leave | Earned, sick, casual, maternity, unpaid; half days; days counted on working days only (week-offs and holidays left out); balance checked including requests still waiting; cancel pending or upcoming leave | Approve or reject (balance checked again), cancel an approved leave (days go back), change a person's yearly allowance |
| Shifts | See own shift and grace time | Shift name, start, end, grace minutes, week-offs per person (late = first office check-in after start + grace) |
| Documents | Upload ID, certificates and more (with expiry dates); request letters (experience, salary certificate, relieving letter, Form 16, …) | Upload for anyone; accept, decline, or issue a letter by uploading it; expiring documents on the dashboard |
| Tasks and time | Own tasks, status, time log per task or general | Assign to one person or many, change, remove; see time logged |
| Announcements and holidays | Read notices for everyone or their department; holiday list | Post (sent as a notification), delete; holidays (national, festival, company, optional) |
| Payroll | Payslips appear only once the month is marked paid; print or save as PDF | Prepare a month, adjust (unpaid days, TDS, other deduction, note), send for payment, export CSV; the owner/admin marks it paid with the bank or UPI reference, or returns a row |
| Recognition | Give points with a reason and value (not to yourself, once per colleague per 7 days, monthly allowance), wallet, rewards, team feed, leaderboard | Approve recognitions above the threshold (rejected points go back to the sender), rewards catalogue, hand over or decline rewards (declined points go back), change someone's allowance, top givers and receivers |
| Analytics | Own month and last six months | Overview, day by day, six-month trend, late arrivals, WFH, leave by type, department and month, balances, departments, people ranking, workforce mix, hours logged, tasks done, overdue tasks; CSV exports (attendance, leave, employees, departments) |
| Settings | – | Company details for payslips, departments, designations, leave days a year, WFH approval, PF %, PF wage cap, tax slabs, standard deduction and rebate limit, recognition allowance and approval threshold |

## Payroll rules

* Gross = basic + HRA + allowances.
* Loss of pay = gross ÷ working days × days not worked and not on paid leave. A half-day leave on a day with no check-in counts half
  as paid leave and half as unpaid.
* **No loss of pay for:**
  * days still to come, including today;
  * days before the person was added to HRMS SJ. These have no check-ins, so they are paid as worked, and the preparation message
    says so.
* PF = the PF % (default 12) of the basic actually earned, up to the wage cap (default ₹15,000 a month).
* TDS is an **estimate**: yearly gross minus the standard deduction, then the slabs in Settings, plus 4% cess. The result is zero up to the
  rebate limit. Defaults follow the new regime announced for FY 2025-26 (₹75,000 standard deduction, no tax up to ₹12 lakh taxable).
  Check them every financial year. HR can overwrite the TDS on any draft row.
* Flow: draft → sent (HR) → paid (owner/admin, with reference). Only drafts can be changed. OS does not move money; "paid" records
  a transfer someone made.

## What was not copied from the source, and why

* **Admin settings page.** Its departments, holidays and roles were hard-coded and its Save button only showed "Saved!". It is replaced by
  working HR settings stored per organization.
* **Payroll PIN "1601".** Replaced by the `hr:payroll_confirm` permission.
* **Default password and separate login and role-select screens.** OS sign-in and roles are used instead.
* **The `.env` file in the second Drive copy.** It holds secrets. It was not opened or used.
* **The "top performers" score.** It is kept but labelled as a guide (60% attendance, 40% tasks), not an appraisal.

## Data

Migration `063_hrms.sql` adds:

* the role, the permissions and the grants;
* the tables `hr_settings`, `hr_employees`, `hr_attendance`, `hr_requests`, `hr_leaves`, `hr_leave_balances`, `hr_holidays`,
  `hr_doc_requests`, `hr_documents`, `hr_tasks`, `hr_time_logs`, `hr_announcements`, `hr_payroll`, `hr_wallets`, `hr_recognitions`,
  `hr_rewards`, `hr_redemptions` and `hr_activity`;
* `hr_document` as a file owner type. Uploaded files use the existing files store and its type checks.

No existing table or record is changed apart from that one file-owner check.

## API

Everything is under `/api/hr`:

* `/me/...` for the employee;
* `/dashboard`, `/employees`, `/attendance`, `/approvals`, `/leaves`, `/requests`, `/doc-requests`, `/tasks`, `/announcements`,
  `/holidays`, `/shifts`, `/settings` and `/activity` for HR;
* `/payroll/...`;
* `/recognition/...`;
* `/analytics/...`;
* `/files/:id`, which serves only your own files, or any file if you have `hr:read`.

Tests: `server/tests/hrms.test.ts`.
