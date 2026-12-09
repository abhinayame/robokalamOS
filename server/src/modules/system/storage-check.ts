import { randomUUID } from 'node:crypto';
import { appUrl } from '../../lib/appurl.js';
import { deleteObject, getObject, headObject, presign, putObject, storeConfig, storeProvider } from '../../lib/objstore.js';

/**
 * Phase 46: check the bucket end to end with the settings this server actually has. Used after setting up Cloudflare R2 (or any
 * S3-compatible bucket): it writes, reads and deletes a small test object, tries the signed links browsers use for videos, and asks
 * the bucket whether it accepts uploads from the app's address (the CORS rule). Nothing else in the bucket is touched, and the keys
 * are never returned.
 */
export interface CheckStep { step: string; ok: boolean; detail: string; ms: number }

export async function storageCheck() {
  const c = storeConfig(); const origin = appUrl();
  const out = { ok: false, provider: storeProvider(), bucket: c?.bucket ?? null, endpoint_host: c ? new URL(c.endpoint).host : null, app_origin: origin, steps: [] as CheckStep[] };
  if (!c) {
    out.steps.push({ step: 'Settings', ok: false, ms: 0, detail: 'Not set up. Set STORAGE_R2_ACCOUNT_ID (or STORAGE_S3_ENDPOINT), STORAGE_S3_BUCKET, STORAGE_S3_ACCESS_KEY_ID and STORAGE_S3_SECRET_ACCESS_KEY, then restart.' });
    return out;
  }
  const id = randomUUID(); const key = `_storage-check/${id}.txt`; const viaLink = `_storage-check/${id}-link.txt`;
  const body = Buffer.from(`Robokalam OS storage check ${new Date().toISOString()} ${id}`);
  const step = async (name: string, fn: () => Promise<string>) => {
    const t = Date.now();
    try { out.steps.push({ step: name, ok: true, detail: await fn(), ms: Date.now() - t }); return true; }
    catch (e) { out.steps.push({ step: name, ok: false, detail: hint(e instanceof Error ? e.message : String(e)), ms: Date.now() - t }); return false; }
  };

  const wrote = await step('Write a test file', async () => { await putObject(key, body, 'text/plain'); return `${body.length} bytes written.`; });
  if (wrote) {
    await step('Read it back', async () => { const b = await getObject(key); if (!b.equals(body)) throw new Error('What came back is different from what was written.'); return 'Same bytes came back.'; });
    await step('Read part of it (video seeking)', async () => { const b = await getObject(key, 'bytes=0-9'); if (b.length !== 10) throw new Error(`Asked for 10 bytes, got ${b.length}. Videos will not be able to skip ahead.`); return 'Partial reads work.'; });
    await step('Signed download link', async () => {
      const r = await fetch(presign('GET', key, 60), { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`Storage signed link failed (${r.status}) ${(await r.text().catch(() => '')).slice(0, 200)}`);
      return 'Videos can play from a short-lived link.';
    });
  }
  await step('Signed upload link', async () => {
    const r = await fetch(presign('PUT', viaLink, 60, { contentType: 'text/plain' }), { method: 'PUT', body: new Uint8Array(body), headers: { 'content-type': 'text/plain' }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`Storage signed upload failed (${r.status}) ${(await r.text().catch(() => '')).slice(0, 200)}`);
    const h = await headObject(viaLink);
    if (!h) throw new Error('The upload said it worked, but the bucket says the file is not there.');
    if (h.size !== body.length) throw new Error(`The upload said it worked, but the bucket reports ${h.size} bytes instead of ${body.length}.`);
    return 'Browsers can upload videos straight to the bucket.';
  });
  await step(`Uploads allowed from ${origin} (CORS)`, async () => {
    if (/^https?:\/\/(localhost|127\.)/.test(origin)) throw new Error(`The app address is ${origin}. Set APP_URL to the real https address so it can be checked, and use that address in the bucket's CORS rule.`);
    const r = await fetch(presign('PUT', `${viaLink}.cors`, 60, { contentType: 'video/mp4' }), { method: 'OPTIONS', signal: AbortSignal.timeout(20_000),
      headers: { origin, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'content-type' } });
    const allow = r.headers.get('access-control-allow-origin'); const methods = (r.headers.get('access-control-allow-methods') ?? '').toUpperCase();
    if (!r.ok || !allow || (allow !== '*' && allow.replace(/\/+$/, '') !== origin)) throw new Error(`The bucket does not allow uploads from ${origin} (answered ${r.status}${allow ? `, allows ${allow}` : ', no CORS rule'}). Add the CORS rule from the setup guide.`);
    if (methods && !methods.includes('PUT')) throw new Error(`The CORS rule allows ${methods} but not PUT.`);
    return `The bucket accepts uploads from ${origin}.`;
  });
  await step('Delete the test files', async () => {
    await deleteObject(key); await deleteObject(viaLink);
    if (await headObject(key)) throw new Error('The test file is still there after deleting it. Check the token has Object Read & Write.');
    return 'Deleted. Nothing is left behind.';
  });
  out.ok = out.steps.every((s) => s.ok);
  return out;
}

/** Turn the bucket's error into a next step. */
function hint(m: string): string {
  if (/AccessDenied/i.test(m)) return `${m.slice(0, 200)} → The keys work, but this token is not allowed to use the bucket. Give the R2 API token "Object Read & Write" and make sure this bucket is in its list (and that STORAGE_S3_BUCKET is the exact bucket name).`;
  if (/\(403\)|SignatureDoesNotMatch|InvalidAccessKeyId|Unauthorized/i.test(m)) return `${m.slice(0, 200)} → The access key or secret is wrong, or the token cannot use this bucket. Make an R2 API token with "Object Read & Write" for this bucket and copy both keys again.`;
  if (/NoSuchBucket|\(404\)/i.test(m)) return `${m.slice(0, 200)} → No bucket with that name here. Check STORAGE_S3_BUCKET and that the account ID / jurisdiction match the bucket.`;
  if (/ENOTFOUND|EAI_AGAIN|fetch failed|timeout|aborted/i.test(m)) return `${m.slice(0, 200)} → The server cannot reach the bucket address. Check the account ID or endpoint, and that the server can make outgoing HTTPS requests.`;
  return m.slice(0, 300);
}
