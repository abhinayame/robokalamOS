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
| File storage (Cloudflare R2) | server settings, **Platform → Health → Check storage**, `npm run storage:move` | super admin / whoever runs the server |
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

## 3 File storage in Cloudflare R2

The storage works with Cloudflare R2, and with any other S3-compatible bucket. When the settings below are present, new files go to the bucket. When they are absent, files stay in the database exactly as before.

**Settings for Cloudflare R2** (in `server/.env`):

```
STORAGE_R2_ACCOUNT_ID=<32-character account ID>    # builds https://<id>.r2.cloudflarestorage.com
STORAGE_R2_JURISDICTION=default                    # eu or fedramp only if the bucket was created in that jurisdiction
STORAGE_S3_BUCKET=robokalam-files
STORAGE_S3_ACCESS_KEY_ID=<R2 token Access Key ID>
STORAGE_S3_SECRET_ACCESS_KEY=<R2 token Secret Access Key>
VIDEO_MAX_MB=200
APP_URL=https://<your app address>                 # used by the CORS check
```

You can leave `STORAGE_S3_REGION` (`auto`) and `STORAGE_S3_PATH_STYLE` (`true`) as they are. If you set `STORAGE_S3_ENDPOINT` instead of the account ID, the address Cloudflare shows (which has the bucket name on the end) also works. For another provider, set `STORAGE_S3_ENDPOINT` and `STORAGE_S3_REGION` to that provider's values.

**Step-by-step setup in the Cloudflare account**

1. **Turn on R2.** Go to Cloudflare dashboard → **R2 Object Storage**. If asked, add a payment method; the free allowance covers 10 GB of storage.
2. **Create the bucket.** Click **Create bucket** and name it `robokalam-files`. Set the location hint to **Asia-Pacific (APAC)**. Leave the jurisdiction at **Automatic** unless you need EU or FedRAMP. Keep the **Standard** storage class.
3. **Keep the bucket private.** In the bucket's **Settings**, leave the **Public Development URL** (r2.dev) **disabled**, and do not connect a custom domain. Every file is opened through the app's permission checks or a short-lived signed link.
4. **Add the CORS rule.** In the bucket's **Settings → CORS Policy**, click **Add CORS policy** and paste this, with your app's address (exactly as in the browser, no trailing slash):

   ```json
   [
     {
       "AllowedOrigins": ["https://<your app address>"],
       "AllowedMethods": ["GET", "PUT"],
       "AllowedHeaders": ["content-type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
5. **Create an API token for the bucket only.** Go to **R2 Object Storage** → **Manage R2 API Tokens** (or **API Tokens** under Account details) → **Create API token**. Set:
   - **Permissions:** Object Read & Write;
   - **Specify bucket(s):** only `robokalam-files`;
   - **TTL:** Forever (or a date you will remember to renew).

   Then copy the **Access Key ID** and **Secret Access Key**. The secret is shown only once. Do not use the "Token value" or your Global API key.
6. **Copy the account ID.** It appears on the R2 overview page (Account details) and in the S3 API address `https://<account id>.r2.cloudflarestorage.com`.
7. **Clean up unfinished uploads.** In the bucket's **Settings → Object lifecycle rules**, the default rule that aborts unfinished multipart uploads after 7 days can stay. Do **not** add a rule that deletes objects: the app removes files itself.

**Then on the server**
1. Put the values above in `server/.env` and restart.
2. Run `npm run storage:check:prod`, or go to **Platform → Health → Check storage**. The check writes, reads and deletes one small test file, tries the signed links, and asks the bucket whether uploads from `APP_URL` are allowed. Each failed step says what to fix.
3. Copy the existing files. On Hostinger's Node.js apps (settings only in hPanel), press **Move files to the bucket** on Platform → Health; it moves up to 200 files per press, so press again until none are left. With a terminal that has the settings (VPS), you can use `npm run storage:move:prod` instead (see below).

**Keeping files private.** Every read goes through the server's permission checks. Videos play from a signed link that works for 10 minutes. The keys stay on the server and are never sent to the browser.

**Robot videos.** Learners and teachers can add MP4, MOV or WebM videos to classwork and portfolios.
- The browser uploads the video straight to the bucket through a signed link that works for 30 minutes and only for that one file.
- The server then checks the size and the file's first bytes before the video can be opened.
- Uploads that were never finished are removed by the daily clean-up.

**Moving existing files.** The **Move files to the bucket** button on Platform → Health and the command below do the same checked copy. Both are safe to stop and run again.

```bash
npm run storage:move -- --status
```

```bash
npm run storage:move -- --dry-run
```

```bash
npm run storage:move
```

On production, use the `:prod` versions. The move copies each file, reads the copy back and compares its SHA-256 checksum. It clears the database copy only when the checksums match. `--max=500` limits how many files are moved in one run.

**Backups.** Once files are in the bucket, the database backup no longer contains them. R2 has no object versioning, so the app protects files in other ways:
- every file gets its own new random name and is never overwritten;
- a deleted file stays in the bucket for 30 days before the daily clean-up removes it;
- the bucket-only token cannot delete the bucket itself.

For a copy outside R2, schedule `rclone sync r2:robokalam-files <backup destination>` (for example weekly, with a read-only R2 token).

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

## Later additions

**Photos are shrunk on the phone before upload.** A JPEG, PNG or WebP over 1 MB, or wider or taller than 2048 px, is redrawn in the browser at most 2048 px on its longest side. JPEG stays JPEG; PNG and WebP become WebP, which keeps transparency. The phone's rotation is applied first. Redrawing also drops the hidden photo data (EXIF), including GPS location. GIFs and PDFs are left alone, and if anything goes wrong, or the result isn't smaller, the original is uploaded. A 10 MB phone photo typically becomes about 1–1.5 MB. This covers every upload that goes through the app's file picker (classwork, portfolio photos, class log photos). See `web/src/media.ts`.

**iPhone videos.** iPhones record in HEVC ("High Efficiency") by default. These play on Apple devices but not in Firefox, nor in Chrome on many Android phones and Windows PCs.
- Before upload, the portfolio form spots HEVC videos and asks whether to upload anyway. It also explains the fix: iPhone Settings → Camera → Formats → **Most Compatible**.
- When a browser can't play a video, the project shows "This video can't play in this browser" with a **Download the video** button, instead of a black box.
- Videos are not converted, since that would need a paid service.

**Security updates.** `npm audit` reports 0 vulnerabilities. Vite was updated to 8.4.2, and the signature library used by the Anthropic SDK (`standardwebhooks`) to 1.4.2. Only `package-lock.json` changed.
