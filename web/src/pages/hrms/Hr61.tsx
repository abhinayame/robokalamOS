import { Fragment, useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Async, Badge, Empty, Field, Modal, StatusBadge, Tabs, useAction, useFetch, useToast } from '../../components/ui';
import { fmtDate, fmtMoney } from '../../format';
import { HR_RED, HrBand, openHrFile, thisMonth, todayYmd } from './HrSelf';
import { HrAvatar } from './HrShell';

/**
 * Phase 61, HR's screens: bank salary files, statutory rates and challans, TDS and 24Q figures, Form 12BB, exit letters, timesheets,
 * extra time, multi-step approvals, travel, substitutes, OKRs, the 9-box grid and succession, headcount, skills, milestones,
 * exit interviews and attrition, and trainer profit. The employee's screens are in My61.tsx.
 */
export const red = { background: HR_RED, borderColor: HR_RED };
export const fyNow = () => { const m = thisMonth(); const y = Number(m.slice(0, 4)); const s = Number(m.slice(5)) >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
export const fyList = () => { const n = Number(fyNow().slice(0, 4)); return [0, 1, 2, 3].map((i) => `${n - i}-${String((n - i + 1) % 100).padStart(2, '0')}`); };
const prevMonth = (m: string) => { const [y, mm] = m.split('-').map(Number); return mm === 1 ? `${y! - 1}-12` : `${y}-${String(mm! - 1).padStart(2, '0')}`; };
const num = (s: string) => s.replace(/[^\d.]/g, '');
const hrs = (min: number) => `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}`;
export const Person = ({ name, sub }: { name: string; sub?: React.ReactNode }) => <div className="hr-person"><HrAvatar name={name} size={28} /><div><b>{name}</b>{sub ? <div className="muted small">{sub}</div> : null}</div></div>;
function useStaff() { return useFetch(() => api.get('/api/hr/field/employees').then((r) => r.data as any[]), []); }
export function StaffSelect({ value, onChange, label = 'Employee' }: { value: string; onChange: (v: string) => void; label?: string }) {
  const s = useStaff();
  return <Field label={label}><Async q={s} rows={1}>{(rows) => <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
    <option value="">Choose…</option>{rows.map((p) => <option key={p.user_id} value={p.user_id}>{p.full_name}{p.employee_code ? ` (${p.employee_code})` : ''}</option>)}</select>}</Async></Field>;
}
const Note = ({ children }: { children: React.ReactNode }) => <div className="card card-pad muted small" style={{ background: '#fffbeb', borderColor: '#fde68a' }}>{children}</div>;

/** What a decide call did: a step of a chain (and who is next), substitutes being found, or the decision itself. */
export function decidedMsg(d: any, decision: 'approved' | 'rejected') {
  if (d?.waiting_for) return `Step ${d.step_no - 1} of ${d.of} approved. Now waiting for the ${d.waiting_for}.`;
  const base = decision === 'approved' ? 'Approved' : 'Rejected';
  if (d?.substitutes?.needs) return `${base}. ${d.substitutes.needs} class(es) or workshop(s) were offered to free trainers.`;
  return d?.warning ? `${base}. ${d.warning}` : base;
}

// ================================================================== 1. bank salary file
const FIELD_HINT = 'Fields: beneficiary name, account number, IFSC, amount, transfer code, value date, employee code, narration, debit account, email.';
export function HrBankFile() {
  const { can } = useAuth(); const manage = can('hr:manage'); const confirm = can('hr:payroll_confirm');
  const q = useFetch(() => api.get('/api/hr/payx/bank-layouts').then((r) => r.data), []); const [month, setMonth] = useState(prevMonth(thisMonth()));
  const [layout, setLayout] = useState('preset:generic'); const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  return <>
    <HrBand title="Bank salary file" sub="The salaries HR has sent for payment, in your bank's bulk-upload layout. Download it and upload it in your net-banking." />
    <Async q={q}>{(d: any) => {
      const all = [...d.presets, ...d.saved];
      const save = (layouts: any[], debit = d.debit_account) => run(() => api.put('/api/hr/payx/bank-layouts', { layouts, debit_account: debit || null }).then(q.reload), 'Saved');
      return <div className="stack">
        <Note>{d.note}</Note>
        <div className="card card-pad"><div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}>
          <Field label="Salary month"><input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
          <Field label="Layout"><select className="input" value={layout} onChange={(e) => setLayout(e.target.value)}>{all.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
          {confirm ? <button className="btn primary" style={red} disabled={busy} onClick={() => void run(() => api.getFile(`/api/hr/payx/bank-file?month=${month}&layout=${encodeURIComponent(layout)}`, `salaries-${month}.${all.find((l: any) => l.id === layout)?.delimiter === ',' ? 'csv' : 'txt'}`))}>Download file</button>
            : <span className="muted small">Only the owner or admin who confirms payroll can download the file.</span>}
        </div><p className="muted small" style={{ marginBottom: 0 }}>Same-bank transfers, NEFT, and RTGS (₹2 lakh and more) get the layout's codes. People without bank details stop the file; add them on the employee page.</p></div>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Layouts</h3><table className="t"><thead><tr><th>Name</th><th>Columns</th><th>Separator</th><th /></tr></thead><tbody>
          {all.map((l: any) => <tr key={l.id}><td><b>{l.name}</b>{l.id.startsWith('preset:') && <div className="muted small">Starting layout</div>}</td><td className="small">{l.columns.map((c: any) => c.label).join(' · ')}</td><td>{l.delimiter === '\\t' ? 'Tab' : l.delimiter}</td>
            <td className="right">{manage && <div className="row gap-s"><button className="btn sm" onClick={() => setEdit({ ...l, id: l.id.startsWith('preset:') ? `my-${l.id.slice(7)}` : l.id, name: l.id.startsWith('preset:') ? `${l.name.replace(' (starting layout)', '')} (ours)` : l.name, _new: l.id.startsWith('preset:') })}>{l.id.startsWith('preset:') ? 'Copy and edit' : 'Edit'}</button>
              {!l.id.startsWith('preset:') && <button className="btn sm" disabled={busy} onClick={() => void save(d.saved.filter((x: any) => x.id !== l.id))}>Remove</button>}</div>}</td></tr>)}
        </tbody></table>
          {manage && <DebitAccount value={d.debit_account} onSave={(v) => void save(d.saved, v)} busy={busy} />}</div>
        {edit && <LayoutEditor layout={edit} fields={d.fields} onClose={() => setEdit(null)} onSave={(l) => { const rest = d.saved.filter((x: any) => x.id !== l.id); return save([...rest, l]).then(() => setEdit(null)); }} />}
      </div>;
    }}</Async>
  </>;
}
function DebitAccount({ value, onSave, busy }: { value: string | null; onSave: (v: string) => void; busy: boolean }) {
  const [v, setV] = useState(value ?? '');
  return <div className="row gap-s" style={{ alignItems: 'flex-end', marginTop: 10 }}><Field label="Our debit account number (for layouts that need it)"><input className="input" inputMode="numeric" value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, ''))} /></Field>
    <button className="btn" disabled={busy} onClick={() => onSave(v)}>Save</button></div>;
}
function LayoutEditor({ layout, fields, onClose, onSave }: { layout: any; fields: { key: string; label: string }[]; onClose: () => void; onSave: (l: any) => Promise<unknown> }) {
  const [l, setL] = useState({ id: layout.id, name: layout.name, delimiter: layout.delimiter, header: layout.header, columns: layout.columns as { label: string; field: string }[], codes: layout.codes ?? { same: 'IFT', neft: 'NEFT', rtgs: 'RTGS' }, ifsc_prefix: layout.ifsc_prefix ?? '' });
  const col = (i: number, k: 'label' | 'field', v: string) => setL({ ...l, columns: l.columns.map((c, j) => (j === i ? { ...c, [k]: v } : c)) });
  const move = (i: number, dir: number) => { const c = [...l.columns]; const j = i + dir; if (j < 0 || j >= c.length) return; [c[i], c[j]] = [c[j]!, c[i]!]; setL({ ...l, columns: c }); };
  return <Modal wide title="Bank file layout" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} onClick={() => void onSave({ ...l, ifsc_prefix: l.ifsc_prefix || null })}>Save layout</button></>}>
    <div className="stack">
      <div className="row gap-s wrap"><Field label="Name"><input className="input" value={l.name} onChange={(e) => setL({ ...l, name: e.target.value })} /></Field>
        <Field label="Short id"><input className="input" value={l.id} disabled={!layout._new && !layout.id.startsWith('my-')} onChange={(e) => setL({ ...l, id: e.target.value.replace(/[^a-z0-9-]/gi, '').toLowerCase() })} /></Field>
        <Field label="Separator"><select className="input" value={l.delimiter} onChange={(e) => setL({ ...l, delimiter: e.target.value })}><option value=",">Comma</option><option value="|">Pipe |</option><option value={'\\t'}>Tab</option></select></Field>
        <Field label="Header row"><select className="input" value={l.header ? 'y' : 'n'} onChange={(e) => setL({ ...l, header: e.target.value === 'y' })}><option value="y">Yes</option><option value="n">No</option></select></Field></div>
      <div className="row gap-s wrap"><Field label="Our bank's IFSC start (same-bank check)" hint="e.g. HDFC"><input className="input" maxLength={4} value={l.ifsc_prefix} onChange={(e) => setL({ ...l, ifsc_prefix: e.target.value.toUpperCase() })} /></Field>
        {(['same', 'neft', 'rtgs'] as const).map((k) => <Field key={k} label={`Code: ${k === 'same' ? 'same bank' : k.toUpperCase()}`}><input className="input" maxLength={10} value={l.codes[k]} onChange={(e) => setL({ ...l, codes: { ...l.codes, [k]: e.target.value } })} /></Field>)}</div>
      <table className="t"><thead><tr><th>#</th><th>Column title</th><th>Fills with</th><th /></tr></thead><tbody>{l.columns.map((c, i) => <tr key={i}><td>{i + 1}</td>
        <td><input className="input" value={c.label} onChange={(e) => col(i, 'label', e.target.value)} /></td>
        <td><select className="input" value={c.field} onChange={(e) => col(i, 'field', e.target.value)}>{fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></td>
        <td className="right nowrap"><button className="btn sm" onClick={() => move(i, -1)} aria-label="Move up">↑</button> <button className="btn sm" onClick={() => move(i, 1)} aria-label="Move down">↓</button> <button className="btn sm" onClick={() => setL({ ...l, columns: l.columns.filter((_, j) => j !== i) })}>Remove</button></td></tr>)}</tbody></table>
      <div><button className="btn sm" onClick={() => setL({ ...l, columns: [...l.columns, { label: 'New column', field: fields[0]!.key }] })}>Add column</button> <span className="muted small">{FIELD_HINT}</span></div>
    </div>
  </Modal>;
}

// ================================================================== 2. statutory settings, employees' states, challans, TDS and 24Q
type Slab = { upto: string; amount: string };
export function HrStatutory() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const [tab, setTab] = useState<'challans' | 'tds' | 'rates' | 'people'>('challans');
  return <>
    <HrBand title="Statutory: PF, ESI, PT, LWF and TDS" sub="The figures for your monthly challans and the quarterly TDS return, from the salary rows. Pay and file them on the government portals." />
    <Tabs tabs={[{ id: 'challans', label: 'Monthly challans' }, { id: 'tds', label: 'TDS and 24Q' }, { id: 'rates', label: 'Rates by state' }, { id: 'people', label: 'Work state and ESIC no.' }]} value={tab} onChange={setTab} />
    {tab === 'challans' && <Challans />}{tab === 'tds' && <Tds manage={manage} />}{tab === 'rates' && <Rates manage={manage} />}{tab === 'people' && <StatePeople manage={manage} />}
  </>;
}
function Challans() {
  const [month, setMonth] = useState(prevMonth(thisMonth())); const q = useFetch(() => api.get(`/api/hr/payx/challans?month=${month}`).then((r) => r.data), [month]);
  return <div className="stack"><div className="row gap-s"><input className="input" style={{ width: 180 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" /></div>
    <Async q={q}>{(c: any) => !c.salary_rows ? <Empty icon="🧾" title={`No salaries for ${month}`}>Work out payroll for the month first.</Empty> : <div className="stack">
      {c.notes.map((n: string, i: number) => <Note key={i}>{n}</Note>)}
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
        <div className="hl"><b>{fmtMoney(c.pf.total)}</b><span>PF (ECR) for {c.pf.members} member(s)</span></div><div><b>{fmtMoney(c.esi.total)}</b><span>ESI for {c.esi.members}</span></div>
        <div><b>{fmtMoney(c.pt.reduce((a: number, x: any) => a + x.amount, 0))}</b><span>Professional tax</span></div><div><b>{fmtMoney(c.lwf.reduce((a: number, x: any) => a + x.total, 0))}</b><span>Labour welfare fund</span></div>
        <div><b>{fmtMoney(c.tds.deducted)}</b><span>TDS deducted ({fmtMoney(c.tds.deposited)} deposited)</span></div></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>PF</h3><table className="t"><tbody>
        <tr><td>Wages (EPF)</td><td className="right">{fmtMoney(c.pf.wages)}</td></tr><tr><td>Employee share</td><td className="right">{fmtMoney(c.pf.employee)}</td></tr>
        <tr><td>Employer EPS (8.33%, wages up to ₹15,000)</td><td className="right">{fmtMoney(c.pf.employer_eps)}</td></tr><tr><td>Employer EPF (rest)</td><td className="right">{fmtMoney(c.pf.employer_epf)}</td></tr>
        <tr><td>Admin charges</td><td className="right">{fmtMoney(c.pf.admin_charges)}</td></tr><tr><td>EDLI</td><td className="right">{fmtMoney(c.pf.edli)}</td></tr></tbody></table>
        {c.pf.missing_uan.length > 0 && <p className="small" style={{ color: '#b45309' }}>UAN missing: {c.pf.missing_uan.join(', ')}</p>}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>ESI</h3><p className="small">Wages {fmtMoney(c.esi.wages)} · employee {fmtMoney(c.esi.employee)} · employer {fmtMoney(c.esi.employer)}</p>
        {c.esi.missing_esic.length > 0 && <p className="small" style={{ color: '#b45309' }}>ESIC number missing: {c.esi.missing_esic.join(', ')}</p>}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Professional tax and LWF by state</h3><table className="t"><thead><tr><th>State</th><th>PT people</th><th className="right">PT</th><th className="right">LWF employee</th><th className="right">LWF employer</th></tr></thead><tbody>
        {[...new Set([...c.pt.map((x: any) => x.state), ...c.lwf.map((x: any) => x.state)])].map((st: any) => { const p = c.pt.find((x: any) => x.state === st); const l = c.lwf.find((x: any) => x.state === st);
          return <tr key={st}><td>{st}</td><td>{p?.people ?? 0}</td><td className="right">{fmtMoney(p?.amount ?? 0)}</td><td className="right">{fmtMoney(l?.employee ?? 0)}</td><td className="right">{fmtMoney(l?.employer ?? 0)}</td></tr>; })}
        {!c.pt.length && !c.lwf.length && <tr><td colSpan={5} className="muted">None this month.</td></tr>}</tbody></table></div>
    </div>}</Async></div>;
}
function Tds({ manage }: { manage: boolean }) {
  const [fy, setFy] = useState(fyNow()); const [qtr, setQtr] = useState(1);
  const dep = useFetch(() => api.get(`/api/hr/payx/tds-deposits?fy=${fy}`).then((r) => r.data), [fy]); const q = useFetch(() => api.get(`/api/hr/payx/24q?fy=${fy}&quarter=${qtr}`).then((r) => r.data), [fy, qtr]);
  const [add, setAdd] = useState(false); const { busy, run } = useAction();
  return <div className="stack">
    <div className="row gap-s wrap"><select className="input" style={{ width: 150 }} value={fy} onChange={(e) => setFy(e.target.value)} aria-label="Financial year">{fyList().map((x) => <option key={x} value={x}>FY {x}</option>)}</select>
      <select className="input" style={{ width: 160 }} value={qtr} onChange={(e) => setQtr(Number(e.target.value))} aria-label="Quarter">{[1, 2, 3, 4].map((n) => <option key={n} value={n}>Quarter {n} ({['Apr–Jun', 'Jul–Sep', 'Oct–Dec', 'Jan–Mar'][n - 1]})</option>)}</select>
      <button className="btn" disabled={busy} onClick={() => void run(() => api.getFile(`/api/hr/payx/24q?fy=${fy}&quarter=${qtr}&format=csv&part=1`, `24q-${fy}-q${qtr}-annexure1.csv`))}>Annexure I (CSV)</button>
      {qtr === 4 && <button className="btn" disabled={busy} onClick={() => void run(() => api.getFile(`/api/hr/payx/24q?fy=${fy}&quarter=4&format=csv&part=2`, `24q-${fy}-annexure2.csv`))}>Annexure II (CSV)</button>}
      {manage && <button className="btn primary" style={red} onClick={() => setAdd(true)}>Record a TDS challan</button>}</div>
    <Async q={q}>{(f: any) => <div className="stack">
      {f.notes.map((n: string, i: number) => <Note key={i}>{n}</Note>)}
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Months</h3><table className="t"><thead><tr><th>Month</th><th className="right">TDS deducted</th><th className="right">Deposited</th><th>Challans (BSR · serial · date)</th></tr></thead><tbody>
        {f.by_month.map((m: any) => <tr key={m.month}><td>{m.month}</td><td className="right">{fmtMoney(m.tds_deducted)}</td><td className="right">{fmtMoney(m.deposited)}{Math.abs(m.tds_deducted - m.deposited) > 0.5 && <Badge tone="warn">differs</Badge>}</td>
          <td className="small">{m.challans.map((c: any) => `${c.bsr_code} · ${c.challan_serial} · ${fmtDate(c.deposited_on)}`).join('; ') || '—'}</td></tr>)}</tbody></table></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Annexure I: deductees</h3><table className="t"><thead><tr><th>Employee</th><th>PAN</th><th>Month</th><th className="right">Paid</th><th className="right">TDS</th></tr></thead><tbody>
        {f.annexure_1.map((x: any, i: number) => <tr key={i}><td>{x.name}</td><td>{x.pan ?? <Badge tone="warn">missing</Badge>}</td><td>{x.month}</td><td className="right">{fmtMoney(x.amount_paid)}</td><td className="right">{fmtMoney(x.tds)}</td></tr>)}
        {!f.annexure_1.length && <tr><td colSpan={5} className="muted">No salaries sent in this quarter.</td></tr>}</tbody></table></div>
      {qtr === 4 && (f.annexure_2?.length ?? 0) > 0 && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Annexure II: the year</h3><table className="t"><thead><tr><th>Employee</th><th>Regime</th><th className="right">Salary</th><th className="right">Taxable</th><th className="right">Tax</th><th className="right">TDS</th><th className="right">Difference</th></tr></thead><tbody>
        {f.annexure_2.map((x: any) => <tr key={x.user_id}><td>{x.name}</td><td>{x.regime}</td><td className="right">{fmtMoney(x.salary)}</td><td className="right">{fmtMoney(x.taxable)}</td><td className="right">{fmtMoney(x.tax_worked_out)}</td><td className="right">{fmtMoney(x.tds_deducted)}</td><td className="right">{fmtMoney(x.difference)}</td></tr>)}</tbody></table></div>}
    </div>}</Async>
    <Async q={dep}>{(rows: any[]) => rows.length > 0 ? <div className="card card-pad"><h3 style={{ marginTop: 0 }}>TDS challans of FY {fy}</h3><table className="t"><tbody>{rows.map((d) => <tr key={d.id}><td>{d.pay_month}</td><td>{fmtMoney(d.amount)}</td><td>BSR {d.bsr_code} · {d.challan_serial}</td><td>{fmtDate(d.deposited_on)}</td>
      <td className="right">{manage && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/payx/tds-deposits/${d.id}`).then(() => { dep.reload(); q.reload(); }), 'Removed')}>Remove</button>}</td></tr>)}</tbody></table></div> : null}</Async>
    {add && <TdsModal onClose={() => setAdd(false)} onDone={() => { dep.reload(); q.reload(); }} />}
  </div>;
}
function TdsModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ pay_month: prevMonth(thisMonth()), amount: '', bsr_code: '', challan_serial: '', deposited_on: todayYmd(), note: '' }); const { busy, run } = useAction();
  return <Modal title="Record a TDS challan" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !Number(f.amount)} onClick={() => void run(async () => { await api.post('/api/hr/payx/tds-deposits', { ...f, amount: Number(f.amount), note: f.note || null }); onDone(); onClose(); }, 'Saved')}>Save</button></>}>
    <div className="stack"><div className="row gap-s"><Field label="For salary month"><input className="input" type="month" value={f.pay_month} onChange={(e) => setF({ ...f, pay_month: e.target.value })} /></Field><Field label="Amount, ₹"><input className="input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: num(e.target.value) })} /></Field></div>
      <div className="row gap-s"><Field label="BSR code (7 digits)"><input className="input" inputMode="numeric" maxLength={7} value={f.bsr_code} onChange={(e) => setF({ ...f, bsr_code: e.target.value.replace(/\D/g, '') })} /></Field><Field label="Challan serial no."><input className="input" inputMode="numeric" maxLength={5} value={f.challan_serial} onChange={(e) => setF({ ...f, challan_serial: e.target.value.replace(/\D/g, '') })} /></Field></div>
      <Field label="Deposited on"><input className="input" type="date" max={todayYmd()} value={f.deposited_on} onChange={(e) => setF({ ...f, deposited_on: e.target.value })} /></Field></div></Modal>;
}
function SlabEditor({ slabs, onChange }: { slabs: Slab[]; onChange: (s: Slab[]) => void }) {
  return <div className="stack">{slabs.map((s, i) => <div key={i} className="row gap-s"><input className="input" style={{ width: 160 }} placeholder="Gross up to ₹ (empty = above)" value={s.upto} onChange={(e) => onChange(slabs.map((x, j) => (j === i ? { ...x, upto: num(e.target.value) } : x)))} />
    <input className="input" style={{ width: 120 }} placeholder="PT ₹" value={s.amount} onChange={(e) => onChange(slabs.map((x, j) => (j === i ? { ...x, amount: num(e.target.value) } : x)))} />
    <button className="btn sm" onClick={() => onChange(slabs.filter((_, j) => j !== i))}>Remove</button></div>)}
    <div><button className="btn sm" onClick={() => onChange([...slabs, { upto: '', amount: '' }])}>Add slab</button></div></div>;
}
function Rates({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/hr/payx/statutory').then((r) => r.data), []);
  return <Async q={q}>{(d: any) => <RatesForm d={d} manage={manage} onDone={q.reload} />}</Async>;
}
function RatesForm({ d, manage, onDone }: { d: any; manage: boolean; onDone: () => void }) {
  const toSlabs = (x: any[]) => x.map((s) => ({ upto: s.upto == null ? '' : String(s.upto), amount: String(s.amount) }));
  const [pt, setPt] = useState<Record<string, { slabs: Slab[]; feb: string }>>(Object.fromEntries(Object.entries(d.pt_state_slabs ?? {}).map(([k, v]: any) => [k, { slabs: toSlabs(v.slabs ?? []), feb: v.february_amount == null ? '' : String(v.february_amount) }])));
  const [lwfOn, setLwfOn] = useState(!!d.lwf_enabled);
  const [lwf, setLwf] = useState<Record<string, { employee: string; employer: string; months: number[] }>>(Object.fromEntries(Object.entries(d.lwf_rules ?? {}).map(([k, v]: any) => [k, { employee: String(v.employee), employer: String(v.employer), months: v.months }])));
  const [rates, setRates] = useState({ pf_admin_percent: String(d.challan_rates.pf_admin_percent), edli_percent: String(d.challan_rates.edli_percent) }); const [tan, setTan] = useState(d.tan ?? '');
  const [newState, setNewState] = useState(''); const [newLwf, setNewLwf] = useState(''); const { busy, run } = useAction();
  const save = () => run(() => api.put('/api/hr/payx/statutory', {
    pt_state_slabs: Object.fromEntries(Object.entries(pt).map(([k, v]) => [k, { slabs: v.slabs.filter((s) => s.amount !== '').map((s) => ({ upto: s.upto === '' ? null : Number(s.upto), amount: Number(s.amount) })), february_amount: v.feb === '' ? null : Number(v.feb) }])),
    lwf_enabled: lwfOn, lwf_rules: Object.fromEntries(Object.entries(lwf).map(([k, v]) => [k, { employee: Number(v.employee || 0), employer: Number(v.employer || 0), months: v.months }])),
    challan_rates: { pf_admin_percent: Number(rates.pf_admin_percent || 0), edli_percent: Number(rates.edli_percent || 0) }, tan: tan || null }).then(onDone), 'Saved. New rates apply when payroll is worked out again.');
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return <div className="stack">
    <Note>{d.note} {!d.pt_enabled && 'Professional tax is switched off in HR settings, so the state slabs are not used until you switch it on there.'}</Note>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Professional tax by state</h3><p className="muted small">People without a work state use the organization slabs from HR settings. Each slab: monthly gross up to an amount pays that much PT.</p>
      {Object.entries(pt).map(([st, v]) => <div key={st} className="card card-pad" style={{ marginBottom: 8 }}><div className="row gap-s" style={{ justifyContent: 'space-between' }}><b>{st}</b>{manage && <button className="btn sm" onClick={() => { const n = { ...pt }; delete n[st]; setPt(n); }}>Remove state</button>}</div>
        <SlabEditor slabs={v.slabs} onChange={(s) => setPt({ ...pt, [st]: { ...v, slabs: s } })} />
        <Field label="February amount, ₹ (if the state charges more then; empty = same)"><input className="input" style={{ width: 160 }} value={v.feb} onChange={(e) => setPt({ ...pt, [st]: { ...v, feb: num(e.target.value) } })} /></Field></div>)}
      {manage && <div className="row gap-s"><input className="input" style={{ width: 200 }} placeholder="State, e.g. Telangana" value={newState} onChange={(e) => setNewState(e.target.value)} /><button className="btn sm" disabled={newState.trim().length < 2} onClick={() => { setPt({ ...pt, [newState.trim()]: { slabs: [{ upto: '', amount: '' }], feb: '' } }); setNewState(''); }}>Add state</button></div>}</div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Labour welfare fund</h3>
      <label className="row gap-s"><input type="checkbox" checked={lwfOn} onChange={(e) => setLwfOn(e.target.checked)} disabled={!manage} /> Deduct LWF in the months it is due</label>
      <p className="muted small">Amounts in rupees per person. A rule named <b>*</b> is used for people whose state has no rule.</p>
      {Object.entries(lwf).map(([st, v]) => <div key={st} className="row gap-s wrap" style={{ marginBottom: 6, alignItems: 'flex-end' }}><b style={{ width: 120 }}>{st}</b>
        <Field label="Employee ₹"><input className="input" style={{ width: 90 }} value={v.employee} onChange={(e) => setLwf({ ...lwf, [st]: { ...v, employee: num(e.target.value) } })} /></Field>
        <Field label="Employer ₹"><input className="input" style={{ width: 90 }} value={v.employer} onChange={(e) => setLwf({ ...lwf, [st]: { ...v, employer: num(e.target.value) } })} /></Field>
        <div className="row gap-s wrap">{MONTHS.map((m, i) => <label key={m} className="small"><input type="checkbox" checked={v.months.includes(i + 1)} onChange={(e) => setLwf({ ...lwf, [st]: { ...v, months: e.target.checked ? [...v.months, i + 1].sort((a, b) => a - b) : v.months.filter((x) => x !== i + 1) } })} />{m}</label>)}</div>
        {manage && <button className="btn sm" onClick={() => { const n = { ...lwf }; delete n[st]; setLwf(n); }}>Remove</button>}</div>)}
      {manage && <div className="row gap-s"><input className="input" style={{ width: 200 }} placeholder="State, or * for all others" value={newLwf} onChange={(e) => setNewLwf(e.target.value)} /><button className="btn sm" disabled={!newLwf.trim()} onClick={() => { setLwf({ ...lwf, [newLwf.trim()]: { employee: '', employer: '', months: [6, 12] } }); setNewLwf(''); }}>Add rule</button></div>}</div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>PF charges and TAN</h3><div className="row gap-s wrap">
      <Field label="PF admin charges, % of wages"><input className="input" value={rates.pf_admin_percent} onChange={(e) => setRates({ ...rates, pf_admin_percent: num(e.target.value) })} /></Field>
      <Field label="EDLI, % of wages (up to ₹15,000)"><input className="input" value={rates.edli_percent} onChange={(e) => setRates({ ...rates, edli_percent: num(e.target.value) })} /></Field>
      <Field label="TAN"><input className="input" maxLength={10} value={tan} onChange={(e) => setTan(e.target.value.toUpperCase())} /></Field></div></div>
    {manage && <div><button className="btn primary" style={red} disabled={busy} onClick={() => void save()}>Save rates</button></div>}
  </div>;
}
function StatePeople({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/hr/payx/employees-statutory').then((r) => r.data), []); const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  return <Async q={q}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Work state</th><th>ESIC no.</th><th>UAN</th><th>PAN</th><th /></tr></thead><tbody>
    {rows.map((p) => <tr key={p.user_id}><td><Person name={p.full_name} sub={p.employee_code} /></td><td>{p.work_state ?? <span className="muted">not set</span>}</td><td>{p.esic_no ?? '—'}</td><td>{p.uan ?? '—'}</td><td>{p.pan ?? '—'}</td>
      <td className="right">{manage && <button className="btn sm" onClick={() => setEdit({ ...p, work_state: p.work_state ?? '', esic_no: p.esic_no ?? '' })}>Edit</button>}</td></tr>)}</tbody></table>
    {edit && <Modal title={edit.full_name} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy} onClick={() => void run(async () => { await api.put(`/api/hr/payx/employees/${edit.user_id}/statutory`, { work_state: edit.work_state || null, esic_no: edit.esic_no || null }); setEdit(null); q.reload(); }, 'Saved')}>Save</button></>}>
      <div className="stack"><Field label="Work state (for PT and LWF)"><input className="input" value={edit.work_state} onChange={(e) => setEdit({ ...edit, work_state: e.target.value })} placeholder="e.g. Telangana" /></Field>
        <Field label="ESIC number"><input className="input" inputMode="numeric" value={edit.esic_no} onChange={(e) => setEdit({ ...edit, esic_no: e.target.value.replace(/\D/g, '') })} /></Field></div></Modal>}
  </div>}</Async>;
}

// ================================================================== 4. Form 12BB (HR)
export function Hr12BB() {
  const [fy, setFy] = useState(fyNow()); const q = useFetch(() => api.get(`/api/hr/payx/12bb?fy=${fy}`).then((r) => r.data), [fy]); const [open, setOpen] = useState<any>(null); const { busy, run } = useAction();
  return <>
    <HrBand title="Form 12BB" sub="Each employee fills Form 12BB online from their tax declaration and signs it. The checks compare it with the declaration and the proofs." />
    <div className="row gap-s" style={{ marginBottom: 10 }}><select className="input" style={{ width: 150 }} value={fy} onChange={(e) => setFy(e.target.value)} aria-label="Financial year">{fyList().map((x) => <option key={x} value={x}>FY {x}</option>)}</select></div>
    <Async q={q}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Declaration</th><th>Checks</th><th>Signed</th><th /></tr></thead><tbody>
      {rows.map((p) => <tr key={p.user_id}><td><Person name={p.full_name} sub={p.employee_code} /></td><td>{p.declaration_status === 'none' ? <span className="muted">none</span> : <>{p.regime} regime · <StatusBadge s={p.declaration_status} /></>}</td>
        <td>{p.blocking ? <Badge tone="err">{p.blocking} to fix</Badge> : null} {p.warnings ? <Badge tone="warn">{p.warnings} warning(s)</Badge> : null}{!p.blocking && !p.warnings && p.declaration_status !== 'none' ? <Badge tone="ok">OK</Badge> : null}</td>
        <td>{p.signed_at ? fmtDate(p.signed_at) : <span className="muted">no</span>}</td>
        <td className="right row gap-s">{p.declaration_status !== 'none' && <button className="btn sm" onClick={() => setOpen(p)}>Checks</button>}{p.signed_at && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.getFile(`/api/hr/payx/12bb/${p.user_id}/pdf?fy=${fy}`, `form-12bb-${p.full_name}-${fy}.pdf`))}>PDF</button>}</td></tr>)}</tbody></table></div>}</Async>
    {open && <BBChecks userId={open.user_id} name={open.full_name} fy={fy} onClose={() => setOpen(null)} />}
  </>;
}
function BBChecks({ userId, name, fy, onClose }: { userId: string; name: string; fy: string; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/hr/payx/12bb/${userId}?fy=${fy}`).then((r) => r.data), [userId, fy]);
  return <Modal wide title={`Form 12BB: ${name}`} onClose={onClose}><Async q={q}>{(d: any) => <div className="stack"><BBCheckList checks={d.checks} />
    <table className="t"><thead><tr><th>Section</th><th>What</th><th className="right">Declared</th><th className="right">Allowed by HR</th><th>Proof</th></tr></thead><tbody>
      {d.items.map((i: any) => <tr key={i.id}><td>{i.section}</td><td>{i.label}</td><td className="right">{fmtMoney(i.declared)}</td><td className="right">{i.allowed == null ? '—' : fmtMoney(i.allowed)}</td><td>{i.has_proof ? <Badge tone="ok">{i.proof_name ?? 'yes'}</Badge> : <Badge tone="warn">none</Badge>}</td></tr>)}</tbody></table>
    {d.form && <p className="small">Rent {d.form.rent_monthly == null ? '—' : `${fmtMoney(d.form.rent_monthly)} × ${d.form.rent_months ?? 12} months`} · landlord {d.form.landlord_name ?? '—'} {d.form.landlord_pan ?? ''} · LTA {d.form.lta == null ? '—' : fmtMoney(d.form.lta)} · lender {d.form.lender_name ?? '—'}</p>}
  </div>}</Async></Modal>;
}
export function BBCheckList({ checks }: { checks: { level: string; text: string }[] }) {
  if (!checks.length) return <Badge tone="ok">All checks pass</Badge>;
  const tone: Record<string, string> = { block: 'err', warn: 'warn', info: '' };
  return <div className="stack">{checks.map((c, i) => <div key={i} className="row gap-s"><Badge tone={tone[c.level] ?? ''}>{c.level === 'block' ? 'Fix' : c.level === 'warn' ? 'Check' : 'Note'}</Badge><span className="small">{c.text}</span></div>)}</div>;
}

// ================================================================== 5. settlement statement and exit letters (inside the settlement panel)
export function SettlementLetters({ userId, status, confirm }: { userId: string; status: string; confirm: boolean }) {
  const q = useFetch(() => api.get('/api/hr/payx/settlements-letters').then((r) => (r.data as any[]).find((x) => x.user_id === userId) ?? null), [userId]); const { busy, run } = useAction();
  const [out, setOut] = useState<any>(null);
  return <div className="card card-pad" style={{ background: '#f8fafc' }}><b>Statement and exit letters</b>
    <div className="row gap-s wrap" style={{ marginTop: 6 }}>
      <button className="btn sm" disabled={busy} onClick={() => void run(() => api.getFile(`/api/hr/payx/settlements/${userId}/pdf`, 'full-and-final.pdf'))}>Settlement statement PDF{status === 'draft' ? ' (draft)' : ''}</button>
      {confirm && ['approved', 'paid'].includes(status) && <button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/hr/payx/settlements/${userId}/exit-letters`); setOut(r.data); q.reload(); })}>Issue settlement, relieving and experience letters</button>}
    </div>
    <Async q={q} rows={1}>{(x: any) => x ? <div className="muted small" style={{ marginTop: 4 }}>Issued: {[x.statement_letter_id && 'settlement', x.letter_id && 'relieving', x.experience_letter_id && 'experience'].filter(Boolean).join(', ') || 'none yet'}. They are in the employee's letters.</div> : null}</Async>
    {out && <div className="small" style={{ marginTop: 4 }}>{out.issued.length ? `Issued now: ${out.issued.map((i: any) => i.kind).join(', ')}.` : 'Nothing new to issue.'} {out.skipped.map((s: any) => `${s.kind}: ${s.reason}`).join(' ')}</div>}
    {status === 'draft' && <div className="muted small">Letters can be issued once the owner or admin approves the settlement.</div>}
  </div>;
}

// ================================================================== 6. timesheets (HR)
export function HrTimesheets() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const [tab, setTab] = useState<'approve' | 'report' | 'rates'>('approve');
  return <>
    <HrBand title="Timesheets" sub="Time staff log against workshops, partner schools, batches and internal work. Approved time is priced at each person's hourly cost; billable time at the school's rate." />
    <Tabs tabs={[{ id: 'approve', label: 'To approve' }, { id: 'report', label: 'Cost and billing' }, { id: 'rates', label: 'Billing rates' }]} value={tab} onChange={setTab} />
    {tab === 'approve' && <TsApprove manage={manage} />}{tab === 'report' && <TsReport />}{tab === 'rates' && <BillRates manage={manage} />}
  </>;
}
function TsApprove({ manage }: { manage: boolean }) {
  const [status, setStatus] = useState<'submitted' | 'approved' | 'rejected'>('submitted'); const [from, setFrom] = useState(`${thisMonth()}-01`); const [to, setTo] = useState(todayYmd());
  const q = useFetch(() => api.get(`/api/hr/timex/timesheets?status=${status}&from=${from}&to=${to}`).then((r) => r.data), [status, from, to]);
  const [sel, setSel] = useState<string[]>([]); const { busy, run } = useAction(); const toast = useToast();
  const decide = (decision: 'approved' | 'rejected') => run(async () => { const r = await api.post('/api/hr/timex/timesheets/decide', { ids: sel, decision }); setSel([]); q.reload(); toast(`${r.data.decided} entr${r.data.decided === 1 ? 'y' : 'ies'} ${decision}.${r.data.note ? ` ${r.data.note}` : ''}`); });
  return <div className="stack">
    <div className="row gap-s wrap"><select className="input" style={{ width: 170 }} value={status} onChange={(e) => { setStatus(e.target.value as any); setSel([]); }} aria-label="Status"><option value="submitted">Waiting</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select>
      <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
      {manage && status === 'submitted' && <><button className="btn primary" style={red} disabled={busy || !sel.length} onClick={() => void decide('approved')}>Approve {sel.length || ''}</button><button className="btn" disabled={busy || !sel.length} onClick={() => void decide('rejected')}>Reject</button></>}</div>
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="⏱️" title="No entries" compact /> : <div className="card card-pad"><table className="t"><thead><tr>{manage && status === 'submitted' && <th><input type="checkbox" aria-label="Select all" checked={sel.length === rows.length} onChange={(e) => setSel(e.target.checked ? rows.map((r) => r.id) : [])} /></th>}<th>Person</th><th>Date</th><th>Work</th><th className="right">Time</th><th>Billable</th></tr></thead><tbody>
      {rows.map((t) => <tr key={t.id}>{manage && status === 'submitted' && <td><input type="checkbox" aria-label="Select" checked={sel.includes(t.id)} onChange={(e) => setSel(e.target.checked ? [...sel, t.id] : sel.filter((x) => x !== t.id))} /></td>}
        <td>{t.full_name}</td><td>{fmtDate(t.work_date)}</td><td>{t.label}<div className="muted small">{t.project_kind}{t.note ? ` · ${t.note}` : ''}</div></td><td className="right">{hrs(t.minutes)}</td><td>{t.billable ? <Badge tone="ok">yes</Badge> : ''}</td></tr>)}</tbody></table></div>}</Async></div>;
}
function TsReport() {
  const [from, setFrom] = useState(`${thisMonth()}-01`); const [to, setTo] = useState(todayYmd()); const q = useFetch(() => api.get(`/api/hr/timex/timesheets/report?from=${from}&to=${to}`).then((r) => r.data), [from, to]);
  const T = ({ rows, first }: { rows: any[]; first: string }) => <table className="t"><thead><tr><th>{first}</th><th className="right">Hours</th><th className="right">Billable</th><th className="right">Cost</th><th className="right">Billing</th><th className="right">Pending</th></tr></thead><tbody>
    {rows.map((r) => <tr key={r.key}><td>{r.name}{r.unrated_minutes > 0 && <div className="small" style={{ color: '#b45309' }}>{hrs(r.unrated_minutes)} billable without a rate</div>}{r.unpriced_minutes > 0 && <div className="muted small">{hrs(r.unpriced_minutes)} without a salary to price it</div>}</td>
      <td className="right">{r.hours}</td><td className="right">{r.billable_hours}</td><td className="right">{fmtMoney(r.cost)}</td><td className="right">{fmtMoney(r.billing)}</td><td className="right">{r.pending_hours || ''}</td></tr>)}
    {!rows.length && <tr><td colSpan={6} className="muted">Nothing logged.</td></tr>}</tbody></table>;
  return <div className="stack"><div className="row gap-s"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" /></div>
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}><div><b>{d.totals.hours}</b><span>Approved hours</span></div><div><b>{fmtMoney(d.totals.cost)}</b><span>Cost of that time</span></div><div className="hl"><b>{fmtMoney(d.totals.billing)}</b><span>Billable value</span></div></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Per school</h3><T rows={d.schools} first="School" /></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Per project</h3><T rows={d.projects} first="Project" /></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Per person</h3><T rows={d.people} first="Person" /></div>
      {d.notes.map((n: string, i: number) => <p key={i} className="muted small" style={{ margin: 0 }}>{n}</p>)}</div>}</Async></div>;
}
function BillRates({ manage }: { manage: boolean }) {
  const p = useFetch(() => api.get('/api/hr/timex-me/timesheet-projects').then((r) => r.data), []); const q = useFetch(() => api.get('/api/hr/timex/bill-rates').then((r) => r.data), []);
  const { busy, run } = useAction(); const [vals, setVals] = useState<Record<string, string>>({});
  return <Async q={p}>{(proj: any) => <Async q={q}>{(rates: any[]) => {
    const rate = (k: string, id: string) => rates.find((r) => r.project_kind === k && r.project_id === id)?.rate;
    const row = (k: 'school' | 'workshop' | 'batch', id: string, name: string) => { const key = `${k}:${id}`; const cur = rate(k, id);
      return <tr key={key}><td>{name}</td><td className="right">{cur == null ? <span className="muted">none</span> : `${fmtMoney(cur)}/h`}</td>
        <td className="right">{manage && <div className="row gap-s" style={{ justifyContent: 'flex-end' }}><input className="input" style={{ width: 110 }} placeholder="₹ per hour" value={vals[key] ?? ''} onChange={(e) => setVals({ ...vals, [key]: num(e.target.value) })} />
          <button className="btn sm" disabled={busy || !vals[key]} onClick={() => void run(() => api.put('/api/hr/timex/bill-rates', { project_kind: k, project_id: id, rate: Number(vals[key]) }).then(q.reload), 'Saved')}>Set</button>
          {cur != null && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.put('/api/hr/timex/bill-rates', { project_kind: k, project_id: id, rate: null }).then(q.reload), 'Removed')}>Clear</button>}</div>}</td></tr>; };
    return <div className="card card-pad"><p className="muted small">A school's rate also applies to its workshops unless the workshop has its own.</p><table className="t"><thead><tr><th>School / workshop / batch</th><th className="right">Rate</th><th /></tr></thead><tbody>
      {proj.schools.map((s: any) => row('school', s.id, s.name))}{proj.workshops.map((w: any) => row('workshop', w.id, `${w.school_name}, ${fmtDate(w.workshop_date)}`))}{proj.batches.map((b: any) => row('batch', b.id, `Batch: ${b.name}`))}</tbody></table></div>;
  }}</Async>}</Async>;
}

// ================================================================== 7. extra time (HR)
export function HrExtraTime() {
  const [month, setMonth] = useState(thisMonth()); const q = useFetch(() => api.get(`/api/hr/timex/extra-time?month=${month}`).then((r) => r.data), [month]); const [open, setOpen] = useState<string | null>(null);
  return <>
    <HrBand title="Extra time" sub="Days attendance shows work beyond the shift, or on a holiday or week-off. Staff claim them as overtime or comp-off from their own page; you approve the claims under Approvals." />
    <div className="row gap-s" style={{ marginBottom: 10 }}><input className="input" style={{ width: 180 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" /></div>
    <Async q={q}>{(d: any) => !d.people.length ? <Empty icon="⏰" title="No extra time this month">{`Days with at least ${d.min_minutes} minutes beyond the shift appear here.`}</Empty> : <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Days</th><th>Not yet claimed</th><th /></tr></thead><tbody>
      {d.people.map((p: any) => <Fragment key={p.user_id}><tr><td><Person name={p.full_name} sub={p.employee_code} /></td><td>{p.days.length}</td><td>{p.unclaimed_days ? `${p.unclaimed_days} day(s), ${hrs(p.unclaimed_minutes)}` : <Badge tone="ok">all claimed</Badge>}</td>
        <td className="right"><button className="btn sm" onClick={() => setOpen(open === p.user_id ? null : p.user_id)}>{open === p.user_id ? 'Hide' : 'Days'}</button></td></tr>
        {open === p.user_id && <tr><td colSpan={4}><ExtraDays days={p.days} /></td></tr>}</Fragment>)}</tbody></table>
      {!d.overtime_paid && <p className="muted small">Overtime pay is off in HR settings, so only comp-offs (for holidays and week-offs) can be claimed.</p>}</div>}</Async>
  </>;
}
export function ExtraDays({ days, onClaim }: { days: any[]; onClaim?: (d: any) => React.ReactNode }) {
  return <table className="t"><thead><tr><th>Date</th><th>Worked</th><th>Shift</th><th>Extra</th><th>Claimed</th>{onClaim && <th />}</tr></thead><tbody>{days.map((x) => <tr key={x.date}><td>{fmtDate(x.date)}{x.off_day && <Badge tone="warn">holiday / off</Badge>}</td>
    <td>{hrs(x.worked_minutes)}</td><td>{x.off_day ? '—' : hrs(x.shift_minutes)}</td><td><b>{hrs(x.extra_minutes)}</b></td><td>{x.claimed.map((c: any, i: number) => <Badge key={i} tone={c.status === 'approved' ? 'ok' : ''}>{c.kind.replace('_', '-')} {c.status}</Badge>)}</td>{onClaim && <td className="right">{onClaim(x)}</td>}</tr>)}</tbody></table>;
}

// ================================================================== 8. multi-step approvals: inbox and rules
export function HrApprovalInbox() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [tab, setTab] = useState<'inbox' | 'rules'>('inbox');
  return <>
    <HrBand title="Approval chains" sub="Requests that need more than one approval, for example the reporting manager and then HR. Each approver is told when it is their turn; the employee is told once it is decided." />
    {manage && <Tabs tabs={[{ id: 'inbox', label: 'Waiting' }, { id: 'rules', label: 'Rules' }]} value={tab} onChange={setTab} />}
    {tab === 'inbox' ? <Inbox /> : <ChainRules />}
  </>;
}
function Inbox() {
  const q = useFetch(() => api.get('/api/hr/timex/approvals/inbox').then((r) => r.data), []); const [dec, setDec] = useState<any>(null); const { busy, run } = useAction(); const toast = useToast();
  return <><Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="✅" title="Nothing waiting in a chain">Requests without a chain rule are decided as before, under Approvals and Claims.</Empty> : <div className="card card-pad"><table className="t"><thead><tr><th>Request</th><th>From</th><th>Steps</th><th /></tr></thead><tbody>
    {rows.map((x) => <tr key={`${x.kind}:${x.id}`}><td><b>{x.kind_label}</b>: {x.summary}{x.detail && <div className="muted small">{x.detail}</div>}</td><td>{x.full_name}</td>
      <td>{x.steps.map((s: any) => <div key={s.step_no} className="small">{s.step_no}. {s.label} <Badge tone={s.status === 'approved' ? 'ok' : s.status === 'rejected' ? 'err' : s.status === 'skipped' ? '' : 'warn'}>{s.status}</Badge></div>)}</td>
      <td className="right">{x.mine ? <div className="row gap-s"><button className="btn sm primary" style={red} disabled={busy} onClick={() => setDec({ ...x, decision: 'approved', note: '' })}>Approve</button><button className="btn sm" disabled={busy} onClick={() => setDec({ ...x, decision: 'rejected', note: '' })}>Reject</button></div>
        : <span className="muted small">Waiting for the {x.waiting_for}</span>}</td></tr>)}</tbody></table></div>}</Async>
    {dec && <Modal title={`${dec.decision === 'approved' ? 'Approve' : 'Reject'}: ${dec.kind_label}`} onClose={() => setDec(null)} footer={<><button className="btn" onClick={() => setDec(null)}>Cancel</button>
      <button className="btn primary" style={red} disabled={busy || (dec.decision === 'rejected' && dec.note.trim().length < 2)} onClick={() => void run(async () => { const r = await api.post(`/api/hr/timex/approvals/${dec.kind}/${dec.id}/decide`, { decision: dec.decision, note: dec.note || null }); setDec(null); q.reload(); toast(decidedMsg(r.data, dec.decision)); })}>{dec.decision === 'approved' ? 'Approve this step' : 'Reject'}</button></>}>
      <p>{dec.full_name}: {dec.summary}</p><p className="muted small">Step {dec.step_no} of {dec.of}.{dec.decision === 'rejected' ? ' A rejection ends the request.' : dec.step_no === dec.of ? ' This is the last step: approving decides the request.' : ''}</p>
      <Field label={dec.decision === 'rejected' ? 'Reason (the employee sees it)' : 'Note (optional)'}><input className="input" maxLength={300} value={dec.note} onChange={(e) => setDec({ ...dec, note: e.target.value })} /></Field></Modal>}</>;
}
const KIND_L: Record<string, string> = { leave: 'Leave', claim: 'Expense claim', travel: 'Travel', request: 'Attendance request' };
const APPR_L: Record<string, string> = { manager: 'Reporting manager', hr: 'HR', owner: 'Owner / admin' };
function ChainRules() {
  const q = useFetch(() => api.get('/api/hr/timex/approval-rules').then((r) => r.data), []); const [f, setF] = useState({ kind: 'claim', threshold: '', steps: ['manager', 'hr'] as string[] }); const { busy, run } = useAction();
  const add = () => run(async () => { await api.post('/api/hr/timex/approval-rules', { kind: f.kind, steps: f.steps, ...(f.kind === 'leave' ? { min_days: Number(f.threshold || 0) } : { min_amount: Number(f.threshold || 0) }) }); q.reload(); }, 'Rule added');
  return <div className="stack">
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Add a rule</h3><div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}>
      <Field label="For"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KIND_L).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      {f.kind !== 'request' && <Field label={f.kind === 'leave' ? 'From how many days' : 'From amount, ₹'}><input className="input" style={{ width: 130 }} value={f.threshold} onChange={(e) => setF({ ...f, threshold: num(e.target.value) })} placeholder="0 = all" /></Field>}
      {[0, 1, 2].map((i) => <Field key={i} label={`Step ${i + 1}`}><select className="input" value={f.steps[i] ?? ''} onChange={(e) => { const s = [...f.steps]; if (e.target.value) s[i] = e.target.value; else s.splice(i); setF({ ...f, steps: s.filter(Boolean) }); }} disabled={i > f.steps.length}>
        {i > 0 && <option value="">—</option>}{Object.entries(APPR_L).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>)}
      <button className="btn primary" style={red} disabled={busy || !f.steps.length} onClick={() => void add()}>Add</button></div>
      <p className="muted small" style={{ marginBottom: 0 }}>The rule with the highest threshold a request reaches is used. A manager step is skipped when the person has no reporting manager. The owner / admin can decide any step.</p></div>
    <Async q={q}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>For</th><th>From</th><th>Steps</th><th>Active</th><th /></tr></thead><tbody>
      {rows.map((r) => <tr key={r.id}><td>{KIND_L[r.kind]}</td><td>{r.kind === 'leave' ? `${r.min_days ?? 0} day(s)` : r.kind === 'request' ? 'all' : fmtMoney(r.min_amount ?? 0)}</td><td>{r.steps.map((s: string) => APPR_L[s]).join(' → ')}</td><td>{r.active ? <Badge tone="ok">on</Badge> : <Badge>off</Badge>}</td>
        <td className="right"><button className="btn sm" disabled={busy} onClick={() => void run(() => api.patch(`/api/hr/timex/approval-rules/${r.id}`, { active: !r.active }).then(q.reload), r.active ? 'Switched off' : 'Switched on')}>{r.active ? 'Switch off' : 'Switch on'}</button></td></tr>)}
      {!rows.length && <tr><td colSpan={5} className="muted">No rules: every request is decided in one step, as before.</td></tr>}</tbody></table></div>}</Async></div>;
}

// ================================================================== 13. travel (HR)
const MODE_L: Record<string, string> = { bus: 'Bus', train: 'Train', flight: 'Flight', car: 'Car', bike: 'Bike', other: 'Other' };
export function TripRow({ t, children }: { t: any; children?: React.ReactNode }) {
  return <tr><td><b>{t.from_place} → {t.to_place}</b><div className="muted small">{t.purpose} · {MODE_L[t.mode]}</div></td><td>{fmtDate(t.depart_on)}{t.return_on !== t.depart_on && <> – {fmtDate(t.return_on)}</>}</td>
    <td className="right">{fmtMoney(t.estimate)}{t.advance_asked > 0 && <div className="muted small">advance {fmtMoney(t.advance_asked)}</div>}</td>
    <td>{t.advance_paid != null ? <Badge tone="ok">paid {fmtMoney(t.advance_paid)}</Badge> : '—'}</td><td className="right">{fmtMoney(t.claims.approved)}{t.claims.pending > 0 && <div className="muted small">{fmtMoney(t.claims.pending)} waiting</div>}</td>
    <td><StatusBadge s={t.status} />{t.decision_note && <div className="muted small">{t.decision_note}</div>}</td><td className="right">{children}</td></tr>;
}
export function HrTravel() {
  const { can } = useAuth(); const manage = can('hr:manage'); const confirm = can('hr:payroll_confirm');
  const [status, setStatus] = useState(''); const q = useFetch(() => api.get(`/api/hr/timex/travel${status ? `?status=${status}` : ''}`).then((r) => r.data), [status]);
  const [pay, setPay] = useState<any>(null); const [open, setOpen] = useState<any>(null); const { busy, run } = useAction(); const toast = useToast();
  return <>
    <HrBand title="Travel and advances" sub="Trips staff ask for, with an optional advance. Bills of the trip are added as claims; settling the trip takes the advance back with the next salary while the bills are paid with salary as usual." />
    <div className="row gap-s" style={{ marginBottom: 10 }}><select className="input" style={{ width: 180 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">{[['', 'All'], ['pending', 'Waiting'], ['approved', 'Approved'], ['settled', 'Settled'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="🧳" title="No trips" /> : <div className="card card-pad"><table className="t"><thead><tr><th>Trip</th><th>Dates</th><th className="right">Estimate</th><th>Advance</th><th className="right">Bills</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((t) => <Fragment key={t.id}><tr><td colSpan={7} style={{ paddingBottom: 0, border: 0 }}><b>{t.full_name}</b></td></tr><TripRow t={t}>
        <div className="row gap-s" style={{ justifyContent: 'flex-end' }}>
          {manage && t.status === 'pending' && <><button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/hr/timex/travel/${t.id}/decide`, { decision: 'approved' }); q.reload(); toast(decidedMsg(r.data, 'approved')); })}>Approve</button>
            <button className="btn sm" disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/hr/timex/travel/${t.id}/decide`, { decision: 'rejected' }); q.reload(); toast(decidedMsg(r.data, 'rejected')); })}>Reject</button></>}
          {confirm && t.status === 'approved' && t.advance_asked > 0 && t.advance_paid == null && <button className="btn sm" onClick={() => setPay({ ...t, amount: String(t.advance_asked), paid_on: todayYmd(), reference: '' })}>Pay advance</button>}
          {manage && t.status === 'approved' && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/hr/timex/travel/${t.id}/settle`, {}); q.reload(); toast(`Settled. Bills ${fmtMoney(r.data.bills)}${r.data.advance ? `, advance ${fmtMoney(r.data.advance)} taken back in ${r.data.recovery_month}` : ''}.`); })}>Settle</button>}
          <button className="btn sm" onClick={() => setOpen(t)}>Bills</button></div></TripRow></Fragment>)}</tbody></table></div>}</Async>
    {pay && <Modal title={`Pay the advance to ${pay.full_name}`} onClose={() => setPay(null)} footer={<><button className="btn" onClick={() => setPay(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy || pay.reference.trim().length < 2 || !Number(pay.amount)} onClick={() => void run(async () => { await api.post(`/api/hr/timex/travel/${pay.id}/pay-advance`, { amount: Number(pay.amount), paid_on: pay.paid_on, reference: pay.reference }); setPay(null); q.reload(); }, 'Advance recorded')}>Record payment</button></>}>
      <p className="muted small">Pay it from your bank first, then record it here.</p>
      <div className="row gap-s"><Field label="Amount, ₹"><input className="input" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: num(e.target.value) })} /></Field><Field label="Paid on"><input className="input" type="date" max={todayYmd()} value={pay.paid_on} onChange={(e) => setPay({ ...pay, paid_on: e.target.value })} /></Field></div>
      <Field label="Bank / UPI reference"><input className="input" maxLength={80} value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></Field></Modal>}
    {open && <TripBills id={open.id} onClose={() => setOpen(null)} />}
  </>;
}
function TripBills({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/hr/timex/travel/${id}`).then((r) => r.data), [id]); const { run } = useAction();
  return <Modal wide title="Bills of the trip" onClose={onClose}><Async q={q}>{(t: any) => <div className="stack">
    <p className="small">{t.full_name}: {t.from_place} → {t.to_place}. Advance paid {t.advance_paid == null ? '—' : fmtMoney(t.advance_paid)}; approved bills {fmtMoney(t.claims.approved)}.</p>
    {t.approval && <p className="muted small">Approval: {t.approval.steps.map((s: any) => `${s.label} ${s.status}`).join(' → ')}</p>}
    <table className="t"><thead><tr><th>Bill</th><th>Date</th><th className="right">Amount</th><th>Status</th><th /></tr></thead><tbody>{t.claim_list.map((c: any) => <tr key={c.id}><td>{c.category}<div className="muted small">{c.description}</div></td><td>{fmtDate(c.spent_on)}</td><td className="right">{fmtMoney(c.amount)}</td><td><StatusBadge s={c.status} /></td>
      <td className="right">{c.receipt_file_id && <button className="btn sm" onClick={() => void run(() => openHrFile(c.receipt_file_id, 'bill'))}>Bill</button>}</td></tr>)}
      {!t.claim_list.length && <tr><td colSpan={5} className="muted">No bills added yet. Staff add them as claims and choose the trip.</td></tr>}</tbody></table>
    {t.status === 'settled' && <p className="small"><Badge tone="ok">Settled</Badge> {t.settle_note}</p>}</div>}</Async></Modal>;
}

// ================================================================== 18. substitutes (HR)
export function HrSubstitutes() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [status, setStatus] = useState('');
  const q = useFetch(() => api.get(`/api/hr/timex/substitutes${status ? `?status=${status}` : ''}`).then((r) => r.data), [status]); const [pick, setPick] = useState<any>(null); const { busy, run } = useAction();
  const TONE: Record<string, string> = { open: 'warn', filled: 'ok', none_found: 'err', cancelled: '' };
  return <>
    <HrBand title="Substitutes" sub="When a trainer's leave is approved, their classes and workshops in those days are offered to up to three free trainers with the skills the course needs. The first to accept takes it; for a class they can open the batch until it is over." />
    <div className="row gap-s" style={{ marginBottom: 10 }}><select className="input" style={{ width: 200 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">{[['', 'Last 30 days and later'], ['open', 'Waiting for an answer'], ['none_found', 'Nobody found'], ['filled', 'Filled'], ['cancelled', 'Closed']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="🔁" title="Nothing to cover">When a trainer's leave is approved, their classes appear here.</Empty> : <div className="card card-pad"><table className="t"><thead><tr><th>Class / workshop</th><th>Date</th><th>On leave</th><th>Offered to</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((n) => <tr key={n.id}><td>{n.title}</td><td>{fmtDate(n.work_date)}</td><td>{n.absent_name}</td>
        <td className="small">{n.offers.map((o: any) => <div key={o.id}>{o.full_name} <Badge tone={o.status === 'accepted' ? 'ok' : o.status === 'declined' ? 'err' : ''}>{o.status}</Badge></div>)}{!n.offers.length && '—'}</td>
        <td><Badge tone={TONE[n.status] ?? ''}>{n.status.replace('_', ' ')}</Badge>{n.filled_name && <div className="muted small">{n.filled_name}</div>}</td>
        <td className="right">{manage && <div className="row gap-s" style={{ justifyContent: 'flex-end' }}>
          {['open', 'none_found'].includes(n.status) && <><button className="btn sm" onClick={() => setPick(n)}>Offer to…</button><button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/timex/substitutes/${n.id}/cancel`).then(q.reload), 'Closed')}>Close</button></>}
          {n.status === 'filled' && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/timex/substitutes/${n.id}/undo`).then(q.reload), 'Given back to the original trainer')}>Undo</button>}</div>}</td></tr>)}</tbody></table></div>}</Async>
    {pick && <Candidates need={pick} onClose={() => setPick(null)} onDone={q.reload} />}
  </>;
}
function Candidates({ need, onClose, onDone }: { need: any; onClose: () => void; onDone: () => void }) {
  const q = useFetch(() => api.get(`/api/hr/timex/substitutes/${need.id}/candidates`).then((r) => r.data), [need.id]); const { busy, run } = useAction();
  return <Modal wide title={`Who can take ${need.title}?`} onClose={onClose}><Async q={q}>{(rows: any[]) => <table className="t"><thead><tr><th>Trainer</th><th>Skills for the course</th><th>Free?</th><th /></tr></thead><tbody>
    {rows.map((c) => <tr key={c.user_id}><td>{c.full_name}</td><td className="small">{c.fit?.needed ? `${c.fit.met} of ${c.fit.needed}${c.fit.missing.length ? ` · missing ${c.fit.missing.join(', ')}` : ''}${c.fit.expired.length ? ` · expired ${c.fit.expired.join(', ')}` : ''}` : 'no skills set for the course'}</td>
      <td>{c.busy.length ? <span className="small" style={{ color: '#b45309' }}>{c.busy.join('; ')}</span> : <Badge tone="ok">free</Badge>}</td>
      <td className="right"><button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/hr/timex/substitutes/${need.id}/offer`, { user_id: c.user_id }); onDone(); onClose(); }, `Offered to ${c.full_name}`)}>Offer</button></td></tr>)}</tbody></table>}</Async></Modal>;
}

// ================================================================== 9. OKRs (HR, managers and staff)
function OkrNode({ o, depth, onChange, period }: { o: any; depth: number; onChange: () => void; period: { from: string; to: string; label: string } }) {
  const [kr, setKr] = useState(false); const [child, setChild] = useState(false); const [chk, setChk] = useState<any>(null); const { busy, run } = useAction();
  const LV: Record<string, string> = { company: 'Company', team: 'Team', personal: 'Personal' };
  return <div style={{ marginLeft: depth * 18, borderLeft: depth ? '2px solid #e5e7eb' : undefined, paddingLeft: depth ? 10 : 0, marginBottom: 8 }}>
    <div className="card card-pad"><div className="row gap-s wrap" style={{ justifyContent: 'space-between' }}><div><Badge>{LV[o.level]}</Badge> <b>{o.title}</b>{o.owner_name && <span className="muted small"> · {o.owner_name}</span>}{o.department && <span className="muted small"> · {o.department}</span>}
      {o.status !== 'active' && <Badge tone={o.status === 'done' ? 'ok' : ''}>{o.status}</Badge>}</div>
      <div className="row gap-s"><b>{o.progress}%</b><button className="btn sm" onClick={() => setKr(true)}>Key result</button>{o.level !== 'personal' && <button className="btn sm" onClick={() => setChild(true)}>Objective under it</button>}
        <button className="btn sm" disabled={busy} onClick={() => void run(() => api.put(`/api/hr/grow/okrs/${o.id}`, { title: o.title, description: o.description, parent_id: o.parent_id, status: o.status === 'done' ? 'active' : 'done' }).then(onChange), 'Saved')}>{o.status === 'done' ? 'Reopen' : 'Mark done'}</button>
        <button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/grow/okrs/${o.id}`).then(onChange), 'Removed')}>Remove</button></div></div>
      <div style={{ height: 6, background: '#f1f5f9', borderRadius: 3, margin: '6px 0' }}><div style={{ width: `${o.progress}%`, height: 6, background: HR_RED, borderRadius: 3 }} /></div>
      {o.key_results.map((k: any) => <div key={k.id} className="row gap-s small" style={{ justifyContent: 'space-between', padding: '3px 0' }}><span>• {k.title}: {k.current_value} of {k.target_value}{k.unit ? ` ${k.unit}` : ''} ({k.progress}%)</span>
        <span className="row gap-s"><button className="btn sm" onClick={() => setChk({ ...k, value: String(k.current_value), note: '' })}>Update</button><button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/grow/key-results/${k.id}`).then(onChange), 'Removed')}>×</button></span></div>)}
      {!o.key_results.length && !o.children.length && <div className="muted small">Add key results to measure it.</div>}</div>
    {o.children.map((c: any) => <OkrNode key={c.id} o={c} depth={depth + 1} onChange={onChange} period={period} />)}
    {kr && <KrModal okrId={o.id} onClose={() => setKr(false)} onDone={onChange} />}
    {child && <OkrModal parent={o} period={period} onClose={() => setChild(false)} onDone={onChange} />}
    {chk && <Modal title={chk.title} onClose={() => setChk(null)} footer={<><button className="btn" onClick={() => setChk(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy || chk.value === ''} onClick={() => void run(async () => { await api.post(`/api/hr/grow/key-results/${chk.id}/check-in`, { value: Number(chk.value), note: chk.note || null }); setChk(null); onChange(); }, 'Updated')}>Save</button></>}>
      <div className="stack"><Field label={`Now (target ${chk.target_value}${chk.unit ? ` ${chk.unit}` : ''})`}><input className="input" inputMode="decimal" value={chk.value} onChange={(e) => setChk({ ...chk, value: e.target.value.replace(/[^\d.-]/g, '') })} /></Field>
        <Field label="Note (optional)"><input className="input" maxLength={300} value={chk.note} onChange={(e) => setChk({ ...chk, note: e.target.value })} /></Field></div></Modal>}
  </div>;
}
function KrModal({ okrId, onClose, onDone }: { okrId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: '', start_value: '0', target_value: '', unit: '', weight: '1' }); const { busy, run } = useAction();
  return <Modal title="Add a key result" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || f.title.trim().length < 3 || f.target_value === ''} onClick={() => void run(async () => { await api.post(`/api/hr/grow/okrs/${okrId}/key-results`, { title: f.title, start_value: Number(f.start_value || 0), target_value: Number(f.target_value), unit: f.unit || null, weight: Number(f.weight || 1) }); onDone(); onClose(); }, 'Added')}>Add</button></>}>
    <div className="stack"><Field label="Key result"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Workshops run" /></Field>
      <div className="row gap-s"><Field label="Start"><input className="input" value={f.start_value} onChange={(e) => setF({ ...f, start_value: e.target.value.replace(/[^\d.-]/g, '') })} /></Field><Field label="Target"><input className="input" value={f.target_value} onChange={(e) => setF({ ...f, target_value: e.target.value.replace(/[^\d.-]/g, '') })} /></Field>
        <Field label="Unit"><input className="input" maxLength={20} value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field><Field label="Weight 1–10"><input className="input" value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value.replace(/\D/g, '') })} /></Field></div></div></Modal>;
}
function OkrModal({ parent, period, onClose, onDone }: { parent: any | null; period: { from: string; to: string; label: string }; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth(); const manage = can('hr:manage');
  const levels = parent ? (parent.level === 'company' ? ['team', 'personal'] : ['personal']) : manage ? ['company', 'team', 'personal'] : ['personal'];
  const [f, setF] = useState({ level: levels[0]!, title: '', description: '', department: parent?.department ?? '', owner_user_id: '', period_label: period.label, period_from: period.from, period_to: period.to }); const { busy, run } = useAction();
  return <Modal title={parent ? `Objective under "${parent.title}"` : 'New objective'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || f.title.trim().length < 3} onClick={() => void run(async () => {
    await api.post('/api/hr/grow/okrs', { ...f, parent_id: parent?.id ?? null, description: f.description || null, department: f.department || null, owner_user_id: f.owner_user_id || null }); onDone(); onClose(); }, 'Added')}>Add</button></>}>
    <div className="stack"><Field label="Level"><select className="input" value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })}>{levels.map((l) => <option key={l} value={l}>{l}</option>)}</select></Field>
      <Field label="Objective"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      {f.level === 'team' && <Field label="Team (department)"><input className="input" value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field>}
      {f.level !== 'company' && (manage || f.level === 'personal') && <StaffSelect label={f.level === 'personal' ? 'Whose (empty = mine)' : 'Owner (optional)'} value={f.owner_user_id} onChange={(v) => setF({ ...f, owner_user_id: v })} />}
      <div className="row gap-s"><Field label="Period"><input className="input" value={f.period_label} onChange={(e) => setF({ ...f, period_label: e.target.value })} /></Field><Field label="From"><input className="input" type="date" value={f.period_from} onChange={(e) => setF({ ...f, period_from: e.target.value })} /></Field><Field label="To"><input className="input" type="date" value={f.period_to} onChange={(e) => setF({ ...f, period_to: e.target.value })} /></Field></div></div></Modal>;
}
export function HrOkrs() {
  const y = todayYmd().slice(0, 4); const [period, setPeriod] = useState({ from: `${y}-01-01`, to: `${y}-12-31`, label: y }); const [add, setAdd] = useState(false);
  const q = useFetch(() => api.get(`/api/hr/grow/okrs?from=${period.from}&to=${period.to}`).then((r) => r.data), [period.from, period.to]);
  return <>
    <HrBand title="Objectives and key results" sub="Company objectives, the teams' objectives under them, and personal ones under those. Progress comes from the key results and rolls up. Personal objectives are seen by the person, their manager and HR, and appear next to their review." actions={<button className="btn primary" style={red} onClick={() => setAdd(true)}>New objective</button>} />
    <div className="row gap-s" style={{ marginBottom: 10 }}><input className="input" type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} aria-label="From" /><input className="input" type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} aria-label="To" /></div>
    <Async q={q}>{(d: any) => !d.tree.length ? <Empty icon="🎯" title="No objectives in this period" /> : <div>{d.tree.map((o: any) => <OkrNode key={o.id} o={o} depth={0} onChange={q.reload} period={period} />)}</div>}</Async>
    {add && <OkrModal parent={null} period={period} onClose={() => setAdd(false)} onDone={q.reload} />}
  </>;
}
/** Shown with a review: the person's own objectives in the review's period. */
export function ReviewOkrs({ reviewId }: { reviewId: string }) {
  const q = useFetch(() => api.get(`/api/hr/grow/okrs/review/${reviewId}`).then((r) => r.data), [reviewId]);
  return <Async q={q} rows={1}>{(d: any) => !d.objectives.length ? null : <div className="card card-pad" style={{ background: '#f8fafc' }}><b>Objectives in this period</b> <span className="muted small">average {d.average}%</span>
    {d.objectives.map((o: any) => <div key={o.id} className="small" style={{ marginTop: 4 }}>{o.title}: <b>{o.progress}%</b>{o.key_results.map((k: any) => <div key={k.id} className="muted" style={{ marginLeft: 12 }}>• {k.title}: {k.current_value} / {k.target_value}{k.unit ? ` ${k.unit}` : ''}</div>)}</div>)}</div>}</Async>;
}

// ================================================================== 10. 9-box and succession
export function HrNineBox() {
  const [tab, setTab] = useState<'grid' | 'roles'>('grid');
  return <>
    <HrBand title="Talent grid and succession" sub="Place people by performance and potential, and name back-ups for the roles you cannot afford to leave empty." />
    <Tabs tabs={[{ id: 'grid', label: '9-box grid' }, { id: 'roles', label: 'Key roles and back-ups' }]} value={tab} onChange={setTab} />
    {tab === 'grid' ? <NineBox /> : <KeyRoles />}
  </>;
}
function NineBox() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [period, setPeriod] = useState(todayYmd().slice(0, 4));
  const q = useFetch(() => api.get(`/api/hr/grow/nine-box?period=${encodeURIComponent(period)}`).then((r) => r.data), [period]); const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  const colour = (p: number, t: number) => (p + t >= 5 ? '#dcfce7' : p + t <= 3 ? '#fee2e2' : '#fef9c3');
  return <div className="stack"><div className="row gap-s"><Field label="Period"><input className="input" style={{ width: 140 }} value={period} onChange={(e) => setPeriod(e.target.value)} /></Field></div>
    <Async q={q}>{(d: any) => <div className="stack">
      <div style={{ display: 'grid', gridTemplateColumns: '28px repeat(3, 1fr)', gap: 6 }}>
        {[3, 2, 1].map((pot) => <Fragment key={pot}><div className="muted small" style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)', textAlign: 'center' }}>{pot === 3 ? 'High' : pot === 2 ? 'Medium' : 'Low'} potential</div>
          {[1, 2, 3].map((perf) => { const g = d.grid.find((x: any) => x.performance === perf && x.potential === pot);
            return <div key={perf} className="card card-pad" style={{ background: colour(perf, pot), minHeight: 90 }}><b className="small">{g.label}</b>{g.people.map((p: any) => <div key={p.user_id} className="small">{p.full_name}</div>)}</div>; })}</Fragment>)}
        <div /><div className="muted small center">Low performance</div><div className="muted small center">Medium</div><div className="muted small center">High performance</div></div>
      <p className="muted small">{d.note} {d.not_rated ? `${d.not_rated} not placed yet.` : ''}</p>
      <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Last review</th><th>Placed</th><th /></tr></thead><tbody>
        {d.rows.map((r: any) => <tr key={r.user_id}><td><Person name={r.full_name} sub={[r.designation, r.department].filter(Boolean).join(' · ')} /></td><td>{r.last_review_rating ?? '—'}</td><td>{r.box ?? <span className="muted">not yet</span>}</td>
          <td className="right">{manage && <button className="btn sm" onClick={() => setEdit({ ...r, performance: r.performance ?? r.suggested_performance ?? 2, potential: r.potential ?? 2, note: r.note ?? '' })}>Place</button>}</td></tr>)}</tbody></table></div>
      {edit && <Modal title={edit.full_name} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy} onClick={() => void run(async () => { await api.put('/api/hr/grow/nine-box', { user_id: edit.user_id, period, performance: Number(edit.performance), potential: Number(edit.potential), note: edit.note || null }); setEdit(null); q.reload(); }, 'Placed')}>Save</button></>}>
        <div className="stack">{edit.suggested_performance && <p className="muted small">The last review rating ({edit.last_review_rating}) suggests performance {['', 'low', 'medium', 'high'][edit.suggested_performance]}.</p>}
          <div className="row gap-s">{(['performance', 'potential'] as const).map((k) => <Field key={k} label={k === 'performance' ? 'Performance' : 'Potential'}><select className="input" value={edit[k]} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })}><option value={1}>Low</option><option value={2}>Medium</option><option value={3}>High</option></select></Field>)}</div>
          <Field label="Note"><input className="input" maxLength={500} value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field></div></Modal>}
    </div>}</Async></div>;
}
function KeyRoles() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/grow/key-roles').then((r) => r.data), []); const [edit, setEdit] = useState<any>(null); const [succ, setSucc] = useState<any>(null); const { busy, run } = useAction();
  const RD: Record<string, string> = { now: 'Ready now', '1_2_years': 'In 1–2 years', later: 'Later' };
  return <div className="stack">{manage && <div><button className="btn primary" style={red} onClick={() => setEdit({ title: '', department: '', holder_user_id: '', risk: 'medium', note: '' })}>Add a key role</button></div>}
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="🪑" title="No key roles yet" /> : <div className="card card-pad"><table className="t"><thead><tr><th>Role</th><th>In it now</th><th>Risk</th><th>Back-ups</th><th /></tr></thead><tbody>
      {rows.map((r) => <tr key={r.id}><td><b>{r.title}</b><div className="muted small">{r.department}</div></td><td>{r.holder_name ?? '—'}</td><td><Badge tone={r.risk === 'high' ? 'err' : r.risk === 'medium' ? 'warn' : ''}>{r.risk}</Badge></td>
        <td className="small">{r.successors.map((s: any) => <div key={s.id}>{s.full_name}: {RD[s.readiness]} {manage && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/grow/successors/${s.id}`).then(q.reload), 'Removed')}>×</button>}</div>)}
          {r.bench === 'none' && <Badge tone="err">no back-up</Badge>}</td>
        <td className="right">{manage && <div className="row gap-s"><button className="btn sm" onClick={() => setSucc({ role: r, user_id: '', readiness: '1_2_years' })}>Add back-up</button><button className="btn sm" onClick={() => setEdit({ ...r, department: r.department ?? '', holder_user_id: r.holder_user_id ?? '', note: r.note ?? '' })}>Edit</button></div>}</td></tr>)}</tbody></table></div>}</Async>
    {edit && <Modal title={edit.id ? 'Edit key role' : 'Add a key role'} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button>
      {edit.id && <button className="btn" disabled={busy} onClick={() => void run(async () => { await api.del(`/api/hr/grow/key-roles/${edit.id}`); setEdit(null); q.reload(); }, 'Removed')}>Remove</button>}
      <button className="btn primary" style={red} disabled={busy || edit.title.trim().length < 2} onClick={() => void run(async () => { const b = { title: edit.title, department: edit.department || null, holder_user_id: edit.holder_user_id || null, risk: edit.risk, note: edit.note || null }; if (edit.id) await api.put(`/api/hr/grow/key-roles/${edit.id}`, b); else await api.post('/api/hr/grow/key-roles', b); setEdit(null); q.reload(); }, 'Saved')}>Save</button></>}>
      <div className="stack"><Field label="Role"><input className="input" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field><Field label="Department"><input className="input" value={edit.department} onChange={(e) => setEdit({ ...edit, department: e.target.value })} /></Field>
        <StaffSelect label="In the role now" value={edit.holder_user_id} onChange={(v) => setEdit({ ...edit, holder_user_id: v })} />
        <Field label="Risk if they leave"><select className="input" value={edit.risk} onChange={(e) => setEdit({ ...edit, risk: e.target.value })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field></div></Modal>}
    {succ && <Modal title={`Back-up for ${succ.role.title}`} onClose={() => setSucc(null)} footer={<><button className="btn" onClick={() => setSucc(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy || !succ.user_id} onClick={() => void run(async () => { await api.post(`/api/hr/grow/key-roles/${succ.role.id}/successors`, { user_id: succ.user_id, readiness: succ.readiness }); setSucc(null); q.reload(); }, 'Added')}>Add</button></>}>
      <div className="stack"><StaffSelect value={succ.user_id} onChange={(v) => setSucc({ ...succ, user_id: v })} /><Field label="Ready"><select className="input" value={succ.readiness} onChange={(e) => setSucc({ ...succ, readiness: e.target.value })}>{Object.entries(RD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field></div></Modal>}
  </div>;
}

// ================================================================== 11. headcount plan
export function HrHeadcount() {
  const { can } = useAuth(); const manage = can('hr:manage'); const confirm = can('hr:payroll_confirm'); const [fy, setFy] = useState(fyNow());
  const q = useFetch(() => api.get(`/api/hr/grow/headcount?fy=${fy}`).then((r) => r.data), [fy]); const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  return <>
    <HrBand title="Headcount plan" sub="Approved positions and pay budget per department for the year. With the rule on, a job opening can be opened only within its department's approved plan." />
    <div className="row gap-s" style={{ marginBottom: 10 }}><select className="input" style={{ width: 150 }} value={fy} onChange={(e) => setFy(e.target.value)} aria-label="Financial year">{fyList().map((x) => <option key={x} value={x}>FY {x}</option>)}</select>
      {manage && <button className="btn primary" style={red} onClick={() => setEdit({ department: '', positions: '', budget: '', note: '' })}>Plan a department</button>}</div>
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="card card-pad row gap-s" style={{ justifyContent: 'space-between' }}><span>{d.enforce ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>} Openings must stay within the approved plan</span>
        {manage && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.put('/api/hr/grow/headcount-rule', { enforce: !d.enforce }).then(q.reload), 'Saved')}>{d.enforce ? 'Switch off' : 'Switch on'}</button>}</div>
      <div className="card card-pad"><table className="t"><thead><tr><th>Department</th><th className="right">Planned</th><th className="right">In place</th><th className="right">Open openings</th><th className="right">Still free</th><th className="right">Pay now / budget (year)</th><th>Status</th><th /></tr></thead><tbody>
        {d.rows.map((r: any) => <tr key={r.department ?? '-'}><td>{r.department ?? <span className="muted">No department</span>}</td><td className="right">{r.positions ?? '—'}</td><td className="right">{r.filled}</td><td className="right">{r.open_openings}</td>
          <td className="right">{r.available == null ? '—' : <b style={{ color: r.available < 0 ? '#b91c1c' : undefined }}>{r.available}</b>}</td>
          <td className="right">{fmtMoney(r.current_yearly_pay)}{r.budget != null && <> / {fmtMoney(r.budget)}</>}{r.over_budget && <div><Badge tone="err">over budget</Badge></div>}</td>
          <td>{r.status ? <StatusBadge s={r.status} /> : <span className="muted small">no plan</span>}</td>
          <td className="right"><div className="row gap-s">{confirm && r.status === 'proposed' && <button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(() => api.post(`/api/hr/grow/headcount/${r.id}/approve`).then(q.reload), 'Approved')}>Approve</button>}
            {manage && r.department && <button className="btn sm" onClick={() => setEdit({ department: r.department, positions: String(r.positions ?? r.filled), budget: r.budget == null ? '' : String(r.budget), note: r.note ?? '' })}>{r.id ? 'Change' : 'Plan'}</button>}</div></td></tr>)}</tbody></table>
        <p className="muted small" style={{ marginBottom: 0 }}>{d.note} A changed plan goes back to "proposed" until the owner or admin approves it again.</p></div>
    </div>}</Async>
    {edit && <Modal title="Headcount plan" onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy || !edit.department.trim() || edit.positions === ''} onClick={() => void run(async () => { await api.put('/api/hr/grow/headcount', { fy, department: edit.department.trim(), positions: Number(edit.positions), budget: edit.budget === '' ? null : Number(edit.budget), note: edit.note || null }); setEdit(null); q.reload(); }, 'Saved, waiting for approval')}>Save</button></>}>
      <div className="stack"><Field label="Department (as on the employee records)"><input className="input" value={edit.department} onChange={(e) => setEdit({ ...edit, department: e.target.value })} /></Field>
        <div className="row gap-s"><Field label="Positions"><input className="input" inputMode="numeric" value={edit.positions} onChange={(e) => setEdit({ ...edit, positions: e.target.value.replace(/\D/g, '') })} /></Field><Field label="Yearly pay budget, ₹ (optional)"><input className="input" value={edit.budget} onChange={(e) => setEdit({ ...edit, budget: num(e.target.value) })} /></Field></div>
        <Field label="Note"><input className="input" maxLength={300} value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field></div></Modal>}
  </>;
}

// ================================================================== 12. skills and certificates
export function HrSkills() {
  const [tab, setTab] = useState<'people' | 'catalogue' | 'courses' | 'suggest'>('people');
  return <>
    <HrBand title="Skills and certificates" sub="What each trainer can teach, with certificates and their expiry. Courses list the skills they need, so substitutes and new batches go to trainers who have them." />
    <Tabs tabs={[{ id: 'people', label: 'People' }, { id: 'catalogue', label: 'Skills list' }, { id: 'courses', label: 'Skills per course' }, { id: 'suggest', label: 'Trainer for a batch' }]} value={tab} onChange={setTab} />
    {tab === 'people' && <PeopleSkills />}{tab === 'catalogue' && <SkillCatalogue />}{tab === 'courses' && <CourseSkills />}{tab === 'suggest' && <SuggestTrainer />}
  </>;
}
function PeopleSkills() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/grow/people-skills').then((r) => r.data), []); const exp = useFetch(() => api.get('/api/hr/grow/skills/expiring?days=60').then((r) => r.data), []);
  const [add, setAdd] = useState(false); const { busy, run } = useAction(); const EXP: Record<string, string> = { expired: 'err', soon: 'warn', ok: 'ok' };
  return <div className="stack">
    <Async q={exp} rows={1}>{(rows: any[]) => rows.length > 0 ? <Note>{rows.length} certificate(s) expire within 60 days or have expired: {rows.map((r) => `${r.full_name} (${r.skill}, ${fmtDate(r.expires_on)})`).join('; ')}.</Note> : null}</Async>
    {manage && <div><button className="btn primary" style={red} onClick={() => setAdd(true)}>Add a skill for someone</button></div>}
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="🛠️" title="No skills recorded">Trainers add their own under My skills, or HR adds them here.</Empty> : <div className="card card-pad"><table className="t"><thead><tr><th>Person</th><th>Skill</th><th>Level</th><th>Certificate</th><th>Expires</th><th>Checked</th><th /></tr></thead><tbody>
      {rows.map((p) => <tr key={`${p.user_id}:${p.skill_id}`}><td>{p.full_name}</td><td>{p.skill}<div className="muted small">{p.category}</div></td><td>{p.level}/5</td>
        <td>{p.cert_name ?? '—'}{p.cert_file_id && <> <button className="btn sm" onClick={() => void run(() => openHrFile(p.cert_file_id, `${p.skill}-certificate`))}>Open</button></>}</td>
        <td>{p.expires_on ? <Badge tone={EXP[p.expiry] ?? ''}>{fmtDate(p.expires_on)}</Badge> : '—'}</td><td>{p.verified ? <Badge tone="ok">by HR</Badge> : <span className="muted small">not yet</span>}</td>
        <td className="right">{manage && !p.verified && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post('/api/hr/grow/people-skills/verify', { user_id: p.user_id, skill_id: p.skill_id }).then(q.reload), 'Marked as checked')}>Mark checked</button>}</td></tr>)}</tbody></table></div>}</Async>
    {add && <SkillModal hr onClose={() => setAdd(false)} onDone={q.reload} />}
  </div>;
}
export function SkillModal({ hr, onClose, onDone, initial }: { hr?: boolean; onClose: () => void; onDone: () => void; initial?: any }) {
  const sk = useFetch(() => api.get('/api/hr/grow/skills').then((r) => r.data), []);
  const [f, setF] = useState({ user_id: '', skill_id: initial?.skill_id ?? '', level: String(initial?.level ?? 3), cert_name: initial?.cert_name ?? '', issued_on: initial?.issued_on ?? '', expires_on: initial?.expires_on ?? '' }); const { busy, run } = useAction();
  return <Modal title={initial ? `Update ${initial.skill}` : 'Add a skill'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !f.skill_id || (hr && !f.user_id)} onClick={() => void run(async () => {
    const b = { skill_id: f.skill_id, level: Number(f.level), cert_name: f.cert_name || null, issued_on: f.issued_on || null, expires_on: f.expires_on || null };
    if (hr) await api.put('/api/hr/grow/people-skills', { ...b, user_id: f.user_id }); else await api.put('/api/hr/grow-me/skills', b); onDone(); onClose(); }, 'Saved')}>Save</button></>}>
    <div className="stack">{hr && <StaffSelect value={f.user_id} onChange={(v) => setF({ ...f, user_id: v })} />}
      <Field label="Skill"><Async q={sk} rows={1}>{(rows: any[]) => <select className="input" value={f.skill_id} disabled={!!initial} onChange={(e) => setF({ ...f, skill_id: e.target.value })}><option value="">Choose…</option>{rows.map((s) => <option key={s.id} value={s.id}>{s.name}{s.category ? ` (${s.category})` : ''}</option>)}</select>}</Async></Field>
      <Field label="Level"><select className="input" value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}: {['beginner', 'basic', 'good', 'strong', 'expert'][n - 1]}</option>)}</select></Field>
      <Field label="Certificate (optional)"><input className="input" maxLength={160} value={f.cert_name} onChange={(e) => setF({ ...f, cert_name: e.target.value })} placeholder="e.g. Red Cross first aid" /></Field>
      <div className="row gap-s"><Field label="Issued on"><input className="input" type="date" value={f.issued_on} onChange={(e) => setF({ ...f, issued_on: e.target.value })} /></Field><Field label="Expires on"><input className="input" type="date" value={f.expires_on} onChange={(e) => setF({ ...f, expires_on: e.target.value })} /></Field></div>
      {!hr && <p className="muted small">HR checks what you add. Upload the certificate after saving.</p>}</div></Modal>;
}
function SkillCatalogue() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/grow/skills').then((r) => r.data), []); const [f, setF] = useState({ name: '', category: '' }); const { busy, run } = useAction();
  return <div className="stack">{manage && <div className="card card-pad row gap-s wrap" style={{ alignItems: 'flex-end' }}><Field label="Skill"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Arduino" /></Field><Field label="Group"><input className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="e.g. Robotics" /></Field>
    <button className="btn primary" style={red} disabled={busy || f.name.trim().length < 2} onClick={() => void run(async () => { await api.post('/api/hr/grow/skills', { name: f.name, category: f.category || null }); setF({ name: '', category: '' }); q.reload(); }, 'Added')}>Add</button></div>}
    <Async q={q}>{(rows: any[]) => <div className="card card-pad"><table className="t"><tbody>{rows.map((s) => <tr key={s.id}><td><b>{s.name}</b></td><td>{s.category ?? '—'}</td><td>{s.people} person(s)</td><td className="right">{manage && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/grow/skills/${s.id}`).then(q.reload), 'Removed')}>Remove</button>}</td></tr>)}
      {!rows.length && <tr><td className="muted">No skills yet.</td></tr>}</tbody></table></div>}</Async></div>;
}
function CourseSkills() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/grow/courses').then((r) => r.data), []); const sk = useFetch(() => api.get('/api/hr/grow/skills').then((r) => r.data), []);
  const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  return <Async q={q}>{(rows: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Course</th><th>Skills it needs</th><th /></tr></thead><tbody>
    {rows.map((c) => <tr key={c.id}><td><b>{c.name}</b> <span className="muted small">{c.code}</span></td><td className="small">{c.skills.map((s: any) => `${s.name} (level ${s.min_level}+)`).join(', ') || <span className="muted">none set</span>}</td>
      <td className="right">{manage && <button className="btn sm" onClick={() => setEdit({ ...c, skills: c.skills.map((s: any) => ({ skill_id: s.skill_id, min_level: s.min_level })) })}>Set skills</button>}</td></tr>)}</tbody></table>
    {edit && <Modal title={`Skills for ${edit.name}`} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy} onClick={() => void run(async () => { await api.put(`/api/hr/grow/courses/${edit.id}/skills`, { skills: edit.skills }); setEdit(null); q.reload(); }, 'Saved')}>Save</button></>}>
      <Async q={sk}>{(all: any[]) => <table className="t"><tbody>{all.map((s) => { const cur = edit.skills.find((x: any) => x.skill_id === s.id);
        return <tr key={s.id}><td><label><input type="checkbox" checked={!!cur} onChange={(e) => setEdit({ ...edit, skills: e.target.checked ? [...edit.skills, { skill_id: s.id, min_level: 3 }] : edit.skills.filter((x: any) => x.skill_id !== s.id) })} /> {s.name}</label></td>
          <td>{cur && <select className="input" value={cur.min_level} onChange={(e) => setEdit({ ...edit, skills: edit.skills.map((x: any) => (x.skill_id === s.id ? { ...x, min_level: Number(e.target.value) } : x)) })}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>level {n} or more</option>)}</select>}</td></tr>; })}</tbody></table>}</Async></Modal>}
  </div>}</Async>;
}
function SuggestTrainer() {
  const p = useFetch(() => api.get('/api/hr/timex-me/timesheet-projects').then((r) => r.data.batches as any[]), []); const [batch, setBatch] = useState('');
  const q = useFetch(() => (batch ? api.get(`/api/hr/grow/skills/suggest?batch_id=${batch}`).then((r) => r.data) : Promise.resolve(null)), [batch]);
  return <div className="stack"><Field label="Batch"><Async q={p} rows={1}>{(rows) => <select className="input" style={{ maxWidth: 360 }} value={batch} onChange={(e) => setBatch(e.target.value)}><option value="">Choose a batch…</option>{rows.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Async></Field>
    {batch && <Async q={q}>{(d: any) => d && <div className="card card-pad">{d.note && <p className="muted small">{d.note}</p>}<p className="small">The course needs {d.needs} skill(s). Checked against the next {d.candidates[0]?.classes_checked ?? 0} class(es).</p>
      <table className="t"><thead><tr><th>Trainer</th><th>Skills</th><th>Free for the classes</th><th>Classes this week</th></tr></thead><tbody>{d.candidates.map((c: any) => <tr key={c.user_id}><td>{c.full_name}{c.teaches_it && <Badge tone="ok">teaches it</Badge>}</td>
        <td className="small">{c.fit.needed ? `${c.fit.met} of ${c.fit.needed}${c.fit.missing.length ? ` · missing ${c.fit.missing.join(', ')}` : ''}${c.fit.expired.length ? ` · expired ${c.fit.expired.join(', ')}` : ''}` : '—'}</td>
        <td>{c.clashes ? <span className="small" style={{ color: '#b45309' }}>{c.clashes} clash(es): {c.clash_reasons.join('; ')}</span> : <Badge tone="ok">free</Badge>}</td><td>{c.load_this_week}</td></tr>)}</tbody></table></div>}</Async>}</div>;
}

// ================================================================== 15. milestones
export function HrMilestones() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/grow/milestones').then((r) => r.data), []); const { busy, run } = useAction(); const toast = useToast();
  return <>
    <HrBand title="Anniversaries and milestones" sub="Work anniversaries, 100 days in, and probation confirmations are posted to Recognition on the day, once each. A reward, if you set one, is added to the next salary that is still open." />
    <Async q={q}>{(d: any) => <div className="stack"><MilestoneForm d={d} manage={manage} onDone={q.reload} />
      {manage && d.on && <div><button className="btn" disabled={busy} onClick={() => void run(async () => { const r = await api.post('/api/hr/grow/milestones/run'); q.reload(); toast(`Posted ${r.data.posted} milestone(s)${r.data.rewards ? `, ${r.data.rewards} reward(s) added` : ''}.`); })}>Check today now</button> <span className="muted small">It also runs by itself every hour.</span></div>}
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Coming up (30 days)</h3>{d.upcoming.map((u: any) => <div key={u.full_name + u.join_date} className="small">{u.full_name}: joined {fmtDate(u.join_date)}</div>)}{!d.upcoming.length && <span className="muted small">No anniversaries.</span>}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Posted</h3><table className="t"><tbody>{d.recent.map((m: any, i: number) => <tr key={i}><td>{fmtDate(m.on_date)}</td><td>{m.full_name}</td><td>{m.kind === 'anniversary' ? 'Work anniversary' : m.kind === 'days_100' ? '100 days' : 'Confirmed'}</td><td>{m.reward ? `${fmtMoney(Number(m.reward))} with ${m.pay_month} salary` : ''}</td></tr>)}
        {!d.recent.length && <tr><td className="muted">Nothing yet.</td></tr>}</tbody></table></div></div>}</Async>
  </>;
}
function MilestoneForm({ d, manage, onDone }: { d: any; manage: boolean; onDone: () => void }) {
  const [on, setOn] = useState(!!d.on); const [rw, setRw] = useState<Record<string, string>>(Object.fromEntries(Object.entries(d.rewards ?? {}).map(([k, v]) => [k, String(v)]))); const { busy, run } = useAction();
  const keys = [['days_100', '100 days in'], ['confirmed', 'Probation confirmed'], ['1', '1 year'], ['3', '3 years'], ['5', '5 years'], ['10', '10 years'], ['every_year', 'Every other anniversary']];
  return <div className="card card-pad"><label className="row gap-s"><input type="checkbox" checked={on} disabled={!manage} onChange={(e) => setOn(e.target.checked)} /> Post milestones to Recognition</label>
    <p className="muted small">Optional reward added to salary as a bonus (leave empty for none):</p>
    <div className="row gap-s wrap">{keys.map(([k, l]) => <Field key={k} label={`${l}, ₹`}><input className="input" style={{ width: 120 }} disabled={!manage} value={rw[k!] ?? ''} onChange={(e) => setRw({ ...rw, [k!]: num(e.target.value) })} /></Field>)}</div>
    {manage && <button className="btn primary" style={red} disabled={busy} onClick={() => void run(() => api.put('/api/hr/grow/milestones', { on, rewards: Object.fromEntries(Object.entries(rw).filter(([, v]) => v !== '' && Number(v) > 0).map(([k, v]) => [k, Number(v)])) }).then(onDone), 'Saved')}>Save</button>}</div>;
}

// ================================================================== 16. exit interviews and attrition
export const EXIT_REASONS: Record<string, string> = { better_pay: 'Better pay elsewhere', growth: 'Growth / career', manager: 'Manager', relocation: 'Moving city', studies: 'Studies', health: 'Health', family: 'Family', workload: 'Workload', culture: 'Culture', contract_end: 'Contract ended', performance: 'Performance', other: 'Other' };
export function HrAttrition() {
  const today = todayYmd(); const [from, setFrom] = useState(`${Number(today.slice(0, 4)) - 1}${today.slice(4)}`); const [to, setTo] = useState(today);
  const q = useFetch(() => api.get(`/api/hr/grow/attrition?from=${from}&to=${to}`).then((r) => r.data), [from, to]); const ex = useFetch(() => api.get('/api/hr/grow/exit-interviews').then((r) => r.data), []);
  const Bars = ({ rows, label }: { rows: { key: string; exits: number }[]; label: (k: string) => string }) => { const max = Math.max(1, ...rows.map((r) => r.exits));
    return <div className="stack">{rows.map((r) => <div key={r.key} className="row gap-s small"><span style={{ width: 170 }}>{label(r.key)}</span><div style={{ flex: 1, background: '#f1f5f9', height: 10, borderRadius: 5 }}><div style={{ width: `${(r.exits / max) * 100}%`, background: HR_RED, height: 10, borderRadius: 5 }} /></div><b>{r.exits}</b></div>)}{!rows.length && <span className="muted small">None.</span>}</div>; };
  return <>
    <HrBand title="Exits and attrition" sub="Who left, why, from which team and under which manager, from the exit interviews. People fill the interview themselves once they resign, or HR records it." />
    <div className="row gap-s" style={{ marginBottom: 10 }}><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" /></div>
    <Async q={q}>{(a: any) => <div className="stack">
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}><div className="hl"><b>{a.attrition_percent ?? '—'}%</b><span>Attrition</span></div><div><b>{a.exits}</b><span>Left</span></div><div><b>{a.voluntary}</b><span>Chose to leave</span></div><div><b>{a.early_exits}</b><span>Left within a year</span></div><div><b>{a.no_interview}</b><span>No exit interview</span></div></div>
      <div className="row gap-s wrap" style={{ alignItems: 'stretch' }}>
        <div className="card card-pad" style={{ flex: 1, minWidth: 280 }}><h3 style={{ marginTop: 0 }}>Why</h3><Bars rows={a.by_reason} label={(k) => EXIT_REASONS[k] ?? k} /></div>
        <div className="card card-pad" style={{ flex: 1, minWidth: 280 }}><h3 style={{ marginTop: 0 }}>Department</h3><Bars rows={a.by_department} label={(k) => k} /></div>
        <div className="card card-pad" style={{ flex: 1, minWidth: 280 }}><h3 style={{ marginTop: 0 }}>Manager</h3><Bars rows={a.by_manager} label={(k) => k} /></div></div>
      <div className="card card-pad small">Would come back: yes {a.would_rejoin.yes} · maybe {a.would_rejoin.maybe} · no {a.would_rejoin.no}. Average ratings (1–5): {Object.entries(a.average_ratings).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}.<div className="muted">{a.note}</div></div>
    </div>}</Async>
    <Async q={ex}>{(rows: any[]) => <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Exit interviews</h3><table className="t"><thead><tr><th>Person</th><th>Reason</th><th>Would come back</th><th>To improve</th><th>Filled by</th></tr></thead><tbody>
      {rows.map((x) => <tr key={x.user_id}><td>{x.full_name}<div className="muted small">{x.department ?? ''}{x.exit_date ? ` · left ${fmtDate(x.exit_date)}` : ''}</div></td><td>{EXIT_REASONS[x.reason] ?? x.reason}{!x.voluntary && <Badge>not their choice</Badge>}</td><td>{x.would_rejoin ?? '—'}</td><td className="small">{x.improve ?? '—'}</td><td>{x.source === 'self' ? 'them' : 'HR'}</td></tr>)}
      {!rows.length && <tr><td colSpan={5} className="muted">None yet.</td></tr>}</tbody></table></div>}</Async>
  </>;
}

// ================================================================== 17. trainer profit
export function HrTrainerProfit() {
  const m = thisMonth(); const [from, setFrom] = useState(`${m.slice(0, 4)}-${m.slice(5) >= '04' ? '04' : '01'}`); const [to, setTo] = useState(m);
  const q = useFetch(() => api.get(`/api/hr/grow/trainer-profit?from=${from}&to=${to}`).then((r) => r.data), [from, to]);
  const P = ({ v }: { v: number }) => <b style={{ color: v < 0 ? '#b91c1c' : '#15803d' }}>{fmtMoney(v)}</b>;
  return <>
    <HrBand title="Trainer cost and workshop revenue" sub="For each trainer and each school: workshop money received against pay and travel. Only payments confirmed by Razorpay count as revenue." />
    <div className="row gap-s" style={{ marginBottom: 10 }}><input className="input" type="month" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><input className="input" type="month" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" /></div>
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Per trainer</h3><table className="t"><thead><tr><th>Trainer</th><th className="right">Workshops</th><th className="right">Revenue (paid)</th><th className="right">Quoted, not paid</th><th className="right">Pay counted</th><th className="right">Travel</th><th className="right">Profit</th></tr></thead><tbody>
        {d.trainers.map((t: any) => <tr key={t.user_id}><td>{t.full_name}</td><td className="right">{t.workshops}</td><td className="right">{fmtMoney(t.revenue)}</td><td className="right muted">{fmtMoney(t.quoted_unpaid)}</td>
          <td className="right">{fmtMoney(t.pay_counted)}<div className="muted small">{t.uses_timesheets ? `${t.workshop_share_percent}% of ${fmtMoney(t.pay)}` : 'all pay (no timesheets)'}</div></td><td className="right">{fmtMoney(t.travel_workshops + t.travel_claims)}</td><td className="right"><P v={t.profit} /></td></tr>)}
        {!d.trainers.length && <tr><td colSpan={7} className="muted">No workshops or trainer pay in this period.</td></tr>}</tbody></table></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Per school</h3><table className="t"><thead><tr><th>School</th><th className="right">Workshops</th><th className="right">Revenue (paid)</th><th className="right">Quoted, not paid</th><th className="right">Travel</th><th className="right">Trainer time</th><th className="right">Profit</th></tr></thead><tbody>
        {d.schools.map((s: any) => <tr key={s.key}><td>{s.name}</td><td className="right">{s.workshops}</td><td className="right">{fmtMoney(s.revenue)}</td><td className="right muted">{fmtMoney(s.quoted_unpaid)}</td><td className="right">{fmtMoney(s.travel)}</td><td className="right">{fmtMoney(s.time_cost)}{s.hours ? <div className="muted small">{s.hours} h</div> : null}</td><td className="right"><P v={s.profit} /></td></tr>)}
        {!d.schools.length && <tr><td colSpan={7} className="muted">No workshops in this period.</td></tr>}</tbody></table></div>
      {d.notes.map((n: string, i: number) => <p key={i} className="muted small" style={{ margin: 0 }}>{n}</p>)}
    </div>}</Async>
  </>;
}
