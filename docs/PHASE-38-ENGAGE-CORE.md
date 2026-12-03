# Phase 38: WhatsApp Engage core

Phase 38 is the first phase of **Robokalam Engage** (see `ENGAGE-00-AUDIT-AND-ROADMAP.md`). Before it, WhatsApp ran on one number set up on the server (`META_*` / `AISENSY_*` env), and an incoming message was matched to an organization by guessing. Phase 38 adds:
- each organization connecting its **own** WhatsApp Business numbers;
- routing every incoming message by the number it arrived on;
- a delivery status (sent, delivered, read, failed) for every chat message;
- creating, submitting and syncing message templates with Meta;
- opt-in and opt-out records;
- number health checks and alerts;
- a new **WhatsApp Engage** menu with an overview.

Nothing existing was replaced. With no number connected, everything works as before from the server's number.

Migration: `040_engage_core.sql`. Server: `server/src/modules/engage/` mounted at `/api/engage` (plus `/api/webhooks/meta/c/:id`). Web: `web/src/pages/Engage.tsx` (`/engage`, `/engage/numbers`, `/engage/templates`, `/engage/consent`).

## Permissions
| Permission | Roles | Allows |
|---|---|---|
| `engage:read` (new) | super_admin, org_admin, branch_admin, counsellor | See the overview, numbers and templates; run a number check |
| `engage:manage` (new) | super_admin, org_admin | Connect, update, disconnect numbers; create, sync, delete and test-send templates |
| `crm:manage` (existing) | as before | Record an opt-in or opt-out by hand |

The bot, inbox, broadcast, sequence and scorecard menu items moved from **CRM** into the new **WhatsApp Engage** group, with the same permissions.

## 1. Numbers (Engage → Numbers)
- **Connecting:** label, WhatsApp Business Account id, phone number id and a system-user access token (Meta Cloud API), or an AiSensy number and API key (templates only).
  - The details are checked with Meta **before** saving (`409 META_REJECTED` if Meta refuses them). The number's name, quality, messaging tier and token expiry are read at the same time.
  - A number can be live in one organization only (`409 NUMBER_TAKEN`).
  - The first number becomes the default. Webhooks for the account are subscribed straight away.
- **Secrets:** access tokens and the optional app secret are stored encrypted with AES-256-GCM (`ENGAGE_SECRET_KEY`, or a key derived from `JWT_SECRET`). They are never returned by the API; the page shows a hint such as `EAAG…x9Qk`.
- **Check (🩺):** runs live diagnostics: token valid and its expiry, number found, quality rating, messaging tier, display-name approval, webhooks subscribed, last webhook received. Results are saved on the number.
- **New token:** replace an expired or revoked token (checked with Meta first) and rename the number.
- **Default:** which number sends when nothing else decides.
- **Disconnect:** stops sending from the number and deletes its token. History is kept.
- **Monitor:** every 30 minutes the server re-checks Meta numbers not checked in the last 6 hours. If a number stops working or its token expires within 7 days, users with `engage:manage` get a notification (`engage.number`). Quality ratings are updated by Meta's webhook and shown on the page.

### Which number sends
1. The number the conversation is happening on (incoming message → bot reply / inbox reply).
2. Otherwise the number the person last wrote to.
3. Otherwise the organization's default number.
4. Otherwise the server's number from env, exactly as before.

Campaign templates follow the same rules.

### Webhooks
- **Shared URL** `POST /api/webhooks/meta` (unchanged): messages are routed by `metadata.phone_number_id` to the organization that owns that number.
- **Per-number URL** `GET|POST /api/webhooks/meta/c/:id`: for organizations using their own Meta app. It has its own verify token and checks signatures with that number's app secret (or `META_APP_SECRET`). Events for any other phone number id sent to it are ignored (`misrouted`).
- Unknown numbers fall back to the old matching, so the server's own number keeps working.

## 2. Delivery status
Every bot and team message now stores the provider message id and its status. Meta's status webhooks move it forward only: sent → delivered → read. A late "failed" never overrides "read". The error text is stored for failed messages.

The overview shows these as WhatsApp reports them. "Read" counts only people with read receipts on. Messages from before Phase 38 have no status and are shown separately, not guessed.

## 3. Templates (Engage → Templates)
- **Sync from Meta:** pulls all templates of the number's WhatsApp Business Account (all pages). Approved ones become active; anything else is inactive. Templates deleted at Meta are marked DELETED and kept, because campaigns refer to them.
- **Create:** name, category (Utility, Marketing, Authentication), language, optional text header, body with `{{1}}…` variables and required sample values, footer, and up to 3 buttons (quick reply, website, call). A live WhatsApp-style preview shows the message. Media headers are supported by the API (uploaded with Meta's Resumable Upload API, needs `META_APP_ID`).
- **Status updates:** Meta's `message_template_status_update` and quality webhooks update the template (approved, rejected with the reason, paused, disabled).
- **Send test:** approved templates only; the number of values must match; opted-out numbers are refused.
- **Delete:** deletes the template at Meta and marks it DELETED here.

## 4. Consent (Engage → Consent)
- Every opt-in and opt-out is a row in `wa_consents` with source (WhatsApp keyword, staff, paper form, website form, ad form, import), purpose, note and who recorded it.
- "STOP" / "START" on WhatsApp are recorded automatically, also from numbers not yet in the CRM when they write to a connected number.
- Look up a number to see whether it can be messaged and its history; staff with `crm:manage` can record a change. An opt-out also adds the number to the existing suppression list, so campaigns skip it.

## 5. Overview (Engage → Overview)
Date filters: Today, Yesterday, Last 7 days, Last 30 days, Custom (days in the organization's time zone). It shows:
- contacts (total, new, subscribed, opted out);
- conversations and messages received;
- inbox: waiting for a reply and not assigned;
- new leads and payments received;
- chat message delivery funnel (sent, delivered, read, failed);
- messages per day;
- campaigns in the period with delivered, read and failed;
- team replies per staff member;
- bots and drip sequences switched on;
- each number's status and quality.

All figures come from stored records. There are no estimates on this page.

## Endpoints
```
GET    /api/engage/overview?from=YYYY-MM-DD&to=YYYY-MM-DD
GET    /api/engage/connections
POST   /api/engage/connections                 {provider, label, waba_id, phone_number_id, token, app_secret?, subscribe?}
PUT    /api/engage/connections/:id             {label?, token?, app_secret?}
POST   /api/engage/connections/:id/default
POST   /api/engage/connections/:id/disconnect
POST   /api/engage/connections/:id/subscribe
POST   /api/engage/connections/:id/check
GET    /api/engage/templates
POST   /api/engage/templates/sync              {connection_id}
POST   /api/engage/templates                   {connection_id, name, language, category, header?, body, examples, footer?, buttons?}
DELETE /api/engage/templates/:id
POST   /api/engage/templates/:id/send          {to, params}
GET    /api/engage/consent?phone=
POST   /api/engage/consent                     {phone, status, source, purpose, note?}
GET|POST /api/webhooks/meta/c/:id
```

## Configuration
```
ENGAGE_SECRET_KEY=   # 32+ characters; encrypts connected numbers' tokens. Keep it stable.
META_APP_ID=         # only for media headers in new templates
```
One-click "Connect with Facebook" (Embedded Signup) needs Robokalam to be an approved Meta Tech Provider. Until then numbers are connected with a system-user token as above.

## Tests
`server/tests/phase38.test.ts` (9 tests, against a stand-in for Meta's Graph API) covers:
- connecting, encryption at rest, `NUMBER_TAKEN`, permissions and organization isolation;
- diagnostics, new token, disconnect;
- routing by phone number id and the bot replying from that number; duplicate events;
- the shared and per-number webhooks, bad signatures, misrouted events, verification;
- inbox replies from the connected number and status progression including failures;
- STOP/START consent records;
- template sync, create, approval by webhook, test send, opt-out refusal and removal;
- the overview;
- the monitor's warning.
