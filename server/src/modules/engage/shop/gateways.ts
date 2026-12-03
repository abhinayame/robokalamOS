import crypto from 'node:crypto';
import { env } from '../../../config/env.js';
import { logger } from '../../../lib/logger.js';
import { getPaymentProvider, isConfigured as serverRazorpay } from '../../fees/razorpay.js';

/**
 * Phase 43: payment links for orders. An organization uses its own Razorpay or Cashfree account (keys encrypted in pay_gateways), or
 * the server's Razorpay account. A link is a hosted payment page: no card data touches our pages. Payment is recorded only from the
 * provider's signed webhook or from asking its API; creating a link never marks anything paid.
 */
export interface LinkIn { ref: string; amountPaise: number; description: string; expiresAt: Date; customer: { name: string; phone?: string | null } }
export type LinkOut = { ok: true; id: string; url: string } | { ok: false; message: string };
export interface LinkState { paid: boolean; status: string; amountPaise: number; paymentId: string | null }
export interface Gateway { name: 'razorpay' | 'cashfree' | 'server'; create(i: LinkIn): Promise<LinkOut>; get(id: string): Promise<LinkState | null>; cancel(id: string): Promise<void> }

const scrub = (s: string, secrets: string[]) => secrets.filter(Boolean).reduce((t, k) => t.split(k).join('[redacted]'), s).slice(0, 300);
async function call(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const text = await res.text().catch(() => ''); let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, ok: res.ok, json, text };
}

export function razorpay(keyId: string, secret: string): Gateway {
  const auth = `Basic ${Buffer.from(`${keyId}:${secret}`).toString('base64')}`; const base = env.RAZORPAY_BASE_URL;
  return {
    name: 'razorpay',
    async create(i) {
      try {
        const r = await call(new URL('/v1/payment_links', base).toString(), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth }, body: JSON.stringify({
          amount: i.amountPaise, currency: 'INR', accept_partial: false, reference_id: i.ref.slice(0, 40), description: i.description.slice(0, 2000), expire_by: Math.floor(i.expiresAt.getTime() / 1000),
          customer: Object.fromEntries(Object.entries({ name: i.customer.name.slice(0, 100), contact: i.customer.phone ?? undefined }).filter(([, v]) => v)), notify: { sms: false, email: false }, reminder_enable: false }) });
        if (r.ok && r.json?.id && r.json?.short_url) return { ok: true, id: String(r.json.id), url: String(r.json.short_url) };
        return { ok: false, message: scrub(String(r.json?.error?.description ?? `Razorpay answered ${r.status}`), [secret]) };
      } catch { return { ok: false, message: 'Could not reach Razorpay.' }; }
    },
    async get(id) {
      try {
        const r = await call(new URL(`/v1/payment_links/${encodeURIComponent(id)}`, base).toString(), { headers: { Authorization: auth } });
        if (!r.ok) return null;
        const pay = (Array.isArray(r.json?.payments) ? r.json.payments : []).find((p: any) => p.status === 'captured');
        return { paid: r.json?.status === 'paid', status: String(r.json?.status ?? ''), amountPaise: Number(r.json?.amount_paid ?? 0), paymentId: pay ? String(pay.payment_id ?? pay.id) : null };
      } catch { return null; }
    },
    async cancel(id) { try { await call(new URL(`/v1/payment_links/${encodeURIComponent(id)}/cancel`, base).toString(), { method: 'POST', headers: { Authorization: auth } }); } catch (e) { logger.warn({ err: e }, 'could not cancel a Razorpay link'); } },
  };
}

export function cashfree(clientId: string, secret: string, sandbox: boolean): Gateway {
  const base = sandbox ? env.CASHFREE_SANDBOX_URL : env.CASHFREE_BASE_URL;
  const h = { 'Content-Type': 'application/json', 'x-client-id': clientId, 'x-client-secret': secret, 'x-api-version': '2023-08-01' };
  return {
    name: 'cashfree',
    async create(i) {
      const phone = (i.customer.phone ?? '').replace(/\D/g, '').slice(-10);
      try {
        const r = await call(`${base}/links`, { method: 'POST', headers: h, body: JSON.stringify({
          link_id: i.ref.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 45), link_amount: i.amountPaise / 100, link_currency: 'INR', link_purpose: i.description.slice(0, 500),
          customer_details: { customer_phone: phone || '9999999999', customer_name: i.customer.name.slice(0, 100) }, link_expiry_time: i.expiresAt.toISOString(), link_notify: { send_sms: false, send_email: false } }) });
        if (r.ok && r.json?.link_id && r.json?.link_url) return { ok: true, id: String(r.json.link_id), url: String(r.json.link_url) };
        return { ok: false, message: scrub(String(r.json?.message ?? `Cashfree answered ${r.status}`), [secret]) };
      } catch { return { ok: false, message: 'Could not reach Cashfree.' }; }
    },
    async get(id) {
      try {
        const r = await call(`${base}/links/${encodeURIComponent(id)}`, { headers: h });
        if (!r.ok) return null;
        return { paid: r.json?.link_status === 'PAID', status: String(r.json?.link_status ?? '').toLowerCase(), amountPaise: Math.round(Number(r.json?.link_amount_paid ?? 0) * 100), paymentId: null };
      } catch { return null; }
    },
    async cancel(id) { try { await call(`${base}/links/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: h }); } catch (e) { logger.warn({ err: e }, 'could not cancel a Cashfree link'); } },
  };
}

/** The server's own Razorpay account (fees/razorpay.ts), for organizations that have not connected one. */
export function serverGateway(): Gateway | null {
  if (!serverRazorpay()) return null;
  const p = getPaymentProvider();
  return {
    name: 'server',
    async create(i) { const r = await p.createLink({ amountPaise: i.amountPaise, referenceId: i.ref, description: i.description, expiresAt: i.expiresAt, customer: { name: i.customer.name, contact: i.customer.phone } }); return r.ok ? { ok: true, id: r.id, url: r.shortUrl } : { ok: false, message: r.message }; },
    async get(id) { const s = await p.getLink?.(id); if (!s) return null; const pay = s.payments.find((x) => x.status === 'captured'); return { paid: s.status === 'paid', status: s.status, amountPaise: s.payments.filter((x) => x.status === 'captured').reduce((t, x) => t + x.amount, 0), paymentId: pay?.id ?? null }; },
    async cancel(id) { await p.cancelLink(id); },
  };
}

/** Razorpay: hex HMAC-SHA256 of the raw body with the webhook secret. */
export function razorpaySigned(raw: Buffer | undefined, sig: string | undefined, secret: string | null) {
  if (!raw || !sig || !secret) return false;
  const want = crypto.createHmac('sha256', secret).update(raw).digest('hex'); const got = sig.trim().toLowerCase();
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
/** Cashfree: base64 HMAC-SHA256 of timestamp + raw body with the client secret. */
export function cashfreeSigned(raw: Buffer | undefined, sig: string | undefined, ts: string | undefined, secret: string | null) {
  if (!raw || !sig || !ts || !secret) return false;
  const want = crypto.createHmac('sha256', secret).update(ts + raw.toString('utf8')).digest('base64');
  return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
/** Shopify and WooCommerce: base64 HMAC-SHA256 of the raw body with the webhook secret. */
export function storeSigned(raw: Buffer | undefined, sig: string | undefined, secret: string | null) {
  if (!raw || !sig || !secret) return false;
  const want = crypto.createHmac('sha256', secret).update(raw).digest('base64');
  return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
