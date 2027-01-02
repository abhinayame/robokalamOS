import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, mobile, newLearner, type World } from './helpers.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { runBirthdays, birthdayOn, ageOn } from '../src/modules/family/birthdays.js';
import { takeEntry } from '../src/modules/family/challenges.js';
import { keysOf, tr, familyLang } from '../src/lib/familyLang.js';
import { drawReceipt, newReceiptDoc, sampleReceipt } from '../src/modules/fees/receipt.js';
import { todayIn } from '../src/modules/fees/money.js';
import { Params } from '../src/db/pool.js';

/** Phase 48: family languages, build-at-home challenges, birthday wishes and the online admission form. */
let w: World; let tz = 'Asia/Kolkata'; let slug = '';
const sent: { to: string; m: SessionMessage }[] = [];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const bin = (res: any, cb: any) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); };
const H = (url: string) => url.replace(/^https?:\/\/[^/]+\/home\//, '/api/public/home/');
const pdfText = (b: Buffer) => b.subarray(0, 5).toString('latin1');

async function family(name: string, parent: string, batch = w.batches.roboA) {
  const kid = await newLearner(w, { full_name: name, parent: { full_name: parent, mobile: mobile() }, batch_ids: [batch] });
  const pa = (await queryOne(`SELECT pa.id, pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = $1`, [kid.id]))!;
  const url = H((await w.admin.get(`/api/family/parents/${pa.id}/home-link`)).body.data.url);
  return { kid: kid.id as string, parent: pa.id as string, phone: pa.mobile as string, url };
}
const openWindow = (phone: string) => exec(`INSERT INTO wa_contacts (org_id, phone, last_in_at) VALUES ($1,$2,NOW(3)) ON DUPLICATE KEY UPDATE last_in_at = NOW(3)`, [w.orgId, phone]);
const lastTo = (phone: string) => (sent.filter((x) => x.to === phone).at(-1)?.m as any)?.text as string | undefined;
const xpOf = async (learner: string, reason: string) => Number((await queryOne(`SELECT COALESCE(SUM(points),0) AS n FROM xp_transactions WHERE learner_id = $1 AND reason LIKE $2`, [learner, `${reason}%`]))!.n);

beforeAll(async () => {
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
  w = await buildWorld();
  const o = (await queryOne(`SELECT timezone, slug FROM organizations WHERE id = $1`, [w.orgId]))!; tz = o.timezone || 'Asia/Kolkata'; slug = o.slug;
  await w.admin.post(`/api/batches/${w.batches.roboA}/teachers`, { teacher_id: w.teachers.t1.id, role: 'lead' });
});
afterAll(async () => { setSessionSender(null); await exec(`UPDATE organizations SET birthday_wishes = FALSE WHERE id = $1`, [w.orgId]); });

describe('Phase 48: languages on the family pages', () => {
  it('keeps the family\'s choice, falls back to the language they chat in, and prints report cards in it', async () => {
    const f = await family('Lakshmi Reddy', 'Suresh Reddy');
    let home = (await request(app).get(f.url)).body.data;
    expect(home).toMatchObject({ lang: 'en', lang_chosen: false });
    // the language they chat in on WhatsApp is the fallback
    await exec(`INSERT INTO wa_contacts (org_id, phone, lang) VALUES ($1,$2,'hi') ON DUPLICATE KEY UPDATE lang = 'hi'`, [w.orgId, f.phone]);
    expect(await familyLang({ orgId: w.orgId, parentId: f.parent })).toBe('hi');
    expect((await request(app).put(`${f.url}/lang`).send({ lang: 'xx' })).status).toBe(400);
    expect((await request(app).put(`${f.url}/lang`).send({ lang: 'te' })).status).toBe(200);
    home = (await request(app).get(f.url)).body.data; expect(home).toMatchObject({ lang: 'te', lang_chosen: true });
    expect(await familyLang({ orgId: w.orgId, learnerId: f.kid })).toBe('te');
    for (const l of ['te', 'hi', 'en']) {
      const r = await request(app).get(`${new URL(home.children[0].reports[0].url).pathname}?lang=${l}`).buffer(true).parse(bin);
      expect(r.status, l).toBe(200); expect(r.headers['content-type']).toContain('application/pdf'); expect(pdfText(r.body)).toBe('%PDF-');
      if (l !== 'en') expect(r.body.toString('latin1'), l).toMatch(/Hind/);   // the Indic font is embedded only when used
    }
    expect((await request(app).put('/api/public/home/forged.token/lang').send({ lang: 'te' })).status).toBe(404);
  });

  it('draws receipts in Telugu and Hindi in every template', async () => {
    for (const template of ['classic', 'modern', 'slip'] as const) for (const lang of ['en', 'te', 'hi'] as const) {
      const d = sampleReceipt({ org: { name: 'Robo Lab', address: 'Hyderabad', taxId: null, header: null, footer: null, signatory: null, signatoryTitle: null, accent: '#5b3df5', logo: null, template } });
      const doc = newReceiptDoc(d, 'Receipt'); const parts: Buffer[] = []; doc.on('data', (b: Buffer) => parts.push(b));
      const done = new Promise<void>((r) => doc.on('end', () => r())); drawReceipt(doc, d, lang); doc.end(); await done;
      const out = Buffer.concat(parts); expect(pdfText(out), `${template}/${lang}`).toBe('%PDF-'); expect(out.length).toBeGreaterThan(1500);
    }
  });

  it('has every server and web phrase in Telugu and Hindi, with the same {placeholders}', async () => {
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    for (const l of ['te', 'hi'] as const) for (const k of keysOf(l)) { const v = tr(l, k); expect(v.trim(), `${l}: ${k}`).not.toBe(''); expect(ph(tr(l, k, {})), `${l}: ${k}`).toBe(ph(k)); }
    expect(keysOf('te').sort()).toEqual(keysOf('hi').sort());
    // the web table: [English, Telugu, Hindi] rows; the pages only use keys that are in it
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/i18n.ts'), 'utf8');
    const rows = [...src.matchAll(/\[\s*'((?:[^'\\]|\\.)*)',\s*'((?:[^'\\]|\\.)*)',\s*'((?:[^'\\]|\\.)*)'\s*\]/g)].map((m) => m.slice(1, 4).map((x) => x!.replace(/\\'/g, "'")) as [string, string, string]);
    expect(rows.length).toBeGreaterThan(200);
    const keys = new Set<string>();
    for (const [en, te, hi] of rows) { expect(keys.has(en), `duplicate: ${en}`).toBe(false); keys.add(en); for (const v of [te, hi]) { expect(v.trim(), en).not.toBe(''); expect(ph(v), en).toBe(ph(en)); } }
    for (const page of ['ParentHome', 'EventPublic', 'DemoBooking', 'AdmissionForm']) {
      const s = fs.readFileSync(path.resolve(__dirname, `../../web/src/pages/${page}.tsx`), 'utf8');
      for (const m of s.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) expect(keys.has(m[1]!.replace(/\\'/g, "'")), `${page}: ${m[1]}`).toBe(true);
    }
  });
});

describe('Phase 48: birthday wishes', () => {
  it('finds birthdays (29 February on 1 March in other years) and works out the age', () => {
    const p = new Params(); expect(birthdayOn('2027-03-01', p)).toMatch(/DAY\(l\.date_of_birth\) = 29/);
    expect(birthdayOn('2028-03-01', new Params())).not.toMatch(/= 29/);
    expect(ageOn('2016-02-29', '2027-03-01')).toBe(11); expect(ageOn('2016-06-10', '2026-06-09')).toBe(9); expect(ageOn('2016-06-10', '2026-06-10')).toBe(10);
  });

  it('gives the badge and XP once, wishes from the trainer in the family\'s language, and tries again when the family could not be reached', async () => {
    const today = todayIn(tz); const year = Number(today.slice(0, 4));
    const f = await family('Meghana Rao', 'Anil Rao'); const other = await family('Not Today', 'Some Parent');
    await exec(`UPDATE learners SET date_of_birth = $2 WHERE id = $1`, [f.kid, `${year - 9}${today.slice(4)}`]);
    const notToday = new Date(Date.parse(`${today}T12:00:00Z`) + 40 * 86_400_000).toISOString().slice(0, 10);
    await exec(`UPDATE learners SET date_of_birth = $2 WHERE id = $1`, [other.kid, `${year - 8}${notToday.slice(4)}`]);
    const noon = new Date(Date.parse(`${today}T12:00:00Z`) - (await offsetMs(tz, today)));   // 12:00 local time today
    // off by default: nothing happens, but the trainer's desk still lists the birthday
    let r = await runBirthdays(noon); expect(await queryOne(`SELECT 1 AS x FROM birthday_wishes WHERE learner_id = $1`, [f.kid])).toBeNull();
    const teacher = client(await login(w.teachers.t1.email));
    const desk = (await teacher.get('/api/family/birthdays')).body.data;
    expect(desk.wishes_on).toBe(false);
    expect(desk.birthdays.find((b: any) => b.learner_id === f.kid)).toMatchObject({ in_days: 0, turns: 9, wished: null });
    expect(desk.birthdays.some((b: any) => b.learner_id === other.kid)).toBe(false);
    // turned on; before 8 am local time nothing is sent
    const s = (await w.admin.get('/api/family/settings')).body.data;
    expect((await w.admin.put('/api/family/settings', { makeup_enabled: s.makeup_enabled, makeup_per_month: s.makeup_per_month, makeup_window_days: s.makeup_window_days, leave_auto_approve: s.leave_auto_approve, birthday_wishes: true, birthday_xp: 40 })).status).toBe(200);
    expect((await w.admin.get('/api/family/settings')).body.data).toMatchObject({ birthday_wishes: true, birthday_xp: 40, makeup_per_month: s.makeup_per_month });
    await runBirthdays(new Date(noon.getTime() - 5 * 3_600_000));
    expect(await queryOne(`SELECT 1 AS x FROM birthday_wishes WHERE learner_id = $1`, [f.kid])).toBeNull();
    // no open WhatsApp chat and no e-mail: badge and XP now, the wish waits
    r = await runBirthdays(noon); expect(r.schools).toBeGreaterThanOrEqual(1);
    let row = await queryOne(`SELECT channel, xp_given, badge_given, trainer_user_id FROM birthday_wishes WHERE learner_id = $1 AND year = $2`, [f.kid, year]);
    expect(row).toMatchObject({ channel: 'none', xp_given: 40, trainer_user_id: w.teachers.t1.id }); expect(!!row!.badge_given).toBe(true);
    expect(await xpOf(f.kid, 'Happy birthday')).toBe(40);
    expect((await query(`SELECT lb.id FROM learner_badges lb JOIN badges b ON b.id = lb.badge_id WHERE lb.learner_id = $1 AND b.name = 'Birthday star'`, [f.kid])).length).toBe(1);
    // the family writes in, the family prefers Telugu: the next pass sends the wish, without a second badge or XP
    await openWindow(f.phone); await exec(`UPDATE parents SET lang = 'te' WHERE id = $1`, [f.parent]);
    await runBirthdays(noon);
    row = await queryOne(`SELECT channel, xp_given FROM birthday_wishes WHERE learner_id = $1 AND year = $2`, [f.kid, year]);
    expect(row).toMatchObject({ channel: 'whatsapp', xp_given: 40 });
    const msg = lastTo(f.phone)!; expect(msg).toContain('Meghana'); expect(msg).toMatch(/[ఀ-౿]/);   // Telugu
    const t1 = (await queryOne(`SELECT full_name FROM users WHERE id = $1`, [w.teachers.t1.id]))!.full_name.split(' ')[0]; expect(msg).toContain(t1);
    const before = sent.length; await runBirthdays(noon); expect(sent.length).toBe(before);                   // once a year
    expect(await xpOf(f.kid, 'Happy birthday')).toBe(40);
    expect((await teacher.get('/api/family/birthdays')).body.data.birthdays.find((b: any) => b.learner_id === f.kid).wished).toBe('whatsapp');
    // other schools' trainers do not see this child
    const stranger = await buildWorld(); expect(((await stranger.admin.get('/api/family/birthdays')).body.data.birthdays as any[]).some((b) => b.learner_id === f.kid)).toBe(false);
  });
});

/** The difference between local time in `tz` and UTC on a date, in ms (so we can build "12:00 local"). */
async function offsetMs(zone: string, date: string) {
  const at = new Date(`${date}T12:00:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
  return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - at.getTime();
}

describe('Phase 48: build-at-home challenges', () => {
  let c = ''; let a: Awaited<ReturnType<typeof family>>; let b: Awaited<ReturnType<typeof family>>;
  it('is made as a draft for a batch and sent to each family once, on WhatsApp inside the open chat', async () => {
    a = await family('Arjun Varma', 'Ravi Varma'); b = await family('Bhavya Varma', 'Ravi Varma2');
    const due = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
    expect((await w.admin.post('/api/challenges', { batch_id: w.batches.roboA, title: 'x', brief: 'short', due_date: due })).status).toBe(400);
    const r = await w.admin.post('/api/challenges', { batch_id: w.batches.roboA, title: 'Paper-cup speaker', brief: 'Build a speaker from a paper cup, a magnet and wire.', xp: 50, due_date: due });
    expect(r.status, JSON.stringify(r.body)).toBe(201); c = r.body.data.id;
    // a trainer of another batch cannot touch it; families see nothing while it is a draft
    const t2 = client(await login(w.teachers.t2.email));
    expect((await t2.post(`/api/challenges/${c}/send`, {})).status).toBe(404);
    expect((await request(app).get(a.url)).body.data.children[0].challenges).toEqual([]);
    expect((await w.admin.put(`/api/challenges/${c}`, { batch_id: w.batches.roboA, title: 'Paper-cup speaker', brief: 'Build a speaker from a paper cup, a magnet and a coil of wire.', xp: 50, due_date: due })).status).toBe(200);
    await openWindow(a.phone);
    const s1 = (await w.admin.post(`/api/challenges/${c}/send`, {})).body.data;
    expect(s1.whatsapp).toBeGreaterThanOrEqual(1); expect(s1.not_reached).toBeGreaterThanOrEqual(1);   // b has no open chat and no e-mail
    expect(lastTo(a.phone)).toMatch(/Paper-cup speaker/); expect(lastTo(a.phone)).toMatch(/\/home\//);
    expect(lastTo(b.phone)).toBeUndefined();
    await openWindow(b.phone);
    const s2 = (await w.admin.post(`/api/challenges/${c}/send`, {})).body.data;
    expect(s2).toMatchObject({ already: s1.whatsapp }); expect(s2.whatsapp).toBeGreaterThanOrEqual(1);
    expect(lastTo(b.phone)).toMatch(/Paper-cup speaker/);
    expect((await w.admin.put(`/api/challenges/${c}`, { batch_id: w.batches.roboA, title: 'Changed', brief: 'Changed after sending it out.', xp: 5, due_date: due })).status).toBe(409);
    const list = (await w.admin.get('/api/challenges')).body.data.challenges.find((x: any) => x.id === c);
    expect(list).toMatchObject({ status: 'sent', xp: 50 }); expect(list.told).toBeGreaterThanOrEqual(2);
  });

  it('takes the photo from the family page or WhatsApp, and the trainer approves it once for XP', async () => {
    const kid = (await request(app).get(a.url)).body.data.children[0];
    expect(kid.challenges[0]).toMatchObject({ id: c, title: 'Paper-cup speaker', xp: 50, entry: null });
    // the family page: only real photos or videos
    const bad = await request(app).post(`${a.url}/challenge/${c}?learner_id=${a.kid}`).set('Content-Type', 'application/octet-stream').send(Buffer.from('not an image at all'));
    expect(bad.status).toBe(400);
    const up = await request(app).post(`${a.url}/challenge/${c}?learner_id=${a.kid}&caption=${encodeURIComponent('It buzzes!')}`).set('Content-Type', 'application/octet-stream').send(PNG);
    expect(up.status, JSON.stringify(up.body)).toBe(201); expect(up.body.data).toMatchObject({ kind: 'image', status: 'pending' });
    expect((await request(app).post(`${b.url}/challenge/${c}?learner_id=${a.kid}`).set('Content-Type', 'application/octet-stream').send(PNG)).status).toBe(404);   // not their child
    expect((await query(`SELECT 1 FROM notifications WHERE user_id = $1 AND kind = 'challenge.entry'`, [w.teachers.t1.id])).length).toBeGreaterThanOrEqual(1);
    // WhatsApp: a "paid" screenshot is never taken as an entry; a photo is, for the child named in the caption
    const media = randomUUID();
    await exec(`INSERT INTO wa_media (id, org_id, phone, kind, mime_type, size_bytes, data, storage, status) VALUES ($1,$2,$3,'image','image/png',$4,$5,'db','stored')`, [media, w.orgId, b.phone, PNG.length, PNG]);
    expect(await takeEntry(w.orgId, b.phone, 'paid the fees', media, 'image')).toBeNull();
    expect(await takeEntry(w.orgId, b.phone, 'hello', media, 'document')).toBeNull();
    const reply = await takeEntry(w.orgId, b.phone, 'Bhavya made it', media, 'image');
    expect(reply).toMatch(/Got it!/); expect(reply).toMatch(/Bhavya/);
    const entries = (await w.admin.get(`/api/challenges/entries?challenge_id=${c}`)).body.data as any[];
    expect(entries.map((e) => e.learner).sort()).toEqual(['Arjun Varma', 'Bhavya Varma']);
    const ea = entries.find((e) => e.learner === 'Arjun Varma')!; const eb = entries.find((e) => e.learner === 'Bhavya Varma')!;
    expect(ea).toMatchObject({ source: 'family_page', caption: 'It buzzes!', status: 'pending' }); expect(eb).toMatchObject({ source: 'whatsapp' });
    const img = await w.admin.get(`/api/challenges/entries/${ea.id}/media`).buffer(true).parse(bin); expect(img.status).toBe(200); expect(img.headers['content-type']).toMatch(/image\/png/);
    expect((await client(await login(w.teachers.t2.email)).get(`/api/challenges/entries/${ea.id}/media`)).status).toBe(404);
    // "not yet" needs a note, goes back to the family, and the child can send a new one
    const teacher = client(await login(w.teachers.t1.email));
    expect((await teacher.post(`/api/challenges/entries/${eb.id}/decide`, { status: 'returned' })).status).toBe(400);
    const ret = await teacher.post(`/api/challenges/entries/${eb.id}/decide`, { status: 'returned', note: 'Show it playing music, please.' });
    expect(ret.body.data).toMatchObject({ status: 'returned', xp_awarded: 0, family_told: 'whatsapp' }); expect(lastTo(b.phone)).toMatch(/playing music/);
    expect((await request(app).get(b.url)).body.data.children[0].challenges[0].entry).toMatchObject({ status: 'returned', note: 'Show it playing music, please.' });
    // approve: XP once, the family told, no second approval and no new upload over it
    const ok1 = await teacher.post(`/api/challenges/entries/${ea.id}/decide`, { status: 'approved' });
    expect(ok1.status, JSON.stringify(ok1.body)).toBe(200); expect(ok1.body.data).toMatchObject({ xp_awarded: 50, family_told: 'whatsapp' });
    expect(lastTo(a.phone)).toMatch(/\+50 XP/);
    expect((await teacher.post(`/api/challenges/entries/${ea.id}/decide`, { status: 'approved' })).status).toBe(409);
    expect(await xpOf(a.kid, 'Build-at-home challenge')).toBe(50);
    expect((await request(app).post(`${a.url}/challenge/${c}?learner_id=${a.kid}`).set('Content-Type', 'application/octet-stream').send(PNG)).status).toBe(409);
    expect((await request(app).get(a.url)).body.data.children[0].challenges[0].entry.status).toBe('approved');
    // closed: families no longer see it
    expect((await w.admin.post(`/api/challenges/${c}/close`, {})).status).toBe(200);
    expect((await request(app).get(a.url)).body.data.children[0].challenges).toEqual([]);
    expect((await w.admin.post(`/api/challenges/${c}/send`, {})).status).toBe(409);
  });
});

describe('Phase 48: online admission form', () => {
  const TERMS = 'Fees are paid before the month starts. Refunds: within 7 days of joining, in full; after that, no refund for the month already started. Photos of projects may be shared with the family.';
  const form = (over: Record<string, unknown> = {}) => ({ child_name: 'Sai Charan', date_of_birth: '2016-05-20', grade: 4, school: 'Little Flower', parent_name: 'Padma Latha', mobile: '98480 12345',
    email: '', address: 'Kukatpally, Hyderabad', course_id: null, notes: null, terms_version: 1, accept_terms: true, signed_name: 'padma  latha', lang: 'te', ...over });

  it('stays closed until the school writes its terms and turns it on; changing the terms makes a new version', async () => {
    expect((await request(app).get(`/api/public/admission/${slug}`)).status).toBe(404);
    expect((await w.admin.put('/api/admission-forms/settings', { enabled: true })).status).toBe(400);
    expect((await w.admin.post('/api/admission-forms/terms', { body: 'Too short.' })).status).toBe(400);
    const t1 = await w.admin.post('/api/admission-forms/terms', { body: TERMS }); expect(t1.status).toBe(201); expect(t1.body.data).toMatchObject({ version: 1, unchanged: false });
    expect((await w.admin.post('/api/admission-forms/terms', { body: TERMS })).body.data).toMatchObject({ version: 1, unchanged: true });
    expect((await client(await login(w.teachers.t1.email)).post('/api/admission-forms/terms', { body: TERMS + ' More.' })).status).toBe(403);
    expect((await w.admin.put('/api/admission-forms/settings', { enabled: true })).status).toBe(200);
    const pub = (await request(app).get(`/api/public/admission/${slug}`)).body.data;
    expect(pub.terms).toEqual({ version: 1, body: TERMS }); expect(Array.isArray(pub.courses)).toBe(true);
    const staff = (await w.admin.get('/api/admission-forms')).body.data;
    expect(staff).toMatchObject({ enabled: true, terms: { version: 1 } }); expect(staff.public_url).toMatch(new RegExp(`/admission/${slug}$`));
  });

  it('records who accepted which terms and when, adds the child and a lead without duplicates, and gives a PDF copy', async () => {
    const bad = await request(app).post(`/api/public/admission/${slug}`).send(form({ signed_name: 'Someone Else' })); expect(bad.status).toBe(400);
    expect((await request(app).post(`/api/public/admission/${slug}`).send(form({ accept_terms: false }))).status).toBe(400);
    expect((await request(app).post(`/api/public/admission/${slug}`).send(form({ date_of_birth: new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10) }))).status).toBe(400);
    const r = await request(app).post(`/api/public/admission/${slug}`).set('User-Agent', 'PhoneBrowser/1.0').send(form({ course_id: w.courseRobotics }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data.form_no).toMatch(/^ADM-\d{4}-\d{4}$/); expect(r.body.data.copy_sent).toBe('none');
    const f = await queryOne(`SELECT * FROM admission_forms WHERE org_id = $1 AND form_no = $2`, [w.orgId, r.body.data.form_no]);
    expect(f).toMatchObject({ terms_version: 1, signed_name: 'padma  latha', user_agent: 'PhoneBrowser/1.0', lang: 'te', status: 'new' });
    expect(f!.terms_sha256).toMatch(/^[0-9a-f]{64}$/); expect(f!.accepted_at).toBeTruthy();
    const kid = await queryOne(`SELECT full_name, date_of_birth, grade FROM learners WHERE id = $1`, [f!.learner_id]);
    expect(kid).toMatchObject({ full_name: 'Sai Charan', grade: 4 }); expect(String(kid!.date_of_birth).slice(0, 10)).toBe('2016-05-20');
    expect(await queryOne(`SELECT lang FROM parents WHERE id = $1`, [f!.parent_id])).toMatchObject({ lang: 'te' });
    expect((await query(`SELECT id FROM crm_leads WHERE org_id = $1 AND learner_id = $2`, [w.orgId, f!.learner_id])).length).toBeGreaterThanOrEqual(1);
    // the parent's copy (signed link) and the staff copy are the same PDF
    const pdf = await request(app).get(new URL(r.body.data.pdf_url).pathname).buffer(true).parse(bin);
    expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toContain('application/pdf'); expect(pdfText(pdf.body)).toBe('%PDF-');
    expect((await request(app).get('/api/public/admission-copy/forged.token')).status).toBe(404);
    const staffPdf = await w.admin.get(`/api/admission-forms/${f!.id}/pdf`).buffer(true).parse(bin); expect(staffPdf.status).toBe(200);
    // the same family again: no second child or parent
    const r2 = await request(app).post(`/api/public/admission/${slug}`).send(form({ notes: 'Second copy by mistake.' })); expect(r2.status).toBe(201);
    const f2 = await queryOne(`SELECT learner_id, parent_id FROM admission_forms WHERE org_id = $1 AND form_no = $2`, [w.orgId, r2.body.data.form_no]);
    expect(f2).toMatchObject({ learner_id: f!.learner_id, parent_id: f!.parent_id });
    expect((await query(`SELECT id FROM learners WHERE org_id = $1 AND full_name = 'Sai Charan' AND deleted_at IS NULL`, [w.orgId])).length).toBe(1);
    // the school changes its terms: an old page is refused, and the signed form keeps the version it accepted
    expect((await w.admin.post('/api/admission-forms/terms', { body: `${TERMS} Kits are not refundable once opened.` })).body.data.version).toBe(2);
    const stale = await request(app).post(`/api/public/admission/${slug}`).send(form({ child_name: 'Another Child' }));
    expect(stale.status).toBe(409); expect(stale.body.error.code).toBe('TERMS_CHANGED');
    expect((await queryOne(`SELECT terms_version FROM admission_forms WHERE id = $1`, [f!.id]))!.terms_version).toBe(1);
    // staff: list, admit, and other schools see nothing
    const list = (await w.admin.get('/api/admission-forms?status=all')).body.data.forms as any[];
    expect(list.find((x) => x.id === f!.id)).toMatchObject({ form_no: r.body.data.form_no, terms_version: 1, answers: { child_name: 'Sai Charan', course: expect.any(String) } });
    expect((await w.admin.put(`/api/admission-forms/${f!.id}`, { status: 'admitted' })).status).toBe(200);
    expect((await w.admin.get('/api/admission-forms?status=admitted')).body.data.forms.some((x: any) => x.id === f!.id)).toBe(true);
    const other = await buildWorld(); expect((await other.admin.get(`/api/admission-forms/${f!.id}/pdf`)).status).toBe(404);
    // turned off: the public page closes
    expect((await w.admin.put('/api/admission-forms/settings', { enabled: false })).status).toBe(200);
    expect((await request(app).get(`/api/public/admission/${slug}`)).status).toBe(404);
  });
});
