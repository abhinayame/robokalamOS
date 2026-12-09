import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useFetch } from '../components/ui';
import '../landing.css';
import { KIKO, rupee } from './demoStyle';

/** Phase 35: the parent home, opened from a signed link (no password). */
const ST: Record<string, [string, string]> = { present: ['✅', 'Present'], late: ['🕒', 'Late'], absent: ['❌', 'Absent'], excused: ['📝', 'On leave'] };
const dmy = (v: string) => new Date(String(v).slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const LEAVE: Record<string, string> = { pending: '⏳ Waiting', approved: '✅ Approved', declined: '✖ Not approved', withdrawn: '↩ Withdrawn' };

export default function ParentHome() {
  const { token = '' } = useParams(); const base = `/api/public/home/${encodeURIComponent(token)}`;
  const q = useFetch(() => api.get(base).then((r) => r.data as any), [token]);
  const [tab, setTab] = useState(0); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { document.title = 'Family page'; }, []);
  if (q.error) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}><img src={KIKO} alt="" style={{ width: 120 }} /><h1>This link does not work</h1><p>{friendly(q.error)}</p></div>;
  if (!q.data) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}>Loading…</div>;
  const d = q.data; const k = d.children[Math.min(tab, d.children.length - 1)];
  const tz = d.org.timezone;
  const when = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
  const act = async (fn: () => Promise<unknown>, done: string) => { setErr(''); setMsg(''); try { await fn(); setMsg(done); q.reload(); } catch (e) { setErr(friendly(e)); } };
  return <div className="rkl rkl-home">
    <header className="rkl-top">{d.org.logo_url ? <img src={d.org.logo_url} alt={d.org.name} /> : <b>{d.org.name}</b>}{d.org.whatsapp && <a className="rkl-btn sm wa" href={d.org.whatsapp} target="_blank" rel="noreferrer noopener">💬 Message us</a>}</header>
    <div className="rkl-wrap" style={{ paddingBottom: 40 }}>
      <h1 className="rkl-h1">Hi {d.parent.first_name} 👋</h1>
      {!d.children.length ? <div className="rkl-card">No children are linked to this page. Please message the centre.</div> : <>
        {d.children.length > 1 && <div className="rkl-tabs">{d.children.map((c: any, i: number) => <button key={c.id} className={i === tab ? 'on' : ''} onClick={() => { setTab(i); setMsg(''); setErr(''); }}>{c.first_name}</button>)}</div>}
        {msg && <div className="rkl-ok" role="status" style={{ marginBottom: 12 }}>{msg}</div>}
        {err && <div className="rkl-err" role="alert" style={{ marginBottom: 12 }}>{err}</div>}
        <div className="rkl-grid rkl-home-grid">
          <section className="rkl-card"><h3>📅 Coming up</h3>
            {!k.next_classes.length ? <p className="rkl-muted">No classes scheduled yet.</p> : <ul className="rkl-list">{k.next_classes.map((c: any, i: number) => <li key={i}><b>{when(c.starts_at)}</b><span>{c.title}{c.makeup ? ' · 🔁 make-up' : ''}</span>
              {c.join_url && <a href={c.join_url} target="_blank" rel="noreferrer noopener">Join online</a>}
              {c.makeup && <button className="rkl-link" onClick={() => { if (confirm('Cancel this make-up class?')) void act(() => api.del(`${base}/makeup/${c.makeup_id}`), 'Make-up cancelled.'); }}>Cancel</button>}</li>)}</ul>}
          </section>
          <section className="rkl-card"><h3>✅ Attendance</h3>
            <p className="rkl-big">{k.attendance.total ? `${k.attendance.present} of ${k.attendance.total}` : '—'}<small> classes in the last 30 days</small></p>
            <ul className="rkl-list">{k.attendance.recent.map((a: any, i: number) => <li key={i}><span>{ST[a.status]?.[0]} {when(a.starts_at)}</span><span className="rkl-muted">{ST[a.status]?.[1]}</span></li>)}</ul>
          </section>
          {k.class_log?.length > 0 && <section className="rkl-card"><h3>📘 What was taught</h3>
            <ul className="rkl-list rkl-classlog">{k.class_log.map((c: any) => <li key={c.session_id}><div><b>{when(c.starts_at)}</b>{c.was_there === false && <span className="rkl-bad"> · missed</span>}
              {c.topics.length > 0 && <div>{c.topics.join(' · ')}</div>}{c.summary && <div className="rkl-muted">{c.summary}</div>}</div>
              {c.has_photo && <a href={`${base}/class-photo/${c.session_id}`} target="_blank" rel="noreferrer noopener"><img src={`${base}/class-photo/${c.session_id}`} alt="From the class" loading="lazy" /></a>}</li>)}</ul>
          </section>}
          <section className="rkl-card"><h3>💰 Fees</h3>
            {!k.fees.total ? <p>✅ Nothing due right now.</p> : <>
              <p className="rkl-big">{rupee(k.fees.total)}<small> due{k.fees.overdue ? ` · ${rupee(k.fees.overdue)} overdue` : ''}</small></p>
              <ul className="rkl-list">{k.fees.items.map((f: any, i: number) => <li key={i}><span>{f.label}</span><span className={f.overdue ? 'rkl-bad' : 'rkl-muted'}>{rupee(f.amount)} · {new Date(f.due_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span></li>)}</ul>
              {d.online_payments && <button className="rkl-btn sm" onClick={() => void act(async () => { const r = await api.post(`${base}/pay`, { learner_id: k.id }); window.location.assign(r.data.url); }, 'Opening the payment page…')}>Pay online</button>}</>}
          </section>
          <section className="rkl-card"><h3>✨ From the trainer</h3>
            {k.highlight ? <><p style={{ whiteSpace: 'pre-line' }}>{k.highlight.note}</p><a className="rkl-link" href={k.highlight.url}>See the photo →</a></> : <p className="rkl-muted">The weekly note will show here.</p>}
            <h3 style={{ marginTop: 16 }}>📄 Report cards</h3>
            <ul className="rkl-list">{k.reports.map((r: any) => <li key={r.month}><span>{r.label}</span><a href={r.url} target="_blank" rel="noreferrer">Open PDF</a></li>)}</ul>
          </section>
          <Makeup k={k} base={base} when={when} act={act} />
          <Leave k={k} base={base} act={act} auto={d.leave_auto_approve} />
          <section className="rkl-card"><h3>🌟 Showcase</h3>
            <p>Let us show {k.first_name}'s best projects (first name only) on our <a href={d.org.showcase_url} target="_blank" rel="noreferrer">showcase page</a>. You can change this any time.</p>
            <label className="rkl-check"><input type="checkbox" checked={k.showcase.consent} onChange={(e) => void act(() => api.put(`${base}/showcase`, { learner_id: k.id, consent: e.target.checked }), e.target.checked ? 'Thank you! Our team picks the projects to show.' : 'Removed from the showcase.')} /> Yes, {k.first_name}'s projects may be shown</label>
            {k.showcase.featured > 0 && <p className="rkl-muted">{k.showcase.featured} project{k.showcase.featured === 1 ? ' is' : 's are'} on the showcase now.</p>}
          </section>
        </div></>}
    </div>
    <footer className="rkl-foot">This page is just for your family. Please do not share the link.</footer>
  </div>;
}

function Makeup({ k, base, when, act }: { k: any; base: string; when: (s: string) => string; act: (fn: () => Promise<unknown>, m: string) => Promise<void> }) {
  const [missed, setMissed] = useState<string | null>(null); const [opts, setOpts] = useState<any[] | null>(null);
  useEffect(() => { setMissed(null); setOpts(null); }, [k.id]);
  const pick = async (id: string) => { setMissed(id); setOpts(null); try { setOpts((await api.get(`${base}/makeup/${k.id}/${id}`)).data); } catch { setOpts([]); } };
  if (!k.makeup.enabled) return null;
  return <section className="rkl-card"><h3>🔁 Make-up classes</h3>
    {!k.makeup.missed.length ? <p className="rkl-muted">No missed classes to make up in the last weeks.</p> : <>
      <p className="rkl-muted">{k.makeup.left_this_month} make-up{k.makeup.left_this_month === 1 ? '' : 's'} left this month. Pick a missed class, then a time in another batch.</p>
      <ul className="rkl-list">{k.makeup.missed.map((m: any) => <li key={m.session_id}><span>{when(m.starts_at)} · {m.status === 'excused' ? 'on leave' : 'missed'}</span>
        <button className="rkl-link" disabled={!k.makeup.left_this_month} onClick={() => void pick(m.session_id)}>{missed === m.session_id ? 'Choosing…' : 'Make it up'}</button></li>)}</ul>
      {missed && (opts === null ? <p className="rkl-muted">Finding open seats…</p> : !opts.length ? <p className="rkl-muted">No open seats in the next 3 weeks. Please message the centre.</p>
        : <div className="rkl-opts">{opts.map((o) => <button key={o.id} className="rkl-opt" onClick={() => void act(() => api.post(`${base}/makeup`, { learner_id: k.id, missed_session_id: missed, session_id: o.id }), `Booked: ${when(o.starts_at)} with ${o.batch}.`)}>
          <b>{when(o.starts_at)}</b><span>{o.batch}{o.online ? ' · online' : ''}{o.seats_left !== null ? ` · ${o.seats_left} seat${o.seats_left === 1 ? '' : 's'}` : ''}</span></button>)}</div>)}
    </>}
  </section>;
}

function Leave({ k, base, act, auto }: { k: any; base: string; act: (fn: () => Promise<unknown>, m: string) => Promise<void>; auto: boolean }) {
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ from_date: today, to_date: today, reason: '' });
  return <section className="rkl-card"><h3>🗓️ Leave</h3>
    <form className="rkl-form" style={{ maxWidth: 'none' }} onSubmit={(e) => { e.preventDefault(); void act(() => api.post(`${base}/leave`, { learner_id: k.id, ...f, reason: f.reason || null }), auto ? 'Leave noted. The classes are marked as leave.' : 'Leave request sent. You will see the answer here.'); }}>
      <div className="row"><label>From<input type="date" value={f.from_date} onChange={(e) => setF({ ...f, from_date: e.target.value, to_date: e.target.value > f.to_date ? e.target.value : f.to_date })} /></label>
        <label>To<input type="date" value={f.to_date} min={f.from_date} onChange={(e) => setF({ ...f, to_date: e.target.value })} /></label></div>
      <input placeholder="Reason (optional)" value={f.reason} maxLength={300} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      <button className="rkl-btn sm">Ask for leave</button>
    </form>
    {k.leaves.length > 0 && <ul className="rkl-list" style={{ marginTop: 10 }}>{k.leaves.map((l: any) => <li key={l.id}><span>{dmy(l.from_date)}{String(l.to_date) !== String(l.from_date) ? ` → ${dmy(l.to_date)}` : ''}</span>
      <span className="rkl-muted">{LEAVE[l.status]}{l.status === 'pending' && <> · <button className="rkl-link" onClick={() => void act(() => api.del(`${base}/leave/${l.id}`), 'Leave withdrawn.')}>Withdraw</button></>}</span></li>)}</ul>}
  </section>;
}

/** Phase 35: the school's public showcase of featured projects. */
export function ShowcasePage() {
  const { org = '' } = useParams();
  const q = useFetch(() => api.get(`/api/public/showcase/${encodeURIComponent(org)}`).then((r) => r.data as any), [org]);
  useEffect(() => { if (q.data) document.title = `${q.data.org.name} · Showcase`; }, [q.data]);
  if (q.error) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}><h1>Showcase not found</h1></div>;
  if (!q.data) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}>Loading…</div>;
  const d = q.data;
  return <div className="rkl">
    <header className="rkl-top">{d.org.logo_url ? <img src={d.org.logo_url} alt={d.org.name} /> : <b>{d.org.name}</b>}<a className="rkl-btn sm" href={d.org.book_url}>Book a workshop</a></header>
    <section className="rkl-hero"><div className="rkl-wrap" style={{ gridTemplateColumns: '1fr' }}><div><h1>What our young makers built 🤖</h1><p>Robots, games and inventions by the children of {d.org.name}.</p></div></div></section>
    <section className="rkl-sec"><div className="rkl-wrap">
      {!d.items.length ? <div className="rkl-empty"><img src={KIKO} alt="" style={{ width: 120 }} /><p>New projects are coming soon.</p></div>
        : <div className="rkl-grid rkl-proj-grid">{d.items.map((i: any) => <article key={i.id} className="rkl-card rkl-project">
          {i.youtube_id ? <div className="rkl-video"><iframe src={`https://www.youtube-nocookie.com/embed/${i.youtube_id}`} title={i.title} allowFullScreen loading="lazy" /></div>
            : i.photo_url ? <img src={i.photo_url} alt={i.title} loading="lazy" /> : null}
          <h3>{i.title}</h3><p className="rkl-muted">by {i.child}{i.batch ? ` · ${i.batch}` : ''}</p>{i.description && <p>{i.description}</p>}</article>)}</div>}
    </div></section>
    <footer className="rkl-foot">© {d.org.name}</footer>
  </div>;
}
