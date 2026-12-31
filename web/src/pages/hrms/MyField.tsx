import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { TileMap, type MapMarker } from '../../components/TileMap';
import { Async, Badge, Empty, Field, Modal, useAction, useFetch } from '../../components/ui';
import { fmtDate, fmtMoney } from '../../format';
import { FilePick, HR_RED, HrBand, LEAVE_LABEL, currentPosition, openHrFile, thisMonth, todayYmd } from './HrSelf';
import { StartVisit, type VisitPreset } from './HrTracking';

/** Phase 59, the employee's side: today's plan with a check-in prompt, my team (for reporting managers), roster and swaps, tax declaration, targets and surveys. */
const red = { background: HR_RED, borderColor: HR_RED };
const PURPOSE: Record<string, string> = { meeting: 'Meeting', demo: 'Demo', workshop: 'Workshop', class: 'Class', delivery: 'Delivery', collection: 'Payment collection', follow_up: 'Follow-up', other: 'Other' };
const STOP_TONE: Record<string, string> = { done: 'ok', skipped: 'warn', in_progress: 'info', planned: '' };
const STOP_LABEL: Record<string, string> = { done: 'Done', skipped: 'Skipped', in_progress: 'On visit', planned: 'Planned' };
const time = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—');
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const dayName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

// ================================================================== 1-2. my plan for today, with the "you are here" prompt
/** While this page is open, check the phone's position every two minutes and offer to check in or start the planned visit. Only while the page is open: browsers do not allow it in the background. */
function useNearby(enabled: boolean) {
  const [n, setN] = useState<any>(null);
  useEffect(() => {
    if (!enabled) return; let stop = false;
    const look = async () => { const pos = await currentPosition(); if (stop || !pos) return; const r = await api.get(`/api/hr/field-me/nearby?lat=${pos.lat}&lng=${pos.lng}&accuracy=${pos.accuracy}`).catch(() => null); if (!stop && r) setN(r.data); };
    void look(); const t = setInterval(() => void look(), 120_000); return () => { stop = true; clearInterval(t); };
  }, [enabled]);
  return n;
}
export function MyPlan() {
  const q = useFetch(() => api.get('/api/hr/field-me/beat').then((r) => r.data), []); const me = useFetch(() => api.get('/api/hr/track-me').then((r) => r.data), []);
  const [watch, setWatch] = useState(false); const near = useNearby(watch); const [visit, setVisit] = useState<VisitPreset | null>(null); const [skip, setSkip] = useState<any>(null);
  const reload = () => { q.reload(); me.reload(); };
  return <>
    <HrBand title="My plan for today" sub="The schools, families and places HR planned for you today. Start each visit from here so it is ticked off." />
    <div className="card card-pad" style={{ marginBottom: 12 }}>
      <label className="row gap-s"><input type="checkbox" checked={watch} onChange={(e) => setWatch(e.target.checked)} /> Tell me when I reach a work location or a planned stop (uses this phone's location while this page is open)</label>
      {watch && !near && <p className="muted small" style={{ margin: '6px 0 0' }}>Looking for your location… allow location if the browser asks.</p>}
      {watch && near?.reason === 'rough_location' && <p className="muted small" style={{ margin: '6px 0 0' }}>Your location is not exact enough yet. Move to an open area.</p>}
      {near?.place && !near.checked_in && <div className="row gap-s wrap" style={{ marginTop: 8, padding: 8, background: '#fff5f4', borderRadius: 8 }}>📍 You are at <b>{near.place.name}</b> ({near.place.distance_m} m). You have not checked in yet. <Link className="btn sm primary" style={red} to="/hrms/me">Check in now</Link></div>}
      {near?.stop && <div className="row gap-s wrap" style={{ marginTop: 8, padding: 8, background: '#fff5f4', borderRadius: 8 }}>🏫 You are at <b>{near.stop.title}</b> ({near.stop.distance_m} m), a stop on your plan.
        {near.checked_in ? (me.data?.open_visit ? <span className="muted small">End your current visit first.</span> : <button className="btn sm primary" style={red} onClick={() => setVisit({ client_name: near.stop.title, purpose: near.stop.purpose, partner_id: near.stop.partner_id, learner_id: near.stop.learner_id, beat_stop_id: near.stop.id })}>Start this visit</button>)
          : <Link className="btn sm" to="/hrms/me">Check in first</Link>}</div>}
      {watch && near && !near.place && !near.stop && !near.reason && <p className="muted small" style={{ margin: '6px 0 0' }}>Not at a work location or planned stop right now.</p>}
    </div>
    <Async q={q}>{(d: any) => !d.beat ? <Empty icon="🗺️" title="No plan for today">HR has not planned stops for you today. You can still start visits from My tracking & visits.</Empty> : <div className="stack">
      <div className="card card-pad"><div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>{fmtDate(d.date)}: {d.beat.done} of {d.beat.total} done</h3>{d.beat.skipped ? <Badge tone="warn">{d.beat.skipped} skipped</Badge> : null}</div>
        {d.beat.note && <p className="muted" style={{ margin: '4px 0 0' }}>{d.beat.note}</p>}</div>
      {d.beat.stops.some((s: any) => s.lat != null) && <div className="card" style={{ padding: 8 }}><TileMap height={300} fitKey={String(d.beat.total)} lines={[{ points: d.beat.stops.filter((s: any) => s.lat != null), color: HR_RED, dashed: true }]}
        markers={d.beat.stops.filter((s: any) => s.lat != null).map((s: any) => ({ id: s.id, lat: s.lat, lng: s.lng, color: s.status === 'done' ? '#16a34a' : s.status === 'skipped' ? '#f59e0b' : HR_RED, label: String(s.seq), title: s.title }))} /></div>}
      <div className="card card-pad"><table className="t"><tbody>{d.beat.stops.map((s: any) => <tr key={s.id}>
        <td style={{ width: 28 }}><b>{s.seq}</b></td><td><b>{s.title}</b><div className="muted small">{PURPOSE[s.purpose]}{s.partner_id ? ' · school' : s.learner_id ? ' · family' : ''}{s.skipped_reason ? ` · ${s.skipped_reason}` : ''}{s.visit_outcome ? ` · ${s.visit_outcome}` : ''}</div></td>
        <td><Badge tone={STOP_TONE[s.status]}>{STOP_LABEL[s.status]}</Badge></td>
        <td className="right">{s.status === 'planned' && <div className="row gap-s" style={{ justifyContent: 'flex-end' }}>
          <button className="btn sm primary" style={red} disabled={!me.data?.checked_in || !!me.data?.open_visit} title={!me.data?.checked_in ? 'Check in first' : me.data?.open_visit ? 'End your current visit first' : ''} onClick={() => setVisit({ client_name: s.title, purpose: s.purpose, partner_id: s.partner_id, learner_id: s.learner_id, beat_stop_id: s.id })}>Start visit</button>
          <button className="btn sm" onClick={() => setSkip(s)}>Skip</button></div>}</td></tr>)}</tbody></table>
        {!me.data?.checked_in && <p className="muted small" style={{ marginBottom: 0 }}>Check in on <Link to="/hrms/me">My HR</Link> to start visits.</p>}
        {me.data?.open_visit && <p className="small" style={{ marginBottom: 0 }}>You are on a visit at {me.data.open_visit.client_name}. End it in <Link to="/hrms/me/tracking">My tracking & visits</Link>.</p>}</div>
    </div>}</Async>
    {visit && <StartVisit preset={visit} onClose={() => setVisit(null)} onDone={reload} />}
    {skip && <SkipStop s={skip} onClose={() => setSkip(null)} onDone={reload} />}
  </>;
}
function SkipStop({ s, onClose, onDone }: { s: any; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState(''); const { busy, run } = useAction();
  return <Modal title={`Skip: ${s.title}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || reason.trim().length < 3} onClick={() => void run(() => api.post(`/api/hr/field-me/beat/stops/${s.id}/skip`, { reason }).then(() => { onDone(); onClose(); }), 'Skipped. HR can see the reason.')}>Skip stop</button></>}>
    <Field label="Why?"><input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. School closed for exams" /></Field>
  </Modal>;
}

// ================================================================== 9 + 13. my team (reporting managers)
export function MyTeam() {
  const q = useFetch(() => api.get('/api/hr/field-me/team').then((r) => r.data), []); const ap = useFetch(() => api.get('/api/hr/my/team-approvals').then((r) => r.data), []);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { const t = setInterval(() => q.reload(), 60_000); return () => clearInterval(t); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return <>
    <HrBand title="My team" sub="For reporting managers: where your direct reports are while checked in, their plan for today and what waits for your approval. You see only people who report to you." />
    <Async q={q}>{(d: any) => !d.people.length ? <Empty icon="👥" title="Nobody reports to you">HR sets each employee's reporting manager on their profile.</Empty> : <div className="stack">
      <div className="card" style={{ padding: 8 }}><TileMap height={360} fitKey={String(d.people.length)} areas={d.areas.map((a: any) => ({ points: a.polygon.map(([lat, lng]: number[]) => ({ lat, lng })), color: a.color ?? HR_RED, label: a.name }))}
        markers={d.people.filter((p: any) => p.last).map((p: any): MapMarker => ({ id: p.user_id, lat: p.last.lat, lng: p.last.lng, color: p.status === 'moving' ? '#16a34a' : p.status === 'stopped' ? '#2563eb' : '#f59e0b', label: p.full_name.split(' ').map((x: string) => x[0]).join('').slice(0, 2), title: p.full_name, onClick: () => setOpen(p.user_id) }))} /></div>
      <div className="card card-pad"><table className="t"><thead><tr><th>Person</th><th>Now</th><th>Today</th><th>Plan</th><th /></tr></thead><tbody>
        {d.people.map((p: any) => { const b = d.beats.find((x: any) => x.user_id === p.user_id); return <tr key={p.user_id}>
          <td>{p.full_name}<div className="muted small">{p.designation ?? ''}</div></td><td>{p.track_on ? <Badge>{p.status.replace('_', ' ')}</Badge> : <span className="muted">Not tracked</span>}{p.visit ? <div className="small">At {p.visit.client_name}</div> : null}</td>
          <td>{p.today.km} km{p.checked_in ? ` · in at ${time(p.checked_in.check_in_at)}` : ''}</td><td>{b ? `${b.done}/${b.total} done${b.skipped ? `, ${b.skipped} skipped` : ''}` : '—'}</td>
          <td className="right">{p.track_on && <button className="btn sm" onClick={() => setOpen(p.user_id)}>Route</button>}</td></tr>; })}</tbody></table></div>
      {open && <TeamDay userId={open} onClose={() => setOpen(null)} />}
    </div>}</Async>
    <Async q={ap}>{(a: any) => a.reports > 0 && <TeamApprovals a={a} onDone={ap.reload} />}</Async>
  </>;
}
function TeamDay({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [d, setD] = useState(todayYmd()); const q = useFetch(() => api.get(`/api/hr/field-me/team/day/${userId}?date=${d}`).then((r) => r.data), [userId, d]);
  return <Modal wide title="Route for the day" onClose={onClose}>
    <input type="date" className="input" style={{ width: 170, marginBottom: 8 }} max={todayYmd()} value={d} onChange={(e) => setD(e.target.value)} aria-label="Day" />
    <Async q={q}>{(r: any) => <><p style={{ marginTop: 0 }}><b>{r.employee?.full_name}</b>: {r.km} km · {r.visits.length} visit(s)</p>
      <TileMap height={360} fitKey={`${d}${r.path.length}`} lines={[{ points: r.path.filter((p: any) => !p.mock), color: HR_RED }]} markers={r.visits.filter((v: any) => v.lat != null).map((v: any) => ({ id: v.id, lat: Number(v.lat), lng: Number(v.lng), color: '#2563eb', label: 'V', title: v.client_name }))} />
      <p className="muted small">Your view of this route is recorded, as HR's is.</p></>}</Async>
  </Modal>;
}
function TeamApprovals({ a, onDone }: { a: any; onDone: () => void }) {
  const { busy, run } = useAction();
  const decide = (kind: 'leaves' | 'requests', id: string, decision: 'approved' | 'rejected') => void run(async () => {
    const r = await api.post(`/api/hr/${kind}/${id}/decide`, { decision }); onDone(); if (r.data?.warning) window.alert(r.data.warning);
  }, decision === 'approved' ? 'Approved' : 'Rejected');
  return <div className="card card-pad" style={{ marginTop: 12 }}><h3 style={{ marginTop: 0 }}>Waiting for your approval</h3>
    {!a.enabled ? <p className="muted small">HR decides leave and requests for now. HR can let reporting managers approve in HRMS → People rules.</p> : <>
      {!a.leaves.length && !a.requests.length && <p className="muted">Nothing waiting.</p>}
      <table className="t"><tbody>
        {a.leaves.map((l: any) => <tr key={l.id}><td><b>{l.full_name}</b><div className="muted small">{LEAVE_LABEL[l.leave_type]} · {fmtDate(l.from_date)}{l.to_date !== l.from_date ? ` – ${fmtDate(l.to_date)}` : ''} ({l.days} day{Number(l.days) === 1 ? '' : 's'}) · {l.reason}</div></td>
          <td className="right"><button className="btn sm primary" style={red} disabled={busy} onClick={() => decide('leaves', l.id, 'approved')}>Approve</button> <button className="btn sm" disabled={busy} onClick={() => decide('leaves', l.id, 'rejected')}>Reject</button></td></tr>)}
        {a.requests.map((r: any) => <tr key={r.id}><td><b>{r.full_name}</b><div className="muted small">{r.kind.replace('_', ' ')} · {fmtDate(r.work_date)}{r.check_in ? ` · ${r.check_in}–${r.check_out ?? ''}` : ''} · {r.reason}</div></td>
          <td className="right"><button className="btn sm primary" style={red} disabled={busy} onClick={() => decide('requests', r.id, 'approved')}>Approve</button> <button className="btn sm" disabled={busy} onClick={() => decide('requests', r.id, 'rejected')}>Reject</button></td></tr>)}
      </tbody></table></>}
  </div>;
}

// ================================================================== 11 + 12. my roster, swaps and the team's leave
export function MyRoster() {
  const [from, setFrom] = useState(todayYmd()); const q = useFetch(() => api.get(`/api/hr/my/roster?from=${from}&to=${addDays(from, 13)}`).then((r) => r.data), [from]);
  const [ask, setAsk] = useState<string | null>(null); const { busy, run } = useAction(); const [month, setMonth] = useState(thisMonth());
  const cal = useFetch(() => api.get(`/api/hr/my/leave-calendar?month=${month}`).then((r) => r.data), [month]);
  return <>
    <HrBand title="My roster" sub="Your shifts for the next two weeks, shift swaps with colleagues, and who in your team is on leave." />
    <Async q={q}>{(d: any) => { const shift = (id: string | undefined) => (id === 'off' ? null : d.shifts.find((s: any) => s.id === id));
      return <div className="stack">
        <div className="row gap-s"><button className="btn sm" onClick={() => setFrom(addDays(from, -14))}>← Earlier</button><button className="btn sm" onClick={() => setFrom(todayYmd())}>Today</button><button className="btn sm" onClick={() => setFrom(addDays(from, 14))}>Later →</button></div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 8 }}>
          {d.days.map((day: string) => { const c = d.me?.cells[day]; const s = shift(c);
            return <div key={day} className="card card-pad" style={{ padding: 10, borderTop: `4px solid ${c === 'off' ? '#94a3b8' : s?.color ?? '#e2e8f0'}` }}>
              <div className="muted small">{dayName(day)}</div>
              <b>{c === 'off' ? 'Day off' : s ? s.name : 'Usual shift'}</b><div className="small">{s ? `${s.start_time}–${s.end_time}` : c === 'off' ? '' : d.me ? `${d.me.shift_start}–${d.me.shift_end}` : ''}</div>
              {c && day >= todayYmd() && <button className="btn sm" style={{ marginTop: 4 }} onClick={() => setAsk(day)}>Ask to swap</button>}</div>; })}
        </div>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Swaps</h3>
          {!d.swaps.length && <p className="muted">No swaps yet. Only rostered days can be swapped; HR approves after your colleague agrees.</p>}
          <table className="t"><tbody>{d.swaps.map((w: any) => { const mine = w.from_user_id === d.me?.user_id; return <tr key={w.id}>
            <td>{fmtDate(w.work_date)}</td><td>{mine ? `You asked ${w.to_name}` : `${w.from_name} asked you`}<div className="muted small">{w.reason}</div></td><td><Badge tone={w.status === 'approved' ? 'ok' : ['declined', 'rejected'].includes(w.status) ? 'bad' : 'warn'}>{w.status === 'asked' ? 'Waiting for colleague' : w.status === 'agreed' ? 'Waiting for HR' : w.status}</Badge></td>
            <td className="right">{!mine && w.status === 'asked' && <><button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(() => api.post(`/api/hr/my/swaps/${w.id}/answer`, { agree: true }).then(q.reload), 'Agreed. HR will approve.')}>Agree</button> <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/my/swaps/${w.id}/answer`, { agree: false }).then(q.reload), 'Declined')}>Decline</button></>}
              {mine && ['asked', 'agreed'].includes(w.status) && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/my/swaps/${w.id}/cancel`).then(q.reload), 'Cancelled')}>Cancel</button>}</td></tr>; })}</tbody></table></div>
        {ask && <AskSwap day={ask} colleagues={d.colleagues} onClose={() => setAsk(null)} onDone={q.reload} />}
      </div>; }}</Async>
    <div className="card card-pad" style={{ marginTop: 12 }}><div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>Team leave{cal.data?.department ? `: ${cal.data.department}` : ''}</h3><input type="month" className="input" style={{ width: 160 }} value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" /></div>
      <Async q={cal}>{(c: any) => <LeaveGrid days={c.days} />}</Async></div>
  </>;
}
function AskSwap({ day, colleagues, onClose, onDone }: { day: string; colleagues: any[]; onClose: () => void; onDone: () => void }) {
  const [to, setTo] = useState(''); const [reason, setReason] = useState(''); const { busy, run } = useAction();
  return <Modal title={`Swap ${dayName(day)}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !to || reason.trim().length < 3} onClick={() => void run(() => api.post('/api/hr/my/swaps', { to_user_id: to, work_date: day, reason }).then(() => { onDone(); onClose(); }), 'Asked. Your colleague is told.')}>Ask</button></>}>
    <div className="stack"><Field label="Swap with"><select className="input" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a colleague…</option>{colleagues.map((c) => <option key={c.user_id} value={c.user_id}>{c.full_name}</option>)}</select></Field>
      <Field label="Reason"><input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <p className="muted small" style={{ margin: 0 }}>You take their shift that day and they take yours. Both of you must be on the roster that day.</p></div>
  </Modal>;
}
/** A month of leave: names per day (and type and status for HR). */
export function LeaveGrid({ days, warnAt }: { days: any[]; warnAt?: number }) {
  const first = new Date(`${days[0]?.date}T00:00:00Z`).getUTCDay(); const pad = (first + 6) % 7;
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4, marginTop: 8 }}>
    {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => <div key={x} className="muted small" style={{ textAlign: 'center' }}>{x}</div>)}
    {Array.from({ length: pad }, (_, i) => <div key={`p${i}`} />)}
    {days.map((d) => <div key={d.date} style={{ minHeight: 64, border: '1px solid #e2e8f0', borderRadius: 6, padding: 4, background: d.holiday ? '#f1f5f9' : warnAt && d.away.length >= warnAt ? '#fff1f0' : undefined }}>
      <div className="small"><b>{Number(d.date.slice(8))}</b>{d.holiday ? <span className="muted"> {d.holiday}</span> : null}</div>
      {d.away.slice(0, 4).map((a: any, i: number) => <div key={i} className="small" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', opacity: a.status === 'pending' ? 0.6 : 1 }} title={`${a.full_name}${a.leave_type ? ` · ${LEAVE_LABEL[a.leave_type]}` : ''}${a.status === 'pending' ? ' (waiting)' : ''}`}>
        {a.full_name.split(' ')[0]}{a.half_day ? ' ½' : ''}{a.status === 'pending' ? ' ?' : ''}</div>)}
      {d.away.length > 4 && <div className="muted small">+{d.away.length - 4} more</div>}
    </div>)}
  </div>;
}

// ================================================================== 14. my tax declaration and yearly statement
const fyNow = () => { const m = thisMonth(); const y = Number(m.slice(0, 4)); const s = Number(m.slice(5)) >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
export function MyTax() {
  const [fy, setFy] = useState(fyNow()); const q = useFetch(() => api.get(`/api/hr/my/tax?fy=${fy}`).then((r) => r.data), [fy]);
  const prev = (() => { const s = Number(fyNow().slice(0, 4)) - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; })();
  return <>
    <HrBand title="My tax" sub="Choose the new or old tax regime and, for the old one, declare your investments with proof. Payroll uses this to estimate the tax taken from your salary." />
    <div className="row gap-s" style={{ marginBottom: 8 }}><select className="input" style={{ width: 140 }} value={fy} onChange={(e) => setFy(e.target.value)} aria-label="Financial year"><option value={fyNow()}>FY {fyNow()}</option><option value={prev}>FY {prev}</option></select>
      <button className="btn" onClick={() => void api.getFile(`/api/hr/my/statement?fy=${fy}`, `salary-tds-statement-${fy}.pdf`)}>Download yearly salary & TDS statement</button></div>
    <Async q={q}>{(d: any) => <TaxForm key={`${fy}${d.status}`} d={d} fy={fy} onDone={q.reload} />}</Async>
    <p className="muted small">The yearly statement is a summary from payroll here. It is not Form 16: your employer issues Form 16 from the TRACES portal.</p>
  </>;
}
function TaxForm({ d, fy, onDone }: { d: any; fy: string; onDone: () => void }) {
  const locked = d.status === 'verified'; const [regime, setRegime] = useState<string>(d.regime);
  const [items, setItems] = useState<any[]>(d.items.map((i: any) => ({ ...i, declared: String(i.declared) }))); const { busy, run } = useAction();
  const save = (submit: boolean) => run(async () => { await api.put('/api/hr/my/tax', { fy, regime, submit, items: regime === 'old' ? items.filter((i) => i.label?.trim()).map((i) => ({ id: i.id, section: i.section, label: i.label, declared: Number(i.declared || 0) })) : [] }); onDone(); }, submit ? 'Sent to HR' : 'Saved');
  return <div className="card card-pad">
    <div className="row gap-s wrap" style={{ alignItems: 'center' }}><b>Status:</b> <Badge tone={d.status === 'verified' ? 'ok' : d.status === 'submitted' ? 'info' : ''}>{d.status === 'none' ? 'Not started (new regime is used)' : d.status === 'draft' ? 'Draft' : d.status === 'submitted' ? 'With HR' : 'Checked by HR'}</Badge></div>
    <div className="row gap-s" style={{ margin: '10px 0' }}>
      <label className="row gap-s"><input type="radio" disabled={locked} checked={regime === 'new'} onChange={() => setRegime('new')} /> New regime (lower rates, few deductions)</label>
      <label className="row gap-s"><input type="radio" disabled={locked} checked={regime === 'old'} onChange={() => setRegime('old')} /> Old regime (with deductions below)</label></div>
    {regime === 'old' && <><table className="t"><thead><tr><th>Section</th><th>What</th><th>Amount ₹</th><th>HR allowed</th><th>Proof</th><th /></tr></thead><tbody>
      {items.map((i, k) => <tr key={i.id ?? `n${k}`}>
        <td><select className="input" disabled={locked} value={i.section} onChange={(e) => setItems(items.map((x, j) => (j === k ? { ...x, section: e.target.value } : x)))} aria-label="Section">{d.sections.map((s: any) => <option key={s.key} value={s.key}>{s.label}{s.cap ? ` (max ${fmtMoney(s.cap)})` : ''}</option>)}</select></td>
        <td><input className="input" disabled={locked} maxLength={160} value={i.label} onChange={(e) => setItems(items.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)))} aria-label="What" placeholder="e.g. PPF" /></td>
        <td><input className="input" style={{ width: 110 }} disabled={locked} inputMode="decimal" value={i.declared} onChange={(e) => setItems(items.map((x, j) => (j === k ? { ...x, declared: e.target.value.replace(/[^\d.]/g, '') } : x)))} aria-label="Amount" /></td>
        <td>{i.allowed != null ? fmtMoney(i.allowed) : '—'}</td>
        <td>{i.proof_file_id ? <button className="btn sm" onClick={() => void openHrFile(i.proof_file_id, i.proof_name ?? 'proof')}>{i.proof_name ?? 'View'}</button> : i.id && !locked ? <FilePick sm label="Upload" busy={busy} onFile={(f) => void run(async () => { await api.upload2(`/api/hr/my/tax/items/${i.id}/proof?name=${encodeURIComponent(f.name || 'proof.pdf')}`, f); onDone(); }, 'Proof uploaded')} /> : <span className="muted small">{locked ? '—' : 'Save first'}</span>}</td>
        <td>{!locked && <button className="btn sm" aria-label="Remove" onClick={() => setItems(items.filter((_, j) => j !== k))}>✕</button>}</td></tr>)}</tbody></table>
      {!locked && <button className="btn sm" style={{ marginTop: 6 }} onClick={() => setItems([...items, { section: '80C', label: '', declared: '' }])}>+ Add an investment</button>}</>}
    {!locked ? <div className="row gap-s" style={{ marginTop: 10 }}><button className="btn" disabled={busy} onClick={() => void save(false)}>Save draft</button><button className="btn primary" style={red} disabled={busy} onClick={() => void save(true)}>Send to HR</button></div>
      : <p className="muted small">HR checked this on {fmtDate(d.verified_at)}. Ask HR to reopen it if something changed.</p>}
  </div>;
}

// ================================================================== 16. my targets
export function MyTargets() {
  const [m, setM] = useState(thisMonth()); const q = useFetch(() => api.get(`/api/hr/my/targets?month=${m}`).then((r) => r.data), [m]);
  return <>
    <HrBand title="My targets" sub="Your targets for the month. Progress is counted from your visits, demos, enrolments and leads in the system." />
    <input type="month" className="input" style={{ width: 170, marginBottom: 8 }} value={m} onChange={(e) => setM(e.target.value)} aria-label="Month" />
    <Async q={q}>{(d: any) => !d.rows.length ? <Empty icon="🎯" title="No targets this month">HR sets targets for each month.</Empty> : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
      {d.rows.map((t: any) => <div key={t.id} className="card card-pad"><div className="muted small">{t.metric_label}</div><div style={{ fontSize: 26, fontWeight: 800 }}>{t.achieved} <span className="muted" style={{ fontSize: 16 }}>/ {t.target}</span></div>
        <div style={{ height: 8, background: '#f1f5f9', borderRadius: 4, overflow: 'hidden', margin: '6px 0' }}><div style={{ width: `${Math.min(t.pct, 100)}%`, height: '100%', background: t.pct >= 100 ? '#16a34a' : HR_RED }} /></div>
        <div className="small">{t.pct}%{t.incentive !== 'none' ? ` · incentive ${t.incentive === 'flat' ? `${fmtMoney(t.amount)} on reaching the target` : `${fmtMoney(t.amount)} each`} · earned so far ${fmtMoney(t.earned)}` : ''}{t.settled ? ' · added to payroll' : ''}</div></div>)}
    </div>}</Async>
  </>;
}

// ================================================================== 17. surveys
export function MySurveys() {
  const q = useFetch(() => api.get('/api/hr/my/surveys').then((r) => r.data), []); const [open, setOpen] = useState<any>(null);
  return <>
    <HrBand title="Surveys" sub="Short surveys from HR. Anonymous surveys never store who answered, and HR sees results only once at least three people have answered." />
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="🗳️" title="No open surveys" /> : <div className="card card-pad"><table className="t"><tbody>{rows.map((s) => <tr key={s.id}>
      <td><b>{s.title}</b><div className="muted small">{s.questions.length} question(s){s.anonymous ? ' · anonymous' : ' · your name is shown to HR'}{s.closes_on ? ` · closes ${fmtDate(s.closes_on)}` : ''}</div></td>
      <td className="right">{s.done ? <Badge tone="ok">Answered</Badge> : <button className="btn sm primary" style={red} onClick={() => setOpen(s)}>Answer</button>}</td></tr>)}</tbody></table></div>}</Async>
    {open && <AnswerSurvey s={open} onClose={() => setOpen(null)} onDone={q.reload} />}
  </>;
}
function AnswerSurvey({ s, onClose, onDone }: { s: any; onClose: () => void; onDone: () => void }) {
  const [a, setA] = useState<Record<string, string | number>>({}); const { busy, run } = useAction();
  return <Modal title={s.title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy} onClick={() => void run(() => api.post(`/api/hr/my/surveys/${s.id}`, { answers: a }).then(() => { onDone(); onClose(); }), 'Thank you')}>Send</button></>}>
    <div className="stack">{s.questions.map((q: any) => <Field key={q.key} label={q.text}>
      {q.type === 'enps' || q.type === 'scale' ? <div className="row gap-s wrap">{(q.type === 'enps' ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [1, 2, 3, 4, 5]).map((n) => <button key={n} type="button" className="btn sm" style={a[q.key] === n ? red : undefined} onClick={() => setA({ ...a, [q.key]: n })}>{n}</button>)}
        {q.type === 'enps' && <div className="muted small" style={{ width: '100%' }}>0 = not at all likely, 10 = extremely likely</div>}</div>
        : q.type === 'choice' ? <select className="input" value={String(a[q.key] ?? '')} onChange={(e) => setA({ ...a, [q.key]: e.target.value })}><option value="">—</option>{(q.options ?? []).map((o: string) => <option key={o}>{o}</option>)}</select>
        : <textarea className="input" rows={3} maxLength={2000} value={String(a[q.key] ?? '')} onChange={(e) => setA({ ...a, [q.key]: e.target.value })} />}
    </Field>)}{s.anonymous && <p className="muted small" style={{ margin: 0 }}>Anonymous: your name is not saved with your answers.</p>}</div>
  </Modal>;
}
