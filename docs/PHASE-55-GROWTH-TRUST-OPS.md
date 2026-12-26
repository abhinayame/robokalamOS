# Phase 55: workshop results, photo consent, signing online, school pipeline, profit, offline attendance, restore check, two-step sign-in, trainer distance, franchise

Ten additions. They build on what is already there: the school records, users, roles, sign-in, files and backups. Migration: `061_growth_trust_ops.sql`.

## 1. Workshop results per school
**School workshops → 📈 Results.** For each school, and in total: students listed → certificates issued → parents who wrote on WhatsApp → enquiries made from those chats → children who joined. "Joined" means the enquiry was converted (enrolled). Every number is counted from records; nothing is estimated.
API: `GET /api/workshops/extras/results?from&to` (crm:read).

## 2. Photo consent
Each child has a photo consent: *not asked yet*, *yes* or *no*.
- **Where it is set**
  - The admission form has an optional question.
  - Parents set it on their page (🛡 Your child's data → 📷).
  - Staff record what the family said on the learner's *Personal* tab.
  - Every change is logged with who made it and when.
  - Children who already had "show on the showcase" switched on start as *yes*.
- **Project share cards** show a photo only when the answer is *yes*.
- **Class photos**
  - When a trainer adds a class photo, which families can see, the server lists the children whose families said *no*.
  - The trainer must confirm none of them is in the photo before it is saved.
- **API**
  - `PUT /api/photo-consent/learners/:id` (learner:update)
  - `GET|PUT /api/privacy/family/:id/photo-consent` (parent)
  - `GET /api/photo-consent/batches/:id`

## 3. School programmes signed online
**Operations → School programmes → ✍️ Sign online.**
- **Sending**
  - The terms are written from the programme record and frozen, with a SHA-256 fingerprint.
  - A link that works for 30 days is e-mailed to the school's contact (when e-mail is set up) and copied for WhatsApp.
  - Only a hash of the link is stored.
- **Signing**
  - On the link, the school reads the terms, types the signer's name and role, ticks agree, and asks for a 6-digit code.
  - The code goes to the school contact on file:
    - by e-mail, or
    - by WhatsApp, using the organization's approved sign-in code template.
  - Limits: 3 codes per 15 minutes, 5 tries per code, 10 minutes each.
- **What is recorded:** the time, IP address, browser, the signer, how the code was sent, and the terms fingerprint.
- **Afterwards**
  - Both sides can download the signed copy (PDF).
  - The signed terms cannot be edited; *Renew* makes a new programme to send.
  - Editing a programme that was sent but not signed cancels the old link.
- **API**
  - `POST /api/ops/agreements/:id/send-for-signing`
  - `GET /api/ops/agreements/:id/signed.pdf`
  - Public: `/api/public/sign/:token` (`/code`, sign, `/pdf`)

## 4. School pipeline
**CRM → School pipeline.**
- **Stages:** prospect → contacted → workshop done → proposal sent → signed (or lost, with a reason). It uses the existing school partner records; there is no second list.
- **What staff set:** an expected value, an owner, the next follow-up date and a note.
- **Moving on its own**
  - Booking a workshop moves a school to *workshop done*.
  - An active or signed programme moves it to *signed*.
  - A school is never moved backwards on its own.
- **Follow-ups:** each morning, the owner (or everyone who manages schools) is notified about follow-ups due.
- **API:** `GET /api/ops/school-pipeline`, `PUT /api/ops/school-pipeline/:id`.

## 5. Expenses and profit per branch
**Finance → Expenses & profit.**
- **Entering expenses**
  - Staff with `expense:manage` (admins, owners, accountants) enter expenses: category, amount, date, cash or bank, branch (or head office), who was paid, and an optional receipt.
- **Profit for a month, per branch**
  - Income: fees collected after refunds, without the GST on tax invoices.
  - Minus: that branch's expenses.
  - The *Head office* row holds expenses without a branch, school programme invoices paid that month (without GST) and that month's trainer payroll (approved or paid).
- **Exports**
  - **Tally / Zoho export → Expenses**: payment vouchers, with the expense ledger (or one per category) debited and cash or bank credited.
  - The ledger name is set under *Expense ledger*.

## 6. Attendance without a connection
If the connection drops while a trainer has a class open, **Save attendance** keeps the marks on the phone. The bar at the top says how many are waiting.
- **Uploading**
  - They upload by themselves when the phone is back online, or with *Upload now*.
  - A save the server refuses (for example, the class was cancelled meanwhile) is reported and dropped, not retried forever.
- **Storage**
  - The queue is per signed-in user.
  - Signing out with saves still waiting asks first, because it deletes them from the phone.
- **Limits**
  - The page must have been opened while online. Rosters are not stored on the phone.
  - A later save of the same class wins, as it does online.
  - The service worker still never caches `/api/` answers.

## 7. Monthly restore check
- **Setting it up:** set `RESTORE_CHECK_DATABASE` to a separate, empty scratch database. The database user needs rights on it; it is created when the user may create databases.
- **What it does**
  - Once a month, after the day's backup, the newest backup is restored into that database in full.
  - Every table's row count is compared with the backup's.
  - The scratch database is emptied again.
- **Where to see it:** **Platform → Health → Database backup** shows the last check, with a *Run now* button.
- **Alerts**
  - *restore_check_failed*
  - *restore_check_overdue*: no successful check for 35 days
  - Both fire only when the check is set up.
- **Safety:** it refuses to use the app's own database.

## 8. Two-step sign-in for staff
- **How it works:** an authenticator app (Google Authenticator, Microsoft Authenticator, Authy) with standard 6-digit codes (RFC 6238). It is part of the existing e-mail + password sign-in.
- **Signing in with it on**
  - The password alone opens no session. It returns a 10-minute pass tied to the current password.
  - The code, or one of ten single-use recovery codes, finishes the sign-in.
  - Wrong codes count towards the usual lock-out, and a code works once.
- **My account → Two-step sign-in:** turn it on (QR code), make new recovery codes, or turn it off (needs the password and a code).
- **Settings → Sign-in security** (org:manage)
  - Require it for admins, owners, branch admins and accountants. The admin must have it on first.
  - Those staff set it up at their next sign-in. Trainers, parents and students are not affected.
  - An admin can reset a colleague who lost their phone.
- **Parents' WhatsApp-code sign-in** is limited to family accounts, so staff cannot use it to skip the second step.

## 9. Trainers by distance
- **School workshops → 📍 Places**
  - Save where each trainer starts from and where each school is, by pasting a Google Maps link or "lat, lng".
  - Short links are refused, with a hint, because they hide the place.
  - Optionally set the per-km travel rate you pay.
- **In the workshop form**
  - The free trainers for the day are listed nearest first; tap one to choose.
  - A workshop at another place can take its own map link.
- **Estimates**
  - Distances are straight line × 1.3, shown as estimates (~).
  - Travel cost (there and back) is shown only when your own rate is set.
  - Free means no workshop, day away or class clash, as in the existing trainer check.
- **API**
  - `GET /api/workshops/extras/suggest-trainers`
  - `GET /api/workshops/extras/places`
  - `PUT /api/workshops/extras/places/{trainer|school}/:id` and `/places/rate`

## 10. Franchise centres
- **Linking:** the platform owner links a centre organization to its head office with a royalty percentage (**Organizations → Franchise links**). This is one level only, and a head office cannot be a centre.
- **Head office view:** **Finance → Franchise centres** shows, per centre and month, only totals:
  - active students
  - new admissions
  - fees collected after refunds
  - royalty due
  - what was received
- **Recording a royalty**
  - It is recorded once the month is over, and keeps a copy of the figures it was based on.
  - Each centre and month is recorded once.
- **Centre view:** each centre sees its own statement for six months.
- **Privacy:** children, families and staff stay separate per organization, as before.

## Settings and permissions
- **New permissions**
  - `expense:manage` (super admin, org admin, owner, accountant)
  - `franchise:read` (super admin, org admin, owner)
- **New server setting:** `RESTORE_CHECK_DATABASE`, optional (see `server/.env.example`).
- **File uploads:** `expense:manage` may upload receipts.

## Tests
- `server/tests/growth_trust_ops.test.ts` covers all ten, including:
  - a real backup restored into a scratch database
  - the RFC 6238 test vectors
- `tests/hardening.test.ts` lists the reviewed public signing routes and the two-step sign-in steps.
