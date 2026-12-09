# Phase 46: class log, school grades, file storage, sign-in cache and plan payment reminders

Five additions. Migrations: `server/migrations/049_file_storage.sql`, `050_learner_grades.sql`, `051_class_log.sql` and `052_saas_dunning.sql`. They only add tables and columns. The one existing value that changes is a learner's school grade: `050` fills it in from the family's latest demo booking, and only where it is empty. No role or permission is added, changed or removed; the new screens use permissions that already exist.

**Where:**

| Feature | Page | Who |
|---|---|---|
| Class log | Classroom → **Attendance** tab → **Log class** on each class | batch teachers and staff who manage the batch |
| Course syllabus | Settings → Catalog → Courses → **Syllabus** | `catalog:manage` |
| Syllabus progress | Learners → **Syllabus progress** (`/syllabus-progress`) | `learner:read` |
| Class log per child | Learner → **Class log** tab | `learner:read` |
| What was taught (families) | Family home → **What was taught** card | families, through their home link |
| School grades | Learners → **School grades** (`/school-grades`) | `learner:read`; move-up and settings need `learner:update` |
| Grade on a learner | Learner form, learner list filter, Learner → Overview | as before for learners |
| Grade range on a course | Settings → Catalog → Courses | `catalog:manage` |
| File storage | server settings plus `npm run storage:move` | whoever runs the server |
| Sign-in cache, storage | Platform → Health | super admin |
| Plan payment reminders | sent automatically | organisation owners and admins |

## 1 Class log

**Syllabus.** Each course can have an ordered list of topics. Editing the list keeps the topics that stay, so past class logs still point at them. A removed topic is hidden, not deleted.

**Logging a class.** After a class has happened, the teacher ticks the topics covered and can add:
- a note for families;
- a note for staff only (families never see it);
- one class photo.

Logging is refused for a future class (`NOT_YET`) and a cancelled class (`SESSION_CANCELLED`). The photo must be an image that has finished uploading.

**What you missed.** Once a class is logged, **Tell absent families** sends each absent child's family a short message: what was taught, and a link to book a make-up when the course has one coming up. It goes by WhatsApp only while the family is inside WhatsApp's 24-hour reply window (a normal reply, not a template, so no extra Meta charge). Otherwise it goes by e-mail. Only messages that were actually handed to WhatsApp or the mail server are recorded. A child gets this message at most once per class.

**Cover teacher view.** The coverage panel on the Attendance tab shows:
- how many classes were held, how many were logged and how many were not;
- topics covered out of the total;
- the next topic;
- the last few logs with their staff notes.

A teacher covering a class sees where the batch got to.

**Behind-syllabus alerts.** A batch counts as behind when it is 2 or more topics behind where it should be after the classes held so far. Classes that were held but not logged are counted separately, so a batch is not called behind only because nobody logged it. Once a week, the teachers of each batch that is behind get a notification that links to the batch's Attendance tab.

**Families.** The family home shows the latest classes for each child: the topics, the family note and the photo. The photo is served through the family's own home link, and only for a class their child's batch had.

## 2 School grade on every learner

**The grade itself.** Every learner has a school grade, from LKG to 12. For each grade, the system records the date it applied from and where it came from (staff, demo booking or move-up).

**Backfill.** Migration `050` fills empty grades from the family's latest demo booking. For each school year that has started since the booking, the grade goes up by one. The backfill never overwrites a grade that is already set.

**Yearly move-up.** On **School grades** you choose the month your school year starts (June by default). The page shows how many children are due to move up. **Preview** lists every change. **Move up** then moves those children up by one grade, all in one step, and can be done only once per school year (`ALREADY_PROMOTED`).

**Undo** reverses a move-up. It only touches children who still have the grade that move-up gave them; anyone edited since then is left as they are. Archived and deleted learners, and learners already in grade 12, are not moved.

**Where the grade is used:**
- the learner list filters (grade from, grade to, no grade);
- a course's grade range, which drives the **Suggested courses** list on Learner → Overview;
- competition and event sign-up: staff cannot register a child outside the event's grade range;
- campaign and bot audiences, which use the learner's grade first and the demo booking's grade only when the learner has none.

## 3 File storage in an S3-compatible bucket

When these settings are present, new files go to the bucket. When they are absent, files stay in the database exactly as before.

```
STORAGE_S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com   # or https://s3.ap-south-1.amazonaws.com
STORAGE_S3_BUCKET=robokalam-files
STORAGE_S3_REGION=auto                 # the AWS region for AWS S3
STORAGE_S3_ACCESS_KEY_ID=...
STORAGE_S3_SECRET_ACCESS_KEY=...
STORAGE_S3_PATH_STYLE=true
VIDEO_MAX_MB=200
```

**Keeping files private.** Keep the bucket private, with no public access. Every read goes through the server's permission checks. Videos play from a signed link that works for 10 minutes. The keys stay on the server and are never sent to the browser.

**Robot videos.** Learners and teachers can add MP4, MOV or WebM videos to classwork and portfolios.
- The browser uploads the video straight to the bucket through a signed link that works for 30 minutes and only for that one file.
- The server then checks the size and the file's first bytes before the video can be opened.
- Uploads that were never finished are removed by the daily clean-up.

For browser uploads, the bucket needs a CORS rule:

```json
[{ "AllowedOrigins": ["<your APP_URL, e.g. https://app.example.com>"], "AllowedMethods": ["PUT", "GET"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 }]
```

**Moving existing files.** Moving files to the bucket is safe to stop and run again.

```bash
npm run storage:move -- --status
```

```bash
npm run storage:move -- --dry-run
```

```bash
npm run storage:move
```

On production, use `npm run storage:move:prod`. The move copies each file, reads the copy back and compares its SHA-256 checksum. It clears the database copy only when the checksums match. `--max=500` limits how many files are moved in one run.

**Backups.** Once files are in the bucket, the database backup no longer contains them. Turn on **versioning** for the bucket (or use the provider's own backup) so a deleted or overwritten file can be recovered. The daily clean-up removes bucket copies of files that were deleted long ago.

## 4 Sign-in cache

Each request used to check the session and user in the database. Now the result is kept in memory for a few seconds (`AUTH_CACHE_SECONDS`, default 10, maximum 60, 0 turns it off). The cache is cleared at once when any of these happens:
- someone signs out;
- a password is changed or reset;
- a user is edited or their roles change;
- an organisation is suspended;
- a parent is unlinked from a learner.

When a super admin switches organisation, the result is never cached.

With more than one server, a different server can keep its copy until the few seconds are up. Platform → Health shows the cache's hit rate.

## 5 Reminder e-mails for failed plan payments

These e-mails act only on the subscription status that Razorpay reports: a failed charge (`pending`) or a stopped subscription (`halted`). They go to the organisation's billing e-mail and its owners and admins:
1. on the day a charge fails;
2. after 3 days, as a reminder;
3. when Razorpay stops the subscription;
4. after 7 days, as a final notice;
5. when a payment goes through again.

Each e-mail is sent once per episode and recorded in the plan history. Nothing here marks a payment as made or changes the plan; that still happens only when Razorpay confirms it.

## Tests

`server/tests/phase46.test.ts` has 21 tests: storage with a local S3 stand-in, grades and move-up and undo, class log and missed-class messages and alerts, cache invalidation, and the order of the reminder e-mails. The full server suite passes, with 626 tests.
