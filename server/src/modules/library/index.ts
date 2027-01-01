import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { deleteObject, getObject, headObject, objectKey, presign, storeOn } from '../../lib/objstore.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { VIDEO, bytesOf, inspectFile, placeBytes, sanitizeName, sha256 } from '../files/store.js';

/**
 * Company library. Founders (library:manage) keep the company's collateral in one place: demo decks, the company and founder
 * profiles, pitch decks, brochures and videos. Employees (library:read) browse it, and to download they ask for a 6-digit code that
 * is e-mailed to their own login address; once the code matches they get a single-use link that works for a few minutes.
 * Every download is logged with who, which version, what for, when and from where.
 */
export const CATEGORIES = ['Demo class', 'About the company', 'Founders', 'Pitch decks', 'Schools & colleges', 'Brochures & flyers', 'Videos', 'Other'] as const;
export const PURPOSES = { school: 'School visit', college: 'College visit', pitch: 'Pitch or competition', demo: 'Demo class', event: 'Event or exhibition', other: 'Other' } as const;
const DOC_TYPES = ['pdf', 'ppt', 'pptx', 'doc', 'docx', 'xls', 'xlsx', 'png', 'jpg', 'jpeg', 'webp'];
const CODE_MIN = 10; const LINK_MIN = 5;
const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

const maskEmail = (e: string) => e.replace(/^(.)(.*)(@.*)$/, (_, a, m, d) => `${a}${'•'.repeat(Math.min(m.length, 6))}${d}`);
const kindOf = (mime: string) => mime.startsWith('video/') ? 'video' : mime === 'application/pdf' ? 'pdf' : /presentation|powerpoint/.test(mime) ? 'ppt'
  : /word/.test(mime) ? 'doc' : /sheet|excel/.test(mime) ? 'sheet' : mime.startsWith('image/') ? 'image' : 'file';

export const libraryRouter = Router();
libraryRouter.use(requireOrg);

libraryRouter.get('/meta', requirePerm('library:read'), (req, res) => ok(res, {
  categories: CATEGORIES, purposes: Object.entries(PURPOSES).map(([value, label]) => ({ value, label })),
  can_manage: req.user!.isSuperAdmin || req.user!.permissions.has('library:manage'),
  code_goes_to: maskEmail(req.user!.email), upload_max_mb: env.UPLOAD_MAX_MB, video: { enabled: storeOn(), max_mb: env.VIDEO_MAX_MB }, doc_types: DOC_TYPES,
}));

libraryRouter.get('/items', requirePerm('library:read'), wrap(async (req, res) => {
  const manage = req.user!.isSuperAdmin || req.user!.permissions.has('library:manage');
  const showRetired = manage && req.query.retired === '1';
  const rows = await query(
    `SELECT i.id, i.title, i.description, i.category, i.version, i.status, i.downloads, i.updated_at, i.created_at,
            f.original_name AS file_name, f.mime_type, f.size_bytes, u.full_name AS updated_by_name
       FROM library_items i JOIN files f ON f.id = i.file_id LEFT JOIN users u ON u.id = i.updated_by
      WHERE i.org_id = $1 AND i.status = $2 ORDER BY i.category, i.updated_at DESC`, [orgIdOf(req), showRetired ? 'retired' : 'active']);
  ok(res, rows.map((r: any) => ({ ...r, kind: kindOf(r.mime_type), size_bytes: Number(r.size_bytes), downloads: manage ? Number(r.downloads) : undefined })));
}));

// ------------------------------------------------------------------ founders: upload files
async function newFile(orgId: string, userId: string, name: string, buf: Buffer) {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  if (!DOC_TYPES.includes(ext)) throw badRequest(`Use a PDF, PowerPoint, Word, Excel or image file (${DOC_TYPES.join(', ')}). Videos use the video upload.`);
  const info = inspectFile(name, buf); const id = newId();
  const at = await placeBytes(orgId, 'files', id, buf, info.mime);
  await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key, owner_type) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'library')`,
    [id, orgId, userId, name, info.mime, buf.length, sha256(buf), at.data, at.storage, at.storage_key]);
  return { id, name, size: buf.length, mime: info.mime };
}

libraryRouter.post('/upload', limit('upload', 30), requirePerm('library:manage'), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  const buf = req.body; if (!Buffer.isBuffer(buf) || !buf.length) throw badRequest('Send the file bytes as the request body.');
  ok(res, await newFile(orgIdOf(req), req.user!.id, sanitizeName(String(req.query.name ?? '')), buf), undefined, 201);
}));

libraryRouter.post('/upload/video', limit('upload', 30), requirePerm('library:manage'), wrap(async (req, res) => {
  if (!storeOn()) throw conflict('Videos need file storage (a bucket) to be set up by the administrator.', 'STORAGE_OFF');
  const name = sanitizeName(String(req.body?.name ?? '')); const size = Number(req.body?.size);
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const spec = VIDEO[ext]; if (!spec) throw badRequest(`Use a video file: ${Object.keys(VIDEO).join(', ')}.`);
  if (!Number.isInteger(size) || size <= 0) throw badRequest('Send the file size in bytes.');
  if (size > env.VIDEO_MAX_MB * 1024 * 1024) throw badRequest(`Videos can be up to ${env.VIDEO_MAX_MB} MB.`);
  const orgId = orgIdOf(req); const id = newId(); const key = objectKey(orgId, 'files', id);
  await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key, upload_status, owner_type) VALUES ($1,$2,$3,$4,$5,$6,'',NULL,'s3',$7,'pending','library')`,
    [id, orgId, req.user!.id, name, spec.mime, size, key]);
  ok(res, { id, upload_url: presign('PUT', key, 1800, { contentType: spec.mime }), content_type: spec.mime, expires_in: 1800 }, undefined, 201);
}));

libraryRouter.post('/upload/:id/complete', requirePerm('library:manage'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const f = await queryOne(`SELECT id, original_name, mime_type, storage_key, upload_status FROM files WHERE id = $1 AND org_id = $2 AND uploader_user_id = $3 AND owner_type = 'library' AND deleted_at IS NULL`, [id, orgId, req.user!.id]);
  if (!f) throw notFound('File');
  if (f.upload_status === 'ready') return ok(res, { id, ready: true });
  const head = await headObject(f.storage_key); if (!head) throw conflict('The video has not arrived yet. Upload it again.', 'NOT_UPLOADED');
  const ext = f.original_name.split('.').pop()!.toLowerCase(); const first = await getObject(f.storage_key, 'bytes=0-63');
  const bad = head.size > env.VIDEO_MAX_MB * 1024 * 1024 ? `Videos can be up to ${env.VIDEO_MAX_MB} MB.` : !VIDEO[ext]?.magic(first) ? 'The file content is not a video of that type (is it renamed or damaged?).' : null;
  if (bad) { await deleteObject(f.storage_key).catch(() => {}); await exec(`UPDATE files SET deleted_at = NOW(3), storage_key = NULL WHERE id = $1`, [id]); throw badRequest(bad); }
  await exec(`UPDATE files SET upload_status = 'ready', size_bytes = $2 WHERE id = $1`, [id, head.size]);
  ok(res, { id, ready: true, name: f.original_name, size: head.size, mime: f.mime_type });
}));

/** A file the caller uploaded for the library, finished, and not already used by another item. */
async function freshFile(orgId: string, userId: string, fileId: string, db?: any) {
  const f = await queryOne(`SELECT id FROM files WHERE id = $1 AND org_id = $2 AND uploader_user_id = $3 AND owner_type = 'library' AND upload_status = 'ready' AND deleted_at IS NULL`, [fileId, orgId, userId], db);
  if (!f) throw badRequest('Upload the file first.');
  if (await queryOne(`SELECT 1 AS x FROM library_versions WHERE file_id = $1`, [fileId], db)) throw conflict('That file is already in the library.', 'FILE_USED');
}

const itemBody = z.object({
  title: z.string().trim().min(2).max(160), description: z.string().trim().max(1000).optional().nullable(),
  category: z.enum(CATEGORIES), file_id: uuid,
});
libraryRouter.post('/items', requirePerm('library:manage'), wrap(async (req, res) => {
  const b = parse(itemBody, req.body); const orgId = orgIdOf(req); const id = newId();
  await tx(async (db) => {
    await freshFile(orgId, req.user!.id, b.file_id, db);
    await exec(`INSERT INTO library_items (id, org_id, title, description, category, file_id, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
      [id, orgId, b.title, b.description || null, b.category, b.file_id, req.user!.id], db);
    await exec(`INSERT INTO library_versions (id, org_id, item_id, version, file_id, note, created_by) VALUES ($1,$2,$3,1,$4,'First version',$5)`, [newId(), orgId, id, b.file_id, req.user!.id], db);
    await exec(`UPDATE files SET owner_id = $2 WHERE id = $1`, [b.file_id, id], db);
  });
  await audit({ orgId, actor: req.user, action: 'library.added', entityType: 'library_item', entityId: id, next: { title: b.title, category: b.category }, req });
  ok(res, { id }, undefined, 201);
}));

async function itemOf(orgId: string, id: string, db?: any) {
  const i = await queryOne(`SELECT * FROM library_items WHERE id = $1 AND org_id = $2`, [id, orgId], db);
  if (!i) throw notFound('Item'); return i;
}

libraryRouter.patch('/items/:id', requirePerm('library:manage'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const b = parse(z.object({ title: z.string().trim().min(2).max(160).optional(), description: z.string().trim().max(1000).optional().nullable(), category: z.enum(CATEGORIES).optional(), status: z.enum(['active', 'retired']).optional() }), req.body);
  const i = await itemOf(orgId, id);
  await exec(`UPDATE library_items SET title = $3, description = $4, category = $5, status = $6, updated_by = $7 WHERE id = $1 AND org_id = $2`,
    [id, orgId, b.title ?? i.title, b.description === undefined ? i.description : (b.description || null), b.category ?? i.category, b.status ?? i.status, req.user!.id]);
  await audit({ orgId, actor: req.user, action: b.status === 'retired' ? 'library.retired' : 'library.edited', entityType: 'library_item', entityId: id, previous: { title: i.title, status: i.status }, next: b, req });
  ok(res, { id });
}));

/** A new version: the file is replaced, the old one is kept in the history, and staff always get the latest. */
libraryRouter.post('/items/:id/versions', requirePerm('library:manage'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const b = parse(z.object({ file_id: uuid, note: z.string().trim().max(300).optional().nullable() }), req.body);
  let version = 0;
  await tx(async (db) => {
    const i = await queryOne(`SELECT id, version FROM library_items WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db); if (!i) throw notFound('Item');
    await freshFile(orgId, req.user!.id, b.file_id, db);
    version = i.version + 1;
    await exec(`INSERT INTO library_versions (id, org_id, item_id, version, file_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [newId(), orgId, id, version, b.file_id, b.note || null, req.user!.id], db);
    await exec(`UPDATE library_items SET file_id = $2, version = $3, updated_by = $4 WHERE id = $1`, [id, b.file_id, version, req.user!.id], db);
    await exec(`UPDATE files SET owner_id = $2 WHERE id = $1`, [b.file_id, id], db);
  });
  await audit({ orgId, actor: req.user, action: 'library.new_version', entityType: 'library_item', entityId: id, next: { version, note: b.note ?? null }, req });
  ok(res, { id, version });
}));

libraryRouter.get('/items/:id/versions', requirePerm('library:manage'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); await itemOf(orgIdOf(req), id);
  ok(res, await query(`SELECT v.version, v.note, v.created_at, u.full_name AS by_name, f.original_name AS file_name, f.size_bytes
    FROM library_versions v JOIN files f ON f.id = v.file_id LEFT JOIN users u ON u.id = v.created_by WHERE v.item_id = $1 ORDER BY v.version DESC`, [id]));
}));

libraryRouter.get('/downloads', requirePerm('library:manage'), wrap(async (req, res) => {
  const itemId = req.query.item_id ? parse(uuid, req.query.item_id) : null;
  const rows = await query(`SELECT d.id, d.created_at, d.version, d.purpose, d.purpose_note, d.ip, i.id AS item_id, i.title, u.full_name AS user_name, u.email AS user_email
      FROM library_downloads d JOIN library_items i ON i.id = d.item_id LEFT JOIN users u ON u.id = d.user_id
     WHERE d.org_id = $1 ${itemId ? 'AND d.item_id = $2' : ''} ORDER BY d.created_at DESC LIMIT 500`, itemId ? [orgIdOf(req), itemId] : [orgIdOf(req)]);
  ok(res, rows.map((r: any) => ({ ...r, purpose_label: (PURPOSES as Record<string, string>)[r.purpose] ?? r.purpose })));
}));

// ------------------------------------------------------------------ employees: code by e-mail, then a single-use link
libraryRouter.post('/items/:id/code', limit('library code', 6), requirePerm('library:read'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req); const u = req.user!;
  const b = parse(z.object({ purpose: z.enum(Object.keys(PURPOSES) as [keyof typeof PURPOSES]), note: z.string().trim().max(200).optional().nullable() }), req.body);
  if (b.purpose === 'other' && !b.note) throw badRequest('Say where you will use it.');
  const i = await itemOf(orgId, id); if (i.status !== 'active') throw notFound('Item');
  const { isConfigured } = await import('../email/provider.js');
  if (!isConfigured()) throw new AppError(409, 'NO_EMAIL', 'E-mail is not set up yet, so the download code cannot be sent. Ask the administrator to set up e-mail.');
  const recent = Number((await queryOne(`SELECT COUNT(*) AS n FROM library_codes WHERE user_id = $1 AND created_at > DATE_SUB(NOW(3), INTERVAL 15 MINUTE)`, [u.id]))?.n ?? 0);
  if (recent >= 5) throw new AppError(429, 'RATE_LIMITED', 'Five codes were sent in the last 15 minutes. Please wait a little, then try again.');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'); const cid = newId();
  const org = await queryOne(`SELECT name FROM organizations WHERE id = $1`, [orgId]);
  const { queueMessage } = await import('../email/outbox.js');
  await queueMessage({ orgId, orgName: org?.name ?? 'Company', to: u.email, toName: u.fullName, subject: `Your download code: ${code}`, category: 'transactional',
    paragraphs: [`Your code to download "${i.title}" from the company library is ${code}. It works for ${CODE_MIN} minutes.`,
      'This material is for company use only. Please do not forward it or share it outside the company.', 'If you did not ask for this code, tell your manager.'] });
  await exec(`INSERT INTO library_codes (id, org_id, item_id, user_id, purpose, purpose_note, code_hash, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7, DATE_ADD(NOW(3), INTERVAL ${CODE_MIN} MINUTE))`,
    [cid, orgId, id, u.id, b.purpose, b.note || null, hash(`${cid}:${code}`)]);
  ok(res, { request_id: cid, sent_to: maskEmail(u.email), minutes: CODE_MIN });
}));

libraryRouter.post('/items/:id/verify', limit('library verify', 12), requirePerm('library:read'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const b = parse(z.object({ request_id: uuid, code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.') }), req.body);
  let wrong = false; let token = '';
  await tx(async (db) => {
    const c = await queryOne(`SELECT id, code_hash, attempts, used_at, expires_at > NOW(3) AS live FROM library_codes WHERE id = $1 AND item_id = $2 AND org_id = $3 AND user_id = $4 FOR UPDATE`, [b.request_id, id, orgId, req.user!.id], db);
    if (!c || c.used_at || !c.live) throw badRequest('This code has expired. Ask for a new one.');
    if (c.attempts >= 5) throw badRequest('Too many wrong tries. Ask for a new code.');
    const want = Buffer.from(c.code_hash); const got = Buffer.from(hash(`${c.id}:${b.code}`));
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) { wrong = true; return; }
    token = crypto.randomBytes(32).toString('base64url');
    await exec(`UPDATE library_codes SET used_at = NOW(3), dl_token_hash = $2, dl_expires_at = DATE_ADD(NOW(3), INTERVAL ${LINK_MIN} MINUTE) WHERE id = $1`, [c.id, hash(token)], db);
  });
  if (wrong) { await exec(`UPDATE library_codes SET attempts = attempts + 1 WHERE id = $1`, [b.request_id]); throw badRequest('That code is not right. Check the e-mail and try again.'); }
  ok(res, { url: `/api/public/library-file/${token}`, expires_minutes: LINK_MIN });
}));

// ------------------------------------------------------------------ the single-use link (opened by the browser to save the file)
export const libraryPublic = Router();
libraryPublic.get('/library-file/:token', limit('library file', 30), wrap(async (req, res) => {
  const token = String(req.params.token);
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw notFound('Link');
  let row: any = null;
  await tx(async (db) => {
    row = await queryOne(`SELECT c.id, c.org_id, c.item_id, c.user_id, c.purpose, c.purpose_note, c.dl_used_at, c.dl_expires_at > NOW(3) AS live
        FROM library_codes c WHERE c.dl_token_hash = $1 FOR UPDATE`, [hash(token)], db);
    if (!row || row.dl_used_at || !row.live) { row = null; return; }
    await exec(`UPDATE library_codes SET dl_used_at = NOW(3) WHERE id = $1`, [row.id], db);
  });
  if (!row) throw new AppError(410, 'LINK_USED', 'This download link has already been used or has expired. Go back to the company library and download again.');
  const i = await queryOne(`SELECT i.id, i.title, i.version, i.status, f.original_name, f.mime_type, f.storage, f.storage_key, f.data, f.upload_status
      FROM library_items i JOIN files f ON f.id = i.file_id WHERE i.id = $1 AND i.org_id = $2`, [row.item_id, row.org_id]);
  if (!i || i.status !== 'active' || i.upload_status !== 'ready') throw notFound('Item');
  await exec(`INSERT INTO library_downloads (id, org_id, item_id, version, user_id, purpose, purpose_note, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [newId(), row.org_id, i.id, i.version, row.user_id, row.purpose, row.purpose_note, req.ip ?? null, req.get('user-agent')?.slice(0, 300) ?? null]);
  await exec(`UPDATE library_items SET downloads = downloads + 1, updated_at = updated_at WHERE id = $1`, [i.id]);
  await audit({ orgId: row.org_id, actor: null, action: 'library.downloaded', entityType: 'library_item', entityId: i.id, next: { user_id: row.user_id, version: i.version, purpose: row.purpose }, req });
  const disposition = `attachment; filename*=UTF-8''${encodeURIComponent(i.original_name)}`;
  res.setHeader('Cache-Control', 'private, no-store');
  if (i.storage === 's3' && String(i.mime_type).startsWith('video/')) return res.redirect(302, presign('GET', i.storage_key, 300, { contentType: i.mime_type, disposition }));
  const data = await bytesOf(i); if (!data) throw notFound('File');
  res.setHeader('Content-Type', i.mime_type); res.setHeader('Content-Length', String(data.length));
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Content-Disposition', disposition);
  res.end(data);
}));
