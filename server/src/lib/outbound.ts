import dns from 'node:dns/promises';
import net from 'node:net';
import { env } from '../config/env.js';

/**
 * Phase 41: calls that bots and workflows make to other systems (API request / webhook steps). The address is user-entered, so:
 * https only; the host must not resolve to a private, loopback, link-local or metadata address (no reaching inside the server's network);
 * no redirects followed; 10 second timeout; at most 256 KB of answer read. Tests may allow local addresses (OUTBOUND_ALLOW_LOCAL in test only).
 */
export class OutboundError extends Error { constructor(public code: string, message: string, public retriable = false) { super(message); } }

function privateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}
const allowLocal = () => env.NODE_ENV === 'test' && process.env.OUTBOUND_ALLOW_LOCAL === '1';

export async function checkUrl(raw: string): Promise<URL> {
  let u: URL; try { u = new URL(raw); } catch { throw new OutboundError('BAD_URL', 'That is not a valid address.'); }
  if (u.username || u.password) throw new OutboundError('BAD_URL', 'Put credentials in a header, not in the address.');
  if (u.protocol !== 'https:' && !(allowLocal() && u.protocol === 'http:')) throw new OutboundError('BAD_URL', 'Only https:// addresses can be called.');
  if (allowLocal()) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new OutboundError('BLOCKED', 'That address is inside a private network.');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((x) => x.address);
  if (!ips.length) throw new OutboundError('DNS', `Could not find ${host}.`, true);
  if (ips.some(privateIp)) throw new OutboundError('BLOCKED', 'That address is inside a private network.');
  return u;
}

export interface OutboundResult { status: number; ok: boolean; text: string; json: unknown; ms: number }
export async function callOut(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<OutboundResult> {
  const u = await checkUrl(url); const t0 = Date.now();
  let res: Response;
  try { res = await fetch(u, { method: init.method, headers: { 'User-Agent': 'Robokalam-Engage/1.0', ...init.headers }, body: init.body, redirect: 'manual', signal: AbortSignal.timeout(10_000) }); }
  catch (e: any) { throw new OutboundError(e?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', e?.name === 'TimeoutError' ? 'The other system did not answer within 10 seconds.' : 'Could not reach the other system.', true); }
  const reader = res.body?.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  if (reader) for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 256 * 1024) { await reader.cancel(); break; } chunks.push(value); }
  const text = Buffer.concat(chunks).toString('utf8'); let json: unknown = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, text, json, ms: Date.now() - t0 };
}
/** a.b.0.c from a JSON answer. */
export function pick(o: unknown, path: string): unknown {
  return path.split('.').filter(Boolean).reduce<unknown>((v, k) => (v == null ? undefined : Array.isArray(v) && /^\d+$/.test(k) ? v[Number(k)] : typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);
}
