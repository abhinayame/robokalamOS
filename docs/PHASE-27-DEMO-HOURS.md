# Phase 27: Paid demos by default, and recurring demo hours

Migration `029_demo_availability.sql` is additive. Slots made by hand and the slot API behave as before.

## Demos are charged by default
- The school has a **default demo fee**, set to **₹299** to start (`/demo/hours` → Default demo fee; 0 = free by default).
- New demo hours and the "New workshop slot" form start with this fee. Any session can still be made free.
- The slot API still treats a slot without a `price` as free, so existing integrations don't change.

## Recurring demo hours (`/demo/hours`, menu: CRM → Demo hours)
- **A rule** sets:
  - the days (any of Sun–Sat, with shortcuts for every day, Mon–Sat and weekends);
  - the **from/to time** in the school's time zone;
  - the session length and an optional gap between sessions;
  - seats per session, the fee, grades, place or online link, and the teacher;
  - how far ahead to open slots (3–60 days), an optional stop date, and **days off** (holidays, leave).

  A live preview shows the session times each day.
- **Slot generation:**
  - The system opens those sessions as bookable slots and keeps them topped up. The 1-minute worker checks every 30 minutes, and saving a rule opens its slots at once.
  - A session that starts within the hour is not opened.
  - A teacher is **never double-booked**: a time that overlaps another of their sessions is skipped.
- **Changing or switching off hours** re-makes only the future sessions **nobody booked or is waiting for**. Booked sessions stay exactly as they are.
- **Teachers** get a new permission, `demo:host`:
  - They can add and change **their own** hours and nothing else.
  - The CRM stays closed to them.
  - Admins set hours for anyone, or for "anyone (the centre)".

## Booking page
When there are more than 8 sessions, parents pick a **day** (a scrolling strip showing how many times each day has) and then a **time** (a grid with seats left). With few sessions, the ticket list stays as before.

## API
| Method | Path | Who |
|---|---|---|
| GET | `/api/demo/availability` | crm:read (all) or demo:host (own) |
| POST · PUT `/:id` · DELETE `/:id` | `/api/demo/availability` | crm:manage (any) or demo:host (own only) |
| POST | `/api/demo/availability/preview` | crm:read or demo:host |
| PUT | `/api/demo/default-price` | crm:manage |

Tests: `server/tests/phase27.test.ts` (7 tests).
