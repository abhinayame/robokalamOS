import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, queryOne } from '../src/db/pool.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender } from '../src/modules/comms/aisensy.js';
import { app, buildWorld, client, login, mobile, newLearner, uniq, type World } from './helpers.js';

/** Phase 39: contacts (profiles, custom fields, lists, import / export, linking duplicates) and inbox v2 (status, priority, teams, lock, live updates, files). */
let w: World; let other: World; let meta: http.Server; const uploads: { type: string; size: number }[] = []; const sentMsgs: any[] = [];
beforeAll(async () => {
  w = await buildWorld(); other = await buildWorld();
  setSessionSender(async () => ({ ok: true, providerId: `wamid.s.${uniq()}` }));
  meta = http.createServer((req, res) => {
    const chunks: Buffer[] = []; req.on('data', (d) => chunks.push(d)); req.on('end', () => {
      const raw = Buffer.concat(chunks); const send = (s: number, j: unknown) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.url!.endsWith('/media')) { uploads.push({ type: String(req.headers['content-type']), size: raw.length }); return send(200, { id: `media-${uploads.length}` }); }
      if (req.url!.endsWith('/messages')) { sentMsgs.push(JSON.parse(raw.toString())); return send(200, { messages: [{ id: `wamid.m.${uniq()}` }] }); }
      send(404, {});
    });
  });
  await new Promise<void>((r) => meta.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(meta.address() as any).port}`;
  (env as any).META_WA_TOKEN ||= 'test-token'; (env as any).META_PHONE_NUMBER_ID ||= '1234567';
});
afterAll(async () => { setSessionSender(null); meta.close(); });
const wa = (orgId: string, phone: string, text: string, name = 'Meera') => processInbound([{ providerId: `wamid.in.${uniq()}`, phone: phone.replace('+', ''), text, replyId: null, name, orgId } as any]);
const enc = encodeURIComponent;
const mkC = async (n: string) => { const e = `${n.replace(/\s+/g, '').toLowerCase()}-${uniq()}@test.dev`; const r = await w.admin.post('/api/users', { full_name: n, email: e, password: 'Test-Pass-12345', roles: [{ role: 'counsellor' }] }); if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return { id: (r.body.data.id ?? r.body.data.user?.id) as string, c: client(await login(e)) }; };

describe('contacts', () => {
  it('creates contacts once per number in any format, with custom fields checked against their type', async () => {
    const a = w.admin; const d = mobile();
    expect((await a.post('/api/engage/contact-fields', { label: 'Grade', type: 'select', options: ['Grade 3', 'Grade 4', 'Grade 5'] })).status).toBe(201);
    expect((await a.post('/api/engage/contact-fields', { label: 'Siblings', type: 'number' })).status).toBe(201);
    expect((await a.post('/api/engage/contact-fields', { label: 'Date of birth', key: 'dob', type: 'date' })).status).toBe(201);
    expect((await a.post('/api/engage/contact-fields', { label: 'Grade', type: 'text' })).body.error.code).toBe('DUPLICATE');
    expect((await a.post('/api/engage/contact-fields', { label: 'Pick', type: 'select', options: ['one'] })).status).toBe(400);
    const r = await a.post('/api/engage/contacts', { phone: `+91 ${d.slice(0, 5)} ${d.slice(5)}`, name: 'Lakshmi Reddy', email: 'lakshmi@example.com', city: 'Hyderabad', labels: ['Hot'], custom: { grade: 'grade 4', siblings: '2', dob: '12/09/2015' }, opt_in_purpose: 'Class updates' });
    expect(r.status, JSON.stringify(r.body)).toBe(201); expect(r.body.data.phone).toBe(`+91${d}`);
    const dup = await a.post('/api/engage/contacts', { phone: `0${d}`, name: 'Again' }); expect(dup.status).toBe(409); expect(dup.body.error.code).toBe('DUPLICATE');
    expect((await a.post('/api/engage/contacts', { phone: '12345' })).status).toBe(400);
    expect((await a.put(`/api/engage/contacts/${enc(`+91${d}`)}`, { custom: { grade: 'Grade 9' } })).status).toBe(400);
    expect((await a.put(`/api/engage/contacts/${enc(`+91${d}`)}`, { custom: { siblings: 'two' } })).status).toBe(400);
    expect((await a.put(`/api/engage/contacts/${enc(`+91${d}`)}`, { custom: { nope: 'x' } })).status).toBe(400);
    expect((await a.put(`/api/engage/contacts/${enc(`+91${d}`)}`, { email: 'bad' })).status).toBe(400);
    const p = (await a.get(`/api/engage/contacts/${enc(`+91${d}`)}`)).body.data;
    expect(p.contact).toMatchObject({ name: 'Lakshmi Reddy', email: 'lakshmi@example.com', labels: ['Hot'], custom: { grade: 'Grade 4', siblings: 2, dob: '2015-09-12' }, source: 'manual', opted_out: false });
    expect(p.consents[0]).toMatchObject({ status: 'opt_in', source: 'staff', purpose: 'Class updates' });
    // teachers cannot see contacts; other organizations never see them
    const t1 = client(await login(w.teachers.t1.email)); expect((await t1.get('/api/engage/contacts')).status).toBe(403);
    expect((await other.admin.get(`/api/engage/contacts/${enc(`+91${d}`)}`)).status).toBe(404);
    expect((await other.admin.get('/api/engage/contacts')).body.data.find((x: any) => x.phone === `+91${d}`)).toBeUndefined();
  });

  it('links a contact to the learner and lead with that number, and shows the chat history count', async () => {
    const m = mobile(); const kid = await newLearner(w, { mobile: m });
    await w.admin.post('/api/crm/leads', { learner_id: kid.id, lead_source: 'Walk-in' });
    await wa(w.orgId, `+91${m}`, 'Hello, fees?');
    const p = (await w.admin.get(`/api/engage/contacts/${enc(`+91${m}`)}`)).body.data;
    expect(p.contact.source).toBe('whatsapp'); expect(p.stats.received).toBe(1);
    expect(p.links.learners).toEqual([expect.objectContaining({ id: kid.id, lead: expect.objectContaining({ status: 'new' }) })]);
  });

  it('keeps lists, labels in bulk, filters and exports CSV with custom fields (formulas neutralised)', async () => {
    const a = w.admin; const phones = [mobile(), mobile(), mobile()].map((x) => `+91${x}`);
    for (const [i, p] of phones.entries()) expect((await a.post('/api/engage/contacts', { phone: p, name: i === 2 ? '=HYPERLINK("x")' : `Camp parent ${i}`, custom: { grade: 'Grade 5' } })).status).toBe(201);
    const list = (await a.post('/api/engage/lists', { name: `Summer camp ${uniq()}` })).body.data.id;
    expect((await a.post('/api/engage/lists', { name: (await a.get('/api/engage/lists')).body.data.find((l: any) => l.id === list).name })).body.error.code).toBe('DUPLICATE');
    expect((await a.post('/api/engage/contacts/bulk', { phones, action: 'add_to_list', value: list })).body.data).toMatchObject({ changed: 3, found: 3 });
    expect((await a.post('/api/engage/contacts/bulk', { phones: phones.slice(0, 2), action: 'add_label', value: 'Camp 2026' })).body.data.changed).toBe(2);
    expect((await other.admin.post('/api/engage/contacts/bulk', { phones, action: 'add_to_list', value: list })).status).toBe(400);   // not their list
    const inList = await a.get(`/api/engage/contacts?list=${list}`); expect(inList.body.meta.total).toBe(3);
    expect((await a.get(`/api/engage/contacts?list=${list}&label=Camp%202026`)).body.meta.total).toBe(2);
    expect((await a.get(`/api/engage/contacts?q=${phones[1]!.slice(-6)}`)).body.data.map((x: any) => x.phone)).toContain(phones[1]);
    expect((await a.get('/api/engage/lists')).body.data.find((l: any) => l.id === list).members).toBe(3);
    const csv = await a.get(`/api/engage/contacts/export.csv?list=${list}`);
    expect(csv.status).toBe(200); expect(csv.headers['content-type']).toContain('text/csv');
    const text = csv.text; expect(text.split('\r\n')[0]).toContain('phone,name,email,city,channel,source,labels,lists,opted_out'); expect(text).toContain(',grade,siblings,dob');
    expect(text).toContain('Grade 5'); expect(text).toContain(`"'=HYPERLINK(""x"")"`); expect(text).not.toMatch(/,=HYPERLINK/);
    const t1 = client(await login(w.teachers.t1.email)); expect((await t1.get('/api/engage/contacts/export.csv')).status).toBe(403);
    // deleting a list keeps its contacts
    expect((await a.del(`/api/engage/lists/${list}`)).status).toBe(200);
    expect((await a.get(`/api/engage/contacts/${enc(phones[0]!)}`)).status).toBe(200);
  });

  it('imports a CSV: one contact per number, invalid rows reported, existing contacts only filled in, consent never overriding an opt-out', async () => {
    const a = w.admin; const [m1, m2, m3, m4] = [mobile(), mobile(), mobile(), mobile()];
    await a.post('/api/engage/contacts', { phone: `+91${m3}`, name: 'Already here', labels: ['Old'] });
    await a.post('/api/engage/consent', { phone: `+91${m4}`, status: 'opt_out', source: 'staff', purpose: 'Asked us to stop' });
    const list = (await a.post('/api/engage/lists', { name: `Import ${uniq()}` })).body.data.id;
    const csv = ['Mobile Number,Full Name,Email,Grade,Tags,Favourite colour',
      `${m1},Ravi Kumar,ravi@example.com,Grade 3,Fees|Hot,blue`, `+91-${m2.slice(0, 5)}-${m2.slice(5)},Sana,,,`, `91${m1},Ravi again,,,`,
      `${m3},New name,new@example.com,Grade 4,Camp,`, `${m4},Opted out person,,,`, `12345,Bad,,,`, `${mobile()},Wrong grade,,Grade 12,,`, `${mobile()},Bad email,not-an-email,,,`].join('\n');
    const dry = await a.post('/api/engage/contacts/import', { csv, dry_run: true, list_id: list });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200); expect(dry.body.data).toMatchObject({ dry_run: true, created: 3, duplicates_in_file: 1, invalid_count: 3, ignored_columns: ['Favourite colour'] });
    expect((await a.get(`/api/engage/contacts?list=${list}`)).body.meta.total).toBe(0);
    const r = await a.post('/api/engage/contacts/import', { csv, list_id: list, label: 'Import June', update_existing: true, consent: { confirmed: true, purpose: 'Signed up at the school fair' } });
    expect(r.body.data).toMatchObject({ created: 3, updated: 1, duplicates_in_file: 1, invalid_count: 3 });
    expect(r.body.data.invalid.map((x: any) => x.row)).toEqual([7, 8, 9]);
    const ravi = (await a.get(`/api/engage/contacts/${enc(`+91${m1}`)}`)).body.data;
    expect(ravi.contact).toMatchObject({ name: 'Ravi Kumar', email: 'ravi@example.com', labels: ['Fees', 'Hot', 'Import June'], custom: { grade: 'Grade 3' }, source: 'import' });
    expect(ravi.consents[0]).toMatchObject({ status: 'opt_in', source: 'import', purpose: 'Signed up at the school fair' }); expect(ravi.lists.map((l: any) => l.id)).toEqual([list]);
    const old = (await a.get(`/api/engage/contacts/${enc(`+91${m3}`)}`)).body.data.contact;
    expect(old).toMatchObject({ name: 'Already here', email: 'new@example.com', labels: ['Old', 'Camp', 'Import June'], custom: { grade: 'Grade 4' } });   // filled in, nothing lost
    expect((await a.get(`/api/engage/contacts/${enc(`+91${m4}`)}`)).body.data.contact.opted_out).toBe(true);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_consents WHERE org_id = $1 AND phone = $2 AND status = 'opt_in'`, [w.orgId, `+91${m4}`])).n)).toBe(0);
    expect((await a.post('/api/engage/contacts/import', { csv: 'name,email\nx,y' })).status).toBe(400);
    expect((await a.post('/api/engage/contacts/import', { csv, consent: { confirmed: false, purpose: 'x' } })).status).toBe(400);
  });

  it('finds duplicates and links them as one person without deleting anything, and unlinks', async () => {
    const a = w.admin; const m = `+91${mobile()}`; const ig = `ig:${Date.now()}${Math.floor(Math.random() * 1000)}`;
    await exec(`INSERT INTO wa_contacts (org_id, phone, name, channel, last_in_at, labels) VALUES ($1,$2,'Priya Sharma','instagram',NOW(3),'["Instagram lead"]')`, [w.orgId, ig]);
    await a.post('/api/engage/contacts', { phone: m, name: 'Priya Sharma', labels: ['Fees'] });
    const list = (await a.post('/api/engage/lists', { name: `IG ${uniq()}` })).body.data.id; await a.post('/api/engage/contacts/bulk', { phones: [ig], action: 'add_to_list', value: list });
    const dups = (await a.get('/api/engage/contacts-duplicates')).body.data; const g = dups.find((x: any) => x.contacts.some((c: any) => c.phone === ig));
    expect(g.reason).toContain('Same name'); expect(g.contacts.map((c: any) => c.phone).sort()).toEqual([m, ig].sort());
    expect((await a.post('/api/engage/contacts/merge', { main: m, others: [ig] })).status).toBe(200);
    const p = (await a.get(`/api/engage/contacts/${enc(m)}`)).body.data;
    expect(p.contact.labels).toEqual(['Fees', 'Instagram lead']); expect(p.lists.map((l: any) => l.id)).toEqual([list]); expect(p.linked.map((x: any) => x.phone)).toEqual([ig]);
    expect((await a.get('/api/engage/contacts?q=Priya%20Sharma')).body.data.map((x: any) => x.phone)).toEqual([m]);    // the linked record is hidden from the list
    expect((await a.get(`/api/engage/contacts/${enc(ig)}`)).body.data.main).toBe(m);                                 // still there, pointing at the main record
    expect((await a.post('/api/engage/contacts/merge', { main: ig, others: [m] })).status).toBe(400);
    expect((await a.post(`/api/engage/contacts/${enc(ig)}/unlink`, {})).status).toBe(200);
    expect((await a.get('/api/engage/contacts?q=Priya%20Sharma')).body.meta.total).toBe(2);
  });
});

describe('inbox v2', () => {
  it('sets status, priority and team; folders filter by them; a new message reopens a resolved chat', async () => {
    const a = w.admin; const m = `+91${mobile()}`; await wa(w.orgId, m, 'Need help with fees');
    const team = (await a.post('/api/engage/inbox-teams', { name: `Fees ${uniq()}`, keywords: ['fees', 'payment'], member_ids: [] })).body.data.id;
    expect((await a.put(`/api/engage/inbox/${enc(m)}/state`, { priority: 'urgent', team_id: team })).status).toBe(200);
    const view = async (v: string) => (await a.get(`/api/bots/inbox?view=${enc(v)}`)).body.data.map((x: any) => x.phone);
    expect(await view('urgent')).toContain(m); expect(await view(`team:${team}`)).toContain(m); expect(await view('open')).toContain(m);
    const row = (await a.get('/api/bots/inbox?view=open')).body.data.find((x: any) => x.phone === m); expect(row).toMatchObject({ conv_status: 'open', priority: 'urgent', team_id: team });
    expect((await a.put(`/api/engage/inbox/${enc(m)}/state`, { status: 'resolved' })).status).toBe(200);
    expect(await view('open')).not.toContain(m); expect(await view('resolved')).toContain(m); expect(await view('urgent')).not.toContain(m);
    await wa(w.orgId, m, 'One more question');
    expect(await view('open')).toContain(m);
    expect((await other.admin.put(`/api/engage/inbox/${enc(m)}/state`, { status: 'resolved' })).status).toBe(404);
    expect((await a.put(`/api/engage/inbox/${enc(m)}/state`, { team_id: (await other.admin.post('/api/engage/inbox-teams', { name: `Theirs ${uniq()}` })).body.data.id })).status).toBe(400);
  });

  it('routes a new chat to the team whose keyword it mentions and shares it among available members only', async () => {
    const a = w.admin; const x = await mkC('Away Agent'); const y = await mkC('Ready Agent');
    await exec(`UPDATE organizations SET inbox_auto_assign = TRUE WHERE id = $1`, [w.orgId]);
    const team = (await a.post('/api/engage/inbox-teams', { name: `Admissions ${uniq()}`, keywords: ['admission', 'demo'], member_ids: [x.id, y.id] })).body.data.id;
    expect((await a.get('/api/engage/inbox-teams')).body.data.find((t: any) => t.id === team)).toMatchObject({ keywords: ['admission', 'demo'], members: expect.arrayContaining([expect.objectContaining({ id: y.id })]) });
    expect((await x.c.put('/api/engage/inbox-agents/me', { status: 'away' })).status).toBe(200);
    expect((await a.get('/api/engage/inbox-agents')).body.data.find((u: any) => u.id === x.id).status).toBe('away');
    const m = `+91${mobile()}`; await wa(w.orgId, m, 'Hi, I want a demo class for my son');
    expect(await queryOne(`SELECT team_id, assigned_to FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, m])).toMatchObject({ team_id: team, assigned_to: y.id });
    const n = `+91${mobile()}`; await wa(w.orgId, n, 'Hello');                         // no keyword: no team
    expect((await queryOne(`SELECT team_id FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, n])).team_id).toBeNull();
    expect((await a.get('/api/bots/inbox?view=my_teams')).body.data.map((r: any) => r.phone)).not.toContain(m);    // the admin is not in the team
    expect((await y.c.get('/api/bots/inbox?view=my_teams')).body.data.map((r: any) => r.phone)).toContain(m);
    expect((await x.c.post('/api/engage/inbox-teams', { name: 'Nope' })).status).toBe(403);                          // counsellors do not manage teams
    await exec(`UPDATE organizations SET inbox_auto_assign = FALSE WHERE id = $1`, [w.orgId]);
    expect((await a.del(`/api/engage/inbox-teams/${team}`)).status).toBe(200);
    expect((await queryOne(`SELECT team_id FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, m])).team_id).toBeNull();
  });

  it('shows who is replying and stops a second person replying at the same time (unless they choose to)', async () => {
    const a = w.admin; const b = (await mkC('Second Agent')).c; const m = `+91${mobile()}`; await wa(w.orgId, m, 'Hello');
    expect((await a.post(`/api/engage/inbox/${enc(m)}/lock`, {})).body.data).toMatchObject({ mine: true });
    const theirs = await b.post(`/api/engage/inbox/${enc(m)}/lock`, {}); expect(theirs.body.data.mine).toBe(false); expect(theirs.body.data.locked_by_name).toBe('Org Admin');
    const blocked = await b.post(`/api/bots/inbox/${enc(m)}/reply`, { text: 'Hi from B' }); expect(blocked.status).toBe(409); expect(blocked.body.error.code).toBe('LOCKED');
    expect((await b.get('/api/bots/inbox')).body.data.find((x: any) => x.phone === m).locked_by_name).toBe('Org Admin');
    expect((await b.post(`/api/bots/inbox/${enc(m)}/reply`, { text: 'Hi from B', force: true })).status).toBe(200);
    expect((await a.post(`/api/bots/inbox/${enc(m)}/reply`, { text: 'Hi from A' })).status).toBe(200);    // the lock holder replies; the lock is released
    expect((await queryOne(`SELECT locked_by FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, m])).locked_by).toBeNull();
    expect((await b.post(`/api/engage/inbox/${enc(m)}/lock`, {})).body.data.mine).toBe(true);
    expect((await b.del(`/api/engage/inbox/${enc(m)}/lock`)).status).toBe(200);
    const thread = (await a.get(`/api/bots/inbox/${enc(m)}`)).body.data; expect(thread.messages.filter((x: any) => x.direction === 'out').every((x: any) => x.status === 'sent')).toBe(true);
  });

  it('sends live updates to open inboxes of the same organization only', async () => {
    const srv = app.listen(0); const port = (srv.address() as any).port;
    const token = await login(w.adminEmail);
    const got: string[] = []; const m = `+91${mobile()}`;
    const req = http.get({ host: '127.0.0.1', port, path: '/api/engage/stream', headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' } }, (res) => {
      expect(res.headers['content-type']).toContain('text/event-stream'); res.on('data', (d) => got.push(String(d)));
    });
    await new Promise((r) => setTimeout(r, 300));
    await wa(other.orgId, `+91${mobile()}`, 'other org');
    await wa(w.orgId, m, 'Is there a batch on Sunday?');
    await new Promise((r) => setTimeout(r, 300)); req.destroy(); srv.close();
    const events = got.join('').split('\n\n').filter((x) => x.startsWith('event: inbox')).map((x) => JSON.parse(x.split('data: ')[1]!));
    expect(events).toContainEqual(expect.objectContaining({ type: 'message', phone: m, detail: 'in' }));
    expect(events.every((e) => e.phone === m)).toBe(true);
  });

  it('sends a photo or PDF: checked by content, uploaded to Meta, kept with the chat', async () => {
    const a = w.admin; const m = `+91${mobile()}`; await wa(w.orgId, m, 'Can you send the brochure?');
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2000, 32)]);
    const req = (await import('supertest')).default(app); const token = await login(w.adminEmail);
    const send = (q: string, body: Buffer) => req.post(`/api/engage/inbox/${enc(m)}/media?${q}`).set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/octet-stream').send(body);
    const bad = await send('name=brochure.pdf', Buffer.from('MZ\x90\x00 this is an exe file')); expect(bad.status).toBe(400);
    const lie = await send('name=photo.jpg', pdf); expect(lie.status).toBe(400);                                           // a PDF called .jpg
    const r = await send(`name=${enc('Robotics brochure.pdf')}&caption=${enc('Our course brochure')}`, pdf);
    expect(r.status, JSON.stringify(r.body)).toBe(201); expect(r.body.data.kind).toBe('document');
    expect(uploads.at(-1)!.type).toContain('multipart/form-data');
    expect(sentMsgs.at(-1)).toMatchObject({ to: m.slice(1), type: 'document', document: { id: `media-${uploads.length}`, caption: 'Our course brochure', filename: 'Robotics brochure.pdf' } });
    const media = await queryOne(`SELECT kind, mime_type, size_bytes, file_name FROM wa_media WHERE id = $1`, [r.body.data.media_id]);
    expect(media).toMatchObject({ kind: 'document', mime_type: 'application/pdf', size_bytes: pdf.length });
    const last = (await a.get(`/api/bots/inbox/${enc(m)}`)).body.data.messages.at(-1); expect(last).toMatchObject({ direction: 'out', media_id: r.body.data.media_id, status: 'sent' });
    await exec(`UPDATE wa_contacts SET last_in_at = DATE_SUB(NOW(3), INTERVAL 2 DAY) WHERE org_id = $1 AND phone = $2`, [w.orgId, m]);
    expect((await send('name=b.pdf', pdf)).body.error.code).toBe('WINDOW_CLOSED');
    const t1 = await login(w.teachers.t1.email); expect((await req.post(`/api/engage/inbox/${enc(m)}/media?name=b.pdf`).set('Authorization', `Bearer ${t1}`).set('Content-Type', 'application/octet-stream').send(pdf)).status).toBe(403);
  });
});
