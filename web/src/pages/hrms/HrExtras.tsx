import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Async, Badge, Empty, Field, Modal, StatusBadge, Tabs, useAction, useFetch, useToast } from '../../components/ui';
import { ReviewOkrs, SettlementLetters, decidedMsg } from './Hr61';
import { fmtDate, fmtDateTime, fmtMoney } from '../../format';
import { FilePick, HR_RED, HrBand, openHrFile, thisMonth, todayYmd } from './HrSelf';
import { downloadSampleCsv } from '../../sampleCsv';
import { ReviewFeedback } from './HrLife';

/** Phase 57: HRMS SJ extras: money (claims, advances, settlement), places, letters, onboarding, reviews, training, hiring, org chart, helpdesk. */
const red = { background: HR_RED, borderColor: HR_RED };
const grid = (min = 280) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: 16 }) as const;
const useEmployees = (enabled = true) => useFetch(() => enabled ? api.get('/api/hr/employees').then((r) => r.data as any[]) : Promise.resolve([] as any[]), [enabled]);
const CLAIM_CAT: Record<string, string> = { travel: 'Travel', kits: 'Kits / materials', food: 'Food', phone: 'Phone / internet', stationery: 'Stationery', fuel: 'Fuel bill', toll: 'Toll / parking', other: 'Other' };
const OWNER: Record<string, string> = { hr: 'HR', employee: 'Employee', manager: 'Manager' };
const Stars = ({ n }: { n: number | null | undefined }) => n ? <span title={`${n} of 5`} style={{ color: '#f59e0b' }}>{'★'.repeat(n)}<span style={{ color: '#cbd5e1' }}>{'★'.repeat(5 - n)}</span></span> : <span className="muted">—</span>;

// ================================================================== employee page tabs
export function EmployeePay({ emp, onChanged }: { emp: any; onChanged: () => void }) {
  const { can } = useAuth(); const manage = can('hr:manage'); const confirm = can('hr:payroll_confirm');
  const bank = useFetch(() => api.get(`/api/hr/money/bank/${emp.user_id}`).then((r) => r.data), [emp.user_id]);
  const adv = useFetch(() => api.get(`/api/hr/money/advances?user_id=${emp.user_id}`).then((r) => r.data), [emp.user_id]);
  const set = useFetch(() => api.get(`/api/hr/money/settlements/${emp.user_id}`).then((r) => r.data), [emp.user_id]);
  const [give, setGive] = useState(false); const { busy, run } = useAction();
  return <div className="stack">
    <div style={grid()}>
      <Async q={bank}>{(b: any) => <BankCard userId={emp.user_id} b={b} manage={manage} onDone={bank.reload} />}</Async>
      <div className="card card-pad"><div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>Advances and loans</h3>{manage && emp.status !== 'exited' && <button className="btn sm" onClick={() => setGive(true)}>Give an advance</button>}</div>
        <Async q={adv}>{(rows: any[]) => <AdvanceTable rows={rows} manage={manage} onDone={adv.reload} />}</Async></div>
    </div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Full and final settlement</h3>
      {!emp.exit_date ? <p className="muted">Mark the person as leaving (button at the top) to work out the settlement. An exit checklist starts at the same time.</p>
        : <Async q={set}>{(x: any) => <Settlement x={x} emp={emp} manage={manage} confirm={confirm} busy={busy} run={run} onDone={() => { set.reload(); adv.reload(); onChanged(); }} />}</Async>}
    </div>
    {give && <GiveAdvance userId={emp.user_id} onClose={() => setGive(false)} onDone={adv.reload} />}
  </div>;
}
function BankCard({ userId, b, manage, onDone }: { userId: string; b: any; manage: boolean; onDone: () => void }) {
  const [f, setF] = useState({ bank_account_name: b.bank_account_name ?? '', bank_account_no: b.bank_account_no ?? '', bank_ifsc: b.bank_ifsc ?? '', device_user_id: b.device_user_id ?? '' }); const { busy, run } = useAction();
  return <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Bank and attendance machine</h3>
    <Field label="Name on the bank account"><input className="input" disabled={!manage} maxLength={120} value={f.bank_account_name} onChange={(e) => setF({ ...f, bank_account_name: e.target.value })} /></Field>
    <div className="row gap-s"><Field label="Account number"><input className="input" disabled={!manage} inputMode="numeric" maxLength={20} value={f.bank_account_no} onChange={(e) => setF({ ...f, bank_account_no: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="IFSC"><input className="input" disabled={!manage} maxLength={11} value={f.bank_ifsc} onChange={(e) => setF({ ...f, bank_ifsc: e.target.value.toUpperCase() })} /></Field></div>
    <Field label="Number on the attendance machine" hint="The user ID the machine knows this person by. Leave empty to match by employee ID."><input className="input" disabled={!manage} maxLength={40} value={f.device_user_id} onChange={(e) => setF({ ...f, device_user_id: e.target.value })} /></Field>
    {manage && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.put(`/api/hr/money/bank/${userId}`, f).then(onDone), 'Saved. The employee is told when the bank account changes.')}>Save</button>}
  </div>;
}
function AdvanceTable({ rows, manage, onDone, showName }: { rows: any[]; manage: boolean; onDone: () => void; showName?: boolean }) {
  const { busy, run } = useAction();
  if (!rows.length) return <p className="muted">None.</p>;
  return <table className="t"><thead><tr>{showName && <th>Employee</th>}<th>Given</th><th className="right">Amount</th><th className="right">Recovered</th><th className="right">Each month</th><th>From</th><th>Status</th><th /></tr></thead><tbody>
    {rows.map((a: any) => <tr key={a.id}>{showName && <td>{a.full_name}</td>}<td>{fmtDate(a.given_on)}{a.payment_ref && <div className="muted small">{a.payment_ref}</div>}</td><td className="right">{fmtMoney(a.amount)}</td><td className="right">{fmtMoney(a.recovered)}</td>
      <td className="right">{fmtMoney(a.instalment)}</td><td>{a.start_month}</td><td><StatusBadge s={a.status} /></td>
      <td className="right">{manage && a.status === 'active' && <button className="btn sm" disabled={busy} onClick={() => { const v = window.prompt('New monthly instalment, ₹', String(a.instalment)); if (v && Number(v) > 0) void run(() => api.patch(`/api/hr/money/advances/${a.id}`, { instalment: Number(v) }).then(onDone), 'Saved'); }}>Change instalment</button>}</td></tr>)}
  </tbody></table>;
}
function GiveAdvance({ userId, onClose, onDone, emps }: { userId?: string; onClose: () => void; onDone: () => void; emps?: any[] }) {
  const [f, setF] = useState({ user_id: userId ?? '', amount: '', instalments: '3', given_on: todayYmd(), start_month: thisMonth(), payment_ref: '', note: '' }); const { busy, run } = useAction();
  const each = Number(f.amount) && Number(f.instalments) ? Math.ceil(Number(f.amount) / Number(f.instalments)) : 0;
  return <Modal title="Give an advance or loan" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.user_id || !Number(f.amount)} onClick={() => void run(async () => { await api.post('/api/hr/money/advances', { ...f, amount: Number(f.amount), instalments: Number(f.instalments), payment_ref: f.payment_ref || null, note: f.note || null }); onDone(); onClose(); }, 'Saved')}>Save</button></>}>
    <div className="stack">
      {emps && <Field label="Employee"><select className="input" value={f.user_id} onChange={(e) => setF({ ...f, user_id: e.target.value })}><option value="">Choose…</option>{emps.map((e) => <option key={e.user_id} value={e.user_id}>{e.full_name}</option>)}</select></Field>}
      <div className="row gap-s"><Field label="Amount, ₹"><input className="input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
        <Field label="Recover over (months)"><input className="input" type="number" min={1} max={60} value={f.instalments} onChange={(e) => setF({ ...f, instalments: e.target.value })} /></Field></div>
      <div className="row gap-s"><Field label="Given on"><input className="input" type="date" value={f.given_on} onChange={(e) => setF({ ...f, given_on: e.target.value })} /></Field>
        <Field label="First recovery from salary of"><input className="input" type="month" value={f.start_month} onChange={(e) => setF({ ...f, start_month: e.target.value })} /></Field></div>
      <Field label="Payment reference (how it was given)"><input className="input" maxLength={80} value={f.payment_ref} onChange={(e) => setF({ ...f, payment_ref: e.target.value })} /></Field>
      <p className="muted small" style={{ margin: 0 }}>{each ? `${fmtMoney(each)} is taken from each salary until it is repaid. You can lower one month's instalment on the payroll draft.` : ''}</p>
    </div>
  </Modal>;
}
function Settlement({ x, emp, manage, confirm, busy, run, onDone }: { x: any; emp: any; manage: boolean; confirm: boolean; busy: boolean; run: any; onDone: () => void }) {
  const [f, setF] = useState({ other_add: String(x?.other_add ?? 0), notice_recovery: String(x?.notice_recovery ?? 0), other_deduct: String(x?.other_deduct ?? 0), note: x?.note ?? '' });
  const [ref, setRef] = useState(''); const [note, setNote] = useState<string | null>(null);
  useEffect(() => setF({ other_add: String(x?.other_add ?? 0), notice_recovery: String(x?.notice_recovery ?? 0), other_deduct: String(x?.other_deduct ?? 0), note: x?.note ?? '' }), [x]);
  const compute = () => run(async () => { const r = await api.post(`/api/hr/money/settlements/${emp.user_id}/compute`); setNote(r.data.note ?? null); onDone(); }, 'Worked out from the records');
  if (!x) return <div className="stack"><p className="muted">Last working day {fmtDate(emp.exit_date)}. Work out the settlement from attendance, leave, claims and advances.</p>{manage && <div><button className="btn primary" style={red} disabled={busy} onClick={() => void compute()}>Work out the settlement</button></div>}</div>;
  const n = (k: keyof typeof f, l: string) => <Field label={l}><input className="input" disabled={!manage || x.status !== 'draft'} inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></Field>;
  return <div className="stack">
    {note && <div className="card card-pad small" style={{ background: '#fff7ed' }}>{note}</div>}
    <div style={grid(320)}>
      <table className="t"><tbody>
        <tr><td>Salary for {x.salary_days} day(s) of the last month</td><td className="right">{fmtMoney(x.salary)}</td></tr>
        <tr><td>Earned leave encashed ({x.encash_days} day(s))</td><td className="right">{fmtMoney(x.encash)}</td></tr>
        <tr><td>Gratuity (estimate)</td><td className="right">{fmtMoney(x.gratuity)}</td></tr>
        <tr><td>Approved expense claims not yet paid</td><td className="right">{fmtMoney(x.claims)}</td></tr>
        <tr><td>Other additions</td><td className="right">{fmtMoney(x.other_add)}</td></tr>
        <tr><td>Advance still to recover</td><td className="right">− {fmtMoney(x.advance)}</td></tr>
        <tr><td>Notice period recovery</td><td className="right">− {fmtMoney(x.notice_recovery)}</td></tr>
        <tr><td>Other deductions</td><td className="right">− {fmtMoney(x.other_deduct)}</td></tr>
        <tr><td><b>Net {x.net < 0 ? 'to recover from the employee' : 'to pay'}</b></td><td className="right"><b>{fmtMoney(Math.abs(x.net))}</b></td></tr>
      </tbody></table>
      <div className="stack">
        <div>Status: <StatusBadge s={x.status} />{x.paid_at && <span className="muted small"> · paid {fmtDate(x.paid_at)}, ref {x.payment_ref}</span>}</div>
        {x.status === 'draft' && manage && <>{n('other_add', 'Other additions, ₹ (bonus, notice pay…)')}{n('notice_recovery', 'Notice period recovery, ₹')}{n('other_deduct', 'Other deductions, ₹')}
          <Field label="Note"><input className="input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
          <div className="row gap-s wrap"><button className="btn" disabled={busy} onClick={() => void run(() => api.put(`/api/hr/money/settlements/${emp.user_id}`, { other_add: Number(f.other_add || 0), notice_recovery: Number(f.notice_recovery || 0), other_deduct: Number(f.other_deduct || 0), note: f.note || null }).then(onDone), 'Saved')}>Save amounts</button>
            <button className="btn" disabled={busy} onClick={() => void compute()}>Work out again</button></div></>}
        {x.status === 'draft' && confirm && <button className="btn primary" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/money/settlements/${emp.user_id}/approve`).then(onDone), 'Approved')}>Approve (owner / admin)</button>}
        {x.status === 'approved' && confirm && <div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}><Field label="Bank / UPI reference"><input className="input" maxLength={80} value={ref} onChange={(e) => setRef(e.target.value)} placeholder='or "nothing to pay"' /></Field>
          <button className="btn primary" style={red} disabled={busy || ref.trim().length < 2} onClick={() => void run(() => api.post(`/api/hr/money/settlements/${emp.user_id}/mark-paid`, { payment_ref: ref }).then(onDone), 'Marked paid. The relieving letter was issued.')}>Mark paid</button></div>}
        {x.status === 'approved' && !confirm && <p className="muted small">Waiting for an owner or admin to pay it.</p>}
        <SettlementLetters userId={emp.user_id} status={x.status} confirm={confirm} />
        <p className="muted small" style={{ margin: 0 }}>Gratuity uses 15/26 of the monthly basic for each year of service, only after five years, capped at ₹20 lakh. Check it and the tax on the settlement with your accountant. Marking paid issues the relieving letter from your template.</p>
      </div>
    </div>
  </div>;
}
export function EmployeeLetters({ emp }: { emp: any }) {
  const { can } = useAuth(); const manage = can('hr:manage');
  const l = useFetch(() => api.get(`/api/hr/letters?user_id=${emp.user_id}`).then((r) => r.data), [emp.user_id]);
  const c = useFetch(() => api.get('/api/hr/people/checklists').then((r) => r.data), [emp.user_id]);
  const [issue, setIssue] = useState(false); const { busy, run } = useAction();
  const lists = c.data ? [...c.data.open, ...c.data.finished].filter((g: any) => g.user_id === emp.user_id) : [];
  return <div style={grid(340)}>
    <div className="card card-pad"><div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>Letters</h3>{manage && <button className="btn sm" onClick={() => setIssue(true)}>Issue a letter</button>}</div>
      <Async q={l}>{(rows: any[]) => <LetterTable rows={rows} manage={manage} onDone={l.reload} />}</Async></div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Checklists</h3>
      {lists.map((g: any) => <ChecklistCard key={g.kind} g={g} onDone={c.reload} />)}
      {c.data && !lists.length && <p className="muted">None.</p>}
      {manage && <div className="row gap-s">{(['onboarding', 'exit'] as const).filter((k) => !lists.some((g: any) => g.kind === k)).map((k) => <button key={k} className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/people/checklists/${emp.user_id}/start`, { kind: k }).then(c.reload), 'Started')}>Start {k} checklist</button>)}</div>}
    </div>
    {issue && <IssueLetter preset={{ user_id: emp.user_id }} onClose={() => setIssue(false)} onDone={l.reload} />}
  </div>;
}
function LetterTable({ rows, manage, onDone, showPerson }: { rows: any[]; manage: boolean; onDone: () => void; showPerson?: boolean }) {
  const { busy, run } = useAction();
  if (!rows.length) return <p className="muted">None yet.</p>;
  return <table className="t"><thead><tr>{showPerson && <th>For</th>}<th>Letter</th><th>Issued</th><th>Status</th><th /></tr></thead><tbody>
    {rows.map((x: any) => <tr key={x.id}>{showPerson && <td>{x.person}{x.candidate_id && <div className="muted small">Candidate</div>}</td>}<td>{x.title}</td><td>{fmtDate(x.created_at)}</td>
      <td><StatusBadge s={x.status} />{x.signed_at && <div className="muted small">Signed by {x.signed_name}, {fmtDateTime(x.signed_at)}</div>}{x.needs_signature && x.status === 'issued' && <div className="muted small">Waiting for signature</div>}</td>
      <td className="right row gap-s">{x.file_id && <button className="btn sm" onClick={() => void run(() => openHrFile(x.file_id, `${x.title}.pdf`))}>PDF</button>}
        {manage && x.status === 'issued' && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/letters/${x.id}/withdraw`).then(onDone), 'Withdrawn')}>Withdraw</button>}</td></tr>)}
  </tbody></table>;
}
function IssueLetter({ preset, onClose, onDone }: { preset: { user_id?: string; candidate_id?: string; doc_request_id?: string; doc_type?: string }; onClose: () => void; onDone: () => void }) {
  const t = useFetch(() => api.get('/api/hr/letters/templates').then((r) => r.data), []);
  const [tpl, setTpl] = useState(''); const [vals, setVals] = useState<Record<string, string>>({}); const [pre, setPre] = useState<any>(null); const { busy, run } = useAction();
  const target = preset.user_id ? { user_id: preset.user_id } : { candidate_id: preset.candidate_id };
  useEffect(() => {
    if (!t.data || tpl) return;
    const want = preset.doc_type ? ({ 'Experience letter': 'experience', 'Salary certificate': 'salary_certificate', 'Relieving letter': 'relieving', 'Address proof letter': 'address_proof', 'Employment verification letter': 'experience', 'Offer letter copy': 'offer' } as Record<string, string>)[preset.doc_type] : preset.candidate_id ? 'offer' : null;
    const first = t.data.templates.find((x: any) => x.active && (!want || x.kind === want)) ?? t.data.templates.find((x: any) => x.active); if (first) setTpl(first.id);
  }, [t.data]);
  useEffect(() => { if (!tpl) return; let live = true; api.post('/api/hr/letters/preview', { template_id: tpl, values: vals, ...target }).then((r) => live && setPre(r.data)).catch((e) => live && setPre({ error: e.message })); return () => { live = false; }; }, [tpl, JSON.stringify(vals)]);
  return <Modal wide title="Issue a letter" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !pre || pre.error || pre.missing?.length > 0} onClick={() => void run(async () => { await api.post('/api/hr/letters', { template_id: tpl, values: vals, doc_request_id: preset.doc_request_id ?? null, ...target }); onDone(); onClose(); }, pre?.needs_signature ? 'Issued: sent for signature' : 'Issued: filed under their documents')}>Issue</button></>}>
    <Async q={t}>{(d: any) => <div className="stack">
      <Field label="Template"><select className="input" value={tpl} onChange={(e) => { setTpl(e.target.value); setVals({}); }}>{d.templates.filter((x: any) => x.active).map((x: any) => <option key={x.id} value={x.id}>{x.name}{x.needs_signature ? ' (needs signature)' : ''}</option>)}</select></Field>
      {pre?.missing?.length > 0 && <div className="card card-pad" style={{ background: '#fff7ed' }}><b>Fill in what the records do not have:</b>
        {pre.missing.map((k: string) => <Field key={k} label={k.replace(/_/g, ' ')}><input className="input" value={vals[k] ?? ''} onChange={(e) => setVals({ ...vals, [k]: e.target.value })} /></Field>)}</div>}
      {pre?.error && <p style={{ color: HR_RED }}>{pre.error}</p>}
      {pre?.text && <div className="card card-pad" style={{ whiteSpace: 'pre-wrap', fontFamily: 'Georgia, serif', maxHeight: 360, overflow: 'auto' }}>{pre.text}</div>}
      <p className="muted small" style={{ margin: 0 }}>The text is frozen when issued (with a fingerprint) and a PDF is made. {preset.candidate_id ? 'The candidate gets a private link by e-mail and signs with a code sent to the same address.' : 'If the template needs a signature, the employee signs it under My letters.'}</p>
    </div>}</Async>
  </Modal>;
}

// ================================================================== claims, advances, settlements (HR)
export function HrMoney() {
  const { can } = useAuth(); const manage = can('hr:manage'); const toast = useToast();
  const [tab, setTab] = useState<'claims' | 'advances' | 'exits'>('claims'); const [status, setStatus] = useState('pending');
  const cl = useFetch(() => api.get(`/api/hr/money/claims${status ? `?status=${status}` : ''}`).then((r) => r.data), [status]);
  const adv = useFetch(() => api.get('/api/hr/money/advances').then((r) => r.data), []);
  const st = useFetch(() => api.get('/api/hr/money/settlements').then((r) => r.data), []);
  const emps = useEmployees(); const [give, setGive] = useState(false); const [dec, setDec] = useState<any>(null); const { busy, run } = useAction();
  return <>
    <HrBand title="Claims, advances and exits" sub="Approved expense claims are repaid with the next salary and recorded in branch expenses. Advances are recovered in monthly instalments." />
    <Tabs tabs={[{ id: 'claims', label: 'Expense claims' }, { id: 'advances', label: 'Advances and loans' }, { id: 'exits', label: 'Full and final settlements' }]} value={tab} onChange={setTab} />
    {tab === 'claims' && <div className="stack">
      <div className="row gap-s"><select className="input" style={{ width: 200 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">{[['pending', 'Waiting'], ['approved', 'Approved, not paid'], ['paid', 'Paid'], ['rejected', 'Rejected'], ['', 'All']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
      <Async q={cl}>{(cd: any) => { const rows: any[] = cd.rows; return <div className="stack"><div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}><div><b>{fmtMoney(cd.totals.pending)}</b><span>Waiting for a decision</span></div><div className="hl"><b>{fmtMoney(cd.totals.approved_to_pay)}</b><span>Approved, paid with the next salary</span></div></div>
        <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>What</th><th>Spent on</th><th className="right">Amount</th><th>Receipt</th><th>Status</th><th /></tr></thead><tbody>
        {rows.map((c) => <tr key={c.id}><td>{c.full_name}</td><td>{CLAIM_CAT[c.category] ?? c.category}<div className="muted small">{c.description}</div></td><td>{fmtDate(c.spent_on)}</td><td className="right">{fmtMoney(c.amount)}{c.bill_read?.differs && <div className="small" style={{ color: '#b45309' }}>bill read ₹{c.bill_read.amount}</div>}{c.gstin && <div className="muted small">GSTIN {c.gstin}</div>}</td>
          <td>{c.receipt_file_id ? <button className="btn sm" onClick={() => void run(() => openHrFile(c.receipt_file_id, 'receipt'))}>Open</button> : <Badge tone="warn">None</Badge>}</td>
          <td><StatusBadge s={c.status} />{c.pay_month && <div className="muted small">with {c.pay_month} salary</div>}{c.decision_note && <div className="muted small">{c.decision_note}</div>}</td>
          <td className="right row gap-s">{manage && c.status === 'pending' && <><button className="btn sm" disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/hr/money/claims/${c.id}/decide`, { decision: 'approved' }); cl.reload(); toast(decidedMsg(r.data, 'approved')); })}>Approve</button>
            <button className="btn sm" onClick={() => setDec(c)}>Reject</button></>}</td></tr>)}
        {!rows.length && <tr><td colSpan={7} className="muted">Nothing here.</td></tr>}</tbody></table></div></div>; }}</Async></div>}
    {tab === 'advances' && <div className="stack">{manage && <div><button className="btn primary" style={red} onClick={() => setGive(true)}>Give an advance</button></div>}
      <Async q={adv}>{(rows: any[]) => <div className="card card-pad"><AdvanceTable rows={rows} manage={manage} onDone={adv.reload} showName /></div>}</Async></div>}
    {tab === 'exits' && <Async q={st}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Last day</th><th className="right">Net</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((x) => <tr key={x.id}><td>{x.full_name}</td><td>{fmtDate(x.exit_date)}</td><td className="right">{fmtMoney(x.net)}</td><td><StatusBadge s={x.status} /></td><td className="right"><Link className="btn sm" to={`/hrms/employees/${x.user_id}`}>Open</Link></td></tr>)}
      {!rows.length && <tr><td colSpan={5} className="muted">No settlements. Mark someone as leaving on their page, then open "Bank, advances & exit".</td></tr>}</tbody></table></div>}</Async>}
    {give && emps.data && <GiveAdvance emps={emps.data} onClose={() => setGive(false)} onDone={adv.reload} />}
    {dec && <RejectModal title={`Reject ${dec.full_name}'s claim`} onClose={() => setDec(null)} onSend={(note) => api.post(`/api/hr/money/claims/${dec.id}/decide`, { decision: 'rejected', note }).then(cl.reload)} />}
  </>;
}
function RejectModal({ title, onClose, onSend }: { title: string; onClose: () => void; onSend: (note: string) => Promise<unknown> }) {
  const [note, setNote] = useState(''); const { busy, run } = useAction();
  return <Modal title={title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || note.trim().length < 2} onClick={() => void run(async () => { await onSend(note); onClose(); }, 'Saved')}>Reject</button></>}>
    <Field label="Reason (the employee sees it)"><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field></Modal>;
}
export function MyClaims() {
  const q = useFetch(() => api.get('/api/hr/money/claims/mine').then((r) => r.data), []); const adv = useFetch(() => api.get('/api/hr/money/advances/mine').then((r) => r.data), []);
  const [add, setAdd] = useState(false); const { busy, run } = useAction();
  return <>
    <HrBand title="My expense claims" sub="Claim money you spent for work. Add a photo of the bill. Approved claims are paid with your next salary." actions={<button className="btn primary" style={red} onClick={() => setAdd(true)}>New claim</button>} />
    <Async q={q}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>What</th><th>Spent on</th><th className="right">Amount</th><th>Bill</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((c) => <tr key={c.id}><td>{CLAIM_CAT[c.category]}<div className="muted small">{c.description}{c.vendor ? ` · ${c.vendor}` : ''}{c.travel_id ? ' · trip' : ''}</div></td><td>{fmtDate(c.spent_on)}</td><td className="right">{fmtMoney(c.amount)}</td>
        <td>{c.receipt_file_id ? <Badge tone="ok">Added</Badge> : c.status === 'pending' ? <FilePick sm label="Add bill" busy={busy} onFile={(f) => void run(async () => { await api.upload2(`/api/hr/money/claims/mine/${c.id}/receipt?name=${encodeURIComponent(f.name)}`, f); q.reload(); }, 'Bill added')} /> : '—'}</td>
        <td><StatusBadge s={c.status} />{c.pay_month && <div className="muted small">with {c.pay_month} salary</div>}{c.decision_note && <div className="muted small">HR: {c.decision_note}</div>}</td>
        <td className="right">{c.status === 'pending' && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/money/claims/mine/${c.id}/cancel`).then(q.reload), 'Cancelled')}>Cancel</button>}</td></tr>)}
      {!rows.length && <tr><td colSpan={6} className="muted">No claims yet.</td></tr>}</tbody></table></div>}</Async>
    <Async q={adv}>{(rows: any[]) => rows.length > 0 ? <div className="card card-pad"><h3 style={{ marginTop: 0 }}>My advances</h3><AdvanceTable rows={rows} manage={false} onDone={adv.reload} /></div> : null}</Async>
    {add && <NewClaim onClose={() => setAdd(false)} onDone={q.reload} />}
  </>;
}
function NewClaim({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ category: 'travel', amount: '', spent_on: todayYmd(), description: '', vendor: '', gstin: '', travel_id: '' }); const [file, setFile] = useState<File | null>(null); const { busy, run } = useAction();
  // Phase 61: a photo of the bill can be read by the AI service to fill the form; the person checks every value before sending
  const [read, setRead] = useState<{ id: string; note: string | null; filled: string[] } | null>(null);
  const trips = useFetch(() => api.get('/api/hr/timex-me/travel').then((r) => (r.data as any[]).filter((t) => t.status === 'approved')), []);
  const pick = (x: File) => { setFile(x); setRead(null); };
  const readBill = () => file && void run(async () => {
    const r = await api.upload2(`/api/hr/timex-me/bill-read?name=${encodeURIComponent(file.name)}`, file);
    const v = r.read ?? {}; const filled: string[] = []; const next = { ...f };
    if (v.amount != null) { next.amount = String(v.amount); filled.push('amount'); }
    if (v.date) { next.spent_on = v.date; filled.push('date'); }
    if (v.vendor) { next.vendor = v.vendor; filled.push('shop'); }
    if (v.gstin) { next.gstin = v.gstin; filled.push('GSTIN'); }
    setF(next); setRead({ id: r.bill_read_id, note: r.note, filled });
  });
  const isImage = !!file && /^image\/(jpeg|png|webp)$/.test(file.type);
  return <Modal title="New expense claim" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !Number(f.amount) || f.description.trim().length < 3} onClick={() => void run(async () => {
    const body = { category: f.category, amount: Number(f.amount), spent_on: f.spent_on, description: f.description, vendor: f.vendor || null, gstin: f.gstin || null, travel_id: f.travel_id || null, bill_read_id: read?.id ?? null };
    const r = await api.post('/api/hr/money/claims/mine', body);
    if (file && !read) await api.upload2(`/api/hr/money/claims/mine/${r.data.id}/receipt?name=${encodeURIComponent(file.name)}`, file);   // a read bill is attached already
    onDone(); onClose(); }, 'Sent to HR')}>Send</button></>}>
    <div className="stack">
      <div className="row gap-s wrap"><FilePick label={file ? `Bill: ${file.name}` : 'Add a photo of the bill'} onFile={pick} />
        {isImage && !read && <button className="btn" disabled={busy} onClick={readBill}>{busy ? 'Reading…' : 'Read the bill for me'}</button>}</div>
      {read && <div className="card card-pad" style={{ background: '#fff7ed', borderColor: '#fed7aa' }}>
        <b>{read.filled.length ? `Filled from the bill: ${read.filled.join(', ')}` : 'Nothing was filled in'}</b><div className="muted small">{read.note}</div></div>}
      <div className="row gap-s"><Field label="Type"><select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(CLAIM_CAT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Amount, ₹"><input className="input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field></div>
      <Field label="Date spent"><input className="input" type="date" max={todayYmd()} value={f.spent_on} onChange={(e) => setF({ ...f, spent_on: e.target.value })} /></Field>
      <Field label="What was it for?"><input className="input" maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. auto to Sunrise School for the workshop" /></Field>
      <div className="row gap-s"><Field label="Shop / vendor (optional)"><input className="input" maxLength={120} value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} /></Field>
        <Field label="Seller GSTIN (optional)"><input className="input" maxLength={15} value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase().replace(/\s/g, '') })} /></Field></div>
      <Async q={trips} rows={1}>{(rows: any[]) => rows.length ? <Field label="Part of a trip? (optional)" hint="Bills of a trip are settled against its travel advance.">
        <select className="input" value={f.travel_id} onChange={(e) => setF({ ...f, travel_id: e.target.value })}><option value="">No</option>
          {rows.map((t) => <option key={t.id} value={t.id}>{t.to_place}, {fmtDate(t.depart_on)}</option>)}</select></Field> : null}</Async>
    </div>
  </Modal>;
}

// ================================================================== places and machines
export function HrPlaces() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const q = useFetch(() => api.get('/api/hr/places').then((r) => r.data), []); const [edit, setEdit] = useState<any>(null); const [key, setKey] = useState<string | null>(null);
  const [devName, setDevName] = useState(''); const [csv, setCsv] = useState(''); const [imp, setImp] = useState<any>(null); const { busy, run } = useAction();
  const MODES: Record<string, string> = { off: 'Off: check in from anywhere', warn: 'Warn: allow, but show HR when someone is away from every location', enforce: 'Only at a work location (refuse otherwise)' };
  return <>
    <HrBand title="Work locations and attendance machines" sub="Office check-in can be limited to your centres and schools. Working from home is never affected." />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Location check</h3>
        {Object.entries(MODES).map(([m, l]) => <label key={m} className="row gap-s"><input type="radio" name="geo" disabled={!manage || busy} checked={d.mode === m} onChange={() => void run(() => api.put('/api/hr/places/settings/mode', { mode: m }).then(q.reload), 'Saved')} /> {l}</label>)}
        <p className="muted small" style={{ marginBottom: 0 }}>Uses the phone's location when checking in. A determined person can fake a phone's location, so treat this as a strong hint, not proof. Very rough locations (over 500 m) are refused in strict mode.</p></div>
      <div className="card card-pad"><div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>Locations</h3>{manage && <button className="btn sm" onClick={() => setEdit({ name: '', map: '', radius_m: '200', active: true })}>Add a location</button>}</div>
        <table className="t"><thead><tr><th>Name</th><th>Where</th><th>Radius</th><th>Status</th><th /></tr></thead><tbody>
          {d.locations.map((l: any) => <tr key={l.id}><td>{l.name}</td><td><a href={`https://www.google.com/maps?q=${l.lat},${l.lng}`} target="_blank" rel="noreferrer">{Number(l.lat).toFixed(5)}, {Number(l.lng).toFixed(5)}</a></td><td>{l.radius_m} m</td><td>{l.active ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}</td>
            <td className="right">{manage && <button className="btn sm" onClick={() => setEdit({ ...l, map: `${l.lat},${l.lng}`, radius_m: String(l.radius_m) })}>Edit</button>}</td></tr>)}
          {!d.locations.length && <tr><td colSpan={5} className="muted">No locations yet. Add each centre and partner school.</td></tr>}</tbody></table></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Attendance machines (biometric / card)</h3>
        <p className="muted small">If your machine (or its software) can send data to a web address, give it the address and key below. Otherwise export its punch log as CSV and import it here. Each person is matched by their machine number (set on their page) or employee ID.</p>
        <table className="t"><thead><tr><th>Machine</th><th>Key</th><th>Last data</th><th>Punches</th><th>Status</th><th /></tr></thead><tbody>
          {d.devices.map((x: any) => <tr key={x.id}><td>{x.name}</td><td><code>{x.key_hint}…</code></td><td>{x.last_seen_at ? fmtDateTime(x.last_seen_at) : 'Never'}</td><td>{x.punches}</td><td>{x.active ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}</td>
            <td className="right">{manage && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.patch(`/api/hr/places/devices/${x.id}`, { active: !x.active }).then(q.reload), 'Saved')}>{x.active ? 'Switch off' : 'Switch on'}</button>}</td></tr>)}
          {!d.devices.length && <tr><td colSpan={6} className="muted">None.</td></tr>}</tbody></table>
        {manage && <div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}><Field label="Machine name"><input className="input" maxLength={120} value={devName} onChange={(e) => setDevName(e.target.value)} placeholder="e.g. Front door, Kukatpally" /></Field>
          <button className="btn" disabled={busy || devName.trim().length < 2} onClick={() => void run(async () => { const r = await api.post('/api/hr/places/devices', { name: devName }); setKey(r.data.key); setDevName(''); q.reload(); })}>Add machine</button></div>}
        {manage && <><h4>Import a punch file</h4><p className="muted small">Two columns: machine number (or employee ID) and date-time, e.g. <code>1002,2026-12-30 09:02</code>. Times without a zone are taken as your organization's local time. Repeats are ignored.</p>
          <textarea className="input" rows={5} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'code,datetime\n1002,2026-12-30 09:02\n1002,2026-12-30 17:31'} />
          <div className="row gap-s" style={{ marginTop: 8 }}><FilePick sm label="Choose CSV file" onFile={(f) => void f.text().then(setCsv)} /><button type="button" className="btn sm" onClick={() => downloadSampleCsv('punch-import-sample.csv', ['code', 'datetime'], [['1002', '2026-12-30 09:02'], ['1002', '2026-12-30 17:31'], ['EMP-2026-004', '2026-12-30 09:15']])}>⬇ Sample file</button><button className="btn sm" disabled={busy || !csv.trim()} onClick={() => void run(async () => { setImp((await api.postText('/api/hr/places/punches/import', csv)).data); setCsv(''); q.reload(); })}>Import</button></div>
          {imp && <p className="small">Stored {imp.stored} of {imp.received} punch(es) · {imp.repeated} repeat(s) · {imp.days} day(s) rebuilt{imp.unknown.length ? ` · not matched: ${imp.unknown.join(', ')}` : ''}{imp.bad_time ? ` · ${imp.bad_time} unreadable time(s)` : ''}{imp.missing_out ? ` · ${imp.missing_out} day(s) with no final punch-out` : ''}.</p>}</>}
      </div>
    </div>}</Async>
    {edit && <PlaceModal p={edit} onClose={() => setEdit(null)} onDone={q.reload} />}
    {key && <Modal title="Machine key" onClose={() => setKey(null)} footer={<button className="btn primary" onClick={() => setKey(null)}>I have copied it</button>}>
      <p>This key is shown only once. Put it in the machine software:</p>
      <table className="t"><tbody><tr><td className="muted">Address (POST)</td><td><code>{`${window.location.origin}/api/public/hr-device/punches`}</code></td></tr><tr><td className="muted">Header</td><td><code>X-Device-Key: {key}</code></td></tr>
        <tr><td className="muted">Body (JSON)</td><td><code>{'{"punches":[{"user":"1002","at":"2026-12-30T09:02:00+05:30"}]}'}</code></td></tr></tbody></table>
      <p className="muted small">Lost the key? Switch this machine off and add it again.</p></Modal>}
  </>;
}
function PlaceModal({ p, onClose, onDone }: { p: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: p.name, map: p.map, radius_m: p.radius_m, active: !!p.active }); const { busy, run } = useAction();
  const save = () => run(async () => { const body = { ...f, radius_m: Number(f.radius_m) }; if (p.id) await api.put(`/api/hr/places/${p.id}`, body); else await api.post('/api/hr/places', body); onDone(); onClose(); }, 'Saved');
  return <Modal title={p.id ? 'Edit location' : 'Add a location'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.trim().length < 2 || f.map.trim().length < 3} onClick={() => void save()}>Save</button></>}>
    <div className="stack">
      <Field label="Name"><input className="input" maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Kukatpally centre, Sunrise School" /></Field>
      <Field label="Google Maps link or coordinates" hint="Open the place in Google Maps on a computer and copy the address bar link, or paste coordinates like 17.4948, 78.3996. Short share links (maps.app.goo.gl) do not contain the location."><input className="input" value={f.map} onChange={(e) => setF({ ...f, map: e.target.value })} /></Field>
      <Field label="Radius, metres" hint="How far from that point still counts as being there"><input className="input" type="number" min={20} max={5000} value={f.radius_m} onChange={(e) => setF({ ...f, radius_m: e.target.value })} /></Field>
      <label className="row gap-s"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> In use</label>
    </div>
  </Modal>;
}

// ================================================================== letters
export function HrLetters() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [sp, setSp] = useSearchParams();
  const t = useFetch(() => api.get('/api/hr/letters/templates').then((r) => r.data), []); const l = useFetch(() => api.get('/api/hr/letters').then((r) => r.data), []);
  const emps = useEmployees(); const [tab, setTab] = useState<'issued' | 'templates'>('issued'); const [edit, setEdit] = useState<any>(null);
  const [who, setWho] = useState(''); const [issue, setIssue] = useState<any>(null);
  useEffect(() => { const u = sp.get('user'); if (u) { setIssue({ user_id: u, doc_request_id: sp.get('doc') ?? undefined, doc_type: sp.get('type') ?? undefined }); setSp({}, { replace: true }); } }, []);
  return <>
    <HrBand title="Letters" sub="Offer, appointment, experience, relieving and other letters from your templates, with the person's details filled in. Letters that need it are signed online." />
    <Tabs tabs={[{ id: 'issued', label: 'Issued letters' }, { id: 'templates', label: 'Templates' }]} value={tab} onChange={setTab} />
    {tab === 'issued' && <div className="stack">
      {manage && emps.data && <div className="card card-pad row wrap gap-s" style={{ alignItems: 'flex-end' }}><Field label="Employee"><select className="input" value={who} onChange={(e) => setWho(e.target.value)}><option value="">Choose…</option>{emps.data.map((e: any) => <option key={e.user_id} value={e.user_id}>{e.full_name}</option>)}</select></Field>
        <button className="btn primary" style={red} disabled={!who} onClick={() => setIssue({ user_id: who })}>Issue a letter</button><span className="muted small">For candidates, issue the offer from Hiring.</span></div>}
      <Async q={l}>{(rows: any[]) => <div className="card card-pad"><LetterTable rows={rows} manage={manage} onDone={l.reload} showPerson /></div>}</Async></div>}
    {tab === 'templates' && <Async q={t}>{(d: any) => <div className="stack">
      <div className="card card-pad small" style={{ background: '#fff7ed' }}>{d.note}</div>
      {manage && <div><button className="btn" onClick={() => setEdit({ kind: 'other', name: '', body: '', needs_signature: false, active: true })}>New template</button></div>}
      <div className="card card-pad"><table className="t"><thead><tr><th>Template</th><th>Kind</th><th>Signature</th><th>Status</th><th /></tr></thead><tbody>
        {d.templates.map((x: any) => <tr key={x.id}><td>{x.name}</td><td>{x.kind.replace(/_/g, ' ')}</td><td>{x.needs_signature ? 'Needed' : '—'}</td><td>{x.active ? <Badge tone="ok">In use</Badge> : <Badge>Off</Badge>}</td>
          <td className="right"><button className="btn sm" onClick={() => setEdit(x)}>{manage ? 'Edit' : 'View'}</button></td></tr>)}</tbody></table></div>
      {edit && <TemplateModal t={edit} placeholders={d.placeholders} manage={manage} onClose={() => setEdit(null)} onDone={t.reload} />}
    </div>}</Async>}
    {issue && <IssueLetter preset={issue} onClose={() => setIssue(null)} onDone={l.reload} />}
  </>;
}
function TemplateModal({ t, placeholders, manage, onClose, onDone }: { t: any; placeholders: string[]; manage: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ kind: t.kind, name: t.name, body: t.body, needs_signature: !!t.needs_signature, active: !!t.active }); const { busy, run } = useAction();
  const KINDS = ['offer', 'appointment', 'salary_certificate', 'experience', 'relieving', 'address_proof', 'increment', 'other'];
  return <Modal wide title={t.id ? t.name : 'New template'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button>{manage && <button className="btn primary" disabled={busy || f.name.trim().length < 2 || f.body.trim().length < 20} onClick={() => void run(async () => { if (t.id) await api.put(`/api/hr/letters/templates/${t.id}`, f); else await api.post('/api/hr/letters/templates', f); onDone(); onClose(); }, 'Saved')}>Save</button>}</>}>
    <div className="stack">
      <div className="row gap-s"><Field label="Name"><input className="input" disabled={!manage} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Kind"><select className="input" disabled={!manage} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{KINDS.map((k) => <option key={k} value={k}>{k.replace(/_/g, ' ')}</option>)}</select></Field></div>
      <Field label="Text" hint={`Use {{placeholder}}: ${placeholders.join(', ')}. Anything else is asked for when issuing.`}><textarea className="input" rows={16} disabled={!manage} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} style={{ fontFamily: 'Georgia, serif' }} /></Field>
      <label className="row gap-s"><input type="checkbox" disabled={!manage} checked={f.needs_signature} onChange={(e) => setF({ ...f, needs_signature: e.target.checked })} /> The person signs it online</label>
      <label className="row gap-s"><input type="checkbox" disabled={!manage} checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> In use</label>
    </div>
  </Modal>;
}
export function MyLetters() {
  const { me } = useAuth(); const q = useFetch(() => api.get('/api/hr/letters/mine/list').then((r) => r.data), []); const [open, setOpen] = useState<any>(null); const { run } = useAction();
  return <>
    <HrBand title="My letters" sub="Letters HR issued to you. Some need your signature: read them, then type your full name to sign." />
    <Async q={q}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Letter</th><th>Issued</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((x) => <tr key={x.id}><td>{x.title}</td><td>{fmtDate(x.created_at)}</td><td>{x.status === 'issued' && x.needs_signature ? <Badge tone="warn">Please sign</Badge> : <StatusBadge s={x.status} />}{x.signed_at && <div className="muted small">Signed {fmtDateTime(x.signed_at)}</div>}</td>
        <td className="right row gap-s"><button className="btn sm" onClick={() => setOpen(x)}>{x.status === 'issued' && x.needs_signature ? 'Read and sign' : 'Read'}</button>{x.file_id && <button className="btn sm" onClick={() => void run(() => openHrFile(x.file_id, `${x.title}.pdf`))}>PDF</button>}</td></tr>)}
      {!rows.length && <tr><td colSpan={4} className="muted">No letters yet.</td></tr>}</tbody></table></div>}</Async>
    {open && <SignModal l={open} myName={me?.full_name ?? ''} onClose={() => setOpen(null)} onDone={q.reload} />}
  </>;
}
function SignModal({ l, myName, onClose, onDone }: { l: any; myName: string; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(''); const [agree, setAgree] = useState(false); const [why, setWhy] = useState(''); const { busy, run } = useAction(); const canSign = l.status === 'issued' && l.needs_signature;
  return <Modal wide title={l.title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button>{canSign && <>
    <button className="btn" disabled={busy || why.trim().length < 3} onClick={() => void run(async () => { await api.post(`/api/hr/letters/mine/${l.id}/decline`, { reason: why }); onDone(); onClose(); }, 'HR has been told')}>Decline</button>
    <button className="btn primary" style={red} disabled={busy || !agree || name.trim().length < 2} onClick={() => void run(async () => { await api.post(`/api/hr/letters/mine/${l.id}/sign`, { signed_name: name, agree: true, body_sha256: l.body_sha256 }); onDone(); onClose(); }, 'Signed')}>Sign</button></>}</>}>
    <div className="card card-pad" style={{ whiteSpace: 'pre-wrap', fontFamily: 'Georgia, serif', maxHeight: 420, overflow: 'auto' }}>{l.body}</div>
    {canSign && <div className="stack" style={{ marginTop: 12 }}>
      <Field label="Type your full name to sign" hint={`As on your account: ${myName}`}><input className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <label className="row gap-s"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I have read this letter and I sign it electronically.</label>
      <Field label="Or, to decline, say why"><input className="input" maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} /></Field>
      <p className="muted small" style={{ margin: 0 }}>The time, your sign-in and the letter's fingerprint are recorded on the signed PDF.</p></div>}
  </Modal>;
}
/** The candidate's page (no sign-in): read the offer, get a code by e-mail, type the name and sign. */
export function PublicHrLetter() {
  const { token } = useParams(); const q = useFetch(() => api.get(`/api/public/hr-letter/${token}`).then((r) => r.data), [token]);
  const [name, setName] = useState(''); const [code, setCode] = useState(''); const [agree, setAgree] = useState(false); const [sent, setSent] = useState<string | null>(null); const [done, setDone] = useState<string | null>(null);
  const { busy, run } = useAction();
  return <div style={{ maxWidth: 820, margin: '24px auto', padding: 16 }}>
    <div style={{ borderLeft: `6px solid ${HR_RED}`, paddingLeft: 12, marginBottom: 16 }}><div className="small" style={{ color: HR_RED, fontWeight: 800 }}>HRMS SJ</div></div>
    <Async q={q}>{(d: any) => <div className="stack">
      <h1 style={{ margin: 0 }}>{d.title}</h1><div className="muted">From {d.company} to {d.name}</div>
      <div className="card card-pad" style={{ whiteSpace: 'pre-wrap', fontFamily: 'Georgia, serif' }}>{d.body}</div>
      {done || d.status !== 'issued' ? <div className="card card-pad" style={{ background: '#f0fdf4' }}>
        {(done ?? d.status) === 'signed' ? <><b>Signed{d.signed ? ` by ${d.signed.name} on ${fmtDateTime(d.signed.at)}` : ''}.</b> <button className="btn sm" onClick={() => void run(() => api.getFile(`/api/public/hr-letter/${token}/pdf`, 'letter.pdf'))}>Download the signed PDF</button></> : <b>This letter is {done ?? d.status}.</b>}</div>
        : <div className="card card-pad stack">
          <b>Sign this letter</b>
          <div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}><button className="btn" disabled={busy} onClick={() => void run(async () => setSent((await api.post(`/api/public/hr-letter/${token}/code`)).data.sent_to))}>{sent ? 'Send the code again' : 'E-mail me a signing code'}</button>
            {sent && <span className="muted small">Sent to {sent}. It works for 10 minutes.</span>}</div>
          <Field label="6-digit code"><input className="input" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="Your full name"><input className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <label className="row gap-s"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I have read this letter and I accept and sign it electronically.</label>
          <div className="row gap-s"><button className="btn primary" style={red} disabled={busy || code.length !== 6 || name.trim().length < 2 || !agree} onClick={() => void run(async () => { await api.post(`/api/public/hr-letter/${token}`, { signed_name: name, code, agree: true, body_sha256: d.body_sha256 }); setDone('signed'); q.reload(); }, 'Signed. Thank you!')}>Sign</button>
            <button className="btn" disabled={busy} onClick={() => { if (window.confirm('Decline this letter?')) void run(async () => { await api.post(`/api/public/hr-letter/${token}/decline`); setDone('declined'); }, 'Declined'); }}>Decline</button></div>
          <p className="muted small" style={{ margin: 0 }}>The time, your network address, the code check and the letter's fingerprint are recorded on the signed copy.</p>
        </div>}
    </div>}</Async>
  </div>;
}

// ================================================================== onboarding and exit checklists
function ChecklistCard({ g, onDone }: { g: any; onDone: () => void }) {
  const { busy, run } = useAction();
  return <div style={{ marginBottom: 12 }}><div className="row" style={{ justifyContent: 'space-between' }}><b>{g.kind === 'exit' ? 'Exit' : 'Joining'}: {g.done} of {g.total} done</b>{g.overdue > 0 && <Badge tone="bad">{g.overdue} overdue</Badge>}</div>
    <div style={{ height: 6, background: '#f1f5f9', borderRadius: 4, margin: '6px 0' }}><div style={{ width: `${Math.round(g.done / Math.max(g.total, 1) * 100)}%`, height: 6, background: HR_RED, borderRadius: 4 }} /></div>
    {g.items.map((i: any) => <label key={i.id} className="row gap-s small" style={{ opacity: i.done_at ? 0.6 : 1 }}><input type="checkbox" disabled={busy} checked={!!i.done_at} onChange={(e) => void run(() => api.post(`/api/hr/people/checklists/items/${i.id}/toggle`, { done: e.target.checked }).then(onDone))} />
      <span style={{ flex: 1, textDecoration: i.done_at ? 'line-through' : 'none' }}>{i.title}</span><span className="muted">{OWNER[i.owner]}{i.due_on ? ` · ${fmtDate(i.due_on)}` : ''}</span>{i.overdue && <Badge tone="bad">late</Badge>}</label>)}
  </div>;
}
export function HrOnboarding() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const q = useFetch(() => api.get('/api/hr/people/checklists').then((r) => r.data), []); const t = useFetch(() => api.get('/api/hr/people/checklists/templates').then((r) => r.data), []);
  const [tab, setTab] = useState<'open' | 'done' | 'templates'>('open'); const [edit, setEdit] = useState<any>(null);
  return <>
    <HrBand title="Joining and exit checklists" sub="A checklist starts by itself when someone is added to HRMS SJ (joining) or marked as leaving (exit). Employees tick their own steps; managers tick theirs." />
    <Tabs tabs={[{ id: 'open', label: 'In progress' }, { id: 'done', label: 'Finished' }, { id: 'templates', label: 'Templates' }]} value={tab} onChange={setTab} />
    {tab !== 'templates' && <Async q={q}>{(d: any) => { const list = tab === 'open' ? d.open : d.finished; return list.length ? <div style={grid(340)}>{list.map((g: any) => <div key={`${g.user_id}${g.kind}`} className="card card-pad">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}><Link to={`/hrms/employees/${g.user_id}`}><b>{g.full_name}</b></Link><span className="muted small">{g.department ?? ''}</span></div><ChecklistCard g={g} onDone={q.reload} /></div>)}</div>
      : <Empty icon="✅" title={tab === 'open' ? 'Nothing in progress' : 'None finished yet'} />; }}</Async>}
    {tab === 'templates' && <Async q={t}>{(rows: any[]) => <div className="stack">{rows.map((x) => <div key={x.id} className="card card-pad"><div className="row" style={{ justifyContent: 'space-between' }}><b>{x.name} {x.is_default && <Badge tone="info">Default {x.kind}</Badge>}</b>{manage && <button className="btn sm" onClick={() => setEdit(x)}>Edit</button>}</div>
      <ol className="small" style={{ margin: '6px 0 0' }}>{x.items.map((i: any, k: number) => <li key={k}>{i.title} <span className="muted">({OWNER[i.owner]}, day {i.due_days >= 0 ? '+' : ''}{i.due_days})</span></li>)}</ol></div>)}
      {manage && <div><button className="btn" onClick={() => setEdit({ kind: 'onboarding', name: '', items: [{ title: '', owner: 'hr', due_days: 0 }], is_default: false })}>New template</button></div>}</div>}</Async>}
    {edit && <ChecklistTemplateModal t={edit} onClose={() => setEdit(null)} onDone={t.reload} />}
  </>;
}
function ChecklistTemplateModal({ t, onClose, onDone }: { t: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ kind: t.kind, name: t.name, is_default: !!t.is_default, items: t.items.map((i: any) => ({ ...i, due_days: String(i.due_days) })) }); const { busy, run } = useAction();
  const setItem = (k: number, patch: any) => setF({ ...f, items: f.items.map((i: any, j: number) => j === k ? { ...i, ...patch } : i) });
  return <Modal wide title={t.id ? `Edit ${t.name}` : 'New checklist template'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.trim().length < 2 || f.items.some((i: any) => i.title.trim().length < 2)} onClick={() => void run(async () => {
    const body = { ...f, items: f.items.map((i: any) => ({ ...i, due_days: Number(i.due_days || 0) })) }; if (t.id) await api.put(`/api/hr/people/checklists/templates/${t.id}`, body); else await api.post('/api/hr/people/checklists/templates', body); onDone(); onClose(); }, 'Saved')}>Save</button></>}>
    <div className="stack">
      <div className="row gap-s"><Field label="Name"><input className="input" maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="For"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="onboarding">Joining</option><option value="exit">Exit</option></select></Field></div>
      <label className="row gap-s"><input type="checkbox" checked={f.is_default} onChange={(e) => setF({ ...f, is_default: e.target.checked })} /> Use this one automatically</label>
      <table className="t"><thead><tr><th>Step</th><th>Who</th><th>Due (days after joining / leaving)</th><th /></tr></thead><tbody>{f.items.map((i: any, k: number) => <tr key={k}>
        <td><input className="input" maxLength={200} value={i.title} onChange={(e) => setItem(k, { title: e.target.value })} /></td>
        <td><select className="input" value={i.owner} onChange={(e) => setItem(k, { owner: e.target.value })}>{Object.entries(OWNER).map(([o, l]) => <option key={o} value={o}>{l}</option>)}</select></td>
        <td><input className="input" style={{ width: 90 }} inputMode="numeric" value={i.due_days} onChange={(e) => setItem(k, { due_days: e.target.value.replace(/[^\d-]/g, '') })} /></td>
        <td>{f.items.length > 1 && <button className="btn sm" onClick={() => setF({ ...f, items: f.items.filter((_: any, j: number) => j !== k) })}>Remove</button>}</td></tr>)}</tbody></table>
      <div><button className="btn sm" onClick={() => setF({ ...f, items: [...f.items, { title: '', owner: 'hr', due_days: '0' }] })}>+ Step</button></div>
    </div>
  </Modal>;
}
export function MyChecklist() {
  const q = useFetch(() => api.get('/api/hr/people/checklists/mine').then((r) => r.data), []); const { busy, run } = useAction();
  const tick = (id: string, done: boolean) => void run(() => api.post(`/api/hr/people/checklists/items/${id}/toggle`, { done }).then(q.reload));
  return <>
    <HrBand title="My checklist" sub="Steps for your joining (or leaving). Tick the ones marked for you when done." />
    <Async q={q}>{(d: any) => <div style={grid(340)}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>My steps</h3>{d.mine.map((i: any) => <label key={i.id} className="row gap-s"><input type="checkbox" disabled={busy || i.owner !== 'employee'} checked={!!i.done_at} onChange={(e) => tick(i.id, e.target.checked)} />
        <span style={{ flex: 1 }}>{i.title}</span><span className="muted small">{i.owner === 'employee' ? 'You' : OWNER[i.owner]}{i.due_on ? ` · ${fmtDate(i.due_on)}` : ''}</span></label>)}{!d.mine.length && <p className="muted">Nothing for you.</p>}</div>
      {d.for_my_team.length > 0 && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>For my team (as their manager)</h3>{d.for_my_team.map((i: any) => <label key={i.id} className="row gap-s"><input type="checkbox" disabled={busy} checked={false} onChange={() => tick(i.id, true)} />
        <span style={{ flex: 1 }}>{i.full_name}: {i.title}</span><span className="muted small">{i.due_on ? fmtDate(i.due_on) : ''}</span></label>)}</div>}
    </div>}</Async>
  </>;
}

// ================================================================== reviews and goals
export function HrReviews() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const c = useFetch(() => api.get('/api/hr/people/reviews/cycles').then((r) => r.data), []); const [cycle, setCycle] = useState('');
  useEffect(() => { if (c.data?.length && !cycle) setCycle(c.data[0].id); }, [c.data]);
  const r = useFetch(() => cycle ? api.get(`/api/hr/people/reviews?cycle_id=${cycle}`).then((x) => x.data) : Promise.resolve([]), [cycle]);
  const [add, setAdd] = useState(false); const [open, setOpen] = useState<any>(null); const [fb, setFb] = useState<any>(null); const { busy, run } = useAction();
  const cur = c.data?.find((x: any) => x.id === cycle);
  return <>
    <HrBand title="Reviews and goals" sub="Each person sets goals and rates themselves; their reporting manager (or HR) rates them; you meet and agree a final rating. Final ratings replace the activity estimate in Analytics." actions={manage && <button className="btn primary" style={red} onClick={() => setAdd(true)}>Start a review cycle</button>} />
    <Async q={c} empty={(x: any[]) => !x.length}>{(cycles: any[]) => <div className="stack">
      <div className="row gap-s wrap"><select className="input" style={{ width: 260 }} value={cycle} onChange={(e) => setCycle(e.target.value)} aria-label="Cycle">{cycles.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.done}/{x.reviews} done){x.status === 'closed' ? ' · closed' : ''}</option>)}</select>
        {manage && cur?.status === 'open' && <button className="btn" disabled={busy} onClick={() => { if (window.confirm('Close this cycle? Nobody can change it after.')) void run(() => api.post(`/api/hr/people/reviews/cycles/${cycle}/close`).then(c.reload), 'Closed'); }}>Close cycle</button>}</div>
      <Async q={r}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Reviewer</th><th>Goals</th><th>Self</th><th>Manager</th><th>Final</th><th>Step</th><th /></tr></thead><tbody>
        {rows.map((x) => <tr key={x.id}><td>{x.full_name}<div className="muted small">{x.department ?? ''}</div></td><td>{x.reviewer_name ?? <span className="muted">HR</span>}</td><td>{x.goals.length}{x.goal_score != null && <span className="muted small"> · {x.goal_score}%</span>}</td>
          <td><Stars n={x.self_rating} /></td><td><Stars n={x.manager_rating} /></td><td><Stars n={x.final_rating} /></td><td><StatusBadge s={x.status} /></td><td className="right nowrap"><button className="btn sm" onClick={() => setFb(x)}>360°</button> <button className="btn sm" onClick={() => setOpen(x)}>Open</button></td></tr>)}</tbody></table></div>}</Async>
    </div>}</Async>
    {fb && <ReviewFeedback review={fb} onClose={() => setFb(null)} />}
    {add && <NewCycle onClose={() => setAdd(false)} onDone={() => { setCycle(''); c.reload(); }} />}
    {open && <ReviewModal r={open} asHr onClose={() => setOpen(null)} onDone={() => { r.reload(); c.reload(); }} />}
  </>;
}
function NewCycle({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const y = todayYmd().slice(0, 4); const [f, setF] = useState({ name: `Review ${y}`, period_from: `${y}-01-01`, period_to: `${y}-12-31` }); const { busy, run } = useAction();
  return <Modal title="Start a review cycle" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.trim().length < 2} onClick={() => void run(async () => { await api.post('/api/hr/people/reviews/cycles', f); onDone(); onClose(); }, 'Started. Everyone was told to add goals and a self review.')}>Start</button></>}>
    <Field label="Name"><input className="input" maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
    <div className="row gap-s"><Field label="From"><input className="input" type="date" value={f.period_from} onChange={(e) => setF({ ...f, period_from: e.target.value })} /></Field><Field label="To"><input className="input" type="date" value={f.period_to} onChange={(e) => setF({ ...f, period_to: e.target.value })} /></Field></div>
    <p className="muted small">A review is made for every active employee, with their reporting manager as reviewer (HR if they have none).</p>
  </Modal>;
}
function ReviewModal({ r, asHr, mine, onClose, onDone }: { r: any; asHr?: boolean; mine?: boolean; onClose: () => void; onDone: () => void }) {
  const { busy, run } = useAction(); const [goal, setGoal] = useState({ title: '', target: '', weight: '1' }); const [rating, setRating] = useState(0); const [note, setNote] = useState(''); const [x, setX] = useState(r);
  const open = r.cycle_status === 'open';
  const refresh = async () => { const d = mine ? (await api.get('/api/hr/people/reviews/mine')).data : null; const all = mine ? [...d.mine, ...d.to_review] : (await api.get(`/api/hr/people/reviews?cycle_id=${r.cycle_id}`)).data; const n = all.find((y: any) => y.id === r.id); if (n) setX(n); onDone(); };
  const step = mine && x.status === 'self' ? 'self' : x.status === 'manager' || (x.status === 'self' && !mine) ? 'manager' : x.status === 'meeting' ? 'meeting' : null;
  const canStep = open && step && (step === 'self' ? mine : !mine || asHr);
  return <Modal wide title={`${x.full_name} · ${x.cycle_name}`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
    <div className="stack">
      <div className="card card-pad"><h4 style={{ marginTop: 0 }}>Goals {x.goal_score != null && <span className="muted">· {x.goal_score}% overall</span>}</h4>
        {x.goals.map((g: any) => <div key={g.id} className="row gap-s" style={{ marginBottom: 6 }}><span style={{ flex: 1 }}>{g.title}{g.target && <span className="muted small"> · target {g.target}</span>} <span className="muted small">(weight {g.weight})</span></span>
          {open ? <input type="range" min={0} max={100} step={5} value={g.progress} aria-label="Progress" onChange={(e) => void run(() => api.patch(`/api/hr/people/goals/${g.id}`, { progress: Number(e.target.value) }).then(refresh))} /> : null}<b style={{ width: 44, textAlign: 'right' }}>{g.progress}%</b>
          {open && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.patch(`/api/hr/people/goals/${g.id}`, { remove: true }).then(refresh))}>×</button>}</div>)}
        {!x.goals.length && <p className="muted">No goals yet.</p>}
        {open && <div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}><Field label="New goal"><input className="input" maxLength={200} value={goal.title} onChange={(e) => setGoal({ ...goal, title: e.target.value })} placeholder="e.g. Run 40 robotics classes" /></Field>
          <Field label="Target"><input className="input" maxLength={300} value={goal.target} onChange={(e) => setGoal({ ...goal, target: e.target.value })} /></Field>
          <Field label="Weight"><input className="input" style={{ width: 70 }} type="number" min={1} max={10} value={goal.weight} onChange={(e) => setGoal({ ...goal, weight: e.target.value })} /></Field>
          <button className="btn sm" disabled={busy || goal.title.trim().length < 2} onClick={() => void run(async () => { await api.post(`/api/hr/people/reviews/${x.id}/goals`, { ...goal, weight: Number(goal.weight), target: goal.target || null }); setGoal({ title: '', target: '', weight: '1' }); await refresh(); })}>Add</button></div>}</div>
      <ReviewOkrs reviewId={x.id} />
      <div style={grid(220)}>
        <div className="card card-pad"><b>Self review</b><div><Stars n={x.self_rating} /></div><div className="small">{x.self_note ?? ''}</div></div>
        <div className="card card-pad"><b>Manager review</b><div><Stars n={x.manager_rating} /></div><div className="small">{x.manager_note ?? ''}</div></div>
        <div className="card card-pad"><b>Final</b><div><Stars n={x.final_rating} /></div><div className="small">{x.meeting_on ? `Met ${fmtDate(x.meeting_on)}. ` : ''}{x.meeting_note ?? ''}</div></div>
      </div>
      {canStep && <div className="card card-pad" style={{ borderColor: HR_RED }}><b>{step === 'self' ? 'Your self review' : step === 'manager' ? 'Manager rating' : 'After the meeting: final rating'}</b>
        <div className="row gap-s" style={{ margin: '8px 0' }}>{[1, 2, 3, 4, 5].map((n) => <button key={n} className={`btn sm${rating === n ? ' primary' : ''}`} onClick={() => setRating(n)}>{n} ★</button>)}<span className="muted small">1 = needs a lot of improvement · 5 = outstanding</span></div>
        <Field label="Comments"><textarea className="input" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <button className="btn primary" style={red} disabled={busy || !rating} onClick={() => void run(async () => { await api.post(`/api/hr/people/reviews/${x.id}/step`, { step, rating, note: note || null }); setRating(0); setNote(''); await refresh(); }, 'Saved')}>Save</button></div>}
    </div>
  </Modal>;
}
export function MyReviews() {
  const q = useFetch(() => api.get('/api/hr/people/reviews/mine').then((r) => r.data), []); const [open, setOpen] = useState<any>(null); const [fb, setFb] = useState<{ r: any; self: boolean } | null>(null);
  return <>
    <HrBand title="My reviews" sub="Your goals and reviews, and the reviews you do for your team." />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Mine</h3><table className="t"><thead><tr><th>Cycle</th><th>Goals</th><th>Self</th><th>Manager</th><th>Final</th><th>Step</th><th /></tr></thead><tbody>
        {d.mine.map((x: any) => <tr key={x.id}><td>{x.cycle_name}</td><td>{x.goals.length}{x.goal_score != null && ` · ${x.goal_score}%`}</td><td><Stars n={x.self_rating} /></td><td><Stars n={x.manager_rating} /></td><td><Stars n={x.final_rating} /></td><td><StatusBadge s={x.status} /></td><td className="right nowrap">{x.cycle_status !== 'closed' && <button className="btn sm" onClick={() => setFb({ r: { ...x, full_name: 'you' }, self: true })}>Ask peers</button>} <button className="btn sm" onClick={() => setOpen({ r: x, mine: true })}>Open</button></td></tr>)}
        {!d.mine.length && <tr><td colSpan={7} className="muted">No reviews yet.</td></tr>}</tbody></table></div>
      {d.to_review.length > 0 && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>To review (my team)</h3><table className="t"><tbody>{d.to_review.map((x: any) => <tr key={x.id}><td>{x.full_name}</td><td>{x.cycle_name}</td><td><StatusBadge s={x.status} /></td><td className="right nowrap"><button className="btn sm" onClick={() => setFb({ r: x, self: false })}>360°</button> <button className="btn sm" onClick={() => setOpen({ r: x, mine: false })}>Open</button></td></tr>)}</tbody></table></div>}
    </div>}</Async>
    {open && <ReviewModal r={open.r} mine={open.mine} onClose={() => setOpen(null)} onDone={q.reload} />}
    {fb && <ReviewFeedback review={fb.r} self={fb.self} onClose={() => setFb(null)} />}
  </>;
}

// ================================================================== training
export function HrTraining() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const q = useFetch(() => api.get('/api/hr/people/training').then((r) => r.data), []); const emps = useEmployees();
  const [f, setF] = useState<{ course_id: string; user_ids: string[]; due_on: string }>({ course_id: '', user_ids: [], due_on: '' }); const { busy, run } = useAction();
  return <>
    <HrBand title="Staff training" sub="Assign courses from Courses (audience: staff or both) and see who finished them. Staff open them under Learn." />
    <Async q={q}>{(d: any) => <div className="stack">
      {d.note && <div className="card card-pad" style={{ background: '#fff7ed' }}>{d.note} <Link to="/lms">Open Courses</Link></div>}
      {manage && d.courses.length > 0 && emps.data && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Assign</h3>
        <div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}><Field label="Course"><select className="input" value={f.course_id} onChange={(e) => setF({ ...f, course_id: e.target.value })}><option value="">Choose…</option>{d.courses.map((c: any) => <option key={c.id} value={c.id}>{c.title} ({c.lessons} lessons)</option>)}</select></Field>
          <Field label="Finish by"><input className="input" type="date" min={todayYmd()} value={f.due_on} onChange={(e) => setF({ ...f, due_on: e.target.value })} /></Field></div>
        <div className="row wrap gap-s" style={{ margin: '8px 0' }}><button className="btn sm" onClick={() => setF({ ...f, user_ids: f.user_ids.length ? [] : emps.data!.map((e: any) => e.user_id) })}>{f.user_ids.length ? 'Clear' : 'Everyone'}</button>
          {emps.data.map((e: any) => <label key={e.user_id} className="row gap-s small" style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: '2px 8px' }}><input type="checkbox" checked={f.user_ids.includes(e.user_id)} onChange={(ev) => setF({ ...f, user_ids: ev.target.checked ? [...f.user_ids, e.user_id] : f.user_ids.filter((x) => x !== e.user_id) })} />{e.full_name}</label>)}</div>
        <button className="btn primary" style={red} disabled={busy || !f.course_id || !f.user_ids.length} onClick={() => void run(async () => { const r = await api.post('/api/hr/people/training/assign', { ...f, due_on: f.due_on || null }); setF({ course_id: '', user_ids: [], due_on: '' }); q.reload(); return r; }, 'Assigned')}>Assign to {f.user_ids.length}</button></div>}
      <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Course</th><th>Progress</th><th>Due</th><th>Status</th></tr></thead><tbody>
        {d.assignments.map((a: any) => <tr key={a.id}><td>{a.full_name}</td><td>{a.title}</td><td>{a.done} / {a.required} lessons</td><td>{a.due_at ? <span style={{ color: a.overdue ? HR_RED : undefined }}>{fmtDate(a.due_at)}</span> : '—'}</td><td><StatusBadge s={a.status} /></td></tr>)}
        {!d.assignments.length && <tr><td colSpan={5} className="muted">Nothing assigned yet.</td></tr>}</tbody></table></div>
    </div>}</Async>
  </>;
}

// ================================================================== hiring
const STAGES = ['applied', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn'];
export function HrHiring() {
  const { can, me } = useAuth(); const manage = can('hr:manage'); const canHire = can('user:manage'); const approver = can('hr:payroll_confirm');
  const careers = me?.organization?.slug ? `${window.location.origin}/careers/${me.organization.slug}` : null;
  const settings = useFetch(() => api.get('/api/hr/life/settings').then((r) => r.data), []);
  const j = useFetch(() => api.get('/api/hr/hiring/jobs').then((r) => r.data), []); const [job, setJob] = useState(''); const [stage, setStage] = useState('');
  const c = useFetch(() => api.get(`/api/hr/hiring/candidates?${job ? `job_id=${job}&` : ''}${stage ? `stage=${stage}` : ''}`).then((r) => r.data), [job, stage]);
  const [editJob, setEditJob] = useState<any>(null); const [addCand, setAddCand] = useState(false); const [sp, setSp] = useSearchParams(); const [open, setOpenRaw] = useState<string | null>(sp.get('candidate'));
  const setOpen = (v: string | null) => { setOpenRaw(v); if (!v && sp.has('candidate')) { sp.delete('candidate'); setSp(sp, { replace: true }); } };
  return <>
    <HrBand title="Hiring" sub="Openings, candidates, interviews and offer letters. When the offer is signed, Hire creates the staff login and HR profile in one step." actions={manage && <><button className="btn" onClick={() => setEditJob({ title: '', department: '', location: '', openings: 1, description: '', status: 'open' })}>New opening</button>
      <button className="btn primary" style={red} disabled={!j.data?.jobs.length} onClick={() => setAddCand(true)}>Add a candidate</button></>} />
    <Async q={j}>{(d: any) => <div className="stack">
      {careers && <div className="card card-pad row gap-s wrap" style={{ alignItems: 'center' }}><b>Careers page</b><a href={careers} target="_blank" rel="noreferrer noopener" className="small">{careers}</a>
        <span className="muted small">{d.jobs.filter((x: any) => x.is_public && x.status === 'open').length} opening(s) listed. Tick “Show on the careers page” on an opening to list it; applications arrive here as candidates.</span>
        <button className="btn sm" onClick={() => void navigator.clipboard?.writeText(careers)}>Copy link</button></div>}
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))' }}>{STAGES.map((s) => <button type="button" key={s} className={`drill${stage === s ? ' on' : ''}`} onClick={() => setStage(stage === s ? '' : s)}><b>{d.funnel[s]}</b><span>{s}</span></button>)}</div>
      <div className="card card-pad"><table className="t"><thead><tr><th>Opening</th><th>Department</th><th>Openings</th><th>Active candidates</th><th>Hired</th><th>Status</th><th /></tr></thead><tbody>
        {d.jobs.map((x: any) => <tr key={x.id} style={{ background: job === x.id ? '#fff5f4' : undefined }}><td><button className="btn-link" onClick={() => setJob(job === x.id ? '' : x.id)}><b>{x.title}</b></button>{x.is_public ? <> <Badge tone="info">on careers page</Badge></> : null}<div className="muted small">{[x.location, JOB_TYPES[x.employment_type], x.salary_range, x.closes_on ? `closes ${fmtDate(String(x.closes_on).slice(0, 10))}` : null].filter(Boolean).join(' · ')}</div></td><td>{x.department ?? '—'}</td><td>{x.openings}</td><td>{x.active}</td><td>{x.hired}</td><td><StatusBadge s={x.status} /></td>
          <td className="right">{manage && <button className="btn sm" onClick={() => setEditJob(x)}>Edit</button>}</td></tr>)}
        {!d.jobs.length && <tr><td colSpan={7} className="muted">No openings yet.</td></tr>}</tbody></table></div>
    </div>}</Async>
    <Async q={c}>{(rows: any[]) => <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Candidates{job || stage ? ' (filtered)' : ''}</h3><table className="t"><thead><tr><th>Name</th><th>Opening</th><th>Stage</th><th>Interviews</th><th>Offer</th><th>Updated</th><th /></tr></thead><tbody>
      {rows.map((x) => <tr key={x.id}><td><b>{x.full_name}</b><div className="muted small">{x.email ?? ''} {x.phone ?? ''}{x.source === 'Careers page' ? ' · careers page' : ''}</div></td><td>{x.job_title}</td><td><StatusBadge s={x.stage} /></td><td>{x.interviews}{x.avg_rating != null && <span className="muted small"> · avg {x.avg_rating}</span>}</td>
        <td>{x.offer_letter ? <StatusBadge s={x.offer_letter.status} /> : x.offer_status ? <Badge tone={OFFER_TONE[x.offer_status]}>{OFFER_LABEL[x.offer_status]}</Badge> : '—'}</td><td>{fmtDate(x.updated_at)}</td><td className="right"><button className="btn sm" onClick={() => setOpen(x.id)}>Open</button></td></tr>)}
      {!rows.length && <tr><td colSpan={7} className="muted">No candidates.</td></tr>}</tbody></table></div>}</Async>
    {editJob && <JobModal j={editJob} onClose={() => setEditJob(null)} onDone={j.reload} />}
    {addCand && j.data && <CandidateModal jobs={j.data.jobs} jobId={job} onClose={() => setAddCand(false)} onDone={() => { c.reload(); j.reload(); }} />}
    {open && <CandidateDrawer id={open} manage={manage} canHire={canHire} approver={approver} needsApproval={!!(settings.data as any)?.offer_approval} onClose={() => setOpen(null)} onDone={() => { c.reload(); j.reload(); }} />}
  </>;
}
const JOB_TYPES: Record<string, string> = { full_time: 'Full time', part_time: 'Part time', contract: 'Contract', internship: 'Internship' };
const OFFER_TONE: Record<string, string> = { pending: 'warn', approved: 'ok', rejected: 'bad' };
const OFFER_LABEL: Record<string, string> = { pending: 'offer waiting for approval', approved: 'offer approved', rejected: 'offer sent back' };
function JobModal({ j, onClose, onDone }: { j: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: j.title, department: j.department ?? '', location: j.location ?? '', openings: String(j.openings), description: j.description ?? '', status: j.status,
    is_public: !!j.is_public, employment_type: j.employment_type ?? '', salary_range: j.salary_range ?? '', closes_on: j.closes_on ? String(j.closes_on).slice(0, 10) : '' }); const { busy, run } = useAction();
  return <Modal title={j.id ? 'Edit opening' : 'New opening'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.title.trim().length < 2} onClick={() => void run(async () => { const b = { ...f, openings: Number(f.openings || 1), department: f.department || null, location: f.location || null, description: f.description || null, employment_type: f.employment_type || null, salary_range: f.salary_range || null, closes_on: f.closes_on || null }; if (j.id) await api.put(`/api/hr/hiring/jobs/${j.id}`, b); else await api.post('/api/hr/hiring/jobs', b); onDone(); onClose(); }, 'Saved')}>Save</button></>}>
    <div className="stack">
      <Field label="Title"><input className="input" maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Robotics trainer" /></Field>
      <div className="row gap-s"><Field label="Department"><input className="input" maxLength={80} value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field><Field label="Location"><input className="input" maxLength={120} value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field></div>
      <div className="row gap-s"><Field label="Openings"><input className="input" type="number" min={1} max={500} value={f.openings} onChange={(e) => setF({ ...f, openings: e.target.value })} /></Field>
        <Field label="Status"><select className="input" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="open">Open</option><option value="on_hold">On hold</option><option value="closed">Closed</option></select></Field></div>
      <Field label="Description"><textarea className="input" rows={4} maxLength={4000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <label className="row gap-s"><input type="checkbox" checked={f.is_public} onChange={(e) => setF({ ...f, is_public: e.target.checked })} /> Show on the careers page (anyone with the link can see and apply)</label>
      {f.is_public && <div className="row gap-s wrap"><Field label="Type"><select className="input" value={f.employment_type} onChange={(e) => setF({ ...f, employment_type: e.target.value })}><option value="">—</option>{Object.entries(JOB_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Salary range (optional)"><input className="input" maxLength={60} placeholder="e.g. ₹18,000–25,000 a month" value={f.salary_range} onChange={(e) => setF({ ...f, salary_range: e.target.value })} /></Field>
        <Field label="Apply by (optional)"><input className="input" type="date" value={f.closes_on} onChange={(e) => setF({ ...f, closes_on: e.target.value })} /></Field></div>}
    </div>
  </Modal>;
}
function CandidateModal({ jobs, jobId, onClose, onDone }: { jobs: any[]; jobId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ job_id: jobId || jobs.find((x) => x.status === 'open')?.id || jobs[0]?.id || '', full_name: '', email: '', phone: '', source: '', notes: '' }); const { busy, run } = useAction();
  return <Modal title="Add a candidate" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.full_name.trim().length < 2} onClick={() => void run(async () => { await api.post('/api/hr/hiring/candidates', { ...f, email: f.email || null, phone: f.phone || null, source: f.source || null, notes: f.notes || null }); onDone(); onClose(); }, 'Added')}>Add</button></>}>
    <div className="stack">
      <Field label="Opening"><select className="input" value={f.job_id} onChange={(e) => setF({ ...f, job_id: e.target.value })}>{jobs.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select></Field>
      <Field label="Full name"><input className="input" maxLength={120} value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
      <div className="row gap-s"><Field label="E-mail" hint="Needed to send the offer and to create the login"><input className="input" type="email" maxLength={190} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field><Field label="Phone"><input className="input" maxLength={20} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field></div>
      <Field label="Source"><input className="input" maxLength={40} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} placeholder="e.g. referral, job portal, walk-in" /></Field>
      <Field label="Notes"><textarea className="input" rows={2} maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
    </div>
  </Modal>;
}
function CandidateDrawer({ id, manage, canHire, approver, needsApproval, onClose, onDone }: { id: string; manage: boolean; canHire: boolean; approver: boolean; needsApproval: boolean; onClose: () => void; onDone: () => void }) {
  const q = useFetch(() => api.get(`/api/hr/hiring/candidates/${id}`).then((r) => r.data), [id]); const emps = useEmployees(); const { busy, run } = useAction();
  const [iv, setIv] = useState({ scheduled_at: `${todayYmd()}T11:00`, mode: 'in_person', interviewer_id: '' }); const [offer, setOffer] = useState<any>(null); const [issue, setIssue] = useState(false);
  const [hire, setHire] = useState<any>(null); const [hired, setHired] = useState<any>(null); const [reject, setReject] = useState(false);
  const reload = () => { q.reload(); onDone(); };
  return <Modal wide title="Candidate" onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
    <Async q={q}>{(d: any) => { const c = d.candidate; const o = offer ?? { basic: c.offer.basic ?? '', hra: c.offer.hra ?? '', allowances: c.offer.allowances ?? '', join_date: c.offer.join_date ?? '' }; return <div className="stack">
      <div className="row wrap" style={{ justifyContent: 'space-between' }}><div><h2 style={{ margin: 0 }}>{c.full_name}</h2><div className="muted">{c.job_title} · {c.email ?? 'no e-mail'} · {c.phone ?? 'no phone'}{c.source ? ` · ${c.source}` : ''}</div></div><StatusBadge s={c.stage} /></div>
      {c.cover_note && <div className="card card-pad small" style={{ whiteSpace: 'pre-wrap' }}><b>From their application:</b> {c.cover_note}</div>}
      {c.notes && <p className="small">{c.notes}</p>}{c.rejected_reason && <p className="small" style={{ color: HR_RED }}>Not going ahead: {c.rejected_reason}</p>}
      {manage && c.stage !== 'hired' && <div className="row gap-s wrap">{['screening', 'interview', 'offer'].map((s) => <button key={s} className="btn sm" disabled={busy || c.stage === s} onClick={() => void run(() => api.patch(`/api/hr/hiring/candidates/${c.id}`, { stage: s }).then(reload), 'Moved')}>Move to {s}</button>)}
        <button className="btn sm" onClick={() => setReject(true)}>Not going ahead</button>
        {c.resume_file_id ? <button className="btn sm" onClick={() => void run(() => openHrFile(c.resume_file_id, `${c.full_name} CV`))}>Open CV</button> : <FilePick sm label="Upload CV" busy={busy} onFile={(f) => void run(async () => { await api.upload2(`/api/hr/hiring/candidates/${c.id}/resume?name=${encodeURIComponent(f.name)}`, f); q.reload(); }, 'Uploaded')} />}</div>}
      <div className="card card-pad"><h4 style={{ marginTop: 0 }}>Interviews</h4><table className="t"><tbody>{d.interviews.map((i: any) => <tr key={i.id}><td>{fmtDateTime(i.scheduled_at)}</td><td>{i.mode.replace('_', ' ')}</td><td>{i.interviewer_name ?? '—'}</td>
        <td>{i.rating ? <><Stars n={i.rating} /> <StatusBadge s={i.result} /><div className="small">{i.feedback}</div></> : <InterviewFeedback id={i.id} onDone={q.reload} />}</td></tr>)}{!d.interviews.length && <tr><td className="muted">None yet.</td></tr>}</tbody></table>
        {manage && c.stage !== 'hired' && <div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}><Field label="When"><input className="input" type="datetime-local" value={iv.scheduled_at} onChange={(e) => setIv({ ...iv, scheduled_at: e.target.value })} /></Field>
          <Field label="How"><select className="input" value={iv.mode} onChange={(e) => setIv({ ...iv, mode: e.target.value })}><option value="in_person">In person</option><option value="phone">Phone</option><option value="video">Video</option></select></Field>
          <Field label="Interviewer"><select className="input" value={iv.interviewer_id} onChange={(e) => setIv({ ...iv, interviewer_id: e.target.value })}><option value="">HR</option>{emps.data?.map((e: any) => <option key={e.user_id} value={e.user_id}>{e.full_name}</option>)}</select></Field>
          <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/hiring/candidates/${c.id}/interviews`, { ...iv, interviewer_id: iv.interviewer_id || null }).then(reload), 'Scheduled')}>Schedule</button></div>}</div>
      <div className="card card-pad"><h4 style={{ marginTop: 0 }}>Offer</h4>
        {manage && c.stage !== 'hired' ? <div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}>{(['basic', 'hra', 'allowances'] as const).map((k) => <Field key={k} label={`${k === 'hra' ? 'HRA' : k[0]!.toUpperCase() + k.slice(1)}, ₹ / month`}><input className="input" style={{ width: 120 }} inputMode="decimal" value={o[k]} onChange={(e) => setOffer({ ...o, [k]: e.target.value.replace(/[^\d.]/g, '') })} /></Field>)}
          <Field label="Joining date"><input className="input" type="date" value={o.join_date} onChange={(e) => setOffer({ ...o, join_date: e.target.value })} /></Field>
          <button className="btn sm" disabled={busy || o.basic === '' || !o.join_date} onClick={() => void run(async () => { await api.patch(`/api/hr/hiring/candidates/${c.id}`, { stage: ['applied', 'screening', 'interview'].includes(c.stage) ? 'offer' : undefined, offer: { basic: Number(o.basic), hra: Number(o.hra || 0), allowances: Number(o.allowances || 0), join_date: o.join_date } }); setOffer(null); reload(); }, 'Offer saved')}>Save offer</button></div>
          : <p>{c.offer.basic != null ? `Basic ${fmtMoney(c.offer.basic)} · HRA ${fmtMoney(c.offer.hra ?? 0)} · Allowances ${fmtMoney(c.offer.allowances ?? 0)} · joins ${fmtDate(c.offer.join_date)}` : 'No offer yet.'}</p>}
        {c.offer.basic != null && c.stage !== 'hired' && (needsApproval || c.offer_status) && <div className="row gap-s wrap" style={{ alignItems: 'center', marginBottom: 6 }}>
          {c.offer_status ? <Badge tone={OFFER_TONE[c.offer_status]}>{OFFER_LABEL[c.offer_status]}</Badge> : <Badge tone="warn">needs owner or admin approval before the offer letter</Badge>}
          {c.offer_note && <span className="muted small">{c.offer_note}</span>}
          {manage && !approver && c.offer_status !== 'pending' && c.offer_status !== 'approved' && <button className="btn sm" disabled={busy} onClick={() => { const note = window.prompt('Note for the approver (optional)', '') ?? null; void run(async () => { await api.post(`/api/hr/hiring/candidates/${c.id}/offer/request`, { note: note || null }); reload(); }, 'Sent for approval'); }}>Ask for approval</button>}
          {approver && c.offer_status === 'pending' && <><button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(async () => { await api.post(`/api/hr/hiring/candidates/${c.id}/offer/decide`, { approve: true }); reload(); }, 'Offer approved')}>Approve offer</button>
            <button className="btn sm" disabled={busy} onClick={() => { const note = window.prompt('Why not? (HR sees this)'); if (note) void run(async () => { await api.post(`/api/hr/hiring/candidates/${c.id}/offer/decide`, { approve: false, note }); reload(); }, 'Sent back'); }}>Send back</button></>}
        </div>}
        <LetterTable rows={d.letters.map((l: any) => ({ ...l, needs_signature: true }))} manage={manage} onDone={q.reload} />
        <div className="row gap-s wrap">{manage && c.stage !== 'hired' && c.offer.basic != null && <button className="btn sm" disabled={!c.email} title={c.email ? '' : 'Add an e-mail first'} onClick={() => setIssue(true)}>Send offer letter for e-signature</button>}
          {c.stage !== 'hired' && c.offer.basic != null && (canHire ? <button className="btn primary sm" style={red} onClick={() => setHire({ role: 'teacher', reporting_manager_id: '', allow_unsigned: false })}>Hire</button> : <span className="muted small">An owner or admin presses Hire (it creates a staff login).</span>)}
          {c.hired_user_id && <Link className="btn sm" to={`/hrms/employees/${c.hired_user_id}`}>Open employee</Link>}</div></div>
      {issue && <IssueLetter preset={{ candidate_id: c.id }} onClose={() => setIssue(false)} onDone={reload} />}
      {reject && <RejectModal title="Not going ahead" onClose={() => setReject(false)} onSend={(note) => api.patch(`/api/hr/hiring/candidates/${c.id}`, { stage: 'rejected', rejected_reason: note }).then(reload)} />}
      {hire && <Modal title={`Hire ${c.full_name}`} onClose={() => setHire(null)} footer={<><button className="btn" onClick={() => setHire(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/hr/hiring/candidates/${c.id}/hire`, { role: hire.role, reporting_manager_id: hire.reporting_manager_id || null, allow_unsigned: hire.allow_unsigned }); setHire(null); setHired(r.data); reload(); })}>Create login and HR profile</button></>}>
        <div className="stack"><p className="small">This creates a staff login for <b>{c.email}</b> (same as Settings → Staff & Roles), the HR profile with the offered pay and joining date, and starts the joining checklist.</p>
          <Field label="Role"><select className="input" value={hire.role} onChange={(e) => setHire({ ...hire, role: e.target.value })}>{['teacher', 'counsellor', 'branch_admin', 'accountant', 'hr_manager', 'marketing_manager', 'sales_manager', 'support_manager'].map((r) => <option key={r} value={r}>{r.replace('_', ' ')}</option>)}</select></Field>
          <Field label="Reports to"><select className="input" value={hire.reporting_manager_id} onChange={(e) => setHire({ ...hire, reporting_manager_id: e.target.value })}><option value="">Nobody yet</option>{emps.data?.map((e: any) => <option key={e.user_id} value={e.user_id}>{e.full_name}</option>)}</select></Field>
          {d.letters.find((l: any) => l.kind === 'offer' && l.status === 'signed') ? <Badge tone="ok">Offer signed</Badge> : <label className="row gap-s small"><input type="checkbox" checked={hire.allow_unsigned} onChange={(e) => setHire({ ...hire, allow_unsigned: e.target.checked })} /> Hire without an online-signed offer (accepted another way)</label>}</div></Modal>}
      {hired && <Modal title="Hired" onClose={() => setHired(null)} footer={<button className="btn primary" onClick={() => setHired(null)}>Done</button>}>
        <p>Employee ID <b>{hired.employee_code}</b>. Joining checklist: {hired.onboarding_steps} steps.</p>
        {hired.temporary_password && <p>Temporary password (shown once; share it privately; they must change it at first sign-in): <code>{hired.temporary_password}</code></p>}</Modal>}
    </div>; }}</Async>
  </Modal>;
}
function InterviewFeedback({ id, onDone }: { id: string; onDone: () => void }) {
  const [f, setF] = useState({ rating: 0, feedback: '', result: 'pass' }); const [open, setOpen] = useState(false); const { busy, run } = useAction();
  if (!open) return <button className="btn sm" onClick={() => setOpen(true)}>Add feedback</button>;
  return <div className="stack"><div className="row gap-s">{[1, 2, 3, 4, 5].map((n) => <button key={n} className={`btn sm${f.rating === n ? ' primary' : ''}`} onClick={() => setF({ ...f, rating: n })}>{n}★</button>)}</div>
    <textarea className="input" rows={2} maxLength={2000} value={f.feedback} onChange={(e) => setF({ ...f, feedback: e.target.value })} placeholder="What went well, concerns" />
    <div className="row gap-s"><select className="input" value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })}><option value="pass">Go ahead</option><option value="hold">Hold</option><option value="fail">Do not go ahead</option></select>
      <button className="btn sm" disabled={busy || !f.rating || f.feedback.trim().length < 3} onClick={() => void run(() => api.post(`/api/hr/hiring/interviews/${id}/feedback`, f).then(onDone), 'Saved')}>Save</button></div></div>;
}
export function MyInterviews() {
  const q = useFetch(() => api.get('/api/hr/hiring/my-interviews').then((r) => r.data), []);
  return <><HrBand title="Interviews I take" sub="Candidates HR asked you to interview. Add your feedback after each one." />
    <Async q={q}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>When</th><th>Candidate</th><th>Opening</th><th>How</th><th>Feedback</th></tr></thead><tbody>
      {rows.map((i) => <tr key={i.id}><td>{fmtDateTime(i.scheduled_at)}</td><td>{i.candidate}</td><td>{i.job_title}</td><td>{i.mode.replace('_', ' ')}</td><td>{i.rating ? <><Stars n={i.rating} /> <StatusBadge s={i.result} /></> : <InterviewFeedback id={i.id} onDone={q.reload} />}</td></tr>)}
      {!rows.length && <tr><td colSpan={5} className="muted">None.</td></tr>}</tbody></table></div>}</Async></>;
}

// ================================================================== org chart
function OrgNode({ n }: { n: any }) {
  return <li><div className="card card-pad" style={{ display: 'inline-block', padding: '6px 10px', borderTop: `3px solid ${HR_RED}`, minWidth: 160 }}><b>{n.full_name}</b><div className="muted small">{n.designation ?? ''}{n.department ? ` · ${n.department}` : ''}</div></div>
    {n.reports.length > 0 && <ul style={{ listStyle: 'none', paddingLeft: 28, borderLeft: '2px solid #e2e8f0', marginLeft: 12 }}>{n.reports.map((r: any) => <OrgNode key={r.user_id} n={r} />)}</ul>}</li>;
}
export function HrOrgChart() {
  const q = useFetch(() => api.get('/api/hr/people/org-chart').then((r) => r.data), []);
  return <><HrBand title="Org chart" sub="Who reports to whom, from each employee's reporting manager. Change it on the employee's page." />
    <Async q={q} empty={(d: any) => !d.people}>{(d: any) => <div className="card card-pad" style={{ overflowX: 'auto' }}><ul style={{ listStyle: 'none', paddingLeft: 0 }}>{d.roots.map((r: any) => <OrgNode key={r.user_id} n={r} />)}</ul></div>}</Async></>;
}

// ================================================================== helpdesk
const TCAT: Record<string, string> = { payroll: 'Salary / payroll', leave: 'Leave / attendance', it: 'IT / login', facilities: 'Facilities / kits', documents: 'Documents / letters', harassment: 'Harassment / misconduct (confidential)', other: 'Other' };
function TicketView({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const q = useFetch(() => api.get(`/api/hr/people/tickets/${id}`).then((r) => r.data), [id]); const [msg, setMsg] = useState(''); const [internal, setInternal] = useState(false); const { busy, run } = useAction();
  const { can } = useAuth(); const emps = useEmployees(can('hr:read'));
  return <Modal wide title="HR issue" onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
    <Async q={q}>{(d: any) => { const t = d.ticket; return <div className="stack">
      <div className="row wrap" style={{ justifyContent: 'space-between' }}><div><b>{t.subject}</b><div className="muted small">{TCAT[t.category]} · raised by {t.full_name} · {fmtDateTime(t.created_at)}</div></div>
        <div className="row gap-s">{t.confidential && <Badge tone="bad">Confidential</Badge>}<StatusBadge s={t.status} /></div></div>
      {d.messages.map((m: any) => <div key={m.id} className="card card-pad" style={{ background: m.internal ? '#fefce8' : m.author_id === t.user_id ? '#f8fafc' : '#fff5f4' }}><div className="small muted">{m.author}{m.internal ? ' · internal note (HR only)' : ''} · {fmtDateTime(m.created_at)}</div><div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div></div>)}
      {t.status !== 'closed' && <><textarea className="input" rows={3} maxLength={4000} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Write a reply" />
        <div className="row gap-s wrap">{d.can_manage && <label className="row gap-s small"><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal note</label>}
          <button className="btn primary" style={red} disabled={busy || !msg.trim()} onClick={() => void run(async () => { await api.post(`/api/hr/people/tickets/${t.id}/messages`, { body: msg, internal }); setMsg(''); q.reload(); onDone(); }, 'Sent')}>Send</button></div></>}
      {d.can_manage && <div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}>
        <Field label="Status"><select className="input" value={t.status} onChange={(e) => void run(() => api.patch(`/api/hr/people/tickets/${t.id}`, { status: e.target.value }).then(() => { q.reload(); onDone(); }), 'Saved')}>{['open', 'in_progress', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></Field>
        <Field label="Priority"><select className="input" value={t.priority} onChange={(e) => void run(() => api.patch(`/api/hr/people/tickets/${t.id}`, { priority: e.target.value }).then(() => { q.reload(); onDone(); }), 'Saved')}>{['low', 'normal', 'high'].map((s) => <option key={s}>{s}</option>)}</select></Field>
        {!t.confidential && <Field label="Handled by"><select className="input" value={t.assigned_to ?? ''} onChange={(e) => void run(() => api.patch(`/api/hr/people/tickets/${t.id}`, { assigned_to: e.target.value || null }).then(() => { q.reload(); onDone(); }), 'Saved')}><option value="">Anyone in HR</option>{emps.data?.map((x: any) => <option key={x.user_id} value={x.user_id}>{x.full_name}</option>)}</select></Field>}</div>}
    </div>; }}</Async>
  </Modal>;
}
export function HrHelpdesk() {
  const [status, setStatus] = useState(''); const q = useFetch(() => api.get(`/api/hr/people/tickets${status ? `?status=${status}` : ''}`).then((r) => r.data), [status]); const [open, setOpen] = useState<string | null>(null);
  return <><HrBand title="HR helpdesk" sub="Questions and complaints from staff, tracked to the end. Harassment and anything marked confidential is visible only to the person and the owner." />
    <div className="row gap-s"><select className="input" style={{ width: 200 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All</option>{['open', 'in_progress', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></div>
    <Async q={q}>{(d: any) => <div className="stack">
      {d.hidden_confidential > 0 && <div className="card card-pad small">{d.hidden_confidential} confidential issue(s) are open and visible only to the owner.</div>}
      <div className="card card-pad"><table className="t"><thead><tr><th>Issue</th><th>From</th><th>Type</th><th>Priority</th><th>Handled by</th><th>Updated</th><th>Status</th><th /></tr></thead><tbody>
        {d.rows.map((t: any) => <tr key={t.id}><td><b>{t.subject}</b>{t.confidential ? <> <Badge tone="bad">Confidential</Badge></> : null}</td><td>{t.full_name}</td><td>{TCAT[t.category]}</td><td>{t.priority === 'high' ? <Badge tone="bad">high</Badge> : t.priority}</td><td>{t.assigned_name ?? '—'}</td><td>{fmtDateTime(t.updated_at)}</td><td><StatusBadge s={t.status} /></td>
          <td className="right"><button className="btn sm" onClick={() => setOpen(t.id)}>Open</button></td></tr>)}
        {!d.rows.length && <tr><td colSpan={8} className="muted">Nothing here.</td></tr>}</tbody></table></div></div>}</Async>
    {open && <TicketView id={open} onClose={() => setOpen(null)} onDone={q.reload} />}</>;
}
export function MyHelpdesk() {
  const q = useFetch(() => api.get('/api/hr/people/tickets/mine').then((r) => r.data), []); const [open, setOpen] = useState<string | null>(null); const [add, setAdd] = useState(false);
  const [f, setF] = useState({ category: 'payroll', subject: '', body: '', confidential: false }); const { busy, run } = useAction();
  return <><HrBand title="Ask HR" sub="Questions about salary, leave or anything else, and complaints. Harassment reports are confidential: only the owner sees them." actions={<button className="btn primary" style={red} onClick={() => setAdd(true)}>New question or complaint</button>} />
    <Async q={q}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Subject</th><th>Type</th><th>Raised</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((t) => <tr key={t.id}><td>{t.subject}{t.confidential ? <> <Badge tone="bad">Confidential</Badge></> : null}</td><td>{TCAT[t.category]}</td><td>{fmtDate(t.created_at)}</td><td><StatusBadge s={t.status} /></td><td className="right"><button className="btn sm" onClick={() => setOpen(t.id)}>Open</button></td></tr>)}
      {!rows.length && <tr><td colSpan={5} className="muted">Nothing yet.</td></tr>}</tbody></table></div>}</Async>
    {add && <Modal title="Ask HR" onClose={() => setAdd(false)} footer={<><button className="btn" onClick={() => setAdd(false)}>Cancel</button><button className="btn primary" style={red} disabled={busy || f.subject.trim().length < 3 || f.body.trim().length < 5} onClick={() => void run(async () => { await api.post('/api/hr/people/tickets', f); setF({ category: 'payroll', subject: '', body: '', confidential: false }); setAdd(false); q.reload(); }, 'Sent')}>Send</button></>}>
      <div className="stack">
        <Field label="About"><select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(TCAT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Subject"><input className="input" maxLength={160} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
        <Field label="Details"><textarea className="input" rows={5} maxLength={4000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
        {f.category === 'harassment' ? <p className="small" style={{ color: HR_RED, margin: 0 }}>This goes only to the owner, not to other HR staff.</p> : <label className="row gap-s small"><input type="checkbox" checked={f.confidential} onChange={(e) => setF({ ...f, confidential: e.target.checked })} /> Confidential (only the owner sees it)</label>}
      </div></Modal>}
    {open && <TicketView id={open} onClose={() => setOpen(null)} onDone={q.reload} />}</>;
}
