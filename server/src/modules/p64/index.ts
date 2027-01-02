import { Router } from 'express';
import { logger } from '../../lib/logger.js';
import { alertsRouter, ownerAlertsTick } from './alerts.js';
import { callsRouter, fillSmartfloRecordingsOnce, publicCalls, runCallSummariesOnce } from './calls.js';
import { emiRouter, publicEmi } from './emi.js';
import { leadAdsRouter } from './leadads.js';
import { adAutopilotTick, adPilotRouter } from '../adpilot/index.js';
import { lessonsRouter } from './lessons.js';
import { ptmRouter, publicPtm, runPtmRemindersOnce } from './ptm.js';
import { publicTermReport, termReportRouter } from './termreport.js';

/** Phase 64: cloud calling + AI call summaries, Meta Lead Ads (in the Meta webhook), EMI, parent–teacher meetings, lesson plans, term reports, owner alerts. */
export const p64Staff = Router();
p64Staff.use('/calls', callsRouter);
p64Staff.use('/emi', emiRouter);
p64Staff.use('/ptm', ptmRouter);
p64Staff.use('/lesson-plans', lessonsRouter);
p64Staff.use('/term-reports', termReportRouter);
p64Staff.use('/owner-alerts', alertsRouter);
p64Staff.use('/lead-ads', leadAdsRouter);
p64Staff.use('/ad-autopilot', adPilotRouter);

export const p64Public = Router();
p64Public.use('/calls', publicCalls);
p64Public.use(publicPtm);
p64Public.use(publicEmi);
p64Public.use(publicTermReport);

/** From the one-minute background loop. */
export async function runP64Once() {
  await fillSmartfloRecordingsOnce().catch((e) => { logger.warn({ err: e?.message }, 'smartflo recordings failed'); });
  const s = await runCallSummariesOnce().catch((e) => { logger.warn({ err: e?.message }, 'call summaries failed'); return null; });
  if (s?.done || s?.failed) logger.info(s, 'call summaries');
  const r = await runPtmRemindersOnce().catch((e) => { logger.warn({ err: e?.message }, 'ptm reminders failed'); return null; });
  if (r?.sent) logger.info(r, 'parent–teacher meeting reminders');
  const ap = await adAutopilotTick().catch((e) => { logger.warn({ err: e?.message }, 'ad autopilot failed'); return null; });
  if (ap?.actions) logger.info(ap, 'ad autopilot');
  const a = await ownerAlertsTick().catch((e) => { logger.warn({ err: e?.message }, 'owner alerts failed'); return null; });
  if (a?.raised) logger.info(a, 'owner alerts raised');
}
