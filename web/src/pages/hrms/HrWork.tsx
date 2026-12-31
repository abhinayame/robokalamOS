import { useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Async, Badge, Empty, Field, Modal, Tabs, useAction, useFetch } from '../../components/ui';
import { fmtDate, fmtMoney } from '../../format';
import { HR_RED, HrBand, LEAVE_LABEL, openHrFile, thisMonth, todayYmd } from './HrSelf';
import { LeaveGrid } from './MyField';

/** Phase 59, HR's people operations: shifts and roster with swaps, the team leave calendar, tax declarations, bonuses, the PF ECR file, yearly statements, targets and incentives, surveys and the rules for all of these. */
const red = { background: HR_RED, borderColor: HR_RED };
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const monday = (d: string) => { const x = new Date(`${d}T00:00:00Z`); return addDays(d, -((x.getUTCDay() + 6) % 7)); };
const dayHead = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
const fyOf = (m: string) => { const y = Number(m.slice(0, 4)); const s = Number(m.slice(5)) >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const lastMonth = () => { const m = thisMonth(); const [y, mm] = m.split('-').map(Number); return mm === 1 ? `${y! - 1}-12` : `${y}-${String(mm! - 1).padStart(2, '0')}`; };

// ================================================================== 11. roster
export function HrRoster() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [from, setFrom] = useState(monday(todayYmd())); const to = addDays(from, 6);
  const q = useFetch(() => api.get(`/api/hr/work/roster?from=${from}&to=${to}`).then((r) => r.data), [from]); const swaps = useFetch(() => api.get('/api/hr/work/swaps').then((r) => r.data as any[]), []);
  const [changes, setChanges] = useState<Record<string, string | null>>({}); const [shifts, setShifts] = useState(false); const { busy, run } = useAction();
  const key = (u: string, d: string) => `${u}|${d}`;
  return <>
    <HrBand title="Shifts & roster" sub="Who works which shift each day. A rostered shift decides late marks that day; “Off” is a day off. Empty cells use the person's usual shift and week-offs." />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="row gap-s wrap"><button className="btn sm" onClick={() => setFrom(addDays(from, -7))}>← Week</button><b>{fmtDate(from)} – {fmtDate(to)}</b><button className="btn sm" onClick={() => setFrom(addDays(from, 7))}>Week →</button>
        {manage && <><button className="btn sm" onClick={() => setShifts(true)}>Shifts ({d.shifts.length})</button>
          <button className="btn sm" disabled={busy} onClick={() => { const w = window.prompt('Repeat this week for how many next weeks? (1 to 8)', '1'); if (w) void run(async () => { const r = await api.post('/api/hr/work/roster/repeat', { week_start: from, weeks: Number(w) }); window.alert(`${r.data.saved} cell(s) copied.`); q.reload(); }); }}>Repeat this week</button>
          {Object.keys(changes).length > 0 && <button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(async () => { await api.put('/api/hr/work/roster', { entries: Object.entries(changes).map(([k, v]) => { const [user_id, work_date] = k.split('|'); return { user_id, work_date, shift: v }; }) }); setChanges({}); q.reload(); }, 'Roster saved. People with changes in the next two weeks were told.')}>Save {Object.keys(changes).length} change(s)</button>}</>}</div>
      {!d.shifts.length && <p className="muted small">Add shifts first (e.g. Morning 07:00–15:00, Evening 13:00–21:00).</p>}
      <div className="card" style={{ overflow: 'auto' }}><table className="t"><thead><tr><th>Employee</th>{d.days.map((x: string) => <th key={x}>{dayHead(x)}</th>)}</tr></thead><tbody>
        {d.people.map((p: any) => <tr key={p.user_id}><td>{p.full_name}<div className="muted small">{p.department ?? ''} · usual {p.shift_start}–{p.shift_end}</div></td>
          {d.days.map((x: string) => { const k = key(p.user_id, x); const v = k in changes ? changes[k] : p.cells[x] ?? null; const s = d.shifts.find((y: any) => y.id === v);
            return <td key={x} style={{ background: v === 'off' ? '#f1f5f9' : s ? `${s.color}22` : undefined, outline: k in changes ? `2px solid ${HR_RED}` : undefined }}>
              {manage ? <select className="input" style={{ minWidth: 92, padding: '2px 4px' }} value={v ?? ''} onChange={(e) => setChanges({ ...changes, [k]: e.target.value || null })} aria-label={`${p.full_name} ${x}`}>
                <option value="">Usual</option><option value="off">Off</option>{d.shifts.filter((y: any) => y.active || y.id === v).map((y: any) => <option key={y.id} value={y.id}>{y.name}</option>)}</select>
                : v === 'off' ? 'Off' : s ? s.name : <span className="muted">Usual</span>}</td>; })}</tr>)}</tbody></table></div>
      {shifts && <Shifts list={d.shifts} onClose={() => setShifts(false)} onDone={q.reload} />}
    </div>}</Async>
    <Async q={swaps}>{(rows) => <div className="card card-pad" style={{ marginTop: 12 }}><h3 style={{ marginTop: 0 }}>Shift swaps</h3>
      {!rows.length ? <p className="muted">No swaps asked yet.</p> : <table className="t"><tbody>{rows.map((w) => <tr key={w.id}><td>{fmtDate(w.work_date)}</td><td>{w.from_name} ↔ {w.to_name}<div className="muted small">{w.reason}</div></td>
        <td><Badge tone={w.status === 'approved' ? 'ok' : w.status === 'agreed' ? 'info' : ['declined', 'rejected'].includes(w.status) ? 'bad' : 'warn'}>{w.status === 'asked' ? 'Waiting for colleague' : w.status === 'agreed' ? 'Colleague agreed' : w.status}</Badge></td>
        <td className="right">{manage && w.status === 'agreed' && <><button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(() => api.post(`/api/hr/work/swaps/${w.id}/decide`, { approve: true }).then(() => { swaps.reload(); q.reload(); }), 'Approved. The roster was swapped.')}>Approve</button> <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/work/swaps/${w.id}/decide`, { approve: false }).then(swaps.reload), 'Rejected')}>Reject</button></>}</td></tr>)}</tbody></table>}</div>}</Async>
  </>;
}
function Shifts({ list, onClose, onDone }: { list: any[]; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<any[]>(list.map((s) => ({ ...s, grace_minutes: String(s.grace_minutes) }))); const { busy, run } = useAction();
  const save = (s: any) => run(async () => { const body = { name: s.name, start_time: s.start_time, end_time: s.end_time, grace_minutes: Number(s.grace_minutes || 0), color: s.color, active: s.active }; if (s.id) await api.put(`/api/hr/work/shifts/${s.id}`, body); else await api.post('/api/hr/work/shifts', body); onDone(); }, 'Shift saved');
  return <Modal wide title="Shifts" onClose={onClose}>
    <table className="t"><thead><tr><th>Name</th><th>Start</th><th>End</th><th>Grace (min)</th><th>Colour</th><th>In use</th><th /></tr></thead><tbody>
      {rows.map((s, i) => { const set = (k: string, v: unknown) => setRows(rows.map((x, j) => (j === i ? { ...x, [k]: v } : x))); return <tr key={s.id ?? `n${i}`}>
        <td><input className="input" maxLength={40} value={s.name} onChange={(e) => set('name', e.target.value)} aria-label="Name" /></td><td><input type="time" className="input" value={s.start_time} onChange={(e) => set('start_time', e.target.value)} aria-label="Start" /></td>
        <td><input type="time" className="input" value={s.end_time} onChange={(e) => set('end_time', e.target.value)} aria-label="End" /></td><td><input className="input" style={{ width: 70 }} inputMode="numeric" value={s.grace_minutes} onChange={(e) => set('grace_minutes', e.target.value.replace(/\D/g, ''))} aria-label="Grace" /></td>
        <td><input type="color" value={s.color} onChange={(e) => set('color', e.target.value)} aria-label="Colour" /></td><td><input type="checkbox" checked={s.active} onChange={(e) => set('active', e.target.checked)} aria-label="In use" /></td>
        <td><button className="btn sm primary" style={red} disabled={busy || !s.name.trim()} onClick={() => void save(s)}>Save</button></td></tr>; })}</tbody></table>
    <button className="btn sm" style={{ marginTop: 6 }} onClick={() => setRows([...rows, { name: '', start_time: '09:00', end_time: '18:00', grace_minutes: '10', color: '#e8352a', active: true }])}>+ Add a shift</button>
    <p className="muted small">Night shifts that end after midnight are fine: the end time can be earlier than the start.</p>
  </Modal>;
}

// ================================================================== 12. leave calendar
export function HrLeaveCalendar() {
  const [m, setM] = useState(thisMonth()); const [dep, setDep] = useState(''); const s = useFetch(() => api.get('/api/hr/settings').then((r) => r.data), []);
  const q = useFetch(() => api.get(`/api/hr/work/leave-calendar?month=${m}${dep ? `&department=${encodeURIComponent(dep)}` : ''}`).then((r) => r.data), [m, dep]);
  return <>
    <HrBand title="Leave calendar" sub="Who is away each day, approved and waiting (faded, with “?”). When you approve leave, HR is warned if too much of a department would be away." />
    <div className="row gap-s" style={{ marginBottom: 8 }}><input type="month" className="input" style={{ width: 170 }} value={m} onChange={(e) => setM(e.target.value)} aria-label="Month" />
      <select className="input" style={{ width: 200 }} value={dep} onChange={(e) => setDep(e.target.value)} aria-label="Department"><option value="">All departments</option>{(s.data?.departments ?? []).map((x: string) => <option key={x}>{x}</option>)}</select></div>
    <div className="card card-pad"><Async q={q}>{(d: any) => <LeaveGrid days={d.days} />}</Async></div>
    <Async q={q}>{(d: any) => { const all = new Map<string, any>(); d.days.forEach((x: any) => x.away.forEach((a: any) => all.set(a.id, a)));
      return all.size ? <div className="card card-pad" style={{ marginTop: 12 }}><table className="t"><tbody>{[...all.values()].map((a) => <tr key={a.id}><td>{a.full_name}</td><td>{a.department ?? '—'}</td><td>{LEAVE_LABEL[a.leave_type]}{a.half_day ? ' (half day)' : ''}</td><td><Badge tone={a.status === 'approved' ? 'ok' : 'warn'}>{a.status}</Badge></td></tr>)}</tbody></table></div> : null; }}</Async>
  </>;
}

// ================================================================== 14. tax, bonuses, PF ECR, statements
export function HrPayExtras() {
  const [tab, setTab] = useState<'tax' | 'bonus' | 'ecr' | 'statement'>('tax');
  return <>
    <HrBand title="Tax, bonuses & PF" sub="Check employees' tax regime and investment proofs, add bonuses to a month's payroll, download the PF ECR file and yearly salary statements." />
    <Tabs tabs={[{ id: 'tax', label: 'Tax declarations' }, { id: 'bonus', label: 'Bonuses' }, { id: 'ecr', label: 'PF ECR file' }, { id: 'statement', label: 'Yearly statements' }]} value={tab} onChange={setTab} />
    {tab === 'tax' && <TaxList />}{tab === 'bonus' && <Bonuses />}{tab === 'ecr' && <Ecr />}{tab === 'statement' && <Statements />}
  </>;
}
function TaxList() {
  const [fy, setFy] = useState(fyOf(thisMonth())); const q = useFetch(() => api.get(`/api/hr/work/tax?fy=${fy}`).then((r) => r.data), [fy]); const [open, setOpen] = useState<string | null>(null);
  return <div className="card card-pad"><input className="input" style={{ width: 120, marginBottom: 8 }} value={fy} onChange={(e) => setFy(e.target.value)} aria-label="Financial year" placeholder="2026-27" />
    <Async q={q}>{(d: any) => !d.rows.length ? <p className="muted">Nobody has declared for FY {d.fy} yet. Without a declaration, payroll uses the new regime.</p> : <table className="t"><thead><tr><th>Employee</th><th>Regime</th><th>Items</th><th>Declared</th><th>Without proof</th><th>Status</th><th /></tr></thead><tbody>
      {d.rows.map((r: any) => <tr key={r.id}><td>{r.full_name}</td><td>{r.regime === 'old' ? 'Old' : 'New'}</td><td>{r.items}</td><td>{fmtMoney(r.declared)}</td><td>{r.no_proof ? <Badge tone="warn">{r.no_proof}</Badge> : 0}</td><td><Badge tone={r.status === 'verified' ? 'ok' : r.status === 'submitted' ? 'info' : ''}>{r.status}</Badge></td>
        <td className="right"><button className="btn sm" onClick={() => setOpen(r.id)}>Check</button></td></tr>)}</tbody></table>}</Async>
    {open && <TaxCheck id={open} onClose={() => setOpen(null)} onDone={q.reload} />}
    <p className="muted small" style={{ marginBottom: 0 }}>TDS in payroll is an estimate from these figures and the slabs in settings. Check it with your accountant before filing returns.</p></div>;
}
function TaxCheck({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get(`/api/hr/work/tax/${id}`).then((r) => r.data), [id]); const [allowed, setAllowed] = useState<Record<string, string>>({}); const { busy, run } = useAction();
  return <Modal wide title="Check tax declaration" onClose={onClose}><Async q={q}>{(d: any) => <div className="stack">
    <p style={{ margin: 0 }}><b>{d.employee?.full_name}</b> · FY {d.fy} · {d.regime === 'old' ? 'Old regime' : 'New regime'} · <Badge>{d.status}</Badge></p>
    {d.items.length > 0 && <table className="t"><thead><tr><th>Section</th><th>What</th><th>Declared</th><th>Proof</th><th>Allow</th></tr></thead><tbody>{d.items.map((i: any) => <tr key={i.id}><td>{i.section}</td><td>{i.label}</td><td>{fmtMoney(i.declared)}</td>
      <td>{i.proof_file_id ? <button className="btn sm" onClick={() => void openHrFile(i.proof_file_id, i.proof_name ?? 'proof')}>{i.proof_name ?? 'View'}</button> : <Badge tone="warn">None</Badge>}</td>
      <td><input className="input" style={{ width: 110 }} disabled={!manage || d.status === 'verified'} inputMode="decimal" value={allowed[i.id] ?? (i.allowed != null ? String(i.allowed) : String(i.declared))} onChange={(e) => setAllowed({ ...allowed, [i.id]: e.target.value.replace(/[^\d.]/g, '') })} aria-label="Allowed" /></td></tr>)}</tbody></table>}
    {manage && <div className="row gap-s">{d.status !== 'verified' ? <button className="btn primary" style={red} disabled={busy} onClick={() => void run(() => api.post(`/api/hr/work/tax/${id}/verify`, { allowed: d.items.map((i: any) => ({ id: i.id, allowed: Number(allowed[i.id] ?? i.allowed ?? i.declared) })) }).then(() => { onDone(); onClose(); }), 'Checked. The employee was told.')}>Mark as checked</button>
      : <button className="btn" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/work/tax/${id}/verify`, { reopen: true }).then(() => { onDone(); onClose(); }), 'Reopened for the employee')}>Reopen for changes</button>}</div>}
  </div>}</Async></Modal>;
}
function Bonuses() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [m, setM] = useState(thisMonth()); const q = useFetch(() => api.get(`/api/hr/work/bonuses?month=${m}`).then((r) => r.data as any[]), [m]);
  const staff = useFetch(() => api.get('/api/hr/field/employees').then((r) => r.data as any[]), []); const [add, setAdd] = useState(false); const { busy, run } = useAction();
  return <div className="card card-pad"><div className="row gap-s" style={{ marginBottom: 8 }}><input type="month" className="input" style={{ width: 170 }} value={m} onChange={(e) => setM(e.target.value)} aria-label="Pay month" />{manage && <button className="btn primary" style={red} onClick={() => setAdd(true)}>+ Add bonus</button>}</div>
    <Async q={q}>{(rows) => !rows.length ? <p className="muted">No bonuses or incentives for {m}.</p> : <table className="t"><thead><tr><th>Employee</th><th>Kind</th><th>Note</th><th>Amount</th><th>Payroll</th><th /></tr></thead><tbody>
      {rows.map((b) => <tr key={b.id}><td>{b.full_name}</td><td>{b.kind === 'incentive' ? 'Incentive' : 'Bonus'}</td><td>{b.note}</td><td>{fmtMoney(b.amount)}</td><td>{b.payroll_status ? <Badge tone={['sent', 'paid'].includes(b.payroll_status) ? 'ok' : 'info'}>{b.payroll_status}</Badge> : <span className="muted small">Added when payroll is made</span>}</td>
        <td className="right">{manage && !['sent', 'paid'].includes(b.payroll_status) && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/work/bonuses/${b.id}`).then(q.reload), 'Removed')}>Remove</button>}</td></tr>)}</tbody></table>}</Async>
    <p className="muted small" style={{ marginBottom: 0 }}>Bonuses are added to the month's payslip when payroll is made (or made again) for that month, and taxed with it. A month whose salary was already sent or paid cannot take new bonuses.</p>
    {add && <AddBonus month={m} staff={staff.data ?? []} onClose={() => setAdd(false)} onDone={q.reload} />}</div>;
}
function AddBonus({ month, staff, onClose, onDone }: { month: string; staff: any[]; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<'each' | 'percent'>('each'); const [note, setNote] = useState(''); const [amounts, setAmounts] = useState<Record<string, string>>({}); const [pct, setPct] = useState(''); const [pick, setPick] = useState<string[]>([]); const { busy, run } = useAction();
  return <Modal wide title={`Bonus for ${month}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || note.trim().length < 2} onClick={() => void run(async () => {
    const body = mode === 'each' ? { month, note, rows: Object.entries(amounts).filter(([, v]) => Number(v) > 0).map(([user_id, v]) => ({ user_id, amount: Number(v) })) } : { month, note, percent_of_basic: Number(pct), user_ids: pick };
    const r = await api.post('/api/hr/work/bonuses', body); window.alert(`Added for ${r.data.made} people, ${fmtMoney(r.data.total)} in all.`); onDone(); onClose(); })}>Add</button></>}>
    <div className="stack"><Field label="What for"><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Diwali bonus" /></Field>
      <div className="row gap-s"><label className="row gap-s"><input type="radio" checked={mode === 'each'} onChange={() => setMode('each')} /> An amount per person</label><label className="row gap-s"><input type="radio" checked={mode === 'percent'} onChange={() => setMode('percent')} /> A % of basic pay</label></div>
      {mode === 'percent' && <Field label="% of monthly basic"><input className="input" style={{ width: 120 }} inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value.replace(/[^\d.]/g, ''))} /></Field>}
      <div style={{ maxHeight: 300, overflow: 'auto' }}><table className="t"><tbody>{staff.map((p) => <tr key={p.user_id}><td>{p.full_name}</td><td className="right">
        {mode === 'each' ? <input className="input" style={{ width: 120 }} inputMode="decimal" placeholder="₹" value={amounts[p.user_id] ?? ''} onChange={(e) => setAmounts({ ...amounts, [p.user_id]: e.target.value.replace(/[^\d.]/g, '') })} aria-label={`Amount for ${p.full_name}`} />
          : <input type="checkbox" checked={pick.includes(p.user_id)} onChange={(e) => setPick(e.target.checked ? [...pick, p.user_id] : pick.filter((x) => x !== p.user_id))} aria-label={p.full_name} />}</td></tr>)}</tbody></table></div></div>
  </Modal>;
}
function Ecr() {
  const [m, setM] = useState(thisMonth()); const q = useFetch(() => api.get(`/api/hr/work/ecr?month=${m}&format=json`).then((r) => r.data), [m]);
  return <div className="card card-pad"><input type="month" className="input" style={{ width: 170, marginBottom: 8 }} value={m} onChange={(e) => setM(e.target.value)} aria-label="Wage month" />
    <Async q={q}>{(d: any) => <div className="stack">
      <p style={{ margin: 0 }}><b>{d.members}</b> member line(s) from {m} payroll.</p>{d.notes.map((n: string) => <p key={n} className="small" style={{ margin: 0 }}>{n}</p>)}
      {d.members > 0 && <><pre className="small" style={{ background: '#f8fafc', padding: 8, borderRadius: 8, overflow: 'auto' }}>{d.preview.join('\n')}</pre>
        <div><button className="btn primary" style={red} onClick={() => void api.getFile(`/api/hr/work/ecr?month=${m}`, `ECR-${m}.txt`)}>Download ECR text file</button></div></>}
      <p className="muted small" style={{ margin: 0 }}>The file follows the EPFO ECR 2.0 text layout (fields separated by #~#). Upload it in the EPFO employer portal, which checks it before you pay. Add missing UANs in Field setup → People.</p>
    </div>}</Async></div>;
}
function Statements() {
  const staff = useFetch(() => api.get('/api/hr/field/employees').then((r) => r.data as any[]), []); const [fy, setFy] = useState(fyOf(lastMonth()));
  return <div className="card card-pad"><Field label="Financial year"><input className="input" style={{ width: 120 }} value={fy} onChange={(e) => setFy(e.target.value)} placeholder="2026-27" /></Field>
    <Async q={staff}>{(rows) => <table className="t"><tbody>{rows.map((p) => <tr key={p.user_id}><td>{p.full_name}</td><td className="muted small">{p.pan ? `PAN ${p.pan}` : 'No PAN on file'}</td>
      <td className="right"><button className="btn sm" onClick={() => void api.getFile(`/api/hr/work/statement/${p.user_id}?fy=${fy}`, `statement-${p.employee_code ?? p.user_id}-${fy}.pdf`)}>Download PDF</button></td></tr>)}</tbody></table>}</Async>
    <p className="muted small" style={{ marginBottom: 0 }}>A yearly summary of salary, PF, professional tax and TDS from payrolls sent or paid here. It is not Form 16, which is issued from the TRACES portal. Employees can download their own from My tax.</p></div>;
}

// ================================================================== 16. targets
export function HrTargets() {
  const { can } = useAuth(); const manage = can('hr:manage'); const [m, setM] = useState(thisMonth()); const q = useFetch(() => api.get(`/api/hr/work/targets?month=${m}`).then((r) => r.data), [m]);
  const [add, setAdd] = useState(false); const { busy, run } = useAction();
  return <>
    <HrBand title="Targets & incentives" sub="Monthly targets per person, counted from real records: visits, demos attended, enrolments, leads converted and school contracts. Incentives go into payroll when you settle a finished month." />
    <div className="row gap-s wrap" style={{ marginBottom: 8 }}><input type="month" className="input" style={{ width: 170 }} value={m} onChange={(e) => setM(e.target.value)} aria-label="Month" />
      {manage && <><button className="btn primary" style={red} onClick={() => setAdd(true)}>+ Set a target</button>
        <button className="btn" disabled={busy || m >= thisMonth()} title={m >= thisMonth() ? 'Only a finished month can be settled' : ''} onClick={() => { const pm = window.prompt('Add the incentives to which pay month? (YYYY-MM)', thisMonth()); if (pm) void run(async () => { const r = await api.post('/api/hr/work/targets/settle', { month: m, pay_month: pm }); window.alert(`${r.data.made.length} incentive(s) added to ${pm} payroll.${r.data.skipped?.length ? ` ${r.data.skipped.length} skipped.` : ''}`); q.reload(); }); }}>Settle incentives</button></>}</div>
    <Async q={q}>{(d: any) => !d.rows.length ? <Empty icon="🎯" title={`No targets for ${m}`} /> : <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Target</th><th>Done</th><th>Progress</th><th>Incentive</th><th>Earned</th><th /></tr></thead><tbody>
      {d.rows.map((t: any) => <tr key={t.id}><td>{t.full_name}</td><td>{t.target} {t.metric_label.toLowerCase()}</td><td>{t.achieved}</td>
        <td style={{ minWidth: 120 }}><div style={{ height: 8, background: '#f1f5f9', borderRadius: 4, overflow: 'hidden' }}><div style={{ width: `${Math.min(t.pct, 100)}%`, height: '100%', background: t.pct >= 100 ? '#16a34a' : HR_RED }} /></div><span className="small">{t.pct}%</span></td>
        <td>{t.incentive === 'none' ? '—' : t.incentive === 'flat' ? `${fmtMoney(t.amount)} on reaching` : `${fmtMoney(t.amount)} each`}</td><td>{fmtMoney(t.earned)}{t.settled ? <Badge tone="ok">in payroll</Badge> : null}</td>
        <td className="right">{manage && !t.settled && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/work/targets/${t.id}`).then(q.reload), 'Removed')}>Remove</button>}</td></tr>)}</tbody></table></div>}</Async>
    {add && <Async q={q}>{(d: any) => <AddTarget month={m} metrics={d.metrics} onClose={() => setAdd(false)} onDone={q.reload} />}</Async>}
  </>;
}
function AddTarget({ month, metrics, onClose, onDone }: { month: string; metrics: any[]; onClose: () => void; onDone: () => void }) {
  const staff = useFetch(() => api.get('/api/hr/field/employees').then((r) => r.data as any[]), []);
  const [f, setF] = useState({ metric: metrics[0]?.key ?? 'visits', target: '', incentive: 'none', amount: '' }); const [pick, setPick] = useState<string[]>([]); const { busy, run } = useAction();
  return <Modal title={`Target for ${month}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !pick.length || !Number(f.target)} onClick={() => void run(() => api.put('/api/hr/work/targets', { month, user_ids: pick, metric: f.metric, target: Number(f.target), incentive: f.incentive, amount: Number(f.amount || 0) }).then(() => { onDone(); onClose(); }), 'Target saved')}>Save</button></>}>
    <div className="stack">
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}><Field label="What"><select className="input" value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })}>{metrics.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field>
        <Field label="Target"><input className="input" inputMode="numeric" value={f.target} onChange={(e) => setF({ ...f, target: e.target.value.replace(/\D/g, '') })} /></Field></div>
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}><Field label="Incentive"><select className="input" value={f.incentive} onChange={(e) => setF({ ...f, incentive: e.target.value })}><option value="none">None</option><option value="flat">A fixed amount on reaching the target</option><option value="per_unit">An amount for each one done</option></select></Field>
        {f.incentive !== 'none' && <Field label="Amount ₹"><input className="input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>}</div>
      <Field label="For"><div style={{ maxHeight: 220, overflow: 'auto' }}><Async q={staff}>{(rows) => <>{rows.map((p) => <label key={p.user_id} className="row gap-s small"><input type="checkbox" checked={pick.includes(p.user_id)} onChange={(e) => setPick(e.target.checked ? [...pick, p.user_id] : pick.filter((x) => x !== p.user_id))} /> {p.full_name}</label>)}</>}</Async></div></Field>
    </div>
  </Modal>;
}

// ================================================================== 17. surveys
export function HrSurveys() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/work/surveys').then((r) => r.data as any[]), []); const [add, setAdd] = useState(false); const [res, setRes] = useState<string | null>(null); const { busy, run } = useAction();
  return <>
    <HrBand title="Staff surveys" sub="Pulse surveys and eNPS (how likely staff are to recommend working here). Anonymous answers are stored without names, and results stay hidden until three people answer." />
    {manage && <button className="btn primary" style={{ ...red, marginBottom: 8 }} onClick={() => setAdd(true)}>+ New survey</button>}
    <Async q={q}>{(rows) => !rows.length ? <Empty icon="🗳️" title="No surveys yet" /> : <div className="card card-pad"><table className="t"><tbody>{rows.map((s) => <tr key={s.id}>
      <td><b>{s.title}</b><div className="muted small">{s.questions.length} question(s) · {s.anonymous ? 'anonymous' : 'named'}{s.closes_on ? ` · closes ${fmtDate(s.closes_on)}` : ''}</div></td><td><Badge tone={s.status === 'open' ? 'ok' : ''}>{s.status}</Badge></td><td>{s.answers} answer(s)</td>
      <td className="right"><button className="btn sm" onClick={() => setRes(s.id)}>Results</button>{manage && s.status === 'draft' && <> <button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(() => api.post(`/api/hr/work/surveys/${s.id}/status`, { status: 'open' }).then(q.reload), 'Open. Staff were told.')}>Open</button></>}
        {manage && s.status === 'open' && <> <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/work/surveys/${s.id}/status`, { status: 'closed' }).then(q.reload), 'Closed')}>Close</button></>}</td></tr>)}</tbody></table></div>}</Async>
    {add && <NewSurvey onClose={() => setAdd(false)} onDone={q.reload} />}{res && <SurveyResults id={res} onClose={() => setRes(null)} />}
  </>;
}
function NewSurvey({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(''); const [anon, setAnon] = useState(true); const [closes, setCloses] = useState('');
  const [qs, setQs] = useState<any[]>([{ key: 'enps', text: 'How likely are you to recommend working here to a friend?', type: 'enps', options: '' }, { key: 'better', text: 'What one thing would make work better?', type: 'text', options: '' }]); const { busy, run } = useAction();
  const set = (i: number, k: string, v: string) => setQs(qs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  return <Modal wide title="New survey" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || title.trim().length < 3 || !qs.length} onClick={() => void run(() => api.post('/api/hr/work/surveys', { title, anonymous: anon, closes_on: closes || null,
    questions: qs.map((x, i) => ({ key: `q${i + 1}`, text: x.text, type: x.type, ...(x.type === 'choice' ? { options: String(x.options).split(',').map((o: string) => o.trim()).filter(Boolean) } : {}) })) }).then(() => { onDone(); onClose(); }), 'Saved as a draft. Open it to send it to staff.')}>Save draft</button></>}>
    <div className="stack"><Field label="Title"><input className="input" maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. January pulse" /></Field>
      <div className="row gap-s wrap"><label className="row gap-s"><input type="checkbox" checked={anon} onChange={(e) => setAnon(e.target.checked)} /> Anonymous</label><Field label="Closes on (optional)"><input type="date" className="input" min={todayYmd()} value={closes} onChange={(e) => setCloses(e.target.value)} /></Field></div>
      {qs.map((x, i) => <div key={i} className="row gap-s wrap"><input className="input" style={{ flex: 3 }} maxLength={300} value={x.text} onChange={(e) => set(i, 'text', e.target.value)} aria-label="Question" />
        <select className="input" style={{ width: 150 }} value={x.type} onChange={(e) => set(i, 'type', e.target.value)} aria-label="Type"><option value="enps">0–10 (eNPS)</option><option value="scale">1–5 rating</option><option value="choice">Choice</option><option value="text">Written</option></select>
        {x.type === 'choice' && <input className="input" style={{ flex: 2 }} value={x.options} onChange={(e) => set(i, 'options', e.target.value)} placeholder="Options, comma separated" aria-label="Options" />}
        <button className="btn sm" onClick={() => setQs(qs.filter((_, j) => j !== i))} aria-label="Remove">✕</button></div>)}
      <button className="btn sm" onClick={() => setQs([...qs, { text: '', type: 'scale', options: '' }])}>+ Add a question</button></div>
  </Modal>;
}
function SurveyResults({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/hr/work/surveys/${id}/results`).then((r) => r.data), [id]);
  return <Modal wide title="Survey results" onClose={onClose}><Async q={q}>{(d: any) => <div className="stack">
    <p style={{ margin: 0 }}><b>{d.survey.title}</b> · {d.answers} of {d.invited} staff answered</p>
    {d.hidden ? <p className="muted">Results show once at least {d.min} people have answered, so nobody can be identified.</p> : d.questions.map((x: any) => <div key={x.key} className="card card-pad"><b>{x.text}</b>
      {x.type === 'enps' && x.count > 0 && <p style={{ margin: '4px 0' }}>eNPS <b style={{ fontSize: 22, color: x.enps >= 0 ? '#16a34a' : HR_RED }}>{x.enps > 0 ? '+' : ''}{x.enps}</b> <span className="muted small">({x.promoters} promoters 9–10, {x.passives} passives 7–8, {x.detractors} detractors 0–6; average {x.average})</span></p>}
      {x.type === 'scale' && <p style={{ margin: '4px 0' }}>Average <b>{x.average ?? '—'}</b> of 5 from {x.count}</p>}
      {(x.type === 'enps' || x.type === 'scale') && <div className="row gap-s" style={{ alignItems: 'flex-end', height: 60 }}>{Object.entries(x.spread).map(([k, n]: any) => <div key={k} style={{ textAlign: 'center', flex: 1 }}><div style={{ height: Math.max(2, (n / Math.max(1, x.count)) * 44), background: HR_RED, borderRadius: 2 }} /><div className="small muted">{k}</div></div>)}</div>}
      {x.type === 'choice' && <ul className="small" style={{ margin: '4px 0' }}>{Object.entries(x.options).map(([o, n]: any) => <li key={o}>{o}: {n}</li>)}</ul>}
      {x.type === 'text' && <ul className="small" style={{ margin: '4px 0' }}>{x.texts.map((t: string, i: number) => <li key={i}>{t}</li>)}{!x.texts.length && <li className="muted">No written answers.</li>}</ul>}
    </div>)}
  </div>}</Async></Modal>;
}

// ================================================================== 13, 15, 18 and old-regime tax: the rules
export function HrPeopleRules() {
  const { can } = useAuth(); const manage = can('hr:manage'); const q = useFetch(() => api.get('/api/hr/work/settings').then((r) => r.data), []);
  return <><HrBand title="People rules" sub="Limits on attendance corrections, who approves, the short-staffed warning, WhatsApp self-service, expiry reminders and old-regime tax slabs." />
    <Async q={q}>{(s: any) => <RulesForm s={s} manage={manage} onDone={q.reload} />}</Async></>;
}
function RulesForm({ s, manage, onDone }: { s: any; manage: boolean; onDone: () => void }) {
  const [f, setF] = useState({ regularization_limit: s.regularization_limit == null ? '' : String(s.regularization_limit), manager_approvals: s.manager_approvals, leave_away_warn_pct: String(s.leave_away_warn_pct), wa_self_service: s.wa_self_service,
    doc_remind_days: s.doc_remind_days.join(', '), slabs: s.tds_old_slabs.map((x: any) => ({ upto: x.upto == null ? '' : String(x.upto), rate: String(x.rate) })), rebate: String(s.tds_old_rebate_upto), std: String(s.tds_old_standard_deduction) });
  const { busy, run } = useAction(); const n = (v: string) => v.replace(/[^\d.]/g, '');
  return <div className="stack">
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Attendance and approvals</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
        <Field label="Attendance corrections allowed per month" hint="Empty = no limit. Counts corrections asked in the same month."><input className="input" disabled={!manage} inputMode="numeric" value={f.regularization_limit} onChange={(e) => setF({ ...f, regularization_limit: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Warn when this % of a department is away" hint="Shown when HR or a manager approves leave."><input className="input" disabled={!manage} inputMode="numeric" value={f.leave_away_warn_pct} onChange={(e) => setF({ ...f, leave_away_warn_pct: e.target.value.replace(/\D/g, '') })} /></Field></div>
      <label className="row gap-s" style={{ marginTop: 8 }}><input type="checkbox" disabled={!manage} checked={f.manager_approvals} onChange={(e) => setF({ ...f, manager_approvals: e.target.checked })} /> Reporting managers can approve their direct reports' leave and requests (HR still can). Nobody can approve their own.</label></div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>WhatsApp self-service</h3>
      <label className="row gap-s"><input type="checkbox" disabled={!manage} checked={f.wa_self_service} onChange={(e) => setF({ ...f, wa_self_service: e.target.checked })} /> Staff can message the business WhatsApp number starting with “HR”: HR BALANCE, HR LEAVE casual 12-01-2027 reason, HR ATTENDANCE, HR PAYSLIP</label>
      <p className="muted small" style={{ marginBottom: 0 }}>Works only for employees who gave their WhatsApp number and agreed to HR messages on their profile, and only from that number. Replies go inside the 24-hour window the staff member opens by writing, so no template is needed and nothing is sent unasked.</p></div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Expiry reminders</h3>
      <Field label="Remind this many days before a document expires or a contract ends" hint="Comma separated, e.g. 30, 7, 0 (0 = on the day). The employee and HR are told; for contracts, the reporting manager too."><input className="input" disabled={!manage} value={f.doc_remind_days} onChange={(e) => setF({ ...f, doc_remind_days: e.target.value.replace(/[^\d, ]/g, '') })} /></Field></div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Old tax regime</h3><p className="muted small" style={{ marginTop: 0 }}>Used for employees who choose the old regime in My tax. Check these against the current Finance Act; nothing here is updated automatically.</p>
      <table className="t" style={{ maxWidth: 420 }}><thead><tr><th>Up to ₹ a year</th><th>Rate %</th><th /></tr></thead><tbody>{f.slabs.map((x: any, i: number) => <tr key={i}>
        <td><input className="input" disabled={!manage} inputMode="numeric" placeholder="No limit" value={x.upto} onChange={(e) => setF({ ...f, slabs: f.slabs.map((y: any, j: number) => (j === i ? { ...y, upto: n(e.target.value) } : y)) })} aria-label="Up to" /></td>
        <td><input className="input" disabled={!manage} inputMode="decimal" value={x.rate} onChange={(e) => setF({ ...f, slabs: f.slabs.map((y: any, j: number) => (j === i ? { ...y, rate: n(e.target.value) } : y)) })} aria-label="Rate" /></td>
        <td>{manage && <button className="btn sm" onClick={() => setF({ ...f, slabs: f.slabs.filter((_: any, j: number) => j !== i) })} aria-label="Remove">✕</button>}</td></tr>)}</tbody></table>
      {manage && <button className="btn sm" onClick={() => setF({ ...f, slabs: [...f.slabs, { upto: '', rate: '' }] })}>+ Add slab</button>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginTop: 8 }}>
        <Field label="Rebate (87A) when taxable income is up to ₹"><input className="input" disabled={!manage} inputMode="numeric" value={f.rebate} onChange={(e) => setF({ ...f, rebate: n(e.target.value) })} /></Field>
        <Field label="Standard deduction ₹"><input className="input" disabled={!manage} inputMode="numeric" value={f.std} onChange={(e) => setF({ ...f, std: n(e.target.value) })} /></Field></div></div>
    {manage && <div><button className="btn primary" style={red} disabled={busy} onClick={() => void run(() => api.put('/api/hr/work/settings', {
      regularization_limit: f.regularization_limit === '' ? null : Number(f.regularization_limit), manager_approvals: f.manager_approvals, leave_away_warn_pct: Number(f.leave_away_warn_pct || 30), wa_self_service: f.wa_self_service,
      doc_remind_days: f.doc_remind_days.split(',').map((x: string) => x.trim()).filter(Boolean).map(Number), tds_old_slabs: f.slabs.map((x: any) => ({ upto: x.upto === '' ? null : Number(x.upto), rate: Number(x.rate || 0) })),
      tds_old_rebate_upto: Number(f.rebate || 0), tds_old_standard_deduction: Number(f.std || 0) }).then(onDone), 'Saved')}>Save rules</button></div>}
  </div>;
}
