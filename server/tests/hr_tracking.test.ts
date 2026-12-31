import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { analyzeDay, runTrackingOnce, type TrackPoint } from '../src/modules/hr/tracking.js';
import { todayIn } from '../src/modules/fees/money.js';
import { PASSWORD, app, buildWorld, client, login, uniq, type World } from './helpers.js';

/** Phase 58: live tracking of field staff. */
let w: World; let other: World;
let hr: ReturnType<typeof client>; let t1: ReturnType<typeof client>; let t2: ReturnType<typeof client>;
let t1Id = ''; let hrId = ''; let key = ''; let today = ''; const tok: Record<string, string> = {};
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
// a walk east along a road: ~1.1 km in 10 steps (0.001° of longitude ≈ 106 m at 17.5°N)
const walk = (fromMsAgo: number, n = 10) => Array.from({ length: n + 1 }, (_, i) => ({ at: iso(fromMsAgo - i * 60_000), lat: 17.4948, lng: 78.3996 + i * 0.001, accuracy: 10, speed: 2, battery: 80 - i }));
const appPost = (body: object, k = key) => request(app).post('/api/public/hr-track/pings').set('X-Track-Key', k).send(body);

beforeAll(async () => {
  w = await buildWorld(); other = await buildWorld();
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Priya HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); hrId = r.body.data.id;
  tok.hr = await login(email); tok.t1 = await login(w.teachers.t1.email); tok.t2 = await login(w.teachers.t2.email);
  hr = client(tok.hr); t1 = client(tok.t1); t2 = client(tok.t2); t1Id = w.teachers.t1.id;
  for (const uid of [w.teachers.t1.id, w.teachers.t2.id]) {
    const a = await hr.post('/api/hr/employees', { user_id: uid, department: 'Field', designation: 'Trainer', week_offs: [], join_date: '2024-01-01', basic: 20000 });
    if (a.status !== 201) throw new Error(JSON.stringify(a.body));
  }
  today = todayIn('Asia/Kolkata');
});

describe('distance, stops and jumps', () => {
  const p = (min: number, lat: number, lng: number, extra: Partial<TrackPoint> = {}): TrackPoint => ({ at: new Date(Date.UTC(2026, 0, 5, 4, min)), lat, lng, accuracy_m: 10, ...extra });
  it('adds real moves, ignores wobble, rough points, fake locations and impossible jumps; finds stops', () => {
    const pts = [
      ...Array.from({ length: 11 }, (_, i) => p(i, 17.5, 78.4 + i * 0.001)),          // ~1.06 km
      p(11, 17.50005, 78.41),                                                         // 5 m wobble
      p(12, 17.6, 78.41, { accuracy_m: 900 }),                                        // very rough
      p(13, 18.5, 78.41, { mock: true }),                                             // fake location
      p(14, 19.5, 78.41),                                                             // 100+ km in a minute
      ...Array.from({ length: 16 }, (_, i) => p(15 + i, 17.5, 78.41 + (i % 2) * 0.0001)),  // standing still 15 minutes
    ];
    const a = analyzeDay(pts);
    expect(a.km).toBeGreaterThan(1.0); expect(a.km).toBeLessThan(1.2);
    expect(a.jumps).toBe(1); expect(a.mock_points).toBe(1);
    expect(a.stops.length).toBe(1); expect(a.stops[0]!.minutes).toBeGreaterThanOrEqual(15);
  });
});

describe('switching on, agreeing and linking the app', () => {
  it('HR switches tracking on per person; the employee must agree before a phone can be linked', async () => {
    expect((await t1.put(`/api/hr/tracking/people/${t1Id}`, { track_on: true })).status).toBe(403);
    expect((await t1.post('/api/hr/track-me/devices', { name: 'Redmi' })).body.error.code).toBe('TRACK_OFF');
    expect((await hr.put(`/api/hr/tracking/people/${t1Id}`, { track_on: true })).status).toBe(200);
    const n = await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE 'HR switched on location tracking%'`, [t1Id]);
    expect(Number(n.n)).toBe(1);
    expect((await t1.post('/api/hr/track-me/devices', { name: 'Redmi' })).body.error.code).toBe('NO_CONSENT');
    expect((await t1.post('/api/hr/track-me/consent', { agree: true })).status).toBe(200);
    const d = await t1.post('/api/hr/track-me/devices', { name: 'Redmi' });
    expect(d.status).toBe(201); expect(d.body.data.key).toMatch(/^rktrk_/); key = d.body.data.key;
    const me = await t1.get('/api/hr/track-me');
    expect(me.body.data.enabled).toBe(true); expect(me.body.data.track).toBe(false); expect(me.body.data.reason).toBe('not_checked_in'); expect(me.body.data.devices.length).toBe(1);
    expect(JSON.stringify(me.body.data)).not.toContain(key);   // only the hash is kept
  });
  it('a bad or missing key is refused', async () => {
    expect((await request(app).get('/api/public/hr-track/status')).status).toBe(401);
    expect((await request(app).get('/api/public/hr-track/status').set('X-Track-Key', 'rktrk_nope')).status).toBe(401);
    const s = await request(app).get('/api/public/hr-track/status').set('X-Track-Key', key);
    expect(s.status).toBe(200); expect(s.body.data).toMatchObject({ track: false, reason: 'not_checked_in', ping_seconds: 60 });
  });
});

describe('recording only while checked in at work', () => {
  it('nothing is stored before check-in or when working from home', async () => {
    const r = await appPost({ points: walk(5 * 60_000, 3) });
    expect(r.status).toBe(200); expect(r.body.data.stored).toBe(0); expect(r.body.data.outside_duty).toBe(4);
  });
  it('after an office check-in the app is told to track, points are stored once, and points from before check-in are dropped', async () => {
    expect((await t1.post('/api/hr/me/check-in', { kind: 'office' })).status).toBe(201);
    await exec(`UPDATE hr_attendance SET check_in_at = NOW(3) - INTERVAL 30 MINUTE WHERE user_id = $1 AND check_out_at IS NULL`, [t1Id]);
    const s = await request(app).get('/api/public/hr-track/status').set('X-Track-Key', key); expect(s.body.data.track).toBe(true);
    const batch = { points: [...walk(20 * 60_000), { at: iso(60 * 60_000), lat: 17.49, lng: 78.39, accuracy: 10 }], events: [{ at: iso(60_000), kind: 'battery_low', detail: '14%' }], app_version: '1.0.0' };
    const r = await appPost(batch);
    expect(r.body.data).toMatchObject({ stored: 11, outside_duty: 1, track: true, events: 1 });
    expect((await appPost(batch)).body.data).toMatchObject({ stored: 0, repeated: 11 });   // the app resends after a network error
    const dev = await queryOne(`SELECT app_version, last_seen_at FROM hr_track_devices WHERE user_id = $1`, [t1Id]); expect(dev.app_version).toBe('1.0.0'); expect(dev.last_seen_at).toBeTruthy();
  });
  it('accepts the Android app\'s exact format: times in epoch milliseconds, speed in m/s, charging flag, start event', async () => {
    const at = Date.now() - 9.5 * 60_000;   // where the walk ended, so distances in later tests stay the same
    const r = await appPost({ points: [{ at, lat: 17.4948, lng: 78.4096, accuracy: 9, speed: 5.5, mock: false, battery: 61, charging: true }],
      events: [{ at: at - 1000, kind: 'tracking_start' }], app_version: '1.0.0' });
    expect(r.body.data).toMatchObject({ stored: 1, events: 1, track: true });
    const p = await queryOne(`SELECT speed_kmh, battery, charging, mock FROM hr_track_points WHERE user_id = $1 AND at = $2`, [t1Id, new Date(at)]);
    expect(Number(p.speed_kmh)).toBeCloseTo(19.8, 1); expect(Number(p.battery)).toBe(61); expect(!!p.charging).toBe(true); expect(!!p.mock).toBe(false);
  });
  it('the website can send points too, for the signed-in person only', async () => {
    const r = await t1.post('/api/hr/track-me/pings', { points: [{ at: iso(5 * 60_000), lat: 17.4948, lng: 78.4106, accuracy: 15 }] });
    expect(r.status).toBe(200); expect(r.body.data.stored).toBe(1);
    const src = await query(`SELECT source, COUNT(*) AS n FROM hr_track_points WHERE user_id = $1 GROUP BY source ORDER BY source`, [t1Id]);
    expect(src.map((x: any) => x.source)).toEqual(['app', 'web']);
  });
  it('a fake-location point is kept but flagged, not counted, and HR is told once', async () => {
    await appPost({ points: [{ at: iso(4 * 60_000), lat: 17.6, lng: 78.5, accuracy: 5, mock: true }] });
    await appPost({ points: [{ at: iso(3 * 60_000), lat: 17.6, lng: 78.5, accuracy: 5, mock: true }] });
    const n = await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE '%fake-location%'`, [hrId]); expect(Number(n.n)).toBe(1);
    const ev = await queryOne(`SELECT COUNT(*) AS n FROM hr_track_events WHERE user_id = $1 AND kind = 'mock'`, [t1Id]); expect(Number(ev.n)).toBe(2);
  });
  it('turning location off is shown on the live map and HR is told', async () => {
    await appPost({ events: [{ at: iso(30_000), kind: 'gps_off', detail: 'Location switched off in quick settings' }] });
    const live = await hr.get('/api/hr/tracking/live');
    const me = live.body.data.people.find((p: any) => p.user_id === t1Id);
    expect(me.status).toBe('gps_off'); expect(me.today.km).toBeGreaterThan(1); expect(me.last.mock).toBe(true); expect(me.phones).toBe(1);
    const n = await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE '%turned location off%'`, [hrId]); expect(Number(n.n)).toBe(1);
  });
});

describe('visits, selfie and the day view', () => {
  it('field staff log a client visit with a photo; it shows on the route', async () => {
    const v = await t1.post('/api/hr/track-me/visits', { client_name: 'Sunrise School', purpose: 'demo', lat: 17.4948, lng: 78.4096, accuracy: 12 });
    expect(v.status).toBe(201);
    expect((await t1.post('/api/hr/track-me/visits', { client_name: 'Another' })).body.error.code).toBe('VISIT_OPEN');
    const ph = await request(app).post(`/api/hr/track-me/visits/${v.body.data.id}/photo?name=board.png`).set('Authorization', `Bearer ${tok.t1}`).set('Content-Type', 'image/png')
      .send(Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex'));
    expect(ph.status).toBe(201);
    const e = await t1.post(`/api/hr/track-me/visits/${v.body.data.id}/end`, { outcome: 'Principal agreed to a workshop' }); expect(e.body.data.ended_at).toBeTruthy();
    const day = await hr.get(`/api/hr/tracking/day/${t1Id}?date=${today}`);
    expect(day.status).toBe(200); expect(day.body.data.visits[0].client_name).toBe('Sunrise School'); expect(day.body.data.path.length).toBeGreaterThanOrEqual(12);
    expect(day.body.data.events.map((x: any) => x.kind)).toContain('gps_off');
    const mine = await t1.get('/api/hr/track-me/day');   // the employee sees what was recorded about them
    expect(mine.body.data.km).toBe(day.body.data.km);
    const audit = await queryOne(`SELECT COUNT(*) AS n FROM audit_logs WHERE org_id = $1 AND action = 'hr.route_viewed'`, [w.orgId]); expect(Number(audit.n)).toBeGreaterThan(0);
  });
  it('a selfie can be added to a fresh check-in only by its owner, once', async () => {
    const a = await queryOne(`SELECT id FROM hr_attendance WHERE user_id = $1 AND check_out_at IS NULL`, [t1Id]);
    await exec(`UPDATE hr_attendance SET check_in_at = NOW(3) - INTERVAL 1 MINUTE WHERE id = $1`, [a.id]);
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    expect((await request(app).post(`/api/hr/track-me/selfie/${a.id}?name=me.png`).set('Authorization', `Bearer ${tok.t2}`).set('Content-Type', 'image/png').send(png)).status).toBe(404);
    expect((await request(app).post(`/api/hr/track-me/selfie/${a.id}?name=me.png`).set('Authorization', `Bearer ${tok.t1}`).set('Content-Type', 'image/png').send(png)).status).toBe(201);
    expect((await request(app).post(`/api/hr/track-me/selfie/${a.id}?name=me.png`).set('Authorization', `Bearer ${tok.t1}`).set('Content-Type', 'image/png').send(png)).body.error.code).toBe('HAS_SELFIE');
  });
  it('other organizations and other employees cannot see the route', async () => {
    expect((await other.admin.get(`/api/hr/tracking/day/${t1Id}`)).status).toBe(404);
    expect((await t2.get(`/api/hr/tracking/day/${t1Id}`)).status).toBe(403);
    expect((await t2.get('/api/hr/tracking/live')).status).toBe(403);
  });
});

describe('alerts, report, allowance, withdrawal', () => {
  it('HR is told when a checked-in person sends nothing for too long, once, and again only after the signal comes back', async () => {
    await exec(`UPDATE hr_track_points SET at = at - INTERVAL 40 MINUTE, received_at = received_at WHERE user_id = $1`, [t1Id]);
    await runTrackingOnce(); await runTrackingOnce();
    const n = await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE '%no location for%'`, [hrId]); expect(Number(n.n)).toBe(1);
    await appPost({ points: [{ at: iso(10_000), lat: 17.4948, lng: 78.4106, accuracy: 10 }] });
    const back = await queryOne(`SELECT COUNT(*) AS n FROM hr_track_events WHERE user_id = $1 AND kind = 'signal_back'`, [t1Id]); expect(Number(back.n)).toBe(1);
  });
  it('the travel report and CSV give distance per person per day', async () => {
    const r = await hr.get(`/api/hr/tracking/report?from=${today}&to=${today}`);
    expect(r.status).toBe(200); const row = r.body.data.rows.find((x: any) => x.user_id === t1Id); expect(row.km).toBeGreaterThan(1); expect(row.visits).toBe(1);
    const csv = await request(app).get(`/api/hr/tracking/report?from=${today}&to=${today}&format=csv`).set('Authorization', `Bearer ${tok.hr}`);
    expect(csv.headers['content-type']).toContain('text/csv'); expect(csv.text).toContain('Km (GPS estimate)');
    const vc = await request(app).get(`/api/hr/tracking/visits?from=${today}&to=${today}&format=csv`).set('Authorization', `Bearer ${tok.hr}`); expect(vc.text).toContain('Sunrise School');
  });
  it('travel allowance becomes one claim per person per month at the set rate, waiting for approval', async () => {
    expect((await hr.post('/api/hr/tracking/allowance', { month: today.slice(0, 7) })).body.error.code).toBe('NO_RATE');
    expect((await hr.put('/api/hr/tracking/settings', { ping_seconds: 60, offline_alert_min: 15, keep_days: 90, km_rate: 4, selfie_check_in: true })).status).toBe(200);
    const a = await hr.post('/api/hr/tracking/allowance', { month: today.slice(0, 7) });
    expect(a.status).toBe(200); const mine = a.body.data.made.find((x: any) => x.user_id === t1Id); expect(mine.amount).toBeCloseTo(mine.km * 4, 1);
    const c = await queryOne(`SELECT status, category FROM hr_claims WHERE id = $1`, [mine.claim_id]); expect(c).toMatchObject({ status: 'pending', category: 'travel' });
    const again = await hr.post('/api/hr/tracking/allowance', { month: today.slice(0, 7) }); expect(again.body.data.made.length).toBe(0);
  });
  it('withdrawing agreement stops recording at once and tells HR; switching off unlinks the phones', async () => {
    expect((await t1.post('/api/hr/track-me/consent', { agree: false })).status).toBe(200);
    const r = await appPost({ points: [{ at: iso(5_000), lat: 17.4948, lng: 78.4106, accuracy: 10 }] }); expect(r.body.data).toMatchObject({ stored: 0, track: false, reason: 'no_consent' });
    const n = await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE '%withdrew agreement%'`, [hrId]); expect(Number(n.n)).toBe(1);
    expect((await hr.put(`/api/hr/tracking/people/${t1Id}`, { track_on: false })).status).toBe(200);
    expect((await appPost({ points: [] })).status).toBe(401);
  });
});
