import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Field, Modal, useAction, useFetch, useToast } from '../components/ui';
import { cap } from '../format';
import { KIKO, KIKO_HEAD, bandOf, rupee, whenLabel } from './demoStyle';

const TONE: Record<string, string> = { pending_payment: 'warn', booked: '', attended: 'ok', no_show: 'warn', cancelled: 'grey', expired: 'grey' };
const LABEL: Record<string, string> = { pending_payment: 'Awaiting payment', expired: 'Released (unpaid)' };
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
  const status = (b: any, to: string, ok: string) => run(async () => { await api.post(`/api/demo/bookings/${b.id}/status`, { status: to }); reload(); }, ok);
  const f: any = funnel.data; const s: any = settings.data;
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '—');
  const max = f ? Math.max(f.enquiries, f.bookings, f.confirmed, f.attended, f.converted, 1) : 1;
  const open = (slots.data ?? []).filter((x) => x.status === 'open' && new Date(x.starts_at).getTime() > Date.now()).slice(0, 6);
  return (
    <div className="rkf-admin">
      <div className="rk-head">
        <div><h1><img src={KIKO_HEAD} alt="" /> ₹299 Workshops & demos</h1>
          <p>Every family starts with a demo or the ₹299 first-robot workshop. Parents book and pay on the public page, each booking becomes a lead in the CRM, and the follow-up runs by itself.</p></div>
        <div className="rk-actions">{s?.enabled && <a className="rk-btn ghost sm" href={s.public_url} target="_blank" rel="noreferrer noopener">Open booking page ↗</a>}{manage && <button className="rk-btn primary sm" onClick={() => setModal(true)}>+ New workshop slot</button>}</div>
      </div>

      {f && <div className="rk-tiles">
        <div className="rk-tile sky"><div className="l">🎯 Enquiries (30d)</div><div className="v">{f.enquiries}</div><div className="s">from the website form</div></div>
        <div className="rk-tile iris"><div className="l">🎟️ Seats booked</div><div className="v">{f.confirmed}</div><div className="s">{f.bookings} started · {f.unpaid_released} unpaid</div></div>
        <div className="rk-tile butter"><div className="l">💳 Paid (30d)</div><div className="v">{rupee(f.revenue)}</div><div className="s">workshop fees online</div></div>
        <div className="rk-tile"><div className="l">🤖 Attended</div><div className="v">{f.attended}</div><div className="s">{pct(f.attended, f.attended + f.no_show)} show-up · {f.no_show} missed</div></div>
        <div className="rk-tile mint"><div className="l">🎓 Enrolled</div><div className="v">{f.converted}</div><div className="s">{pct(f.converted, f.attended)} of attendees</div></div>
        <div className="rk-tile pink"><div className="l">⏳ Released unpaid</div><div className="v">{f.unpaid_released}</div><div className="s">get a "book again" nudge</div></div>
      </div>}

      <div className="rk-two">
        <section className="rk-card"><h2>Pipeline</h2><p className="rk-sub" style={{ color: 'var(--rk-muted)', margin: '0 0 6px', fontSize: 13.5 }}>Last 30 days</p>
          {f ? [['Enquiries', f.enquiries], ['Booking started', f.bookings], ['Seat confirmed', f.confirmed], ['Attended', f.attended], ['Enrolled', f.converted]].map(([l, v]) => (
            <div className="rk-bar" key={l as string}><span>{l}</span><span className="track"><span className="fill" style={{ display: 'block', width: `${(100 * Number(v)) / max}%` }} /></span><b>{v}</b></div>)) : <p className="rk-note">Loading…</p>}
        </section>
        <section className="rk-card"><h2>Upcoming workshops</h2>
          {open.length ? <ul className="rk-list">{open.map((x) => (
            <li key={x.id}><span className="t">{whenLabel(x.starts_at)}</span><span style={{ color: 'var(--rk-muted)', fontSize: 13.5 }}>{x.meeting_url ? 'ONLINE' : 'OFFLINE'} · {Number(x.price) > 0 ? rupee(x.price) : 'free'} · <b style={{ color: 'var(--rk-ink)' }}>{x.booked}/{x.capacity} seats</b>{Number(x.awaiting_payment) ? ` · ${x.awaiting_payment} paying` : ''}</span></li>))}</ul>
            : <div className="rk-empty"><img src={KIKO} alt="" />No upcoming workshops. {manage && <button className="rk-link" onClick={() => setModal(true)}>Create one</button>}</div>}
        </section>
      </div>

      {s && <section className="rk-card" style={{ marginBottom: 18 }}>
        <div className="rk-head" style={{ margin: 0 }}>
          <div><h2 style={{ margin: 0 }}>Public booking page <span className={`rk-chip ${s.enabled ? 'ok' : 'grey'}`}>{s.enabled ? 'On' : 'Off'}</span></h2>
            <p style={{ margin: '4px 0 0', color: 'var(--rk-muted)', fontSize: 14 }}>{s.enabled ? 'Parents can book a seat (and pay online for paid slots) or ask for a call back.' : 'Switched off: the page shows nothing until you turn it on.'}</p></div>
          {manage && <label className="rk-switch"><input type="checkbox" checked={s.enabled} disabled={busy} onChange={(e) => run(async () => { await api.put('/api/demo/settings', { enabled: e.target.checked }); settings.reload(); }, e.target.checked ? 'Booking page is on.' : 'Booking page is off.')} /> Accept online bookings</label>}
        </div>
        {s.enabled && <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}><input className="rk-input" style={{ flex: 1, minWidth: 220 }} readOnly value={s.public_url} aria-label="Booking page link" onFocus={(e) => e.currentTarget.select()} /><button className="rk-btn ghost sm" onClick={() => { navigator.clipboard?.writeText(s.public_url); toast('Link copied.'); }}>Copy link</button></div>}
        {s.enabled && <p style={{ margin: '8px 0 0', color: 'var(--rk-muted)', fontSize: 13 }}>Track where families come from: add <code>?utm_source=instagram&amp;utm_campaign=…</code> or <code>?ref=school-name</code> to the link.</p>}
        {!s.payments_configured && <div className="rk-alert info" style={{ marginTop: 12 }}>Online payments (Razorpay) are not connected, so paid slots are hidden from the public page. Free slots and call-back requests still work.</div>}
        {manage && <div style={{ display: 'grid', gridTemplateColumns: '1fr 150px auto', gap: 10, alignItems: 'end', marginTop: 16 }}>
          <label><span style={{ fontWeight: 700, fontSize: 13.5 }}>Team inboxes for enquiries & payments</span><input className="rk-input" value={team?.alert_emails ?? s.alert_emails} onChange={(e) => setTeam({ alert_emails: e.target.value, hold_minutes: team?.hold_minutes ?? String(s.hold_minutes) })} placeholder="admissions@robokalam.in, owner@…" /></label>
          <label><span style={{ fontWeight: 700, fontSize: 13.5 }}>Hold a paid seat (min)</span><input className="rk-input" inputMode="numeric" value={team?.hold_minutes ?? String(s.hold_minutes)} onChange={(e) => setTeam({ alert_emails: team?.alert_emails ?? s.alert_emails, hold_minutes: e.target.value.replace(/\D/g, '') })} /></label>
          <button className="rk-btn primary sm" disabled={busy || !team} onClick={() => run(async () => { await api.put('/api/demo/settings', { alert_emails: team!.alert_emails, hold_minutes: Number(team!.hold_minutes) }); setTeam(null); settings.reload(); }, 'Saved.')}>Save</button>
        </div>}
        {comms && <div style={{ display: 'flex', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', alignItems: 'center', marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--rk-line)' }}>
          <div style={{ maxWidth: 720 }}><b className="rk-display" style={{ fontSize: 16 }}>⚡ Automatic journey</b><br /><span style={{ color: 'var(--rk-muted)', fontSize: 13.5 }}>Booking confirmation, a reminder the day before, a thank-you with the next step, a new time for no-shows, a nudge for unpaid seats, and enquiry follow-ups on days 1, 3 and 7. Created as e-mail rules you can edit; add WhatsApp versions with your approved AiSensy templates.</span></div>
          <div className="rk-actions"><button className="rk-btn primary sm" disabled={busy} onClick={() => run(async () => { const r = (await api.post('/api/demo/journey', {})).data; toast(r.created.length ? `${r.created.length} rule(s) created${r.email_configured ? '' : '. E-mail is not configured yet, so they wait until it is.'}` : 'The journey is already set up.'); })}>Set up the journey</button><Link className="rk-btn ghost sm" to="/settings/reminders">Automatic reminders</Link></div>
        </div>}
      </section>}

      <div className="rk-tabs" role="tablist">{([['slots', 'Workshop slots'], ['bookings', 'Bookings']] as const).map(([id, l]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{l}</button>)}</div>
      {tab === 'slots' && <section className="rk-card"><Async q={slots}>{(list: any[]) => !list.length ? <div className="rk-empty"><img src={KIKO} alt="" />No workshop slots yet. Create one, switch the booking page on, and share the link on WhatsApp or Instagram.</div> : (
        <ul className="rk-list">{list.map((x) => (
          <li key={x.id}>
            <div><span className="rk-display" style={{ fontWeight: 600, fontSize: 16 }}>{x.title}</span> {x.status === 'cancelled' && <span className="rk-chip grey">Cancelled</span>}<br />
              <span style={{ color: 'var(--rk-muted)', fontSize: 13.5 }}>{whenLabel(x.starts_at)} · {x.meeting_url ? 'online' : x.location || 'at the centre'}</span>
              <div className="rk-chips">{Number(x.price) > 0 ? <span className="rk-chip price">{rupee(x.price)}</span> : <span className="rk-chip free">Free</span>}{bandOf(x) && <span className="rk-chip">{bandOf(x)}</span>}<span className="rk-chip">{x.booked} of {x.capacity} seats</span>{Number(x.awaiting_payment) > 0 && <span className="rk-chip warn">{x.awaiting_payment} paying now</span>}{Number(x.paid) > 0 && <span className="rk-chip ok">{x.paid} paid</span>}</div></div>
            {manage && x.status === 'open' && <button className="rk-btn ghost sm" disabled={busy} onClick={() => { if (confirm(`Cancel “${x.title}”? Everyone booked on it is released and a note is added to their lead.`)) run(async () => { await api.patch(`/api/demo/slots/${x.id}`, { status: 'cancelled' }); reload(); }, 'Slot cancelled.'); }}>Cancel slot</button>}
          </li>))}</ul>)}</Async></section>}
      {tab === 'bookings' && <section className="rk-card" style={{ padding: 8 }}><Async q={bookings}>{(list: any[]) => !list.length ? <div className="rk-empty"><img src={KIKO} alt="" />No bookings yet.</div> : (
        <div className="table-wrap"><table className="rk-table"><thead><tr><th>Child</th><th>Parent</th><th>Workshop</th><th>Payment</th><th>Status</th><th /></tr></thead><tbody>
          {list.map((b) => <tr key={b.id}>
            <td><Link to={`/learners/${b.learner_id}`} style={{ fontWeight: 700, color: 'var(--rk-violet)' }}>{b.full_name}</Link><div className="muted">{b.booked_via === 'public' ? 'Booked online' : 'Booked by staff'}{b.grade ? ` · Gr ${b.grade}` : ''}{b.source ? ` · ${b.source}${b.campaign ? ` / ${b.campaign}` : ''}` : ''}{b.reschedule_count ? ` · moved ${b.reschedule_count}×` : ''}</div></td>
            <td>{b.parent_name ?? '—'}<div className="muted">{b.parent_mobile ?? ''}</div></td>
            <td>{b.slot_title}<div className="muted">{whenLabel(b.starts_at)}</div></td>
            <td>{Number(b.amount) > 0 ? <>{rupee(b.amount)}<div className="muted">{b.payment_status === 'paid' ? `paid ${whenLabel(b.paid_at)}` : b.payment_status === 'pending' ? 'waiting' : b.payment_status === 'refunded' ? 'refunded' : 'not paid'}</div></> : <span className="muted">Free</span>}</td>
            <td><span className={`rk-chip ${TONE[b.status] ?? 'grey'}`}>{LABEL[b.status] ?? cap(b.status)}</span></td>
            <td><div className="rk-actions" style={{ justifyContent: 'flex-end' }}>{manage && b.status === 'booked' && <><button className="rk-btn ghost sm" disabled={busy} onClick={() => status(b, 'attended', 'Marked as attended.')}>Attended</button><button className="rk-btn ghost sm" disabled={busy} onClick={() => status(b, 'no_show', 'Marked as no-show.')}>No-show</button><button className="rk-btn ghost sm" disabled={busy} onClick={() => status(b, 'cancelled', 'Booking cancelled.')}>Cancel</button></>}{manage && b.status === 'pending_payment' && <button className="rk-btn ghost sm" disabled={busy} onClick={() => status(b, 'cancelled', 'Seat released.')}>Release seat</button>}</div></td></tr>)}
        </tbody></table></div>)}</Async></section>}
      {modal && <SlotModal onClose={() => setModal(false)} onDone={reload} />}
    </div>
  );
}

function SlotModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction(); const [err, setErr] = useState('');
  const tomorrow = new Date(Date.now() + 24 * 3600_000); tomorrow.setHours(11, 0, 0, 0);
  const [f, setF] = useState({ title: 'Build Your First Robot', starts: localInput(tomorrow), minutes: '60', capacity: '10', meeting_url: '', location: '', price: '299', grade_min: '3', grade_max: '8' });
  const valid = f.title.trim().length >= 2 && Number(f.minutes) >= 15 && Number(f.capacity) >= 1 && (!f.grade_min || !f.grade_max || Number(f.grade_max) >= Number(f.grade_min));
  const grades = Array.from({ length: 12 }, (_, i) => i + 1);
  return (
    <Modal wide title="New workshop slot" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !valid} onClick={() => run(async () => {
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
        <Field label="Or the place (optional)"><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Robokalam Lab, Hanamkonda" /></Field>
        {err && <p className="err" role="alert">{err}</p>}
      </div>
    </Modal>
  );
}
