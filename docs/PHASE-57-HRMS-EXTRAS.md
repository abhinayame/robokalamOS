# Phase 57: HRMS SJ extras

Seventeen additions to HRMS SJ (phase 56). The existing HR data, users, roles, permissions and the existing sign-in are reused; nothing was replaced. New tables and columns come from `server/migrations/064_hrms_extras.sql`.

Permissions are the phase 56 ones: `hr:self` (everyone on staff), `hr:read` / `hr:manage` (HR), `hr:payroll_confirm` (owner / admin pays). Hiring a candidate also needs `user:manage`, because it creates a staff login.

## Where things are

| Menu (HRMS SJ) | Who | What |
|---|---|---|
| My expense claims | Everyone | Claim money spent for work, attach a bill photo, see advances |
| My letters | Everyone | Read letters, sign the ones that need it, or decline with a reason |
| My reviews | Everyone | Goals, self review; managers rate their team |
| My checklist | Everyone | Joining / exit steps for you, and manager steps for your team |
| Interviews I take | Everyone | Candidates you interview, with feedback |
| Ask HR | Everyone | Questions and complaints; harassment is confidential to the owner |
| Org chart | Everyone | Built from each employee's reporting manager |
| Claims, advances & exits | HR | Approve / reject claims, give advances, list settlements |
| Hiring | HR | Openings, candidates, interviews, offer, e-sign, Hire |
| Joining & exit checklists | HR | Progress and templates |
| Reviews & goals | HR | Review cycles |
| Staff training | HR | Assign staff courses from Courses, see completion |
| Letters | HR | Templates and issued letters |
| HR helpdesk | HR | Tickets (confidential ones hidden from HR, shown only to the owner) |
| Work locations & machines | HR | Geofence mode, locations, attendance machines, CSV import |

The employee page gains two tabs: **Bank, advances & exit** and **Letters & checklists**. HR settings gains **Professional tax, ESI, overtime and comp-off, bank file columns, payslip e-mail and WhatsApp alerts**. Payroll gains PT/ESI, advance, overtime and claim columns, a PDF per payslip and a **Bank file** button.

## The 17 features

1. **Check-in at work locations.** Add each centre and school with a map link or coordinates and a radius. Mode *off* (anywhere), *warn* (allowed, HR sees "away from every location") or *enforce* (refused away from locations, and refused if the phone's location is worse than 500 m). Work from home is never checked. A phone's location can be faked, so this is a strong hint, not proof.
2. **Bank payment file.** After payroll is confirmed, Payroll → Bank file checks every employee has a name, account number and IFSC, then downloads a CSV in the column order set in HR settings (to match your bank's bulk upload).
3. **Professional tax and ESI.** Off by default. Enter your state's PT slabs (monthly gross → amount, one open-ended top slab, optional February amount) and the ESI rates and wage limit. Nothing is pre-filled for PT because it differs by state.
4. **Full and final settlement.** After "Mark as left", work out salary for the last month's days, earned leave encashment (basic ÷ divisor), gratuity (only after 5 years, 15/26 × basic × years, capped at ₹20 lakh), unpaid approved claims, minus the outstanding advance, notice recovery and other deductions. HR can adjust; an owner/admin approves and marks paid with a reference. Marking paid issues the relieving letter from its template. Gratuity and tax on the settlement are estimates — check them with your accountant.
5. **Expense claims.** Employees claim with a bill photo; HR approves or rejects with a reason. Approved claims are added to the next salary as a reimbursement line and recorded in branch expenses (`org_expenses`), so they show in branch profit.
6. **Comp-off and overtime.** New request types. Approved comp-off adds days that expire after the set number of days and can be taken as `comp_off` leave. Approved overtime (minutes) is paid at the set multiple of the hourly rate when "Pay approved overtime" is on.
7. **Joining and exit checklists.** Start automatically when an employee is added (or hired) and when they are marked as leaving. Steps belong to HR, the employee or the manager, with due days. Templates are editable; starter templates are created once.
8. **Reviews and goals.** A cycle creates a review per active employee with their reporting manager as reviewer. Goals with weight and progress; self rating → manager rating → meeting and final rating. HR analytics now ranks by the latest final rating first and only falls back to the activity estimate for people without one.
9. **Staff training.** Assign published courses whose audience is staff or both, with a due date. Completion comes from the existing lesson progress.
10. **Hiring.** Openings, candidates (CV upload), interviews with feedback, an offer (pay and joining date). The offer letter is e-mailed as a private link; the candidate signs with a 6-digit code sent to the same address. **Hire** creates the staff login through the same code path as Settings → Staff & Roles (no second account system), the HR profile with the offered pay, files the signed offer under their documents and starts the joining checklist. The temporary password is shown once.
11. **Org chart.** From `reporting_manager_id`.
12. **Letters from templates.** Placeholders such as `{{name}}`, `{{designation}}`, `{{join_date}}`, `{{gross_monthly}}` are filled from records; anything missing is asked for when issuing. The text is frozen with a SHA-256 fingerprint and a PDF is made. Letters marked "needs signature" are signed online (typed name + agreement, with time, sign-in and fingerprint stamped on the signed PDF). The starter templates are generic — review them before use.
13. **Advances and loans.** Amount, instalments and first month; each payroll draft deducts the instalment (HR can lower it for one month). Whatever is left is recovered in the settlement.
14. **Payslip PDFs by e-mail.** When "E-mail the payslip PDF" is on, marking a salary paid queues an e-mail with the PDF through the existing SMTP outbox. Employees can also download it.
15. **WhatsApp alerts for staff.** Only to employees who switched it on themselves (My profile, with a consent tick), and only through a Meta-**approved** template on a connected number with the right number of variables, chosen per event in HR settings. Nothing is sent otherwise; delivery status comes from Meta.
16. **HR helpdesk.** Tickets with replies and HR-only internal notes. Harassment reports are always confidential; a confidential ticket is visible only to the person who raised it and the owner, and can only be assigned to an owner. HR sees a count of hidden confidential tickets.
17. **Attendance machine.** Add a machine to get a key (shown once). The machine (or its software) posts punches to `POST /api/public/hr-device/punches` with header `X-Device-Key` and body `{"punches":[{"user":"1002","at":"2026-12-30T09:02:00+05:30"}]}`. Or export the punch log as CSV (`code,datetime`) and import it. People are matched by their machine number or employee ID. The first and last punch of each day become check-in and check-out (source `device`); a day with one punch is flagged as missing the punch-out. Times without a zone are the organization's local time. Future and repeated punches are ignored.

## Tests

`server/tests/hrms_extras.test.ts` covers all 17 (19 tests), including the permission rules (confidential tickets, payroll confirm, hire needing user management), the public signing code with attempt limits, and the machine key. The hardening test lists the new public routes.
