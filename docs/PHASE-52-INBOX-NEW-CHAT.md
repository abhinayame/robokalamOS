# Phase 52: start a WhatsApp chat with any number

A team member can message a number that is not a contact yet, for example a school principal met that day, without importing a CSV.

## How to use it

1. Open **Engage → 💬 Team inbox** and click **✏️ New chat** (shown to people who can manage the inbox: `crm:manage`).
2. Type the mobile number. Ten digits get +91 added; other countries need `+` and the country code. A name is optional.
3. Choose an approved template, then fill in its values. A value named like "name" is filled from the name you typed. If the template starts with a photo, video or document, give an https link to it. If a button link ends in `{{1}}`, give the end of the link.
4. Tick **They agreed to get WhatsApp messages from us**, then click **Send**.

The chat opens straight away, assigned to you. It shows in **Open** and **Mine** even before they reply. When they reply, the 24-hour window opens and you can type normal replies.

Inside any chat whose 24-hour window has closed, or that has not had a reply yet, **📨 Send a template** opens the same form. It now lists approved Engage templates as well as the older provider templates.

## Rules it keeps

- **WhatsApp's rules.** Only an approved template can be the first message (Meta's rule for starting a conversation), and it is sent through the official Cloud API connection, or through the configured provider for older templates.
- **No duplicate contacts.** The contact is created only if the number is new (`source = 'inbox'`), and the plan's contact limit is checked. A name typed here fills an empty name only.
- **Consent.** The tick is required and is saved as an opt-in (`wa_consents`, source `staff`) unless the contact had already opted in.
- **STOP is respected.** A number that opted out is never messaged, and its opt-out is left in place.
- **Limits.** For marketing templates, a number at your frequency cap, or one that Meta limited (error 131049) in the last *n* days (**Sending rules**), is refused, not resent.
- **Accountability.** Each send is audited (`inbox.new_chat`), rate-limited (30 a minute per user), and the chat bubble shows who sent it.

## Technical

- Migration `058_inbox_new_chat.sql` adds `wa_contacts.started_at` and `started_by`. The inbox list includes chats started in the last 30 days, alongside chats with a message in.
- `GET /api/bots/new-chat/templates` lists sendable templates with what each needs. `POST /api/bots/new-chat` takes `{ phone, name?, template_id, params[], header_url?, button_suffix?, consent: true }`.
- The fix in `BotInbox.tsx`: the live-update listener used reload functions from the first render. A live event for the open chat could therefore reload the chat that was open when the page loaded, or none, and blank the chat pane. It now calls the current ones.
- Tests: `server/tests/inbox_new_chat.test.ts`.
