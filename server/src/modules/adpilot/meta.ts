import { env } from '../../config/env.js';
import { open } from '../engage/secrets.js';
import { checkUrl } from '../../lib/outbound.js';

/**
 * Meta Marketing API calls for the Ad Autopilot. The system-user token (ads_management, pages_manage_ads, leads_retrieval)
 * is stored sealed per organization and sent only to Meta, in the Authorization header. Everything is created PAUSED:
 * money is only spent after a person presses "Start ads".
 */
export class MetaError extends Error { constructor(message: string, public status: number) { super(message); } }

const base = () => `${env.META_API_BASE.replace(/\/$/, '')}/${env.META_API_VERSION}`;
const tokenOf = (s: any) => { const t = open(s?.token_sealed); if (!t) throw new MetaError('The Meta ads token is not set.', 400); return t; };

export async function graph(s: any, path: string, o: { method?: 'GET' | 'POST'; params?: Record<string, unknown>; token?: string } = {}) {
  const method = o.method ?? 'GET';
  let url = `${base()}/${path.replace(/^\//, '')}`;
  const init: RequestInit = { method, headers: { Authorization: `Bearer ${o.token ?? tokenOf(s)}` }, signal: AbortSignal.timeout(30_000) };
  if (method === 'GET' && o.params) {
    const q = new URLSearchParams(); for (const [k, v] of Object.entries(o.params)) if (v != null) q.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    url += `?${q}`;
  } else if (o.params) {
    (init.headers as any)['Content-Type'] = 'application/json'; init.body = JSON.stringify(o.params);
  }
  let r: Response;
  try { r = await fetch(url, init); } catch (e: any) { throw new MetaError(e?.name === 'TimeoutError' ? 'Meta did not answer in time.' : 'Could not reach Meta.', 502); }
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || j?.error) {
    const e = j?.error ?? {};
    throw new MetaError(String(e.error_user_msg || e.message || `Meta answered ${r.status}.`).slice(0, 400), r.status >= 400 && r.status < 500 ? 400 : 502);
  }
  return j;
}

export const act = (s: any) => `act_${s.ad_account_id}`;

/** Meta's estimate of how many people the targeting can reach (a range, as Meta gives it). */
export async function reachEstimate(s: any, targeting: any) {
  const j = await graph(s, `${act(s)}/reachestimate`, { params: { targeting_spec: targeting } });
  const d = Array.isArray(j.data) ? j.data[0] : j.data ?? j;
  const low = Number(d?.users_lower_bound ?? d?.users ?? NaN); const high = Number(d?.users_upper_bound ?? d?.users ?? NaN);
  return { low: Number.isFinite(low) ? low : null, high: Number.isFinite(high) ? high : null };
}

export async function searchInterests(s: any, q: string) {
  const j = await graph(s, 'search', { params: { type: 'adinterest', q, limit: '12' } });
  return (j.data ?? []).map((x: any) => ({ id: String(x.id), name: String(x.name), size_low: x.audience_size_lower_bound ?? null, size_high: x.audience_size_upper_bound ?? null, path: Array.isArray(x.path) ? x.path.join(' › ') : null }));
}

/** The ad set targeting for an audience: parents (21+) living in or recently in the chosen areas. Advantage+ audience is off so Meta keeps to it. */
export function targetingOf(a: any) {
  const places = typeof a.places === 'string' ? JSON.parse(a.places) : a.places;
  const interests = (typeof a.interests === 'string' ? JSON.parse(a.interests) : a.interests) ?? [];
  return {
    geo_locations: { custom_locations: places.map((p: any) => ({ latitude: p.lat, longitude: p.lng, radius: p.radius_km, distance_unit: 'kilometer' })), location_types: ['home', 'recent'] },
    age_min: a.age_min, age_max: a.age_max,
    ...(interests.length ? { flexible_spec: [{ interests: interests.map((i: any) => ({ id: i.id, name: i.name })) }] } : {}),
    publisher_platforms: ['facebook', 'instagram'], facebook_positions: ['feed', 'story'], instagram_positions: ['stream', 'story', 'reels'],
    targeting_automation: { advantage_audience: 0 },
  };
}

/** Upload the campaign picture (fetched from its https address) and return Meta's image hash. */
export async function uploadImage(s: any, imageUrl: string) {
  const u = await checkUrl(imageUrl);
  const r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!r || !r.ok) throw new MetaError('The ad picture could not be downloaded. Check its address.', 400);
  const type = r.headers.get('content-type') ?? '';
  if (!/^image\/(jpeg|png)/.test(type)) throw new MetaError('The ad picture must be a JPG or PNG.', 400);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 8 * 1024 * 1024) throw new MetaError('The ad picture is larger than 8 MB.', 400);
  const j = await graph(s, `${act(s)}/adimages`, { method: 'POST', params: { bytes: buf.toString('base64') } });
  const first: any = Object.values(j.images ?? {})[0];
  if (!first?.hash) throw new MetaError('Meta did not return an image id.', 502);
  return String(first.hash);
}

/** A Page token (needed to create instant forms) from the system-user token. */
export async function pageToken(s: any) {
  const j = await graph(s, String(s.page_id), { params: { fields: 'access_token' } });
  if (!j.access_token) throw new MetaError('The token has no access to this Facebook Page.', 400);
  return String(j.access_token);
}
