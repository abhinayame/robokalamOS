import { Router } from 'express';
import { requireOrg } from '../../middleware/auth.js';
import { p63EngageRouter } from './engage.js';
import { p63GrowthPublic, p63GrowthRouter } from './growth.js';
import { p63LearningPublic, p63LearningRouter } from './learning.js';
import { p63MoneyRouter } from './money.js';
import { p63OpsDevice, p63OpsRouter } from './ops.js';
import { p63PlatformNoOrg, p63PlatformPublic, p63PlatformRouter } from './platform.js';

/** Phase 63: the 30 features (see docs/PHASE-63-FEATURES.md). Signed-in routes live under /api/p63, public ones under /api/public. */
export const p63Router = Router();
p63Router.use(p63PlatformNoOrg);
p63Router.use(requireOrg);
p63Router.use(p63EngageRouter, p63GrowthRouter, p63LearningRouter, p63MoneyRouter, p63OpsRouter, p63PlatformRouter);

export const p63Public = Router();
p63Public.use(p63GrowthPublic, p63LearningPublic, p63OpsDevice, p63PlatformPublic);

/** Background work: SMS fallback for numbers not on WhatsApp, and sending A/B winners. Every 5 minutes. */
export function startP63Worker() {
  if (process.env.NODE_ENV === 'test') return;
  const tick = async () => {
    const { runSmsFallbackOnce, runAbTestsOnce } = await import('./engage.js');
    await runSmsFallbackOnce().catch((e) => console.error('[p63] sms fallback', e?.message ?? e));
    await runAbTestsOnce().catch((e) => console.error('[p63] a/b tests', e?.message ?? e));
    await (await import('../system/ops.js')).beat('p63');
  };
  setTimeout(() => void tick(), 60_000).unref();
  setInterval(() => void tick(), 5 * 60_000).unref();
}
