# Robokalam Engage — Phase 0: audit of the existing system and roadmap

Status: **audit only, no code changed.** This was written by reading the code on `main` after Phase 37 (PR #54). It covers the source, the 39 migrations and 143 tables, and the 87 web pages.

---

## 1. Summary

Robokalam OS already holds about 60% of a WhatsApp engagement product, built over Phases 7, 14 and 31–37. That includes:
- a visual bot builder with A/B tests and version history;
- a team inbox with assignment, labels, notes, SLA timers and AI suggestions;
- broadcasts, drip sequences, WhatsApp forms, Click-to-WhatsApp attribution and landing pages;
- media and voice-note transcription;
- Telugu and Hindi bots.

These are scattered across pages and wired for **one school using one WhatsApp number set in the server's environment**.

**The biggest gap is the foundation, not features.** Engage needs:
- WhatsApp connections that belong to each organisation, stored encrypted in the database;
- incoming messages routed by `phone_number_id`;
- one contact identity, one message log and one send path that every feature uses.

Everything else in the brief builds on that, so it is Engage Phase 1.

---

## 2. Technology stack (as it actually is)

| Layer | What is there | Keep? |
|---|---|---|
| Runtime | Node.js 22, TypeScript strict, **one process** serving API and web app | Yes |
| API | Express 5, REST, `{ok,data,meta}` envelope, zod on every request | Yes |
| Database | MySQL 8 / MariaDB 10.6+, `mysql2` with parameterised SQL (no ORM), numbered migrations applied on start | Yes |
| Auth | bcrypt; JWT access token plus rotating refresh token in the DB; httpOnly cookies with CSRF; Bearer for API clients | Yes (no second auth system) |
| RBAC | `roles`, `permissions`, `role_permissions`, `user_roles`; branch scoping in `lib/scope.ts`; `requirePerm` on every route (a test fails any unguarded route) | Yes; extend |
| Tenancy | Every business table has `org_id`; composite FKs `(id, org_id)` | Yes |
| Background work | `setInterval` workers in the same process (comms, reminders, email, push, LMS, demo funnel, maintenance); comms uses a MySQL queue with `FOR UPDATE SKIP LOCKED` | Yes; unify into one job runner |
| Real-time | **None.** The inbox polls every 15 s | Add Server-Sent Events |
| Files | `files` table and `wa_media` LONGBLOB in MySQL | OK for now; add an S3-compatible adapter later |
| AI | `lib/ai.ts`: Anthropic Claude with structured output, swappable runner | Turn into a provider interface |
| Web | React 19, Vite, hand-written design system (`card`, `t`, `btn`, `rk-*` bot styles), react-flow canvas for bots | Yes |
| Hosting | Hostinger Node app; git deploy from `main`; MariaDB from hPanel | Yes; **no Redis** (see risk R2) |
| Tests | vitest and supertest against a real MariaDB; 490 tests; hardening test checks every route has a permission guard | Yes |

---

## 3. What exists today, feature by feature

Legend:
- ✅ working and tested;
- 🟡 partial, or limited to one org or one number;
- ❌ missing.

### 3.1 WhatsApp connection and provider
| Brief item | Today | Where |
|---|---|---|
| Meta Cloud API sending | ✅ templates and session messages | `comms/aisensy.ts` (Meta and AiSensy adapters), `bots/messenger.ts` |
| AiSensy (BSP) | ✅ template campaigns only | `comms/aisensy.ts` |
| Provider abstraction | 🟡 `WhatsAppProvider.send()` covers templates only; session sends are separate | needs one adapter interface |
| Webhook verification | ✅ `X-Hub-Signature-256` HMAC for Meta; a secret path for AiSensy; Razorpay and Zoom signed | `comms/webhook.ts` |
| Idempotent webhooks | ✅ `webhook_events` dedupe and `INSERT IGNORE` on provider message ids | |
| Per-org connections, several numbers, several WABAs | ❌ **one number in `.env` for the whole platform** | `config/env.ts` |
| Incoming message → organisation | 🟡 guessed from the phone number (learner or parent match), else the **first** org with bots on | `demo/chat.ts botOrg()`, `comms/inbound.ts` |
| Embedded Signup, quality rating, limits, token expiry, diagnostics | ❌ | |
| Instagram and Facebook DMs | ✅ one Page, one org (`META_PAGE_ORG`) | `bots/messenger.ts` |

### 3.2 Contacts and CRM
| Brief item | Today |
|---|---|
| People records | ✅ `learners`, `parents`, `crm_leads` (lead status, counsellor, follow-ups, activities, scoring in `demo/score.ts`) |
| WhatsApp contact | 🟡 `wa_contacts (org_id, phone)`. This is already unique per org, so webhooks cannot duplicate it. It holds only name, unread count, pause, assignee, labels, intent and language |
| Import, export, dedupe | ✅ for learners (`import/`, `selection/` dedupe engine); ❌ for WhatsApp contacts |
| Tags | ✅ `tags`, `learner_tags` (learners); 🟡 free-text labels on `wa_contacts` |
| Custom fields, segments, lists, merging | ❌ (the audience selector in `comms/audience.ts` covers learners and parents only) |
| Opt-out | ✅ STOP / START handling and `whatsapp_optouts` per org |
| Opt-in record (source, time, purpose) | ❌ |

### 3.3 Team inbox (Phases 32, 33, 37)
- **Working ✅:**
  - conversation list, folders, assignment and alerts;
  - labels, private notes, quick replies with `/` shortcuts;
  - template send when the 24-hour window is closed;
  - pause and resume bots (human takeover);
  - SLA breaches and team scorecard;
  - AI suggestions and summary;
  - photos, voice notes (with transcripts), documents;
  - run a bot from a chat;
  - Instagram and Facebook chats in the same list.
- **Missing ❌:**
  - real-time delivery (polling today);
  - conversation status (open, pending, resolved, closed, archived), priority, teams, round-robin or skill routing;
  - collision lock;
  - sending media out, reply-to, forward, location;
  - delivery and read ticks for inbox replies;
  - agent availability.

### 3.4 Campaigns
- **Working ✅:**
  - `whatsapp_campaigns`, `whatsapp_recipients`, `whatsapp_messages` with attempt, sent, delivered, read and failed events;
  - throttled queue worker with retries;
  - audience from learners and parents with dedupe and opt-out exclusion;
  - Broadcasts page (Phase 32);
  - drip sequences (Phase 33);
  - campaign results page.
- **Missing ❌:**
  - audiences from arbitrary contacts or segments;
  - scheduling with time zone and recurrence (🟡 sequences only);
  - cost estimate;
  - test send;
  - pause and resume;
  - click tracking;
  - revenue attribution per campaign (🟡 exists for ads in Phase 34).

### 3.5 Templates
- 🟡 `whatsapp_templates` is a local registry (name, AiSensy campaign name, preview, variable names).
- ❌ Creating or submitting templates to Meta, syncing approval status, quality or rejection reasons, headers, buttons, carousels, per-template analytics.

### 3.6 Bot builder (Phases 31–37)
- **Working ✅:**
  - react-flow canvas;
  - steps: message, buttons, list, question (with validation), condition, media, wait, jump, CRM actions (enquiry, booking, camps, tag, handoff), AI reply, self-service, forms;
  - simulator;
  - analytics per step;
  - versions and undo;
  - A/B tests;
  - 14 templates in English, Telugu and Hindi;
  - triggers on keyword, ad, fallback and staff start;
  - business hours.
- **Missing ❌:**
  - draft vs published versions;
  - API request, webhook and update-attribute nodes;
  - assign team;
  - email;
  - global error path;
  - redo on the canvas;
  - industry templates (e-commerce, clinic, real estate).

### 3.7 Workflow automation (separate from bots)
- 🟡 Built-in automations exist as code: reminders engine, fee reminders, demo funnel, enquiry journey, LMS auto-rules, lead follow-ups. They are configurable on/off, but **there is no general trigger → action workflow engine or builder.**
- ❌ Visual workflow builder, event bus, execution log, retries, re-entry rules.

### 3.8 AI
- ✅ Claude with structured output:
  - counsellor answers from `demo_ai_facts`, which forbids inventing prices;
  - suggestions and summary;
  - intent detection;
  - AI bot step.
- ❌ Multiple agents, knowledge base (PDF, DOCX, URL) with retrieval, provider choice (OpenAI or Gemini), confidence thresholds, usage metering, Urdu.

### 3.9 Forms, commerce, ads, analytics, integrations, billing
| Area | Today |
|---|---|
| WhatsApp forms | ✅ chat-style forms (Phase 33); ❌ native Meta WhatsApp Flows |
| Commerce | 🟡 education only: course plans, online enrolment, fees, Razorpay payment links verified by webhook; ❌ catalog, cart, orders, COD, Shopify, WooCommerce, Cashfree, PayU |
| CTWA ads | ✅ referral capture from ads, `ad_events`, spend, ROI, Conversions API (Phase 30/34); landing pages; wa.me links |
| Website widget, QR code | ❌ (🟡 QR exists for check-in and certificates) |
| Analytics | 🟡 per module (campaign results, bot analytics, SLA scorecard, ads ROI, owner report); ❌ unified Engage dashboard, CSV/XLSX/PDF export across it, scheduled reports |
| Integrations | ✅ Razorpay, Zoom, SMTP, AiSensy, Meta, Google Calendar feed, Tally/Zoho Books export (Phase 36); ❌ API keys, outgoing webhooks, Zapier, Make, Pabbly, Google Sheets, Shopify |
| Developer API | 🟡 the REST API works with Bearer tokens of a *user* (Postman collection in `postman/`); ❌ org API keys, scopes, usage, docs page |
| Billing and plans | ❌ none (`organizations` has no plan or limits) |
| Roles | 🟡 8 roles (super admin, org admin, branch admin, teacher, counsellor, accountant, learner, parent); ❌ marketing, sales, support manager, agent, analyst, developer, org owner |

---

## 4. Architecture plan for Engage

### 4.1 Principles
1. **One module, not a new app.** Add a "WhatsApp Engage" nav group that brings together the existing Bots, Inbox, Broadcasts, Sequences, Templates and Ads pages plus the new ones. Existing URLs stay working (old pages redirect).
2. **Same auth, RBAC, tenancy, DB and deploy.** New permissions are `engage:*`; new roles are added to the existing tables.
3. **Extend, don't duplicate.**
   - `wa_contacts` becomes the Engage contact. It gains id, email, company, source, owner, lifecycle, custom attributes, consent and links to `learner_id`, `parent_id` and `crm_lead`.
   - `whatsapp_messages` is unified with `wa_conversation` into one message log with a proper state model.
   - The bot runtime is reused by workflows.
4. **Everything outbound goes through one send service.** It checks, in order: org connection → opt-out and suppression → 24-hour window or approved template → per-number rate and messaging tier → plan limits → provider adapter. It then records status.

### 4.2 Services (folders under `server/src/modules/engage/`)
| Service | Builds on |
|---|---|
| `providers/` — adapter interface (`sendTemplate`, `sendSession`, `sendMedia`, `markRead`, `listTemplates`, `submitTemplate`, `getPhoneHealth`, `parseWebhook`); Meta Cloud first, AiSensy second | `comms/aisensy.ts`, `bots/messenger.ts` |
| `connections/` — per-org WABAs and numbers, encrypted tokens, Embedded Signup, health sync | new |
| `contacts/` — contact CRUD, import and export, custom fields, tags, lists, segments, merge, consent | `wa_contacts`, `selection/`, `import/` |
| `messages/` — message log, state machine (`queued → submitted → sent → delivered → read`, or `failed`), provider ids and timestamps, idempotent webhooks | `whatsapp_messages`, `webhook_events` |
| `inbox/` — status, priority, teams, routing, locks, SSE stream | `bots/routes.ts` inbox parts |
| `campaigns/` — wizard, segments, schedule, throttle, pause and resume, cost | `comms/` campaigns and worker |
| `templates/` — Meta template CRUD and sync | `whatsapp_templates` |
| `flows/` (bots) — unchanged engine, plus draft and publish and new nodes | `bots/engine.ts`, `runtime.ts` |
| `workflows/` — event bus, trigger → action graph, executions, retries | new; reuses engine node types |
| `ai/` — provider interface (Claude, OpenAI, Gemini), agents, knowledge base, retrieval | `lib/ai.ts` |
| `jobs/` — one job table and runner (scheduled, retry with backoff, dead letter) replacing the scattered `setInterval` loops over time | `comms/worker.ts` pattern |
| `analytics/`, `billing/`, `developer/` (API keys, outgoing webhooks) | new |

### 4.3 Key infrastructure decisions (recommended)
- **Queue:** keep the MySQL queue (`SKIP LOCKED`), which is proven here and needs nothing extra on Hostinger. Put it behind a `Queue` interface so BullMQ and Redis can be dropped in on a VPS later.
- **Real-time:** Server-Sent Events from the same Node process. They work through Hostinger's proxy without WebSocket support. Polling stays as the fallback.
- **Secrets:** per-org tokens are encrypted with AES-256-GCM using a key from `ENGAGE_SECRET_KEY` in the environment. They are never sent to the browser and are shown only as "connected · expires …".
- **Media:** keep the DB storage adapter; add S3-compatible (Hostinger Object Storage, Cloudflare R2) behind a `Storage` interface.
- **Search:** MySQL FULLTEXT on message bodies and contacts. That is enough to many hundreds of thousands of messages.

---

## 5. Roadmap

Each Engage phase ships the same way as Phases 1–37: migration, server, web, tests, docs, PR, merge. Each is about the size of 2–4 of the earlier phases.

| # | Phase | Main deliverables | Depends on |
|---|---|---|---|
| **E1 (38)** | **Core foundation** | `wa_connections` / `wa_numbers` per org (manual connect: WABA id, phone number id, system-user token, encrypted); routing incoming messages by `phone_number_id`; provider adapter interface (Meta, AiSensy); unified message log and state model; send service with compliance checks; Meta template sync, create and submit; connection health (quality, tier, name status, token check); Engage nav and overview dashboard v1; consent records; migrating today's env-configured number into the first org's connection so nothing breaks | none |
| **E2 (39)** | **Contacts and inbox v2** | contact profile and timeline, custom fields, tags, static lists, CSV/XLSX import with error report, export, duplicate detection and merge, links to learner, parent and lead; inbox status, priority, teams, round-robin and skill routing, collision lock, SSE real time, outbound media, reply-to, read ticks, agent availability, new folders | E1 |
| **E3 (40)** | **Campaigns v2** | dynamic segments (tags, attributes, engagement, last interaction); 6-step wizard; schedule with time zone and recurrence; per-number throttle and messaging tier; cost estimate from a configurable rate card; test send; pause, resume, retry; click tracking via short links; campaign analytics and export | E1, E2 |
| **E4 (41)** | **Workflow engine and bot builder v2** | event bus (all triggers in the brief that exist as OS events, plus inbound webhooks and schedules); visual workflow builder; wait-for-event, branches, re-entry rules, execution log, retries, dead letter; draft and publish for bots; new nodes (API request, webhook, update attribute, assign team, email, template); industry templates; OS automations (fees, attendance, admissions) available as editable workflows | E1–E3 |
| **E5 (42)** | **AI agents** | provider interface (Claude, OpenAI, Gemini); agents per number; knowledge base (PDF, DOCX, URL, FAQ) with chunking and retrieval in MySQL; grounded answers only, a confidence threshold leading to handover; English, Hindi, Telugu, Urdu; usage metering | E1, E4 |
| **E6 (43)** | **Business features** | native WhatsApp Flows (where the Meta API allows); catalog, cart, orders, payment links (Razorpay first, then Cashfree and PayU), COD confirm, shipping updates; Shopify and WooCommerce connectors; website widget, QR, wa.me link builder; unified analytics with CSV/XLSX/PDF and scheduled reports; developer API keys, scoped REST endpoints, outgoing webhooks with retries and logs, Zapier, Make and Pabbly through webhooks, Google Sheets | E1–E4 |
| **E7 (44)** | **SaaS and production** | plans (Trial, Starter, Growth, Professional, Enterprise) with configurable limits and usage metering; invoices and Razorpay subscriptions; Meta charges kept separate; new roles (owner, marketing, sales, support manager, agent, analyst, developer); security review, load test of webhook ingest and campaign sending, monitoring and alerting, backups and restore drill | all |

Meta Embedded Signup (one-click connect) goes into E1 **if** Robokalam's Meta app has Tech Provider access by then (see R1). Otherwise it goes in E7, and manual connection is used until then.

---

## 6. Risks and dependencies

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | **Embedded Signup needs a Meta app with Tech Provider / Solution Partner access and business verification.** This is a Meta approval for Robokalam Technologies, not code | One-click connect cannot go live without it | Manual connect in E1; start the Meta application now |
| R2 | Hostinger Node hosting: one process, no Redis, limited CPU | Big campaigns and many orgs compete with the web app | MySQL queue with throttles; `Queue`/`Storage` interfaces; move to a VPS when volume needs it |
| R3 | The real-number acceptance tests (connect a number, receive, read webhooks) need a test WABA and number | They cannot be fully automated in CI | Tests use a Meta stand-in (as today, `META_API_BASE`); a manual checklist runs against a real test number before each merge |
| R4 | Message pricing changes often | Wrong cost estimates | An editable rate card per country and category; never hardcoded |
| R5 | Migrating from one env number to per-org connections touches a live system | Broken sends or webhooks | E1 auto-creates the connection from today's env values; the old webhook URL keeps working; feature-flagged |
| R6 | AiSensy cannot send free-form session messages through its API | Inbox replies need Meta Cloud | The adapter declares what it can do; the UI hides what the provider cannot do |
| R7 | Scope: the brief is about 15–20 of today's phases of work | Long runway | Ship by phase, so each one is usable on its own |

---

## 7. Acceptance tests mapped to phases

From §23 of the brief:

| Test | Phase |
|---|---|
| 1 connect a number | E1 |
| 2 receive a message | E1 |
| 3 contact created or updated | E1 |
| 4 shows in inbox | E1/E2 |
| 5 assign | E2 |
| 6 reply | E1/E2 |
| 7 send approved template | E1 |
| 8 broadcast to opted-in contacts | E3 |
| 9 delivery and read webhooks | E1 |
| 10 build and publish bot | E4 |
| 11 conditional workflow | E4 |
| 12 external webhook trigger | E4 |
| 13 AI handover | E5 |
| 14 export analytics | E3/E6 |
| 15 tenant isolation | every phase; the existing two-org test pattern |
| 16 RBAC | every phase; the hardening test |
| 17 opt-out | E1 |
| 18 retry and duplicate prevention | E1/E3 |
| 19 existing modules keep working | every phase; the full suite of 490+ tests |
| 20 billing and usage | E7 |
