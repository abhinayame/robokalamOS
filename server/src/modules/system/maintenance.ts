import { sweepLiveSessions } from '../live/service.js';
import { env } from '../../config/env.js';
import { exec } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { sweepBucket } from './storage-move.js';
import { syllabusAlerts } from '../attendance/classlog.js';
import { runDriveBackup } from './drive-backup.js';

/**
 * Housekeeping. Only removes things that have no business value: expired sign-in sessions, uploads nobody attached,
 * old webhook payloads and long-read notifications. Learner records, scores, XP, attendance, audit logs and message
 * logs are never touched.
 */
export async function runMaintenance() {
  const r = {
    expired_sessions: (await exec(`DELETE FROM auth_sessions WHERE (expires_at < DATE_SUB(NOW(3), INTERVAL 7 DAY)) OR (revoked_at IS NOT NULL AND revoked_at < DATE_SUB(NOW(3), INTERVAL 30 DAY))`)).affectedRows,
    orphan_files: (await exec(`UPDATE files SET deleted_at = NOW(3), data = '' WHERE owner_type IS NULL AND deleted_at IS NULL AND created_at < DATE_SUB(NOW(3), INTERVAL 2 DAY)`)).affectedRows,
    old_imports: (await exec(`DELETE FROM import_jobs WHERE (status = 'previewed' AND created_at < DATE_SUB(NOW(3), INTERVAL 7 DAY)) OR (status IN ('completed','cancelled') AND finished_at < DATE_SUB(NOW(3), INTERVAL 180 DAY))`)).affectedRows,
    live_closed: await sweepLiveSessions(),
    old_emails: (await exec(`DELETE FROM email_outbox WHERE status IN ('sent','skipped','failed') AND created_at < DATE_SUB(NOW(3), INTERVAL 90 DAY)`)).affectedRows,
    old_resets: (await exec(`DELETE FROM password_resets WHERE expires_at < DATE_SUB(NOW(3), INTERVAL 7 DAY)`)).affectedRows,
    old_webhooks: (await exec(`DELETE FROM webhook_events WHERE received_at < DATE_SUB(NOW(3), INTERVAL 90 DAY)`)).affectedRows,
    read_notifications: (await exec(`DELETE FROM notifications WHERE read_at IS NOT NULL AND read_at < DATE_SUB(NOW(3), INTERVAL 180 DAY)`)).affectedRows,
    deleted_file_bytes: (await exec(`UPDATE files SET data = '' WHERE deleted_at IS NOT NULL AND deleted_at < DATE_SUB(NOW(3), INTERVAL 30 DAY) AND size_bytes > 0 AND LENGTH(data) > 0`)).affectedRows,
    // Phase 46: video uploads that were started but never finished, then bucket copies of long-deleted files
    unfinished_uploads: (await exec(`UPDATE files SET deleted_at = NOW(3) WHERE upload_status = 'pending' AND deleted_at IS NULL AND created_at < DATE_SUB(NOW(3), INTERVAL 1 DAY)`)).affectedRows,
    syllabus_alerts: await syllabusAlerts().catch((e) => { logger.warn({ err: e }, 'syllabus alerts failed'); return 0; }),
    bucket_objects_removed: await sweepBucket().catch((e) => { logger.warn({ err: e }, 'bucket clean-up failed'); return 0; }),
    // Phase 47: copy new files to Google Drive once a day (skipped when not connected or the last good run was under 20 hours ago)
    // Phase 54: stock managers hear once when an item drops to its reorder level
    low_stock_alerts: await (await import('../ops/workshopextras.js')).lowStockOnce().catch((e) => { logger.warn({ err: e }, 'low stock check failed'); return 0; }),
    school_renewal_reminders: await (await import('../ops/partnerbilling.js')).renewalRemindersOnce().catch((e) => { logger.warn({ err: e }, 'renewal reminders failed'); return 0; }),
    school_followups: await (await import('../ops/schoolpipeline.js')).followupRemindersOnce().then((r) => r.sent).catch((e) => { logger.warn({ err: e }, 'school follow-ups failed'); return 0; }),   // Phase 55
    drive_backup: await runDriveBackup().then((x) => (x ? x.copied : 0)).catch(() => 0),
    // Phase 64: the newest encrypted database backup to Drive as well, and the monthly backup e-mail
    drive_db_backup: await (await import('./drive-backup.js')).copyDbBackupToDrive().then((x) => (x?.drive_file_id ? 1 : 0)).catch((e) => { logger.warn({ err: e }, 'database copy to Drive failed'); return 0; }),
    backup_report: await (await import('../p64/backupreport.js')).backupReportOnce().then((x) => (x ? 1 : 0)).catch((e) => { logger.warn({ err: e }, 'backup report failed'); return 0; }),
  };
  logger.info(r, 'maintenance finished');
  return r;
}

let timer: NodeJS.Timeout | null = null;
export function startMaintenance() {
  if (env.MAINTENANCE !== 'true' || timer) return;
  const tick = () => runMaintenance().catch((e) => logger.error({ err: e }, 'maintenance failed'));
  setTimeout(tick, 60_000).unref();                                // shortly after start
  timer = setInterval(tick, 6 * 3600_000); timer.unref();
}
export function stopMaintenance() { if (timer) clearInterval(timer); timer = null; }
