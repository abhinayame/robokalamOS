# Phase 48: Telugu and Hindi for families, build-at-home challenges, birthday wishes and the online admission form

This phase adds four things. One migration, `server/migrations/054_family_extras.sql`, adds tables and columns only. It does not change or delete any existing value, and no role or permission is added, changed or removed.

Birthday wishes and the admission form are **off** until a school turns them on, so deploying sends nothing. Challenges go out only when a trainer presses **Send**.

**Where to find each feature:**

| Feature | Page | Who |
|---|---|---|
| Language switch (English / తెలుగు / हिन्दी) | family page, demo booking page, event sign-up, admission form | families |
| Telugu / Hindi report cards and receipts | family page → Report cards; receipt links sent to families | families |
| Build-at-home challenges | Family desk → **🛠️ Challenges** | `classroom:manage`, for batches the person teaches or manages |
| Child's challenge card and upload | family page → **Build-at-home challenge** | families |
| Birthdays this week and settings | Family desk → **🎂 Birthdays** | `attendance:read` (settings need `org:manage`) |
| Today's birthdays | Dashboard → **Birthdays today** card | trainers and staff with `attendance:read` |
| Admission forms, terms and the public link | Family desk → **📝 Admissions** | `crm:read` or `org:manage` to see. Terms and on/off need `org:manage`; status needs `crm:manage` |
| The admission form | `/admission/<school slug>` | families (no sign-in) |

Staff screens stay in English.

## 1 Telugu and Hindi on the pages families see

The family page, demo booking page, event sign-up page and admission form each have a language switch at the top. The page picks its language in this order:

1. `?lang=te` / `?lang=hi` in the link;
2. what the family picked before in this browser;
3. what the school knows: the parent's saved choice (`parents.lang`), or else the language they chat in on WhatsApp (`wa_contacts.lang`);
4. the phone's language;
5. English.

On the family page, picking a language also saves it on the parent. After that, these follow the family's language:
- report cards;
- receipts opened from a family link;
- birthday wishes, challenge messages and the admission copy.

Staff downloading a receipt still get English, unless they add `?lang=`.

The amount in words on a receipt stays in English. Text the school writes itself, such as a challenge brief, the terms or event descriptions, is shown exactly as written, in whatever language it was written in.

**Fonts:**
- **PDFs:** Telugu uses Hind Guntur and Hindi uses Hind (SIL Open Font License, `server/assets/fonts/INDIC-FONTS-LICENSE.txt`). Both fonts include Latin letters, so names and numbers on a mixed line share one baseline.
- **Web pages:** the same fonts are served from `/fonts/` for Telugu and Hindi letters only (`unicode-range`). A page downloads them only when it shows Telugu or Hindi, so phones without a good Telugu or Hindi font still join the letters correctly.
- **Letter-spacing** is turned off on those pages, because it breaks the joins.

The translations live in two tables:
- `web/src/i18n.ts` (pages);
- `server/src/lib/familyLang.ts` (messages and PDFs).

A missing translation shows the English, never a blank. A test checks that every phrase the pages use is in the table, and that each Telugu and Hindi phrase keeps the same `{placeholders}`.

## 2 Build-at-home challenges

A trainer writes a challenge for a batch: a title, what to build, a "do it by" date and the XP for an approved entry (0–500, default 30). It stays a draft (it can be edited or deleted) until **Send**.

**Sending:**
- **WhatsApp** goes only to families whose chat is open: they wrote in the last 23 hours and have not opted out. No template is needed inside that window, and none is faked.
- **E-mail:** families with no open chat get the challenge by e-mail, when an address and e-mail sending are set up.
- **Not reached:** families with neither are counted as not reached.
- **Send to the rest** reaches the families who were not reached before. No family is told twice.

**The child sends it back:**
- **Family page:** the challenge card has **Send a photo or short video**.
  - The file is checked from its bytes: JPG / PNG / WebP, or MP4 / MOV / WebM / 3GP, up to 16 MB.
  - Photos are shrunk on the phone before upload.
- **WhatsApp:** a photo or video from the family's number while a challenge is open becomes the entry. The bot replies in the family's language.
  - If the family has more than one child in open challenges, the child whose first name is in the caption is picked.
  - A photo with "paid" in the caption is never taken as an entry; it still goes to the Phase 45 payment-proof queue.
  - Media too big for WhatsApp to deliver is skipped.

Sending again replaces an entry that is waiting or was sent back. An approved entry is never replaced. The batch's trainers get a notification for each entry.

**The trainer decides:** each entry shows the photo or video.
- **⭐ Approve** gives the XP once (deduplicated per entry), through the existing points.
- **Not yet** needs a short note.
- Either way, the family is told in its language, inside the open WhatsApp chat or else by e-mail.

**Closing:** **Close** takes the challenge off the family page. Families see a sent challenge until 3 days after its date.

## 3 Birthday wishes

The list of birthdays shows whether or not wishes are on:
- today's birthdays on the trainer's dashboard;
- this week's birthdays under Family desk → Birthdays.

Each list shows the age the child turns and whether the wish went out. A trainer sees only the children in their own batches.

**When wishes are on** (Family desk → Birthdays → **Turn on birthday wishes**), from 8 am in the school's time zone on the child's birthday:
- **XP:** the child gets the school's birthday XP (default 25, 0–500), once a year.
- **Badge:** the **🎂 Birthday star** badge is given the first time. A badge is held once, so later birthdays give only the XP.
- **The wish** goes to the family:
  - It comes from the child's lead trainer (their first name and the school's name), in the family's language.
  - It goes on WhatsApp inside the open chat, else by e-mail.
  - If the family cannot be reached yet, the badge and XP are already given, and the next pass (every 15 minutes, all day) tries again. The wish is sent at most once.

A child born on 29 February celebrates on 1 March in other years. Only active children in an active batch count. The child needs a date of birth on their profile; the admission form fills it in.

## 4 Online admission form with accepted terms

**Setting up:** under Family desk → Admissions, the school writes its terms: fees, refunds, kits, photos and so on.
- Saving makes a new **version**. A version is never edited; saving the same words again changes nothing.
- **Turn on the form** shows the public link, `/admission/<school slug>`. The form cannot be turned on before terms exist.

**The parent's side**, on a phone:
- They give the child's details (name, date of birth, class, school), their own details (name, mobile, e-mail, address), the course if known, and a note.
- They read the terms in full, tick "I have read the terms above and I accept them", and sign by typing their full name. The name must match the parent name.
- The form is in English, Telugu or Hindi. The terms are shown exactly as the school wrote them.

**What is recorded with each form** (number `ADM-YYYY-NNNN`):
- the answers;
- the **server time of acceptance** (`accepted_at`, to the millisecond);
- the **terms version**, and the SHA-256 fingerprint of the exact words accepted;
- the typed signature;
- the IP address, browser and language.

If the school changes its terms while a parent is filling in the form, the submission is refused (`TERMS_CHANGED`). The parent then sees the new terms and accepts again. A signed form keeps pointing at the version the parent accepted.

**The PDF copy** prints:
- the answers;
- the full terms text;
- an acceptance box with the signature, the accepted time (local and ISO), the IP and browser, the terms version and fingerprint;
- a footer stating how it was accepted.

The parent can download it from the thank-you screen and gets it on WhatsApp inside an open chat, or else by e-mail. Staff open the same PDF from the Admissions list. This is the record to show in a fee or refund dispute.

**Nothing is typed twice:**
- The child is found or added through the same path as demo bookings (no duplicate child or parent for the same number and name). An empty date of birth or class is filled in.
- A lead is opened in Leads with the source "Admission form".
- Staff with `crm:manage` get a notification.

Staff mark each form **Admitted** or **Close**, then enrol the child in a batch as usual.

At most 5 forms per mobile number per day are accepted. Bots are stopped by a hidden field.

## Data

`054_family_extras.sql`:
- `parents.lang`;
- `organizations.birthday_wishes`, `birthday_xp`, `admission_form_enabled`;
- `birthday_wishes`: one row per child per year (who it was from, how it went out, the XP and the badge);
- `challenges`, `challenge_sends` and `challenge_entries`: the media is a `wa_media` row, the same store WhatsApp photos use, in the bucket when one is set up;
- `admission_terms`: versioned, never edited;
- `admission_forms`.

## Routes

| Method and path | Purpose | Gate |
|---|---|---|
| `PUT /api/public/home/:token/lang` | the family's language | signed family link |
| `POST /api/public/home/:token/challenge/:id?learner_id=&caption=` | upload an entry (raw body) | signed family link |
| `GET /api/public/admission/:slug`, `POST /api/public/admission/:slug` | the form | public, only when turned on |
| `GET /api/public/admission-copy/:token` | the parent's PDF copy | signed link |
| `GET/POST /api/challenges`, `PUT/DELETE /api/challenges/:id`, `POST /api/challenges/:id/send`, `POST /api/challenges/:id/close` | challenges | `classroom:manage` and batch scope |
| `GET /api/challenges/entries`, `GET /api/challenges/entries/:id/media`, `POST /api/challenges/entries/:id/decide` | entries | `classroom:manage` and batch scope |
| `GET /api/family/birthdays` | this week's birthdays | `attendance:read` / `attendance:manage` / `crm:read`, learner scope |
| `GET /api/family/settings`, `PUT /api/family/settings` | adds `birthday_wishes` and `birthday_xp` | as before |
| `GET /api/admission-forms`, `GET /api/admission-forms/:id/pdf` | forms | `crm:read` or `org:manage` |
| `PUT /api/admission-forms/:id` | status | `crm:manage` |
| `POST /api/admission-forms/terms`, `PUT /api/admission-forms/settings` | terms and on/off | `org:manage` |

No new environment variables. The birthday pass runs on the same worker as the other schedulers; it is turned off with `COMMS_WORKER=false` and in tests.

## Tests

`server/tests/phase48.test.ts` covers:
- **Languages:**
  - the saved language and the WhatsApp fallback;
  - report cards in te / hi / en;
  - receipts in every template and language;
  - every phrase translated, with matching placeholders.
- **Birthdays:**
  - leap-day birthdays and ages;
  - off by default;
  - nothing before 8 am;
  - badge and XP once;
  - a retry when the family could not be reached, then the wish in Telugu from the trainer, once a year;
  - other schools see nothing.
- **Challenges:**
  - draft, edit and send;
  - sending again reaches only families not yet told;
  - family-page upload checked by bytes;
  - a WhatsApp photo kept (a "paid" one is not);
  - "not yet" needs a note;
  - approve gives XP once and nothing replaces it;
  - closing hides it;
  - other trainers are kept out.
- **Admission form:**
  - closed until terms exist and the form is turned on;
  - terms versions;
  - signature and date-of-birth checks;
  - the time, version, fingerprint and browser recorded;
  - the child, parent and lead created without duplicates;
  - the PDF copy;
  - `TERMS_CHANGED`;
  - the staff list and status;
  - other schools kept out.
