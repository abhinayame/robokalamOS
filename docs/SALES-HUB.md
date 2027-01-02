# Sales hub (`/sales`)

One page that brings the whole sales engine together. You can find it under **CRM → Sales hub**. Anyone with `crm:read` can open it, and changing settings needs `crm:manage`.

## The seven parts

Each tile shows the live state from the database (**On**, **Needs attention** or **Off**), a few real numbers, and a link to the page that already manages that part.

| Part | What it reads | Managed in |
|---|---|---|
| WhatsApp API | `wa_connections` (status, and the quality rating reported by Meta, marked "Meta") and message counts | Engage → Numbers |
| AI agent | `ai_agents.active`, `ai_usage` (answered or handed to a person) | Engage → AI agents |
| Instant response | Welcome and away replies (`wa_engage_settings`), active bots, instant replies sent, team reply target | Engage → Auto replies |
| Self qualification | Active bots with an enquiry or CRM-form step (for example the "Course enquiry" bot), new leads | WhatsApp bots |
| Automated follow-ups | Drip sequences (`wa_sequences`, runs), demo and enquiry reminder rules | Bots → Sequences |
| Call reminders | **New.** Open follow-up calls, overdue calls and reminders sent | This page |
| Sales copilot | **New.** Available for any lead. WhatsApp drafts need a server AI key | This page |

## Call reminders (new)

- Migration `073_sales_hub.sql` adds `follow_ups.reminded_at` and the settings `organizations.call_remind_on` / `call_remind_minutes` (on by default, 15 minutes before the call).
- Calls that were already overdue when the migration ran are marked as reminded, so nobody gets a burst of old alerts.
- The one-minute worker (`runCallRemindersOnce`) sends an in-app and phone notification ("📞 Call … at …") to the person the follow-up is assigned to. It only fires inside the window and only once per call.
- If a call is moved (its `due_at` changes), the reminder is reset, so the new time gets its own reminder.
- Settings: `PUT /api/sales/settings` with `{ call_remind_on, call_remind_minutes (0–240) }`. Each change is written to the audit log.

## Sales copilot (new)

- `GET /api/sales/copilot/:learnerId` gives the next best step, worked out by rules from the lead, its WhatsApp chat, follow-ups, demo booking and call history, plus the reason, a call script, the fit score and its signals, recent chat and activity. It respects learner scope: a lead the user cannot see returns 404.
- `POST /api/sales/copilot/:learnerId/draft` writes a WhatsApp draft with talking points using the configured AI. The prompt forbids inventing fees, dates, discounts, course details, payment confirmations or promises. It uses only the org's approved facts and treats the parent's messages as data. Each use is audited as `sales.copilot`. Nothing is sent automatically: staff copy the draft into the team chat.
- You can open the copilot from the call list, from the lead search, or from the link in a call reminder (`/sales?lead=<id>`).
- You can log a call from the copilot. It uses the existing call-queue outcome endpoint, so the next follow-up is scheduled in the usual way.
