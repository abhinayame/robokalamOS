import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useBrand } from '../brand';
import { useFetch } from '../components/ui';
import { LangSwitch } from '../components/LangSwitch';
import { useFamilyLang } from '../i18n';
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
/** Ad ids for conversion tracking (no contact details): Meta's _fbp cookie and fbclid, Google's gclid and the GA client id. */
function adIds() {
  try {
    const c = Object.fromEntries(document.cookie.split('; ').filter(Boolean).map((x) => { const i = x.indexOf('='); return [x.slice(0, i), decodeURIComponent(x.slice(i + 1))]; }));
    const p = new URLSearchParams(window.location.search); const fbclid = p.get('fbclid');
    const ga = /^GA\d\.\d\.(\d+\.\d+)$/.exec(c._ga ?? '')?.[1] ?? null;
    const ids = { fbp: /^fb\.\d\.\d+\.\d+$/.test(c._fbp ?? '') ? c._fbp : null, fbc: fbclid ? `fb.1.${Date.now()}.${fbclid.replace(/[^\w-]/g, '').slice(0, 200)}` : (/^fb\.\d\.\d+\.[\w-]+$/.test(c._fbc ?? '') ? c._fbc : null), gclid: (p.get('gclid') ?? '').replace(/[^\w-]/g, '').slice(0, 200) || null, ga, url: `${location.origin}${location.pathname}`.slice(0, 300) };
    return Object.values(ids).some((v, i) => v && i < 4) ? ids : null;
  } catch { return null; }
}
const isRobokalam = (...names: (string | null | undefined)[]) => /robokalam/i.test(names.filter(Boolean).join(' '));

/** The school's logo, or the Robokalam logo for Robokalam itself, or its name. */
export function TopBar({ name, children }: { name?: string; children?: ReactNode }) {
  const { brand } = useBrand();
  const label = name || brand.app_name;
  const src = brand.logo_url || (isRobokalam(label, brand.name) ? RK_LOGO : null);
  return <header className="rk-top">{src ? <img className="rk-logo" src={src} alt={label} /> : <span className="rk-org">{label}</span>}{children}</header>;
}
export const waLink = (phone: string | null | undefined, text: string) => (phone ? `https://wa.me/${phone.replace(/\D/g, '').replace(/^(\d{10})$/, '91$1')}?text=${encodeURIComponent(text)}` : null);

/** "in 2d 4h" / "in 3h 12m" / "starting now", ticking every 30 s. */
function useCountdown(iso?: string) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!iso) return; const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, [iso]);
  if (!iso) return '';
  const ms = new Date(iso).getTime() - now; if (ms <= 0) return 'starting now';
  const d = Math.floor(ms / 86_400_000), h = Math.floor((ms % 86_400_000) / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000);
  return d ? `in ${d}d ${h}h` : h ? `in ${h}h ${m}m` : `in ${m}m`;
}
const durationLabel = (s?: any) => { if (s?.kind === 'camp') return `${s.camp_days}-day camp`; if (!s?.ends_at) return ''; const min = Math.round((new Date(s.ends_at).getTime() - new Date(s.starts_at).getTime()) / 60_000); return min >= 60 ? `${+(min / 60).toFixed(1)}-hour` : `${min}-minute`; };

function Confetti() {
  const bits = useMemo(() => Array.from({ length: 70 }, (_, i) => ({ left: Math.random() * 100, delay: Math.random() * .8, dur: 2.2 + Math.random() * 1.8, color: ['#6d4aff', '#9b5cff', '#ff5fa2', '#ffd43b', '#1fcf9a', '#2bb3ff'][i % 6], rot: Math.random() * 360 })), []);
  return <div className="rk-confetti" aria-hidden>{bits.map((b, i) => <i key={i} style={{ left: `${b.left}%`, background: b.color, animationDelay: `${b.delay}s`, animationDuration: `${b.dur}s`, transform: `rotate(${b.rot}deg)` }} />)}</div>;
}

/** Public page, no sign-in: a parent picks a demo seat (free, or paid online), or leaves details for a call back. */
export default function DemoBooking() {
  const { slug = '' } = useParams(); const { brand } = useBrand(); const attr = useAttribution();
  const q = useFetch(() => api.get(`/api/public/demo/${encodeURIComponent(slug)}/slots`).then((r) => r.data), [slug]);
  const [mode, setMode] = useState<'book' | 'enquire' | 'wait'>('book');
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const schoolCode = (params.get('school') ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24) || null;
  const [school, setSchool] = useState<{ name: string; promo_code: string | null } | null>(null);
  const ad = useMemo(() => adIds(), []);
  const { lang, setLang, t } = useFamilyLang(null);
  useEffect(() => { if (schoolCode) api.get(`/api/public/demo/${encodeURIComponent(slug)}/partner/${schoolCode}`).then((r) => { setSchool(r.data); if (r.data.promo_code) setApplied(r.data.promo_code); }).catch(() => setSchool(null)); }, [schoolCode]); // eslint-disable-line react-hooks/exhaustive-deps
  const invite = (params.get('invite') ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30) || null;
  const [promoOpen, setPromoOpen] = useState(false); const [promo, setPromo] = useState(''); const [applied, setApplied] = useState<string | null>(null);
  const [price, setPrice] = useState<any>(null); const [inviteInfo, setInviteInfo] = useState<any>(null); const [promoErr, setPromoErr] = useState('');
  const [waitSlot, setWaitSlot] = useState(''); const [waitPos, setWaitPos] = useState<number | null>(null);
  const [slot, setSlot] = useState(''); const [f, setF] = useState({ child_name: '', parent_name: '', mobile: '', email: '', grade: '', message: '', website: '' });
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [done, setDone] = useState<any>(null); const [asked, setAsked] = useState(false);
  const bookRef = useRef<HTMLElement>(null); const formRef = useRef<HTMLDivElement>(null); const ctaRef = useRef<HTMLDivElement>(null);
  // Phones: the bottom "Book" bar shows only once the hero's own buttons have scrolled away and never while the form is on screen,
  // so it never covers "Get a call back" or the form. Before a time is picked it also hides over the list of times.
  const [seen, setSeen] = useState({ cta: true, book: false, form: false });
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => setSeen((v) => { const n = { ...v }; for (const e of es) { if (e.target === ctaRef.current) n.cta = e.isIntersecting; else if (e.target === formRef.current) n.form = e.isIntersecting; else n.book = e.isIntersecting; } return n.cta === v.cta && n.book === v.book && n.form === v.form ? v : n; }), { threshold: 0 });
    if (ctaRef.current) io.observe(ctaRef.current); if (bookRef.current) io.observe(bookRef.current); if (formRef.current) io.observe(formRef.current);
    return () => io.disconnect();
  }, [!!q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const slots: any[] = q.data?.slots ?? [];
  const full: any[] = q.data?.full ?? [];
  const waitFor = full.find((x) => x.id === waitSlot);
  // many sessions (recurring hours): pick a day first, then a time
  const dayKey = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }).format(new Date(iso));
  const dayMode = slots.length > 8;
  const days = useMemo(() => { const m = new Map<string, any[]>(); for (const x of slots) { const k = dayKey(x.starts_at); m.set(k, [...(m.get(k) ?? []), x]); } return [...m.entries()]; }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const [day, setDay] = useState('');
  const activeDay = day || (slot ? dayKey(slots.find((x) => x.id === slot)?.starts_at ?? '') : '') || days[0]?.[0] || '';
  const org: string = q.data?.organization ?? brand.app_name;
  const ours = isRobokalam(org, brand.name);
  const chosen = slots.find((s) => s.id === slot);
  const total = chosen ? (price && price.slot === chosen.id ? Number(price.total) : Number(chosen.price)) : 0;
  const paid = !!chosen && total > 0;
  const basics = f.child_name.trim().length >= 2 && f.parent_name.trim().length >= 2 && f.mobile.replace(/\D/g, '').length >= 10 && consent;
  const enquireMode = mode === 'enquire' || (mode !== 'wait' && q.data && slots.length === 0);
  const next = slots[0];
  const firstPaid = slots.find((s) => Number(s.price) > 0);
  const countdown = useCountdown(next?.starts_at);
  const step = !slot ? 1 : basics ? 3 : 2;
  const common = { child_name: f.child_name, parent_name: f.parent_name, mobile: f.mobile, email: f.email || null, grade: f.grade ? Number(f.grade) : null, website: f.website, source: attr.source, campaign: attr.campaign, school: schoolCode, ad };
  const callPhone: string | null = q.data?.support_phone ?? brand.support_phone ?? null;
  const wa = waLink(q.data?.whatsapp_phone ?? brand.whatsapp_phone ?? brand.support_phone, `Hi ${org}, I have a question about the robot workshop.`);
  const goBook = () => bookRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const goForm = () => (formRef.current ?? bookRef.current)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const askCall = () => { setMode('enquire'); setError(''); setTimeout(goBook, 30); };
  const joinWait = (id: string) => { setWaitSlot(id); setMode('wait'); setError(''); setTimeout(goBook, 30); };
  const priceUrl = (slotId: string, code?: string | null) => `/api/public/demo/${encodeURIComponent(slug)}/price?slot_id=${slotId}${code ? `&promo_code=${encodeURIComponent(code)}` : invite ? `&invite=${encodeURIComponent(invite)}` : ''}`;
  // a seat offered from the waitlist arrives as ?slot=…: pick it for the parent
  useEffect(() => { const want = params.get('slot'); if (want && slots.some((x) => x.id === want)) setSlot(want); }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // invite link: show who invited them and the friend discount
  useEffect(() => { const s0 = slots.find((x) => Number(x.price) > 0) ?? slots[0]; if (!invite || !s0) return; api.get(priceUrl(s0.id)).then((r) => setInviteInfo(r.data)).catch(() => setInviteInfo(null)); }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // the price for the chosen slot with the applied code (or the invite)
  useEffect(() => { if (!chosen || Number(chosen.price) <= 0 || (!applied && !invite)) { setPrice(null); return; } api.get(priceUrl(chosen.id, applied)).then((r) => setPrice({ ...r.data, slot: chosen.id })).catch((e) => { setPrice(null); if (applied) { setPromoErr(friendly(e)); setApplied(null); } }); }, [slot, applied]); // eslint-disable-line react-hooks/exhaustive-deps
  const applyPromo = async () => {
    setPromoErr(''); const code = promo.trim().toUpperCase(); if (!code) return;
    if (!chosen) { setPromoErr('Choose a time first.'); return; }
    try { const r = (await api.get(priceUrl(chosen.id, code))).data; setPrice({ ...r, slot: chosen.id }); setApplied(code); } catch (e) { setPromoErr(friendly(e)); setApplied(null); }
  };
  const wait = async () => {
    setBusy(true); setError('');
    try { const r = (await api.post(`/api/public/demo/${encodeURIComponent(slug)}/waitlist`, { slot_id: waitSlot, child_name: f.child_name, parent_name: f.parent_name, mobile: f.mobile, email: f.email || null, grade: f.grade ? Number(f.grade) : null, website: f.website, invite })).data; setWaitPos(r.position ?? 1); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    catch (err) { setError(friendly(err)); q.reload(); } finally { setBusy(false); }
  };

  const book = async () => {
    setBusy(true); setError('');
    try {
      const r = (await api.post(`/api/public/demo/${encodeURIComponent(slug)}/book`, { ...common, slot_id: slot, promo_code: applied, invite })).data;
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
        <label className="rk-field"><span>{t('Child\'s name')}</span><input className="rk-input" value={f.child_name} onChange={(e) => setF({ ...f, child_name: e.target.value })} autoComplete="off" /></label>
        <label className="rk-field"><span>{t('Grade')}</span><select className="rk-input" value={f.grade} onChange={(e) => setF({ ...f, grade: e.target.value })}><option value="">{t('Grade')}</option>{GRADES.map((g) => <option key={g} value={g}>{t('Grade {n}', { n: g })}</option>)}</select></label>
      </div>
      <label className="rk-field"><span>{t('Parent\'s name')}</span><input className="rk-input" value={f.parent_name} onChange={(e) => setF({ ...f, parent_name: e.target.value })} autoComplete="name" /></label>
      <label className="rk-field"><span>{t('Parent\'s WhatsApp number')}</span><input className="rk-input" type="tel" inputMode="numeric" value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} autoComplete="tel" placeholder={t('10 digit mobile')} /></label>
      <label className="rk-field"><span>{t('E-mail')} <small>{t('(optional, for the confirmation and receipt)')}</small></span><input className="rk-input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" /></label>
      <div aria-hidden style={{ position: 'absolute', left: -9999, width: 1, height: 1, overflow: 'hidden' }}><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} /></label></div>
      <label className="rk-consent"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>{t('I am the parent or guardian, and I agree that {org} may contact me about this class by phone, WhatsApp or e-mail. These details are used only for that.', { org })}</span></label>
      {error && <div className="rk-alert bad" role="alert">{error}</div>}
    </>
  );

  if (done || asked || waitPos) return (
    <div className="rkf v3">
      {done && <Confetti />}
      <TopBar name={org}><LangSwitch lang={lang} onChange={setLang} /></TopBar>
      <main className="rk-wrap">
        <div className="rk-ticket-ok" role="status">
          <div className="top"><img src={KIKO} alt="" /><h1>{done ? t('Your seat is booked! 🎉') : waitPos ? t('You\'re #{n} on the waitlist', { n: waitPos }) : t('Thank you! 🙌')}</h1><p style={{ margin: '6px 0 0', opacity: .9 }}>{done ? t('We will remind you before the class.') : waitPos ? t('If a seat opens up, we will hold it for you and send you a link to book.') : t('A counsellor will call you soon.')}</p></div>
          <div className="perf" />
          <div className="bottom">
            {done ? <>
              <dl className="rk-kv" style={{ margin: '0 0 18px' }}><dt>{t('Class')}</dt><dd>{done.title}</dd><dt>{t('When')}</dt><dd>{whenLabel(done.starts_at)}</dd>{done.join_url ? <><dt>Join</dt><dd><a href={done.join_url} target="_blank" rel="noreferrer noopener">Open the class link</a></dd></> : done.location ? <><dt>Where</dt><dd>{done.location}</dd></> : null}</dl>
              {done.manage_url && <a className="rk-btn primary block" href={done.manage_url}>{t('View my booking')}</a>}
              <p className="rk-note" style={{ marginTop: 10, textAlign: 'center' }}>{t('We have sent the details to your WhatsApp. See you there!')}</p>
              {(() => { const sl = slots.find((x: any) => x.id === slot); return sl && sl.kind === 'camp' && sl.seats_left > 1 ? <button type="button" className="rk-btn ghost block" style={{ marginTop: 8 }} onClick={() => { setDone(null); setF({ ...f, child_name: '', grade: '' }); }}>👫 Book a brother or sister{Number(sl.sibling_discount) > 0 ? ` (${rupee(sl.sibling_discount)} off)` : ''}</button> : null; })()}
            </> : waitPos ? <p className="rk-note" style={{ textAlign: 'center' }}>{waitFor ? `${waitFor.title} · ${whenLabel(waitFor.starts_at)}` : ''}</p> : wa ? <a className="rk-btn wa block" href={wa} target="_blank" rel="noreferrer noopener">{t('Chat on WhatsApp now')}</a> : <p className="rk-note" style={{ textAlign: 'center' }}>{t('We have your details.')}</p>}
          </div>
        </div>
      </main>
    </div>
  );

  return (
    <div className="rkf v3">
      {next && <div className="rk-banner">🤖 Next {Number(next.price) > 0 ? 'robot workshop' : 'demo class'} · {whenLabel(next.starts_at)} · {next.seats_left} seat{next.seats_left === 1 ? '' : 's'} left<a href="#book" onClick={(e) => { e.preventDefault(); goBook(); }}>{t('Reserve a seat')} →</a></div>}
      <TopBar name={org}><div className="rk-top-cta"><LangSwitch lang={lang} onChange={setLang} />{callPhone && <a className="rk-pill" href={`tel:${callPhone.replace(/[^\d+]/g, '')}`}>{t('📞 Call us')}</a>}{wa && <a className="rk-pill wa" href={wa} target="_blank" rel="noreferrer noopener">WhatsApp</a>}</div></TopBar>
      {school && <div className="rk-invite-banner"><div>🏫 For families of <b>{school.name}</b>{school.promo_code ? ' · your school offer is applied at checkout' : ''}</div></div>}
      {inviteInfo?.valid && <div className="rk-invite-banner"><div>🎁 {inviteInfo.label}{Number(inviteInfo.discount) > 0 ? ` · you get ${rupee(inviteInfo.discount)} off a paid workshop seat` : ''}</div></div>}

      {q.error && !q.data && <main className="rk-wrap"><div className="rk-card"><div className="rk-alert bad" role="alert">{t('Online booking is not available right now. Please contact us directly.')}</div></div></main>}
      {q.loading && !q.data && !q.error && <main className="rk-wrap"><p className="rk-note">{t('Loading the available sessions…')}</p></main>}

      {q.data && <>
        <section className="rk-night">
          <div className="rk-inner">
            <div>
              <span className="rk-eyebrow">✨ {firstPaid ? `${rupee(firstPaid.price)} · ${durationLabel(firstPaid) || 'hands-on'} workshop` : 'Free hands-on demo class'}{firstPaid && bandOf(firstPaid) ? ` · ${bandOf(firstPaid)}` : ''}</span>
              <h1>{lang === 'en' ? <>Your child builds<br />a <span className="rk-grad-text">real robot</span>.</> : <span className="rk-grad-text">{t('Your child builds a real robot.')}</span>}</h1>
              <p className="lead">{t('Motors, sensors and code: in one session at {org}, your child assembles a robot, wires it up and programs it to move. No experience needed.', { org })}</p>
              <div className="rk-cta-row" ref={ctaRef}>
                <button className="rk-btn sun" onClick={() => { setMode('book'); setTimeout(goBook, 30); }}>{firstPaid ? t('Book for {price}', { price: rupee(firstPaid.price) }) : t('Book a free seat')} →</button>
                <button className="rk-btn glass" onClick={askCall}>{t('Get a call back')}</button>
              </div>
              {next && <div className="rk-live"><span><i className="rk-dot" /> {t('Next session {when}', { when: countdown })}</span><span>📅 {whenLabel(next.starts_at)}</span><span>🎟️ {t('{n} seat(s) left', { n: next.seats_left })}</span></div>}
            </div>
            <div className="rk-stage" aria-hidden>
              <div className="ring r2" /><div className="ring" />
              <img className="kiko" src={KIKO} alt="" />
              <span className="rk-orbit o1">⚙️ Motors</span><span className="rk-orbit o2">📡 Sensors</span><span className="rk-orbit o3">💻 Code</span>
            </div>
          </div>
          <svg className="rk-wave" viewBox="0 0 1440 70" preserveAspectRatio="none" aria-hidden><path d="M0 40 C 240 80 480 0 720 30 C 960 60 1200 10 1440 40 L1440 70 L0 70 Z" fill="#fff" /></svg>
        </section>

        <section className="rk-section">
          <div className="kicker">{t('How it works')}</div>
          <h2>{t('What your child does in the session')}</h2>
          <p className="sub">{t('A real build, start to finish, guided by a trainer.')}</p>
          <div className="rk-steps">
            <div className="rk-step"><span className="n">01</span><div className="ic" style={{ background: '#fff6d6' }}>🔧</div><h3>{t('Assemble')}</h3><p>{t('Put together the robot\'s chassis, wheels and motors with their own hands.')}</p></div>
            <div className="rk-step"><span className="n">02</span><div className="ic" style={{ background: '#e3f5ff' }}>📡</div><h3>{t('Wire it up')}</h3><p>{t('Connect the board, sensors and battery, and learn what each part does.')}</p></div>
            <div className="rk-step"><span className="n">03</span><div className="ic" style={{ background: '#ddf8ee' }}>💻</div><h3>{t('Code it to move')}</h3><p>{t('Write a first program and watch their own robot respond to it.')}</p></div>
          </div>
        </section>

        <section className="rk-section" id="book" ref={bookRef}>
          <div className="kicker">{mode === 'wait' ? t('Waitlist') : enquireMode ? t('Talk to us') : t('Book a seat')}</div>
          <h2>{mode === 'wait' ? t('Get the next free seat') : enquireMode ? t('Get a call back') : t('Pick a time that suits you')}</h2>
          <p className="sub">{mode === 'wait' ? t('No payment now. If a seat opens up, we hold it for you and send you a link.') : enquireMode ? (slots.length ? t('Leave your details and a counsellor will call you to find a good time.') : t('There are no open sessions right now. Leave your details and we will call you when the next one opens.')) : t('Takes less than a minute.')}</p>
          {mode === 'wait' && waitFor ? (
            <div className="rk-card" style={{ maxWidth: 620, margin: '0 auto' }}>
              <div className="rk-summary"><img src={KIKO} alt="" /><div><b>Waitlist: {waitFor.title}</b><div className="rk-meta">{whenLabel(waitFor.starts_at)}{waitFor.waiting ? ` · ${waitFor.waiting} ahead of you` : ' · you will be first in line'}</div></div></div>
              <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void wait(); }}>
                {details}
                <button className="rk-btn primary block" disabled={busy || !basics}>{busy ? t('Adding you…') : t('Join the waitlist')}</button>
                <p className="rk-note" style={{ textAlign: 'center' }}>No payment now. If a seat opens up, we hold it for you for a few hours and send you a link.</p>
                <div style={{ textAlign: 'center' }}><button type="button" className="rk-link" onClick={() => { setMode('book'); setError(''); }}>{t('Back to the open sessions')}</button></div>
              </form>
            </div>
          ) : !enquireMode ? (
            <div className="rk-book">
              <div>
                <div className="rk-stepper"><span className={step > 1 ? 'done' : 'on'}><i>{step > 1 ? '✓' : 1}</i>{t('Pick a time')}</span><span className="bar" /><span className={step > 2 ? 'done' : step === 2 ? 'on' : ''}><i>{step > 2 ? '✓' : 2}</i>{t('Your details')}</span><span className="bar" /><span className={step === 3 ? 'on' : ''}><i>3</i>{firstPaid ? t('Pay & confirm') : t('Confirm')}</span></div>
                {dayMode && <>
                  <div className="rk-days" role="tablist" aria-label="Day">{days.map(([k, list]) => { const p = dayParts(list[0].starts_at); return (
                    <button type="button" role="tab" key={k} aria-selected={activeDay === k} onClick={() => setDay(k)}><span>{p.wk}</span><b>{p.day}</b><span>{p.mon}</span><i>{list.length} time{list.length === 1 ? '' : 's'}</i></button>); })}</div>
                  <div className="rk-times">{(days.find(([k]) => k === activeDay)?.[1] ?? []).map((s: any) => { const p = dayParts(s.starts_at); const few = s.seats_left <= 3; return (
                    <button type="button" key={s.id} aria-pressed={slot === s.id} onClick={() => { setSlot(s.id); if (window.innerWidth < 900) setTimeout(goForm, 60); }}>
                      <b>{p.time}</b><span>{new Set((days.find(([k]) => k === activeDay)?.[1] ?? []).map((y: any) => y.title)).size > 1 ? s.title : durationLabel(s) || s.title}</span><span className={few ? 'hot' : ''}>{few ? `🔥 ${s.seats_left} left` : `${s.seats_left} seats`}</span>{Number(s.price) !== Number(firstPaid?.price ?? s.price) || Number(s.price) === 0 ? <span>{Number(s.price) > 0 ? rupee(s.price) : 'Free'}</span> : null}
                    </button>); })}</div>
                  {(() => { const one = days.find(([k]) => k === activeDay)?.[1]?.[0]; return one ? <p className="rk-note" style={{ marginTop: 10 }}>📍 {one.online ? 'Online' : one.location || 'At our centre'}{bandOf(one) ? ` · ${bandOf(one)}` : ''}{Number(one.price) > 0 ? ` · ${rupee(one.price)} per child` : ' · Free'}</p> : null; })()}
                </>}
                {!dayMode && <div className="rk-stack">{slots.map((s) => { const p = dayParts(s.starts_at); const few = s.seats_left <= 3; return (
                  <button type="button" key={s.id} className="rk-ticket" aria-pressed={slot === s.id} onClick={() => { setSlot(s.id); if (window.innerWidth < 900) setTimeout(goForm, 60); }}>
                    <span className="check">✓</span>
                    <span className="stub"><span>{p.wk}</span><b>{p.day}</b><span>{p.mon}</span></span>
                    <span className="body">
                      <span className="rk-slot-title">{s.title}</span>
                      <span className="rk-meta" style={{ display: 'block' }}>🕒 {p.time}{durationLabel(s) ? ` · ${durationLabel(s)}` : ''} · {s.online ? '💻 Online' : `📍 ${s.location || 'At our centre'}`}</span>
                      <span className="rk-chips">{s.kind === 'camp' && <span className="rk-chip ok">🏕️ {s.camp_days}-day camp · {new Date(s.starts_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}–{new Date(s.ends_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>}{s.kind === 'camp' && Number(s.sibling_discount) > 0 && <span className="rk-chip">👫 {rupee(s.sibling_discount)} off a sibling</span>}{bandOf(s) && <span className="rk-chip">{bandOf(s)}</span>}<span className={`rk-chip ${few ? 'rk-hot' : 'seats'}`}>{few ? `🔥 Only ${s.seats_left} left` : `${s.seats_left} seats left`}</span></span>
                    </span>
                    <span className="price">{Number(s.price) > 0 ? rupee(s.price) : 'Free'}<small>{Number(s.price) > 0 ? 'per child' : 'demo'}</small></span>
                  </button>); })}</div>}
                {full.length > 0 && <><p className="rk-note" style={{ margin: '18px 0 10px', fontWeight: 700 }}>Full sessions: join the waitlist and we will hold a seat for you if one opens up</p>
                  <div className="rk-stack">{full.map((s) => { const p = dayParts(s.starts_at); return (
                    <button type="button" key={s.id} className="rk-ticket rk-full" onClick={() => joinWait(s.id)}>
                      <span className="stub"><span>{p.wk}</span><b>{p.day}</b><span>{p.mon}</span></span>
                      <span className="body"><span className="rk-slot-title">{s.title}</span><span className="rk-meta" style={{ display: 'block' }}>🕒 {p.time} · {s.online ? '💻 Online' : `📍 ${s.location || 'At our centre'}`}</span>
                        <span className="rk-chips"><span className="rk-chip grey">Full</span>{s.waiting > 0 && <span className="rk-chip">{s.waiting} waiting</span>}</span></span>
                      <span className="price" style={{ fontSize: 15 }}>Join<br />waitlist →</span>
                    </button>); })}</div></>}
              </div>
              <div className="rk-sticky-col" ref={formRef}>
                <div className="rk-card">
                  {chosen ? <div className="rk-summary"><img src={KIKO} alt="" /><div><b>{chosen.title}</b><div className="rk-meta">{whenLabel(chosen.starts_at)} · {Number(chosen.price) > 0 ? (total < Number(chosen.price) ? <><s>{rupee(chosen.price)}</s> {total > 0 ? rupee(total) : 'Free'}</> : rupee(chosen.price)) : 'Free'}</div></div></div>
                    : <div className="rk-summary"><img src={KIKO} alt="" /><div><b>{t('Choose a time')}</b><div className="rk-meta">{t('Tap a session to continue.')}</div></div></div>}
                  <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void book(); }}>
                    {details}
                    {chosen && Number(chosen.price) > 0 && (applied
                      ? <div className="rk-price-line"><span>🎟️ {applied} · {price?.label}</span><span><s>{rupee(chosen.price)}</s>{total > 0 ? rupee(total) : 'Free'} <button type="button" className="rk-link" style={{ padding: '0 0 0 6px', fontSize: 13 }} onClick={() => { setApplied(null); setPromo(''); }}>Remove</button></span></div>
                      : price?.kind === 'invite' && price.valid && Number(price.discount) > 0 ? <div className="rk-price-line"><span>🎁 Friend discount</span><span><s>{rupee(chosen.price)}</s>{rupee(total)}</span></div>
                      : promoOpen ? <div><div className="rk-promo"><input className="rk-input" value={promo} onChange={(e) => setPromo(e.target.value)} placeholder={t('Promo code')} aria-label={t('Promo code')} /><button type="button" className="rk-btn ghost sm" onClick={applyPromo}>{t('Apply')}</button></div>{promoErr && <div className="rk-alert bad" style={{ marginTop: 8 }}>{promoErr}</div>}</div>
                      : <button type="button" className="rk-link" style={{ alignSelf: 'flex-start', padding: 0 }} onClick={() => setPromoOpen(true)}>{t('Have a promo code?')}</button>)}
                    <button className="rk-btn primary block" disabled={busy || !slot || !basics}>{busy ? (paid ? t('Holding your seat…') : t('Booking…')) : paid ? t('Pay {price} & confirm seat', { price: rupee(total) }) : t('Confirm my seat')}</button>
                    {paid && <p className="rk-note" style={{ textAlign: 'center' }}>{t('🔒 Secure payment with Razorpay: UPI, card or net banking. Your seat is held for a few minutes while you pay. If you join a course, this amount is adjusted against the course fee.')}</p>}
                    <div style={{ textAlign: 'center' }}><button type="button" className="rk-link" onClick={askCall}>{t('Not sure yet? Get a call back')}</button></div>
                  </form>
                </div>
              </div>
            </div>
          ) : (
            <div className="rk-card" style={{ maxWidth: 620, margin: '0 auto' }}>
              {full.length > 0 && slots.length === 0 && <div className="rk-stack" style={{ marginBottom: 16 }}><p className="rk-note" style={{ fontWeight: 700, margin: 0 }}>All sessions are full. Join a waitlist:</p>{full.map((s) => <button key={s.id} type="button" className="rk-btn ghost sm" onClick={() => joinWait(s.id)}>{whenLabel(s.starts_at)} · {s.title} →</button>)}</div>}
              <form className="rk-stack" onSubmit={(e) => { e.preventDefault(); void enquire(); }}>
                {details}
                <label className="rk-field"><span>{t('Anything we should know?')} <small>{t('(optional)')}</small></span><textarea className="rk-input" rows={3} maxLength={500} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></label>
                <button className="rk-btn primary block" disabled={busy || !basics}>{busy ? t('Sending…') : t('Request call back')}</button>
                {wa && <a className="rk-btn wa block" href={wa} target="_blank" rel="noreferrer noopener">{t('Chat on WhatsApp')}</a>}
                {slots.length > 0 && <div style={{ textAlign: 'center' }}><button type="button" className="rk-link" onClick={() => { setMode('book'); setError(''); }}>{t('Back to the open sessions')}</button></div>}
              </form>
            </div>
          )}
        </section>

        {ours && <section className="rk-section">
          <div className="kicker">Inside our labs</div>
          <h2>Where the building happens</h2>
          <p className="sub">Real kits, real tools, real projects.</p>
          <div className="rk-gallery">
            <figure><img src="/brand/site/robotics-zone.webp" alt="The Robotics Zone at a 21C Lab: a humanoid robot, a robot dog, drones, robotics kits and 3D-printed parts on a table." loading="lazy" /><figcaption>The Robotics Zone at a 21C Lab</figcaption></figure>
            <figure><img src="/brand/site/robot-soccer-800.webp" alt="A robot soccer pitch printed with the Robokalam logo, with three small student-built robot cars and a ball." loading="lazy" /><figcaption>Student-built robot cars</figcaption></figure>
            <figure><img src="/brand/site/iot-sensor-project-800.webp" alt="An IoT project on a breadboard: sensors wired to an LCD showing temperature and humidity." loading="lazy" /><figcaption>A sensor project on a breadboard</figcaption></figure>
            <figure style={{ gridColumn: 'span 2' }}><img src="/brand/site/21c-lab-1200.webp" alt="A Robokalam 21C AI & Robotics innovation lab with work benches and robots on the shelf." loading="lazy" /><figcaption>A Robokalam 21C AI &amp; Robotics lab</figcaption></figure>
          </div>
        </section>}

        <section className="rk-section">
          <div className="kicker">{t('Questions')}</div>
          <h2>{t('Good to know')}</h2>
          <div className="rk-faq" style={{ marginTop: 22 }}>
            <details><summary>{t('Does my child need any experience?')}</summary><p>{t('No. The session starts from the basics, and the trainer guides every step.')}</p></details>
            {firstPaid && <details><summary>How do I pay, and is it safe?</summary><p>You pay {rupee(firstPaid.price)} online through Razorpay with UPI, card or net banking. We hold your seat for a few minutes while you pay, and you get a receipt. If your child joins a course, the amount is adjusted against the course fee.</p></details>}
            <details><summary>What if something comes up?</summary><p>Just let us know. Your booking page also has a small link to pick another open time if you really need to.</p></details>
            <details><summary>None of the times work for us. What now?</summary><p>Tap "Get a call back" and a counsellor will call you to find a time{wa ? ', or message us on WhatsApp' : ''}.</p></details>
            <details><summary>What happens after the session?</summary><p>We share what your child built and the course path that fits their grade, and a counsellor can call you if you would like to continue.</p></details>
          </div>
        </section>

        <section className="rk-final"><div className="inner">
          <img src={KIKO} alt="" />
          <div><h2>{t('Ready to build?')}</h2><p>{next ? `${t('Next session {when}', { when: whenLabel(next.starts_at) })} · ${t('{n} seat(s) left', { n: next.seats_left })}` : t('Leave your details and we will call you.')}</p></div>
          <button className="rk-btn sun" onClick={() => { if (slots.length) { setMode('book'); setTimeout(goBook, 30); } else askCall(); }}>{slots.length ? t('Reserve a seat') : t('Get a call back')} →</button>
        </div></section>

        <p className="rk-foot" style={{ paddingBottom: 100 }}>{org}{brand.support_phone ? ` · ${brand.support_phone}` : ''}{brand.support_email ? ` · ${brand.support_email}` : ''} · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a></p>
        {!enquireMode && mode !== 'wait' && slots.length > 0 && !seen.cta && !seen.form && !(seen.book && !slot) && <div className="rk-sticky"><button className="rk-btn primary block" onClick={slot ? goForm : goBook}>{slot ? t('Continue to details') : firstPaid ? t('Book for {price}', { price: rupee(firstPaid.price) }) : t('Book a free seat')}</button></div>}
      </>}
    </div>
  );
}
