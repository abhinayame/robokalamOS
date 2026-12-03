# Phase 40: Campaigns v2

Phase 40 is the third phase of Robokalam Engage. A campaign sends an approved WhatsApp template:
- **to** any contact, chosen by a saved segment or by rules;
- **from** one of the organization's own connected numbers;
- **at** a pace the number's limit allows.

**What a campaign can do:**
- send now, at a set time in a time zone, or repeat daily, weekly or monthly;
- be paused, resumed, cancelled, retried and duplicated;
- send a test message first;
- show a cost estimate from an editable rate card;
- track link clicks;
- give a report you can export.

**What did not change:**
- The Phase 7 learner campaigns (Communication → WhatsApp, `whatsapp_campaigns`) and the Phase 32 broadcasts still work exactly as before. They address learners and parents through the server's AiSensy account.
- Campaigns v2 has its own tables (`wa_campaigns`, `wa_campaign_recipients`), so neither sender can pick up the other's messages.

**What campaigns v2 reuses:** the existing contacts (`wa_contacts`, its labels, lists and custom fields), consent records, connected numbers, templates, chats and status webhooks.

**Files:**
- Migration: `042_campaigns_v2.sql`.
- Server: `server/src/modules/engage/campaigns.ts`, mounted at `/api/engage`, plus the public `/r/:code/:token` link redirect. The sender runs every 15 seconds and is started in `server.ts`.
- Web: `web/src/pages/EngageCampaigns.tsx`. It covers Engage → Campaigns, `/engage/campaigns/new`, `/engage/campaigns/:id/edit` and `/engage/campaigns/:id`.

## Permissions (no new ones)
| What | Permission |
|---|---|
| See campaigns, reports, segments and the rate card | `engage:read` |
| Create, test, launch, pause, resume, cancel, retry or export campaigns; save segments | `comms:campaign` |
| Edit the rate card | `engage:manage` |

## Segments
- **What a segment is:** a named set of rules, matched by **all** or **any** of them.
- **What the rules can use:**
  - label (has / does not have);
  - list (in / not in);
  - city, email, source, channel;
  - consent (opted in / not opted out / opted out);
  - last message from the person (within / more than N days ago / never);
  - when the contact was added;
  - any custom field (is / contains / more than / less than / filled in / empty).
- **Always current:** a segment is evaluated each time it is used.
- **Live count:** the editor shows how many people match and how many can be messaged.
- **Deleting:** a segment used by a draft, scheduled or repeating campaign cannot be deleted.

## The wizard (6 steps)
1. **Basics:** the name and the number to send from. The picker shows each number's daily limit and quality rating.
2. **Audience:** rules or a saved segment, with a live count.
   - "Only people with a recorded opt-in" is on by default.
   - People who opted out are **never** messaged, whatever the rules say.
3. **Message:** an approved template of that number's WhatsApp Business account. Each variable is one of:
   - fixed text;
   - a contact field (first name, name, city, email, phone or a custom field), with a fallback used when it is empty;
   - a tracked link.

   Photo, video and document headers take a link. Link buttons take their ending. The step shows a live preview.
4. **Schedule:**
   - **When:** now, or a date and time in a time zone. Daylight saving is handled.
   - **Repeat:** none, daily, weekly or monthly. Each repeat keeps the same local time and can have an optional "repeat until".
   - **Pace:** messages per minute.
5. **Review:**
   - who receives it and who is skipped, and why;
   - the estimated cost;
   - the number's daily limit and how many days the send needs;
   - warnings, such as a red quality rating;
   - how the message reads for the first few people;
   - **send a test** to any number. Opted-out numbers are refused.
6. **Launch:**
   - You must confirm that the people agreed to hear from you.
   - The launch fails with `409 AUDIENCE_CHANGED` if the count no longer matches what was reviewed.

## Sending: limits and safety
- **The run is frozen:** who gets the message, and with what values, is fixed when the run starts.
  - A scheduled campaign is worked out at its start time.
  - Each repeat is its own run, with its own report.
- **Rate:** never more than the campaign's messages per minute.
- **Meta's daily limit:**
  - Each number reaches no more than its messaging limit (TIER_250, TIER_1K and so on) of people in 24 hours.
  - The lowest limit (250) is assumed until Meta reports the number's tier.
  - When the limit is used up, the campaign shows "Waiting: the number's daily limit… is used up" and continues on its own later.
  - **Limits are never bypassed.**
- **Opt-outs:** each number is checked against opt-outs again right before it is sent.
- **Errors:**
  - Temporary errors (timeouts, 5xx, Meta throttling codes) are retried after 1, 5 and 15 minutes.
  - Permanent errors are not retried.
  - "Retry failed" never re-sends to opted-out numbers, numbers not on WhatsApp (131026) or people who blocked marketing (131050).
- **Pausing:**
  - Pausing stops sending straight away; resuming continues.
  - If the template stops being approved, or the number is disconnected, the campaign pauses itself and says why.
- **Chats:** each message appears in the person's chat in the team inbox.

## Reports: real statuses vs estimates
- **Delivery (WhatsApp's own status webhooks):**
  - accepted, delivered, read, not delivered (with WhatsApp's reason);
  - statuses never move backwards.
- **Engagement (shown as estimates):**
  - **Clicks:** each person gets their own signed short link (`/r/<code>/<token>`).
    - Link-preview fetchers (WhatsApp, Facebook, other bots) are redirected but not counted.
    - Forged tokens are not counted.
  - **Replies:** a reply within 3 days is attributed to the campaign.
- **Cost:**
  - At launch: an estimate.
  - After sending: the delivered messages × your rate.
  - Meta bills you directly.
- **Other parts of the report:**
  - the reasons messages were not delivered;
  - clicks per link;
  - messages sent per hour;
  - the runs of a repeating campaign;
  - the people, with a filter.
- **CSV export:** the columns are named `whatsapp_status`, `clicked_at_estimate` and `clicks_estimate`. Spreadsheet formulas are neutralised, and each export is audited.

## Rate card
- **Nothing is built in:** an admin enters Meta's current per-message price for each country and category (marketing, utility, authentication), with the date it applies from.
- **Other countries:** `*` covers every country without its own rate.
- **Which rate is used:** estimates use the rate in force on the day, so a future-dated rate waits until its date.
- **Missing rates:** a country without a rate shows "No rate entered for IN (MARKETING). Add it in Rate card." instead of a made-up number.

## Endpoints
```
GET|POST /api/engage/segments          PUT|DELETE /api/engage/segments/:id
POST   /api/engage/segments/preview    {rules? | segment_id?, require_opt_in}
GET|POST /api/engage/rate-cards        DELETE /api/engage/rate-cards/:id
GET    /api/engage/campaigns?status&parent
POST   /api/engage/campaigns           {name, connection_id, template_id, params, extra, audience, send_at_local, timezone, recurrence, repeat_until_local, rate_per_minute, track_links}
PUT|DELETE /api/engage/campaigns/:id   (drafts only)
POST   /api/engage/campaigns/:id/review | test {phone} | launch {confirm, expected_recipients}
POST   /api/engage/campaigns/:id/pause | resume | cancel | retry-failed | duplicate
GET    /api/engage/campaigns/:id       the report
GET    /api/engage/campaigns/:id/recipients?status&page
GET    /api/engage/campaigns/:id/export.csv
GET    /r/:code/:token                 tracked link (public; redirects)
```

## Tests
`server/tests/phase40.test.ts` (9 tests) covers:
- time zones, daylight saving, monthly repeats on short months;
- countries from numbers;
- the tier limits;
- segments with labels, custom fields and consent, rule validation, organization isolation and permissions;
- the rate card: a rate dated in the future is not used, and nothing is estimated without a rate;
- launch only at the reviewed count;
- template payloads with personal values and signed links;
- statuses that never move backwards;
- click counting that ignores previews and forged tokens;
- reply attribution and the CSV export;
- retries with back-off versus permanent failures;
- the rate per minute and waiting at the daily limit;
- pause, resume, cancel and duplicate, and pausing itself when the template is no longer approved;
- scheduled and repeating runs;
- test sends and the checks that block a launch.

The full server suite: 518 tests passing.
