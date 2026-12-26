/**
 * Phase 55: places without a maps API. Staff paste a Google Maps link (or "17.3850, 78.4867"); the coordinates are read from it.
 * Short links (maps.app.goo.gl) hide the coordinates, so they are refused with a hint instead of being fetched.
 * Distances are straight-line × 1.3, an estimate of road distance, and are always labelled as an estimate.
 */
export const ROAD_FACTOR = 1.3;
const ok = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

export function parseLocation(input: string): { lat: number; lng: number } | null {
  const s = decodeURIComponent(String(input ?? '').trim());
  if (!s) return null;
  const pats = [
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,                                   // the place pin inside a Google Maps link
    /@(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/,                                     // the map centre
    /[?&](?:q|query|ll|destination|center)=(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/,
    /^(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)$/,                                 // typed "lat, lng"
  ];
  for (const re of pats) {
    const m = s.match(re);
    if (m) { const lat = Number(m[1]); const lng = Number(m[2]); if (ok(lat, lng)) return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 }; }
  }
  return null;
}
export const SHORT_LINK_HINT = 'Open the link in Google Maps, then copy the full address from the browser (it has numbers like @17.38,78.48), or long-press the pin and copy the two numbers.';
export const isShortLink = (s: string) => /maps\.app\.goo\.gl|goo\.gl\/maps/i.test(s);

/** Straight-line distance in km. */
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371; const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat); const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
/** Estimated road distance one way, in km, to one decimal. */
export const roadKm = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => Math.round(haversineKm(a, b) * ROAD_FACTOR * 10) / 10;
