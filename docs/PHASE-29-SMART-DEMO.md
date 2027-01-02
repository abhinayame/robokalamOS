# Phase 29: Smart demo: confirmations, WhatsApp booking, AI counsellor, scoring and team performance

Migration `031_demo_advanced.sql` is additive:
- **Bookings:** `confirmed_at` and `confirm_via` on `demo_bookings`.
- **Organization switches:** `demo_wa_bot`, `demo_ai_replies` and `demo_ai_facts` on `organizations`.
- **New table:** `wa_chat_sessions`, which holds one short-lived conversation per phone.
- **New reminder kind:** `demo_enrol_pending`.

## 1. Tap-to-confirm reminders
- **New template:** the day-before WhatsApp reminder has a new version, `demo_reminder_confirm`, with two **Quick reply** buttons: *Yes, we'll be there* and *Can't make it*.
  - Submit it in WhatsApp Manager with those exact button texts.
  - Then save its name in **/demo → Booking page settings → WhatsApp journey**. A **New version** chip marks messages whose saved name is older than the suggested one.
- **"Yes":** the family's next booking (within 3 days) is marked confirmed, and the parent gets a thank-you with the map link. A plain "yes", "ok" or "coming" works too.
- **"Can't make it":** the seat is freed (the waitlist picks it up), the counsellor gets a follow-up, and the team gets an e-mail. The parent is told the team will be in touch, with a small link if they want to pick another time themselves.
- **Where it shows:**
  - a confirmed chip on the trainer's run screen and in the bookings list;
  - a **✅ We'll be there** button on the parent's booking page.
- **Number with no booking coming up:** a "yes" goes to the counsellor as before.

## 2. Booking inside WhatsApp (Meta Cloud API only)
- **Switch it on:** **Booking page settings → WhatsApp assistant**.
- **The conversation:**
  1. A parent messages "Hi" or "Book".
  2. They get a list of the next 10 open sessions.
  3. They pick one, type the child's name and the grade.
  4. They get the Razorpay link, or the confirmation for a free session.
- **Same checks as the booking page:** prices, seat holds, the rate limit and the journey all apply, because it runs through the same code (`publicBook`). Bookings are tagged `source = whatsapp`.
- **Parent's name:** taken from the WhatsApp profile name.
- **Leaving:** "exit" or "no" leaves without booking. The conversation expires after 30 minutes.
- **Families with a seat coming up** don't get the menu: their "Hi" goes to the counsellor.
- **STOP and START** keep their meaning everywhere.

## 3. AI counsellor (optional, needs `ANTHROPIC_API_KEY`)
- **Drafted follow-ups:** in the **Call queue**, **✨ Draft message** writes a 40–90 word WhatsApp follow-up from:
  - the trainer's note and the child's interests;
  - the parent's rating;
  - the recommended course.

  The counsellor edits it, then sends it with one tap or copies it. Nothing is sent automatically.
- **AI answers (switch on in WhatsApp assistant):** the AI answers questions from the facts the team writes (fees, timings, address, courses) plus the open sessions.
  - **Handing over:** when it is unsure, or the question is about a refund, payment, safety or wanting a person, it says a counsellor will call and e-mails the team.
  - **Limit:** 6 answers per number per day.
  - **Counsellor view:** the reply is still logged on the lead for the counsellor.
- **Model:** every request asks for JSON that matches a schema. The model is `AI_MODEL` (default `claude-sonnet-5-6`, low effort). Reading jobs (visiting cards, bills, payment screenshots, inbox intent tags) use the cheaper `AI_FAST_MODEL` (default `claude-haiku-5-5`) and are retried on `AI_MODEL` if that model declines or fails; set `AI_FAST_MODEL` to the same value as `AI_MODEL` to turn this off, and requests the model declines are retried on a suitable model in the same call. The key stays on the server.

## 4. Lead score in the call queue
- **The score:** each family gets a 0–100 score for how likely they are to enrol, built from:
  - how they came (referral, school, WhatsApp, ad);
  - grade;
  - attendance and confirmation;
  - payment;
  - rating;
  - asking about the next step, replying on WhatsApp, or starting to enrol;
  - the lead temperature.
- **In the queue:** 70+ shows **🔥 Likely to join**, and hovering shows the reasons. The queue still sorts by urgency, with likely families edging ahead.

## 5. Finish-enrolling nudge
- **New reminder kind:** `demo_enrol_pending`. It goes once, 3 hours after a family started enrolling (online enrolment) without paying, while the payment link is still open.
- **E-mail:** the rule is added by the journey set-up ("Demo journey: finish enrolling").
- **WhatsApp:** the template is `demo_enrol_reminder`.
- **Instalment plans** keep working as in Phase 26: the first instalment online, and the rest as fee dues with the normal fee reminders.

## 6. Team performance (`/demo` → Team performance)
- **What it shows**, per trainer and per branch over 30, 90, 180 or 365 days:
  - sessions;
  - attendance rate;
  - rating (NPS);
  - families enrolled;
  - workshop and enrolment revenue, and revenue per session.
- **Best days and times:** ranked by turnout and enrolments.
- **Coaching notes:** many no-shows, good turnout but few enrolments, low ratings, or "converts well".

## 7. Less push to reschedule
- **After booking:** the success screen says *"View my booking"* and that details were sent on WhatsApp.
- **Booking page:** it leads with **✅ We'll be there** and *Add to my calendar*. Moving or cancelling is a small grey line at the bottom (*"Plans changed? Pick another time or cancel"*).
- **After a missed session:** picking another time stays prominent, because that is the point then.
- **E-mails and the new confirmation template** say *"View my booking"* / *"Your booking details"* instead of *"change or cancel"*.

## Settings
- **AI:** `ANTHROPIC_API_KEY`; `AI_MODEL` is optional.
- **WhatsApp:** booking inside WhatsApp and AI answers need `WHATSAPP_PROVIDER=meta`. Free-form replies are not available through AiSensy here.

## Tests
`tests/phase29.test.ts` covers:
- button and plain-text replies;
- confirmation from the booking page;
- the full in-chat booking, including bad input, exit, and families who already have a seat;
- AI answers and hand-over (with a fake model);
- the AI draft and who can use it;
- scoring;
- performance numbers and organization isolation;
- the enrolment nudge;
- the journey templates.
