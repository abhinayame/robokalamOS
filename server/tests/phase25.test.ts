import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, PASSWORD, uniq, type World } from './helpers.js';
import { setEmailProvider, type EmailMessage, type EmailProvider, type EmailResult } from '../src/modules/email/provider.js';
import { runEmailWorkerOnce } from '../src/modules/email/outbox.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type PaymentProvider } from '../src/modules/fees/razorpay.js';
import { runWaitlistOnce } from '../src/modules/demo/growth.js';
import { shareToken } from '../src/modules/demo/after.js';

class FakeMail implements EmailProvider { sent: EmailMessage[] = []; async send(m: EmailMessage): Promise<EmailResult> { this.sent.push(m); return { ok: true, id: 'm' }; } }
const mail = new FakeMail();
const drain = async () => { for (let i = 0; i < 6; i++) if (!(await runEmailWorkerOnce({ provider: mail, limit: 200 })).claimed) break; };
class FakeRzp implements PaymentProvider { links: LinkInput[] = []; n = 0; async createLink(i: LinkInput): Promise<LinkResult> { this.links.push(i); return { ok: true, id: `plink_g${++this.n}${uniq()}`, shortUrl: `https://rzp.io/i/g${this.n}` }; } async cancelLink() {} }
const rzp = new FakeRzp();
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const H = 3600_000;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);

let w: World, other: World; let admin: ReturnType<typeof client>, teacher: ReturnType<typeof client>;
let slug = ''; let paidSlot = ''; let freeSlot = '';
const pub = (path: string, body?: object) => body ? request(app).post(`/api/public/demo/${slug}${path}`).send(body) : request(app).get(`/api/public/demo/${slug}${path}`);
const man = (token: string, path = '', body?: object) => body ? request(app).post(`/api/public/demo/manage/${token}${path}`).send(body) : request(app).get(`/api/public/demo/manage/${token}${path}`);
const tokenOf = (url: string) => url.split('/book-demo/manage/')[1]!;
const bookingOf = async (name: string) => queryOne(`SELECT b.* FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE l.full_name = $1 AND b.org_id = $2 ORDER BY b.created_at DESC LIMIT 1`, [name, w.orgId]);
const kid = (name: string, extra: object = {}) => ({ child_name: name, parent_name: `${name} Parent`, mobile: mobile(), ...extra });
/** Book a free seat, then move the slot into the past and mark attended. */
async function attended(name: string) {
  const s = (await admin.post('/api/demo/slots', { title: `Robot day ${uniq()}`, starts_at: iso(30 * H), ends_at: iso(32 * H), capacity: 10, course_id: w.courseRobotics })).body.data.id;
  const r = await pub('/book', { slot_id: s, ...kid(name, { email: `${uniq()}@fam.test` }) });
  await exec(`UPDATE demo_slots SET starts_at = DATE_SUB(NOW(3), INTERVAL 3 HOUR), ends_at = DATE_SUB(NOW(3), INTERVAL 1 HOUR) WHERE id = $1`, [s]);
  const b = (await bookingOf(name))!;
  expect((await admin.post(`/api/demo/bookings/${b.id}/status`, { status: 'attended' })).status).toBe(200);
  return { id: b.id as string, learner_id: b.learner_id as string, token: tokenOf(r.body.data.manage_url) };
}

beforeAll(async () => {
  setEmailProvider(mail); setPaymentProvider(rzp);
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  teacher = client(await login(w.teachers.t1.email));
  await admin.put('/api/demo/settings', { enabled: true });
  paidSlot = (await admin.post('/api/demo/slots', { title: 'Build Your First Robot', starts_at: iso(48 * H), ends_at: iso(50 * H), capacity: 20, price: 299 })).body.data.id;
  freeSlot = (await admin.post('/api/demo/slots', { title: 'Free taster', starts_at: iso(52 * H), ends_at: iso(53 * H), capacity: 20 })).body.data.id;
});
afterAll(async () => { setEmailProvider(null); setPaymentProvider(null); await exec(`UPDATE reminder_rules SET enabled = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('promo codes', () => {
  it('staff create codes; bad ones are refused', async () => {
    expect((await teacher.post('/api/demo/promos', { code: 'NOPE10', kind: 'percent', value: 10 })).status).toBe(403);
    expect((await admin.post('/api/demo/promos', { code: 'BAD', kind: 'percent', value: 150 })).status).toBe(400);
    expect((await admin.post('/api/demo/promos', { code: 'half50', kind: 'percent', value: 50, max_uses: 2 })).status).toBe(201);
    expect((await admin.post('/api/demo/promos', { code: 'HALF50', kind: 'flat', value: 10 })).status).toBe(409);
    expect((await admin.post('/api/demo/promos', { code: 'FREESEAT', kind: 'free', max_uses: 1 })).status).toBe(201);
    const list = (await admin.get('/api/demo/promos')).body.data; expect(list.find((p: any) => p.code === 'HALF50')).toMatchObject({ label: '50% off', used_count: 0 });
    expect((await other.admin.get('/api/demo/promos')).body.data).toHaveLength(0);
  });
  it('the price check shows the discount, and booking applies it once', async () => {
    const p = (await pub(`/price?slot_id=${paidSlot}&promo_code=half50`)).body.data; expect(p).toMatchObject({ valid: true, price: 299, discount: 149.5, total: 149.5 });
    expect((await pub(`/price?slot_id=${paidSlot}&promo_code=WRONG`)).status).toBe(400);
    const r = await pub('/book', { slot_id: paidSlot, ...kid('Promo Kid'), promo_code: 'HALF50' }); expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'pending_payment', price: 149.5, discount: 149.5 });
    expect(rzp.links.at(-1)!.amountPaise).toBe(14950);
    expect(await bookingOf('Promo Kid')).toMatchObject({ amount_paise: 14950, list_price_paise: 29900, discount_paise: 14950 });
    expect((await queryOne(`SELECT used_count FROM demo_promos WHERE code = 'HALF50' AND org_id = $1`, [w.orgId]))!.used_count).toBe(1);
  });
  it('a free-seat code books at once without payment, and runs out', async () => {
    const r = await pub('/book', { slot_id: paidSlot, ...kid('Free Code Kid'), promo_code: 'FREESEAT' });
    expect(r.status).toBe(201); expect(r.body.data).toMatchObject({ status: 'booked', pay_url: null, price: 0 });
    expect((await pub('/book', { slot_id: paidSlot, ...kid('Too Late Kid'), promo_code: 'FREESEAT' })).status).toBe(400);
    const id = (await admin.get('/api/demo/promos')).body.data.find((p: any) => p.code === 'HALF50').id;
    expect((await admin.patch(`/api/demo/promos/${id}`, { active: false })).status).toBe(200);
    expect((await pub(`/price?slot_id=${paidSlot}&promo_code=HALF50`)).status).toBe(400);
  });
});

describe('waitlist', () => {
  let tiny = '';
  it('a full slot is listed separately and families can join its waitlist', async () => {
    tiny = (await admin.post('/api/demo/slots', { title: 'Tiny robot class', starts_at: iso(40 * H), ends_at: iso(41 * H), capacity: 1 })).body.data.id;
    expect((await pub('/waitlist', { slot_id: tiny, ...kid('Early Waiter') })).status).toBe(409);       // seats free: book instead
    expect((await pub('/book', { slot_id: tiny, ...kid('Seat Taker') })).status).toBe(201);
    const s = (await pub('/slots')).body.data; expect(s.slots.find((x: any) => x.id === tiny)).toBeUndefined(); expect(s.full.find((x: any) => x.id === tiny)).toMatchObject({ waiting: 0 });
    const r = await pub('/waitlist', { slot_id: tiny, ...kid('Waiter One', { email: `w1-${uniq()}@fam.test` }) }); expect(r.status).toBe(201); expect(r.body.data.position).toBe(1);
    expect((await pub('/waitlist', { slot_id: tiny, ...kid('Waiter Two') })).body.data.position).toBe(2);
    expect((await admin.get('/api/demo/waitlist')).body.data.filter((x: any) => x.slot_id === tiny)).toHaveLength(2);
  });
  it('a freed seat is offered to the first family, held for them, and booked by them', async () => {
    mail.sent = [];
    const taker = (await bookingOf('Seat Taker'))!;
    expect((await admin.post(`/api/demo/bookings/${taker.id}/status`, { status: 'cancelled' })).status).toBe(200);
    expect((await runWaitlistOnce()).offered).toBeGreaterThanOrEqual(1);
    const one = await queryOne(`SELECT w.status FROM demo_waitlist w JOIN learners l ON l.id = w.learner_id WHERE l.full_name = 'Waiter One'`);
    expect(one!.status).toBe('offered');
    await drain(); expect(mail.sent.find((m) => /A seat opened up/.test(m.subject))).toBeTruthy();
    expect((await pub('/slots')).body.data.slots.find((x: any) => x.id === tiny)).toBeUndefined();           // held for Waiter One
    expect((await pub('/book', { slot_id: tiny, ...kid('Queue Jumper') })).status).toBe(409);
    const wl = await queryOne(`SELECT pa.mobile FROM learners l JOIN learner_parents lp ON lp.learner_id = l.id JOIN parents pa ON pa.id = lp.parent_id WHERE l.full_name = 'Waiter One' AND l.org_id = $1`, [w.orgId]);
    const r = await pub('/book', { slot_id: tiny, child_name: 'Waiter One', parent_name: 'Waiter One Parent', mobile: wl!.mobile }); expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await queryOne(`SELECT w.status FROM demo_waitlist w JOIN learners l ON l.id = w.learner_id WHERE l.full_name = 'Waiter One'`))!.status).toBe('booked');
  });
});

describe('referrals', () => {
  let ref: { id: string; learner_id: string; token: string }; let code = '';
  it('every booked family gets an invite link on their booking page', async () => {
    ref = await attended('Ria Referrer');
    const m = (await man(ref.token)).body.data; expect(m.referral.code).toMatch(/^RIA[A-Z0-9]{3}$/); expect(m.referral.link).toContain(`/book-demo/${slug}?invite=`);
    code = m.referral.code;
    expect((await man(ref.token)).body.data.referral.code).toBe(code);                                     // stable
  });
  it('a friend who books with the link gets the set discount, and is linked to the referrer', async () => {
    expect((await admin.put('/api/demo/growth-settings', { referral_discount: 100, referral_reward: 500 })).status).toBe(200);
    expect((await pub(`/price?slot_id=${paidSlot}&invite=${code}`)).body.data).toMatchObject({ valid: true, discount: 100, total: 199 });
    const r = await pub('/book', { slot_id: paidSlot, ...kid('Friend Kid'), invite: code }); expect(r.status).toBe(201); expect(r.body.data.price).toBe(199);
    const f = (await bookingOf('Friend Kid'))!;
    expect((await queryOne(`SELECT referred_by_learner_id FROM crm_leads WHERE learner_id = $1`, [f.learner_id]))!.referred_by_learner_id).toBe(ref.learner_id);
    expect(f.source).toBe('referral');
    const list = (await admin.get('/api/demo/referrals')).body.data; expect(list.referrers[0]).toMatchObject({ referrer_id: ref.learner_id, invited: 1, enrolled: 0 });
  });
  it('the reward can be marked given once, only after the friend enrols', async () => {
    const f = (await bookingOf('Friend Kid'))!;
    expect((await admin.post(`/api/demo/referrals/${f.learner_id}/reward`)).status).toBe(409);
    await exec(`UPDATE crm_leads SET lead_status = 'converted' WHERE learner_id = $1`, [f.learner_id]);
    expect((await admin.get('/api/demo/referrals')).body.data.referrers[0]).toMatchObject({ enrolled: 1, rewards_due: 1 });
    expect((await teacher.post(`/api/demo/referrals/${f.learner_id}/reward`)).status).toBe(403);
    expect((await admin.post(`/api/demo/referrals/${f.learner_id}/reward`)).status).toBe(200);
    expect((await admin.post(`/api/demo/referrals/${f.learner_id}/reward`)).status).toBe(409);
    expect((await man(ref.token)).body.data.referral).toMatchObject({ invited: 1, enrolled: 1, friend_discount: 100, reward: 500 });
  });
});

describe('the course plan after the workshop', () => {
  let a: { id: string; learner_id: string; token: string };
  it('trainer notes and a recommended course appear on the parent\'s page with open batches', async () => {
    a = await attended('Plan Kid');
    expect((await teacher.put(`/api/demo/bookings/${a.id}/plan`, { interests: ['coding'] })).status).toBe(403);
    expect((await admin.put(`/api/demo/bookings/${a.id}/plan`, { interests: ['robotics', 'coding'], note: 'Built the line follower fastest', recommended_course_id: w.courseRobotics })).status).toBe(200);
    const m = (await man(a.token)).body.data;
    expect(m.plan.interests).toEqual(['robotics', 'coding']); expect(m.plan.trainer_note).toContain('line follower');
    expect(m.plan.course.id).toBe(w.courseRobotics);
    expect(m.plan.batches.map((b: any) => b.id)).toEqual(expect.arrayContaining([w.batches.roboA, w.batches.roboB]));
    expect(m.plan.batches.map((b: any) => b.id)).not.toContain(w.batches.pyB);
    expect(m.plan.credit).toBeNull();                                                                       // a free demo: no fee credit
  });
  it('the family can ask for a seat in a batch: a hot lead with the batch on it', async () => {
    expect((await man(a.token, '/next-step', { batch_id: w.batches.roboA, call_time: 'evening' })).status).toBe(200);
    expect((await queryOne(`SELECT requested_batch_id FROM demo_bookings WHERE id = $1`, [a.id]))!.requested_batch_id).toBe(w.batches.roboA);
    expect(await queryOne(`SELECT temperature, interested_course_id FROM crm_leads WHERE learner_id = $1`, [a.learner_id])).toMatchObject({ temperature: 'hot', interested_course_id: w.courseRobotics });
    expect((await man(a.token)).body.data.plan.requested_batch_id).toBe(w.batches.roboA);
  });
});

describe('robot share page and certificate', () => {
  let a: { id: string; learner_id: string; token: string };
  it('a certificate is issued on attendance once a design is chosen', async () => {
    const d = (await admin.post('/api/certificates/designs', { name: `Demo ${uniq()}`, title_text: 'Robot Builder', body_text: 'built a robot at {org_name} in {course_name} on {date}.' })).body.data.id;
    expect((await admin.put('/api/demo/growth-settings', { certificate_design_id: d })).status).toBe(200);
    a = await attended('Share Kid');
    const b = await queryOne(`SELECT certificate_id FROM demo_bookings WHERE id = $1`, [a.id]); expect(b!.certificate_id).toBeTruthy();
    const c = await queryOne(`SELECT code, recipient_name FROM certificates WHERE id = $1`, [b!.certificate_id]); expect(c!.recipient_name).toBe('Share Kid');
    const pdf = await man(a.token, '/certificate.pdf'); expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toContain('application/pdf');
  });
  it('staff add a robot photo; the public page stays off until the parent switches it on', async () => {
    const tok = await login(w.adminEmail);
    expect((await request(app).post(`/api/demo/bookings/${a.id}/photo?name=robot.exe`).set('Authorization', `Bearer ${tok}`).set('Content-Type', 'application/octet-stream').send(PNG)).status).toBe(400);
    const r = await request(app).post(`/api/demo/bookings/${a.id}/photo?name=robot.png`).set('Authorization', `Bearer ${tok}`).set('Content-Type', 'application/octet-stream').send(PNG);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const bad = await request(app).post(`/api/demo/bookings/${a.id}/photo?name=robot.png`).set('Authorization', `Bearer ${tok}`).set('Content-Type', 'application/octet-stream').send(Buffer.from('not an image at all'));
    expect(bad.status).toBe(400);
    const st = shareToken(a.id);
    expect((await request(app).get(`/api/public/demo/share/${st}`)).status).toBe(404);
    expect((await request(app).get(`/api/public/demo/share/${a.token}`)).status).toBe(404);                 // the manage token is not a share token
    const on = await man(a.token, '/share', { enabled: true }); expect(on.status).toBe(200); expect(on.body.data.url).toContain(`/robot/${st}`);
    const page = (await request(app).get(`/api/public/demo/share/${st}`)).body.data;
    expect(page).toMatchObject({ child_first_name: 'Share' }); expect(JSON.stringify(page)).not.toContain('Share Kid Parent');
    expect(page.photo_url).toContain('/photo'); expect(page.certificate.code).toMatch(/^RKC-/); expect(page.invite.link).toContain('invite=');
    const ph = await request(app).get(`/api/public/demo/share/${st}/photo`); expect(ph.status).toBe(200); expect(ph.headers['content-type']).toBe('image/png');
    expect((await request(app).get(`/api/public/demo/share/${st}/certificate.pdf`)).status).toBe(200);
    expect((await man(a.token, '/share', { enabled: false })).status).toBe(200);
    expect((await request(app).get(`/api/public/demo/share/${st}/photo`)).status).toBe(404);
    expect((await other.admin.get(`/api/demo/bookings/${a.id}/photo`)).status).toBe(404);
  });
});

describe('counsellor call queue', () => {
  it('ranks families who asked for a call first, and logs call outcomes', async () => {
    expect((await teacher.get('/api/demo/queue')).status).toBe(403);
    await pub('/enquire', { ...kid('Queue Enquiry') });
    const qr = await admin.get('/api/demo/queue'); expect(qr.status, JSON.stringify(qr.body)).toBe(200); const q = qr.body.data;
    const plan = q.find((r: any) => r.child === 'Plan Kid'); const enq = q.find((r: any) => r.child === 'Queue Enquiry');
    expect(plan.reasons.join(' ')).toContain('Asked to join'); expect(enq.reasons).toContain('New enquiry, not called yet');
    expect(q.indexOf(plan)).toBeLessThan(q.indexOf(enq)); expect(plan.script).toBeTruthy();
    expect((await admin.post(`/api/demo/queue/${enq.learner_id}/outcome`, { outcome: 'no_answer' })).status).toBe(200);
    expect(await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [enq.learner_id])).toMatchObject({ lead_status: 'contacted' });
    expect(await queryOne(`SELECT 1 FROM follow_ups WHERE learner_id = $1 AND status = 'open' AND note = 'Try calling again'`, [enq.learner_id])).toBeTruthy();
    const again = (await admin.get('/api/demo/queue')).body.data.find((r: any) => r.child === 'Queue Enquiry'); expect(again?.reasons ?? []).not.toContain('New enquiry, not called yet');
    expect((await admin.post(`/api/demo/queue/${enq.learner_id}/outcome`, { outcome: 'not_interested', note: 'Too far' })).status).toBe(200);
    expect((await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [enq.learner_id]))!.lead_status).toBe('not_interested');
    expect((await other.admin.post(`/api/demo/queue/${enq.learner_id}/outcome`, { outcome: 'interested' })).status).toBe(404);
  });
});

void PASSWORD; void query;
