# Phase 64: calling, Lead Ads, EMI, meetings, lesson plans, term reports, Drive backups, owner alerts

Nine features built on the modules that already exist. Nothing is rebuilt. There are no new contacts, users or CRM tables. Migration: `server/migrations/074_phase64.sql`. Server code: `server/src/modules/p64/`. Screens: `web/src/pages/Phase64.tsx`. Tests: `server/tests/phase64.test.ts`.

| # | Feature | Where in the app | Permission |
|---|---|---|---|
| 1 | Cloud calling (Exotel or Tata Tele Smartflo): click to call, recording, automatic call log | CRM → **Calls & Lead Ads**; a **☁️ Cloud call** button and a call history in the Sales hub copilot | `crm:read` to see calls, `crm:manage` to call, `org:manage` for setup |
| 2 | AI call summaries: summary, objection, next step, automatic follow-up | the call list and the Sales hub copilot | same as 1 |
| 3 | Meta Lead Ads into Leads, with a WhatsApp welcome | CRM → Calls & Lead Ads → **Meta Lead Ads** | `crm:read`; `org:manage` for settings |
| 4 | EMI on course fees (Razorpay) | Finance → **EMI options**; a line under fees on the parent page | `fee:read`, `fee:manage` |
| 5 | Parent–teacher meetings: slots, booking, reminders, progress note with next course | Classroom → **Parent meetings**; a booking card on the parent page | `classroom:manage` |
| 6 | AI lesson plans and worksheets (PDF) | Classroom → **Lesson plans (AI)** | `classroom:manage`, batch trainer or admin |
| 7 | Term report card (PDF), sent on WhatsApp or by e-mail | Classroom → **Term report cards** | `classroom:read`; `comms:announce` to send |
| 8 | Database backups copied to Google Drive, plus a monthly backup report e-mail | Platform → Google Drive backup | super admin |
| 9 | Owner WhatsApp alerts for unusual events | Overview → **Owner alerts** | `org:manage` |

## What you must set up (nothing works on its own)

### 1–2 Exotel and AI summaries
1. In Exotel, go to API settings. Copy the Account SID, API key and API token into **Calls & Lead Ads → Exotel setup**. Choose the region and the ExoPhone. The token is stored encrypted and is never shown again.
2. Copy the two addresses shown on that screen into Exotel:
   - the **status callback**;
   - a **Passthru** applet after "Connect" in the incoming flow.

   Both carry a secret token; a wrong token gets a 404.
3. Each counsellor needs their own mobile on their profile. Exotel rings that phone first, then the family.
4. For summaries, the server needs two keys:
   - `ANTHROPIC_API_KEY`, for the summary itself. It runs on the fast (Haiku) model.
   - `OPENAI_API_KEY`, for speech to text. You can optionally set `STT_MODEL` and `STT_API_BASE` for any OpenAI-compatible `/audio/transcriptions` service.
5. **Consent:** add a line such as "This call may be recorded for quality and training" to the ExoPhone greeting **before** switching on recording or summaries.

What gets stored: the call itself, one CRM activity per call, and a follow-up when the AI suggests one or a call is missed. The transcript is **not** stored. Recordings play through the server, so your Exotel credentials never reach the browser.

### 1–2 (alternative) Tata Tele Business Smartflo
You use one provider at a time. Choose it in **Calls & Lead Ads → Calling setup**. Switching changes how new calls are made; past calls stay in the log. A saved token is never carried over from one provider to the other.

1. In the Smartflo portal, go to **API Connect** and create an API token. Enter it on the Calling setup screen with the DID (virtual number) families should see. The token is stored encrypted.
2. Create each counsellor as a **Smartflo agent with the same mobile number** as on their OS profile. Smartflo rings that number first, then the family.
3. In the Smartflo portal, go to **Webhooks** and add one for **Call hangup (missed or answered)**: method POST, content type JSON. Paste in the URL and the payload template shown on the setup screen.

   The URL carries a secret token; a wrong token gets a 404. Variables Smartflo leaves unfilled are ignored.
4. Turn call recording on in Smartflo itself. If the hangup webhook arrives before the recording is ready, the OS looks the recording up in Smartflo's call records. It tries up to 5 times, over the first hours after the call.
5. **Consent:** before using recording or AI summaries, add a line such as "This call may be recorded" to your Smartflo greeting.

Technical notes:
- The API base is `https://api-smartflo.tatateleservices.com/v1`. `SMARTFLO_API_BASE` overrides it, which is only needed for tests.
- The token is sent as `Bearer <token>`. If Smartflo refuses that, it is sent once as the bare token.
- Numbers are sent as 10 digits. The OS's call id is sent as `custom_identifier`, and Smartflo's `call_id` is stored.
- Incoming calls are matched to the family by the caller's number. No new contacts are created.
- Built from Smartflo's public integration guides and tested against a local stand-in only. Make one real test call before relying on it.

### 3 Meta Lead Ads
- Set `META_PAGE_TOKEN` on the server: a Page token with `leads_retrieval`. `META_APP_SECRET` is already used to sign webhooks.
- In Meta for Developers, subscribe the app to the Page's **leadgen** field. Use the same webhook URL as Instagram and Facebook messages: `/api/webhooks/meta`.
- In **Meta Lead Ads** settings, enter the Facebook Page id. One Page can belong to only one organization.
- Leads go through the same enquiry path as the website form, so an existing parent's number is matched and no duplicate is made. The lead source is "Meta Lead Ads" plus the campaign name.
- A retry from Meta is ignored.
- The welcome goes **only** as an approved WhatsApp template, because a new lead has no open 24-hour window.

### 4 EMI
- Switch EMI on in your **Razorpay dashboard** (card EMI, cardless EMI, pay later). Then add offers on **EMI options**.
- The figures families see are labelled **indicative**. The bank or lender shows the final terms at checkout.
- A fee counts as paid only when the signed Razorpay webhook confirms it. The method (EMI, card, UPI…) is then recorded in `payments.gateway_method`, and the uptake table reads from that column.

### 5 Meetings
- Trainers open slots for themselves. Admins can open slots for any trainer.
- A family sees only the slots of their own child's trainers, can hold one active booking per trainer, and gets a reminder 2–26 hours before the meeting.
- Afterwards, the trainer saves a progress note and can suggest the next course; **Save and send to family** sends it with the renewal link.

### 6 Lesson plans
- The plan is drafted from the course, the grade, the syllabus topic and what the last classes covered, using the AI key on the server.
- It prints as three PDFs: the plan, the worksheet (no answers) and the answer key.
- It is marked as an AI draft; check it before teaching.

### 7 Term report cards
- The card is built from real records: monthly reports over the term, attendance, topics covered in classes the child attended, projects, the score trend and the trainer's note.
- Sending is a two-step action: **Check who gets it** (a dry run), then **Send**. Each card is sent only once.
- Channel: a WhatsApp document if the family wrote in the last 24 hours; otherwise your chosen template ([parent, child, link]); otherwise e-mail.

### 8 Drive backups and report
- You need Google Drive connected (Platform page), `BACKUP_PASSPHRASE` set (only **encrypted** database backups are copied, up to 1.5 GB), and `RESTORE_CHECK_DATABASE` set for the restore check.
- The copy runs with the 6-hourly maintenance. It is checked by md5, and errors show on the Platform page.
- On the 1st of each month, a backup report is e-mailed to the platform alert e-mails (or to the super admins).

### 9 Owner alerts
These alerts check every 15 minutes. Each one is off until you set its limit:
- a refund above ₹X;
- a branch's collections over the last 7 days falling by X% against its 4-week average;
- a trainer cancelling X classes in 7 days;
- X complaints in the inbox in 24 hours. This needs AI intent tagging turned on.

Each alert is raised once. It shows in the app for admins and goes to the owner numbers on WhatsApp: as a session message inside the 24-hour window, otherwise as the chosen template.

## WhatsApp rules kept
- No message goes to anyone who opted out.
- Free text is sent only inside the 24-hour window. Outside it, only approved templates. Without one, e-mail is used, or nothing is sent.
- There is no WhatsApp Web automation and no bulk sending outside the official API.

## Not tested live
Exotel, Meta Graph, Razorpay, speech to text and the AI were tested against local stand-ins and signed webhooks. Try each one with your real accounts before relying on it.
