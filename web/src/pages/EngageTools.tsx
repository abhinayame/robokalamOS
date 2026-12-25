import { Fragment, useEffect, useState } from 'react';
import { api, qs } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, useAction, useFetch, useToast } from '../components/ui';
import { fmtDateTime, fmtNum } from '../format';

/** Phase 43: click-to-chat links and QR codes, WhatsApp form answers, reports, and developer access (API keys, webhooks, Google Sheets). */
function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const toast = useToast();
  return <button className="btn sm" onClick={() => { void navigator.clipboard.writeText(text).then(() => toast('Copied.'), () => undefined); }}>{label}</button>;
}

// ------------------------------------------------------------------ click-to-chat links
export function LinksTab() {
  const { canAny } = useAuth(); const manage = canAny('engage:manage', 'engage:marketing');
  const d = useFetch(() => api.get('/api/engage/wa-links').then((r) => r.data), []); const [edit, setEdit] = useState<any | null>(null); const [qr, setQr] = useState<any | null>(null); const { run, busy } = useAction();
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}><p className="muted small" style={{ margin: 0, flex: 1 }}>A link, QR code or website button that opens WhatsApp with your number and a ready message. Clicks are counted by our short link when someone opens it — not by WhatsApp, and a click does not mean a message was sent.</p>
      {manage && <button className="btn primary" onClick={() => setEdit({})}>＋ New link</button>}</div>
    <Async q={d}>{(x: any) => !x.links.length ? <div className="card"><Empty icon="🔗" title="No click-to-chat links yet">Make one for your website, Instagram bio, posters or a shop counter QR code.</Empty></div> :
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 360px), 1fr))', gap: 12 }}>{x.links.map((l: any) => <div key={l.id} className="card card-pad">
        <div className="row" style={{ gap: 8 }}><b style={{ flex: 1 }}>{l.name}</b>{!l.active && <Badge>Off</Badge>}</div>
        <div className="small muted">+{l.phone}{l.prefill && <> · “{l.prefill.length > 60 ? `${l.prefill.slice(0, 60)}…` : l.prefill}”</>}</div>
        <div className="row wrap" style={{ gap: 6, margin: '8px 0', alignItems: 'center' }}><code className="small" style={{ wordBreak: 'break-all', flex: 1 }}>{l.short_url}</code><Copy text={l.short_url} /></div>
        <div className="row wrap small" style={{ gap: 12 }}><span><b>{fmtNum(l.clicks_30d)}</b> clicks in 30 days</span><span className="muted">{fmtNum(l.clicks)} all time · {fmtNum(l.qr)} by QR · {fmtNum(l.widget_clicks)} by website button</span></div>
        {l.track && <div className="row wrap small" style={{ gap: 8, marginTop: 4 }}><span><b>{fmtNum(l.chats)}</b> chats started (people who sent the message)</span>{l.label && <Badge>🏷 {l.label}</Badge>}{l.opt_in && <Badge tone="ok">Counts as WhatsApp opt-in</Badge>}</div>}
        <div className="row wrap" style={{ gap: 6, marginTop: 10 }}><button className="btn sm" onClick={() => setQr(l)}>QR code & website button</button>
          {manage && <><button className="btn sm" onClick={() => setEdit(l)}>Edit</button><button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete ${l.name}? Printed QR codes and links stop working.`)) void run(async () => { await api.del(`/api/engage/wa-links/${l.id}`); d.reload(); }, 'Deleted.'); }}>Delete</button></>}</div>
      </div>)}</div>}</Async>
    {edit && <LinkForm l={edit} numbers={d.data?.numbers ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); d.reload(); }} />}
    {qr && <QrView l={qr} onClose={() => setQr(null)} />}
  </>;
}
function LinkForm({ l, numbers, onClose, onSaved }: { l: any; numbers: { label: string; display_phone: string }[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: l.name ?? '', phone: l.phone ? `+${l.phone}` : (numbers[0]?.display_phone ?? ''), prefill: l.prefill ?? '', active: l.active ?? true, color: l.widget?.color ?? '#25D366', position: l.widget?.position ?? 'right', greeting: l.widget?.greeting ?? '', track: !!l.track, opt_in: !!l.opt_in, label: l.label ?? '' });
  const { run, busy } = useAction();
  const body = () => ({ name: f.name, phone: f.phone, prefill: f.prefill || null, active: f.active, widget: { color: f.color, position: f.position, greeting: f.greeting || null }, track: f.track, opt_in: f.track && f.opt_in, label: f.track ? f.label.trim() || null : null });
  return <Modal title={l.id ? `Edit ${l.name}` : 'New click-to-chat link'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.length < 2 || f.phone.replace(/\D/g, '').length < 10} onClick={() => void run(async () => { l.id ? await api.put(`/api/engage/wa-links/${l.id}`, body()) : await api.post('/api/engage/wa-links', body()); onSaved(); }, 'Saved.')}>Save</button></>}>
    <Field label="Name" hint="Only for you, e.g. “Website” or “Diwali poster”."><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
    <Field label="WhatsApp number (with country code)"><input className="input" list="wa-numbers" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+91 98765 43210" /><datalist id="wa-numbers">{numbers.map((n) => <option key={n.display_phone} value={n.display_phone}>{n.label}</option>)}</datalist></Field>
    <Field label="Ready message (optional)" hint="Typed in for them; they can change it before sending."><textarea className="input" rows={2} maxLength={500} value={f.prefill} onChange={(e) => setF({ ...f, prefill: e.target.value })} placeholder="Hi! I'd like to know about the robotics classes." /></Field>
    <b className="small">Website button</b>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 140px), 1fr))', gap: 12, marginTop: 6 }}>
      <Field label="Colour"><input className="input" type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></Field>
      <Field label="Side"><select className="input" value={f.position} onChange={(e) => setF({ ...f, position: e.target.value })}><option value="right">Bottom right</option><option value="left">Bottom left</option></select></Field>
    </div>
    <Field label="Greeting bubble (optional)"><input className="input" maxLength={120} value={f.greeting} onChange={(e) => setF({ ...f, greeting: e.target.value })} placeholder="Questions? Chat with us on WhatsApp" /></Field>
    <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.track} onChange={(e) => setF({ ...f, track: e.target.checked })} /> Count the chats it starts (adds a short code like “(ref K7Q2M)” to the ready message)</label>
    {f.track && <>
      <Field label="Label for these contacts (optional)" hint="Put on everyone who messages from this poster, e.g. “Education fair 2027”."><input className="input" maxLength={30} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
      <label className="row" style={{ gap: 6, alignItems: 'flex-start' }}><input type="checkbox" checked={f.opt_in} onChange={(e) => setF({ ...f, opt_in: e.target.checked })} style={{ marginTop: 3 }} /><span>Their first message counts as agreeing to WhatsApp messages. Tick only if the poster says so, e.g. “Scan to get workshop updates on WhatsApp”. Never for someone who replied STOP.</span></label></>}
    <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Link is on</label>
  </Modal>;
}
function QrView({ l, onClose }: { l: any; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(null); const [err, setErr] = useState(false);
  useEffect(() => { let url: string | null = null; api.blobUrl(`/api/engage/wa-links/${l.id}/qr.png?size=600`).then((u) => { url = u; setSrc(u); }, () => setErr(true)); return () => { if (url) URL.revokeObjectURL(url); }; }, [l.id]);
  return <Modal title={l.name} onClose={onClose}>
    <div style={{ textAlign: 'center' }}>{src ? <img src={src} alt={`QR code for ${l.name}`} style={{ width: 240, maxWidth: '100%', borderRadius: 8, background: '#fff' }} /> : err ? <p className="muted">Could not make the QR code.</p> : <p className="muted">Making the QR code…</p>}
      <div><button className="btn sm" style={{ marginTop: 6 }} onClick={() => void api.getFile(`/api/engage/wa-links/${l.id}/qr.png?size=1200`, `whatsapp-${l.code}.png`)}>Download for printing</button></div></div>
    <p className="small muted">Scans are counted as “QR”.</p>
    <Field label="Website button: paste before </body>"><textarea className="input" readOnly rows={2} value={l.widget_snippet} style={{ fontFamily: 'monospace', fontSize: 12 }} /></Field>
    <div className="row wrap" style={{ gap: 6 }}><Copy text={l.widget_snippet} label="Copy code" /><Copy text={l.wa_url} label="Copy direct wa.me link (not counted)" /></div>
  </Modal>;
}

// ------------------------------------------------------------------ WhatsApp form answers
export function FormsTab() {
  const [step, setStep] = useState<string | undefined>(); const d = useFetch(() => api.get(`/api/engage/form-responses${qs({ step_id: step })}`).then((r) => r.data), [step]);
  return <Async q={d}>{(x: any) => !x.forms.length ? <div className="card"><Empty icon="📝" title="No form answers yet">Add a “Form” step to a WhatsApp bot. Every finished form shows up here and can start a workflow (“A WhatsApp form is submitted”).</Empty></div> : <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12, alignItems: 'flex-end' }}>
      <Field label="Form"><select className="input" value={x.step_id ?? ''} onChange={(e) => setStep(e.target.value)}>{x.forms.map((f: any) => <option key={f.step_id} value={f.step_id}>{f.form_name ?? f.step_id} ({fmtNum(f.responses)})</option>)}</select></Field>
      <div style={{ flex: 1 }} /><button className="btn" onClick={() => void api.getFile(`/api/engage/form-responses/export${qs({ step_id: x.step_id })}`, `form-responses-${x.step_id}.csv`)}>⬇ Download CSV</button></div>
    <div className="card"><div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Who</th>{x.fields.map((f: any) => <th key={f.key}>{f.label}</th>)}</tr></thead>
      <tbody>{x.rows.map((r: any) => <tr key={r.id}><td className="small">{fmtDateTime(r.created_at)}</td><td>{r.name ?? ''}<div className="small muted">{r.phone}</div></td>{x.fields.map((f: any) => <td key={f.key}>{String(r.data[f.key] ?? '')}</td>)}</tr>)}</tbody></table></div></div>
  </>}</Async>;
}

// ------------------------------------------------------------------ reports
const day = (d: Date) => d.toISOString().slice(0, 10);
export function ReportsTab() {
  const { canAny } = useAuth(); const manage = canAny('engage:manage', 'engage:marketing');
  const [range, setRange] = useState({ from: day(new Date(Date.now() - 29 * 86_400_000)), to: day(new Date()) });
  const d = useFetch(() => api.get(`/api/engage/report${qs(range)}`).then((r) => r.data), [range.from, range.to]);
  const exp = (format: string) => void api.getFile(`/api/engage/report/export${qs({ ...range, format })}`, `engage-report-${range.from}-to-${range.to}.${format}`);
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12, alignItems: 'flex-end' }}>
      <Field label="From"><input className="input" type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} /></Field>
      <Field label="To"><input className="input" type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} /></Field>
      <div style={{ flex: 1 }} /><div className="row wrap" style={{ gap: 6 }}><button className="btn" onClick={() => exp('csv')}>⬇ CSV</button><button className="btn" onClick={() => exp('xlsx')}>⬇ Excel</button><button className="btn" onClick={() => exp('pdf')}>⬇ PDF</button></div></div>
    <Async q={d}>{(r: any) => <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))', gap: 12 }}>{r.sections.map((s: any) => <div key={s.title} className="card card-pad">
        <b>{s.title}</b>{s.note && <div className="small muted" style={{ marginBottom: 6 }}>{s.note}</div>}
        <table className="t" style={{ marginTop: 6 }}><tbody>{s.rows.map((row: any[]) => <tr key={row[0]}><td>{row[0]}{row[2] && <div className="small muted">{row[2]}</div>}</td><td className="right"><b>{typeof row[1] === 'number' ? fmtNum(row[1]) : row[1]}</b></td></tr>)}</tbody></table></div>)}</div>
      {r.tables.filter((t: any) => t.rows.length).map((t: any) => <div key={t.title} className="card" style={{ marginTop: 12 }}><div className="card-pad" style={{ paddingBottom: 0 }}><b>{t.title}</b></div><div className="table-wrap"><table className="t"><thead><tr>{t.head.map((h: string) => <th key={h}>{h}</th>)}</tr></thead><tbody>{t.rows.map((row: any[], i: number) => <tr key={i}>{row.map((c, k) => <td key={k} className={k ? 'right' : ''}>{typeof c === 'number' ? fmtNum(c) : c}</td>)}</tr>)}</tbody></table></div></div>)}
    </>}</Async>
    <Schedules manage={manage} />
  </>;
}
function Schedules({ manage }: { manage: boolean }) {
  const d = useFetch(() => api.get('/api/engage/report-schedules').then((r) => r.data as any[]), []); const [edit, setEdit] = useState<any | null>(null); const { run, busy } = useAction();
  return <div className="card card-pad" style={{ marginTop: 12 }}>
    <div className="row" style={{ gap: 8 }}><b style={{ flex: 1 }}>Scheduled reports by e-mail</b>{manage && <button className="btn sm primary" onClick={() => setEdit({})}>＋ Schedule</button>}</div>
    <p className="small muted">Sent at 8 am: weekly on Mondays (the past 7 days) or monthly on the 1st (the past month). The e-mail has a download link that works for 14 days.</p>
    <Async q={d}>{(rows) => !rows.length ? <Empty compact icon="📅" title="No scheduled reports" /> : <div className="table-wrap"><table className="t"><thead><tr><th>Name</th><th>How often</th><th>Format</th><th>To</th><th>Next</th><th /></tr></thead>
      <tbody>{rows.map((s) => <tr key={s.id} style={{ opacity: s.active ? 1 : 0.55 }}><td><b>{s.name}</b>{!s.active && <> <Badge>Off</Badge></>}</td><td>{s.frequency === 'weekly' ? 'Weekly' : 'Monthly'}</td><td>{s.format.toUpperCase()}</td><td className="small">{s.recipients.join(', ')}</td><td className="small">{s.active ? fmtDateTime(s.next_at) : '—'}{s.last_sent_at && <div className="muted">last {fmtDateTime(s.last_sent_at)}</div>}</td>
        <td className="right" style={{ whiteSpace: 'nowrap' }}>{manage && <><button className="btn sm" disabled={busy} onClick={() => void run(() => api.post(`/api/engage/report-schedules/${s.id}/send`, {}), 'Sent now (the latest period).')}>Send now</button> <button className="btn sm" onClick={() => setEdit(s)}>Edit</button> <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete ${s.name}?`)) void run(async () => { await api.del(`/api/engage/report-schedules/${s.id}`); d.reload(); }, 'Deleted.'); }}>Delete</button></>}</td></tr>)}</tbody></table></div>}</Async>
    {edit && <ScheduleForm s={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); d.reload(); }} />}
  </div>;
}
function ScheduleForm({ s, onClose, onSaved }: { s: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: s.name ?? 'WhatsApp report', frequency: s.frequency ?? 'weekly', format: s.format ?? 'pdf', recipients: (s.recipients ?? []).join(', '), active: s.active ?? true }); const { run, busy } = useAction();
  const body = () => ({ ...f, recipients: f.recipients.split(/[,\s]+/).filter(Boolean) });
  return <Modal title={s.id ? 'Edit schedule' : 'Schedule a report'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.length < 2 || !f.recipients.includes('@')} onClick={() => void run(async () => { s.id ? await api.put(`/api/engage/report-schedules/${s.id}`, body()) : await api.post('/api/engage/report-schedules', body()); onSaved(); }, 'Saved.')}>Save</button></>}>
    <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <Field label="How often"><select className="input" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })}><option value="weekly">Weekly (Mondays)</option><option value="monthly">Monthly (the 1st)</option></select></Field>
      <Field label="Format"><select className="input" value={f.format} onChange={(e) => setF({ ...f, format: e.target.value })}><option value="pdf">PDF</option><option value="xlsx">Excel</option><option value="csv">CSV</option></select></Field></div>
    <Field label="E-mail to" hint="Up to 10 addresses, separated by commas."><input className="input" value={f.recipients} onChange={(e) => setF({ ...f, recipients: e.target.value })} placeholder="owner@school.in, manager@school.in" /></Field>
    <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> On</label>
  </Modal>;
}

// ------------------------------------------------------------------ developers
const SCOPES: [string, string][] = [['contacts:read', 'Read contacts'], ['contacts:write', 'Add and update contacts'], ['messages:send', 'Send approved templates'], ['orders:read', 'Read orders'], ['orders:write', 'Create orders'], ['events:write', 'Send custom events (start workflows)']];
const HOOK_EVENTS: [string, string][] = [['message.received', 'A message comes in'], ['contact.created', 'A new contact'], ['contact.label_added', 'A label is added'], ['contact.opted_in', 'Opt-in'], ['contact.opted_out', 'Opt-out'], ['conversation.status_changed', 'A chat is opened or closed'], ['campaign.link_clicked', 'A campaign link is clicked'], ['order.created', 'An order is placed'], ['order.paid', 'An order is paid'], ['form.submitted', 'A WhatsApp form is submitted'], ['custom', 'Custom events']];
export function DevelopersTab() {
  const { canAny } = useAuth();
  if (!canAny('engage:manage', 'engage:developer')) return <div className="card"><Empty icon="🔒" title="Only managers can see developer settings" /></div>;
  return <><ApiKeys /><Webhooks /></>;
}
function Shown({ title, value, note, onClose }: { title: string; value: string; note: string; onClose: () => void }) {
  return <Modal title={title} onClose={onClose} footer={<button className="btn primary" onClick={onClose}>I have copied it</button>}>
    <div className="alert warn" style={{ marginBottom: 10 }}>{note}</div>
    <div className="row" style={{ gap: 6 }}><input className="input" readOnly value={value} style={{ fontFamily: 'monospace' }} onFocus={(e) => e.target.select()} /><Copy text={value} /></div>
  </Modal>;
}
function ApiKeys() {
  const d = useFetch(() => api.get('/api/engage/dev/api-keys').then((r) => r.data as any[]), []); const [adding, setAdding] = useState(false); const [shown, setShown] = useState<string | null>(null); const { run, busy } = useAction();
  const base = `${location.origin}/api/v1`;
  return <div className="card card-pad" style={{ marginBottom: 12 }}>
    <div className="row" style={{ gap: 8 }}><b style={{ flex: 1 }}>API keys</b><button className="btn sm primary" onClick={() => setAdding(true)}>＋ New key</button></div>
    <p className="small muted">For your own systems. Send <code>Authorization: Bearer &lt;key&gt;</code> to <code>{base}</code> — /contacts, /messages/template, /orders, /events. Each key can do only what you tick. Keep keys on a server, never in a website or app.</p>
    <Async q={d}>{(rows) => !rows.length ? <Empty compact icon="🔑" title="No API keys" /> : <div className="table-wrap"><table className="t"><thead><tr><th>Name</th><th>Key</th><th>Can</th><th>Last used</th><th /></tr></thead>
      <tbody>{rows.map((k) => <tr key={k.id} style={{ opacity: k.revoked_at ? 0.5 : 1 }}><td><b>{k.name}</b><div className="small muted">{k.created_by_name ?? ''} · {fmtDateTime(k.created_at)}</div></td><td><code>{k.prefix}…</code></td><td className="small">{k.scopes.join(', ')}</td>
        <td className="small">{k.revoked_at ? <Badge tone="bad">Revoked</Badge> : k.last_used_at ? fmtDateTime(k.last_used_at) : 'Never'}</td>
        <td className="right">{!k.revoked_at && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Revoke ${k.name}? Anything using it stops working at once.`)) void run(async () => { await api.del(`/api/engage/dev/api-keys/${k.id}`); d.reload(); }, 'Revoked.'); }}>Revoke</button>}</td></tr>)}</tbody></table></div>}</Async>
    {adding && <KeyForm onClose={() => setAdding(false)} onSaved={(key) => { setAdding(false); setShown(key); d.reload(); }} />}
    {shown && <Shown title="Your new API key" value={shown} note="Copy this key now. It is stored only as a fingerprint and cannot be shown again." onClose={() => setShown(null)} />}
  </div>;
}
function KeyForm({ onClose, onSaved }: { onClose: () => void; onSaved: (key: string) => void }) {
  const [name, setName] = useState(''); const [scopes, setScopes] = useState<string[]>(['contacts:read']); const { run, busy } = useAction();
  return <Modal title="New API key" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || name.trim().length < 2 || !scopes.length} onClick={() => void run(async () => { const r = await api.post('/api/engage/dev/api-keys', { name, scopes }); onSaved(r.data.key); })}>Create key</button></>}>
    <Field label="Name" hint="What uses it, e.g. “Website enquiry form”."><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
    <b className="small">It can</b>
    {SCOPES.map(([v, l]) => <label key={v} className="row" style={{ gap: 6, margin: '4px 0' }}><input type="checkbox" checked={scopes.includes(v)} onChange={(e) => setScopes(e.target.checked ? [...scopes, v] : scopes.filter((s) => s !== v))} /> {l} <code className="small muted">{v}</code></label>)}
  </Modal>;
}
function Webhooks() {
  const d = useFetch(() => api.get('/api/engage/dev/webhooks').then((r) => r.data as any[]), []); const [edit, setEdit] = useState<any | null>(null); const [log, setLog] = useState<any | null>(null); const [shown, setShown] = useState<string | null>(null); const { run, busy } = useAction();
  const toast = useToast();
  return <div className="card card-pad">
    <div className="row" style={{ gap: 8 }}><b style={{ flex: 1 }}>Webhooks and Google Sheets</b><button className="btn sm primary" onClick={() => setEdit({})}>＋ New</button></div>
    <p className="small muted">Send chosen events to your server (HTTPS POST, signed with <code>X-Robokalam-Signature: t=…,v1=HMAC-SHA256(secret, t.body)</code>), or add a row to a Google Sheet. Failed deliveries are retried after 1, 5, 30, 120 and 360 minutes; every attempt is in the log.</p>
    <Async q={d}>{(rows) => !rows.length ? <Empty compact icon="🪝" title="No webhooks" /> : <div className="table-wrap"><table className="t"><thead><tr><th>Name</th><th>Sends to</th><th>Events</th><th>Deliveries</th><th /></tr></thead>
      <tbody>{rows.map((h) => <tr key={h.id} style={{ opacity: h.active ? 1 : 0.55 }}><td><b>{h.name}</b>{!h.active && <> <Badge>Off</Badge></>}<div className="small muted">{h.kind === 'http' ? 'HTTPS' : 'Google Sheets'}</div></td>
        <td className="small" style={{ wordBreak: 'break-all' }}>{h.kind === 'http' ? h.url : `Sheet ${h.sheet_id.slice(0, 10)}… / ${h.sheet_tab}`}{h.secret_hint && <div className="muted">secret {h.secret_hint}</div>}{h.service_account && <div className="muted">as {h.service_account}</div>}</td>
        <td className="small">{h.events.join(', ')}</td>
        <td className="small">{h.delivered > 0 && <Badge tone="ok">{fmtNum(h.delivered)} sent</Badge>} {!h.delivered && !h.pending && !h.dead && <span className="muted">None yet</span>} {h.pending > 0 && <Badge tone="info">{fmtNum(h.pending)} retrying</Badge>} {h.dead > 0 && <Badge tone="bad">{fmtNum(h.dead)} failed</Badge>}</td>
        <td className="right" style={{ whiteSpace: 'nowrap' }}><button className="btn sm" disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/engage/dev/webhooks/${h.id}/test`, {}); d.reload(); const x = r.data; if (x.status === 'delivered') toast(`Delivered (${x.response_status ?? 'OK'}, ${x.ms} ms).`); else throw new Error(`Not delivered: ${x.error ?? `HTTP ${x.response_status}`}. It will be retried.`); })}>Test</button> <button className="btn sm" onClick={() => setLog(h)}>Log</button> <button className="btn sm" onClick={() => setEdit(h)}>Edit</button>
          {h.kind === 'http' && <> <button className="btn sm" disabled={busy} onClick={() => { if (confirm('Make a new signing secret? The old one stops working at once.')) void run(async () => { const r = await api.post(`/api/engage/dev/webhooks/${h.id}/rotate`, {}); setShown(r.data.signing_secret); d.reload(); }); }}>New secret</button></>}
          {' '}<button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete ${h.name}?`)) void run(async () => { await api.del(`/api/engage/dev/webhooks/${h.id}`); d.reload(); }, 'Deleted.'); }}>Delete</button></td></tr>)}</tbody></table></div>}</Async>
    {edit && <HookForm h={edit} onClose={() => setEdit(null)} onSaved={(secret) => { setEdit(null); d.reload(); if (secret) setShown(secret); }} />}
    {log && <DeliveryLog h={log} onClose={() => { setLog(null); d.reload(); }} />}
    {shown && <Shown title="Signing secret" value={shown} note="Copy the signing secret now. Use it to check the X-Robokalam-Signature header; only a hint is shown later." onClose={() => setShown(null)} />}
  </div>;
}
function HookForm({ h, onClose, onSaved }: { h: any; onClose: () => void; onSaved: (secret: string | null) => void }) {
  const [f, setF] = useState({ name: h.name ?? '', kind: h.kind ?? 'http', url: h.url ?? '', events: (h.events ?? ['order.paid']) as string[], sheet_id: h.sheet_id ?? '', sheet_tab: h.sheet_tab ?? 'Sheet1', service_account: '', active: h.active ?? true });
  const { run, busy } = useAction();
  const sheetId = (v: string) => v.match(/\/d\/([A-Za-z0-9_-]{20,})/)?.[1] ?? v.trim();
  const body = () => ({ name: f.name, kind: f.kind, events: f.events, active: f.active, ...(f.kind === 'http' ? { url: f.url } : { sheet_id: f.sheet_id, sheet_tab: f.sheet_tab, service_account: f.service_account || null }) });
  return <Modal wide title={h.id ? `Edit ${h.name}` : 'New webhook'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.trim().length < 2 || !f.events.length} onClick={() => void run(async () => { if (h.id) { await api.put(`/api/engage/dev/webhooks/${h.id}`, body()); onSaved(null); } else { const r = await api.post('/api/engage/dev/webhooks', body()); onSaved(r.data.signing_secret); } }, 'Saved.')}>Save</button></>}>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 12 }}>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Send to"><select className="input" disabled={!!h.id} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="http">My server (HTTPS)</option><option value="google_sheets">A Google Sheet</option></select></Field></div>
    {f.kind === 'http' ? <Field label="Address"><input className="input" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value.trim() })} placeholder="https://example.com/hooks/robokalam" /></Field> : <>
      <Field label="Spreadsheet" hint="Paste its address or id."><input className="input" value={f.sheet_id} onChange={(e) => setF({ ...f, sheet_id: sheetId(e.target.value) })} /></Field>
      <Field label="Sheet (tab) name"><input className="input" value={f.sheet_tab} onChange={(e) => setF({ ...f, sheet_tab: e.target.value })} /></Field>
      <Field label={h.id ? 'Service account key (leave empty to keep the current one)' : 'Google service account key (JSON)'} hint="Create one in Google Cloud with the Sheets API on, then share the spreadsheet with its e-mail address as an editor. Stored encrypted."><textarea className="input" rows={3} value={f.service_account} onChange={(e) => setF({ ...f, service_account: e.target.value })} style={{ fontFamily: 'monospace', fontSize: 12 }} /></Field>
      <p className="small muted" style={{ marginTop: 0 }}>Each event adds a row: time, event, phone, then the details.</p></>}
    <b className="small">Events</b>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: '2px 12px', margin: '6px 0 10px' }}>{HOOK_EVENTS.map(([v, l]) => <label key={v} className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.events.includes(v)} onChange={(e) => setF({ ...f, events: e.target.checked ? [...f.events, v] : f.events.filter((x) => x !== v) })} /> {l}</label>)}</div>
    <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> On</label>
  </Modal>;
}
const DST: Record<string, [string, string]> = { delivered: ['Delivered', 'ok'], pending: ['Retrying', 'info'], dead: ['Failed', 'bad'] };
function DeliveryLog({ h, onClose }: { h: any; onClose: () => void }) {
  const [status, setStatus] = useState(''); const d = useFetch(() => api.get(`/api/engage/dev/webhooks/${h.id}/deliveries${qs({ status: status || undefined })}`).then((r) => r.data as any[]), [status]); const { run, busy } = useAction();
  const [open, setOpen] = useState<number | null>(null);
  return <Modal wide title={`Deliveries: ${h.name}`} onClose={onClose}>
    <Field label="Show"><select className="input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All (latest 100)</option><option value="delivered">Delivered</option><option value="pending">Retrying</option><option value="dead">Failed</option></select></Field>
    <Async q={d}>{(rows) => !rows.length ? <Empty compact icon="🪝" title="Nothing here yet" /> : <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Event</th><th>Status</th><th>Tries</th><th>Answer</th><th /></tr></thead>
      <tbody>{rows.map((x) => <Fragment key={x.id}><tr style={{ cursor: 'pointer' }} onClick={() => setOpen(open === x.id ? null : x.id)}><td className="small">{fmtDateTime(x.created_at)}</td><td><code>{x.event}</code></td><td><Badge tone={DST[x.status]?.[1]}>{DST[x.status]?.[0] ?? x.status}</Badge>{x.status === 'pending' && x.attempts > 0 && <div className="small muted">next {fmtDateTime(x.next_at)}</div>}</td><td>{x.attempts}</td>
        <td className="small">{x.response_status ? `HTTP ${x.response_status}` : ''}{x.ms != null && ` · ${x.ms} ms`}{x.error && <div className="muted">{x.error}</div>}</td>
        <td className="right">{x.status !== 'delivered' && <button className="btn sm" disabled={busy} onClick={(e) => { e.stopPropagation(); void run(async () => { await api.post(`/api/engage/dev/deliveries/${x.id}/retry`, {}); d.reload(); }, 'Tried again.'); }}>Retry now</button>}</td></tr>
        {open === x.id && <tr key={`${x.id}-p`}><td colSpan={6}><pre className="small" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 }}>{(() => { try { return JSON.stringify(typeof x.payload === 'string' ? JSON.parse(x.payload) : x.payload, null, 2); } catch { return String(x.payload); } })()}</pre>{x.response_body && <><b className="small">Answer</b><pre className="small" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: 0 }}>{x.response_body}</pre></>}</td></tr>}</Fragment>)}</tbody></table></div>}</Async>
  </Modal>;
}

