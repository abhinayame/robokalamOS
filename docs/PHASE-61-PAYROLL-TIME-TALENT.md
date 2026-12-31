# Phase 61: payroll compliance, time, approvals and talent (18 features)

Built on the existing HRMS SJ module. Nothing was rebuilt or replaced: the new screens use the same employees, payroll rows, leave, claims, letters, courses, batches, workshops, partner schools, recognition feed and notifications. There is no new login or permission: `hr:self`, `hr:read`, `hr:manage` and `hr:payroll_confirm` decide who sees what, as before.

Migration: `server/migrations/069_hr_phase61.sql`. Server: `server/src/modules/hr/payx.ts` (1–5), `timex.ts` (6, 7, 13, 14, 18 and the approval endpoints), `chain.ts` (8), `staffing.ts` (substitute matching), `grow.ts` (9–12, 15–17). Web: `web/src/pages/hrms/Hr61.tsx` (HR screens) and `My61.tsx` (employee screens). Tests: `server/tests/phase61.test.ts`.

## Payroll and compliance

| # | Feature | Where | Notes |
|---|---|---|---|
| 1 | **Bank salary file** in bank layouts | Payroll › Bank file | Includes the salaries HR has sent for payment. Starting layouts are provided, and HR can copy and edit them: column order, column titles, separator, header row, codes for same-bank, NEFT and RTGS, and our IFSC prefix. Only the owner or admin who confirms payroll can download. **The layouts are starting points: check them against your bank's sample file before the first upload.** |
| 2 | **PT per state, LWF, ESI and challan figures** | Payroll › Statutory & 24Q | PT slabs per work state, with a February amount. LWF per state, with the months it is due. PF admin and EDLI rates. Each employee has a work state and ESIC number. Each month shows PF (EPS/EPF split), ESI, PT and LWF by state, TDS deducted against deposited, and missing UAN or ESIC numbers. **No rate is built in: you enter the rates that apply to you.** LWF shows on the payslip. |
| 3 | **Form 24Q figures** | Statutory & 24Q › TDS and 24Q | Shows Annexure I per quarter and Annexure II for Q4 (also as CSV), and lets you record TDS challans (BSR code and serial). Months where deducted and deposited differ are flagged. **The app gives the figures only. File the return with the government utility or your tax consultant.** |
| 4 | **Form 12BB online** | Employee: My space › Form 12BB · HR: Payroll › Form 12BB | Filled from the tax declaration, plus rent and landlord, LTA and lender details. The form is checked against the declaration and the proofs: HRA without rent, landlord PAN for rent over ₹1 lakh, lender for home-loan interest, lines without proof. The employee signs it by typing their exact name and the place. Any change after that removes the signature. PDF available. |
| 5 | **Full-and-final statement PDF and exit letters** | Claims, advances & exits › settlement panel | Statement PDF, marked DRAFT until approved. Once approved, the owner or admin issues the settlement, relieving and experience letters together, each only once. A letter is skipped, with the reason shown, if its template is missing or needs values typed in. |

## Time and approvals

| # | Feature | Where | Notes |
|---|---|---|---|
| 6 | **Timesheets with cost and billing** | Employee: Timesheet · HR: Time & leave › Timesheets | Staff log time against a workshop, partner school, batch or internal work, and can mark it billable. HR approves in bulk. Cost uses each person's hourly cost: monthly pay ÷ usual monthly hours. Billing uses the workshop's rate, or else the school's. The report shows each school, project and person, and lists time with no rate or no salary separately. |
| 7 | **Extra-time finder** | Employee: Extra time · HR: Time & leave › Extra time | Finds days where the check-ins show work beyond the shift, or work on a holiday or week-off. Staff claim them as overtime or comp-off through the **existing** attendance requests, so approval and payroll work as before. Overtime is offered only when it is switched on in HR settings. |
| 8 | **Multi-step approvals** | Time & leave › Approval chains | Rules for leave (by days), claims and travel (by amount), and attendance requests. Steps can be the reporting manager, HR, or the owner/admin. The rule with the highest threshold the request reaches is used. A manager step is skipped when there is no manager. Each approver is told when it is their turn, and the existing Approvals and Claims screens say who is next. With no rule, requests are decided in one step, as before. |
| 13 | **Travel requests and advances** | Employee: Travel · HR: Time & leave › Travel | A trip has its purpose, places, dates, mode, estimate and an optional advance. The trip is approved (through a chain if there is a rule), and the owner or admin records the advance after paying it from the bank. Bills are added as expense claims linked to the trip. Settling the trip takes the advance back from the next open salary, and the bills are paid with salary as usual. |
| 14 | **Reading bills with AI** | New expense claim › "Read the bill for me" | For a photo of the bill, AI suggests the amount, date, vendor and GSTIN. **Staff check and change the values before sending.** HR sees when the claimed amount differs from what was read. This needs the AI key on the server. Without it, the photo is still attached, nothing is filled in, and staff type the details themselves. |
| 18 | **Automatic substitutes** | Employee: Cover a class · HR: Time & leave › Substitutes | When a trainer's leave is approved, their classes and workshops in those days are offered to up to three free trainers with the skills the course needs. The first to accept takes the class, and can open the batch until the class ends. HR can offer it to someone else, close it, or undo it. Revoking the leave gives the classes back. |

## Talent

| # | Feature | Where | Notes |
|---|---|---|---|
| 9 | **OKRs** | Performance › OKRs | Company, then team, then personal objectives, each with weighted key results and check-ins. Progress rolls up. A person's objectives for the review period appear inside their review. |
| 10 | **9-box grid and succession** | Performance › Talent grid | Place people by performance and potential; the last review rating is suggested for performance. Key roles show who holds them now, the risk if they leave, and back-ups with readiness. A role with no back-up is flagged. |
| 11 | **Headcount plan that limits hiring** | People › Headcount plan | Positions and yearly pay budget per department for each financial year. The owner or admin approves the plan, and a changed plan needs approval again. With the rule on, a job opening can be **opened** only within the department's approved plan; drafts and on-hold openings are not limited. |
| 12 | **Skills and certificates** | People › Skills · Employee: Skills | Skills list, skills each course needs, people's skills with level, certificate and expiry, and HR's check. Shows certificates expiring within 60 days. Suggests trainers for a batch: who has the skills, who is free for its next classes, and how many classes they have this week. |
| 15 | **Anniversaries and milestones** | People › Milestones | Posts work anniversaries, 100 days in, and probation confirmations to Recognition (once each, checked hourly). An optional reward per milestone is added as a bonus to the next salary that is still open. |
| 16 | **Exit interviews and attrition** | Employee: Exit interview · HR: Overview › Exits & attrition | Opens once the person resigns or has a last day. The person fills it, or HR records it. The report shows attrition %, voluntary exits, exits within a year, and exits by reason, department and manager. It also shows would-come-back answers, average ratings, and exits without an interview. |
| 17 | **Trainer cost against workshop revenue** | Overview › Trainer profit | Per trainer and per school. **Revenue counts only workshop payments confirmed as paid by Razorpay.** Quoted amounts not yet paid are shown separately and are not counted. Pay is the salary sent or paid, plus employer ESI and LWF. Employer PF is taken as equal to the employee PF. With timesheets, only the share of time spent on workshops is counted. Travel includes workshop travel and claims for trips. |

## Checks run

- `npx tsc --noEmit` (server and web) and `vite build`: clean.
- `server/tests/phase61.test.ts`: 22 tests, one or more for each of the 18 features. They cover permissions, approval chains, double-approval guards, recovery of advances, substitute offers, headcount limits on openings, and AI bill reading with a stub runner.
- Full server suite: 77 files, 896 tests passing.
- Browser check (Playwright) as owner and as an HR employee: every new page and tab opened. The main flows were run, and errors or 4xx/5xx responses were watched. This found and fixed one bug: re-saving an unchanged approved headcount plan failed.

## Limits, stated plainly

- Bank layouts, PT, LWF, ESI and challan rates are configurable. None is presented as an official current rate.
- Form 24Q and the challans are figures to file and pay on the government portals; the app does not file or pay anything.
- Bill reading needs the AI key, and its values are only suggestions until staff confirm them.
- Trainer profit uses Razorpay-confirmed payments only. Its employer PF is an assumption (equal to the employee share).
