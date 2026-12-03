# Phase 35: Parents

Phase 35 gives every family a private **family page** and brings their requests to a new **Family desk** for staff.

## 1. Parent home (`/home/<signed link>`)
- **The link**
  - Each family gets a private link. No password is needed.
  - The link is signed with HMAC and expires after 45 days. An expired link shows "message us 'home' for a new one".
- **What the parent sees, per child**
  - the next classes, including booked make-up classes;
  - attendance for the last 30 days, with the recent classes;
  - fees due, with a **Pay online** button when Razorpay is connected;
  - the latest weekly note from the trainer;
  - report cards for the last 3 months, as PDFs;
  - leave requests and make-up classes;
  - showcase consent.
- **How families get the link**
  - Staff: Family desk → Family page links. Staff can copy the link or open WhatsApp with a ready message.
  - WhatsApp: the parent sends **"home"** or **"family page"** to the Parent help desk bot. The bot uses the new `home` action and a new menu item.
  - The monthly report card message also contains it.

## 2. Leave requests
- **Asking:** the parent picks the dates (up to 60 days at a time, starting at most a week ago) and can add a reason.
- **Rules:**
  - Overlapping requests are refused.
  - A parent can withdraw a request while it is still waiting.
- **Approving:**
  - Staff approve or decline in Family desk → Leave requests and are notified of each new request.
  - Approving marks the child's classes in those dates as **excused**, with the note "Leave: reason". Classes already marked present stay present.
  - **Auto-approve** is optional (Settings).

## 3. Make-up classes
- **What can be made up:** a class missed as absent or excused, within the window (default 30 days).
- **What is offered:** a seat in **another batch of the same course** in the next 3 weeks.
  - The batch capacity counts its current students plus make-ups already booked.
  - The child's own batches are not offered.
- **Limits:**
  - Each missed class can be made up once.
  - There is a monthly limit per child (default 2).
  - The parent can cancel up to 2 hours before the class.
- **For staff:**
  - Staff see every make-up and mark it **Came / Did not come / Cancel**.
  - "Came" adds "Made up" to the missed class.

## 4. Monthly report card on WhatsApp
- **New reminder kind `monthly_report`:** from the chosen day of the month (default the 3rd), each current family gets last month's report card.
  - The message includes a link to the PDF and to the family page.
  - Report cards use the existing Phase 19 report.
  - It goes out once per child per month, and only to children with activity that month.
- **Ready template:** `monthly_report_card` in Reminders → WhatsApp journey.
- **PDF link:** the PDF opens at `/api/public/report/<signed link>`.

## 5. Showcase (`/showcase/<school>`)
- **Consent:** parents agree per child on their family page. Taking consent back removes the child's projects at once.
- **Featuring:** staff (Portfolio review permission) feature published portfolio projects. Only projects of children whose families agreed can be featured.
- **The public page:** shows the photo or YouTube video, the title and the child's **first name only**, with a "Book a workshop" button.

## Database
Migration `037_parent_home.sql` adds:
- the tables `leave_requests` and `makeup_bookings`;
- make-up and leave settings on `organizations`;
- `learners.showcase_consent`;
- `portfolio_items.featured_at`;
- the `monthly_report` reminder kind.

## Tests
`server/tests/phase35.test.ts` covers:
- the family page (scoping, forged and expired links, the report PDF);
- leave (validation, overlap, approval marking classes excused, withdraw, auto-approve);
- make-up classes (same-course options, the limit, capacity, cancel, attended);
- the showcase (consent gate, first names only, withdrawal);
- the report card reminder preview;
- the WhatsApp "family page" bot.
