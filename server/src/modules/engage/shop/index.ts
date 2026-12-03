import { Router, type Request } from 'express';
import { z } from 'zod';
import { appUrl } from '../../../lib/appurl.js';
import { exec, newId, query, queryOne, tx, type Db } from '../../../db/pool.js';
import { audit } from '../../../lib/audit.js';
import { badRequest, conflict, notFound, AppError } from '../../../lib/errors.js';
import { ok, parse, wrap } from '../../../lib/http.js';
import { limit } from '../../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../../middleware/auth.js';
import { fromPaise, rupees, toPaise } from '../../fees/money.js';
import { toE164 } from '../contacts.js';
import { runWithCtx } from '../context.js';
import { hint, open, seal } from '../secrets.js';
import { emit } from '../workflows.js';
import { cashfree, cashfreeSigned, razorpay, razorpaySigned, serverGateway, storeSigned, type Gateway } from './gateways.js';
import { fetchStoreProducts, storeOrder, verifyStore } from './stores.js';

/**
 * Phase 43: catalog, orders and payment links (Engage → Shop). Prices always come from the catalog (never from the customer, a cart or
 * the AI). An order is paid only when the payment provider's signed webhook or its API says so, a store's signed order webhook reports it,
 * or a staff member records cash collected for a cash-on-delivery order.
 */
export const shopRouter = Router();
export const shopHooks = Router();       // public: /api/webhooks/shop/..., /api/webhooks/store/...
const read = requirePerm('engage:read'); const manage = requireAnyPerm('engage:manage', 'engage:sales');
const uuid = z.string().uuid();
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };
export type Item = { product_id: string; sku: string; name: string; price: string; qty: number };

// ------------------------------------------------------------------ settings and gateways
async function settings(orgId: string) {
  return (await queryOne(`SELECT * FROM shop_settings WHERE org_id = $1`, [orgId])) ?? { org_id: orgId, gateway: null, cod_enabled: false, cod_max: null, link_hours: 48, order_prefix: 'ORD', next_no: 1001 };
}
/** The gateway this organization takes online payments with, or null when none is connected. */
export async function gatewayFor(orgId: string, name?: string | null): Promise<Gateway | null> {
  const want = name === undefined ? (await settings(orgId)).gateway : name;
  if (want === 'razorpay' || want === 'cashfree') {
    const g = await queryOne(`SELECT * FROM pay_gateways WHERE org_id = $1 AND provider = $2`, [orgId, want]); const secret = g ? open(g.secret_enc) : null;
    if (g && secret) return want === 'razorpay' ? razorpay(g.key_id, secret) : cashfree(g.key_id, secret, !!g.sandbox);
    return null;
  }
  return serverGateway();
}
const hookUrl = (_req: Request, path: string) => `${appUrl()}${path}`;
shopRouter.get('/shop/settings', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settings(orgId);
  const gws = await query(`SELECT provider, key_id, sandbox, webhook_secret_enc IS NOT NULL AS has_webhook_secret, updated_at FROM pay_gateways WHERE org_id = $1`, [orgId]);
  ok(res, { gateway: s.gateway, cod_enabled: !!s.cod_enabled, cod_max: s.cod_max == null ? null : Number(s.cod_max), link_hours: Number(s.link_hours), order_prefix: s.order_prefix,
    server_razorpay: !!serverGateway(),
    gateways: gws.map((g: any) => ({ provider: g.provider, key_id: hint(g.key_id), sandbox: !!g.sandbox, has_webhook_secret: !!g.has_webhook_secret, updated_at: g.updated_at, webhook_url: hookUrl(req, `/api/webhooks/shop/${orgId}/${g.provider}`) })) });
}));
shopRouter.put('/shop/settings', manage, wrap(async (req, res) => {
  const b = parse(z.object({ gateway: z.enum(['razorpay', 'cashfree']).nullable(), cod_enabled: z.boolean(), cod_max: z.number().positive().max(10_000_000).nullable().default(null), link_hours: z.number().int().min(1).max(24 * 30).default(48), order_prefix: z.string().trim().regex(/^[A-Z0-9]{1,8}$/, 'Use up to 8 capital letters or digits.').default('ORD') }), req.body);
  const orgId = orgIdOf(req);
  if (b.gateway && !(await queryOne(`SELECT 1 AS x FROM pay_gateways WHERE org_id = $1 AND provider = $2`, [orgId, b.gateway]))) throw badRequest(`Connect your ${b.gateway === 'razorpay' ? 'Razorpay' : 'Cashfree'} account first.`);
  await exec(`INSERT INTO shop_settings (org_id, gateway, cod_enabled, cod_max, link_hours, order_prefix) VALUES ($1,$2,$3,$4,$5,$6) ON DUPLICATE KEY UPDATE gateway = VALUES(gateway), cod_enabled = VALUES(cod_enabled), cod_max = VALUES(cod_max), link_hours = VALUES(link_hours), order_prefix = VALUES(order_prefix)`,
    [orgId, b.gateway, b.cod_enabled, b.cod_max, b.link_hours, b.order_prefix]);
  await audit({ orgId, actor: req.user, action: 'engage.shop_settings_saved', entityType: 'shop_settings', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));
shopRouter.put('/shop/gateways', manage, wrap(async (req, res) => {
  const b = parse(z.object({ provider: z.enum(['razorpay', 'cashfree']), key_id: z.string().trim().min(6).max(120).regex(/^\S+$/), secret: z.string().trim().min(8).max(300).regex(/^\S+$/), webhook_secret: z.string().trim().min(6).max(200).nullish(), sandbox: z.boolean().default(false) }), req.body);
  if (b.provider === 'razorpay' && !b.webhook_secret) throw badRequest('Add the webhook secret you set in Razorpay, so payments can be confirmed.');
  const orgId = orgIdOf(req);
  await exec(`INSERT INTO pay_gateways (org_id, provider, key_id, secret_enc, webhook_secret_enc, sandbox, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON DUPLICATE KEY UPDATE key_id = VALUES(key_id), secret_enc = VALUES(secret_enc), webhook_secret_enc = VALUES(webhook_secret_enc), sandbox = VALUES(sandbox), updated_by = VALUES(updated_by)`,
    [orgId, b.provider, b.key_id, seal(b.secret), b.webhook_secret ? seal(b.webhook_secret) : null, b.sandbox, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.gateway_saved', entityType: 'pay_gateway', entityId: b.provider, next: { sandbox: b.sandbox }, req });
  ok(res, { provider: b.provider, webhook_url: hookUrl(req, `/api/webhooks/shop/${orgId}/${b.provider}`) });
}));
shopRouter.delete('/shop/gateways/:provider', manage, wrap(async (req, res) => {
  const p = parse(z.enum(['razorpay', 'cashfree']), req.params.provider); const orgId = orgIdOf(req);
  if ((await settings(orgId)).gateway === p) throw conflict('This is the gateway your orders use. Choose another one in the settings first.', 'IN_USE');
  await exec(`DELETE FROM pay_gateways WHERE org_id = $1 AND provider = $2`, [orgId, p]);
  await audit({ orgId, actor: req.user, action: 'engage.gateway_deleted', entityType: 'pay_gateway', entityId: p, req });
  ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ catalog
const productBody = z.object({ sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, 'Use letters, digits, dot, dash or underscore.'), name: z.string().trim().min(2).max(200), description: z.string().trim().max(4000).nullish(),
  price: z.number().min(1, 'The price must be at least ₹1.').max(10_000_000), stock: z.number().int().min(0).max(10_000_000).nullish(), image_url: z.string().trim().url().max(500).nullish(), url: z.string().trim().url().max(500).nullish(), active: z.boolean().default(true) });
shopRouter.get('/shop/products', read, wrap(async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(100).optional(), active: z.enum(['1', '0']).optional() }), req.query); const p: unknown[] = [orgIdOf(req)]; let w = 'p.org_id = $1';
  if (q.q) { p.push(`%${q.q}%`); w += ` AND (p.name LIKE $${p.length} OR p.sku LIKE $${p.length})`; }
  if (q.active) { p.push(q.active === '1'); w += ` AND p.active = $${p.length}`; }
  ok(res, (await query(`SELECT p.*, s.name AS store FROM shop_products p LEFT JOIN shop_stores s ON s.id = p.store_id WHERE ${w} ORDER BY p.active DESC, p.name LIMIT 500`, p)).map((r: any) => ({ ...r, active: !!r.active, price: Number(r.price) })));
}));
shopRouter.post('/shop/products', manage, wrap(async (req, res) => {
  const b = parse(productBody, req.body); const orgId = orgIdOf(req);
  if (await queryOne(`SELECT 1 AS x FROM shop_products WHERE org_id = $1 AND sku = $2`, [orgId, b.sku])) throw conflict('A product with this SKU already exists.', 'DUPLICATE');
  const id = newId();
  await exec(`INSERT INTO shop_products (id, org_id, sku, name, description, price, stock, image_url, url, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, orgId, b.sku, b.name, b.description ?? null, b.price.toFixed(2), b.stock ?? null, b.image_url ?? null, b.url ?? null, b.active]);
  await audit({ orgId, actor: req.user, action: 'engage.product_created', entityType: 'shop_product', entityId: id, next: { sku: b.sku, price: b.price }, req });
  ok(res, { id }, undefined, 201);
}));
shopRouter.put('/shop/products/:id', manage, wrap(async (req, res) => {
  const b = parse(productBody, req.body); const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const cur = await queryOne(`SELECT id, source, price FROM shop_products WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!cur) throw notFound('Product');
  if (await queryOne(`SELECT 1 AS x FROM shop_products WHERE org_id = $1 AND sku = $2 AND id <> $3`, [orgId, b.sku, id])) throw conflict('Another product has this SKU.', 'DUPLICATE');
  await exec(`UPDATE shop_products SET sku = $2, name = $3, description = $4, price = $5, stock = $6, image_url = $7, url = $8, active = $9 WHERE id = $1`, [id, b.sku, b.name, b.description ?? null, b.price.toFixed(2), b.stock ?? null, b.image_url ?? null, b.url ?? null, b.active]);
  await audit({ orgId, actor: req.user, action: 'engage.product_updated', entityType: 'shop_product', entityId: id, previous: { price: Number(cur.price) }, next: { price: b.price, active: b.active }, req });
  ok(res, { saved: true, note: cur.source !== 'manual' ? 'This product comes from your online store; the next sync overwrites the name, price and stock.' : null });
}));
shopRouter.delete('/shop/products/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const r: any = await exec(`DELETE FROM shop_products WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!r.affectedRows) throw notFound('Product');
  await audit({ orgId, actor: req.user, action: 'engage.product_deleted', entityType: 'shop_product', entityId: id, req });
  ok(res, { deleted: true });     // past orders keep their own copy of the item
}));

// ------------------------------------------------------------------ orders
async function nextNumber(db: Db, orgId: string) {
  await exec(`INSERT IGNORE INTO shop_settings (org_id) VALUES ($1)`, [orgId], db);
  const s = await queryOne(`SELECT order_prefix, next_no FROM shop_settings WHERE org_id = $1 FOR UPDATE`, [orgId], db);
  await exec(`UPDATE shop_settings SET next_no = next_no + 1 WHERE org_id = $1`, [orgId], db);
  return `${s.order_prefix}-${s.next_no}`;
}
const note = (db: Db | undefined, orderId: string, kind: string, detail: string | null, by: string | null = null) => exec(`INSERT INTO shop_order_events (order_id, kind, detail, by_user) VALUES ($1,$2,$3,$4)`, [orderId, kind, detail?.slice(0, 500) ?? null, by], db);
async function windowOpen(orgId: string, phone: string) { const c = await queryOne(`SELECT last_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]); return !!c?.last_in_at && new Date(c.last_in_at).getTime() > Date.now() - 24 * 3600_000; }
const summary = (o: any) => j<Item[]>(o.items, []).map((i) => `• ${i.name} × ${i.qty} — ${rupees(toPaise(i.price) * i.qty)}`).join('\n');
function orderText(o: any, kind: 'created' | 'paid' | 'cod' | 'fulfilled' | 'cancelled') {
  if (kind === 'created') return `Your order ${o.number}\n${summary(o)}\nTotal: ${rupees(toPaise(o.total))}\n\nPay securely here: ${o.pay_url}\nThe link is valid until ${new Date(o.link_expires_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}.`;
  if (kind === 'cod') return `Your order ${o.number} is confirmed for cash on delivery.\n${summary(o)}\nTotal to pay on delivery: ${rupees(toPaise(o.total))}`;
  if (kind === 'paid') return `Payment received for order ${o.number}: ${rupees(toPaise(o.paid_amount ?? o.total))}. Thank you! We will update you when it is on its way.`;
  if (kind === 'fulfilled') return `Your order ${o.number} is on its way. Thank you for shopping with us!`;
  return `Your order ${o.number} has been cancelled. If you have questions, just reply here.`;
}
/** Tells the customer on WhatsApp, if they wrote in the last 24 hours (otherwise only a template may be sent: use a workflow on the order event). */
async function tell(o: any, kind: Parameters<typeof orderText>[1]): Promise<boolean> {
  if (!o.phone || !(await windowOpen(o.org_id, o.phone))) return false;
  const bots = await import('../../bots/runtime.js');
  const r = await runWithCtx({ orgId: o.org_id }, () => bots.send(o.phone, { type: 'text', text: orderText(o, kind) }, { orgId: o.org_id }));
  await note(undefined, o.id, 'message', r.ok ? `WhatsApp: ${kind}` : `WhatsApp ${kind} message not sent`);
  return r.ok;
}
const shapeOrder = (o: any) => ({ ...o, items: j<Item[]>(o.items, []), total: Number(o.total), paid_amount: o.paid_amount == null ? null : Number(o.paid_amount) });
const eventData = (o: any) => ({ order_id: o.id, number: o.number, total: Number(o.total), status: o.status, source: o.source, payment_method: o.payment_method });

export interface NewOrder { phone: string | null; name?: string | null; items: { product_id?: string; sku?: string; qty: number }[]; payment: 'link' | 'cod'; address?: string | null; note?: string | null; source: 'manual' | 'whatsapp_cart' | 'api'; userId?: string | null; notify?: boolean }
/** Creates an order from catalog prices and, for online payment, a payment link. */
export async function createOrder(orgId: string, n: NewOrder) {
  const s = await settings(orgId);
  if (!n.items.length) throw badRequest('Add at least one product.');
  const prods = await query(`SELECT id, sku, name, price, stock, active FROM shop_products WHERE org_id = $1`, [orgId]);
  const items: Item[] = []; const missing: string[] = [];
  for (const it of n.items) {
    const p = prods.find((x: any) => (it.product_id && x.id === it.product_id) || (it.sku && x.sku === it.sku));
    if (!p || !p.active) { missing.push(it.sku ?? it.product_id ?? '?'); continue; }
    if (p.stock != null && Number(p.stock) < it.qty) throw conflict(`Only ${p.stock} of ${p.name} left in stock.`, 'OUT_OF_STOCK');
    const prev = items.find((x) => x.product_id === p.id); if (prev) prev.qty += it.qty; else items.push({ product_id: p.id, sku: p.sku, name: p.name, price: Number(p.price).toFixed(2), qty: it.qty });
  }
  if (missing.length) throw new AppError(400, 'UNKNOWN_PRODUCT', `These products are not in the catalog or not available: ${missing.join(', ')}.`, { missing });
  const totalP = items.reduce((t, i) => t + toPaise(i.price) * i.qty, 0);
  let gw: Gateway | null = null;
  if (n.payment === 'cod') {
    if (!s.cod_enabled) throw conflict('Cash on delivery is switched off. Turn it on in the shop settings.', 'COD_OFF');
    if (s.cod_max != null && totalP > toPaise(s.cod_max)) throw conflict(`Cash on delivery is allowed up to ${rupees(toPaise(s.cod_max))}.`, 'COD_LIMIT');
  } else { gw = await gatewayFor(orgId); if (!gw) throw conflict('No payment gateway is connected. Connect Razorpay or Cashfree in the shop settings, or use cash on delivery.', 'NO_GATEWAY'); }
  const id = newId();
  const number = await tx(async (db) => {
    const no = await nextNumber(db, orgId);
    await exec(`INSERT INTO shop_orders (id, org_id, number, phone, name, items, total, status, payment_method, gateway, source, address, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id, orgId, no, n.phone, n.name ?? null, JSON.stringify(items), fromPaise(totalP), n.payment === 'cod' ? 'cod' : 'awaiting_payment', n.payment, gw?.name ?? null, n.source, n.address ?? null, n.note ?? null, n.userId ?? null], db);
    for (const i of items) await exec(`UPDATE shop_products SET stock = stock - $2 WHERE id = $1 AND stock IS NOT NULL`, [i.product_id, i.qty], db);
    await note(db, id, 'created', `${items.length} item(s), ${rupees(totalP)}, ${n.payment === 'cod' ? 'cash on delivery' : 'online payment'} (${n.source})`, n.userId ?? null);
    return no;
  });
  if (gw) {
    const expires = new Date(Date.now() + Number(s.link_hours) * 3600_000);
    const r = await gw.create({ ref: `${number}-${id.slice(0, 8)}`, amountPaise: totalP, description: `Order ${number}`, expiresAt: expires, customer: { name: n.name || 'Customer', phone: n.phone } });
    if (!r.ok) {
      await exec(`UPDATE shop_orders SET status = 'cancelled' WHERE id = $1`, [id]); await note(undefined, id, 'error', `Payment link not created: ${r.message}`);
      for (const i of items) await exec(`UPDATE shop_products SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL`, [i.product_id, i.qty]);
      throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', `The payment provider could not create the link: ${r.message}`);
    }
    await exec(`UPDATE shop_orders SET provider_link_id = $2, pay_url = $3, link_expires_at = $4 WHERE id = $1`, [id, r.id, r.url, expires]);
    await note(undefined, id, 'link', `Payment link created (${gw.name})`);
  }
  const o = await queryOne(`SELECT * FROM shop_orders WHERE id = $1`, [id]);
  await emit(orgId, 'order.created', n.phone, eventData(o));
  const told = n.notify === false ? false : await tell(o, n.payment === 'cod' ? 'cod' : 'created');
  return { ...shapeOrder(o), notified: told };
}

/** Records a payment the provider confirmed. Idempotent; the amount must cover the order. Returns what happened. */
export async function markPaid(orderId: string, p: { amountPaise: number; paymentId: string | null; via: string }) {
  const res = await tx(async (db) => {
    const o = await queryOne(`SELECT * FROM shop_orders WHERE id = $1 FOR UPDATE`, [orderId], db);
    if (!o) return 'unknown';
    if (o.status === 'paid' || o.status === 'fulfilled') return 'duplicate';
    if (p.amountPaise < toPaise(o.total)) { await note(db, o.id, 'error', `Payment of ${rupees(p.amountPaise)} is less than the order total; not marked paid (${p.via})`); return 'short'; }
    await exec(`UPDATE shop_orders SET status = 'paid', paid_amount = $2, provider_payment_id = $3, paid_at = NOW(3), paid_note = $4 WHERE id = $1`, [o.id, fromPaise(p.amountPaise), p.paymentId, `Confirmed by ${p.via}`], db);
    await note(db, o.id, 'paid', `${rupees(p.amountPaise)} confirmed by ${p.via}${p.paymentId ? ` (${p.paymentId})` : ''}`);
    return 'applied';
  });
  if (res === 'applied') { const o = await queryOne(`SELECT * FROM shop_orders WHERE id = $1`, [orderId]); await emit(o.org_id, 'order.paid', o.phone, eventData(o)); await tell(o, 'paid').catch(() => false); }
  return res;
}
/** For the server's Razorpay webhook (fees/webhook.ts): a paid link that belongs to an order. */
export async function applyServerLinkPaid(linkId: string, pay: { id: string; amount: number }) {
  const o = await queryOne(`SELECT id FROM shop_orders WHERE gateway = 'server' AND provider_link_id = $1`, [linkId]);
  return o ? markPaid(o.id, { amountPaise: pay.amount, paymentId: pay.id, via: 'Razorpay webhook' }) : null;
}

shopRouter.get('/shop/orders', read, wrap(async (req, res) => {
  const q = parse(z.object({ status: z.string().max(20).optional(), q: z.string().trim().max(60).optional(), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const orgId = orgIdOf(req);
  await exec(`UPDATE shop_orders SET status = 'expired' WHERE org_id = $1 AND status = 'awaiting_payment' AND link_expires_at < NOW(3)`, [orgId]);
  const p: unknown[] = [orgId]; let w = 'org_id = $1';
  if (q.status) { p.push(q.status); w += ` AND status = $${p.length}`; }
  if (q.q) { p.push(`%${q.q}%`); w += ` AND (number LIKE $${p.length} OR phone LIKE $${p.length} OR name LIKE $${p.length})`; }
  const rows = await query(`SELECT * FROM shop_orders WHERE ${w} ORDER BY created_at DESC LIMIT 50 OFFSET ${(q.page - 1) * 50}`, p);
  const tot = await queryOne(`SELECT COUNT(*) AS n FROM shop_orders WHERE ${w}`, p);
  const sums = await queryOne(`SELECT SUM(status IN ('paid','fulfilled')) AS paid, COALESCE(SUM(CASE WHEN status IN ('paid','fulfilled') THEN paid_amount END), 0) AS revenue, SUM(status = 'awaiting_payment') AS awaiting, SUM(status = 'cod') AS cod FROM shop_orders WHERE org_id = $1 AND created_at >= DATE_SUB(NOW(3), INTERVAL 30 DAY)`, [orgId]);
  ok(res, { orders: rows.map(shapeOrder), total: Number(tot.n), last30: { paid: Number(sums.paid ?? 0), revenue: Number(sums.revenue ?? 0), awaiting: Number(sums.awaiting ?? 0), cod: Number(sums.cod ?? 0) } });
}));
async function ownOrder(req: Request) { const o = await queryOne(`SELECT * FROM shop_orders WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!o) throw notFound('Order'); return o; }
shopRouter.get('/shop/orders/:id', read, wrap(async (req, res) => {
  const o = await ownOrder(req);
  ok(res, { ...shapeOrder(o), events: await query(`SELECT e.kind, e.detail, e.at, u.full_name AS by_name FROM shop_order_events e LEFT JOIN users u ON u.id = e.by_user WHERE e.order_id = $1 ORDER BY e.id`, [o.id]), window_open: o.phone ? await windowOpen(o.org_id, o.phone) : false });
}));
const orderBody = z.object({ phone: z.string().trim().min(8).max(24), name: z.string().trim().max(120).nullish(), items: z.array(z.object({ product_id: uuid.optional(), sku: z.string().max(64).optional(), qty: z.number().int().min(1).max(1000) }).refine((x) => x.product_id || x.sku, 'Pick a product.')).min(1).max(50),
  payment: z.enum(['link', 'cod']), address: z.string().trim().max(500).nullish(), note: z.string().trim().max(500).nullish(), notify: z.boolean().default(true) });
export const parseOrderBody = (b: unknown) => parse(orderBody, b);
shopRouter.post('/shop/orders', manage, limit('order', 60), wrap(async (req, res) => {
  const b = parse(orderBody, req.body); const orgId = orgIdOf(req); const phone = toE164(b.phone); if (!phone) throw badRequest('Enter a mobile number with the country code.');
  const o = await createOrder(orgId, { ...b, phone, source: 'manual', userId: req.user!.id });
  await audit({ orgId, actor: req.user, action: 'engage.order_created', entityType: 'shop_order', entityId: o.id, next: { number: o.number, total: o.total, payment: b.payment }, req });
  ok(res, o, undefined, 201);
}));
/** Asks the payment provider whether the link was paid (for when a webhook is late or missing). */
shopRouter.post('/shop/orders/:id/check', manage, limit('order check', 60), wrap(async (req, res) => {
  const o = await ownOrder(req);
  if (o.payment_method !== 'link' || !o.provider_link_id) throw badRequest('This order has no payment link.');
  const gw = await gatewayFor(o.org_id, o.gateway === 'server' ? null : o.gateway); if (!gw) throw conflict('The payment gateway for this order is no longer connected.', 'NO_GATEWAY');
  const st = await gw.get(o.provider_link_id); if (!st) throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider did not answer. Try again in a minute.');
  const outcome = st.paid ? await markPaid(o.id, { amountPaise: st.amountPaise || toPaise(o.total), paymentId: st.paymentId, via: `${gw.name === 'cashfree' ? 'Cashfree' : 'Razorpay'} API check` }) : 'not_paid';
  if (!st.paid) await note(undefined, o.id, 'check', `Checked with the provider: ${st.status || 'not paid'}`, req.user!.id);
  ok(res, { provider_status: st.status, outcome });
}));
shopRouter.post('/shop/orders/:id/cod-collected', manage, wrap(async (req, res) => {
  const o = await ownOrder(req); if (o.status !== 'cod' && !(o.status === 'fulfilled' && o.payment_method === 'cod' && !o.paid_at)) throw conflict('Only a cash-on-delivery order that is not yet paid can be marked as collected.', 'BAD_STATE');
  const b = parse(z.object({ amount: z.number().positive() }), req.body);
  if (toPaise(b.amount) < toPaise(o.total)) throw badRequest(`The order total is ${rupees(toPaise(o.total))}.`);
  await exec(`UPDATE shop_orders SET status = 'paid', paid_amount = $2, paid_at = NOW(3), paid_note = $3 WHERE id = $1`, [o.id, b.amount.toFixed(2), `Cash collected, recorded by ${req.user!.fullName}`]);
  await note(undefined, o.id, 'paid', `Cash collected: ${rupees(toPaise(b.amount))}`, req.user!.id);
  await audit({ orgId: o.org_id, actor: req.user, action: 'engage.order_cod_collected', entityType: 'shop_order', entityId: o.id, next: { amount: b.amount }, req });
  await emit(o.org_id, 'order.paid', o.phone, { ...eventData(o), status: 'paid' });
  ok(res, { saved: true });
}));
shopRouter.post('/shop/orders/:id/fulfil', manage, wrap(async (req, res) => {
  const o = await ownOrder(req); if (!['paid', 'cod'].includes(o.status)) throw conflict('Only a paid or cash-on-delivery order can be marked as sent.', 'BAD_STATE');
  await exec(`UPDATE shop_orders SET status = 'fulfilled' WHERE id = $1`, [o.id]); await note(undefined, o.id, 'fulfilled', 'Marked as sent', req.user!.id);
  ok(res, { notified: await tell({ ...o, status: 'fulfilled' }, 'fulfilled') });
}));
shopRouter.post('/shop/orders/:id/cancel', manage, wrap(async (req, res) => {
  const o = await ownOrder(req); if (!['awaiting_payment', 'cod', 'expired'].includes(o.status)) throw conflict('A paid or sent order cannot be cancelled here. Refund it with your payment provider.', 'BAD_STATE');
  if (o.provider_link_id) { const gw = await gatewayFor(o.org_id, o.gateway === 'server' ? null : o.gateway); await gw?.cancel(o.provider_link_id); }
  await exec(`UPDATE shop_orders SET status = 'cancelled' WHERE id = $1`, [o.id]);
  for (const i of j<Item[]>(o.items, [])) await exec(`UPDATE shop_products SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL`, [i.product_id, i.qty]);
  await note(undefined, o.id, 'cancelled', 'Cancelled', req.user!.id);
  await audit({ orgId: o.org_id, actor: req.user, action: 'engage.order_cancelled', entityType: 'shop_order', entityId: o.id, req });
  ok(res, { notified: await tell(o, 'cancelled') });
}));
shopRouter.post('/shop/orders/:id/resend', manage, wrap(async (req, res) => {
  const o = await ownOrder(req); if (!['awaiting_payment', 'cod'].includes(o.status)) throw conflict('Only an unpaid order can be sent again.', 'BAD_STATE');
  const sent = await tell(o, o.status === 'cod' ? 'cod' : 'created');
  if (!sent) throw conflict('More than 24 hours since they last wrote, so WhatsApp only allows an approved template. Copy the payment link, or use a workflow on "order created".', 'WINDOW_CLOSED');
  ok(res, { notified: true });
}));

// ------------------------------------------------------------------ WhatsApp carts (Meta catalog "order" messages)
/** A cart sent from the WhatsApp catalog: products are matched by SKU (the catalog's retailer id) and priced from our catalog. */
export async function handleCart(o: { id: string }, phone: string, text: string): Promise<boolean> {
  let cart: any; try { cart = JSON.parse(text)?.order; } catch { return false; }
  const items = (Array.isArray(cart?.product_items) ? cart.product_items : []).map((p: any) => ({ sku: String(p.product_retailer_id ?? '').slice(0, 64), qty: Math.max(1, Math.min(1000, Math.round(Number(p.quantity) || 1))) })).filter((x: any) => x.sku);
  if (!items.length) return false;
  const bots = await import('../../bots/runtime.js');
  const say = (t: string) => bots.send(phone, { type: 'text', text: t }, { orgId: o.id });
  const s = await settings(o.id);
  const payment: 'link' | 'cod' | null = (await gatewayFor(o.id)) ? 'link' : s.cod_enabled ? 'cod' : null;
  if (!payment) { await say('Thanks for your order! A member of our team will confirm it and share the payment details here shortly.'); await bots.handOff(o as any, phone, 'WhatsApp cart received; no payment method set up'); return true; }
  const c = await queryOne(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [o.id, phone]);
  try { await createOrder(o.id, { phone, name: c?.name ?? null, items, payment, source: 'whatsapp_cart' }); }
  catch (e: any) {
    const why = e?.code === 'UNKNOWN_PRODUCT' ? 'Some items in your cart are no longer available.' : e?.code === 'OUT_OF_STOCK' ? e.message : e?.code === 'COD_LIMIT' ? e.message : 'We could not create your order automatically.';
    await say(`${why} A member of our team will help you here shortly.`); await bots.handOff(o as any, phone, `WhatsApp cart: ${e?.message ?? 'order failed'}`);
  }
  return true;
}

// ------------------------------------------------------------------ online stores (Shopify, WooCommerce)
shopRouter.get('/shop/stores', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, (await query(`SELECT id, kind, name, base_url, products, last_sync_at, last_error, webhook_secret_enc IS NOT NULL AS has_webhook_secret, created_at FROM shop_stores WHERE org_id = $1 ORDER BY created_at`, [orgId])).map((s: any) => ({ ...s, has_webhook_secret: !!s.has_webhook_secret, webhook_url: hookUrl(req, `/api/webhooks/store/${s.id}`) })));
}));
shopRouter.post('/shop/stores', manage, limit('store', 20), wrap(async (req, res) => {
  const b = parse(z.object({ kind: z.enum(['shopify', 'woocommerce']), name: z.string().trim().min(2).max(120), base_url: z.string().trim().url().max(300), token: z.string().trim().min(8).max(300).optional(), consumer_key: z.string().trim().min(8).max(200).optional(), consumer_secret: z.string().trim().min(8).max(200).optional(), webhook_secret: z.string().trim().min(6).max(200).nullish() }), req.body);
  const key = b.kind === 'shopify' ? b.token : b.consumer_key && b.consumer_secret ? `${b.consumer_key}:${b.consumer_secret}` : undefined;
  if (!key) throw badRequest(b.kind === 'shopify' ? 'Add the Admin API access token.' : 'Add the consumer key and secret.');
  const base = b.base_url.replace(/\/+$/, '');
  await verifyStore(b.kind, base, key);
  const orgId = orgIdOf(req); const id = newId();
  await exec(`INSERT INTO shop_stores (id, org_id, kind, name, base_url, key_enc, webhook_secret_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, orgId, b.kind, b.name, base, seal(key), b.webhook_secret ? seal(b.webhook_secret) : null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.store_connected', entityType: 'shop_store', entityId: id, next: { kind: b.kind, base_url: base }, req });
  ok(res, { id, webhook_url: hookUrl(req, `/api/webhooks/store/${id}`) }, undefined, 201);
}));
shopRouter.post('/shop/stores/:id/sync', manage, limit('store sync', 10), wrap(async (req, res) => {
  const s = await queryOne(`SELECT * FROM shop_stores WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!s) throw notFound('Store');
  let items;
  try { items = await fetchStoreProducts(s.kind, s.base_url, open(s.key_enc)!); }
  catch (e: any) { await exec(`UPDATE shop_stores SET last_error = $2 WHERE id = $1`, [s.id, String(e?.message ?? 'failed').slice(0, 300)]); throw e; }
  let added = 0; let updated = 0; let skipped = 0;
  for (const p of items) {
    const cur = await queryOne(`SELECT id, store_id FROM shop_products WHERE org_id = $1 AND sku = $2`, [s.org_id, p.sku]);
    if (cur && cur.store_id !== s.id) { skipped++; continue; }                     // a product with this SKU was added by hand or by another store
    if (cur) { await exec(`UPDATE shop_products SET name = $2, description = $3, price = $4, stock = $5, image_url = $6, url = $7, active = $8, external_id = $9 WHERE id = $1`, [cur.id, p.name, p.description, p.price.toFixed(2), p.stock, p.image_url, p.url, p.active, p.external_id]); updated++; }
    else { await exec(`INSERT INTO shop_products (id, org_id, sku, name, description, price, stock, image_url, url, active, source, store_id, external_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [newId(), s.org_id, p.sku, p.name, p.description, p.price.toFixed(2), p.stock, p.image_url, p.url, p.active, s.kind, s.id, p.external_id]); added++; }
  }
  const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM shop_products WHERE store_id = $1`, [s.id])).n);
  await exec(`UPDATE shop_stores SET products = $2, last_sync_at = NOW(3), last_error = NULL WHERE id = $1`, [s.id, n]);
  ok(res, { added, updated, skipped, products: n });
}));
shopRouter.delete('/shop/stores/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await queryOne(`SELECT id, name FROM shop_stores WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!s) throw notFound('Store');
  await exec(`UPDATE shop_products SET active = FALSE WHERE store_id = $1`, [s.id]);
  await exec(`DELETE FROM shop_stores WHERE id = $1`, [s.id]);
  await audit({ orgId, actor: req.user, action: 'engage.store_disconnected', entityType: 'shop_store', entityId: s.id, next: { name: s.name }, req });
  ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ public webhooks
const nf = (res: any) => res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found.' } });
shopHooks.post('/shop/:orgId/razorpay', limit('webhook', 600), wrap(async (req, res) => {
  const orgId = String(req.params.orgId); const g = await queryOne(`SELECT webhook_secret_enc FROM pay_gateways WHERE org_id = $1 AND provider = 'razorpay'`, [orgId]);
  if (!g || !razorpaySigned((req as any).rawBody, req.get('x-razorpay-signature'), open(g.webhook_secret_enc))) return nf(res);
  const b = req.body as any; const link = b?.payload?.payment_link?.entity; const pay = b?.payload?.payment?.entity;
  const o = link?.id ? await queryOne(`SELECT id FROM shop_orders WHERE org_id = $1 AND gateway = 'razorpay' AND provider_link_id = $2`, [orgId, String(link.id)]) : null;
  let outcome = 'ignored';
  if (o && b.event === 'payment_link.paid' && pay?.id) outcome = await markPaid(o.id, { amountPaise: Number(pay.amount) || Number(link.amount_paid) || 0, paymentId: String(pay.id), via: 'Razorpay webhook' });
  else if (o && (b.event === 'payment_link.expired' || b.event === 'payment_link.cancelled')) { await exec(`UPDATE shop_orders SET status = 'expired' WHERE id = $1 AND status = 'awaiting_payment'`, [o.id]); outcome = 'expired'; }
  res.json({ ok: true, outcome });
}));
shopHooks.post('/shop/:orgId/cashfree', limit('webhook', 600), wrap(async (req, res) => {
  const orgId = String(req.params.orgId); const g = await queryOne(`SELECT key_id, secret_enc, sandbox FROM pay_gateways WHERE org_id = $1 AND provider = 'cashfree'`, [orgId]);
  if (!g || !cashfreeSigned((req as any).rawBody, req.get('x-webhook-signature'), req.get('x-webhook-timestamp'), open(g.secret_enc))) return nf(res);
  const linkId = String((req.body as any)?.data?.link_id ?? (req.body as any)?.data?.order?.order_tags?.link_id ?? '');
  const o = linkId ? await queryOne(`SELECT id, provider_link_id FROM shop_orders WHERE org_id = $1 AND gateway = 'cashfree' AND provider_link_id = $2`, [orgId, linkId]) : null;
  if (!o) return void res.json({ ok: true, outcome: 'ignored' });
  // the signed notice says something changed; the link's state is read from Cashfree's API before anything is recorded
  const st = await cashfree(g.key_id, open(g.secret_enc)!, !!g.sandbox).get(o.provider_link_id);
  const outcome = st?.paid ? await markPaid(o.id, { amountPaise: st.amountPaise, paymentId: st.paymentId, via: 'Cashfree webhook + API' }) : 'not_paid';
  res.json({ ok: true, outcome });
}));
shopHooks.post('/store/:storeId', limit('webhook', 600), wrap(async (req, res) => {
  const s = await queryOne(`SELECT * FROM shop_stores WHERE id = $1`, [String(req.params.storeId).slice(0, 36)]);
  const sig = s?.kind === 'shopify' ? req.get('x-shopify-hmac-sha256') : req.get('x-wc-webhook-signature');
  if (!s || !storeSigned((req as any).rawBody, sig, open(s.webhook_secret_enc))) return nf(res);
  const ord = storeOrder(s.kind, req.body);
  if (!ord) return void res.json({ ok: true, outcome: 'ignored' });
  const phone = ord.phone ? toE164(ord.phone) : null;
  const prev = await queryOne(`SELECT * FROM shop_orders WHERE store_id = $1 AND external_id = $2`, [s.id, ord.external_id]);
  if (!prev) {
    const id = newId(); let number = '';
    await tx(async (db) => {
      number = await nextNumber(db, s.org_id);
      await exec(`INSERT INTO shop_orders (id, org_id, number, phone, name, items, total, currency, status, payment_method, source, store_id, external_id, address, paid_amount, paid_at, paid_note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'store',$10,$11,$12,$13,$14,$15,$16)`,
        [id, s.org_id, number, phone, ord.name, JSON.stringify(ord.items), ord.total.toFixed(2), ord.currency, ord.paid ? 'paid' : 'awaiting_payment', s.kind, s.id, ord.external_id, ord.address, ord.paid ? ord.total.toFixed(2) : null, ord.paid ? new Date() : null, ord.paid ? `Reported paid by ${s.kind === 'shopify' ? 'Shopify' : 'WooCommerce'}` : null], db);
      await note(db, id, 'created', `From ${s.name} (${s.kind} order ${ord.external_ref})${ord.paid ? ', reported paid by the store' : ''}`);
    });
    await emit(s.org_id, 'order.created', phone, { order_id: id, number, total: ord.total, status: ord.paid ? 'paid' : 'awaiting_payment', source: s.kind, store_order: ord.external_ref });
    if (ord.paid) await emit(s.org_id, 'order.paid', phone, { order_id: id, number, total: ord.total, status: 'paid', source: s.kind });
    return void res.json({ ok: true, outcome: 'created' });
  }
  if (ord.paid && prev.status === 'awaiting_payment') {
    await exec(`UPDATE shop_orders SET status = 'paid', paid_amount = $2, paid_at = NOW(3), paid_note = $3 WHERE id = $1`, [prev.id, ord.total.toFixed(2), `Reported paid by ${s.kind === 'shopify' ? 'Shopify' : 'WooCommerce'}`]);
    await note(undefined, prev.id, 'paid', 'Reported paid by the store'); await emit(s.org_id, 'order.paid', prev.phone, { order_id: prev.id, number: prev.number, total: Number(prev.total), status: 'paid', source: s.kind });
    return void res.json({ ok: true, outcome: 'paid' });
  }
  if (ord.cancelled && ['awaiting_payment', 'expired'].includes(prev.status)) { await exec(`UPDATE shop_orders SET status = 'cancelled' WHERE id = $1`, [prev.id]); await note(undefined, prev.id, 'cancelled', 'Cancelled in the store'); }
  res.json({ ok: true, outcome: 'updated' });
}));
