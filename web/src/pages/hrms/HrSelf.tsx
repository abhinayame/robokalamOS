import { useEffect, useRef, useState } from 'react';
import { HrAvatar, hrWhere } from './HrShell';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { api } from '../../api';
import { MARK_TONE } from './attTones';
import { useAuth } from '../../auth';
import { Async, Badge, Empty, Field, Modal, StatusBadge, Tabs, useAction, useFetch, useToast } from '../../components/ui';
import { fmtDate, fmtDateTime, fmtMoney } from '../../format';

/** Phase 56: HRMS SJ, the employee's own pages. Every staff member with an HR profile uses these. */
export const HR_RED = '#E8352A';
export const thisMonth = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);
export const todayYmd = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
export const hm = (min: number) => `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;
export const LEAVE_LABEL: Record<string, string> = { earned: 'Earned leave', sick: 'Sick leave', casual: 'Casual leave', maternity: 'Maternity leave', comp_off: 'Comp-off', unpaid: 'Unpaid leave' };
export const DAY_TONE: Record<string, { bg: string; fg: string; label: string }> = {
  present: { bg: '#dcfce7', fg: '#166534', label: 'Present' }, wfh: { bg: '#dbeafe', fg: '#1e40af', label: 'Work from home' }, leave: { bg: '#fef3c7', fg: '#92400e', label: 'Leave' },
  half_leave: { bg: '#fef9c3', fg: '#854d0e', label: 'Half-day leave' }, half_day: { bg: '#ffedd5', fg: '#9a3412', label: 'Half day' }, holiday: { bg: '#f3e8ff', fg: '#6b21a8', label: 'Holiday' }, weekoff: { bg: '#f1f5f9', fg: '#475569', label: 'Week off' },
  absent: { bg: '#fee2e2', fg: '#991b1b', label: 'Absent' }, untracked: { bg: '#f8fafc', fg: '#64748b', label: 'Before HRMS' }, upcoming: { bg: '#fff', fg: '#94a3b8', label: 'Upcoming' },
};
const timeOf = (d: string) => new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

/** /hrms: HR people land on the HR dashboard, everyone else on their own page. */
export function HrmsHome() {
  const { canAny } = useAuth();
  return <Navigate to={canAny('hr:read') ? '/hrms/dashboard' : '/hrms/me'} replace />;
}

/** The header strip shared by every HRMS SJ page. */
export function HrBand({ title, sub, actions, avatar, meta }: { title: string; sub?: string; actions?: React.ReactNode; avatar?: string; meta?: React.ReactNode }) {
  const { pathname } = useLocation(); const w = hrWhere(pathname.toLowerCase().replace(/\/$/, ''));
  return <header className="hr-head">
    <div className="hr-crumbs small"><span>HRMS SJ</span>{w.module && <><span aria-hidden>›</span><span>{w.module.label}</span></>}{w.page && w.page.label !== title && <><span aria-hidden>›</span><span>{w.page.label}</span></>}</div>
    <div className="hr-head-row">
      {avatar && <HrAvatar name={avatar} size={56} />}
      <div className="grow" style={{ minWidth: 0 }}><h1>{title}</h1>{sub && <p>{sub}</p>}{meta && <div className="hr-head-meta">{meta}</div>}</div>
      {actions && <div className="hr-head-actions">{actions}</div>}
    </div>
  </header>;
}
function NotEmployee({ company }: { company?: string | null }) {
  return <Empty icon="💼" title="You are not on HRMS SJ yet">Ask your HR manager to add you as an employee{company ? ` of ${company}` : ''}. Once added, you can check in, apply for leave and see payslips here.</Empty>;
}

// ------------------------------------------------------------------ My HR (home)
export function MyHr() {
  const prof = useFetch(() => api.get('/api/hr/me').then((r) => r.data), []);
  return <Async q={prof}>{(p: any) => p.employee ? <MyHome emp={p.employee} wfhNeedsApproval={p.wfh_needs_approval} geofence={p.geofence_mode ?? 'off'} waOffered={!!p.wa_alerts_offered} onSaved={prof.reload} selfie={!!p.selfie_check_in} tracking={p.track_on ? (p.track_consent ? 'on' : 'needs_consent') : 'off'} /> : <><HrBand title="My HR" /><NotEmployee company={p.company} /></>}</Async>;
}
/** The phone's location, when the browser gives it (HR may require check-in at a work location). */
export function currentPosition(): Promise<{ lat: number; lng: number; accuracy: number } | null> {
  if (!('geolocation' in navigator)) return Promise.resolve(null);
  return new Promise((resolve) => navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }), () => resolve(null), { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }));
}
/** Phase 58: a photo from the front camera (phones open the camera; computers open a file picker). Null if the person cancels. */
export function takePhoto(): Promise<File | null> {
  return new Promise((resolve) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.setAttribute('capture', 'user');
    i.onchange = () => resolve(i.files?.[0] ?? null); i.addEventListener('cancel', () => resolve(null)); i.click();
  });
}
/** Phase 58: tell the Android staff app (when HRMS SJ runs inside it) that the person checked in or out, so it starts or stops tracking. */
export const tellStaffApp = () => { try { (window as any).RKStaffApp?.dutyChanged?.(); } catch { /* not in the app */ } };
function MyHome({ emp, wfhNeedsApproval, geofence, waOffered, onSaved, selfie, tracking }: { emp: any; wfhNeedsApproval: boolean; geofence: string; waOffered: boolean; onSaved: () => void; selfie: boolean; tracking: 'off' | 'on' | 'needs_consent' }) {
  const q = useFetch(() => api.get('/api/hr/me/home').then((r) => r.data), []);
  const { busy, run } = useAction(); const toast = useToast(); const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const [profile, setProfile] = useState(false);
  return <>
    <HrBand title={`Hello, ${emp.full_name.split(' ')[0]}`} sub={`${emp.employee_code}${emp.designation ? ` · ${emp.designation}` : ''}${emp.department ? ` · ${emp.department}` : ''}`}
      actions={<button className="btn" onClick={() => setProfile(true)}>My profile</button>} />
    <Async q={q}>{(d: any) => {
      const open = d.open[0]; const worked = d.sessions.reduce((a: number, s: any) => a + (s.minutes ?? 0), 0) + (open ? Math.max(Math.floor((now - new Date(open.check_in_at).getTime()) / 60000), 0) : 0);
      return <div className="stack">
        <div className="card card-pad" style={{ borderTop: `4px solid ${HR_RED}` }}>
          <div className="row wrap" style={{ justifyContent: 'space-between', gap: 16 }}>
            <div><div className="muted small">{fmtDate(d.today)} · Shift {d.shift.name} {d.shift.start}–{d.shift.end} (grace {d.shift.grace_minutes} min)</div>
              <div style={{ fontSize: 28, fontWeight: 800 }}>{open ? <>Checked in {open.kind === 'wfh' ? '(home)' : '(office)'} at {timeOf(open.check_in_at)}</> : d.sessions.length ? 'Checked out' : 'Not checked in'}</div>
              <div className="muted">Worked today: <b>{hm(worked)}</b>{d.sessions.length > 1 && ` over ${d.sessions.length} sessions`}</div></div>
            <div className="row gap-s wrap">
              {open ? <button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} disabled={busy} onClick={() => void run(() => api.post('/api/hr/me/check-out').then(() => { q.reload(); tellStaffApp(); }), 'Checked out')}>Check out</button>
                : <>
                  <button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} disabled={busy} onClick={() => void run(async () => {
                    const photo = selfie ? await takePhoto() : null;
                    if (selfie && !photo) { toast('HR asks for a photo when you check in. Try again and take one.'); return; }
                    const pos = geofence === 'off' && tracking !== 'on' ? null : await currentPosition();
                    const r = await api.post('/api/hr/me/check-in', { kind: 'office', ...(pos ?? {}) }); q.reload(); tellStaffApp();
                    if (photo) await api.upload2(`/api/hr/track-me/selfie/${r.data.id}?name=${encodeURIComponent(photo.name || 'selfie.jpg')}`, photo).catch(() => toast('Checked in, but the photo did not upload.'));
                    toast(r.data?.place?.warning ? `Checked in. HR will see: ${r.data.place.warning}` : 'Checked in');
                  })}>Check in (office)</button>
                  <button className="btn" disabled={busy || !d.wfh_allowed_today} title={d.wfh_allowed_today ? '' : 'Working from home today needs HR approval first'} onClick={() => void run(() => api.post('/api/hr/me/check-in', { kind: 'wfh' }).then(q.reload), 'Checked in from home')}>Check in (from home)</button>
                </>}
            </div>
          </div>
          {tracking === 'needs_consent' && <p className="small" style={{ margin: '8px 0 0', color: HR_RED }}>HR switched on location tracking for you. It needs your agreement first: <Link to="/hrms/me/tracking">read how it works</Link>.</p>}
          {tracking === 'on' && open?.kind === 'office' && <p className="muted small" style={{ margin: '8px 0 0' }}>Your location is shared with HR until you check out. <Link to="/hrms/me/tracking">My tracking & visits</Link></p>}
          {selfie && !open && <p className="muted small" style={{ margin: '8px 0 0' }}>Office check-in asks for a photo.</p>}
          {geofence !== 'off' && !open && <p className="muted small" style={{ margin: '8px 0 0' }}>Office check-in uses your phone's location{geofence === 'enforce' ? ' and works only at a work location' : ''}. Allow location when the browser asks.</p>}
          {!d.wfh_allowed_today && wfhNeedsApproval && !open && <p className="muted small" style={{ margin: '8px 0 0' }}>Working from home needs HR approval. <Link to="/hrms/me/attendance">Send a WFH request</Link>.</p>}
        </div>
        <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
          <div><b>{d.month.present}</b><span>Office days this month</span></div><div><b>{d.month.wfh}</b><span>From home</span></div>
          <div><b>{d.month.leave}</b><span>Leave days</span></div><div><b>{d.month.late}</b><span>Late arrivals</span></div><div><b>{d.month.absent}</b><span>Absent</span></div>
        </div>
        <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
          <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Leave left</h3>
            {d.leave.map((b: any) => <div key={b.leave_type} className="row" style={{ justifyContent: 'space-between' }}><span>{LEAVE_LABEL[b.leave_type]}</span><b>{b.left} / {b.allotted}{b.pending ? <span className="muted small"> ({b.pending} waiting)</span> : null}</b></div>)}
            <Link className="btn sm" style={{ marginTop: 8 }} to="/hrms/me/leave">Apply for leave</Link></div>
          <div className="card card-pad"><h3 style={{ marginTop: 0 }}>My open tasks</h3>
            {d.tasks.length ? d.tasks.map((t: any) => <div key={t.id} className="row" style={{ justifyContent: 'space-between' }}><span>{t.title}</span><span className="muted small">{t.due_date ? fmtDate(t.due_date) : ''} <Badge tone={t.priority === 'high' ? 'bad' : ''}>{t.priority}</Badge></span></div>) : <p className="muted">Nothing open.</p>}
            <Link className="btn sm" style={{ marginTop: 8 }} to="/hrms/me/tasks">All tasks</Link></div>
          <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Announcements</h3>
            {d.announcements.length ? d.announcements.map((a: any) => <div key={a.id} style={{ marginBottom: 8 }}><b>{a.title}</b> {a.priority === 'high' && <Badge tone="bad">Important</Badge>}<div className="small muted">{a.message.slice(0, 140)}</div></div>) : <p className="muted">None yet.</p>}
            {d.holidays.length > 0 && <><h4 style={{ marginBottom: 4 }}>Next holidays</h4>{d.holidays.map((h: any) => <div key={h.date} className="small">{fmtDate(h.date)} · {h.name}</div>)}</>}</div>
        </div>
      </div>;
    }}</Async>
    {profile && <ProfileModal emp={emp} waOffered={waOffered} onClose={() => { setProfile(false); onSaved(); }} />}
  </>;
}
function ProfileModal({ emp, waOffered, onClose }: { emp: any; waOffered: boolean; onClose: () => void }) {
  const [wa, setWa] = useState(emp.wa_phone ?? emp.phone ?? ''); const [agree, setAgree] = useState(false);
  const [f, setF] = useState({ phone: emp.phone ?? '', address: emp.address ?? '', emergency_contact: emp.emergency_contact ?? '' }); const { busy, run } = useAction();
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return <Modal title="My profile" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button><button className="btn primary" disabled={busy} onClick={() => void run(() => api.put('/api/hr/me', f).then(onClose), 'Saved')}>Save</button></>}>
    <div className="stack">
      <table className="t"><tbody>
        <tr><td className="muted">Employee ID</td><td>{emp.employee_code}</td></tr><tr><td className="muted">Email</td><td>{emp.email}</td></tr>
        <tr><td className="muted">Department / designation</td><td>{emp.department ?? '—'} / {emp.designation ?? '—'}</td></tr><tr><td className="muted">Joined</td><td>{fmtDate(emp.join_date)}</td></tr>
        <tr><td className="muted">Reports to</td><td>{emp.manager_name ?? '—'}</td></tr>
        <tr><td className="muted">Shift</td><td>{emp.shift.name} {emp.shift.start}–{emp.shift.end}, week off {emp.shift.week_offs.map((d: number) => days[d]).join(', ') || 'none'}</td></tr>
        <tr><td className="muted">Monthly pay (gross)</td><td>{fmtMoney(emp.pay.basic + emp.pay.hra + emp.pay.allowances)}</td></tr>
        <tr><td className="muted">Salary bank account</td><td>{emp.bank_account ? `${emp.bank_account}${emp.bank_ifsc ? ` · ${emp.bank_ifsc}` : ''}` : 'Not added: ask HR'}</td></tr>
      </tbody></table>
      <p className="muted small" style={{ margin: 0 }}>Ask HR to change your department, shift or salary. You can update your own contact details:</p>
      <Field label="Phone"><input className="input" maxLength={20} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      <Field label="Address"><textarea className="input" rows={2} maxLength={400} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
      <Field label="Emergency contact" hint="Name, relation and phone"><input className="input" maxLength={200} value={f.emergency_contact} onChange={(e) => setF({ ...f, emergency_contact: e.target.value })} /></Field>
      {waOffered && <div className="card card-pad" style={{ background: '#f8fafc' }}>
        <b>HR alerts on WhatsApp</b>
        {emp.wa_alerts_on ? <div className="row gap-s wrap" style={{ marginTop: 6 }}><span>On, to {emp.wa_phone}.</span><button className="btn sm" disabled={busy} onClick={() => void run(() => api.put('/api/hr/me/whatsapp', { on: false }).then(onClose), 'Switched off')}>Switch off</button></div>
          : <div className="stack" style={{ marginTop: 6 }}><p className="muted small" style={{ margin: 0 }}>Get leave decisions, payslips and new tasks on WhatsApp. Only HR messages; switch off any time.</p>
            <Field label="WhatsApp number"><input className="input" maxLength={20} value={wa} onChange={(e) => setWa(e.target.value)} /></Field>
            <label className="row gap-s small"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I agree to get HR messages on this WhatsApp number.</label>
            <button className="btn sm" disabled={busy || !agree || wa.replace(/\D/g, '').length < 10} onClick={() => void run(() => api.put('/api/hr/me/whatsapp', { on: true, phone: wa }).then(onClose), 'Switched on')}>Switch on</button></div>}
      </div>}
    </div>
  </Modal>;
}

// ------------------------------------------------------------------ attendance calendar (shared with HR)
export function MonthGrid({ days }: { days: any[] }) {
  const first = new Date(`${days[0].date}T00:00:00Z`).getUTCDay(); const cells = [...Array(first).fill(null), ...days];
  return <div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4 }}>
      {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <div key={d} className="small muted" style={{ textAlign: 'center' }}>{d}</div>)}
      {cells.map((c, i) => c ? <div key={c.date} title={`${DAY_TONE[c.status]!.label}${c.holiday ? `: ${c.holiday}` : ''}${c.leave_type ? ` (${LEAVE_LABEL[c.leave_type]})` : ''}`}
        style={{ background: DAY_TONE[c.status]!.bg, color: DAY_TONE[c.status]!.fg, borderRadius: 8, padding: 6, minHeight: 58, border: c.late ? `2px solid ${HR_RED}` : '1px solid #e2e8f0' }}>
        <div style={{ fontWeight: 700 }}>{Number(c.date.slice(8))}</div>
        {c.first_in && <div className="small">{c.first_in}–{c.last_out ?? (c.open ? 'now' : '?')}</div>}
        {c.minutes > 0 && <div className="small">{hm(c.minutes)}</div>}
        {c.mark && <div className="small" title={c.mark_note ?? undefined} style={{ fontWeight: 700 }}>{MARK_TONE[c.mark]?.label ?? c.mark} (HR)</div>}
        {!c.first_in && c.status !== 'upcoming' && c.status !== 'absent' && <div className="small">{c.holiday ?? DAY_TONE[c.status]!.label}</div>}
      </div> : <div key={`x${i}`} />)}
    </div>
    <div className="row wrap gap-s small" style={{ marginTop: 8 }}>{Object.entries(DAY_TONE).filter(([k]) => k !== 'upcoming').map(([k, t]) => <span key={k} style={{ background: t.bg, color: t.fg, padding: '2px 8px', borderRadius: 6 }}>{t.label}</span>)}<span style={{ border: `2px solid ${HR_RED}`, padding: '0 8px', borderRadius: 6 }}>Late</span></div>
  </div>;
}
export function MyAttendance() {
  const [month, setMonth] = useState(thisMonth());
  const q = useFetch(() => api.get(`/api/hr/me/attendance?month=${month}`).then((r) => r.data), [month]);
  const rq = useFetch(() => api.get('/api/hr/me/requests').then((r) => r.data), []);
  const [ask, setAsk] = useState<ReqKind | null>(null); const { run } = useAction();
  return <>
    <HrBand title="My attendance" sub="Each day from your check-ins, approved leave and holidays. A red border means you checked in after your shift start plus grace time."
      actions={<><input className="input" style={{ width: 180 }} type="month" value={month} onChange={(e) => setMonth(e.target.value || thisMonth())} aria-label="Month" />
        <button className="btn" onClick={() => setAsk('wfh')}>Ask to work from home</button><button className="btn" onClick={() => setAsk('regularization')}>Correct a day</button>
        <button className="btn" onClick={() => setAsk('comp_off')}>Comp-off for a holiday worked</button><button className="btn" onClick={() => setAsk('overtime')}>Claim overtime</button></>} />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}>
        <div><b>{d.totals.working_days}</b><span>Working days</span></div><div><b>{d.totals.present}</b><span>Office</span></div><div><b>{d.totals.wfh}</b><span>From home</span></div>
        <div><b>{d.totals.leave}</b><span>Leave</span></div><div><b>{d.totals.absent}</b><span>Absent</span></div><div><b>{d.totals.late}</b><span>Late</span></div><div><b>{hm(d.totals.minutes)}</b><span>Hours worked</span></div>
      </div>
      <div className="card card-pad"><MonthGrid days={d.days} /></div>
    </div>}</Async>
    <h3>My requests</h3>
    <Async q={rq} empty={(r: any[]) => !r.length}>{(r: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Type</th><th>Date</th><th>Times</th><th>Reason</th><th>Status</th><th /></tr></thead><tbody>
      {r.map((x) => <tr key={x.id}><td>{x.kind === 'wfh' ? 'Work from home' : 'Correction'}</td><td>{fmtDate(x.work_date)}</td><td>{x.check_in ? `${x.check_in}–${x.check_out}` : '—'}</td><td>{x.reason}{x.decision_note && <div className="muted small">HR: {x.decision_note}</div>}</td>
        <td><StatusBadge s={x.status} /></td><td className="right">{x.status === 'pending' && <button className="btn sm" onClick={() => void run(() => api.post(`/api/hr/me/requests/${x.id}/cancel`).then(rq.reload), 'Cancelled')}>Cancel</button>}</td></tr>)}
    </tbody></table></div>}</Async>
    {ask && <RequestModal kind={ask} onClose={() => setAsk(null)} onDone={() => { rq.reload(); q.reload(); }} />}
  </>;
}
type ReqKind = 'wfh' | 'regularization' | 'comp_off' | 'overtime';
const REQ_TITLE: Record<ReqKind, string> = { wfh: 'Ask to work from home', regularization: 'Correct a day', comp_off: 'Comp-off for working on a holiday or week-off', overtime: 'Claim overtime' };
function RequestModal({ kind, onClose, onDone }: { kind: ReqKind; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ work_date: todayYmd(), check_in: '09:00', check_out: '18:00', reason: '', days: 1, minutes: 60 }); const { busy, run } = useAction();
  const send = () => run(async () => { await api.post('/api/hr/me/requests', { kind, work_date: f.work_date, reason: f.reason, ...(kind === 'regularization' ? { check_in: f.check_in, check_out: f.check_out } : {}),
    ...(kind === 'comp_off' ? { days: f.days } : {}), ...(kind === 'overtime' ? { minutes: f.minutes } : {}) }); onDone(); onClose(); }, 'Sent to HR');
  return <Modal title={REQ_TITLE[kind]} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.reason.trim().length < 3} onClick={() => void send()}>Send to HR</button></>}>
    <div className="stack">
      <Field label="Date"><input className="input" type="date" value={f.work_date} onChange={(e) => setF({ ...f, work_date: e.target.value })} /></Field>
      {kind === 'regularization' && <div className="row gap-s"><Field label="Came in at"><input className="input" type="time" value={f.check_in} onChange={(e) => setF({ ...f, check_in: e.target.value })} /></Field><Field label="Left at"><input className="input" type="time" value={f.check_out} onChange={(e) => setF({ ...f, check_out: e.target.value })} /></Field></div>}
      <Field label="Reason"><textarea className="input" rows={2} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder={kind === 'wfh' ? 'e.g. internet installation at home' : 'e.g. forgot to check in'} /></Field>
      {kind === 'comp_off' && <><Field label="Comp-off earned"><select className="input" value={f.days} onChange={(e) => setF({ ...f, days: Number(e.target.value) })}><option value={1}>Full day</option><option value={0.5}>Half day</option></select></Field>
        <p className="muted small" style={{ margin: 0 }}>Only for a holiday or your week-off when you checked in and out. Once approved, take it as "Comp-off" leave before it expires.</p></>}
      {kind === 'overtime' && <><Field label="Overtime minutes"><input className="input" type="number" min={15} max={960} step={15} value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })} /></Field>
        <p className="muted small" style={{ margin: 0 }}>Up to the time your check-ins show beyond your shift that day. Approved overtime is paid with that month's salary.</p></>}
      {kind === 'regularization' && <p className="muted small" style={{ margin: 0 }}>When HR approves, these times replace your own check-ins for that day.</p>}
    </div>
  </Modal>;
}

// ------------------------------------------------------------------ leave
export function MyLeave() {
  const [year, setYear] = useState(Number(todayYmd().slice(0, 4)));
  const q = useFetch(() => api.get(`/api/hr/me/leaves?year=${year}`).then((r) => r.data), [year]); const [apply, setApply] = useState(false); const { run } = useAction();
  return <>
    <HrBand title="My leave" sub="Days are counted on working days only: your week-offs and holidays are left out." actions={<>
      <select className="input" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">{[year - 1, year, year + 1].map((y) => <option key={y}>{y}</option>)}</select>
      <button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} onClick={() => setApply(true)}>Apply for leave</button></>} />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>{d.balances.map((b: any) => <div key={b.leave_type}><b>{b.left}</b><span>{LEAVE_LABEL[b.leave_type]} left of {b.allotted}{b.pending ? ` · ${b.pending} waiting` : ''}</span></div>)}</div>
      <div className="card card-pad"><table className="t"><thead><tr><th>Type</th><th>Dates</th><th>Days</th><th>Reason</th><th>Status</th><th /></tr></thead><tbody>
        {d.leaves.map((l: any) => <tr key={l.id}><td>{LEAVE_LABEL[l.leave_type]}</td><td>{fmtDate(l.from_date)}{l.to_date !== l.from_date && <> – {fmtDate(l.to_date)}</>}{l.half_day ? ' (half day)' : ''}</td><td>{Number(l.days)}</td>
          <td>{l.reason}{l.decision_note && <div className="muted small">HR: {l.decision_note}</div>}</td><td><StatusBadge s={l.status} /></td>
          <td className="right">{(l.status === 'pending' || (l.status === 'approved' && l.from_date > todayYmd())) && <button className="btn sm" onClick={() => void run(() => api.post(`/api/hr/me/leaves/${l.id}/cancel`).then(q.reload), 'Cancelled')}>Cancel</button>}</td></tr>)}
        {!d.leaves.length && <tr><td colSpan={6} className="muted">No leave yet.</td></tr>}
      </tbody></table></div>
    </div>}</Async>
    {apply && <ApplyLeave onClose={() => setApply(false)} onDone={q.reload} />}
  </>;
}
function ApplyLeave({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ leave_type: 'casual', from_date: todayYmd(), to_date: todayYmd(), half_day: false, reason: '' });
  const [preview, setPreview] = useState<string>(''); const { busy, run } = useAction();
  useEffect(() => {
    let live = true;
    api.post('/api/hr/me/leaves/preview', { leave_type: f.leave_type, from_date: f.from_date, to_date: f.to_date, half_day: f.half_day })
      .then((r) => live && setPreview(`${r.data.days} working day${r.data.days === 1 ? '' : 's'}`)).catch((e) => live && setPreview(e.message));
    return () => { live = false; };
  }, [f.leave_type, f.from_date, f.to_date, f.half_day]);
  return <Modal title="Apply for leave" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.reason.trim().length < 3} onClick={() => void run(async () => { await api.post('/api/hr/me/leaves', f); onDone(); onClose(); }, 'Sent to HR')}>Apply</button></>}>
    <div className="stack">
      <Field label="Type"><select className="input" value={f.leave_type} onChange={(e) => setF({ ...f, leave_type: e.target.value })}>{Object.entries(LEAVE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <div className="row gap-s"><Field label="From"><input className="input" type="date" value={f.from_date} onChange={(e) => setF({ ...f, from_date: e.target.value, to_date: e.target.value > f.to_date ? e.target.value : f.to_date })} /></Field>
        <Field label="To"><input className="input" type="date" value={f.to_date} min={f.from_date} onChange={(e) => setF({ ...f, to_date: e.target.value })} /></Field></div>
      <label className="row gap-s"><input type="checkbox" checked={f.half_day} disabled={f.from_date !== f.to_date} onChange={(e) => setF({ ...f, half_day: e.target.checked })} /> Half day</label>
      <div className="muted">{preview}</div>
      <Field label="Reason"><textarea className="input" rows={2} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
    </div>
  </Modal>;
}

// ------------------------------------------------------------------ documents
export function FilePick({ label, onFile, busy, sm }: { label: string; onFile: (f: File) => void; busy?: boolean; sm?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return <><input ref={ref} type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ''; }} />
    <button className={`btn${sm ? ' sm' : ''}`} disabled={busy} onClick={() => ref.current?.click()}>{label}</button></>;
}
export const openHrFile = (id: string, name: string) => api.getFile(`/api/hr/files/${id}`, name);
export function MyDocuments() {
  const { me } = useAuth();
  const q = useFetch(() => api.get('/api/hr/me/documents').then((r) => r.data), []); const { busy, run } = useAction();
  const [cat, setCat] = useState('ID proof'); const [exp, setExp] = useState(''); const [ask, setAsk] = useState(false);
  return <>
    <HrBand title="My documents" sub="Keep your ID, certificates and letters in one place. Only you and HR can open them." actions={<button className="btn" onClick={() => setAsk(true)}>Request a letter</button>} />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="card card-pad row wrap gap-s" style={{ alignItems: 'flex-end' }}>
        <Field label="What is it?"><select className="input" value={cat} onChange={(e) => setCat(e.target.value)}>{['ID proof', 'PAN card', 'Aadhaar', 'Address proof', 'Education certificate', 'Experience letter', 'Bank details', 'Photo', 'Other'].map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Expires on (if any)"><input className="input" type="date" value={exp} onChange={(e) => setExp(e.target.value)} /></Field>
        <FilePick label="Upload a file" busy={busy} onFile={(f) => void run(async () => { await api.upload2(`/api/hr/me/documents?name=${encodeURIComponent(f.name)}&category=${encodeURIComponent(cat)}${exp ? `&expires_on=${exp}` : ''}`, f); q.reload(); }, 'Uploaded')} />
      </div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Files</h3><table className="t"><thead><tr><th>Document</th><th>File</th><th>Expires</th><th>Added by</th><th /></tr></thead><tbody>
        {d.uploads.map((u: any) => <tr key={u.id}><td>{u.category}</td><td>{u.name}</td><td>{u.expires_on ? fmtDate(u.expires_on) : '—'}</td><td>{u.uploaded_by_name}<div className="muted small">{fmtDate(u.created_at)}</div></td>
          <td className="right row gap-s"><button className="btn sm" onClick={() => void run(() => openHrFile(u.file_id, u.name))}>Download</button>
            {u.uploaded_by === me?.id && <button className="btn sm" onClick={() => void run(() => api.del(`/api/hr/me/documents/${u.id}`).then(q.reload), 'Removed')}>Remove</button>}</td></tr>)}
        {!d.uploads.length && <tr><td colSpan={5} className="muted">No files yet.</td></tr>}
      </tbody></table></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Letters I asked for</h3><table className="t"><thead><tr><th>Letter</th><th>Asked</th><th>Status</th><th /></tr></thead><tbody>
        {d.requests.map((r: any) => <tr key={r.id}><td>{r.doc_type}{r.reason && <div className="muted small">{r.reason}</div>}</td><td>{fmtDate(r.created_at)}</td><td><StatusBadge s={r.status} />{r.decision_note && <div className="muted small">{r.decision_note}</div>}</td>
          <td className="right">{r.file_id && <button className="btn sm" onClick={() => void run(() => openHrFile(r.file_id, r.file_name))}>Download</button>}</td></tr>)}
        {!d.requests.length && <tr><td colSpan={4} className="muted">None.</td></tr>}
      </tbody></table></div>
      {ask && <DocRequest types={d.types} onClose={() => setAsk(false)} onDone={q.reload} />}
    </div>}</Async>
  </>;
}
function DocRequest({ types, onClose, onDone }: { types: string[]; onClose: () => void; onDone: () => void }) {
  const [t, setT] = useState(types[0]!); const [reason, setReason] = useState(''); const { busy, run } = useAction();
  return <Modal title="Request a letter from HR" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => void run(async () => { await api.post('/api/hr/me/doc-requests', { doc_type: t, reason }); onDone(); onClose(); }, 'Sent to HR')}>Send</button></>}>
    <Field label="Letter"><select className="input" value={t} onChange={(e) => setT(e.target.value)}>{types.map((x) => <option key={x}>{x}</option>)}</select></Field>
    <Field label="What is it for?"><input className="input" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. home loan" /></Field>
  </Modal>;
}

// ------------------------------------------------------------------ tasks and time
export function MyTasks() {
  const q = useFetch(() => api.get('/api/hr/me/tasks').then((r) => r.data), []); const { busy, run } = useAction();
  const [add, setAdd] = useState(false); const [log, setLog] = useState<any>(null);
  return <>
    <HrBand title="My tasks" sub="Tasks from HR and your own. Log the time you spend so your weekly hours are on record." actions={<><button className="btn" onClick={() => setLog({})}>Log time</button><button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} onClick={() => setAdd(true)}>+ My task</button></>} />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="card card-pad"><table className="t"><thead><tr><th>Task</th><th>From</th><th>Due</th><th>Priority</th><th>Time logged</th><th>Status</th></tr></thead><tbody>
        {d.tasks.map((t: any) => <tr key={t.id}><td><b>{t.title}</b>{t.detail && <div className="muted small">{t.detail}</div>}</td><td>{t.assigned_by_name ?? 'Me'}</td>
          <td>{t.due_date ? <Badge tone={t.status !== 'completed' && t.due_date < todayYmd() ? 'bad' : ''}>{fmtDate(t.due_date)}</Badge> : '—'}</td><td><Badge tone={t.priority === 'high' ? 'bad' : t.priority === 'low' ? '' : 'warn'}>{t.priority}</Badge></td>
          <td>{hm(Number(t.minutes_logged))} <button className="btn sm" onClick={() => setLog({ task_id: t.id })}>+</button></td>
          <td><select className="input" value={t.status} disabled={busy} onChange={(e) => void run(() => api.patch(`/api/hr/me/tasks/${t.id}`, { status: e.target.value }).then(q.reload), 'Updated')}>
            <option value="pending">Pending</option><option value="in_progress">In progress</option><option value="completed">Completed</option></select></td></tr>)}
        {!d.tasks.length && <tr><td colSpan={6} className="muted">No tasks.</td></tr>}
      </tbody></table></div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Time log</h3><table className="t"><thead><tr><th>Date</th><th>Task</th><th>Time</th><th>Note</th><th /></tr></thead><tbody>
        {d.logs.map((l: any) => <tr key={l.id}><td>{fmtDate(l.work_date)}</td><td>{l.task_title ?? <span className="muted">General work</span>}</td><td>{hm(l.minutes)}</td><td>{l.note}</td>
          <td className="right"><button className="btn sm" onClick={() => void run(() => api.del(`/api/hr/me/time-logs/${l.id}`).then(q.reload), 'Removed')}>Remove</button></td></tr>)}
        {!d.logs.length && <tr><td colSpan={5} className="muted">Nothing logged yet.</td></tr>}
      </tbody></table></div>
      {add && <SelfTask onClose={() => setAdd(false)} onDone={q.reload} />}
      {log && <LogTime tasks={d.tasks} preset={log.task_id} onClose={() => setLog(null)} onDone={q.reload} />}
    </div>}</Async>
  </>;
}
function SelfTask({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: '', detail: '', due_date: '', priority: 'medium' }); const { busy, run } = useAction();
  return <Modal title="Add my task" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.title.trim().length < 2} onClick={() => void run(async () => { await api.post('/api/hr/me/tasks', { ...f, due_date: f.due_date || null }); onDone(); onClose(); }, 'Added')}>Add</button></>}>
    <Field label="Task"><input className="input" maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
    <Field label="Details"><textarea className="input" rows={2} maxLength={1000} value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} /></Field>
    <div className="row gap-s"><Field label="Due"><input className="input" type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
      <Field label="Priority"><select className="input" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field></div>
  </Modal>;
}
function LogTime({ tasks, preset, onClose, onDone }: { tasks: any[]; preset?: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ task_id: preset ?? '', work_date: todayYmd(), hours: '1', minutes: '0', note: '' }); const { busy, run } = useAction();
  const total = Number(f.hours || 0) * 60 + Number(f.minutes || 0);
  return <Modal title="Log time" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || total < 1} onClick={() => void run(async () => { await api.post('/api/hr/me/time-logs', { task_id: f.task_id || null, work_date: f.work_date, minutes: total, note: f.note }); onDone(); onClose(); }, 'Logged')}>Save</button></>}>
    <Field label="Task"><select className="input" value={f.task_id} onChange={(e) => setF({ ...f, task_id: e.target.value })}><option value="">General work</option>{tasks.filter((t) => t.status !== 'completed' || t.id === preset).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></Field>
    <div className="row gap-s"><Field label="Date"><input className="input" type="date" value={f.work_date} max={todayYmd()} onChange={(e) => setF({ ...f, work_date: e.target.value })} /></Field>
      <Field label="Hours"><input className="input" inputMode="numeric" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Minutes"><input className="input" inputMode="numeric" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value.replace(/\D/g, '') })} /></Field></div>
    <Field label="Note"><input className="input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
  </Modal>;
}

// ------------------------------------------------------------------ payslips
export function Payslip({ p }: { p: any }) {
  return <div className="stack" id="payslip">
    <div className="row" style={{ justifyContent: 'space-between' }}><div><b style={{ color: HR_RED, fontSize: 18 }}>{p.company}</b>{p.company_address && <div className="muted small">{p.company_address}</div>}</div>
      <div style={{ textAlign: 'right' }}><b>Payslip</b><div>{new Date(`${p.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</div></div></div>
    <table className="t"><tbody><tr><td className="muted">Employee</td><td>{p.employee?.full_name} ({p.employee?.employee_code})</td><td className="muted">Department</td><td>{p.employee?.department ?? '—'}</td></tr>
      <tr><td className="muted">Designation</td><td>{p.employee?.designation ?? '—'}</td><td className="muted">Days</td><td>{p.days.working} working · {p.days.present} worked · {p.days.paid_leave} paid leave · {p.days.loss_of_pay} unpaid</td></tr></tbody></table>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
      <table className="t"><thead><tr><th>Earnings</th><th className="right">₹</th></tr></thead><tbody>
        <tr><td>Basic</td><td className="right">{fmtMoney(p.earnings.basic)}</td></tr><tr><td>HRA</td><td className="right">{fmtMoney(p.earnings.hra)}</td></tr><tr><td>Allowances</td><td className="right">{fmtMoney(p.earnings.allowances)}</td></tr>
        {p.earnings.overtime > 0 && <tr><td>Overtime ({hm(p.earnings.overtime_minutes ?? 0)})</td><td className="right">{fmtMoney(p.earnings.overtime)}</td></tr>}
        {p.earnings.reimbursement > 0 && <tr><td>Expense claims repaid</td><td className="right">{fmtMoney(p.earnings.reimbursement)}</td></tr>}
        <tr><td><b>Gross</b></td><td className="right"><b>{fmtMoney(p.earnings.gross)}</b></td></tr></tbody></table>
      <table className="t"><thead><tr><th>Deductions</th><th className="right">₹</th></tr></thead><tbody>
        <tr><td>Provident fund</td><td className="right">{fmtMoney(p.deductions.pf)}</td></tr><tr><td>Income tax (TDS, estimate)</td><td className="right">{fmtMoney(p.deductions.tds)}</td></tr>
        <tr><td>Loss of pay</td><td className="right">{fmtMoney(p.deductions.loss_of_pay)}</td></tr>
        {p.deductions.pt > 0 && <tr><td>Professional tax</td><td className="right">{fmtMoney(p.deductions.pt)}</td></tr>}
        {p.deductions.esi > 0 && <tr><td>ESI</td><td className="right">{fmtMoney(p.deductions.esi)}</td></tr>}
        {p.deductions.lwf > 0 && <tr><td>Labour welfare fund</td><td className="right">{fmtMoney(p.deductions.lwf)}</td></tr>}
        {p.deductions.advance > 0 && <tr><td>Advance / loan instalment</td><td className="right">{fmtMoney(p.deductions.advance)}</td></tr>}
        <tr><td>Other</td><td className="right">{fmtMoney(p.deductions.other)}</td></tr></tbody></table>
    </div>
    <div className="card card-pad" style={{ background: '#fff5f4', borderColor: HR_RED }}><b>Net pay: {fmtMoney(p.net)}</b>{p.paid_at && <span className="muted"> · paid {fmtDate(p.paid_at)}{p.payment_ref ? `, ref ${p.payment_ref}` : ''}</span>}{p.note && <div className="small muted">{p.note}</div>}</div>
  </div>;
}
export function printPayslip() {
  const el = document.getElementById('payslip'); if (!el) return;
  const w = window.open('', '_blank', 'noopener,width=800,height=900'); if (!w) return;
  w.document.write(`<html><head><title>Payslip</title><style>body{font-family:system-ui,sans-serif;padding:24px}table{width:100%;border-collapse:collapse;margin:8px 0}td,th{border:1px solid #ddd;padding:6px;text-align:left}.right{text-align:right}.muted{color:#666}.card{border:1px solid #E8352A;padding:10px;border-radius:8px}</style></head><body>${el.innerHTML}</body></html>`);
  w.document.close(); w.focus(); w.print();
}
export function MyPayslips() {
  const q = useFetch(() => api.get('/api/hr/me/payslips').then((r) => r.data), []); const [open, setOpen] = useState<any>(null); const { run } = useAction();
  return <>
    <HrBand title="My payslips" sub="A payslip appears here once your salary for the month is marked paid." />
    <Async q={q} empty={(r: any[]) => !r.length}>{(r: any[]) => <div className="card card-pad"><table className="t"><thead><tr><th>Month</th><th className="right">Gross</th><th className="right">Net pay</th><th>Paid</th><th /></tr></thead><tbody>
      {r.map((p) => <tr key={p.id}><td>{p.pay_month}</td><td className="right">{fmtMoney(p.gross)}</td><td className="right"><b>{fmtMoney(p.net)}</b></td><td>{fmtDate(p.paid_at)}</td>
        <td className="right"><span className="row gap-s" style={{ justifyContent: 'flex-end' }}><button className="btn sm" onClick={() => void run(async () => setOpen((await api.get(`/api/hr/me/payslips/${p.pay_month}`)).data))}>View</button>
          <button className="btn sm" onClick={() => void run(() => api.getFile(`/api/hr/money/payslips/${p.id}/pdf`, `payslip-${p.pay_month}.pdf`))}>PDF</button></span></td></tr>)}
    </tbody></table></div>}</Async>
    {open && <Modal wide title={`Payslip ${open.month}`} onClose={() => setOpen(null)} footer={<><button className="btn" onClick={() => setOpen(null)}>Close</button><button className="btn primary" onClick={printPayslip}>Print / save PDF</button></>}><Payslip p={open} /></Modal>}
  </>;
}

// ------------------------------------------------------------------ announcements and holidays
export function MyAnnouncements() {
  const a = useFetch(() => api.get('/api/hr/me/announcements').then((r) => r.data), []);
  const h = useFetch(() => api.get('/api/hr/me/holidays').then((r) => r.data), []);
  return <>
    <HrBand title="Announcements and holidays" />
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', gap: 16 }}>
      <Async q={a} empty={(r: any[]) => !r.length}>{(r: any[]) => <div className="stack">{r.map((x) => <div key={x.id} className="card card-pad" style={{ borderLeft: `4px solid ${x.priority === 'high' ? HR_RED : '#cbd5e1'}` }}>
        <div className="row" style={{ justifyContent: 'space-between' }}><b>{x.title}</b><span className="muted small">{fmtDateTime(x.created_at)}</span></div>
        <div className="row gap-s small">{x.tag && <Badge>{x.tag}</Badge>}{x.department && <Badge tone="info">{x.department}</Badge>}{x.priority === 'high' && <Badge tone="bad">Important</Badge>}</div>
        <p style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{x.message}</p><div className="muted small">— {x.posted_by_name}</div></div>)}</div>}</Async>
      <Async q={h} empty={(r: any[]) => !r.length}>{(r: any[]) => <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Holidays this year</h3>{r.map((x) => <div key={x.id} className="row" style={{ justifyContent: 'space-between', opacity: x.date < todayYmd() ? 0.5 : 1 }}><span>{fmtDate(x.date)}</span><span>{x.name}{x.kind === 'optional' && <span className="muted small"> (optional)</span>}</span></div>)}</div>}</Async>
    </div>
  </>;
}

// ------------------------------------------------------------------ recognition
export function Recognition() {
  const { can } = useAuth(); const isHr = can('hr:read');
  const [tab, setTab] = useState<'mine' | 'admin'>('mine');
  return <>
    <HrBand title="Recognition" sub="Thank a colleague with points. Points can be swapped for rewards HR offers." />
    {isHr && <Tabs tabs={[{ id: 'mine', label: 'My recognition' }, { id: 'admin', label: 'Manage (HR)' }]} value={tab} onChange={setTab} />}
    {tab === 'mine' ? <MyRecognition /> : <RecognitionAdmin />}
  </>;
}
function MyRecognition() {
  const q = useFetch(() => api.get('/api/hr/me/recognition').then((r) => r.data), []); const [give, setGive] = useState(false); const { busy, run } = useAction();
  return <Async q={q}>{(d: any) => <div className="stack">
    <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}><div className="hl"><b>{d.wallet.balance}</b><span>My points to spend</span></div><div><b>{d.wallet.allowance_left}</b><span>Points I can give this month</span></div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}><button className="btn primary" style={{ background: HR_RED, borderColor: HR_RED }} onClick={() => setGive(true)} disabled={!d.colleagues.length}>Recognise a colleague</button></div></div>
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Team feed</h3>{d.feed.map((f: any) => <div key={f.id} style={{ marginBottom: 8 }}><b>{f.sender_name}</b> → <b>{f.receiver_name}</b> <Badge tone="ok">+{f.points}</Badge>{f.value_tag && <Badge>{f.value_tag}</Badge>}<div className="small">{f.reason}</div><div className="muted small">{fmtDate(f.created_at)}</div></div>)}{!d.feed.length && <p className="muted">No recognitions yet.</p>}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Leaderboard</h3>{d.leaderboard.map((l: any, i: number) => <div key={l.user_id} className="row" style={{ justifyContent: 'space-between' }}><span>{i + 1}. {l.full_name}</span><b>{l.points}</b></div>)}{!d.leaderboard.length && <p className="muted">Empty.</p>}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Rewards</h3>{d.rewards.map((r: any) => <div key={r.id} className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}><span><b>{r.name}</b>{r.description && <div className="muted small">{r.description}</div>}</span>
        <button className="btn sm" disabled={busy || d.wallet.balance < r.point_cost} onClick={() => void run(() => api.post('/api/hr/me/redeem', { reward_id: r.id }).then(q.reload), 'Requested. HR will hand it over.')}>{r.point_cost} pts</button></div>)}{!d.rewards.length && <p className="muted">HR has not added rewards yet.</p>}</div>
    </div>
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Received</h3><table className="t"><tbody>{d.received.map((r: any) => <tr key={r.id}><td>{r.sender_name}<div className="small">{r.reason}</div></td><td className="right">+{r.points} <StatusBadge s={r.status} /></td></tr>)}</tbody></table>{!d.received.length && <p className="muted">None yet.</p>}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Given</h3><table className="t"><tbody>{d.sent.map((r: any) => <tr key={r.id}><td>{r.receiver_name}<div className="small">{r.reason}</div></td><td className="right">{r.points} <StatusBadge s={r.status} /></td></tr>)}</tbody></table>{!d.sent.length && <p className="muted">None yet.</p>}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>My rewards</h3><table className="t"><tbody>{d.redemptions.map((r: any) => <tr key={r.id}><td>{r.reward_name}<div className="muted small">{fmtDate(r.created_at)}</div></td><td className="right">{r.points_used} pts <StatusBadge s={r.status} /></td></tr>)}</tbody></table>{!d.redemptions.length && <p className="muted">None yet.</p>}</div>
    </div>
    {give && <GiveModal d={d} onClose={() => setGive(false)} onDone={q.reload} />}
  </div>}</Async>;
}
function GiveModal({ d, onClose, onDone }: { d: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ receiver_id: d.colleagues[0]?.user_id ?? '', points: '10', value_tag: 'Teamwork', reason: '' }); const { busy, run } = useAction();
  const pts = Number(f.points || 0);
  return <Modal title="Recognise a colleague" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || pts < 1 || f.reason.trim().length < 5} onClick={() => void run(async () => { const r = await api.post('/api/hr/me/recognition', { ...f, points: pts }); onDone(); onClose(); return r; }, 'Sent')}>Send</button></>}>
    <Field label="Who"><select className="input" value={f.receiver_id} onChange={(e) => setF({ ...f, receiver_id: e.target.value })}>{d.colleagues.map((c: any) => <option key={c.user_id} value={c.user_id}>{c.full_name}{c.department ? ` (${c.department})` : ''}</option>)}</select></Field>
    <div className="row gap-s"><Field label="Points" hint={`You have ${d.wallet.allowance_left} to give this month`}><input className="input" inputMode="numeric" value={f.points} onChange={(e) => setF({ ...f, points: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Value"><select className="input" value={f.value_tag} onChange={(e) => setF({ ...f, value_tag: e.target.value })}>{['Teamwork', 'Ownership', 'Customer first', 'Innovation', 'Going the extra mile', 'Mentoring'].map((v) => <option key={v}>{v}</option>)}</select></Field></div>
    <Field label="What did they do?"><textarea className="input" rows={3} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
    {pts > d.approval_over && <p className="muted small">More than {d.approval_over} points needs HR approval first. The points are held until then.</p>}
    <p className="muted small" style={{ margin: 0 }}>You can recognise the same colleague once every 7 days.</p>
  </Modal>;
}
function RecognitionAdmin() {
  const q = useFetch(() => api.get('/api/hr/recognition').then((r) => r.data), []); const { can } = useAuth(); const manage = can('hr:manage'); const { busy, run } = useAction();
  const [rw, setRw] = useState({ name: '', description: '', point_cost: '100' });
  return <Async q={q}>{(d: any) => <div className="stack">
    <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}><div><b>{d.totals.recognitions}</b><span>Recognitions approved</span></div><div><b>{d.totals.points}</b><span>Points given</span></div><div><b>{d.pending.length}</b><span>Waiting for approval</span></div><div><b>{d.redemptions.filter((r: any) => r.status === 'pending').length}</b><span>Rewards to hand over</span></div></div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Waiting for approval</h3><table className="t"><tbody>{d.pending.map((p: any) => <tr key={p.id}><td><b>{p.sender_name}</b> → <b>{p.receiver_name}</b> · {p.points} pts<div className="small">{p.reason}</div></td>
      <td className="right">{manage && <div className="row gap-s"><button className="btn sm primary" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/recognition/${p.id}/decide`, { decision: 'approved' }).then(q.reload), 'Approved')}>Approve</button><button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/recognition/${p.id}/decide`, { decision: 'rejected' }).then(q.reload), 'Rejected, points returned to the sender')}>Reject</button></div>}</td></tr>)}</tbody></table>{!d.pending.length && <p className="muted">Nothing waiting.</p>}</div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Reward requests</h3><table className="t"><tbody>{d.redemptions.map((r: any) => <tr key={r.id}><td>{r.full_name} · {r.reward_name} ({r.points_used} pts)<div className="muted small">{fmtDate(r.created_at)}</div></td><td><StatusBadge s={r.status} /></td>
      <td className="right">{manage && r.status === 'pending' && <div className="row gap-s"><button className="btn sm primary" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/recognition/redemptions/${r.id}/decide`, { decision: 'fulfilled' }).then(q.reload), 'Marked handed over')}>Handed over</button><button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/recognition/redemptions/${r.id}/decide`, { decision: 'rejected' }).then(q.reload), 'Declined, points returned')}>Decline</button></div>}</td></tr>)}</tbody></table>{!d.redemptions.length && <p className="muted">None.</p>}</div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Rewards catalogue</h3><table className="t"><tbody>{d.rewards.map((r: any) => <tr key={r.id}><td><b>{r.name}</b>{r.description && <div className="muted small">{r.description}</div>}</td><td>{r.point_cost} pts</td><td><Badge tone={r.active ? 'ok' : ''}>{r.active ? 'Offered' : 'Hidden'}</Badge></td>
      <td className="right">{manage && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.patch(`/api/hr/recognition/rewards/${r.id}`, { active: !r.active }).then(q.reload), 'Saved')}>{r.active ? 'Hide' : 'Offer'}</button>}</td></tr>)}</tbody></table>
      {manage && <div className="row gap-s wrap" style={{ alignItems: 'flex-end' }}><Field label="Reward"><input className="input" maxLength={120} value={rw.name} onChange={(e) => setRw({ ...rw, name: e.target.value })} placeholder="e.g. ₹500 gift voucher" /></Field>
        <Field label="Details"><input className="input" maxLength={300} value={rw.description} onChange={(e) => setRw({ ...rw, description: e.target.value })} /></Field>
        <Field label="Points"><input className="input" inputMode="numeric" value={rw.point_cost} onChange={(e) => setRw({ ...rw, point_cost: e.target.value.replace(/\D/g, '') })} /></Field>
        <button className="btn primary" disabled={busy || rw.name.trim().length < 2 || !Number(rw.point_cost)} onClick={() => void run(async () => { await api.post('/api/hr/recognition/rewards', { ...rw, point_cost: Number(rw.point_cost) }); setRw({ name: '', description: '', point_cost: '100' }); q.reload(); }, 'Added')}>Add reward</button></div>}</div>
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Most appreciated</h3>{d.top_receivers.map((t: any) => <div key={t.full_name} className="row" style={{ justifyContent: 'space-between' }}><span>{t.full_name}</span><b>{t.points} pts</b></div>)}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Gives the most thanks</h3>{d.top_senders.map((t: any) => <div key={t.full_name} className="row" style={{ justifyContent: 'space-between' }}><span>{t.full_name}</span><b>{t.count}</b></div>)}</div>
      <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Wallets</h3><table className="t"><thead><tr><th>Person</th><th>Points</th><th>Left to give</th></tr></thead><tbody>{d.wallets.map((w: any) => <tr key={w.user_id}><td>{w.full_name}</td><td>{w.balance}</td>
        <td>{manage ? <input className="input" style={{ width: 80 }} defaultValue={w.allowance_left} inputMode="numeric" aria-label={`Points ${w.full_name} can give`} onBlur={(e) => { const v = Number(e.target.value); if (v !== w.allowance_left && Number.isInteger(v) && v >= 0) void run(() => api.put('/api/hr/recognition/allowance', { user_id: w.user_id, allowance_left: v }).then(q.reload), 'Saved'); }} /> : w.allowance_left}</td></tr>)}</tbody></table></div>
    </div>
  </div>}</Async>;
}
