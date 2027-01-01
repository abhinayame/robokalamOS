import crypto from 'node:crypto';
import zlib from 'node:zlib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { setAiRunner } from '../src/lib/ai.js';
import { callbackHandle, handleComments, parseComments, runAbTestsOnce, runSmsFallbackOnce, setCommentApi, setSmsSender } from '../src/modules/p63/engage.js';
import { pickMaterial } from '../src/modules/p63/learning.js';
import { setQrMaker } from '../src/modules/p63/money.js';
import { scoreAudit, setFaceCompare } from '../src/modules/p63/ops.js';
import { remap, zip } from '../src/modules/p63/platform.js';
import { PASSWORD, app, buildWorld, client, login, newLearner, uniq, type World } from './helpers.js';

/** Phase 63: the 30 features. Outside services (MSG91, Meta, Google, Razorpay, AWS) are replaced by in-test stand-ins. */
let w: World; let hr: ReturnType<typeof client>; let parent: ReturnType<typeof client>; let t1: ReturnType<typeof client>;
let kid: any; let hrId = ''; let adminId = '';
const WH = 'test-rzp-webhook-secret';
const hook = (body: object) => { const raw = JSON.stringify(body); return request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', crypto.createHmac('sha256', WH).update(raw).digest('hex')).set('X-Razorpay-Event-Id', `evt_${uniq()}`).send(raw); };
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7), Buffer.from([0xff, 0xd9])]).toString('base64');
const ym = (d = new Date()) => d.toISOString().slice(0, 7);

beforeAll(async () => {
  w = await buildWorld();
  adminId = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail])).id;
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Priya HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] }); hrId = r.body.data.id; hr = client(await login(email));
  kid = await newLearner(w, { full_name: 'Asha Rao', email: `asha-${uniq()}@kids.test`, date_of_birth: '2015-04-01', parent: { full_name: 'Ravi Rao', mobile: '9811122233', email: `ravi-${uniq()}@fam.test` }, batch_ids: [w.batches.roboA] });
  const parentId = (await w.admin.get(`/api/learners/${kid.id}`)).body.data.parents[0].id;
  parent = client(await login((await w.admin.post(`/api/parents/${parentId}/login`, { password: PASSWORD })).body.data.email));
  await w.admin.post(`/api/batches/${w.batches.roboA}/teachers`, { teacher_id: w.teachers.t1.id, role: 'lead' });
  t1 = client(await login(w.teachers.t1.email));
});
afterAll(() => { setAiRunner(null); setSmsSender(null); setCommentApi(null); setQrMaker(null); setFaceCompare(null); });

describe('1. SMS when a number is not on WhatsApp', () => {
  it('needs the key, then sends one SMS per failed recipient with code 131026 only, never twice, skipping opt-outs', async () => {
    expect((await w.admin.put('/api/p63/sms', { sender: 'RBKLAM', fallback_on: true, marketing_on: false })).status).toBe(400);
    expect((await w.admin.put('/api/p63/sms', { authkey: 'msg91-key-abcdef123', sender: 'RBKLAM', fallback_on: true, marketing_on: false })).status).toBe(200);
    const g = (await w.admin.get('/api/p63/sms')).body.data; expect(g.key_saved).toBe(true); expect(JSON.stringify(g)).not.toContain('msg91-key');
    const tpl = newId(); await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, category) VALUES ($1,$2,$3,$3,'reminder','UTILITY')`, [tpl, w.orgId, `fee_${uniq()}`]);
    expect((await w.admin.post('/api/p63/sms/templates', { wa_template_id: tpl, dlt_template_id: 'bad id' })).status).toBe(400);
    expect((await w.admin.post('/api/p63/sms/templates', { wa_template_id: tpl, dlt_template_id: 'flow_12345678' })).status).toBe(201);
    const camp = newId(); await exec(`INSERT INTO wa_campaigns (id, org_id, name, template_id, status, started_at) VALUES ($1,$2,'Fees',$3,'completed',NOW(3))`, [camp, w.orgId, tpl]);
    const add = (phone: string, error: string) => exec(`INSERT INTO wa_campaign_recipients (org_id, campaign_id, phone, status, error, params, sent_at) VALUES ($1,$2,$3,'failed',$4,'{"values":["Ravi"]}',NOW(3))`, [w.orgId, camp, phone, error]);
    await add('+919800000001', '131026 Message undeliverable'); await add('+919800000002', '131049 Healthy ecosystem'); await add('+919800000003', '131026 undeliverable');
    await exec(`INSERT INTO whatsapp_optouts (id, org_id, phone) VALUES ($1,$2,'+919800000003')`, [newId(), w.orgId]);
    const sent: any[] = []; setSmsSender(async (key, a) => { sent.push({ key, ...a }); return { ok: true, id: 'm1' }; });
    const r1 = await runSmsFallbackOnce();
    expect(r1.sent).toBeGreaterThanOrEqual(1);
    const mine = sent.filter((s) => s.mobile.startsWith('+9198000000'));
    expect(mine.map((s) => s.mobile)).toEqual(['+919800000001']);   // 131049 is not "not on WhatsApp"; the opted-out number gets nothing
    expect(mine[0].key).toBe('msg91-key-abcdef123'); expect(mine[0].vars).toEqual(['Ravi']); expect(mine[0].templateId).toBe('flow_12345678');
    sent.length = 0; await runSmsFallbackOnce(); expect(sent.filter((s) => s.mobile.startsWith('+9198000000'))).toHaveLength(0);   // once only
    expect((await w.admin.get('/api/p63/sms')).body.data.last_30_days.sent).toBe(1);
  });
});

describe('2. comment keywords', () => {
  it('reads Instagram and Page comments, sends a private reply and a public reply for a matching keyword, once per comment', async () => {
    const parsed = parseComments({ object: 'instagram', entry: [{ changes: [{ field: 'comments', value: { id: 'c1', text: 'PRICE please!', from: { id: 'u1', username: 'meera' } } }] }] });
    expect(parsed).toEqual([expect.objectContaining({ id: 'c1', channel: 'instagram', text: 'PRICE please!' })]);
    expect(parseComments({ object: 'page', entry: [{ changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'c2', message: 'fees?' } }] }] })).toHaveLength(1);
    expect((await w.admin.post('/api/p63/comments/rules', { keyword: 'price', dm_text: 'Hi! Here are our course details.', public_reply: 'Sent you a message.' })).status).toBe(201);
    expect((await w.admin.post('/api/p63/comments/rules', { keyword: 'Price', dm_text: 'dup' })).status).toBe(409);
    expect((await w.admin.put('/api/p63/comments/settings', { on: true })).status).toBe(200);
    const calls: any[] = []; setCommentApi(async (kind: any, id: any, _channel: any, text: any) => { calls.push({ kind, id, text }); return { ok: true, error: null }; });
    await handleComments(w.orgId, parsed); await handleComments(w.orgId, parsed);
    expect(calls.filter((c) => c.id === 'c1')).toHaveLength(2);    // one private reply + one public reply, not repeated
    const g = (await w.admin.get('/api/p63/comments')).body.data; expect(g.rules[0].hits).toBe(1); expect(g.recent[0].dm_status).toBe('sent');
  });
});

describe('3. catalogue sync', () => {
  it('asks for the catalogue id and a connected number before sending anything', async () => {
    expect((await w.admin.post('/api/p63/catalog/sync')).status).toBe(400);
    expect((await w.admin.put('/api/p63/catalog', { catalog_id: 'abc' })).status).toBe(400);
    expect((await w.admin.put('/api/p63/catalog', { catalog_id: '123456789012' })).status).toBe(200);
    const s = await w.admin.post('/api/p63/catalog/sync'); expect(s.status).toBe(400); expect(s.body.error.message).toMatch(/Connect a Meta WhatsApp number/);
  });
});

describe('4 + 5. send-time and A/B tests', () => {
  it('needs 50 real reads before suggesting an hour; an A/B test sends the better campaign', async () => {
    const st = (await w.admin.get('/api/p63/send-time')).body.data; expect(st.best_hour).toBeNull();
    const mk = async (name: string) => { const id = newId(); await exec(`INSERT INTO wa_campaigns (id, org_id, name, status, audience) VALUES ($1,$2,$3,'draft','{"source":"contacts"}')`, [id, w.orgId, name]); return id; };
    const a = await mk('A'); const b = await mk('B');
    expect((await w.admin.post('/api/p63/ab-tests', { name: 'Same', campaign_a: a, campaign_b: a })).status).toBe(400);
    const t = await w.admin.post('/api/p63/ab-tests', { name: 'Subject test', campaign_a: a, campaign_b: b, metric: 'reads' }); expect(t.status).toBe(201);
    await exec(`UPDATE wa_ab_tests SET status = 'testing', decide_at = NOW(3) WHERE id = $1`, [t.body.data.id]);
    for (let i = 0; i < 4; i++) await exec(`INSERT INTO wa_campaign_recipients (org_id, campaign_id, phone, status, sent_at, read_at) VALUES ($1,$2,$3,'read',NOW(3),$4)`, [w.orgId, b, `+9197000000${i}`, i < 3 ? new Date() : null]);
    for (let i = 4; i < 8; i++) await exec(`INSERT INTO wa_campaign_recipients (org_id, campaign_id, phone, status, sent_at, read_at) VALUES ($1,$2,$3,'delivered',NOW(3),$4)`, [w.orgId, a, `+9197000000${i}`, i < 5 ? new Date() : null]);
    const r = await runAbTestsOnce(t.body.data.id); expect(r.decided).toBe(1);
    const done = (await w.admin.get('/api/p63/ab-tests')).body.data.find((x: any) => x.id === t.body.data.id);
    expect(done.winner).toBe('B'); expect(done.result.b.rate).toBe(75); expect(done.result.a.rate).toBe(25);
  });
});

describe('6. "call me" in WhatsApp', () => {
  it('offers free times, books the tapped one for a salesperson, and refuses a second booking', async () => {
    const replies: any[] = []; const reply = async (m: any) => { replies.push(m); };
    expect(await callbackHandle(w.orgId, '+919822200001', 'call me', null, reply)).toBe(false);   // off until switched on
    expect((await w.admin.put('/api/p63/callbacks/settings', { on: true, from: 10, to: 18, slot_minutes: 30 })).status).toBe(200);
    expect(await callbackHandle(w.orgId, '+919822200001', 'Please call me back', null, reply)).toBe(true);
    const list = replies.pop(); expect(list.type).toBe('list'); expect(list.rows).toHaveLength(3);
    expect(await callbackHandle(w.orgId, '+919822200001', '', list.rows[0].id, reply)).toBe(true);
    expect(replies.pop().text).toMatch(/^Done\. We will call you/);
    expect(await callbackHandle(w.orgId, '+919822200001', '', list.rows[1].id, reply)).toBe(true);
    expect(replies.pop().text).toMatch(/already have a call/);
    const open = (await w.admin.get('/api/p63/callbacks')).body.data.rows; expect(open).toHaveLength(1); expect(open[0].assigned_to).toBeTruthy();
    expect((await w.admin.post(`/api/p63/callbacks/${open[0].id}/close`, { status: 'done', outcome: 'Booked a demo' })).status).toBe(200);
    expect(await callbackHandle(w.orgId, '+919822200001', 'hello there', null, reply)).toBe(false);
  });
});

describe('7. quick replies with fields', () => {
  it('fills the parent and child fields from real records and lists what it could not fill', async () => {
    const r = (await w.admin.post('/api/p63/quick-replies/render', { body: 'Hi {first_name}, {child} is in {batch}. Due {fee_due}. {unknown}', phone: '+919811122233' })).body.data;
    expect(r.text).toContain('Hi Ravi, Asha is in'); expect(r.text).toContain('{unknown}'); expect(r.fields.fee_due).toBe('₹0');
    const n = (await w.admin.post('/api/p63/quick-replies/render', { body: 'Hi {name}', phone: '+919000000000' })).body.data; expect(n.missing).toEqual(['name']);
  });
});

describe('8. lead source return', () => {
  it('adds the spend typed in and keeps months in order', async () => {
    const m = ym();
    expect((await w.admin.put('/api/p63/lead-roi/costs', { month: m, source: 'Instagram', amount: 5000 })).status).toBe(200);
    const r = await w.admin.get(`/api/p63/lead-roi?from=${m}&to=${m}`); expect(r.status).toBe(200);
    expect(r.body.data.rows.find((x: any) => x.source === 'instagram').cost).toBe(5000);
    expect((await w.admin.get(`/api/p63/lead-roi?from=${m}&to=2000-01`)).status).toBe(400);
  });
});

describe('9. family wallet', () => {
  it('credits the wallet and uses it as a recorded discount on dues; parents see their own child only', async () => {
    expect((await w.admin.put('/api/p63/wallet-settings', { on: true })).status).toBe(200);
    const plan = await w.admin.post('/api/fees/plans', { name: `W ${uniq()}`, items: [{ label: 'Term', amount: 3000, due_days: 0 }] });
    await w.admin.post('/api/fees/assign', { plan_id: plan.body.data.id, selector: { learner_ids: [kid.id] }, start_date: new Date().toISOString().slice(0, 10), confirm: true });
    const c = await w.admin.post(`/api/p63/wallet/${kid.id}/credit`, { amount: 500, note: 'Referral thank-you', apply_now: true }); expect(c.status).toBeLessThan(300);
    const wv = (await parent.get(`/api/p63/wallet/${kid.id}`)).body.data; expect(wv.balance).toBe(0); expect(wv.entries.length).toBeGreaterThanOrEqual(2);
    const fee = await queryOne(`SELECT discount_amount FROM learner_fees WHERE learner_id = $1 AND status = 'active'`, [kid.id]); expect(Number(fee.discount_amount)).toBe(500);
    const other = await newLearner(w, { full_name: 'Someone Else', email: `se-${uniq()}@kids.test` });
    expect((await parent.get(`/api/p63/wallet/${other.id}`)).status).toBe(404);
  });
});

describe('10. counselling booking', () => {
  it('books a free slot on the public page, gives the fixed meeting link, and never books a slot twice', async () => {
    const slug = (await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [w.orgId])).slug;
    expect((await request(app).get(`/api/public/counsel/${slug}`)).status).toBe(404);   // off
    expect((await w.admin.put('/api/p63/counsel/settings', { on: true, days: [0, 1, 2, 3, 4, 5, 6], from: 9, to: 20, slot_minutes: 30, meeting_url: 'https://meet.example.com/rk' })).status).toBe(200);
    const page = (await request(app).get(`/api/public/counsel/${slug}`)).body.data; expect(page.slots.length).toBeGreaterThan(0);
    const at = page.slots[0].at;
    const b = await request(app).post(`/api/public/counsel/${slug}/book`).send({ name: 'Kiran', phone: '98450 11122', at, child_name: 'Dev' });
    expect(b.status).toBe(201); expect(b.body.data.meet_url).toBe('https://meet.example.com/rk');
    const again = await request(app).post(`/api/public/counsel/${slug}/book`).send({ name: 'Kiran', phone: '9845011122', at: page.slots[1]?.at ?? at }); expect(again.status).toBe(409);
    expect((await request(app).post(`/api/public/counsel/${slug}/book`).send({ name: 'Bot', phone: '9845000000', at, website: 'x' })).status).toBe(400);   // honeypot
    const staff = (await w.admin.get('/api/p63/counsel')).body.data; expect(staff.bookings.some((x: any) => x.name === 'Kiran')).toBe(true);
  });
});

describe('11. duplicate learners', () => {
  it('finds same-name same-birthday pairs, moves the records over and keeps the merged learner as an archived copy', async () => {
    const x = await newLearner(w, { full_name: 'Tejas Iyer', email: `tj1-${uniq()}@kids.test`, date_of_birth: '2014-01-02', batch_ids: [w.batches.roboA] });
    const y = await newLearner(w, { full_name: 'tejas  iyer', email: `tj2-${uniq()}@kids.test`, date_of_birth: '2014-01-02', batch_ids: [w.batches.roboB] });
    const d = (await w.admin.get('/api/p63/duplicates')).body.data.find((p: any) => [p.a.id, p.b.id].sort().join() === [x.id, y.id].sort().join());
    expect(d.reasons).toContain('Same name and birthday');
    expect((await w.admin.post('/api/p63/duplicates/merge', { keep_id: x.id, merge_id: y.id })).status).toBe(400);   // must confirm
    const m = await w.admin.post('/api/p63/duplicates/merge', { keep_id: x.id, merge_id: y.id, confirm: true }); expect(m.status).toBe(200);
    const mem = await query(`SELECT batch_id FROM learner_batch_memberships WHERE learner_id = $1`, [x.id]); expect(mem.map((r) => r.batch_id).sort()).toEqual([w.batches.roboA, w.batches.roboB].sort());
    const gone = await queryOne(`SELECT deleted_at FROM learners WHERE id = $1`, [y.id]); expect(gone.deleted_at).toBeTruthy();
  });
});

describe('12 + 13 + 16. family summary, portfolio page, recordings', () => {
  it('shares the portfolio only with consent, hides it at once when consent is withdrawn, and lists batch recordings for the family', async () => {
    expect((await parent.put(`/api/p63/portfolio-page/${kid.id}`, { enabled: true })).status).toBe(409);   // no showcase consent
    await exec(`UPDATE learners SET showcase_consent = TRUE WHERE id = $1`, [kid.id]);
    const p = await parent.put(`/api/p63/portfolio-page/${kid.id}`, { enabled: true }); expect(p.status).toBe(200);
    const token = p.body.data.url.split('/kid/')[1];
    const pub = await request(app).get(`/api/public/kid/${token}`); expect(pub.status).toBe(200); expect(pub.body.data.name).toBe('Asha'); expect(JSON.stringify(pub.body)).not.toContain('Rao');
    await exec(`UPDATE learners SET showcase_consent = FALSE WHERE id = $1`, [kid.id]);
    expect((await request(app).get(`/api/public/kid/${token}`)).status).toBe(404);
    const sess = await t1.post(`/api/classrooms/${w.batches.roboA}/sessions`, { title: 'Sensors', starts_at: new Date(Date.now() - 3600e3).toISOString() });
    expect((await t1.post('/api/p63/recordings', { session_id: sess.body.data.id, share_url: 'http://x.test/r' })).status).toBe(400);
    const rec = await t1.post('/api/p63/recordings', { session_id: sess.body.data.id, share_url: 'https://drive.example.com/rec1', title: 'Sensors class' }); expect(rec.status).toBe(201);
    const fam = (await parent.get(`/api/p63/family/${kid.id}`)).body.data;
    expect(fam.recordings.map((r: any) => r.title)).toContain('Sensors class');
    expect(fam.portfolio_page.consent).toBe(false);
    expect((await parent.post('/api/p63/recordings', { session_id: sess.body.data.id, share_url: 'https://x.example.com/a' })).status).toBe(403);
  });
});

describe('14. skill levels', () => {
  it('reaches a level only when all its skills are verified by a trainer, and issues its certificate once', async () => {
    const design = newId(); await exec(`INSERT INTO certificate_designs (id, org_id, name, title_text) VALUES ($1,$2,$3,'Level Up')`, [design, w.orgId, `L1 ${uniq()}`]);
    const tr = await w.admin.post('/api/p63/skill-tracks', { name: 'Robotics', levels: [{ level: 1, title: 'Builder', skills: [{ key: 'motors', label: 'Runs a motor' }, { key: 'sensor', label: 'Reads a sensor' }], certificate_design_id: design }, { level: 2, title: 'Maker', skills: [{ key: 'line', label: 'Line follower' }] }] });
    expect(tr.status).toBe(201);
    const v = (key: string, verified = true) => t1.post(`/api/p63/skills/${kid.id}/verify`, { track_id: tr.body.data.id, skill_key: key, verified });
    expect((await v('motors')).body.data.new_levels).toEqual([]);
    expect((await parent.post(`/api/p63/skills/${kid.id}/verify`, { track_id: tr.body.data.id, skill_key: 'sensor', verified: true })).status).toBe(403);
    expect((await v('line')).body.data.new_levels).toEqual([]);      // level 2 needs level 1 first
    const done = (await v('sensor')).body.data; expect(done.new_levels).toEqual([1, 2]);
    const certs = await query(`SELECT title FROM certificates WHERE learner_id = $1 AND design_id = $2`, [kid.id, design]); expect(certs).toHaveLength(1);
    await v('sensor', false); await v('sensor');
    expect(await query(`SELECT id FROM certificates WHERE learner_id = $1 AND design_id = $2`, [kid.id, design])).toHaveLength(1);
  });
});

describe('15. homework helper', () => {
  it('answers from the course material only, keeps a history for parents, and stops at the daily limit', async () => {
    expect(pickMaterial([{ title: 'Motors', text: 'A DC motor spins' }, { title: 'Art', text: 'colours' }], 'why does my motor not spin')[0]!.title).toBe('Motors');
    expect((await parent.post('/api/p63/helper/ask', { learner_id: kid.id, question: 'What is a motor?' })).status).toBe(403);   // off
    expect((await w.admin.put('/api/p63/helper/settings', { on: true, daily_limit: 2 })).status).toBe(200);
    await exec(`INSERT INTO assignments (id, org_id, batch_id, title, description, created_by) VALUES ($1,$2,$3,'Motor homework','Explain how a DC motor turns',$4)`, [newId(), w.orgId, w.batches.roboA, adminId]);
    let seen = ''; setAiRunner(async ({ user }: any) => { seen = user; return { in_material: true, answer: 'Current in the coil makes it turn. What happens if you swap the wires?', used_sections: ['Assignment: Motor homework'] } as any; });
    const a = await parent.post('/api/p63/helper/ask', { learner_id: kid.id, question: 'How does a DC motor turn?' }); expect(a.status).toBe(200);
    expect(a.body.data.answered).toBe(true); expect(seen).toContain('Motor homework');
    await parent.post('/api/p63/helper/ask', { learner_id: kid.id, question: 'Another question here' });
    expect((await parent.post('/api/p63/helper/ask', { learner_id: kid.id, question: 'Third question now' })).status).toBe(409);
    expect((await parent.get(`/api/p63/helper/history/${kid.id}`)).body.data).toHaveLength(2);
  });
});

describe('17. UPI QR', () => {
  it('makes a single-use QR for exactly what is due and records the payment only from the signed webhook', async () => {
    const plan = await w.admin.post('/api/fees/plans', { name: `Q ${uniq()}`, items: [{ label: 'Kit', amount: 1200, due_days: 0 }] });
    const q = await newLearner(w, { full_name: 'Qr Kid', email: `qr-${uniq()}@kids.test` });
    await w.admin.post('/api/fees/assign', { plan_id: plan.body.data.id, selector: { learner_ids: [q.id] }, start_date: new Date().toISOString().slice(0, 10), confirm: true });
    const made: any[] = []; setQrMaker(async (a) => { made.push(a); return { ok: true, id: `qr_${uniq()}`, imageUrl: 'https://rzp.example/qr.png' }; });
    const r = await w.admin.post('/api/p63/qr', { learner_id: q.id }); expect(r.status).toBe(201); expect(made[0].amountPaise).toBe(120000);
    expect((await w.admin.post('/api/p63/qr', { learner_id: q.id })).body.data.reused).toBe(true);
    const qr = await queryOne(`SELECT provider_qr_id FROM fee_qr_codes WHERE id = $1`, [r.body.data.id]);
    const h = await hook({ event: 'qr_code.credited', payload: { qr_code: { entity: { id: qr.provider_qr_id, payments_amount_received: 120000 } }, payment: { entity: { id: `pay_${uniq()}`, amount: 120000, method: 'upi', created_at: Math.floor(Date.now() / 1000) } } } });
    expect(h.status).toBe(200);
    const row = await queryOne(`SELECT status, payment_id FROM fee_qr_codes WHERE id = $1`, [r.body.data.id]); expect(row.status).toBe('paid'); expect(row.payment_id).toBeTruthy();
    const inst = await queryOne(`SELECT status FROM fee_installments WHERE learner_id = $1`, [q.id]); expect(inst.status).toBe('paid');
  });
});

describe('18. discount approval', () => {
  it('asks for approval above the limit; only someone else approves; approval applies the discount', async () => {
    await exec(`UPDATE organizations SET discount_limit_percent = 10 WHERE id = $1`, [w.orgId]);
    const d = await newLearner(w, { full_name: 'Disc Kid', email: `dk-${uniq()}@kids.test` });
    const plan = await w.admin.post('/api/fees/plans', { name: `D ${uniq()}`, items: [{ label: 'Term', amount: 10000, due_days: 0 }] });
    await w.admin.post('/api/fees/assign', { plan_id: plan.body.data.id, selector: { learner_ids: [d.id] }, start_date: new Date().toISOString().slice(0, 10), confirm: true });
    const fee = await queryOne(`SELECT id FROM learner_fees WHERE learner_id = $1`, [d.id]);
    const cEmail = `acc-${uniq()}@test.dev`;
    await w.admin.post('/api/users', { full_name: 'Accounts A', email: cEmail, password: PASSWORD, roles: [{ role: 'accountant' }] });
    const acc = client(await login(cEmail));
    expect((await acc.post('/api/p63/discount-requests', { fee_id: fee.id, type: 'percent', value: 5, reason: 'Sibling' })).status).toBe(400);   // within the limit
    const r = await acc.post('/api/p63/discount-requests', { fee_id: fee.id, type: 'percent', value: 25, reason: 'Hardship case' }); expect(r.status).toBe(201);
    expect((await acc.post(`/api/p63/discount-requests/${r.body.data.id}/decide`, { decision: 'approved' })).status).toBe(403);
    const dec = await w.admin.post(`/api/p63/discount-requests/${r.body.data.id}/decide`, { decision: 'approved', note: 'OK' }); expect(dec.status).toBe(200);
    expect(Number((await queryOne(`SELECT discount_amount FROM learner_fees WHERE id = $1`, [fee.id])).discount_amount)).toBe(2500);
    expect((await w.admin.post(`/api/p63/discount-requests/${r.body.data.id}/decide`, { decision: 'approved' })).status).toBe(409);
    await exec(`UPDATE organizations SET discount_limit_percent = NULL WHERE id = $1`, [w.orgId]);
  });
});

describe('19 + 20. forecast and e-invoice', () => {
  it('forecasts from real dues and builds the IRP JSON for a business invoice, then keeps the IRN', async () => {
    const f = (await w.admin.get('/api/p63/cash-forecast?months=3')).body.data; expect(f.months).toHaveLength(3); expect(f.note).toMatch(/averages/);
    const pay = (await w.admin.post('/api/fees/payments', { learner_id: kid.id, amount: 1180, method: 'cash' })).body.data.payment ?? null;
    const payId = pay?.id ?? (await queryOne(`SELECT id FROM payments WHERE learner_id = $1 ORDER BY created_at DESC LIMIT 1`, [kid.id])).id;
    await exec(`UPDATE organizations SET receipt_tax_id = '36AABCR1234C1Z5', gst_state_code = '36', receipt_address = 'Plot 4, Madhapur, Hyderabad 500081' WHERE id = $1`, [w.orgId]);
    const inv = newId(); await exec(`INSERT INTO tax_invoices (id, org_id, payment_id, learner_id, invoice_no, fy, seq, buyer_name, buyer_gstin, sac, rate, taxable, cgst, sgst, total, issued_at) VALUES ($1,$2,$3,$4,$5,'2026-27',1,'Acme School','36AAACA1111B1Z2','999293',18,1000,90,90,1180,NOW(3))`, [inv, w.orgId, payId, kid.id, `RK/${uniq()}`.slice(0, 16)]);
    expect((await w.admin.post(`/api/p63/einvoices/${inv}/json`, { address: 'Road 1', city: 'Hyderabad', pin: '12' })).status).toBe(400);
    const j = await w.admin.post(`/api/p63/einvoices/${inv}/json`, { address: 'Road 1', city: 'Hyderabad', pin: '500032' }); expect(j.status).toBe(200);
    const e = j.body.data[0]; expect(e.Version).toBe('1.1'); expect(e.SellerDtls.Pin).toBe(500081); expect(e.ValDtls.TotInvVal).toBe(1180); expect(e.ItemList[0].HsnCd).toBe('999293');
    const irn = 'a'.repeat(64);
    expect((await w.admin.post(`/api/p63/einvoices/${inv}/irn`, { response: JSON.stringify({ Irn: irn, AckNo: 112010000001, AckDt: '2027-01-01 10:00:00', SignedQRCode: 'eyJhbGciOiJSUzI1NiJ9.signed.qr' }) })).status).toBe(200);
    expect((await w.admin.post(`/api/p63/einvoices/${inv}/irn`, { Irn: 'b'.repeat(64), AckNo: 1, AckDt: '2027-01-01 10:00:00', SignedQRCode: 'eyJhbGciOiJSUzI1NiJ9.other' })).status).toBe(409);
    expect((await w.admin.get(`/api/p63/einvoices/${inv}/qr.png`)).headers['content-type']).toMatch(/png/);
  });
});

describe('22. kit barcodes', () => {
  it('finds an item by its barcode and records a scanned move', async () => {
    const it0 = newId(); await exec(`INSERT INTO inventory_items (id, org_id, name, sku) VALUES ($1,$2,'Arduino kit',$3)`, [it0, w.orgId, `SKU-${uniq()}`]);
    expect((await w.admin.put(`/api/p63/barcodes/${it0}`, { barcode: '8901234567890' })).status).toBe(200);
    expect((await w.admin.post('/api/p63/barcodes/scan-move', { code: '8901234567890', kind: 'issue', qty: 1 })).status).toBe(409);   // nothing in stock
    expect((await w.admin.post('/api/p63/barcodes/scan-move', { code: '8901234567890', kind: 'receive', qty: 5 })).body.data.stock_now).toBe(5);
    expect((await w.admin.post('/api/p63/barcodes/scan-move', { code: '8901234567890', kind: 'issue', qty: 2, learner_id: kid.id })).body.data.stock_now).toBe(3);
    expect((await w.admin.get('/api/p63/barcodes/8901234567890')).body.data.stock[0].qty).toBe(3);
  });
});

describe('23. face attendance tablet', () => {
  it('needs consent and a PIN; a match punches, no match does not, and without matching HR approves the photo', async () => {
    await hr.post('/api/hr/employees', { user_id: w.teachers.t1.id, department: 'Teaching', designation: 'Trainer', week_offs: [], join_date: '2024-01-01', basic: 20000 });
    const code = (await queryOne(`SELECT employee_code FROM hr_employees WHERE user_id = $1`, [w.teachers.t1.id])).employee_code;
    expect((await hr.post('/api/p63/face/profiles', { user_id: w.teachers.t1.id, photo: jpeg, pin: '4321' })).status).toBe(400);   // no consent
    expect((await hr.post('/api/p63/face/profiles', { user_id: w.teachers.t1.id, photo: jpeg, pin: '4321', consent: true })).status).toBe(201);
    const dev = (await hr.post('/api/hr/places/devices', { name: 'Front desk tablet' })).body.data;
    const punch = (pin: string) => request(app).post('/api/public/hr-device/face-punch').set('X-Device-Key', dev.key).send({ code, pin, photo: jpeg });
    expect((await punch('4321')).status).toBe(403);   // face attendance off
    expect((await hr.put('/api/p63/face/settings', { on: true, threshold: 90 })).status).toBe(200);
    expect((await punch('1111')).status).toBe(401);
    setFaceCompare(async () => ({ ok: true, similarity: 97.5 }));
    const m = await punch('4321'); expect(m.body.data.result).toBe('matched'); expect(m.body.data.punched).toBe(true);
    setFaceCompare(async () => ({ ok: true, similarity: 40 }));
    const n = await punch('4321'); expect(n.body.data.result).toBe('no_match'); expect(n.body.data.punched).toBe(false);
    const checks = (await hr.get('/api/p63/face/checks?status=no_match')).body.data; expect(checks).toHaveLength(1);
    expect((await hr.post(`/api/p63/face/checks/${checks[0].id}/decide`, { approve: true })).body.data.result).toBe('approved');
    expect((await request(app).post('/api/public/hr-device/face-punch').set('X-Device-Key', 'rkdev_wrong').send({ code, pin: '4321', photo: jpeg })).status).toBe(401);
  });
});

describe('25. branch audits', () => {
  it('scores by weight, needs every answer and photo before submitting', async () => {
    expect(scoreAudit([{ key: 'a', weight: 2, photo: false }, { key: 'b', weight: 1, photo: true }], { a: { ok: true }, b: { ok: false, file_id: 'f' } })).toEqual({ score: 66.67, missing: [] });
    const tp = await w.admin.post('/api/p63/audit-templates', { name: 'Monthly', items: [{ key: 'clean', label: 'Lab is clean', weight: 2 }, { key: 'kits', label: 'Kits counted', weight: 1, photo: true }] }); expect(tp.status).toBe(201);
    const a = await w.admin.post('/api/p63/audits', { branch_id: w.branchA, template_id: tp.body.data.id }); expect(a.status).toBe(201);
    expect((await w.admin.post('/api/p63/audits', { branch_id: w.branchA, template_id: tp.body.data.id })).body.data.existing).toBe(true);
    await w.admin.put(`/api/p63/audits/${a.body.data.id}`, { answers: { clean: { ok: true }, kits: { ok: true } } });
    expect((await w.admin.post(`/api/p63/audits/${a.body.data.id}/submit`)).status).toBe(400);   // photo missing
    expect((await w.admin.post(`/api/p63/audits/${a.body.data.id}/photo/kits`, { photo: jpeg })).status).toBe(200);
    const s = await w.admin.post(`/api/p63/audits/${a.body.data.id}/submit`); expect(s.status).toBe(200); expect(s.body.data.score).toBe(100);
  });
});

describe('26 + 29. home cards and language', () => {
  it('saves cards and interface language per person', async () => {
    expect((await hr.put('/api/p63/me/prefs', { cards: ['hr', 'hr'] })).status).toBe(400);
    expect((await hr.put('/api/p63/me/prefs', { cards: ['hr', 'alerts'], ui_lang: 'te' })).status).toBe(200);
    const p = (await hr.get('/api/p63/me/prefs')).body.data; expect(p.cards).toEqual(['hr', 'alerts']); expect(p.ui_lang).toBe('te');
    expect((await hr.put('/api/p63/me/prefs', { ui_lang: 'fr' })).status).toBe(400);
  });
  it('fills only the chosen cards, in order, and only those the person may see', async () => {
    const c = (await hr.get('/api/p63/me/home-cards')).body.data; expect(c.customised).toBe(true);
    expect(c.cards.map((x: any) => x.key)).toEqual(['hr', 'alerts']);
    expect(typeof c.cards[0].value).toBe('number'); expect(c.cards[1].link).toBe('/notifications');
    const all = (await parent.get('/api/p63/me/home-cards')).body.data.cards.map((x: any) => x.key);
    expect(all).toContain('alerts'); expect(all).not.toContain('fees'); expect(all).not.toContain('hr');
    const admin = (await w.admin.get('/api/p63/me/home-cards')).body.data.cards.map((x: any) => x.key);
    expect(admin).toEqual(expect.arrayContaining(['today', 'fees', 'leads', 'birthdays']));
  });
});

describe('27. import wizard', () => {
  it('guesses columns, needs the required ones, and rewrites the file for the normal import preview', async () => {
    const csv = 'Student Name,Phone No,Nickname\r\nMeera K,9876501234,Mimi\r\n';
    const tok = await login(w.adminEmail);
    const i = await request(app).post('/api/p63/import/inspect?target=learners').set('Authorization', `Bearer ${tok}`).set('Content-Type', 'text/csv').send(csv); expect(i.status).toBe(200);
    expect(i.body.data.headers.map((h: any) => h.guess)).toEqual(['full_name', null, null]);
    expect((await w.admin.post('/api/p63/import/remap', { target: 'learners', csv, mapping: [null, 'mobile', null] })).status).toBe(400);
    const r = await w.admin.post('/api/p63/import/remap', { target: 'learners', csv, mapping: ['full_name', 'mobile', null] }); expect(r.status).toBe(200);
    expect(r.body.data.csv).toBe('full_name,mobile\r\nMeera K,9876501234\r\n');
    const pv = await request(app).post('/api/import/learners/preview').set('Authorization', `Bearer ${tok}`).set('Content-Type', 'text/csv').send(r.body.data.csv); expect(pv.status).toBeLessThan(300);
    expect(remap([['a', 'b'], ['x,y', 'z']], ['full_name', null])).toBe('full_name\r\n"x,y"\r\n');
  });
});

describe('28. full data export', () => {
  it('makes a ZIP of CSVs without secrets, for people with the export permission only', async () => {
    expect((await hr.post('/api/p63/exports')).status).toBe(403);
    const x = await w.admin.post('/api/p63/exports?wait=1'); expect(x.status).toBe(202); expect(x.body.data.status).toBe('ready');
    const d = await w.admin.get(`/api/p63/exports/${x.body.data.id}/download`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (b: Buffer) => c.push(b)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(d.status).toBe(200); const buf = d.body as Buffer; expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    // read the ZIP's entries back
    const names: string[] = []; let off = 0; const files = new Map<string, string>();
    while (buf.readUInt32LE(off) === 0x04034b50) { const cs = buf.readUInt32LE(off + 18); const nl = buf.readUInt16LE(off + 26); const name = buf.subarray(off + 30, off + 30 + nl).toString(); names.push(name); files.set(name, zlib.inflateRawSync(buf.subarray(off + 30 + nl, off + 30 + nl + cs)).toString()); off += 30 + nl + cs; }
    expect(names).toEqual(expect.arrayContaining(['README.txt', 'learners.csv', 'users.csv']));
    const users = files.get('users.csv')!; expect(users).not.toMatch(/password_hash|totp/); expect(users).toContain(w.adminEmail);
    expect(files.get('learners.csv')).toContain('Asha Rao');
    expect(zip([{ name: 'a.txt', data: Buffer.from('hi') }]).readUInt32LE(0)).toBe(0x04034b50);
  });
});

describe('30. status page', () => {
  it('shows each part and notices; only the platform team posts notices', async () => {
    const s = (await request(app).get('/api/public/status')).body.data; expect(s.components.find((c: any) => c.key === 'db').state).toBe('ok');
    expect((await w.admin.post('/api/p63/status-notices', { title: 'Slow sync', level: 'degraded' })).status).toBe(403);
    const sa = client(w.superToken);
    const n = await sa.post('/api/p63/status-notices', { title: 'Planned upgrade', level: 'maintenance' }); expect(n.status).toBe(201);
    const s2 = (await request(app).get('/api/public/status')).body.data; expect(s2.overall).toBe('degraded'); expect(s2.notices[0].title).toBe('Planned upgrade');
    expect((await sa.post(`/api/p63/status-notices/${n.body.data.id}/resolve`)).status).toBe(200);
  });
});

describe('every read screen answers', () => {
  it('returns 200 for each list and summary the web screens use', async () => {
    const m = ym();
    const urls = ['/api/p63/sms', '/api/p63/comments', '/api/p63/catalog', '/api/p63/send-time', '/api/p63/ab-tests', '/api/p63/callbacks?status=all', '/api/p63/counsel', '/api/p63/duplicates',
      `/api/p63/lead-roi?from=${m}&to=${m}`, `/api/p63/wallet/${kid.id}`, '/api/p63/skill-tracks', `/api/p63/skills/${kid.id}`, `/api/p63/family/${kid.id}`, '/api/p63/helper/settings', `/api/p63/helper/history/${kid.id}`,
      `/api/p63/recordings?batch_id=${w.batches.roboA}`, `/api/p63/recordings?learner_id=${kid.id}`, `/api/p63/qr?learner_id=${kid.id}`, '/api/p63/discount-requests?status=all', '/api/p63/cash-forecast', '/api/p63/einvoices',
      '/api/p63/face/settings', '/api/p63/face/profiles', '/api/p63/face/checks?status=all', '/api/p63/audit-templates', '/api/p63/audits', '/api/p63/me/prefs', '/api/p63/exports'];
    for (const u of urls) { const r = await w.admin.get(u); expect({ u, s: r.status, e: r.body?.error?.message }).toEqual({ u, s: 200, e: undefined }); }
    expect((await client(w.superToken).get('/api/p63/status-notices')).status).toBe(200);
    expect((await parent.get(`/api/p63/family/${kid.id}`)).status).toBe(200);
    expect((await parent.get('/api/p63/discount-requests')).status).toBe(403);
  });
});
