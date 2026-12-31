import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, useAction, useFetch } from '../components/ui';
import { fmtDateTime, fmtNum } from '../format';

/** Phase 62: Usage & spend, Keywords & auto-replies, Tags, API campaigns, E-mail campaigns, and the WhatsApp Business profile. */

const money = (n: number | null | undefined, c: string | null | undefined) => (n == null ? '—' : `${c ?? ''} ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.trim());
const CAT: Record<string, string> = { marketing: 'Marketing', utility: 'Utility', authentication: 'Authentication', service: 'Service (replies)', marketing_lite: 'Marketing lite', referral_conversion: 'Free entry point' };
const thisMonth = () => new Date().toISOString().slice(0, 7);
const words = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

function EgCard({ label, value, sub, tone = 'green' }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: 'green' | 'teal' | 'blue' | 'amber' }) {
  return <div className={`eg-card eg-${tone}`}><div className="eg-card-label">{label}</div><div className="eg-card-value">{value}</div>{sub && <div className="eg-card-sub">{sub}</div>}</div>;
}

// ------------------------------------------------------------------ usage & spend
export function UsageTab() {
  const { can } = useAuth(); const [month, setMonth] = useState(thisMonth()); const [edit, setEdit] = useState(false);
  const q = useFetch(() => api.get(`/api/engage/usage?month=${month}`).then((r) => r.data), [month]);
  return <Async q={q}>{(u: any) => {
    const billable = u.categories.reduce((a: number, c: any) => a + c.billable, 0); const free = u.categories.reduce((a: number, c: any) => a + c.free, 0);
    const pct = u.budget ? Math.min(100, Math.round((u.estimate.amount / u.budget) * 100)) : null;
    const max = Math.max(1, ...u.daily.map((d: any) => d.billable + d.free));
    return <>
      <div className="row wrap" style={{ gap: 8, alignItems: 'end', marginBottom: 12 }}>
        <Field label="Month"><input className="input" type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field>
        <Link className="btn" to="/engage/campaigns?tab=rates">Rate card</Link>
        {can('engage:manage') && <button className="btn" onClick={() => setEdit(true)}>Monthly budget</button>}
      </div>
      <div className="eg-cards">
        <EgCard label="Billable messages" value={fmtNum(billable)} sub="as reported by Meta" />
        <EgCard tone="teal" label="Free messages" value={fmtNum(free)} sub="replies in the 24-hour window, free entry points" />
        <EgCard tone="blue" label="Estimated spend" value={money(u.estimate.amount, u.estimate.currency)} sub={u.estimate.complete ? 'estimate from your rate card' : 'part estimate: some rates are missing'} />
        <EgCard tone="amber" label="Monthly budget" value={u.budget ? money(u.budget, u.estimate.currency) : 'Not set'} sub={pct != null ? <span className="eg-meter" aria-label={`${pct}% of budget`}><i style={{ width: `${pct}%` }} className={pct >= 100 ? 'over' : pct >= 80 ? 'near' : ''} /></span> : 'set one to get an alert'} />
      </div>
      <p className="muted small" style={{ margin: '8px 0 12px' }}>{u.basis}</p>
      {!u.categories.length ? <div className="card"><Empty icon="📊" title="No pricing data for this month">Meta sends pricing with each delivery status of a message from a connected Cloud API number. It appears here as messages go out.</Empty></div>
        : <div className="grid2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 12 }}>
          <div className="card"><table className="table"><thead><tr><th>Category</th><th className="num">Billable</th><th className="num">Free</th><th className="num">Estimate</th></tr></thead><tbody>
            {u.categories.map((c: any) => <tr key={c.category}><td>{CAT[c.category] ?? c.category}</td><td className="num">{fmtNum(c.billable)}</td><td className="num">{fmtNum(c.free)}</td>
              <td className="num">{c.estimate ? (c.estimate.amount == null ? <span className="muted small" title={c.estimate.note}>no rate</span> : money(c.estimate.amount, c.estimate.currency)) : c.billable ? <span className="muted small">no rate category</span> : '—'}</td></tr>)}
          </tbody></table></div>
          <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Messages per day</h3>
            <div className="eg-days" role="img" aria-label="Billable and free messages per day">{u.daily.map((d: any) => <div key={String(d.day)} title={`${String(d.day).slice(0, 10)}: ${d.billable} billable, ${d.free} free`}>
              <i className="b" style={{ height: `${(d.billable / max) * 100}%` }} /><i className="f" style={{ height: `${(d.free / max) * 100}%` }} /></div>)}</div>
            <p className="muted small" style={{ marginBottom: 0 }}><span className="eg-dot b" /> billable <span className="eg-dot f" /> free</p></div>
        </div>}
      {edit && <BudgetModal onClose={() => setEdit(false)} onSaved={() => { setEdit(false); q.reload(); }} />}
    </>;
  }}</Async>;
}
function BudgetModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const q = useFetch(() => api.get('/api/engage/auto-settings').then((r) => r.data), []); const [v, setV] = useState<string | null>(null); const { busy, run } = useAction();
  return <Modal title="Monthly budget" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button>
    <button className="btn primary" disabled={busy || !q.data} onClick={() => void run(async () => { const { built_in: _b, ...s } = q.data; await api.put('/api/engage/auto-settings', { ...s, budget_monthly: (v ?? '') === '' ? null : Number(v) }); onSaved(); }, 'Budget saved.')}>Save</button></>}>
    <Async q={q}>{(s: any) => <><Field label="Alert when the estimated spend this month reaches" hint="In your rate card currency. Leave empty for no alert. People who manage Engage get a notification once a month."><input className="input" type="number" min={1} step="any" value={v ?? s.budget_monthly ?? ''} onChange={(e) => setV(e.target.value)} /></Field></>}</Async>
  </Modal>;
}

// ------------------------------------------------------------------ keywords & auto-replies
export function AutoRepliesTab() {
  const { can } = useAuth(); const admin = can('engage:manage');
  const q = useFetch(() => api.get('/api/engage/auto-settings').then((r) => r.data), []); const [f, setF] = useState<any>(null); const { busy, run } = useAction();
  useEffect(() => { if (q.data) setF({ ...q.data, optout_keywords: q.data.optout_keywords.join(', '), optin_keywords: q.data.optin_keywords.join(', ') }); }, [q.data]);
  const set = (k: string, v: unknown) => setF((x: any) => ({ ...x, [k]: v }));
  return <Async q={q}>{(s: any) => !f ? null : <form onSubmit={(e) => { e.preventDefault(); void run(async () => { const { built_in: _b, ...rest } = f; await api.put('/api/engage/auto-settings', { ...rest, optout_keywords: words(f.optout_keywords), optin_keywords: words(f.optin_keywords) }); q.reload(); }, 'Saved.'); }}>
    <div className="grid2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 12 }}>
      <fieldset className="card card-pad" disabled={!admin}><h3 style={{ marginTop: 0 }}>Opt-out</h3>
        <p className="muted small">Always understood: {s.built_in.optout.map((w: string) => <code key={w} style={{ marginRight: 4 }}>{w}</code>)}</p>
        <Field label="Your extra opt-out words" hint="Comma separated, up to 10. The whole message must be the word."><input className="input" value={f.optout_keywords} onChange={(e) => set('optout_keywords', e.target.value)} placeholder="band karo, no more" /></Field>
        <Field label="Reply after someone opts out" hint="Optional. Sent once, right after they write it."><textarea className="input" rows={2} maxLength={600} value={f.optout_reply ?? ''} onChange={(e) => set('optout_reply', e.target.value)} placeholder="You will not get messages from us. Reply START to join again." /></Field>
      </fieldset>
      <fieldset className="card card-pad" disabled={!admin}><h3 style={{ marginTop: 0 }}>Opt-in</h3>
        <p className="muted small">Always understood: {s.built_in.optin.map((w: string) => <code key={w} style={{ marginRight: 4 }}>{w}</code>)}</p>
        <Field label="Your extra opt-in words" hint="Comma separated, up to 10."><input className="input" value={f.optin_keywords} onChange={(e) => set('optin_keywords', e.target.value)} placeholder="shuru, join" /></Field>
        <Field label="Reply after someone opts in" hint="Optional."><textarea className="input" rows={2} maxLength={600} value={f.optin_reply ?? ''} onChange={(e) => set('optin_reply', e.target.value)} placeholder="Welcome back! You will get our updates again." /></Field>
      </fieldset>
      <fieldset className="card card-pad" disabled={!admin}><h3 style={{ marginTop: 0 }}>Welcome message</h3>
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={f.welcome_on} onChange={(e) => set('welcome_on', e.target.checked)} /> Send to a new contact's first message</label>
        <Field label="Message" hint="{name} is their WhatsApp name. Only when no chatbot, AI agent or person answers."><textarea className="input" rows={3} maxLength={1000} value={f.welcome_text ?? ''} onChange={(e) => set('welcome_text', e.target.value)} placeholder="Hi {name}! Thanks for writing to us. How can we help?" /></Field>
      </fieldset>
      <fieldset className="card card-pad" disabled={!admin}><h3 style={{ marginTop: 0 }}>Away message</h3>
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={f.away_on} onChange={(e) => set('away_on', e.target.checked)} /> Send outside office hours</label>
        <Field label="Message" hint="Office hours are set in Team inbox → Settings."><textarea className="input" rows={3} maxLength={1000} value={f.away_text ?? ''} onChange={(e) => set('away_text', e.target.value)} placeholder="We're closed right now and will reply in the morning." /></Field>
        <Field label="At most once per person every (hours)"><input className="input" type="number" min={1} max={168} value={f.auto_gap_hours} onChange={(e) => set('auto_gap_hours', Number(e.target.value))} /></Field>
      </fieldset>
    </div>
    {admin ? <button className="btn primary" style={{ marginTop: 12 }} disabled={busy}>Save</button> : <p className="muted small">Only people who manage Engage can change these.</p>}
  </form>}</Async>;
}

// ------------------------------------------------------------------ tags
export function TagsTab() {
  const { can } = useAuth(); const manage = can('comms:campaign');
  const q = useFetch(() => api.get('/api/engage/tags').then((r) => r.data as any[]), []); const [ren, setRen] = useState<any>(null); const { busy, run } = useAction();
  return <Async q={q}>{(tags) => <>
    <p className="muted" style={{ marginTop: 0 }}>Tags are the labels on contacts (added by hand, imports, chatbots, the API and campaigns). Rename one to fix a spelling or merge two tags into one. Segments and chatbot steps that use the old name are not changed.</p>
    {!tags.length ? <div className="card"><Empty icon="🏷️" title="No tags yet">Add tags to contacts on the Contacts page.</Empty></div>
      : <div className="card"><table className="table"><thead><tr><th>Tag</th><th className="num">Contacts</th><th /></tr></thead><tbody>{tags.map((t) => <tr key={t.name}>
        <td><span className="eg-tag">{t.name}</span></td><td className="num"><Link to={`/engage/contacts?label=${encodeURIComponent(t.name)}`}>{fmtNum(t.contacts)}</Link></td>
        <td style={{ textAlign: 'right' }}>{manage && <><button className="btn sm" onClick={() => setRen(t)}>Rename / merge</button> <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Remove the tag "${t.name}" from ${t.contacts} contact(s)? The contacts are kept.`)) void run(async () => { await api.post('/api/engage/tags/remove', { name: t.name }); q.reload(); }, 'Tag removed.'); }}>Remove</button></>}</td></tr>)}</tbody></table></div>}
    {ren && <RenameTag t={ren} all={tags.map((x) => x.name)} onClose={() => setRen(null)} onSaved={() => { setRen(null); q.reload(); }} />}
  </>}</Async>;
}
function RenameTag({ t, all, onClose, onSaved }: { t: any; all: string[]; onClose: () => void; onSaved: () => void }) {
  const [to, setTo] = useState(t.name); const { busy, run } = useAction(); const merge = to.trim() !== t.name && all.includes(to.trim());
  return <Modal title={`Rename "${t.name}"`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !to.trim() || to.trim() === t.name} onClick={() => void run(async () => { const r = await api.post('/api/engage/tags/rename', { from: t.name, to: to.trim() }); onSaved(); return r; }, merge ? 'Tags merged.' : 'Tag renamed.')}>{merge ? 'Merge' : 'Rename'}</button></>}>
    <Field label="New name" hint={merge ? `"${to.trim()}" already exists: the two tags become one.` : `Changes the tag on ${t.contacts} contact(s).`}><input className="input" maxLength={30} value={to} onChange={(e) => setTo(e.target.value)} list="eg-tags" autoFocus /></Field>
    <datalist id="eg-tags">{all.filter((x) => x !== t.name).map((x) => <option key={x} value={x} />)}</datalist>
  </Modal>;
}

// ------------------------------------------------------------------ API campaigns
export function ApiCampaignsTab() {
  const { can } = useAuth(); const manage = can('comms:campaign');
  const q = useFetch(() => api.get('/api/engage/api-campaigns').then((r) => r.data as any[]), []); const [adding, setAdding] = useState(false); const [log, setLog] = useState<any>(null); const { busy, run } = useAction();
  const origin = window.location.origin;
  return <Async q={q}>{(list) => <>
    <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
      <p className="muted" style={{ margin: 0, maxWidth: 680 }}>Give an approved template a name, and your website, app or CRM sends it with one API call, for example an order update or a payment reminder. Each campaign has its own report. Opted-out numbers are refused.</p>
      {manage && <button className="btn primary" onClick={() => setAdding(true)}>＋ New API campaign</button>}
    </div>
    {!list.length ? <div className="card"><Empty icon="🔌" title="No API campaigns yet">Create one, then make an API key with the "messages:send" permission in Developers.</Empty></div>
      : <div className="eg-grid">{list.map((c) => <div key={c.id} className="card card-pad">
        <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}><b style={{ fontSize: 16 }}>{c.name}</b>{c.status === 'live' ? <Badge tone="ok">Live</Badge> : <Badge>Paused</Badge>}</div>
        <div className="muted small">Template: {c.template_name ?? '—'}{!c.template_approved && <> · <Badge tone="warn">not approved</Badge></>}</div>
        <div className="eg-mini">{[['Sent', c.sent], ['Delivered', c.delivered], ['Read', c.read], ['Failed', c.failed]].map(([l, n]) => <div key={l as string}><b>{fmtNum(n as number)}</b><span>{l}</span></div>)}</div>
        <pre className="eg-code">{`curl -X POST ${origin}/api/v1/campaigns/${encodeURIComponent(c.name)}/send \\\n  -H "Authorization: Bearer <your API key>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"phone":"+919876543210","values":["Asha"]}'`}</pre>
        <div className="row wrap" style={{ gap: 6 }}><button className="btn sm" onClick={() => setLog(c)}>Report</button>
          {manage && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.patch(`/api/engage/api-campaigns/${c.id}`, { status: c.status === 'live' ? 'paused' : 'live' }); q.reload(); })}>{c.status === 'live' ? 'Pause' : 'Resume'}</button>}
          {c.last_sent_at && <span className="muted small">last sent {fmtDateTime(c.last_sent_at)}</span>}</div>
      </div>)}</div>}
    {adding && <NewApiCampaign onClose={() => setAdding(false)} onSaved={() => { setAdding(false); q.reload(); }} />}
    {log && <SendsLog c={log} onClose={() => setLog(null)} />}
  </>}</Async>;
}
function NewApiCampaign({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const tpls = useFetch(() => api.get('/api/engage/templates').then((r) => (r.data as any[]).filter((t) => t.status === 'active' && t.connection_id)), []);
  const [name, setName] = useState(''); const [tpl, setTpl] = useState(''); const { busy, run } = useAction();
  return <Modal title="New API campaign" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name.trim() || !tpl} onClick={() => void run(async () => { await api.post('/api/engage/api-campaigns', { name: name.trim(), template_id: tpl }); onSaved(); }, 'API campaign created.')}>Create</button></>}>
    <Field label="Name" hint="Used in the API address. Letters, numbers, spaces, - and _."><input className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="order_ready" autoFocus /></Field>
    <Async q={tpls}>{(list) => <Field label="Template" hint="Only templates of a connected number. It must be approved by Meta to send."><select className="input" value={tpl} onChange={(e) => setTpl(e.target.value)}><option value="">Choose…</option>
      {list.map((t: any) => <option key={t.id} value={t.id}>{t.name}{t.meta_status && t.meta_status !== 'APPROVED' ? ` (${String(t.meta_status).toLowerCase()})` : ''} · {t.variable_names.length} value(s)</option>)}</select></Field>}</Async>
  </Modal>;
}
function SendsLog({ c, onClose }: { c: any; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/engage/api-campaigns/${c.id}/sends`).then((r) => r.data as any[]), [c.id]);
  return <Modal title={`${c.name}: latest sends`} onClose={onClose} wide><Async q={q}>{(rows) => !rows.length ? <Empty icon="📭" title="Nothing sent yet" /> : <table className="table"><thead><tr><th>When</th><th>Number</th><th>Status</th></tr></thead><tbody>
    {rows.map((r, i) => <tr key={i}><td>{fmtDateTime(r.created_at)}</td><td><code>{r.phone}</code></td><td>{r.ok ? <Badge tone={r.read_at ? 'ok' : r.delivered_at ? 'info' : ''}>{r.status}</Badge> : <><Badge tone="bad">failed</Badge> <span className="muted small">{r.error}</span></>}</td></tr>)}</tbody></table>}</Async>
    <p className="muted small">Statuses are WhatsApp's delivery and read receipts.</p></Modal>;
}

// ------------------------------------------------------------------ e-mail campaigns
export function EmailCampaignsTab() {
  const { can } = useAuth(); const manage = can('comms:campaign');
  const q = useFetch(() => api.get('/api/engage/email-campaigns'), []); const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  return <Async q={q}>{(r: any) => <>
    {!r.meta?.email_configured && <div className="card card-pad eg-note" style={{ marginBottom: 12 }}><b>E-mail sending is not set up on this server.</b> You can write campaigns now; sending needs SMTP settings (the server's SMTP_HOST and SMTP_FROM).</div>}
    <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
      <p className="muted" style={{ margin: 0, maxWidth: 680 }}>E-mail your contacts alongside WhatsApp. Each e-mail has an unsubscribe link, and people who unsubscribed are skipped. Sending, failed and sent come from the e-mail outbox; opens and clicks are not tracked.</p>
      {manage && <button className="btn primary" onClick={() => setEdit({})}>＋ New e-mail campaign</button>}
    </div>
    {!r.data.length ? <div className="card"><Empty icon="✉️" title="No e-mail campaigns yet" /></div>
      : <div className="card"><table className="table"><thead><tr><th>Campaign</th><th>Audience</th><th>Status</th><th className="num">Sent</th><th className="num">Waiting</th><th className="num">Failed</th><th /></tr></thead><tbody>{r.data.map((c: any) => <tr key={c.id}>
        <td><b>{c.name}</b><br /><span className="muted small">{c.subject}</span></td><td>{c.label ? <span className="eg-tag">{c.label}</span> : 'Everyone with an e-mail'}{c.opted_in_only && <div className="muted small">opted in only</div>}</td>
        <td>{c.status === 'sent' ? <><Badge tone="ok">Sent</Badge><div className="muted small">{fmtDateTime(c.sent_at)} · {fmtNum(c.queued)} queued{c.skipped ? `, ${fmtNum(c.skipped)} skipped` : ''}</div></> : <Badge>Draft</Badge>}</td>
        <td className="num">{c.outbox ? fmtNum(c.outbox.sent) : '—'}</td><td className="num">{c.outbox ? fmtNum(c.outbox.pending + c.outbox.sending) : '—'}</td><td className="num">{c.outbox ? fmtNum(c.outbox.failed) : '—'}</td>
        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{manage && c.status === 'draft' && <><button className="btn sm" onClick={() => setEdit(c)}>Edit</button> <button className="btn sm" disabled={busy || !r.meta?.email_configured} onClick={() => void run(async () => { const t = await api.post(`/api/engage/email-campaigns/${c.id}/test`, {}); return t; }, 'Test e-mail queued to you.')}>Test</button> <button className="btn sm primary" disabled={busy || !r.meta?.email_configured} onClick={() => { if (confirm(`Send "${c.name}" now?`)) void run(async () => { await api.post(`/api/engage/email-campaigns/${c.id}/send`, {}); q.reload(); }, 'Campaign queued.'); }}>Send</button> <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm('Delete this draft?')) void run(async () => { await api.del(`/api/engage/email-campaigns/${c.id}`); q.reload(); }); }}>Delete</button></>}</td></tr>)}</tbody></table></div>}
    {edit && <EmailForm c={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); q.reload(); }} />}
  </>}</Async>;
}
function EmailForm({ c, onClose, onSaved }: { c: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: c.name ?? '', subject: c.subject ?? '', body: c.body ?? '', button_label: c.button_label ?? '', button_url: c.button_url ?? '', label: c.label ?? '', opted_in_only: c.opted_in_only ?? true });
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v })); const { busy, run } = useAction();
  const tags = useFetch(() => api.get('/api/engage/tags').then((r) => r.data as any[]), []);
  const [people, setPeople] = useState<number | null>(null);
  useEffect(() => { let live = true; api.post('/api/engage/email-campaigns/preview', { label: f.label || null, opted_in_only: f.opted_in_only }).then((r) => live && setPeople(r.data.people)).catch(() => live && setPeople(null)); return () => { live = false; }; }, [f.label, f.opted_in_only]);
  return <Modal wide title={c.id ? 'Edit e-mail campaign' : 'New e-mail campaign'} onClose={onClose} footer={<><span className="muted small" style={{ marginRight: 'auto' }}>{people == null ? '' : `${fmtNum(people)} contact(s) match`}</span><button className="btn" onClick={onClose}>Cancel</button>
    <button className="btn primary" disabled={busy} onClick={() => void run(async () => { const b = { ...f, label: f.label || null, button_label: f.button_label || null, button_url: f.button_url || null }; if (c.id) await api.put(`/api/engage/email-campaigns/${c.id}`, b); else await api.post('/api/engage/email-campaigns', b); onSaved(); }, 'Saved as a draft.')}>Save draft</button></>}>
    <div className="grid2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
      <Field label="Campaign name"><input className="input" maxLength={80} value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
      <Field label="Subject"><input className="input" maxLength={200} value={f.subject} onChange={(e) => set('subject', e.target.value)} /></Field>
    </div>
    <Field label="Message" hint="A blank line starts a new paragraph. {name} is the contact's name."><textarea className="input" rows={7} maxLength={10000} value={f.body} onChange={(e) => set('body', e.target.value)} /></Field>
    <div className="grid2" style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 10 }}>
      <Field label="Button label (optional)"><input className="input" maxLength={40} value={f.button_label} onChange={(e) => set('button_label', e.target.value)} /></Field>
      <Field label="Button link"><input className="input" maxLength={500} value={f.button_url} onChange={(e) => set('button_url', e.target.value)} placeholder="https://" /></Field>
    </div>
    <div className="grid2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'end' }}>
      <Field label="Send to"><select className="input" value={f.label} onChange={(e) => set('label', e.target.value)}><option value="">Everyone with an e-mail</option>{(tags.data ?? []).map((t: any) => <option key={t.name} value={t.name}>Tag: {t.name}</option>)}</select></Field>
      <label className="row" style={{ gap: 8, paddingBottom: 10 }}><input type="checkbox" checked={f.opted_in_only} onChange={(e) => set('opted_in_only', e.target.checked)} /> Only people who opted in</label>
    </div>
  </Modal>;
}

// ------------------------------------------------------------------ business profile
const VERT: Record<string, string> = { UNDEFINED: 'Not set', OTHER: 'Other', AUTO: 'Automotive', BEAUTY: 'Beauty, spa and salon', APPAREL: 'Clothing', EDU: 'Education', ENTERTAIN: 'Entertainment', EVENT_PLAN: 'Event planning', FINANCE: 'Finance and banking', GROCERY: 'Food and grocery', GOVT: 'Public service', HOTEL: 'Hotel and lodging', HEALTH: 'Medical and health', NONPROFIT: 'Non-profit', PROF_SERVICES: 'Professional services', RETAIL: 'Shopping and retail', TRAVEL: 'Travel and transport', RESTAURANT: 'Restaurant', NOT_A_BIZ: 'Not a business' };
export function ProfileModal({ c, onClose }: { c: any; onClose: () => void }) {
  const { can } = useAuth(); const admin = can('engage:manage');
  const q = useFetch(() => api.get(`/api/engage/numbers/${c.id}/profile`).then((r) => r.data), [c.id]); const [f, setF] = useState<any>(null); const { busy, run } = useAction();
  useEffect(() => { if (q.data) setF({ ...q.data, websites: [...q.data.websites, '', ''].slice(0, 2) }); }, [q.data]);
  const set = (k: string, v: unknown) => setF((x: any) => ({ ...x, [k]: v }));
  return <Modal wide title={`Business profile: ${c.label}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button>{admin && <button className="btn primary" disabled={busy || !f} onClick={() => void run(async () => { await api.put(`/api/engage/numbers/${c.id}/profile`, { about: f.about, address: f.address, description: f.description, email: f.email, vertical: f.vertical, websites: f.websites.map((w: string) => w.trim()).filter(Boolean) }); q.reload(); }, 'Saved to WhatsApp.')}>Save to WhatsApp</button>}</>}>
    <Async q={q}>{() => !f ? null : <div className="eg-profile">
      <div className="eg-phone" aria-label="Preview">
        <div className="eg-phone-top">{f.profile_picture_url ? <img src={f.profile_picture_url} alt="" /> : <span className="eg-avatar"><b>{(c.verified_name ?? c.label ?? '?').slice(0, 1)}</b></span>}<b>{c.verified_name ?? c.label}</b><span>{c.display_phone}</span></div>
        <div className="eg-phone-row"><small>About</small>{f.about || '—'}</div>
        {f.description && <div className="eg-phone-row">{f.description}</div>}
        {f.address && <div className="eg-phone-row"><small>Address</small>{f.address}</div>}
        {f.email && <div className="eg-phone-row"><small>E-mail</small>{f.email}</div>}
        {f.websites.filter(Boolean).map((w: string) => <div key={w} className="eg-phone-row"><small>Website</small>{w}</div>)}
      </div>
      <fieldset disabled={!admin} style={{ border: 0, padding: 0, margin: 0 }}>
        <Field label={`About (${f.about.length}/139)`}><input className="input" maxLength={139} value={f.about} onChange={(e) => set('about', e.target.value)} /></Field>
        <Field label="Description"><textarea className="input" rows={3} maxLength={512} value={f.description} onChange={(e) => set('description', e.target.value)} /></Field>
        <Field label="Address"><input className="input" maxLength={256} value={f.address} onChange={(e) => set('address', e.target.value)} /></Field>
        <div className="grid2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="E-mail"><input className="input" type="email" maxLength={128} value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
          <Field label="Category"><select className="input" value={f.vertical} onChange={(e) => set('vertical', e.target.value)}>{q.data.verticals.map((v: string) => <option key={v} value={v}>{VERT[v] ?? v}</option>)}</select></Field>
        </div>
        {[0, 1].map((i) => <Field key={i} label={`Website ${i + 1}`}><input className="input" maxLength={256} value={f.websites[i]} placeholder="https://" onChange={(e) => set('websites', f.websites.map((w: string, j: number) => (j === i ? e.target.value : w)))} /></Field>)}
        <p className="muted small">Read from and saved to WhatsApp (Meta). The profile photo and display name are changed in Meta's WhatsApp Manager.</p>
      </fieldset>
    </div>}</Async>
  </Modal>;
}
