import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, qs } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Stat, useAction, useFetch, useToast } from '../components/ui';
import { fmtDate, fmtDateTime } from '../format';
import { setStaffLang, type StaffLang } from '../staffLang';

/**
 * Phase 63: the staff screens of the new features, one page per tool (linked from the sidebar of each section).
 * Every number shown comes from the server; nothing here is estimated on the page.
 */
type ToolDef = { title: string; sub: string; perm: string[]; el: () => React.ReactElement };
const money = (n: unknown) => `₹${Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const thisMonth = () => new Date().toISOString().slice(0, 7);
const Card = ({ title, sub, children, actions }: { title: string; sub?: string; children: React.ReactNode; actions?: React.ReactNode }) => (
  <section className="card card-pad" style={{ marginBottom: 14 }}>
    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}><div><h3 style={{ margin: 0 }}>{title}</h3>{sub && <p className="muted" style={{ margin: '4px 0 0' }}>{sub}</p>}</div>{actions}</div>
    <div style={{ marginTop: 12 }}>{children}</div>
  </section>
);
/** Find a learner by name, code or number. */
export function LearnerPick({ value, onPick }: { value: any; onPick: (l: any) => void }) {
  const [q, setQ] = useState(''); const [list, setList] = useState<any[]>([]);
  useEffect(() => { if (q.trim().length < 2) { setList([]); return; } const t = setTimeout(() => api.get(`/api/learners${qs({ q, page_size: 8 })}`).then((r) => setList(r.data as any[])).catch(() => setList([])), 250); return () => clearTimeout(t); }, [q]);
  if (value) return <div className="row" style={{ gap: 8 }}><b>{value.full_name}</b><span className="muted">{value.learner_code}</span><button className="btn sm" onClick={() => onPick(null)}>Change</button></div>;
  return <div style={{ position: 'relative', maxWidth: 420 }}><input className="input" placeholder="Search a learner by name, code or mobile" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search learner" />
    {list.length > 0 && <div className="card card-pad" style={{ position: 'absolute', zIndex: 5, width: '100%', padding: 4 }}>{list.map((l) => <button key={l.id} className="btn ghost" style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={() => { onPick(l); setQ(''); }}>{l.full_name} <span className="muted small">{l.learner_code}</span></button>)}</div>}</div>;
}
const toB64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(f); });

// =============================================================================== CRM
function LeadRoi() {
  const [f, setF] = useState({ from: thisMonth(), to: thisMonth() });
  const q = useFetch(() => api.get(`/api/p63/lead-roi${qs(f)}`).then((r) => r.data), [f.from, f.to]); const { busy, run } = useAction();
  const [c, setC] = useState({ month: thisMonth(), source: '', amount: '' });
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}><Field label="From"><input className="input" type="month" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field><Field label="To"><input className="input" type="month" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field></div>
    <Async q={q}>{(d: any) => <>
      <Card title="Return by lead source" sub={d.note}>{d.rows.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Source</th><th>Leads</th><th>Admissions</th><th>Conversion</th><th>Fees received</th><th>Cost</th><th>Cost / admission</th><th>Return</th></tr></thead>
        <tbody>{d.rows.map((r: any) => <tr key={r.source}><td><b>{r.label}</b></td><td>{r.leads}</td><td>{r.admissions}</td><td>{r.conversion == null ? '—' : `${r.conversion}%`}</td><td>{money(r.revenue)}</td><td>{r.cost ? money(r.cost) : '—'}</td><td>{r.cost_per_admission == null ? '—' : money(r.cost_per_admission)}</td><td>{r.roi == null ? 'Add cost' : <Badge tone={r.roi >= 0 ? 'ok' : 'bad'}>{r.roi}%</Badge>}</td></tr>)}</tbody></table></div> : <Empty compact title="No leads in these months" />}</Card>
      <Card title="Costs not recorded elsewhere" sub="Flyers, events, agency fees… Ad spend already entered under Ads is counted automatically.">
        <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}><Field label="Month"><input className="input" type="month" value={c.month} onChange={(e) => setC({ ...c, month: e.target.value })} /></Field><Field label="Source (as on the lead)"><input className="input" value={c.source} onChange={(e) => setC({ ...c, source: e.target.value })} /></Field><Field label="Amount ₹"><input className="input" type="number" value={c.amount} onChange={(e) => setC({ ...c, amount: e.target.value })} /></Field>
          <button className="btn" disabled={busy || !c.source || c.amount === ''} onClick={() => run(() => api.put('/api/p63/lead-roi/costs', { ...c, amount: Number(c.amount) }), 'Saved').then(() => q.reload())}>Save cost</button></div>
        {d.typed_costs.length > 0 && <p className="small muted" style={{ marginTop: 8 }}>{d.typed_costs.map((t: any) => `${t.month} ${t.source}: ${money(t.amount)}`).join(' · ')}</p>}
      </Card></>}</Async>
  </>;
}
function Counselling() {
  const q = useFetch(() => api.get('/api/p63/counsel').then((r) => r.data), []); const { busy, run } = useAction(); const [s, setS] = useState<any>(null);
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return <Async q={q}>{(d: any) => { const v = s ?? d.settings;
    return <>
      <Card title="Online counselling booking" sub={`Parents pick a free time on your public page and get a meeting link (Google Meet when set up on the server${d.google_meet ? ': connected' : ': not connected, the fixed link below is used'}).`} actions={v.on && <a className="btn" href={d.page_url} target="_blank" rel="noreferrer">Open the page</a>}>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={v.on} onChange={(e) => setS({ ...v, on: e.target.checked })} /> Booking page on</label>
        <div className="row wrap" style={{ gap: 4, margin: '8px 0' }}>{DAYS.map((x, i) => <label key={i} className="p63-chip"><input type="checkbox" checked={v.days.includes(i)} onChange={(e) => setS({ ...v, days: e.target.checked ? [...v.days, i] : v.days.filter((k: number) => k !== i) })} /> {x}</label>)}</div>
        <div className="grid-4"><Field label="From (hour)"><input className="input" type="number" value={v.from} onChange={(e) => setS({ ...v, from: Number(e.target.value) })} /></Field><Field label="To (hour)"><input className="input" type="number" value={v.to} onChange={(e) => setS({ ...v, to: Number(e.target.value) })} /></Field>
          <Field label="Session"><select className="input" value={v.slot_minutes} onChange={(e) => setS({ ...v, slot_minutes: Number(e.target.value) })}>{[20, 30, 45, 60].map((m) => <option key={m} value={m}>{m} min</option>)}</select></Field>
          <Field label="Fixed meeting link (optional)"><input className="input" value={v.meeting_url ?? ''} onChange={(e) => setS({ ...v, meeting_url: e.target.value || null })} placeholder="https://" /></Field></div>
        <p className="small muted">Counsellors: {d.counsellors.map((c: any) => c.full_name).join(', ') || 'nobody with the counsellor role yet'}</p>
        <button className="btn primary" disabled={busy} onClick={() => run(() => api.put('/api/p63/counsel/settings', v), 'Saved').then(() => { setS(null); q.reload(); })}>Save</button>
      </Card>
      <Card title="Bookings">{d.bookings.length ? <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Family</th><th>Counsellor</th><th>Link</th><th>Status</th><th /></tr></thead><tbody>{d.bookings.map((b: any) => <tr key={b.id}><td>{fmtDateTime(b.starts_at)}</td><td><b>{b.name}</b> <a href={`tel:${b.phone}`}>{b.phone}</a>{b.child_name && <div className="small muted">for {b.child_name}</div>}{b.learner_id && <div><Link className="small" to={`/learners/${b.learner_id}`}>Existing learner</Link></div>}</td><td>{b.counsellor}</td>
        <td>{b.meet_url ? <a href={b.meet_url} target="_blank" rel="noreferrer">Join</a> : '—'}{b.meet_error && <div className="small" style={{ color: 'var(--bad)' }}>{b.meet_error}</div>}</td><td><Badge>{b.status}</Badge></td>
        <td>{b.status === 'booked' && <div className="row" style={{ gap: 4 }}>{(['done', 'no_show', 'cancelled'] as const).map((x) => <button key={x} className="btn sm" disabled={busy} onClick={() => run(() => api.post(`/api/p63/counsel/${b.id}/status`, { status: x }), 'Saved').then(() => q.reload())}>{x.replace('_', ' ')}</button>)}</div>}</td></tr>)}</tbody></table></div> : <Empty compact title="No bookings yet" />}</Card>
    </>; }}</Async>;
}
function Duplicates() {
  const q = useFetch(() => api.get('/api/p63/duplicates').then((r) => r.data), []); const { busy, run } = useAction(); const [m, setM] = useState<any>(null);
  return <Async q={q}>{(rows: any[]) => <>
    <Card title="Possible duplicate learners" sub="Same name with the same family number or birthday, or the same e-mail. Merging moves classes, fees, payments, attendance and everything else to the record you keep; the other is archived (not deleted).">
      {rows.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Record A</th><th>Record B</th><th>Why</th><th /></tr></thead><tbody>{rows.map((p) => <tr key={p.a.id + p.b.id}>{[p.a, p.b].map((l: any) => <td key={l.id}><Link to={`/learners/${l.id}`}><b>{l.full_name}</b></Link> <span className="muted small">{l.learner_code}</span><div className="small muted">{l.mobile ?? ''} {l.email ?? ''} {l.date_of_birth ? fmtDate(l.date_of_birth) : ''}</div><div className="small muted">added {fmtDate(l.created_at)}</div></td>)}
        <td>{p.reasons.map((r: string) => <span key={r} className="p63-chip">{r}</span>)}</td>
        <td className="row" style={{ gap: 4 }}><button className="btn sm primary" onClick={() => setM(p)}>Merge…</button><button className="btn sm" disabled={busy} onClick={() => run(() => api.post('/api/p63/duplicates/not-same', { a_id: p.a.id, b_id: p.b.id }), 'Marked as different people').then(() => q.reload())}>Not the same</button></td></tr>)}</tbody></table></div> : <Empty compact title="No duplicates found" />}
    </Card>
    {m && <Modal title="Merge two records" onClose={() => setM(null)}>
      <p>Which record do you keep? The other one's classes, fees, payments and history move to it, and it is archived.</p>
      <div className="row wrap" style={{ gap: 8 }}>{[[m.a, m.b], [m.b, m.a]].map(([keep, drop]: any[]) => <button key={keep.id} className="btn" disabled={busy} onClick={() => { if (window.confirm(`Keep ${keep.full_name} (${keep.learner_code}) and archive ${drop.learner_code}? This cannot be undone automatically.`)) run(() => api.post('/api/p63/duplicates/merge', { keep_id: keep.id, merge_id: drop.id, confirm: true }), 'Merged').then((r) => { if (r) { setM(null); q.reload(); } }); }}>Keep {keep.learner_code}</button>)}</div>
    </Modal>}
  </>}</Async>;
}

// =============================================================================== Finance
function Wallet() {
  const [l, setL] = useState<any>(null); const { busy, run } = useAction(); const [c, setC] = useState({ amount: '', note: '' });
  const q = useFetch(() => (l ? api.get(`/api/p63/wallet/${l.id}`).then((r) => r.data) : Promise.resolve(null)), [l?.id]);
  const qr = useFetch(() => (l ? api.get(`/api/p63/qr${qs({ learner_id: l.id })}`).then((r) => r.data) : Promise.resolve(null)), [l?.id]);
  return <>
    <Card title="Learner"><LearnerPick value={l} onPick={setL} /></Card>
    {l && <Async q={q}>{(d: any) => d && <>
      <Card title={`Family wallet: ${money(d.balance)}`} sub="Referral rewards and goodwill credit. Using it takes it off the fees as a recorded discount." actions={<label className="row" style={{ gap: 6 }}><input type="checkbox" checked={d.on} onChange={(e) => run(() => api.put('/api/p63/wallet-settings', { on: e.target.checked }), 'Saved').then(() => q.reload())} /> Referral rewards go to the wallet</label>}>
        <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}><Field label="Add credit ₹"><input className="input" type="number" value={c.amount} onChange={(e) => setC({ ...c, amount: e.target.value })} /></Field><Field label="Why"><input className="input" value={c.note} onChange={(e) => setC({ ...c, note: e.target.value })} /></Field>
          <button className="btn" disabled={busy || !c.amount || c.note.length < 3} onClick={() => run(() => api.post(`/api/p63/wallet/${l.id}/credit`, { amount: Number(c.amount), note: c.note, apply_now: true }), 'Credit added').then(() => { setC({ amount: '', note: '' }); q.reload(); })}>Add and use on dues</button>
          <button className="btn" disabled={busy || d.balance <= 0} onClick={() => run(() => api.post(`/api/p63/wallet/${l.id}/apply`), 'Used on dues').then(() => q.reload())}>Use balance on dues</button></div>
        {d.entries.length > 0 && <div className="table-wrap" style={{ marginTop: 10 }}><table className="t"><tbody>{d.entries.map((e: any) => <tr key={e.id}><td>{fmtDateTime(e.created_at)}</td><td>{e.kind}</td><td>{e.note}</td><td style={{ textAlign: 'right' }}>{money(e.amount)}</td></tr>)}</tbody></table></div>}
      </Card>
      <Async q={qr}>{(x: any) => x && <Card title="UPI QR for what is due" sub="A single-use Razorpay QR for the exact amount due (within 7 days). It is marked paid only when Razorpay confirms the payment.">
        {!x.configured ? <p className="muted">Razorpay is not set up on this server.</p> : <button className="btn primary" disabled={busy} onClick={() => run(() => api.post('/api/p63/qr', { learner_id: l.id }), 'QR ready').then(() => qr.reload())}>Show QR</button>}
        {x.rows.map((r: any) => <div key={r.id} className="row" style={{ gap: 12, marginTop: 10, alignItems: 'center' }}>{r.status === 'active' && <img src={r.image_url} alt="UPI QR code" width={160} height={160} />}<div><b>{money(r.amount)}</b> <Badge tone={r.status === 'paid' ? 'ok' : ''}>{r.status}</Badge><div className="small muted">{r.paid_at ? `paid ${fmtDateTime(r.paid_at)}` : `valid until ${fmtDateTime(r.close_by)}`}</div></div></div>)}
      </Card>}</Async>
    </>}</Async>}
  </>;
}
function Discounts() {
  const [st, setSt] = useState('pending'); const q = useFetch(() => api.get(`/api/p63/discount-requests?status=${st}`).then((r) => r.data), [st]); const { busy, run } = useAction();
  return <Async q={q}>{(d: any) => <Card title="Discounts waiting for approval" sub="Discounts above your limit are asked for here. Someone other than the person asking approves; on approval the discount is applied and recorded on the fee." actions={<select className="input" value={st} onChange={(e) => setSt(e.target.value)} aria-label="Status">{['pending', 'approved', 'rejected', 'cancelled', 'all'].map((x) => <option key={x}>{x}</option>)}</select>}>
    {d.rows.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Learner</th><th>Fee</th><th>Discount</th><th>Reason</th><th>Asked by</th><th>Status</th><th /></tr></thead><tbody>{d.rows.map((r: any) => <tr key={r.id}><td><Link to={`/learners/${r.learner_id}`}>{r.learner_name}</Link></td><td>{r.fee_title}<div className="small muted">{money(r.gross_amount)}</div></td><td><b>{Number(r.percent)}%</b><div className="small muted">{r.type === 'percent' ? `${Number(r.value)}%` : money(r.value)}</div></td><td className="small">{r.reason}</td><td>{r.requested_by_name}<div className="small muted">{fmtDateTime(r.created_at)}</div></td><td><Badge>{r.status}</Badge>{r.decided_by_name && <div className="small muted">{r.decided_by_name}</div>}</td>
      <td>{r.status === 'pending' && d.can_approve && <div className="row" style={{ gap: 4 }}><button className="btn sm primary" disabled={busy} onClick={() => run(() => api.post(`/api/p63/discount-requests/${r.id}/decide`, { decision: 'approved' }), 'Approved and applied').then(() => q.reload())}>Approve</button><button className="btn sm" disabled={busy} onClick={() => { const note = window.prompt('Why is it rejected?') ?? undefined; run(() => api.post(`/api/p63/discount-requests/${r.id}/decide`, { decision: 'rejected', note }), 'Rejected').then(() => q.reload()); }}>Reject</button></div>}</td></tr>)}</tbody></table></div> : <Empty compact title="Nothing here" />}
  </Card>}</Async>;
}
function Forecast() {
  const q = useFetch(() => api.get('/api/p63/cash-forecast?months=3').then((r) => r.data), []);
  return <Async q={q}>{(d: any) => <>
    <div className="grid-4" style={{ marginBottom: 14 }}><Stat label="Overdue fees" value={money(d.overdue)} /><Stat label="Collection rate (last 3 months)" value={d.collection_rate == null ? 'No data' : `${d.collection_rate}%`} /><Stat label="Payroll months used" value={d.based_on.salary_months} /></div>
    <Card title="Cash flow, next 3 months" sub={d.note}><div className="table-wrap"><table className="t"><thead><tr><th>Month</th><th>Fees due</th><th>Expected in</th><th>Salaries</th><th>Expenses</th><th>Net</th></tr></thead><tbody>{d.months.map((m: any) => <tr key={m.month}><td>{m.month}</td><td>{money(m.fees_due)} <span className="muted small">({m.installments})</span></td><td>{money(m.expected_in)}</td><td>{money(m.salaries)}</td><td>{money(m.expenses)}</td><td><b style={{ color: m.net < 0 ? 'var(--bad)' : undefined }}>{money(m.net)}</b></td></tr>)}</tbody></table></div></Card>
  </>}</Async>;
}
function EInvoices() {
  const q = useFetch(() => api.get('/api/p63/einvoices').then((r) => r.data), []); const { busy, run } = useAction(); const toast = useToast();
  const [j, setJ] = useState<any>(null); const [irn, setIrn] = useState<any>(null);
  const download = async () => { const r = await run(() => api.post(`/api/p63/einvoices/${j.id}/json`, { address: j.address, city: j.city, pin: j.pin })); if (!r) return;
    const blob = new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `einvoice-${j.invoice_no}.json`; a.click(); setJ(null); toast('Downloaded. Upload it on the e-invoice portal (IRP).'); };
  return <Async q={q}>{(rows: any[]) => <>
    <Card title="E-invoices (business buyers)" sub="For GST invoices with a buyer GSTIN. Download the IRP JSON, upload it on einvoice1.gst.gov.in (bulk upload), then paste the portal's response here to save the IRN and signed QR.">
      {rows.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Invoice</th><th>Buyer</th><th>Total</th><th>IRN</th><th /></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.invoice_no}<div className="small muted">{fmtDate(r.issued_at)}</div></td><td>{r.buyer_name}<div className="small muted">{r.buyer_gstin}</div></td><td>{money(r.total)}</td>
        <td>{r.irn ? <><code className="small">{r.irn.slice(0, 12)}…</code><div className="small muted">Ack {r.irn_ack_no}</div><a className="small" href={`/api/p63/einvoices/${r.id}/qr.png`} target="_blank" rel="noreferrer">Signed QR</a></> : <Badge>not filed</Badge>}</td>
        <td className="row" style={{ gap: 4 }}><button className="btn sm" onClick={() => setJ({ ...r, address: '', city: '', pin: '' })}>JSON</button>{!r.irn && <button className="btn sm" onClick={() => setIrn({ id: r.id, response: '' })}>Save IRN</button>}</td></tr>)}</tbody></table></div> : <Empty compact title="No business invoices yet" >Invoices with a buyer GSTIN appear here.</Empty>}
    </Card>
    {j && <Modal title={`Buyer address for ${j.invoice_no}`} onClose={() => setJ(null)} footer={<button className="btn primary" disabled={busy} onClick={download}>Download JSON</button>}>
      <Field label="Address"><input className="input" value={j.address} onChange={(e) => setJ({ ...j, address: e.target.value })} /></Field><div className="grid-2"><Field label="City"><input className="input" value={j.city} onChange={(e) => setJ({ ...j, city: e.target.value })} /></Field><Field label="PIN code"><input className="input" value={j.pin} onChange={(e) => setJ({ ...j, pin: e.target.value })} /></Field></div></Modal>}
    {irn && <Modal title="Paste the portal's response" onClose={() => setIrn(null)} footer={<button className="btn primary" disabled={busy || !irn.response} onClick={() => run(() => api.post(`/api/p63/einvoices/${irn.id}/irn`, { response: irn.response }), 'IRN saved').then((r) => { if (r) { setIrn(null); q.reload(); } })}>Save</button>}>
      <Field label="Response JSON" hint="It contains Irn, AckNo, AckDt and SignedQRCode."><textarea className="input" rows={8} value={irn.response} onChange={(e) => setIrn({ ...irn, response: e.target.value })} /></Field></Modal>}
  </>}</Async>;
}

// =============================================================================== Classroom
function Skills() {
  const q = useFetch(() => api.get('/api/p63/skill-tracks').then((r) => r.data), []); const { busy, run } = useAction(); const [ed, setEd] = useState<any>(null);
  const designs = useFetch(() => api.get('/api/certificates/designs').then((r) => r.data).catch(() => []), []);
  const [l, setL] = useState<any>(null); const sk = useFetch(() => (l ? api.get(`/api/p63/skills/${l.id}`).then((r) => r.data) : Promise.resolve(null)), [l?.id]);
  const blank = { name: '', levels: [{ level: 1, title: '', skills: [{ key: '', label: '' }], certificate_design_id: null }] };
  return <>
    <Card title="Skill tracks" sub="Levels with the skills a trainer checks. A level is reached when all its skills (and the levels below) are ticked; its certificate, if chosen, is issued then." actions={<button className="btn primary" onClick={() => setEd(blank)}>New track</button>}>
      <Async q={q}>{(rows: any[]) => rows.length ? <ul>{rows.map((t) => <li key={t.id}><b>{t.name}</b>: {t.levels.map((x: any) => `L${x.level} ${x.title} (${x.skills.length})`).join(' → ')} <button className="btn sm" onClick={() => setEd(t)}>Edit</button></li>)}</ul> : <Empty compact title="No tracks yet" />}</Async>
    </Card>
    <Card title="Tick skills for a learner"><LearnerPick value={l} onPick={setL} />
      {l && <Async q={sk}>{(tracks: any) => tracks && tracks.map((t: any) => <div key={t.id} style={{ marginTop: 12 }}><h4 style={{ margin: '6px 0' }}>{t.name} {t.reached > 0 && <Badge tone="ok">Level {t.reached}</Badge>}</h4>
        {t.levels.map((lv: any) => <div key={lv.level} style={{ marginBottom: 6 }}><b>Level {lv.level}: {lv.title}</b> {lv.done && '✅'}<div className="row wrap" style={{ gap: 4 }}>{lv.skills.map((s: any) => <label key={s.key} className="p63-chip"><input type="checkbox" checked={s.verified} disabled={busy} onChange={(e) => run(() => api.post(`/api/p63/skills/${l.id}/verify`, { track_id: t.id, skill_key: s.key, verified: e.target.checked })).then((r: any) => { if (r?.data?.new_levels?.length) window.alert(`Level ${r.data.new_levels.join(', ')} reached!`); sk.reload(); })} /> {s.label}</label>)}</div></div>)}</div>)}</Async>}
    </Card>
    {ed && <Modal wide title={ed.id ? 'Edit track' : 'New track'} onClose={() => setEd(null)} footer={<button className="btn primary" disabled={busy} onClick={() => run(() => ed.id ? api.put(`/api/p63/skill-tracks/${ed.id}`, ed) : api.post('/api/p63/skill-tracks', ed), 'Saved').then((r) => { if (r) { setEd(null); q.reload(); } })}>Save</button>}>
      <Field label="Track name"><input className="input" value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></Field>
      {ed.levels.map((lv: any, i: number) => { const setLv = (x: any) => setEd({ ...ed, levels: ed.levels.map((y: any, k: number) => (k === i ? { ...y, ...x } : y)) });
        return <div key={i} className="card card-pad" style={{ marginBottom: 8 }}><div className="grid-3"><Field label="Level"><input className="input" type="number" value={lv.level} onChange={(e) => setLv({ level: Number(e.target.value) })} /></Field><Field label="Title"><input className="input" value={lv.title} onChange={(e) => setLv({ title: e.target.value })} /></Field>
          <Field label="Certificate"><select className="input" value={lv.certificate_design_id ?? ''} onChange={(e) => setLv({ certificate_design_id: e.target.value || null })}><option value="">None</option>{(designs.data ?? []).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field></div>
          {lv.skills.map((s: any, k: number) => <div key={k} className="row" style={{ gap: 6, marginBottom: 4 }}><input className="input" placeholder="key (a-z, _)" value={s.key} onChange={(e) => setLv({ skills: lv.skills.map((z: any, m: number) => (m === k ? { ...z, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') } : z)) })} style={{ maxWidth: 160 }} />
            <input className="input" placeholder="What the child can do" value={s.label} onChange={(e) => setLv({ skills: lv.skills.map((z: any, m: number) => (m === k ? { ...z, label: e.target.value } : z)) })} /></div>)}
          <button className="btn sm" onClick={() => setLv({ skills: [...lv.skills, { key: '', label: '' }] })}>+ Skill</button></div>; })}
      <button className="btn sm" onClick={() => setEd({ ...ed, levels: [...ed.levels, { level: ed.levels.length + 1, title: '', skills: [{ key: '', label: '' }], certificate_design_id: null }] })}>+ Level</button>
    </Modal>}
  </>;
}
function Helper() {
  const q = useFetch(() => api.get('/api/p63/helper/settings').then((r) => r.data), []); const { busy, run } = useAction(); const [s, setS] = useState<any>(null);
  return <Async q={q}>{(d: any) => { const v = s ?? { on: d.on, daily_limit: d.daily_limit };
    return <Card title="AI homework helper" sub="Children (and parents) ask questions about homework in the family portal. It answers only from the child's own course material, explains rather than giving the answer, says when the material does not cover it, and every question is visible to the parent.">
      {!d.ai_configured && <div className="notice warn" style={{ marginBottom: 10 }}>No AI key is set on the server (ANTHROPIC_API_KEY), so the helper will tell children to ask their trainer.</div>}
      <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={v.on} onChange={(e) => setS({ ...v, on: e.target.checked })} /> On for families</label>
      <Field label="Questions per child per day"><input className="input" type="number" min={1} max={100} value={v.daily_limit} onChange={(e) => setS({ ...v, daily_limit: Number(e.target.value) })} style={{ maxWidth: 120 }} /></Field>
      <button className="btn primary" disabled={busy} onClick={() => run(() => api.put('/api/p63/helper/settings', v), 'Saved').then(() => { setS(null); q.reload(); })}>Save</button>
    </Card>; }}</Async>;
}
function Recordings() {
  const batches = useFetch(() => api.get('/api/batches?page_size=100&sort=name').then((r) => r.data as any[]), []); const [b, setB] = useState('');
  const q = useFetch(() => (b ? api.get(`/api/p63/recordings?batch_id=${b}`).then((r) => r.data) : Promise.resolve([])), [b]);
  const sess = useFetch(() => (b ? api.get(`/api/classrooms/${b}/sessions`).then((r) => r.data as any[]) : Promise.resolve([])), [b]);
  const { busy, run } = useAction(); const [n, setN] = useState({ session_id: '', share_url: '', title: '', passcode: '' });
  return <>
    <Card title="Class recordings" sub="Zoom recordings are saved automatically. Add links for other classes (Google Drive, YouTube unlisted…). Families of the batch see them in their portal.">
      <select className="input" value={b} onChange={(e) => setB(e.target.value)} aria-label="Batch" style={{ maxWidth: 320 }}><option value="">Pick a batch…</option>{(batches.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      {b && <Async q={q}>{(rows: any[]) => rows.length ? <div className="table-wrap" style={{ marginTop: 10 }}><table className="t"><tbody>{rows.map((r) => <tr key={r.id}><td>{fmtDateTime(r.recorded_at)}</td><td><a href={r.share_url} target="_blank" rel="noreferrer">{r.title ?? 'Recording'}</a>{r.passcode && <span className="small muted"> · code {r.passcode}</span>}</td><td><Badge>{r.provider}</Badge></td><td>{r.provider === 'link' && <button className="btn sm" disabled={busy} onClick={() => run(() => api.del(`/api/p63/recordings/${r.id}`), 'Removed').then(() => q.reload())}>Remove</button>}</td></tr>)}</tbody></table></div> : <Empty compact title="No recordings for this batch yet" />}</Async>}
    </Card>
    {b && <Card title="Add a recording link"><div className="grid-2">
      <Field label="Class"><select className="input" value={n.session_id} onChange={(e) => setN({ ...n, session_id: e.target.value })}><option value="">Pick a class…</option>{(sess.data ?? []).map((s: any) => <option key={s.id} value={s.id}>{fmtDateTime(s.starts_at)} {s.title}</option>)}</select></Field>
      <Field label="Link (https)"><input className="input" value={n.share_url} onChange={(e) => setN({ ...n, share_url: e.target.value })} /></Field>
      <Field label="Title"><input className="input" value={n.title} onChange={(e) => setN({ ...n, title: e.target.value })} /></Field><Field label="Passcode (optional)"><input className="input" value={n.passcode} onChange={(e) => setN({ ...n, passcode: e.target.value })} /></Field></div>
      <button className="btn primary" disabled={busy || !n.session_id || !n.share_url} onClick={() => run(() => api.post('/api/p63/recordings', { ...n, title: n.title || null, passcode: n.passcode || null }), 'Added').then((r) => { if (r) { setN({ session_id: '', share_url: '', title: '', passcode: '' }); q.reload(); } })}>Add</button></Card>}
  </>;
}

// =============================================================================== Operations
function Barcodes() {
  const [code, setCode] = useState(''); const [item, setItem] = useState<any>(null); const [kind, setKind] = useState<'issue' | 'receive' | 'return'>('issue'); const [qty, setQty] = useState(1);
  const branches = useFetch(() => api.get('/api/branches').then((r) => r.data as any[]), []); const [branch, setBranch] = useState('');
  const { busy, run } = useAction(); const ref = useRef<HTMLInputElement>(null); const [err, setErr] = useState('');
  const [cam, setCam] = useState(false); const video = useRef<HTMLVideoElement>(null);
  const look = (c: string) => { setErr(''); api.get(`/api/p63/barcodes/${encodeURIComponent(c.trim())}`).then((r) => setItem(r.data)).catch((e) => { setItem(null); setErr(e.message); }); };
  useEffect(() => { if (!cam) return; const BD = (window as any).BarcodeDetector; if (!BD) { setErr('This browser cannot read barcodes with the camera. Use a USB/Bluetooth scanner or type the code.'); setCam(false); return; }
    let stream: MediaStream | null = null; let stop = false; const det = new BD();
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(async (s) => { stream = s; if (video.current) { video.current.srcObject = s; await video.current.play(); }
      while (!stop && video.current) { const r = await det.detect(video.current).catch(() => []); if (r[0]?.rawValue) { setCode(r[0].rawValue); look(r[0].rawValue); setCam(false); break; } await new Promise((k) => setTimeout(k, 300)); } }).catch(() => { setErr('Camera not allowed.'); setCam(false); });
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); }; }, [cam]);
  return <Card title="Scan kits" sub="Scan with a handheld scanner (it types the code), the camera, or type it. Give an item its barcode under Kits & stock → item, or here after a scan.">
    <form className="row wrap" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); look(code); }}><input ref={ref} autoFocus className="input" placeholder="Scan or type a barcode" value={code} onChange={(e) => setCode(e.target.value)} style={{ maxWidth: 280 }} /><button className="btn">Find</button><button type="button" className="btn" onClick={() => setCam(!cam)}>{cam ? 'Stop camera' : 'Use camera'}</button></form>
    {cam && <video ref={video} muted playsInline style={{ width: 280, marginTop: 8, borderRadius: 8 }} />}
    {err && <p style={{ color: 'var(--bad)' }}>{err}</p>}
    {item && <div style={{ marginTop: 12 }}><h4 style={{ margin: 0 }}>{item.name} <span className="muted small">{item.sku}</span></h4><p className="small">{item.stock.map((s: any) => `${s.branch_name}: ${s.qty}`).join(' · ') || 'No stock yet'}</p>
      <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}><Field label="What"><select className="input" value={kind} onChange={(e) => setKind(e.target.value as any)}><option value="issue">Issue (out)</option><option value="receive">Receive (in)</option><option value="return">Return (in)</option></select></Field>
        <Field label="Qty"><input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(Number(e.target.value))} style={{ maxWidth: 90 }} /></Field>
        <Field label="Place"><select className="input" value={branch} onChange={(e) => setBranch(e.target.value)}><option value="">Main store</option>{(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <button className="btn primary" disabled={busy} onClick={() => run(() => api.post('/api/p63/barcodes/scan-move', { code: item.barcode ?? code, kind, qty, branch_id: branch }), 'Recorded').then((r: any) => { if (r) { look(item.barcode ?? code); setCode(''); ref.current?.focus(); } })}>Record</button></div>
      {!item.barcode && <button className="btn sm" style={{ marginTop: 8 }} onClick={() => run(() => api.put(`/api/p63/barcodes/${item.id}`, { barcode: code.trim() }), 'Barcode saved on the item').then(() => look(code))}>Save "{code}" as this item's barcode</button>}</div>}
  </Card>;
}
function Audits() {
  const [month, setMonth] = useState(thisMonth()); const q = useFetch(() => api.get(`/api/p63/audits?month=${month}`).then((r) => r.data), [month]);
  const tpl = useFetch(() => api.get('/api/p63/audit-templates').then((r) => r.data), []); const { busy, run } = useAction();
  const [open, setOpen] = useState<string | null>(null); const [ed, setEd] = useState<any>(null); const [start, setStart] = useState({ branch_id: '', template_id: '' });
  const { can } = useAuth(); const manage = can('org:manage');
  return <>
    <Card title="Branch audits" sub="A checklist per branch per month, scored by the weight of each item. Items marked 'photo' need a photo before submitting." actions={<input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" />}>
      <Async q={q}>{(d: any) => <>{d.rows.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Branch</th><th>Checklist</th><th>Score</th><th>Status</th><th>By</th><th /></tr></thead><tbody>{d.rows.map((r: any) => <tr key={r.id}><td>{r.branch_name}</td><td>{r.template_name}</td><td>{r.score == null ? '—' : `${Number(r.score)}%`}</td><td><Badge tone={r.status === 'submitted' ? 'ok' : ''}>{r.status}</Badge></td><td>{r.auditor_name}</td><td><button className="btn sm" onClick={() => setOpen(r.id)}>{r.status === 'submitted' ? 'View' : 'Continue'}</button></td></tr>)}</tbody></table></div> : <Empty compact title="No audits this month" />}
        <div className="row wrap" style={{ gap: 8, marginTop: 10 }}><select className="input" value={start.branch_id} onChange={(e) => setStart({ ...start, branch_id: e.target.value })} aria-label="Branch"><option value="">Branch…</option>{d.branches.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          <select className="input" value={start.template_id} onChange={(e) => setStart({ ...start, template_id: e.target.value })} aria-label="Checklist"><option value="">Checklist…</option>{(tpl.data ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <button className="btn primary" disabled={busy || !start.branch_id || !start.template_id} onClick={() => run(() => api.post('/api/p63/audits', { ...start, month })).then((r: any) => { if (r) { setOpen(r.data.id); q.reload(); } })}>Start audit</button></div></>}</Async>
    </Card>
    {manage && <Card title="Checklists" actions={<button className="btn" onClick={() => setEd({ name: '', items: [{ key: '', label: '', weight: 1, photo: false }] })}>New checklist</button>}>
      <Async q={tpl}>{(rows: any[]) => rows.length ? <ul>{rows.map((t) => <li key={t.id}><b>{t.name}</b> ({t.items.length} items) <button className="btn sm" onClick={() => setEd(t)}>Edit</button></li>)}</ul> : <Empty compact title="No checklists yet" />}</Async></Card>}
    {open && <AuditForm id={open} onClose={() => { setOpen(null); q.reload(); }} />}
    {ed && <Modal wide title="Checklist" onClose={() => setEd(null)} footer={<button className="btn primary" disabled={busy} onClick={() => run(() => ed.id ? api.put(`/api/p63/audit-templates/${ed.id}`, ed) : api.post('/api/p63/audit-templates', ed), 'Saved').then((r) => { if (r) { setEd(null); tpl.reload(); } })}>Save</button>}>
      <Field label="Name"><input className="input" value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></Field>
      {ed.items.map((it: any, i: number) => { const set = (x: any) => setEd({ ...ed, items: ed.items.map((y: any, k: number) => (k === i ? { ...y, ...x } : y)) });
        return <div key={i} className="row wrap" style={{ gap: 6, marginBottom: 4 }}><input className="input" placeholder="key" value={it.key} onChange={(e) => set({ key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} style={{ maxWidth: 130 }} /><input className="input" placeholder="What to check" value={it.label} onChange={(e) => set({ label: e.target.value })} /><input className="input" type="number" min={1} max={10} value={it.weight} onChange={(e) => set({ weight: Number(e.target.value) })} style={{ maxWidth: 70 }} aria-label="Weight" /><label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={it.photo} onChange={(e) => set({ photo: e.target.checked })} /> photo</label></div>; })}
      <button className="btn sm" onClick={() => setEd({ ...ed, items: [...ed.items, { key: '', label: '', weight: 1, photo: false }] })}>+ Item</button>
    </Modal>}
  </>;
}
function AuditForm({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/p63/audits/${id}`).then((r) => r.data), [id]); const { busy, run } = useAction();
  return <Modal wide title="Audit" onClose={onClose}><Async q={q}>{(a: any) => { const done = a.status === 'submitted';
    return <><p><b>{a.branch_name}</b> · {a.template_name} · {a.month} · score {a.score == null ? '—' : `${Number(a.score)}%`}</p>
      {a.items.map((it: any) => { const ans = a.answers[it.key] ?? {};
        return <div key={it.key} className="row wrap" style={{ gap: 8, borderBottom: '1px solid var(--line, #e5e7eb)', padding: '6px 0', alignItems: 'center' }}><div style={{ flex: 1, minWidth: 200 }}>{it.label} <span className="muted small">×{it.weight}</span></div>
          {(['ok', 'not ok'] as const).map((x) => <label key={x} className="row small" style={{ gap: 4 }}><input type="radio" disabled={done || busy} name={it.key} checked={ans.ok === (x === 'ok')} onChange={() => run(() => api.put(`/api/p63/audits/${id}`, { answers: { [it.key]: { ok: x === 'ok', note: ans.note ?? null } } })).then(() => q.reload())} /> {x}</label>)}
          {it.photo && (ans.file_id ? <a className="small" href={`/api/p63/audits/${id}/photo/${ans.file_id}`} target="_blank" rel="noreferrer">📷 photo</a> : !done && <label className="btn sm">📷 Add photo<input type="file" accept="image/jpeg,image/png" capture="environment" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const photo = await toB64(f); run(() => api.post(`/api/p63/audits/${id}/photo/${it.key}`, { photo }), 'Photo added').then(() => q.reload()); }} /></label>)}</div>; })}
      {!done && <button className="btn primary" style={{ marginTop: 12 }} disabled={busy} onClick={() => run(() => api.post(`/api/p63/audits/${id}/submit`), 'Submitted').then((r) => { if (r) onClose(); })}>Submit audit</button>}</>; }}</Async></Modal>;
}

// =============================================================================== HR: face attendance
function Face() {
  const s = useFetch(() => api.get('/api/p63/face/settings').then((r) => r.data), []); const pr = useFetch(() => api.get('/api/p63/face/profiles').then((r) => r.data), []);
  const [st, setSt] = useState('review'); const ch = useFetch(() => api.get(`/api/p63/face/checks?status=${st}`).then((r) => r.data), [st]);
  const emps = useFetch(() => api.get('/api/hr/employees').then((r) => r.data as any[]), []); const { busy, run } = useAction();
  const [en, setEn] = useState<any>(null); const [set, setSet] = useState<any>(null);
  return <>
    <Async q={s}>{(d: any) => { const v = set ?? { on: d.on, threshold: Number(d.threshold) };
      return <Card title="Face attendance on a shared tablet" sub={`Open ${location.origin}/kiosk/face on the tablet and enter an HR attendance-machine key (HR → Places → Machines). Employees type their code and PIN; the tablet takes a photo. ${d.matching_configured ? 'Photos are compared with the enrolled photo (AWS Rekognition).' : 'Face matching is not set up on the server, so HR confirms each photo below before it counts.'}`}>
        <div className="row wrap" style={{ gap: 10, alignItems: 'flex-end' }}><label className="row" style={{ gap: 6 }}><input type="checkbox" checked={v.on} onChange={(e) => setSet({ ...v, on: e.target.checked })} /> On</label>
          <Field label="Match needed (%)"><input className="input" type="number" min={70} max={99.9} step={0.5} value={v.threshold} onChange={(e) => setSet({ ...v, threshold: Number(e.target.value) })} style={{ maxWidth: 100 }} /></Field>
          <button className="btn primary" disabled={busy} onClick={() => run(() => api.put('/api/p63/face/settings', v), 'Saved').then(() => { setSet(null); s.reload(); })}>Save</button></div></Card>; }}</Async>
    <Card title="Enrolled employees" sub="Enrol only with the employee's written consent. Removing a profile deletes the photo." actions={<button className="btn" onClick={() => setEn({ user_id: '', pin: '', photo: '', consent: false })}>Enrol</button>}>
      <Async q={pr}>{(rows: any[]) => rows.length ? <div className="table-wrap"><table className="t"><tbody>{rows.map((p) => <tr key={p.user_id}><td><img src={`/api/p63/face/photo/enrolled/${p.user_id}`} alt="" width={40} height={40} style={{ objectFit: 'cover', borderRadius: 6 }} /></td><td>{p.full_name} <span className="muted small">{p.employee_code}</span></td><td className="small muted">consent {fmtDate(p.consent_at)}</td><td><button className="btn sm" disabled={busy} onClick={() => window.confirm('Remove this face profile and its photo?') && run(() => api.del(`/api/p63/face/profiles/${p.user_id}`), 'Removed').then(() => pr.reload())}>Remove</button></td></tr>)}</tbody></table></div> : <Empty compact title="Nobody enrolled yet" />}</Async></Card>
    <Card title="Photos to check" actions={<select className="input" value={st} onChange={(e) => setSt(e.target.value)} aria-label="Status">{['review', 'no_match', 'matched', 'approved', 'rejected', 'all'].map((x) => <option key={x}>{x}</option>)}</select>}>
      <Async q={ch}>{(rows: any[]) => rows.length ? <div className="table-wrap"><table className="t"><tbody>{rows.map((c) => <tr key={c.id}><td><img src={`/api/p63/face/photo/check/${c.id}`} alt="" width={56} height={56} style={{ objectFit: 'cover', borderRadius: 6 }} /> <img src={`/api/p63/face/photo/enrolled/${c.user_id}`} alt="" width={56} height={56} style={{ objectFit: 'cover', borderRadius: 6, opacity: 0.8 }} /></td><td>{c.full_name}<div className="small muted">{fmtDateTime(c.at)} · {c.device_name}</div></td><td>{c.similarity != null ? `${Number(c.similarity)}%` : '—'}{c.error && <div className="small muted">{c.error}</div>}</td><td><Badge>{c.result}</Badge></td>
        <td>{['review', 'no_match'].includes(c.result) && <div className="row" style={{ gap: 4 }}><button className="btn sm primary" disabled={busy} onClick={() => run(() => api.post(`/api/p63/face/checks/${c.id}/decide`, { approve: true }), 'Approved: attendance marked').then(() => ch.reload())}>Same person</button><button className="btn sm" disabled={busy} onClick={() => run(() => api.post(`/api/p63/face/checks/${c.id}/decide`, { approve: false }), 'Rejected').then(() => ch.reload())}>Not them</button></div>}</td></tr>)}</tbody></table></div> : <Empty compact title="Nothing to check" />}</Async></Card>
    {en && <Modal title="Enrol for face attendance" onClose={() => setEn(null)} footer={<button className="btn primary" disabled={busy || !en.user_id || !en.photo || !en.consent} onClick={() => run(() => api.post('/api/p63/face/profiles', en), 'Enrolled').then((r) => { if (r) { setEn(null); pr.reload(); } })}>Enrol</button>}>
      <Field label="Employee"><select className="input" value={en.user_id} onChange={(e) => setEn({ ...en, user_id: e.target.value })}><option value="">Pick…</option>{(emps.data ?? []).map((e: any) => <option key={e.user_id} value={e.user_id}>{e.full_name} ({e.employee_code})</option>)}</select></Field>
      <Field label="Clear front photo"><input type="file" accept="image/jpeg,image/png" capture="user" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setEn({ ...en, photo: await toB64(f) }); }} /></Field>
      <Field label="PIN (4–6 digits) the employee will type"><input className="input" inputMode="numeric" value={en.pin} onChange={(e) => setEn({ ...en, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })} /></Field>
      <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={en.consent} onChange={(e) => setEn({ ...en, consent: e.target.checked })} /> The employee has agreed in writing to face attendance.</label>
    </Modal>}
  </>;
}

// =============================================================================== Settings: export, import wizard, status notices, my preferences
function DataExport() {
  const q = useFetch(() => api.get('/api/p63/exports').then((r) => r.data), []); const { busy, run } = useAction();
  useEffect(() => { if (!(q.data ?? []).some((x: any) => x.status === 'running')) return; const t = setTimeout(q.reload, 4000); return () => clearTimeout(t); }, [q.data]);
  return <Card title="Download all your data" sub="Every table of your organization as CSV files in one ZIP. Passwords, PINs, secret keys, tokens and the bytes of uploaded files are left out. Links work for 7 days." actions={<button className="btn primary" disabled={busy} onClick={() => run(() => api.post('/api/p63/exports'), 'Export started').then(() => q.reload())}>Make export</button>}>
    <Async q={q}>{(rows: any[]) => rows.length ? <div className="table-wrap"><table className="t"><tbody>{rows.map((x) => <tr key={x.id}><td>{fmtDateTime(x.created_at)}</td><td>{x.requested_by_name}</td><td><Badge tone={x.status === 'ready' ? 'ok' : x.status === 'failed' ? 'bad' : ''}>{x.status}</Badge>{x.error && <div className="small">{x.error}</div>}</td><td className="small">{x.tables_count != null && `${x.tables_count} tables · ${Number(x.rows_count).toLocaleString('en-IN')} rows · ${(Number(x.size_bytes) / 1048576).toFixed(1)} MB`}</td><td>{x.status === 'ready' && Number(x.downloadable) ? <a className="btn sm" href={`/api/p63/exports/${x.id}/download`}>Download</a> : null}</td></tr>)}</tbody></table></div> : <Empty compact title="No exports yet" />}</Async>
  </Card>;
}
function ImportWizard() {
  const [target, setTarget] = useState<'learners' | 'employees'>('learners'); const [csv, setCsv] = useState(''); const [ins, setIns] = useState<any>(null); const [map, setMap] = useState<(string | null)[]>([]);
  const { busy, run } = useAction(); const [done, setDone] = useState<any>(null);
  const inspect = async (text: string) => { setCsv(text); setDone(null);
    const r: any = await run(() => api.postText(`/api/p63/import/inspect?target=${target}`, text));
    if (r) { setIns(r.data); setMap(r.data.headers.map((h: any) => h.guess)); } };
  const go = async () => { const r: any = await run(() => api.post('/api/p63/import/remap', { target, csv, mapping: map })); if (!r) return;
    if (target === 'employees') { const x: any = await run(() => api.post('/api/hr/employees/import', { csv: r.data.csv, dry_run: true })); if (x) setDone({ kind: 'employees', preview: x.data, csv: r.data.csv }); }
    else { const x: any = await run(() => api.postText('/api/import/learners/preview?file_name=wizard.csv', r.data.csv)); if (x) setDone({ kind: 'learners', job: x.data }); } };
  const p = done?.preview; const j = done?.job;
  return <Card title="Import from any spreadsheet" sub="Pick the file, match its columns to ours, and the normal import checks it (duplicates, branches, plan limits) and shows what will happen before anything is saved.">
    <div className="row wrap" style={{ gap: 8 }}><select className="input" value={target} onChange={(e) => { setTarget(e.target.value as any); setIns(null); setDone(null); }} aria-label="What to import" style={{ maxWidth: 200 }}><option value="learners">Learners</option><option value="employees">Employees</option></select>
      <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) inspect(await f.text()); }} aria-label="CSV file" /></div>
    {ins && <><p className="small muted" style={{ marginTop: 8 }}>{ins.rows} rows. Required: {ins.required.join(', ')}.</p>
      <div className="table-wrap"><table className="t"><thead><tr><th>Your column</th><th>Sample</th><th>Goes into</th></tr></thead><tbody>{ins.headers.map((h: any, i: number) => <tr key={i}><td><b>{h.header}</b></td><td className="small muted">{ins.sample.slice(0, 3).map((r: string[]) => r[i]).filter(Boolean).join(' · ')}</td>
        <td><select className="input" value={map[i] ?? ''} onChange={(e) => setMap(map.map((m, k) => (k === i ? e.target.value || null : m)))} aria-label={`Map ${h.header}`}><option value="">— skip —</option>{ins.columns.map((c: string) => <option key={c} value={c}>{c}</option>)}</select></td></tr>)}</tbody></table></div>
      <button className="btn primary" disabled={busy} onClick={go}>Check the file</button></>}
    {j && <div className="notice" style={{ marginTop: 10 }}>Checked {j.total_rows} rows: {j.counts?.valid ?? 0} ready, {j.counts?.duplicate ?? 0} already exist, {j.counts?.error ?? 0} with problems.{' '}
      {j.counts?.valid > 0 && <button className="btn sm primary" disabled={busy} onClick={() => run(() => api.post(`/api/import/${j.id}/confirm`, { confirm: true, on_duplicate: 'skip', expected_valid: j.counts.valid }), 'Import started. Follow it under Learners → Import.').then((r) => r && setDone(null))}>Import {j.counts.valid} learners</button>}
      {' '}<Link to="/learners/import">Open the import page for the row-by-row view</Link></div>}
    {p && <div className="notice" style={{ marginTop: 10 }}>Checked: {p.add + p.add_with_login} to add, {p.already_employee} already employees, {p.problem} with problems.{p.ignored_columns?.length ? ` Ignored: ${p.ignored_columns.join(', ')}.` : ''}
      {p.problem > 0 && <ul className="small">{p.rows.filter((r: any) => r.status === 'problem').slice(0, 10).map((r: any) => <li key={r.row}>Row {r.row}: {r.reason}</li>)}</ul>}
      {(p.add + p.add_with_login) > 0 && <button className="btn sm primary" disabled={busy} onClick={() => run(() => api.post('/api/hr/employees/import', { csv: done.csv }), 'Employees imported').then((r) => r && setDone(null))}>Import now</button>}</div>}
  </Card>;
}
function StatusNotices() {
  const q = useFetch(() => api.get('/api/p63/status-notices').then((r) => r.data), []); const { busy, run } = useAction(); const [n, setN] = useState({ title: '', body: '', level: 'maintenance' });
  return <Card title="Status page notices" sub="Shown on the public status page (/status). Only the platform team can post." actions={<a className="btn" href="/status" target="_blank" rel="noreferrer">Open status page</a>}>
    <div className="row wrap" style={{ gap: 8 }}><input className="input" placeholder="Title" value={n.title} onChange={(e) => setN({ ...n, title: e.target.value })} /><select className="input" value={n.level} onChange={(e) => setN({ ...n, level: e.target.value })} aria-label="Level">{['info', 'maintenance', 'degraded', 'outage'].map((x) => <option key={x}>{x}</option>)}</select>
      <button className="btn primary" disabled={busy || n.title.length < 3} onClick={() => run(() => api.post('/api/p63/status-notices', { ...n, body: n.body || null }), 'Posted').then(() => { setN({ title: '', body: '', level: 'maintenance' }); q.reload(); })}>Post</button></div>
    <textarea className="input" rows={2} placeholder="Details (optional)" value={n.body} onChange={(e) => setN({ ...n, body: e.target.value })} style={{ marginTop: 6 }} />
    <Async q={q}>{(rows: any[]) => rows.length ? <div className="table-wrap" style={{ marginTop: 10 }}><table className="t"><tbody>{rows.map((x) => <tr key={x.id}><td>{fmtDateTime(x.starts_at)}</td><td><b>{x.title}</b><div className="small muted">{x.body}</div></td><td><Badge>{x.level}</Badge></td><td>{x.resolved_at ? `resolved ${fmtDateTime(x.resolved_at)}` : <button className="btn sm" onClick={() => run(() => api.post(`/api/p63/status-notices/${x.id}/resolve`), 'Resolved').then(() => q.reload())}>Resolve</button>}</td></tr>)}</tbody></table></div> : <Empty compact title="No notices" />}</Async>
  </Card>;
}
export const CARD_LABELS: Record<string, string> = { today: 'Today', attendance: 'Attendance', fees: 'Fees', leads: 'Leads', classes: 'Classes', engage: 'WhatsApp', hr: 'HR', tasks: 'Tasks', birthdays: 'Birthdays', alerts: 'Alerts' };
function MyPrefs() {
  const q = useFetch(() => api.get('/api/p63/me/prefs').then((r) => r.data), []); const { busy, run } = useAction(); const [c, setC] = useState<string[] | null>(null); const [lang, setLang] = useState<string | null>(null);
  return <Async q={q}>{(d: any) => { const cards = c ?? d.cards ?? d.available_cards; const l = lang ?? d.ui_lang;
    return <Card title="My preferences" sub="Only for you. The home page shows the cards you tick, in this order; the menu and page titles use your language.">
      <Field label="Language"><select className="input" value={l} onChange={(e) => setLang(e.target.value)} style={{ maxWidth: 200 }}><option value="en">English</option><option value="hi">हिन्दी</option><option value="te">తెలుగు</option></select></Field>
      <p className="small muted">Home cards (tick to show, arrows to reorder)</p>
      {d.available_cards.map((k: string) => { const i = cards.indexOf(k); return <div key={k} className="row" style={{ gap: 6, marginBottom: 2 }}><label className="row" style={{ gap: 6, minWidth: 160 }}><input type="checkbox" checked={i >= 0} onChange={(e) => setC(e.target.checked ? [...cards, k] : cards.filter((x: string) => x !== k))} /> {CARD_LABELS[k] ?? k}</label>
        {i > 0 && <button className="btn sm" aria-label={`Move ${k} up`} onClick={() => { const x = [...cards]; [x[i - 1], x[i]] = [x[i], x[i - 1]]; setC(x); }}>↑</button>}</div>; })}
      <div className="row" style={{ gap: 8, marginTop: 10 }}><button className="btn primary" disabled={busy} onClick={() => run(() => api.put('/api/p63/me/prefs', { cards, ui_lang: l }), 'Saved').then(() => { setStaffLang(l as StaffLang); window.location.reload(); })}>Save</button><button className="btn" disabled={busy} onClick={() => run(() => api.put('/api/p63/me/prefs', { cards: null }), 'Back to the default cards').then(() => { setC(null); q.reload(); })}>Show all cards</button></div>
    </Card>; }}</Async>;
}

const TOOLS: Record<string, ToolDef> = {
  'lead-roi': { title: 'Lead source return', sub: 'Leads, admissions, fees received and cost per source.', perm: ['crm:read'], el: LeadRoi },
  counselling: { title: 'Counselling booking', sub: 'Parents book a counselling session online.', perm: ['crm:read'], el: Counselling },
  duplicates: { title: 'Duplicate learners', sub: 'Find and merge records of the same child.', perm: ['learner:read'], el: Duplicates },
  wallet: { title: 'Family wallet & UPI QR', sub: 'Credit, referral rewards and a QR for what is due.', perm: ['fee:read'], el: Wallet },
  discounts: { title: 'Discount approvals', sub: 'Discounts above the limit wait for an approver.', perm: ['fee:discount', 'fee:discount_approve'], el: Discounts },
  forecast: { title: 'Cash-flow forecast', sub: 'Fees due against salaries and expenses.', perm: ['fee:read', 'report:read'], el: Forecast },
  einvoices: { title: 'E-invoices', sub: 'IRP JSON for business invoices and the IRN.', perm: ['fee:read'], el: EInvoices },
  skills: { title: 'Skill levels', sub: 'Tracks, levels and trainer-checked skills.', perm: ['classroom:read', 'lms:read'], el: Skills },
  helper: { title: 'Homework helper', sub: 'AI help from the course material only.', perm: ['lms:read', 'org:manage'], el: Helper },
  recordings: { title: 'Class recordings', sub: 'Recordings for each batch.', perm: ['classroom:read'], el: Recordings },
  barcodes: { title: 'Scan kits', sub: 'Barcode lookup and stock moves.', perm: ['inventory:read'], el: Barcodes },
  audits: { title: 'Branch audits', sub: 'Monthly checklists with scores and photos.', perm: ['ops:audit', 'ops:read'], el: Audits },
  face: { title: 'Face attendance', sub: 'Shared tablet with photo check.', perm: ['hr:read'], el: Face },
  export: { title: 'Data export', sub: 'All your data as CSV.', perm: ['data:export'], el: DataExport },
  import: { title: 'Import wizard', sub: 'Any spreadsheet, columns matched.', perm: ['learner:create', 'hr:manage'], el: ImportWizard },
  status: { title: 'Status notices', sub: 'For the platform team.', perm: [], el: StatusNotices },
  preferences: { title: 'My preferences', sub: 'Home cards and language.', perm: [], el: MyPrefs },
};
export default function P63Tools() {
  const { tool = '' } = useParams(); const t = TOOLS[tool]; const { canAny, hasRole } = useAuth();
  if (!t) return <Empty title="Not found" />;
  const can = tool === 'status' ? hasRole('super_admin') : !t.perm.length || canAny(...t.perm);
  if (!can) return <Empty icon="🔒" title="You do not have access to this page" />;
  const El = t.el;
  return <><PageHead title={t.title} sub={t.sub} /><div style={{ marginTop: 12 }}><El /></div></>;
}
