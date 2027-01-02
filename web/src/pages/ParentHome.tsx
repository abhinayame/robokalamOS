import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useFetch } from '../components/ui';
import { LangSwitch } from '../components/LangSwitch';
import { useFamilyLang, type Lang, type T } from '../i18n';
import '../landing.css';
import { KIKO, rupee } from './demoStyle';

/** Phase 35: the parent home, opened from a signed link (no password). */
const ST: Record<string, [string, string]> = { present: ['✅', 'Present'], late: ['🕒', 'Late'], absent: ['❌', 'Absent'], excused: ['📝', 'On leave'] };
const LOCALE: Record<Lang, string> = { en: 'en-IN', te: 'te-IN', hi: 'hi-IN' };
const dmy = (v: string, l: Lang = 'en') => new Date(String(v).slice(0, 10) + 'T00:00:00Z').toLocaleDateString(LOCALE[l], { day: 'numeric', month: 'short', timeZone: 'UTC' });
const LEAVE: Record<string, string> = { pending: '⏳ Waiting', approved: '✅ Approved', declined: '✖ Not approved', withdrawn: '↩ Withdrawn' };

export default function ParentHome() {
  const { token = '' } = useParams(); const base = `/api/public/home/${encodeURIComponent(token)}`;
  const q = useFetch(() => api.get(base).then((r) => r.data as any), [token]);
  const [tab, setTab] = useState(0); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const { lang, setLang, t } = useFamilyLang(q.data?.lang ?? null);
  useEffect(() => { document.title = 'Family page'; }, []);
  // Phase 48: the school keeps the family's pick too, so report cards, receipts and messages follow it
  const pickLang = (l: Lang) => { setLang(l); api.put(`${base}/lang`, { lang: l }).catch(() => undefined); };
  if (q.error) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}><img src={KIKO} alt="" style={{ width: 120 }} /><h1>{t('This link does not work')}</h1><p>{friendly(q.error)}</p></div>;
  if (!q.data) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}>{t('Loading…')}</div>;
  const d = q.data; const k = d.children[Math.min(tab, d.children.length - 1)];
  const tz = d.org.timezone;
  const when = (iso: string) => new Intl.DateTimeFormat(LOCALE[lang], { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
  const act = async (fn: () => Promise<unknown>, done: string) => { setErr(''); setMsg(''); try { await fn(); setMsg(done); q.reload(); } catch (e) { setErr(friendly(e)); } };
  return <div className="rkl rkl-home">
    <header className="rkl-top">{d.org.logo_url ? <img src={d.org.logo_url} alt={d.org.name} /> : <b>{d.org.name}</b>}<div className="rkl-top-right"><LangSwitch lang={lang} onChange={pickLang} />{d.org.whatsapp && <a className="rkl-btn sm wa" href={d.org.whatsapp} target="_blank" rel="noreferrer noopener">{t('💬 Message us')}</a>}</div></header>
    <div className="rkl-wrap" style={{ paddingBottom: 40 }}>
      <h1 className="rkl-h1">{t('Hi {name} 👋', { name: d.parent.first_name })}</h1>
      {!d.children.length ? <div className="rkl-card">{t('No children are linked to this page. Please message the centre.')}</div> : <>
        {d.children.length > 1 && <div className="rkl-tabs">{d.children.map((c: any, i: number) => <button key={c.id} className={i === tab ? 'on' : ''} onClick={() => { setTab(i); setMsg(''); setErr(''); }}>{c.first_name}</button>)}</div>}
        {msg && <div className="rkl-ok" role="status" style={{ marginBottom: 12 }}>{msg}</div>}
        {err && <div className="rkl-err" role="alert" style={{ marginBottom: 12 }}>{err}</div>}
        <div className="rkl-grid rkl-home-grid">
          <section className="rkl-card"><h3>{t('📅 Coming up')}</h3>
            {!k.next_classes.length ? <p className="rkl-muted">{t('No classes scheduled yet.')}</p> : <ul className="rkl-list">{k.next_classes.map((c: any, i: number) => <li key={i}><b>{when(c.starts_at)}</b><span>{c.title}{c.makeup ? ` · 🔁 ${t('make-up')}` : ''}</span>
              {c.join_url && <a href={c.join_url} target="_blank" rel="noreferrer noopener">{t('Join online')}</a>}
              {c.makeup && <button className="rkl-link" onClick={() => { if (confirm(t('Cancel this make-up class?'))) void act(() => api.del(`${base}/makeup/${c.makeup_id}`), t('Make-up cancelled.')); }}>{t('Cancel')}</button>}</li>)}</ul>}
          </section>
          <section className="rkl-card"><h3>{t('✅ Attendance')}</h3>
            <p className="rkl-big">{k.attendance.total ? t('{a} of {b}', { a: k.attendance.present, b: k.attendance.total }) : '—'}<small> {t('classes in the last 30 days')}</small></p>
            <ul className="rkl-list">{k.attendance.recent.map((a: any, i: number) => <li key={i}><span>{ST[a.status]?.[0]} {when(a.starts_at)}</span><span className="rkl-muted">{t(ST[a.status]?.[1] ?? a.status)}</span></li>)}</ul>
          </section>
          {k.class_log?.length > 0 && <section className="rkl-card"><h3>{t('📘 What was taught')}</h3>
            <ul className="rkl-list rkl-classlog">{k.class_log.map((c: any) => <li key={c.session_id}><div><b>{when(c.starts_at)}</b>{c.was_there === false && <span className="rkl-bad"> · {t('missed')}</span>}
              {c.topics.length > 0 && <div>{c.topics.join(' · ')}</div>}{c.summary && <div className="rkl-muted">{c.summary}</div>}</div>
              {c.has_photo && <a href={`${base}/class-photo/${c.session_id}`} target="_blank" rel="noreferrer noopener"><img src={`${base}/class-photo/${c.session_id}`} alt={t('From the class')} loading="lazy" /></a>}</li>)}</ul>
          </section>}
          <section className="rkl-card"><h3>{t('💰 Fees')}</h3>
            {!k.fees.total ? <p>{t('✅ Nothing due right now.')}</p> : <>
              <p className="rkl-big">{rupee(k.fees.total)}<small> {t('due')}{k.fees.overdue ? ` · ${rupee(k.fees.overdue)} ${t('overdue')}` : ''}</small></p>
              <ul className="rkl-list">{k.fees.items.map((f: any, i: number) => <li key={i}><span>{f.label}</span><span className={f.overdue ? 'rkl-bad' : 'rkl-muted'}>{rupee(f.amount)} · {new Date(f.due_date).toLocaleDateString(LOCALE[lang], { day: 'numeric', month: 'short' })}</span></li>)}</ul>
              {d.online_payments && <button className="rkl-btn sm" onClick={() => void act(async () => { const r = await api.post(`${base}/pay`, { learner_id: k.id }); window.location.assign(r.data.url); }, t('Opening the payment page…'))}>{t('Pay online')}</button>}
              {d.online_payments && <Emi base={base} t={t} />}</>}
          </section>
          <section className="rkl-card"><h3>{t('✨ From the trainer')}</h3>
            {k.highlight ? <><p style={{ whiteSpace: 'pre-line' }}>{k.highlight.note}</p><a className="rkl-link" href={k.highlight.url}>{t('See the photo →')}</a></> : <p className="rkl-muted">{t('The weekly note will show here.')}</p>}
            <h3 style={{ marginTop: 16 }}>{t('📄 Report cards')}</h3>
            <ul className="rkl-list">{k.reports.map((r: any) => <li key={r.month}><span>{/^\d{4}-\d{2}$/.test(r.month) ? new Date(`${r.month}-01T00:00:00Z`).toLocaleDateString(LOCALE[lang], { month: 'long', year: 'numeric', timeZone: 'UTC' }) : r.label}</span><a href={`${r.url}${r.url.includes('?') ? '&' : '?'}lang=${lang}`} target="_blank" rel="noreferrer">{t('Open PDF')}</a></li>)}</ul>
          </section>
          <Challenges k={k} base={base} t={t} lang={lang} whatsapp={!!d.org.whatsapp} reload={q.reload} />
          <Meetings k={k} base={base} when={when} act={act} t={t} />
          <Makeup k={k} base={base} when={when} act={act} t={t} />
          <Leave k={k} base={base} act={act} auto={d.leave_auto_approve} t={t} lang={lang} />
          <section className="rkl-card"><h3>{t('🌟 Showcase')}</h3>
            <p>{t('Let us show {child}\'s best projects (first name only) on our', { child: k.first_name })} <a href={d.org.showcase_url} target="_blank" rel="noreferrer">{t('showcase page')}</a>{t('. You can change this any time.')}</p>
            <label className="rkl-check"><input type="checkbox" checked={k.showcase.consent} onChange={(e) => void act(() => api.put(`${base}/showcase`, { learner_id: k.id, consent: e.target.checked }), e.target.checked ? t('Thank you! Our team picks the projects to show.') : t('Removed from the showcase.'))} /> {t('Yes, {child}\'s projects may be shown', { child: k.first_name })}</label>
            {k.showcase.featured > 0 && <p className="rkl-muted">{t('{n} project(s) on the showcase now.', { n: k.showcase.featured })}</p>}
          </section>
        </div></>}
    </div>
    <footer className="rkl-foot">{t('This page is just for your family. Please do not share the link.')}</footer>
  </div>;
}

/** Phase 64: an indicative EMI figure on what is due, from the school's EMI offers (the lender shows the final terms at checkout). */
function Emi({ base, t }: { base: string; t: T }) {
  const q = useFetch(() => api.get(`${base}/emi`).then((r) => r.data as any).catch(() => null), [base]);
  if (!q.data?.available) return null;
  const best = q.data.options[q.data.options.length - 1];
  return <p className="rkl-muted" style={{ marginTop: 8 }}>{t('💳 EMI from {amt}/month', { amt: rupee(best.monthly_paise / 100) })} ({best.months} {t('months')}{best.no_cost ? `, ${t('no-cost')}` : ''}) · <small>{q.data.note}</small></p>;
}

/** Phase 64: book a parent–teacher meeting with the child's trainer, see or cancel it, and read the trainer's note afterwards. */
function Meetings({ k, base, when, act, t }: { k: any; base: string; when: (s: string) => string; act: (fn: () => Promise<unknown>, m: string) => Promise<void>; t: T }) {
  const q = useFetch(() => api.get(`${base}/ptm`).then((r) => r.data as any), [base]);
  const [note, setNote] = useState('');
  if (!q.data) return null;
  const mine = q.data.bookings.filter((b: any) => b.learner_id === k.id);
  const slots = q.data.slots.filter((s: any) => s.learner_id === k.id);
  if (!mine.length && !slots.length) return null;
  const done = async (fn: () => Promise<unknown>, m: string) => { await act(fn, m); q.reload(); };
  return <section className="rkl-card"><h3>{t('🤝 Parent–teacher meeting')}</h3>
    {mine.length > 0 && <ul className="rkl-list">{mine.map((b: any) => <li key={b.id}><div><b>{when(b.starts_at)}</b> · {b.teacher}{b.status === 'booked' && <> · {b.meeting_url ? <a href={b.meeting_url} target="_blank" rel="noreferrer noopener">{t('Join online')}</a> : b.location}</>}
      {b.progress_note && <div className="rkl-muted" style={{ whiteSpace: 'pre-line' }}>{b.progress_note}</div>}</div>
      {b.status === 'booked' && <button className="rkl-link" onClick={() => { if (confirm(t('Cancel this meeting?'))) void done(() => api.del(`${base}/ptm/${b.id}`), t('Meeting cancelled.')); }}>{t('Cancel')}</button>}</li>)}</ul>}
    {slots.length > 0 && !mine.some((b: any) => b.status === 'booked') && <>
      <p className="rkl-muted">{t('Pick a time to meet {child}\'s trainer.', { child: k.first_name })}</p>
      <input className="rkl-input" maxLength={500} placeholder={t('Anything you want to discuss? (optional)')} value={note} onChange={(e) => setNote(e.target.value)} style={{ marginBottom: 8, width: '100%' }} />
      <div className="rkl-opts">{slots.slice(0, 12).map((s: any) => <button key={s.id} className="rkl-opt" onClick={() => void done(() => api.post(`${base}/ptm`, { slot_id: s.id, learner_id: k.id, note: note || null }), t('Meeting booked. We will remind you the day before.'))}>{when(s.starts_at)} · {s.teacher}{s.mode === 'online' ? ` · ${t('online')}` : ''}</button>)}</div></>}
  </section>;
}

/** Phase 48: the build-at-home challenge; the child's photo or video goes straight to the trainer. */
function Challenges({ k, base, t, lang, whatsapp, reload }: { k: any; base: string; t: T; lang: Lang; whatsapp: boolean; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null); const [note, setNote] = useState<{ id: string; ok: boolean; text: string } | null>(null);
  if (!k.challenges?.length) return null;
  const send = async (c: any, file: File | undefined) => {
    if (!file) return; setBusy(c.id); setNote(null);
    try { await api.sendFile(`${base}/challenge/${c.id}?learner_id=${k.id}`, file); setNote({ id: c.id, ok: true, text: t('Sent! The trainer will look at it soon.') }); reload(); }
    catch (e) { setNote({ id: c.id, ok: false, text: friendly(e) }); } finally { setBusy(null); }
  };
  return <section className="rkl-card"><h3>{t('🛠️ Build-at-home challenge')}</h3>
    {k.challenges.map((c: any) => <div key={c.id} className="rkl-challenge">
      <h4>{c.title}</h4><p style={{ whiteSpace: 'pre-line' }}>{c.brief}</p>
      <p className="rkl-muted">{t('Do it by {date} · +{xp} XP', { date: dmy(c.due_date, lang), xp: c.xp })}</p>
      {c.entry?.status === 'approved' ? <p><b>{t('⭐ Approved!')}</b></p> : <>
        {c.entry?.status === 'pending' && <p className="rkl-muted">{t('⏳ With the trainer')}</p>}
        {c.entry?.status === 'returned' && <p className="rkl-bad">{t('Not yet: {note}', { note: c.entry.note ?? '' })}</p>}
        <label className="rkl-btn sm rkl-upload">{busy === c.id ? t('Uploading…') : c.entry ? t('📷 Send a new one') : t('📷 Send a photo or short video')}
          <input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/3gpp,video/webm" disabled={!!busy} onChange={(e) => { void send(c, e.target.files?.[0]); e.target.value = ''; }} /></label>
        {whatsapp && <p className="rkl-muted" style={{ fontSize: 13 }}>{t('You can also send it to us on WhatsApp.')}</p>}
      </>}
      {note && note.id === c.id && <div className={note.ok ? 'rkl-ok' : 'rkl-err'} role={note.ok ? 'status' : 'alert'} style={{ marginTop: 8 }}>{note.text}</div>}
    </div>)}
  </section>;
}

function Makeup({ k, base, when, act, t }: { k: any; base: string; when: (s: string) => string; act: (fn: () => Promise<unknown>, m: string) => Promise<void>; t: T }) {
  const [missed, setMissed] = useState<string | null>(null); const [opts, setOpts] = useState<any[] | null>(null);
  useEffect(() => { setMissed(null); setOpts(null); }, [k.id]);
  const pick = async (id: string) => { setMissed(id); setOpts(null); try { setOpts((await api.get(`${base}/makeup/${k.id}/${id}`)).data); } catch { setOpts([]); } };
  if (!k.makeup.enabled) return null;
  return <section className="rkl-card"><h3>{t('🔁 Make-up classes')}</h3>
    {!k.makeup.missed.length ? <p className="rkl-muted">{t('No missed classes to make up in the last weeks.')}</p> : <>
      <p className="rkl-muted">{t('{n} make-up(s) left this month. Pick a missed class, then a time in another batch.', { n: k.makeup.left_this_month })}</p>
      <ul className="rkl-list">{k.makeup.missed.map((m: any) => <li key={m.session_id}><span>{when(m.starts_at)} · {m.status === 'excused' ? t('on leave') : t('missed')}</span>
        <button className="rkl-link" disabled={!k.makeup.left_this_month} onClick={() => void pick(m.session_id)}>{missed === m.session_id ? t('Choosing…') : t('Make it up')}</button></li>)}</ul>
      {missed && (opts === null ? <p className="rkl-muted">{t('Finding open seats…')}</p> : !opts.length ? <p className="rkl-muted">{t('No open seats in the next 3 weeks. Please message the centre.')}</p>
        : <div className="rkl-opts">{opts.map((o) => <button key={o.id} className="rkl-opt" onClick={() => void act(() => api.post(`${base}/makeup`, { learner_id: k.id, missed_session_id: missed, session_id: o.id }), t('Booked: {when} with {batch}.', { when: when(o.starts_at), batch: o.batch }))}>
          <b>{when(o.starts_at)}</b><span>{o.batch}{o.online ? ` · ${t('online')}` : ''}{o.seats_left !== null ? ` · ${t('{n} seat(s)', { n: o.seats_left })}` : ''}</span></button>)}</div>)}
    </>}
  </section>;
}

function Leave({ k, base, act, auto, t, lang }: { k: any; base: string; act: (fn: () => Promise<unknown>, m: string) => Promise<void>; auto: boolean; t: T; lang: Lang }) {
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ from_date: today, to_date: today, reason: '' });
  return <section className="rkl-card"><h3>{t('🗓️ Leave')}</h3>
    <form className="rkl-form" style={{ maxWidth: 'none' }} onSubmit={(e) => { e.preventDefault(); void act(() => api.post(`${base}/leave`, { learner_id: k.id, ...f, reason: f.reason || null }), auto ? t('Leave noted. The classes are marked as leave.') : t('Leave request sent. You will see the answer here.')); }}>
      <div className="row"><label>{t('From')}<input type="date" value={f.from_date} onChange={(e) => setF({ ...f, from_date: e.target.value, to_date: e.target.value > f.to_date ? e.target.value : f.to_date })} /></label>
        <label>{t('To')}<input type="date" value={f.to_date} min={f.from_date} onChange={(e) => setF({ ...f, to_date: e.target.value })} /></label></div>
      <input placeholder={t('Reason (optional)')} value={f.reason} maxLength={300} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      <button className="rkl-btn sm">{t('Ask for leave')}</button>
    </form>
    {k.leaves.length > 0 && <ul className="rkl-list" style={{ marginTop: 10 }}>{k.leaves.map((l: any) => <li key={l.id}><span>{dmy(l.from_date, lang)}{String(l.to_date) !== String(l.from_date) ? ` → ${dmy(l.to_date, lang)}` : ''}</span>
      <span className="rkl-muted">{t(LEAVE[l.status] ?? l.status)}{l.status === 'pending' && <> · <button className="rkl-link" onClick={() => void act(() => api.del(`${base}/leave/${l.id}`), t('Leave withdrawn.'))}>{t('Withdraw')}</button></>}</span></li>)}</ul>}
  </section>;
}

/** Phase 35: the school's public showcase of featured projects. */
export function ShowcasePage() {
  const { org = '' } = useParams();
  const q = useFetch(() => api.get(`/api/public/showcase/${encodeURIComponent(org)}`).then((r) => r.data as any), [org]);
  useEffect(() => { if (q.data) document.title = `${q.data.org.name} · Showcase`; }, [q.data]);
  if (q.error) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}><h1>Showcase not found</h1></div>;
  if (!q.data) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}>Loading…</div>;
  const d = q.data;
  return <div className="rkl">
    <header className="rkl-top">{d.org.logo_url ? <img src={d.org.logo_url} alt={d.org.name} /> : <b>{d.org.name}</b>}<a className="rkl-btn sm" href={d.org.book_url}>Book a workshop</a></header>
    <section className="rkl-hero"><div className="rkl-wrap" style={{ gridTemplateColumns: '1fr' }}><div><h1>What our young makers built 🤖</h1><p>Robots, games and inventions by the children of {d.org.name}.</p></div></div></section>
    <section className="rkl-sec"><div className="rkl-wrap">
      {!d.items.length ? <div className="rkl-empty"><img src={KIKO} alt="" style={{ width: 120 }} /><p>New projects are coming soon.</p></div>
        : <div className="rkl-grid rkl-proj-grid">{d.items.map((i: any) => <article key={i.id} className="rkl-card rkl-project">
          {i.youtube_id ? <div className="rkl-video"><iframe src={`https://www.youtube-nocookie.com/embed/${i.youtube_id}`} title={i.title} allowFullScreen loading="lazy" /></div>
            : i.photo_url ? <img src={i.photo_url} alt={i.title} loading="lazy" /> : null}
          <h3>{i.title}</h3><p className="rkl-muted">by {i.child}{i.batch ? ` · ${i.batch}` : ''}</p>{i.description && <p>{i.description}</p>}</article>)}</div>}
    </div></section>
    <footer className="rkl-foot">© {d.org.name}</footer>
  </div>;
}
