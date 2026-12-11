import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { env } from '../config/env.js';

/**
 * Phase 41: calls that bots and workflows make to other systems (API request / webhook steps). The address is user-entered, so:
 * https only; the host must not resolve to a private, loopback, link-local or metadata address (no reaching inside the server's network);
 * no redirects followed; the address is checked again at connect time; 10 second timeout; at most 256 KB of answer read. Tests may allow local addresses (OUTBOUND_ALLOW_LOCAL in test only).
 */
export class OutboundError extends Error { constructor(public code: string, message: string, public retriable = false) { super(message); } }

/**
 * Addresses a user-entered URL must never reach. Node's BlockList also matches IPv4 addresses written in IPv6 form
 * (::ffff:127.0.0.1, ::ffff:7f00:1), which a prefix check on the text misses.
 */
const BLOCKED = (() => {
  const b = new net.BlockList();
  for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
    ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) b.addSubnet(a, n, 'ipv4');
  for (const [a, n] of [['::', 128], ['::1', 128], ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16],
    ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]] as const) b.addSubnet(a, n, 'ipv6');
  return b;
})();
export function privateIp(ip: string): boolean {
  const fam = net.isIP(ip);
  if (!fam) return true;                                   // not an address at all: refuse rather than guess
  return BLOCKED.check(ip, fam === 4 ? 'ipv4' : 'ipv6');
}
const allowLocal = () => env.NODE_ENV === 'test' && process.env.OUTBOUND_ALLOW_LOCAL === '1';

export async function checkUrl(raw: string): Promise<URL> {
  let u: URL; try { u = new URL(raw); } catch { throw new OutboundError('BAD_URL', 'That is not a valid address.'); }
  if (u.username || u.password) throw new OutboundError('BAD_URL', 'Put credentials in a header, not in the address.');
  if (u.protocol !== 'https:' && !(allowLocal() && u.protocol === 'http:')) throw new OutboundError('BAD_URL', 'Only https:// addresses can be called.');
  if (allowLocal()) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)\.?$/i.test(host)) throw new OutboundError('BLOCKED', 'That address is inside a private network.');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((x) => x.address);
  if (!ips.length) throw new OutboundError('DNS', `Could not find ${host}.`, true);
  if (ips.some(privateIp)) throw new OutboundError('BLOCKED', 'That address is inside a private network.');
  return u;
}

/**
 * The address is checked again when the connection is made, on the address actually used: a name that answers with a public address for
 * checkUrl and a private one a moment later (DNS rebinding) is refused.
 */
const guardedLookup: net.LookupFunction = (hostname, options, cb) => {
  dns.lookup(hostname, { ...(options as object), all: true }).then((list) => {
    const bad = list.find((x) => privateIp(x.address));
    if (bad) return cb(Object.assign(new Error('That address is inside a private network.'), { code: 'RK_BLOCKED' }), '', 0);
    if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, l: typeof list) => void)(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  }, (e) => cb(e, '', 0));
};

export interface OutboundResult { status: number; ok: boolean; text: string; json: unknown; ms: number }
export async function callOut(url: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<OutboundResult> {
  const u = await checkUrl(url); const t0 = Date.now();
  const mod = u.protocol === 'https:' ? https : http;
  let timer: NodeJS.Timeout | undefined;
  const { status, buf } = await new Promise<{ status: number; buf: Buffer }>((resolve, reject) => {
    const r = mod.request(u, { method: init.method, headers: { 'User-Agent': 'Robokalam-Engage/1.0', ...init.headers }, lookup: allowLocal() ? undefined : guardedLookup, timeout: 10_000 }, (res) => {
      const chunks: Buffer[] = []; let size = 0;
      res.on('data', (c: Buffer) => { if (size >= LIMIT) return; size += c.length; chunks.push(c); if (size >= LIMIT) res.destroy(); });
      const done = () => resolve({ status: res.statusCode ?? 0, buf: Buffer.concat(chunks).subarray(0, LIMIT) });
      res.on('end', done); res.on('close', done); res.on('error', done);
    });
    const tooSlow = () => r.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    r.on('timeout', tooSlow); timer = setTimeout(tooSlow, 10_000);       // 10 seconds in total, not only between packets
    r.on('error', reject);
    if (init.body != null) r.write(init.body);
    r.end();
  }).finally(() => clearTimeout(timer)).catch((e: any) => {
    if (e?.code === 'RK_BLOCKED') throw new OutboundError('BLOCKED', 'That address is inside a private network.');
    throw new OutboundError(e?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', e?.name === 'TimeoutError' ? 'The other system did not answer within 10 seconds.' : 'Could not reach the other system.', true);
  });
  const text = buf.toString('utf8'); let json: unknown = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status, ok: status >= 200 && status < 300, text, json, ms: Date.now() - t0 };
}
const LIMIT = 256 * 1024;
/** a.b.0.c from a JSON answer. */
export function pick(o: unknown, path: string): unknown {
  return path.split('.').filter(Boolean).reduce<unknown>((v, k) => (v == null ? undefined : Array.isArray(v) && /^\d+$/.test(k) ? v[Number(k)] : typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);
}
