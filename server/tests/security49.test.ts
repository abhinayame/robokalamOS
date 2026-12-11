import dns from 'node:dns/promises';
import jwt from 'jsonwebtoken';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { env } from '../src/config/env.js';
import { exec, queryOne } from '../src/db/pool.js';
import { callOut, checkUrl, privateIp } from '../src/lib/outbound.js';
import { verifyAccess } from '../src/lib/security.js';
import { app, buildWorld, PASSWORD, type World } from './helpers.js';

/** Phase 49: hardening from the security review (outbound guard, token delivery, refresh reuse, JWT algorithm). */
let w: World;
beforeAll(async () => { w = await buildWorld(); });
afterEach(() => { vi.restoreAllMocks(); });

const rt = (r: request.Response) => ((r.headers['set-cookie'] as unknown as string[]) ?? []).find((c) => c.startsWith('rk_rt='))?.split(';')[0]!.slice(6);

describe('outbound calls cannot reach the private network', () => {
  it('classifies IPv4 written as IPv6, NAT64 and other special ranges as private, and public addresses as public', () => {
    for (const ip of ['127.0.0.1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '169.254.169.254', '::1', '::', '64:ff9b::a9fe:a9fe', 'fd00::1', 'fe80::1', '198.18.0.1', '100.64.1.1', '::127.0.0.1', 'not-an-ip'])
      expect(privateIp(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(privateIp(ip), ip).toBe(false);
  });

  it('refuses https://[::ffff:127.0.0.1] and similar addresses (the bypass found in the review)', async () => {
    const saved = process.env.OUTBOUND_ALLOW_LOCAL; delete process.env.OUTBOUND_ALLOW_LOCAL;
    try {
      for (const u of ['https://[::ffff:127.0.0.1]/', 'https://[::ffff:7f00:1]/', 'https://[::ffff:a9fe:a9fe]/latest', 'https://[64:ff9b::a9fe:a9fe]/', 'https://foo.localhost/'])
        await expect(checkUrl(u), u).rejects.toMatchObject({ code: 'BLOCKED' });
    } finally { if (saved !== undefined) process.env.OUTBOUND_ALLOW_LOCAL = saved; }
  });

  it('checks the address again when connecting: a name that turns private after the first check is refused (DNS rebinding)', async () => {
    const saved = process.env.OUTBOUND_ALLOW_LOCAL; delete process.env.OUTBOUND_ALLOW_LOCAL;
    let n = 0;
    vi.spyOn(dns, 'lookup').mockImplementation((async () => (n++ === 0 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }])) as any);
    try {
      await expect(callOut('https://rebind.example.test/hook', { method: 'GET', headers: {} })).rejects.toMatchObject({ code: 'BLOCKED' });
      expect(n).toBe(2);                                         // once for the check, once at connect time
    } finally { if (saved !== undefined) process.env.OUTBOUND_ALLOW_LOCAL = saved; }
  });
});

describe('sign-in answers', () => {
  it('the browser app gets cookies only; the access token is in the body only when asked for', async () => {
    const plain = await request(app).post('/api/auth/login').send({ email: w.adminEmail, password: PASSWORD });
    expect(plain.status).toBe(200); expect(plain.body.data.access_token).toBeUndefined(); expect(plain.body.data.csrf_token).toBeTruthy();
    expect(rt(plain)).toBeTruthy();
    const asked = await request(app).post('/api/auth/login').set('X-Token-Delivery', 'body').send({ email: w.adminEmail, password: PASSWORD });
    expect(typeof asked.body.data.access_token).toBe('string');
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${asked.body.data.access_token}`)).status).toBe(200);
  });

  it('a cookie refresh returns new cookies but no token in the body', async () => {
    const agent = request.agent(app);
    const li = await agent.post('/api/auth/login').send({ email: w.adminEmail, password: PASSWORD });
    const r = await agent.post('/api/auth/refresh').set('X-CSRF-Token', li.body.data.csrf_token).send({});
    expect(r.status).toBe(200); expect(r.body.data.access_token).toBeUndefined(); expect(rt(r)).toBeTruthy();
  });

  it('only HS256 access tokens are accepted', async () => {
    const li = await request(app).post('/api/auth/login').set('X-Token-Delivery', 'body').send({ email: w.adminEmail, password: PASSWORD });
    const claims = jwt.decode(li.body.data.access_token) as { sub: string; sid: string };
    expect(verifyAccess(li.body.data.access_token)).not.toBeNull();
    const hs512 = jwt.sign({ sub: claims.sub, sid: claims.sid }, env.JWT_SECRET, { algorithm: 'HS512', issuer: 'robokalam', expiresIn: '5m' });
    expect(verifyAccess(hs512)).toBeNull();
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${hs512}`)).status).toBe(401);
  });
});

describe('refresh token reuse', () => {
  it('a second tab racing with the same token is turned away without signing anyone out', async () => {
    const li = await request(app).post('/api/auth/login').send({ email: w.adminEmail, password: PASSWORD });
    const first = rt(li)!;
    const a = await request(app).post('/api/auth/refresh').send({ refresh_token: first });
    expect(a.status).toBe(200);
    const b = await request(app).post('/api/auth/refresh').send({ refresh_token: first });
    expect(b.status).toBe(401);
    expect(((b.headers['set-cookie'] as unknown as string[]) ?? []).some((c) => c.startsWith('rk_rt=;'))).toBe(false);   // the other tab's new cookies are kept
    const s = await queryOne(`SELECT revoked_at FROM auth_sessions WHERE prev_refresh_hash IS NOT NULL ORDER BY rotated_at DESC LIMIT 1`);
    expect(s!.revoked_at).toBeNull();
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${a.body.data.access_token}`)).status).toBe(200);
  });

  it('an old token used later signs the whole session out and is audited', async () => {
    const li = await request(app).post('/api/auth/login').send({ email: w.adminEmail, password: PASSWORD });
    const stolen = rt(li)!;
    const owner = await request(app).post('/api/auth/refresh').send({ refresh_token: stolen });
    expect(owner.status).toBe(200);
    const ownerAccess = owner.body.data.access_token as string; const sid = (jwt.decode(ownerAccess) as { sid: string }).sid;
    await exec(`UPDATE auth_sessions SET rotated_at = DATE_SUB(NOW(3), INTERVAL 2 MINUTE) WHERE id = $1`, [sid]);
    const thief = await request(app).post('/api/auth/refresh').send({ refresh_token: stolen });
    expect(thief.status).toBe(401);
    const s = await queryOne(`SELECT revoked_at FROM auth_sessions WHERE id = $1`, [sid]);
    expect(s!.revoked_at).not.toBeNull();
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${ownerAccess}`)).status).toBe(401);     // the session is over for everyone
    const a = await queryOne(`SELECT action FROM audit_logs WHERE action = 'auth.refresh_reused' AND entity_id = (SELECT user_id FROM auth_sessions WHERE id = $1) ORDER BY created_at DESC LIMIT 1`, [sid]);
    expect(a?.action).toBe('auth.refresh_reused');
  });
});
