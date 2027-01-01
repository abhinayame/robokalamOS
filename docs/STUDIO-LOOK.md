# Studio look (signed-in app)

A calmer, more premium look for every signed-in screen, led by WhatsApp Engage. Public pages and the login screen are unchanged.

## What changed
- **Menu rail:** deep teal with white line icons. The open page shows as a white pill. Collapsed, it is an icon rail with a short label under each icon.
- **Canvas and cards:** soft grey background, white cards with rounded corners and a faint mint glow in the corner.
- **Type:** small uppercase labels over big numbers. Page titles are plain and large, with no coloured stripes or boxes.
- **Buttons:** flat, solid dark-teal primary buttons and teal-outlined secondary buttons. Main calls to action use capitals.
- **Tabs and tables:** underlined tabs instead of pills. Table headings are quiet and uppercase, with airy rows.
- **Module accents stay:** HRMS keeps its red, Engage uses green and teal, and the home dashboard banner now uses the rail's teal.
- **Older screens** (Team inbox, bots, broadcasts, drips and others) use the same colours and type, and the inbox header uses line icons instead of emoji.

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
- `web/src/studio.css`: the look. It is scoped under `.app` and loaded last.
- `web/src/components/studio.tsx`: Donut, AreaChart (drawn at its real width), QualityBars, Kicker.
- Tests: `server/tests/engage-studio.test.ts`, plus extra checks in `phase38.test.ts`.
