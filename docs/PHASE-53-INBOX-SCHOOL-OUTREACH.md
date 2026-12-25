# Phase 53: inbox tools for people met in person, and school workshops

Phase 53 builds on Phase 52 (start a chat with any number). It has 13 parts. Each one reuses what already exists: the team inbox, contacts, partner schools (`demo_partners`), click-to-chat links, the holiday calendar, Razorpay payment links and the webhook. There is no second contact list, and no second login or role system.

## In the team inbox (Engage → 💬 Team inbox)

| # | Feature | How to use it |
|---|---|---|
| 1 | **Scan a visiting card** | **✏️ New chat → 📷 Scan a visiting card.** AI reads the photo and fills in the number and name. It also shows the title, school, city and email. It returns only what is printed. A number is offered only if it is a valid mobile. Nothing is sent until you check the details and press Send. The photo is not stored. If AI is not set up on the server, the app says so and you type the details instead. |
| 2 | **Follow-up reminders** | In New chat, **⏰ Remind me if they have not replied in** 1–14 days. If they have not replied by then, you get a notification and the chat shows in the **⏰ Follow up** folder (your own chats only). In the chat, **📨 Send a follow-up template** or **✓ Mark done** ends it. A reply from them ends it too. Nothing is ever sent to them automatically. |
| 3 | **Start a chat from a QR code** | **🔗 QR codes** opens Engage → Links & QR. Tick **Count the chats it starts**. The ready message then ends with a short code like `(ref K7Q2M)`. When someone sends it, the chat is counted once per number. If you set a label for the link, the contact gets it. If you also tick the consent option, their first message is recorded as an opt-in (source `qr`). Tick that only if the poster says so. It never applies to someone who replied STOP. Editing a link keeps its code, so printed posters keep working. |
| 4 | **Link a chat to a school** | Side panel → **🏫 School**: pick a partner school, or **+ New partner school…**. The chat then shows that school's workshops, and **+ New workshop** creates one already filled in. |
| 5 | **Hand over with a note** | Side panel → **Assigned to**: pick a colleague, type a note, then **🤝 Hand over**. The note is saved in team notes and goes with their alert. It is never sent to the contact. |
| 6 | **Schedule a message** | **⏰** in the reply box, or **⏰ Schedule one** when the 24-hour window is closed. A normal message can only be scheduled before the 24-hour window closes. An approved template can be scheduled for any time in the next 30 days. When it is due, it is checked again: STOP, the window, the template's approval and marketing limits. If it can't be sent, you are told why. You can cancel it while it is waiting. |
| 7 | **Results per team member** | **📊 Results**: for each person, chats started, new contacts, delivered, read, not delivered, replied, follow-ups due and workshops booked. Every column says where its figure comes from. **Meta** means WhatsApp's own delivery reports. **Our log** means our records. **Estimate** means workshop requests from those numbers after the chat started, which may have come for another reason. |
| 8 | **Pinned templates** | **☆** next to the template picker pins it for you, up to 3. Pinned templates show first, marked ⭐. Pins are per person. |
| 12 | **Who may start chats** | **⚙ New chat rules** (needs `engage:manage`) switches starting new chats on or off per person. It needs the new permission `inbox:start_chat`, which the migration gives to every role that has `crm:manage`, so nobody loses access. Someone switched off can still reply and send templates in existing chats. |
| 13 | **Daily limit** | In the same window, set a limit on new chats per person per day for the whole organization, or a different limit for one person. It counts in the organization's time zone. This protects the number's quality rating with Meta. |

## School workshops (new page: 🏫 School workshops)

| # | Feature | How it works |
|---|---|---|
| 9 | **Workshop calendar in the booking bot** | **⚙ Calendar** sets the days you run workshops, how many you can run on one day, and the earliest and latest dates offered. Free dates leave out whole-organization holidays (Holiday calendar) and days that are already full. The *School workshop: book in a few taps* bot now asks for one of these real dates, or *Other date: call me*. It then saves the request on this page (source 🤖), so that date is no longer offered to the next school. Booking a full day by hand asks first (**Book it anyway**). In the bot builder, the two new actions are *Find free school workshop dates* and *Save a school workshop request*. |
| 10 | **Quote and payment link** | **💳 Quote**: you type the price per student and the number of students. The app never fills in prices. It makes a Razorpay payment link and, if the school has written in the last 24 hours, sends the quote in their chat. If not, it says so and gives you the text to copy. A new quote cancels the old link. The workshop shows **Paid** only when Razorpay's signed webhook confirms the payment. Then a requested workshop becomes confirmed, the school is thanked in the chat if its window is open, and the person who made the workshop is notified. Without Razorpay keys, no quote is made and the app says why. |
| 11 | **Report afterwards** | **📋 Report**: students who took part, certificates issued, a few words, and up to 6 photo links (https). It marks the workshop done and sends the report, then the photos, with an invitation to book again or recommend another school. As with the quote, it is sent only inside the 24-hour window. If the window is closed, you get a clear message and the text to copy. |

## Rules kept

- Only official Cloud API (or the configured provider's) sends. There is no WhatsApp Web automation.
- Templates go out only when approved. Normal messages go out only inside the 24-hour window.
- STOP is always respected. A link never opts someone back in, and a QR code never records consent for a number that has opted out.
- Marketing frequency caps and Meta's own limits are checked when sending, including for scheduled templates.
- "Paid" comes only from the Razorpay webhook. Prices are always typed by staff.
- Meta's delivery statuses are kept apart from our own counts and from estimates.
- Every new action is audited: `inbox.card_scanned`, `inbox.message_scheduled`, `inbox.new_chat_rules_saved`, `workshop.*`.

## Technical

- Migration `059_inbox_school_followups.sql` adds:
  - the `inbox:start_chat` permission
  - `inbox_member_rules`
  - `wa_engage_settings.new_chat_daily_cap`
  - `wa_chat_starts`
  - `wa_template_pins`
  - `wa_scheduled_messages`
  - `chat_links.ref_tag/opt_in/label`
  - `chat_link_starts`
  - `workshop_settings`
  - `school_workshops`
  - `wa_contacts.partner_id`

  It changes no existing rows.
- Server:
  - `server/src/modules/bots/outreach.ts`: new chat, card scan, rules, pins, follow-ups, scheduled messages, results, school link. It runs a worker every 30 seconds for follow-ups and scheduled messages.
  - `server/src/modules/ops/workshops.ts`: `/api/workshops`, free dates, quote, report, payment from the webhook.
  - Bot engine: list options whose label becomes empty are hidden. This lets the bot show only as many dates as are free.
- Web:
  - `web/src/pages/inboxExtras.tsx`: the inbox pieces.
  - `web/src/pages/Workshops.tsx`: the new page.
  - `EngageTools.tsx`: link tracking fields.
- Tests:
  - `server/tests/inbox_school_followups.test.ts` (20 tests).
  - `server/tests/school_outreach.test.ts`, updated for real dates.
