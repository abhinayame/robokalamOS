import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { corsOrigins, env, isProd } from './config/env.js';
import { query } from './db/pool.js';
import { logger } from './lib/logger.js';
import compression from 'compression';
import { observe } from './middleware/observe.js';
import { healthRouter, systemRouter } from './modules/system/routes.js';
import { authenticate } from './middleware/auth.js';
import { csrfProtection } from './middleware/csrf.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import authRoutes from './modules/auth/routes.js';
import batchRoutes from './modules/batches/routes.js';
import bulkRoutes from './modules/bulk/routes.js';
import catalogRoutes from './modules/catalog/routes.js';
import classroomRoutes from './modules/classroom/routes.js';
import { assignmentsRouter, submissionsRouter } from './modules/classroom/assignments.js';
import { assessmentRouter, scoresRouter } from './modules/assessment/routes.js';
import { quizzesRouter } from './modules/assessment/quizzes.js';
import gamificationRoutes from './modules/gamification/routes.js';
import { attendanceRouter, sessionsRouter } from './modules/attendance/routes.js';
import { classLogAdmin, classLogRouter, syllabusRouter } from './modules/attendance/classlog.js';
import notificationRoutes from './modules/notifications/routes.js';
import portalRoutes from './modules/portal/routes.js';
import analyticsRoutes from './modules/analytics/routes.js';
import crmRoutes from './modules/crm/routes.js';
import { tagsRouter } from './modules/crm/tags.js';
import whatsappRoutes from './modules/comms/routes.js';
import { limit } from './middleware/limits.js';
import { linkRedirect } from './modules/engage/campaigns.js';
import { shopHooks } from './modules/engage/shop/index.js';
import { linkOpen, widgetJs } from './modules/engage/links.js';
import { apiV1 } from './modules/engage/developers.js';
import { billingHooks, billingRouter, platformRouter } from './modules/billing/index.js';
import { metricsHandler, opsRouter } from './modules/system/ops.js';
import { publicReport } from './modules/engage/reports.js';
import webhookRoutes from './modules/comms/webhook.js';
import announcementRoutes from './modules/comms/announcements.js';
import reportRoutes from './modules/reports/routes.js';
import fileRoutes from './modules/files/routes.js';
import dashboardRoutes from './modules/dashboard/routes.js';
import learnerRoutes from './modules/learners/routes.js';
import { gradesRouter } from './modules/learners/grades.js';
import orgRoutes from './modules/organizations/routes.js';
import parentRoutes from './modules/parents/routes.js';
import selectionRoutes from './modules/selection/routes.js';
import userRoutes from './modules/users/routes.js';
import auditRoutes from './modules/audit/routes.js';
import feeRoutes from './modules/fees/routes.js';
import { eventsRouter, publicEvents } from './modules/events/index.js';
import { closuresRouter } from './modules/calendar/closures.js';
import reminderRoutes from './modules/reminders/routes.js';
import importRoutes from './modules/import/routes.js';
import liveRoutes from './modules/live/routes.js';
import admissionRoutes from './modules/admissions/routes.js';
import demoRoutes, { publicDemo } from './modules/demo/routes.js';
import { publicFunnel, staffFunnel } from './modules/demo/funnel.js';
import { publicGrowth, staffGrowth } from './modules/demo/growth.js';
import { publicAfter, shareHtml, staffAfter } from './modules/demo/after.js';
import { publicEnrol, staffEnrol } from './modules/demo/enrol.js';
import { publicMore, staffMore } from './modules/demo/more.js';
import { staffAds } from './modules/demo/ads.js';
import { staffAvail } from './modules/demo/avail.js';
import { hostDesk, staffDesk } from './modules/demo/desk.js';
import { staffSmart } from './modules/demo/smart.js';
import { publicGrow, staffGrow } from './modules/demo/grow.js';
import { landingHtml, publicPages, staffPages } from './modules/growth/pages.js';
import { publicReview, staffGrowthKinds } from './modules/growth/kinds.js';
import { publicFamily, staffFamily } from './modules/family/routes.js';
import { challengesRouter } from './modules/family/challenges.js';
import { admissionFormsRouter, publicAdmission } from './modules/admissions/form.js';
import { inventory } from './modules/ops/inventory.js';
import { payrollRuns } from './modules/ops/payroll.js';
import { partnerOps } from './modules/ops/partners.js';
import { partnerBilling } from './modules/ops/partnerbilling.js';
import { schoolPipeline, publicSign } from './modules/ops/schoolpipeline.js';
import ownerRoutes from './modules/owner/routes.js';
import { expenses } from './modules/ops/expenses.js';
import { accounts } from './modules/ops/accounts.js';
import botRoutes from './modules/bots/routes.js';
import { workshopsRouter } from './modules/ops/workshops.js';
import { workshopExtras } from './modules/ops/workshopextras.js';
import { workshopResults } from './modules/ops/workshopresults.js';
import { photoConsentRouter, privacyFamilyRouter, privacyRouter } from './modules/privacy/index.js';
import { mfaAdmin } from './modules/auth/mfa.js';
import { franchise } from './modules/ops/franchise.js';
import { hrRoutes } from './modules/hr/routes.js';
import { deviceRouter } from './modules/hr/places.js';
import { publicHrLetters } from './modules/hr/letters.js';
import { publicCareers } from './modules/hr/talent.js';
import { trackDeviceRouter } from './modules/hr/tracking.js';
import { orgAlertsRouter } from './modules/system/orgalerts.js';
import progressRoutes from './modules/progress/routes.js';
import portfolioRoutes from './modules/portfolio/routes.js';
import lmsManage from './modules/lms/manage.js';
import lmsLearn from './modules/lms/learn.js';
import shareRoutes from './modules/share/routes.js';
import chatRoutes from './modules/chat/routes.js';
import lmsLearn2 from './modules/lms/learn2.js';
import levelRoutes from './modules/levels/routes.js';
import lmsTeam from './modules/lms/team.js';
import lmsStudio from './modules/lms/studio.js';
import lmsPaths from './modules/lms/paths.js';
import bankRoutes from './modules/lms/bank.js';
import checkinRoutes from './modules/checkin/routes.js';
import pollRoutes from './modules/polls/routes.js';
import pushRoutes from './modules/push/routes.js';
import timetableRoutes from './modules/timetable/routes.js';
import payrollRoutes from './modules/payroll/routes.js';
import emailRoutes, { publicEmail } from './modules/email/routes.js';
import calendarRoutes, { publicCalendar } from './modules/calendar/routes.js';
import certificateRoutes, { publicVerify } from './modules/certificates/routes.js';
import { p63Public, p63Router } from './modules/p63/index.js';
import { libraryPublic, libraryRouter } from './modules/library/index.js';
import { adminRouter as brandingAdmin, publicRouter as brandingPublic } from './modules/branding/routes.js';
import zoomWebhook from './modules/live/webhook.js';
import razorpayWebhook from './modules/fees/webhook.js';
import engageRoutes from './modules/engage/index.js';
import { connWebhookRouter } from './modules/engage/webhook.js';
import { salesRouter } from './modules/sales/index.js';
import { p64Public, p64Staff } from './modules/p64/index.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.TRUST_PROXY === 'true') app.set('trust proxy', 1);

  app.use(observe);
  app.use(compression());
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: { 'img-src': ["'self'", 'data:', 'blob:', 'https:'], 'frame-src': ["'self'", 'blob:', 'https://www.youtube-nocookie.com', 'https://player.vimeo.com'], 'connect-src': ["'self'"], 'media-src': ["'self'", 'blob:', 'https:'] },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: isProd ? undefined : false,
  }));
  app.use((_req, res, next) => { res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()'); next(); });
  app.use(cors({
    origin(origin, cb) {
      if (!origin || corsOrigins.includes(origin)) return cb(null, true);
      cb(null, false);
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'X-Org-Id'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  }));
  app.use(rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS, limit: env.RATE_LIMIT_MAX, standardHeaders: true, legacyHeaders: false,
    skip: () => env.NODE_ENV === 'test' && process.env.TEST_LIMITS !== '1',
    message: { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many requests. Please slow down and try again shortly.' } },
  }));
  // Webhook signatures are computed over the exact bytes received, so keep them for /api/webhooks only.
  // Phase 63: photo uploads (face attendance, branch audit photos) and the import wizard send bigger JSON bodies; everything else stays at 1 MB
  const bigJson = /^\/api\/(public\/hr-device\/face-punch|p63\/(face\/profiles|audits\/[^/]+\/photo\/|import\/remap))/;
  const jsonBig = express.json({ limit: '7mb' });
  const jsonSmall = express.json({ limit: '1mb', verify: (req, _res, buf) => { if ((req as any).url?.startsWith('/api/webhooks')) (req as any).rawBody = buf; } });
  app.use((req, res, next) => (bigJson.test(req.url) ? jsonBig : jsonSmall)(req, res, next));
  app.use(cookieParser());
  app.use(csrfProtection);

  app.get('/api/health', async (_req, res) => {
    try { await query('SELECT 1'); res.json({ ok: true, data: { status: 'up' } }); }
    catch (e) { logger.error({ err: e }, 'health check failed'); res.status(503).json({ ok: false, error: { code: 'DB_DOWN', message: 'Database unavailable.' } }); }
  });

  app.get('/metrics', (req, res, next) => { metricsHandler(req, res).catch(next); });   // Phase 44: Prometheus; 404 unless METRICS_TOKEN is set and sent as a bearer token
  app.use('/api/health', healthRouter);
  app.use('/api/webhooks', webhookRoutes);
  app.use('/api/webhooks', razorpayWebhook);
  app.use('/api/webhooks', zoomWebhook);
  app.use('/api/v1', apiV1);                           // Phase 43: developer REST API (API keys with scopes; not a login: only /api/v1)
  app.get('/api/engage-report/:token', limit('link', 60), (req, res, next) => { publicReport(req, res).catch(next); });   // Phase 43: e-mailed report links
  app.use('/api/webhooks', billingHooks);             // Phase 44: Robokalam plan subscriptions (Razorpay signed webhook)
  app.use('/api/webhooks', shopHooks);                // Phase 43: order payments (Razorpay, Cashfree) and store orders (Shopify, WooCommerce)
  app.use('/api/webhooks', connWebhookRouter);         // Phase 38: one webhook URL per connected WhatsApp number              // public: guarded by a secret in the URL, not by a login
  app.use('/api/public', publicGrowth);                // Phase 25: price check (promo / invite) and the waitlist
  app.use('/api/public', publicEnrol);                 // Phase 26: enrol and pay online from the parent's link
  app.use('/api/public', publicMore);                  // Phase 26: feedback, partner school banner and report
  app.use('/api/public', publicAfter);                 // Phase 25: robot share page (parent opt-in), certificate, share switch
  app.use('/api/public', publicPages);                 // Phase 34: published landing pages
  app.use('/api/public', publicFamily);                // Phase 35: parent home, report cards, showcase
  app.use('/api/public', publicSign);                  // Phase 55: the school signs its programme online
  app.use('/api/public', publicCareers);               // Phase 60: the careers page and job applications (no sign-in)
  app.use('/api/public', publicHrLetters);             // Phase 57: a candidate signs their offer letter (private link + e-mailed code)
  app.use('/api/public', deviceRouter);                // Phase 57: attendance machines post to /api/public/hr-device/punches (the machine key is the credential)
  app.use('/api/public', trackDeviceRouter);           // Phase 58: the staff app posts location to /api/public/hr-track/pings (the per-phone key is the credential)
  app.use('/api/public', publicAdmission);             // Phase 48: the online admission form and the parent's signed copy
  app.use('/api/public', publicEvents);                // Phase 45: competitions and events: public registration
  app.use('/api/public', publicReview);                // Phase 34: the counted Google review link for current families
  app.use('/api/public', publicGrow);                  // Phase 30: renewal, progress, check-in and owner-report pages; kit and review links (signed, no login)
  app.use('/api/public', publicFunnel);                // Phase 24: enquiries + the parent's signed self-service link (before publicDemo: /demo/manage/* must not match /demo/:slug)
  app.use('/api/public', publicDemo);                  // demo class booking page (opt-in per organization): honeypot, rate limits, no data returned about existing people
  app.use('/api/public', publicVerify);                // certificate check: only the name, course and date on the certificate
  app.use('/api/public', publicCalendar);              // personal calendar feed: the secret link is the credential
  app.use('/api/public', publicEmail);                 // one-click unsubscribe from notification e-mails
  app.use('/api/public', libraryPublic);              // company library: the single-use download link made after the e-mailed code
  app.use('/api/public', p63Public);                  // Phase 63: counselling booking, child portfolio page, face attendance tablet, status page
  app.use('/api/public', p64Public);                  // Phase 64: Exotel callbacks, parent–teacher meeting booking, EMI on the parent page, term report PDF
  app.use('/api/public', brandingPublic);              // branding for the sign-in page and the app manifest: public fields only
  app.use('/api/auth', authRoutes);
  app.use('/api', authenticate);                       // everything below requires a valid session
  app.use('/api/organizations', orgRoutes);
  app.use('/api/library', libraryRouter);              // company library (collateral for staff, code-protected downloads)
  app.use('/api/p63', p63Router);                      // Phase 63: the 30 features (engage, CRM, learning, money, ops, platform)
  app.use('/api/billing', billingRouter);              // Phase 44: plan, usage, invoices
  app.use('/api/platform', platformRouter);            // Phase 44: plans and subscriptions (super admin)
  app.use('/api/platform', opsRouter);                 // Phase 44: platform health and alerts (super admin)
  app.use('/api/grades', gradesRouter);                // Phase 46: school grades and the yearly move-up
  app.use('/api/learners', learnerRoutes);
  app.use('/api/parents', parentRoutes);
  app.use('/api/batches', batchRoutes);
  app.use('/api/selection', selectionRoutes);
  app.use('/api/bulk', bulkRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/owner', ownerRoutes);                  // Phase 59: the owner's phone page (today's numbers)
  app.use('/api/classrooms', assessmentRouter);       // before classroomRoutes: its catch-all '/' mount must not shadow these
  app.use('/api/classrooms', sessionsRouter);
  app.use('/api/classrooms', classLogRouter);         // Phase 46: what was taught in each class
  app.use('/api/syllabus', syllabusRouter);
  app.use('/api/class-log', classLogAdmin);
  app.use('/api/classrooms', classroomRoutes);
  app.use('/api/attendance', attendanceRouter);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/portal', portalRoutes);
  app.use('/api/analytics', analyticsRoutes);
  app.use('/api/crm', crmRoutes);
  app.use('/api/sales', salesRouter);                  // Sales hub: the whole sales engine in one place, call reminders, copilot
  app.use('/api', p64Staff);                           // Phase 64: calls, EMI, parent–teacher meetings, lesson plans, term reports, owner alerts
  app.use('/api/whatsapp', whatsappRoutes);
  app.use('/api/privacy/family', privacyFamilyRouter); // Phase 54: a parent downloads their child's data or asks for erasure
  app.use('/api/privacy', privacyRouter);
  app.use('/api/photo-consent', photoConsentRouter);
  app.use('/api/security', mfaAdmin);
  app.use('/api/franchise', franchise);                // Phase 55: franchise centres: totals and royalties for the head office
  app.use('/api/hr', hrRoutes);                        // Phase 56: HRMS SJ (employees, attendance, leave, payroll, recognition, analytics)
  app.use('/api/alerts', orgAlertsRouter);            // Phase 54: alerts for an organization's own admins
  app.use('/api/workshops', workshopResults);         // Phase 55: results per school, places and trainer suggestions
  app.use('/api/workshops', workshopExtras);          // Phase 54: class list + certificates, kits, trainer days away and own workshops
  app.use('/api/workshops', workshopsRouter);         // Phase 53: school workshops (free dates, quote with a Razorpay link, report)
  app.use('/api/bots', botRoutes);                     // Phase 31: no-code WhatsApp bot builder and the team inbox
  app.use('/api/reports', reportRoutes);
  app.use('/api/announcements', announcementRoutes);
  app.use('/api/tags', tagsRouter);
  app.use('/api/scores', scoresRouter);
  app.use('/api/quizzes', quizzesRouter);
  app.use('/api/gamification', gamificationRoutes);
  app.use('/api/assignments', assignmentsRouter);
  app.use('/api/submissions', submissionsRouter);
  app.use('/api/files', fileRoutes);
  app.use('/api/audit', auditRoutes);
  app.use('/api/fees', feeRoutes);
  app.use('/api/events', eventsRouter);               // Phase 45: competitions and events
  app.use('/api/closures', closuresRouter);           // Phase 45: holiday calendar
  app.use('/api/reminders', reminderRoutes);
  app.use('/api/import', importRoutes);
  app.use('/api/live', liveRoutes);
  app.use('/api/branding', brandingAdmin);
  app.use('/api/admissions', admissionRoutes);
  app.use('/api/demo', staffGrow);                    // Phase 30: retention, highlights, win-back, kit, check-in, camps, owner report (before demoRoutes: teachers use highlights and camp days)
  app.use('/api/demo', hostDesk);                     // Phase 28: the teacher's own demo sessions (before demoRoutes, like staffAvail)
  app.use('/api/demo', staffAvail);                   // Phase 27: recurring demo hours (before demoRoutes: teachers with demo:host have no crm:read)
  app.use('/api/demo', demoRoutes);
  app.use('/api/demo', staffFunnel);
  app.use('/api/demo', staffGrowth);                   // Phase 25: promos, waitlist, referrals, growth settings
  app.use('/api/demo', staffAfter);
  app.use('/api/demo', staffEnrol);                    // Phase 26: online enrolment plans and requests
  app.use('/api/growth', staffPages);                  // Phase 34: landing pages, campaign attribution
  app.use('/api/ops', inventory);                      // Phase 36: kits and parts per branch
  app.use('/api/ops', payrollRuns);                    // Phase 36: payroll runs and payslips
  app.use('/api/ops', expenses);                       // Phase 55: expenses and profit per branch
  app.use('/api/ops', schoolPipeline);                 // Phase 55: school sales pipeline, programmes signed online
  app.use('/api/ops', partnerBilling);                 // Phase 54: GST on school invoices, Razorpay link per invoice, invoices due to raise
  app.use('/api/ops', partnerOps);                     // Phase 36: school programme agreements and invoices
  app.use('/api/ops', accounts);                       // Phase 36: branch dashboard, Tally / Zoho export
  app.use('/api/engage', engageRoutes);                // Phase 38: WhatsApp Engage (numbers, templates, overview, consent)
  app.get('/r/:code/:token', limit('link', 240), (req, res, next) => { linkRedirect(req, res).catch(next); });   // Phase 40: tracked campaign links
  app.get('/w/:code/widget.js', limit('link', 600), (req, res, next) => { widgetJs(req, res).catch(next); });       // Phase 43: website chat button
  app.get('/w/:code', limit('link', 240), (req, res, next) => { linkOpen(req, res).catch(next); });                 // Phase 43: click-to-chat links and QR codes
  app.use('/api/family', staffFamily);                 // Phase 35: leave, make-up classes, showcase, family links
  app.use('/api/challenges', challengesRouter);        // Phase 48: build-at-home challenges
  app.use('/api/admission-forms', admissionFormsRouter); // Phase 48: admission forms and their terms
  app.use('/api/growth', staffGrowthKinds);            // Phase 34: referral settings and numbers
  app.use('/api/demo', staffAds);                      // Phase 26: cost per enrolment, ad spend
  app.use('/api/demo', staffMore);
  app.use('/api/demo', staffSmart);                    // Phase 29: WhatsApp assistant settings, AI drafts, trainer and branch performance
  app.use('/api/demo', staffDesk);                     // Phase 28: weekly summary, capacity, WhatsApp journey, desk settings                     // Phase 26: partner schools, feedback, session roster                    // Phase 25: course plan, robot photo, certificate, call queue                   // Phase 24: funnel numbers + journey set-up
  app.use('/api/payroll', payrollRoutes);
  app.use('/api/share', shareRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/levels', levelRoutes);
  app.use('/api/push', pushRoutes);
  app.use('/api/checkin', checkinRoutes);
  app.use('/api/polls', pollRoutes);
  app.use('/api/timetable', timetableRoutes);
  app.use('/api/lms/paths', lmsPaths);
  app.use('/api/bank', bankRoutes);
  app.use('/api/lms', lmsTeam);
  app.use('/api/lms', lmsStudio);
  app.use('/api/lms', lmsManage);
  app.use('/api/learn', lmsLearn);
  app.use('/api/learn', lmsLearn2);
  app.use('/api/progress', progressRoutes);
  app.use('/api/portfolio', portfolioRoutes);
  app.use('/api/email', emailRoutes);
  app.use('/api/calendar', calendarRoutes);
  app.use('/api/certificates', certificateRoutes);
  app.use('/api/system', systemRouter);
  app.use('/api', catalogRoutes);                      // /branches /programs /courses
  app.use('/api', userRoutes);                         // /teachers /users
  app.use('/api', notFoundHandler);

  // Production: serve the built web app from the same Node process.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const webDist = path.resolve(here, '../../web/dist');
  if (fs.existsSync(path.join(webDist, 'index.html'))) {
    app.use(express.static(webDist, { index: false, maxAge: '1h', setHeaders: (r, p) => { if (p.includes('/assets/')) r.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); else if (/(sw\.js|offline\.html|manifest\.webmanifest)$/.test(p)) r.setHeader('Cache-Control', 'no-cache'); if (/\.webmanifest$/.test(p)) r.setHeader('Content-Type', 'application/manifest+json; charset=utf-8'); if (/sw\.js$/.test(p)) r.setHeader('Service-Worker-Allowed', '/'); } }));
    // Phase 25: the shared robot page gets Open Graph tags so WhatsApp shows a preview
    app.get('/robot/:token', async (req, res, next) => { try { res.set('Cache-Control', 'no-store').type('html').send(await shareHtml(fs.readFileSync(path.join(webDist, 'index.html'), 'utf8'), String(req.params.token))); } catch (e) { next(e); } });
    // Phase 34: landing pages get Open Graph tags too
    app.get('/l/:org/:page', async (req, res, next) => { try { res.set('Cache-Control', 'no-store').type('html').send(await landingHtml(fs.readFileSync(path.join(webDist, 'index.html'), 'utf8'), String(req.params.org), String(req.params.page))); } catch (e) { next(e); } });
    // Public legal pages (terms, privacy, data deletion): plain HTML, no sign-in and no JavaScript needed, so Meta's checker and any browser can read them.
    for (const [route, file] of [['/terms', 'terms.html'], ['/privacy', 'privacy.html'], ['/data-deletion', 'data-deletion.html']]) app.get(route, (_req, res) => res.set('Cache-Control', 'public, max-age=300').sendFile(path.join(webDist, 'legal', file)));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
