import { createHash } from 'node:crypto';
import { Router } from 'express';
import { env } from '../../config/env.js';
import { exec, query, queryOne } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict } from '../../lib/errors.js';
import { ok, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { randomToken, sha256 } from '../../lib/security.js';
import { requireSuperAdmin } from '../../middleware/auth.js';
import { open, seal } from '../engage/secrets.js';
import { bytesOf } from '../files/store.js';

/**
 * Phase 47: nightly backup of uploaded files to the platform owner's Google Drive.
 *
 * - The platform owner connects one Google account (OAuth, scope `drive.file` only: the app can see and change only the files it
 *   created itself, nothing else in that Drive). The refresh token is stored sealed; the browser never sees it.
 * - Each run copies files that are not in Drive yet (classwork, portfolios, class log photos, WhatsApp media) into one folder,
 *   then checks the size and MD5 Google reports against the original. Only a matching copy is recorded as backed up.
 * - It never deletes or changes anything in Drive, so files deleted in the app stay in the backup.
 * - Runs from the 6-hourly maintenance when the last good run is 20+ hours old, or from "Back up now". A lease in the database
 *   keeps two servers from running at once.
 */
export const google = {                                            // overridden by tests
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  api: 'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3',
};
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'Robokalam OS backup';
export const MAX_FILES_PER_RUN = 300;
const RUN_BUDGET_MS = 20 * 60_000;

const configured = () => !!(env.GOOGLE_DRIVE_CLIENT_ID && env.GOOGLE_DRIVE_CLIENT_SECRET);
export const redirectUri = () => `${appUrl()}/api/platform/backup/google/callback`;
const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');

class DriveError extends Error { constructor(msg: string, public reconnect = false) { super(msg); } }
async function gfetch(url: string, init: RequestInit & { timeout?: number } = {}) {
  try { return await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeout ?? 60_000) }); }
  catch (e) { throw new DriveError(`Could not reach Google (${e instanceof Error ? e.message : 'network error'}).`); }
}
async function gerror(what: string, r: Response): Promise<DriveError> {
  const t = await r.text().catch(() => ''); let m = t.slice(0, 200);
  try { const j = JSON.parse(t); m = j.error_description || j.error?.message || j.error || m; } catch { /* not JSON */ }
  return new DriveError(`Google ${what} failed (${r.status}): ${String(m).slice(0, 200)}`, r.status === 401);
}

// ------------------------------------------------------------------ tokens
let cached: { token: string; until: number; for: string } | null = null;
async function accessToken(): Promise<string> {
  const row = await queryOne(`SELECT refresh_token FROM drive_backup WHERE id = 1`);
  const refresh = open(row?.refresh_token); if (!refresh) throw new DriveError('Google Drive is not connected.', true);
  if (cached && cached.for === refresh && cached.until > Date.now()) return cached.token;
  const r = await gfetch(google.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_DRIVE_CLIENT_ID!, client_secret: env.GOOGLE_DRIVE_CLIENT_SECRET!, refresh_token: refresh, grant_type: 'refresh_token' }) });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    if (j.error === 'invalid_grant') throw new DriveError('Google access was removed or has expired. Press "Connect Google Drive" again.', true);
    throw new DriveError(`Google sign-in failed (${r.status}): ${j.error_description || j.error || 'no access token'}`);
  }
  cached = { token: j.access_token, until: Date.now() + (Number(j.expires_in || 3600) - 120) * 1000, for: refresh };
  return cached.token;
}
const auth = async () => ({ authorization: `Bearer ${await accessToken()}` });

async function folderUsable(id: string | null): Promise<boolean> {
  if (!id) return false;
  const r = await gfetch(`${google.api}/files/${encodeURIComponent(id)}?fields=id,trashed`, { headers: await auth() });
  if (r.status === 404) return false;
  if (!r.ok) throw await gerror('folder check', r);
  const j: any = await r.json(); return !j.trashed;
}
async function createFolder(): Promise<string> {
  const r = await gfetch(`${google.api}/files?fields=id`, { method: 'POST', headers: { ...(await auth()), 'content-type': 'application/json' },
    body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder', description: 'Copies of files uploaded to Robokalam OS. Made by the app; it never deletes anything here.' }) });
  if (!r.ok) throw await gerror('folder create', r);
  return (await r.json() as any).id;
}

/** Resumable upload (works for any size), then check what Google stored against the original. */
async function uploadOne(name: string, mime: string, body: Buffer, folder: string, props: Record<string, string>): Promise<{ id: string; md5: string }> {
  const start = await gfetch(`${google.upload}/files?uploadType=resumable&fields=id,size,md5Checksum`, { method: 'POST',
    headers: { ...(await auth()), 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, 'x-upload-content-length': String(body.length) },
    body: JSON.stringify({ name, parents: [folder], appProperties: props }) });
  if (!start.ok) throw await gerror('upload start', start);
  const loc = start.headers.get('location'); if (!loc) throw new DriveError('Google did not return an upload address.');
  const put = await gfetch(loc, { method: 'PUT', headers: { 'content-type': mime, 'content-length': String(body.length) }, body: new Uint8Array(body), timeout: 10 * 60_000 });
  if (!put.ok) throw await gerror('upload', put);
  const j: any = await put.json();
  const want = md5(body);
  if (Number(j.size) !== body.length || String(j.md5Checksum).toLowerCase() !== want) throw new DriveError(`Google stored a different copy of ${name} (size ${j.size}/${body.length}).`);
  return { id: j.id, md5: want };
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(-120) || 'file';

// ------------------------------------------------------------------ the run
export async function driveStatus() {
  const r = await queryOne(`SELECT refresh_token IS NOT NULL AS connected, account_email, folder_id, connected_at, last_run_at, last_ok_at, last_result, last_error FROM drive_backup WHERE id = 1`);
  const done = await queryOne(`SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM drive_backup_items WHERE status = 'ok'`);
  const stuck = await queryOne(`SELECT COUNT(*) AS n FROM drive_backup_items WHERE status = 'failed'`);
  const waiting = await queryOne(`SELECT
      (SELECT COUNT(*) FROM files f WHERE f.deleted_at IS NULL AND f.upload_status = 'ready' AND f.owner_type IS NOT NULL AND f.size_bytes > 0
         AND NOT EXISTS (SELECT 1 FROM drive_backup_items i WHERE i.source = 'files' AND i.source_id = f.id AND i.status = 'ok')) +
      (SELECT COUNT(*) FROM wa_media m WHERE (m.storage = 's3' OR (m.data IS NOT NULL AND LENGTH(m.data) > 0))
         AND NOT EXISTS (SELECT 1 FROM drive_backup_items i WHERE i.source = 'wa_media' AND i.source_id = m.id AND i.status = 'ok')) AS n`);
  return {
    configured: configured(), redirect_uri: redirectUri(), connected: !!Number(r?.connected), account_email: r?.account_email ?? null,
    folder_url: r?.folder_id ? `https://drive.google.com/drive/folders/${r.folder_id}` : null, connected_at: r?.connected_at ?? null,
    last_run_at: r?.last_run_at ?? null, last_ok_at: r?.last_ok_at ?? null, last_error: r?.last_error ?? null,
    last_result: r?.last_result ? JSON.parse(r.last_result) : null,
    backed_up: { files: Number(done?.n ?? 0), bytes: Number(done?.bytes ?? 0) }, waiting: Number(waiting?.n ?? 0), retrying: Number(stuck?.n ?? 0),
    db_copy: await dbCopyStatus(),   // Phase 64: the newest database backup in Drive
  };
}

/**
 * Copy files that are not in Drive yet. `force` runs even if the last good run was recent ("Back up now").
 * Returns null when not connected, or when another run holds the lease.
 */
export async function runDriveBackup(o: { force?: boolean; max?: number } = {}) {
  if (!configured()) return null;
  const s = await queryOne(`SELECT refresh_token, folder_id, last_ok_at FROM drive_backup WHERE id = 1`);
  if (!s?.refresh_token) return null;
  if (!o.force && s.last_ok_at && Date.now() - new Date(s.last_ok_at).getTime() < 20 * 3600_000) return null;
  const lease = await exec(`UPDATE drive_backup SET running_until = DATE_ADD(NOW(3), INTERVAL 30 MINUTE) WHERE id = 1 AND (running_until IS NULL OR running_until < NOW(3))`);
  if (!lease.affectedRows) return null;
  const out = { copied: 0, failed: 0, bytes: 0, left: 0, errors: [] as string[] };
  const started = Date.now(); const max = Math.min(o.max ?? MAX_FILES_PER_RUN, MAX_FILES_PER_RUN);
  try {
    let folder = s.folder_id as string | null;
    if (!(await folderUsable(folder))) { folder = await createFolder(); await exec(`UPDATE drive_backup SET folder_id = $1 WHERE id = 1`, [folder]); }
    const todo = [
      ...(await query(`SELECT 'files' AS source, f.id, f.org_id, f.original_name AS name, f.mime_type, f.created_at FROM files f
          WHERE f.deleted_at IS NULL AND f.upload_status = 'ready' AND f.owner_type IS NOT NULL AND f.size_bytes > 0
            AND NOT EXISTS (SELECT 1 FROM drive_backup_items i WHERE i.source = 'files' AND i.source_id = f.id AND (i.status = 'ok' OR i.next_try_at > NOW(3)))
          ORDER BY f.created_at LIMIT ${max}`)),
      ...(await query(`SELECT 'wa_media' AS source, m.id, m.org_id, COALESCE(m.file_name, CONCAT(m.kind, '-', m.id)) AS name, m.mime_type, m.created_at FROM wa_media m
          WHERE (m.storage = 's3' OR (m.data IS NOT NULL AND LENGTH(m.data) > 0))
            AND NOT EXISTS (SELECT 1 FROM drive_backup_items i WHERE i.source = 'wa_media' AND i.source_id = m.id AND (i.status = 'ok' OR i.next_try_at > NOW(3)))
          ORDER BY m.created_at LIMIT ${max}`)),
    ].slice(0, max);
    for (const t of todo) {
      if (Date.now() - started > RUN_BUDGET_MS) break;
      try {
        const row = await queryOne(`SELECT data, storage_key FROM ${t.source === 'files' ? 'files' : 'wa_media'} WHERE id = $1`, [t.id]);
        const buf = await bytesOf(row); if (!buf || !buf.length) throw new Error('The file\'s content could not be read.');
        const day = new Date(t.created_at).toISOString().slice(0, 10);
        const up = await uploadOne(`${day} ${safeName(String(t.name))} [${String(t.id).slice(0, 8)}]`, String(t.mime_type || 'application/octet-stream'), buf, folder!,
          { rk_source: t.source, rk_id: t.id, rk_org: t.org_id, rk_sha256: createHash('sha256').update(buf).digest('hex') });
        await exec(`INSERT INTO drive_backup_items (source, source_id, status, drive_file_id, size_bytes, md5) VALUES ($1,$2,'ok',$3,$4,$5)
            ON DUPLICATE KEY UPDATE status = 'ok', drive_file_id = VALUES(drive_file_id), size_bytes = VALUES(size_bytes), md5 = VALUES(md5),
              last_error = NULL, next_try_at = NULL, backed_up_at = NOW(3)`, [t.source, t.id, up.id, buf.length, up.md5]);
        out.copied++; out.bytes += buf.length;
      } catch (e) {
        if (e instanceof DriveError && e.reconnect) throw e;                     // no point trying the rest
        out.failed++; if (out.errors.length < 5) out.errors.push(e instanceof Error ? e.message.slice(0, 200) : String(e));
        // Wait 2, 4, 8… hours (at most 7 days) before trying this file again, so a file that keeps failing never holds up the rest.
        await exec(`INSERT INTO drive_backup_items (source, source_id, status, attempts, last_error, next_try_at) VALUES ($1,$2,'failed',1,$3, DATE_ADD(NOW(3), INTERVAL 2 HOUR))
            ON DUPLICATE KEY UPDATE status = IF(status = 'ok', 'ok', 'failed'), attempts = attempts + 1, last_error = VALUES(last_error),
              next_try_at = DATE_ADD(NOW(3), INTERVAL LEAST(POW(2, LEAST(attempts + 1, 8)), 168) HOUR)`, [t.source, t.id, (e instanceof Error ? e.message : String(e)).slice(0, 300)]).catch(() => {});
        logger.warn({ err: e, source: t.source, id: t.id }, 'drive backup: file not copied (will retry next run)');
      }
    }
    out.left = (await driveStatus()).waiting;
    await exec(`UPDATE drive_backup SET last_run_at = NOW(3), last_result = $1, last_error = $2, last_ok_at = IF($3, NOW(3), last_ok_at) WHERE id = 1`,
      [JSON.stringify(out), out.failed ? `${out.failed} file(s) could not be copied; they will be tried again. ${out.errors[0] ?? ''}`.slice(0, 500) : null, out.failed === 0]);
    return out;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await exec(`UPDATE drive_backup SET last_run_at = NOW(3), last_error = $1, last_result = $2 WHERE id = 1`, [msg.slice(0, 500), JSON.stringify(out)]);
    logger.warn({ err: e }, 'drive backup failed');
    throw e;
  } finally { await exec(`UPDATE drive_backup SET running_until = NULL WHERE id = 1`); }
}

// ------------------------------------------------------------------ routes (mounted inside the super-admin platform router)
export const driveRouter = Router();
driveRouter.use(requireSuperAdmin);                                 // also gated where it is mounted; kept here so it stays safe anywhere
driveRouter.get('/', wrap(async (_req, res) => ok(res, await driveStatus())));

/** Start connecting: returns Google's consent page address. */
driveRouter.post('/google/connect', wrap(async (_req, res) => {
  if (!configured()) throw badRequest('Set GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET on the server first.');
  const state = randomToken(24);
  await exec(`UPDATE drive_backup SET oauth_state = $1, oauth_state_until = DATE_ADD(NOW(3), INTERVAL 15 MINUTE) WHERE id = 1`, [sha256(state)]);
  const u = new URL(google.auth);
  u.search = new URLSearchParams({ client_id: env.GOOGLE_DRIVE_CLIENT_ID!, redirect_uri: redirectUri(), response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state }).toString();
  ok(res, { url: u.toString() });
}));

/** Google sends the browser back here. Always ends on Platform → Health with a short result in the address. */
driveRouter.get('/google/callback', async (req, res) => {
  const back = (k: 'drive' | 'drive_error', v: string) => res.redirect(302, `/platform/health?${k}=${encodeURIComponent(v)}`);
  try {
    const state = String(req.query.state ?? ''); const code = String(req.query.code ?? '');
    const s = await queryOne(`SELECT oauth_state, oauth_state_until FROM drive_backup WHERE id = 1`);
    const fresh = s?.oauth_state && s.oauth_state === sha256(state) && new Date(s.oauth_state_until).getTime() > Date.now();
    await exec(`UPDATE drive_backup SET oauth_state = NULL, oauth_state_until = NULL WHERE id = 1`);
    if (!fresh) return back('drive_error', 'That sign-in link has expired or was not started here. Press Connect Google Drive again.');
    if (req.query.error) return back('drive_error', req.query.error === 'access_denied' ? 'Google access was not allowed.' : `Google said: ${String(req.query.error).slice(0, 80)}`);
    if (!code || !configured()) return back('drive_error', 'Google did not send a sign-in code.');
    const r = await gfetch(google.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: env.GOOGLE_DRIVE_CLIENT_ID!, client_secret: env.GOOGLE_DRIVE_CLIENT_SECRET!, redirect_uri: redirectUri(), grant_type: 'authorization_code' }) });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) return back('drive_error', `Google sign-in failed: ${String(j.error_description || j.error || r.status).slice(0, 120)}`);
    if (!j.refresh_token) return back('drive_error', 'Google did not give lasting access. Remove the app at myaccount.google.com → Security → Third-party access, then connect again.');
    if (j.scope && !String(j.scope).split(' ').includes(SCOPE)) return back('drive_error', 'Drive access was not ticked on the Google page. Connect again and allow it.');
    const about = await gfetch(`${google.api}/about?fields=user(emailAddress)`, { headers: { authorization: `Bearer ${j.access_token}` } });
    const email = about.ok ? String(((await about.json()) as any).user?.emailAddress ?? '') || null : null;
    const prev = await queryOne(`SELECT account_email FROM drive_backup WHERE id = 1`);
    if (prev?.account_email && email && prev.account_email !== email) await exec(`DELETE FROM drive_backup_items`);   // a different Drive: copy everything again there
    await exec(`UPDATE drive_backup SET refresh_token = $1, account_email = $2, connected_at = NOW(3), connected_by = $3, last_error = NULL WHERE id = 1`,
      [seal(j.refresh_token), email, (req as any).user?.id ?? null]);
    cached = null;
    if (!(await folderUsable((await queryOne(`SELECT folder_id FROM drive_backup WHERE id = 1`))?.folder_id ?? null))) await exec(`UPDATE drive_backup SET folder_id = $1 WHERE id = 1`, [await createFolder()]);
    await audit({ orgId: null, actor: (req as any).user, action: 'backup.drive_connected', entityType: 'drive_backup', next: { account: email }, req });
    return back('drive', 'connected');
  } catch (e) {
    logger.warn({ err: e }, 'drive connect failed');
    return back('drive_error', (e instanceof Error ? e.message : 'Connecting failed.').slice(0, 200));
  }
});

driveRouter.post('/run', wrap(async (req, res) => {
  if (!configured()) throw badRequest('Set GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET on the server first.');
  if (!(await queryOne(`SELECT refresh_token FROM drive_backup WHERE id = 1`))?.refresh_token) throw badRequest('Connect Google Drive first.');
  let r;
  // A press copies at most 50 files so the request stays short on hosts that cut long requests; the nightly run takes up to 300.
  try { r = await runDriveBackup({ force: true, max: Math.min(Number(req.body?.max) || 50, MAX_FILES_PER_RUN) }); }
  catch (e) { throw badRequest(e instanceof Error ? e.message : 'The backup failed.'); }
  if (!r) throw conflict('A backup is already running. Try again in a few minutes.', 'BUSY');
  await audit({ orgId: null, actor: req.user, action: 'backup.drive_run', entityType: 'drive_backup', next: { copied: r.copied, failed: r.failed }, req });
  ok(res, { ...r, status: await driveStatus() });
}));

/** Stop backing up: Google access is revoked and the token removed. Files already in Drive stay there. */
driveRouter.post('/disconnect', wrap(async (req, res) => {
  const row = await queryOne(`SELECT refresh_token, account_email FROM drive_backup WHERE id = 1`);
  const t = open(row?.refresh_token);
  if (t) await gfetch(`${google.revoke}?token=${encodeURIComponent(t)}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' } }).catch(() => null);
  await exec(`UPDATE drive_backup SET refresh_token = NULL, connected_at = NULL WHERE id = 1`); cached = null;
  await audit({ orgId: null, actor: req.user, action: 'backup.drive_disconnected', entityType: 'drive_backup', previous: { account: row?.account_email ?? null }, req });
  ok(res, await driveStatus());
}));

// ------------------------------------------------------------------ Phase 64: the encrypted database backup, copied to Drive too
async function dbCopyStatus() {
  const last = await queryOne(`SELECT id, file_name, finished_at, drive_file_id, drive_error FROM db_backups WHERE status = 'ok' ORDER BY id DESC LIMIT 1`).catch(() => null);
  const copied = await queryOne(`SELECT COUNT(*) AS n FROM db_backups WHERE drive_file_id IS NOT NULL`).catch(() => null);
  return { newest: last ? { id: Number(last.id), file_name: last.file_name, finished_at: last.finished_at, in_drive: !!last.drive_file_id, error: last.drive_error ?? null } : null, copies: Number(copied?.n ?? 0) };
}
const MAX_DB_COPY_BYTES = 1_500_000_000;
/**
 * Copies the newest good database backup (already encrypted with BACKUP_PASSPHRASE, so Google only ever sees ciphertext) into the same
 * Drive folder, once per backup, and checks Google's size and MD5 against the file. Returns null when Drive is not connected or there is
 * nothing new. The backup file itself is never changed or deleted here.
 */
export async function copyDbBackupToDrive(): Promise<{ backup_id: number; drive_file_id?: string; error?: string } | null> {
  if (!configured()) return null;
  const s = await queryOne(`SELECT refresh_token, folder_id FROM drive_backup WHERE id = 1`); if (!s?.refresh_token) return null;
  const b = await queryOne(`SELECT id, file_name, local_path, bytes, encrypted FROM db_backups WHERE status = 'ok' AND pruned_at IS NULL AND local_path IS NOT NULL AND drive_file_id IS NULL
      AND (drive_error IS NULL OR finished_at > DATE_SUB(NOW(3), INTERVAL 2 DAY)) ORDER BY id DESC LIMIT 1`);
  if (!b) return null;
  const id = Number(b.id);
  const fail = async (why: string) => { await exec(`UPDATE db_backups SET drive_error = $2 WHERE id = $1`, [id, why.slice(0, 500)]); return { backup_id: id, error: why }; };
  try {
    if (!Number(b.encrypted)) return await fail('Only encrypted backups are copied to Drive.');
    const fs = await import('node:fs');
    if (!fs.existsSync(b.local_path)) return await fail('The backup file is no longer on this server.');
    const size = fs.statSync(b.local_path).size;
    if (size > MAX_DB_COPY_BYTES) return await fail(`The backup is ${Math.round(size / 1e6)} MB, larger than the ${MAX_DB_COPY_BYTES / 1e9} GB Drive copy limit.`);
    let folder = s.folder_id as string | null;
    if (!(await folderUsable(folder))) { folder = await createFolder(); await exec(`UPDATE drive_backup SET folder_id = $1 WHERE id = 1`, [folder]); }
    const up = await uploadOne(safeName(String(b.file_name)), 'application/octet-stream', fs.readFileSync(b.local_path), folder!, { robokalam_source: 'db_backup', robokalam_id: String(id) });
    await exec(`UPDATE db_backups SET drive_file_id = $2, drive_error = NULL WHERE id = $1`, [id, up.id]);
    return { backup_id: id, drive_file_id: up.id };
  } catch (e: any) { return fail(String(e?.message ?? e)); }
}
