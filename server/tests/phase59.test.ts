import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { zonedToUtc } from '../src/modules/attendance/time.js';
import { todayIn } from '../src/modules/fees/money.js';
import { insidePolygon, rateFor } from '../src/modules/hr/tracking.js';
import { oldRegimeDeductions, runExpiryOnce } from '../src/modules/hr/workforce.js';
import { PASSWORD, app, buildWorld, client, login, newLearner, uniq, type World } from './helpers.js';

/** Phase 59: field staff, people operations and owner tools. */
let w: World; let hr: ReturnType<typeof client>; let t1: ReturnType<typeof client>; let t2: ReturnType<typeof client>;
let t1Id = ''; let t2Id = ''; let adminId = ''; let hrId = ''; let today = ''; let partnerId = ''; let learnerId = ''; let itemId = '';
const tok: Record<string, string> = {};
const sent: { to: string; m: SessionMessage }[] = [];
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const prevMonth = (m: string) => { const [y, mm] = m.split('-').map(Number); return mm === 1 ? `${y! - 1}-12` : `${y}-${String(mm! - 1).padStart(2, '0')}`; };
const T1_PHONE = `98${String(Date.now()).slice(-8)}`;

beforeAll(async () => {
  w = await buildWorld();
  const email = `hr-${uniq()}@test.dev`;
  const r = await w.admin.post('/api/users', { full_name: 'Priya HR', email, password: PASSWORD, roles: [{ role: 'hr_manager' }] });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); hrId = r.body.data.id;
  tok.hr = await login(email); tok.t1 = await login(w.teachers.t1.email); tok.t2 = await login(w.teachers.t2.email);
  hr = client(tok.hr); t1 = client(tok.t1); t2 = client(tok.t2); t1Id = w.teachers.t1.id; t2Id = w.teachers.t2.id;
  adminId = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail])).id;
  for (const uid of [t1Id, t2Id, adminId]) {
    const a = await hr.post('/api/hr/employees', { user_id: uid, department: 'Field', designation: 'Trainer', week_offs: [], join_date: '2024-01-01', basic: 20000, hra: 5000, allowances: 5000 });
    if (a.status !== 201) throw new Error(JSON.stringify(a.body));
  }
  await exec(`UPDATE hr_employees SET reporting_manager_id = $2 WHERE user_id = $1`, [t1Id, t2Id]);     // t2 manages t1
  today = todayIn('Asia/Kolkata');
  partnerId = newId();
  await exec(`INSERT INTO demo_partners (id, org_id, name, code, lat, lng) VALUES ($1,$2,'Sunrise School',$3,17.4948,78.3996)`, [partnerId, w.orgId, `SCH${uniq()}`.slice(0, 20)]);
  learnerId = (await newLearner(w)).id;
  await exec(`INSERT INTO crm_leads (id, org_id, learner_id, counsellor_user_id) VALUES ($1,$2,$3,$4)`, [newId(), w.orgId, learnerId, t1Id]);
  itemId = newId();
  await exec(`INSERT INTO inventory_items (id, org_id, name, sku) VALUES ($1,$2,'Robot kit',$3)`, [itemId, w.orgId, `KIT${uniq()}`.slice(0, 30)]);
  await exec(`INSERT INTO inventory_stock (item_id, branch_id, qty) VALUES ($1,$2,10)`, [itemId, w.branchA]);
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: `wamid.${uniq()}` }; });
});
afterAll(() => setSessionSender(null));

describe('1-5. beat plans, nearby prompt, CRM-linked visits, visit forms and kits', () => {
  let stopSchool = ''; let stopFamily = '';
  it('HR plans a day with a school, a family and a free stop; names and positions come from the records', async () => {
    expect((await t2.put('/api/hr/field/beats', { user_id: t1Id, beat_date: today, stops: [] })).status).toBe(403);
    const r = await hr.put('/api/hr/field/beats', { user_id: t1Id, beat_date: today, note: 'West zone', stops: [
      { partner_id: partnerId, purpose: 'demo' }, { learner_id: learnerId, purpose: 'follow_up' }, { title: 'Stationery shop', purpose: 'collection' }] });
    expect(r.status).toBe(200);
    expect(r.body.data.stops.map((s: any) => s.title)).toEqual(['Sunrise School', expect.stringMatching(/^Learner /), 'Stationery shop']);
    expect(r.body.data.stops[0]).toMatchObject({ lat: 17.4948, lng: 78.3996, status: 'planned' });
    stopSchool = r.body.data.stops[0].id; stopFamily = r.body.data.stops[1].id;
    const mine = await t1.get('/api/hr/field-me/beat'); expect(mine.body.data.beat.total).toBe(3);
    const n = await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE 'Your plan for%'`, [t1Id]); expect(Number(n.n)).toBe(1);
  });
  it('copying a plan skips days that already have one', async () => {
    const id = (await hr.get(`/api/hr/field/beats?date=${today}`)).body.data.beats[0].id;
    const c = await hr.post(`/api/hr/field/beats/${id}/copy`, { dates: [today, addDays(today, 7)] });
    expect(c.body.data).toEqual({ made: [addDays(today, 7)], skipped: [today] });
  });
  it('the page tells the employee they are at a planned stop (only with a good fix)', async () => {
    const n = await t1.get('/api/hr/field-me/nearby?lat=17.49485&lng=78.39965&accuracy=20');
    expect(n.body.data.stop.title).toBe('Sunrise School'); expect(n.body.data.checked_in).toBe(false);
    expect((await t1.get('/api/hr/field-me/nearby?lat=17.49485&lng=78.39965&accuracy=900')).body.data.reason).toBe('rough_location');
    expect((await t1.get('/api/hr/field-me/nearby?lat=17.6&lng=78.6')).body.data.stop).toBeNull();
  });
  it('a visit form per purpose is required when the visit ends', async () => {
    expect((await hr.put('/api/hr/field/forms/demo', { fields: [{ key: 'students', label: 'Students in the demo', type: 'number', required: true },
      { key: 'level', label: 'Interest', type: 'choice', options: ['Low', 'High'] }] })).status).toBe(200);
    expect((await hr.put('/api/hr/field/forms/demo', { fields: [{ key: 'x', label: 'X', type: 'choice', options: ['one'] }] })).status).toBe(400);
    const f = await t1.get('/api/hr/field-me/forms'); expect(f.body.data.demo.length).toBe(2);
  });
  it('a school visit from the plan: form checked, stop done, school follow-up date set', async () => {
    expect((await t1.post('/api/hr/me/check-in', { kind: 'office' })).status).toBe(201);
    const v = await t1.post('/api/hr/track-me/visits', { client_name: 'Sunrise School', purpose: 'demo', partner_id: partnerId, beat_stop_id: stopSchool, lat: 17.4948, lng: 78.3996 });
    expect(v.status).toBe(201); expect(v.body.data.partner_id).toBe(partnerId);
    expect((await t1.post(`/api/hr/track-me/visits/${v.body.data.id}/end`, { outcome: 'Good demo' })).body.error.message).toContain('Students in the demo');
    expect((await t1.post(`/api/hr/track-me/visits/${v.body.data.id}/end`, { outcome: 'Good demo', form_answers: { students: 40, level: 'Medium' } })).status).toBe(400);
    const e = await t1.post(`/api/hr/track-me/visits/${v.body.data.id}/end`, { outcome: 'Good demo', form_answers: { students: '40', level: 'High', extra: 'dropped' }, followup_on: addDays(today, 3) });
    expect(e.status).toBe(200); expect(e.body.data.form_answers).toEqual({ students: 40, level: 'High' }); expect(e.body.data.followup_on).toBe(addDays(today, 3));
    const p = await queryOne(`SELECT DATE_FORMAT(next_followup_on, '%Y-%m-%d') AS d FROM demo_partners WHERE id = $1`, [partnerId]); expect(p.d).toBe(addDays(today, 3));
    const s = await queryOne(`SELECT done_at, visit_id FROM hr_beat_stops WHERE id = $1`, [stopSchool]); expect(s.done_at).toBeTruthy(); expect(s.visit_id).toBe(v.body.data.id);
    expect((await t1.post(`/api/hr/track-me/visits/${v.body.data.id}/end`, {})).status).toBe(409);
  });
  it('a family visit goes on the CRM timeline with a follow-up; kits need stock permission', async () => {
    const v = await t1.post('/api/hr/track-me/visits', { client_name: 'Family', purpose: 'follow_up', learner_id: learnerId, beat_stop_id: stopFamily });
    expect(v.status).toBe(201);
    expect((await t1.post(`/api/hr/track-me/visits/${v.body.data.id}/end`, { kits: [{ item_id: itemId, qty: 1 }] })).status).toBe(403);
    expect((await t1.post(`/api/hr/track-me/visits/${v.body.data.id}/end`, { outcome: 'Wants weekend batch', followup_on: addDays(today, 1) })).status).toBe(200);
    const a = await queryOne(`SELECT type, description, staff_user_id FROM crm_activities WHERE learner_id = $1 AND type = 'visit'`, [learnerId]);
    expect(a.description).toContain('Wants weekend batch'); expect(a.staff_user_id).toBe(t1Id);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM follow_ups WHERE learner_id = $1 AND assigned_to = $2 AND status = 'open'`, [learnerId, t1Id])).n)).toBe(1);
    // the stop skipped list: the free stop is skipped with a reason
    const beat = (await t1.get('/api/hr/field-me/beat')).body.data.beat;
    const free = beat.stops.find((s: any) => s.title === 'Stationery shop');
    expect((await t1.post(`/api/hr/field-me/beat/stops/${free.id}/skip`, { reason: 'Shop closed' })).status).toBe(200);
    const rep = await hr.get(`/api/hr/field/beats/report?from=${today}&to=${today}`);
    expect(rep.body.data.find((r: any) => r.user_id === t1Id)).toMatchObject({ planned: 3, done: 2, skipped: 1, missed: 0, done_pct: 67 });
  });
  it('an employee with stock permission records kits handed over on a visit: stock goes down, the move is linked', async () => {
    const admin = w.admin;
    const ci = await admin.post('/api/hr/me/check-in', { kind: 'office' }); if (ci.status !== 201) throw new Error(JSON.stringify(ci.body));
    const v = await admin.post('/api/hr/track-me/visits', { client_name: 'Sunrise School', purpose: 'delivery', partner_id: partnerId });
    if (v.status !== 201) throw new Error(JSON.stringify(v.body));
    const e = await admin.post(`/api/hr/track-me/visits/${v.body.data.id}/end`, { outcome: 'Delivered', kits: [{ item_id: itemId, qty: 3, branch_id: w.branchA }] });
    expect(e.status).toBe(200);
    expect(Number((await queryOne(`SELECT qty FROM inventory_stock WHERE item_id = $1 AND branch_id = $2`, [itemId, w.branchA])).qty)).toBe(7);
    const mv = await queryOne(`SELECT kind, qty_change, visit_id FROM inventory_moves WHERE item_id = $1`, [itemId]);
    expect(mv).toMatchObject({ kind: 'issue', qty_change: -3, visit_id: v.body.data.id });
    const tooMany = await admin.post('/api/hr/track-me/visits', { client_name: 'Extra drop', purpose: 'delivery' });
    if (tooMany.status !== 201) throw new Error(JSON.stringify(tooMany.body));
    expect((await admin.post(`/api/hr/track-me/visits/${tooMany.body.data.id}/end`, { kits: [{ item_id: itemId, qty: 99, branch_id: w.branchA }] })).status).toBe(409);
    expect((await queryOne(`SELECT ended_at FROM hr_visits WHERE id = $1`, [tooMany.body.data.id])).ended_at).toBeNull();   // nothing half-saved
    await admin.post(`/api/hr/track-me/visits/${tooMany.body.data.id}/end`, {}); await admin.post('/api/hr/me/check-out', {});
  });
});

describe('6-9. vehicle rates, day summary, areas and the team view', () => {
  it('fuel and toll bills can be claimed', async () => {
    const r = await t1.post('/api/hr/money/claims/mine', { category: 'fuel', amount: 450, spent_on: today, description: 'Petrol for school visits' });
    expect(r.status).toBe(201); expect((await queryOne(`SELECT category FROM hr_claims WHERE id = $1`, [r.body.data.id])).category).toBe('fuel');
    expect((await t1.post('/api/hr/money/claims/mine', { category: 'toll', amount: 60, spent_on: today, description: 'ORR toll' })).status).toBe(201);
  });
  it('the rate follows the vehicle; "none" gets nothing', () => {
    const s = { track_km_rate_paise: 300, track_rates_paise: { car: 900, two_wheeler: 0 } };
    expect(rateFor(s, 'car')).toBe(900); expect(rateFor(s, 'two_wheeler')).toBe(300); expect(rateFor(s, null)).toBe(300); expect(rateFor(s, 'none')).toBeNull();
  });
  it('HR saves vehicle rates and employee extras (PAN is checked)', async () => {
    expect((await hr.put('/api/hr/tracking/settings', { ping_seconds: 60, offline_alert_min: 15, keep_days: 90, km_rate: 3, selfie_check_in: false, vehicle_rates: { car: 9, two_wheeler: 4 }, daily_summary_manager: true })).status).toBe(200);
    expect((await hr.get('/api/hr/tracking/settings')).body.data.vehicle_rates).toMatchObject({ car: 9, two_wheeler: 4, public: null });
    expect((await hr.put(`/api/hr/field/employees/${t1Id}`, { pan: 'bad' })).status).toBe(400);
    expect((await hr.put(`/api/hr/field/employees/${t1Id}`, { vehicle_type: 'car', pan: 'abcde1234f', uan: '100200300400', branch_id: w.branchA })).status).toBe(200);
    expect(await queryOne(`SELECT vehicle_type, pan, uan, branch_id FROM hr_employees WHERE user_id = $1`, [t1Id])).toMatchObject({ vehicle_type: 'car', pan: 'ABCDE1234F', uan: '100200300400', branch_id: w.branchA });
  });
  it('check-out gives a day summary to the employee and (when switched on) their manager', async () => {
    const r = await t1.post('/api/hr/me/check-out', {});
    expect(r.status).toBe(200); expect(r.body.data.summary[0]).toBe((await queryOne(`SELECT full_name FROM users WHERE id = $1`, [t1Id])).full_name);
    expect(r.body.data.summary[3]).toBe('2');                                  // two visits today
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE 'Your day:%'`, [t1Id])).n)).toBe(1);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE '% checked out:%'`, [t2Id])).n)).toBe(1);
  });
  it('areas: inside/outside, and one alert a day when someone tracked works outside theirs', async () => {
    const sq: [number, number][] = [[17.4, 78.3], [17.4, 78.5], [17.6, 78.5], [17.6, 78.3]];
    expect(insidePolygon({ lat: 17.5, lng: 78.4 }, sq)).toBe(true); expect(insidePolygon({ lat: 17.7, lng: 78.4 }, sq)).toBe(false);
    expect((await hr.post('/api/hr/field/areas', { name: 'West', polygon: sq.slice(0, 2) })).status).toBe(400);
    const a = await hr.post('/api/hr/field/areas', { name: 'West', polygon: sq }); expect(a.status).toBe(201);
    expect((await hr.put(`/api/hr/field/employees/${t1Id}`, { territory_id: a.body.data.id })).status).toBe(200);
    await hr.put(`/api/hr/tracking/people/${t1Id}`, { track_on: true }); await t1.post('/api/hr/track-me/consent', { agree: true });
    const key = (await t1.post('/api/hr/track-me/devices', { name: 'Phone' })).body.data.key;
    await t1.post('/api/hr/me/check-in', { kind: 'office' });
    await exec(`UPDATE hr_attendance SET check_in_at = NOW(3) - INTERVAL 30 MINUTE WHERE user_id = $1 AND check_out_at IS NULL`, [t1Id]);
    const pts = (lat: number, ago: number) => [0, 1].map((i) => ({ at: new Date(Date.now() - (ago - i) * 60_000).toISOString(), lat, lng: 78.4, accuracy: 10 }));
    const send = (p: object[]) => request(app).post('/api/public/hr-track/pings').set('X-Track-Key', key).send({ points: p });
    await send(pts(17.5, 20));                                                           // inside: nothing
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_track_events WHERE user_id = $1 AND kind = 'outside_area'`, [t1Id])).n)).toBe(0);
    await send(pts(17.8, 10)); await send(pts(17.81, 5));
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_track_events WHERE user_id = $1 AND kind = 'outside_area'`, [t1Id])).n)).toBe(1);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE '%outside their area'`, [hrId])).n)).toBe(1);
    const live = await hr.get('/api/hr/tracking/live'); expect(live.body.data.areas[0].name).toBe('West');
  });
  it('a manager sees only their own direct reports, and the route view is logged', async () => {
    const team = await t2.get('/api/hr/field-me/team');
    expect(team.status).toBe(200); expect(team.body.data.people.map((p: any) => p.user_id)).toEqual([t1Id]); expect(team.body.data.people[0].status).toBe('stopped');
    expect((await t2.get(`/api/hr/field-me/team/day/${t1Id}`)).status).toBe(200);
    expect((await t1.get(`/api/hr/field-me/team/day/${t2Id}`)).status).toBe(403);
    expect((await t1.get('/api/hr/field-me/team')).body.data.people).toEqual([]);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'hr.team_route_viewed' AND entity_id = $1`, [t1Id])).n)).toBe(1);
    await t1.post('/api/hr/me/check-out', {});
  });
});

describe('11. shifts, roster and swaps', () => {
  let morning = ''; let evening = '';
  it('the roster decides late marks and days off', async () => {
    morning = (await hr.post('/api/hr/work/shifts', { name: 'Morning', start_time: '07:00', end_time: '15:00', grace_minutes: 10 })).body.data.id;
    evening = (await hr.post('/api/hr/work/shifts', { name: 'Evening', start_time: '13:00', end_time: '21:00', grace_minutes: 10 })).body.data.id;
    expect((await hr.post('/api/hr/work/shifts', { name: 'Morning', start_time: '07:00', end_time: '15:00' })).status).toBe(409);
    const month = today.slice(0, 7); const d1 = `${month}-01` < today ? `${month}-01` : today; const d2 = addDays(d1, 0) === today ? today : addDays(d1, 1) <= today ? addDays(d1, 1) : today;
    await exec(`DELETE FROM hr_attendance WHERE user_id = $1 AND work_date = $2`, [t2Id, d1]);
    await exec(`INSERT INTO hr_attendance (id, org_id, user_id, work_date, kind, check_in_at, check_out_at, minutes, source) VALUES ($1,$2,$3,$4,'office',$5,$6,480,'self')`,
      [newId(), w.orgId, t2Id, d1, zonedToUtc(d1, '08:00', 'Asia/Kolkata'), zonedToUtc(d1, '16:00', 'Asia/Kolkata')]);
    const before = (await t2.get(`/api/hr/me/attendance?month=${month}`)).body.data.days.find((x: any) => x.date === d1);
    expect(before.late).toBe(false);                                   // usual shift 09:00
    expect((await hr.put('/api/hr/work/roster', { entries: [{ user_id: t2Id, work_date: d1, shift: morning }] })).status).toBe(200);
    const after = (await t2.get(`/api/hr/me/attendance?month=${month}`)).body.data.days.find((x: any) => x.date === d1);
    expect(after.late).toBe(true);                                      // rostered 07:00 + 10 minutes
    if (d2 !== d1) {
      await hr.put('/api/hr/work/roster', { entries: [{ user_id: t2Id, work_date: d2, shift: 'off' }] });
      const off = (await t2.get(`/api/hr/me/attendance?month=${month}`)).body.data.days.find((x: any) => x.date === d2);
      if (!off.sessions) expect(off.status).toBe('weekoff');
    }
  });
  it('swap: the colleague agrees, then HR approves and the roster cells are exchanged', async () => {
    const day = addDays(today, 2);
    expect((await t1.post('/api/hr/my/swaps', { to_user_id: t2Id, work_date: day, reason: 'Doctor visit' })).status).toBe(400);   // not on the roster yet
    await hr.put('/api/hr/work/roster', { entries: [{ user_id: t1Id, work_date: day, shift: morning }, { user_id: t2Id, work_date: day, shift: evening }] });
    const s = await t1.post('/api/hr/my/swaps', { to_user_id: t2Id, work_date: day, reason: 'Doctor visit' }); expect(s.status).toBe(201);
    expect((await hr.post(`/api/hr/work/swaps/${s.body.data.id}/decide`, { approve: true })).status).toBe(409);       // colleague first
    expect((await t1.post(`/api/hr/my/swaps/${s.body.data.id}/answer`, { agree: true })).status).toBe(404);          // only the colleague answers
    expect((await t2.post(`/api/hr/my/swaps/${s.body.data.id}/answer`, { agree: true })).status).toBe(200);
    expect((await hr.post(`/api/hr/work/swaps/${s.body.data.id}/decide`, { approve: true })).status).toBe(200);
    const g = await hr.get(`/api/hr/work/roster?from=${day}&to=${day}`);
    expect(g.body.data.people.find((p: any) => p.user_id === t1Id).cells[day]).toBe(evening);
    expect(g.body.data.people.find((p: any) => p.user_id === t2Id).cells[day]).toBe(morning);
    const mine = await t1.get(`/api/hr/my/roster?from=${day}&to=${day}`); expect(mine.body.data.me.cells[day]).toBe(evening); expect(mine.body.data.swaps[0].status).toBe('approved');
  });
  it('repeat a week onto the next weeks', async () => {
    const r = await hr.post('/api/hr/work/roster/repeat', { week_start: addDays(today, 2), weeks: 2 }); expect(r.body.data.saved).toBe(4);
    expect((await queryOne(`SELECT shift_id FROM hr_roster WHERE user_id = $1 AND work_date = $2`, [t1Id, addDays(today, 16)])).shift_id).toBe(evening);
  });
});

describe('12-13. leave calendar, short-staffed warning, correction limit, manager approvals', () => {
  it('calendar for HR shows type and status; staff see only names in their department; approving warns when the team is thin', async () => {
    const day = addDays(today, 20);
    const a = await t2.post('/api/hr/me/leaves', { leave_type: 'casual', from_date: day, to_date: day, reason: 'Family function' });
    expect(a.status).toBe(201); expect((await hr.post(`/api/hr/leaves/${a.body.data.id}/decide`, { decision: 'approved' })).status).toBe(200);
    const b = await t1.post('/api/hr/me/leaves', { leave_type: 'casual', from_date: day, to_date: day, reason: 'Wedding' });
    const imp = await hr.get(`/api/hr/leaves/${b.body.data.id}/impact`);
    expect(imp.body.data).toMatchObject({ department: 'Field', team_size: 3, worst_away: 2 }); expect(imp.body.data.warning).toContain('2 of 3');
    const dec = await hr.post(`/api/hr/leaves/${b.body.data.id}/decide`, { decision: 'approved' }); expect(dec.body.data.warning).toContain('2 of 3');
    const cal = await hr.get(`/api/hr/work/leave-calendar?month=${day.slice(0, 7)}`);
    const cell = cal.body.data.days.find((x: any) => x.date === day); expect(cell.away.length).toBe(2); expect(cell.away[0].leave_type).toBe('casual');
    const mine = await t1.get(`/api/hr/my/leave-calendar?month=${day.slice(0, 7)}`);
    const c2 = mine.body.data.days.find((x: any) => x.date === day); expect(c2.away.length).toBe(2); expect(c2.away[0].leave_type).toBeUndefined();
  });
  it('a monthly limit on attendance corrections', async () => {
    const s = (await hr.get('/api/hr/work/settings')).body.data;
    expect((await hr.put('/api/hr/work/settings', { ...s, regularization_limit: 1 })).status).toBe(200);
    const d = addDays(today, -1);
    const one = await t1.post('/api/hr/me/requests', { kind: 'regularization', work_date: d, check_in: '09:00', check_out: '18:00', reason: 'Forgot to check in' });
    expect(one.status).toBe(201);
    const two = await t1.post('/api/hr/me/requests', { kind: 'regularization', work_date: addDays(today, -2) < `${d.slice(0, 7)}-01` ? d : addDays(today, -2), check_in: '09:00', check_out: '18:00', reason: 'Again' });
    if (addDays(today, -2).slice(0, 7) === d.slice(0, 7)) { expect(two.status).toBe(409); expect(two.body.error.code).toBe('LIMIT'); }
  });
  it('a reporting manager decides their report\'s request only when HR allows it, and never their own', async () => {
    const req = (await query(`SELECT id FROM hr_requests WHERE user_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1`, [t1Id]))[0];
    expect((await t2.post(`/api/hr/requests/${req.id}/decide`, { decision: 'approved' })).status).toBe(403);
    const s = (await hr.get('/api/hr/work/settings')).body.data;
    await hr.put('/api/hr/work/settings', { ...s, manager_approvals: true });
    const q = await t2.get('/api/hr/my/team-approvals'); expect(q.body.data.requests.map((r: any) => r.id)).toContain(req.id);
    expect((await t1.post(`/api/hr/requests/${req.id}/decide`, { decision: 'approved' })).status).toBe(403);
    expect((await t2.post(`/api/hr/requests/${req.id}/decide`, { decision: 'approved' })).status).toBe(200);
    expect((await queryOne(`SELECT status, decided_by FROM hr_requests WHERE id = $1`, [req.id]))).toMatchObject({ status: 'approved', decided_by: t2Id });
    await hr.put('/api/hr/work/settings', { ...s, manager_approvals: false, regularization_limit: null });
  });
});

describe('14. tax regime, bonuses, PF file and the yearly statement', () => {
  const month = () => today.slice(0, 7);
  const fy = () => { const y = Number(today.slice(0, 4)); const m = Number(today.slice(5, 7)); const s = m >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
  it('old-regime deductions are capped per section', () => {
    expect(oldRegimeDeductions([{ section: '80C', declared_paise: 20000000, allowed_paise: null }, { section: '80D', declared_paise: 2500000, allowed_paise: 2000000 }, { section: 'HRA', declared_paise: 6000000, allowed_paise: null }]))
      .toBe(15000000 + 2000000 + 6000000);
  });
  it('the employee declares the old regime with a proof; HR checks it; payroll uses it and adds the bonus', async () => {
    const put = await t1.put('/api/hr/my/tax', { fy: fy(), regime: 'old', items: [{ section: '80C', label: 'PPF', declared: 200000 }], submit: true });
    expect(put.status).toBe(200); expect(put.body.data.status).toBe('submitted');
    const item = put.body.data.items[0];
    const up = await request(app).post(`/api/hr/my/tax/items/${item.id}/proof?name=ppf.pdf`).set('Authorization', `Bearer ${tok.t1}`).set('Content-Type', 'application/octet-stream').send(Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF'));
    expect(up.status).toBe(200);
    const list = await hr.get(`/api/hr/work/tax?fy=${fy()}`); const row = list.body.data.rows.find((r: any) => r.user_id === t1Id); expect(row).toMatchObject({ regime: 'old', status: 'submitted', no_proof: 0 });
    expect((await hr.post(`/api/hr/work/tax/${row.id}/verify`, { allowed: [{ id: item.id, allowed: 150000 }] })).status).toBe(200);
    expect((await t1.put('/api/hr/my/tax', { fy: fy(), regime: 'new', items: [] })).status).toBe(409);
    // a bonus for this month, then payroll
    expect((await hr.post('/api/hr/work/bonuses', { month: month(), note: 'Festival bonus', rows: [{ user_id: t1Id, amount: 5000 }] })).status).toBe(201);
    expect((await hr.post('/api/hr/work/bonuses', { month: month(), note: 'x' })).status).toBe(400);
    const g = await hr.post('/api/hr/payroll/generate', { month: month(), user_ids: [t1Id, t2Id] }); expect(g.status).toBe(200);
    const p = await queryOne(`SELECT bonus_paise, tax_regime, net_paise, gross_paise, lop_paise, pf_paise, tds_paise, pt_paise, esi_paise, advance_paise, other_deduction_paise, ot_paise, reimbursement_paise FROM hr_payroll WHERE user_id = $1 AND pay_month = $2`, [t1Id, month()]);
    expect(Number(p.bonus_paise)).toBe(500000); expect(p.tax_regime).toBe('old');
    const n = (k: string) => Number(p[k]);
    expect(n('net_paise')).toBe(Math.max(n('gross_paise') - n('lop_paise') - n('pf_paise') - n('tds_paise') - n('pt_paise') - n('esi_paise') - n('advance_paise') - n('other_deduction_paise') + n('ot_paise') + n('reimbursement_paise') + n('bonus_paise'), 0));
    expect((await queryOne(`SELECT payroll_id FROM hr_bonuses WHERE user_id = $1 AND pay_month = $2`, [t1Id, month()])).payroll_id).toBeTruthy();
    // generating again does not count the bonus twice
    await hr.post('/api/hr/payroll/generate', { month: month(), user_ids: [t1Id] });
    expect(Number((await queryOne(`SELECT bonus_paise FROM hr_payroll WHERE user_id = $1 AND pay_month = $2`, [t1Id, month()])).bonus_paise)).toBe(500000);
  });
  it('PF ECR: one line per member with a UAN; the others are listed', async () => {
    const j = await hr.get(`/api/hr/work/ecr?month=${month()}&format=json`);
    expect(j.body.data.members).toBe(1); expect(j.body.data.missing).toEqual([(await queryOne(`SELECT full_name FROM users WHERE id = $1`, [t2Id])).full_name]);
    const t = await hr.get(`/api/hr/work/ecr?month=${month()}`);
    expect(t.headers['content-type']).toContain('text/plain');
    const f = t.text.split('#~#'); expect(f[0]).toBe('100200300400'); expect(f.length).toBe(11);
    expect(Number(f[6])).toBe(Math.round(Number((await queryOne(`SELECT pf_paise FROM hr_payroll WHERE user_id = $1 AND pay_month = $2`, [t1Id, month()])).pf_paise) / 100));
  });
  it('the yearly statement lists sent or paid salaries; it says it is not Form 16', async () => {
    await exec(`UPDATE hr_payroll SET status = 'paid', paid_at = NOW(3) WHERE user_id = $1 AND pay_month = $2`, [t1Id, month()]);
    const s = await t1.get(`/api/hr/my/statement?fy=${fy()}&format=json`);
    expect(s.status).toBe(200); expect(s.body.data.months.length).toBe(1); expect(s.body.data.regime).toBe('old');
    const pdf = await t1.get(`/api/hr/my/statement?fy=${fy()}`); expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((await t1.get(`/api/hr/work/statement/${t1Id}?fy=${fy()}`)).status).toBe(403);
    expect((await hr.post('/api/hr/work/bonuses', { month: month(), note: 'Late', rows: [{ user_id: t1Id, amount: 100 }] })).status).toBe(409);   // salary already paid
  });
});

describe('15. staff self-service on WhatsApp', () => {
  const wa = (text: string) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${T1_PHONE}`, text, replyId: null, name: 'Teacher', orgId: w.orgId } as any]);
  const replies = () => sent.filter((x) => x.to === `+91${T1_PHONE}`).map((x) => (x.m as any).text as string);
  it('nothing happens until HR switches it on and the employee opted in', async () => {
    await exec(`UPDATE hr_employees SET wa_phone = $2, wa_opt_in_at = NOW(3) WHERE user_id = $1`, [t1Id, `+91${T1_PHONE}`]);
    await wa('HR BALANCE');
    expect(replies().some((t) => t?.includes('leave left'))).toBe(false);
    const s = (await hr.get('/api/hr/work/settings')).body.data; await hr.put('/api/hr/work/settings', { ...s, wa_self_service: true });
    await wa('HR BALANCE'); expect(replies().at(-1)).toContain('your leave left');
  });
  it('apply for leave and check attendance by message, with the same rules as the website', async () => {
    const d = addDays(today, 25);
    await wa(`HR LEAVE casual ${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)} going home`);
    expect(replies().at(-1)).toMatch(/^Applied: Casual leave/);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_leaves WHERE user_id = $1 AND from_date = $2 AND reason = 'going home'`, [t1Id, d])).n)).toBe(1);
    await wa(`HR LEAVE casual ${d} again`); expect(replies().at(-1)).toContain('Not applied');
    await wa('HR LEAVE holiday 2030-01-01 x'); expect(replies().at(-1)).toContain('Say the kind of leave');
    await wa('hr attendance'); expect(replies().at(-1)).toContain('present');
    await wa('HR PAYSLIP'); expect(replies().at(-1)).toContain('net ₹');
    await wa('HR'); expect(replies().at(-1)).toContain('HR BALANCE');
  });
  it('a message that does not start with HR, or from another number, is not treated as staff self-service', async () => {
    const before = sent.length;
    await processInbound([{ providerId: `wamid.${uniq()}`, phone: '919000000001', text: 'HR BALANCE', replyId: null, name: 'X', orgId: w.orgId } as any]);
    expect(sent.slice(before).some((x) => ((x.m as any).text ?? '').includes('leave left'))).toBe(false);
  });
});

describe('16. targets and incentives', () => {
  it('progress comes from the records; incentives are settled once into payroll', async () => {
    const m = today.slice(0, 7); const pm = prevMonth(m);
    expect((await hr.put('/api/hr/work/targets', { month: m, user_ids: [t1Id], metric: 'visits', target: 2, incentive: 'flat', amount: 1000 })).status).toBe(200);
    const cur = (await t1.get('/api/hr/my/targets')).body.data.rows[0];
    expect(cur).toMatchObject({ metric: 'visits', target: 2, achieved: 2, pct: 100, earned: 1000, settled: false });
    expect((await hr.post('/api/hr/work/targets/settle', { month: m, pay_month: m })).status).toBe(400);   // month not over
    // last month: one visit, per-visit incentive
    await exec(`INSERT INTO hr_visits (id, org_id, user_id, client_name, purpose, started_at, ended_at) VALUES ($1,$2,$3,'Old school','meeting',$4,$4)`, [newId(), w.orgId, t1Id, zonedToUtc(`${pm}-10`, '11:00', 'Asia/Kolkata')]);
    await hr.put('/api/hr/work/targets', { month: pm, user_ids: [t1Id], metric: 'visits', target: 5, incentive: 'per_unit', amount: 200 });
    const next = `${m.slice(0, 4)}-${m.slice(5) === '12' ? '01' : String(Number(m.slice(5)) + 1).padStart(2, '0')}`.replace(/^(\d{4})-01$/, (_, y) => (m.slice(5) === '12' ? `${Number(y) + 1}-01` : `${y}-01`));
    const s = await hr.post('/api/hr/work/targets/settle', { month: pm, pay_month: next }); expect(s.status).toBe(200);
    expect(s.body.data.made).toEqual([{ full_name: expect.any(String), amount: 200 }]);
    expect((await hr.post('/api/hr/work/targets/settle', { month: pm, pay_month: next })).body.data.made).toEqual([]);
    const b = await queryOne(`SELECT kind, amount_paise, pay_month FROM hr_bonuses WHERE user_id = $1 AND kind = 'incentive'`, [t1Id]); expect(b).toMatchObject({ kind: 'incentive', amount_paise: 20000, pay_month: next });
    expect((await hr.put('/api/hr/work/targets', { month: pm, user_ids: [t1Id], metric: 'visits', target: 9 })).status).toBe(409);
  });
});

describe('17. staff surveys', () => {
  it('anonymous answers keep no user; results only from three answers; eNPS worked out', async () => {
    const c = await hr.post('/api/hr/work/surveys', { title: 'How is work?', questions: [{ key: 'rec', text: 'Would you recommend working here?', type: 'enps' }, { key: 'idea', text: 'One idea', type: 'text' }] });
    const id = c.body.data.id; expect((await t1.post(`/api/hr/my/surveys/${id}`, { answers: { rec: 9 } })).status).toBe(404);   // not open yet
    expect((await hr.post(`/api/hr/work/surveys/${id}/status`, { status: 'open' })).status).toBe(200);
    expect((await t1.post(`/api/hr/my/surveys/${id}`, { answers: { rec: 11 } })).status).toBe(400);
    expect((await t1.post(`/api/hr/my/surveys/${id}`, { answers: { rec: 9, idea: 'More robots' } })).status).toBe(201);
    expect((await t1.post(`/api/hr/my/surveys/${id}`, { answers: { rec: 9 } })).status).toBe(409);
    expect((await hr.get(`/api/hr/work/surveys/${id}/results`)).body.data.hidden).toBe(true);
    await t2.post(`/api/hr/my/surveys/${id}`, { answers: { rec: 3 } }); await w.admin.post(`/api/hr/my/surveys/${id}`, { answers: { rec: 10 } });
    const r = await hr.get(`/api/hr/work/surveys/${id}/results`);
    expect(r.body.data.hidden).toBe(false); expect(r.body.data.questions[0]).toMatchObject({ enps: 33, promoters: 2, detractors: 1 }); expect(r.body.data.questions[1].texts).toEqual(['More robots']);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_survey_answers WHERE survey_id = $1 AND user_id IS NOT NULL`, [id])).n)).toBe(0);
    expect((await t1.get('/api/hr/my/surveys')).body.data[0].done).toBe(true);
  });
});

describe('18. document and contract expiry reminders', () => {
  it('reminds at 30, 7 and 0 days, once per point', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    const up = await request(app).post(`/api/hr/employees/${t2Id}/documents?name=visa.pdf&category=Visa&expires_on=${addDays(today, 5)}`).set('Authorization', `Bearer ${tok.hr}`).set('Content-Type', 'application/octet-stream').send(pdf);
    expect(up.status).toBe(201);
    await hr.put(`/api/hr/field/employees/${t1Id}`, { contract_end: addDays(today, 20) });
    const r1 = await runExpiryOnce(w.orgId); expect(r1.sent).toBe(2);
    expect((await runExpiryOnce(w.orgId)).sent).toBe(0);
    expect(Number((await queryOne(`SELECT reminded_stage FROM hr_documents WHERE id = $1`, [up.body.data.id])).reminded_stage)).toBe(7);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE 'Your Visa expires in 5 day(s)%'`, [t2Id])).n)).toBe(1);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = $1 AND title LIKE '%contract ends in 20 day(s)%'`, [t2Id])).n)).toBe(1);   // the manager
  });
});

describe('19, 21, 22. owner page, branch comparison, audit viewer', () => {
  it('the owner page shows only the sections the person may see', async () => {
    const a = await w.admin.get('/api/owner/today'); expect(a.status).toBe(200);
    expect(Object.keys(a.body.data)).toEqual(expect.arrayContaining(['money', 'sales', 'staff', 'classes']));
    expect(a.body.data.staff.visits_today).toBeGreaterThanOrEqual(3);
    const t = await t1.get('/api/owner/today');
    if (t.status === 200) { expect(t.body.data.staff).toBeUndefined(); expect(t.body.data.profit).toBeUndefined(); }
  });
  it('branch comparison puts HRMS salaries on the employee\'s branch, as a separate column', async () => {
    const m = today.slice(0, 7);
    const r = await w.admin.get(`/api/ops/branch-compare?from=${prevMonth(m)}&to=${m}`); expect(r.status).toBe(200);
    expect(r.body.data.months).toEqual([prevMonth(m), m]);
    const a = r.body.data.branches.find((b: any) => b.branch_id === w.branchA);
    expect(a.months[m].hr_salaries).toBeGreaterThan(0); expect(a.months[m].profit_after_hr).toBeCloseTo(a.months[m].profit - a.months[m].hr_salaries, 2);
    expect((await w.admin.get(`/api/ops/branch-compare?from=2024-01&to=2025-06`)).status).toBe(400);
    const csv = await w.admin.get(`/api/ops/branch-compare?from=${m}&to=${m}&format=csv`); expect(csv.text).toContain('HRMS salaries');
    expect((await t1.get(`/api/ops/branch-compare?from=${m}&to=${m}`)).status).toBe(403);
  });
  it('audit viewer: search, dates, facets and CSV', async () => {
    const r = await w.admin.get(`/api/audit?q=beat_planned&from=${today}&to=${today}`);
    expect(r.status).toBe(200); expect(r.body.data.length).toBeGreaterThan(0); expect(r.body.data.every((x: any) => x.action.includes('beat_planned'))).toBe(true);
    expect((await w.admin.get(`/api/audit?q=beat_planned&from=${addDays(today, 1)}`)).body.data.length).toBe(0);
    const f = await w.admin.get('/api/audit/facets'); expect(f.body.data.areas.map((a: any) => a.area)).toContain('hr');
    const c = await w.admin.get(`/api/audit?action=hr.&format=csv`); expect(c.headers['content-type']).toContain('text/csv'); expect(c.text).toContain('hr.beat_planned');
    expect((await t1.get('/api/audit/facets')).status).toBe(403);
  });
});
