import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { setAiRunner } from '../src/lib/ai.js';
import { runCallRemindersOnce } from '../src/modules/sales/index.js';
import { buildWorld, client, login, newLearner, PASSWORD, uniq, type World } from './helpers.js';

/** Sales hub: one overview of the seven parts of the sales engine, call reminders before follow-ups, and the copilot for a lead. */
let w: World; let other: World;
let c1: ReturnType<typeof client>; let c1id = ''; let teacher: ReturnType<typeof client>;
let kid: any;
const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

beforeAll(async () => {
  w = await buildWorld(); other = await buildWorld();
  const e = `sales-c1-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Counsellor One', email: e, password: PASSWORD, roles: [{ role: 'counsellor' }] });
  c1id = (r.body.data.id ?? r.body.data.user?.id) as string; c1 = client(await login(e));
  teacher = client(await login(w.teachers.t1.email));
  kid = await newLearner(w, { full_name: 'Aarav Sales', parent: { full_name: 'Kavya Sales', mobile: '9811122233', email: `kavya-${uniq()}@fam.test` } });
  expect((await w.admin.post('/api/crm/leads', { learner_id: kid.id, lead_source: 'WhatsApp', temperature: 'hot', counsellor_user_id: c1id })).status).toBe(201);
});
afterAll(() => setAiRunner(null));

describe('Sales hub overview', () => {
  it('shows all seven parts from real data, only to CRM staff of the same organisation', async () => {
    const h = await c1.get('/api/sales/hub');
    expect(h.status).toBe(200);
    expect(h.body.data.parts.map((p: any) => p.key)).toEqual(['whatsapp', 'ai_agent', 'instant', 'qualify', 'followups', 'call_reminders', 'copilot']);
    const part = (k: string) => h.body.data.parts.find((p: any) => p.key === k);
    expect(part('whatsapp').state).toBe('off');                                   // nothing connected in a new organisation: no pretend status
    expect(part('ai_agent').state).toBe('off');
    expect(part('qualify').facts.find((f: any) => f.label === 'Hot leads open').value).toBe(1);
    expect(part('call_reminders').state).toBe('on');                             // on by default, 15 minutes
    expect(h.body.data.settings).toEqual({ call_remind_on: true, call_remind_minutes: 15 });
    expect(h.body.data.can_manage).toBe(true);
    expect((await teacher.get('/api/sales/hub')).status).toBe(403);
  });

  it('reflects real switches: a welcome reply and an active course-enquiry bot turn parts on', async () => {
    await exec(`INSERT INTO wa_engage_settings (org_id, welcome_on, welcome_text) VALUES ($1, 1, 'Hi {name}!') ON DUPLICATE KEY UPDATE welcome_on = 1, welcome_text = 'Hi {name}!'`, [w.orgId]);
    const tpl = await w.admin.get('/api/bots/templates');
    const enquiry = (tpl.body.data as any[]).find((t) => t.key === 'course_enquiry');
    expect(enquiry).toBeTruthy();
    const made = await w.admin.post('/api/bots/flows', { template_key: 'course_enquiry' });
    expect(made.status).toBe(201);
    expect((await w.admin.post(`/api/bots/flows/${made.body.data.id}/active`, { active: true })).status).toBe(200);
    const parts = (await c1.get('/api/sales/hub')).body.data.parts;
    expect(parts.find((p: any) => p.key === 'instant').state).toBe('on');
    expect(parts.find((p: any) => p.key === 'qualify').state).toBe('on');
    // another organisation's switches are not mixed in
    const theirs = (await other.admin.get('/api/sales/hub')).body.data.parts;
    expect(theirs.find((p: any) => p.key === 'instant').state).toBe('off');
  });

  it('only CRM managers change reminder settings, and the change is audited', async () => {
    expect((await teacher.put('/api/sales/settings', { call_remind_on: true, call_remind_minutes: 30 })).status).toBe(403);
    expect((await w.admin.put('/api/sales/settings', { call_remind_on: true, call_remind_minutes: 999 })).status).toBe(400);
    expect((await w.admin.put('/api/sales/settings', { call_remind_on: true, call_remind_minutes: 30 })).status).toBe(200);
    expect((await c1.get('/api/sales/hub')).body.data.settings.call_remind_minutes).toBe(30);
    expect(await queryOne(`SELECT 1 AS x FROM audit_logs WHERE org_id = $1 AND action = 'sales.settings_updated'`, [w.orgId])).toBeTruthy();
  });
});

describe('Call reminders', () => {
  it('alerts the assigned counsellor once, inside the window only, and again after the call is moved', async () => {
    const soon = await w.admin.post(`/api/crm/learners/${kid.id}/follow-ups`, { due_at: at(10), note: 'Talk about the weekend batch', assigned_to: c1id });
    expect(soon.status).toBe(201);
    const later = await w.admin.post(`/api/crm/learners/${kid.id}/follow-ups`, { due_at: at(180), note: 'Later call', assigned_to: c1id });
    const soonId = soon.body.data.id; const laterId = later.body.data.id;

    await runCallRemindersOnce();
    const mine = async () => query(`SELECT title, body, link, kind FROM notifications WHERE user_id = $1 AND kind = 'followup.reminder' ORDER BY created_at`, [c1id]);
    let n = await mine();
    expect(n.length).toBe(1);
    expect(n[0]!.title).toMatch(/^📞 Call Aarav Sales at /);
    expect(n[0]!.body).toContain('Talk about the weekend batch');
    expect(n[0]!.link).toBe(`/sales?lead=${kid.id}`);

    await runCallRemindersOnce();                                                // not twice
    expect((await mine()).length).toBe(1);
    expect((await queryOne(`SELECT reminded_at FROM follow_ups WHERE id = $1`, [laterId]))!.reminded_at).toBeNull();   // 3 hours away: not yet

    // the counsellor moves the soon call: it gets a fresh reminder when the new time comes near
    expect((await c1.patch(`/api/crm/follow-ups/${soonId}`, { due_at: at(120) })).status).toBe(200);
    expect((await queryOne(`SELECT reminded_at FROM follow_ups WHERE id = $1`, [soonId]))!.reminded_at).toBeNull();
    await runCallRemindersOnce(); expect((await mine()).length).toBe(1);
    await exec(`UPDATE follow_ups SET due_at = DATE_ADD(NOW(3), INTERVAL 5 MINUTE) WHERE id = $1`, [soonId]);
    await runCallRemindersOnce(); n = await mine(); expect(n.length).toBe(2);
  });

  it('sends nothing when the organisation turns reminders off', async () => {
    await w.admin.put('/api/sales/settings', { call_remind_on: false, call_remind_minutes: 30 });
    const f = await w.admin.post(`/api/crm/learners/${kid.id}/follow-ups`, { due_at: at(5), assigned_to: c1id });
    await runCallRemindersOnce();
    expect((await queryOne(`SELECT reminded_at FROM follow_ups WHERE id = $1`, [f.body.data.id]))!.reminded_at).toBeNull();
    await w.admin.put('/api/sales/settings', { call_remind_on: true, call_remind_minutes: 15 });
  });
});

describe('Sales copilot', () => {
  it('gives the next step, score and script without AI, and respects who may see the learner', async () => {
    const b = await c1.get(`/api/sales/copilot/${kid.id}`);
    expect(b.status).toBe(200);
    const d = b.body.data;
    expect(d.learner.name).toBe('Aarav Sales');
    expect(d.parent.mobile).toBe('+919811122233');
    expect(d.lead).toMatchObject({ status: 'new', temperature: 'hot' });
    expect(typeof d.score.score).toBe('number');
    expect(d.next.action).toBeTruthy(); expect(d.next.script).toBeTruthy();
    expect(d.links.chat).toBe('/bots/inbox?c=%2B919811122233');
    expect((await other.admin.get(`/api/sales/copilot/${kid.id}`)).status).toBe(404);
    expect((await teacher.get(`/api/sales/copilot/${kid.id}`)).status).toBe(403);
  });

  it('puts an unanswered WhatsApp message first', async () => {
    await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body) VALUES ($1, '+919811122233', 'in', 'What time is the Saturday class?')`, [w.orgId]);
    const d = (await c1.get(`/api/sales/copilot/${kid.id}`)).body.data;
    expect(d.next.action).toBe('Reply on WhatsApp first');
    expect(d.chat.at(-1)).toMatchObject({ direction: 'in', body: 'What time is the Saturday class?' });
  });

  it('writes a WhatsApp draft only from known facts, and says plainly when AI is not available', async () => {
    setAiRunner(null);
    const none = await c1.post(`/api/sales/copilot/${kid.id}/draft`, {});
    expect(none.status).toBe(200);
    // the test server has no AI key: the brief still comes back, with a clear note instead of a made-up draft
    if (!none.body.data.ai_available) { expect(none.body.data.draft).toBeNull(); expect(none.body.data.draft_error).toMatch(/AI key/); }

    let seen = '';
    setAiRunner((async (req: any) => { seen = `${req.system}\n${req.user}`; return { message: 'Hi Kavya, the Saturday class timing is best confirmed on a quick call. Shall I call you this evening?', talking_points: ['Saturday timing', 'Weekend batch'] }; }) as any);
    const d = (await c1.post(`/api/sales/copilot/${kid.id}/draft`, {})).body.data;
    expect(d.draft.message).toMatch(/^Hi Kavya/);
    expect(d.draft.talking_points).toEqual(['Saturday timing', 'Weekend batch']);
    expect(d.draft.wa_url).toMatch(/^https:\/\/wa\.me\/919811122233\?text=/);
    expect(seen).toContain('Never invent fees');
    expect(seen).toContain('What time is the Saturday class?');
    expect(seen).toContain('No approved facts about fees or dates');
    expect(await queryOne(`SELECT 1 AS x FROM audit_logs WHERE org_id = $1 AND action = 'sales.copilot' AND entity_id = $2`, [w.orgId, kid.id])).toBeTruthy();
    expect((await c1.get('/api/sales/hub')).body.data.parts.find((p: any) => p.key === 'copilot').facts[1].value).toBeGreaterThanOrEqual(1);
  });
});
