import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mysql from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db as cfg, env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { haversineKm, parseLocation, roadKm } from '../src/lib/geo.js';
import { base32, matchStep, totpAt } from '../src/modules/auth/mfa.js';
import { followupRemindersOnce } from '../src/modules/ops/schoolpipeline.js';
import { PASSWORD, app, buildWorld, client, login, mobile, newLearner, uniq, type World } from './helpers.js';

/** Phase 55: workshop results, photo consent, school pipeline, signing online, expenses and profit, restore check, two-step sign-in, trainer distance, franchise. */
let w: World; let other: World; let partnerId = ''; let wsId = '';
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const month = new Date().toISOString().slice(0, 7);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const saved = { host: env.SMTP_HOST, from: env.SMTP_FROM };

beforeAll(async () => {
  w = await buildWorld(); other = await buildWorld();
  partnerId = (await w.admin.post('/api/demo/partners', { name: 'Gitanjali School', code: `GIT${uniq().slice(-4)}`, contact_name: 'Mr. Rao', contact_email: `principal-${uniq()}@school.test` })).body.data.id;
  const r = await w.admin.post('/api/workshops', { school_name: 'Gitanjali School', partner_id: partnerId, workshop_date: day(-5), status: 'confirmed', location: 'https://www.google.com/maps/place/x/@17.4401,78.3489,15z' });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); wsId = r.body.data.id;
});
afterAll(() => { (env as any).SMTP_HOST = saved.host; (env as any).SMTP_FROM = saved.from; });

describe('map links and distances', () => {
  it('reads the place from Google Maps links and plain numbers, and refuses nonsense', () => {
    expect(parseLocation('https://www.google.com/maps/place/Foo/@17.385044,78.486671,17z/data=!3d17.3851!4d78.4868')).toEqual({ lat: 17.3851, lng: 78.4868 });
    expect(parseLocation('https://maps.google.com/?q=17.44,78.35')).toEqual({ lat: 17.44, lng: 78.35 });
    expect(parseLocation('17.3850, 78.4867')).toEqual({ lat: 17.385, lng: 78.4867 });
    expect(parseLocation('0,0')).toBeNull(); expect(parseLocation('95, 200')).toBeNull(); expect(parseLocation('hello')).toBeNull();
    const a = { lat: 17.385, lng: 78.4867 }; const b = { lat: 17.4401, lng: 78.3489 };
    expect(haversineKm(a, b)).toBeGreaterThan(15); expect(haversineKm(a, b)).toBeLessThan(17);
    expect(roadKm(a, b)).toBeCloseTo(Math.round(haversineKm(a, b) * 1.3 * 10) / 10, 5);
  });
});

describe('1. workshop results per school', () => {
  it('counts students, certificates, parents who wrote, enquiries and children who joined, from records', async () => {
    expect((await w.admin.post(`/api/workshops/${wsId}/students`, { text: 'Asha\nBhanu\nChetan\nDeepa' })).status).toBe(201);
    const st = await query(`SELECT id FROM workshop_students WHERE workshop_id = $1 ORDER BY full_name`, [wsId]);
    const lead1 = await newLearner(w, { full_name: 'Asha Lead' }); const lead2 = await newLearner(w, { full_name: 'Bhanu Lead' });
    for (const [i, lead] of [[0, lead1.id], [1, lead2.id], [2, null]] as const)
      await exec(`INSERT INTO workshop_parent_chats (id, org_id, workshop_id, student_id, phone, lead_learner_id) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), w.orgId, wsId, st[i].id, `91${mobile()}`, lead]);
    await exec(`INSERT INTO crm_leads (id, org_id, learner_id, lead_status, converted_at) VALUES ($1,$2,$3,'converted',NOW(3)) ON DUPLICATE KEY UPDATE lead_status = 'converted', converted_at = NOW(3)`, [newId(), w.orgId, lead1.id]);
    const r = await w.admin.get(`/api/workshops/extras/results?from=${day(-30)}`);
    expect(r.status).toBe(200);
    const s = r.body.data.schools.find((x: any) => x.partner_id === partnerId);
    expect(s).toMatchObject({ school: 'Gitanjali School', workshops: 1, students: 4, certificates: 0, parents_wrote: 3, enquiries: 2, joined: 1, join_rate: 25 });
    expect((await other.admin.get('/api/workshops/extras/results')).body.data.schools.find((x: any) => x.partner_id === partnerId)).toBeUndefined();
  });
});

describe('9. trainer places and suggestions', () => {
  it('saves places from map links, refuses short links, and lists free trainers nearest first with an estimate only when a rate is set', async () => {
    expect((await w.admin.put(`/api/workshops/extras/places/trainer/${w.teachers.t1.id}`, { location: 'https://maps.app.goo.gl/abc123' })).status).toBe(400);
    expect((await w.admin.put(`/api/workshops/extras/places/trainer/${w.teachers.t1.id}`, { location: '17.4400, 78.3500', label: 'Gachibowli' })).status).toBe(200);
    expect((await w.admin.put(`/api/workshops/extras/places/trainer/${w.teachers.t2.id}`, { location: '17.3850, 78.4867', label: 'Abids' })).status).toBe(200);
    let s = (await w.admin.get(`/api/workshops/extras/suggest-trainers?date=${day(20)}&workshop_id=${wsId}`)).body.data;
    expect(s.place_known).toBe(true); expect(s.travel_rate_per_km).toBeNull();
    const mine = s.trainers.filter((t: any) => [w.teachers.t1.id, w.teachers.t2.id].includes(t.id));
    expect(mine[0].id).toBe(w.teachers.t1.id); expect(mine[0].km_estimate).toBeLessThan(1); expect(mine[1].km_estimate).toBeGreaterThan(15);
    expect(mine[0].travel_estimate).toBeNull();
    expect((await w.admin.put('/api/workshops/extras/places/rate', { travel_rate_per_km: 8 })).status).toBe(200);
    s = (await w.admin.get(`/api/workshops/extras/suggest-trainers?date=${day(20)}&workshop_id=${wsId}`)).body.data;
    const t2 = s.trainers.find((t: any) => t.id === w.teachers.t2.id);
    expect(Number(t2.travel_estimate)).toBeCloseTo(t2.km_estimate * 2 * 8, 1);
    // a trainer already booked that day is not free
    await w.admin.post('/api/workshops', { school_name: 'Other School', workshop_date: day(20), status: 'confirmed', trainer_id: w.teachers.t1.id });
    s = (await w.admin.get(`/api/workshops/extras/suggest-trainers?date=${day(20)}&workshop_id=${wsId}`)).body.data;
    expect(s.trainers.find((t: any) => t.id === w.teachers.t1.id).free).toBe(false);
    expect((await other.admin.put(`/api/workshops/extras/places/trainer/${w.teachers.t1.id}`, { location: '17.44, 78.35' })).status).toBe(404);
  });
});

describe('2. photo consent', () => {
  let kid: any;
  it('staff record it; the parent changes it from their account; every change is logged', async () => {
    kid = await newLearner(w, { full_name: 'Photo Pooja', batch_ids: [w.batches.roboA], parent: { full_name: 'Pooja Parent', mobile: mobile(), email: `pp-${uniq()}@fam.test` } });
    expect((await w.admin.get(`/api/learners/${kid.id}`)).body.data.photo_consent).toBe('unknown');
    expect((await w.admin.put(`/api/photo-consent/learners/${kid.id}`, { consent: 'yes' })).status).toBe(200);
    expect((await other.admin.put(`/api/photo-consent/learners/${kid.id}`, { consent: 'yes' })).status).toBe(404);
    const parentId = (await w.admin.get(`/api/learners/${kid.id}`)).body.data.parents[0].id;
    const pl = await w.admin.post(`/api/parents/${parentId}/login`, { password: PASSWORD });
    const parent = client(await login(pl.body.data.email));
    expect((await parent.put(`/api/privacy/family/${kid.id}/photo-consent`, { consent: 'no' })).status).toBe(200);
    expect((await parent.get(`/api/privacy/family/${kid.id}/photo-consent`)).body.data).toMatchObject({ consent: 'no', source: 'parent' });
    const other2 = await newLearner(w, { full_name: 'Not Mine' });
    expect((await parent.put(`/api/privacy/family/${other2.id}/photo-consent`, { consent: 'yes' })).status).toBe(404);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM audit_logs WHERE entity_id = $1 AND action = 'learner.photo_consent'`, [kid.id])).n)).toBe(2);
  });
  it('a class photo needs the trainer to confirm the children whose families said no are not in it', async () => {
    const c = (await w.admin.get(`/api/photo-consent/batches/${w.batches.roboA}`)).body.data;
    expect(c.no_photo.map((x: any) => x.full_name)).toContain('Photo Pooja');
    const s = (await w.admin.post(`/api/classrooms/${w.batches.roboA}/sessions`, { title: 'Gears', starts_at: new Date(Date.now() - 3 * 3600_000).toISOString(), ends_at: new Date(Date.now() - 2 * 3600_000).toISOString() })).body.data.id;
    const token = await login(w.adminEmail);
    const photo = (await request(app).post('/api/files?name=class.png').set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/octet-stream').send(PNG)).body.data.id;
    const r = await w.admin.put(`/api/classrooms/${w.batches.roboA}/sessions/${s}/log`, { summary: 'Built gears.', photo_file_id: photo });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('PHOTO_CONSENT'); expect(r.body.error.message).toContain('Photo Pooja');
    const ok2 = await w.admin.put(`/api/classrooms/${w.batches.roboA}/sessions/${s}/log`, { summary: 'Built gears.', photo_file_id: photo, photo_consent_checked: true });
    expect(ok2.status).toBe(200);
    expect(Number((await queryOne(`SELECT photo_consent_checked FROM class_logs WHERE session_id = $1`, [s])).photo_consent_checked)).toBe(1);
  });
});

describe('4. school pipeline', () => {
  it('a workshop moved the school to "workshop"; staff move it, set value, owner and follow-up; lost needs a reason', async () => {
    let b = (await w.admin.get('/api/ops/school-pipeline')).body.data;
    expect(b.schools.find((s: any) => s.id === partnerId).stage).toBe('workshop');
    expect((await w.admin.put(`/api/ops/school-pipeline/${partnerId}`, { stage: 'lost' })).status).toBe(400);
    const me = (await w.admin.get('/api/auth/me')).body.data.id ?? (await w.admin.get('/api/auth/me')).body.data.user?.id;
    expect((await w.admin.put(`/api/ops/school-pipeline/${partnerId}`, { stage: 'proposal', deal_value: 150000, owner_user_id: me, next_followup_on: day(-1), pipeline_note: 'Sent the proposal' })).status).toBe(200);
    b = (await w.admin.get('/api/ops/school-pipeline')).body.data;
    expect(b.schools.find((s: any) => s.id === partnerId)).toMatchObject({ stage: 'proposal', deal_value: '150000.00', followup_due: true });
    expect(b.stages.find((s: any) => s.stage === 'proposal')).toMatchObject({ count: 1, value: '150000.00' });
    expect((await other.admin.put(`/api/ops/school-pipeline/${partnerId}`, { stage: 'contacted' })).status).toBe(404);
  });
  it('a follow-up that is due notifies the owner once a day', async () => {
    await followupRemindersOnce();
    const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE org_id = $1 AND kind = 'school.followup'`, [w.orgId])).n);
    expect(n).toBe(1);
    await followupRemindersOnce();
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE org_id = $1 AND kind = 'school.followup'`, [w.orgId])).n)).toBe(1);
  });
});

describe('3. programmes signed online', () => {
  let agId = ''; let token = '';
  it('staff send it; the terms are frozen; the link shows them and a masked contact', async () => {
    (env as any).SMTP_HOST = 'smtp.test'; (env as any).SMTP_FROM = 'office@centre.test';
    const a = await w.admin.post('/api/ops/agreements', { partner_id: partnerId, title: 'Robotics lab 2027', start_date: day(10), end_date: day(375), students: 40, rate: 500, billing: 'monthly', status: 'active' });
    expect(a.status).toBe(201); agId = a.body.data.id;
    const s = await w.admin.post(`/api/ops/agreements/${agId}/send-for-signing`, {});
    expect(s.status).toBe(200); expect(s.body.data.emailed).toBe(true);
    token = s.body.data.url.split('/sign/')[1];
    const pg = await request(app).get(`/api/public/sign/${token}`);
    expect(pg.status).toBe(200); expect(pg.body.data.terms).toContain('Students: 40'); expect(pg.body.data.code_goes_to).toMatch(/^e-mail p\*\*\*@school\.test$/);
    expect((await request(app).get(`/api/public/sign/${'x'.repeat(43)}`)).status).toBe(404);
  });
  it('a wrong code fails and counts; the right code signs it and records who, when and from where; the terms are then locked', async () => {
    const pg = (await request(app).get(`/api/public/sign/${token}`)).body.data;
    expect((await request(app).post(`/api/public/sign/${token}/code`).send({})).status).toBe(200);
    const mail = await queryOne(`SELECT subject FROM email_outbox WHERE org_id = $1 AND subject LIKE 'Your signing code:%' ORDER BY created_at DESC LIMIT 1`, [w.orgId]);
    const code = mail.subject.match(/(\d{6})/)[1];
    const wrong = code === '000000' ? '111111' : '000000';
    const body = { signer_name: 'K. Rao', signer_title: 'Principal', agree: true, terms_sha256: pg.terms_sha256 };
    expect((await request(app).post(`/api/public/sign/${token}`).send({ ...body, code: wrong })).status).toBe(401);
    expect(Number((await queryOne(`SELECT attempts FROM agreement_sign_codes WHERE agreement_id = $1`, [agId])).attempts)).toBe(1);
    const ok2 = await request(app).post(`/api/public/sign/${token}`).set('User-Agent', 'TestBrowser/1').send({ ...body, code });
    expect(ok2.status).toBe(200);
    const a = await queryOne(`SELECT signed_at, signer_name, signer_title, signed_via, signed_user_agent FROM partner_agreements WHERE id = $1`, [agId]);
    expect(a).toMatchObject({ signer_name: 'K. Rao', signer_title: 'Principal', signed_user_agent: 'TestBrowser/1' }); expect(a.signed_at).toBeTruthy(); expect(a.signed_via).toMatch(/^e-mail/);
    expect((await request(app).post(`/api/public/sign/${token}`).send({ ...body, code })).status).toBe(409);
    const pdf = await request(app).get(`/api/public/sign/${token}/pdf`);
    expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toBe('application/pdf');
    const put = await w.admin.put(`/api/ops/agreements/${agId}`, { partner_id: partnerId, title: 'Robotics lab 2027', start_date: day(10), end_date: day(375), students: 60, rate: 500, billing: 'monthly', status: 'active', batch_ids: [] });
    expect(put.status).toBe(409); expect(put.body.error.code).toBe('SIGNED');
    expect((await w.admin.get(`/api/ops/agreements/${agId}/signed.pdf`)).status).toBe(200);
    expect((await other.admin.get(`/api/ops/agreements/${agId}/signed.pdf`)).status).toBe(404);
  });
});

describe('5. expenses and profit per branch', () => {
  it('adds expenses with checks, and works out profit from fees, expenses, school invoices and payroll', async () => {
    expect((await w.admin.post('/api/ops/expenses', { category: 'rent', amount: 0, spent_on: `${month}-01` })).status).toBe(400);
    expect((await w.admin.post('/api/ops/expenses', { category: 'rent', amount: 20000, spent_on: `${month}-01`, branch_id: other.branchA })).status).toBe(400);
    const e1 = await w.admin.post('/api/ops/expenses', { category: 'rent', amount: 20000, spent_on: `${month}-01`, branch_id: w.branchA, vendor: 'Landlord', paid_from: 'bank' });
    expect(e1.status).toBe(201);
    expect((await w.admin.post('/api/ops/expenses', { category: 'marketing', amount: 3500.5, spent_on: `${month}-01`, paid_from: 'cash', note: 'Flyers' })).status).toBe(201);
    const l = (await w.admin.get(`/api/ops/expenses?month=${month}`)).body.data;
    expect(l.total).toBe('23500.50'); expect(l.by_category.map((c: any) => c.category).sort()).toEqual(['marketing', 'rent']);
    const kid = await newLearner(w, { full_name: 'Fee Kid', branch_id: w.branchA });
    await exec(`INSERT INTO payments (id, org_id, learner_id, amount, method, status, paid_at, receipt_no, refunded_amount) VALUES ($1,$2,$3,30000,'upi','completed',NOW(3),$4,1000)`, [newId(), w.orgId, kid.id, `RCPT-${uniq()}`]).catch(async () => {
      await exec(`INSERT INTO payments (id, org_id, learner_id, amount, method, paid_at, receipt_no, refunded_amount) VALUES ($1,$2,$3,30000,'upi',NOW(3),$4,1000)`, [newId(), w.orgId, kid.id, `RCPT-${uniq()}`]);
    });
    const p = (await w.admin.get(`/api/ops/profit?month=${month}`)).body.data;
    const a = p.branches.find((b: any) => b.branch_id === w.branchA);
    expect(a).toMatchObject({ fees: '29000.00', expenses: '20000.00', profit: '9000.00' });
    const ho = p.branches.find((b: any) => b.branch_id === null);
    expect(ho.expenses).toBe('3500.50');
    expect((await other.admin.get(`/api/ops/expenses?month=${month}`)).body.data.total).toBe('0.00');
    expect((await other.admin.del(`/api/ops/expenses/${e1.body.data.id}`)).status).toBe(404);
  });
  it('exports expenses for Tally (payment vouchers) and Zoho', async () => {
    const t = await w.admin.get(`/api/ops/export?kind=expenses&format=tally&from=${month}-01&to=${day(0)}`);
    expect(t.status).toBe(200); expect(t.headers['x-rows']).toBe('2');
    expect(t.text).toContain('VCHTYPE="Payment"'); expect(t.text).toContain('Rent expenses');
    const z = await w.admin.get(`/api/ops/export?kind=expenses&format=zoho&from=${month}-01&to=${day(0)}`);
    expect(z.text.split('\r\n')[0]).toBe('Expense Date,Expense Account,Amount,Paid Through,Vendor,Reference#,Description');
  });
});

describe('8. two-step sign-in', () => {
  const email = () => `acct-${uniq()}@test.dev`;
  async function staffUser(role = 'accountant') {
    const e = email();
    const r = await w.admin.post('/api/users', { full_name: 'Accountant Anu', email: e, password: PASSWORD, roles: [{ role }] });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    return e;
  }
  it('codes follow RFC 6238', () => {
    const secret = base32(Buffer.from('12345678901234567890'));
    expect(totpAt(secret, Math.floor(59 / 30))).toBe('287082');            // RFC 6238 test vector (SHA-1, 6 digits)
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(matchStep(secret, '287082', 59_000)).toBe(1);
  });
  it('a user turns it on; then the password alone opens no session; the code does, once', async () => {
    const e = await staffUser(); const me = client(await login(e));
    const st = await me.post('/api/auth/mfa/enable/start', {});
    expect(st.status).toBe(200); expect(st.body.data.qr_svg).toContain('<svg');
    const secret = st.body.data.secret.replace(/\s/g, '');
    const step = Math.floor(Date.now() / 30_000);
    const fin = await me.post('/api/auth/mfa/enable/finish', { code: totpAt(secret, step) });
    expect(fin.status).toBe(200); expect(fin.body.data.recovery_codes).toHaveLength(10);
    const l1 = await request(app).post('/api/auth/login').set('X-Token-Delivery', 'body').send({ email: e, password: PASSWORD });
    expect(l1.status).toBe(200); expect(l1.body.data.mfa_required).toBe(true); expect(l1.body.data.access_token).toBeUndefined(); expect(l1.headers['set-cookie']).toBeUndefined();
    const bad = await request(app).post('/api/auth/mfa/verify').send({ mfa_token: l1.body.data.mfa_token, code: totpAt(secret, step) });   // already used
    expect(bad.status).toBe(401);
    const good = await request(app).post('/api/auth/mfa/verify').set('X-Token-Delivery', 'body').send({ mfa_token: l1.body.data.mfa_token, code: totpAt(secret, step + 1) });
    expect(good.status).toBe(200); expect(good.body.data.access_token).toBeTruthy();
    const l2 = await request(app).post('/api/auth/login').send({ email: e, password: PASSWORD });
    const rc = await request(app).post('/api/auth/mfa/verify').send({ mfa_token: l2.body.data.mfa_token, code: fin.body.data.recovery_codes[0] });
    expect(rc.status).toBe(200); expect(rc.body.data.recovery_codes_left).toBe(9);
    const l3 = await request(app).post('/api/auth/login').send({ email: e, password: PASSWORD });
    expect((await request(app).post('/api/auth/mfa/verify').send({ mfa_token: l3.body.data.mfa_token, code: fin.body.data.recovery_codes[0] })).status).toBe(401);
    expect((await request(app).post('/api/auth/mfa/verify').send({ mfa_token: 'x'.repeat(40), code: '123456' })).status).toBe(401);
  });
  it('an organization can require it for staff; they set it up at sign-in; teachers are not affected', async () => {
    expect((await w.admin.put('/api/security/two-step', { required: true })).status).toBe(409);   // the admin must have it first
    const adminSecretStart = await w.admin.post('/api/auth/mfa/enable/start', {});
    const sec = adminSecretStart.body.data.secret.replace(/\s/g, '');
    expect((await w.admin.post('/api/auth/mfa/enable/finish', { code: totpAt(sec, Math.floor(Date.now() / 30_000)) })).status).toBe(200);
    expect((await w.admin.put('/api/security/two-step', { required: true })).status).toBe(200);
    const e = await staffUser();
    const l = await request(app).post('/api/auth/login').send({ email: e, password: PASSWORD });
    expect(l.body.data.mfa_setup_required).toBe(true);
    const st = await request(app).post('/api/auth/mfa/setup/start').send({ mfa_token: l.body.data.mfa_token });
    const s2 = st.body.data.secret.replace(/\s/g, '');
    const fin = await request(app).post('/api/auth/mfa/setup/finish').send({ mfa_token: l.body.data.mfa_token, code: totpAt(s2, Math.floor(Date.now() / 30_000)) });
    expect(fin.status).toBe(200); expect(fin.body.data.user.email).toBe(e); expect(fin.body.data.recovery_codes).toHaveLength(10);
    const t = await request(app).post('/api/auth/login').set('X-Token-Delivery', 'body').send({ email: w.teachers.t1.email, password: PASSWORD });
    expect(t.body.data.access_token).toBeTruthy();
    const list = (await w.admin.get('/api/security/two-step')).body.data;
    const u = list.staff.find((x: any) => x.email === e); expect(u.enabled).toBe(true);
    expect((await w.admin.post(`/api/security/two-step/users/${u.id}/reset`, {})).status).toBe(200);
    expect((await request(app).post('/api/auth/login').send({ email: e, password: PASSWORD })).body.data.mfa_setup_required).toBe(true);
    // leave the shared world as it was
    await exec(`UPDATE organizations SET mfa_required = 0 WHERE id = $1`, [w.orgId]);
    await exec(`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_recovery = NULL, totp_last_step = NULL WHERE lower(email) = $1`, [w.adminEmail.toLowerCase()]);
  });
});

describe('10. franchise centres', () => {
  it('the platform links a centre; the head office sees totals only and records a royalty; the centre sees its statement', async () => {
    const sa = client(w.superToken);
    expect((await sa.put(`/api/franchise/platform/${other.orgId}`, { parent_org_id: other.orgId, royalty_percent: 10 })).status).toBe(400);
    expect((await sa.put(`/api/franchise/platform/${other.orgId}`, { parent_org_id: w.orgId, royalty_percent: 10 })).status).toBe(200);
    expect((await sa.put(`/api/franchise/platform/${w.orgId}`, { parent_org_id: other.orgId, royalty_percent: 5 })).status).toBe(400);   // a head office cannot be a centre
    expect((await w.admin.put(`/api/franchise/platform/${other.orgId}`, { parent_org_id: null, royalty_percent: null })).status).toBe(403);
    const kid = await newLearner(other, { full_name: 'Centre Kid', batch_ids: [other.batches.roboA] });
    await exec(`INSERT INTO payments (id, org_id, learner_id, amount, method, paid_at, receipt_no, refunded_amount) VALUES ($1,$2,$3,12000,'upi',NOW(3),$4,0)`, [newId(), other.orgId, kid.id, `RCPT-${uniq()}`]);
    const f = (await w.admin.get(`/api/franchise?month=${month}`)).body.data;
    const c = f.centres.find((x: any) => x.org_id === other.orgId);
    expect(c).toMatchObject({ royalty_percent: 10, collected: '12000.00', royalty_due: '1200.00' });
    expect(c.active_students).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(f)).not.toContain('Centre Kid');
    expect((await other.admin.get(`/api/franchise?month=${month}`)).body.data.centres).toEqual([]);
    expect((await w.admin.post('/api/franchise/royalties', { org_id: other.orgId, month, received_on: day(0) })).status).toBe(400);   // the month must be over
    const prev = (() => { const [y, m] = month.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; })();
    expect((await w.admin.post('/api/franchise/royalties', { org_id: other.orgId, month: prev, received_on: day(0), reference: 'NEFT 123' })).status).toBe(201);
    expect((await w.admin.post('/api/franchise/royalties', { org_id: other.orgId, month: prev, received_on: day(0) })).status).toBe(409);
    const mine = (await other.admin.get('/api/franchise/mine')).body.data;
    expect(mine).toMatchObject({ is_centre: true, royalty_percent: 10 }); expect(mine.months.find((m: any) => m.month === prev).received.reference).toBe('NEFT 123');
    await sa.put(`/api/franchise/platform/${other.orgId}`, { parent_org_id: null, royalty_percent: null });
  });
});

describe('7. monthly restore check', () => {
  const SCRATCH = 'rk_restore_check_test';
  async function canCreate() {
    try { const a = await mysql.createConnection({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password }); await a.query(`CREATE DATABASE IF NOT EXISTS \`${SCRATCH}\``); await a.end(); return true; } catch { return false; }
  }
  it('refuses the app\'s own database, then restores the newest backup into the scratch database, checks it and empties it', async () => {
    if (!(await canCreate())) return;
    const { runBackup, runRestoreCheck, restoreCheckStatus } = await import('../src/modules/system/dbbackup.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rkrc-'));
    const before = { dir: env.BACKUP_DIR, pass: env.BACKUP_PASSPHRASE, rc: env.RESTORE_CHECK_DATABASE };
    try {
      (env as any).BACKUP_DIR = dir; (env as any).BACKUP_PASSPHRASE = 'test-only-passphrase-55';
      (env as any).RESTORE_CHECK_DATABASE = cfg.database;
      expect(await runRestoreCheck('manual')).toMatchObject({ skipped: true });
      (env as any).RESTORE_CHECK_DATABASE = SCRATCH;
      let b = await runBackup('manual');
      for (let i = 0; !b && i < 30; i++) { await new Promise((r) => setTimeout(r, 2000)); b = await runBackup('manual'); }
      expect(b?.status).toBe('ok');
      const r: any = await runRestoreCheck('manual');
      expect(r.status).toBe('ok'); expect(r.tables).toBeGreaterThan(100);
      const left = await mysql.createConnection({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: SCRATCH });
      const [t] = await left.query(`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`) as any; await left.end();
      expect(Number(t[0].n)).toBe(0);
      expect((await restoreCheckStatus()).last).toMatchObject({ status: 'ok' });
    } finally {
      (env as any).BACKUP_DIR = before.dir; (env as any).BACKUP_PASSPHRASE = before.pass; (env as any).RESTORE_CHECK_DATABASE = before.rc;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
