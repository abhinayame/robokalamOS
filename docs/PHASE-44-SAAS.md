# Phase 44: SaaS plans, billing, team roles and production readiness

**Where:**

| Page | Address | Who |
|---|---|---|
| Plan & billing | `/settings/billing` | anyone with `billing:read` (owner, organization admin, analyst) |
| Plans & subscriptions | `/platform/billing` | super admin |
| Platform health | `/platform/health` | super admin |
| Prometheus metrics | `GET /metrics` | needs a bearer token (`METRICS_TOKEN`); returns 404 without it |

Migration: `server/migrations/046_saas.sql`. It adds new permissions, roles and tables. It does not change or remove any existing role, permission or record. The only change to existing data is that `org_admin` gains `billing:read` and `billing:manage`.

## Rules this phase follows

- **Existing organizations are not affected.** An organization with no subscription row is treated as *legacy*: it has no limits and no billing banner. Only organizations created after this release start on the trial. The platform owner can move any organization onto a plan by hand.
- **Limits never block anything already running.** They never stop:
  - incoming messages;
  - the inbox;
  - reading data;
  - deleting data.

  They only stop *adding* (a contact, a login, a number, a workflow, a key) or *sending* campaign messages past the plan. An AI agent at its monthly limit hands the chat to a person (reason `plan_limit`) instead of calling the model.
- **A plan is active only when Razorpay says so.** Payment confirmation comes only from:
  - the signed Razorpay webhook (`POST /api/webhooks/billing/razorpay`, HMAC with `SAAS_RAZORPAY_WEBHOOK_SECRET`); or
  - **Check with Razorpay**, which reads the subscription and its paid invoices from the Razorpay API.

  Before that, the page shows "waiting for the first payment" and nothing changes. Webhooks for subscriptions we did not create are ignored. Repeated webhooks are handled once (unique payment id).
- **Robokalam's income is separate from each organization's own money.** Plan payments use their own Razorpay keys (`SAAS_RAZORPAY_*`). These are not the keys organizations enter for their shop (Phase 43).
- **WhatsApp (Meta) charges are not billed here.** Meta bills them directly to each organization's WhatsApp Business Account. The billing page shows an **estimate** for this month's campaigns, taken from the organization's own rate card, and labels it as an estimate. Nothing in the code is a hardcoded Meta rate.
- **Prices are not hardcoded.** Plans are seeded with limits only. Prices and Razorpay plan ids are empty until the super admin enters them. A plan without a Razorpay plan id shows **Contact Robokalam** and cannot be bought.

## Plans

| Plan | Team logins | WhatsApp numbers | Contacts | Campaign msgs / month | AI answers / month | Active workflows | API keys |
|---|---|---|---|---|---|---|---|
| Trial (14 days, hidden) | 3 | 1 | 500 | 1,000 | 200 | 3 | 1 |
| Starter | 5 | 1 | 2,000 | 10,000 | 1,000 | 5 | 2 |
| Growth | 15 | 2 | 10,000 | 50,000 | 5,000 | 20 | 5 |
| Professional | 40 | 5 | 50,000 | 2,50,000 | 25,000 | 100 | 20 |
| Enterprise | no limit | no limit | no limit | no limit | no limit | no limit | no limit |

All of these numbers can be edited in **Plans & subscriptions → Plans**. Lowering a limit deletes nothing: the organization simply can't add more until it is back under the limit.

### How usage is counted

Usage is counted live from the organization's own records. Nothing is estimated.

| Limit | What is counted |
|---|---|
| Team logins | Active users with a staff role. Learners and parents are not counted. |
| WhatsApp numbers | Connected numbers. |
| Contacts | Contacts with a phone number. |
| Campaign messages | Campaign recipients actually sent this calendar month. |
| AI answers | AI agent answers this calendar month. |
| Active workflows | Workflows that are switched on. |
| API keys | API keys that have not been revoked. |

A monthly snapshot is kept for the usage history.

### Where limits are checked

- adding a team login, and re-enabling a disabled one;
- connecting a number;
- adding contacts, including CSV import (all-or-nothing) and `POST /api/v1/contacts`;
- creating an API key;
- launching a campaign (checks the full recipient count);
- switching a workflow on;
- each AI agent answer.

A blocked action returns **402** with one of two codes:
- `PLAN_LIMIT`: the action goes over a limit. The response names the limit, what is used, and the plan.
- `PLAN_INACTIVE`: the trial ended, the subscription ended, or the payment failed.

## Subscriptions and invoices

1. The owner chooses a plan (monthly or yearly) on **Plan & billing**. The server creates a Razorpay subscription and opens Razorpay's secure page.
2. Razorpay sends webhooks. The plan becomes active on `subscription.activated` or `subscription.charged`. Each charged payment becomes a GST invoice:
   - numbered `RKS-YYYY-00001` (prefix configurable);
   - amount and GST split from the paid total;
   - seller details from the platform settings, buyer details and GSTIN from the organization;
   - PDF download.
3. **Change plan** on a running subscription is scheduled for the end of the current cycle (Razorpay `schedule_change_at: cycle_end`). A downgrade is refused while usage is above the smaller plan.
4. **Cancel** stops renewal at the end of the paid period. The plan keeps working until then.
5. Statuses come from Razorpay:

   | Razorpay status | Shown as |
   |---|---|
   | active | Active |
   | pending | Payment due |
   | halted / paused | Payment failed |
   | cancelled | Cancelled |
   | completed / expired | Ended |

The super admin can also set a plan by hand, for example for an annual agreement paid by bank transfer. This is audited and shows "set by hand".

**Razorpay setup (platform owner):**
1. In Razorpay, create one plan per price (monthly and yearly). The amount includes GST; the edit form shows the figure.
2. Paste the plan ids into **Plans & subscriptions → Plans**.
3. Add the webhook URL shown on that page, with the `subscription.*` events.

## Team roles

The seven new roles sit next to the existing ones. The existing roles keep exactly the permissions they had, apart from `org_admin` gaining billing.

| Role | Can do |
|---|---|
| **Owner** | Everything an organization admin can, plus billing. Only an owner can make, change or remove an owner, and the last owner can't be removed. The first admin of a new organization is its owner. |
| Marketing manager | Campaigns, templates, workflows, links, reports, contacts and tags |
| Sales manager | Shop, orders and payments, contacts and tags |
| Support manager | Inbox, AI agents, contacts and tags |
| Agent | Inbox and contacts (no settings) |
| Analyst | Read-only: dashboards, Engage, CRM, reports and billing |
| Developer | API keys, webhooks and the developer log |

These are permissions on top of the existing RBAC (`engage:marketing`, `engage:sales`, `engage:support`, `engage:developer`, `billing:read`, `billing:manage`). There is no second sign-in system. Every new role counts as a team login.

## Monitoring

- **Heartbeats.** Background workers record when they last finished a pass. The workers are: campaigns, workflows, webhooks, reports, e-mail, billing (usage snapshots) and alerts.
- **Alert rules**, checked every 5 minutes:

  | Rule | Fires when |
  |---|---|
  | Server errors | over 5% of at least 20 requests |
  | Slow database | a ping takes over 1 second |
  | E-mail backlog | the oldest queued e-mail is over 30 minutes old |
  | WhatsApp messages stuck | campaign messages are "sending" for over 15 minutes |
  | Webhooks late | more than 50 webhooks are over 10 minutes late |
  | Workflow failures | more than 20 failed runs in an hour |
  | Worker stopped | a worker has been silent for 15 minutes |

  When an alert starts or stops, the alert addresses get an e-mail.
- **Platform health** shows:
  - firing alerts and recent ones;
  - traffic, p50/p95 latency and the slowest routes;
  - database ping;
  - queues;
  - workers;
  - organizations by plan status.

  **Check now** runs the rules immediately.
- **`/metrics`** gives the same numbers in Prometheus text format for an outside monitor (for example Grafana Cloud or UptimeRobot keyword checks).

## Environment variables

| Variable | Purpose |
|---|---|
| `SAAS_RAZORPAY_KEY_ID`, `SAAS_RAZORPAY_KEY_SECRET` | Robokalam's own Razorpay account for plan payments. Without them, plans can only be set by hand. |
| `SAAS_RAZORPAY_WEBHOOK_SECRET` | Secret for the plan webhook (at least 8 characters). |
| `METRICS_TOKEN` | Bearer token for `/metrics` (at least 24 characters). Without it, `/metrics` returns 404. |

## Load test and security review

- Load test: [`LOAD-TEST.md`](LOAD-TEST.md). Run it with `server/scripts/loadtest.mjs`.
- Security review: the *Phase 44 review* section in [`SECURITY.md`](SECURITY.md).

## Tests

`server/tests/phase44.test.ts` covers:
- roles and owner protection;
- role access to each Engage area;
- trial limits (contacts, import, AI hand-over, expired trial);
- legacy organizations and seats;
- the full Razorpay flow against a fake Razorpay: subscribe, forged and unsigned webhooks rejected, activation, invoice and GST split, PDF, cross-organization 404, scheduled plan change, refresh from the API, cancel, expiry;
- the platform owner's pages;
- the `/metrics` token;
- alerts with heartbeats.

## Not in this phase

- **PayU** is not built. Plan payments use Razorpay subscriptions only.
- There is no automatic dunning e-mail beyond Razorpay's own retries. A failed payment shows "Payment failed" and blocks new additions.
