import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { db as dbConfig, env } from '../../config/env.js';
import { exec, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { backup, emptyDatabase, ensureDatabase, restore, verify } from '../../lib/dump.js';
import { conflict } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { requireSuperAdmin } from '../../middleware/auth.js';
import { beat } from './ops.js';

/**
 * Phase 54: the app backs up its own database every day, without anyone running a script.
 * - One consistent snapshot of every table (lib/dump.ts), gzip-compressed and encrypted with BACKUP_PASSPHRASE. Without a passphrase it
 *   does not run at all, because the file holds children's personal data; Platform → Health says so and an alert fires.
 * - Kept in BACKUP_DIR on this server, and copied to the S3-compatible store (if set up) so a lost server does not take the backups with it.
 * - Every new backup is then read back in full and its row counts checked (the same check a restore makes before it touches anything).
 * - Backups older than the kept days are removed from both places. A lease row stops two servers running at once.
 * - Restoring stays a deliberate step with the restore script (docs: PHASE-54), never a button.
 */
export const backupDir = () => path.resolve(env.BACKUP_DIR ?? path.join(os.homedir(), 'robokalam-backups'));
const passphrase = () => { const p = env.BACKUP_PASSPHRASE?.trim(); return p && p.length >= 12 ? p : null; };
export async function backupSettings() {
  const s = await queryOne(`SELECT backup_enabled, backup_hour, backup_keep_days FROM saas_settings WHERE id = 1`);
  return { enabled: s ? !!s.backup_enabled : true, hour: Number(s?.backup_hour ?? 2), keep_days: Number(s?.backup_keep_days ?? 30) };
}
const sha256 = async (file: string) => { const h = crypto.createHash('sha256'); for await (const c of fs.createReadStream(file)) h.update(c as Buffer); return h.digest('hex'); };

/** Make one backup now. Returns the db_backups row id, or null when another backup is already running. */
export async function runBackup(kind: 'auto' | 'manual' = 'auto'): Promise<{ id: number; status: string; error?: string } | null> {
  const pass = passphrase();
  // a lease: a backup started in the last 2 hours and not finished counts as running
  if (await queryOne(`SELECT id FROM db_backups WHERE status = 'running' AND started_at > DATE_SUB(NOW(3), INTERVAL 2 HOUR)`)) return null;
  const ins: any = await exec(`INSERT INTO db_backups (kind, status, encrypted) VALUES ($1, 'running', $2)`, [kind, pass ? 1 : 0]);
  const id = Number(ins.insertId);
  const fail = async (why: string) => { await exec(`UPDATE db_backups SET status = 'failed', error = $2, finished_at = NOW(3) WHERE id = $1`, [id, why.slice(0, 500)]); logger.error({ backup: id }, why); return { id, status: 'failed', error: why }; };
  if (!pass) return fail('BACKUP_PASSPHRASE is not set (12+ characters), so no backup was made: it would hold children\'s personal data unencrypted.');
  try {
    const dir = backupDir(); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const name = `robokalam-${dbConfig.database}-${stamp}.sql.gz.enc`; const file = path.join(dir, name);
    const r = await backup(file, pass);
    const digest = await sha256(file);
    let remote: string | null = null;
    const store = await import('../../lib/objstore.js');
    if (store.storeOn()) {
      const key = `_backups/${name}`;
      await store.putObject(key, fs.readFileSync(file), 'application/octet-stream');
      const head = await store.headObject(key);
      if (!head || head.size !== r.bytes) throw new Error(`The copy in the file store has the wrong size (${head?.size ?? 'missing'} instead of ${r.bytes} bytes).`);
      remote = key;
    }
    await exec(`UPDATE db_backups SET status = 'ok', file_name = $2, bytes = $3, rows_count = $4, tables_count = $5, sha256 = $6, local_path = $7, remote_key = $8, finished_at = NOW(3) WHERE id = $1`,
      [id, name, r.bytes, r.rows, Object.keys(r.tables).length, digest, file, remote]);
    // read it back in full: the end marker and the row counts must be there
    try {
      const v = await verify(file, pass);
      const rows = Object.values(v.counts).reduce((a, b) => a + b, 0);
      const okCounts = rows === r.rows && Object.keys(v.counts).length === Object.keys(r.tables).length;
      await exec(`UPDATE db_backups SET verify_status = $2, verified_at = NOW(3), verify_note = $3 WHERE id = $1`, [id, okCounts ? 'ok' : 'failed',
        okCounts ? `Read back in full: ${Object.keys(v.counts).length} tables, ${rows} rows.` : `Read back ${rows} rows but ${r.rows} were written.`]);
    } catch (e: any) { await exec(`UPDATE db_backups SET verify_status = 'failed', verified_at = NOW(3), verify_note = $2 WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 500)]); }
    await prune();
    await beat('db_backup', name);
    return { id, status: 'ok' };
  } catch (e: any) { return fail(`The backup failed: ${String(e?.message ?? e)}`); }
}

/** Remove backups older than the kept days, here and in the file store. The newest good backup is always kept. */
export async function prune() {
  const s = await backupSettings();
  const newest = await queryOne(`SELECT id FROM db_backups WHERE status = 'ok' ORDER BY id DESC LIMIT 1`);
  const old = await query(`SELECT id, local_path, remote_key FROM db_backups WHERE status = 'ok' AND pruned_at IS NULL AND started_at < DATE_SUB(NOW(3), INTERVAL $1 DAY) AND id <> $2`, [s.keep_days, newest?.id ?? 0]);
  const store = await import('../../lib/objstore.js');
  for (const b of old) {
    try { if (b.local_path && fs.existsSync(b.local_path)) fs.unlinkSync(b.local_path); } catch { /* already gone */ }
    try { if (b.remote_key && store.storeOn()) await store.deleteObject(b.remote_key); } catch (e) { logger.warn({ err: e }, 'could not remove an old backup copy'); continue; }
    await exec(`UPDATE db_backups SET pruned_at = NOW(3) WHERE id = $1`, [b.id]);
  }
  return old.length;
}

/** For Platform → Health and the alert rules. */
export async function backupStatus() {
  const s = await backupSettings();
  const last = await queryOne(`SELECT * FROM db_backups ORDER BY id DESC LIMIT 1`);
  const lastOk = await queryOne(`SELECT id, file_name, bytes, rows_count, tables_count, remote_key, verify_status, verify_note, finished_at, TIMESTAMPDIFF(MINUTE, finished_at, NOW(3)) AS age_min FROM db_backups WHERE status = 'ok' ORDER BY id DESC LIMIT 1`);
  const recent = await query(`SELECT id, kind, status, file_name, bytes, rows_count, remote_key IS NOT NULL AS offsite, verify_status, error, started_at, finished_at, pruned_at IS NOT NULL AS pruned FROM db_backups ORDER BY id DESC LIMIT 14`);
  return {
    settings: s, passphrase_set: !!passphrase(), directory: backupDir(), offsite: (await import('../../lib/objstore.js')).storeProvider(),
    worker: env.BACKUP_WORKER === 'true',
    last: last ? { id: Number(last.id), status: last.status, error: last.error, started_at: last.started_at } : null,
    last_ok: lastOk ? { ...lastOk, id: Number(lastOk.id), bytes: Number(lastOk.bytes), rows_count: Number(lastOk.rows_count), age_min: Number(lastOk.age_min) } : null,
    recent: recent.map((r: any) => ({ ...r, id: Number(r.id), bytes: r.bytes == null ? null : Number(r.bytes), rows_count: r.rows_count == null ? null : Number(r.rows_count), offsite: !!r.offsite, pruned: !!r.pruned })),
  };
}

/** Called every 10 minutes: makes the day's backup once the backup hour (India time) has passed and none was made today. */
export async function backupTick(now = new Date()) {
  const s = await backupSettings(); if (!s.enabled) return null;
  const ist = new Date(now.getTime() + 330 * 60_000);
  if (ist.getUTCHours() < s.hour) return null;
  const dayStartUtc = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60_000);
  if (await queryOne(`SELECT id FROM db_backups WHERE kind = 'auto' AND started_at >= $1 AND (status IN ('ok','running') OR started_at > DATE_SUB(NOW(3), INTERVAL 1 HOUR))`, [dayStartUtc])) return null;
  return runBackup('auto');
}
// ------------------------------------------------------------------ Phase 55: monthly restore check
/**
 * Proves the backups can be restored, not only read: the newest good backup is restored in full into RESTORE_CHECK_DATABASE (a scratch
 * database, emptied first), every table's row count is compared with the backup's, and the scratch database is emptied again. It runs
 * by itself when the last check is 30 days old (inside the backup worker), or from Platform → Health. The app's own database is never touched.
 */
export const restoreCheckDb = () => env.RESTORE_CHECK_DATABASE?.trim() || null;
export async function runRestoreCheck(kind: 'auto' | 'manual' = 'auto') {
  const target = restoreCheckDb();
  if (!target) return { skipped: true, reason: 'RESTORE_CHECK_DATABASE is not set.' } as const;
  if (target === dbConfig.database) return { skipped: true, reason: 'RESTORE_CHECK_DATABASE must be a separate scratch database, not the app\'s own.' } as const;
  if (await queryOne(`SELECT id FROM db_restore_checks WHERE status = 'running' AND started_at > DATE_SUB(NOW(3), INTERVAL 3 HOUR)`)) return null;
  const b = await queryOne(`SELECT id, local_path, rows_count, tables_count FROM db_backups WHERE status = 'ok' AND pruned_at IS NULL AND local_path IS NOT NULL ORDER BY id DESC LIMIT 1`);
  const id = crypto.randomUUID();
  await exec(`INSERT INTO db_restore_checks (id, backup_id, kind, status) VALUES ($1,$2,$3,'running')`, [id, b ? String(b.id) : null, kind]);
  const finish = async (status: 'ok' | 'failed', extra: { tables?: number; rows?: number; error?: string }) => {
    await exec(`UPDATE db_restore_checks SET status = $2, tables_count = $3, rows_count = $4, error = $5, finished_at = NOW(3) WHERE id = $1`, [id, status, extra.tables ?? null, extra.rows ?? null, extra.error?.slice(0, 500) ?? null]);
    if (status === 'failed') logger.error({ check: id }, `restore check failed: ${extra.error}`);
    return { id, status, ...extra };
  };
  const pass = passphrase();
  if (!b || !b.local_path || !fs.existsSync(b.local_path)) return finish('failed', { error: 'No backup file on this server to restore (make a backup first).' });
  if (!pass) return finish('failed', { error: 'BACKUP_PASSPHRASE is not set, so the backup cannot be opened.' });
  try {
    await ensureDatabase(target);
    await emptyDatabase(target);
    const r = await restore(b.local_path, { database: target, passphrase: pass, wipe: true });
    return await finish('ok', { tables: r.tables, rows: r.rows });
  } catch (e: any) {
    return await finish('failed', { error: String(e?.message ?? e) });
  } finally {
    await emptyDatabase(target).catch((e) => logger.warn({ err: e }, 'could not empty the restore-check database'));
  }
}
export async function restoreCheckStatus() {
  const last = await queryOne(`SELECT id, backup_id, kind, status, tables_count, rows_count, error, started_at, finished_at, TIMESTAMPDIFF(DAY, started_at, NOW(3)) AS age_days FROM db_restore_checks ORDER BY started_at DESC LIMIT 1`);
  const lastOk = await queryOne(`SELECT finished_at, TIMESTAMPDIFF(DAY, finished_at, NOW(3)) AS age_days FROM db_restore_checks WHERE status = 'ok' ORDER BY finished_at DESC LIMIT 1`);
  return { configured: !!restoreCheckDb() && restoreCheckDb() !== dbConfig.database, database: restoreCheckDb(),
    last: last ? { ...last, tables_count: last.tables_count == null ? null : Number(last.tables_count), rows_count: last.rows_count == null ? null : Number(last.rows_count), age_days: Number(last.age_days) } : null,
    last_ok_age_days: lastOk ? Number(lastOk.age_days) : null };
}
/** Inside the backup tick: a check when none has run for 30 days (and only after today's backup exists). */
export async function restoreCheckTick() {
  if (!restoreCheckDb()) return null;
  const last = await queryOne(`SELECT started_at FROM db_restore_checks WHERE status IN ('ok','running') OR started_at > DATE_SUB(NOW(3), INTERVAL 1 DAY) ORDER BY started_at DESC LIMIT 1`);
  if (last && new Date(last.started_at).getTime() > Date.now() - 30 * 86_400_000) return null;
  return runRestoreCheck('auto');
}
let timer: NodeJS.Timeout | null = null;
export function startBackupWorker() {
  if (env.BACKUP_WORKER !== 'true' || timer) return;
  timer = setInterval(() => { void backupTick().then(() => restoreCheckTick()).catch((e) => logger.error({ err: e }, 'backup tick failed')); }, 10 * 60_000); timer.unref?.();
}
export function stopBackupWorker() { if (timer) clearInterval(timer); timer = null; }

// ------------------------------------------------------------------ Platform → Health → Database backups (super admin; mounted under opsRouter)
export const dbBackupRouter = Router();
dbBackupRouter.get('/', requireSuperAdmin, wrap(async (_req, res) => ok(res, { ...(await backupStatus()), restore_check: await restoreCheckStatus() })));
dbBackupRouter.post('/restore-check', requireSuperAdmin, wrap(async (req, res) => {
  const r = await runRestoreCheck('manual');
  if (!r) throw conflict('A restore check is already running. Try again later.', 'RUNNING');
  if ('skipped' in r) throw conflict(r.reason, 'NOT_CONFIGURED');
  await audit({ orgId: null, actor: req.user, action: 'platform.restore_check', entityType: 'db_restore_check', entityId: r.id, next: { status: r.status }, req });
  ok(res, { ...r, restore_check: await restoreCheckStatus() });
}));
dbBackupRouter.put('/settings', requireSuperAdmin, wrap(async (req, res) => {
  const b = parse(z.object({ enabled: z.boolean(), hour: z.number().int().min(0).max(23), keep_days: z.number().int().min(3).max(365) }), req.body);
  await exec(`UPDATE saas_settings SET backup_enabled = $1, backup_hour = $2, backup_keep_days = $3 WHERE id = 1`, [b.enabled ? 1 : 0, b.hour, b.keep_days]);
  await audit({ orgId: null, actor: req.user, action: 'platform.backup_settings', entityType: 'saas_settings', entityId: '1', next: b, req });
  ok(res, await backupStatus());
}));
dbBackupRouter.post('/run', requireSuperAdmin, wrap(async (req, res) => {
  const r = await runBackup('manual');
  if (!r) throw conflict('A backup is already running. Try again in a few minutes.', 'RUNNING');
  await audit({ orgId: null, actor: req.user, action: 'platform.backup_run', entityType: 'db_backup', entityId: String(r.id), next: { status: r.status }, req });
  ok(res, { ...r, status_now: await backupStatus() });
}));
