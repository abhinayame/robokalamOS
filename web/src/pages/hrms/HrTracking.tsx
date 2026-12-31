import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { TileMap, type MapMarker } from '../../components/TileMap';
import { Async, Badge, Empty, Field, Modal, Tabs, useAction, useFetch, useToast } from '../../components/ui';
import { fmtDate, fmtDateTime, fmtMoney } from '../../format';
import { FilePick, HR_RED, HrBand, currentPosition, hm, openHrFile, takePhoto, thisMonth, todayYmd } from './HrSelf';

/** Phase 58: live tracking of field staff: live map, route by day with playback, travel report and allowance, visits, settings; and the employee's own page. */
const red = { background: HR_RED, borderColor: HR_RED };
const STATUS: Record<string, { label: string; color: string; tone: 'ok' | 'warn' | 'bad' | 'info' | '' }> = {
  moving: { label: 'Moving', color: '#16a34a', tone: 'ok' }, stopped: { label: 'Stopped', color: '#2563eb', tone: 'info' }, no_signal: { label: 'No signal', color: '#f59e0b', tone: 'warn' },
  gps_off: { label: 'Location off', color: '#dc2626', tone: 'bad' }, no_app: { label: 'App not linked', color: '#a855f7', tone: 'warn' }, off_duty: { label: 'Not checked in', color: '#94a3b8', tone: '' },
  wfh: { label: 'Working from home', color: '#64748b', tone: '' }, no_consent: { label: 'Not agreed yet', color: '#94a3b8', tone: 'warn' }, off: { label: 'Tracking off', color: '#cbd5e1', tone: '' },
};
const PURPOSE: Record<string, string> = { meeting: 'Meeting', demo: 'Demo', workshop: 'Workshop', class: 'Class', delivery: 'Delivery', collection: 'Payment collection', follow_up: 'Follow-up', other: 'Other' };
const time = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—');
const ago = (min: number | null | undefined) => (min == null ? '—' : min < 1 ? 'just now' : min < 60 ? `${min} min ago` : `${Math.floor(min / 60)}h ${min % 60}m ago`);
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]!.toUpperCase()).join('');
const csv = (url: string, name: string) => api.getFile(url, name);

// ================================================================== HR page
export function HrTracking() {
  const [sp, setSp] = useSearchParams(); const [tab, setTab] = useState<'live' | 'route' | 'report' | 'visits' | 'setup'>(sp.get('user') ? 'route' : 'live');
  const [routeUser, setRouteUser] = useState(sp.get('user') ?? ''); const [routeDate, setRouteDate] = useState(sp.get('date') ?? todayYmd());
  useEffect(() => { if (sp.get('user')) setSp({}, { replace: true }); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const openRoute = (uid: string, d = todayYmd()) => { setRouteUser(uid); setRouteDate(d); setTab('route'); };
  return <>
    <HrBand title="Live tracking" sub="Where field staff are while checked in at work, their route and distance, client visits and travel allowance. Only for staff you switch on, after they agree." />
    <Tabs tabs={[{ id: 'live', label: 'Live map' }, { id: 'route', label: 'Route by day' }, { id: 'report', label: 'Travel report' }, { id: 'visits', label: 'Visits' }, { id: 'setup', label: 'People & settings' }]} value={tab} onChange={setTab} />
    {tab === 'live' && <LiveMap onOpen={openRoute} />}
    {tab === 'route' && <RouteDay userId={routeUser} date={routeDate} onChange={(u, d) => { setRouteUser(u); setRouteDate(d); }} />}
    {tab === 'report' && <TravelReport onOpen={openRoute} />}
    {tab === 'visits' && <VisitsReport />}
    {tab === 'setup' && <Setup />}
  </>;
}

function LiveMap({ onOpen }: { onOpen: (uid: string) => void }) {
  const q = useFetch(() => api.get('/api/hr/tracking/live').then((r) => r.data), []); const [filter, setFilter] = useState('on_duty'); const [find, setFind] = useState('');
  useEffect(() => { const t = setInterval(() => q.reload(), 30_000); return () => clearInterval(t); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return <Async q={q}>{(d: any) => {
    const tracked = d.people.filter((p: any) => p.track_on);
    const counts = Object.fromEntries(Object.keys(STATUS).map((k) => [k, tracked.filter((p: any) => p.status === k).length]));
    const rows = tracked.filter((p: any) => (filter === 'all' || (filter === 'on_duty' ? ['moving', 'stopped', 'no_signal', 'gps_off', 'no_app'].includes(p.status) : p.status === filter))
      && (!find || `${p.full_name} ${p.employee_code} ${p.department ?? ''}`.toLowerCase().includes(find.toLowerCase())));
    const markers: MapMarker[] = rows.filter((p: any) => p.last).map((p: any) => ({ id: p.user_id, lat: p.last.lat, lng: p.last.lng, color: STATUS[p.status]?.color ?? '#64748b', label: initials(p.full_name), size: 30,
      pulse: p.status === 'moving', title: `${p.full_name}: ${STATUS[p.status]?.label}, ${ago(p.last.minutes_ago)}${p.last.battery != null ? `, battery ${p.last.battery}%` : ''}`, onClick: () => onOpen(p.user_id) }));
    if (!tracked.length) return <Empty icon="📍" title="Nobody is tracked yet">Open People & settings and switch tracking on for field staff. Each person then agrees on their phone and links the staff app.</Empty>;
    return <div className="stack">
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}>
        {['moving', 'stopped', 'no_signal', 'gps_off', 'no_app', 'off_duty'].map((k) => <button type="button" key={k} className={`drill${filter === k ? ' on' : ''}`} title={`Show only: ${STATUS[k]!.label}`} onClick={() => setFilter(filter === k ? 'on_duty' : k)}>
          <b style={{ color: STATUS[k]!.color }}>{counts[k]}</b><span>{STATUS[k]!.label}</span></button>)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(280px, 1fr)', gap: 16 }} className="track-grid">
        <div className="card" style={{ padding: 8 }}><TileMap markers={markers} height={520} fitKey={`${filter}${find}${rows.length}`} />
          <div className="muted small" style={{ padding: '6px 4px 0' }}>Updates every 30 seconds · the app records a point every {d.ping_seconds} s · “No signal” after {d.offline_after_min} min with nothing received. Tap a person to see their route.</div></div>
        <div className="card card-pad" style={{ maxHeight: 590, overflow: 'auto' }}>
          <div className="row gap-s" style={{ marginBottom: 8 }}><input className="input" placeholder="Search name, ID, department" value={find} onChange={(e) => setFind(e.target.value)} />
            <select className="input" style={{ width: 130 }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show"><option value="on_duty">On duty</option><option value="all">Everyone</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
          {rows.map((p: any) => <div key={p.user_id} onClick={() => onOpen(p.user_id)} style={{ cursor: 'pointer', padding: '8px 4px', borderBottom: '1px solid #f1f5f9' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}><b>{p.full_name}</b><Badge tone={STATUS[p.status]?.tone}>{STATUS[p.status]?.label}</Badge></div>
            <div className="muted small">{p.designation ?? ''}{p.department ? ` · ${p.department}` : ''}</div>
            <div className="small">{p.today.km} km today{p.checked_in ? ` · in at ${time(p.checked_in.check_in_at)}` : ''}{p.last ? ` · seen ${ago(p.last.minutes_ago)}` : ''}{p.last?.battery != null ? ` · 🔋 ${p.last.battery}%` : ''}{p.last?.mock ? ' · ⚠️ fake location' : ''}</div>
            {p.visit && <div className="small" style={{ color: HR_RED }}>At {p.visit.client_name} ({PURPOSE[p.visit.purpose] ?? p.visit.purpose}) since {time(p.visit.started_at)}</div>}
          </div>)}
          {!rows.length && <p className="muted">Nobody in this group.</p>}
        </div>
      </div>
    </div>;
  }}</Async>;
}

function RouteDay({ userId, date, onChange }: { userId: string; date: string; onChange: (u: string, d: string) => void }) {
  const people = useFetch(() => api.get('/api/hr/tracking/live').then((r) => r.data.people.filter((p: any) => p.track_on || p.today.points)), []);
  const q = useFetch(() => (userId ? api.get(`/api/hr/tracking/day/${userId}?date=${date}`).then((r) => r.data) : Promise.resolve(null)), [userId, date]);
  const [idx, setIdx] = useState<number | null>(null); const [playing, setPlaying] = useState(false); const { run } = useAction();
  useEffect(() => { setIdx(null); setPlaying(false); }, [userId, date]);
  useEffect(() => {
    if (!playing || !q.data) return; const n = q.data.path.length;
    const t = setInterval(() => setIdx((i) => { const nx = (i ?? -1) + 1; if (nx >= n) { setPlaying(false); return n - 1; } return nx; }), Math.max(40, 6000 / Math.max(n, 1)));
    return () => clearInterval(t);
  }, [playing, q.data]);
  return <div className="stack">
    <div className="card card-pad row wrap gap-s" style={{ alignItems: 'flex-end' }}>
      <Field label="Employee"><select className="input" value={userId} onChange={(e) => onChange(e.target.value, date)}><option value="">Choose…</option>{people.data?.map((p: any) => <option key={p.user_id} value={p.user_id}>{p.full_name}</option>)}</select></Field>
      <Field label="Day"><input className="input" type="date" max={todayYmd()} value={date} onChange={(e) => onChange(userId, e.target.value)} /></Field>
      <button className="btn sm" onClick={() => onChange(userId, new Date(new Date(`${date}T12:00:00`).getTime() - 86400_000).toISOString().slice(0, 10))}>← Day before</button>
      {date < todayYmd() && <button className="btn sm" onClick={() => onChange(userId, new Date(new Date(`${date}T12:00:00`).getTime() + 86400_000).toISOString().slice(0, 10))}>Day after →</button>}
    </div>
    {!userId ? <Empty icon="🗺️" title="Choose an employee" /> : <Async q={q}>{(d: any) => {
      const path = d.path.filter((p: any) => !p.mock); const cur = idx != null ? d.path[idx] : null;
      const markers: MapMarker[] = [
        ...(path[0] ? [{ id: 'start', lat: path[0].lat, lng: path[0].lng, color: '#16a34a', label: 'S', title: `Start ${time(path[0].at)}` }] : []),
        ...(path.length > 1 ? [{ id: 'end', lat: path.at(-1).lat, lng: path.at(-1).lng, color: '#111827', label: 'E', title: `Last point ${time(path.at(-1).at)}` }] : []),
        ...d.stops.map((s: any, i: number) => ({ id: `s${i}`, lat: s.lat, lng: s.lng, color: '#2563eb', label: String(i + 1), size: 22, title: `Stop ${i + 1}: ${time(s.from)}–${time(s.to)} (${s.minutes} min)` })),
        ...d.visits.filter((v: any) => v.lat != null).map((v: any) => ({ id: `v${v.id}`, lat: v.lat, lng: v.lng, color: HR_RED, label: 'V', size: 24, title: `Visit: ${v.client_name} at ${time(v.started_at)}` })),
        ...d.path.filter((p: any) => p.mock).map((p: any, i: number) => ({ id: `m${i}`, lat: p.lat, lng: p.lng, color: '#f59e0b', label: '!', size: 18, title: `Fake location reported at ${time(p.at)}` })),
        ...(cur ? [{ id: 'cur', lat: cur.lat, lng: cur.lng, color: '#7c3aed', label: '●', size: 20, pulse: true, title: time(cur.at) }] : []),
      ];
      const timeline = [
        ...d.sessions.flatMap((s: any) => [{ at: s.check_in_at, icon: '🟢', text: `Checked in${s.kind === 'wfh' ? ' (home)' : s.location_name ? ` at ${s.location_name}` : ''}`, selfie: s.selfie_file_id }, ...(s.check_out_at ? [{ at: s.check_out_at, icon: '🔴', text: `Checked out after ${hm(s.minutes ?? 0)}` }] : [])]),
        ...d.stops.map((s: any, i: number) => ({ at: s.from, icon: '🅿️', text: `Stop ${i + 1}: ${s.minutes} min (till ${time(s.to)})` })),
        ...d.visits.map((v: any) => ({ at: v.started_at, icon: '🤝', text: `Visit: ${v.client_name} (${PURPOSE[v.purpose] ?? v.purpose})${v.minutes != null ? `, ${v.minutes} min` : ', still there'}${v.location_name ? ` · at ${v.location_name}` : ''}${v.outcome ? ` · ${v.outcome}` : ''}`, photo: v.photo_file_id })),
        ...d.events.map((e: any) => ({ at: e.at, icon: ['gps_off', 'permission_off', 'mock', 'no_signal', 'app_stopped', 'jump'].includes(e.kind) ? '⚠️' : 'ℹ️', text: `${e.label}${e.detail ? `: ${e.detail}` : ''}` })),
      ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
      return <div className="stack">
        <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
          <div className="hl"><b>{d.km} km</b><span>Distance (GPS estimate)</span></div><div><b>{hm(d.moving_minutes)}</b><span>Moving</span></div><div><b>{d.stops.length}</b><span>Stops of 10+ min</span></div>
          <div><b>{d.visits.length}</b><span>Visits</span></div><div><b>{time(d.first_at)}–{time(d.last_at)}</b><span>First and last point</span></div><div><b>{d.points}</b><span>Points{d.mock_points ? ` · ${d.mock_points} fake` : ''}</span></div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(280px, 1fr)', gap: 16 }} className="track-grid">
          <div className="card" style={{ padding: 8 }}>
            {d.path.length ? <TileMap markers={markers} lines={[{ points: path, color: HR_RED }]} height={500} fitKey={`${userId}${date}${d.path.length}`} /> : <Empty icon="📍" title="No location recorded on this day">Nothing is recorded unless the person was checked in at work with tracking on.</Empty>}
            {d.path.length > 1 && <div className="row gap-s" style={{ padding: '8px 4px 0', alignItems: 'center' }}>
              <button className="btn sm" onClick={() => { if (idx == null || idx >= d.path.length - 1) setIdx(0); setPlaying(!playing); }}>{playing ? '❚❚ Pause' : '▶ Play the route'}</button>
              <input type="range" min={0} max={d.path.length - 1} value={idx ?? 0} onChange={(e) => { setPlaying(false); setIdx(Number(e.target.value)); }} style={{ flex: 1 }} aria-label="Time of day" />
              <span className="small" style={{ width: 150, textAlign: 'right' }}>{cur ? `${time(cur.at)}${cur.speed_kmh != null ? ` · ${cur.speed_kmh} km/h` : ''}${cur.battery != null ? ` · 🔋${cur.battery}%` : ''}` : ''}</span>
            </div>}
          </div>
          <div className="card card-pad" style={{ maxHeight: 580, overflow: 'auto' }}><h3 style={{ marginTop: 0 }}>{d.employee.full_name} · {fmtDate(d.date)}</h3>
            {timeline.map((t: any, i) => <div key={i} className="row gap-s small" style={{ padding: '5px 0', borderBottom: '1px solid #f1f5f9', alignItems: 'flex-start' }}>
              <span style={{ width: 46, flex: 'none' }} className="muted">{time(t.at)}</span><span>{t.icon}</span><span style={{ flex: 1 }}>{t.text}
                {t.selfie && <> <button className="btn-link" onClick={() => void run(() => openHrFile(t.selfie, 'check-in photo'))}>photo</button></>}
                {t.photo && <> <button className="btn-link" onClick={() => void run(() => openHrFile(t.photo, 'visit photo'))}>photo</button></>}</span></div>)}
            {!timeline.length && <p className="muted">Nothing on this day.</p>}
          </div>
        </div>
      </div>;
    }}</Async>}
  </div>;
}

function TravelReport({ onOpen }: { onOpen: (uid: string, d: string) => void }) {
  const { can } = useAuth(); const [range, setRange] = useState({ from: `${thisMonth()}-01`, to: todayYmd() }); const [month, setMonth] = useState(thisMonth()); const [made, setMade] = useState<any>(null);
  const q = useFetch(() => api.get(`/api/hr/tracking/report?from=${range.from}&to=${range.to}`).then((r) => r.data), [range.from, range.to]); const { busy, run } = useAction();
  return <div className="stack">
    <div className="card card-pad row wrap gap-s" style={{ alignItems: 'flex-end' }}>
      <Field label="From"><input className="input" type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
      <Field label="To"><input className="input" type="date" value={range.to} min={range.from} max={todayYmd()} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
      <button className="btn" disabled={busy} onClick={() => void run(() => csv(`/api/hr/tracking/report?from=${range.from}&to=${range.to}&format=csv`, `travel-${range.from}-to-${range.to}.csv`))}>Download CSV</button>
    </div>
    <Async q={q}>{(d: any) => {
      const byPerson = Object.values(d.rows.reduce((m: any, r: any) => { (m[r.user_id] ??= { user_id: r.user_id, full_name: r.full_name, km: 0, days: 0, visits: 0, off: 0 }); m[r.user_id].km += r.km; m[r.user_id].days++; m[r.user_id].visits += r.visits; m[r.user_id].off += r.location_off; return m; }, {})) as any[];
      return <div className="stack">
        <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}><div className="hl"><b>{d.total_km} km</b><span>Total distance</span></div><div><b>{byPerson.length}</b><span>People</span></div>
          <div><b>{d.km_rate != null ? fmtMoney(Math.round(d.total_km * d.km_rate)) : '—'}</b><span>{d.km_rate != null ? `Allowance at ₹${d.km_rate}/km` : 'No allowance rate set'}</span></div></div>
        <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th className="right">Km</th><th className="right">Days</th><th className="right">Visits</th><th className="right">Location turned off</th>{d.km_rate != null && <th className="right">Allowance</th>}</tr></thead><tbody>
          {byPerson.map((p) => <tr key={p.user_id}><td>{p.full_name}</td><td className="right">{Math.round(p.km * 10) / 10}</td><td className="right">{p.days}</td><td className="right">{p.visits}</td><td className="right">{p.off || '—'}</td>{d.km_rate != null && <td className="right">{fmtMoney(Math.round(p.km * d.km_rate))}</td>}</tr>)}
          {!byPerson.length && <tr><td colSpan={6} className="muted">No travel recorded in these dates.</td></tr>}</tbody></table></div>
        {d.rows.length > 0 && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>By day</h3><table className="t"><thead><tr><th>Date</th><th>Employee</th><th className="right">Km</th><th className="right">Moving</th><th className="right">Stops</th><th className="right">Visits</th><th>From – to</th><th>Flags</th><th /></tr></thead><tbody>
          {d.rows.map((r: any) => <tr key={`${r.user_id}${r.date}`}><td>{fmtDate(r.date)}</td><td>{r.full_name}</td><td className="right">{r.km}</td><td className="right">{hm(r.moving_minutes)}</td><td className="right">{r.stops}</td><td className="right">{r.visits}</td><td>{time(r.first_at)}–{time(r.last_at)}</td>
            <td>{r.location_off ? <Badge tone="bad">off ×{r.location_off}</Badge> : null} {r.gaps ? <Badge tone="warn">gaps ×{r.gaps}</Badge> : null} {r.mock_points ? <Badge tone="bad">fake ×{r.mock_points}</Badge> : null}</td>
            <td className="right"><button className="btn sm" onClick={() => onOpen(r.user_id, r.date)}>Route</button></td></tr>)}</tbody></table></div>}
        {can('hr:manage') && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Travel allowance claims</h3>
          <p className="muted small">Makes one expense claim per person for the month: GPS km × the rate in settings. Claims wait for approval in Claims, advances & exits and are paid with the salary. Made once per person and month.</p>
          <div className="row gap-s" style={{ alignItems: 'flex-end' }}><Field label="Month"><input className="input" type="month" max={thisMonth()} value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
            <button className="btn primary" style={red} disabled={busy || d.km_rate == null} title={d.km_rate == null ? 'Set the rate per km in People & settings' : ''} onClick={() => void run(async () => setMade((await api.post('/api/hr/tracking/allowance', { month })).data))}>Make claims</button></div>
          {made && <p className="small">{made.made.length} claim(s) made{made.made.length ? `: ${made.made.map((m: any) => `${m.full_name} ${m.km} km = ${fmtMoney(m.amount)}`).join('; ')}` : ''}.{made.skipped.length ? ` Skipped: ${made.skipped.map((s: any) => `${s.full_name} (${s.reason})`).join(', ')}.` : ''} <Link to="/hrms/money">Open claims</Link></p>}</div>}
      </div>;
    }}</Async>
  </div>;
}

function VisitsReport() {
  const [range, setRange] = useState({ from: todayYmd(), to: todayYmd() }); const q = useFetch(() => api.get(`/api/hr/tracking/visits?from=${range.from}&to=${range.to}`).then((r) => r.data), [range.from, range.to]); const { busy, run } = useAction();
  return <div className="stack">
    <div className="card card-pad row wrap gap-s" style={{ alignItems: 'flex-end' }}>
      <Field label="From"><input className="input" type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
      <Field label="To"><input className="input" type="date" value={range.to} min={range.from} max={todayYmd()} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
      <button className="btn" disabled={busy} onClick={() => void run(() => csv(`/api/hr/tracking/visits?from=${range.from}&to=${range.to}&format=csv`, `visits-${range.from}-to-${range.to}.csv`))}>Download CSV</button>
    </div>
    <Async q={q}>{(rows: any[]) => <div className="stack">
      {rows.some((v) => v.lat != null) && <div className="card" style={{ padding: 8 }}><TileMap height={360} fitKey={`${range.from}${range.to}${rows.length}`} markers={rows.filter((v) => v.lat != null).map((v) => ({ id: v.id, lat: v.lat, lng: v.lng, color: HR_RED, label: initials(v.full_name), size: 26, title: `${v.full_name} at ${v.client_name}, ${fmtDateTime(v.started_at)}` }))} /></div>}
      <div className="card card-pad"><table className="t"><thead><tr><th>When</th><th>Employee</th><th>Client / school</th><th>Purpose</th><th className="right">Minutes</th><th>Notes / outcome</th><th /></tr></thead><tbody>
        {rows.map((v) => <tr key={v.id}><td>{fmtDateTime(v.started_at)}</td><td>{v.full_name}</td><td>{v.client_name}{v.location_name && <div className="muted small">at {v.location_name}</div>}{v.lat == null && <div className="muted small">no location</div>}</td>
          <td>{PURPOSE[v.purpose] ?? v.purpose}</td><td className="right">{v.minutes ?? <Badge tone="info">ongoing</Badge>}</td><td className="small">{v.notes}{v.outcome && <div><b>Outcome:</b> {v.outcome}</div>}</td>
          <td className="right">{v.photo_file_id && <button className="btn sm" onClick={() => void run(() => openHrFile(v.photo_file_id, 'visit photo'))}>Photo</button>}</td></tr>)}
        {!rows.length && <tr><td colSpan={7} className="muted">No visits in these dates.</td></tr>}</tbody></table></div>
    </div>}</Async>
  </div>;
}

function Setup() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const people = useFetch(() => api.get('/api/hr/tracking/live').then((r) => r.data.people), []); const s = useFetch(() => api.get('/api/hr/tracking/settings').then((r) => r.data), []);
  const { busy, run } = useAction();
  return <div className="stack">
    <Async q={s}>{(x: any) => <SettingsCard x={x} manage={manage} onDone={s.reload} />}</Async>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Who is tracked</h3>
      <p className="muted small">Switch on only for staff whose work is in the field. They are told, and nothing is recorded until they agree on their phone. Switching off also unlinks their phones.</p>
      <Async q={people}>{(rows: any[]) => <table className="t"><thead><tr><th>Employee</th><th>Tracking</th><th>Agreed</th><th>Phones linked</th><th>App last seen</th></tr></thead><tbody>
        {rows.map((p) => <tr key={p.user_id}><td>{p.full_name}<div className="muted small">{p.designation ?? ''}{p.department ? ` · ${p.department}` : ''}</div></td>
          <td><label className="row gap-s"><input type="checkbox" disabled={!manage || busy} checked={p.track_on} onChange={(e) => void run(() => api.put(`/api/hr/tracking/people/${p.user_id}`, { track_on: e.target.checked }).then(people.reload), e.target.checked ? 'Switched on. They were told.' : 'Switched off')} /> {p.track_on ? 'On' : 'Off'}</label></td>
          <td>{!p.track_on ? '—' : p.consent ? <Badge tone="ok">Yes</Badge> : <Badge tone="warn">Not yet</Badge>}</td><td>{p.phones || '—'}</td><td>{p.app_seen_at ? fmtDateTime(p.app_seen_at) : '—'}</td></tr>)}</tbody></table>}</Async>
    </div>
  </div>;
}
function SettingsCard({ x, manage, onDone }: { x: any; manage: boolean; onDone: () => void }) {
  const [f, setF] = useState({ ping_seconds: String(x.ping_seconds), offline_alert_min: String(x.offline_alert_min), keep_days: String(x.keep_days), km_rate: x.km_rate == null ? '' : String(x.km_rate), selfie_check_in: !!x.selfie_check_in,
    two_wheeler: x.vehicle_rates?.two_wheeler == null ? '' : String(x.vehicle_rates.two_wheeler), car: x.vehicle_rates?.car == null ? '' : String(x.vehicle_rates.car), public: x.vehicle_rates?.public == null ? '' : String(x.vehicle_rates.public), daily_summary_manager: !!x.daily_summary_manager });
  const { busy, run } = useAction(); const n = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value.replace(/[^\d.]/g, '') });
  return <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Settings</h3>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
      <Field label="Record a point every (seconds)" hint="60 is a good balance of detail and battery. 15 to 900."><input className="input" disabled={!manage} inputMode="numeric" value={f.ping_seconds} onChange={n('ping_seconds')} /></Field>
      <Field label="Alert HR after no signal for (minutes)" hint="While checked in. 5 to 240."><input className="input" disabled={!manage} inputMode="numeric" value={f.offline_alert_min} onChange={n('offline_alert_min')} /></Field>
      <Field label="Delete location history after (days)" hint="Keep only as long as you need. 7 to 400."><input className="input" disabled={!manage} inputMode="numeric" value={f.keep_days} onChange={n('keep_days')} /></Field>
      <Field label="Travel allowance, ₹ per km" hint="Empty = not used. Used for the monthly allowance claims."><input className="input" disabled={!manage} inputMode="decimal" value={f.km_rate} onChange={n('km_rate')} /></Field>
    </div>
    <h4 style={{ margin: '10px 0 4px' }}>Rate by vehicle (₹ per km)</h4>
    <p className="muted small" style={{ margin: '0 0 6px' }}>Set each employee's vehicle in Field setup → People. Empty uses the rate above. Staff marked “No allowance” get nothing.</p>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
      <Field label="Two-wheeler"><input className="input" disabled={!manage} inputMode="decimal" value={f.two_wheeler} onChange={n('two_wheeler')} /></Field>
      <Field label="Car"><input className="input" disabled={!manage} inputMode="decimal" value={f.car} onChange={n('car')} /></Field>
      <Field label="Bus / auto / train"><input className="input" disabled={!manage} inputMode="decimal" value={f.public} onChange={n('public')} /></Field>
    </div>
    <label className="row gap-s" style={{ marginTop: 8 }}><input type="checkbox" disabled={!manage} checked={f.selfie_check_in} onChange={(e) => setF({ ...f, selfie_check_in: e.target.checked })} /> Ask for a photo (selfie) at office check-in</label>
    <label className="row gap-s" style={{ marginTop: 4 }}><input type="checkbox" disabled={!manage} checked={f.daily_summary_manager} onChange={(e) => setF({ ...f, daily_summary_manager: e.target.checked })} /> Send each person's day summary (km, visits, hours) to their reporting manager too, at check-out</label>
    {manage && <button className="btn primary" style={{ ...red, marginTop: 8 }} disabled={busy} onClick={() => void run(() => api.put('/api/hr/tracking/settings', { ping_seconds: Number(f.ping_seconds), offline_alert_min: Number(f.offline_alert_min), keep_days: Number(f.keep_days), km_rate: f.km_rate === '' ? null : Number(f.km_rate), selfie_check_in: f.selfie_check_in,
      vehicle_rates: { two_wheeler: f.two_wheeler === '' ? null : Number(f.two_wheeler), car: f.car === '' ? null : Number(f.car), public: f.public === '' ? null : Number(f.public) }, daily_summary_manager: f.daily_summary_manager }).then(onDone), 'Saved')}>Save settings</button>}
  </div>;
}

// ================================================================== the employee's own page
interface NativeApp { isLinked(): boolean; link(key: string, apiBase: string, pingSeconds: number): void; unlink(): void; dutyChanged(): void; status(): string; deviceName(): string; openSettings(kind: string): void; requestPermissions(): void }
const nativeApp = (): NativeApp | null => (window as any).RKStaffApp ?? null;

/** While the page is open (outside the app), send the browser's location every few seconds; points that fail are kept and sent later. */
function useBrowserTracker(active: boolean, pingSeconds: number) {
  const last = useRef<GeolocationPosition | null>(null); const [sent, setSent] = useState(0); const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!active || !('geolocation' in navigator)) return;
    let lock: any = null; (navigator as any).wakeLock?.request?.('screen').then((l: any) => { lock = l; }).catch(() => undefined);
    const watch = navigator.geolocation.watchPosition((p) => { last.current = p; setErr(null); }, (e) => setErr(e.code === 1 ? 'Location permission was refused.' : 'Location is not available.'), { enableHighAccuracy: true, maximumAge: 10_000 });
    const tick = async () => {
      const p = last.current; const queue: any[] = JSON.parse(localStorage.getItem('rk_track_queue') ?? '[]');
      if (p) queue.push({ at: new Date().toISOString(), lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, speed: p.coords.speed ?? null });
      if (!queue.length) return;
      try { const r = await api.post('/api/hr/track-me/pings', { points: queue.slice(-500) }); localStorage.removeItem('rk_track_queue'); setSent((n) => n + (r.data.stored ?? 0)); }
      catch { localStorage.setItem('rk_track_queue', JSON.stringify(queue.slice(-500))); }
    };
    const t = setInterval(() => void tick(), Math.max(15, pingSeconds) * 1000); void tick();
    return () => { clearInterval(t); navigator.geolocation.clearWatch(watch); lock?.release?.().catch?.(() => undefined); };
  }, [active, pingSeconds]);
  return { sent, err };
}

export function MyTracking() {
  const q = useFetch(() => api.get('/api/hr/track-me').then((r) => r.data), []); const day = useFetch(() => api.get('/api/hr/track-me/day').then((r) => r.data), []);
  const { busy, run } = useAction(); const toast = useToast(); const app = nativeApp(); const [appState, setAppState] = useState<any>(null); const [browserOn, setBrowserOn] = useState(false);
  const [agree, setAgree] = useState(false); const [visit, setVisit] = useState(false);
  const readApp = () => { try { setAppState(app ? JSON.parse(app.status()) : null); } catch { setAppState(null); } };
  useEffect(() => { readApp(); const t = setInterval(readApp, 5000); return () => clearInterval(t); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const tracker = useBrowserTracker(browserOn && !!q.data?.track && !app, q.data?.ping_seconds ?? 60);
  const reload = () => { q.reload(); day.reload(); app?.dutyChanged(); };
  return <>
    <HrBand title="My tracking & visits" sub="Location sharing while you are checked in at work, and your client and school visits." actions={q.data?.checked_in && <button className="btn primary" style={red} disabled={!!q.data?.open_visit} onClick={() => setVisit(true)}>Start a visit</button>} />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>How location sharing works</h3>
        <ul className="small" style={{ margin: 0 }}>
          <li>It works <b>only while you are checked in at work</b>. It stops when you check out, and never runs while you work from home.</li>
          <li>HR sees where you are, your route, the distance and your visits. Your reporting manager sees the same for their own team (each time they open your route, it is recorded). You can see the same below.</li>
          <li>If HR gives you a work area, HR is told when you work outside it.</li>
          <li>The app records a point about every {d.ping_seconds} seconds and shows a notification while it is on.</li>
          <li>Turning location off, or a fake-location app, is shown to HR.</li>
          <li>History is deleted after {d.keep_days} days.{d.km_rate != null ? ` Travel allowance is ₹${d.km_rate} per km.` : ''}</li>
          <li>You can withdraw your agreement here at any time. HR is told.</li>
        </ul>
        {!d.enabled ? <p className="muted" style={{ marginBottom: 0 }}>HR has not switched on tracking for you, so nothing is recorded.</p>
          : !d.consent_at ? <div style={{ marginTop: 10 }}><label className="row gap-s"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I have read this and I agree to share my location while checked in at work.</label>
            <button className="btn primary" style={{ ...red, marginTop: 8 }} disabled={busy || !agree} onClick={() => void run(() => api.post('/api/hr/track-me/consent', { agree: true }).then(reload), 'Thank you. Now link your phone.')}>Agree</button></div>
          : <div className="row gap-s wrap" style={{ marginTop: 10, alignItems: 'center' }}><Badge tone="ok">You agreed on {fmtDate(d.consent_at)}</Badge>
            <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm('Stop sharing your location? HR will be told.')) void run(async () => { await api.post('/api/hr/track-me/consent', { agree: false }); app?.unlink(); reload(); }, 'Withdrawn'); }}>Withdraw</button></div>}
      </div>

      {d.enabled && d.consent_at && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Right now</h3>
        <p style={{ margin: '0 0 8px' }}>{d.track ? <Badge tone="ok">Sharing your location</Badge> : <Badge>Not sharing</Badge>} <span className="muted small">{d.reason === 'not_checked_in' ? 'You are not checked in.' : d.reason === 'working_from_home' ? 'You are working from home.' : ''}</span>
          {' '}<span className="small">Today: {d.today.km} km · last point {time(d.today.last_at)}</span></p>
        {app ? <AppPanel app={app} st={appState} d={d} onDone={() => { readApp(); q.reload(); }} />
          : <div className="stack">
            <div className="card card-pad" style={{ background: '#fff5f4', borderColor: HR_RED }}><b>Use the Robokalam Staff app on your Android phone.</b> It keeps sharing in the background while you are checked in, even with the screen off.
              <ol className="small" style={{ marginBottom: 0 }}><li><a href="/downloads/robokalam-staff.apk" download>Download the app (APK)</a> on your phone and open it. Allow “install unknown apps” if the phone asks.</li>
                <li>Sign in, open My tracking & visits, and tap <b>Link this phone</b>.</li><li>Allow location <b>“All the time”</b> and let the app ignore battery optimisation, so the phone does not stop it.</li></ol></div>
            {d.track && <div><label className="row gap-s"><input type="checkbox" checked={browserOn} onChange={(e) => setBrowserOn(e.target.checked)} /> Share from this browser while this page stays open</label>
              {browserOn && <p className="muted small">{tracker.err ?? `Keep this page open with the screen on. ${tracker.sent} point(s) sent.`}</p>}</div>}
          </div>}
        {d.devices.length > 0 && <table className="t" style={{ marginTop: 8 }}><thead><tr><th>Linked phone</th><th>App</th><th>Last seen</th><th /></tr></thead><tbody>
          {d.devices.map((x: any) => <tr key={x.id}><td>{x.name}</td><td>{x.app_version ?? '—'}</td><td>{x.last_seen_at ? fmtDateTime(x.last_seen_at) : 'Never'}</td>
            <td className="right"><button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/track-me/devices/${x.id}`).then(q.reload), 'Removed')}>Remove</button></td></tr>)}</tbody></table>}
      </div>}

      <MyVisits open={d.open_visit} checkedIn={!!d.checked_in} onChanged={reload} />
      <Async q={day}>{(r: any) => r.path.length ? <div className="card" style={{ padding: 8 }}><h3 style={{ margin: '4px 8px 8px' }}>What was recorded today: {r.km} km</h3>
        <TileMap height={340} fitKey={String(r.path.length)} lines={[{ points: r.path.filter((p: any) => !p.mock), color: HR_RED }]}
          markers={r.visits.filter((v: any) => v.lat != null).map((v: any) => ({ id: v.id, lat: v.lat, lng: v.lng, color: HR_RED, label: 'V', title: v.client_name }))} /></div> : null}</Async>
    </div>}</Async>
    {visit && <StartVisit onClose={() => setVisit(false)} onDone={() => { toast('Visit started'); reload(); }} />}
  </>;
}
function AppPanel({ app, st, d, onDone }: { app: NativeApp; st: any; d: any; onDone: () => void }) {
  const { busy, run } = useAction();
  if (!st?.linked) return <div><p className="small">This phone is not linked yet.</p>
    <button className="btn primary" style={red} disabled={busy} onClick={() => void run(async () => { const r = await api.post('/api/hr/track-me/devices', { name: app.deviceName() || 'Android phone' }); app.link(r.data.key, window.location.origin, r.data.ping_seconds); app.requestPermissions(); onDone(); }, 'Phone linked')}>Link this phone</button></div>;
  const fix = (ok: boolean, label: string, kind: string, hint: string) => <div className="row gap-s small" style={{ padding: '4px 0' }}>{ok ? '✅' : '⚠️'} <span style={{ flex: 1 }}>{label}{!ok && <span className="muted"> · {hint}</span>}</span>{!ok && <button className="btn sm" onClick={() => app.openSettings(kind)}>Fix</button>}</div>;
  return <div>
    {fix(!!st.permission, 'Location permission', 'app', 'Allow location for the app')}
    {fix(!!st.background_permission, 'Location “All the time”', 'app', 'Needed to share with the screen off')}
    {fix(!!st.gps, 'Phone location (GPS) on', 'location', 'Turn on location')}
    {fix(!st.battery_optimized, 'Not stopped by battery saver', 'battery', 'Let the app ignore battery optimisation')}
    {fix(!!st.notifications, 'Notifications allowed', 'app', 'Needed to show that sharing is on')}
    <p className="small" style={{ marginBottom: 0 }}>App: {st.tracking ? <Badge tone="ok">sharing</Badge> : <Badge>waiting for check-in</Badge>} {st.queued ? <span className="muted">· {st.queued} point(s) waiting for network</span> : null}
      {d.track && !st.tracking && <> <button className="btn sm" onClick={() => app.dutyChanged()}>Start now</button></>}</p>
  </div>;
}
function MyVisits({ open, checkedIn, onChanged }: { open: any; checkedIn: boolean; onChanged: () => void }) {
  const q = useFetch(() => api.get('/api/hr/track-me/visits').then((r) => r.data), [open?.id]); const [end, setEnd] = useState<any>(null); const { busy, run } = useAction();
  return <div className="card card-pad"><h3 style={{ marginTop: 0 }}>My visits today</h3>
    {open && <div className="card card-pad" style={{ borderColor: HR_RED, marginBottom: 8 }}><b>At {open.client_name}</b> ({PURPOSE[open.purpose]}) since {time(open.started_at)}
      <div className="row gap-s" style={{ marginTop: 6 }}>{!open.photo_file_id && <FilePick sm label="Add a photo" busy={busy} onFile={(f) => void run(async () => { await api.upload2(`/api/hr/track-me/visits/${open.id}/photo?name=${encodeURIComponent(f.name || 'photo.jpg')}`, f); onChanged(); }, 'Photo added')} />}
        <button className="btn sm primary" style={red} onClick={() => setEnd(open)}>End visit</button></div></div>}
    {!checkedIn && !open && <p className="muted small">Check in to start a visit.</p>}
    <Async q={q}>{(rows: any[]) => <table className="t"><tbody>{rows.map((v) => <tr key={v.id}><td>{time(v.started_at)}</td><td>{v.client_name}<div className="muted small">{PURPOSE[v.purpose]}{v.location_name ? ` · at ${v.location_name}` : ''}</div></td><td>{v.minutes != null ? `${v.minutes} min` : <Badge tone="info">ongoing</Badge>}</td><td className="small">{v.outcome}</td></tr>)}
      {!rows.length && <tr><td className="muted">None yet.</td></tr>}</tbody></table>}</Async>
    {end && <EndVisit v={end} onClose={() => setEnd(null)} onDone={onChanged} />}
  </div>;
}
export interface VisitPreset { client_name: string; purpose: string; partner_id?: string | null; learner_id?: string | null; beat_stop_id?: string | null }
/** Phase 59: start a visit, linked to a school or family in the CRM, or to a stop on today's plan. */
export function StartVisit({ onClose, onDone, preset }: { onClose: () => void; onDone: () => void; preset?: VisitPreset }) {
  const [f, setF] = useState({ client_name: preset?.client_name ?? '', purpose: preset?.purpose ?? 'meeting', notes: '' }); const [photo, setPhoto] = useState<File | null>(null); const { busy, run } = useAction();
  const [link, setLink] = useState<{ kind: 'school' | 'family'; id: string; name: string } | null>(preset?.partner_id ? { kind: 'school', id: preset.partner_id, name: preset.client_name } : preset?.learner_id ? { kind: 'family', id: preset.learner_id, name: preset.client_name } : null);
  const [find, setFind] = useState(''); const picks = useFetch(() => (find.trim().length >= 2 ? api.get(`/api/hr/field-me/pickers?q=${encodeURIComponent(find.trim())}`).then((r) => r.data) : Promise.resolve(null)), [find]);
  return <Modal title={preset?.beat_stop_id ? `Start visit: ${preset.client_name}` : 'Start a visit'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || f.client_name.trim().length < 2} onClick={() => void run(async () => {
    const pos = await currentPosition();
    const r = await api.post('/api/hr/track-me/visits', { ...f, notes: f.notes || null, ...(pos ?? {}), partner_id: link?.kind === 'school' ? link.id : null, learner_id: link?.kind === 'family' ? link.id : null, beat_stop_id: preset?.beat_stop_id ?? null });
    if (photo) await api.upload2(`/api/hr/track-me/visits/${r.data.id}/photo?name=${encodeURIComponent(photo.name || 'photo.jpg')}`, photo);
    onDone(); onClose(); })}>Start</button></>}>
    <div className="stack">
      {!preset?.beat_stop_id && <Field label="School or family in the CRM (optional)" hint="Linking puts the visit on their record and sets the follow-up date there.">
        {link ? <div className="row gap-s"><Badge tone="info">{link.kind === 'school' ? 'School' : 'Family'}: {link.name}</Badge><button className="btn sm" type="button" onClick={() => setLink(null)}>Change</button></div>
          : <><input className="input" placeholder="Type 2+ letters of the school or child's name" value={find} onChange={(e) => setFind(e.target.value)} />
            {picks.data && <div className="small" style={{ maxHeight: 160, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8, marginTop: 4 }}>
              {[...picks.data.schools.map((x: any) => ({ kind: 'school' as const, id: x.id, name: x.name, sub: x.address })), ...picks.data.families.map((x: any) => ({ kind: 'family' as const, id: x.id, name: x.full_name, sub: 'Family you look after' }))].map((x) =>
                <div key={x.kind + x.id} style={{ padding: '6px 8px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9' }} onClick={() => { setLink(x); setFind(''); if (!f.client_name) setF({ ...f, client_name: x.name }); }}>{x.kind === 'school' ? '🏫' : '👪'} <b>{x.name}</b>{x.sub ? <span className="muted"> · {x.sub}</span> : null}</div>)}
              {!picks.data.schools.length && !picks.data.families.length && <div className="muted" style={{ padding: 6 }}>No match. You can still type the name below.</div>}</div>}</>}
      </Field>}
      <Field label="Client, school or place"><input className="input" maxLength={160} value={f.client_name} onChange={(e) => setF({ ...f, client_name: e.target.value })} placeholder="e.g. Sunrise School, Kukatpally" /></Field>
      <Field label="Purpose"><select className="input" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })}>{Object.entries(PURPOSE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="Notes"><textarea className="input" rows={3} maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      <div className="row gap-s"><button className="btn sm" type="button" onClick={() => void takePhoto().then((p) => p && setPhoto(p))}>{photo ? `Photo: ${photo.name || 'taken'}` : 'Take a photo'}</button></div>
      <p className="muted small" style={{ margin: 0 }}>Your location is saved with the visit.</p>
    </div>
  </Modal>;
}
/** Phase 59: end a visit with HR's form for that purpose, a follow-up date and (for staff who manage stock) kits handed over or taken back. */
function EndVisit({ v, onClose, onDone }: { v: any; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth(); const stock = can('inventory:manage');
  const [outcome, setOutcome] = useState(''); const [ans, setAns] = useState<Record<string, string>>({}); const [follow, setFollow] = useState(''); const { busy, run } = useAction();
  const forms = useFetch(() => api.get('/api/hr/field-me/forms').then((r) => r.data as Record<string, any[]>), []);
  const inv = useFetch(() => (stock ? api.get('/api/ops/inventory').then((r) => r.data) : Promise.resolve(null)), [stock]);
  const [kits, setKits] = useState<{ item_id: string; qty: string; kind: 'issue' | 'return'; branch_id: string }[]>([]);
  const fields = forms.data?.[v.purpose] ?? [];
  return <Modal title={`End visit: ${v.client_name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy} onClick={() => void run(async () => {
    const pos = await currentPosition();
    const form_answers = fields.length ? Object.fromEntries(Object.entries(ans).filter(([, x]) => x !== '')) : undefined;
    await api.post(`/api/hr/track-me/visits/${v.id}/end`, { outcome: outcome || null, ...(pos ? { lat: pos.lat, lng: pos.lng } : {}), ...(form_answers ? { form_answers } : {}), followup_on: follow || null,
      ...(kits.length ? { kits: kits.filter((k) => k.item_id && Number(k.qty) > 0).map((k) => ({ item_id: k.item_id, qty: Number(k.qty), kind: k.kind, branch_id: k.branch_id || null })) } : {}) });
    onDone(); onClose(); }, 'Visit ended')}>End visit</button></>}>
    <div className="stack">
      <Field label="Outcome"><input className="input" maxLength={500} value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="e.g. Principal agreed to a workshop on 12 Jan" /></Field>
      {fields.map((q: any) => <Field key={q.key} label={`${q.label}${q.required ? ' *' : ''}`}>
        {q.type === 'yesno' ? <select className="input" value={ans[q.key] ?? ''} onChange={(e) => setAns({ ...ans, [q.key]: e.target.value })}><option value="">—</option><option value="yes">Yes</option><option value="no">No</option></select>
          : q.type === 'choice' ? <select className="input" value={ans[q.key] ?? ''} onChange={(e) => setAns({ ...ans, [q.key]: e.target.value })}><option value="">—</option>{(q.options ?? []).map((o: string) => <option key={o}>{o}</option>)}</select>
          : <input className="input" inputMode={q.type === 'number' ? 'decimal' : undefined} maxLength={500} value={ans[q.key] ?? ''} onChange={(e) => setAns({ ...ans, [q.key]: q.type === 'number' ? e.target.value.replace(/[^\d.]/g, '') : e.target.value })} />}
      </Field>)}
      <Field label="Next follow-up (optional)" hint={v.partner_id || v.learner_id ? 'Saved on the school or family record too.' : undefined}><input type="date" className="input" min={todayYmd()} value={follow} onChange={(e) => setFollow(e.target.value)} /></Field>
      {stock && <div><b className="small">Kits handed over or taken back</b>
        {kits.map((k, i) => <div key={i} className="row gap-s" style={{ marginTop: 4 }}>
          <select className="input" value={k.item_id} onChange={(e) => setKits(kits.map((x, j) => (j === i ? { ...x, item_id: e.target.value } : x)))} aria-label="Item"><option value="">Item…</option>{(inv.data?.items ?? []).filter((x: any) => x.active).map((x: any) => <option key={x.id} value={x.id}>{x.name} ({x.total} left)</option>)}</select>
          <input className="input" style={{ width: 70 }} inputMode="numeric" value={k.qty} onChange={(e) => setKits(kits.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, '') } : x)))} aria-label="Quantity" />
          <select className="input" style={{ width: 120 }} value={k.kind} onChange={(e) => setKits(kits.map((x, j) => (j === i ? { ...x, kind: e.target.value as 'issue' | 'return' } : x)))} aria-label="Direction"><option value="issue">Handed over</option><option value="return">Taken back</option></select>
          <select className="input" style={{ width: 140 }} value={k.branch_id} onChange={(e) => setKits(kits.map((x, j) => (j === i ? { ...x, branch_id: e.target.value } : x)))} aria-label="From stock at">{(inv.data?.places ?? []).map((pl: any) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}</select>
          <button className="btn sm" type="button" aria-label="Remove" onClick={() => setKits(kits.filter((_, j) => j !== i))}>✕</button></div>)}
        <button className="btn sm" type="button" style={{ marginTop: 4 }} onClick={() => setKits([...kits, { item_id: '', qty: '1', kind: 'issue', branch_id: '' }])}>+ Add a kit</button></div>}
    </div>
  </Modal>;
}
