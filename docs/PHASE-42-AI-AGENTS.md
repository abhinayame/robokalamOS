# Phase 42 — AI agents for WhatsApp

**Where:** Engage → **AI agents** (`/engage/agents`), with four tabs: Agents, Knowledge, Usage and API keys.

## What it does

An AI agent answers incoming WhatsApp messages that your bots don't handle. It answers only from your organization's knowledge base. If it can't answer safely, it hands the chat to your team.

### Where the agent fits in the message flow

An incoming message goes through these steps, in order:

1. conversation log and hand-over pause
2. bots built in the bot builder
3. demo bot
4. **AI agent** (new)
5. legacy demo AI reply
6. unmatched log
7. fallback bot

### Agents

- An agent can be tied to one WhatsApp number, or be the default for every number that has no agent of its own.
- Each number (and the default slot) can have only one live agent. The API refuses a second one with `AGENT_CLASH`.
- **Providers:** Claude (official Anthropic SDK, structured output, effort `low`, cached system prompt, server-side fallback), OpenAI (Chat Completions with a strict JSON schema) or Gemini (`generateContent` with a response schema).
- The model name is set per agent. No model or price is hardcoded.
- **Settings per agent:**
  - instructions (tone and scope only; facts must come from the knowledge base)
  - languages
  - confidence threshold (default 70%)
  - hand-over message
  - optional monthly answer limit
- An agent must be switched off before it can be deleted. Deleting it also deletes its own knowledge sources.

### Knowledge base (retrieval runs in MySQL)

- **Sources:** FAQs, pasted text, public web pages (fetched with the SSRF-safe `callOut`; page furniture such as nav, scripts and forms is stripped), PDF files and Word (.docx) files up to 15 MB.
- A source is either shared by all agents or belongs to one agent.
- Text is split into passages of about 900 characters along paragraph and sentence boundaries, with a small overlap. Each FAQ becomes its own passage.
- **Search:** passages are found with a `FULLTEXT` index (`MATCH … AGAINST` in natural-language mode). The agent uses the top 6.
  - If full-text search finds nothing (short words, or Indic scripts), it falls back to a `LIKE` search on the longest words of the question.
- Web pages can be fetched again with **Refresh**. You can view each source's passages.
- **PDF and Word reading** is built in and needs no outside service:
  - Word files are unzipped and their XML read.
  - For PDFs, the text drawn by ordinary text PDFs is read, compressed or not.
  - Scanned PDFs, and PDFs whose fonts use custom glyph codes, are refused with a clear message ("paste the text instead"). They are never stored as gibberish.

### When the agent answers and when it hands over

The model receives the numbered passages and fixed rules:

- never invent prices, product details, stock, order or payment status, refunds or policies;
- it cannot see orders or payments;
- it must cite the passages it used;
- it must copy numbers exactly.

It returns `{answerable, answer, confidence, citations}`. The reply is sent **only if all of these hold**:

| Check | Hand-over reason if it fails |
|---|---|
| Some passage matched (if none did, no AI call is made) | `not_in_knowledge` |
| The model says the excerpts contain the answer | `not_in_knowledge` |
| Confidence is at or above the agent's threshold | `low_confidence` |
| At least one valid citation | `no_citation` |
| Every number in the answer (prices, dates, times, phone numbers) appears in the cited passages | `ungrounded` |
| Monthly answer limit not reached | `limit` |
| At most 15 answers to the same chat in 24 h | `chat_limit` |
| The model did not decline | `refused` |

**On a hand-over:**

- The customer gets the hand-over message. If none is set, they get a built-in message in their own language.
- Bots are paused for 24 h, the chat is assigned to a person and the team is alerted. This is the same hand-over the bots use.

**If the provider fails or no key is set,** the agent steps aside and the normal flow continues (fallback bot, then the team). The customer does not see an error.

### Languages

- The language is detected from the script: Telugu, Hindi (Devanagari), Urdu (Arabic script). Anything else is treated as English.
- If the agent offers that language, it replies in it; otherwise it replies in the agent's first language.
- Built-in hand-over messages exist for English, Hindi, Telugu and Urdu.

### Test console

**Test** asks the agent a question without sending anything on WhatsApp. It shows:

- the answer, or why the agent would hand over;
- the confidence;
- the passages used;
- tokens and time.

Tests are metered as `kind = 'test'` and don't count towards the monthly limit.

### Usage metering

Every call writes a row to `ai_usage`: agent, provider, model, answer or test, outcome and reason, confidence, language, input and output tokens as the provider reported them, and time taken.

The Usage tab shows, by month:

- totals: calls, answered, handed over and tokens;
- a breakdown by agent, model, kind and outcome;
- the latest questions, with phone numbers masked.

No money amounts are shown. Your provider bills tokens at its current rates.

### API keys

- Keys are stored per organization and per provider, encrypted with the same sealing used for WhatsApp tokens.
- They are never returned. Only a hint (first and last characters) is shown.
- If an organization has no key, the server's key is used (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or the new optional `GEMINI_API_KEY`).

## API (all under `/api/engage`)

Reads need `engage:read`; changes need `engage:manage`.

| Method | Path | |
|---|---|---|
| GET/POST | `/ai-agents` | list (with this month's counts and whether a key is ready) / create |
| GET/PUT/DELETE | `/ai-agents/:id` | |
| POST | `/ai-agents/:id/test` | `{question}`; nothing is sent |
| GET/POST | `/ai-sources` | list / add `faq`, `text` or `url` |
| POST | `/ai-sources/upload?kind=pdf\|docx&title=…&agent_id=…` | raw bytes (`application/octet-stream`), up to 15 MB |
| GET/DELETE | `/ai-sources/:id` | with passages |
| POST | `/ai-sources/:id/refresh` | web pages only |
| GET | `/ai-usage?month=YYYY-MM` | |
| GET/PUT | `/ai-keys` | hints only / save `{provider, key}` |
| DELETE | `/ai-keys/:provider` | |

## Database (migration `044_ai_agents.sql`)

- `ai_provider_keys`
- `ai_agents`
- `kb_sources`
- `kb_chunks` (`FULLTEXT(heading, body)`)
- `ai_usage`

Nothing existing is changed.

## Tests

`server/tests/phase42.test.ts` (9 tests) replaces the provider call with `setLlmTransport` and drives real WhatsApp webhooks. It covers:

- ingestion of FAQs, text, URLs, PDF and DOCX; refusing unreadable PDFs; blocking internal addresses;
- one live agent per number;
- a grounded answer with its citation and metering;
- every hand-over reason: low confidence, not in the knowledge, ungrounded price, no citation, refusal, no match (no AI call);
- a provider error falling back to the normal flow;
- Hindi, Telugu and Urdu replies, and the fallback to the first language;
- the monthly limit; tests not counting towards it;
- the number-grounding check;
- keys never returned and stored encrypted;
- isolation between organizations and roles; no retrieval across organizations.

Full suite: 537/537 passing.

## Limits and notes

- PDF reading is built in. A full PDF parser library would also handle PDFs with custom font encodings, but installing one needs approval. Until then, such PDFs are refused with a message asking for the text.
- Answers are short single replies. The agent does not hold multi-turn memory: each message is answered on its own, from the knowledge base.
