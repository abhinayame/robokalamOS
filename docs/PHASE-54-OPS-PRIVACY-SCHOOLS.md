# Phase 54: Backups, children's data, workshop certificates, school contracts, kits, trainers, alerts

Eight features built on top of what exists. No module was replaced; the new tables are in migration `060_ops_privacy_schools.sql`.

| # | Feature | Where |
|---|---|---|
| 1 | Daily database backup you can restore | Platform → Health → *Database backup* (super admin) |
| 2 | Children's data (India's DPDP Act) | Settings → *Children's data*; parents: their dashboard |
| 3 | Real certificates for workshop students | School workshops → 🎓 Students |
| 4 | Certificate → WhatsApp → enquiry | Verify page button, Workshops → *Certificates and parents* |
| 5 | Yearly school contracts: GST, pay links, invoices to raise, renewals | Operations → School programmes |
| 6 | Robot kits at workshops | School workshops → 📦 Kits |
| 7 | Trainer schedule and workshop pay | Workshops → *Trainers away*; Teacher pay; *My school workshops* for trainers |
| 8 | Alerts for organization admins | Settings → *Alerts* |

## 1. Database backups

- Every day after the chosen hour (India time, default 2:00) the server writes a full backup of the database. It is **gzip + AES-256-GCM encrypted** with `BACKUP_PASSPHRASE` (12+ characters). Without the passphrase the backup is refused, never written in plain text, because it holds children's personal data.
- When a file storage bucket is set up (Phase 50), a copy goes to `_backups/` in the bucket and its size is checked.
- Each backup is **read back in full** (decrypted, every table counted) before it is marked good. The screen shows "✔ read back in full" or the reason it failed.
- Old backups are removed after *keep days* (default 30). The newest good backup is never removed.
- Platform health and the platform alerts warn when there has been no good backup for over 26 hours, when the last one failed, or when it could not be read back.

Server settings (hPanel → Environment):

| Variable | Meaning |
|---|---|
| `BACKUP_PASSPHRASE` | Required. Keep a copy somewhere safe: without it no backup can be restored. |
| `BACKUP_DIR` | Folder for backups on the server (default `~/robokalam-backups`, outside the web root). |
| `BACKUP_WORKER` | `false` turns off the daily run on this server (for a second server). |

**Restoring is never a button.** Use the restore script:

```bash
node dist/scripts/restore.js FILE --verify-only
```

The safe drill restores into an empty database. Point `DATABASE_URL` at a new database first, then:

```bash
node dist/scripts/restore.js FILE
```

Replacing a live database needs the name typed again:

```bash
node dist/scripts/restore.js FILE --wipe --confirm-database NAME
```

Tested: a backup of the demo database was restored into an empty database; 231 tables and 3,116 rows came back with matching counts.

## 2. Children's data

- **Requests** from families: download, correct or erase. Logged by staff or sent by the parent from their own dashboard. Each is due in 30 days; overdue ones are flagged. A refusal needs a reason.
- **Download** gives every row about the child from every table that has a learner, without passwords, tokens or file bytes.
- **Erase** needs the child's name typed. It removes name, contact details, date of birth, school, photo and files; revokes certificates; stops the child's sign-in; erases a parent who has no other child here; clears the WhatsApp contact. Fee receipts and invoices stay (tax law), shown as "Erased learner".
- **Who looked at data**: opening a child's profile, exporting a report, downloads and erasures are logged with the person and time.
- **Old records**: lists of enquiries that never joined and children who left long ago, after the months/years you choose. Nothing is erased by itself.
- New permission `privacy:manage` (super admin and organization admin).

## 3–4. Workshop certificates and parent enquiries

- Paste the class list (name, class) from a spreadsheet. Repeats are skipped.
- *Issue certificates* gives each student a real certificate (own code and QR code) with the chosen design. *Print all* makes one PDF. A wrong spelling: revoke, fix, issue again.
- The public verify page shows **"Ask … about classes on WhatsApp"**. The message carries the certificate code. When the parent sends it:
  - the chat is labelled *Workshop: school name*,
  - the parent becomes an enquiry (source *School workshop*, campaign = the school), reusing the existing contact if the number is known,
  - the reply you wrote under *Certificates and parents* is sent (`{child}`, `{school}` filled in). It is sent inside the 24-hour window the parent opened; nothing is invented. Empty reply = nothing sent.
- Workshop certificates do not appear in the centre's learner certificate lists.

## 5. School contracts

- **GSTIN** per school (button next to the school name). With GST switched on for the organization, the rate is before tax and GST is added: CGST + SGST when the school is in your state or has no GSTIN, IGST otherwise. The PDF shows the tax lines, both GSTINs and the SAC.
- **Pay link**: a Razorpay payment link for the invoice; the message is copied for you to send. The invoice turns paid **only when Razorpay's signed webhook confirms it**, and then cannot be changed by hand (refunds are made in Razorpay).
- **Invoices to raise**: programmes whose current billing period has started with no invoice. Nothing is sent by itself.
- **Renewal reminders** to everyone who manages school programmes, at 60, 30 and 7 days before a programme ends.
- A programme can be linked to the workshop that led to it.

## 6. Kits

- From a workshop: *Send out* (stock leaves the chosen place), *Bring back*, *Damaged*, *Lost*. The screen shows how many of each item each place holds and picks the place that has stock.
- The workshop shows sent, back, damaged, lost and still out. You cannot bring back more than went out.
- Items at or below their reorder level raise a notification once (and an alert, see 8).

## 7. Trainers

- Mark days away. Booking a trainer who is away, or already at another workshop that day, is refused unless you confirm ("Book it anyway"); classes that day show as a warning.
- Each trainer has a **fee per school workshop** (Teacher pay → Pay rates). Workshops marked done in the month add fee + the travel typed on the workshop to the estimate and to the pay run.
- Trainers see **My school workshops** and file the report (students who took part, how it went) from their phone.

## 8. Alerts

Checked every 5 minutes for each organization:

- a WhatsApp number in an error state (disconnected or its token refused),
- many WhatsApp messages failing (10+ sent and over 20% failed in the last hour, from Meta's own statuses),
- kits at or below their reorder level,
- scheduled messages that failed,
- school invoices overdue.

When something starts or stops going wrong the chosen people (default: organization admins) get a notification and an e-mail, and a WhatsApp message if you pick an approved template with one value (the alert text). Settings → Alerts shows what is wrong now and what was fixed recently.

## Tests

- `server/tests/ops_privacy.test.ts` (16): backups (refused without passphrase, encrypted, read back, pruning keeps the newest good, settings, alerts), privacy (download leaves out secrets, erase keeps payments, parent requests, access log, retention), organization alerts.
- `server/tests/workshops_ops.test.ts` (17): class list, certificates and PDF, revoke, verify link, certificate chat → enquiry + offer, GST (same state / other state / no GSTIN), pay link + webhook (twice = no change), manual change refused after online payment, invoices to raise, renewal reminders, kits, trainer clashes, trainer report, workshop pay with travel.
- Full suite: 65 files, 735 tests passing.
