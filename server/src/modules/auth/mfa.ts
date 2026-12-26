import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { forgetUser } from '../../lib/auth-cache.js';
import { AppError, badRequest, conflict } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { sha256, verifyPassword } from '../../lib/security.js';
import { authenticate, orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { limit } from '../../middleware/limits.js';
import { open, seal } from '../engage/secrets.js';

/**
 * Phase 55: two-step sign-in for staff, with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy …): standard
 * 6-digit time codes (RFC 6238, SHA-1, 30 seconds). It sits inside the existing e-mail + password sign-in; there is no second login system.
 * - With it on, the password alone opens no session: the answer carries a short "second step" pass (10 minutes, tied to the current
 *   password) and the code, or one of ten single-use recovery codes, finishes the sign-in. Wrong codes count towards the usual lock-out.
 * - An organization can require it for its admins, owners, branch admins and accountants; they then set it up at their next sign-in.
 * - Anyone can turn it on for themselves from their account page; turning it off needs the password and a current code.
 */
export const STAFF_ROLES = ['org_admin', 'owner', 'branch_admin', 'accountant', 'super_admin'];
const STEP = 30; const DIGITS = 6;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf: Buffer) {
  let bits = 0; let val = 0; let out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function unbase32(s: string) {
  const clean = s.replace(/[\s=]/g, '').toUpperCase(); let bits = 0; let val = 0; const out: number[] = [];
  for (const c of clean) { const i = B32.indexOf(c); if (i < 0) continue; val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
export function totpAt(secretB32: string, step: number) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secretB32)).update(msg).digest();
  const o = h[h.length - 1]! & 15;
  const n = ((h[o]! & 127) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}
/** The step a code belongs to (now, or one step either side for clock drift), or null. */
export function matchStep(secretB32: string, code: string, now = Date.now()) {
  const cur = Math.floor(now / 1000 / STEP);
  for (const d of [0, -1, 1]) {
    const want = Buffer.from(totpAt(secretB32, cur + d)); const got = Buffer.from(code);
    if (want.length === got.length && crypto.timingSafeEqual(want, got)) return cur + d;
  }
  return null;
}
const fingerprint = (passwordHash: string) => sha256(`mfa:${passwordHash}`).slice(0, 20);
export const mfaPass = (userId: string, passwordHash: string, purpose: 'verify' | 'setup') =>
  jwt.sign({ sub: userId, fp: fingerprint(passwordHash), p: purpose }, env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '10m', issuer: 'robokalam-mfa' });
async function readPass(token: string, purpose: 'verify' | 'setup') {
  let c: any; try { c = jwt.verify(token, env.JWT_SECRET, { issuer: 'robokalam-mfa', algorithms: ['HS256'] }); } catch { c = null; }
  const gone = new AppError(401, 'MFA_EXPIRED', 'This sign-in took too long. Please sign in again.');
  if (!c || c.p !== purpose) throw gone;
  const u = await queryOne(`SELECT id, org_id, email, full_name, password_hash, status, failed_login_count, locked_until, totp_secret, totp_enabled_at, totp_recovery, totp_last_step FROM users WHERE id = $1 AND deleted_at IS NULL`, [c.sub]);
  if (!u || fingerprint(u.password_hash) !== c.fp) throw gone;
  if (u.status !== 'active') throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is not active. Please contact your administrator.');
  if (u.locked_until && new Date(u.locked_until) > new Date()) throw new AppError(423, 'ACCOUNT_LOCKED', 'Too many failed attempts. Please try again later.');
  return u;
}

/** What the password step does for this user: nothing extra, ask for the code, or require setting it up first. */
export async function secondStep(u: { id: string; org_id: string | null; password_hash: string }): Promise<null | { mfa_required: true; mfa_token: string } | { mfa_setup_required: true; mfa_token: string }> {
  const x = await queryOne(`SELECT u.totp_enabled_at, o.mfa_required FROM users u LEFT JOIN organizations o ON o.id = u.org_id WHERE u.id = $1`, [u.id]);
  if (x?.totp_enabled_at) return { mfa_required: true, mfa_token: mfaPass(u.id, u.password_hash, 'verify') };
  if (x?.mfa_required && Number(x.mfa_required) && (await isStaff(u.id))) return { mfa_setup_required: true, mfa_token: mfaPass(u.id, u.password_hash, 'setup') };
  return null;
}
async function isStaff(userId: string) {
  return !!(await queryOne(`SELECT 1 AS x FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND r.code IN (${STAFF_ROLES.map((r) => `'${r}'`).join(',')})`, [userId]));
}
async function failedTry(u: any, req: Request) {
  const lock = u.failed_login_count + 1 >= env.MAX_FAILED_LOGINS;
  await exec(`UPDATE users SET failed_login_count = $2, locked_until = $3 WHERE id = $1`, [u.id, lock ? 0 : u.failed_login_count + 1, lock ? new Date(Date.now() + env.LOCKOUT_MINUTES * 60_000) : null]);
  await audit({ orgId: u.org_id, actor: { id: u.id, email: u.email }, action: 'auth.mfa_failed', entityType: 'user', entityId: u.id, req });
}
function newRecovery() {
  const codes = Array.from({ length: 10 }, () => { const r = base32(crypto.randomBytes(7)).slice(0, 10).toLowerCase(); return `${r.slice(0, 5)}-${r.slice(5)}`; });
  return { codes, hashes: codes.map((c) => sha256(`rc:${c}`)) };
}
/** Checks a 6-digit code (once per 30-second step) or a recovery code (once). Returns what was used, or null. */
async function useCode(u: any, code: string): Promise<'totp' | 'recovery' | null> {
  const c = code.trim().toLowerCase();
  if (/^\d{6}$/.test(c) && u.totp_secret) {
    const sec = open(u.totp_secret); if (!sec) return null;
    const step = matchStep(sec, c); if (step == null) return null;
    const r = await exec(`UPDATE users SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)`, [u.id, step]);
    return r.affectedRows ? 'totp' : null;                                   // the same code a second time
  }
  if (/^[a-z2-7]{5}-?[a-z2-7]{5}$/.test(c)) {
    const h = sha256(`rc:${c.includes('-') ? c : `${c.slice(0, 5)}-${c.slice(5)}`}`);
    const list: string[] = JSON.parse(u.totp_recovery || '[]'); if (!list.includes(h)) return null;
    const r = await exec(`UPDATE users SET totp_recovery = $2 WHERE id = $1 AND totp_recovery = $3`, [u.id, JSON.stringify(list.filter((x) => x !== h)), u.totp_recovery]);
    return r.affectedRows ? 'recovery' : null;
  }
  return null;
}
function otpauth(secret: string, account: string, issuer: string) {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP}`;
}
async function setupPayload(u: any) {
  const secret = base32(crypto.randomBytes(20));
  await exec(`UPDATE users SET totp_secret = $2, totp_enabled_at = NULL WHERE id = $1`, [u.id, seal(secret)]);
  const org = u.org_id ? await queryOne(`SELECT COALESCE(brand_app_name, name) AS n FROM organizations WHERE id = $1`, [u.org_id]) : null;
  const uri = otpauth(secret, u.email, org?.n || 'Robokalam OS');
  const QR = (await import('qrcode')).default;
  return { secret: secret.replace(/(.{4})/g, '$1 ').trim(), otpauth_url: uri, qr_svg: await QR.toString(uri, { type: 'svg', margin: 1, width: 200 }) };
}

type StartSession = (req: Request, res: Response, u: { id: string; org_id: string | null; email: string }, method: string, extra?: Record<string, unknown>) => Promise<void>;
export function mfaRouter(startSession: StartSession) {
  const r = Router();
  const code = z.string().trim().min(6, 'Enter the 6-digit code.').max(12);
  // ---- during sign-in
  r.post('/verify', limit('mfa', 20), wrap(async (req, res) => {
    const b = parse(z.object({ mfa_token: z.string().min(20).max(2000), code }), req.body);
    const u = await readPass(b.mfa_token, 'verify');
    const used = await useCode(u, b.code);
    if (!used) { await failedTry(u, req); throw new AppError(401, 'INVALID_CODE', 'That code is not right. Check the time on your phone, or use a recovery code.'); }
    const left = used === 'recovery' ? JSON.parse((await queryOne(`SELECT totp_recovery FROM users WHERE id = $1`, [u.id]))?.totp_recovery || '[]').length : null;
    await startSession(req, res, u, used === 'recovery' ? 'password+recovery_code' : 'password+authenticator', left != null ? { recovery_codes_left: left } : {});
  }));
  r.post('/setup/start', limit('mfa', 20), wrap(async (req, res) => {
    const b = parse(z.object({ mfa_token: z.string().min(20).max(2000) }), req.body);
    const u = await readPass(b.mfa_token, 'setup');
    if (u.totp_enabled_at) throw conflict('Two-step sign-in is already on. Sign in again.', 'MFA_ON');
    ok(res, await setupPayload(u));
  }));
  r.post('/setup/finish', limit('mfa', 20), wrap(async (req, res) => {
    const b = parse(z.object({ mfa_token: z.string().min(20).max(2000), code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from the app.') }), req.body);
    const u = await readPass(b.mfa_token, 'setup');
    if (!u.totp_secret || u.totp_enabled_at) throw badRequest('Start the set-up again.');
    if (!(await useCode(u, b.code))) { await failedTry(u, req); throw new AppError(401, 'INVALID_CODE', 'That code is not right. Check that the phone\'s time is set automatically, and try the newest code.'); }
    const rc = newRecovery();
    await exec(`UPDATE users SET totp_enabled_at = NOW(3), totp_recovery = $2 WHERE id = $1`, [u.id, JSON.stringify(rc.hashes)]);
    await audit({ orgId: u.org_id, actor: { id: u.id, email: u.email }, action: 'auth.mfa_enabled', entityType: 'user', entityId: u.id, req });
    await startSession(req, res, u, 'password+authenticator', { recovery_codes: rc.codes });
  }));
  // ---- from the account page (signed in)
  r.get('/status', authenticate, wrap(async (req, res) => {
    const u = await queryOne(`SELECT u.totp_enabled_at, u.totp_recovery, o.mfa_required FROM users u LEFT JOIN organizations o ON o.id = u.org_id WHERE u.id = $1`, [req.user!.id]);
    ok(res, { enabled: !!u?.totp_enabled_at, enabled_at: u?.totp_enabled_at ?? null, recovery_codes_left: u?.totp_enabled_at ? JSON.parse(u.totp_recovery || '[]').length : 0,
      required_by_org: !!Number(u?.mfa_required ?? 0) && (await isStaff(req.user!.id)) });
  }));
  r.post('/enable/start', authenticate, limit('mfa', 20), wrap(async (req, res) => {
    const u = await queryOne(`SELECT id, org_id, email, totp_enabled_at FROM users WHERE id = $1`, [req.user!.id]);
    if (u.totp_enabled_at) throw conflict('Two-step sign-in is already on.', 'MFA_ON');
    ok(res, await setupPayload(u));
  }));
  r.post('/enable/finish', authenticate, limit('mfa', 20), wrap(async (req, res) => {
    const b = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from the app.') }), req.body);
    const u = await queryOne(`SELECT id, org_id, email, totp_secret, totp_enabled_at, totp_recovery, totp_last_step FROM users WHERE id = $1`, [req.user!.id]);
    if (!u.totp_secret || u.totp_enabled_at) throw badRequest('Start the set-up again.');
    if (!(await useCode(u, b.code))) throw new AppError(401, 'INVALID_CODE', 'That code is not right. Check that the phone\'s time is set automatically, and try the newest code.');
    const rc = newRecovery();
    await exec(`UPDATE users SET totp_enabled_at = NOW(3), totp_recovery = $2 WHERE id = $1`, [u.id, JSON.stringify(rc.hashes)]);
    await audit({ orgId: u.org_id, actor: req.user, action: 'auth.mfa_enabled', entityType: 'user', entityId: u.id, req });
    ok(res, { enabled: true, recovery_codes: rc.codes });
  }));
  r.post('/recovery-codes', authenticate, limit('mfa', 10), wrap(async (req, res) => {
    const b = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from the app.') }), req.body);
    const u = await queryOne(`SELECT id, org_id, totp_secret, totp_enabled_at, totp_recovery, totp_last_step FROM users WHERE id = $1`, [req.user!.id]);
    if (!u.totp_enabled_at) throw badRequest('Two-step sign-in is off.');
    if ((await useCode(u, b.code)) !== 'totp') throw new AppError(401, 'INVALID_CODE', 'That code is not right.');
    const rc = newRecovery();
    await exec(`UPDATE users SET totp_recovery = $2 WHERE id = $1`, [u.id, JSON.stringify(rc.hashes)]);
    await audit({ orgId: u.org_id, actor: req.user, action: 'auth.mfa_recovery_codes', entityType: 'user', entityId: u.id, req });
    ok(res, { recovery_codes: rc.codes });
  }));
  r.post('/disable', authenticate, limit('mfa', 10), wrap(async (req, res) => {
    const b = parse(z.object({ password: z.string().min(1).max(200), code: z.string().trim().min(6).max(12) }), req.body);
    const u = await queryOne(`SELECT u.id, u.org_id, u.email, u.password_hash, u.totp_secret, u.totp_enabled_at, u.totp_recovery, u.totp_last_step, o.mfa_required FROM users u LEFT JOIN organizations o ON o.id = u.org_id WHERE u.id = $1`, [req.user!.id]);
    if (!u.totp_enabled_at) throw badRequest('Two-step sign-in is already off.');
    if (Number(u.mfa_required ?? 0) && (await isStaff(u.id))) throw conflict('Your organization requires two-step sign-in for your role. To move it to a new phone, use "New recovery codes" or ask an admin to reset it.', 'MFA_REQUIRED');
    if (!(await verifyPassword(b.password, u.password_hash))) throw new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect password.');
    if (!(await useCode(u, b.code))) throw new AppError(401, 'INVALID_CODE', 'That code is not right.');
    await exec(`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_recovery = NULL, totp_last_step = NULL WHERE id = $1`, [u.id]);
    await audit({ orgId: u.org_id, actor: req.user, action: 'auth.mfa_disabled', entityType: 'user', entityId: u.id, req });
    ok(res, { enabled: false });
  }));
  return r;
}

/** An admin resets a colleague's two-step sign-in (lost phone and no recovery codes). They set it up again at their next sign-in. */
export async function resetUserMfa(userId: string) {
  await exec(`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_recovery = NULL, totp_last_step = NULL WHERE id = $1`, [userId]);
  forgetUser(userId);
}

/** Organization settings: require two-step sign-in for staff, see who has set it up, reset a colleague's. Mounted at /api/security. */
export const mfaAdmin = Router();
mfaAdmin.use(authenticate);
const orgAdmin = requirePerm('org:manage');
mfaAdmin.get('/two-step', requireOrg, orgAdmin, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const o = await queryOne(`SELECT mfa_required FROM organizations WHERE id = $1`, [orgId]);
  const staff = await query(`SELECT DISTINCT u.id, u.full_name, u.email, u.totp_enabled_at FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE u.org_id = $1 AND u.deleted_at IS NULL AND u.status = 'active' AND r.code IN (${STAFF_ROLES.map((x) => `'${x}'`).join(',')}) ORDER BY u.full_name`, [orgId]);
  ok(res, { required: !!Number(o?.mfa_required ?? 0), staff: staff.map((s: any) => ({ id: s.id, full_name: s.full_name, email: s.email, enabled: !!s.totp_enabled_at })) });
}));
mfaAdmin.put('/two-step', requireOrg, orgAdmin, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ required: z.boolean() }), req.body);
  if (b.required) {
    const me = await queryOne(`SELECT totp_enabled_at FROM users WHERE id = $1`, [req.user!.id]);
    if (!me?.totp_enabled_at && (await isStaff(req.user!.id))) throw conflict('Turn on two-step sign-in for your own account first (Account page), so you are not stopped at your next sign-in.', 'SET_UP_FIRST');
  }
  await exec(`UPDATE organizations SET mfa_required = $2 WHERE id = $1`, [orgId, b.required ? 1 : 0]);
  await audit({ orgId, actor: req.user, action: 'org.mfa_required', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { required: b.required });
}));
mfaAdmin.post('/two-step/users/:id/reset', requireOrg, orgAdmin, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = String(req.params.id);
  if (id === req.user!.id) throw badRequest('You cannot reset your own; use your recovery codes, or ask another admin.');
  const u = await queryOne(`SELECT id, email FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [id, orgId]);
  if (!u) throw new AppError(404, 'NOT_FOUND', 'User not found.');
  await resetUserMfa(id);
  await audit({ orgId, actor: req.user, action: 'auth.mfa_reset_by_admin', entityType: 'user', entityId: id, req });
  ok(res, { reset: true });
}));
