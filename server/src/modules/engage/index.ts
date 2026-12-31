import { Router } from 'express';
import { requireOrg } from '../../middleware/auth.js';
import { setConnectionHooks } from '../comms/aisensy.js';
import { connRouter, orgHasAny, orgHasSession, resolveSender } from './connections.js';
import { currentCtx } from './context.js';
import { overviewRouter } from './overview.js';
import { sendRaw } from './providers.js';
import { tplRouter } from './templates.js';
import { contactsRouter } from './contacts.js';
import { inboxRouter } from './inbox.js';
import { campaignsRouter } from './campaigns.js';
import { workflowsRouter } from './workflows.js';
import { agentsRouter } from './agents.js';
import { shopRouter } from './shop/index.js';
import { linksRouter } from './links.js';
import { formsRouter } from './forms.js';
import { reportsRouter } from './reports.js';
import { devRouter } from './developers.js';
import { sendRulesRouter } from './sendrules.js';
import { revampRouter } from './revamp.js';

/** Phase 38: WhatsApp Engage (mounted at /api/engage). */
const router = Router();
router.use(requireOrg);
router.use(overviewRouter);
router.use(connRouter);
router.use(tplRouter);
router.use(contactsRouter);   // Phase 39
router.use(inboxRouter);
router.use(campaignsRouter);  // Phase 40
router.use(workflowsRouter);  // Phase 41
router.use(agentsRouter);     // Phase 42
router.use(shopRouter);       // Phase 43: catalog, orders, payment links, stores
router.use(linksRouter);      // Phase 43: click-to-chat links, QR codes, website button
router.use(formsRouter);      // Phase 43: WhatsApp form responses
router.use(reportsRouter);    // Phase 43: unified report (CSV, Excel, PDF) and schedules
router.use(devRouter);        // Phase 43: API keys and outgoing webhooks
router.use(sendRulesRouter);  // Phase 51: quiet hours, frequency cap, satisfaction survey, AI template writer
router.use(revampRouter);     // Phase 62: keywords & auto-replies, usage & spend, business profile, tags, API and e-mail campaigns
export default router;

setConnectionHooks({
  resolve: (to, session) => resolveSender(to, session),
  send: (c, to, payload) => sendRaw(c, to, payload),
  hasSession: () => orgHasSession(currentCtx().orgId),
  hasAny: () => orgHasAny(currentCtx().orgId),
});
