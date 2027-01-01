import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import express from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { hashPassword, sha256 as sha256Text, verifyPassword } from '../../lib/security.js';
import { notifyUsers } from '../../lib/notify.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { bytesOf, inspectFile, placeBytes, sha256 } from '../files/store.js';
import { move } from '../ops/inventory.js';
import { orgTz, partsIn, saveSettings, settingsOf } from './settings.js';

/**
 * Phase 63, operations:
 * 22. Kit barcodes: each stock item can carry a barcode; scanning (camera or a USB scanner that types) finds the item and records the move.
 * 23. Face attendance on a shared tablet: the tablet is an HR attendance machine (its machine key). An employee types their code and PIN
 *     and the tablet takes a photo. With AWS Rekognition set up the photo is compared with the enrolled one (matched = punch; no match =
 *     no punch, HR sees it). Without it, every photo waits for HR to look at it; approving makes the punch. Enrolment needs written consent.
 * 25. Branch audit checklists: a template of items (with weights, some needing a photo), one audit per branch per month, scored.
 */
export const p63OpsRouter = Router();
export const p63OpsDevice = Router();

// =============================================================================== 22. barcodes
const barcodeRe = /^[A-Za-z0-9._\-/]{3,64}$/;
p63OpsRouter.put('/barcodes/:itemId', requirePerm('inventory:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ barcode: z.string().trim().regex(barcodeRe, 'Use 3-64 letters, digits, . _ - /').nullable() }), req.body); const orgId = orgIdOf(req);
  try {
    const r: any = await exec(`UPDATE inventory_items SET barcode = $3 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.itemId), orgId, b.barcode]);
    if (!r.affectedRows) throw notFound('Item');
  } catch (e: any) { if (e?.errno === 1062) throw conflict('Another item already has this barcode.', 'BARCODE_TAKEN'); throw e; }
  ok(res, { saved: true });
}));
p63OpsRouter.get('/barcodes/:code', requirePerm('inventory:read'), wrap(async (req, res) => {
  const code = String(req.params.code).trim(); if (!barcodeRe.test(code)) throw badRequest('That is not a barcode.');
  const orgId = orgIdOf(req);
  const i = await queryOne(`SELECT id, name, sku, unit, barcode, active FROM inventory_items WHERE org_id = $1 AND (barcode = $2 OR sku = $2) ORDER BY barcode = $2 DESC LIMIT 1`, [orgId, code]);
  if (!i) throw notFound('No item has this barcode. Give it to an item first');
  const stock = await query(`SELECT s.branch_id, s.qty, b.name AS branch_name FROM inventory_stock s LEFT JOIN branches b ON b.id = s.branch_id WHERE s.item_id = $1`, [i.id]);
  ok(res, { ...i, active: !!i.active, stock: stock.map((s) => ({ branch_id: s.branch_id, branch_name: s.branch_id ? s.branch_name : 'Main store', qty: Number(s.qty) })) });
}));
p63OpsRouter.post('/barcodes/scan-move', requirePerm('inventory:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ code: z.string().trim().regex(barcodeRe), kind: z.enum(['receive', 'issue', 'return']), qty: z.number().int().min(1).max(10000).default(1),
    branch_id: z.string().uuid().or(z.literal('')).default(''), learner_id: uuid.nullish(), batch_id: uuid.nullish(), note: z.string().trim().max(300).nullish() }), req.body);
  const orgId = orgIdOf(req);
  const i = await queryOne(`SELECT id, name, active FROM inventory_items WHERE org_id = $1 AND (barcode = $2 OR sku = $2) ORDER BY barcode = $2 DESC LIMIT 1`, [orgId, b.code]);
  if (!i) throw notFound('No item has this barcode'); if (!i.active) throw conflict(`${i.name} is switched off.`, 'INACTIVE');
  if (b.branch_id && !(await queryOne(`SELECT 1 AS x FROM branches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.branch_id, orgId]))) throw notFound('Branch');
  if (b.learner_id && !(await queryOne(`SELECT 1 AS x FROM learners WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.learner_id, orgId]))) throw notFound('Learner');
  if (b.batch_id && !(await queryOne(`SELECT 1 AS x FROM batches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.batch_id, orgId]))) throw notFound('Batch');
  const qty = b.kind === 'issue' ? -b.qty : b.qty;
  const left = await tx((db) => move(db, { orgId, itemId: i.id, branchId: b.branch_id, kind: b.kind, qty, learnerId: b.learner_id ?? null, batchId: b.batch_id ?? null, note: b.note ? `${b.note} (scanned)` : 'Scanned', userId: req.user!.id }));
  ok(res, { item: { id: i.id, name: i.name }, kind: b.kind, qty: b.qty, stock_now: left });
}));

// =============================================================================== 23. face attendance
type FaceCompare = (source: Buffer, target: Buffer) => Promise<{ ok: true; similarity: number } | { ok: false; message: string }>;
const hmac = (k: Buffer | string, s: string) => crypto.createHmac('sha256', k).update(s).digest();
/** AWS Rekognition CompareFaces, signed with Signature V4 (no SDK needed). */
const rekognition: FaceCompare = async (source, target) => {
  const region = env.FACE_AWS_REGION; const key = env.FACE_AWS_KEY_ID; const secret = env.FACE_AWS_SECRET;
  if (!(region && key && secret)) return { ok: false, message: 'Face matching is not set up.' };
  const host = env.FACE_AWS_ENDPOINT ? new URL(env.FACE_AWS_ENDPOINT).host : `rekognition.${region}.amazonaws.com`;
  const base = env.FACE_AWS_ENDPOINT ? env.FACE_AWS_ENDPOINT.replace(/\/$/, '') : `https://${host}`;
  const body = JSON.stringify({ SourceImage: { Bytes: source.toString('base64') }, TargetImage: { Bytes: target.toString('base64') }, SimilarityThreshold: 50 });
  const now = new Date(); const amz = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); const day = amz.slice(0, 8);
  const headers: Record<string, string> = { 'content-type': 'application/x-amz-json-1.1', host, 'x-amz-date': amz, 'x-amz-target': 'RekognitionService.CompareFaces' };
  const names = Object.keys(headers).sort();
  const canonical = ['POST', '/', '', ...names.map((n) => `${n}:${headers[n]}`), '', names.join(';'), crypto.createHash('sha256').update(body).digest('hex')].join('\n');
  const scope = `${day}/${region}/rekognition/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, crypto.createHash('sha256').update(canonical).digest('hex')].join('\n');
  const sig = crypto.createHmac('sha256', hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 'rekognition'), 'aws4_request')).update(toSign).digest('hex');
  try {
    const r = await fetch(`${base}/`, { method: 'POST', body, signal: AbortSignal.timeout(15_000), headers: { ...headers, Authorization: `AWS4-HMAC-SHA256 Credential=${key}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` } });
    const jb: any = await r.json().catch(() => null);
    if (!r.ok) return { ok: false, message: String(jb?.message ?? jb?.Message ?? `HTTP ${r.status}`).slice(0, 250) };
    const best = Math.max(0, ...((jb?.FaceMatches ?? []) as any[]).map((m) => Number(m?.Similarity) || 0));
    return { ok: true, similarity: Math.round(best * 100) / 100 };
  } catch (e: any) { return { ok: false, message: String(e?.message ?? 'Network error').slice(0, 200) }; }
};
let faceCompare: FaceCompare = rekognition;
export function setFaceCompare(f: FaceCompare | null) { faceCompare = f ?? rekognition; }
export const faceConfigured = () => !!(env.FACE_AWS_REGION && env.FACE_AWS_KEY_ID && env.FACE_AWS_SECRET) || faceCompare !== rekognition;

const photo = z.string().min(100, 'Send the photo.').max(6_000_000, 'The photo is too large (max 4 MB).');
function decodePhoto(b64: string) {
  const buf = Buffer.from(b64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
  const info = inspectFile('photo.jpg', buf);   // checks the real type from the bytes
  if (!['image/jpeg', 'image/png'].includes(info.mime)) throw badRequest('Send a JPEG or PNG photo.');
  return { buf, mime: info.mime };
}
async function storePhoto(db: Db | undefined, orgId: string, ownerType: 'hr_face' | 'branch_audit', ownerId: string, buf: Buffer, mime: string, by: string | null) {
  const id = newId(); const at = await placeBytes(orgId, 'files', id, buf, mime);
  await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key, owner_type, owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, orgId, by, `${ownerType}-${Date.now()}.${mime === 'image/png' ? 'png' : 'jpg'}`, mime, buf.length, sha256(buf), at.data, at.storage, at.storage_key, ownerType, ownerId], db);
  return id;
}
const hrManage = requirePerm('hr:manage');
p63OpsRouter.get('/face/settings', requirePerm('hr:read'), wrap(async (req, res) => {
  const s = await settingsOf(orgIdOf(req)); ok(res, { on: s.face_on, threshold: s.face_threshold, matching_configured: faceConfigured() });
}));
p63OpsRouter.put('/face/settings', hrManage, wrap(async (req, res) => {
  const b = parse(z.object({ on: z.boolean(), threshold: z.number().min(70).max(99.9) }), req.body);
  await saveSettings(orgIdOf(req), req.user!.id, { face_on: b.on, face_threshold: b.threshold }); ok(res, { saved: true });
}));
p63OpsRouter.get('/face/profiles', requirePerm('hr:read'), wrap(async (req, res) => {
  ok(res, await query(`SELECT p.user_id, u.full_name, e.employee_code, p.consent_at, p.created_at FROM hr_face_profiles p JOIN users u ON u.id = p.user_id LEFT JOIN hr_employees e ON e.user_id = p.user_id AND e.org_id = p.org_id WHERE p.org_id = $1 ORDER BY u.full_name`, [orgIdOf(req)]));
}));
p63OpsRouter.post('/face/profiles', hrManage, express.json({ limit: '7mb' }), wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, photo, pin: z.string().regex(/^\d{4,6}$/, 'The PIN is 4 to 6 digits.'), consent: z.literal(true, { message: 'The employee must agree to face attendance in writing first.' }) }), req.body);
  const orgId = orgIdOf(req);
  const e = await queryOne(`SELECT e.user_id, e.employee_code FROM hr_employees e WHERE e.user_id = $1 AND e.org_id = $2 AND e.status <> 'exited'`, [b.user_id, orgId]); if (!e) throw notFound('Employee');
  const { buf, mime } = decodePhoto(b.photo);
  await tx(async (db) => {
    const old = await queryOne(`SELECT file_id FROM hr_face_profiles WHERE user_id = $1 FOR UPDATE`, [b.user_id], db);
    const fileId = await storePhoto(db, orgId, 'hr_face', b.user_id, buf, mime, req.user!.id);
    await exec(`INSERT INTO hr_face_profiles (user_id, org_id, file_id, pin_hash, consent_at, created_by) VALUES ($1,$2,$3,$4,NOW(3),$5) ON DUPLICATE KEY UPDATE file_id = VALUES(file_id), pin_hash = VALUES(pin_hash), consent_at = VALUES(consent_at)`,
      [b.user_id, orgId, fileId, await hashPassword(b.pin), req.user!.id], db);
    if (old?.file_id) await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1`, [old.file_id], db);
  });
  await audit({ orgId, actor: req.user, action: 'hr.face_enrolled', entityType: 'user', entityId: b.user_id, req });
  ok(res, { enrolled: true, employee_code: e.employee_code }, undefined, 201);
}));
p63OpsRouter.delete('/face/profiles/:userId', hrManage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const uid = parse(uuid, req.params.userId);
  const p = await queryOne(`SELECT file_id FROM hr_face_profiles WHERE user_id = $1 AND org_id = $2`, [uid, orgId]); if (!p) throw notFound('Face profile');
  await tx(async (db) => { await exec(`DELETE FROM hr_face_profiles WHERE user_id = $1`, [uid], db); await exec(`UPDATE files SET deleted_at = NOW(3), data = NULL WHERE id = $1`, [p.file_id], db); });
  await audit({ orgId, actor: req.user, action: 'hr.face_removed', entityType: 'user', entityId: uid, req });
  ok(res, { removed: true });
}));
p63OpsRouter.get('/face/checks', requirePerm('hr:read'), wrap(async (req, res) => {
  const st = parse(z.enum(['review', 'no_match', 'matched', 'approved', 'rejected', 'all']).default('review'), req.query.status ?? 'review');
  const p: unknown[] = [orgIdOf(req)]; if (st !== 'all') p.push(st);
  ok(res, await query(`SELECT c.id, c.user_id, u.full_name, c.similarity, c.result, c.error, c.at, c.reviewed_at, r.full_name AS reviewed_by_name, d.name AS device_name FROM hr_face_checks c JOIN users u ON u.id = c.user_id
      LEFT JOIN users r ON r.id = c.reviewed_by LEFT JOIN hr_devices d ON d.id = c.device_id WHERE c.org_id = $1 ${st !== 'all' ? 'AND c.result = $2' : ''} ORDER BY c.at DESC LIMIT 200`, p));
}));
p63OpsRouter.get('/face/photo/:kind/:id', requirePerm('hr:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const fileId = req.params.kind === 'enrolled' ? (await queryOne(`SELECT file_id FROM hr_face_profiles WHERE user_id = $1 AND org_id = $2`, [id, orgId]))?.file_id
    : (await queryOne(`SELECT file_id FROM hr_face_checks WHERE id = $1 AND org_id = $2`, [id, orgId]))?.file_id;
  const f = fileId ? await queryOne(`SELECT mime_type, data, storage_key FROM files WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [fileId, orgId]) : null;
  const buf = f ? await bytesOf(f) : null; if (!buf) throw notFound('Photo');
  res.setHeader('Content-Type', f!.mime_type); res.setHeader('Cache-Control', 'private, no-store'); res.end(buf);
}));
async function punchFor(orgId: string, userId: string, deviceId: string | null, at: Date) {
  const e = await queryOne(`SELECT employee_code FROM hr_employees WHERE user_id = $1 AND org_id = $2`, [userId, orgId]); if (!e) return null;
  const { takePunches } = await import('../hr/places.js');
  return takePunches(orgId, deviceId, [{ user: e.employee_code, at: at.toISOString() }], null);
}
p63OpsRouter.post('/face/checks/:id/decide', hrManage, wrap(async (req, res) => {
  const b = parse(z.object({ approve: z.boolean() }), req.body); const orgId = orgIdOf(req);
  const c = await queryOne(`SELECT * FROM hr_face_checks WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!c) throw notFound('Check');
  if (!['review', 'no_match'].includes(c.result)) throw conflict('This check is already settled.', 'SETTLED');
  const r: any = await exec(`UPDATE hr_face_checks SET result = $2, reviewed_by = $3, reviewed_at = NOW(3) WHERE id = $1 AND result IN ('review','no_match')`, [c.id, b.approve ? 'approved' : 'rejected', req.user!.id]);
  if (!r.affectedRows) throw conflict('This check is already settled.', 'SETTLED');
  const punch = b.approve ? await punchFor(orgId, c.user_id, c.device_id, new Date(c.at)) : null;
  await audit({ orgId, actor: req.user, action: b.approve ? 'hr.face_check_approved' : 'hr.face_check_rejected', entityType: 'user', entityId: c.user_id, next: { check: c.id }, req });
  ok(res, { result: b.approve ? 'approved' : 'rejected', punch });
}));
// the tablet: the HR machine key is the credential (no staff login on a shared device)
const attempts = new Map<string, { n: number; until: number }>();
p63OpsDevice.post('/hr-device/face-punch', limit('face punch', 60), express.json({ limit: '7mb' }), wrap(async (req, res) => {
  const key = String(req.get('x-device-key') ?? ''); if (!key.startsWith('rkdev_')) throw unauthorized('Send the machine key in the X-Device-Key header.');
  const dev = await queryOne(`SELECT id, org_id, active FROM hr_devices WHERE key_hash = $1`, [sha256Text(key)]);
  if (!dev || !dev.active) throw unauthorized('Unknown or switched-off machine key.');
  const b = parse(z.object({ code: z.string().trim().min(1).max(40), pin: z.string().regex(/^\d{4,6}$/), photo }), req.body);
  const s = await settingsOf(dev.org_id); if (!s.face_on) throw forbidden('Face attendance is switched off.');
  const lockKey = `${dev.org_id}:${b.code.toLowerCase()}`; const lock = attempts.get(lockKey);
  if (lock && lock.n >= 5 && lock.until > Date.now()) throw forbidden('Too many wrong PINs. Try again in 15 minutes or ask HR.');
  const emp = await queryOne(`SELECT e.user_id, u.full_name, p.pin_hash, p.file_id FROM hr_employees e JOIN users u ON u.id = e.user_id LEFT JOIN hr_face_profiles p ON p.user_id = e.user_id
      WHERE e.org_id = $1 AND e.status <> 'exited' AND (LOWER(e.employee_code) = LOWER($2) OR LOWER(e.device_user_id) = LOWER($2)) LIMIT 1`, [dev.org_id, b.code]);
  if (!emp?.pin_hash || !(await verifyPassword(b.pin, emp.pin_hash))) {
    const n = (lock && lock.until > Date.now() ? lock.n : 0) + 1; attempts.set(lockKey, { n, until: Date.now() + 15 * 60_000 });
    throw unauthorized('Code or PIN not right, or this person is not enrolled for face attendance.');
  }
  attempts.delete(lockKey);
  const { buf, mime } = decodePhoto(b.photo);
  await exec(`UPDATE hr_devices SET last_seen_at = NOW(3) WHERE id = $1`, [dev.id]);
  let result: 'matched' | 'no_match' | 'review' = 'review'; let similarity: number | null = null; let error: string | null = null;
  if (faceConfigured()) {
    const enrolled = await queryOne(`SELECT data, storage_key FROM files WHERE id = $1`, [emp.file_id]); const src = await bytesOf(enrolled);
    const r = src ? await faceCompare(src, buf) : { ok: false as const, message: 'The enrolled photo is missing.' };
    if (r.ok) { similarity = r.similarity; result = r.similarity >= s.face_threshold ? 'matched' : 'no_match'; } else error = r.message;   // a provider error goes to HR review, never a silent punch
  }
  const id = newId(); const at = new Date();
  const fileId = await storePhoto(undefined, dev.org_id, 'hr_face', emp.user_id, buf, mime, emp.user_id);   // the employee took their own photo
  await exec(`INSERT INTO hr_face_checks (id, org_id, user_id, device_id, file_id, similarity, result, error, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, dev.org_id, emp.user_id, dev.id, fileId, similarity, result, error, at]);
  const punch = result === 'matched' ? await punchFor(dev.org_id, emp.user_id, dev.id, at) : null;
  if (result !== 'matched') {
    const hr = await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id WHERE u.org_id = $1 AND u.status = 'active' AND p.code = 'hr:manage' LIMIT 20`, [dev.org_id]);
    if (result === 'no_match') await notifyUsers(undefined as any, { orgId: dev.org_id, userIds: hr.map((h) => h.id), kind: 'hr', title: `Face did not match: ${emp.full_name}`, body: `Similarity ${similarity}%. No punch was made; check the photo.`, link: '/hrms/attendance?tab=face' });
  }
  const first = String(emp.full_name).split(/\s+/)[0];
  ok(res, { result, name: first, similarity, punched: !!punch?.stored,
    message: result === 'matched' ? `Thank you, ${first}. Attendance marked.` : result === 'no_match' ? `Sorry ${first}, the photo did not match. HR will check it.` : `Thank you, ${first}. HR will confirm this photo, then your attendance is marked.` });
}));

// =============================================================================== 25. branch audits
const auditItems = z.array(z.object({ key: z.string().trim().regex(/^[a-z0-9_]{2,40}$/), label: z.string().trim().min(2).max(200), weight: z.number().int().min(1).max(10).default(1), photo: z.boolean().default(false) })).min(1).max(100)
  .refine((a) => new Set(a.map((x) => x.key)).size === a.length, 'Each item key once.');
const auditRead = requireAnyPerm('ops:audit', 'ops:read');
p63OpsRouter.get('/audit-templates', auditRead, wrap(async (req, res) => {
  ok(res, (await query(`SELECT id, name, items, status, created_at FROM audit_templates WHERE org_id = $1 AND status = 'active' ORDER BY name`, [orgIdOf(req)])).map((t) => ({ ...t, items: typeof t.items === 'string' ? JSON.parse(t.items) : t.items })));
}));
p63OpsRouter.post('/audit-templates', requirePerm('org:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(120), items: auditItems }), req.body); const id = newId();
  await exec(`INSERT INTO audit_templates (id, org_id, name, items, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, orgIdOf(req), b.name, JSON.stringify(b.items), req.user!.id]); ok(res, { id }, undefined, 201);
}));
p63OpsRouter.put('/audit-templates/:id', requirePerm('org:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(120), items: auditItems }), req.body);
  const r: any = await exec(`UPDATE audit_templates SET name = $3, items = $4 WHERE id = $1 AND org_id = $2 AND status = 'active'`, [parse(uuid, req.params.id), orgIdOf(req), b.name, JSON.stringify(b.items)]);
  if (!r.affectedRows) throw notFound('Template'); ok(res, { saved: true });
}));
p63OpsRouter.delete('/audit-templates/:id', requirePerm('org:manage'), wrap(async (req, res) => {
  const r: any = await exec(`UPDATE audit_templates SET status = 'archived' WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!r.affectedRows) throw notFound('Template'); ok(res, { archived: true });
}));
function canAuditBranch(req: Request, branchId: string) {
  const a = req.user!.access; if (a.orgWide || req.user!.isSuperAdmin || a.branchIds.includes(branchId)) return; throw forbidden('You can only audit your own branches.');
}
export function scoreAudit(items: { key: string; weight: number; photo: boolean }[], answers: Record<string, { ok?: boolean; file_id?: string | null }>) {
  let total = 0; let got = 0; const missing: string[] = [];
  for (const it of items) { total += it.weight; const a = answers[it.key]; if (!a || typeof a.ok !== 'boolean') { missing.push(it.key); continue; } if (it.photo && !a.file_id) { missing.push(it.key); continue; } if (a.ok) got += it.weight; }
  return { score: total ? Math.round((got / total) * 10000) / 100 : 0, missing };
}
p63OpsRouter.get('/audits', auditRead, wrap(async (req, res) => {
  const q = parse(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }), req.query); const orgId = orgIdOf(req);
  const month = q.month ?? partsIn(new Date(), await orgTz(orgId)).ymd.slice(0, 7);
  const a = req.user!.access; const p: unknown[] = [orgId, month]; let w = '';
  if (!a.orgWide && !req.user!.isSuperAdmin) { if (!a.branchIds.length) return void ok(res, { month, rows: [], branches: [] }); w = ` AND br.id IN (${a.branchIds.map((b) => { p.push(b); return `$${p.length}`; }).join(',')})`; }
  const bp: unknown[] = [orgId]; const bw = w ? ` AND br.id IN (${a.branchIds.map((x) => { bp.push(x); return `$${bp.length}`; }).join(',')})` : '';
  const branches = await query(`SELECT br.id, br.name FROM branches br WHERE br.org_id = $1 AND br.deleted_at IS NULL ${bw} ORDER BY br.name`, bp);
  const rows = await query(`SELECT ba.id, ba.branch_id, br.name AS branch_name, ba.template_id, t.name AS template_name, ba.month, ba.score, ba.status, ba.submitted_at, u.full_name AS auditor_name FROM branch_audits ba
      JOIN branches br ON br.id = ba.branch_id JOIN audit_templates t ON t.id = ba.template_id JOIN users u ON u.id = ba.auditor_id WHERE ba.org_id = $1 AND ba.month = $2 ${w} ORDER BY br.name, t.name`, p);
  ok(res, { month, rows, branches });
}));
p63OpsRouter.post('/audits', requirePerm('ops:audit'), wrap(async (req, res) => {
  const b = parse(z.object({ branch_id: uuid, template_id: uuid, month: z.string().regex(/^\d{4}-\d{2}$/).optional() }), req.body); const orgId = orgIdOf(req);
  canAuditBranch(req, b.branch_id);
  if (!(await queryOne(`SELECT 1 AS x FROM branches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.branch_id, orgId]))) throw notFound('Branch');
  if (!(await queryOne(`SELECT 1 AS x FROM audit_templates WHERE id = $1 AND org_id = $2 AND status = 'active'`, [b.template_id, orgId]))) throw notFound('Template');
  const month = b.month ?? partsIn(new Date(), await orgTz(orgId)).ymd.slice(0, 7);
  const have = await queryOne(`SELECT id FROM branch_audits WHERE org_id = $1 AND branch_id = $2 AND template_id = $3 AND month = $4`, [orgId, b.branch_id, b.template_id, month]);
  if (have) return void ok(res, { id: have.id, existing: true });
  const id = newId();
  await exec(`INSERT INTO branch_audits (id, org_id, branch_id, template_id, month, auditor_id, answers) VALUES ($1,$2,$3,$4,$5,$6,'{}')`, [id, orgId, b.branch_id, b.template_id, month, req.user!.id]);
  ok(res, { id, existing: false }, undefined, 201);
}));
async function ownAudit(req: Request, id: string) {
  const a = await queryOne(`SELECT ba.*, t.items, t.name AS template_name, br.name AS branch_name FROM branch_audits ba JOIN audit_templates t ON t.id = ba.template_id JOIN branches br ON br.id = ba.branch_id WHERE ba.id = $1 AND ba.org_id = $2`, [id, orgIdOf(req)]);
  if (!a) throw notFound('Audit'); canAuditBranch(req, a.branch_id);
  return { ...a, items: typeof a.items === 'string' ? JSON.parse(a.items) : a.items, answers: typeof a.answers === 'string' ? JSON.parse(a.answers) : (a.answers ?? {}) };
}
p63OpsRouter.get('/audits/:id', auditRead, wrap(async (req, res) => ok(res, await ownAudit(req, parse(uuid, req.params.id)))));
p63OpsRouter.put('/audits/:id', requirePerm('ops:audit'), wrap(async (req, res) => {
  const b = parse(z.object({ answers: z.record(z.string().regex(/^[a-z0-9_]{2,40}$/), z.object({ ok: z.boolean(), note: z.string().trim().max(500).nullish() })) }), req.body);
  const a = await ownAudit(req, parse(uuid, req.params.id)); if (a.status === 'submitted') throw conflict('This audit is submitted.', 'SUBMITTED');
  const keys = new Set(a.items.map((i: any) => i.key)); const merged = { ...a.answers };
  for (const [k, v] of Object.entries(b.answers)) { if (!keys.has(k)) throw badRequest(`Unknown item ${k}.`); merged[k] = { ...(merged[k] ?? {}), ok: v.ok, note: v.note ?? null }; }
  const sc = scoreAudit(a.items, merged);
  await exec(`UPDATE branch_audits SET answers = $2, score = $3 WHERE id = $1`, [a.id, JSON.stringify(merged), sc.score]);
  ok(res, { saved: true, ...sc });
}));
p63OpsRouter.post('/audits/:id/photo/:key', requirePerm('ops:audit'), express.json({ limit: '7mb' }), wrap(async (req, res) => {
  const b = parse(z.object({ photo }), req.body); const a = await ownAudit(req, parse(uuid, req.params.id)); const key = String(req.params.key);
  if (a.status === 'submitted') throw conflict('This audit is submitted.', 'SUBMITTED');
  if (!a.items.some((i: any) => i.key === key)) throw notFound('Item');
  const { buf, mime } = decodePhoto(b.photo); const fileId = await storePhoto(undefined, a.org_id, 'branch_audit', a.id, buf, mime, req.user!.id);
  const merged = { ...a.answers, [key]: { ...(a.answers[key] ?? {}), file_id: fileId } }; const sc = scoreAudit(a.items, merged);
  await exec(`UPDATE branch_audits SET answers = $2, score = $3 WHERE id = $1`, [a.id, JSON.stringify(merged), sc.score]);
  ok(res, { file_id: fileId, ...sc });
}));
p63OpsRouter.get('/audits/:id/photo/:fileId', auditRead, wrap(async (req, res) => {
  const a = await ownAudit(req, parse(uuid, req.params.id));
  const f = await queryOne(`SELECT mime_type, data, storage_key FROM files WHERE id = $1 AND owner_type = 'branch_audit' AND owner_id = $2 AND deleted_at IS NULL`, [parse(uuid, req.params.fileId), a.id]);
  const buf = f ? await bytesOf(f) : null; if (!buf) throw notFound('Photo');
  res.setHeader('Content-Type', f!.mime_type); res.setHeader('Cache-Control', 'private, max-age=300'); res.end(buf);
}));
p63OpsRouter.post('/audits/:id/submit', requirePerm('ops:audit'), wrap(async (req, res) => {
  const a = await ownAudit(req, parse(uuid, req.params.id)); if (a.status === 'submitted') throw conflict('Already submitted.', 'SUBMITTED');
  const sc = scoreAudit(a.items, a.answers);
  if (sc.missing.length) throw badRequest(`Answer every item first (${sc.missing.length} left, photos included).`, sc.missing.map((k) => ({ field: k, message: 'Not answered or photo missing.' })));
  await exec(`UPDATE branch_audits SET status = 'submitted', submitted_at = NOW(3), score = $2 WHERE id = $1`, [a.id, sc.score]);
  await audit({ orgId: a.org_id, actor: req.user, action: 'ops.branch_audit_submitted', entityType: 'branch', entityId: a.branch_id, next: { audit: a.id, score: sc.score, month: a.month }, req });
  ok(res, { submitted: true, score: sc.score });
}));
