# Phase 25: Growth features (promo codes, waitlist, referrals, course plan, robot share page, call queue)

Phase 25 builds on the Phase 24 demo funnel. Everything is additive and off until staff use it. Migration `027_demo_growth.sql` adds new tables and columns only.

## 1. "My child's robot" share page and certificate
- **Staff:** on `/demo` → Bookings, use **✨ Plan & photo** on an attended child to upload a photo of the robot. It must show the robot only, with no faces (JPG, PNG or WebP, up to 6 MB, type checked from the file content).
- **Certificate:** choose a certificate design in *Booking page settings → Growth settings*. Each child then gets a certificate with a public verification code when marked attended. You can also issue one from the same panel.
- **Parent:** the booking page shows the certificate download and a switch for the **public robot page**. The page is off until the parent switches it on, and they can switch it off again at any time.
- **What the page shows** (`/robot/<token>`): the child's first name only, the robot photo, the workshop and date, the certificate, and an invite link.
  - It uses a separate signed link, so it gives no control over the booking.
  - WhatsApp shows a preview with the photo, because the server adds Open Graph tags for `/robot/*`.

## 2. Course plan after the workshop
- **Trainer:** ticks what the child enjoyed (robotics, coding, AI, electronics, design), writes a note for the parent, and picks a recommended course.
- **Parent's booking page:**
  - the note and interests;
  - the recommended course and its open batches (schedule and seats left);
  - a **fee-credit countdown** (paid families only): "N days left to enrol with your ₹299 adjusted". The length is set in Growth settings, and 0 hides it.
- **Asking for a batch:** the parent picks a batch and taps **Reserve my seat in this batch**. No payment is taken. This creates a hot lead with the batch on it, a follow-up for the counsellor, and a team e-mail. The counsellor completes the admission as usual (Learner 360 → Admit).

## 3. Referrals
- **Invite link:** every booked family gets a personal invite link (e.g. `…/book-demo/rk?invite=AARAV54P`) on their booking page, with copy and WhatsApp buttons.
- **Friend discount** (Growth settings, 0 = off): a friend who books a paid seat with the link pays less. A promo code and the invite discount never stack.
- **Referrer reward** (Growth settings, 0 = off):
  - When the friend's lead becomes *converted*, the reward appears as due on `/demo` → **Referrals**.
  - Staff give the credit in Fees (for example as a discount), then click **Mark reward given**.
  - The system never moves money by itself.
- **Referrals tab:** a leaderboard with each family's invited friends and how far each got.

## 4. Counsellor call queue (`/demo/calls`)
- **Ranking.** Open leads from the last 30 days are scored by:
  - asked for a call or a batch;
  - attended recently;
  - fee credit about to run out;
  - missed the workshop;
  - seat not paid;
  - new enquiry never called;
  - follow-up overdue;
  - hot lead.

  A family called in the last 24 hours drops down the list.
- **Each card** shows the reasons, the child's interests, a short call script, and **Call** and **WhatsApp** buttons.
- **Logging a call** takes one tap: Ready to enrol, Interested, Call later, No answer or Not interested.
  - The call is logged on the CRM timeline and today's follow-ups are closed.
  - The lead status moves on, and the next follow-up is scheduled.
- **Filter:** "Assigned to me".

## 5. Waitlist and promo codes
- **Promo codes** (`/demo` → Promo codes):
  - % off, ₹ off, or a free seat;
  - optional limit on uses and expiry date;
  - switch on or off.

  Parents enter a code under the details form and see the new price before paying. A free-seat code books the seat straight away with no payment.
- **Waitlist:**
  - Full sessions appear on the booking page as "Join waitlist" tickets.
  - When a seat frees up (cancellation, unpaid hold released, slot capacity raised), the 1-minute worker offers it to the next family. The offer is held for up to 3 hours, or until an hour before the session.
  - The family gets an e-mail with a link that pre-selects the session, and the team is alerted.
  - The held seat is not available to anyone else until the offer ends.

## API
| Method | Path | Who |
|---|---|---|
| GET | `/api/public/demo/:slug/price?slot_id&promo_code|invite` | public |
| POST | `/api/public/demo/:slug/waitlist` | public (honeypot, rate limited) |
| POST | `/api/public/demo/manage/:token/share` · GET `…/certificate.pdf` | signed manage link |
| GET | `/api/public/demo/share/:token` (+ `/photo`, `/certificate.pdf`) | signed share link, only when the parent switched it on |
| GET/POST/PATCH | `/api/demo/promos` | crm:read / crm:manage |
| GET/DELETE | `/api/demo/waitlist` | crm:read / crm:manage |
| GET | `/api/demo/referrals` · POST `/api/demo/referrals/:friendId/reward` | crm:read / crm:manage |
| GET/PUT | `/api/demo/growth-settings` | crm:read / crm:manage |
| GET/PUT | `/api/demo/bookings/:id/plan` · POST/GET/DELETE `…/photo` · POST `…/certificate` | crm:read / crm:manage |
| GET | `/api/demo/queue[?mine=1]` · POST `/api/demo/queue/:learnerId/outcome` | crm:read / crm:manage |

Tests: `server/tests/phase25.test.ts` (13 tests).
