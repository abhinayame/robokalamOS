# Phase 37: Inbox and bots

Phase 37 builds on the WhatsApp bots (Phases 31–34) and the team inbox (Phase 32). It covers:
- photos, voice notes, videos and documents in the inbox, with voice notes written out as text;
- bots in Telugu and Hindi;
- A/B tests for bots;
- bot versions with undo;
- bots that staff start from a chat.

Migration: `039_inbox_bots.sql`. Server: `server/src/modules/bots/media.ts` (files, transcription, languages) and `server/src/modules/bots/lab.ts` (versions, A/B, inbox actions), mounted inside `/api/bots`. Web: `BotInbox.tsx`, `BotEditor.tsx`, `Bots.tsx`.

No new permissions:
- `comms:manage` builds bots, runs A/B tests and restores versions.
- `crm:manage` runs a bot from a chat, sets a chat's language and writes out voice notes.
- `crm:read` or `comms:manage` can view files.

## 1. Photos, voice notes and documents
- **What is kept:** when someone sends a photo, voice note, audio, video, document or sticker, the server downloads it from Meta straight away, because Meta only keeps files for a short time. The file is stored in `wa_media` against the conversation.
- **Size limit:** files over `WA_MEDIA_MAX_MB` (default 16) are not kept. The inbox says "too big", and the message still shows.
- **If the download fails,** the message still appears, marked as "could not be downloaded".
- **What the inbox shows:**
  - photos and stickers inline (click to open full size);
  - voice notes and audio with a player;
  - videos with a player;
  - documents as a download button with the size.
- **Safety:** only known image, audio, video and PDF types are served inline. Everything else is a download. Responses carry `nosniff` and a sandboxing CSP. The app CSP now allows `media-src blob:` so the inbox can play voice notes and videos fetched with the session.
- **Bots:**
  - A voice note that was written out goes to the bots like a typed message, so a parent can *speak* "fees" or "demo".
  - A photo or document with no caption is never answered by a bot. It is left for the team, and the person the chat is assigned to gets an alert.
  - A caption is read by the bots like text.
- **Endpoints:**
  - `GET /api/bots/inbox/media/:id`
  - `POST /api/bots/inbox/media/:id/transcribe` ("✍ Write out", for a voice note that was not written out automatically)

### Writing out voice notes
Set `TRANSCRIBE_PROVIDER` on the server:

| Value | Needs | Notes |
|---|---|---|
| `sarvam` | `SARVAM_API_KEY` | Sarvam AI `saarika:v2.5`. Best for Telugu and Hindi; detects the language itself. |
| `openai` | `OPENAI_API_KEY` | `gpt-4o-mini-transcribe`. Uses the chat's language as a hint when known. |
| `off` (default) | none | Voice notes are kept and playable, but not written out. |

The written-out text replaces "🎤 Voice note" in the conversation, so search, AI summaries and SLA timing all see it.

## 2. Bots in Telugu and Hindi
- **A bot has a language:** English, తెలుగు Telugu or हिंदी Hindi. Pick it in the editor (Trigger card) or start from the new templates:
  - Welcome menu (Telugu, Hindi);
  - Parent help (Telugu, Hindi).
- **Each chat has a language,** set in this order:
  1. a staff member sets it in the inbox side panel ("🗣 Language");
  2. the person sends just "Telugu" / "తెలుగు", "Hindi" / "हिंदी" or "English";
  3. the script they write or speak in (at least a third of the letters in Telugu or Devanagari).

  Typing in Latin letters does not change it, because "Namaste" could be any language.
- **Choosing between bots:** when several bots match the same keyword, the bot in the chat's language wins, then English, then any.
- **Built-in prompts are translated too:** "Please choose one of the options", "Connecting you to our team" and similar now appear in Telugu or Hindi for those bots.
- **Matching keeps Indic vowel signs,** so Telugu and Hindi keywords and name answers match properly.
- **Variable:** `{_lang}` holds the chat's language.

## 3. A/B testing bots (editor → 🧪 A/B test)
- **Starting a test:** "Start a test" copies the bot as **Version B**. Switch the editor to *Version B*, change it (wording, buttons, order), and save.
- **The split:** choose 5–95%. That share of *new* conversations gets B. Each person keeps the same version for the whole conversation, and the same person gets the same version again, because the split uses a stable hash of the bot, the test start time and the phone number.
- **The results panel** shows started, finished, leads, hand-overs and the rate for each version.
  - The **goal** is "became a lead" when the bot creates an enquiry, books a demo or registers for a camp. Otherwise it is "finished the bot".
  - Once each version has at least 20 conversations, the panel says whether the difference is real (a two-proportion z-test at 95%) or could be chance.
- **Finishing:**
  - **Keep A** ends the test.
  - **Use B** makes B the bot. The old A is kept as a version, so it can be undone.
  - **Restart** clears the counts, for example after editing B.
- **Endpoints:**
  - `GET|PUT|DELETE /api/bots/flows/:id/ab`
  - `POST /api/bots/flows/:id/ab/winner {variant}`

## 4. Versions and undo (editor → 🕘 History)
- **What is saved:** every save that changes a bot keeps the previous version ("Before edit"), including name, keywords, priority, language and steps. Restores ("Before restore") and A/B winners ("Before A/B winner") are kept the same way. The last 50 versions are kept.
- **Undo** puts back the latest change.
- **Undo again:** the current state is kept as "Undone change", so it can be restored from the history list.
- **Restore** opens any version.
- **Conversations in progress** are reset when a bot is restored or undone, so nobody is stuck on a step that no longer exists.
- **Deleting a bot** deletes its versions.
- **Endpoints:**
  - `GET /api/bots/flows/:id/versions`
  - `GET /api/bots/flows/:id/versions/:vid`
  - `POST /api/bots/flows/:id/versions/:vid/restore`
  - `POST /api/bots/flows/:id/undo` (409 `NOTHING_TO_UNDO` when there is nothing to undo)

## 5. Bots started by staff (inbox → ▶ Run a bot)
- **What it does:** from a chat, staff pick any active bot and it starts for that person now, for example to collect fees, book a demo or send a form, instead of typing it all out. Any bot already running in the chat stops, and a pause on the chat is lifted.
- **New trigger, "Started by staff":** these bots never start on their own. They are listed first in the picker. A new template, **Fee reminder (started by staff)**, shows the idea.
- **Limits:** only inside WhatsApp's 24-hour window (otherwise a template is needed), and only for bots that are switched on.
- **Audit:** each run is recorded as `bot.started_by_staff`.
- **Endpoint:** `POST /api/bots/inbox/:phone/run-bot {flow_id}`
- **Errors:** `WINDOW_CLOSED`, `NOT_ACTIVE`, `NOT_CONFIGURED`.

## Configuration
```
TRANSCRIBE_PROVIDER=off      # sarvam | openai | off
SARVAM_API_KEY=
OPENAI_API_KEY=
WA_MEDIA_MAX_MB=16
```
Downloading media uses the existing `META_WA_TOKEN`. Without it, media messages still show in the inbox, marked as "could not be downloaded".

## Tests
`server/tests/phase37.test.ts` covers:
- media parsing;
- a Telugu voice note answered by the Telugu bot;
- photos and documents going to the team only;
- serving and writing out files;
- detecting and choosing the language;
- Hindi retry prompts;
- templates;
- versions and undo;
- an A/B split across 24 phones with a B winner;
- a staff-started bot.
