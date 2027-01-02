import { exec, query, queryOne } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { queueMessage, validEmail } from '../email/outbox.js';

/**
 * Phase 64 (8): the monthly backup e-mail for the platform owner. Sent once a month (from the 1st, by the maintenance run) to
 * Platform → alert e-mails, else to the super admins. It reports real records only: the backups made last month, whether each was
 * read back, copied off the server and copied to Google Drive, and the last restore check. Nothing is claimed that was not recorded.
 */
export async function backupReportOnce(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const month = ist.toISOString().slice(0, 7);
  if (await queryOne(`SELECT 1 AS x FROM backup_report_sends WHERE month = $1`, [month])) return null;
  const ss = await queryOne(`SELECT alert_emails FROM saas_settings WHERE id = 1`).catch(() => null);
  let to = String(ss?.alert_emails ?? '').split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter((e) => validEmail(e));
  if (!to.length) to = (await query(`SELECT u.email FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id AND r.code = 'super_admin' WHERE u.status = 'active' AND u.deleted_at IS NULL LIMIT 5`))
    .map((r: any) => String(r.email).toLowerCase()).filter((e) => validEmail(e));
  if (!to.length) return null;
  const claim: any = await exec(`INSERT IGNORE INTO backup_report_sends (month, sent_to) VALUES ($1, $2)`, [month, to.join(',').slice(0, 500)]);
  if (!claim?.affectedRows) return null;
  const b = await queryOne(`SELECT COUNT(*) AS made, COALESCE(SUM(status = 'ok'), 0) AS good, COALESCE(SUM(status = 'failed'), 0) AS failed,
      COALESCE(SUM(verify_status = 'ok'), 0) AS verified, COALESCE(SUM(remote_key IS NOT NULL), 0) AS offsite, COALESCE(SUM(drive_file_id IS NOT NULL), 0) AS in_drive
      FROM db_backups WHERE started_at >= DATE_SUB(NOW(3), INTERVAL 1 MONTH)`);
  const last = await queryOne(`SELECT file_name, bytes, finished_at, verify_status, remote_key IS NOT NULL AS offsite, drive_file_id IS NOT NULL AS in_drive FROM db_backups WHERE status = 'ok' ORDER BY id DESC LIMIT 1`);
  const rc = await queryOne(`SELECT status, tables_count, rows_count, error, finished_at, started_at FROM db_restore_checks ORDER BY started_at DESC LIMIT 1`).catch(() => null);
  const ok = Number(b?.good ?? 0) > 0 && Number(b?.failed ?? 0) === 0 && rc?.status === 'ok';
  const paragraphs = [
    `Backups in the last month: ${Number(b?.made ?? 0)} made, ${Number(b?.good ?? 0)} good, ${Number(b?.failed ?? 0)} failed.`,
    `Read back in full: ${Number(b?.verified ?? 0)} · copied to the file store: ${Number(b?.offsite ?? 0)} · copied to Google Drive: ${Number(b?.in_drive ?? 0)}.`,
    last ? `Newest good backup: ${last.file_name} (${Math.round(Number(last.bytes ?? 0) / 1e5) / 10} MB) at ${new Date(last.finished_at).toISOString().replace('T', ' ').slice(0, 16)} UTC${Number(last.in_drive) ? ', also in Google Drive' : ''}.` : 'There is no good backup yet.',
    rc ? (rc.status === 'ok' ? `Last restore check: passed on ${new Date(rc.finished_at).toISOString().slice(0, 10)}, ${Number(rc.tables_count)} tables and ${Number(rc.rows_count)} rows restored into the scratch database.`
      : `Last restore check: ${rc.status}${rc.error ? ` (${String(rc.error).slice(0, 200)})` : ''}.`) : 'No restore check has run yet (set RESTORE_CHECK_DATABASE to turn it on).',
  ];
  await queueMessage({ orgId: null, orgName: 'Robokalam OS', to: to[0]!, subject: `${ok ? '✅' : '⚠️'} Monthly backup report ${month}`, title: `Backup report for ${month}`, paragraphs, category: 'transactional',
    button: { label: 'Open Platform → Health', url: `${appUrl()}/platform` }, dedupeKey: `backup-report:${month}:${to[0]}` });
  for (const extra of to.slice(1)) await queueMessage({ orgId: null, orgName: 'Robokalam OS', to: extra, subject: `${ok ? '✅' : '⚠️'} Monthly backup report ${month}`, title: `Backup report for ${month}`, paragraphs, category: 'transactional', dedupeKey: `backup-report:${month}:${extra}` });
  return { month, to: to.length, ok };
}
