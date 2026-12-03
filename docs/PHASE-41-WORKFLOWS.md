# Phase 41 — Workflows + bot builder v2

## Workflows (Engage → Workflows)

A workflow reacts to something that happens to a contact, then walks a set of steps for that person.

**Events that can start a workflow, or wake one that is waiting:**
- `message.received` — matches a word (whole words only)
- `contact.created` — from a first chat, an import or a contact added by hand
- `contact.label_added`
- `contact.opted_in` / `contact.opted_out`
- `conversation.status_changed`
- `campaign.link_clicked` — from Phase 40 tracked links; link-preview bots are ignored
- `custom` — sent by another system with `POST /api/engage/workflow-events {name, phone, data}`

The events are stored in `wf_events` and kept for 30 days. They are only recorded while the organization has a live workflow, or a run waiting for that event type.

**Steps:**
- send template
- send message — only within 24 hours of the person's last message, otherwise it takes its error branch
- wait
- wait for an event — with a timeout branch
- condition — on labels, consent, the 24-hour window, contact or custom fields, saved variables or event data
- add or remove a label
- update a contact field
- assign a team — optionally the member with the fewest open chats
- set the chat status or priority
- API request
- e-mail
- start a bot — the window must be open
- end

### Runs

- **Re-entry:** a workflow can run *once ever*, *every time*, or *again after N days*. One person never has two live runs of the same workflow.
- **Retries:** a step that fails for a temporary reason (network, timeout, 429 or 5xx) is retried after 1, 5 and 15 minutes. After that it goes to its "If it fails" branch, or the run moves to the **dead-letter list**. A permanent failure (4xx, opted out, window closed, unknown team) skips the retries.
- **Dead-letter list:** staff can **retry** a run from the step that failed, or **cancel** it.
- **Logs:** every run keeps a step-by-step log (`wf_run_logs`): start, step, ok, branch, wait, woke, retry, error, dead, done.
- **Draft and publish:** edits are saved as a draft. Publishing validates the draft — every link must point to an existing step, and templates, teams and bots must exist — then makes it the new version. Pausing keeps runs where they are.
- **Worker:** runs every 15 seconds, and also straight after an event. Runs are claimed with a token, so several server processes can run it safely.

### Calling other systems

The same code serves the workflow "API request" step and the bot "API request" and "Webhook" steps.

- **Allowed addresses:** only `https://` to public addresses. Private, loopback, link-local and metadata IPs are refused, as are `localhost`, `*.local` and `*.internal`. Credentials in the URL are refused.
- **Limits:** redirects are not followed, the timeout is 10 seconds, and at most 256 KB of the answer is read.
- **Secrets:** stored in Workflows → Secrets, encrypted with the same key as the WhatsApp tokens. They are used as `{{secret.NAME}}` in headers. Only a hint of each value is ever shown, and secrets are never logged.
- **Signing:** with "Sign with", the request carries `X-Robokalam-Timestamp` and `X-Robokalam-Signature: sha256=HMAC(secret, "timestamp.body")`.
- **Saving the answer:** values from the answer are saved into variables by path (for example `lead.owner.city` or `items.0.id`). `http_status` is always saved.

## Bot builder v2

- **Draft and publish:** "Save draft" keeps step changes without touching the live bot. "Publish" validates the draft, keeps the live version in History as "Before publish", and makes the draft live. "Discard draft" is also available. The old full save (`PUT /api/bots/flows/:id`) still publishes straight away, so existing clients keep working.
- **New steps:**
  - API request — with saved answers and an "If it fails" branch
  - Webhook — optionally signed
  - Update contact
  - Assign team
  - E-mail — to the contact, the assignee or an address
  - Template — an approved template, which can be sent outside the 24-hour window
- **Industry templates:** clinic appointment request, shop order help, real-estate buyer qualifier and salon booking request. They collect details and hand over to a person. They never state prices, slots or order status; anything the business must fill in is in [brackets].

## Data

Migration `043_workflows.sql`:
- `wa_flows` gains draft/publish columns.
- New tables: `wf_secrets`, `wa_workflows`, `wf_events`, `wf_runs`, `wf_run_logs`.

## Permissions

| Action | Permission needed |
|---|---|
| Read workflows | `engage:read` |
| Build workflows, start them, send custom events, manage secrets | `engage:manage` |
| Bot drafts and publishing | `comms:manage`, as before |

## Tests

`server/tests/phase41.test.ts` has 10 tests. The full suite passes: 528 tests.

They cover:
- outbound address blocking
- publish validation
- a label-triggered run: template → wait for "yes" → signed API call with a secret → saved answer → condition → contact update
- re-entry
- the timeout branch
- the 1/5/15-minute retries, then dead letter, retry and cancel
- the error branch when the 24-hour window is closed, and starting a run by hand
- secret hiding, plus organization and role isolation
- industry templates validate as bots
- bot draft and publish
- the new bot steps running end to end
