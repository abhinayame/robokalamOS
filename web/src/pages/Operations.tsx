import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Tabs, useAction, useFetch, useToast } from '../components/ui';
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../format';
import { todayStr } from '../components/Fees';

type Tab = 'branches' | 'stock' | 'schools' | 'accounts';

/** Phase 36: branches side by side, kits and parts, school programmes and exports for the accountant. */
export default function Operations() {
  const { can } = useAuth(); const [sp, setSp] = useSearchParams();
  const tabs: { id: Tab; label: string }[] = [
    ...(can('ops:read') ? [{ id: 'branches' as Tab, label: '🏢 Branches' }] : []),
    ...(can('inventory:read') ? [{ id: 'stock' as Tab, label: '📦 Kits & stock' }] : []),
    ...(can('partner:manage') || can('ops:read') ? [{ id: 'schools' as Tab, label: '🏫 School programmes' }] : []),
    ...(can('ops:read') ? [{ id: 'accounts' as Tab, label: '📒 Tally / Zoho' }] : []),
  ];
  const tab = (tabs.find((t) => t.id === sp.get('tab'))?.id ?? tabs[0]?.id) as Tab | undefined;
  return <>
    <PageHead title="Operations" sub="How each branch is doing, the kits and parts you hold, programmes run inside schools, and exports for your accountant." />
    {tab ? <><Tabs tabs={tabs} value={tab} onChange={(t) => setSp({ tab: t })} />
      <div style={{ marginTop: 12 }}>{tab === 'branches' && <Branches />}{tab === 'stock' && <Stock />}{tab === 'schools' && <Schools />}{tab === 'accounts' && <Accounts />}</div></>
      : <div className="card"><Empty icon="🔒" title="Nothing here for your role" /></div>}
  </>;
}

const delta = (now: number | null, before: number | null, money = false, invert = false) => {
  if (now == null || before == null || now === before) return null;
  const up = now > before; const good = invert ? !up : up; const d = Math.round(Math.abs(now - before) * 10) / 10;
  return <span className={`small ${good ? 'ok-text' : 'bad-text'}`} style={{ color: good ? 'var(--ok, #1a7f37)' : 'var(--bad, #c0392b)', marginLeft: 4 }}>{up ? '▲' : '▼'} {money ? fmtMoney(d) : d}</span>;
};

// ------------------------------------------------------------------ branches
function Branches() {
  const [month, setMonth] = useState(() => todayStr().slice(0, 7));
  const q = useFetch(() => api.get(`/api/ops/branches?month=${month}`).then((r) => r.data), [month]);
  return <>
    <div className="row wrap" style={{ marginBottom: 12 }}><Field label="Month"><input className="input" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field></div>
    <Async q={q}>{(d: any) => <>
      <div className="summary-grid" style={{ marginBottom: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <div><b>{fmtNum(d.totals.now.active)}{delta(d.totals.now.active, d.totals.before.active)}</b><span>Active students</span></div>
        <div><b>{fmtNum(d.totals.now.joined)}</b><span>Joined</span></div><div><b>{fmtNum(d.totals.now.left)}</b><span>Left</span></div>
        <div><b>{fmtNum(d.totals.now.classes_held)}</b><span>Classes held</span></div>
        <div className="hl"><b>{fmtMoney(d.totals.now.collected)}{delta(d.totals.now.collected, d.totals.before.collected, true)}</b><span>Fees collected</span></div>
        <div><b>{fmtMoney(d.totals.now.overdue)}</b><span>Overdue now</span></div>
        {d.totals.now.gst > 0 && <div><b>{fmtMoney(d.totals.now.gst)}</b><span>GST in fees (taxable {fmtMoney(d.totals.now.taxable)})</span></div>}
      </div>
      {!d.branches.length ? <div className="card"><Empty icon="🏢" title="No branches yet">Add branches in settings to compare them here.</Empty></div>
        : <div className="card"><div className="table-wrap"><table className="t"><thead><tr><th>Branch</th><th className="right">Active</th><th className="right">Joined / left</th><th className="right">Seats used</th><th className="right">Attendance</th><th className="right">Classes</th><th className="right">Collected</th><th className="right">Overdue</th><th className="right">Trainers</th><th className="right">Out of stock</th></tr></thead><tbody>
          {d.branches.map((b: any) => <tr key={b.id || 'none'}>
            <td><b>{b.name}</b>{b.city && <><br /><span className="muted small">{b.city}</span></>}</td>
            <td className="right">{b.now.active}{delta(b.now.active, b.before.active)}</td>
            <td className="right">+{b.now.joined} / −{b.now.left}</td>
            <td className="right">{b.now.utilisation == null ? '—' : <Badge tone={b.now.utilisation >= 85 ? 'ok' : b.now.utilisation < 50 ? 'warn' : ''}>{b.now.utilisation}%</Badge>}</td>
            <td className="right">{b.now.attendance_pct == null ? '—' : `${b.now.attendance_pct}%`}{delta(b.now.attendance_pct, b.before.attendance_pct)}</td>
            <td className="right">{b.now.classes_held}{b.now.classes_cancelled > 0 && <><br /><span className="muted small">{b.now.classes_cancelled} cancelled</span></>}</td>
            <td className="right"><b>{fmtMoney(b.now.collected)}</b>{delta(b.now.collected, b.before.collected, true)}{b.now.refunded > 0 && <><br /><span className="muted small">−{fmtMoney(b.now.refunded)} refunded</span></>}{b.now.invoices > 0 && <><br /><span className="muted small" title={`${b.now.invoices} GST invoice(s): taxable ${fmtMoney(b.now.taxable)}`}>incl. GST {fmtMoney(b.now.gst)}</span></>}</td>
            <td className="right">{b.now.overdue > 0 ? <>{fmtMoney(b.now.overdue)}<br /><span className="muted small">{b.now.overdue_families} famil{b.now.overdue_families === 1 ? 'y' : 'ies'}</span></> : '—'}</td>
            <td className="right">{b.now.trainers}</td>
            <td className="right">{b.now.low_stock > 0 ? <Badge tone="warn">{b.now.low_stock}</Badge> : '—'}</td>
          </tr>)}
        </tbody></table></div></div>}
      <p className="muted small">Arrows compare with {d.previous}. A child counts for the branch of their batch; fees count for the child's own branch (or their first batch's branch). "No branch" collects batches and children not linked to a branch.</p>
    </>}</Async>
  </>;
}

// ------------------------------------------------------------------ stock
const CAT: Record<string, string> = { kit: 'Kit', component: 'Part', tool: 'Tool', merch: 'Merchandise' };
function Stock() {
  const { can } = useAuth(); const manage = can('inventory:manage');
  const q = useFetch(() => api.get('/api/ops/inventory').then((r) => r.data), []);
  const [item, setItem] = useState<any>(null); const [mv, setMv] = useState<any>(null); const [hist, setHist] = useState<any>(null); const [lowOnly, setLowOnly] = useState(false);
  return <Async q={q}>{(d: any) => <>
    <div className="row wrap" style={{ marginBottom: 12, alignItems: 'end' }}>
      <div className="summary-grid" style={{ flex: 1, margin: 0, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}><button type="button" className={`drill${!lowOnly ? ' on' : ''}`} onClick={() => setLowOnly(false)}><b>{d.totals.items}</b><span>Items</span></button><button type="button" className={`drill${lowOnly ? ' on' : ''}`} title="Show only items to reorder" onClick={() => setLowOnly(!lowOnly)}><b style={d.totals.low ? { color: 'var(--warn, #b26b00)' } : undefined}>{d.totals.low}</b><span>To reorder</span></button><div><b>{fmtMoney(d.totals.value)}</b><span>Stock value (cost)</span></div></div>
      {manage && <button className="btn primary" onClick={() => setItem({})}>+ New item</button>}
    </div>
    {!d.items.length ? <div className="card"><Empty icon="📦" title="No kits or parts yet">Add the kits you give students and the parts you keep, then record what comes in and goes out.</Empty></div>
      : <div className="card"><div className="table-wrap"><table className="t"><thead><tr><th>Item</th>{d.places.map((p: any) => <th key={p.id || 'main'} className="right">{p.name}</th>)}<th className="right">Total</th><th className="right">Given out (30 days)</th><th className="right">Lasts</th><th /></tr></thead><tbody>
        {d.items.filter((i: any) => !lowOnly || i.low).map((i: any) => <tr key={i.id} style={i.active ? undefined : { opacity: 0.55 }}>
          <td><b>{i.name}</b> {i.low && <Badge tone="warn">Reorder</Badge>}{!i.active && <Badge>Archived</Badge>}<br /><span className="muted small">{i.sku} · {CAT[i.category]} · {fmtMoney(i.cost)} cost{i.price ? ` · ${fmtMoney(i.price)} price` : ''} · reorder at {i.reorder_level}</span></td>
          {d.places.map((p: any) => <td key={p.id || 'main'} className="right">{i.by_place[p.id] ?? 0}</td>)}
          <td className="right" style={{ whiteSpace: 'nowrap' }}><b>{i.total}</b> <span className="muted small">{i.unit}</span></td>
          <td className="right">{i.issued_30d || '—'}</td>
          <td className="right" style={{ whiteSpace: 'nowrap' }}>{i.days_left == null ? '—' : `${i.days_left} days`}</td>
          <td className="right" style={{ whiteSpace: 'nowrap' }}>{manage && <><button className="btn sm primary" onClick={() => setMv(i)}>Stock in / out</button> <button className="btn sm" onClick={() => setItem(i)}>Edit</button> </>}<button className="btn sm" onClick={() => setHist(i)}>History</button></td>
        </tr>)}
      </tbody></table></div></div>}
    <p className="muted small">"Lasts" is a guess from what was given out in the last 30 days. Stock can never go below zero: count again with "Correct the count" if the shelf does not match.</p>
    {item && <ItemModal item={item} onClose={() => setItem(null)} onDone={q.reload} />}
    {mv && <MoveModal item={mv} places={d.places} onClose={() => setMv(null)} onDone={q.reload} />}
    {hist && <HistoryModal item={hist} onClose={() => setHist(null)} />}
  </>}</Async>;
}
function ItemModal({ item, onClose, onDone }: { item: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction(); const isNew = !item.id;
  const [f, setF] = useState({ name: item.name ?? '', sku: item.sku ?? '', category: item.category ?? 'kit', unit: item.unit ?? 'pcs', cost: String(item.cost ?? ''), price: String(item.price ?? ''), reorder_level: String(item.reorder_level ?? 5), active: item.active ?? true });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = () => run(async () => { const body = { ...f, cost: Number(f.cost || 0), price: Number(f.price || 0), reorder_level: Number(f.reorder_level || 0) };
    if (isNew) await api.post('/api/ops/inventory/items', body); else await api.put(`/api/ops/inventory/items/${item.id}`, body); toast('Saved.'); onDone(); onClose(); });
  return <Modal title={isNew ? 'New item' : `Edit · ${item.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.length < 2 || !f.sku} onClick={save}>Save</button></>}>
    <div className="stack">
      <Field label="Name"><input className="input" value={f.name} onChange={set('name')} autoFocus placeholder="Robotics starter kit" /></Field>
      <div className="row wrap"><Field label="Code (SKU)"><input className="input" value={f.sku} onChange={set('sku')} placeholder="KIT-01" /></Field>
        <Field label="Type"><select className="input" value={f.category} onChange={set('category')}>{Object.entries(CAT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Unit"><input className="input" value={f.unit} onChange={set('unit')} style={{ width: 90 }} /></Field></div>
      <div className="row wrap"><Field label="Cost each (₹)"><input className="input" inputMode="decimal" value={f.cost} onChange={set('cost')} /></Field><Field label="Price to families (₹)" hint="Leave 0 if it comes with the course."><input className="input" inputMode="decimal" value={f.price} onChange={set('price')} /></Field>
        <Field label="Reorder at" hint="Flag when the total falls to this."><input className="input" inputMode="numeric" value={f.reorder_level} onChange={set('reorder_level')} /></Field></div>
      {!isNew && <label className="row"><input type="checkbox" checked={f.active} onChange={set('active')} /> In use (untick to archive)</label>}
    </div></Modal>;
}
const KINDS: [string, string][] = [['receive', '📥 Received from supplier'], ['issue', '🎒 Given to a student / batch'], ['return', '↩ Returned'], ['transfer', '🚚 Move to another branch'], ['adjust', '🔢 Correct the count']];
function MoveModal({ item, places, onClose, onDone }: { item: any; places: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction();
  const [kind, setKind] = useState('receive'); const [place, setPlace] = useState(''); const [to, setTo] = useState(places.find((p) => p.id)?.id ?? '');
  const [qty, setQty] = useState('1'); const [counted, setCounted] = useState(''); const [cost, setCost] = useState(''); const [note, setNote] = useState(''); const [batch, setBatch] = useState('');
  const batches = useFetch(() => api.get('/api/batches?page_size=100&sort=name').then((r) => r.data as any[]), []);
  const have = item.by_place[place] ?? 0;
  const save = () => run(async () => {
    const body: any = { kind, item_id: item.id, branch_id: place, note: note || null };
    if (kind === 'adjust') body.counted = Number(counted); else body.qty = Number(qty);
    if (kind === 'transfer') body.to_branch_id = to; if (kind === 'receive' && cost) body.unit_cost = Number(cost); if (kind === 'issue' && batch) body.batch_id = batch;
    await api.post('/api/ops/inventory/moves', body); toast('Stock updated.'); onDone(); onClose();
  });
  return <Modal title={`${item.name} · stock`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || (kind === 'adjust' ? counted === '' || note.length < 2 : !Number(qty))} onClick={save}>Save</button></>}>
    <div className="stack">
      <Field label="What happened"><select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <div className="row wrap"><Field label={kind === 'transfer' ? 'From' : 'Where'} hint={`${have} there now`}><select className="input" value={place} onChange={(e) => setPlace(e.target.value)}>{places.map((p) => <option key={p.id || 'main'} value={p.id}>{p.name}</option>)}</select></Field>
        {kind === 'transfer' && <Field label="To"><select className="input" value={to} onChange={(e) => setTo(e.target.value)}>{places.filter((p) => p.id !== place).map((p) => <option key={p.id || 'main'} value={p.id}>{p.name}</option>)}</select></Field>}
        {kind === 'adjust' ? <Field label="Counted on the shelf"><input className="input" inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value.replace(/\D/g, ''))} autoFocus /></Field>
          : <Field label="How many"><input className="input" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} autoFocus /></Field>}
        {kind === 'receive' && <Field label="Cost each (₹)" hint="Optional. Updates the item's cost."><input className="input" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>}</div>
      {kind === 'issue' && <Field label="Batch (optional)"><select className="input" value={batch} onChange={(e) => setBatch(e.target.value)}><option value="">—</option>{(batches.data ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>}
      <Field label={kind === 'adjust' ? 'Why the count changed' : 'Note (optional)'}><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === 'adjust' ? 'Two broken, one missing' : 'Invoice no., child name…'} /></Field>
    </div></Modal>;
}
const KLABEL: Record<string, string> = { receive: 'Received', issue: 'Given out', return: 'Returned', adjust: 'Count corrected', transfer_out: 'Moved out', transfer_in: 'Moved in' };
function HistoryModal({ item, onClose }: { item: any; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/ops/inventory/moves?item_id=${item.id}`).then((r) => r.data as any[]), [item.id]);
  return <Modal wide title={`${item.name} · history`} onClose={onClose}><Async q={q}>{(list) => !list.length ? <Empty icon="📦" title="Nothing recorded yet" compact /> : <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>What</th><th>Where</th><th className="right">Change</th><th>For / note</th><th>By</th></tr></thead><tbody>
    {list.map((m: any) => <tr key={m.id}><td className="small">{fmtDateTime(m.created_at)}</td><td>{KLABEL[m.kind] ?? m.kind}</td><td>{m.place}</td><td className="right"><b>{m.qty_change > 0 ? `+${m.qty_change}` : m.qty_change}</b></td><td className="small">{[m.learner, m.batch, m.note].filter(Boolean).join(' · ') || '—'}</td><td className="small">{m.by_name ?? '—'}</td></tr>)}
  </tbody></table></div>}</Async></Modal>;
}

// ------------------------------------------------------------------ schools
const BILL: Record<string, string> = { monthly: 'month', term: 'term', annual: 'year' };
function Schools() {
  const { can } = useAuth(); const manage = can('partner:manage'); const toast = useToast(); const { run } = useAction();
  const q = useFetch(() => api.get('/api/ops/partners').then((r) => r.data), []);
  const [ag, setAg] = useState<any>(null); const [inv, setInv] = useState<any>(null); const [renew, setRenew] = useState<any>(null);
  // Phase 54: billing periods that have started with no invoice yet, school GSTINs, and Razorpay links on invoices
  const due = useFetch(() => (manage ? api.get('/api/ops/partner-invoices/due').then((r) => r.data as any[]) : Promise.resolve([] as any[])), [manage]);
  const reloadAll = () => { q.reload(); due.reload(); };
  const setGstin = (s: any) => run(async () => { const v = window.prompt(`GSTIN of ${s.name} (leave empty if the school has none)`, s.gstin ?? ''); if (v === null) return;
    await api.put(`/api/ops/partners/${s.id}/gstin`, { gstin: v.trim().toUpperCase() || null }); toast('GSTIN saved. It is used on new invoices.'); q.reload(); });
  // Phase 55: the school signs online with a one-time code
  const sendSign = (a: any) => run(async () => { if (!confirm(`Send "${a.title}" to the school to sign online? The terms are frozen as they are now; the signing code goes to the school's contact e-mail or WhatsApp on file.`)) return;
    const r = (await api.post(`/api/ops/agreements/${a.id}/send-for-signing`, {})).data;
    try { await navigator.clipboard.writeText(r.message); toast(r.emailed ? 'Sent by e-mail. The message with the link is also copied, to send on WhatsApp.' : 'Link made and the message copied. Send it to the school.'); } catch { window.prompt('Copy this message for the school:', r.message); } q.reload(); });
  const payLink = (i: any) => run(async () => { const r = (await api.post(`/api/ops/partner-invoices/${i.id}/pay-link`, {})).data;
    try { await navigator.clipboard.writeText(r.message); toast('Payment link made and the message copied. Paste it to the school.'); } catch { window.prompt('Copy this message for the school:', r.message); } q.reload(); });
  const setStatus = (i: any, status: string) => run(async () => { const ref = status === 'paid' ? window.prompt('Cheque / UTR reference (optional)') : null; if (status === 'void' && !window.confirm(`Void ${i.invoice_no}? This cannot be undone.`)) return;
    await api.put(`/api/ops/partner-invoices/${i.id}`, { status, reference: ref || null }); toast(status === 'paid' ? 'Marked paid.' : status === 'void' ? 'Invoice voided.' : 'Marked unpaid.'); q.reload(); });
  return <Async q={q}>{(d: any) => <>
    <div className="row wrap" style={{ marginBottom: 12, alignItems: 'end' }}>
      <div className="summary-grid" style={{ flex: 1, margin: 0, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}><div><b>{d.totals.active}</b><span>Active programmes</span></div><div><b>{fmtNum(d.totals.students)}</b><span>Students contracted</span></div><div className="hl"><b>{fmtMoney(d.totals.outstanding)}</b><span>Outstanding</span></div><div><b>{fmtMoney(d.totals.overdue)}</b><span>Overdue</span></div><div><b>{d.totals.renewals_due}</b><span>Renewals due (60 days)</span></div></div>
      {manage && <button className="btn primary" disabled={!d.schools.length} onClick={() => setAg({})}>+ New programme</button>}
    </div>
    {!!due.data?.length && <div className="card card-pad" style={{ marginBottom: 12 }}><b>🧾 Invoices to raise</b> <span className="muted small">A billing period has started and no invoice is made for it yet. Nothing is sent until you make it.</span>
      <table className="t" style={{ marginTop: 6 }}><tbody>{due.data.map((x: any) => <tr key={x.agreement_id}><td><b>{x.school}</b> · {x.title}</td><td>{x.period_label}</td><td className="right">{x.students} students</td><td className="right"><b>{fmtMoney(x.amount)}</b>{x.amount !== x.taxable && <><br /><span className="muted small">{fmtMoney(x.taxable)} + GST</span></>}</td>
        <td className="right"><button className="btn sm primary" onClick={() => { const a = d.agreements.find((y: any) => y.id === x.agreement_id); if (a) setInv({ ...a, _label: x.period_label, _due: x.suggested_due }); }}>Make invoice</button></td></tr>)}</tbody></table></div>}
    {!d.schools.length && <div className="card"><Empty icon="🏫" title="Add the school first">Schools are added under Demo classes → School partners. Then set up the programme you run inside the school here.</Empty></div>}
    {!!d.agreements.length && <div className="card"><div className="table-wrap"><table className="t"><thead><tr><th>School · programme</th><th>Period</th><th className="right">Students</th><th className="right">Rate</th><th className="right">Attendance</th><th className="right">Invoiced / paid</th><th className="right">Outstanding</th><th /></tr></thead><tbody>
      {d.agreements.map((a: any) => { const s = d.schools.find((x: any) => x.id === a.partner_id); return <tr key={a.id} style={a.status === 'ended' ? { opacity: 0.6 } : undefined}>
        <td><b>{s?.name}</b>{manage && s && <> <button className="btn sm" style={{ padding: "0 6px", fontSize: 12 }} title="The school's GSTIN, printed on its tax invoices" onClick={() => setGstin(s)}>{s.gstin ? `GSTIN ${s.gstin}` : '+ GSTIN'}</button></>}<br />{a.title}{a.batches && <><br /><span className="muted small">Batches: {a.batches}</span></>}</td>
        <td className="small">{fmtDate(a.start_date)} – {fmtDate(a.end_date)}<br />{a.status === 'ended' ? <Badge>Ended</Badge> : a.renewal_due ? <Badge tone="warn">{a.days_left < 0 ? 'Expired' : `Renew in ${a.days_left} days`}</Badge> : <Badge tone="ok">Active</Badge>}
          {a.signing?.signed_at ? <><br /><Badge tone="ok">✍️ Signed by {a.signing.signer_name}</Badge> <button className="btn sm" style={{ padding: '0 6px', fontSize: 12 }} onClick={() => api.getFile(`/api/ops/agreements/${a.id}/signed.pdf`, 'signed-programme.pdf', true)}>PDF</button></> : a.signing?.sent_at ? <><br /><Badge tone="info">Sent for signing {fmtDate(a.signing.sent_at)}</Badge></> : null}</td>
        <td className="right">{a.students}<br /><span className="muted small">{a.enrolled} on roll</span></td>
        <td className="right">{fmtMoney(a.rate)}<span className="muted small"> / {BILL[a.billing]}</span><br /><span className="muted small">{fmtMoney(a.per_period)} per {BILL[a.billing]}</span></td>
        <td className="right">{a.attendance_pct == null ? '—' : `${a.attendance_pct}%`}</td>
        <td className="right">{fmtMoney(a.invoiced)}<br /><span className="muted small">{fmtMoney(a.paid)} paid</span></td>
        <td className="right"><b>{fmtMoney(a.outstanding)}</b>{a.overdue > 0 && <><br /><Badge tone="bad">{fmtMoney(a.overdue)} overdue</Badge></>}</td>
        <td className="right" style={{ whiteSpace: 'nowrap' }}>{manage && a.status === 'active' && <><button className="btn sm primary" onClick={() => setInv(a)}>Invoice</button> <button className="btn sm" onClick={() => setAg(a)}>Edit</button> <button className="btn sm" onClick={() => setRenew(a)}>Renew</button>{!a.signing?.signed_at && <> <button className="btn sm" onClick={() => sendSign(a)}>{a.signing?.sent_at ? 'Resend for signing' : '✍️ Sign online'}</button></>}</>}</td>
      </tr>; })}
    </tbody></table></div></div>}
    {!!d.invoices.length && <><h3 style={{ margin: '18px 0 8px' }}>Invoices to schools</h3><div className="card"><div className="table-wrap"><table className="t"><thead><tr><th>Invoice</th><th>School</th><th>For</th><th className="right">Amount</th><th>Due</th><th>Status</th><th /></tr></thead><tbody>
      {d.invoices.map((i: any) => <tr key={i.id}><td><b>{i.invoice_no}</b><br /><span className="muted small">{fmtDate(i.issued_on)}</span></td><td>{i.school}</td><td>{i.period_label}<br /><span className="muted small">{i.students} students</span></td><td className="right"><b>{fmtMoney(i.amount)}</b>{i.tax != null && <><br /><span className="muted small">{fmtMoney(i.taxable)} + {fmtMoney(i.tax)} GST</span></>}</td><td>{fmtDate(i.due_date)}</td>
        <td>{i.status === 'paid' ? <Badge tone="ok">Paid {fmtDate(i.paid_on)}{i.paid_via === 'razorpay' ? ' · Razorpay' : ''}</Badge> : i.status === 'void' ? <Badge>Void</Badge> : i.overdue ? <Badge tone="bad">Overdue</Badge> : <Badge tone="warn">Unpaid</Badge>}{i.reference && <><br /><span className="muted small">{i.reference}</span></>}</td>
        <td className="right" style={{ whiteSpace: 'nowrap' }}><button className="btn sm" onClick={() => api.getFile(`/api/ops/partner-invoices/${i.id}/pdf`, `${i.invoice_no}.pdf`, true)}>PDF</button>{manage && i.status === 'unpaid' && <> <button className="btn sm" title={i.pay_url ? `Link: ${i.pay_url}` : 'Make a Razorpay link the school can pay by UPI, card or net banking. It is marked paid only when Razorpay confirms.'} onClick={() => payLink(i)}>{i.pay_url ? 'Copy pay link' : 'Pay link'}</button> <button className="btn sm primary" onClick={() => setStatus(i, 'paid')}>Mark paid</button> <button className="btn sm" onClick={() => setStatus(i, 'void')}>Void</button></>}{manage && i.status === 'paid' && i.paid_via !== 'razorpay' && <> <button className="btn sm" onClick={() => setStatus(i, 'unpaid')}>Undo paid</button></>}</td></tr>)}
    </tbody></table></div></div></>}
    {ag && <AgreementModal a={ag} schools={d.schools} onClose={() => setAg(null)} onDone={reloadAll} />}
    {inv && <InvoiceModal a={inv} onClose={() => setInv(null)} onDone={reloadAll} />}
    {renew && <RenewModal a={renew} onClose={() => setRenew(null)} onDone={q.reload} />}
  </>}</Async>;
}
function AgreementModal({ a, schools, onClose, onDone }: { a: any; schools: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction(); const isNew = !a.id;
  const batches = useFetch(() => api.get('/api/batches?page_size=100&sort=name').then((r) => r.data as any[]), []);
  const yearOn = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
  const workshops = useFetch(() => api.get('/api/workshops').then((r) => r.data as any[]).catch(() => [] as any[]), []);
  const [wsId, setWsId] = useState<string>(a.workshop_id ?? '');
  const [f, setF] = useState({ partner_id: a.partner_id ?? schools[0]?.id ?? '', title: a.title ?? 'After-school robotics', start_date: a.start_date ?? todayStr(), end_date: a.end_date ?? yearOn, students: String(a.students ?? ''), rate: String(a.rate ?? ''), billing: a.billing ?? 'monthly', notes: a.notes ?? '' });
  const [sel, setSel] = useState<string[]>([]); const [loaded, setLoaded] = useState(isNew);
  if (!loaded && batches.data) { setSel(batches.data.filter((b: any) => (a.batches ?? '').split(', ').includes(b.name)).map((b: any) => b.id)); setLoaded(true); }
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = () => run(async () => { const body = { ...f, students: Number(f.students || 0), rate: Number(f.rate || 0), notes: f.notes || null, batch_ids: sel, status: 'active', workshop_id: wsId || null };
    if (isNew) await api.post('/api/ops/agreements', body); else await api.put(`/api/ops/agreements/${a.id}`, body); toast('Programme saved.'); onDone(); onClose(); });
  return <Modal wide title={isNew ? 'New school programme' : `Edit · ${a.title}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.partner_id || f.title.length < 2} onClick={save}>Save</button></>}>
    <div className="stack">
      <div className="row wrap"><Field label="School"><select className="input" value={f.partner_id} onChange={set('partner_id')} disabled={!isNew}>{schools.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field><Field label="Programme"><input className="input" value={f.title} onChange={set('title')} /></Field></div>
      <div className="row wrap"><Field label="Starts"><input className="input" type="date" value={f.start_date} onChange={set('start_date')} /></Field><Field label="Ends"><input className="input" type="date" value={f.end_date} onChange={set('end_date')} /></Field></div>
      <div className="row wrap"><Field label="Students (contracted)"><input className="input" inputMode="numeric" value={f.students} onChange={set('students')} /></Field><Field label="Rate per student (₹)"><input className="input" inputMode="decimal" value={f.rate} onChange={set('rate')} /></Field>
        <Field label="Billed per"><select className="input" value={f.billing} onChange={set('billing')}><option value="monthly">Month</option><option value="term">Term</option><option value="annual">Year</option></select></Field></div>
      {!!Number(f.students) && !!Number(f.rate) && <p className="muted small" style={{ margin: 0 }}>Each invoice: {f.students} × {fmtMoney(f.rate)} = <b>{fmtMoney(Number(f.students) * Number(f.rate))}</b> per {BILL[f.billing]}.</p>}
      <Field label="Batches run at this school" hint="Their attendance and roll show on the programme."><div style={{ maxHeight: 160, overflow: 'auto', border: '1px solid var(--line, #ddd)', borderRadius: 8, padding: 8 }}>
        {(batches.data ?? []).map((b: any) => <label key={b.id} className="row small" style={{ gap: 6 }}><input type="checkbox" checked={sel.includes(b.id)} onChange={(e) => setSel(e.target.checked ? [...sel, b.id] : sel.filter((x) => x !== b.id))} />{b.name}</label>)}</div></Field>
      <Field label="Came from a workshop" hint="Links this yearly programme to the school workshop that led to it."><select className="input" value={wsId} onChange={(e) => setWsId(e.target.value)}><option value="">None</option>
        {(workshops.data ?? []).filter((w: any) => w.status !== 'cancelled' && (!w.partner_id || w.partner_id === f.partner_id)).map((w: any) => <option key={w.id} value={w.id}>{w.school_name}{w.workshop_date ? ` · ${fmtDate(w.workshop_date)}` : ''}</option>)}</select></Field>
      <Field label="Notes"><input className="input" value={f.notes} onChange={set('notes')} placeholder="Two classes a week, school provides the lab" /></Field>
    </div></Modal>;
}
function InvoiceModal({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction();
  const [label, setLabel] = useState(() => a._label ?? new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })); const [students, setStudents] = useState(String(a.students)); const [amount, setAmount] = useState('');
  const [due, setDue] = useState(() => a._due ?? new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10));
  const calc = Number(students || 0) * a.rate;
  return <Modal title={`Invoice · ${a.title}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || label.length < 2 || !(amount ? Number(amount) : calc)} onClick={() => run(async () => {
    const r = await api.post(`/api/ops/agreements/${a.id}/invoices`, { period_label: label, students: Number(students) || undefined, amount: amount ? Number(amount) : undefined, due_date: due }); toast(`Invoice ${r.data.invoice_no} made${r.data.gst ? ' with GST' : ''}.`); onDone(); onClose(); })}>Make invoice</button></>}>
    <div className="stack">
      <Field label="For (period)"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
      <div className="row wrap"><Field label="Students"><input className="input" inputMode="numeric" value={students} onChange={(e) => setStudents(e.target.value.replace(/\D/g, ''))} /></Field><Field label="Amount (₹)" hint={`Leave blank for ${fmtMoney(calc)}`}><input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field><Field label="Due"><input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field></div>
    </div></Modal>;
}
function RenewModal({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction();
  const [end, setEnd] = useState(() => { const d = new Date(`${a.end_date}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + 1); return d.toISOString().slice(0, 10); });
  const [students, setStudents] = useState(String(a.students)); const [rate, setRate] = useState(String(a.rate));
  return <Modal title={`Renew · ${a.title}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { await api.post(`/api/ops/agreements/${a.id}/renew`, { end_date: end, students: Number(students), rate: Number(rate) }); toast('Renewed. The batches moved to the new period.'); onDone(); onClose(); })}>Renew</button></>}>
    <div className="stack"><p className="muted small" style={{ margin: 0 }}>The new period starts the day after {fmtDate(a.end_date)}. This one is marked ended; its invoices stay as they are.</p>
      <div className="row wrap"><Field label="New end date"><input className="input" type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field><Field label="Students"><input className="input" inputMode="numeric" value={students} onChange={(e) => setStudents(e.target.value)} /></Field><Field label="Rate (₹)"><input className="input" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></Field></div></div></Modal>;
}

// ------------------------------------------------------------------ accounts
const EXPORTS: [string, string][] = [['receipts', 'Fee receipts'], ['partner_invoices', 'School invoices'], ['payroll', 'Trainer pay (paid runs)'], ['gst_sales', 'GST sales invoices (with tax lines)'], ['expenses', 'Expenses (payment vouchers)']];
function Accounts() {
  const { can } = useAuth(); const edit = can('org:manage'); const toast = useToast(); const { busy, run } = useAction();
  const q = useFetch(() => api.get('/api/ops/accounting').then((r) => r.data), []);
  const first = `${todayStr().slice(0, 7)}-01`;
  const [x, setX] = useState({ kind: 'receipts', format: 'tally', from: first, to: todayStr() });
  const [l, setL] = useState<any>(null); const led = l ?? q.data;
  const LED: [string, string, string][] = [['income_ledger', 'Fee income', 'Credited for every fee receipt'], ['cash_ledger', 'Cash', 'Debited for cash payments'], ['bank_ledger', 'Bank', 'Debited for UPI, card and bank payments; trainer pay is paid from here'], ['salary_ledger', 'Trainer salaries', 'Debited for paid payroll'], ['partner_ledger', 'School programme income', 'Credited for school invoices']];
  return <div className="grid-2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Download for your accountant</h3>
      <div className="stack">
        <Field label="What"><select className="input" value={x.kind} onChange={(e) => setX({ ...x, kind: e.target.value })}>{EXPORTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="For"><div className="row wrap" style={{ gap: 6 }}>{[['tally', 'Tally (XML vouchers)'], ['zoho', 'Zoho Books (CSV)']].map(([k, v]) => <label key={k} className="row" style={{ gap: 4 }}><input type="radio" checked={x.format === k} onChange={() => setX({ ...x, format: k })} /> {v}</label>)}</div></Field>
        <div className="row wrap"><Field label="From"><input className="input" type="date" value={x.from} onChange={(e) => setX({ ...x, from: e.target.value })} /></Field><Field label="To"><input className="input" type="date" value={x.to} onChange={(e) => setX({ ...x, to: e.target.value })} /></Field></div>
        <div><button className="btn primary" disabled={busy} onClick={() => run(async () => { await api.getFile(`/api/ops/export?kind=${x.kind}&format=${x.format}&from=${x.from}&to=${x.to}`, `${x.kind}-${x.from}-to-${x.to}.${x.format === 'tally' ? 'xml' : 'csv'}`); })}>⬇ Download</button></div>
        <p className="muted small" style={{ margin: 0 }}>{x.format === 'tally' ? 'In Tally: Gateway → Import → Vouchers, pick this file. The ledgers below must exist in Tally with the same names (school invoices use each school\'s name as the party ledger).' : 'In Zoho Books: open Payments received, Expenses or Invoices → Import, and pick this file. The columns match Zoho\'s import names.'}</p>
      </div></div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Ledger names</h3>
      <Async q={q}>{() => <div className="stack">
        {LED.map(([k, label, hint]) => <Field key={k} label={label} hint={hint}><input className="input" value={led[k] ?? ''} disabled={!edit} onChange={(e) => setL({ ...led, [k]: e.target.value })} /></Field>)}
        {edit && <div><button className="btn primary" disabled={busy || !l} onClick={() => run(async () => { await api.put('/api/ops/accounting', led); toast('Ledger names saved.'); setL(null); q.reload(); })}>Save ledger names</button></div>}
      </div>}</Async></div>
    <ExpenseLedger edit={edit} />
  </div>;
}
/** Phase 55: the Tally ledger expenses are debited to (blank: one ledger per category, e.g. "Rent expenses"). */
function ExpenseLedger({ edit }: { edit: boolean }) {
  const q = useFetch(() => api.get('/api/ops/expense-settings').then((r) => r.data.expense_ledger as string), []);
  const [v, setV] = useState<string | null>(null); const { busy, run } = useAction();
  return <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Expense ledger</h3>
    <Field label="Debit expenses to" hint='Leave empty to use one ledger per category ("Rent expenses", "Marketing expenses" …); they must exist in Tally.'><input className="input" value={v ?? q.data ?? ''} disabled={!edit} onChange={(e) => setV(e.target.value)} maxLength={80} /></Field>
    {edit && <button className="btn primary" disabled={busy || v === null} onClick={() => run(async () => { await api.put('/api/ops/expense-settings', { expense_ledger: v ?? '' }); setV(null); q.reload(); }, 'Saved')}>Save</button>}
  </div>;
}
