import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, query, queryOne } from '../src/db/pool.js';
import { setAiRunner } from '../src/lib/ai.js';
import { adAutopilotTick, checkAd } from '../src/modules/adpilot/index.js';
import { buildWorld, client, enroll, login, newLearner, PASSWORD, uniq, type World } from './helpers.js';

/** Ad Autopilot against a local stand-in for the Meta Marketing API and a scripted AI. */
let w: World; let counsellor: ReturnType<typeof client>; let srv: http.Server; let base = '';
let seen: { method: string; path: string; body: any }[] = [];
let insights: any[] = []; let n = 0; let aiMode: 'write' | 'agent' = 'write'; let agentCampaign = ''; let agentCreative = '';
const TOKEN = 'EAAG-system-user-token-test-000000001';
const post = (p: string) => seen.filter((x) => x.method === 'POST' && x.path.endsWith(p));

beforeAll(async () => {
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const u = new URL(req.url!, 'http://x'); const path = u.pathname.replace(/^\/v\d+\.\d+/, '');
      const body = b ? JSON.parse(b) : Object.fromEntries(u.searchParams);
      seen.push({ method: req.method!, path, body });
      if (req.headers.authorization !== `Bearer ${TOKEN}` && req.headers.authorization !== 'Bearer page-token-1' && path !== '/pic.jpg') { res.writeHead(401); return res.end(JSON.stringify({ error: { message: 'bad token' } })); }
      const send = (o: any, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (path === '/pic.jpg') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(Buffer.from('fake-jpeg-bytes')); }
      if (path === '/act_1234567/reachestimate') return send({ data: { users_lower_bound: 41000, users_upper_bound: 48200 } });
      if (path === '/act_1234567/campaigns') return send({ id: '120000001' });
      if (path === '/act_1234567/adsets') return send({ id: '120000002' });
      if (path === '/act_1234567/adimages') return send({ images: { 'x.jpg': { hash: 'imghash1' } } });
      if (path === '/act_1234567/adcreatives') return send({ id: `1300000${++n}` });
      if (path === '/act_1234567/ads') return send({ id: `1400000${n}` });
      if (path === '/5550001' && req.method === 'GET') return send({ access_token: 'page-token-1' });
      if (path === '/5550001/leadgen_forms') return send({ id: '900000001' });
      if (path === '/120000002/insights') return send({ data: insights });
      if (req.method === 'POST' && /^\/\d+$/.test(path)) return send({ success: true });
      send({ error: { message: `no stub for ${path}` } }, 400);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
  (env as any).META_API_BASE = base; process.env.OUTBOUND_ALLOW_LOCAL = '1';
  setAiRunner((async (req: any) => {
    if (aiMode === 'agent') return { summary: 'The English ad brings leads at ₹75 each; keep it and raise the budget a little.', suggestions: [
      { action: 'set_budget', campaign_id: agentCampaign, creative_id: null, daily_budget_rupees: 5000, reason: 'Leads are cheap: 4 leads for ₹300.' },
      { action: 'pause_ad', campaign_id: agentCampaign, creative_id: 'not-a-real-id', daily_budget_rupees: null, reason: 'made up id' },
      { action: 'keep', campaign_id: agentCampaign, creative_id: agentCreative, daily_budget_rupees: null, reason: 'Needs more time.' }] };
    expect(req.user).toContain('"fee_rupees": 12000'); expect(req.system).toContain('personal-attributes');
    return { variants: [
      { language: 'en', angle: 'Weekend', headline: 'Robotics on Saturdays & Sundays', primary_text: 'Grades 3–5 build real robots every Saturday and Sunday, 10:00 AM – 11:30 AM at our Hanamkonda centre. Fee ₹12,000. Only 8 seats left.', description: 'Weekend robotics' },
      { language: 'te', angle: 'Hands-on', headline: 'వీకెండ్ రోబోటిక్స్ క్లాసులు', primary_text: 'శని, ఆదివారాల్లో 3–5 తరగతుల పిల్లలకు రోబోటిక్స్. ఉదయం 10:00 నుండి.', description: 'హనమకొండలో' },
      { language: 'en', angle: 'Bad', headline: 'Guaranteed results', primary_text: 'Best robotics class in Warangal, now ₹999 only!', description: 'Hurry' },
      { language: 'en', angle: 'Bad 2', headline: 'Is your child weak?', primary_text: 'Is your child weak in maths? Join grades 3–5 robotics.', description: 'Weekend' },
    ] };
  }) as any);
  w = await buildWorld();
  const e = `ap-c-${uniq()}@test.dev`;
  await w.admin.post('/api/users', { full_name: 'Counsellor Ads', email: e, password: PASSWORD, roles: [{ role: 'counsellor' }] });
  counsellor = client(await login(e));
  // a real weekend batch: Sat + Sun 10:00–11:30, grades 3–5, 10 seats (2 taken), fee plan ₹12,000
  await exec(`UPDATE batches SET schedule = $2, capacity = 10, status = 'upcoming' WHERE id = $1`, [w.batches.roboA, JSON.stringify({ days: [6, 0], start: '10:00', end: '11:30', mode: 'offline' })]);
  await exec(`UPDATE courses SET grade_min = 3, grade_max = 5 WHERE id = $1`, [w.courseRobotics]);
  await exec(`UPDATE branches SET name = 'Hanamkonda' WHERE id = $1`, [w.branchA]);
  const fp = newId(); await exec(`INSERT INTO fee_plans (id, org_id, name, total_amount) VALUES ($1,$2,'Weekend robotics',12000)`, [fp, w.orgId]);
  await exec(`INSERT INTO course_enrol_plans (org_id, course_id, fee_plan_id) VALUES ($1,$2,$3)`, [w.orgId, w.courseRobotics, fp]);
  for (let i = 0; i < 2; i++) { const k = await newLearner(w, { full_name: `Seat Kid ${i}` }); await enroll(w, k.id, w.batches.roboA); }
  await exec(`UPDATE batches SET schedule = $2 WHERE id = $1`, [w.batches.pyB, JSON.stringify({ days: [1, 3], start: '17:00', end: '18:00' })]);
});
afterAll(() => { srv.close(); setAiRunner(null); });

const settings = { ad_account_id: 'act_1234567', page_id: '5550001', wa_number: '+919800012345', privacy_url: 'https://robokalam.com/privacy', monthly_cap: 30000, max_daily: 1500, cpl_cap: 250, judge_after: 500, auto_pause: true, auto_scale: false };
let audienceId = ''; let campaignId = '';

describe('setup and audiences', () => {
  it('only an admin connects the ad account; the token is sealed and never shown', async () => {
    expect((await counsellor.put('/api/ad-autopilot/settings', { ...settings, token: TOKEN })).status).toBe(403);
    expect((await w.admin.put('/api/ad-autopilot/settings', settings)).status).toBe(400);
    expect((await w.admin.put('/api/ad-autopilot/settings', { ...settings, token: TOKEN })).status).toBe(200);
    const s = await w.admin.get('/api/ad-autopilot/settings');
    expect(s.body.data).toMatchObject({ meta_ready: true, token_set: true, ad_account_id: '1234567', monthly_cap: 30000, max_daily: 1500 });
    expect(JSON.stringify(s.body)).not.toContain(TOKEN);
  });
  it('starts with parent audiences for grades 3–5, 6–8 and 9–12 around Hanamkonda, Warangal and Kazipet; children are never targeted', async () => {
    const a = (await counsellor.get('/api/ad-autopilot/audiences')).body.data;
    expect(a.map((x: any) => [x.grade_min, x.grade_max])).toEqual([[3, 5], [6, 8], [9, 12]]);
    expect(a[0].places.map((p: any) => p.name)).toEqual(['Hanamkonda', 'Warangal', 'Kazipet']);
    expect(a.every((x: any) => x.age_min >= 21)).toBe(true);
    audienceId = a[0].id;
    const bad = await w.admin.post('/api/ad-autopilot/audiences', { name: 'Teens', grade_min: 9, grade_max: 12, age_min: 13, age_max: 17, places: [{ name: 'Warangal', lat: 17.97, lng: 79.59, radius_km: 5 }] });
    expect(bad.status).toBe(400);
    const r = await w.admin.post(`/api/ad-autopilot/audiences/${audienceId}/reach`, {});
    expect(r.body.data).toEqual({ low: 41000, high: 48200 });
    const sent = seen.find((x) => x.path.endsWith('/reachestimate'))!; const t = JSON.parse(sent.body.targeting_spec);
    expect(t.geo_locations.custom_locations).toHaveLength(3); expect(t.age_min).toBe(27); expect(t.targeting_automation.advantage_audience).toBe(0);
  });
  it('lists only weekend batches, with real seats and fee', async () => {
    const b = (await counsellor.get('/api/ad-autopilot/weekend-batches')).body.data;
    const robo = b.find((x: any) => x.id === w.batches.roboA);
    expect(robo).toMatchObject({ days: ['Saturday', 'Sunday'], seats_left: 8, fee: 12000, grade_min: 3, grade_max: 5 });
    expect(b.some((x: any) => x.id === w.batches.pyB)).toBe(false);
  });
});

describe('campaign, AI ads and Meta', () => {
  const body = () => ({ name: 'Weekend robotics · grades 3–5', audience_id: audienceId, batch_ids: [w.batches.roboA], destination: 'lead_form', image_url: `${base}/pic.jpg`, daily_budget: 500, start_date: '2027-01-02' });
  it('checks the budget limit and that every batch is a weekend batch', async () => {
    expect((await w.admin.post('/api/ad-autopilot/campaigns', { ...body(), daily_budget: 5000 })).status).toBe(400);
    expect((await w.admin.post('/api/ad-autopilot/campaigns', { ...body(), batch_ids: [w.batches.pyB] })).status).toBe(400);
    const r = await w.admin.post('/api/ad-autopilot/campaigns', body()); expect(r.status).toBe(201); campaignId = r.body.data.id;
  });
  it('the AI writes English and Telugu ads from the batch facts; invented prices, guarantees and personal-attribute lines are dropped', async () => {
    const r = await counsellor.post(`/api/ad-autopilot/campaigns/${campaignId}/write`, { languages: ['en', 'te'], per: 2 });
    expect(r.status).toBe(201); expect(r.body.data.created).toBe(2);
    expect(r.body.data.rejected).toHaveLength(2);
    expect(r.body.data.rejected[0].why.join(' ')).toMatch(/999/);
    expect(r.body.data.rejected[0].why.join(' ')).toMatch(/guarantees/);
    expect(r.body.data.rejected[1].why.join(' ')).toMatch(/personal-attributes/);
    const c = (await counsellor.get(`/api/ad-autopilot/campaigns/${campaignId}`)).body.data;
    expect(c.creatives.map((x: any) => x.language).sort()).toEqual(['en', 'te']);
    expect(c.facts.batches[0]).toMatchObject({ time: '10:00 AM – 11:30 AM', seats_left: 8, fee_rupees: 12000 });
  });
  it('a team-written ad is held to the same facts', async () => {
    expect((await counsellor.post(`/api/ad-autopilot/campaigns/${campaignId}/creatives`, { language: 'en', headline: 'Weekend robots', primary_text: 'Only ₹5,000 this month for grades 3–5!' })).status).toBe(400);
    expect(checkAd(['Are you a parent in Warangal?'], { grade_min: 3, grade_max: 5, batches: [], free_demo_class: false }).join(' ')).toMatch(/personal-attributes/);
    expect(checkAd(['Free demo class this Saturday'], { grade_min: 3, grade_max: 5, batches: [], free_demo_class: false }).join(' ')).toMatch(/Free/);
  });
  it('nothing goes to Meta until an admin approves ads and creates the form; everything is created PAUSED', async () => {
    const c = (await w.admin.get(`/api/ad-autopilot/campaigns/${campaignId}`)).body.data;
    expect((await w.admin.post(`/api/ad-autopilot/campaigns/${campaignId}/create-in-meta`, {})).status).toBe(400);   // nothing approved
    for (const cr of c.creatives) expect((await counsellor.put(`/api/ad-autopilot/creatives/${cr.id}`, { status: 'approved' })).status).toBe(200);
    agentCreative = c.creatives[0].id;
    expect((await w.admin.post(`/api/ad-autopilot/campaigns/${campaignId}/create-in-meta`, {})).status).toBe(400);   // no instant form
    expect((await counsellor.post(`/api/ad-autopilot/campaigns/${campaignId}/lead-form`, {})).status).toBe(403);
    const f = await w.admin.post(`/api/ad-autopilot/campaigns/${campaignId}/lead-form`, {});
    expect(f.body.data.lead_form_id).toBe('900000001');
    const form = post('/5550001/leadgen_forms')[0].body;
    expect(form.questions.find((q: any) => q.key === 'child_grade').options.map((o: any) => o.value)).toEqual(['Grade 3', 'Grade 4', 'Grade 5']);
    expect(form.privacy_policy.url).toBe('https://robokalam.com/privacy');
    expect((await counsellor.post(`/api/ad-autopilot/campaigns/${campaignId}/create-in-meta`, {})).status).toBe(403);
    const r = await w.admin.post(`/api/ad-autopilot/campaigns/${campaignId}/create-in-meta`, {});
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ created_ads: 2, status: 'ready' });
    expect(post('/act_1234567/campaigns')[0].body).toMatchObject({ objective: 'OUTCOME_LEADS', status: 'PAUSED', special_ad_categories: [] });
    const as = post('/act_1234567/adsets')[0].body;
    expect(as).toMatchObject({ status: 'PAUSED', daily_budget: '50000', optimization_goal: 'LEAD_GENERATION', destination_type: 'ON_AD', promoted_object: { page_id: '5550001' } });
    expect(as.targeting.geo_locations.custom_locations[0]).toMatchObject({ latitude: 18.0109, longitude: 79.557, radius: 5, distance_unit: 'kilometer' });
    const cr = post('/act_1234567/adcreatives')[0].body.object_story_spec.link_data;
    expect(cr).toMatchObject({ image_hash: 'imghash1', call_to_action: { type: 'SIGN_UP', value: { lead_gen_form_id: '900000001' } } });
    expect(post('/act_1234567/ads').every((x) => x.body.status === 'PAUSED')).toBe(true);
  });
  it('starting needs the daily budget typed back and room under the monthly cap', async () => {
    expect((await counsellor.post(`/api/ad-autopilot/campaigns/${campaignId}/start`, { confirm_daily_budget: 500 })).status).toBe(403);
    expect((await w.admin.post(`/api/ad-autopilot/campaigns/${campaignId}/start`, { confirm_daily_budget: 50 })).status).toBe(400);
    seen = [];
    const r = await w.admin.post(`/api/ad-autopilot/campaigns/${campaignId}/start`, { confirm_daily_budget: 500 });
    expect(r.status).toBe(200);
    const act = seen.filter((x) => x.body.status === 'ACTIVE').map((x) => x.path);
    expect(act.slice(0, 2).sort()).toEqual(['/14000001', '/14000002']); expect(act.slice(2)).toEqual(['/120000002', '/120000001']);   // ads, then ad set, then campaign
  });
});

describe('autopilot rules and the AI agent', () => {
  it('syncs Meta results, counts the OS\'s own leads, and pauses an ad that spent without leads', async () => {
    const d = new Date().toISOString().slice(0, 10);
    insights = [
      { ad_id: '14000001', date_start: d, spend: '620.00', impressions: '9100', reach: '7000', clicks: '64', actions: [] },
      { ad_id: '14000002', date_start: d, spend: '300.00', impressions: '5200', reach: '4100', clicks: '71', actions: [{ action_type: 'lead', value: '4' }, { action_type: 'onsite_conversion.lead_grouped', value: '4' }] },
    ];
    const kid = await newLearner(w, { full_name: 'Lead From Ad' });
    await exec(`INSERT INTO lead_ad_events (leadgen_id, org_id, ad_id, status, learner_id) VALUES ($1,$2,'14000002','created',$3)`, [`77${Date.now()}`, w.orgId, kid.id]);
    await exec(`INSERT INTO crm_leads (id, org_id, learner_id, lead_source, lead_status) VALUES ($1,$2,$3,'Meta Lead Ads','new') ON DUPLICATE KEY UPDATE lead_source = lead_source`, [newId(), w.orgId, kid.id]).catch(() => undefined);
    seen = [];
    const r = await counsellor.post('/api/ad-autopilot/sync', {}); expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ synced: 2, actions: 1 });
    expect(seen.find((x) => x.path === '/14000001' && x.body.status === 'PAUSED')).toBeTruthy();
    const c = (await counsellor.get(`/api/ad-autopilot/campaigns/${campaignId}`)).body.data;
    const [a1, a2] = [c.creatives.find((x: any) => x.meta_ad_id === '14000001'), c.creatives.find((x: any) => x.meta_ad_id === '14000002')];
    expect(a1.status).toBe('paused'); expect(a1.paused_reason).toMatch(/no leads/);
    expect(a2.stats).toMatchObject({ spend: 300, meta_leads: 4, clicks: 71 });
    expect(a2.stats.leads).toBe(1);
    expect(c.totals).toMatchObject({ spend: 920, meta_leads: 4 });
    const log = (await counsellor.get('/api/ad-autopilot/log')).body.data;
    expect(log.find((l: any) => l.action === 'pause_ad' && l.state === 'done').numbers).toMatchObject({ spend: 620, leads: 0 });
  });
  it('the AI agent suggests changes from the real numbers; made-up ids are dropped and budgets stay under the limit', async () => {
    aiMode = 'agent'; agentCampaign = campaignId;
    const r = await counsellor.post('/api/ad-autopilot/agent', {}); expect(r.status).toBe(200);
    expect(r.body.data.suggestions).toBe(2);   // set_budget + keep (the invented ad id is dropped)
    const log = (await counsellor.get('/api/ad-autopilot/log')).body.data;
    const s = log.find((l: any) => l.source === 'agent' && l.action === 'set_budget');
    expect(s).toMatchObject({ state: 'suggested', budget: 1500 });   // 5000 asked, clipped to the ₹1,500 limit
    expect((await counsellor.post(`/api/ad-autopilot/log/${s.id}/apply`, {})).status).toBe(403);
    // ₹920 spent + ₹1,500 a day for the rest of the month would pass the ₹30,000 cap: refused until the cap allows it
    const over = await w.admin.post(`/api/ad-autopilot/log/${s.id}/apply`, {}); expect(over.status).toBe(409); expect(over.body.error.message).toMatch(/monthly cap/);
    await w.admin.put('/api/ad-autopilot/settings', { ...settings, monthly_cap: 60000 });
    seen = [];
    expect((await w.admin.post(`/api/ad-autopilot/log/${s.id}/apply`, {})).status).toBe(200);
    expect(seen.find((x) => x.path === '/120000002')!.body).toEqual({ daily_budget: '150000' });
    expect((await w.admin.post(`/api/ad-autopilot/log/${s.id}/apply`, {})).status).toBe(409);
  });
  it('stops the campaign by itself when every batch is full', async () => {
    await exec(`UPDATE batches SET capacity = 2 WHERE id = $1`, [w.batches.roboA]);
    seen = [];
    const r = await adAutopilotTick({ force: w.orgId }); expect(r.actions).toBeGreaterThanOrEqual(1);
    expect(seen.find((x) => x.path === '/120000001' && x.body.status === 'PAUSED')).toBeTruthy();
    expect(await queryOne(`SELECT status, paused_reason FROM ad_campaigns WHERE id = $1`, [campaignId])).toMatchObject({ status: 'paused', paused_reason: 'All batches are full' });
    expect((await w.admin.post(`/api/ad-autopilot/campaigns/${campaignId}/start`, { confirm_daily_budget: 1500 })).status).toBe(409);
  });
  it('will not start when the month\'s spend leaves no room under the cap', async () => {
    await exec(`UPDATE batches SET capacity = 10 WHERE id = $1`, [w.batches.roboA]);
    await w.admin.put('/api/ad-autopilot/settings', { ...settings, monthly_cap: 1500 });
    const r = await w.admin.post(`/api/ad-autopilot/campaigns/${campaignId}/start`, { confirm_daily_budget: 1500 });
    expect(r.status).toBe(409); expect(r.body.error.message).toMatch(/cap/);
    expect((await query(`SELECT id FROM ad_autopilot_log WHERE org_id = $1`, [w.orgId])).length).toBeGreaterThan(0);
  });
});
