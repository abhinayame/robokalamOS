# Phase 51: features from other WhatsApp platforms, within Meta's rules

These are features AiSensy, Gallabox and WATI offer that Robokalam OS was missing. They are built on the existing campaigns, inbox and templates; there is no new contact or user store. They are per organization, so they work for any organization on the platform (Robokalam, Careerkalam or others).

| Feature | Where | What it does |
|---|---|---|
| Retargeting | Campaign report → **Follow up**, and the audience rules (field "An earlier campaign") | Pick people by what they did with an earlier campaign: received it, received but did not read, read but did not reply, replied, clicked a link. Covers all runs of a repeating campaign. A follow-up still skips opted-out people and needs an opt-in like any campaign. |
| Quiet hours | Campaigns → **Sending rules** | Marketing campaigns do not send between the chosen times (in the chosen time zone). Sending waits ("Waiting: quiet hours…") and continues by itself. Utility messages are not affected. |
| Frequency cap | Campaigns → **Sending rules** | At most N marketing campaign messages per person in D days. People over the cap are skipped while sending, with the reason `frequency_cap`; the review step shows how many and the cost estimate excludes them. |
| Meta's marketing limit | Automatic, rest period in **Sending rules** (default 7 days) | When Meta does not deliver a marketing message to someone because of its own limit (error 131049), that person is left out of marketing campaigns for the rest period (`meta_limited`), and "Retry failed" does not resend it. |
| Satisfaction survey | Campaigns → **Sending rules**; results on the same tab | When a chat is resolved, ask "How did we do?" with three buttons (Great / Okay / Not good). Only while the 24-hour window is open, never to opted-out numbers, at most once a day per person. The answer is shown in the chat, does not reopen it, except a "Not good" answer, which reopens it for the team. Results by team member. |
| AI template writer | Templates → New template → **✨ Write with AI** | A first draft from a sentence about the message and optional facts. Prices, dates and offers that were not given become `{{n}}` placeholders; numbers it was not given are flagged; Meta's placeholder rules are checked. It only fills the form: the person edits it and submits it to Meta as usual. Needs `ANTHROPIC_API_KEY`. |

## Deliberately not built

- **"Retry campaign" around Meta's frequency cap** (offered by some platforms): resending marketing to people Meta held back works around Meta's limit. We skip them instead.
- **Carousel templates** and **WhatsApp Business Calling**: need further Meta setup (calling needs Meta's calling API on the number); left for later.

## API (all under `/api/engage`)

- `GET /send-settings` (engage:read), `PUT /send-settings` (engage:manage)
- `GET /csat?days=30` (engage:read)
- `POST /templates/ai-draft` `{ goal, facts?, category, language, tone }` (comms:campaign)
- Audience rules: `{ field: 'campaign', op: 'got' | 'not_read' | 'read_no_reply' | 'replied' | 'clicked', value: <campaign id> }`
- `GET /campaigns/:id` now includes `follow_up.counts`; `POST /campaigns/:id/review` includes `send_rules`.

## Data

Migration `057_engage_extras.sql`: `wa_engage_settings` (one row per organization) and `wa_csat` (one row per survey sent).

## Honesty of numbers

"Received" and "read" are WhatsApp's own status reports. "Replied" (within 3 days) and "clicked" are estimates, and are labelled as such wherever they appear.

## Tests

`server/tests/phase51.test.ts` (11 tests): settings checks and isolation between organizations, quiet hours over midnight, each retargeting choice, 131049 not retried, quiet hours wait then send, frequency cap skips marketing but not utility, survey asked/answered/not repeated/window closed, AI writer without a key, flagged numbers and placeholder rules. `phase40` was adjusted: its 131049 example is moved 8 days back so later sends in that file still reach everyone.
