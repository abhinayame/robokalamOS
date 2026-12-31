import { useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Async, Badge, Empty, Field, Modal, StatusBadge, useAction, useFetch } from '../../components/ui';
import { fmtDate, fmtMoney } from '../../format';
import { FilePick, HrBand, openHrFile, thisMonth, todayYmd } from './HrSelf';
import { BBCheckList, EXIT_REASONS, ExtraDays, SkillModal, TripRow, fyList, fyNow, red } from './Hr61';

/** Phase 61, the employee's screens: timesheet, extra time, travel, substitute offers, Form 12BB, skills and the exit interview. */
const num = (s: string) => s.replace(/[^\d.]/g, '');
const hrs = (min: number) => `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}`;

// ================================================================== 6. my timesheet
export function MyTimesheet() {
  const [from, setFrom] = useState(`${thisMonth()}-01`); const [to, setTo] = useState(todayYmd());
  const q = useFetch(() => api.get(`/api/hr/timex-me/timesheets?from=${from}&to=${to}`).then((r) => r.data), [from, to]); const [add, setAdd] = useState(false); const { busy, run } = useAction();
  return <>
    <HrBand title="My timesheet" sub="Log the time you spend on each workshop, school, batch or internal work. HR approves it; it shows where the time and the cost go." actions={<button className="btn primary" style={red} onClick={() => setAdd(true)}>Log time</button>} />
    <div className="row gap-s" style={{ marginBottom: 10 }}><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" /></div>
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="⏱️" title="No time logged in these dates" /> : <div className="card card-pad">
      <div className="muted small" style={{ marginBottom: 6 }}>{hrs(rows.filter((r) => r.status !== 'rejected').reduce((a, r) => a + r.minutes, 0))} logged · {hrs(rows.filter((r) => r.status === 'approved').reduce((a, r) => a + r.minutes, 0))} approved</div>
      <table className="t"><thead><tr><th>Date</th><th>Work</th><th className="right">Time</th><th>Status</th><th /></tr></thead><tbody>{rows.map((t) => <tr key={t.id}><td>{fmtDate(t.work_date)}</td><td>{t.label}<div className="muted small">{t.project_kind}{t.billable ? ' · billable' : ''}{t.note ? ` · ${t.note}` : ''}</div></td>
        <td className="right">{hrs(t.minutes)}</td><td><StatusBadge s={t.status === 'submitted' ? 'pending' : t.status} />{t.decision_note && <div className="muted small">{t.decision_note}</div>}</td>
        <td className="right">{t.status === 'submitted' && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/timex-me/timesheets/${t.id}`).then(q.reload), 'Removed')}>Remove</button>}</td></tr>)}</tbody></table></div>}</Async>
    {add && <LogTime onClose={() => setAdd(false)} onDone={q.reload} />}
  </>;
}
function LogTime({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const p = useFetch(() => api.get('/api/hr/timex-me/timesheet-projects').then((r) => r.data), []);
  const [f, setF] = useState({ work_date: todayYmd(), project_kind: 'workshop', project_id: '', label: '', h: '1', m: '0', billable: false, note: '' }); const { busy, run } = useAction();
  const minutes = Number(f.h || 0) * 60 + Number(f.m || 0);
  return <Modal title="Log time" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || minutes < 15 || (f.project_kind !== 'internal' && !f.project_id) || (f.project_kind === 'internal' && f.label.trim().length < 2)} onClick={() => void run(async () => {
    await api.post('/api/hr/timex-me/timesheets', { work_date: f.work_date, project_kind: f.project_kind, project_id: f.project_kind === 'internal' ? null : f.project_id, label: f.label || null, minutes, billable: f.billable, note: f.note || null }); onDone(); onClose(); }, 'Logged')}>Save</button></>}>
    <Async q={p}>{(d: any) => { const opts = f.project_kind === 'workshop' ? d.workshops.map((w: any) => [w.id, `${w.school_name}, ${fmtDate(w.workshop_date)}`]) : f.project_kind === 'school' ? d.schools.map((s: any) => [s.id, s.name]) : f.project_kind === 'batch' ? d.batches.map((b: any) => [b.id, b.name]) : [];
      return <div className="stack">
        <Field label="Date"><input className="input" type="date" max={todayYmd()} value={f.work_date} onChange={(e) => setF({ ...f, work_date: e.target.value })} /></Field>
        <div className="row gap-s"><Field label="For"><select className="input" value={f.project_kind} onChange={(e) => setF({ ...f, project_kind: e.target.value, project_id: '' })}><option value="workshop">A workshop</option><option value="school">A partner school</option><option value="batch">A batch</option><option value="internal">Internal work</option></select></Field>
          {f.project_kind !== 'internal' && <Field label="Which"><select className="input" value={f.project_id} onChange={(e) => setF({ ...f, project_id: e.target.value })}><option value="">Choose…</option>{opts.map(([id, l]: string[]) => <option key={id} value={id}>{l}</option>)}</select></Field>}</div>
        <Field label={f.project_kind === 'internal' ? 'What was it?' : 'Label (optional)'}><input className="input" maxLength={160} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder={f.project_kind === 'internal' ? 'e.g. Lesson planning' : ''} /></Field>
        <div className="row gap-s"><Field label="Hours"><input className="input" inputMode="numeric" value={f.h} onChange={(e) => setF({ ...f, h: e.target.value.replace(/\D/g, '') })} /></Field><Field label="Minutes"><select className="input" value={f.m} onChange={(e) => setF({ ...f, m: e.target.value })}>{[0, 15, 30, 45].map((m) => <option key={m} value={m}>{m}</option>)}</select></Field></div>
        {f.project_kind !== 'internal' && <label className="row gap-s"><input type="checkbox" checked={f.billable} onChange={(e) => setF({ ...f, billable: e.target.checked })} /> Billable to the school</label>}
        <Field label="Note (optional)"><input className="input" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field></div>; }}</Async></Modal>;
}

// ================================================================== 7. my extra time
export function MyExtraTime() {
  const [month, setMonth] = useState(thisMonth()); const q = useFetch(() => api.get(`/api/hr/timex-me/extra-time?month=${month}`).then((r) => r.data), [month]); const [claim, setClaim] = useState<any>(null); const { busy, run } = useAction();
  return <>
    <HrBand title="My extra time" sub="Days your check-ins show you worked beyond your shift, or on a holiday or week-off. Claim them here; HR approves." />
    <div className="row gap-s" style={{ marginBottom: 10 }}><input className="input" style={{ width: 180 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" /></div>
    <Async q={q}>{(d: any) => !d.days.length ? <Empty icon="⏰" title="No extra time this month">{`Days with at least ${d.min_minutes} minutes beyond your shift show here.`}</Empty> : <div className="card card-pad">
      <ExtraDays days={d.days} onClaim={(x) => x.claimed.length ? null : <div className="row gap-s" style={{ justifyContent: 'flex-end' }}>
        {d.overtime_paid && <button className="btn sm" onClick={() => setClaim({ kind: 'overtime', day: x, reason: '' })}>Claim overtime</button>}
        {x.off_day && <button className="btn sm" onClick={() => setClaim({ kind: 'comp_off', day: x, reason: '', days: x.extra_minutes >= 240 ? 1 : 0.5 })}>Claim comp-off</button>}</div>} />
      <p className="muted small" style={{ marginBottom: 0 }}>{d.note}{!d.overtime_paid ? ' Overtime is not paid here, so only comp-offs for holidays and week-offs can be claimed.' : ''} Comp-offs expire after {d.comp_off_expiry_days} days.</p></div>}</Async>
    {claim && <Modal title={claim.kind === 'overtime' ? 'Claim overtime' : 'Claim a comp-off'} onClose={() => setClaim(null)} footer={<><button className="btn" onClick={() => setClaim(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy || claim.reason.trim().length < 3} onClick={() => void run(async () => {
      await api.post('/api/hr/me/requests', { kind: claim.kind, work_date: claim.day.date, reason: claim.reason, ...(claim.kind === 'overtime' ? { minutes: claim.day.extra_minutes } : { days: claim.days }) }); setClaim(null); q.reload(); }, 'Sent to HR')}>Send</button></>}>
      <div className="stack"><p>{fmtDate(claim.day.date)}: {hrs(claim.day.extra_minutes)} extra.</p>
        {claim.kind === 'comp_off' && <Field label="Comp-off"><select className="input" value={claim.days} onChange={(e) => setClaim({ ...claim, days: Number(e.target.value) })}><option value={1}>Full day</option><option value={0.5}>Half day</option></select></Field>}
        <Field label="What was the work?"><input className="input" maxLength={300} value={claim.reason} onChange={(e) => setClaim({ ...claim, reason: e.target.value })} /></Field></div></Modal>}
  </>;
}

// ================================================================== 13. my travel
export function MyTravel() {
  const q = useFetch(() => api.get('/api/hr/timex-me/travel').then((r) => r.data), []); const [add, setAdd] = useState(false); const { busy, run } = useAction();
  return <>
    <HrBand title="My travel" sub="Ask before a work trip, with an advance if you need one. Add your bills as expense claims and choose the trip; HR settles the advance against them." actions={<button className="btn primary" style={red} onClick={() => setAdd(true)}>New trip</button>} />
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="🧳" title="No trips yet" /> : <div className="card card-pad"><table className="t"><thead><tr><th>Trip</th><th>Dates</th><th className="right">Estimate</th><th>Advance</th><th className="right">Bills</th><th>Status</th><th /></tr></thead><tbody>
      {rows.map((t) => <TripRow key={t.id} t={t}>{['pending', 'approved'].includes(t.status) && t.advance_paid == null && !t.claims.count && <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/timex-me/travel/${t.id}/cancel`).then(q.reload), 'Cancelled')}>Cancel</button>}
        {t.status === 'settled' && <span className="muted small">Settled</span>}</TripRow>)}</tbody></table></div>}</Async>
    {add && <NewTrip onClose={() => setAdd(false)} onDone={q.reload} />}
  </>;
}
function NewTrip({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ purpose: '', from_place: '', to_place: '', depart_on: todayYmd(), return_on: todayYmd(), mode: 'bus', estimate: '', advance: '' }); const { busy, run } = useAction();
  return <Modal title="New trip" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || f.purpose.trim().length < 3 || !f.from_place || !f.to_place || f.estimate === ''} onClick={() => void run(async () => {
    await api.post('/api/hr/timex-me/travel', { ...f, estimate: Number(f.estimate), advance: Number(f.advance || 0) }); onDone(); onClose(); }, 'Sent for approval')}>Send</button></>}>
    <div className="stack"><Field label="What is the trip for?"><input className="input" maxLength={300} value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} placeholder="e.g. Robotics workshop at a school in Warangal" /></Field>
      <div className="row gap-s"><Field label="From"><input className="input" value={f.from_place} onChange={(e) => setF({ ...f, from_place: e.target.value })} /></Field><Field label="To"><input className="input" value={f.to_place} onChange={(e) => setF({ ...f, to_place: e.target.value })} /></Field></div>
      <div className="row gap-s"><Field label="Going"><input className="input" type="date" value={f.depart_on} onChange={(e) => setF({ ...f, depart_on: e.target.value })} /></Field><Field label="Back"><input className="input" type="date" min={f.depart_on} value={f.return_on} onChange={(e) => setF({ ...f, return_on: e.target.value })} /></Field>
        <Field label="By"><select className="input" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{['bus', 'train', 'flight', 'car', 'bike', 'other'].map((m) => <option key={m} value={m}>{m}</option>)}</select></Field></div>
      <div className="row gap-s"><Field label="Estimated cost, ₹"><input className="input" value={f.estimate} onChange={(e) => setF({ ...f, estimate: num(e.target.value) })} /></Field><Field label="Advance needed, ₹ (optional)"><input className="input" value={f.advance} onChange={(e) => setF({ ...f, advance: num(e.target.value) })} /></Field></div></div></Modal>;
}

// ================================================================== 18. substitute offers
export function MySubstitute() {
  const q = useFetch(() => api.get('/api/hr/timex-me/substitute').then((r) => r.data), []); const { busy, run } = useAction();
  return <>
    <HrBand title="Cover a class" sub="Classes and workshops of trainers on leave that you are free for. The first to accept takes it. For a class, you can open the batch until the class is over." />
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="🔁" title="No requests to cover a class" /> : <div className="card card-pad"><table className="t"><thead><tr><th>Class / workshop</th><th>When</th><th>For</th><th>Why you</th><th /></tr></thead><tbody>
      {rows.map((o) => <tr key={o.offer_id}><td><b>{o.title}</b></td><td>{fmtDate(o.work_date)}{o.time && ` at ${o.time}`}</td><td>{o.absent_name}</td><td className="small">{o.reasons}</td>
        <td className="right">{o.offer_status === 'accepted' ? <><Badge tone="ok">You are taking it</Badge>{o.meeting_url && <div><a className="small" href={o.meeting_url} target="_blank" rel="noreferrer">Class link</a></div>}</>
          : o.open ? <div className="row gap-s"><button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(() => api.post(`/api/hr/timex-me/substitute/${o.offer_id}/accept`).then(q.reload), 'It is yours. Thank you!')}>I'll take it</button>
            <button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/hr/timex-me/substitute/${o.offer_id}/decline`).then(q.reload), 'Declined')}>Can't</button></div>
            : <span className="muted small">Taken by someone else</span>}</td></tr>)}</tbody></table></div>}</Async>
  </>;
}

// ================================================================== 4. my Form 12BB
export function My12BB() {
  const { me } = useAuth(); const [fy, setFy] = useState(fyNow()); const q = useFetch(() => api.get(`/api/hr/payx-me/12bb?fy=${fy}`).then((r) => r.data), [fy]);
  return <>
    <HrBand title="Form 12BB" sub="The form employers need for your tax deductions, filled from your tax declaration. Check it, add the landlord or lender details, and sign it here." />
    <div className="row gap-s" style={{ marginBottom: 10 }}><select className="input" style={{ width: 150 }} value={fy} onChange={(e) => setFy(e.target.value)} aria-label="Financial year">{fyList().map((x) => <option key={x} value={x}>FY {x}</option>)}</select></div>
    <Async q={q}>{(d: any) => <BBForm key={fy} d={d} fy={fy} myName={me?.full_name ?? ''} onDone={q.reload} />}</Async>
  </>;
}
function BBForm({ d, fy, myName, onDone }: { d: any; fy: string; myName: string; onDone: () => void }) {
  const s = (v: unknown) => (v == null ? '' : String(v));
  const [f, setF] = useState({ rent_monthly: s(d.form?.rent_monthly), rent_months: s(d.form?.rent_months ?? 12), landlord_name: s(d.form?.landlord_name), landlord_pan: s(d.form?.landlord_pan), landlord_address: s(d.form?.landlord_address),
    lta: s(d.form?.lta), lta_note: s(d.form?.lta_note), lender_name: s(d.form?.lender_name), lender_pan: s(d.form?.lender_pan), lender_address: s(d.form?.lender_address), place: s(d.form?.place) });
  const [sign, setSign] = useState<{ name: string; place: string } | null>(null); const { busy, run } = useAction();
  if (!d.declaration) return <Empty icon="🧾" title="Fill your tax declaration first">Form 12BB is made from your declaration on the Tax page.</Empty>;
  const n = (v: string) => (v === '' ? null : Number(v)); const t = (v: string) => v.trim() || null;
  const save = () => run(() => api.put('/api/hr/payx-me/12bb', { fy, rent_monthly: n(f.rent_monthly), rent_months: n(f.rent_months), landlord_name: t(f.landlord_name), landlord_pan: t(f.landlord_pan.toUpperCase()), landlord_address: t(f.landlord_address), lta: n(f.lta), lta_note: t(f.lta_note), lender_name: t(f.lender_name), lender_pan: t(f.lender_pan.toUpperCase()), lender_address: t(f.lender_address), place: t(f.place) }).then(onDone), 'Saved');
  const I = (k: keyof typeof f, label: string, extra: Record<string, unknown> = {}) => <Field label={label}><input className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...extra} /></Field>;
  return <div className="stack">
    <div className="card card-pad"><b>Checks</b><div style={{ marginTop: 6 }}><BBCheckList checks={d.checks} /></div></div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>From your declaration ({d.declaration.regime} regime)</h3><table className="t"><tbody>{d.items.map((i: any) => <tr key={i.id}><td>{i.section}</td><td>{i.label}</td><td className="right">{fmtMoney(i.declared)}</td><td>{i.has_proof ? <Badge tone="ok">proof added</Badge> : <Badge tone="warn">no proof</Badge>}</td></tr>)}</tbody></table>
      <p className="muted small" style={{ marginBottom: 0 }}>Change the amounts or add proofs on the Tax page.</p></div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>House rent (HRA)</h3><div className="row gap-s wrap">{I('rent_monthly', 'Rent per month, ₹', { inputMode: 'decimal' })}{I('rent_months', 'Months')}{I('landlord_name', 'Landlord name')}{I('landlord_pan', 'Landlord PAN (rent over ₹1 lakh a year)', { maxLength: 10 })}</div>{I('landlord_address', 'Landlord address')}</div>
    <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Leave travel and home loan</h3><div className="row gap-s wrap">{I('lta', 'Leave travel claimed, ₹')}{I('lta_note', 'Trip details')}</div><div className="row gap-s wrap">{I('lender_name', 'Home loan lender')}{I('lender_pan', 'Lender PAN (if a person)', { maxLength: 10 })}</div>{I('lender_address', 'Lender address')}</div>
    <div className="row gap-s wrap"><button className="btn" disabled={busy} onClick={() => void save()}>Save</button>
      {d.form && <button className="btn primary" style={red} disabled={busy || !d.can_sign} onClick={() => setSign({ name: '', place: f.place })}>{d.form.signed_at ? 'Signed. Sign again' : 'Sign the form'}</button>}
      {d.form?.signed_at && <button className="btn" disabled={busy} onClick={() => void run(() => api.getFile(`/api/hr/payx-me/12bb/pdf?fy=${fy}`, `form-12bb-${fy}.pdf`))}>Download PDF</button>}
      {d.form?.signed_at && <span className="muted small">Signed {fmtDate(d.form.signed_at)}. Saving a change removes the signature.</span>}</div>
    {sign && <Modal title="Sign Form 12BB" onClose={() => setSign(null)} footer={<><button className="btn" onClick={() => setSign(null)}>Cancel</button><button className="btn primary" style={red} disabled={busy || sign.name.trim().length < 2 || sign.place.trim().length < 2} onClick={() => void run(async () => { await api.post('/api/hr/payx-me/12bb/sign', { fy, ...sign }); setSign(null); onDone(); }, 'Signed')}>Sign</button></>}>
      <p className="small">I declare that what is in this form is true and complete. Type your full name as it is in HR ({myName}).</p>
      <div className="stack"><Field label="Your full name"><input className="input" value={sign.name} onChange={(e) => setSign({ ...sign, name: e.target.value })} /></Field><Field label="Place"><input className="input" value={sign.place} onChange={(e) => setSign({ ...sign, place: e.target.value })} /></Field></div></Modal>}
  </div>;
}

// ================================================================== 12. my skills
export function MySkills() {
  const q = useFetch(() => api.get('/api/hr/grow-me/skills').then((r) => r.data), []); const [edit, setEdit] = useState<any>(null); const [add, setAdd] = useState(false); const { busy, run } = useAction();
  const EXP: Record<string, string> = { expired: 'err', soon: 'warn', ok: 'ok' };
  return <>
    <HrBand title="My skills and certificates" sub="What you can teach and the certificates you hold. You are told 30 days before a certificate expires." actions={<button className="btn primary" style={red} onClick={() => setAdd(true)}>Add a skill</button>} />
    <Async q={q}>{(rows: any[]) => !rows.length ? <Empty icon="🛠️" title="No skills added yet" /> : <div className="card card-pad"><table className="t"><thead><tr><th>Skill</th><th>Level</th><th>Certificate</th><th>Expires</th><th>Checked by HR</th><th /></tr></thead><tbody>
      {rows.map((s) => <tr key={s.skill_id}><td>{s.skill}<div className="muted small">{s.category}</div></td><td>{s.level}/5</td><td>{s.cert_name ?? '—'}{s.cert_file_id && <> <button className="btn sm" onClick={() => void run(() => openHrFile(s.cert_file_id, `${s.skill}-certificate`))}>Open</button></>}</td>
        <td>{s.expires_on ? <Badge tone={EXP[s.expiry] ?? ''}>{fmtDate(s.expires_on)}</Badge> : '—'}</td><td>{s.verified ? <Badge tone="ok">yes</Badge> : <span className="muted small">not yet</span>}</td>
        <td className="right"><div className="row gap-s"><FilePick sm label="Upload certificate" busy={busy} onFile={(f) => void run(async () => { await api.upload2(`/api/hr/grow-me/skills/${s.skill_id}/certificate?name=${encodeURIComponent(f.name)}`, f); q.reload(); }, 'Uploaded. HR will check it.')} />
          <button className="btn sm" onClick={() => setEdit(s)}>Edit</button><button className="btn sm" disabled={busy} onClick={() => void run(() => api.del(`/api/hr/grow-me/skills/${s.skill_id}`).then(q.reload), 'Removed')}>Remove</button></div></td></tr>)}</tbody></table></div>}</Async>
    {(add || edit) && <SkillModal initial={edit ?? undefined} onClose={() => { setAdd(false); setEdit(null); }} onDone={q.reload} />}
  </>;
}

// ================================================================== 16. my exit interview
export function MyExitInterview() {
  const q = useFetch(() => api.get('/api/hr/grow-me/exit-interview').then((r) => r.data), []);
  return <>
    <HrBand title="Exit interview" sub="Before you go, tell us honestly why you are leaving and what we could do better. HR reads it; it does not affect your settlement or letters." />
    <Async q={q}>{(d: any) => !d.allowed ? <Empty icon="👋" title="The exit interview opens once you resign">Or when HR sets your last day.</Empty> : <ExitForm d={d} onDone={q.reload} />}</Async>
  </>;
}
function ExitForm({ d, onDone }: { d: any; onDone: () => void }) {
  const cur = d.form; const [f, setF] = useState({ reason: cur?.reason ?? '', would_rejoin: cur?.would_rejoin ?? '', liked: cur?.liked ?? '', improve: cur?.improve ?? '', comments: cur?.comments ?? '' });
  const [rt, setRt] = useState<Record<string, number>>(cur?.ratings ?? {}); const { busy, run } = useAction(); const locked = cur?.source === 'hr';
  const R = [['manager', 'My manager'], ['growth', 'Growth and learning'], ['pay', 'Pay'], ['culture', 'Team and culture'], ['workload', 'Workload']];
  return <div className="card card-pad stack">
    {locked && <p className="muted small">HR has recorded your exit interview.</p>}
    <Field label="Main reason for leaving"><select className="input" disabled={locked} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })}><option value="">Choose…</option>{d.reasons.map((r: string) => <option key={r} value={r}>{EXIT_REASONS[r] ?? r}</option>)}</select></Field>
    <div><b className="small">How was it? (1 = poor, 5 = great)</b>{R.map(([k, l]) => <div key={k} className="row gap-s small" style={{ marginTop: 4 }}><span style={{ width: 170 }}>{l}</span>{[1, 2, 3, 4, 5].map((n) => <button key={n} className={`btn sm${rt[k!] === n ? ' primary' : ''}`} style={rt[k!] === n ? red : undefined} disabled={locked} onClick={() => setRt({ ...rt, [k!]: n })}>{n}</button>)}</div>)}</div>
    <Field label="Would you come back one day?"><select className="input" disabled={locked} value={f.would_rejoin} onChange={(e) => setF({ ...f, would_rejoin: e.target.value })}><option value="">—</option><option value="yes">Yes</option><option value="maybe">Maybe</option><option value="no">No</option></select></Field>
    <Field label="What did you like?"><textarea className="input" rows={2} maxLength={1000} disabled={locked} value={f.liked} onChange={(e) => setF({ ...f, liked: e.target.value })} /></Field>
    <Field label="What should we improve?"><textarea className="input" rows={2} maxLength={1000} disabled={locked} value={f.improve} onChange={(e) => setF({ ...f, improve: e.target.value })} /></Field>
    <Field label="Anything else"><textarea className="input" rows={2} maxLength={2000} disabled={locked} value={f.comments} onChange={(e) => setF({ ...f, comments: e.target.value })} /></Field>
    {!locked && <div><button className="btn primary" style={red} disabled={busy || !f.reason} onClick={() => void run(() => api.post('/api/hr/grow-me/exit-interview', { reason: f.reason, would_rejoin: f.would_rejoin || null, ratings: rt, liked: f.liked || null, improve: f.improve || null, comments: f.comments || null }).then(onDone), 'Thank you. HR has it.')}>{cur ? 'Update' : 'Send'}</button></div>}
  </div>;
}
