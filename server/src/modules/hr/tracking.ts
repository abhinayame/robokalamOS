import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound, unauthorized } from '../../lib/errors.js';
import { haversineKm } from '../../lib/geo.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { csvCell, randomToken, sha256 } from '../../lib/security.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';
import { act, addDays, hrPeople, selfOf, settingsOf, tell, today, tzOf } from './common.js';
import { storeHrFile } from './self.js';

/**
 * Phase 58: live tracking of field staff.
 *  - Recorded only while the employee is checked in at work (not working from home), only if HR switched tracking on for them,
 *    and only after the employee agreed. The employee can withdraw at any time and can see everything recorded about them.
 *  - The Android staff app sends points in the background with a per-phone key (it can only send that person's location);
 *    the website sends points while the page is open. Points the phone could not send are sent later and stored once.
 *  - Distance is the sum of straight lines between good points (fake-location points, very rough points and impossible jumps are
 *    left out), so it is close to the road distance when points are frequent, but it is an estimate.
 */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const rs = (p: number | string | null) => (p == null ? null : Number(p) / 100);
const PURPOSES = ['meeting', 'demo', 'workshop', 'class', 'delivery', 'collection', 'follow_up', 'other'] as const;
const EVENT_KINDS = ['gps_off', 'gps_on', 'permission_off', 'permission_on', 'mock', 'battery_low', 'tracking_start', 'tracking_stop', 'app_stopped'] as const;
const EVENT_LABEL: Record<string, string> = {
  gps_off: 'Turned location off', gps_on: 'Turned location back on', permission_off: 'Took away the location permission', permission_on: 'Gave the location permission',
  mock: 'Used a fake-location app', no_signal: 'Nothing received', signal_back: 'Location received again', battery_low: 'Battery low', tracking_start: 'Tracking started',
  tracking_stop: 'Tracking stopped', app_stopped: 'The app was closed or stopped by the phone', consent_on: 'Agreed to tracking', consent_off: 'Withdrew agreement to tracking', jump: 'Impossible jump left out',
};
const ALERT_KINDS = new Set(['gps_off', 'permission_off', 'mock', 'app_stopped']);

// ------------------------------------------------------------------ the day's route: distance, stops, jumps (pure, tested)
export interface TrackPoint { at: Date; lat: number; lng: number; accuracy_m: number | null; speed_kmh?: number | null; battery?: number | null; mock?: boolean }
export interface Stop { from: string; to: string; minutes: number; lat: number; lng: number }
const MAX_ACC = 100;            // metres; rougher points are drawn but not counted
const MIN_MOVE = 25;            // metres; smaller moves are GPS wobble
const MAX_SPEED = 200 / 3.6;    // m/s; faster is an impossible jump
const STOP_RADIUS = 80;         // metres
const STOP_MIN = 10;            // minutes

export function analyzeDay(points: TrackPoint[]) {
  const pts = [...points].sort((a, b) => a.at.getTime() - b.at.getTime());
  const good = pts.filter((p) => !p.mock && (p.accuracy_m == null || p.accuracy_m <= MAX_ACC));
  let metres = 0; let jumps = 0; let movingSec = 0; let last: TrackPoint | null = null; const path: TrackPoint[] = [];
  for (const p of good) {
    if (!last) { last = p; path.push(p); continue; }
    const d = haversineKm(last, p) * 1000; const dt = Math.max((p.at.getTime() - last.at.getTime()) / 1000, 1);
    if (d < Math.max(MIN_MOVE, (p.accuracy_m ?? 0) * 0.5)) continue;
    if (d / dt > MAX_SPEED) { jumps++; continue; }
    // above 1.8 km/h counts as moving, so walking staff count too
    metres += d; if (d / dt > 0.5) movingSec += dt; last = p; path.push(p);
  }
  const stops: Stop[] = []; let i = 0;
  while (i < good.length) {
    const a = good[i]!; let j = i + 1;
    while (j < good.length && haversineKm(a, good[j]!) * 1000 <= STOP_RADIUS) j++;
    const end = good[j - 1]!; const mins = (end.at.getTime() - a.at.getTime()) / 60000;
    if (mins >= STOP_MIN) {
      const grp = good.slice(i, j);
      stops.push({ from: a.at.toISOString(), to: end.at.toISOString(), minutes: Math.round(mins), lat: round6(grp.reduce((s, p) => s + p.lat, 0) / grp.length), lng: round6(grp.reduce((s, p) => s + p.lng, 0) / grp.length) });
      i = j;
    } else i++;
  }
  return { km: Math.round(metres / 100) / 10, jumps, moving_minutes: Math.round(movingSec / 60), stops, points: pts.length, good_points: good.length, mock_points: pts.filter((p) => p.mock).length,
    first_at: pts[0]?.at.toISOString() ?? null, last_at: pts.at(-1)?.at.toISOString() ?? null };
}
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

async function dayBounds(orgId: string, d: string) { const tz = await tzOf(orgId); return { tz, from: zonedToUtc(d, '00:00', tz), to: zonedToUtc(addDays(d, 1), '00:00', tz) }; }
async function pointsOf(orgId: string, userId: string, from: Date, to: Date): Promise<TrackPoint[]> {
  return (await query(`SELECT at, lat, lng, accuracy_m, speed_kmh, battery, mock FROM hr_track_points WHERE org_id = $1 AND user_id = $2 AND at >= $3 AND at < $4 ORDER BY at LIMIT 20000`, [orgId, userId, from, to]))
    .map((r: any) => ({ at: new Date(r.at), lat: Number(r.lat), lng: Number(r.lng), accuracy_m: r.accuracy_m == null ? null : Number(r.accuracy_m), speed_kmh: r.speed_kmh == null ? null : Number(r.speed_kmh), battery: r.battery == null ? null : Number(r.battery), mock: !!r.mock }));
}

/** Everything about one person's day: the route, stops, visits, events, check-ins and the distance. */
export async function dayDetail(orgId: string, userId: string, d: string) {
  const { from, to } = await dayBounds(orgId, d);
  const pts = await pointsOf(orgId, userId, from, to); const a = analyzeDay(pts);
  const visits = await query(`SELECT v.*, l.name AS location_name FROM hr_visits v LEFT JOIN hr_locations l ON l.id = v.location_id WHERE v.org_id = $1 AND v.user_id = $2 AND v.started_at >= $3 AND v.started_at < $4 ORDER BY v.started_at`, [orgId, userId, from, to]);
  const events = await query(`SELECT at, kind, detail FROM hr_track_events WHERE org_id = $1 AND user_id = $2 AND at >= $3 AND at < $4 ORDER BY at`, [orgId, userId, from, to]);
  const sessions = await query(`SELECT a.id, a.kind, a.check_in_at, a.check_out_at, a.minutes, a.lat, a.lng, a.selfie_file_id, a.note, l.name AS location_name FROM hr_attendance a LEFT JOIN hr_locations l ON l.id = a.location_id
     WHERE a.org_id = $1 AND a.user_id = $2 AND a.work_date = $3 ORDER BY a.check_in_at`, [orgId, userId, d]);
  return { date: d, ...a, path: pts.map((p) => ({ at: p.at.toISOString(), lat: p.lat, lng: p.lng, accuracy_m: p.accuracy_m, speed_kmh: p.speed_kmh, battery: p.battery, mock: p.mock })),
    visits: visits.map(shapeVisit), events: events.map((e: any) => ({ ...e, label: EVENT_LABEL[e.kind] ?? e.kind })), sessions };
}
const shapeVisit = (v: any) => ({ id: v.id, user_id: v.user_id, full_name: v.full_name, client_name: v.client_name, purpose: v.purpose, notes: v.notes, outcome: v.outcome, started_at: v.started_at, ended_at: v.ended_at,
  minutes: v.ended_at ? Math.round((new Date(v.ended_at).getTime() - new Date(v.started_at).getTime()) / 60000) : null, lat: v.lat == null ? null : Number(v.lat), lng: v.lng == null ? null : Number(v.lng),
  accuracy_m: v.accuracy_m, photo_file_id: v.photo_file_id, location_name: v.location_name ?? null });

// ------------------------------------------------------------------ receiving points (from the app or the website)
const pointIn = z.object({ at: z.union([z.string().min(10).max(40), z.number()]), lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180),
  accuracy: z.coerce.number().min(0).max(100000).nullish(), speed: z.coerce.number().min(0).max(1000).nullish(), battery: z.coerce.number().int().min(0).max(100).nullish(),
  charging: z.boolean().nullish(), mock: z.boolean().nullish() });
const eventIn = z.object({ at: z.union([z.string().min(10).max(40), z.number()]), kind: z.enum(EVENT_KINDS), detail: z.string().max(200).nullish() });
const batchIn = z.object({ points: z.array(pointIn).max(1000).default([]), events: z.array(eventIn).max(100).default([]), app_version: z.string().max(20).nullish() });
const when = (v: string | number) => { const d = typeof v === 'number' ? new Date(v) : new Date(v); return Number.isNaN(d.getTime()) ? null : d; };

/** Whether this person should be tracked right now, and why not. */
export async function trackState(orgId: string, userId: string) {
  const e = await queryOne(`SELECT track_on, track_consent_at, status FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId]);
  const s = await settingsOf(orgId);
  const open = await queryOne(`SELECT id, kind, check_in_at FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND check_out_at IS NULL ORDER BY check_in_at DESC LIMIT 1`, [orgId, userId]);
  const reason = !e || e.status === 'exited' ? 'not_employee' : !e.track_on ? 'not_switched_on' : !e.track_consent_at ? 'no_consent' : !open ? 'not_checked_in' : open.kind === 'wfh' ? 'working_from_home' : null;
  return { track: reason === null, reason, ping_seconds: s.track_ping_seconds, enabled: !!e?.track_on, consent_at: e?.track_consent_at ?? null, checked_in: open ?? null };
}

export async function takeBatch(orgId: string, userId: string, raw: unknown, source: 'app' | 'web') {
  const b = parse(batchIn, raw); const st = await trackState(orgId, userId);
  const out = { received: b.points.length, stored: 0, repeated: 0, outside_duty: 0, bad_time: 0, events: 0, track: st.track, reason: st.reason, ping_seconds: st.ping_seconds };
  if (!st.enabled || !st.consent_at) { out.outside_duty = b.points.length; return out; }
  const now = Date.now(); const pts = b.points.map((p) => ({ ...p, when: when(p.at) })).filter((p) => {
    if (!p.when || p.when.getTime() > now + 120_000 || p.when.getTime() < now - 7 * 86400_000) { out.bad_time++; return false; } return true;
  });
  // keep only points taken while checked in at work (the phone may send them after check-out if it was offline)
  let sessions: any[] = [];
  if (pts.length) {
    const lo = new Date(Math.min(...pts.map((p) => p.when!.getTime()))); const hi = new Date(Math.max(...pts.map((p) => p.when!.getTime())));
    sessions = await query(`SELECT id, check_in_at, check_out_at FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND kind = 'office' AND check_in_at <= $4 AND (check_out_at IS NULL OR check_out_at >= $3)`, [orgId, userId, lo, hi]);
  }
  const rows: unknown[][] = []; let mock: Date | null = null;
  for (const p of pts) {
    const t = p.when!.getTime(); const sess = sessions.find((s) => new Date(s.check_in_at).getTime() - 60_000 <= t && (s.check_out_at == null || new Date(s.check_out_at).getTime() + 60_000 >= t));
    if (!sess) { out.outside_duty++; continue; }
    if (p.mock && (!mock || p.when! > mock)) mock = p.when!;
    rows.push([orgId, userId, sess.id, p.when, round6(p.lat), round6(p.lng), p.accuracy == null ? null : Math.round(p.accuracy), p.speed == null ? null : Math.round(p.speed * 3.6 * 10) / 10,
      p.battery ?? null, p.charging ?? null, !!p.mock, source]);
  }
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200); const vals: unknown[] = [];
    const sql = chunk.map((r) => `(${r.map((v) => { vals.push(v); return `$${vals.length}`; }).join(',')})`).join(',');
    const r = await exec(`INSERT IGNORE INTO hr_track_points (org_id, user_id, attendance_id, at, lat, lng, accuracy_m, speed_kmh, battery, charging, mock, source) VALUES ${sql}`, vals);
    const n = r.affectedRows; out.stored += n; out.repeated += chunk.length - n;
  }
  if (out.stored) {
    const e = await queryOne(`SELECT track_alerted_at FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId]);
    if (e?.track_alerted_at) { await exec(`UPDATE hr_employees SET track_alerted_at = NULL WHERE org_id = $1 AND user_id = $2`, [orgId, userId]); await addEvent(orgId, userId, new Date(), 'signal_back', null); }
  }
  if (mock) await alertOnce(orgId, userId, 'mock', mock, 'The phone reported a fake-location app. Those points are not counted.');
  for (const ev of b.events) {
    const at = when(ev.at); if (!at || at.getTime() > now + 120_000) continue;
    if (await queryOne(`SELECT 1 AS x FROM hr_track_events WHERE org_id = $1 AND user_id = $2 AND kind = $3 AND at = $4`, [orgId, userId, ev.kind, at])) continue;   // sent again after a network error
    if (ALERT_KINDS.has(ev.kind) && st.checked_in) await alertOnce(orgId, userId, ev.kind, at, ev.detail ?? null);
    else await addEvent(orgId, userId, at, ev.kind, ev.detail ?? null);
    out.events++;
  }
  return out;
}
async function addEvent(orgId: string, userId: string, at: Date, kind: string, detail: string | null) {
  await exec(`INSERT INTO hr_track_events (id, org_id, user_id, at, kind, detail) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, userId, at, kind, detail?.slice(0, 200) ?? null]);
}
/** Record the event; tell HR at most once an hour for the same person and kind. */
async function alertOnce(orgId: string, userId: string, kind: string, at: Date, detail: string | null) {
  const recent = await queryOne(`SELECT 1 AS x FROM hr_track_events WHERE org_id = $1 AND user_id = $2 AND kind = $3 AND created_at > NOW(3) - INTERVAL 1 HOUR`, [orgId, userId, kind]);
  await addEvent(orgId, userId, at, kind, detail);
  if (recent) return;
  const u = await queryOne(`SELECT full_name FROM users WHERE id = $1`, [userId]);
  await tell(orgId, await hrPeople(orgId), `${u?.full_name ?? 'An employee'}: ${EVENT_LABEL[kind]?.toLowerCase() ?? kind}`, detail ?? 'While checked in at work.', `/hrms/tracking?user=${userId}`);
}

// ------------------------------------------------------------------ the app's key (no user session: the key is the credential)
export const trackDeviceRouter = Router();
async function deviceOf(req: Request) {
  const key = String(req.get('x-track-key') ?? ''); if (!key.startsWith('rktrk_')) throw unauthorized('Send the app key in the X-Track-Key header.');
  const d = await queryOne(`SELECT d.id, d.org_id, d.user_id FROM hr_track_devices d JOIN users u ON u.id = d.user_id WHERE d.key_hash = $1 AND d.revoked_at IS NULL AND u.status = 'active' AND u.deleted_at IS NULL`, [sha256(key)]);
  if (!d) throw unauthorized('This phone is no longer linked. Open the app and sign in again.');
  return d;
}
trackDeviceRouter.get('/hr-track/status', limit('hr track', 60), wrap(async (req, res) => {
  const d = await deviceOf(req); await exec(`UPDATE hr_track_devices SET last_seen_at = NOW(3) WHERE id = $1`, [d.id]);
  const st = await trackState(d.org_id, d.user_id); ok(res, { track: st.track, reason: st.reason, ping_seconds: st.ping_seconds });
}));
trackDeviceRouter.post('/hr-track/pings', limit('hr track', 60), wrap(async (req, res) => {
  const d = await deviceOf(req);
  await exec(`UPDATE hr_track_devices SET last_seen_at = NOW(3), app_version = COALESCE($2, app_version) WHERE id = $1`, [d.id, typeof req.body?.app_version === 'string' ? req.body.app_version.slice(0, 20) : null]);
  ok(res, await takeBatch(d.org_id, d.user_id, req.body, 'app'));
}));

// ------------------------------------------------------------------ the employee (hr:self): consent, phones, own route, visits, selfie
export const trackSelfRouter = Router();
trackSelfRouter.use(requireOrg, requirePerm('hr:self'));
const me = (req: Request) => req.user!.id;
trackSelfRouter.get('/', wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, me(req)); const st = await trackState(orgId, me(req)); const s = await settingsOf(orgId);
  const devices = await query(`SELECT id, name, key_hint, app_version, created_at, last_seen_at FROM hr_track_devices WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL ORDER BY created_at DESC`, [orgId, me(req)]);
  const d = await today(orgId); const { from, to } = await dayBounds(orgId, d); const a = analyzeDay(await pointsOf(orgId, me(req), from, to));
  const visit = await queryOne(`SELECT * FROM hr_visits WHERE org_id = $1 AND user_id = $2 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`, [orgId, me(req)]);
  ok(res, { ...st, selfie_check_in: s.selfie_check_in, devices, today: { date: d, km: a.km, points: a.points, last_at: a.last_at }, open_visit: visit ? shapeVisit(visit) : null,
    km_rate: rs(s.track_km_rate_paise), keep_days: s.track_keep_days });
}));
trackSelfRouter.post('/consent', wrap(async (req, res) => {
  const b = parse(z.object({ agree: z.boolean() }), req.body); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  await exec(`UPDATE hr_employees SET track_consent_at = ${b.agree ? 'NOW(3)' : 'NULL'} WHERE org_id = $1 AND user_id = $2`, [orgId, me(req)]);
  await addEvent(orgId, me(req), new Date(), b.agree ? 'consent_on' : 'consent_off', null);
  await act(orgId, me(req), me(req), b.agree ? 'tracking_agreed' : 'tracking_withdrawn', b.agree ? 'Agreed to location tracking while checked in at work' : 'Withdrew agreement to location tracking');
  if (!b.agree) await tell(orgId, await hrPeople(orgId), `${req.user!.fullName || 'An employee'} withdrew agreement to location tracking`, null, `/hrms/tracking?user=${me(req)}`);
  ok(res, { saved: true });
}));
trackSelfRouter.post('/devices', limit('hr track key', 10), wrap(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(1).max(80).default('Phone') }), req.body); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const st = await trackState(orgId, me(req));
  if (!st.enabled) throw conflict('HR has not switched on tracking for you.', 'TRACK_OFF');
  if (!st.consent_at) throw conflict('Agree to tracking first.', 'NO_CONSENT');
  const n = await queryOne(`SELECT COUNT(*) AS n FROM hr_track_devices WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL`, [orgId, me(req)]);
  if (Number(n.n) >= 3) throw conflict('You already have 3 phones linked. Remove one first.', 'TOO_MANY');
  const key = `rktrk_${randomToken(24)}`; const id = newId();
  await exec(`INSERT INTO hr_track_devices (id, org_id, user_id, name, key_hash, key_hint) VALUES ($1,$2,$3,$4,$5,$6)`, [id, orgId, me(req), b.name, sha256(key), key.slice(0, 10)]);
  await act(orgId, me(req), me(req), 'tracking_phone_linked', b.name);
  ok(res, { id, key, ping_seconds: st.ping_seconds }, undefined, 201);
}));
trackSelfRouter.delete('/devices/:id', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r = await exec(`UPDATE hr_track_devices SET revoked_at = NOW(3) WHERE id = $1 AND org_id = $2 AND user_id = $3 AND revoked_at IS NULL`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!r.affectedRows) throw notFound('Phone');
  ok(res, { removed: true });
}));
trackSelfRouter.post('/pings', limit('hr track', 30), wrap(async (req, res) => { const orgId = orgIdOf(req); await selfOf(orgId, me(req)); ok(res, await takeBatch(orgId, me(req), req.body, 'web')); }));
trackSelfRouter.get('/day', wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, me(req)); const d = parse(z.object({ date: date.optional() }), req.query).date ?? await today(orgId);
  ok(res, await dayDetail(orgId, me(req), d));
}));
trackSelfRouter.post('/selfie/:attendanceId', limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const a = await queryOne(`SELECT id, selfie_file_id, check_in_at FROM hr_attendance WHERE id = $1 AND org_id = $2 AND user_id = $3`, [parse(uuid, req.params.attendanceId), orgId, me(req)]);
  if (!a) throw notFound('Check-in'); if (a.selfie_file_id) throw conflict('A photo is already saved for this check-in.', 'HAS_SELFIE');
  if (Date.now() - new Date(a.check_in_at).getTime() > 15 * 60_000) throw conflict('Add the photo within 15 minutes of checking in.', 'TOO_LATE');
  if (!/\.(jpe?g|png|webp|heic|heif)$/i.test(String(req.query.name ?? ''))) throw badRequest('Send a photo (JPG, PNG, WebP or HEIC).');
  const f = await storeHrFile(req, me(req)); await exec(`UPDATE hr_attendance SET selfie_file_id = $2 WHERE id = $1`, [a.id, f.id]);
  ok(res, { file_id: f.id }, undefined, 201);
}));

// visits and meetings
const visitIn = z.object({ client_name: z.string().trim().min(2).max(160), purpose: z.enum(PURPOSES).default('meeting'), notes: z.string().trim().max(2000).nullish(),
  lat: z.coerce.number().min(-90).max(90).nullish(), lng: z.coerce.number().min(-180).max(180).nullish(), accuracy: z.coerce.number().min(0).max(100000).nullish() });
async function nearestPlace(orgId: string, lat: number | null | undefined, lng: number | null | undefined) {
  if (lat == null || lng == null) return null;
  const locs = await query(`SELECT id, lat, lng, radius_m FROM hr_locations WHERE org_id = $1 AND active = TRUE`, [orgId]);
  let best: any = null; let bd = Infinity;
  for (const l of locs) { const d = haversineKm({ lat, lng }, { lat: Number(l.lat), lng: Number(l.lng) }) * 1000; if (d <= Number(l.radius_m) && d < bd) { bd = d; best = l; } }
  return best?.id ?? null;
}
trackSelfRouter.get('/visits', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = parse(z.object({ date: date.optional() }), req.query).date ?? await today(orgId); const { from, to } = await dayBounds(orgId, d);
  ok(res, (await query(`SELECT v.*, l.name AS location_name FROM hr_visits v LEFT JOIN hr_locations l ON l.id = v.location_id WHERE v.org_id = $1 AND v.user_id = $2 AND v.started_at >= $3 AND v.started_at < $4 ORDER BY v.started_at DESC`, [orgId, me(req), from, to])).map(shapeVisit));
}));
trackSelfRouter.post('/visits', limit('hr visit', 30), wrap(async (req, res) => {
  const b = parse(visitIn, req.body); const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  const open = await queryOne(`SELECT id, kind FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND check_out_at IS NULL ORDER BY check_in_at DESC LIMIT 1`, [orgId, me(req)]);
  if (!open) throw conflict('Check in first, then start the visit.', 'NOT_IN');
  if (await queryOne(`SELECT 1 AS x FROM hr_visits WHERE org_id = $1 AND user_id = $2 AND ended_at IS NULL`, [orgId, me(req)])) throw conflict('Finish your current visit first.', 'VISIT_OPEN');
  const id = newId();
  await exec(`INSERT INTO hr_visits (id, org_id, user_id, attendance_id, client_name, purpose, notes, started_at, lat, lng, accuracy_m, location_id) VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(3),$8,$9,$10,$11)`,
    [id, orgId, me(req), open.id, b.client_name, b.purpose, b.notes || null, b.lat ?? null, b.lng ?? null, b.accuracy == null ? null : Math.round(b.accuracy), await nearestPlace(orgId, b.lat, b.lng)]);
  await act(orgId, me(req), me(req), 'visit_started', `${b.client_name} (${b.purpose.replace('_', ' ')})`);
  ok(res, shapeVisit(await queryOne(`SELECT * FROM hr_visits WHERE id = $1`, [id])), undefined, 201);
}));
trackSelfRouter.post('/visits/:id/photo', limit('upload', 20), express.raw({ type: () => true, limit: `${env.UPLOAD_MAX_MB}mb` }), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const v = await queryOne(`SELECT id FROM hr_visits WHERE id = $1 AND org_id = $2 AND user_id = $3`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!v) throw notFound('Visit'); const f = await storeHrFile(req, me(req)); await exec(`UPDATE hr_visits SET photo_file_id = $2 WHERE id = $1`, [v.id, f.id]);
  ok(res, { file_id: f.id }, undefined, 201);
}));
trackSelfRouter.post('/visits/:id/end', wrap(async (req, res) => {
  const b = parse(z.object({ outcome: z.string().trim().max(500).nullish(), notes: z.string().trim().max(2000).nullish(), lat: z.coerce.number().min(-90).max(90).nullish(), lng: z.coerce.number().min(-180).max(180).nullish() }), req.body);
  const orgId = orgIdOf(req); const v = await queryOne(`SELECT id, client_name, notes FROM hr_visits WHERE id = $1 AND org_id = $2 AND user_id = $3`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!v) throw notFound('Visit');
  await exec(`UPDATE hr_visits SET ended_at = COALESCE(ended_at, NOW(3)), outcome = $2, notes = COALESCE($3, notes), end_lat = $4, end_lng = $5 WHERE id = $1`, [v.id, b.outcome || null, b.notes || null, b.lat ?? null, b.lng ?? null]);
  await act(orgId, me(req), me(req), 'visit_ended', `${v.client_name}${b.outcome ? `: ${b.outcome}` : ''}`);
  ok(res, shapeVisit(await queryOne(`SELECT * FROM hr_visits WHERE id = $1`, [v.id])));
}));

// ------------------------------------------------------------------ HR (hr:read to see, hr:manage to change)
export const trackingRouter = Router();
trackingRouter.use(requireOrg);
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage');

/** Everyone on the live map, with where they are now and how their day looks. */
trackingRouter.get('/live', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await settingsOf(orgId); const d = await today(orgId); const { from, to } = await dayBounds(orgId, d);
  const people = await query(`SELECT e.user_id, u.full_name, e.employee_code, e.department, e.designation, e.track_on, e.track_consent_at,
      (SELECT COUNT(*) FROM hr_track_devices t WHERE t.user_id = e.user_id AND t.revoked_at IS NULL) AS phones,
      (SELECT MAX(t.last_seen_at) FROM hr_track_devices t WHERE t.user_id = e.user_id AND t.revoked_at IS NULL) AS app_seen_at
     FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status <> 'exited' ORDER BY u.full_name`, [orgId]);
  const open = await query(`SELECT a.user_id, a.id, a.kind, a.check_in_at, a.selfie_file_id FROM hr_attendance a WHERE a.org_id = $1 AND a.check_out_at IS NULL`, [orgId]);
  const visits = await query(`SELECT user_id, client_name, purpose, started_at FROM hr_visits WHERE org_id = $1 AND ended_at IS NULL`, [orgId]);
  const lastEv = await query(`SELECT e.user_id, e.kind, e.at FROM hr_track_events e JOIN (SELECT user_id, MAX(at) AS at FROM hr_track_events WHERE org_id = $1 AND at >= $2 AND kind IN ('gps_off','gps_on','permission_off','permission_on') GROUP BY user_id) m ON m.user_id = e.user_id AND m.at = e.at WHERE e.org_id = $1 AND e.kind IN ('gps_off','gps_on','permission_off','permission_on')`, [orgId, from]);
  const out = [];
  for (const p of people) {
    const sess = open.find((o: any) => o.user_id === p.user_id) ?? null;
    const pts = p.track_on ? await pointsOf(orgId, p.user_id, from, to) : []; const a = analyzeDay(pts); const last = pts.at(-1) ?? null;
    const ageMin = last ? (Date.now() - last.at.getTime()) / 60000 : null; const ev = lastEv.find((x: any) => x.user_id === p.user_id);
    const evAfter = ev && (!last || new Date(ev.at).getTime() > last.at.getTime()) ? ev.kind : null;
    const recent = pts.filter((x) => Date.now() - x.at.getTime() <= 5 * 60_000 && !x.mock);
    const moving = recent.length >= 2 && haversineKm(recent[0]!, recent.at(-1)!) * 1000 > 60 || (last?.speed_kmh ?? 0) > 4;
    const status = !p.track_on ? 'off' : !p.track_consent_at ? 'no_consent' : !sess ? 'off_duty' : sess.kind === 'wfh' ? 'wfh' : evAfter === 'gps_off' || evAfter === 'permission_off' ? 'gps_off'
      : !last || ageMin! > s.track_offline_alert_min ? (Number(p.phones) ? 'no_signal' : 'no_app') : moving ? 'moving' : 'stopped';
    out.push({ user_id: p.user_id, full_name: p.full_name, employee_code: p.employee_code, department: p.department, designation: p.designation, track_on: !!p.track_on,
      consent: !!p.track_consent_at, phones: Number(p.phones), app_seen_at: p.app_seen_at, status, checked_in: sess, visit: visits.find((v: any) => v.user_id === p.user_id) ?? null,
      last: last ? { at: last.at.toISOString(), lat: last.lat, lng: last.lng, accuracy_m: last.accuracy_m, battery: last.battery, speed_kmh: last.speed_kmh, mock: last.mock, minutes_ago: Math.round(ageMin!) } : null,
      today: { km: a.km, stops: a.stops.length, points: a.points, first_at: a.first_at } });
  }
  ok(res, { date: d, ping_seconds: s.track_ping_seconds, offline_after_min: s.track_offline_alert_min, people: out });
}));
trackingRouter.get('/day/:userId', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const userId = parse(uuid, req.params.userId); const d = parse(z.object({ date: date.optional() }), req.query).date ?? await today(orgId);
  const e = await queryOne(`SELECT u.full_name, e.employee_code, e.department FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, userId]);
  if (!e) throw notFound('Employee');
  await audit({ orgId, actor: req.user, action: 'hr.route_viewed', entityType: 'user', entityId: userId, next: { date: d }, req });
  ok(res, { employee: e, ...(await dayDetail(orgId, userId, d)) });
}));

/** Distance and visits per person per day, for a date range (CSV with ?format=csv). */
trackingRouter.get('/report', read, wrap(async (req, res) => {
  const q = parse(z.object({ from: date, to: date, user_id: uuid.optional(), format: z.enum(['json', 'csv']).default('json') }), req.query); const orgId = orgIdOf(req);
  if (q.to < q.from) throw badRequest('The end date is before the start date.');
  if ((new Date(q.to).getTime() - new Date(q.from).getTime()) / 86400_000 > 62) throw badRequest('Choose at most two months.');
  const s = await settingsOf(orgId); const tz = await tzOf(orgId);
  const people = await query(`SELECT e.user_id, u.full_name, e.employee_code, e.department FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 ${q.user_id ? 'AND e.user_id = $2' : ''}
     AND EXISTS (SELECT 1 FROM hr_track_points p WHERE p.org_id = e.org_id AND p.user_id = e.user_id) ORDER BY u.full_name`, [orgId, ...(q.user_id ? [q.user_id] : [])]);
  const rows: any[] = [];
  for (const p of people) {
    for (let d = q.from; d <= q.to; d = addDays(d, 1)) {
      const from = zonedToUtc(d, '00:00', tz); const to = zonedToUtc(addDays(d, 1), '00:00', tz);
      const pts = await pointsOf(orgId, p.user_id, from, to); if (!pts.length) continue; const a = analyzeDay(pts);
      const v = await queryOne(`SELECT COUNT(*) AS n FROM hr_visits WHERE org_id = $1 AND user_id = $2 AND started_at >= $3 AND started_at < $4`, [orgId, p.user_id, from, to]);
      const ev = await queryOne(`SELECT SUM(kind IN ('gps_off','permission_off')) AS off, SUM(kind = 'no_signal') AS gaps FROM hr_track_events WHERE org_id = $1 AND user_id = $2 AND at >= $3 AND at < $4`, [orgId, p.user_id, from, to]);
      rows.push({ date: d, user_id: p.user_id, full_name: p.full_name, employee_code: p.employee_code, department: p.department, km: a.km, moving_minutes: a.moving_minutes, stops: a.stops.length,
        visits: Number(v.n), location_off: Number(ev.off ?? 0), gaps: Number(ev.gaps ?? 0), mock_points: a.mock_points, first_at: a.first_at, last_at: a.last_at,
        allowance: s.track_km_rate_paise == null ? null : Math.round(a.km * s.track_km_rate_paise) / 100 });
    }
  }
  if (q.format === 'csv') {
    const local = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '');
    const head = ['Date', 'Employee ID', 'Name', 'Department', 'Km (GPS estimate)', 'Moving minutes', 'Stops', 'Visits', 'Location turned off', 'No-signal gaps', 'Fake-location points', 'First point', 'Last point', 'Travel allowance'];
    const body = rows.map((r) => [r.date, r.employee_code, r.full_name, r.department, r.km, r.moving_minutes, r.stops, r.visits, r.location_off, r.gaps, r.mock_points, local(r.first_at), local(r.last_at), r.allowance ?? ''].map(csvCell).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="travel-${q.from}-to-${q.to}.csv"`);
    return res.send(`\ufeff${[head.join(','), ...body].join('\r\n')}`);
  }
  ok(res, { rows, km_rate: rs(s.track_km_rate_paise), total_km: Math.round(rows.reduce((t, r) => t + r.km, 0) * 10) / 10 });
}));
trackingRouter.get('/visits', read, wrap(async (req, res) => {
  const q = parse(z.object({ from: date, to: date, user_id: uuid.optional(), format: z.enum(['json', 'csv']).default('json') }), req.query); const orgId = orgIdOf(req); const tz = await tzOf(orgId);
  const from = zonedToUtc(q.from, '00:00', tz); const to = zonedToUtc(addDays(q.to, 1), '00:00', tz);
  const rows = (await query(`SELECT v.*, u.full_name, l.name AS location_name FROM hr_visits v JOIN users u ON u.id = v.user_id LEFT JOIN hr_locations l ON l.id = v.location_id
     WHERE v.org_id = $1 AND v.started_at >= $2 AND v.started_at < $3 ${q.user_id ? 'AND v.user_id = $4' : ''} ORDER BY v.started_at DESC LIMIT 2000`, [orgId, from, to, ...(q.user_id ? [q.user_id] : [])])).map(shapeVisit);
  if (q.format === 'csv') {
    const local = (v: any) => (v ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(new Date(v)) : '');
    const head = ['Employee', 'Client / school', 'Purpose', 'Started', 'Ended', 'Minutes', 'Saved location', 'Latitude', 'Longitude', 'Notes', 'Outcome', 'Photo'];
    const body = rows.map((r) => [r.full_name, r.client_name, r.purpose, local(r.started_at), local(r.ended_at), r.minutes ?? '', r.location_name ?? '', r.lat ?? '', r.lng ?? '', r.notes ?? '', r.outcome ?? '', r.photo_file_id ? 'yes' : 'no'].map(csvCell).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="visits-${q.from}-to-${q.to}.csv"`);
    return res.send(`\ufeff${[head.join(','), ...body].join('\r\n')}`);
  }
  ok(res, rows);
}));
trackingRouter.put('/people/:userId', manage, wrap(async (req, res) => {
  const b = parse(z.object({ track_on: z.boolean() }), req.body); const orgId = orgIdOf(req); const userId = parse(uuid, req.params.userId);
  const e = await queryOne(`SELECT track_on FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId]); if (!e) throw notFound('Employee');
  await exec(`UPDATE hr_employees SET track_on = $3 WHERE org_id = $1 AND user_id = $2`, [orgId, userId, b.track_on]);
  if (!b.track_on) await exec(`UPDATE hr_track_devices SET revoked_at = NOW(3) WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL`, [orgId, userId]);
  await act(orgId, userId, req.user!.id, b.track_on ? 'tracking_switched_on' : 'tracking_switched_off', b.track_on ? 'HR switched on location tracking while checked in at work' : 'HR switched off location tracking');
  if (b.track_on) await tell(orgId, [userId], 'HR switched on location tracking for you', 'It works only while you are checked in at work, and only after you agree. Open My tracking to read how it works and agree, or ask HR.', '/hrms/me/tracking');
  await audit({ orgId, actor: req.user, action: b.track_on ? 'hr.tracking_on' : 'hr.tracking_off', entityType: 'user', entityId: userId, req });
  ok(res, { saved: true });
}));
trackingRouter.get('/settings', read, wrap(async (req, res) => {
  const s = await settingsOf(orgIdOf(req));
  ok(res, { ping_seconds: s.track_ping_seconds, offline_alert_min: s.track_offline_alert_min, keep_days: s.track_keep_days, km_rate: rs(s.track_km_rate_paise), selfie_check_in: s.selfie_check_in });
}));
trackingRouter.put('/settings', manage, wrap(async (req, res) => {
  const b = parse(z.object({ ping_seconds: z.coerce.number().int().min(15).max(900), offline_alert_min: z.coerce.number().int().min(5).max(240), keep_days: z.coerce.number().int().min(7).max(400),
    km_rate: z.coerce.number().min(0).max(1000).nullish(), selfie_check_in: z.boolean() }), req.body); const orgId = orgIdOf(req); await settingsOf(orgId);
  await exec(`UPDATE hr_settings SET track_ping_seconds = $2, track_offline_alert_min = $3, track_keep_days = $4, track_km_rate_paise = $5, selfie_check_in = $6 WHERE org_id = $1`,
    [orgId, b.ping_seconds, b.offline_alert_min, b.keep_days, b.km_rate == null || b.km_rate === 0 ? null : Math.round(b.km_rate * 100), b.selfie_check_in]);
  await audit({ orgId, actor: req.user, action: 'hr.tracking_settings', entityType: 'hr_settings', entityId: null, next: b, req });
  ok(res, { saved: true });
}));

/** Travel allowance for a month: one expense claim per person (km × rate), waiting for approval like any claim. Once per person and month. */
trackingRouter.post('/allowance', manage, wrap(async (req, res) => {
  const b = parse(z.object({ month: monthQ }), req.body); const orgId = orgIdOf(req); const s = await settingsOf(orgId); const tz = await tzOf(orgId);
  if (s.track_km_rate_paise == null) throw conflict('Set the travel allowance per km in the tracking settings first.', 'NO_RATE');
  const d = await today(orgId); if (b.month > d.slice(0, 7)) throw badRequest('That month has not started yet.');
  const first = `${b.month}-01`; const last = addDays(`${addDays(first, 32).slice(0, 7)}-01`, -1);
  const from = zonedToUtc(first, '00:00', tz); const to = zonedToUtc(addDays(last, 1), '00:00', tz);
  const people = await query(`SELECT DISTINCT p.user_id, u.full_name FROM hr_track_points p JOIN users u ON u.id = p.user_id WHERE p.org_id = $1 AND p.at >= $2 AND p.at < $3`, [orgId, from, to]);
  const made: any[] = []; const skipped: any[] = [];
  for (const p of people) {
    if (await queryOne(`SELECT 1 AS x FROM hr_claims WHERE org_id = $1 AND user_id = $2 AND track_month = $3`, [orgId, p.user_id, b.month])) { skipped.push({ full_name: p.full_name, reason: 'already made' }); continue; }
    let km = 0;
    for (let day = first; day <= last; day = addDays(day, 1)) km += analyzeDay(await pointsOf(orgId, p.user_id, zonedToUtc(day, '00:00', tz), zonedToUtc(addDays(day, 1), '00:00', tz))).km;
    km = Math.round(km * 10) / 10; const paise = Math.round(km * s.track_km_rate_paise);
    if (paise < 100) { skipped.push({ full_name: p.full_name, reason: 'under ₹1' }); continue; }
    const id = newId();
    await exec(`INSERT INTO hr_claims (id, org_id, user_id, category, amount_paise, spent_on, description, track_month) VALUES ($1,$2,$3,'travel',$4,$5,$6,$7)`,
      [id, orgId, p.user_id, paise, last > d ? d : last, `Travel allowance ${b.month}: ${km} km (GPS estimate) × ₹${s.track_km_rate_paise / 100}/km`, b.month]);
    await act(orgId, p.user_id, req.user!.id, 'travel_allowance_made', `${km} km for ${b.month}: ₹${paise / 100}, waiting for approval`);
    made.push({ user_id: p.user_id, full_name: p.full_name, km, amount: paise / 100, claim_id: id });
  }
  await audit({ orgId, actor: req.user, action: 'hr.travel_allowance', entityType: 'hr_claims', entityId: null, next: { month: b.month, made: made.length }, req });
  ok(res, { month: b.month, made, skipped });
}));

// ------------------------------------------------------------------ background: "no signal" alerts and deleting old points
export async function runTrackingOnce() {
  const orgs = await query(`SELECT DISTINCT org_id FROM hr_employees WHERE track_on = TRUE`);
  for (const { org_id: orgId } of orgs) {
    const s = await settingsOf(orgId);
    const quiet = await query(`SELECT e.user_id, u.full_name, a.check_in_at, (SELECT MAX(p.at) FROM hr_track_points p WHERE p.user_id = e.user_id AND p.attendance_id = a.id) AS last_at
       FROM hr_employees e JOIN users u ON u.id = e.user_id JOIN hr_attendance a ON a.org_id = e.org_id AND a.user_id = e.user_id AND a.check_out_at IS NULL AND a.kind = 'office'
       WHERE e.org_id = $1 AND e.track_on = TRUE AND e.track_consent_at IS NOT NULL AND e.status <> 'exited' AND e.track_alerted_at IS NULL`, [orgId]);
    for (const q of quiet) {
      const since = new Date(q.last_at ?? q.check_in_at).getTime();
      if (Date.now() - since < s.track_offline_alert_min * 60_000) continue;
      await exec(`UPDATE hr_employees SET track_alerted_at = NOW(3) WHERE org_id = $1 AND user_id = $2`, [orgId, q.user_id]);
      const mins = Math.round((Date.now() - since) / 60000);
      await addEvent(orgId, q.user_id, new Date(), 'no_signal', q.last_at ? `Nothing for ${mins} minutes` : `Nothing since check-in ${mins} minutes ago`);
      await tell(orgId, await hrPeople(orgId), `${q.full_name}: no location for ${mins} minutes`, 'Checked in at work, but the phone has sent nothing. The phone may be off, out of network, or the app stopped.', `/hrms/tracking?user=${q.user_id}`);
    }
    await exec(`DELETE FROM hr_track_points WHERE org_id = $1 AND at < NOW(3) - INTERVAL ${Math.max(7, s.track_keep_days)} DAY LIMIT 50000`, [orgId]);
    await exec(`DELETE FROM hr_track_events WHERE org_id = $1 AND at < NOW(3) - INTERVAL ${Math.max(7, s.track_keep_days)} DAY LIMIT 50000`, [orgId]);
  }
}
let timer: NodeJS.Timeout | null = null;
export function startTrackingWorker() {
  if (timer) return; let busy = false;
  timer = setInterval(() => { if (busy) return; busy = true; runTrackingOnce().catch((e) => logger.warn({ err: e }, 'tracking pass failed')).finally(() => { busy = false; }); }, 60_000); timer.unref?.();
}
