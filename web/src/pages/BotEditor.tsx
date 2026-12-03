import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Background, BackgroundVariant, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type Edge, type EdgeChangeset, type Node, type NodeChangeset, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { useFetch, useToast } from '../components/ui';
import { TRIGGER_LABEL } from './Bots';

type Opt = { label: string; next: string | null };
type Pos = { x: number; y: number };
type Step = { id: string; type: 'message' | 'buttons' | 'list' | 'question' | 'action' | 'end'; name?: string | null; text?: string | null; next?: string | null; options?: Opt[]; button?: string; save_as?: string; kind?: string; action?: string; pos?: Pos | null };
const TYPES: [Step['type'], string, string, string][] = [
  ['message', '💬', 'Message', 'Send a text'], ['buttons', '🔘', 'Buttons', 'Up to 3 choices'], ['list', '📋', 'List', 'Up to 10 choices'],
  ['question', '❓', 'Question', 'Ask and save the answer'], ['action', '⚡', 'Action', 'Book, save enquiry, hand over'], ['end', '🏁', 'End', 'Finish the chat']];
const ICON: Record<string, string> = Object.fromEntries(TYPES.map(([t, i]) => [t, i]));
const LABEL: Record<string, string> = Object.fromEntries(TYPES.map(([t, , l]) => [t, l]));
const ACTIONS: [string, string][] = [['booking', '📅 Start workshop booking'], ['enquiry', '🗂 Save enquiry in the CRM'], ['handoff', '🙋 Hand over to the team']];
const KINDS: [string, string][] = [['text', 'Any text'], ['name', 'A name'], ['grade', 'A grade (1-12)'], ['number', 'A number'], ['email', 'An e-mail']];
const linksNext = (s: Step) => s.type === 'message' || s.type === 'question' || (s.type === 'action' && s.action !== 'booking');

function newStep(type: Step['type'], steps: Step[], pos?: Pos): Step {
  let n = steps.length + 1; while (steps.some((s) => s.id === `${type}_${n}`)) n++;
  const id = `${type}_${n}`; const p = pos ?? null;
  if (type === 'message') return { id, type, name: 'Message', text: 'Write your message…', next: null, pos: p };
  if (type === 'buttons') return { id, type, name: 'Buttons', text: 'Choose one:', options: [{ label: 'Option 1', next: null }, { label: 'Option 2', next: null }], pos: p };
  if (type === 'list') return { id, type, name: 'List', text: 'Pick one:', button: 'Choose', options: [{ label: 'Option 1', next: null }, { label: 'Option 2', next: null }], pos: p };
  if (type === 'question') return { id, type, name: 'Question', text: "What is your child's name?", save_as: `answer_${n}`, kind: 'text', next: null, pos: p };
  if (type === 'action') return { id, type, name: 'Action', action: 'handoff', text: 'A counsellor will reply here shortly.', next: null, pos: p };
  return { id, type, name: 'End', text: 'Thank you!', pos: p };
}
/** Steps without a saved position are laid out left to right by how far they are from the start. */
function autoLayout(steps: Step[]): Record<string, Pos> {
  const out: Record<string, Pos> = {}; if (!steps.length) return out;
  const by = new Map(steps.map((s) => [s.id, s])); const depth = new Map<string, number>([[steps[0]!.id, 0]]); const queue = [steps[0]!.id];
  while (queue.length) { const id = queue.shift()!; const s = by.get(id)!; const d = depth.get(id)!; for (const t of [s.next, ...(s.options ?? []).map((o) => o.next)]) if (t && by.has(t) && !depth.has(t)) { depth.set(t, d + 1); queue.push(t); } }
  const maxD = Math.max(0, ...depth.values()); const rows: Record<number, number> = {};
  for (const s of steps) { const d = depth.get(s.id) ?? maxD + 1; rows[d] = (rows[d] ?? 0) + 1; out[s.id] = { x: d * 340, y: (rows[d]! - 1) * 230 }; }
  return out;
}

/** The bot editor: a drag-and-drop canvas (or a simple list), the trigger, and a phone simulator that runs the bot as you edit it. */
export default function BotEditor() {
  const { id = '' } = useParams(); const { can } = useAuth(); const build = can('comms:manage'); const toast = useToast();
  const q = useFetch(() => api.get(`/api/bots/flows/${id}`).then((r) => r.data), [id]);
  const [f, setF] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [dirty, setDirty] = useState(false);
  const [view, setView] = useState<'canvas' | 'list'>(() => { try { return (localStorage.getItem('rk-bot-view') as any) || 'canvas'; } catch { return 'canvas'; } });
  const [showTrigger, setShowTrigger] = useState(false);
  useEffect(() => { if (q.data) { setF(q.data); setDirty(false); } }, [q.data]);
  useEffect(() => { try { localStorage.setItem('rk-bot-view', view); } catch { /* private mode */ } }, [view]);
  if (!f) return <div className="rkf-admin"><div className="rk-card"><p className="rk-note">{q.error ? friendly(q.error) : 'Loading…'}</p></div></div>;
  const steps: Step[] = f.definition.steps;
  const set = (patch: any) => { setF((cur: any) => ({ ...cur, ...patch })); setDirty(true); };
  const setSteps = (fn: (s: Step[]) => Step[]) => { setF((cur: any) => ({ ...cur, definition: { steps: fn(cur.definition.steps) } })); setDirty(true); };
  const save = async (active?: boolean) => {
    setBusy(true); setErr('');
    try {
      await api.put(`/api/bots/flows/${id}`, { name: f.name, description: f.description, trigger_type: f.trigger_type, keywords: f.keywords, match_mode: f.match_mode, priority: Number(f.priority) || 0, definition: f.definition });
      if (active !== undefined) await api.post(`/api/bots/flows/${id}/active`, { active });
      toast(active === true ? 'Saved and live on WhatsApp.' : active === false ? 'Saved and switched off.' : 'Saved.'); q.reload();
    } catch (e) { setErr(friendly(e)); } finally { setBusy(false); }
  };
  const vars = ['name', 'org', ...steps.filter((s) => s.type === 'question').map((s) => s.save_as!), ...steps.filter((s) => s.type === 'buttons' || s.type === 'list').map((s) => `${s.id}_choice`)];
  return (
    <div className="rkf-admin">
      <div className="rk-toolbar" style={{ marginBottom: 10 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><Link className="rk-btn ghost sm" to="/bots">← Bots</Link>
          <input className="rk-input" style={{ fontWeight: 700, fontSize: 17, maxWidth: 320 }} value={f.name} onChange={(e) => set({ name: e.target.value })} disabled={!build} aria-label="Bot name" />
          <span className={`rk-chip ${f.active ? 'ok' : 'grey'}`}>{f.active ? '● Live' : 'Off'}</span>{dirty && <span className="rk-chip warn">Unsaved changes</span>}
          <button className="rk-btn ghost xs" onClick={() => setShowTrigger(!showTrigger)}>⚡ {f.trigger_type === 'keyword' ? `Starts on: ${f.keywords.slice(0, 3).join(', ')}${f.keywords.length > 3 ? '…' : ''}` : TRIGGER_LABEL[f.trigger_type]} ▾</button></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div className="rk-filters" role="tablist"><button aria-pressed={view === 'canvas'} onClick={() => setView('canvas')}>🎨 Canvas</button><button aria-pressed={view === 'list'} onClick={() => setView('list')}>☰ List</button></div>
          {build && <><button className="rk-btn ghost sm" disabled={busy} onClick={() => void save()}>Save</button><button className="rk-btn primary sm" disabled={busy} onClick={() => void save(!f.active)}>{f.active ? 'Save & switch off' : 'Save & switch on'}</button></>}
        </div>
      </div>
      {err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
      {showTrigger && <TriggerCard f={f} set={set} build={build} />}
      {view === 'canvas'
        ? <ReactFlowProvider><Canvas steps={steps} setSteps={setSteps} build={build} vars={vars} definition={f.definition} /></ReactFlowProvider>
        : <div className="rk-botedit"><ListView steps={steps} setSteps={setSteps} build={build} vars={vars} /><Simulator definition={f.definition} /></div>}
    </div>
  );
}

function TriggerCard({ f, set, build }: { f: any; set: (p: any) => void; build: boolean }) {
  const [kw, setKw] = useState('');
  return <section className="rk-card" style={{ marginBottom: 12 }}>
    <h2 style={{ margin: '0 0 8px' }}>⚡ When does this bot start?</h2>
    <select className="rk-input" value={f.trigger_type} onChange={(e) => set({ trigger_type: e.target.value })} disabled={!build}>{Object.entries(TRIGGER_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
    {f.trigger_type === 'keyword' && <div style={{ marginTop: 10 }}>
      <div className="rk-chips" style={{ marginTop: 0 }}>{f.keywords.map((k: string) => <span key={k} className="rk-chip">{k}{build && <button className="rk-x" onClick={() => set({ keywords: f.keywords.filter((x: string) => x !== k) })} aria-label={`Remove ${k}`}>×</button>}</span>)}</div>
      {build && <form style={{ display: 'flex', gap: 8, marginTop: 8, maxWidth: 420 }} onSubmit={(e) => { e.preventDefault(); const v = kw.trim().toLowerCase(); if (v && !f.keywords.includes(v)) set({ keywords: [...f.keywords, v] }); setKw(''); }}><input className="rk-input rk-sm" placeholder="Add a keyword, e.g. fees" value={kw} onChange={(e) => setKw(e.target.value)} /><button className="rk-btn ghost xs">Add</button></form>}
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5, marginTop: 8 }}><input type="checkbox" checked={f.match_mode === 'contains'} disabled={!build} onChange={(e) => set({ match_mode: e.target.checked ? 'contains' : 'exact' })} /> Also start when the keyword is inside a longer message ("what are the <b>fees</b>?")</label>
    </div>}
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5, marginTop: 10 }}>Priority <input className="rk-input rk-sm" style={{ width: 80 }} inputMode="numeric" value={f.priority} disabled={!build} onChange={(e) => set({ priority: e.target.value.replace(/[^\d-]/g, '') })} /> <span style={{ color: 'var(--rk-muted)' }}>If two bots match, the higher number wins.</span></label>
  </section>;
}

/** The fields of one step (used by the list view and by the side panel of the canvas). */
function StepFields({ s, steps, upd, build, links = true }: { s: Step; steps: Step[]; upd: (p: Partial<Step>) => void; build: boolean; links?: boolean }) {
  const nextSel = (value: string | null | undefined, onChange: (v: string | null) => void) => (
    <select className="rk-input rk-sm" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} disabled={!build} aria-label="Then go to">
      <option value="">🏁 End the chat here</option>
      {steps.filter((x) => x.id !== s.id).map((x) => <option key={x.id} value={x.id}>{ICON[x.type]} {x.name || x.id}</option>)}
    </select>);
  return <div style={{ display: 'grid', gap: 8 }}>
    {s.type === 'action' && <select className="rk-input rk-sm" value={s.action} disabled={!build} onChange={(e) => upd({ action: e.target.value })}>{ACTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
    {(s.type !== 'action' || s.action !== 'booking') && <textarea className="rk-input" rows={s.type === 'message' ? 4 : 3} value={s.text ?? ''} disabled={!build} placeholder={s.type === 'end' || s.type === 'action' ? 'Message (optional)' : 'Message'} onChange={(e) => upd({ text: e.target.value })} />}
    {s.type === 'action' && <p className="rk-hint">{s.action === 'booking' ? "Shows the open workshop times as a list; the parent picks one, types the child's name and grade, and gets the payment link." : s.action === 'enquiry' ? 'Saves a CRM enquiry with the answers (child_name, grade, interest, email; other answers as notes) and alerts the team.' : 'Pauses all bots for this number for 24 hours and e-mails your team. Reply from the WhatsApp inbox.'}</p>}
    {s.type === 'question' && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <label className="rk-mini">Save as <input className="rk-input rk-sm" value={s.save_as} disabled={!build} onChange={(e) => upd({ save_as: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></label>
      <label className="rk-mini">Expect <select className="rk-input rk-sm" value={s.kind} disabled={!build} onChange={(e) => upd({ kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label></div>}
    {s.type === 'list' && <label className="rk-mini">Button text <input className="rk-input rk-sm" maxLength={20} value={s.button} disabled={!build} onChange={(e) => upd({ button: e.target.value })} /></label>}
    {(s.type === 'buttons' || s.type === 'list') && <div style={{ display: 'grid', gap: 6 }}>
      {s.options!.map((o, k) => <div key={k} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <input className="rk-input rk-sm" style={{ flex: '1 1 140px' }} maxLength={s.type === 'buttons' ? 20 : 24} value={o.label} disabled={!build} onChange={(e) => upd({ options: s.options!.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} aria-label="Option" />
        {links && <><span style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>→</span><div style={{ flex: '1 1 160px' }}>{nextSel(o.next, (v) => upd({ options: s.options!.map((x, j) => (j === k ? { ...x, next: v } : x)) }))}</div></>}
        {build && s.options!.length > 1 && <button className="rk-x" onClick={() => upd({ options: s.options!.filter((_, j) => j !== k) })} aria-label="Remove option">×</button>}
      </div>)}
      {build && s.options!.length < (s.type === 'buttons' ? 3 : 10) && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => upd({ options: [...s.options!, { label: `Option ${s.options!.length + 1}`, next: null }] })}>+ Option</button>}
      <p className="rk-hint">{s.type === 'buttons' ? 'Up to 3 buttons, 20 characters each (WhatsApp limit).' : 'Up to 10 options, 24 characters each (WhatsApp limit).'}</p>
    </div>}
    {links && linksNext(s) && <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span style={{ fontSize: 12.5, color: 'var(--rk-muted)', whiteSpace: 'nowrap' }}>Then →</span>{nextSel(s.next, (v) => upd({ next: v }))}</div>}
  </div>;
}

const removeStep = (steps: Step[], gone: string) => steps.filter((s) => s.id !== gone).map((s) => ({ ...s, ...(s.next === gone ? { next: null } : {}), ...(s.options ? { options: s.options.map((o) => (o.next === gone ? { ...o, next: null } : o)) } : {}) }));

function ListView({ steps, setSteps, build, vars }: { steps: Step[]; setSteps: (fn: (s: Step[]) => Step[]) => void; build: boolean; vars: string[] }) {
  const upd = (i: number, patch: Partial<Step>) => setSteps((all) => all.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: number) => setSteps((all) => { const s = [...all]; const [x] = s.splice(i, 1); s.splice(i + d, 0, x!); return s; });
  return <section className="rk-card">
    <h2 style={{ margin: '0 0 4px' }}>🧩 Steps</h2>
    <p style={{ margin: '0 0 10px', color: 'var(--rk-muted)', fontSize: 13 }}>The first step runs first. Use these in messages: {vars.map((v) => <code key={v} style={{ marginRight: 6 }}>{`{${v}}`}</code>)}</p>
    <div style={{ display: 'grid', gap: 10 }}>{steps.map((s, i) => (
      <div key={s.id} className="rk-step">
        <div className="rk-step-head">
          <span className="rk-step-no">{i + 1}</span><span title={s.type}>{ICON[s.type]}</span>
          <input className="rk-input rk-sm" style={{ flex: 1, fontWeight: 700 }} value={s.name ?? ''} placeholder={s.id} onChange={(e) => upd(i, { name: e.target.value })} disabled={!build} aria-label="Step name" />
          {build && <><button className="rk-x" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</button><button className="rk-x" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</button><button className="rk-x" disabled={steps.length === 1} onClick={() => setSteps((all) => removeStep(all, s.id))} aria-label="Delete step">🗑</button></>}
        </div>
        <StepFields s={s} steps={steps} upd={(p) => upd(i, p)} build={build} />
      </div>))}</div>
    {build && <div className="rk-addstep">{TYPES.map(([t, ic, l]) => <button key={t} className="rk-btn ghost xs" onClick={() => setSteps((all) => [...all, newStep(t, all)])}>{ic} {l}</button>)}</div>}
  </section>;
}

// ------------------------------------------------------------------ the canvas
type NodeData = { step: Step; start: boolean; build: boolean };
function StepNode({ data, selected }: NodeProps<Node<NodeData>>) {
  const s = data.step;
  const preview = s.type === 'action' ? (ACTIONS.find(([k]) => k === s.action)?.[1] ?? '') + (s.text && s.action !== 'booking' ? `\n${s.text}` : '') : s.text ?? '';
  return <div className={`rk-node t-${s.type} ${selected ? 'sel' : ''}`}>
    {!data.start && <Handle type="target" position={Position.Left} className="rk-h in" />}
    <div className="rk-node-head"><span>{ICON[s.type]}</span><b>{s.name || LABEL[s.type]}</b>{data.start && <span className="rk-node-start">▶ Start</span>}</div>
    {preview && <div className="rk-node-text">{preview}</div>}
    {s.type === 'question' && <div className="rk-node-meta">Saves the answer as <code>{`{${s.save_as}}`}</code></div>}
    {(s.type === 'buttons' || s.type === 'list') && <div className="rk-node-opts">{s.type === 'list' && <div className="rk-node-meta">☰ {s.button}</div>}
      {s.options!.map((o, k) => <div key={k} className="rk-node-opt"><span>{o.label}</span><Handle type="source" id={`o${k}`} position={Position.Right} className={`rk-h out ${o.next ? 'linked' : ''}`} /></div>)}</div>}
    {linksNext(s) && <div className="rk-node-opt next"><span>Then</span><Handle type="source" id="next" position={Position.Right} className={`rk-h out ${s.next ? 'linked' : ''}`} /></div>}
    {s.type === 'end' && <div className="rk-node-meta">🏁 The chat ends here</div>}
    {s.type === 'action' && s.action === 'booking' && <div className="rk-node-meta">The workshop booking takes over</div>}
  </div>;
}
const nodeTypes = { step: StepNode };

function Canvas({ steps, setSteps, build, vars, definition }: { steps: Step[]; setSteps: (fn: (s: Step[]) => Step[]) => void; build: boolean; vars: string[]; definition: any }) {
  const rf = useReactFlow(); const [sel, setSel] = useState<string | null>(null); const wrap = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState<Record<string, { width: number; height: number }>>({});   // measured sizes (React Flow needs them back in controlled mode)
  const auto = useMemo(() => autoLayout(steps), [steps.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const nodes: Node<NodeData>[] = steps.map((s, i) => ({ id: s.id, type: 'step', position: s.pos ?? auto[s.id] ?? { x: 0, y: 0 }, data: { step: s, start: i === 0, build }, selected: s.id === sel, deletable: build && steps.length > 1, ...(dims[s.id] ? { measured: dims[s.id] } : {}) }));
  const edges: Edge[] = [];
  for (const s of steps) {
    if (s.next && linksNext(s)) edges.push({ id: `${s.id}>next`, source: s.id, sourceHandle: 'next', target: s.next, markerEnd: { type: MarkerType.ArrowClosed }, deletable: build });
    (s.options ?? []).forEach((o, k) => { if (o.next) edges.push({ id: `${s.id}>o${k}`, source: s.id, sourceHandle: `o${k}`, target: o.next, markerEnd: { type: MarkerType.ArrowClosed }, deletable: build }); });
  }
  const unlink = (edgeId: string) => { const [src, h] = edgeId.split('>'); setSteps((all) => all.map((s) => s.id !== src ? s : h === 'next' ? { ...s, next: null } : { ...s, options: s.options!.map((o, k) => (`o${k}` === h ? { ...o, next: null } : o)) })); };
  const onNodesChange = useCallback((changes: NodeChangeset<Node<NodeData>>) => {
    for (const c of changes) {
      if (c.type === 'dimensions' && c.dimensions) { const d = c.dimensions; setDims((m) => ({ ...m, [c.id]: d })); }
      if (c.type === 'position' && c.position && build) { const p = { x: Math.round(c.position.x), y: Math.round(c.position.y) }; setSteps((all) => all.map((s) => (s.id === c.id ? { ...s, pos: p } : s))); }
      if (c.type === 'select') setSel((cur) => (c.selected ? c.id : cur === c.id ? null : cur));
      if (c.type === 'remove' && build) { setSteps((all) => (all.length > 1 ? removeStep(all, c.id) : all)); setSel(null); }
    }
  }, [build, setSteps]);
  const onEdgesChange = useCallback((changes: EdgeChangeset<Edge>) => { if (build) for (const c of changes) if (c.type === 'remove') unlink(c.id); }, [build]); // eslint-disable-line react-hooks/exhaustive-deps
  const onConnect = useCallback((c: Connection) => {
    if (!build || !c.source || !c.target || c.source === c.target) return;
    setSteps((all) => all.map((s) => s.id !== c.source ? s : c.sourceHandle === 'next' ? { ...s, next: c.target } : { ...s, options: s.options!.map((o, k) => (`o${k}` === c.sourceHandle ? { ...o, next: c.target } : o)) }));
  }, [build, setSteps]);
  const add = (type: Step['type'], at?: Pos) => {
    const center = at ?? rf.screenToFlowPosition({ x: (wrap.current?.getBoundingClientRect().left ?? 0) + (wrap.current?.clientWidth ?? 600) / 2, y: (wrap.current?.getBoundingClientRect().top ?? 0) + 120 });
    let made: Step | null = null;
    setSteps((all) => { made = newStep(type, all, { x: Math.round(center.x), y: Math.round(center.y) }); return [...all, made]; });
    setTimeout(() => { if (made) setSel((made as Step).id); }, 0);
  };
  const onDrop = (e: DragEvent) => { e.preventDefault(); const t = e.dataTransfer.getData('application/rk-step') as Step['type']; if (t && build) add(t, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })); };
  const cur = steps.find((s) => s.id === sel) ?? null; const idx = cur ? steps.indexOf(cur) : -1;
  const upd = (p: Partial<Step>) => setSteps((all) => all.map((s) => (s.id === sel ? { ...s, ...p } : s)));
  return (
    <div className="rk-flowwrap">
      {build && <aside className="rk-palette">
        <b style={{ fontSize: 13 }}>Drag onto the canvas</b>
        {TYPES.map(([t, ic, l, d]) => <div key={t} className="rk-pal" draggable onDragStart={(e) => { e.dataTransfer.setData('application/rk-step', t); e.dataTransfer.effectAllowed = 'move'; }} onClick={() => add(t)} title="Drag, or click to add">
          <span>{ic}</span><div><b>{l}</b><small>{d}</small></div></div>)}
        <button className="rk-btn ghost xs" style={{ marginTop: 6 }} onClick={() => { setSteps((all) => all.map((s) => ({ ...s, pos: null }))); setTimeout(() => rf.fitView({ padding: 0.2 }), 50); }}>✨ Tidy up</button>
        <p className="rk-hint" style={{ marginTop: 6 }}>Join a dot on the right of a step to the next step. Click a line and press Delete to remove it.</p>
      </aside>}
      <div className="rk-flow" ref={wrap} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }} onDrop={onDrop}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} onPaneClick={() => setSel(null)}
          nodesDraggable={build} nodesConnectable={build} elementsSelectable fitView fitViewOptions={{ padding: 0.15, minZoom: 0.7, maxZoom: 1, nodes: steps.slice(0, 4).map((s) => ({ id: s.id })) }} minZoom={0.2} maxZoom={1.5} deleteKeyCode={build ? ['Backspace', 'Delete'] : null} proOptions={{ hideAttribution: true }}
          defaultEdgeOptions={{ type: 'smoothstep', style: { strokeWidth: 2, stroke: '#7c5cff' } }}>
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.4} color="#cfc6ff" />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable nodeColor={(n) => ({ message: '#2bb3ff', buttons: '#7c5cff', list: '#9b5cff', question: '#ff9f1c', action: '#1fcf9a', end: '#ff5fa2' } as Record<string, string>)[(n.data as NodeData).step.type] ?? '#ccc'} />
        </ReactFlow>
      </div>
      <aside className="rk-flowside">
        {cur ? <div className="rk-card" style={{ padding: 14 }}>
          <div className="rk-toolbar" style={{ margin: '0 0 8px' }}><b>{ICON[cur.type]} {LABEL[cur.type]}{idx === 0 ? ' · ▶ Start' : ''}</b><button className="rk-x" onClick={() => setSel(null)} aria-label="Close">✕</button></div>
          <input className="rk-input rk-sm" style={{ fontWeight: 700, marginBottom: 8 }} value={cur.name ?? ''} placeholder={cur.id} disabled={!build} onChange={(e) => upd({ name: e.target.value })} aria-label="Step name" />
          <StepFields s={cur} steps={steps} upd={upd} build={build} />
          <p className="rk-hint" style={{ marginTop: 8 }}>Use in messages: {vars.map((v) => <code key={v} style={{ marginRight: 4 }}>{`{${v}}`}</code>)}</p>
          {build && <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
            {idx > 0 && <button className="rk-btn ghost xs" onClick={() => setSteps((all) => [cur, ...all.filter((s) => s.id !== cur.id)])}>▶ Make this the start</button>}
            <button className="rk-btn ghost xs" onClick={() => setSteps((all) => { const c = { ...cur, id: newStep(cur.type, all).id, name: `${cur.name ?? LABEL[cur.type]} (copy)`, pos: cur.pos ? { x: cur.pos.x + 40, y: cur.pos.y + 40 } : null }; return [...all, c]; })}>Duplicate</button>
            {steps.length > 1 && <button className="rk-btn ghost xs" onClick={() => { setSteps((all) => removeStep(all, cur.id)); setSel(null); }}>🗑 Delete step</button>}
          </div>}
        </div> : <Simulator definition={definition} />}
      </aside>
    </div>
  );
}

// ------------------------------------------------------------------ the phone simulator
type Bubble = { who: 'bot' | 'me' | 'note'; text: string; buttons?: { id: string; title: string }[]; list?: { button: string; rows: { id: string; title: string }[] } };
function Simulator({ definition }: { definition: any }) {
  const [chat, setChat] = useState<Bubble[]>([]); const [state, setState] = useState<any>(null); const [text, setText] = useState(''); const [err, setErr] = useState(''); const [openList, setOpenList] = useState<number | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [chat]);
  const sendIt = async (t: string, replyId?: string) => {
    setErr(''); setOpenList(null); const mine: Bubble[] = [...chat, { who: 'me', text: t }];
    try {
      const r = (await api.post('/api/bots/simulate', { definition, state, input: { text: t, replyId: replyId ?? null } })).data;
      const add: Bubble[] = r.out.map((o: any) => (o.type === 'text' ? { who: 'bot', text: o.text } : o.type === 'buttons' ? { who: 'bot', text: o.body, buttons: o.buttons } : { who: 'bot', text: o.body, list: { button: o.button, rows: o.rows } }));
      for (const a of r.actions) add.push({ who: 'note', text: a.action === 'booking' ? '📅 Here the workshop booking takes over (open times list → child name → grade → payment link).' : a.action === 'enquiry' ? `🗂 Saves an enquiry in the CRM: ${Object.entries(a.vars).filter(([k]) => !['phone', 'org'].includes(k)).map(([k, v]) => `${k} = ${v}`).join(', ')}` : '🙋 Hands over: bots pause for 24 hours for this number and your team is e-mailed.' });
      if (!r.state && !r.out.length && !r.actions.length) add.push({ who: 'note', text: 'The chat ended.' });
      setChat([...mine, ...add]); setState(r.state);
    } catch (e) { setChat(mine); setErr(friendly(e)); }
  };
  return (
    <aside className="rk-sim">
      <div className="rk-sim-head"><b>📱 Try it</b><button className="rk-btn ghost xs" onClick={() => { setChat([]); setState(null); setErr(''); }}>Restart</button></div>
      <div className="rk-sim-body">
        {!chat.length && <p className="rk-sim-hint">Type any message (e.g. “hi”) to start this bot. Nothing is sent to WhatsApp. Click a step on the canvas to edit it.</p>}
        {chat.map((b, i) => <div key={i} className={`rk-bub ${b.who}`}>
          <div className="t">{b.text}</div>
          {b.buttons && <div className="rk-bub-btns">{b.buttons.map((x) => <button key={x.id} onClick={() => void sendIt(x.title, x.id)} disabled={i !== chat.length - 1}>{x.title}</button>)}</div>}
          {b.list && <div className="rk-bub-btns"><button disabled={i !== chat.length - 1} onClick={() => setOpenList(openList === i ? null : i)}>☰ {b.list.button}</button>
            {openList === i && <div className="rk-bub-list">{b.list.rows.map((x) => <button key={x.id} onClick={() => void sendIt(x.title, x.id)}>{x.title}</button>)}</div>}</div>}
        </div>)}
        <div ref={end} />
      </div>
      {err && <div className="rk-alert bad" style={{ margin: 8 }}>{err}</div>}
      <form className="rk-sim-input" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { void sendIt(text.trim()); setText(''); } }}><input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message" aria-label="Message" /><button aria-label="Send">➤</button></form>
    </aside>
  );
}
