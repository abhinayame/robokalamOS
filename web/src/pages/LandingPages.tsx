import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { useBrand } from '../brand';
import { Async, useFetch, useToast } from '../components/ui';
import { KIKO } from './demoStyle';
import { LandingView, type Block, type Cta } from './LandingRender';

const CTA_LABEL: [Cta, string][] = [['book', '📅 Booking page'], ['enquire', '📝 Enquiry form on this page'], ['whatsapp', '💬 WhatsApp chat'], ['camps', '🏕️ Camp dates']];
const TYPES: [Block['type'], string, string][] = [['hero', '🦸', 'Big headline'], ['text', '📝', 'Text'], ['features', '⭐', 'Highlights'], ['image', '🖼', 'Picture'], ['video', '▶️', 'YouTube video'],
  ['testimonials', '💬', 'Parent quotes'], ['faq', '❓', 'Questions'], ['sessions', '📅', 'Open dates + book'], ['enquiry', '📞', 'Call-back form'], ['cta', '👉', 'Button banner']];
const rid = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
const fresh = (t: Block['type']): Block => {
  const id = rid();
  switch (t) {
    case 'hero': return { id, type: t, headline: 'Your headline', sub: '', image_url: '', cta_label: 'Book a free workshop', cta: 'book' };
    case 'text': return { id, type: t, heading: '', body: 'Write something here.' };
    case 'features': return { id, type: t, heading: 'Why families choose us', items: [{ icon: '🔧', title: 'Hands-on', text: '' }] };
    case 'image': return { id, type: t, url: '', caption: '' };
    case 'video': return { id, type: t, url: '' };
    case 'testimonials': return { id, type: t, heading: 'What parents say', items: [{ quote: 'A lovely experience!', name: 'A parent' }] };
    case 'faq': return { id, type: t, heading: 'Questions', items: [{ q: 'A question?', a: 'The answer.' }] };
    case 'sessions': return { id, type: t, heading: 'Upcoming dates', kind: 'all' };
    case 'enquiry': return { id, type: t, heading: 'Have a question? We will call you.', button: 'Call me back' };
    case 'cta': return { id, type: t, heading: 'Seats are limited', label: 'Book now', cta: 'book' };
  }
};

/** Phase 34: landing pages, one per campaign or event. */
export default function LandingPages() {
  const { can } = useAuth(); const edit = can('crm:manage'); const toast = useToast(); const nav = useNavigate();
  const q = useFetch(() => api.get('/api/growth/pages').then((r) => r.data as any), []);
  const [err, setErr] = useState('');
  const act = async (fn: () => Promise<unknown>, msg: string) => { setErr(''); try { await fn(); toast(msg); q.reload(); } catch (e) { setErr(friendly(e)); } };
  const create = async (starter: string) => { setErr(''); try { const r = await api.post('/api/growth/pages', { starter }); nav(`/growth/pages/${r.data.id}`); } catch (e) { setErr(friendly(e)); } };
  return <div className="rkf-admin">
    <div className="rk-toolbar" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>🌐 Landing pages</h1>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><Link className="rk-btn ghost sm" to="/growth/campaigns">📈 Campaign results</Link></div></div>
    <p className="rk-hint" style={{ marginTop: 0 }}>Make a page for each ad, event or camp. Every family who books or enquires from a page is counted against it, so you can see which page brings families who join.</p>
    {err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
    <Async q={q}>{(d: any) => <>
      {edit && <div className="rk-card" style={{ marginBottom: 14 }}><b>Start a new page from</b>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>{d.starters.map((s: any) => <button key={s.key} className="rk-btn ghost sm" onClick={() => void create(s.key)}>{s.key === 'workshop' ? '🤖' : s.key === 'camp' ? '🏕️' : '📄'} {s.title}</button>)}</div></div>}
      {!d.pages.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No pages yet. Start with the workshop page and share its link in your next ad or WhatsApp status.</div></div>
        : <div className="rk-botgrid">{d.pages.map((p: any) => <div key={p.id} className={`rk-botcard ${p.status === 'published' ? 'on' : ''}`}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><b>{p.title}</b><span className={`rk-chip ${p.status === 'published' ? 'ok' : 'grey'}`}>{p.status === 'published' ? '● Live' : 'Draft'}</span></div>
          <span className="rk-hint" style={{ wordBreak: 'break-all' }}>/l/{d.org_slug}/{p.slug}</span>
          <div className="rk-chips" style={{ marginTop: 0 }}><span className="rk-chip grey">👀 {p.views} views</span><span className="rk-chip grey">👪 {p.families} families</span><span className="rk-chip ok">📅 {p.bookings} booked</span><span className="rk-chip ok">🎒 {p.enrolled} joined</span>{p.views > 0 && <span className="rk-chip grey">{Math.round((p.families / p.views) * 1000) / 10}% sign up</span>}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto' }}>
            <Link className="rk-btn ghost xs" to={`/growth/pages/${p.id}`}>{edit ? '✏ Edit' : '👀 Open'}</Link>
            {p.status === 'published' && <><a className="rk-btn ghost xs" href={`${p.url}?preview=1`} target="_blank" rel="noreferrer">↗ View</a><button className="rk-btn ghost xs" onClick={() => void navigator.clipboard?.writeText(p.url).then(() => toast('Link copied.'))}>🔗 Copy link</button></>}
            {edit && <><button className="rk-btn ghost xs" onClick={() => void act(() => api.post(`/api/growth/pages/${p.id}/duplicate`), 'Copied as a draft.')}>⧉ Duplicate</button>
              <button className="rk-btn ghost xs" onClick={() => { if (confirm(`Delete "${p.title}"? Its link stops working.`)) void act(() => api.del(`/api/growth/pages/${p.id}`), 'Deleted.'); }}>🗑</button></>}
          </div></div>)}</div>}
    </>}</Async>
  </div>;
}

type Page = { id: string; title: string; slug: string; description: string | null; image_url: string | null; accent: string | null; blocks: Block[]; status: string; url: string; views: number; stats: { families: number; bookings: number; enrolled: number }; days: { day: string; views: number }[] };

export function LandingEditor() {
  const { id = '' } = useParams(); const { can } = useAuth(); const edit = can('crm:manage'); const toast = useToast(); const { brand } = useBrand();
  const q = useFetch(() => api.get(`/api/growth/pages/${id}`).then((r) => r.data as Page), [id]);
  const [p, setP] = useState<Page | null>(null); const [dirty, setDirty] = useState(false); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [add, setAdd] = useState<Block['type']>('text');
  useEffect(() => { if (q.data) { setP(q.data); setDirty(false); } }, [q.data]);
  if (!p) return <div className="rkf-admin"><Async q={q}>{() => null}</Async></div>;
  const set = (x: Partial<Page>) => { setP({ ...p, ...x }); setDirty(true); };
  const setB = (k: number, x: Partial<Block>) => set({ blocks: p.blocks.map((b, j) => (j === k ? ({ ...b, ...x } as Block) : b)) });
  const move = (k: number, d: number) => { const b = [...p.blocks]; const t = k + d; if (t < 0 || t >= b.length) return; [b[k], b[t]] = [b[t]!, b[k]!]; set({ blocks: b }); };
  const save = async () => {
    setBusy(true); setErr('');
    try { await api.put(`/api/growth/pages/${p.id}`, { title: p.title, slug: p.slug, description: p.description, image_url: p.image_url || null, accent: p.accent || null, blocks: p.blocks }); toast('Saved.'); setDirty(false); q.reload(); return true; }
    catch (e) { setErr(friendly(e)); return false; } finally { setBusy(false); }
  };
  const status = async (s: string) => { if (dirty && !(await save())) return; setErr(''); try { await api.put(`/api/growth/pages/${p.id}/status`, { status: s }); toast(s === 'published' ? 'Live! Share the link.' : 'Taken down: the link shows "not available".'); q.reload(); } catch (e) { setErr(friendly(e)); } };
  const accent = p.accent || '#6c5ce7';
  const live = p.status === 'published';
  return <div className="rkf-admin">
    <div className="rk-toolbar" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
      <div><Link to="/growth/pages" className="rk-hint">← Landing pages</Link><h1 className="rk-display" style={{ margin: 0, fontSize: 24 }}>{p.title} <span className={`rk-chip ${live ? 'ok' : 'grey'}`}>{live ? '● Live' : 'Draft'}</span></h1></div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {live && <button className="rk-btn ghost sm" onClick={() => void navigator.clipboard?.writeText(p.url).then(() => toast('Link copied.'))}>🔗 Copy link</button>}
        {live && <a className="rk-btn ghost sm" href={`${p.url}?preview=1`} target="_blank" rel="noreferrer">↗ View</a>}
        {edit && <button className="rk-btn ghost sm" disabled={busy || !dirty} onClick={() => void save()}>💾 Save</button>}
        {edit && <button className="rk-btn primary sm" disabled={busy} onClick={() => void status(live ? 'draft' : 'published')}>{live ? '⏸ Take down' : '🚀 Publish'}</button>}
      </div></div>
    {err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
    <div className="rk-chips" style={{ marginBottom: 12 }}><span className="rk-chip grey">👀 {p.views} views</span><span className="rk-chip grey">👪 {p.stats.families} families</span><span className="rk-chip ok">📅 {p.stats.bookings} booked</span><span className="rk-chip ok">🎒 {p.stats.enrolled} joined</span>
      {p.days.length > 0 && <span className="rk-chip grey">Last 30 days: {p.days.reduce((a, d) => a + d.views, 0)} views</span>}</div>
    <div className="rk-lp-edit">
      <div>
        <div className="rk-card" style={{ marginBottom: 12, display: 'grid', gap: 8 }}>
          <b>Page details</b>
          <label className="rk-field"><span>Title (also the WhatsApp preview title)</span><input className="rk-input" value={p.title} disabled={!edit} onChange={(e) => set({ title: e.target.value })} /></label>
          <label className="rk-field"><span>Link name</span><input className="rk-input" value={p.slug} disabled={!edit} onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} /></label>
          <span className="rk-hint" style={{ wordBreak: 'break-all' }}>{p.url.replace(/[^/]+$/, p.slug)}</span>
          <label className="rk-field"><span>Short description (shown when the link is shared)</span><textarea className="rk-input" rows={2} value={p.description ?? ''} disabled={!edit} onChange={(e) => set({ description: e.target.value })} /></label>
          <div className="rk-lp-two">
            <label className="rk-field"><span>Share image (https link, optional)</span><input className="rk-input" value={p.image_url ?? ''} disabled={!edit} placeholder="https://…" onChange={(e) => set({ image_url: e.target.value })} /></label>
            <label className="rk-field"><span>Colour</span><input className="rk-input" type="color" value={accent} disabled={!edit} onChange={(e) => set({ accent: e.target.value })} style={{ height: 42, padding: 4 }} /></label>
          </div>
        </div>
        {p.blocks.map((b, k) => <BlockEditor key={b.id} b={b} edit={edit} set={(x) => setB(k, x)} up={k > 0 ? () => move(k, -1) : undefined} down={k < p.blocks.length - 1 ? () => move(k, 1) : undefined}
          remove={p.blocks.length > 1 ? () => set({ blocks: p.blocks.filter((_, j) => j !== k) }) : undefined} />)}
        {edit && <div className="rk-card" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select className="rk-input" style={{ width: 'auto', flex: '1 1 180px' }} value={add} onChange={(e) => setAdd(e.target.value as Block['type'])}>{TYPES.map(([t, i, l]) => <option key={t} value={t}>{i} {l}</option>)}</select>
          <button className="rk-btn ghost sm" disabled={p.blocks.length >= 30} onClick={() => set({ blocks: [...p.blocks, fresh(add)] })}>+ Add block</button></div>}
      </div>
      <div className="rk-lp-preview"><LandingView preview p={{ title: p.title, accent, slug: p.slug, blocks: p.blocks, org: { name: brand.app_name || brand.name || 'Your school', slug: '', logo_url: brand.logo_url || null }, links: { book: '#', whatsapp: brand.support_phone ? '#' : null }, enquiry: { endpoint: '', source: 'landing', campaign: p.slug }, sessions: null }} /></div>
    </div>
  </div>;
}

function BlockEditor({ b, edit, set, up, down, remove }: { b: Block; edit: boolean; set: (x: Partial<Block>) => void; up?: () => void; down?: () => void; remove?: () => void }) {
  const t = TYPES.find(([k]) => k === b.type)!;
  const inp = (label: string, v: string | null | undefined, on: (s: string) => void, area = false, ph = '') => <label className="rk-field"><span>{label}</span>{area
    ? <textarea className="rk-input" rows={3} value={v ?? ''} disabled={!edit} placeholder={ph} onChange={(e) => on(e.target.value)} />
    : <input className="rk-input" value={v ?? ''} disabled={!edit} placeholder={ph} onChange={(e) => on(e.target.value)} />}</label>;
  const cta = (v: Cta, on: (c: Cta) => void) => <label className="rk-field"><span>Button goes to</span><select className="rk-input" value={v} disabled={!edit} onChange={(e) => on(e.target.value as Cta)}>{CTA_LABEL.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>;
  const items = <T,>(list: T[], max: number, blank: T, row: (x: T, upd: (y: Partial<T>) => void) => ReactNode) => <>
    {list.map((x, i) => <div key={i} className="item">{row(x, (y) => set({ items: list.map((z, j) => (j === i ? { ...z, ...y } : z)) } as any))}
      {edit && list.length > 1 && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => set({ items: list.filter((_, j) => j !== i) } as any)}>Remove</button>}</div>)}
    {edit && list.length < max && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => set({ items: [...list, blank] } as any)}>+ Add</button>}</>;
  return <div className="rk-lp-block">
    <div className="hd"><b>{t[1]} {t[2]}</b>{edit && <div style={{ display: 'flex', gap: 4 }}>
      <button className="rk-btn ghost xs" disabled={!up} onClick={up} aria-label="Move up">↑</button><button className="rk-btn ghost xs" disabled={!down} onClick={down} aria-label="Move down">↓</button>
      <button className="rk-btn ghost xs" disabled={!remove} onClick={remove} aria-label="Delete block">🗑</button></div>}</div>
    {b.type === 'hero' && <>{inp('Headline', b.headline, (v) => set({ headline: v }))}{inp('Sub-heading', b.sub, (v) => set({ sub: v }), true)}{inp('Picture (https link, optional: Kiko otherwise)', b.image_url, (v) => set({ image_url: v }), false, 'https://…')}
      <div className="rk-lp-two">{inp('Button text', b.cta_label, (v) => set({ cta_label: v }))}{cta(b.cta, (c) => set({ cta: c }))}</div></>}
    {b.type === 'text' && <>{inp('Heading (optional)', b.heading, (v) => set({ heading: v }))}{inp('Text', b.body, (v) => set({ body: v }), true)}</>}
    {b.type === 'features' && <>{inp('Heading (optional)', b.heading, (v) => set({ heading: v }))}{items(b.items, 6, { icon: '⭐', title: 'Title', text: '' }, (x, u) => <>
      <div className="rk-lp-two"><input className="rk-input" value={x.icon} disabled={!edit} aria-label="Emoji" onChange={(e) => u({ icon: e.target.value })} /><input className="rk-input" value={x.title} disabled={!edit} aria-label="Title" onChange={(e) => u({ title: e.target.value })} /></div>
      <input className="rk-input" value={x.text} disabled={!edit} placeholder="One line about it" onChange={(e) => u({ text: e.target.value })} /></>)}</>}
    {b.type === 'image' && <>{inp('Picture (https link)', b.url, (v) => set({ url: v }), false, 'https://…')}{inp('Caption (optional)', b.caption, (v) => set({ caption: v }))}</>}
    {b.type === 'video' && inp('YouTube link', b.url, (v) => set({ url: v }), false, 'https://youtu.be/…')}
    {b.type === 'testimonials' && <>{inp('Heading (optional)', b.heading, (v) => set({ heading: v }))}{items(b.items, 6, { quote: '', name: '' }, (x, u) => <>
      <textarea className="rk-input" rows={2} value={x.quote} disabled={!edit} placeholder="What the parent said" onChange={(e) => u({ quote: e.target.value })} /><input className="rk-input" value={x.name} disabled={!edit} placeholder="Name, e.g. Priya, parent of a Grade 5 student" onChange={(e) => u({ name: e.target.value })} /></>)}</>}
    {b.type === 'faq' && <>{inp('Heading (optional)', b.heading, (v) => set({ heading: v }))}{items(b.items, 10, { q: '', a: '' }, (x, u) => <>
      <input className="rk-input" value={x.q} disabled={!edit} placeholder="Question" onChange={(e) => u({ q: e.target.value })} /><textarea className="rk-input" rows={2} value={x.a} disabled={!edit} placeholder="Answer" onChange={(e) => u({ a: e.target.value })} /></>)}</>}
    {b.type === 'sessions' && <>{inp('Heading (optional)', b.heading, (v) => set({ heading: v }))}<label className="rk-field"><span>Show</span><select className="rk-input" value={b.kind} disabled={!edit} onChange={(e) => set({ kind: e.target.value as any })}><option value="all">Workshops and camps</option><option value="demo">Workshops / demo classes only</option><option value="camp">Holiday camps only</option></select></label>
      <p className="rk-hint" style={{ margin: 0 }}>Lists the open sessions from Demo classes for the next 60 days, with seats left and a Book button.</p></>}
    {b.type === 'enquiry' && <>{inp('Heading (optional)', b.heading, (v) => set({ heading: v }))}{inp('Button text', b.button, (v) => set({ button: v }))}<p className="rk-hint" style={{ margin: 0 }}>Saves an enquiry in Leads, tagged with this page, and alerts the team like the booking page does.</p></>}
    {b.type === 'cta' && <><div className="rk-lp-two">{inp('Heading', b.heading, (v) => set({ heading: v }))}{inp('Button text', b.label, (v) => set({ label: v }))}</div>{cta(b.cta, (c) => set({ cta: c }))}</>}
  </div>;
}
