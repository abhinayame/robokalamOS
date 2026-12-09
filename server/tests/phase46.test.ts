import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { env } from '../src/config/env.js';
import { exec, query, queryOne } from '../src/db/pool.js';
import { readFileSync } from 'node:fs';
import { schoolYear } from '../src/modules/learners/grades.js';
import { amzDate, sign } from '../src/lib/objstore.js';
import { moveToBucket, storageStatus, sweepBucket } from '../src/modules/system/storage-move.js';
import { app, buildWorld, ensureMigrated, login, uniq, type World } from './helpers.js';

/**
 * A stand-in S3 bucket. It keeps objects in memory and, like the real thing, rejects any request whose AWS Signature V4 does not match
 * what it recomputes from the request it actually received (method, path, query, signed headers, payload hash).
 */
const ACCESS = 'AKIDTESTSTORE0001'; const SECRET = 'test-secret-key-for-the-fake-bucket-0001';
const objects = new Map<string, { body: Buffer; type: string }>(); const seen: string[] = [];
let bucketUrl = ''; let server: http.Server;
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
  : { STORAGE_S3_ENDPOINT: undefined, STORAGE_S3_BUCKET: undefined, STORAGE_S3_ACCESS_KEY_ID: undefined, STORAGE_S3_SECRET_ACCESS_KEY: undefined });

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
      if (!verify(req, body)) { res.writeHead(403); return res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); }
      const o = objects.get(key);
      if (req.method === 'PUT') { objects.set(key, { body, type: String(req.headers['content-type'] ?? '') }); res.writeHead(200); return res.end(); }
      if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
      if (!o) { res.writeHead(404); return res.end(); }
      if (req.method === 'HEAD') { res.writeHead(200, { 'content-length': o.body.length, 'content-type': o.type }); return res.end(); }
      const r = /bytes=(\d+)-(\d+)/.exec(String(req.headers.range ?? ''));
      const part = r ? o.body.subarray(+r[1], +r[2] + 1) : o.body;
      res.writeHead(r ? 206 : 200, { 'content-type': o.type }); res.end(part);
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
