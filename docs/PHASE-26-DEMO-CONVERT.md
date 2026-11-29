# Phase 26: Turning workshops into enrolments, and measuring what works

Everything here is additive and off until staff set it up. Migration `028_demo_convert.sql` adds new tables and columns only.

## 1. Enrol and pay online
- **Turn it on per course:** `/demo` → Booking page settings → **Online enrolment** (needs the fee permission). Pick the fee plan the course uses.
- **What the parent sees:** after the workshop, the booking page lists the open batches. They pick one and see the breakdown, then tap **Enrol & pay**.
  - Breakdown: first instalment − workshop fee (only while the credit window is open) = **pay now**.
  - Payment goes through Razorpay.
- **When the money arrives** (webhook, or the 1-minute check that catches lost webhooks), all of this happens in one transaction, the same as Admissions:
  - the seat in the batch;
  - the fee plan;
  - the paid workshop fee's credit applied (new `allocateCredit()` in fees: only the named payment's credit is used);
  - the payment applied to the instalments;
  - the lead set to **converted**;
  - a welcome e-mail, a team alert, and a note to the counsellor.
- **If the credit covers the whole first instalment,** the child is enrolled at once with no payment.
- **If the batch fills up before the money arrives,** the money is kept as credit, the request is marked *Paid, batch full*, and the team is told to place the child by hand. Money is never lost.
- **Tracking:** the **Enrolments** tab lists every request and its status. An unpaid link expires after 24 hours.

## 2. Workshop-day mode for trainers (`/demo/run/<slot>`)
- **Opening it:** use **🎬 Run session** on the upcoming-workshop cards or the next-workshop card.
- **One phone screen per session.** For each child:
  - big Present / Absent buttons;
  - interest chips;
  - a one-line note for the parent;
  - the recommended course;
  - a **Robot photo** button that opens the phone camera.

  Saving shows it on the parent's page straight away, and the certificate is issued on attendance if a design is set.

## 3. Ad conversions and cost per enrolment
- **Server-side events.** These go to Meta (Conversions API) and/or Google Analytics 4 (Measurement Protocol):
  - **Lead** (enquiry);
  - **Schedule** (free seat booked);
  - **Purchase** (₹299 paid);
  - **Subscribe** (enrolled).
- **What is sent:** only the browser/ad ids the booking page captured (Meta `_fbp` / `fbclid`, `gclid`, the GA client id), the user agent, the value and a dedupe event id. **No names, phone numbers or e-mails are ever sent.**
- **Settings** (server environment): `META_PIXEL_ID` + `META_CAPI_TOKEN` (optional `META_TEST_EVENT_CODE`) and/or `GA4_MEASUREMENT_ID` + `GA4_API_SECRET`. Leave them empty to switch tracking off.
- **Ads & ROI tab:**
  - Enter each month's spend per channel (instagram, google, …).
  - The report shows families, booked, attended, enrolled, money collected, **cost per booking** and **cost per enrolment**.
  - The channel comes from `?utm_source=` on your links, invite links (referral) and school links (school).

## 4. Parent feedback and Google reviews
- **Asking:** after the workshop, the parent's page asks "How likely are you to recommend us?" (0–10), with an optional comment. The new journey rule *"how was the workshop?"* e-mails the question 3 hours after the session (click **Set up the journey** again to add it).
- **9–10:** shown your **Google review** link (set it in the Feedback tab).
- **0–6:** a follow-up is created for the manager **today**, and the team is e-mailed.
- **Feedback tab:** NPS, average, promoters / unhappy counts and every comment.

## 5. Partner schools
- **Schools tab:** add a school with a code and, optionally, an offer (one of your promo codes).
- **Each school gets:**
  - its own booking link (`/book-demo/rk?school=CODE`), with a "For families of …" banner and the offer applied automatically;
  - a **QR code** (PNG) for notices and WhatsApp groups;
  - a **school report link** (`/partner/<token>`): families interested, booked, attended and enrolled. Counts only, **never names**.
- **Tagging:** families are tagged with the school (booking and lead) and appear as the *school* channel in Ads & ROI.

## API (new)
| Method | Path | Who |
|---|---|---|
| POST | `/api/public/demo/manage/:token/enrol` | signed manage link (attended) |
| POST | `/api/public/demo/manage/:token/feedback` | signed manage link (attended) |
| GET | `/api/public/demo/:slug/partner/:code` | public |
| GET | `/api/public/demo/partner-report/:token` (+ `/qr.png`) | signed school link |
| GET/PUT | `/api/demo/enrol-plans[/:courseId]` · GET `/api/demo/enrolments` | crm:read / crm:manage + fee:manage |
| GET | `/api/demo/roi?month=YYYY-MM` · PUT `/api/demo/ad-spend` | crm:read / crm:manage |
| GET | `/api/demo/feedback` · PUT `/api/demo/review-link` | crm:read / crm:manage |
| GET/POST/PATCH | `/api/demo/partners` · GET `/api/demo/partners/:id/qr.png` | crm:read / crm:manage |
| GET | `/api/demo/slots/:id/roster` | crm:read |

Tests: `server/tests/phase26.test.ts` (10 tests).
