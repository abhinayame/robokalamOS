import express, { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound, unauthorized } from '../../lib/errors.js';
import { haversineKm, isShortLink, parseLocation, SHORT_LINK_HINT } from '../../lib/geo.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { randomToken, sha256 } from '../../lib/security.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';
import { act, settingsOf, today, tzOf, type HrSettings } from './common.js';

/**
 * Phase 57, items 1 and 17.
 *  1. Office check-in only at a work location. HR saves offices and schools (paste a Google Maps link) with a radius. In "enforce"
 *     mode an office check-in from the browser must be inside one of them (allowing for the phone's GPS accuracy); "warn" records it
 *     and flags it on the attendance board. Work-from-home check-in is never location-checked. A browser location can be faked by a
 *     determined person: this is a deterrent and a record, not proof.
 * 17. Attendance machines. HR adds a machine and gets a key once; the machine (or the small script that reads it) posts punches to
 *     /api/hr/device/punches. A file exported from a machine can also be imported. Punches of a day are paired into sessions
 *     (in, out, in, out...). Employees are matched by their machine number, or by employee code.
 * Mounted at /api/hr/places (HR) and /api/hr/device (machines).
 */
export const placesRouter = Router();
placesRouter.use(requireOrg);
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage');

// ------------------------------------------------------------------ geofence
export interface Position { lat: number; lng: number; accuracy?: number | null }
export interface PlaceResult { location_id: string | null; location_name: string | null; distance_m: number | null; inside: boolean | null; warning: string | null }

/** Where an office check-in happened, and whether it is allowed. Throws when the organization enforces locations and it is outside. */
export async function placeCheck(orgId: string, s: Pick<HrSettings, 'geofence_mode'>, pos: Position | null | undefined, db?: Db): Promise<PlaceResult> {
  const none: PlaceResult = { location_id: null, location_name: null, distance_m: null, inside: null, warning: null };
  if (s.geofence_mode === 'off') return none;
  const places = await query(`SELECT id, name, lat, lng, radius_m FROM hr_locations WHERE org_id = $1 AND active = TRUE`, [orgId], db);
  if (!places.length) return { ...none, warning: 'No work locations are saved yet, so the location was not checked.' };
  if (!pos) {
    if (s.geofence_mode === 'enforce') throw conflict('Office check-in needs your location. Allow location for this site in your browser and try again, or check in as work from home.', 'LOCATION_NEEDED');
    return { ...none, warning: 'Location not shared' };
  }
  const acc = Math.max(Number(pos.accuracy ?? 0), 0);
  if (s.geofence_mode === 'enforce' && acc > 500) throw conflict(`Your location is too rough (±${Math.round(acc)} m). Turn on GPS / precise location and try again.`, 'LOCATION_ROUGH');
  let best: any = null; let bestM = Infinity; let bestScore = Infinity;
  for (const p of places) {                     // the place whose edge is nearest
    const m = haversineKm(pos, { lat: Number(p.lat), lng: Number(p.lng) }) * 1000; const score = m - Number(p.radius_m);
    if (score < bestScore) { best = p; bestM = m; bestScore = score; }
  }
  const distance = Math.round(bestM); const inside = distance - Math.min(acc, 150) <= Number(best.radius_m);
  if (!inside && s.geofence_mode === 'enforce')
    throw conflict(`You are about ${distance >= 1000 ? `${(distance / 1000).toFixed(1)} km` : `${distance} m`} from ${best.name}, outside its ${best.radius_m} m area. Check in when you reach, or check in as work from home.`, 'OUTSIDE_LOCATION');
  return { location_id: best.id, location_name: best.name, distance_m: distance, inside, warning: inside ? null : `Outside ${best.name} (${distance} m away)` };
}

const placeBody = z.object({ name: z.string().trim().min(2).max(120), map: z.string().trim().min(3).max(2000), radius_m: z.coerce.number().int().min(20).max(5000).default(200), active: z.boolean().default(true) });
function coords(map: string) {
  if (isShortLink(map)) throw badRequest(`That is a short link without coordinates. ${SHORT_LINK_HINT}`);
  const c = parseLocation(map); if (!c) throw badRequest(`Could not read a location from that. ${SHORT_LINK_HINT}`);
  return c;
}
placesRouter.get('/', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId);
  ok(res, { mode: s.geofence_mode, locations: await query(`SELECT id, name, lat, lng, radius_m, active FROM hr_locations WHERE org_id = $1 ORDER BY active DESC, name`, [orgId]),
    devices: await query(`SELECT d.id, d.name, d.location_id, l.name AS location_name, d.key_hint, d.active, d.last_seen_at, d.created_at,
        (SELECT COUNT(*) FROM hr_device_punches p WHERE p.device_id = d.id) AS punches FROM hr_devices d LEFT JOIN hr_locations l ON l.id = d.location_id WHERE d.org_id = $1 ORDER BY d.created_at`, [orgId]) });
}));
placesRouter.post('/', manage, wrap(async (req, res) => {
  const b = parse(placeBody, req.body); const c = coords(b.map); const id = newId(); const orgId = orgIdOf(req);
  await exec(`INSERT INTO hr_locations (id, org_id, name, lat, lng, radius_m, active) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, b.name, c.lat, c.lng, b.radius_m, b.active]);
  await audit({ orgId, actor: req.user, action: 'hr.location_added', entityType: 'hr_location', entityId: id, next: { ...b, ...c }, req });
  ok(res, { id, ...c }, undefined, 201);
}));
placesRouter.put('/:id', manage, wrap(async (req, res) => {
  const b = parse(placeBody, req.body); const c = coords(b.map); const orgId = orgIdOf(req);
  const r: any = await exec(`UPDATE hr_locations SET name = $3, lat = $4, lng = $5, radius_m = $6, active = $7 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId, b.name, c.lat, c.lng, b.radius_m, b.active]);
  if (!r.affectedRows) throw notFound('Location'); ok(res, { saved: true, ...c });
}));
placesRouter.put('/settings/mode', manage, wrap(async (req, res) => {
  const b = parse(z.object({ mode: z.enum(['off', 'warn', 'enforce']) }), req.body); const orgId = orgIdOf(req); await settingsOf(orgId);
  if (b.mode === 'enforce' && !(await queryOne(`SELECT 1 AS x FROM hr_locations WHERE org_id = $1 AND active = TRUE`, [orgId]))) throw badRequest('Add at least one work location first.');
  await exec(`UPDATE hr_settings SET geofence_mode = $2 WHERE org_id = $1`, [orgId, b.mode]);
  await audit({ orgId, actor: req.user, action: 'hr.geofence_mode', entityType: 'hr_settings', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ attendance machines
placesRouter.post('/devices', manage, wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(2).max(120), location_id: uuid.nullish() }), req.body); const orgId = orgIdOf(req);
  if (b.location_id && !(await queryOne(`SELECT 1 AS x FROM hr_locations WHERE id = $1 AND org_id = $2`, [b.location_id, orgId]))) throw notFound('Location');
  const key = `rkdev_${randomToken(24)}`; const id = newId();
  await exec(`INSERT INTO hr_devices (id, org_id, name, location_id, key_hash, key_hint, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, b.name, b.location_id ?? null, sha256(key), key.slice(-4), req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'hr.device_added', entityType: 'hr_device', entityId: id, next: { name: b.name }, req });
  ok(res, { id, key, note: 'Copy this key now: it is shown only once. Put it in the X-Device-Key header of the machine\'s requests.' }, undefined, 201);
}));
placesRouter.patch('/devices/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ active: z.boolean() }), req.body); const orgId = orgIdOf(req);
  const r: any = await exec(`UPDATE hr_devices SET active = $3 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId, b.active]); if (!r.affectedRows) throw notFound('Machine');
  await audit({ orgId, actor: req.user, action: b.active ? 'hr.device_enabled' : 'hr.device_disabled', entityType: 'hr_device', entityId: String(req.params.id), req });
  ok(res, { saved: true });
}));

/** Pair the punches of one person's day into sessions (in, out, in, out...). A past day's last unpaired punch is dropped and reported. */
export async function rebuildDeviceDay(orgId: string, userId: string, date: string, todayYmd: string, db: Db) {
  const ps = await query(`SELECT punched_at, device_id FROM hr_device_punches WHERE org_id = $1 AND user_id = $2 AND work_date = $3 ORDER BY punched_at`, [orgId, userId, date], db);
  await exec(`DELETE FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND work_date = $3 AND source = 'device'`, [orgId, userId, date], db);
  let missing = 0;
  for (let i = 0; i < ps.length; i += 2) {
    const a = ps[i]; const b = ps[i + 1];
    if (!b && date < todayYmd) { missing++; break; }
    const loc = a.device_id ? (await queryOne(`SELECT location_id FROM hr_devices WHERE id = $1`, [a.device_id], db))?.location_id ?? null : null;
    await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at, check_out_at, minutes, source, device_id, location_id, note) VALUES ($1,$2,$3,$4,'office',$5,$6,$7,'device',$8,$9,$10)`,
      [newId(), orgId, userId, date, new Date(a.punched_at), b ? new Date(b.punched_at) : null, b ? Math.max(Math.round((new Date(b.punched_at).getTime() - new Date(a.punched_at).getTime()) / 60000), 0) : null, a.device_id ?? null, loc, 'From attendance machine']);
  }
  return { sessions: Math.ceil((ps.length - missing) / 2), missing };
}

interface Punch { user: string; at: string }
const localDay = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
/** Store punches (repeats are ignored) and rebuild the days they touch. Times with an offset or Z are exact; others are local to the organization. */
export async function takePunches(orgId: string, deviceId: string | null, punches: Punch[], actorId: string | null) {
  const tz = await tzOf(orgId); const d = await today(orgId);
  const emps = await query(`SELECT user_id, employee_code, device_user_id FROM hr_employees WHERE org_id = $1 AND status <> 'exited'`, [orgId]);
  const byKey = new Map<string, string>(); for (const e of emps) { if (e.device_user_id) byKey.set(String(e.device_user_id).toLowerCase(), e.user_id); byKey.set(String(e.employee_code).toLowerCase(), e.user_id); }
  const result = { received: punches.length, stored: 0, repeated: 0, unknown: [] as string[], bad_time: 0, future: 0, days: 0, missing_out: 0 };
  const touched = new Map<string, Set<string>>();
  await tx(async (db) => {
    for (const p of punches) {
      const uid = byKey.get(String(p.user).trim().toLowerCase()); if (!uid) { if (result.unknown.length < 50 && !result.unknown.includes(p.user)) result.unknown.push(p.user); continue; }
      const raw = String(p.at).trim(); let at: Date | null = null;
      if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)) { const x = new Date(raw); at = Number.isNaN(x.getTime()) ? null : x; }
      else { const m = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/); if (m) { at = zonedToUtc(m[1]!, `${m[2]}:${m[3]}`, tz); at.setUTCSeconds(Number(m[4] ?? 0)); } }
      if (!at) { result.bad_time++; continue; }
      if (at.getTime() > Date.now() + 5 * 60_000) { result.future++; continue; }
      const day = localDay(at, tz);
      const r: any = await exec(`INSERT IGNORE INTO hr_device_punches (id, org_id, user_id, device_id, punched_at, work_date) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, uid, deviceId, at, day], db);
      if (r.affectedRows) { result.stored++; if (!touched.has(uid)) touched.set(uid, new Set()); touched.get(uid)!.add(day); } else result.repeated++;
    }
    for (const [uid, days] of touched) for (const day of days) { const x = await rebuildDeviceDay(orgId, uid, day, d, db); result.days++; result.missing_out += x.missing; }
  });
  for (const [uid, days] of touched) await act(orgId, uid, actorId, 'machine_punches', `${[...days].sort().join(', ')}${deviceId ? '' : ' (imported file)'}`);
  return result;
}

/** HR imports a file exported from a machine: two columns, the employee's machine number or code, and the date-time. */
placesRouter.post('/punches/import', manage, limit('hr import', 10), express.text({ type: () => true, limit: '2mb' }), wrap(async (req, res) => {
  const text = typeof req.body === 'string' ? req.body : ''; if (!text.trim()) throw badRequest('Send the file contents (CSV: code, date-time).');
  const { parse: parseCsv } = await import('csv-parse/sync');
  const rows: string[][] = parseCsv(text, { bom: true, relax_column_count: true, skip_empty_lines: true, trim: true });
  // only a first row without a date in it is a header (codes like EMP-2026-001 are data, not a header)
  const body = rows.filter((r, i) => r.length >= 2 && !(i === 0 && !/\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/.test(r.slice(1).join(' '))));
  if (body.length > 20_000) throw badRequest('Import at most 20,000 punches at a time.');
  const out = await takePunches(orgIdOf(req), null, body.map((r) => ({ user: r[0]!, at: r.length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(r[1]!) ? `${r[1]} ${r[2]}` : r[1]! })), req.user!.id);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'hr.punches_imported', entityType: 'hr_device_punches', entityId: null, next: out, req });
  ok(res, out);
}));

// ------------------------------------------------------------------ machine API (no user session: the machine key is the credential)
export const deviceRouter = Router();
deviceRouter.post('/hr-device/punches', limit('hr device', 120), wrap(async (req, res) => {
  const key = String(req.get('x-device-key') ?? ''); if (!key.startsWith('rkdev_')) throw unauthorized('Send the machine key in the X-Device-Key header.');
  const dev = await queryOne(`SELECT id, org_id, active FROM hr_devices WHERE key_hash = $1`, [sha256(key)]);
  if (!dev || !dev.active) throw unauthorized('Unknown or switched-off machine key.');
  const b = parse(z.object({ punches: z.array(z.object({ user: z.string().trim().min(1).max(40), at: z.string().trim().min(10).max(40) })).min(1).max(500) }), req.body);
  await exec(`UPDATE hr_devices SET last_seen_at = NOW(3) WHERE id = $1`, [dev.id]);
  ok(res, await takePunches(dev.org_id, dev.id, b.punches, null));
}));
