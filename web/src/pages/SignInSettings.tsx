import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Field, PageHead, useAction, useFetch } from '../components/ui';

/**
 * Phase 45: parent sign-in with a WhatsApp code, and how soon an unfinished demo booking gets its one reminder. The code goes out as an
 * approved AUTHENTICATION template; staff accounts always keep e-mail and password.
 */
export default function SignInSettings() {
  const { canAny } = useAuth();
  const q = useFetch(() => api.get('/api/organizations/current/sign-in').then((r) => r.data), []);
  const tpl = useFetch(() => canAny('engage:read') ? api.get('/api/engage/templates').then((r) => (r.data as any[]).filter((t) => t.category === 'AUTHENTICATION')) : Promise.resolve([] as any[]), []);
  const [f, setF] = useState<any>(null);
  useEffect(() => { if (q.data) setF({ ...q.data, wa_otp_template: q.data.wa_otp_template ?? '', wa_otp_language: q.data.wa_otp_language ?? 'en', wa_login_enabled: !!q.data.wa_login_enabled }); }, [q.data]);
  const { busy, run } = useAction();
  const approved = (tpl.data ?? []).filter((t: any) => t.status === 'active');
  const chosen = (tpl.data ?? []).find((t: any) => (t.meta_name ?? t.name) === f?.wa_otp_template);
  const save = () => run(async () => { await api.put('/api/organizations/current/sign-in', { wa_login_enabled: f.wa_login_enabled, wa_otp_template: f.wa_otp_template || null, wa_otp_language: f.wa_otp_language, demo_nudge_minutes: Number(f.demo_nudge_minutes) }); q.reload(); }, 'Saved.');
  return <>
    <PageHead title="WhatsApp sign-in & booking reminder" sub="Let parents sign in with a code on WhatsApp, and choose when an unfinished demo booking gets its reminder." />
    <Async q={q}>{() => !f ? null : <div className="stack" style={{ maxWidth: 760 }}>
      <div className="card">
        <div className="card-head"><h2>Sign in with WhatsApp</h2>{q.data.wa_login_enabled ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}</div>
        <div className="card-pad stack" style={{ gap: 12 }}>
          <p className="muted small" style={{ margin: 0 }}>Parents and learners type their WhatsApp number and get a 6-digit code that works for 10 minutes. Staff accounts always sign in with e-mail and password. Each code is sent as a Meta sign-in (AUTHENTICATION) template, charged at Meta's authentication rate.</p>
          <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={f.wa_login_enabled} onChange={(e) => setF({ ...f, wa_login_enabled: e.target.checked })} /> <b>Show “Sign in with a WhatsApp code” on the login page</b></label>
          <div className="row wrap" style={{ gap: 10 }}>
            <Field label="Sign-in code template">{approved.length
              ? <select className="input" value={f.wa_otp_template} onChange={(e) => { const t = approved.find((x: any) => (x.meta_name ?? x.name) === e.target.value); setF({ ...f, wa_otp_template: e.target.value, wa_otp_language: t?.language ?? f.wa_otp_language }); }}>
                  <option value="">— Choose —</option>{approved.map((t: any) => <option key={t.id} value={t.meta_name ?? t.name}>{t.name} ({t.language})</option>)}
                  {f.wa_otp_template && !chosen && <option value={f.wa_otp_template}>{f.wa_otp_template}</option>}</select>
              : <input className="input mono" value={f.wa_otp_template} onChange={(e) => setF({ ...f, wa_otp_template: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} placeholder="parent_login_code" />}</Field>
            <Field label="Language code"><input className="input mono" style={{ width: 110 }} value={f.wa_otp_language} onChange={(e) => setF({ ...f, wa_otp_language: e.target.value })} /></Field>
          </div>
          {chosen && chosen.status !== 'active' && <div className="banner warn">This template is not approved by Meta yet ({String(chosen.meta_status ?? 'inactive').toLowerCase()}). Codes cannot be sent until it is.</div>}
          {!approved.length && <p className="small" style={{ margin: 0 }}>No approved sign-in template yet. {canAny('engage:manage') ? <>Create one from the <Link to="/engage/templates">Templates</Link> gallery (Sign-in → “Sign-in code (OTP)”); it is usually approved within minutes.</> : 'Ask an admin to create one in WhatsApp Engage → Templates.'}</p>}
        </div>
      </div>
      <div className="card">
        <div className="card-head"><h2>Unfinished demo booking</h2></div>
        <div className="card-pad stack" style={{ gap: 12 }}>
          <p className="muted small" style={{ margin: 0 }}>When a parent picks a paid demo time but does not pay, they get one WhatsApp reminder with the payment link while the seat is still held. It is only sent inside WhatsApp's 24-hour reply window. Set 0 to turn it off.</p>
          <Field label="Remind after (minutes)" hint="0 to 60. The seat hold itself is set in Demo classes → Settings."><input className="input" style={{ width: 120 }} inputMode="numeric" value={f.demo_nudge_minutes ?? 10} onChange={(e) => setF({ ...f, demo_nudge_minutes: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field>
        </div>
      </div>
      <div><button className="btn primary" disabled={busy || (f.wa_login_enabled && !f.wa_otp_template) || Number(f.demo_nudge_minutes) > 60} onClick={() => void save()}>Save</button></div>
    </div>}</Async>
  </>;
}
