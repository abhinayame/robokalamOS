import zlib from 'node:zlib';
import { Router } from 'express';
import express from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm, requireSuperAdmin } from '../../middleware/auth.js';
import { bytesOf, placeBytes, sha256 } from '../files/store.js';
import { addDaysYmd, orgTz, partsIn, zoned } from './settings.js';

/**
 * Phase 63, platform:
 * 26. Custom home: each person picks which home cards they see and in what order (only cards their role can already see are offered).
 * 27. Import wizard: any spreadsheet's columns are matched to ours (guessed, then confirmed by the person), and the file is passed on to the
 *     existing learner or employee import, which keeps all its checks (duplicates, branches, plan limits, preview before saving).
 * 28. Full data export: every table of the organization as CSV in one ZIP, without passwords, secrets, keys, tokens or stored file bytes.
 * 29. Staff interface language (English, हिन्दी, తెలుగు), saved per person.
 * 30. Public status page: whether the app, database, background jobs and webhooks are working, plus notices the platform team posts.
 */
export const p63PlatformRouter = Router();
export const p63PlatformPublic = Router();
/** Platform-team routes (status notices): for the super admin, who may have no organization selected. */
export const p63PlatformNoOrg = Router();

// =============================================================================== 26 + 29. personal preferences
export const HOME_CARDS = ['today', 'attendance', 'fees', 'leads', 'classes', 'engage', 'hr', 'tasks', 'birthdays', 'alerts'] as const;
p63PlatformRouter.get('/me/prefs', wrap(async (req, res) => {
  const p = await queryOne(`SELECT cards, ui_lang FROM user_home_prefs WHERE user_id = $1`, [req.user!.id]);
  ok(res, { cards: p?.cards ? (typeof p.cards === 'string' ? JSON.parse(p.cards) : p.cards) : null, ui_lang: p?.ui_lang ?? 'en', available_cards: HOME_CARDS });
}));
/** The cards the person chose (or all), each filled from real records and shown only with the permission that the list behind it needs. */
p63PlatformRouter.get('/me/home-cards', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const u = req.user!; const has = (p: string) => u.isSuperAdmin || u.permissions.has(p);
  const p = await queryOne(`SELECT cards FROM user_home_prefs WHERE user_id = $1`, [u.id]);
  const chosen: string[] = p?.cards ? (typeof p.cards === 'string' ? JSON.parse(p.cards) : p.cards) : [...HOME_CARDS];
  const tz = await orgTz(orgId); const today = partsIn(new Date(), tz).ymd; const start = zoned(today, 0, 0, tz); const end = zoned(addDaysYmd(today, 1), 0, 0, tz);
  const n = (r: any, k = 'n') => Number(r?.[k] ?? 0);
  const build: Record<string, () => Promise<any | null>> = {
    today: async () => has('classroom:read') ? { label: 'Classes today', value: n(await queryOne(`SELECT COUNT(*) AS n FROM class_sessions WHERE org_id = $1 AND starts_at >= $2 AND starts_at < $3 AND status <> 'cancelled'`, [orgId, start, end])), link: '/timetable' } : null,
    attendance: async () => { if (!has('attendance:read')) return null; const r = await queryOne(`SELECT COUNT(*) AS n, SUM(a.status IN ('present','late')) AS p FROM attendance a JOIN class_sessions s ON s.id = a.session_id WHERE a.org_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3`, [orgId, start, end]);
      return { label: 'Attendance today', value: n(r) ? `${Math.round((n(r, 'p') / n(r)) * 100)}%` : '—', sub: n(r) ? `${n(r, 'p')} of ${n(r)} marked present` : 'Nothing marked yet', link: '/classroom' }; },
    fees: async () => { if (!has('fee:read')) return null; const r = await queryOne(`SELECT COUNT(*) AS n, COALESCE(SUM(amount - paid_amount), 0) AS v FROM fee_installments WHERE org_id = $1 AND due_date < $2 AND amount > paid_amount AND status NOT IN ('paid','cancelled','waived')`, [orgId, today]);
      return { label: 'Overdue fees', value: `₹${Number(r?.v ?? 0).toLocaleString('en-IN')}`, sub: `${n(r)} instalments`, link: '/fees' }; },
    leads: async () => { if (!has('crm:read')) return null; const r = await queryOne(`SELECT SUM(created_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY)) AS fresh, SUM(next_follow_up_at < $2 AND converted_at IS NULL AND lead_status NOT IN ('lost','converted')) AS due FROM crm_leads WHERE org_id = $1`, [orgId, end]);
      return { label: 'New leads (7 days)', value: n(r, 'fresh'), sub: `${n(r, 'due')} follow-ups due`, link: '/crm' }; },
    classes: async () => has('classroom:read') ? { label: 'Classes next 7 days', value: n(await queryOne(`SELECT COUNT(*) AS n FROM class_sessions WHERE org_id = $1 AND starts_at >= NOW(3) AND starts_at < DATE_ADD(NOW(3), INTERVAL 7 DAY) AND status <> 'cancelled'`, [orgId])), link: '/timetable' } : null,
    engage: async () => has('engage:read') ? { label: 'WhatsApp messages in today', value: n(await queryOne(`SELECT COUNT(*) AS n FROM wa_conversation WHERE org_id = $1 AND direction = 'in' AND created_at >= $2 AND created_at < $3`, [orgId, start, end])), link: '/bots/inbox' } : null,
    hr: async () => { if (!has('hr:read')) return null; const l = await queryOne(`SELECT COUNT(*) AS n FROM hr_leaves WHERE org_id = $1 AND status = 'pending'`, [orgId]); const a = await queryOne(`SELECT COUNT(DISTINCT user_id) AS n FROM hr_attendance WHERE org_id = $1 AND work_date = $2 AND check_in_at IS NOT NULL`, [orgId, today]);
      return { label: 'Staff in today', value: n(a), sub: `${n(l)} leave requests waiting`, link: '/hrms/attendance' }; },
    tasks: async () => has('hr:self') ? { label: 'My open tasks', value: n(await queryOne(`SELECT COUNT(*) AS n FROM hr_tasks WHERE org_id = $1 AND user_id = $2 AND status NOT IN ('done','cancelled')`, [orgId, u.id])), link: '/hrms/me/tasks' } : null,
    birthdays: async () => has('learner:read') ? { label: 'Birthdays today', value: n(await queryOne(`SELECT COUNT(*) AS n FROM learners WHERE org_id = $1 AND deleted_at IS NULL AND status = 'active' AND DATE_FORMAT(date_of_birth, '%m-%d') = $2`, [orgId, today.slice(5)])), link: '/learners' } : null,
    alerts: async () => ({ label: 'Unread alerts', value: n(await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL`, [u.id])), link: '/notifications' }),
  };
  const out = [];
  for (const k of chosen) { const f = build[k]; if (!f) continue; const c = await f().catch(() => null); if (c) out.push({ key: k, ...c }); }
  ok(res, { cards: out, customised: !!p?.cards });
}));
p63PlatformRouter.put('/me/prefs', wrap(async (req, res) => {
  const b = parse(z.object({ cards: z.array(z.enum(HOME_CARDS)).max(HOME_CARDS.length).nullable().optional(), ui_lang: z.enum(['en', 'hi', 'te']).optional() }), req.body);
  if (b.cards && new Set(b.cards).size !== b.cards.length) throw badRequest('Each card once.');
  const cur = await queryOne(`SELECT cards, ui_lang FROM user_home_prefs WHERE user_id = $1`, [req.user!.id]);
  const cards = b.cards === undefined ? (cur?.cards ?? null) : (b.cards === null ? null : JSON.stringify(b.cards));
  const lang = b.ui_lang ?? cur?.ui_lang ?? 'en';
  await exec(`INSERT INTO user_home_prefs (user_id, cards, ui_lang) VALUES ($1,$2,$3) ON DUPLICATE KEY UPDATE cards = VALUES(cards), ui_lang = VALUES(ui_lang)`, [req.user!.id, typeof cards === 'string' || cards === null ? cards : JSON.stringify(cards), lang]);
  ok(res, { saved: true });
}));

// =============================================================================== 27. import wizard (column mapping)
const squash = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');
async function targetColumns(target: 'learners' | 'employees') {
  if (target === 'learners') {
    const { ALIASES } = await import('../import/validate.js');
    return { columns: Object.keys(ALIASES), guess: (h: string) => Object.keys(ALIASES).find((c) => squash(c) === squash(h) || ALIASES[c]!.includes(squash(h))) ?? null, required: ['full_name'], next: '/api/import/learners/preview' };
  }
  const { ALIASES, EMPLOYEE_COLUMNS } = await import('../hr/empimport.js');
  const norm = (h: string) => h.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  return { columns: [...EMPLOYEE_COLUMNS] as string[], guess: (h: string) => (ALIASES as Record<string, string>)[norm(h)] ?? (EMPLOYEE_COLUMNS as readonly string[]).find((c) => squash(c) === squash(h)) ?? null, required: ['email', 'full_name'], next: '/api/hr/employees/import' };
}
async function readTable(text: string) {
  const { parse: parseCsv } = await import('csv-parse/sync');
  let t: string[][];
  try { t = parseCsv(text, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true, relax_quotes: true }) as string[][]; } catch (e: any) { throw badRequest(`That file could not be read as CSV (${String(e?.message ?? e).slice(0, 100)}). Save it as "CSV UTF-8".`); }
  if (t.length < 2) throw badRequest('The file has no data rows.');
  if (t.length > 5001) throw badRequest('At most 5,000 rows at a time.');
  return t;
}
const importPerm = requireAnyPerm('learner:create', 'hr:manage');
p63PlatformRouter.post('/import/inspect', importPerm, limit('bulk', 30), express.text({ type: () => true, limit: '4mb' }), wrap(async (req, res) => {
  const target = parse(z.enum(['learners', 'employees']), req.query.target);
  if (target === 'employees' && !req.user!.permissions.has('hr:manage') && !req.user!.isSuperAdmin) throw forbidden();
  if (target === 'learners' && !req.user!.permissions.has('learner:create') && !req.user!.isSuperAdmin) throw forbidden();
  const t = await readTable(typeof req.body === 'string' ? req.body : ''); const tc = await targetColumns(target);
  const used = new Set<string>();
  const headers = t[0]!.map((h, i) => { const g = tc.guess(h); const take = g && !used.has(g) ? g : null; if (take) used.add(take); return { index: i, header: h, guess: take }; });
  ok(res, { target, headers, columns: tc.columns, required: tc.required, rows: t.length - 1, sample: t.slice(1, 6) });
}));
/** Rewrite the file with our header names in place of theirs; columns mapped to nothing are dropped. The result goes to the normal import preview. */
export function remap(table: string[][], mapping: (string | null)[]) {
  const keep = mapping.map((m, i) => ({ m, i })).filter((x) => x.m);
  const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [keep.map((k) => k.m!).join(','), ...table.slice(1).map((r) => keep.map((k) => esc(r[k.i] ?? '')).join(','))].join('\r\n') + '\r\n';
}
p63PlatformRouter.post('/import/remap', importPerm, limit('bulk', 30), express.json({ limit: '6mb' }), wrap(async (req, res) => {
  const b = parse(z.object({ target: z.enum(['learners', 'employees']), csv: z.string().min(5).max(4_500_000), mapping: z.array(z.string().nullable()).max(200) }), req.body);
  const t = await readTable(b.csv); const tc = await targetColumns(b.target);
  if (b.mapping.length !== t[0]!.length) throw badRequest('Map every column of the file (or choose "skip").');
  const chosen = b.mapping.filter(Boolean) as string[];
  const bad = chosen.find((c) => !tc.columns.includes(c)); if (bad) throw badRequest(`Unknown column "${bad}".`);
  const dup = chosen.find((c, i) => chosen.indexOf(c) !== i); if (dup) throw badRequest(`Two file columns are mapped to "${dup}".`);
  const missing = tc.required.filter((r) => !chosen.includes(r)); if (missing.length) throw badRequest(`Map a column to ${missing.join(' and ')}: it is required.`);
  ok(res, { csv: remap(t, b.mapping), next: tc.next, rows: t.length - 1 });
}));

// =============================================================================== 28. full data export (ZIP of CSVs)
const SKIP_TABLE = /(^|_)(sessions?|password_resets|login_codes|otp\w*|sign_codes|webhook_events|schema_migrations|db_backups|drive_backup\w*|worker_heartbeats)$/;
const SKIP_COL = /(password|secret|token|_enc$|_hash$|^key_|totp|api_key|private_key|otp|passcode|pin_hash|storage_key|sealed)/i;
const BLOB = new Set(['blob', 'tinyblob', 'mediumblob', 'longblob', 'binary', 'varbinary']);
function csvCell(v: unknown) {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : Buffer.isBuffer(v) ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;   // a spreadsheet must not run a cell as a formula
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** A plain ZIP (deflate) writer: enough for a few hundred CSV files. */
export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = []; const central: Buffer[] = []; let off = 0;
  const now = new Date(); const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1); const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'); const comp = zlib.deflateRawSync(f.data); const crc = zlib.crc32(f.data) >>> 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(dosTime, 10); h.writeUInt16LE(dosDate, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10); c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, name, comp); central.push(c, name); off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}
const ROW_CAP = 200_000;
export async function buildExport(orgId: string) {
  const cols = await query(`SELECT c.table_name AS t, c.column_name AS c, c.data_type AS d FROM information_schema.columns c JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
      WHERE c.table_schema = DATABASE() ORDER BY c.table_name, c.ordinal_position`);
  const byTable = new Map<string, { c: string; d: string }[]>(); for (const r of cols) { const t = String(r.t ?? r.TABLE_NAME); if (!byTable.has(t)) byTable.set(t, []); byTable.get(t)!.push({ c: String(r.c ?? r.COLUMN_NAME), d: String(r.d ?? r.DATA_TYPE).toLowerCase() }); }
  const files: { name: string; data: Buffer }[] = []; let rowsTotal = 0; const notes: string[] = [];
  for (const [t, cs] of byTable) {
    const isOrg = t === 'organizations';
    if (SKIP_TABLE.test(t) || (!isOrg && !cs.some((x) => x.c === 'org_id'))) continue;
    const keep = cs.filter((x) => !BLOB.has(x.d) && !SKIP_COL.test(x.c) && x.c !== 'data'); if (!keep.length) continue;
    const rows = await query(`SELECT ${keep.map((k) => `\`${k.c}\``).join(', ')} FROM \`${t}\` WHERE ${isOrg ? 'id' : 'org_id'} = $1 LIMIT ${ROW_CAP + 1}`, [orgId]);
    if (!rows.length) continue;
    if (rows.length > ROW_CAP) { rows.length = ROW_CAP; notes.push(`${t}: first ${ROW_CAP} rows only`); }
    const lines = [keep.map((k) => k.c).join(','), ...rows.map((r) => keep.map((k) => csvCell(r[k.c])).join(','))];
    files.push({ name: `${t}.csv`, data: Buffer.from('\ufeff' + lines.join('\r\n') + '\r\n', 'utf8') }); rowsTotal += rows.length;
  }
  files.unshift({ name: 'README.txt', data: Buffer.from([`Data export, ${new Date().toISOString()}`, `${files.length} tables, ${rowsTotal} rows, UTF-8 CSV.`,
    'Left out on purpose: passwords, PINs, secret keys, access tokens, login sessions, and the bytes of uploaded files (their names and details are in files.csv).', ...notes].join('\r\n'), 'utf8') });
  return { zip: zip(files), tables: files.length - 1, rows: rowsTotal };
}
p63PlatformRouter.get('/exports', requirePerm('data:export'), wrap(async (req, res) => {
  ok(res, await query(`SELECT x.id, x.status, x.tables_count, x.rows_count, x.size_bytes, x.error, x.created_at, x.finished_at, u.full_name AS requested_by_name, (x.created_at > DATE_SUB(NOW(3), INTERVAL 7 DAY)) AS downloadable
      FROM data_exports x JOIN users u ON u.id = x.requested_by WHERE x.org_id = $1 ORDER BY x.created_at DESC LIMIT 20`, [orgIdOf(req)]));
}));
p63PlatformRouter.post('/exports', requirePerm('data:export'), limit('data export', 5), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  if (await queryOne(`SELECT 1 AS x FROM data_exports WHERE org_id = $1 AND status = 'running' AND created_at > DATE_SUB(NOW(3), INTERVAL 30 MINUTE)`, [orgId])) throw conflict('An export is already being made.', 'RUNNING');
  const id = newId(); await exec(`INSERT INTO data_exports (id, org_id, requested_by) VALUES ($1,$2,$3)`, [id, orgId, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'data.export_requested', entityType: 'data_export', entityId: id, req });
  const run = async () => {
    try {
      const out = await buildExport(orgId); const fid = newId(); const at = await placeBytes(orgId, 'files', fid, out.zip, 'application/zip');
      await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key, owner_type, owner_id) VALUES ($1,$2,$3,$4,'application/zip',$5,$6,$7,$8,$9,'data_export',$10)`,
        [fid, orgId, req.user!.id, `export-${new Date().toISOString().slice(0, 10)}.zip`, out.zip.length, sha256(out.zip), at.data, at.storage, at.storage_key, id]);
      await exec(`UPDATE data_exports SET status = 'ready', file_id = $2, tables_count = $3, rows_count = $4, size_bytes = $5, finished_at = NOW(3) WHERE id = $1`, [id, fid, out.tables, out.rows, out.zip.length]);
    } catch (e: any) { await exec(`UPDATE data_exports SET status = 'failed', error = $2, finished_at = NOW(3) WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 300)]).catch(() => {}); }
  };
  if (req.query.wait === '1') await run(); else void run();
  ok(res, { id, status: req.query.wait === '1' ? (await queryOne(`SELECT status FROM data_exports WHERE id = $1`, [id]))?.status : 'running' }, undefined, 202);
}));
p63PlatformRouter.get('/exports/:id/download', requirePerm('data:export'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const x = await queryOne(`SELECT x.id, x.status, x.file_id, x.created_at > DATE_SUB(NOW(3), INTERVAL 7 DAY) AS fresh, f.original_name, f.data, f.storage_key FROM data_exports x LEFT JOIN files f ON f.id = x.file_id WHERE x.id = $1 AND x.org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!x || x.status !== 'ready') throw notFound('Export'); if (!Number(x.fresh)) throw conflict('Exports can be downloaded for 7 days. Make a new one.', 'EXPIRED');
  const buf = await bytesOf(x); if (!buf) throw notFound('Export');
  await audit({ orgId, actor: req.user, action: 'data.export_downloaded', entityType: 'data_export', entityId: x.id, req });
  res.setHeader('Content-Type', 'application/zip'); res.setHeader('Content-Disposition', `attachment; filename="${x.original_name}"`); res.setHeader('Cache-Control', 'no-store'); res.end(buf);
}));

// =============================================================================== 30. status page
p63PlatformNoOrg.get('/status-notices', requireSuperAdmin, wrap(async (_req, res) => { ok(res, await query(`SELECT * FROM status_notices ORDER BY starts_at DESC LIMIT 50`)); }));
p63PlatformNoOrg.post('/status-notices', requireSuperAdmin, wrap(async (req, res) => {
  const b = parse(z.object({ title: z.string().trim().min(3).max(160), body: z.string().trim().max(1000).nullish(), level: z.enum(['info', 'degraded', 'outage', 'maintenance']) }), req.body);
  const id = newId(); await exec(`INSERT INTO status_notices (id, title, body, level, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, b.title, b.body ?? null, b.level, req.user!.id]); ok(res, { id }, undefined, 201);
}));
p63PlatformNoOrg.post('/status-notices/:id/resolve', requireSuperAdmin, wrap(async (req, res) => {
  const r: any = await exec(`UPDATE status_notices SET resolved_at = NOW(3) WHERE id = $1 AND resolved_at IS NULL`, [parse(uuid, req.params.id)]);
  if (!r.affectedRows) throw notFound('Open notice'); ok(res, { resolved: true });
}));
export async function publicStatus() {
  const comp: { key: string; name: string; state: 'ok' | 'degraded' | 'down' | 'unknown' }[] = [];
  const t = Date.now(); let dbOk = true; try { await query('SELECT 1'); } catch { dbOk = false; }
  const ms = Date.now() - t;
  comp.push({ key: 'app', name: 'Website and app', state: 'ok' });
  comp.push({ key: 'db', name: 'Database', state: !dbOk ? 'down' : ms > 1500 ? 'degraded' : 'ok' });
  if (dbOk) {
    const hb = await query(`SELECT TIMESTAMPDIFF(SECOND, beat_at, NOW(3)) AS age FROM worker_heartbeats WHERE beat_at > DATE_SUB(NOW(3), INTERVAL 7 DAY)`).catch(() => []);
    const stale = hb.filter((h) => Number(h.age) > 15 * 60).length;
    comp.push({ key: 'jobs', name: 'Reminders and background jobs', state: !hb.length ? 'unknown' : stale === 0 ? 'ok' : stale < hb.length ? 'degraded' : 'down' });
    const wh = await queryOne(`SELECT COUNT(*) AS n, SUM(outcome = 'error') AS bad FROM webhook_events WHERE received_at > DATE_SUB(NOW(3), INTERVAL 1 HOUR)`).catch(() => null);
    const n = Number(wh?.n ?? 0); const bad = Number(wh?.bad ?? 0);
    comp.push({ key: 'webhooks', name: 'Payments and WhatsApp updates', state: n === 0 ? 'unknown' : bad / n > 0.2 ? 'degraded' : 'ok' });
  }
  const notices = dbOk ? await query(`SELECT id, title, body, level, starts_at, resolved_at FROM status_notices WHERE resolved_at IS NULL OR resolved_at > DATE_SUB(NOW(3), INTERVAL 7 DAY) ORDER BY starts_at DESC LIMIT 20`).catch(() => []) : [];
  const open = notices.filter((n: any) => !n.resolved_at);
  const overall = comp.some((c) => c.state === 'down') || open.some((n: any) => n.level === 'outage') ? 'down' : comp.some((c) => c.state === 'degraded') || open.some((n: any) => ['degraded', 'maintenance'].includes(n.level)) ? 'degraded' : 'ok';
  return { overall, components: comp, notices, checked_at: new Date().toISOString(), note: '"Unknown" means there was nothing to measure in the last hour, not a failure.' };
}
p63PlatformPublic.get('/status', limit('status page', 120), wrap(async (_req, res) => { res.setHeader('Cache-Control', 'public, max-age=30'); ok(res, await publicStatus()); }));
