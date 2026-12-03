# Phase 31: No-code WhatsApp bots and the team inbox

Migration `033_bots.sql` is additive. It adds four tables:
- `wa_flows`: the bots.
- `wa_flow_sessions`: where each person is inside a bot.
- `wa_contacts`: everyone who wrote, with first seen, last message, unread count and bot pause.
- `wa_conversation`: both sides of every chat.

## The drag-and-drop canvas (Phase 31b)
- **🎨 Canvas** is the default view of a bot, built on React Flow:
  - Every step is a card on a dotted canvas, with a ▶ Start badge on the first one.
  - Each button or list option has its own dot on the right; drag from it to the step it should lead to. Message, question and action steps have a **Then** dot.
  - Drag a step type from the palette on the left onto the canvas, or click it to add it in the middle.
  - Click a line and press Delete to unlink it. Selecting a step and pressing Delete removes it.
  - **✨ Tidy up** lays the steps out again, left to right.
- **Side panel:** clicking a step opens its fields there (text, options, question type, action, **Make this the start**, Duplicate, Delete). With nothing selected, the panel shows the 📱 phone simulator.
- **Navigation:** zoom controls and a mini-map.
- **Saving:** each step's position is saved with the bot (optional `pos` on every step). Bots without positions are laid out automatically.
- **☰ List** is still available as the simpler list view.

## The bot builder (`/bots`, menu: WhatsApp bots)
- **Triggers:**
  - **keywords**: whole message, or "anywhere in the message";
  - **first message ever** from a number;
  - **Click-to-WhatsApp ad**;
  - **fallback**: when nothing else answered.

  A **priority** decides between two matching bots.
- **Steps**, top to bottom (the first step runs first):

  | Step | What it does |
  |---|---|
  | 💬 Message | Sends text, then goes on |
  | 🔘 Buttons | Up to 3 reply buttons (WhatsApp limit, 20 characters each), each going to a step |
  | 📋 List | Up to 10 options (24 characters), each going to a step |
  | ❓ Question | Asks and saves the answer as a variable. It checks the answer type: text, name, grade 1–12, number or e-mail, and asks again if it doesn't fit |
  | ⚡ Action | **Start workshop booking** (the WhatsApp booking from Phase 29), **Save enquiry in the CRM** (child_name, grade, interest, email; other answers go in the notes), or **Hand over to the team** |
  | 🏁 End | Optional goodbye |

- **Variables in messages:** `{name}` (WhatsApp profile first name), `{org}`, any saved answer such as `{child_name}`, and `{<step>_choice}` for the option picked.
- **Answering buttons and lists:** people can tap, type the option, or type its number ("2"). After 3 wrong answers the bot hands over to a person.
- **Saving:** the builder checks every "goes to" points at a real step and enforces WhatsApp's limits.
- **Switching on:** a bot can't be switched on while it still contains `[Edit: …]`.
- **📱 Try it:** a phone simulator runs the unsaved bot. Nothing is sent, and actions are only described.

## Templates (copied switched off)
| Template | Trigger | What it does |
|---|---|---|
| 👋 Welcome menu | hi, hello, menu… | Buttons: Book a workshop / Courses & fees (list of answers) / Talk to us |
| 📝 Course enquiry | course, admission, enquiry… (anywhere) | Child name → grade → interest → call time → saved in the CRM → thank-you |
| ❓ Fees, timings and location | fees, timings, location… (anywhere) | Topic list with answers to fill in, then book or talk to us |
| 🙋 Talk to a person | agent, human, call me… (anywhere) | Hands over: bots pause for 24 hours for that number and the team gets an e-mail |
| 📣 Welcome from a WhatsApp ad | Click-to-WhatsApp ad | Short welcome, then straight into booking |
| 🤷 When no bot understands | Fallback | Offers the main choices |

## How a message is handled
1. **STOP / START opt-outs** run first.
2. **Confirm / can't-come taps** (Phase 29) are next.
3. **Logging:** the message is logged for the inbox. If the team has taken over the chat (paused), no bot answers.
4. **Booking in progress:** a parent in the middle of the WhatsApp booking keeps booking.
5. **Bots:** an open bot conversation continues. A keyword that starts another bot (e.g. "menu") restarts from that bot.
6. **Old greeting:** the Phase 29 "Hi/Book" booking menu runs, if it's on and no bot matched.
7. **AI answers** (Phase 29), if switched on.
8. **The fallback bot.**

## The WhatsApp inbox (`/bots/inbox`)
- **What it shows:** every chat from the last 30 days, with unread counts, a "🙋 Team" marker when a person has taken over, and whether the 24-hour window is open. The thread shows both sides, including which bot or which team member replied.
- **Replying:** **Reply** needs `crm:manage` and works only within 24 hours of the person's last message (WhatsApp's rule). A team reply pauses the bots for 24 hours.
- **Pausing:** **Pause bots 24h** and **Resume bots** control the bots for that chat.

## Permissions
- **Bot builder:** reading needs `comms:manage` or `crm:read`; creating, editing and switching on need `comms:manage`.
- **Inbox:** reading needs `crm:read`; replying and pausing need `crm:manage`.

## WhatsApp rules
- **No template approval needed for bots:** they reply inside the 24-hour customer-service window that opens when someone messages you. Plain text, reply buttons and lists don't need Meta approval.
- **Templates are still needed** only for messages you start, such as reminders and campaigns.
- **Cloud API only:** bots need `WHATSAPP_PROVIDER=meta` with the Meta keys, and the webhook subscribed to **messages**.

## Tests
`tests/phase31.test.ts` covers:
- all templates are valid;
- menus by tap, text and number; asking again; hand-over when stuck;
- question checks and saved variables;
- broken bots are rejected;
- the template copy, the `[Edit:]` guard and permissions;
- the simulator;
- the course-enquiry bot end to end, saving a CRM lead;
- hand-over → pause → inbox → team reply → resume;
- the fallback bot;
- STOP still opting out;
- a booking step handing over to the workshop booking.
