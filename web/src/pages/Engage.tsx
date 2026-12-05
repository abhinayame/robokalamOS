import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { TEMPLATE_EXAMPLES } from './templateExamples';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Stat, Tabs, useAction, useFetch, useToast } from '../components/ui';
import { fmtDateTime, fmtMoney, fmtNum } from '../format';
import { ContactsTab } from './EngageContacts';
import { CampaignsTab } from './EngageCampaigns';
import { WorkflowsTab } from './EngageWorkflows';
import { AgentsTab } from './EngageAgents';
import { ShopTab } from './EngageShop';
import { DevelopersTab, FormsTab, LinksTab, ReportsTab } from './EngageTools';

type Tab = 'overview' | 'contacts' | 'campaigns' | 'workflows' | 'agents' | 'shop' | 'links' | 'forms' | 'reports' | 'developers' | 'numbers' | 'templates' | 'teams' | 'consent';
const TABS: { id: Tab; label: string; path: string }[] = [
  { id: 'overview', label: '📊 Overview', path: '/engage' },
  { id: 'contacts', label: '👥 Contacts', path: '/engage/contacts' },
  { id: 'campaigns', label: '📣 Campaigns', path: '/engage/campaigns' },
  { id: 'workflows', label: '🧭 Workflows', path: '/engage/workflows' },
  { id: 'agents', label: '🤖 AI agents', path: '/engage/agents' },
  { id: 'shop', label: '🛒 Shop', path: '/engage/shop' },
  { id: 'links', label: '🔗 Links & QR', path: '/engage/links' },
  { id: 'forms', label: '📝 Forms', path: '/engage/forms' },
  { id: 'reports', label: '📈 Reports', path: '/engage/reports' },
  { id: 'developers', label: '🧩 Developers', path: '/engage/developers' },
  { id: 'numbers', label: '📱 Numbers', path: '/engage/numbers' },
  { id: 'templates', label: '🧾 Templates', path: '/engage/templates' },
  { id: 'teams', label: '🧑‍🤝‍🧑 Teams', path: '/engage/teams' },
  { id: 'consent', label: '✅ Consent', path: '/engage/consent' },
];

/** Phase 38: WhatsApp Engage — one place for the organization's WhatsApp numbers, templates, consent and how WhatsApp is doing. */
export default function Engage() {
  const loc = useLocation(); const nav = useNavigate();
  const tab = (TABS.find((t) => t.path === loc.pathname.replace(/\/$/, ''))?.id ?? 'overview') as Tab;
  return <>
    <PageHead title="WhatsApp Engage" sub="Your WhatsApp numbers, message templates, opt-ins and how conversations and messages are going." actions={<div className="row wrap" style={{ gap: 6 }}>
      <Link className="btn" to="/bots/inbox">💬 Team inbox</Link><Link className="btn" to="/bots">🤖 Bots</Link><Link className="btn" to="/bots/broadcasts">📣 Broadcasts</Link></div>} />
    <Tabs tabs={TABS.map(({ id, label }) => ({ id, label }))} value={tab} onChange={(t) => nav(TABS.find((x) => x.id === t)!.path)} />
    <div style={{ marginTop: 12 }}>{tab === 'overview' && <Overview />}{tab === 'contacts' && <ContactsTab />}{tab === 'campaigns' && <CampaignsTab />}{tab === 'workflows' && <WorkflowsTab />}{tab === 'agents' && <AgentsTab />}{tab === 'shop' && <ShopTab />}{tab === 'links' && <LinksTab />}{tab === 'forms' && <FormsTab />}{tab === 'reports' && <ReportsTab />}{tab === 'developers' && <DevelopersTab />}{tab === 'teams' && <Teams />}{tab === 'numbers' && <Numbers />}{tab === 'templates' && <Templates />}{tab === 'consent' && <Consent />}</div>
  </>;
}

// ------------------------------------------------------------------ overview
const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const RANGES: [string, string][] = [['today', 'Today'], ['yesterday', 'Yesterday'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['custom', 'Custom range']];
function rangeOf(k: string, cf: string, ct: string) {
  const now = new Date(); const day = 86400_000;
  if (k === 'today') return [iso(now), iso(now)];
  if (k === 'yesterday') { const y = iso(new Date(now.getTime() - day)); return [y, y]; }
  if (k === 'custom') return [cf, ct];
  return [iso(new Date(now.getTime() - (Number(k) - 1) * day)), iso(now)];
}
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const QUALITY: Record<string, string> = { GREEN: 'ok', YELLOW: 'warn', RED: 'bad' };

function Overview() {
  const [k, setK] = useState('7'); const [cf, setCf] = useState(() => iso(new Date(Date.now() - 13 * 86400_000))); const [ct, setCt] = useState(() => iso(new Date()));
  const [from, to] = rangeOf(k, cf, ct);
  const q = useFetch(() => api.get(`/api/engage/overview${qs({ from, to })}`).then((r) => r.data), [from, to]);
  return <>
    <div className="row wrap" style={{ marginBottom: 12, gap: 8, alignItems: 'end' }}>
      <div className="seg" role="tablist" aria-label="Date range">{RANGES.map(([v, l]) => <button key={v} className={`btn sm ${k === v ? 'primary' : ''}`} aria-pressed={k === v} onClick={() => setK(v)}>{l}</button>)}</div>
      {k === 'custom' && <><Field label="From"><input className="input" type="date" value={cf} max={ct} onChange={(e) => e.target.value && setCf(e.target.value)} /></Field><Field label="To"><input className="input" type="date" value={ct} min={cf} onChange={(e) => e.target.value && setCt(e.target.value)} /></Field></>}
    </div>
    <Async q={q}>{(d: any) => <>
      {!d.numbers.length && <div className="card card-pad" style={{ marginBottom: 12 }}><b>Connect your own WhatsApp number</b><p className="muted" style={{ margin: '4px 0 8px' }}>Until then, messages go out from the number set up on the server (if any). With your own number, chats, bots and templates run on it.</p><Link className="btn primary sm" to="/engage/numbers">📱 Connect a number</Link></div>}
      <div className="stats" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 12 }}>
        <Stat label="WhatsApp contacts" value={fmtNum(d.contacts.total)} sub={`${fmtNum(d.contacts.new_in_period)} new in this period`} />
        <Stat label="Subscribed" value={fmtNum(d.contacts.subscribed)} sub={`${fmtNum(d.contacts.opted_out)} opted out`} />
        <Stat label="Conversations" value={fmtNum(d.conversations.total)} sub={`${fmtNum(d.conversations.messages_received)} messages received`} />
        <Stat label="Waiting for a reply" value={fmtNum(d.inbox.waiting)} sub={`${fmtNum(d.inbox.unassigned)} not assigned`} />
        <Stat label="New leads" value={fmtNum(d.leads)} />
        <Stat label="Payments received" value={fmtMoney(d.payments.amount)} sub={`${fmtNum(d.payments.count)} payments`} />
      </div>
      <div className="grid2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12, marginBottom: 12 }}>
        <div className="card card-pad">
          <h3 style={{ marginTop: 0 }}>Messages sent from chats</h3>
          <Funnel rows={[['Sent', d.delivery.sent], ['Delivered', d.delivery.delivered], ['Read', d.delivery.read]]} failed={d.delivery.failed} />
          <p className="muted small" style={{ marginBottom: 0 }}>Bot and team messages, by WhatsApp's own status reports. "Read" only counts people who have read receipts on, so the real number can be higher.{d.delivery.unknown > 0 && ` ${fmtNum(d.delivery.unknown)} older messages have no status.`}</p>
        </div>
        <div className="card card-pad">
          <h3 style={{ marginTop: 0 }}>Messages per day</h3>
          <Bars series={d.series} />
        </div>
      </div>
      <div className="grid2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12, marginBottom: 12 }}>
        <div className="card"><div className="card-pad" style={{ paddingBottom: 0 }}><h3 style={{ margin: 0 }}>Campaigns in this period</h3></div>
          {!d.campaigns.length ? <Empty compact icon="📣" title="No campaigns in this period" /> : <div className="table-wrap"><table className="t"><thead><tr><th>Campaign</th><th className="right">Audience</th><th className="right">Delivered</th><th className="right">Read</th><th className="right">Failed</th></tr></thead><tbody>
            {d.campaigns.map((c: any) => <tr key={c.id}><td><Link to={`/communication/campaigns/${c.id}`}>{c.name}</Link></td><td className="right">{fmtNum(c.audience)}</td><td className="right">{fmtNum(c.delivered)} <span className="muted small">{pct(c.delivered, c.audience)}</span></td><td className="right">{fmtNum(c.read)}</td><td className="right">{c.failed ? <Badge tone="bad">{c.failed}</Badge> : '—'}</td></tr>)}
          </tbody></table></div>}</div>
        <div className="card"><div className="card-pad" style={{ paddingBottom: 0 }}><h3 style={{ margin: 0 }}>Team replies</h3></div>
          {!d.agents.length ? <Empty compact icon="💬" title="No team replies in this period" /> : <div className="table-wrap"><table className="t"><thead><tr><th>Team member</th><th className="right">Replies</th><th className="right">Chats</th></tr></thead><tbody>
            {d.agents.map((a: any) => <tr key={a.id}><td>{a.name}</td><td className="right">{fmtNum(a.replies)}</td><td className="right">{fmtNum(a.chats)}</td></tr>)}</tbody></table></div>}</div>
      </div>
      <div className="row wrap" style={{ gap: 12 }}>
        <div className="card card-pad" style={{ flex: '1 1 300px' }}><h3 style={{ marginTop: 0 }}>Automations running</h3><p style={{ margin: 0 }}><b>{d.automations.bots}</b> bots switched on · <b>{d.automations.sequences}</b> drip sequences</p></div>
        <div className="card card-pad" style={{ flex: '1 1 300px' }}><h3 style={{ marginTop: 0 }}>Numbers</h3>
          {!d.numbers.length ? <span className="muted">None connected.</span> : d.numbers.map((n: any) => <div key={n.id} className="row" style={{ justifyContent: 'space-between', gap: 8, padding: '4px 0' }}>
            <span><b>{n.label}</b> <span className="muted small">{n.display_phone}</span></span>
            <span className="row" style={{ gap: 4 }}>{n.status !== 'connected' ? <Badge tone="bad">Not working</Badge> : <Badge tone="ok">Connected</Badge>}{n.quality_rating && <Badge tone={QUALITY[n.quality_rating] ?? ''}>{n.quality_rating}</Badge>}</span></div>)}
        </div>
      </div>
    </>}</Async>
  </>;
}
function Funnel({ rows, failed }: { rows: [string, number][]; failed: number }) {
  const max = Math.max(1, rows[0]?.[1] ?? 0);
  return <div style={{ display: 'grid', gap: 8 }}>
    {rows.map(([l, v]) => <div key={l}><div className="row" style={{ justifyContent: 'space-between' }}><span>{l}</span><span><b>{fmtNum(v)}</b> <span className="muted small">{l === 'Sent' ? '' : pct(v, rows[0]![1])}</span></span></div>
      <div style={{ height: 8, background: 'var(--line, #eee)', borderRadius: 6 }}><div style={{ width: `${(v / max) * 100}%`, height: 8, borderRadius: 6, background: 'var(--accent, #6d4aff)' }} /></div></div>)}
    <div className="row" style={{ justifyContent: 'space-between' }}><span>Failed</span><span>{failed ? <Badge tone="bad">{fmtNum(failed)}</Badge> : <b>0</b>}</span></div>
  </div>;
}
function Bars({ series }: { series: { day: string; received: number; sent: number }[] }) {
  if (!series.length) return <Empty compact icon="📈" title="No messages in this period" />;
  const max = Math.max(1, ...series.map((s) => Math.max(s.received, s.sent))); const H = 120;
  const label = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return <div>
    <div role="img" aria-label="Messages received and sent per day" style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: H, overflowX: 'auto', borderBottom: '1px solid var(--line)' }}>
      {series.map((s) => <div key={s.day} title={`${label(s.day)}: ${s.received} received, ${s.sent} sent`} style={{ display: 'flex', alignItems: 'flex-end', gap: 2, flex: '1 0 14px', maxWidth: 40, height: '100%' }}>
        <div style={{ flex: 1, height: `${(s.received / max) * 100}%`, minHeight: s.received ? 2 : 0, borderRadius: '3px 3px 0 0', background: 'var(--accent, #6d4aff)' }} />
        <div style={{ flex: 1, height: `${(s.sent / max) * 100}%`, minHeight: s.sent ? 2 : 0, borderRadius: '3px 3px 0 0', background: '#25d366' }} /></div>)}
    </div>
    <div className="row small muted" style={{ justifyContent: 'space-between', marginTop: 4 }}><span>{label(series[0]!.day)}</span>{series.length > 1 && <span>{label(series[series.length - 1]!.day)}</span>}</div>
    <div className="row small muted" style={{ gap: 12, marginTop: 4 }}><span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: 'var(--accent, #6d4aff)' }} /> Received</span><span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: '#25d366' }} /> Sent</span><span>Max {fmtNum(max)} a day</span></div>
  </div>;
}

// ------------------------------------------------------------------ numbers
function Numbers() {
  const { can } = useAuth(); const manage = can('engage:manage');
  const q = useFetch(() => api.get('/api/engage/connections').then((r) => r.data), []);
  const [adding, setAdding] = useState(false); const [checks, setChecks] = useState<any>(null); const [recon, setRecon] = useState<any>(null); const [hookOf, setHookOf] = useState<any>(null);
  const { busy, run } = useAction();
  return <Async q={q}>{(d: any) => <>
    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
      <p className="muted" style={{ margin: 0, maxWidth: 640 }}>Each number belongs to this organization only. Incoming messages are routed by the number they arrive on, and replies go out from the number the person wrote to.</p>
      {manage && <button className="btn primary" onClick={() => setAdding(true)}>＋ Connect a number</button>}
    </div>
    {!d.connections.length ? <div className="card"><Empty icon="📱" title="No WhatsApp number connected" action={manage ? <button className="btn primary" onClick={() => setAdding(true)}>Connect a number</button> : undefined}>
      {d.server_number.configured ? 'Messages currently go out from the number set up on the server.' : 'Connect your WhatsApp Business number to send and receive messages.'}</Empty></div>
      : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 12 }}>{d.connections.map((c: any) => <div key={c.id} className="card card-pad">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'start', gap: 8 }}>
          <div><b style={{ fontSize: 16 }}>{c.label}</b>{c.is_default && <Badge tone="info">Default</Badge>}<br /><span className="muted">{c.display_phone ?? '—'}{c.verified_name ? ` · ${c.verified_name}` : ''}</span></div>
          {c.status === 'connected' ? <Badge tone="ok">Connected</Badge> : <Badge tone="bad">Not working</Badge>}
        </div>
        <dl className="kv" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px', margin: '10px 0', fontSize: 13.5 }}>
          <dt className="muted">Provider</dt><dd style={{ margin: 0 }}>{c.provider === 'meta' ? 'WhatsApp Cloud API (Meta)' : 'AiSensy (templates only)'}</dd>
          {c.provider === 'meta' && <><dt className="muted">Quality</dt><dd style={{ margin: 0 }}>{c.quality_rating ? <Badge tone={QUALITY[c.quality_rating] ?? ''}>{c.quality_rating}</Badge> : '—'}</dd>
            <dt className="muted">Daily limit</dt><dd style={{ margin: 0 }}>{c.messaging_tier ? String(c.messaging_tier).replace('TIER_', '') + ' people' : '—'}</dd>
            <dt className="muted">Display name</dt><dd style={{ margin: 0 }}>{c.name_status ? String(c.name_status).toLowerCase().replace(/_/g, ' ') : '—'}</dd></>}
          <dt className="muted">Token</dt><dd style={{ margin: 0 }}><code>{c.token_hint}</code>{c.token_expires_at && <span className="muted small"> · expires {fmtDateTime(c.token_expires_at)}</span>}</dd>
          <dt className="muted">Last event</dt><dd style={{ margin: 0 }}>{c.last_webhook_at ? fmtDateTime(c.last_webhook_at) : <span className="muted">none yet</span>}</dd>
        </dl>
        {c.last_error && <div className="err small" style={{ marginBottom: 8 }}>{c.last_error}</div>}
        <div className="row wrap" style={{ gap: 6 }}>
          <button className="btn sm" disabled={busy} onClick={() => void run(async () => { setChecks((await api.post(`/api/engage/connections/${c.id}/check`, {})).data); q.reload(); })}>🩺 Check</button>
          {manage && <>
            {!c.is_default && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/engage/connections/${c.id}/default`, {}); q.reload(); }, 'Default number changed.')}>Make default</button>}
            <button className="btn sm" onClick={() => setRecon(c)}>🔑 New token</button>
            {c.provider === 'meta' && <button className="btn sm" onClick={() => setHookOf(c)}>🔗 Webhook</button>}
            <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Disconnect ${c.label}? Messages stop going out from it and its token is deleted.`)) void run(async () => { await api.post(`/api/engage/connections/${c.id}/disconnect`, {}); q.reload(); }, 'Number disconnected.'); }}>Disconnect</button>
          </>}
        </div>
      </div>)}</div>}
    {d.disconnected?.length > 0 && <p className="muted small" style={{ marginTop: 12 }}>Disconnected earlier: {d.disconnected.map((x: any) => x.label).join(', ')}.</p>}
    {adding && <ConnectModal close={() => setAdding(false)} done={() => { setAdding(false); q.reload(); }} />}
    {checks && <Modal title={`Check: ${checks.connection.label}`} onClose={() => setChecks(null)}>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>{checks.checks.map((x: any) => <li key={x.key} className="row" style={{ gap: 8, alignItems: 'start' }}>
        <span aria-hidden style={{ width: 20 }}>{x.ok === true ? '✅' : x.ok === false ? '⚠️' : '•'}</span><span><b>{x.label}</b><br /><span className="muted small">{x.detail}</span></span></li>)}</ul></Modal>}
    {recon && <ReconnectModal c={recon} close={() => setRecon(null)} done={() => { setRecon(null); q.reload(); }} />}
    {hookOf && <WebhookModal c={hookOf} close={() => setHookOf(null)} />}
  </>}</Async>;
}
function ConnectModal({ close, done }: { close: () => void; done: () => void }) {
  const [f, setF] = useState({ provider: 'meta', label: '', waba_id: '', phone_number_id: '', display_phone: '', token: '', app_secret: '', subscribe: true });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const save = async () => { setBusy(true); setErr(''); try {
    const r = await api.post('/api/engage/connections', { ...f, waba_id: f.waba_id || null, phone_number_id: f.phone_number_id || null, display_phone: f.display_phone || null, app_secret: f.app_secret || null });
    toast(r.data.webhooks_subscribed === false ? 'Connected. Webhooks could not be subscribed: use Check.' : 'Number connected.'); done();
  } catch (e: any) { setErr(e?.message ?? 'Could not connect.'); } finally { setBusy(false); } };
  return <Modal title="Connect a WhatsApp number" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || f.label.trim().length < 2 || f.token.trim().length < 20} onClick={() => void save()}>{busy ? 'Checking with Meta…' : 'Connect'}</button></>}>
    <div style={{ display: 'grid', gap: 10 }}>
      <Field label="Provider"><select className="input" value={f.provider} onChange={(e) => set({ provider: e.target.value })}><option value="meta">WhatsApp Cloud API (Meta) — recommended</option><option value="aisensy">AiSensy (approved templates only)</option></select></Field>
      <Field label="Name for this number" hint="e.g. Admissions, Hyderabad branch"><input className="input" value={f.label} onChange={(e) => set({ label: e.target.value })} /></Field>
      {f.provider === 'meta' ? <>
        <Field label="WhatsApp Business Account id" hint="Meta Business Suite → WhatsApp Manager → Account tools"><input className="input" inputMode="numeric" value={f.waba_id} onChange={(e) => set({ waba_id: e.target.value.trim() })} /></Field>
        <Field label="Phone number id" hint="WhatsApp Manager → Phone numbers (not the phone number itself)"><input className="input" inputMode="numeric" value={f.phone_number_id} onChange={(e) => set({ phone_number_id: e.target.value.trim() })} /></Field>
        <Field label="Access token" hint="A permanent system-user token with whatsapp_business_messaging and whatsapp_business_management. Stored encrypted; never shown again."><input className="input" type="password" autoComplete="off" value={f.token} onChange={(e) => set({ token: e.target.value })} /></Field>
        <Field label="App secret (only if you use your own Meta app)" hint="Used to check that webhook calls really come from Meta. Leave empty to use Robokalam's app."><input className="input" type="password" autoComplete="off" value={f.app_secret} onChange={(e) => set({ app_secret: e.target.value })} /></Field>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.subscribe} onChange={(e) => set({ subscribe: e.target.checked })} /> Subscribe to this account's webhooks now</label>
      </> : <>
        <Field label="WhatsApp number" hint="As shown in AiSensy, with country code"><input className="input" value={f.display_phone} onChange={(e) => set({ display_phone: e.target.value })} /></Field>
        <Field label="AiSensy API key" hint="Stored encrypted; never shown again."><input className="input" type="password" autoComplete="off" value={f.token} onChange={(e) => set({ token: e.target.value })} /></Field>
      </>}
      {err && <div className="err">{err}</div>}
      <p className="muted small" style={{ margin: 0 }}>The details are checked with Meta before they are saved. One-click "Connect with Facebook" arrives once Robokalam's Meta Tech Provider access is approved.</p>
    </div>
  </Modal>;
}
function ReconnectModal({ c, close, done }: { c: any; close: () => void; done: () => void }) {
  const [token, setToken] = useState(''); const [label, setLabel] = useState(c.label); const { busy, run } = useAction();
  return <Modal title={`Update ${c.label}`} onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || label.trim().length < 2} onClick={() => void run(async () => { await api.put(`/api/engage/connections/${c.id}`, { label, ...(token.trim() ? { token: token.trim() } : {}) }); done(); }, 'Saved.')}>Save</button></>}>
    <Field label="Name"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
    <Field label="New access token (optional)" hint="Paste a new token when the old one expired or was revoked. It is checked with Meta first."><input className="input" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} /></Field>
  </Modal>;
}
function WebhookModal({ c, close }: { c: any; close: () => void }) {
  const { busy, run } = useAction(); const toast = useToast();
  const copy = (v: string) => { void navigator.clipboard?.writeText(v).then(() => toast('Copied.')); };
  return <Modal title={`Webhook for ${c.label}`} onClose={close}>
    <p className="muted" style={{ marginTop: 0 }}>Using Robokalam's Meta app? Press <b>Subscribe webhooks</b> and you are done. Using your own Meta app? Put this URL and verify token in your app's WhatsApp webhook settings and subscribe to <code>messages</code> and <code>message_template_status_update</code> (and <code>template_category_update</code>).</p>
    <Field label="Callback URL"><div className="row" style={{ gap: 6 }}><input className="input" readOnly value={c.webhook_url} /><button className="btn sm" onClick={() => copy(c.webhook_url)}>Copy</button></div></Field>
    {c.verify_token && <Field label="Verify token"><div className="row" style={{ gap: 6 }}><input className="input" readOnly value={c.verify_token} /><button className="btn sm" onClick={() => copy(c.verify_token)}>Copy</button></div></Field>}
    <button className="btn primary sm" disabled={busy} onClick={() => void run(() => api.post(`/api/engage/connections/${c.id}/subscribe`, {}), 'Webhooks subscribed.')}>Subscribe webhooks</button>
  </Modal>;
}

// ------------------------------------------------------------------ templates
const TSTATUS: Record<string, string> = { APPROVED: 'ok', PENDING: 'warn', IN_APPEAL: 'warn', REJECTED: 'bad', PAUSED: 'warn', DISABLED: 'bad', DELETED: '' };
function Templates() {
  const { canAny } = useAuth(); const manage = canAny('engage:manage', 'engage:marketing');
  const q = useFetch(() => api.get('/api/engage/templates').then((r) => r.data as any[]), []);
  const conns = useFetch(() => api.get('/api/engage/connections').then((r) => (r.data.connections as any[]).filter((c) => c.provider === 'meta')), []);
  const [filter, setFilter] = useState('all'); const [creating, setCreating] = useState(false); const [sending, setSending] = useState<any>(null); const [viewing, setViewing] = useState<any>(null);
  const { busy, run } = useAction();
  const sync = (id: string) => run(async () => { const r = await api.post('/api/engage/templates/sync', { connection_id: id }); q.reload(); return r; }).then((r: any) => r && alertSync(r.data));
  const toast = useToast(); const alertSync = (d: any) => toast(`Synced ${d.total} templates: ${d.added} new, ${d.updated} updated${d.removed ? `, ${d.removed} removed at Meta` : ''}.`);
  const waiting = (q.data ?? []).some((t: any) => ['PENDING', 'IN_APPEAL'].includes(t.meta_status));
  useEffect(() => { if (!waiting) return; const id = setInterval(() => q.reload(), 30_000); return () => clearInterval(id); }, [waiting]);   // eslint-disable-line react-hooks/exhaustive-deps
  const rows = (q.data ?? []).filter((t: any) => filter === 'all' || (filter === 'approved' ? t.status === 'active' : filter === 'pending' ? ['PENDING', 'IN_APPEAL'].includes(t.meta_status) : filter === 'rejected' ? ['REJECTED', 'DISABLED', 'PAUSED'].includes(t.meta_status) : true));
  return <>
    <div className="row wrap" style={{ justifyContent: 'space-between', gap: 8, marginBottom: 12 }}>
      <div className="row wrap" style={{ gap: 6 }}>{[['all', 'All'], ['approved', 'Approved'], ['pending', 'In review'], ['rejected', 'Rejected / paused']].map(([v, l]) => <button key={v} className={`btn sm ${filter === v ? 'primary' : ''}`} aria-pressed={filter === v} onClick={() => setFilter(v!)}>{l}</button>)}</div>
      {manage && <div className="row wrap" style={{ gap: 6 }}>
        {(conns.data ?? []).map((c: any) => <button key={c.id} className="btn sm" disabled={busy} onClick={() => void sync(c.id)}>⟳ Sync {conns.data!.length > 1 ? c.label : 'from Meta'}</button>)}
        <button className="btn primary sm" disabled={!(conns.data ?? []).length} onClick={() => setCreating(true)}>＋ New template</button></div>}
    </div>
    {waiting && <div className="banner" style={{ marginBottom: 12 }}>⏳ Templates in review update here by themselves when Meta decides (usually minutes, at most a day). You'll also get a notification.</div>}
    {manage && conns.data && !conns.data.length && <div className="banner warn" style={{ marginBottom: 12 }}>Connect a Meta number (Numbers tab) to create and sync templates here. Templates registered by name for the server's number keep working in Communication.</div>}
    <Async q={q} empty={(d: any[]) => !d.length}>{() => !rows.length ? <div className="card"><Empty icon="🧾" title="No templates here" /></div> : <div className="card"><div className="table-wrap"><table className="t">
      <thead><tr><th>Template</th><th>Category</th><th>Language</th><th>Status</th><th>Number</th><th className="right">Sent in campaigns</th><th /></tr></thead>
      <tbody>{rows.map((t: any) => <tr key={t.id}>
        <td><button style={{ background: "none", border: 0, padding: 0, font: "inherit", color: "var(--accent)", cursor: "pointer", textAlign: "left" }} onClick={() => setViewing(t)}><b>{t.name}</b></button><br /><span className="muted small" style={{ display: 'block', maxWidth: 'min(380px, 70vw)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.body_preview}</span></td>
        <td>{t.category ? cap(t.category) : t.use_case}</td><td>{t.language ?? '—'}</td>
        <td>{t.meta_status ? <Badge tone={TSTATUS[t.meta_status] ?? ''}>{cap(t.meta_status.replace(/_/g, ' '))}</Badge> : <Badge tone={t.status === 'active' ? 'ok' : ''}>{t.status === 'active' ? 'Active' : 'Inactive'}</Badge>}
          {t.rejection_reason && <><br /><span className="muted small">{cap(t.rejection_reason.replace(/_/g, ' '))}</span></>}</td>
        <td>{t.number_label ?? <span className="muted">Server number</span>}</td><td className="right">{fmtNum(t.sent_in_campaigns)}</td>
        <td className="right" style={{ whiteSpace: 'nowrap' }}>{manage && t.status === 'active' && t.connection_id && <button className="btn sm" onClick={() => setSending(t)}>Send test</button>}
          {manage && t.meta_status !== 'DELETED' && t.meta_template_id && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete "${t.name}" at Meta? Campaigns that used it keep their history.`)) void run(async () => { await api.del(`/api/engage/templates/${t.id}`); q.reload(); }, 'Template deleted.'); }}>Delete</button>}</td>
      </tr>)}</tbody></table></div></div>}</Async>
    {creating && <TemplateModal conns={conns.data ?? []} close={() => setCreating(false)} done={() => { setCreating(false); q.reload(); }} />}
    {sending && <SendTest t={sending} close={() => setSending(null)} />}
    {viewing && <Modal title={viewing.name} onClose={() => setViewing(null)}><Preview comps={viewing.components} body={viewing.body_preview} /></Modal>}
  </>;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
function Preview({ comps, body, header, footer, buttons }: { comps?: any[] | null; body?: string; header?: string; footer?: string; buttons?: string[] }) {
  const h = header ?? comps?.find((c) => c.type === 'HEADER'); const f = footer ?? comps?.find((c) => c.type === 'FOOTER')?.text; const b = body ?? comps?.find((c) => c.type === 'BODY')?.text ?? '';
  const btns = buttons ?? (comps?.find((c) => c.type === 'BUTTONS')?.buttons ?? []).map((x: any) => x.text);
  const head: ReactNode = typeof h === 'string' ? h : h?.format === 'TEXT' ? h.text : h ? `[${String(h.format).toLowerCase()}]` : null;
  return <div style={{ background: '#e5ddd5', padding: 14, borderRadius: 12 }}><div style={{ background: '#fff', borderRadius: 10, padding: '8px 10px', maxWidth: 320, boxShadow: '0 1px 1px rgba(0,0,0,.1)', fontSize: 14, color: '#111' }}>
    {head && <div style={{ fontWeight: 700, marginBottom: 4 }}>{head}</div>}<div style={{ whiteSpace: 'pre-wrap' }}>{b || <span style={{ opacity: .5 }}>Message text</span>}</div>{f && <div style={{ fontSize: 12, color: '#667', marginTop: 4 }}>{f}</div>}
    {btns.length > 0 && <div style={{ borderTop: '1px solid #eee', marginTop: 6 }}>{btns.map((x: string, i: number) => <div key={i} style={{ textAlign: 'center', color: '#027eb5', padding: 6, borderTop: i ? '1px solid #eee' : 0 }}>{x}</div>)}</div>}
  </div></div>;
}
type Btn = { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; url?: string; phone_number?: string };
function TemplateModal({ conns, close, done }: { conns: any[]; close: () => void; done: () => void }) {
  const [f, setF] = useState({ connection_id: conns.find((c) => c.is_default)?.id ?? conns[0]?.id ?? '', name: '', language: 'en', category: 'UTILITY', hkind: 'NONE', header: '', body: '', footer: '' });
  const [media, setMedia] = useState<{ name: string; mime: string; b64: string } | null>(null);
  const pick = (file: File | undefined) => { if (!file) return setMedia(null); if (file.size > 5 * 1024 * 1024) { setErr('The sample file must be 5 MB or smaller.'); return; } const r = new FileReader(); r.onload = () => setMedia({ name: file.name, mime: file.type || 'application/octet-stream', b64: String(r.result).split(',')[1] ?? '' }); r.readAsDataURL(file); };
  const headerBody = f.hkind === 'TEXT' && f.header.trim() ? { format: 'TEXT', text: f.header.trim() } : f.hkind !== 'NONE' && f.hkind !== 'TEXT' && media ? { format: f.hkind, sample_base64: media.b64, mime: media.mime } : null;
  const [ex, setEx] = useState<string[]>([]); const [btns, setBtns] = useState<Btn[]>([]); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  const need = useMemo(() => { const n = [...f.body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])); return n.length ? Math.max(...n) : 0; }, [f.body]);
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const [exKey, setExKey] = useState('');
  const applyExample = (key: string) => {
    setExKey(key); const e = TEMPLATE_EXAMPLES.find((x) => x.key === key); if (!e) return;
    setF({ ...f, name: e.name, language: e.language, category: e.category, hkind: e.header.kind, header: e.header.text ?? '', body: e.body, footer: e.footer ?? '' });
    setEx([...e.examples]); setBtns((e.buttons ?? []).map((b) => ({ ...b }))); setMedia(null); setErr('');
  };
  const chosen = TEMPLATE_EXAMPLES.find((x) => x.key === exKey);
  const filled = (s: string) => s.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, i) => ex[Number(i) - 1] || `{{${i}}}`);
  const save = async () => { setBusy(true); setErr(''); try {
    const r = await api.post('/api/engage/templates', { connection_id: f.connection_id, name: f.name, language: f.language, category: f.category, header: headerBody, body: f.body, examples: ex.slice(0, need), footer: f.footer.trim() || null, buttons: btns.filter((b) => b.text.trim()) });
    toast(`Submitted to Meta: ${cap(r.data.status)}. Approval usually takes minutes to a day.`); done();
  } catch (e: any) { setErr(e?.message ?? 'Could not submit.'); } finally { setBusy(false); } };
  return <Modal wide title="New message template" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || !f.name || !f.body.trim() || (f.hkind !== 'NONE' && f.hkind !== 'TEXT' && !media) || ex.slice(0, need).some((x) => !x?.trim()) || ex.length < need} onClick={() => void save()}>{busy ? 'Submitting…' : 'Submit to Meta'}</button></>}>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
      <div style={{ display: 'grid', gap: 10 }}>
        <Field label="Start from an example (optional)" hint={chosen ? `When to use: ${chosen.when.charAt(0).toLowerCase()}${chosen.when.slice(1)}. Edit anything before submitting.` : 'Ready-made wording that follows Meta’s rules. Everything stays editable.'}>
          <select className="input" value={exKey} onChange={(e) => applyExample(e.target.value)}>
            <option value="">— Write my own —</option>
            {(['UTILITY', 'MARKETING'] as const).map((c) => <optgroup key={c} label={c === 'UTILITY' ? 'Updates and reminders (Utility)' : 'Offers and news (Marketing, needs opt-in)'}>
              {TEMPLATE_EXAMPLES.filter((x) => x.category === c).map((x) => <option key={x.key} value={x.key}>{x.title}</option>)}</optgroup>)}
          </select></Field>
        {conns.length > 1 && <Field label="Number"><select className="input" value={f.connection_id} onChange={(e) => set({ connection_id: e.target.value })}>{conns.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></Field>}
        <Field label="Name" hint="Lowercase, digits and _ (e.g. fee_reminder). Cannot be changed later."><input className="input" value={f.name} onChange={(e) => set({ name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></Field>
        <div className="row" style={{ gap: 8 }}>
          <Field label="Category"><select className="input" value={f.category} onChange={(e) => set({ category: e.target.value })}><option value="UTILITY">Utility (updates, reminders)</option><option value="MARKETING">Marketing (offers, news)</option></select></Field>
          <Field label="Language"><select className="input" value={f.language} onChange={(e) => set({ language: e.target.value })}>{[['en', 'English'], ['en_US', 'English (US)'], ['hi', 'Hindi'], ['te', 'Telugu'], ['ta', 'Tamil'], ['kn', 'Kannada'], ['ml', 'Malayalam'], ['mr', 'Marathi'], ['gu', 'Gujarati'], ['bn', 'Bengali'], ['pa', 'Punjabi'], ['ur', 'Urdu']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        </div>
        <Field label="Header (optional)"><select className="input" value={f.hkind} onChange={(e) => { set({ hkind: e.target.value }); setMedia(null); }}><option value="NONE">None</option><option value="TEXT">Text</option><option value="IMAGE">Photo</option><option value="VIDEO">Video</option><option value="DOCUMENT">Document (PDF)</option></select></Field>
        {f.hkind === 'TEXT' && <Field label="Header text" hint="Bold first line, up to 60 characters."><input className="input" maxLength={60} value={f.header} onChange={(e) => set({ header: e.target.value })} /></Field>}
        {f.hkind !== 'NONE' && f.hkind !== 'TEXT' && <Field label="Sample file for Meta's review" hint="Meta only uses it to review the template. When you send, you choose the actual file. Up to 5 MB."><input className="input" type="file" accept={f.hkind === 'IMAGE' ? 'image/jpeg,image/png' : f.hkind === 'VIDEO' ? 'video/mp4' : 'application/pdf'} onChange={(e) => pick(e.target.files?.[0])} />{media && <span className="small muted">{media.name}</span>}</Field>}
        <Field label="Message" hint="Use {{1}}, {{2}} … for values filled in when sending."><textarea className="input" rows={5} maxLength={1024} value={f.body} onChange={(e) => set({ body: e.target.value })} /></Field>
        {need > 0 && <div style={{ display: 'grid', gap: 6 }}><span className="small"><b>Sample values</b> <span className="muted">(Meta needs them to review)</span></span>
          {Array.from({ length: need }, (_, i) => <input key={i} className="input" placeholder={`{{${i + 1}}} e.g. ${i === 0 ? 'Ravi' : 'Saturday 10 am'}`} value={ex[i] ?? ''} onChange={(e) => { const c = [...ex]; c[i] = e.target.value; setEx(c); }} />)}</div>}
        <Field label="Footer (optional)"><input className="input" maxLength={60} value={f.footer} onChange={(e) => set({ footer: e.target.value })} /></Field>
        <div style={{ display: 'grid', gap: 6 }}><span className="small"><b>Buttons</b> <span className="muted">(up to 3)</span></span>
          {btns.map((b, i) => <div key={i} className="row wrap" style={{ gap: 6 }}>
            <select className="input" style={{ width: 130 }} value={b.type} onChange={(e) => { const c = [...btns]; c[i] = { type: e.target.value as Btn['type'], text: b.text }; setBtns(c); }}><option value="QUICK_REPLY">Quick reply</option><option value="URL">Website</option><option value="PHONE_NUMBER">Call</option></select>
            <input className="input" style={{ flex: 1, minWidth: 100 }} maxLength={25} placeholder="Button text" value={b.text} onChange={(e) => { const c = [...btns]; c[i] = { ...b, text: e.target.value }; setBtns(c); }} />
            {b.type === 'URL' && <input className="input" style={{ flex: 2, minWidth: 140 }} placeholder="https://…" value={b.url ?? ''} onChange={(e) => { const c = [...btns]; c[i] = { ...b, url: e.target.value }; setBtns(c); }} />}
            {b.type === 'PHONE_NUMBER' && <input className="input" style={{ flex: 2, minWidth: 140 }} placeholder="+91…" value={b.phone_number ?? ''} onChange={(e) => { const c = [...btns]; c[i] = { ...b, phone_number: e.target.value }; setBtns(c); }} />}
            <button className="btn sm" aria-label="Remove button" onClick={() => setBtns(btns.filter((_, j) => j !== i))}>×</button></div>)}
          {btns.length < 3 && <button className="btn sm" style={{ justifySelf: 'start' }} onClick={() => setBtns([...btns, { type: 'QUICK_REPLY', text: '' }])}>＋ Add button</button>}</div>
        {err && <div className="err">{err}</div>}
      </div>
      <div><span className="small"><b>Preview</b></span><Preview body={filled(f.body)} header={f.hkind === 'TEXT' ? f.header || undefined : f.hkind !== 'NONE' ? `[${f.hkind === 'IMAGE' ? 'photo' : f.hkind.toLowerCase()}]` : undefined} footer={f.footer || undefined} buttons={btns.map((b) => b.text || 'Button')} />
        <p className="muted small">Marketing templates cost more and need opt-in. Utility templates must be about something the person already asked for or bought. Codes (OTP) templates use a fixed text set by Meta and are made in WhatsApp Manager; they appear here after the next sync.</p></div>
    </div>
  </Modal>;
}
function SendTest({ t, close }: { t: any; close: () => void }) {
  const [to, setTo] = useState(''); const [params, setParams] = useState<string[]>(t.variable_names.map(() => '')); const { busy, run } = useAction();
  return <Modal title={`Send "${t.name}"`} onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || to.trim().length < 10 || params.some((p) => !p.trim())} onClick={() => void run(async () => { await api.post(`/api/engage/templates/${t.id}/send`, { to, params }); close(); }, 'Sent.')}>Send</button></>}>
    <Field label="To (with country code)"><input className="input" inputMode="tel" placeholder="+91 98765 43210" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
    {params.map((p, i) => <Field key={i} label={`Value {{${i + 1}}}`}><input className="input" value={p} onChange={(e) => { const c = [...params]; c[i] = e.target.value; setParams(c); }} /></Field>)}
    <p className="muted small">Numbers that opted out are refused.</p>
  </Modal>;
}

// ------------------------------------------------------------------ consent
function Consent() {
  const { can } = useAuth(); const manage = can('crm:manage');
  const [sp] = useSearchParams(); const [phone, setPhone] = useState(sp.get('phone') ?? ''); const [look, setLook] = useState(sp.get('phone') ?? '');
  const q = useFetch(() => (look ? api.get(`/api/engage/consent${qs({ phone: look })}`).then((r) => r.data) : Promise.resolve(null)), [look]);
  const [f, setF] = useState({ status: 'opt_in', source: 'staff', purpose: '', note: '' }); const { busy, run } = useAction();
  return <div style={{ display: 'grid', gap: 12, maxWidth: 760 }}>
    <form className="card card-pad row wrap" style={{ gap: 8, alignItems: 'end' }} onSubmit={(e) => { e.preventDefault(); setLook(phone.trim()); }}>
      <Field label="Mobile number"><input className="input" inputMode="tel" placeholder="+91 98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field><button className="btn primary">Look up</button>
    </form>
    {look && <Async q={q}>{(d: any) => !d ? null : <div className="card card-pad">
      <div className="row" style={{ justifyContent: 'space-between' }}><b>{d.phone}</b>{d.opted_out ? <Badge tone="bad">Opted out</Badge> : <Badge tone="ok">Can be messaged</Badge>}</div>
      {d.opted_out_reason && <p className="muted small">{d.opted_out_reason}</p>}
      {!d.history.length ? <p className="muted">No opt-in or opt-out recorded yet.</p> : <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Change</th><th>Source</th><th>Purpose</th><th>By</th></tr></thead><tbody>
        {d.history.map((h: any) => <tr key={h.id}><td>{fmtDateTime(h.created_at)}</td><td>{h.status === 'opt_in' ? <Badge tone="ok">Opt-in</Badge> : <Badge tone="bad">Opt-out</Badge>}</td><td>{h.source.replace(/_/g, ' ')}</td><td>{h.purpose ?? '—'}{h.note && <><br /><span className="muted small">{h.note}</span></>}</td><td>{h.by_user ?? 'WhatsApp'}</td></tr>)}</tbody></table></div>}
      {manage && <form className="row wrap" style={{ gap: 8, alignItems: 'end', marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.post('/api/engage/consent', { phone: d.phone, ...f, note: f.note || null }); setF({ ...f, purpose: '', note: '' }); q.reload(); }, 'Recorded.'); }}>
        <Field label="Record"><select className="input" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="opt_in">Opt-in</option><option value="opt_out">Opt-out</option></select></Field>
        <Field label="Source"><select className="input" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>{[['staff', 'Told staff'], ['paper_form', 'Paper form'], ['website_form', 'Website form'], ['ad', 'Ad form'], ['import', 'Import']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Purpose"><input className="input" placeholder="e.g. Class updates and offers" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
        <button className="btn primary" disabled={busy || f.purpose.trim().length < 2}>Save</button></form>}
    </div>}</Async>}
    <p className="muted small">WhatsApp requires an opt-in before you message people first. "STOP" and "START" sent on WhatsApp are recorded here automatically.</p>
  </div>;
}

// ------------------------------------------------------------------ teams (Phase 39)
const AVAIL: Record<string, [string, string]> = { available: ['🟢 Available', 'ok'], busy: ['🟠 Busy', 'warn'], away: ['⚪ Away', ''] };
function Teams() {
  const { can, me } = useAuth(); const admin = can('engage:manage'); const agent = can('crm:manage');
  const teams = useFetch(() => api.get('/api/engage/inbox-teams').then((r) => r.data as any[]), []);
  const agents = useFetch(() => api.get('/api/engage/inbox-agents').then((r) => r.data as any[]), []);
  const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  const mine = (agents.data ?? []).find((a) => a.id === me?.id);
  return <div style={{ display: 'grid', gap: 12 }}>
    <div className="card card-pad row wrap" style={{ gap: 12, justifyContent: 'space-between' }}>
      <div><b>Teams share out new chats.</b> <span className="muted">A new chat whose first message has one of a team's keywords goes to that team, and (with auto-assign on in the inbox settings) to its member with the fewest open chats who is available.</span></div>
      {agent && mine && <div className="row" style={{ gap: 6 }}><span className="small muted">You are</span>{Object.entries(AVAIL).map(([k, [l]]) => <button key={k} className={`btn sm ${mine.status === k ? 'primary' : ''}`} aria-pressed={mine.status === k} disabled={busy} onClick={() => void run(async () => { await api.put('/api/engage/inbox-agents/me', { status: k }); agents.reload(); })}>{l}</button>)}</div>}
    </div>
    <div className="card"><div className="card-pad row" style={{ justifyContent: 'space-between', paddingBottom: 0 }}><h3 style={{ margin: 0 }}>Teams</h3>{admin && <button className="btn primary sm" onClick={() => setEdit({ name: '', keywords: '', member_ids: [] })}>＋ New team</button>}</div>
      <Async q={teams}>{(d: any[]) => !d.length ? <Empty compact icon="🧑‍🤝‍🧑" title="No teams yet">e.g. Admissions (keywords: admission, demo, fees), Support (keywords: login, kit, certificate).</Empty> : <div className="table-wrap"><table className="t">
        <thead><tr><th>Team</th><th>Keywords</th><th>Members</th><th className="right">Open chats</th><th /></tr></thead>
        <tbody>{d.map((t) => <tr key={t.id}><td><b>{t.name}</b></td><td className="small">{t.keywords.join(', ') || '—'}</td><td className="small">{t.members.map((m: any) => m.full_name).join(', ') || '—'}</td><td className="right"><Link to={`/bots/inbox?view=team:${t.id}`}>{fmtNum(t.open_chats)}</Link></td>
          <td className="right">{admin && <><button className="btn sm" onClick={() => setEdit({ ...t, keywords: t.keywords.join(', '), member_ids: t.members.map((m: any) => m.id) })}>Edit</button> <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete the team "${t.name}"? Its chats stay, without a team.`)) void run(async () => { await api.del(`/api/engage/inbox-teams/${t.id}`); teams.reload(); }, 'Team deleted.'); }}>Delete</button></>}</td></tr>)}</tbody></table></div>}</Async></div>
    <div className="card"><div className="card-pad" style={{ paddingBottom: 0 }}><h3 style={{ margin: 0 }}>Who is taking chats</h3></div>
      <Async q={agents}>{(d: any[]) => <div className="table-wrap"><table className="t"><thead><tr><th>Team member</th><th>Status</th><th className="right">Open chats (7 days)</th></tr></thead>
        <tbody>{d.map((a) => <tr key={a.id}><td>{a.full_name}{a.id === me?.id ? ' (you)' : ''}</td><td><Badge tone={AVAIL[a.status]?.[1] ?? ''}>{AVAIL[a.status]?.[0] ?? a.status}</Badge></td><td className="right">{fmtNum(a.open_chats)}</td></tr>)}</tbody></table></div>}</Async></div>
    {edit && <Modal title={edit.id ? `Edit ${edit.name}` : 'New team'} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={busy || edit.name.trim().length < 2} onClick={() => void run(async () => {
      const b = { name: edit.name, keywords: String(edit.keywords).split(',').map((x: string) => x.trim().toLowerCase()).filter((x: string) => x.length >= 2), member_ids: edit.member_ids };
      if (edit.id) await api.put(`/api/engage/inbox-teams/${edit.id}`, b); else await api.post('/api/engage/inbox-teams', b); setEdit(null); teams.reload(); }, 'Saved.')}>Save</button></>}>
      <div style={{ display: 'grid', gap: 10 }}>
        <Field label="Name"><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Admissions" /></Field>
        <Field label="Keywords" hint="Separate with commas. Whole words, any language (e.g. fees, ఫీజు, फीस)."><input className="input" value={edit.keywords} onChange={(e) => setEdit({ ...edit, keywords: e.target.value })} /></Field>
        <div><span className="small"><b>Members</b></span><div style={{ display: 'grid', gap: 4, marginTop: 4, maxHeight: 220, overflow: 'auto' }}>{(agents.data ?? []).map((a) => <label key={a.id} className="row" style={{ gap: 6 }}><input type="checkbox" checked={edit.member_ids.includes(a.id)} onChange={(e) => setEdit({ ...edit, member_ids: e.target.checked ? [...edit.member_ids, a.id] : edit.member_ids.filter((x: string) => x !== a.id) })} />{a.full_name}</label>)}</div></div>
      </div></Modal>}
  </div>;
}
