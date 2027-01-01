import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { Async, Badge, Empty, Field, useAction, useFetch } from '../components/ui';
import { fmtDate, fmtDateTime } from '../format';

/** Phase 63: pages without sign-in (counselling booking, a child's portfolio, the status page, the face attendance tablet) and the family-portal extras. */
const shell: React.CSSProperties = { maxWidth: 720, margin: '0 auto', padding: '24px 16px' };
const slotText = (iso: string, tz: string) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

// ------------------------------------------------------------------ counselling booking
export function CounselBook() {
  const { slug = '' } = useParams(); const q = useFetch(() => api.get(`/api/public/counsel/${encodeURIComponent(slug)}`).then((r) => r.data), [slug]);
  const [f, setF] = useState({ name: '', phone: '', email: '', child_name: '', note: '', at: '', website: '' }); const [done, setDone] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  return <div style={shell}><Async q={q}>{(d: any) => done ? <div className="card card-pad"><h2>Booked ✅</h2><p>{done.when} with {done.counsellor}.</p>{done.meet_url ? <p><a className="btn primary" href={done.meet_url} target="_blank" rel="noreferrer">Join link</a></p> : <p>We will call you on your number at that time.</p>}{done.whatsapp_sent && <p className="muted">We also sent this on WhatsApp.</p>}</div> : <div className="card card-pad">
    <h1 style={{ marginTop: 0, color: d.color || undefined }}>{d.school}</h1><p>Book a free {d.slot_minutes}-minute counselling session{d.online ? ' online' : ''}.</p>
    <form onSubmit={(e) => { e.preventDefault(); setErr(''); setBusy(true); api.post(`/api/public/counsel/${encodeURIComponent(slug)}/book`, f).then((r) => setDone(r.data)).catch((x) => { setErr(friendly(x)); q.reload(); }).finally(() => setBusy(false)); }}>
      <Field label="Pick a time">{d.slots.length ? <div className="row wrap" style={{ gap: 6 }}>{d.slots.slice(0, 24).map((s: any) => <button type="button" key={s.at} className={`btn sm ${f.at === s.at ? 'primary' : ''}`} onClick={() => setF({ ...f, at: s.at })}>{slotText(s.at, d.timezone)}</button>)}</div> : <p className="muted">No free times this week. Please check again later.</p>}</Field>
      <div className="grid-2"><Field label="Your name"><input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Mobile"><input className="input" required inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="E-mail (optional)"><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field><Field label="Child's name (optional)"><input className="input" value={f.child_name} onChange={(e) => setF({ ...f, child_name: e.target.value })} /></Field></div>
      <Field label="Anything we should know? (optional)"><textarea className="input" rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      <input tabIndex={-1} autoComplete="off" aria-hidden style={{ position: 'absolute', left: -9999 }} value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
      {err && <p style={{ color: 'var(--bad)' }}>{err}</p>}
      <button className="btn primary" disabled={busy || !f.at}>Book</button>
    </form></div>}</Async></div>;
}

// ------------------------------------------------------------------ a child's portfolio
export function KidPage() {
  const { token = '' } = useParams(); const q = useFetch(() => api.get(`/api/public/kid/${encodeURIComponent(token)}`).then((r) => r.data), [token]);
  return <div style={shell}><Async q={q}>{(d: any) => <>
    <header style={{ textAlign: 'center', marginBottom: 18 }}><div className="muted">{d.school}</div><h1 style={{ margin: '4px 0', color: d.color || undefined }}>{d.name}'s robotics journey</h1>
      {d.levels.length > 0 && <div>{d.levels.map((l: any) => <span key={l.track} className="p63-chip">🏅 {l.track}: Level {l.level}{l.title ? ` (${l.title})` : ''}</span>)}</div>}</header>
    {d.items.length ? d.items.map((i: any) => <article key={i.id} className="card card-pad" style={{ marginBottom: 12 }}><h3 style={{ margin: 0 }}>{i.title}</h3><div className="muted small">{fmtDate(i.created_at)}{i.batch_name ? ` · ${i.batch_name}` : ''}</div>{i.description && <p>{i.description}</p>}
      <div className="row wrap" style={{ gap: 8 }}>{i.files.map((f: any) => f.mime.startsWith('video/') ? <video key={f.id} src={f.url} controls style={{ maxWidth: '100%', borderRadius: 8 }} /> : <img key={f.id} src={f.url} alt={i.title} style={{ maxWidth: 220, borderRadius: 8 }} />)}</div>
      {i.video_url && <p><a href={i.video_url} target="_blank" rel="noreferrer">Watch the video</a></p>}</article>) : <Empty title="No projects shared yet" />}
    {d.certificates.length > 0 && <section className="card card-pad"><h3 style={{ marginTop: 0 }}>Certificates</h3><ul>{d.certificates.map((c: any) => <li key={c.code}>{c.title}{c.course_name ? `: ${c.course_name}` : ''} · {fmtDate(c.issued_on)}</li>)}</ul></section>}
    {!d.photos_allowed && <p className="muted small" style={{ textAlign: 'center' }}>Photos are not shown: the family has not agreed to share photos.</p>}
  </>}</Async></div>;
}

// ------------------------------------------------------------------ status page
const STATE: Record<string, [string, string]> = { ok: ['✅', 'Working'], degraded: ['🟠', 'Slow or partly working'], down: ['🔴', 'Not working'], unknown: ['⚪', 'Nothing to measure right now'] };
export function StatusPage() {
  const q = useFetch(() => api.get('/api/public/status').then((r) => r.data), []);
  useEffect(() => { const t = setInterval(q.reload, 60_000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div style={shell}><h1 style={{ marginTop: 0 }}>System status</h1><Async q={q}>{(d: any) => <>
    <div className="card card-pad" style={{ marginBottom: 12, fontSize: 18 }}>{d.overall === 'ok' ? '✅ All systems working' : d.overall === 'degraded' ? '🟠 Some parts are slow or under maintenance' : '🔴 Something is not working'}</div>
    <div className="card card-pad" style={{ marginBottom: 12 }}>{d.components.map((c: any) => <div key={c.key} className="row" style={{ justifyContent: 'space-between', padding: '6px 0' }}><span>{c.name}</span><span>{STATE[c.state]![0]} {STATE[c.state]![1]}</span></div>)}</div>
    {d.notices.length > 0 && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Notices</h3>{d.notices.map((n: any) => <div key={n.id} style={{ marginBottom: 10 }}><b>{n.title}</b> <Badge>{n.resolved_at ? 'resolved' : n.level}</Badge><div className="small muted">{fmtDateTime(n.starts_at)}{n.resolved_at ? ` → ${fmtDateTime(n.resolved_at)}` : ''}</div>{n.body && <p style={{ margin: '4px 0' }}>{n.body}</p>}</div>)}</div>}
    <p className="muted small">Checked {fmtDateTime(d.checked_at)}. {d.note}</p></>}</Async></div>;
}

// ------------------------------------------------------------------ face attendance tablet
export function FaceKiosk() {
  const [key, setKey] = useState(() => { try { return localStorage.getItem('rk_face_kiosk_key') ?? ''; } catch { return ''; } });
  const [k, setK] = useState(''); const [code, setCode] = useState(''); const [pin, setPin] = useState(''); const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null); const [busy, setBusy] = useState(false);
  const video = useRef<HTMLVideoElement>(null); const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => { if (!key) return; let s: MediaStream | null = null; navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'user', width: 640 } }).then((st) => { s = st; if (video.current) { video.current.srcObject = st; void video.current.play(); } }).catch(() => setMsg({ text: 'Allow the camera to use face attendance.', ok: false }));
    return () => s?.getTracks().forEach((t) => t.stop()); }, [key]);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 6000); return () => clearTimeout(t); }, [msg]);
  if (!key) return <div style={shell}><div className="card card-pad"><h2>Set up this tablet</h2><p>Paste the attendance-machine key from HR → Places → Machines. It stays on this tablet only.</p><input className="input" value={k} onChange={(e) => setK(e.target.value)} placeholder="rkdev_…" /><button className="btn primary" style={{ marginTop: 8 }} disabled={!k.startsWith('rkdev_')} onClick={() => { try { localStorage.setItem('rk_face_kiosk_key', k); } catch { /* private mode */ } setKey(k); }}>Save</button></div></div>;
  const punch = async () => {
    const v = video.current; const c = canvas.current; if (!v || !c || !v.videoWidth) { setMsg({ text: 'The camera is not ready.', ok: false }); return; }
    c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d')!.drawImage(v, 0, 0); const photo = c.toDataURL('image/jpeg', 0.85);
    setBusy(true);
    try { const r = await fetch('/api/public/hr-device/face-punch', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': key }, body: JSON.stringify({ code, pin, photo }) }); const j = await r.json();
      if (!r.ok) setMsg({ text: j?.error?.message ?? 'Could not mark attendance.', ok: false }); else setMsg({ text: j.data.message, ok: j.data.result !== 'no_match' });
    } catch { setMsg({ text: 'No connection. Try again.', ok: false }); }
    setBusy(false); setPin(''); setCode('');
  };
  return <div style={{ ...shell, textAlign: 'center' }}><h1 style={{ marginTop: 0 }}>Attendance</h1>
    <video ref={video} muted playsInline style={{ width: '100%', maxWidth: 420, borderRadius: 16, transform: 'scaleX(-1)', background: '#111' }} /><canvas ref={canvas} hidden />
    <form onSubmit={(e) => { e.preventDefault(); void punch(); }} style={{ maxWidth: 320, margin: '12px auto' }}>
      <input className="input" placeholder="Employee code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" style={{ fontSize: 20, marginBottom: 8 }} />
      <input className="input" placeholder="PIN" type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} style={{ fontSize: 20, marginBottom: 8 }} />
      <button className="btn primary" style={{ width: '100%', fontSize: 20 }} disabled={busy || !code || pin.length < 4}>{busy ? 'Checking…' : 'Mark attendance'}</button></form>
    {msg && <div className={`notice ${msg.ok ? '' : 'warn'}`} style={{ fontSize: 18, maxWidth: 420, margin: '0 auto' }}>{msg.text}</div>}
    <p className="muted small" style={{ marginTop: 18 }}>Your photo is used only to confirm your attendance. <button className="btn ghost sm" onClick={() => { if (window.confirm('Remove the machine key from this tablet?')) { try { localStorage.removeItem('rk_face_kiosk_key'); } catch { /* private mode */ } setKey(''); } }}>Reset tablet</button></p>
  </div>;
}

// ------------------------------------------------------------------ family portal extras (signed-in parent or learner)
export function FamilyExtras({ learnerId }: { learnerId: string }) {
  const q = useFetch(() => api.get(`/api/p63/family/${learnerId}`).then((r) => r.data), [learnerId]); const { busy, run } = useAction();
  const [ask, setAsk] = useState(''); const [ans, setAns] = useState<any>(null); const [qr, setQr] = useState<any>(null);
  return <Async q={q}>{(d: any) => <div className="stack">
    {d.homework.length > 0 && <section className="card card-pad"><h3 style={{ marginTop: 0 }}>📝 Homework</h3><div className="table-wrap"><table className="t"><tbody>{d.homework.map((h: any) => <tr key={h.id}><td><b>{h.title}</b><div className="small muted">{h.batch_name}</div></td><td>{h.due_at ? `due ${fmtDateTime(h.due_at)}` : ''}</td><td><Badge tone={h.submission_status ? 'ok' : ''}>{h.submission_status ?? 'not handed in'}</Badge></td></tr>)}</tbody></table></div></section>}
    {d.helper.on && <section className="card card-pad"><h3 style={{ marginTop: 0 }}>🤖 Homework helper</h3><p className="small muted">Answers come only from the course material. It explains, it does not do the homework. {d.helper.daily_limit} questions a day.</p>
      <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); run(() => api.post('/api/p63/helper/ask', { learner_id: learnerId, question: ask })).then((r: any) => { if (r) { setAns(r.data); setAsk(''); q.reload(); } }); }}><input className="input" value={ask} onChange={(e) => setAsk(e.target.value)} placeholder="Ask about your homework…" /><button className="btn primary" disabled={busy || ask.trim().length < 5}>Ask</button></form>
      {ans && <div className="notice" style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}>{ans.answer}<div className="small muted">{ans.left_today} questions left today</div></div>}
      {d.helper.recent.length > 0 && <details style={{ marginTop: 8 }}><summary>Earlier questions</summary>{d.helper.recent.map((h: any) => <div key={h.id} style={{ margin: '8px 0' }}><b>{h.question}</b><div className="small" style={{ whiteSpace: 'pre-wrap' }}>{h.answer}</div></div>)}</details>}</section>}
    {d.recordings.length > 0 && <section className="card card-pad"><h3 style={{ marginTop: 0 }}>🎬 Class recordings</h3><ul>{d.recordings.map((r: any) => <li key={r.id}><a href={r.share_url} target="_blank" rel="noreferrer">{r.title ?? 'Recording'}</a> <span className="small muted">{fmtDateTime(r.recorded_at)} · {r.batch_name}{r.passcode ? ` · code ${r.passcode}` : ''}</span></li>)}</ul></section>}
    {d.levels.some((t: any) => t.levels.length) && <section className="card card-pad"><h3 style={{ marginTop: 0 }}>🏅 Skill levels</h3>{d.levels.map((t: any) => <div key={t.id}><b>{t.name}</b>: {t.reached ? `Level ${t.reached}` : 'starting'} <span className="small muted">({t.levels.flatMap((l: any) => l.skills).filter((s: any) => s.verified).length} of {t.levels.flatMap((l: any) => l.skills).length} skills)</span></div>)}</section>}
    <section className="card card-pad"><h3 style={{ marginTop: 0 }}>💰 Pay by UPI{d.wallet ? ` · wallet ₹${d.wallet.balance}` : ''}</h3>
      <button className="btn" disabled={busy} onClick={() => run(() => api.post('/api/p63/qr', { learner_id: learnerId })).then((r: any) => r && setQr(r.data))}>Show UPI QR for dues</button>
      {qr && <div style={{ marginTop: 8 }}><img src={qr.image_url} alt="UPI QR code" width={200} height={200} /><div>₹{qr.amount} · valid until {fmtDateTime(qr.close_by)}. We mark it paid when the bank confirms.</div></div>}</section>
    <section className="card card-pad"><h3 style={{ marginTop: 0 }}>🌟 Share my child's projects</h3>
      {!d.portfolio_page.consent ? <p className="small muted">To share a page of published projects, first agree to the showcase on your family page.</p>
        : d.portfolio_page.url ? <p><a href={d.portfolio_page.url} target="_blank" rel="noreferrer">{d.portfolio_page.url}</a> <button className="btn sm" onClick={() => navigator.clipboard?.writeText(d.portfolio_page.url)}>Copy</button> <button className="btn sm" disabled={busy} onClick={() => run(() => api.put(`/api/p63/portfolio-page/${learnerId}`, { enabled: false }), 'Page hidden').then(() => q.reload())}>Stop sharing</button></p>
        : <button className="btn" disabled={busy} onClick={() => run(() => api.put(`/api/p63/portfolio-page/${learnerId}`, { enabled: true }), 'Link ready').then(() => q.reload())}>Make a share link</button>}</section>
  </div>}</Async>;
}
