import { useState } from 'react';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Field, PageHead, useAction, useFetch } from '../components/ui';

/**
 * Phase 55: two-step sign-in with an authenticator app (Google Authenticator, Microsoft Authenticator, Authy …).
 * - MfaStep: the second step of the normal sign-in (a code, or setting it up when the organization requires it).
 * - TwoStepCard: turn it on or off from My account; new recovery codes.
 * - SecuritySettings: the organization requires it for admins, owners, branch admins and accountants; reset a colleague's.
 */
export type MfaState = { mfa_required?: boolean; mfa_setup_required?: boolean; mfa_token: string };

function RecoveryCodes({ codes }: { codes: string[] }) {
  return <div className="stack-s">
    <div className="badge warn" style={{ whiteSpace: 'normal', padding: '8px 12px' }}>Save these recovery codes somewhere safe (not on the same phone). Each works once if you lose your phone. They are shown only now.</div>
    <pre className="mono" style={{ margin: 0, padding: 12, background: 'var(--surface-2, #f4f6fa)', borderRadius: 8, columns: 2 }}>{codes.join('\n')}</pre>
    <div className="row gap-s"><button type="button" className="btn sm" onClick={() => navigator.clipboard?.writeText(codes.join('\n'))}>Copy codes</button></div>
  </div>;
}
function SetupQr({ qr, secret }: { qr: string; secret: string }) {
  return <div className="stack-s">
    <p className="small" style={{ margin: 0 }}>1. Open your authenticator app and add an account by scanning this code:</p>
    {/* the SVG is made on our server by the qrcode library from the setup link only */}
    <div style={{ width: 200, height: 200, background: '#fff', padding: 4, borderRadius: 8 }} dangerouslySetInnerHTML={{ __html: qr }} aria-label="QR code for the authenticator app" role="img" />
    <p className="muted small" style={{ margin: 0 }}>Can't scan? Type this key instead: <span className="mono">{secret}</span></p>
    <p className="small" style={{ margin: 0 }}>2. Type the 6-digit code the app shows.</p>
  </div>;
}

/** Shown on the sign-in card after a correct password when the second step is needed. */
export function MfaStep({ state, onDone, onBack }: { state: MfaState; onDone: () => Promise<void>; onBack: () => void }) {
  const [code, setCode] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<{ qr_svg: string; secret: string } | null>(null); const [codes, setCodes] = useState<string[] | null>(null);
  const [useRecovery, setUseRecovery] = useState(false);
  const startSetup = async () => { setBusy(true); setErr(''); try { setSetup((await api.post('/api/auth/mfa/setup/start', { mfa_token: state.mfa_token })).data); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const submit = async () => {
    setBusy(true); setErr('');
    try {
      if (state.mfa_setup_required) { const r = await api.post('/api/auth/mfa/setup/finish', { mfa_token: state.mfa_token, code }); setCodes(r.data.recovery_codes); }
      else { await api.post('/api/auth/mfa/verify', { mfa_token: state.mfa_token, code }); await onDone(); }
    } catch (e) { setErr(friendly(e)); } finally { setBusy(false); }
  };
  if (codes) return <div className="stack" style={{ gap: 12 }}>
    <div className="badge ok" style={{ whiteSpace: 'normal', padding: '8px 12px' }}>Two-step sign-in is on.</div>
    <RecoveryCodes codes={codes} />
    <button type="button" className="btn primary" onClick={() => void onDone()} style={{ justifyContent: 'center' }}>I saved them, continue</button>
  </div>;
  return <div className="stack" style={{ gap: 12 }}>
    {err && <div className="badge bad" role="alert" style={{ whiteSpace: 'normal', padding: '8px 12px' }}>{err}</div>}
    {state.mfa_setup_required ? (setup ? <SetupQr qr={setup.qr_svg} secret={setup.secret} /> : <>
      <p className="small" style={{ margin: 0 }}>Your organization asks staff in your role to use <b>two-step sign-in</b>: after your password, a 6-digit code from an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or Authy).</p>
      <button type="button" className="btn primary" disabled={busy} onClick={() => void startSetup()} style={{ justifyContent: 'center' }}>{busy ? 'One moment…' : 'Set it up now'}</button>
    </>) : <p className="small" style={{ margin: 0 }}>{useRecovery ? 'Type one of your recovery codes (like abcde-fghij).' : 'Open your authenticator app and type the 6-digit code for this account.'}</p>}
    {(!state.mfa_setup_required || setup) && <>
      <Field label={useRecovery ? 'Recovery code' : '6-digit code'}>
        <input className="input mono otp-input" inputMode={useRecovery ? 'text' : 'numeric'} autoComplete="one-time-code" maxLength={useRecovery ? 11 : 6} value={code}
          onChange={(e) => setCode(useRecovery ? e.target.value.trim().toLowerCase() : e.target.value.replace(/\D/g, ''))} autoFocus onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!busy) void submit(); } }} />
      </Field>
      <button type="button" className="btn primary" disabled={busy || (useRecovery ? code.length < 10 : code.length !== 6)} onClick={() => void submit()} style={{ justifyContent: 'center' }}>{busy ? 'Checking…' : state.mfa_setup_required ? 'Turn on and sign in' : 'Sign in'}</button>
      {!state.mfa_setup_required && <button type="button" className="btn ghost sm" onClick={() => { setUseRecovery(!useRecovery); setCode(''); setErr(''); }}>{useRecovery ? 'Use the app code instead' : 'Lost your phone? Use a recovery code'}</button>}
    </>}
    <button type="button" className="btn ghost sm" onClick={onBack}>← Back</button>
  </div>;
}

/** My account → Two-step sign-in. */
export function TwoStepCard() {
  const q = useFetch(() => api.get('/api/auth/mfa/status').then((r) => r.data), []);
  const { busy, run } = useAction();
  const [setup, setSetup] = useState<{ qr_svg: string; secret: string } | null>(null);
  const [code, setCode] = useState(''); const [pw, setPw] = useState(''); const [codes, setCodes] = useState<string[] | null>(null); const [off, setOff] = useState(false);
  return <div className="card card-pad stack" style={{ marginTop: 16 }}>
    <h2 style={{ margin: 0 }}>Two-step sign-in</h2>
    <Async q={q}>{(s: any) => <>
      <p className="muted" style={{ margin: 0 }}>After your password, a 6-digit code from an authenticator app on your phone. Someone who learns your password still cannot sign in.</p>
      <div className="row gap-s wrap">{s.enabled ? <Badge tone="ok">On since {new Date(s.enabled_at).toLocaleDateString()}</Badge> : <Badge tone="warn">Off</Badge>}
        {s.required_by_org && <Badge tone="info">Required by your organization</Badge>}
        {s.enabled && <span className="muted small">{s.recovery_codes_left} recovery codes left</span>}</div>
      {codes && <RecoveryCodes codes={codes} />}
      {!s.enabled && !setup && <div><button className="btn primary" disabled={busy} onClick={() => run(async () => setSetup((await api.post('/api/auth/mfa/enable/start')).data))}>Turn on</button></div>}
      {!s.enabled && setup && <div className="stack-s">
        <SetupQr qr={setup.qr_svg} secret={setup.secret} />
        <div className="row gap-s"><input className="input mono" style={{ maxWidth: 140 }} inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} aria-label="6-digit code" />
          <button className="btn primary" disabled={busy || code.length !== 6} onClick={() => run(async () => { const r = await api.post('/api/auth/mfa/enable/finish', { code }); setCodes(r.data.recovery_codes); setSetup(null); setCode(''); q.reload(); }, 'Two-step sign-in is on')}>Check and turn on</button>
          <button className="btn ghost" onClick={() => { setSetup(null); setCode(''); }}>Cancel</button></div>
      </div>}
      {s.enabled && <div className="stack-s">
        <div className="row gap-s wrap"><input className="input mono" style={{ maxWidth: 160 }} placeholder="Code from the app" maxLength={11} value={code} onChange={(e) => setCode(e.target.value.trim())} aria-label="Current code" />
          <button className="btn" disabled={busy || code.length !== 6} onClick={() => run(async () => { const r = await api.post('/api/auth/mfa/recovery-codes', { code }); setCodes(r.data.recovery_codes); setCode(''); q.reload(); }, 'New recovery codes made; the old ones no longer work')}>New recovery codes</button>
          {!s.required_by_org && <button className="btn ghost" onClick={() => setOff(!off)}>Turn off…</button>}</div>
        {off && <div className="row gap-s wrap"><input className="input" type="password" autoComplete="current-password" placeholder="Your password" value={pw} onChange={(e) => setPw(e.target.value)} aria-label="Password" />
          <button className="btn" disabled={busy || !pw || code.length < 6} onClick={() => run(async () => { await api.post('/api/auth/mfa/disable', { password: pw, code }); setPw(''); setCode(''); setOff(false); setCodes(null); q.reload(); }, 'Two-step sign-in is off')}>Turn off two-step sign-in</button></div>}
      </div>}
    </>}</Async>
  </div>;
}

/** Settings → Sign-in security (org:manage). */
export function SecuritySettings() {
  const q = useFetch(() => api.get('/api/security/two-step').then((r) => r.data), []);
  const { busy, run } = useAction();
  const { me } = useAuth();
  return <>
    <PageHead title="Sign-in security" sub="Two-step sign-in for the people who handle money and children's data." />
    <Async q={q}>{(d: any) => <div className="stack">
      <div className="card card-pad stack">
        <label className="row gap-s" style={{ alignItems: 'flex-start' }}>
          <input type="checkbox" checked={d.required} disabled={busy} onChange={(e) => run(async () => { await api.put('/api/security/two-step', { required: e.target.checked }); q.reload(); }, e.target.checked ? 'Required from their next sign-in' : 'No longer required')} />
          <span><b>Require two-step sign-in for admins, owners, branch admins and accountants</b><br /><span className="muted small">They set it up at their next sign-in (an authenticator app on their phone). Trainers, parents and students are not affected. Turn it on for your own account first, on My account.</span></span>
        </label>
      </div>
      <div className="card"><table className="t"><thead><tr><th>Staff</th><th>E-mail</th><th>Two-step sign-in</th><th /></tr></thead><tbody>
        {d.staff.map((s: any) => <tr key={s.id}><td>{s.full_name}</td><td className="muted">{s.email}</td><td>{s.enabled ? <Badge tone="ok">On</Badge> : <Badge tone={d.required ? 'warn' : ''}>{d.required ? 'At next sign-in' : 'Off'}</Badge>}</td>
          <td style={{ textAlign: 'right' }}>{s.enabled && s.id !== me?.id && <button className="btn sm" disabled={busy} onClick={() => { if (confirm(`Reset ${s.full_name}'s two-step sign-in? Use this when they lost their phone and their recovery codes. ${d.required ? 'They set it up again at their next sign-in.' : 'It stays off until they turn it on again.'}`)) run(async () => { await api.post(`/api/security/two-step/users/${s.id}/reset`); q.reload(); }, 'Reset'); }}>Reset</button>}</td></tr>)}
        {!d.staff.length && <tr><td colSpan={4} className="muted">No staff in these roles yet.</td></tr>}
      </tbody></table></div>
    </div>}</Async>
  </>;
}
