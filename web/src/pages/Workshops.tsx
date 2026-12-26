import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Modal, useFetch, useToast } from '../components/ui';
import { KitsModal, ParentsSettingsModal, StudentsModal, TrainersModal } from './workshopTools';
import { PlacesModal, ResultsModal, TrainerSuggest } from './growthTools';

/** Phase 53: school workshops, from the booking to the report afterwards. */
export const WS_STATUS: Record<string, string> = { requested: '🕒 Requested', confirmed: '✅ Confirmed', done: '🏁 Done', cancelled: '✖ Cancelled' };
export const PAY: Record<string, string> = { none: 'No quote', link_sent: '💳 Payment link sent', paid: '💰 Paid (Razorpay)', expired: 'Link expired' };
export const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const inr = (paise: number | null | undefined) => (paise == null ? '—' : `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const enc = encodeURIComponent;
type Ws = any;
type ChatOut = { sent: boolean; reason?: string; message?: string };

export function WorkshopForm({ init, close, done }: { init: Partial<Ws>; close: () => void; done: (w: Ws) => void }) {
  // Phase 54: the people who run workshops are the teachers
  const team = useFetch(() => api.get('/api/workshops/extras/trainers').then((r) => r.data.trainers as { id: string; full_name: string }[]), []);
  const free = useFetch(() => api.get('/api/workshops/free-dates?max=20').then((r) => r.data as { date: string; label: string }[]), []);
  const [f, setF] = useState({ school_name: init.school_name ?? '', partner_id: init.partner_id ?? null, phone: init.phone ?? '', contact_name: init.contact_name ?? '', classes: init.classes ?? '', students_est: init.students_est ?? '',
    workshop_date: init.workshop_date ?? '', trainer_id: init.trainer_id ?? '', status: init.status ?? 'requested', notes: init.notes ?? '', trainer_travel: init.trainer_travel ? String(Number(init.trainer_travel)) : '', location: '' });
  const [err, setErr] = useState(''); const [full, setFull] = useState(false); const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<{ blocks: string[]; warning: string | null } | null>(null);
  useEffect(() => { setCheck(null); if (!f.trainer_id || !f.workshop_date) return;
    let live = true; api.get(`/api/workshops/extras/trainer-check?trainer_id=${f.trainer_id}&date=${f.workshop_date}${init.id ? `&workshop_id=${init.id}` : ''}`).then((r) => { if (live) setCheck(r.data); }).catch(() => undefined);
    return () => { live = false; }; }, [f.trainer_id, f.workshop_date, init.id]);
  const save = async (force = false) => { setBusy(true); setErr(''); try {
    const body = { ...f, partner_id: f.partner_id || null, phone: f.phone.trim() || null, contact_name: f.contact_name.trim() || null, classes: f.classes.trim() || null, students_est: f.students_est.trim() || null, workshop_date: f.workshop_date || null, trainer_travel: f.trainer_travel === '' ? null : Number(f.trainer_travel), trainer_id: f.trainer_id || null, notes: f.notes.trim() || null, location: f.location.trim() || undefined, force };
    const r = init.id ? await api.put(`/api/workshops/${init.id}`, body) : await api.post('/api/workshops', body);
    done(r.data);
  } catch (e: any) { setFull(e?.code === 'DAY_FULL' || e?.code === 'TRAINER_CLASH'); setErr(friendly(e)); } finally { setBusy(false); } };
  const fld = (k: keyof typeof f, label: string, props: Record<string, unknown> = {}) => <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>{label}<input className="rk-input rk-sm" value={String(f[k] ?? '')} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...props} /></label>;
  return <Modal title={init.id ? '🏫 Edit workshop' : '🏫 New workshop'} onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 8 }}>
    {fld('school_name', 'School name and town', { autoFocus: true, maxLength: 200 })}
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>{fld('contact_name', 'Contact person', { maxLength: 120 })}{fld('phone', 'WhatsApp number', { type: 'tel', placeholder: '98765 43210' })}</div>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>{fld('classes', 'Classes', { placeholder: 'e.g. 6th to 8th', maxLength: 60 })}{fld('students_est', 'Students (about)', { placeholder: 'e.g. 200 to 400', maxLength: 40 })}</div>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Date<input className="rk-input rk-sm" type="date" value={f.workshop_date} onChange={(e) => setF({ ...f, workshop_date: e.target.value })} /></label>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Status<select className="rk-input rk-sm" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{Object.entries(WS_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label></div>
    {!!free.data?.length && <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}><span className="rk-hint">Free:</span>{free.data.slice(0, 8).map((d) => <button key={d.date} type="button" className={`rk-chip ${f.workshop_date === d.date ? 'ok' : 'grey'}`} onClick={() => setF({ ...f, workshop_date: d.date })}>{d.label}</button>)}</div>}
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Place, if not the school on file (optional: a Google Maps link)<input className="rk-input rk-sm" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Paste a Google Maps link or 17.385, 78.486" maxLength={1000} /></label>
    <TrainerSuggest date={f.workshop_date} workshopId={init.id} partnerId={f.partner_id} location={f.location} pick={(id) => setF({ ...f, trainer_id: id })} />
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Trainer<select className="rk-input rk-sm" value={f.trainer_id} onChange={(e) => setF({ ...f, trainer_id: e.target.value })}><option value="">Not chosen</option>{(team.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select></label>
    {f.trainer_id && <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Trainer's travel for this workshop (₹, added to their pay)<input className="rk-input rk-sm" inputMode="decimal" value={f.trainer_travel} onChange={(e) => setF({ ...f, trainer_travel: e.target.value.replace(/[^\d.]/g, '') })} placeholder="0" /></label>}
    {check && (check.blocks.length > 0 || check.warning) && <div className={`rk-alert ${check.blocks.length ? 'warn' : 'info'}`}>{check.blocks.length ? `This trainer is ${check.blocks.join(' and ')} that day.` : `This trainer ${check.warning}.`}</div>}
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Notes<textarea className="rk-input" rows={2} maxLength={1000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
    {err && <div className="rk-alert bad">{err}{full && <> <button className="rk-btn ghost xs" disabled={busy} onClick={() => void save(true)}>Book it anyway</button></>}</div>}
    <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" disabled={busy || f.school_name.trim().length < 2} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
  </div></Modal>;
}

function ChatResult({ chat, message, phone }: { chat: ChatOut; message: string; phone: string | null }) {
  const toast = useToast();
  if (chat.sent) return <div className="rk-alert ok">✓ Sent to the school in WhatsApp.</div>;
  return <div className="rk-alert warn" style={{ display: 'grid', gap: 6 }}>
    <span>{chat.message ?? 'Not sent in WhatsApp.'}</span>
    <div className="rk-note-item" style={{ whiteSpace: 'pre-wrap' }}>{message}</div>
    <div style={{ display: 'flex', gap: 6 }}><button className="rk-btn ghost xs" onClick={() => void navigator.clipboard?.writeText(message).then(() => toast('Copied.'))}>📋 Copy the message</button>
      {phone && <Link className="rk-btn ghost xs" to={`/bots/inbox?c=${enc(phone)}`}>💬 Open the chat</Link>}</div>
  </div>;
}

function QuoteModal({ w, close, done }: { w: Ws; close: () => void; done: () => void }) {
  const [price, setPrice] = useState(w.price_per_student_paise ? String(w.price_per_student_paise / 100) : '');
  const [students, setStudents] = useState(w.students_quoted ? String(w.students_quoted) : '');
  const [note, setNote] = useState(w.quote_note ?? ''); const [send, setSend] = useState(true);
  const [out, setOut] = useState<{ pay_url: string; message: string; whatsapp: ChatOut } | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const total = Number(price) * Number(students);
  const go = async () => { setBusy(true); setErr(''); try { const r = await api.post(`/api/workshops/${w.id}/quote`, { price_per_student: Number(price), students: Number(students), note: note.trim() || null, send }); setOut(r.data); done(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  return <Modal title={`💳 Quote: ${w.school_name}`} onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 8 }}>
    {out ? <>
      <div className="rk-alert ok">Payment link made on Razorpay: <a href={out.pay_url} target="_blank" rel="noreferrer">{out.pay_url}</a>. It shows as paid only when Razorpay confirms the payment.</div>
      {send && <ChatResult chat={out.whatsapp} message={out.message} phone={w.phone} />}
      <button className="rk-btn ghost sm" style={{ justifySelf: 'start' }} onClick={close}>Close</button>
    </> : <>
      <p className="rk-hint" style={{ margin: 0 }}>Type your price: the app never fills in prices. The school pays on Razorpay's page.{w.pay_status === 'link_sent' ? ' A new quote cancels the old link.' : ''}</p>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Price per student (₹)<input className="rk-input rk-sm" type="number" min={1} step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Students<input className="rk-input rk-sm" type="number" min={1} value={students} placeholder={w.students_est ?? ''} onChange={(e) => setStudents(e.target.value)} /></label></div>
      {total > 0 && <div className="rk-note-item">Total: <b>₹{total.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</b></div>}
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Note (optional)<textarea className="rk-input" rows={2} maxLength={500} placeholder="e.g. Includes robot kits for every student and certificates." value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <label style={{ display: 'flex', gap: 6, fontSize: 13.5 }}><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} disabled={!w.phone} /> Send it in the school's WhatsApp chat{!w.phone && ' (add their number first)'}</label>
      {err && <div className="rk-alert bad">{err}</div>}
      <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" disabled={busy || !(Number(price) > 0) || !(Number(students) >= 1)} onClick={() => void go()}>{busy ? 'Making the link…' : 'Make the payment link'}</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
    </>}
  </div></Modal>;
}

function ReportModal({ w, close, done }: { w: Ws; close: () => void; done: () => void }) {
  const [a, setA] = useState(w.students_attended != null ? String(w.students_attended) : ''); const [c, setC] = useState(w.certificates_issued != null ? String(w.certificates_issued) : '');
  const [note, setNote] = useState(w.report_note ?? ''); const [photos, setPhotos] = useState((w.report_photos ?? []).join('\n')); const [send, setSend] = useState(true);
  const [out, setOut] = useState<{ message: string; whatsapp: ChatOut } | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const list = photos.split('\n').map((x: string) => x.trim()).filter(Boolean);
  const go = async () => { setBusy(true); setErr(''); try { const r = await api.post(`/api/workshops/${w.id}/report`, { students_attended: Number(a), certificates_issued: Number(c), note: note.trim() || null, photos: list, send }); setOut(r.data); done(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  return <Modal title={`📋 Report: ${w.school_name}`} onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 8 }}>
    {out ? <>{send ? <ChatResult chat={out.whatsapp} message={out.message} phone={w.phone} /> : <div className="rk-alert ok">Report saved.</div>}<button className="rk-btn ghost sm" style={{ justifySelf: 'start' }} onClick={close}>Close</button></> : <>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Students who took part<input className="rk-input rk-sm" type="number" min={0} value={a} onChange={(e) => setA(e.target.value)} /></label>
        <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Certificates issued<input className="rk-input rk-sm" type="number" min={0} value={c} onChange={(e) => setC(e.target.value)} /></label></div>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>A few words for the principal<textarea className="rk-input" rows={3} maxLength={1000} placeholder="e.g. The Grade 7 students built line-following robots; the best team was 7B." value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Photo links (https, one per line, up to 6)<textarea className="rk-input" rows={3} value={photos} placeholder="https://…/photo1.jpg" onChange={(e) => setPhotos(e.target.value)} /><span className="rk-hint">Only photos the school is happy to share. They are sent after the report.</span></label>
      <label style={{ display: 'flex', gap: 6, fontSize: 13.5 }}><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} disabled={!w.phone} /> Send it in the school's WhatsApp chat, with an invitation to book again{!w.phone && ' (add their number first)'}</label>
      {err && <div className="rk-alert bad">{err}</div>}
      <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" disabled={busy || a === '' || c === '' || list.length > 6 || list.some((u: string) => !/^https:\/\//i.test(u))} onClick={() => void go()}>{busy ? 'Saving…' : 'Save report'}</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
    </>}
  </div></Modal>;
}

function SettingsModal({ close, done }: { close: () => void; done: () => void }) {
  const s = useFetch(() => api.get('/api/workshops/settings').then((r) => r.data as { days: number[]; per_day: number; lead_days: number; horizon_days: number }), []);
  const [f, setF] = useState<{ days: number[]; per_day: number; lead_days: number; horizon_days: number } | null>(null);
  const [err, setErr] = useState(''); const toast = useToast();
  useEffect(() => { if (s.data) setF(s.data); }, [s.data]);
  if (!f) return <Modal title="⚙ Workshop calendar" onClose={close}><p className="rk-note">Loading…</p></Modal>;
  const save = async () => { setErr(''); try { await api.put('/api/workshops/settings', f); toast('Saved. The booking bot offers these dates now.'); done(); } catch (e) { setErr(friendly(e)); } };
  return <Modal title="⚙ Workshop calendar" onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    <p className="rk-hint" style={{ margin: 0 }}>The booking bot and this page offer dates from these rules, leaving out whole-organization holidays (Holiday calendar) and days that already have as many workshops as you can run.</p>
    <div><div className="rk-mini">Days you run workshops</div><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>{DAYS.map((d, i) => <label key={d} style={{ display: 'flex', gap: 4, fontSize: 13.5 }}><input type="checkbox" checked={f.days.includes(i)} onChange={(e) => setF({ ...f, days: e.target.checked ? [...f.days, i] : f.days.filter((x) => x !== i) })} />{d}</label>)}</div></div>
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Workshops you can run on one day (trainer teams)<input className="rk-input rk-sm" type="number" min={1} max={50} value={f.per_day} onChange={(e) => setF({ ...f, per_day: Number(e.target.value) })} /></label>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Earliest date: days from today<input className="rk-input rk-sm" type="number" min={0} max={60} value={f.lead_days} onChange={(e) => setF({ ...f, lead_days: Number(e.target.value) })} /></label>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Latest date: days from today<input className="rk-input rk-sm" type="number" min={7} max={180} value={f.horizon_days} onChange={(e) => setF({ ...f, horizon_days: Number(e.target.value) })} /></label></div>
    {err && <div className="rk-alert bad">{err}</div>}
    <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" onClick={() => void save()}>Save</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
  </div></Modal>;
}

export default function Workshops() {
  const { can } = useAuth(); const manage = can('crm:manage'); const toast = useToast();
  const [sp] = useSearchParams(); const focus = sp.get('w');
  const [tab, setTab] = useState('upcoming');
  const list = useFetch(() => api.get(`/api/workshops?${tab === 'upcoming' ? 'upcoming=1' : tab === 'all' ? '' : `status=${tab}`}`).then((r) => r.data as Ws[]), [tab]);
  const free = useFetch(() => api.get('/api/workshops/free-dates?max=10').then((r) => r.data as { date: string; label: string; booked: number }[]), []);
  const [edit, setEdit] = useState<Partial<Ws> | null>(null); const [quote, setQuote] = useState<Ws | null>(null); const [report, setReport] = useState<Ws | null>(null); const [settings, setSettings] = useState(false);
  const [students, setStudents] = useState<Ws | null>(null); const [kits, setKits] = useState<Ws | null>(null); const [trainers, setTrainers] = useState(false); const [parents, setParents] = useState(false);
  const [results, setResults] = useState(false); const [places, setPlaces] = useState(false);
  const reload = () => { list.reload(); free.reload(); };
  useEffect(() => { if (focus && list.data) document.getElementById(`ws-${focus}`)?.scrollIntoView({ block: 'center' }); }, [focus, list.data]);
  return <div className="rkf-admin">
    <div className="rk-toolbar" style={{ marginBottom: 12 }}>
      <h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>🏫 School workshops</h1>
      {manage && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><button className="rk-btn ghost sm" onClick={() => setResults(true)}>📈 Results</button><button className="rk-btn ghost sm" onClick={() => setPlaces(true)}>📍 Places</button><button className="rk-btn ghost sm" onClick={() => setTrainers(true)}>🧑‍🏫 Trainers away</button><button className="rk-btn ghost sm" onClick={() => setParents(true)}>🎓 Certificates and parents</button><button className="rk-btn ghost sm" onClick={() => setSettings(true)}>⚙ Calendar</button><button className="rk-btn primary sm" onClick={() => setEdit({})}>+ New workshop</button></div>}
    </div>
    <div className="rk-card" style={{ padding: 14, marginBottom: 12 }}>
      <b>📅 Next free dates</b> <span className="rk-hint">(offered by the booking bot)</span>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>{(free.data ?? []).map((d) => <span key={d.date} className="rk-chip ok">{d.label}{d.booked ? ` · ${d.booked} booked` : ''}</span>)}{free.data && !free.data.length && <span className="rk-hint">No free dates in the calendar window. Check ⚙ Calendar.</span>}</div>
    </div>
    <div className="rk-filters" role="tablist" style={{ marginBottom: 8 }}>{[['upcoming', 'Upcoming'], ['requested', 'Requested'], ['confirmed', 'Confirmed'], ['done', 'Done'], ['cancelled', 'Cancelled'], ['all', 'All']].map(([k, l]) => <button key={k} aria-pressed={tab === k} onClick={() => setTab(k!)}>{l}</button>)}</div>
    <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}><table className="rk-table">
      <thead><tr><th>Date</th><th>School</th><th>Students</th><th>Status</th><th>Payment</th><th>Trainer</th>{manage && <th />}</tr></thead>
      <tbody>{(list.data ?? []).map((w) => <tr key={w.id} id={`ws-${w.id}`} style={focus === w.id ? { background: 'var(--rk-soft, #f3efff)' } : undefined}>
        <td>{w.workshop_date ? dayLabel(w.workshop_date) : <span className="rk-hint">Not fixed</span>}</td>
        <td><b>{w.school_name}</b>{w.partner_name && <span className="rk-chip grey" style={{ marginLeft: 4 }}>partner</span>}<div className="rk-hint">{[w.contact_name, w.classes && `Classes ${w.classes}`].filter(Boolean).join(' · ')}{w.phone && <> · <Link to={`/bots/inbox?c=${enc(w.phone)}`}>💬 chat</Link></>}{w.source === 'bot' && ' · 🤖 booked in WhatsApp'}</div>{w.notes && <div className="rk-hint">{w.notes}</div>}</td>
        <td>{w.students_attended != null ? `${w.students_attended} attended` : w.students_quoted ?? w.students_est ?? '—'}</td>
        <td>{WS_STATUS[w.status]}{w.report_sent_at && <div className="rk-hint">Report sent</div>}</td>
        <td>{PAY[w.pay_status]}{w.quote_total_paise != null && <div className="rk-hint">{w.pay_status === 'paid' ? `${inr(w.paid_paise)} received` : `Quote ${inr(w.quote_total_paise)}`}</div>}</td>
        <td>{w.trainer_name ?? <span className="rk-hint">—</span>}</td>
        {manage && <td style={{ whiteSpace: 'nowrap' }}><button className="rk-btn ghost xs" onClick={() => setEdit(w)}>Edit</button> {w.status !== 'cancelled' && w.pay_status !== 'paid' && <button className="rk-btn ghost xs" onClick={() => setQuote(w)}>💳 Quote</button>} {w.status !== 'cancelled' && <button className="rk-btn ghost xs" onClick={() => setReport(w)}>📋 Report</button>} {w.status !== 'cancelled' && <button className="rk-btn ghost xs" onClick={() => setStudents(w)}>🎓 Students</button>} {w.status !== 'cancelled' && <button className="rk-btn ghost xs" onClick={() => setKits(w)}>📦 Kits</button>}</td>}
      </tr>)}
        {list.data && !list.data.length && <tr><td colSpan={7} className="rk-hint">No workshops here yet. Principals who book in WhatsApp appear here, or add one with + New workshop.</td></tr>}</tbody></table></div>
    {edit && <WorkshopForm init={edit} close={() => setEdit(null)} done={() => { setEdit(null); reload(); toast('Saved.'); }} />}
    {quote && <QuoteModal w={quote} close={() => setQuote(null)} done={reload} />}
    {report && <ReportModal w={report} close={() => setReport(null)} done={reload} />}
    {students && <StudentsModal w={students} close={() => setStudents(null)} done={reload} />}
    {kits && <KitsModal w={kits} close={() => setKits(null)} />}
    {trainers && <TrainersModal close={() => setTrainers(false)} />}
    {results && <ResultsModal close={() => setResults(false)} />}
    {places && <PlacesModal close={() => setPlaces(false)} />}
    {parents && <ParentsSettingsModal close={() => setParents(false)} />}
    {settings && <SettingsModal close={() => setSettings(false)} done={() => { setSettings(false); reload(); }} />}
  </div>;
}
