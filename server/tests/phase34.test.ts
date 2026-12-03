import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, mobile, newLearner, uniq, type World } from './helpers.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setProvider, setSessionSender, type SendInput, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { landingHtml, youtubeId } from '../src/modules/growth/pages.js';

let w: World, other: World; let admin: World['admin']; let slug = ''; let adminId = '';
const sent: { to: string; m: SessionMessage }[] = []; const templates: SendInput[] = [];
const last = (digits: string) => sent.filter((x) => x.to === `+91${digits}`).map((x) => x.m as any).at(-1);
const wa = (digits: string, text: string, replyId?: string) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${digits}`, text, replyId: replyId ?? null, name: 'Kavya Rao' }]);
async function tpl(name: string, vars: string[]) {
  const id = randomUUID();
  await exec(`INSERT INTO whatsapp_templates (id, org_id, name, aisensy_campaign_name, use_case, body_preview, variable_names, status) VALUES ($1,$2,$3,$4,'general','x',$5,'active')`, [id, w.orgId, name, `${name.toLowerCase().replace(/\W/g, '_')}_${uniq()}`, JSON.stringify(vars)]);
  return id;
}
const rule = (kind: string, template_id: string, variables: string[], offset_value: number) => admin.post('/api/reminders/rules', { name: `${kind} ${uniq()}`, kind, audience: 'parents', template_id, offset_value, send_from_hour: 0, send_to_hour: 24, variables });
const slot = async (kind: 'demo' | 'camp', title: string) => {
  const r = await admin.post('/api/demo/slots', { title, starts_at: new Date(Date.now() + 3 * 86_400_000).toISOString(), ends_at: new Date(Date.now() + 3 * 86_400_000 + 7_200_000).toISOString(), capacity: 8, kind, ...(kind === 'camp' ? { camp_days: 3 } : {}) });
  expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body.data.id as string;
};

beforeAll(async () => {
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
  setProvider({ send: async (m) => { templates.push(m); return { ok: true, providerId: 't' }; } });
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  slug = (await admin.get('/api/organizations/current')).body.data.slug;
  adminId = (await queryOne(`SELECT id FROM users WHERE email = $1`, [w.adminEmail]))!.id;
  await admin.put('/api/demo/settings', { enabled: true, alert_emails: 'owner@robo.test' });
});
afterAll(async () => { setSessionSender(null); setProvider(null); await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('landing pages', () => {
  let id = ''; let pageSlug = '';
  it('starts from a template, validates blocks, and stays private until published', async () => {
    const c = await admin.post('/api/growth/pages', { starter: 'workshop' }); expect(c.status, JSON.stringify(c.body)).toBe(201);
    id = c.body.data.id; pageSlug = c.body.data.slug; expect(pageSlug).toBe('robot-workshop');
    expect((await admin.post('/api/growth/pages', { starter: 'workshop' })).body.data.slug).toBe('robot-workshop-2');      // no clash
    const p = (await admin.get(`/api/growth/pages/${id}`)).body.data;
    expect(p.blocks.map((b: any) => b.type)).toEqual(['hero', 'features', 'sessions', 'testimonials', 'faq', 'enquiry']);
    const bad = (blocks: unknown[]) => admin.put(`/api/growth/pages/${id}`, { title: p.title, slug: pageSlug, blocks });
    expect((await bad([{ id: 'abcd1234', type: 'image', url: 'http://insecure.test/a.png' }])).status).toBe(400);
    expect((await bad([{ id: 'abcd1234', type: 'video', url: 'https://example.com/v' }])).status).toBe(400);
    expect((await bad([{ id: 'abcd1234', type: 'text', body: '<script>x</script>', heading: null }])).status).toBe(200);  // stored as text, rendered as text
    expect(youtubeId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ'); expect(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3')).toBe('dQw4w9WgXcQ');
    const blocks = [...p.blocks.slice(0, 3), { id: 'vid12345', type: 'video', url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ' }, { id: 'cta12345', type: 'cta', heading: 'Seats are limited', label: 'Book now', cta: 'book' }, p.blocks.at(-1)];
    expect((await admin.put(`/api/growth/pages/${id}`, { title: 'Robot workshop', slug: pageSlug, description: 'Build a robot!', blocks })).status).toBe(200);
    expect((await request(app).get(`/api/public/landing/${slug}/${pageSlug}`)).status).toBe(404);                            // still a draft
    expect((await other.admin.get(`/api/growth/pages/${id}`)).status).toBe(404);
  });
  it('publishes, shows sessions and tagged links, and counts views', async () => {
    const demoSlot = await slot('demo', 'Build a robot'); await slot('camp', 'Summer camp');
    expect((await admin.put(`/api/growth/pages/${id}/status`, { status: 'published' })).status).toBe(200);
    const r = await request(app).get(`/api/public/landing/${slug}/${pageSlug}`); expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d).toMatchObject({ title: 'Robot workshop', enquiry: { source: 'landing', campaign: pageSlug } });
    expect(d.links.book).toBe(`/book-demo/${slug}?utm_source=landing&utm_campaign=${pageSlug}`);
    expect(d.sessions.find((s: any) => s.id === demoSlot)).toMatchObject({ kind: 'demo', seats_left: 8, book: expect.stringContaining(`slot=${demoSlot}`) });
    expect(d.sessions.some((s: any) => s.kind === 'camp')).toBe(true);
    await request(app).get(`/api/public/landing/${slug}/${pageSlug}?preview=1`);
    const p = (await admin.get(`/api/growth/pages/${id}`)).body.data; expect(p.views).toBe(1); expect(p.days[0].views).toBe(1);
    const html = await landingHtml('<html><head><title>x</title></head><body></body></html>', slug, pageSlug);
    expect(html).toContain('<title>Robot workshop</title>'); expect(html).toContain('og:description" content="Build a robot!"');
    expect(await landingHtml('<head></head>', slug, 'nope')).toBe('<head></head>');
  });
  it('counts the families each page brings, through to joining', async () => {
    const m = mobile();
    expect((await request(app).post(`/api/public/demo/${slug}/enquire`).send({ child_name: 'Page Kid', parent_name: 'Page Parent', mobile: m, source: 'landing', campaign: pageSlug })).status).toBe(201);
    const kid = (await queryOne(`SELECT learner_id FROM crm_leads WHERE org_id = $1 AND lead_source LIKE $2`, [w.orgId, `%${pageSlug}%`]))!.learner_id;
    await exec(`UPDATE crm_leads SET lead_status = 'converted', converted_at = NOW(3) WHERE learner_id = $1`, [kid]);
    const list = (await admin.get('/api/growth/pages')).body.data;
    expect(list.pages.find((x: any) => x.id === id)).toMatchObject({ status: 'published', families: 1, enrolled: 1, url: expect.stringContaining(`/l/${slug}/${pageSlug}`) });
    const dup = (await admin.post(`/api/growth/pages/${id}/duplicate`)).body.data; expect(dup.slug).toBe(`${pageSlug}-copy`);
    expect((await admin.del(`/api/growth/pages/${dup.id}`)).status).toBe(200);
  });
});

describe('campaign attribution', () => {
  it('follows each campaign from enquiry to fees collected, with spend and return per rupee', async () => {
    const m = mobile();
    await request(app).post(`/api/public/demo/${slug}/enquire`).send({ child_name: 'Insta Kid', parent_name: 'Insta Parent', mobile: m, source: 'instagram', campaign: 'diwali-reel' });
    const kid = (await queryOne(`SELECT learner_id FROM crm_leads WHERE org_id = $1 AND lead_source LIKE '%diwali-reel%'`, [w.orgId]))!.learner_id;
    const plan = (await admin.post('/api/fees/plans', { name: `Term ${uniq()}`, items: [{ label: 'Term 1', amount: 6000, due_days: 0 }] })).body.data.id;
    await admin.post('/api/fees/assign', { plan_id: plan, selector: { learner_ids: [kid] }, start_date: new Date().toISOString().slice(0, 10), confirm: true });
    expect((await admin.post('/api/fees/payments', { learner_id: kid, amount: 6000, method: 'upi', reference: 'UTR34' })).status).toBe(201);
    await exec(`UPDATE crm_leads SET lead_status = 'converted', converted_at = NOW(3) WHERE learner_id = $1`, [kid]);
    const month = new Date().toISOString().slice(0, 7);
    expect((await admin.put('/api/growth/campaign-spend', { month, channel: 'instagram', campaign: 'diwali-reel', amount: 3000 })).status).toBe(200);
    expect((await admin.put('/api/growth/campaign-spend', { month, channel: 'instagram', campaign: 'diwali-reel', amount: 2000 })).status).toBe(200);  // replaces
    const d = (await admin.get('/api/growth/attribution')).body.data;
    expect(d.rows.find((r: any) => r.channel === 'instagram' && r.campaign === 'diwali-reel')).toMatchObject({ leads: 1, enrolled: 1, collected: 6000, spend: 2000, cost_per_enrolment: 2000, return_per_rupee: 3 });
    expect(d.rows.find((r: any) => r.channel === 'landing')).toMatchObject({ leads: 1, enrolled: 1 });
    expect((await admin.get('/api/growth/attribution?from=2026-02-01&to=2026-01-01')).status).toBe(400);
    expect((await other.admin.get('/api/growth/attribution')).body.data.rows).toHaveLength(0);
  });
});

describe('referrals and reviews for current families', () => {
  it('invites current families, then thanks the inviter when the friend joins', async () => {
    const m = mobile();
    const kid = await newLearner(w, { full_name: 'Aarav Rao', parent: { full_name: 'Kavya Rao', mobile: m }, batch_ids: [w.batches.roboA] });
    await exec(`UPDATE learner_batch_memberships SET joined_at = DATE_SUB(NOW(3), INTERVAL 40 DAY) WHERE learner_id = $1`, [kid.id]);
    expect((await admin.put('/api/growth/referral-settings', { reward_text: '₹500 off your next term' })).status).toBe(200);
    await admin.put('/api/demo/growth-settings', { referral_discount: 200 });
    const t = await tpl('Invite', ['Parent', 'Link', 'Friend gets', 'You get']);
    const r = await rule('referral_invite', t, ['{parent_name}', '{referral_link}', '{friend_offer}', '{reward}'], 30); expect(r.status, JSON.stringify(r.body)).toBe(201);
    const prev = (await admin.post(`/api/reminders/rules/${r.body.data.id}/preview`)).body.data;
    const mine = prev.sample.find((x: any) => x.params[0] === 'Kavya Rao');
    expect(mine.params[1]).toMatch(new RegExp(`/book-demo/${slug}\\?invite=AARAV`)); expect(mine.params[2]).toBe('₹200 off the robot workshop'); expect(mine.params[3]).toBe('₹500 off your next term');
    // a friend books with the invite, then joins
    const code = new URL(mine.params[1]).searchParams.get('invite')!;
    const s = await slot('demo', 'Friend workshop');
    const b = await request(app).post(`/api/public/demo/${slug}/book`).send({ slot_id: s, child_name: 'Friend Kid', parent_name: 'Friend Parent', mobile: mobile(), invite: code });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    const friend = (await queryOne(`SELECT learner_id FROM crm_leads WHERE referred_by_learner_id = $1`, [kid.id]))!.learner_id;
    await exec(`UPDATE crm_leads SET lead_status = 'converted', converted_at = DATE_SUB(NOW(3), INTERVAL 2 HOUR) WHERE learner_id = $1`, [friend]);
    const t2 = await tpl('Reward', ['Parent', 'Friend', 'Reward']);
    const r2 = await rule('referral_reward', t2, ['{parent_name}', '{friend_first_name}', '{reward}'], 1); expect(r2.status).toBe(201);
    const p2 = (await admin.post(`/api/reminders/rules/${r2.body.data.id}/preview`)).body.data;
    expect(p2).toMatchObject({ candidates: 1 }); expect(p2.sample[0].params).toEqual(['Kavya Rao', 'Friend', '₹500 off your next term']);
    expect((await admin.get('/api/growth/referral-settings')).body.data.last_90_days).toMatchObject({ invited: 1, joined: 1 });
  });
  it('asks families with enough classes for a Google review, counts the click, and does not ask again', async () => {
    const kid = await newLearner(w, { full_name: 'Isha Shah', parent: { full_name: 'Neha Shah', mobile: mobile() }, batch_ids: [w.batches.roboA] });
    for (let i = 0; i < 3; i++) {
      const sid = randomUUID();
      await exec(`INSERT INTO class_sessions (id, org_id, batch_id, title, starts_at, ends_at, status, created_by) VALUES ($1,$2,$3,'Class',DATE_SUB(NOW(3), INTERVAL ${i + 1} DAY),DATE_ADD(DATE_SUB(NOW(3), INTERVAL ${i + 1} DAY), INTERVAL 1 HOUR),'completed',$4)`, [sid, w.orgId, w.batches.roboA, adminId]);
      await exec(`INSERT INTO attendance (id, org_id, session_id, batch_id, learner_id, status, marked_by) VALUES ($1,$2,$3,$4,$5,'present',$6)`, [randomUUID(), w.orgId, sid, w.batches.roboA, kid.id, adminId]);
    }
    const t = await tpl('Review', ['Parent', 'Link']);
    const r = await rule('student_review_ask', t, ['{parent_name}', '{review_link}'], 3); expect(r.status).toBe(201);
    expect((await admin.post(`/api/reminders/rules/${r.body.data.id}/preview`)).body.data.candidates).toBe(0);          // no Google link yet
    await admin.put('/api/demo/review-link', { url: 'https://g.page/r/robokalam/review' });
    const prev = (await admin.post(`/api/reminders/rules/${r.body.data.id}/preview`)).body.data;
    const link = prev.sample.find((x: any) => x.params[0] === 'Neha Shah').params[1] as string;
    const go = await request(app).get(new URL(link).pathname); expect(go.status).toBe(302); expect(go.headers.location).toBe('https://g.page/r/robokalam/review');
    expect((await request(app).get('/api/public/review/forged.token')).status).toBe(404);
    const again = (await admin.post(`/api/reminders/rules/${r.body.data.id}/preview`)).body.data;
    expect(again.sample.some((x: any) => x.params[0] === 'Neha Shah')).toBe(false);
    expect((await admin.get('/api/growth/referral-settings')).body.data.last_90_days.review_clicks).toBe(1);
  });
});

describe('WhatsApp: refer a friend and holiday camps', () => {
  const bot = async (template_key: string) => { const id = (await admin.post('/api/bots/flows', { template_key })).body.data.id; expect((await admin.post(`/api/bots/flows/${id}/active`, { active: true })).status).toBe(200); return id; };
  it('sends a registered family their invite link', async () => {
    await bot('refer_friend');
    const m = mobile(); await newLearner(w, { full_name: 'Dev Rao', parent: { full_name: 'Kavya Rao', mobile: m }, batch_ids: [w.batches.roboA] });
    await wa(m, 'refer a friend');
    const msg = sent.filter((x) => x.to === `+91${m}`).map((x) => (x.m as any).text ?? '').join('\n');
    expect(msg).toMatch(new RegExp(`/book-demo/${slug}\\?invite=DEV`)); expect(msg).toContain('₹500 off your next term'); expect(msg).toContain('https://wa.me/?text=');
    const stranger = mobile(); await request(app).post(`/api/public/demo/${slug}/enquire`).send({ child_name: 'Unknown', parent_name: 'Someone', mobile: stranger });
    await exec(`DELETE FROM learner_parents WHERE parent_id IN (SELECT id FROM parents WHERE mobile = $1)`, [`+91${stranger}`]);
    await wa(stranger, 'refer');
    expect(sent.filter((x) => x.to === `+91${stranger}`).some((x) => /registered with us/.test((x.m as any).text ?? ''))).toBe(true);
  });
  it('lists only holiday camps for the camp bot', async () => {
    await bot('camp_signup');
    const m = mobile(); await request(app).post(`/api/public/demo/${slug}/enquire`).send({ child_name: 'Camp Kid', parent_name: 'Camp Parent', mobile: m });
    await wa(m, 'summer camp please');
    expect(last(m)).toMatchObject({ type: 'buttons' });
    await wa(m, 'See camp dates', 'opt:hi:0');
    const list = last(m); expect(list).toMatchObject({ type: 'list' }); expect(list.body).toContain('holiday camp');
    expect(list.rows.length).toBeGreaterThan(0); expect(list.rows.every((r: any) => r.description.startsWith('🏕️ 3-day camp'))).toBe(true);
  });
});
