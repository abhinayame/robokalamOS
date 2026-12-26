import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, newLearner, uniq, type World } from './helpers.js';
import { setEmailProvider, type EmailMessage, type EmailProvider, type EmailResult } from '../src/modules/email/provider.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setProvider, setSessionSender, type SendInput, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { definitionSchema, run } from '../src/modules/bots/engine.js';
import { parseSocial, setMessengerSender } from '../src/modules/bots/messenger.js';
import { handleSocial, runBotWaitsOnce } from '../src/modules/bots/runtime.js';

class FakeMail implements EmailProvider { sent: EmailMessage[] = []; async send(m: EmailMessage): Promise<EmailResult> { this.sent.push(m); return { ok: true, id: 'm' }; } }
let w: World, other: World; let admin: ReturnType<typeof client>, t1: ReturnType<typeof client>; let slug = '';
const sent: { to: string; m: SessionMessage }[] = []; const social: { to: string; m: SessionMessage }[] = []; const templates: SendInput[] = [];
const msgs = (digits: string) => sent.filter((x) => x.to === `+91${digits}`).map((x) => x.m as any);
const last = (digits: string) => msgs(digits).at(-1);
const wa = (digits: string, text: string, replyId?: string) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${digits}`, text, replyId: replyId ?? null, name: 'Kavya Rao' }]);
const known = async () => { const m = mobile(); await request(app).post(`/api/public/demo/${slug}/enquire`).send({ child_name: `Known ${uniq()}`, parent_name: 'Kavya Rao', mobile: m }); return m; };
const bot = async (keywords: string[], steps: unknown[]) => {
  const r = await admin.post('/api/bots/flows', { name: `Bot ${uniq()}`, trigger_type: 'keyword', keywords, match_mode: 'contains', definition: { steps } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect((await admin.post(`/api/bots/flows/${r.body.data.id}/active`, { active: true })).status).toBe(200);
  return r.body.data.id as string;
};
const enc = (p: string) => encodeURIComponent(p);

beforeAll(async () => {
  setEmailProvider(new FakeMail());
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
  setMessengerSender(async (to, m) => { social.push({ to, m }); return { ok: true, providerId: 'mid.x' }; });
  setProvider({ send: async (m) => { templates.push(m); return { ok: true, providerId: 't' }; } });
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  t1 = client(await login(w.teachers.t1.email));
  await admin.put('/api/demo/settings', { enabled: true, alert_emails: 'owner@robo.test' });
});
afterAll(async () => { setEmailProvider(null); setSessionSender(null); setMessengerSender(null); setProvider(null); await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('new bot steps (engine)', () => {
  const base = { name: 'Kavya', org: 'Robokalam', _known: '0', _office: '1' };
  it('condition: branches on office hours, enrolled family, answers and grade', () => {
    const def = definitionSchema.parse({ steps: [
      { id: 'q', type: 'question', text: 'Grade?', save_as: 'grade', kind: 'grade', next: 'c' },
      { id: 'c', type: 'condition', rules: [{ when: 'known_parent', next: 'fam' }, { when: 'grade_between', var: 'grade', from: 1, to: 5, next: 'small' }, { when: 'after_hours', next: 'late' }], else_next: 'big' },
      { id: 'fam', type: 'end', text: 'family' }, { id: 'small', type: 'end', text: 'small' }, { id: 'late', type: 'end', text: 'late' }, { id: 'big', type: 'end', text: 'big' },
    ] });
    const go = (grade: string, b = base) => { const r = run(def, null, { text: 'x' }, b); return run(def, r.state, { text: grade }, b).out.at(-1) as any; };
    expect(go('3').text).toBe('small'); expect(go('9').text).toBe('big');
    expect(go('9', { ...base, _office: '0' }).text).toBe('late'); expect(go('3', { ...base, _known: '1' }).text).toBe('family');
    expect(definitionSchema.safeParse({ steps: [{ id: 'c', type: 'condition', rules: [{ when: 'office_hours', next: 'nope' }], else_next: null }] }).success).toBe(false);
  });
  it('media, wait (pauses, then carries on), CRM update, AI and jump', () => {
    const def = definitionSchema.parse({ steps: [
      { id: 'm', type: 'media', kind: 'document', url: 'https://example.com/brochure.pdf', filename: 'Brochure.pdf', caption: 'Our brochure', next: 'w' },
      { id: 'w', type: 'wait', seconds: 600, next: 'crm' },
      { id: 'crm', type: 'crm', status: 'interested', hot: true, note: 'Saw {name} brochure', next: 'ai' },
      { id: 'ai', type: 'ai', text: null, next: 'j' },
      { id: 'j', type: 'jump', flow_id: '11111111-1111-4111-8111-111111111111' },
    ] });
    let r = run(def, null, { text: 'brochure please' }, base);
    expect(r.out[0]).toMatchObject({ type: 'media', kind: 'document', url: 'https://example.com/brochure.pdf', caption: 'Our brochure' });
    expect(r.resume).toBe(600); expect(r.state).toMatchObject({ step: 'crm', enter: true });
    r = run(def, r.state, { text: '' }, base);
    expect(r.actions).toEqual([expect.objectContaining({ action: 'crm', params: { status: 'interested', hot: true, note: 'Saw Kavya brochure' } }), expect.objectContaining({ action: 'ai', params: { question: 'brochure please' } })]);
    expect(r.resume).toBe('now');
    r = run(def, r.state, { text: '' }, base);
    expect(r.actions[0]).toMatchObject({ action: 'jump', params: { flow_id: '11111111-1111-4111-8111-111111111111' } }); expect(r.state).toBeNull();
    expect(definitionSchema.safeParse({ steps: [{ id: 'm', type: 'media', kind: 'image', url: 'http://insecure.test/a.png', next: null }] }).success).toBe(false);
  });
  it('the simulator carries on through waits and uses the test context', async () => {
    const def = { steps: [{ id: 'c', type: 'condition', rules: [{ when: 'known_parent', next: 'a' }], else_next: 'b' }, { id: 'a', type: 'wait', seconds: 3600, next: 'b' }, { id: 'b', type: 'end', text: 'done' }] };
    const r = (await admin.post('/api/bots/simulate', { definition: def, state: null, input: { text: 'hi' }, context: { known_parent: true, office_hours: true } })).body.data;
    expect(r.timeline.map((t: any) => t.kind)).toEqual(['wait', 'out']); expect(r.waits).toEqual([3600]); expect(r.out.at(-1)).toMatchObject({ text: 'done' }); expect(r.visited).toEqual(expect.arrayContaining(['c', 'a', 'b']));
  });
});

describe('bots on WhatsApp: waits, CRM and the parent help desk', () => {
  it('a wait step carries on later by itself', async () => {
    await bot(['brochure'], [{ id: 'a', type: 'message', text: 'Sending it in a moment', next: 'w' }, { id: 'w', type: 'wait', seconds: 300, next: 'b' }, { id: 'b', type: 'end', text: 'Here you go!' }]);
    const m = await known(); await wa(m, 'brochure');
    expect(last(m)).toMatchObject({ text: 'Sending it in a moment' });
    const s = await queryOne(`SELECT resume_at FROM wa_flow_sessions WHERE phone = $1`, [`+91${m}`]); expect(s?.resume_at).toBeTruthy();
    await runBotWaitsOnce(); expect(last(m)).toMatchObject({ text: 'Sending it in a moment' });        // not yet
    await exec(`UPDATE wa_flow_sessions SET resume_at = DATE_SUB(NOW(3), INTERVAL 1 SECOND) WHERE phone = $1`, [`+91${m}`]);
    await runBotWaitsOnce(); expect(last(m)).toMatchObject({ text: 'Here you go!' });
    expect(await queryOne(`SELECT 1 AS x FROM wa_flow_sessions WHERE phone = $1`, [`+91${m}`])).toBeFalsy();
  });
  it('the help desk shows an enrolled family their fees, next class, attendance and progress; strangers get the other menu', async () => {
    const m = mobile();
    const kid = await newLearner(w, { full_name: 'Aarav Rao', parent: { full_name: 'Kavya Rao', mobile: m, email: `kr-${uniq()}@fam.test` }, batch_ids: [w.batches.roboA] });
    const plan = (await admin.post('/api/fees/plans', { name: `Term ${uniq()}`, items: [{ label: 'Term 1', amount: 4500, due_days: 0 }] })).body.data.id;
    expect((await admin.post('/api/fees/assign', { plan_id: plan, selector: { learner_ids: [kid.id] }, start_date: new Date().toISOString().slice(0, 10), confirm: true })).status).toBe(201);
    const sid = randomUUID();
    await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Robot arms',DATE_ADD(NOW(3), INTERVAL 2 DAY),DATE_ADD(NOW(3), INTERVAL 49 HOUR),'scheduled',$4)`, [sid, w.orgId, w.batches.roboA, w.teachers.t1.id]);
    await exec(`INSERT INTO learner_highlights (id, org_id, learner_id, batch_id, week_start, note, status, created_by) VALUES (UUID(),$1,$2,$3,CURDATE(),'Built a line-following robot!','ready',$4)`, [w.orgId, kid.id, w.batches.roboA, w.teachers.t1.id]);
    const id = (await admin.post('/api/bots/flows', { template_key: 'parent_help' })).body.data.id;
    expect((await admin.post(`/api/bots/flows/${id}/active`, { active: true })).status).toBe(200);

    await wa(m, 'help desk');
    expect(last(m)).toMatchObject({ type: 'list', rows: expect.arrayContaining([expect.objectContaining({ title: 'Fees due' })]) });
    await wa(m, 'Fees due', 'opt:menu:0');
    const out = msgs(m);
    expect(out.at(-2).text).toMatch(/Aarav: ₹4,500 due/); expect(out.at(-1)).toMatchObject({ type: 'buttons', body: 'Anything else?' });
    await wa(m, 'Back to menu', 'opt:more:0'); await wa(m, 'Next class', 'opt:menu:1');
    expect(msgs(m).at(-2).text).toMatch(/Aarav: Robot arms on/);
    await wa(m, 'Back to menu', 'opt:more:0'); await wa(m, 'Attendance', 'opt:menu:2');
    expect(msgs(m).at(-2).text).toMatch(/Aarav: no classes marked/);
    await wa(m, 'Back to menu', 'opt:more:0'); await wa(m, 'Progress note', 'opt:menu:3');
    expect(msgs(m).at(-2).text).toMatch(/Built a line-following robot![\s\S]*\/week\//);

    const stranger = await known(); await wa(stranger, 'my fees');
    expect(last(stranger)).toMatchObject({ type: 'buttons', body: expect.stringContaining('families already in a batch') });

    const st = (await admin.get(`/api/bots/flows/${id}/stats?days=7`)).body.data;
    expect(st.starts).toBeGreaterThanOrEqual(2); expect(st.steps.menu).toBe(1); expect(st.steps.new).toBe(1);
    expect(st.actions).toMatchObject({ fees: 1, next_class: 1, attendance: 1, progress: 1 });
    expect((await other.admin.get(`/api/bots/flows/${id}/stats`)).status).toBe(404);
  });
  it('a CRM step updates the lead of that number', async () => {
    await bot(['very interested'], [{ id: 'c', type: 'crm', status: 'interested', hot: true, note: 'Asked about batches', next: 'e' }, { id: 'e', type: 'end', text: 'Noted!' }]);
    const m = mobile(); const kid = await newLearner(w, { full_name: 'Isha Rao', parent: { full_name: 'Kavya Rao', mobile: m, email: `ir-${uniq()}@fam.test` } });
    await exec(`INSERT IGNORE INTO crm_leads (learner_id, org_id, lead_status) VALUES ($1,$2,'new')`, [kid.id, w.orgId]).catch(() => undefined);
    await wa(m, 'we are very interested');
    expect(last(m)).toMatchObject({ text: 'Noted!' });
    const lead = await queryOne(`SELECT lead_status, temperature FROM crm_leads WHERE learner_id = $1`, [kid.id]);
    expect(lead).toMatchObject({ lead_status: 'interested', temperature: 'hot' });
    expect(await queryOne(`SELECT 1 AS x FROM crm_activities WHERE learner_id = $1 AND description LIKE '%Asked about batches%'`, [kid.id])).toBeTruthy();
  });
  it('messages no bot understood are counted', async () => {
    const m = await known(); await wa(m, 'Do you have a summer camp?'); await wa(m, 'do you have a summer camp?  ');
    const rows = (await admin.get('/api/bots/unmatched?days=7')).body.data;
    expect(rows.find((r: any) => r.text === 'do you have a summer camp?')?.count).toBe(2);
    expect((await other.admin.get('/api/bots/unmatched')).body.data.some((r: any) => r.text === 'do you have a summer camp?')).toBe(false);
  });
});

describe('the team inbox', () => {
  let m = ''; let phone = '';
  beforeAll(async () => { m = await known(); phone = `+91${m}`; await wa(m, 'hello, question about the course timings'); });
  it('assigns a chat (and alerts that person), labels it, keeps private notes, and filters by view', async () => {
    const team = (await admin.get('/api/bots/team')).body.data as any[];
    const me = team.find((u) => u.full_name === 'Org Admin'); expect(me).toBeTruthy();
    expect((await admin.get('/api/bots/inbox?view=unassigned')).body.data.some((c: any) => c.phone === phone)).toBe(true);
    expect((await admin.put(`/api/bots/inbox/${enc(phone)}/assign`, { user_id: me.id })).status).toBe(200);
    expect((await admin.get('/api/bots/inbox?view=mine')).body.data.find((c: any) => c.phone === phone)).toMatchObject({ assignee: 'Org Admin', channel: 'whatsapp' });
    expect((await admin.get('/api/bots/inbox?view=unassigned')).body.data.some((c: any) => c.phone === phone)).toBe(false);
    expect((await admin.put(`/api/bots/inbox/${enc(phone)}/labels`, { labels: ['Hot', 'Grade 5'] })).status).toBe(200);
    expect((await admin.get('/api/bots/inbox?label=Hot')).body.data.map((c: any) => c.phone)).toContain(phone);
    expect((await admin.post(`/api/bots/inbox/${enc(phone)}/notes`, { body: 'Prefers the evening batch' })).status).toBe(201);
    const th = (await admin.get(`/api/bots/inbox/${enc(phone)}`)).body.data;
    expect(th.contact).toMatchObject({ labels: ['Hot', 'Grade 5'], assignee: 'Org Admin' }); expect(th.notes[0]).toMatchObject({ body: 'Prefers the evening batch', by_user: 'Org Admin' });
    expect(msgs(m).some((x) => /evening batch/.test(x.text ?? ''))).toBe(false);                      // notes never go to the parent
    expect((await t1.put(`/api/bots/inbox/${enc(phone)}/labels`, { labels: ['x'] })).status).toBe(403);
    expect((await other.admin.put(`/api/bots/inbox/${enc(phone)}/assign`, { user_id: null })).status).toBe(404);
    expect((await admin.put(`/api/bots/inbox/${enc(phone)}/assign`, { user_id: (await other.admin.get('/api/bots/team')).body.data[0].id })).status).toBe(400);
  });
  it('quick replies: one per shortcut', async () => {
    expect((await admin.post('/api/bots/quick-replies', { shortcut: 'fees', body: 'Hi {name}! The course fee is ₹4,500 per term.' })).status).toBe(201);
    expect((await admin.post('/api/bots/quick-replies', { shortcut: 'fees', body: 'again' })).status).toBe(409);
    expect((await admin.post('/api/bots/quick-replies', { shortcut: 'bad shortcut!', body: 'x' })).status).toBe(400);
    const list = (await admin.get('/api/bots/quick-replies')).body.data; expect(list.map((x: any) => x.shortcut)).toContain('fees');
    expect((await other.admin.get('/api/bots/quick-replies')).body.data).toEqual([]);
    expect((await admin.del(`/api/bots/quick-replies/${list[0].id}`)).status).toBe(200);
  });
  it('sends an approved template once the 24-hour window has closed', async () => {
    const tid = randomUUID();
    await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status) VALUES ($1,$2,'Follow up','follow_up_1','general','Hi {{1}}, any questions?','["Parent name"]','active')`, [tid, w.orgId]);
    await exec(`UPDATE wa_contacts SET last_in_at = DATE_SUB(NOW(3), INTERVAL 2 DAY) WHERE org_id = $1 AND phone = $2`, [w.orgId, phone]);
    expect((await admin.post(`/api/bots/inbox/${enc(phone)}/reply`, { text: 'hi' })).status).toBe(409);
    expect((await admin.get('/api/bots/templates-active')).body.data.find((t: any) => t.id === tid)).toMatchObject({ variable_names: ['Parent name'] });
    expect((await admin.post(`/api/bots/inbox/${enc(phone)}/template`, { template_id: tid, params: [] })).status).toBe(400);
    expect((await admin.post(`/api/bots/inbox/${enc(phone)}/template`, { template_id: tid, params: ['Kavya'] })).status).toBe(200);
    expect(templates.at(-1)).toMatchObject({ destination: `91${m}`, campaignName: 'follow_up_1', templateParams: ['Kavya'] });
    const th = (await admin.get(`/api/bots/inbox/${enc(phone)}`)).body.data;
    expect(th.messages.at(-1)).toMatchObject({ direction: 'out', body: '[template: Follow up]\nHi Kavya, any questions?', by_user: 'Org Admin' });
  });
  it('office hours and auto-assign are saved per school', async () => {
    expect((await admin.put('/api/bots/inbox-settings', { office_days: [1, 2, 3], office_open: '10:00', office_close: '09:00', auto_assign: true })).status).toBe(400);
    expect((await admin.put('/api/bots/inbox-settings', { office_days: [1, 2, 3, 4, 5], office_open: '10:00', office_close: '18:30', auto_assign: true })).status).toBe(200);
    expect((await admin.get('/api/bots/inbox-settings')).body.data).toMatchObject({ office_days: [1, 2, 3, 4, 5], office_open: '10:00', office_close: '18:30', auto_assign: true, messenger: true });
    const m2 = await known(); await wa(m2, 'a new chat');
    expect((await admin.get('/api/bots/inbox')).body.data.find((c: any) => c.phone === `+91${m2}`)?.assignee).toBeTruthy();
    await admin.put('/api/bots/inbox-settings', { office_days: [1, 2, 3, 4, 5, 6], office_open: '09:00', office_close: '19:00', auto_assign: false });
  });
});

describe('broadcasts', () => {
  it('counts a segment live, drafts a normal campaign for it, and lists results', async () => {
    const tid = randomUUID();
    await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, variable_names, status) VALUES ($1,$2,'Camp invite','camp_1','general','["Parent name"]','active')`, [tid, w.orgId]);
    const count = (await admin.post('/api/bots/segments/count', { group: 'active_learners' })).body.data.learners;
    expect(count).toBeGreaterThanOrEqual(1);
    expect((await admin.post('/api/bots/segments/count', { group: 'active_learners', course_ids: [w.coursePython] })).body.data.learners).toBe(0);
    expect((await admin.post('/api/bots/segments/count', { group: 'nobody' })).status).toBe(400);
    const r = await admin.post('/api/bots/broadcasts', { name: 'Summer camp', template_id: tid, variables: ['{parent_name}'], scheduled_at: new Date(Date.now() + 86_400_000).toISOString(), segment: { group: 'active_learners' } });
    expect(r.status, JSON.stringify(r.body)).toBe(201); expect(r.body.data.learners).toBe(count);
    const c = await queryOne(`SELECT status, selector, scheduled_at FROM whatsapp_campaigns WHERE id = $1 AND org_id = $2`, [r.body.data.campaign_id, w.orgId]);
    expect(c?.scheduled_at).toBeTruthy(); expect((typeof c!.selector === "string" ? JSON.parse(c!.selector) : c!.selector).learner_ids).toHaveLength(count);
    expect((await admin.post('/api/bots/broadcasts', { name: 'Past', template_id: tid, variables: ['x'], scheduled_at: new Date(Date.now() - 60_000).toISOString(), segment: { group: 'active_learners' } })).status).toBe(400);
    expect((await t1.post('/api/bots/broadcasts', { name: 'x', template_id: tid, variables: ['x'], segment: { group: 'active_learners' } })).status).toBe(403);
    expect((await admin.get('/api/bots/broadcasts')).body.data.find((x: any) => x.id === r.body.data.campaign_id)).toMatchObject({ name: 'Summer camp', sent: 0, read: 0 });
    expect((await admin.post(`/api/bots/broadcasts/${r.body.data.campaign_id}/resend-unread`)).status).toBe(404);      // not sent yet
  });
});

describe('Instagram and Facebook messages', () => {
  it('reads Meta page / Instagram webhooks and ignores echoes', () => {
    const got = parseSocial({ object: 'instagram', entry: [{ messaging: [
      { sender: { id: '1784000111' }, timestamp: 1, message: { mid: 'm1', text: 'hi' } },
      { sender: { id: '1784000111' }, timestamp: 2, message: { mid: 'm2', text: 'x', is_echo: true } },
      { sender: { id: '1784000111' }, timestamp: 3, message: { mid: 'm3', text: 'Book', quick_reply: { payload: 'opt:a:0' } } },
    ] }] });
    expect(got).toEqual([{ who: 'ig:1784000111', mid: 'm1', text: 'hi', replyId: null }, { who: 'ig:1784000111', mid: 'm3', text: 'Book', replyId: 'opt:a:0' }]);
    expect(parseSocial({ object: 'page', entry: [{ messaging: [{ sender: { id: '99887766' }, message: { mid: 'f1', text: 'hello' } }] }] })[0]!.who).toBe('fb:99887766');
    expect(parseSocial({ object: 'whatsapp_business_account', entry: [] })).toEqual([]);
  });
  it('the same bots answer on Instagram, and the chat shows in the team inbox', async () => {
    await bot(['insta'], [{ id: 'b', type: 'buttons', text: 'Hi! What would you like?', options: [{ label: 'Courses', next: 'c' }, { label: 'Talk to us', next: 'h' }] },
      { id: 'c', type: 'end', text: 'We teach robotics and coding.' }, { id: 'h', type: 'action', action: 'handoff', text: 'Someone will reply here.', next: null }]);
    const who = `ig:${String(Date.now()).slice(-9)}`; const mid = `mid.${uniq()}`;
    const r = await handleSocial([{ who, mid, text: 'insta', replyId: null }], { orgId: w.orgId });
    expect(r).toMatchObject({ received: 1, replied: 1 });
    expect(social.filter((x) => x.to === who).at(-1)?.m).toMatchObject({ type: 'buttons', body: 'Hi! What would you like?' });
    expect((await handleSocial([{ who, mid, text: 'insta', replyId: null }], { orgId: w.orgId })).duplicate).toBe(1);
    await handleSocial([{ who, mid: `mid.${uniq()}`, text: 'Courses', replyId: 'opt:b:0' }], { orgId: w.orgId });
    expect(social.filter((x) => x.to === who).at(-1)?.m).toMatchObject({ text: 'We teach robotics and coding.' });
    const box = (await admin.get('/api/bots/inbox')).body.data.find((c: any) => c.phone === who);
    expect(box).toMatchObject({ channel: 'instagram', open: true });
    expect((await admin.post(`/api/bots/inbox/${enc(who)}/reply`, { text: 'Hello from the team' })).status).toBe(200);
    expect(social.at(-1)).toMatchObject({ to: who, m: { type: 'text', text: 'Hello from the team' } });
    expect(sent.some((x) => x.to === who)).toBe(false);                                                // never sent over WhatsApp
    expect((await admin.post(`/api/bots/inbox/${enc(who)}/template`, { template_id: randomUUID(), params: [] })).status).toBe(400);
  });
});
