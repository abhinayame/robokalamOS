# Phase 47: nightly backup of uploaded files to Google Drive

Uploaded files live in Cloudflare R2, so the database backup no longer contains them, and R2 doesn't keep old versions. This phase copies every uploaded file to a folder in the platform owner's Google Drive each night. Covered files: classwork, portfolios, class log photos and WhatsApp media.

Migration `053_drive_backup.sql` adds two tables and changes nothing else.

| What | Where | Who |
|---|---|---|
| Connect, status, Back up now, Disconnect | Platform → Health → **Google Drive backup** | super admin |

## How it works
- **Access:** the app asks Google for the `drive.file` permission only. It can see and change only the files it created itself, never anything else in that Drive. The sign-in token is stored encrypted on the server and never sent to the browser.
- **Nightly copy:** each night (from the 6-hourly housekeeping, when the last good backup is 20 or more hours old), files not in Drive yet are copied into the folder **Robokalam OS backup**. Each file is named `date name [id]`.
- **Checked copies:** for every file, the size and MD5 Google reports must match the original. A copy that doesn't match isn't counted. A file that fails, for example because it doesn't match or its content can't be read, is tried again after 2 hours, then 4, 8 and so on, up to once a week. A file that keeps failing never holds up the others, and the card shows how many are waiting for a retry.
- **Limits per run:** up to 300 files a night, or 50 per press of **Back up now**, so a large first backup is spread over a few nights.
- **Nothing is deleted:** the app never deletes or changes anything in Drive, so files deleted in the app stay in the backup.
- **Labels on each copy:** every copy carries hidden labels (source, id, organization, SHA-256), so a restore can match it back to the right record.
- **One run at a time:** a lease in the database stops two servers from running a backup together.
- **Disconnect:** this revokes Google access. Files already in Drive stay there. If you later connect a **different** Google account, everything is copied again into that account's Drive.

## Setting it up (about 10 minutes)

### In Google Cloud Console (console.cloud.google.com), signed in with the Google account that should hold the backups
1. **Create a project:** project menu → **New project**, name it `Robokalam OS backup`.
2. **Turn on the Drive API:** **APIs & Services → Library**, search **Google Drive API**, then **Enable**.
3. **Set up the consent screen:** **Google Auth Platform** (or **OAuth consent screen**) → **Get started**.
   - App name: `Robokalam OS backup`. Support e-mail: your address.
   - Audience: **External**. Contact e-mail: your address.
4. **Add the Drive permission:** **Data access → Add or remove scopes**, tick `.../auth/drive.file`, then **Save**. It's a non-sensitive scope, so Google doesn't need to review the app.
5. **Publish the app:** **Audience → Publish app**, so the status shows **In production**. In "Testing", Google cancels the access after 7 days and the backup stops.
6. **Create the sign-in client:** **Clients → Create client**.
   - Type: **Web application**, name `Robokalam OS`.
   - **Authorised redirect URIs:** add exactly `https://os.robokalam.in/api/platform/backup/google/callback`. The card on Platform → Health shows the exact address to use.
   - Copy the **Client ID** and **Client secret**.

### In Hostinger (hPanel → your Node.js app → Environment variables)
7. Add these, then redeploy:
   ```
   GOOGLE_DRIVE_CLIENT_ID=<…apps.googleusercontent.com>
   GOOGLE_DRIVE_CLIENT_SECRET=<client secret>
   ```
   `APP_URL` must be `https://os.robokalam.in`. It's already set for the storage check.

### In the app
8. **Connect:** Platform → Health → **Google Drive backup** → **Connect Google Drive**. Choose the account, then allow access.
   - Google may show "Google hasn't verified this app". It's your own app, so click **Advanced → Go to Robokalam OS backup**.
9. **Run it:** press **Back up now** and check that the files appear in **Open the backup folder**.

## Space
Drive space is shared with Gmail and Google Photos: 15 GB free, then Google One plans (100 GB is about ₹130 a month). The card shows how much has been backed up.

## Getting files back
In Drive, open the folder and download it (Drive zips it). Each file name includes the date, the original name and the start of its id. Putting files back into the app automatically isn't built yet.

## Tests
`server/tests/phase47.test.ts` runs against a stand-in Google server that checks tokens and reports MD5 like Drive does. It covers:
- only the platform owner can see or use the backup, and it refuses to start without the Google settings;
- connecting uses `drive.file` only, and a wrong or reused sign-in link is refused;
- the token is stored encrypted;
- each file is copied once, with its bytes and labels checked;
- deleted files are skipped;
- a copy with the wrong checksum isn't counted, waits, and is retried when its time comes;
- a file whose content can't be read doesn't block the others;
- removed Google access is reported clearly;
- disconnecting revokes access and keeps the Drive files.
