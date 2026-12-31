import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Phase 58: a small map without a maps library or API key. It draws OpenStreetMap tiles, markers and lines, can be dragged and zoomed,
 * and fits itself to what it shows. Tiles come from tile.openstreetmap.org (© OpenStreetMap contributors).
 */
export interface LatLng { lat: number; lng: number }
export interface MapMarker extends LatLng { id: string; color: string; label?: string; title?: string; size?: number; onClick?: () => void; pulse?: boolean }
export interface MapLine { points: LatLng[]; color: string; width?: number; dashed?: boolean }
/** Phase 59: a filled area (territory). */
export interface MapArea { points: LatLng[]; color: string; label?: string }
const TILE = 256;
const clampLat = (lat: number) => Math.max(-85, Math.min(85, lat));
const world = (p: LatLng, z: number) => { const n = TILE * 2 ** z; const s = Math.sin((clampLat(p.lat) * Math.PI) / 180); return { x: ((p.lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n }; };
const unworld = (x: number, y: number, z: number): LatLng => { const n = TILE * 2 ** z; return { lng: (x / n) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI }; };

function fit(pts: LatLng[], w: number, h: number): { center: LatLng; zoom: number } {
  if (!pts.length) return { center: { lat: 20.6, lng: 78.9 }, zoom: 4 };
  if (pts.length === 1) return { center: pts[0]!, zoom: 15 };
  for (let z = 17; z >= 2; z--) {
    const ws = pts.map((p) => world(p, z)); const minX = Math.min(...ws.map((p) => p.x)); const maxX = Math.max(...ws.map((p) => p.x)); const minY = Math.min(...ws.map((p) => p.y)); const maxY = Math.max(...ws.map((p) => p.y));
    if (maxX - minX <= w - 80 && maxY - minY <= h - 80) return { center: unworld((minX + maxX) / 2, (minY + maxY) / 2, z), zoom: z };
  }
  return { center: pts[0]!, zoom: 2 };
}

export function TileMap({ markers = [], lines = [], areas = [], height = 440, fitKey, extra, onMapClick }: { markers?: MapMarker[]; lines?: MapLine[]; areas?: MapArea[]; height?: number; fitKey?: string; extra?: ReactNode; onMapClick?: (p: LatLng) => void }) {
  const box = useRef<HTMLDivElement>(null); const [w, setW] = useState(800);
  const [view, setView] = useState<{ center: LatLng; zoom: number }>({ center: { lat: 20.6, lng: 78.9 }, zoom: 4 });
  const drag = useRef<{ x: number; y: number; c: { x: number; y: number }; moved?: boolean } | null>(null);
  useLayoutEffect(() => {
    const el = box.current; if (!el) return; setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); return () => ro.disconnect();
  }, []);
  const all = [...markers, ...lines.flatMap((l) => l.points), ...areas.flatMap((a) => a.points)];
  const refit = () => setView(fit(all, w, height));
  useEffect(() => { refit(); }, [fitKey, w > 0 && Math.round(w / 200)]);   // eslint-disable-line react-hooks/exhaustive-deps

  const z = view.zoom; const c = world(view.center, z); const tl = { x: c.x - w / 2, y: c.y - height / 2 }; const n = 2 ** z;
  const tiles: { key: string; x: number; y: number; src: string }[] = [];
  for (let tx = Math.floor(tl.x / TILE); tx <= Math.floor((tl.x + w) / TILE); tx++) for (let ty = Math.floor(tl.y / TILE); ty <= Math.floor((tl.y + height) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue; const wx = ((tx % n) + n) % n;
    tiles.push({ key: `${z}/${tx}/${ty}`, x: tx * TILE - tl.x, y: ty * TILE - tl.y, src: `https://tile.openstreetmap.org/${z}/${wx}/${ty}.png` });
  }
  const at = (p: LatLng) => { const q = world(p, z); return { x: q.x - tl.x, y: q.y - tl.y }; };
  const zoomBy = (d: number) => setView((v) => ({ ...v, zoom: Math.max(2, Math.min(19, v.zoom + d)) }));

  return <div ref={box} style={{ position: 'relative', height, overflow: 'hidden', borderRadius: 12, background: '#e5e7eb', touchAction: 'none', cursor: drag.current ? 'grabbing' : 'grab', userSelect: 'none' }}
    onPointerDown={(e) => { if ((e.target as HTMLElement).closest('[data-mk]')) return; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, c }; }}
    onPointerMove={(e) => { const d = drag.current; if (!d) return; if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) d.moved = true; setView((v) => ({ ...v, center: unworld(d.c.x - (e.clientX - d.x), d.c.y - (e.clientY - d.y), v.zoom) })); }}
    onPointerUp={(e) => { const d = drag.current; drag.current = null;
      if (d && !d.moved && onMapClick && box.current) { const r = box.current.getBoundingClientRect(); onMapClick(unworld(tl.x + (e.clientX - r.left), tl.y + (e.clientY - r.top), z)); } }} onPointerCancel={() => { drag.current = null; }}
    onWheel={(e) => { if (Math.abs(e.deltaY) > 20) zoomBy(e.deltaY < 0 ? 1 : -1); }} onDoubleClick={() => zoomBy(1)}>
    {tiles.map((t) => <img key={t.key} src={t.src} alt="" draggable={false} onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} width={TILE} height={TILE} style={{ position: 'absolute', left: t.x, top: t.y, width: TILE, height: TILE }} />)}
    <svg width={w} height={height} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }}>
      {areas.filter((a) => a.points.length > 1).map((a, i) => <polygon key={`a${i}`} fill={a.color} fillOpacity={0.15} stroke={a.color} strokeWidth={2} strokeDasharray={a.points.length < 3 ? '4 4' : undefined}
        points={a.points.map((p) => { const q = at(p); return `${q.x.toFixed(1)},${q.y.toFixed(1)}`; }).join(' ')} />)}
      {lines.filter((l) => l.points.length > 1).map((l, i) => <polyline key={i} fill="none" stroke={l.color} strokeWidth={l.width ?? 4} strokeLinejoin="round" strokeLinecap="round" strokeOpacity={0.85}
        strokeDasharray={l.dashed ? '6 6' : undefined} points={l.points.map((p) => { const q = at(p); return `${q.x.toFixed(1)},${q.y.toFixed(1)}`; }).join(' ')} />)}
    </svg>
    {markers.map((m) => { const q = at(m); const s = m.size ?? 26; if (q.x < -40 || q.y < -40 || q.x > w + 40 || q.y > height + 40) return null;
      return <div key={m.id} data-mk title={m.title} onClick={m.onClick} style={{ position: 'absolute', left: q.x - s / 2, top: q.y - s / 2, width: s, height: s, borderRadius: '50%', background: m.color, border: '2px solid #fff',
        boxShadow: m.pulse ? `0 0 0 6px ${m.color}33, 0 1px 4px #0006` : '0 1px 4px #0006', color: '#fff', fontSize: s > 22 ? 11 : 9, fontWeight: 800, display: 'grid', placeItems: 'center', cursor: m.onClick ? 'pointer' : 'default' }}>{m.label}</div>; })}
    <div style={{ position: 'absolute', right: 8, top: 8, display: 'grid', gap: 4 }}>
      {[['+', () => zoomBy(1), 'Zoom in'], ['−', () => zoomBy(-1), 'Zoom out'], ['⤢', refit, 'Show everything']].map(([t, f, l]) => <button key={l as string} type="button" aria-label={l as string} title={l as string} className="btn sm" style={{ width: 32, padding: 0, background: '#fff' }} onClick={f as () => void}>{t as string}</button>)}
    </div>
    {extra}
    <div style={{ position: 'absolute', right: 0, bottom: 0, background: '#ffffffcc', fontSize: 10, padding: '1px 6px' }}>© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors</div>
  </div>;
}
