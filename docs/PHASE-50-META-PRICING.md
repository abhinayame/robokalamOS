# Phase 50: WhatsApp prices from Meta's rate card

Engage → Campaigns → **Rate card** now reads Meta's own published prices. Nobody types prices into the app, and no prices are built into the code.

## How it works

Meta has no pricing API. It publishes its per-message prices on its WhatsApp pricing page
(`META_PRICING_URL`, default `https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing`):

- one rate card per billing currency. It is an Excel file, even when the link says "CSV".
- the table of which country calling codes belong to which pricing market. A market is a named country, a "Rest of …" region, or Other.

**Update from Meta now** (and once a day, automatically):

1. Reads the pricing page and finds the `<currency> list rates` link (the card in force now).
2. Also finds any `<currency> rates effective <date>` link (a card Meta has announced for a future date).
3. Downloads both files and reads the **List rates** sheet: marketing, utility and authentication, per market.
4. Reads the country table, with area codes where Meta lists them (for example Jamaica is +1 876 and +1 658).
5. Saves one rate per country and category with Meta's own "effective" date. The announced card is saved too, and estimates use it automatically from its date.
6. Works out a person's country from Meta's calling-code table. Kazakhstan and Russia share +7; numbers starting +76 or +77 are Kazakhstan.

Downloads are https only. They come only from the pricing page's host, `facebook.com` or `*.fbcdn.net`, are size-capped, and the private-network address check applies.

**If Meta changes its page** and it can't be read, the update fails with a clear message. The rates already saved stay in use, the error is shown on the Rate card tab, and people can still add a rate by hand.

## On screen

- **Rate card tab:**
  - Which Meta rate card is in use and the date it took effect, any announced change, and when Meta was last checked.
  - The currency choice, **Update from Meta now**, and the "check every day" switch.
  - A cost calculator: people × the country's rate for the template category.
  - Rates searchable by country, each marked as **Meta** or **typed in**.
- **Rates typed in by hand** (for a price agreed separately with Meta, or a provider's price) still work. One that is newer than Meta's is used instead of Meta's, and the tab points it out. Updating from Meta never deletes it.
- **Campaign list, review step and report:** a note says which rate card the estimate uses, and links to Meta's current WhatsApp pricing page.

## What estimates are, and are not

- **Charged messages only.** Meta charges only for delivered template messages and bills the business directly. Estimates are list rate × people.
- **Volume tiers are not applied.** Meta lowers utility and authentication rates only at very high monthly volumes (for India, utility tiers start after 25 million a month).
- **Not covered:** free entry-point windows and service messages.

## Data

Migration `056_meta_pricing.sql` adds:

- `wa_pricing_markets`: country → calling-code prefixes → Meta market.
- `wa_rate_sources`: per organization, the currency, the auto-update switch, and the last result.
- `wa_rate_cards.source`: `manual` or `meta`.

**Production:** the server needs outbound HTTPS to `developers.facebook.com` and `*.fbcdn.net`. The daily check also reads the card for the first time, in INR, for organizations that have a WhatsApp number connected; the currency can be changed on the tab.

## API

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/api/engage/pricing` | engage:read | Page link, source status, countries, hand-typed rates that override Meta's |
| POST | `/api/engage/pricing/sync` | engage:manage | `{currency}`: read Meta's rate card now |
| PUT | `/api/engage/pricing/settings` | engage:manage | `{auto_update}` |
| GET | `/api/engage/pricing/calc?country=IN&category=MARKETING&people=1000` | engage:read | Today's rate × people |

## Rates read on 11 Dec 2026 (INR card, in force from 1 Oct 2026)

India: marketing ₹0.8631, utility ₹0.115, authentication ₹0.115 per delivered message. Meta's INR card for 1 Jan 2027 keeps India unchanged and raises other markets.

Tests: `server/tests/phase50.test.ts`. It uses a local stand-in laid out like Meta's page and files, plus `tests/fixtures/meta-inr-*.xlsx`.
