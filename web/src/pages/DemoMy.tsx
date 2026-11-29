import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, useFetch } from '../components/ui';
import { KIKO, dayParts, rupee } from './demoStyle';

/** A trainer's own demo sessions for the next two weeks: who is coming, and one tap into workshop-day mode. */
export default function DemoMy() {
  const { can } = useAuth(); const staff = can('crm:read');
  const [all, setAll] = useState(false);
  const q = useFetch(() => api.get(`/api/demo/host/sessions${all ? '?all=1' : ''}`).then((r) => r.data), [all]);
  const d: any = q.data;
  const groups: [string, any[]][] = [];
  for (const s of d?.sessions ?? []) {
    const k = new Intl.DateTimeFormat('en-CA', { timeZone: d.timezone }).format(new Date(s.starts_at));
    const g = groups.find(([x]) => x === k); if (g) g[1].push(s); else groups.push([k, [s]]);
  }
  const booked = (d?.sessions ?? []).filter((s: any) => s.booked + s.paying > 0);
  const now = Date.now();
  return (
    <div className="rkf-admin rk-run" style={{ maxWidth: 820 }}>
      <section className="rk-hq" style={{ padding: 22 }}>
        <span className="tag">👩‍🏫 Trainer desk</span>
        <h1 style={{ fontSize: 28 }}><img src={KIKO} alt="" style={{ width: 46 }} /> My demo sessions</h1>
        <p className="lead">{booked.length ? `${booked.length} session${booked.length === 1 ? '' : 's'} with children booked in the next two weeks.` : 'No children booked yet in the next two weeks.'} You get an e-mail the evening before, and booked sessions appear in your calendar.</p>
        <div className="rk-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <Link className="rk-btn sun sm" to="/demo/hours">🗓️ My demo hours</Link>
          <Link className="rk-btn glass sm" to="/account">📅 Add to my calendar</Link>
          {staff && <button className="rk-btn glass sm" onClick={() => setAll(!all)}>{all ? 'Only mine' : 'All trainers'}</button>}
        </div>
      </section>
      <Async q={q}>{() => !groups.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No demo sessions in the next two weeks. Add your demo hours and they will appear here.</div></div> : (
        <div className="rk-stack">{groups.map(([day, list]) => { const p = dayParts(list[0].starts_at); const withKids = list.filter((s) => s.booked + s.paying > 0);
          if (!withKids.length) return <div key={day} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 14px', borderRadius: 16, background: '#fff', border: '1px dashed var(--rk-line)', color: 'var(--rk-muted)', fontSize: 13.5, flexWrap: 'wrap' }}><b style={{ color: 'var(--rk-ink)', fontFamily: 'var(--rk-display)' }}>{p.wk} {p.day} {p.mon}</b> {list.length} session{list.length === 1 ? '' : 's'} open ({list.map((s) => dayParts(s.starts_at).time).join(', ')}), nobody booked yet</div>;
          return (
          <section key={day} className="rk-card" style={{ padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
              <span className="rk-date" style={{ width: 54 }}><span>{p.wk}</span><b>{p.day}</b><span>{p.mon}</span></span>
              <div><b className="rk-display" style={{ fontSize: 18 }}>{withKids.length ? `${withKids.reduce((n, s) => n + s.booked + s.paying, 0)} children` : 'Nobody booked yet'}</b><div style={{ color: 'var(--rk-muted)', fontSize: 13 }}>{list.length} session{list.length === 1 ? '' : 's'} open{withKids.length ? ` · ${withKids.length} with bookings` : ''}</div></div>
            </div>
            <ul className="rk-list">{withKids.map((s) => { const live = new Date(s.starts_at).getTime() - now < 3 * 3600_000 && new Date(s.ends_at).getTime() > now - 3 * 3600_000; const kids = s.booked + s.paying; return (
              <li key={s.id} style={{ opacity: kids ? 1 : .6 }}>
                <div style={{ minWidth: 0 }}><b className="rk-display" style={{ fontSize: 16 }}>{dayParts(s.starts_at).time}</b> <span style={{ fontWeight: 700 }}>· {s.title}</span>{all && s.host_name && <span className="rk-chip" style={{ marginLeft: 6 }}>{s.host_name}</span>}
                  <div style={{ color: 'var(--rk-muted)', fontSize: 13 }}>{s.online ? '💻 Online' : `📍 ${s.location || 'At the centre'}`} · {s.price > 0 ? rupee(s.price) : 'Free'} · {kids}/{s.capacity} seats{s.paying ? ` (${s.paying} paying now)` : ''}</div>
                  {s.children.length > 0 && <div className="rk-chips">{s.children.map((c: any, i: number) => <span key={i} className={`rk-chip ${c.status === 'attended' ? 'ok' : c.status === 'no_show' ? 'warn' : ''}`}>{c.first_name}{c.grade ? ` · Gr ${c.grade}` : ''}{c.status === 'pending_payment' ? ' · paying' : ''}</span>)}</div>}
                </div>
                {kids > 0 && <Link className={`rk-btn ${live ? 'primary' : 'ghost'} xs`} to={`/demo/run/${s.id}`}>{live ? '🎬 Run now' : '🎬 Open'}</Link>}
              </li>); })}</ul>
            {list.length > withKids.length && <p style={{ margin: '6px 0 0', color: 'var(--rk-muted)', fontSize: 12.5 }}>Also open, nobody booked yet: {list.filter((s) => !(s.booked + s.paying)).map((s) => dayParts(s.starts_at).time).join(', ')}</p>}
          </section>); })}</div>)}</Async>
    </div>
  );
}
