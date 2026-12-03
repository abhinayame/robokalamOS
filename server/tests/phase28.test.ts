import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { setEmailProvider, type EmailMessage, type EmailProvider, type EmailResult } from '../src/modules/email/provider.js';
import { runEmailWorkerOnce } from '../src/modules/email/outbox.js';
import { runRule } from '../src/modules/reminders/engine.js';
import { sendHostDigests } from '../src/modules/demo/desk.js';

class FakeMail implements EmailProvider { sent: EmailMessage[] = []; async send(m: EmailMessage): Promise<EmailResult> { this.sent.push(m); return { ok: true, id: 'm' }; } }
const mail = new FakeMail();
const drain = async () => { for (let i = 0; i < 6; i++) if (!(await runEmailWorkerOnce({ provider: mail, limit: 200 })).claimed) break; };
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const H = 3600_000;
let w: World, other: World; let admin: ReturnType<typeof client>, t1: ReturnType<typeof client>, t2: ReturnType<typeof client>;
let slug = ''; let mySlot = ''; let booking = '';
const pub = (path: string, body: object) => request(app).post(`/api/public/demo/${slug}${path}`).send(body);

beforeAll(async () => {
  setEmailProvider(mail);
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  t1 = client(await login(w.teachers.t1.email)); t2 = client(await login(w.teachers.t2.email));
  await admin.put('/api/demo/settings', { enabled: true, alert_emails: 'owner@robo.test' });
  mySlot = (await admin.post('/api/demo/slots', { title: 'Robot day', starts_at: iso(30 * H), ends_at: iso(31 * H), capacity: 5, host_user_id: w.teachers.t1.id, course_id: w.courseRobotics })).body.data.id;
  await pub('/book', { slot_id: mySlot, child_name: 'Desk Kid', parent_name: 'Desk Parent', mobile: mobile(), grade: 5 });
  booking = (await queryOne(`SELECT id FROM demo_bookings WHERE slot_id = $1`, [mySlot]))!.id;
});
afterAll(async () => { setEmailProvider(null); await exec(`UPDATE reminder_rules SET enabled = FALSE WHERE org_id = $1`, [w.orgId]); await exec(`UPDATE demo_availability SET active = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('the teacher\'s demo desk', () => {
  it('a teacher sees their own sessions with first names only, and nobody else\'s', async () => {
    const s = (await t1.get('/api/demo/host/sessions')).body.data.sessions;
    const mine = s.find((x: any) => x.id === mySlot); expect(mine).toMatchObject({ booked: 1 }); expect(mine.children).toEqual([{ first_name: 'Desk', grade: 5, status: 'booked' }]);
    expect((await t2.get('/api/demo/host/sessions')).body.data.sessions.some((x: any) => x.id === mySlot)).toBe(false);
    const r = (await t1.get(`/api/demo/host/slots/${mySlot}/roster`)).body.data; expect(r.children[0]).toMatchObject({ full_name: 'Desk Kid', parent_mobile: null }); expect(r.can_manage).toBe(true);
    expect((await t2.get(`/api/demo/host/slots/${mySlot}/roster`)).status).toBe(404);
    expect((await other.admin.get(`/api/demo/host/slots/${mySlot}/roster`)).status).toBe(404);
    await admin.put('/api/demo/desk-settings', { share_phone_with_host: true });
    expect((await t1.get(`/api/demo/host/slots/${mySlot}/roster`)).body.data.children[0].parent_mobile).toMatch(/^\+?91?\d{10}$/);
    await admin.put('/api/demo/desk-settings', { share_phone_with_host: false });
  });
  it('the teacher marks attendance and saves notes for their own session only', async () => {
    expect((await t1.post(`/api/demo/host/bookings/${booking}/status`, { status: 'cancelled' })).status).toBe(400);    // teachers do not cancel
    expect((await t2.post(`/api/demo/host/bookings/${booking}/status`, { status: 'attended' })).status).toBe(404);
    await exec(`UPDATE demo_slots SET starts_at = DATE_SUB(NOW(3), INTERVAL 1 HOUR), ends_at = DATE_ADD(NOW(3), INTERVAL 10 MINUTE) WHERE id = $1`, [mySlot]);
    expect((await t1.post(`/api/demo/host/bookings/${booking}/status`, { status: 'attended' })).status).toBe(200);
    expect((await t1.put(`/api/demo/host/bookings/${booking}/plan`, { interests: ['robotics'], note: 'Great builder', recommended_course_id: w.courseRobotics })).status).toBe(200);
    expect(await queryOne(`SELECT status, trainer_note FROM demo_bookings WHERE id = $1`, [booking])).toMatchObject({ status: 'attended', trainer_note: 'Great builder' });
    expect((await t1.get('/api/demo/slots')).status).toBe(403);                                                    // the CRM stays closed
  });
});

describe('demo sessions in the teacher\'s calendar', () => {
  it('booked sessions appear in the teacher\'s personal calendar feed', async () => {
    const s2 = (await admin.post('/api/demo/slots', { title: 'Calendar robot', starts_at: iso(50 * H), ends_at: iso(51 * H), capacity: 5, host_user_id: w.teachers.t1.id })).body.data.id;
    await admin.post('/api/demo/slots', { title: 'Empty one', starts_at: iso(52 * H), ends_at: iso(53 * H), capacity: 5, host_user_id: w.teachers.t1.id });
    await pub('/book', { slot_id: s2, child_name: 'Cal Kid', parent_name: 'Cal Parent', mobile: mobile() });
    const url = (await t1.post('/api/calendar/me/regenerate')).body.data.url as string;
    const feed = await request(app).get(url.replace(/^https?:\/\/[^/]+/, ''));
    expect(feed.status).toBe(200); expect(feed.text).toContain('Demo: Calendar robot (1 child)'); expect(feed.text).not.toContain('Empty one');
  });
});

describe('demo hours never clash with the teacher\'s classes', () => {
  it('the generator skips times when the teacher teaches a class, and capacity lists clashes', async () => {
    await admin.post(`/api/batches/${w.batches.roboB}/teachers`, { teacher_id: w.teachers.t2.id, role: 'lead' });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 3 * 86_400_000));
    const { zonedToUtc } = await import('../src/modules/demo/avail.js');
    const start = zonedToUtc(day, '11:00', 'Asia/Kolkata');
    const me = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail]))!.id;
    await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Robotics class',$4,$5,'scheduled',$6)`, [newId(), w.orgId, w.batches.roboB, start, new Date(start.getTime() + H), me]);
    const r = await t2.post('/api/demo/availability', { days: [new Date(`${day}T12:00:00Z`).getUTCDay()], start_time: '10:00', end_time: '13:00', slot_minutes: 60, horizon_days: 4 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const times = (await query(`SELECT starts_at FROM demo_slots WHERE availability_id = $1`, [r.body.data.id])).map((x) => new Date(x.starts_at).getTime());
    expect(times).not.toContain(start.getTime()); expect(times).toContain(start.getTime() - H); expect(times).toContain(start.getTime() + H);
    // a hand-made slot that clashes is reported
    await admin.post('/api/demo/slots', { title: 'Clashing demo', starts_at: start.toISOString(), ends_at: new Date(start.getTime() + H).toISOString(), capacity: 5, host_user_id: w.teachers.t2.id });
    const cap = (await admin.get('/api/demo/capacity')).body.data;
    expect(cap.clashes.some((c: any) => c.title === 'Clashing demo')).toBe(true);
    expect(cap.empty_soon).toBeDefined(); expect(cap.busy).toBeDefined();
  });
});

describe('owner summary and trainer digests', () => {
  it('previews and sends the weekly summary to the team inbox', async () => {
    const s = (await admin.get('/api/demo/weekly-summary')).body.data;
    expect(s).toMatchObject({ booked: 2 }); expect(s.next_week).toBeDefined();
    expect((await t1.post('/api/demo/weekly-summary/send')).status).toBe(403);
    expect((await admin.post('/api/demo/weekly-summary/send')).body.data.sent).toBe(1);
    // read the queued e-mail itself: other test files drain the shared outbox with their own fake mailbox
    const m = await queryOne(`SELECT subject, body_text FROM email_outbox WHERE org_id = $1 AND to_email = 'owner@robo.test' AND subject LIKE '%demo week%' ORDER BY created_at DESC LIMIT 1`, [w.orgId]);
    expect(m?.subject).toContain('demo week'); expect(m?.body_text).toContain('seats booked');
  });
  it('e-mails each trainer the evening before about sessions with children', async () => {
    const s3 = (await admin.post('/api/demo/slots', { title: 'Tomorrow robot', starts_at: iso(26 * H), ends_at: iso(27 * H), capacity: 5, host_user_id: w.teachers.t1.id })).body.data.id;
    await pub('/book', { slot_id: s3, child_name: 'Digest Kid', parent_name: 'Digest Parent', mobile: mobile() });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 26 * H));
    mail.sent = []; expect(await sendHostDigests(w.orgId, day)).toBeGreaterThanOrEqual(1);
    await drain(); const m = mail.sent.find((x) => x.to === w.teachers.t1.email); expect(m?.subject).toMatch(/Tomorrow: \d demo session/); expect(m?.text).toContain('Tomorrow robot');
    expect(await sendHostDigests(w.orgId, day)).toBeGreaterThanOrEqual(1); await drain();
    expect(mail.sent.filter((x) => x.to === w.teachers.t1.email)).toHaveLength(1);                                // once per day
  });
});

describe('WhatsApp journey', () => {
  it('one call registers the AiSensy templates and the reminder rules, with a map link in the 2-hour reminder', async () => {
    expect((await t1.post('/api/demo/whatsapp-journey', { items: [{ key: 'two_hours', campaign: 'x' }] })).status).toBe(403);
    const r = await admin.post('/api/demo/whatsapp-journey', { items: [{ key: 'booked', campaign: 'demo_booked_v1' }, { key: 'two_hours', campaign: 'demo_reminder_2h_v1' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200); expect(r.body.data.set_up).toHaveLength(2);
    const g = (await admin.get('/api/demo/whatsapp-journey')).body.data.messages;
    for (const m of g) {   // Meta-ready: a valid template name, numbered variables matching the tokens, and never ending on a variable
      expect(m.template).toMatch(/^[a-z0-9_]+$/);
      expect(m.body.match(/\{\{\d+\}\}/g)).toHaveLength(m.variables.length);
      expect(m.body.trim()).not.toMatch(/\}\}\W*$/);
    }
    expect(g.find((m: any) => m.key === 'two_hours')).toMatchObject({ set_up: true, campaign: 'demo_reminder_2h_v1' }); expect(g.find((m: any) => m.key === 'thanks').set_up).toBe(false);
    const rule = await queryOne(`SELECT r.id, r.channel, r.offset_value, t.variable_names FROM reminder_rules r JOIN whatsapp_templates t ON t.id = r.template_id WHERE r.org_id = $1 AND r.name = 'Demo WhatsApp: Reminder 2 hours before (with map)'`, [w.orgId]);
    expect(rule).toMatchObject({ channel: 'whatsapp', offset_value: 2 });
    const s4 = (await admin.post('/api/demo/slots', { title: 'Soon robot', starts_at: iso(1.5 * H), ends_at: iso(2.5 * H), capacity: 5, location: 'Robokalam Lab, Hanamkonda' })).body.data.id;
    await pub('/book', { slot_id: s4, child_name: 'Map Kid', parent_name: 'Map Parent', mobile: mobile() });
    const run = await runRule(rule!.id, { dryRun: true });
    const sample = run.sample.find((x) => x.learner === 'Map Kid');
    expect(sample?.params[3]).toBe('https://maps.google.com/?q=Robokalam%20Lab%2C%20Hanamkonda');
    await admin.post('/api/demo/whatsapp-journey', { items: [{ key: 'two_hours', campaign: 'demo_reminder_2h_v2' }] });   // again: updated, not doubled
    expect((await query(`SELECT 1 FROM reminder_rules WHERE org_id = $1 AND name = 'Demo WhatsApp: Reminder 2 hours before (with map)'`, [w.orgId])).length).toBe(1);
  });
});

void uniq;
