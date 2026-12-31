import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../../api';
import { Async, Badge, Empty, Field, Modal, useAction, useFetch } from '../../components/ui';
import { fmtDate, fmtMoney } from '../../format';
import { HR_RED, HrBand, openHrFile, todayYmd } from './HrSelf';
import { LoanDetail } from './HrLife';

/** Phase 60, the employee's side: my loans, salary history and Form 16, my company assets, feedback I'm asked for, and resigning. */
const red = { background: HR_RED, borderColor: HR_RED };

// ------------------------------------------------------------------ loans and advances
export function MyLoans() {
  const q = useFetch(() => api.get('/api/hr/life-me/loans').then((r) => r.data as any[]), []); const [ask, setAsk] = useState(false); const [open, setOpen] = useState<string | null>(null); const { busy, run } = useAction();
  const waiting = q.data?.some((l) => l.status === 'requested');
  return <>
    <HrBand title="Loans & advances" sub="Ask for a salary advance or a loan. Once HR approves it, the monthly instalment comes off your salary automatically. Anything left when you leave is recovered in the final settlement." />
    <button className="btn primary" style={{ ...red, marginBottom: 10 }} disabled={!!waiting} title={waiting ? 'You already have a request waiting' : ''} onClick={() => setAsk(true)}>+ Ask for an advance or loan</button>
    <Async q={q}>{(rows) => !rows.length ? <Empty icon="💳" title="No loans or advances" /> : <div className="stack">{rows.map((l) => <div key={l.id} className="card card-pad">
      <div className="row gap-s wrap" style={{ justifyContent: 'space-between' }}>
        <div><b>{l.kind === 'loan' ? 'Loan' : 'Advance'} of {fmtMoney(l.amount)}</b> <Badge tone={l.status === 'active' ? 'ok' : l.status === 'requested' ? 'warn' : l.status === 'rejected' ? 'bad' : ''}>{l.status === 'requested' ? 'waiting for HR' : l.status === 'closed' ? 'repaid' : l.status === 'rejected' ? 'declined' : 'running'}</Badge>
          <div className="muted small">{l.purpose ?? l.note ?? ''} · asked {fmtDate(l.created_at)}</div></div>
        <div className="right">{l.status === 'active' && <><b>{fmtMoney(l.outstanding)}</b> <span className="muted small">left · {fmtMoney(l.instalment)} a month</span></>}
          {l.status === 'requested' && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/hr/life-me/loans/${l.id}/cancel`); q.reload(); }, 'Cancelled')}>Cancel request</button>}
          {' '}{(l.status === 'active' || l.status === 'closed') && <button className="btn sm" onClick={() => setOpen(open === l.id ? null : l.id)}>{open === l.id ? 'Hide' : 'Schedule'}</button>}</div></div>
      {l.status === 'rejected' && l.decision_note && <div className="muted small">HR: {l.decision_note}</div>}
      {open === l.id && <div style={{ marginTop: 8 }}><LoanDetail l={l} /></div>}
    </div>)}</div>}</Async>
    {ask && <AskLoan onClose={() => setAsk(false)} onDone={q.reload} />}
  </>;
}
function AskLoan({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ kind: 'advance', amount: '', instalments: '1', purpose: '' }); const { busy, run } = useAction();
  const each = Number(f.amount) && Number(f.instalments) ? Math.ceil(Number(f.amount) / Number(f.instalments)) : 0;
  return <Modal title="Ask for an advance or loan" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || !Number(f.amount) || !Number(f.instalments) || f.purpose.trim().length < 3}
    onClick={() => void run(async () => { await api.post('/api/hr/life-me/loans', { kind: f.kind, amount: Number(f.amount), instalments: Number(f.instalments), purpose: f.purpose }); onDone(); onClose(); }, 'Sent to HR')}>Send</button></>}>
    <div className="stack">
      <Field label="What"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value, instalments: e.target.value === 'advance' ? '1' : f.instalments })}><option value="advance">Salary advance (repaid from the next salary or two)</option><option value="loan">Loan (repaid over several months)</option></select></Field>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}><Field label="Amount ₹"><input className="input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
        <Field label="Repay over (months)" hint={each ? `About ${fmtMoney(each)} a month` : undefined}><input className="input" inputMode="numeric" value={f.instalments} onChange={(e) => setF({ ...f, instalments: e.target.value.replace(/\D/g, '') })} /></Field></div>
      <Field label="What is it for?"><input className="input" maxLength={120} value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
      <p className="muted small" style={{ margin: 0 }}>HR may change the amount or the months when approving; you are told either way.</p></div>
  </Modal>;
}

// ------------------------------------------------------------------ salary history and Form 16
export function MySalary() {
  const q = useFetch(() => api.get('/api/hr/life-me/revisions').then((r) => r.data as any[]), []); const f16 = useFetch(() => api.get('/api/hr/life-me/form16').then((r) => r.data as any[]), []);
  return <>
    <HrBand title="Salary history" sub="Every change to your salary, with the date it started. Your Form 16 for each year appears here once HR uploads it." />
    <Async q={q}>{(rows) => !rows.length ? <Empty icon="📈" title="No salary changes yet">Your current salary is on your payslips.</Empty> : <div className="card card-pad"><table className="t">
      <thead><tr><th>From</th><th>What</th><th>Monthly before</th><th>Monthly after</th><th>Change</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}>
        <td className="nowrap">{fmtDate(r.effective_from)}</td><td>{r.kind[0].toUpperCase() + r.kind.slice(1)}{r.new.designation && r.new.designation !== r.old.designation ? <div className="muted small">now {r.new.designation}</div> : null}{r.arrears > 0 && <div className="muted small">arrears {fmtMoney(r.arrears)} with the {r.arrears_month} salary</div>}</td>
        <td>{fmtMoney(r.old.gross)}</td><td><b>{fmtMoney(r.new.gross)}</b><div className="muted small">basic {fmtMoney(r.new.basic)} · HRA {fmtMoney(r.new.hra)} · allowances {fmtMoney(r.new.allowances)}</div></td>
        <td>{r.change_pct == null ? '—' : <Badge tone={r.change_pct >= 0 ? 'ok' : 'bad'}>{r.change_pct > 0 ? '+' : ''}{r.change_pct}%</Badge>}</td></tr>)}</tbody></table></div>}</Async>
    <h3 style={{ margin: '18px 0 8px' }}>Form 16</h3>
    <Async q={f16}>{(rows) => !rows.length ? <Empty compact icon="📄" title="No Form 16 yet">HR uploads it after the year's TDS returns are filed (usually by mid-June).</Empty> : <div className="card card-pad"><table className="t"><tbody>{rows.map((f) => <tr key={f.id}>
      <td>FY {f.fy}</td><td>{f.part === 'AB' ? 'Part A and B' : `Part ${f.part}`}</td><td className="muted small">{fmtDate(f.created_at)}</td><td className="right"><button className="btn sm" onClick={() => void openHrFile(f.file_id, f.name)}>Download</button></td></tr>)}</tbody></table></div>}</Async>
  </>;
}

// ------------------------------------------------------------------ company assets
const CAT: Record<string, string> = { laptop: 'Laptop', phone: 'Phone', tablet: 'Tablet', sim: 'SIM card', vehicle: 'Vehicle', id_card: 'ID card', robot_kit: 'Robot kit', furniture: 'Furniture', other: 'Other' };
export function MyAssets() {
  const q = useFetch(() => api.get('/api/hr/life-me/assets').then((r) => r.data as any[]), []); const { busy, run } = useAction();
  return <>
    <HrBand title="My company assets" sub="Things the company has given you. Please confirm when you receive each one; they are collected when you leave." />
    <Async q={q}>{(rows) => !rows.length ? <Empty icon="💻" title="Nothing issued to you" /> : <div className="card card-pad"><table className="t">
      <thead><tr><th>Asset</th><th>Kind</th><th>Serial</th><th>Since</th><th /></tr></thead><tbody>{rows.map((a) => <tr key={a.id}>
        <td><b>{a.tag}</b> {a.name}</td><td>{CAT[a.category]}</td><td className="small">{a.serial_no ?? '—'}</td><td>{a.issued_on ? fmtDate(a.issued_on) : '—'}</td>
        <td className="right">{a.status === 'lost' ? <Badge tone="bad">reported lost</Badge> : a.acknowledged_at ? <Badge tone="ok">received {fmtDate(a.acknowledged_at)}</Badge>
          : <button className="btn sm primary" style={red} disabled={busy} onClick={() => void run(async () => { await api.post(`/api/hr/life-me/assets/${a.id}/acknowledge`); q.reload(); }, 'Thanks: confirmed')}>I have received it</button>}</td></tr>)}</tbody></table></div>}</Async>
  </>;
}

// ------------------------------------------------------------------ 360° feedback
export function MyFeedback() {
  const q = useFetch(() => api.get('/api/hr/talent-me/feedback').then((r) => r.data), []); const [give, setGive] = useState<any>(null);
  return <>
    <HrBand title="Feedback" sub="Colleagues you are asked to give feedback about, and what others said about you. Feedback about you is shown without names, and only once at least two people have answered." />
    <Async q={q}>{(d: any) => <div className="stack">
      <h3 style={{ margin: 0 }}>Asked of you</h3>
      {!d.to_give.length ? <Empty compact icon="💬" title="Nobody has asked you for feedback" /> : <div className="card card-pad"><table className="t"><tbody>{d.to_give.map((f: any) => <tr key={f.id}>
        <td><b>{f.about_name}</b><div className="muted small">{f.cycle_name} · you as their {f.relation === 'report' ? 'team member' : f.relation}</div></td>
        <td>{f.status === 'submitted' ? <Badge tone="ok">sent · {f.rating}/5</Badge> : f.status === 'declined' ? <Badge>declined</Badge> : f.cycle_status !== 'open' ? <Badge>cycle closed</Badge> : <Badge tone="warn">waiting for you</Badge>}</td>
        <td className="right">{f.status === 'requested' && f.cycle_status === 'open' && <button className="btn sm primary" style={red} onClick={() => setGive(f)}>Give feedback</button>}</td></tr>)}</tbody></table></div>}
      <h3 style={{ margin: '8px 0 0' }}>About you</h3>
      {!d.about_me.length ? <Empty compact icon="🪞" title="No reviews yet" /> : d.about_me.map((r: any) => <div key={r.review_id} className="card card-pad stack">
        <div className="row gap-s wrap"><b>{r.cycle_name}</b><span className="muted small">{r.answered} of {r.asked} answered</span>{!r.hidden && r.average != null && <Badge tone="ok">average {r.average} / 5</Badge>}</div>
        {r.hidden ? <span className="muted small">{r.asked ? `Shown once at least ${r.min} people have answered.` : 'Nobody has been asked yet. Ask peers from My space → Reviews.'}</span> : <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div><b className="small">What you do well</b><ul className="small">{r.strengths.map((t: string, i: number) => <li key={i}>{t}</li>)}</ul>{!r.strengths.length && <div className="muted small">—</div>}</div>
          <div><b className="small">What could be better</b><ul className="small">{r.improve.map((t: string, i: number) => <li key={i}>{t}</li>)}</ul>{!r.improve.length && <div className="muted small">—</div>}</div></div>}
      </div>)}
    </div>}</Async>
    {give && <GiveFeedback f={give} onClose={() => setGive(null)} onDone={q.reload} />}
  </>;
}
function GiveFeedback({ f, onClose, onDone }: { f: any; onClose: () => void; onDone: () => void }) {
  const [rating, setRating] = useState(0); const [good, setGood] = useState(''); const [better, setBetter] = useState(''); const { busy, run } = useAction();
  return <Modal title={`Feedback about ${f.about_name}`} onClose={onClose} footer={<><button className="btn" disabled={busy} onClick={() => { if (window.confirm('Decline? They will not be told who declined.')) void run(async () => { await api.post(`/api/hr/talent-me/feedback/${f.id}`, { decline: true }); onDone(); onClose(); }, 'Declined'); }}>Decline</button>
    <button className="btn primary" style={red} disabled={busy || !rating || (!good.trim() && !better.trim())} onClick={() => void run(async () => { await api.post(`/api/hr/talent-me/feedback/${f.id}`, { rating, strengths: good || null, improve: better || null }); onDone(); onClose(); }, 'Thanks: sent')}>Send</button></>}>
    <div className="stack">
      <Field label="Overall, working with them"><div className="row gap-s">{[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" className={`btn sm${rating === n ? ' primary' : ''}`} style={rating === n ? red : undefined} aria-pressed={rating === n} onClick={() => setRating(n)}>{n}</button>)}<span className="muted small">1 = needs a lot of work, 5 = excellent</span></div></Field>
      <Field label="What they do well"><textarea className="input" rows={3} maxLength={2000} value={good} onChange={(e) => setGood(e.target.value)} /></Field>
      <Field label="What could be better"><textarea className="input" rows={3} maxLength={2000} value={better} onChange={(e) => setBetter(e.target.value)} /></Field>
      <p className="muted small" style={{ margin: 0 }}>{f.about_name} sees your comments mixed with others and without your name. HR and their reviewer see who wrote what.</p></div>
  </Modal>;
}

// ------------------------------------------------------------------ probation and resigning
export function MyExit() {
  const q = useFetch(() => api.get('/api/hr/life-me/status').then((r) => r.data), []); const [open, setOpen] = useState(false); const { busy, run } = useAction();
  return <>
    <HrBand title="Probation & notice" sub="Your probation, your notice period and, if you decide to leave, your resignation." />
    <Async q={q}>{(d: any) => <div className="stack" style={{ maxWidth: 680 }}>
      <div className="card card-pad"><div className="summary-grid">
        <div><b>{d.join_date ? fmtDate(d.join_date) : '—'}</b><span>Joined</span></div>
        <div><b>{d.confirmed_on ? fmtDate(d.confirmed_on) : d.probation_end ? fmtDate(d.probation_end) : '—'}</b><span>{d.confirmed_on ? 'Confirmed on' : d.probation_end ? 'Probation ends' : 'Probation'}</span></div>
        <div><b>{d.notice_days} days</b><span>Notice period</span></div></div></div>
      {d.resign_status === 'submitted' || d.resign_status === 'accepted' ? <div className="card card-pad stack">
        <div><b>You resigned on {fmtDate(d.resigned_on)}.</b> <Badge tone={d.resign_status === 'accepted' ? 'ok' : 'warn'}>{d.resign_status === 'accepted' ? 'accepted by HR' : 'waiting for HR'}</Badge></div>
        {d.last_day && <div>Last working day: <b>{fmtDate(d.last_day)}</b></div>}{d.reason && <div className="muted small">Reason: {d.reason}</div>}
        {d.resign_status === 'submitted' && <div><button className="btn" disabled={busy} onClick={() => { if (window.confirm('Withdraw your resignation?')) void run(async () => { await api.post('/api/hr/life-me/resign/withdraw'); q.reload(); }, 'Withdrawn'); }}>Withdraw resignation</button></div>}
        {d.resign_status === 'accepted' && <span className="muted small">To withdraw now, talk to HR.</span>}
      </div> : <div className="card card-pad stack"><span>Thinking of leaving? Talk to your manager first. If you have decided, you can resign here; HR confirms your last working day.</span>
        <div><button className="btn" onClick={() => setOpen(true)}>Resign…</button></div></div>}
    </div>}</Async>
    {open && q.data && <Resign notice={(q.data as any).notice_days} onClose={() => setOpen(false)} onDone={q.reload} />}
  </>;
}
function Resign({ notice, onClose, onDone }: { notice: number; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState(''); const [last, setLast] = useState(''); const [sure, setSure] = useState(false); const { busy, run } = useAction();
  return <Modal title="Resign" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" style={red} disabled={busy || reason.trim().length < 3 || !sure}
    onClick={() => void run(async () => { await api.post('/api/hr/life-me/resign', { reason, last_day: last || null }); onDone(); onClose(); }, 'Sent: HR will confirm your last day')}>Resign</button></>}>
    <div className="stack"><p className="muted small" style={{ margin: 0 }}>Your notice period is {notice} day(s) from today. Leaving earlier than that may mean a recovery from your final settlement, unless HR waives it.</p>
      <Field label="Reason"><textarea className="input" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <Field label="Last working day you would like (optional)"><input type="date" className="input" min={todayYmd()} value={last} onChange={(e) => setLast(e.target.value)} /></Field>
      <label className="row gap-s"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I want to resign.</label></div>
  </Modal>;
}

// ------------------------------------------------------------------ public careers page (no sign-in)
export function PublicCareers() {
  const { slug, jobId } = useParams(); const q = useFetch(() => api.get(`/api/public/careers/${slug}`).then((r) => r.data), [slug]);
  return <div style={{ maxWidth: 860, margin: '24px auto', padding: 16 }}>
    <Async q={q}>{(d: any) => <div className="stack">
      <div style={{ borderLeft: `6px solid ${d.brand_color || HR_RED}`, paddingLeft: 12 }}><div className="small muted">Careers</div><h1 style={{ margin: 0 }}>{d.company}</h1>{d.website && <a className="small" href={d.website} target="_blank" rel="noreferrer noopener">{d.website}</a>}</div>
      {jobId ? <CareerJob slug={slug!} id={jobId} color={d.brand_color || HR_RED} /> : !d.jobs.length ? <Empty icon="🔎" title="No open jobs right now">Please check again later.</Empty>
        : <div className="stack">{d.jobs.map((j: any) => <a key={j.id} href={`/careers/${slug}/${j.id}`} className="card card-pad" style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}>
          <b style={{ fontSize: 17 }}>{j.title}</b><div className="muted small">{[j.department, j.location, j.employment_type, j.salary_range, j.openings > 1 ? `${j.openings} openings` : null].filter(Boolean).join(' · ')}</div>
          {j.closes_on && <div className="muted small">Apply by {fmtDate(j.closes_on)}</div>}</a>)}</div>}
    </div>}</Async>
  </div>;
}
function CareerJob({ slug, id, color }: { slug: string; id: string; color: string }) {
  const q = useFetch(() => api.get(`/api/public/careers/${slug}/jobs/${id}`).then((r) => r.data), [slug, id]);
  const [f, setF] = useState({ full_name: '', email: '', phone: '', note: '', website: '' }); const [consent, setConsent] = useState(false); const [cv, setCv] = useState<File | null>(null);
  const [done, setDone] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true); setErr(null);
    try {
      const r = (await api.post(`/api/public/careers/${slug}/jobs/${id}/apply`, { ...f, note: f.note || null, consent })).data;
      let msg = 'Thank you, your application has been received.';
      if (cv && r.upload_token) { try { await api.sendFile(`/api/public/careers/cv/${r.upload_token}?name=${encodeURIComponent(cv.name)}`, cv); } catch (e: any) { msg += ` Your CV could not be attached (${e?.message ?? 'upload failed'}); you can apply again within a few minutes to add it.`; } }
      setDone(msg);
    } catch (e: any) { setErr(e?.message ?? 'Something went wrong. Please try again.'); } finally { setBusy(false); }
  };
  const ok = f.full_name.trim().length >= 2 && /\S+@\S+\.\S+/.test(f.email) && /^[+0-9 ()-]{7,20}$/.test(f.phone.trim()) && consent;
  return <Async q={q}>{(d: any) => <div className="stack">
    <a href={`/careers/${slug}`} className="small">← All jobs</a>
    <div className="card card-pad"><h2 style={{ margin: 0 }}>{d.job.title}</h2><div className="muted small">{[d.job.department, d.job.location, d.job.employment_type, d.job.salary_range].filter(Boolean).join(' · ')}</div>
      {d.job.description && <div style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>{d.job.description}</div>}{d.job.closes_on && <div className="muted small" style={{ marginTop: 8 }}>Apply by {fmtDate(d.job.closes_on)}</div>}</div>
    {done ? <div className="card card-pad" style={{ background: '#f0fdf4' }}><b>{done}</b><div className="muted small">{d.company} will contact you by phone or e-mail.</div></div>
      : <div className="card card-pad stack"><b>Apply</b>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <Field label="Full name"><input className="input" maxLength={120} autoComplete="name" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
          <Field label="E-mail"><input className="input" type="email" maxLength={160} autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Phone"><input className="input" inputMode="tel" maxLength={20} autoComplete="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="CV (PDF or photo, optional)"><input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => setCv(e.target.files?.[0] ?? null)} /></Field></div>
        <Field label="Anything you would like to add (optional)"><textarea className="input" rows={4} maxLength={2000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <input tabIndex={-1} autoComplete="off" aria-hidden style={{ position: 'absolute', left: -9999, width: 1, height: 1 }} name="website" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
        <label className="row gap-s small"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> I agree that {d.company} may keep my details to consider me for this job.</label>
        {err && <div className="small" style={{ color: '#b91c1c' }}>{err}</div>}
        <div><button className="btn primary" style={{ background: color, borderColor: color }} disabled={busy || !ok} onClick={() => void send()}>{busy ? 'Sending…' : 'Send application'}</button></div>
        <p className="muted small" style={{ margin: 0 }}>Your details are used only for hiring.</p>
      </div>}
  </div>}</Async>;
}
