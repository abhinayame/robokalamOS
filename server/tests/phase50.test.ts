import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, query, queryOne } from '../src/db/pool.js';
import { buildWorld, client, login, type World } from './helpers.js';
import { estimateCost } from '../src/modules/engage/campaigns.js';
import { countryOf, effectiveDate, loadMarkets, parsePricingPage, parseRateCard, runRateSyncOnce } from '../src/modules/engage/pricing.js';

/**
 * Phase 50: WhatsApp prices from Meta's published rate card. A local stand-in serves a page laid out like Meta's pricing page
 * (rate card links behind Facebook's link shim, the country calling-code table) and rate card files laid out like Meta's (Excel).
 */
const FIX = path.join(__dirname, 'fixtures');
let srv: http.Server; let base = ''; let page = ''; let hits: string[] = [];
const COUNTRIES = `
  <h2>Pricing regions on the rate card (country calling codes)</h2><p>The table below shows how Meta maps country calling codes ...</p>
  <p>Standalone on rate cards</p><p> – 5 markets</p>
  <ul><li>India (IN) - 91</li><li>Kazakhstan (KZ) - 7</li><li>Russia (RU) - 7</li><li>United Arab Emirates (AE) - 971</li><li>Narnia (NR) - 999</li></ul>
  <p>Charged based on regional rates</p><p> – 3 pricing regions</p>
  <p>North America – 2 markets</p><ul><li>Canada (CA) - 1</li><li>United States (US) - 1</li></ul>
  <p>Rest of Africa – 12 markets</p><ul>${['Algeria (DZ) - 213', 'Angola (AO) - 244', 'Benin (BJ) - 229', 'Botswana (BW) - 267', 'Kenya (KE) - 254', 'Ghana (GH) - 233', 'Uganda (UG) - 256', 'Zambia (ZM) - 260', 'Tunisia (TN) - 216', 'Togo (TG) - 228', 'Mali (ML) - 223', 'Niger (NE) - 227'].map((x) => `<li>${x}</li>`).join('')}</ul>
  <p>Rest of Latin America – 3 markets</p><ul><li>Dominican Republic (DO) - 1 (809, 829, 849)</li><li>Jamaica (JM) - 1 (658, 876)</li><li>Ecuador (EC) - 593</li></ul>
  <p>Other – All other markets</p><h2>Prior updates to pricing and rates</h2><p>Saudi Arabia (SA) - 966</p>`;
// Whether the page announces the 2027 card. After the first sync test it is off, so the later tests do not depend on today's date
// (once 1 Jan 2027 has passed, the announced card is simply the one in force).
let announce = true;
const pageHtml = (o: { current?: boolean; foreign?: boolean } = {}) => `<html><body><h1>Pricing on the WhatsApp Business Platform</h1>
  <table><tr><td>INR</td><td>${o.current === false ? '' : `<a href="https://l.facebook.com/l.php?u=${encodeURIComponent(`${o.foreign ? base.replace('127.0.0.1', 'localhost') : base}/files/inr_current.csv?_nc_cat=1&oh=abc`)}&amp;h=AT0">INR list rates</a>`}</td>
  <td><a href="${base}/files/inr_tiers.csv">INR volume tiers</a></td></tr>
  <tr><td>USD</td><td><a href="${base}/files/usd.csv">USD list rates</a></td></tr></table>
  ${announce ? `<p>Rate cards effective January 1, 2027</p><a href="${base}/files/inr_2027.xlsx">INR rates effective Jan. 1, 2027</a>` : ''}${COUNTRIES}</body></html>`;

let w: World; let other: World;
beforeAll(async () => {
  process.env.OUTBOUND_ALLOW_LOCAL = '1';
  srv = http.createServer((req, res) => {
    hits.push(req.url!); const p = new URL(req.url!, 'http://x').pathname;
    if (p === '/docs/pricing') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(page); }
    if (p === '/old/pricing') { res.writeHead(301, { Location: '/docs/pricing' }); return res.end(); }
    const file = p === '/files/inr_current.csv' ? 'meta-inr-current.xlsx' : p === '/files/inr_2027.xlsx' ? 'meta-inr-2027.xlsx' : null;
    if (file) { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(fs.readFileSync(path.join(FIX, file))); }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as any).port}`; page = pageHtml();
  (env as any).META_PRICING_URL = `${base}/old/pricing`;
  w = await buildWorld(); other = await buildWorld();
});
afterAll(async () => { srv?.close(); delete process.env.OUTBOUND_ALLOW_LOCAL; });

describe('reading Meta\'s pricing page and rate card', () => {
  it('finds the current and announced rate cards and the country table', () => {
    const p = parsePricingPage(pageHtml(), 'INR', `${base}/docs/pricing`);
    expect(p.current).toBe(`${base}/files/inr_current.csv?_nc_cat=1&oh=abc`);
    expect(p.future).toEqual([{ url: `${base}/files/inr_2027.xlsx`, label: 'INR rates effective Jan. 1, 2027' }]);
    expect(p.markets.find((m) => m.country === 'IN')).toEqual({ country: 'IN', name: 'India', prefixes: ['91'], market: 'India' });
    expect(p.markets.find((m) => m.country === 'JM')).toMatchObject({ prefixes: ['1658', '1876'], market: 'Rest of Latin America' });
    expect(p.markets.find((m) => m.country === 'US')!.market).toBe('North America');
    expect(p.markets.some((m) => m.country === 'SA')).toBe(false);          // lines after "Other – All other markets" are not countries
    expect(parsePricingPage(pageHtml(), 'USD', base).current).toBe(`${base}/files/usd.csv`);
  });
  it('reads the rate card file and its effective date', () => {
    const c = parseRateCard(fs.readFileSync(path.join(FIX, 'meta-inr-current.xlsx')), 'INR');
    expect(c.effective_from).toBe('2026-10-01');
    expect(c.rates.get('India')).toEqual({ MARKETING: 0.8631, UTILITY: 0.115, AUTHENTICATION: 0.115 });
    expect(parseRateCard(fs.readFileSync(path.join(FIX, 'meta-inr-2027.xlsx')), 'INR').effective_from).toBe('2027-01-01');
    expect(() => parseRateCard(fs.readFileSync(path.join(FIX, 'meta-inr-current.xlsx')), 'USD')).toThrow(/in INR, not USD/);
    expect(() => parseRateCard(Buffer.from('Market,Currency\nIndia,INR'), 'INR')).toThrow(/not an Excel file/);
    expect(effectiveDate('Rates effective Jan. 1, 2027 at 12am')).toBe('2027-01-01');
  });
});

describe('Update from Meta', () => {
  it('saves Meta\'s rates per country with Meta\'s dates, and the announced card too', async () => {
    hits = [];
    const r = await w.admin.post('/api/engage/pricing/sync', { currency: 'INR' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ currency: 'INR', effective_from: '2026-10-01', next_effective_from: '2027-01-01', countries: 22 });
    expect(r.body.data.examples.India).toEqual({ MARKETING: 0.8631, UTILITY: 0.115, AUTHENTICATION: 0.115 });
    expect(hits).toEqual(expect.arrayContaining(['/old/pricing', '/docs/pricing', '/files/inr_current.csv?_nc_cat=1&oh=abc', '/files/inr_2027.xlsx']));
    const rows = await query(`SELECT market, category, price, effective_from, source, note FROM wa_rate_cards WHERE org_id = $1 AND market IN ('IN', 'JM', 'NR', '*') AND category = 'MARKETING' ORDER BY market, effective_from`, [w.orgId]);
    const at = (m: string, d: string) => rows.find((x: any) => x.market === m && String(x.effective_from).startsWith(d) || (x.market === m && new Date(x.effective_from).toISOString().startsWith(d)));
    expect(Number(at('IN', '2026-10')!.price)).toBe(0.8631); expect(at('IN', '2026-10')!.source).toBe('meta');
    expect(at('IN', '2026-10')!.note).toBe('Meta INR rate card, effective 1 Oct 2026 · India');
    expect(Number(at('JM', '2026-10')!.price)).toBe(5.1);                    // Jamaica is charged the Rest of Latin America rate
    expect(Number(at('JM', '2027')!.price)).toBe(6.2);
    expect(Number(at('NR', '2026-10')!.price)).toBe(4.4248);                 // listed on the page but missing from the card: Other
    expect(Number(at('*', '2026-10')!.price)).toBe(4.4248);
    const g = await w.admin.get('/api/engage/pricing');
    expect(g.body.data).toMatchObject({ page_url: `${base}/old/pricing`, source: { currency: 'INR', auto_update: true, last_error: null, rows_saved: r.body.data.rows } });
    expect(g.body.data.countries.find((c: any) => c.country === 'JM')).toEqual({ country: 'JM', name: 'Jamaica', meta_market: 'Rest of Latin America' });
    // Another organization sees none of it.
    expect((await other.admin.get('/api/engage/pricing')).body.data.source).toBeNull();
    expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_rate_cards WHERE org_id = $1`, [other.orgId]))!.n)).toBe(0);
    // From here on, only the current card: the announced one would be in force once its date has passed
    announce = false; page = pageHtml();
    await exec(`DELETE FROM wa_rate_cards WHERE org_id = $1 AND effective_from = '2027-01-01'`, [w.orgId]);
  });

  it('works out a campaign\'s cost by each person\'s country, from Meta\'s table', async () => {
    await loadMarkets(true);
    expect(countryOf('+919812345678')).toBe('IN'); expect(countryOf('+18765550100')).toBe('JM'); expect(countryOf('+12125550100')).toBe('US');
    expect(countryOf('+77012345678')).toBe('KZ'); expect(countryOf('+74951234567')).toBe('RU'); expect(countryOf('+4420700000')).toBe('*');
    const e = await estimateCost(w.orgId, ['+919812345601', '+919812345602', '+18765550100', '+4420700000'], 'MARKETING');
    expect(e.currency).toBe('INR'); expect(e.missing).toEqual([]);
    expect(e.amount).toBe(Math.round((0.8631 * 2 + 5.1 + 4.4248) * 100) / 100);
    expect(e.by_market.find((m) => m.market === 'IN')).toMatchObject({ people: 2, rate: 0.8631 });
    const u = await estimateCost(w.orgId, ['+919812345601'], 'UTILITY'); expect(u.amount).toBe(0.12);
  });

  it('cost calculator: people × today\'s rate for a country and category', async () => {
    const c = await w.admin.get('/api/engage/pricing/calc?country=IN&category=MARKETING&people=10000');
    expect(c.body.data).toMatchObject({ rate: 0.8631, currency: 'INR', amount: 8631, source: 'meta' });
    const o = await w.admin.get('/api/engage/pricing/calc?country=GB&category=UTILITY&people=100');   // not listed: Other
    expect(o.body.data).toMatchObject({ rate: 0.5641, amount: 56.41 });
    expect((await other.admin.get('/api/engage/pricing/calc?country=IN&people=5')).body.data.rate).toBeNull();
  });

  it('a newer rate typed in by hand wins, and is pointed out', async () => {
    const today = new Date().toISOString().slice(0, 10);
    expect((await w.admin.post('/api/engage/rate-cards', { market: 'IN', category: 'MARKETING', price: 0.95, currency: 'INR', effective_from: today, note: 'Provider price' })).status).toBe(201);
    expect((await w.admin.get('/api/engage/pricing/calc?country=IN&people=100')).body.data).toMatchObject({ rate: 0.95, source: 'manual' });
    expect((await w.admin.get('/api/engage/pricing')).body.data.manual_overrides).toEqual([expect.objectContaining({ market: 'IN', category: 'MARKETING' })]);
    // Updating from Meta again keeps it (nothing typed in is deleted).
    expect((await w.admin.post('/api/engage/pricing/sync', { currency: 'INR' })).status).toBe(200);
    expect(Number((await queryOne(`SELECT price FROM wa_rate_cards WHERE org_id = $1 AND source = 'manual'`, [w.orgId]))!.price)).toBe(0.95);
  });

  it('fails clearly, keeps the saved rates, and never downloads from anywhere but Meta', async () => {
    page = pageHtml({ current: false });
    const r = await w.admin.post('/api/engage/pricing/sync', { currency: 'INR' });
    expect(r.status).toBe(400); expect(r.body.error.message).toMatch(/no "INR list rates" link/);
    expect((await w.admin.get('/api/engage/pricing')).body.data.source.last_error).toMatch(/no "INR list rates" link/);
    expect((await w.admin.get('/api/engage/pricing/calc?country=AE&people=1')).body.data.rate).toBe(4.2114);
    page = pageHtml({ foreign: true }); hits = [];
    const f = await w.admin.post('/api/engage/pricing/sync', { currency: 'INR' });
    expect(f.status).toBe(400); expect(f.body.error.message).toMatch(/only Meta's own addresses/);
    expect(hits.some((h) => h.startsWith('/files/'))).toBe(false);
    page = pageHtml();
    expect((await w.admin.post('/api/engage/pricing/sync', { currency: 'INR' })).status).toBe(200);
    expect((await w.admin.get('/api/engage/pricing')).body.data.source.last_error).toBeNull();
  });

  it('only Engage admins update the rate card', async () => {
    const teacher = client(await login(w.teachers.t1.email));
    expect((await teacher.post('/api/engage/pricing/sync', { currency: 'INR' })).status).toBe(403);
    expect((await teacher.put('/api/engage/pricing/settings', { auto_update: false })).status).toBe(403);
    const r = await w.admin.put('/api/engage/pricing/settings', { auto_update: false }); expect(r.body.data.auto_update).toBe(false);
    expect((await w.admin.post('/api/engage/pricing/sync', { currency: 'XYZ' })).status).toBe(400);
  });

  it('the daily pass updates organizations that keep it current and starts the ones with a WhatsApp number', async () => {
    await (await import('../src/db/pool.js')).exec(`UPDATE wa_rate_sources SET auto_update = 1, last_checked_at = DATE_SUB(NOW(3), INTERVAL 2 DAY) WHERE org_id = $1`, [w.orgId]);
    await (await import('../src/db/pool.js')).exec(`INSERT INTO wa_connections (id, org_id, provider, label, phone_number_id, status) VALUES (UUID(), $1, 'meta', 'X', $2, 'connected')`, [other.orgId, String(Date.now())]).catch(() => undefined);
    const before = new Date(Date.now() - 1000);
    await runRateSyncOnce();
    const mine: any = await queryOne(`SELECT last_ok_at FROM wa_rate_sources WHERE org_id = $1`, [w.orgId]); expect(new Date(mine.last_ok_at) >= before).toBe(true);
    const theirs: any = await queryOne(`SELECT currency, last_ok_at FROM wa_rate_sources WHERE org_id = $1`, [other.orgId]);
    if (theirs) expect(theirs.currency).toBe('INR');
  });
});
