import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useFetch } from '../components/ui';
import '../landing.css';
import { KIKO, rupee, whenLabel } from './demoStyle';

/** Phase 34: a landing page is a list of plain-text blocks. This renders one, for the public page and the editor's preview. */
export type Cta = 'book' | 'enquire' | 'whatsapp' | 'camps';
export type Block =
  | { id: string; type: 'hero'; headline: string; sub?: string | null; image_url?: string | null; cta_label: string; cta: Cta }
  | { id: string; type: 'text'; heading?: string | null; body: string }
  | { id: string; type: 'features'; heading?: string | null; items: { icon: string; title: string; text: string }[] }
  | { id: string; type: 'image'; url: string; caption?: string | null }
  | { id: string; type: 'video'; url: string }
  | { id: string; type: 'testimonials'; heading?: string | null; items: { quote: string; name: string }[] }
  | { id: string; type: 'faq'; heading?: string | null; items: { q: string; a: string }[] }
  | { id: string; type: 'sessions'; heading?: string | null; kind: 'all' | 'demo' | 'camp' }
  | { id: string; type: 'enquiry'; heading?: string | null; button: string }
  | { id: string; type: 'cta'; heading: string; label: string; cta: Cta };
export type Session = { id: string; title: string; starts_at: string; kind: string; camp_days: number | null; price: number; location: string | null; online: boolean; grade_min: number | null; grade_max: number | null; seats_left: number; book: string };
export type PageData = {
  title: string; accent: string; slug: string; blocks: Block[];
  org: { name: string; slug: string; logo_url: string | null };
  links: { book: string; whatsapp: string | null };
  enquiry: { endpoint: string; source: string; campaign: string };
  sessions: Session[] | null;                                   // null in the editor preview: shows a placeholder
};
export const youtubeId = (u: string) => /^https:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/i.exec((u ?? '').trim())?.[1] ?? null;
const https = (u?: string | null) => (u && /^https:\/\//i.test(u) ? u : null);
const GRADES = Array.from({ length: 12 }, (_, i) => i + 1);

export function LandingView({ p, preview }: { p: PageData; preview?: boolean }) {
  const hasSessions = p.blocks.some((b) => b.type === 'sessions');
  const local = (c: Cta) => (c === 'enquire' && p.blocks.some((b) => b.type === 'enquiry') ? 'enquire' : c === 'camps' && hasSessions ? 'sessions' : null);
  const href = (c: Cta) => (c === 'whatsapp' ? p.links.whatsapp ?? p.links.book : local(c) ? `#${local(c)}` : p.links.book);
  const go = (c: Cta, label: string, cls = '') => {
    const h = href(c); const ext = c === 'whatsapp' && !!p.links.whatsapp;
    return <a className={`rkl-btn ${cls} ${ext ? 'wa' : ''}`} href={preview ? undefined : h} target={ext ? '_blank' : undefined} rel={ext ? 'noreferrer noopener' : undefined}
      onClick={(e) => { if (preview) e.preventDefault(); else if (local(c)) { e.preventDefault(); document.getElementById(local(c)!)?.scrollIntoView({ behavior: 'smooth' }); } }}>{label}</a>;
  };
  return <div className="rkl" style={{ '--acc': p.accent } as CSSProperties}>
    <header className="rkl-top">{p.org.logo_url ? <img src={p.org.logo_url} alt={p.org.name} /> : <b>{p.org.name}</b>}{p.links.whatsapp && go('whatsapp', '💬 WhatsApp', 'sm')}</header>
    {p.blocks.map((b) => <Section key={b.id} b={b} p={p} go={go} preview={preview} />)}
    <footer className="rkl-foot">© {p.org.name}</footer>
  </div>;
}

function Section({ b, p, go, preview }: { b: Block; p: PageData; go: (c: Cta, label: string, cls?: string) => ReactNode; preview?: boolean }) {
  const h = (t?: string | null) => (t ? <h2>{t}</h2> : null);
  switch (b.type) {
    case 'hero': return <section className="rkl-hero"><div className="rkl-wrap"><div><h1>{b.headline}</h1>{b.sub && <p>{b.sub}</p>}{go(b.cta, b.cta_label, 'light')}</div><img src={https(b.image_url) ?? KIKO} alt="" /></div></section>;
    case 'text': return <section className="rkl-sec"><div className="rkl-wrap">{h(b.heading)}<div className="rkl-text">{b.body}</div></div></section>;
    case 'features': return <section className="rkl-sec"><div className="rkl-wrap">{h(b.heading)}<div className="rkl-grid">{b.items.map((x, i) => <div key={i} className="rkl-card"><div className="ic">{x.icon}</div><h3>{x.title}</h3>{x.text && <p>{x.text}</p>}</div>)}</div></div></section>;
    case 'image': return https(b.url) ? <section className="rkl-sec"><div className="rkl-wrap rkl-media"><img src={https(b.url)!} alt={b.caption ?? ''} loading="lazy" />{b.caption && <small>{b.caption}</small>}</div></section> : null;
    case 'video': { const id = youtubeId(b.url); return id ? <section className="rkl-sec"><div className="rkl-wrap rkl-media"><div className="rkl-video"><iframe src={`https://www.youtube-nocookie.com/embed/${id}`} title="Video" allow="encrypted-media; picture-in-picture" allowFullScreen loading="lazy" /></div></div></section> : null; }
    case 'testimonials': return <section className="rkl-sec"><div className="rkl-wrap">{h(b.heading)}<div className="rkl-grid">{b.items.map((x, i) => <div key={i} className="rkl-card"><div className="rkl-quote">“{x.quote}”</div><b>{x.name}</b></div>)}</div></div></section>;
    case 'faq': return <section className="rkl-sec"><div className="rkl-wrap">{h(b.heading)}<div className="rkl-faq">{b.items.map((x, i) => <details key={i}><summary>{x.q}</summary><p>{x.a}</p></details>)}</div></div></section>;
    case 'sessions': {
      const list = p.sessions?.filter((s) => b.kind === 'all' || s.kind === b.kind) ?? null;
      return <section className="rkl-sec" id="sessions"><div className="rkl-wrap">{h(b.heading)}
        {list === null ? <div className="rkl-placeholder">Your open {b.kind === 'camp' ? 'holiday camps' : b.kind === 'demo' ? 'workshops' : 'workshops and camps'} show here, with seats left and a Book button.</div>
          : !list.length ? <div className="rkl-empty"><p>No open dates right now.</p>{go('enquire', 'Tell me when the next one opens')}</div>
          : <div className="rkl-grid">{list.map((s) => <div key={s.id} className="rkl-card rkl-session">
            <b>{s.title}</b><span className="when">📅 {whenLabel(s.starts_at)}</span>
            <span className="meta">{s.kind === 'camp' && s.camp_days ? `🏕️ ${s.camp_days}-day camp · ` : ''}{s.price > 0 ? rupee(s.price) : 'Free'}{s.grade_min ? ` · Grades ${s.grade_min}–${s.grade_max ?? s.grade_min}` : ''}{s.online ? ' · Online' : s.location ? ` · ${s.location}` : ''}</span>
            <span className="meta">{s.seats_left > 0 ? `🎟️ ${s.seats_left} seat${s.seats_left === 1 ? '' : 's'} left` : 'Full: join the waitlist'}</span>
            <a className="rkl-btn sm" href={preview ? undefined : s.book}>{s.seats_left > 0 ? 'Book a seat' : 'Join waitlist'}</a></div>)}</div>}
      </div></section>;
    }
    case 'enquiry': return <section className="rkl-sec" id="enquire"><div className="rkl-wrap">{h(b.heading)}<Enquiry p={p} button={b.button} preview={preview} /></div></section>;
    case 'cta': return <section className="rkl-sec"><div className="rkl-wrap"><div className="rkl-cta"><h2>{b.heading}</h2>{go(b.cta, b.label, 'light')}</div></div></section>;
  }
}

function Enquiry({ p, button, preview }: { p: PageData; button: string; preview?: boolean }) {
  const [f, setF] = useState({ child_name: '', grade: '', parent_name: '', mobile: '', message: '', website: '' });
  const [consent, setConsent] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState(false);
  if (done) return <div className="rkl-ok" role="status"><b>Thank you! 🙌</b><p style={{ margin: '6px 0 0' }}>We will call you soon.</p></div>;
  const send = async () => {
    if (preview) return; setBusy(true); setErr('');
    try { await api.post(p.enquiry.endpoint, { ...f, grade: f.grade ? Number(f.grade) : null, message: f.message || null, source: p.enquiry.source, campaign: p.enquiry.campaign }); setDone(true); }
    catch (e) { setErr(friendly(e)); } finally { setBusy(false); }
  };
  return <form className="rkl-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
    <div className="row"><input aria-label="Child's name" placeholder="Child's name" value={f.child_name} onChange={(e) => setF({ ...f, child_name: e.target.value })} />
      <select aria-label="Grade" value={f.grade} onChange={(e) => setF({ ...f, grade: e.target.value })}><option value="">Grade</option>{GRADES.map((g) => <option key={g} value={g}>Grade {g}</option>)}</select></div>
    <input aria-label="Parent's name" placeholder="Parent's name" autoComplete="name" value={f.parent_name} onChange={(e) => setF({ ...f, parent_name: e.target.value })} />
    <input aria-label="WhatsApp number" placeholder="WhatsApp number (10 digits)" type="tel" inputMode="numeric" autoComplete="tel" value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} />
    <textarea aria-label="Question" placeholder="Anything you want to ask? (optional)" rows={2} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} />
    <div aria-hidden style={{ position: 'absolute', left: -9999, width: 1, height: 1, overflow: 'hidden' }}><input tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} /></div>
    <label className="c"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>I am the parent or guardian, and {p.org.name} may contact me about classes by phone, WhatsApp or e-mail.</span></label>
    {err && <div className="rkl-err" role="alert">{err}</div>}
    <button className="rkl-btn" disabled={busy || !consent || !f.child_name.trim() || !f.parent_name.trim() || !f.mobile.trim()}>{busy ? 'Sending…' : button}</button>
  </form>;
}

/** Public route /l/:org/:page (no sign-in). */
export default function LandingPublic() {
  const { org = '', page = '' } = useParams();
  const q = useFetch(() => api.get(`/api/public/landing/${encodeURIComponent(org)}/${encodeURIComponent(page)}${new URLSearchParams(location.search).get('preview') === '1' ? '?preview=1' : ''}`).then((r) => r.data as PageData), [org, page]);
  useEffect(() => { if (q.data) document.title = q.data.title; }, [q.data]);
  if (q.error) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}><img src={KIKO} alt="" style={{ width: 120 }} /><h1>This page is not available</h1><p>It may have been taken down. Please contact the school directly.</p></div>;
  if (!q.data) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}>Loading…</div>;
  return <LandingView p={q.data} />;
}
