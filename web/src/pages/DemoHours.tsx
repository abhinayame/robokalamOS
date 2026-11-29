import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, Modal, useAction, useFetch, useToast } from '../components/ui';
import { KIKO, rupee } from './demoStyle';
import { CapacityCard } from './DemoOps';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ampm = (t: string) => { const [h, m] = t.split(':').map(Number); return `${((h! + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h! < 12 ? 'am' : 'pm'}`; };
const daysLabel = (d: number[]) => (d.length === 7 ? 'Every day' : d.join(',') === '1,2,3,4,5' ? 'Mon–Fri' : d.join(',') === '1,2,3,4,5,6' ? 'Mon–Sat' : d.join(',') === '0,6' ? 'Weekends' : d.map((x) => DAYS[x]).join(', '));

/** Recurring demo hours: admins set them for anyone, teachers set their own. Slots open automatically for the coming days. */
export default function DemoHours() {
  const { can } = useAuth();
  const q = useFetch(() => api.get('/api/demo/availability').then((r) => r.data), []);
  const toast = useToast(); const { busy, run } = useAction();
  const [edit, setEdit] = useState<any>(null); const [price, setPrice] = useState<string | null>(null);
  const d: any = q.data;
  return (
    <div className="rkf-admin">
      <section className="rk-hq">
        <span className="tag">🗓️ Recurring availability</span>
        <h1><img src={KIKO} alt="" /> Demo hours</h1>
        <p className="lead">Set when demos can happen, e.g. "every day, 10 am to 7 pm, 1-hour sessions". The booking page fills itself with those times for the coming days and keeps them topped up. Booked sessions are never moved.</p>
        <div className="rk-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
          <button className="rk-btn sun sm" onClick={() => setEdit({})}>+ Add hours</button>
          <Link className="rk-btn glass sm" to="/demo/my">👩‍🏫 My demo sessions</Link>
          {can('crm:read') && <Link className="rk-btn glass sm" to="/demo">← Workshops & demos</Link>}
        </div>
      </section>
      <Async q={q}>{() => <>
        {d.can_manage_all && <section className="rk-card" style={{ marginBottom: 18 }}>
          <div className="rk-toolbar" style={{ margin: 0 }}>
            <div><h2 style={{ margin: 0 }}>💰 Default demo fee</h2><span style={{ color: 'var(--rk-muted)', fontSize: 13.5 }}>New hours and new slots start with this fee. Set it to 0 if most demos are free; any session can still be made free.</span></div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span style={{ fontWeight: 800 }}>₹</span><input className="rk-input" style={{ width: 120 }} inputMode="numeric" value={price ?? String(d.default_price)} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Default demo fee" />
              <button className="rk-btn primary sm" disabled={busy || price === null} onClick={() => run(async () => { await api.put('/api/demo/default-price', { price: Number(price) || 0 }); setPrice(null); q.reload(); }, 'Default fee saved.')}>Save</button></div>
          </div>
        </section>}
        {d.can_manage_all && <div style={{ marginBottom: 18 }}><CapacityCard /></div>}
        {!d.rules.length ? <section className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No demo hours yet. Add your first: pick the days, the time window and how long each session is.</div></section> : (
          <div className="rk-wk">{d.rules.map((r: any) => (
            <div key={r.id} className="rk-wkc" style={{ opacity: r.active ? 1 : .55 }}>
              <div className="top"><span className="date" style={{ width: 60 }}><span>{r.active ? 'On' : 'Off'}</span><b style={{ fontSize: 18 }}>{r.sessions_per_day}</b><span>/day</span></span>
                <div style={{ minWidth: 0 }}><div className="t">{r.title}</div><div className="m">{daysLabel(r.days)} · {ampm(r.start_time)}–{ampm(r.end_time)}</div><div className="m">{r.slot_minutes}-min sessions{r.gap_minutes ? ` + ${r.gap_minutes} min gap` : ''} · {r.capacity} seats</div></div></div>
              <div className="rk-chips" style={{ marginTop: 0 }}>{r.price > 0 ? <span className="rk-chip price">{rupee(r.price)}</span> : <span className="rk-chip free">Free</span>}{r.host_name && <span className="rk-chip">👩‍🏫 {r.host_name}</span>}<span className="rk-chip">{r.open_slots} open</span>{r.upcoming_bookings > 0 && <span className="rk-chip ok">{r.upcoming_bookings} booked</span>}{r.skip_dates.length > 0 && <span className="rk-chip grey">{r.skip_dates.length} day{r.skip_dates.length === 1 ? '' : 's'} off</span>}</div>
              <div className="m">{r.location || (r.meeting_url ? 'Online' : 'At the centre')} · opens {r.horizon_days} days ahead{r.valid_until ? ` · until ${r.valid_until}` : ''}</div>
              <div className="rk-actions" style={{ display: 'flex', gap: 6 }}>
                <button className="rk-btn ghost xs" onClick={() => setEdit(r)}>Edit</button>
                {r.active ? <button className="rk-btn ghost xs" disabled={busy} onClick={() => { if (confirm('Switch these hours off? Open sessions are removed; booked ones stay.')) run(async () => { const x = (await api.del(`/api/demo/availability/${r.id}`)).data; q.reload(); toast(`Switched off. ${x.removed} open session${x.removed === 1 ? '' : 's'} removed.`); }); }}>Switch off</button>
                  : <button className="rk-btn ghost xs" disabled={busy} onClick={() => run(async () => { await api.put(`/api/demo/availability/${r.id}`, { ...r, price: r.price, active: true }); q.reload(); }, 'Switched on.')}>Switch on</button>}
              </div>
            </div>))}</div>)}
        {edit && <HoursModal rule={edit} data={d} onClose={() => setEdit(null)} onDone={() => { setEdit(null); q.reload(); }} />}
      </>}</Async>
    </div>
  );
}

const L = ({ t, children, w }: { t: string; children: ReactNode; w?: number }) => <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: w }}><b style={{ fontSize: 13 }}>{t}</b>{children}</label>;

function HoursModal({ rule, data, onClose, onDone }: { rule: any; data: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction(); const [err, setErr] = useState('');
  const [f, setF] = useState(() => ({
    title: rule.title ?? 'Build Your First Robot', days: (rule.days ?? [1, 2, 3, 4, 5, 6]) as number[], start_time: rule.start_time ?? '10:00', end_time: rule.end_time ?? '19:00',
    slot_minutes: String(rule.slot_minutes ?? 60), gap_minutes: String(rule.gap_minutes ?? 0), capacity: String(rule.capacity ?? 10), price: String(rule.price ?? data.default_price),
    grade_min: rule.grade_min ? String(rule.grade_min) : '', grade_max: rule.grade_max ? String(rule.grade_max) : '', location: rule.location ?? '', meeting_url: rule.meeting_url ?? '',
    host_user_id: rule.host_user_id ?? (data.can_manage_all ? '' : data.me), horizon_days: String(rule.horizon_days ?? 14), valid_until: rule.valid_until ?? '', skip_dates: (rule.skip_dates ?? []) as string[], skip: '',
  }));
  const body = () => ({ title: f.title, days: f.days, start_time: f.start_time, end_time: f.end_time, slot_minutes: Number(f.slot_minutes), gap_minutes: Number(f.gap_minutes) || 0, capacity: Number(f.capacity), price: Number(f.price) || 0,
    grade_min: f.grade_min ? Number(f.grade_min) : null, grade_max: f.grade_max ? Number(f.grade_max) : null, location: f.location || null, meeting_url: f.meeting_url || null, host_user_id: f.host_user_id || null,
    horizon_days: Number(f.horizon_days) || 14, valid_until: f.valid_until || null, skip_dates: f.skip_dates, active: true });
  const [preview, setPreview] = useState<{ times: string[]; per_week: number } | null>(null);
  useEffect(() => { const t = setTimeout(() => { if (!f.days.length || !Number(f.slot_minutes)) return setPreview(null); api.post('/api/demo/availability/preview', body()).then((r) => setPreview(r.data)).catch(() => setPreview(null)); }, 250); return () => clearTimeout(t); }, [f.days.join(), f.start_time, f.end_time, f.slot_minutes, f.gap_minutes]); // eslint-disable-line react-hooks/exhaustive-deps
  const grades = Array.from({ length: 12 }, (_, i) => i + 1);
  return (
    <Modal wide title={rule.id ? 'Edit demo hours' : 'Add demo hours'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.days.length || !preview} onClick={() => run(async () => {
      setErr('');
      try { const r = rule.id ? (await api.put(`/api/demo/availability/${rule.id}`, body())).data : (await api.post('/api/demo/availability', body())).data; toast(`Saved. ${r.opened} session${r.opened === 1 ? '' : 's'} opened${r.removed ? `, ${r.removed} unbooked moved` : ''}.`); onDone(); }
      catch (e) { setErr(friendly(e)); throw e; } })}>{busy ? 'Saving…' : 'Save hours'}</button></>}>
      <div className="rkf-admin"><div className="stack">
        <L t="Session name"><input className="rk-input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></L>
        <div><b style={{ fontSize: 13 }}>Days</b><div className="rk-chips">{DAYS.map((x, i) => <label key={x} className="rk-chk"><input type="checkbox" checked={f.days.includes(i)} onChange={(e) => setF({ ...f, days: e.target.checked ? [...f.days, i].sort() : f.days.filter((y) => y !== i) })} />{x}</label>)}
          <button type="button" className="rk-btn ghost xs" onClick={() => setF({ ...f, days: [0, 1, 2, 3, 4, 5, 6] })}>Every day</button><button type="button" className="rk-btn ghost xs" onClick={() => setF({ ...f, days: [1, 2, 3, 4, 5, 6] })}>Mon–Sat</button><button type="button" className="rk-btn ghost xs" onClick={() => setF({ ...f, days: [0, 6] })}>Weekends</button></div></div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
          <L t="From"><input className="rk-input" type="time" value={f.start_time} onChange={(e) => setF({ ...f, start_time: e.target.value })} /></L>
          <L t="To"><input className="rk-input" type="time" value={f.end_time} onChange={(e) => setF({ ...f, end_time: e.target.value })} /></L>
          <L t="Session (min)"><select className="rk-input" value={f.slot_minutes} onChange={(e) => setF({ ...f, slot_minutes: e.target.value })}>{[30, 45, 60, 90, 120, 150, 180].map((m) => <option key={m} value={m}>{m}</option>)}</select></L>
          <L t="Gap (min)"><select className="rk-input" value={f.gap_minutes} onChange={(e) => setF({ ...f, gap_minutes: e.target.value })}>{[0, 10, 15, 30, 60].map((m) => <option key={m} value={m}>{m}</option>)}</select></L>
          <L t="Seats each"><input className="rk-input" inputMode="numeric" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value.replace(/\D/g, '') })} /></L>
          <L t="Fee (₹, 0 = free)"><input className="rk-input" inputMode="numeric" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/[^\d.]/g, '') })} /></L>
        </div>
        <div className="rk-alert info" style={{ fontWeight: 600 }}>{preview ? <>Sessions each day: {preview.times.map(ampm).join(' · ')} <span style={{ opacity: .75 }}>({preview.per_week} a week)</span></> : 'No session fits these hours yet.'}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
          {data.can_manage_all && <L t="Teacher"><select className="rk-input" value={f.host_user_id} onChange={(e) => setF({ ...f, host_user_id: e.target.value })}><option value="">Anyone (the centre)</option>{data.hosts.map((h: any) => <option key={h.id} value={h.id}>{h.full_name}</option>)}</select></L>}
          <L t="From grade"><select className="rk-input" value={f.grade_min} onChange={(e) => setF({ ...f, grade_min: e.target.value })}><option value="">Any</option>{grades.map((g) => <option key={g} value={g}>{g}</option>)}</select></L>
          <L t="To grade"><select className="rk-input" value={f.grade_max} onChange={(e) => setF({ ...f, grade_max: e.target.value })}><option value="">Any</option>{grades.map((g) => <option key={g} value={g}>{g}</option>)}</select></L>
          <L t="Open how far ahead"><select className="rk-input" value={f.horizon_days} onChange={(e) => setF({ ...f, horizon_days: e.target.value })}>{[3, 7, 14, 21, 30, 45, 60].map((n) => <option key={n} value={n}>{n} days</option>)}</select></L>
          <L t="Stop after (optional)"><input className="rk-input" type="date" value={f.valid_until} onChange={(e) => setF({ ...f, valid_until: e.target.value })} /></L>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <L t="Place"><input className="rk-input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Robokalam Lab, Hanamkonda" /></L>
          <L t="Or online link"><input className="rk-input" value={f.meeting_url} onChange={(e) => setF({ ...f, meeting_url: e.target.value })} placeholder="https://meet.google.com/…" /></L>
        </div>
        <div><b style={{ fontSize: 13 }}>Days off (holidays, leave)</b>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}><input className="rk-input" style={{ maxWidth: 200 }} type="date" value={f.skip} onChange={(e) => setF({ ...f, skip: e.target.value })} /><button type="button" className="rk-btn ghost sm" disabled={!f.skip} onClick={() => setF({ ...f, skip_dates: [...new Set([...f.skip_dates, f.skip])].sort(), skip: '' })}>Add</button></div>
          {f.skip_dates.length > 0 && <div className="rk-chips">{f.skip_dates.map((x) => <span key={x} className="rk-chip grey">{x} <button type="button" style={{ border: 0, background: 'none', cursor: 'pointer', padding: 0 }} aria-label={`Remove ${x}`} onClick={() => setF({ ...f, skip_dates: f.skip_dates.filter((y) => y !== x) })}>✕</button></span>)}</div>}
        </div>
        {err && <div className="rk-alert bad">{err}</div>}
      </div></div>
    </Modal>
  );
}
