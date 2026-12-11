# School outreach kit: one-day robotics workshop and EDUEVE

Ready-made WhatsApp templates and bots for inviting principals and school heads to a one-day School Robotics Workshop and to the EDUEVE Festival of Education through Innovation. The wording is taken from the Robokalam profile, the school workshop proposal and the EDUEVE letter.

## Templates (Engage → Templates → Example gallery → Schools)

| Template | Category | When |
|---|---|---|
| `school_workshop_invite` | Marketing | First message to a principal. Photo header: upload your workshop poster. Buttons: Interested · Send workshop details · Not now |
| `school_workshop_followup` | Marketing | A few days later, to those who read but did not reply (campaign report → Follow up → "Read but did not reply") |
| `edueve_school_invite` | Marketing | Inviting schools and colleges to EDUEVE (date and venue are filled in when sending) |
| `school_workshop_confirmed` | Utility | After the school agrees a date |
| `school_workshop_reminder` | Utility | The day before the workshop |
| `school_workshop_thanks` | Utility | The day after the workshop |

Fees, dates and venues are never written into the templates: they are `{{n}}` values or are answered by the bot, so nothing old (the 2016 fee or the 2023 date) is sent by mistake.

## Bots (WhatsApp bots → Use this template)

- **School workshop: principals and school heads**: starts when a school taps "Interested", "Send workshop details", "Yes, tell me more" or "Volunteer details", or types "school workshop" or "EDUEVE". Menu: what students learn, plan for the day, certificates and benefits, fee, what the school provides, EDUEVE, and **Book for my school**: a form (school, name, role, city, number of students, classes, preferred date). Then the chat is handed to your team (alert + assignment), and the answers are in the chat and in Engage → Form answers.
- **School workshop: "Not now"**: a polite reply to the "Not now" button.

Before switching the main bot on, replace each `[Edit: …]` (fee, timings, national round, travel and stay, EDUEVE date and venue). The bot cannot be switched on while one is left.

## Running the campaign

1. Submit the templates to Meta (Use this → add the poster → Submit to Meta) and wait for approval.
2. Add the schools as contacts with a label such as `schools-2027` and record their opt-in (for example, they gave their WhatsApp number to receive the proposal).
3. Switch on both bots.
4. Campaigns → New campaign → audience "label has schools-2027" → template `school_workshop_invite` with the principal's name and school name.
5. Later: the report's **Follow up** buttons send `school_workshop_followup` to those who did not reply.

Principals must have agreed to receive WhatsApp messages from you; Meta requires an opt-in for marketing templates.
