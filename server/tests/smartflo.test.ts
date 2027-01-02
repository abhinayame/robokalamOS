import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { fillSmartfloRecordingsOnce } from '../src/modules/p64/calls.js';
import { app, buildWorld, client, enroll, login, newLearner, PASSWORD, uniq, type World } from './helpers.js';

/** Tata Tele Business Smartflo as the second cloud-calling provider, against a local stand-in for the Smartflo API. */
let w: World; let c1: ReturnType<typeof client>; let c1id = ''; let kid: any; let token = '';
let stub: http.Server; let base = '';
let seen: { method: string; url: string; auth?: string; body: string }[] = [];
let handle: (req: http.IncomingMessage, body: string) => { status: number; body?: any; audio?: boolean } = () => ({ status: 404 });
const API_TOKEN = 'sf-api-token-secret-0001';

beforeAll(async () => {
  stub = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body: b });
      const r = handle(req, b);
      if (r.audio) { res.writeHead(r.status, { 'Content-Type': 'audio/mpeg' }); res.end(Buffer.from('ID3-smartflo-audio')); return; }
      res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r.body ?? {}));
    });
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(stub.address() as any).port}`;
  process.env.SMARTFLO_API_BASE = `${base}/v1`; process.env.OUTBOUND_ALLOW_LOCAL = '1';
  w = await buildWorld();
  const e = `sf-c1-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Counsellor Smartflo', email: e, password: PASSWORD, roles: [{ role: 'counsellor' }] });
  c1id = (r.body.data.id ?? r.body.data.user?.id) as string; c1 = client(await login(e));
  await exec(`UPDATE users SET mobile = '+919800000077' WHERE id = $1`, [c1id]);
  kid = await newLearner(w, { full_name: 'Diya Smartflo', parent: { full_name: 'Ravi Smartflo', mobile: '9811100077', email: `ravi-${uniq()}@fam.test` } });
  await enroll(w, kid.id, w.batches.roboA);
  expect((await w.admin.post('/api/crm/leads', { learner_id: kid.id, lead_source: 'Phone', counsellor_user_id: c1id })).status).toBe(201);
});
afterAll(() => { stub.close(); delete process.env.SMARTFLO_API_BASE; });

const hangup = (b: object, t = token) => request(app).post(`/api/public/calls/smartflo/${t}/hangup`).set('Content-Type', 'application/json').send(b);
const activities = async () => Number((await queryOne(`SELECT COUNT(*) AS n FROM crm_activities WHERE learner_id = $1 AND type = 'called_parent'`, [kid.id]))!.n);

describe('Smartflo setup', () => {
  it('an admin switches the organization to Smartflo; the token is sealed, never returned, and not carried across providers', async () => {
    const body = { provider: 'smartflo', caller_id: '918047001234', record_calls: true, summaries_on: true };
    expect((await c1.put('/api/calls/settings', { ...body, api_token: API_TOKEN })).status).toBe(403);
    expect((await w.admin.put('/api/calls/settings', body)).status).toBe(400);                        // a token is needed
    expect((await w.admin.put('/api/calls/settings', { ...body, api_token: API_TOKEN })).status).toBe(200);
    const s = await w.admin.get('/api/calls/settings');
    expect(s.body.data).toMatchObject({ provider: 'smartflo', configured: true, api_token_set: true, caller_id: '918047001234' });
    expect(JSON.stringify(s.body)).not.toContain(API_TOKEN);
    const row = await queryOne(`SELECT api_token_sealed, webhook_token FROM call_settings WHERE org_id = $1`, [w.orgId]);
    expect(row!.api_token_sealed).not.toContain(API_TOKEN); token = row!.webhook_token;
    expect(s.body.data.smartflo_webhook_url).toContain(`/api/public/calls/smartflo/${token}/hangup`);
    expect(s.body.data.smartflo_payload).toContain('$call_id');
    // keeping the saved token is fine for the same provider; moving to Exotel needs Exotel's own token
    expect((await w.admin.put('/api/calls/settings', body)).status).toBe(200);
    expect((await w.admin.put('/api/calls/settings', { provider: 'exotel', account_sid: 'acc1', api_key: 'key1', subdomain: 'api.in.exotel.com', caller_id: '08047112233', record_calls: true, summaries_on: false })).status).toBe(400);
    expect((await c1.get('/api/calls/status')).body.data).toMatchObject({ configured: true, provider: 'smartflo', my_mobile_set: true });
  });
});

describe('Smartflo click to call', () => {
  let callId = '';
  it('rings the counsellor first with the DID as caller id, sends 10-digit numbers and our reference, and keeps Smartflo\'s call id', async () => {
    seen = []; handle = (req) => (req.url === '/v1/click_to_call' ? { status: 200, body: { success: true, message: 'Originate successfully queued', call_id: 'sf-call-1001' } } : { status: 404 });
    const r = await c1.post(`/api/calls/learners/${kid.id}/call`, {}); expect(r.status).toBe(201); callId = r.body.data.id;
    const sent = seen.find((x) => x.url === '/v1/click_to_call')!;
    expect(sent.auth).toBe(`Bearer ${API_TOKEN}`);
    expect(JSON.parse(sent.body)).toEqual({ agent_number: '9800000077', destination_number: '9811100077', caller_id: '918047001234', async: 1, get_call_id: 1, custom_identifier: callId });
    expect(await queryOne(`SELECT provider, provider_sid, status, direction FROM calls WHERE id = $1`, [callId])).toMatchObject({ provider: 'smartflo', provider_sid: 'sf-call-1001', status: 'in-progress', direction: 'outbound' });
  });
  it('falls back to the bare token when Smartflo refuses the Bearer form', async () => {
    seen = []; handle = (req) => (req.headers.authorization === API_TOKEN ? { status: 200, body: { success: true, call_id: 'sf-call-1002' } } : { status: 401, body: { message: 'Unauthenticated' } });
    expect((await c1.post(`/api/calls/learners/${kid.id}/call`, {})).status).toBe(201);
    expect(seen.map((x) => x.auth)).toEqual([`Bearer ${API_TOKEN}`, API_TOKEN]);
  });
  it('reports a Smartflo error instead of hiding it, and marks the call failed', async () => {
    handle = () => ({ status: 200, body: { success: false, message: 'Agent not found' } });
    const r = await c1.post(`/api/calls/learners/${kid.id}/call`, {});
    expect(r.status).toBe(502); expect(r.body.error.message).toContain('Agent not found');
    expect((await queryOne(`SELECT status FROM calls WHERE org_id = $1 ORDER BY created_at DESC LIMIT 1`, [w.orgId]))!.status).toBe('failed');
  });

  it('the hangup webhook logs the answered call once, with its length, and queues the AI summary; a wrong token is a 404', async () => {
    expect((await hangup({ call_id: 'sf-call-1001' }, 'x'.repeat(30))).status).toBe(404);
    const before = await activities();
    const b = { call_id: 'sf-call-1001', direction: 'clicktocall', call_status: 'answered', billsec: '95', recording_url: `${base}/rec/1001.mp3`, custom_identifier: callId, ref_id: '$ref_id' };
    expect((await hangup(b)).body.data.outcome).toBe('updated');
    expect((await hangup(b)).body.data.outcome).toBe('updated');   // Smartflo retries: still logged once
    expect(await queryOne(`SELECT status, duration_sec, recording_url, summary_state FROM calls WHERE id = $1`, [callId]))
      .toMatchObject({ status: 'completed', duration_sec: 95, recording_url: `${base}/rec/1001.mp3`, summary_state: 'pending' });
    expect(await activities()).toBe(before + 1);
    handle = (req) => (req.url === '/rec/1001.mp3' ? { status: 200, audio: true } : { status: 404 });
    const rec = await c1.get(`/api/calls/${callId}/recording`);
    expect(rec.status).toBe(200); expect(rec.headers['content-type']).toContain('audio/mpeg'); expect(Buffer.from(rec.body).toString()).toBe('ID3-smartflo-audio');
  });

  it('a call whose webhook had no recording gets it from Smartflo\'s call records later', async () => {
    const id = (await queryOne(`SELECT id FROM calls WHERE provider_sid = 'sf-call-1002'`))!.id as string;
    await hangup({ call_id: 'sf-call-1002', call_status: 'answered', billsec: '40', recording_url: '$recording_url' });
    expect((await queryOne(`SELECT recording_url FROM calls WHERE id = $1`, [id]))!.recording_url).toBeNull();
    await exec(`UPDATE calls SET ended_at = DATE_SUB(NOW(3), INTERVAL 5 MINUTE) WHERE id = $1`, [id]);
    seen = []; handle = (req) => (req.url!.startsWith('/v1/call/records') ? { status: 200, body: { count: 1, results: [{ call_id: 'sf-call-1002', recording_url: `${base}/rec/1002.mp3` }] } } : { status: 404 });
    expect((await fillSmartfloRecordingsOnce()).found).toBeGreaterThanOrEqual(1);
    expect(seen.find((x) => x.url.startsWith('/v1/call/records'))!.url).toContain('call_id=sf-call-1002');
    expect(await queryOne(`SELECT recording_url, summary_state, recording_checks FROM calls WHERE id = $1`, [id])).toMatchObject({ recording_url: `${base}/rec/1002.mp3`, summary_state: 'pending', recording_checks: 1 });
  });
});

describe('Smartflo incoming calls', () => {
  it('a missed incoming call from a known parent becomes a follow-up for their counsellor, with no new contact', async () => {
    const learners = Number((await queryOne(`SELECT COUNT(*) AS n FROM learners WHERE org_id = $1`, [w.orgId]))!.n);
    const b = { call_id: 'sf-in-2001', direction: 'inbound', call_status: 'missed', caller_id_number: '+919811100077', call_to_number: '918047001234', billsec: '0', answered_agent_number: '$answered_agent_number' };
    expect((await hangup(b)).body.data.outcome).toBe('created');
    expect((await hangup(b)).body.data.outcome).toBe('updated');
    const c = await queryOne(`SELECT * FROM calls WHERE provider = 'smartflo' AND provider_sid = 'sf-in-2001'`);
    expect(c).toMatchObject({ direction: 'inbound', status: 'missed', learner_id: kid.id, user_id: c1id });
    expect(c!.follow_up_id).toBeTruthy();
    expect((await queryOne(`SELECT assigned_to FROM follow_ups WHERE id = $1`, [c!.follow_up_id]))!.assigned_to).toBe(c1id);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM learners WHERE org_id = $1`, [w.orgId]))!.n)).toBe(learners);
    const list = await c1.get('/api/calls?status=missed'); expect(list.body.data.some((x: any) => x.id === c!.id)).toBe(true);
  });
  it('an incoming call from an unknown number is still logged, without inventing a contact', async () => {
    expect((await hangup({ call_id: 'sf-in-2002', direction: 'inbound', call_status: 'answered', caller_id_number: '9700011122', billsec: '30' })).body.data.outcome).toBe('created');
    expect(await queryOne(`SELECT learner_id, status FROM calls WHERE provider_sid = 'sf-in-2002'`)).toMatchObject({ learner_id: null, status: 'completed' });
    expect(await query(`SELECT id FROM learners WHERE org_id = $1 AND mobile = '+919700011122'`, [w.orgId])).toEqual([]);
  });
});
