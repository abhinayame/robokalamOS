import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, type World } from './helpers.js';

/** Company library: founders upload collateral; staff download it only after a code e-mailed to their own address; every download is logged. */
let w: World; let other: World; let teacher: ReturnType<typeof client>;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const upload = (world: World, token: string, name: string, buf: Buffer) => request(app).post(`/api/library/upload?name=${encodeURIComponent(name)}`)
  .set('Authorization', `Bearer ${token}`).set('X-Org-Id', world.orgId).set('Content-Type', 'application/octet-stream').send(buf);
let adminToken = '';
const lastCode = async (email: string) => {
  const m = await queryOne(`SELECT subject FROM email_outbox WHERE to_email = $1 AND subject LIKE 'Your download code:%' ORDER BY created_at DESC LIMIT 1`, [email]);
  return String(m?.subject ?? '').slice(-6);
};
beforeAll(async () => {
  w = await buildWorld(); other = await buildWorld();
  adminToken = await login(w.adminEmail);
  teacher = client(await login(w.teachers.t1.email), w.orgId);
});

describe('Company library', () => {
  let itemId = '';
  it('founders upload material with versions; staff see it but cannot change it; other organizations never see it', async () => {
    const up = await upload(w, adminToken, 'Company profile.pdf', PDF);
    expect(up.status).toBe(201);
    // only document types (a CSV is refused here even though the general uploader allows it)
    expect((await upload(w, adminToken, 'list.csv', Buffer.from('a,b\n1,2\n'))).status).toBe(400);
    const add = await w.admin.post('/api/library/items', { title: 'Company profile', category: 'About the company', description: 'Two pages for schools', file_id: up.body.data.id });
    expect(add.status).toBe(201); itemId = add.body.data.id;
    // the same file cannot back two items
    expect((await w.admin.post('/api/library/items', { title: 'Copy', category: 'Other', file_id: up.body.data.id })).status).toBe(409);

    const list = (await teacher.get('/api/library/items')).body.data;
    expect(list.find((i: any) => i.id === itemId)).toMatchObject({ title: 'Company profile', kind: 'pdf', version: 1, file_name: 'Company profile.pdf' });
    expect(list[0].downloads).toBeUndefined();                       // download counts are for founders
    expect((await teacher.post('/api/library/items', { title: 'x', category: 'Other', file_id: up.body.data.id })).status).toBe(403);
    expect((await upload(w, await login(w.teachers.t1.email), 'a.pdf', PDF)).status).toBe(403);
    expect((await other.admin.get('/api/library/items')).body.data.find((i: any) => i.id === itemId)).toBeUndefined();
    expect((await other.admin.post(`/api/library/items/${itemId}/code`, { purpose: 'school' })).status).toBe(404);

    const v2 = await upload(w, adminToken, 'Company profile 2027.pdf', PDF);
    expect((await w.admin.post(`/api/library/items/${itemId}/versions`, { file_id: v2.body.data.id, note: 'New founders photo' })).body.data.version).toBe(2);
    const vers = (await w.admin.get(`/api/library/items/${itemId}/versions`)).body.data;
    expect(vers.map((v: any) => v.version)).toEqual([2, 1]);
    expect((await teacher.get(`/api/library/items/${itemId}/versions`)).status).toBe(403);
  });

  it('downloads need the e-mailed code: a wrong code is refused, the right one gives a single-use link, and the download is logged', async () => {
    expect((await teacher.post(`/api/library/items/${itemId}/code`, { purpose: 'other' })).status).toBe(400);   // "other" needs a note
    const req1 = await teacher.post(`/api/library/items/${itemId}/code`, { purpose: 'pitch', note: 'State startup pitch' });
    expect(req1.status).toBe(200);
    expect(req1.body.data.sent_to).toMatch(/•/);
    const code = await lastCode(w.teachers.t1.email);
    expect(code).toMatch(/^\d{6}$/);
    const rid = req1.body.data.request_id;
    const wrong = code === '000000' ? '111111' : '000000';
    expect((await teacher.post(`/api/library/items/${itemId}/verify`, { request_id: rid, code: wrong })).status).toBe(400);
    // someone else cannot use this person's code
    expect((await w.admin.post(`/api/library/items/${itemId}/verify`, { request_id: rid, code })).status).toBe(400);
    const ok = await teacher.post(`/api/library/items/${itemId}/verify`, { request_id: rid, code });
    expect(ok.status).toBe(200);
    const url = ok.body.data.url as string;
    // the code works once
    expect((await teacher.post(`/api/library/items/${itemId}/verify`, { request_id: rid, code })).status).toBe(400);

    const file = await request(app).get(url).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain('attachment');
    expect(file.headers['content-disposition']).toContain('Company%20profile%202027.pdf');   // always the latest version
    expect(Buffer.compare(file.body as Buffer, PDF)).toBe(0);
    expect((await request(app).get(url)).status).toBe(410);          // the link works once
    expect((await request(app).get('/api/public/library-file/' + 'x'.repeat(43))).status).toBe(410);

    const log = (await w.admin.get(`/api/library/downloads?item_id=${itemId}`)).body.data;
    expect(log[0]).toMatchObject({ title: 'Company profile', version: 2, purpose: 'pitch', purpose_label: 'Pitch or competition', purpose_note: 'State startup pitch', user_email: w.teachers.t1.email });
    expect((await w.admin.get('/api/library/items')).body.data.find((i: any) => i.id === itemId).downloads).toBe(1);
    expect((await teacher.get('/api/library/downloads')).status).toBe(403);
  });

  it('retired material disappears for staff and can no longer be requested', async () => {
    expect((await w.admin.patch(`/api/library/items/${itemId}`, { status: 'retired' })).status).toBe(200);
    expect((await teacher.get('/api/library/items')).body.data.find((i: any) => i.id === itemId)).toBeUndefined();
    expect((await w.admin.get('/api/library/items?retired=1')).body.data.find((i: any) => i.id === itemId)).toBeDefined();
    expect((await teacher.post(`/api/library/items/${itemId}/code`, { purpose: 'school' })).status).toBe(404);
  });
});
