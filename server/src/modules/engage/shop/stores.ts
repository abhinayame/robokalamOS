import { env } from '../../../config/env.js';
import { badRequest } from '../../../lib/errors.js';
import { decodeEntities } from '../../../lib/doctext.js';
import { callOut, OutboundError } from '../../../lib/outbound.js';

/**
 * Phase 43: Shopify (GraphQL Admin API with an Admin API access token from a custom app) and WooCommerce (REST API v3 with a consumer
 * key and secret): read products into the catalog, and read the store's signed order webhooks. Calls go through the SSRF-safe client.
 */
export interface StoreProduct { sku: string; name: string; description: string | null; price: number; stock: number | null; image_url: string | null; url: string | null; active: boolean; external_id: string }
export interface StoreOrder { external_id: string; external_ref: string; phone: string | null; name: string | null; items: { product_id: string; sku: string; name: string; price: string; qty: number }[]; total: number; currency: string; paid: boolean; cancelled: boolean; address: string | null }

const strip = (h: unknown) => (h ? decodeEntities(String(h).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 4000) || null : null);
async function get(url: string, headers: Record<string, string>, body?: unknown) {
  try {
    const r = await callOut(url, { method: body ? 'POST' : 'GET', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401 || r.status === 403) throw badRequest('The store rejected the key. Check it has read access to products and orders.');
    if (!r.ok) throw badRequest(`The store answered ${r.status}.`);
    if (r.json == null) throw badRequest('The store did not answer with data. Check the address.');
    return r.json as any;
  } catch (e) { if (e instanceof OutboundError) throw badRequest(e.message); throw e; }
}
const shopify = (base: string, token: string, query: string, variables: Record<string, unknown> = {}) => get(`${base}/admin/api/${env.SHOPIFY_API_VERSION}/graphql.json`, { 'X-Shopify-Access-Token': token }, { query, variables });
const woo = (base: string, key: string, path: string) => { const [k, s] = key.split(':'); return get(`${base}/wp-json/wc/v3/${path}`, { Authorization: `Basic ${Buffer.from(`${k}:${s}`).toString('base64')}` }); };

export async function verifyStore(kind: string, base: string, key: string) {
  if (!/^https:\/\//.test(base) && process.env.OUTBOUND_ALLOW_LOCAL !== '1') throw badRequest('Use the store\'s https:// address.');
  if (kind === 'shopify') { const r = await shopify(base, key, '{ shop { name } }'); if (!r?.data?.shop) throw badRequest(r?.errors?.[0]?.message ?? 'This does not look like a Shopify store.'); }
  else { const r = await woo(base, key, 'products?per_page=1'); if (!Array.isArray(r)) throw badRequest('This does not look like a WooCommerce store.'); }
}

const PRODUCTS = `query($after: String) { products(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { id title description status onlineStoreUrl featuredImage { url }
  variants(first: 50) { nodes { id sku title price inventoryQuantity } } } } }`;
export async function fetchStoreProducts(kind: string, base: string, key: string): Promise<StoreProduct[]> {
  const out: StoreProduct[] = [];
  if (kind === 'shopify') {
    let after: string | null = null;
    for (let page = 0; page < 40; page++) {
      const r = await shopify(base, key, PRODUCTS, { after }); const p = r?.data?.products;
      if (!p) throw badRequest(r?.errors?.[0]?.message ?? 'Shopify did not return products.');
      for (const n of p.nodes ?? []) for (const v of n.variants?.nodes ?? []) {
        const vid = String(v.id).split('/').pop()!; const many = (n.variants?.nodes ?? []).length > 1;
        out.push({ sku: String(v.sku || `shopify-${vid}`).slice(0, 64), name: `${n.title}${many && v.title && v.title !== 'Default Title' ? ` — ${v.title}` : ''}`.slice(0, 200), description: strip(n.description), price: Number(v.price), stock: v.inventoryQuantity == null ? null : Math.max(0, Number(v.inventoryQuantity)), image_url: n.featuredImage?.url ?? null, url: n.onlineStoreUrl ?? null, active: n.status === 'ACTIVE', external_id: vid });
      }
      if (!p.pageInfo?.hasNextPage) break; after = p.pageInfo.endCursor;
    }
  } else {
    for (let page = 1; page <= 40; page++) {
      const r = await woo(base, key, `products?per_page=100&page=${page}`); if (!Array.isArray(r) || !r.length) break;
      for (const n of r) out.push({ sku: String(n.sku || `woo-${n.id}`).slice(0, 64), name: String(n.name).slice(0, 200), description: strip(n.short_description || n.description), price: Number(n.price || 0), stock: n.manage_stock ? Math.max(0, Number(n.stock_quantity ?? 0)) : null, image_url: n.images?.[0]?.src ?? null, url: n.permalink ?? null, active: n.status === 'publish' && n.purchasable !== false, external_id: String(n.id) });
      if (r.length < 100) break;
    }
  }
  return out.filter((p) => p.price >= 1 && /^[A-Za-z0-9._-]+$/.test(p.sku));
}

/** The order in a store's order webhook (Shopify orders/create|updated|paid, WooCommerce order.created|updated). */
export function storeOrder(kind: string, b: any): StoreOrder | null {
  if (!b || typeof b !== 'object' || b.id == null || !Array.isArray(b.line_items)) return null;
  const items = b.line_items.map((l: any) => ({ product_id: '', sku: String(l.sku || `${kind}-${l.product_id ?? l.id}`).slice(0, 64), name: String(l.title ?? l.name ?? 'Item').slice(0, 200), price: Number(l.price ?? 0).toFixed(2), qty: Math.max(1, Number(l.quantity) || 1) }));
  if (kind === 'shopify') {
    const a = b.shipping_address ?? b.billing_address ?? null; const c = b.customer ?? {};
    return { external_id: String(b.id), external_ref: String(b.name ?? b.order_number ?? b.id), phone: b.phone || a?.phone || c.phone || null, name: [c.first_name, c.last_name].filter(Boolean).join(' ') || a?.name || null, items, total: Number(b.total_price ?? 0), currency: String(b.currency ?? 'INR').slice(0, 3),
      paid: b.financial_status === 'paid', cancelled: !!b.cancelled_at, address: a ? [a.address1, a.address2, a.city, a.province, a.zip].filter(Boolean).join(', ').slice(0, 500) : null };
  }
  const a = b.shipping?.address_1 ? b.shipping : b.billing ?? {};
  return { external_id: String(b.id), external_ref: String(b.number ?? b.id), phone: b.billing?.phone || b.shipping?.phone || null, name: [b.billing?.first_name, b.billing?.last_name].filter(Boolean).join(' ') || null, items, total: Number(b.total ?? 0), currency: String(b.currency ?? 'INR').slice(0, 3),
    paid: !!b.date_paid || ['processing', 'completed'].includes(b.status), cancelled: ['cancelled', 'failed', 'refunded'].includes(b.status), address: [a.address_1, a.address_2, a.city, a.state, a.postcode].filter(Boolean).join(', ').slice(0, 500) || null };
}
