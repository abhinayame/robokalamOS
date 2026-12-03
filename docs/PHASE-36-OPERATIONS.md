# Phase 36: Operations

Phase 36 adds a new **Operations** page (`/ops`) and a **Pay runs & payslips** tab on Teacher pay. It covers:
- branches side by side;
- kits and parts;
- programmes run inside schools;
- exports for the accountant (Tally and Zoho Books);
- trainer payroll.

Migration: `038_operations.sql`. Server: `server/src/modules/ops/` (`inventory.ts`, `payroll.ts`, `partners.ts`, `accounts.ts`), mounted at `/api/ops`.

## New permissions

| Permission | Roles | Gives |
|---|---|---|
| `inventory:read` | super admin, org admin, branch admin, teacher, accountant | See stock and its history |
| `inventory:manage` | super admin, org admin, branch admin | Add items, record stock in and out |
| `ops:read` | super admin, org admin, branch admin, accountant | Branch dashboard, school programmes (read), exports |
| `partner:manage` | super admin, org admin, accountant | Create school programmes, invoice schools |

Payroll runs use the existing `payroll:read` and `payroll:manage` permissions. Ledger names need `org:manage`.

## 1. Branch dashboard (Operations → Branches)
- **One row per branch** for the chosen month, plus a "No branch" row when some batches or children have no branch.
- **Each row shows:**
  - active students;
  - joined and left;
  - seats used (seated ÷ capacity of active batches);
  - attendance %;
  - classes held and cancelled;
  - fees collected;
  - overdue now (amount and families);
  - trainers;
  - items out of stock at that branch.
- **Arrows** compare each figure with the previous month.
- **Who counts where:**
  - A child counts for the branch of their batch.
  - Fees count for the child's own branch, or else the branch of their first active batch.
- **Endpoint:** `GET /api/ops/branches?month=YYYY-MM`.

## 2. Kits & stock (Operations → Kits & stock)
- **Items:**
  - Each item has a name, a code (SKU, unique), a type (kit / part / tool / merchandise), a unit, cost, price and a reorder level.
  - Archive an item instead of deleting it.
- **Stock places:** stock is held per place: the **Main store** plus each branch.
- **Stock in / out:**
  - **Received** from a supplier. An optional cost each updates the item's cost.
  - **Given out** to a batch. Through the API it can also go to a child (`learner_id`).
  - **Returned.**
  - **Moved** to another branch. This is recorded as a pair of moves, out and in.
  - **Count corrected.** The counted number replaces the old one, and a reason is required.
- **Safety:** stock can never go below zero. A move that would do so is refused with "Only N in stock there." (`409 NOT_ENOUGH_STOCK`). The stock row is locked while it changes.
- **Reorder flag:** an item is flagged **Reorder** when its total across all places is at or below its reorder level.
- **"Lasts N days"** is estimated from the last 30 days of items given out.
- **History** shows every move with who made it, where, and for whom.
- **Endpoints:**
  - `GET /api/ops/inventory`
  - `POST`/`PUT /api/ops/inventory/items`
  - `POST /api/ops/inventory/moves` (`kind`: receive | issue | return | adjust | transfer)
  - `GET /api/ops/inventory/moves?item_id|learner_id`

## 3. Trainer payroll (Teacher pay → Pay runs & payslips)
- **Starting a run:** **Start payroll for a month** copies each trainer's classes, hours, rate and base pay from the Phase 18 monthly summary.
  - A future month is refused.
  - There is one run per month.
- **Extras / deductions:** add up to 10 per trainer, for example travel, bonus, advance or TDS. A total below zero is refused.
- **Refresh classes:** re-reads the classes and keeps the extras.
  - Each line keeps its id, so payslip links stay the same.
  - Trainers who no longer have classes drop out, unless they have extras.
- **Approve:** locks the run. While locked, it cannot be edited, refreshed or deleted.
  - **Back to draft** unlocks it.
  - **Mark paid** takes an optional bank or UTR reference and is final.
- **Payslip PDF** for each trainer: classes, hours, rate, base, each extra and deduction, the total, and payment status.
- **Endpoints:**
  - `GET`/`POST /api/ops/payroll/runs`
  - `POST …/:id/refresh`
  - `PUT /api/ops/payroll/lines/:id`
  - `PUT …/runs/:id/status`
  - `DELETE …/runs/:id` (draft only)
  - `GET …/lines/:id/payslip.pdf`

## 4. School programmes (Operations → School programmes)
These use the Phase 26 **school partners**: add the school there first.
- **A programme (agreement):**
  - It has a school, a title, start and end dates, the contracted number of students, and a rate per student per month, term or year.
  - It can have notes, and the batches that run at the school.
- **The programme row shows:**
  - students on roll (from the linked batches) against students contracted;
  - attendance over the last 30 days;
  - amount invoiced, paid, outstanding and overdue;
  - **Renew in N days** when it ends within 60 days.
- **Invoice:** the default amount is students × rate.
  - The amount can be overridden, and the student count can change per invoice.
  - Invoices are numbered per org: `<PREFIX>-SCH-0001`, `-0002`, …
  - Each invoice has a PDF.
  - **Mark paid** takes a cheque or UTR reference, and **Undo paid** reverses it.
  - **Void** is final. Void invoices are left out of totals and exports.
- **Renew:** creates the next agreement, starting the day after the current one ends, with the same terms or a new student count or rate.
  - The old agreement is marked ended.
  - The linked batches move to the new one.
- **Endpoints:**
  - `GET /api/ops/partners`
  - `POST`/`PUT /api/ops/agreements`
  - `POST …/agreements/:id/renew`
  - `POST …/agreements/:id/invoices`
  - `PUT /api/ops/partner-invoices/:id`
  - `GET …/partner-invoices/:id/pdf`

## 5. Tally / Zoho export (Operations → Tally / Zoho)
- **Ledger names:**
  - fee income (default *Course Fees*);
  - cash (*Cash*);
  - bank (*Bank Account*);
  - trainer salaries (*Trainer Salaries*);
  - school programme income (*School Programme Income*).
  - Each name must match a ledger in Tally.
- **What can be exported:** for a date range,
  - **Fee receipts:**
    - Tally *Receipt* vouchers: cash payments debit the cash ledger, other payments debit the bank ledger, and the income ledger is credited.
    - Zoho *Payments received* CSV.
    - Voided payments are left out. Refunds are netted off.
  - **School invoices:**
    - Tally *Sales* vouchers: the school's name is the party ledger, and the school programme ledger is credited.
    - Zoho *Invoices* CSV.
  - **Trainer pay:** paid runs only.
    - Tally *Payment* vouchers: the salaries ledger is debited and the bank ledger credited.
    - Zoho *Expenses* CSV.
- **File safety:**
  - Tally files are XML-escaped.
  - In CSV files, a cell that starts with `= + - @` gets a leading `'`, so spreadsheets do not run it as a formula.
- **Response:** the `X-Rows` header gives the number of rows exported. Every export is written to the audit log.
- **Endpoints:**
  - `GET`/`PUT /api/ops/accounting`
  - `GET /api/ops/export?kind=receipts|partner_invoices|payroll&format=tally|zoho&from&to`

## Tests
`server/tests/phase36.test.ts` (5 tests) covers:
- **stock:** moves, the zero floor, transfers, the reason required for a count correction, the reorder flag, other orgs kept out, and permissions;
- **payroll:** future month and duplicate run refused, extras, refresh keeping extras, locking, paid as final, payslip PDF, export;
- **school programmes:** date checks, invoice numbering and amounts, paid / void, renewals, Tally sales export;
- **branch dashboard;**
- **receipt export:** Tally and Zoho, ledger name checks, CSV formula guard, permissions.

Full suite: 482 tests passing.
