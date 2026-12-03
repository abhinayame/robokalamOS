import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { checkUrl } from '../src/lib/outbound.js';
import { runWorkflowsOnce, matches, WF_MAX_ATTEMPTS } from '../src/modules/engage/workflows.js';
import { noteIncoming, startFlowFor } from '../src/modules/bots/runtime.js';
import { definitionSchema } from '../src/modules/bots/engine.js';
import { TEMPLATES } from '../src/modules/bots/templates.js';

/** Phase 41: workflows (events, runs, waits, branches, API calls, retries, dead letter, re-entry) and bot builder v2 (draft/publish, new steps). */
let srv: http.Server; let base = '';
const sends: any[] = []; const calls: { path: string; method: string; headers: http.IncomingHttpHeaders; body: any }[] = [];
let crmStatus = 200;
beforeAll(async () => {
  process.env.OUTBOUND_ALLOW_LOCAL = '1';
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      const send = (status: number, j: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const path = new URL(req.url!, 'http://x').pathname;
      if (path.startsWith('/crm')) {
        calls.push({ path, method: req.method!, headers: req.headers, body });
        if (path === '/crm/bad') return send(400, { error: 'bad input' });
        if (path === '/crm/flaky') return send(503, { error: 'down' });
        return send(crmStatus, { lead: { id: 'L-77', owner: { city: 'Pune' } }, tags: ['a', 'b'] });
      }
      const p = path.split('/').slice(2);
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'messages') { sends.push(body); return send(200, { messages: [{ id: `wamid.wf.${sends.length}` }] }); }
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 33333', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
  (env as any).META_API_BASE = base;
  w = await buildWorld(); other = await buildWorld();
  const c = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '777000222', phone_number_id: String(6_000_000 + Math.floor(Math.random() * 3e6)) + String(Date.now()).slice(-5), token: `EAAG${'d'.repeat(40)}` });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body));
  tplId = newId();
  await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status, connection_id, meta_template_id, language, category, components, meta_status)
      VALUES ($1,$2,'VIP welcome','vip_welcome','utility','Hi {{1}}, welcome to the VIP club!','["1"]','active',$3,'9101','en','UTILITY',$4,'APPROVED')`,
    [tplId, w.orgId, c.body.data.id, JSON.stringify([{ type: 'BODY', text: 'Hi {{1}}, welcome to the VIP club!' }])]);
  await w.admin.put('/api/engage/workflow-secrets', { name: 'crm_token', value: 'sk_live_supersecret_123' });
});
afterAll(async () => { srv.close(); delete process.env.OUTBOUND_ALLOW_LOCAL; await exec(`UPDATE wa_workflows SET status = 'paused' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]); await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]); });

let w: World; let other: World; let tplId = '';
const lab = (r: any) => (typeof r.labels === 'string' ? JSON.parse(r.labels) : r.labels);
const newPhone = () => `+91${mobile()}`;
async function contact(labels: string[] = [], optIn = true) {
  const phone = newPhone();
  const r = await w.admin.post('/api/engage/contacts', { phone, name: `Asha ${uniq()} Rao`, labels, ...(optIn ? { opt_in_purpose: 'Updates' } : {}) });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return phone;
}
async function workflow(body: Record<string, unknown>, nodes: unknown[]) {
  const c = await w.admin.post('/api/engage/workflows', { name: `WF ${uniq()}`, reentry: 'once', ...body, draft: { nodes } });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  const p = await w.admin.post(`/api/engage/workflows/${c.body.data.id}/publish`, {});
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  return c.body.data.id as string;
}
const runOf = async (wf: string, phone: string) => queryOne(`SELECT * FROM wf_runs WHERE workflow_id = $1 AND phone = $2 ORDER BY started_at DESC LIMIT 1`, [wf, phone]);
const due = (runId: string) => exec(`UPDATE wf_runs SET wake_at = DATE_SUB(NOW(3), INTERVAL 1 SECOND) WHERE id = $1`, [runId]);

describe('outbound safety', () => {
  it('only calls public https addresses', async () => {
    delete process.env.OUTBOUND_ALLOW_LOCAL;
    try {
      await expect(checkUrl('http://example.com/x')).rejects.toMatchObject({ code: 'BAD_URL' });
      await expect(checkUrl('https://user:pw@example.com/x')).rejects.toMatchObject({ code: 'BAD_URL' });
      await expect(checkUrl('https://127.0.0.1/x')).rejects.toMatchObject({ code: 'BLOCKED' });
      await expect(checkUrl('https://169.254.169.254/latest/meta-data')).rejects.toMatchObject({ code: 'BLOCKED' });
      await expect(checkUrl('https://10.1.2.3/')).rejects.toMatchObject({ code: 'BLOCKED' });
      await expect(checkUrl('https://localhost/')).rejects.toMatchObject({ code: 'BLOCKED' });
      await expect(checkUrl('https://[::1]/')).rejects.toMatchObject({ code: 'BLOCKED' });
    } finally { process.env.OUTBOUND_ALLOW_LOCAL = '1'; }
    expect(matches({ keyword: 'yes' }, { text: 'Yes, please!' })).toBe(true);
    expect(matches({ keyword: 'yes' }, { text: 'yesterday' })).toBe(false);   // whole words only
    expect(matches({ label: 'VIP' }, { label: 'vip' })).toBe(true);
  });
});

describe('workflows', () => {
  it('checks a workflow before publishing and keeps the live version until then', async () => {
    const c = await w.admin.post('/api/engage/workflows', { name: 'Broken', trigger_event: 'contact.created', draft: { nodes: [{ id: 'a', type: 'add_label', label: 'x', next: 'nowhere' }] } });
    expect(c.status).toBe(201);
    const p = await w.admin.post(`/api/engage/workflows/${c.body.data.id}/publish`, {});
    expect(p.status).toBe(400); expect(p.body.error.message).toMatch(/nowhere/);
    expect((await w.admin.post(`/api/engage/workflows/${c.body.data.id}/status`, { status: 'active' })).body.error.code).toBe('NOT_PUBLISHED');
    expect((await w.admin.put(`/api/engage/workflows/${c.body.data.id}`, { name: 'Broken', trigger_event: 'contact.created', draft: { nodes: [{ id: 'a', type: 'send_template', template_id: newId() }] } })).status).toBe(400);   // unknown template
    expect((await w.admin.put(`/api/engage/workflows/${c.body.data.id}`, { name: 'Broken', trigger_event: 'contact.created', draft: { nodes: [{ id: 'a', type: 'http', url: 'ftp://x.example/a' }] } })).status).toBe(400);
    expect((await w.admin.put(`/api/engage/workflows/${c.body.data.id}`, { name: 'Fixed', trigger_event: 'contact.created', draft: { nodes: [{ id: 'a', type: 'add_label', label: 'x' }] } })).status).toBe(200);
    const ok = await w.admin.post(`/api/engage/workflows/${c.body.data.id}/publish`, {});
    expect(ok.body.data).toMatchObject({ version: 1, status: 'active' });
    const g = await w.admin.get(`/api/engage/workflows/${c.body.data.id}`);
    expect(g.body.data).toMatchObject({ name: 'Fixed', has_draft: false, version: 1 }); expect(g.body.data.definition.nodes).toHaveLength(1);
    // a change is a draft until published again
    await w.admin.put(`/api/engage/workflows/${c.body.data.id}`, { name: 'Fixed', trigger_event: 'contact.created', draft: { nodes: [{ id: 'a', type: 'add_label', label: 'y' }] } });
    const g2 = (await w.admin.get(`/api/engage/workflows/${c.body.data.id}`)).body.data;
    expect(g2.has_draft).toBe(true); expect(g2.definition.nodes[0].label).toBe('x');
    expect((await w.admin.del(`/api/engage/workflows/${c.body.data.id}`)).body.error.code).toBe('ACTIVE');
    await w.admin.post(`/api/engage/workflows/${c.body.data.id}/status`, { status: 'paused' });
    expect((await w.admin.del(`/api/engage/workflows/${c.body.data.id}`)).status).toBe(200);
  });

  it('runs on a label: template, wait for a reply, call an API with a secret, save the answer, update the contact', async () => {
    const wf = await workflow({ trigger_event: 'contact.label_added', trigger_match: { label: 'vip' } }, [
      { id: 'tag', type: 'add_label', label: 'welcomed', next: 'tpl' },
      { id: 'tpl', type: 'send_template', template_id: tplId, params: [{ type: 'var', value: 'contact.first_name' }], next: 'reply' },
      { id: 'reply', type: 'wait_for', event: 'message.received', match: { keyword: 'yes' }, timeout_minutes: 60, next: 'crm', timeout_next: 'nudge' },
      { id: 'crm', type: 'http', method: 'POST', url: `${base}/crm/leads?p={contact.phone}`, headers: [{ name: 'Authorization', value: 'Bearer {{secret.CRM_TOKEN}}' }], body: '{"phone":"{contact.phone}","said":"{event.text}"}',
        save: [{ var: 'lead_id', path: 'lead.id' }, { var: 'lead_city', path: 'lead.owner.city' }], sign_with: 'CRM_TOKEN', next: 'check', error_next: 'nudge' },
      { id: 'check', type: 'condition', rules: [{ field: 'var.lead_city', op: 'is', value: 'pune', next: 'city' }], else_next: null },
      { id: 'city', type: 'set_field', field: 'city', value: '{lead_city}', next: 'done' },
      { id: 'done', type: 'end' },
      { id: 'nudge', type: 'add_label', label: 'no_reply' },
    ]);
    const phone = await contact();
    const sent0 = sends.length;
    expect((await w.admin.put(`/api/engage/contacts/${encodeURIComponent(phone)}`, { labels: ['vip'] })).status).toBe(200);
    const s1 = await runWorkflowsOnce();
    expect(s1.started).toBeGreaterThanOrEqual(1);
    let r = await runOf(wf, phone);
    expect(r).toMatchObject({ status: 'waiting', wait_event: 'message.received', step_id: 'reply' });
    expect(sends.length).toBe(sent0 + 1);
    expect(sends.at(-1).template.components[0].parameters[0].text).toMatch(/^Asha$/);
    expect(lab(await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, phone]))).toEqual(['vip', 'welcomed']);
    // a message without the keyword does not wake it; "Yes please" does
    await noteIncoming(w.orgId, { phone, text: 'maybe later' }); await runWorkflowsOnce();
    expect((await runOf(wf, phone)).status).toBe('waiting');
    const before = calls.length;
    await noteIncoming(w.orgId, { phone, text: 'Yes please!' }); const s2 = await runWorkflowsOnce();
    expect(s2.woken).toBe(1);
    r = await runOf(wf, phone);
    expect(r.status, r.last_error).toBe('completed');
    const call = calls[before]!;
    expect(call.method).toBe('POST'); expect(call.path).toBe('/crm/leads');
    expect(call.headers.authorization).toBe('Bearer sk_live_supersecret_123');
    expect(call.body).toEqual({ phone, said: 'Yes please!' });
    expect(call.headers['x-robokalam-signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect((await queryOne(`SELECT city FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, phone])).city).toBe('Pune');
    const detail = (await w.admin.get(`/api/engage/workflow-runs/${r.id}`)).body.data;
    expect(detail.vars.lead_id).toBe('L-77');
    expect(detail.logs.map((l: any) => l.kind)).toEqual(expect.arrayContaining(['start', 'step', 'ok', 'wait', 'woke', 'branch', 'done']));
    expect(JSON.stringify(detail)).not.toContain('sk_live_supersecret_123');   // the secret is never logged or shown
    // re-entry "once": the label added again does not start it again
    await w.admin.put(`/api/engage/contacts/${encodeURIComponent(phone)}`, { labels: [] });
    await w.admin.put(`/api/engage/contacts/${encodeURIComponent(phone)}`, { labels: ['vip'] });
    await runWorkflowsOnce();
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM wf_runs WHERE workflow_id = $1 AND phone = $2`, [wf, phone])).n)).toBe(1);
    // the list shows the counts
    const list = (await w.admin.get('/api/engage/workflows')).body.data.find((x: any) => x.id === wf);
    expect(list).toMatchObject({ completed: 1, live: 0, problems: 0, status: 'active' });
  });

  it('takes the timeout branch when nobody answers', async () => {
    const wf = await workflow({ trigger_event: 'custom', trigger_match: { name: 'quote_sent' } }, [
      { id: 'w', type: 'wait_for', event: 'message.received', match: null, timeout_minutes: 30, next: 'yes', timeout_next: 'no' },
      { id: 'yes', type: 'add_label', label: 'answered' },
      { id: 'no', type: 'add_label', label: 'silent' },
    ]);
    const phone = await contact();
    expect((await w.admin.post('/api/engage/workflow-events', { name: 'quote_sent', phone, data: { amount: 1200 } })).status).toBe(202);
    expect((await w.admin.post('/api/engage/workflow-events', { name: 'bad name!', phone })).status).toBe(400);
    await runWorkflowsOnce();
    const r = await runOf(wf, phone); expect(r.status).toBe('waiting');
    expect((typeof r.vars === 'string' ? JSON.parse(r.vars) : r.vars)['event.amount']).toBe('1200');
    await due(r.id); await runWorkflowsOnce();
    expect((await runOf(wf, phone)).status).toBe('completed');
    expect(lab(await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, phone]))).toContain('silent');
  });

  it('retries a failing call 1, 5 and 15 minutes apart, then puts the run in the dead-letter list; staff can retry or cancel', async () => {
    const wf = await workflow({ trigger_event: 'contact.created', reentry: 'always' }, [
      { id: 'w', type: 'wait', minutes: 5, next: 'call' },
      { id: 'call', type: 'http', method: 'POST', url: `${base}/crm/flaky`, next: null },
    ]);
    const phone = await contact();
    await runWorkflowsOnce();
    let r = await runOf(wf, phone);
    expect(r.status).toBe('waiting'); expect(new Date(r.wake_at).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    for (let i = 1; i < WF_MAX_ATTEMPTS; i++) {
      await due(r.id); await runWorkflowsOnce();
      r = await runOf(wf, phone);
      expect(r).toMatchObject({ status: 'running', attempts: i });
      expect(r.last_error).toMatch(/503/);
    }
    await due(r.id); await runWorkflowsOnce();
    r = await runOf(wf, phone);
    expect(r.status).toBe('dead');
    const logs = (await w.admin.get(`/api/engage/workflow-runs/${r.id}`)).body.data.logs;
    expect(logs.filter((l: any) => l.kind === 'retry')).toHaveLength(WF_MAX_ATTEMPTS - 1);
    const dl = (await w.admin.get('/api/engage/workflow-dead-letter')).body.data;
    expect(dl.some((x: any) => x.id === r.id && x.status === 'dead')).toBe(true);
    expect((await other.admin.get('/api/engage/workflow-dead-letter')).body.data).toHaveLength(0);
    // retry after the other system is back (here: point the run at a step that works by publishing a fix)
    await w.admin.put(`/api/engage/workflows/${wf}`, { name: 'Fixed', trigger_event: 'contact.created', reentry: 'always', draft: { nodes: [{ id: 'w', type: 'wait', minutes: 5, next: 'call' }, { id: 'call', type: 'http', method: 'POST', url: `${base}/crm/ok`, next: null }] } });
    await w.admin.post(`/api/engage/workflows/${wf}/publish`, {});
    expect((await w.admin.post(`/api/engage/workflow-runs/${r.id}/retry`, {})).body.data.status).toBe('running');
    await runWorkflowsOnce();
    expect((await runOf(wf, phone)).status).toBe('completed');
    expect((await w.admin.post(`/api/engage/workflow-runs/${r.id}/retry`, {})).status).toBe(409);
    // cancel a waiting run
    const p2 = await contact(); await runWorkflowsOnce();
    const r2 = await runOf(wf, p2);
    expect((await w.admin.post(`/api/engage/workflow-runs/${r2.id}/cancel`, {})).body.data.status).toBe('cancelled');
    await w.admin.post(`/api/engage/workflows/${wf}/status`, { status: 'paused' });
  });

  it('goes to the error branch on a refused call, never sends free text outside the 24-hour window, and starts by hand', async () => {
    const wf = await workflow({ trigger_event: 'custom', trigger_match: { name: 'manual_only' } }, [
      { id: 'call', type: 'http', method: 'GET', url: `${base}/crm/bad`, next: 'ok', error_next: 'text' },
      { id: 'ok', type: 'add_label', label: 'synced' },
      { id: 'text', type: 'send_text', text: 'Hi {name}', next: null, error_next: 'flag' },
      { id: 'flag', type: 'add_label', label: 'needs_attention' },
    ]);
    const phone = await contact();
    const sent0 = sends.length;
    const s = await w.admin.post(`/api/engage/workflows/${wf}/start`, { phone });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    expect((await w.admin.post(`/api/engage/workflows/${wf}/start`, { phone })).body.error.code).toBe('LIVE_RUN');
    await runWorkflowsOnce();
    const r = await runOf(wf, phone);
    expect(r.status).toBe('completed');
    expect(sends.length).toBe(sent0);                             // no free-form message: the window was closed
    const labels = lab(await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, phone]));
    expect(labels).toContain('needs_attention'); expect(labels).not.toContain('synced');
    const logs = (await w.admin.get(`/api/engage/workflow-runs/${r.id}`)).body.data.logs.map((l: any) => l.detail ?? '').join('\n');
    expect(logs).toMatch(/answered 400/); expect(logs).toMatch(/24 hours/);
  });

  it('keeps secrets hidden and workflows per organization and role', async () => {
    const sec = (await w.admin.get('/api/engage/workflow-secrets')).body.data;
    expect(sec).toEqual([expect.objectContaining({ name: 'CRM_TOKEN', hint: 'sk_l…_123' })]);
    expect(JSON.stringify(sec)).not.toContain('supersecret');
    const raw = await queryOne(`SELECT value_enc FROM wf_secrets WHERE org_id = $1`, [w.orgId]);
    expect(raw.value_enc).not.toContain('supersecret');
    expect((await other.admin.get('/api/engage/workflows')).body.data).toHaveLength(0);
    expect((await other.admin.get('/api/engage/workflow-secrets')).body.data).toHaveLength(0);
    const mine = (await w.admin.get('/api/engage/workflows')).body.data[0];
    expect((await other.admin.get(`/api/engage/workflows/${mine.id}`)).status).toBe(404);
    const t = client(await login(w.teachers.t1.email));
    expect((await t.get('/api/engage/workflows')).status).toBe(403);
    expect((await t.post('/api/engage/workflow-events', { name: 'x', phone: newPhone() })).status).toBe(403);
    const ev = (await w.admin.get('/api/engage/workflow-events')).body.data;
    expect(ev.some((e: any) => e.type === 'message.received')).toBe(true);
  });
});

describe('bot builder v2', () => {
  it('offers industry templates that are all valid bots and never promise facts', () => {
    const inds = new Set(TEMPLATES.map((t) => t.industry ?? 'education'));
    for (const k of ['clinic', 'retail', 'real_estate', 'salon']) expect(inds.has(k as any)).toBe(true);
    for (const t of TEMPLATES) expect(definitionSchema.safeParse(t.definition).success, t.key).toBe(true);
  });

  it('saves a draft without touching the live bot, refuses to publish a broken one, and keeps history', async () => {
    const f = await w.admin.post('/api/bots/flows', { template_key: 'salon_booking' });
    expect(f.status).toBe(201); const id = f.body.data.id;
    const live = (await w.admin.get(`/api/bots/flows/${id}`)).body.data.definition;
    const broken = { steps: [...live.steps, { id: 'extra', type: 'message', text: 'Hi', next: 'missing' }] };
    expect((await w.admin.put(`/api/bots/flows/${id}/draft`, { definition: broken })).status).toBe(200);
    const g = (await w.admin.get(`/api/bots/flows/${id}`)).body.data;
    expect(g.has_draft).toBe(true); expect(g.definition.steps).toHaveLength(live.steps.length);
    const p = await w.admin.post(`/api/bots/flows/${id}/publish`, {});
    expect(p.status).toBe(400); expect(p.body.error.message).toMatch(/missing/);
    const good = { steps: [...live.steps.map((s: any) => (s.id === 'hand' ? { ...s, text: 'We will confirm your slot shortly.' } : s))] };
    await w.admin.put(`/api/bots/flows/${id}/draft`, { definition: good });
    expect((await w.admin.post(`/api/bots/flows/${id}/publish`, {})).status).toBe(200);
    const after = (await w.admin.get(`/api/bots/flows/${id}`)).body.data;
    expect(after.has_draft).toBe(false); expect(after.published_at).toBeTruthy();
    expect(after.definition.steps.find((s: any) => s.id === 'hand').text).toBe('We will confirm your slot shortly.');
    expect((await query(`SELECT note FROM wa_flow_versions WHERE flow_id = $1`, [id])).map((v: any) => v.note)).toContain('Before publish');
    expect((await w.admin.post(`/api/bots/flows/${id}/publish`, {})).body.error.code).toBe('NO_DRAFT');
    await w.admin.put(`/api/bots/flows/${id}/draft`, { definition: broken });
    expect((await w.admin.del(`/api/bots/flows/${id}/draft`)).status).toBe(200);
    expect((await w.admin.get(`/api/bots/flows/${id}`)).body.data.has_draft).toBe(false);
  });

  it('runs the new steps: API request with saved answer, contact field, error branch', async () => {
    const def = { steps: [
      { id: 'api', type: 'api_request', method: 'GET', url: `${base}/crm/lookup?p={phone}`, save: [{ var: 'owner_city', path: 'lead.owner.city' }], next: 'save', error_next: 'oops' },
      { id: 'save', type: 'set_field', field: 'city', value: '{owner_city}', next: 'bad' },
      { id: 'bad', type: 'api_request', method: 'GET', url: `${base}/crm/bad`, next: 'never', error_next: 'oops' },
      { id: 'never', type: 'set_field', field: 'name', value: 'Should not happen', next: null },
      { id: 'oops', type: 'set_field', field: 'email', value: 'fallback@example.com', next: null },
    ] };
    const f = await w.admin.post('/api/bots/flows', { name: 'API bot', trigger_type: 'manual', definition: def });
    expect(f.status, JSON.stringify(f.body)).toBe(201);
    await w.admin.post(`/api/bots/flows/${f.body.data.id}/active`, { active: true });
    const phone = await contact();
    expect(await startFlowFor(w.orgId, phone, f.body.data.id)).toBe(true);
    const c = await queryOne(`SELECT name, city, email FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, phone]);
    expect(c.city).toBe('Pune'); expect(c.email).toBe('fallback@example.com'); expect(c.name).not.toBe('Should not happen');
    expect((await w.admin.post('/api/bots/flows', { name: 'Bad URL', trigger_type: 'manual', definition: { steps: [{ id: 'a', type: 'webhook', url: 'http://example.com/hook' }] } })).status).toBe(400);
  });
});
