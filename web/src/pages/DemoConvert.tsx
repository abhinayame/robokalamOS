import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { Async, useAction, useFetch, useToast } from '../components/ui';
import { KIKO, rupee, whenLabel } from './demoStyle';

const STATUS: Record<string, [string, string]> = { enrolled: ['ok', 'Enrolled'], pending: ['warn', 'Waiting for payment'], failed: ['bad', 'Paid, batch full'], expired: ['grey', 'Link expired'], cancelled: ['grey', 'Cancelled'] };

export function EnrolmentsTab() {
  const q = useFetch(() => api.get('/api/demo/enrolments').then((r) => r.data as any[]), []);
  return <section className="rk-card"><Async q={q}>{(list: any[]) => !list.length ? <div className="rk-empty"><img src={KIKO} alt="" />No online enrolments yet. Turn it on per course under Booking page settings → Online enrolment, then families see "Enrol & pay" on their page after the workshop.</div> : (
    <div className="table-wrap"><table className="rk-table"><thead><tr><th>Child</th><th>Batch</th><th>Paid now</th><th>Status</th></tr></thead><tbody>
      {list.map((e) => <tr key={e.id}><td><Link to={`/learners/${e.learner_id}`} style={{ fontWeight: 700, color: 'var(--rk-violet)' }}>{e.full_name}</Link><div className="muted">{whenLabel(e.created_at)}</div></td><td>{e.batch_name}<div className="muted">{e.plan_name}</div></td>
        <td><b>{rupee(e.amount)}</b>{Number(e.credit) > 0 && <div className="muted">+ {rupee(e.credit)} workshop credit</div>}</td>
        <td><span className={`rk-chip ${(STATUS[e.status] ?? ['grey'])[0]}`}>{(STATUS[e.status] ?? ['', e.status])[1]}</span>{e.failure_reason && <div className="muted">{e.failure_reason}</div>}</td></tr>)}
    </tbody></table></div>)}</Async></section>;
}

export function RoiTab({ manage }: { manage: boolean }) {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const q = useFetch(() => api.get(`/api/demo/roi?month=${month}`).then((r) => r.data), [month]);
  const { busy, run } = useAction(); const [spend, setSpend] = useState({ channel: '', amount: '' });
  return <section className="rk-card"><Async q={q}>{(d: any) => <>
    <div className="rk-toolbar">
      <div><h2 style={{ margin: 0 }}>Cost per enrolment</h2><span style={{ color: 'var(--rk-muted)', fontSize: 13.5 }}>Families who first came in this month, by where they came from.</span></div>
      <input className="rk-input" style={{ maxWidth: 180 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" />
    </div>
    <div className="rk-tiles" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))', margin: '0 0 16px' }}>
      <div className="rk-tile iris"><div className="l">💸 Ad spend</div><div className="v">{rupee(d.totals.spend)}</div></div>
      <div className="rk-tile sky"><div className="l">🎯 Families</div><div className="v">{d.totals.leads}</div><div className="s">{d.totals.booked} booked</div></div>
      <div className="rk-tile mint"><div className="l">🎓 Enrolled</div><div className="v">{d.totals.enrolled}</div><div className="s">{rupee(d.totals.revenue)} collected</div></div>
      <div className="rk-tile butter"><div className="l">⚖️ Cost per enrolment</div><div className="v">{d.totals.cost_per_enrolment ? rupee(d.totals.cost_per_enrolment) : '—'}</div></div>
    </div>
    {!d.channels.length ? <div className="rk-empty"><img src={KIKO} alt="" />No families this month yet.</div> : <div className="table-wrap"><table className="rk-table"><thead><tr><th>Channel</th><th>Spend</th><th>Families</th><th>Booked</th><th>Attended</th><th>Enrolled</th><th>Cost / booking</th><th>Cost / enrolment</th><th>Collected</th></tr></thead><tbody>
      {d.channels.map((c: any) => <tr key={c.channel}><td><b>{c.channel}</b></td><td>{c.spend ? rupee(c.spend) : '—'}</td><td>{c.leads}</td><td>{c.booked}</td><td>{c.attended}</td><td><b>{c.enrolled}</b></td><td>{c.cost_per_booking ? rupee(c.cost_per_booking) : '—'}</td><td>{c.cost_per_enrolment ? <b>{rupee(c.cost_per_enrolment)}</b> : '—'}</td><td>{c.revenue ? rupee(c.revenue) : '—'}</td></tr>)}
    </tbody></table></div>}
    {manage && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 16, flexWrap: 'wrap' }}>
      <label style={{ flex: 1, minWidth: 160 }}><b style={{ fontSize: 13 }}>Channel (as in the table, e.g. instagram)</b><input className="rk-input" value={spend.channel} onChange={(e) => setSpend({ ...spend, channel: e.target.value })} placeholder="instagram" list="rk-channels" /><datalist id="rk-channels">{['instagram', 'facebook', 'google', 'youtube', 'school', 'referral'].map((c) => <option key={c} value={c} />)}</datalist></label>
      <label style={{ width: 150 }}><b style={{ fontSize: 13 }}>Spend in {month} (₹)</b><input className="rk-input" inputMode="numeric" value={spend.amount} onChange={(e) => setSpend({ ...spend, amount: e.target.value.replace(/[^\d.]/g, '') })} /></label>
      <button className="rk-btn primary sm" disabled={busy || spend.channel.trim().length < 2 || spend.amount === ''} onClick={() => run(async () => { await api.put('/api/demo/ad-spend', { month, channel: spend.channel, amount: Number(spend.amount) }); setSpend({ channel: '', amount: '' }); q.reload(); }, 'Spend saved.')}>Save spend</button>
    </div>}
    <p style={{ margin: '12px 0 0', fontSize: 12.5, color: 'var(--rk-muted)' }}>Channels come from <code>?utm_source=</code> on your links (e.g. instagram), invite links (referral) and school links (school). Ad tracking: Meta {d.tracking.meta ? '✓ on' : 'off'} · Google Analytics {d.tracking.ga4 ? '✓ on' : 'off'}{d.tracking.meta || d.tracking.ga4 ? ` · ${d.tracking.sent_30d} events sent in 30 days${d.tracking.failed_30d ? `, ${d.tracking.failed_30d} failed` : ''}` : ' (set META_PIXEL_ID + META_CAPI_TOKEN and/or GA4_MEASUREMENT_ID + GA4_API_SECRET on the server)'}.</p>
  </>}</Async></section>;
}

export function FeedbackTab({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/feedback').then((r) => r.data), []);
  const { busy, run } = useAction(); const [url, setUrl] = useState<string | null>(null);
  return <section className="rk-card"><Async q={q}>{(d: any) => <>
    <div className="rk-tiles" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))', margin: '0 0 16px' }}>
      <div className="rk-tile iris"><div className="l">💜 NPS</div><div className="v">{d.nps ?? '—'}</div><div className="s">promoters − detractors</div></div>
      <div className="rk-tile sky"><div className="l">⭐ Average</div><div className="v">{d.average ?? '—'}</div><div className="s">out of 10</div></div>
      <div className="rk-tile mint"><div className="l">😍 Promoters</div><div className="v">{d.promoters}</div><div className="s">9-10: asked for a Google review</div></div>
      <div className="rk-tile pink"><div className="l">😟 Unhappy</div><div className="v">{d.detractors}</div><div className="s">0-6: team alerted</div></div>
    </div>
    {manage && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginBottom: 16, flexWrap: 'wrap' }}>
      <label style={{ flex: 1, minWidth: 240 }}><b style={{ fontSize: 13 }}>Your Google review link (shown to families who score 9-10)</b><input className="rk-input" value={url ?? d.google_review_url ?? ''} onChange={(e) => setUrl(e.target.value)} placeholder="https://g.page/r/…/review" /></label>
      <button className="rk-btn primary sm" disabled={busy || url === null} onClick={() => run(async () => { await api.put('/api/demo/review-link', { url: url || null }); setUrl(null); q.reload(); }, 'Saved.')}>Save</button>
    </div>}
    {!d.items.length ? <div className="rk-empty"><img src={KIKO} alt="" />No feedback yet. Families are asked on their booking page after the workshop (and by the journey e-mail, once set up).</div> : (
      <ul className="rk-list">{d.items.map((x: any) => <li key={x.id}><span><span className="rk-score" style={{ width: 34, height: 34, fontSize: 15, borderRadius: 11, display: 'inline-grid', background: x.score >= 9 ? 'linear-gradient(135deg,#1fcf9a,#2bb3ff)' : x.score >= 7 ? 'linear-gradient(135deg,#ffc531,#ff9f5a)' : 'linear-gradient(135deg,#ff6b6b,#ff5fa2)', verticalAlign: 'middle', marginRight: 10 }}>{x.score}</span><Link to={`/learners/${x.learner_id}`} style={{ fontWeight: 700, color: 'var(--rk-violet)' }}>{x.full_name}</Link> <span style={{ color: 'var(--rk-muted)', fontSize: 13 }}>· {x.title} · {whenLabel(x.feedback_at)}</span>{x.comment && <div style={{ marginTop: 4, marginLeft: 44, fontStyle: 'italic' }}>"{x.comment}"</div>}</span></li>)}</ul>)}
  </>}</Async></section>;
}

export function SchoolsTab({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/partners').then((r) => r.data as any[]), []);
  const promos = useFetch(() => api.get('/api/demo/promos').then((r) => r.data as any[]), []);
  const toast = useToast(); const { busy, run } = useAction(); const [err, setErr] = useState('');
  const [f, setF] = useState({ name: '', code: '', contact_name: '', contact_phone: '', promo_id: '' });
  const copy = (t: string) => { navigator.clipboard?.writeText(t); toast('Copied.'); };
  return <section className="rk-card">
    {manage && <div style={{ display: 'grid', gridTemplateColumns: '1.4fr .8fr 1fr 1fr 1fr auto', gap: 8, alignItems: 'end', marginBottom: 16 }}>
      <label><b style={{ fontSize: 13 }}>School</b><input className="rk-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Sunrise High School" /></label>
      <label><b style={{ fontSize: 13 }}>Code</b><input className="rk-input" style={{ textTransform: 'uppercase' }} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="SUNRISE" /></label>
      <label><b style={{ fontSize: 13 }}>Contact</b><input className="rk-input" value={f.contact_name} onChange={(e) => setF({ ...f, contact_name: e.target.value })} placeholder="Principal" /></label>
      <label><b style={{ fontSize: 13 }}>Phone</b><input className="rk-input" value={f.contact_phone} onChange={(e) => setF({ ...f, contact_phone: e.target.value })} /></label>
      <label><b style={{ fontSize: 13 }}>Offer (promo code)</b><select className="rk-input" value={f.promo_id} onChange={(e) => setF({ ...f, promo_id: e.target.value })}><option value="">None</option>{(promos.data ?? []).filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.label}</option>)}</select></label>
      <button className="rk-btn primary sm" disabled={busy || f.name.trim().length < 2 || f.code.trim().length < 2} onClick={() => run(async () => { setErr(''); try { await api.post('/api/demo/partners', { ...f, promo_id: f.promo_id || null, contact_phone: f.contact_phone || null, contact_name: f.contact_name || null }); setF({ name: '', code: '', contact_name: '', contact_phone: '', promo_id: '' }); q.reload(); } catch (e) { setErr(friendly(e)); throw e; } }, 'School added.')}>Add school</button>
    </div>}
    {err && <div className="rk-alert bad" style={{ marginBottom: 12 }}>{err}</div>}
    <Async q={q}>{(list: any[]) => !list.length ? <div className="rk-empty"><img src={KIKO} alt="" />No partner schools yet. Each school gets its own booking link, a QR code for notices and WhatsApp groups, an optional offer, and a report page you can send them (counts only, never names).</div> : (
      <div className="rk-wk">{list.map((p) => (
        <div key={p.id} className="rk-wkc" style={{ opacity: p.active ? 1 : .55 }}>
          <div className="top"><img src={`/api/demo/partners/${p.id}/qr.png`} alt="QR code" style={{ width: 64, height: 64, borderRadius: 10, border: '1px solid var(--rk-line)' }} /><div style={{ minWidth: 0 }}><div className="t">🏫 {p.name}</div><div className="m">code {p.code}{p.promo_code ? ` · offer ${p.promo_code}` : ''}{p.contact_name ? ` · ${p.contact_name}` : ''}</div></div></div>
          <div className="rk-chips" style={{ marginTop: 0 }}><span className="rk-chip">{p.stats.families} families</span><span className="rk-chip">{p.stats.booked} booked</span><span className="rk-chip">{p.stats.attended} attended</span><span className="rk-chip ok">{p.stats.enrolled} enrolled</span></div>
          <div className="rk-actions" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="rk-btn ghost xs" onClick={() => copy(p.link)}>Copy link</button>
            <a className="rk-btn ghost xs" href={`/api/demo/partners/${p.id}/qr.png`} download={`${p.code}-qr.png`}>QR code</a>
            <button className="rk-btn ghost xs" onClick={() => copy(p.report_url)}>Copy school report link</button>
            {manage && <button className="rk-btn ghost xs" disabled={busy} onClick={() => run(async () => { await api.patch(`/api/demo/partners/${p.id}`, { active: !p.active }); q.reload(); })}>{p.active ? 'Pause' : 'Resume'}</button>}
          </div>
        </div>))}</div>)}</Async>
  </section>;
}

/** Which fee plan each course uses for "Enrol & pay online". */
export function EnrolSettings({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/enrol-plans').then((r) => r.data), []);
  const { busy, run } = useAction();
  const d: any = q.data; if (!d || !manage) return null;
  return <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--rk-line)' }}>
    <b className="rk-display" style={{ fontSize: 16 }}>💳 Online enrolment</b>
    <p style={{ margin: '2px 0 10px', color: 'var(--rk-muted)', fontSize: 13 }}>Pick the fee plan a course uses when families enrol online after the workshop. They pay the first instalment (minus the workshop fee while the credit window is open), and the seat, fee and payment are set up automatically. {d.payments_configured ? '' : 'Razorpay is not connected, so this stays hidden from families.'}</p>
    {!d.plans.length ? <p className="muted small">Create a fee plan in Fees first.</p> : <div className="rk-list" style={{ display: 'grid', gap: 8 }}>{d.courses.map((c: any) => (
      <div key={c.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.4fr)', gap: 10, alignItems: 'center' }}>
        <b>{c.name}</b>
        <select className="rk-input" value={c.fee_plan_id ?? ''} disabled={busy} onChange={(e) => run(async () => { await api.put(`/api/demo/enrol-plans/${c.id}`, { fee_plan_id: e.target.value || null }); q.reload(); }, e.target.value ? 'Online enrolment is on for this course.' : 'Online enrolment is off for this course.')}>
          <option value="">Off (counsellor enrols them)</option>{d.plans.map((p: any) => <option key={p.id} value={p.id}>{p.name} · {rupee(p.total)} (first {rupee(p.first)})</option>)}</select>
      </div>))}</div>}
  </div>;
}
