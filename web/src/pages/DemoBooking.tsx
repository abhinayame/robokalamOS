import { useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useBrand } from '../brand';
import { useFetch } from '../components/ui';
import { KIKO, RK_LOGO, bandOf, dayParts, rupee, whenLabel } from './demoStyle';

const GRADES = Array.from({ length: 12 }, (_, i) => i + 1);
const clean = (v: string | null) => (v ?? '').replace(/[^\w .:/@-]/g, '').slice(0, 80) || null;
/** Where the family came from (?utm_source=…&utm_campaign=…, or ?ref=…), kept on the booking and the lead. */
function useAttribution() {
  return useMemo(() => {
    const p = new URLSearchParams(window.location.search);
    return { source: clean(p.get('utm_source') ?? p.get('ref') ?? p.get('source')), campaign: clean(p.get('utm_campaign') ?? p.get('campaign')) };
  }, []);
}

/** The school's logo, or the Robokalam logo for Robokalam itself, or its name. */
export function TopBar({ name }: { name?: string }) {
  const { brand } = useBrand();
  const label = name || brand.app_name;
  const src = brand.logo_url || (/robokalam/i.test(`${label} ${brand.name}`) ? RK_LOGO : null);
  return <header className="rk-top">{src ? <img className="rk-logo" src={src} alt={label} /> : <span className="rk-org">{label}</span>}</header>;
}
export const waLink = (phone: string | null | undefined, text: string) => (phone ? `https://wa.me/${phone.replace(/\D/g, '').replace(/^(\d{10})$/, '91$1')}?text=${encodeURIComponent(text)}` : null);

/** Public page, no sign-in: a parent picks a demo seat (free, or paid online), or leaves details for a call back. */
export default function DemoBooking() {
  const { slug = '' } = useParams(); const { brand } = useBrand(); const attr = useAttribution();
  const q = useFetch(() => api.get(`/api/public/demo/${encodeURIComponent(slug)}/slots`).then((r) => r.data), [slug]);
  const [mode, setMode] = useState<'book' | 'enquire'>('book');
  const [slot, setSlot] = useState(''); const [f, setF] = useState({ child_name: '', parent_name: '', mobile: '', email: '', grade: '', message: '', website: '' });
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [done, setDone] = useState<any>(null); const [asked, setAsked] = useState(false);
  const formRef = useRef<HTMLElement>(null);
  const slots: any[] = q.data?.slots ?? [];
  const org: string = q.data?.organization ?? brand.app_name;
  const chosen = slots.find((s) => s.id === slot);
  const paid = !!chosen && Number(chosen.price) > 0;
  const basics = f.child_name.trim().length >= 2 && f.parent_name.trim().length >= 2 && f.mobile.replace(/\D/g, '').length >= 10 && consent;
  const enquireMode = mode === 'enquire' || (q.data && slots.length === 0);
  const next = slots[0];
  const firstPaid = slots.find((s) => Number(s.price) > 0);
  const allPaid = slots.length > 0 && slots.every((s) => Number(s.price) > 0);
  const common = { child_name: f.child_name, parent_name: f.parent_name, mobile: f.mobile, email: f.email || null, grade: f.grade ? Number(f.grade) : null, website: f.website, source: attr.source, campaign: attr.campaign };
  const wa = waLink(brand.support_phone, `Hi ${org}, I have a question about the demo class.`);
  const toForm = () => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const book = async () => {
    setBusy(true); setError('');
    try {
      const r = (await api.post(`/api/public/demo/${encodeURIComponent(slug)}/book`, { ...common, slot_id: slot })).data;
      if (r.pay_url) { window.location.assign(r.pay_url); return; }          // paid seat: on to Razorpay; it returns to the parent's booking page
      setDone(r); window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { setError(friendly(err)); q.reload(); } finally { setBusy(false); }
  };
  const enquire = async () => {
    setBusy(true); setError('');
    try { await api.post(`/api/public/demo/${encodeURIComponent(slug)}/enquire`, { ...common, message: f.message || null }); setAsked(true); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    catch (err) { setError(friendly(err)); } finally { setBusy(false); }
  };

  const details = (
    <>
      <div className="rk-row">
        <label className="rk-field"><span>Child's name</span><input className="rk-input" value={f.child_name} onChange={(e) => setF({ ...f, child_name: e.target.value })} autoComplete="off" /></label>
        <label className="rk-field"><span>Grade</span><select className="rk-input" value={f.grade} onChange={(e) => setF({ ...f, grade: e.target.value })}><option value="">Grade</option>{GRADES.map((g) => <option key={g} value={g}>Grade {g}</option>)}</select></label>
      </div>
      <label className="rk-field"><span>Parent's name</span><input className="rk-input" value={f.parent_name} onChange={(e) => setF({ ...f, parent_name: e.target.value })} autoComplete="name" /></label>
      <label className="rk-field"><span>Parent's WhatsApp number</span><input className="rk-input" type="tel" inputMode="numeric" value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} autoComplete="tel" placeholder="10 digit mobile" /></label>
      <label className="rk-field"><span>E-mail <small>(optional, for the confirmation and receipt)</small></span><input className="rk-input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" /></label>
      <div aria-hidden style={{ position: 'absolute', left: -9999, width: 1, height: 1, overflow: 'hidden' }}><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} /></label></div>
      <label className="rk-consent"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>I am the parent or guardian, and I agree that {org} may contact me about this class by phone, WhatsApp or e-mail. These details are used only for that.</span></label>
      {error && <div className="rk-alert bad" role="alert">{error}</div>}
    </>
  );

  return (
    <div className="rkf">
      {next && !done && !asked && <div className="rk-banner">🤖 Next {Number(next.price) > 0 ? 'robot workshop' : 'demo class'} · {whenLabel(next.starts_at)} · {next.seats_left} seat{next.seats_left === 1 ? '' : 's'} left<a href="#book" onClick={(e) => { e.preventDefault(); toForm(); }}>Reserve a seat →</a></div>}
      <TopBar name={org} />
      <main className="rk-wrap">
        {q.error && !q.data && <div className="rk-card"><div className="rk-alert bad" role="alert">Online booking is not available right now. Please contact us directly.</div></div>}
        {q.loading && !q.data && !q.error && <p className="rk-note">Loading the available slots…</p>}

        {(done || asked) && (
          <div className="rk-card rk-done" style={{ maxWidth: 560, margin: '24px auto' }} role="status">
            <img src={KIKO} alt="" />
            {done ? <>
              <h1 style={{ fontSize: 30, margin: '6px 0' }}>Your seat is booked! 🎉</h1>
              <p className="rk-sub">We will remind you before the class.</p>
              <dl className="rk-kv" style={{ textAlign: 'left', margin: '14px 0 18px' }}><dt>Class</dt><dd>{done.title}</dd><dt>When</dt><dd>{whenLabel(done.starts_at)}</dd>{done.join_url ? <><dt>Join</dt><dd><a href={done.join_url} target="_blank" rel="noreferrer noopener">Open the class link</a></dd></> : done.location ? <><dt>Where</dt><dd>{done.location}</dd></> : null}</dl>
              {done.manage_url && <a className="rk-btn primary block" href={done.manage_url}>View, change or add to calendar</a>}
              <p className="rk-note" style={{ marginTop: 10 }}>Keep this link: you can change or cancel your booking with it.</p>
            </> : <>
              <h1 style={{ fontSize: 30, margin: '6px 0' }}>Thank you! 🙌</h1>
              <p className="rk-sub">A counsellor will call you soon.</p>
              {wa && <a className="rk-btn wa block" href={wa} target="_blank" rel="noreferrer noopener">Chat on WhatsApp now</a>}
            </>}
          </div>
        )}

        {q.data && !done && !asked && <>
          <section className="rk-hero">
            <div>
              <span className="rk-eyebrow">🤖 {allPaid ? `${rupee(firstPaid.price)} hands-on workshop` : firstPaid ? 'Demo classes & workshops' : 'Free demo class'}</span>
              <h1>{firstPaid ? <>Build your <span className="rk-grad-text">first robot</span></> : <>Try a <span className="rk-grad-text">hands-on class</span></>}</h1>
              <p>Real motors, sensors and code at {org}. Pick a time below; it takes less than a minute.</p>
            </div>
            <div className="rk-kiko"><img src={KIKO} alt="Kiko, the Robokalam robot" /></div>
          </section>

          <div className="rk-grid" id="book">
            {!enquireMode ? <>
              <section className="rk-card">
                <h2>1. Pick a time</h2>
                <p className="rk-sub">{slots.length} upcoming session{slots.length === 1 ? '' : 's'}</p>
                <div className="rk-stack">{slots.map((s) => { const p = dayParts(s.starts_at); return (
                  <button type="button" key={s.id} className="rk-slot" aria-pressed={slot === s.id} onClick={() => { setSlot(s.id); if (window.innerWidth < 860) setTimeout(toForm, 50); }}>
                    <span className="rk-date"><span>{p.wk}</span><b>{p.day}</b><span>{p.mon}</span></span>
                    <span style={{ minWidth: 0 }}>
                      <span className="rk-slot-title">{s.title}</span>
                      <span className="rk-meta" style={{ display: 'block' }}>{p.time} · {s.online ? 'Online' : s.location || 'At our centre'}</span>
                      <span className="rk-chips">{Number(s.price) > 0 ? <span className="rk-chip price">{rupee(s.price)}</span> : <span className="rk-chip free">Free</span>}{bandOf(s) && <span className="rk-chip">{bandOf(s)}</span>}<span className="rk-chip seats">{s.seats_left} seat{s.seats_left === 1 ? '' : 's'} left</span></span>
                    </span>
                  </button>); })}</div>
              </section>
              <section className="rk-card" ref={formRef}>
                <h2>2. Your details</h2>
                <p className="rk-sub">{chosen ? `${chosen.title} · ${whenLabel(chosen.starts_at)}` : 'Choose a time first.'}</p>
                <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void book(); }}>
                  {details}
                  <button className="rk-btn primary block" disabled={busy || !slot || !basics}>{busy ? (paid ? 'Holding your seat…' : 'Booking…') : paid ? `Pay ${rupee(chosen.price)} & book my seat` : 'Book my seat'}</button>
                  {paid && <p className="rk-note">Your seat is held for a few minutes while you pay securely with Razorpay (UPI, card or net banking). If you join a course, this amount is adjusted against the course fee.</p>}
                  <div style={{ textAlign: 'center' }}><button type="button" className="rk-link" onClick={() => { setMode('enquire'); setError(''); }}>Not sure yet? Get a call back</button></div>
                </form>
              </section>
            </> : (
              <section className="rk-card" ref={formRef} style={{ gridColumn: '1 / -1', maxWidth: 620, width: '100%', justifySelf: 'center' }}>
                <h2>Get a call back</h2>
                <p className="rk-sub">{slots.length ? 'Leave your details and a counsellor will call you to find a good time.' : 'There are no open sessions right now. Leave your details and we will call you when the next one opens.'}</p>
                <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void enquire(); }}>
                  {details}
                  <label className="rk-field"><span>Anything we should know? <small>(optional)</small></span><textarea className="rk-input" rows={3} maxLength={500} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></label>
                  <button className="rk-btn primary block" disabled={busy || !basics}>{busy ? 'Sending…' : 'Request call back'}</button>
                  {wa && <a className="rk-btn wa block" href={wa} target="_blank" rel="noreferrer noopener">Chat on WhatsApp</a>}
                  {slots.length > 0 && <div style={{ textAlign: 'center' }}><button type="button" className="rk-link" onClick={() => { setMode('book'); setError(''); }}>Back to the open sessions</button></div>}
                </form>
              </section>
            )}
          </div>

          <div className="rk-trust">
            <div><i>🛠️</i>Children build and code something real</div>
            <div><i>🔒</i>{firstPaid ? 'Secure payment with Razorpay' : 'No payment needed'}</div>
            <div><i>📅</i>Change or cancel online with your booking link</div>
          </div>
          <p className="rk-foot">{org}{brand.support_phone ? ` · ${brand.support_phone}` : ''}{brand.support_email ? ` · ${brand.support_email}` : ''}</p>
          {!enquireMode && slots.length > 0 && <div className="rk-sticky"><button className="rk-btn primary block" onClick={toForm}>{firstPaid ? `Book ${rupee(firstPaid.price)} workshop` : 'Book a free demo'}</button></div>}
        </>}
      </main>
    </div>
  );
}
