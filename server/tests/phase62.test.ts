import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender } from '../src/modules/comms/aisensy.js';
import { handleMetaBody } from '../src/modules/engage/webhook.js';
import { loadConn } from '../src/modules/engage/connections.js';

/** Phase 62: keywords & auto-replies, usage & spend, business profile, tags, API campaigns, e-mail campaigns. */
let srv: http.Server; let w: World; let other: World; let connId = ''; let pnid = ''; let tpl = '';
const session: { to: string; m: any }[] = []; const graphCalls: { method: string; path: string; body: any }[] = [];
let profile: Record<string, unknown> = { about: 'Robotics for kids', address: 'Hyderabad', description: '', email: '', websites: ['https://robokalam.com'], vertical: 'EDU', profile_picture_url: 'https://x.test/p.jpg' };
const texts = (phone: string) => session.filter((s) => s.to === phone).map((s) => s.m.text ?? s.m.body ?? '');
const wa = (phone: string, text: string) => processInbound([{ providerId: `wamid.${uniq()}`, phone: phone.replace('+', ''), text, replyId: null, name: 'Asha', orgId: w.orgId, connectionId: connId }]);
const auto = (b: Record<string, unknown>) => w.admin.put('/api/engage/auto-settings', { optout_keywords: [], optin_keywords: [], optout_reply: null, optin_reply: null, welcome_on: false, welcome_text: null, away_on: false, away_text: null, auto_gap_hours: 12, budget_monthly: null, ...b });
const saved = { host: env.SMTP_HOST, from: env.SMTP_FROM };

beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      const send = (status: number, j: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const u = new URL(req.url!, 'http://x'); const p = u.pathname.split('/').slice(2);
      graphCalls.push({ method: req.method!, path: u.pathname + u.search, body });
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'whatsapp_business_profile') {
        if (req.method === 'GET') return send(200, { data: [profile] });
        if (String(body.about ?? '').includes('reject')) return send(400, { error: { message: 'Param about is invalid', code: 100 } });
        const { messaging_product: _m, ...rest } = body; profile = { ...profile, ...rest }; return send(200, { success: true });
      }
      if (p[1] === 'messages') return send(200, { messages: [{ id: `wamid.p62.${uniq()}` }] });
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 62626', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(srv.address() as any).port}`;
  setSessionSender(async (to, m) => { session.push({ to, m }); return { ok: true, providerId: `wamid.s.${uniq()}` } as any; });
  w = await buildWorld(); other = await buildWorld();
  pnid = String(7_000_000 + Math.floor(Math.random() * 3e6)) + String(Date.now()).slice(-5);
  const c = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '777000162', phone_number_id: pnid, token: `EAAG${'e'.repeat(40)}` });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body)); connId = c.body.data.id;
  tpl = newId();
  await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status, connection_id, meta_template_id, language, category, components, meta_status)
      VALUES ($1,$2,'p62_order','p62_order','utility','Hi {{1}}, your order is ready','["1"]','active',$3,'99062','en','UTILITY',$4,'APPROVED')`, [tpl, w.orgId, connId, JSON.stringify([{ type: 'BODY', text: 'Hi {{1}}, your order is ready' }])]);
  // never in office hours, so the away message can be tested at any time of day
  await exec(`UPDATE organizations SET office_days = '1,2,3,4,5,6,7', office_open = '00:00', office_close = '00:00' WHERE id = $1`, [w.orgId]);
});
afterAll(async () => {
  srv.close(); setSessionSender(null); (env as any).SMTP_HOST = saved.host; (env as any).SMTP_FROM = saved.from;
  await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]);
});

describe('keywords and auto-replies', () => {
  it('checks what is saved and belongs to one organization', async () => {
    const g = await w.admin.get('/api/engage/auto-settings'); expect(g.status).toBe(200);
    expect(g.body.data).toMatchObject({ welcome_on: false, away_on: false, optout_keywords: [], auto_gap_hours: 12 }); expect(g.body.data.built_in.optout).toContain('stop');
    expect((await auto({ welcome_on: true })).status).toBe(400);                                   // no text
    expect((await auto({ optout_keywords: ['subscribe'] })).status).toBe(400);                     // a built-in opt-in word
    expect((await auto({ optout_keywords: ['band karo'], optin_keywords: ['band karo'] })).status).toBe(400);
    const t = client(await login(w.teachers.t1.email)); expect((await t.put('/api/engage/auto-settings', {})).status).toBe(403);
    const s = await auto({ optout_keywords: ['Band Karo!', 'stop'], optin_keywords: ['shuru'], optout_reply: 'You will not get messages from us. Reply SHURU to join again.' });
    expect(s.status, JSON.stringify(s.body)).toBe(200); expect(s.body.data.optout_keywords).toEqual(['band karo']);   // normalised; "stop" is built in
    expect((await other.admin.get('/api/engage/auto-settings')).body.data.optout_keywords).toEqual([]);
  });
  it('opts out on the organization\'s own word, confirms once, and opts back in', async () => {
    const ph = `+91${mobile()}`;
    await wa(ph, 'Band karo!!');
    expect(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph])).toBeTruthy();
    expect(texts(ph)).toEqual(['You will not get messages from us. Reply SHURU to join again.']);
    await wa(ph, 'stop'); expect(texts(ph)).toHaveLength(1);                                       // the confirmation is sent once a day at most
    await wa(ph, 'shuru');
    expect(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph])).toBeFalsy();
    // another organization's words mean nothing here
    const ph2 = `+91${mobile()}`; await exec(`UPDATE wa_engage_settings SET optout_keywords = NULL WHERE org_id = $1`, [w.orgId]);
    await wa(ph2, 'band karo');
    expect(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph2])).toBeFalsy();
  });
  it('welcomes a new contact once, then sends the away message outside office hours at most once per gap', async () => {
    expect((await auto({ welcome_on: true, welcome_text: 'Hi {name}, thanks for writing to Robo Academy!' })).status).toBe(200);
    const ph = `+91${mobile()}`;
    await wa(ph, 'hello'); expect(texts(ph)).toEqual(['Hi Asha, thanks for writing to Robo Academy!']);
    await wa(ph, 'are you there?'); expect(texts(ph)).toHaveLength(1);                             // not new any more, away is off
    expect((await auto({ welcome_on: true, welcome_text: 'Hi!', away_on: true, away_text: 'We are closed now and will reply in the morning.', auto_gap_hours: 6 })).status).toBe(200);
    await wa(ph, 'hello again'); expect(texts(ph).at(-1)).toBe('We are closed now and will reply in the morning.');
    await wa(ph, 'and again'); expect(texts(ph)).toHaveLength(2);
    // a chat a person is handling gets no auto-reply
    const ph2 = `+91${mobile()}`; await wa(ph2, 'first'); const n = texts(ph2).length;
    await exec(`UPDATE wa_contacts SET paused_until = DATE_ADD(NOW(3), INTERVAL 1 HOUR) WHERE org_id = $1 AND phone = $2`, [w.orgId, ph2]);
    await exec(`DELETE FROM wa_auto_reply_log WHERE org_id = $1 AND phone = $2 AND kind = 'away'`, [w.orgId, ph2]);
    await wa(ph2, 'second'); expect(texts(ph2)).toHaveLength(n);
    await auto({});
  });
});

describe('usage and spend', () => {
  it('keeps what Meta reports for each message and estimates from the rate card', async () => {
    const at = Math.floor(Date.now() / 1000); const month = new Date().toISOString().slice(0, 7);
    const st = (id: string, category: string, billable: boolean, status = 'sent') => ({ id, status, timestamp: String(at), recipient_id: `91${mobile()}`, pricing: { billable, pricing_model: 'PMP', category, type: billable ? 'regular' : 'free_customer_service' } });
    const ids = [`wamid.b1.${uniq()}`, `wamid.b2.${uniq()}`, `wamid.b3.${uniq()}`];
    await handleMetaBody({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: pnid }, statuses: [st(ids[0]!, 'marketing', true), st(ids[1]!, 'utility', true), st(ids[2]!, 'service', false)] } }] }] }, null);
    await handleMetaBody({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: pnid }, statuses: [st(ids[0]!, 'marketing', true, 'delivered')] } }] }] }, null);   // the same message again
    const u0 = (await w.admin.get(`/api/engage/usage?month=${month}`)).body.data;
    expect(u0.categories.find((c: any) => c.category === 'marketing')).toMatchObject({ billable: 1, free: 0 });
    expect(u0.categories.find((c: any) => c.category === 'service')).toMatchObject({ billable: 0, free: 1 });
    expect(u0.estimate.complete).toBe(false);                                                       // no rates entered yet
    for (const [category, price] of [['MARKETING', 0.8], ['UTILITY', 0.12]] as const) expect((await w.admin.post('/api/engage/rate-cards', { market: '*', category, price, currency: 'INR', effective_from: '2026-01-01' })).status).toBeLessThan(300);
    const u = (await w.admin.get(`/api/engage/usage?month=${month}`)).body.data;
    expect(u.estimate).toMatchObject({ amount: 0.92, currency: 'INR', complete: true }); expect(u.basis).toContain('estimate');
    expect((await other.admin.get(`/api/engage/usage?month=${month}`)).body.data.categories).toEqual([]);
    expect((await w.admin.get('/api/engage/usage?month=2026-13')).status).toBe(400);
  });
  it('alerts the team once when the estimate reaches the monthly budget', async () => {
    expect((await auto({ budget_monthly: 1 })).status).toBe(200);
    const at = Math.floor(Date.now() / 1000);
    await handleMetaBody({ entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: pnid }, statuses: [{ id: `wamid.b4.${uniq()}`, status: 'sent', timestamp: String(at), recipient_id: `91${mobile()}`, pricing: { billable: true, pricing_model: 'PMP', category: 'marketing', type: 'regular' } }] } }] }] }, null);
    await new Promise((r) => setTimeout(r, 400));
    const n = await query(`SELECT title FROM notifications WHERE org_id = $1 AND kind = 'engage.budget'`, [w.orgId]);
    expect(n.length).toBeGreaterThan(0); expect((await queryOne(`SELECT budget_alerted FROM wa_engage_settings WHERE org_id = $1`, [w.orgId])).budget_alerted).toBe(new Date().toISOString().slice(0, 7));
    await auto({});
  });
});

describe('business profile', () => {
  it('reads from Meta and saves to Meta, and only for Meta numbers of the organization', async () => {
    const g = await w.admin.get(`/api/engage/numbers/${connId}/profile`); expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body.data).toMatchObject({ about: 'Robotics for kids', vertical: 'EDU', websites: ['https://robokalam.com'] });
    expect((await w.admin.put(`/api/engage/numbers/${connId}/profile`, { about: 'x'.repeat(140), vertical: 'EDU' })).status).toBe(400);
    expect((await w.admin.put(`/api/engage/numbers/${connId}/profile`, { about: 'Hi', vertical: 'EDU', websites: ['ftp://a.b'] })).status).toBe(400);
    const p = await w.admin.put(`/api/engage/numbers/${connId}/profile`, { about: 'Robotics & coding for kids', address: 'Banjara Hills', description: 'Weekend classes', email: 'hello@robo.test', websites: ['https://robo.test'], vertical: 'EDU' });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(graphCalls.find((c) => c.method === 'POST' && c.path.includes('whatsapp_business_profile'))?.body).toMatchObject({ messaging_product: 'whatsapp', about: 'Robotics & coding for kids' });
    expect((await w.admin.get(`/api/engage/numbers/${connId}/profile`)).body.data.about).toBe('Robotics & coding for kids');
    const bad = await w.admin.put(`/api/engage/numbers/${connId}/profile`, { about: 'please reject', vertical: 'EDU' }); expect(bad.status).toBe(400); expect(bad.body.error.message).toContain('Meta did not save');
    expect((await other.admin.get(`/api/engage/numbers/${connId}/profile`)).status).toBe(404);
    expect(JSON.stringify(g.body)).not.toContain('EAAG');
    expect(await loadConn(connId)).toBeTruthy();
  });
});

describe('tags', () => {
  it('counts, renames (merging) and removes tags across contacts', async () => {
    const a = `+91${mobile()}`; const b = `+91${mobile()}`;
    await w.admin.post('/api/engage/contacts', { phone: a, name: 'A', labels: ['hot', 'fees'] }); await w.admin.post('/api/engage/contacts', { phone: b, name: 'B', labels: ['Hot lead'] });
    const t = (await w.admin.get('/api/engage/tags')).body.data; expect(t).toEqual(expect.arrayContaining([{ name: 'hot', contacts: 1 }, { name: 'Hot lead', contacts: 1 }]));
    const r = await w.admin.post('/api/engage/tags/rename', { from: 'hot', to: 'Hot lead' }); expect(r.body.data.changed).toBe(1);
    expect((await w.admin.get('/api/engage/tags')).body.data.find((x: any) => x.name === 'Hot lead').contacts).toBe(2);
    expect(JSON.parse((await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, a])).labels)).toEqual(['Hot lead', 'fees']);
    await w.admin.post('/api/engage/tags/remove', { name: 'Hot lead' });
    expect((await w.admin.get('/api/engage/tags')).body.data.find((x: any) => x.name === 'Hot lead')).toBeUndefined();
    expect((await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, b])).labels).toBeNull();
    expect((await other.admin.get('/api/engage/tags')).body.data).toEqual([]);
  });
});

describe('API campaigns', () => {
  it('sends a named template through the API, keeps a report, and can be paused', async () => {
    expect((await w.admin.post('/api/engage/api-campaigns', { name: 'order ready!', template_id: tpl })).status).toBe(400);
    const c = await w.admin.post('/api/engage/api-campaigns', { name: 'order_ready', template_id: tpl }); expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect((await w.admin.post('/api/engage/api-campaigns', { name: 'order_ready', template_id: tpl })).status).toBe(409);
    const k = await w.admin.post('/api/engage/dev/api-keys', { name: 'Shop app', scopes: ['messages:send'] }); const key = k.body.data.key;
    const ph = `+91${mobile()}`;
    const s = await request(app).post('/api/v1/campaigns/order_ready/send').set('Authorization', `Bearer ${key}`).send({ phone: ph, values: ['Asha'] });
    expect(s.status, JSON.stringify(s.body)).toBe(202); expect(s.body.data.message_id).toMatch(/^wamid\.p62\./);
    expect((await request(app).post('/api/v1/campaigns/order_ready/send').set('Authorization', `Bearer ${key}`).send({ phone: ph, values: [] })).status).toBe(400);   // wrong number of values
    expect((await request(app).post('/api/v1/campaigns/nope/send').set('Authorization', `Bearer ${key}`).send({ phone: ph, values: ['x'] })).status).toBe(404);
    await (await import('../src/modules/engage/webhook.js')).applyStatus(s.body.data.message_id, 'delivered', new Date(), null);
    const list = (await w.admin.get('/api/engage/api-campaigns')).body.data[0]; expect(list).toMatchObject({ name: 'order_ready', sent: 1, failed: 1, delivered: 1, template_approved: true });
    const sends = (await w.admin.get(`/api/engage/api-campaigns/${c.body.data.id}/sends`)).body.data; expect(sends).toHaveLength(2); expect(sends[0].phone).toContain('•');
    expect((await w.admin.patch(`/api/engage/api-campaigns/${c.body.data.id}`, { status: 'paused' })).status).toBe(200);
    expect((await request(app).post('/api/v1/campaigns/order_ready/send').set('Authorization', `Bearer ${key}`).send({ phone: ph, values: ['A'] })).status).toBe(409);
    const theirs = await other.admin.post('/api/engage/dev/api-keys', { name: 'Theirs', scopes: ['messages:send'] });
    expect((await request(app).post('/api/v1/campaigns/order_ready/send').set('Authorization', `Bearer ${theirs.body.data.key}`).send({ phone: ph, values: ['A'] })).status).toBe(404);
    expect((await other.admin.get(`/api/engage/api-campaigns/${c.body.data.id}/sends`)).status).toBe(404);
  });
});

describe('e-mail campaigns', () => {
  it('refuses to send without e-mail set up, then queues one e-mail per opted-in contact with the tag', async () => {
    const tag = `e${uniq()}`.slice(0, 20); const people = [0, 1, 2].map(() => `+91${mobile()}`);
    for (const [i, ph] of people.entries()) await w.admin.post('/api/engage/contacts', { phone: ph, name: `Parent ${i}`, email: `p62.${i}.${uniq()}@mail.test`, labels: [tag], ...(i < 2 ? { opt_in_purpose: 'News' } : {}) });
    const pv = await w.admin.post('/api/engage/email-campaigns/preview', { label: tag, opted_in_only: true }); expect(pv.body.data.people).toBe(2);
    expect((await w.admin.post('/api/engage/email-campaigns', { name: 'News', subject: 'Hi', body: 'Hello there', button_label: 'Open' })).status).toBe(400);   // a button needs a link
    const c = await w.admin.post('/api/engage/email-campaigns', { name: 'Summer camp', subject: 'Summer robotics camp', body: 'Hi {name},\n\nOur summer camp opens next week.', button_label: 'Book a seat', button_url: 'https://robo.test/camp', label: tag, opted_in_only: true });
    expect(c.status, JSON.stringify(c.body)).toBe(201); const id = c.body.data.id;
    (env as any).SMTP_HOST = undefined; (env as any).SMTP_FROM = undefined;
    const no = await w.admin.post(`/api/engage/email-campaigns/${id}/send`, {}); expect(no.status).toBe(400); expect(no.body.error.message).toContain('not set up');
    expect((await queryOne(`SELECT status FROM engage_email_campaigns WHERE id = $1`, [id])).status).toBe('draft');
    (env as any).SMTP_HOST = 'smtp.test'; (env as any).SMTP_FROM = 'office@centre.test';
    const s = await w.admin.post(`/api/engage/email-campaigns/${id}/send`, {}); expect(s.status, JSON.stringify(s.body)).toBe(200); expect(s.body.data).toMatchObject({ queued: 2, skipped: 0 });
    const mails = await query(`SELECT to_email, body_text FROM email_outbox WHERE dedupe_key LIKE $1`, [`ecamp:${id}:%`]); expect(mails).toHaveLength(2);
    expect(mails[0].body_text).toMatch(/Hi Parent \d/); expect(mails[0].body_text).toContain('unsubscribe');
    expect((await w.admin.post(`/api/engage/email-campaigns/${id}/send`, {})).status).toBe(409);
    expect((await w.admin.put(`/api/engage/email-campaigns/${id}`, { name: 'x', subject: 'x', body: 'xxxxx' })).status).toBe(409);
    const list = (await w.admin.get('/api/engage/email-campaigns')).body; expect(list.meta.email_configured).toBe(true); expect(list.data.find((x: any) => x.id === id).outbox.pending).toBe(2);
    expect((await other.admin.post(`/api/engage/email-campaigns/${id}/send`, {})).status).toBe(404);
    const t = client(await login(w.teachers.t1.email)); expect((await t.post('/api/engage/email-campaigns', { name: 'x', subject: 'xx', body: 'xxxxx' })).status).toBe(403);
  });
});
