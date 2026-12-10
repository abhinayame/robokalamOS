import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { PASSWORD, app, buildWorld, client, login, mobile, newLearner, uniq, type World } from './helpers.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setProvider, setSessionSender, type SendInput, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type PaymentProvider, type SubInput, type SubResult } from '../src/modules/fees/razorpay.js';
import { runBookingNudgeOnce } from '../src/modules/demo/funnel.js';
import { runEventsOnce } from '../src/modules/events/index.js';
import { setMediaFetcher } from '../src/modules/bots/media.js';
import { setAiRunner } from '../src/lib/ai.js';

class FakeRazorpay implements PaymentProvider {
  links: LinkInput[] = []; subs: SubInput[] = []; cancelled: string[] = []; n = 0;
  async createLink(i: LinkInput): Promise<LinkResult> { this.links.push(i); return { ok: true, id: `plink_f${++this.n}${uniq()}`, shortUrl: `https://rzp.io/i/f${this.n}` }; }
  async cancelLink() { /* not used */ }
  async getLink() { return { status: 'created', payments: [] } as any; }
  async createSubscription(i: SubInput): Promise<SubResult> { this.subs.push(i); const n = ++this.n; return { ok: true, planId: `plan_${n}${uniq()}`, id: `sub_${n}${uniq()}`, shortUrl: `https://rzp.io/i/sub${n}` }; }
  async cancelSubscription(id: string) { this.cancelled.push(id); return true; }
}
const fake = new FakeRazorpay();
export const hook = (body: object) => { const raw = JSON.stringify(body); return request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', crypto.createHmac('sha256', 'test-rzp-webhook-secret').update(raw).digest('hex')).set('X-Razorpay-Event-Id', `evt_${uniq()}`).send(raw); };

let w: World;
const sent: { to: string; m: SessionMessage }[] = [];
const msgs = (digits: string) => sent.filter((x) => x.to === `+91${digits}`).map((x) => x.m as any);
const last = (digits: string) => msgs(digits).at(-1);
const wa = (digits: string, text: string, extra: Record<string, unknown> = {}) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${digits}`, text, replyId: null, name: 'Kavya Rao', orgId: w.orgId, ...extra } as any]);
const iso = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

beforeAll(async () => {
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
  setPaymentProvider(fake);
  w = await buildWorld();
  await w.admin.put('/api/demo/settings', { enabled: true });
});
afterAll(async () => { setSessionSender(null); setPaymentProvider(null); setMediaFetcher(null as any); setAiRunner(null); });

describe('F1 fee autopay', () => {
  let learner: any; let auto: any;
  it('sets up a mandate for a learner, once, and shares the approval link', async () => {
    learner = await newLearner(w, { full_name: 'Auto Pay Kid', parent: { full_name: 'Auto Parent', mobile: mobile(), email: `ap-${uniq()}@fam.test` }, batch_ids: [w.batches.roboA] });
    const r = await w.admin.post('/api/fees/autopay', { learner_id: learner.id, amount: 2500, period: 'monthly', total_count: 6 });
    expect(r.status).toBe(201);
    auto = r.body.data;
    expect(Number(auto.amount)).toBe(2500); expect(auto).toMatchObject({ status: 'created', period: 'monthly', total_count: 6, charged_count: 0 });
    expect(auto.short_url).toMatch(/^https:\/\/rzp\.io\//);
    expect(fake.subs.at(-1)).toMatchObject({ amountPaise: 250000, period: 'monthly', totalCount: 6 });
    const again = await w.admin.post('/api/fees/autopay', { learner_id: learner.id, amount: 3000 });
    expect(again.status).toBe(409); expect(again.body.error.code).toBe('AUTOPAY_EXISTS');
    const bad = await w.admin.post('/api/fees/autopay', { learner_id: learner.id, amount: -1 });
    expect(bad.status).toBe(400);
  });
  it('records money only when Razorpay says a charge was captured, once per payment', async () => {
    const subId = (await queryOne(`SELECT provider_subscription_id FROM fee_autopay WHERE id = $1`, [auto.id]))!.provider_subscription_id;
    expect((await hook({ event: 'subscription.authenticated', payload: { subscription: { entity: { id: subId, status: 'authenticated' } } } })).body.data.outcome).toBe('autopay_authenticated');
    // a failed charge records nothing
    expect((await hook({ event: 'subscription.charged', payload: { subscription: { entity: { id: subId } }, payment: { entity: { id: `pay_${uniq()}`, amount: 250000, status: 'failed', method: 'upi' } } } })).body.data.outcome).toBe('autopay_not_captured');
    expect(await queryOne(`SELECT COUNT(*) AS n FROM payments WHERE learner_id = $1`, [learner.id])).toMatchObject({ n: 0 });
    const payId = `pay_${uniq()}`;
    const charged = { event: 'subscription.charged', payload: { subscription: { entity: { id: subId } }, payment: { entity: { id: payId, amount: 250000, status: 'captured', method: 'upi', created_at: Math.floor(Date.now() / 1000) } } } };
    expect((await hook(charged)).body.data.outcome).toBe('autopay_charged');
    expect((await hook(charged)).body.data.outcome).toBe('duplicate');
    const pays = await query(`SELECT amount, provider, provider_payment_id, note FROM payments WHERE learner_id = $1`, [learner.id]);
    expect(pays).toHaveLength(1); expect(pays[0]).toMatchObject({ provider: 'razorpay', provider_payment_id: payId, note: 'Autopay' }); expect(Number(pays[0].amount)).toBe(2500);
    const list = await w.admin.get(`/api/fees/autopay?learner_id=${learner.id}`);
    expect(list.body.data.items[0]).toMatchObject({ status: 'active', charged_count: 1, short_url: null });
  });
  it('a halted mandate says why, and cancelling stops it at Razorpay', async () => {
    const subId = (await queryOne(`SELECT provider_subscription_id FROM fee_autopay WHERE id = $1`, [auto.id]))!.provider_subscription_id;
    await hook({ event: 'subscription.halted', payload: { subscription: { entity: { id: subId } } } });
    expect((await w.admin.get(`/api/fees/autopay?learner_id=${learner.id}`)).body.data.items[0]).toMatchObject({ status: 'halted', last_error: expect.stringContaining('declined') });
    const c = await w.admin.post(`/api/fees/autopay/${auto.id}/cancel`, {});
    expect(c.status).toBe(200); expect(c.body.data.status).toBe('cancelled');
    expect(fake.cancelled).toContain(subId);
    expect((await w.admin.post(`/api/fees/autopay/${auto.id}/cancel`, {})).status).toBe(409);
    // once ended, a new one may be set up
    expect((await w.admin.post('/api/fees/autopay', { learner_id: learner.id, amount: 2000 })).status).toBe(201);
  });
  it('is not visible across organizations', async () => {
    const other = await buildWorld();
    expect((await other.admin.post(`/api/fees/autopay/${auto.id}/cancel`, {})).status).toBe(404);
    expect((await other.admin.get(`/api/fees/autopay?learner_id=${learner.id}`)).status).toBe(404);
  });
});

describe('F2 unpaid booking reminder', () => {
  it('sends one WhatsApp reminder with the same link while the seat is held, never twice', async () => {
    const slot = (await w.admin.post('/api/demo/slots', { title: 'Paid Rover Lab', starts_at: iso(48), ends_at: iso(50), capacity: 4, price: 199 })).body.data.id;
    const m = mobile();
    await wa(m, 'hi, I want a demo');
    const slug = (await w.admin.get('/api/organizations/current')).body.data.slug;
    const r = await request(app).post(`/api/public/demo/${slug}/book`).send({ slot_id: slot, child_name: `Nudge ${uniq()}`, parent_name: 'Priya N', mobile: m, grade: 5 });
    expect(r.status).toBe(201);
    const b = await queryOne(`SELECT id, pay_url FROM demo_bookings WHERE slot_id = $1 ORDER BY created_at DESC LIMIT 1`, [slot]);
    await runBookingNudgeOnce();
    expect(msgs(m).some((x) => /still held/.test(x.text ?? ''))).toBe(false);                  // too early
    await exec(`UPDATE demo_bookings SET created_at = DATE_SUB(NOW(3), INTERVAL 11 MINUTE) WHERE id = $1`, [b!.id]);
    await runBookingNudgeOnce();
    expect(last(m).text).toContain('still held');
    expect(last(m).text).toContain(b!.pay_url);
    expect(last(m).text).toContain('5–10 minutes');
    const n = msgs(m).length;
    await runBookingNudgeOnce();
    expect(msgs(m).length).toBe(n);
  });
  it('is not sent when the hold is about to end, or when switched off', async () => {
    const slot = (await w.admin.post('/api/demo/slots', { title: 'Paid Drone Lab', starts_at: iso(60), ends_at: iso(62), capacity: 4, price: 199 })).body.data.id;
    const m = mobile();
    await wa(m, 'hello');
    const slug = (await w.admin.get('/api/organizations/current')).body.data.slug;
    await request(app).post(`/api/public/demo/${slug}/book`).send({ slot_id: slot, child_name: `Late ${uniq()}`, parent_name: 'Priya L', mobile: m, grade: 5 });
    const b = await queryOne(`SELECT id FROM demo_bookings WHERE slot_id = $1 ORDER BY created_at DESC LIMIT 1`, [slot]);
    await exec(`UPDATE demo_bookings SET created_at = DATE_SUB(NOW(3), INTERVAL 19 MINUTE), hold_expires_at = DATE_ADD(NOW(3), INTERVAL 1 MINUTE) WHERE id = $1`, [b!.id]);
    await runBookingNudgeOnce();
    expect(msgs(m).some((x) => /still held/.test(x.text ?? ''))).toBe(false);
    await exec(`UPDATE demo_bookings SET hold_expires_at = DATE_ADD(NOW(3), INTERVAL 9 MINUTE) WHERE id = $1`, [b!.id]);
    await exec(`UPDATE organizations SET demo_nudge_minutes = 0 WHERE id = $1`, [w.orgId]);
    await runBookingNudgeOnce();
    expect(msgs(m).some((x) => /still held/.test(x.text ?? ''))).toBe(false);
    await exec(`UPDATE organizations SET demo_nudge_minutes = 10 WHERE id = $1`, [w.orgId]);
  });
});

describe('F3 payment screenshots', () => {
  let aiAnswer: any = null;
  const img = (digits: string, caption = '') => wa(digits, caption || '[media]', { media: { kind: 'image', id: `img-${uniq()}`, mime: 'image/jpeg', caption: caption || null }, mediaOnly: !caption });
  const proofs = async (status = 'new') => (await w.admin.get(`/api/fees/proofs?status=${status}`)).body.data;
  let m = ''; let learnerId = '';
  beforeAll(async () => {
    setMediaFetcher(async () => ({ data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]), mime: 'image/jpeg' }));
    setAiRunner((async () => aiAnswer) as any);
    const slot = (await w.admin.post('/api/demo/slots', { title: 'Paid Proof Lab', starts_at: iso(70), ends_at: iso(72), capacity: 4, price: 199 })).body.data.id;
    m = mobile(); await wa(m, 'hello');
    const slug = (await w.admin.get('/api/organizations/current')).body.data.slug;
    expect((await request(app).post(`/api/public/demo/${slug}/book`).send({ slot_id: slot, child_name: `Proof ${uniq()}`, parent_name: 'Priya S', mobile: m, grade: 5 })).status).toBe(201);
    learnerId = (await queryOne(`SELECT learner_id FROM demo_bookings WHERE slot_id = $1`, [slot]))!.learner_id;
  });
  it('keeps a payment screenshot for the accounts team with what the AI read, and only says it is being checked', async () => {
    aiAnswer = { is_payment: true, status_shown: 'success', amount: 199, reference: '4321 9876 5555', paid_at: '8 Dec 2026, 6:10 pm', payee: 'Robokalam' };
    await img(m, 'paid');
    expect(last(m).text).toContain('received your payment screenshot');
    expect(last(m).text).not.toMatch(/✅|confirmed\./);
    const q = await proofs();
    const p = q.items.find((x: any) => x.phone === `+91${m}`);
    expect(p).toMatchObject({ status: 'new', read_status: 'read', read_reference: '432198765555', learner_id: learnerId, has_image: true });
    expect(Number(p.read_amount)).toBe(199);
    const pic = await w.admin.get(`/api/fees/proofs/${p.id}/image`);
    expect(pic.status).toBe(200); expect(pic.headers['content-type']).toBe('image/jpeg');
    // the same screenshot again is not a second item
    await img(m, 'payment done');
    expect(last(m).text).toContain('already have this payment screenshot');
    expect((await proofs()).items.filter((x: any) => x.phone === `+91${m}`)).toHaveLength(1);
  });
  it('ignores ordinary photos: from a number with nothing to pay, or when the AI sees it is not a payment', async () => {
    const stranger = mobile(); await wa(stranger, 'hi');
    aiAnswer = { is_payment: true, status_shown: 'success', amount: 500, reference: 'X1', paid_at: null, payee: null };
    await img(stranger);
    aiAnswer = { is_payment: false, status_shown: 'unknown', amount: null, reference: null, paid_at: null, payee: null };
    await img(m);
    const mine = (await proofs()).items.filter((x: any) => x.phone === `+91${stranger}` || x.phone === `+91${m}`);
    expect(mine).toHaveLength(1);
  });
  it('a person records it only after ticking that the money is in the bank; the family then gets the receipt number', async () => {
    const p = (await proofs()).items.find((x: any) => x.phone === `+91${m}`);
    const body = { learner_id: learnerId, amount: 199, reference: '432198765555', paid_on: new Date().toISOString().slice(0, 10), method: 'upi' };
    expect((await w.admin.post(`/api/fees/proofs/${p.id}/record`, body)).status).toBe(400);
    const r = await w.admin.post(`/api/fees/proofs/${p.id}/record`, { ...body, checked_with_bank: true });
    expect(r.status).toBe(201); expect(r.body.data).toMatchObject({ status: 'recorded', whatsapp_sent: true });
    expect(last(m).text).toMatch(/✅ Payment of ₹199(\.00)? received and checked\. Receipt .+-RCT-/);
    expect((await w.admin.post(`/api/fees/proofs/${p.id}/record`, { ...body, checked_with_bank: true })).status).toBe(409);
    const pay = await queryOne(`SELECT reference, provider, note FROM payments WHERE id = $1`, [r.body.data.payment_id]);
    expect(pay).toMatchObject({ reference: '432198765555', provider: 'manual' });
  });
  it('a second screenshot of a payment already recorded is matched to it, not recorded twice', async () => {
    aiAnswer = { is_payment: true, status_shown: 'success', amount: 199, reference: '432198765555', paid_at: null, payee: null };
    await exec(`UPDATE payment_proofs SET read_reference = CONCAT(read_reference, 'old') WHERE phone = $1`, [`+91${m}`]);   // pretend it is another picture
    await img(m, 'I have paid');
    const p = (await proofs()).items.find((x: any) => x.phone === `+91${m}`);
    const matches = (await w.admin.get(`/api/fees/proofs/${p.id}/matches`)).body.data;
    expect(matches[0]).toMatchObject({ same_reference: true, confirmed_by: 'Recorded by staff' });
    const dup = await w.admin.post(`/api/fees/proofs/${p.id}/record`, { learner_id: learnerId, amount: 199, reference: '432198765555', paid_on: new Date().toISOString().slice(0, 10), checked_with_bank: true });
    expect(dup.status).toBe(409); expect(dup.body.error.code).toBe('DUPLICATE_REFERENCE');
    const mt = await w.admin.post(`/api/fees/proofs/${p.id}/match`, { payment_id: matches[0].id });
    expect(mt.status).toBe(200); expect(mt.body.data.status).toBe('matched');
  });
  it('can be rejected with a reason, and other organizations cannot see it', async () => {
    aiAnswer = { is_payment: true, status_shown: 'failed', amount: 199, reference: 'FAIL-777', paid_at: null, payee: null };
    await img(m, 'paid');
    const p = (await proofs()).items.find((x: any) => x.read_reference === 'FAIL-777');
    expect(p.read_status).toBe('unclear'); expect(p.note).toContain('failed');
    const other = await buildWorld();
    expect((await other.admin.get(`/api/fees/proofs/${p.id}/image`)).status).toBe(404);
    expect((await w.admin.post(`/api/fees/proofs/${p.id}/reject`, { note: 'x' })).status).toBe(400);
    const r = await w.admin.post(`/api/fees/proofs/${p.id}/reject`, { note: 'The screenshot shows a failed payment.', tell_family: true });
    expect(r.body.data.status).toBe('rejected'); expect(last(m).text).toContain('could not find this payment');
  });
});

describe('F4 sign in with a WhatsApp code', () => {
  const tpl: SendInput[] = [];
  let pm = ''; let parentEmail = '';
  beforeAll(async () => {
    setProvider({ send: async (m) => { tpl.push(m); return { ok: true, providerId: 'tpl' }; } });
    pm = mobile();
    const kid = await newLearner(w, { full_name: 'Code Kid', parent: { full_name: 'Code Parent', mobile: pm, email: `cp-${uniq()}@fam.test` }, batch_ids: [w.batches.roboA] });
    const parentId = (await w.admin.get(`/api/learners/${kid.id}`)).body.data.parents[0].id;
    parentEmail = (await w.admin.post(`/api/parents/${parentId}/login`, { password: PASSWORD })).body.data.email;
  });
  afterAll(() => setProvider(null));
  const ask = (m: string) => request(app).post('/api/auth/wa-code/request').send({ mobile: m });
  const verify = (m: string, code: string) => request(app).post('/api/auth/wa-code/verify').set('X-Token-Delivery', 'body').send({ mobile: m, code });
  it('is off until an admin names the AUTHENTICATION template', async () => {
    expect((await ask(`+91${pm}`)).body.data.sent).toBe(true);           // same answer, but nothing is sent
    expect(tpl).toHaveLength(0);
    const bad = await w.admin.put('/api/organizations/current/sign-in', { wa_login_enabled: true, wa_otp_template: null });
    expect(bad.status).toBe(400);
    const r = await w.admin.put('/api/organizations/current/sign-in', { wa_login_enabled: true, wa_otp_template: 'login_code', wa_otp_language: 'en' });
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ wa_login_enabled: true, wa_otp_template: 'login_code' });
    expect((await request(app).get('/api/auth/capabilities')).body.data.whatsapp_code).toBe(true);
  });
  it('sends a 6-digit code with the copy-code button, and signs the parent in with the normal session', async () => {
    expect((await ask(`+91${pm}`)).status).toBe(200);
    const t = tpl.at(-1)!;
    expect(t).toMatchObject({ destination: `+91${pm}`, campaignName: 'login_code', language: 'en' });
    const code = t.templateParams[0]!; expect(code).toMatch(/^\d{6}$/); expect(t.codeButton).toBe(code);
    const wrong = code === '000000' ? '111111' : '000000';
    expect((await verify(`+91${pm}`, wrong)).status).toBe(401);
    const ok = await verify(pm, code);                                         // without +91 works too
    expect(ok.status).toBe(200); expect(ok.body.data.user.email).toBe(parentEmail); expect(ok.body.data.user.roles).toContain('parent');
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${ok.body.data.access_token}`);
    expect(me.status).toBe(200);
    expect((await verify(pm, code)).status).toBe(401);                         // used once only
  });
  it('locks a code after 5 wrong tries, limits codes per number, and never works for staff', async () => {
    await exec(`DELETE FROM login_codes WHERE phone = $1`, [`+91${pm}`]);
    await ask(pm); const code = tpl.at(-1)!.templateParams[0]!;
    for (let i = 0; i < 5; i++) await verify(pm, code === '123456' ? '654321' : '123456');
    expect((await verify(pm, code)).status).toBe(401);
    await ask(pm); await ask(pm);
    expect((await ask(pm)).status).toBe(429);
    // a staff member with the same kind of number gets nothing
    const sm = mobile(); const n = tpl.length;
    await w.admin.post('/api/users', { full_name: 'Staff Mobile', email: `sm-${uniq()}@test.dev`, mobile: `+91${sm}`, password: PASSWORD, roles: [{ role: 'teacher' }] });
    expect((await ask(sm)).body.data.sent).toBe(true);
    expect(tpl.length).toBe(n);
  });
});

describe('F5 changing plans on WhatsApp', () => {
  const session = async (batch: string, hours: number) => {
    const id = crypto.randomUUID(); const t = Date.now() + hours * 3_600_000;
    const admin = (await queryOne(`SELECT id FROM users WHERE org_id = $1 LIMIT 1`, [w.orgId]))!.id;
    await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Class',$4,$5,'scheduled',$6)`, [id, w.orgId, batch, new Date(t), new Date(t + 3_600_000), admin]);
    return id;
  };
  const tap = (digits: string, id: string, title = 'x') => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${digits}`, text: title, replyId: id, name: 'Kavya Rao', orgId: w.orgId }]);
  it('"can\'t come" lists the next classes; a tap marks leave and offers make-up classes of the same course; a tap books one', async () => {
    const m = mobile();
    const kid = await newLearner(w, { full_name: 'Dev Skip', parent: { full_name: 'Skip Parent', mobile: m }, batch_ids: [w.batches.roboA] });
    const mine = await session(w.batches.roboA, 30); const optB = await session(w.batches.roboB, 54); await session(w.batches.pyB, 55);
    await w.admin.put('/api/family/settings', { makeup_enabled: true, makeup_per_month: 2, makeup_window_days: 30, leave_auto_approve: true });
    await wa(m, "Sorry, Dev can't come to class tomorrow");
    const list = last(m);
    expect(list.type).toBe('list');
    const row = list.rows.find((r: any) => r.id === `rs:skip:${kid.id}:${mine}`); expect(row).toBeTruthy();
    await tap(m, row.id, row.title);
    const offer = last(m);
    expect(offer.body).toMatch(/will miss Robotics Batch A/);
    expect(offer.rows.map((r: any) => r.id)).toContain(`rs:mk:${kid.id}:${mine}:${optB}`);
    expect(offer.rows.some((r: any) => /Python/.test(r.description ?? ''))).toBe(false);
    expect(await queryOne(`SELECT status, reason FROM leave_requests WHERE learner_id = $1`, [kid.id])).toMatchObject({ status: 'approved', reason: 'Asked on WhatsApp' });
    expect(await queryOne(`SELECT status FROM attendance WHERE session_id = $1 AND learner_id = $2`, [mine, kid.id])).toMatchObject({ status: 'excused' });
    await tap(m, `rs:mk:${kid.id}:${mine}:${optB}`);
    expect(last(m).text).toMatch(/^Booked ✅ Dev's make-up class: Robotics Batch B/);
    expect(await queryOne(`SELECT status, booked_via FROM makeup_bookings WHERE learner_id = $1 AND session_id = $2`, [kid.id, optB])).toMatchObject({ status: 'booked', booked_via: 'parent' });
    await tap(m, `rs:mk:${kid.id}:${mine}:${optB}`);
    expect(last(m).text).toMatch(/already booked/);
    // the team sees it
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE org_id = $1 AND title LIKE '%Make-up booked on WhatsApp: Dev Skip%'`, [w.orgId]))!.n)).toBeGreaterThan(0);    // one per admin
    // someone else's child cannot be touched
    const stranger = mobile(); await wa(stranger, 'hi');
    await tap(stranger, `rs:skip:${kid.id}:${mine}`);
    expect(msgs(stranger).some((x) => /will miss/.test(x.body ?? x.text ?? ''))).toBe(false);
    await w.admin.put('/api/family/settings', { makeup_enabled: true, makeup_per_month: 2, makeup_window_days: 30, leave_auto_approve: false });
  });
  it('"reschedule" for a demo lists other open times at the same price and moves the booking on a tap', async () => {
    const a = (await w.admin.post('/api/demo/slots', { title: 'Free Robot Taster', starts_at: iso(30), ends_at: iso(31), capacity: 4 })).body.data.id;
    const b2 = (await w.admin.post('/api/demo/slots', { title: 'Free Robot Taster', starts_at: iso(78), ends_at: iso(79), capacity: 4 })).body.data.id;
    const m = mobile(); await wa(m, 'hello');
    const slug = (await w.admin.get('/api/organizations/current')).body.data.slug;
    expect((await request(app).post(`/api/public/demo/${slug}/book`).send({ slot_id: a, child_name: `Mover ${uniq()}`, parent_name: 'Priya M', mobile: m, grade: 4 })).status).toBe(201);
    await wa(m, 'Can we reschedule to another day?');
    const l = last(m); expect(l.type).toBe('list');
    const row = l.rows.find((r: any) => r.id.endsWith(`:${b2}`)); expect(row).toBeTruthy();
    expect(l.rows.some((r: any) => r.id.endsWith(`:${a}`))).toBe(false);
    await tap(m, row.id);
    expect(last(m).text).toMatch(/^Done ✅ .+ is now booked for Free Robot Taster/);
    expect(await queryOne(`SELECT slot_id, reschedule_count FROM demo_bookings WHERE slot_id = $1 ORDER BY created_at DESC LIMIT 1`, [b2])).toMatchObject({ reschedule_count: 1 });
  });
  it('plain words about other things are left for the bots', async () => {
    const m = mobile(); await wa(m, 'what are the fees for robotics?');
    expect(msgs(m).some((x) => x.type === 'list' && /miss|new time/i.test(x.body))).toBe(false);
  });
});

describe('F6 competitions and events', () => {
  let ev: any; let slug = ''; let design = '';
  const body = (extra: object = {}) => ({ title: `Robo League ${uniq()}`, kind: 'competition', venue: 'Main hall', starts_at: iso(20), ends_at: iso(24), fee: 500, team_min: 1, team_max: 3, capacity: 2, grade_min: 4, grade_max: 9, status: 'open', ...extra });
  beforeAll(async () => {
    slug = (await w.admin.get('/api/organizations/current')).body.data.slug;
    design = (await w.admin.post('/api/certificates/designs', { name: `Participation ${uniq()}`, title_text: 'Certificate of Participation', body_text: 'took part in {course_name} on {date}.' })).body.data.id;
  });
  it('creates an event with checked fields', async () => {
    expect((await w.admin.post('/api/events', body({ team_min: 3, team_max: 2 }))).status).toBe(400);
    const r = await w.admin.post('/api/events', body({ certificate_design_id: design }));
    expect(r.status).toBe(201); ev = r.body.data;
    expect(ev).toMatchObject({ fee: 500, team_max: 3, status: 'open', certificate_design_id: design });
    const list = (await w.admin.get('/api/events')).body.data;
    expect(list.items.find((x: any) => x.id === ev.id)).toMatchObject({ teams: 0 });
  });
  it('a family registers a team on the public page, reusing existing children, and pays through Razorpay', async () => {
    const pub = await request(app).get(`/api/public/events/${slug}/${ev.slug}`);
    expect(pub.status).toBe(200); expect(pub.body.data.event).toMatchObject({ open: true, places_left: 2, fee: 500 });
    const pm = mobile();
    const kid = await newLearner(w, { full_name: 'Asha League', parent: { full_name: 'League Parent', mobile: pm } });
    const r = await request(app).post(`/api/public/events/${slug}/${ev.slug}/register`).send({ team_name: 'Bolt Bots', parent_name: 'League Parent', mobile: pm, members: [{ name: 'Asha League', grade: 6 }, { name: 'Ravi League', grade: 7 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201); expect(r.body.data).toMatchObject({ status: 'pending_payment', amount: 500 }); expect(r.body.data.pay_url).toMatch(/rzp\.io/);
    const team = await queryOne(`SELECT * FROM comp_teams WHERE event_id = $1 AND name = 'Bolt Bots'`, [ev.id]);
    const members = await query(`SELECT learner_id FROM comp_members WHERE team_id = $1`, [team!.id]);
    expect(members.map((m) => m.learner_id)).toContain(kid.id);                                   // not a second Asha
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM learners WHERE org_id = $1 AND full_name = 'Asha League'`, [w.orgId]))!.n)).toBe(1);
    // the same child cannot be in two teams; a grade outside the band is refused
    expect((await request(app).post(`/api/public/events/${slug}/${ev.slug}/register`).send({ team_name: 'Other', parent_name: 'League Parent', mobile: pm, members: [{ name: 'Asha League', grade: 6 }] })).body.error.code).toBe('ALREADY_IN_TEAM');
    expect((await request(app).post(`/api/public/events/${slug}/${ev.slug}/register`).send({ team_name: 'Tiny', parent_name: 'P', mobile: mobile(), members: [{ name: 'Small One', grade: 1 }] })).status).toBe(400);
    // paid only when Razorpay says so
    expect((await hook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: team!.provider_link_id, amount_paid: 50000, status: 'paid' } }, payment: { entity: { id: `pay_${uniq()}`, amount: 50000, method: 'upi' } } } })).body.data.outcome).toBe('event_paid');
    const after = await queryOne(`SELECT status, payment_status, payment_id FROM comp_teams WHERE id = $1`, [team!.id]);
    expect(after).toMatchObject({ status: 'registered', payment_status: 'paid' });
    const pay = await queryOne(`SELECT amount, unallocated_amount, note FROM payments WHERE id = $1`, [after!.payment_id]);
    expect(Number(pay!.amount)).toBe(500); expect(pay!.note).toContain('Event:');
  });
  it('fills up at its capacity, and an unpaid place is given back after the hold', async () => {
    const r = await request(app).post(`/api/public/events/${slug}/${ev.slug}/register`).send({ team_name: 'Late Bots', parent_name: 'Late Parent', mobile: mobile(), members: [{ name: 'Late Kid', grade: 5 }] });
    expect(r.status).toBe(201);
    const full = await request(app).post(`/api/public/events/${slug}/${ev.slug}/register`).send({ team_name: 'Third', parent_name: 'Third Parent', mobile: mobile(), members: [{ name: 'Third Kid', grade: 5 }] });
    expect(full.body.error.code).toBe('FULL');
    await exec(`UPDATE comp_teams SET created_at = DATE_SUB(NOW(3), INTERVAL 50 MINUTE) WHERE event_id = $1 AND name = 'Late Bots'`, [ev.id]);
    await runEventsOnce();
    expect(await queryOne(`SELECT status FROM comp_teams WHERE event_id = $1 AND name = 'Late Bots'`, [ev.id])).toMatchObject({ status: 'cancelled' });
    expect((await request(app).get(`/api/public/events/${slug}/${ev.slug}`)).body.data.event.places_left).toBe(1);
  });
  it('staff add a team, take money at the desk, record a result and issue participation certificates once', async () => {
    const a = await newLearner(w, { full_name: 'Desk One' }); const b = await newLearner(w, { full_name: 'Desk Two' });
    const t = await w.admin.post(`/api/events/${ev.id}/teams`, { name: 'Desk Bots', learner_ids: [a.id, b.id] });
    expect(t.status).toBe(201); expect(t.body.data.status).toBe('registered');
    const paid = await w.admin.post(`/api/events/teams/${t.body.data.id}/paid`, { method: 'cash' });
    expect(paid.status).toBe(200); expect(paid.body.data.receipt_no).toMatch(/-RCT-/);
    expect((await w.admin.post(`/api/events/teams/${t.body.data.id}/paid`, { method: 'cash' })).status).toBe(409);
    expect((await w.admin.put(`/api/events/teams/${t.body.data.id}/result`, { result: 'Winner' })).status).toBe(200);
    const c = await w.admin.post(`/api/events/${ev.id}/certificates`, {});
    expect(c.status).toBe(200); expect(c.body.data.issued).toBe(4);                              // Bolt Bots (2) + Desk Bots (2)
    expect((await w.admin.post(`/api/events/${ev.id}/certificates`, {})).body.data.issued).toBe(0);
    const d = (await w.admin.get(`/api/events/${ev.id}`)).body.data;
    expect(d.event.status).toBe('done');
    expect(d.teams.find((x: any) => x.name === 'Desk Bots')).toMatchObject({ result: 'Winner', payment_status: 'paid' });
    expect(d.teams.find((x: any) => x.name === 'Desk Bots').members.every((m: any) => /^RKC-/.test(m.certificate_code))).toBe(true);
    // the same design for another event gives the same child a second certificate
    const ev2 = (await w.admin.post('/api/events', body({ fee: 0, certificate_design_id: design }))).body.data;
    await w.admin.post(`/api/events/${ev2.id}/teams`, { name: 'Again', learner_ids: [a.id] });
    expect((await w.admin.post(`/api/events/${ev2.id}/certificates`, {})).body.data.issued).toBe(1);
  });
  it('reminds registered teams the day before, once', async () => {
    const ev3 = (await w.admin.post('/api/events', body({ fee: 0, starts_at: iso(10), ends_at: iso(12) }))).body.data;
    const pm = mobile(); await wa(pm, 'hi');
    const k = await newLearner(w, { full_name: 'Remind Kid' });
    await w.admin.post(`/api/events/${ev3.id}/teams`, { name: 'Remind Bots', learner_ids: [k.id], contact_name: 'R P', contact_phone: `+91${pm}` });
    await runEventsOnce();
    expect(last(pm).text).toMatch(/^Reminder: team Remind Bots is registered for Robo League/);
    const n = msgs(pm).length; await runEventsOnce(); expect(msgs(pm).length).toBe(n);
  });
  it('keeps events private to the organization', async () => {
    const other = await buildWorld();
    expect((await other.admin.get(`/api/events/${ev.id}`)).status).toBe(404);
    expect((await request(app).get(`/api/public/events/${slug}/no-such-event`)).status).toBe(404);
  });
});

describe('F7 holiday calendar', () => {
  const session = async (batch: string, hours: number) => {
    const id = crypto.randomUUID(); const t = Date.now() + hours * 3_600_000;
    const admin = (await queryOne(`SELECT id FROM users WHERE org_id = $1 LIMIT 1`, [w.orgId]))!.id;
    await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Class',$4,$5,'scheduled',$6)`, [id, w.orgId, batch, new Date(t), new Date(t + 3_600_000), admin]);
    return id;
  };
  const day = (h: number) => new Date(Date.now() + h * 3_600_000 + 5.5 * 3_600_000).toISOString().slice(0, 10);   // the day in India
  it('previews, then closes a branch: its classes move a week on (or are cancelled), other branches are untouched, one notice per family', async () => {
    const branchA = (await queryOne(`SELECT branch_id FROM batches WHERE id = $1`, [w.batches.roboA]))!.branch_id;
    const pm = mobile();
    await newLearner(w, { full_name: 'Holiday Kid', parent: { full_name: 'Holiday Parent', mobile: pm }, batch_ids: [w.batches.roboA, w.batches.roboB] });
    await wa(pm, 'hi');
    const a1 = await session(w.batches.roboA, 50); const b1 = await session(w.batches.roboB, 52); const py = await session(w.batches.pyB, 50);
    const blocker = crypto.randomUUID();                                              // roboB already has a class exactly a week later
    await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, status, created_by) SELECT $1, org_id, batch_id, 'Class', DATE_ADD(starts_at, INTERVAL 7 DAY), 'scheduled', created_by FROM class_sessions WHERE id = $2`, [blocker, b1]);
    const req = { title: 'Diwali break', branch_id: branchA, from_date: day(50), to_date: day(52), class_action: 'shift', notify: true };
    const pv = await w.admin.post('/api/closures/preview', req);
    expect(pv.status).toBe(200); expect(pv.body.data.sessions).toBeGreaterThanOrEqual(2); expect(pv.body.data.notice).toContain('Diwali break');
    expect(await queryOne(`SELECT status FROM class_sessions WHERE id = $1`, [a1])).toMatchObject({ status: 'scheduled' });   // preview changes nothing
    const r = await w.admin.post('/api/closures', req);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data.moved).toBeGreaterThanOrEqual(1); expect(r.body.data.cancelled).toBeGreaterThanOrEqual(1);
    const A = await queryOne(`SELECT status, starts_at, moved_from FROM class_sessions WHERE id = $1`, [a1]);
    expect(new Date(A!.starts_at).getTime() - new Date(A!.moved_from).getTime()).toBe(7 * 86_400_000);
    expect(await queryOne(`SELECT status, cancel_reason FROM class_sessions WHERE id = $1`, [b1])).toMatchObject({ status: 'cancelled', cancel_reason: 'Closed: Diwali break' });
    expect(await queryOne(`SELECT status, moved_from FROM class_sessions WHERE id = $1`, [py])).toMatchObject({ status: 'scheduled', moved_from: null });
    expect(blocker).toBeTruthy();
    expect(msgs(pm).filter((x) => /Diwali break/.test(x.text ?? ''))).toHaveLength(1);
    expect(r.body.data.sent.whatsapp).toBeGreaterThanOrEqual(1);
    // overlapping closure is refused
    expect((await w.admin.post('/api/closures', { ...req, class_action: 'none', notify: false })).body.error.code).toBe('OVERLAP');
    // removing it puts classes back
    const del = await w.admin.del(`/api/closures/${r.body.data.id}`);
    expect(del.status).toBe(200);
    expect(await queryOne(`SELECT status FROM class_sessions WHERE id = $1`, [b1])).toMatchObject({ status: 'scheduled' });
    const back = await queryOne(`SELECT starts_at, moved_from FROM class_sessions WHERE id = $1`, [a1]);
    expect(back!.moved_from).toBeNull(); expect(new Date(back!.starts_at).getTime()).toBe(new Date(A!.moved_from).getTime());
  });
  it('pauses reminders for families of a closed branch while it is closed (a receipt still goes)', async () => {
    const { withoutClosed } = await import('../src/modules/calendar/closures.js');
    const branchB = (await queryOne(`SELECT branch_id FROM batches WHERE id = $1`, [w.batches.pyB]))!.branch_id;
    const inB = await newLearner(w, { full_name: 'Branch B Kid', batch_ids: [w.batches.pyB] });
    const inA = await newLearner(w, { full_name: 'Branch A Kid', batch_ids: [w.batches.roboA] });
    const today = day(0);
    const c = await w.admin.post('/api/closures', { title: 'Flood closure', branch_id: branchB, from_date: today, to_date: today, class_action: 'none', notify: false });
    expect(c.status).toBe(201);
    const items = [{ learner_id: inB.id }, { learner_id: inA.id }];
    expect((await withoutClosed(w.orgId, 'class_upcoming', items, today)).map((x) => x.learner_id)).toEqual([inA.id]);
    expect(await withoutClosed(w.orgId, 'fee_paid', items, today)).toHaveLength(2);
    expect(await withoutClosed(w.orgId, 'class_upcoming', items, day(48))).toHaveLength(2);
    await w.admin.del(`/api/closures/${c.body.data.id}`);
  });
  it('checks its input and stays inside the organization', async () => {
    expect((await w.admin.post('/api/closures', { title: 'Bad', from_date: day(48), to_date: day(24) })).status).toBe(400);
    expect((await w.admin.post('/api/closures', { title: 'Past', from_date: '2020-01-01', to_date: '2020-01-02' })).status).toBe(400);
    const other = await buildWorld();
    const mine = await w.admin.post('/api/closures', { title: 'Staff day', from_date: day(24 * 40), to_date: day(24 * 40), class_action: 'none', notify: false });
    expect((await other.admin.del(`/api/closures/${mine.body.data.id}`)).status).toBe(404);
    expect((await other.admin.get('/api/closures')).body.data.some((x: any) => x.id === mine.body.data.id)).toBe(false);
  });
});

describe('F8 bot results by option', () => {
  it('counts each option, and what followed within 24 hours: a booking, a person, or the family going quiet', async () => {
    const definition = { steps: [
      { id: 'start', type: 'buttons', text: 'What would you like?', options: [{ label: 'Course info', next: 'info' }, { label: 'Talk to us', next: 'human' }, { label: 'Fees', next: 'fees' }] },
      { id: 'info', type: 'buttons', text: 'Robotics for grades 3-9. Anything else?', options: [{ label: 'Yes', next: 'start' }, { label: 'No', next: 'bye' }] },
      { id: 'fees', type: 'message', text: 'Fees start at 1000 a month.', next: 'info' },
      { id: 'human', type: 'action', action: 'handoff', text: 'Connecting you to the team.', next: null },
      { id: 'bye', type: 'end', text: 'Thank you!' },
    ] };
    const f = await w.admin.post('/api/bots/flows', { name: `Options ${uniq()}`, trigger_type: 'keyword', keywords: ['robo options'], match_mode: 'exact', definition });
    expect(f.status, JSON.stringify(f.body)).toBe(201);
    const id = f.body.data.id;
    expect((await w.admin.post(`/api/bots/flows/${id}/active`, { active: true })).status).toBe(200);
    const tap = (digits: string, text: string, replyId?: string) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${digits}`, text, replyId: replyId ?? null, name: 'Kavya Rao', orgId: w.orgId }]);
    const a = mobile(); await tap(a, 'robo options'); await tap(a, 'Course info', 'opt:start:0'); await tap(a, 'No', 'opt:info:1');
    const b = mobile(); await tap(b, 'robo options'); await tap(b, 'Talk to us', 'opt:start:1');
    const c = mobile(); await tap(c, 'robo options'); await tap(c, 'fees');                    // typed, not tapped
    // c went quiet: move its choice back in time so "no reply within 24 hours" can be judged
    await exec(`UPDATE wa_flow_events SET created_at = DATE_SUB(created_at, INTERVAL 2 DAY) WHERE phone = $1 AND kind = 'choice'`, [`+91${c}`]);
    const r = await w.admin.get(`/api/bots/flows/${id}/options?days=7`);
    expect(r.status).toBe(200);
    expect(r.body.data.basis).toMatch(/estimates/);
    const opt = (step: string, i: number) => r.body.data.options.find((o: any) => o.step_id === step && o.option === i);
    expect(opt('start', 0)).toMatchObject({ label: 'Course info', chosen: 1, went_quiet: 0 });
    expect(opt('start', 1)).toMatchObject({ label: 'Talk to us', chosen: 1, handed_over: 1, went_quiet: 0 });
    expect(opt('start', 2)).toMatchObject({ label: 'Fees', chosen: 1, went_quiet: 1, quiet_pct: 100 });
    expect(opt('info', 1)).toMatchObject({ label: 'No', chosen: 1, went_quiet: 0 });          // the bot finished: not "quiet"
    expect(opt('info', 0)).toMatchObject({ chosen: 0, booked_pct: null });
    await w.admin.post(`/api/bots/flows/${id}/active`, { active: false });
  });
});

describe('F9 GST invoices, Tally and the branch summary', () => {
  let g: World; let kid: any; let pay: any;
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  beforeAll(async () => { g = await buildWorld(); kid = await newLearner(g, { full_name: 'Gst Kid', parent: { full_name: 'Gst Parent', mobile: mobile(), email: `gst-${uniq()}@fam.test` }, batch_ids: [g.batches.roboA] });
    const plan = await g.admin.post('/api/fees/plans', { name: `Gst ${uniq()}`, items: [{ label: 'Term', amount: 10000, due_days: 0 }] });
    expect((await g.admin.post('/api/fees/assign', { plan_id: plan.body.data.id, selector: { learner_ids: [kid.id] }, start_date: new Date().toISOString().slice(0, 10), confirm: true })).status).toBe(201); });

  it('works the tax out of an inclusive amount so the parts always add up', async () => {
    const { splitTax } = await import('../src/modules/fees/gst.js');
    expect(splitTax(1180_00, 18)).toEqual({ taxable: 1000_00, cgst: 90_00, sgst: 90_00, igst: 0, total: 1180_00 });
    for (const t of [1, 99, 2500_00, 3333_33, 99999_99]) { const s = splitTax(t, 18); expect(s.taxable + s.cgst + s.sgst).toBe(t); expect(Math.abs(s.cgst - s.sgst)).toBeLessThanOrEqual(1); }
  });

  it('will not switch GST on without a valid GSTIN and state, and is off by default (no invoice, receipt only)', async () => {
    expect((await g.admin.get('/api/fees/gst-settings')).body.data).toMatchObject({ gst_enabled: false, gst_rate: 18, gst_sac: '999293' });
    expect((await g.admin.put('/api/fees/gst-settings', { gst_enabled: true, gst_rate: 18, gst_sac: '999293', gst_state: 'Telangana' })).status).toBe(400);
    expect((await g.admin.put('/api/fees/gst-settings', { gst_enabled: true, gstin: 'NOT-A-GSTIN', gst_rate: 18, gst_sac: '999293', gst_state: 'Telangana' })).status).toBe(400);
    expect((await g.admin.put('/api/fees/gst-settings', { gst_enabled: true, gstin: '36ABCDE1234F1Z5', gst_rate: 18, gst_sac: '9992', gst_state: '' })).status).toBe(400);
    const before = await g.admin.post('/api/fees/payments', { learner_id: kid.id, amount: 590, method: 'cash' });
    expect(before.status, JSON.stringify(before.body)).toBe(201);
    expect(await queryOne(`SELECT COUNT(*) AS n FROM tax_invoices WHERE payment_id = $1`, [before.body.data.payment.id])).toMatchObject({ n: 0 });
    expect((await g.admin.get(`/api/fees/payments/${before.body.data.payment.id}/invoice.pdf`)).status).toBe(400);
  });

  it('issues a numbered invoice with every payment once switched on, and a PDF', async () => {
    const s = await g.admin.put('/api/fees/gst-settings', { gst_enabled: true, gstin: '36abcde1234f1z5', gst_rate: 18, gst_sac: '999293', gst_state: 'Telangana', gst_legal_name: 'Robo Learning Pvt Ltd', invoice_prefix: 'rk' });
    expect(s.status).toBe(200); expect(s.body.data).toMatchObject({ gst_enabled: true, gstin: '36ABCDE1234F1Z5', invoice_prefix: 'RK' });
    expect((await queryOne(`SELECT gst_state_code FROM organizations WHERE id = $1`, [g.orgId]))!.gst_state_code).toBe('36');
    const r = await g.admin.post('/api/fees/payments', { learner_id: kid.id, amount: 1180, method: 'upi', reference: 'UTR-GST-1' });
    expect(r.status, JSON.stringify(r.body)).toBe(201); pay = r.body.data.payment;
    const inv = await queryOne(`SELECT * FROM tax_invoices WHERE payment_id = $1`, [pay.id]);
    expect(inv).toMatchObject({ seq: 1, sac: '999293', buyer_name: 'Gst Parent (for Gst Kid)', place_of_supply: 'Telangana' });
    expect(inv!.invoice_no).toMatch(/^RK\/\d{4}\/0001$/); expect(inv!.invoice_no.length).toBeLessThanOrEqual(16);
    expect([Number(inv!.taxable), Number(inv!.cgst), Number(inv!.sgst), Number(inv!.total)]).toEqual([1000, 90, 90, 1180]);
    const second = await g.admin.post('/api/fees/payments', { learner_id: kid.id, amount: 100, method: 'cash' });
    expect((await queryOne(`SELECT seq FROM tax_invoices WHERE payment_id = $1`, [second.body.data.payment.id]))!.seq).toBe(2);
    const pdf = await g.admin.get(`/api/fees/payments/${pay.id}/invoice.pdf`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toBe('application/pdf'); expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    // a corrected amount carries to the invoice; its number stays
    expect((await g.admin.patch(`/api/fees/payments/${pay.id}`, { amount: 2360, reason: 'Typed the wrong amount' })).status).toBe(200);
    const after = await queryOne(`SELECT invoice_no, taxable, cgst, total FROM tax_invoices WHERE payment_id = $1`, [pay.id]);
    expect(after!.invoice_no).toBe(inv!.invoice_no); expect([Number(after!.taxable), Number(after!.cgst), Number(after!.total)]).toEqual([2000, 180, 2360]);
  });

  it('issues missing invoices for earlier payments, once', async () => {
    const r = await g.admin.post('/api/fees/invoices/issue-missing', { from: '2020-01-01', to: today() });
    expect(r.status).toBe(200); expect(r.body.data.issued).toBe(1);
    expect((await g.admin.post('/api/fees/invoices/issue-missing', { from: '2020-01-01', to: today() })).body.data.issued).toBe(0);
  });

  it('exports the GST register, Tally sales vouchers with the tax lines, and per-branch tax; a cancelled payment drops out', async () => {
    const other = await g.admin.post('/api/fees/payments', { learner_id: kid.id, amount: 118, method: 'cash' });
    expect((await g.admin.post(`/api/fees/payments/${other.body.data.payment.id}/void`, { reason: 'Entered twice' })).status).toBe(200);
    const csv = await g.admin.get(`/api/fees/gst-register.csv?from=2020-01-01&to=${today()}`);
    expect(csv.status).toBe(200); expect(csv.text).toContain('Invoice no,Date,Buyer'); expect(csv.text).toContain('2000.00,180.00,180.00');
    expect(csv.text.trim().split('\r\n')).toHaveLength(5); expect(csv.text).toContain('84.75,7.62,7.63'); // header + 4 invoices (the cancelled one is listed, marked Yes)
    const xml = await g.admin.get(`/api/ops/export?kind=gst_sales&format=tally&from=2020-01-01&to=${today()}`);
    expect(xml.status).toBe(200); expect(xml.headers['x-rows']).toBe('3');
    expect(xml.text).toContain('<LEDGERNAME>Output CGST</LEDGERNAME>'); expect(xml.text).toContain('<LEDGERNAME>Course Fees</LEDGERNAME>');
    expect(xml.text).toContain('<SVCURRENTCOMPANY>Robo Learning Pvt Ltd</SVCURRENTCOMPANY>'); expect(xml.text).toContain('<AMOUNT>-2360.00</AMOUNT>');
    const zoho = await g.admin.get(`/api/ops/export?kind=gst_sales&format=zoho&from=2020-01-01&to=${today()}`);
    expect(zoho.text).toContain('Item Tax %');
    const br = await g.admin.get(`/api/ops/branches?month=${today().slice(0, 7)}`);
    const tot = br.body.data.branches.reduce((s: any, b: any) => ({ gst: s.gst + b.now.gst, taxable: s.taxable + b.now.taxable, invoices: s.invoices + b.now.invoices }), { gst: 0, taxable: 0, invoices: 0 });
    expect(tot.invoices).toBe(3); expect(Math.round(tot.taxable + tot.gst)).toBe(590 + 2360 + 100);
    expect(br.body.data.totals.now.gst).toBeCloseTo(tot.gst, 2);
  });

  it('lets the family open its own invoice but not another family\'s, and keeps settings to fee managers', async () => {
    const otherWorld = await buildWorld();
    expect((await otherWorld.admin.get(`/api/fees/payments/${pay.id}/invoice.pdf`)).status).toBe(404);
    const t = await login(g.teachers.t1.email, PASSWORD);
    expect((await client(t, g.orgId).put('/api/fees/gst-settings', { gst_enabled: false, gst_rate: 18, gst_sac: '999293' })).status).toBe(403);
  });
});
