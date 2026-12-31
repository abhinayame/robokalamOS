import { Router } from 'express';
import { hrRouter } from './admin.js';
import { analyticsRouter } from './analytics.js';
import { payrollRouter, recognitionAdmin } from './payroll.js';
import { hrFileRouter, selfRouter } from './self.js';
import { hiringRouter } from './hiring.js';
import { lettersRouter } from './letters.js';
import { moneyRouter } from './money.js';
import { peopleRouter } from './people.js';
import { placesRouter } from './places.js';
import { trackSelfRouter, trackingRouter } from './tracking.js';

/** Phase 56: HRMS SJ, mounted at /api/hr. */
export const hrRoutes = Router();
hrRoutes.use('/me', selfRouter);
hrRoutes.use('/files', hrFileRouter);
hrRoutes.use('/payroll', payrollRouter);
hrRoutes.use('/recognition', recognitionAdmin);
hrRoutes.use('/analytics', analyticsRouter);
hrRoutes.use('/places', placesRouter);          // Phase 57: work locations and attendance machines
hrRoutes.use('/money', moneyRouter);            // Phase 57: claims, advances, settlement, bank file, payslip PDF
hrRoutes.use('/people', peopleRouter);          // Phase 57: checklists, reviews, training, org chart, helpdesk
hrRoutes.use('/hiring', hiringRouter);          // Phase 57: jobs, candidates, interviews, hire
hrRoutes.use('/letters', lettersRouter);        // Phase 57: letter templates and signing
hrRoutes.use('/track-me', trackSelfRouter);     // Phase 58: my tracking, visits, selfie
hrRoutes.use('/tracking', trackingRouter);      // Phase 58: live map, routes, travel report, allowance
hrRoutes.use('/', hrRouter);
