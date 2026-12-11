import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { dailyLimit, marketOf, nextOccurrence, runCampaignsOnce, zonedToUtc } from '../src/modules/engage/campaigns.js';
import { applyStatus } from '../src/modules/engage/webhook.js';

/** Phase 40: campaigns v2: segments, the wizard's checks, rate card estimates, throttled sending, statuses, clicks, schedules. */
let srv: http.Server; let sends: { to: string; body: any }[] = [];
const failFor = new Map<string, { status: number; code: number; message: string }>();
let n = 0;
beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      const send = (status: number, j: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const p = new URL(req.url!, 'http://x').pathname.split('/').slice(2);
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'messages') {
        sends.push({ to: body.to, body });
        const f = failFor.get(body.to); if (f) return send(f.status, { error: { code: f.code, message: f.message } });
        return send(200, { messages: [{ id: `wamid.camp.${++n}` }] });
      }
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 22222', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(srv.address() as any).port}`;
  w = await buildWorld(); other = await buildWorld();
  const c = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '777000111', phone_number_id: String(5_000_000 + Math.floor(Math.random() * 4e6)) + String(Date.now()).slice(-5), token: `EAAG${'c'.repeat(40)}` });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body)); connId = c.body.data.id;
  tplId = newId();
  await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status, connection_id, meta_template_id, language, category, components, meta_status)
      VALUES ($1,$2,'Diwali offer','diwali_offer','marketing','Hi {{1}}, our Diwali camp is open: {{2}}','["1","2"]','active',$3,'9001','en','MARKETING',$4,'APPROVED')`,
    [tplId, w.orgId, connId, JSON.stringify([{ type: 'BODY', text: 'Hi {{1}}, our Diwali camp is open: {{2}}' }])]);
  await w.admin.post('/api/engage/contact-fields', { label: 'Grade', type: 'number', key: 'grade' });
  // contacts: 3 opted in (Hyderabad, grades 5/7/9), one never opted in, one opted out
  for (const [i, city, grade, opt] of [[0, 'Hyderabad', 5, true], [1, 'Hyderabad', 7, true], [2, 'Hyderabad', 9, true], [3, 'Hyderabad', 8, false], [4, 'Hyderabad', 6, true]] as const) {
    const ph = `+91${mobile()}`; phones.push(ph);
    const r = await w.admin.post('/api/engage/contacts', { phone: ph, name: `Parent ${i} Rao`, city, labels: ['camp'], custom: { grade }, ...(opt ? { opt_in_purpose: 'Offers and updates' } : {}) });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  }
  await w.admin.post('/api/engage/consent', { phone: phones[4], status: 'opt_out', source: 'staff', purpose: 'Asked to stop' });
});
afterAll(async () => { srv.close(); await exec(`UPDATE wa_campaigns SET status = 'cancelled' WHERE org_id IN ($1,$2) AND status IN ('running','scheduled','repeating','paused')`, [w.orgId, other.orgId]); await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]); });

let w: World; let other: World; let connId = ''; let tplId = ''; const phones: string[] = [];
const hydCamp = { match: 'all', conditions: [{ field: 'label', op: 'has', value: 'camp' }, { field: 'city', op: 'is', value: 'Hyderabad' }] };
const draft = (extra: Record<string, unknown> = {}) => ({ name: `Diwali ${uniq()}`, connection_id: connId, template_id: tplId, params: [{ type: 'field', value: 'first_name', fallback: 'there' }, { type: 'link', value: 'https://robokalam.example/diwali' }], audience: { rules: hydCamp, require_opt_in: true }, ...extra });
const launch = async (id: string) => { const r = await w.admin.post(`/api/engage/campaigns/${id}/review`, {}); return w.admin.post(`/api/engage/campaigns/${id}/launch`, { confirm: true, expected_recipients: r.body.data.recipients }); };

describe('times and repeats', () => {
  it('turns a wall-clock time in a time zone into UTC, and repeats on the same local time', () => {
    expect(zonedToUtc('2026-12-05T10:00', 'Asia/Kolkata').toISOString()).toBe('2026-12-05T04:30:00.000Z');
    expect(zonedToUtc('2026-07-01T09:00', 'America/New_York').toISOString()).toBe('2026-07-01T13:00:00.000Z');   // daylight saving
    expect(zonedToUtc('2026-01-15T09:00', 'America/New_York').toISOString()).toBe('2026-01-15T14:00:00.000Z');
    expect(nextOccurrence(new Date('2026-12-05T04:30:00Z'), 'daily', 'Asia/Kolkata').toISOString()).toBe('2026-12-06T04:30:00.000Z');
    expect(nextOccurrence(new Date('2026-01-31T04:30:00Z'), 'monthly', 'Asia/Kolkata').toISOString()).toBe('2026-02-28T04:30:00.000Z');
    expect(nextOccurrence(new Date('2026-03-02T14:00:00Z'), 'weekly', 'America/New_York').toISOString()).toBe('2026-03-09T13:00:00.000Z');   // clocks change, 9am stays 9am
    expect(marketOf('+919876543210')).toBe('IN'); expect(marketOf('+971501234567')).toBe('AE'); expect(marketOf('+3361234567')).toBe('FR'); expect(marketOf('+2348012345678')).toBe('*');
    expect(dailyLimit('TIER_1K')).toBe(1000); expect(dailyLimit(null)).toBe(250); expect(dailyLimit('TIER_UNLIMITED')).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('segments', () => {
  it('counts who matches and who can be messaged, with rules over labels, custom fields and consent', async () => {
    const pv = await w.admin.post('/api/engage/segments/preview', { rules: hydCamp });
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.data).toMatchObject({ matched: 5, eligible: 3, skipped: { opted_out: 1, no_opt_in: 1, invalid_number: 0 } });
    expect(pv.body.data.sample[0].phone).toMatch(/•/);
    const gt = await w.admin.post('/api/engage/segments/preview', { rules: { match: 'all', conditions: [{ field: 'custom.grade', op: 'gt', value: 6 }] }, require_opt_in: false });
    expect(gt.body.data).toMatchObject({ matched: 3, eligible: 3 });            // grades 7, 8 and 9 (the opt-in is not required here)
    const any = await w.admin.post('/api/engage/segments/preview', { rules: { match: 'any', conditions: [{ field: 'custom.grade', op: 'is', value: '5' }, { field: 'custom.grade', op: 'is', value: '9' }] } });
    expect(any.body.data.eligible).toBe(2);
    expect((await w.admin.post('/api/engage/segments/preview', { rules: { conditions: [{ field: 'last_message', op: 'within_days', value: -3 }] } })).status).toBe(400);
    expect((await w.admin.post('/api/engage/segments/preview', { rules: { conditions: [{ field: 'custom.x; DROP', op: 'is', value: '1' }] } })).status).toBe(400);
    const s = await w.admin.post('/api/engage/segments', { name: 'Hyderabad camp', rules: hydCamp }); expect(s.status).toBe(201);
    expect((await w.admin.post('/api/engage/segments', { name: 'Hyderabad camp', rules: hydCamp })).status).toBe(409);
    expect((await w.admin.post('/api/engage/segments/preview', { segment_id: s.body.data.id })).body.data.eligible).toBe(3);
    // another organization sees none of it
    expect((await other.admin.get('/api/engage/segments')).body.data).toHaveLength(0);
    expect((await other.admin.post('/api/engage/segments/preview', { segment_id: s.body.data.id })).status).toBe(400);
    expect((await other.admin.post('/api/engage/segments/preview', { rules: hydCamp })).body.data.matched).toBe(0);
    // a teacher has no access
    const t = client(await login(w.teachers.t1.email));
    expect((await t.get('/api/engage/segments')).status).toBe(403);
    expect((await t.get('/api/engage/campaigns')).status).toBe(403);
  });
});

describe('rate card and estimates', () => {
  it('estimates from the organization\'s own rates (nothing built in), using the rate in force today', async () => {
    const c = await w.admin.post('/api/engage/campaigns', draft()); expect(c.status, JSON.stringify(c.body)).toBe(201);
    let r = await w.admin.post(`/api/engage/campaigns/${c.body.data.id}/review`, {});
    expect(r.body.data.cost).toMatchObject({ amount: null, missing: ['IN'], category: 'MARKETING' });
    expect(r.body.data.problems).toEqual([]);
    expect((await w.admin.post('/api/engage/rate-cards', { market: 'in', category: 'MARKETING', price: 0.8631, currency: 'inr', effective_from: '2026-01-01' })).status).toBe(201);
    expect((await w.admin.post('/api/engage/rate-cards', { market: 'IN', category: 'MARKETING', price: 99, currency: 'INR', effective_from: '2099-01-01' })).status).toBe(201);   // not yet in force
    expect((await w.admin.post('/api/engage/rate-cards', { market: 'India', category: 'MARKETING', price: 1, currency: 'INR', effective_from: '2026-01-01' })).status).toBe(400);
    r = await w.admin.post(`/api/engage/campaigns/${c.body.data.id}/review`, {});
    expect(r.body.data).toMatchObject({ recipients: 3, matched: 5, skipped: { opted_out: 1, no_opt_in: 1 } });
    expect(r.body.data.cost).toMatchObject({ amount: 2.59, currency: 'INR', missing: [] });
    expect(r.body.data.limit).toMatchObject({ tier: 'TIER_1K', daily_limit: 1000, days_needed: 1 });
    expect(r.body.data.sample[0].params[0]).toMatch(/^Parent$/);
    const counsellor = await w.admin.post('/api/users', { full_name: 'Camp Counsellor', email: `cc-${uniq()}@test.dev`, password: 'Test-Pass-12345', roles: [{ role: 'counsellor' }] });
    const cc = client(await login(counsellor.body.data.email ?? (await queryOne(`SELECT email FROM users WHERE id = $1`, [counsellor.body.data.id ?? counsellor.body.data.user?.id]))!.email));
    expect((await cc.get('/api/engage/rate-cards')).status).toBe(200);
    expect((await cc.post('/api/engage/rate-cards', { market: 'IN', category: 'UTILITY', price: 0.1, currency: 'INR', effective_from: '2026-01-01' })).status).toBe(403);
  });
});

describe('sending', () => {
  it('launches only what was reviewed, sends with tracked links, applies WhatsApp\'s statuses and never touches opted-out people', async () => {
    const c = (await w.admin.post('/api/engage/campaigns', draft())).body.data.id;
    const bad = await w.admin.post(`/api/engage/campaigns/${c}/launch`, { confirm: true, expected_recipients: 9 });
    expect(bad.status).toBe(409); expect(bad.body.error.code).toBe('AUDIENCE_CHANGED');
    sends = [];
    const l = await launch(c); expect(l.status, JSON.stringify(l.body)).toBe(200); expect(l.body.data).toMatchObject({ status: 'running', recipients: 3 });
    expect((await w.admin.put(`/api/engage/campaigns/${c}`, draft())).status).toBe(409);
    await runCampaignsOnce({ only: c });
    const mine = sends.filter((s) => s.body.template?.name === 'diwali_offer');
    expect(mine).toHaveLength(3);
    expect(mine.map((s) => `+${s.to}`).sort()).toEqual([phones[0], phones[1], phones[2]].sort());
    const params = mine[0].body.template.components[0].parameters.map((p: any) => p.text);
    expect(params[0]).toBe('Parent'); expect(params[1]).toMatch(/\/r\/[A-Za-z0-9_-]{8}\/[0-9a-z]+\.[A-Za-z0-9_-]{10}$/);
    let d = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data;
    expect(d.status).toBe('completed'); expect(d.counts).toMatchObject({ sent: 3, failed: 0 });
    // the chats show the campaign message
    expect(await queryOne(`SELECT body FROM wa_conversation WHERE org_id = $1 AND phone = $2 AND direction = 'out' ORDER BY id DESC LIMIT 1`, [w.orgId, phones[0]])).toMatchObject({ body: expect.stringContaining('template: Diwali offer') });
    // WhatsApp's statuses, never backwards
    const rs = await query(`SELECT id, phone, provider_message_id FROM wa_campaign_recipients WHERE campaign_id = $1 ORDER BY id`, [c]);
    await applyStatus(rs[0].provider_message_id, 'delivered', new Date(), null); await applyStatus(rs[0].provider_message_id, 'read', new Date(), null); await applyStatus(rs[0].provider_message_id, 'delivered', new Date(), null);
    await applyStatus(rs[1].provider_message_id, 'failed', new Date(), '131049 Not delivered to maintain healthy ecosystem engagement');
    d = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data;
    expect(d.counts).toMatchObject({ read: 1, sent: 1, failed: 1, accepted: 2 });
    expect(d.delivery.errors[0].error).toContain('131049');
    // Phase 51: someone Meta limited (131049) is left out of marketing for 7 days; let that time pass so the later tests reach everyone
    await exec(`UPDATE wa_campaign_recipients SET sent_at = DATE_SUB(NOW(3), INTERVAL 8 DAY), claimed_at = DATE_SUB(NOW(3), INTERVAL 8 DAY) WHERE id = $1`, [rs[1].id]);
    // clicks: counted once per person, link previews and forged tokens are not counted
    const link = String(mine.find((s) => `+${s.to}` === rs[0].phone)!.body.template.components[0].parameters[1].text); const path = new URL(link).pathname;
    expect((await request(app).get(path).set('User-Agent', 'WhatsApp/2.23 A')).status).toBe(302);
    expect((await request(app).get(path.replace(/\.[^.]+$/, '.AAAAAAAAAA')).set('User-Agent', 'Mozilla/5.0')).headers.location).toBe('https://robokalam.example/diwali');
    let after = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data; expect(after.engagement.clicked).toBe(0);
    const go = await request(app).get(path).set('User-Agent', 'Mozilla/5.0 (Linux; Android 14)'); expect(go.status).toBe(302); expect(go.headers.location).toBe('https://robokalam.example/diwali');
    await request(app).get(path).set('User-Agent', 'Mozilla/5.0 (Linux; Android 14)');
    after = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data;
    expect(after.engagement.clicked).toBe(1); expect(after.engagement.links[0].clicks).toBe(2);
    expect((await request(app).get('/r/nothere1/abc.def')).status).toBe(404);
    // a reply within 3 days is attributed
    const { processInbound } = await import('../src/modules/comms/inbound.js');
    await processInbound([{ providerId: `wamid.in.${uniq()}`, phone: rs[2].phone.slice(1), text: 'Interested!', replyId: null, name: 'P2', orgId: w.orgId } as any]);
    after = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data; expect(after.engagement.replied).toBe(1);
    // the report: recipient list and CSV export with the status source spelled out
    expect((await w.admin.get(`/api/engage/campaigns/${c}/recipients?status=clicked`)).body.data).toHaveLength(1);
    const csv = await w.admin.get(`/api/engage/campaigns/${c}/export.csv`); expect(csv.status).toBe(200);
    expect(csv.text).toContain('whatsapp_status'); expect(csv.text).toContain('clicks_estimate'); expect(csv.text.split('\r\n')).toHaveLength(4);
    // another organization cannot see it
    expect((await other.admin.get(`/api/engage/campaigns/${c}`)).status).toBe(404);
  });

  it('retries temporary errors with back-off, does not retry permanent ones, and retry-failed skips numbers that cannot change', async () => {
    const extra = [`+91${mobile()}`, `+91${mobile()}`];
    for (const ph of extra) await w.admin.post('/api/engage/contacts', { phone: ph, name: 'Retry Person', labels: ['retry'], opt_in_purpose: 'Updates' });
    failFor.set(extra[0].slice(1), { status: 500, code: 2, message: 'Service temporarily unavailable' });
    failFor.set(extra[1].slice(1), { status: 400, code: 131026, message: 'Message undeliverable' });
    const c = (await w.admin.post('/api/engage/campaigns', draft({ audience: { rules: { conditions: [{ field: 'label', op: 'has', value: 'retry' }] }, require_opt_in: true } }))).body.data.id;
    expect((await launch(c)).status).toBe(200);
    await runCampaignsOnce({ only: c });
    const rows = await query(`SELECT phone, status, attempts, error, next_attempt_at FROM wa_campaign_recipients WHERE campaign_id = $1 ORDER BY phone`, [c]);
    const temp = rows.find((r: any) => r.phone === extra[0]); const perm = rows.find((r: any) => r.phone === extra[1]);
    expect(temp).toMatchObject({ status: 'pending', attempts: 1 }); expect(new Date(temp.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
    expect(perm).toMatchObject({ status: 'failed', attempts: 1 }); expect(perm.error).toContain('131026');
    expect((await w.admin.get(`/api/engage/campaigns/${c}`)).body.data.status).toBe('running');
    failFor.delete(extra[0].slice(1));
    await exec(`UPDATE wa_campaign_recipients SET next_attempt_at = NOW(3) WHERE campaign_id = $1 AND status = 'pending'`, [c]);
    await runCampaignsOnce({ only: c });
    expect((await w.admin.get(`/api/engage/campaigns/${c}`)).body.data).toMatchObject({ status: 'completed', counts: { sent: 1, failed: 1 } });
    const rt = await w.admin.post(`/api/engage/campaigns/${c}/retry-failed`, {}); expect(rt.status).toBe(200); expect(rt.body.data.requeued).toBe(0);
    failFor.delete(extra[1].slice(1));
  });

  it('keeps to the rate per minute and stops at the number\'s daily limit, then waits', async () => {
    const c = (await w.admin.post('/api/engage/campaigns', draft({ rate_per_minute: 2 }))).body.data.id;
    sends = []; expect((await launch(c)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));       // the launch starts a pass in the background
    await runCampaignsOnce({ only: c });
    expect(sends.filter((s) => s.body.template)).toHaveLength(2);
    let d = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data; expect(d.status).toBe('running'); expect(d.counts.pending).toBe(1);
    // pretend a minute passed
    await exec(`UPDATE wa_campaign_recipients SET sent_at = DATE_SUB(sent_at, INTERVAL 2 MINUTE) WHERE campaign_id = $1 AND sent_at IS NOT NULL`, [c]);
    await runCampaignsOnce({ only: c });
    d = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data; expect(d.status).toBe('completed'); expect(d.counts.sent).toBe(3);
    // the daily limit: a TIER_50 number that already reached 50 people today waits
    await exec(`UPDATE wa_connections SET messaging_tier = 'TIER_50' WHERE id = $1`, [connId]);
    const filler = newId();
    await exec(`INSERT INTO wa_campaigns (id, org_id, name, connection_id, status) VALUES ($1,$2,'filler',$3,'completed')`, [filler, w.orgId, connId]);
    for (let i = 0; i < 50; i++) await exec(`INSERT INTO wa_campaign_recipients (org_id, campaign_id, phone, status, sent_at) VALUES ($1,$2,$3,'sent',NOW(3))`, [w.orgId, filler, `+9180000${String(i).padStart(5, '0')}`]);
    const c2 = (await w.admin.post('/api/engage/campaigns', draft())).body.data.id;
    const rv = await w.admin.post(`/api/engage/campaigns/${c2}/review`, {});
    expect(rv.body.data.limit).toMatchObject({ daily_limit: 50 }); expect(rv.body.data.limit.used_last_24h).toBeGreaterThanOrEqual(50);
    sends = []; expect((await launch(c2)).status).toBe(200); await new Promise((r) => setTimeout(r, 300));
    await runCampaignsOnce({ only: c2 });
    expect(sends.filter((s) => s.body.template)).toHaveLength(0);
    d = (await w.admin.get(`/api/engage/campaigns/${c2}`)).body.data; expect(d.status).toBe('running'); expect(d.waiting_reason).toContain('daily limit');
    await exec(`UPDATE wa_campaign_recipients SET sent_at = DATE_SUB(NOW(3), INTERVAL 25 HOUR) WHERE campaign_id = $1`, [filler]);
    await exec(`UPDATE wa_connections SET messaging_tier = 'TIER_1K' WHERE id = $1`, [connId]);
    await runCampaignsOnce({ only: c2 });
    d = (await w.admin.get(`/api/engage/campaigns/${c2}`)).body.data; expect(d.status).toBe('completed'); expect(d.waiting_reason).toBeNull();
  });

  it('pauses, resumes and cancels; pauses itself if the template stops being approved', async () => {
    const c = (await w.admin.post('/api/engage/campaigns', draft({ rate_per_minute: 1 }))).body.data.id;
    expect((await launch(c)).status).toBe(200); await new Promise((r) => setTimeout(r, 300));
    expect((await w.admin.post(`/api/engage/campaigns/${c}/pause`, {})).body.data.status).toBe('paused');
    await exec(`UPDATE wa_campaign_recipients SET sent_at = DATE_SUB(sent_at, INTERVAL 2 MINUTE) WHERE campaign_id = $1 AND sent_at IS NOT NULL`, [c]);
    const before = Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE campaign_id = $1 AND status = 'sent'`, [c]))!.n);
    await runCampaignsOnce({ only: c });
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE campaign_id = $1 AND status = 'sent'`, [c]))!.n)).toBe(before);
    expect((await w.admin.post(`/api/engage/campaigns/${c}/resume`, {})).body.data.status).toBe('running');
    await new Promise((r) => setTimeout(r, 300));
    await exec(`UPDATE whatsapp_templates SET meta_status = 'PAUSED' WHERE id = $1`, [tplId]);
    await exec(`UPDATE wa_campaign_recipients SET sent_at = DATE_SUB(sent_at, INTERVAL 2 MINUTE) WHERE campaign_id = $1 AND sent_at IS NOT NULL`, [c]);
    await runCampaignsOnce({ only: c });
    let d = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data; expect(d.status).toBe('paused'); expect(d.waiting_reason).toContain('not approved');
    expect((await w.admin.post(`/api/engage/campaigns/${c}/resume`, {})).status).toBe(400);
    await exec(`UPDATE whatsapp_templates SET meta_status = 'APPROVED' WHERE id = $1`, [tplId]);
    const cn = await w.admin.post(`/api/engage/campaigns/${c}/cancel`, {}); expect(cn.status).toBe(200); expect(cn.body.data.not_sent).toBeGreaterThan(0);
    d = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data; expect(d.status).toBe('cancelled'); expect(d.counts.cancelled).toBeGreaterThan(0);
    expect((await w.admin.post(`/api/engage/campaigns/${c}/resume`, {})).status).toBe(409);
    expect((await w.admin.del(`/api/engage/campaigns/${c}`)).status).toBe(409);
    const dup = await w.admin.post(`/api/engage/campaigns/${c}/duplicate`, {}); expect(dup.status).toBe(201);
    expect((await w.admin.get(`/api/engage/campaigns/${dup.body.data.id}`)).body.data).toMatchObject({ status: 'draft', rate_per_minute: 1 });
    expect((await w.admin.del(`/api/engage/campaigns/${dup.body.data.id}`)).status).toBe(200);
  });
});

describe('schedules, tests and checks', () => {
  it('schedules in the organization\'s time zone, starts when due, and repeats as separate runs', async () => {
    const future = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
    const c = (await w.admin.post('/api/engage/campaigns', draft({ send_at_local: `${future}T10:00`, timezone: 'Asia/Kolkata' }))).body.data.id;
    let d = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data; expect(new Date(d.send_at).toISOString()).toBe(`${future}T04:30:00.000Z`);
    expect((await launch(c)).body.data.status).toBe('scheduled');
    await runCampaignsOnce({ only: c }); expect((await w.admin.get(`/api/engage/campaigns/${c}`)).body.data.status).toBe('scheduled');
    await exec(`UPDATE wa_campaigns SET send_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE id = $1`, [c]);
    await runCampaignsOnce({ only: c });
    d = (await w.admin.get(`/api/engage/campaigns/${c}`)).body.data; expect(d.status).toBe('completed'); expect(d.counts.sent).toBe(3);
    // repeating weekly until a date: each occurrence is its own run
    const r = (await w.admin.post('/api/engage/campaigns', draft({ send_at_local: `${future}T18:00`, recurrence: 'weekly', repeat_until_local: `${new Date(Date.now() + 12 * 86400_000).toISOString().slice(0, 10)}T00:00` }))).body.data.id;
    { const L = await launch(r); expect(L.status, JSON.stringify(L.body)).toBe(200); expect(L.body.data.status).toBe('repeating'); }
    await exec(`UPDATE wa_campaigns SET next_run_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE id = $1`, [r]);
    const before = (await w.admin.get(`/api/engage/campaigns/${r}`)).body.data.next_run_at;
    await runCampaignsOnce({ only: r });
    const runs = (await w.admin.get(`/api/engage/campaigns?parent=${r}`)).body.data; expect(runs).toHaveLength(1); expect(runs[0].total_recipients).toBe(3);
    await runCampaignsOnce({ only: runs[0].id });
    expect((await w.admin.get(`/api/engage/campaigns/${runs[0].id}`)).body.data.counts.sent).toBe(3);
    const after = (await w.admin.get(`/api/engage/campaigns/${r}`)).body.data;
    expect(after.status).toBe('repeating'); expect(new Date(after.next_run_at).getTime() - new Date(before).getTime()).toBeGreaterThan(6 * 86400_000);
    // the next occurrence is past "repeat until": the campaign finishes
    await exec(`UPDATE wa_campaigns SET next_run_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE), repeat_until = NOW(3) WHERE id = $1`, [r]);
    await runCampaignsOnce({ only: r });
    expect((await w.admin.get(`/api/engage/campaigns/${r}`)).body.data.status).toBe('completed');
    expect((await w.admin.get('/api/engage/campaigns')).body.data.find((x: any) => x.id === r).runs).toBe(2);
  });

  it('sends a test to one number, refuses opted-out numbers, and refuses to launch what is not ready', async () => {
    const c = (await w.admin.post('/api/engage/campaigns', draft())).body.data.id;
    sends = [];
    const t = await w.admin.post(`/api/engage/campaigns/${c}/test`, { phone: phones[3] }); expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect(t.body.data.values).toEqual(['Parent', 'https://robokalam.example/diwali']);       // tests use the plain link
    expect(sends).toHaveLength(1);
    expect((await w.admin.post(`/api/engage/campaigns/${c}/test`, { phone: phones[4] })).body.error.code).toBe('OPTED_OUT');
    // not ready: wrong number of values, a template that is not approved, a past send time
    const bad = (await w.admin.post('/api/engage/campaigns', draft({ params: [{ type: 'text', value: 'x' }] }))).body.data.id;
    const rv = await w.admin.post(`/api/engage/campaigns/${bad}/review`, {}); expect(rv.body.data.problems[0]).toContain('needs 2 values');
    expect((await w.admin.post(`/api/engage/campaigns/${bad}/launch`, { confirm: true, expected_recipients: 3 })).status).toBe(400);
    expect((await w.admin.post('/api/engage/campaigns', draft({ params: [{ type: 'field', value: 'name' }, { type: 'link', value: 'https://x.example' }] }))).status).toBe(400);   // field without fallback
    expect((await w.admin.post('/api/engage/campaigns', draft({ params: [{ type: 'field', value: 'password', fallback: 'x' }, { type: 'link', value: 'https://x.example' }] }))).status).toBe(400);
    expect((await w.admin.post('/api/engage/campaigns', draft({ timezone: 'Mars/Base' }))).status).toBe(400);
    const past = (await w.admin.post('/api/engage/campaigns', draft({ send_at_local: '2020-01-01T10:00' }))).body.data.id;
    expect((await w.admin.post(`/api/engage/campaigns/${past}/review`, {})).body.data.problems.join(' ')).toContain('send time has passed');
    // without opt-in required, the contact without a recorded opt-in is included; the opted-out one never is
    const all = (await w.admin.post('/api/engage/campaigns', draft({ audience: { rules: hydCamp, require_opt_in: false } }))).body.data.id;
    expect((await w.admin.post(`/api/engage/campaigns/${all}/review`, {})).body.data).toMatchObject({ recipients: 4, skipped: { opted_out: 1, no_opt_in: 0 } });
    // a segment used by a draft cannot be deleted
    const seg = (await w.admin.get('/api/engage/segments')).body.data[0];
    await w.admin.post('/api/engage/campaigns', draft({ audience: { segment_id: seg.id, require_opt_in: true } }));
    expect((await w.admin.del(`/api/engage/segments/${seg.id}`)).status).toBe(409);
  });
});
