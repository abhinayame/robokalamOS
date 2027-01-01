import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, uniq, type World } from './helpers.js';
import { runConnectionMonitorOnce } from '../src/modules/engage/connections.js';

/** Phase 38: each organization's own WhatsApp numbers, routing by number, delivery status, templates with Meta, consent and the overview. */
let srv: http.Server; let calls: { method: string; url: string; auth: string | undefined; body: any }[] = [];
const T = { good: `EAAG${'x'.repeat(40)}`, other: `EAAH${'y'.repeat(40)}`, bad: `EAAB${'z'.repeat(40)}` };
let templates: any[] = [];
let n = 0;
beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return { raw: b.length }; } })();
      calls.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body });
      const send = (status: number, j: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.headers.authorization === `Bearer ${T.bad}`) return send(401, { error: { code: 190, message: `Invalid OAuth access token ${T.bad}` } });
      const u = new URL(req.url!, 'http://x'); const p = u.pathname.split('/').slice(2);       // drop the version
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'message_templates' && req.method === 'GET') return send(200, { data: templates, paging: {} });
      if (p[1] === 'message_templates' && req.method === 'POST') return send(200, { id: `55${++n}`, status: 'PENDING', category: body.category });
      if (p[1] === 'message_templates' && req.method === 'DELETE') return send(200, { success: true });
      if (p[1] === 'messages') return send(200, { messages: [{ id: `wamid.out.${++n}` }] });
      if (p[1] === 'uploads' && req.method === 'POST') return send(200, { id: 'upload:sample1' });
      if (p[0] === 'upload:sample1' && req.method === 'POST') return send(200, { h: '4::sample-handle' });
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 11111', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED', code_verification_status: 'VERIFIED' });
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(srv.address() as any).port}`;
  w = await buildWorld(); other = await buildWorld();
});
afterAll(async () => { srv.close(); await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]); });

let w: World; let other: World;
const pnid = () => String(1000000 + Math.floor(Math.random() * 8_000_000)) + String(Date.now()).slice(-6);
const sign = (raw: string, secret: string) => `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
const hook = (url: string, b: object, secret: string) => { const raw = JSON.stringify(b); return request(app).post(url).set('Content-Type', 'application/json').set('x-hub-signature-256', sign(raw, secret)).send(raw); };
const msg = (phoneNumberId: string, from: string, text: string, id = `wamid.in.${uniq()}`) => ({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { metadata: { phone_number_id: phoneNumberId }, contacts: [{ wa_id: from, profile: { name: 'Meera' } }], messages: [{ from, id, type: 'text', text: { body: text } }] } }] }] });
const status = (phoneNumberId: string, id: string, st: string, ts: number) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: phoneNumberId }, statuses: [{ id, status: st, timestamp: String(ts), ...(st === 'failed' ? { errors: [{ code: 131026, title: 'Message undeliverable' }] } : {}) }] } }] }] });

describe('connecting numbers', () => {
  it('checks the details with Meta, stores the token encrypted, and keeps one owner per number', async () => {
    const id = pnid();
    const bad = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '444000111', phone_number_id: id, token: T.bad });
    expect(bad.status).toBe(409); expect(bad.body.error.code).toBe('META_REJECTED'); expect(JSON.stringify(bad.body)).not.toContain(T.bad);
    expect((await w.admin.post('/api/engage/connections', { label: 'Main', phone_number_id: id, token: T.good })).status).toBe(400);   // Meta needs the account id too
    const r = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '444000111', phone_number_id: id, token: T.good, app_secret: 'own-app-secret-123456' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ label: 'Main', status: 'connected', is_default: true, quality_rating: 'GREEN', messaging_tier: 'TIER_1K', name_status: 'APPROVED', display_phone: '+91 90000 11111', own_app_secret: true, webhooks_subscribed: true });
    expect(r.body.data.token_hint).toBe('EAAG…xxxx'); expect(JSON.stringify(r.body)).not.toContain(T.good); expect(r.body.data.webhook_url).toContain(`/api/webhooks/meta/c/${r.body.data.id}`);
    const row = await queryOne(`SELECT token_enc, app_secret_enc FROM wa_connections WHERE id = $1`, [r.body.data.id]);
    expect(row.token_enc).toMatch(/^v1\./); expect(row.token_enc).not.toContain('xxxx'); expect(row.app_secret_enc).toMatch(/^v1\./);
    const taken = await other.admin.post('/api/engage/connections', { label: 'Theirs', waba_id: '444000222', phone_number_id: id, token: T.other });
    expect(taken.status).toBe(409); expect(taken.body.error.code).toBe('NUMBER_TAKEN');
    const list = await w.admin.get('/api/engage/connections'); expect(list.body.data.connections).toHaveLength(1); expect(list.body.data.connections[0].verify_token).toBeTruthy();
    // only Engage managers connect numbers; teachers cannot even see them
    const t1 = client(await login(w.teachers.t1.email));
    expect((await t1.get('/api/engage/connections')).status).toBe(403);
    expect((await t1.post('/api/engage/connections', { label: 'x', waba_id: '1234567', phone_number_id: pnid(), token: T.good })).status).toBe(403);
    // other organizations never see this number
    expect((await other.admin.get('/api/engage/connections')).body.data.connections).toHaveLength(0);
    expect((await other.admin.post(`/api/engage/connections/${r.body.data.id}/check`, {})).status).toBe(404);
  });

  it('runs diagnostics, reconnects with a new token and disconnects (the number is then free)', async () => {
    const id = pnid();
    const c = (await other.admin.post('/api/engage/connections', { label: 'Branch 2', waba_id: '555000111', phone_number_id: id, token: T.other })).body.data;
    const d = await other.admin.post(`/api/engage/connections/${c.id}/check`, {});
    expect(d.status).toBe(200); const keys = Object.fromEntries(d.body.data.checks.map((x: any) => [x.key, x.ok]));
    expect(keys).toMatchObject({ token: true, name: true, quality: true, tier: true, expiry: true, subscribed: true, templates: false });
    expect((await other.admin.put(`/api/engage/connections/${c.id}`, { token: T.bad })).body.error.code).toBe('META_REJECTED');
    expect((await other.admin.put(`/api/engage/connections/${c.id}`, { token: T.good, label: 'Branch two' })).body.data).toMatchObject({ label: 'Branch two', status: 'connected', token_hint: 'EAAG…xxxx' });
    expect((await other.admin.post(`/api/engage/connections/${c.id}/disconnect`, {})).status).toBe(200);
    const row = await queryOne(`SELECT status, token_enc FROM wa_connections WHERE id = $1`, [c.id]); expect(row).toMatchObject({ status: 'disconnected', token_enc: null });
    expect((await w.admin.post('/api/engage/connections', { label: 'Now ours', waba_id: '555000111', phone_number_id: id, token: T.good })).status).toBe(201);
    const audit = await query(`SELECT action FROM audit_logs WHERE org_id = $1 AND action LIKE 'engage.number%'`, [other.orgId]);
    expect(audit.map((a: any) => a.action)).toEqual(expect.arrayContaining(['engage.number_connected', 'engage.number_reconnected', 'engage.number_disconnected']));
  });
});

describe('messages on an organization\'s own number', () => {
  let conn: any; let id: string;
  beforeAll(async () => {
    id = pnid();
    conn = (await w.admin.post('/api/engage/connections', { label: 'Admissions', waba_id: '666000111', phone_number_id: id, token: T.other, app_secret: 'admissions-secret-123456' })).body.data;
    await w.admin.post(`/api/engage/connections/${conn.id}/default`, {});
    const b = await w.admin.post('/api/bots/flows', { name: `Hello ${uniq()}`, trigger_type: 'keyword', keywords: ['hello'], match_mode: 'exact', definition: { steps: [{ id: 's', type: 'message', text: 'Hi {name}! Welcome.', next: null }] } });
    await w.admin.post(`/api/bots/flows/${b.body.data.id}/active`, { active: true });
  });

  it('routes an incoming message to the organization that owns the number, and the bot answers from that number', async () => {
    const from = `9198${String(Date.now()).slice(-8)}`; calls = [];
    const r = await hook(`/api/webhooks/meta/c/${conn.id}`, msg(id, from, 'hello'), 'admissions-secret-123456');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const c = await queryOne(`SELECT org_id, name, connection_id FROM wa_contacts WHERE phone = $1`, [`+${from}`]);
    expect(c).toMatchObject({ org_id: w.orgId, name: 'Meera', connection_id: conn.id });
    expect(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE phone = $1 AND org_id = $2`, [`+${from}`, other.orgId])).toBeNull();
    const sent = calls.filter((x) => x.url.endsWith(`/${id}/messages`));
    expect(sent).toHaveLength(1); expect(sent[0]!.auth).toBe(`Bearer ${T.other}`); expect(sent[0]!.body).toMatchObject({ to: from, type: 'text', text: { body: 'Hi Meera! Welcome.' } });
    const out = await queryOne(`SELECT status, provider_message_id, connection_id FROM wa_conversation WHERE org_id = $1 AND phone = $2 AND direction = 'out'`, [w.orgId, `+${from}`]);
    expect(out).toMatchObject({ status: 'sent', connection_id: conn.id }); expect(out.provider_message_id).toMatch(/^wamid\.out\./);
    expect((await queryOne(`SELECT last_webhook_at FROM wa_connections WHERE id = $1`, [conn.id])).last_webhook_at).toBeTruthy();
    // the same event again is ignored (no second contact message, no second reply)
    const before = calls.length; const again = msg(id, from, 'hello', 'wamid.same.1');
    await hook(`/api/webhooks/meta/c/${conn.id}`, again, 'admissions-secret-123456'); await hook(`/api/webhooks/meta/c/${conn.id}`, again, 'admissions-secret-123456');
    expect(calls.length - before).toBe(1);
  });

  it('also routes through the server\'s shared webhook by phone number id, and rejects bad signatures and other numbers', async () => {
    const from = `9197${String(Date.now()).slice(-8)}`;
    expect((await hook('/api/webhooks/meta', msg(id, from, 'hi there'), env.META_APP_SECRET!)).status).toBe(200);
    expect(await queryOne(`SELECT org_id FROM wa_contacts WHERE phone = $1`, [`+${from}`])).toMatchObject({ org_id: w.orgId });
    expect((await hook(`/api/webhooks/meta/c/${conn.id}`, msg(id, from, 'x'), 'wrong-secret-0000000')).status).toBe(404);
    const r = await hook(`/api/webhooks/meta/c/${conn.id}`, msg('999999999', `9196${String(Date.now()).slice(-8)}`, 'x'), 'admissions-secret-123456');
    expect(r.body.data.engage.misrouted).toBe(1);
    expect((await request(app).get(`/api/webhooks/meta/c/${conn.id}`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': conn.verify_token, 'hub.challenge': '777' })).text).toBe('777');
    expect((await request(app).get(`/api/webhooks/meta/c/${conn.id}`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope-nope-nope', 'hub.challenge': '1' })).status).toBe(403);
  });

  it('team replies go out from the number the person wrote to, and statuses only move forward', async () => {
    const from = `9195${String(Date.now()).slice(-8)}`;
    await hook(`/api/webhooks/meta/c/${conn.id}`, msg(id, from, 'Need fee details'), 'admissions-secret-123456');
    calls = [];
    const r = await w.admin.post(`/api/bots/inbox/${encodeURIComponent(`+${from}`)}/reply`, { text: 'Sharing them now.' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const sent = calls.find((x) => x.url.endsWith(`/${id}/messages`)); expect(sent?.auth).toBe(`Bearer ${T.other}`);
    const row = await queryOne(`SELECT id, provider_message_id FROM wa_conversation WHERE org_id = $1 AND phone = $2 AND direction = 'out' ORDER BY id DESC LIMIT 1`, [w.orgId, `+${from}`]);
    const t = Math.floor(Date.now() / 1000);
    for (const [st, dt] of [['delivered', 5], ['read', 9], ['delivered', 7]] as const) await hook(`/api/webhooks/meta/c/${conn.id}`, status(id, row.provider_message_id, st, t + dt), 'admissions-secret-123456');
    const after = await queryOne(`SELECT status, delivered_at, read_at FROM wa_conversation WHERE id = $1`, [row.id]);
    expect(after.status).toBe('read'); expect(after.delivered_at).toBeTruthy(); expect(after.read_at).toBeTruthy();
    // failure is recorded with the reason
    await w.admin.post(`/api/bots/inbox/${encodeURIComponent(`+${from}`)}/reply`, { text: 'One more thing' });
    const last = await queryOne(`SELECT id, provider_message_id FROM wa_conversation WHERE org_id = $1 AND phone = $2 AND direction = 'out' ORDER BY id DESC LIMIT 1`, [w.orgId, `+${from}`]);
    await hook('/api/webhooks/meta', status(id, last.provider_message_id, 'failed', t + 3), env.META_APP_SECRET!);
    expect(await queryOne(`SELECT status, error FROM wa_conversation WHERE id = $1`, [last.id])).toMatchObject({ status: 'failed', error: expect.stringContaining('131026') });
  });

  it('STOP opts the person out of this organization only, with a consent record; staff can record opt-in with a purpose', async () => {
    const from = `9194${String(Date.now()).slice(-8)}`;
    await hook(`/api/webhooks/meta/c/${conn.id}`, msg(id, from, 'STOP'), 'admissions-secret-123456');
    expect(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [w.orgId, `+${from}`])).toBeTruthy();
    expect(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [other.orgId, `+${from}`])).toBeNull();
    let k = (await w.admin.get(`/api/engage/consent?phone=${encodeURIComponent(`+${from}`)}`)).body.data;
    expect(k).toMatchObject({ opted_out: true }); expect(k.history[0]).toMatchObject({ status: 'opt_out', source: 'whatsapp_keyword' });
    expect((await w.admin.post('/api/engage/consent', { phone: `+${from}`, status: 'opt_in', source: 'paper_form', purpose: 'Admission updates' })).status).toBe(201);
    k = (await w.admin.get(`/api/engage/consent?phone=${encodeURIComponent(`+${from}`)}`)).body.data;
    expect(k.opted_out).toBe(false); expect(k.history[0]).toMatchObject({ status: 'opt_in', source: 'paper_form', purpose: 'Admission updates' });
    expect((await other.admin.get(`/api/engage/consent?phone=${encodeURIComponent(`+${from}`)}`)).body.data.history).toHaveLength(0);
  });

  it('syncs templates from Meta, submits new ones, follows status changes and sends approved ones', async () => {
    templates = [
      { id: '901', name: 'fee_reminder', language: 'en', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hi {{1}}, {{2}} is due.' }], quality_score: { score: 'GREEN' } },
      { id: '902', name: 'diwali_offer', language: 'hi', status: 'REJECTED', category: 'MARKETING', components: [{ type: 'BODY', text: 'शुभ दीपावली' }], rejected_reason: 'PROMOTIONAL' },
    ];
    const s = await w.admin.post('/api/engage/templates/sync', { connection_id: conn.id });
    expect(s.status, JSON.stringify(s.body)).toBe(200); expect(s.body.data).toMatchObject({ total: 2, added: 2 });
    expect((await w.admin.post('/api/engage/templates/sync', { connection_id: conn.id })).body.data).toMatchObject({ added: 0, updated: 2 });
    const list = (await w.admin.get('/api/engage/templates')).body.data;
    const fee = list.find((t: any) => t.meta_template_id === '901'); const diwali = list.find((t: any) => t.meta_template_id === '902');
    expect(fee).toMatchObject({ status: 'active', meta_status: 'APPROVED', category: 'UTILITY', variable_names: ['Value 1', 'Value 2'], number_label: 'Admissions' });
    expect(diwali).toMatchObject({ status: 'inactive', meta_status: 'REJECTED', rejection_reason: 'PROMOTIONAL', language: 'hi' });
    // create: variables need samples; buttons and footer are passed through
    expect((await w.admin.post('/api/engage/templates', { connection_id: conn.id, name: 'class_moved', language: 'en', category: 'UTILITY', body: 'Hi {{1}}, class moved to {{2}}.' })).status).toBe(400);
    calls = [];
    const c = await w.admin.post('/api/engage/templates', { connection_id: conn.id, name: 'class_moved', language: 'en', category: 'UTILITY', header: { format: 'TEXT', text: 'Class update' }, body: 'Hi {{1}}, class moved to {{2}}.', examples: ['Ravi', 'Saturday 10 am'], footer: 'Robo Academy', buttons: [{ type: 'QUICK_REPLY', text: 'OK' }, { type: 'URL', text: 'Timetable', url: 'https://robo.example/t' }] });
    expect(c.status, JSON.stringify(c.body)).toBe(201); expect(c.body.data.status).toBe('PENDING');
    const sub = calls.find((x) => x.method === 'POST' && x.url.includes('/666000111/message_templates'))!.body;
    expect(sub.components.map((x: any) => x.type)).toEqual(['HEADER', 'BODY', 'FOOTER', 'BUTTONS']); expect(sub.components[1].example.body_text).toEqual([['Ravi', 'Saturday 10 am']]);
    // approval arrives by webhook
    await hook(`/api/webhooks/meta/c/${conn.id}`, { object: 'whatsapp_business_account', entry: [{ id: '666000111', changes: [{ field: 'message_template_status_update', value: { event: 'APPROVED', message_template_id: Number(c.body.data.meta_template_id), message_template_name: 'class_moved', reason: 'NONE' } }] }] }, 'admissions-secret-123456');
    expect(await queryOne(`SELECT meta_status, status FROM whatsapp_templates WHERE meta_template_id = $1`, [c.body.data.meta_template_id])).toMatchObject({ meta_status: 'APPROVED', status: 'active' });   // usable straight away, no manual sync
    const told = await query(`SELECT title, link FROM notifications WHERE org_id = $1 AND kind = 'engage.template'`, [w.orgId]);
    expect(told.length).toBeGreaterThanOrEqual(1); expect(told[0]).toMatchObject({ title: 'Template class_moved (en) was approved by Meta ✅', link: '/engage/templates' });
    // send: approved only, values required, opted-out numbers refused, language from the template
    expect((await w.admin.post(`/api/engage/templates/${diwali.id}/send`, { to: '+919812345678', params: [] })).body.error.code).toBe('NOT_APPROVED');
    expect((await w.admin.post(`/api/engage/templates/${fee.id}/send`, { to: '+919812345678', params: ['Ravi'] })).status).toBe(400);
    calls = [];
    const ok = await w.admin.post(`/api/engage/templates/${fee.id}/send`, { to: '+919812345678', params: ['Ravi', 'Rs 2,500'] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(calls[0]!.body).toMatchObject({ type: 'template', template: { name: 'fee_reminder', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ text: 'Ravi' }, { text: 'Rs 2,500' }] }] } });
    await w.admin.post('/api/engage/consent', { phone: '+919812345678', status: 'opt_out', source: 'staff', purpose: 'Asked on a call' });
    expect((await w.admin.post(`/api/engage/templates/${fee.id}/send`, { to: '+919812345678', params: ['Ravi', 'x'] })).body.error.code).toBe('OPTED_OUT');
    // deleted at Meta: no longer usable after the next sync
    templates = templates.filter((t) => t.id !== '902');
    expect((await w.admin.post('/api/engage/templates/sync', { connection_id: conn.id })).body.data.removed).toBeGreaterThanOrEqual(1);
  });

  it('follows pauses, reinstatements and category changes, and syncs pending templates in the background when a webhook is missed', async () => {
    const make = async (name: string) => { const r = await w.admin.post('/api/engage/templates', { connection_id: conn.id, name, language: 'en', category: 'UTILITY', body: 'Hello {{1}}', examples: ['Ravi'] }); expect(r.status).toBe(201); return String(r.body.data.meta_template_id); };
    const ev = (id: string, field: string, value: object) => hook(`/api/webhooks/meta/c/${conn.id}`, { object: 'whatsapp_business_account', entry: [{ id: '666000111', changes: [{ field, value: { message_template_id: Number(id), ...value } }] }] }, 'admissions-secret-123456');
    const row = (id: string) => queryOne(`SELECT meta_status, status, category, rejection_reason FROM whatsapp_templates WHERE org_id = $1 AND meta_template_id = $2`, [w.orgId, id]);
    const a = await make(`batch_update_${uniq()}`.toLowerCase());
    await ev(a, 'message_template_status_update', { event: 'APPROVED', reason: 'NONE' }); expect(await row(a)).toMatchObject({ status: 'active' });
    await ev(a, 'message_template_status_update', { event: 'PAUSED', reason: 'LOW_QUALITY' }); expect(await row(a)).toMatchObject({ meta_status: 'PAUSED', status: 'inactive', rejection_reason: 'LOW_QUALITY' });
    await ev(a, 'message_template_status_update', { event: 'REINSTATED', reason: 'NONE' }); expect(await row(a)).toMatchObject({ meta_status: 'APPROVED', status: 'active', rejection_reason: null });
    await ev(a, 'template_category_update', { previous_category: 'UTILITY', new_category: 'MARKETING' }); expect(await row(a)).toMatchObject({ category: 'MARKETING', status: 'active' });
    // the other organization's copy is never touched by this number's webhooks
    expect(await queryOne(`SELECT COUNT(*) AS n FROM whatsapp_templates WHERE org_id = $1 AND meta_template_id = $2`, [other.orgId, a])).toMatchObject({ n: 0 });

    // a photo header: Meta first takes the sample file, then the template refers to it; codes templates are refused with a reason
    (env as any).META_APP_ID = '123456';
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).toString('base64'); calls = [];
    const ph = await w.admin.post('/api/engage/templates', { connection_id: conn.id, name: `camp_poster_${uniq()}`.toLowerCase(), language: 'te', category: 'MARKETING', header: { format: 'IMAGE', sample_base64: png, mime: 'image/png' }, body: 'Summer robotics camp from {{1}}!', examples: ['1 May'] });
    expect(ph.status, JSON.stringify(ph.body)).toBe(201);
    expect(calls.find((x) => x.method === 'POST' && x.url.includes('/message_templates'))!.body.components[0]).toEqual({ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['4::sample-handle'] } });
    // a codes (OTP) template goes to Meta in its fixed form: no wording of ours, a copy-code button, an optional expiry line
    calls = [];
    const otp = await w.admin.post('/api/engage/templates', { connection_id: conn.id, name: `login_code_${uniq()}`.toLowerCase(), language: 'en', category: 'AUTHENTICATION', code_expiry_minutes: 10 });
    expect(otp.status, JSON.stringify(otp.body)).toBe(201);
    expect(calls.find((x) => x.method === 'POST' && x.url.includes('/message_templates'))!.body.components).toEqual([
      { type: 'BODY', add_security_recommendation: true }, { type: 'FOOTER', code_expiration_minutes: 10 }, { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }] }]);
    expect((await queryOne(`SELECT body_preview, variable_names FROM whatsapp_templates WHERE meta_template_id = $1`, [otp.body.data.meta_template_id]))!.body_preview).toMatch(/is your verification code/);
    expect((await w.admin.post('/api/engage/templates', { connection_id: conn.id, name: 'no_body', language: 'en', category: 'UTILITY' })).status).toBe(400);

    // a webhook that never arrives: the background sync reads Meta for templates still waiting for review
    const b = await make(`exam_notice_${uniq()}`.toLowerCase());
    await exec(`UPDATE whatsapp_templates SET synced_at = DATE_SUB(NOW(3), INTERVAL 20 MINUTE) WHERE meta_template_id = $1`, [b]);
    templates = [...templates, { id: b, name: 'exam_notice', language: 'en', status: 'REJECTED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hello {{1}}' }], rejected_reason: 'INVALID_FORMAT' }];
    const { resetTemplateSync, runTemplateSyncOnce } = await import('../src/modules/engage/templates.js');
    resetTemplateSync(); calls = [];
    expect((await runTemplateSyncOnce()).synced).toBeGreaterThanOrEqual(1);
    expect(calls.some((x) => x.method === 'GET' && x.url.includes('/666000111/message_templates'))).toBe(true);
    expect(await row(b)).toMatchObject({ meta_status: 'REJECTED', status: 'inactive', rejection_reason: 'INVALID_FORMAT' });
    const told = await query(`SELECT title, body FROM notifications WHERE org_id = $1 AND kind = 'engage.template' ORDER BY created_at DESC`, [w.orgId]);
    expect(told.some((t: any) => /was rejected by Meta/.test(t.title) && /INVALID_FORMAT/.test(t.body))).toBe(true);
    // nothing waiting and the full sync done recently: the next pass reads nothing from Meta
    calls = []; await runTemplateSyncOnce(); expect(calls.filter((x) => x.url.includes('message_templates'))).toHaveLength(0);
  });

  it('every ready-made example on the New template form is accepted and follows Meta\'s wording rules', async () => {
    const src = new URL('../../web/src/pages/templateExamples.ts', import.meta.url).href;   // the web form's own list (outside the server's rootDir)
    const { TEMPLATE_EXAMPLES } = (await import(/* @vite-ignore */ src)) as { TEMPLATE_EXAMPLES: any[] };
    expect(TEMPLATE_EXAMPLES.length).toBeGreaterThanOrEqual(15);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).toString('base64'); (env as any).META_APP_ID = '123456';
    const seen = new Set<string>();
    for (const e of TEMPLATE_EXAMPLES) {
      const key = `${e.name}:${e.language}`; expect(seen.has(key), key).toBe(false); seen.add(key);
      const vars = [...e.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
      expect(vars, e.key).toEqual(vars.map((_, i) => i + 1));                          // {{1}}, {{2}} … in order
      expect(e.examples.length, e.key).toBe(vars.length);                               // a sample for each value
      if (e.category !== 'AUTHENTICATION') expect(e.body.trim(), e.key).not.toMatch(/^\{\{|\}\}$/);   // Meta: not at the start or the end (sign-in codes use Meta's own fixed wording)
      expect(e.body, e.key).not.toMatch(/\}\}\s*\{\{/);                                 // Meta: no two values side by side
      for (const b of e.buttons ?? []) expect(b.text.length, `${e.key} ${b.text}`).toBeLessThanOrEqual(25);
      if (e.category === 'MARKETING') expect(e.footer, e.key).toMatch(/STOP/);
      calls = [];
      const header = e.header.kind === 'TEXT' ? { format: 'TEXT', text: e.header.text } : e.header.kind === 'NONE' ? null : { format: e.header.kind, sample_base64: png, mime: 'image/png' };
      const r = await w.admin.post('/api/engage/templates', { connection_id: conn.id, name: `${e.name}_${uniq()}`.toLowerCase().slice(0, 500), language: e.language, category: e.category, header, body: e.body, examples: e.examples, footer: e.footer ?? null, buttons: e.buttons ?? [] });
      expect(r.status, `${e.key}: ${JSON.stringify(r.body)}`).toBe(201);
      const sent = calls.find((x) => x.method === 'POST' && x.url.includes('/message_templates'))!.body;
      if (e.category === 'AUTHENTICATION') { expect(sent.components.find((c: any) => c.type === 'BUTTONS').buttons[0].type, e.key).toBe('OTP'); continue; }   // Meta writes the code text itself
      expect(sent.components.find((c: any) => c.type === 'BODY').example?.body_text?.[0] ?? [], e.key).toEqual(e.examples);
    }
  });

  it('shows the overview from stored events only, for this organization only', async () => {
    const day = new Date().toISOString().slice(0, 10); const prev = new Date(Date.now() - 86400_000).toISOString().slice(0, 10); const next = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
    const r = await w.admin.get(`/api/engage/overview?from=${prev}&to=${next}`); expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body.data;
    expect(d.contacts.total).toBeGreaterThanOrEqual(4); expect(d.conversations.messages_received).toBeGreaterThanOrEqual(4);
    expect(d.delivery.read).toBeGreaterThanOrEqual(1); expect(d.delivery.failed).toBeGreaterThanOrEqual(1); expect(d.delivery.sent).toBeGreaterThanOrEqual(d.delivery.delivered);
    expect(d.numbers.length).toBeGreaterThanOrEqual(1); expect(d.automations.bots).toBeGreaterThanOrEqual(1);
    expect(d.agents[0]).toMatchObject({ replies: expect.any(Number) });
    // the Studio dashboard's live figures: chats written in the last 24 hours, active workflows, the number's verified name field
    expect(d.chats_24h).toBeGreaterThanOrEqual(1); expect(d.chats_24h).toBeLessThanOrEqual(d.contacts.total); expect(typeof d.automations.workflows).toBe('number'); expect(d.numbers[0]).toHaveProperty('verified_name'); expect(d).toHaveProperty('latest_campaign');
    expect((await other.admin.get(`/api/engage/overview?from=${day}&to=${day}`)).body.data.chats_24h).toBe(0);
    expect((await other.admin.get(`/api/engage/overview?from=${day}&to=${day}`)).body.data.conversations.total).toBe(0);
    expect((await w.admin.get(`/api/engage/overview?from=${next}&to=${prev}`)).status).toBe(400);
  });

  it('warns the team when a number stops working', async () => {
    await exec(`UPDATE wa_connections SET last_check_at = NULL, token_enc = (SELECT token_enc FROM (SELECT token_enc FROM wa_connections WHERE id = $1) x) WHERE id = $1`, [conn.id]);
    const { seal } = await import('../src/modules/engage/secrets.js');
    await exec(`UPDATE wa_connections SET token_enc = $2, last_check_at = NULL WHERE id = $1`, [conn.id, seal(T.bad)]);
    await runConnectionMonitorOnce();
    expect(await queryOne(`SELECT status FROM wa_connections WHERE id = $1`, [conn.id])).toMatchObject({ status: 'error' });
    expect(await queryOne(`SELECT title FROM notifications WHERE org_id = $1 AND kind = 'engage.number' ORDER BY created_at DESC LIMIT 1`, [w.orgId])).toMatchObject({ title: expect.stringContaining('stopped working') });
  });
});
