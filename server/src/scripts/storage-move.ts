/**
 * Copy files kept in the database to the S3-compatible bucket (Phase 46).
 *   npm run storage:move -- --status      what is where
 *   npm run storage:move -- --dry-run     count what would move
 *   npm run storage:move                  move everything (safe to stop and run again)
 *   npm run storage:move -- --max=500     move at most 500 files this time
 */
import { pool } from '../db/pool.js';
import { moveToBucket, storageStatus } from '../modules/system/storage-move.js';

const arg = (k: string) => process.argv.find((a) => a === `--${k}` || a.startsWith(`--${k}=`));
const num = (k: string) => { const a = arg(k); return a?.includes('=') ? Number(a.split('=')[1]) : undefined; };
try {
  if (arg('status')) console.log(await storageStatus());
  else {
    console.log('Before:', await storageStatus());
    console.log('Result:', await moveToBucket({ dryRun: !!arg('dry-run'), max: num('max'), batch: num('batch') }));
    console.log('After:', await storageStatus());
  }
} catch (e) { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }
finally { await pool.end(); }
