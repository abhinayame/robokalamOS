# Phase 30: Keep and grow (renewals, weekly progress, win-back, WhatsApp ads, camps, kit, check-in, reviews, owner report)

Migration `032_demo_grow.sql` is additive:
- **Courses:** `next_course_id`, the course path.
- **Organization settings:** kit name, link and price, and how many days before a batch ends to start the renewal conversation.
- **Workshop slots:** `kind` (`demo`/`camp`), `camp_days` and `sibling_discount_paise`.
- **Bookings:** `kit_clicked_at`, `review_clicked_at` and `checked_in_at`.
- **New tables:** `demo_camp_days`, `learner_highlights` and `renewal_requests`.
- **Seven new reminder kinds:** `course_renewal`, `weekly_progress`, `demo_review_ask` and four `reengage_*`.

## 1. Renewals and the at-risk radar (`/demo/keep`, menu: Keep families)
- **At risk:** children in active batches who missed 2 or more of their last 3–4 classes, have a fee more than 7 days overdue, or handed in no work for 3 weeks while work was set. Each shows the reasons.
- **Ending soon:** batches ending within *N* days (default 21) where the child has no later batch booked. Each shows the next course from the **course path** (Booking page settings → Robot kit and course path).
- **Logging a call:** one tap (*will continue / thinking / no answer / leaving*). "Thinking" and "no answer" schedule a call-back follow-up.
- **Renewal message:** the email rule *"Keep families: course renewal"* (WhatsApp template `course_renewal_offer`) sends once per batch, with a signed link to **/renew/…**.
  - The parent sees the next course and its batches, then taps **Yes, keep the seat**. No payment is taken.
  - The counsellor gets a follow-up and the team gets an email.
  - Once a family has asked, they get no more renewal messages for 60 days.

## 2. Weekly progress highlights (`/highlights`, menu: Weekly highlights)
- **Writing them:** trainers see only their own batches. For each child they write a line about the week, can press **✨ Make it parent-friendly** (AI rewrites it without adding facts), add a robot photo, and mark it **Ready to send**.
- **Sending:** ready notes go out through *"Keep families: weekly progress"* (WhatsApp template `weekly_progress_note`). The message links to a signed page, **/week/…**, with the note, the photo and the last 30 days' attendance.

## 3. Win back (`/demo` → Win back)
- **Four groups, with live counts:**
  - enquired but never booked (over 2 weeks ago);
  - missed the workshop or didn't pay;
  - attended but didn't join;
  - past students.
- **Messages:** email rules *"Win back: …"*, and the WhatsApp template `winback_next_workshop` (category **Marketing**, includes "Reply STOP").
- **Starting switched off:** they send only with **Send now**. You can switch them on later to repeat.
- **Frequency cap:** a family gets at most one win-back message every 2 weeks (or the rule's gap), across all four groups. Opt-outs are always respected.

## 4. Click-to-WhatsApp ads
- **Capturing the ad:** the first message from a Click-to-WhatsApp ad carries the ad's `ctwa_clid` and ad id. The WhatsApp chat booking keeps them, so the booking is tagged `source = whatsapp_ad` with the ad headline as the campaign.
- **Reporting:** booked, paid and enrolled events go to Meta's Conversions API as business-messaging events, using `ctwa_clid`, plus `META_WABA_ID` when set. The dataset must be linked to the WhatsApp account in Events Manager.
- **Ads & ROI tab:** shows `whatsapp_ad` as its own channel.

## 5. Holiday camps
- **Creating one:** **New workshop slot → 🏕️ Holiday camp** sets the number of days (same time each day) and a sibling discount.
- **Booking:** the booking page shows "🏕️ 3-day camp · 10–12 Dec" and the sibling offer. After booking, **Book a brother or sister** keeps the parent's details.
  - A second child of the same parent automatically gets the sibling discount.
  - The discount never adds on top of a promo code.
- **Attendance:** the trainer's run screen has a **Day 1…N** picker to mark who came each day. ✓ Present (once) marks the whole camp and issues the certificate.

## 6. Kit, door check-in and reviews
- **Kit:** set the kit name, shop link and price in Booking page settings. Families who attended see **🧰 Keep building at home** on their booking page.
  - The link goes through `/api/public/demo/manage/…/kit`, which counts the first click and adds UTM tags.
  - The thank-you email can use `{kit_link}`.
- **Door check-in:** **📱 Door check-in QR** on the run screen. Parents scan it, type the last 4 digits of the mobile they booked with, and their child is marked present, which also issues the certificate.
  - It is open from 15 minutes before the session until it ends.
  - It is rate-limited.
- **Reviews:** the Google review link given to 9–10 ratings is now counted. The new rule *"Demo journey: Google review request"* (WhatsApp `demo_review_request`) asks once, 24 hours later, if the family hasn't opened it yet.

## 7. Monthly owner report (`/demo` → Monthly report)
- **What it shows:**
  - new families, bookings (including on WhatsApp), attended and camp children;
  - joined a course, renewals asked;
  - money collected and workshop revenue;
  - NPS, review-link opens, kit-link opens and progress notes;
  - children at risk now and batches ending soon;
  - top booking sources.
- **Sharing:** **Copy share link** gives a signed `/owner-report/…` page with counts only, no names. **E-mail it** sends it to the team inboxes.

## Tests
`tests/phase30.test.ts` covers:
- the at-risk reasons, renewal list, renewal page and request, and the one-time renewal message;
- trainer highlights with batch scoping, AI polish, photo, the signed page and the message;
- win-back counts, rules that start off, and the 2-week cap;
- ad referral parsing and crediting the booking;
- camp creation, sibling discount, day attendance and permissions;
- door check-in (timing, wrong digits, success), kit and review redirects with click counts;
- the owner report: staff view, signed share page with no names, and email.

Two older tests were also updated:
- **`phase26`:** the review link now goes through the counted redirect.
- **`phase28`:** the weekly summary test reads the queued e-mail instead of racing other test files for the shared outbox.
