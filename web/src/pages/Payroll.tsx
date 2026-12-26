import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Tabs, useAction, useFetch, useToast } from '../components/ui';
import { fmtMoney, fmtNum } from '../format';
import { todayStr } from '../components/Fees';

export default function Payroll() {
  const { can } = useAuth(); const manage = can('payroll:manage');
  const [tab, setTab] = useState<'month' | 'runs' | 'rates'>('month');
  const [month, setMonth] = useState(() => todayStr().slice(0, 7));
  const s = useFetch(() => api.get(`/api/payroll/summary?month=${month}`).then((r) => r.data), [month]);
  const rates = useFetch(() => api.get('/api/payroll/rates').then((r) => r.data as any[]), []);
  const [edit, setEdit] = useState<any>(null);
  return (
    <>
      <PageHead title="Teacher workload and pay" sub="Classes held and hours taught each month, with an estimate of what each teacher is owed. This is an estimate to help the accountant, not a payslip." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'month', label: 'Monthly summary' }, { id: 'runs', label: 'Pay runs & payslips' }, { id: 'rates', label: 'Pay rates' }]} />
      {tab === 'month' && <>
        <div className="row wrap" style={{ margin: '12px 0' }}><Field label="Month"><input className="input" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field><button className="btn" style={{ alignSelf: 'end' }} onClick={() => api.getFile(`/api/payroll/summary.csv?month=${month}`, `teacher-workload-${month}.csv`)}>Download CSV</button></div>
        <Async q={s}>{(d: any) => !d.teachers.length ? <div className="card"><Empty icon="🎓" title="No classes this month">Teachers appear here when their batches had classes.</Empty></div> : (<>
          <div className="summary-grid" style={{ marginBottom: 12 }}><div><b>{fmtNum(d.totals.classes_held)}</b><span>Classes held</span></div><div><b>{d.totals.hours}</b><span>Hours taught</span></div><div className="hl"><b>{fmtMoney(d.totals.estimated_pay)}</b><span>Estimated pay</span></div>{d.totals.without_rate > 0 && <div><b>{d.totals.without_rate}</b><span>Teacher(s) with no rate set</span></div>}</div>
          <div className="card"><div className="table-wrap"><table className="t"><thead><tr><th>Teacher</th><th className="right">Batches</th><th className="right">Held</th><th className="right">Cancelled</th><th className="right">Hours</th><th className="right">Rate / hr</th><th className="right">Workshops</th><th className="right">Estimated pay</th></tr></thead><tbody>
            {d.teachers.map((t: any) => <tr key={t.teacher_id}><td>{t.full_name}{t.classes_not_closed > 0 && <><br /><Badge tone="warn">{t.classes_not_closed} class(es) not closed</Badge></>}{t.missing_end > 0 && <><br /><Badge tone="warn">{t.missing_end} without an end time</Badge></>}</td>
              <td className="right">{t.batches}</td><td className="right">{t.classes_held}</td><td className="right">{t.classes_cancelled}</td><td className="right">{t.hours}</td><td className="right">{t.rate_per_hour == null ? <Badge tone="warn">Not set</Badge> : fmtMoney(t.rate_per_hour)}</td><td className="right">{t.workshops ? <>{t.workshops}<br />{t.workshop_pay == null ? <Badge tone="warn">No fee set</Badge> : <span className="muted small">{fmtMoney(t.workshop_pay)}</span>}</> : '—'}</td><td className="right"><b>{t.estimated_pay == null ? '—' : fmtMoney(t.estimated_pay)}</b></td></tr>)}
          </tbody></table></div></div>
          <p className="muted small">Only classes marked completed count. A class counts for every teacher on the batch that day, lead or assistant, so set each person's rate with that in mind. Hours come from each class's start and end time ({d.timezone}). School workshops marked done in the month add the trainer's workshop fee plus the travel typed on the workshop.</p></>)}</Async></>}
      {tab === 'runs' && <PayRuns />}
      {tab === 'rates' && <div className="card" style={{ marginTop: 12 }}><Async q={rates}>{(list: any[]) => !list.length ? <Empty icon="🎓" title="No teachers yet" /> : (
        <div className="table-wrap"><table className="t"><thead><tr><th>Teacher</th><th className="right">Rate per hour</th><th className="right">Per school workshop</th><th /></tr></thead><tbody>
          {list.map((t) => <tr key={t.teacher_id}><td>{t.full_name}<br /><span className="muted small">{t.email}</span></td><td className="right">{t.rate_per_hour == null ? <Badge tone="warn">Not set</Badge> : <>{fmtMoney(t.rate_per_hour)}<br /><span className="muted small">from {String(t.effective_from).slice(0, 10)}</span></>}</td><td className="right">{t.workshop_fee == null ? <span className="muted">—</span> : fmtMoney(t.workshop_fee)}</td><td className="right">{manage && <button className="btn sm" onClick={() => setEdit(t)}>Set rate</button>}</td></tr>)}
        </tbody></table></div>)}</Async></div>}
      {edit && <RateModal t={edit} onClose={() => setEdit(null)} onDone={() => { rates.reload(); s.reload(); }} />}
    </>
  );
}

function RateModal({ t, onClose, onDone }: { t: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction();
  const [rate, setRate] = useState(t.rate_per_hour ? String(Number(t.rate_per_hour)) : ''); const [fee, setFee] = useState(t.workshop_fee ? String(Number(t.workshop_fee)) : ''); const [from, setFrom] = useState(`${todayStr().slice(0, 7)}-01`);
  return <Modal title={`Pay rate · ${t.full_name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || rate === ''} onClick={() => run(async () => { await api.put(`/api/payroll/rates/${t.teacher_id}`, { rate_per_hour: Number(rate), effective_from: from, workshop_fee: fee === '' ? null : Number(fee) }); toast('Rate saved.'); onDone(); onClose(); })}>Save</button></>}>
    <div className="stack"><Field label="Rate per hour (₹)"><input className="input" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} autoFocus /></Field>
      <Field label="Fee per school workshop (₹)" hint="Paid for each workshop they run that is marked done. Travel is typed on each workshop. Leave empty if they do not run workshops."><input className="input" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
      <Field label="Applies from" hint="A month uses the rate in force on its last day. Older months keep their old rate."><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field></div></Modal>;
}

const RUN: Record<string, [string, string]> = { draft: ['warn', 'Draft'], approved: ['', 'Approved'], paid: ['ok', 'Paid'] };
/** Phase 36: turn a month's estimate into a payroll run with extras / deductions, approve it, mark it paid and give payslips. */
function PayRuns() {
  const { can } = useAuth(); const manage = can('payroll:manage'); const toast = useToast(); const { busy, run } = useAction();
  const list = useFetch(() => api.get('/api/ops/payroll/runs').then((r) => r.data as any[]), []);
  const [open, setOpen] = useState<string | null>(null); const [month, setMonth] = useState(() => todayStr().slice(0, 7));
  const view = useFetch(() => (open ? api.get(`/api/ops/payroll/runs/${open}`).then((r) => r.data) : Promise.resolve(null)), [open]);
  const [adj, setAdj] = useState<any>(null);
  const act = (fn: () => Promise<unknown>, msg: string) => run(async () => { await fn(); toast(msg); view.reload(); list.reload(); });
  return <div style={{ marginTop: 12 }}>
    {manage && <div className="row wrap" style={{ marginBottom: 12, alignItems: 'end' }}><Field label="Month"><input className="input" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field>
      <button className="btn primary" disabled={busy} onClick={() => run(async () => { const r = await api.post('/api/ops/payroll/runs', { month }); toast('Payroll started from the classes held.'); setOpen(r.data.id); list.reload(); })}>Start payroll for {month}</button></div>}
    <Async q={list}>{(runs) => !runs.length ? <div className="card"><Empty icon="💼" title="No payroll runs yet">Start one for a month: it copies each trainer's classes and hours, then you add extras or deductions, approve and mark it paid.</Empty></div>
      : <div className="card"><div className="table-wrap"><table className="t"><thead><tr><th>Month</th><th>Status</th><th className="right">Trainers</th><th className="right">Total</th><th /></tr></thead><tbody>
        {runs.map((r) => <tr key={r.id} style={open === r.id ? { background: 'var(--soft, #f4f7fb)' } : undefined}><td><b>{r.month}</b></td><td><Badge tone={RUN[r.status]![0]}>{RUN[r.status]![1]}</Badge>{r.paid_at && <span className="muted small"> {String(r.paid_at).slice(0, 10)}</span>}</td><td className="right">{r.trainers}</td><td className="right"><b>{fmtMoney(r.total)}</b></td><td className="right"><button className="btn sm" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Close' : 'Open'}</button></td></tr>)}
      </tbody></table></div></div>}</Async>
    {open && <Async q={view}>{(v: any) => v && <div className="card card-pad" style={{ marginTop: 12 }}>
      <div className="row wrap" style={{ justifyContent: 'space-between', alignItems: 'center' }}><h3 style={{ margin: 0 }}>Payroll {v.month} <Badge tone={RUN[v.status]![0]}>{RUN[v.status]![1]}</Badge></h3>
        {manage && <div className="row wrap" style={{ gap: 6 }}>
          {v.status === 'draft' && <><button className="btn sm" disabled={busy} onClick={() => act(() => api.post(`/api/ops/payroll/runs/${v.id}/refresh`), 'Refreshed from the latest classes. Extras kept.')}>↻ Refresh classes</button>
            <button className="btn sm" disabled={busy} onClick={() => window.confirm('Delete this draft?') && act(async () => { await api.del(`/api/ops/payroll/runs/${v.id}`); setOpen(null); }, 'Draft deleted.')}>Delete</button>
            <button className="btn sm primary" disabled={busy} onClick={() => act(() => api.put(`/api/ops/payroll/runs/${v.id}/status`, { status: 'approved' }), 'Approved. It is now locked.')}>Approve</button></>}
          {v.status === 'approved' && <><button className="btn sm" disabled={busy} onClick={() => act(() => api.put(`/api/ops/payroll/runs/${v.id}/status`, { status: 'draft' }), 'Back to draft.')}>Back to draft</button>
            <button className="btn sm primary" disabled={busy} onClick={() => { const ref = window.prompt('Bank / UTR reference for this payout (optional)'); if (ref === null) return; act(() => api.put(`/api/ops/payroll/runs/${v.id}/status`, { status: 'paid', reference: ref || null }), 'Marked paid.'); }}>Mark paid</button></>}
        </div>}</div>
      {v.without_rate > 0 && <p className="small" style={{ color: 'var(--warn, #b26b00)' }}>{v.without_rate} trainer(s) have classes but no pay rate, so their base is ₹0. Set rates under "Pay rates", then refresh.</p>}
      <div className="table-wrap" style={{ marginTop: 8 }}><table className="t"><thead><tr><th>Trainer</th><th className="right">Classes</th><th className="right">Hours</th><th className="right">Rate</th><th className="right">Base</th><th>Extras / deductions</th><th className="right">Total</th><th /></tr></thead><tbody>
        {v.lines.map((l: any) => <tr key={l.id}><td>{l.name}<br /><span className="muted small">{l.email}</span></td><td className="right">{l.classes}{l.workshops > 0 && <><br /><span className="muted small">+{l.workshops} workshop{l.workshops === 1 ? '' : 's'} ({fmtMoney(l.workshop_pay)})</span></>}</td><td className="right">{l.hours}</td><td className="right">{l.rate_per_hour == null ? <Badge tone="warn">Not set</Badge> : fmtMoney(l.rate_per_hour)}</td><td className="right">{fmtMoney(l.base)}</td>
          <td className="small">{l.adjustments.length ? l.adjustments.map((a: any, k: number) => <div key={k}>{a.label}: {a.amount > 0 ? '+' : '−'}{fmtMoney(Math.abs(a.amount))}</div>) : <span className="muted">—</span>}</td>
          <td className="right"><b>{fmtMoney(l.total)}</b></td>
          <td className="right" style={{ whiteSpace: 'nowrap' }}>{manage && v.status === 'draft' && <button className="btn sm" onClick={() => setAdj(l)}>± Extras</button>} <button className="btn sm" onClick={() => api.getFile(`/api/ops/payroll/lines/${l.id}/payslip.pdf`, `payslip-${v.month}-${l.name}.pdf`, true)}>Payslip</button></td></tr>)}
        <tr><td colSpan={6} className="right"><b>Total</b></td><td className="right"><b>{fmtMoney(v.total)}</b></td><td /></tr>
      </tbody></table></div>
      {adj && <AdjModal line={adj} onClose={() => setAdj(null)} onDone={() => { view.reload(); list.reload(); }} />}
    </div>}</Async>}
  </div>;
}
function AdjModal({ line, onClose, onDone }: { line: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast(); const { busy, run } = useAction();
  const [rows, setRows] = useState<{ label: string; amount: string }[]>(line.adjustments.length ? line.adjustments.map((a: any) => ({ label: a.label, amount: String(a.amount) })) : [{ label: '', amount: '' }]);
  const clean = rows.filter((r) => r.label.trim() && Number(r.amount)); const total = line.base + clean.reduce((s, r) => s + Number(r.amount), 0);
  return <Modal title={`Extras / deductions · ${line.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || total < 0} onClick={() => run(async () => { await api.put(`/api/ops/payroll/lines/${line.id}`, { adjustments: clean.map((r) => ({ label: r.label.trim(), amount: Number(r.amount) })) }); toast('Saved.'); onDone(); onClose(); })}>Save</button></>}>
    <div className="stack"><p className="muted small" style={{ margin: 0 }}>Use a minus sign for a deduction (advance, TDS). Base pay {fmtMoney(line.base)}.</p>
      {rows.map((r, k) => <div key={k} className="row" style={{ gap: 6 }}><input className="input" placeholder="Travel, bonus, advance…" value={r.label} onChange={(e) => setRows(rows.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)))} /><input className="input" style={{ width: 120 }} inputMode="decimal" placeholder="₹ +/−" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => (j === k ? { ...x, amount: e.target.value.replace(/[^\d.-]/g, '') } : x)))} /><button className="btn sm" onClick={() => setRows(rows.filter((_, j) => j !== k))} aria-label="Remove">✕</button></div>)}
      {rows.length < 10 && <div><button className="btn sm" onClick={() => setRows([...rows, { label: '', amount: '' }])}>+ Add line</button></div>}
      <p style={{ margin: 0 }}>New total: <b style={{ color: total < 0 ? 'var(--bad, #c0392b)' : undefined }}>{fmtMoney(total)}</b>{total < 0 && ' — cannot be below zero.'}</p></div></Modal>;
}
