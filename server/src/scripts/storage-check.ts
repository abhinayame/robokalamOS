/**
 * Check the file storage bucket with this server's settings (Phase 46).
 *   npm run storage:check
 * Writes, reads and deletes a small test file, tries the signed links and the CORS rule. Exits with 1 if any step fails.
 */
import { storageCheck } from '../modules/system/storage-check.js';

const r = await storageCheck();
console.log(`Storage: ${r.provider ?? 'not set up'}${r.bucket ? `, bucket ${r.bucket}` : ''}${r.endpoint_host ? ` at ${r.endpoint_host}` : ''}. App address: ${r.app_origin}`);
for (const s of r.steps) console.log(`${s.ok ? '  ✓' : '  ✗'} ${s.step}: ${s.detail}${s.ms ? ` (${s.ms} ms)` : ''}`);
console.log(r.ok ? 'All checks passed.' : 'Some checks failed; see above.');
process.exitCode = r.ok ? 0 : 1;
