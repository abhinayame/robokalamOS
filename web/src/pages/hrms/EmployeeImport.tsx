import { useState } from 'react';
import { api, friendly } from '../../api';
import { useAuth } from '../../auth';
import { Badge, Modal, useToast } from '../../components/ui';
import { SAMPLE_HINT, downloadSampleCsv } from '../../sampleCsv';
import { HR_RED } from './HrSelf';

const HEADER = ['email', 'full_name', 'mobile', 'role', 'employee_code', 'department', 'designation', 'join_date', 'reporting_manager_email',
  'basic', 'hra', 'allowances', 'pf_applicable', 'shift_start', 'shift_end', 'grace_minutes', 'week_offs'];
const SAMPLE_ROWS = [
  ['karthik.s@example.com', 'Karthik Subramanian', '9876543210', 'teacher', 'EMP-2027-101', 'Training', 'Senior trainer', '2027-01-05', '', 25000, 10000, 3000, 'yes', '09:00', '18:00', 15, 'Sun'],
  ['meena.r@example.com', 'Meena Rao', '9123456789', 'counsellor', '', 'Sales', 'Counsellor', '05/01/2027', 'karthik.s@example.com', 18000, 7200, 2000, 'no', '10:00', '19:00', 10, 'Sun|Sat'],
];
const STATUS: Record<string, [string, 'ok' | 'info' | 'warn' | 'bad']> = {
  add: ['Will be added', 'ok'], add_with_login: ['Login + employee', 'info'], already_employee: ['Already an employee: skipped', 'warn'], problem: ['Problem', 'bad'],
};

/** HRMS → Employees → Import from a file. Check first (nothing saved), then import; problems are listed per row. */
export function EmployeeImport({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { can } = useAuth(); const mayCreate = can('user:manage'); const toast = useToast();
  const [csv, setCsv] = useState(''); const [name, setName] = useState(''); const [o, setO] = useState({ create_logins: false, start_onboarding: true });
  const [res, setRes] = useState<any>(null); const [done, setDone] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const go = async (dry: boolean) => { setBusy(true); setErr(''); try {
    const r = await api.post('/api/hr/employees/import', { csv, dry_run: dry, ...o });
    if (dry) setRes(r.data); else { setDone(r.data); onDone(); toast(`${r.data.add + r.data.add_with_login} employee(s) added.`); }
  } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const logins = (done?.rows ?? []).filter((x: any) => x.temporary_password);
  const ready = res ? res.add + res.add_with_login : 0;
  const view = done ?? res;
  return <Modal wide title="Import employees from a file" onClose={onClose} footer={done ? <button className="btn primary" onClick={onClose}>Close</button> : <>
    <button className="btn" onClick={onClose}>Cancel</button>
    <button className="btn" disabled={busy || !csv} onClick={() => void go(true)}>Check the file</button>
    <button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} disabled={busy || !res || !ready} onClick={() => void go(false)}>{busy ? 'Working…' : `Import ${ready || ''} employee${ready === 1 ? '' : 's'}`}</button></>}>
    <div style={{ display: 'grid', gap: 10 }}>
      {!done && <>
        <p className="muted" style={{ margin: 0 }}>One row per person. Only <code>email</code> is required for people who already have a staff login. Dates can be <code>2027-01-05</code> or <code>05/01/2027</code> (day first); week offs like <code>Sun|Sat</code>; <code>pf_applicable</code> yes or no. Empty cells take the usual defaults (shift 09:00–18:00, 15 minutes grace, Sat and Sun off, PF yes). People who are already employees are skipped, never changed.</p>
        <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
          <button type="button" className="btn" onClick={() => downloadSampleCsv('employees-import-sample.csv', HEADER, SAMPLE_ROWS)}>⬇ Download sample file</button>
          <label className="btn">📄 {name || 'Choose the CSV file'}<input type="file" accept=".csv,text/csv" hidden onChange={async (e) => { const fl = e.target.files?.[0]; if (!fl) return; if (fl.size > 850_000) { setErr('The file is too big: split it into files under 800 KB.'); return; } setName(fl.name); setCsv(await fl.text()); setRes(null); setErr(''); }} /></label>
        </div>
        <p className="small muted" style={{ margin: 0 }}>{SAMPLE_HINT}</p>
        {mayCreate
          ? <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={o.create_logins} onChange={(e) => { setO({ ...o, create_logins: e.target.checked }); setRes(null); }} /> Create staff logins for emails that have none (needs <code>full_name</code> and <code>role</code>, e.g. teacher, counsellor, accountant, hr_manager)</label>
          : <p className="small muted" style={{ margin: 0 }}>Everyone in the file needs a staff login already (Settings → Staff & Roles). Your role cannot create logins.</p>}
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={o.start_onboarding} onChange={(e) => setO({ ...o, start_onboarding: e.target.checked })} /> Start the onboarding checklist for each new employee</label>
      </>}
      {err && <div className="err">{err}</div>}
      {view && <div className="card card-pad" style={{ background: 'var(--surface-2, #f7f7fb)' }}>
        <b>{done ? 'Done:' : 'The file has:'}</b> {view.add} {done ? 'added' : 'to add'}{view.add_with_login ? `, ${view.add_with_login} ${done ? 'added with a new login' : 'needing a new login'}` : ''}, {view.already_employee} already employees, {view.problem} with problems.
        {view.ignored_columns?.length > 0 && <p className="small muted" style={{ margin: '4px 0 0' }}>Columns not used: {view.ignored_columns.join(', ')}.</p>}
        <div style={{ maxHeight: 260, overflow: 'auto', marginTop: 8 }}><table className="t"><thead><tr><th>Row</th><th>Person</th><th>Result</th></tr></thead><tbody>
          {view.rows.map((x: any) => <tr key={x.row}><td>{x.row}</td><td>{x.full_name ?? '—'}<div className="small muted">{x.email}</div></td>
            <td><Badge tone={STATUS[x.status]![1]}>{STATUS[x.status]![0]}</Badge>{x.employee_code && <span className="small"> {x.employee_code}</span>}{x.reason && <div className="small" style={{ color: '#b42318' }}>{x.reason}</div>}</td></tr>)}
        </tbody></table></div>
      </div>}
      {logins.length > 0 && <div className="card card-pad">
        <b>New logins: give each person their temporary password.</b> They must change it at first sign-in. It is shown only now.
        <div className="row" style={{ marginTop: 8 }}><button className="btn sm" onClick={() => downloadSampleCsv('new-staff-logins.csv', ['full_name', 'email', 'temporary_password'], logins.map((x: any) => [x.full_name ?? '', x.email, x.temporary_password]))}>⬇ Download the list</button></div>
      </div>}
    </div>
  </Modal>;
}
