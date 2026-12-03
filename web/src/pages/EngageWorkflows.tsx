import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type Edge, type EdgeChangeset, type Node, type NodeChangeset, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Tabs, useAction, useFetch, useToast } from '../components/ui';
import { fmtDateTime, fmtNum } from '../format';
import { IntegrationFields, integrationPreview, useRefs } from './botSteps';

/** Phase 41: workflows (Engage → Workflows): list, dead-letter list, recent events, secrets, and the canvas builder with runs and logs. */
export const EVENTS: [string, string, string][] = [
  ['message.received', '💬 A message arrives', 'Match a word (optional)'], ['contact.created', '🆕 A new contact', 'From a chat, a form or added by hand'],
  ['contact.label_added', '🏷 A label is added', 'Pick the label'], ['contact.opted_in', '✅ Someone opts in', ''], ['contact.opted_out', '🚫 Someone opts out', ''],
  ['conversation.status_changed', '📥 A chat changes status', 'Open, pending or resolved'], ['campaign.link_clicked', '🔗 A campaign link is clicked', ''],
  ['order.created', '🛒 An order is placed', 'From the team, a WhatsApp cart, the API or your store'], ['order.paid', '💳 An order is paid', 'Confirmed by the payment provider or store'],
  ['form.submitted', '📝 A WhatsApp form is submitted', ''],
  ['custom', '🧩 A custom event', 'Sent by another system through the API'],
];
const EV = Object.fromEntries(EVENTS.map(([k, l]) => [k, l]));
const RUN: Record<string, [string, string]> = { running: ['Running', 'info'], waiting: ['Waiting', 'info'], completed: ['Done', 'ok'], failed: ['Failed', 'bad'], dead: ['Dead letter', 'bad'], cancelled: ['Cancelled', ''] };
const RunChip = ({ s }: { s: string }) => <Badge tone={RUN[s]?.[1] ?? ''}>{RUN[s]?.[0] ?? s}</Badge>;
const mask = (p: string) => p.replace(/\d(?=\d{4})/g, '•');
const matchText = (m: any) => (!m ? '' : [m.keyword && `says “${m.keyword}”`, m.label && `label ${m.label}`, m.status && `→ ${m.status}`, m.name && `“${m.name}”`].filter(Boolean).join(', '));

export function WorkflowsTab() {
  const { canAny } = useAuth(); const manage = canAny('engage:manage', 'engage:marketing');
  const [tab, setTab] = useState<'list' | 'dead' | 'events' | 'secrets'>('list');
  return <>
    <Tabs tabs={[{ id: 'list' as const, label: 'Workflows' }, { id: 'dead' as const, label: 'Dead letter' }, { id: 'events' as const, label: 'Recent events' }, { id: 'secrets' as const, label: 'Secrets' }]} value={tab} onChange={setTab} />
    <div style={{ marginTop: 12 }}>{tab === 'list' && <WorkflowList manage={manage} />}{tab === 'dead' && <DeadLetter manage={manage} />}{tab === 'events' && <Events manage={manage} />}{tab === 'secrets' && <Secrets manage={manage} />}</div>
  </>;
}

function WorkflowList({ manage }: { manage: boolean }) {
  const nav = useNavigate(); const [open, setOpen] = useState(false);
  const q = useFetch(() => api.get('/api/engage/workflows').then((r) => r.data as any[]), []);
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}><p className="muted small" style={{ margin: 0, flex: 1 }}>A workflow starts when something happens to a contact, then waits, branches, sends templates, updates the contact, calls your other systems and e-mails your team. Each person goes through it at most once at a time.</p>
      {manage && <button className="btn primary" onClick={() => setOpen(true)}>＋ New workflow</button>}</div>
    <div className="card"><Async q={q}>{(d) => !d.length ? <Empty icon="🧭" title="No workflows yet">For example: when the label “vip” is added, send the VIP template, wait for a reply, then tell your CRM.</Empty> :
      <div className="table-wrap"><table className="t">
        <thead><tr><th>Workflow</th><th>Starts when</th><th>Status</th><th className="right">In progress</th><th className="right">Done</th><th className="right">Problems</th><th>Published</th></tr></thead>
        <tbody>{d.map((w) => <tr key={w.id}>
          <td><Link to={`/engage/workflows/${w.id}`}><b>{w.name}</b></Link>{w.has_draft && <> <Badge tone="warn">Draft changes</Badge></>}{w.description && <div className="muted small">{w.description}</div>}</td>
          <td>{EV[w.trigger_event] ?? w.trigger_event}<div className="muted small">{matchText(w.trigger_match)}</div></td>
          <td><Badge tone={w.status === 'active' ? 'ok' : w.status === 'paused' ? 'warn' : ''}>{w.status === 'active' ? 'Live' : w.status === 'paused' ? 'Paused' : 'Not published'}</Badge></td>
          <td className="right">{fmtNum(w.live)}</td><td className="right">{fmtNum(w.completed)}</td><td className="right">{w.problems ? <Badge tone="bad">{w.problems}</Badge> : '—'}</td>
          <td>{w.published_at ? <>{fmtDateTime(w.published_at)}<div className="muted small">version {w.version}</div></> : '—'}</td></tr>)}</tbody></table></div>}</Async></div>
    {open && <NewWorkflow onClose={() => setOpen(false)} onMade={(id) => nav(`/engage/workflows/${id}`)} />}
  </>;
}

function NewWorkflow({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const [name, setName] = useState(''); const [ev, setEv] = useState('contact.label_added'); const { run, busy } = useAction();
  return <Modal title="New workflow" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || name.trim().length < 2} onClick={() => void run(async () => { const r = await api.post('/api/engage/workflows', { name: name.trim(), trigger_event: ev, reentry: 'once', draft: { nodes: [{ id: 'start', type: 'end', pos: { x: 0, y: 0 } }] } }); onMade(r.data.id); })}>Create</button></>}>
    <Field label="Name"><input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Welcome new VIPs" /></Field>
    <Field label="Starts when"><select className="input" value={ev} onChange={(e) => setEv(e.target.value)}>{EVENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
  </Modal>;
}

function DeadLetter({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/engage/workflow-dead-letter').then((r) => r.data as any[]), []); const { run, busy } = useAction(); const [show, setShow] = useState<string | null>(null);
  return <div className="card"><div className="card-pad" style={{ paddingBottom: 0 }}><p className="muted small" style={{ margin: 0 }}>Runs that stopped on an error: a call kept failing after 3 retries (1, 5 and 15 minutes apart), or a step could not be done. Fix the cause, then retry from the step that failed, or cancel.</p></div>
    <Async q={q}>{(d) => !d.length ? <Empty compact icon="✅" title="Nothing stuck" /> : <div className="table-wrap"><table className="t">
      <thead><tr><th>Workflow</th><th>Contact</th><th>Status</th><th>Step</th><th>Error</th><th>When</th><th /></tr></thead>
      <tbody>{d.map((r) => <tr key={r.id}><td><Link to={`/engage/workflows/${r.workflow_id}`}>{r.workflow}</Link></td><td>{r.name ?? ''} <span className="muted small">{mask(r.phone)}</span></td><td><RunChip s={r.status} /></td><td><code>{r.step_id ?? '—'}</code></td><td className="small">{r.last_error}</td><td className="small">{fmtDateTime(r.finished_at)}</td>
        <td className="right" style={{ whiteSpace: 'nowrap' }}><button className="btn sm" onClick={() => setShow(r.id)}>Log</button>{manage && <> <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/engage/workflow-runs/${r.id}/retry`, {}); q.reload(); }, 'Retrying from the failed step.')}>Retry</button> <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/engage/workflow-runs/${r.id}/cancel`, {}); q.reload(); }, 'Cancelled.')}>Cancel</button></>}</td></tr>)}</tbody></table></div>}</Async>
    {show && <RunLog id={show} onClose={() => setShow(null)} />}</div>;
}

function Events({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/engage/workflow-events').then((r) => r.data as any[]), []); const [open, setOpen] = useState(false);
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}><p className="muted small" style={{ margin: 0, flex: 1 }}>The last 100 events that could start or wake a workflow (recorded only while you have live workflows). Other systems can send custom events with <code>POST /api/engage/workflow-events</code>.</p>
      {manage && <button className="btn" onClick={() => setOpen(true)}>Send a custom event</button>}</div>
    <div className="card"><Async q={q}>{(d) => !d.length ? <Empty compact icon="🧩" title="No events yet" /> : <div className="table-wrap"><table className="t">
      <thead><tr><th>When</th><th>Event</th><th>Contact</th><th>Details</th><th>Handled</th></tr></thead>
      <tbody>{d.map((e) => <tr key={e.id}><td className="small">{fmtDateTime(e.created_at)}</td><td>{EV[e.type] ?? e.type}</td><td className="small">{e.phone ? mask(e.phone) : '—'}</td>
        <td className="small">{Object.entries(e.data ?? {}).slice(0, 4).map(([k, v]) => `${k}: ${String(v).slice(0, 40)}`).join(' · ')}</td><td>{e.processed_at ? '✓' : <Badge tone="warn">Queued</Badge>}</td></tr>)}</tbody></table></div>}</Async></div>
    {open && <CustomEvent onClose={() => { setOpen(false); q.reload(); }} />}
  </>;
}
function CustomEvent({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('payment_received'); const [phone, setPhone] = useState(''); const { run, busy } = useAction();
  return <Modal title="Send a custom event" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button><button className="btn primary" disabled={busy || !phone || !name} onClick={() => void run(async () => { await api.post('/api/engage/workflow-events', { name, phone }); onClose(); }, 'Event sent.')}>Send</button></>}>
    <Field label="Event name" hint="Workflows that start on (or wait for) a custom event with this name react to it."><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
    <Field label="Contact's mobile number"><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98765 43210" /></Field>
  </Modal>;
}

function Secrets({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/engage/workflow-secrets').then((r) => r.data as any[]), []); const { run, busy } = useAction();
  const [name, setName] = useState(''); const [value, setValue] = useState('');
  return <div className="card card-pad">
    <p className="muted small" style={{ marginTop: 0 }}>Keys for your other systems. Use them in API request headers as <code>{'{{secret.NAME}}'}</code>, or to sign webhooks. They are stored encrypted and never shown again; only the first and last characters are kept for reference.</p>
    <Async q={q}>{(d) => !d.length ? <Empty compact icon="🔐" title="No secrets yet" /> : <div className="table-wrap"><table className="t"><thead><tr><th>Name</th><th>Value</th><th>Updated</th><th /></tr></thead>
      <tbody>{d.map((s) => <tr key={s.name}><td><code>{s.name}</code></td><td className="muted">{s.hint}</td><td className="small">{fmtDateTime(s.updated_at)}</td><td className="right">{manage && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete ${s.name}? Steps that use it will fail.`)) void run(async () => { await api.del(`/api/engage/workflow-secrets/${s.name}`); q.reload(); }, 'Deleted.'); }}>Delete</button>}</td></tr>)}</tbody></table></div>}</Async>
    {manage && <div className="row wrap" style={{ gap: 8, marginTop: 12, alignItems: 'flex-end' }}>
      <Field label="Name"><input className="input" style={{ width: 180 }} value={name} onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))} placeholder="CRM_TOKEN" /></Field>
      <Field label="Value"><input className="input" style={{ width: 260 }} type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} /></Field>
      <button className="btn primary" disabled={busy || !name || !value} onClick={() => void run(async () => { await api.put('/api/engage/workflow-secrets', { name, value }); setName(''); setValue(''); q.reload(); }, 'Secret saved.')}>Save secret</button></div>}
  </div>;
}

function RunLog({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/engage/workflow-runs/${id}`).then((r) => r.data), [id]);
  return <Modal wide title="Run log" onClose={onClose}><Async q={q}>{(r) => <>
    <p style={{ marginTop: 0 }}><b>{r.workflow}</b> · {r.name ?? ''} <span className="muted">{mask(r.phone)}</span> · <RunChip s={r.status} /> · version {r.version}</p>
    {r.last_error && <div className="alert bad" style={{ marginBottom: 10 }}>{r.last_error}</div>}
    <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Step</th><th>What</th><th>Details</th></tr></thead>
      <tbody>{r.logs.map((l: any, k: number) => <tr key={k}><td className="small" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(l.at)}</td><td><code>{l.step_id ?? ''}</code></td><td><Badge tone={['error', 'dead'].includes(l.kind) ? 'bad' : l.kind === 'retry' ? 'warn' : l.kind === 'done' ? 'ok' : ''}>{l.kind}</Badge></td><td className="small">{l.detail}</td></tr>)}</tbody></table></div>
    {Object.keys(r.vars ?? {}).length > 0 && <details style={{ marginTop: 10 }}><summary className="small">Variables</summary><div className="small" style={{ marginTop: 6 }}>{Object.entries(r.vars).filter(([k]) => !k.startsWith('contact.')).map(([k, v]) => <div key={k}><code>{k}</code> = {String(v)}</div>)}</div></details>}
  </>}</Async></Modal>;
}

// ------------------------------------------------------------------ the builder
type WNode = { id: string; type: string; name?: string | null; pos?: { x: number; y: number } | null; next?: string | null; error_next?: string | null; timeout_next?: string | null; else_next?: string | null; rules?: any[]; [k: string]: any };
const NODE_TYPES: [string, string, string, string][] = [
  ['send_template', '🧾', 'Send template', 'An approved WhatsApp template'], ['send_text', '💬', 'Send message', 'Only within 24 h of their last message'],
  ['wait', '⏱', 'Wait', 'Minutes, hours or days'], ['wait_for', '⏳', 'Wait for event', 'A reply, a label, a click… or time out'],
  ['condition', '🔀', 'Condition', 'Branch on labels, fields, answers'], ['add_label', '🏷', 'Add label', ''], ['remove_label', '🧹', 'Remove label', ''],
  ['set_field', '✏️', 'Update contact', 'Name, e-mail, city, custom field'], ['assign_team', '🧑‍🤝‍🧑', 'Assign team', 'Route the chat'], ['set_status', '📥', 'Chat status', 'Open, pending, resolved; priority'],
  ['http', '🔌', 'API request', 'Call another system, save the answer'], ['email', '✉️', 'E-mail', ''], ['start_bot', '🤖', 'Start a bot', 'Within 24 h of their last message'], ['end', '🏁', 'End', ''],
];
const NICON = Object.fromEntries(NODE_TYPES.map(([t, i]) => [t, i])); const NLABEL = Object.fromEntries(NODE_TYPES.map(([t, , l]) => [t, l]));
const FIELDS: [string, string][] = [['label', 'Has label'], ['consent', 'Consent'], ['window_open', '24-hour window open'], ['contact.name', 'Name'], ['contact.email', 'E-mail'], ['contact.city', 'City'], ['var.http_status', 'Last API status'], ['event.text', 'Message text']];
const OPS: [string, string][] = [['is', 'is'], ['is_not', 'is not'], ['contains', 'contains'], ['is_set', 'is filled in'], ['not_set', 'is empty'], ['gt', '>'], ['lt', '<'], ['has', 'has'], ['not_has', 'does not have']];
function blank(type: string, nodes: WNode[], pos: { x: number; y: number }): WNode {
  let n = nodes.length + 1; while (nodes.some((x) => x.id === `${type}_${n}`)) n++; const id = `${type}_${n}`;
  const b: Record<string, any> = {
    send_template: { template_id: '', params: [], next: null, error_next: null }, send_text: { text: 'Hi {name}!', next: null, error_next: null }, wait: { minutes: 60, next: null },
    wait_for: { event: 'message.received', match: null, timeout_minutes: 1440, next: null, timeout_next: null }, condition: { rules: [{ field: 'label', op: 'has', value: '', next: null }], else_next: null },
    add_label: { label: '', next: null }, remove_label: { label: '', next: null }, set_field: { field: 'name', value: '', next: null }, assign_team: { team_id: '', auto: true, next: null },
    set_status: { status: 'open', priority: null, next: null }, http: { method: 'POST', url: 'https://', headers: [], body: null, save: [], sign_with: null, next: null, error_next: null },
    email: { to: 'assignee', subject: 'Workflow: {contact.name}', body: '{contact.name} ({phone}) reached this step.', next: null, error_next: null }, start_bot: { flow_id: '', next: null }, end: {},
  };
  return { id, type, name: NLABEL[type], pos, ...b[type] };
}
const outs = (n: WNode): [string, string, string | null | undefined][] => n.type === 'end' ? [] : n.type === 'condition'
  ? [...(n.rules ?? []).map((r: any, k: number) => [`r${k}`, `If ${FIELDS.find(([f]) => f === r.field)?.[1] ?? r.field} ${OPS.find(([o]) => o === r.op)?.[1] ?? r.op} ${r.value ?? ''}`, r.next] as [string, string, string | null]), ['else', 'Otherwise', n.else_next]]
  : [['next', n.type === 'wait_for' ? 'When it happens' : 'Then', n.next], ...(n.type === 'wait_for' ? [['timeout', 'If it times out', n.timeout_next]] as any : []), ...('error_next' in n ? [['err', 'If it fails', n.error_next]] as any : [])];
const link = (n: WNode, h: string | null | undefined, to: string | null): WNode => h === 'next' ? { ...n, next: to } : h === 'err' ? { ...n, error_next: to } : h === 'timeout' ? { ...n, timeout_next: to } : h === 'else' ? { ...n, else_next: to }
  : { ...n, rules: (n.rules ?? []).map((r: any, k: number) => (`r${k}` === h ? { ...r, next: to } : r)) };
const unlinkAll = (nodes: WNode[], gone: string) => nodes.filter((n) => n.id !== gone).map((n) => { let x = n; for (const [h, , t] of outs(n)) if (t === gone) x = link(x, h, null); return x; });

type ND = { n: WNode; start: boolean; names: any };
function WfNode({ data, selected }: NodeProps<Node<ND>>) {
  const n = data.n;
  const text = ['http', 'send_template', 'set_field', 'assign_team', 'email'].includes(n.type) ? integrationPreview(n, data.names)
    : n.type === 'send_text' ? n.text : n.type === 'wait' ? `Waits ${n.minutes >= 1440 && n.minutes % 1440 === 0 ? `${n.minutes / 1440} day(s)` : n.minutes >= 60 && n.minutes % 60 === 0 ? `${n.minutes / 60} hour(s)` : `${n.minutes} min`}`
    : n.type === 'wait_for' ? `${EV[n.event] ?? n.event}${matchText(n.match) ? ` (${matchText(n.match)})` : ''}\nfor up to ${Math.round(n.timeout_minutes / 60)} h`
    : n.type === 'add_label' ? `+ ${n.label}` : n.type === 'remove_label' ? `− ${n.label}` : n.type === 'set_status' ? [n.status, n.priority].filter(Boolean).join(', ') : n.type === 'start_bot' ? (data.names.bots?.[n.flow_id] ?? 'choose a bot') : '';
  return <div className={`rk-node ${selected ? 'sel' : ''}`} style={{ minWidth: 220 }}>
    {!data.start && <Handle type="target" position={Position.Left} className="rk-h in" />}
    <div className="rk-node-head"><span>{NICON[n.type]}</span><b>{n.name || NLABEL[n.type]}</b>{data.start && <span className="rk-node-start">▶ Start</span>}</div>
    {text && <div className="rk-node-text">{text}</div>}
    <div className="rk-node-opts">{outs(n).map(([h, label, t]) => <div key={h} className={`rk-node-opt ${h === 'next' || h === 'else' ? 'next' : 'rule'}`}><span>{label}</span><Handle type="source" id={h} position={Position.Right} className={`rk-h out ${t ? 'linked' : ''}`} /></div>)}</div>
    {n.type === 'end' && <div className="rk-node-meta">🏁 The run ends here</div>}
  </div>;
}
const wfTypes = { wf: WfNode };
const EDGE: Record<string, any> = { err: { stroke: '#e5484d', strokeDasharray: '6 4' }, timeout: { stroke: '#ff9f1c', strokeDasharray: '6 4' }, else: { stroke: '#ff9f1c', strokeDasharray: '6 4' } };

export function WorkflowBuilder() {
  const { id = '' } = useParams(); const { canAny } = useAuth(); const manage = canAny('engage:manage', 'engage:marketing'); const toast = useToast();
  const q = useFetch(() => api.get(`/api/engage/workflows/${id}`).then((r) => r.data), [id]);
  const [w, setW] = useState<any>(null); const [dirty, setDirty] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [tab, setTab] = useState<'build' | 'runs'>('build'); const [start, setStart] = useState(false);
  useEffect(() => { if (q.data) { setW({ ...q.data, nodes: (q.data.draft_definition ?? q.data.definition).nodes }); setDirty(false); } }, [q.data]);
  if (!w) return <div className="card card-pad">{q.error ? friendly(q.error) : 'Loading…'}</div>;
  const set = (p: any) => { setW((c: any) => ({ ...c, ...p })); setDirty(true); };
  const body = () => ({ name: w.name, description: w.description || null, trigger_event: w.trigger_event, trigger_match: w.trigger_match && Object.values(w.trigger_match).some(Boolean) ? w.trigger_match : null, reentry: w.reentry, reentry_days: w.reentry === 'after_days' ? Number(w.reentry_days) || 1 : null, draft: { nodes: w.nodes } });
  const act = async (fn: () => Promise<unknown>, msg: string) => { setBusy(true); setErr(''); try { await fn(); toast(msg); q.reload(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const live = w.status === 'active';
  return <div className="rkf-admin">
    <div className="row wrap" style={{ gap: 8, alignItems: 'center', marginBottom: 10 }}>
      <Link className="btn sm" to="/engage/workflows">← Workflows</Link>
      <input className="input" style={{ fontWeight: 700, fontSize: 17, maxWidth: 320 }} value={w.name} disabled={!manage} onChange={(e) => set({ name: e.target.value })} aria-label="Workflow name" />
      <Badge tone={live ? 'ok' : w.status === 'paused' ? 'warn' : ''}>{live ? `Live · v${w.version}` : w.status === 'paused' ? `Paused · v${w.version}` : 'Not published'}</Badge>
      {(w.has_draft || dirty) && <Badge tone="warn">{dirty ? 'Unsaved changes' : 'Draft (not live yet)'}</Badge>}
      <div style={{ flex: 1 }} />
      <Tabs tabs={[{ id: 'build' as const, label: 'Build' }, { id: 'runs' as const, label: 'Runs' }]} value={tab} onChange={setTab} />
      {manage && <>
        <button className="btn sm" disabled={busy || !dirty} onClick={() => void act(() => api.put(`/api/engage/workflows/${id}`, body()), 'Draft saved. The live version is unchanged.')}>Save draft</button>
        <button className="btn sm primary" disabled={busy || (!dirty && !w.has_draft)} onClick={() => void act(async () => { await api.put(`/api/engage/workflows/${id}`, body()); await api.post(`/api/engage/workflows/${id}/publish`, {}); }, 'Published.')}>Publish</button>
        {w.has_draft && !dirty && <button className="btn sm" disabled={busy} onClick={() => { if (confirm('Throw away the draft?')) void act(() => api.del(`/api/engage/workflows/${id}/draft`), 'Draft discarded.'); }}>Discard draft</button>}
        {w.version > 0 && <button className="btn sm" disabled={busy} onClick={() => void act(() => api.post(`/api/engage/workflows/${id}/status`, { status: live ? 'paused' : 'active' }), live ? 'Paused: runs wait where they are.' : 'Live again.')}>{live ? 'Pause' : 'Resume'}</button>}
        {w.version > 0 && <button className="btn sm" onClick={() => setStart(true)}>▶ Start for a contact</button>}
        {w.status !== 'active' && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm('Delete this workflow and its run history?')) void act(async () => { await api.del(`/api/engage/workflows/${id}`); history.back(); }, 'Deleted.'); }}>Delete</button>}
      </>}
    </div>
    {err && <div className="alert bad" style={{ marginBottom: 10 }}>{err}</div>}
    {tab === 'build' ? <>
      <TriggerBar w={w} set={set} manage={manage} />
      <ReactFlowProvider><Builder nodes={w.nodes} setNodes={(fn) => set({ nodes: fn(w.nodes) })} manage={manage} /></ReactFlowProvider>
    </> : <Runs id={id} manage={manage} />}
    {start && <StartFor id={id} onClose={() => setStart(false)} />}
  </div>;
}

function TriggerBar({ w, set, manage }: { w: any; set: (p: any) => void; manage: boolean }) {
  const m = w.trigger_match ?? {}; const setM = (p: any) => set({ trigger_match: { ...m, ...p } }); const dis = !manage;
  return <div className="card card-pad row wrap" style={{ gap: 10, marginBottom: 10, alignItems: 'flex-end' }}>
    <Field label="Starts when"><select className="input" value={w.trigger_event} disabled={dis} onChange={(e) => set({ trigger_event: e.target.value, trigger_match: null })}>{EVENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
    {w.trigger_event === 'message.received' && <Field label="Message contains (optional)"><input className="input" value={m.keyword ?? ''} disabled={dis} onChange={(e) => setM({ keyword: e.target.value || null })} placeholder="price" /></Field>}
    {w.trigger_event === 'contact.label_added' && <Field label="Label"><input className="input" value={m.label ?? ''} disabled={dis} onChange={(e) => setM({ label: e.target.value || null })} placeholder="vip" /></Field>}
    {w.trigger_event === 'conversation.status_changed' && <Field label="New status"><select className="input" value={m.status ?? ''} disabled={dis} onChange={(e) => setM({ status: e.target.value || null })}><option value="">Any</option><option value="open">Open</option><option value="pending">Pending</option><option value="resolved">Resolved</option></select></Field>}
    {w.trigger_event === 'custom' && <Field label="Event name"><input className="input" value={m.name ?? ''} disabled={dis} onChange={(e) => setM({ name: e.target.value || null })} placeholder="payment_received" /></Field>}
    <Field label="Can a person go through it again?"><select className="input" value={w.reentry} disabled={dis} onChange={(e) => set({ reentry: e.target.value })}><option value="once">Only once, ever</option><option value="always">Every time it is triggered</option><option value="after_days">Again after some days</option></select></Field>
    {w.reentry === 'after_days' && <Field label="Days"><input className="input" style={{ width: 80 }} inputMode="numeric" value={w.reentry_days ?? 30} disabled={dis} onChange={(e) => set({ reentry_days: Number(e.target.value.replace(/\D/g, '')) || 1 })} /></Field>}
    <p className="muted small" style={{ margin: 0, flexBasis: '100%' }}>Never two runs at once for the same person. Variables: {'{name}'}, {'{phone}'}, {'{contact.first_name}'}, {'{contact.city}'}, {'{contact.custom.KEY}'}, {'{event.text}'}, {'{event.label}'} and anything an API step saved.</p>
  </div>;
}

function Builder({ nodes, setNodes, manage }: { nodes: WNode[]; setNodes: (fn: (n: WNode[]) => WNode[]) => void; manage: boolean }) {
  const rf = useReactFlow(); const [sel, setSel] = useState<string | null>(null); const [dims, setDims] = useState<Record<string, any>>({});
  const refs = useRefs(); const bots = useFetch(() => api.get('/api/bots/flows').then((r) => r.data.flows as any[]).catch(() => [] as any[]), []);
  const names = useMemo(() => ({ teams: Object.fromEntries(refs.teams.map((t) => [t.id, t.name])), templates: Object.fromEntries(refs.templates.map((t) => [t.id, t.name])), bots: Object.fromEntries((bots.data ?? []).map((b) => [b.id, b.name])) }), [refs.teams, refs.templates, bots.data]);
  const rfNodes: Node<ND>[] = nodes.map((n, i) => ({ id: n.id, type: 'wf', position: n.pos ?? { x: i * 300, y: 0 }, data: { n, start: i === 0, names }, selected: n.id === sel, deletable: manage && nodes.length > 1, ...(dims[n.id] ? { measured: dims[n.id] } : {}) }));
  const edges: Edge[] = nodes.flatMap((n) => outs(n).filter(([, , t]) => t).map(([h, , t]) => ({ id: `${n.id}>${h}`, source: n.id, sourceHandle: h, target: t!, markerEnd: { type: MarkerType.ArrowClosed }, deletable: manage, style: { strokeWidth: 2, ...(EDGE[h] ?? (h.startsWith('r') ? { stroke: '#1fcf9a' } : {})) } })));
  const onNodesChange = useCallback((cs: NodeChangeset<Node<ND>>) => { for (const c of cs) {
    if (c.type === 'dimensions' && c.dimensions) { const d = c.dimensions; setDims((m) => ({ ...m, [c.id]: d })); }
    if (c.type === 'position' && c.position && manage) { const p = { x: Math.round(c.position.x), y: Math.round(c.position.y) }; setNodes((all) => all.map((n) => (n.id === c.id ? { ...n, pos: p } : n))); }
    if (c.type === 'select') setSel((cur) => (c.selected ? c.id : cur === c.id ? null : cur));
    if (c.type === 'remove' && manage) { setNodes((all) => (all.length > 1 ? unlinkAll(all, c.id) : all)); setSel(null); }
  } }, [manage, setNodes]);
  const onEdgesChange = useCallback((cs: EdgeChangeset<Edge>) => { if (manage) for (const c of cs) if (c.type === 'remove') { const [src, h] = c.id.split('>'); setNodes((all) => all.map((n) => (n.id === src ? link(n, h, null) : n))); } }, [manage, setNodes]);
  const onConnect = useCallback((c: Connection) => { if (manage && c.source && c.target && c.source !== c.target) setNodes((all) => all.map((n) => (n.id === c.source ? link(n, c.sourceHandle, c.target) : n))); }, [manage, setNodes]);
  const add = (type: string) => { const p = rf.screenToFlowPosition({ x: window.innerWidth / 2, y: 260 }); let made = ''; setNodes((all) => { const n = blank(type, all, { x: Math.round(p.x), y: Math.round(p.y) }); made = n.id; return [...all, n]; }); setTimeout(() => setSel(made), 0); };
  const cur = nodes.find((n) => n.id === sel) ?? null; const idx = cur ? nodes.indexOf(cur) : -1;
  const upd = (p: any) => setNodes((all) => all.map((n) => (n.id === sel ? { ...n, ...p } : n)));
  return <div className="rk-flowwrap">
    {manage && <aside className="rk-palette"><b style={{ fontSize: 13 }}>Add a step</b>
      {NODE_TYPES.map(([t, ic, l, d]) => <div key={t} className="rk-pal" onClick={() => add(t)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') add(t); }}><span>{ic}</span><div><b>{l}</b>{d && <small>{d}</small>}</div></div>)}
      <p className="rk-hint" style={{ marginTop: 6 }}>Join the dot on the right of a step to the next step. Red lines are “if it fails”, orange “timeout/otherwise”.</p></aside>}
    <div className="rk-flow">
      <ReactFlow nodes={rfNodes} edges={edges} nodeTypes={wfTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} onPaneClick={() => setSel(null)} nodesDraggable={manage} nodesConnectable={manage} fitView fitViewOptions={{ padding: 0.15, minZoom: 0.65, maxZoom: 1, nodes: nodes.slice(0, 3).map((n) => ({ id: n.id })) }} minZoom={0.2} maxZoom={1.5} deleteKeyCode={manage ? ['Backspace', 'Delete'] : null} proOptions={{ hideAttribution: true }} defaultEdgeOptions={{ type: 'smoothstep', style: { strokeWidth: 2, stroke: '#7c5cff' } }}>
        <Background variant={BackgroundVariant.Dots} gap={18} size={1.4} color="#cfc6ff" /><Controls showInteractive={false} />
      </ReactFlow>
    </div>
    <aside className="rk-flowside">{cur ? <div className="rk-card" style={{ padding: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}><b>{NICON[cur.type]} {NLABEL[cur.type]}{idx === 0 ? ' · ▶ Start' : ''}</b><button className="rk-x" onClick={() => setSel(null)} aria-label="Close">✕</button></div>
      <input className="rk-input rk-sm" style={{ fontWeight: 700, marginBottom: 8 }} value={cur.name ?? ''} placeholder={cur.id} disabled={!manage} onChange={(e) => upd({ name: e.target.value })} aria-label="Step name" />
      <NodeFields n={cur} nodes={nodes} upd={upd} manage={manage} refs={refs} bots={bots.data ?? []} />
      {manage && <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>{idx > 0 && <button className="rk-btn ghost xs" onClick={() => setNodes((all) => [cur, ...all.filter((n) => n.id !== cur.id)])}>▶ Make this the start</button>}
        {nodes.length > 1 && <button className="rk-btn ghost xs" onClick={() => { setNodes((all) => unlinkAll(all, cur.id)); setSel(null); }}>🗑 Delete step</button>}</div>}
    </div> : <div className="rk-card" style={{ padding: 14 }}><b>How it runs</b><ul className="small" style={{ paddingLeft: 18 }}>
      <li>Each step is logged (Runs tab).</li><li>A call that fails for a temporary reason (no answer, 429, 5xx) is retried after 1, 5 and 15 minutes, then goes to “If it fails”, or to the dead-letter list.</li>
      <li>Free messages only go out within 24 hours of the person's last message; use a template otherwise. Opted-out contacts get no WhatsApp messages.</li><li>Pausing keeps runs where they are; publishing changes affects steps not reached yet.</li></ul></div>}</aside>
  </div>;
}

function NodeFields({ n, nodes, upd, manage, refs, bots }: { n: WNode; nodes: WNode[]; upd: (p: any) => void; manage: boolean; refs: { teams: any[]; templates: any[] }; bots: any[] }) {
  const dis = !manage;
  const nextSel = (v: string | null | undefined, on: (v: string | null) => void, empty = '🏁 End here') => <select className="rk-input rk-sm" value={v ?? ''} disabled={dis} onChange={(e) => on(e.target.value || null)} aria-label="Then go to"><option value="">{empty}</option>{nodes.filter((x) => x.id !== n.id).map((x) => <option key={x.id} value={x.id}>{NICON[x.type]} {x.name || x.id}</option>)}</select>;
  const row = (label: string, el: ReactElement) => <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span className="rk-mini" style={{ whiteSpace: 'nowrap' }}>{label}</span>{el}</div>;
  return <div style={{ display: 'grid', gap: 8 }}>
    {['send_template', 'http', 'set_field', 'assign_team', 'email'].includes(n.type) && <IntegrationFields s={n} upd={upd} build={manage} refs={refs} nextSel={nextSel} workflow />}
    {n.type === 'send_text' && <><textarea className="rk-input" rows={3} value={n.text} disabled={dis} onChange={(e) => upd({ text: e.target.value })} aria-label="Message" /><p className="rk-hint">Goes out only if the person wrote in the last 24 hours (WhatsApp rule); otherwise the step fails without retrying.</p></>}
    {n.type === 'wait' && row('Wait', <><input className="rk-input rk-sm" style={{ width: 80 }} inputMode="numeric" value={n.minutes} disabled={dis} onChange={(e) => upd({ minutes: Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1) })} /><span className="rk-mini">minutes ({Math.round(n.minutes / 60 * 10) / 10} h)</span></>)}
    {n.type === 'wait_for' && <>
      <select className="rk-input rk-sm" value={n.event} disabled={dis} onChange={(e) => upd({ event: e.target.value, match: null })} aria-label="Event">{EVENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      {n.event === 'message.received' && <input className="rk-input rk-sm" value={n.match?.keyword ?? ''} disabled={dis} placeholder="Containing the word… (optional)" onChange={(e) => upd({ match: e.target.value ? { keyword: e.target.value } : null })} />}
      {n.event === 'contact.label_added' && <input className="rk-input rk-sm" value={n.match?.label ?? ''} disabled={dis} placeholder="Label" onChange={(e) => upd({ match: e.target.value ? { label: e.target.value } : null })} />}
      {n.event === 'custom' && <input className="rk-input rk-sm" value={n.match?.name ?? ''} disabled={dis} placeholder="Event name" onChange={(e) => upd({ match: e.target.value ? { name: e.target.value } : null })} />}
      {row('Give up after', <><input className="rk-input rk-sm" style={{ width: 80 }} inputMode="numeric" value={Math.round(n.timeout_minutes / 60)} disabled={dis} onChange={(e) => upd({ timeout_minutes: Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1) * 60 })} /><span className="rk-mini">hours</span></>)}
      {row('When it happens →', nextSel(n.next, (v) => upd({ next: v })))}{row('If it times out →', nextSel(n.timeout_next, (v) => upd({ timeout_next: v })))}</>}
    {n.type === 'condition' && <>{(n.rules ?? []).map((r: any, k: number) => { const setR = (p: any) => upd({ rules: n.rules!.map((x: any, j: number) => (j === k ? { ...x, ...p } : x)) }); return <div key={k} className="rk-rule" style={{ display: 'grid', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><b className="rk-mini">{k ? 'Else if' : 'If'}</b>
        <select className="rk-input rk-sm" style={{ flex: 1 }} value={FIELDS.some(([f]) => f === r.field) ? r.field : 'other'} disabled={dis} onChange={(e) => setR({ field: e.target.value === 'other' ? 'contact.custom.field' : e.target.value })}>{FIELDS.map(([f, l]) => <option key={f} value={f}>{l}</option>)}<option value="other">Other field…</option></select>
        {!FIELDS.some(([f]) => f === r.field) && <input className="rk-input rk-sm" style={{ width: 150 }} value={r.field} disabled={dis} onChange={(e) => setR({ field: e.target.value.trim() })} placeholder="contact.custom.grade / var.x" />}
        <select className="rk-input rk-sm" style={{ width: 110 }} value={r.op} disabled={dis} onChange={(e) => setR({ op: e.target.value })}>{OPS.map(([o, l]) => <option key={o} value={o}>{l}</option>)}</select>
        {!['is_set', 'not_set'].includes(r.op) && (r.field === 'consent' ? <select className="rk-input rk-sm" value={r.value ?? ''} disabled={dis} onChange={(e) => setR({ value: e.target.value })}><option value="opted_in">opted in</option><option value="not_opted_out">not opted out</option><option value="opted_out">opted out</option></select>
          : r.field === 'window_open' ? <select className="rk-input rk-sm" value={r.value ?? 'true'} disabled={dis} onChange={(e) => setR({ value: e.target.value })}><option value="true">yes</option><option value="false">no</option></select>
          : <input className="rk-input rk-sm" style={{ width: 110 }} value={r.value ?? ''} disabled={dis} onChange={(e) => setR({ value: e.target.value })} />)}
        {manage && n.rules!.length > 1 && <button className="rk-x" onClick={() => upd({ rules: n.rules!.filter((_: any, j: number) => j !== k) })} aria-label="Remove rule">×</button>}</div>
      {row('→', nextSel(r.next, (v) => setR({ next: v })))}</div>; })}
      {manage && (n.rules ?? []).length < 8 && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => upd({ rules: [...(n.rules ?? []), { field: 'label', op: 'has', value: '', next: null }] })}>+ Rule</button>}
      {row('Otherwise →', nextSel(n.else_next, (v) => upd({ else_next: v })))}</>}
    {(n.type === 'add_label' || n.type === 'remove_label') && <input className="rk-input rk-sm" value={n.label} disabled={dis} placeholder="Label" onChange={(e) => upd({ label: e.target.value })} aria-label="Label" />}
    {n.type === 'set_status' && <div style={{ display: 'flex', gap: 6 }}><select className="rk-input rk-sm" value={n.status ?? ''} disabled={dis} onChange={(e) => upd({ status: e.target.value || null })}><option value="">Status: no change</option><option value="open">Open</option><option value="pending">Pending</option><option value="resolved">Resolved</option></select>
      <select className="rk-input rk-sm" value={n.priority ?? ''} disabled={dis} onChange={(e) => upd({ priority: e.target.value || null })}><option value="">Priority: no change</option><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></div>}
    {n.type === 'start_bot' && <><select className="rk-input rk-sm" value={n.flow_id} disabled={dis} onChange={(e) => upd({ flow_id: e.target.value })}><option value="">Choose a bot…</option>{bots.map((b) => <option key={b.id} value={b.id}>{b.name}{b.active ? '' : ' (off)'}</option>)}</select><p className="rk-hint">The bot must be switched on, and the person must have written in the last 24 hours.</p></>}
    {!['condition', 'wait_for', 'end'].includes(n.type) && row('Then →', nextSel(n.next, (v) => upd({ next: v })))}
    {['send_text', 'email'].includes(n.type) && row('If it fails →', nextSel(n.error_next, (v) => upd({ error_next: v }), '⛔ Stop (dead-letter list)'))}
  </div>;
}

function Runs({ id, manage }: { id: string; manage: boolean }) {
  const [status, setStatus] = useState(''); const q = useFetch(() => api.get(`/api/engage/workflows/${id}/runs${status ? `?status=${status}` : ''}`).then((r) => r.data as any[]), [id, status]);
  const [show, setShow] = useState<string | null>(null); const { run, busy } = useAction();
  return <div className="card"><div className="card-pad row wrap" style={{ gap: 8 }}><select className="input" style={{ width: 180 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">Every run</option>{Object.entries(RUN).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select><button className="btn" onClick={() => q.reload()}>Refresh</button></div>
    <Async q={q}>{(d) => !d.length ? <Empty compact icon="🧭" title="No runs yet" /> : <div className="table-wrap"><table className="t">
      <thead><tr><th>Contact</th><th>Status</th><th>Step</th><th>Started</th><th>Next</th><th /></tr></thead>
      <tbody>{d.map((r) => <tr key={r.id}><td>{r.name ?? ''} <span className="muted small">{mask(r.phone)}</span></td><td><RunChip s={r.status} />{r.attempts > 0 && r.status === 'running' && <div className="muted small">retry {r.attempts}</div>}</td><td><code>{r.step_id ?? '—'}</code>{r.last_error && <div className="small" style={{ color: 'var(--bad, #c0392b)' }}>{r.last_error}</div>}</td>
        <td className="small">{fmtDateTime(r.started_at)}</td><td className="small">{r.wait_event ? `${EV[r.wait_event] ?? r.wait_event}, until ${fmtDateTime(r.wake_at)}` : r.wake_at ? fmtDateTime(r.wake_at) : r.finished_at ? `ended ${fmtDateTime(r.finished_at)}` : ''}</td>
        <td className="right" style={{ whiteSpace: 'nowrap' }}><button className="btn sm" onClick={() => setShow(r.id)}>Log</button>{manage && ['running', 'waiting', 'failed', 'dead'].includes(r.status) && <> <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/engage/workflow-runs/${r.id}/cancel`, {}); q.reload(); }, 'Cancelled.')}>Cancel</button></>}
          {manage && ['failed', 'dead'].includes(r.status) && <> <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/engage/workflow-runs/${r.id}/retry`, {}); q.reload(); }, 'Retrying.')}>Retry</button></>}</td></tr>)}</tbody></table></div>}</Async>
    {show && <RunLog id={show} onClose={() => setShow(null)} />}</div>;
}

function StartFor({ id, onClose }: { id: string; onClose: () => void }) {
  const [phone, setPhone] = useState(''); const { run, busy } = useAction();
  return <Modal title="Start for a contact" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || phone.length < 8} onClick={() => void run(async () => { await api.post(`/api/engage/workflows/${id}/start`, { phone }); onClose(); }, 'Started. Follow it in the Runs tab.')}>Start</button></>}>
    <p className="muted small" style={{ marginTop: 0 }}>Runs the published version for one person now (useful to try it on your own number). The re-entry setting is skipped; it will not start twice at once.</p>
    <Field label="Mobile number"><input className="input" autoFocus value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98765 43210" /></Field>
  </Modal>;
}

export default function WorkflowsPage() { return <><PageHead title="Workflows" sub="Automations that react to what contacts do." /><WorkflowsTab /></>; }
