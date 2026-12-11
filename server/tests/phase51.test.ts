import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { runCampaignsOnce } from '../src/modules/engage/campaigns.js';
import { applyStatus } from '../src/modules/engage/webhook.js';
import { checkDraft, inQuietHours } from '../src/modules/engage/sendrules.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender } from '../src/modules/comms/aisensy.js';
import { setAiRunner } from '../src/lib/ai.js';

/** Phase 51: retargeting, quiet hours, frequency cap and Meta's marketing limit, satisfaction survey, AI template writer. */
let srv: http.Server; const sends: { to: string; body: any }[] = []; let n = 0;
const session: { to: string; m: any }[] = [];
let w: World; let other: World; let connId = ''; let mkt = ''; let util = ''; const phones: string[] = [];
const aud = { rules: { match: 'all', conditions: [{ field: 'label', op: 'has', value: 'p51' }] }, require_opt_in: true };
const make = async (template: string) => {
  const r = await w.admin.post('/api/engage/campaigns', { name: `P51 ${uniq()}`, connection_id: connId, template_id: template, params: [{ type: 'field', value: 'first_name', fallback: 'there' }], audience: aud });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return r.body.data.id as string;
};
const launch = async (id: string) => {
  const r = await w.admin.post(`/api/engage/campaigns/${id}/review`, {});
  const l = await w.admin.post(`/api/engage/campaigns/${id}/launch`, { confirm: true, expected_recipients: r.body.data.recipients });
  if (l.status !== 200) throw new Error(JSON.stringify(l.body)); return r.body.data;
};
const recips = (id: string) => query(`SELECT phone, status, skip_reason, provider_message_id FROM wa_campaign_recipients WHERE campaign_id = $1 ORDER BY phone`, [id]);
const settings = (s: Record<string, unknown>) => w.admin.put('/api/engage/send-settings', { quiet_on: false, quiet_from: '21:00', quiet_to: '09:00', quiet_tz: 'Asia/Kolkata', freq_cap: null, freq_days: 7, meta_rest_days: 7, csat_on: false, csat_question: null, ...s });
const hm = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const preview = (op: string, campaign: string, who = w) => who.admin.post('/api/engage/segments/preview', { rules: { match: 'all', conditions: [{ field: 'campaign', op, value: campaign }] }, require_opt_in: false });

beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      const send = (status: number, j: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const p = new URL(req.url!, 'http://x').pathname.split('/').slice(2);
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'messages') { sends.push({ to: body.to, body }); return send(200, { messages: [{ id: `wamid.p51.${++n}.${uniq()}` }] }); }
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 51515', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(srv.address() as any).port}`;
  setSessionSender(async (to, m) => { session.push({ to, m }); return { ok: true, providerId: `wamid.s.${uniq()}` } as any; });
  w = await buildWorld(); other = await buildWorld();
  const c = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '777000151', phone_number_id: String(6_000_000 + Math.floor(Math.random() * 3e6)) + String(Date.now()).slice(-5), token: `EAAG${'d'.repeat(40)}` });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body)); connId = c.body.data.id;
  mkt = newId(); util = newId();
  for (const [id, name, cat] of [[mkt, 'p51_offer', 'MARKETING'], [util, 'p51_update', 'UTILITY']] as const)
    await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status, connection_id, meta_template_id, language, category, components, meta_status)
        VALUES ($1,$2,$3,$3,'marketing','Hi {{1}}, news from us','["1"]','active',$4,$5,'en',$6,$7,'APPROVED')`, [id, w.orgId, name, connId, String(9100 + phones.length + (cat === 'UTILITY' ? 1 : 0)), cat, JSON.stringify([{ type: 'BODY', text: 'Hi {{1}}, news from us' }])]);
  for (let i = 0; i < 4; i++) {
    const ph = `+91${mobile()}`; phones.push(ph);
    const r = await w.admin.post('/api/engage/contacts', { phone: ph, name: `Parent ${i}`, labels: ['p51'], opt_in_purpose: 'Offers and updates' });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  }
  phones.sort();
});
afterAll(async () => {
  srv.close(); setSessionSender(null); setAiRunner(null);
  await exec(`UPDATE wa_campaigns SET status = 'cancelled' WHERE org_id IN ($1,$2) AND status IN ('running','scheduled','repeating','paused')`, [w.orgId, other.orgId]);
  await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]);
});

describe('send settings', () => {
  it('has safe defaults, checks what is saved, and belongs to one organization', async () => {
    const g = await w.admin.get('/api/engage/send-settings');
    expect(g.status).toBe(200); expect(g.body.data).toMatchObject({ quiet_on: false, freq_cap: null, meta_rest_days: 7, csat_on: false });
    expect((await settings({ quiet_on: true, quiet_from: '25:00' })).status).toBe(400);
    expect((await settings({ quiet_on: true, quiet_from: '09:00', quiet_to: '09:00' })).status).toBe(400);
    expect((await settings({ quiet_tz: 'Mars/Base' })).status).toBe(400);
    expect((await settings({ freq_cap: 0 })).status).toBe(400);
    const s = await settings({ freq_cap: 3, freq_days: 10 }); expect(s.status).toBe(200); expect(s.body.data).toMatchObject({ freq_cap: 3, freq_days: 10 });
    expect((await other.admin.get('/api/engage/send-settings')).body.data.freq_cap).toBeNull();
    const t = client(await login(w.teachers.t1.email));
    expect((await t.put('/api/engage/send-settings', { quiet_on: false })).status).toBe(403);
    await settings({});
  });
  it('knows quiet hours that run past midnight, in the organization\'s time zone', () => {
    const s = { quiet_on: true, quiet_from: '21:00', quiet_to: '09:00', quiet_tz: 'Asia/Kolkata' };
    expect(inQuietHours(s, new Date('2026-12-11T17:00:00Z'))).toBe(true);    // 22:30 IST
    expect(inQuietHours(s, new Date('2026-12-11T02:00:00Z'))).toBe(true);    // 07:30 IST
    expect(inQuietHours(s, new Date('2026-12-11T06:00:00Z'))).toBe(false);   // 11:30 IST
    expect(inQuietHours({ ...s, quiet_from: '13:00', quiet_to: '15:00' }, new Date('2026-12-11T08:00:00Z'))).toBe(true);   // 13:30 IST
    expect(inQuietHours({ ...s, quiet_on: false }, new Date('2026-12-11T17:00:00Z'))).toBe(false);
  });
});

let first = '';
describe('retargeting', () => {
  it('finds who received, did not read, read but did not reply, replied, or clicked an earlier campaign', async () => {
    first = await make(mkt); await launch(first); await runCampaignsOnce({ only: first });
    const rs = await recips(first); expect(rs.map((r: any) => r.status)).toEqual(['sent', 'sent', 'sent', 'sent']);
    const [p0, p1, p2, p3] = rs as any[];
    await applyStatus(p0.provider_message_id, 'read', new Date(), null);
    await applyStatus(p1.provider_message_id, 'delivered', new Date(), null);
    await applyStatus(p2.provider_message_id, 'failed', new Date(), '131049 This message was not delivered to maintain healthy ecosystem engagement');
    await applyStatus(p3.provider_message_id, 'read', new Date(), null);
    await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body) VALUES ($1,$2,'in','Yes please')`, [w.orgId, p0.phone]);
    await exec(`UPDATE wa_campaign_recipients SET clicked_at = NOW(3), clicks = 1 WHERE campaign_id = $1 AND phone = $2`, [first, p1.phone]);
    const count = async (op: string) => (await preview(op, first)).body.data.matched;
    expect(await count('got')).toBe(3);             // the failed one did not receive it
    expect(await count('not_read')).toBe(1);        // p1
    expect(await count('read_no_reply')).toBe(1);   // p3
    expect(await count('replied')).toBe(1);         // p0
    expect(await count('clicked')).toBe(1);         // p1
    expect((await preview('is', first)).status).toBe(400);
    expect((await preview('got', 'not-a-uuid')).status).toBe(400);
    expect((await preview('got', first, other)).body.data.matched).toBe(0);   // another organization cannot use it
    const rep = await w.admin.get(`/api/engage/campaigns/${first}`);
    expect(rep.body.data.follow_up.counts).toEqual({ got: 3, not_read: 1, read_no_reply: 1, replied: 1, clicked: 1 });
  });
  it('never retries a message Meta declined under its marketing limit', async () => {
    const r = await w.admin.post(`/api/engage/campaigns/${first}/retry-failed`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(200); expect(r.body.data.requeued).toBe(0);
  });
});

describe('quiet hours, Meta\'s marketing limit and the frequency cap', () => {
  it('waits during quiet hours, then sends, leaving out the person Meta limited', async () => {
    const now = new Date();
    await settings({ quiet_on: true, quiet_from: hm(new Date(now.getTime() - 3600_000)), quiet_to: hm(new Date(now.getTime() + 3600_000)) });
    const id = await make(mkt); const rv = await launch(id);
    expect(rv.send_rules).toMatchObject({ meta_limited: 1, frequency_cap: 0, will_send: 3 });
    expect(rv.warnings.join(' ')).toMatch(/quiet hours/);
    const before = sends.length; await runCampaignsOnce({ only: id });
    expect(sends.length).toBe(before);
    expect((await queryOne(`SELECT waiting_reason FROM wa_campaigns WHERE id = $1`, [id]))!.waiting_reason).toMatch(/quiet hours/);
    await settings({});
    await runCampaignsOnce({ only: id });
    expect(sends.length).toBe(before + 3);
    const rs = await recips(id) as any[];
    expect(rs.find((r) => r.phone === phones[2])).toMatchObject({ status: 'skipped', skip_reason: 'meta_limited' });
    expect(rs.filter((r) => r.status === 'sent')).toHaveLength(3);
  });
  it('skips people at the frequency cap for marketing only', async () => {
    await settings({ freq_cap: 2, freq_days: 7 });   // three people have had two marketing messages now
    const id = await make(mkt); const rv = await launch(id);
    expect(rv.send_rules).toMatchObject({ frequency_cap: 3, meta_limited: 1, will_send: 0 });
    const before = sends.length; await runCampaignsOnce({ only: id });
    expect(sends.length).toBe(before);
    expect((await recips(id)).map((r: any) => r.skip_reason).sort()).toEqual(['frequency_cap', 'frequency_cap', 'frequency_cap', 'meta_limited']);
    const rep = await w.admin.get(`/api/engage/campaigns/${id}`);
    expect(rep.body.data.delivery.skipped_while_sending).toEqual(expect.arrayContaining([{ reason: 'frequency_cap', count: 3 }, { reason: 'meta_limited', count: 1 }]));
    // a utility message (not marketing) is not limited by these rules
    const u = await make(util); const urv = await launch(u); expect(urv.send_rules).toBeNull();
    await runCampaignsOnce({ only: u }); expect((await recips(u)).filter((r: any) => r.status === 'sent')).toHaveLength(4);
    await settings({});
  });
});

describe('satisfaction survey', () => {
  const tap = (phone: string, replyId: string) => processInbound([{ providerId: `wamid.in.${uniq()}`, phone: phone.replace('+', ''), text: 'tap', replyId, name: 'Meera', orgId: w.orgId } as any]);
  const enc = encodeURIComponent;
  it('asks "How did we do?" when a chat is resolved, and records the answer', async () => {
    const ph = `+91${mobile()}`;
    await processInbound([{ providerId: `wamid.in.${uniq()}`, phone: ph.replace('+', ''), text: 'When is the next batch?', replyId: null, name: 'Meera', orgId: w.orgId } as any]);
    let r = await w.admin.put(`/api/engage/inbox/${enc(ph)}/state`, { status: 'resolved' });
    expect(r.body.data.survey).toEqual({ asked: false, reason: 'off' });
    await w.admin.put(`/api/engage/inbox/${enc(ph)}/state`, { status: 'open' });
    await settings({ csat_on: true, csat_question: 'How was your chat with Robo Academy?' });
    session.length = 0;
    r = await w.admin.put(`/api/engage/inbox/${enc(ph)}/state`, { status: 'resolved' });
    expect(r.body.data.survey).toEqual({ asked: true });
    const q = session.find((s) => s.to.replace(/\D/g, '') === ph.slice(1));
    expect(q?.m).toMatchObject({ type: 'buttons', body: 'How was your chat with Robo Academy?' });
    expect(q!.m.buttons).toHaveLength(3);
    const poor = q!.m.buttons.find((b: any) => b.id.endsWith(':1')).id as string;
    // resolving again the same day does not ask again
    await w.admin.put(`/api/engage/inbox/${enc(ph)}/state`, { status: 'open' });
    expect((await w.admin.put(`/api/engage/inbox/${enc(ph)}/state`, { status: 'resolved' })).body.data.survey).toEqual({ asked: false, reason: 'asked_recently' });
    // a poor score is saved, thanked, and puts the chat back with the team
    await tap(ph, poor);
    const row = await queryOne(`SELECT score, answered_at FROM wa_csat WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    expect(Number(row!.score)).toBe(1); expect(row!.answered_at).toBeTruthy();
    expect((await queryOne(`SELECT conv_status FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]))!.conv_status).toBe('open');
    expect(session.some((s) => s.m.type === 'text' && /sorry/.test(s.m.text))).toBe(true);
    // a made-up or another organization's answer id is not counted
    await tap(ph, `csat:${newId()}:3`);
    expect((await query(`SELECT 1 FROM wa_csat WHERE org_id = $1 AND score = 3`, [w.orgId]))).toHaveLength(0);
    const rep = await w.admin.get('/api/engage/csat');
    expect(rep.body.data.total).toMatchObject({ asked: 1, answered: 1, poor: 1, satisfied_pct: 0 });
    expect((await other.admin.get('/api/engage/csat')).body.data.total.asked).toBe(0);
  });
  it('does not ask once the 24-hour window has closed', async () => {
    const ph = `+91${mobile()}`;
    await processInbound([{ providerId: `wamid.in.${uniq()}`, phone: ph.replace('+', ''), text: 'Hi', replyId: null, name: 'Ravi', orgId: w.orgId } as any]);
    await exec(`UPDATE wa_contacts SET last_in_at = DATE_SUB(NOW(3), INTERVAL 30 HOUR) WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    expect((await w.admin.put(`/api/engage/inbox/${enc(ph)}/state`, { status: 'resolved' })).body.data.survey).toEqual({ asked: false, reason: 'window_closed' });
    await settings({});
  });
});

describe('AI template writer', () => {
  it('says so when AI is not set up', async () => {
    setAiRunner(null); const key = env.ANTHROPIC_API_KEY; (env as any).ANTHROPIC_API_KEY = undefined;
    const r = await w.admin.post('/api/engage/templates/ai-draft', { goal: 'Invite parents to the weekend robotics workshop' });
    (env as any).ANTHROPIC_API_KEY = key;
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/ANTHROPIC_API_KEY/);
  });
  it('returns a draft, flags numbers it was not given, and checks Meta\'s placeholder rules', async () => {
    let asked = '';
    setAiRunner((async (req: any) => { asked = req.user; return { name: 'Weekend Workshop Invite!', body: 'Hi {{1}}, our weekend robotics workshop is on {{2}}. Seats are ₹499 only. Reply YES to book.', footer: 'Reply STOP to opt out', variables: [{ meaning: 'Parent name', example: 'Meera' }, { meaning: 'Date', example: '14 Dec' }], quick_replies: ['Book a seat', 'Not now'] }; }) as any);
    const r = await w.admin.post('/api/engage/templates/ai-draft', { goal: 'Invite parents to the weekend robotics workshop', facts: 'Workshop for grades 3 to 8' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.draft).toMatchObject({ name: 'weekend_workshop_invite', category: 'MARKETING', footer: 'Reply STOP to opt out', quick_replies: ['Book a seat', 'Not now'] });
    expect(r.body.data.problems).toEqual([]);
    expect(r.body.data.warnings.join(' ')).toMatch(/499/);   // a price nobody gave it
    expect(asked).toMatch(/grades 3 to 8/);
    const t = client(await login(w.teachers.t1.email));
    expect((await t.post('/api/engage/templates/ai-draft', { goal: 'Invite parents to the weekend robotics workshop' })).status).toBe(403);
    setAiRunner(null);
  });
  it('catches placeholders Meta would reject', () => {
    const v = (k: number) => Array.from({ length: k }, () => ({ meaning: 'x', example: 'y' }));
    expect(checkDraft({ name: 'a', body: 'Hi {{1}}, see {{3}} soon', variables: v(2) }, []).problems.join(' ')).toMatch(/\{\{2\}\} is missing/);
    expect(checkDraft({ name: 'a', body: '{{1}} is here today', variables: v(1) }, []).problems.join(' ')).toMatch(/starts or ends/);
    expect(checkDraft({ name: 'a', body: 'Hi {{1}} {{2}} there', variables: v(2) }, []).problems.join(' ')).toMatch(/next to each other/);
    expect(checkDraft({ name: 'a', body: 'Hi {{1}}, classes start at 10 on Monday', variables: v(1) }, ['classes start at 10']).warnings).toEqual([]);
  });
});
