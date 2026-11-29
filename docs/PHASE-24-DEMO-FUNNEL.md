# Phase 24: Demo funnel (paid demo workshops, enquiries, the automatic journey)

Phase 24 builds on the Phase 14 demo classes. **Nothing changes for free demos**: the booking page, staff booking and the attended/no-show buttons work as before. Everything new is opt-in.

## The funnel

```
Ad / Google / school QR / referral  (?utm_source=…&utm_campaign=…  or  ?ref=…)
  → /book-demo/<school>                      public page
       ├─ pick a slot
       │    ├─ free slot  → booked at once → confirmation e-mail with a "manage" link
       │    └─ paid slot (e.g. ₹299 "Build Your First Robot")
       │          → seat held (default 20 min) → Razorpay payment link
       │          → paid: seat confirmed, receipt in Fees (kept as credit toward the course), parent + team e-mailed
       │          → not paid: seat released; "seat not paid" nudge
       └─ "Not sure yet? Ask us to call you" → enquiry → lead + counsellor (round-robin) + team e-mail
                                                → enquiry follow-ups on day 1 / 3 / 7 until they book
  → reminder the day before (with the manage link)
  → trainer marks Attended / No-show
       ├─ Attended → "what next" message → parent picks a course + call time → hot lead + follow-up for the counsellor
       └─ No-show  → "pick another time" message (the manage link allows one-click rebooking)
  → counsellor enrols them (Phase 14 Admissions: seat, fee plan, the ₹299 credit is already on their account)
```

## What staff see (Demo classes page)
- **New demo slot**: fee in ₹ (0 = free) and an optional grade band.
- **Settings card**: team alert inboxes (comma-separated), how long a paid seat is held, a hint on adding UTM tags to the link, and a warning if Razorpay is not connected (paid slots are then hidden from the public page).
- **Set up the journey** (needs `comms:manage`): creates seven editable e-mail rules in *Settings → Automatic reminders*. Running it again changes nothing. To add WhatsApp versions, create rules of the same kinds there with an approved AiSensy template.
- **Funnel numbers** (last 30 days): enquiries, seats confirmed, seats released unpaid, attended, missed, joined a course, demo fees paid.
- **Bookings**: fee and payment state, grade, source/campaign, number of moves, a **Release seat** button for held seats (also cancels the Razorpay link).

## What parents see
- `/book-demo/<school>`: prices and grade bands on each slot, a consent checkbox, paid slots redirect to Razorpay, and a call-back form.
- `/book-demo/manage/<signed token>`, linked in every e-mail and the Razorpay return URL. Parents can:
  - see the booking and pay if the seat is still held;
  - move it to another slot at the same price (up to 2 moves, at least 2 hours before; also allowed after a no-show);
  - cancel a future booking (the counsellor gets a follow-up, with a refund reminder if it was paid);
  - download a calendar (.ics) file;
  - after attending, ask for the next step.

  The token is an HMAC of the booking id, so nothing is stored and it cannot be guessed. The page shows only the child's first name.

## New automatic-reminder kinds
| Kind | Timing (`offset`) | Placeholders added |
|---|---|---|
| `demo_booked` | minutes after booking/payment (window: last 2 days) | `{manage_link}` + demo fields |
| `demo_upcoming` (existing) | hours before | now also `{manage_link}` |
| `demo_followup` | hours after the demo ends, attended only (≤ 7 days) | `{next_step_link}` |
| `demo_no_show` | hours after no-show (≤ 7 days, skipped if rebooked) | `{manage_link}`, `{booking_link}`, `{next_demo}` |
| `demo_unpaid` | hours after an unpaid seat was released (≤ 3 days, skipped if rebooked) | `{booking_link}`, `{next_demo}` |
| `enquiry_nurture` | days after the enquiry (one rule per day; stops once booked or closed) | `{booking_link}`, `{next_demo}` |

Every rule sends once per booking or enquiry, inside its sending hours. The look-back windows mean that switching a rule on never mails a backlog of old families. When WhatsApp is not connected, the reminder engine now runs the demo-journey rules by e-mail. All other rules (fees, classes, absences) behave exactly as before.

## Payments
- The seat's Razorpay link is created after the database transaction. If Razorpay fails, the seat is released and the parent sees "Online payment is not available right now".
- The existing `/api/webhooks/razorpay` handles demo links too. A payment link that does not belong to a fee is checked against demo seats. Expired/cancelled link events release held seats.
- A worker runs every minute. It releases seats whose hold ran out, but **first asks Razorpay whether the link was paid**, so a lost webhook never loses a paid seat. Money that arrives after a release still gets the seat back.
- The fee is recorded through the normal `applyPayment` with `creditOnly` (receipt number, audit, no installment touched). It sits as unallocated credit, so it can count toward the course fee when the family enrols.

## Database (migration 026)
- `organizations.demo_alert_emails`, `demo_hold_minutes`.
- `demo_slots.price_paise`, `grade_min`, `grade_max`.
- `demo_bookings`:
  - Payment: `amount_paise`, `payment_status`, `hold_expires_at`, `provider_link_id`, `pay_url`, `payment_id`, `paid_at`.
  - Tracking: `status_changed_at`, `grade`, `source`, `campaign`, `reschedule_count`.
  - New statuses: `pending_payment` and `expired`. The live-seat unique key now covers held seats.
- `crm_leads.enquiry_at`.
- `reminder_rules` kind check extended.

## API
| Method | Path | Who |
|---|---|---|
| GET/PUT | `/api/demo/settings` (+ `alert_emails`, `hold_minutes`, `payments_configured`) | crm:read / crm:manage |
| POST/PATCH | `/api/demo/slots` (+ `price`, `grade_min`, `grade_max`) | crm:manage |
| GET | `/api/demo/funnel?days=30` | crm:read |
| POST | `/api/demo/journey` | comms:manage |
| POST | `/api/public/demo/:slug/enquire` | public (honeypot, 6/min/IP, 4/phone/day) |
| GET | `/api/public/demo/manage/:token` (+ `/calendar.ics`) | signed link |
| POST | `/api/public/demo/manage/:token/reschedule` · `/cancel` · `/next-step` | signed link |

## Before launch
1. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. Point the Razorpay webhook at `/api/webhooks/razorpay` with the `payment_link.paid`, `payment_link.expired` and `payment_link.cancelled` events.
2. Configure SMTP (Hostinger mail works) so confirmations and journeys go out.
3. Demo classes → create the ₹299 slots → add the team inboxes → **Set up the journey** → turn the booking page on.
4. Optional: in Automatic reminders, add WhatsApp rules with your approved AiSensy templates for the same kinds.
5. Write down the refund and fee-credit policy that the cancellation follow-up refers to.

Tests: `server/tests/phase24.test.ts` (22 tests).

## Look and feel
The three demo screens use the Robokalam website style: Kiko, violet-to-pink gradients, rounded cards, and the Fredoka and Nunito fonts. They are `/book-demo/<school>`, `/book-demo/manage/<token>` and the body of `/demo`.
- Every rule lives in `web/src/demo-funnel.css` and is scoped under `.rkf` (the public pages) or `.rkf-admin` (the `/demo` page body). The OS shell (sidebar, top bar) and every other page keep their current look.
- The fonts are self-hosted through `@fontsource` and imported only by these pages.
- Kiko and the logo are in `web/public/brand/`. A school's own logo (Branding) is used when set.
