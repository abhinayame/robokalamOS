import { useEffect, useState } from 'react';
import { api, friendly } from '../api';
import { Modal, useFetch, useToast } from '../components/ui';

/**
 * Phase 55, on the School workshops page:
 * - ResultsModal: per school, students → certificates → parents who wrote → enquiries → joined (counted from records).
 * - PlacesModal: where trainers start from and where schools are (pasted Google Maps links), and the per-km travel rate.
 * - TrainerSuggest: inside the workshop form, free trainers for the day, nearest first.
 */
const pct = (v: number | null) => (v == null ? '—' : `${v}%`);
export function ResultsModal({ close }: { close: () => void }) {
  const [from, setFrom] = useState(() => new Date(Date.now() - 180 * 86_400_000).toISOString().slice(0, 10));
  const q = useFetch(() => api.get(`/api/workshops/extras/results?from=${from}`).then((r) => r.data), [from]);
  const t = q.data?.totals;
  return <Modal title="📈 Workshop results by school" onClose={close} wide><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><span className="rk-mini">Workshops since</span><input className="rk-input rk-sm" type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ maxWidth: 170 }} />
      <span className="rk-hint">Counted from records: certificates issued, parents who wrote on WhatsApp, enquiries made from those chats, and enquiries that were enrolled.</span></div>
    {q.error ? <div className="rk-alert bad">{friendly(q.error)}</div> : null}
    {t && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{[['Workshops', t.workshops], ['Students', t.students], ['Certificates', t.certificates], ['Parents wrote', t.parents_wrote], ['Enquiries', t.enquiries], ['Joined', t.joined], ['Join rate', pct(t.join_rate)]].map(([l, v]) =>
      <div key={String(l)} className="rk-card" style={{ padding: '8px 12px', minWidth: 96 }}><div className="rk-hint">{l}</div><b style={{ fontSize: 20 }}>{v}</b></div>)}</div>}
    <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}><table className="rk-table"><thead><tr><th>School</th><th>Workshops</th><th>Students</th><th>Certificates</th><th>Parents wrote</th><th>Enquiries</th><th>Joined</th><th>Join rate</th></tr></thead>
      <tbody>{(q.data?.schools ?? []).map((s: any) => <tr key={s.partner_id ?? s.school}><td><b>{s.school}</b>{s.last_date && <div className="rk-hint">last {s.last_date}</div>}</td><td>{s.workshops}</td><td>{s.students}</td><td>{s.certificates}</td><td>{s.parents_wrote} <span className="rk-hint">{pct(s.reply_rate)}</span></td><td>{s.enquiries}</td><td><b>{s.joined}</b></td><td>{pct(s.join_rate)}</td></tr>)}
        {q.data && !q.data.schools.length && <tr><td colSpan={8} className="rk-hint">No workshops with a student list in this period. Add students to a workshop (🎓 Students) to see results here.</td></tr>}</tbody></table></div>
  </div></Modal>;
}

export function PlacesModal({ close }: { close: () => void }) {
  const q = useFetch(() => api.get('/api/workshops/extras/places').then((r) => r.data), []);
  const toast = useToast(); const [edit, setEdit] = useState<Record<string, string>>({}); const [rate, setRate] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data && rate === null) setRate(q.data.travel_rate_per_km ?? ''); }, [q.data, rate]);
  const save = async (kind: 'trainer' | 'school', id: string) => {
    setBusy(true);
    try { await api.put(`/api/workshops/extras/places/${kind}/${id}`, { location: (edit[id] ?? '').trim() || null }); toast('Saved'); setEdit((e) => { const n = { ...e }; delete n[id]; return n; }); q.reload(); }
    catch (e) { toast(friendly(e), 'err'); } finally { setBusy(false); }
  };
  const row = (kind: 'trainer' | 'school', p: any, name: string) => <tr key={p.id}><td>{name}</td>
    <td>{p.lat != null ? <span className="rk-chip ok">📍 {Number(p.lat).toFixed(4)}, {Number(p.lng).toFixed(4)}</span> : <span className="rk-hint">not set</span>}</td>
    <td style={{ minWidth: 260 }}><div style={{ display: 'flex', gap: 4 }}><input className="rk-input rk-sm" placeholder="Paste a Google Maps link or 17.385, 78.486" value={edit[p.id] ?? ''} onChange={(e) => setEdit({ ...edit, [p.id]: e.target.value })} aria-label={`Place for ${name}`} />
      <button className="rk-btn ghost xs" disabled={busy || edit[p.id] === undefined} onClick={() => void save(kind, p.id)}>{(edit[p.id] ?? '').trim() ? 'Save' : 'Clear'}</button></div></td></tr>;
  return <Modal title="📍 Trainer and school places" onClose={close} wide><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    <p className="rk-hint" style={{ margin: 0 }}>Used to suggest the nearest free trainer for a workshop. In Google Maps, open the place, tap <b>Share</b> and copy the link, or long-press the map and copy the two numbers. Short links (maps.app.goo.gl) hide the place: open them first and copy the long link. Distances are estimates (straight line × 1.3).</p>
    <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Travel rate you pay trainers (₹ per km, blank = no estimate)<input className="rk-input rk-sm" inputMode="decimal" value={rate ?? ''} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} style={{ maxWidth: 140 }} /></label>
      <button className="rk-btn ghost sm" disabled={busy} onClick={async () => { setBusy(true); try { await api.put('/api/workshops/extras/places/rate', { travel_rate_per_km: rate ? Number(rate) : null }); toast('Rate saved'); } catch (e) { toast(friendly(e), 'err'); } finally { setBusy(false); } }}>Save rate</button>
    </div>
    {q.error ? <div className="rk-alert bad">{friendly(q.error)}</div> : null}
    <b>Trainers start from</b>
    <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}><table className="rk-table"><thead><tr><th>Trainer</th><th>Place</th><th>Change</th></tr></thead><tbody>{(q.data?.trainers ?? []).map((t: any) => row('trainer', t, t.full_name))}
      {q.data && !q.data.trainers.length && <tr><td colSpan={3} className="rk-hint">No trainers yet (staff with the teacher role).</td></tr>}</tbody></table></div>
    <b>Schools</b>
    <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}><table className="rk-table"><thead><tr><th>School</th><th>Place</th><th>Change</th></tr></thead><tbody>{(q.data?.schools ?? []).map((s: any) => row('school', s, s.name))}
      {q.data && !q.data.schools.length && <tr><td colSpan={3} className="rk-hint">No school partners yet.</td></tr>}</tbody></table></div>
  </div></Modal>;
}

/** In the workshop form: free trainers that day, nearest first; picking one fills the trainer. */
export function TrainerSuggest({ date, workshopId, partnerId, location, pick }: { date: string; workshopId?: string; partnerId?: string | null; location?: string; pick: (id: string) => void }) {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState('');
  useEffect(() => {
    setD(null); setErr(''); if (!date) return; let live = true;
    const qs = new URLSearchParams({ date }); if (workshopId) qs.set('workshop_id', workshopId); if (partnerId) qs.set('partner_id', partnerId); if (location?.trim()) qs.set('location', location.trim());
    const t = setTimeout(() => api.get(`/api/workshops/extras/suggest-trainers?${qs}`).then((r) => { if (live) setD(r.data); }).catch((e) => { if (live) setErr(friendly(e)); }), 300);
    return () => { live = false; clearTimeout(t); };
  }, [date, workshopId, partnerId, location]);
  if (!date) return null;
  if (err) return <div className="rk-hint">{err}</div>;
  if (!d) return null;
  const free = d.trainers.filter((t: any) => t.free).slice(0, 4);
  if (!free.length) return <div className="rk-hint">No trainer is free that day.</div>;
  return <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}><span className="rk-hint">{d.place_known ? 'Nearest free:' : 'Free that day (add places for distances):'}</span>
    {free.map((t: any) => <button key={t.id} type="button" className="rk-chip" onClick={() => pick(t.id)} title={t.warning ?? ''}>{t.full_name}{t.km_estimate != null ? ` · ~${t.km_estimate} km` : ''}{t.travel_estimate != null ? ` · ~₹${Number(t.travel_estimate).toFixed(0)} travel` : ''}</button>)}</div>;
}
