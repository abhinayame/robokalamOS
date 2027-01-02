import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { env } from '../src/config/env.js';
import { exec, query } from '../src/db/pool.js';
import { preflight } from '../src/lib/preflight.js';
import { runMaintenance } from '../src/modules/system/maintenance.js';
import { app, buildWorld, client, login, newLearner, PASSWORD, uniq, type World } from './helpers.js';

const SRC = path.resolve(__dirname, '../src');
const read = (p: string) => fs.readFileSync(path.join(SRC, p), 'utf8');
const walk = (d: string): string[] => fs.readdirSync(path.join(SRC, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

describe('every route says who may call it', () => {
  it('nothing is mounted before authentication except sign-in, health and webhooks', () => {
    const src = read('app.ts');
    const authAt = src.indexOf("app.use('/api', authenticate)");
    expect(authAt).toBeGreaterThan(0);
    const before = [...src.slice(0, authAt).matchAll(/app\.use\('(\/api[^']*)'/g)].map((m) => m[1]);
    expect([...new Set(before)].sort()).toEqual(['/api/auth', '/api/health', '/api/public', '/api/v1', '/api/webhooks'].sort());   // /api/v1: developer API keys with scopes (Phase 43)
    const publicRoutes = [...src.slice(0, authAt).matchAll(/app\.(get|post)\('(\/api[^']*)'/g)].map((m) => m[2]);
    expect(publicRoutes.sort()).toEqual(['/api/engage-report/:token', '/api/health']);   // engage-report: HMAC-signed, expiring report link (Phase 43)
  });

  // Self-service or open-by-design routes. Everything else must carry a permission check, or reach data only through the classroom gate.
  const ALLOW: Record<string, string> = {
    'modules/auth/routes.ts': 'sign-in, refresh, logout, me and change-password act only on the caller\'s own account',
    'modules/notifications/routes.ts': 'a user can only ever read and change their own notifications',
    'modules/comms/webhook.ts': 'guarded by the secret in the URL',
    'modules/live/webhook.ts': 'guarded by the Zoom HMAC signature (and timestamp) over the raw body',
    'modules/fees/webhook.ts': 'guarded by the Razorpay HMAC signature over the raw body',
    'modules/engage/webhook.ts': 'guarded per connection: the verify token (GET) and the X-Hub-Signature-256 HMAC with the connection app secret (POST)',
    'modules/system/routes.ts': 'health/ready is public by design; the system status router carries system:read',
    // Phase 64: public routes, each guarded by a secret in the URL
    'modules/p64/calls.ts: POST /exotel/:token/status': 'Exotel status callback: the per-organization webhook token in the URL must match (else 404)',
    'modules/p64/calls.ts: GET /exotel/:token/incoming': 'Exotel passthru for incoming calls: the per-organization webhook token in the URL must match (else 404)',
    'modules/p64/calls.ts: POST /smartflo/:token/hangup': 'Smartflo hangup webhook: the per-organization webhook token in the URL must match (else 404)',
    'modules/p64/emi.ts: GET /home/:token/emi': 'family page: the signed family link token; only that family\'s children',
    'modules/p64/ptm.ts: GET /home/:token/ptm': 'family page: the signed family link token; only slots of that family\'s children\'s trainers',
    'modules/p64/ptm.ts: POST /home/:token/ptm': 'family page: the signed family link token; books only for that family\'s own child',
    'modules/p64/ptm.ts: DELETE /home/:token/ptm/:id': 'family page: the signed family link token; cancels only that family\'s own booking',
    'modules/p64/termreport.ts: GET /term-report/:token': 'signed report link (learner + term in the token)',
    'modules/dashboard/routes.ts': 'dashboard:view on the route',
    'modules/classroom/classwork.ts': 'mounted inside classroom/routes.ts, which applies classroom:read; every write calls assertManage on the batch',
    'modules/branding/routes.ts: GET /branding': 'public by design (sign-in page): public branding fields only',
    'modules/branding/routes.ts: GET /orgs/:slug/logo': 'public by design: serves only the file the organization chose as its logo',
    'modules/branding/routes.ts: GET /orgs/:slug/manifest.webmanifest': 'public by design: the installable-app manifest',
    'modules/calendar/routes.ts: GET /me': 'a user manages only their own calendar link',
    'modules/calendar/routes.ts: POST /me/regenerate': 'a user manages only their own calendar link',
    'modules/calendar/routes.ts: DELETE /me': 'a user manages only their own calendar link',
    'modules/calendar/routes.ts: GET /session/:id.ics': 'only classes the caller teaches or attends (same filter as their feed)',
    'modules/calendar/routes.ts: GET /calendar/:file': 'public by design: the unguessable per-user token is the credential; revocable and rate limited',
    'modules/certificates/routes.ts: GET /verify/:code': 'public by design: returns only name, course, date and validity for a certificate code',
    'modules/email/routes.ts: GET /unsubscribe/:token': 'public by design: HMAC-signed link, can only opt an address out',
    'modules/hr/letters.ts: GET /hr-letter/:token': 'public by design (Phase 57): the unguessable, hashed, 30-day link is the credential; shows only that one letter',
    'modules/hr/letters.ts: POST /hr-letter/:token/code': 'public by design: e-mails a 6-digit code to the address the letter was sent to; rate limited',
    'modules/hr/letters.ts: POST /hr-letter/:token': 'public by design: signing needs the link and the e-mailed code; rate limited',
    'modules/hr/letters.ts: POST /hr-letter/:token/decline': 'public by design: the link holder declines their own offer',
    'modules/hr/letters.ts: GET /hr-letter/:token/pdf': 'public by design: the link holder downloads their own letter',
    'modules/library/index.ts: GET /library-file/:token': 'public by design: the single-use, 5-minute link made only after the employee enters the code e-mailed to their own address; hashed and logged',
    // Phase 63
    'modules/p63/growth.ts: GET /counsel/:slug': 'public counselling booking page (off unless the school switches it on); shows only free times and the school name; rate limited',
    'modules/p63/growth.ts: POST /counsel/:slug/book': 'public booking: honeypot, rate limit, slot checks; returns nothing about existing families',
    'modules/p63/learning.ts: GET /kid/:token': 'a child\'s shared portfolio: the random token is the credential, only while the parent\'s showcase consent stands; first name only',
    'modules/p63/learning.ts: GET /kid/:token/files/:fileId': 'photos of published portfolio items of that child only, only with photo consent',
    'modules/p63/ops.ts: POST /hr-device/face-punch': 'machine-to-machine like /hr-device/punches: the hashed X-Device-Key plus the employee\'s PIN (bcrypt, lock-out after 5 tries); rate limited',
    'modules/p63/platform.ts: GET /me/prefs': 'a user reads only their own preferences',
    'modules/p63/platform.ts: PUT /me/prefs': 'a user changes only their own preferences',
    'modules/p63/platform.ts: GET /me/home-cards': 'each card checks the permission of the list behind it (or is the caller\'s own tasks and alerts)',
    'modules/p63/platform.ts: GET /status': 'public status page by design: up/down per part and platform notices, no counts or names',
    'modules/hr/places.ts: POST /hr-device/punches': 'machine-to-machine (Phase 57): the hashed X-Device-Key is the credential, per organization, revocable; rate limited',
    'modules/hr/tracking.ts: GET /hr-track/status': 'the staff app: the per-phone tracking key is the credential and can only send that person\'s location',
    'modules/hr/tracking.ts: POST /hr-track/pings': 'the staff app: the per-phone tracking key is the credential and can only send that person\'s location',
    'modules/demo/routes.ts: GET /demo/:slug/slots': 'public by design: only for schools that switched the booking page on; lists open future slots with seats left, no personal data',
    'modules/demo/routes.ts: POST /demo/:slug/book': 'public by design: honeypot, 6/min per IP, 4 per phone per day, slot row lock; never returns anything about people already on file',
    'modules/demo/funnel.ts: POST /demo/:slug/enquire': 'public by design (Phase 24): honeypot, 6/min per IP, 4 per phone per day; only for schools that switched the page on; returns nothing about people on file',
    'modules/demo/funnel.ts: GET /demo/manage/:token': 'public by design: HMAC-signed link for one booking; shows only that booking and the child\'s first name',
    'modules/demo/funnel.ts: POST /demo/manage/:token/reschedule': 'public by design: HMAC-signed link for one booking; same-price open slots only, at most 2 moves, row locks',
    'modules/growth/pages.ts: GET /landing/:org/:page': 'public by design: a landing page the school published; text, https links and open session times only, rate-limited',
    'modules/engage/developers.ts: GET /contacts': 'developer API (Phase 43): apiKey(\'contacts:read\') — a hashed, revocable organization API key with that scope',
    'modules/engage/developers.ts: POST /contacts': 'developer API: apiKey(\'contacts:write\')',
    'modules/engage/developers.ts: POST /messages/template': 'developer API: apiKey(\'messages:send\'); approved templates only, opted-out numbers refused',
    'modules/engage/developers.ts: POST /campaigns/:name/send': 'developer API (Phase 62): apiKey(\'messages:send\'); a named API campaign of the key\'s own organization, approved template only, opted-out numbers refused, paused campaigns refused',
    'modules/engage/developers.ts: GET /orders': 'developer API: apiKey(\'orders:read\')',
    'modules/engage/developers.ts: GET /orders/:number': 'developer API: apiKey(\'orders:read\')',
    'modules/engage/developers.ts: POST /orders': 'developer API: apiKey(\'orders:write\'); prices come from the catalog',
    'modules/engage/developers.ts: POST /events': 'developer API: apiKey(\'events:write\')',
    'modules/billing/index.ts: POST /billing/razorpay': 'plan subscription webhook (Phase 44): HMAC with SAAS_RAZORPAY_WEBHOOK_SECRET over the raw body; only our stored subscription ids are matched',
    'modules/engage/shop/index.ts: POST /shop/:orgId/razorpay': 'payment webhook: HMAC signature with the organization\'s Razorpay webhook secret over the raw body',
    'modules/engage/shop/index.ts: POST /shop/:orgId/cashfree': 'payment webhook: Cashfree signature over timestamp + raw body, then the link is re-read from the Cashfree API',
    'modules/engage/shop/index.ts: POST /store/:storeId': 'store webhook: Shopify/WooCommerce HMAC with the store\'s webhook secret over the raw body',
    'modules/events/index.ts: GET /events/:org': 'public by design (Phase 45): the events a school marked open to the public; title, date, venue, fee and places left only',
    'modules/events/index.ts: GET /events/:org/:slug': 'public by design: one public event; no team or family data',
    'modules/events/index.ts: POST /events/:org/:slug/register': 'public by design: team sign-up with honeypot and rate limit; returns only a payment link for that team',
    'modules/family/routes.ts: GET /home/:token': 'public by design (Phase 35): HMAC-signed, expiring family link for one parent; only that parent\'s children',
    'modules/family/routes.ts: POST /home/:token/pay': 'public by design: signed family link; makes a payment link for that family\'s own dues only',
    'modules/family/routes.ts: POST /home/:token/leave': 'public by design: signed family link; a leave request for one of that parent\'s children, rate-limited',
    'modules/family/routes.ts: DELETE /home/:token/leave/:id': 'public by design: signed family link; withdraws only that family\'s pending leave',
    'modules/family/routes.ts: GET /home/:token/makeup/:learnerId/:missedId': 'public by design: signed family link; open seats in other batches of the same course',
    'modules/family/routes.ts: POST /home/:token/makeup': 'public by design: signed family link; books a make-up within the monthly limit and capacity',
    'modules/family/routes.ts: DELETE /home/:token/makeup/:id': 'public by design: signed family link; cancels only that family\'s make-up, 2+ hours ahead',
    'modules/family/routes.ts: PUT /home/:token/showcase': 'public by design: signed family link; the parent\'s own showcase consent for their child',
    'modules/family/routes.ts: GET /report/:token': 'public by design: HMAC-signed link to one child\'s report card for one month',
    'modules/family/routes.ts: GET /showcase/:org': 'public by design: projects staff featured, only for children whose parent agreed; first names only',
    'modules/family/routes.ts: GET /showcase/:org/photo/:fileId': 'public by design: only images of featured projects of consenting families',
    'modules/family/routes.ts: PUT /home/:token/lang': 'public by design (Phase 48): signed family link; sets only that parent\'s reading language (en, te, hi)',
    'modules/family/routes.ts: POST /home/:token/challenge/:challengeId': 'public by design: signed family link; one photo or video (checked from its bytes, 16 MB) for an open challenge of that family\'s own child',
    'modules/admissions/form.ts: GET /admission/:slug': 'public by design (Phase 48): only for schools that turned the form on; school name, current terms and course names only',
    'modules/admissions/form.ts: POST /admission/:slug': 'public by design: honeypot, 5/min per IP, 5 forms per phone per day; finds or creates the family like an enquiry and returns only the form number and its signed copy link',
    'modules/admissions/form.ts: GET /admission-copy/:token': 'public by design: HMAC-signed link to one admission form\'s PDF copy (sent to that parent)',
    'modules/family/routes.ts: GET /home/:token/class-photo/:sessionId': 'signed family link: only class-log photos of a batch the family\'s child was in at the time',
    'modules/growth/kinds.ts: GET /review/:token': 'public by design: HMAC-signed review link for one child; counts the click and redirects to the school\'s Google review page',
    'modules/demo/grow.ts: GET /receipt/:token': 'public by design: HMAC-signed link to one payment receipt PDF, rate-limited',
    'modules/demo/grow.ts: GET /renew/:token': 'public by design: HMAC-signed renewal link for one child; first name, course and batch names only',
    'modules/demo/grow.ts: POST /renew/:token': 'public by design: HMAC-signed renewal link; records a request for a counsellor, rate-limited',
    'modules/demo/grow.ts: GET /progress/:token': 'public by design: HMAC-signed link to one ready weekly note; first name, note, attendance counts',
    'modules/demo/grow.ts: GET /progress/:token/photo': 'public by design: the photo of that signed weekly note',
    'modules/demo/grow.ts: GET /demo/manage/:token/kit': 'public by design: HMAC-signed booking link; counts the click and redirects to the shop',
    'modules/demo/grow.ts: GET /demo/manage/:token/review': 'public by design: HMAC-signed booking link; counts the click and redirects to Google',
    'modules/demo/grow.ts: GET /checkin/:token': 'public by design: HMAC-signed door check-in link for one session; title and time only',
    'modules/demo/grow.ts: POST /checkin/:token': 'public by design: signed link + last 4 digits of the booking mobile, only during the session, rate-limited',
    'modules/demo/grow.ts: GET /owner-report/:token': 'public by design: HMAC-signed monthly report link; counts only, no names',
    'modules/demo/funnel.ts: POST /demo/manage/:token/confirm': 'public by design: HMAC-signed link for one booking; only marks a future booking as confirmed',
    'modules/demo/funnel.ts: POST /demo/manage/:token/cancel': 'public by design: HMAC-signed link for one booking; only a future confirmed booking',
    'modules/demo/funnel.ts: POST /demo/manage/:token/next-step': 'public by design: HMAC-signed link for one booking; only after attending; creates a follow-up for staff',
    'modules/demo/funnel.ts: GET /demo/manage/:token/calendar.ics': 'public by design: HMAC-signed link for one booking; the event of that booking only',
    'modules/demo/growth.ts: GET /demo/:slug/price': 'public by design (Phase 25): price check for a promo or invite code on an open slot; returns only the price and discount',
    'modules/demo/growth.ts: POST /demo/:slug/waitlist': 'public by design (Phase 25): honeypot, 6/min per IP, only for a full open slot of a school that opened its page; returns only the queue position',
    'modules/demo/after.ts: POST /demo/manage/:token/share': 'public by design: HMAC-signed manage link for one booking; the parent switches their own share page on or off',
    'modules/demo/after.ts: GET /demo/manage/:token/certificate.pdf': 'public by design: HMAC-signed manage link for one booking; that child\'s certificate only',
    'modules/demo/after.ts: GET /demo/share/:token': 'public by design: separate HMAC share link, only after the parent switched sharing on; first name, workshop, robot photo, certificate code',
    'modules/demo/after.ts: GET /demo/share/:token/photo': 'public by design: the robot photo of a page the parent switched on',
    'modules/demo/after.ts: GET /demo/share/:token/certificate.pdf': 'public by design: the certificate on a page the parent switched on (the code is public on the verify page anyway)',
    'modules/demo/enrol.ts: POST /demo/manage/:token/enrol': 'public by design (Phase 26): HMAC-signed manage link for one attended booking; makes a Razorpay link for the course\'s first instalment; admission happens only when the money arrives',
    'modules/demo/more.ts: GET /demo/:slug/partner/:code': 'public by design: the partner school\'s name and its offer code, only for schools that opened their page',
    'modules/demo/more.ts: POST /demo/manage/:token/feedback': 'public by design: HMAC-signed manage link for one attended booking; a 0-10 score and a comment',
    'modules/demo/more.ts: GET /demo/partner-report/:token': 'public by design: HMAC-signed link for one partner school; counts only, never names',
    'modules/demo/more.ts: GET /demo/partner-report/:token/qr.png': 'public by design: the QR code of the school\'s booking link',
    'modules/lms/learn.ts': 'the learning side acts only on the signed-in person\'s own enrollments (their learner profile, or themselves as staff); the quiz answers never leave the server',
    'modules/checkin/routes.ts': 'teacher routes go through openRoom + assertManage on the class\'s batch; a learner check-in needs the learner role, an active membership of that batch and a code signed with a server-side secret',
    'modules/polls/routes.ts': 'every route opens the batch through openRoom (404 outside scope); creating and closing need assertManage, voting needs the learner role in that batch',
    'modules/push/routes.ts': 'each person manages only their own devices; endpoints must be real browser push services',
    'modules/system/selftest.ts': 'each handler is behind the system:test permission (spread as a gate) and a 10/min limit',
    'modules/auth/mfa.ts': 'two-step sign-in (Phase 55): /verify and /setup need the signed 10-minute pass from a correct password (tied to the password hash), wrong codes count to the lock-out; the rest act only on the signed-in person\'s own account (authenticate); the admin router is gated by org:manage',
    'modules/ops/schoolpipeline.ts: GET /sign/:token': 'public by design (Phase 55): random 32-byte signing link (only its hash is stored, 30-day expiry); shows that one programme\'s terms and a masked contact',
    'modules/hr/talent.ts: GET /careers/:slug': 'public by design (Phase 60): the careers page of an active organisation; only jobs HR marked public and open, no candidate data',
    'modules/hr/talent.ts: GET /careers/:slug/jobs/:id': 'public by design (Phase 60): one public open job of that organisation',
    'modules/hr/talent.ts: POST /careers/:slug/jobs/:id/apply': 'public by design (Phase 60): job application with consent, honeypot and 5/min per IP; the same e-mail updates its own application; returns only a 30-minute CV upload code',
    'modules/hr/talent.ts: POST /careers/cv/:token': 'public by design (Phase 60): random 24-byte upload code (only its hash is stored, 30-minute expiry) for that one application; PDF or photo only',
    'modules/ops/schoolpipeline.ts: POST /sign/:token/code': 'public by design: the signing link; 3 codes per 15 minutes, sent only to the school contact on file',
    'modules/ops/schoolpipeline.ts: POST /sign/:token': 'public by design: the signing link plus the one-time code sent to the school (5 tries, 10 minutes) and the exact terms fingerprint',
    'modules/ops/schoolpipeline.ts: GET /sign/:token/pdf': 'public by design: the signing link; the signed copy of that one programme, only once signed',
    'modules/organizations/routes.ts: GET /current': 'returns only the caller\'s own organization',
  };
  it('each route file applies requirePerm / requireAnyPerm / requireSuperAdmin to every handler (or is on the reviewed allow-list)', () => {
    const offenders: string[] = [];
    for (const file of walk('modules').filter((f) => f.endsWith('.ts'))) {
      const rel = file.replace(/\\/g, '/');
      if (ALLOW[rel]) continue;
      const src = read(file);
      const routers = [...src.matchAll(/(?:const|let)\s+(\w+)\s*=\s*Router\(\)/g)].map((m) => m[1]);
      for (const r of routers) {
        if (new RegExp(`${r}\\.use\\([^;]*(requirePerm|requireAnyPerm|requireSuperAdmin)`).test(src)) continue;       // gated for the whole router
        for (const m of src.matchAll(new RegExp(`${r}\\.(get|post|put|patch|delete)\\(\\s*['"\`]([^'"\`]*)['"\`]([\\s\\S]*?)(?:wrap\\(|async\\s*\\()`, 'g'))) {
          if (ALLOW[`${rel}: ${m[1].toUpperCase()} ${m[2]}`]) continue;
          // a gate is requirePerm(...) etc. written inline, or a const in this file that was assigned one (e.g. const manage = requirePerm('x'))
          const gates = [...src.matchAll(/(?:const|let)\s+(\w+)\s*=\s*(?:requirePerm|requireAnyPerm|requireSuperAdmin)\(/g)].map((g) => g[1]);
          const gated = /(requirePerm|requireAnyPerm|requireSuperAdmin)/.test(m[3]) || gates.some((g) => new RegExp(`\\b${g}\\b`).test(m[3]));
          if (!gated) offenders.push(`${rel}: ${m[1].toUpperCase()} ${m[2]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('configuration checks', () => {
  const base = { ...env, NODE_ENV: 'production', JWT_SECRET: 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0', CORS_ORIGINS: 'https://os.example.in', TRUST_PROXY: 'true', BCRYPT_COST: 12, SUPER_ADMIN_PASSWORD: undefined } as typeof env;
  const run = (e: Partial<typeof env>, cors = ['https://os.example.in']) => preflight({ env: { ...base, ...e } as typeof env, isProd: true, corsOrigins: cors });
  it('a clean production config has no findings; development has none by design', () => {
    expect(run({}).filter((f) => f.code !== 'DB_NO_TLS')).toEqual([]);
    expect(preflight({ env: base, isProd: false, corsOrigins: ['http://localhost:5173'] })).toEqual([]);
  });
  it('flags the mistakes that matter, by name, never by value', () => {
    expect(run({ JWT_SECRET: 'x'.repeat(40) }).map((f) => f.code)).toContain('WEAK_JWT_SECRET');
    expect(run({ JWT_SECRET: 'x'.repeat(40) }).find((f) => f.code === 'WEAK_JWT_SECRET')!.level).toBe('error');
    expect(run({ JWT_SECRET: 'change-this-secret-' + 'q8w7e6r5t4y3u2i1o0p'.repeat(2) }).find((f) => f.code === 'JWT_SECRET_PLACEHOLDER')!.level).toBe('warn');
    const codes = run({ TRUST_PROXY: 'false', SUPER_ADMIN_PASSWORD: 'Abcdef123456' }, ['http://localhost:5173', 'http://x.in']).map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(['TRUST_PROXY_OFF', 'OWNER_PASSWORD_IN_ENV', 'CORS_LOCALHOST', 'CORS_HTTP']));
    expect(JSON.stringify(run({ SUPER_ADMIN_PASSWORD: 'Abcdef123456' }))).not.toContain('Abcdef123456');
    expect(run({ AISENSY_API_KEY: 'k', AISENSY_WEBHOOK_SECRET: undefined }).map((f) => f.code)).toContain('WEBHOOK_SECRET_MISSING');
  });
});

describe('web security behaviour', () => {
  let w: World, other: World; let ravi: any;
  let rv: ReturnType<typeof client>;
  beforeAll(async () => {
    w = await buildWorld(); other = await buildWorld();
    ravi = await newLearner(w, { full_name: 'Ravi Child', email: `ravi-${uniq()}@kids.test` });
    await w.admin.post(`/api/learners/${ravi.id}/login`, { password: PASSWORD });
    rv = client(await login(ravi.email));
  });
  afterAll(() => { delete process.env.TEST_LIMITS; });

  it('every API answer is uncacheable, traceable and carries the security headers', async () => {
    const r = await request(app).get('/api/health');
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const a = await w.admin.get('/api/learners');
    expect(a.headers['cache-control']).toBe('no-store');
    expect(a.headers['x-content-type-options']).toBe('nosniff'); expect(a.headers['x-powered-by']).toBeUndefined();
    expect(a.headers['permissions-policy']).toContain('camera=()'); expect(a.headers['referrer-policy']).toBeTruthy(); expect(a.headers['content-security-policy']).toContain("default-src 'self'");
    // a hostile request id is replaced, a sane one is kept
    expect((await request(app).get('/api/health').set('X-Request-Id', 'bad id with spaces <script>')).headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect((await request(app).get('/api/health').set('X-Request-Id', 'client-trace-12345')).headers['x-request-id']).toBe('client-trace-12345');
  });

  it('readiness reports database and migrations; the system page is for admins only', async () => {
    const r = await request(app).get('/api/health/ready');
    expect(r.status).toBe(200); expect(r.body.data.checks).toEqual({ database: true, migrations: true });
    expect((await rv.get('/api/system/status')).status).toBe(403);
    const s = await w.admin.get('/api/system/status');
    expect(s.status).toBe(200);
    expect(s.body.data.migrations.pending).toEqual([]); expect(s.body.data.integrity_ok).toBe(true); expect(s.body.data.integrity.length).toBeGreaterThanOrEqual(8);
    expect(s.body.data.traffic.requests).toBeGreaterThan(0); expect(s.body.data.database.reachable).toBe(true);
    expect(JSON.stringify(s.body)).not.toMatch(/password|secret_key|AISENSY_API_KEY|test-aisensy-key|JWT/i);
  });

  it('the integrity checks really detect a broken invariant', async () => {
    const [{ id: batchId }] = await query(`SELECT id FROM batches WHERE org_id = $1 LIMIT 1`, [w.orgId]);
    await exec(`UPDATE batches SET capacity = 1 WHERE id = $1`, [batchId]);
    const l2 = await newLearner(w, { batch_ids: [] }); const l3 = await newLearner(w, { batch_ids: [] });
    for (const l of [l2, l3]) await exec(`INSERT INTO learner_batch_memberships (id, org_id, learner_id, batch_id, status) VALUES (UUID(), $1, $2, $3, 'active')`, [w.orgId, l.id, batchId]);
    const s = (await w.admin.get('/api/system/status')).body.data;
    expect(s.integrity_ok).toBe(false); expect(s.integrity.find((c: any) => c.id === 'capacity').count).toBeGreaterThanOrEqual(1);
    expect((await other.admin.get('/api/system/status')).body.data.integrity_ok).toBe(true);        // other tenant is unaffected
    await exec(`DELETE FROM learner_batch_memberships WHERE batch_id = $1`, [batchId]);
  });

  it('sign-in does not reveal whether an account exists, and locks after repeated failures', async () => {
    const unknown = await request(app).post('/api/auth/login').send({ email: `nobody-${uniq()}@x.dev`, password: 'whatever-123' });
    const wrong = await request(app).post('/api/auth/login').send({ email: ravi.email, password: 'wrong-password-1' });
    expect(unknown.status).toBe(401); expect(wrong.status).toBe(401); expect(unknown.body.error.message).toBe(wrong.body.error.message);
    for (let i = 0; i < env.MAX_FAILED_LOGINS; i++) await request(app).post('/api/auth/login').send({ email: ravi.email, password: `wrong-${i}-password` });
    const locked = await request(app).post('/api/auth/login').send({ email: ravi.email, password: PASSWORD });
    expect(locked.status).toBeGreaterThanOrEqual(400); expect(locked.status).not.toBe(200);
    await exec(`UPDATE users SET locked_until = NULL, failed_login_count = 0 WHERE email = $1`, [ravi.email]);
    expect((await request(app).post('/api/auth/login').send({ email: ravi.email, password: PASSWORD })).status).toBe(200);
  });

  it('cookie sessions need the CSRF token; bearer clients do not; refresh tokens are single-use; logout ends token-only sessions', async () => {
    const agent = request.agent(app);
    const li = await agent.post('/api/auth/login').send({ email: ravi.email, password: PASSWORD });
    expect(li.status).toBe(200);
    const csrf = li.body.data.csrf_token;
    expect((await agent.post('/api/auth/change-password').send({ current_password: PASSWORD, new_password: PASSWORD + 'x' })).status).toBe(403);   // no CSRF header
    expect((await agent.post('/api/auth/change-password').set('X-CSRF-Token', 'not-the-token').send({ current_password: PASSWORD, new_password: PASSWORD + 'x' })).status).toBe(403);
    const refreshCookie = (li.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('rk_rt='))!.split(';')[0].slice(6);
    expect((await request(app).post('/api/auth/refresh').send({ refresh_token: refreshCookie })).status).toBe(200);
    expect((await request(app).post('/api/auth/refresh').send({ refresh_token: refreshCookie })).status).toBe(401);           // already used
    void csrf;
    const t = (await request(app).post('/api/auth/login').set('X-Token-Delivery', 'body').send({ email: ravi.email, password: PASSWORD })).body.data.access_token;
    expect((await request(app).get('/api/dashboard').set('Authorization', `Bearer ${t}`)).status).toBe(200);
    expect((await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${t}`).send({})).status).toBe(200);
    expect((await request(app).get('/api/dashboard').set('Authorization', `Bearer ${t}`)).status).toBe(401);                    // token dies with the session
    expect((await request(app).get('/api/dashboard').set('Authorization', 'Bearer not.a.jwt')).status).toBe(401);
  });

  it('secrets never appear in responses', async () => {
    for (const url of ['/api/users', '/api/teachers', `/api/learners/${ravi.id}`, '/api/auth/me', '/api/audit?page_size=100']) {
      const r = await w.admin.get(url); expect(JSON.stringify(r.body), url).not.toMatch(/password_hash|\$2[aby]\$|refresh_token_hash/);
    }
  });

  it('unknown fields are ignored (no mass assignment) and injection strings are just text', async () => {
    const before = (await w.admin.get(`/api/learners/${ravi.id}`)).body.data;
    const r = await w.admin.patch(`/api/learners/${ravi.id}`, { school: 'DAV', org_id: other.orgId, learner_code: 'HACKED', status: 'archived-ish', deleted_at: '2000-01-01' });
    expect([200, 400]).toContain(r.status);
    const after = (await w.admin.get(`/api/learners/${ravi.id}`)).body.data;
    expect(after.org_id).toBe(before.org_id); expect(after.learner_code).toBe(before.learner_code); expect(after.deleted_at ?? null).toBeNull();
    const inj = await w.admin.get(`/api/learners?q=${encodeURIComponent("' OR 1=1; DROP TABLE learners; --")}`);
    expect(inj.status).toBe(200); expect(inj.body.data).toHaveLength(0);
    expect((await w.admin.get('/api/learners?sort=password_hash')).status).toBe(400);
    expect((await w.admin.get('/api/learners?page=abc')).status).toBe(400);
    expect((await w.admin.get('/api/learners/not-a-uuid')).status).toBe(400);
    expect((await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{bad json')).status).toBe(400);
  });

  it('the expensive endpoints are rate limited per user', async () => {
    process.env.TEST_LIMITS = '1';
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) codes.push((await w.admin.post('/api/reports/batch/export', { format: 'csv' })).status);
    delete process.env.TEST_LIMITS;
    expect(codes.slice(0, 12).every((c) => c === 200)).toBe(true); expect(codes.slice(12)).toEqual([429, 429]);
    expect((await client(await login(other.adminEmail)).post('/api/reports/batch/export', { format: 'csv' })).status).toBe(200);   // another user is not throttled by this one
  });

  it('housekeeping removes only what has no business value', async () => {
    const f = await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, created_at) SELECT UUID(), $1, id, 'old.pdf', 'application/pdf', 4, 'x', 'abcd', DATE_SUB(NOW(3), INTERVAL 5 DAY) FROM users WHERE org_id = $1 LIMIT 1`, [w.orgId]);
    expect(f.affectedRows).toBe(1);
    await exec(`INSERT INTO auth_sessions (id, user_id, refresh_token_hash, expires_at) SELECT UUID(), id, SHA2(UUID(), 256), DATE_SUB(NOW(3), INTERVAL 40 DAY) FROM users WHERE org_id = $1 LIMIT 1`, [w.orgId]);
    const learnersBefore = Number((await query(`SELECT COUNT(*) AS n FROM learners WHERE org_id = $1`, [w.orgId]))[0].n);
    const r = await runMaintenance();
    expect(r.orphan_files).toBeGreaterThanOrEqual(1); expect(r.expired_sessions).toBeGreaterThanOrEqual(1);
    expect(Number((await query(`SELECT COUNT(*) AS n FROM learners WHERE org_id = $1`, [w.orgId]))[0].n)).toBe(learnersBefore);
    expect(Number((await query(`SELECT COUNT(*) AS n FROM audit_logs WHERE org_id = $1`, [w.orgId]))[0].n)).toBeGreaterThan(0);
  });
});
