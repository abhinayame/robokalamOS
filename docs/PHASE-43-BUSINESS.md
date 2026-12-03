# Phase 43 — Business features: shop, payments, click-to-chat, forms, reports and developer access

**Where:** WhatsApp Engage has five new tabs:

| Tab | Address |
|---|---|
| 🛒 Shop | `/engage/shop` — sub-tabs Orders, Catalog, Online stores, Payments |
| 🔗 Links & QR | `/engage/links` |
| 📝 Forms | `/engage/forms` |
| 📈 Reports | `/engage/reports` |
| 🧩 Developers | `/engage/developers` (managers only) |

Each tab also has a menu entry under **WhatsApp Engage**.

Migration: `server/migrations/045_business.sql`. It only adds new tables and changes no existing table.

## Rules this phase follows

- **Prices come only from the catalog.** A price sent by a client, an API call or a WhatsApp cart is ignored.
- **An order is marked paid only when one of these confirms it:**
  - the payment provider's signed webhook (Razorpay);
  - a signed notice that is then re-read from the provider's API (Cashfree);
  - a provider API check when staff press **Check payment**;
  - a signed store webhook (Shopify, WooCommerce);
  - staff recording that cash on delivery was collected. This is audited and names the person.
- A payment smaller than the order total is not accepted. Repeated webhooks are handled once.
- Order messages go to the customer on WhatsApp only inside the 24-hour customer-service window. Outside it, use an approved template through a workflow on **An order is placed**.
- Clicks on click-to-chat links are counted by our own short link. They are **not** WhatsApp statuses, and a click does not mean a message was sent. The reports label every number with where it comes from.
- Secrets are stored only on the server and are encrypted at rest:
  - gateway keys;
  - store tokens;
  - webhook signing secrets;
  - Google service-account keys.
- API keys are stored only as a SHA-256 fingerprint. A key and a webhook signing secret are each shown once.

## Shop

### Catalog

- Products have a SKU, name, price, optional stock, description and image.
- Use the same SKU as the *content ID* in your Meta catalog so that WhatsApp carts match.
- Products can come from a connected store. A sync overwrites their name, price and stock.

### Orders

- **Sources:** the team, WhatsApp carts, the API, Shopify and WooCommerce.
- **Numbers:** `PREFIX-1001` and up.
- **Statuses:** awaiting payment, cash on delivery, paid, sent, cancelled, link expired.
- **Actions:**
  - check payment
  - send again (inside the 24 h window only)
  - cash collected
  - mark as sent
  - cancel — this cancels the provider link and returns the stock
- Every step is recorded in the order history.

### Payment links

- **Gateways:**
  - Razorpay (`/v1/payment_links`)
  - Cashfree (`/pg/links`, API version 2023-08-01, sandbox or live)
  - the server's own Razorpay account as a fallback
- Each organization connects its **own** gateway account, so money goes straight to it.
- **Webhook addresses** are shown in **Payments**:
  - `/api/webhooks/shop/:orgId/razorpay`
  - `/api/webhooks/shop/:orgId/cashfree`

### Cash on delivery

- Can be switched on, with an optional maximum order value.
- Error codes: `COD_OFF`, `COD_LIMIT`.

### WhatsApp carts

When a customer sends a cart from your Meta catalog (`type: order`):

1. An order is created at catalog prices.
2. The customer gets a payment link, or cash on delivery if that is the only option.
3. Unknown items are refused politely.

### Online stores

**Shopify:**
- Uses the GraphQL Admin API (`X-Shopify-Access-Token`, API version set by `SHOPIFY_API_VERSION`).
- Order webhooks are checked with HMAC.

**WooCommerce:**
- Uses REST `/wp-json/wc/v3` with a consumer key and secret.
- Order webhooks are checked with HMAC.

**For both:** store orders are recorded with the customer's phone, so they emit `order.created` and `order.paid` and can start WhatsApp workflows.

**Not built:** PayU. Razorpay and Cashfree are supported.

## Click-to-chat links, QR codes and website button

- Each link gets a short address `/w/:code`, which redirects to `wa.me/<number>?text=<ready message>`.
- **QR code:** a PNG you can download for printing. Scans are counted as *QR*.
- **Website button:** `<script src="…/w/:code/widget.js" async>`. You choose the colour, the side and an optional greeting. Clicks are counted as *widget*.
- Bots and link-preview crawlers are not counted.

## WhatsApp form answers

- Every finished bot **Form** step is saved and listed per form, with CSV export. The export guards against formula injection.
- It emits `form.submitted`, which can start a workflow.

## Reports

- **One report, built from our own records, with these sections:**
  - WhatsApp messages (statuses as reported by Meta)
  - contacts and consent
  - campaigns
  - automations
  - AI agents
  - orders and payments (only confirmed revenue)
  - click-to-chat links
- **Formats:** download as CSV, Excel (XLSX) or PDF.
- **Scheduled e-mails:**
  - sent at 08:00 in the organization's time zone;
  - weekly on Mondays, covering the past 7 days, or monthly on the 1st, covering the past month;
  - up to 10 recipients;
  - each e-mail has an HMAC-signed download link that works for 14 days and stops working if the schedule is switched off or deleted.

## Developers

### REST API

- **Address:** `/api/v1`, with `Authorization: Bearer rkos_live_…`.
- **Scopes:**
  - `contacts:read`
  - `contacts:write`
  - `messages:send`
  - `orders:read`
  - `orders:write`
  - `events:write`
- **Routes:**
  - `GET/POST /contacts`
  - `POST /messages/template` — approved templates only; opted-out numbers are refused
  - `GET/POST /orders`
  - `GET /orders/:number`
  - `POST /events` — emits `custom`, which starts workflows
- **Limits:**
  - each route is rate-limited;
  - an organization can have at most 20 active keys;
  - revoking a key takes effect immediately.

### Outgoing webhooks

- Chosen events are sent to your HTTPS endpoint:
  - every Engage workflow event;
  - `order.created`, `order.paid`, `form.submitted`.
- **Signing:** each request carries `X-Robokalam-Signature: t=<unix>,v1=hex(HMAC-SHA256(secret, "<t>.<body>"))`, plus the `X-Robokalam-Event` and `X-Robokalam-Delivery` headers.
- **Address checks:** private and internal addresses are refused (SSRF guard).
- **Retries:** after 1, 5, 30, 120 and 360 minutes. A delivery becomes *failed* after 6 attempts or on a 4xx answer that is not worth retrying.
- **Delivery log:** shows the payload, the answer and the timing, with **Retry now**.

### Google Sheets

- Each event appends a row (time, event, phone, details) using a service account. The token is fetched with an RS256 JWT, then the API call is `values:append`.
- Share the spreadsheet with the service account's e-mail address as an editor.

## Tests

`server/tests/phase43.test.ts` has 16 tests. They use fake Razorpay, Cashfree, Shopify, WooCommerce, Google and Meta servers, and cover:

- catalog and permissions
- missing gateway
- price tampering
- Razorpay webhook: bad signature, forged, short amount and duplicate
- API check
- cancel with stock restore
- cash on delivery: limits and collection
- Cashfree: signed notice and API confirmation
- WhatsApp cart
- organization isolation
- Shopify and WooCommerce sync and signed order webhooks
- links, QR codes, widget and click counting
- form answers and CSV
- reports in all three formats and the schedule maths and links
- API keys and scopes
- webhook signing, retries, dead-lettering, the log and the SSRF guard
- Google Sheets

`hardening.test.ts` now lists the new public endpoints and gives the reason each one is open:

- `/api/v1` — checked by API key
- the report link — HMAC
- the payment and store webhooks — HMAC
