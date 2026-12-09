import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { env } from '../src/config/env.js';
import { exec, query, queryOne } from '../src/db/pool.js';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { authCacheStats } from '../src/lib/auth-cache.js';
import { runDunningOnce } from '../src/modules/billing/dunning.js';
import { schoolYear } from '../src/modules/learners/grades.js';
import { amzDate, presign as presignFor, sign, storeConfig, storeProvider } from '../src/lib/objstore.js';
import { storageCheck } from '../src/modules/system/storage-check.js';
import { moveToBucket, storageStatus, sweepBucket } from '../src/modules/system/storage-move.js';
import { app, buildWorld, client, ensureMigrated, login, mobile, newLearner, uniq, type World } from './helpers.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { coverage, syllabusAlerts } from '../src/modules/attendance/classlog.js';

/**
 * A stand-in S3 bucket. It keeps objects in memory and, like the real thing, rejects any request whose AWS Signature V4 does not match
 * what it recomputes from the request it actually received (method, path, query, signed headers, payload hash).
 */
const ACCESS = 'AKIDTESTSTORE0001'; const SECRET = 'test-secret-key-for-the-fake-bucket-0001';
const objects = new Map<string, { body: Buffer; type: string }>(); const seen: string[] = [];
let bucketUrl = ''; let server: http.Server; let corsAllow: string | null = null; let headNoLength = false;
function verify(req: http.IncomingMessage, body: Buffer): boolean {
  const u = new URL(req.url!, 'http://x'); const q: Record<string, string> = {}; u.searchParams.forEach((v, k) => { q[k] = v; });
  const path = u.pathname.split('/').map((s) => encodeURIComponent(decodeURIComponent(s)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
  if (q['X-Amz-Signature']) {                                                  // pre-signed link
    const given = q['X-Amz-Signature']; delete q['X-Amz-Signature'];
    const names = q['X-Amz-SignedHeaders'].split(';'); const headers = Object.fromEntries(names.map((h) => [h, String(req.headers[h])]));
    const d = q['X-Amz-Date']; const date = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +d.slice(9, 11), +d.slice(11, 13), +d.slice(13, 15)));
    if (Date.now() > date.getTime() + Number(q['X-Amz-Expires']) * 1000) return false;
    return sign({ method: req.method!, path, query: q, headers, payloadHash: 'UNSIGNED-PAYLOAD', date, region: 'auto', accessKeyId: ACCESS, secretAccessKey: SECRET }).signature === given;
  }
  const m = /Credential=([^/]+)\/[^,]+, SignedHeaders=([^,]+), Signature=([0-9a-f]+)/.exec(String(req.headers.authorization ?? '')); if (!m || m[1] !== ACCESS) return false;
  const headers = Object.fromEntries(m[2].split(';').map((h) => [h, String(req.headers[h])]));
  const hash = String(req.headers['x-amz-content-sha256']);
  if (hash !== createHash('sha256').update(body).digest('hex')) return false;
  const d = String(req.headers['x-amz-date']); const date = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +d.slice(9, 11), +d.slice(11, 13), +d.slice(13, 15)));
  return sign({ method: req.method!, path, query: q, headers, payloadHash: hash, date, region: 'auto', accessKeyId: ACCESS, secretAccessKey: SECRET }).signature === m[3];
}
const useBucket = (on: boolean) => Object.assign(env as any, on
  ? { STORAGE_S3_ENDPOINT: bucketUrl, STORAGE_S3_BUCKET: 'rk-test', STORAGE_S3_REGION: 'auto', STORAGE_S3_ACCESS_KEY_ID: ACCESS, STORAGE_S3_SECRET_ACCESS_KEY: SECRET, STORAGE_S3_PATH_STYLE: 'true' }
  : { STORAGE_S3_ENDPOINT: undefined, STORAGE_R2_ACCOUNT_ID: undefined, STORAGE_S3_BUCKET: undefined, STORAGE_S3_ACCESS_KEY_ID: undefined, STORAGE_S3_SECRET_ACCESS_KEY: undefined });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(2000, 7)]);
let w: World; let token = '';
const upload = (name: string, b: Buffer) => request(app).post(`/api/files?name=${name}`).set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/octet-stream').send(b);
const get = (id: string) => request(app).get(`/api/files/${id}?inline=1`).set('Authorization', `Bearer ${token}`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (x: Buffer) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });

beforeAll(async () => {
  await ensureMigrated();
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
      const body = Buffer.concat(chunks); const key = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
      seen.push(`${req.method} ${key}`);
      if (req.method === 'OPTIONS') {                                              // CORS preflight: not signed, answered from the bucket's CORS rule
        const o = String(req.headers.origin ?? '');
        if (corsAllow && o === corsAllow) { res.writeHead(200, { 'access-control-allow-origin': o, 'access-control-allow-methods': 'GET, PUT', 'access-control-allow-headers': 'content-type' }); return res.end(); }
        res.writeHead(403); return res.end();
      }
      if (!verify(req, body)) { res.writeHead(403); return res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); }
      const o = objects.get(key);
      if (req.method === 'PUT') { objects.set(key, { body, type: String(req.headers['content-type'] ?? '') }); res.writeHead(200); return res.end(); }
      if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
      if (!o) { res.writeHead(404); return res.end(); }
      if (req.method === 'HEAD') { res.writeHead(200, headNoLength ? { 'content-type': o.type, 'content-encoding': 'gzip' } : { 'content-length': o.body.length, 'content-type': o.type }); return res.end(); }
      const r = /bytes=(\d+)-(\d+)/.exec(String(req.headers.range ?? ''));
      const part = r ? o.body.subarray(+r[1], +r[2] + 1) : o.body;
      res.writeHead(r ? 206 : 200, { 'content-type': o.type, ...(r ? { 'content-range': `bytes ${r[1]}-${Math.min(+r[2], o.body.length - 1)}/${o.body.length}` } : {}) }); res.end(part);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  bucketUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  w = await buildWorld(); token = await login(w.adminEmail);
}, 60_000);
afterAll(async () => { useBucket(false); await new Promise((r) => server.close(r)); });

describe('Phase 46: file storage in an S3-compatible bucket', () => {
  it('signs requests exactly as AWS documents (Signature Version 4 test examples)', () => {
    const K = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1' }; const date = new Date(Date.UTC(2013, 4, 24));
    const e = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    expect(sign({ method: 'GET', path: '/test.txt', query: {}, headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': e, 'x-amz-date': amzDate(date) }, payloadHash: e, date, ...K }).signature)
      .toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    expect(sign({ method: 'GET', path: '/test.txt', query: { 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': 'AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request', 'X-Amz-Date': '20130524T000000Z', 'X-Amz-Expires': '86400', 'X-Amz-SignedHeaders': 'host' }, headers: { host: 'examplebucket.s3.amazonaws.com' }, payloadHash: 'UNSIGNED-PAYLOAD', date, ...K }).signature)
      .toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
  });

  it('without a bucket, files stay in the database exactly as before and videos are refused', async () => {
    useBucket(false);
    const up = await upload('robot.png', PNG); expect(up.status).toBe(201);
    const row = await queryOne(`SELECT storage, storage_key, LENGTH(data) AS n FROM files WHERE id = $1`, [up.body.data.id]);
    expect(row).toMatchObject({ storage: 'db', storage_key: null, n: PNG.length });
    expect(Buffer.compare((await get(up.body.data.id)).body, PNG)).toBe(0);
    expect((await w.admin.get('/api/files/allowed')).body.data.video.enabled).toBe(false);
    expect((await w.admin.post('/api/files/video', { name: 'run.mp4', size: 1000 })).body.error.code).toBe('STORAGE_OFF');
  });

  it('with a bucket, new uploads go there (signed), the database keeps only the key, and reading returns the same bytes', async () => {
    useBucket(true);
    const up = await upload('robot.png', PNG); expect(up.status).toBe(201);
    const row = await queryOne(`SELECT storage, storage_key, data FROM files WHERE id = $1`, [up.body.data.id]);
    expect(row.storage).toBe('s3'); expect(row.data).toBeNull(); expect(row.storage_key).toBe(`${w.orgId}/files/${up.body.data.id}`);
    expect(objects.get(`/rk-test/${row.storage_key}`)?.body.equals(PNG)).toBe(true);
    const r = await get(up.body.data.id); expect(r.status).toBe(200); expect(Buffer.compare(r.body, PNG)).toBe(0);
    expect(r.headers['content-security-policy']).toContain('sandbox');                     // same safe headers as before
  });

  it('a wrong key is refused by the bucket, and the upload fails instead of saving a broken file', async () => {
    useBucket(true); (env as any).STORAGE_S3_SECRET_ACCESS_KEY = 'not-the-right-secret-key-000000000';
    const before = Number((await queryOne(`SELECT COUNT(*) AS n FROM files WHERE org_id = $1`, [w.orgId])).n);
    const bad = await upload('robot.png', PNG); expect(bad.status).toBe(503); expect(bad.body.error.code).toBe('STORAGE_UNAVAILABLE');
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM files WHERE org_id = $1`, [w.orgId])).n)).toBe(before);
    useBucket(true);
  });

  it('moves files kept in the database to the bucket, checking each copy before clearing it; a damaged file is left alone', async () => {
    useBucket(false);
    const a = (await upload('a.png', PNG)).body.data.id; const b = (await upload('b.png', PNG)).body.data.id;
    await exec(`UPDATE files SET sha256 = 'deadbeef' WHERE id = $1`, [b]);                // its stored checksum no longer matches its bytes
    useBucket(true);
    expect((await moveToBucket({ dryRun: true })).would_move).toBeGreaterThanOrEqual(2);
    const r = await moveToBucket({ batch: 10 });
    expect(r.moved).toBeGreaterThanOrEqual(1); expect(r.failed).toBeGreaterThanOrEqual(1);
    expect(await queryOne(`SELECT storage, data FROM files WHERE id = $1`, [a])).toMatchObject({ storage: 's3', data: null });
    const kept = await queryOne(`SELECT storage, LENGTH(data) AS n FROM files WHERE id = $1`, [b]); expect(kept).toMatchObject({ storage: 'db', n: PNG.length });
    expect(Buffer.compare((await get(a)).body, PNG)).toBe(0);
    expect((await moveToBucket()).moved).toBe(0);                                              // running again moves nothing new
    expect((await storageStatus()).bucket_configured).toBe(true);
  });

  it('a video goes straight to the bucket through a short-lived link, is checked from its first bytes, and plays from a signed link', async () => {
    useBucket(true);
    expect((await w.admin.post('/api/files/video', { name: 'run.avi', size: 1000 })).status).toBe(400);
    expect((await w.admin.post('/api/files/video', { name: 'run.mp4', size: 999 * 1048576 })).status).toBe(400);
    // a renamed file that is not a video is rejected and removed
    const fake = (await w.admin.post('/api/files/video', { name: 'trick.mp4', size: PNG.length })).body.data;
    expect((await fetch(fake.upload_url, { method: 'PUT', headers: { 'content-type': fake.content_type }, body: new Uint8Array(PNG) })).status).toBe(200);
    expect((await w.admin.get(`/api/files/${fake.id}`)).status).toBe(404);                  // pending: nobody can open it yet
    expect((await w.admin.post(`/api/files/${fake.id}/complete`)).status).toBe(400);
    expect(await queryOne(`SELECT deleted_at IS NOT NULL AS gone FROM files WHERE id = $1`, [fake.id])).toMatchObject({ gone: 1 });
    // a real one
    const s = (await w.admin.post('/api/files/video', { name: 'line follower.mp4', size: MP4.length })).body.data;
    expect(s.upload_url).toContain('X-Amz-Signature=');
    expect((await fetch(s.upload_url.replace(/X-Amz-Signature=[0-9a-f]+/, 'X-Amz-Signature=00'), { method: 'PUT', headers: { 'content-type': s.content_type }, body: new Uint8Array(MP4) })).status).toBe(403);
    expect((await fetch(s.upload_url, { method: 'PUT', headers: { 'content-type': s.content_type }, body: new Uint8Array(MP4) })).status).toBe(200);
    const done = await w.admin.post(`/api/files/${s.id}/complete`); expect(done.status).toBe(200); expect(done.body.data).toMatchObject({ ready: true, size: MP4.length, mime: 'video/mp4' });
    const play = await w.admin.get(`/api/files/${s.id}?inline=1`); expect(play.status).toBe(302);
    const got = await fetch(play.headers.location); expect(got.status).toBe(200); expect(Buffer.from(await got.arrayBuffer()).equals(MP4)).toBe(true);
    expect(play.headers.location).toContain('response-content-disposition=inline');
    // another organization cannot open it
    const other = await buildWorld(); expect((await other.admin.get(`/api/files/${s.id}`)).status).toBe(404);
  });

  it('the daily clean-up removes bucket copies of long-deleted files but keeps an object another live file still uses', async () => {
    useBucket(true);
    const id = (await upload('old.png', PNG)).body.data.id; const key = `${w.orgId}/files/${id}`;
    await exec(`UPDATE files SET deleted_at = DATE_SUB(NOW(3), INTERVAL 40 DAY) WHERE id = $1`, [id]);
    const twin = (await upload('twin.png', PNG)).body.data.id; const twinKey = `${w.orgId}/files/${twin}`;
    const copy = uniq(); await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key) SELECT UUID(), org_id, uploader_user_id, '${copy}.png', mime_type, size_bytes, sha256, NULL, 's3', storage_key FROM files WHERE id = $1`, [twin]);
    await exec(`UPDATE files SET deleted_at = DATE_SUB(NOW(3), INTERVAL 40 DAY) WHERE id = $1`, [twin]);
    await sweepBucket();
    expect(objects.has(`/rk-test/${key}`)).toBe(false);
    expect(objects.has(`/rk-test/${twinKey}`)).toBe(true);
  });

  it('Cloudflare R2: builds the endpoint from the account ID and forgives a pasted bucket path', () => {
    const acct = '0123456789abcdef0123456789abcdef';
    Object.assign(env as any, { STORAGE_S3_ENDPOINT: undefined, STORAGE_R2_ACCOUNT_ID: acct, STORAGE_R2_JURISDICTION: 'default', STORAGE_S3_BUCKET: 'robokalam-files', STORAGE_S3_ACCESS_KEY_ID: ACCESS, STORAGE_S3_SECRET_ACCESS_KEY: SECRET });
    expect(storeConfig()?.endpoint).toBe(`https://${acct}.r2.cloudflarestorage.com`); expect(storeConfig()?.region).toBe('auto'); expect(storeProvider()).toBe('Cloudflare R2');
    (env as any).STORAGE_R2_JURISDICTION = 'eu'; expect(storeConfig()?.endpoint).toBe(`https://${acct}.eu.r2.cloudflarestorage.com`);
    // The dashboard shows the S3 API address with the bucket on the end; pasting it as the endpoint must still work.
    Object.assign(env as any, { STORAGE_R2_ACCOUNT_ID: undefined, STORAGE_R2_JURISDICTION: 'default', STORAGE_S3_ENDPOINT: `https://${acct}.r2.cloudflarestorage.com/robokalam-files/` });
    expect(storeConfig()?.endpoint).toBe(`https://${acct}.r2.cloudflarestorage.com`);
    const link = new URL((presignFor('GET', 'org/files/x', 60)));
    expect(link.host).toBe(`${acct}.r2.cloudflarestorage.com`); expect(link.pathname).toBe('/robokalam-files/org/files/x');
    expect(link.searchParams.get('X-Amz-Credential')).toContain('/auto/s3/aws4_request');
    useBucket(false); expect(storeConfig()).toBeNull();
  });

  it('storage check: passes end to end, reports a missing CORS rule and a wrong key, and leaves nothing behind', async () => {
    useBucket(true); const before = objects.size; (env as any).APP_URL = 'https://os.example.test';
    corsAllow = null;
    let r = await storageCheck();
    expect(r.steps.filter((x) => !x.ok).map((x) => x.step)).toEqual(['Uploads allowed from https://os.example.test (CORS)']);
    expect(r.ok).toBe(false); expect(objects.size).toBe(before);
    corsAllow = 'https://os.example.test';
    r = await storageCheck(); expect(r.ok).toBe(true); expect(r.steps).toHaveLength(7); expect(objects.size).toBe(before);
    expect(JSON.stringify(r)).not.toContain(SECRET); expect(JSON.stringify(r)).not.toContain(ACCESS);
    // Super admin only, over HTTP too.
    const sa = await client(w.superToken).post('/api/platform/storage/check').send({}); expect(sa.status).toBe(200); expect(sa.body.data.ok).toBe(true);
    expect((await request(app).post('/api/platform/storage/check').set('Authorization', `Bearer ${token}`).send({})).status).toBe(403);
    // Cloudflare can leave the size out of a compressed reply; the size then comes from a one-byte ranged read, and the check still passes.
    headNoLength = true; r = await storageCheck(); headNoLength = false;
    expect(r.ok).toBe(true); expect(objects.size).toBe(before);
    (env as any).STORAGE_S3_SECRET_ACCESS_KEY = 'not-the-right-secret-key-000000000';
    r = await storageCheck(); expect(r.ok).toBe(false); expect(r.steps[0].detail).toMatch(/access key or secret is wrong/);
    useBucket(false); r = await storageCheck(); expect(r.steps[0].step).toBe('Settings'); expect(r.ok).toBe(false);
    (env as any).APP_URL = undefined; corsAllow = null;
  });

  it('the Move button copies database files to the bucket from inside the app (super admin only), checked like the command', async () => {
    useBucket(false);
    const up = await upload('kept-in-db.png', PNG); expect(up.status).toBe(201); const id = up.body.data.id;
    expect((await queryOne(`SELECT storage FROM files WHERE id = $1`, [id])).storage).toBe('db');
    const sa = client(w.superToken);
    expect((await sa.post('/api/platform/storage/move').send({})).status).toBe(400);              // no bucket yet
    useBucket(true);
    expect((await request(app).post('/api/platform/storage/move').set('Authorization', `Bearer ${token}`).send({})).status).toBe(403);
    const r = await sa.post('/api/platform/storage/move').send({ max: 500 });
    expect(r.status).toBe(200); expect(r.body.data.moved).toBeGreaterThanOrEqual(1);
    // The file an earlier test damaged on purpose (its checksum does not match) stays in the database; nothing else is left.
    expect(r.body.data.left.files_in_database).toBe(r.body.data.failed);
    const row = await queryOne(`SELECT storage, data FROM files WHERE id = $1`, [id]); expect(row.storage).toBe('s3'); expect(row.data).toBeNull();
    const g = await get(id); expect(g.status).toBe(200); expect(Buffer.compare(g.body, PNG)).toBe(0);
    expect(await queryOne(`SELECT 1 FROM audit_logs WHERE action = 'storage.moved' ORDER BY created_at DESC LIMIT 1`)).toBeTruthy();
    useBucket(false);
  });
});

describe('Phase 46: school grade on every learner, moved up once a year', () => {
  const kid = async (name: string, grade?: number | null) => (await w.admin.post('/api/learners', { full_name: name, ...(grade === undefined ? {} : { grade }) })).body.data;
  const backdate = (ids: string[]) => exec(`UPDATE learners SET grade_as_of = DATE_SUB(CURRENT_DATE, INTERVAL 400 DAY), grade_source = 'staff' WHERE id IN (${ids.map((i) => `'${i}'`).join(',')})`);
  beforeAll(async () => { await exec(`UPDATE organizations SET school_year_month = MONTH(CURRENT_DATE) WHERE id = $1`, [w.orgId]); });

  it('works out the school year from the start month', () => {
    expect(schoolYear('2027-06-01', 6)).toEqual({ label: '2027-28', starts: '2027-06-01' });
    expect(schoolYear('2027-05-31', 6)).toEqual({ label: '2026-27', starts: '2026-06-01' });
    expect(schoolYear('2027-01-10', 1)).toEqual({ label: '2027-28', starts: '2027-01-01' });
  });

  it('keeps the grade on the learner, records when it was set and filters by it', async () => {
    expect((await w.admin.post('/api/learners', { full_name: 'Too High', grade: 14 })).status).toBe(400);
    const a = await kid(`Asha ${uniq()}`, 4);
    expect(a).toMatchObject({ grade: 4, grade_source: 'staff' });
    const row = await queryOne(`SELECT grade_as_of FROM learners WHERE id = $1`, [a.id]);
    expect(row!.grade_as_of).not.toBeNull();
    const p = await w.admin.patch(`/api/learners/${a.id}`, { grade: 5 });
    expect(p.body.data).toMatchObject({ grade: 5, grade_source: 'staff' });
    const list = (await w.admin.get('/api/learners?grade_min=5&grade_max=5&page_size=100')).body.data;
    expect(list.some((l: any) => l.id === a.id && l.grade === 5)).toBe(true);
    expect((await w.admin.get('/api/learners?grade_min=6&page_size=100')).body.data.some((l: any) => l.id === a.id)).toBe(false);
  });

  it('fills in grades from past demo bookings, counting the school years since the booking', async () => {
    const l = await kid(`Booked ${uniq()}`);
    const slot = (await queryOne(`SELECT UUID() AS id`))!.id;
    await exec(`INSERT INTO demo_slots (id, org_id, title, starts_at, ends_at, capacity, status) VALUES ($1,$2,'Workshop',NOW(3),DATE_ADD(NOW(3), INTERVAL 1 HOUR),10,'open')`, [slot, w.orgId]);
    await exec(`INSERT INTO demo_bookings (id, org_id, slot_id, learner_id, grade, created_at) VALUES (UUID(), $1, $2, $3, 5, DATE_SUB(NOW(3), INTERVAL 2 YEAR))`, [w.orgId, slot, l.id]);
    const slot2 = (await queryOne(`SELECT UUID() AS id`))!.id;
    await exec(`INSERT INTO demo_slots (id, org_id, title, starts_at, ends_at, capacity, status) VALUES ($1,$2,'Older workshop',NOW(3),DATE_ADD(NOW(3), INTERVAL 1 HOUR),10,'open')`, [slot2, w.orgId]);
    await exec(`INSERT INTO demo_bookings (id, org_id, slot_id, learner_id, grade, created_at) VALUES (UUID(), $1, $2, $3, 3, DATE_SUB(NOW(3), INTERVAL 4 YEAR))`, [w.orgId, slot2, l.id]);
    const already = await kid(`Known ${uniq()}`, 2);
    await exec(`INSERT INTO demo_bookings (id, org_id, slot_id, learner_id, grade) VALUES (UUID(), $1, $2, $3, 9)`, [w.orgId, slot, already.id]);
    // The migration's fill-in statement, run again exactly as written (it only touches learners with no grade).
    const sql = readFileSync(new URL('../migrations/050_learner_grades.sql', import.meta.url), 'utf8');
    await exec(/UPDATE learners l JOIN[\s\S]*?WHERE l\.grade IS NULL;/.exec(sql)![0]);
    expect((await queryOne(`SELECT grade, grade_source FROM learners WHERE id = $1`, [l.id]))).toMatchObject({ grade: 7, grade_source: 'demo' });
    expect((await queryOne(`SELECT grade FROM learners WHERE id = $1`, [already.id]))!.grade).toBe(2);
  });

  it('previews, moves everyone up once per school year, and undo leaves hand-made changes alone', async () => {
    const a = await kid(`Ravi ${uniq()}`, 3); const b = await kid(`Meera ${uniq()}`, 12); const c = await kid(`Done ${uniq()}`, 13);
    const fresh = await kid(`Fresh ${uniq()}`, 6);                   // set this school year: already current
    const archived = await kid(`Gone ${uniq()}`, 5);
    await backdate([a.id, b.id, c.id, archived.id]);
    await w.admin.patch(`/api/learners/${archived.id}`, { status: 'archived' });
    await backdate([archived.id]);
    const pv = (await w.admin.get('/api/grades/preview')).body.data;
    expect(pv.moves.find((m: any) => m.from === 3)).toMatchObject({ to: 4, to_label: 'Grade 4' });
    expect(pv.moves.find((m: any) => m.from === 12)).toMatchObject({ to: 13, to_label: 'Finished school' });
    expect(pv.moves.some((m: any) => m.from === 13)).toBe(false);
    expect(pv.sample.some((s: any) => s.id === fresh.id || s.id === archived.id)).toBe(false);
    expect((await queryOne(`SELECT grade FROM learners WHERE id = $1`, [a.id]))!.grade).toBe(3);   // preview changes nothing

    const run = await w.admin.post('/api/grades/promote');
    expect(run.status).toBe(201);
    expect(run.body.data.moved).toBe(pv.total);
    const g = async (id: string) => queryOne(`SELECT grade, grade_source FROM learners WHERE id = $1`, [id]);
    expect(await g(a.id)).toMatchObject({ grade: 4, grade_source: 'promotion' });
    expect((await g(b.id))!.grade).toBe(13); expect((await g(c.id))!.grade).toBe(13);
    expect((await g(fresh.id))!.grade).toBe(6); expect((await g(archived.id))!.grade).toBe(5);
    expect((await w.admin.post('/api/grades/promote')).body.error.code).toBe('ALREADY_PROMOTED');
    const sum = (await w.admin.get('/api/grades')).body.data;
    expect(sum).toMatchObject({ due: 0, done_this_year: { id: run.body.data.id } });

    await w.admin.patch(`/api/learners/${b.id}`, { grade: 11 });   // a correction after the move-up
    const undo = await w.admin.post(`/api/grades/promotions/${run.body.data.id}/undo`);
    expect(undo.body.data.skipped).toBe(1);
    expect((await g(a.id))!.grade).toBe(3); expect((await g(b.id))!.grade).toBe(11);
    expect((await w.admin.post(`/api/grades/promotions/${run.body.data.id}/undo`)).body.error.code).toBe('ALREADY_UNDONE');
    const again = await w.admin.post('/api/grades/promote');
    expect(again.status).toBe(201);
    expect((await g(a.id))!.grade).toBe(4);
    expect((await query(`SELECT 1 FROM audit_logs WHERE org_id = $1 AND action IN ('grades.promoted','grades.promotion_undone')`, [w.orgId])).length).toBeGreaterThanOrEqual(3);
  });

  it('suggests courses for the grade and checks event grade ranges', async () => {
    const course = (await w.admin.post('/api/courses', { program_id: w.program, name: `Junior Robots ${uniq()}`, code: `JR${Date.now() % 100000}`, grade_min: 2, grade_max: 4 })).body.data;
    expect((await w.admin.post('/api/courses', { program_id: w.program, name: 'Bad range', code: `BR${Date.now() % 100000}`, grade_min: 6, grade_max: 2 })).status).toBe(400);
    const k = await kid(`Small ${uniq()}`, 3); const big = await kid(`Big ${uniq()}`, 10);
    expect((await w.admin.get(`/api/learners/${k.id}`)).body.data.suggested_courses.some((c: any) => c.id === course.id)).toBe(true);
    expect((await w.admin.get(`/api/learners/${big.id}`)).body.data.suggested_courses.some((c: any) => c.id === course.id)).toBe(false);
    const iso = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
    const ev = (await w.admin.post('/api/events', { title: `Junior League ${uniq()}`, kind: 'competition', starts_at: iso(48), ends_at: iso(50), fee: 0, team_min: 1, team_max: 3, grade_min: 2, grade_max: 5, status: 'open' })).body.data;
    const bad = await w.admin.post(`/api/events/${ev.id}/teams`, { name: 'Mixed', learner_ids: [k.id, big.id] });
    expect(bad.status).toBe(400); expect(bad.body.error.message).toMatch(/Big/);
    expect((await w.admin.post(`/api/events/${ev.id}/teams`, { name: 'Juniors', learner_ids: [k.id] })).status).toBe(201);
  });
});

describe('Phase 46: class log — what was taught in each class', () => {
  const sent: { to: string; m: SessionMessage }[] = [];
  let teacher: ReturnType<typeof client>; let other: ReturnType<typeof client>;
  let topics: any[] = []; let kidIn: any; let kidOut: any; let kidOutPhone = ''; let s1 = ''; let s2 = ''; let s3 = ''; let s4 = '';
  const B = () => w.batches.roboB;
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  beforeAll(async () => {
    setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
    await w.admin.post(`/api/batches/${B()}/teachers`, { teacher_id: w.teachers.t1.id, role: 'lead' });
    teacher = client(await login(w.teachers.t1.email)); other = client(await login(w.teachers.t2.email));
    kidIn = await newLearner(w, { full_name: 'Present Priya', batch_ids: [B()] });
    kidOutPhone = mobile();
    kidOut = await newLearner(w, { full_name: 'Absent Arjun', parent: { full_name: 'Arjun Parent', mobile: kidOutPhone }, batch_ids: [B()] });
    await exec(`UPDATE learner_batch_memberships SET joined_at = DATE_SUB(NOW(3), INTERVAL 30 DAY) WHERE batch_id = $1`, [B()]);
    const mk = async (h: number) => (await w.admin.post(`/api/classrooms/${B()}/sessions`, { title: `Class ${h}`, starts_at: hoursAgo(h), ends_at: hoursAgo(h - 1) })).body.data.id;
    s1 = await mk(24 * 21); s2 = await mk(24 * 14); s3 = await mk(24 * 7); s4 = await mk(3);
  });
  afterAll(() => { setSessionSender(null); });

  it('keeps a syllabus per course; editing keeps topic ids and hides removed ones', async () => {
    expect((await teacher.put(`/api/syllabus/${w.courseRobotics}`, { topics: [{ title: 'x' }] })).status).toBe(400);   // trainers may edit the syllabus (catalog:manage), with checks
    const r = await w.admin.put(`/api/syllabus/${w.courseRobotics}`, { topics: [{ title: 'Motors and gears' }, { title: 'Sensors' }, { title: 'Line follower' }, { title: 'Obstacle robot' }, { title: 'Spare topic' }] });
    expect(r.body.data).toMatchObject({ added: 5, removed: 0 });
    let list = (await w.admin.get(`/api/syllabus/${w.courseRobotics}`)).body.data.topics;
    const keep = list.slice(0, 4).map((t: any) => ({ id: t.id, title: t.title, objectives: t.title === 'Sensors' ? 'Read IR and ultrasonic sensors' : null }));
    expect((await w.admin.put(`/api/syllabus/${w.courseRobotics}`, { topics: keep })).body.data).toMatchObject({ added: 0, removed: 1 });
    list = (await w.admin.get(`/api/syllabus/${w.courseRobotics}`)).body.data.topics;
    expect(list.map((t: any) => t.title)).toEqual(['Motors and gears', 'Sensors', 'Line follower', 'Obstacle robot']);
    expect(list[1]).toMatchObject({ objectives: 'Read IR and ultrasonic sensors', planned_session: 2 });
    const pyTopic = (await w.admin.put(`/api/syllabus/${w.coursePython}`, { topics: [{ title: 'Variables' }] }), (await w.admin.get(`/api/syllabus/${w.coursePython}`)).body.data.topics[0]);
    expect((await w.admin.put(`/api/syllabus/${w.courseRobotics}`, { topics: [{ id: pyTopic.id, title: 'Stolen' }] })).status).toBe(400);
    topics = list;
  });

  it('a trainer logs the topics, notes and a photo; only the batch\'s own trainers can', async () => {
    expect((await other.put(`/api/classrooms/${B()}/sessions/${s1}/log`, { topic_ids: [topics[0].id] })).status).toBeGreaterThanOrEqual(403);
    expect((await teacher.put(`/api/classrooms/${B()}/sessions/${s1}/log`, {})).status).toBe(400);
    const photo = (await request(app).post('/api/files?name=class.png').set('Authorization', `Bearer ${await login(w.teachers.t1.email)}`).set('Content-Type', 'application/octet-stream').send(PNG)).body.data.id;
    const r = await teacher.put(`/api/classrooms/${B()}/sessions/${s1}/log`, { topic_ids: [topics[0].id], summary: 'Built a gearbox and tested speeds.', staff_note: 'Two kits short of gears.', photo_file_id: photo });
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ created: true, topics: 1 });
    expect((await queryOne(`SELECT owner_type, owner_id FROM files WHERE id = $1`, [photo]))).toMatchObject({ owner_type: 'class_log', owner_id: s1 });
    expect((await queryOne(`SELECT status FROM class_sessions WHERE id = $1`, [s1]))!.status).toBe('completed');
    const future = (await w.admin.post(`/api/classrooms/${B()}/sessions`, { title: 'Later', starts_at: new Date(Date.now() + 5 * 86400_000).toISOString() })).body.data.id;
    expect((await teacher.put(`/api/classrooms/${B()}/sessions/${future}/log`, { summary: 'x' })).body.error.code).toBe('NOT_YET');
    const view = (await teacher.get(`/api/classrooms/${B()}/sessions/${s1}/log`)).body.data;
    expect(view.log).toMatchObject({ summary: 'Built a gearbox and tested speeds.', staff_note: 'Two kits short of gears.', topic_ids: [topics[0].id] });
    expect(view.topics.find((t: any) => t.id === topics[0].id).here).toBe(true);
  });

  it('flags a batch that falls behind the syllabus and tells its trainers once a week', async () => {
    // 4 classes held, only topic 1 covered: topics 2, 3 and 4 are overdue.
    let c = await coverage(B());
    expect(c).toMatchObject({ held: 4, logged: 1, unlogged: 3, total: 4, covered: 1, expected: 4, behind_by: 3, behind: true });
    expect(c.next_topic!.title).toBe('Sensors');
    const list = (await w.admin.get('/api/class-log/batches')).body.data;
    expect(list.find((x: any) => x.batch.id === B())).toMatchObject({ behind: true, behind_by: 3, next_topic: 'Sensors' });
    expect(await syllabusAlerts()).toBeGreaterThanOrEqual(1);
    expect((await query(`SELECT 1 FROM notifications WHERE user_id = $1 AND kind = 'syllabus.behind'`, [w.teachers.t1.id])).length).toBe(1);
    await syllabusAlerts();
    expect((await query(`SELECT 1 FROM notifications WHERE user_id = $1 AND kind = 'syllabus.behind'`, [w.teachers.t1.id])).length).toBe(1);   // once a week
    await teacher.put(`/api/classrooms/${B()}/sessions/${s2}/log`, { topic_ids: [topics[1].id, topics[2].id], summary: 'Sensors and a line follower.' });
    c = await coverage(B());
    expect(c).toMatchObject({ covered: 3, behind_by: 1, behind: false });
    // A cover trainer's view: where the batch got to, with the team notes.
    const cov = (await teacher.get(`/api/classrooms/${B()}/coverage`)).body.data;
    expect(cov.next_topic.title).toBe('Obstacle robot');
    expect(cov.recent[0]).toMatchObject({ topics: ['Sensors', 'Line follower'] });
    expect(cov.recent[1]).toMatchObject({ staff_note: 'Two kits short of gears.', has_photo: true });
  });

  it('sends "what you missed" once to an absent child\'s family, with what was covered and a make-up link', async () => {
    await teacher.put(`/api/classrooms/${B()}/sessions/${s3}/attendance`, { entries: [{ learner_id: kidIn.id, status: 'present' }, { learner_id: kidOut.id, status: 'absent' }] });
    expect((await teacher.post(`/api/classrooms/${B()}/sessions/${s3}/log/missed`)).body.error.code).toBe('NO_LOG');
    await teacher.put(`/api/classrooms/${B()}/sessions/${s3}/log`, { topic_ids: [topics[3].id], summary: 'Built an obstacle-avoiding robot.' });
    // Outside the 24-hour window and no e-mail: not reached, and nothing recorded, so it can be tried again.
    let r = (await teacher.post(`/api/classrooms/${B()}/sessions/${s3}/log/missed`)).body.data;
    expect(r).toMatchObject({ whatsapp: 0, not_reached: 1 });
    await w.admin.post(`/api/classrooms/${w.batches.roboA}/sessions`, { title: 'Make-up slot', starts_at: new Date(Date.now() + 2 * 86400_000).toISOString() });   // same course, another batch
    await exec(`INSERT INTO wa_contacts (org_id, phone, last_in_at) VALUES ($1, $2, NOW(3)) ON DUPLICATE KEY UPDATE last_in_at = NOW(3)`, [w.orgId, `+91${kidOutPhone}`]);
    r = (await teacher.post(`/api/classrooms/${B()}/sessions/${s3}/log/missed`)).body.data;
    expect(r).toMatchObject({ whatsapp: 1, not_reached: 0 });
    const m = sent.filter((x) => x.to === `+91${kidOutPhone}`).at(-1)!.m as any;
    expect(m.text).toMatch(/Absent missed/); expect(m.text).toMatch(/Obstacle robot/); expect(m.text).toMatch(/obstacle-avoiding/);
    expect(m.text).not.toMatch(/kits short/);                            // the team note never goes to families
    expect(m.text).toMatch(/make-up class here: http/);
    r = (await teacher.post(`/api/classrooms/${B()}/sessions/${s3}/log/missed`)).body.data;
    expect(r).toMatchObject({ whatsapp: 0, already: 1 });
    expect(sent.filter((x) => x.to === `+91${kidIn.mobile ?? 'none'}`).length).toBe(0);
  });

  it('shows the family what each class covered, with the photo, and staff see it on the learner', async () => {
    const parent = await queryOne(`SELECT pa.id FROM parents pa JOIN learner_parents lp ON lp.parent_id = pa.id WHERE lp.learner_id = $1`, [kidOut.id]);
    const url = (await w.admin.get(`/api/family/parents/${parent!.id}/home-link`)).body.data.url as string;
    const token = url.split('/home/')[1];
    const home = (await request(app).get(`/api/public/home/${token}`)).body.data;
    const kid = home.children.find((k: any) => k.id === kidOut.id);
    expect(kid.class_log[0]).toMatchObject({ topics: ['Obstacle robot'], was_there: false });
    expect(JSON.stringify(kid.class_log)).not.toMatch(/kits short/);
    const withPhoto = kid.class_log.find((x: any) => x.has_photo);
    const img = await request(app).get(`/api/public/home/${token}/class-photo/${withPhoto.session_id}`);
    expect(img.status).toBe(200); expect(img.headers['content-type']).toMatch(/image\/png/);
    const stranger = await newLearner(w, { full_name: 'Other Batch Kid', parent: { full_name: 'Other Parent', mobile: mobile() }, batch_ids: [w.batches.pyB] });
    const sp = await queryOne(`SELECT pa.id FROM parents pa JOIN learner_parents lp ON lp.parent_id = pa.id WHERE lp.learner_id = $1`, [stranger.id]);
    const t2 = ((await w.admin.get(`/api/family/parents/${sp!.id}/home-link`)).body.data.url as string).split('/home/')[1];
    expect((await request(app).get(`/api/public/home/${t2}/class-photo/${withPhoto.session_id}`)).status).toBe(404);
    const staff = (await w.admin.get(`/api/class-log/learners/${kidIn.id}`)).body.data;
    expect(staff.find((x: any) => x.session_id === s3)).toMatchObject({ my_status: 'present', topics: ['Obstacle robot'] });
    expect(staff.some((x: any) => x.staff_note === 'Two kits short of gears.')).toBe(true);
  });
});

describe('Phase 46: a short cache for signing in each request', () => {
  it('reuses the caller for a few seconds, and drops it at once on sign-out, password change, disabling and role changes', async () => {
    const t = await login(w.teachers.t2.email); const c = client(t);
    expect((await c.get('/api/auth/me')).status).toBe(200);
    const before = authCacheStats().hits;
    expect((await c.get('/api/auth/me')).status).toBe(200);
    expect(authCacheStats().hits).toBe(before + 1);
    // Disabled by an admin: the next request is refused, even though it was cached a moment ago.
    expect((await w.admin.patch(`/api/users/${w.teachers.t2.id}`, { status: 'disabled' })).status).toBe(200);
    expect((await c.get('/api/auth/me')).status).toBe(401);
    await w.admin.patch(`/api/users/${w.teachers.t2.id}`, { status: 'active' });
    // Role change: a fresh sign-in, then roles change and the cached permissions are dropped.
    const c2 = client(await login(w.teachers.t2.email));
    expect((await c2.get('/api/learners?page_size=1')).status).toBe(200);
    await w.admin.put(`/api/users/${w.teachers.t2.id}/roles`, { roles: [{ role: 'accountant' }] });
    const me = (await c2.get('/api/auth/me')).body.data;
    expect(JSON.stringify(me)).toMatch(/accountant/);
    await w.admin.put(`/api/users/${w.teachers.t2.id}/roles`, { roles: [{ role: 'teacher' }] });
    // Sign-out with the access token: the same token stops working at once.
    const c3token = await login(w.teachers.t2.email); const c3 = client(c3token);
    expect((await c3.get('/api/auth/me')).status).toBe(200);
    await c3.post('/api/auth/logout');
    expect((await c3.get('/api/auth/me')).status).toBe(401);
  });

  it('can be turned off', async () => {
    const prev = (env as any).AUTH_CACHE_SECONDS; (env as any).AUTH_CACHE_SECONDS = 0;
    try {
      const c = client(await login(w.adminEmail)); const h = authCacheStats().hits;
      await c.get('/api/auth/me'); await c.get('/api/auth/me');
      expect(authCacheStats().hits).toBe(h);
    } finally { (env as any).AUTH_CACHE_SECONDS = prev; }
  });
});

describe('Phase 46: reminder e-mails when a plan payment cannot be collected', () => {
  const HOOK = 'dunning-hook-secret-0001'; let subId = ''; let prevEnv: any;
  const hook = (event: string, status: string) => { const raw = JSON.stringify({ event, payload: { subscription: { entity: { id: subId, status, plan_id: 'plan_dun_m', current_end: Math.floor(Date.now() / 1000) + 86400 * 20 } } } });
    return request(app).post('/api/webhooks/billing/razorpay').set('Content-Type', 'application/json').set('x-razorpay-signature', crypto.createHmac('sha256', HOOK).update(raw).digest('hex')).send(raw); };
  const mails = () => query(`SELECT subject, to_email FROM email_outbox WHERE org_id = $1 AND subject IN ('We could not collect your plan payment','Reminder: your plan payment is still due','Your plan is paused: payment could not be collected','Last reminder: your plan is still paused','Your plan payment went through') ORDER BY created_at, subject`, [w.orgId]);
  beforeAll(async () => {
    prevEnv = { ...(env as any) };
    Object.assign(env as any, { SAAS_RAZORPAY_WEBHOOK_SECRET: HOOK, SMTP_HOST: 'smtp.test.local', SMTP_FROM: 'billing@robokalam.test' });
    subId = `sub_dun${uniq()}`.slice(0, 30);
    // Its own hidden plan (a copy of growth). Plans are shared by every test file running at the same time, so the real
    // growth plan must not change here: phase44 checks that growth cannot be bought before it has a Razorpay plan id.
    await exec(`INSERT INTO saas_plans (code, name, description, sort, price_monthly, price_yearly, rzp_plan_monthly, rzp_plan_yearly, max_staff_users, max_wa_numbers, max_contacts, max_campaign_messages, max_ai_answers, max_workflows, max_api_keys, public, active)
      SELECT 'dun_test', 'Dunning test', description, 99, price_monthly, price_yearly, 'plan_dun_m', NULL, max_staff_users, max_wa_numbers, max_contacts, max_campaign_messages, max_ai_answers, max_workflows, max_api_keys, FALSE, TRUE FROM saas_plans WHERE code = 'growth'`);
    await exec(`UPDATE org_subscriptions SET plan_code = 'dun_test', status = 'active', rzp_subscription_id = $2, rzp_status = 'active', billing_email = 'accounts@school.test', manual = FALSE WHERE org_id = $1`, [w.orgId, subId]);
  });
  afterAll(async () => {
    Object.assign(env as any, { SAAS_RAZORPAY_WEBHOOK_SECRET: prevEnv.SAAS_RAZORPAY_WEBHOOK_SECRET, SMTP_HOST: prevEnv.SMTP_HOST, SMTP_FROM: prevEnv.SMTP_FROM });
    await exec(`UPDATE org_subscriptions SET plan_code = 'enterprise', status = 'active', rzp_subscription_id = NULL, manual = FALSE WHERE org_id = $1`, [w.orgId]);
    await exec(`DELETE FROM saas_plans WHERE code = 'dun_test'`);
  });

  it('e-mails the billing contact and owners once when Razorpay reports the payment pending, then a reminder after 3 days', async () => {
    expect((await hook('subscription.pending', 'pending')).body.data).toBe('past_due');
    let m = await mails();
    expect(m.filter((x: any) => x.subject === 'We could not collect your plan payment').map((x: any) => x.to_email).sort()).toEqual(expect.arrayContaining(['accounts@school.test', w.adminEmail.toLowerCase()]));
    const n = m.length;
    await hook('subscription.pending', 'pending'); await runDunningOnce(w.orgId);
    expect((await mails()).length).toBe(n);                                 // never twice
    await exec(`UPDATE org_subscriptions SET dunning_started_at = DATE_SUB(dunning_started_at, INTERVAL 4 DAY) WHERE org_id = $1`, [w.orgId]);
    await exec(`UPDATE saas_dunning SET episode = DATE_SUB(episode, INTERVAL 4 DAY) WHERE org_id = $1`, [w.orgId]);
    await runDunningOnce(w.orgId);
    m = await mails();
    expect(m.some((x: any) => x.subject === 'Reminder: your plan payment is still due')).toBe(true);
  });

  it('tells them when the plan is paused, once more a week later, and when Razorpay confirms payment again', async () => {
    expect((await hook('subscription.halted', 'halted')).body.data).toBe('halted');
    expect((await mails()).some((x: any) => x.subject === 'Your plan is paused: payment could not be collected')).toBe(true);
    await exec(`UPDATE org_subscriptions SET halted_at = DATE_SUB(halted_at, INTERVAL 8 DAY) WHERE org_id = $1`, [w.orgId]);
    await runDunningOnce(w.orgId);
    expect((await mails()).some((x: any) => x.subject === 'Last reminder: your plan is still paused')).toBe(true);
    // A plain status change from our side never says "payment went through"; only Razorpay's active status does.
    expect((await mails()).some((x: any) => x.subject === 'Your plan payment went through')).toBe(false);
    expect((await hook('subscription.activated', 'active')).body.data).toBe('active');
    expect((await mails()).some((x: any) => x.subject === 'Your plan payment went through')).toBe(true);
    expect(await queryOne(`SELECT dunning_started_at, halted_at FROM org_subscriptions WHERE org_id = $1`, [w.orgId])).toMatchObject({ dunning_started_at: null, halted_at: null });
    expect((await query(`SELECT step FROM saas_dunning WHERE org_id = $1 ORDER BY sent_at`, [w.orgId])).map((r: any) => r.step)).toEqual(['failed', 'reminder', 'halted', 'final', 'recovered']);
  });
});
