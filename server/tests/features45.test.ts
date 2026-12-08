import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { PASSWORD, app, buildWorld, client, login, mobile, newLearner, uniq, type World } from './helpers.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setProvider, setSessionSender, type SendInput, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type PaymentProvider, type SubInput, type SubResult } from '../src/modules/fees/razorpay.js';
import { runBookingNudgeOnce } from '../src/modules/demo/funnel.js';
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
  const verify = (m: string, code: string) => request(app).post('/api/auth/wa-code/verify').send({ mobile: m, code });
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
