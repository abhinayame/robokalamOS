import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { setEmailProvider, type EmailMessage, type EmailProvider, type EmailResult } from '../src/modules/email/provider.js';
import { setPaymentProvider } from '../src/modules/fees/razorpay.js';
import { setAiRunner } from '../src/lib/ai.js';
import { processInbound, parseMetaInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender } from '../src/modules/comms/aisensy.js';
import { runRule } from '../src/modules/reminders/engine.js';
import { manageToken } from '../src/modules/demo/funnel.js';
import { checkinLink, ownerLink, progressLink, renewalLink } from '../src/modules/demo/growtokens.js';

class FakeMail implements EmailProvider { sent: EmailMessage[] = []; async send(m: EmailMessage): Promise<EmailResult> { this.sent.push(m); return { ok: true, id: 'm' }; } }
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const H = 3600_000; const D = 24 * H;
let w: World, other: World; let admin: ReturnType<typeof client>, t1: ReturnType<typeof client>, t2: ReturnType<typeof client>; let slug = ''; let t1Token = '';
const pub = (path: string, body: object) => request(app).post(`/api/public/demo/${slug}${path}`).send(body);
const learnerOf = async (name: string) => (await queryOne(`SELECT id FROM learners WHERE org_id = $1 AND full_name = $2`, [w.orgId, name]))!.id as string;
const ruleNamed = async (name: string) => (await queryOne(`SELECT id FROM reminder_rules WHERE org_id = $1 AND name = $2`, [w.orgId, name]))!.id as string;
async function enrolled(name: string, batch: string) {
  const m = mobile(); await pub('/enquire', { child_name: name, parent_name: `${name} Parent`, mobile: m, email: `${uniq()}@test.dev` });
  const id = await learnerOf(name);
  await exec(`INSERT INTO learner_batch_memberships (id, org_id, learner_id, batch_id, status) VALUES ($4,$1,$2,$3,'active')`, [w.orgId, id, batch, newId()]);
  return { id, m };
}

beforeAll(async () => {
  setEmailProvider(new FakeMail());
  setPaymentProvider({ createLink: async () => ({ ok: true, id: `pl_${uniq()}`, shortUrl: 'https://rzp.io/l/test' }), cancelLink: async () => {}, getLink: async () => null } as any);
  setSessionSender(async () => ({ ok: true, providerId: 'x' }));
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  t1Token = await login(w.teachers.t1.email); t1 = client(t1Token); t2 = client(await login(w.teachers.t2.email));
  await admin.put('/api/demo/settings', { enabled: true, alert_emails: 'owner@robo.test' });
  await admin.post('/api/demo/journey', {});
});
afterAll(async () => {
  setEmailProvider(null); setPaymentProvider(null as any); setAiRunner(null); setSessionSender(null);
  await exec(`UPDATE reminder_rules SET enabled = FALSE WHERE org_id = $1`, [w.orgId]);
  await exec(`UPDATE organizations SET demo_wa_bot = FALSE WHERE id = $1`, [w.orgId]);
});

describe('renewals and the at-risk radar', () => {
  it('finds children with missed classes or overdue fees, and batches ending soon, with a renewal page for parents', async () => {
    // a batch that ends in 10 days, and a course path to the next level
    await exec(`UPDATE batches SET end_date = DATE_ADD(CURDATE(), INTERVAL 10 DAY), status = 'active' WHERE id = $1`, [w.batches.roboA]);
    expect((await admin.put('/api/demo/course-path', { items: [{ course_id: w.courseRobotics, next_course_id: w.coursePython }] })).status).toBe(200);
    expect((await t1.put('/api/demo/course-path', { items: [] })).status).toBe(403);
    const a = await enrolled('Risk Kid', w.batches.roboA); const b = await enrolled('Fine Kid', w.batches.roboA);
    // Risk Kid: missed 2 of 3 classes and owes a fee
    const me = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail]))!.id;
    for (const [n, st] of [[1, 'absent'], [2, 'absent'], [3, 'present']] as const) {
      const sid = newId();
      await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Class',DATE_SUB(NOW(3), INTERVAL $4 DAY),DATE_SUB(NOW(3), INTERVAL $4 DAY) + INTERVAL 1 HOUR,'completed',$5)`, [sid, w.orgId, w.batches.roboA, 10 - n, me]);
      await exec(`INSERT INTO attendance (id, org_id, session_id, batch_id, learner_id, status, marked_by, marked_at) VALUES ($8,$1,$2,$3,$4,$5,$6,DATE_SUB(NOW(3), INTERVAL $7 DAY))`, [w.orgId, sid, w.batches.roboA, a.id, st, me, 10 - n, newId()]);
    }
    const lf = newId();
    await exec(`INSERT INTO learner_fees (id, org_id, learner_id, title, gross_amount, net_amount, start_date) VALUES ($1,$2,$3,'Robotics',5000,5000,DATE_SUB(CURDATE(), INTERVAL 40 DAY))`, [lf, w.orgId, a.id]);
    await exec(`INSERT INTO fee_installments (id, org_id, learner_fee_id, learner_id, label, amount, due_date) VALUES ($1,$2,$3,$4,'Month 1',2500,DATE_SUB(CURDATE(), INTERVAL 20 DAY))`, [newId(), w.orgId, lf, a.id]);
    const r = (await admin.get('/api/demo/retention')).body.data;
    const risk = r.at_risk.find((x: any) => x.learner_id === a.id);
    expect(risk.reasons.join(' ')).toMatch(/Missed 2 of the last 3 classes.*Fee ₹2,500 overdue/);
    expect(r.at_risk.some((x: any) => x.learner_id === b.id)).toBe(false);
    expect(r.renewals.find((x: any) => x.learner_id === b.id)).toMatchObject({ next_course: expect.any(String) });
    expect((await other.admin.get('/api/demo/retention')).body.data.at_risk).toHaveLength(0);
    expect((await t1.get('/api/demo/retention')).status).toBe(403);

    // the renewal message goes out once per batch, with a signed link
    const rule = await ruleNamed('Keep families: course renewal');
    const run = await runRule(rule, { dryRun: true });
    expect(run.sample.some((x) => x.learner === 'Fine Kid')).toBe(true);
    const page = `/api/public/renew/${renewalLink.token(b.id)}`;
    expect((await request(app).get(page)).body.data).toMatchObject({ child_first_name: 'Fine', next_course: expect.any(String), requested_at: null });
    expect((await request(app).get(`/api/public/renew/${b.id}.wrongsignaturexxxxxxxx`)).status).toBe(404);
    expect((await request(app).post(page).send({ note: 'Weekend please' })).status).toBe(201);
    expect((await request(app).get(page)).body.data.requested_at).not.toBeNull();
    expect((await runRule(rule, { dryRun: true })).sample.some((x) => x.learner === 'Fine Kid')).toBe(false);    // asked already: no more renewal messages
    await admin.post(`/api/demo/retention/${a.id}/log`, { outcome: 'thinking', note: 'Busy with exams' });
    expect(await queryOne(`SELECT 1 AS x FROM follow_ups WHERE learner_id = $1 AND note LIKE 'Retention:%'`, [a.id])).toBeTruthy();
  });
});

describe('weekly progress highlights', () => {
  it('a trainer writes a note for their own batch (AI can polish it), adds a photo, and the parent gets a signed page', async () => {
    const k = await enrolled('Week Kid', w.batches.roboB);
    await admin.post(`/api/batches/${w.batches.roboB}/teachers`, { teacher_id: w.teachers.t1.id, role: 'lead' });
    expect((await t1.get('/api/demo/highlights/batches')).body.data.map((b: any) => b.id)).toContain(w.batches.roboB);
    expect((await t2.get(`/api/demo/highlights/batches/${w.batches.roboB}`)).status).toBe(404);          // not their batch
    setAiRunner((async (req: any) => ({ note: `Week built a buzzer circuit. (${req.user.length})` })) as any);
    const pol = await t1.post('/api/demo/highlights/polish', { note: 'made buzzer ckt', child: 'Week Kid' });
    expect(pol.status).toBe(200); expect(pol.body.data.note).toMatch(/buzzer circuit/);
    const put = await t1.put(`/api/demo/highlights/batches/${w.batches.roboB}/learners/${k.id}`, { note: 'Week built a buzzer circuit and coded it.', ready: true });
    expect(put.status).toBe(200); expect(put.body.data.status).toBe('ready');
    expect((await request(app).post(`/api/demo/highlights/${put.body.data.id}/photo?name=robot.png`).set('Authorization', `Bearer ${t1Token}`).set('Content-Type', 'application/octet-stream').send(PNG)).status).toBe(201);
    const page = (await request(app).get(`/api/public/progress/${progressLink.token(put.body.data.id)}`)).body.data;
    expect(page).toMatchObject({ child_first_name: 'Week', note: 'Week built a buzzer circuit and coded it.' }); expect(page.photo_url).toMatch(/\/photo$/);
    const rule = await ruleNamed('Keep families: weekly progress');
    const s = (await runRule(rule, { dryRun: true })).sample.find((x) => x.learner === 'Week Kid');
    expect(s?.params[0]).toMatch(/Week's week in/);
  });
});

describe('win-back groups', () => {
  it('counts each group and messages a family at most once every 2 weeks across all groups', async () => {
    await pub('/enquire', { child_name: 'Old Enquiry', parent_name: 'Old Parent', mobile: mobile(), email: `${uniq()}@test.dev` });
    const id = await learnerOf('Old Enquiry');
    await exec(`UPDATE crm_leads SET enquiry_at = DATE_SUB(NOW(3), INTERVAL 20 DAY), created_at = DATE_SUB(NOW(3), INTERVAL 20 DAY) WHERE learner_id = $1`, [id]);
    const g = (await admin.get('/api/demo/winback')).body.data;
    expect(g.groups.reengage_enquired).toBeGreaterThanOrEqual(1);
    expect(g.rules.find((r: any) => r.kind === 'reengage_enquired')).toMatchObject({ enabled: false });        // never sends on its own until switched on
    const rule = await ruleNamed('Win back: enquired, never booked');
    const r1 = await runRule(rule, { force: true }); expect(r1.queued).toBeGreaterThanOrEqual(1);
    expect((await runRule(rule, { force: true })).candidates).toBe(0);                                         // the 2-week gap applies
  });
});

describe('Click-to-WhatsApp ads', () => {
  it('reads the ad a chat came from and credits the WhatsApp booking to it', async () => {
    const msg = parseMetaInbound({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '919800000001', profile: { name: 'Ad Parent' } }], messages: [{ id: 'wamid.ad1', from: '919800000001', type: 'text', text: { body: 'Hi' }, referral: { source_type: 'ad', source_id: '120200001', headline: 'Robot workshop', ctwa_clid: 'ARAkAbC_123' } }] } }] }] });
    expect(msg[0]!.adRef).toMatchObject({ ctwa_clid: 'ARAkAbC_123', ad_id: '120200001' });
    await admin.put('/api/demo/assistant-settings', { wa_bot: true });
    const slot = (await admin.post('/api/demo/slots', { title: 'Ad robots', starts_at: iso(3 * D), ends_at: iso(3 * D + H), capacity: 5 })).body.data.id;
    const m = mobile(); const wa = (text: string, extra: object = {}) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${m}`, text, name: 'Ad Parent', ...extra }]);
    await wa('Hi', { adRef: { ctwa_clid: 'ARAkAbC_456', ad_id: '120200002', headline: 'Robot workshop' } });
    await wa('x', { replyId: `bk:${slot}` }); await wa('Ad Kid'); await wa('6');
    const b = await queryOne(`SELECT source, campaign, ad_ids FROM demo_bookings WHERE slot_id = $1`, [slot]);
    expect(b).toMatchObject({ source: 'whatsapp_ad', campaign: 'Robot workshop' });
    expect(JSON.parse(typeof b!.ad_ids === 'string' ? b!.ad_ids : JSON.stringify(b!.ad_ids))).toMatchObject({ ctwa_clid: 'ARAkAbC_456', ad_id: '120200002' });
  });
});

describe('holiday camps', () => {
  it('runs over several days, gives a sibling discount, and tracks each day', async () => {
    const camp = await admin.post('/api/demo/slots', { title: 'Summer Robotics Camp', kind: 'camp', camp_days: 3, sibling_discount: 200, price: 1499, starts_at: iso(5 * D), ends_at: iso(7 * D + 2 * H), capacity: 10, host_user_id: w.teachers.t1.id });
    expect(camp.status).toBe(201);
    expect((await admin.post('/api/demo/slots', { title: 'Bad camp', kind: 'camp', starts_at: iso(5 * D), ends_at: iso(6 * D) })).status).toBe(400);   // days missing
    const list = (await request(app).get(`/api/public/demo/${slug}/slots`)).body.data.slots;
    expect(list.find((s: any) => s.id === camp.body.data.id)).toMatchObject({ kind: 'camp', camp_days: 3, sibling_discount: 200 });
    const m = mobile();
    const one = await pub('/book', { slot_id: camp.body.data.id, child_name: 'Camp Big', parent_name: 'Camp Parent', mobile: m });
    const two = await pub('/book', { slot_id: camp.body.data.id, child_name: 'Camp Small', parent_name: 'Camp Parent', mobile: m });
    expect(one.body.data.price).toBe(1499); expect(two.body.data).toMatchObject({ price: 1299, discount: 200 });
    // day attendance, by the trainer who runs it
    const bk = (await queryOne(`SELECT b.id FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE l.full_name = 'Camp Big'`))!.id;
    await exec(`UPDATE demo_bookings SET status = 'booked', payment_status = 'paid' WHERE slot_id = $1`, [camp.body.data.id]);
    expect((await t1.put(`/api/demo/bookings/${bk}/camp-days/1`, { present: true })).status).toBe(400);          // not started yet
    await exec(`UPDATE demo_slots SET starts_at = DATE_SUB(NOW(3), INTERVAL 1 DAY), ends_at = DATE_ADD(NOW(3), INTERVAL 1 DAY) WHERE id = $1`, [camp.body.data.id]);
    expect((await t1.put(`/api/demo/bookings/${bk}/camp-days/2`, { present: true })).status).toBe(200);
    expect((await t1.put(`/api/demo/bookings/${bk}/camp-days/4`, { present: true })).status).toBe(400);
    expect((await t2.put(`/api/demo/bookings/${bk}/camp-days/2`, { present: true })).status).toBe(404);
    expect((await t1.get(`/api/demo/slots/${camp.body.data.id}/camp-days`)).body.data.days).toEqual([{ booking_id: bk, day_no: 2, present: true }]);
  });
});

describe('door check-in, kit and review links', () => {
  it('parents check in with the last 4 digits during the session; the kit and review links are counted', async () => {
    await admin.put('/api/demo/kit-settings', { kit_name: 'Starter Kit', kit_url: 'https://shop.example.com/kit', kit_price: 1999 });
    const slot = (await admin.post('/api/demo/slots', { title: 'Door robots', starts_at: iso(2 * H), ends_at: iso(3 * H), capacity: 5, host_user_id: w.teachers.t1.id })).body.data.id;
    const m = mobile(); await pub('/book', { slot_id: slot, child_name: 'Door Kid', parent_name: 'Door Parent', mobile: m });
    const bk = (await queryOne(`SELECT id FROM demo_bookings WHERE slot_id = $1`, [slot]))!.id;
    const qr = (await t1.get(`/api/demo/slots/${slot}/checkin`)).body.data; expect(qr.qr).toMatch(/^data:image\/png;base64,/);
    expect((await t2.get(`/api/demo/slots/${slot}/checkin`)).status).toBe(404);
    const path = `/api/public/checkin/${checkinLink.token(slot)}`;
    expect((await request(app).get(path)).body.data.open).toBe(false);
    expect((await request(app).post(path).send({ digits: m.slice(-4) })).status).toBe(409);                    // too early
    await exec(`UPDATE demo_slots SET starts_at = DATE_SUB(NOW(3), INTERVAL 5 MINUTE), ends_at = DATE_ADD(NOW(3), INTERVAL 55 MINUTE) WHERE id = $1`, [slot]);
    expect((await request(app).post(path).send({ digits: '0000' === m.slice(-4) ? '1111' : '0000' })).status).toBe(404);
    const ok = await request(app).post(path).send({ digits: m.slice(-4) });
    expect(ok.status).toBe(200); expect(ok.body.data.checked_in).toEqual(['Door']);
    expect(await queryOne(`SELECT status, checked_in_at IS NOT NULL AS c FROM demo_bookings WHERE id = $1`, [bk])).toMatchObject({ status: 'attended', c: 1 });
    // the family page shows the kit; the links count once and redirect
    const manage = `/api/public/demo/manage/${manageToken(bk)}`;
    expect((await request(app).get(manage)).body.data.kit).toMatchObject({ name: 'Starter Kit', price: 1999 });
    const go = await request(app).get(`${manage}/kit`); expect(go.status).toBe(302); expect(go.headers.location).toMatch(/^https:\/\/shop\.example\.com\/kit\?utm_source=robokalam_os/);
    await exec(`UPDATE organizations SET google_review_url = 'https://g.page/r/test-review' WHERE id = $1`, [w.orgId]);
    const fb = await request(app).post(`${manage}/feedback`).send({ score: 10 }); expect(fb.body.data.review_url).toMatch(/\/review$/);
    expect((await request(app).get(`${manage}/review`)).headers.location).toBe('https://g.page/r/test-review');
    expect(await queryOne(`SELECT kit_clicked_at IS NOT NULL AS k, review_clicked_at IS NOT NULL AS r FROM demo_bookings WHERE id = $1`, [bk])).toMatchObject({ k: 1, r: 1 });
  });
});

describe('monthly owner report', () => {
  it('shows the month for staff, shares a signed counts-only link, and e-mails it', async () => {
    const month = new Date().toISOString().slice(0, 7);
    const raw = await admin.get(`/api/demo/owner-report?month=${month}`); const r = raw.body.data;
    expect(r).toMatchObject({ month, new_families: expect.any(Number), kit_clicks: expect.any(Number) }); expect(r.attended).toBeGreaterThanOrEqual(1);
    const token = r.share_url.split('/owner-report/')[1];
    const pubR = (await request(app).get(`/api/public/owner-report/${token}`)).body.data;
    expect(pubR.attended).toBe(r.attended); expect(JSON.stringify(pubR)).not.toMatch(/Door Kid|Parent/);
    expect((await request(app).get(`/api/public/owner-report/${ownerLink.token(`${other.orgId}:${month}`).replace(/.$/, 'x')}`)).status).toBe(404);
    expect((await admin.post('/api/demo/owner-report/send', { month })).body.data.sent).toBe(1);
    expect((await t1.get('/api/demo/owner-report')).status).toBe(403);
  });
});
