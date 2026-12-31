import { useEffect, useState } from 'react';
import { useListSheet } from '../../components/ListSheet';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Async, Badge, Field, Modal, StatusBadge, Tabs, useAction, useFetch } from '../../components/ui';
import { fmtDate, fmtMoney } from '../../format';
import { DAY_TONE, HR_RED, HrBand, LEAVE_LABEL, Payslip, printPayslip, thisMonth } from './HrSelf';

/** Phase 56: HRMS SJ payroll, analytics and settings. */

// ------------------------------------------------------------------ payroll
export function HrPayroll() {
  const { can } = useAuth(); const manage = can('hr:manage'); const confirm = can('hr:payroll_confirm');
  const [month, setMonth] = useState(thisMonth()); const q = useFetch(() => api.get(`/api/hr/payroll?month=${month}`).then((r) => r.data), [month]);
  const [sel, setSel] = useState<string[]>([]); const [edit, setEdit] = useState<any>(null); const [pay, setPay] = useState(false); const [slip, setSlip] = useState<any>(null); const [ret, setRet] = useState<any>(null);
  const { busy, run } = useAction(); const [note, setNote] = useState<string | null>(null);
  useEffect(() => setSel([]), [month]);
  return <>
    <HrBand title="Payroll" sub="HR prepares the month from each salary and the attendance, then sends it. An owner or admin marks it paid with the bank reference; only then does the employee see the payslip."
      actions={<><input className="input" style={{ width: 180 }} type="month" value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value || thisMonth())} aria-label="Month" />
        {manage && <button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} disabled={busy} onClick={() => void run(async () => { const r = await api.post('/api/hr/payroll/generate', { month }); setNote(r.data.note); q.reload(); return r; }, 'Payroll prepared')}>Prepare / refresh drafts</button>}
        <button className="btn" onClick={() => void api.getFile(`/api/hr/payroll/export.csv?month=${month}`, `payroll-${month}.csv`)}>Export CSV</button>
        {confirm && <BankFileButton month={month} />}</>} />
    {note && <div className="card card-pad" style={{ background: '#fff7ed' }}>{note}</div>}
    <Async q={q}>{(d: any) => {
      const drafts = d.rows.filter((r: any) => r.status === 'draft'); const sent = d.rows.filter((r: any) => r.status === 'submitted');
      const toggle = (id: string) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
      return <div className="stack">
        <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}><div><b>{d.totals.count}</b><span>Employees in payroll</span></div><div><b>{fmtMoney(d.totals.gross)}</b><span>Gross</span></div><div className="hl"><b>{fmtMoney(d.totals.net)}</b><span>Net pay</span></div>
          <div><b>{d.totals.draft}</b><span>Drafts</span></div><div><b>{d.totals.submitted}</b><span>Waiting to be paid ({fmtMoney(d.totals.net_to_pay)})</span></div><div><b>{d.totals.paid}</b><span>Paid</span></div></div>
        <p className="muted small" style={{ margin: 0 }}>{d.note} Loss of pay = gross ÷ working days × days not worked and not on paid leave. PF uses the rate and wage cap in HR settings.</p>
        {d.not_generated.length > 0 && <div className="card card-pad small">Not prepared yet: {d.not_generated.map((x: any) => x.full_name).join(', ')}.</div>}
        <div className="row gap-s wrap">
          {manage && drafts.length > 0 && <button className="btn" disabled={busy || !sel.some((id) => drafts.find((r: any) => r.id === id))} onClick={() => void run(async () => { await api.post('/api/hr/payroll/submit', { ids: sel.filter((id) => drafts.find((r: any) => r.id === id)) }); setSel([]); q.reload(); }, 'Sent for payment')}>Send selected for payment</button>}
          {confirm && sent.length > 0 && <button className="btn primary" disabled={busy || !sel.some((id) => sent.find((r: any) => r.id === id))} onClick={() => setPay(true)}>Mark selected as paid</button>}
          <button className="btn sm" onClick={() => setSel(sel.length ? [] : d.rows.filter((r: any) => r.status !== 'paid').map((r: any) => r.id))}>{sel.length ? 'Clear selection' : 'Select all unpaid'}</button>
        </div>
        <div className="card card-pad" style={{ overflowX: 'auto' }}><table className="t" style={{ minWidth: 1180 }}><thead><tr><th /><th>Employee</th><th className="right">Gross</th><th>Days</th><th className="right">Loss of pay</th><th className="right">PF</th><th className="right">TDS (est.)</th><th className="right">PT / ESI</th><th className="right">Advance / other</th><th className="right">Overtime / claims</th><th className="right">Net</th><th>Status</th><th /></tr></thead><tbody>
          {d.rows.map((r: any) => <tr key={r.id}><td>{r.status !== 'paid' && <input type="checkbox" checked={sel.includes(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.full_name}`} />}</td>
            <td><b>{r.full_name}</b><div className="muted small">{r.employee_code} · {r.department ?? '—'}</div>{r.note && <div className="small" style={{ color: HR_RED }}>{r.note}</div>}</td>
            <td className="right">{fmtMoney(r.gross)}</td><td className="small nowrap"><b>{r.present_days}</b> / {r.working_days} worked<div className="muted">{r.paid_leave_days} leave · <b style={{ color: Number(r.lop_days) ? HR_RED : undefined }}>{r.lop_days}</b> unpaid</div></td>
            <td className="right">{fmtMoney(r.lop)}</td><td className="right">{fmtMoney(r.pf)}</td><td className="right">{fmtMoney(r.tds)}</td>
            <td className="right">{fmtMoney(r.pt)}<div className="muted small">{fmtMoney(r.esi)}{r.esi_employer > 0 ? ` (+${fmtMoney(r.esi_employer)} employer)` : ''}</div></td>
            <td className="right">{fmtMoney(r.advance)}<div className="muted small">{fmtMoney(r.other_deduction)}</div></td>
            <td className="right">{r.ot > 0 ? <>{fmtMoney(r.ot)}<div className="muted small">{Math.round(r.ot_minutes / 6) / 10} h</div></> : '—'}{r.reimbursement > 0 && <div className="small">+{fmtMoney(r.reimbursement)} claims</div>}</td><td className="right"><b>{fmtMoney(r.net)}</b></td>
            <td><StatusBadge s={r.status === 'submitted' ? 'sent' : r.status} />{r.paid_at && <div className="muted small">{fmtDate(r.paid_at)} · {r.payment_ref}</div>}</td>
            <td className="right row gap-s">{manage && r.status === 'draft' && <button className="btn sm" onClick={() => setEdit(r)}>Adjust</button>}
              {confirm && r.status === 'submitted' && <button className="btn sm" onClick={() => setRet(r)}>Return</button>}
              <button className="btn sm" onClick={() => void run(async () => setSlip((await api.get(`/api/hr/payroll/${r.id}/payslip`)).data))}>Payslip</button>
              <button className="btn sm" onClick={() => void run(() => api.getFile(`/api/hr/money/payslips/${r.id}/pdf`, `payslip-${r.employee_code}-${r.pay_month}.pdf`))}>PDF</button></td></tr>)}
          {!d.rows.length && <tr><td colSpan={13} className="muted">Nothing prepared for {month}. {manage ? 'Press "Prepare / refresh drafts".' : ''}</td></tr>}
        </tbody></table></div>
        {edit && <AdjustModal r={edit} onClose={() => setEdit(null)} onDone={q.reload} />}
        {pay && <PayModal ids={sel.filter((id) => sent.find((r: any) => r.id === id))} total={sent.filter((r: any) => sel.includes(r.id)).reduce((a: number, r: any) => a + r.net, 0)} onClose={() => setPay(false)} onDone={() => { setSel([]); q.reload(); }} />}
        {ret && <ReturnModal r={ret} onClose={() => setRet(null)} onDone={q.reload} />}
        {slip && <Modal wide title={`Payslip ${slip.month}`} onClose={() => setSlip(null)} footer={<><button className="btn" onClick={() => setSlip(null)}>Close</button><button className="btn primary" onClick={printPayslip}>Print / save PDF</button></>}><Payslip p={slip} />{slip.status !== 'paid' && <p className="muted small">Draft: the employee sees this only after it is marked paid.</p>}</Modal>}
      </div>;
    }}</Async>
  </>;
}
function AdjustModal({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ other_deduction: String(r.other_deduction), lop_days: String(r.lop_days), tds: String(r.tds), advance: String(r.advance ?? 0), note: r.note ?? '' }); const { busy, run } = useAction();
  return <Modal title={`Adjust ${r.full_name} · ${r.pay_month}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void run(async () => { await api.patch(`/api/hr/payroll/${r.id}`, { other_deduction: Number(f.other_deduction || 0), lop_days: Number(f.lop_days || 0), tds: Number(f.tds || 0), advance: Number(f.advance || 0), note: f.note || null }); onDone(); onClose(); }, 'Saved')}>Save</button></>}>
    <Field label="Unpaid (loss of pay) days" hint={`Of ${r.working_days} working days`}><input className="input" inputMode="decimal" value={f.lop_days} onChange={(e) => setF({ ...f, lop_days: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
    <Field label="Income tax (TDS) this month, ₹" hint="Prefilled from the slabs in HR settings. Change it to what your accountant worked out."><input className="input" inputMode="decimal" value={f.tds} onChange={(e) => setF({ ...f, tds: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
    <Field label="Advance / loan instalment, ₹" hint="Prefilled from the advances given. Lower it to recover less this month."><input className="input" inputMode="decimal" value={f.advance} onChange={(e) => setF({ ...f, advance: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
    <p className="muted small" style={{ margin: 0 }}>Professional tax and ESI are worked out again from the rates in HR settings when you save.</p>
    <Field label="Other deduction, ₹" hint="Anything else to take off"><input className="input" inputMode="decimal" value={f.other_deduction} onChange={(e) => setF({ ...f, other_deduction: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
    <Field label="Note (shown on the payslip)"><input className="input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
  </Modal>;
}
/** The salary transfer file for the bank (only rows sent for payment; needs bank details for everyone). */
function BankFileButton({ month }: { month: string }) {
  const { busy, run } = useAction(); const [chk, setChk] = useState<any>(null);
  return <>
    <button className="btn" disabled={busy} onClick={() => void run(async () => setChk((await api.get(`/api/hr/money/bank-file?month=${month}&check=1`)).data))}>Bank file</button>
    {chk && <Modal title={`Salary bank file · ${month}`} onClose={() => setChk(null)} footer={<><button className="btn" onClick={() => setChk(null)}>Close</button>
      <button className="btn primary" disabled={busy || !chk.count || chk.missing_bank_details.length > 0} onClick={() => void run(() => api.getFile(`/api/hr/money/bank-file?month=${month}`, `salary-bank-file-${month}.csv`), 'Downloaded')}>Download CSV</button></>}>
      <p>{chk.count} salary(ies) sent for payment, total <b>{fmtMoney(chk.total)}</b>.</p>
      {chk.missing_bank_details.length > 0 && <p style={{ color: HR_RED }}>Bank details missing for: {chk.missing_bank_details.join(', ')}. Add them on each employee page first.</p>}
      <p className="muted small">Columns: {chk.columns.join(', ')} (change them in HR settings to match your bank's bulk-upload format). Upload the file in your bank's portal; then mark the salaries paid here with the bank's reference. This system does not move money.</p>
    </Modal>}
  </>;
}
function PayModal({ ids, total, onClose, onDone }: { ids: string[]; total: number; onClose: () => void; onDone: () => void }) {
  const [ref, setRef] = useState(''); const { busy, run } = useAction();
  return <Modal title="Mark as paid" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || ref.trim().length < 2} onClick={() => void run(async () => { await api.post('/api/hr/payroll/mark-paid', { ids, payment_ref: ref }); onDone(); onClose(); }, 'Marked paid. Payslips are now visible to the employees.')}>Mark {ids.length} paid</button></>}>
    <p>Total net pay: <b>{fmtMoney(total)}</b> for {ids.length} employee(s).</p>
    <p className="muted small">Only mark paid after the bank transfer has gone through. This system does not move money.</p>
    <Field label="Bank / UPI reference"><input className="input" maxLength={80} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="UTR or batch reference" /></Field>
  </Modal>;
}
function ReturnModal({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState(''); const { busy, run } = useAction();
  return <Modal title={`Return ${r.full_name} to HR`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || note.trim().length < 2} onClick={() => void run(async () => { await api.post(`/api/hr/payroll/${r.id}/return`, { note }); onDone(); onClose(); }, 'Returned to HR')}>Return</button></>}>
    <Field label="What should HR correct?"><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
  </Modal>;
}

// ------------------------------------------------------------------ analytics
function Bars({ rows, keys }: { rows: { label: string; values: Record<string, number> }[]; keys: { k: string; label: string; color: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => keys.reduce((a, k) => a + (r.values[k.k] ?? 0), 0)));
  return <div>
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 160, borderBottom: '1px solid #e2e8f0' }}>
      {rows.map((r) => <div key={r.label} title={`${r.label}: ${keys.map((k) => `${k.label} ${r.values[k.k] ?? 0}`).join(', ')}`} style={{ flex: 1, display: 'flex', flexDirection: 'column-reverse', height: '100%' }}>
        {keys.map((k) => <div key={k.k} style={{ height: `${((r.values[k.k] ?? 0) / max) * 100}%`, background: k.color }} />)}</div>)}
    </div>
    <div style={{ display: 'flex', gap: 2 }}>{rows.map((r, i) => <div key={r.label} className="small muted" style={{ flex: 1, textAlign: 'center', overflow: 'hidden' }}>{rows.length > 14 ? (i % 5 === 0 ? r.label : '') : r.label}</div>)}</div>
    <div className="row gap-s wrap small" style={{ marginTop: 6 }}>{keys.map((k) => <span key={k.k}><span style={{ display: 'inline-block', width: 10, height: 10, background: k.color, borderRadius: 2 }} /> {k.label}</span>)}</div>
  </div>;
}
function HBars({ rows, unit = '' }: { rows: { label: string; value: number }[]; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return <div className="stack" style={{ gap: 4 }}>{rows.map((r) => <div key={r.label} className="row gap-s" style={{ alignItems: 'center' }}><span className="small" style={{ width: 130, flexShrink: 0 }}>{r.label}</span>
    <div style={{ flex: 1, background: '#f1f5f9', borderRadius: 4 }}><div style={{ width: `${(r.value / max) * 100}%`, background: HR_RED, height: 14, borderRadius: 4 }} /></div><b className="small" style={{ width: 60, textAlign: 'right' }}>{r.value}{unit}</b></div>)}
    {!rows.length && <p className="muted">No data.</p>}</div>;
}
export function HrAnalytics() {
  const [tab, setTab] = useState<'attendance' | 'leave' | 'people' | 'productivity'>('attendance'); const [month, setMonth] = useState(thisMonth());
  const o = useFetch(() => api.get(`/api/hr/analytics/overview?month=${month}`).then((r) => r.data), [month]);
  const dl = (k: string) => void api.getFile(`/api/hr/analytics/export/${k}?month=${month}&year=${month.slice(0, 4)}`, `${k}-${month}.csv`);
  return <>
    <HrBand title="HR analytics" sub="Counted from check-ins, leave and tasks. The performance score is a simple guide (60% attendance, 40% tasks), not an appraisal."
      actions={<><input className="input" style={{ width: 180 }} type="month" value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value || thisMonth())} aria-label="Month" />
        {['attendance', 'leave', 'employees', 'departments'].map((k) => <button key={k} className="btn sm" onClick={() => dl(k)}>{k} CSV</button>)}</>} />
    <Async q={o}>{(d: any) => <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
      <div><b>{d.employees}</b><span>Employees</span></div><div className="hl"><b>{d.attendance_rate}%</b><span>Attendance (days so far)</span></div><div><b>{d.late_arrivals}</b><span>Late arrivals</span></div>
      <div><b>{d.wfh_days}</b><span>WFH days</span></div><div><b>{d.leave_days}</b><span>Leave days</span></div><div><b>{d.avg_hours_per_day}h</b><span>Average hours a day</span></div>
      <div><b>{d.tasks.completion_rate}%</b><span>Tasks done ({d.tasks.completed}/{d.tasks.total})</span></div><div><b>{d.joined} / {d.exited}</b><span>Joined / left</span></div></div>}</Async>
    <Tabs tabs={[{ id: 'attendance', label: 'Attendance' }, { id: 'leave', label: 'Leave' }, { id: 'people', label: 'Departments and people' }, { id: 'productivity', label: 'Tasks and time' }]} value={tab} onChange={setTab} />
    {tab === 'attendance' && <AttendanceCharts month={month} />}
    {tab === 'leave' && <LeaveCharts year={Number(month.slice(0, 4))} />}
    {tab === 'people' && <PeopleCharts month={month} />}
    {tab === 'productivity' && <ProductivityCharts />}
  </>;
}
function AttendanceCharts({ month }: { month: string }) {
  const daily = useFetch(() => api.get(`/api/hr/analytics/attendance/daily?month=${month}`).then((r) => r.data), [month]);
  const trend = useFetch(() => api.get('/api/hr/analytics/attendance/trend?months=6').then((r) => r.data), []);
  const late = useFetch(() => api.get(`/api/hr/analytics/attendance/late?month=${month}`).then((r) => r.data), [month]);
  const wfh = useFetch(() => api.get(`/api/hr/analytics/wfh?month=${month}`).then((r) => r.data), [month]);
  return <div className="stack">
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Day by day</h3><Async q={daily}>{(r: any[]) => <Bars rows={r.map((x) => ({ label: x.date.slice(8), values: x }))} keys={[{ k: 'present', label: 'Office', color: DAY_TONE.present!.fg }, { k: 'wfh', label: 'Home', color: '#3b82f6' }, { k: 'leave', label: 'Leave', color: '#f59e0b' }, { k: 'absent', label: 'Absent', color: HR_RED }]} />}</Async></div>
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Last 6 months</h3><Async q={trend}>{(r: any[]) => <table className="t"><thead><tr><th>Month</th><th>Attendance</th><th>Late</th><th>WFH</th><th>Leave</th></tr></thead><tbody>{r.map((x) => <tr key={x.month}><td>{x.month}</td><td><b>{x.attendance_rate}%</b></td><td>{x.late}</td><td>{x.wfh}</td><td>{x.leave}</td></tr>)}</tbody></table>}</Async></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Late arrivals</h3><Async q={late}>{(r: any[]) => r.length ? <table className="t"><thead><tr><th>Employee</th><th>Shift</th><th>Days late</th><th>Average</th></tr></thead><tbody>{r.map((x) => <tr key={x.user_id}><td>{x.full_name}<div className="muted small">{x.department ?? ''}</div></td><td className="small">{x.shift_start} +{x.grace_minutes}m</td><td><b>{x.late_days}</b></td><td>{x.avg_minutes_late} min</td></tr>)}</tbody></table> : <p className="muted">Nobody was late.</p>}</Async></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Working from home</h3><Async q={wfh}>{(r: any) => <><div className="small muted">Requests: {Object.entries(r.requests).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none'}</div><HBars rows={r.by_employee.map((x: any) => ({ label: x.full_name, value: x.wfh }))} unit=" d" /></>}</Async></div>
    </div>
  </div>;
}
function LeaveCharts({ year }: { year: number }) {
  const q = useFetch(() => api.get(`/api/hr/analytics/leave?year=${year}`).then((r) => r.data), [year]);
  const [open, sheet] = useListSheet();
  return <Async q={q}>{(d: any) => <div className="stack">
    {sheet}
    <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
      {([['approved', `Approved ${year}`], ['pending', 'Waiting'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']] as const).map(([k, l]) =>
        <button key={k} type="button" className="drill" onClick={() => open('leaves_year', k, { year })}><b>{d.summary[k]}</b><span>{l}</span></button>)}</div>
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>By type (approved days)</h3><HBars rows={d.by_type.map((t: any) => ({ label: t.label, value: t.approved_days }))} /></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>By department</h3><HBars rows={d.by_department.map((t: any) => ({ label: t.department, value: t.days }))} /></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>By month</h3><HBars rows={d.trend.map((t: any) => ({ label: t.month, value: t.days }))} /></div>
    </div>
    <div className="card card-pad" style={{ overflowX: 'auto' }}><h3 style={{ marginTop: 0 }}>Balances</h3><table className="t"><thead><tr><th>Employee</th>{['earned', 'sick', 'casual', 'maternity'].map((t) => <th key={t}>{LEAVE_LABEL[t]}</th>)}</tr></thead><tbody>
      {d.balances.map((b: any) => <tr key={b.full_name}><td>{b.full_name}</td>{['earned', 'sick', 'casual', 'maternity'].map((t) => <td key={t}>{b[t] ? `${b[t].left} left of ${b[t].allotted}` : '—'}</td>)}</tr>)}
      {!d.balances.length && <tr><td colSpan={5} className="muted">No balances yet for {year}.</td></tr>}</tbody></table></div>
  </div>}</Async>;
}
function PeopleCharts({ month }: { month: string }) {
  const dep = useFetch(() => api.get(`/api/hr/analytics/departments?month=${month}`).then((r) => r.data), [month]);
  const perf = useFetch(() => api.get(`/api/hr/analytics/performance?month=${month}`).then((r) => r.data), [month]);
  const wf = useFetch(() => api.get('/api/hr/analytics/workforce').then((r) => r.data), []);
  return <div className="stack">
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Departments</h3><Async q={dep}>{(r: any[]) => <table className="t"><thead><tr><th>Department</th><th>People</th><th>Attendance</th><th>Late</th><th>Tasks done</th><th className="right">Monthly salary</th></tr></thead><tbody>
      {r.map((x) => <tr key={x.department}><td><b>{x.department}</b></td><td>{x.headcount}</td><td>{x.attendance_rate}%</td><td>{x.late}</td><td>{x.tasks_completed}/{x.tasks} ({x.task_completion}%)</td><td className="right">{fmtMoney(x.monthly_salary)}</td></tr>)}</tbody></table>}</Async></div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>People</h3><Async q={perf}>{(d: any) => <><p className="muted small">{d.rule}</p><table className="t"><thead><tr><th>#</th><th>Employee</th><th>Attendance</th><th>Late</th><th>Tasks</th><th>Hours worked</th><th>Hours logged</th><th>Score</th></tr></thead><tbody>
      {d.rows.map((x: any, i: number) => <tr key={x.user_id}><td>{i + 1}</td><td><b>{x.full_name}</b><div className="muted small">{x.department ?? ''} {x.designation ? `· ${x.designation}` : ''}</div></td><td>{x.attendance_rate}%</td><td>{x.late}</td>
        <td>{x.tasks ? `${x.tasks_completed}/${x.tasks}` : '—'}</td><td>{x.hours_worked}</td><td>{x.hours_logged}</td><td><Badge tone={x.score >= 85 ? 'ok' : x.score >= 60 ? 'warn' : 'bad'}>{x.score}</Badge></td></tr>)}</tbody></table></>}</Async></div>
    <Async q={wf}>{(d: any) => <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
      {[['by_department', 'By department'], ['by_designation', 'By designation'], ['by_tenure', 'By time with us'], ['by_shift', 'By shift'], ['by_status', 'By status']].map(([k, l]) =>
        <div key={k} className="card card-pad"><h3 style={{ marginTop: 0 }}>{l}</h3><HBars rows={d[k!].map((x: any) => ({ label: x.label, value: x.count }))} /></div>)}</div>}</Async>
  </div>;
}
function ProductivityCharts() {
  const q = useFetch(() => api.get('/api/hr/analytics/productivity').then((r) => r.data), []);
  return <Async q={q}>{(d: any) => <div className="stack">
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Hours logged (last 30 days)</h3><Bars rows={d.hours_logged_by_day.map((x: any) => ({ label: x.date.slice(5), values: { h: x.hours } }))} keys={[{ k: 'h', label: 'Hours', color: HR_RED }]} /></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Tasks finished (last 30 days)</h3><Bars rows={d.tasks_completed_by_day.map((x: any) => ({ label: x.date.slice(5), values: { c: x.count } }))} keys={[{ k: 'c', label: 'Tasks', color: '#16a34a' }]} /></div>
    </div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Overdue tasks</h3><table className="t"><tbody>{d.overdue.map((t: any) => <tr key={t.id}><td>{t.title}</td><td>{t.full_name}</td><td><Badge tone="bad">{fmtDate(t.due_date)}</Badge></td><td>{t.priority}</td></tr>)}</tbody></table>{!d.overdue.length && <p className="muted">Nothing overdue.</p>}</div>
  </div>}</Async>;
}

// ------------------------------------------------------------------ settings
export function HrSettings() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/settings').then((r) => r.data), []);
  return <><HrBand title="HR settings" sub="Company details, departments, leave allowances, work from home, provident fund, tax slabs and recognition." />
    <Async q={q}>{(s: any) => <SettingsForm s={s} manage={manage} onDone={q.reload} />}</Async></>;
}
function SettingsForm({ s, manage, onDone }: { s: any; manage: boolean; onDone: () => void }) {
  const [f, setF] = useState<any>({ ...s, departments: s.departments.join('\n'), designations: s.designations.join('\n'), tds_slabs: s.tds_slabs.map((x: any) => ({ upto: x.upto == null ? '' : String(x.upto), rate: String(x.rate) })), pf_wage_cap: s.pf_wage_cap == null ? '' : String(s.pf_wage_cap) });
  const { busy, run } = useAction(); const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const num = (k: string, l: string, hint?: string) => <Field label={l} hint={hint}><input className="input" inputMode="decimal" disabled={!manage} value={f[k]} onChange={(e) => set(k, e.target.value.replace(/[^\d.]/g, ''))} /></Field>;
  const text = (k: string, l: string) => <Field label={l}><input className="input" disabled={!manage} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)} /></Field>;
  const save = () => run(async () => {
    const r = await api.put('/api/hr/settings', {
      company_name: f.company_name || null, company_email: f.company_email || null, company_phone: f.company_phone || null, company_address: f.company_address || null, company_website: f.company_website || null,
      departments: f.departments.split('\n').map((x: string) => x.trim()).filter(Boolean), designations: f.designations.split('\n').map((x: string) => x.trim()).filter(Boolean),
      earned_leave_days: Number(f.earned_leave_days), sick_leave_days: Number(f.sick_leave_days), casual_leave_days: Number(f.casual_leave_days), maternity_leave_days: Number(f.maternity_leave_days),
      wfh_needs_approval: !!f.wfh_needs_approval, pf_percent: Number(f.pf_percent), pf_wage_cap: f.pf_wage_cap === '' ? null : Number(f.pf_wage_cap),
      tds_slabs: f.tds_slabs.map((x: any) => ({ upto: x.upto === '' ? null : Number(x.upto), rate: Number(x.rate) })), tds_rebate_upto: Number(f.tds_rebate_upto), tds_standard_deduction: Number(f.tds_standard_deduction),
      recognition_allowance: Number(f.recognition_allowance), recognition_approval_over: Number(f.recognition_approval_over),
    });
    onDone(); return r;
  }, 'Settings saved. New leave allowances apply to balances created from now on.');
  return <div className="stack">
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Company (printed on payslips)</h3><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>{text('company_name', 'Company name')}{text('company_email', 'Email')}{text('company_phone', 'Phone')}{text('company_website', 'Website')}</div>{text('company_address', 'Address')}</div>
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Departments</h3><Field label="One per line"><textarea className="input" rows={7} disabled={!manage} value={f.departments} onChange={(e) => set('departments', e.target.value)} /></Field></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Designations</h3><Field label="One per line"><textarea className="input" rows={7} disabled={!manage} value={f.designations} onChange={(e) => set('designations', e.target.value)} /></Field></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Leave days a year</h3>{num('earned_leave_days', 'Earned leave')}{num('sick_leave_days', 'Sick leave')}{num('casual_leave_days', 'Casual leave')}{num('maternity_leave_days', 'Maternity leave', 'Maternity Benefit Act: 26 weeks (182 days) for the first two children')}</div>
    </div>
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Work from home</h3><label className="row gap-s"><input type="checkbox" disabled={!manage} checked={!!f.wfh_needs_approval} onChange={(e) => set('wfh_needs_approval', e.target.checked)} /> Employees need HR approval before checking in from home</label></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Provident fund</h3>{num('pf_percent', 'Employee PF, % of basic')}{num('pf_wage_cap', 'Basic pay cap for PF, ₹ a month', 'Statutory ceiling is ₹15,000. Leave empty for no cap.')}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Recognition</h3>{num('recognition_allowance', 'Points each person can give a month')}{num('recognition_approval_over', 'HR approves recognitions above (points)')}</div>
    </div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Income tax estimate (TDS)</h3>
      <p className="muted small">Used only to prefill the monthly TDS on payroll. Defaults follow the new tax regime announced for FY 2025-26; check them against the current rules before each financial year. Amounts are yearly, in ₹. 4% cess is added.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>{num('tds_standard_deduction', 'Standard deduction')}{num('tds_rebate_upto', 'No tax if taxable income is up to')}</div>
      <table className="t"><thead><tr><th>Income up to (₹ a year)</th><th>Rate %</th><th /></tr></thead><tbody>{f.tds_slabs.map((x: any, i: number) => <tr key={i}>
        <td><input className="input" inputMode="numeric" disabled={!manage} placeholder="No upper limit" value={x.upto} onChange={(e) => set('tds_slabs', f.tds_slabs.map((y: any, j: number) => j === i ? { ...y, upto: e.target.value.replace(/\D/g, '') } : y))} /></td>
        <td><input className="input" inputMode="decimal" disabled={!manage} value={x.rate} onChange={(e) => set('tds_slabs', f.tds_slabs.map((y: any, j: number) => j === i ? { ...y, rate: e.target.value.replace(/[^\d.]/g, '') } : y))} /></td>
        <td>{manage && f.tds_slabs.length > 1 && <button className="btn sm" onClick={() => set('tds_slabs', f.tds_slabs.filter((_: any, j: number) => j !== i))}>Remove</button>}</td></tr>)}</tbody></table>
      {manage && <button className="btn sm" onClick={() => set('tds_slabs', [...f.tds_slabs, { upto: '', rate: '0' }])}>+ Slab</button>}
    </div>
    {manage && <div><button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} disabled={busy} onClick={() => void save()}>Save settings</button></div>}
    <ExtraSettings s={s} manage={manage} onDone={onDone} />
  </div>;
}
const BANK_LABELS: Record<string, string> = { beneficiary_name: 'Beneficiary name', account_no: 'Account number', ifsc: 'IFSC', amount: 'Amount', narration: 'Narration', employee_code: 'Employee ID', email: 'Email', payment_mode: 'Payment mode' };
function ExtraSettings({ s, manage, onDone }: { s: any; manage: boolean; onDone: () => void }) {
  const [f, setF] = useState<any>({ pt_enabled: !!s.pt_enabled, pt_slabs: (s.pt_slabs ?? []).map((x: any) => ({ upto: x.upto == null ? '' : String(x.upto), amount: String(x.amount) })), pt_february_amount: s.pt_february_amount == null ? '' : String(s.pt_february_amount),
    esi_enabled: !!s.esi_enabled, esi_employee_percent: String(s.esi_employee_percent), esi_employer_percent: String(s.esi_employer_percent), esi_wage_limit: String(s.esi_wage_limit),
    bank_file_columns: s.bank_file_columns, encash_divisor: String(s.encash_divisor), comp_off_expiry_days: String(s.comp_off_expiry_days), ot_enabled: !!s.ot_enabled, ot_multiplier: String(s.ot_multiplier),
    payslip_email: !!s.payslip_email, wa_alerts: Object.fromEntries((s.wa_events ?? []).map((e: any) => [e.event, e.template_id ?? ''])) });
  const { busy, run } = useAction(); const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const num = (k: string, l: string, hint?: string) => <Field label={l} hint={hint}><input className="input" inputMode="decimal" disabled={!manage} value={f[k]} onChange={(e) => set(k, e.target.value.replace(/[^\d.]/g, ''))} /></Field>;
  const tick = (k: string, l: string) => <label className="row gap-s"><input type="checkbox" disabled={!manage} checked={!!f[k]} onChange={(e) => set(k, e.target.checked)} /> {l}</label>;
  const EV: Record<string, string> = { leave_decided: 'Leave approved or rejected', payslip_ready: 'Payslip ready', task_assigned: 'New task' };
  const save = () => run(async () => {
    await api.put('/api/hr/settings/extra', { pt_enabled: f.pt_enabled, pt_slabs: f.pt_slabs.map((x: any) => ({ upto: x.upto === '' ? null : Number(x.upto), amount: Number(x.amount || 0) })), pt_february_amount: f.pt_february_amount === '' ? null : Number(f.pt_february_amount),
      esi_enabled: f.esi_enabled, esi_employee_percent: Number(f.esi_employee_percent), esi_employer_percent: Number(f.esi_employer_percent), esi_wage_limit: Number(f.esi_wage_limit), bank_file_columns: f.bank_file_columns,
      encash_divisor: Number(f.encash_divisor), comp_off_expiry_days: Number(f.comp_off_expiry_days), ot_enabled: f.ot_enabled, ot_multiplier: Number(f.ot_multiplier), payslip_email: f.payslip_email,
      wa_alerts: Object.fromEntries(Object.entries(f.wa_alerts).map(([k, v]) => [k, v || null])) });
    onDone();
  }, 'Saved');
  return <div className="stack">
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Professional tax</h3>{tick('pt_enabled', 'Take professional tax from salaries')}
        <p className="muted small">Enter your state's current slabs (monthly gross, ₹). Rates differ by state and change; nothing is filled in for you.</p>
        <table className="t"><thead><tr><th>Gross up to (₹ a month)</th><th>Tax ₹</th><th /></tr></thead><tbody>{f.pt_slabs.map((x: any, i: number) => <tr key={i}>
          <td><input className="input" inputMode="numeric" disabled={!manage} placeholder="No upper limit" value={x.upto} onChange={(e) => set('pt_slabs', f.pt_slabs.map((y: any, j: number) => j === i ? { ...y, upto: e.target.value.replace(/\D/g, '') } : y))} /></td>
          <td><input className="input" inputMode="decimal" disabled={!manage} value={x.amount} onChange={(e) => set('pt_slabs', f.pt_slabs.map((y: any, j: number) => j === i ? { ...y, amount: e.target.value.replace(/[^\d.]/g, '') } : y))} /></td>
          <td>{manage && <button className="btn sm" onClick={() => set('pt_slabs', f.pt_slabs.filter((_: any, j: number) => j !== i))}>Remove</button>}</td></tr>)}</tbody></table>
        {manage && <button className="btn sm" onClick={() => set('pt_slabs', [...f.pt_slabs, { upto: '', amount: '0' }])}>+ Slab</button>}
        {num('pt_february_amount', 'February amount for the top slab, ₹ (if your state has one)', 'Leave empty if February is the same as other months')}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>ESI</h3>{tick('esi_enabled', 'Take ESI where the gross is within the wage limit')}
        {num('esi_employee_percent', 'Employee share, % of gross')}{num('esi_employer_percent', 'Employer share, % of gross')}{num('esi_wage_limit', 'Wage limit, ₹ a month', 'Check the current limit and rates with ESIC')}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Overtime and comp-off</h3>{tick('ot_enabled', 'Pay approved overtime')}
        {num('ot_multiplier', 'Overtime rate (× the hourly rate)', 'Hourly rate = gross ÷ (working days × shift hours)')}{num('comp_off_expiry_days', 'Comp-off expires after (days)')}
        {num('encash_divisor', 'Leave encashment at exit: basic ÷', 'Earned leave left × (basic ÷ this number). 30 or 26 are common.')}</div>
    </div>
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Bank file columns</h3><p className="muted small">In the order your bank's bulk-upload sheet needs.</p>
        {f.bank_file_columns.map((c: string, i: number) => <div key={c} className="row gap-s" style={{ marginBottom: 4 }}><span style={{ flex: 1 }}>{i + 1}. {BANK_LABELS[c] ?? c}</span>
          {manage && <><button className="btn sm" disabled={i === 0} onClick={() => { const a = [...f.bank_file_columns]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; set('bank_file_columns', a); }}>↑</button>
            <button className="btn sm" disabled={f.bank_file_columns.length < 2} onClick={() => set('bank_file_columns', f.bank_file_columns.filter((x: string) => x !== c))}>Remove</button></>}</div>)}
        {manage && <select className="input" value="" onChange={(e) => e.target.value && set('bank_file_columns', [...f.bank_file_columns, e.target.value])} aria-label="Add column"><option value="">+ Add a column</option>
          {(s.bank_columns ?? []).filter((c: string) => !f.bank_file_columns.includes(c)).map((c: string) => <option key={c} value={c}>{BANK_LABELS[c] ?? c}</option>)}</select>}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Payslips and WhatsApp alerts</h3>{tick('payslip_email', 'E-mail the payslip PDF when a salary is marked paid')}
        <p className="muted small">WhatsApp alerts go only to employees who switched them on themselves (My profile), and only through a Meta-approved template on your connected number. The template must have exactly the variables shown.</p>
        {(s.wa_events ?? []).map((e: any) => <Field key={e.event} label={EV[e.event] ?? e.event} hint={`Variables in order: ${e.values.join(', ')}`}>
          <select className="input" disabled={!manage} value={f.wa_alerts[e.event] ?? ''} onChange={(ev) => set('wa_alerts', { ...f.wa_alerts, [e.event]: ev.target.value })}><option value="">Off</option>
            {(s.wa_templates ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}</select></Field>)}
        {!(s.wa_templates ?? []).length && <p className="muted small">No approved templates on a connected number yet.</p>}</div>
    </div>
    {manage && <div><button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} disabled={busy} onClick={() => void save()}>Save payroll extras and alerts</button></div>}
  </div>;
}
