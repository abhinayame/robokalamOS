import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useFetch } from '../components/ui';
import '../events.css';

/**
 * Phase 45: the public page families use to register a team for a competition or event (no sign-in). Paid events send the family to
 * Razorpay; the place is held for 30 minutes and confirmed only when Razorpay reports the payment.
 */
const KIND: Record<string, string> = { competition: 'Competition', event: 'Event', workshop: 'Workshop', exhibition: 'Exhibition' };
const when = (s: string, e?: string | null) => {
  const a = new Date(s); const day = a.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const t = (d: Date) => d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${t(a)}${e ? ` to ${t(new Date(e))}` : ''}`;
};
const rupee = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export default function EventPublic() {
  const { org = '', slug } = useParams();
  return slug ? <EventPage org={org} slug={slug} /> : <EventIndex org={org} />;
}

function Shell({ name, color, children }: { name?: string; color?: string | null; children: React.ReactNode }) {
  return <div className="evp" style={color && /^#[0-9a-f]{6}$/i.test(color) ? { ['--ev-brand' as any]: color } : undefined}>
    <header className="evp-top"><span className="evp-org">{name ?? ''}</span></header>
    <main className="evp-main">{children}</main>
    <footer className="evp-foot">Registrations are handled by {name ?? 'the academy'}. Payments are processed securely by Razorpay.</footer>
  </div>;
}

function EventIndex({ org }: { org: string }) {
  const q = useFetch(() => api.get(`/api/public/events/${encodeURIComponent(org)}`).then((r) => r.data), [org]);
  if (q.error) return <Shell><div className="evp-card"><h1>Events not found</h1><p>Please check the link.</p></div></Shell>;
  if (!q.data) return <Shell><div className="evp-card evp-loading">Loading…</div></Shell>;
  const d = q.data;
  return <Shell name={d.organization} color={d.brand_color}>
    <h1 className="evp-h1">Upcoming events</h1>
    {!d.events.length ? <div className="evp-card"><p>No events are open right now. Please check again soon.</p></div>
      : <div className="evp-list">{d.events.map((e: any) => <Link key={e.slug} to={`/events/${org}/${e.slug}`} className="evp-card evp-item">
          <span className="evp-kind">{KIND[e.kind] ?? e.kind}</span><b>{e.title}</b><span>{when(e.starts_at)}</span>
          <span className="evp-meta">{e.fee > 0 ? `${rupee(e.fee)} per team` : 'Free'}{e.places_left != null ? ` · ${e.places_left} places left` : ''}{e.open ? '' : ' · Registration closed'}</span></Link>)}</div>}
  </Shell>;
}

function EventPage({ org, slug }: { org: string; slug: string }) {
  const q = useFetch(() => api.get(`/api/public/events/${encodeURIComponent(org)}/${encodeURIComponent(slug)}`).then((r) => r.data), [org, slug]);
  const [f, setF] = useState({ team_name: '', parent_name: '', mobile: '', email: '', website: '' });
  const [kids, setKids] = useState<{ name: string; grade: string }[]>([{ name: '', grade: '' }]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState<any>(null);
  if (q.error) return <Shell><div className="evp-card"><h1>Event not found</h1><p>This event may have ended or the link is not right.</p></div></Shell>;
  if (!q.data) return <Shell><div className="evp-card evp-loading">Loading…</div></Shell>;
  const d = q.data; const e = d.event;
  const min = e.team_min; const max = e.team_max;
  const ready = f.team_name.trim().length >= 2 && f.parent_name.trim().length >= 2 && f.mobile.replace(/\D/g, '').length >= 10 && kids.length >= min && kids.every((k) => k.name.trim().length >= 2);
  const submit = async (ev: React.FormEvent) => { ev.preventDefault(); if (!ready) return; setBusy(true); setErr('');
    try {
      const r = await api.post(`/api/public/events/${encodeURIComponent(org)}/${encodeURIComponent(slug)}/register`, { ...f, email: f.email || null, members: kids.map((k) => ({ name: k.name.trim(), grade: k.grade === '' ? null : Number(k.grade) })) });
      if (r.data.pay_url) { window.location.href = r.data.pay_url; return; }
      setDone(r.data);
    } catch (x) { setErr(friendly(x)); } finally { setBusy(false); } };
  const wa = d.whatsapp_phone ? `https://wa.me/${String(d.whatsapp_phone).replace(/\D/g, '')}?text=${encodeURIComponent(`Hi, I have a question about ${e.title}.`)}` : null;
  return <Shell name={d.organization} color={d.brand_color}>
    <section className="evp-hero">
      <span className="evp-kind">{KIND[e.kind] ?? e.kind}</span>
      <h1 className="evp-h1">{e.title}</h1>
      <ul className="evp-facts">
        <li><span aria-hidden>📅</span>{when(e.starts_at, e.ends_at)}</li>
        {e.venue && <li><span aria-hidden>📍</span>{e.venue}</li>}
        <li><span aria-hidden>👥</span>{min === max ? `Teams of ${min}` : `Teams of ${min} to ${max}`}{e.grade_min != null || e.grade_max != null ? ` · Grades ${e.grade_min ?? 0}–${e.grade_max ?? 12}` : ''}</li>
        <li><span aria-hidden>🎟️</span>{e.fee > 0 ? `${rupee(e.fee)} per team` : 'Free'}{e.places_left != null ? ` · ${e.places_left} place${e.places_left === 1 ? '' : 's'} left` : ''}</li>
        {e.register_by && <li><span aria-hidden>⏳</span>Register by {new Date(e.register_by).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</li>}
      </ul>
      {e.description && <p className="evp-desc">{e.description}</p>}
    </section>
    {done ? <div className="evp-card evp-done"><h2>🎉 You are registered!</h2><p>Team <b>{f.team_name}</b> is registered for {e.title}. We will send the reporting time and what to bring a day before.</p></div>
      : !e.open ? <div className="evp-card"><h2>Registration is closed</h2><p>{e.places_left === 0 ? 'All places are taken.' : 'This event is no longer taking registrations.'}{wa && <> <a href={wa}>Message us on WhatsApp</a> if you have a question.</>}</p></div>
      : <form className="evp-card evp-form" onSubmit={submit} noValidate>
          <h2>Register a team</h2>
          {err && <div className="evp-err" role="alert">{err}</div>}
          <label>Team name<input value={f.team_name} onChange={(x) => setF({ ...f, team_name: x.target.value })} maxLength={120} required /></label>
          <fieldset><legend>Children in the team</legend>
            {kids.map((k, i) => <div key={i} className="evp-kid">
              <input aria-label={`Child ${i + 1} name`} placeholder={`Child ${i + 1} name`} value={k.name} onChange={(x) => setKids(kids.map((y, j) => j === i ? { ...y, name: x.target.value } : y))} />
              <select aria-label={`Child ${i + 1} grade`} value={k.grade} onChange={(x) => setKids(kids.map((y, j) => j === i ? { ...y, grade: x.target.value } : y))}><option value="">Grade</option>{Array.from({ length: 13 }, (_, g) => <option key={g} value={g}>{g === 0 ? 'KG' : `Grade ${g}`}</option>)}</select>
              {kids.length > Math.max(1, min) && <button type="button" className="evp-x" aria-label={`Remove child ${i + 1}`} onClick={() => setKids(kids.filter((_, j) => j !== i))}>×</button>}
            </div>)}
            {kids.length < max && <button type="button" className="evp-add" onClick={() => setKids([...kids, { name: '', grade: '' }])}>＋ Add a child</button>}
          </fieldset>
          <label>Parent's name<input value={f.parent_name} onChange={(x) => setF({ ...f, parent_name: x.target.value })} autoComplete="name" required /></label>
          <label>WhatsApp number<input type="tel" inputMode="tel" autoComplete="tel" value={f.mobile} onChange={(x) => setF({ ...f, mobile: x.target.value })} placeholder="98765 43210" required /></label>
          <label>E-mail (optional)<input type="email" autoComplete="email" value={f.email} onChange={(x) => setF({ ...f, email: x.target.value })} /></label>
          <input className="evp-hp" tabIndex={-1} autoComplete="off" aria-hidden value={f.website} onChange={(x) => setF({ ...f, website: x.target.value })} />
          <button className="evp-btn" disabled={busy || !ready} type="submit">{busy ? 'Please wait…' : e.fee > 0 ? `Continue to pay ${rupee(e.fee)}` : 'Register'}</button>
          {e.fee > 0 && <p className="evp-small">Your place is held for 30 minutes while you pay. It is confirmed once Razorpay confirms the payment.</p>}
          {wa && <p className="evp-small">Questions? <a href={wa}>Message us on WhatsApp</a>.</p>}
        </form>}
  </Shell>;
}
