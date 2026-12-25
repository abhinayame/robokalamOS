import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, PASSWORD, uniq, type World } from './helpers.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setAiRunner } from '../src/lib/ai.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type PaymentProvider } from '../src/modules/fees/razorpay.js';
import { runFollowUpsOnce, runScheduledOnce } from '../src/modules/bots/outreach.js';

/** Phase 53: the team inbox for people met in person, and school workshops from booking to report. */
let srv: http.Server; const sends: { to: string; body: any }[] = []; let n = 0;
let w: World; let other: World; let tpl = ''; let tpl2 = ''; let tpl3 = ''; let tpl4 = '';
let co: ReturnType<typeof client>; let coId = '';
const start = (b: Record<string, unknown>, who = w.admin) => who.post('/api/bots/new-chat', { template_id: tpl, params: ['Mrs. Lakshmi Reddy', 'Abhyas High School'], consent: true, ...b });
const wa = (ph: string, text: string, org = w.orgId) => processInbound([{ providerId: `wamid.${uniq()}`, phone: ph.slice(1), text, replyId: null, name: 'Lakshmi Reddy', orgId: org } as any]);
const sentTo = (ph: string) => sends.filter((s) => s.to === ph.slice(1));
const enc = encodeURIComponent;

class FakeRazorpay implements PaymentProvider {
  links: LinkInput[] = []; cancelled: string[] = []; k = 0;
  async createLink(i: LinkInput): Promise<LinkResult> { this.links.push(i); return { ok: true, id: `plink_ws${++this.k}${uniq()}`, shortUrl: `https://rzp.io/i/ws${this.k}` }; }
  async cancelLink(id: string) { this.cancelled.push(id); }
  async getLink() { return { status: 'created', payments: [] } as any; }
}
const fake = new FakeRazorpay();
const hook = (body: object) => { const raw = JSON.stringify(body); return request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', crypto.createHmac('sha256', 'test-rzp-webhook-secret').update(raw).digest('hex')).set('X-Razorpay-Event-Id', `evt_${uniq()}`).send(raw); };

beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      const send = (status: number, j: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const p = new URL(req.url!, 'http://x').pathname.split('/').slice(2);
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'messages') { sends.push({ to: body.to, body }); return send(200, { messages: [{ id: `wamid.sf.${++n}.${uniq()}` }] }); }
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 53535', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(srv.address() as any).port}`;
  setPaymentProvider(fake);
  w = await buildWorld(); other = await buildWorld();
  const c = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '777000153', phone_number_id: String(6_100_000 + Math.floor(Math.random() * 3e6)) + String(Date.now()).slice(-5), token: `EAAG${'f'.repeat(40)}` });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body));
  const body = 'Dear {{1}}, we would like to conduct a robotics workshop at {{2}}. Would you like to book a date?';
  [tpl, tpl2, tpl3, tpl4] = [newId(), newId(), newId(), newId()];
  for (const [id, name, cat] of [[tpl, 'sf_invite', 'MARKETING'], [tpl2, 'sf_followup', 'UTILITY'], [tpl3, 'sf_third', 'UTILITY'], [tpl4, 'sf_fourth', 'UTILITY']] as const)
    await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status, connection_id, meta_template_id, language, category, components, meta_status)
      VALUES ($1,$2,$3,$3,'marketing',$4,'["name","school"]','active',$5,$6,'en',$7,$8,'APPROVED')`, [id, w.orgId, name, body, c.body.data.id, String(9600 + Math.floor(Math.random() * 1e6)), cat, JSON.stringify([{ type: 'BODY', text: body }])]);
  const email = `co-${uniq()}@test.dev`;
  const u = await w.admin.post('/api/users', { full_name: 'Counsellor Kiran', email, password: PASSWORD, roles: [{ role: 'counsellor' }] });
  if (u.status !== 201) throw new Error(JSON.stringify(u.body)); coId = u.body.data.id;
  co = client(await login(email));
});
afterAll(async () => { srv.close(); setPaymentProvider(null); setAiRunner(null); await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]); });

describe('who may start chats, and how many a day', () => {
  it('counsellors may start chats by default (their role has the permission)', async () => {
    const r = await co.get('/api/bots/new-chat/me');
    expect(r.body.data).toMatchObject({ has_permission: true, switched_off: false, can_start: true, daily_cap: null, used_today: 0 });
  });
  it('an admin can switch it off for one person; they can still send templates inside existing chats', async () => {
    const rules = (await w.admin.get('/api/bots/new-chat/rules')).body.data;
    expect(rules.members.map((m: any) => m.full_name)).toContain('Counsellor Kiran');
    expect((await co.put('/api/bots/new-chat/rules', { daily_cap: null, members: [] })).status).toBe(403);   // engage:manage only
    expect((await w.admin.put('/api/bots/new-chat/rules', { daily_cap: null, members: [{ user_id: coId, can_start: false, daily_cap: null }] })).status).toBe(200);
    expect((await co.get('/api/bots/new-chat/me')).body.data).toMatchObject({ can_start: false, switched_off: true });
    const ph = `+91${mobile()}`;
    const r = await start({ phone: ph }, co);
    expect(r.status).toBe(403);
    expect(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph])).toBeNull();
    // an existing chat: allowed (it is not a new chat)
    await wa(ph, 'Hello');
    expect((await start({ phone: ph, mode: 'existing' }, co)).status).toBe(201);
    expect((await w.admin.put('/api/bots/new-chat/rules', { daily_cap: null, members: [{ user_id: coId, can_start: true, daily_cap: null }] })).status).toBe(200);
  });
  it('a daily limit stops new chats once reached, per person, and a person can have their own limit', async () => {
    await w.admin.put('/api/bots/new-chat/rules', { daily_cap: 2, members: [{ user_id: coId, can_start: true, daily_cap: 1 }] });
    expect((await start({ phone: `+91${mobile()}` }, co)).status).toBe(201);
    const third = `+91${mobile()}`;
    const r = await start({ phone: third }, co);
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('DAILY_LIMIT');
    expect(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, third])).toBeNull();
    expect((await co.get('/api/bots/new-chat/me')).body.data).toMatchObject({ daily_cap: 1, used_today: 1 });
    // the admin has the organization's limit of 2
    expect((await w.admin.get('/api/bots/new-chat/me')).body.data.daily_cap).toBe(2);
    await w.admin.put('/api/bots/new-chat/rules', { daily_cap: null, members: [{ user_id: coId, can_start: true, daily_cap: null }] });
    expect((await start({ phone: third }, co)).status).toBe(201);
  });
});

describe('follow-up reminders', () => {
  it('reminds the person who started the chat when there is no reply, shows it in Follow up, and ends with a template', async () => {
    const ph = `+91${mobile()}`;
    expect((await start({ phone: ph, follow_up_days: 3 }, co)).status).toBe(201);
    expect((await co.get(`/api/bots/follow-ups/${enc(ph)}`)).body.data).toMatchObject({ follow_up_state: 'waiting', by_user: 'Counsellor Kiran' });
    expect(await runFollowUpsOnce(new Date(Date.now() + 2 * 86_400_000))).toBe(0);           // not yet
    expect(await runFollowUpsOnce(new Date(Date.now() + 3 * 86_400_000 + 60_000))).toBeGreaterThanOrEqual(1);
    const note = await queryOne(`SELECT title, link FROM notifications WHERE user_id = $1 AND kind = 'inbox.follow_up' ORDER BY created_at DESC LIMIT 1`, [coId]);
    expect(note!.title).toContain('has not replied'); expect(note!.link).toContain('view=follow_up');
    const list = (await co.get('/api/bots/inbox?view=follow_up')).body.data.map((r: any) => r.phone);
    expect(list).toContain(ph);
    expect((await w.admin.get('/api/bots/inbox?view=follow_up')).body.data.map((r: any) => r.phone)).not.toContain(ph);   // only the person's own
    // a follow-up template from the chat closes it
    expect((await start({ phone: ph, mode: 'existing', template_id: tpl2 }, co)).status).toBe(201);
    expect((await co.get(`/api/bots/follow-ups/${enc(ph)}`)).body.data).toBeNull();
  });
  it('a reply ends the follow-up and counts as a reply; "mark done" ends it too', async () => {
    const a = `+91${mobile()}`; const b = `+91${mobile()}`;
    await start({ phone: a, follow_up_days: 2 }, co); await start({ phone: b, follow_up_days: 2 }, co);
    await wa(a, 'Yes, please call me');
    expect(await queryOne(`SELECT follow_up_state, replied_at IS NOT NULL AS replied FROM wa_chat_starts WHERE org_id = $1 AND phone = $2`, [w.orgId, a])).toMatchObject({ follow_up_state: 'replied', replied: 1 });
    expect((await co.post(`/api/bots/follow-ups/${enc(b)}/done`, {})).body.data.done).toBe(1);
    expect(await runFollowUpsOnce(new Date(Date.now() + 5 * 86_400_000))).toBe(0);
  });
});

describe('hand over with a note', () => {
  it('assigns, saves the note in team notes and puts it in their alert', async () => {
    const ph = `+91${mobile()}`; await start({ phone: ph });
    const r = await w.admin.put(`/api/bots/inbox/${enc(ph)}/assign`, { user_id: coId, note: 'Met her at the fair, wants Grade 6–8' });
    expect(r.status).toBe(200);
    const note = await queryOne(`SELECT body FROM wa_notes WHERE org_id = $1 AND phone = $2 ORDER BY created_at DESC LIMIT 1`, [w.orgId, ph]);
    expect(note!.body).toBe('🤝 Handed over to Counsellor Kiran: Met her at the fair, wants Grade 6–8');
    const alert = await queryOne(`SELECT body FROM notifications WHERE user_id = $1 AND link LIKE $2 ORDER BY created_at DESC LIMIT 1`, [coId, `%${enc(ph)}%`]);
    expect(alert!.body).toContain('Met her at the fair');
    expect((await w.admin.put(`/api/bots/inbox/${enc(ph)}/assign`, { user_id: coId, note: 'x'.repeat(501) })).status).toBe(400);
  });
});

describe('pinned templates', () => {
  it('shows a person\'s pins first, up to 3, and pins are per person', async () => {
    for (const id of [tpl2, tpl3, tpl4]) expect((await co.put(`/api/bots/new-chat/templates/${id}/pin`, { pinned: true })).status).toBe(200);
    const list = (await co.get('/api/bots/new-chat/templates')).body.data;
    expect(list.slice(0, 3).map((t: any) => t.name)).toEqual(['sf_followup', 'sf_fourth', 'sf_third']); expect(list[3].pinned).toBe(false);
    const r = await co.put(`/api/bots/new-chat/templates/${tpl}/pin`, { pinned: true });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('TOO_MANY_PINS');
    expect((await co.put(`/api/bots/new-chat/templates/${tpl3}/pin`, { pinned: false })).status).toBe(200);
    expect((await co.put(`/api/bots/new-chat/templates/${tpl}/pin`, { pinned: true })).status).toBe(200);
    expect((await w.admin.get('/api/bots/new-chat/templates')).body.data.every((t: any) => !t.pinned)).toBe(true);
    expect((await other.admin.put(`/api/bots/new-chat/templates/${tpl}/pin`, { pinned: true })).status).toBe(404);
  });
});

describe('scan a visiting card', () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
  const scan = async (body: Buffer) => request(app).post('/api/bots/new-chat/scan').set('Authorization', `Bearer ${await login(w.adminEmail)}`).set('Content-Type', 'application/octet-stream').send(body);
  it('fills in only what is printed and offers only valid mobiles; nothing is sent', async () => {
    let seen: any = null;
    setAiRunner((async (r: any) => { seen = r; return { is_card: true, name: 'Mrs. Lakshmi Reddy', title: 'Principal', organization: 'Abhyas High School', city: 'Miryalaguda', phones: ['98490 12345', '08689-24567', '12'], email: 'principal@abhyas.edu.in' }; }) as any);
    const before = sends.length;
    const r = await scan(jpeg);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ name: 'Mrs. Lakshmi Reddy', title: 'Principal', organization: 'Abhyas High School', city: 'Miryalaguda', email: 'principal@abhyas.edu.in' });
    expect(r.body.data.numbers[0]).toEqual({ printed: '98490 12345', e164: '+919849012345' });
    expect(r.body.data.numbers.map((x: any) => x.printed)).not.toContain('12');
    expect(seen.image.mime).toBe('image/jpeg'); expect(seen.system).toMatch(/Never guess/);
    expect(sends.length).toBe(before);
    expect(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = '+919849012345'`, [w.orgId])).toBeNull();
  });
  it('refuses a picture that is not a card, a file that is not a photo, and says when AI is off', async () => {
    setAiRunner((async () => ({ is_card: false, name: null, title: null, organization: null, city: null, phones: [], email: null })) as any);
    expect((await scan(jpeg)).status).toBe(400);
    expect((await scan(Buffer.from('%PDF-1.4 not a photo'))).status).toBe(400);
    setAiRunner(null);
    const saved = env.ANTHROPIC_API_KEY; (env as any).ANTHROPIC_API_KEY = '';
    const r = await scan(jpeg);
    (env as any).ANTHROPIC_API_KEY = saved;
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('AI_OFF');
  });
});

describe('start a chat from a QR code', () => {
  it('counts the chats a tracked poster starts once per number, labels them and records opt-in only if the poster says so', async () => {
    const mk = await w.admin.post('/api/engage/wa-links', { name: 'Education fair', phone: '+919000053535', prefill: 'Hi! I saw your poster at the fair', active: true, track: true, opt_in: true, label: 'Fair 2027' });
    expect(mk.status).toBe(201);
    const l = mk.body.data; expect(l.track).toBe(true);
    const tag = /\(ref ([A-Z0-9]+)\)$/.exec(decodeURIComponent(l.wa_url))![1]!;
    const open = await request(app).get(`/w/${l.code}`); expect(open.status).toBe(302);
    expect(decodeURIComponent(open.headers.location)).toContain(`(ref ${tag})`);
    const ph = `+91${mobile()}`;
    await wa(ph, `Hi! I saw your poster at the fair (ref ${tag})`); await wa(ph, `again (ref ${tag})`);
    const c = await queryOne(`SELECT labels, opted_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    expect(JSON.parse(c!.labels)).toContain('Fair 2027'); expect(c!.opted_in_at).not.toBeNull();
    expect((await query(`SELECT source, status FROM wa_consents WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]))).toEqual([{ source: 'qr', status: 'opt_in' }]);
    const links = (await w.admin.get('/api/engage/wa-links')).body.data.links;
    expect(links.find((x: any) => x.id === l.id).chats).toBe(1);
    // editing keeps the same tag, so printed posters keep working
    const ed = await w.admin.put(`/api/engage/wa-links/${l.id}`, { name: 'Education fair', phone: '+919000053535', prefill: 'Hi!', active: true, track: true, opt_in: false, label: 'Fair 2027' });
    expect(decodeURIComponent(ed.body.data.wa_url)).toContain(`(ref ${tag})`);
    // without opt-in: counted and labelled, but no consent; and never for someone who replied STOP
    const stopped = `+91${mobile()}`;
    await wa(stopped, 'STOP'); await wa(stopped, `Hi (ref ${tag})`);
    expect((await queryOne(`SELECT opted_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, stopped]))!.opted_in_at).toBeNull();
    expect(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [w.orgId, stopped])).not.toBeNull();
    // another organization's tag does nothing here
    const ph2 = `+91${mobile()}`; await wa(ph2, `Hi (ref ${tag})`, other.orgId);
    expect(await queryOne(`SELECT 1 AS x FROM chat_link_starts WHERE phone = $1`, [ph2])).toBeNull();
  });
  it('an untracked link has no code in its message', async () => {
    const mk = await w.admin.post('/api/engage/wa-links', { name: 'Plain', phone: '+919000053535', prefill: 'Hello', active: true });
    expect(mk.body.data.track).toBe(false); expect(decodeURIComponent(mk.body.data.wa_url)).not.toContain('(ref ');
  });
});

describe('link a chat to a school', () => {
  it('links to a partner school of the same organization and lists its workshops', async () => {
    const ph = `+91${mobile()}`; await start({ phone: ph });
    const p = await w.admin.post('/api/demo/partners', { name: 'Abhyas High School', code: `ABH${uniq()}`.slice(0, 16).toUpperCase() });
    expect(p.status).toBe(201);
    const op = await other.admin.post('/api/demo/partners', { name: 'Other School', code: `OTH${uniq()}`.slice(0, 16).toUpperCase() });
    expect((await w.admin.put(`/api/bots/school/${enc(ph)}`, { partner_id: op.body.data.id })).status).toBe(404);
    expect((await w.admin.put(`/api/bots/school/${enc(ph)}`, { partner_id: p.body.data.id })).status).toBe(200);
    expect((await w.admin.get('/api/bots/schools?q=Abhyas')).body.data.map((x: any) => x.name)).toContain('Abhyas High School');
    await w.admin.post('/api/workshops', { school_name: 'Abhyas High School', partner_id: p.body.data.id });
    const s = (await w.admin.get(`/api/bots/school/${enc(ph)}`)).body.data;
    expect(s.partner.name).toBe('Abhyas High School'); expect(s.workshops).toHaveLength(1);
    expect((await w.admin.put(`/api/bots/school/${enc(ph)}`, { partner_id: null })).status).toBe(200);
  });
});

describe('scheduled messages', () => {
  it('a normal message only inside the 24-hour window; a template at any time; sent by the worker, re-checked when due', async () => {
    const ph = `+91${mobile()}`; await start({ phone: ph });
    const at = new Date(Date.now() + 2 * 3600_000).toISOString();
    let r = await w.admin.post(`/api/bots/scheduled/${enc(ph)}`, { kind: 'text', body: 'Good morning!', send_at: at });
    expect(r.status).toBe(409);                                         // they have not written: window closed
    await wa(ph, 'Hi, tell me more');
    expect((await w.admin.post(`/api/bots/scheduled/${enc(ph)}`, { kind: 'text', body: 'Too late', send_at: new Date(Date.now() + 25 * 3600_000).toISOString() })).body.error.code).toBe('WINDOW_CLOSES');
    expect((await w.admin.post(`/api/bots/scheduled/${enc(ph)}`, { kind: 'text', body: 'Too soon', send_at: new Date(Date.now() + 10_000).toISOString() })).status).toBe(400);
    r = await w.admin.post(`/api/bots/scheduled/${enc(ph)}`, { kind: 'text', body: 'Good morning! Here are the workshop details.', send_at: at });
    expect(r.status).toBe(201); const textId = r.body.data.id;
    r = await w.admin.post(`/api/bots/scheduled/${enc(ph)}`, { kind: 'template', template_id: tpl2, params: ['Lakshmi', 'Abhyas'], send_at: new Date(Date.now() + 3 * 86_400_000).toISOString() });
    expect(r.status).toBe(201); const tplId = r.body.data.id;
    const cancel = (await w.admin.post(`/api/bots/scheduled/${enc(ph)}`, { kind: 'text', body: 'cancel me', send_at: at })).body.data.id;
    expect((await w.admin.del(`/api/bots/scheduled/item/${cancel}`)).status).toBe(200);
    expect((await w.admin.get(`/api/bots/scheduled/${enc(ph)}`)).body.data.filter((x: any) => x.status === 'scheduled')).toHaveLength(2);
    const before = sentTo(ph).length;
    expect(await runScheduledOnce(new Date(Date.now() + 3 * 3600_000))).toBe(1);   // only the text is due
    expect(sentTo(ph).slice(before).map((s) => s.body.text?.body)).toEqual(['Good morning! Here are the workshop details.']);
    expect((await queryOne(`SELECT status FROM wa_scheduled_messages WHERE id = $1`, [textId]))!.status).toBe('sent');
    expect((await queryOne(`SELECT status FROM wa_scheduled_messages WHERE id = $1`, [cancel]))!.status).toBe('cancelled');
    // they reply STOP before the template is due: it is not sent, and the person is told
    await wa(ph, 'STOP');
    expect(await runScheduledOnce(new Date(Date.now() + 4 * 86_400_000))).toBe(0);
    expect(await queryOne(`SELECT status, error FROM wa_scheduled_messages WHERE id = $1`, [tplId])).toMatchObject({ status: 'failed' });
    expect((await queryOne(`SELECT title FROM notifications WHERE org_id = $1 AND kind = 'inbox.scheduled_failed' ORDER BY created_at DESC LIMIT 1`, [w.orgId]))!.title).toContain('not sent');
    expect((await w.admin.post(`/api/bots/scheduled/${enc(ph)}`, { kind: 'template', template_id: tpl2, params: ['a', 'b'], send_at: at })).body.error.code).toBe('OPTED_OUT');
  });
  it('a text whose window closed before it was due is not sent', async () => {
    const ph = `+91${mobile()}`; await start({ phone: ph }); await wa(ph, 'Hello');
    const id = (await w.admin.post(`/api/bots/scheduled/${enc(ph)}`, { kind: 'text', body: 'Later', send_at: new Date(Date.now() + 3600_000).toISOString() })).body.data.id;
    await exec(`UPDATE wa_contacts SET last_in_at = DATE_SUB(NOW(3), INTERVAL 25 HOUR) WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    await runScheduledOnce(new Date(Date.now() + 2 * 3600_000));
    expect((await queryOne(`SELECT status, error FROM wa_scheduled_messages WHERE id = $1`, [id]))!.error).toMatch(/24-hour window/);
  });
});

describe('results per team member', () => {
  it('counts chats started, Meta delivery reports, replies and workshop requests, each labelled with where it comes from', async () => {
    const ph = `+91${mobile()}`; await start({ phone: ph }, co);
    const s = await queryOne(`SELECT provider_message_id FROM wa_chat_starts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    await exec(`UPDATE wa_conversation SET status = 'read' WHERE org_id = $1 AND provider_message_id = $2`, [w.orgId, s!.provider_message_id]);
    await wa(ph, 'Interested');
    await w.admin.post('/api/workshops', { school_name: 'Kiran School', phone: ph });
    const r = (await w.admin.get('/api/bots/outreach/results?days=7')).body.data;
    const me = r.people.find((p: any) => p.full_name === 'Counsellor Kiran');
    expect(me.started).toBeGreaterThanOrEqual(5); expect(me.read).toBeGreaterThanOrEqual(1); expect(me.delivered).toBeGreaterThanOrEqual(1);
    expect(me.replied).toBeGreaterThanOrEqual(2); expect(me.workshops).toBeGreaterThanOrEqual(1);
    expect(r.sources).toMatchObject({ delivered: 'meta', read: 'meta', replied: 'ours', workshops: 'estimate' });
    expect((await other.admin.get('/api/bots/outreach/results')).body.data.people).toEqual([]);
  });
});

describe('school workshops', () => {
  it('offers free dates from the calendar: chosen weekdays, no holidays, no full days', async () => {
    expect((await w.admin.put('/api/workshops/settings', { days: [1, 3], per_day: 1, lead_days: 2, horizon_days: 40 })).status).toBe(200);
    let free = (await w.admin.get('/api/workshops/free-dates?max=30')).body.data;
    expect(free.length).toBeGreaterThan(5);
    expect(free.every((d: any) => [1, 3].includes(new Date(`${d.date}T00:00:00Z`).getUTCDay()))).toBe(true);
    const [first, second] = free;
    await exec(`INSERT INTO closures (id, org_id, branch_id, title, from_date, to_date, status, created_by) VALUES ($1,$2,NULL,'Sankranti',$3,$3,'active',NULL)`, [newId(), w.orgId, first.date]);
    const b = await w.admin.post('/api/workshops', { school_name: 'Model School', workshop_date: second.date, status: 'confirmed' });
    expect(b.status).toBe(201);
    free = (await w.admin.get('/api/workshops/free-dates?max=30')).body.data.map((d: any) => d.date);
    expect(free).not.toContain(first.date); expect(free).not.toContain(second.date);
    const full = await w.admin.post('/api/workshops', { school_name: 'Late School', workshop_date: second.date });
    expect(full.status).toBe(409); expect(full.body.error.code).toBe('DAY_FULL');
    expect((await w.admin.post('/api/workshops', { school_name: 'Late School', workshop_date: second.date, force: true })).status).toBe(201);
    expect((await w.admin.put('/api/workshops/settings', { days: [], per_day: 1, lead_days: 2, horizon_days: 40 })).status).toBe(400);
    expect((await co.put('/api/workshops/settings', { days: [1], per_day: 1, lead_days: 2, horizon_days: 40 })).status).toBe(200);   // counsellors manage CRM
  });

  it('a quote makes a Razorpay link, sends it only inside the window, and only the signed webhook marks it paid', async () => {
    const ph = `+91${mobile()}`; await start({ phone: ph });
    const ws = (await w.admin.post('/api/workshops', { school_name: 'Abhyas High School, Miryalaguda', contact_name: 'Lakshmi Reddy', phone: ph })).body.data;
    let q = await w.admin.post(`/api/workshops/${ws.id}/quote`, { price_per_student: 350, students: 240, note: 'Kits included.' });
    expect(q.status).toBe(200);
    expect(q.body.data.total_paise).toBe(8_400_000); expect(q.body.data.whatsapp).toMatchObject({ sent: false, reason: 'window_closed' });
    expect(q.body.data.message).toContain('240 students × ₹350'); expect(q.body.data.message).toContain(q.body.data.pay_url);
    expect(fake.links.at(-1)).toMatchObject({ amountPaise: 8_400_000 });
    // they write: the window opens, a new quote cancels the old link and goes into the chat
    await wa(ph, 'Please send the quote');
    const oldLink = (await queryOne(`SELECT provider_link_id FROM school_workshops WHERE id = $1`, [ws.id]))!.provider_link_id;
    const before = sentTo(ph).length;
    q = await w.admin.post(`/api/workshops/${ws.id}/quote`, { price_per_student: 300, students: 240 });
    expect(q.body.data.whatsapp.sent).toBe(true); expect(fake.cancelled).toContain(oldLink);
    expect(sentTo(ph).slice(before)[0]!.body.text.body).toContain('₹72,000');
    let row = await queryOne(`SELECT pay_status, status, provider_link_id FROM school_workshops WHERE id = $1`, [ws.id]);
    expect(row).toMatchObject({ pay_status: 'link_sent', status: 'requested' });
    // a bad signature changes nothing
    const bad = await request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', 'deadbeef').send(JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: row!.provider_link_id } } } }));
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect((await queryOne(`SELECT pay_status FROM school_workshops WHERE id = $1`, [ws.id]))!.pay_status).toBe('link_sent');
    const paid = { event: 'payment_link.paid', payload: { payment_link: { entity: { id: row!.provider_link_id, amount_paid: 7_200_000, status: 'paid' } }, payment: { entity: { id: `pay_${uniq()}`, amount: 7_200_000, method: 'upi' } } } };
    expect((await hook(paid)).body.data.outcome).toBe('workshop_paid');
    expect((await hook(paid)).body.data.outcome).toBe('duplicate');
    row = await queryOne(`SELECT pay_status, status, paid_paise FROM school_workshops WHERE id = $1`, [ws.id]);
    expect(row).toMatchObject({ pay_status: 'paid', status: 'confirmed' }); expect(Number(row!.paid_paise)).toBe(7_200_000);
    expect(sentTo(ph).at(-1)!.body.text.body).toContain('Payment of ₹72,000 received');
    expect((await queryOne(`SELECT title FROM notifications WHERE org_id = $1 AND kind = 'workshop.paid' ORDER BY created_at DESC LIMIT 1`, [w.orgId]))!.title).toContain('paid ₹72,000');
    expect((await w.admin.post(`/api/workshops/${ws.id}/quote`, { price_per_student: 1, students: 1 })).body.error.code).toBe('PAID');
    expect((await other.admin.post(`/api/workshops/${ws.id}/quote`, { price_per_student: 1, students: 1 })).status).toBe(404);
  });

  it('without Razorpay keys no quote is made', async () => {
    const ws = (await w.admin.post('/api/workshops', { school_name: 'No Keys School' })).body.data;
    const saved = env.RAZORPAY_KEY_ID; (env as any).RAZORPAY_KEY_ID = '';
    const r = await w.admin.post(`/api/workshops/${ws.id}/quote`, { price_per_student: 300, students: 10 });
    (env as any).RAZORPAY_KEY_ID = saved;
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('NOT_CONFIGURED');
    expect((await queryOne(`SELECT pay_status FROM school_workshops WHERE id = $1`, [ws.id]))!.pay_status).toBe('none');
  });

  it('the report afterwards marks it done and sends the counts, photos and an invitation to book again', async () => {
    const ph = `+91${mobile()}`; await start({ phone: ph });
    const ws = (await w.admin.post('/api/workshops', { school_name: 'Report School', phone: ph, status: 'confirmed' })).body.data;
    let r = await w.admin.post(`/api/workshops/${ws.id}/report`, { students_attended: 212, certificates_issued: 212, note: 'Team 7B won.', photos: ['https://cdn.example.com/a.jpg'] });
    expect(r.status).toBe(200); expect(r.body.data.whatsapp).toMatchObject({ sent: false, reason: 'window_closed' });
    expect(r.body.data.message).toContain('212 students took part'); expect(r.body.data.message).toMatch(/book the next workshop, or recommend us/);
    expect(await queryOne(`SELECT status, report_sent_at FROM school_workshops WHERE id = $1`, [ws.id])).toMatchObject({ status: 'done', report_sent_at: null });
    await wa(ph, 'Thank you!');
    const before = sentTo(ph).length;
    r = await w.admin.post(`/api/workshops/${ws.id}/report`, { students_attended: 212, certificates_issued: 210, photos: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg'] });
    expect(r.body.data.whatsapp.sent).toBe(true);
    const out = sentTo(ph).slice(before);
    expect(out.map((s) => s.body.type)).toEqual(['text', 'image', 'image']);
    expect(out[1]!.body.image.link).toBe('https://cdn.example.com/a.jpg');
    expect((await queryOne(`SELECT report_sent_at FROM school_workshops WHERE id = $1`, [ws.id]))!.report_sent_at).not.toBeNull();
    expect((await w.admin.post(`/api/workshops/${ws.id}/report`, { students_attended: 1, certificates_issued: 1, photos: ['http://insecure.example.com/a.jpg'] })).status).toBe(400);
  });

  it('lists, filters and keeps organizations apart', async () => {
    const all = (await w.admin.get('/api/workshops')).body.data;
    expect(all.length).toBeGreaterThan(3);
    expect((await w.admin.get('/api/workshops?status=done')).body.data.every((x: any) => x.status === 'done')).toBe(true);
    expect((await other.admin.get('/api/workshops')).body.data).toEqual([]);
    expect((await other.admin.get(`/api/workshops/${all[0].id}`)).status).toBe(404);
  });
});
