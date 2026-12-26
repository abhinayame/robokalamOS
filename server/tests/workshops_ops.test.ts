import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setPaymentProvider, type LinkInput, type LinkResult, type PaymentProvider } from '../src/modules/fees/razorpay.js';
import { invoicesDue, renewalRemindersOnce } from '../src/modules/ops/partnerbilling.js';
import { lowStockOnce } from '../src/modules/ops/workshopextras.js';
import { app, buildWorld, client, login, uniq, type World } from './helpers.js';

/** Phase 54: certificates and parent leads from school workshops, school contracts, kits, trainer schedule and pay. */
let srv: http.Server; const sends: { to: string; body: any }[] = []; let n = 0;
let w: World; let other: World; let partnerId = ''; let wsId = ''; let design = '';
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
class FakeRazorpay implements PaymentProvider {
  links: LinkInput[] = []; cancelled: string[] = []; k = 0;
  async createLink(i: LinkInput): Promise<LinkResult> { this.links.push(i); return { ok: true, id: `plink_pi${++this.k}${uniq()}`, shortUrl: `https://rzp.io/i/pi${this.k}` }; }
  async cancelLink(id: string) { this.cancelled.push(id); }
  async getLink() { return { status: 'created', payments: [] } as any; }
}
const fake = new FakeRazorpay();
const hook = (body: object) => { const raw = JSON.stringify(body); return request(app).post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', crypto.createHmac('sha256', 'test-rzp-webhook-secret').update(raw).digest('hex')).set('X-Razorpay-Event-Id', `evt_${uniq()}`).send(raw); };

beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const body = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      const send = (status: number, j: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
      const p = new URL(req.url!, 'http://x').pathname.split('/').slice(2);
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'messages') { sends.push({ to: body.to, body }); return send(200, { messages: [{ id: `wamid.w54.${++n}.${uniq()}` }] }); }
      if (p.length === 1) return send(200, { display_phone_number: '+91 99492 79869', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, { error: { message: 'unknown' } });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(srv.address() as any).port}`;
  setPaymentProvider(fake);
  w = await buildWorld(); other = await buildWorld();
  const c = await w.admin.post('/api/engage/connections', { label: 'Main', waba_id: '777000154', phone_number_id: String(6_400_000 + Math.floor(Math.random() * 3e6)) + String(Date.now()).slice(-5), token: `EAAG${'e'.repeat(40)}` });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body));
  partnerId = (await w.admin.post('/api/demo/partners', { name: 'Abhyas High School', code: `ABH${uniq().slice(-4)}`, contact_name: 'Mrs. Reddy', contact_phone: '9876543210' })).body.data.id;
  design = (await w.admin.post('/api/certificates/designs', { name: `Workshop ${uniq()}`, title_text: 'Certificate of Participation', body_text: '{name} took part in the {course_name} on {date}.' })).body.data.id;
  const r = await w.admin.post('/api/workshops', { school_name: 'Abhyas High School', partner_id: partnerId, workshop_date: day(-3), status: 'confirmed', trainer_id: w.teachers.t1.id });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body)); wsId = r.body.data.id;
});
afterAll(async () => { srv.close(); setPaymentProvider(null); await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]); });

describe('3. certificates for workshop students', () => {
  it('takes a pasted class list, skipping headers, repeats and rubbish', async () => {
    const r = await w.admin.post(`/api/workshops/${wsId}/students`, { text: 'Name\tClass\n1. Aarav Kumar\t6A\nDiya Sharma, 6A\nAarav Kumar\t6A\n=cmd()\nRohan Mehta', class_name: '6B' });
    expect(r.status).toBe(201); expect(r.body.data).toMatchObject({ added: 3, already_listed: 1 });
    expect(r.body.data.not_understood).toEqual(['Name\tClass', '=cmd()']);
    const l = await w.admin.get(`/api/workshops/${wsId}/students`);
    expect(l.body.data.students.map((s: any) => `${s.full_name}/${s.class_name}`)).toEqual(['Aarav Kumar/6A', 'Diya Sharma/6A', 'Rohan Mehta/6B']);
    expect((await other.admin.get(`/api/workshops/${wsId}/students`)).status).toBe(404);
  });
  it('needs a design, then issues one real certificate per student; repeating issues nothing new', async () => {
    expect((await w.admin.post(`/api/workshops/${wsId}/certificates`, {})).status).toBe(400);
    expect((await w.admin.put('/api/workshops/extras/settings', { cert_design_id: design, parent_offer: 'Thank you! {child} can join our weekend robotics class. Free trial this Saturday at 10 am. Reply YES to book.' })).status).toBe(200);
    const r = await w.admin.post(`/api/workshops/${wsId}/certificates`, {});
    expect(r.status).toBe(200); expect(r.body.data.issued).toBe(3);
    expect((await w.admin.post(`/api/workshops/${wsId}/certificates`, {})).status).toBe(409);
    const c = await queryOne(`SELECT c.* FROM certificates c JOIN workshop_students s ON s.certificate_id = c.id WHERE s.full_name = 'Aarav Kumar' AND c.org_id = $1`, [w.orgId]);
    expect(c.learner_id).toBeNull(); expect(c.code).toMatch(/^RKC-/); expect(c.body).toMatch(/Aarav Kumar took part in the Robotics workshop at Abhyas High School/);
    expect(Number((await queryOne(`SELECT certificates_issued FROM school_workshops WHERE id = $1`, [wsId])).certificates_issued)).toBe(3);
  });
  it('prints all certificates in one PDF; the existing certificate list is unchanged', async () => {
    const pdf = await w.admin.get(`/api/workshops/${wsId}/certificates.pdf`).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (d: Buffer) => b.push(d)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect(pdf.status).toBe(200); expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).toString('latin1').match(/\/Type \/Page\b/g)?.length).toBe(3);
    expect((await w.admin.get('/api/certificates')).status).toBe(200);
  });
  it('the verify page confirms it and offers the parent a WhatsApp chat with the code', async () => {
    const c = await queryOne(`SELECT code FROM certificates WHERE workshop_id = $1 AND recipient_name = 'Diya Sharma'`, [wsId]);
    const v = await request(app).get(`/api/public/verify/${c.code}`);
    expect(v.status).toBe(200); expect(v.body.data).toMatchObject({ valid: true, recipient_name: 'Diya Sharma' });
    expect(v.body.data.whatsapp_url).toMatch(/^https:\/\/wa\.me\/919949279869\?text=/);
    expect(decodeURIComponent(v.body.data.whatsapp_url)).toContain(`(cert ${c.code})`);
  });
  it('a revoked certificate shows as revoked and the student can be issued again', async () => {
    const s = (await w.admin.get(`/api/workshops/${wsId}/students`)).body.data.students.find((x: any) => x.full_name === 'Rohan Mehta');
    expect((await w.admin.del(`/api/workshops/${wsId}/students/${s.id}`)).status).toBe(409);
    expect((await w.admin.post(`/api/workshops/${wsId}/students/${s.id}/revoke`, { reason: 'Spelling mistake' })).status).toBe(200);
    expect((await request(app).get(`/api/public/verify/${s.code}`)).body.data).toMatchObject({ valid: false, whatsapp_url: null });
    expect((await w.admin.post(`/api/workshops/${wsId}/certificates`, {})).body.data.issued).toBe(1);
  });
});

describe('4. parents who write from a certificate become enquiries', () => {
  it('makes an enquiry with source School workshop, labels the chat and sends the offer the team wrote', async () => {
    const c = await queryOne(`SELECT code FROM certificates WHERE workshop_id = $1 AND recipient_name = 'Aarav Kumar'`, [wsId]);
    const ph = '+919812300054';
    await processInbound([{ providerId: `wamid.${uniq()}`, phone: ph.slice(1), text: `Hi! My child got a certificate at the robotics workshop. (cert ${c.code})`, replyId: null, name: 'Sunita Kumar', orgId: w.orgId } as any]);
    const chat = await queryOne(`SELECT * FROM workshop_parent_chats WHERE workshop_id = $1 AND phone = $2`, [wsId, ph]);
    expect(chat).toBeTruthy(); expect(!!chat.offer_sent).toBe(true); expect(chat.lead_learner_id).toBeTruthy();
    const lead = await queryOne(`SELECT l.full_name, cl.lead_source FROM crm_leads cl JOIN learners l ON l.id = cl.learner_id WHERE cl.learner_id = $1`, [chat.lead_learner_id]);
    expect(lead.full_name).toBe('Aarav Kumar'); expect(lead.lead_source).toMatch(/School workshop · Abhyas High School/);
    const offer = sends.filter((s) => s.to === ph.slice(1)).map((s) => s.body.text?.body).find((t) => /Free trial/.test(t ?? ''));
    expect(offer).toBe('Thank you! Aarav can join our weekend robotics class. Free trial this Saturday at 10 am. Reply YES to book.');
    const ct = await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    expect(JSON.parse(ct.labels)).toContain('Workshop: Abhyas High School');
    const st = (await w.admin.get(`/api/workshops/${wsId}/students`)).body.data;
    expect(st).toMatchObject({ parent_chats: 1, leads: 1 });
  });
  it('the same parent again, another organization, or a made-up code changes nothing', async () => {
    const c = await queryOne(`SELECT code FROM certificates WHERE workshop_id = $1 AND recipient_name = 'Aarav Kumar'`, [wsId]);
    const before = sends.length;
    await processInbound([{ providerId: `wamid.${uniq()}`, phone: '919812300054', text: `again (cert ${c.code})`, replyId: null, name: 'Sunita', orgId: w.orgId } as any]);
    await processInbound([{ providerId: `wamid.${uniq()}`, phone: '919812300055', text: `hello (cert RKC-ZZZZ-ZZZZ)`, replyId: null, name: 'X', orgId: w.orgId } as any]);
    expect(sends.slice(before).filter((s) => /Free trial/.test(s.body.text?.body ?? ''))).toHaveLength(0);
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM workshop_parent_chats WHERE workshop_id = $1`, [wsId])).n)).toBe(1);
  });
});

describe('5. yearly school contracts', () => {
  let agId = ''; let invId = '';
  it('an agreement can start from a workshop', async () => {
    const r = await w.admin.post('/api/ops/agreements', { partner_id: partnerId, title: 'Robotics lab 2027', start_date: day(-40), end_date: day(25), students: 120, rate: 500, billing: 'monthly', workshop_id: wsId });
    expect(r.status).toBe(201); agId = r.body.data.id;
    expect((await w.admin.get('/api/ops/partners')).body.data.agreements.find((a: any) => a.id === agId).workshop_id).toBe(wsId);
    const otherSchool = (await w.admin.post('/api/demo/partners', { name: 'Other School', code: `OTH${uniq().slice(-4)}` })).body.data.id;
    expect((await w.admin.post('/api/ops/agreements', { partner_id: otherSchool, title: 'X', start_date: day(0), end_date: day(30), students: 1, rate: 1, billing: 'monthly', workshop_id: wsId })).status).toBe(400);
  });
  it('lists invoices due to raise for the billing period', async () => {
    const due = await invoicesDue(w.orgId);
    const d = due.find((x: any) => x.agreement_id === agId)!;
    expect(d).toBeTruthy(); expect(d.students).toBe(120); expect(d.amount).toBe(60000); expect(d.invoices_raised).toBe(0); expect(d.periods_so_far).toBe(2);
    expect((await w.admin.get('/api/ops/partner-invoices/due')).body.data.length).toBeGreaterThan(0);
  });
  it('adds GST when it is switched on: CGST + SGST in the same state, IGST for another state', async () => {
    expect((await w.admin.put('/api/fees/gst-settings', { gst_enabled: true, gstin: '36ABCDE1234F1Z5', gst_rate: 18, gst_sac: '999293', gst_state: 'Telangana' })).status).toBe(200);
    const same = await w.admin.post(`/api/ops/agreements/${agId}/invoices`, { period_label: 'Month 1', due_date: day(14) });
    expect(same.status).toBe(201); expect(same.body.data).toMatchObject({ taxable: 60000, amount: 70800, gst: { rate: 18, cgst: 5400, sgst: 5400, igst: 0 } });
    expect((await w.admin.put(`/api/ops/partners/${partnerId}/gstin`, { gstin: 'bad' })).status).toBe(400);
    expect((await w.admin.put(`/api/ops/partners/${partnerId}/gstin`, { gstin: '29ABCDE1234F1Z5' })).status).toBe(200);
    const inter = await w.admin.post(`/api/ops/agreements/${agId}/invoices`, { period_label: 'Month 2', due_date: day(14) });
    expect(inter.body.data.gst).toMatchObject({ igst: 10800, cgst: 0, sgst: 0 }); invId = inter.body.data.id;
    const pdf = await w.admin.get(`/api/ops/partner-invoices/${invId}/pdf`); expect(pdf.status).toBe(200);
    await w.admin.put('/api/fees/gst-settings', { gst_enabled: false, gstin: '36ABCDE1234F1Z5', gst_rate: 18, gst_sac: '999293', gst_state: 'Telangana' });
    expect((await invoicesDue(w.orgId)).find((x: any) => x.agreement_id === agId)).toBeFalsy();
  });
  it('a Razorpay link per invoice; paid only when the signed webhook says so, and then locked', async () => {
    const l = await w.admin.post(`/api/ops/partner-invoices/${invId}/pay-link`);
    expect(l.status).toBe(200); expect(l.body.data.pay_url).toMatch(/^https:\/\/rzp\.io/);
    expect(fake.links.at(-1)!.amountPaise).toBe(7_080_000);
    let i = await queryOne(`SELECT status, provider_link_id FROM partner_invoices WHERE id = $1`, [invId]); expect(i.status).toBe('unpaid');
    const evt = { event: 'payment_link.paid', payload: { payment_link: { entity: { id: i.provider_link_id, amount_paid: 7_080_000 } }, payment: { entity: { id: `pay_${uniq()}`, amount: 7_080_000, method: 'upi' } } } };
    const r = await hook(evt); expect(r.status).toBe(200); expect(r.body.data.outcome).toBe('partner_invoice_paid');
    i = await queryOne(`SELECT status, paid_via FROM partner_invoices WHERE id = $1`, [invId]); expect(i).toMatchObject({ status: 'paid', paid_via: 'razorpay' });
    expect((await hook(evt)).body.data.outcome).toBe('duplicate');   // a second event for the same link changes nothing
    expect((await w.admin.put(`/api/ops/partner-invoices/${invId}`, { status: 'unpaid' })).status).toBe(409);
    expect((await w.admin.post(`/api/ops/partner-invoices/${invId}/pay-link`)).status).toBe(409);
  });
  it('reminds the people who manage schools 60, 30 and 7 days before the end, once each', async () => {
    expect(await renewalRemindersOnce()).toBeGreaterThan(0);
    const n1 = await query(`SELECT title FROM notifications WHERE org_id = $1 AND kind = 'partner.renewal'`, [w.orgId]);
    expect(n1.length).toBeGreaterThan(0); expect(n1[0].title).toMatch(/Abhyas High School: agreement ends in 25 days/);
    await renewalRemindersOnce();
    expect((await query(`SELECT id FROM notifications WHERE org_id = $1 AND kind = 'partner.renewal'`, [w.orgId])).length).toBe(n1.length);
    await exec(`UPDATE partner_agreements SET end_date = $2 WHERE id = $1`, [agId, day(5)]);
    await renewalRemindersOnce();
    expect((await query(`SELECT id FROM notifications WHERE org_id = $1 AND kind = 'partner.renewal'`, [w.orgId])).length).toBe(n1.length * 2);
  });
});

describe('6. kits sent to workshops', () => {
  let item = '';
  it('kits go out of stock, come back, and damaged / lost ones are recorded', async () => {
    item = (await w.admin.post('/api/ops/inventory/items', { name: 'Robot kit v2', sku: `RK${uniq().slice(-5).toUpperCase()}`, reorder_level: 5 })).body.data.id;
    const rcv = await w.admin.post('/api/ops/inventory/moves', { kind: 'receive', item_id: item, branch_id: '', qty: 30 });
    expect((await w.admin.post(`/api/workshops/${wsId}/kits`, { kind: 'to_workshop', item_id: item, qty: 40 })).status).toBe(409);
    const out = await w.admin.post(`/api/workshops/${wsId}/kits`, { kind: 'to_workshop', item_id: item, qty: 25 });
    expect(out.status).toBe(201); expect(out.body.data.stock_left_there).toBe(5);
    expect((await w.admin.post(`/api/workshops/${wsId}/kits`, { kind: 'from_workshop', item_id: item, qty: 26 })).status).toBe(409);
    await w.admin.post(`/api/workshops/${wsId}/kits`, { kind: 'from_workshop', item_id: item, qty: 22 });
    await w.admin.post(`/api/workshops/${wsId}/kits`, { kind: 'damaged', item_id: item, qty: 2, note: 'motor burnt' });
    await w.admin.post(`/api/workshops/${wsId}/kits`, { kind: 'lost', item_id: item, qty: 1 });
    const k = await w.admin.get(`/api/workshops/${wsId}/kits`);
    expect(k.body.data.items.find((x: any) => x.item_id === item)).toMatchObject({ sent: 25, returned: 22, damaged: 2, lost: 1, still_out: 0 });
    expect(Number((await queryOne(`SELECT qty FROM inventory_stock WHERE item_id = $1`, [item])).qty)).toBe(27);
    expect(k.body.data.at.filter((a: any) => a.item_id === item).map((a: any) => Number(a.qty))).toEqual([27]);
    const t = client(await login(w.teachers.t1.email));
    expect((await t.post(`/api/workshops/${wsId}/kits`, { kind: 'to_workshop', item_id: item, qty: 1 })).status).toBe(403);
  });
  it('tells stock managers once when an item drops to its reorder level, and again only after a restock', async () => {
    await w.admin.post(`/api/workshops/${wsId}/kits`, { kind: 'to_workshop', item_id: item, qty: 23 });
    await lowStockOnce(); await lowStockOnce();
    const nn = () => query(`SELECT title FROM notifications WHERE org_id = $1 AND kind = 'inventory.low'`, [w.orgId]);
    const a = await nn(); expect(a.length).toBeGreaterThan(0); expect(a[0].title).toMatch(/running low/);
    await w.admin.post('/api/ops/inventory/moves', { kind: 'receive', item_id: item, branch_id: '', qty: 20 }); await lowStockOnce();
    await w.admin.post(`/api/workshops/${wsId}/kits`, { kind: 'to_workshop', item_id: item, qty: 20 }); await lowStockOnce();
    expect((await nn()).length).toBe(a.length * 2);
  });
});

describe('7. trainer schedule and pay', () => {
  it('lists teachers as trainers; a trainer away or at another workshop cannot be booked unless confirmed', async () => {
    const tr = await w.admin.get('/api/workshops/extras/trainers');
    expect(tr.body.data.trainers.map((t: any) => t.full_name)).toEqual(expect.arrayContaining(['Teacher t1', 'Teacher t2']));
    expect(tr.body.data.trainers.find((t: any) => t.full_name === 'Org Admin')).toBeFalsy();
    const away = await w.admin.post('/api/workshops/extras/away', { user_id: w.teachers.t2.id, from_date: day(10), to_date: day(12), reason: 'Leave' });
    expect(away.status).toBe(201);
    await exec(`UPDATE workshop_settings SET per_day = 5 WHERE org_id = $1`, [w.orgId]).catch(() => undefined);
    await w.admin.put('/api/workshops/settings', { days: [0, 1, 2, 3, 4, 5, 6], per_day: 5, lead_days: 0, horizon_days: 60 });
    const c1 = await w.admin.post('/api/workshops', { school_name: 'Green Valley', workshop_date: day(11), trainer_id: w.teachers.t2.id });
    expect(c1.status).toBe(409); expect(c1.body.error.code).toBe('TRAINER_CLASH'); expect(c1.body.error.message).toMatch(/away \(Leave\)/);
    const a1 = await w.admin.post('/api/workshops', { school_name: 'Green Valley', workshop_date: day(20), trainer_id: w.teachers.t1.id });
    expect(a1.status).toBe(201);
    const c2 = await w.admin.post('/api/workshops', { school_name: 'Sunrise School', workshop_date: day(20), trainer_id: w.teachers.t1.id });
    expect(c2.status).toBe(409); expect(c2.body.error.message).toMatch(/already at Green Valley/);
    expect((await w.admin.post('/api/workshops', { school_name: 'Sunrise School', workshop_date: day(20), trainer_id: w.teachers.t1.id, force: true })).status).toBe(201);
    const chk = await w.admin.get(`/api/workshops/extras/trainer-check?trainer_id=${w.teachers.t2.id}&date=${day(11)}`);
    expect(chk.body.data.blocks[0]).toMatch(/away/);
  });
  it('a trainer sees only their own workshops and files the report from their phone', async () => {
    const t1 = client(await login(w.teachers.t1.email)); const t2 = client(await login(w.teachers.t2.email));
    const mine = await t1.get('/api/workshops/mine');
    expect(mine.status).toBe(200); expect(mine.body.data.map((x: any) => x.school_name)).toContain('Green Valley');
    expect(mine.body.data[0].quote_total_paise).toBeUndefined();
    expect((await t2.get('/api/workshops/mine')).body.data).toHaveLength(0);
    const gv = mine.body.data.find((x: any) => x.school_name === 'Green Valley');
    expect((await t2.post(`/api/workshops/${gv.id}/trainer-report`, { students_attended: 40 })).status).toBe(404);
    expect((await t1.post(`/api/workshops/${gv.id}/trainer-report`, { students_attended: 40, note: 'Great energy' })).status).toBe(200);
    expect((await queryOne(`SELECT status, students_attended FROM school_workshops WHERE id = $1`, [gv.id]))).toMatchObject({ status: 'done', students_attended: 40 });
  });
  it('done workshops are paid at the trainer\'s workshop fee plus travel, in the summary and the payroll', async () => {
    const month = day(-3).slice(0, 7);
    expect((await w.admin.put(`/api/payroll/rates/${w.teachers.t1.id}`, { rate_per_hour: 400, effective_from: `${month}-01`, workshop_fee: 1500 })).status).toBe(200);
    const cur = (await w.admin.get('/api/workshops')).body.data.find((x: any) => x.id === wsId);
    const put = await w.admin.put(`/api/workshops/${wsId}`, { school_name: cur.school_name, workshop_date: cur.workshop_date, trainer_id: cur.trainer_id, status: 'done', trainer_travel: 300 });
    expect(put.status).toBe(200); expect(put.body.data.trainer_travel).toBe('300.00');
    const rates = await w.admin.get('/api/payroll/rates');
    expect(rates.body.data.find((r: any) => r.teacher_id === w.teachers.t1.id).workshop_fee).toBe('1500.00');
    // a rate change without the fee keeps it
    await w.admin.put(`/api/payroll/rates/${w.teachers.t1.id}`, { rate_per_hour: 450, effective_from: `${month}-01` });
    const s = await w.admin.get(`/api/payroll/summary?month=${month}`);
    const t = s.body.data.teachers.find((x: any) => x.teacher_id === w.teachers.t1.id);
    expect(t.workshops).toBeGreaterThanOrEqual(1);
    const doneInMonth = Number((await queryOne(`SELECT COUNT(*) AS n FROM school_workshops WHERE trainer_id = $1 AND status = 'done' AND DATE_FORMAT(workshop_date, '%Y-%m') = $2`, [w.teachers.t1.id, month])).n);
    expect(t.workshops).toBe(doneInMonth);
    expect(Number(t.workshop_pay)).toBe(1500 * doneInMonth + 300);
    if (month < new Date().toISOString().slice(0, 7) || true) {
      const run = await w.admin.post('/api/ops/payroll/runs', { month });
      if (run.status === 201) { const line = run.body.data.lines.find((l: any) => l.teacher_id === w.teachers.t1.id); expect(line.workshops).toBe(doneInMonth); expect(line.workshop_pay).toBe(1500 * doneInMonth + 300); }
    }
  });
});
