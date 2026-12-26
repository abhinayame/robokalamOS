import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ApiError, api, friendly } from '../api';
import { useFetch } from '../components/ui';
import { LangSwitch } from '../components/LangSwitch';
import { useFamilyLang } from '../i18n';
import '../landing.css';

/**
 * Phase 48: the online admission form. The parent fills it in on a phone, reads the school's terms and signs by typing their name.
 * The school keeps the server time of acceptance, the exact terms version (and its fingerprint), and the parent gets a PDF copy.
 */
const GRADES = Array.from({ length: 13 }, (_, g) => g);

export default function AdmissionForm() {
  const { slug = '' } = useParams(); const base = `/api/public/admission/${encodeURIComponent(slug)}`;
  const q = useFetch(() => api.get(base).then((r) => r.data as any), [slug]);
  const { lang, setLang, t } = useFamilyLang(null);
  const [f, setF] = useState({ child_name: '', date_of_birth: '', grade: '', school: '', parent_name: '', mobile: '', email: '', address: '', course_id: '', notes: '', signed_name: '', website: '', photo_consent: '' });
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState<any>(null);
  useEffect(() => { document.title = q.data ? `${q.data.org.name} · ${t('Admission form')}` : t('Admission form'); }, [q.data, t]);
  if (q.error) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}><h1>{t('Admissions are not open online right now.')}</h1><p>{t('Please contact the centre.')}</p></div>;
  if (!q.data) return <div className="rkl" style={{ padding: 40, textAlign: 'center' }}>{t('Loading…')}</div>;
  const d = q.data;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const ready = f.child_name.trim().length >= 2 && !!f.date_of_birth && f.parent_name.trim().length >= 2 && f.mobile.replace(/\D/g, '').length >= 10 && accept && f.signed_name.trim().length >= 2;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); if (!ready || busy) return; setBusy(true); setErr('');
    try {
      const r = await api.post(base, {
        child_name: f.child_name, date_of_birth: f.date_of_birth, grade: f.grade === '' ? null : Number(f.grade), school: f.school || null,
        parent_name: f.parent_name, mobile: f.mobile, email: f.email || null, address: f.address || null, course_id: f.course_id || null, notes: f.notes || null,
        terms_version: d.terms.version, accept_terms: true, signed_name: f.signed_name, photo_consent: f.photo_consent || null, lang, website: f.website,
      });
      setDone(r.data); window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (x) {
      setErr(friendly(x));
      // the school changed its terms while the parent was filling in: show the new ones and ask again
      if (x instanceof ApiError && x.code === 'TERMS_CHANGED') { setAccept(false); q.reload(); }
    } finally { setBusy(false); }
  };
  const head = <header className="rkl-top">{d.org.logo_url ? <img src={d.org.logo_url} alt={d.org.name} /> : <b>{d.org.name}</b>}<div className="rkl-top-right"><LangSwitch lang={lang} onChange={setLang} /></div></header>;

  if (done) return <div className="rkl rkl-home">{head}
    <div className="rkl-wrap" style={{ paddingBottom: 40 }}>
      <div className="rkl-ok" role="status" style={{ marginTop: 24 }}>
        <h1 className="rkl-h1">{t('Form received! 🎉')}</h1>
        <p>{t('Your form number is {no}. Our team will call you about the next steps.', { no: done.form_no })}</p>
        <p className="rkl-muted">{done.copy_sent === 'whatsapp' ? t('A copy has been sent to your WhatsApp.') : done.copy_sent === 'email' ? t('A copy has been sent to your e-mail.') : t('Please download and keep your copy.')}</p>
        {done.pdf_url && <a className="rkl-btn" href={done.pdf_url} target="_blank" rel="noreferrer">{t('Download your copy (PDF)')}</a>}
      </div>
    </div>
  </div>;

  return <div className="rkl rkl-home">{head}
    <div className="rkl-wrap" style={{ paddingBottom: 40 }}>
      <h1 className="rkl-h1">{t('Admission form')}</h1>
      <p className="rkl-muted">{t('Fill this in for your child. It takes about 3 minutes.')}</p>
      <form className="rkl-form rkl-admit" onSubmit={submit} noValidate>
        <h3>{t('Child')}</h3>
        <label>{t('Child\'s full name')}<input value={f.child_name} onChange={set('child_name')} maxLength={80} autoComplete="off" required /></label>
        <div className="row">
          <label>{t('Date of birth')}<input type="date" value={f.date_of_birth} onChange={set('date_of_birth')} max={new Date().toISOString().slice(0, 10)} required /></label>
          <label>{t('Class / grade')}<select value={f.grade} onChange={set('grade')}><option value="">{t('Choose')}</option>{GRADES.map((g) => <option key={g} value={g}>{g === 0 ? t('KG') : t('Grade {n}', { n: g })}</option>)}</select></label>
        </div>
        <label>{t('School')} <small>{t('(optional)')}</small><input value={f.school} onChange={set('school')} maxLength={120} /></label>
        <h3>{t('Parent / guardian')}</h3>
        <label>{t('Parent / guardian name')}<input value={f.parent_name} onChange={set('parent_name')} maxLength={80} autoComplete="name" required /></label>
        <div className="row">
          <label>{t('Mobile (WhatsApp)')}<input type="tel" inputMode="tel" value={f.mobile} onChange={set('mobile')} autoComplete="tel" placeholder={t('10 digit mobile')} required /></label>
          <label>{t('E-mail (optional)')}<input type="email" value={f.email} onChange={set('email')} autoComplete="email" /></label>
        </div>
        <label>{t('Address')} <small>{t('(optional)')}</small><textarea rows={2} value={f.address} onChange={set('address')} maxLength={400} autoComplete="street-address" /></label>
        {d.courses?.length > 0 && <label>{t('Course')}<select value={f.course_id} onChange={set('course_id')}><option value="">{t('Not sure yet')}</option>{d.courses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
        <label>{t('Anything we should know?')} <small>{t('(optional)')}</small><textarea rows={2} value={f.notes} onChange={set('notes')} maxLength={500} /></label>
        <div aria-hidden style={{ position: 'absolute', left: -9999, width: 1, height: 1, overflow: 'hidden' }}><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} /></label></div>

        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 6 }}><legend style={{ fontWeight: 600, marginBottom: 4 }}>{t('Photos of your child')} <small>{t('(optional)')}</small></legend>
          <label className="c"><input type="radio" name="photo_consent" checked={f.photo_consent === 'yes'} onChange={() => setF({ ...f, photo_consent: 'yes' })} /> <span>{t('Yes, the centre may share class and project photos that show my child.')}</span></label>
          <label className="c"><input type="radio" name="photo_consent" checked={f.photo_consent === 'no'} onChange={() => setF({ ...f, photo_consent: 'no' })} /> <span>{t('No photos of my child, please.')}</span></label></fieldset>
        <h3>{t('Terms and conditions (version {v})', { v: d.terms.version })}</h3>
        <p className="rkl-muted" style={{ margin: 0 }}>{t('Please read these before you accept.')}</p>
        {/* the school writes its terms in its own words; they are shown exactly as written, in whatever language they are written in */}
        <div className="rkl-terms" tabIndex={0} aria-label={t('Terms and conditions (version {v})', { v: d.terms.version })}>{d.terms.body}</div>
        <label className="c"><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /> <span>{t('I have read the terms above and I accept them.')}</span></label>
        <label>{t('Type your full name to sign')}<input value={f.signed_name} onChange={set('signed_name')} maxLength={120} autoComplete="name" /></label>
        <p className="rkl-muted" style={{ margin: 0 }}>{t('It must match the parent / guardian name above.')} {t('We keep the time you submit, this exact version of the terms, and a copy for you.')}</p>
        {err && <div className="rkl-err" role="alert">{err}</div>}
        <button className="rkl-btn" disabled={busy || !ready}>{busy ? t('Submitting…') : t('Submit the form')}</button>
      </form>
    </div>
    <footer className="rkl-foot">© {d.org.name}</footer>
  </div>;
}
