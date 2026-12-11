import zlib from 'node:zlib';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { checkUrl } from '../../lib/outbound.js';

/**
 * Phase 50: WhatsApp prices from Meta's own published rate card.
 *
 * Meta publishes its per-message rates on its WhatsApp pricing page as one downloadable rate card per billing currency (an Excel
 * file, even when the link says CSV), plus the table of which country calling codes belong to which pricing market (a named
 * country, a "Rest of ..." region, or Other). Meta has no API for prices, so an update:
 *   1. reads the pricing page (META_PRICING_URL),
 *   2. finds the "<currency> list rates" link (the card in force) and any "<currency> rates effective <date>" link (an announced one),
 *   3. downloads and reads those files, and the country table on the page,
 *   4. saves one rate per country and template category (marketing, utility, authentication) with Meta's own "effective" date.
 * Nothing is built in: if Meta changes the page so it cannot be read, the update fails with a clear message, the rates already
 * saved stay, and people can still enter rates by hand. Estimates use the rate in force on the day (by effective date).
 * The rates are Meta's list rates; volume tiers (utility and authentication only, at very high monthly volumes) are not applied.
 */
export const pricingPageUrl = () => env.META_PRICING_URL;
export const CATEGORIES = ['MARKETING', 'UTILITY', 'AUTHENTICATION'] as const;
export const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'AUD', 'IDR', 'BRL', 'MXN', 'SGD', 'SAR', 'MYR'] as const;

export class PricingError extends Error { constructor(message: string) { super(message); } }

// ------------------------------------------------------------------ download, only from Meta
async function download(raw: string, maxBytes: number, allow: (u: URL) => boolean): Promise<Buffer> {
  let url = raw;
  for (let hop = 0; hop < 4; hop++) {
    const u = await checkUrl(url).catch((e) => { throw new PricingError(`Could not open ${safeHost(url)}: ${e.message}`); });
    if (!allow(u)) throw new PricingError(`Refused to download from ${u.hostname}: only Meta's own addresses are used.`);
    let res: Response;
    try { res = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Robokalam-Engage/1.0)', Accept: '*/*' }, signal: AbortSignal.timeout(25_000) }); }
    catch (e: any) { throw new PricingError(`Could not reach ${u.hostname} (${e?.name === 'TimeoutError' ? 'timed out' : String(e?.message ?? e).slice(0, 80)}).`); }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = new URL(res.headers.get('location')!, u).toString(); continue; }
    if (!res.ok) throw new PricingError(`${u.hostname} answered ${res.status}.`);
    const len = Number(res.headers.get('content-length') ?? 0); if (len > maxBytes) throw new PricingError(`The file from ${u.hostname} is too large.`);
    const chunks: Buffer[] = []; let size = 0;
    for await (const c of res.body as any as AsyncIterable<Uint8Array>) { size += c.length; if (size > maxBytes) throw new PricingError(`The file from ${u.hostname} is too large.`); chunks.push(Buffer.from(c)); }
    return Buffer.concat(chunks);
  }
  throw new PricingError('Too many redirects.');
}
const safeHost = (s: string) => { try { return new URL(s).hostname; } catch { return 'that address'; } };

// ------------------------------------------------------------------ reading the pricing page
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export const unescapeHtml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => e[0] === '#' ? String.fromCodePoint(e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()] ?? m);

export interface PageInfo { current: string | null; future: { url: string; label: string }[]; markets: { country: string; name: string; prefixes: string[]; market: string }[] }

/** Unwrap Facebook's link shim (l.facebook.com/l.php?u=...). */
function realLink(href: string): string {
  try { const u = new URL(href); if (/^l[m]?\.facebook\.com$/.test(u.hostname) && u.searchParams.get('u')) return u.searchParams.get('u')!; } catch { /* relative */ }
  return href;
}

export function parsePricingPage(html: string, currency: string, base: string): PageInfo {
  const s = html.replace(/\\\//g, '/');
  const cur = currency.toUpperCase(); const out: PageInfo = { current: null, future: [], markets: [] };
  for (const m of s.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = unescapeHtml(m[2]!.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    let href: string; try { href = new URL(realLink(unescapeHtml(m[1]!)), base).toString(); } catch { continue; }
    if (!out.current && text.toLowerCase() === `${cur.toLowerCase()} list rates`) out.current = href;
    else if (new RegExp(`^${cur} rates effective `, 'i').test(text) && !out.future.some((f) => f.url === href)) out.future.push({ url: href, label: text });
  }
  // The country table: "Pricing regions on the rate card", then "<Country> (<ISO>) - <code> [(area, area)]" lines, grouped under region headings.
  const lines = unescapeHtml(s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, '\n')).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const start = lines.findIndex((l) => /^Pricing regions on the rate card/i.test(l));
  if (start >= 0) {
    let region: string | null = null; // null = standalone (the country is its own market)
    for (const l of lines.slice(start + 1)) {
      if (/^Other\s*[–-]\s*All other markets/i.test(l)) break;
      if (/^Charged based on regional rates/i.test(l)) { region = ''; continue; }
      const h = l.match(/^(.+?)\s+[–-]\s+\d+\s+markets?$/); if (h && region !== null) { region = h[1]!.trim(); continue; }
      const e = l.match(/^(.+?) \(([A-Z]{2})\) - (\d{1,4})(?: \(([\d,\s]+)\))?$/);
      if (!e) continue;
      const code = e[3]!; const areas = e[4] ? e[4].split(',').map((x) => x.trim()).filter(Boolean) : [];
      out.markets.push({ country: e[2]!, name: e[1]!.trim(), prefixes: areas.length ? areas.map((a) => code + a) : [code], market: region ? region : e[1]!.trim() });
    }
  }
  return out;
}

// ------------------------------------------------------------------ reading Meta's rate card file (xlsx)
function unzip(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let eocd = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66_000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new PricingError('The rate card file is not an Excel file.');
  const count = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10); const csize = buf.readUInt32LE(p + 20); const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32); const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8'); p += 46 + nlen + xlen + clen;
    if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(name)) continue;
    const data = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28); const raw = buf.subarray(data, data + csize);
    const body = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 20_000_000 }) : method === 0 ? raw : null;
    if (body) files.set(name, body);
  }
  return files;
}
const xmlText = (s: string) => unescapeHtml(s.replace(/<[^>]+>/g, ''));
const colIndex = (ref: string) => { const l = ref.replace(/\d+/g, ''); let n = 0; for (const ch of l) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

/** Every sheet in the workbook, by name, as rows of cell text. */
export function readWorkbook(buf: Buffer): Map<string, string[][]> {
  const f = unzip(buf); const wb = f.get('xl/workbook.xml')?.toString('utf8'); const rels = f.get('xl/_rels/workbook.xml.rels')?.toString('utf8');
  if (!wb || !rels) throw new PricingError('The rate card file is not an Excel file.');
  const strings = [...(f.get('xl/sharedStrings.xml')?.toString('utf8') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => xmlText(t[1]!)).join(''));
  const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? '';
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target').replace(/^\/?(xl\/)?/, 'xl/')]));
  const out = new Map<string, string[][]>();
  for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = unescapeHtml(attr(m[1]!, 'name')); const rid = m[1]!.match(/\br:id="([^"]*)"/)?.[1] ?? '';
    const xml = f.get(target.get(rid) ?? '')?.toString('utf8'); if (!xml) continue;
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row: string[] = [];
      for (const c of r[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]!; const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1]; const t = attrs.match(/\bt="([^"]+)"/)?.[1]; const inner = c[2] ?? '';
        const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        const val = t === 's' ? strings[Number(v)] ?? '' : t === 'inlineStr' ? xmlText(inner.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? '') : v != null ? xmlText(v) : '';
        row[ref ? colIndex(ref) : row.length] = val.trim();
      }
      rows.push(Array.from(row, (x) => x ?? ''));
    }
    out.set(name, rows);
  }
  return out;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function effectiveDate(text: string): string | null {
  const m = text.match(/effective\s+(?:as of\s+)?([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})/i); if (!m) return null;
  const mo = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()); if (mo < 0) return null;
  return `${m[3]}-${String(mo + 1).padStart(2, '0')}-${m[2]!.padStart(2, '0')}`;
}

export interface RateCard { effective_from: string; currency: string; rates: Map<string, Record<(typeof CATEGORIES)[number], number | null>> }
/** The "List rates" sheet: one row per Meta market, with the price per delivered message for each category. */
export function parseRateCard(buf: Buffer, currency: string): RateCard {
  const sheets = readWorkbook(buf);
  const rows = sheets.get('List rates') ?? [...sheets.values()][0] ?? [];
  const title = rows.slice(0, 6).map((r) => r.join(' ')).join(' ');
  const eff = effectiveDate(title); if (!eff) throw new PricingError('Could not find the "effective" date in Meta\'s rate card.');
  const hi = rows.findIndex((r) => (r[0] ?? '').toLowerCase() === 'market' && r.some((c) => /^marketing$/i.test(c)));
  if (hi < 0) throw new PricingError('Meta\'s rate card has a layout this version cannot read. Enter rates by hand for now.');
  const head = rows[hi]!.map((c) => c.replace(/\s+/g, ' ').toLowerCase());
  const col = { cur: head.indexOf('currency'), MARKETING: head.indexOf('marketing'), UTILITY: head.indexOf('utility'), AUTHENTICATION: head.indexOf('authentication') };
  if (col.MARKETING < 0 || col.UTILITY < 0 || col.AUTHENTICATION < 0) throw new PricingError('Meta\'s rate card is missing a category column.');
  const num = (v: string | undefined) => { const n = Number(String(v ?? '').replace(/[^\d.]/g, '')); return v && /\d/.test(v) && Number.isFinite(n) ? n : null; };
  const rates: RateCard['rates'] = new Map();
  for (const r of rows.slice(hi + 1)) {
    const market = (r[0] ?? '').trim(); if (!market) continue;
    if (col.cur >= 0 && r[col.cur] && r[col.cur]!.toUpperCase() !== currency.toUpperCase()) throw new PricingError(`That rate card is in ${r[col.cur]}, not ${currency}.`);
    rates.set(market, { MARKETING: num(r[col.MARKETING]), UTILITY: num(r[col.UTILITY]), AUTHENTICATION: num(r[col.AUTHENTICATION]) });
  }
  if (!rates.size || !rates.has('Other')) throw new PricingError('Meta\'s rate card has no rates in it.');
  return { effective_from: eff, currency: currency.toUpperCase(), rates };
}

// ------------------------------------------------------------------ phone number → country, from Meta's table
const BUILT_IN: [string, string][] = [['971', 'AE'], ['966', 'SA'], ['965', 'KW'], ['974', 'QA'], ['968', 'OM'], ['973', 'BH'], ['880', 'BD'], ['977', 'NP'], ['94', 'LK'], ['92', 'PK'], ['91', 'IN'], ['65', 'SG'], ['60', 'MY'], ['62', 'ID'], ['44', 'GB'], ['61', 'AU'], ['27', 'ZA'], ['55', 'BR'], ['52', 'MX'], ['49', 'DE'], ['33', 'FR'], ['1', 'US']];
let prefixes: [string, string][] = BUILT_IN; let loadedAt = 0;
function setPrefixes(rows: { country: string; prefixes: string }[]) {
  const seen = new Map<string, string>();
  for (const r of rows) for (const p of r.prefixes.split(',').map((x) => x.trim()).filter(Boolean)) {
    // Two countries on one calling code (Russia and Kazakhstan both list 7): Kazakhstan numbers start 76 / 77.
    if (seen.has(p) && seen.get(p) !== r.country) { if (p === '7') { seen.set('7', 'RU'); seen.set('76', 'KZ'); seen.set('77', 'KZ'); } continue; }
    seen.set(p, r.country);
  }
  prefixes = rows.length ? [...seen].sort((a, b) => b[0].length - a[0].length) : BUILT_IN; loadedAt = Date.now();
}
export async function loadMarkets(force = false) {
  if (!force && Date.now() - loadedAt < 10 * 60_000) return;
  setPrefixes(await query(`SELECT country, prefixes FROM wa_pricing_markets ORDER BY country = 'US' DESC, country`));
}
/** The two-letter country of a number (by Meta's calling-code table once a rate card has been read), or * when unknown. */
export const countryOf = (phone: string) => { const d = phone.replace(/^\+/, ''); return prefixes.find(([p]) => d.startsWith(p))?.[1] ?? '*'; };

// ------------------------------------------------------------------ the update
export interface SyncResult { currency: string; effective_from: string; next_effective_from: string | null; countries: number; rows: number; examples: Record<string, Record<string, number | null>>; file_url: string; page_url: string }

export async function syncMetaRates(orgId: string, currency: string, userId: string | null): Promise<SyncResult> {
  const cur = currency.toUpperCase(); const page = pricingPageUrl(); const pageHost = new URL(page).hostname;
  const fromMeta = (u: URL) => u.hostname === pageHost || /(^|\.)facebook\.com$/.test(u.hostname) || /\.fbcdn\.net$/.test(u.hostname);
  const now = new Date();
  try {
    const html = (await download(page, 8_000_000, fromMeta)).toString('utf8');
    const info = parsePricingPage(html, cur, page);
    if (!info.current) throw new PricingError(`Meta's pricing page has no "${cur} list rates" link. Pick another currency, or enter rates by hand.`);
    if (info.markets.length < 20) throw new PricingError('Could not read the country table on Meta\'s pricing page.');
    const card = parseRateCard(await download(info.current, 3_000_000, fromMeta), cur);
    const cards = [card];
    for (const f of info.future.slice(0, 2)) {
      try { const c = parseRateCard(await download(f.url, 3_000_000, fromMeta), cur); if (c.effective_from > card.effective_from) cards.push(c); }
      catch (e) { logger.warn({ err: e, label: f.label }, 'could not read an announced Meta rate card'); }
    }
    const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    let rows = 0;
    await tx(async (c) => {
      for (const m of info.markets) await exec(`INSERT INTO wa_pricing_markets (country, country_name, prefixes, meta_market) VALUES ($1,$2,$3,$4)
          ON DUPLICATE KEY UPDATE country_name = VALUES(country_name), prefixes = VALUES(prefixes), meta_market = VALUES(meta_market)`, [m.country, m.name.slice(0, 80), m.prefixes.join(',').slice(0, 200), m.market.slice(0, 80)], c);
      for (const k of cards) {
        const put = async (market: string, metaMarket: string) => {
          const r = k.rates.get(metaMarket) ?? k.rates.get('Other'); if (!r) return;
          for (const cat of CATEGORIES) {
            if (r[cat] == null) continue;
            await exec(`INSERT INTO wa_rate_cards (id, org_id, market, category, price, currency, effective_from, note, updated_by, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'meta')
                ON DUPLICATE KEY UPDATE price = VALUES(price), currency = VALUES(currency), note = VALUES(note), updated_by = VALUES(updated_by), source = 'meta'`,
              [newId(), orgId, market, cat, r[cat], k.currency, k.effective_from, `Meta ${k.currency} rate card, effective ${fmt(k.effective_from)} · ${metaMarket}`.slice(0, 200), userId], c);
            rows++;
          }
        };
        for (const m of info.markets) await put(m.country, k.rates.has(m.market) ? m.market : 'Other');
        await put('*', 'Other');
      }
      await exec(`INSERT INTO wa_rate_sources (org_id, currency, last_checked_at, last_ok_at, last_error, effective_from, next_effective_from, rows_saved, file_url, updated_by)
          VALUES ($1,$2,$3,$3,NULL,$4,$5,$6,$7,$8) ON DUPLICATE KEY UPDATE currency = VALUES(currency), last_checked_at = VALUES(last_checked_at), last_ok_at = VALUES(last_ok_at), last_error = NULL,
          effective_from = VALUES(effective_from), next_effective_from = VALUES(next_effective_from), rows_saved = VALUES(rows_saved), file_url = VALUES(file_url), updated_by = COALESCE(VALUES(updated_by), updated_by)`,
        [orgId, cur, now, card.effective_from, cards[1]?.effective_from ?? null, rows, info.current!.slice(0, 1000), userId], c);
    });
    setPrefixes(await query(`SELECT country, prefixes FROM wa_pricing_markets ORDER BY country = 'US' DESC, country`));
    const examples: SyncResult['examples'] = {};
    for (const name of ['India', 'United Arab Emirates', 'North America', 'Other']) { const r = card.rates.get(name); if (r) examples[name] = { ...r }; }
    return { currency: cur, effective_from: card.effective_from, next_effective_from: cards[1]?.effective_from ?? null, countries: info.markets.length, rows, examples, file_url: info.current, page_url: page };
  } catch (e: any) {
    const msg = (e instanceof PricingError ? e.message : `Unexpected problem: ${String(e?.message ?? e)}`).slice(0, 300);
    await exec(`INSERT INTO wa_rate_sources (org_id, currency, last_checked_at, last_error, updated_by) VALUES ($1,$2,$3,$4,$5)
        ON DUPLICATE KEY UPDATE last_checked_at = VALUES(last_checked_at), last_error = VALUES(last_error)`, [orgId, cur, now, msg, userId]).catch(() => undefined);
    throw new PricingError(msg);
  }
}

export async function rateSource(orgId: string) {
  const r: any = await queryOne(`SELECT s.currency, s.auto_update, s.last_checked_at, s.last_ok_at, s.last_error, s.effective_from, s.next_effective_from, s.rows_saved, u.full_name AS updated_by_name
      FROM wa_rate_sources s LEFT JOIN users u ON u.id = s.updated_by WHERE s.org_id = $1`, [orgId]);
  return r ? { ...r, auto_update: !!r.auto_update } : null;
}

// ------------------------------------------------------------------ keeping it current
/**
 * Once a day: re-read Meta's rate card for each organization that keeps it updated, and read it for the first time for organizations
 * that have a WhatsApp number connected but have never read it (in INR, which they can change). Rates people typed in are kept.
 */
export async function runRateSyncOnce() {
  const due = await query(`SELECT s.org_id, s.currency FROM wa_rate_sources s WHERE s.auto_update = 1 AND (s.last_checked_at IS NULL OR s.last_checked_at < DATE_SUB(NOW(3), INTERVAL 20 HOUR))
      UNION SELECT DISTINCT c.org_id, 'INR' FROM wa_connections c LEFT JOIN wa_rate_sources s ON s.org_id = c.org_id WHERE s.org_id IS NULL LIMIT 50`);
  let n = 0;
  for (const d of due as any[]) {
    try { await syncMetaRates(d.org_id, d.currency, null); n++; } catch (e) { logger.warn({ err: e, org: d.org_id }, 'Meta rate card update failed'); }
  }
  return n;
}
let timer: NodeJS.Timeout | null = null;
export function startRateSync() {
  if (timer) return;
  const pass = () => { void loadMarkets(true).catch(() => undefined).then(() => runRateSyncOnce()).catch((e) => logger.warn({ err: e }, 'rate card pass failed')); };
  timer = setInterval(pass, 60 * 60_000); timer.unref?.(); setTimeout(pass, 60_000).unref?.();
}
export function stopRateSync() { if (timer) clearInterval(timer); timer = null; }
