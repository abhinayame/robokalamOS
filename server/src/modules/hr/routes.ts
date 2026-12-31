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
import { fieldRouter, fieldSelfRouter } from './field.js';
import { mySelfRouter, workRouter } from './workforce.js';
import { lifeMe, lifeRouter } from './lifecycle.js';
import { talentMe, talentRouter } from './talent.js';
import { payxMe, payxRouter } from './payx.js';
import { timexMe, timexRouter } from './timex.js';
import { growMe, growRouter } from './grow.js';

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
hrRoutes.use('/field', fieldRouter);           // Phase 59: beat plans, visit forms, areas, employee extras
hrRoutes.use('/field-me', fieldSelfRouter);     // Phase 59: my plan, nearby place, my team
hrRoutes.use('/work', workRouter);             // Phase 59: shifts, roster, swaps, leave calendar, tax, bonuses, ECR, targets, surveys
hrRoutes.use('/my', mySelfRouter);              // Phase 59: my roster, swaps, tax, statement, targets, surveys
hrRoutes.use('/life', lifeRouter);             // Phase 60: Form 16, loans, salary changes, assets, probation and notice
hrRoutes.use('/life-me', lifeMe);
hrRoutes.use('/talent', talentRouter);         // Phase 60: 360° feedback, pulse surveys
hrRoutes.use('/talent-me', talentMe);
hrRoutes.use('/payx', payxRouter);             // Phase 61: bank files, statutory challans, 24Q, 12BB, exit letters
hrRoutes.use('/payx-me', payxMe);
hrRoutes.use('/timex', timexRouter);           // Phase 61: timesheets, extra time, approval chains, travel, substitutes
hrRoutes.use('/timex-me', timexMe);
hrRoutes.use('/grow', growRouter);             // Phase 61: OKRs, 9-box, headcount, skills, milestones, exits, trainer profit
hrRoutes.use('/grow-me', growMe);
hrRoutes.use('/', hrRouter);
