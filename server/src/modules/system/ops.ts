import type { Request, Response } from 'express';
import { Router } from 'express';
import { driveRouter } from './drive-backup.js';
import { env } from '../../config/env.js';
import { exec, query, queryOne } from '../../db/pool.js';
import { ok, wrap } from '../../lib/http.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { counters, snapshot } from '../../lib/metrics.js';
import { requireSuperAdmin } from '../../middleware/auth.js';

/**
 * Phase 44 monitoring. Background workers report a heartbeat; alert rules run every five minutes and e-mail the platform's alert
 * addresses when a rule starts or stops firing; a Prometheus endpoint (/metrics, bearer METRICS_TOKEN) exposes the same numbers to an
 * outside monitor; and Platform → Health shows them. Every number comes from the process counters or the database, never estimated.
 */
const lastWrite = new Map<string, number>();
/** A worker finished a pass. Written to the database at most once a minute per worker. */
export async function beat(name: string, info?: string) {
  const now = Date.now(); if (now - (lastWrite.get(name) ?? 0) < 60_000) return; lastWrite.set(name, now);
  try { await exec(`INSERT INTO worker_heartbeats (name, beat_at, info) VALUES ($1, NOW(3), $2) ON DUPLICATE KEY UPDATE beat_at = NOW(3), info = VALUES(info)`, [name, info?.slice(0, 200) ?? null]); }
  catch (e) { logger.warn({ err: e, worker: name }, 'heartbeat not written'); }
}
export const resetBeats = () => lastWrite.clear();

const n = async (sql: string, p: unknown[] = []) => Number((await queryOne(sql, p))?.n ?? 0);
export async function queues() {
  return {
    email_pending: await n(`SELECT COUNT(*) AS n FROM email_outbox WHERE status IN ('pending','sending')`),
    email_oldest_pending_min: await n(`SELECT COALESCE(TIMESTAMPDIFF(MINUTE, MIN(created_at), NOW(3)), 0) AS n FROM email_outbox WHERE status = 'pending'`),
    campaign_sending_stuck: await n(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE status = 'sending' AND claimed_at < DATE_SUB(NOW(3), INTERVAL 15 MINUTE)`),
    campaign_pending: await n(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE status = 'pending'`),
    webhook_pending_overdue: await n(`SELECT COUNT(*) AS n FROM dev_deliveries WHERE status = 'pending' AND next_at < DATE_SUB(NOW(3), INTERVAL 10 MINUTE)`),
    webhook_dead_1h: await n(`SELECT COUNT(*) AS n FROM dev_deliveries WHERE status = 'dead' AND created_at > DATE_SUB(NOW(3), INTERVAL 1 HOUR)`),
    workflow_failed_1h: await n(`SELECT COUNT(*) AS n FROM wf_runs WHERE status IN ('failed','dead') AND started_at > DATE_SUB(NOW(3), INTERVAL 1 HOUR)`),
  };
}
export async function heartbeats() {
  return (await query(`SELECT name, beat_at, info, TIMESTAMPDIFF(SECOND, beat_at, NOW(3)) AS age_s FROM worker_heartbeats ORDER BY name`)).map((h: any) => ({ ...h, age_s: Number(h.age_s) }));
}
async function dbMs() { const t = Date.now(); await query('SELECT 1'); return Date.now() - t; }

// ------------------------------------------------------------------ alert rules
let prev = { total: 0, err: 0 };
export interface RuleResult { rule: string; firing: boolean; value: number; detail: string }
export async function evaluate(): Promise<RuleResult[]> {
  const c = counters(); const total = c.total - prev.total; const err = (c.byClass['5xx'] ?? 0) - prev.err; prev = { total: c.total, err: c.byClass['5xx'] ?? 0 };
  const q = await queues(); const hb = await heartbeats(); const db = await dbMs();
  const stale = hb.filter((h) => h.age_s > 15 * 60 && h.age_s < 7 * 86_400);   // a worker that ran this week but not in the last 15 minutes
  const rate = total ? (err / total) * 100 : 0;
  // Phase 54: the database backup the app makes itself, and Razorpay's webhook
  const bk = await (await import('./dbbackup.js')).backupStatus();
  const bkAge = bk.last_ok ? bk.last_ok.age_min : null;
  const rc = await (await import('./dbbackup.js')).restoreCheckStatus();   // Phase 55: the monthly restore check (only when it is set up)
  const rzp = await queryOne(`SELECT (SELECT COUNT(*) FROM webhook_events WHERE provider = 'razorpay' AND received_at > DATE_SUB(NOW(3), INTERVAL 14 DAY)) AS hooks,
      (SELECT COUNT(*) FROM payment_links WHERE created_at > DATE_SUB(NOW(3), INTERVAL 14 DAY)) + (SELECT COUNT(*) FROM school_workshops WHERE quote_sent_at > DATE_SUB(NOW(3), INTERVAL 14 DAY))
      + (SELECT COUNT(*) FROM partner_invoices WHERE pay_url IS NOT NULL AND created_at > DATE_SUB(NOW(3), INTERVAL 14 DAY)) AS links`);
  const hooks = Number(rzp?.hooks ?? 0); const links = Number(rzp?.links ?? 0);
  return [
    { rule: 'server_errors', firing: total >= 20 && rate > 5, value: Math.round(rate * 10) / 10, detail: `${err} of ${total} requests failed with a server error since the last check (${rate.toFixed(1)}%).` },
    { rule: 'database_slow', firing: db > 1000, value: db, detail: `The database took ${db} ms to answer SELECT 1.` },
    { rule: 'email_backlog', firing: q.email_oldest_pending_min > 30, value: q.email_oldest_pending_min, detail: `${q.email_pending} e-mails waiting; the oldest for ${q.email_oldest_pending_min} minutes.` },
    { rule: 'whatsapp_stuck', firing: q.campaign_sending_stuck > 0, value: q.campaign_sending_stuck, detail: `${q.campaign_sending_stuck} campaign messages have been "sending" for over 15 minutes.` },
    { rule: 'webhooks_overdue', firing: q.webhook_pending_overdue > 50, value: q.webhook_pending_overdue, detail: `${q.webhook_pending_overdue} webhook deliveries are over 10 minutes late.` },
    { rule: 'workflow_failures', firing: q.workflow_failed_1h > 20, value: q.workflow_failed_1h, detail: `${q.workflow_failed_1h} workflow runs failed in the last hour.` },
    { rule: 'backup_missing', firing: bk.settings.enabled && (bkAge === null ? bk.recent.length > 0 || !bk.passphrase_set : bkAge > 26 * 60), value: bkAge ?? -1,
      detail: !bk.passphrase_set ? 'Database backups are not running: BACKUP_PASSPHRASE is not set on the server.' : bkAge === null ? 'No database backup has succeeded yet.' : `The last good database backup is ${Math.round(bkAge / 60)} hours old.` },
    { rule: 'backup_failed', firing: bk.last?.status === 'failed', value: bk.last?.status === 'failed' ? 1 : 0, detail: bk.last?.status === 'failed' ? `The last database backup failed: ${bk.last.error ?? 'unknown error'}` : 'The last database backup worked.' },
    { rule: 'backup_unreadable', firing: bk.last_ok?.verify_status === 'failed', value: bk.last_ok?.verify_status === 'failed' ? 1 : 0, detail: bk.last_ok?.verify_status === 'failed' ? `The newest backup could not be read back: ${bk.last_ok.verify_note ?? ''}` : 'The newest backup reads back in full.' },
    { rule: 'razorpay_webhook_silent', firing: links >= 3 && hooks === 0, value: links, detail: `${links} Razorpay payment links were made in the last 14 days but no Razorpay webhook has arrived, so payments cannot be marked paid. Check the webhook address and secret in Razorpay.` },
    { rule: 'restore_check_failed', firing: rc.configured && rc.last?.status === 'failed', value: rc.last?.status === 'failed' ? 1 : 0, detail: rc.last?.status === 'failed' ? `The last restore check failed: ${rc.last.error ?? 'unknown error'}` : 'The last restore check worked.' },
    { rule: 'restore_check_overdue', firing: rc.configured && bk.last_ok != null && (rc.last_ok_age_days ?? 999) > 35 && (rc.last?.age_days ?? 999) > 1, value: rc.last_ok_age_days ?? -1,
      detail: rc.last_ok_age_days == null ? 'No restore check has succeeded yet.' : `The last successful restore check was ${rc.last_ok_age_days} days ago.` },
    { rule: 'worker_stopped', firing: stale.length > 0, value: stale.length, detail: stale.length ? `No heartbeat for over 15 minutes from: ${stale.map((s) => s.name).join(', ')}.` : 'All workers reported in the last 15 minutes.' },
  ];
}
/** Run the rules, open or close alerts, and e-mail the alert addresses on every change. */
export async function runAlertsOnce() {
  const results = await evaluate(); const changes: { rule: string; to: 'firing' | 'resolved'; detail: string }[] = [];
  for (const r of results) {
    const open = await queryOne(`SELECT id FROM ops_alerts WHERE rule = $1 AND status = 'firing' ORDER BY id DESC LIMIT 1`, [r.rule]);
    if (r.firing && !open) { await exec(`INSERT INTO ops_alerts (rule, detail, value) VALUES ($1,$2,$3)`, [r.rule, r.detail.slice(0, 500), r.value]); changes.push({ rule: r.rule, to: 'firing', detail: r.detail }); }
    else if (r.firing && open) await exec(`UPDATE ops_alerts SET detail = $2, value = $3 WHERE id = $1`, [open.id, r.detail.slice(0, 500), r.value]);
    else if (!r.firing && open) { await exec(`UPDATE ops_alerts SET status = 'resolved', resolved_at = NOW(3) WHERE id = $1`, [open.id]); changes.push({ rule: r.rule, to: 'resolved', detail: r.detail }); }
  }
  if (changes.length) {
    const to = String((await queryOne(`SELECT alert_emails FROM saas_settings WHERE id = 1`))?.alert_emails ?? '').split(/[,\s]+/).filter(Boolean);
    const { queueMessage } = await import('../email/outbox.js');
    for (const ch of changes) {
      logger[ch.to === 'firing' ? 'error' : 'info']({ alert: ch.rule, state: ch.to }, ch.detail);
      for (const addr of to) await queueMessage({ orgId: null, orgName: 'Robokalam OS', to: addr, subject: `${ch.to === 'firing' ? '🔴 Alert' : '✅ Resolved'}: ${ch.rule.replace(/_/g, ' ')}`, title: ch.to === 'firing' ? 'Something needs attention' : 'Back to normal',
        paragraphs: [ch.detail, 'Open Robokalam OS → Platform health for details.'], category: 'transactional', dedupeKey: `ops:${ch.rule}:${ch.to}:${Date.now()}` });
    }
  }
  await (await import('./orgalerts.js')).runOrgAlertsOnce().catch((e) => logger.warn({ err: e }, 'organization alerts failed'));
  await beat('alerts');
  return { results, changes };
}
let timer: NodeJS.Timeout | null = null;
export function startOpsMonitor() { if (timer) return; timer = setInterval(() => { void runAlertsOnce().catch((e) => logger.warn({ err: e }, 'alert pass failed')); }, 5 * 60_000); timer.unref?.(); }
export function stopOpsMonitor() { if (timer) clearInterval(timer); timer = null; }

// ------------------------------------------------------------------ Prometheus text
export async function metricsHandler(req: Request, res: Response) {
  const tok = env.METRICS_TOKEN; const got = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
  const crypto = await import('node:crypto');
  if (!tok || !got || got.length !== tok.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(tok))) return void res.status(404).type('text/plain').send('Not found');
  const c = counters(); const q = await queues(); const hb = await heartbeats(); const db = await dbMs(); const mem = process.memoryUsage();
  const L: string[] = [];
  const g = (name: string, help: string, type: 'gauge' | 'counter', rows: [string, number][]) => { L.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`); for (const [lbl, v] of rows) L.push(`${name}${lbl} ${v}`); };
  g('rkos_http_requests_total', 'HTTP requests by status class', 'counter', Object.entries(c.byClass).map(([k, v]) => [`{class="${k}"}`, v]));
  L.push('# HELP rkos_http_request_duration_ms Request duration', '# TYPE rkos_http_request_duration_ms histogram');
  let acc = 0; c.bounds.forEach((b, i) => { acc += c.buckets[i]!; L.push(`rkos_http_request_duration_ms_bucket{le="${b}"} ${acc}`); }); acc += c.buckets[c.bounds.length]!; L.push(`rkos_http_request_duration_ms_bucket{le="+Inf"} ${acc}`, `rkos_http_request_duration_ms_count ${c.total}`);
  g('rkos_queue', 'Work waiting in queues', 'gauge', Object.entries(q).map(([k, v]) => [`{queue="${k}"}`, v]));
  g('rkos_worker_heartbeat_age_seconds', 'Seconds since each background worker last finished a pass', 'gauge', hb.map((h) => [`{worker="${h.name}"}`, h.age_s]));
  g('rkos_db_ping_ms', 'Database round trip for SELECT 1', 'gauge', [['', db]]);
  g('rkos_alerts_firing', 'Alert rules currently firing', 'gauge', [['', await n(`SELECT COUNT(*) AS n FROM ops_alerts WHERE status = 'firing'`)]]);
  g('rkos_process_resident_memory_bytes', 'Resident memory', 'gauge', [['', mem.rss]]);
  g('rkos_process_uptime_seconds', 'Process uptime', 'gauge', [['', Math.round(process.uptime())]]);
  res.type('text/plain; version=0.0.4').send(`${L.join('\n')}\n`);
}

// ------------------------------------------------------------------ Platform → Health (super admin)
export const opsRouter = Router();
opsRouter.use(requireSuperAdmin);
opsRouter.get('/health', wrap(async (_req, res) => {
  const orgs = await queryOne(`SELECT COUNT(*) AS n, SUM(status = 'active') AS active FROM organizations WHERE deleted_at IS NULL`);
  const subs = await query(`SELECT status, COUNT(*) AS n FROM org_subscriptions GROUP BY status`);
  ok(res, {
    database_ms: await dbMs(), queues: await queues(), heartbeats: await heartbeats(), traffic: snapshot(),
    alerts: { firing: await query(`SELECT * FROM ops_alerts WHERE status = 'firing' ORDER BY fired_at DESC`), recent: await query(`SELECT * FROM ops_alerts WHERE status = 'resolved' ORDER BY resolved_at DESC LIMIT 20`) },
    alert_emails: (await queryOne(`SELECT alert_emails FROM saas_settings WHERE id = 1`))?.alert_emails ?? null,
    organizations: { total: Number(orgs?.n ?? 0), active: Number(orgs?.active ?? 0), by_subscription: subs.map((s: any) => ({ status: s.status, count: Number(s.n) })) },
    prometheus: { enabled: !!env.METRICS_TOKEN, path: '/metrics' },
    process: { uptime_s: Math.round(process.uptime()), rss_mb: Math.round(process.memoryUsage().rss / 1048576), node: process.version },
    storage: { ...(await (await import('./storage-move.js')).storageStatus()), provider: (await import('../../lib/objstore.js')).storeProvider() },                     // Phase 46: files in the database vs the bucket
    auth_cache: (await import('../../lib/auth-cache.js')).authCacheStats(),
    db_backup: await (await import('./dbbackup.js')).backupStatus(),                          // Phase 54: the app's own database backups                    // Phase 46: sign-in cache hits on this server
  });
}));
opsRouter.post('/health/check', wrap(async (_req, res) => ok(res, await runAlertsOnce())));
// Phase 47: nightly backup of uploaded files to Google Drive (connect, status, run now, disconnect)
opsRouter.use('/backup', driveRouter);
// Phase 54: the database backup the app makes every day (status, settings, back up now)
opsRouter.use('/db-backup', (req, res, next) => { void import('./dbbackup.js').then((m) => m.dbBackupRouter(req, res, next)).catch(next); });
// Phase 46: check the file storage bucket end to end (write, read, signed links, CORS). Touches only its own test files.
opsRouter.post('/storage/check', wrap(async (_req, res) => ok(res, await (await import('./storage-check.js')).storageCheck())));
// Phase 46: copy files kept in the database to the bucket from inside the running app (for hosts like Hostinger's Node.js apps,
// where the settings exist only in the app, so `npm run storage:move` from a terminal would not see them). At most `max` files per
// press so the request stays short; press again for the rest. Same checked copy as the command: a file is cleared from the database
// only after its copy in the bucket was read back and matched. One run at a time per server.
let moving = false;
opsRouter.post('/storage/move', wrap(async (req, res) => {
  const { storeOn } = await import('../../lib/objstore.js');
  if (!storeOn()) throw badRequest('Set up the bucket first, then press Check storage.');
  if (moving) throw conflict('A move is already running. Wait for it to finish.', 'BUSY');
  const max = Math.min(Math.max(Number(req.body?.max) || 200, 1), 500);
  moving = true;
  try {
    const m = await import('./storage-move.js');
    const result = await m.moveToBucket({ max });
    await audit({ orgId: null, actor: req.user, action: 'storage.moved', entityType: 'storage', next: result, req });
    ok(res, { ...result, left: await m.storageStatus() });
  } finally { moving = false; }
}));
