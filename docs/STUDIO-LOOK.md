# Studio look (WhatsApp Engage only)

A calm, premium look in a light green for the WhatsApp Engage section only: every page under `/engage`, `/bots` and `/workshops`.
The menu, the home dashboard, HRMS and every other section keep their earlier colours and icons, including the coloured menu sections.

## What changed inside Engage
- Soft canvas, white cards with a faint light-green glow, small uppercase labels over big numbers.
- Flat light-green buttons (`#1FA25A`) and underlined tabs; the module bar's open tab is underlined in green.
- Team inbox, bots and broadcasts use the same colours, and the inbox header uses line icons.

## WhatsApp Engage dashboard (`/engage`)
Every figure comes from the database; nothing is estimated unless it is labelled.
- A hero card shows contacts, conversations, messages received and messages read, with **New campaign** and **Open team inbox** buttons.
- Tiles show the read rate and payments received. Chips show new leads, WhatsApp chats in the last 24 hours, and active flows (chatbots plus workflows).
- **Track campaign analytics** shows the latest WhatsApp campaign started in the range, with a donut of its read share.
- **Messages per day** is a smooth area chart. Quiet days show as zero.
- The number card shows the verified name, phone, wa.me link, Meta quality rating, live status and messaging limit.
- Two more cards: subscribed and opted-out counts with a **Broadcast** button, and automations running.

The server's `/api/engage/overview` response gained `chats_24h`, `automations.workflows`, `numbers[].verified_name` and `latest_campaign`.

## Campaign report (`/engage/campaigns/:id`)
- A status strip across the top shows the percentage and count for Overview, Sent, Delivered, Read, Clicked, Replied and Failed. Clicked and Replied are marked **EST.** (estimates). Choosing Read, Clicked or Failed filters the people list below.
- The message preview appears as a chat bubble. A details card shows name, sent on, estimated cost and duration, with a donut for the chosen status.
- **Sent per hour** is a smooth area chart.

## Files
- `web/src/studio.css`: the look. Every rule is scoped under `.content.engage`, so nothing outside Engage changes.
- `web/src/components/studio.tsx`: Donut, AreaChart (drawn at its real width), QualityBars, Kicker.
- Tests: `server/tests/engage-studio.test.ts`, plus extra checks in `phase38.test.ts`.
