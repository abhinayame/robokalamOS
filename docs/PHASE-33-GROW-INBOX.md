# Phase 33: WhatsApp forms, payment receipts, reply targets and scorecard, drip sequences, AI help in the inbox

Migration `035_grow_inbox.sql` is additive:
- **`organizations`:** gains `inbox_sla_minutes` (default 15) and `inbox_ai_intent`.
- **`wa_contacts`:** gains `sla_alerted_id`, `intent` and `intent_at`.
- **New tables:** `wa_sla_breaches`, `wa_sequences` and `wa_sequence_runs`.
- **`reminder_rules`:** the kind check now allows `fee_paid`.

## 1. WhatsApp forms (bot step 📝 Form)
- **What it does:** asks up to 8 fields in one step. Field types: text, name, number, grade, e-mail, mobile, choice (dropdown) and date. Each field can be required or optional.
- **Answers:** each answer is saved under its name (e.g. `{child_name}`) for later steps. The **Save enquiry** action uses `child_name`, `grade`, `interest` and `email`.
- **Field by field (works everywhere):** without a published form, the bot asks one field at a time and checks each answer. Choices become buttons (up to 3) or a list. Optional fields accept "skip".
- **Native form (one screen):** in the step's panel, **📝 Publish as WhatsApp form** creates the form on your WhatsApp Business Account, uploads it and publishes it. The bot then sends a **Fill in** button that opens the form inside WhatsApp, and the submitted answers come back to the bot.
  - **Changing a published form:** Meta does not allow it, so editing the fields un-publishes the step. Publish again after saving.
  - **Instagram/Facebook:** always field by field.
- **What it needs:**
  1. `WHATSAPP_PROVIDER=meta` with `META_WA_TOKEN` and `META_PHONE_NUMBER_ID` (already set for Cloud API sending).
  2. `META_WABA_ID`, the WhatsApp Business Account id (Meta Business Settings → Accounts → WhatsApp accounts).
  3. The token needs the `whatsapp_business_management` permission. A system-user token with that permission works.

## 2. Payment receipts on WhatsApp (reminder kind "Payment receipt")
- **Who gets it:** every captured payment, online or recorded at the desk, from the last 2 days. It is sent once per payment.
- **Tokens:** `{amount_paid}`, `{receipt_no}`, `{paid_date}`, `{receipt_link}` and `{balance_due}`.
- **Receipt link:** a signed link (`/api/public/receipt/<token>`) that opens the receipt PDF. Nobody can guess another family's link.
- **Template:** the WhatsApp desk gains a ready template (`fee_payment_receipt`), plus fee-due and overdue templates with a pay link.

## 3. Reply target and team scorecard (`/bots/scorecard`, menu: Team scorecard)
- **Reply target:** in minutes; 0 switches it off. When a parent's latest message has waited longer than this, inside office hours:
  - the person assigned to the chat gets an in-app notification and a push;
  - if nobody is assigned, all counsellors get it.
  - Each waiting message alerts once.
- **Scorecard (7, 30 or 90 days), per team member:**
  - chats assigned and chats answered;
  - replies;
  - median first reply (from the parent's first unanswered message to the next reply by a person; a bot reply resets the clock);
  - the share of replies within the target;
  - late alerts;
  - children who joined a batch from chats they own.

## 4. Drip sequences (`/bots/sequences`, menu: Drip sequences)
- **What it is:** up to 10 approved templates, each sent on a set day (0–90) at a set hour, in the school's time zone.
- **Triggers:** new enquiry, missed the workshop, came to the workshop, or added by hand.
- **Who is enrolled:** only families who trigger it after it was switched on, so switching it on never messages old leads.
- **When a family stops getting it:** as soon as they book a workshop, join a batch (or the lead is converted), are marked not interested or lost, reply STOP, or reply at all (optional).
- **Template values:** `{parent_name}`, `{learner_first_name}`, `{learner_name}`, `{org_name}`, `{booking_link}` and `{next_demo}`.
- **Results per sequence:** in progress, sent, booked, joined and replied. **👥 Families** lists each family's progress and can stop one.
- **Inbox:** each message shows in the inbox as `[sequence · step n: template]`.

## 5. AI help in the inbox
- **✨ Suggest replies:** up to 3 short replies based on the chat, the children registered to that number and your WhatsApp assistant facts. Click one to put it in the reply box, edit it, then send.
- **📝 Summary:** 2–3 sentences, what the parent wants and the best next step. It also tags the chat's intent.
- **Intent tags:** 🎯 Ready to book, 📚 Course info, 💰 Fees, 🕒 Timings, ⚠ Payment issue, 😟 Complaint. Switch on **Tag what each new chat is about** on the scorecard page to tag new chats automatically, a few per minute.
- **Safeguards:** the AI treats the conversation as data and never invents fees or promises beyond your facts. It needs `ANTHROPIC_API_KEY`.

## Tests
`server/tests/phase33.test.ts` has 9 tests:
- **Forms:** field by field (checking, choice buttons, skip); native form send and submit; webhook parsing; the form JSON and publishing through the Graph API.
- **Receipts:** a payment triggers the receipt rule, and its link opens the PDF while a forged link gets 404.
- **Reply target and scorecard:** one alert per waiting message; the scorecard numbers.
- **AI:** suggestions, summary and intent, the background tagger, and a 409 without a key.
- **Sequences:** time-zone scheduling; enrolment after switch-on, sending each step, stopping on booking, stats, and adding families by hand.
