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

/** Public page from the signed link in the parent's e-mail/WhatsApp: see the booking, pay, confirm, add it to a calendar, ask for the next step. Moving or cancelling is a small link at the bottom. */
export default function DemoManage() {
  const { token = '' } = useParams(); const { brand } = useBrand();
  const base = `/api/public/demo/manage/${encodeURIComponent(token)}`;
  const q = useFetch(() => api.get(base).then((r) => r.data), [token]);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(''); const [error, setError] = useState('');
  const [slot, setSlot] = useState(''); const [course, setCourse] = useState(''); const [batch, setBatch] = useState(''); const [copied, setCopied] = useState(''); const [score, setScore] = useState<number | null>(null); const [fbNote, setFbNote] = useState(''); const [review, setReview] = useState<string | null>(null); const [call, setCall] = useState('any'); const [note, setNote] = useState(''); const [changeOpen, setChangeOpen] = useState(false);
  // Back from Razorpay the webhook may take a moment: look again a few times while the seat is still waiting.
  const waiting = q.data?.booking?.status === 'pending_payment' && new URLSearchParams(window.location.search).has('razorpay_payment_id');
  useEffect(() => { if (!waiting) return; const t = setInterval(() => q.reload(), 8000); const stop = setTimeout(() => clearInterval(t), 15 * 60_000); return () => { clearInterval(t); clearTimeout(stop); }; }, [waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (path: string, body: object, ok: string) => {
    setBusy(true); setError(''); setMsg('');
    try { await api.post(`${base}${path}`, body); setMsg(ok); q.reload(); } catch (e) { setError(friendly(e)); } finally { setBusy(false); }
  };
  const d = q.data; const b = d?.booking; const st = b ? STATUS[b.status] ?? { text: b.status, tone: 'grey' } : null;
  const p = b ? dayParts(b.starts_at) : null;
  const wa = waLink(q.data?.whatsapp_phone ?? brand.whatsapp_phone ?? brand.support_phone, `Hi ${d?.organization ?? ''}, about ${d?.child_first_name ?? 'my child'}'s demo booking.`);
  const plan = d?.plan; const share = d?.share; const ref = d?.referral; const fb = d?.feedback;
  const enrolment = plan?.enrolment; const offerFor = (id: string) => plan?.enrol?.[id] ?? null;
  const enrol = async (batchId: string) => {
    setBusy(true); setError(''); setMsg('');
    try { const r = (await api.post(`${base}/enrol`, { batch_id: batchId })).data; if (r.pay_url) { window.location.assign(r.pay_url); return; } setMsg('Enrolled! Welcome aboard 🎉'); q.reload(); }
    catch (e) { setError(friendly(e)); } finally { setBusy(false); }
  };
  const sendFeedback = async () => {
    if (score == null) return; setBusy(true); setError('');
    try { const r = (await api.post(`${base}/feedback`, { score, comment: fbNote || null })).data; setReview(r.review_url ?? null); q.reload(); }
    catch (e) { setError(friendly(e)); } finally { setBusy(false); }
  };
  useEffect(() => { if (d && window.location.hash === '#feedback') document.getElementById('feedback')?.scrollIntoView({ behavior: 'smooth' }); }, [!!d]); // eslint-disable-line react-hooks/exhaustive-deps
  const enrolBox = (id: string) => { const o = offerFor(id); if (!o) return null; return (
    <div className="rk-enrol"><div className="rk-enrol-rows"><span>First instalment ({o.plan}{o.parts > 1 ? `, 1 of ${o.parts}` : ''})</span><b>{rupee(o.first)}</b>{o.credit > 0 && <><span>Workshop fee adjusted</span><b className="minus">− {rupee(o.credit)}</b></>}<span className="tot">Pay now</span><b className="tot">{o.pay_now > 0 ? rupee(o.pay_now) : '₹0'}</b></div>
      <button type="button" className="rk-btn sun block" disabled={busy} onClick={() => void enrol(id)}>{o.pay_now > 0 ? `Enrol & pay ${rupee(o.pay_now)} now` : 'Enrol now (fully covered)'}</button>
      <p className="rk-note" style={{ textAlign: 'center', margin: '8px 0 0' }}>🔒 Secure payment with Razorpay. The seat is confirmed as soon as the payment arrives.{o.parts > 1 ? ` Total course fee ${rupee(o.total)} in ${o.parts} instalments.` : ''}</p></div>); };
  const creditLeft = plan?.credit ? Math.ceil((new Date(plan.credit.until).getTime() - Date.now()) / 86_400_000) : null;
  const copy = (text: string, what: string) => { navigator.clipboard?.writeText(text); setCopied(what); setTimeout(() => setCopied(''), 2000); };
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const sched = (x: any) => (x?.days?.length ? `${x.days.map((n: number) => days[n]).join(', ')}${x.start ? ` · ${x.start}–${x.end ?? ''}` : ''}${x.mode ? ` · ${x.mode}` : ''}` : '');
  const moveForm = d ? <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void act('/reschedule', { slot_id: slot }, 'Done! Your booking has been moved.'); setChangeOpen(false); }}>
    <select className="rk-input" value={slot} onChange={(e) => setSlot(e.target.value)} aria-label="New time"><option value="">Choose a time…</option>{d.slots.map((s: any) => <option key={s.id} value={s.id}>{whenLabel(s.starts_at)} · {s.title} ({s.seats_left} left)</option>)}</select>
    <button className="rk-btn primary block" disabled={busy || !slot}>Move my booking</button></form> : null;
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
                ? waiting
                  // back from paying: calm words instead of a second Pay button (so nobody pays twice while the bank confirms)
                  ? <div className="rk-alert info" role="status">🙏 Thank you! We are checking your payment with the bank. It usually takes <b>5–10 minutes</b>. Please don't worry and don't pay again: this page updates by itself, and you will get a message on WhatsApp or e-mail as soon as it is confirmed.</div>
                  : <><a className="rk-btn primary block" href={b.pay_url}>Pay {rupee(b.amount)} to confirm</a><p className="rk-note" style={{ textAlign: 'center' }}>{`Your seat is held until ${whenLabel(b.hold_expires_at)}. After you pay, the confirmation takes 5–10 minutes.`}</p></>
                : <p className="rk-note">The time to pay has run out. If you already paid, it will show here in a few minutes.</p>)}
              {b.status === 'expired' && d.slug && <a className="rk-btn primary block" href={`/book-demo/${d.slug}`}>Book again</a>}
              {b.status === 'booked' && (b.confirmed
                ? <p className="rk-note" style={{ textAlign: 'center', margin: 0 }}>👍 You told us you are coming. See you there!</p>
                : <button className="rk-btn primary block" disabled={busy} onClick={() => void act('/confirm', {}, 'Thank you! See you there.')}>✅ We'll be there</button>)}
              {['booked', 'attended'].includes(b.status) && <a className="rk-btn ghost block" href={`${base}/calendar.ics`}>📅 Add to my calendar</a>}
              {wa && <a className="rk-btn wa block" href={wa} target="_blank" rel="noreferrer noopener">Chat with us on WhatsApp</a>}
            </div>
          </section>

          {/* After a missed session, picking another time is the point. While a booking is live it is only a small link at the bottom (below). */}
          {d.can_reschedule && b.status === 'no_show' && <section className="rk-card">
            <h2>We missed you! Pick another time</h2>
            {d.slots.length ? moveForm : <p className="rk-note">No other times are open right now. Please call or message us.</p>}
          </section>}

          {d.kit && <section className="rk-card" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 14, alignItems: 'center' }}>
            <div style={{ fontSize: 44 }}>🧰</div>
            <div><h2 style={{ margin: 0 }}>Keep building at home</h2><p className="rk-sub" style={{ margin: '2px 0 10px' }}>{d.kit.name}{d.kit.price ? ` · ${rupee(d.kit.price)}` : ''}: the parts {d.child_first_name} used today, to keep experimenting at home.</p>
              <a className="rk-btn ghost sm" href={d.kit.url} target="_blank" rel="noreferrer noopener">See the kit →</a></div>
          </section>}
          {fb && <section className="rk-card" id="feedback">
            {fb.score != null ? <>
              <h2>Thank you for your feedback! 💜</h2>
              {(review ?? fb.review_url) ? <><p className="rk-sub">Would you share it on Google? It helps other parents find us.</p><a className="rk-btn sun block" href={review ?? fb.review_url} target="_blank" rel="noreferrer noopener">⭐ Leave a Google review</a></> : <p className="rk-sub" style={{ margin: 0 }}>We read every answer and use it to make the workshops better.</p>}
            </> : <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void sendFeedback(); }}>
              <h2>How was {d.child_first_name}'s workshop?</h2>
              <p className="rk-sub" style={{ margin: 0 }}>How likely are you to recommend us to a friend? (0 = not at all, 10 = definitely)</p>
              <div className="rk-nps">{Array.from({ length: 11 }, (_, i) => <button type="button" key={i} aria-pressed={score === i} className={i <= 6 ? 'lo' : i <= 8 ? 'mid' : 'hi'} onClick={() => setScore(i)}>{i}</button>)}</div>
              {score != null && <label className="rk-field"><span>{score >= 9 ? 'What did your child love?' : 'What could we do better?'} <small>(optional)</small></span><textarea className="rk-input" rows={2} maxLength={500} value={fbNote} onChange={(e) => setFbNote(e.target.value)} /></label>}
              <button className="rk-btn primary block" disabled={busy || score == null}>Send</button>
            </form>}
          </section>}

          {plan && <section className="rk-card">
            <h2>{d.child_first_name}'s next step 🚀</h2>
            <p className="rk-sub">What the trainer saw, and the course we recommend.</p>
            {(plan.trainer_note || plan.interests.length > 0) && <div className="rk-summary" style={{ alignItems: 'flex-start' }}><img src={KIKO} alt="" /><div>{plan.interests.length > 0 && <div className="rk-chips" style={{ marginTop: 0 }}>{plan.interests.map((x: string) => <span key={x} className="rk-chip ok">loved {x === 'ai' ? 'AI' : x}</span>)}</div>}{plan.trainer_note && <div style={{ marginTop: 6, fontStyle: 'italic' }}>"{plan.trainer_note}"</div>}<div className="rk-meta">Trainer's note</div></div></div>}
            {creditLeft != null && creditLeft >= 0 && <div className="rk-countdown" style={{ marginBottom: 14 }}><b>{creditLeft}</b><div><b style={{ fontSize: 15, color: 'var(--rk-ink)', fontFamily: 'var(--rk-sans)' }}>day{creditLeft === 1 ? '' : 's'} left</b> to enrol with your {rupee(plan.credit.amount)} adjusted in the course fee (until {whenLabel(plan.credit.until).split(' · ')[0]}).</div></div>}
            {plan.course && <div style={{ marginBottom: 12 }}><div className="rk-meta" style={{ fontWeight: 700 }}>Recommended course</div><div className="rk-slot-title" style={{ fontSize: 20 }}>{plan.course.name}</div>{plan.course.description && <p className="rk-note" style={{ marginTop: 4 }}>{plan.course.description}</p>}</div>}
            {enrolment?.status === 'enrolled' ? <div className="rk-alert ok" style={{ fontSize: 16 }}>🎉 {d.child_first_name} is enrolled in {plan.batches.find((x: any) => x.id === enrolment.batch_id)?.name ?? 'the course'}! A counsellor will call you with the class details.</div>
            : enrolment?.status === 'failed' ? <div className="rk-alert info">We received your payment, but that batch filled up just before. It is safe as credit; a counsellor will call you to pick another batch.</div>
            : plan.requested_batch_id || d.next_step?.already_requested
              ? <><div className="rk-alert ok">Thank you! A counsellor will call you to confirm {plan.batches.find((x: any) => x.id === plan.requested_batch_id)?.name ?? 'the next step'}.</div>{enrolment?.pay_url ? <a className="rk-btn sun block" style={{ marginTop: 12 }} href={enrolment.pay_url}>Finish paying to confirm your seat</a> : plan.requested_batch_id && offerFor(plan.requested_batch_id) && <div style={{ marginTop: 12 }}><div className="rk-meta" style={{ fontWeight: 700, marginBottom: 6 }}>Or confirm the seat now:</div>{enrolBox(plan.requested_batch_id)}</div>}</>
              : <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void act('/next-step', { batch_id: batch || null, course_id: !batch && course ? course : null, call_time: call, note: note || null }, 'Thank you! A counsellor will call you soon.'); }}>
                  {plan.batches.length > 0 && <><div className="rk-meta" style={{ fontWeight: 700 }}>Pick a batch that suits you</div>
                    <div className="rk-batches">{plan.batches.map((x: any) => <button type="button" key={x.id} className="rk-batch" aria-pressed={batch === x.id} disabled={x.seats_left === 0} onClick={() => setBatch(batch === x.id ? '' : x.id)}>
                      <b>{x.name}</b><span className="rk-meta">{x.course_name}{x.branch ? ` · ${x.branch}` : ''}</span>{sched(x.schedule) && <span className="rk-meta">🗓️ {sched(x.schedule)}</span>}{x.start_date && <span className="rk-meta">Starts {String(x.start_date).slice(0, 10)}</span>}
                      {x.seats_left != null && <span className={`rk-chip ${x.seats_left <= 3 ? 'rk-hot' : 'seats'}`} style={{ alignSelf: 'flex-start' }}>{x.seats_left === 0 ? 'Full' : `${x.seats_left} seats left`}</span>}</button>)}</div></>}
                  {batch && offerFor(batch) && enrolBox(batch)}
                  {batch && offerFor(batch) && <div className="rk-meta" style={{ textAlign: 'center', fontWeight: 700 }}>or</div>}
                  {!plan.batches.length && d.next_step?.courses?.length > 0 && <label className="rk-field"><span>Course of interest</span><select className="rk-input" value={course} onChange={(e) => setCourse(e.target.value)}><option value="">Help me choose</option>{d.next_step.courses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
                  <label className="rk-field"><span>Best time to call</span><select className="rk-input" value={call} onChange={(e) => setCall(e.target.value)}><option value="any">Any time</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option><option value="evening">Evening</option></select></label>
                  <label className="rk-field"><span>Anything else? <small>(optional)</small></span><textarea className="rk-input" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></label>
                  <button className={`rk-btn ${batch && offerFor(batch) ? 'ghost' : 'primary'} block`} disabled={busy}>{batch ? (offerFor(batch) ? 'Ask a counsellor to call me first' : 'Reserve my seat in this batch') : 'Ask a counsellor to call me'}</button>
                  {!(batch && offerFor(batch)) && <p className="rk-note" style={{ textAlign: 'center' }}>No payment now. A counsellor confirms the batch and fees with you.</p>}
                </form>}
          </section>}

          {share && <section className="rk-card">
            <h2>Show off the robot 🤖</h2>
            {share.certificate && <div className="rk-summary"><span style={{ fontSize: 34 }}>📜</span><div><b>Certificate of completion</b><div className="rk-meta">Code {share.certificate.code}</div></div><a className="rk-btn ghost sm" style={{ marginLeft: 'auto' }} href={`${base}/certificate.pdf`} target="_blank" rel="noreferrer noopener">Download</a></div>}
            <label className="rk-toggle"><span><b>Public page for {d.child_first_name}'s robot</b><br /><span className="rk-meta">{share.has_photo ? 'Shows the robot photo, first name and workshop. Only people with the link can see it.' : 'Shows first name and workshop (the trainer has not added a robot photo yet).'}</span></span>
              <input type="checkbox" checked={share.enabled} disabled={busy} onChange={(e) => void act('/share', { enabled: e.target.checked }, e.target.checked ? 'Your page is on. Share the link!' : 'Your page is off.')} aria-label="Public robot page" /></label>
            {share.enabled && <div className="rk-stack" style={{ marginTop: 12 }}>
              <a className="rk-btn wa block" href={`https://wa.me/?text=${encodeURIComponent(`${d.child_first_name} built a robot at ${d.organization}! 🤖 ${share.url}`)}`} target="_blank" rel="noreferrer noopener">Share on WhatsApp</a>
              <div style={{ display: 'flex', gap: 8 }}><a className="rk-btn ghost sm" href={share.url} target="_blank" rel="noreferrer noopener" style={{ flex: 1 }}>Open my page</a><button type="button" className="rk-btn ghost sm" style={{ flex: 1 }} onClick={() => copy(share.url, 'share')}>{copied === 'share' ? 'Copied ✓' : 'Copy link'}</button></div>
            </div>}
          </section>}

          {ref && <section className="rk-ref">
            <h2>Invite friends 🎁</h2>
            <p>{ref.friend_discount > 0 ? `Friends who book with your link get ${rupee(ref.friend_discount)} off their workshop seat.` : 'Know a child who would love this? Share your invite link.'}{ref.reward > 0 ? ` When a friend joins a course, you get ${rupee(ref.reward)} off your course fee.` : ''}</p>
            <div className="code"><span>{ref.link}</span><button type="button" className="rk-btn sun sm" onClick={() => copy(ref.link, 'ref')}>{copied === 'ref' ? 'Copied ✓' : 'Copy'}</button></div>
            <a className="rk-btn glass block" style={{ marginTop: 10 }} href={`https://wa.me/?text=${encodeURIComponent(`Our child loved the robot workshop at ${d.organization}! Book here${ref.friend_discount > 0 ? ` and get ${rupee(ref.friend_discount)} off` : ''}: ${ref.link}`)}`} target="_blank" rel="noreferrer noopener">Invite on WhatsApp</a>
            <div className="stats"><span><b>{ref.invited}</b>invited</span><span><b>{ref.enrolled}</b>joined a course</span></div>
          </section>}

          {!plan && d.next_step && <section className="rk-card">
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

          {b.status === 'booked' && (d.can_reschedule || d.can_cancel) && <div className="rk-quiet">
            {!changeOpen
              ? <p>Plans changed? {d.can_reschedule && d.slots.length > 0 && <><button className="rk-link" onClick={() => setChangeOpen(true)}>Pick another time</button>{d.can_cancel ? ' or ' : ''}</>}
                  {d.can_cancel && <button className="rk-link" disabled={busy} onClick={() => { if (confirm('Cancel this booking? The seat will go to another child.')) void act('/cancel', {}, 'Your booking is cancelled. We will be in touch.'); }}>cancel</button>}</p>
              : <div className="rk-card" style={{ textAlign: 'left' }}><h3 style={{ margin: '0 0 8px', fontSize: 16 }}>Pick another time</h3>{moveForm}<button className="rk-link" style={{ marginTop: 8 }} onClick={() => setChangeOpen(false)}>Keep my current time</button></div>}
          </div>}
        </div>}
      </main>
    </div>
  );
}
