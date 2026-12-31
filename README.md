# Robokalam Learner OS

> **One Operating System for Every Learner.**

LMS · virtual classroom · student information system · gamification · parent engagement · CRM · communication — built for Robokalam and Indian education/training organizations.

**Core rule: one learner = one master profile.** Batches are memberships on that profile (`learner_batch_memberships`, unique per learner+batch); nothing is ever duplicated per batch, and every bulk action de-duplicates by `learner_id` first.

## Status

| Phase | Scope | State |
|---|---|---|
| **1 Foundation** | Organizations, auth, RBAC, teachers/learners/parents, master learner DB, Learner 360°, batches, learner/teacher memberships, batch selection + unique-learner calc, bulk assign/remove/status/export, role dashboards, audit log | ✅ implemented & tested |
| **2 Classroom** | Posts, topics, materials, assignments, submissions, uploads | ✅ [`PHASE-2`](docs/PHASE-2-CLASSROOM.md) |
| **3 Assessment** | Scores with full history, quizzes, gradebook | ✅ [`PHASE-3`](docs/PHASE-3-ASSESSMENT.md) |
| **4 Gamification** | XP ledger, badges, levels, leaderboard | ✅ [`PHASE-4`](docs/PHASE-4-GAMIFICATION.md) |
| **5 Attendance & portal** | Class sessions, attendance, learner & parent portal | ✅ [`PHASE-5`](docs/PHASE-5-ATTENDANCE-PARENT.md) |
| **6 CRM** | Leads, activities, follow-ups, tags | ✅ [`PHASE-6`](docs/PHASE-6-CRM.md) |
| **7 Communication** | AiSensy WhatsApp campaigns, webhooks, announcements | ✅ [`PHASE-7`](docs/PHASE-7-COMMUNICATION.md) |
| **8 Analytics** | Batch comparison, reports registry, CSV/XLSX export | ✅ [`PHASE-8`](docs/PHASE-8-ANALYTICS.md) |
| **12 Branding & app** | Logo, name, colors and custom domain per organization; installable app (PWA) with offline page | ✅ [`PHASE-12`](docs/PHASE-12-BRANDING-PWA.md) |
| **13 E-mail, certificates & calendar** | E-mail channel with password reset, e-mail reminders, personal calendar feeds (Google/Apple/Outlook), certificates with QR and public verification | ✅ [`PHASE-13`](docs/PHASE-13-CERTIFICATES-CALENDAR-EMAIL.md) |
| **14 Admissions, demos & pay** | One-step admission of a lead, public demo-class booking, WhatsApp STOP/YES replies, receipt e-mails, teacher workload and pay estimate | ✅ [`PHASE-14`](docs/PHASE-14-ADMISSIONS-DEMO-PAYROLL.md) |
| **15 Progress reports & portfolio** | Monthly report for parents (PDF, teacher notes, e-mailed), learner project portfolio with teacher approval | ✅ [`PHASE-15`](docs/PHASE-15-PROGRESS-PORTFOLIO.md) |
| **16 LMS, sharing & templates** | Courses for learners and staff onboarding with progress tracking, shareable branded achievement images, certificate templates with per-batch auto-issue, weekly timetable | ✅ [`PHASE-16`](docs/PHASE-16-LMS-SHARING-TEMPLATES.md) |
| **17 Engagement** | Family chat, push notifications, learning paths and question bank, QR check-in, live polls, one-click provider tests | ✅ [`PHASE-17`](docs/PHASE-17-ENGAGEMENT.md) |
| **18 LMS pro** | Course studio (modules, publish checklist, details), open catalog and course pages, richer player (video, files, notes, Q&A), assignments with review, reviews, analytics, announcements, nudges, learning record | ✅ [`PHASE-18`](docs/PHASE-18-LMS-PRO.md) |
| **19 Team training** | Assign courses by role or person, take a course yourself, chapters with sections, automatic assignment for new hires and batches, team training matrix, due-date reminders | ✅ [`PHASE-19`](docs/PHASE-19-LMS-TEAM.md) |
| **20 Restore & polish** | Programs & Courses page restored (teachers can add too), regression guard, school details and e-mail log screens, premium animated UI | ✅ [`PHASE-20`](docs/PHASE-20-RESTORE-AND-POLISH.md) |
| **21 Fees pro** | Per-fee discounts (saved, limited), correct or cancel payments with history, three receipt designs, course levels and a learner journey with move-up and shareable level badges | ✅ [`PHASE-21`](docs/PHASE-21-FEES-PRO.md) |
| **22 UI redesign** | Design tokens, duotone icon set, new shell, redesigned dashboards (hero KPIs, needs-attention cards, quick actions, learner level card) | ✅ [`PHASE-22`](docs/PHASE-22-UI-REDESIGN.md) |
| **23 Dashboard periods & details** | Week / month / quarter / half-year / year / custom period on dashboards; every number opens the records behind it (e.g. who paid) with CSV | ✅ [`PHASE-23`](docs/PHASE-23-DASHBOARD-PERIODS-DETAILS.md) |
| **24 Demo funnel** | Paid demo workshops (e.g. ₹299) with seat hold + Razorpay, website enquiries with round-robin counsellors, a signed self-service link for parents (pay, move, cancel, calendar, next step), team alerts, funnel numbers and a one-click automatic journey | ✅ [`PHASE-24`](docs/PHASE-24-DEMO-FUNNEL.md) |
| **25 Demo growth** | Robot share page + certificate, post-workshop course plan with batch request and fee-credit window, referral links and rewards, counsellor call queue, promo codes and a waitlist | ✅ [`PHASE-25`](docs/PHASE-25-DEMO-GROWTH.md) |
| **26 Demo convert** | Enrol & pay online after the workshop (₹299 credit applied, seat + fee + converted automatically), workshop-day mode for trainers, server-side Meta/GA4 conversions with cost per enrolment, parent feedback with Google reviews, partner schools with QR codes and reports | ✅ [`PHASE-26`](docs/PHASE-26-DEMO-CONVERT.md) |
| **27 Demo hours** | Demos charged by default (school default fee), recurring demo hours by day and time window set by admins or by teachers for themselves, automatic slot opening without double-booking, day-then-time picker for parents | ✅ [`PHASE-27`](docs/PHASE-27-DEMO-HOURS.md) |
| **28 Demo desk** | Trainer desk with own sessions, run screen and evening digest; demo sessions in personal calendars; WhatsApp journey (7 AiSensy templates incl. 2-hour reminder with map); Monday owner summary; smart capacity (busy hours, empty sessions, class clashes) | ✅ [`PHASE-28`](docs/PHASE-28-DEMO-DESK.md) |
| **29 Smart demo** | Tap-to-confirm WhatsApp reminders; booking inside WhatsApp; AI counsellor (drafted follow-ups, optional AI answers from your facts); lead score in the call queue; finish-enrolling nudge; trainer and branch performance; quieter change/cancel after booking | ✅ [`PHASE-29`](docs/PHASE-29-SMART-DEMO.md) |
| **30 Keep & grow** | Renewals and at-risk radar with a parent renewal page; weekly progress highlights (AI-polished) with a parent page; win-back groups with a 2-week cap; Click-to-WhatsApp ad tracking; holiday camps with sibling discount and day attendance; kit link; door check-in QR; tracked Google review link; monthly owner report with a share link | ✅ [`PHASE-30`](docs/PHASE-30-KEEP-AND-GROW.md) |
| **31 WhatsApp bots** | No-code WhatsApp bot builder (buttons, lists, questions, actions: book a workshop, save an enquiry, hand over), 6 ready templates, a phone simulator, and a team inbox with replies and bot pause | ✅ [`PHASE-31`](docs/PHASE-31-WHATSAPP-BOTS.md) |
| **32 Team inbox** | Team inbox (assign, labels, notes, quick replies, templates after 24h, alerts), new bot steps (condition, media, wait, go to bot, CRM update, AI answer), parent help desk (fees + pay link, next class, attendance, progress), bot analytics, smart broadcasts, Instagram/Facebook messages, collapsible menu | ✅ [`PHASE-32`](docs/PHASE-32-TEAM-INBOX.md) |
| **33 Grow & respond** | WhatsApp forms (native Meta Flows, or field by field), payment receipts on WhatsApp with a PDF link, reply target alerts + team scorecard, drip sequences that stop when the family books, AI suggested replies, summaries and intent tags in the inbox | ✅ [`PHASE-33`](docs/PHASE-33-GROW-INBOX.md) |
| **34 Growth** | Landing page builder (blocks, live preview, share previews, per-page results), ad-to-enrolment attribution with campaign spend and return per rupee, referral invite and reward automations, Google review asks to current families with click counting, holiday camp and refer-a-friend bots | ✅ [`PHASE-34`](docs/PHASE-34-GROWTH.md) |
| **35 Parents** | Private family page by link (classes, attendance, fees with pay, trainer notes, report cards), leave requests that excuse classes, make-up classes in another batch with seat and monthly limits, monthly report card on WhatsApp, a public showcase with parent consent | ✅ [`PHASE-35`](docs/PHASE-35-PARENTS.md) |
| **36 Operations** | Branches side by side (students, seats, attendance, fees, overdue, stock) against last month, kits and parts per branch with a zero floor, payroll runs with extras, approval and payslip PDFs, school programmes with invoices and renewals, Tally (XML) and Zoho Books (CSV) export | ✅ [`PHASE-36`](docs/PHASE-36-OPERATIONS.md) |
| **37 Inbox & bots** | Photos, voice notes, videos and documents in the inbox with voice notes written out (Sarvam or OpenAI), bots in Telugu and Hindi chosen by the chat's language, A/B tests for bots with a significance check, bot version history with undo, and bots staff start from a chat | ✅ [`PHASE-37`](docs/PHASE-37-INBOX-BOTS.md) |
| **38 Engage core** | WhatsApp Engage: each organization connects its own WhatsApp numbers (tokens encrypted), messages routed by the number they arrive on, delivery status for every chat message, templates created and synced with Meta, opt-in/opt-out records, number health checks and an Engage overview | ✅ [`PHASE-38`](docs/PHASE-38-ENGAGE-CORE.md) |
| **39 Contacts & inbox v2** | Contact profiles with custom fields, lists, CSV import (dry run, one contact per number, consent with purpose) and export, duplicates linked as one person; inbox status, priority, teams with keyword routing, availability-aware assignment, a "someone is replying" lock, live updates (SSE), delivery ticks and sending photos/files | ✅ [`PHASE-39`](docs/PHASE-39-CONTACTS-INBOX.md) |
| **40 Campaigns v2** | Segments over contacts; a 6-step campaign wizard; schedules in any time zone with daily/weekly/monthly repeats; a rate per minute and Meta's daily messaging limit respected; cost estimates from an editable rate card (nothing hardcoded); test sends; pause/resume/cancel/retry; signed click-tracking links; reports that separate WhatsApp statuses from engagement estimates; CSV export | ✅ [`PHASE-40`](docs/PHASE-40-CAMPAIGNS.md) |
| **41 Workflows + bot builder v2** | Event-driven workflows (messages, new contacts, labels, opt-ins, chat status, link clicks, custom API events) on a canvas: templates, waits, wait-for-event with timeouts, conditions, labels, fields, teams, API calls with encrypted secrets and signing, e-mail, start a bot; re-entry rules; 1/5/15-min retries and a dead-letter list; run logs; draft/publish. Bots get draft/publish, API/webhook/contact/team/e-mail/template steps and clinic, retail, real-estate and salon templates | ✅ [`PHASE-41`](docs/PHASE-41-WORKFLOWS.md) |
| **42 AI agents** | WhatsApp AI agents per number (Claude, OpenAI or Gemini, model set per agent) that answer only from the organization's knowledge base (FAQs, text, web pages, PDF, Word) searched with MySQL full-text; answers must cite passages, meet a confidence threshold and contain no number missing from the cited passages, otherwise the chat is handed to a person; English/Hindi/Telugu/Urdu; test console; monthly limits; per-call token metering; encrypted per-organization keys | ✅ [`PHASE-42`](docs/PHASE-42-AI-AGENTS.md) |
| **43 Business features** | Catalog, orders, payment links (each organization's own Razorpay or Cashfree; paid only when the provider confirms), cash on delivery, WhatsApp catalog carts, Shopify (GraphQL) and WooCommerce sync with signed order webhooks; click-to-chat links, QR codes and website chat button with click counts; WhatsApp form answers with CSV; one Engage report as CSV/Excel/PDF plus weekly/monthly e-mails; developer API keys with scopes (`/api/v1`), signed outgoing webhooks with retries and a delivery log, Google Sheets rows | ✅ [`PHASE-43`](docs/PHASE-43-BUSINESS.md) |
| **44 SaaS + production** | Trial, Starter, Growth, Professional and Enterprise plans with editable limits and live usage metering; Razorpay subscriptions for Robokalam's own plans (active only on a signed webhook or API check), GST invoices with PDF, plan changes and cancel; Meta charges shown separately as an estimate; seven team roles (owner, marketing, sales, support, agent, analyst, developer); platform health with heartbeats, alert e-mails and Prometheus `/metrics`; load test and security review | ✅ [`PHASE-44`](docs/PHASE-44-SAAS.md) |
| **45 Fees, sign-in, events, holidays** | Fee autopay (Razorpay-confirmed), unfinished-booking reminder, payment screenshot queue (AI suggests, a person records), WhatsApp code sign-in for families, reschedule in chat, competitions with public team sign-up, holiday calendar, bot results by option (estimates), GST invoices with register and Tally/Zoho export; 44 template examples and a redesigned Templates screen | ✅ [`PHASE-45`](docs/PHASE-45-FEATURES.md) |
| **46 Class log, grades, storage** | Class log with syllabus, photo, "what you missed" messages and behind-syllabus alerts; school grade on every learner with a yearly move-up (preview and undo) used for courses, events and campaigns; S3-compatible file storage with a checked move and robot videos; short sign-in cache; reminder e-mails for failed plan payments | ✅ [`PHASE-46`](docs/PHASE-46-CLASS-LOG-GRADES-STORAGE.md) |
| **47 Drive backup** | Nightly copy of uploaded files to the platform owner's Google Drive (drive.file only, every copy checked by size and MD5, nothing in Drive ever deleted), with connect, Back up now and disconnect on Platform → Health | ✅ [`PHASE-47`](docs/PHASE-47-DRIVE-BACKUP.md) |
| **48 Family extras** | Telugu and Hindi on the family page, demo booking, event sign-up and admission form (remembered per family, or the language they chat in) with report cards and receipts to match; build-at-home challenges sent on WhatsApp inside the open chat, photo or video back, one-tap approve for XP; birthday wishes from the trainer with a badge and XP, and today's birthdays on the trainer's dashboard; an online admission form that records the acceptance time and the exact terms version and gives the parent a PDF copy | ✅ [`PHASE-48`](docs/PHASE-48-FAMILY-EXTRAS.md) |
| **49 Security hardening** | Outbound calls from bots, workflows and webhooks can no longer reach the private network through IPv4-in-IPv6 addresses or DNS rebinding (the address is checked again at connect time); sign-in answers no longer put the access token in the body unless a client asks for it; a refresh token used again after the grace period signs the whole session out and is audited; access tokens must be HS256 | ✅ [`PHASE-49`](docs/PHASE-49-SECURITY-HARDENING.md) |
| **50 Meta pricing** | Engage → Campaigns → Rate card reads Meta's own published WhatsApp rate card (current and announced), saves a rate per country and category with Meta's dates, keeps it updated daily, works out each person's country from Meta's calling-code table, a cost calculator, and a link to Meta's current pricing page wherever costs are shown | ✅ [`PHASE-50`](docs/PHASE-50-META-PRICING.md) |
| **51 Engage extras** | Retargeting by what people did with an earlier campaign, quiet hours and a frequency cap for marketing, leaving out people Meta limited (131049) instead of resending, a satisfaction survey when a chat is resolved, and an AI first draft for new templates | ✅ [`PHASE-51`](docs/PHASE-51-ENGAGE-EXTRAS.md) |
| **52 New chat from the inbox** | Type any number in the team inbox and send an approved template, without importing contacts: no duplicate contacts, consent recorded, STOP and Meta's limits respected, the chat assigned to the sender | ✅ [`PHASE-52`](docs/PHASE-52-INBOX-NEW-CHAT.md) |
| **53 Inbox outreach + school workshops** | Scan a visiting card, follow-up reminders, QR codes that start tracked chats, chats linked to schools, hand over with a note, scheduled messages, results per person (Meta vs ours vs estimate), pinned templates, who may start chats and a daily limit; workshops page with real free dates in the booking bot, quotes with Razorpay links (paid only by webhook) and a report afterwards | ✅ [`PHASE-53`](docs/PHASE-53-INBOX-SCHOOL-OUTREACH.md) |
| **54 Backups, children's data, school operations** | Encrypted daily database backups that are read back and restorable, children's data requests / download / erasure / access log (DPDP), real certificates for workshop students with a WhatsApp button that turns parents into enquiries, GST and Razorpay links on school invoices with invoices to raise and renewal reminders, robot kits sent to workshops, trainers' days away with clash checks and workshop pay, alerts for organization admins | ✅ [`PHASE-54`](docs/PHASE-54-OPS-PRIVACY-SCHOOLS.md) |
| **55 Growth, trust and operations** | Workshop results per school, photo consent (enforced on share cards and class photos), school programmes signed online with a one-time code, a school pipeline, expenses and profit per branch, attendance that saves offline, a monthly restore check of the backups, two-step sign-in for staff, nearest free trainer by distance, franchise centres with royalties | ✅ [`PHASE-55`](docs/PHASE-55-GROWTH-TRUST-OPS.md) |
| **56 HRMS SJ** | The SJ Solutions HR system built into OS (red HRMS SJ menu, `/HRMS`): employees from existing staff, office and home check-in, WFH and correction requests, leave with balances, shifts, documents and letters, tasks and time, notices and holidays, payroll with an owner-confirmed paid step and payslips, recognition and rewards, HR analytics with CSV exports, and an activity timeline for every employee | ✅ [`PHASE-56`](docs/PHASE-56-HRMS-SJ.md) |
| **57 HRMS SJ extras** | Check-in only at work locations (geofence), bank payment file, professional tax and ESI from settings, full and final settlement with relieving letter, expense claims paid with salary and booked to branch expenses, comp-off and overtime, joining and exit checklists, reviews and goals, staff training from OS courses, hiring with offer e-signature and one-step hire, org chart, letters from templates with online signing, salary advances recovered in instalments, payslip PDFs by e-mail, opt-in WhatsApp alerts on approved templates, HR helpdesk with confidential tickets, attendance machine API and CSV import | ✅ [`PHASE-57`](docs/PHASE-57-HRMS-EXTRAS.md) |
| **58 Live tracking** | Live map of field staff while checked in at work, route by day with playback, stops, km (GPS estimate) and travel allowance claims, client visits with photo and location, check-in selfie, alerts for location off / no signal / fake location, consent and auto-delete; Robokalam Staff Android app with background tracking and offline queue | ✅ [`PHASE-58`](docs/PHASE-58-LIVE-TRACKING.md) |
| **59 Field, people & owner tools** | Day plans with arrival prompt, visits linked to CRM schools/families with forms per purpose and kits, vehicle km rates and fuel/toll claims, day summary, work areas with outside alert, manager team view; shifts/roster/swaps, leave calendar with short-staffed warning, correction limit and manager approvals, tax regime and declarations, bonus runs, PF ECR file, yearly statement, WhatsApp HR self-service, targets and incentives, surveys/eNPS, expiry reminders; owner phone page, offline class log, branch comparison, audit viewer (iPhone app not built: needs a Mac) | ✅ [`PHASE-59`](docs/PHASE-59-FIELD-PEOPLE-OWNER.md) |
| **11 Live classes** | Zoom meetings from the schedule, automatic attendance from who joined, recordings | ✅ [`PHASE-11`](docs/PHASE-11-LIVE-CLASSES.md) |
| **10 Fees, reminders, import** | Fee plans, installments, payments, receipts, Razorpay payment links, automatic WhatsApp reminders, CSV import | ✅ [`PHASE-10`](docs/PHASE-10-FEES-REMINDERS-IMPORT.md) |
| **9 Production hardening** | Security audit, observability, system status, backups, performance, Postman, runbooks | ✅ [`PHASE-9`](docs/PHASE-9-HARDENING.md) |

## Documentation

* [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — system, diagrams, ERD, API, RBAC matrix, selection/dedupe, WhatsApp, CRM, security, roadmap
* [`docs/database/later-phases-schema.sql`](docs/database/later-phases-schema.sql) — full schema for phases 2–9 (validated against migration 001)
* [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — Hostinger runbook, env vars, SSL, backups & restore drill, secret rotation, monitoring
* [`docs/Robokalam-Learner-OS-Developer-Guide.pptx`](docs/Robokalam-Learner-OS-Developer-Guide.pptx) — 38-slide step-by-step onboarding deck for junior developers (version 2: Phases 1-13)
* [`docs/SECURITY.md`](docs/SECURITY.md) · [`docs/RUNBOOK.md`](docs/RUNBOOK.md) — security model and operations playbook
* [`postman/`](postman) — collection + environment (301 requests, 563 assertions)
* [`e2e/`](e2e) — browser tests with Playwright (sign in, learners, inbox media, template preview, permissions)

## Quick start (development)

Requires Node 22+ and MySQL 8 or MariaDB 10.6+.

```bash
npm install
# create a MySQL/MariaDB database and user (utf8mb4), e.g.:
#   CREATE DATABASE rk_dev CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
#   CREATE USER 'rk'@'localhost' IDENTIFIED BY '…'; GRANT ALL ON rk_dev.* TO 'rk'@'localhost';
cp server/.env.example server/.env               # set DATABASE_URL + JWT_SECRET
npm run migrate                                  # apply SQL migrations
npm run seed -w server                           # platform super admin from SUPER_ADMIN_* env
npm run seed:demo -w server                      # OPTIONAL dev-only demo organization (via the real API)
npm run dev:server                               # API on :4000
npm run dev:web                                  # web on :5173 (proxies /api)
```

Demo org (dev only, after `seed:demo`): `admin@demo.robokalam.test`, `teacher1@demo.robokalam.test`, `aarav@demo.robokalam.test` (learner), `parent@demo.robokalam.test` — password `Demo-Pass-12345`; platform owner `owner@robokalam.test`.
Scale test: `npm run seed:large -w server -- robokalam-demo 100000`.

## Tests

```bash
# needs a MySQL/MariaDB database whose name ends in _test (it is DROPPED and recreated every run)
# TEST_DATABASE_URL=mysql://rk:…@127.0.0.1:3306/rk_test   (the user needs CREATE/DROP rights)
npm test                 # 158 API/integration tests against a real MySQL/MariaDB
npm run typecheck        # server + web
npx newman run postman/robokalam-learner-os.postman_collection.json \
  -e postman/robokalam-learner-os.postman_environment.json --env-var SUPER_ADMIN_PASSWORD=…
```

What the suite proves: tenant isolation (HTTP **and** database FKs), RBAC for admin/branch-admin/teacher/counsellor/learner/parent, one-profile-many-batches, duplicate contact rejection, transfer/rollback, capacity under bulk actions, selection dedupe (same learner in two selected batches counts once), empty selection = nobody, confirmation required, CSV-injection safety, token rotation/lockout/CSRF, audit trail.

## Production

```bash
npm ci && npm run build
npm run migrate:prod -w server && npm run seed:prod -w server
node server/dist/server.js          # serves API + built web app
```
Full Hostinger instructions (hPanel Git deploy and VPS): [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).
