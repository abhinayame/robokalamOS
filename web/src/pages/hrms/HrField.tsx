import { useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { TileMap, type LatLng } from '../../components/TileMap';
import { Async, Badge, Empty, Field, Modal, Tabs, useAction, useFetch } from '../../components/ui';
import { fmtDate } from '../../format';
import { HR_RED, HrBand, todayYmd } from './HrSelf';

/** Phase 59, HR's side of field work: day plans (beats) per person, the form filled at the end of each kind of visit, areas (territories) and each employee's vehicle, area, branch, UAN, PAN and contract end. */
const red = { background: HR_RED, borderColor: HR_RED };
const PURPOSE: Record<string, string> = { meeting: 'Meeting', demo: 'Demo', workshop: 'Workshop', class: 'Class', delivery: 'Delivery', collection: 'Payment collection', follow_up: 'Follow-up', other: 'Other' };
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const useStaff = () => useFetch(() => api.get('/api/hr/field/employees').then((r) => r.data as any[]), []);

// ================================================================== 1. beat plans
export function HrBeats() {
  const [tab, setTab] = useState<'day' | 'report'>('day');
  return <>
    <HrBand title="Day plans" sub="Plan which schools, families and places each field employee visits on a day. They see it on My plan, get a prompt when they arrive, and each visit ticks off its stop." />
    <Tabs tabs={[{ id: 'day', label: 'Plans by day' }, { id: 'report', label: 'Planned vs done' }]} value={tab} onChange={setTab} />
    {tab === 'day' ? <BeatDay /> : <BeatReport />}
  </>;
}
function BeatDay() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [d, setD] = useState(todayYmd());
  const q = useFetch(() => api.get(`/api/hr/field/beats?date=${d}`).then((r) => r.data), [d]); const staff = useStaff();
  const [edit, setEdit] = useState<any>(null); const [copy, setCopy] = useState<any>(null); const { busy, run } = useAction();
  return <div className="stack">
    <div className="row gap-s wrap"><button className="btn sm" onClick={() => setD(addDays(d, -1))}>←</button><input type="date" className="input" style={{ width: 170 }} value={d} onChange={(e) => setD(e.target.value)} aria-label="Day" /><button className="btn sm" onClick={() => setD(addDays(d, 1))}>→</button>
      {manage && <button className="btn primary" style={red} onClick={() => setEdit({ user_id: '', beat_date: d, note: '', stops: [] })}>+ Plan a day</button>}</div>
    <Async q={q}>{(r: any) => !r.beats.length ? <Empty icon="🗺️" title={`No plans for ${fmtDate(d)}`}>{manage ? 'Plan a day for a field employee.' : ''}</Empty> : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12 }}>
      {r.beats.map((b: any) => <div key={b.id} className="card card-pad">
        <div className="row" style={{ justifyContent: 'space-between' }}><b>{b.full_name}</b><Badge tone={b.done === b.total ? 'ok' : ''}>{b.done}/{b.total} done{b.skipped ? `, ${b.skipped} skipped` : ''}</Badge></div>
        {b.note && <div className="muted small">{b.note}</div>}
        <ol className="small" style={{ margin: '6px 0', paddingLeft: 18 }}>{b.stops.map((s: any) => <li key={s.id}>{s.title} <span className="muted">· {PURPOSE[s.purpose]}{s.status !== 'planned' ? ` · ${s.status === 'done' ? 'done' : s.status === 'skipped' ? `skipped: ${s.skipped_reason}` : 'on visit'}` : ''}</span></li>)}</ol>
        {manage && <div className="row gap-s"><button className="btn sm" onClick={() => setEdit({ ...b, stops: b.stops.filter((s: any) => s.status === 'planned'), kept: b.stops.filter((s: any) => s.status !== 'planned').length })}>Edit</button>
          <button className="btn sm" onClick={() => setCopy(b)}>Copy to other days</button>
          {b.stops.every((s: any) => s.status === 'planned') && <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm('Delete this plan?')) void run(() => api.del(`/api/hr/field/beats/${b.id}`).then(q.reload), 'Deleted'); }}>Delete</button>}</div>}
      </div>)}
    </div>}</Async>
    {edit && <BeatEditor b={edit} staff={staff.data ?? []} onClose={() => setEdit(null)} onDone={q.reload} />}
    {copy && <CopyBeat b={copy} onClose={() => setCopy(null)} />}
  </div>;
}
function BeatEditor({ b, staff, onClose, onDone }: { b: any; staff: any[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ user_id: b.user_id, beat_date: b.beat_date, note: b.note ?? '' });
  const [stops, setStops] = useState<any[]>(b.stops.map((s: any) => ({ partner_id: s.partner_id, learner_id: s.learner_id, location_id: s.location_id, title: s.title, purpose: s.purpose, lat: s.lat, lng: s.lng })));
  const [find, setFind] = useState(''); const picks = useFetch(() => (find.trim().length >= 2 ? api.get(`/api/hr/field/pickers?q=${encodeURIComponent(find.trim())}`).then((r) => r.data) : Promise.resolve(null)), [find]);
  const [free, setFree] = useState(''); const { busy, run } = useAction();
  const move = (i: number, d: number) => { const x = [...stops]; const [s] = x.splice(i, 1); x.splice(i + d, 0, s); setStops(x); };
  return <Modal wide title={b.id ? `Plan for ${b.full_name}, ${fmtDate(b.beat_date)}` : 'Plan a day'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !f.user_id || !stops.length}
    onClick={() => void run(() => api.put('/api/hr/field/beats', { ...f, note: f.note || null, stops: stops.map((s) => ({ partner_id: s.partner_id ?? null, learner_id: s.learner_id ?? null, location_id: s.location_id ?? null, title: s.title, purpose: s.purpose, lat: s.partner_id || s.location_id ? null : s.lat ?? null, lng: s.partner_id || s.location_id ? null : s.lng ?? null })) }).then(() => { onDone(); onClose(); }), 'Saved. They were told.')}>Save plan</button></>}>
    <div className="stack">
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
        <Field label="Employee"><select className="input" disabled={!!b.id} value={f.user_id} onChange={(e) => setF({ ...f, user_id: e.target.value })}><option value="">Choose…</option>{staff.map((p) => <option key={p.user_id} value={p.user_id}>{p.full_name}</option>)}</select></Field>
        <Field label="Day"><input type="date" className="input" disabled={!!b.id} value={f.beat_date} onChange={(e) => setF({ ...f, beat_date: e.target.value })} /></Field></div>
      <Field label="Note for the day (optional)"><input className="input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Kukatpally schools, collect cheques" /></Field>
      {b.kept ? <p className="muted small" style={{ margin: 0 }}>{b.kept} stop(s) already visited or skipped stay as they are.</p> : null}
      <table className="t"><tbody>{stops.map((s, i) => <tr key={i}><td style={{ width: 24 }}>{i + 1}</td><td><b>{s.title}</b><div className="muted small">{s.partner_id ? 'School' : s.learner_id ? 'Family' : s.location_id ? 'Work location' : 'Place'}{s.lat == null && !s.partner_id && !s.location_id ? ' · no map position' : ''}</div></td>
        <td><select className="input" value={s.purpose} onChange={(e) => setStops(stops.map((x, j) => (j === i ? { ...x, purpose: e.target.value } : x)))} aria-label="Purpose">{Object.entries(PURPOSE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
        <td className="right" style={{ whiteSpace: 'nowrap' }}><button className="btn sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Up">↑</button> <button className="btn sm" disabled={i === stops.length - 1} onClick={() => move(i, 1)} aria-label="Down">↓</button> <button className="btn sm" onClick={() => setStops(stops.filter((_, j) => j !== i))} aria-label="Remove">✕</button></td></tr>)}
        {!stops.length && <tr><td className="muted">No stops yet. Add schools, families or places below.</td></tr>}</tbody></table>
      <Field label="Add a school or family"><input className="input" placeholder="Type 2+ letters" value={find} onChange={(e) => setFind(e.target.value)} />
        {picks.data && <div className="small" style={{ maxHeight: 170, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8, marginTop: 4 }}>
          {picks.data.schools.map((x: any) => <div key={x.id} style={{ padding: '6px 8px', cursor: 'pointer' }} onClick={() => { setStops([...stops, { partner_id: x.id, title: x.name, purpose: 'meeting', lat: x.lat, lng: x.lng }]); setFind(''); }}>🏫 <b>{x.name}</b> <span className="muted">{x.address ?? ''}{x.lat == null ? ' · no map position' : ''}</span></div>)}
          {picks.data.families.map((x: any) => <div key={x.id} style={{ padding: '6px 8px', cursor: 'pointer' }} onClick={() => { setStops([...stops, { learner_id: x.id, title: x.full_name, purpose: 'follow_up' }]); setFind(''); }}>👪 <b>{x.full_name}</b></div>)}
          {!picks.data.schools.length && !picks.data.families.length && <div className="muted" style={{ padding: 6 }}>No match.</div>}</div>}</Field>
      <div className="row gap-s"><input className="input" maxLength={160} placeholder="Or any other place, e.g. Bank, Kukatpally" value={free} onChange={(e) => setFree(e.target.value)} />
        <button className="btn" disabled={free.trim().length < 2} onClick={() => { setStops([...stops, { title: free.trim(), purpose: 'other' }]); setFree(''); }}>Add</button></div>
    </div>
  </Modal>;
}
function CopyBeat({ b, onClose }: { b: any; onClose: () => void }) {
  const next = Array.from({ length: 14 }, (_, i) => addDays(b.beat_date, i + 1)); const [pick, setPick] = useState<string[]>([]); const { busy, run } = useAction();
  return <Modal title={`Copy ${b.full_name}'s plan`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !pick.length} onClick={() => void run(async () => {
    const r = await api.post(`/api/hr/field/beats/${b.id}/copy`, { dates: pick }); window.alert(`Copied to ${r.data.made.length} day(s).${r.data.skipped.length ? ` Skipped ${r.data.skipped.length} day(s) that already had a plan.` : ''}`); onClose(); })}>Copy</button></>}>
    <p className="small" style={{ marginTop: 0 }}>Copies the stops (not what was done) to the days you pick. Days that already have a plan are left alone.</p>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 6 }}>{next.map((d) => <label key={d} className="row gap-s small"><input type="checkbox" checked={pick.includes(d)} onChange={(e) => setPick(e.target.checked ? [...pick, d] : pick.filter((x) => x !== d))} /> {fmtDate(d)}</label>)}</div>
  </Modal>;
}
function BeatReport() {
  const [f, setF] = useState({ from: addDays(todayYmd(), -6), to: todayYmd() }); const q = useFetch(() => api.get(`/api/hr/field/beats/report?from=${f.from}&to=${f.to}`).then((r) => r.data), [f.from, f.to]);
  return <div className="card card-pad"><div className="row gap-s" style={{ marginBottom: 8 }}><input type="date" className="input" style={{ width: 170 }} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="From" /><input type="date" className="input" style={{ width: 170 }} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="To" /></div>
    <Async q={q}>{(rows: any[]) => !rows.length ? <p className="muted">No plans in these days.</p> : <table className="t"><thead><tr><th>Employee</th><th>Days planned</th><th>Stops</th><th>Done</th><th>Skipped</th><th>Missed</th><th>Done %</th></tr></thead><tbody>
      {rows.map((r) => <tr key={r.user_id}><td>{r.full_name}</td><td>{r.days}</td><td>{r.planned}</td><td>{r.done}</td><td>{r.skipped}</td><td>{r.missed ? <Badge tone="bad">{r.missed}</Badge> : 0}</td><td><b>{r.done_pct ?? '—'}{r.done_pct != null ? '%' : ''}</b></td></tr>)}</tbody></table>}</Async>
    <p className="muted small" style={{ marginBottom: 0 }}>Missed = planned stops neither visited nor skipped with a reason.</p></div>;
}

// ================================================================== 4, 8 and people extras
export function HrFieldSetup() {
  const [tab, setTab] = useState<'forms' | 'areas' | 'people'>('forms');
  return <>
    <HrBand title="Field setup" sub="The questions asked when a visit ends, the areas field staff work in, and each employee's vehicle, area, branch and statutory numbers." />
    <Tabs tabs={[{ id: 'forms', label: 'Visit forms' }, { id: 'areas', label: 'Areas' }, { id: 'people', label: 'People' }]} value={tab} onChange={setTab} />
    {tab === 'forms' && <VisitForms />}{tab === 'areas' && <Areas />}{tab === 'people' && <People />}
  </>;
}
function VisitForms() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/field/forms').then((r) => r.data as any[]), []); const [p, setP] = useState('demo');
  return <Async q={q}>{(rows) => { const cur = rows.find((r) => r.purpose === p); return <div className="card card-pad">
    <div className="row gap-s wrap" style={{ marginBottom: 8 }}>{Object.entries(PURPOSE).map(([k, l]) => <button key={k} className="btn sm" style={k === p ? red : undefined} onClick={() => setP(k)}>{l}{rows.find((r) => r.purpose === k && r.fields.length) ? ' ✓' : ''}</button>)}</div>
    <FormEditor key={p} purpose={p} init={cur} manage={manage} onDone={q.reload} /></div>; }}</Async>;
}
function FormEditor({ purpose, init, manage, onDone }: { purpose: string; init: any; manage: boolean; onDone: () => void }) {
  const [fields, setFields] = useState<any[]>((init?.fields ?? []).map((x: any) => ({ ...x, saved: true, options: (x.options ?? []).join(', ') }))); const [active, setActive] = useState(init ? !!init.active : true); const { busy, run } = useAction();
  const keyOf = (l: string) => l.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'q$1').slice(0, 40) || 'q';
  const set = (i: number, k: string, v: unknown) => setFields(fields.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  return <div className="stack">
    <p className="muted small" style={{ margin: 0 }}>Questions shown when a <b>{PURPOSE[purpose]}</b> visit ends. Required questions must be answered before the visit can end.</p>
    {fields.map((x, i) => <div key={i} className="row gap-s wrap">
      <input className="input" style={{ flex: 2 }} disabled={!manage} maxLength={120} value={x.label} onChange={(e) => setFields(fields.map((y, j) => (j === i ? { ...y, label: e.target.value, key: y.saved ? y.key : keyOf(e.target.value) } : y)))} placeholder="Question" aria-label="Question" />
      <select className="input" style={{ width: 120 }} disabled={!manage} value={x.type} onChange={(e) => set(i, 'type', e.target.value)} aria-label="Answer type"><option value="text">Text</option><option value="number">Number</option><option value="yesno">Yes / no</option><option value="choice">Choice</option></select>
      {x.type === 'choice' && <input className="input" style={{ flex: 2 }} disabled={!manage} value={x.options} onChange={(e) => set(i, 'options', e.target.value)} placeholder="Options, separated by commas" aria-label="Options" />}
      <label className="row gap-s small"><input type="checkbox" disabled={!manage} checked={!!x.required} onChange={(e) => set(i, 'required', e.target.checked)} /> Required</label>
      {manage && <button className="btn sm" onClick={() => setFields(fields.filter((_, j) => j !== i))} aria-label="Remove">✕</button>}</div>)}
    {manage && <div className="row gap-s"><button className="btn sm" onClick={() => setFields([...fields, { key: '', label: '', type: 'text', options: '', required: false }])}>+ Add a question</button>
      <label className="row gap-s small"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> In use</label>
      <button className="btn primary" style={red} disabled={busy} onClick={() => void run(() => api.put(`/api/hr/field/forms/${purpose}`, { active, fields: fields.filter((x) => x.label.trim()).map((x) => ({ key: x.key || keyOf(x.label), label: x.label.trim(), type: x.type, required: !!x.required, ...(x.type === 'choice' ? { options: String(x.options).split(',').map((o: string) => o.trim()).filter(Boolean) } : {}) })) }).then(onDone), 'Saved')}>Save form</button></div>}
  </div>;
}
function Areas() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/field/areas').then((r) => r.data as any[]), []);
  const [draw, setDraw] = useState<{ id?: string; name: string; color: string; points: LatLng[] } | null>(null); const { busy, run } = useAction();
  const toPts = (poly: number[][]) => poly.map(([lat, lng]) => ({ lat: lat!, lng: lng! }));
  return <Async q={q}>{(rows) => <div className="stack">
    <div className="card" style={{ padding: 8 }}>
      <TileMap height={440} fitKey={`${rows.length}${draw ? 'd' : ''}`} onMapClick={draw ? (p) => setDraw({ ...draw, points: [...draw.points, p] }) : undefined}
        areas={[...rows.filter((r) => r.id !== draw?.id).map((r) => ({ points: toPts(r.polygon), color: r.color, label: r.name })), ...(draw ? [{ points: draw.points, color: draw.color }] : [])]}
        markers={draw ? draw.points.map((p, i) => ({ id: `p${i}`, lat: p.lat, lng: p.lng, color: draw.color, size: 14, title: `Corner ${i + 1}` })) : []} />
      {draw ? <div className="row gap-s wrap" style={{ padding: '8px 4px 0' }}>
        <input className="input" style={{ width: 200 }} maxLength={80} value={draw.name} onChange={(e) => setDraw({ ...draw, name: e.target.value })} placeholder="Area name, e.g. West zone" aria-label="Area name" />
        <input type="color" value={draw.color} onChange={(e) => setDraw({ ...draw, color: e.target.value })} aria-label="Colour" />
        <span className="muted small">Tap the map to add corners ({draw.points.length} so far, at least 3).</span>
        <button className="btn sm" disabled={!draw.points.length} onClick={() => setDraw({ ...draw, points: draw.points.slice(0, -1) })}>Undo corner</button>
        <button className="btn sm" onClick={() => setDraw(null)}>Cancel</button>
        <button className="btn sm primary" style={red} disabled={busy || draw.points.length < 3 || draw.name.trim().length < 2} onClick={() => void run(async () => {
          const body = { name: draw.name.trim(), color: draw.color, polygon: draw.points.map((p) => [Number(p.lat.toFixed(6)), Number(p.lng.toFixed(6))]) };
          if (draw.id) await api.put(`/api/hr/field/areas/${draw.id}`, body); else await api.post('/api/hr/field/areas', body); setDraw(null); q.reload(); }, 'Area saved')}>Save area</button></div>
        : manage && <div style={{ padding: '8px 4px 0' }}><button className="btn primary" style={red} onClick={() => setDraw({ name: '', color: '#2563eb', points: [] })}>+ Draw an area</button></div>}
    </div>
    <div className="card card-pad"><p className="muted small" style={{ marginTop: 0 }}>Give each field employee an area in the People tab. When the live location of someone checked in is outside their area twice in a row, HR is told once that day and it shows on their route.</p>
      {!rows.length ? <p className="muted">No areas yet.</p> : <table className="t"><tbody>{rows.map((r) => <tr key={r.id}><td><span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: r.color, marginRight: 6 }} /><b>{r.name}</b></td><td>{r.people} people</td>
        <td className="right">{manage && <><button className="btn sm" onClick={() => setDraw({ id: r.id, name: r.name, color: r.color, points: toPts(r.polygon) })}>Redraw</button> <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm(`Delete ${r.name}? People in it will have no area.`)) void run(() => api.del(`/api/hr/field/areas/${r.id}`).then(q.reload), 'Deleted'); }}>Delete</button></>}</td></tr>)}</tbody></table>}</div>
  </div>}</Async>;
}
const VEH: Record<string, string> = { two_wheeler: 'Two-wheeler', car: 'Car', public: 'Bus / auto / train', none: 'No allowance' };
function People() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useStaff(); const areas = useFetch(() => api.get('/api/hr/field/areas').then((r) => r.data as any[]), []);
  const branches = useFetch(() => api.get('/api/branches').then((r) => r.data as any[]), []); const [edit, setEdit] = useState<any>(null);
  return <Async q={q}>{(rows) => <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Vehicle</th><th>Area</th><th>Branch</th><th>UAN</th><th>PAN</th><th>Contract ends</th><th /></tr></thead><tbody>
    {rows.map((p) => <tr key={p.user_id}><td>{p.full_name}<div className="muted small">{p.employee_code}</div></td><td>{p.vehicle_type ? VEH[p.vehicle_type] : <span className="muted">Not set</span>}</td>
      <td>{areas.data?.find((a) => a.id === p.territory_id)?.name ?? '—'}</td><td>{branches.data?.find((b) => b.id === p.branch_id)?.name ?? '—'}</td><td>{p.uan ?? <span className="muted">—</span>}</td><td>{p.pan ?? '—'}</td><td>{p.contract_end ? fmtDate(p.contract_end) : '—'}</td>
      <td className="right">{manage && <button className="btn sm" onClick={() => setEdit(p)}>Edit</button>}</td></tr>)}</tbody></table>
    <p className="muted small" style={{ marginBottom: 0 }}>The vehicle decides the travel allowance rate. The branch puts this person's salary on that branch in Branch comparison. The UAN is needed for the PF ECR file. Contract end and document expiry dates send reminders.</p>
    {edit && <PersonEdit p={edit} areas={areas.data ?? []} branches={branches.data ?? []} onClose={() => setEdit(null)} onDone={q.reload} />}</div>}</Async>;
}
function PersonEdit({ p, areas, branches, onClose, onDone }: { p: any; areas: any[]; branches: any[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ vehicle_type: p.vehicle_type ?? '', territory_id: p.territory_id ?? '', branch_id: p.branch_id ?? '', uan: p.uan ?? '', pan: p.pan ?? '', contract_end: p.contract_end ?? '' }); const { busy, run } = useAction();
  return <Modal title={p.full_name} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy} onClick={() => void run(() => api.put(`/api/hr/field/employees/${p.user_id}`, {
    vehicle_type: f.vehicle_type || null, territory_id: f.territory_id || null, branch_id: f.branch_id || null, uan: f.uan || null, pan: f.pan || null, contract_end: f.contract_end || null }).then(() => { onDone(); onClose(); }), 'Saved')}>Save</button></>}>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <Field label="Vehicle for work travel"><select className="input" value={f.vehicle_type} onChange={(e) => setF({ ...f, vehicle_type: e.target.value })}><option value="">Not set (usual rate)</option>{Object.entries(VEH).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="Area"><select className="input" value={f.territory_id} onChange={(e) => setF({ ...f, territory_id: e.target.value })}><option value="">None</option>{areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
      <Field label="Branch"><select className="input" value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}><option value="">None (head office)</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
      <Field label="Contract ends"><input type="date" className="input" value={f.contract_end} onChange={(e) => setF({ ...f, contract_end: e.target.value })} /></Field>
      <Field label="UAN (PF)" hint="12 digits"><input className="input" inputMode="numeric" maxLength={12} value={f.uan} onChange={(e) => setF({ ...f, uan: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="PAN"><input className="input" maxLength={10} value={f.pan} onChange={(e) => setF({ ...f, pan: e.target.value.toUpperCase() })} /></Field>
    </div>
  </Modal>;
}
