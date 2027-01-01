# Phase 63: 30 more features

Migration `071_phase63.sql` adds the new tables and columns. Nothing existing is renamed or dropped. The server code is in
`server/src/modules/p63/`; the tests are in `server/tests/phase63.test.ts`.

Three of the 30 already existed before this phase, so nothing new was built for them:

- **12** The parent app is the existing PWA. This phase adds a family summary tab to it.
- **21** Trainer substitution has existed since phase 61.
- **24** Staff training (LMS) already existed.

## What needs setting up on the server

| Feature | Needs | Without it |
|---|---|---|
| 1 SMS fallback | An MSG91 key per organization (saved encrypted in Engage → SMS fallback), a DLT-registered sender ID and template | Nothing is sent by SMS; WhatsApp works as before |
| 2 Comment auto-reply | `META_PAGE_TOKEN` for the Facebook page / Instagram account, and the comment webhook subscription | Comments are not read |
| 10 Google Meet links | `GOOGLE_SA_EMAIL`, `GOOGLE_SA_KEY`, `GOOGLE_IMPERSONATE` (a Workspace service account with domain-wide delegation) | The fixed meeting link typed in the settings is used, or the family is told they will get a phone call |
| 15 AI homework helper | `ANTHROPIC_API_KEY` | The helper tells the child to ask their trainer |
| 17 UPI QR | Razorpay keys (already used for fees) and the `qr_code.credited` webhook event switched on in Razorpay | The QR button says Razorpay is not set up |
| 23 Face attendance | `FACE_AWS_REGION`, `FACE_AWS_KEY_ID`, `FACE_AWS_SECRET` (Rekognition CompareFaces) | Every photo goes to HR to confirm before it counts |

## Where each feature is

**WhatsApp Engage**
- 1 SMS fallback: Engage → SMS fallback.
- 2 Comment replies: Engage → Comment replies.
- 3 Catalogue sync: Engage → WhatsApp catalogue.
- 4 Best send time: Engage → Best send time.
- 5 A/B tests: Engage → A/B tests.
- 6 "Call me" requests: Engage → "Call me" requests. They also come from the chat bot.
- 7 Quick replies with `{first_name}`, `{child}`, `{batch}`, `{fee_due}`, `{next_class}`: in the Team inbox. The values come from the contact's records, and the message is blocked if a value is missing.

**CRM**
- 8 Lead source return.
- 9 Referral wallet: under Finance.
- 10 Counselling booking. The public page is `/counsel/<org slug>`.
- 11 Duplicate learners. Merging moves every linked record to the kept learner and archives the other one. Nothing is deleted.

**Classroom**
- 13 Portfolio share page: parents switch it on in the family portal. The public page is `/kid/<token>`. It needs showcase consent, shows photos only with photo consent, and shows the child's first name only.
- 14 Skill levels: certificates are issued through the existing certificate system.
- 15 Homework helper: answers only from the child's own course material, with a daily limit. Parents can see every question.
- 16 Class recordings: Zoom recordings appear automatically, and links can be added by hand.

**Finance**
- 17 UPI QR: a single-use, fixed-amount Razorpay QR. It is marked paid only from the Razorpay webhook.
- 18 Discount approvals: someone other than the requester approves. The discount is applied on approval.
- 19 Cash-flow forecast: fees due times the real collection rate of the last 3 months, against average payroll and expenses. It is labelled as an estimate.
- 20 E-invoices: this builds the IRP JSON (v1.1) for you to upload on the e-invoice portal, and saves the IRN, acknowledgement and signed QR from the portal's response. **It does not file directly with a GSP.**

**Operations and HR**
- 22 Scan kits: USB or Bluetooth scanner, the phone camera (in browsers that have BarcodeDetector), or typing the code.
- 23 Face attendance: HRMS → Face attendance. The tablet page is `/kiosk/face` and uses an HR attendance-machine key plus the employee's PIN. Enrolling someone needs their written consent; removing their profile deletes the photo.
- 25 Branch audits: checklists with weighted items and required photos.

**Settings**
- 26 Home cards: My preferences. The dashboard shows the chosen cards. Each number comes from the server, and a card only shows if you have permission to see the list behind it.
- 27 Import wizard: maps any spreadsheet's columns, then goes through the normal learner or employee import checks and preview. **Fee dues are not imported by the wizard.**
- 28 Download all data: a ZIP of CSVs, one per table of the organization. Passwords, PINs, secret keys, tokens and uploaded file bytes are left out. The link expires after 7 days.
- 29 Hindi / Telugu for staff: My preferences → Language. The menu, page titles and home cards are translated; any text without a translation shows in English.
- 30 Status page: `/status` (public). The platform team posts notices under Platform → Status page notices.

## Honest limits

- Meta message statuses shown on Engage screens are the statuses Meta reports. The A/B winner and best send time use reads and clicks, and the screens label them as estimates.
- E-invoicing is a JSON upload plus IRN import, not direct GSP filing.
- Face matching needs AWS Rekognition. Without it, HR confirms each photo by eye.
- Staff Hindi/Telugu covers the menu, page titles and home cards. Text inside pages is still English.
