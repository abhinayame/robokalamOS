import { BrandMark, useBrand } from '../brand';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useEffect } from 'react';
import { api } from '../api';
import { friendly } from '../api';
import { useAuth } from '../auth';
import { Field } from '../components/ui';
import { MfaStep, type MfaState } from './twoStep';

export default function Login() {
  const { login, offline, reload } = useAuth();
  const { brand } = useBrand();
  const nav = useNavigate();
  const loc = useLocation() as any;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [canReset, setCanReset] = useState(false);
  const [canWa, setCanWa] = useState(false);
  const [mode, setMode] = useState<'password' | 'whatsapp'>('password');
  const [mfa, setMfa] = useState<MfaState | null>(null);
  useEffect(() => { api.get('/api/auth/capabilities').then((r) => { setCanReset(!!r.data.password_reset); setCanWa(!!r.data.whatsapp_code); }).catch(() => undefined); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === 'whatsapp') return;   // the code form has its own buttons
    setBusy(true); setError('');
    try { const step = await login(email.trim(), password); if (step) { setMfa(step); setPassword(''); return; } nav(loc.state?.from ?? '/', { replace: true }); }
    catch (err) { setError(friendly(err)); }
    finally { setBusy(false); }
  }
  return (
    <div className="login-wrap">
      <form className="card login-card stack" onSubmit={submit} noValidate>
        <div className="login-brand"><BrandMark size={brand.logo_url ? 72 : undefined} /><h1>{brand.name}</h1>{brand.tagline && <p className="muted" style={{ margin: '4px 0 0' }}>{brand.tagline}</p>}</div>
        {offline && <div className="badge warn">You’re offline</div>}
        {error && <div className="badge bad" role="alert" style={{ whiteSpace: 'normal', padding: '8px 12px' }}>{error}</div>}
        {mfa ? <MfaStep state={mfa} onDone={async () => { await reload(); nav(loc.state?.from ?? '/', { replace: true }); }} onBack={() => setMfa(null)} /> : mode === 'whatsapp' ? <WhatsAppCode onDone={async () => { await reload(); nav(loc.state?.from ?? '/', { replace: true }); }} onBack={() => setMode('password')} /> : <>
          <Field label="Email"><input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></Field>
          <Field label="Password"><input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          <button className="btn primary" disabled={busy || !email || !password} type="submit" style={{ justifyContent: 'center' }}>{busy ? 'Signing in…' : 'Sign in'}</button>
          {canWa && <><div className="login-or"><span>or</span></div>
            <button type="button" className="btn wa-login" onClick={() => { setError(''); setMode('whatsapp'); }}><span aria-hidden>🟢</span> Parents: sign in with a WhatsApp code</button></>}
        </>}
        {mode === 'password' && !mfa && <p className="muted small" style={{ margin: 0, textAlign: 'center' }}>{canReset ? <>Forgot your password? <Link to="/forgot-password">Reset it by e-mail</Link></> : 'Forgot your password? Ask your organization administrator to reset it.'}</p>}
      </form>
    </div>
  );
}

/** Phase 45: parents and learners sign in with a one-time code sent to their WhatsApp (an approved sign-in code template). */
function WhatsAppCode({ onDone, onBack }: { onDone: () => Promise<void>; onBack: () => void }) {
  const [mobile, setMobile] = useState(''); const [code, setCode] = useState(''); const [step, setStep] = useState<'mobile' | 'code'>('mobile');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [wait, setWait] = useState(0);
  useEffect(() => { if (!wait) return; const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); }, [wait]);
  const full = () => { const d = mobile.replace(/[^\d+]/g, ''); return d.startsWith('+') ? d : d.length === 10 ? `+91${d}` : `+${d}`; };
  const ask = async () => { setBusy(true); setErr(''); try { const r = await api.post('/api/auth/wa-code/request', { mobile: full() }); setMsg(r.data.message); setStep('code'); setWait(30); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const check = async () => { setBusy(true); setErr(''); try { await api.post('/api/auth/wa-code/verify', { mobile: full(), code }); await onDone(); } catch (e) { setErr(friendly(e)); setBusy(false); } };
  return <div className="stack" style={{ gap: 12 }}>
    {err && <div className="badge bad" role="alert" style={{ whiteSpace: 'normal', padding: '8px 12px' }}>{err}</div>}
    {step === 'mobile' ? <>
      <Field label="Your WhatsApp number" hint="The number you gave the academy. Indian numbers can be typed without +91."><input className="input" type="tel" inputMode="tel" autoComplete="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} autoFocus placeholder="98765 43210" /></Field>
      <button type="button" className="btn primary" disabled={busy || mobile.replace(/\D/g, '').length < 10} onClick={() => void ask()} style={{ justifyContent: 'center' }}>{busy ? 'Sending…' : 'Send me a code'}</button>
    </> : <>
      <p className="small" style={{ margin: 0 }}>{msg}</p>
      <Field label="6-digit code"><input className="input mono otp-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus /></Field>
      <button type="button" className="btn primary" disabled={busy || code.length !== 6} onClick={() => void check()} style={{ justifyContent: 'center' }}>{busy ? 'Checking…' : 'Sign in'}</button>
      <button type="button" className="btn ghost sm" disabled={busy || wait > 0} onClick={() => { setCode(''); void ask(); }}>{wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}</button>
    </>}
    <button type="button" className="btn ghost sm" onClick={onBack}>← Sign in with e-mail and password</button>
  </div>;
}
