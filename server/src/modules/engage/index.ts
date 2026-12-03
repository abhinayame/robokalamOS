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
export default router;

setConnectionHooks({
  resolve: (to, session) => resolveSender(to, session),
  send: (c, to, payload) => sendRaw(c, to, payload),
  hasSession: () => orgHasSession(currentCtx().orgId),
  hasAny: () => orgHasAny(currentCtx().orgId),
});
