import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

/**
 * Razorpay Payment Links, backend only. A payment link is a hosted page: the learner pays on Razorpay's site, so no card data or
 * API key ever touches our pages. The key secret is read from the environment, sent only to Razorpay, and never logged or returned.
 */
export interface LinkInput { amountPaise: number; referenceId: string; description: string; expiresAt: Date; customer: { name: string; contact?: string | null; email?: string | null }; callbackUrl?: string | null }
export type LinkResult = { ok: true; id: string; shortUrl: string } | { ok: false; retriable: boolean; code: string; message: string };
export interface LinkStatus { status: string; payments: { id: string; amount: number; method: string | null; status: string }[] }
/** Fee autopay (UPI AutoPay / card or bank e-mandate): a plan with a fixed amount per period and a subscription the parent approves once. */
export interface SubInput { amountPaise: number; period: 'weekly' | 'monthly' | 'yearly'; totalCount: number; name: string; notes: Record<string, string>; startAt?: Date | null }
export type SubResult = { ok: true; planId: string; id: string; shortUrl: string } | { ok: false; retriable: boolean; code: string; message: string };
export interface PaymentProvider { createSubscription?(i: SubInput): Promise<SubResult>; cancelSubscription?(id: string): Promise<boolean>; createLink(i: LinkInput): Promise<LinkResult>; cancelLink(id: string): Promise<void>; /** Optional: look a link up (used to catch payments whose webhook never arrived). */ getLink?(id: string): Promise<LinkStatus | null> }

export const isConfigured = () => !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
export const isWebhookConfigured = () => !!env.RAZORPAY_WEBHOOK_SECRET;

const redact = (s: string) => ([env.RAZORPAY_KEY_SECRET, env.RAZORPAY_KEY_ID] as (string | undefined)[]).reduce<string>((t, k) => (k ? t.split(k).join('[redacted]') : t), s).slice(0, 300);
const auth = () => `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64')}`;

class RazorpayProvider implements PaymentProvider {
  async createLink(i: LinkInput): Promise<LinkResult> {
    if (!isConfigured()) return { ok: false, retriable: false, code: 'NOT_CONFIGURED', message: 'Online payments are not configured.' };
    const body: Record<string, unknown> = {
      amount: i.amountPaise, currency: 'INR', accept_partial: false, reference_id: i.referenceId.slice(0, 40), description: i.description.slice(0, 2000),
      expire_by: Math.floor(i.expiresAt.getTime() / 1000), customer: Object.fromEntries(Object.entries({ name: i.customer.name.slice(0, 100), contact: i.customer.contact ?? undefined, email: i.customer.email ?? undefined }).filter(([, v]) => v)),
      notify: { sms: false, email: false }, reminder_enable: false,
    };
    if (i.callbackUrl) { body.callback_url = i.callbackUrl; body.callback_method = 'get'; }
    let res: Response;
    try {
      res = await fetch(new URL('/v1/payment_links', env.RAZORPAY_BASE_URL), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth() }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    } catch (e: any) { return { ok: false, retriable: true, code: e?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', message: redact(String(e?.message ?? 'Network error')) }; }
    const text = await res.text().catch(() => ''); let j: any = null; try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (res.ok && j?.id && j?.short_url) return { ok: true, id: String(j.id), shortUrl: String(j.short_url) };
    logger.warn({ status: res.status }, 'Razorpay rejected a payment link');
    return { ok: false, retriable: res.status === 429 || res.status >= 500, code: `HTTP_${res.status}`, message: redact(String(j?.error?.description ?? j?.message ?? text ?? `HTTP ${res.status}`)) };
  }
  async getLink(id: string): Promise<LinkStatus | null> {
    if (!isConfigured()) return null;
    try {
      const res = await fetch(new URL(`/v1/payment_links/${encodeURIComponent(id)}`, env.RAZORPAY_BASE_URL), { headers: { Authorization: auth() }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return null;
      const j: any = await res.json();
      return { status: String(j?.status ?? ''), payments: (Array.isArray(j?.payments) ? j.payments : []).map((p: any) => ({ id: String(p.payment_id ?? p.id ?? ''), amount: Number(p.amount) || 0, method: p.method ? String(p.method) : null, status: String(p.status ?? '') })) };
    } catch (e) { logger.warn({ err: e }, 'could not look up a Razorpay payment link'); return null; }
  }
  private async call(method: 'POST' | 'GET', path: string, body?: unknown): Promise<{ ok: boolean; status: number; j: any; text: string }> {
    try {
      const res = await fetch(new URL(path, env.RAZORPAY_BASE_URL), { method, headers: { 'Content-Type': 'application/json', Authorization: auth() }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
      const text = await res.text().catch(() => ''); let j: any = null; try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
      return { ok: res.ok, status: res.status, j, text };
    } catch (e: any) { return { ok: false, status: 0, j: null, text: String(e?.message ?? 'Network error') }; }
  }
  async createSubscription(i: SubInput): Promise<SubResult> {
    if (!isConfigured()) return { ok: false, retriable: false, code: 'NOT_CONFIGURED', message: 'Online payments are not configured.' };
    const fail = (r: { status: number; j: any; text: string }): SubResult => ({ ok: false, retriable: r.status === 0 || r.status === 429 || r.status >= 500, code: r.status ? `HTTP_${r.status}` : 'NETWORK', message: redact(String(r.j?.error?.description ?? r.text ?? 'Razorpay did not answer')) });
    const plan = await this.call('POST', '/v1/plans', { period: i.period, interval: 1, item: { name: i.name.slice(0, 100), amount: i.amountPaise, currency: 'INR' }, notes: i.notes });
    if (!plan.ok || !plan.j?.id) { logger.warn({ status: plan.status }, 'Razorpay rejected an autopay plan'); return fail(plan); }
    const sub = await this.call('POST', '/v1/subscriptions', { plan_id: plan.j.id, total_count: i.totalCount, quantity: 1, customer_notify: 0, notes: i.notes, ...(i.startAt ? { start_at: Math.floor(i.startAt.getTime() / 1000) } : {}) });
    if (!sub.ok || !sub.j?.id || !sub.j?.short_url) { logger.warn({ status: sub.status }, 'Razorpay rejected an autopay subscription'); return fail(sub); }
    return { ok: true, planId: String(plan.j.id), id: String(sub.j.id), shortUrl: String(sub.j.short_url) };
  }
  async cancelSubscription(id: string) {
    if (!isConfigured()) return false;
    const r = await this.call('POST', `/v1/subscriptions/${encodeURIComponent(id)}/cancel`, { cancel_at_cycle_end: 0 });
    if (!r.ok) logger.warn({ status: r.status }, 'could not cancel a Razorpay subscription');
    return r.ok;
  }
  async cancelLink(id: string) {
    if (!isConfigured()) return;
    try { await fetch(new URL(`/v1/payment_links/${encodeURIComponent(id)}/cancel`, env.RAZORPAY_BASE_URL), { method: 'POST', headers: { Authorization: auth() }, signal: AbortSignal.timeout(15_000) }); }
    catch (e) { logger.warn({ err: e }, 'could not cancel a Razorpay payment link'); }
  }
}

let provider: PaymentProvider = new RazorpayProvider();
export const getPaymentProvider = () => provider;
/** Tests inject a fake; production never calls this. */
export function setPaymentProvider(p: PaymentProvider | null) { provider = p ?? new RazorpayProvider(); }

/** Constant-time check of X-Razorpay-Signature (hex HMAC-SHA256 of the raw request body). */
export function verifySignature(raw: Buffer | undefined, header: string | undefined, secret = env.RAZORPAY_WEBHOOK_SECRET): boolean {
  if (!raw || !header || !secret) return false;
  const want = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const got = header.trim().toLowerCase();
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
