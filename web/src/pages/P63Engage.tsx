import { useState } from 'react';
import { api } from '../api';
import { Async, Badge, Empty, Field, Modal, Stat, useAction, useFetch } from '../components/ui';
import { fmtDateTime } from '../format';

/** Phase 63: SMS fallback, comment replies, WhatsApp catalogue, best send time, A/B tests and "call me" requests. */
const Card = ({ title, sub, children, actions }: { title: string; sub?: string; children: React.ReactNode; actions?: React.ReactNode }) => (
  <section className="card card-pad" style={{ marginBottom: 14 }}>
    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}><div><h3 style={{ margin: 0 }}>{title}</h3>{sub && <p className="muted" style={{ margin: '4px 0 0' }}>{sub}</p>}</div>{actions}</div>
    <div style={{ marginTop: 12 }}>{children}</div>
  </section>
);

// ------------------------------------------------------------------ 1. SMS fallback
export function SmsTab() {
  const q = useFetch(() => api.get('/api/p63/sms').then((r) => r.data), []);
  const tpls = useFetch(() => api.get('/api/engage/templates').then((r) => r.data).catch(() => []), []);
  const { busy, run } = useAction();
  const [f, setF] = useState<any>(null); const [nt, setNt] = useState({ wa_template_id: '', dlt_template_id: '' });
  return <Async q={q}>{(d: any) => { const v = f ?? { authkey: '', sender: d.sender ?? '', fallback_on: d.fallback_on, marketing_on: d.marketing_on };
    return <>
      <div className="grid-4" style={{ marginBottom: 14 }}><Stat label="SMS sent (30 days)" value={d.last_30_days.sent} /><Stat label="Failed" value={d.last_30_days.failed} /><Stat label="Waiting to retry" value={d.last_30_days.queued} /><Stat label="Provider" value="MSG91" sub={d.key_saved ? 'Key saved' : 'No key yet'} /></div>
      <Card title="SMS when a number is not on WhatsApp" sub="When Meta says a number has no WhatsApp (error 131026), the same message goes once by SMS, using a DLT-approved MSG91 template you map below. Other failures are never sent by SMS.">
        <div className="grid-2">
          <Field label="MSG91 auth key" hint={d.key_saved ? 'Saved (hidden). Type a new one only to change it.' : 'From MSG91 → API. Stored encrypted.'}><input className="input" type="password" autoComplete="off" value={v.authkey} onChange={(e) => setF({ ...v, authkey: e.target.value })} /></Field>
          <Field label="DLT sender id" hint="6 capital letters, as approved on DLT."><input className="input" value={v.sender} maxLength={6} onChange={(e) => setF({ ...v, sender: e.target.value.toUpperCase() })} /></Field>
        </div>
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={v.fallback_on} onChange={(e) => setF({ ...v, fallback_on: e.target.checked })} /> Send the SMS automatically</label>
        <label className="row" style={{ gap: 8, marginTop: 6 }}><input type="checkbox" checked={v.marketing_on} onChange={(e) => setF({ ...v, marketing_on: e.target.checked })} /> Also for marketing templates (only if your DLT templates allow promotional SMS)</label>
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn primary" disabled={busy} onClick={() => run(() => api.put('/api/p63/sms', { ...v, authkey: v.authkey || undefined, sender: v.sender || null }), 'Saved').then(() => { setF(null); q.reload(); })}>Save</button>
          <button className="btn" disabled={busy || !d.fallback_on} onClick={() => run(() => api.post('/api/p63/sms/run'), 'Checked for numbers to text').then(() => q.reload())}>Run now</button>
        </div>
      </Card>
      <Card title="Template mapping" sub="Which MSG91 DLT template stands in for each WhatsApp template. Variables go in the same order ({#var#} 1, 2, …).">
        {d.templates.length ? <div className="table-wrap"><table className="t"><thead><tr><th>WhatsApp template</th><th>MSG91 template id</th><th /></tr></thead><tbody>{d.templates.map((t: any) => <tr key={t.id}><td>{t.wa_template_name} <Badge>{t.category}</Badge></td><td><code>{t.dlt_template_id}</code></td>
          <td><button className="btn sm" onClick={() => run(() => api.del(`/api/p63/sms/templates/${t.id}`), 'Removed').then(() => q.reload())}>Remove</button></td></tr>)}</tbody></table></div> : <Empty compact title="No templates mapped yet" />}
        <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
          <select className="input" value={nt.wa_template_id} onChange={(e) => setNt({ ...nt, wa_template_id: e.target.value })} aria-label="WhatsApp template"><option value="">WhatsApp template…</option>{(tpls.data ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <input className="input" placeholder="MSG91 template id" value={nt.dlt_template_id} onChange={(e) => setNt({ ...nt, dlt_template_id: e.target.value })} />
          <button className="btn" disabled={busy || !nt.wa_template_id || !nt.dlt_template_id} onClick={() => run(() => api.post('/api/p63/sms/templates', nt), 'Mapped').then(() => { setNt({ wa_template_id: '', dlt_template_id: '' }); q.reload(); })}>Add</button>
        </div>
      </Card>
      <Card title="Recent SMS">{d.recent.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Number</th><th>Status</th><th>WhatsApp error</th><th>When</th></tr></thead><tbody>{d.recent.map((r: any, i: number) => <tr key={i}><td>{r.phone}</td><td><Badge tone={r.status === 'sent' ? 'ok' : r.status === 'failed' ? 'bad' : ''}>{r.status}</Badge>{r.error && <div className="muted small">{r.error}</div>}</td><td className="small">{r.wa_error}</td><td>{fmtDateTime(r.sent_at ?? r.created_at)}</td></tr>)}</tbody></table></div> : <Empty compact title="No SMS sent yet" />}</Card>
    </>; }}</Async>;
}

// ------------------------------------------------------------------ 2. comment replies
export function CommentsTab() {
  const q = useFetch(() => api.get('/api/p63/comments').then((r) => r.data), []); const { busy, run } = useAction();
  const [edit, setEdit] = useState<any>(null);
  return <Async q={q}>{(d: any) => <>
    {!d.page_token_set && <div className="notice warn" style={{ marginBottom: 12 }}>The Facebook Page token is not set on the server (META_PAGE_TOKEN), so replies cannot be sent yet. Rules can still be prepared.</div>}
    <Card title="Reply to comments on Instagram and Facebook" sub="When a comment on your post contains a keyword, the person gets a private message (Meta allows one private reply per comment) and, if you want, a short public reply." actions={<label className="row" style={{ gap: 6 }}><input type="checkbox" checked={d.on} onChange={(e) => run(() => api.put('/api/p63/comments/settings', { on: e.target.checked }), 'Saved').then(() => q.reload())} /> On</label>}>
      {d.rules.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Keyword</th><th>Private message</th><th>Public reply</th><th>Used</th><th /></tr></thead><tbody>{d.rules.map((r: any) => <tr key={r.id}><td><b>{r.keyword}</b>{!r.active && <Badge>off</Badge>}</td><td className="small">{r.dm_text}</td><td className="small">{r.public_reply ?? '—'}</td><td>{r.hits}</td>
        <td className="row" style={{ gap: 4 }}><button className="btn sm" onClick={() => setEdit({ ...r, active: !!r.active })}>Edit</button><button className="btn sm" onClick={() => run(() => api.del(`/api/p63/comments/rules/${r.id}`), 'Removed').then(() => q.reload())}>Remove</button></td></tr>)}</tbody></table></div> : <Empty compact title="No keywords yet" />}
      <button className="btn" style={{ marginTop: 10 }} onClick={() => setEdit({ keyword: '', dm_text: '', public_reply: '', active: true })}>Add keyword</button>
    </Card>
    <Card title="Recent comments">{d.recent.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Comment</th><th>Where</th><th>Private reply</th><th>Public reply</th><th>When</th></tr></thead><tbody>{d.recent.map((c: any) => <tr key={c.comment_id}><td>{c.author && <b>{c.author}: </b>}{c.text}{c.error && <div className="small" style={{ color: 'var(--bad)' }}>{c.error}</div>}</td><td>{c.channel}</td><td>{c.dm_status}</td><td>{c.reply_status ?? '—'}</td><td>{fmtDateTime(c.at)}</td></tr>)}</tbody></table></div> : <Empty compact title="No comments received yet" />}</Card>
    {edit && <Modal title={edit.id ? 'Edit keyword' : 'New keyword'} onClose={() => setEdit(null)} footer={<button className="btn primary" disabled={busy} onClick={() => run(() => edit.id ? api.put(`/api/p63/comments/rules/${edit.id}`, edit) : api.post('/api/p63/comments/rules', edit), 'Saved').then((r) => { if (r) { setEdit(null); q.reload(); } })}>Save</button>}>
      <Field label="Keyword" hint="A whole word in the comment, e.g. price, fees, demo."><input className="input" value={edit.keyword} onChange={(e) => setEdit({ ...edit, keyword: e.target.value })} /></Field>
      <Field label="Private message"><textarea className="input" rows={4} value={edit.dm_text} onChange={(e) => setEdit({ ...edit, dm_text: e.target.value })} /></Field>
      <Field label="Public reply (optional)"><input className="input" value={edit.public_reply ?? ''} onChange={(e) => setEdit({ ...edit, public_reply: e.target.value })} /></Field>
      <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Active</label>
    </Modal>}
  </>}</Async>;
}

// ------------------------------------------------------------------ 3. catalogue
export function CatalogTab() {
  const q = useFetch(() => api.get('/api/p63/catalog').then((r) => r.data), []); const { busy, run } = useAction(); const [id, setId] = useState<string | null>(null);
  return <Async q={q}>{(d: any) => <>
    <div className="grid-4" style={{ marginBottom: 14 }}><Stat label="Shop products" value={d.products.total} /><Stat label="Active" value={d.products.active} /><Stat label="In the WhatsApp catalogue" value={d.products.synced} /><Stat label="Need fixing" value={d.products.errors} /></div>
    <Card title="WhatsApp catalogue" sub="Sends your Shop products to the Meta catalogue linked to your WhatsApp number, so families can browse them in the chat. Each product needs an https photo and page link.">
      <Field label="Meta catalogue id" hint="Commerce Manager → Catalogue → Settings."><input className="input" value={id ?? d.catalog_id ?? ''} onChange={(e) => setId(e.target.value)} /></Field>
      <div className="row" style={{ gap: 8 }}><button className="btn" disabled={busy} onClick={() => run(() => api.put('/api/p63/catalog', { catalog_id: (id ?? d.catalog_id ?? '') || null }), 'Saved').then(() => { setId(null); q.reload(); })}>Save</button>
        <button className="btn primary" disabled={busy || !d.catalog_id || !d.connected} onClick={() => run(() => api.post('/api/p63/catalog/sync'), 'Catalogue updated').then(() => q.reload())}>Sync now</button></div>
      {!d.connected && <p className="muted">Connect a Meta WhatsApp number first (Numbers & profile).</p>}
      {d.synced_at && <p className="muted">Last synced {fmtDateTime(d.synced_at)}.</p>}{d.error && <p style={{ color: 'var(--bad)' }}>{d.error}</p>}
    </Card>
    {d.problems.length > 0 && <Card title="Products to fix"><ul>{d.problems.map((p: any) => <li key={p.id}><b>{p.name}</b> ({p.sku}): {p.wa_sync_error}</li>)}</ul></Card>}
  </>}</Async>;
}

// ------------------------------------------------------------------ 4. best send time
export function SendTimeTab() {
  const q = useFetch(() => api.get('/api/p63/send-time').then((r) => r.data), []);
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return <Async q={q}>{(d: any) => { const max = Math.max(1, ...d.hours.map((h: any) => h.reads));
    return <Card title="When your families read messages" sub={d.note}>
      {d.best_hour != null ? <p style={{ fontSize: 18 }}>Best time to send: <b>{d.best_hour}:00–{d.best_hour + 2}:00</b>{d.next_best && <> · next: {fmtDateTime(d.next_best)}</>}</p>
        : <div className="notice">Not enough read receipts yet ({d.total_reads} of the 50 needed in the last {d.days} days). No suggestion is shown until there is real data.</div>}
      <div className="row" style={{ alignItems: 'flex-end', gap: 3, height: 140, marginTop: 12 }} role="img" aria-label="Reads by hour of day">{d.hours.map((h: any) => <div key={h.hour} title={`${h.hour}:00 — ${h.reads} reads`} style={{ flex: 1, height: `${(h.reads / max) * 100}%`, minHeight: 2, background: h.hour === d.best_hour || h.hour === d.best_hour + 1 ? 'var(--accent, #2563eb)' : 'var(--line, #cbd5e1)', borderRadius: 3 }} />)}</div>
      <div className="row muted small" style={{ justifyContent: 'space-between' }}><span>0:00</span><span>12:00</span><span>23:00</span></div>
      <p className="small muted" style={{ marginTop: 10 }}>By weekday: {d.weekdays.map((x: any) => `${DOW[x.dow]} ${x.reads}`).join(' · ')}</p>
    </Card>; }}</Async>;
}

// ------------------------------------------------------------------ 5. A/B tests
export function AbTestsTab() {
  const q = useFetch(() => api.get('/api/p63/ab-tests').then((r) => r.data), []);
  const drafts = useFetch(() => api.get('/api/engage/campaigns?status=draft&page_size=100').then((r) => r.data).catch(() => []), []);
  const { busy, run } = useAction(); const [n, setN] = useState<any>(null);
  return <Async q={q}>{(rows: any[]) => <>
    <Card title="A/B tests" sub="Two draft campaigns go to a small share of the audience each. After the wait, the one with more replies (or reads, or clicks) is sent to everyone else. Numbers come from Meta's delivery and read receipts and real replies." actions={<button className="btn primary" onClick={() => setN({ name: '', campaign_a: '', campaign_b: '', test_pct: 20, metric: 'replies', wait_hours: 4 })}>New A/B test</button>}>
      {rows.length ? <div className="table-wrap"><table className="t"><thead><tr><th>Test</th><th>A</th><th>B</th><th>Status</th><th>Result</th><th /></tr></thead><tbody>{rows.map((t) => { const s = t.result ?? t.live;
        return <tr key={t.id}><td><b>{t.name}</b><div className="muted small">{t.test_pct}% test · by {t.metric} · {t.wait_hours} h</div></td><td>{t.a_name}</td><td>{t.b_name}</td><td><Badge>{t.status}</Badge></td>
          <td className="small">{s ? <>A {s.a.rate}% ({s.a.sent} sent) · B {s.b.rate}% ({s.b.sent} sent){t.winner && <div><b>{t.winner} won</b>, sent to {t.rest_sent} more</div>}</> : '—'}</td>
          <td className="row" style={{ gap: 4 }}>{t.status === 'draft' && <button className="btn sm primary" disabled={busy} onClick={() => run(() => api.post(`/api/p63/ab-tests/${t.id}/start`), 'Test started').then(() => q.reload())}>Start</button>}
            {t.status === 'testing' && <button className="btn sm" disabled={busy} onClick={() => run(() => api.post(`/api/p63/ab-tests/${t.id}/decide`), 'Winner sent').then(() => q.reload())}>Decide now</button>}
            {['draft', 'testing'].includes(t.status) && <button className="btn sm" disabled={busy} onClick={() => run(() => api.post(`/api/p63/ab-tests/${t.id}/cancel`), 'Cancelled').then(() => q.reload())}>Cancel</button>}</td></tr>; })}</tbody></table></div> : <Empty compact title="No A/B tests yet" >Make two draft campaigns with the same audience, then compare them here.</Empty>}
    </Card>
    {n && <Modal title="New A/B test" onClose={() => setN(null)} footer={<button className="btn primary" disabled={busy} onClick={() => run(() => api.post('/api/p63/ab-tests', n), 'Created').then((r) => { if (r) { setN(null); q.reload(); } })}>Create</button>}>
      <Field label="Name"><input className="input" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} /></Field>
      {(['campaign_a', 'campaign_b'] as const).map((k) => <Field key={k} label={k === 'campaign_a' ? 'Campaign A (its audience is used)' : 'Campaign B'}><select className="input" value={n[k]} onChange={(e) => setN({ ...n, [k]: e.target.value })}><option value="">Pick a draft…</option>{(drafts.data ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>)}
      <div className="grid-3"><Field label="Test share %"><input className="input" type="number" min={10} max={50} value={n.test_pct} onChange={(e) => setN({ ...n, test_pct: Number(e.target.value) })} /></Field>
        <Field label="Winner by"><select className="input" value={n.metric} onChange={(e) => setN({ ...n, metric: e.target.value })}><option value="replies">Replies</option><option value="reads">Reads</option><option value="clicks">Clicks</option></select></Field>
        <Field label="Wait (hours)"><input className="input" type="number" min={1} max={72} value={n.wait_hours} onChange={(e) => setN({ ...n, wait_hours: Number(e.target.value) })} /></Field></div>
    </Modal>}
  </>}</Async>;
}

// ------------------------------------------------------------------ 6. call-me requests
export function CallbacksTab() {
  const [status, setStatus] = useState('open');
  const q = useFetch(() => api.get(`/api/p63/callbacks?status=${status}`).then((r) => r.data), [status]); const { busy, run } = useAction(); const [s, setS] = useState<any>(null);
  return <Async q={q}>{(d: any) => { const v = s ?? d.settings;
    return <>
      <Card title='"Call me" on WhatsApp' sub='When someone types "call me" or "call back", the chat offers the next free times; the picked time is booked for the salesperson with the fewest open calls.'>
        <div className="row wrap" style={{ gap: 10, alignItems: 'flex-end' }}>
          <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={v.on} onChange={(e) => setS({ ...v, on: e.target.checked })} /> On</label>
          <Field label="From (hour)"><input className="input" type="number" min={0} max={23} value={v.from} onChange={(e) => setS({ ...v, from: Number(e.target.value) })} /></Field>
          <Field label="To (hour)"><input className="input" type="number" min={1} max={24} value={v.to} onChange={(e) => setS({ ...v, to: Number(e.target.value) })} /></Field>
          <Field label="Slot"><select className="input" value={v.slot_minutes} onChange={(e) => setS({ ...v, slot_minutes: Number(e.target.value) })}>{[15, 20, 30, 45, 60].map((m) => <option key={m} value={m}>{m} min</option>)}</select></Field>
          <button className="btn primary" disabled={busy} onClick={() => run(() => api.put('/api/p63/callbacks/settings', v), 'Saved').then(() => { setS(null); q.reload(); })}>Save</button>
        </div>
      </Card>
      <Card title="Calls to make" actions={<select className="input" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">{['open', 'done', 'missed', 'cancelled', 'all'].map((x) => <option key={x}>{x}</option>)}</select>}>
        {d.rows.length ? <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Who</th><th>Assigned</th><th>Status</th><th /></tr></thead><tbody>{d.rows.map((c: any) => <tr key={c.id}><td>{fmtDateTime(c.slot_at)}</td><td>{c.name ?? ''} <a href={`tel:${c.phone}`}>{c.phone}</a>{c.note && <div className="muted small">{c.note}</div>}</td><td>{c.assignee ?? '—'}</td><td><Badge>{c.status}</Badge>{c.outcome && <div className="small">{c.outcome}</div>}</td>
          <td>{c.status === 'open' && <div className="row" style={{ gap: 4 }}>{(['done', 'missed', 'cancelled'] as const).map((x) => <button key={x} className="btn sm" disabled={busy} onClick={() => { const outcome = x === 'done' ? window.prompt('What came of the call? (optional)') ?? undefined : undefined; run(() => api.post(`/api/p63/callbacks/${c.id}/close`, { status: x, outcome }), 'Saved').then(() => q.reload()); }}>{x}</button>)}</div>}</td></tr>)}</tbody></table></div> : <Empty compact title="Nothing here" />}
      </Card>
    </>; }}</Async>;
}
