import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useBrand } from '../brand';
import { useFetch } from '../components/ui';
import { TopBar, waLink } from './DemoBooking';
import { KIKO, dayParts, rupee, whenLabel } from './demoStyle';

const STATUS: Record<string, { text: string; tone: string }> = {
  pending_payment: { text: 'Waiting for payment', tone: 'warn' }, booked: { text: 'Confirmed', tone: 'ok' }, attended: { text: 'Attended 🎉', tone: 'ok' },
  no_show: { text: 'Missed', tone: 'warn' }, cancelled: { text: 'Cancelled', tone: 'grey' }, expired: { text: 'Seat released (not paid)', tone: 'grey' },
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
  const d = q.data; const b = d?.booking; const st = b ? STATUS[b.status] ?? { text: b.status, tone: 'grey' } : null;
  const p = b ? dayParts(b.starts_at) : null;
  const wa = waLink(brand.support_phone, `Hi ${d?.organization ?? ''}, about ${d?.child_first_name ?? 'my child'}'s demo booking.`);
  return (
    <div className="rkf">
      <TopBar name={d?.organization} />
      <main className="rk-wrap" style={{ maxWidth: 640 }}>
        {q.error && !d && <div className="rk-card"><div className="rk-alert bad" role="alert">This link is not valid. Please use the latest link we sent you, or contact us.</div></div>}
        {q.loading && !d && !q.error && <p className="rk-note">Loading your booking…</p>}
        {d && b && <div className="rk-stack">
          <section className="rk-card">
            <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
              <img src={KIKO} alt="" style={{ width: 76, flex: 'none' }} />
              <div style={{ minWidth: 0 }}>
                <h1 style={{ fontSize: 26, margin: 0 }}>{d.child_first_name}'s booking</h1>
                <span className={`rk-chip ${st!.tone}`}>{st!.text}</span>
              </div>
            </div>
            <div className="rk-slot" style={{ marginTop: 16, cursor: 'default' }} aria-pressed="true">
              <span className="rk-date"><span>{p!.wk}</span><b>{p!.day}</b><span>{p!.mon}</span></span>
              <span><span className="rk-slot-title">{b.title}</span>
                <span className="rk-meta" style={{ display: 'block' }}>{p!.time} · {b.online ? 'Online' : b.location || 'At our centre'}</span>
                <span className="rk-chips">{b.amount > 0 ? <span className={`rk-chip ${b.payment_status === 'paid' ? 'ok' : 'price'}`}>{rupee(b.amount)}{b.payment_status === 'paid' ? ' · paid' : ''}</span> : <span className="rk-chip free">Free</span>}</span></span>
            </div>
            {msg && <div className="rk-alert ok" role="status" style={{ marginTop: 14 }}>{msg}</div>}
            {error && <div className="rk-alert bad" role="alert" style={{ marginTop: 14 }}>{error}</div>}
            <div className="rk-stack" style={{ marginTop: 16 }}>
              {b.join_url && <a className="rk-btn primary block" href={b.join_url} target="_blank" rel="noreferrer noopener">Join the online class</a>}
              {b.status === 'pending_payment' && (b.pay_url
                ? <><a className="rk-btn primary block" href={b.pay_url}>Pay {rupee(b.amount)} to confirm</a><p className="rk-note" style={{ textAlign: 'center' }}>{waiting ? 'Checking your payment… this page updates by itself.' : `Your seat is held until ${whenLabel(b.hold_expires_at)}.`}</p></>
                : <p className="rk-note">The time to pay has run out. If you already paid, it will show here in a few minutes.</p>)}
              {b.status === 'expired' && d.slug && <a className="rk-btn primary block" href={`/book-demo/${d.slug}`}>Book again</a>}
              {['booked', 'attended'].includes(b.status) && <a className="rk-btn ghost block" href={`${base}/calendar.ics`}>📅 Add to my calendar</a>}
              {wa && <a className="rk-btn wa block" href={wa} target="_blank" rel="noreferrer noopener">Chat with us on WhatsApp</a>}
            </div>
          </section>

          {d.can_reschedule && <section className="rk-card">
            <h2>{b.status === 'no_show' ? 'We missed you! Pick another time' : 'Need another time?'}</h2>
            {d.slots.length
              ? <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void act('/reschedule', { slot_id: slot }, 'Done! Your booking has been moved.'); }}>
                  <select className="rk-input" value={slot} onChange={(e) => setSlot(e.target.value)} aria-label="New time"><option value="">Choose a time…</option>{d.slots.map((s: any) => <option key={s.id} value={s.id}>{whenLabel(s.starts_at)} · {s.title} ({s.seats_left} left)</option>)}</select>
                  <button className="rk-btn primary block" disabled={busy || !slot}>Move my booking</button></form>
              : <p className="rk-note">No other times are open right now. Please call or message us if you need to change.</p>}
          </section>}

          {d.next_step && <section className="rk-card">
            {d.next_step.already_requested
              ? <div className="rk-alert ok">Thank you! A counsellor will call you about the next step.</div>
              : <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void act('/next-step', { course_id: course || null, call_time: call, note: note || null }, 'Thank you! A counsellor will call you soon.'); }}>
                  <h2>What's next for {d.child_first_name}? 🚀</h2>
                  <p className="rk-sub" style={{ margin: 0 }}>Tell us what your child enjoyed, and we will call you with the right course and batch timings.</p>
                  {d.next_step.courses.length > 0 && <label className="rk-field"><span>Course of interest</span><select className="rk-input" value={course} onChange={(e) => setCourse(e.target.value)}><option value="">Help me choose</option>{d.next_step.courses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
                  <label className="rk-field"><span>Best time to call</span><select className="rk-input" value={call} onChange={(e) => setCall(e.target.value)}><option value="any">Any time</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option><option value="evening">Evening</option></select></label>
                  <label className="rk-field"><span>Anything else? <small>(optional)</small></span><textarea className="rk-input" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></label>
                  <button className="rk-btn primary block" disabled={busy}>Ask a counsellor to call me</button>
                </form>}
          </section>}

          {d.can_cancel && <div style={{ textAlign: 'center' }}><button className="rk-link" disabled={busy} onClick={() => { if (confirm('Cancel this booking?')) void act('/cancel', {}, 'Your booking is cancelled. We will be in touch.'); }}>Cancel my booking</button></div>}
        </div>}
      </main>
    </div>
  );
}
