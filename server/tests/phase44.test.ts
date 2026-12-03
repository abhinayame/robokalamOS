import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, query, queryOne } from '../src/db/pool.js';
import { assertWithin, snapshotUsageOnce, within } from '../src/modules/billing/plans.js';
import { beat, resetBeats, runAlertsOnce } from '../src/modules/system/ops.js';
import { PASSWORD, app, buildWorld, client, createSuperAdmin, login, mobile, uniq, type World } from './helpers.js';

/** Phase 44: roles, plans and limits, Razorpay subscriptions and invoices, the platform owner's pages, and monitoring. */
let srv: http.Server; let w: World; let other: World; let sa: ReturnType<typeof client>;
const subs = new Map<string, any>(); const calls: { method: string; path: string; body: any }[] = []; const invoices: any[] = [];
const HOOK = 'saas-hook-secret-123';
beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => {
      const send = (s: number, j: unknown) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const u = new URL(req.url!, 'http://x'); const body = raw ? JSON.parse(raw) : null; calls.push({ method: req.method!, path: u.pathname, body });
      if (req.headers.authorization !== `Basic ${Buffer.from('rzp_test_saas01:saas_secret_abcdef').toString('base64')}`) return send(401, { error: { description: 'bad key' } });
      if (u.pathname === '/v1/subscriptions' && req.method === 'POST') { const id = `sub_${uniq()}`; subs.set(id, { id, plan_id: body.plan_id, status: 'created', notes: body.notes }); return send(200, { id, status: 'created', short_url: `https://rzp.io/i/${id}` }); }
      const m = /^\/v1\/subscriptions\/([^/]+)(\/cancel)?$/.exec(u.pathname);
      if (m) { const s = subs.get(m[1]!); if (!s) return send(404, { error: { description: 'no such subscription' } }); if (m[2]) s.cancel = body; else if (req.method === 'PATCH') s.change = body; return send(200, s); }
      if (u.pathname === '/v1/invoices') return send(200, { items: invoices.filter((i) => i.subscription_id === u.searchParams.get('subscription_id')) });
      send(404, {});
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  Object.assign(env as any, { RAZORPAY_BASE_URL: `http://127.0.0.1:${(srv.address() as any).port}`, SAAS_RAZORPAY_KEY_ID: 'rzp_test_saas01', SAAS_RAZORPAY_KEY_SECRET: 'saas_secret_abcdef', SAAS_RAZORPAY_WEBHOOK_SECRET: HOOK });
  w = await buildWorld(); other = await buildWorld();
  await createSuperAdmin(); sa = client(await login('owner@robokalam.test'));
});
afterAll(() => { srv.close(); });

const staff = async (who: ReturnType<typeof client>, role: string, extra: object = {}) => {
  const email = `${role}-${uniq()}@test.dev`;
  const r = await who.post('/api/users', { full_name: `A ${role}`, email, password: PASSWORD, roles: [{ role }], ...extra });
  return { r, email, id: r.body?.data?.id as string };
};
const as = async (email: string, orgId?: string) => client(await login(email), orgId);
async function freshOrg() {
  const slug = `p44-${uniq()}`.toLowerCase(); const email = `own-${slug}@test.dev`;
  const o = await sa.post('/api/organizations', { name: `P44 ${slug}`, slug, admin: { full_name: 'Owner', email, password: PASSWORD } });
  expect(o.status).toBe(201);
  return { orgId: o.body.data.organization.id as string, owner: await as(email), email };
}
const hook = (payload: unknown) => { const raw = JSON.stringify(payload); return request(app).post('/api/webhooks/billing/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', crypto.createHmac('sha256', HOOK).update(raw).digest('hex')).send(raw); };

describe('roles', () => {
  it('adds the seven team roles; the first admin owns the organization; only owners make or change owners', async () => {
    const codes = (await query(`SELECT code FROM roles`)).map((r: any) => r.code);
    for (const c of ['owner', 'marketing_manager', 'sales_manager', 'support_manager', 'agent', 'analyst', 'developer', 'org_admin', 'teacher', 'counsellor', 'accountant']) expect(codes).toContain(c);
    const me = await w.admin.get('/api/auth/me'); expect(me.body.data.roles).toEqual(expect.arrayContaining(['org_admin', 'owner']));
    // the existing admin role kept its permissions and gained billing
    const adminPerms = (await query(`SELECT p.code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.code = 'org_admin'`)).map((r: any) => r.code);
    expect(adminPerms).toEqual(expect.arrayContaining(['user:manage', 'engage:manage', 'fee:manage', 'billing:manage']));
    // an organization admin who is not an owner cannot make owners or change one
    const adm = await staff(w.admin, 'org_admin'); expect(adm.r.status).toBe(201); const admin2 = await as(adm.email);
    expect((await staff(admin2, 'owner')).r.status).toBe(403);
    const ownerId = me.body.data.id;
    expect((await admin2.put(`/api/users/${ownerId}/roles`, { roles: [{ role: 'teacher' }] })).status).toBe(403);
    expect((await admin2.patch(`/api/users/${ownerId}`, { status: 'disabled' })).status).toBe(403);
    // an owner can make another owner; the last owner cannot be removed
    const o2 = await staff(w.admin, 'owner'); expect(o2.r.status).toBe(201);
    const owner2 = await as(o2.email);
    expect((await owner2.put(`/api/users/${ownerId}/roles`, { roles: [{ role: 'org_admin' }] })).status).toBe(200);
    expect((await w.admin.put(`/api/users/${o2.id}/roles`, { roles: [{ role: 'org_admin' }] })).status).toBe(403);   // no longer an owner
    const solo = await freshOrg(); const sme = await solo.owner.get('/api/auth/me');
    const other2 = await staff(solo.owner, 'owner'); const o3 = await as(other2.email);
    expect((await o3.put(`/api/users/${sme.body.data.id}/roles`, { roles: [{ role: 'org_admin' }] })).status).toBe(200);
    const lone = await as(solo.email);
    const r = await lone.put(`/api/users/${other2.id}/roles`, { roles: [{ role: 'org_admin' }] }); expect(r.status).toBe(403);   // solo's first owner is now only an admin
    const r2 = await sa.put(`/api/users/${other2.id}/roles`, { roles: [{ role: 'org_admin' }] }).set('X-Org-Id', solo.orgId);
    expect(r2.status).toBe(409); expect(r2.body.error.code).toBe('LAST_OWNER');
  });

  it('each team role reaches its own work and nothing else', async () => {
    const mk = async (role: string) => as((await staff(w.admin, role)).email);
    const [mkt, sales, support, agent, analyst, dev] = await Promise.all(['marketing_manager', 'sales_manager', 'support_manager', 'agent', 'analyst', 'developer'].map(mk));
    const link = { name: 'Site', phone: '+91 90000 11111' };
    expect((await mkt.post('/api/engage/wa-links', link)).status).toBe(201);
    expect((await mkt.post('/api/engage/workflows', { name: 'Welcome' })).status).not.toBe(403);
    expect((await mkt.post('/api/engage/shop/products', { sku: 'M-1', name: 'Nope', price: 10 })).status).toBe(403);
    expect((await mkt.post('/api/engage/dev/api-keys', { name: 'x', scopes: ['contacts:read'] })).status).toBe(403);
    expect((await sales.post('/api/engage/shop/products', { sku: `S-${uniq()}`, name: 'Kit', price: 100 })).status).toBe(201);
    expect((await sales.post('/api/engage/wa-links', link)).status).toBe(403);
    expect((await support.post('/api/engage/ai-agents', {})).status).toBe(400);   // through the permission check, refused only for the empty form
    expect((await mkt.post('/api/engage/ai-agents', {})).status).toBe(403);
    expect((await support.post('/api/engage/shop/products', { sku: 'X-1', name: 'Nope', price: 10 })).status).toBe(403);
    expect((await dev.post('/api/engage/dev/api-keys', { name: 'CRM', scopes: ['contacts:read'] })).status).toBe(201);
    expect((await dev.post('/api/engage/wa-links', link)).status).toBe(403);
    expect((await analyst.get('/api/engage/wa-links')).status).toBe(200);
    expect((await analyst.get('/api/engage/report?from=2026-01-01&to=2026-01-31')).status).toBe(200);
    expect((await analyst.post('/api/engage/wa-links', link)).status).toBe(403);
    expect((await analyst.get('/api/billing')).status).toBe(200);
    expect((await analyst.post('/api/billing/subscribe', { plan: 'growth', cycle: 'monthly' })).status).toBe(403);
    expect((await agent.get('/api/engage/wa-links')).status).toBe(403);
    expect((await agent.get('/api/bots/inbox')).status).not.toBe(403);
    for (const c of [mkt, sales, support, agent, analyst, dev]) { expect((await c.get('/api/billing')).status).toBe(c === analyst ? 200 : 403); expect((await c.post('/api/users', { full_name: 'X', email: `x${uniq()}@t.dev`, roles: [{ role: 'teacher' }] })).status).toBe(403); }
  });
});

describe('plans and limits', () => {
  it('a new organization starts on the trial; limits are counted from real records and enforced where people add things', async () => {
    const o = await freshOrg();
    const b = await o.owner.get('/api/billing'); expect(b.status).toBe(200);
    expect(b.body.data.subscription).toMatchObject({ legacy: false, plan_code: 'trial', status: 'trialing' });
    const seats = b.body.data.usage.find((u: any) => u.metric === 'staff_users'); expect(seats).toMatchObject({ used: 1, limit: 3 });
    expect((await staff(o.owner, 'teacher')).r.status).toBe(201); expect((await staff(o.owner, 'agent')).r.status).toBe(201);
    const third = await staff(o.owner, 'analyst'); expect(third.r.status).toBe(402); expect(third.r.body.error.code).toBe('PLAN_LIMIT');
    // contacts: by hand and by import (all or nothing)
    await exec(`UPDATE saas_plans SET max_contacts = 3 WHERE code = 'trial'`);
    try {
      for (let i = 0; i < 2; i++) expect((await o.owner.post('/api/engage/contacts', { phone: `+91${mobile()}`, name: `C${i}` })).status).toBe(201);
      const csv = `phone,name\n+91${mobile()},A\n+91${mobile()},B\n`;
      const imp = await o.owner.post('/api/engage/contacts/import', { csv }); expect(imp.status).toBe(402);
      expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_contacts WHERE org_id = $1`, [o.orgId])).n)).toBe(2);
      expect((await o.owner.post('/api/engage/contacts/import', { csv: `phone,name\n+91${mobile()},A\n` })).status).toBe(200);
      expect((await o.owner.post('/api/engage/contacts', { phone: `+91${mobile()}` })).body.error.code).toBe('PLAN_LIMIT');
    } finally { await exec(`UPDATE saas_plans SET max_contacts = 500 WHERE code = 'trial'`); }
    // API keys (trial: 1)
    expect((await o.owner.post('/api/engage/dev/api-keys', { name: 'one', scopes: ['contacts:read'] })).status).toBe(201);
    expect((await o.owner.post('/api/engage/dev/api-keys', { name: 'two', scopes: ['contacts:read'] })).status).toBe(402);
    // AI answers: over the month's allowance the agent hands over without calling a model
    await exec(`UPDATE saas_plans SET max_ai_answers = 0 WHERE code = 'trial'`);
    try { expect(await within(o.orgId, 'ai_answers')).toBe(false); } finally { await exec(`UPDATE saas_plans SET max_ai_answers = 200 WHERE code = 'trial'`); }
    // after the trial: nothing new can be added, but data stays and reading works
    await exec(`UPDATE org_subscriptions SET trial_ends_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE org_id = $1`, [o.orgId]);
    const after = await o.owner.post('/api/engage/contacts', { phone: `+91${mobile()}` }); expect(after.status).toBe(402); expect(after.body.error.code).toBe('PLAN_INACTIVE');
    expect((await o.owner.get('/api/engage/contacts')).status).toBe(200);
    expect((await o.owner.get('/api/billing')).body.data.subscription.status).toBe('expired');
    // history snapshot from the real counts
    await snapshotUsageOnce();
    const snap = await queryOne(`SELECT value FROM usage_snapshots WHERE org_id = $1 AND metric = 'contacts'`, [o.orgId]); expect(Number(snap.value)).toBe(3);
  });

  it('organizations from before plans have no limits; a disabled login switched back on needs a seat', async () => {
    const o = await freshOrg(); await exec(`DELETE FROM org_subscriptions WHERE org_id = $1`, [o.orgId]);
    await expect(assertWithin(o.orgId, 'staff_users', 10_000)).resolves.toBeUndefined();
    expect((await o.owner.get('/api/billing')).body.data.subscription).toMatchObject({ legacy: true });
    const o2 = await freshOrg(); const t = await staff(o2.owner, 'teacher'); await staff(o2.owner, 'agent');
    expect((await o2.owner.patch(`/api/users/${t.id}`, { status: 'disabled' })).status).toBe(200);
    expect((await staff(o2.owner, 'analyst')).r.status).toBe(201);           // the disabled one freed a seat
    const back = await o2.owner.patch(`/api/users/${t.id}`, { status: 'active' }); expect(back.status).toBe(402);
  });
});

describe('subscriptions through Razorpay', () => {
  it('a plan changes only when Razorpay confirms it; invoices split GST; webhooks are signed and handled once', async () => {
    const o = await freshOrg();
    expect((await o.owner.post('/api/billing/subscribe', { plan: 'growth', cycle: 'monthly' })).body.error.code).toBe('NOT_PURCHASABLE');
    expect((await w.admin.put('/api/platform/plans/growth', {})).status).toBe(403);
    const cur = (await sa.get('/api/platform/plans')).body.data.plans.find((p: any) => p.code === 'growth');
    const put = await sa.put('/api/platform/plans/growth', { ...cur, price_monthly: 5000, price_yearly: 50000, rzp_plan_monthly: 'plan_Growth0001', rzp_plan_yearly: 'plan_GrowthY001' });
    expect(put.status).toBe(200);
    const st = (await sa.get('/api/platform/plans')).body.data.settings;
    expect((await sa.put('/api/platform/settings', { ...st, seller_gstin: 'NOTAGSTIN' })).status).toBe(400);
    expect((await sa.put('/api/platform/settings', { trial_days: 14, trial_on_create: true, gst_percent: 18, seller_name: 'Robokalam Technologies', seller_gstin: '36AABCR1234F1Z5', seller_address: 'Hyderabad', sac_code: '998314', invoice_prefix: 'RKS', alert_emails: 'ops@robo.test' })).status).toBe(200);

    expect((await o.owner.put('/api/billing/details', { billing_name: 'Robo School Pvt Ltd', billing_gstin: '36AAACR5055K1Z5', billing_address: 'Madhapur' })).status).toBe(200);
    const s = await o.owner.post('/api/billing/subscribe', { plan: 'growth', cycle: 'monthly' }); expect(s.status).toBe(200);
    expect(s.body.data.checkout_url).toMatch(/^https:\/\/rzp\.io\/i\/sub_/);
    const subId = s.body.data.checkout_url.split('/').pop();
    expect(calls.find((c) => c.path === '/v1/subscriptions')?.body).toMatchObject({ plan_id: 'plan_Growth0001', notes: { org_id: o.orgId, plan: 'growth' } });
    let b = (await o.owner.get('/api/billing')).body.data; expect(b.subscription).toMatchObject({ plan_code: 'trial', status: 'trialing', pending_plan: 'growth' });   // nothing changes before payment

    const now = Math.floor(Date.now() / 1000); const entity = { id: subId, plan_id: 'plan_Growth0001', status: 'active', current_start: now, current_end: now + 30 * 86400 };
    const bad = await request(app).post('/api/webhooks/billing/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', 'deadbeef').send(JSON.stringify({ event: 'subscription.activated', payload: { subscription: { entity } } }));
    expect(bad.status).toBe(400);
    expect((await hook({ event: 'subscription.activated', payload: { subscription: { entity: { ...entity, id: 'sub_forged' } } } })).body.data).toBe('unmatched');
    expect((await hook({ event: 'subscription.activated', payload: { subscription: { entity } } })).status).toBe(200);
    b = (await o.owner.get('/api/billing')).body.data; expect(b.subscription).toMatchObject({ plan_code: 'growth', status: 'active', billing_cycle: 'monthly', pending_plan: null });
    const charged = { event: 'subscription.charged', payload: { subscription: { entity }, payment: { entity: { id: `pay_${uniq()}`, amount: 590000, status: 'captured', created_at: now, invoice_id: 'inv_1' } } } };
    expect((await hook(charged)).status).toBe(200); expect((await hook(charged)).status).toBe(200);
    b = (await o.owner.get('/api/billing')).body.data; expect(b.invoices).toHaveLength(1);
    expect(b.invoices[0]).toMatchObject({ amount: 5000, tax: 900, total: 5900 }); expect(b.invoices[0].number).toMatch(/^RKS-\d{4}-\d{5}$/);
    const pdf = await o.owner.get(`/api/billing/invoices/${b.invoices[0].id}/pdf`).buffer(true).parse((res, cb) => { const parts: Buffer[] = []; res.on('data', (d: Buffer) => parts.push(d)); res.on('end', () => cb(null, Buffer.concat(parts))); });
    expect(pdf.status).toBe(200); expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect((await other.admin.get(`/api/billing/invoices/${b.invoices[0].id}/pdf`)).status).toBe(404);
    expect(b.meta_charges.note).toMatch(/Meta bills WhatsApp conversation charges directly/);

    // change plan: scheduled on the running subscription; downgrade blocked while over the smaller plan
    expect((await o.owner.post('/api/billing/subscribe', { plan: 'growth', cycle: 'yearly' })).body.data).toMatchObject({ scheduled: true });
    expect(subs.get(subId).change).toMatchObject({ plan_id: 'plan_GrowthY001', schedule_change_at: 'cycle_end' });
    // missed webhook: refresh reads the subscription and its paid invoices from Razorpay
    invoices.push({ id: 'inv_2', subscription_id: subId, status: 'paid', payment_id: `pay_${uniq()}`, amount_paid: 590000, paid_at: now + 60, billing_start: now + 30 * 86400, billing_end: now + 60 * 86400 });
    subs.get(subId).status = 'active'; Object.assign(subs.get(subId), { current_start: now, current_end: now + 30 * 86400 });
    expect((await o.owner.post('/api/billing/refresh', {})).body.data).toMatchObject({ status: 'active', invoices_added: 1 });
    // cancel at the end of the period: still usable until then
    expect((await o.owner.post('/api/billing/cancel', {})).status).toBe(200); expect(subs.get(subId).cancel).toEqual({ cancel_at_cycle_end: 1 });
    await hook({ event: 'subscription.cancelled', payload: { subscription: { entity: { ...entity, status: 'cancelled' } } } });
    b = (await o.owner.get('/api/billing')).body.data; expect(b.subscription.status).toBe('cancelled');
    await expect(assertWithin(o.orgId, 'contacts')).resolves.toBeUndefined();
    await exec(`UPDATE org_subscriptions SET current_end = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE org_id = $1`, [o.orgId]);
    expect((await o.owner.get('/api/billing')).body.data.subscription.status).toBe('expired');
    expect(b.events.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['plan_active', 'invoice', 'status_cancelled', 'trial_started']));
  });

  it('the platform owner sees every organization and can set a plan by hand (audited)', async () => {
    const list = await sa.get('/api/platform/subscriptions'); expect(list.status).toBe(200);
    const mine = list.body.data.find((r: any) => r.org_id === w.orgId); expect(mine).toMatchObject({ plan_code: 'enterprise', status: 'active' });
    expect((await w.admin.get('/api/platform/subscriptions')).status).toBe(403);
    const o = await freshOrg();
    expect((await sa.put(`/api/platform/subscriptions/${o.orgId}`, { plan_code: 'professional', status: 'active', notes: 'Annual agreement, paid by bank transfer' })).status).toBe(200);
    expect((await o.owner.get('/api/billing')).body.data.subscription).toMatchObject({ plan_code: 'professional', status: 'active', manual: true });
    expect(await queryOne(`SELECT id FROM audit_logs WHERE action = 'platform.subscription_set' AND entity_id = $1`, [o.orgId])).toBeTruthy();
  });
});

describe('monitoring', () => {
  it('Prometheus endpoint is off without a token and needs the exact bearer token', async () => {
    const prev = env.METRICS_TOKEN; (env as any).METRICS_TOKEN = undefined;
    expect((await request(app).get('/metrics')).status).toBe(404);
    (env as any).METRICS_TOKEN = 'metrics-token-abcdefghijklmnopqrstuvwxyz';
    try {
      expect((await request(app).get('/metrics').set('Authorization', 'Bearer wrong-token-abcdefghijklmnopqrstuv')).status).toBe(404);
      const m = await request(app).get('/metrics').set('Authorization', 'Bearer metrics-token-abcdefghijklmnopqrstuvwxyz');
      expect(m.status).toBe(200); expect(m.text).toMatch(/rkos_http_requests_total\{class="2xx"\} \d+/); expect(m.text).toMatch(/rkos_queue\{queue="email_pending"\}/); expect(m.text).toMatch(/rkos_db_ping_ms \d+/);
    } finally { (env as any).METRICS_TOKEN = prev; }
  });

  it('alert rules fire and resolve from real queue state, and e-mail the alert addresses', async () => {
    await exec(`UPDATE saas_settings SET alert_emails = 'ops@robo.test' WHERE id = 1`);
    const cid = crypto.randomUUID(); await exec(`INSERT INTO wa_campaigns (id, org_id, name) VALUES ($1, $2, 'Alert test')`, [cid, w.orgId]);
    await exec(`INSERT INTO wa_campaign_recipients (org_id, campaign_id, phone, status, claimed_at) VALUES ($1, $2, '+919000000001', 'sending', DATE_SUB(NOW(3), INTERVAL 20 MINUTE))`, [w.orgId, cid]);
    let r = await runAlertsOnce(); expect(r.results.find((x) => x.rule === 'whatsapp_stuck')).toMatchObject({ firing: true, value: expect.any(Number) });
    expect(await queryOne(`SELECT id FROM ops_alerts WHERE rule = 'whatsapp_stuck' AND status = 'firing'`)).toBeTruthy();
    expect(await queryOne(`SELECT id FROM email_outbox WHERE to_email = 'ops@robo.test' AND subject LIKE '%whatsapp stuck%'`)).toBeTruthy();
    r = await runAlertsOnce(); expect(r.changes.find((c) => c.rule === 'whatsapp_stuck')).toBeUndefined();   // still firing: no second e-mail
    await exec(`UPDATE wa_campaign_recipients SET status = 'failed' WHERE org_id = $1 AND status = 'sending'`, [w.orgId]);
    r = await runAlertsOnce(); expect(r.changes).toEqual(expect.arrayContaining([{ rule: 'whatsapp_stuck', to: 'resolved', detail: expect.any(String) }]));
    resetBeats(); await beat('test-worker', 'pass');
    const h = await sa.get('/api/platform/health'); expect(h.status).toBe(200);
    expect(h.body.data.heartbeats.find((x: any) => x.name === 'test-worker')).toBeTruthy(); expect(h.body.data.alerts.recent.some((a: any) => a.rule === 'whatsapp_stuck')).toBe(true);
    expect((await w.admin.get('/api/platform/health')).status).toBe(403);
  });
});
