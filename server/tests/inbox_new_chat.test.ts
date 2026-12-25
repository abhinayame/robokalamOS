import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { buildWorld, client, login, mobile, uniq, type World } from './helpers.js';

/** Phase 52: a team member starts a WhatsApp chat with any number from the team inbox, with an approved template. */
let srv: http.Server; const sends: { to: string; body: any }[] = []; let n = 0;
let w: World; let other: World; let connId = ''; let tpl = ''; let poster = ''; let pending = '';
const start = (b: Record<string, unknown>, who = w.admin) => who.post('/api/bots/new-chat', { template_id: tpl, params: ['Mrs. Lakshmi Reddy', 'Abhyas High School'], consent: true, ...b });

beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      const send = (status: number, j: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const p = new URL(req.url!, 'http://x').pathname.split('/').slice(2);
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'messages') { sends.push({ to: body.to, body }); return send(200, { messages: [{ id: `wamid.nc.${++n}.${uniq()}` }] }); }
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 52525', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(srv.address() as any).port}`;
  w = await buildWorld(); other = await buildWorld();
  const c = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '777000152', phone_number_id: String(6_000_000 + Math.floor(Math.random() * 3e6)) + String(Date.now()).slice(-5), token: `EAAG${'e'.repeat(40)}` });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body)); connId = c.body.data.id;
  tpl = newId(); poster = newId(); pending = newId();
  const body = 'Dear {{1}}, we would like to conduct a robotics workshop at {{2}}. Would you like to book a date?';
  const rows: [string, string, string, unknown[]][] = [
    [tpl, 'nc_invite', 'APPROVED', [{ type: 'BODY', text: body }]],
    [poster, 'nc_poster', 'APPROVED', [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: body }]],
    [pending, 'nc_pending', 'PENDING', [{ type: 'BODY', text: body }]],
  ];
  for (const [id, name, st, comps] of rows)
    await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status, connection_id, meta_template_id, language, category, components, meta_status)
      VALUES ($1,$2,$3,$3,'marketing',$4,'["name","school"]','active',$5,$6,'en','MARKETING',$7,$8)`, [id, w.orgId, name, body, connId, String(9500 + Math.floor(Math.random() * 1e6)), JSON.stringify(comps), st]);
});
afterAll(async () => { srv.close(); await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]); });

describe('start a chat with any number', () => {
  it('lists only templates that can be sent, with what each needs', async () => {
    const r = await w.admin.get('/api/bots/new-chat/templates');
    expect(r.status).toBe(200);
    const names = r.body.data.map((t: any) => t.name);
    expect(names).toEqual(expect.arrayContaining(['nc_invite', 'nc_poster'])); expect(names).not.toContain('nc_pending');
    expect(r.body.data.find((t: any) => t.name === 'nc_poster')).toMatchObject({ header_media: 'image', variable_names: ['name', 'school'], category: 'MARKETING' });
    expect((await other.admin.get('/api/bots/new-chat/templates')).body.data.map((t: any) => t.name)).not.toContain('nc_invite');
  });

  it('sends a template to a new 10-digit number, creates the contact once, records consent, assigns it and shows it in the inbox', async () => {
    const digits = mobile(); const ph = `+91${digits}`; const before = sends.length;
    const r = await start({ phone: `${digits.slice(0, 5)} ${digits.slice(5)}`, name: 'Lakshmi Reddy' });
    expect(r.status).toBe(201); expect(r.body.data).toEqual({ phone: ph, created: true });
    const s = sends.slice(before); expect(s).toHaveLength(1); expect(s[0]!.to).toBe(ph.slice(1));
    expect(s[0]!.body.template.name).toBe('nc_invite');
    expect(JSON.stringify(s[0]!.body.template.components)).toContain('Abhyas High School');
    const c = await queryOne(`SELECT name, source, opted_in_at, assigned_to, started_at, conv_status, last_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    expect(c).toMatchObject({ name: 'Lakshmi Reddy', source: 'inbox', conv_status: 'open', last_in_at: null });
    expect(c!.opted_in_at).not.toBeNull(); expect(c!.started_at).not.toBeNull(); expect(c!.assigned_to).toBeTruthy();
    expect(await queryOne(`SELECT source, purpose FROM wa_consents WHERE org_id = $1 AND phone = $2`, [w.orgId, ph])).toMatchObject({ source: 'staff' });
    // in the inbox before any reply (open, mine), with the template in the chat; the 24-hour window is not opened by our own message
    for (const view of ['open', 'mine']) expect((await w.admin.get(`/api/bots/inbox?view=${view}`)).body.data.map((x: any) => x.phone), view).toContain(ph);
    const th = await w.admin.get(`/api/bots/inbox/${encodeURIComponent(ph)}`);
    expect(JSON.stringify(th.body.data)).toContain('[template: nc_invite]');
    expect(await queryOne(`SELECT by_user_id FROM wa_conversation WHERE org_id = $1 AND phone = $2 ORDER BY id DESC LIMIT 1`, [w.orgId, ph])).toMatchObject({ by_user_id: c!.assigned_to });
    expect((await w.admin.post(`/api/bots/inbox/${encodeURIComponent(ph)}/reply`, { text: 'Hello' })).status).toBe(409);
    // again: no duplicate contact, the saved name is kept
    const again = await start({ phone: ph, name: 'Someone Else' });
    expect(again.status).toBe(201); expect(again.body.data.created).toBe(false);
    expect((await query(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]))).toEqual([{ name: 'Lakshmi Reddy' }]);
    expect(await queryOne(`SELECT action FROM audit_logs WHERE org_id = $1 AND action = 'inbox.new_chat' LIMIT 1`, [w.orgId])).toBeTruthy();
  });

  it('never messages a number that replied STOP, and leaves the STOP in place', async () => {
    const ph = `+91${mobile()}`;
    await exec(`INSERT INTO whatsapp_optouts (id, org_id, phone, reason) VALUES ($1,$2,$3,'STOP')`, [newId(), w.orgId, ph]);
    const before = sends.length; const r = await start({ phone: ph });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('OPTED_OUT');
    expect(sends.length).toBe(before);
    expect(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph])).toBeTruthy();
    expect(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph])).toBeNull();
  });

  it('checks the number, consent, values, header link and template, and is for inbox managers of the same organization only', async () => {
    const ph = `+91${mobile()}`; const before = sends.length;
    expect((await start({ phone: ph, consent: false })).status).toBe(400);
    expect((await start({ phone: '12345' })).status).toBe(400);
    expect((await start({ phone: ph, params: ['Only one'] })).status).toBe(400);
    expect((await start({ phone: ph, template_id: poster })).status).toBe(400);
    expect((await start({ phone: ph, template_id: poster, header_url: 'http://insecure.example/p.jpg' })).status).toBe(400);
    expect((await start({ phone: ph, template_id: pending })).status).toBe(400);
    expect((await start({ phone: ph }, other.admin)).status).toBe(400);              // another organization's template
    const teacher = client(await login(w.teachers.t1.email));
    expect((await start({ phone: ph }, teacher)).status).toBe(403);
    expect(sends.length).toBe(before);
    expect(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph])).toBeNull();
    const ok = await start({ phone: ph, template_id: poster, header_url: 'https://example.com/poster.jpg' });
    expect(ok.status).toBe(201);
    expect(JSON.stringify(sends.at(-1)!.body.template.components)).toContain('https://example.com/poster.jpg');
  });

  it('respects Meta\'s marketing limit for that number', async () => {
    const ph = `+91${mobile()}`;
    const camp = newId();
    await exec(`INSERT INTO wa_campaigns (id, org_id, name, template_id, connection_id, status, created_by) VALUES ($1,$2,'limit test',$3,$4,'completed',NULL)`, [camp, w.orgId, tpl, connId]);
    const has = await queryOne(`SELECT id FROM wa_campaigns WHERE id = $1`, [camp]);
    expect(has).toBeTruthy();
    await exec(`INSERT INTO wa_campaign_recipients (campaign_id, org_id, phone, status, error, sent_at) VALUES ($1,$2,$3,'failed','131049: limit',NOW(3))`, [camp, w.orgId, ph]);
    const r = await start({ phone: ph });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('META_LIMITED');
  });
});
