import { Router } from 'express';
import { hrRouter } from './admin.js';
import { analyticsRouter } from './analytics.js';
import { payrollRouter, recognitionAdmin } from './payroll.js';
import { hrFileRouter, selfRouter } from './self.js';

/** Phase 56: HRMS SJ, mounted at /api/hr. */
export const hrRoutes = Router();
hrRoutes.use('/me', selfRouter);
hrRoutes.use('/files', hrFileRouter);
hrRoutes.use('/payroll', payrollRouter);
hrRoutes.use('/recognition', recognitionAdmin);
hrRoutes.use('/analytics', analyticsRouter);
hrRoutes.use('/', hrRouter);
