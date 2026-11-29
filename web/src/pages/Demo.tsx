import { useState } from 'react';
import { Icon } from '../components/Icon';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Stat, Tabs, useAction, useFetch, useToast } from '../components/ui';
import { cap, fmtDateTime, fmtMoney } from '../format';

const TONE: Record<string, string> = { pending_payment: 'warn', booked: 'info', attended: 'ok', no_show: 'warn', cancelled: '', expired: '' };
const LABEL: Record<string, string> = { pending_payment: 'Awaiting payment', expired: 'Released (unpaid)' };
const band = (s: any) => (s.grade_min && s.grade_max ? `grades ${s.grade_min}–${s.grade_max}` : s.grade_min ? `grade ${s.grade_min}+` : s.grade_max ? `up to grade ${s.grade_max}` : '');
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function Demo() {
  const { can } = useAuth(); const manage = can('crm:manage'); const comms = can('comms:manage'); const toast = useToast(); const { busy, run } = useAction();
  const [tab, setTab] = useState<'slots' | 'bookings'>('slots'); const [modal, setModal] = useState(false);
  const settings = useFetch(() => api.get('/api/demo/settings').then((r) => r.data), []);
  const slots = useFetch(() => api.get('/api/demo/slots').then((r) => r.data as any[]), []);
  const bookings = useFetch(() => api.get('/api/demo/bookings').then((r) => r.data as any[]), []);
  const funnel = useFetch(() => api.get('/api/demo/funnel?days=30').then((r) => r.data), []);
  const reload = () => { slots.reload(); bookings.reload(); funnel.reload(); };
  const [team, setTeam] = useState<{ alert_emails: string; hold_minutes: string } | null>(null);
  return (
    <>
      <PageHead title="Demo classes" sub="Offer free or paid trial classes (for example a ₹299 first-robot workshop). Parents book and pay on a public page, every booking becomes a lead in the CRM, and the follow-up runs by itself." actions={manage ? <button className="btn primary" onClick={() => setModal(true)}><Icon name="plus" size={15} /> New demo slot</button> : undefined} />
      <Async q={settings}>{(s: any) => (
        <div className="card card-pad stack" style={{ marginBottom: 16 }}>
          <div className="row between wrap">
            <div><b>Public booking page</b> {s.enabled ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}<br /><span className="muted small">{s.enabled ? 'Anyone with the link can book a seat (and pay online for paid slots) or ask for a call back.' : 'Switched off: the page shows nothing until you turn it on.'}</span></div>
            {manage && <label className="row gap-s small"><input type="checkbox" checked={s.enabled} disabled={busy} onChange={(e) => run(async () => { await api.put('/api/demo/settings', { enabled: e.target.checked }); settings.reload(); }, e.target.checked ? 'Booking page is on.' : 'Booking page is off.')} /> Accept online bookings</label>}
          </div>
          {s.enabled && <div className="row gap-s wrap"><input className="input grow" readOnly value={s.public_url} aria-label="Booking page link" onFocus={(e) => e.currentTarget.select()} /><button className="btn sm" onClick={() => { navigator.clipboard?.writeText(s.public_url); toast('Link copied.'); }}>Copy link</button></div>}
          {s.enabled && <p className="muted small" style={{ margin: 0 }}>Track where families come from by adding <code>?utm_source=instagram&amp;utm_campaign=…</code> (or <code>?ref=school-name</code>) to the link. It is saved on the booking and the lead.</p>}
          {!s.payments_configured && <p className="muted small" style={{ margin: 0 }}><Icon name="info" size={13} /> Online payments are not connected, so paid slots are hidden from the public page. Free slots and enquiries still work.</p>}
          {manage && <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <Field label="Tell the team about enquiries and payments" hint="E-mail addresses, separated by commas." className="grow"><input className="input" value={team?.alert_emails ?? s.alert_emails} onChange={(e) => setTeam({ alert_emails: e.target.value, hold_minutes: team?.hold_minutes ?? String(s.hold_minutes) })} placeholder="admissions@school.in" /></Field>
            <Field label="Hold a paid seat for" hint="Minutes to pay."><input className="input" style={{ width: 90 }} inputMode="numeric" value={team?.hold_minutes ?? String(s.hold_minutes)} onChange={(e) => setTeam({ alert_emails: team?.alert_emails ?? s.alert_emails, hold_minutes: e.target.value.replace(/\D/g, '') })} /></Field>
            <button className="btn sm" disabled={busy || !team} onClick={() => run(async () => { await api.put('/api/demo/settings', { alert_emails: team!.alert_emails, hold_minutes: Number(team!.hold_minutes) }); setTeam(null); settings.reload(); }, 'Saved.')}>Save</button>
          </div>}
          {comms && <div className="row between wrap"><span className="small"><b>Automatic journey</b><br /><span className="muted">Booking confirmation, a reminder the day before, a thank-you with the next step, a new time for no-shows, a nudge for unpaid seats, and enquiry follow-ups on days 1, 3 and 7. Created as e-mail rules you can edit in Automatic reminders. Add WhatsApp versions there with your approved AiSensy templates.</span></span>
            <span className="row gap-s"><button className="btn sm" disabled={busy} onClick={() => run(async () => { const r = (await api.post('/api/demo/journey', {})).data; toast(r.created.length ? `${r.created.length} rule(s) created${r.email_configured ? '' : '. E-mail is not configured yet, so they wait until it is.'}` : 'The journey is already set up.'); })}>Set up the journey</button><Link className="btn sm ghost" to="/settings/reminders">Automatic reminders</Link></span></div>}
        </div>)}</Async>
      <Async q={funnel} rows={1}>{(f: any) => (
        <div className="grid cols-4 glance" style={{ marginBottom: 16 }}>
          <Stat label="Enquiries" value={f.enquiries} sub="last 30 days" icon="inbox" hue="sky" />
          <Stat label="Seats confirmed" value={f.confirmed} sub={`${f.unpaid_released} released unpaid`} icon="calendar" hue="violet" />
          <Stat label="Attended" value={f.attended} sub={`${f.no_show} missed`} icon="robot" hue="mint" />
          <Stat label="Joined a course" value={f.converted} sub={f.attended ? `${Math.round((100 * f.converted) / f.attended)}% of attended` : '—'} icon="cap" hue="butter" />
          <Stat label="Demo fees" value={fmtMoney(f.revenue)} sub="paid online" icon="wallet" hue="rose" />
        </div>)}</Async>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'slots', label: 'Upcoming slots' }, { id: 'bookings', label: 'Bookings' }]} />
      {tab === 'slots' && <Async q={slots}>{(list: any[]) => !list.length ? <div className="card"><Empty icon="🎈" title="No demo slots yet">Create a slot, switch the booking page on, and share the link on social media or WhatsApp.</Empty></div> : (
        <div className="stack">{list.map((s) => (
          <div className="card card-pad" key={s.id}><div className="row between wrap">
            <div><b style={{ fontSize: 16 }}>{s.title}</b> {s.status === 'cancelled' && <Badge tone="bad">Cancelled</Badge>}<br /><span className="muted small">{fmtDateTime(s.starts_at)} · {s.meeting_url ? 'online' : s.location || 'at the centre'}{band(s) ? ` · ${band(s)}` : ''} · {Number(s.price) > 0 ? fmtMoney(s.price) : 'free'} · {s.booked} of {s.capacity} seats taken{Number(s.awaiting_payment) ? ` (${s.awaiting_payment} awaiting payment)` : ''}{Number(s.paid) ? ` · ${s.paid} paid` : ''}</span></div>
            {manage && s.status === 'open' && <button className="btn sm" disabled={busy} onClick={() => { if (confirm(`Cancel “${s.title}”? Everyone booked on it is released and a note is added to their lead.`)) run(async () => { await api.patch(`/api/demo/slots/${s.id}`, { status: 'cancelled' }); reload(); }, 'Slot cancelled.'); }}>Cancel slot</button>}
          </div></div>))}</div>)}</Async>}
      {tab === 'bookings' && <div className="card"><Async q={bookings}>{(list: any[]) => !list.length ? <Empty icon="📭" title="No bookings yet" /> : (
        <div className="table-wrap"><table className="t"><thead><tr><th>Child</th><th>Parent</th><th>Demo</th><th>Payment</th><th>Status</th><th /></tr></thead><tbody>
          {list.map((b) => <tr key={b.id}><td><Link to={`/learners/${b.learner_id}`}>{b.full_name}</Link><br /><span className="muted small">{b.booked_via === 'public' ? 'Booked online' : 'Booked by staff'}{b.grade ? ` · grade ${b.grade}` : ''}{b.source ? ` · ${b.source}${b.campaign ? ` / ${b.campaign}` : ''}` : ''}{b.reschedule_count ? ` · moved ${b.reschedule_count}×` : ''}</span></td>
            <td>{b.parent_name ?? '—'}<br /><span className="muted small">{b.parent_mobile ?? ''}</span></td><td>{b.slot_title}<br /><span className="muted small">{fmtDateTime(b.starts_at)}</span></td><td>{Number(b.amount) > 0 ? <>{fmtMoney(b.amount)}<br /><span className="muted small">{b.payment_status === 'paid' ? `paid ${fmtDateTime(b.paid_at)}` : b.payment_status === 'pending' ? 'waiting' : b.payment_status === 'refunded' ? 'refunded' : 'not paid'}</span></> : <span className="muted">Free</span>}</td><td><Badge tone={TONE[b.status]}>{LABEL[b.status] ?? cap(b.status)}</Badge></td>
            <td className="nowrap">{manage && b.status === 'booked' && <><button className="btn sm" disabled={busy} onClick={() => run(async () => { await api.post(`/api/demo/bookings/${b.id}/status`, { status: 'attended' }); reload(); }, 'Marked as attended.')}>Attended</button>{' '}<button className="btn sm" disabled={busy} onClick={() => run(async () => { await api.post(`/api/demo/bookings/${b.id}/status`, { status: 'no_show' }); reload(); }, 'Marked as no-show.')}>No-show</button>{' '}<button className="btn sm" disabled={busy} onClick={() => run(async () => { await api.post(`/api/demo/bookings/${b.id}/status`, { status: 'cancelled' }); reload(); }, 'Booking cancelled.')}>Cancel</button></>}{manage && b.status === 'pending_payment' && <button className="btn sm" disabled={busy} onClick={() => run(async () => { await api.post(`/api/demo/bookings/${b.id}/status`, { status: 'cancelled' }); reload(); }, 'Seat released.')}>Release seat</button>}</td></tr>)}
        </tbody></table></div>)}</Async></div>}
      {modal && <SlotModal onClose={() => setModal(false)} onDone={reload} />}
    </>
  );
}

function SlotModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction(); const [err, setErr] = useState('');
  const tomorrow = new Date(Date.now() + 24 * 3600_000); tomorrow.setHours(11, 0, 0, 0);
  const [f, setF] = useState({ title: 'Free robotics demo class', starts: localInput(tomorrow), minutes: '60', capacity: '10', meeting_url: '', location: '', price: '0', grade_min: '', grade_max: '' });
  const valid = f.title.trim().length >= 2 && Number(f.minutes) >= 15 && Number(f.capacity) >= 1 && (!f.grade_min || !f.grade_max || Number(f.grade_max) >= Number(f.grade_min));
  const grades = Array.from({ length: 12 }, (_, i) => i + 1);
  return (
    <Modal wide title="New demo slot" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !valid} onClick={() => run(async () => {
      setErr(''); const start = new Date(f.starts);
      try { await api.post('/api/demo/slots', { title: f.title, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + Number(f.minutes) * 60_000).toISOString(), capacity: Number(f.capacity), meeting_url: f.meeting_url || null, location: f.location || null, price: Number(f.price) || 0, grade_min: f.grade_min ? Number(f.grade_min) : null, grade_max: f.grade_max ? Number(f.grade_max) : null }); toast('Slot created.'); onDone(); onClose(); }
      catch (e: any) { setErr(e?.message ?? 'Could not save.'); throw e; } })}>{busy ? 'Saving…' : 'Create slot'}</button></>}>
      <div className="stack">
        <Field label="Title"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus /></Field>
        <div className="row wrap"><Field label="Starts"><input className="input" type="datetime-local" value={f.starts} onChange={(e) => setF({ ...f, starts: e.target.value })} /></Field><Field label="Minutes"><input className="input" style={{ width: 90 }} inputMode="numeric" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value.replace(/\D/g, '') })} /></Field><Field label="Seats"><input className="input" style={{ width: 90 }} inputMode="numeric" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value.replace(/\D/g, '') })} /></Field></div>
        <div className="row wrap">
          <Field label="Fee (₹)" hint="0 = free. Paid seats are paid online with Razorpay and kept as credit toward the course."><input className="input" style={{ width: 110 }} inputMode="numeric" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="From grade"><select className="input" value={f.grade_min} onChange={(e) => setF({ ...f, grade_min: e.target.value })}><option value="">Any</option>{grades.map((g) => <option key={g} value={g}>{g}</option>)}</select></Field>
          <Field label="To grade"><select className="input" value={f.grade_max} onChange={(e) => setF({ ...f, grade_max: e.target.value })}><option value="">Any</option>{grades.map((g) => <option key={g} value={g}>{g}</option>)}</select></Field>
        </div>
        <Field label="Online link (optional)" hint="Shown only to people who booked."><input className="input" value={f.meeting_url} onChange={(e) => setF({ ...f, meeting_url: e.target.value })} placeholder="https://meet.google.com/…" /></Field>
        <Field label="Or the place (optional)"><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Robokalam centre, Anna Nagar" /></Field>
        {err && <p className="err" role="alert">{err}</p>}
      </div>
    </Modal>
  );
}
