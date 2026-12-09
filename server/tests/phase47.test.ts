import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { env } from '../src/config/env.js';
import { exec, newId, queryOne } from '../src/db/pool.js';
import { google } from '../src/modules/system/drive-backup.js';
import { app, buildWorld, client, ensureMigrated, login, type World } from './helpers.js';

/**
 * A stand-in for Google's sign-in and Drive. Like the real thing it checks the access token on every Drive call, hands out an
 * upload address for a resumable upload, and reports back the size and MD5 of what it stored (or, when told to, a wrong MD5).
 */
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
let base = ''; let server: http.Server;
let validRefresh = 'rt-secret-1'; let corruptId = ''; const goodTokens = new Set<string>();
const stored = new Map<string, { name: string; props: Record<string, string>; body: Buffer; parents: string[] }>();
const folders = new Set<string>(); const revoked: string[] = []; const sessions = new Map<string, any>(); let n = 0;

let w: World; let sa: ReturnType<typeof client>; let adminId = '';
const status = async () => (await sa.get('/api/platform/backup')).body.data;
const mkFile = async (body: Buffer, deleted = false) => {
  const id = newId();
  await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, owner_type, owner_id, data, deleted_at)
      VALUES ($1,$2,$3,'robot photo.png','image/png',$4,$5,'material',$6,$7,$8)`, [id, w.orgId, adminId, body.length, createHash('sha256').update(body).digest('hex'), newId(), body, deleted ? new Date() : null]);
  return id;
};
const connect = async () => {
  const c = await sa.post('/api/platform/backup/google/connect', {}); expect(c.status).toBe(200);
  const state = new URL(c.body.data.url).searchParams.get('state')!;
  return { url: new URL(c.body.data.url), cb: (q: Record<string, string>) => sa.get(`/api/platform/backup/google/callback?${new URLSearchParams({ state, ...q })}`) };
};
const copiesOf = (id: string) => [...stored.values()].filter((f) => f.props.rk_id === id);

beforeAll(async () => {
  await ensureMigrated();
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
      const body = Buffer.concat(chunks); const u = new URL(req.url!, 'http://x');
      const json = (code: number, o: unknown, h: Record<string, string> = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
      const authed = () => goodTokens.has(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
      if (u.pathname === '/token') {
        const f = new URLSearchParams(body.toString());
        if (f.get('client_id') !== env.GOOGLE_DRIVE_CLIENT_ID || f.get('client_secret') !== env.GOOGLE_DRIVE_CLIENT_SECRET) return json(401, { error: 'invalid_client' });
        if (f.get('grant_type') === 'authorization_code') {
          if (f.get('code') !== 'good-code' || f.get('redirect_uri') !== 'https://os.example.test/api/platform/backup/google/callback') return json(400, { error: 'invalid_grant' });
          goodTokens.add('at1'); return json(200, { access_token: 'at1', refresh_token: validRefresh, expires_in: 3599, scope: SCOPE, token_type: 'Bearer' });
        }
        if (f.get('refresh_token') !== validRefresh) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
        const t = `at${++n}`; goodTokens.add(t); return json(200, { access_token: t, expires_in: 3599 });
      }
      if (u.pathname === '/revoke') { revoked.push(String(u.searchParams.get('token'))); return json(200, {}); }
      if (u.pathname.startsWith('/session/')) {
        const s = sessions.get(u.pathname); if (!s) return json(404, {});
        const id = `drv${++n}`; stored.set(id, { ...s, body });
        const md5 = corruptId && s.props.rk_id === corruptId ? '0'.repeat(32) : createHash('md5').update(body).digest('hex');
        return json(200, { id, size: String(body.length), md5Checksum: md5 });
      }
      if (!authed()) return json(401, { error: { message: 'Invalid Credentials' } });
      if (u.pathname === '/drive/v3/about') return json(200, { user: { emailAddress: 'owner@gmail.test' } });
      if (u.pathname === '/drive/v3/files' && req.method === 'POST') { const id = `fold${++n}`; folders.add(id); return json(200, { id }); }
      if (u.pathname.startsWith('/drive/v3/files/')) { const id = decodeURIComponent(u.pathname.split('/').pop()!); return folders.has(id) ? json(200, { id, trashed: false }) : json(404, {}); }
      if (u.pathname === '/upload/drive/v3/files' && u.searchParams.get('uploadType') === 'resumable') {
        const meta = JSON.parse(body.toString()); const loc = `/session/${++n}`;
        if (!folders.has(meta.parents?.[0])) return json(404, { error: { message: 'parent not found' } });
        sessions.set(loc, { name: meta.name, props: meta.appProperties ?? {}, parents: meta.parents });
        res.writeHead(200, { location: `${base}${loc}` }); return res.end();
      }
      json(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(google, { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: `${base}/drive/v3`, upload: `${base}/upload/drive/v3` });
  w = await buildWorld(); sa = client(w.superToken);
  adminId = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail])).id;
  (env as any).APP_URL = 'https://os.example.test';
}, 60_000);
afterAll(async () => {
  Object.assign(env as any, { GOOGLE_DRIVE_CLIENT_ID: undefined, GOOGLE_DRIVE_CLIENT_SECRET: undefined, APP_URL: undefined });
  await exec(`UPDATE drive_backup SET refresh_token = NULL, account_email = NULL, folder_id = NULL, last_ok_at = NULL, running_until = NULL WHERE id = 1`);
  await new Promise((r) => server.close(r));
});

describe('Phase 47: nightly backup of uploaded files to Google Drive', () => {
  it('needs the Google client settings, and only the platform owner can see or use it', async () => {
    let s = await status(); expect(s.configured).toBe(false); expect(s.connected).toBe(false);
    expect(s.redirect_uri).toBe('https://os.example.test/api/platform/backup/google/callback');
    expect((await sa.post('/api/platform/backup/google/connect', {})).status).toBe(400);
    expect((await w.admin.get('/api/platform/backup')).status).toBe(403);
    expect((await w.admin.post('/api/platform/backup/run', {})).status).toBe(403);
    Object.assign(env as any, { GOOGLE_DRIVE_CLIENT_ID: '123-test.apps.googleusercontent.com', GOOGLE_DRIVE_CLIENT_SECRET: 'test-client-secret-0001' });
    s = await status(); expect(s.configured).toBe(true);
    expect((await sa.post('/api/platform/backup/run', {})).status).toBe(400);                 // not connected yet
  });

  it('connects with drive.file only, refuses a wrong or reused state, and keeps the token sealed', async () => {
    const bad = await sa.get('/api/platform/backup/google/callback?state=forged&code=good-code');
    expect(bad.status).toBe(302); expect(bad.headers.location).toMatch(/^\/platform\/health\?drive_error=/);
    const c = await connect();
    expect(Object.fromEntries(c.url.searchParams)).toMatchObject({ client_id: '123-test.apps.googleusercontent.com', scope: SCOPE, access_type: 'offline', prompt: 'consent', response_type: 'code',
      redirect_uri: 'https://os.example.test/api/platform/backup/google/callback' });
    const denied = await c.cb({ error: 'access_denied' }); expect(decodeURIComponent(denied.headers.location)).toContain('not allowed');
    const c2 = await connect();
    const okr = await c2.cb({ code: 'good-code' }); expect(okr.headers.location).toBe('/platform/health?drive=connected');
    expect((await c2.cb({ code: 'good-code' })).headers.location).toMatch(/drive_error/);   // a state works once
    const s = await status(); expect(s).toMatchObject({ connected: true, account_email: 'owner@gmail.test' }); expect(s.folder_url).toMatch(/drive\.google\.com\/drive\/folders\/fold/);
    const row = await queryOne(`SELECT refresh_token FROM drive_backup WHERE id = 1`);
    expect(row.refresh_token).toMatch(/^v1\./); expect(row.refresh_token).not.toContain('rt-secret-1');
    expect(JSON.stringify(s)).not.toContain('rt-secret-1');
  });

  it('copies files once, checks what Google stored, skips deleted files, and never deletes anything in Drive', async () => {
    const body = Buffer.from(`robot ${Date.now()} `.repeat(500)); const live = await mkFile(body); const gone = await mkFile(Buffer.from('deleted one'), true);
    for (let i = 0; i < 40 && !copiesOf(live).length; i++) { const r = await sa.post('/api/platform/backup/run', { max: 300 }); expect(r.status).toBe(200); }
    const copy = copiesOf(live); expect(copy).toHaveLength(1);
    expect(copy[0].body.equals(body)).toBe(true); expect(copy[0].props).toMatchObject({ rk_source: 'files', rk_id: live, rk_org: w.orgId, rk_sha256: createHash('sha256').update(body).digest('hex') });
    expect(copy[0].name).toMatch(/^\d{4}-\d{2}-\d{2} robot photo\.png \[/); expect(folders.has(copy[0].parents[0])).toBe(true);
    const item = await queryOne(`SELECT * FROM drive_backup_items WHERE source = 'files' AND source_id = $1 AND status = 'ok'`, [live]);
    expect(item.md5).toBe(createHash('md5').update(body).digest('hex')); expect(Number(item.size_bytes)).toBe(body.length);
    expect(copiesOf(gone)).toHaveLength(0);
    await sa.post('/api/platform/backup/run', {}); expect(copiesOf(live)).toHaveLength(1);           // not copied twice
    expect((await status()).last_ok_at).toBeTruthy();
    expect(await queryOne(`SELECT 1 FROM audit_logs WHERE action = 'backup.drive_run' LIMIT 1`)).toBeTruthy();
  }, 120_000);

  it('does not count a copy whose checksum does not match, waits before retrying it, and a broken file never blocks the rest', async () => {
    const until = async (id: string) => { for (let i = 0; i < 40 && !(await queryOne(`SELECT 1 FROM drive_backup_items WHERE source_id = $1`, [id])); i++) expect((await sa.post('/api/platform/backup/run', {})).status).toBe(200); };
    const body = Buffer.from(`check me ${Date.now()}`); const id = await mkFile(body);
    corruptId = id; await until(id); corruptId = '';
    let item = await queryOne(`SELECT status, attempts, md5, next_try_at FROM drive_backup_items WHERE source_id = $1`, [id]);
    expect(item).toMatchObject({ status: 'failed', attempts: 1, md5: null }); expect(new Date(item.next_try_at).getTime()).toBeGreaterThan(Date.now() + 3600_000);
    expect((await status()).retrying).toBeGreaterThanOrEqual(1);
    const copies = copiesOf(id).length;
    await sa.post('/api/platform/backup/run', {}); expect(copiesOf(id).length).toBe(copies);             // not retried before its time
    // A file whose content cannot be read fails, waits, and the run carries on with the others.
    const broken = newId();
    await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, owner_type, owner_id, data) VALUES ($1,$2,$3,'lost.png','image/png',10,'x','material',$4,'')`, [broken, w.orgId, adminId, newId()]);
    const after = await mkFile(Buffer.from(`after broken ${Date.now()}`));
    await until(after);
    expect((await queryOne(`SELECT status FROM drive_backup_items WHERE source_id = $1`, [after])).status).toBe('ok');
    expect((await queryOne(`SELECT status, last_error FROM drive_backup_items WHERE source_id = $1`, [broken]))).toMatchObject({ status: 'failed', last_error: expect.stringMatching(/could not be read/) });
    // When its time comes, the damaged copy is tried again and now matches.
    await exec(`UPDATE drive_backup_items SET next_try_at = DATE_SUB(NOW(3), INTERVAL 1 SECOND) WHERE source_id = $1`, [id]);
    for (let i = 0; i < 40 && (await queryOne(`SELECT status FROM drive_backup_items WHERE source_id = $1`, [id])).status !== 'ok'; i++) await sa.post('/api/platform/backup/run', {});
    item = await queryOne(`SELECT status, md5 FROM drive_backup_items WHERE source_id = $1`, [id]);
    expect(item).toMatchObject({ status: 'ok', md5: createHash('md5').update(body).digest('hex') });
  }, 120_000);

  it('says plainly when Google access was removed, and disconnecting revokes access but keeps Drive files', async () => {
    validRefresh = 'rt-secret-2';                                                                 // the old refresh token no longer works
    goodTokens.clear();                                                                           // and no access token is valid
    await mkFile(Buffer.from(`after revoke ${Date.now()}`));
    const r = await sa.post('/api/platform/backup/run', {}); expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/removed or has expired|Connect Google Drive|Invalid Credentials/);
    expect((await status()).last_error).toBeTruthy();
    const before = stored.size;
    const d = await sa.post('/api/platform/backup/disconnect', {}); expect(d.status).toBe(200); expect(d.body.data.connected).toBe(false);
    expect(revoked).toContain('rt-secret-1'); expect(stored.size).toBe(before);
    expect((await request(app).get('/api/platform/backup').set('Authorization', `Bearer ${await login(w.adminEmail)}`)).status).toBe(403);
  });
});
