import { useState } from 'react';
import { RestoreCheckCard } from './growthPages';
import { api } from '../api';
import { Async, Badge, Empty, Field, Modal, PageHead, Stat, Tabs, useAction, useFetch } from '../components/ui';
import { fmtDateTime, fmtMoney, fmtNum } from '../format';

/** Phase 44: the platform owner's pages — plans and every organization's subscription, and platform health. Super admin only. */
const METRICS: [string, string][] = [['staff_users', 'Team logins'], ['wa_numbers', 'WhatsApp numbers'], ['contacts', 'Contacts'], ['campaign_messages', 'Campaign messages / month'], ['ai_answers', 'AI answers / month'], ['workflows', 'Active workflows'], ['api_keys', 'API keys']];
const SUB: Record<string, [string, string]> = { trialing: ['Trial', 'info'], active: ['Active', 'ok'], past_due: ['Payment due', 'warn'], halted: ['Payment failed', 'bad'], cancelled: ['Cancelled', 'warn'], expired: ['Ended', 'bad'], legacy: ['No plan (no limits)', ''] };

export function PlatformBilling() {
  const [tab, setTab] = useState<'orgs' | 'plans' | 'settings'>('orgs');
  return <>
    <PageHead title="Plans & subscriptions" sub="What each organization pays Robokalam OS for. WhatsApp charges are billed by Meta to each organization, not here." />
    <Tabs tabs={[{ id: 'orgs' as const, label: 'Organizations' }, { id: 'plans' as const, label: 'Plans' }, { id: 'settings' as const, label: 'Invoicing & trial' }]} value={tab} onChange={setTab} />
    <div style={{ marginTop: 12 }}>{tab === 'orgs' && <Orgs />}{tab === 'plans' && <Plans />}{tab === 'settings' && <Settings />}</div>
  </>;
}

function Orgs() {
  const q = useFetch(() => api.get('/api/platform/subscriptions').then((r) => r.data as any[]), []); const [edit, setEdit] = useState<any | null>(null);
  return <div className="card"><Async q={q}>{(rows) => !rows.length ? <Empty icon="🏢" title="No organizations" /> :
    <div className="table-wrap"><table className="t"><thead><tr><th>Organization</th><th>Plan</th><th>Status</th><th>Until</th><th>Team</th><th>Contacts</th><th>Campaign msgs (month)</th><th className="right">Paid to date</th><th /></tr></thead>
      <tbody>{rows.map((r) => { const s = SUB[r.status] ?? [r.status, '']; const u = (m: string) => <>{fmtNum(r.usage[m].used)}{r.usage[m].limit != null && <span className="muted"> / {fmtNum(r.usage[m].limit)}</span>}</>;
        return <tr key={r.org_id}><td><b>{r.name}</b><div className="small muted">{r.slug}</div></td><td>{r.plan_code ?? '—'}{r.billing_cycle && <span className="small muted"> ({r.billing_cycle})</span>}</td>
          <td><Badge tone={s[1]}>{s[0]}</Badge>{r.manual && <div className="small muted">set by hand</div>}{r.has_razorpay && <div className="small muted">Razorpay</div>}</td>
          <td className="small">{r.status === 'trialing' ? fmtDateTime(r.trial_ends_at) : r.current_end ? fmtDateTime(r.current_end) : '—'}</td><td className="small">{u('staff_users')}</td><td className="small">{u('contacts')}</td><td className="small">{u('campaign_messages')}</td>
          <td className="right">{fmtMoney(r.paid_total)}</td><td className="right"><button className="btn sm" onClick={() => setEdit(r)}>Set plan</button></td></tr>; })}</tbody></table></div>}</Async>
    {edit && <SetPlan r={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); q.reload(); }} />}
  </div>;
}
function SetPlan({ r, onClose, onSaved }: { r: any; onClose: () => void; onSaved: () => void }) {
  const plans = useFetch(() => api.get('/api/platform/plans').then((x) => x.data.plans as any[]), []);
  const [f, setF] = useState({ plan_code: r.plan_code ?? 'enterprise', status: r.status === 'legacy' ? 'active' : r.status, trial_ends_at: r.trial_ends_at ? String(r.trial_ends_at).slice(0, 10) : '', current_end: r.current_end ? String(r.current_end).slice(0, 10) : '', notes: '' });
  const { run, busy } = useAction();
  return <Modal title={`Plan for ${r.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || (f.status === 'trialing' && !f.trial_ends_at)} onClick={() => void run(async () => { await api.put(`/api/platform/subscriptions/${r.org_id}`, { plan_code: f.plan_code, status: f.status, trial_ends_at: f.trial_ends_at || null, current_end: f.current_end || null, notes: f.notes || null }); onSaved(); }, 'Saved.')}>Save</button></>}>
    {r.has_razorpay && <div className="alert warn" style={{ marginBottom: 10 }}>This organization pays through Razorpay. A later Razorpay event (renewal, failure) will update the plan again.</div>}
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <Field label="Plan"><select className="input" value={f.plan_code} onChange={(e) => setF({ ...f, plan_code: e.target.value })}>{(plans.data ?? []).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</select></Field>
      <Field label="Status"><select className="input" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{Object.entries(SUB).filter(([k]) => k !== 'legacy').map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      {f.status === 'trialing' && <Field label="Trial ends"><input className="input" type="date" value={f.trial_ends_at} onChange={(e) => setF({ ...f, trial_ends_at: e.target.value })} /></Field>}
      <Field label="Paid until (optional)"><input className="input" type="date" value={f.current_end} onChange={(e) => setF({ ...f, current_end: e.target.value })} /></Field>
    </div>
    <Field label="Note (kept in the history)"><input className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="e.g. Annual agreement, paid by bank transfer" /></Field>
  </Modal>;
}

function Plans() {
  const q = useFetch(() => api.get('/api/platform/plans').then((r) => r.data), []); const [edit, setEdit] = useState<any | null>(null);
  return <Async q={q}>{(d: any) => <>
    <div className={`alert ${d.online_payment && d.webhook_configured ? 'info' : 'warn'}`} style={{ marginBottom: 12 }}>
      {d.online_payment ? 'Razorpay keys for plans are set.' : 'Online payment for plans is off: set SAAS_RAZORPAY_KEY_ID and SAAS_RAZORPAY_KEY_SECRET on the server (a Razorpay account for Robokalam\'s own income).'}{' '}
      {d.webhook_configured ? <>Webhook: <code style={{ wordBreak: 'break-all' }}>{d.webhook_url}</code> (events: subscription.*).</> : 'Set SAAS_RAZORPAY_WEBHOOK_SECRET and add the webhook in Razorpay.'}
    </div>
    <div className="card"><div className="table-wrap"><table className="t"><thead><tr><th>Plan</th><th className="right">Monthly</th><th className="right">Yearly</th><th>Razorpay plans</th>{METRICS.map(([, l]) => <th key={l} className="right small">{l}</th>)}<th /></tr></thead>
      <tbody>{d.plans.map((p: any) => <tr key={p.code} style={{ opacity: p.active ? 1 : 0.5 }}><td><b>{p.name}</b>{!p.public && <> <Badge>Hidden</Badge></>}</td><td className="right">{p.price_monthly != null ? fmtMoney(p.price_monthly) : '—'}</td><td className="right">{p.price_yearly != null ? fmtMoney(p.price_yearly) : '—'}</td>
        <td className="small"><code>{p.rzp_plan_monthly ?? '—'}</code><br /><code>{p.rzp_plan_yearly ?? '—'}</code></td>{METRICS.map(([m]) => <td key={m} className="right small">{p.limits[m] == null ? '∞' : fmtNum(p.limits[m])}</td>)}
        <td className="right"><button className="btn sm" onClick={() => setEdit(p)}>Edit</button></td></tr>)}</tbody></table></div></div>
    {edit && <PlanForm p={edit} gst={Number(d.settings.gst_percent)} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); q.reload(); }} />}
  </>}</Async>;
}
function PlanForm({ p, gst, onClose, onSaved }: { p: any; gst: number; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ ...p, price_monthly: p.price_monthly ?? '', price_yearly: p.price_yearly ?? '', rzp_plan_monthly: p.rzp_plan_monthly ?? '', rzp_plan_yearly: p.rzp_plan_yearly ?? '', limits: { ...p.limits } });
  const { run, busy } = useAction(); const num = (v: any) => (v === '' || v == null ? null : Number(v));
  const withGst = (v: any) => (v === '' || v == null ? null : Math.round(Number(v) * (1 + gst / 100) * 100) / 100);
  return <Modal wide title={`Edit ${p.name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.trim().length < 2} onClick={() => void run(async () => {
    await api.put(`/api/platform/plans/${p.code}`, { name: f.name, description: f.description || null, price_monthly: num(f.price_monthly), price_yearly: num(f.price_yearly), rzp_plan_monthly: f.rzp_plan_monthly || null, rzp_plan_yearly: f.rzp_plan_yearly || null, public: f.public, active: f.active, limits: f.limits }); onSaved(); }, 'Plan saved.')}>Save</button></>}>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: 12 }}>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Description"><input className="input" value={f.description ?? ''} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <Field label="Monthly price before GST (₹)" hint={withGst(f.price_monthly) != null ? `Razorpay plan amount: ₹${withGst(f.price_monthly)} with ${gst}% GST` : undefined}><input className="input" type="number" min={0} value={f.price_monthly} onChange={(e) => setF({ ...f, price_monthly: e.target.value })} /></Field>
      <Field label="Yearly price before GST (₹)" hint={withGst(f.price_yearly) != null ? `Razorpay plan amount: ₹${withGst(f.price_yearly)} with ${gst}% GST` : undefined}><input className="input" type="number" min={0} value={f.price_yearly} onChange={(e) => setF({ ...f, price_yearly: e.target.value })} /></Field>
      {p.code !== 'trial' && <><Field label="Razorpay plan id (monthly)"><input className="input" value={f.rzp_plan_monthly} onChange={(e) => setF({ ...f, rzp_plan_monthly: e.target.value.trim() })} placeholder="plan_…" /></Field>
        <Field label="Razorpay plan id (yearly)"><input className="input" value={f.rzp_plan_yearly} onChange={(e) => setF({ ...f, rzp_plan_yearly: e.target.value.trim() })} placeholder="plan_…" /></Field></>}
    </div>
    <b className="small">Limits (empty = no limit)</b>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: 12, marginTop: 6 }}>{METRICS.map(([m, l]) => <Field key={m} label={l}><input className="input" type="number" min={0} value={f.limits[m] ?? ''} onChange={(e) => setF({ ...f, limits: { ...f.limits, [m]: e.target.value === '' ? null : Math.max(0, Math.floor(Number(e.target.value))) } })} /></Field>)}</div>
    <div className="row" style={{ gap: 14 }}><label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.public} onChange={(e) => setF({ ...f, public: e.target.checked })} /> Shown on billing pages</label><label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Available</label></div>
    <p className="small muted">Lower limits never delete anything: an organization above a new limit just can't add more until it is under it.</p>
  </Modal>;
}

function Settings() {
  const q = useFetch(() => api.get('/api/platform/plans').then((r) => r.data.settings), []); const { run, busy } = useAction();
  return <Async q={q}>{(s: any) => <SettingsForm s={s} busy={busy} save={(b) => void run(async () => { await api.put('/api/platform/settings', b); q.reload(); }, 'Saved.')} />}</Async>;
}
function SettingsForm({ s, busy, save }: { s: any; busy: boolean; save: (b: object) => void }) {
  const [f, setF] = useState({ trial_days: s.trial_days, trial_on_create: !!s.trial_on_create, gst_percent: Number(s.gst_percent), seller_name: s.seller_name ?? '', seller_gstin: s.seller_gstin ?? '', seller_address: s.seller_address ?? '', sac_code: s.sac_code ?? '', invoice_prefix: s.invoice_prefix, alert_emails: s.alert_emails ?? '' });
  return <div className="card card-pad">
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 12 }}>
      <Field label="Trial length (days)"><input className="input" type="number" min={1} max={90} value={f.trial_days} onChange={(e) => setF({ ...f, trial_days: Number(e.target.value) })} /></Field>
      <Field label="GST %"><input className="input" type="number" min={0} max={40} step="0.01" value={f.gst_percent} onChange={(e) => setF({ ...f, gst_percent: Number(e.target.value) })} /></Field>
      <Field label="Invoice prefix"><input className="input" value={f.invoice_prefix} onChange={(e) => setF({ ...f, invoice_prefix: e.target.value.toUpperCase() })} /></Field>
      <Field label="SAC code (optional)"><input className="input" value={f.sac_code} onChange={(e) => setF({ ...f, sac_code: e.target.value.trim() })} /></Field>
      <Field label="Seller name (on invoices)"><input className="input" value={f.seller_name} onChange={(e) => setF({ ...f, seller_name: e.target.value })} /></Field>
      <Field label="Seller GSTIN"><input className="input" value={f.seller_gstin} onChange={(e) => setF({ ...f, seller_gstin: e.target.value.toUpperCase().trim() })} /></Field>
    </div>
    <Field label="Seller address"><textarea className="input" rows={2} value={f.seller_address} onChange={(e) => setF({ ...f, seller_address: e.target.value })} /></Field>
    <Field label="Alert e-mails" hint="Platform health alerts (server errors, stuck queues, stopped workers) go here. Separate with commas."><input className="input" value={f.alert_emails} onChange={(e) => setF({ ...f, alert_emails: e.target.value })} /></Field>
    <label className="row" style={{ gap: 6, margin: '4px 0 10px' }}><input type="checkbox" checked={f.trial_on_create} onChange={(e) => setF({ ...f, trial_on_create: e.target.checked })} /> New organizations start on the trial</label>
    <button className="btn primary" disabled={busy} onClick={() => save({ ...f, seller_name: f.seller_name || null, seller_gstin: f.seller_gstin || null, seller_address: f.seller_address || null, sac_code: f.sac_code || null, alert_emails: f.alert_emails || null })}>Save</button>
  </div>;
}

// ------------------------------------------------------------------ health
const RULE: Record<string, string> = { server_errors: 'Server errors', database_slow: 'Slow database', email_backlog: 'E-mail backlog', whatsapp_stuck: 'WhatsApp messages stuck', webhooks_overdue: 'Webhooks late', workflow_failures: 'Workflow failures', worker_stopped: 'Worker stopped' };
export function PlatformHealth() {
  const q = useFetch(() => api.get('/api/platform/health').then((r) => r.data), []); const { run, busy } = useAction();
  return <>
    <PageHead title="Platform health" sub="Live numbers from this server and its database. Alerts are checked every 5 minutes and e-mailed to the alert addresses." actions={<button className="btn" disabled={busy} onClick={() => void run(async () => { await api.post('/api/platform/health/check', {}); q.reload(); }, 'Checked now.')}>Check now</button>} />
    <Async q={q}>{(h: any) => <>
      {h.alerts.firing.length > 0 ? h.alerts.firing.map((a: any) => <div key={a.id} className="alert bad" style={{ marginBottom: 8 }}><b>🔴 {RULE[a.rule] ?? a.rule}</b> — {a.detail} <span className="small muted">since {fmtDateTime(a.fired_at)}</span></div>)
        : <div className="alert ok" style={{ marginBottom: 12 }}>✅ No alerts firing.{!h.alert_emails && ' Add alert e-mails in Plans & subscriptions → Invoicing & trial to be told when one starts.'}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, margin: '12px 0' }}>
        <Stat label="Requests since start" value={fmtNum(h.traffic.requests)} sub={`5xx: ${fmtNum(h.traffic.by_status['5xx'] ?? 0)}`} />
        <Stat label="Response time p95" value={h.traffic.latency_ms.p95_le != null ? `≤ ${h.traffic.latency_ms.p95_le} ms` : '—'} sub={`p50 ≤ ${h.traffic.latency_ms.p50_le ?? '—'} ms`} />
        <Stat label="Database ping" value={`${h.database_ms} ms`} />
        <Stat label="Organizations" value={fmtNum(h.organizations.total)} sub={h.organizations.by_subscription.map((s: any) => `${s.status} ${s.count}`).join(' · ') || 'none on a plan'} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))', gap: 12 }}>
        <div className="card card-pad"><b>Queues</b><table className="t" style={{ marginTop: 6 }}><tbody>{Object.entries(h.queues).map(([k, v]) => <tr key={k}><td>{k.replace(/_/g, ' ')}</td><td className="right"><b>{fmtNum(v as number)}</b></td></tr>)}</tbody></table></div>
        <div className="card card-pad"><b>Background workers</b>{!h.heartbeats.length ? <p className="small muted">No worker has reported yet.</p> :
          <table className="t" style={{ marginTop: 6 }}><tbody>{h.heartbeats.map((x: any) => <tr key={x.name}><td>{x.name}</td><td className="small">{fmtDateTime(x.beat_at)}</td><td className="right"><Badge tone={x.age_s > 900 ? 'bad' : 'ok'}>{x.age_s < 120 ? 'just now' : `${Math.round(x.age_s / 60)} min ago`}</Badge></td></tr>)}</tbody></table>}</div>
        <div className="card card-pad"><b>Slowest routes</b><table className="t" style={{ marginTop: 6 }}><tbody>{h.traffic.slowest_routes.map((r: any) => <tr key={r.route}><td className="small"><code>{r.route}</code></td><td className="right small">max {r.max_ms} ms · avg {r.avg_ms} ms</td></tr>)}</tbody></table></div>
        <div className="card card-pad"><b>Recent alerts</b>{!h.alerts.recent.length ? <p className="small muted">None yet.</p> : h.alerts.recent.map((a: any) => <div key={a.id} className="small" style={{ padding: '3px 0' }}><b>{RULE[a.rule] ?? a.rule}</b> {fmtDateTime(a.fired_at)} → resolved {fmtDateTime(a.resolved_at)}</div>)}
          <p className="small muted" style={{ marginTop: 8 }}>Prometheus: {h.prometheus.enabled ? <>scrape <code>{h.prometheus.path}</code> with the METRICS_TOKEN bearer token.</> : 'off (set METRICS_TOKEN to turn on /metrics).'} Process up {Math.round(h.process.uptime_s / 60)} min, {h.process.rss_mb} MB, Node {h.process.node}.</p></div>
          {h.storage && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>File storage</h3>
            <p className="small" style={{ margin: 0 }}>{h.storage.bucket_configured ? <>Bucket set up{h.storage.provider ? <> on <b>{h.storage.provider}</b></> : null}. New uploads go to the bucket.</> : <>No bucket set up: files are kept in the database (set the STORAGE_R2_* / STORAGE_S3_* settings to use Cloudflare R2).</>}</p>
            <p className="small muted" style={{ margin: '6px 0 0' }}>In the database: {h.storage.files_in_database} files and {h.storage.media_in_database} WhatsApp media ({(h.storage.bytes_in_database / 1048576).toFixed(1)} MB). In the bucket: {h.storage.files_in_bucket} files, {h.storage.media_in_bucket} media.
              </p>
            {h.storage.bucket_configured && (h.storage.files_in_database + h.storage.media_in_database) > 0 && <MoveToBucket count={h.storage.files_in_database + h.storage.media_in_database} onDone={() => q.reload()} />}
            <StorageCheck /></div>}
          <DbBackup />
          <DriveBackup />
          {h.auth_cache && <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Sign-in cache</h3>
            <p className="small" style={{ margin: 0 }}>{h.auth_cache.ttl_seconds ? <>Each signed-in caller is remembered for {h.auth_cache.ttl_seconds} seconds on this server ({h.auth_cache.entries} now). Sign-out, password and role changes drop it at once.</> : <>Off: every request checks the database (AUTH_CACHE_SECONDS=0).</>}</p>
            <p className="small muted" style={{ margin: '6px 0 0' }}>Since start: {h.auth_cache.hits} requests served from the cache, {h.auth_cache.misses} looked up.</p></div>}
      </div>
    </>}</Async>
  </>;
}

/** Phase 46: write, read and delete a test file in the bucket, and try the signed links and the CORS rule, with this server's settings. */
function StorageCheck() {
  const [r, setR] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const go = async () => { setBusy(true); setErr(''); try { setR((await api.post('/api/platform/storage/check', {})).data); } catch (e: any) { setErr(e?.message ?? 'Check failed.'); } finally { setBusy(false); } };
  return <div style={{ marginTop: 10 }}>
    <button className="btn sm" disabled={busy} onClick={() => void go()}>{busy ? 'Checking…' : 'Check storage'}</button>
    <span className="small muted" style={{ marginLeft: 8 }}>Writes, reads and deletes one small test file. Nothing else is touched.</span>
    {err && <p className="small" style={{ color: 'var(--bad)' }}>{err}</p>}
    {r && <div style={{ marginTop: 8 }}>
      <p className="small" style={{ margin: '0 0 6px' }}><Badge tone={r.ok ? 'ok' : 'bad'}>{r.ok ? 'All checks passed' : 'Needs attention'}</Badge>{r.bucket && <> bucket <code>{r.bucket}</code></>}{r.endpoint_host && <> at <code>{r.endpoint_host}</code></>}</p>
      <table className="t"><tbody>{r.steps.map((s: any) => <tr key={s.step}><td style={{ width: 24 }}>{s.ok ? '✓' : '✗'}</td><td className="small"><b>{s.step}</b><div className="muted">{s.detail}</div></td><td className="right small muted">{s.ms ? `${s.ms} ms` : ''}</td></tr>)}</tbody></table>
    </div>}
  </div>;
}

/** Phase 46: copy files kept in the database to the bucket, from inside the running app. Each copy is read back and checked first. */
function MoveToBucket({ count, onDone }: { count: number; onDone: () => void }) {
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(''); const [bad, setBad] = useState(false);
  const go = async () => {
    setBusy(true); setMsg(''); setBad(false);
    try {
      const r = (await api.post('/api/platform/storage/move', { max: 200 })).data;
      const left = r.left.files_in_database + r.left.media_in_database;
      setBad(r.failed > 0);
      setMsg(`Moved ${r.moved} file${r.moved === 1 ? '' : 's'} (${(r.bytes / 1048576).toFixed(1)} MB).${r.failed ? ` ${r.failed} could not be moved and stay safely in the database; press again to retry.` : ''}${left ? ` ${left} still in the database: press again to continue.` : ' Everything is in the bucket now.'}`);
      onDone();
    } catch (e: any) { setBad(true); setMsg(e?.message ?? 'The move failed. Nothing was cleared.'); } finally { setBusy(false); }
  };
  return <div style={{ marginTop: 10 }}>
    <button className="btn sm primary" disabled={busy} onClick={() => void go()}>{busy ? 'Moving…' : `Move ${count} file${count === 1 ? '' : 's'} to the bucket`}</button>
    <span className="small muted" style={{ marginLeft: 8 }}>Each copy is read back and checked before the database copy is cleared. Up to 200 per press.</span>
    {msg && <p className="small" style={{ margin: '6px 0 0', color: bad ? 'var(--bad)' : 'var(--ok)' }}>{msg}</p>}
  </div>;
}

/** Phase 54: the database backup the app makes itself every day (encrypted, copied off the server, read back to check it). */
function DbBackup() {
  const q = useFetch(() => api.get('/api/platform/db-backup').then((r) => r.data as any), []);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [edit, setEdit] = useState<{ enabled: boolean; hour: number; keep_days: number } | null>(null);
  const mb = (b: number | null) => (b == null ? '—' : `${(b / 1048576).toFixed(1)} MB`);
  const run = async () => { setBusy(true); setMsg(null); try { const r = (await api.post('/api/platform/db-backup/run', {})).data; setMsg(r.status === 'ok' ? { text: 'Backup made and read back in full.', bad: false } : { text: r.error ?? 'The backup failed.', bad: true }); q.reload(); } catch (e: any) { setMsg({ text: e?.message ?? 'Failed.', bad: true }); } finally { setBusy(false); } };
  const save = async () => { try { await api.put('/api/platform/db-backup/settings', edit); setEdit(null); q.reload(); } catch (e: any) { setMsg({ text: e?.message ?? 'Not saved.', bad: true }); } };
  return <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Database backup</h3>
    <Async q={q}>{(d: any) => <>
      {!d.passphrase_set && <p className="small" style={{ margin: 0, color: 'var(--bad, #b42318)' }}>Backups are off: set <code>BACKUP_PASSPHRASE</code> (12+ characters) in the server settings. The backup holds children's personal data, so it is never written unencrypted. Keep the passphrase somewhere safe: without it a backup cannot be restored.</p>}
      {d.last_ok ? <p className="small" style={{ margin: 0 }}>Last good backup: <b>{fmtDateTime(d.last_ok.finished_at)}</b> ({Math.round(d.last_ok.age_min / 60)} h ago) · {mb(d.last_ok.bytes)} · {d.last_ok.tables_count} tables, {d.last_ok.rows_count} rows · {d.last_ok.remote_key ? <>copy in the file store ({d.offsite})</> : 'on this server only (set up a file storage bucket for an off-site copy)'} · {d.last_ok.verify_status === 'ok' ? '✔ read back in full' : `✖ ${d.last_ok.verify_note ?? 'could not be read back'}`}</p>
        : <p className="small muted" style={{ margin: 0 }}>No backup has succeeded yet.</p>}
      {d.last?.status === 'failed' && <p className="small" style={{ margin: '6px 0 0', color: 'var(--bad, #b42318)' }}>Last attempt failed: {d.last.error}</p>}
      <p className="small muted" style={{ margin: '6px 0 0' }}>{d.settings.enabled ? `Every day after ${d.settings.hour}:00 (India time)` : 'Automatic backups are switched off'}{d.worker ? '' : ' · the automatic run is off on this server (BACKUP_WORKER=false)'} · kept {d.settings.keep_days} days · folder <code>{d.directory}</code>. Restoring is a deliberate step with the restore script (docs/PHASE-54), never a button.</p>
      {edit ? <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', marginTop: 8 }}>
        <label className="small"><input type="checkbox" checked={edit.enabled} onChange={(e) => setEdit({ ...edit, enabled: e.target.checked })} /> Automatic</label>
        <label className="small">Hour <input className="input" style={{ width: 70 }} type="number" min={0} max={23} value={edit.hour} onChange={(e) => setEdit({ ...edit, hour: Number(e.target.value) })} /></label>
        <label className="small">Keep days <input className="input" style={{ width: 80 }} type="number" min={3} max={365} value={edit.keep_days} onChange={(e) => setEdit({ ...edit, keep_days: Number(e.target.value) })} /></label>
        <button className="btn sm primary" onClick={() => void save()}>Save</button><button className="btn sm" onClick={() => setEdit(null)}>Cancel</button></div>
      : <div style={{ display: 'flex', gap: 8, marginTop: 10 }}><button className="btn sm primary" disabled={busy || !d.passphrase_set} onClick={() => void run()}>{busy ? 'Backing up…' : 'Back up now'}</button><button className="btn sm" onClick={() => setEdit(d.settings)}>Settings</button></div>}
      {msg && <p className="small" style={{ margin: '6px 0 0', color: msg.bad ? 'var(--bad, #b42318)' : 'var(--ok, #1a7f37)' }}>{msg.text}</p>}
      <RestoreCheckCard status={d} onDone={q.reload} />
      {!!d.recent.length && <details style={{ marginTop: 8 }}><summary className="small muted">Recent backups ({d.recent.length})</summary><table className="t"><tbody>{d.recent.map((b: any) => <tr key={b.id}><td className="small">{fmtDateTime(b.started_at)}</td><td className="small">{b.kind}</td><td className="small">{b.status === 'ok' ? (b.verify_status === 'ok' ? '✔ ok' : '⚠ not verified') : b.status}{b.pruned ? ' · removed (old)' : ''}</td><td className="small right">{mb(b.bytes)}</td><td className="small">{b.offsite ? 'off-site' : ''}</td></tr>)}</tbody></table></details>}
    </>}</Async></div>;
}

/** Phase 47: nightly copy of uploaded files to the platform owner's Google Drive. */
function DriveBackup() {
  const q = useFetch(() => api.get('/api/platform/backup').then((r) => r.data as any), []);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get('drive') === 'connected') return { text: 'Google Drive connected. The first backup runs tonight, or press Back up now.', bad: false };
    if (p.get('drive_error')) return { text: p.get('drive_error')!, bad: true };
    return null;
  });
  const act = async (fn: () => Promise<string | void>) => { setBusy(true); setMsg(null); try { const t = await fn(); if (t) setMsg({ text: t, bad: false }); q.reload(); } catch (e: any) { setMsg({ text: e?.message ?? 'Something went wrong.', bad: true }); } finally { setBusy(false); } };
  const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;
  return <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Google Drive backup</h3>
    <Async q={q}>{(d: any) => <>
      {!d.configured ? <p className="small" style={{ margin: 0 }}>Not set up. Add <code>GOOGLE_DRIVE_CLIENT_ID</code> and <code>GOOGLE_DRIVE_CLIENT_SECRET</code> to the server settings (hPanel → Environment variables) and redeploy. In Google Cloud Console, the OAuth client's authorised redirect URI must be exactly <code style={{ wordBreak: 'break-all' }}>{d.redirect_uri}</code></p>
      : !d.connected ? <>
        <p className="small" style={{ margin: 0 }}>Each night, new uploaded files (classwork, portfolios, class log photos, WhatsApp media) are copied to a folder in your Google Drive and checked. Nothing in Drive is ever deleted by the app, and it can only see the files it puts there.</p>
        {d.account_email && <p className="small muted" style={{ margin: '6px 0 0' }}>Previously connected to {d.account_email}. {d.backed_up.files} files are already in that Drive.</p>}
        <button className="btn sm primary" style={{ marginTop: 10 }} disabled={busy} onClick={() => void act(async () => { const r = await api.post('/api/platform/backup/google/connect', {}); window.location.href = r.data.url; })}>Connect Google Drive</button>
      </> : <>
        <p className="small" style={{ margin: 0 }}>Connected to <b>{d.account_email ?? 'Google Drive'}</b>{d.folder_url && <> · <a href={d.folder_url} target="_blank" rel="noreferrer">Open the backup folder</a></>}</p>
        <p className="small muted" style={{ margin: '6px 0 0' }}>{d.backed_up.files} files backed up ({mb(d.backed_up.bytes)}). {d.waiting ? `${d.waiting} waiting for the next run${d.retrying ? ` (${d.retrying} failed before and will be tried again later)` : ''}.` : 'Nothing waiting.'} Last good backup: {d.last_ok_at ? fmtDateTime(d.last_ok_at) : 'not yet'}.</p>
        {d.last_error && <p className="small" style={{ margin: '6px 0 0', color: 'var(--bad)' }}>{d.last_error}</p>}
        {d.db_copy && <p className="small muted" style={{ margin: '6px 0 0' }}>Database backups in Drive (encrypted): {d.db_copy.copies}. {d.db_copy.newest ? (d.db_copy.newest.in_drive ? `The newest (${d.db_copy.newest.file_name}) is in Drive.` : d.db_copy.newest.error ? <span style={{ color: 'var(--bad)' }}>The newest could not be copied: {d.db_copy.newest.error}</span> : 'The newest is copied at the next maintenance run.') : 'No database backup yet.'} A backup report is e-mailed on the 1st of each month.</p>}
        <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <button className="btn sm primary" disabled={busy} onClick={() => void act(async () => { const r = (await api.post('/api/platform/backup/run', {})).data; return `Copied ${r.copied} file${r.copied === 1 ? '' : 's'} (${mb(r.bytes)}).${r.failed ? ` ${r.failed} could not be copied and will be tried again.` : ''}${r.left ? ` ${r.left} still waiting: press again or leave it for tonight.` : ' Everything is backed up.'}`; })}>{busy ? 'Working…' : 'Back up now'}</button>
          <button className="btn sm" disabled={busy} onClick={() => { if (confirm('Stop backing up to Google Drive? The files already in Drive stay there.')) void act(async () => { await api.post('/api/platform/backup/disconnect', {}); return 'Disconnected. Files already in Drive are kept.'; }); }}>Disconnect</button>
        </div>
      </>}
      {msg && <p className="small" style={{ margin: '8px 0 0', color: msg.bad ? 'var(--bad)' : 'var(--ok)' }}>{msg.text}</p>}
    </>}</Async>
  </div>;
}
