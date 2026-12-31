import { Fragment, useRef, useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Async, Badge, Empty, Field, Modal, Tabs, useAction, useFetch } from '../../components/ui';
import { fmtDate, fmtDateTime, fmtMoney } from '../../format';
import { HR_RED, HrBand, openHrFile, thisMonth, todayYmd } from './HrSelf';
import { HrAvatar } from './HrShell';

/**
 * Phase 60, HR's screens: Form 16, loans and advances, salary changes, company assets, probation / notice / settlement deadlines,
 * and pulse surveys. 360° feedback is opened from a review (ReviewFeedback), and the careers fields live in Hiring.
 */
const red = { background: HR_RED, borderColor: HR_RED };
const fyNow = () => { const m = thisMonth(); const y = Number(m.slice(0, 4)); const s = Number(m.slice(5)) >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const fyList = () => { const n = Number(fyNow().slice(0, 4)); return [0, 1, 2, 3].map((i) => `${n - i}-${String((n - i + 1) % 100).padStart(2, '0')}`); };
const nextMonth = (m: string) => { const [y, mm] = m.split('-').map(Number); return mm === 12 ? `${y! + 1}-01` : `${y}-${String(mm! + 1).padStart(2, '0')}`; };
const money = (s: string) => s.replace(/[^\d.]/g, '');
const Person = ({ name, sub }: { name: string; sub?: React.ReactNode }) => <div className="hr-person"><HrAvatar name={name} size={28} /><div><b>{name}</b>{sub ? <div className="muted small">{sub}</div> : null}</div></div>;
function useStaff() { return useFetch(() => api.get('/api/hr/field/employees').then((r) => r.data as any[]), []); }
function StaffSelect({ value, onChange, label = 'Employee' }: { value: string; onChange: (v: string) => void; label?: string }) {
  const s = useStaff();
  return <Field label={label}><Async q={s} rows={1}>{(rows) => <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
    <option value="">Choose…</option>{rows.map((p) => <option key={p.user_id} value={p.user_id}>{p.full_name}{p.employee_code ? ` (${p.employee_code})` : ''}</option>)}</select>}</Async></Field>;
}

// ================================================================== 1. Form 16
export function HrForm16() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [fy, setFy] = useState(fyNow()); const [part, setPart] = useState<'A' | 'B' | 'AB'>('A');
  const q = useFetch(() => api.get(`/api/hr/life/form16?fy=${fy}`).then((r) => r.data), [fy]); const { busy, run } = useAction();
  const bulk = useRef<HTMLInputElement>(null); const [log, setLog] = useState<{ name: string; ok: boolean; msg: string }[]>([]); const [one, setOne] = useState<{ user_id: string; full_name: string } | null>(null);
  const sendMany = (files: FileList) => void run(async () => {
    const out: { name: string; ok: boolean; msg: string }[] = [];
    for (const f of Array.from(files)) {
      try { const r = await api.upload2(`/api/hr/life/form16/upload?fy=${fy}&part=${part}&name=${encodeURIComponent(f.name)}`, f); out.push({ name: f.name, ok: true, msg: `${r.full_name}${r.replaced ? ' (replaced)' : ''}` }); }
      catch (e: any) { out.push({ name: f.name, ok: false, msg: e?.message ?? 'Failed' }); }
    }
    setLog(out); q.reload();
  });
  return <>
    <HrBand title="Form 16" sub="Download the Form 16 files from TRACES (Part A) and your payroll / tax software (Part B), then upload them here. Each file goes to the employee's documents and they are told. Files named with the PAN (as TRACES names them) are matched automatically." />
    <div className="row gap-s wrap" style={{ marginBottom: 10 }}>
      <select className="input" style={{ width: 150 }} value={fy} onChange={(e) => setFy(e.target.value)} aria-label="Financial year">{fyList().map((x) => <option key={x} value={x}>FY {x}</option>)}</select>
      {manage && <><select className="input" style={{ width: 170 }} value={part} onChange={(e) => setPart(e.target.value as any)} aria-label="Part"><option value="A">Part A</option><option value="B">Part B</option><option value="AB">Part A and B (one file)</option></select>
        <button className="btn primary" style={red} disabled={busy} onClick={() => bulk.current?.click()}>{busy ? 'Uploading…' : 'Upload PDFs (matched by PAN)'}</button>
        <input ref={bulk} type="file" accept="application/pdf" multiple hidden onChange={(e) => { if (e.target.files?.length) sendMany(e.target.files); e.target.value = ''; }} /></>}
    </div>
    {log.length > 0 && <div className="card card-pad" style={{ marginBottom: 10 }}><b>Upload results</b> <span className="muted small">{log.filter((l) => l.ok).length} of {log.length} matched</span>
      <table className="t"><tbody>{log.map((l, i) => <tr key={i}><td>{l.name}</td><td>{l.ok ? <Badge tone="ok">✓ {l.msg}</Badge> : <span style={{ color: '#b91c1c' }}>{l.msg}</span>}</td></tr>)}</tbody></table>
      <button className="btn sm" onClick={() => setLog([])}>Hide</button></div>}
    <Async q={q}>{(d: any) => {
      const done = d.people.filter((p: any) => p.complete).length;
      return !d.people.length ? <Empty icon="📄" title="No employees for this year" /> : <div className="card card-pad">
        <div className="muted small" style={{ marginBottom: 6 }}>{done} of {d.people.length} have a complete Form 16 for FY {fy}.</div>
        <table className="t"><thead><tr><th>Employee</th><th>PAN</th><th>Part A</th><th>Part B</th><th /></tr></thead><tbody>{d.people.map((p: any) => {
          const f = (k: string) => p.files.find((x: any) => x.part === k); const both = f('AB');
          const cell = (k: 'A' | 'B') => { const x = both ?? f(k); return x ? <button className="btn sm" onClick={() => void openHrFile(x.file_id, x.name)}>✓ {both ? 'A + B' : 'View'}</button> : <span className="muted">—</span>; };
          return <tr key={p.user_id}><td><Person name={p.full_name} sub={p.employee_code} /></td><td>{p.pan ?? <span className="muted small">not on profile</span>}</td><td>{cell('A')}</td><td>{cell('B')}</td>
            <td className="right">{manage && <button className="btn sm" onClick={() => setOne({ user_id: p.user_id, full_name: p.full_name })}>Upload…</button>}</td></tr>;
        })}</tbody></table></div>;
    }}</Async>
    {one && <Form16One fy={fy} who={one} onClose={() => setOne(null)} onDone={q.reload} />}
  </>;
}
function Form16One({ fy, who, onClose, onDone }: { fy: string; who: { user_id: string; full_name: string }; onClose: () => void; onDone: () => void }) {
  const [part, setPart] = useState<'A' | 'B' | 'AB'>('A'); const [file, setFile] = useState<File | null>(null); const { busy, run } = useAction();
  return <Modal title={`Form 16 for ${who.full_name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !file}
    onClick={() => void run(async () => { await api.upload2(`/api/hr/life/form16/upload?fy=${fy}&part=${part}&user_id=${who.user_id}&name=${encodeURIComponent(file!.name)}`, file!); onDone(); onClose(); }, 'Uploaded: they can download it now')}>Upload</button></>}>
    <div className="stack"><Field label="Part"><select className="input" value={part} onChange={(e) => setPart(e.target.value as any)}><option value="A">Part A</option><option value="B">Part B</option><option value="AB">Part A and B (one file)</option></select></Field>
      <Field label="PDF file" hint="Uploading the same part again replaces the old file."><input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field></div>
  </Modal>;
}

// ================================================================== 2. loans and advances
const LOAN_TONE: Record<string, string> = { requested: 'warn', active: 'ok', closed: '', rejected: 'bad' };
export function HrLoans() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [st, setSt] = useState<'requested' | 'active' | 'closed' | 'all'>('requested');
  const q = useFetch(() => api.get(`/api/hr/life/loans?status=${st}`).then((r) => r.data as any[]), [st]);
  const [decide, setDecide] = useState<any>(null); const [prepay, setPrepay] = useState<any>(null); const [plan, setPlan] = useState<any>(null); const [open, setOpen] = useState<string | null>(null);
  return <>
    <HrBand title="Loans & advances" sub="Staff ask from My space; you approve with the date it is paid and the first salary to recover from. Instalments come off each salary automatically, early repayments are recorded here, and whatever is left is recovered in the final settlement." />
    <Tabs value={st} onChange={setSt} tabs={[{ id: 'requested', label: 'Requests' }, { id: 'active', label: 'Running' }, { id: 'closed', label: 'Repaid' }, { id: 'all', label: 'All' }]} />
    <Async q={q}>{(rows) => !rows.length ? <Empty icon="💳" title={st === 'requested' ? 'No requests waiting' : 'Nothing here'}>To give one directly, use Payroll → Claims, advances & exits.</Empty> : <div className="card card-pad"><table className="t">
      <thead><tr><th>Employee</th><th>What</th><th>Amount</th><th>Monthly</th><th>Left</th><th>Status</th><th /></tr></thead><tbody>{rows.map((l) => <Fragment key={l.id}>
        <tr><td><Person name={l.full_name} sub={fmtDate(l.created_at)} /></td><td><b>{l.kind === 'loan' ? 'Loan' : 'Advance'}</b><div className="muted small">{l.purpose ?? l.note ?? '—'}</div></td>
          <td>{fmtMoney(l.amount)}</td><td>{fmtMoney(l.instalment)}{l.instalments ? <div className="muted small">× {l.instalments}</div> : null}</td><td>{fmtMoney(l.outstanding)}</td>
          <td><Badge tone={LOAN_TONE[l.status]}>{l.status === 'requested' ? 'waiting' : l.status}</Badge>{l.status === 'active' && l.schedule[0] ? <div className="muted small">next {l.schedule[0].month}</div> : null}</td>
          <td className="right nowrap">{manage && l.status === 'requested' && <button className="btn sm primary" style={red} onClick={() => setDecide(l)}>Decide</button>}
            {manage && l.status === 'active' && <><button className="btn sm" onClick={() => setPrepay(l)}>Repayment</button> <button className="btn sm" onClick={() => setPlan(l)}>Pause / change</button></>}
            {' '}<button className="btn sm" onClick={() => setOpen(open === l.id ? null : l.id)}>{open === l.id ? 'Hide' : 'Details'}</button></td></tr>
        {open === l.id && <tr><td colSpan={7} style={{ background: '#f8fafc' }}><LoanDetail l={l} /></td></tr>}</Fragment>)}</tbody></table></div>}</Async>
    {decide && <DecideLoan l={decide} onClose={() => setDecide(null)} onDone={q.reload} />}
    {prepay && <Prepay l={prepay} onClose={() => setPrepay(null)} onDone={q.reload} />}
    {plan && <LoanPlan l={plan} onClose={() => setPlan(null)} onDone={q.reload} />}
  </>;
}
export function LoanDetail({ l }: { l: any }) {
  return <div className="row gap-s wrap" style={{ alignItems: 'flex-start' }}>
    <div style={{ minWidth: 240 }}><b className="small">Still to come</b>{l.schedule.length ? <table className="t"><tbody>{l.schedule.slice(0, 12).map((s: any) => <tr key={s.month}><td>{s.month}</td><td className="right">{fmtMoney(s.amount)}</td></tr>)}</tbody></table> : <div className="muted small">Nothing left.</div>}
      {l.schedule.length > 12 && <div className="muted small">… and {l.schedule.length - 12} more month(s)</div>}</div>
    <div style={{ minWidth: 260 }}><b className="small">Repaid so far</b>{l.repayments.length ? <table className="t"><tbody>{l.repayments.map((r: any, i: number) => <tr key={i}><td>{r.kind === 'salary' ? `Salary ${r.month ?? ''}` : r.kind === 'settlement' ? 'Final settlement' : `Paid directly ${r.paid_on ? fmtDate(r.paid_on) : ''}`}{r.reference ? <div className="muted small">{r.reference}</div> : null}</td><td className="right">{fmtMoney(r.amount)}</td></tr>)}</tbody></table> : <div className="muted small">Nothing yet.</div>}</div>
    {l.decision_note && <div className="muted small">Note: {l.decision_note}{l.decided_by_name ? ` — ${l.decided_by_name}` : ''}</div>}
  </div>;
}
function DecideLoan({ l, onClose, onDone }: { l: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ amount: String(l.amount), instalments: String(l.instalments ?? 1), given_on: todayYmd(), start_month: nextMonth(thisMonth()), payment_ref: '', note: '' }); const { busy, run } = useAction();
  const send = (approve: boolean) => void run(async () => { await api.post(`/api/hr/life/loans/${l.id}/decide`, approve ? { approve, amount: Number(f.amount), instalments: Number(f.instalments), given_on: f.given_on, start_month: f.start_month, payment_ref: f.payment_ref || null, note: f.note || null } : { approve, note: f.note }); onDone(); onClose(); }, approve ? 'Approved' : 'Declined');
  const inst = Number(f.amount) && Number(f.instalments) ? Math.ceil(Number(f.amount) / Number(f.instalments)) : 0;
  return <Modal title={`${l.kind === 'loan' ? 'Loan' : 'Advance'} for ${l.full_name}`} onClose={onClose} footer={<><button className="btn" disabled={busy || !f.note.trim()} title={!f.note.trim() ? 'Write a reason to decline' : ''} onClick={() => send(false)}>Decline</button>
    <button className="btn primary" style={red} disabled={busy || !Number(f.amount) || !Number(f.instalments)} onClick={() => send(true)}>Approve</button></>}>
    <div className="stack"><div className="muted small">They asked for {fmtMoney(l.amount)} over {l.instalments ?? 1} month(s): {l.purpose}</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}><Field label="Amount ₹"><input className="input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: money(e.target.value) })} /></Field>
        <Field label="Months" hint={inst ? `${fmtMoney(inst)} a month` : undefined}><input className="input" inputMode="numeric" value={f.instalments} onChange={(e) => setF({ ...f, instalments: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Paid to them on"><input type="date" className="input" value={f.given_on} onChange={(e) => setF({ ...f, given_on: e.target.value })} /></Field>
        <Field label="First salary to recover from"><input type="month" className="input" value={f.start_month} onChange={(e) => setF({ ...f, start_month: e.target.value })} /></Field></div>
      <Field label="Payment reference (optional)"><input className="input" maxLength={80} value={f.payment_ref} onChange={(e) => setF({ ...f, payment_ref: e.target.value })} /></Field>
      <Field label="Note (needed to decline)"><input className="input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field></div>
  </Modal>;
}
function Prepay({ l, onClose, onDone }: { l: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ amount: String(l.outstanding), paid_on: todayYmd(), reference: '' }); const { busy, run } = useAction();
  return <Modal title={`Repayment from ${l.full_name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !Number(f.amount) || f.reference.trim().length < 2}
    onClick={() => void run(async () => { const r = await api.post(`/api/hr/life/loans/${l.id}/prepay`, { ...f, amount: Number(f.amount) }); onDone(); onClose(); return r; }, 'Repayment recorded')}>Record</button></>}>
    <div className="stack"><div className="muted small">{fmtMoney(l.outstanding)} is still to be repaid. Money paid back directly (cash, bank, UPI) shortens the schedule.</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}><Field label="Amount ₹"><input className="input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: money(e.target.value) })} /></Field>
        <Field label="Paid on"><input type="date" className="input" value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} /></Field></div>
      <Field label="Reference"><input className="input" maxLength={80} placeholder="UPI / bank reference, or 'cash'" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field></div>
  </Modal>;
}
function LoanPlan({ l, onClose, onDone }: { l: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ start_month: l.schedule[0]?.month ?? nextMonth(thisMonth()), instalment: String(l.instalment) }); const { busy, run } = useAction();
  return <Modal title={`Recovery plan for ${l.full_name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !Number(f.instalment)}
    onClick={() => void run(async () => { await api.post(`/api/hr/life/loans/${l.id}/plan`, { start_month: f.start_month, instalment: Number(f.instalment) }); onDone(); onClose(); }, 'Saved')}>Save</button></>}>
    <div className="stack"><p className="muted small" style={{ margin: 0 }}>Pick a later month to pause recovery (e.g. a festival month), or change the monthly amount.</p>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}><Field label="Recover from"><input type="month" className="input" min={thisMonth()} value={f.start_month} onChange={(e) => setF({ ...f, start_month: e.target.value })} /></Field>
        <Field label="Each month ₹"><input className="input" inputMode="decimal" value={f.instalment} onChange={(e) => setF({ ...f, instalment: money(e.target.value) })} /></Field></div></div>
  </Modal>;
}

// ================================================================== 3. salary changes
const REV_TONE: Record<string, string> = { pending: 'warn', approved: 'info', applied: 'ok', rejected: 'bad', cancelled: '' };
const REV_LABEL: Record<string, string> = { pending: 'waiting for approval', approved: 'approved, starts on its date', applied: 'in place', rejected: 'not approved', cancelled: 'cancelled' };
export function HrSalaryChanges() {
  const { can, canAny } = useAuth(); const manage = can('hr:manage'); const approver = canAny('hr:payroll_confirm');
  const [st, setSt] = useState<'pending' | 'approved' | 'applied' | 'all'>('pending'); const q = useFetch(() => api.get(`/api/hr/life/revisions?status=${st}`).then((r) => r.data as any[]), [st]);
  const [pick, setPick] = useState<string[]>([]); const [one, setOne] = useState(false); const [cycle, setCycle] = useState(false); const { busy, run } = useAction();
  const decide = (approve: boolean) => { const note = approve ? null : window.prompt('Why not? (the HR team sees this)'); if (!approve && !note) return; void run(async () => { await api.post('/api/hr/life/revisions/decide', { ids: pick, approve, note }); setPick([]); q.reload(); }, approve ? 'Approved' : 'Sent back'); };
  return <>
    <HrBand title="Salary changes" sub="Every increment, promotion or correction is kept as a record. HR proposes, an owner or admin approves, and the new salary starts on the 1st of the month chosen. If salaries from that month were already sent, the difference is added to the next salary as arrears." />
    <div className="row gap-s wrap" style={{ marginBottom: 8 }}>
      {manage && <><button className="btn primary" style={red} onClick={() => setOne(true)}>+ Salary change</button><button className="btn" onClick={() => setCycle(true)}>Increment cycle (same % for a group)</button></>}
      {approver && pick.length > 0 && <><button className="btn primary" style={red} disabled={busy} onClick={() => decide(true)}>Approve {pick.length}</button><button className="btn" disabled={busy} onClick={() => decide(false)}>Send back</button></>}
    </div>
    <Tabs value={st} onChange={(v) => { setSt(v); setPick([]); }} tabs={[{ id: 'pending', label: 'Waiting for approval' }, { id: 'approved', label: 'Approved, not started' }, { id: 'applied', label: 'In place' }, { id: 'all', label: 'All' }]} />
    <Async q={q}>{(rows) => !rows.length ? <Empty icon="📈" title="No salary changes here" /> : <div className="card card-pad" style={{ overflowX: 'auto' }}><table className="t" style={{ minWidth: 900 }}>
      <thead><tr>{approver && st === 'pending' && <th><input type="checkbox" aria-label="Select all" checked={pick.length === rows.length} onChange={(e) => setPick(e.target.checked ? rows.map((r) => r.id) : [])} /></th>}<th>Employee</th><th>From</th><th>Before</th><th>After</th><th>Change</th><th>Status</th><th /></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.id}>
        {approver && st === 'pending' && <td><input type="checkbox" aria-label={`Select ${r.full_name}`} checked={pick.includes(r.id)} onChange={(e) => setPick(e.target.checked ? [...pick, r.id] : pick.filter((x) => x !== r.id))} /></td>}
        <td><Person name={r.full_name} sub={[r.kind, r.cycle_name].filter(Boolean).join(' · ')} /></td><td className="nowrap">{fmtDate(r.effective_from)}</td>
        <td>{fmtMoney(r.old.gross)}<div className="muted small">{r.old.designation ?? ''}</div></td>
        <td><b>{fmtMoney(r.new.gross)}</b><div className="muted small">basic {fmtMoney(r.new.basic)}{r.new.designation ? ` · ${r.new.designation}` : ''}</div></td>
        <td><Badge tone={r.change_pct > 0 ? 'ok' : r.change_pct < 0 ? 'bad' : ''}>{r.change_pct == null ? '—' : `${r.change_pct > 0 ? '+' : ''}${r.change_pct}%`}</Badge></td>
        <td><Badge tone={REV_TONE[r.status]}>{REV_LABEL[r.status]}</Badge>{r.arrears > 0 && <div className="muted small">arrears {fmtMoney(r.arrears)} with {r.arrears_month}</div>}{r.decision_note && <div className="muted small">{r.decision_note}</div>}</td>
        <td className="right nowrap">{manage && r.status === 'applied' && !r.letter_id && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/hr/life/revisions/${r.id}/letter`); q.reload(); }, 'Increment letter issued')}>Issue letter</button>}
          {r.letter_id && <Badge tone="ok">letter issued</Badge>}
          {manage && (r.status === 'pending' || r.status === 'approved') && <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm('Cancel this salary change?')) void run(async () => { await api.post(`/api/hr/life/revisions/${r.id}/cancel`); q.reload(); }, 'Cancelled'); }}>Cancel</button>}</td>
      </tr>)}</tbody></table></div>}</Async>
    {one && <OneRevision onClose={() => setOne(false)} onDone={q.reload} />}{cycle && <RevisionCycle onClose={() => setCycle(false)} onDone={q.reload} />}
  </>;
}
const firstOfNext = () => `${nextMonth(thisMonth())}-01`;
function OneRevision({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [u, setU] = useState(''); const [f, setF] = useState({ effective_from: firstOfNext(), kind: 'increment', basic: '', hra: '', allowances: '', new_designation: '', reason: '' }); const { busy, run } = useAction();
  const cur = useFetch(() => (u ? api.get(`/api/hr/employees/${u}`).then((r) => r.data) : Promise.resolve(null)), [u]);
  const e = (cur.data as any)?.employee; const pay = e?.pay;
  const pre = (k: 'basic' | 'hra' | 'allowances') => (pay && pay[k] != null ? String(pay[k]) : '');
  return <Modal title="Salary change" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !u || f.basic === ''}
    onClick={() => void run(async () => { const r = await api.post('/api/hr/life/revisions', { user_id: u, effective_from: f.effective_from, kind: f.kind, basic: Number(f.basic), hra: Number(f.hra === '' ? pre('hra') || 0 : f.hra), allowances: Number(f.allowances === '' ? pre('allowances') || 0 : f.allowances), new_designation: f.new_designation || null, reason: f.reason || null }); onDone(); onClose(); return r; }, 'Saved')}>Save</button></>}>
    <div className="stack">
      <StaffSelect value={u} onChange={(v) => { setU(v); setF({ ...f, basic: '', hra: '', allowances: '' }); }} />
      {pay && <div className="muted small">Now: basic {fmtMoney(pay.basic)}, HRA {fmtMoney(pay.hra)}, allowances {fmtMoney(pay.allowances)}{e.designation ? ` · ${e.designation}` : ''}. Leave a box empty to keep it as now.</div>}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <Field label="Starts from (1st of a month)"><input type="month" className="input" value={f.effective_from.slice(0, 7)} onChange={(x) => setF({ ...f, effective_from: `${x.target.value}-01` })} /></Field>
        <Field label="Kind"><select className="input" value={f.kind} onChange={(x) => setF({ ...f, kind: x.target.value })}><option value="increment">Increment</option><option value="promotion">Promotion</option><option value="correction">Correction</option><option value="other">Other</option></select></Field>
        <Field label="New basic ₹ / month"><input className="input" inputMode="decimal" placeholder={pre('basic')} value={f.basic} onChange={(x) => setF({ ...f, basic: money(x.target.value) })} /></Field>
        <Field label="New HRA ₹"><input className="input" inputMode="decimal" placeholder={pre('hra')} value={f.hra} onChange={(x) => setF({ ...f, hra: money(x.target.value) })} /></Field>
        <Field label="New allowances ₹"><input className="input" inputMode="decimal" placeholder={pre('allowances')} value={f.allowances} onChange={(x) => setF({ ...f, allowances: money(x.target.value) })} /></Field>
        <Field label="New designation (optional)"><input className="input" maxLength={80} value={f.new_designation} onChange={(x) => setF({ ...f, new_designation: x.target.value })} /></Field></div>
      <Field label="Reason"><input className="input" maxLength={300} value={f.reason} onChange={(x) => setF({ ...f, reason: x.target.value })} /></Field>
      <p className="muted small" style={{ margin: 0 }}>An owner or admin approves it (if you are one, saving approves it). A month already started gets arrears for salaries already sent.</p>
    </div>
  </Modal>;
}
function RevisionCycle({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const staff = useStaff(); const [pick, setPick] = useState<string[]>([]); const [f, setF] = useState({ cycle_name: `Increments ${new Date().getFullYear()}`, percent: '8', effective_from: firstOfNext(), reason: '' });
  const [res, setRes] = useState<any>(null); const { busy, run } = useAction();
  return <Modal wide title="Increment cycle" onClose={onClose} footer={res ? <button className="btn primary" style={red} onClick={onClose}>Done</button> : <><button className="btn" onClick={onClose}>Cancel</button>
    <button className="btn primary" style={red} disabled={busy || !pick.length || f.percent === ''} onClick={() => void run(async () => { const r = await api.post('/api/hr/life/revisions/bulk', { ...f, percent: Number(f.percent), user_ids: pick }); setRes(r.data); onDone(); })}>Create {pick.length} change(s)</button></>}>
    {res ? <div className="stack"><b>{res.created} salary change(s) created{res.status === 'approved' ? ' and approved' : ', waiting for approval'}.</b>
      {res.skipped.length > 0 && <div><span className="muted small">Skipped:</span><ul className="small">{res.skipped.map((s: any, i: number) => <li key={i}>{s.full_name}: {s.reason}</li>)}</ul></div>}</div>
      : <div className="stack">
        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 12 }}><Field label="Name"><input className="input" maxLength={80} value={f.cycle_name} onChange={(e) => setF({ ...f, cycle_name: e.target.value })} /></Field>
          <Field label="Raise %" hint="Applied to basic, HRA and allowances"><input className="input" inputMode="decimal" value={f.percent} onChange={(e) => setF({ ...f, percent: e.target.value.replace(/[^\d.-]/g, '') })} /></Field>
          <Field label="From"><input type="month" className="input" value={f.effective_from.slice(0, 7)} onChange={(e) => setF({ ...f, effective_from: `${e.target.value}-01` })} /></Field></div>
        <Field label="Reason (optional)"><input className="input" maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <Field label={`People (${pick.length})`}><Async q={staff}>{(rows) => <div style={{ maxHeight: 260, overflow: 'auto' }}>
          <label className="row gap-s small"><input type="checkbox" checked={pick.length === rows.length} onChange={(e) => setPick(e.target.checked ? rows.map((r) => r.user_id) : [])} /> <b>Everyone</b></label>
          {rows.map((p) => <label key={p.user_id} className="row gap-s small"><input type="checkbox" checked={pick.includes(p.user_id)} onChange={(e) => setPick(e.target.checked ? [...pick, p.user_id] : pick.filter((x) => x !== p.user_id))} />{p.full_name}<span className="muted">{p.employee_code ?? ''}</span></label>)}</div>}</Async></Field>
      </div>}
  </Modal>;
}

// ================================================================== 4. company assets
const CATS: Record<string, string> = { laptop: 'Laptop', phone: 'Phone', tablet: 'Tablet', sim: 'SIM card', vehicle: 'Vehicle', id_card: 'ID card', robot_kit: 'Robot kit', furniture: 'Furniture', other: 'Other' };
const ASSET_TONE: Record<string, string> = { available: 'ok', issued: 'info', repair: 'warn', lost: 'bad', retired: '' };
export function HrAssets() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [st, setSt] = useState('all'); const [text, setText] = useState('');
  const q = useFetch(() => api.get(`/api/hr/life/assets?status=${st}${text ? `&q=${encodeURIComponent(text)}` : ''}`).then((r) => r.data), [st, text]);
  const [edit, setEdit] = useState<any>(null); const [issue, setIssue] = useState<any>(null); const [hist, setHist] = useState<string | null>(null); const { busy, run } = useAction();
  const status = (a: any, s: string) => { const note = s === 'lost' ? window.prompt('What happened?') : s === 'repair' ? window.prompt('What needs repair? (optional)') ?? '' : ''; if (s === 'lost' && !note) return; void run(async () => { await api.post(`/api/hr/life/assets/${a.id}/status`, { status: s, note: note || null }); q.reload(); }, 'Saved'); };
  return <>
    <HrBand title="Company assets" sub="Laptops, phones, SIMs, ID cards and kits given to staff. The person confirms they received it; when someone leaves, the exit checklist lists what to collect, and the final settlement cannot be approved while anything is still with them." />
    <div className="row gap-s wrap" style={{ marginBottom: 8 }}>
      {manage && <button className="btn primary" style={red} onClick={() => setEdit({})}>+ Add asset</button>}
      <input className="input" style={{ width: 240 }} placeholder="Search number, name, serial, person" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search" />
    </div>
    <Async q={q}>{(d: any) => <>
      <div className="summary-grid" style={{ marginBottom: 10 }}>{['all', 'issued', 'available', 'repair', 'lost', 'retired'].map((s) => <button key={s} className={`drill${st === s ? ' on' : ''}`} onClick={() => setSt(s)}>
        <b>{s === 'all' ? Object.values(d.counts as Record<string, number>).reduce((a, b) => a + b, 0) : d.counts[s] ?? 0}</b><span>{s === 'all' ? 'All assets' : s === 'issued' ? 'With staff' : s[0]!.toUpperCase() + s.slice(1)}</span></button>)}</div>
      {!d.assets.length ? <Empty icon="💻" title="No assets here" /> : <div className="card card-pad" style={{ overflowX: 'auto' }}><table className="t" style={{ minWidth: 860 }}>
        <thead><tr><th>Asset</th><th>Kind</th><th>Serial</th><th>With</th><th>Status</th><th /></tr></thead><tbody>{d.assets.map((a: any) => <tr key={a.id}>
          <td><b>{a.tag}</b> {a.name}{a.cost != null && <div className="muted small">{fmtMoney(a.cost)}{a.purchase_date ? ` · bought ${fmtDate(a.purchase_date)}` : ''}</div>}</td><td>{CATS[a.category]}</td><td className="small">{a.serial_no ?? '—'}</td>
          <td>{a.assigned_name ? <><Person name={a.assigned_name} sub={a.issued_on ? `since ${fmtDate(a.issued_on)}` : undefined} />{a.status === 'issued' && (a.acknowledged_at ? <Badge tone="ok">received ✓</Badge> : <Badge tone="warn">not confirmed yet</Badge>)}</> : <span className="muted">—</span>}</td>
          <td><Badge tone={ASSET_TONE[a.status]}>{a.status}</Badge></td>
          <td className="right nowrap">{manage && a.status === 'available' && <button className="btn sm primary" style={red} onClick={() => setIssue(a)}>Issue</button>}
            {manage && a.status === 'issued' && <><button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/hr/life/assets/${a.id}/return`, { condition: 'good' }); q.reload(); }, 'Returned')}>Returned</button>
              <button className="btn sm" disabled={busy} onClick={() => { const n = window.prompt('Returned damaged: what is wrong?'); if (n) void run(async () => { await api.post(`/api/hr/life/assets/${a.id}/return`, { condition: 'damaged', note: n }); q.reload(); }, 'Returned for repair'); }}>Damaged</button>
              <button className="btn sm" disabled={busy} onClick={() => status(a, 'lost')}>Lost</button></>}
            {manage && a.status === 'available' && <> <button className="btn sm" disabled={busy} onClick={() => status(a, 'repair')}>Repair</button> <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm('Retire this asset?')) status(a, 'retired'); }}>Retire</button></>}
            {manage && (a.status === 'repair' || a.status === 'lost') && <> <button className="btn sm" disabled={busy} onClick={() => status(a, 'available')}>{a.status === 'lost' ? 'Found' : 'Repaired'}</button></>}
            {' '}<button className="btn sm" onClick={() => setHist(a.id)}>History</button>{manage && <> <button className="btn sm" onClick={() => setEdit(a)}>Edit</button></>}</td>
        </tr>)}</tbody></table></div>}</>}</Async>
    {edit && <AssetForm a={edit} onClose={() => setEdit(null)} onDone={q.reload} />}{issue && <IssueAsset a={issue} onClose={() => setIssue(null)} onDone={q.reload} />}{hist && <AssetHistory id={hist} onClose={() => setHist(null)} />}
  </>;
}
function AssetForm({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ tag: a.tag ?? '', name: a.name ?? '', category: a.category ?? 'laptop', serial_no: a.serial_no ?? '', purchase_date: a.purchase_date ?? '', cost: a.cost != null ? String(a.cost) : '', notes: a.notes ?? '' }); const { busy, run } = useAction();
  return <Modal title={a.id ? `Edit ${a.tag}` : 'Add an asset'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !f.tag.trim() || f.name.trim().length < 2}
    onClick={() => void run(async () => { const body = { ...f, serial_no: f.serial_no || null, purchase_date: f.purchase_date || null, cost: f.cost === '' ? null : Number(f.cost), notes: f.notes || null }; if (a.id) await api.put(`/api/hr/life/assets/${a.id}`, body); else await api.post('/api/hr/life/assets', body); onDone(); onClose(); }, 'Saved')}>Save</button></>}>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <Field label="Asset number" hint="As written on the sticker, e.g. LAP-001"><input className="input" maxLength={40} value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })} /></Field>
      <Field label="Kind"><select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label="Name / model"><input className="input" maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Serial / IMEI"><input className="input" maxLength={80} value={f.serial_no} onChange={(e) => setF({ ...f, serial_no: e.target.value })} /></Field>
      <Field label="Bought on"><input type="date" className="input" value={f.purchase_date} onChange={(e) => setF({ ...f, purchase_date: e.target.value })} /></Field>
      <Field label="Cost ₹"><input className="input" inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: money(e.target.value) })} /></Field>
      <Field label="Notes"><input className="input" maxLength={500} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field></div>
  </Modal>;
}
function IssueAsset({ a, onClose, onDone }: { a: any; onClose: () => void; onDone: () => void }) {
  const [u, setU] = useState(''); const [on, setOn] = useState(todayYmd()); const [note, setNote] = useState(''); const { busy, run } = useAction();
  return <Modal title={`Issue ${a.tag} ${a.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !u}
    onClick={() => void run(async () => { await api.post(`/api/hr/life/assets/${a.id}/issue`, { user_id: u, issued_on: on, note: note || null }); onDone(); onClose(); }, 'Issued: they are asked to confirm')}>Issue</button></>}>
    <div className="stack"><StaffSelect value={u} onChange={setU} label="Give to" /><Field label="On"><input type="date" className="input" value={on} onChange={(e) => setOn(e.target.value)} /></Field>
      <Field label="Condition / note (optional)"><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field></div>
  </Modal>;
}
function AssetHistory({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/hr/life/assets/${id}/history`).then((r) => r.data), [id]);
  return <Modal title="Asset history" onClose={onClose}><Async q={q}>{(d: any) => <div className="stack"><b>{d.asset.tag} {d.asset.name}</b>
    <table className="t"><tbody>{d.events.map((e: any, i: number) => <tr key={i}><td className="nowrap small">{fmtDateTime(e.created_at)}</td><td><b>{e.kind}</b>{e.person ? ` · ${e.person}` : ''}{e.note ? <div className="muted small">{e.note}</div> : null}</td><td className="muted small">{e.by_name ?? ''}</td></tr>)}</tbody></table></div>}</Async></Modal>;
}

// ================================================================== 6. probation, notice and settlement deadlines
export function HrLifecycle() {
  const { can, canAny } = useAuth(); const manage = can('hr:manage'); const owner = canAny('hr:payroll_confirm');
  const q = useFetch(() => api.get('/api/hr/life/lifecycle').then((r) => r.data), []); const s = useFetch(() => api.get('/api/hr/life/settings').then((r) => r.data), []);
  const [tab, setTab] = useState<'probation' | 'notice' | 'settle' | 'rules'>('probation'); const [prob, setProb] = useState<any>(null); const [res, setRes] = useState<any>(null); const { busy, run } = useAction();
  return <>
    <HrBand title="Probation, notice & exits" sub="Probations coming to an end, people serving their notice period, and final settlements with the date they must be paid by. Reminders go to HR and the manager once each." />
    <Async q={q}>{(d: any) => <>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'probation', label: 'Probation', badge: d.probation.filter((p: any) => p.due).length || undefined }, { id: 'notice', label: 'Serving notice', badge: d.notice.length || undefined },
        { id: 'settle', label: 'Final settlements', badge: d.settlements.filter((x: any) => x.overdue).length || undefined }, { id: 'rules', label: 'Rules' }]} />
      {tab === 'probation' && (!d.probation.length ? <Empty icon="🌱" title="Nobody is on probation">New joiners get a probation end from the rules tab. Older profiles have none until you set one.</Empty> : <div className="card card-pad"><table className="t">
        <thead><tr><th>Employee</th><th>Joined</th><th>Probation ends</th><th>Manager</th><th /></tr></thead><tbody>{d.probation.map((p: any) => <tr key={p.user_id}>
          <td><Person name={p.full_name} sub={p.designation} /></td><td>{fmtDate(p.join_date)}</td><td>{fmtDate(p.probation_end)} <Badge tone={p.days_left < 0 ? 'bad' : p.due ? 'warn' : ''}>{p.days_left < 0 ? `${-p.days_left} day(s) ago` : p.days_left === 0 ? 'today' : `in ${p.days_left} day(s)`}</Badge></td>
          <td>{p.manager_name ?? '—'}</td><td className="right nowrap">{manage && <><button className="btn sm primary" style={red} onClick={() => setProb({ ...p, action: 'confirm' })}>Confirm</button> <button className="btn sm" onClick={() => setProb({ ...p, action: 'extend' })}>Extend</button></>}</td></tr>)}</tbody></table></div>)}
      {tab === 'notice' && (!d.notice.length ? <Empty icon="📤" title="Nobody is serving notice">Staff resign from My space → Exit; HR can also record a resignation from here.</Empty> : <div className="card card-pad"><table className="t">
        <thead><tr><th>Employee</th><th>Resigned</th><th>Last working day</th><th>Notice</th><th>Assets</th><th /></tr></thead><tbody>{d.notice.map((n: any) => <tr key={n.user_id}>
          <td><Person name={n.full_name} sub={n.reason} /></td><td>{fmtDate(n.resigned_on)}<div><Badge tone={n.resign_status === 'accepted' ? 'ok' : 'warn'}>{n.resign_status === 'accepted' ? 'accepted' : 'waiting for HR'}</Badge></div></td>
          <td>{fmtDate(n.last_day)} {n.days_left != null && <Badge tone={n.days_left <= 3 ? 'warn' : ''}>{n.days_left < 0 ? 'passed' : `in ${n.days_left} day(s)`}</Badge>}</td>
          <td>{n.notice_days} day(s){n.notice_waived && <div><Badge>waived</Badge></div>}</td><td>{n.assets_held ? <Badge tone="warn">{n.assets_held} to collect</Badge> : '—'}</td>
          <td className="right nowrap">{manage && <button className="btn sm primary" style={red} onClick={() => setRes(n)}>{n.resign_status === 'accepted' ? 'Change' : 'Accept'}</button>}
            {manage && <> <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm(`Withdraw ${n.full_name}'s resignation?`)) void run(async () => { await api.post(`/api/hr/life/employees/${n.user_id}/resignation`, { action: 'withdraw' }); q.reload(); }, 'Withdrawn'); }}>Withdraw</button></>}</td></tr>)}</tbody></table></div>)}
      {tab === 'settle' && (!d.settlements.length ? <Empty icon="✅" title="No final settlements pending" /> : <div className="card card-pad"><p className="muted small" style={{ marginTop: 0 }}>The final settlement is due within {d.settings.settle_within_days} working day(s) of the last working day (Sundays and holidays are skipped). Check the rule that applies to you with your accountant.</p>
        <table className="t"><thead><tr><th>Employee</th><th>Last day</th><th>Pay by</th><th>Settlement</th><th>Assets</th><th /></tr></thead><tbody>{d.settlements.map((x: any) => <tr key={x.user_id}>
          <td><Person name={x.full_name} /></td><td>{fmtDate(x.exit_date)}</td><td><b>{fmtDate(x.settle_by)}</b> <Badge tone={x.overdue ? 'bad' : x.days_left <= 1 ? 'warn' : ''}>{x.overdue ? 'overdue' : x.days_left === 0 ? 'today' : `in ${x.days_left} day(s)`}</Badge></td>
          <td>{x.status === 'not_started' ? <span className="muted">not started</span> : <><Badge tone={x.status === 'approved' ? 'info' : ''}>{x.status}</Badge> {x.net != null && fmtMoney(x.net)}</>}</td>
          <td>{x.assets_held ? <Badge tone="warn">{x.assets_held} to collect</Badge> : '—'}</td><td className="right"><a className="btn sm" href="/hrms/money">Open settlements</a></td></tr>)}</tbody></table></div>)}
      {tab === 'rules' && <Async q={s}>{(r: any) => <LifeRules r={r} canSet={manage} owner={owner} onDone={() => { s.reload(); q.reload(); }} />}</Async>}
    </>}</Async>
    {prob && <ProbationModal p={prob} onClose={() => setProb(null)} onDone={q.reload} />}{res && <ResignationModal n={res} onClose={() => setRes(null)} onDone={q.reload} />}
  </>;
}
function ProbationModal({ p, onClose, onDone }: { p: any; onClose: () => void; onDone: () => void }) {
  const confirm = p.action === 'confirm'; const [on, setOn] = useState(confirm ? todayYmd() : p.probation_end); const [reason, setReason] = useState(''); const [letter, setLetter] = useState(true); const { busy, run } = useAction();
  return <Modal title={`${confirm ? 'Confirm' : 'Extend'} ${p.full_name}'s probation`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || (!confirm && !reason.trim())}
    onClick={() => void run(async () => { const r = await api.post(`/api/hr/life/employees/${p.user_id}/probation`, confirm ? { action: 'confirm', confirmed_on: on, letter } : { action: 'extend', probation_end: on, reason }); onDone(); onClose(); if (r.data.note) window.alert(r.data.note); }, confirm ? 'Confirmed' : 'Extended')}>{confirm ? 'Confirm' : 'Extend'}</button></>}>
    <div className="stack"><Field label={confirm ? 'Confirmed from' : 'New probation end'}><input type="date" className="input" value={on} onChange={(e) => setOn(e.target.value)} /></Field>
      {confirm ? <label className="row gap-s"><input type="checkbox" checked={letter} onChange={(e) => setLetter(e.target.checked)} /> Issue the confirmation letter (from Letters → Templates)</label>
        : <Field label="Reason"><input className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}</div>
  </Modal>;
}
function ResignationModal({ n, onClose, onDone }: { n: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ last_day: n.last_day ?? '', waive_notice: !!n.notice_waived }); const { busy, run } = useAction();
  return <Modal title={`${n.full_name}'s resignation`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !f.last_day}
    onClick={() => void run(async () => { await api.post(`/api/hr/life/employees/${n.user_id}/resignation`, { action: 'accept', last_day: f.last_day, waive_notice: f.waive_notice }); onDone(); onClose(); }, 'Saved: they are told their last day')}>Accept</button></>}>
    <div className="stack"><div className="muted small">Resigned on {fmtDate(n.resigned_on)}. Notice period: {n.notice_days} day(s).{n.reason ? ` Reason: ${n.reason}` : ''}</div>
      <Field label="Last working day"><input type="date" className="input" value={f.last_day} onChange={(e) => setF({ ...f, last_day: e.target.value })} /></Field>
      <label className="row gap-s"><input type="checkbox" checked={f.waive_notice} onChange={(e) => setF({ ...f, waive_notice: e.target.checked })} /> Waive the notice not served (no recovery in the settlement)</label>
      <p className="muted small" style={{ margin: 0 }}>On the last day, mark the exit on their profile. If they leave before the notice ends and it is not waived, the settlement suggests a recovery for the days not served.</p></div>
  </Modal>;
}
function LifeRules({ r, canSet, owner, onDone }: { r: any; canSet: boolean; owner: boolean; onDone: () => void }) {
  const [f, setF] = useState({ probation_months: String(r.probation_months), notice_days: String(r.notice_days), probation_notice_days: String(r.probation_notice_days), settle_within_days: String(r.settle_within_days), offer_approval: !!r.offer_approval }); const { busy, run } = useAction();
  const num = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value.replace(/\D/g, '') });
  return <div className="card card-pad stack" style={{ maxWidth: 640 }}>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <Field label="Probation for new joiners (months)" hint="0 = no probation"><input className="input" inputMode="numeric" disabled={!canSet} value={f.probation_months} onChange={num('probation_months')} /></Field>
      <Field label="Notice period (days)"><input className="input" inputMode="numeric" disabled={!canSet} value={f.notice_days} onChange={num('notice_days')} /></Field>
      <Field label="Notice period during probation (days)"><input className="input" inputMode="numeric" disabled={!canSet} value={f.probation_notice_days} onChange={num('probation_notice_days')} /></Field>
      <Field label="Pay the final settlement within (working days)" hint="Check the rule that applies to you"><input className="input" inputMode="numeric" disabled={!canSet} value={f.settle_within_days} onChange={num('settle_within_days')} /></Field></div>
    <label className="row gap-s"><input type="checkbox" disabled={!owner} checked={f.offer_approval} onChange={(e) => setF({ ...f, offer_approval: e.target.checked })} /> Offers need an owner or admin to approve them before the offer letter goes out{!owner && <span className="muted small"> (only an owner or admin can change this)</span>}</label>
    {canSet && <div><button className="btn primary" style={red} disabled={busy} onClick={() => void run(async () => { await api.put('/api/hr/life/settings', { probation_months: Number(f.probation_months), notice_days: Number(f.notice_days), probation_notice_days: Number(f.probation_notice_days), settle_within_days: Number(f.settle_within_days || 1), offer_approval: f.offer_approval }); onDone(); }, 'Saved')}>Save rules</button></div>}
  </div>;
}

// ================================================================== 5. pulse surveys and 360° feedback
export function HrPulse() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/talent/pulse').then((r) => r.data as any[]), []);
  const [every, setEvery] = useState('14'); const [title, setTitle] = useState('Team pulse'); const [trend, setTrend] = useState<string | null>(null); const { busy, run } = useAction();
  return <>
    <HrBand title="Pulse surveys" sub="A short anonymous check-in (eNPS, workload, support, one open question) that opens a new round on its own every week, fortnight or month. Each round's figures appear once 3 people answer, so nobody can be singled out." />
    {manage && <div className="card card-pad row gap-s wrap" style={{ marginBottom: 10, alignItems: 'flex-end' }}>
      <Field label="Name"><input className="input" maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field label="New round every"><select className="input" value={every} onChange={(e) => setEvery(e.target.value)}><option value="7">week</option><option value="14">2 weeks</option><option value="30">month</option></select></Field>
      <button className="btn primary" style={red} disabled={busy || title.trim().length < 3} onClick={() => void run(async () => { await api.post('/api/hr/talent/pulse', { title, repeat_days: Number(every) }); q.reload(); }, 'Started: staff are told')}>Start pulse</button></div>}
    <Async q={q}>{(rows) => !rows.length ? <Empty icon="💓" title="No pulse running" /> : <div className="card card-pad"><table className="t"><thead><tr><th>Pulse</th><th>Round</th><th>Answers</th><th>Every</th><th /></tr></thead><tbody>{rows.map((s) => <tr key={s.series_id}>
      <td><b>{s.title}</b><div className="muted small">{s.rounds} round(s)</div></td><td>#{s.current.round_no} <Badge tone={s.current.status === 'open' ? 'ok' : ''}>{s.current.status}</Badge>{s.current.closes_on && <div className="muted small">closes {fmtDate(s.current.closes_on)}</div>}</td>
      <td>{s.current.answers}</td><td>{s.running ? `${s.repeat_days} days` : <span className="muted">stopped</span>}</td>
      <td className="right nowrap"><button className="btn sm" onClick={() => setTrend(s.series_id)}>Trend</button>{manage && s.running && <> <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm('Stop opening new rounds?')) void run(async () => { await api.post(`/api/hr/talent/pulse/${s.series_id}/stop`); q.reload(); }, 'Stopped'); }}>Stop</button></>}</td></tr>)}</tbody></table></div>}</Async>
    {trend && <PulseTrend id={trend} onClose={() => setTrend(null)} />}
  </>;
}
function PulseTrend({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/hr/talent/pulse/${id}/trend`).then((r) => r.data), [id]);
  return <Modal wide title="Pulse trend" onClose={onClose}><Async q={q}>{(d: any) => <div style={{ overflowX: 'auto' }}><table className="t">
    <thead><tr><th>Round</th><th>Answers</th>{d.questions.map((x: any) => <th key={x.key} title={x.text}>{x.type === 'enps' ? 'eNPS' : x.text.length > 28 ? `${x.text.slice(0, 28)}…` : x.text}</th>)}</tr></thead>
    <tbody>{d.rounds.map((r: any) => <tr key={r.id}><td>#{r.round_no} <span className="muted small">{fmtDate(r.opened)}</span></td><td>{r.answers}</td>
      {d.questions.map((x: any) => <td key={x.key}>{r.hidden ? <span className="muted small">under {d.min}</span> : r.scores[x.key] == null ? '—' : x.type === 'enps' ? <Badge tone={r.scores[x.key] > 0 ? 'ok' : r.scores[x.key] < 0 ? 'bad' : ''}>{r.scores[x.key]}</Badge> : `${r.scores[x.key]} / 5`}</td>)}</tr>)}</tbody></table>
    <p className="muted small">eNPS runs from −100 to +100: the share who would recommend working here (9–10) minus those who would not (0–6). Text answers are in Surveys → Results for each round.</p></div>}</Async></Modal>;
}
/** 360° feedback for one review: ask people, see who answered; the reviewer and HR see names, the employee only a summary. */
const flatten = (nodes: any[]): any[] => nodes.flatMap((n) => [n, ...flatten(n.reports ?? [])]);
export function ReviewFeedback({ review, self, onClose }: { review: { id: string; full_name: string; user_id: string }; self?: boolean; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/hr/talent/reviews/${review.id}/feedback`).then((r) => r.data), [review.id]);
  const staff = useFetch(() => api.get('/api/hr/people/org-chart').then((r) => flatten(r.data.roots).sort((a, b) => a.full_name.localeCompare(b.full_name))), []);
  const [pick, setPick] = useState<string[]>([]); const [rel, setRel] = useState('peer'); const { busy, run } = useAction();
  return <Modal wide title={`360° feedback about ${review.full_name}`} onClose={onClose}><Async q={q}>{(d: any) => <div className="stack">
    <div className="row gap-s wrap"><span><b>{d.asked}</b> asked</span><span><b>{d.answered}</b> answered</span>{d.declined > 0 && <span className="muted">{d.declined} declined</span>}{d.average != null && <span>Average <b>{d.average} / 5</b></span>}</div>
    {self && !d.givers && (d.hidden ? <p className="muted small" style={{ margin: 0 }}>What people said appears once at least {d.min} have answered. See it under My space → Feedback.</p> : <p className="muted small" style={{ margin: 0 }}>See what people said under My space → Feedback.</p>)}
    {d.givers?.length > 0 && <table className="t"><thead><tr><th>From</th><th>As</th><th>Rating</th><th>Does well</th><th>Could improve</th><th /></tr></thead><tbody>{d.givers.map((g: any) => <tr key={g.id}>
      <td>{g.giver_name}</td><td>{g.relation}</td><td>{g.status === 'submitted' ? `${g.rating} / 5` : <Badge tone={g.status === 'declined' ? '' : 'warn'}>{g.status}</Badge>}</td><td className="small">{g.strengths ?? ''}</td><td className="small">{g.improve ?? ''}</td>
      <td className="right">{g.status === 'requested' && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.del(`/api/hr/talent/feedback/${g.id}`); q.reload(); }, 'Removed')}>Remove</button>}</td></tr>)}</tbody></table>}
    {!self && <p className="muted small" style={{ margin: 0 }}>{review.full_name} sees only the average and the comments, without names, once at least {d.min} people have answered.</p>}
    <div className="card card-pad stack"><b>Ask more people</b>
      {self ? <span className="muted small">You can ask your peers; HR or your reviewer can add others.</span> : <div className="row gap-s wrap"><select className="input" style={{ width: 170 }} value={rel} onChange={(e) => setRel(e.target.value)} aria-label="As"><option value="peer">Peer</option><option value="report">Reports to them</option><option value="manager">Manager</option><option value="other">Other</option></select></div>}
      <Async q={staff}>{(rows) => <div style={{ maxHeight: 200, overflow: 'auto' }}>{rows.filter((p) => p.user_id !== review.user_id).map((p) => <label key={p.user_id} className="row gap-s small"><input type="checkbox" checked={pick.includes(p.user_id)} onChange={(e) => setPick(e.target.checked ? [...pick, p.user_id] : pick.filter((x) => x !== p.user_id))} />{p.full_name}</label>)}</div>}</Async>
      <div><button className="btn primary" style={red} disabled={busy || !pick.length} onClick={() => void run(async () => { await api.post(`/api/hr/talent/reviews/${review.id}/feedback`, { giver_ids: pick, relation: rel }); setPick([]); q.reload(); }, 'Asked: they are told')}>Ask {pick.length || ''}</button></div></div>
  </div>}</Async></Modal>;
}
