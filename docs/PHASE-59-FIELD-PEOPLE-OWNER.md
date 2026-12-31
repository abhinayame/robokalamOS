# Phase 59: field work, people operations and owner tools

This phase adds 21 features to Robokalam OS. A 22nd, a native iPhone app, is not built here: it needs a Mac with Xcode and an Apple developer account. On an iPhone, staff use the website (it works in Safari and can be added to the home screen).

Everything reuses the existing records: users, HR employees, CRM learners and leads, schools (`demo_partners`), stock, payroll and the audit log. No second login and no duplicate contacts. The schema changes are in `server/migrations/066_hr_field_people_extras.sql`.

## Field work (features 1–9)

| # | Feature | Where | How it works |
|---|---|---|---|
| 1 | Day plans (beats) | HRMS → Day plans; staff: My plan today | HR plans the stops for a person's day: schools, families or any place, in order. Names and map positions come from the records. Plans can be copied to other days, but days that already have a plan are skipped. “Planned vs done” shows the stops done, skipped (with the reason) and missed. |
| 2 | Check-in prompt | My plan today | While the page is open, the phone's position is checked every 2 minutes. At a work location without a check-in, it offers to check in. At a planned stop (within 200 m), it offers to start that visit. A rough location (worse than 300 m) is ignored. Browsers do not allow this in the background, so it works only while the page is open. |
| 3 | Visits linked to the CRM | Start a visit | A visit can be linked to a school or a family. Staff can pick only families they look after (their leads or open follow-ups). Ending a visit with a family adds a "visit" entry to that family's CRM timeline and creates a follow-up. With a school, it sets the school's next follow-up date. |
| 4 | A visit form for each purpose | HRMS → Field setup → Visit forms | HR sets the questions for each purpose (text, number, yes/no, choice; required or not). The visit cannot end until required questions are answered. Answers are checked and stored with the visit, and are in the visits CSV. |
| 5 | Kits on visits | End visit | Staff who manage stock can record kits handed over or taken back. Stock changes in the same transaction as the visit, and each stock move is linked to the visit. If stock is short, nothing is saved. |
| 6 | Vehicle rates, fuel and toll bills | Live tracking → People & settings; Field setup → People | A rate per km for each vehicle type (two-wheeler, car, bus/auto/train). Each employee's vehicle decides their rate. "No allowance" gets nothing. Expense claims now also accept fuel and toll categories. |
| 7 | Day summary | At check-out | Km, visits and hours: shown in the app and sent on WhatsApp when the `daily_summary` template is approved and the employee has opted in. It can also go to the reporting manager. |
| 8 | Areas (territories) | Field setup → Areas | HR draws an area on the map and gives employees an area. When two latest points from someone checked in are outside their area, an "outside area" event is recorded and HR is told, once per day. |
| 9 | Team view for managers | My team | A reporting manager sees their own direct reports only: live position, km, today's plan and their route for a day. Each time a manager opens a route, it is recorded in the audit log. The tracking consent text now says this. |

## People operations (features 11–18)

| # | Feature | Where | How it works |
|---|---|---|---|
| 11 | Shifts, roster and swaps | HRMS → Shifts & roster; staff: My roster | Shifts (start, end, grace, colour) and a weekly grid. A rostered shift decides late marks that day, and "Off" is a day off. A week can be repeated for up to 8 weeks. People whose shifts change in the next 14 days are told. Swaps: the colleague agrees first, then HR approves, and the two roster cells are swapped. |
| 12 | Leave calendar and short-staffed warning | HRMS → Leave calendar; staff: My roster | HR sees each day's leave by type and status. Staff see only names from their own department. When leave is approved, HR (or the manager) is warned if that share of the department would be away on any day (30% by default). |
| 13 | Correction limit and manager approval | HRMS → People rules | A monthly limit on attendance corrections. Optionally, reporting managers can decide their direct reports' leave and requests. HR still can. Nobody can decide their own. |
| 14 | Payroll extras | HRMS → Tax, bonuses & PF; staff: My tax | Choice of new or old tax regime, with investment declarations (80C, 80D, NPS, home loan, HRA…) and proofs. Section caps are applied, and HR checks and allows the amounts. Payroll TDS uses the chosen regime. Bonus runs (an amount per person or a % of basic) are added to the month's payslip and taxed with it. The PF ECR text file (ECR 2.0 layout) lists missing UANs. There is a yearly salary and TDS statement PDF. |
| 15 | WhatsApp self-service | HRMS → People rules | Staff message the business number with HR BALANCE, HR LEAVE `<type> <from> [to] <reason>`, HR ATTENDANCE or HR PAYSLIP. It works only if HR has switched it on, the message comes from the employee's saved WhatsApp number and they opted in. Replies use the 24-hour window that their own message opens. Leave follows the same rules as the website. |
| 16 | Targets and incentives | HRMS → Targets & incentives; staff: My targets | Monthly targets counted from records: visits, demos attended, enrolments, leads converted, school contracts. The incentive is either a fixed amount on reaching the target or an amount per unit. Settling a finished month adds the incentives to a pay month, once only. |
| 17 | Surveys and eNPS | HRMS → Staff surveys; staff: Surveys | Anonymous answers are stored without the user. Results stay hidden until 3 people have answered. eNPS = (promoters − detractors) ÷ answers × 100. Each person answers once. |
| 18 | Document and contract expiry | Automatic, hourly | The employee and HR are reminded at the days set (30, 7 and 0 by default) before an HR document expires or a contract ends. For contracts, the manager is reminded too. Each reminder is sent once. |

## Owner and OS tools (features 19–22)

| # | Feature | Where | How it works |
|---|---|---|---|
| 19 | Owner phone page | Today (phone view), `/owner` | Today's money, sales, classes and staff, and the month's profit. Each section is shown only to people allowed to see it. Payments count only if they are recorded or confirmed by the payment provider. |
| 20 | Offline class log | Class log | Without a connection, the log is kept on the phone, in the same per-user queue as offline attendance. It is sent when the connection is back. |
| 21 | Branch comparison | Finance → Branch comparison | Up to 12 months, for each branch: income, costs, profit, HRMS salaries (put on the employee's branch), profit after salaries, leads, enrolments, margin and income per enrolment. CSV download. |
| 22 | Audit viewer | Settings → Audit Log | Filters by area, record type, person and date range (organization time zone), plus free-text search. CSV export of what is shown (up to 10,000 rows). |

## Limits and honest notes

- **iPhone app (feature 10)** is not built. It needs a Mac and Xcode. On iPhones, the web pages work, including My plan's prompt while the page is open. Background tracking on iPhone would need the native app.
- **TDS is an estimate** based on the slabs in settings and the declarations. The old-regime slabs, rebate and standard deduction are settings, not fixed values: check them against the current Finance Act.
- **The yearly statement is not Form 16.** Form 16 comes from the TRACES portal.
- **The ECR file** follows the ECR 2.0 text layout. EPS is worked out at 8.33% of wages up to ₹15,000. The EPFO portal validates the file. Members aged 58+ or not in EPS need a manual change.
- **WhatsApp day summaries** need an approved `daily_summary` template and the employee's opt-in. Self-service replies use only the window that the staff member's own message opens. Nothing is sent unasked.
- **Existing tracking consents** were given before managers could see their team. Tell staff about the team view; anyone can withdraw consent on My tracking & visits.
- The check-in prompt and the outside-area check depend on GPS accuracy. The prompt ignores fixes worse than 300 m. The area alert needs two points in a row outside the area.

## Tests

`server/tests/phase59.test.ts` has 32 tests covering every feature above, including permissions (403s), duplicates (409s) and anonymity. The full server suite was run. The web app typechecks and builds. It was clicked through locally as HR, a trainer, a manager and an admin.
