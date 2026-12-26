import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Modal, useFetch, useToast } from '../components/ui';

/** Phase 54: around a school workshop: the class list and certificates, kits sent out, trainers' days away, and what parents get. */
type Ws = any;
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

export function StudentsModal({ w, close, done }: { w: Ws; close: () => void; done: () => void }) {
  const { can } = useAuth(); const manage = can('crm:manage'); const toast = useToast();
  const s = useFetch(() => api.get(`/api/workshops/${w.id}/students`).then((r) => r.data as { students: any[]; certificates: number; parent_chats: number; leads: number }), [w.id]);
  const set = useFetch(() => api.get('/api/workshops/extras/settings').then((r) => r.data as { cert_design_id: string | null; designs: { id: string; name: string }[] }), []);
  const [text, setText] = useState(''); const [cls, setCls] = useState(''); const [design, setDesign] = useState(''); const [course, setCourse] = useState('');
  const [msg, setMsg] = useState<string | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { if (set.data && !design) setDesign(set.data.cert_design_id ?? ''); }, [set.data, design]);
  const add = async () => { setBusy(true); setErr(''); setMsg(null); try {
    const r = await api.post(`/api/workshops/${w.id}/students`, { text, class_name: cls.trim() || null });
    setMsg(`Added ${r.data.added}${r.data.already_listed ? `, ${r.data.already_listed} already listed` : ''}.${r.data.not_understood.length ? ` Not understood: ${r.data.not_understood.join(' · ')}` : ''}`); setText(''); s.reload();
  } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const issue = async () => { setBusy(true); setErr(''); try { const r = await api.post(`/api/workshops/${w.id}/certificates`, { design_id: design || null, course_name: course.trim() || null }); toast(`${r.data.issued} certificates issued.`); s.reload(); done(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const revoke = async (st: any) => { const reason = window.prompt(`Why revoke ${st.full_name}'s certificate? (e.g. spelling mistake)`); if (!reason) return; try { await api.post(`/api/workshops/${w.id}/students/${st.id}/revoke`, { reason }); toast('Revoked. Issue again to give a corrected one.'); s.reload(); } catch (e) { toast(friendly(e)); } };
  const remove = async (st: any) => { try { await api.del(`/api/workshops/${w.id}/students/${st.id}`); s.reload(); } catch (e) { toast(friendly(e)); } };
  const list = s.data?.students ?? []; const without = list.filter((x) => !x.certificate_id).length;
  return <Modal wide title={`🎓 Students and certificates: ${w.school_name}`} onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    {s.data && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <span className="rk-chip grey">{list.length} students</span><span className="rk-chip ok">{s.data.certificates} certificates</span>
      <span className="rk-chip grey" title="Parents who messaged on WhatsApp from a certificate">💬 {s.data.parent_chats} parents wrote</span><span className="rk-chip grey" title="Became enquiries in the CRM">🎯 {s.data.leads} enquiries</span></div>}
    {manage && <div className="rk-card" style={{ padding: 10, display: 'grid', gap: 6 }}>
      <b>Add the class list</b>
      <span className="rk-hint">Paste from a spreadsheet: one student per line, the name and then the class (tab or comma between). The class below is used where a line has none.</span>
      <textarea className="rk-input" rows={5} value={text} placeholder={'Aarav Kumar\t6A\nDiya Sharma, 6A\nRohan Mehta'} onChange={(e) => setText(e.target.value)} />
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input className="rk-input rk-sm" style={{ maxWidth: 160 }} placeholder="Class (optional)" maxLength={40} value={cls} onChange={(e) => setCls(e.target.value)} />
        <button className="rk-btn primary sm" disabled={busy || !text.trim()} onClick={() => void add()}>Add students</button></div>
      {msg && <div className="rk-alert ok">{msg}</div>}
    </div>}
    {manage && !!list.length && <div className="rk-card" style={{ padding: 10, display: 'grid', gap: 6 }}>
      <b>Certificates</b>
      <span className="rk-hint">Each student gets a real certificate with its own code and a QR code. Anyone can check it on the verify page, where parents also find a button to message you on WhatsApp.</span>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Design<select className="rk-input rk-sm" value={design} onChange={(e) => setDesign(e.target.value)}><option value="">Choose…</option>{(set.data?.designs ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Course name on it<input className="rk-input rk-sm" maxLength={120} placeholder={`Robotics workshop at ${w.school_name}`} value={course} onChange={(e) => setCourse(e.target.value)} /></label></div>
      {!set.data?.designs?.length && <span className="rk-hint">No designs yet: make one in <Link to="/certificates">Certificates</Link>.</span>}
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="rk-btn primary sm" disabled={busy || !design || !without} onClick={() => void issue()}>{without ? `Issue ${without} certificate${without === 1 ? '' : 's'}` : 'Everyone has one'}</button>
        {!!s.data?.certificates && <button className="rk-btn ghost sm" onClick={() => void api.getFile(`/api/workshops/${w.id}/certificates.pdf`, 'certificates.pdf', true).catch((e) => toast(friendly(e)))}>🖨 Print all (PDF)</button>}</div>
    </div>}
    {err && <div className="rk-alert bad">{err}</div>}
    <div style={{ maxHeight: 320, overflowY: 'auto' }}><table className="rk-table">
      <thead><tr><th>Student</th><th>Class</th><th>Certificate</th>{manage && <th />}</tr></thead>
      <tbody>{list.map((st) => <tr key={st.id}><td>{st.full_name}</td><td>{st.class_name ?? '—'}</td>
        <td>{st.code ? <a href={`/verify/${st.code}`} target="_blank" rel="noreferrer">{st.code}</a> : <span className="rk-hint">Not issued</span>}</td>
        {manage && <td>{st.certificate_id ? <button className="rk-btn ghost xs" onClick={() => void revoke(st)}>Revoke</button> : <button className="rk-btn ghost xs" onClick={() => void remove(st)}>Remove</button>}</td>}</tr>)}
        {s.data && !list.length && <tr><td colSpan={4} className="rk-hint">No students listed yet.</td></tr>}</tbody></table></div>
  </div></Modal>;
}

const KIND: Record<string, string> = { to_workshop: '📤 Send out', from_workshop: '📥 Bring back', damaged: '🔧 Damaged', lost: '❓ Lost' };
export function KitsModal({ w, close }: { w: Ws; close: () => void }) {
  const { can } = useAuth(); const manage = can('inventory:manage'); const toast = useToast();
  const k = useFetch(() => api.get(`/api/workshops/${w.id}/kits`).then((r) => r.data as { items: any[]; places: { id: string; name: string }[]; stock: any[]; at: { item_id: string; branch_id: string; qty: number }[] }), [w.id]);
  const [f, setF] = useState({ kind: 'to_workshop', item_id: '', branch_id: '', qty: '', note: '' }); const [err, setErr] = useState('');
  const qtyAt = (item: string, place: string) => Number(k.data?.at.find((a) => a.item_id === item && a.branch_id === place)?.qty ?? 0);
  const pickItem = (item_id: string) => { const best = [...(k.data?.at ?? [])].filter((a) => a.item_id === item_id).sort((a, b) => b.qty - a.qty)[0]; setF({ ...f, item_id, branch_id: f.kind === 'to_workshop' && best ? best.branch_id : f.branch_id }); };
  const go = async () => { setErr(''); try { await api.post(`/api/workshops/${w.id}/kits`, { ...f, qty: Number(f.qty), note: f.note.trim() || null }); toast('Recorded.'); setF({ ...f, qty: '', note: '' }); k.reload(); } catch (e) { setErr(friendly(e)); } };
  return <Modal wide title={`📦 Kits: ${w.school_name}`} onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    <table className="rk-table"><thead><tr><th>Item</th><th>Sent</th><th>Back</th><th>Damaged</th><th>Lost</th><th>Still out</th></tr></thead>
      <tbody>{(k.data?.items ?? []).map((i) => <tr key={i.item_id}><td>{i.name} <span className="rk-hint">{i.sku}</span></td><td>{i.sent}</td><td>{i.returned}</td><td>{i.damaged}</td><td>{i.lost}</td><td>{i.still_out > 0 ? <b>{i.still_out}</b> : 0}</td></tr>)}
        {k.data && !k.data.items.length && <tr><td colSpan={6} className="rk-hint">No kits recorded for this workshop.</td></tr>}</tbody></table>
    {manage ? <div className="rk-card" style={{ padding: 10, display: 'grid', gap: 6 }}>
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{Object.entries(KIND).map(([key, l]) => <button key={key} className={`rk-chip ${f.kind === key ? 'ok' : 'grey'}`} onClick={() => setF({ ...f, kind: key })}>{l}</button>)}</div>
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 80px', gap: 6 }}>
        <select className="rk-input rk-sm" value={f.item_id} onChange={(e) => pickItem(e.target.value)}><option value="">Item…</option>{(k.data?.stock ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} ({Number(s.total)} in stock)</option>)}</select>
        <select className="rk-input rk-sm" value={f.branch_id} disabled={f.kind === 'damaged' || f.kind === 'lost'} onChange={(e) => setF({ ...f, branch_id: e.target.value })}>{(k.data?.places ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}{f.item_id ? ` (${qtyAt(f.item_id, p.id)} here)` : ''}</option>)}</select>
        <input className="rk-input rk-sm" type="number" min={1} placeholder="Qty" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></div>
      <input className="rk-input rk-sm" maxLength={300} placeholder="Note (optional)" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      <span className="rk-hint">Sending out takes kits off the store's stock; bringing back puts them in again. Damaged and lost kits are recorded against this workshop and do not come back into stock.</span>
      {err && <div className="rk-alert bad">{err}</div>}
      <button className="rk-btn primary sm" style={{ justifySelf: 'start' }} disabled={!f.item_id || !(Number(f.qty) >= 1)} onClick={() => void go()}>Record</button>
    </div> : <p className="rk-hint">Only people who manage stock can record kits.</p>}
  </div></Modal>;
}

export function TrainersModal({ close }: { close: () => void }) {
  const toast = useToast();
  const t = useFetch(() => api.get('/api/workshops/extras/trainers').then((r) => r.data as { trainers: { id: string; full_name: string }[]; away: any[] }), []);
  const [f, setF] = useState({ user_id: '', from_date: '', to_date: '', reason: '' }); const [err, setErr] = useState('');
  const add = async () => { setErr(''); try {
    const r = await api.post('/api/workshops/extras/away', { ...f, to_date: f.to_date || f.from_date, reason: f.reason.trim() || null });
    toast(r.data.booked_on_those_days.length ? `Saved. Already booked then: ${r.data.booked_on_those_days.map((b: any) => `${b.school_name} (${b.workshop_date})`).join(', ')}. Change those workshops' trainer.` : 'Saved.');
    setF({ user_id: '', from_date: '', to_date: '', reason: '' }); t.reload();
  } catch (e) { setErr(friendly(e)); } };
  return <Modal title="🧑‍🏫 Trainers' days away" onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 8 }}>
    <p className="rk-hint" style={{ margin: 0 }}>A trainer cannot be booked for a workshop on a day they are away, or when they are already at another school, unless you confirm.</p>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
      <select className="rk-input rk-sm" value={f.user_id} onChange={(e) => setF({ ...f, user_id: e.target.value })}><option value="">Trainer…</option>{(t.data?.trainers ?? []).map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select>
      <input className="rk-input rk-sm" maxLength={200} placeholder="Reason (optional)" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>From<input className="rk-input rk-sm" type="date" value={f.from_date} onChange={(e) => setF({ ...f, from_date: e.target.value })} /></label>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>To<input className="rk-input rk-sm" type="date" value={f.to_date} min={f.from_date} onChange={(e) => setF({ ...f, to_date: e.target.value })} /></label></div>
    {err && <div className="rk-alert bad">{err}</div>}
    <button className="rk-btn primary sm" style={{ justifySelf: 'start' }} disabled={!f.user_id || !f.from_date} onClick={() => void add()}>Add</button>
    <table className="rk-table"><tbody>{(t.data?.away ?? []).map((a) => <tr key={a.id}><td>{a.full_name}</td><td>{dayLabel(String(a.from_date).slice(0, 10))}{String(a.to_date).slice(0, 10) !== String(a.from_date).slice(0, 10) && ` – ${dayLabel(String(a.to_date).slice(0, 10))}`}</td><td className="rk-hint">{a.reason}</td>
      <td><button className="rk-btn ghost xs" onClick={() => void api.del(`/api/workshops/extras/away/${a.id}`).then(() => t.reload()).catch((e) => toast(friendly(e)))}>Remove</button></td></tr>)}
      {t.data && !t.data.away.length && <tr><td className="rk-hint">Nobody is marked away.</td></tr>}</tbody></table>
  </div></Modal>;
}

export function ParentsSettingsModal({ close }: { close: () => void }) {
  const toast = useToast();
  const s = useFetch(() => api.get('/api/workshops/extras/settings').then((r) => r.data as { cert_design_id: string | null; parent_offer: string; designs: { id: string; name: string }[] }), []);
  const [f, setF] = useState<{ cert_design_id: string; parent_offer: string } | null>(null); const [err, setErr] = useState('');
  useEffect(() => { if (s.data) setF({ cert_design_id: s.data.cert_design_id ?? '', parent_offer: s.data.parent_offer ?? '' }); }, [s.data]);
  if (!f) return <Modal title="🎓 Certificates and parents" onClose={close}><p className="rk-note">Loading…</p></Modal>;
  const save = async () => { setErr(''); try { await api.put('/api/workshops/extras/settings', { cert_design_id: f.cert_design_id || null, parent_offer: f.parent_offer.trim() || null }); toast('Saved.'); close(); } catch (e) { setErr(friendly(e)); } };
  return <Modal title="🎓 Certificates and parents" onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 8 }}>
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Certificate design for workshops<select className="rk-input rk-sm" value={f.cert_design_id} onChange={(e) => setF({ ...f, cert_design_id: e.target.value })}><option value="">Choose each time</option>{(s.data?.designs ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Reply to a parent who messages from a certificate
      <textarea className="rk-input" rows={4} maxLength={1000} value={f.parent_offer} placeholder="e.g. Thank you! {child} can join our weekend robotics class near you. Free trial class this Saturday at 10 am. Reply YES to book." onChange={(e) => setF({ ...f, parent_offer: e.target.value })} /></label>
    <span className="rk-hint">Write your real offer: the app sends exactly this, never anything made up. {'{child}'} becomes the child's first name and {'{school}'} the school. Leave it empty to send nothing; the parent still becomes an enquiry (source "School workshop") and the chat is labelled with the school.</span>
    {err && <div className="rk-alert bad">{err}</div>}
    <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" onClick={() => void save()}>Save</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
  </div></Modal>;
}

/** Trainers: their own workshops, and the report from their phone. */
export function MyWorkshops() {
  const toast = useToast();
  const list = useFetch(() => api.get('/api/workshops/mine').then((r) => r.data as any[]), []);
  const [open, setOpen] = useState<any | null>(null); const [n, setN] = useState(''); const [note, setNote] = useState('');
  const send = async () => { try { await api.post(`/api/workshops/${open.id}/trainer-report`, { students_attended: Number(n), note: note.trim() || null }); toast('Report saved. The office sends it to the school.'); setOpen(null); list.reload(); } catch (e) { toast(friendly(e)); } };
  return <div className="rkf-admin">
    <h1 className="rk-display" style={{ margin: '0 0 12px', fontSize: 26 }}>🏫 My school workshops</h1>
    <div style={{ display: 'grid', gap: 8 }}>{(list.data ?? []).map((w) => <div key={w.id} className="rk-card" style={{ padding: 12 }}>
      <b>{w.school_name}</b> <span className="rk-chip grey">{w.status === 'done' ? '🏁 Done' : w.status === 'confirmed' ? '✅ Confirmed' : '🕒 Requested'}</span>
      <div className="rk-hint">{[w.workshop_date ? dayLabel(w.workshop_date) : 'Date not fixed', w.classes && `Classes ${w.classes}`, w.students_est && `${w.students_est} students`, w.contact_name].filter(Boolean).join(' · ')}</div>
      {w.notes && <div className="rk-hint" style={{ marginTop: 4 }}>{w.notes}</div>}
      {w.status === 'done' ? <div className="rk-hint" style={{ marginTop: 4 }}>Report: {w.students_attended} students{w.report_note ? ` · ${w.report_note}` : ''}</div>
        : <button className="rk-btn primary xs" style={{ marginTop: 6 }} onClick={() => { setOpen(w); setN(''); setNote(''); }}>📝 File the report</button>}
    </div>)}
      {list.data && !list.data.length && <p className="rk-hint">No workshops assigned to you.</p>}</div>
    {open && <Modal title={`📝 Report: ${open.school_name}`} onClose={() => setOpen(null)}><div className="rkf-admin" style={{ display: 'grid', gap: 8 }}>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Students who took part<input className="rk-input rk-sm" type="number" min={0} inputMode="numeric" value={n} onChange={(e) => setN(e.target.value)} /></label>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>How it went<textarea className="rk-input" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <button className="rk-btn primary sm" style={{ justifySelf: 'start' }} disabled={n === ''} onClick={() => void send()}>Save</button>
    </div></Modal>}
  </div>;
}
