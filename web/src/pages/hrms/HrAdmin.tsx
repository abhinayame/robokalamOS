import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, qs } from '../../api';
import { useAuth } from '../../auth';
import { Async, Badge, Empty, Field, Modal, StatusBadge, Tabs, useAction, useFetch, useToast } from '../../components/ui';
import { decidedMsg } from './Hr61';
import { fmtDate, fmtDateTime, fmtMoney } from '../../format';
import { DAY_TONE, FilePick, HR_RED, HrBand, LEAVE_LABEL, MonthGrid, hm, openHrFile, thisMonth, todayYmd } from './HrSelf';
import { EmployeeLetters, EmployeePay } from './HrExtras';
import { EmployeeImport } from './EmployeeImport';
import { useListSheet } from '../../components/ListSheet';
import { HrAvatar } from './HrShell';

/** Phase 56: HRMS SJ for HR (hr:read to look, hr:manage to change). */
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ACTION_LABEL = (a: string) => a.replace(/_/g, ' ');
const useSettings = () => useFetch(() => api.get('/api/hr/settings').then((r) => r.data), []);

// ------------------------------------------------------------------ dashboard
export function HrDashboard() {
  const q = useFetch(() => api.get('/api/hr/dashboard').then((r) => r.data), []); const nav = useNavigate(); const [open, sheet] = useListSheet();
  return <>
    <HrBand title="HR dashboard" sub="Today across every employee, and what is waiting for you." actions={<Link className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} to="/hrms/approvals">Approvals</Link>} />
    <Async q={q}>{(d: any) => d.total === 0 ? <Empty icon="💼" title="No employees yet" action={<Link className="btn primary" to="/hrms/employees">Add employees</Link>}>Add your staff as employees to start tracking attendance, leave and payroll. Staff logins come from Settings → Staff & Roles.</Empty> : <div className="stack">
      {d.holiday && <div className="card card-pad" style={{ background: DAY_TONE.holiday!.bg }}>Today is a holiday: <b>{d.holiday}</b></div>}
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
        <button type="button" className="drill" onClick={() => open('staff_active')}><b>{d.total}</b><span>Active employees</span></button>
        <button type="button" className="drill hl" onClick={() => open('staff_came', 'office')}><b>{d.present}</b><span>In the office</span></button>
        <button type="button" className="drill" onClick={() => open('staff_came', 'wfh')}><b>{d.wfh}</b><span>Working from home</span></button>
        <button type="button" className="drill" onClick={() => open('staff_on_leave')}><b>{d.on_leave}</b><span>On leave</span></button>
        <button type="button" className="drill" onClick={() => open('staff_not_in')}><b style={{ color: d.absent ? HR_RED : undefined }}>{d.absent}</b><span>Not checked in</span></button>
        <button type="button" className="drill" onClick={() => nav('/hrms/attendance')}><b>{d.attendance_rate}%</b><span>Attendance today</span></button>
      </div>
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
        {[['leaves', 'Leave requests'], ['requests', 'WFH and corrections'], ['documents', 'Letters to issue'], ['recognitions', 'Recognitions to approve'], ['rewards', 'Rewards to hand over']].map(([k, l]) =>
          <button key={k} type="button" className="drill" onClick={() => (k === 'leaves' || k === 'requests' ? open('approvals') : nav(k === 'recognitions' || k === 'rewards' ? '/hrms/recognition' : '/hrms/approvals'))}><b style={{ color: d.pending[k!] ? HR_RED : undefined }}>{d.pending[k!]}</b><span>{l}</span></button>)}
      </div>
      <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Checked in today</h3><table className="t"><tbody>{d.today_rows.map((r: any, i: number) => <tr key={i}><td><div className="hr-person"><HrAvatar name={r.full_name} size={30} /><div><b>{r.full_name}</b><div className="muted small">{r.employee_code} · {r.department ?? '—'}</div></div></div></td>
          <td>{r.kind === 'wfh' ? <Badge tone="info">Home</Badge> : <Badge tone="ok">Office</Badge>}</td><td className="small nowrap">{new Date(r.first_in).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })} – {Number(r.still_in) ? <b>in now</b> : r.last_out ? new Date(r.last_out).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : ''}</td></tr>)}</tbody></table>
          {!d.today_rows.length && <p className="muted">Nobody has checked in yet today.</p>}<Link className="btn sm" to="/hrms/attendance">Attendance board</Link></div>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Latest activity</h3>{d.recent_activity.map((a: any, i: number) => <div key={i} className="small" style={{ marginBottom: 6 }}><b>{a.employee}</b> · {ACTION_LABEL(a.action)}{a.detail ? `: ${a.detail}` : ''}<div className="muted">{fmtDateTime(a.created_at)}{a.actor && a.actor !== a.employee ? ` by ${a.actor}` : ''}</div></div>)}</div>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Documents expiring in 30 days</h3>{d.expiring_documents.map((x: any) => <div key={x.id} className="row" style={{ justifyContent: 'space-between' }}><span>{x.full_name} · {x.category}</span><Badge tone={x.expires_on < todayYmd() ? 'bad' : 'warn'}>{fmtDate(x.expires_on)}</Badge></div>)}{!d.expiring_documents.length && <p className="muted">None.</p>}
          <h3>Work anniversaries this month</h3>{d.work_anniversaries.map((x: any) => <div key={x.full_name} className="small">{x.full_name}: {x.years || '<1'} year(s) on {fmtDate(x.join_date).slice(0, 6)}</div>)}{!d.work_anniversaries.length && <p className="muted">None.</p>}</div>
      </div>
    </div>}</Async>
    {sheet}
  </>;
}

// ------------------------------------------------------------------ employees
export function HrEmployees() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const [f, setF] = useState({ q: '', department: '', status: 'active' });
  const q = useFetch(() => api.get(`/api/hr/employees${qs(f)}`).then((r) => r.data), [f.q, f.department, f.status]);
  const s = useSettings(); const [add, setAdd] = useState(false); const [imp, setImp] = useState(false); const [fromStaff, setFromStaff] = useState(false); const nav = useNavigate();
  const waiting = useFetch(() => (manage ? api.get('/api/hr/staff-without-profile').then((r) => r.data as any[]) : Promise.resolve([])), [manage]);
  return <>
    <HrBand title="Employees" sub="Each employee is a staff login with an HR profile. Add one person, or many at once from a file (download the sample there). Nobody is duplicated."
      actions={<>{manage && <button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} onClick={() => setAdd(true)}>+ Add employee</button>}
        {manage && (waiting.data?.length ?? 0) > 0 && <button className="btn" onClick={() => setFromStaff(true)}>👥 Add existing staff ({waiting.data!.length})</button>}
        {manage && <button className="btn" onClick={() => setImp(true)}>⬆ Import from a file</button>}
        <button className="btn" onClick={() => void api.getFile('/api/hr/analytics/export/employees', 'employees.csv')}>Export CSV</button></>} />
    <div className="row gap-s wrap" style={{ marginBottom: 12 }}>
      <input className="input" placeholder="Search name, email or ID" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} style={{ maxWidth: 260 }} />
      <select className="input" style={{ maxWidth: 200 }} value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} aria-label="Department"><option value="">All departments</option>{(s.data?.departments ?? []).map((d: string) => <option key={d}>{d}</option>)}</select>
      <select className="input" style={{ maxWidth: 160 }} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Status"><option value="active">Active</option><option value="inactive">Inactive</option><option value="exited">Left</option><option value="all">All</option></select>
    </div>
    <Async q={q} empty={(r: any[]) => !r.length}>{(r: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>ID</th><th>Department</th><th>Designation</th><th>Joined</th><th>Shift</th><th className="right">Monthly gross</th><th>Status</th></tr></thead><tbody>
      {r.map((e) => <tr key={e.user_id} style={{ cursor: 'pointer' }} onClick={() => nav(`/hrms/employees/${e.user_id}`)}><td><div className="hr-person"><HrAvatar name={e.full_name} /><div style={{ minWidth: 0 }}><b>{e.full_name}</b><div className="muted small">{e.email}</div></div></div></td><td>{e.employee_code}</td><td>{e.department ?? '—'}</td><td>{e.designation ?? '—'}</td>
        <td>{fmtDate(e.join_date)}</td><td className="small">{e.shift.start}–{e.shift.end}</td><td className="right">{fmtMoney(e.pay.basic + e.pay.hra + e.pay.allowances)}</td><td><StatusBadge s={e.status === 'exited' ? 'left' : e.status} /></td></tr>)}
    </tbody></table></div>}</Async>
    {add && s.data && <EmployeeForm settings={s.data} onClose={() => setAdd(false)} onDone={q.reload} />}
    {imp && <EmployeeImport onClose={() => setImp(false)} onDone={q.reload} />}
    {fromStaff && <FromStaff staff={waiting.data ?? []} onClose={() => setFromStaff(false)} onDone={() => { q.reload(); waiting.reload(); }} />}
  </>;
}
/** Staff logins made before HRMS (Settings → Staff & Roles) become employees in one go. Nothing about their login changes. */
function FromStaff({ staff, onClose, onDone }: { staff: any[]; onClose: () => void; onDone: () => void }) {
  const [pick, setPick] = useState<Set<string>>(() => new Set(staff.map((x) => x.id)));
  const [join, setJoin] = useState<'login_created' | 'date' | 'none'>('login_created'); const [date, setDate] = useState(todayYmd()); const [onb, setOnb] = useState(false);
  const { busy, run } = useAction(); const [out, setOut] = useState<any>(null);
  const toggle = (id: string) => { const n = new Set(pick); if (n.has(id)) n.delete(id); else n.add(id); setPick(n); };
  const go = () => run(() => api.post('/api/hr/employees/from-staff', { user_ids: [...pick], join_date: join === 'login_created' ? 'login_created' : join === 'date' ? date : null, start_onboarding: onb }))
    .then((r: any) => { if (r) { setOut(r.data); onDone(); } });
  if (out) return <Modal title="Done" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Close</button>}>
    <p><b>{out.added.length}</b> added to HRMS{out.added.length ? ':' : '.'}</p>{out.added.length > 0 && <ul className="small">{out.added.map((a: any) => <li key={a.user_id}>{a.full_name}: {a.employee_code}</li>)}</ul>}
    {out.skipped.length > 0 && <><p><b>{out.skipped.length}</b> not added:</p><ul className="small">{out.skipped.map((x: any) => <li key={x.user_id}>{x.full_name ?? x.user_id}: {x.reason}</li>)}</ul></>}
    <p className="muted small">Add each person's department, designation, salary and shift from their employee page.</p></Modal>;
  return <Modal wide title="Add existing staff as employees" onClose={onClose} footer={<button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} disabled={busy || !pick.size} onClick={go}>{busy ? 'Adding…' : `Add ${pick.size} as employees`}</button>}>
    <p className="muted small">These staff logins have no HR profile yet. Each one gets an employee ID, leave balances and a welcome note. Their login, roles and password stay as they are. Salary, department and shift can be filled in afterwards.</p>
    <div className="row gap-s" style={{ marginBottom: 6 }}><button className="btn sm" onClick={() => setPick(new Set(staff.map((x) => x.id)))}>Select all</button><button className="btn sm" onClick={() => setPick(new Set())}>Clear</button></div>
    <div className="table-wrap" style={{ maxHeight: 320, overflowY: 'auto' }}><table className="t"><tbody>{staff.map((x) => <tr key={x.id} onClick={() => toggle(x.id)} style={{ cursor: 'pointer' }}>
      <td className="chk"><input type="checkbox" checked={pick.has(x.id)} onChange={() => toggle(x.id)} onClick={(e) => e.stopPropagation()} aria-label={`Add ${x.full_name}`} /></td>
      <td><b>{x.full_name}</b><div className="muted small">{x.email}</div></td><td className="small">{x.mobile ?? ''}</td><td className="small muted">{x.roles}</td></tr>)}</tbody></table></div>
    <Field label="Joining date"><select className="input" value={join} onChange={(e) => setJoin(e.target.value as any)} style={{ maxWidth: 320 }}><option value="login_created">The day their staff login was created</option><option value="date">One date for everyone</option><option value="none">Leave empty (fill in later)</option></select></Field>
    {join === 'date' && <Field label="Date"><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ maxWidth: 200 }} /></Field>}
    <label className="row gap-s small"><input type="checkbox" checked={onb} onChange={(e) => setOnb(e.target.checked)} /> Also start the joining checklist (usually not needed for people already working here)</label>
  </Modal>;
}
function EmployeeForm({ settings, emp, onClose, onDone }: { settings: any; emp?: any; onClose: () => void; onDone: () => void }) {
  const staff = useFetch(() => (emp ? Promise.resolve([]) : api.get('/api/hr/staff-without-profile').then((r) => r.data)), []);
  const people = useFetch(() => api.get('/api/hr/employees').then((r) => r.data), []);
  const [f, setF] = useState<any>(emp ? { ...emp, basic: emp.pay.basic, hra: emp.pay.hra, allowances: emp.pay.allowances, pf_applicable: emp.pay.pf_applicable, shift_name: emp.shift.name, shift_start: emp.shift.start, shift_end: emp.shift.end, grace_minutes: emp.shift.grace_minutes, week_offs: emp.shift.week_offs }
    : { user_id: '', employee_code: '', department: '', designation: '', join_date: todayYmd(), reporting_manager_id: '', phone: '', address: '', emergency_contact: '', basic: '', hra: '', allowances: '', pf_applicable: true, shift_name: 'General', shift_start: '09:00', shift_end: '18:00', grace_minutes: 15, week_offs: [0] });
  const { busy, run } = useAction(); const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const body = () => ({ employee_code: f.employee_code || null, department: f.department || null, designation: f.designation || null, join_date: f.join_date || null, reporting_manager_id: f.reporting_manager_id || null, phone: f.phone || null, address: f.address || null, emergency_contact: f.emergency_contact || null,
    basic: Number(f.basic || 0), hra: Number(f.hra || 0), allowances: Number(f.allowances || 0), pf_applicable: !!f.pf_applicable, shift_name: f.shift_name, shift_start: f.shift_start, shift_end: f.shift_end, grace_minutes: Number(f.grace_minutes || 0), week_offs: f.week_offs });
  const save = () => run(async () => { if (emp) await api.put(`/api/hr/employees/${emp.user_id}`, body()); else await api.post('/api/hr/employees', { user_id: f.user_id, ...body() }); onDone(); onClose(); }, emp ? 'Saved' : 'Employee added');
  const money = (k: string, l: string) => <Field label={l}><input className="input" inputMode="decimal" value={f[k]} onChange={(e) => set(k, e.target.value.replace(/[^\d.]/g, ''))} /></Field>;
  return <Modal wide title={emp ? `Edit ${emp.full_name}` : 'Add employee'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || (!emp && !f.user_id)} onClick={() => void save()}>{emp ? 'Save' : 'Add'}</button></>}>
    <div className="stack">
      {!emp && <Field label="Staff member" hint="Only staff logins without an HR profile are listed. Add a new person in Settings → Staff & Roles first.">
        <select className="input" value={f.user_id} onChange={(e) => set('user_id', e.target.value)}><option value="">Choose…</option>{(staff.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.full_name} · {u.email} ({u.roles})</option>)}</select></Field>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <Field label="Employee ID" hint={emp ? undefined : 'Leave empty to number automatically'}><input className="input" maxLength={30} value={f.employee_code} onChange={(e) => set('employee_code', e.target.value)} /></Field>
        <Field label="Department"><select className="input" value={f.department ?? ''} onChange={(e) => set('department', e.target.value)}><option value="">—</option>{settings.departments.map((d: string) => <option key={d}>{d}</option>)}</select></Field>
        <Field label="Designation"><select className="input" value={f.designation ?? ''} onChange={(e) => set('designation', e.target.value)}><option value="">—</option>{settings.designations.map((d: string) => <option key={d}>{d}</option>)}</select></Field>
        <Field label="Joined on"><input className="input" type="date" value={f.join_date ?? ''} onChange={(e) => set('join_date', e.target.value)} /></Field>
        <Field label="Reports to"><select className="input" value={f.reporting_manager_id ?? ''} onChange={(e) => set('reporting_manager_id', e.target.value)}><option value="">—</option>{(people.data ?? []).filter((p: any) => p.user_id !== emp?.user_id).map((p: any) => <option key={p.user_id} value={p.user_id}>{p.full_name}</option>)}</select></Field>
        <Field label="Phone"><input className="input" maxLength={20} value={f.phone ?? ''} onChange={(e) => set('phone', e.target.value)} /></Field>
      </div>
      <h4 style={{ margin: '8px 0 0' }}>Monthly salary (₹)</h4>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>{money('basic', 'Basic')}{money('hra', 'HRA')}{money('allowances', 'Other allowances')}
        <label className="row gap-s" style={{ alignSelf: 'end' }}><input type="checkbox" checked={!!f.pf_applicable} onChange={(e) => set('pf_applicable', e.target.checked)} /> Deduct provident fund</label></div>
      <div className="muted small">Gross: {fmtMoney(Number(f.basic || 0) + Number(f.hra || 0) + Number(f.allowances || 0))} a month.</div>
      <h4 style={{ margin: '8px 0 0' }}>Shift</h4>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
        <Field label="Shift name"><input className="input" maxLength={40} value={f.shift_name} onChange={(e) => set('shift_name', e.target.value)} /></Field>
        <Field label="Starts"><input className="input" type="time" value={f.shift_start} onChange={(e) => set('shift_start', e.target.value)} /></Field>
        <Field label="Ends"><input className="input" type="time" value={f.shift_end} onChange={(e) => set('shift_end', e.target.value)} /></Field>
        <Field label="Grace (minutes)"><input className="input" inputMode="numeric" value={f.grace_minutes} onChange={(e) => set('grace_minutes', e.target.value.replace(/\D/g, ''))} /></Field>
      </div>
      <div className="row gap-s wrap"><span className="muted">Week off:</span>{DAYS.map((d, i) => <label key={d} className="row gap-s"><input type="checkbox" checked={f.week_offs.includes(i)} onChange={(e) => set('week_offs', e.target.checked ? [...f.week_offs, i] : f.week_offs.filter((x: number) => x !== i))} />{d}</label>)}</div>
      <Field label="Address"><textarea className="input" rows={2} maxLength={400} value={f.address ?? ''} onChange={(e) => set('address', e.target.value)} /></Field>
      <Field label="Emergency contact"><input className="input" maxLength={200} value={f.emergency_contact ?? ''} onChange={(e) => set('emergency_contact', e.target.value)} /></Field>
    </div>
  </Modal>;
}

export function HrEmployee() {
  const { userId } = useParams(); const { can } = useAuth(); const manage = can('hr:manage');
  const q = useFetch(() => api.get(`/api/hr/employees/${userId}`).then((r) => r.data), [userId]); const s = useSettings();
  const [month, setMonth] = useState(thisMonth()); const att = useFetch(() => api.get(`/api/hr/attendance/employee/${userId}?month=${month}`).then((r) => r.data), [userId, month]);
  const [tab, setTab] = useState<'overview' | 'attendance' | 'documents' | 'pay' | 'letters' | 'activity'>('overview'); const [edit, setEdit] = useState(false); const [exit, setExit] = useState(false); const [bal, setBal] = useState<any>(null);
  const { busy, run } = useAction(); const [cat, setCat] = useState('Offer letter'); const [exp, setExp] = useState('');
  return <Async q={q}>{(d: any) => { const e = d.employee; return <>
    <HrBand title={e.full_name} avatar={e.full_name} sub={`${e.designation ?? 'No designation'} · ${e.department ?? 'No department'}${e.manager_name ? ` · reports to ${e.manager_name}` : ''}`}
      meta={<><Badge>{e.employee_code}</Badge><Badge tone={e.status === 'active' ? 'ok' : 'bad'}>{e.status === 'exited' ? 'Left' : e.status === 'active' ? 'Active' : 'Inactive'}</Badge>{e.join_date && <Badge tone="info">Joined {fmtDate(e.join_date)}</Badge>}<Badge>{e.shift.name} {e.shift.start}–{e.shift.end}</Badge></>}
      actions={<><Link className="btn" to="/hrms/employees">← Employees</Link>{manage && <><button className="btn" onClick={() => setEdit(true)}>Edit</button>
        {e.status === 'exited' ? <button className="btn" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/employees/${e.user_id}/rejoin`).then(q.reload), 'Marked active again')}>Rejoin</button> : <button className="btn" onClick={() => setExit(true)}>Mark as left</button>}</>}</>} />
    <Tabs tabs={[{ id: 'overview', label: 'Overview' }, { id: 'attendance', label: 'Attendance' }, { id: 'documents', label: `Documents (${d.documents.length})` }, { id: 'pay', label: 'Bank, advances & exit' }, { id: 'letters', label: 'Letters & checklists' }, { id: 'activity', label: 'Activity timeline' }]} value={tab} onChange={setTab} />
    {tab === 'overview' && <div className="stack">
      {e.status !== 'active' && <div className="card card-pad" style={{ background: '#fee2e2' }}>Status: <b>{e.status === 'exited' ? `Left on ${fmtDate(e.exit_date)}` : 'Inactive'}</b></div>}
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}><div><b>{d.month.present}</b><span>Office days this month</span></div><div><b>{d.month.wfh}</b><span>From home</span></div><div><b>{d.month.leave}</b><span>Leave</span></div><div><b>{d.month.absent}</b><span>Absent</span></div><div><b>{d.month.late}</b><span>Late</span></div><div><b>{hm(d.month.minutes)}</b><span>Hours</span></div></div>
      <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Details</h3><table className="t"><tbody>
          <tr><td className="muted">Email</td><td>{e.email}</td></tr><tr><td className="muted">Phone</td><td>{e.phone ?? '—'}</td></tr><tr><td className="muted">Joined</td><td>{fmtDate(e.join_date)}</td></tr>
          <tr><td className="muted">Shift</td><td>{e.shift.name} {e.shift.start}–{e.shift.end} · grace {e.shift.grace_minutes} min · off {e.shift.week_offs.map((x: number) => DAYS[x]).join(', ') || 'none'}</td></tr>
          <tr><td className="muted">Salary</td><td>Basic {fmtMoney(e.pay.basic)} · HRA {fmtMoney(e.pay.hra)} · Allowances {fmtMoney(e.pay.allowances)}{e.pay.pf_applicable ? ' · PF' : ''}</td></tr>
          <tr><td className="muted">Emergency contact</td><td>{e.emergency_contact ?? '—'}</td></tr><tr><td className="muted">Address</td><td>{e.address ?? '—'}</td></tr><tr><td className="muted">Login</td><td><StatusBadge s={e.login_status} /></td></tr>
        </tbody></table></div>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Leave balance {todayYmd().slice(0, 4)}</h3><table className="t"><tbody>{d.balances.map((b: any) => <tr key={b.leave_type}><td>{LEAVE_LABEL[b.leave_type]}</td><td>{b.used} used of {b.allotted}{b.pending ? ` · ${b.pending} waiting` : ''}</td>
          <td className="right">{manage && <button className="btn sm" onClick={() => setBal({ leave_type: b.leave_type, allotted: String(b.allotted) })}>Change</button>}</td></tr>)}</tbody></table>
          <h3>Recent leave</h3>{d.leaves.slice(0, 6).map((l: any) => <div key={l.id} className="small row" style={{ justifyContent: 'space-between' }}><span>{LEAVE_LABEL[l.leave_type]} · {fmtDate(l.from_date)}{l.to_date !== l.from_date ? ` – ${fmtDate(l.to_date)}` : ''} ({Number(l.days)})</span><StatusBadge s={l.status} /></div>)}{!d.leaves.length && <p className="muted">None.</p>}</div>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Tasks</h3>{d.tasks.map((t: any) => <div key={t.id} className="small row" style={{ justifyContent: 'space-between' }}><span>{t.title}</span><StatusBadge s={t.status} /></div>)}{!d.tasks.length && <p className="muted">None.</p>}
          <h3>Salary history</h3>{d.payroll.map((p: any) => <div key={p.id} className="small row" style={{ justifyContent: 'space-between' }}><span>{p.pay_month} · {fmtMoney(p.net)}</span><StatusBadge s={p.status} /></div>)}{!d.payroll.length && <p className="muted">None.</p>}</div>
      </div>
    </div>}
    {tab === 'attendance' && <div className="stack"><div className="row gap-s"><input className="input" style={{ width: 180 }} type="month" value={month} onChange={(ev) => setMonth(ev.target.value || thisMonth())} aria-label="Month" />{manage && <AddAttendanceButton userId={e.user_id} onDone={() => { att.reload(); q.reload(); }} />}</div>
      <Async q={att}>{(a: any) => <div className="card card-pad"><MonthGrid days={a.days} /></div>}</Async></div>}
    {tab === 'documents' && <div className="stack">
      {manage && <div className="card card-pad row wrap gap-s" style={{ alignItems: 'flex-end' }}>
        <Field label="Document"><input className="input" maxLength={40} value={cat} onChange={(ev) => setCat(ev.target.value)} /></Field>
        <Field label="Expires on (if any)"><input className="input" type="date" value={exp} onChange={(ev) => setExp(ev.target.value)} /></Field>
        <FilePick label="Upload for this employee" busy={busy} onFile={(f) => void run(async () => { await api.upload2(`/api/hr/employees/${e.user_id}/documents?name=${encodeURIComponent(f.name)}&category=${encodeURIComponent(cat)}${exp ? `&expires_on=${exp}` : ''}`, f); q.reload(); }, 'Uploaded')} /></div>}
      <div className="card card-pad"><table className="t"><thead><tr><th>Document</th><th>File</th><th>Expires</th><th>Added by</th><th /></tr></thead><tbody>
        {d.documents.map((x: any) => <tr key={x.id}><td>{x.category}</td><td>{x.name}</td><td>{x.expires_on ? <Badge tone={x.expires_on < todayYmd() ? 'bad' : ''}>{fmtDate(x.expires_on)}</Badge> : '—'}</td><td>{x.uploaded_by_name}<div className="muted small">{fmtDate(x.created_at)}</div></td>
          <td className="right row gap-s"><button className="btn sm" onClick={() => void run(() => openHrFile(x.file_id, x.name))}>Download</button>{manage && <button className="btn sm" onClick={() => void run(() => api.del(`/api/hr/documents/${x.id}`).then(q.reload), 'Removed')}>Remove</button>}</td></tr>)}
        {!d.documents.length && <tr><td colSpan={5} className="muted">No documents.</td></tr>}
      </tbody></table></div></div>}
    {tab === 'pay' && <EmployeePay emp={e} onChanged={q.reload} />}
    {tab === 'letters' && <EmployeeLetters emp={e} />}
    {tab === 'activity' && <div className="card card-pad"><table className="t"><thead><tr><th>When</th><th>What</th><th>Details</th><th>By</th></tr></thead><tbody>
      {d.activity.map((a: any, i: number) => <tr key={i}><td className="small">{fmtDateTime(a.created_at)}</td><td>{ACTION_LABEL(a.action)}</td><td>{a.detail}</td><td>{a.actor ?? '—'}</td></tr>)}</tbody></table>
      {!d.activity.length && <p className="muted">Nothing yet.</p>}</div>}
    {edit && s.data && <EmployeeForm settings={s.data} emp={e} onClose={() => setEdit(false)} onDone={q.reload} />}
    {exit && <ExitModal userId={e.user_id} onClose={() => setExit(false)} onDone={q.reload} />}
    {bal && <Modal title={`Change ${LEAVE_LABEL[bal.leave_type]}`} onClose={() => setBal(null)} footer={<><button className="btn" onClick={() => setBal(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void run(async () => { await api.put(`/api/hr/employees/${e.user_id}/leave-balance`, { year: Number(todayYmd().slice(0, 4)), leave_type: bal.leave_type, allotted: Number(bal.allotted) }); setBal(null); q.reload(); }, 'Saved')}>Save</button></>}>
      <Field label={`Days allowed in ${todayYmd().slice(0, 4)}`}><input className="input" inputMode="decimal" value={bal.allotted} onChange={(ev) => setBal({ ...bal, allotted: ev.target.value.replace(/[^\d.]/g, '') })} /></Field></Modal>}
  </>; }}</Async>;
}
function ExitModal({ userId, onClose, onDone }: { userId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ exit_date: todayYmd(), note: '' }); const { busy, run } = useAction();
  return <Modal title="Mark as left" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/hr/employees/${userId}/exit`, f); onDone(); onClose(); }, 'Saved')}>Save</button></>}>
    <Field label="Last working day"><input className="input" type="date" value={f.exit_date} onChange={(e) => setF({ ...f, exit_date: e.target.value })} /></Field>
    <Field label="Note"><input className="input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. resigned, moved city" /></Field>
    <p className="muted small" style={{ margin: 0 }}>Their records stay. To stop them signing in, switch off their login in Settings → Staff & Roles.</p>
  </Modal>;
}
function AddAttendanceButton({ userId, onDone }: { userId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false); const [f, setF] = useState({ work_date: todayYmd(), kind: 'office', check_in: '09:00', check_out: '18:00', note: '' }); const { busy, run } = useAction();
  return <><button className="btn" onClick={() => setOpen(true)}>Record a day</button>
    {open && <Modal title="Record attendance" onClose={() => setOpen(false)} footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void run(async () => { await api.post('/api/hr/attendance', { user_id: userId, ...f }); setOpen(false); onDone(); }, 'Saved')}>Save</button></>}>
      <div className="row gap-s"><Field label="Date"><input className="input" type="date" max={todayYmd()} value={f.work_date} onChange={(e) => setF({ ...f, work_date: e.target.value })} /></Field>
        <Field label="Where"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="office">Office</option><option value="wfh">Home</option></select></Field></div>
      <div className="row gap-s"><Field label="In"><input className="input" type="time" value={f.check_in} onChange={(e) => setF({ ...f, check_in: e.target.value })} /></Field><Field label="Out"><input className="input" type="time" value={f.check_out} onChange={(e) => setF({ ...f, check_out: e.target.value })} /></Field></div>
      <Field label="Note"><input className="input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. school visit all day" /></Field>
    </Modal>}</>;
}

// ------------------------------------------------------------------ attendance board
export function HrAttendance() {
  const [date, setDate] = useState(todayYmd()); const [dept, setDept] = useState(''); const s = useSettings();
  const q = useFetch(() => api.get(`/api/hr/attendance/daily${qs({ date, department: dept })}`).then((r) => r.data), [date, dept]); const nav = useNavigate();
  const [show, setShow] = useState('');
  return <>
    <HrBand title="Attendance board" sub="Everyone's day at a glance. Late means the first office check-in came after the shift start plus grace."
      actions={<><input className="input" style={{ width: 180 }} type="date" value={date} max={todayYmd()} onChange={(e) => setDate(e.target.value || todayYmd())} aria-label="Date" />
        <select className="input" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department"><option value="">All departments</option>{(s.data?.departments ?? []).map((d: string) => <option key={d}>{d}</option>)}</select>
        <button className="btn" onClick={() => void api.getFile(`/api/hr/analytics/export/attendance?month=${date.slice(0, 7)}`, `attendance-${date.slice(0, 7)}.csv`)}>Export month CSV</button><Link className="btn" to="/hrms/attendance-calendar">Month calendar</Link></>} />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}>
        {([['', d.summary.total, 'Employees'], ['present', d.summary.present, 'Office'], ['wfh', d.summary.wfh, 'Home'], ['leave', d.summary.leave, 'Leave'], ['absent', d.summary.absent, 'Absent'], ['late', d.summary.late, 'Late']] as [string, number, string][]).map(([k, n, l]) =>
          <button key={l} type="button" className={`drill${k === 'present' ? ' hl' : ''}${show === k && k ? ' on' : ''}`} title={k ? `Show only: ${l}` : 'Show everyone'} onClick={() => setShow(show === k ? '' : k)}><b>{n}</b><span>{l}</span></button>)}
      </div>
      <div className="card card-pad"><table className="t"><thead><tr><th>Employee</th><th>Department</th><th>Status</th><th>In</th><th>Out</th><th>Hours</th></tr></thead><tbody>
        {show && <tr><td colSpan={6} className="small" style={{ background: '#f8fafc' }}>Showing only: <b>{show === 'late' ? 'late' : DAY_TONE[show]?.label ?? show}</b> · <button className="btn sm" onClick={() => setShow('')}>Show everyone</button></td></tr>}
        {d.rows.filter((r: any) => !show || (show === 'late' ? r.late : show === 'leave' ? r.status === 'leave' || r.status === 'half_leave' : r.status === show)).map((r: any) => <tr key={r.user_id} style={{ cursor: 'pointer' }} onClick={() => nav(`/hrms/employees/${r.user_id}`)}><td><div className="hr-person"><HrAvatar name={r.full_name} /><div style={{ minWidth: 0 }}><b>{r.full_name}</b><div className="muted small">{r.employee_code}</div></div></div></td><td>{r.department ?? '—'}</td>
          <td><span style={{ background: DAY_TONE[r.status]!.bg, color: DAY_TONE[r.status]!.fg, padding: '2px 8px', borderRadius: 6 }}>{DAY_TONE[r.status]!.label}{r.leave_type ? ` (${LEAVE_LABEL[r.leave_type]})` : ''}</span> {r.late && <Badge tone="bad">Late</Badge>}</td>
          <td>{r.first_in ?? '—'}</td><td>{r.last_out ?? (r.open ? <b>in now</b> : '—')}</td><td>{r.minutes ? hm(r.minutes) : '—'}</td></tr>)}
        {!d.rows.length && <tr><td colSpan={6} className="muted">No employees{dept ? ' in this department' : ''}.</td></tr>}
      </tbody></table></div>
    </div>}</Async>
  </>;
}

// ------------------------------------------------------------------ approvals
export function HrApprovals() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const [st, setSt] = useState<'pending' | 'done'>('pending'); const q = useFetch(() => api.get(`/api/hr/approvals?status=${st}`).then((r) => r.data), [st]);
  const [dec, setDec] = useState<any>(null); const { busy, run } = useAction(); const toast = useToast();
  const btns = (kind: string, id: string) => manage && st === 'pending' && <div className="row gap-s"><button className="btn sm primary" disabled={busy} onClick={() => setDec({ kind, id, decision: 'approved', note: '' })}>Approve</button><button className="btn sm" disabled={busy} onClick={() => setDec({ kind, id, decision: 'rejected', note: '' })}>Reject</button></div>;
  return <>
    <HrBand title="Approvals" sub="Leave, work from home, attendance corrections and letters. The employee is told as soon as you decide." />
    <Tabs tabs={[{ id: 'pending', label: 'Waiting' }, { id: 'done', label: 'Decided' }]} value={st} onChange={setSt} />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Leave</h3><table className="t"><thead><tr><th>Employee</th><th>Type</th><th>Dates</th><th>Days</th><th>Reason</th><th>{st === 'pending' ? '' : 'Decision'}</th></tr></thead><tbody>
        {d.leaves.map((l: any) => <tr key={l.id}><td><div className="hr-person"><HrAvatar name={l.full_name} /><div style={{ minWidth: 0 }}><b>{l.full_name}</b><div className="muted small">{l.employee_code} · {l.department ?? '—'}</div></div></div></td><td>{LEAVE_LABEL[l.leave_type]}</td><td>{fmtDate(l.from_date)}{l.to_date !== l.from_date && <> – {fmtDate(l.to_date)}</>}{l.half_day ? ' (half)' : ''}</td><td>{Number(l.days)}</td><td>{l.reason}</td>
          <td className="right">{st === 'pending' ? btns('leaves', l.id) : <><StatusBadge s={l.status} /><div className="muted small">{l.decided_by_name}{l.decision_note ? `: ${l.decision_note}` : ''}</div>{manage && l.status === 'approved' && l.from_date > todayYmd() && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/leaves/${l.id}/revoke`).then(q.reload), 'Cancelled, days returned')}>Cancel leave</button>}</>}</td></tr>)}
        {!d.leaves.length && <tr><td colSpan={6} className="muted">None.</td></tr>}
      </tbody></table></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Work from home and corrections</h3><table className="t"><thead><tr><th>Employee</th><th>Request</th><th>Date</th><th>Times</th><th>Reason</th><th /></tr></thead><tbody>
        {d.requests.map((r: any) => <tr key={r.id}><td><div className="hr-person"><HrAvatar name={r.full_name} /><div style={{ minWidth: 0 }}><b>{r.full_name}</b><div className="muted small">{r.employee_code}</div></div></div></td><td>{({ wfh: 'Work from home', regularization: 'Correction', comp_off: 'Comp-off', overtime: 'Overtime' } as Record<string, string>)[r.kind] ?? r.kind}</td><td>{fmtDate(r.work_date)}</td><td>{r.check_in ? `${r.check_in}–${r.check_out}` : r.kind === 'overtime' ? `${r.minutes} min` : r.kind === 'comp_off' ? `${Number(r.days)} day` : '—'}</td><td>{r.reason}</td>
          <td className="right">{st === 'pending' ? btns('requests', r.id) : <><StatusBadge s={r.status} /><div className="muted small">{r.decided_by_name}{r.decision_note ? `: ${r.decision_note}` : ''}</div></>}</td></tr>)}
        {!d.requests.length && <tr><td colSpan={6} className="muted">None.</td></tr>}
      </tbody></table></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Letters</h3><table className="t"><thead><tr><th>Employee</th><th>Letter</th><th>Asked</th><th>Status</th><th /></tr></thead><tbody>
        {d.documents.map((r: any) => <tr key={r.id}><td><b>{r.full_name}</b><div className="muted small">{r.employee_code}</div></td><td>{r.doc_type}{r.reason && <div className="muted small">{r.reason}</div>}</td><td>{fmtDate(r.created_at)}</td><td><StatusBadge s={r.status} /></td>
          <td className="right">{manage && ['pending', 'approved'].includes(r.status) ? <div className="row gap-s">
            {r.status === 'pending' && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/doc-requests/${r.id}/decide`, { decision: 'approved' }).then(q.reload), 'Accepted')}>Accept</button>}
            <Link className="btn sm" to={`/hrms/letters?user=${r.user_id}&doc=${r.id}&type=${encodeURIComponent(r.doc_type)}`}>Write from template</Link>
            <FilePick sm label="Upload letter" busy={busy} onFile={(f) => void run(async () => { await api.upload2(`/api/hr/doc-requests/${r.id}/issue?name=${encodeURIComponent(f.name)}`, f); q.reload(); }, 'Issued: the employee can download it')} />
            <button className="btn sm" disabled={busy} onClick={() => setDec({ kind: 'doc-requests', id: r.id, decision: 'rejected', note: '' })}>Decline</button></div>
            : r.file_id ? <button className="btn sm" onClick={() => void run(() => openHrFile(r.file_id, r.file_name))}>Download</button> : null}</td></tr>)}
        {!d.documents.length && <tr><td colSpan={5} className="muted">None.</td></tr>}
      </tbody></table></div>
    </div>}</Async>
    {dec && <Modal title={dec.decision === 'approved' ? 'Approve' : 'Reject'} onClose={() => setDec(null)} footer={<><button className="btn" onClick={() => setDec(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/hr/${dec.kind}/${dec.id}/decide`, { decision: dec.decision, note: dec.note || null }); setDec(null); q.reload(); toast(decidedMsg(r.data, dec.decision)); })}>{dec.decision === 'approved' ? 'Approve' : 'Reject'}</button></>}>
      {dec.kind === 'leaves' && dec.decision === 'approved' && <LeaveImpact id={dec.id} />}
      <Field label="Note to the employee (optional)"><input className="input" maxLength={300} value={dec.note} onChange={(e) => setDec({ ...dec, note: e.target.value })} /></Field></Modal>}
  </>;
}

/** Phase 59: before approving leave, how many of the same department are away those days. */
function LeaveImpact({ id }: { id: string }) {
  const q = useFetch(() => api.get(`/api/hr/leaves/${id}/impact`).then((r) => r.data), [id]);
  if (!q.data) return null; const d = q.data;
  return <p className="small" style={{ marginTop: 0, padding: 8, borderRadius: 8, background: d.warning ? '#fff1f0' : '#f8fafc', color: d.warning ? '#b91c1c' : undefined }}>
    {d.warning ?? (d.department ? `${d.worst_away} of ${d.team_size} in ${d.department} would be away on the busiest day.` : 'This person has no department, so team cover is not checked.')}</p>;
}

// ------------------------------------------------------------------ tasks
export function HrTasks() {
  const { can } = useAuth(); const manage = can('hr:manage');
  const [f, setF] = useState({ user_id: '', status: 'open' }); const q = useFetch(() => api.get(`/api/hr/tasks${qs(f)}`).then((r) => r.data), [f.user_id, f.status]);
  const emps = useFetch(() => api.get('/api/hr/employees').then((r) => r.data), []); const [add, setAdd] = useState(false); const { busy, run } = useAction();
  return <>
    <HrBand title="Tasks" sub="Give work to one person or many. Employees update the status and log time against each task." actions={manage && <button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} onClick={() => setAdd(true)}>+ Assign task</button>} />
    <div className="row gap-s wrap" style={{ marginBottom: 12 }}>
      <select className="input" style={{ maxWidth: 220 }} value={f.user_id} onChange={(e) => setF({ ...f, user_id: e.target.value })} aria-label="Employee"><option value="">Everyone</option>{(emps.data ?? []).map((e: any) => <option key={e.user_id} value={e.user_id}>{e.full_name}</option>)}</select>
      <select className="input" style={{ maxWidth: 160 }} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Status"><option value="open">Open</option><option value="pending">Pending</option><option value="in_progress">In progress</option><option value="completed">Completed</option><option value="all">All</option></select>
    </div>
    <Async q={q} empty={(r: any[]) => !r.length}>{(r: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Task</th><th>Employee</th><th>Due</th><th>Priority</th><th>Time</th><th>Status</th><th /></tr></thead><tbody>
      {r.map((t) => <tr key={t.id}><td><b>{t.title}</b>{t.detail && <div className="muted small">{t.detail}</div>}<div className="muted small">by {t.assigned_by_name ?? 'themselves'}</div></td><td>{t.full_name}<div className="muted small">{t.department ?? ''}</div></td>
        <td>{t.due_date ? <Badge tone={t.status !== 'completed' && t.due_date < todayYmd() ? 'bad' : ''}>{fmtDate(t.due_date)}</Badge> : '—'}</td><td>{t.priority}</td><td>{hm(Number(t.minutes_logged))}</td><td><StatusBadge s={t.status} /></td>
        <td className="right">{manage && <button className="btn sm" disabled={busy} onClick={() => { if (confirm(`Remove "${t.title}"?`)) void run(() => api.del(`/api/hr/tasks/${t.id}`).then(q.reload), 'Removed'); }}>Remove</button>}</td></tr>)}
    </tbody></table></div>}</Async>
    {add && <AssignTask emps={emps.data ?? []} onClose={() => setAdd(false)} onDone={q.reload} />}
  </>;
}
function AssignTask({ emps, onClose, onDone }: { emps: any[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState<{ user_ids: string[]; title: string; detail: string; due_date: string; priority: string }>({ user_ids: [], title: '', detail: '', due_date: '', priority: 'medium' }); const { busy, run } = useAction();
  return <Modal title="Assign a task" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.user_ids.length || f.title.trim().length < 2} onClick={() => void run(async () => { await api.post('/api/hr/tasks', { ...f, due_date: f.due_date || null }); onDone(); onClose(); }, 'Assigned')}>Assign</button></>}>
    <Field label="Task"><input className="input" maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
    <Field label="Details"><textarea className="input" rows={2} maxLength={1000} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} /></Field>
    <div className="row gap-s"><Field label="Due"><input className="input" type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
      <Field label="Priority"><select className="input" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field></div>
    <div><b>Who</b> <button className="btn sm" onClick={() => setF({ ...f, user_ids: f.user_ids.length === emps.length ? [] : emps.map((e) => e.user_id) })}>{f.user_ids.length === emps.length ? 'None' : 'Everyone'}</button>
      <div style={{ maxHeight: 220, overflow: 'auto', marginTop: 6 }}>{emps.map((e) => <label key={e.user_id} className="row gap-s"><input type="checkbox" checked={f.user_ids.includes(e.user_id)} onChange={(ev) => setF({ ...f, user_ids: ev.target.checked ? [...f.user_ids, e.user_id] : f.user_ids.filter((x) => x !== e.user_id) })} />{e.full_name} <span className="muted small">{e.department ?? ''}</span></label>)}</div></div>
  </Modal>;
}

// ------------------------------------------------------------------ announcements and holidays
export function HrAnnouncements() {
  const { can } = useAuth(); const manage = can('hr:manage'); const s = useSettings();
  const a = useFetch(() => api.get('/api/hr/announcements').then((r) => r.data), []);
  const [year, setYear] = useState(Number(todayYmd().slice(0, 4))); const h = useFetch(() => api.get(`/api/hr/holidays?year=${year}`).then((r) => r.data), [year]);
  const [f, setF] = useState({ title: '', message: '', department: '', priority: 'medium', tag: '' }); const [hol, setHol] = useState({ date: '', name: '', kind: 'national' }); const { busy, run } = useAction();
  return <>
    <HrBand title="Announcements and holidays" sub="Announcements reach everyone (or one department) as a notification. Holidays are left out of leave and attendance." />
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,3fr) minmax(0,2fr)', gap: 16 }}>
      <div className="stack">
        {manage && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Post an announcement</h3>
          <Field label="Title"><input className="input" maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="Message"><textarea className="input" rows={4} maxLength={5000} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Field>
          <div className="row gap-s wrap"><Field label="For"><select className="input" value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })}><option value="">Everyone</option>{(s.data?.departments ?? []).map((d: string) => <option key={d}>{d}</option>)}</select></Field>
            <Field label="Priority"><select className="input" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}><option value="low">Low</option><option value="medium">Normal</option><option value="high">Important</option></select></Field>
            <Field label="Tag"><input className="input" maxLength={40} value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })} placeholder="e.g. Policy, Event" /></Field></div>
          <button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} disabled={busy || f.title.trim().length < 2 || f.message.trim().length < 2} onClick={() => void run(async () => { const r = await api.post('/api/hr/announcements', { ...f, department: f.department || null, tag: f.tag || null }); setF({ title: '', message: '', department: '', priority: 'medium', tag: '' }); a.reload(); return r; }, 'Posted and sent')}>Post</button></div>}
        <Async q={a} empty={(r: any[]) => !r.length}>{(r: any[]) => <div className="stack">{r.map((x) => <div key={x.id} className="card card-pad" style={{ borderLeft: `4px solid ${x.priority === 'high' ? HR_RED : '#cbd5e1'}` }}>
          <div className="row" style={{ justifyContent: 'space-between' }}><b>{x.title}</b><span className="row gap-s"><span className="muted small">{fmtDateTime(x.created_at)}</span>{manage && <button className="btn sm" disabled={busy} onClick={() => { if (confirm('Delete this announcement?')) void run(() => api.del(`/api/hr/announcements/${x.id}`).then(a.reload), 'Deleted'); }}>Delete</button>}</span></div>
          <div className="row gap-s small">{x.tag && <Badge>{x.tag}</Badge>}<Badge tone="info">{x.department ?? 'Everyone'}</Badge></div><p style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{x.message}</p><div className="muted small">— {x.posted_by_name}</div></div>)}</div>}</Async>
      </div>
      <div className="card card-pad"><div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>Holidays</h3><select className="input" style={{ width: 100 }} value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">{[year - 1, year, year + 1].map((y) => <option key={y}>{y}</option>)}</select></div>
        <Async q={h}>{(r: any[]) => <table className="t"><tbody>{r.map((x) => <tr key={x.id}><td>{fmtDate(x.date)}</td><td>{x.name}</td><td><Badge>{x.kind}</Badge></td><td className="right">{manage && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/holidays/${x.id}`).then(h.reload), 'Removed')}>×</button>}</td></tr>)}
          {!r.length && <tr><td className="muted">No holidays for {year}.</td></tr>}</tbody></table>}</Async>
        {manage && <div className="stack" style={{ marginTop: 8 }}><div className="row gap-s"><Field label="Date"><input className="input" type="date" value={hol.date} onChange={(e) => setHol({ ...hol, date: e.target.value })} /></Field>
          <Field label="Kind"><select className="input" value={hol.kind} onChange={(e) => setHol({ ...hol, kind: e.target.value })}><option value="national">National</option><option value="festival">Festival</option><option value="company">Company</option><option value="optional">Optional (still a working day)</option></select></Field></div>
          <Field label="Name"><input className="input" maxLength={120} value={hol.name} onChange={(e) => setHol({ ...hol, name: e.target.value })} placeholder="e.g. Diwali" /></Field>
          <button className="btn" disabled={busy || !hol.date || hol.name.trim().length < 2} onClick={() => void run(async () => { await api.post('/api/hr/holidays', hol); setHol({ date: '', name: '', kind: 'national' }); h.reload(); }, 'Added')}>Add holiday</button></div>}
      </div>
    </div>
  </>;
}
