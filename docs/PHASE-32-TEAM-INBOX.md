# Phase 32: Team inbox, smarter bots, parent help desk, bot analytics, broadcasts, Instagram/Facebook

Migration `034_team_inbox.sql` is additive:
- **Phone columns:** `phone` in `wa_contacts`, `wa_conversation` and `wa_flow_sessions` is widened to 40 characters, so Instagram (`ig:<id>`) and Facebook (`fb:<id>`) people fit.
- **`wa_contacts`:** gains `channel`, `assigned_to` and `labels`.
- **`wa_flow_sessions`:** gains `resume_at` and `enter_step`, for wait steps.
- **`organizations`:** gains `office_days`, `office_open`, `office_close` and `inbox_auto_assign`.
- **New tables:** `wa_notes` (private team notes), `wa_quick_replies`, and `wa_flow_events` (start, step, action, finish and unmatched, for analytics).

## 1. Team inbox (`/bots/inbox`, menu: Team inbox)
- **Views:** All, Mine, Unassigned, and Waiting for team (bots paused), plus a label filter. Each chat shows its channel icon (🟢 WhatsApp, 📸 Instagram, 📘 Facebook), its assignee and its labels.
- **Assign:**
  - Pick a team member (anyone with `crm:manage`). They get an in-app notification and a push.
  - A team reply assigns the chat to the replier if nobody has it.
  - A hand-over goes to the lead's counsellor, or else the person with the fewest open chats.
  - **Auto-assign** (Bots page → Office hours and inbox) does the same for every new chat.
- **Labels:** up to 8 per chat. Labels can also filter broadcasts.
- **Team notes:** private notes, never sent to the parent.
- **Quick replies:** type `/` in the reply box and pick one with the arrow keys and Enter. `{name}` becomes the parent's first name. Manage them from **⚡ Quick replies**.
- **After 24 hours:** WhatsApp only allows an approved template once 24 hours have passed since the parent's last message, so the reply box becomes **📨 Send a template** (pick an active template and fill in its values). Opt-outs (STOP) are respected.
- **Alerts:** a new message on a paused chat pushes to the assignee.

## 2. New bot steps
- **🔀 Condition:** "If / Else if / Otherwise" branches. A rule can check for:
  - an enrolled family;
  - a new contact;
  - inside or outside office hours;
  - an answer that is, or contains, a value;
  - a grade between two numbers.

  Each rule has its own dot on the canvas.
- **🖼 Media:** an image, PDF or video from a public https link, with a caption.
- **⏱ Wait:** pauses from 5 seconds up to 7 days, then carries on by itself. The worker checks every minute. The bot stops if the parent's 24-hour window has closed or a person took over.
- **↪ Go to bot:** continues in another bot that is switched on. Loops are stopped after 5 jumps.
- **🏷 Update CRM:** sets the lead status, marks the lead hot, and adds a timeline note, for the children registered to that number.
- **🤖 AI answer:** answers the last message, or a set question, from the WhatsApp assistant's facts. It hands over when unsure.
- **Questions** can also expect a mobile number.
- **Simulator:** has **Enrolled family** and **Office hours** switches, shows media, notes waits, and explains each action in the order it happens.

## 3. Parent help desk (template "Parent help desk")
- **Who:** only for children registered to the number writing in. Anyone else gets "book a workshop / talk to us".
- **💰 Fees due:** totals the instalments due in the next 30 days, including overdue ones, with a Razorpay pay link when payments are configured.
- **📅 Next class:** title and time, plus the join link for online classes.
- **✅ Attendance:** classes attended in the last 30 days.
- **✨ Progress note:** the latest weekly highlight, with its photo page link.
- **Reuse:** the same four steps are available as Action steps in any bot.

## 4. Bot analytics
- **Per-step counts:** on the canvas, **📊 Show how many people reached each step** puts a 👥 count on every step for 7, 30 or 90 days, plus how many started, how many finished, and how many times each action ran.
- **Messages no bot understood** (Bots page): the most common messages no bot answered, grouped by text. Add them as keywords or as AI facts.

## 5. Broadcasts (`/bots/broadcasts`, menu: Broadcasts)
- **Who:** active students, open leads (filter by status), enquired but never booked, booked but did not come, came but did not join, or past students. Filters: grade range, branches, courses, inbox label. The count updates live.
- **What:** an approved template. Its values can use `{parent_name}`, `{learner_first_name}` and `{org_name}`.
- **When:** now, or at a chosen time.
- **Send:** creates a normal campaign draft and opens its preview. Nothing is sent until you confirm there.
- **Results:** sent, read, replied within 3 days, and booked a workshop within 7 days. **↻ Resend to unread** makes a new draft for those who did not read it.

## 6. Instagram and Facebook messages
- **Same bots, same inbox:** Instagram DMs and Facebook Page messages use the same bots and inbox. Buttons and lists become quick replies (up to 13).
- **Booking:** sends the booking page link.
- **Enquiries:** need a "mobile number" question saved as `mobile`.
- **Fees and other self-service:** WhatsApp only.

To switch it on:
1. In the Meta app (the same one as WhatsApp), add the **Messenger** and **Instagram** products and connect the Facebook Page and the Instagram professional account linked to it.
2. Generate a **Page access token** with `pages_messaging`, `instagram_basic` and `instagram_manage_messages`. A system-user token never expires. Set it as `META_PAGE_TOKEN`.
3. Optional: set `META_PAGE_ORG` to the school's slug. By default, messages go to the first school with bots switched on.
4. In the app's Webhooks settings, subscribe the **Page** object (field `messages`) and the **Instagram** object (field `messages`). Use the same callback URL (`/api/webhooks/meta`) and verify token as WhatsApp.
5. Submit the app for **App Review** for `pages_messaging` and `instagram_manage_messages` (Advanced Access) so it can message people who are not app testers.

Until then, it works for people with a role on the app.

## Also in this phase
- **Collapsible menu (desktop):** the **«** button next to the logo shrinks the left menu to an icon rail (hover shows each name). **»** opens it again. The choice is remembered per browser.

## Tests
`server/tests/phase32.test.ts` has 14 tests:
- **Engine:** conditions, media, wait, CRM, AI and jump steps; the simulator's timeline.
- **Runtime:** a wait resuming from the worker; the help desk end to end (fees, next class, attendance, progress, stranger branch, step stats); the CRM step; unmatched messages.
- **Inbox:** assign, labels, notes, views, quick replies, templates after 24 hours, and settings with auto-assign.
- **Broadcasts:** segment counts, a scheduled draft, results.
- **Instagram:** webhook parsing; the Instagram round trip through bots and the inbox.
