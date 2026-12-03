import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { setEmailProvider, type EmailMessage, type EmailProvider, type EmailResult } from '../src/modules/email/provider.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { definitionSchema, run } from '../src/modules/bots/engine.js';
import { TEMPLATES } from '../src/modules/bots/templates.js';

class FakeMail implements EmailProvider { sent: EmailMessage[] = []; async send(m: EmailMessage): Promise<EmailResult> { this.sent.push(m); return { ok: true, id: 'm' }; } }
let w: World, other: World; let admin: ReturnType<typeof client>, t1: ReturnType<typeof client>; let slug = '';
const sent: { to: string; m: SessionMessage }[] = [];
const last = (digits: string) => sent.filter((x) => x.to === `+91${digits}`).at(-1)?.m as any;
const wa = (digits: string, text: string, replyId?: string) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${digits}`, text, replyId: replyId ?? null, name: 'Kavya Rao' }]);
/** A number this school already knows (so the test never depends on other schools in the shared test database). */
const known = async () => { const m = mobile(); await request(app).post(`/api/public/demo/${slug}/enquire`).send({ child_name: `Known ${uniq()}`, parent_name: 'Kavya Rao', mobile: m }); return m; };
const fromTemplate = async (key: string) => (await admin.post('/api/bots/flows', { template_key: key })).body.data.id as string;
const flow = async (id: string) => (await admin.get(`/api/bots/flows/${id}`)).body.data;

beforeAll(async () => {
  setEmailProvider(new FakeMail());
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  t1 = client(await login(w.teachers.t1.email));
  await admin.put('/api/demo/settings', { enabled: true, alert_emails: 'owner@robo.test' });
});
afterAll(async () => { setEmailProvider(null); setSessionSender(null); await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('the bot engine', () => {
  it('every template is a valid bot', () => { for (const t of TEMPLATES) expect(definitionSchema.safeParse(t.definition).success, t.key).toBe(true); });
  it('walks menus by button, by text and by number, asks again on a wrong answer, and hands over when stuck', () => {
    const def = TEMPLATES.find((t) => t.key === 'welcome_menu')!.definition;
    let r = run(def, null, { text: 'hi' }, { name: 'Kavya', org: 'Robokalam' });
    expect(r.out[0]).toMatchObject({ type: 'buttons', body: expect.stringContaining('Hi Kavya! 👋 Welcome to Robokalam'), buttons: [{ id: 'opt:welcome:0', title: 'Book a workshop' }, { title: 'Courses & fees' }, { title: 'Talk to us' }] });
    r = run(def, r.state, { text: 'Courses & fees', replyId: 'opt:welcome:1' });
    expect(r.out[0]).toMatchObject({ type: 'list', rows: expect.arrayContaining([{ id: 'opt:courses:2', title: 'Fees' }]) });
    r = run(def, r.state, { text: '3' });                                                      // "3" = the third option
    expect(r.out[0]).toMatchObject({ type: 'text', text: expect.stringContaining('₹299') }); expect(r.out[1]).toMatchObject({ type: 'buttons', body: 'Anything else?' });
    const again = run(def, r.state, { text: 'banana' });
    expect(again.out[0]).toMatchObject({ text: 'Please tap one of the options.' }); expect(again.state).toMatchObject({ step: 'more', tries: 1 });
    const stuck = run(def, { ...again.state!, tries: 2 }, { text: 'banana' });
    expect(stuck.actions).toEqual([expect.objectContaining({ action: 'handoff' })]); expect(stuck.state).toBeNull();
    const book = run(def, r.state, { text: 'Book a workshop' });
    expect(book.actions[0]!.action).toBe('booking'); expect(book.state).toBeNull();
  });
  it('questions check the answer and save it for later messages', () => {
    const def = TEMPLATES.find((t) => t.key === 'course_enquiry')!.definition;
    let r = run(def, null, { text: 'admission' });
    expect(r.out.map((o: any) => o.text)).toEqual(['Happy to help! I will ask 4 quick questions so the right counsellor can call you.', "What is your child's name?"]);
    r = run(def, r.state, { text: '12345' }); expect(r.out[0]).toMatchObject({ text: 'Please type just the name (letters only).' });
    r = run(def, r.state, { text: 'Aarav' }); expect(r.out[0]).toMatchObject({ text: 'Which grade is Aarav in? (1 to 12)' });
    r = run(def, r.state, { text: 'class 5' }); r = run(def, r.state, { text: 'Robotics' }); r = run(def, r.state, { text: 'Evening' });
    expect(r.actions[0]).toMatchObject({ action: 'enquiry', vars: { child_name: 'Aarav', grade: '5', interest_choice: 'Robotics', time_choice: 'Evening' } });
    expect(r.resume).toBe('now'); expect(r.state).toMatchObject({ step: 'thanks', enter: true });     // the enquiry is saved first, then the thank-you
    r = run(def, r.state, { text: '' });
    expect(r.out.at(-1)).toMatchObject({ text: expect.stringContaining('call you in the Evening about Robotics for Aarav') });
  });
  it('keeps where each step sits on the canvas', () => {
    const d = definitionSchema.parse({ steps: [{ id: 'a', type: 'message', text: 'x', next: null, pos: { x: 120, y: -40 } }] });
    expect(d.steps[0]!.pos).toEqual({ x: 120, y: -40 });
  });
  it('rejects broken bots: missing steps, too many buttons', () => {
    expect(definitionSchema.safeParse({ steps: [{ id: 'a', type: 'message', text: 'x', next: 'nope' }] }).success).toBe(false);
    expect(definitionSchema.safeParse({ steps: [{ id: 'a', type: 'buttons', text: 'x', options: [1, 2, 3, 4].map((n) => ({ label: `B${n}`, next: null })) }] }).success).toBe(false);
  });
});

describe('building bots', () => {
  it('copies templates switched off, will not switch one on while it still says [Edit: …], and only comms managers build', async () => {
    const id = await fromTemplate('welcome_menu');
    expect(await flow(id)).toMatchObject({ active: false, template_key: 'welcome_menu', trigger_type: 'keyword' });
    expect((await admin.post(`/api/bots/flows/${id}/active`, { active: true })).status).toBe(409);
    const f = await flow(id);
    const def = JSON.parse(JSON.stringify(f.definition).replace(/\[Edit:[^\]]*\]/g, 'Details here.'));
    expect((await admin.put(`/api/bots/flows/${id}`, { ...f, definition: def, active: true })).status).toBe(200);
    expect((await flow(id)).active).toBe(true);
    const bad = await admin.put(`/api/bots/flows/${id}`, { ...f, definition: { steps: [{ id: 'x', type: 'message', text: 'hi', next: 'missing' }] } });
    expect(bad.status).toBe(400);
    expect((await t1.get('/api/bots/flows')).status).toBe(403);
    expect((await other.admin.get(`/api/bots/flows/${id}`)).status).toBe(404);
    const sim = await admin.post('/api/bots/simulate', { definition: def, state: null, input: { text: 'hi' } });
    expect(sim.body.data.out[0].type).toBe('buttons');
  });
});

describe('bots on WhatsApp', () => {
  it('the course-enquiry bot asks its questions and saves the enquiry in the CRM', async () => {
    const id = await fromTemplate('course_enquiry'); await admin.post(`/api/bots/flows/${id}/active`, { active: true });
    const m = await known();
    await wa(m, 'I want admission for my son');
    expect(last(m)).toMatchObject({ type: 'text', text: "What is your child's name?" });
    await wa(m, 'Ishaan Rao'); await wa(m, '7');
    expect(last(m)).toMatchObject({ type: 'list' });
    await wa(m, 'Coding', 'opt:interest:1');
    expect(last(m)).toMatchObject({ type: 'buttons' });
    await wa(m, 'Morning', 'opt:time:0');
    expect(last(m).text).toMatch(/call you in the Morning about Coding for Ishaan Rao/);
    const lead = await queryOne(`SELECT cl.lead_source, l.full_name FROM crm_leads cl JOIN learners l ON l.id = cl.learner_id WHERE l.org_id = $1 AND l.full_name = 'Ishaan Rao'`, [w.orgId]);
    expect(lead?.lead_source).toMatch(/WhatsApp bot/);
    expect(Number((await flow(id)).runs)).toBe(1);
  });
  it('"talk to a person" hands over: the bots go quiet for that number and the chat shows in the inbox', async () => {
    const id = await fromTemplate('talk_to_human'); await admin.post(`/api/bots/flows/${id}/active`, { active: true });
    const m = await known();
    await wa(m, 'can I talk to someone please');
    expect(last(m).text).toMatch(/A counsellor will message you here shortly/);
    const before = sent.length; await wa(m, 'admission');                                     // paused: no bot answers
    expect(sent.length).toBe(before);
    const box = (await admin.get('/api/bots/inbox')).body.data.find((c: any) => c.phone === `+91${m}`);
    expect(box).toMatchObject({ paused: true, open: true }); expect(box.unread).toBeGreaterThanOrEqual(2);
    const th = (await admin.get(`/api/bots/inbox/${encodeURIComponent(`+91${m}`)}`)).body.data;
    expect(th.messages.map((x: any) => x.direction)).toEqual(['in', 'out', 'in']);
    expect((await admin.post(`/api/bots/inbox/${encodeURIComponent(`+91${m}`)}/reply`, { text: 'Hi Kavya, this is Priya from Robokalam.' })).status).toBe(200);
    expect(last(m)).toMatchObject({ type: 'text', text: 'Hi Kavya, this is Priya from Robokalam.' });
    expect((await t1.post(`/api/bots/inbox/${encodeURIComponent(`+91${m}`)}/reply`, { text: 'x' })).status).toBe(403);
    await admin.post(`/api/bots/inbox/${encodeURIComponent(`+91${m}`)}/pause`, { hours: 0 });
    await wa(m, 'admission'); expect(last(m).text).toBe("What is your child's name?");          // bots are back
    expect((await other.admin.get('/api/bots/inbox')).body.data.some((c: any) => c.phone === `+91${m}`)).toBe(false);
  });
  it('the fallback bot answers what no other bot understands; STOP still opts out', async () => {
    const id = await fromTemplate('fallback'); await admin.post(`/api/bots/flows/${id}/active`, { active: true });
    const m = await known();
    await wa(m, 'qwerty zzz');
    expect(last(m)).toMatchObject({ type: 'buttons', body: expect.stringContaining("didn't quite get that") });
    const before = sent.length; await wa(m, 'STOP');
    expect(sent.length).toBe(before);
    expect(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [w.orgId, `+91${m}`])).toBeTruthy();
  });
  it('a "Book a workshop" step hands over to the workshop booking', async () => {
    await admin.post('/api/demo/slots', { title: 'Bot robots', starts_at: new Date(Date.now() + 72 * 3600_000).toISOString(), ends_at: new Date(Date.now() + 73 * 3600_000).toISOString(), capacity: 5 });
    const id = (await admin.post('/api/bots/flows', { name: 'Book bot', trigger_type: 'keyword', keywords: ['robot'], definition: { steps: [{ id: 'b', type: 'action', action: 'booking', next: null }] } })).body.data.id;
    await admin.post(`/api/bots/flows/${id}/active`, { active: true });
    const m = await known(); await wa(m, 'robot');
    expect(last(m)).toMatchObject({ type: 'list', rows: expect.arrayContaining([expect.objectContaining({ id: expect.stringMatching(/^bk:/) })]) });
    const flows = await query(`SELECT COUNT(*) AS n FROM wa_flows WHERE org_id = $1 AND active = TRUE`, [w.orgId]);
    expect(Number(flows[0]!.n)).toBeGreaterThanOrEqual(4);
  });
});
