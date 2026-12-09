import { createHash, createHmac } from 'node:crypto';
import { env } from '../config/env.js';

/**
 * Phase 46: a small S3-compatible object store client (Cloudflare R2, AWS S3, Backblaze B2, Wasabi, MinIO…), signed with AWS Signature
 * Version 4 using node:crypto only. It is used only on the server; the keys never reach the browser. Browsers get short-lived pre-signed
 * links for one object at a time.
 */
export interface StoreConfig { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string; pathStyle: boolean }

/** The endpoint: STORAGE_S3_ENDPOINT, or the Cloudflare R2 endpoint built from STORAGE_R2_ACCOUNT_ID. */
export function storeEndpoint(): string | null {
  const e = env as any;
  if (e.STORAGE_S3_ENDPOINT) return String(e.STORAGE_S3_ENDPOINT);
  if (e.STORAGE_R2_ACCOUNT_ID) return `https://${e.STORAGE_R2_ACCOUNT_ID}${e.STORAGE_R2_JURISDICTION && e.STORAGE_R2_JURISDICTION !== 'default' ? `.${e.STORAGE_R2_JURISDICTION}` : ''}.r2.cloudflarestorage.com`;
  return null;
}

export function storeConfig(): StoreConfig | null {
  const e = env as any; const ep = storeEndpoint();
  if (!ep || !e.STORAGE_S3_BUCKET || !e.STORAGE_S3_ACCESS_KEY_ID || !e.STORAGE_S3_SECRET_ACCESS_KEY) return null;
  // Cloudflare's dashboard shows the S3 API address with the bucket name on the end (https://<id>.r2.cloudflarestorage.com/<bucket>).
  // Pasting that is a common mistake, so the bucket name (and any trailing slash) is taken off; the bucket comes from STORAGE_S3_BUCKET.
  let endpoint = ep.trim().replace(/\/+$/, '');
  if (endpoint.toLowerCase().endsWith(`/${String(e.STORAGE_S3_BUCKET).toLowerCase()}`)) endpoint = endpoint.slice(0, -(String(e.STORAGE_S3_BUCKET).length + 1));
  return { endpoint, bucket: e.STORAGE_S3_BUCKET, region: e.STORAGE_S3_REGION || 'auto',
    accessKeyId: e.STORAGE_S3_ACCESS_KEY_ID, secretAccessKey: e.STORAGE_S3_SECRET_ACCESS_KEY, pathStyle: e.STORAGE_S3_PATH_STYLE !== 'false' };
}
/** Which service the bucket is on, for the health page. */
export function storeProvider(): string | null {
  const c = storeConfig(); if (!c) return null;
  const h = new URL(c.endpoint).host;
  return h.endsWith('.r2.cloudflarestorage.com') ? 'Cloudflare R2' : h.endsWith('.amazonaws.com') ? 'AWS S3' : h.includes('backblazeb2') ? 'Backblaze B2' : h.includes('wasabisys') ? 'Wasabi' : h;
}
export const storeOn = () => !!storeConfig();

const sha256hex = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const hmac = (k: Buffer | string, s: string) => createHmac('sha256', k).update(s, 'utf8').digest();
/** RFC 3986 encoding as S3 expects; `/` is kept in object keys. */
export const uriEncode = (s: string, keepSlash = false) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(keepSlash ? /%2F/g : /$^/, '/');
export const amzDate = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

function signingKey(secret: string, day: string, region: string) {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 's3'), 'aws4_request');
}

/**
 * The core of Signature Version 4. `headers` must already hold every header to sign (host included), lowercase names.
 * Returns the signature and the pieces the caller needs for the Authorization header or the query string.
 */
export function sign(o: { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; payloadHash: string; date: Date; region: string; accessKeyId: string; secretAccessKey: string }) {
  const day = amzDate(o.date).slice(0, 8); const scope = `${day}/${o.region}/s3/aws4_request`;
  const names = Object.keys(o.headers).map((h) => h.toLowerCase()).sort();
  const canonicalHeaders = names.map((h) => `${h}:${String(o.headers[h]).trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalQuery = Object.keys(o.query).sort().map((k) => `${uriEncode(k)}=${uriEncode(o.query[k])}`).join('&');
  const canonical = [o.method, o.path, canonicalQuery, canonicalHeaders, signedHeaders, o.payloadHash].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate(o.date), scope, sha256hex(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(o.secretAccessKey, day, o.region)).update(toSign, 'utf8').digest('hex');
  return { signature, scope, signedHeaders, canonicalQuery };
}

function target(c: StoreConfig, key: string) {
  const u = new URL(c.endpoint);
  const encKey = uriEncode(key, true);
  if (c.pathStyle) return { host: u.host, path: `${u.pathname.replace(/\/$/, '')}/${c.bucket}/${encKey}`, base: `${u.protocol}//${u.host}` };
  return { host: `${c.bucket}.${u.host}`, path: `${u.pathname.replace(/\/$/, '')}/${encKey}`, base: `${u.protocol}//${c.bucket}.${u.host}` };
}

async function call(method: 'GET' | 'PUT' | 'DELETE' | 'HEAD', key: string, body?: Buffer, extra: Record<string, string> = {}, unsigned: Record<string, string> = {}) {
  const c = storeConfig(); if (!c) throw new Error('Object storage is not configured.');
  const t = target(c, key); const date = new Date();
  const payloadHash = body ? sha256hex(body) : sha256hex('');
  const headers: Record<string, string> = { host: t.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate(date), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k.toLowerCase(), v])) };
  const s = sign({ method, path: t.path, query: {}, headers, payloadHash, date, region: c.region, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey });
  const { host: _h, ...send } = headers;
  const res = await fetch(`${t.base}${t.path}`, { method, body: body ? new Uint8Array(body) : undefined, signal: AbortSignal.timeout(method === 'PUT' || method === 'GET' ? 120_000 : 20_000),
    headers: { ...unsigned, ...send, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${s.scope}, SignedHeaders=${s.signedHeaders}, Signature=${s.signature}` } });
  return res;
}

const fail = async (what: string, r: Response) => { const t = (await r.text().catch(() => '')).slice(0, 300).replace(/<[^>]+>/g, ' ').trim(); return new Error(`Storage ${what} failed (${r.status}) ${t}`); };

export async function putObject(key: string, body: Buffer, contentType: string): Promise<void> {
  const r = await call('PUT', key, body, { 'content-type': contentType });
  if (!r.ok) throw await fail('upload', r);
}
export async function getObject(key: string, range?: string): Promise<Buffer> {
  const r = await call('GET', key, undefined, range ? { range } : {});
  if (!r.ok) throw await fail('download', r);
  return Buffer.from(await r.arrayBuffer());
}
/**
 * Size and type of an object, or null when it is not there. Asks for the reply uncompressed (not signed, so nothing on the way can
 * break the signature); if the size is still missing (Cloudflare can drop Content-Length when it compresses a reply), it reads the
 * total from a one-byte ranged read instead.
 */
export async function headObject(key: string): Promise<{ size: number; type: string | null } | null> {
  const r = await call('HEAD', key, undefined, {}, { 'accept-encoding': 'identity' });
  if (r.status === 404) return null;
  if (!r.ok) throw await fail('check', r);
  const type = r.headers.get('content-type'); const cl = r.headers.get('content-length');
  if (cl !== null && /^\d+$/.test(cl)) return { size: Number(cl), type };
  const g = await call('GET', key, undefined, { range: 'bytes=0-0' }, { 'accept-encoding': 'identity' });
  await g.arrayBuffer().catch(() => null);
  if (g.status === 404) return null;
  if (g.status === 416) return { size: 0, type };                                       // empty object: no byte 0 to read
  const total = /\/(\d+)\s*$/.exec(g.headers.get('content-range') ?? '');
  if (g.status === 206 && total) return { size: Number(total[1]), type };
  if (g.ok) { const len = g.headers.get('content-length'); if (len !== null && /^\d+$/.test(len)) return { size: Number(len), type }; }
  throw new Error(`Storage check failed: the bucket did not say how big ${key} is (HEAD ${r.status}, ranged read ${g.status}).`);
}
export async function deleteObject(key: string): Promise<void> {
  const r = await call('DELETE', key);
  if (!r.ok && r.status !== 404) throw await fail('delete', r);
}

/** A link a browser can use once, for a few minutes, to read (GET) or upload (PUT) exactly one object. */
export function presign(method: 'GET' | 'PUT', key: string, seconds: number, o: { contentType?: string; disposition?: string } = {}, date = new Date()): string {
  const c = storeConfig(); if (!c) throw new Error('Object storage is not configured.');
  const t = target(c, key); const day = amzDate(date).slice(0, 8);
  const query: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${c.accessKeyId}/${day}/${c.region}/s3/aws4_request`, 'X-Amz-Date': amzDate(date),
    'X-Amz-Expires': String(Math.max(1, Math.min(seconds, 7 * 86400))), 'X-Amz-SignedHeaders': o.contentType && method === 'PUT' ? 'content-type;host' : 'host',
  };
  if (method === 'GET' && o.disposition) query['response-content-disposition'] = o.disposition;
  if (method === 'GET' && o.contentType) query['response-content-type'] = o.contentType;
  const headers: Record<string, string> = { host: t.host, ...(o.contentType && method === 'PUT' ? { 'content-type': o.contentType } : {}) };
  const s = sign({ method, path: t.path, query, headers, payloadHash: 'UNSIGNED-PAYLOAD', date, region: c.region, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey });
  return `${t.base}${t.path}?${s.canonicalQuery}&X-Amz-Signature=${s.signature}`;
}

/** Object key for a stored file: per organization, never guessable from outside (the id is a random UUID). */
export const objectKey = (orgId: string, table: 'files' | 'wa_media', id: string) => `${orgId}/${table}/${id}`;
