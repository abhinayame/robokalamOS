# Phase 45: fees, sign-in, events, holidays, bot results and GST

Nine features, a larger template gallery and a redesigned Templates screen. Migrations: `server/migrations/047_features.sql` and `048_event_certificates.sql`. They only add tables, columns and two permissions (`events:manage`, `calendar:manage`, given to owner, super admin, org admin and branch admin). No existing record, role or permission is changed or removed.

**Where:**

| Feature | Page | Who |
|---|---|---|
| Fee autopay | Learner → Fees → **Autopay** card | staff with `fee:manage` set it up; families see it once a mandate exists |
| Payment screenshots | `/fees` → **Payment screenshots** | `fee:read` (record / reject needs `fee:manage`) |
| GST invoices | `/fees` → **GST invoices**; invoice PDF on each payment | `fee:read`; settings need `fee:manage` |
| GST per branch, GST sales export | `/ops?tab=branches`, `/ops?tab=accounts` | `ops:read` |
| WhatsApp sign-in, booking reminder | `/settings/whatsapp-sign-in` | `org:manage` |
| Holiday calendar | `/holidays` | `calendar:manage` |
| Competitions & events | `/competitions` (staff), `/events/:org/:slug` (public sign-up) | `events:manage` |
| Bot results by option | Bot editor → **📊 Results by option** | anyone who can open the bot |
| Reschedule on WhatsApp | in the bot conversation | families |

## F1 Fee autopay
Razorpay Subscriptions (UPI AutoPay or e-mandate) for a learner's monthly fee. Staff create the mandate and share the approval link. A payment is recorded **only** from a signed Razorpay webhook or an API check; until then the card shows "waiting for approval". Cancelling stops future charges.

## F2 Unfinished demo booking reminder
A parent who picked a paid demo time but did not pay gets **one** WhatsApp reminder with the payment link while the seat is still held, after `demo_nudge_minutes` (default 10; 0 = off). It is only sent inside WhatsApp's 24-hour reply window, so no template or marketing charge is involved.

## F3 Payment screenshots
Images a family sends on WhatsApp after a fee reminder go to a queue. AI reads the amount, UTR and date as a **suggestion only**. A person then matches the screenshot to an existing payment, records a new payment (they must tick "checked with the bank"), or rejects it (optionally telling the family). Nothing is marked paid automatically.

## F4 WhatsApp sign-in for parents
On the login page, families can ask for a 6-digit code on WhatsApp. It works for 10 minutes, is rate-limited, and opens the **same** session as a password sign-in; there is no second authentication system. Staff accounts always use e-mail and password. The code goes out as an approved Meta AUTHENTICATION template (create one from Templates → Sign-in → "Sign-in code (OTP)").

## F5 Reschedule on WhatsApp
In the chat, a family can move a demo to another open time, or mark a class as leave and book a make-up within the usual limits.

## F6 Competitions and events
Events with team sizes, grade range, capacity, an optional fee and a public sign-up page. A paid team's place is held for 30 minutes and confirmed **only** when Razorpay confirms the payment. Staff can register teams, record offline payments, enter results and issue participation certificates.

## F7 Holiday calendar
Close one branch or all branches for some days. **Check what changes** shows the classes and families affected before anything happens. Classes can be cancelled, moved a week on, or left alone; class and fee reminders pause; each family gets **one** notice (WhatsApp within the reply window, otherwise an approved one-value template, otherwise e-mail). **Reopen** restores the classes that are still ahead.

## F8 Bot results by option
For each button or list option: how often it was chosen, by how many people, and what followed within 24 hours (a demo booked, handed to a person, or went quiet). These are **estimates from timing**, labelled as such, not WhatsApp delivery statuses.

## F9 GST invoices, Tally export and branch tax
When GST is on (GSTIN, legal name, state, rate, SAC, prefix), every payment gets a tax invoice numbered per financial year (e.g. `RK/2627/0001`). Fees are treated as GST-inclusive; CGST/SGST are split to the paisa. Edited payments update their invoice; voided ones show **CANCELLED**. Downloads: GST register (CSV), Tally sales vouchers (XML) and Zoho Books invoices (CSV). Operations → Branches shows refunds and GST per branch. Check the rate and SAC with your accountant; education services can be exempt.

## Templates
44 ready-made examples (admissions, classes, fees, events, growth, sign-in) in English, Telugu, Hindi, Tamil and Kannada, a phone preview, and sign-in code templates that can be created from the app.

## Tests
`server/tests/features45.test.ts` covers F1–F9. The full suite passes (54 files, 605 tests).
