import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, newId, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { setEmailProvider, type EmailMessage, type EmailProvider, type EmailResult } from '../src/modules/email/provider.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { setAiRunner } from '../src/lib/ai.js';
import { runRule } from '../src/modules/reminders/engine.js';
import { leadScore } from '../src/modules/demo/score.js';
import { rsvpOf } from '../src/modules/demo/chat.js';

class FakeMail implements EmailProvider { sent: EmailMessage[] = []; async send(m: EmailMessage): Promise<EmailResult> { this.sent.push(m); return { ok: true, id: 'm' }; } }
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const H = 3600_000;
let w: World, other: World; let admin: ReturnType<typeof client>, t1: ReturnType<typeof client>;
let slug = ''; let slotSoon = ''; let slotLater = '';
const sent: { to: string; m: SessionMessage }[] = [];
const textTo = (digits: string) => sent.filter((x) => x.to === `+91${digits}` && x.m.type === 'text').map((x) => (x.m as any).text as string);
const pub = (path: string, body: object) => request(app).post(`/api/public/demo/${slug}${path}`).send(body);
const wa = (digits: string, text: string, replyId?: string, name?: string) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${digits}`, text, replyId: replyId ?? null, name: name ?? null }]);
const bookFor = async (slot: string, child: string, m: string) => { await pub('/book', { slot_id: slot, child_name: child, parent_name: `${child} Parent`, mobile: m, grade: 5 }); return (await queryOne(`SELECT b.id FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE b.slot_id = $1 AND l.full_name = $2`, [slot, child]))!.id as string; };

beforeAll(async () => {
  setEmailProvider(new FakeMail());
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  t1 = client(await login(w.teachers.t1.email));
  await admin.put('/api/demo/settings', { enabled: true, alert_emails: 'owner@robo.test' });
  slotSoon = (await admin.post('/api/demo/slots', { title: 'Tomorrow robots', starts_at: iso(20 * H), ends_at: iso(21 * H), capacity: 6, host_user_id: w.teachers.t1.id, location: 'Robokalam Lab' })).body.data.id;
  slotLater = (await admin.post('/api/demo/slots', { title: 'Weekend robots', starts_at: iso(100 * H), ends_at: iso(101 * H), capacity: 6, host_user_id: w.teachers.t1.id })).body.data.id;
});
afterAll(async () => {
  setEmailProvider(null); setSessionSender(null); setAiRunner(null);
  await exec(`UPDATE organizations SET demo_wa_bot = FALSE, demo_ai_replies = FALSE WHERE id IN ($1, $2)`, [w.orgId, other.orgId]);
  await exec(`UPDATE reminder_rules SET enabled = FALSE WHERE org_id = $1`, [w.orgId]);
});

describe('tap-to-confirm on WhatsApp', () => {
  it('reads the button texts (and plain replies) as confirm or decline', () => {
    expect(rsvpOf("Yes, we'll be there")).toBe('confirm'); expect(rsvpOf('yes')).toBe('confirm'); expect(rsvpOf('Coming!')).toBe('confirm');
    expect(rsvpOf("Can't make it")).toBe('decline'); expect(rsvpOf('cannot come')).toBe('decline');
    expect(rsvpOf('stop')).toBeNull(); expect(rsvpOf('what time is it?')).toBeNull();
  });
  it('"Yes, we\'ll be there" confirms the next booking, replies with the details, and the trainer sees it', async () => {
    const m = mobile(); const id = await bookFor(slotSoon, 'Confirm Kid', m);
    const r = await wa(m, "Yes, we'll be there", "Yes, we'll be there");
    expect(r.demo).toBe(1);
    expect(await queryOne(`SELECT confirm_via, confirmed_at IS NOT NULL AS c FROM demo_bookings WHERE id = $1`, [id])).toMatchObject({ confirm_via: 'whatsapp', c: 1 });
    expect(textTo(m).at(-1)).toMatch(/Thank you! ✅ We'll see Confirm on .*Robokalam Lab/);
    const roster = (await t1.get(`/api/demo/host/slots/${slotSoon}/roster`)).body.data.children;
    expect(roster.find((k: any) => k.id === id).confirmed).toBe(true);
    await wa(m, 'yes');                                                         // again: still one confirmation, no error
    expect(await queryOne(`SELECT confirm_via FROM demo_bookings WHERE id = $1`, [id])).toMatchObject({ confirm_via: 'whatsapp' });
  });
  it('"Can\'t make it" frees the seat, tells the team, and offers another time without pushing it', async () => {
    const m = mobile(); const id = await bookFor(slotSoon, 'Decline Kid', m);
    await wa(m, "Can't make it", "Can't make it");
    expect((await queryOne(`SELECT status FROM demo_bookings WHERE id = $1`, [id]))!.status).toBe('cancelled');
    expect(textTo(m).at(-1)).toMatch(/freed Decline's seat.*our team will be in touch/);
    expect(await queryOne(`SELECT 1 AS x FROM crm_activities a JOIN demo_bookings b ON b.learner_id = a.learner_id WHERE b.id = $1 AND a.description LIKE '%cancelled the demo%on WhatsApp%'`, [id])).toBeTruthy();
  });
  it('a "yes" from a number without a booking coming up is left to the counsellor', async () => {
    const m = mobile(); const r = await wa(m, 'yes');
    expect(r.demo).toBe(0); expect(textTo(m)).toHaveLength(0);
  });
  it('the booking page can confirm too, and moving the time stays possible', async () => {
    const m = mobile(); const id = await bookFor(slotSoon, 'Page Kid', m);
    const token = (await queryOne(`SELECT id FROM demo_bookings WHERE id = $1`, [id]))!.id;
    const { manageToken } = await import('../src/modules/demo/funnel.js');
    const base = `/api/public/demo/manage/${manageToken(token)}`;
    expect((await request(app).get(base)).body.data.booking.confirmed).toBe(false);
    expect((await request(app).post(`${base}/confirm`).send({})).status).toBe(200);
    const d = (await request(app).get(base)).body.data;
    expect(d.booking.confirmed).toBe(true); expect(d.can_reschedule).toBe(true);
  });
});

describe('booking inside WhatsApp', () => {
  it('is off until switched on, and only staff with comms:manage can switch it on', async () => {
    const m = mobile(); expect((await wa(m, 'Hi')).demo).toBe(0);
    expect((await t1.put('/api/demo/assistant-settings', { wa_bot: true })).status).toBe(403);
    expect((await admin.put('/api/demo/assistant-settings', { wa_bot: true })).status).toBe(200);
    expect((await admin.get('/api/demo/assistant-settings')).body.data).toMatchObject({ wa_bot: true, replies_possible: true });
  });
  it('Hi → list of sessions → child → grade → booked, through the same checks as the booking page', async () => {
    const m = mobile();
    await wa(m, 'Hi', undefined, 'Meena Rao');
    const list = sent.filter((x) => x.to === `+91${m}` && x.m.type === 'list').at(-1)!.m as any;
    expect(list.rows.map((r: any) => r.id)).toEqual(expect.arrayContaining([`bk:${slotSoon}`, `bk:${slotLater}`]));
    await wa(m, list.rows.find((r: any) => r.id === `bk:${slotLater}`).title, `bk:${slotLater}`, 'Meena Rao');
    expect(textTo(m).at(-1)).toMatch(/What is your child's name\?/);
    await wa(m, '12345');                                                       // not a name: asked again
    expect(textTo(m).at(-1)).toMatch(/just your child's name/);
    await wa(m, 'Riya Rao');
    expect(textTo(m).at(-1)).toMatch(/Which grade is Riya in\?/);
    await wa(m, 'fifteen');
    expect(textTo(m).at(-1)).toMatch(/number from 1 to 12/);
    await wa(m, 'Grade 4');
    expect(textTo(m).at(-1)).toMatch(/Booked! ✅ Riya's seat for Weekend robots .*book-demo\/manage\//);
    const b = await queryOne(`SELECT b.status, b.source, b.grade, pa.full_name AS parent FROM demo_bookings b JOIN learners l ON l.id = b.learner_id JOIN learner_parents lp ON lp.learner_id = l.id JOIN parents pa ON pa.id = lp.parent_id WHERE b.slot_id = $1 AND l.full_name = 'Riya Rao'`, [slotLater]);
    expect(b).toMatchObject({ status: 'booked', source: 'whatsapp', grade: 4, parent: 'Meena Rao' });
  });
  it('a family with a seat coming up gets their booking back on "Hi", and the times on "Book"; both show in Replies', async () => {
    const m = mobile(); await bookFor(slotLater, 'Has Seat', m);
    expect((await wa(m, 'Hi')).demo).toBe(1);
    expect(textTo(m).at(-1)).toMatch(/Has is booked for Weekend robots .*book-demo\/manage\/.*reply "Book"/s);
    await wa(m, 'Book');
    expect(sent.filter((x) => x.to === `+91${m}` && x.m.type === 'list')).toHaveLength(1);
    const log = (await admin.get('/api/whatsapp/replies')).body.data ?? [];
    expect(log.filter((r: any) => r.phone.endsWith(m.slice(-4)) && r.outcome === 'assistant').map((r: any) => r.body).sort()).toEqual(['Book', 'Hi']);
  });
  it('"exit" in the middle stops without booking anything', async () => {
    const m = mobile(); await wa(m, 'Book'); await wa(m, 'x', `bk:${slotLater}`); await wa(m, 'exit');
    expect(textTo(m).at(-1)).toMatch(/nothing was booked/);
  });
});

describe('AI counsellor', () => {
  it('cannot be switched on without an AI key', async () => {
    setAiRunner(null);
    const r = await admin.put('/api/demo/assistant-settings', { ai_replies: true });
    if (!process.env.ANTHROPIC_API_KEY) expect(r.status).toBe(409);
  });
  it('answers a parent\'s question from the team\'s facts, and hands over to a person when it should', async () => {
    const prompts: string[] = [];
    setAiRunner((async (req: any) => { prompts.push(`${req.system}\n${req.user}`); return /refund/i.test(req.user) ? { reply: 'A counsellor will call you soon.', handoff: true } : { reply: 'The workshop is ₹299 and lasts 90 minutes.', handoff: false }; }) as any);
    expect((await admin.put('/api/demo/assistant-settings', { ai_replies: true, ai_facts: 'Workshop fee ₹299, 90 minutes. Centre in Hanamkonda.' })).status).toBe(200);
    const m = mobile();
    await wa(m, 'How much is the workshop?');
    expect(textTo(m).at(-1)).toBe('The workshop is ₹299 and lasts 90 minutes.');
    expect(prompts.at(-1)).toContain('Workshop fee ₹299'); expect(prompts.at(-1)).toContain('<parent_message>How much is the workshop?</parent_message>');
    expect(prompts.at(-1)).toContain('Weekend robots');                          // open sessions are part of the facts
    await wa(m, 'I want a refund');
    expect(textTo(m).at(-1)).toBe('A counsellor will call you soon.');
  });
  it('drafts a personal follow-up for a family from the trainer\'s notes, for counsellors only', async () => {
    const m = mobile(); const id = await bookFor(slotSoon, 'Draft Kid', m);
    await exec(`UPDATE demo_bookings SET status = 'attended', trainer_interests = 'robotics,coding', trainer_note = 'Built a line follower', feedback_score = 10, recommended_course_id = $2 WHERE id = $1`, [id, w.courseRobotics]);
    let seen = '';
    setAiRunner((async (req: any) => { seen = req.user; return { message: 'Hi! Draft loved the line follower. Robotics Level 1 fits well.' }; }) as any);
    const r = await admin.post(`/api/demo/bookings/${id}/ai-draft`, {});
    expect(r.status).toBe(200); expect(r.body.data.message).toMatch(/line follower/); expect(r.body.data.wa_url).toMatch(/^https:\/\/wa\.me\/91\d{10}\?text=/);
    expect(seen).toContain('Built a line follower'); expect(seen).toContain('robots, coding'); expect(seen).toContain('10/10');
    expect((await t1.post(`/api/demo/bookings/${id}/ai-draft`, {})).status).toBe(403);
    expect((await other.admin.post(`/api/demo/bookings/${id}/ai-draft`, {})).status).toBe(404);
  });
});

describe('lead scoring', () => {
  it('scores signals that predict enrolment, with reasons', () => {
    const hot = leadScore({ source: 'referral', grade: 5, booking_status: 'attended', payment_status: 'paid', feedback_score: 10, asked_next_step: true });
    expect(hot.hot).toBe(true); expect(hot.score).toBe(100); expect(hot.signals.join(' ')).toMatch(/referred.*attended/);
    const cold = leadScore({ grade: 12, booking_status: 'no_show', temperature: 'cold' });
    expect(cold.hot).toBe(false); expect(cold.score).toBeLessThan(20);
  });
  it('the call queue carries the score', async () => {
    const q = (await admin.get('/api/demo/queue')).body.data;
    expect(q.length).toBeGreaterThan(0); expect(typeof q[0].lead_score).toBe('number'); expect(Array.isArray(q[0].signals)).toBe(true);
  });
});

describe('trainer and branch performance', () => {
  it('reports attendance, ratings, enrolments and coaching flags per trainer, for this organization only', async () => {
    const past = (await admin.post('/api/demo/slots', { title: 'Past robots', starts_at: iso(30 * H), ends_at: iso(31 * H), capacity: 6, host_user_id: w.teachers.t1.id, branch_id: w.branchA })).body.data.id;
    const a = await bookFor(past, 'Perf One', mobile()); const b = await bookFor(past, 'Perf Two', mobile());
    await exec(`UPDATE demo_slots SET starts_at = DATE_SUB(NOW(3), INTERVAL 2 DAY), ends_at = DATE_SUB(NOW(3), INTERVAL 47 HOUR) WHERE id = $1`, [past]);
    await exec(`UPDATE demo_bookings SET status = 'attended', feedback_score = 10 WHERE id = $1`, [a]);
    await exec(`UPDATE demo_bookings SET status = 'no_show' WHERE id = $1`, [b]);
    const p = (await admin.get('/api/demo/performance?days=30')).body.data;
    const t = p.trainers.find((x: any) => x.id === w.teachers.t1.id);
    expect(t).toMatchObject({ sessions: 1, seats: 2, attended: 1, no_show: 1, attendance_rate: 50, rated: 1, nps: 100 });
    expect(p.branches.find((x: any) => x.id === w.branchA)).toMatchObject({ sessions: 1, attended: 1 });
    expect(p.best_times).toHaveLength(0);                                       // fewer than 3 seats in any time slot so far
    expect((await other.admin.get('/api/demo/performance')).body.data.trainers).toHaveLength(0);
    expect((await t1.get('/api/demo/performance')).status).toBe(403);
  });
});

describe('finish-enrolling nudge', () => {
  it('reminds a family who started enrolling but did not pay, once, with the payment link', async () => {
    await pub('/book', { slot_id: slotSoon, child_name: 'Enrol Kid', parent_name: 'Enrol Parent', mobile: mobile(), email: `enrol-${uniq()}@test.dev` });
    const id = (await queryOne(`SELECT b.id FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE b.slot_id = $1 AND l.full_name = 'Enrol Kid'`, [slotSoon]))!.id;
    const learner = (await queryOne(`SELECT learner_id FROM demo_bookings WHERE id = $1`, [id]))!.learner_id;
    const e = newId();
    await exec(`INSERT INTO demo_enrolments (id, org_id, learner_id, booking_id, batch_id, fee_plan_id, first_paise, amount_paise, status, pay_url, created_at) VALUES ($1,$2,$3,$4,$5,$6,500000,500000,'pending','https://rzp.io/l/enrol-test', DATE_SUB(NOW(3), INTERVAL 4 HOUR))`,
      [e, w.orgId, learner, id, w.batches.roboA, newId()]);
    await admin.post('/api/demo/journey', {});
    const rule = (await queryOne(`SELECT id FROM reminder_rules WHERE org_id = $1 AND name = 'Demo journey: finish enrolling'`, [w.orgId]))!.id;
    const run = await runRule(rule, { dryRun: true });
    const s = run.sample.find((x) => x.learner === 'Enrol Kid');
    expect(s?.params[0]).toMatch(/^Enrol's seat in .+ is waiting$/);
    expect(run.candidates).toBe(1);
    await exec(`UPDATE demo_enrolments SET status = 'enrolled' WHERE id = $1`, [e]);
    expect((await runRule(rule, { dryRun: true })).candidates).toBe(0);
  });
});

describe('WhatsApp journey templates', () => {
  it('offers the tap-to-confirm reminder with its buttons and the enrolment nudge', async () => {
    const g = (await admin.get('/api/demo/whatsapp-journey')).body.data.messages;
    expect(g.find((m: any) => m.key === 'day_before')).toMatchObject({ template: 'demo_reminder_confirm', buttons: ["Yes, we'll be there", "Can't make it"] });
    expect(g.find((m: any) => m.key === 'enrol')).toMatchObject({ template: 'demo_enrol_reminder' });
    expect(g.find((m: any) => m.key === 'booked').body).not.toMatch(/change or cancel/i);
  });
});
