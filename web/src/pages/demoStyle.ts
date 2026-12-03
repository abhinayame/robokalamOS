// Fonts and styles for the demo screens only (Robokalam website look). Fonts download only when these pages render them.
import '@fontsource/fredoka/500.css';
import '@fontsource/fredoka/600.css';
import '@fontsource/fredoka/700.css';
import '@fontsource/nunito/400.css';
import '@fontsource/nunito/600.css';
import '@fontsource/nunito/700.css';
import '../demo-funnel.css';

export const KIKO = '/brand/kiko-600.webp';
export const KIKO_HEAD = '/brand/kiko-head-96.webp';
export const RK_LOGO = '/brand/robokalam-logo-400.png';
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const dayParts = (iso: string) => {
  const d = new Date(iso);
  return { day: d.toLocaleDateString('en-IN', { day: 'numeric', timeZone: tz }), mon: d.toLocaleDateString('en-IN', { month: 'short', timeZone: tz }), wk: d.toLocaleDateString('en-IN', { weekday: 'short', timeZone: tz }), time: d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }) };
};
export const whenLabel = (iso: string) => { const p = dayParts(iso); return `${p.wk}, ${p.day} ${p.mon} · ${p.time}`; };
export const rupee = (v: number | string) => `₹${Number(v).toLocaleString('en-IN')}`;
export const bandOf = (s: { grade_min?: number | null; grade_max?: number | null }) =>
  s.grade_min && s.grade_max ? `Grades ${s.grade_min}–${s.grade_max}` : s.grade_min ? `Grade ${s.grade_min}+` : s.grade_max ? `Up to grade ${s.grade_max}` : '';

/** The languages bots can speak (Phase 37). */
export const LANG_LABEL: Record<string, string> = { en: 'English', te: 'తెలుగు Telugu', hi: 'हिंदी Hindi' };
