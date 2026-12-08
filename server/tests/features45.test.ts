import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, mobile, newLearner, uniq, type World } from './helpers.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type PaymentProvider, type SubInput, type SubResult } from '../src/modules/fees/razorpay.js';
import { runBookingNudgeOnce } from '../src/modules/demo/funnel.js';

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
afterAll(async () => { setSessionSender(null); setPaymentProvider(null); });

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
