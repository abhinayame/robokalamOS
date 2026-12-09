import { createHash } from 'node:crypto';
import { exec, query, queryOne } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { deleteObject, getObject, objectKey, putObject, storeOn } from '../../lib/objstore.js';

/**
 * Phase 46: copy files that are still kept in the database to the bucket. For each file: upload, read it back, compare the SHA-256 of
 * what came back with the original, and only then clear the database copy. A file that fails any step is left exactly as it was.
 * Safe to stop and run again at any time; files already moved are skipped.
 */
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export async function storageStatus() {
  const f = await queryOne(`SELECT SUM(storage = 'db' AND deleted_at IS NULL AND data IS NOT NULL AND LENGTH(data) > 0) AS db_files, COALESCE(SUM(IF(storage = 'db' AND deleted_at IS NULL, LENGTH(data), 0)), 0) AS db_bytes,
      SUM(storage = 's3' AND deleted_at IS NULL) AS bucket_files FROM files`);
  const m = await queryOne(`SELECT SUM(storage = 'db' AND data IS NOT NULL AND LENGTH(data) > 0) AS db_media, COALESCE(SUM(IF(storage = 'db', LENGTH(data), 0)), 0) AS db_bytes, SUM(storage = 's3') AS bucket_media FROM wa_media`);
  return { bucket_configured: storeOn(), files_in_database: Number(f?.db_files ?? 0), media_in_database: Number(m?.db_media ?? 0),
    bytes_in_database: Number(f?.db_bytes ?? 0) + Number(m?.db_bytes ?? 0), files_in_bucket: Number(f?.bucket_files ?? 0), media_in_bucket: Number(m?.bucket_media ?? 0) };
}

export async function moveToBucket(o: { batch?: number; max?: number; dryRun?: boolean } = {}) {
  if (!storeOn()) throw new Error('Set STORAGE_R2_ACCOUNT_ID (or STORAGE_S3_ENDPOINT), STORAGE_S3_BUCKET, STORAGE_S3_ACCESS_KEY_ID and STORAGE_S3_SECRET_ACCESS_KEY first.');
  const batch = Math.min(Math.max(o.batch ?? 50, 1), 500); const max = o.max ?? Infinity;
  const out = { moved: 0, failed: 0, bytes: 0, dry_run: !!o.dryRun, would_move: 0 };
  for (const table of ['files', 'wa_media'] as const) {
    let lastId = '';
    while (out.moved + out.failed < max) {
      const rows = await query(`SELECT id, org_id, mime_type, ${table === 'files' ? 'sha256' : "'' AS sha256"} FROM ${table}
          WHERE storage = 'db' AND data IS NOT NULL AND LENGTH(data) > 0 ${table === 'files' ? 'AND deleted_at IS NULL' : ''} AND id > $1 ORDER BY id LIMIT ${batch}`, [lastId]);
      if (!rows.length) break;
      for (const r of rows) {
        lastId = r.id;
        if (o.dryRun) { out.would_move++; continue; }
        if (out.moved + out.failed >= max) break;
        const key = objectKey(r.org_id, table, r.id);
        try {
          const row = await queryOne(`SELECT data FROM ${table} WHERE id = $1 AND storage = 'db'`, [r.id]);
          const buf: Buffer | null = row?.data ?? null; if (!buf || !buf.length) continue;
          const want = sha(buf);
          if (r.sha256 && r.sha256 !== want) { logger.warn({ table, id: r.id }, 'storage move: stored checksum does not match, left in the database'); out.failed++; continue; }
          await putObject(key, buf, r.mime_type);
          const back = await getObject(key);
          if (sha(back) !== want) { await deleteObject(key).catch(() => {}); logger.warn({ table, id: r.id }, 'storage move: copy did not match, left in the database'); out.failed++; continue; }
          const u = await exec(`UPDATE ${table} SET storage = 's3', storage_key = $2, data = NULL WHERE id = $1 AND storage = 'db'`, [r.id, key]);
          if (u.affectedRows) { out.moved++; out.bytes += buf.length; }
        } catch (e) { logger.warn({ err: e, table, id: r.id }, 'storage move: file left in the database'); out.failed++; }
      }
    }
  }
  return out;
}

/** Daily clean-up: bucket copies of files deleted more than 30 days ago, unless another live row still points at the same object. */
export async function sweepBucket(limit = 500) {
  if (!storeOn()) return 0;
  let n = 0;
  const rows = await query(`SELECT f.id, f.storage_key FROM files f WHERE f.storage = 's3' AND f.storage_key IS NOT NULL AND f.deleted_at IS NOT NULL
      AND (f.deleted_at < DATE_SUB(NOW(3), INTERVAL 30 DAY) OR f.upload_status = 'pending')
      AND NOT EXISTS (SELECT 1 FROM files g WHERE g.storage_key = f.storage_key AND g.id <> f.id AND g.deleted_at IS NULL) LIMIT ${Math.min(limit, 2000)}`);
  for (const r of rows) {
    try { await deleteObject(r.storage_key); await exec(`UPDATE files SET storage_key = NULL WHERE id = $1`, [r.id]); n++; }
    catch (e) { logger.warn({ err: e, id: r.id }, 'bucket clean-up: will retry next time'); }
  }
  return n;
}
