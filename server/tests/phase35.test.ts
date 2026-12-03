import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, queryOne } from '../src/db/pool.js';
import { app, buildWorld, mobile, newLearner, uniq, type World } from './helpers.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { homeLink } from '../src/modules/demo/growtokens.js';

let w: World; let adminId = ''; let slug = '';
const sent: { to: string; m: SessionMessage }[] = [];
const H = (path: string) => path.replace(/^https?:\/\/[^/]+\/home\//, '/api/public/home/');
const session = async (batch: string, hoursFromNow: number) => {
  const id = randomUUID(); const t = Date.now() + hoursFromNow * 3_600_000;
  await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Class',$4,$5,$6,$7)`,
    [id, w.orgId, batch, new Date(t), new Date(t + 3_600_000), hoursFromNow < 0 ? 'completed' : 'scheduled', adminId]);
  return id;
};
const mark = (sid: string, batch: string, learner: string, status: string) => exec(`INSERT INTO attendance (id, org_id, session_id, batch_id, learner_id, status, marked_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [randomUUID(), w.orgId, sid, batch, learner, status, adminId]);
async function family(name = 'Aarav Rao', parent = 'Kavya Rao') {
  const m = mobile(); const kid = await newLearner(w, { full_name: name, parent: { full_name: parent, mobile: m }, batch_ids: [w.batches.roboA] });
  const p = (await queryOne(`SELECT parent_id FROM learner_parents WHERE learner_id = $1`, [kid.id]))!.parent_id as string;
  const link = (await w.admin.get(`/api/family/parents/${p}/home-link`)).body.data;
  return { kid: kid.id as string, parent: p, mobile: m, url: H(link.url), link };
}

beforeAll(async () => {
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
  w = await buildWorld(); slug = (await w.admin.get('/api/organizations/current')).body.data.slug;
  adminId = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail]))!.id;
  await w.admin.put('/api/demo/settings', { enabled: true, alert_emails: 'owner@robo.test' });
});
afterAll(async () => { setSessionSender(null); await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('parent home', () => {
  it('shows only this family, with classes, attendance and report cards, and rejects bad or expired links', async () => {
    const f = await family(); const other = await family('Isha Shah', 'Neha Shah');
    const s1 = await session(w.batches.roboA, -48); await mark(s1, w.batches.roboA, f.kid, 'present');
    await session(w.batches.roboA, 30);
    expect(f.link.whatsapp).toContain(`https://wa.me/91${f.mobile}`);
    const r = await request(app).get(f.url); expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body.data; expect(d.parent.first_name).toBe('Kavya'); expect(d.children).toHaveLength(1);
    const k = d.children[0];
    expect(k).toMatchObject({ first_name: 'Aarav', attendance: { present: 1, total: 1 }, makeup: { enabled: true, left_this_month: 2 }, showcase: { consent: false } });
    expect(k.next_classes.length).toBeGreaterThan(0); expect(k.reports).toHaveLength(3);
    expect(k.reports[0].url).toMatch(/\/api\/public\/report\//);
    expect(JSON.stringify(d)).not.toContain('Isha');
    expect((await request(app).get(other.url)).body.data.children[0].first_name).toBe('Isha');
    expect((await request(app).get('/api/public/home/forged.token')).status).toBe(404);
    const expired = `/api/public/home/${homeLink.token(`${f.parent}:${Math.floor(Date.now() / 86_400_000) - 1}`)}`;
    expect((await request(app).get(expired)).status).toBe(410);
    const pdf = await request(app).get(new URL(k.reports[0].url).pathname); expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toContain('application/pdf');
  });

  it('takes leave requests, and approving excuses the classes in those dates', async () => {
    const f = await family('Dev Rao', 'Kavya Rao');
    const s = await session(w.batches.roboA, 24 * 3);
    const day = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString().slice(0, 10);
    const bad = await request(app).post(`${f.url}/leave`).send({ learner_id: f.kid, from_date: day(72), to_date: day(0) }); expect(bad.status).toBe(400);
    const l = await request(app).post(`${f.url}/leave`).send({ learner_id: f.kid, from_date: day(48), to_date: day(96), reason: 'Family wedding' });
    expect(l.status, JSON.stringify(l.body)).toBe(201); expect(l.body.data.status).toBe('pending');
    expect((await request(app).post(`${f.url}/leave`).send({ learner_id: f.kid, from_date: day(72), to_date: day(72) })).status).toBe(409);   // overlaps
    const stranger = await family('Other Kid', 'Other Parent');
    expect((await request(app).post(`${stranger.url}/leave`).send({ learner_id: f.kid, from_date: day(48), to_date: day(48) })).status).toBe(404);
    const list = (await w.admin.get('/api/family/leaves')).body.data; expect(list.find((x: any) => x.id === l.body.data.id)).toMatchObject({ learner: 'Dev Rao', reason: 'Family wedding', status: 'pending' });
    const ok = await w.admin.put(`/api/family/leaves/${l.body.data.id}`, { status: 'approved' }); expect(ok.status).toBe(200); expect(ok.body.data.excused).toBeGreaterThanOrEqual(1);
    expect((await queryOne(`SELECT status, note FROM attendance WHERE session_id = $1 AND learner_id = $2`, [s, f.kid]))).toMatchObject({ status: 'excused', note: 'Leave: Family wedding' });
    expect((await w.admin.put(`/api/family/leaves/${l.body.data.id}`, { status: 'declined' })).status).toBe(409);
    // withdraw works only while pending
    const l2 = (await request(app).post(`${f.url}/leave`).send({ learner_id: f.kid, from_date: day(24 * 20), to_date: day(24 * 20) })).body.data;
    expect((await request(app).delete(`${f.url}/leave/${l2.id}`)).status).toBe(200);
    expect((await request(app).delete(`${f.url}/leave/${l.body.data.id}`)).status).toBe(409);
    // auto-approve
    await w.admin.put('/api/family/settings', { makeup_enabled: true, makeup_per_month: 2, makeup_window_days: 30, leave_auto_approve: true });
    expect((await request(app).post(`${f.url}/leave`).send({ learner_id: f.kid, from_date: day(24 * 30), to_date: day(24 * 30) })).body.data.status).toBe('approved');
    await w.admin.put('/api/family/settings', { makeup_enabled: true, makeup_per_month: 2, makeup_window_days: 30, leave_auto_approve: false });
  });

  it('books a make-up class in another batch of the same course, within the monthly limit and seats', async () => {
    const f = await family('Riya Iyer', 'Meena Iyer');
    const missed = await session(w.batches.roboA, -26); await mark(missed, w.batches.roboA, f.kid, 'absent');
    const missed2 = await session(w.batches.roboA, -50); await mark(missed2, w.batches.roboA, f.kid, 'absent');
    const missed3 = await session(w.batches.roboA, -74); await mark(missed3, w.batches.roboA, f.kid, 'excused');
    const optB = await session(w.batches.roboB, 26); await session(w.batches.pyB, 28);       // a Python class is not offered
    const optB2 = await session(w.batches.roboB, 50); const optB3 = await session(w.batches.roboB, 74);
    const k = (await request(app).get(f.url)).body.data.children[0];
    expect(k.makeup.missed.map((m: any) => m.session_id).sort()).toEqual([missed, missed2, missed3].sort());
    const opts = (await request(app).get(`${f.url}/makeup/${f.kid}/${missed}`)).body.data;
    expect(opts.map((o: any) => o.id)).toEqual(expect.arrayContaining([optB, optB2])); expect(opts.every((o: any) => o.batch === 'Robotics Batch B')).toBe(true);
    const b = await request(app).post(`${f.url}/makeup`).send({ learner_id: f.kid, missed_session_id: missed, session_id: optB }); expect(b.status, JSON.stringify(b.body)).toBe(201);
    expect((await request(app).post(`${f.url}/makeup`).send({ learner_id: f.kid, missed_session_id: missed, session_id: optB2 })).status).toBe(400);     // already made up
    expect((await request(app).post(`${f.url}/makeup`).send({ learner_id: f.kid, missed_session_id: missed2, session_id: optB2 })).status).toBe(201);
    expect((await request(app).post(`${f.url}/makeup`).send({ learner_id: f.kid, missed_session_id: missed3, session_id: optB3 })).status).toBe(409);    // 2 a month
    const home = (await request(app).get(f.url)).body.data.children[0];
    expect(home.makeup.left_this_month).toBe(0); expect(home.next_classes.some((c: any) => c.makeup && c.batch === 'Robotics Batch B')).toBe(true);
    // capacity: a full batch is not offered
    const mem = randomUUID(); const filler = await family('Seat Filler', 'Filler Parent');
    await exec(`INSERT INTO learner_batch_memberships (id, org_id, learner_id, batch_id) VALUES ($1,$2,$3,$4)`, [mem, w.orgId, filler.kid, w.batches.roboB]);
    await exec(`UPDATE batches SET capacity = 1 WHERE id = $1`, [w.batches.roboB]);
    expect((await request(app).get(`${f.url}/makeup/${f.kid}/${missed3}`)).body.data).toHaveLength(0);
    await exec(`UPDATE batches SET capacity = NULL WHERE id = $1`, [w.batches.roboB]); await exec(`DELETE FROM learner_batch_memberships WHERE id = $1`, [mem]);
    // cancel by the parent; the staff marks the other one attended
    expect((await request(app).delete(`${f.url}/makeup/${b.body.data.id}`)).status).toBe(200);
    const list = (await w.admin.get('/api/family/makeups')).body.data; const mine = list.find((x: any) => x.learner === 'Riya Iyer' && x.status === 'booked');
    expect(mine).toMatchObject({ batch: 'Robotics Batch B', missed_batch: 'Robotics Batch A' });
    expect((await w.admin.put(`/api/family/makeups/${mine.id}`, { status: 'attended' })).status).toBe(200);
    expect((await queryOne(`SELECT note FROM attendance WHERE session_id = $1 AND learner_id = $2`, [missed2, f.kid]))!.note).toBe('Made up');
  });

  it('features projects in the showcase only with the family\'s consent', async () => {
    const f = await family('Kabir Das', 'Anita Das');
    const pid = randomUUID(); const fid = randomUUID();
    await exec(`INSERT INTO portfolio_items (id, org_id, learner_id, batch_id, title, description, video_url, status, submitted_by) VALUES ($1,$2,$3,$4,'Line follower','It follows a black line','https://youtu.be/dQw4w9WgXcQ','published',$5)`, [pid, w.orgId, f.kid, w.batches.roboA, adminId]);
    await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, owner_type, owner_id, data) VALUES ($1,$2,$3,'r.png','image/png',4,'x','portfolio',$4,$5)`, [fid, w.orgId, adminId, pid, Buffer.from([137, 80, 78, 71])]);
    expect((await w.admin.put(`/api/family/showcase/${pid}`, { featured: true })).status).toBe(409);
    expect((await request(app).put(`${f.url}/showcase`).send({ learner_id: f.kid, consent: true })).status).toBe(200);
    expect((await w.admin.get('/api/family/showcase')).body.data.find((x: any) => x.id === pid)).toMatchObject({ consent: true, featured: false });
    expect((await w.admin.put(`/api/family/showcase/${pid}`, { featured: true })).status).toBe(200);
    const pub = (await request(app).get(`/api/public/showcase/${slug}`)).body.data;
    expect(pub.items).toHaveLength(1); expect(pub.items[0]).toMatchObject({ title: 'Line follower', child: 'Kabir', youtube_id: 'dQw4w9WgXcQ' });
    expect(JSON.stringify(pub)).not.toContain('Das');
    expect((await request(app).get(pub.items[0].photo_url)).status).toBe(200);
    // taking consent back removes it at once
    await request(app).put(`${f.url}/showcase`).send({ learner_id: f.kid, consent: false });
    expect((await request(app).get(`/api/public/showcase/${slug}`)).body.data.items).toHaveLength(0);
    expect((await request(app).get(pub.items[0].photo_url)).status).toBe(404);
  });
});

describe('monthly report card and the family-page bot', () => {
  it('previews the report card message for children with activity last month', async () => {
    const f = await family('Tara Nair', 'Lakshmi Nair');
    const now = new Date(); const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15, 10));
    const sid = randomUUID();
    await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Class',$4,$5,'completed',$6)`, [sid, w.orgId, w.batches.roboA, last, new Date(last.getTime() + 3_600_000), adminId]);
    await mark(sid, w.batches.roboA, f.kid, 'present');
    const tid = randomUUID();
    await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status) VALUES ($1,$2,'Report','report_${uniq()}','general','x',$3,'active')`, [tid, w.orgId, JSON.stringify(['a', 'b', 'c', 'd', 'e'])]);
    const r = await w.admin.post('/api/reminders/rules', { name: `Report ${uniq()}`, kind: 'monthly_report', audience: 'parents', template_id: tid, offset_value: 1, send_from_hour: 0, send_to_hour: 24, variables: ['{parent_name}', '{month_name}', '{attendance_pct}', '{report_link}', '{home_link}'] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const p = (await w.admin.post(`/api/reminders/rules/${r.body.data.id}/preview`)).body.data;
    const mine = p.sample.find((x: any) => x.params[0] === 'Lakshmi Nair');
    expect(mine.params[2]).toBe('100%'); expect(mine.params[3]).toMatch(/\/api\/public\/report\//); expect(mine.params[4]).toMatch(/\/home\//);
    expect(p.sample.some((x: any) => x.params[0] === 'Kavya Rao' && x.params[1] === 'Aarav')).toBe(false);   // nothing last month for the others
  });
  it('sends the family page link on WhatsApp to registered numbers only', async () => {
    const id = (await w.admin.post('/api/bots/flows', { template_key: 'parent_help' })).body.data.id;
    expect((await w.admin.post(`/api/bots/flows/${id}/active`, { active: true })).status).toBe(200);
    const flow = (await w.admin.get(`/api/bots/flows/${id}`)).body.data;
    const menu = flow.definition.steps.find((s: any) => (s.options ?? []).some((o: any) => o.next === 'home'));
    const idx = menu.options.findIndex((o: any) => o.next === 'home');
    const f = await family('Om Rao', 'Sita Rao');
    const kw = 'family page';
    await processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${f.mobile}`, text: kw, replyId: null, name: 'Sita' }]);
    await processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${f.mobile}`, text: 'My family page', replyId: `opt:${menu.id}:${idx}`, name: 'Sita' }]);
    const txt = sent.filter((x) => x.to === `+91${f.mobile}`).map((x) => (x.m as any).text ?? '').join('\n');
    expect(txt).toMatch(/\/home\/[\w:-]+\.[\w-]+/);
    const url = /https?:\/\/\S+\/home\/\S+/.exec(txt)![0];
    expect((await request(app).get(H(url))).body.data.children[0].first_name).toBe('Om');
  });
});
