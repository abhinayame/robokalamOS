import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { env } from '../src/config/env.js';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { setEmailProvider, type EmailMessage, type EmailProvider, type EmailResult } from '../src/modules/email/provider.js';
import { runEmailWorkerOnce } from '../src/modules/email/outbox.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type PaymentProvider } from '../src/modules/fees/razorpay.js';
import { runAdEventsOnce, setAdSender } from '../src/modules/demo/ads.js';

class FakeMail implements EmailProvider { sent: EmailMessage[] = []; async send(m: EmailMessage): Promise<EmailResult> { this.sent.push(m); return { ok: true, id: 'm' }; } }
const mail = new FakeMail();
const drain = async () => { for (let i = 0; i < 6; i++) if (!(await runEmailWorkerOnce({ provider: mail, limit: 200 })).claimed) break; };
class FakeRzp implements PaymentProvider { links: LinkInput[] = []; ids: string[] = []; n = 0; async createLink(i: LinkInput): Promise<LinkResult> { this.links.push(i); const id = `plink_e${++this.n}${uniq()}`; this.ids.push(id); return { ok: true, id, shortUrl: `https://rzp.io/i/e${this.n}` }; } async cancelLink() {} }
const rzp = new FakeRzp();
const WH = 'test-rzp-webhook-secret';
const hook = (body: object) => { const raw = JSON.stringify(body); return request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', crypto.createHmac('sha256', WH).update(raw).digest('hex')).set('X-Razorpay-Event-Id', `evt_${uniq()}`).send(raw); };
const paid = (link: string, pay: string, amt: number) => ({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: link, amount_paid: amt, status: 'paid' } }, payment: { entity: { id: pay, amount: amt, method: 'upi' } } } });
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const H = 3600_000;

let w: World, other: World; let admin: ReturnType<typeof client>, teacher: ReturnType<typeof client>;
let slug = ''; let planId = ''; let cheapPlan = '';
const pub = (path: string, body?: object) => body ? request(app).post(`/api/public/demo/${slug}${path}`).send(body) : request(app).get(`/api/public/demo/${slug}${path}`);
const man = (token: string, path = '', body?: object) => body ? request(app).post(`/api/public/demo/manage/${token}${path}`).send(body) : request(app).get(`/api/public/demo/manage/${token}${path}`);
const tokenOf = (url: string) => url.split('/book-demo/manage/')[1]!;
const kid = (name: string, extra: object = {}) => ({ child_name: name, parent_name: `${name} Parent`, mobile: mobile(), email: `${uniq()}@fam.test`, ...extra });

/** A paid (₹299) demo, paid through the webhook, then attended. */
async function paidAndAttended(name: string, extra: object = {}) {
  const s = (await admin.post('/api/demo/slots', { title: `Robot day ${uniq()}`, starts_at: iso(30 * H), ends_at: iso(32 * H), capacity: 10, price: 299, course_id: w.courseRobotics })).body.data.id;
  const r = await pub('/book', { slot_id: s, ...kid(name), ...extra }); expect(r.status, JSON.stringify(r.body)).toBe(201);
  const b = (await queryOne(`SELECT b.* FROM demo_bookings b WHERE b.slot_id = $1`, [s]))!;
  expect((await hook(paid(b.provider_link_id, `pay_${uniq()}`, 29900))).body.data.outcome).toBe('demo_paid');
  await exec(`UPDATE demo_slots SET starts_at = DATE_SUB(NOW(3), INTERVAL 3 HOUR), ends_at = DATE_SUB(NOW(3), INTERVAL 1 HOUR) WHERE id = $1`, [s]);
  expect((await admin.post(`/api/demo/bookings/${b.id}/status`, { status: 'attended' })).status).toBe(200);
  return { id: b.id as string, learner_id: b.learner_id as string, token: tokenOf(r.body.data.manage_url), slot: s };
}

beforeAll(async () => {
  setEmailProvider(mail); setPaymentProvider(rzp);
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  teacher = client(await login(w.teachers.t1.email));
  await admin.put('/api/demo/settings', { enabled: true, alert_emails: 'team@robo.test' });
  planId = (await admin.post('/api/fees/plans', { name: `Robotics term ${uniq()}`, items: [{ label: 'First instalment', amount: 2500, due_days: 0 }, { label: 'Second instalment', amount: 2500, due_days: 30 }] })).body.data.id;
  cheapPlan = (await admin.post('/api/fees/plans', { name: `Mini ${uniq()}`, items: [{ label: 'Start', amount: 200, due_days: 0 }, { label: 'Rest', amount: 800, due_days: 30 }] })).body.data.id;
});
afterAll(async () => { setEmailProvider(null); setPaymentProvider(null); setAdSender(null); Object.assign(env, { META_PIXEL_ID: undefined, META_CAPI_TOKEN: undefined }); await exec(`UPDATE reminder_rules SET enabled = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('enrol and pay online', () => {
  let a: Awaited<ReturnType<typeof paidAndAttended>>;
  it('only courses with a plan for online enrolment offer it, and only to the fee managers who set it', async () => {
    a = await paidAndAttended('Enrol Kid');
    expect((await man(a.token)).body.data.plan.enrol).toEqual({});
    expect((await teacher.put(`/api/demo/enrol-plans/${w.courseRobotics}`, { fee_plan_id: planId })).status).toBe(403);
    expect((await admin.put(`/api/demo/enrol-plans/${w.courseRobotics}`, { fee_plan_id: planId })).status).toBe(200);
    const plans = (await admin.get('/api/demo/enrol-plans')).body.data; expect(plans.courses.find((c: any) => c.id === w.courseRobotics)).toMatchObject({ fee_plan_id: planId, enabled: true });
    const offer = (await man(a.token)).body.data.plan.enrol[w.batches.roboA];
    expect(offer).toMatchObject({ first: 2500, credit: 299, pay_now: 2201, total: 5000, parts: 2 });
  });
  it('the payment admits the child: seat, fee plan, the ₹299 credit and the payment applied, lead converted', async () => {
    const r = await man(a.token, '/enrol', { batch_id: w.batches.roboA }); expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.pay_url).toMatch(/^https:\/\/rzp\.io/); expect(rzp.links.at(-1)!.amountPaise).toBe(220100);
    expect((await man(a.token, '/enrol', { batch_id: w.batches.roboA })).body.data.pay_url).toBe(r.body.data.pay_url);   // same link again
    mail.sent = [];
    const link = rzp.ids.at(-1)!;
    expect((await hook(paid(link, 'pay_enrol_1', 220100))).body.data.outcome).toBe('enrolment_paid');
    expect((await hook(paid(link, 'pay_enrol_1', 220100))).body.data.outcome).toBe('duplicate');
    expect(await queryOne(`SELECT status FROM learner_batch_memberships WHERE learner_id = $1 AND batch_id = $2`, [a.learner_id, w.batches.roboA])).toMatchObject({ status: 'active' });
    const inst = await query(`SELECT label, amount, paid_amount, status FROM fee_installments WHERE learner_id = $1 ORDER BY due_date`, [a.learner_id]);
    expect(inst).toHaveLength(2); expect(inst[0]).toMatchObject({ status: 'paid' }); expect(Number(inst[0]!.paid_amount)).toBe(2500); expect(inst[1]).toMatchObject({ status: 'pending' });
    const demoPay = await queryOne(`SELECT p.unallocated_amount FROM demo_bookings b JOIN payments p ON p.id = b.payment_id WHERE b.id = $1`, [a.id]); expect(Number(demoPay!.unallocated_amount)).toBe(0);
    expect((await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [a.learner_id]))!.lead_status).toBe('converted');
    expect((await man(a.token)).body.data.plan.enrolment).toMatchObject({ status: 'enrolled' });
    await drain(); expect(mail.sent.some((m) => /Welcome to/.test(m.subject))).toBe(true); expect(mail.sent.some((m) => m.to === 'team@robo.test' && /Enrolled online/.test(m.subject))).toBe(true);
    expect((await man(a.token, '/enrol', { batch_id: w.batches.roboA })).status).toBe(409);
    expect((await admin.get('/api/demo/enrolments')).body.data[0]).toMatchObject({ status: 'enrolled', batch_name: 'Robotics Batch A' });
  });
  it('when the credit covers the first instalment, the child is enrolled without paying', async () => {
    await admin.put(`/api/demo/enrol-plans/${w.courseRobotics}`, { fee_plan_id: cheapPlan });
    const b = await paidAndAttended('Credit Kid');
    expect((await man(b.token)).body.data.plan.enrol[w.batches.roboB]).toMatchObject({ first: 200, credit: 200, pay_now: 0 });
    const r = await man(b.token, '/enrol', { batch_id: w.batches.roboB }); expect(r.body.data).toEqual({ enrolled: true });
    expect(await queryOne(`SELECT 1 FROM learner_batch_memberships WHERE learner_id = $1 AND batch_id = $2 AND status = 'active'`, [b.learner_id, w.batches.roboB])).toBeTruthy();
    const left = await queryOne(`SELECT p.unallocated_amount FROM demo_bookings d JOIN payments p ON p.id = d.payment_id WHERE d.id = $1`, [b.id]); expect(Number(left!.unallocated_amount)).toBe(99);   // the rest stays as credit
    await admin.put(`/api/demo/enrol-plans/${w.courseRobotics}`, { fee_plan_id: planId });
  });
  it('a batch that filled up before the money arrived keeps the money as credit and tells the team', async () => {
    const tiny = (await admin.post('/api/batches', { name: `Tiny ${uniq()}`, program_id: w.program, course_id: w.courseRobotics, academic_year: '2026-27', capacity: 1, status: 'active' })).body.data.id;
    const c = await paidAndAttended('Late Kid');
    const r = await man(c.token, '/enrol', { batch_id: tiny }); expect(r.status).toBe(200);
    const filler = (await admin.post('/api/learners', { full_name: `Filler ${uniq()}`, mobile: mobile(), batch_ids: [tiny] })); expect(filler.status).toBe(201);
    expect((await hook(paid(rzp.ids.at(-1)!, 'pay_full_1', 220100))).body.data.outcome).toBe('enrolment_paid');
    expect((await queryOne(`SELECT status FROM demo_enrolments WHERE booking_id = $1`, [c.id]))!.status).toBe('failed');
    const pay = await queryOne(`SELECT unallocated_amount FROM payments WHERE provider_payment_id = 'pay_full_1'`); expect(Number(pay!.unallocated_amount)).toBe(2201);
    expect(await queryOne(`SELECT 1 FROM learner_batch_memberships WHERE learner_id = $1 AND batch_id = $2`, [c.learner_id, tiny])).toBeNull();
  });
});

describe('parent feedback and Google reviews', () => {
  it('happy families get the review link; unhappy ones reach the team the same day', async () => {
    await admin.put('/api/demo/review-link', { url: 'https://g.page/r/robokalam-test/review' });
    const s = (await admin.post('/api/demo/slots', { title: `Free ${uniq()}`, starts_at: iso(30 * H), ends_at: iso(31 * H), capacity: 10 })).body.data.id;
    const r1 = await pub('/book', { slot_id: s, ...kid('Happy Kid') }); const r2 = await pub('/book', { slot_id: s, ...kid('Sad Kid') });
    expect((await man(tokenOf(r1.body.data.manage_url), '/feedback', { score: 10 })).status).toBe(409);       // before the workshop
    await exec(`UPDATE demo_slots SET starts_at = DATE_SUB(NOW(3), INTERVAL 3 HOUR), ends_at = DATE_SUB(NOW(3), INTERVAL 1 HOUR) WHERE id = $1`, [s]);
    for (const b of await query(`SELECT id FROM demo_bookings WHERE slot_id = $1`, [s])) await admin.post(`/api/demo/bookings/${b.id}/status`, { status: 'attended' });
    const happy = await man(tokenOf(r1.body.data.manage_url), '/feedback', { score: 10, comment: 'Loved it!' });
    expect(happy.body.data.review_url).toMatch(/\/api\/public\/demo\/manage\/.+\/review$/);                // Phase 30: counted, then on to Google
    expect((await request(app).get(new URL(happy.body.data.review_url).pathname)).headers.location).toBe('https://g.page/r/robokalam-test/review');
    mail.sent = [];
    const sad = await man(tokenOf(r2.body.data.manage_url), '/feedback', { score: 4, comment: 'Too crowded' }); expect(sad.body.data.review_url).toBeNull();
    const sadKid = await queryOne(`SELECT b.learner_id FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE l.full_name = 'Sad Kid'`);
    expect(await queryOne(`SELECT 1 FROM follow_ups WHERE learner_id = $1 AND status = 'open' AND note LIKE '%Feedback 4/10%'`, [sadKid!.learner_id])).toBeTruthy();
    await drain(); expect(mail.sent.some((m) => m.to === 'team@robo.test' && /Feedback 4\/10/.test(m.subject))).toBe(true);
    const f = (await admin.get('/api/demo/feedback')).body.data; expect(f).toMatchObject({ count: 2, promoters: 1, detractors: 1, nps: 0 });
    expect((await man(tokenOf(r1.body.data.manage_url))).body.data.feedback).toMatchObject({ score: 10, review_url: expect.stringMatching(/\/review$/) });
  });
});

describe('partner schools', () => {
  let pid = ''; let report = '';
  it('a school gets its own link, QR code and automatic offer', async () => {
    const promo = (await admin.post('/api/demo/promos', { code: `SCH${uniq()}`.slice(0, 20), kind: 'flat', value: 100 })).body.data;
    const p = await admin.post('/api/demo/partners', { name: 'Sunrise High School', code: 'sunrise', contact_name: 'Principal', promo_id: promo.id });
    expect(p.status, JSON.stringify(p.body)).toBe(201); pid = p.body.data.id; expect(p.body.data.link).toContain(`/book-demo/${slug}?school=SUNRISE`);
    expect((await admin.post('/api/demo/partners', { name: 'Copy', code: 'SUNRISE' })).status).toBe(409);
    expect((await pub('/partner/sunrise')).body.data).toMatchObject({ name: 'Sunrise High School', promo_code: promo.code });
    const qr = await admin.get(`/api/demo/partners/${pid}/qr.png`); expect(qr.status).toBe(200); expect(qr.headers['content-type']).toBe('image/png');
  });
  it('families from the school are tagged, get the offer, and count in the school\'s report (no names)', async () => {
    const s = (await admin.post('/api/demo/slots', { title: `Paid ${uniq()}`, starts_at: iso(40 * H), ends_at: iso(42 * H), capacity: 10, price: 299 })).body.data.id;
    const r = await pub('/book', { slot_id: s, ...kid('School Kid'), school: 'SUNRISE' }); expect(r.status).toBe(201); expect(r.body.data.price).toBe(199);
    const b = (await queryOne(`SELECT * FROM demo_bookings WHERE slot_id = $1`, [s]))!;
    expect(b.partner_id).toBe(pid); expect(b.source).toBe('school:sunrise');
    expect((await queryOne(`SELECT partner_id FROM crm_leads WHERE learner_id = $1`, [b.learner_id]))!.partner_id).toBe(pid);
    await pub('/enquire', { ...kid('School Enquiry'), school: 'sunrise' });
    const list = (await admin.get('/api/demo/partners')).body.data; const me = list.find((x: any) => x.id === pid);
    expect(me.stats).toMatchObject({ families: 2, booked: 0 }); report = me.report_url.split('/partner/')[1];
    const rep = await request(app).get(`/api/public/demo/partner-report/${report}`); expect(rep.status).toBe(200);
    expect(rep.body.data).toMatchObject({ school: 'Sunrise High School', stats: { families: 2 } }); expect(JSON.stringify(rep.body)).not.toContain('School Kid');
    expect((await request(app).get(`/api/public/demo/partner-report/${pid}.wrongsig00000000`)).status).toBe(404);
    expect((await other.admin.get('/api/demo/partners')).body.data).toHaveLength(0);
  });
});

describe('trainer roster', () => {
  it('lists the children of a session for the trainer\'s phone', async () => {
    const s = (await admin.post('/api/demo/slots', { title: `Roster ${uniq()}`, starts_at: iso(20 * H), ends_at: iso(21 * H), capacity: 10 })).body.data.id;
    await pub('/book', { slot_id: s, ...kid('Roster One', { grade: 4 }) }); await pub('/book', { slot_id: s, ...kid('Roster Two') });
    const r = (await admin.get(`/api/demo/slots/${s}/roster`)).body.data;
    expect(r.children.map((c: any) => c.full_name)).toEqual(['Roster One', 'Roster Two']); expect(r.children[0]).toMatchObject({ status: 'booked', grade: 4, has_photo: false });
    expect((await other.admin.get(`/api/demo/slots/${s}/roster`)).status).toBe(404);
  });
});

describe('ad conversions and cost per enrolment', () => {
  it('sends booked and lead events with the ad ids only (never contact details)', async () => {
    Object.assign(env, { META_PIXEL_ID: '123456789', META_CAPI_TOKEN: 'capi-token-test-0001' });
    const sent: { platform: string; body: any }[] = []; setAdSender({ async send(platform, body) { sent.push({ platform, body }); return { ok: true, status: 200, text: '' }; } });
    const s = (await admin.post('/api/demo/slots', { title: `Ads ${uniq()}`, starts_at: iso(40 * H), ends_at: iso(41 * H), capacity: 10 })).body.data.id;
    const k = kid('Ad Kid', { source: 'instagram', ad: { fbp: 'fb.1.1700000000000.123456789', fbc: 'fb.1.1700000000000.AbCdEf', url: 'https://os.example/book-demo/x' } });
    expect((await pub('/book', { slot_id: s, ...k })).status).toBe(201);
    await pub('/enquire', { ...kid('Ad Enquiry', { source: 'google' }), ad: { ga: '123.456' } });
    const out = await runAdEventsOnce(); expect(out.sent).toBeGreaterThanOrEqual(2);
    const booked = sent.find((x) => x.body.data?.[0]?.event_name === 'Schedule')!; expect(booked.body.data[0].user_data.fbp).toBe('fb.1.1700000000000.123456789');
    expect(JSON.stringify(sent)).not.toContain(k.mobile); expect(JSON.stringify(sent)).not.toContain(k.email); expect(JSON.stringify(sent)).not.toContain('Ad Kid');
    expect(sent.some((x) => x.body.data?.[0]?.event_name === 'Lead')).toBe(true);
    expect((await runAdEventsOnce()).sent).toBe(0);                                                                 // once only
  });
  it('reports cost per booking and enrolment per channel from the spend entered', async () => {
    const m = new Date().toISOString().slice(0, 7);
    expect((await teacher.put('/api/demo/ad-spend', { month: m, channel: 'instagram', amount: 1000 })).status).toBe(403);
    expect((await admin.put('/api/demo/ad-spend', { month: m, channel: 'Instagram', amount: 1000 })).status).toBe(200);
    const rr = await admin.get(`/api/demo/roi?month=${m}`); expect(rr.status, JSON.stringify(rr.body)).toBe(200); const r = rr.body.data;
    const ig = r.channels.find((c: any) => c.channel === 'instagram'); expect(ig).toMatchObject({ spend: 1000, booked: 1, cost_per_booking: 1000 });
    expect(r.channels.find((c: any) => c.channel === 'school')).toBeTruthy();
    expect(r.tracking).toMatchObject({ meta: true });
  });
});
