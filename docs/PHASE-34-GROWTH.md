# Phase 34: Growth

Phase 34 adds five ways to get and track more families. Each one builds on what already existed: referrals (Phase 25), ads ROI (Phase 26), review asks and camps (Phases 26 and 30).

## 1. Landing pages (`/growth/pages`)
- A page is a list of blocks. The block types are:
  - **big headline**
  - **text**
  - **highlights**
  - **picture**
  - **YouTube video**
  - **parent quotes**
  - **questions (FAQ)**
  - **open dates + book**, which lists open workshops and/or camps with seats left
  - **call-back form**
  - **button banner**
- There are three starting points: robot workshop, holiday camp and blank.
- The editor shows a live preview next to the blocks. You can move, add and delete blocks, and set the link name, colour, share text and share image.
- Pages are stored as plain text and https links only, never HTML.
- **Publish:** a published page lives at `/l/<school>/<page>`. Publishing needs the booking page to be switched on.
- **Link previews:** the server adds Open Graph tags, so WhatsApp and Instagram show the page's title, text and image.
- **Tracking:**
  - Every button goes to the booking page with `utm_source=landing&utm_campaign=<page>`.
  - The form saves an enquiry tagged `Enquiry: landing · <page>`.
  - Each page therefore shows views (per day), families, bookings and joined.
  - Opening a page with `?preview=1` does not count a view.
- **Other actions:** duplicate, take down and delete.
- **API:**
  - Staff: `/api/growth/pages*`, with `crm:read` to view and `crm:manage` to edit.
  - Public: `GET /api/public/landing/:org/:page`.

## 2. Ad-to-enrolment attribution (`/growth/campaigns`)
- Every enquiry in a date range is grouped by source and campaign:
  - The source uses the same channel rules as Phase 26 ads ROI.
  - The campaign comes from the first booking's `utm_campaign`, else from the enquiry tag.
- For each source and campaign the report shows:
  - enquiries → booked → came → joined;
  - average days to join;
  - fees collected since the family enquired;
  - spend;
  - cost per enquiry and cost per joiner;
  - return per ₹1.
- **Spend** is entered per month per campaign (`PUT /api/growth/campaign-spend`). Saving again for the same month replaces the amount.

## 3. Referral rewards
- **Reward text:** the school sets what a family gets when their friend joins, in words (for example "₹500 off your next term"), on the Campaign results page.
- **New reminder kinds:**
  - `referral_invite`: parents of students who joined N days ago get their family's invite link, the friend's offer and their reward. This goes out at most once every 6 months per child.
  - `referral_reward`: when an invited friend joins, the inviting family hears about their reward, once per friend.
- **Ready WhatsApp journey templates:** `referral_invite_friend` (manual) and `referral_friend_joined`.
- **Bot:**
  - New "Refer a friend" bot template, with a new `refer` action.
  - The parent help menu gains an "Invite a friend" option.
  - Registered families get their link and a one-tap WhatsApp share link. Unknown numbers are told to message from their registered number.

## 4. Google reviews from current families
- **New reminder kind `student_review_ask`:** families whose child has been present at N classes get the school's Google review link, once per child.
- **Who is skipped:**
  - families who already clicked the link;
  - families who gave a low workshop score (6 or less);
  - families who already clicked a workshop review link.
- **Click counting:** the link goes through `/api/public/review/<signed token>`, which records the click and then redirects.
- **Numbers:** clicks show on the Campaign results page.

## 5. Camp and event registration bot
- New "Holiday camp sign-up" bot template, with a new `camps` action.
- **In WhatsApp:** the bot lists only camp sessions (🏕️ N-day camp) and continues into the WhatsApp booking (child name → grade → payment link).
- **On Instagram and Facebook:** it sends the booking page link instead.

## Database
Migration `036_growth_pages.sql` adds:
- the tables `landing_pages`, `landing_page_days`, `ad_campaign_spend` and `review_clicks`;
- the column `organizations.referral_reward_text`;
- the three new reminder kinds.

## Tests
`server/tests/phase34.test.ts` covers:
- landing page validation, publishing, views and per-page family counts;
- Open Graph tags;
- attribution with spend and return per rupee;
- referral invite and reward previews;
- the review ask, click counting and exclusion;
- the refer and camp bots.
