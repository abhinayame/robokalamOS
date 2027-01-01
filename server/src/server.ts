import { startLmsReminders, stopLmsReminders } from './modules/lms/auto.js';
import { startPushWorker, stopPushWorker } from './modules/push/service.js';
import { startEmailWorker, stopEmailWorker } from './modules/email/outbox.js';
import { startSubstitutesWorker } from './modules/hr/timex.js';
import { startMilestonesWorker } from './modules/hr/grow.js';
import { createApp } from './app.js';
import { db as dbConfig, env } from './config/env.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { ensureSuperAdmin } from './lib/bootstrap.js';
import { logger } from './lib/logger.js';
import { startCommsWorker, stopCommsWorker } from './modules/comms/worker.js';
import { startMaintenance, stopMaintenance } from './modules/system/maintenance.js';
import { startTrackingWorker } from './modules/hr/tracking.js';
import { startExpiryWorker } from './modules/hr/workforce.js';
import { startP63Worker } from './modules/p63/index.js';
import { startLifecycleWorker } from './modules/hr/lifecycle.js';
import { startReminders, stopReminders } from './modules/reminders/engine.js';
import { startDemoFunnelWorker, stopDemoFunnelWorker } from './modules/demo/funnel.js';
import { resumeImports } from './modules/import/runner.js';
import { preflight } from './lib/preflight.js';
import { startEngageMonitor, stopEngageMonitor } from './modules/engage/connections.js';
import { startTemplateSync, stopTemplateSync } from './modules/engage/templates.js';
import { startCampaignSender, stopCampaignSender } from './modules/engage/campaigns.js';
import { startOutreachWorker, stopOutreachWorker } from './modules/bots/outreach.js';
import { startRateSync, stopRateSync } from './modules/engage/pricing.js';
import { startWorkflowWorker, stopWorkflowWorker } from './modules/engage/workflows.js';
import { startDeliveryWorker, stopDeliveryWorker } from './modules/engage/developers.js';
import { startReportWorker, stopReportWorker } from './modules/engage/reports.js';
import { startBillingWorker, stopBillingWorker } from './modules/billing/index.js';
import { startOpsMonitor, stopOpsMonitor } from './modules/system/ops.js';
import { startBackupWorker, stopBackupWorker } from './modules/system/dbbackup.js';

import { startBirthdayWorker, stopBirthdayWorker } from './modules/family/birthdays.js';

async function main() {
  // Hosts such as Hostinger start the app with a single command, so the server prepares its own database.
  // Both steps are idempotent and migrations are guarded by a database lock.
  if (env.AUTO_MIGRATE === 'true') {
    const applied = await migrate((m) => logger.info(m));
    if (applied.length) logger.info(`Applied ${applied.length} migration(s)`);
    await ensureSuperAdmin((m) => logger.info(m));
  }
  const findings = preflight();
  for (const f of findings) logger[f.level === 'error' ? 'error' : 'warn'](`[config] ${f.code}: ${f.message}`);
  if (findings.some((f) => f.level === 'error')) throw new Error('Unsafe production configuration (see the [config] lines above). Fix it and restart.');
  const app = createApp();
  const server = app.listen(env.PORT, () => logger.info(`Robokalam Learner OS API listening on :${env.PORT} (${env.NODE_ENV})`));

  startCommsWorker();
  startEngageMonitor();
  startTemplateSync();                   // Meta template approvals, if a webhook is missed
  startCampaignSender();
  startOutreachWorker();                 // Phase 53: scheduled messages and follow-up reminders
  startRateSync();                       // Phase 50: Meta's published rate card, once a day
  startWorkflowWorker();
  startDeliveryWorker();                 // Phase 43: outgoing webhooks
  startReportWorker();                   // Phase 43: scheduled reports
  startBillingWorker();                  // Phase 44: usage history
  startOpsMonitor();                     // Phase 44: alert rules
  startBackupWorker();                   // Phase 54: daily database backup
  startReminders();
  startDemoFunnelWorker();
  startBirthdayWorker();                 // Phase 48: birthday wishes (only schools that turned them on)
  startEmailWorker();
  startSubstitutesWorker();               // Phase 61: take substitutes off batches after the class
  startMilestonesWorker();                // Phase 61: anniversaries, milestones, certificate expiry
  startPushWorker();
  startLmsReminders();
  void resumeImports().catch((e) => logger.error({ err: e }, 'could not resume imports'));
  startMaintenance();
  startTrackingWorker();                 // Phase 58: no-signal alerts for tracked staff, old points deleted
  startLifecycleWorker();                // Phase 60: probation, notice, settlement deadline, salary changes, pulse rounds
  startExpiryWorker();                   // Phase 59: document and contract expiry reminders
  startP63Worker();                      // Phase 63: SMS fallback and A/B test winners

  const shutdown = (sig: string) => {
    logger.info(`${sig} received, shutting down`);
    stopCommsWorker(); stopBirthdayWorker();
    stopEngageMonitor(); stopTemplateSync();
    stopCampaignSender(); stopRateSync(); stopOutreachWorker();
    stopWorkflowWorker();
    stopDeliveryWorker();
    stopReportWorker(); stopBillingWorker(); stopOpsMonitor(); stopBackupWorker();
    stopReminders(); stopDemoFunnelWorker();
    stopEmailWorker();
    stopPushWorker();
    stopLmsReminders();
    stopMaintenance();
    server.close(() => pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('uncaughtException', (e) => { logger.fatal({ err: e }, 'uncaughtException: exiting so the host restarts the app'); setTimeout(() => process.exit(1), 200); });
process.on('unhandledRejection', (e) => logger.error({ err: e }, 'unhandledRejection'));
main().catch((e) => {
  logger.error({ err: e }, 'Startup failed');
  // Never prints the password — only its length, so stray spaces / empty values are obvious.
  const target = `[tried: host="${dbConfig.host}" port=${dbConfig.port} user="${dbConfig.user}" database="${dbConfig.database}" password_length=${dbConfig.password.length}]`;
  const hint = e?.errno === 1045 ? ' → The database rejected the login. Check DB_USER / DB_PASSWORD, that the user is attached to the database, and — if DB_HOST is not localhost — that Remote MySQL allows this server (hPanel → Databases → Remote MySQL).'
    : e?.errno === 1049 ? ' → Unknown database: check DB_NAME.'
    : e?.code === 'ECONNREFUSED' || e?.code === 'ENOTFOUND' ? ' → Cannot reach the database server: check DB_HOST (try 127.0.0.1 or the host shown in hPanel).' : '';
  console.error(`Startup failed: ${e?.message ?? e}${hint} ${target}`);
  process.exit(1);
});
