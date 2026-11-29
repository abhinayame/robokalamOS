import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { BrandMark, useBrand } from '../brand';
import { Field, useFetch } from '../components/ui';
import { fmtDateTime, fmtMoney } from '../format';

const STATUS: Record<string, { text: string; tone: string }> = {
  pending_payment: { text: 'Waiting for payment', tone: 'warn' }, booked: { text: 'Confirmed', tone: 'ok' }, attended: { text: 'Attended', tone: 'ok' },
  no_show: { text: 'Missed', tone: 'warn' }, cancelled: { text: 'Cancelled', tone: '' }, expired: { text: 'Seat released (not paid)', tone: '' },
};

/** Public page from the signed link in the parent's e-mail/WhatsApp: see the booking, pay, move it, cancel it, add it to a calendar, ask for the next step. */
export default function DemoManage() {
  const { token = '' } = useParams(); const { brand } = useBrand();
  const base = `/api/public/demo/manage/${encodeURIComponent(token)}`;
  const q = useFetch(() => api.get(base).then((r) => r.data), [token]);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(''); const [error, setError] = useState('');
  const [slot, setSlot] = useState(''); const [course, setCourse] = useState(''); const [call, setCall] = useState('any'); const [note, setNote] = useState('');
  // Back from Razorpay the webhook may take a moment: look again a few times while the seat is still waiting.
  const waiting = q.data?.booking?.status === 'pending_payment' && new URLSearchParams(window.location.search).has('razorpay_payment_id');
  useEffect(() => { if (!waiting) return; const t = setInterval(() => q.reload(), 4000); const stop = setTimeout(() => clearInterval(t), 60_000); return () => { clearInterval(t); clearTimeout(stop); }; }, [waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (path: string, body: object, ok: string) => {
    setBusy(true); setError(''); setMsg('');
    try { await api.post(`${base}${path}`, body); setMsg(ok); q.reload(); } catch (e) { setError(friendly(e)); } finally { setBusy(false); }
  };
  const d = q.data; const b = d?.booking; const st = b ? STATUS[b.status] ?? { text: b.status, tone: '' } : null;
  return (
    <div className="login-wrap"><div className="card login-card stack" style={{ maxWidth: 560 }}>
      <div className="login-brand"><BrandMark size={brand.logo_url ? 72 : undefined} /><h1>Your demo booking</h1>{d && <p className="muted" style={{ margin: '4px 0 0' }}>{d.organization}</p>}</div>
      {q.error && !d && <div className="badge bad" role="alert" style={{ whiteSpace: 'normal', padding: '10px 14px' }}>This link is not valid. Please use the latest link we sent you, or contact us.</div>}
      {q.loading && !d && !q.error && <p className="muted">Loading your booking…</p>}
      {d && b && <>
        <div className="row between wrap"><b style={{ fontSize: 17 }}>{d.child_first_name}</b><span className={`badge ${st!.tone}`}>{st!.text}</span></div>
        <dl className="kv"><dt>Demo</dt><dd>{b.title}</dd><dt>When</dt><dd>{fmtDateTime(b.starts_at)}</dd><dt>Where</dt><dd>{b.online ? 'Online' : b.location || 'At our centre'}</dd>
          {b.amount > 0 && <><dt>Fee</dt><dd>{fmtMoney(b.amount)} {b.payment_status === 'paid' ? <span className="badge ok">Paid</span> : null}</dd></>}
          {b.join_url && <><dt>Join</dt><dd><a href={b.join_url} target="_blank" rel="noreferrer noopener">Open the class link</a></dd></>}</dl>
        {msg && <div className="badge ok" role="status" style={{ whiteSpace: 'normal', padding: '8px 12px' }}><Icon name="check" size={14} /> {msg}</div>}
        {error && <div className="badge bad" role="alert" style={{ whiteSpace: 'normal', padding: '8px 12px' }}>{error}</div>}

        {b.status === 'pending_payment' && (b.pay_url
          ? <><a className="btn primary" href={b.pay_url} style={{ justifyContent: 'center' }}>Pay {fmtMoney(b.amount)} to confirm</a><p className="muted small" style={{ margin: 0 }}>{waiting ? 'Checking your payment… this page updates by itself.' : `The seat is held until ${fmtDateTime(b.hold_expires_at)}.`}</p></>
          : <p className="muted">The time to pay has run out. If you already paid, it will show here in a few minutes.</p>)}
        {b.status === 'expired' && d.slug && <a className="btn primary" href={`/book-demo/${d.slug}`} style={{ justifyContent: 'center' }}>Book again</a>}
        {['booked', 'attended'].includes(b.status) && <a className="btn" href={`${base}/calendar.ics`} style={{ justifyContent: 'center' }}><Icon name="calendar" size={15} /> Add to my calendar</a>}

        {d.can_reschedule && (d.slots.length
          ? <form className="stack" onSubmit={(e) => { e.preventDefault(); void act('/reschedule', { slot_id: slot }, 'Done! Your booking has been moved.'); }}>
              <Field label={b.status === 'no_show' ? 'We missed you. Pick another time' : 'Need another time?'}><select className="input" value={slot} onChange={(e) => setSlot(e.target.value)}><option value="">Choose a time…</option>{d.slots.map((s: any) => <option key={s.id} value={s.id}>{fmtDateTime(s.starts_at)} · {s.title} ({s.seats_left} left)</option>)}</select></Field>
              <button className="btn" disabled={busy || !slot}>Move my booking</button></form>
          : <p className="muted small" style={{ margin: 0 }}>No other times are open right now. Please call us if you need to change.</p>)}

        {d.can_cancel && <button className="btn ghost sm" disabled={busy} onClick={() => { if (confirm('Cancel this demo booking?')) void act('/cancel', {}, 'Your booking is cancelled. We will be in touch.'); }}>Cancel my booking</button>}

        {d.next_step && (d.next_step.already_requested
          ? <div className="badge ok" style={{ whiteSpace: 'normal', padding: '10px 14px' }}>Thank you! A counsellor will call you about the next step.</div>
          : <form className="card card-pad stack" onSubmit={(e) => { e.preventDefault(); void act('/next-step', { course_id: course || null, call_time: call, note: note || null }, 'Thank you! A counsellor will call you soon.'); }}>
              <b>What next for {d.child_first_name}?</b>
              <p className="muted small" style={{ margin: 0 }}>Tell us what interested your child, and we will call you with the right course and batch timings.</p>
              {d.next_step.courses.length > 0 && <Field label="Course of interest"><select className="input" value={course} onChange={(e) => setCourse(e.target.value)}><option value="">Help me choose</option>{d.next_step.courses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
              <Field label="Best time to call"><select className="input" value={call} onChange={(e) => setCall(e.target.value)}><option value="any">Any time</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option><option value="evening">Evening</option></select></Field>
              <Field label="Anything else? (optional)"><textarea className="input" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
              <button className="btn primary" disabled={busy} style={{ justifyContent: 'center' }}>Ask a counsellor to call me</button>
            </form>)}
      </>}
    </div></div>
  );
}
