import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Stat, useAction, useFetch, useToast } from '../components/ui';
import { fmtDateTime, fmtMobile, fmtMoney } from '../format';
import { LearnerFind } from './FeeProofs';
import '../events.css';

/**
 * Phase 45: competitions, workshops and events. Staff create an event, open it, share the public sign-up link, register teams at the desk,
 * take fees (online through a Razorpay link, or at the desk), record results and issue participation certificates.
 */
const KIND: Record<string, string> = { competition: '🏆 Competition', event: '🎪 Event', workshop: '🛠️ Workshop', exhibition: '🖼️ Exhibition' };
const ESTATUS: Record<string, [string, string]> = { draft: ['', 'Draft'], open: ['ok', 'Registration open'], closed: ['warn', 'Registration closed'], done: ['info', 'Done'], cancelled: ['bad', 'Cancelled'] };
const TSTATUS: Record<string, [string, string]> = { registered: ['ok', 'Registered'], pending_payment: ['warn', 'Waiting for payment'], cancelled: ['', 'Cancelled'] };
const local = (v?: string | null) => { if (!v) return ''; const d = new Date(v); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const iso = (v: string) => (v ? new Date(v).toISOString() : null);

export default function Competitions() {
  const { id } = useParams();
  return id ? <EventDetail id={id} /> : <EventList />;
}

function EventList() {
  const q = useFetch(() => api.get('/api/events').then((r) => r.data.items as any[]), []);
  const [editing, setEditing] = useState<any>(null); const nav = useNavigate();
  return <>
    <PageHead title="Competitions & events" sub="Robotics competitions, workshops and open days: registration, teams, fees, reminders and certificates in one place." actions={<button className="btn primary" onClick={() => setEditing({})}>＋ New event</button>} />
    <Async q={q}>{(rows) => !rows.length ? <div className="card"><Empty icon="🏆" title="No events yet" action={<button className="btn primary" onClick={() => setEditing({})}>Create the first one</button>}>Create a competition or workshop, open registration and share the sign-up link with families.</Empty></div>
      : <div className="ev-grid">{rows.map((e) => <button key={e.id} className={`card ev-card k-${e.kind}`} onClick={() => nav(`/competitions/${e.id}`)}>
          <div className="ev-when"><b>{new Date(e.starts_at).toLocaleDateString('en-IN', { day: 'numeric' })}</b><span>{new Date(e.starts_at).toLocaleDateString('en-IN', { month: 'short' })}</span></div>
          <div className="ev-body"><span className="muted small">{KIND[e.kind] ?? e.kind}</span><b className="ev-title">{e.title}</b>
            <div className="row wrap" style={{ gap: 6 }}><Badge tone={ESTATUS[e.status]?.[0] ?? ''}>{ESTATUS[e.status]?.[1] ?? e.status}</Badge>
              <span className="muted small">{e.teams ?? 0} team{e.teams === 1 ? '' : 's'}{e.capacity ? ` of ${e.capacity}` : ''} · {e.children ?? 0} children{e.fee > 0 ? ` · ${fmtMoney(e.collected ?? 0)} collected` : ' · free'}</span></div></div>
        </button>)}</div>}</Async>
    {editing && <EventForm initial={editing} close={() => setEditing(null)} done={(id) => { setEditing(null); nav(`/competitions/${id}`); }} />}
  </>;
}

function EventForm({ initial, close, done }: { initial: any; close: () => void; done: (id: string) => void }) {
  const designs = useFetch(() => api.get('/api/certificates/designs').then((r) => (r.data as any[]).filter((d) => d.status === 'active')).catch(() => [] as any[]), []);
  const branches = useFetch(() => api.get('/api/branches').then((r) => r.data as any[]), []);
  const [f, setF] = useState({ title: initial.title ?? '', kind: initial.kind ?? 'competition', description: initial.description ?? '', venue: initial.venue ?? '', starts_at: local(initial.starts_at), ends_at: local(initial.ends_at), register_by: local(initial.register_by),
    fee: String(initial.fee ?? 0), team_min: String(initial.team_min ?? 1), team_max: String(initial.team_max ?? 1), capacity: initial.capacity ? String(initial.capacity) : '', grade_min: initial.grade_min ?? '', grade_max: initial.grade_max ?? '',
    open_to_public: initial.open_to_public ?? true, certificate_design_id: initial.certificate_design_id ?? '', branch_id: initial.branch_id ?? '', status: initial.status ?? 'draft' });
  const { busy, run } = useAction();
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const save = () => run(async () => {
    const body = { ...f, description: f.description || null, venue: f.venue || null, starts_at: iso(f.starts_at), ends_at: iso(f.ends_at), register_by: iso(f.register_by), fee: Number(f.fee || 0), team_min: Number(f.team_min), team_max: Number(f.team_max),
      capacity: f.capacity ? Number(f.capacity) : null, grade_min: f.grade_min === '' ? null : Number(f.grade_min), grade_max: f.grade_max === '' ? null : Number(f.grade_max), certificate_design_id: f.certificate_design_id || null, branch_id: f.branch_id || null };
    const r = initial.id ? await api.put(`/api/events/${initial.id}`, body) : await api.post('/api/events', body);
    done(initial.id ?? r.data.id);
  });
  return <Modal wide title={initial.id ? 'Edit event' : 'New event'} onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || f.title.trim().length < 3 || !f.starts_at} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button></>}>
    <div className="grid cols-2 ev-form">
      <Field label="Name"><input className="input" value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder="Robo Race 2026" autoFocus /></Field>
      <Field label="Kind"><select className="input" value={f.kind} onChange={(e) => set({ kind: e.target.value })}>{Object.entries(KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label="Starts"><input className="input" type="datetime-local" value={f.starts_at} onChange={(e) => set({ starts_at: e.target.value })} /></Field>
      <Field label="Ends (optional)"><input className="input" type="datetime-local" value={f.ends_at} onChange={(e) => set({ ends_at: e.target.value })} /></Field>
      <Field label="Registration closes (optional)"><input className="input" type="datetime-local" value={f.register_by} onChange={(e) => set({ register_by: e.target.value })} /></Field>
      <Field label="Venue"><input className="input" value={f.venue} onChange={(e) => set({ venue: e.target.value })} placeholder="Hall B, HITEX" /></Field>
      <Field label="Fee per team (₹)" hint="0 for a free event."><input className="input" inputMode="decimal" value={f.fee} onChange={(e) => set({ fee: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
      <Field label="Places (teams)" hint="Leave empty for no limit."><input className="input" inputMode="numeric" value={f.capacity} onChange={(e) => set({ capacity: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Team size"><div className="row" style={{ gap: 6 }}><input className="input" aria-label="Smallest team" inputMode="numeric" value={f.team_min} onChange={(e) => set({ team_min: e.target.value.replace(/\D/g, '') })} /><span>to</span><input className="input" aria-label="Largest team" inputMode="numeric" value={f.team_max} onChange={(e) => set({ team_max: e.target.value.replace(/\D/g, '') })} /></div></Field>
      <Field label="Grades (optional)"><div className="row" style={{ gap: 6 }}><input className="input" aria-label="Lowest grade" inputMode="numeric" value={f.grade_min} onChange={(e) => set({ grade_min: e.target.value.replace(/\D/g, '') })} /><span>to</span><input className="input" aria-label="Highest grade" inputMode="numeric" value={f.grade_max} onChange={(e) => set({ grade_max: e.target.value.replace(/\D/g, '') })} /></div></Field>
      <Field label="Branch (optional)"><select className="input" value={f.branch_id} onChange={(e) => set({ branch_id: e.target.value })}><option value="">Any</option>{(branches.data ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
      <Field label="Certificate design (optional)"><select className="input" value={f.certificate_design_id} onChange={(e) => set({ certificate_design_id: e.target.value })}><option value="">None</option>{(designs.data ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
      <Field label="Status"><select className="input" value={f.status} onChange={(e) => set({ status: e.target.value })}>{Object.entries(ESTATUS).map(([v, [, l]]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <label className="row" style={{ gap: 8, alignSelf: 'end' }}><input type="checkbox" checked={f.open_to_public} onChange={(e) => set({ open_to_public: e.target.checked })} /> Families who are not students yet can register</label>
    </div>
    <Field label="Description (shown on the sign-up page)"><textarea className="input" rows={4} value={f.description} onChange={(e) => set({ description: e.target.value })} placeholder="What children build, rules, what to bring…" /></Field>
  </Modal>;
}

function EventDetail({ id }: { id: string }) {
  const { can } = useAuth();
  const q = useFetch(() => api.get(`/api/events/${id}`).then((r) => r.data), [id]);
  const [edit, setEdit] = useState(false); const [adding, setAdding] = useState(false); const [paying, setPaying] = useState<any>(null);
  const { busy, run } = useAction(); const toast = useToast();
  return <Async q={q}>{(d: any) => { const e = d.event; const teams = d.teams as any[]; const live = teams.filter((t) => t.status !== 'cancelled');
    const paid = teams.filter((t) => t.payment_status === 'paid').reduce((s, t) => s + t.amount, 0);
    return <>
      <PageHead title={e.title} sub={<>{KIND[e.kind]} · {fmtDateTime(e.starts_at)}{e.venue ? ` · ${e.venue}` : ''}</>} actions={<div className="row wrap" style={{ gap: 6 }}>
        <Link className="btn" to="/competitions">← All events</Link><button className="btn" onClick={() => setEdit(true)}>Edit</button>
        {e.status === 'draft' && <button className="btn primary" disabled={busy} onClick={() => void run(async () => { await api.put(`/api/events/${e.id}`, { ...e, status: 'open' }); q.reload(); }, 'Registration is open.')}>Open registration</button>}</div>} />
      <div className="grid cols-4" style={{ marginBottom: 14 }}>
        <Stat label="Status" value={ESTATUS[e.status]?.[1] ?? e.status} icon="flag" hue="violet" />
        <Stat label="Teams" value={`${live.length}${e.capacity ? ` / ${e.capacity}` : ''}`} icon="users" hue="sky" sub={`${live.reduce((s, t) => s + t.members.length, 0)} children`} />
        <Stat label="Fee collected" value={fmtMoney(paid)} icon="wallet" hue="mint" sub={e.fee > 0 ? `${fmtMoney(e.fee)} per team` : 'Free event'} />
        <Stat label="Certificates" value={teams.reduce((s, t) => s + t.members.filter((m: any) => m.certificate_id).length, 0)} icon="certificate" hue="butter" sub={e.certificate_design_id ? 'Design chosen' : 'No design chosen'} />
      </div>
      {e.open_to_public && <div className="card card-pad row wrap ev-share" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
        <span className="small"><b>Sign-up page:</b> <a href={d.public_url} target="_blank" rel="noreferrer">{d.public_url}</a>{e.status !== 'open' && <span className="muted"> (opens when registration is open)</span>}</span>
        <button className="btn sm" onClick={() => { void navigator.clipboard?.writeText(d.public_url).catch(() => undefined); toast('Link copied.'); }}>Copy link</button></div>}
      <div className="card">
        <div className="card-head"><h2>Teams</h2><span className="row wrap" style={{ gap: 6 }}>
          {e.status === 'open' && <button className="btn sm primary" onClick={() => setAdding(true)}>＋ Register a team</button>}
          {e.certificate_design_id && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/events/${e.id}/certificates`, {}); q.reload(); toast(r.data.issued ? `Issued ${r.data.issued} certificate${r.data.issued === 1 ? '' : 's'}.` : 'Everyone already has a certificate.'); })}>Issue certificates</button>}</span></div>
        {!teams.length ? <Empty compact icon="👥" title="No teams yet">{e.status === 'open' ? 'Share the sign-up link, or register a team here.' : 'Open registration to start taking teams.'}</Empty>
          : <div className="table-wrap"><table className="t"><thead><tr><th>Team</th><th>Children</th><th>Contact</th><th>Status</th><th>Result</th><th /></tr></thead><tbody>
            {teams.map((t) => <tr key={t.id} style={t.status === 'cancelled' ? { opacity: .55 } : undefined}>
              <td><b>{t.name}</b><br /><span className="muted small">{t.created_via === 'public' ? 'Signed up online' : 'Added by staff'}</span></td>
              <td>{t.members.map((m: any) => <div key={m.learner_id} className="small"><Link to={`/learners/${m.learner_id}`}>{m.full_name}</Link>{m.certificate_code && <> · <span className="mono">{m.certificate_code}</span></>}</div>)}</td>
              <td className="small">{t.contact_name}{t.contact_phone && <><br />{fmtMobile(t.contact_phone)}</>}</td>
              <td><Badge tone={TSTATUS[t.status]?.[0] ?? ''}>{TSTATUS[t.status]?.[1] ?? t.status}</Badge>{t.amount > 0 && <div className="small">{t.payment_status === 'paid' ? <span className="ok">Paid {fmtMoney(t.amount)}</span> : t.status !== 'cancelled' ? <span className="muted">{fmtMoney(t.amount)} due</span> : null}</div>}</td>
              <td>{t.status === 'registered' ? <ResultCell t={t} onSaved={q.reload} /> : '—'}</td>
              <td className="right nowrap">{t.pay_url && <button className="btn sm" onClick={() => { void navigator.clipboard?.writeText(t.pay_url).catch(() => undefined); toast('Payment link copied.'); }}>Copy pay link</button>}
                {t.amount > 0 && t.payment_status !== 'paid' && t.status !== 'cancelled' && can('payment:record') && <> <button className="btn sm" onClick={() => setPaying(t)}>Paid at desk</button></>}
                {t.status !== 'cancelled' && <> <button className="btn sm ghost" disabled={busy} onClick={() => { if (confirm(`Cancel team "${t.name}"?`)) void run(async () => { const r = await api.post(`/api/events/teams/${t.id}/cancel`, {}); q.reload(); if (r.data.refund_needed) toast('Cancelled. This team had paid: record the refund in Fees.'); }); }}>Cancel</button></>}</td>
            </tr>)}</tbody></table></div>}
      </div>
      {edit && <EventForm initial={e} close={() => setEdit(false)} done={() => { setEdit(false); q.reload(); }} />}
      {adding && <TeamModal e={e} close={() => setAdding(false)} done={() => { setAdding(false); q.reload(); }} />}
      {paying && <PaidModal t={paying} close={() => setPaying(null)} done={() => { setPaying(null); q.reload(); }} />}
    </>; }}</Async>;
}

function ResultCell({ t, onSaved }: { t: any; onSaved: () => void }) {
  const [v, setV] = useState(t.result ?? ''); const { busy, run } = useAction();
  const dirty = (t.result ?? '') !== v.trim();
  return <div className="row" style={{ gap: 4 }}><input className="input" style={{ minWidth: 100, maxWidth: 150 }} aria-label={`Result for ${t.name}`} placeholder="e.g. 2nd place" maxLength={60} value={v} onChange={(e) => setV(e.target.value)} />
    {dirty && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.put(`/api/events/teams/${t.id}/result`, { result: v.trim() || null }); onSaved(); })}>Save</button>}</div>;
}

function TeamModal({ e, close, done }: { e: any; close: () => void; done: () => void }) {
  const [name, setName] = useState(''); const [members, setMembers] = useState<{ id: string; name: string }[]>([]); const [link, setLink] = useState(false);
  const { busy, run } = useAction(); const toast = useToast();
  const save = () => run(async () => { const r = await api.post(`/api/events/${e.id}/teams`, { name, learner_ids: members.map((m) => m.id), pay_link: link });
    if (r.data.pay_url) { await navigator.clipboard?.writeText(r.data.pay_url).catch(() => undefined); toast('Team added. Payment link copied: the place is held for 30 minutes.'); } else toast('Team registered.'); done(); });
  return <Modal title="Register a team" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || name.trim().length < 2 || members.length < e.team_min || members.length > e.team_max} onClick={() => void save()}>Register</button></>}>
    <Field label="Team name"><input className="input" value={name} onChange={(ev) => setName(ev.target.value)} autoFocus /></Field>
    <Field label={`Children (${e.team_min === e.team_max ? e.team_min : `${e.team_min}–${e.team_max}`})`}>
      <div className="stack" style={{ gap: 6 }}>{members.map((m) => <div key={m.id} className="row" style={{ gap: 6 }}><span className="grow">{m.name}</span><button className="btn sm ghost" aria-label={`Remove ${m.name}`} onClick={() => setMembers(members.filter((x) => x.id !== m.id))}>×</button></div>)}
        {members.length < e.team_max && <LearnerFind key={members.length} onPick={(l) => !members.some((x) => x.id === l.id) && setMembers([...members, l])} />}</div></Field>
    {e.fee > 0 && <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={link} onChange={(ev) => setLink(ev.target.checked)} /> Create a Razorpay payment link for {fmtMoney(e.fee)} (otherwise mark it paid at the desk)</label>}
  </Modal>;
}

function PaidModal({ t, close, done }: { t: any; close: () => void; done: () => void }) {
  const [method, setMethod] = useState('cash'); const [ref, setRef] = useState(''); const { busy, run } = useAction();
  return <Modal title={`${t.name}: fee received`} onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/events/teams/${t.id}/paid`, { method, reference: ref || null }); done(); }, 'Recorded with a receipt.')}>Record {fmtMoney(t.amount)}</button></>}>
    <Field label="How was it paid?"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option><option value="other">Other</option></select></Field>
    {method !== 'cash' && <Field label="Reference / UTR"><input className="input" value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
    <p className="muted small" style={{ margin: 0 }}>Recorded in Fees as an event fee with a receipt. It is not used for course dues.</p>
  </Modal>;
}
