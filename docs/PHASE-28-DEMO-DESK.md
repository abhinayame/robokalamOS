# Phase 28: Trainer desk, calendars, WhatsApp journey, weekly summary, smart capacity

Migration `030_demo_desk.sql` is additive: three switches on the organization.

## 1. Trainer desk (`/demo/my`, menu: My demo sessions)
- **What trainers see:** with `demo:host`, a trainer sees **their own** demo sessions for the next two weeks. Days with bookings show each child's **first name and grade**; days nobody booked fold into one line.
- **Running a session:** **🎬 Run now / Open** opens workshop-day mode, where the trainer marks present or absent and adds interests, a note, the course and the robot photo.
  - It now uses `/api/demo/host/*`, which allows staff, or the trainer **who hosts that session**.
  - Trainers cannot cancel bookings or open the CRM.
- **Parent details:** names and phone numbers stay hidden from trainers unless the school switches on *"Show parents' names and phone numbers to the trainer"*.
- **Evening e-mail:** each trainer gets an e-mail after 6 pm with tomorrow's sessions and how many children are coming.
- **Booking alerts:** trainers already get in-app alerts when a seat on their session is booked or paid.

## 2. Demo sessions in the trainer's calendar
- The personal calendar link (Account → calendar) now also lists demo sessions the person runs, once someone has booked them. Each event reads like *"Demo: Build Your First Robot (3 children)"* and links to the run screen.
- An event drops out if every booking is cancelled.

## 3. WhatsApp journey (Booking page settings → WhatsApp journey)
- **Seven ready template texts:**
  - booking confirmed;
  - reminder the day before;
  - reminder **2 hours before with a Google Maps link** (new `{map_link}` token);
  - thank you and next step;
  - missed demo;
  - seat not paid;
  - feedback.
- **Setting it up:**
  1. Copy each text into an AiSensy **Utility** template and get it approved.
  2. Create an API campaign for it.
  3. Paste the campaign name in the OS.

  The OS registers the template and switches on a WhatsApp reminder rule for it (sent 8 am–9 pm). Saving again updates the rule; it never makes a second one.

## 4. Weekly owner summary
- Every **Monday after 9 am** (school time), the team inboxes get last week's numbers:
  - new families and enquiries;
  - booked, attended, missed and enrolled;
  - money in and this month's cost per enrolment;
  - top school and top referrer;
  - happy and unhappy feedback;
  - **families nobody has called**;
  - next week's sessions and bookings.
- The same numbers are on `/demo` → **This week**, with **E-mail it now**. It can be switched off.

## 5. Smart capacity
- `/demo` and `/demo/hours` → **Smart capacity** lists:
  - **busy hours** (≥80% full or with a waitlist, over the last 4 weeks and next 2) with a suggestion to add sessions;
  - sessions in the next 30 hours **nobody booked** (free the trainer);
  - **clashes** where a trainer's demo overlaps a class they teach.
- The slot generator now **skips** times when the trainer teaches a class, so recurring hours never create a clash.

## API (new)
| Method | Path | Who |
|---|---|---|
| GET | `/api/demo/host/sessions[?all=1]` | demo:host (own) / crm:read (all) |
| GET | `/api/demo/host/slots/:id/roster` | host of the slot or crm:read |
| POST | `/api/demo/host/bookings/:id/status` (attended / no_show) · PUT `…/plan` · POST `…/photo` | host of the slot or crm:manage |
| GET/PUT | `/api/demo/desk-settings` | crm:read / crm:manage |
| GET | `/api/demo/weekly-summary` · POST `/api/demo/weekly-summary/send` | crm:read / crm:manage |
| GET | `/api/demo/capacity` | crm:read |
| GET/POST | `/api/demo/whatsapp-journey` | crm:read / comms:manage |

Tests: `server/tests/phase28.test.ts` (7 tests).
