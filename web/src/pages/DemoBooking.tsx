import { useMemo, useState } from 'react';
import { Icon } from '../components/Icon';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { BrandMark, useBrand } from '../brand';
import { Field, useFetch } from '../components/ui';
import { fmtDateTime, fmtMoney } from '../format';

const GRADES = Array.from({ length: 12 }, (_, i) => i + 1);
const clean = (v: string | null) => (v ?? '').replace(/[^\w .:/@-]/g, '').slice(0, 80) || null;
/** Where the family came from (?utm_source=…&utm_campaign=…, or ?ref=…), kept on the booking and the lead. */
function useAttribution() {
  return useMemo(() => {
    const p = new URLSearchParams(window.location.search);
    return { source: clean(p.get('utm_source') ?? p.get('ref') ?? p.get('source')), campaign: clean(p.get('utm_campaign') ?? p.get('campaign')) };
  }, []);
}
const bandOf = (s: any) => (s.grade_min && s.grade_max ? `Grades ${s.grade_min}–${s.grade_max}` : s.grade_min ? `Grade ${s.grade_min}+` : s.grade_max ? `Up to grade ${s.grade_max}` : '');

/** Public page, no sign-in: a parent picks a demo seat (free, or paid online), or leaves details for a call back. */
export default function DemoBooking() {
  const { slug = '' } = useParams(); const { brand } = useBrand(); const attr = useAttribution();
  const q = useFetch(() => api.get(`/api/public/demo/${encodeURIComponent(slug)}/slots`).then((r) => r.data), [slug]);
  const [mode, setMode] = useState<'book' | 'enquire'>('book');
  const [slot, setSlot] = useState(''); const [f, setF] = useState({ child_name: '', parent_name: '', mobile: '', email: '', grade: '', message: '', website: '' });
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [done, setDone] = useState<any>(null); const [asked, setAsked] = useState(false);
  const slots: any[] = q.data?.slots ?? [];
  const chosen = slots.find((s) => s.id === slot);
  const paid = !!chosen && Number(chosen.price) > 0;
  const basics = f.child_name.trim().length >= 2 && f.parent_name.trim().length >= 2 && f.mobile.replace(/\D/g, '').length >= 10 && consent;
  const enquireMode = mode === 'enquire' || (q.data && slots.length === 0);
  const anyPaid = slots.some((s) => Number(s.price) > 0); const allPaid = slots.length > 0 && slots.every((s) => Number(s.price) > 0);
  const heading = enquireMode ? 'Ask us about a demo class' : allPaid ? 'Book a demo workshop' : anyPaid ? 'Book a demo class' : 'Book a free demo class';
  const common = { child_name: f.child_name, parent_name: f.parent_name, mobile: f.mobile, email: f.email || null, grade: f.grade ? Number(f.grade) : null, website: f.website, source: attr.source, campaign: attr.campaign };

  const book = async () => {
    setBusy(true); setError('');
    try {
      const r = (await api.post(`/api/public/demo/${encodeURIComponent(slug)}/book`, { ...common, slot_id: slot })).data;
      if (r.pay_url) { window.location.assign(r.pay_url); return; }          // paid seat: on to Razorpay; it returns to the booking page
      setDone(r);
    } catch (err) { setError(friendly(err)); q.reload(); } finally { setBusy(false); }
  };
  const enquire = async () => {
    setBusy(true); setError('');
    try { await api.post(`/api/public/demo/${encodeURIComponent(slug)}/enquire`, { ...common, message: f.message || null }); setAsked(true); }
    catch (err) { setError(friendly(err)); } finally { setBusy(false); }
  };

  const details = (
    <>
      <Field label="Child's name"><input className="input" value={f.child_name} onChange={(e) => setF({ ...f, child_name: e.target.value })} autoComplete="off" /></Field>
      <Field label="Child's grade (optional)"><select className="input" value={f.grade} onChange={(e) => setF({ ...f, grade: e.target.value })}><option value="">Choose…</option>{GRADES.map((g) => <option key={g} value={g}>Grade {g}</option>)}</select></Field>
      <Field label="Parent's name"><input className="input" value={f.parent_name} onChange={(e) => setF({ ...f, parent_name: e.target.value })} autoComplete="name" /></Field>
      <Field label="Parent's mobile number" hint="We may message you on WhatsApp about this class."><input className="input" type="tel" inputMode="numeric" value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} autoComplete="tel" /></Field>
      <Field label="E-mail (optional)" hint="For the confirmation and receipt."><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" /></Field>
      <div aria-hidden style={{ position: 'absolute', left: -9999, width: 1, height: 1, overflow: 'hidden' }}><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} /></label></div>
      <label className="row gap-s small" style={{ alignItems: 'flex-start' }}><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 3 }} /><span>I am the parent or guardian, and I agree that {q.data?.organization ?? 'the school'} may contact me about this class by phone, WhatsApp or e-mail. We use these details only for that.</span></label>
      {error && <div className="badge bad" role="alert" style={{ whiteSpace: 'normal', padding: '8px 12px' }}>{error}</div>}
    </>
  );

  return (
    <div className="login-wrap"><div className="card login-card stack" style={{ maxWidth: 560 }}>
      <div className="login-brand"><BrandMark size={brand.logo_url ? 72 : undefined} /><h1>{heading}</h1>{q.data && <p className="muted" style={{ margin: '4px 0 0' }}>{q.data.organization}</p>}</div>
      {q.error && !q.data && <div className="badge bad" role="alert" style={{ whiteSpace: 'normal', padding: '10px 14px' }}>Online booking is not available right now. Please contact us directly.</div>}
      {q.loading && !q.data && !q.error && <p className="muted">Loading the available slots…</p>}

      {done && <div className="stack"><div className="badge ok" style={{ whiteSpace: 'normal', padding: '10px 14px', fontSize: 15 }} role="status"><Icon name="check" size={15} /> Your seat is booked!</div>
        <dl className="kv"><dt>Demo</dt><dd>{done.title}</dd><dt>When</dt><dd>{fmtDateTime(done.starts_at)}</dd>{done.join_url ? <><dt>Join online</dt><dd><a href={done.join_url} target="_blank" rel="noreferrer noopener">{done.join_url}</a></dd></> : done.location ? <><dt>Where</dt><dd>{done.location}</dd></> : null}</dl>
        {done.manage_url && <a className="btn" href={done.manage_url} style={{ justifyContent: 'center' }}>View, change or add to calendar</a>}
        <p className="muted small" style={{ margin: 0 }}>We will remind you before the class. Keep this link: you can change or cancel your booking with it.</p></div>}

      {asked && <div className="badge ok" style={{ whiteSpace: 'normal', padding: '10px 14px', fontSize: 15 }} role="status"><Icon name="check" size={15} /> Thank you! We will call you soon.</div>}

      {q.data && !done && !asked && !enquireMode && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void book(); }}>
          <Field label="Choose a time"><div className="stack-s">{slots.map((s) => (
            <label key={s.id} className="card card-pad row gap-s" style={{ cursor: 'pointer', borderColor: slot === s.id ? 'var(--brand)' : undefined }}>
              <input type="radio" name="slot" checked={slot === s.id} onChange={() => setSlot(s.id)} />
              <span className="grow"><b>{s.title}</b> {Number(s.price) > 0 ? <span className="badge info">{fmtMoney(s.price)}</span> : <span className="badge ok">Free</span>}<br />
                <span className="muted small">{fmtDateTime(s.starts_at)} · {s.online ? 'online' : s.location || 'at our centre'}{bandOf(s) ? ` · ${bandOf(s)}` : ''} · {s.seats_left} seat{s.seats_left === 1 ? '' : 's'} left</span></span>
            </label>))}</div></Field>
          {details}
          <button className="btn primary" disabled={busy || !slot || !basics} style={{ justifyContent: 'center' }}>{busy ? (paid ? 'Holding your seat…' : 'Booking…') : paid ? `Pay ${fmtMoney(chosen.price)} and book` : 'Book my seat'}</button>
          {paid && <p className="muted small" style={{ margin: 0 }}>We hold the seat for a few minutes while you pay securely with Razorpay (UPI, card or net banking). The amount is adjusted against the course fee if you join.</p>}
          <button type="button" className="btn ghost sm" onClick={() => { setMode('enquire'); setError(''); }} style={{ justifyContent: 'center' }}>Not sure yet? Ask us to call you</button>
        </form>)}

      {q.data && !done && !asked && enquireMode && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void enquire(); }}>
          <p className="muted" style={{ margin: 0 }}>{slots.length ? 'Leave your details and we will call you to find a good time.' : 'There are no open demo slots right now. Leave your details and we will call you when the next one opens.'}</p>
          {details}
          <Field label="Anything we should know? (optional)"><textarea className="input" rows={3} maxLength={500} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Field>
          <button className="btn primary" disabled={busy || !basics} style={{ justifyContent: 'center' }}>{busy ? 'Sending…' : 'Request a call back'}</button>
          {slots.length > 0 && <button type="button" className="btn ghost sm" onClick={() => { setMode('book'); setError(''); }} style={{ justifyContent: 'center' }}>Back to the open slots</button>}
        </form>)}
    </div></div>
  );
}
