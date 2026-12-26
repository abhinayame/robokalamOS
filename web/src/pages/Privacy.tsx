import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { Modal, useFetch, useToast } from '../components/ui';

/**
 * Phase 54: children's data, as India's Digital Personal Data Protection Act expects. Requests from families (download, erase,
 * correct) with a 30-day due date, the full data download, erasure with a typed confirmation, who looked at a child's data,
 * and a review list of old records. Nothing is erased automatically.
 */
const KIND: Record<string, string> = { export: '📥 Download their data', erase: '🗑 Erase their data', correct: '✏ Correct their data' };
const STATUS: Record<string, string> = { open: '🕒 Open', done: '✅ Done', rejected: '✖ Refused' };
const ACTION: Record<string, string> = { view: 'Opened the profile', export: 'Exported a report', data_download: 'Downloaded all data', erase: 'Erased' };
const when = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function LearnerPick({ value, onChange }: { value: { id: string; name: string } | null; onChange: (v: { id: string; name: string } | null) => void }) {
  const [q, setQ] = useState(''); const [opts, setOpts] = useState<any[]>([]);
  useEffect(() => { if (q.trim().length < 2) { setOpts([]); return; } const t = setTimeout(() => { api.get(`/api/learners?q=${encodeURIComponent(q.trim())}&page_size=8`).then((r) => setOpts(r.data)).catch(() => setOpts([])); }, 250); return () => clearTimeout(t); }, [q]);
  if (value) return <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}><b>{value.name}</b><button className="rk-btn ghost xs" onClick={() => onChange(null)}>Change</button></div>;
  return <div style={{ position: 'relative' }}><input className="rk-input rk-sm" placeholder="Type the child's name or code" value={q} onChange={(e) => setQ(e.target.value)} />
    {!!opts.length && <div className="rk-card" style={{ position: 'absolute', zIndex: 5, left: 0, right: 0, padding: 4 }}>{opts.map((l) => <button key={l.id} className="rk-btn ghost xs" style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={() => { onChange({ id: l.id, name: l.full_name }); setQ(''); }}>{l.full_name} <span className="rk-hint">{l.learner_code}</span></button>)}</div>}</div>;
}

function EraseModal({ learner, requestId, close, done }: { learner: { id: string; name: string }; requestId?: string; close: () => void; done: () => void }) {
  const [typed, setTyped] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  const go = async () => { setBusy(true); setErr(''); try {
    const r = await api.post(`/api/privacy/learners/${learner.id}/erase`, { confirm_name: typed, request_id: requestId ?? null });
    toast(`Erased. ${r.data.files_removed} files removed, ${r.data.certificates_revoked} certificates revoked, ${r.data.parents_erased} parent records erased.`); done();
  } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  return <Modal title="🗑 Erase a child's data" onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 8 }}>
    <div className="rk-alert warn">This cannot be undone. The name, contact details, date of birth, school, photo and files are removed; certificates are revoked; their sign-in stops; a parent with no other child here is erased too. Fee receipts and invoices stay (tax law needs them), shown as "Erased learner".</div>
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Type <b>{learner.name}</b> to confirm<input className="rk-input rk-sm" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus /></label>
    {err && <div className="rk-alert bad">{err}</div>}
    <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn danger sm" disabled={busy || typed.trim().toLowerCase() !== learner.name.trim().toLowerCase()} onClick={() => void go()}>{busy ? 'Erasing…' : 'Erase for good'}</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
  </div></Modal>;
}

export default function Privacy() {
  const toast = useToast(); const [tab, setTab] = useState('requests');
  const reqs = useFetch(() => api.get('/api/privacy/requests').then((r) => r.data as any[]), []);
  const log = useFetch(() => (tab === 'log' ? api.get('/api/privacy/access-log?days=30').then((r) => r.data as any[]) : Promise.resolve(null)), [tab]);
  const ret = useFetch(() => (tab === 'retention' ? api.get('/api/privacy/retention').then((r) => r.data as any) : Promise.resolve(null)), [tab]);
  const [add, setAdd] = useState(false); const [f, setF] = useState({ kind: 'export', requester_name: '', requester_phone: '', note: '' }); const [who, setWho] = useState<{ id: string; name: string } | null>(null);
  const [erase, setErase] = useState<{ learner: { id: string; name: string }; requestId?: string } | null>(null);
  const [rs, setRs] = useState<{ lead_months: string; left_years: string } | null>(null);
  useEffect(() => { if (ret.data) setRs({ lead_months: ret.data.settings.lead_months ?? '', left_years: ret.data.settings.left_years ?? '' }); }, [ret.data]);
  const save = async () => { try { await api.post('/api/privacy/requests', { learner_id: who?.id ?? null, kind: f.kind, source: 'parent', requester_name: f.requester_name.trim() || null, requester_phone: f.requester_phone.trim() || null, note: f.note.trim() || null }); toast('Logged. Due in 30 days.'); setAdd(false); setWho(null); reqs.reload(); } catch (e) { toast(friendly(e)); } };
  const close = async (r: any, status: string) => { const note = window.prompt(status === 'rejected' ? 'Why is it refused? (the family must be told)' : 'What was done? (optional)') ?? ''; if (status === 'rejected' && !note.trim()) return;
    try { await api.put(`/api/privacy/requests/${r.id}`, { status, result_note: note.trim() || null }); reqs.reload(); } catch (e) { toast(friendly(e)); } };
  const download = (id: string) => void api.getFile(`/api/privacy/learners/${id}/download`, 'child-data.json').catch((e) => toast(friendly(e)));
  const open = (reqs.data ?? []).filter((r) => r.status === 'open').length;
  return <div className="rkf-admin">
    <div className="rk-toolbar" style={{ marginBottom: 12 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>🛡 Children's data</h1><button className="rk-btn primary sm" onClick={() => setAdd(true)}>+ Log a request</button></div>
    <p className="rk-hint" style={{ marginTop: 0 }}>Families can ask what you hold about their child, ask you to correct it, or ask you to erase it. Reply within 30 days. Parents can also download their child's data and ask for erasure from their own page.</p>
    <div className="rk-filters" role="tablist" style={{ marginBottom: 8 }}>{[['requests', `Requests${open ? ` (${open} open)` : ''}`], ['log', 'Who looked at data'], ['retention', 'Old records']].map(([k, l]) => <button key={k} aria-pressed={tab === k} onClick={() => setTab(k!)}>{l}</button>)}</div>
    {tab === 'requests' && <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}><table className="rk-table">
      <thead><tr><th>Asked</th><th>Child</th><th>Request</th><th>From</th><th>Due</th><th>Status</th><th /></tr></thead>
      <tbody>{(reqs.data ?? []).map((r) => <tr key={r.id}><td>{when(r.created_at)}</td><td>{r.learner ? <Link to={`/learners/${r.learner_id}`}>{r.learner}</Link> : <span className="rk-hint">Not linked</span>}</td>
        <td>{KIND[r.kind]}{r.note && <div className="rk-hint">{r.note}</div>}</td><td>{r.source === 'parent' ? '👪 ' : ''}{r.requester_name ?? '—'}{r.requester_phone && <div className="rk-hint">{r.requester_phone}</div>}</td>
        <td>{r.overdue ? <span className="rk-chip bad">Overdue</span> : new Date(r.due_at).toLocaleDateString('en-IN')}</td>
        <td>{STATUS[r.status]}{r.result_note && <div className="rk-hint">{r.result_note}</div>}</td>
        <td style={{ whiteSpace: 'nowrap' }}>{r.status === 'open' && <>
          {r.learner_id && r.kind === 'export' && <button className="rk-btn ghost xs" onClick={() => download(r.learner_id)}>📥 Download</button>}
          {r.learner_id && r.kind === 'erase' && <button className="rk-btn ghost xs" onClick={() => setErase({ learner: { id: r.learner_id, name: r.learner }, requestId: r.id })}>🗑 Erase</button>}
          {r.learner_id && r.kind === 'correct' && <Link className="rk-btn ghost xs" to={`/learners/${r.learner_id}`}>✏ Open</Link>}
          {' '}<button className="rk-btn ghost xs" onClick={() => void close(r, 'done')}>Mark done</button> <button className="rk-btn ghost xs" onClick={() => void close(r, 'rejected')}>Refuse</button></>}</td></tr>)}
        {reqs.data && !reqs.data.length && <tr><td colSpan={7} className="rk-hint">No requests yet.</td></tr>}</tbody></table></div>}
    {tab === 'log' && <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}><table className="rk-table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Child</th></tr></thead>
      <tbody>{(log.data ?? []).map((l) => <tr key={l.id}><td>{when(l.created_at)}</td><td>{l.by_user ?? '—'}</td><td>{ACTION[l.action] ?? l.action}{l.detail && <div className="rk-hint">{l.detail}</div>}</td><td>{l.learner ?? '—'}</td></tr>)}
        {log.data && !log.data.length && <tr><td colSpan={4} className="rk-hint">Nothing in the last 30 days.</td></tr>}</tbody></table></div>}
    {tab === 'retention' && rs && <div style={{ display: 'grid', gap: 10 }}>
      <div className="rk-card" style={{ padding: 12, display: 'grid', gap: 8 }}>
        <span className="rk-hint">Keep personal data only as long as you need it. These lists help you decide; nothing is erased by itself.</span>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Enquiries that never joined: list after (months)<input className="rk-input rk-sm" type="number" min={3} max={120} value={rs.lead_months} onChange={(e) => setRs({ ...rs, lead_months: e.target.value })} /></label>
          <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Children who left: list after (years)<input className="rk-input rk-sm" type="number" min={1} max={20} value={rs.left_years} onChange={(e) => setRs({ ...rs, left_years: e.target.value })} /></label>
          <button className="rk-btn primary sm" onClick={() => void api.put('/api/privacy/retention', { lead_months: rs.lead_months === '' ? null : Number(rs.lead_months), left_years: rs.left_years === '' ? null : Number(rs.left_years) }).then(() => { toast('Saved.'); ret.reload(); }).catch((e) => toast(friendly(e)))}>Save</button></div></div>
      {[['Old enquiries', ret.data?.leads ?? []], ['Children who left long ago', ret.data?.left ?? []]].map(([title, rows]: any) => <div key={title} className="rk-card" style={{ padding: 0 }}><div style={{ padding: '10px 12px' }}><b>{title}</b> <span className="rk-hint">({rows.length})</span></div>
        <table className="rk-table"><tbody>{rows.map((l: any) => <tr key={l.id}><td><Link to={`/learners/${l.id}`}>{l.full_name}</Link> <span className="rk-hint">{l.learner_code}</span></td><td className="rk-hint">{l.lead_status ?? l.status}</td>
          <td><button className="rk-btn ghost xs" onClick={() => setErase({ learner: { id: l.id, name: l.full_name } })}>🗑 Erase</button></td></tr>)}
          {!rows.length && <tr><td className="rk-hint">None.</td></tr>}</tbody></table></div>)}
    </div>}
    {add && <Modal title="+ Log a request from a family" onClose={() => setAdd(false)}><div className="rkf-admin" style={{ display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{Object.entries(KIND).map(([k, l]) => <button key={k} className={`rk-chip ${f.kind === k ? 'ok' : 'grey'}`} onClick={() => setF({ ...f, kind: k })}>{l}</button>)}</div>
      <div className="rk-mini">Child</div><LearnerPick value={who} onChange={setWho} />
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}><input className="rk-input rk-sm" placeholder="Who asked" maxLength={120} value={f.requester_name} onChange={(e) => setF({ ...f, requester_name: e.target.value })} /><input className="rk-input rk-sm" placeholder="Their phone" maxLength={24} value={f.requester_phone} onChange={(e) => setF({ ...f, requester_phone: e.target.value })} /></div>
      <textarea className="rk-input" rows={2} maxLength={1000} placeholder="What they asked for" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      <button className="rk-btn primary sm" style={{ justifySelf: 'start' }} onClick={() => void save()}>Log it</button>
    </div></Modal>}
    {erase && <EraseModal learner={erase.learner} requestId={erase.requestId} close={() => setErase(null)} done={() => { setErase(null); reqs.reload(); ret.reload(); }} />}
  </div>;
}

/** For the parent's own page: download the child's data or ask for erasure / correction. */
export function FamilyPrivacy({ learnerId }: { learnerId: string }) {
  const toast = useToast(); const [ask, setAsk] = useState<'erase' | 'correct' | null>(null); const [note, setNote] = useState('');
  const send = async () => { try { await api.post(`/api/privacy/family/${learnerId}/request`, { kind: ask, note: note.trim() || null }); toast('Sent. The team will reply within 30 days.'); setAsk(null); setNote(''); } catch (e) { toast(friendly(e)); } };
  return <div className="rk-card" style={{ padding: 12, display: 'grid', gap: 6 }}>
    <b>🛡 Your child's data</b>
    <PhotoConsentFamily learnerId={learnerId} />
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      <button className="rk-btn ghost xs" onClick={() => void api.getFile(`/api/privacy/family/${learnerId}/download`, 'my-child-data.json').catch((e) => toast(friendly(e)))}>📥 Download everything we hold</button>
      <button className="rk-btn ghost xs" onClick={() => setAsk('correct')}>✏ Ask to correct it</button>
      <button className="rk-btn ghost xs" onClick={() => setAsk('erase')}>🗑 Ask to erase it</button></div>
    {ask && <div style={{ display: 'grid', gap: 6 }}><textarea className="rk-input" rows={2} maxLength={1000} placeholder={ask === 'erase' ? 'Anything we should know (optional)' : 'What should be corrected?'} value={note} onChange={(e) => setNote(e.target.value)} />
      <div style={{ display: 'flex', gap: 6 }}><button className="rk-btn primary xs" disabled={ask === 'correct' && !note.trim()} onClick={() => void send()}>Send request</button><button className="rk-btn ghost xs" onClick={() => setAsk(null)}>Cancel</button></div></div>}
  </div>;
}

/** Phase 55: the parent says whether their child may appear in photos the centre shares. */
function PhotoConsentFamily({ learnerId }: { learnerId: string }) {
  const toast = useToast(); const [c, setC] = useState<string | null>(null);
  useEffect(() => { api.get(`/api/privacy/family/${learnerId}/photo-consent`).then((r) => setC(r.data.consent)).catch(() => setC(null)); }, [learnerId]);
  if (c === null) return null;
  const set = async (v: 'yes' | 'no') => { try { await api.put(`/api/privacy/family/${learnerId}/photo-consent`, { consent: v }); setC(v); toast('Saved. Thank you.'); } catch (e) { toast(friendly(e)); } };
  return <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}><span className="rk-mini">📷 Photos that show your child:</span>
    <button className={`rk-btn xs ${c === 'yes' ? 'primary' : 'ghost'}`} aria-pressed={c === 'yes'} onClick={() => void set('yes')}>Allowed</button>
    <button className={`rk-btn xs ${c === 'no' ? 'primary' : 'ghost'}`} aria-pressed={c === 'no'} onClick={() => void set('no')}>Not allowed</button>
    {c === 'unknown' && <span className="rk-hint">Please choose.</span>}</div>;
}
