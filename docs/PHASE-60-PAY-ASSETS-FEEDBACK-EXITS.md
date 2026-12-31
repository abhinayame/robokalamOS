# Phase 60: Form 16, loans, salary changes, assets, feedback, notice periods and a careers page

This phase adds 7 features to HRMS SJ. They fill gaps found when HRMS SJ was compared with other HR software.

Everything reuses the existing records: users, HR employees, documents, advances and their recoveries, bonuses, letters, reviews, surveys, settlements, jobs and candidates. There is no second login and no duplicate contacts. The schema changes are in `server/migrations/068_hr_keka_gaps.sql`.

| # | Feature | Where | How it works |
|---|---|---|---|
| 1 | Form 16 | HR: Payroll → Form 16. Staff: My space → Salary & Form 16 (also in My documents) | HR downloads Part A from TRACES and Part B from the tax software, then uploads the PDFs. A file whose name contains the PAN (TRACES names Part A files this way) goes to the right person on its own; otherwise HR picks the person. Uploading the same part again replaces the old file. Each file is saved as an HR document, and the employee is told. Only PDFs are accepted. |
| 2 | Loans repaid from salary | HR: Payroll → Loans. Staff: My space → Loans | Staff ask for an advance or a loan: amount, months and purpose, one request at a time. HR approves it, changing the terms if needed, with the date it is paid and the first salary to recover from. Or HR declines, with a reason. Payroll deducts the instalment each month, as before. HR can record a direct repayment (cash, bank or UPI, with a reference), which shortens the schedule. HR can also pause recovery until a later month or change the instalment. Whatever is left is recovered in the final settlement. |
| 3 | Salary changes | HR: Payroll → Salary changes. Staff: My space → Salary & Form 16 | Each increment, promotion or correction is kept as a record, with the pay before and after. A change starts on the 1st of a month. When HR proposes one, an owner or admin approves it. If an owner or admin proposes it, it counts as approved. An increment cycle applies one percentage to a group of people at once. On its start date the new pay and designation go onto the profile. If salaries from that month were already sent, the difference for the days worked is added to the next salary as arrears. An increment letter can be issued from the record. |
| 4 | Company assets | HR: People → Assets. Staff: My space → Assets | Laptops, phones, SIMs, ID cards, kits and other items, each with a number, serial, cost and full history. HR issues an item and the employee confirms they received it. When the item comes back it is marked returned, or damaged (then it goes for repair). Items can also be marked lost or retired. An exit adds "collect company assets" to the exit checklist. The final settlement cannot be approved while anything is still with the person. |
| 5a | 360° feedback | Reviews & goals → 360°; staff: My reviews → Ask peers, and My space → Feedback | HR or the reviewer asks up to 12 people per review for feedback (peers, team members, manager, others). Employees can ask their own peers. Each person gives a 1–5 rating and two comments, or declines. HR and the reviewer see who said what. The employee sees only the average and the comments, mixed together and without names, once at least 2 people have answered. |
| 5b | Pulse surveys | HR: People → Pulse | A short anonymous check-in: eNPS, workload, manager support and one open question. A new round opens on its own every week, 2 weeks or month until stopped. The trend shows eNPS and the averages for each round. A round shows no figures until 3 people have answered. Answers go through the existing anonymous surveys. |
| 6 | Probation and notice period | HR: People → Probation & notice. Staff: My space → Probation & notice | New joiners get a probation end date from the rules (default 6 months). HR confirms it, with an optional confirmation letter, or extends it. Staff can resign from My space, and HR accepts with the last working day. Staff can withdraw until HR accepts. The notice period depends on the rules and is shorter during probation. If someone leaves before the notice ends and it is not waived, the settlement suggests a recovery for the days not served. The final settlement shows a "pay by" date, counted in working days after the last day (Sundays and holidays skipped; default 2). Reminders go out once each: a probation ending within 7 days, a last day within 3 days, and a settlement due or overdue. |
| 7 | Careers page and offer approval | Hiring: tick "Show on the careers page" on an opening. Public page: `/careers/<organisation>` | The careers page lists public, open jobs that have not passed their closing date. It needs no login. Candidates apply with consent, and can attach a CV (PDF or photo). The same e-mail applying again updates its application instead of adding a second one. Applications arrive in Hiring as candidates from "Careers page". An owner can switch on offer approval (Probation & notice → Rules). Then HR asks for approval, and the offer letter and Hire wait until an owner or admin approves. Changing the offer terms after a decision asks for approval again. |

## Rules (HR → Probation & notice → Rules)

- Probation for new joiners, in months (0 = none).
- Notice period, in days, and a shorter notice period during probation.
- Days to pay the final settlement within, in working days. Check the rule that applies to you with your accountant.
- Offers need approval. Only an owner or admin can change this.

## Background work

The HR lifecycle worker runs every hour. It applies salary changes whose date has come, sends each reminder once, and closes and reopens pulse rounds. Payroll generation also applies salary changes that are due, so pay is never generated on old figures.

## Permissions

- Reading these screens needs `hr:read`. Changing things needs `hr:manage`.
- Approving salary changes and offers, and switching offer approval on or off, needs `hr:payroll_confirm` (owner and admin).
- Staff screens need `hr:self` and show only the person's own records.
- The careers page and its CV upload are public on purpose. They are rate-limited and use a honeypot field. The CV upload code is random, only its hash is stored, and it expires after 30 minutes.

## Tests

`server/tests/phase60.test.ts` covers all 7 features. The careers routes are on the reviewed public list in `server/tests/hardening.test.ts`.
