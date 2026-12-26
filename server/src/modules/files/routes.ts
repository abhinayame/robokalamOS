import express, { Router, type Request } from 'express';
import { env } from '../../config/env.js';
import { Params, exec, newId, queryOne } from '../../db/pool.js';
import { learnerScope } from '../../lib/scope.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg } from '../../middleware/auth.js';
import { openRoom } from '../classroom/access.js';
import { ALLOWED, VIDEO, bytesOf, inspectFile, placeBytes, sanitizeName, sha256 } from './store.js';
import { deleteObject, headObject, getObject, objectKey, presign, storeOn } from '../../lib/objstore.js';

const router = Router();
router.use(requireOrg);

/**
 * Raw upload: `POST /api/files?name=report.pdf` with the file bytes as the body
 * (Content-Type: application/octet-stream). Type is verified from content; size is capped.
 */
router.post('/',
  limit('upload', 40),
  requireAnyPerm('classroom:manage', 'classroom:interact', 'lms:learn', 'expense:manage'),   // Phase 55: expense receipts
  express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }),
  wrap(async (req, res) => {
    const name = sanitizeName(String(req.query.name ?? ''));
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw badRequest('Send the file bytes as the request body.');
    const info = inspectFile(name, buf);
    const id = newId();
    const at = await placeBytes(orgIdOf(req), 'files', id, buf, info.mime);
    await exec(
      `INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, orgIdOf(req), req.user!.id, name, info.mime, buf.length, sha256(buf), at.data, at.storage, at.storage_key]);
    await audit({ orgId: orgIdOf(req), actor: req.user, action: 'file.uploaded', entityType: 'file', entityId: id, next: { name, size: buf.length, mime: info.mime }, req });
    ok(res, { id, name, size: buf.length, mime: info.mime, kind: info.kind }, undefined, 201);
  }));

router.get('/allowed', requireAnyPerm('classroom:read', 'classroom:manage', 'classroom:interact', 'lms:learn'), (_req, res) => ok(res, { extensions: Object.keys(ALLOWED), max_mb: env.UPLOAD_MAX_MB,
  video: { enabled: storeOn(), extensions: Object.keys(VIDEO), max_mb: env.VIDEO_MAX_MB } }));

/**
 * Phase 46: start a video upload. The browser then PUTs the file to `upload_url` (valid 30 minutes, this one object only) and calls
 * `/complete`. Until then the file is `pending` and nobody can open it; unfinished uploads are removed by the daily clean-up.
 */
router.post('/video', limit('upload', 40), requireAnyPerm('classroom:manage', 'classroom:interact', 'lms:learn'), wrap(async (req, res) => {
  if (!storeOn()) throw conflict('Videos need file storage (a bucket) to be set up by the administrator. You can add a YouTube or Drive link instead.', 'STORAGE_OFF');
  const name = sanitizeName(String(req.body?.name ?? '')); const size = Number(req.body?.size);
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const spec = VIDEO[ext]; if (!spec) throw badRequest(`Use a video file: ${Object.keys(VIDEO).join(', ')}.`);
  if (!Number.isInteger(size) || size <= 0) throw badRequest('Send the file size in bytes.');
  if (size > env.VIDEO_MAX_MB * 1024 * 1024) throw badRequest(`Videos can be up to ${env.VIDEO_MAX_MB} MB. Trim it or lower the quality and try again.`);
  const orgId = orgIdOf(req); const id = newId(); const key = objectKey(orgId, 'files', id);
  await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key, upload_status) VALUES ($1,$2,$3,$4,$5,$6,'',NULL,'s3',$7,'pending')`,
    [id, orgId, req.user!.id, name, spec.mime, size, key]);
  ok(res, { id, upload_url: presign('PUT', key, 1800, { contentType: spec.mime }), content_type: spec.mime, expires_in: 1800 }, undefined, 201);
}));

/** Finish a video upload: the object must be there, within the size limit, and really be a video (checked from its first bytes). */
router.post('/:id/complete', requireAnyPerm('classroom:manage', 'classroom:interact', 'lms:learn'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const f = await queryOne(`SELECT id, original_name, mime_type, storage_key, upload_status FROM files WHERE id = $1 AND org_id = $2 AND uploader_user_id = $3 AND deleted_at IS NULL`, [id, orgId, req.user!.id]);
  if (!f) throw notFound('File');
  if (f.upload_status === 'ready') return ok(res, { id, ready: true });
  const head = await headObject(f.storage_key);
  if (!head) throw conflict('The video has not arrived yet. Upload it again.', 'NOT_UPLOADED');
  const ext = f.original_name.split('.').pop()!.toLowerCase();
  const first = await getObject(f.storage_key, 'bytes=0-63');
  const bad = head.size > env.VIDEO_MAX_MB * 1024 * 1024 ? `Videos can be up to ${env.VIDEO_MAX_MB} MB.` : !VIDEO[ext]?.magic(first) ? 'The file content is not a video of that type (is it renamed or damaged?).' : null;
  if (bad) {
    await deleteObject(f.storage_key).catch(() => {});
    await exec(`UPDATE files SET deleted_at = NOW(3), storage_key = NULL WHERE id = $1`, [id]);
    throw badRequest(bad);
  }
  await exec(`UPDATE files SET upload_status = 'ready', size_bytes = $2 WHERE id = $1`, [id, head.size]);
  await audit({ orgId, actor: req.user, action: 'file.uploaded', entityType: 'file', entityId: id, next: { name: f.original_name, size: head.size, mime: f.mime_type, storage: 's3' }, req });
  ok(res, { id, ready: true, name: f.original_name, size: head.size, mime: f.mime_type, kind: 'video' });
}));

/** Can this caller read the file? Derived from the thing it is attached to, never from the file id alone. */
async function canRead(req: Request, f: { uploader_user_id: string; owner_type: string | null; owner_id: string | null }): Promise<boolean> {
  if (f.uploader_user_id === req.user!.id) return true;
  if (!f.owner_type || !f.owner_id) return false;
  if (f.owner_type === 'portfolio') {
    // visible to anyone who may see the learner, but a pending or rejected item only to the learner and reviewers
    const it = await queryOne(`SELECT learner_id, status FROM portfolio_items WHERE id = $1 AND deleted_at IS NULL`, [f.owner_id]);
    if (!it) return false;
    const p = new Params(); const sc = learnerScope(req.user!, p, 'l');
    if (!(await queryOne(`SELECT 1 FROM learners l WHERE l.id = ${p.add(it.learner_id)} AND l.org_id = ${p.add(orgIdOf(req))} ${sc ? `AND ${sc}` : ''}`, p.values))) return false;
    return it.status === 'published' || req.user!.isSuperAdmin || req.user!.permissions.has('portfolio:review') || (req.user!.roles.includes('learner') && req.user!.access.ownLearnerIds.includes(it.learner_id));
  }
  if (f.owner_type === 'expense') {   // Phase 55: expense receipts, for those who see the expenses
    if (!(req.user!.isSuperAdmin || req.user!.permissions.has('expense:manage') || req.user!.permissions.has('ops:read'))) return false;
    return !!(await queryOne(`SELECT 1 AS x FROM org_expenses WHERE id = $1 AND org_id = $2`, [f.owner_id, orgIdOf(req)]));
  }
  if (f.owner_type === 'lms_lesson' || f.owner_type === 'lms_submission') {
    const u = req.user!; const orgId = orgIdOf(req);
    const course = f.owner_type === 'lms_lesson'
      ? await queryOne(`SELECT course_id FROM lms_lessons WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [f.owner_id, orgId])
      : await queryOne(`SELECT l.course_id FROM lms_submissions s JOIN lms_lessons l ON l.id = s.lesson_id WHERE s.id = $1 AND s.org_id = $2`, [f.owner_id, orgId]);
    if (!course) return false;
    if (u.isSuperAdmin || u.permissions.has('lms:manage')) return true;                       // authors and reviewers see everything in their courses
    if (f.owner_type === 'lms_submission') return false;                                       // a submission is for its author (the uploader, handled above) and reviewers
    const own = u.roles.includes('learner') ? u.access.ownLearnerIds : [];
    return !!(await queryOne(`SELECT 1 FROM lms_enrollments e WHERE e.course_id = $1 AND e.status <> 'removed' AND (e.user_id = $2 ${own.length ? `OR e.learner_id IN (${own.map((_, i) => `$${i + 3}`).join(',')})` : ''}) LIMIT 1`, [course.course_id, u.id, ...own]));
  }
  let ctx: { batch_id: string; learner_id?: string } | null = null;
  if (f.owner_type === 'material') ctx = await queryOne(`SELECT batch_id FROM materials WHERE id = $1 AND deleted_at IS NULL`, [f.owner_id]);
  else if (f.owner_type === 'assignment') ctx = await queryOne(`SELECT batch_id FROM assignments WHERE id = $1 AND deleted_at IS NULL`, [f.owner_id]);
  else if (f.owner_type === 'submission') ctx = await queryOne(`SELECT a.batch_id, s.learner_id FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = $1`, [f.owner_id]);
  if (!ctx) return false;
  let room;
  try { room = await openRoom(req, ctx.batch_id); } catch { return false; }
  if (f.owner_type === 'submission') return room.canManage || req.user!.access.ownLearnerIds.includes(ctx.learner_id!);
  return true;
}

router.get('/:id', requireAnyPerm('classroom:read', 'classroom:manage', 'classroom:interact', 'lms:learn'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id);
  const f = await queryOne(
    `SELECT id, uploader_user_id, owner_type, owner_id, original_name, mime_type, size_bytes, storage, storage_key, upload_status, data FROM files WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`,
    [id, orgIdOf(req)]);
  if (!f || f.upload_status !== 'ready' || !(await canRead(req, f))) throw notFound('File');
  const ext = f.original_name.includes('.') ? f.original_name.split('.').pop()!.toLowerCase() : '';
  const inline = req.query.inline === '1' && (ALLOWED[ext]?.inline || VIDEO[ext]);
  const disposition = `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.original_name)}`;
  // Phase 46: a video in the bucket streams straight from there through a link that works for 10 minutes (so seeking works and
  // the server does not hold the whole file); everything else is still sent by the server with the safe headers below.
  if (f.storage === 's3' && String(f.mime_type).startsWith('video/')) {
    res.setHeader('Cache-Control', 'private, no-store');
    return res.redirect(302, presign('GET', f.storage_key, 600, { contentType: f.mime_type, disposition }));
  }
  f.data = await bytesOf(f);
  if (!f.data) throw notFound('File');
  res.setHeader('Content-Type', f.mime_type);
  res.setHeader('Content-Length', String(f.data.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");   // an uploaded file can never run script
  res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
  res.setHeader('Content-Disposition', disposition);
  res.send(f.data);
}));

/** Remove a file you uploaded that is not attached to anything yet. */
router.delete('/:id', requireAnyPerm('classroom:manage', 'classroom:interact', 'lms:learn'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id);
  const r = await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1 AND org_id = $2 AND uploader_user_id = $3 AND owner_type IS NULL AND deleted_at IS NULL`, [id, orgIdOf(req), req.user!.id]);
  if (!r.affectedRows) throw notFound('File');
  ok(res, { id, deleted: true });
}));

export default router;
