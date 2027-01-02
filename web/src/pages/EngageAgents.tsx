import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, Stat, Tabs, useAction, useFetch } from '../components/ui';
import { fmtDateTime, fmtNum } from '../format';

/** Phase 42: AI agents (Engage → AI agents): agents per number, the knowledge base, a test console, usage, and provider keys. */
const LANGS: [string, string][] = [['en', 'English'], ['hi', 'हिन्दी Hindi'], ['te', 'తెలుగు Telugu'], ['ur', 'اردو Urdu']];
const PROV: Record<string, string> = { claude: 'Claude (Anthropic)', openai: 'OpenAI', gemini: 'Gemini (Google)' };
const MODEL_HINT: Record<string, string> = { claude: 'e.g. claude-sonnet-5-6', openai: 'the model name from your OpenAI account', gemini: 'the model name from Google AI Studio' };
const KIND: Record<string, string> = { faq: '❓ FAQ', text: '📝 Text', url: '🌐 Web page', pdf: '📄 PDF', docx: '📃 Word' };
const REASON: Record<string, string> = { low_confidence: 'Not sure enough', not_in_knowledge: 'Not in the knowledge', ungrounded: 'A number was not in the knowledge', no_citation: 'Did not cite the knowledge', refused: 'The model declined', limit: 'Monthly limit reached', chat_limit: 'Too many answers in this chat today', provider_error: 'AI provider error', no_key: 'No API key' };
const Outcome = ({ o, r }: { o: string; r?: string | null }) => <Badge tone={o === 'answered' ? 'ok' : o === 'handover' ? 'warn' : 'bad'}>{o === 'answered' ? 'Answered' : o === 'handover' ? `Handed over${r ? ` · ${REASON[r] ?? r}` : ''}` : `Error${r ? ` · ${REASON[r] ?? r}` : ''}`}</Badge>;

export function AgentsTab() {
  const { canAny } = useAuth(); const manage = canAny('engage:manage', 'engage:support');
  const [tab, setTab] = useState<'agents' | 'knowledge' | 'usage' | 'keys'>('agents');
  return <>
    <Tabs tabs={[{ id: 'agents' as const, label: 'Agents' }, { id: 'knowledge' as const, label: 'Knowledge' }, { id: 'usage' as const, label: 'Usage' }, { id: 'keys' as const, label: 'API keys' }]} value={tab} onChange={setTab} />
    <div style={{ marginTop: 12 }}>{tab === 'agents' && <Agents manage={manage} />}{tab === 'knowledge' && <Knowledge manage={manage} />}{tab === 'usage' && <Usage />}{tab === 'keys' && <Keys manage={manage} />}</div>
  </>;
}

// ------------------------------------------------------------------ agents
function Agents({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/engage/ai-agents').then((r) => r.data as any[]), []);
  const [edit, setEdit] = useState<any | null>(null); const [test, setTest] = useState<any | null>(null); const { run, busy } = useAction();
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}><p className="muted small" style={{ margin: 0, flex: 1 }}>An agent answers WhatsApp questions that your bots don't, using only your knowledge base. If the answer isn't there, or it isn't sure enough, it hands the chat to your team. It never confirms prices, orders or payments it can't see in your knowledge.</p>
      {manage && <button className="btn primary" onClick={() => setEdit({})}>＋ New agent</button>}</div>
    <Async q={q}>{(d) => !d.length ? <div className="card"><Empty icon="🤖" title="No AI agents yet">Add your FAQs and documents under Knowledge, then create an agent for one number or for all your numbers.</Empty></div> :
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))', gap: 12 }}>{d.map((a) => <div key={a.id} className="card card-pad">
        <div className="row" style={{ gap: 8, alignItems: 'flex-start' }}><div style={{ flex: 1 }}><b>{a.name}</b><div className="muted small">{a.number_label ? `📱 ${a.number_label}` : '📱 All numbers without their own agent'}</div></div>
          <Badge tone={a.active ? 'ok' : ''}>{a.active ? 'Live' : 'Off'}</Badge></div>
        <div className="small" style={{ margin: '8px 0' }}>{PROV[a.provider]} · <code>{a.model}</code>{!a.key_ready && <> · <Badge tone="bad">No API key</Badge></>}</div>
        <div className="small muted">Languages: {a.languages.map((l: string) => LANGS.find((x) => x[0] === l)?.[1].split(' ').pop()).join(', ')} · hands over below {Math.round(a.confidence_threshold * 100)}% sure</div>
        <div className="small muted">{fmtNum(a.sources)} knowledge sources · this month {fmtNum(a.month_answered)} answered of {fmtNum(a.month_calls)}{a.monthly_answer_limit ? ` (limit ${fmtNum(a.monthly_answer_limit)})` : ''}</div>
        <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
          {manage && <button className="btn sm" onClick={() => setTest(a)}>💬 Test</button>}
          {manage && <button className="btn sm" onClick={() => setEdit(a)}>Edit</button>}
          {manage && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.put(`/api/engage/ai-agents/${a.id}`, { ...pick(a), active: !a.active }); q.reload(); }, a.active ? 'Agent switched off.' : 'Agent is live.')}>{a.active ? 'Switch off' : 'Go live'}</button>}
          {manage && !a.active && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete ${a.name}? Its own knowledge sources are deleted too.`)) void run(async () => { await api.del(`/api/engage/ai-agents/${a.id}`); q.reload(); }, 'Agent deleted.'); }}>Delete</button>}
        </div></div>)}</div>}</Async>
    {edit && <AgentForm a={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); q.reload(); }} />}
    {test && <TestConsole a={test} onClose={() => setTest(null)} />}
  </>;
}
const pick = (a: any) => ({ name: a.name, connection_id: a.connection_id ?? null, provider: a.provider, model: a.model, instructions: a.instructions ?? null, languages: a.languages, confidence_threshold: Number(a.confidence_threshold), handover_message: a.handover_message ?? null, monthly_answer_limit: a.monthly_answer_limit ?? null, active: !!a.active });

function AgentForm({ a, onClose, onSaved }: { a: any; onClose: () => void; onSaved: () => void }) {
  const conns = useFetch(() => api.get('/api/engage/connections').then((r) => (r.data.connections as any[]).filter((c) => c.status !== 'disconnected')), []);
  const [f, setF] = useState(() => ({ ...pick({ provider: 'claude', model: 'claude-sonnet-5-6', languages: ['en'], confidence_threshold: 0.7, active: false, ...a }) }));
  const { run, busy } = useAction(); const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const save = () => void run(async () => { if (a.id) await api.put(`/api/engage/ai-agents/${a.id}`, f); else await api.post('/api/engage/ai-agents', f); onSaved(); }, 'Agent saved.');
  return <Modal wide title={a.id ? `Edit ${a.name}` : 'New AI agent'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.trim().length < 2 || !f.model || !f.languages.length} onClick={save}>Save</button></>}>
    <div className="grid2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 12 }}>
      <Field label="Name"><input className="input" value={f.name ?? ''} onChange={(e) => set('name', e.target.value)} placeholder="Admissions helper" /></Field>
      <Field label="WhatsApp number"><select className="input" value={f.connection_id ?? ''} onChange={(e) => set('connection_id', e.target.value || null)}><option value="">All numbers without their own agent</option>{(conns.data ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.label} {c.display_phone ? `(${c.display_phone})` : ''}</option>)}</select></Field>
      <Field label="AI provider"><select className="input" value={f.provider} onChange={(e) => set('provider', e.target.value)}>{Object.entries(PROV).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="Model" hint={MODEL_HINT[f.provider]}><input className="input" value={f.model} onChange={(e) => set('model', e.target.value.trim())} /></Field>
    </div>
    <Field label="How to reply" hint="Tone and what the agent helps with. Facts (fees, timings, policies) come only from your knowledge base."><textarea className="input" rows={3} value={f.instructions ?? ''} onChange={(e) => set('instructions', e.target.value)} placeholder="You help parents with admissions at Robo Academy. Be warm and brief." /></Field>
    <Field label="Languages" hint="It replies in the customer's language when it is one of these; otherwise in the first one.">
      <div className="row wrap" style={{ gap: 12 }}>{LANGS.map(([k, l]) => <label key={k} className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.languages.includes(k)} onChange={(e) => set('languages', e.target.checked ? [...f.languages, k] : f.languages.filter((x: string) => x !== k))} />{l}</label>)}</div></Field>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 12 }}>
      <Field label={`Hand over when less than ${Math.round(f.confidence_threshold * 100)}% sure`}><input type="range" min={0.3} max={0.99} step={0.01} value={f.confidence_threshold} onChange={(e) => set('confidence_threshold', Number(e.target.value))} style={{ width: '100%' }} /></Field>
      <Field label="Answers per month (optional)" hint="After this, chats go to your team."><input className="input" type="number" min={1} value={f.monthly_answer_limit ?? ''} onChange={(e) => set('monthly_answer_limit', e.target.value ? Number(e.target.value) : null)} /></Field>
    </div>
    <Field label="Hand-over message (optional)" hint="Sent when the chat goes to a person. Left empty, a short message in the customer's language is sent."><input className="input" value={f.handover_message ?? ''} onChange={(e) => set('handover_message', e.target.value)} /></Field>
    <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> Live: answer incoming WhatsApp messages</label>
  </Modal>;
}

function TestConsole({ a, onClose }: { a: any; onClose: () => void }) {
  const [qn, setQ] = useState(''); const [res, setRes] = useState<any | null>(null); const { run, busy } = useAction();
  const ask = () => { if (!busy && qn.trim().length > 1) void run(async () => setRes((await api.post(`/api/engage/ai-agents/${a.id}/test`, { question: qn })).data)); };
  return <Modal wide title={`Test ${a.name}`} onClose={onClose}>
    <p className="muted small" style={{ marginTop: 0 }}>Ask what a customer might ask. Nothing is sent on WhatsApp; the call is counted under Usage as a test.</p>
    <div className="row" style={{ gap: 8 }}><input className="input" style={{ flex: 1 }} value={qn} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') ask(); }} placeholder="What is the fee for Level 1?" />
      <button className="btn primary" disabled={busy || qn.trim().length < 2} onClick={ask}>Ask</button></div>
    {res && <div style={{ marginTop: 14 }}>
      <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}><Outcome o={res.outcome} r={res.reason} />{res.confidence != null && <span className="small muted">{Math.round(res.confidence * 100)}% sure</span>}<span className="small muted">· {res.language} · {fmtNum(res.usage.input)} in / {fmtNum(res.usage.output)} out tokens · {(res.ms / 1000).toFixed(1)} s</span></div>
      {res.outcome === 'answered' ? <div className="card card-pad" style={{ whiteSpace: 'pre-wrap', background: 'var(--ok-bg, #eefbf3)' }}>{res.answer}</div>
        : <div className="alert warn">{res.outcome === 'error' ? `${REASON[res.reason] ?? res.reason}${res.answer ? `: ${res.answer}` : ''}. On WhatsApp, the chat would continue with your fallback bot or team.` : `On WhatsApp, the customer gets the hand-over message and the chat goes to your team.${res.answer ? ` (The draft answer was: “${res.answer}”)` : ''}`}</div>}
      {res.citations.length > 0 && <details open style={{ marginTop: 10 }}><summary className="small">Knowledge used ({res.citations.length})</summary>{res.citations.map((c: any) => <div key={c.id} className="small" style={{ borderLeft: '3px solid var(--line, #ddd)', padding: '4px 8px', margin: '6px 0' }}>{c.title && <b>{c.title}<br /></b>}{c.body.slice(0, 400)}</div>)}</details>}
    </div>}
  </Modal>;
}

// ------------------------------------------------------------------ knowledge
function Knowledge({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/engage/ai-sources').then((r) => r.data as any[]), []);
  const agents = useFetch(() => api.get('/api/engage/ai-agents').then((r) => r.data as any[]), []);
  const [adding, setAdding] = useState(false); const [view, setView] = useState<string | null>(null); const { run, busy } = useAction();
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}><p className="muted small" style={{ margin: 0, flex: 1 }}>What your agents may answer from: FAQs, policies, price lists, timings. Keep it current — agents quote it exactly. Sources can be shared by all agents or belong to one.</p>
      {manage && <button className="btn primary" onClick={() => setAdding(true)}>＋ Add knowledge</button>}</div>
    <div className="card"><Async q={q}>{(d) => !d.length ? <Empty icon="📚" title="No knowledge yet">Add your FAQs, a price list, or your website's pages.</Empty> :
      <div className="table-wrap"><table className="t"><thead><tr><th>Source</th><th>Type</th><th>Used by</th><th>Passages</th><th>Added</th><th /></tr></thead>
        <tbody>{d.map((s) => <tr key={s.id}><td><b>{s.title}</b>{s.url && <div className="small muted" style={{ wordBreak: 'break-all' }}>{s.url}</div>}</td><td>{KIND[s.kind]}</td><td className="small">{s.agent ?? 'All agents'}</td><td>{fmtNum(s.chunks)}</td><td className="small">{fmtDateTime(s.created_at)}</td>
          <td className="right" style={{ whiteSpace: 'nowrap' }}><button className="btn sm" onClick={() => setView(s.id)}>View</button>
            {manage && s.kind === 'url' && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/engage/ai-sources/${s.id}/refresh`, {}); q.reload(); }, 'Page fetched again.')}>Refresh</button>}
            {manage && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete ${s.title}? Agents stop using it at once.`)) void run(async () => { await api.del(`/api/engage/ai-sources/${s.id}`); q.reload(); }, 'Deleted.'); }}>Delete</button>}</td></tr>)}</tbody></table></div>}</Async></div>
    {adding && <AddSource agents={agents.data ?? []} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); q.reload(); }} />}
    {view && <SourceView id={view} onClose={() => setView(null)} />}
  </>;
}
function SourceView({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/engage/ai-sources/${id}`).then((r) => r.data), [id]);
  return <Modal wide title="Knowledge source" onClose={onClose}><Async q={q}>{(s) => <>
    <p style={{ marginTop: 0 }}><b>{s.title}</b> · {KIND[s.kind]} · {fmtNum(s.chars)} characters in {fmtNum(s.chunks)} passages</p>
    {s.passages.map((p: any) => <div key={p.id} className="small" style={{ borderLeft: '3px solid var(--line, #ddd)', padding: '4px 8px', margin: '6px 0', whiteSpace: 'pre-wrap' }}>{p.heading && <b>{p.heading}<br /></b>}{p.body}</div>)}
  </>}</Async></Modal>;
}
function AddSource({ agents, onClose, onSaved }: { agents: any[]; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<'faq' | 'text' | 'url' | 'file'>('faq'); const [agent, setAgent] = useState(''); const [title, setTitle] = useState('');
  const [faqs, setFaqs] = useState([{ q: '', a: '' }]); const [text, setText] = useState(''); const [url, setUrl] = useState(''); const [file, setFile] = useState<File | null>(null);
  const { run, busy } = useAction();
  const save = () => void run(async () => {
    const agent_id = agent || null;
    if (kind === 'file') { const k = file!.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'docx'; await api.upload2(`/api/engage/ai-sources/upload?kind=${k}&title=${encodeURIComponent(title || file!.name)}${agent_id ? `&agent_id=${agent_id}` : ''}`, file!); }
    else await api.post('/api/engage/ai-sources', kind === 'faq' ? { kind, agent_id, title, faqs: faqs.filter((f) => f.q.trim() && f.a.trim()) } : kind === 'text' ? { kind, agent_id, title, text } : { kind, agent_id, url, title: title || null });
    onSaved();
  }, 'Knowledge added.');
  const ready = kind === 'faq' ? title.trim().length > 1 && faqs.some((f) => f.q.trim().length > 2 && f.a.trim()) : kind === 'text' ? title.trim().length > 1 && text.trim().length >= 20 : kind === 'url' ? /^https?:\/\/\S+\.\S+/.test(url) : !!file;
  return <Modal wide title="Add knowledge" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !ready} onClick={save}>{busy ? 'Reading…' : 'Add'}</button></>}>
    <Tabs tabs={[{ id: 'faq' as const, label: '❓ FAQs' }, { id: 'text' as const, label: '📝 Text' }, { id: 'url' as const, label: '🌐 Web page' }, { id: 'file' as const, label: '📄 PDF / Word' }]} value={kind} onChange={setKind} />
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 12, marginTop: 12 }}>
      <Field label={kind === 'url' || kind === 'file' ? 'Title (optional)' : 'Title'}><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Fees and timings" /></Field>
      <Field label="Used by"><select className="input" value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">All agents</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
    </div>
    {kind === 'faq' && <>{faqs.map((f, i) => <div key={i} className="card card-pad" style={{ marginBottom: 8 }}>
      <Field label={`Question ${i + 1}`}><input className="input" value={f.q} onChange={(e) => setFaqs(faqs.map((x, k) => k === i ? { ...x, q: e.target.value } : x))} /></Field>
      <Field label="Answer"><textarea className="input" rows={2} value={f.a} onChange={(e) => setFaqs(faqs.map((x, k) => k === i ? { ...x, a: e.target.value } : x))} /></Field>
      {faqs.length > 1 && <button className="btn sm" onClick={() => setFaqs(faqs.filter((_, k) => k !== i))}>Remove</button>}</div>)}
      <button className="btn sm" onClick={() => setFaqs([...faqs, { q: '', a: '' }])}>＋ Another question</button></>}
    {kind === 'text' && <Field label="Text" hint="Paste policies, price lists, course details…"><textarea className="input" rows={10} value={text} onChange={(e) => setText(e.target.value)} /></Field>}
    {kind === 'url' && <Field label="Page address" hint="A public page. Its visible text is saved; use Refresh later if it changes."><input className="input" value={url} onChange={(e) => setUrl(e.target.value.trim())} placeholder="https://example.com/fees" /></Field>}
    {kind === 'file' && <Field label="File" hint="PDF or Word (.docx), up to 15 MB. Scanned PDFs have no text to read — paste their text instead."><input className="input" type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>}
  </Modal>;
}

// ------------------------------------------------------------------ usage and keys
function Usage() {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const q = useFetch(() => api.get(`/api/engage/ai-usage?month=${month}`).then((r) => r.data), [month]);
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12, alignItems: 'flex-end' }}><Field label="Month"><input className="input" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field>
      <p className="muted small" style={{ margin: 0, flex: 1 }}>Every AI call, counted from your own records. Tokens are what the provider reported; your provider bills them at its current rates.</p></div>
    <Async q={q}>{(d: any) => <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
        <Stat label="AI calls" value={fmtNum(d.total.calls)} /><Stat label="Answered" value={fmtNum(d.total.answered)} sub={d.total.calls ? `${Math.round((d.total.answered / d.total.calls) * 100)}% of calls` : undefined} />
        <Stat label="Handed to team" value={fmtNum(d.total.handover)} /><Stat label="Tokens" value={fmtNum(d.total.input_tokens + d.total.output_tokens)} sub={`${fmtNum(d.total.input_tokens)} in · ${fmtNum(d.total.output_tokens)} out`} />
      </div>
      <div className="card" style={{ marginBottom: 12 }}>{!d.rows.length ? <Empty compact icon="📈" title="No AI calls this month" /> : <div className="table-wrap"><table className="t"><thead><tr><th>Agent</th><th>Model</th><th>Kind</th><th>Outcome</th><th>Calls</th><th>Tokens in / out</th><th>Avg. sure</th></tr></thead>
        <tbody>{d.rows.map((r: any, i: number) => <tr key={i}><td>{r.agent ?? '(deleted)'}</td><td className="small"><code>{r.model}</code></td><td>{r.kind === 'test' ? 'Test' : 'WhatsApp'}</td><td><Outcome o={r.outcome} r={r.reason} /></td><td>{fmtNum(r.calls)}</td><td className="small">{fmtNum(r.input_tokens)} / {fmtNum(r.output_tokens)}</td><td>{r.avg_confidence == null ? '—' : `${Math.round(r.avg_confidence * 100)}%`}</td></tr>)}</tbody></table></div>}</div>
      {d.recent.length > 0 && <div className="card"><div className="card-pad" style={{ paddingBottom: 0 }}><b>Latest questions</b></div><div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Agent</th><th>From</th><th>Question</th><th>Outcome</th></tr></thead>
        <tbody>{d.recent.map((r: any) => <tr key={r.id}><td className="small" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(r.created_at)}</td><td className="small">{r.agent ?? ''}</td><td className="small">{r.kind === 'test' ? 'Test' : r.phone}</td><td className="small">{r.question}</td><td><Outcome o={r.outcome} r={r.reason} /></td></tr>)}</tbody></table></div></div>}
    </>}</Async>
  </>;
}
function Keys({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/engage/ai-keys').then((r) => r.data as any[]), []); const { run, busy } = useAction();
  const [prov, setProv] = useState('claude'); const [key, setKey] = useState('');
  return <div className="card card-pad">
    <p className="muted small" style={{ marginTop: 0 }}>Your own API keys for each AI provider. They are stored encrypted, used only to call that provider from the server, and never shown again. Without one, the server's key is used if it has one.</p>
    <Async q={q}>{(d) => <div className="table-wrap"><table className="t"><thead><tr><th>Provider</th><th>Key</th><th>Updated</th><th /></tr></thead>
      <tbody>{d.map((k) => <tr key={k.provider}><td>{PROV[k.provider]}</td><td>{k.source === 'organization' ? <span className="muted">{k.hint}</span> : k.source === 'server' ? <Badge tone="info">Server's key</Badge> : <Badge>Not set</Badge>}</td><td className="small">{k.updated_at ? fmtDateTime(k.updated_at) : ''}</td>
        <td className="right">{manage && k.source === 'organization' && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Remove the ${PROV[k.provider]} key? Agents using it stop answering.`)) void run(async () => { await api.del(`/api/engage/ai-keys/${k.provider}`); q.reload(); }, 'Key removed.'); }}>Remove</button>}</td></tr>)}</tbody></table></div>}</Async>
    {manage && <div className="row wrap" style={{ gap: 8, marginTop: 12, alignItems: 'flex-end' }}>
      <Field label="Provider"><select className="input" value={prov} onChange={(e) => setProv(e.target.value)}>{Object.entries(PROV).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="API key"><input className="input" style={{ width: 300, maxWidth: '100%' }} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value.trim())} /></Field>
      <button className="btn primary" disabled={busy || key.length < 10} onClick={() => void run(async () => { await api.put('/api/engage/ai-keys', { provider: prov, key }); setKey(''); q.reload(); }, 'Key saved.')}>Save key</button></div>}
  </div>;
}
