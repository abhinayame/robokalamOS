# Phase 39: Contacts and inbox v2

Phase 39 is the second phase of Robokalam Engage. It adds:
- contact profiles with custom fields;
- saved lists;
- CSV import and export;
- linking duplicate records as one person;
- conversation status, priority and teams in the inbox, with keyword routing;
- a "someone is replying" lock;
- live updates;
- agent availability;
- sending photos and files;
- delivery ticks.

**Nothing was duplicated.** `wa_contacts` stays the one contact record used by the inbox, bots and campaigns, and its labels are the tags everywhere. The Phase 32 inbox endpoints (`/api/bots/inbox…`) are extended, not replaced.

**Files:**
- Migration: `041_contacts_inbox.sql`.
- Server: `server/src/modules/engage/contacts.ts`, `inbox.ts` and `events.ts`, mounted at `/api/engage`. The inbox list, thread and reply endpoints in `bots/routes.ts` are extended.
- Web: `web/src/pages/EngageContacts.tsx` (Engage → Contacts and `/engage/contacts/:phone`), a Teams tab in `Engage.tsx`, and `BotInbox.tsx`.

## Permissions (no new ones)
| What | Permission |
|---|---|
| See contacts and profiles | `crm:read` |
| Add or edit contacts, labels, lists, import, export, link duplicates, set chat status, priority and team, send files | `crm:manage` |
| Custom field definitions, teams | `engage:manage` |

## 1. Contacts (Engage → Contacts)
- **The list:**
  - shows every contact, including people who never wrote, such as imports;
  - search by name, email or number;
  - filter by list, label or consent (opted in, not opted out, opted out);
  - 50 per page.
- **Bulk actions:** select contacts, then add a label, add them to a list, or remove them from the current list.
- **Adding a contact:**
  - The number is normalised: Indian numbers in any format, others with `+` and the country code.
  - A number that is already a contact opens the existing profile (`409 DUPLICATE`).
  - Opt-in is recorded only when ticked, with what the person agreed to.
- **Profile** (`/engage/contacts/:phone`):
  - details, custom fields and message counts;
  - consent (latest changes and a link to the history);
  - labels and lists;
  - the learner(s), parent and CRM lead with that number, found through the existing learner and parent records, not copied;
  - other records linked as the same person.
- **Custom fields** (text, number, date, choice, yes/no; up to 30): values are checked by type. Removing a field keeps the saved values, and they come back if it is added again.
- **Lists:** deleting a list keeps its contacts.

### Import (CSV)
- **Columns:**
  - `phone` (or mobile / number / whatsapp) is required;
  - optional: `name`, `email`, `city`, `labels` (separated by `|`);
  - any custom field, by its name or key.
- **Check first:** "Check the file" is a dry run. It shows new, to-fill-in, already-there, repeated and problem rows, with row numbers and reasons, before anything is saved.
- **One contact per number:** `98765 43210`, `+91-98765-43210` and `919876543210` are the same contact, also within the file.
- **Existing contacts** are left alone unless "fill in details" is ticked. Even then, nothing is removed: empty fields are filled, and labels and custom fields are added.
- **Options:** add everyone to a list and/or a label.
- **Consent from a file:**
  - It is recorded only when the importer confirms everyone agreed, with the purpose.
  - The source is recorded as `import`.
  - It never overrides an opt-out the person sent.
- **Limits:** 5,000 rows per file. Each import is audited (`engage.contacts_imported`).

### Export (CSV)
- Uses the same filters as the list.
- Columns: phone, name, email, city, channel, source, labels, lists, opted out, opt-in time, first and last message, and one column per custom field.
- Spreadsheet formulas are neutralised.
- Needs `crm:manage`, and each export is audited (`engage.contacts_exported`).

### Possible duplicates and linking
- **What is flagged:** the same email on two records, or a WhatsApp and an Instagram / Facebook record with the same name.
- **Linking keeps everything:**
  - Each record keeps its own chat, so an Instagram account is still answered on Instagram.
  - The main record gets the others' labels, lists and any details it was missing.
  - The others are hidden from the contact list and shown on the main profile.
- **Unlink** puts them back.
- Linking and unlinking are audited.

## 2. Inbox v2
- **Conversation status:** Open, Pending (waiting for the customer) or Resolved.
  - Any new message from the person reopens the chat.
  - Replying to a resolved chat reopens it.
  - Resolving clears the unread count and is audited.
- **Priority:** Low, Normal, High, Urgent. Urgent and high chats are listed first.
- **Folders:** Open (the default), Mine, Unassigned, 🔥 Urgent, My teams, Pending, Resolved, Waiting for team, All, plus one per team. The inbox also opens from links with `?c=<number>` and `?view=<folder>`.
- **Teams (Engage → Teams):**
  - A team has members and keywords. A new chat whose first message contains a keyword goes to that team, in any language, as whole words.
  - With auto-assign on, the chat goes to the team member with the fewest open chats who is **available**.
  - Then it goes to anyone available. A learner's own counsellor still comes first, as before.
  - Deleting a team keeps its chats.
- **Availability:**
  - Each team member is Available, Busy or Away.
  - Auto-assignment skips people who are busy or away.
  - The Teams tab shows everyone's status and open chats.
- **"Someone is replying" lock:**
  - Typing in a chat tells colleagues: the list and the chat show "✍ Ravi is replying", renewed while typing, for 90 seconds.
  - A second person's reply is refused with `409 LOCKED`, and the inbox offers **Send anyway**.
  - Sending releases the lock.
- **Live updates:**
  - The inbox listens on `GET /api/engage/stream` (Server-Sent Events). New messages, delivery statuses, assignments, status changes and locks appear straight away ("● Live").
  - Events say only *which chat* changed; the page reloads it with the user's normal permissions.
  - Only the organization's own events are sent.
  - Without the stream, the inbox falls back to polling every 15 seconds.
- **Delivery ticks:** ✓ sent, ✓✓ delivered, blue ✓✓ read, ⚠ not delivered (with WhatsApp's reason). These are WhatsApp's own status reports from Phase 38.
- **Sending photos and files (📎):**
  - Types: JPG/PNG (5 MB), MP4, MP3/OGG, PDF, Word and Excel (16 MB).
  - Files are checked by their content, not just the name, so a PDF named `.jpg` is refused.
  - The file is uploaded to Meta's media API (never made public) and sent from the chat's number. A copy is kept with the chat.
  - Text in the reply box becomes the caption.
  - Only inside the 24-hour window, and only on WhatsApp.

## Endpoints
```
GET    /api/engage/contacts?q&label&list&consent&page&size
GET    /api/engage/contacts/export.csv?…same filters
POST   /api/engage/contacts                 {phone, name?, email?, city?, labels?, custom?, opt_in_purpose?}
GET    /api/engage/contacts/:phone
PUT    /api/engage/contacts/:phone          {name?, email?, city?, labels?, custom?}
POST   /api/engage/contacts/bulk            {phones, action: add_label|remove_label|add_to_list|remove_from_list, value}
POST   /api/engage/contacts/import          {csv, dry_run?, update_existing?, list_id?, label?, consent?: {confirmed: true, purpose}}
GET    /api/engage/contacts-duplicates
POST   /api/engage/contacts/merge           {main, others}
POST   /api/engage/contacts/:phone/unlink
GET|POST /api/engage/contact-fields   PUT|DELETE /api/engage/contact-fields/:id
GET|POST /api/engage/lists            PUT|DELETE /api/engage/lists/:id
GET    /api/engage/stream                   (text/event-stream)
PUT    /api/engage/inbox/:phone/state       {status?, priority?, team_id?}
POST   /api/engage/inbox/:phone/lock        DELETE /api/engage/inbox/:phone/lock
POST   /api/engage/inbox/:phone/media?name=&caption=   (raw file body)
GET|POST /api/engage/inbox-teams      PUT|DELETE /api/engage/inbox-teams/:id   {name, keywords, member_ids}
GET    /api/engage/inbox-agents       PUT /api/engage/inbox-agents/me {status}
GET    /api/bots/inbox?view=open|pending|resolved|urgent|my_teams|team:<id>|mine|unassigned|team|all
POST   /api/bots/inbox/:phone/reply         {text, force?}   (409 LOCKED when a colleague is replying)
```

## Deployment note
Live updates use one long-lived HTTP connection per open inbox. The server flushes each event through compression and sends a heartbeat every 25 seconds. If a proxy buffers responses, the inbox still works through polling.

## Tests
`server/tests/phase39.test.ts` (10 tests) covers:
- contacts in any number format, with typed custom fields, permissions and organization isolation;
- links to learners and leads;
- lists, bulk labels, filters, CSV export with formulas neutralised;
- import with a dry run, invalid rows, repeated numbers, fill-in-only updates, and consent not overriding an opt-out;
- duplicates, linking and unlinking;
- status, priority, team and folders, with reopening on a new message;
- keyword routing to a team with availability-aware assignment;
- the reply lock and "send anyway";
- live events scoped to the organization;
- sending a PDF, with content checks, the Meta upload, a stored copy and the 24-hour window.

The full server suite: 509 tests passing.
