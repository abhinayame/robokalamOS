import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Studio look: small chart pieces drawn as plain SVG (no chart library). Every value shown comes from the caller; nothing is made up here.
 */

/** A ring showing one share (0..1) with the number in the middle. Empty ring when there is nothing to measure. */
export function Donut({ value, label, size = 200, color = 'var(--violet, #8B6FD6)', track = '#E4E7E6', thickness = 22 }: { value: number | null; label: string; size?: number; color?: string; track?: string; thickness?: number }) {
  const r = (size - thickness) / 2; const c = 2 * Math.PI * r; const v = value == null ? 0 : Math.max(0, Math.min(1, value));
  return <div className="donut" style={{ width: size, height: size }} role="img" aria-label={`${label}: ${value == null ? 'no data yet' : `${Math.round(v * 100)}%`}`}>
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={thickness} />
      {v > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={thickness} strokeLinecap="round"
        strokeDasharray={`${c * v} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} style={{ transition: 'stroke-dasharray .6s ease' }} />}
    </svg>
    <div className="mid"><b>{value == null ? '—' : `${Math.round(v * 100)}%`}</b><span>{label}</span></div>
  </div>;
}

/** Smooth path through points (Catmull-Rom turned into cubic Béziers), kept inside the chart (no overshoot below zero). */
function smooth(pts: [number, number][], floor: number) {
  if (pts.length < 2) return pts.length ? `M${pts[0]![0]},${pts[0]![1]}` : '';
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[i + 2] ?? p2;
    const c1y = Math.min(floor, p1[1] + (p2[1] - p0[1]) / 6), c2y = Math.min(floor, p2[1] - (p3[1] - p1[1]) / 6);
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${c1y} ${p2[0] - (p3[0] - p1[0]) / 6},${c2y} ${p2[0]},${p2[1]}`;
  }
  return d;
}

export type Series = { key: string; label: string; color: string; values: number[]; fill?: boolean };

/** A soft area chart with light dashed grid lines, as used on the dashboard and the campaign report. */
export function AreaChart({ labels, series, height = 240, ariaLabel }: { labels: string[]; series: Series[]; height?: number; ariaLabel: string }) {
  // drawn at the real width of its box, so text and lines stay the same size on a phone and a wide screen
  const box = useRef<HTMLDivElement>(null); const [W, setW] = useState(720);
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(([e]) => { const w = Math.round(e!.contentRect.width); if (w > 0) setW(w); }); ro.observe(el); return () => ro.disconnect(); }, []);
  const H = height, L = 44, R = 12, T = 14, B = 30;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const nice = (() => { const p = 10 ** Math.floor(Math.log10(max)); const m = max / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; })();
  const x = (i: number) => (labels.length < 2 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (labels.length - 1));
  const y = (v: number) => T + (H - T - B) * (1 - v / nice);
  const ticks = [0, .25, .5, .75, 1].map((f) => Math.round(nice * f));
  const every = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor(W / 90))));
  return <div ref={box} style={{ width: '100%' }}><svg className="area-chart" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}>
    <defs>{series.map((s) => <linearGradient key={s.key} id={`ag-${s.key}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={s.color} stopOpacity=".45" /><stop offset="100%" stopColor={s.color} stopOpacity=".05" /></linearGradient>)}</defs>
    {ticks.map((t) => <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#D9DEDC" strokeDasharray="4 4" /><text x={L - 8} y={y(t) + 4} textAnchor="end">{t.toLocaleString()}</text></g>)}
    {labels.map((l, i) => (i % every === 0 || i === labels.length - 1) && <g key={i}><line x1={x(i)} x2={x(i)} y1={T} y2={H - B} stroke="#EEF1F0" strokeDasharray="4 4" /><text x={x(i)} y={H - 10} textAnchor={labels.length > 1 && i === labels.length - 1 ? 'end' : labels.length > 1 && i === 0 ? 'start' : 'middle'}>{l}</text></g>)}
    {series.map((s) => { const pts = s.values.map((v, i) => [x(i), y(v)] as [number, number]); const line = smooth(pts, y(0));
      return <g key={s.key}>
        {s.fill !== false && pts.length > 1 && <path d={`${line} L${x(pts.length - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill={`url(#ag-${s.key})`} />}
        <path d={line} fill="none" stroke={s.color} strokeWidth={2.5} strokeLinecap="round" />
        {pts.length === 1 && <circle cx={pts[0]![0]} cy={pts[0]![1]} r={4} fill={s.color} />}
        {s.values.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r={7} fill="transparent"><title>{`${labels[i]}: ${v.toLocaleString()} ${s.label.toLowerCase()}`}</title></circle>)}
      </g>; })}
  </svg></div>;
}

export function Legend({ series }: { series: Pick<Series, 'label' | 'color'>[] }) {
  return <div className="row wrap" style={{ gap: 14, justifyContent: 'center', fontSize: 12.5, color: 'var(--studio-muted)' }}>
    {series.map((s) => <span key={s.label} className="row" style={{ gap: 6 }}><i style={{ width: 14, height: 3, borderRadius: 2, background: s.color, display: 'inline-block' }} />{s.label}</span>)}</div>;
}

/** Meta's quality rating for a number as three bars (green, yellow, red); grey when Meta has not said. */
export function QualityBars({ rating }: { rating?: string | null }) {
  return <span className={`q-bars ${rating ?? ''}`} role="img" aria-label={`Quality rating: ${rating ? rating.toLowerCase() : 'not reported yet'}`}><i /><i /><i /></span>;
}

export function Kicker({ children }: { children: ReactNode }) { return <div className="kicker">{children}</div>; }
