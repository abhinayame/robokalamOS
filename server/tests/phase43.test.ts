import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { runDeliveriesOnce, setSheetsBase, BACKOFF_MIN } from '../src/modules/engage/developers.js';
import { nextRun, periodFor, runReportSchedulesOnce } from '../src/modules/engage/reports.js';

/** Phase 43: catalog, orders, payment links (Razorpay, Cashfree), cash on delivery, WhatsApp carts, stores, click-to-chat, forms, reports, API keys, webhooks. */
let srv: http.Server; let base = ''; let w: World; let other: World; let conn: any; let pnid = ''; let teacher: ReturnType<typeof client>;
const sends: any[] = []; const hooks: { path: string; headers: http.IncomingHttpHeaders; raw: string }[] = [];
const rzp = new Map<string, any>(); const cf = new Map<string, any>(); const sheets: any[] = []; const tokenReqs: string[] = [];
let hookStatus = 200;
const SECRET = 'shop-app-secret-123456';
beforeAll(async () => {
  process.env.OUTBOUND_ALLOW_LOCAL = '1';
  srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => {
      const send = (s: number, j: unknown) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const u = new URL(req.url!, 'http://x'); const path = u.pathname; const body = (() => { try { return JSON.parse(raw || '{}'); } catch { return {}; } })();
      // Razorpay payment links
      if (path === '/v1/payment_links' && req.method === 'POST') { const id = `plink_${uniq()}`; rzp.set(id, { ...body, id, status: 'created', amount_paid: 0, payments: [], auth: req.headers.authorization }); return send(200, { id, short_url: `https://rzp.io/i/${id}` }); }
      const rm = /^\/v1\/payment_links\/([^/]+)(\/cancel)?$/.exec(path);
      if (rm) { const l = rzp.get(rm[1]!); if (!l) return send(404, {}); if (rm[2]) { l.status = 'cancelled'; return send(200, l); } return send(200, l); }
      // Cashfree payment links
      if (path === '/pg/links' && req.method === 'POST') { cf.set(body.link_id, { ...body, link_status: 'ACTIVE', link_amount_paid: 0, headers: req.headers }); return send(200, { link_id: body.link_id, link_url: `https://payments.cashfree.com/links/${body.link_id}`, link_status: 'ACTIVE' }); }
      const cm = /^\/pg\/links\/([^/]+)(\/cancel)?$/.exec(path);
      if (cm) { const l = cf.get(cm[1]!); if (!l) return send(404, { message: 'not found' }); if (cm[2]) l.link_status = 'CANCELLED'; return send(200, l); }
      // Shopify GraphQL and WooCommerce REST
      if (path.endsWith('/graphql.json')) {
        if (req.headers['x-shopify-access-token'] !== 'shpat_good_token_123') return send(401, { errors: 'bad' });
        if (body.query.includes('shop {')) return send(200, { data: { shop: { name: 'Robo Store' } } });
        return send(200, { data: { products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [
          { id: 'gid://shopify/Product/1', title: 'Robot kit', description: '<p>Build a <b>robot</b></p>', status: 'ACTIVE', onlineStoreUrl: 'https://store.test/kit', featuredImage: { url: 'https://cdn.test/kit.png' }, variants: { nodes: [{ id: 'gid://shopify/ProductVariant/11', sku: 'KIT-1', title: 'Default Title', price: '2499.00', inventoryQuantity: 7 }] } },
          { id: 'gid://shopify/Product/2', title: 'T-shirt', description: '', status: 'DRAFT', onlineStoreUrl: null, featuredImage: null, variants: { nodes: [{ id: 'gid://shopify/ProductVariant/21', sku: 'TEE-S', title: 'Small', price: '499.00', inventoryQuantity: 3 }, { id: 'gid://shopify/ProductVariant/22', sku: '', title: 'Large', price: '499.00', inventoryQuantity: 0 }] } }] } } });
      }
      if (path.startsWith('/wp-json/wc/v3/products')) {
        if (req.headers.authorization !== `Basic ${Buffer.from('ck_good_key_1:cs_good_secret_1').toString('base64')}`) return send(401, {});
        if (u.searchParams.get('page') === '2') return send(200, []);
        return send(200, [{ id: 501, name: 'Coding book', sku: 'BOOK-1', price: '350', manage_stock: true, stock_quantity: 12, status: 'publish', images: [{ src: 'https://w.test/b.png' }], permalink: 'https://w.test/book', short_description: 'Learn to code' }]);
      }
      // Google
      if (path === '/token') { tokenReqs.push(raw); return send(200, { access_token: 'ya29.test-token', expires_in: 3600 }); }
      if (path.startsWith('/v4/spreadsheets/')) { sheets.push({ path: decodeURIComponent(path), auth: req.headers.authorization, body }); return send(200, { updates: { updatedRows: 1 } }); }
      // webhook receivers
      if (path.startsWith('/hook')) { hooks.push({ path, headers: req.headers, raw }); return send(path === '/hook-bad' ? 400 : hookStatus, { ok: true }); }
      // Meta
      const p = path.split('/').slice(2);
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'messages') { sends.push(body); return send(200, { messages: [{ id: `wamid.shop.${sends.length}` }] }); }
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 55555', verified_name: 'Robo Shop', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, {});
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
  Object.assign(env as any, { META_API_BASE: base, RAZORPAY_BASE_URL: base, CASHFREE_SANDBOX_URL: `${base}/pg` });
  setSheetsBase(base);
  w = await buildWorld(); other = await buildWorld();
  teacher = client(await login(w.teachers.t1.email), w.orgId);
  pnid = String(8_000_000 + Math.floor(Math.random() * 1e6)) + String(Date.now()).slice(-5);
  const c = await w.admin.post('/api/engage/connections', { label: 'Shop', waba_id: '777000555', phone_number_id: pnid, token: `EAAG${'f'.repeat(40)}`, app_secret: SECRET });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body)); conn = c.body.data;
});
afterAll(async () => {
  srv.close(); setSheetsBase(null); delete process.env.OUTBOUND_ALLOW_LOCAL;
  await exec(`UPDATE dev_webhooks SET active = FALSE WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]);
  await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]);
});

const sign = (raw: string) => `sha256=${crypto.createHmac('sha256', SECRET).update(raw).digest('hex')}`;
async function inbound(from: string, message: Record<string, unknown>) {
  const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { metadata: { phone_number_id: pnid }, contacts: [{ wa_id: from, profile: { name: 'Ravi' } }], messages: [{ from, id: `wamid.in.${uniq()}`, ...message }] } }] }] });
  const r = await request(app).post(`/api/webhooks/meta/c/${conn.id}`).set('Content-Type', 'application/json').set('x-hub-signature-256', sign(raw)).send(raw);
  expect(r.status).toBe(200);
}
const phoneNo = () => `9196${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
const textsTo = (to: string) => sends.filter((s) => s.to === to).map((s) => s.text?.body ?? '');
const postRaw = (url: string, body: object, headers: Record<string, string>) => { const raw = JSON.stringify(body); const r = request(app).post(url).set('Content-Type', 'application/json'); for (const [k, v] of Object.entries(headers)) r.set(k, v); return { raw, go: () => r.send(raw) }; };
const rzpSig = (raw: string, s: string) => crypto.createHmac('sha256', s).update(raw).digest('hex');
let kit = ''; let pen = '';

describe('catalog and settings', () => {
  it('keeps a catalog with unique SKUs, and refuses orders without a way to pay', async () => {
    const a = await w.admin.post('/api/engage/shop/products', { sku: 'ROBO-KIT', name: 'Robotics starter kit', price: 2499, stock: 5, description: 'Motors, sensors and a controller' });
    expect(a.status, JSON.stringify(a.body)).toBe(201); kit = a.body.data.id;
    pen = (await w.admin.post('/api/engage/shop/products', { sku: 'PEN-1', name: 'Stylus pen', price: 149.5 })).body.data.id;
    expect((await w.admin.post('/api/engage/shop/products', { sku: 'ROBO-KIT', name: 'Again', price: 10 })).status).toBe(409);
    expect((await w.admin.post('/api/engage/shop/products', { sku: 'bad sku!', name: 'X', price: 10 })).status).toBe(400);
    expect((await teacher.post('/api/engage/shop/products', { sku: 'T-1', name: 'Teacher', price: 10 })).status).toBe(403);
    const keep = { id: env.RAZORPAY_KEY_ID, secret: env.RAZORPAY_KEY_SECRET }; Object.assign(env, { RAZORPAY_KEY_ID: undefined, RAZORPAY_KEY_SECRET: undefined });   // no server account either
    const none = await w.admin.post('/api/engage/shop/orders', { phone: `+91${mobile()}`, items: [{ product_id: kit, qty: 1 }], payment: 'link' });
    Object.assign(env, { RAZORPAY_KEY_ID: keep.id, RAZORPAY_KEY_SECRET: keep.secret });
    expect(none.status).toBe(409); expect(none.body.error.code).toBe('NO_GATEWAY');
    expect((await w.admin.post('/api/engage/shop/orders', { phone: `+91${mobile()}`, items: [{ product_id: kit, qty: 1 }], payment: 'cod' })).body.error.code).toBe('COD_OFF');
    expect((await w.admin.put('/api/engage/shop/settings', { gateway: 'razorpay', cod_enabled: false })).status).toBe(400);   // not connected yet
    const g = await w.admin.put('/api/engage/shop/gateways', { provider: 'razorpay', key_id: 'rzp_live_orgkey01', secret: 'org_secret_abcdef12', webhook_secret: 'org_hook_secret_1' });
    expect(g.status).toBe(200); expect(g.body.data.webhook_url).toContain(`/api/webhooks/shop/${w.orgId}/razorpay`);
    expect((await w.admin.put('/api/engage/shop/settings', { gateway: 'razorpay', cod_enabled: true, cod_max: 3000, link_hours: 24, order_prefix: 'RK' })).status).toBe(200);
    const s = await w.admin.get('/api/engage/shop/settings');
    expect(JSON.stringify(s.body)).not.toContain('org_secret_abcdef12'); expect(s.body.data.gateways[0]).toMatchObject({ provider: 'razorpay', has_webhook_secret: true });
    const row = await queryOne(`SELECT secret_enc FROM pay_gateways WHERE org_id = $1`, [w.orgId]); expect(row.secret_enc).not.toContain('org_secret');
  });
});

let order: any; let buyer = '';
describe('orders and payment links', () => {
  it('prices orders from the catalog, takes stock, creates a link and sends it on WhatsApp', async () => {
    buyer = phoneNo(); await inbound(buyer, { type: 'text', text: { body: 'hi, I want to buy the kit' } });     // they wrote: the 24 h window is open
    const r = await w.admin.post('/api/engage/shop/orders', { phone: `+${buyer}`, name: 'Ravi', items: [{ product_id: kit, qty: 2, price: 1 }, { sku: 'PEN-1', qty: 1 }], payment: 'link' });
    expect(r.status, JSON.stringify(r.body)).toBe(201); order = r.body.data;
    expect(order).toMatchObject({ number: 'RK-1001', total: 5147.5, status: 'awaiting_payment', gateway: 'razorpay', notified: true });
    expect(order.items.find((i: any) => i.sku === 'ROBO-KIT')).toMatchObject({ price: '2499.00', qty: 2 });
    const link = rzp.get(order.provider_link_id); expect(link.amount).toBe(514750); expect(link.auth).toBe(`Basic ${Buffer.from('rzp_live_orgkey01:org_secret_abcdef12').toString('base64')}`);
    expect(Number((await queryOne(`SELECT stock FROM shop_products WHERE id = $1`, [kit])).stock)).toBe(3);
    const msg = textsTo(buyer).at(-1)!; expect(msg).toContain('RK-1001'); expect(msg).toContain('₹5,147.50'); expect(msg).toContain(order.pay_url);
    expect((await w.admin.post('/api/engage/shop/orders', { phone: `+${buyer}`, items: [{ product_id: kit, qty: 9 }], payment: 'link' })).body.error.code).toBe('OUT_OF_STOCK');
    expect((await w.admin.post('/api/engage/shop/orders', { phone: `+${buyer}`, items: [{ sku: 'NOPE', qty: 1 }], payment: 'link' })).body.error.code).toBe('UNKNOWN_PRODUCT');
  });

  it('marks paid only on a correctly signed Razorpay webhook for the full amount, once', async () => {
    const ev = (amount: number) => ({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: order.provider_link_id, amount_paid: amount } }, payment: { entity: { id: `pay_${uniq()}`, amount, method: 'upi' } } } });
    const url = `/api/webhooks/shop/${w.orgId}/razorpay`;
    const bad = postRaw(url, ev(514750), {}); expect((await bad.go()).status).toBe(404);
    const forged = postRaw(url, ev(514750), {}); expect((await request(app).post(url).set('Content-Type', 'application/json').set('x-razorpay-signature', rzpSig(forged.raw, 'wrong_secret_1')).send(forged.raw)).status).toBe(404);
    expect((await queryOne(`SELECT status FROM shop_orders WHERE id = $1`, [order.id])).status).toBe('awaiting_payment');
    const short = ev(100); const s1 = JSON.stringify(short);
    expect((await request(app).post(url).set('Content-Type', 'application/json').set('x-razorpay-signature', rzpSig(s1, 'org_hook_secret_1')).send(s1)).body.outcome).toBe('short');
    const good = JSON.stringify(ev(514750));
    const r = await request(app).post(url).set('Content-Type', 'application/json').set('x-razorpay-signature', rzpSig(good, 'org_hook_secret_1')).send(good);
    expect(r.body.outcome).toBe('applied');
    const again = await request(app).post(url).set('Content-Type', 'application/json').set('x-razorpay-signature', rzpSig(good, 'org_hook_secret_1')).send(good);
    expect(again.body.outcome).toBe('duplicate');
    const o = await queryOne(`SELECT status, paid_amount, paid_note FROM shop_orders WHERE id = $1`, [order.id]);
    expect(o).toMatchObject({ status: 'paid', paid_note: 'Confirmed by Razorpay webhook' }); expect(Number(o.paid_amount)).toBe(5147.5);
    expect(textsTo(buyer).at(-1)).toContain('Payment received for order RK-1001');
    const d = await w.admin.get(`/api/engage/shop/orders/${order.id}`); expect(d.body.data.events.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['created', 'link', 'error', 'paid']));
    expect((await w.admin.post(`/api/engage/shop/orders/${order.id}/fulfil`, {})).body.data.notified).toBe(true);
    expect((await w.admin.post(`/api/engage/shop/orders/${order.id}/cancel`, {})).status).toBe(409);
  });

  it('asks the provider when a webhook is missing, and cancels links and returns stock', async () => {
    const o = (await w.admin.post('/api/engage/shop/orders', { phone: `+91${mobile()}`, items: [{ product_id: pen, qty: 2 }], payment: 'link', notify: false })).body.data;
    expect(o.notified).toBe(false);
    expect((await w.admin.post(`/api/engage/shop/orders/${o.id}/check`, {})).body.data).toMatchObject({ provider_status: 'created', outcome: 'not_paid' });
    Object.assign(rzp.get(o.provider_link_id), { status: 'paid', amount_paid: 29900, payments: [{ payment_id: 'pay_api_1', amount: 29900, status: 'captured' }] });
    expect((await w.admin.post(`/api/engage/shop/orders/${o.id}/check`, {})).body.data.outcome).toBe('applied');
    expect(await queryOne(`SELECT status, provider_payment_id, paid_note FROM shop_orders WHERE id = $1`, [o.id])).toMatchObject({ status: 'paid', provider_payment_id: 'pay_api_1', paid_note: 'Confirmed by Razorpay API check' });
    const c = (await w.admin.post('/api/engage/shop/orders', { phone: `+91${mobile()}`, items: [{ product_id: kit, qty: 1 }], payment: 'link', notify: false })).body.data;
    expect(Number((await queryOne(`SELECT stock FROM shop_products WHERE id = $1`, [kit])).stock)).toBe(2);
    expect((await w.admin.post(`/api/engage/shop/orders/${c.id}/cancel`, {})).status).toBe(200);
    expect(rzp.get(c.provider_link_id).status).toBe('cancelled'); expect(Number((await queryOne(`SELECT stock FROM shop_products WHERE id = $1`, [kit])).stock)).toBe(3);
    expect((await w.admin.post(`/api/engage/shop/orders/${c.id}/resend`, {})).status).toBe(409);
  });

  it('takes cash on delivery up to the limit, and records cash only for the full amount', async () => {
    expect((await w.admin.post('/api/engage/shop/orders', { phone: `+91${mobile()}`, items: [{ product_id: kit, qty: 2 }], payment: 'cod' })).body.error.code).toBe('COD_LIMIT');
    const o = (await w.admin.post('/api/engage/shop/orders', { phone: `+91${mobile()}`, items: [{ product_id: kit, qty: 1 }], payment: 'cod' })).body.data;
    expect(o).toMatchObject({ status: 'cod', payment_method: 'cod', pay_url: null });
    expect((await w.admin.post(`/api/engage/shop/orders/${o.id}/cod-collected`, { amount: 100 })).status).toBe(400);
    expect((await w.admin.post(`/api/engage/shop/orders/${o.id}/cod-collected`, { amount: 2499 })).status).toBe(200);
    expect((await queryOne(`SELECT status FROM shop_orders WHERE id = $1`, [o.id])).status).toBe('paid');
    expect((await w.admin.post(`/api/engage/shop/orders/${o.id}/cod-collected`, { amount: 2499 })).status).toBe(409);
  });

  it('works with Cashfree: signed notice, then the link state is read from Cashfree before recording payment', async () => {
    await w.admin.put('/api/engage/shop/gateways', { provider: 'cashfree', key_id: 'CF_APP_ID_1', secret: 'cfsk_secret_000111', sandbox: true });
    await w.admin.put('/api/engage/shop/settings', { gateway: 'cashfree', cod_enabled: true, cod_max: 3000 });
    const o = (await w.admin.post('/api/engage/shop/orders', { phone: `+91${mobile()}`, items: [{ product_id: pen, qty: 1 }], payment: 'link', notify: false })).body.data;
    expect(o.gateway).toBe('cashfree'); const l = cf.get(o.provider_link_id); expect(l).toMatchObject({ link_amount: 149.5, link_currency: 'INR' }); expect(l.headers['x-client-id']).toBe('CF_APP_ID_1');
    const notice = JSON.stringify({ type: 'PAYMENT_LINK_EVENT', data: { link_id: o.provider_link_id, link_status: 'PAID', link_amount_paid: 149.5 } }); const ts = String(Math.floor(Date.now() / 1000));
    const sig = (s: string) => crypto.createHmac('sha256', s).update(ts + notice).digest('base64');
    const url = `/api/webhooks/shop/${w.orgId}/cashfree`;
    expect((await request(app).post(url).set('Content-Type', 'application/json').set('x-webhook-timestamp', ts).set('x-webhook-signature', sig('wrong')).send(notice)).status).toBe(404);
    // the notice says PAID but Cashfree's API does not (yet): nothing is recorded
    expect((await request(app).post(url).set('Content-Type', 'application/json').set('x-webhook-timestamp', ts).set('x-webhook-signature', sig('cfsk_secret_000111')).send(notice)).body.outcome).toBe('not_paid');
    Object.assign(l, { link_status: 'PAID', link_amount_paid: 149.5 });
    expect((await request(app).post(url).set('Content-Type', 'application/json').set('x-webhook-timestamp', ts).set('x-webhook-signature', sig('cfsk_secret_000111')).send(notice)).body.outcome).toBe('applied');
    expect((await queryOne(`SELECT status, paid_note FROM shop_orders WHERE id = $1`, [o.id]))).toMatchObject({ status: 'paid', paid_note: 'Confirmed by Cashfree webhook + API' });
    expect((await w.admin.del('/api/engage/shop/gateways/cashfree')).status).toBe(409);
    await w.admin.put('/api/engage/shop/settings', { gateway: 'razorpay', cod_enabled: true, cod_max: 3000 });
  });

  it('turns a WhatsApp catalog cart into an order at catalog prices, or hands over when an item is unknown', async () => {
    const from = phoneNo();
    await inbound(from, { type: 'order', order: { catalog_id: '123', product_items: [{ product_retailer_id: 'PEN-1', quantity: 3, item_price: 1, currency: 'INR' }] } });
    const o = await queryOne(`SELECT * FROM shop_orders WHERE org_id = $1 AND phone = $2`, [w.orgId, `+${from}`]);
    expect(o).toMatchObject({ source: 'whatsapp_cart', status: 'awaiting_payment', name: 'Ravi' }); expect(Number(o.total)).toBe(448.5);
    expect(textsTo(from).at(-1)).toContain('Pay securely here');
    const f2 = phoneNo(); await inbound(f2, { type: 'order', order: { catalog_id: '123', product_items: [{ product_retailer_id: 'GONE-9', quantity: 1 }] } });
    expect(textsTo(f2).at(-1)).toContain('no longer available');
    expect((await queryOne(`SELECT paused_until FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, `+${f2}`])).paused_until).toBeTruthy();
  });

  it('lists orders with 30-day totals that count only confirmed payments, per organization', async () => {
    const r = await w.admin.get('/api/engage/shop/orders'); expect(r.body.data.total).toBeGreaterThanOrEqual(6);
    expect(r.body.data.last30.revenue).toBeCloseTo(5147.5 + 299 + 2499 + 149.5, 2);
    expect((await other.admin.get('/api/engage/shop/orders')).body.data.total).toBe(0);
    expect((await other.admin.get(`/api/engage/shop/orders/${order.id}`)).status).toBe(404);
  });
});

describe('online stores', () => {
  it('connects Shopify and WooCommerce, imports products, and records signed store orders', async () => {
    expect((await w.admin.post('/api/engage/shop/stores', { kind: 'shopify', name: 'Robo Store', base_url: base, token: 'shpat_wrong_token' })).status).toBe(400);
    const s = await w.admin.post('/api/engage/shop/stores', { kind: 'shopify', name: 'Robo Store', base_url: base, token: 'shpat_good_token_123', webhook_secret: 'shopify_hook_secret' });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    const sync = await w.admin.post(`/api/engage/shop/stores/${s.body.data.id}/sync`, {});
    expect(sync.body.data).toMatchObject({ added: 3, updated: 0, skipped: 0, products: 3 });
    const kitP = await queryOne(`SELECT * FROM shop_products WHERE org_id = $1 AND sku = 'KIT-1'`, [w.orgId]);
    expect(kitP).toMatchObject({ name: 'Robot kit', description: 'Build a robot', stock: 7, source: 'shopify', external_id: '11' }); expect(!!kitP.active).toBe(true);
    expect(!!(await queryOne(`SELECT active FROM shop_products WHERE org_id = $1 AND sku = 'shopify-22'`, [w.orgId])).active).toBe(false);   // draft product
    expect((await w.admin.post(`/api/engage/shop/stores/${s.body.data.id}/sync`, {})).body.data).toMatchObject({ added: 0, updated: 3 });
    // an order webhook from the store
    const ord = { id: 9001, name: '#1042', financial_status: 'paid', total_price: '2499.00', currency: 'INR', phone: '+919811122233', customer: { first_name: 'Asha', last_name: 'K' }, shipping_address: { address1: '1 MG Road', city: 'Pune' }, line_items: [{ title: 'Robot kit', quantity: 1, price: '2499.00', sku: 'KIT-1' }] };
    const raw = JSON.stringify(ord); const sig = (k: string) => crypto.createHmac('sha256', k).update(raw).digest('base64');
    const hook = `/api/webhooks/store/${s.body.data.id}`;
    expect((await request(app).post(hook).set('Content-Type', 'application/json').set('x-shopify-hmac-sha256', sig('nope')).send(raw)).status).toBe(404);
    expect((await request(app).post(hook).set('Content-Type', 'application/json').set('x-shopify-hmac-sha256', sig('shopify_hook_secret')).send(raw)).body.outcome).toBe('created');
    expect((await request(app).post(hook).set('Content-Type', 'application/json').set('x-shopify-hmac-sha256', sig('shopify_hook_secret')).send(raw)).body.outcome).toBe('updated');
    const o = await queryOne(`SELECT * FROM shop_orders WHERE store_id = $1`, [s.body.data.id]);
    expect(o).toMatchObject({ phone: '+919811122233', name: 'Asha K', status: 'paid', payment_method: 'store', source: 'shopify', paid_note: 'Reported paid by Shopify', address: '1 MG Road, Pune' });
    const woo = await w.admin.post('/api/engage/shop/stores', { kind: 'woocommerce', name: 'Book shop', base_url: base, consumer_key: 'ck_good_key_1', consumer_secret: 'cs_good_secret_1' });
    expect(woo.status, JSON.stringify(woo.body)).toBe(201);
    expect((await w.admin.post(`/api/engage/shop/stores/${woo.body.data.id}/sync`, {})).body.data).toMatchObject({ added: 1, products: 1 });
    expect((await queryOne(`SELECT price, stock FROM shop_products WHERE org_id = $1 AND sku = 'BOOK-1'`, [w.orgId]))).toMatchObject({ stock: 12 });
    expect(JSON.stringify((await w.admin.get('/api/engage/shop/stores')).body)).not.toContain('cs_good_secret_1');
  });
});

describe('click-to-chat links, QR codes and the website button', () => {
  it('redirects to wa.me with the message, counts clicks by source (not bots), and serves the QR and widget', async () => {
    const r = await w.admin.post('/api/engage/wa-links', { name: 'Instagram bio', phone: '+91 90000 55555', prefill: 'Hi! I want to know about robotics classes', widget: { color: '#128C7E', position: 'left', greeting: 'Questions? Chat with us' } });
    expect(r.status, JSON.stringify(r.body)).toBe(201); const l = r.body.data;
    expect(l.wa_url).toBe('https://wa.me/919000055555?text=Hi!%20I%20want%20to%20know%20about%20robotics%20classes');
    const go = await request(app).get(`/w/${l.code}`).set('User-Agent', 'Mozilla/5.0'); expect(go.status).toBe(302); expect(go.headers.location).toBe(l.wa_url);
    await request(app).get(`/w/${l.code}?via=qr`).set('User-Agent', 'Mozilla/5.0'); await request(app).get(`/w/${l.code}?via=widget`).set('User-Agent', 'Mozilla/5.0');
    await request(app).get(`/w/${l.code}`).set('User-Agent', 'facebookexternalhit/1.1');
    const list = (await w.admin.get('/api/engage/wa-links')).body.data.links.find((x: any) => x.id === l.id);
    expect(list).toMatchObject({ clicks: 3, qr: 1, widget_clicks: 1 });
    const qr = await w.admin.get(`/api/engage/wa-links/${l.id}/qr.png`); expect(qr.headers['content-type']).toBe('image/png'); expect(qr.body.subarray(0, 4).toString('hex')).toBe('89504e47');
    const js = await request(app).get(`/w/${l.code}/widget.js`); expect(js.headers['content-type']).toContain('javascript'); expect(js.text).toContain('#128C7E'); expect(js.text).toContain('Questions? Chat with us'); expect(js.text).toContain(`/w/${l.code}?via=widget`);
    await w.admin.put(`/api/engage/wa-links/${l.id}`, { name: 'Instagram bio', phone: '919000055555', active: false });
    expect((await request(app).get(`/w/${l.code}`)).status).toBe(404);
    expect((await w.admin.post('/api/engage/wa-links', { name: 'Bad', phone: '123' })).status).toBe(400);
    expect((await other.admin.get(`/api/engage/wa-links/${l.id}/stats`)).status).toBe(404);
  });
});

describe('WhatsApp form responses', () => {
  it('keeps each submitted form as answered (choices as text), lists and exports them', async () => {
    const b = await w.admin.post('/api/bots/flows', { name: `Admissions ${uniq()}`, trigger_type: 'keyword', keywords: ['apply'], match_mode: 'exact', definition: { steps: [{ id: 'f1', type: 'form', name: 'Apply', text: 'Your details', fields: [{ key: 'child', label: 'Child name', kind: 'text' }, { key: 'level', label: 'Level', kind: 'choice', options: ['Beginner', 'Advanced'] }], next: null }] } });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    const from = phoneNo();
    await inbound(from, { type: 'interactive', interactive: { type: 'nfm_reply', nfm_reply: { name: 'flow', response_json: JSON.stringify({ flow_token: 'form:f1', child: '=Anu', level: '1' }) } } });
    const r = await w.admin.get('/api/engage/form-responses');
    expect(r.body.data.forms[0]).toMatchObject({ step_id: 'f1', responses: 1 }); expect(r.body.data.fields.map((f: any) => f.label)).toEqual(['Child name', 'Level']);
    expect(r.body.data.rows[0].data).toEqual({ child: '=Anu', level: 'Advanced' });
    const csv = await w.admin.get('/api/engage/form-responses/export?step_id=f1');
    expect(csv.text).toContain('Submitted at,Phone,Name,Child name,Level'); expect(csv.text).toContain("'=Anu,Advanced");
  });
});

describe('reports', () => {
  it('builds one report from real records and exports it as CSV, Excel and PDF', async () => {
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });   // the organization's day (IST), not UTC
    const r = await w.admin.get(`/api/engage/report?from=${day}&to=${day}`);
    const sec = (t: string) => Object.fromEntries(r.body.data.sections.find((s: any) => s.title === t).rows);
    expect(sec('Orders and payments')['Orders paid']).toBeGreaterThanOrEqual(5); expect(sec('Click-to-chat links').Clicks).toBe(3);
    expect(sec('Automations')['Form responses']).toBe(1); expect(r.body.data.sections.find((s: any) => s.title === 'WhatsApp messages').note).toMatch(/reported by WhatsApp/);
    const csv = await w.admin.get(`/api/engage/report/export?from=${day}&to=${day}&format=csv`); expect(csv.text).toContain('Orders and payments,Orders created');
    const x = await w.admin.get(`/api/engage/report/export?from=${day}&to=${day}&format=xlsx`).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const p = await w.admin.get(`/api/engage/report/export?from=${day}&to=${day}&format=pdf`).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect((p.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await w.admin.get(`/api/engage/report?from=${day}&to=2020-01-01`)).status).toBe(400);
  });

  it('e-mails scheduled reports with a signed link that expires, and works out the period', async () => {
    expect(periodFor('weekly', 'Asia/Kolkata', new Date('2026-12-07T03:00:00Z'))).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    expect(periodFor('monthly', 'Asia/Kolkata', new Date('2026-12-01T03:00:00Z'))).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(nextRun('weekly', 'Asia/Kolkata', new Date('2026-12-03T10:00:00Z')).toISOString()).toBe('2026-12-07T02:30:00.000Z');
    expect(nextRun('monthly', 'Asia/Kolkata', new Date('2026-12-03T10:00:00Z')).toISOString()).toBe('2027-01-01T02:30:00.000Z');
    expect((await w.admin.post('/api/engage/report-schedules', { name: 'Weekly', frequency: 'weekly', format: 'csv', recipients: ['not-an-email'] })).status).toBe(400);
    const s = await w.admin.post('/api/engage/report-schedules', { name: 'Owner weekly', frequency: 'weekly', format: 'csv', recipients: ['owner@robo.test', 'ops@robo.test'] });
    expect(s.status).toBe(201);
    expect(await runReportSchedulesOnce(new Date(Date.now() + 8 * 86_400_000))).toBeGreaterThanOrEqual(1);
    const mail = await queryOne(`SELECT subject, body_text FROM email_outbox WHERE org_id = $1 AND to_email = 'owner@robo.test' ORDER BY created_at DESC LIMIT 1`, [w.orgId]);
    expect(mail.subject).toContain('Owner weekly'); const url = /https?:\/\/\S+\/api\/engage-report\/[\w.-]+/.exec(mail.body_text)![0];
    const path = new URL(url).pathname;
    const dl = await request(app).get(path); expect(dl.status).toBe(200); expect(dl.text).toContain('WhatsApp Engage report');
    expect((await request(app).get(`${path.slice(0, -3)}xyz`)).status).toBe(404);
    expect((await queryOne(`SELECT next_at FROM report_schedules WHERE id = $1`, [s.body.data.id])).next_at).toBeTruthy();
    await w.admin.del(`/api/engage/report-schedules/${s.body.data.id}`);
    expect((await request(app).get(path)).status).toBe(404);                       // the schedule is gone: the link stops working
  });
});

describe('developer API and webhooks', () => {
  let key = ''; let ordersKey = '';
  it('issues scoped keys shown once, and the API respects scopes, revocation and the organization', async () => {
    const k = await w.admin.post('/api/engage/dev/api-keys', { name: 'CRM sync', scopes: ['contacts:read', 'contacts:write', 'events:write'] });
    expect(k.status).toBe(201); key = k.body.data.key; expect(key).toMatch(/^rkos_live_/);
    const row = await queryOne(`SELECT key_hash, prefix FROM dev_api_keys WHERE id = $1`, [k.body.data.id]); expect(row.key_hash).toBe(crypto.createHash('sha256').update(key).digest('hex'));
    expect(JSON.stringify((await w.admin.get('/api/engage/dev/api-keys')).body)).not.toContain(key);
    expect((await request(app).get('/api/v1/contacts')).status).toBe(401);
    expect((await request(app).get('/api/v1/contacts').set('Authorization', 'Bearer rkos_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(401);
    const phone = `+91${mobile()}`;
    const c = await request(app).post('/api/v1/contacts').set('Authorization', `Bearer ${key}`).send({ phone, name: 'Via API', labels: ['crm'], opt_in_purpose: 'Order updates' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const c2 = await request(app).post('/api/v1/contacts').set('Authorization', `Bearer ${key}`).send({ phone, labels: ['vip'] }); expect(c2.status).toBe(200); expect(c2.body.data.labels).toEqual(['crm', 'vip']);
    expect(await queryOne(`SELECT source FROM wa_consents WHERE org_id = $1 AND phone = $2`, [w.orgId, phone])).toMatchObject({ source: 'api' });
    const list = await request(app).get(`/api/v1/contacts?phone=${encodeURIComponent(phone)}`).set('Authorization', `Bearer ${key}`);
    expect(list.body.data[0]).toMatchObject({ phone, name: 'Via API', opted_out: false });
    expect((await request(app).get('/api/v1/orders').set('Authorization', `Bearer ${key}`)).status).toBe(403);
    expect((await request(app).post('/api/v1/events').set('Authorization', `Bearer ${key}`).send({ name: 'invoice_paid', phone, data: { amount: 500 } })).status).toBe(202);
    const ok2 = await w.admin.post('/api/engage/dev/api-keys', { name: 'Shop', scopes: ['orders:read', 'orders:write'] }); ordersKey = ok2.body.data.key;
    const o = await request(app).post('/api/v1/orders').set('Authorization', `Bearer ${ordersKey}`).send({ phone, items: [{ sku: 'PEN-1', qty: 1 }], payment: 'link', notify: false });
    expect(o.status, JSON.stringify(o.body)).toBe(201); expect(o.body.data).toMatchObject({ total: 149.5, status: 'awaiting_payment', source: 'api' }); expect(o.body.data.pay_url).toContain('rzp.io');
    expect((await request(app).get(`/api/v1/orders/${o.body.data.number}`).set('Authorization', `Bearer ${ordersKey}`)).body.data.number).toBe(o.body.data.number);
    const theirs = await other.admin.post('/api/engage/dev/api-keys', { name: 'Theirs', scopes: ['orders:read'] });
    expect((await request(app).get(`/api/v1/orders/${o.body.data.number}`).set('Authorization', `Bearer ${theirs.body.data.key}`)).status).toBe(404);
    expect((await teacher.post('/api/engage/dev/api-keys', { name: 'T', scopes: ['orders:read'] })).status).toBe(403);
    await w.admin.del(`/api/engage/dev/api-keys/${k.body.data.id}`);
    expect((await request(app).get('/api/v1/contacts').set('Authorization', `Bearer ${key}`)).status).toBe(401);
  });

  it('delivers signed webhooks, retries with backoff until dead, and logs every attempt', async () => {
    const h = await w.admin.post('/api/engage/dev/webhooks', { name: 'CRM', url: `${base}/hook`, events: ['contact.created', 'order.paid'] });
    expect(h.status, JSON.stringify(h.body)).toBe(201); const secret = h.body.data.signing_secret; expect(secret).toMatch(/^whsec_/);
    expect(JSON.stringify((await w.admin.get('/api/engage/dev/webhooks')).body)).not.toContain(secret);
    const phone = `+91${mobile()}`; hooks.length = 0;
    await w.admin.post('/api/engage/contacts', { phone, name: 'Hook test' });
    expect(await runDeliveriesOnce()).toBeGreaterThanOrEqual(1);
    const got = hooks.find((x) => x.raw.includes(phone))!; expect(got.headers['x-robokalam-event']).toBe('contact.created');
    const [t, v1] = String(got.headers['x-robokalam-signature']).split(','); const ts = t!.slice(2);
    expect(v1!.slice(3)).toBe(crypto.createHmac('sha256', secret).update(`${ts}.${got.raw}`).digest('hex'));
    expect(JSON.parse(got.raw)).toMatchObject({ event: 'contact.created', phone, data: { source: 'manual' } });
    // a failing endpoint: retried with backoff, then dead after the last attempt
    hookStatus = 503; await w.admin.post('/api/engage/contacts', { phone: `+91${mobile()}`, name: 'Retry me' });
    await runDeliveriesOnce();
    const d = await queryOne(`SELECT * FROM dev_deliveries WHERE webhook_id = $1 ORDER BY id DESC LIMIT 1`, [h.body.data.id]);
    expect(d).toMatchObject({ status: 'pending', attempts: 1, response_status: 503 }); expect(new Date(d.next_at).getTime()).toBeGreaterThan(Date.now() + 30_000);
    for (let i = 0; i < BACKOFF_MIN.length; i++) { await exec(`UPDATE dev_deliveries SET next_at = NOW(3) WHERE id = $1`, [d.id]); await runDeliveriesOnce(); }
    expect(await queryOne(`SELECT status, attempts FROM dev_deliveries WHERE id = $1`, [d.id])).toMatchObject({ status: 'dead', attempts: 6 });
    hookStatus = 200;
    const retry = await w.admin.post(`/api/engage/dev/deliveries/${d.id}/retry`, {}); expect(retry.body.data.status).toBe('delivered');
    // a 400 answer is not retried
    const bad = await w.admin.post('/api/engage/dev/webhooks', { name: 'Bad', url: `${base}/hook-bad`, events: ['contact.created'] });
    const test = await w.admin.post(`/api/engage/dev/webhooks/${bad.body.data.id}/test`, {}); expect(test.body.data).toMatchObject({ status: 'dead', response_status: 400 });
    const log = await w.admin.get(`/api/engage/dev/webhooks/${h.body.data.id}/deliveries`); expect(log.body.data.length).toBeGreaterThanOrEqual(2);
    expect((await other.admin.get(`/api/engage/dev/webhooks/${h.body.data.id}/deliveries`)).status).toBe(404);
    delete process.env.OUTBOUND_ALLOW_LOCAL;            // the real address check, as in production
    const internal = await w.admin.post('/api/engage/dev/webhooks', { name: 'Internal', url: 'https://169.254.169.254/x', events: ['contact.created'] });
    process.env.OUTBOUND_ALLOW_LOCAL = '1';
    expect(internal.status).toBe(400); expect(internal.body.error.message).toMatch(/private network/);
  });

  it('appends events to a Google Sheet with a service account', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const sa = JSON.stringify({ type: 'service_account', client_email: 'robo@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: `${base}/token` });
    expect((await w.admin.post('/api/engage/dev/webhooks', { name: 'Sheet', kind: 'google_sheets', events: ['order.paid'], sheet_id: '1AbCdEfGhIjKlMnOpQrStUvWxYz012345', sheet_tab: 'Orders', service_account: '{"type":"x"}' })).status).toBe(400);
    const h = await w.admin.post('/api/engage/dev/webhooks', { name: 'Sheet', kind: 'google_sheets', events: ['order.paid'], sheet_id: '1AbCdEfGhIjKlMnOpQrStUvWxYz012345', sheet_tab: 'Orders', service_account: sa });
    expect(h.status, JSON.stringify(h.body)).toBe(201);
    expect(JSON.stringify((await w.admin.get('/api/engage/dev/webhooks')).body)).not.toContain('PRIVATE KEY');
    const o = (await w.admin.post('/api/engage/shop/orders', { phone: `+91${mobile()}`, items: [{ product_id: pen, qty: 1 }], payment: 'cod', notify: false })).body.data;
    await w.admin.post(`/api/engage/shop/orders/${o.id}/cod-collected`, { amount: 149.5 });
    sheets.length = 0; await runDeliveriesOnce();
    expect(sheets).toHaveLength(1); expect(sheets[0].path).toContain('/v4/spreadsheets/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/values/Orders!A1:append');
    expect(sheets[0].auth).toBe('Bearer ya29.test-token'); expect(sheets[0].body.values[0][1]).toBe('order.paid'); expect(sheets[0].body.values[0].join(' ')).toContain(`number: ${o.number}`);
    const assertion = new URLSearchParams(tokenReqs.at(-1)!).get('assertion')!; const claims = JSON.parse(Buffer.from(assertion.split('.')[1]!, 'base64url').toString());
    expect(claims).toMatchObject({ iss: 'robo@proj.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/spreadsheets', aud: `${base}/token` });
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM dev_deliveries WHERE webhook_id = $1 AND status = 'delivered'`, [h.body.data.id])).n)).toBe(1);
    expect(await query(`SELECT 1 FROM dev_webhooks WHERE org_id = $1`, [other.orgId])).toEqual([]);
  });
});
