import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useFetch } from '../components/ui';
import { TopBar } from './DemoBooking';
import { KIKO, rupee, whenLabel } from './demoStyle';

/** Phase 30 public pages (signed links, no login): renewal, weekly progress, door check-in and the owner's monthly report. */
const dateOnly = (v: string | null | undefined) => (v ? new Date(String(v).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
function Shell({ org, children }: { org?: string; children: React.ReactNode }) {
  return <div className="rkf v3"><TopBar name={org} /><main className="rk-wrap" style={{ maxWidth: 640 }}>{children}</main></div>;
}
const Bad = ({ text }: { text: string }) => <div className="rk-card" style={{ textAlign: 'center' }}><img src={KIKO} alt="" style={{ width: 100 }} /><h1 style={{ fontSize: 24 }}>{text}</h1><p className="rk-note">Please use the latest link we sent you, or contact us.</p></div>;

export function RenewPage() {
  const { token = '' } = useParams(); const base = `/api/public/renew/${encodeURIComponent(token)}`;
  const q = useFetch(() => api.get(base).then((r) => r.data), [token]); const d = q.data;
  const [batch, setBatch] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const send = async () => { setBusy(true); setErr(''); try { await api.post(base, { batch_id: batch || null, note: note || null }); setMsg('Thank you! We will call you to confirm the seat and the fee.'); q.reload(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  return <Shell org={d?.organization}>
    {q.error && !d && <Bad text="This link is not valid" />}
    {d && <div className="rk-stack">
      <section className="rk-card">
        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}><img src={KIKO} alt="" style={{ width: 72 }} /><div><span className="rk-eyebrow">🔁 What comes next</span><h1 style={{ fontSize: 26, margin: '8px 0 0' }}>Keep {d.child_first_name} building!</h1></div></div>
        <p className="rk-sub" style={{ marginTop: 12 }}>{d.course ? <>{d.child_first_name} is in <b>{d.course}</b>{d.end_date ? <>, which ends on <b>{dateOnly(d.end_date)}</b></> : null}. </> : null}{d.next_course ? <>The next step is <b>{d.next_course}</b>.</> : 'Our team will suggest the right next course.'}</p>
      </section>
      <section className="rk-card">
        {msg || d.requested_at ? <><h2>✅ We have your request</h2><p className="rk-sub" style={{ margin: 0 }}>{msg || `You asked to continue on ${whenLabel(d.requested_at)}. We will call you to confirm.`}</p></> : <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <h2>Keep {d.child_first_name}'s seat</h2>
          {d.batches.length > 0 && <label className="rk-field"><span>Batch</span><select className="rk-input" value={batch} onChange={(e) => setBatch(e.target.value)}><option value="">Help me choose</option>{d.batches.map((b: any) => <option key={b.id} value={b.id}>{b.name}{b.start_date ? ` · starts ${dateOnly(b.start_date)}` : ''}</option>)}</select></label>}
          <label className="rk-field"><span>Anything we should know? <small>(optional)</small></span><textarea className="rk-input" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          {err && <div className="rk-alert bad">{err}</div>}
          <button className="rk-btn sun block" disabled={busy}>Yes, keep the seat</button>
          <p className="rk-note" style={{ textAlign: 'center', margin: 0 }}>No payment now. A counsellor confirms the batch and the fee with you.</p>
        </form>}
      </section>
    </div>}
  </Shell>;
}

export function ProgressPage() {
  const { token = '' } = useParams();
  const q = useFetch(() => api.get(`/api/public/progress/${encodeURIComponent(token)}`).then((r) => r.data), [token]); const d = q.data;
  return <Shell org={d?.organization}>
    {q.error && !d && <Bad text="This page is not available" />}
    {d && <div className="rk-stack">
      <section className="rk-card">
        <span className="rk-eyebrow">✨ Week of {dateOnly(d.week_start)} · {d.batch}</span>
        <h1 style={{ fontSize: 28, margin: '10px 0 6px' }}>{d.child_first_name}'s week</h1>
        <p style={{ fontSize: 17, lineHeight: 1.6, margin: 0 }}>{d.note}</p>
      </section>
      {d.photo_url && <div className="rk-photo-frame"><img src={d.photo_url} alt={`What ${d.child_first_name} built this week`} /><span className="rk-photo-badge"><img src={KIKO} alt="" /> Built by {d.child_first_name}</span></div>}
      {d.attendance.total > 0 && <section className="rk-card"><h2 style={{ margin: 0 }}>📅 Last 30 days</h2><p className="rk-sub" style={{ margin: '4px 0 0' }}>{d.child_first_name} came to <b>{d.attendance.present}</b> of <b>{d.attendance.total}</b> classes.</p></section>}
    </div>}
  </Shell>;
}

export function CheckinPage() {
  const { token = '' } = useParams(); const base = `/api/public/checkin/${encodeURIComponent(token)}`;
  const q = useFetch(() => api.get(base).then((r) => r.data), [token]); const d = q.data;
  const [digits, setDigits] = useState(''); const [done, setDone] = useState<string[] | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); setErr(''); try { setDone((await api.post(base, { digits })).data.checked_in); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  return <Shell org={d?.organization}>
    {q.error && !d && <Bad text="This check-in link is not valid" />}
    {d && <section className="rk-card" style={{ textAlign: 'center' }}>
      <img src={KIKO} alt="" style={{ width: 90 }} />
      <h1 style={{ fontSize: 26, margin: '6px 0' }}>{done ? `Welcome, ${done.join(' & ')}! 🎉` : 'Check in'}</h1>
      <p className="rk-sub">{d.title} · {whenLabel(d.starts_at)}</p>
      {done ? <p className="rk-note">You are checked in. Have fun building!</p> : !d.open ? <p className="rk-note">Check-in opens 15 minutes before the session.</p> :
        <form className="rk-stack" style={{ maxWidth: 320, margin: '0 auto' }} onSubmit={(e) => { e.preventDefault(); void go(); }}>
          <label className="rk-field"><span>Last 4 digits of the mobile you booked with</span><input className="rk-input" inputMode="numeric" maxLength={4} style={{ textAlign: 'center', fontSize: 24, letterSpacing: 8 }} value={digits} onChange={(e) => setDigits(e.target.value.replace(/\D/g, '').slice(0, 4))} autoFocus /></label>
          {err && <div className="rk-alert bad">{err}</div>}
          <button className="rk-btn sun block" disabled={busy || digits.length !== 4}>Check in</button>
        </form>}
    </section>}
  </Shell>;
}

export function OwnerReportPage() {
  const { token = '' } = useParams();
  const q = useFetch(() => api.get(`/api/public/owner-report/${encodeURIComponent(token)}`).then((r) => r.data), [token]); const d = q.data;
  return <div className="rkf v3"><TopBar name={d?.organization} /><main className="rk-wrap" style={{ maxWidth: 860 }}>
    {q.error && !d && <Bad text="This report link is not valid" />}
    {d && <OwnerReportBody d={d} />}
  </main></div>;
}

export function OwnerReportBody({ d }: { d: any }) {
  const month = new Date(`${d.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const tile = (icon: string, label: string, value: string | number, sub?: string) => <div style={{ flexDirection: 'column', alignItems: 'flex-start' }}><i>{icon}</i><b style={{ fontFamily: 'var(--rk-display)', fontSize: 28, color: 'var(--rk-ink)' }}>{value}</b><span>{label}{sub ? ` · ${sub}` : ''}</span></div>;
  return <div className="rk-stack">
    <section className="rk-card"><span className="rk-eyebrow">📈 Monthly report</span><h1 style={{ fontSize: 30, margin: '8px 0 0' }}>{d.organization} · {month}</h1></section>
    <section className="rk-card"><h2>Growth</h2><div className="rk-trust" style={{ gridTemplateColumns: 'repeat(4, 1fr)', marginTop: 12 }}>
      {tile('🎯', 'New families', d.new_families)}{tile('🤖', 'Attended a workshop', d.attended, d.camp_children ? `${d.camp_children} at camps` : undefined)}{tile('🎓', 'Joined a course', d.converted)}{tile('🔁', 'Renewals asked', d.renewals)}
    </div></section>
    <section className="rk-card"><h2>Money</h2><div className="rk-trust" style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginTop: 12 }}>
      {tile('💰', 'Collected', rupee(d.collected))}{tile('🎟️', 'From workshops', rupee(d.workshop_revenue))}{tile('🧰', 'Kit link opens', d.kit_clicks)}
    </div></section>
    <section className="rk-card"><h2>Happiness and care</h2><div className="rk-trust" style={{ gridTemplateColumns: 'repeat(4, 1fr)', marginTop: 12 }}>
      {tile('💬', 'Rating (NPS)', d.nps ?? '—', `${d.rated} rated`)}{tile('⭐', 'Opened the Google review link', d.review_clicks)}{tile('✨', 'Weekly progress notes', d.progress_notes)}{tile('⚠️', 'Children at risk now', d.at_risk_now, `${d.renewals_due_now} batches ending soon`)}
    </div></section>
    {d.top_channels.length > 0 && <section className="rk-card"><h2>Where bookings came from</h2><ul className="rk-list">{d.top_channels.map((c: any) => <li key={c.channel}><span><b>{c.channel}</b> · {c.bookings} booking{c.bookings === 1 ? '' : 's'}</span></li>)}</ul>
      {d.whatsapp_bookings > 0 && <p className="rk-note">{d.whatsapp_bookings} booked inside WhatsApp.</p>}</section>}
    <p className="rk-note" style={{ textAlign: 'center' }}>Counts only: no names or phone numbers are shown on this page.</p>
  </div>;
}
