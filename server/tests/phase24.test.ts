import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, PASSWORD, uniq, type World } from './helpers.js';
import { setEmailProvider, type EmailMessage, type EmailProvider, type EmailResult } from '../src/modules/email/provider.js';
import { runEmailWorkerOnce } from '../src/modules/email/outbox.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type LinkStatus, type PaymentProvider } from '../src/modules/fees/razorpay.js';
import { DEMO_KINDS, runAllRules, runRule } from '../src/modules/reminders/engine.js';
import { manageToken, parseManageToken, runDemoFunnelOnce } from '../src/modules/demo/funnel.js';

class FakeMail implements EmailProvider { sent: EmailMessage[] = []; async send(m: EmailMessage): Promise<EmailResult> { this.sent.push(m); return { ok: true, id: 'm' }; } }
const mail = new FakeMail();
const drain = async () => { for (let i = 0; i < 6; i++) if (!(await runEmailWorkerOnce({ provider: mail, limit: 200 })).claimed) break; };
class FakeRazorpay implements PaymentProvider {
  links: LinkInput[] = []; cancelled: string[] = []; status = new Map<string, LinkStatus>(); n = 0; fail = false;
  async createLink(i: LinkInput): Promise<LinkResult> { this.links.push(i); if (this.fail) return { ok: false, retriable: true, code: 'HTTP_500', message: 'boom' }; return { ok: true, id: `plink_d${++this.n}${uniq()}`, shortUrl: `https://rzp.io/i/demo${this.n}` }; }
  async cancelLink(id: string) { this.cancelled.push(id); }
  async getLink(id: string) { return this.status.get(id) ?? { status: 'created', payments: [] }; }
}
const rzp = new FakeRazorpay();
const WH = 'test-rzp-webhook-secret';
const hook = (body: object) => { const raw = JSON.stringify(body); return request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', crypto.createHmac('sha256', WH).update(raw).digest('hex')).set('X-Razorpay-Event-Id', `evt_${uniq()}`).send(raw); };
const paidEvent = (link: string, pay: string, amt = 29900) => ({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: link, amount_paid: amt, status: 'paid' } }, payment: { entity: { id: pay, amount: amt, method: 'upi' } } } });
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const H = 3600_000;

let w: World, other: World; let admin: ReturnType<typeof client>, teacher: ReturnType<typeof client>;
let slug = ''; let counsellorId = ''; let paidSlot = ''; let freeSlot = ''; let freeSlot2 = '';
const pub = (path: string, body?: object) => body ? request(app).post(`/api/public/demo/${slug}${path}`).send(body) : request(app).get(`/api/public/demo/${slug}${path}`);
const man = (token: string, path = '', body?: object) => body ? request(app).post(`/api/public/demo/manage/${token}${path}`).send(body) : request(app).get(`/api/public/demo/manage/${token}${path}`);
const tokenOf = (url: string) => url.split('/book-demo/manage/')[1];
const bookingOf = async (learnerName: string) => queryOne(`SELECT b.* FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE l.full_name = $1 AND b.org_id = $2 ORDER BY b.created_at DESC LIMIT 1`, [learnerName, w.orgId]);

beforeAll(async () => {
  setEmailProvider(mail); setPaymentProvider(rzp);
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  teacher = client(await login(w.teachers.t1.email));
  const cu = `co-${uniq()}@test.dev`; counsellorId = (await admin.post('/api/users', { full_name: 'Counsellor D', email: cu, password: PASSWORD, roles: [{ role: 'counsellor' }] })).body.data.id;
  await admin.put('/api/demo/settings', { enabled: true });
});
afterAll(async () => { setEmailProvider(null); setPaymentProvider(null); await exec(`UPDATE reminder_rules SET enabled = FALSE WHERE org_id = $1`, [w.orgId]); });   // other test files count enabled rules across all orgs

describe('settings and paid slots', () => {
  it('keeps the Phase 14 switch and adds alert inboxes and the seat hold', async () => {
    expect((await teacher.put('/api/demo/settings', { hold_minutes: 10 })).status).toBe(403);
    expect((await admin.put('/api/demo/settings', { alert_emails: 'not-an-email' })).status).toBe(400);
    expect((await admin.put('/api/demo/settings', { hold_minutes: 2 })).status).toBe(400);
    const r = await admin.put('/api/demo/settings', { alert_emails: 'Team@Robo.test, owner@robo.test', hold_minutes: 15 });
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ enabled: true, hold_minutes: 15, alert_emails: 'team@robo.test, owner@robo.test' });
    const g = (await admin.get('/api/demo/settings')).body.data;
    expect(g).toMatchObject({ enabled: true, hold_minutes: 15, payments_configured: true, webhook_configured: true, email_configured: true, journey: { total: 0, enabled: 0 } });
  });
  it('a slot can carry a price and a grade band; the public page shows them', async () => {
    expect((await admin.post('/api/demo/slots', { title: 'Bad band', starts_at: iso(48 * H), ends_at: iso(50 * H), grade_min: 8, grade_max: 3 })).status).toBe(400);
    paidSlot = (await admin.post('/api/demo/slots', { title: 'Build Your First Robot', starts_at: iso(48 * H), ends_at: iso(50 * H), capacity: 2, price: 299, grade_min: 3, grade_max: 8, location: 'Hanamkonda lab' })).body.data.id;
    freeSlot = (await admin.post('/api/demo/slots', { title: 'Free intro', starts_at: iso(72 * H), ends_at: iso(73 * H), capacity: 5 })).body.data.id;
    freeSlot2 = (await admin.post('/api/demo/slots', { title: 'Free intro (Sunday)', starts_at: iso(96 * H), ends_at: iso(97 * H), capacity: 5 })).body.data.id;
    const s = (await pub('/slots')).body.data.slots;
    expect(s.find((x: any) => x.id === paidSlot)).toMatchObject({ price: 299, grade_min: 3, grade_max: 8, seats_left: 2 });
    expect(s.find((x: any) => x.id === freeSlot)).toMatchObject({ price: 0 });
    const list = (await admin.get('/api/demo/slots')).body.data;
    expect(Number(list.find((x: any) => x.id === paidSlot).price)).toBe(299);
  });
});

describe('a paid seat: hold → pay → confirmed', () => {
  let link = ''; let manage = '';
  it('holds the seat and returns a payment link; nothing is confirmed yet', async () => {
    const r = await pub('/book', { slot_id: paidSlot, child_name: 'Aarav Paid', parent_name: 'Priya P', mobile: mobile(), email: `pp-${uniq()}@fam.test`, grade: 5, source: 'instagram', campaign: 'diwali-299' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'pending_payment', price: 299, join_url: null });
    expect(r.body.data.pay_url).toMatch(/^https:\/\/rzp\.io\//);
    manage = tokenOf(r.body.data.manage_url);
    const li = rzp.links.at(-1)!; expect(li.amountPaise).toBe(29900); expect(li.callbackUrl).toContain('/book-demo/manage/');
    const b = await bookingOf('Aarav Paid'); link = b!.provider_link_id;
    expect(b).toMatchObject({ status: 'pending_payment', payment_status: 'pending', amount_paise: 29900, grade: 5, source: 'instagram', campaign: 'diwali-299' });
    expect(b!.hold_expires_at).toBeTruthy();
    expect((await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [b!.learner_id]))!.lead_status).toBe('interested');
    expect((await pub('/slots')).body.data.slots.find((x: any) => x.id === paidSlot).seats_left).toBe(1);   // a held seat counts
    const m = (await man(manage)).body.data; expect(m.booking).toMatchObject({ status: 'pending_payment', amount: 299 }); expect(m.booking.pay_url).toBeTruthy();
    expect(m.child_first_name).toBe('Aarav');
  });
  it('staff cannot mark a held seat as attended', async () => {
    const b = await bookingOf('Aarav Paid');
    expect((await admin.post(`/api/demo/bookings/${b!.id}/status`, { status: 'attended' })).status).toBe(409);
  });
  it('the Razorpay webhook confirms it once: receipt as credit, lead moves on, parent and team are told', async () => {
    mail.sent = [];
    const r = await hook(paidEvent(link, 'pay_demo_1')); expect(r.status).toBe(200); expect(r.body.data.outcome).toBe('demo_paid');
    expect((await hook(paidEvent(link, 'pay_demo_1'))).body.data.outcome).toBe('duplicate');
    const b = await bookingOf('Aarav Paid');
    expect(b).toMatchObject({ status: 'booked', payment_status: 'paid' }); expect(b!.hold_expires_at).toBeNull();
    const pays = await query(`SELECT amount, unallocated_amount, provider, receipt_no FROM payments WHERE learner_id = $1`, [b!.learner_id]);
    expect(pays).toHaveLength(1); expect(Number(pays[0].amount)).toBe(299); expect(Number(pays[0].unallocated_amount)).toBe(299);   // held as credit toward the course
    expect((await queryOne(`SELECT lead_status FROM crm_leads WHERE learner_id = $1`, [b!.learner_id]))!.lead_status).toBe('demo_scheduled');
    await drain();
    const to = mail.sent.map((m) => m.to);
    expect(to).toEqual(expect.arrayContaining(['team@robo.test', 'owner@robo.test']));
    expect(mail.sent.some((m) => /^Confirmed:/.test(m.subject))).toBe(true);
    const m = (await man(manage)).body.data; expect(m.booking).toMatchObject({ status: 'booked', payment_status: 'paid', pay_url: null }); expect(m.can_cancel).toBe(true);
  });
  it('is refused when online payments are off, and a failing link releases the seat', async () => {
    rzp.fail = true;
    const r = await pub('/book', { slot_id: paidSlot, child_name: 'Fail Link', parent_name: 'F P', mobile: mobile() });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('PAYMENT_UNAVAILABLE');
    expect((await bookingOf('Fail Link'))!.status).toBe('expired');
    rzp.fail = false;
  });
});

describe('seat holds that run out', () => {
  it('releases an unpaid seat after asking Razorpay, and cancels the link', async () => {
    await pub('/book', { slot_id: paidSlot, child_name: 'Late Payer', parent_name: 'L P', mobile: mobile(), email: `lp-${uniq()}@fam.test` });
    const b = (await bookingOf('Late Payer'))!; expect(b.status).toBe('pending_payment');
    expect((await pub('/book', { slot_id: paidSlot, child_name: 'No Room', parent_name: 'N R', mobile: mobile() })).status).toBe(409);   // full: 1 paid + 1 held
    await exec(`UPDATE demo_bookings SET hold_expires_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE id = $1`, [b.id]);
    const out = await runDemoFunnelOnce(); expect(out.released).toBeGreaterThanOrEqual(1);
    expect((await queryOne(`SELECT status FROM demo_bookings WHERE id = $1`, [b.id]))!.status).toBe('expired');
    expect(rzp.cancelled).toContain(b.provider_link_id);
    // money that arrives late still gets the seat back
    expect((await hook(paidEvent(b.provider_link_id, 'pay_late_1'))).body.data.outcome).toBe('demo_paid');
    expect(await queryOne(`SELECT status, payment_status FROM demo_bookings WHERE id = $1`, [b.id])).toMatchObject({ status: 'booked', payment_status: 'paid' });
  });
  it('a payment whose webhook never came is found by the reconciliation pass', async () => {
    const s = (await admin.post('/api/demo/slots', { title: 'Robot Sunday', starts_at: iso(50 * H), ends_at: iso(52 * H), capacity: 3, price: 299 })).body.data.id;
    await pub('/book', { slot_id: s, child_name: 'Quiet Hook', parent_name: 'Q H', mobile: mobile() });
    const b = (await bookingOf('Quiet Hook'))!;
    rzp.status.set(b.provider_link_id, { status: 'paid', payments: [{ id: 'pay_recon_1', amount: 29900, method: 'card', status: 'captured' }] });
    await exec(`UPDATE demo_bookings SET hold_expires_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE id = $1`, [b.id]);
    const out = await runDemoFunnelOnce(); expect(out.paid).toBe(1);
    expect(await queryOne(`SELECT status, payment_status FROM demo_bookings WHERE id = $1`, [b.id])).toMatchObject({ status: 'booked', payment_status: 'paid' });
    expect((await query(`SELECT 1 FROM payments WHERE provider_payment_id = 'pay_recon_1'`)).length).toBe(1);
  });
  it('staff can release a held seat, which also cancels its payment link', async () => {
    const s = (await admin.post('/api/demo/slots', { title: 'Robot Tuesday', starts_at: iso(58 * H), ends_at: iso(60 * H), capacity: 3, price: 299 })).body.data.id;
    await pub('/book', { slot_id: s, child_name: 'Staff Release', parent_name: 'S R', mobile: mobile() });
    const b = (await bookingOf('Staff Release'))!;
    expect((await admin.post(`/api/demo/bookings/${b.id}/status`, { status: 'cancelled' })).status).toBe(200);
    expect(await queryOne(`SELECT status, payment_status FROM demo_bookings WHERE id = $1`, [b.id])).toMatchObject({ status: 'cancelled', payment_status: 'none' });
    expect(rzp.cancelled).toContain(b.provider_link_id);
  });
  it('the expired-link webhook releases a held seat', async () => {
    const s = (await admin.post('/api/demo/slots', { title: 'Robot Monday', starts_at: iso(54 * H), ends_at: iso(56 * H), capacity: 3, price: 299 })).body.data.id;
    await pub('/book', { slot_id: s, child_name: 'Link Expired', parent_name: 'L E', mobile: mobile() });
    const b = (await bookingOf('Link Expired'))!;
    await hook({ event: 'payment_link.expired', payload: { payment_link: { entity: { id: b.provider_link_id, status: 'expired' } } } });
    expect((await queryOne(`SELECT status FROM demo_bookings WHERE id = $1`, [b.id]))!.status).toBe('expired');
  });
});

describe('the parent\'s self-service link', () => {
  let token = ''; let id = '';
  it('a free booking still confirms at once (Phase 14) and now carries a manage link', async () => {
    mail.sent = [];
    const r = await pub('/book', { slot_id: freeSlot, child_name: 'Diya Free', parent_name: 'D F', mobile: mobile(), email: `df-${uniq()}@fam.test` });
    expect(r.status).toBe(201); expect(r.body.data).toMatchObject({ booked: true, status: 'booked', pay_url: null });
    token = tokenOf(r.body.data.manage_url); id = parseManageToken(token)!; expect(id).toBeTruthy();
    await drain(); expect(mail.sent.find((m) => /is booked/.test(m.subject))).toBeTruthy();
  });
  it('rejects forged or tampered tokens', async () => {
    expect((await man(`${id}.AAAAAAAAAAAAAAAAAAAAAAAA`)).status).toBe(404);
    expect((await man('nonsense')).status).toBe(404);
    expect(manageToken(id)).toBe(token);
  });
  it('shows only this booking, offers same-price slots, and moves it', async () => {
    const m = (await man(token)).body.data;
    expect(m.can_reschedule).toBe(true);
    expect(m.slots.map((s: any) => s.id)).toContain(freeSlot2);
    expect(m.slots.map((s: any) => s.id)).not.toContain(paidSlot);
    expect((await man(token, '/reschedule', { slot_id: paidSlot })).status).toBe(409);       // price differs
    const r = await man(token, '/reschedule', { slot_id: freeSlot2 }); expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await queryOne(`SELECT slot_id, reschedule_count FROM demo_bookings WHERE id = $1`, [id]))).toMatchObject({ slot_id: freeSlot2, reschedule_count: 1 });
  });
  it('gives a calendar file', async () => {
    const r = await man(token, '/calendar.ics'); expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('text/calendar'); expect(r.text).toContain('BEGIN:VEVENT'); expect(r.text).toContain('Free intro');
  });
  it('after attending, the family can ask for the next step: a hot lead and a follow-up', async () => {
    await exec(`UPDATE demo_slots SET starts_at = DATE_SUB(NOW(3), INTERVAL 3 HOUR), ends_at = DATE_SUB(NOW(3), INTERVAL 2 HOUR) WHERE id = $1`, [freeSlot2]);
    expect((await man(token, '/next-step', { call_time: 'evening' })).status).toBe(409);
    expect((await admin.post(`/api/demo/bookings/${id}/status`, { status: 'attended' })).status).toBe(200);
    expect((await queryOne(`SELECT status_changed_at FROM demo_bookings WHERE id = $1`, [id]))!.status_changed_at).toBeTruthy();
    const m = (await man(token)).body.data; expect(m.next_step).toMatchObject({ already_requested: false }); expect(m.booking.status).toBe('attended');
    const r = await man(token, '/next-step', { course_id: w.courseRobotics, call_time: 'evening', note: 'Weekends please' }); expect(r.status, JSON.stringify(r.body)).toBe(200);
    const b = await queryOne(`SELECT learner_id FROM demo_bookings WHERE id = $1`, [id]);
    expect(await queryOne(`SELECT temperature, interested_course_id FROM crm_leads WHERE learner_id = $1`, [b!.learner_id])).toMatchObject({ temperature: 'hot', interested_course_id: w.courseRobotics });
    expect(await queryOne(`SELECT 1 FROM follow_ups WHERE learner_id = $1`, [b!.learner_id])).toBeTruthy();
    expect((await man(token)).body.data.next_step.already_requested).toBe(true);
  });
  it('a parent can cancel a future booking', async () => {
    const r = await pub('/book', { slot_id: freeSlot, child_name: 'Cancel Me', parent_name: 'C M', mobile: mobile() });
    const t = tokenOf(r.body.data.manage_url);
    expect((await man(t, '/cancel', {})).status).toBe(200);
    expect((await bookingOf('Cancel Me'))!.status).toBe('cancelled');
    expect((await man(t, '/cancel', {})).status).toBe(409);
  });
});

describe('website enquiries', () => {
  const m = mobile();
  it('creates a lead with the enquiry time, assigns a counsellor and tells the team', async () => {
    mail.sent = [];
    expect((await pub('/enquire', { child_name: 'Bot', parent_name: 'Bot', mobile: m, website: 'spam' })).status).toBe(201);   // honeypot
    expect(await queryOne(`SELECT 1 FROM learners WHERE full_name = 'Bot' AND org_id = $1`, [w.orgId])).toBeNull();
    expect((await pub('/enquire', { child_name: 'Ishaan Enq', parent_name: 'Ravi E', mobile: '123' })).status).toBe(400);
    const r = await pub('/enquire', { child_name: 'Ishaan Enq', parent_name: 'Ravi E', mobile: m, email: `re-${uniq()}@fam.test`, grade: 6, interest: 'Robotics', source: 'google', campaign: 'search-1' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const l = await queryOne(`SELECT cl.* FROM crm_leads cl JOIN learners l ON l.id = cl.learner_id WHERE l.full_name = 'Ishaan Enq' AND l.org_id = $1`, [w.orgId]);
    expect(l).toMatchObject({ lead_status: 'new', counsellor_user_id: counsellorId }); expect(l!.enquiry_at).toBeTruthy();
    expect(l!.lead_source).toContain('google');
    await drain(); expect(mail.sent.some((x) => x.to === 'team@robo.test' && /New enquiry/.test(x.subject))).toBe(true);
    // the same family again: same child, no duplicate
    await pub('/enquire', { child_name: 'Ishaan Enq', parent_name: 'Ravi E', mobile: m });
    expect((await query(`SELECT 1 FROM learners WHERE full_name = 'Ishaan Enq' AND org_id = $1`, [w.orgId])).length).toBe(1);
  });
  it('is closed for schools that have not opened the page', async () => {
    const os = (await other.admin.get('/api/organizations/current')).body.data.slug;
    expect((await request(app).post(`/api/public/demo/${os}/enquire`).send({ child_name: 'X Y', parent_name: 'X Y', mobile: mobile() })).status).toBe(404);
  });
});

describe('the automatic journey', () => {
  it('sets up the recommended e-mail rules once, for comms managers only', async () => {
    expect((await teacher.post('/api/demo/journey', {})).status).toBe(403);
    const r = await admin.post('/api/demo/journey', {}); expect(r.status).toBe(201); expect(r.body.data.created).toHaveLength(16);
    expect((await admin.get('/api/demo/settings')).body.data.journey).toMatchObject({ total: 8, enabled: 8, whatsapp: 0 });
    const again = await admin.post('/api/demo/journey', {}); expect(again.body.data.created).toHaveLength(0); expect(again.body.data.existing).toHaveLength(16);
    const kinds = (await admin.get('/api/reminders/meta')).body.data.kinds.map((k: any) => k.kind);
    expect(kinds).toEqual(expect.arrayContaining(['demo_booked', 'demo_followup', 'demo_no_show', 'demo_unpaid', 'enquiry_nurture']));
  });
  it('nurtures an enquiry that has not booked, and stops once they do', async () => {
    const rule = await queryOne(`SELECT id FROM reminder_rules WHERE org_id = $1 AND name = 'Demo journey: enquiry day 1'`, [w.orgId]);
    const l = await queryOne(`SELECT cl.learner_id FROM crm_leads cl JOIN learners l ON l.id = cl.learner_id WHERE l.full_name = 'Ishaan Enq' AND l.org_id = $1`, [w.orgId]);
    await exec(`UPDATE crm_leads SET enquiry_at = DATE_SUB(NOW(3), INTERVAL 25 HOUR) WHERE learner_id = $1`, [l!.learner_id]);
    mail.sent = [];
    const r = await runRule(rule!.id, { force: true }); expect(r.queued).toBe(1);
    expect((await runRule(rule!.id, { force: true })).queued).toBe(0);                       // once only
    await drain(); const msg = mail.sent.find((x) => /hands-on demo/.test(x.subject));
    expect(msg).toBeTruthy(); expect(JSON.stringify(msg)).toContain(`/book-demo/${slug}`);
    const day3 = await queryOne(`SELECT id FROM reminder_rules WHERE org_id = $1 AND name = 'Demo journey: enquiry day 3'`, [w.orgId]);
    await exec(`UPDATE crm_leads SET enquiry_at = DATE_SUB(NOW(3), INTERVAL 73 HOUR) WHERE learner_id = $1`, [l!.learner_id]);
    await exec(`INSERT INTO demo_bookings (id, org_id, slot_id, learner_id, booked_via) VALUES (UUID(), $1, $2, $3, 'staff')`, [w.orgId, freeSlot, l!.learner_id]);
    expect((await runRule(day3!.id, { force: true })).candidates).toBe(0);                  // booked: no more nudges
  });
  it('invites unpaid and no-show families to book again, and thanks those who came', async () => {
    const unpaid = await queryOne(`SELECT id FROM reminder_rules WHERE org_id = $1 AND kind = 'demo_unpaid'`, [w.orgId]);
    const fail = (await bookingOf('Link Expired'))!;
    await exec(`UPDATE demo_bookings SET status_changed_at = DATE_SUB(NOW(3), INTERVAL 2 HOUR) WHERE id = $1`, [fail.id]);
    expect((await runRule(unpaid!.id, { dryRun: true })).candidates).toBeGreaterThanOrEqual(1);
    const follow = await queryOne(`SELECT id FROM reminder_rules WHERE org_id = $1 AND kind = 'demo_followup'`, [w.orgId]);
    expect((await runRule(follow!.id, { dryRun: true })).candidates).toBe(1);               // Diya attended
  });
  it('without WhatsApp, the scheduler runs only demo-journey rules (fee and class rules behave as before)', async () => {
    const before = await query(`SELECT id, last_run_at FROM reminder_rules WHERE kind NOT IN ('demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback','demo_enrol_pending','demo_review_ask','course_renewal','weekly_progress','reengage_enquired','reengage_no_show','reengage_attended','reengage_alumni')`);
    const t = await runAllRules(DEMO_KINDS);
    const demoRules = await query(`SELECT r.id FROM reminder_rules r JOIN organizations o ON o.id = r.org_id AND o.status = 'active' WHERE r.enabled = TRUE AND r.kind IN ('demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback','demo_enrol_pending','demo_review_ask','course_renewal','weekly_progress','reengage_enquired','reengage_no_show','reengage_attended','reengage_alumni')`);
    expect(t.rules).toBe(demoRules.length);
    const after = await query(`SELECT id, last_run_at FROM reminder_rules WHERE kind NOT IN ('demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback','demo_enrol_pending','demo_review_ask','course_renewal','weekly_progress','reengage_enquired','reengage_no_show','reengage_attended','reengage_alumni')`);
    expect(after).toEqual(before);                                                          // no other rule was touched
  });
  it('reports funnel numbers', async () => {
    const f = (await admin.get('/api/demo/funnel?days=30')).body.data;
    expect(f.enquiries).toBeGreaterThanOrEqual(1); expect(f.attended).toBe(1); expect(f.unpaid_released).toBeGreaterThanOrEqual(2);
    expect(f.revenue).toBe(299 * 3);
    expect((await other.admin.get('/api/demo/funnel')).body.data).toMatchObject({ bookings: 0, revenue: 0 });
  });
});

describe('the live address (slug "rk": os.robokalam.in/book-demo/rk)', () => {
  it('works with a two-letter school slug, and every link uses the app address + /book-demo/…', async () => {
    const rk = await buildWorld('rk');
    expect((await rk.admin.put('/api/demo/settings', { enabled: true })).status).toBe(200);
    expect((await rk.admin.get('/api/demo/settings')).body.data.public_url).toBe('https://app.test.example/book-demo/rk');
    const s = (await rk.admin.post('/api/demo/slots', { title: 'Build Your First Robot', starts_at: iso(30 * H), ends_at: iso(32 * H), capacity: 5, price: 299 })).body.data.id;
    expect((await request(app).get('/api/public/demo/rk/slots')).body.data.slots).toHaveLength(1);
    const r = await request(app).post('/api/public/demo/rk/book').send({ slot_id: s, child_name: 'Kiko Test', parent_name: 'P T', mobile: mobile() });
    expect(r.status).toBe(201);
    expect(r.body.data.manage_url).toMatch(/^https:\/\/app\.test\.example\/book-demo\/manage\/[0-9a-f-]{36}\.[\w-]{24}$/);
    expect(rzp.links.at(-1)!.callbackUrl).toBe(r.body.data.manage_url);                                       // Razorpay sends parents back to that page
    expect((await request(app).post('/api/public/demo/rk/enquire').send({ child_name: 'Rk Enq', parent_name: 'P E', mobile: mobile() })).status).toBe(201);
    await exec(`UPDATE reminder_rules SET enabled = FALSE WHERE org_id = $1`, [rk.orgId]);
  });
});
