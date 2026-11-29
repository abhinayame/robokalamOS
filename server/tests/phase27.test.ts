import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type PaymentProvider } from '../src/modules/fees/razorpay.js';
import { generateSlots, timesFor, zonedToUtc } from '../src/modules/demo/avail.js';

class FakeRzp implements PaymentProvider { async createLink(_i: LinkInput): Promise<LinkResult> { return { ok: true, id: `plink_a${uniq()}`, shortUrl: 'https://rzp.io/i/a' }; } async cancelLink() {} }
let w: World, other: World; let admin: ReturnType<typeof client>, teacher: ReturnType<typeof client>, teacher2: ReturnType<typeof client>;
let slug = '';
const ALL = [0, 1, 2, 3, 4, 5, 6];
const slotsOf = (rule: string) => query(`SELECT s.*, (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id) AS bookings FROM demo_slots s WHERE s.availability_id = $1 AND s.starts_at > NOW(3) ORDER BY s.starts_at`, [rule]);

beforeAll(async () => {
  setPaymentProvider(new FakeRzp());
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  teacher = client(await login(w.teachers.t1.email)); teacher2 = client(await login(w.teachers.t2.email));
  await admin.put('/api/demo/settings', { enabled: true });
});
afterAll(() => setPaymentProvider(null));

describe('time maths', () => {
  it('turns a school-local time into the right instant, and lists the sessions that fit', () => {
    expect(zonedToUtc('2026-12-01', '10:00', 'Asia/Kolkata').toISOString()).toBe('2026-12-01T04:30:00.000Z');
    expect(zonedToUtc('2026-07-01', '10:00', 'Europe/London').toISOString()).toBe('2026-07-01T09:00:00.000Z');
    expect(timesFor({ start_time: '10:00', end_time: '13:00', slot_minutes: 60, gap_minutes: 0 })).toEqual(['10:00', '11:00', '12:00']);
    expect(timesFor({ start_time: '10:00', end_time: '13:00', slot_minutes: 60, gap_minutes: 15 })).toEqual(['10:00', '11:15']);
    expect(timesFor({ start_time: '16:00', end_time: '19:30', slot_minutes: 90, gap_minutes: 0 })).toEqual(['16:00', '17:30']);
  });
});

describe('demos are charged by default', () => {
  it('the school default fee is used for new hours; staff can change it', async () => {
    expect((await admin.get('/api/demo/settings')).body.data.default_price).toBe(299);
    expect((await teacher.put('/api/demo/default-price', { price: 199 })).status).toBe(403);
    expect((await admin.put('/api/demo/default-price', { price: 349 })).status).toBe(200);
    expect((await admin.get('/api/demo/settings')).body.data.default_price).toBe(349);
    await admin.put('/api/demo/default-price', { price: 299 });
  });
});

describe('recurring demo hours', () => {
  let rule = '';
  it('an admin sets daily hours; slots open for the coming days at the default fee, once only', async () => {
    const p = await admin.post('/api/demo/availability/preview', { days: ALL, start_time: '10:00', end_time: '12:00', slot_minutes: 60 }); expect(p.body.data).toEqual({ times: ['10:00', '11:00'], per_week: 14 });
    expect((await admin.post('/api/demo/availability', { days: ALL, start_time: '12:00', end_time: '11:00' })).status).toBe(400);
    const r = await admin.post('/api/demo/availability', { title: 'Build Your First Robot', days: ALL, start_time: '10:00', end_time: '12:00', slot_minutes: 60, capacity: 6, horizon_days: 3, location: 'Robokalam lab', host_user_id: w.teachers.t2.id });
    expect(r.status, JSON.stringify(r.body)).toBe(201); rule = r.body.data.id;
    expect(r.body.data.opened).toBeGreaterThanOrEqual(6);                                     // 2 a day for 3-4 days (today's may have passed)
    const s = await slotsOf(rule); expect(s.length).toBe(r.body.data.opened);
    expect(s[0]).toMatchObject({ price_paise: 29900, capacity: 6, host_user_id: w.teachers.t2.id, location: 'Robokalam lab' });
    expect(await generateSlots(rule)).toBe(0);                                                 // safe to repeat
    const pub = (await request(app).get(`/api/public/demo/${slug}/slots`)).body.data.slots.filter((x: any) => s.some((y) => y.id === x.id));
    expect(pub.length).toBe(s.length); expect(pub[0].price).toBe(299);
  });
  it('changing the hours re-makes the open slots but never touches a booked one', async () => {
    const before = await slotsOf(rule); const keep = before[0]!;
    expect((await request(app).post(`/api/public/demo/${slug}/book`).send({ slot_id: keep.id, child_name: 'Hours Kid', parent_name: 'Hours Parent', mobile: mobile() })).status).toBe(201);
    const r = await admin.put(`/api/demo/availability/${rule}`, { title: 'Build Your First Robot', days: ALL, start_time: '15:00', end_time: '17:00', slot_minutes: 60, capacity: 6, horizon_days: 3, host_user_id: w.teachers.t2.id, price: 0 });
    expect(r.status, JSON.stringify(r.body)).toBe(200); expect(r.body.data.removed).toBe(before.length - 1);
    const after = await slotsOf(rule);
    expect(after.find((x) => x.id === keep.id)).toBeTruthy();                                  // the booked one stays as it was
    expect(after.filter((x) => x.id !== keep.id).every((x) => Number(x.price_paise) === 0)).toBe(true);
  });
  it('skip dates leave holidays out', async () => {
    const dates = (await slotsOf(rule)).map((x) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(x.starts_at)));
    const skip = dates[dates.length - 1]!;
    await admin.put(`/api/demo/availability/${rule}`, { title: 'Build Your First Robot', days: ALL, start_time: '15:00', end_time: '17:00', slot_minutes: 60, capacity: 6, horizon_days: 3, host_user_id: w.teachers.t2.id, price: 0, skip_dates: [skip] });
    const now = (await slotsOf(rule)).filter((x) => Number(x.bookings) === 0).map((x) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(x.starts_at)));
    expect(now).not.toContain(skip);
  });
  it('switching the hours off removes open slots and keeps booked ones', async () => {
    const r = await admin.del(`/api/demo/availability/${rule}`); expect(r.status).toBe(200);
    const left = await slotsOf(rule); expect(left).toHaveLength(1); expect(Number(left[0]!.bookings)).toBe(1);
    expect((await admin.get('/api/demo/availability')).body.data.rules.find((x: any) => x.id === rule)).toMatchObject({ active: false });
  });
});

describe('teachers set their own hours', () => {
  it('a teacher manages only their own hours, and is never double-booked', async () => {
    const mine = await teacher.post('/api/demo/availability', { days: [1, 3, 5], start_time: '17:00', end_time: '19:00', slot_minutes: 60, horizon_days: 14 });
    expect(mine.status, JSON.stringify(mine.body)).toBe(201);
    expect((await queryOne(`SELECT host_user_id, price_paise FROM demo_availability WHERE id = $1`, [mine.body.data.id]))).toMatchObject({ host_user_id: w.teachers.t1.id, price_paise: 29900 });
    expect((await teacher.post('/api/demo/availability', { days: [1], start_time: '09:00', end_time: '10:00', host_user_id: w.teachers.t2.id })).status).toBe(403);
    // an overlapping rule for the same teacher opens nothing at times already taken
    const overlap = await teacher.post('/api/demo/availability', { days: [1, 3, 5], start_time: '17:00', end_time: '19:00', slot_minutes: 60, horizon_days: 14 });
    expect(overlap.body.data.opened).toBe(0);
    const list = (await teacher.get('/api/demo/availability')).body.data; expect(list.rules.every((x: any) => x.host_user_id === w.teachers.t1.id)).toBe(true); expect(list.can_manage_all).toBe(false);
    expect((await teacher2.get('/api/demo/availability')).body.data.rules.some((x: any) => x.host_user_id === w.teachers.t1.id)).toBe(false);
    expect((await teacher2.put(`/api/demo/availability/${mine.body.data.id}`, { days: [2], start_time: '10:00', end_time: '11:00' })).status).toBe(403);
    expect((await teacher2.del(`/api/demo/availability/${mine.body.data.id}`)).status).toBe(403);
    expect((await teacher.get('/api/demo/slots')).status).toBe(403);                          // hours only: the CRM stays closed to teachers
    expect((await other.admin.get('/api/demo/availability')).body.data.rules).toHaveLength(0);
    await exec(`UPDATE demo_availability SET active = FALSE WHERE org_id = $1`, [w.orgId]);
  });
});
