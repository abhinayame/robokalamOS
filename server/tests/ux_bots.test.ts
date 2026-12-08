import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, queryOne } from '../src/db/pool.js';
import { buildWorld, enroll, mobile, newLearner, uniq, type World } from './helpers.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { run } from '../src/modules/bots/engine.js';
import { TEMPLATES } from '../src/modules/bots/templates.js';
import crypto from 'node:crypto';
import request from 'supertest';
import { app } from './helpers.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type PaymentProvider } from '../src/modules/fees/razorpay.js';
import { saysPaid } from '../src/modules/demo/paycheck.js';

class FakeRazorpay implements PaymentProvider {
  links: LinkInput[] = []; n = 0;
  async createLink(i: LinkInput): Promise<LinkResult> { this.links.push(i); return { ok: true, id: `plink_ux${++this.n}${uniq()}`, shortUrl: `https://rzp.io/i/ux${this.n}` }; }
  async cancelLink() { /* not used */ }
  async getLink() { return { status: 'created', payments: [] } as any; }
}
const hook = (body: object) => { const raw = JSON.stringify(body); return request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', crypto.createHmac('sha256', 'test-rzp-webhook-secret').update(raw).digest('hex')).set('X-Razorpay-Event-Id', `evt_${uniq()}`).send(raw); };

let w: World;
const sent: { to: string; m: SessionMessage }[] = [];
const msgs = (digits: string) => sent.filter((x) => x.to === `+91${digits}`).map((x) => x.m as any);
const last = (digits: string) => msgs(digits).at(-1);
const wa = (digits: string, text: string, replyId?: string) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${digits}`, text, replyId: replyId ?? null, name: 'Kavya Rao', orgId: w.orgId }]);
const def = TEMPLATES.find((t) => t.key === 'welcome_menu')!.definition;

beforeAll(async () => {
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
  setPaymentProvider(new FakeRazorpay());
  w = await buildWorld();
  await w.admin.put('/api/demo/settings', { enabled: true });
});
afterAll(async () => { setSessionSender(null); setPaymentProvider(null); await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('taps on older menus', () => {
  it('answers a tap on an earlier menu, and after three hops offers the main menu or a person', () => {
    let r = run(def, null, { text: 'hi' }, { name: 'Kavya', org: 'Robokalam' });
    r = run(def, r.state, { text: 'Courses & fees', replyId: 'opt:welcome:1' });
    r = run(def, r.state, { text: 'Fees', replyId: 'opt:courses:2' });
    expect(r.state?.step).toBe('more');
    // the parent scrolls up and taps "Robotics courses" on the course list, while the bot waits on "Anything else?"
    r = run(def, r.state, { text: 'Robotics courses', replyId: 'opt:courses:0' });
    expect(r.nav).toBe('switch'); expect(r.vars?._switches).toBe('1'); expect(r.vars?.courses_choice).toBe('Robotics courses');
    expect(r.out.at(-1)).toMatchObject({ type: 'buttons', body: 'Anything else?' });
    expect(r.out.some((o) => o.type === 'buttons' && o.buttons.some((b) => b.id === 'nav:menu'))).toBe(false);
    r = run(def, r.state, { text: 'Coding & AI', replyId: 'opt:courses:1' });
    expect(r.vars?._switches).toBe('2');
    r = run(def, r.state, { text: 'Timings & location', replyId: 'opt:courses:3' });
    expect(r.vars?._switches).toBe('3');
    expect(r.out.at(-1)).toMatchObject({ type: 'buttons', body: expect.stringContaining('Main menu'), buttons: [{ id: 'nav:menu', title: 'Main menu' }, { id: 'nav:human', title: 'Talk to a person' }] });
    // "Main menu" starts again from the welcome
    const m = run(def, r.state, { text: 'Main menu', replyId: 'nav:menu' });
    expect(m.nav).toBe('menu'); expect(m.vars?._switches).toBe('0');
    expect(m.out[0]).toMatchObject({ type: 'buttons', buttons: expect.arrayContaining([{ id: 'opt:welcome:0', title: 'Book a workshop' }]) });
    // "Talk to a person" hands over
    const h = run(def, r.state, { text: 'Talk to a person', replyId: 'nav:human' });
    expect(h.state).toBeNull(); expect(h.actions[0]?.action).toBe('handoff');
  });
  it('typing "menu" starts again; a tap after the bot finished is still answered; plain text after the end is not', () => {
    let r = run(def, null, { text: 'hi' }, {});
    r = run(def, r.state, { text: 'Courses & fees', replyId: 'opt:welcome:1' });
    const m = run(def, r.state, { text: 'Menu' });
    expect(m.nav).toBe('menu'); expect(m.state?.step).toBe('welcome');
    const t = run(def, { step: '_ended', vars: {}, tries: 0 }, { text: 'Fees', replyId: 'opt:courses:2' });
    expect(t.out[0]).toMatchObject({ type: 'text', text: expect.stringContaining('₹') }); expect(t.state?.step).toBe('more');
    expect(run(def, { step: '_ended', vars: {}, tries: 0 }, { text: 'ok' }).out).toEqual([]);
    expect(run(def, { step: '_ended', vars: {}, tries: 0 }, { text: 'x', replyId: 'opt:nope:0' }).out).toEqual([]);
  });
  it('the offer is in the parent\'s language', () => {
    const r = run(def, { step: 'more', vars: { _lang: 'te', _switches: '2' }, tries: 0 }, { text: 'x', replyId: 'opt:courses:0' });
    expect(r.out.at(-1)).toMatchObject({ type: 'buttons', buttons: [{ id: 'nav:menu', title: 'ప్రధాన మెనూ' }, { id: 'nav:human' }] });
  });
});

describe('on WhatsApp', () => {
  it('a tap on an old menu after the bot finished is answered, hops are counted across chats, and Main menu starts over', async () => {
    const filled = JSON.parse(JSON.stringify(def).replace(/\[Edit:[^\]]*\]/g, '₹1,000'));
    const id = (await w.admin.post('/api/bots/flows', { name: `Menu ${uniq()}`, trigger_type: 'keyword', keywords: ['hello robo'], match_mode: 'exact', definition: filled })).body.data.id;
    expect((await w.admin.post(`/api/bots/flows/${id}/active`, { active: true })).status).toBe(200);
    const m = mobile();
    await wa(m, 'hello robo'); expect(last(m)).toMatchObject({ type: 'buttons' });
    await wa(m, 'Courses & fees', 'opt:welcome:1'); expect(last(m)).toMatchObject({ type: 'list' });
    await wa(m, 'Fees', 'opt:courses:2');
    await wa(m, 'No, thanks', 'opt:more:2');                                                  // the bot finishes
    expect(await queryOne(`SELECT 1 AS x FROM wa_flow_sessions WHERE phone = $1`, [`+91${m}`])).toBeNull();
    const before = msgs(m).length;
    await wa(m, 'Robotics courses', 'opt:courses:0');                                        // scrolls up and taps the old list
    expect(msgs(m).length).toBeGreaterThan(before); expect(last(m)).toMatchObject({ type: 'buttons', body: 'Anything else?' });
    await wa(m, 'No, thanks', 'opt:more:2');
    await wa(m, 'Coding & AI', 'opt:courses:1');
    await wa(m, 'Timings & location', 'opt:courses:3');
    expect(last(m)).toMatchObject({ type: 'buttons', buttons: [{ id: 'nav:menu' }, { id: 'nav:human' }] });
    await wa(m, 'Main menu', 'nav:menu');
    expect(last(m)).toMatchObject({ type: 'buttons', buttons: expect.arrayContaining([{ id: 'opt:welcome:0', title: 'Book a workshop' }]) });
    await wa(m, 'Fees', 'opt:courses:2');                                                     // counting starts again after Main menu
    expect(last(m)).toMatchObject({ type: 'buttons', body: 'Anything else?' });
  });
});

describe('the family\'s number', () => {
  it('the learner\'s own number counts as an existing family, like a parent\'s', async () => {
    const steps = [{ id: 'c', type: 'condition', rules: [{ when: 'known_parent', next: 'k' }], else_next: 'n' }, { id: 'k', type: 'end', text: 'KNOWN FAMILY' }, { id: 'n', type: 'end', text: 'NEW FAMILY' }];
    const id = (await w.admin.post('/api/bots/flows', { name: `Who ${uniq()}`, trigger_type: 'keyword', keywords: ['whoami'], match_mode: 'exact', definition: { steps } })).body.data.id;
    expect((await w.admin.post(`/api/bots/flows/${id}/active`, { active: true })).status).toBe(200);
    const own = mobile(); const l = await newLearner(w, { mobile: own }); await enroll(w, l.id, w.batches.roboA);
    await wa(own, 'whoami'); expect(last(own)).toMatchObject({ type: 'text', text: 'KNOWN FAMILY' });
    const stranger = mobile(); await wa(stranger, 'whoami'); expect(last(stranger)).toMatchObject({ type: 'text', text: 'NEW FAMILY' });
  });
});

describe('after paying', () => {
  it('knows the ways parents say they paid', () => {
    for (const t of ['paid', 'I have paid', 'Payment done', 'payment successful sir', 'amount transferred', 'నేను చెల్లించాను', 'मैंने पेमेंट कर दिया']) expect(saysPaid(t), t).toBe(true);
    for (const t of ['hi', 'what are the fees', 'how to pay', 'payment link please']) expect(saysPaid(t), t).toBe(false);
  });
  it('"I paid" is answered with "we are checking, 5–10 minutes" until the payment is confirmed, then with the confirmation', async () => {
    const iso = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
    const slot = (await w.admin.post('/api/demo/slots', { title: 'Paid Robot Lab', starts_at: iso(48), ends_at: iso(50), capacity: 4, price: 299 })).body.data.id;
    const m = mobile();
    await wa(m, 'hello, I want to know about classes');                                        // the chat window is open
    const r = await request(app).post(`/api/public/demo/${(await w.admin.get('/api/organizations/current')).body.data.slug}/book`).send({ slot_id: slot, child_name: `Payer ${uniq()}`, parent_name: 'Priya P', mobile: m, grade: 5 });
    expect(r.status).toBe(201);
    const b = await queryOne(`SELECT provider_link_id, payment_status FROM demo_bookings WHERE slot_id = $1 ORDER BY created_at DESC LIMIT 1`, [slot]);
    expect(b?.payment_status).toBe('pending');
    await wa(m, 'I have paid');
    expect(last(m)).toMatchObject({ type: 'text', text: expect.stringContaining('5–10 minutes') });
    expect(last(m).text).not.toMatch(/✅|payment is confirmed|Payment confirmed/);
    const before = msgs(m).length;
    expect((await hook({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: b!.provider_link_id, amount_paid: 29900, status: 'paid' } }, payment: { entity: { id: `pay_${uniq()}`, amount: 29900, method: 'upi' } } } })).status).toBe(200);
    for (let i = 0; i < 20 && msgs(m).length === before; i++) await new Promise((res) => setTimeout(res, 50));
    expect(last(m)).toMatchObject({ type: 'text', text: expect.stringContaining('✅ Payment confirmed') });
    await wa(m, 'payment done');
    expect(last(m).text).toMatch(/Your payment is confirmed/);
  });
});

describe('the WhatsApp number on public pages', () => {
  it('is the connected WhatsApp number from the database, else the support phone', async () => {
    const slug = (await w.admin.get('/api/organizations/current')).body.data.slug;
    await w.admin.put('/api/branding/settings', { support_phone: '+91 96662 87717' });
    const page = async () => { const r = await request(app).get(`/api/public/demo/${slug}/slots`); if (!r.body.data) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body.data; };
    expect((await page()).whatsapp_phone).toBe('+91 96662 87717');
    await exec(`INSERT INTO wa_connections (id, org_id, label, provider, display_phone, status, is_default) VALUES (UUID(), $1, 'Admissions', 'meta', '+91 94915 84580', 'connected', TRUE)`, [w.orgId]);
    expect((await page()).whatsapp_phone).toBe('+91 94915 84580');
    expect((await page()).support_phone).toBe('+91 96662 87717');
    expect((await request(app).get(`/api/public/branding?org=${slug}`)).body.data.whatsapp_phone).toBe('+91 94915 84580');
  });
});

describe('adding someone whose email is taken', () => {
  it('points at the Email box', async () => {
    const me = (await w.admin.get('/api/auth/me')).body.data.email;
    const r = await w.admin.post('/api/users', { full_name: 'Xavier Test', email: me, roles: [{ role: 'teacher', branch_id: null }] });
    expect(r.status).toBe(409); expect(r.body.error.details).toEqual([{ field: 'email', message: expect.stringContaining('already uses this email') }]);
  });
});
