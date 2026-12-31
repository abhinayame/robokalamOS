# Phase 62: WhatsApp Engage revamp

The Engage section now works like the WhatsApp tools people know from platforms such as AiSensy and Cheerio, in Robokalam's **own design**: our own line icons, green look and layout. No other company's logo, icons, artwork or exact screens are copied.

## New navigation
A module bar sits across the top of every Engage page (`/engage…`, `/bots…`, `/workshops`), the same way HRMS has one. The open module's pages show as a second row.

| Module | Pages |
|---|---|
| Dashboard | Overview · Usage & spend · Reports · Team scorecard |
| Live chat | Team inbox |
| Contacts | Contacts · Tags · Opt-ins |
| Campaigns | WhatsApp campaigns · Broadcasts · API campaigns · E-mail campaigns · Drips |
| Automation | Chatbots · Workflows · AI agents · Keywords & auto-replies · Form answers |
| Commerce | Shop & orders · Links, QR & widget · School workshops |
| Manage | Templates · Numbers & profile · Teams |
| Developers | API keys & webhooks |

Notes:
- The pages are the existing routes; nothing was duplicated.
- The sidebar keeps working and lists the new pages.
- A person sees only the pages their permissions allow.

## New features

### Keywords & auto-replies (`/engage/auto-replies`)
**Opt-out and opt-in words**
- Up to 10 extra words of each kind per organization, matched only when they are the whole message.
- The built-in STOP / START words always keep working and cannot be redefined.
- An optional confirmation reply goes out after an opt-out or opt-in, at most once a day per person.

**Welcome message**
- Sent on a new contact's first message.
- Only when no chatbot, AI agent or person answered.

**Away message**
- Sent outside office hours, as set in Team inbox settings.
- At most once per person every N hours.
- Never sent while a person is handling the chat, or to an opted-out number.

**WhatsApp rules**
- These replies are free-form text. WhatsApp allows that only because the person has just written to us, which opens the 24-hour window.

### Usage & spend (`/engage/usage`)
- **Meta's data:** Meta's status webhooks include `pricing` for each message (billable or not, and its category). It is stored as reported, in `wa_billing_events`.
- **Estimate:**
  - The page shows billable and free counts by category and per day.
  - It adds an **estimated** amount from the organization's rate card.
  - The rate card is Meta's list rates or rates you entered; old rates are never hard-coded.
  - The page says plainly that Meta's invoice is final.
- **Budget alert:**
  - Optional, per month.
  - When the estimate reaches the budget, people with `engage:manage` get one notification for that month.

### WhatsApp Business profile (Manage → Numbers & profile → "Business profile")
- Reads and saves the About text, description, address, e-mail, up to 2 websites and category.
- Uses Meta's Cloud API (`/{phone-number-id}/whatsapp_business_profile`) and shows a phone-style preview.
- Works only for Meta Cloud API numbers. Other providers' numbers get a clear message to use that provider's dashboard.
- The profile photo and display name are changed in Meta's WhatsApp Manager.

### Tags (`/engage/tags`)
- Lists every tag on contacts with its count; the count links to the contacts that have it.
- **Rename:** to fix a spelling, or to merge into an existing tag.
- **Remove:** takes the tag off every contact; the contacts are kept.
- Segments and chatbot steps that use the old name are not changed; the page says so.

### API campaigns (`/engage/api-campaigns`)
- A named, approved template that other systems send with one call:
  `POST /api/v1/campaigns/:name/send` with `{ "phone": "+91…", "values": ["…"] }`, using an API key with the `messages:send` permission.
- Each campaign shows sent, delivered, read and failed. Delivered and read are WhatsApp's own receipts.
- It also shows its latest sends, with numbers masked.
- A campaign can be paused; while paused, the API returns 409.
- Opted-out numbers and unapproved templates are refused.

### E-mail campaigns (`/engage/email`)
**Writing and sending**
- E-mail contacts alongside WhatsApp, either everyone with an e-mail or one tag; optionally only people who opted in.
- Sending goes through the existing e-mail outbox:
  - Every e-mail has a signed unsubscribe link.
  - People who unsubscribed are skipped.
  - The same address is never sent the same campaign twice.
- A test send goes to your own address.

**Report**
- Comes from the outbox: waiting, sent and failed.
- Opens and clicks are **not** tracked, and the page says so.

**Limits**
- Without SMTP set up on the server (SMTP_HOST, SMTP_FROM), sending is refused and nothing is marked sent.
- Up to 5,000 people per campaign.

### Not built
- **SMS:** needs an SMS provider account, which is not set up, so there is no SMS button.

## Database
Migration `070_engage_revamp.sql`:
- New columns on `wa_engage_settings`: keywords, replies, welcome and away messages, gap and budget.
- New tables: `wa_auto_reply_log`, `wa_billing_events`, `wa_api_campaigns`, `wa_api_campaign_sends`, `engage_email_campaigns`.

## Tests
`server/tests/phase62.test.ts` (9 tests) covers:
- The organization's own keywords: opt-out, confirmation once, opt-in.
- Welcome and away messages, including the gap and a chat a person is handling.
- Usage from webhook pricing, including a repeated status and the rate-card estimate.
- The budget alert.
- The business profile read and save with Meta's errors, and keeping other organizations out.
- Tag rename, merge and remove.
- API campaigns: send, report, pause, scopes and other organizations.
- E-mail campaigns: refusal without SMTP, the audience, unsubscribe links, no double send, and permissions.
