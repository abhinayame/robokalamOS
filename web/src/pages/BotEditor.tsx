import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Background, BackgroundVariant, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type Edge, type EdgeChangeset, type Node, type NodeChangeset, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { useFetch, useToast } from '../components/ui';
import { TRIGGER_LABEL } from './Bots';
import { LANG_LABEL } from './demoStyle';
import { LinkMedia, UrlPreview } from '../components/MediaPreview';
import { IntegrationFields, integrationPreview, NEW_PALETTE, NEW_TYPES, newIntegrationStep, useRefs } from './botSteps';

type Opt = { label: string; next: string | null };
type Pos = { x: number; y: number };
type Rule = { when: string; var?: string | null; value?: string | null; from?: number | null; to?: number | null; next: string | null };
type Step = { id: string; type: 'message' | 'buttons' | 'list' | 'question' | 'action' | 'end' | 'condition' | 'media' | 'wait' | 'jump' | 'crm' | 'ai' | 'form' | 'api_request' | 'webhook' | 'set_field' | 'assign_team' | 'email' | 'template'; name?: string | null; text?: string | null; next?: string | null; options?: Opt[]; button?: string; save_as?: string; kind?: string; action?: string; pos?: Pos | null;
  rules?: Rule[]; else_next?: string | null; url?: string; caption?: string | null; filename?: string | null; seconds?: number; flow_id?: string; status?: string | null; hot?: boolean | null; note?: string | null;
  fields?: Field[]; meta_flow_id?: string | null; error_next?: string | null; [k: string]: any };
type Field = { key: string; label: string; kind: string; options: string[]; required: boolean };
const TYPES: [Step['type'], string, string, string][] = [
  ['message', '💬', 'Message', 'Send a text'], ['buttons', '🔘', 'Buttons', 'Up to 3 choices'], ['list', '📋', 'List', 'Up to 10 choices'],
  ['question', '❓', 'Question', 'Ask and save the answer'], ['form', '📝', 'Form', 'Several answers at once'], ['condition', '🔀', 'Condition', 'Branch: answer, hours, parent'], ['media', '🖼', 'Media', 'Image, PDF or video'],
  ['action', '⚡', 'Action', 'Book, enquiry, fees, hand over'], ['ai', '🤖', 'AI answer', 'Answer from your facts'], ['crm', '🏷', 'Update CRM', 'Status, hot lead, note'],
  ['wait', '⏱', 'Wait', 'Pause, then carry on'], ['jump', '↪', 'Go to bot', 'Continue in another bot'], ...(NEW_PALETTE as any), ['end', '🏁', 'End', 'Finish the chat']];
const ICON: Record<string, string> = Object.fromEntries(TYPES.map(([t, i]) => [t, i]));
const LABEL: Record<string, string> = Object.fromEntries(TYPES.map(([t, , l]) => [t, l]));
const ACTIONS: [string, string][] = [['booking', '📅 Start workshop booking'], ['camps', '🏕️ Show holiday camps + book'], ['workshop_dates', '📅 Find free school workshop dates'], ['workshop_request', '🏫 Save a school workshop request'], ['enquiry', '🗂 Save enquiry in the CRM'], ['handoff', '🙋 Hand over to the team'],
  ['fees', '💰 Parent: fees due + pay link'], ['next_class', '📅 Parent: next class'], ['attendance', '✅ Parent: attendance'], ['progress', '✨ Parent: latest progress note'], ['refer', '🎁 Parent: invite-a-friend link']];
const CONDS: [string, string][] = [['known_parent', 'Is an enrolled family'], ['new_contact', 'Is a new contact'], ['office_hours', 'Within office hours'], ['after_hours', 'Outside office hours'], ['answer_is', 'An answer is…'], ['answer_contains', 'An answer contains…'], ['grade_between', 'Grade is between…']];
const STATUSES = ['new', 'contacted', 'interested', 'follow_up', 'demo_scheduled', 'demo_attended', 'converted', 'not_interested', 'lost'];
const condNeedsVar = (w: string) => ['answer_is', 'answer_contains', 'grade_between'].includes(w);
const waitLabel = (sec = 0) => sec % 86400 === 0 ? `${sec / 86400} day${sec === 86400 ? '' : 's'}` : sec % 3600 === 0 ? `${sec / 3600} hour${sec === 3600 ? '' : 's'}` : sec % 60 === 0 ? `${sec / 60} minute${sec === 60 ? '' : 's'}` : `${sec} seconds`;
const targets = (s: Step) => [s.next, ...(s.options ?? []).map((o) => o.next), ...(s.rules ?? []).map((r) => r.next), s.else_next, s.error_next];
const KINDS: [string, string][] = [['text', 'Any text'], ['name', 'A name'], ['grade', 'A grade (1-12)'], ['number', 'A number'], ['email', 'An e-mail'], ['phone', 'A mobile number']];
const linksNext = (s: Step) => ['message', 'question', 'media', 'wait', 'crm', 'ai', 'form', ...NEW_TYPES].includes(s.type) || (s.type === 'action' && s.action !== 'booking' && s.action !== 'camps' && s.action !== 'handoff');

function newStep(type: Step['type'], steps: Step[], pos?: Pos): Step {
  let n = steps.length + 1; while (steps.some((s) => s.id === `${type}_${n}`)) n++;
  const id = `${type}_${n}`; const p = pos ?? null;
  if (type === 'message') return { id, type, name: 'Message', text: 'Write your message…', next: null, pos: p };
  if (type === 'buttons') return { id, type, name: 'Buttons', text: 'Choose one:', options: [{ label: 'Option 1', next: null }, { label: 'Option 2', next: null }], pos: p };
  if (type === 'list') return { id, type, name: 'List', text: 'Pick one:', button: 'Choose', options: [{ label: 'Option 1', next: null }, { label: 'Option 2', next: null }], pos: p };
  if (type === 'question') return { id, type, name: 'Question', text: "What is your child's name?", save_as: `answer_${n}`, kind: 'text', next: null, pos: p };
  if (type === 'action') return { id, type, name: 'Action', action: 'handoff', text: 'A counsellor will reply here shortly.', next: null, pos: p };
  if (type === 'condition') return { id, type, name: 'Condition', rules: [{ when: 'office_hours', next: null }], else_next: null, pos: p };
  if (type === 'media') return { id, type, name: 'Media', kind: 'image', url: 'https://', caption: null, next: null, pos: p };
  if (type === 'wait') return { id, type, name: 'Wait', seconds: 600, next: null, pos: p };
  if (type === 'jump') return { id, type, name: 'Go to bot', flow_id: '', pos: p };
  if (type === 'crm') return { id, type, name: 'Update CRM', status: 'interested', hot: false, note: null, next: null, pos: p };
  if (type === 'ai') return { id, type, name: 'AI answer', text: null, next: null, pos: p };
  if ((NEW_TYPES as readonly string[]).includes(type)) return newIntegrationStep(type, id, p);
  if (type === 'form') return { id, type, name: 'Form', text: 'Please share a few details so we can help you:', button: 'Fill in', fields: [{ key: 'child_name', label: "Child's name", kind: 'name', options: [], required: true }, { key: 'grade', label: 'Grade', kind: 'grade', options: [], required: true }], meta_flow_id: null, next: null, pos: p };
  return { id, type, name: 'End', text: 'Thank you!', pos: p };
}
/** Steps without a saved position are laid out left to right by how far they are from the start. */
function autoLayout(steps: Step[]): Record<string, Pos> {
  const out: Record<string, Pos> = {}; if (!steps.length) return out;
  const by = new Map(steps.map((s) => [s.id, s])); const depth = new Map<string, number>([[steps[0]!.id, 0]]); const queue = [steps[0]!.id];
  while (queue.length) { const id = queue.shift()!; const s = by.get(id)!; const d = depth.get(id)!; for (const t of targets(s)) if (t && by.has(t) && !depth.has(t)) { depth.set(t, d + 1); queue.push(t); } }
  const maxD = Math.max(0, ...depth.values()); const rows: Record<number, number> = {};
  const tall = (s: Step) => 110 + 22 * (s.fields?.length ?? 0) + 34 * ((s.options?.length ?? 0) + (s.rules?.length ?? 0) + (s.type === 'condition' ? 1 : 0)) + (s.text && s.text.length > 80 ? 40 : 0);   // a rough height, so steps do not overlap
  for (const s of steps) { const d = depth.get(s.id) ?? maxD + 1; const y = rows[d] ?? 0; out[s.id] = { x: d * 340, y }; rows[d] = y + tall(s) + 40; }
  return out;
}

/** The bot editor: a drag-and-drop canvas (or a simple list), the trigger, and a phone simulator that runs the bot as you edit it. */
export default function BotEditor() {
  const { id = '' } = useParams(); const { can } = useAuth(); const build = can('comms:manage'); const toast = useToast();
  const q = useFetch(() => api.get(`/api/bots/flows/${id}`).then((r) => r.data), [id]);
  const [f, setF] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [dirty, setDirty] = useState(false);
  const [view, setView] = useState<'canvas' | 'list'>(() => { try { return (localStorage.getItem('rk-bot-view') as any) || 'canvas'; } catch { return 'canvas'; } });
  const [showTrigger, setShowTrigger] = useState(false); const [panel, setPanel] = useState<'' | 'ab' | 'history' | 'options'>(''); const [editB, setEditB] = useState(false);
  useEffect(() => { if (q.data) { setF(q.data.has_draft ? { ...q.data, live_definition: q.data.definition, definition: q.data.draft_definition } : q.data); setDirty(false); if (!q.data.ab_split) setEditB(false); } }, [q.data]);
  useEffect(() => { try { localStorage.setItem('rk-bot-view', view); } catch { /* private mode */ } }, [view]);
  const fl = useFetch(() => api.get('/api/bots/flows').then((r) => (r.data.flows as any[]).filter((x) => x.id !== id).map((x) => ({ id: x.id as string, name: x.name as string }))), [id]);
  const flows = fl.data ?? [];
  if (!f) return <div className="rkf-admin"><div className="rk-card"><p className="rk-note">{q.error ? friendly(q.error) : 'Loading…'}</p></div></div>;
  const B = editB && !!f.ab_definition;                                                  // Phase 37: editing version B of an A/B test
  const def = B ? f.ab_definition : f.definition;
  const steps: Step[] = def.steps;
  const set = (patch: any) => { setF((cur: any) => ({ ...cur, ...patch })); setDirty(true); };
  const setSteps = (fn: (s: Step[]) => Step[]) => { setF((cur: any) => (B ? { ...cur, ab_definition: { steps: fn(cur.ab_definition.steps) } } : { ...cur, definition: { steps: fn(cur.definition.steps) } })); setDirty(true); };
  const save = async (active?: boolean) => {
    setBusy(true); setErr('');
    try {
      if (B) { await api.put(`/api/bots/flows/${id}/ab`, { definition: f.ab_definition, split: f.ab_split }); toast('Version B saved.'); q.reload(); return; }
      await api.put(`/api/bots/flows/${id}`, { name: f.name, description: f.description, trigger_type: f.trigger_type, keywords: f.keywords, match_mode: f.match_mode, priority: Number(f.priority) || 0, lang: f.lang ?? 'en', definition: f.definition });
      if (active !== undefined) await api.post(`/api/bots/flows/${id}/active`, { active });
      toast(active === true ? 'Saved and live on WhatsApp.' : active === false ? 'Saved and switched off.' : 'Saved.'); q.reload();
    } catch (e) { setErr(friendly(e)); } finally { setBusy(false); }
  };
  // Phase 41: step changes can be kept as a draft (people chatting keep the live version) and published when ready
  const saveDraft = async () => { setBusy(true); setErr(''); try { await api.put(`/api/bots/flows/${id}/draft`, { definition: f.definition }); toast('Draft saved. The live bot is unchanged.'); q.reload(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const publish = async () => {
    setBusy(true); setErr('');
    try {
      await api.put(`/api/bots/flows/${id}/draft`, { definition: f.definition });
      await api.post(`/api/bots/flows/${id}/publish`, {});
      await api.put(`/api/bots/flows/${id}`, { name: f.name, description: f.description, trigger_type: f.trigger_type, keywords: f.keywords, match_mode: f.match_mode, priority: Number(f.priority) || 0, lang: f.lang ?? 'en', definition: f.definition });
      toast(f.active ? 'Published: live on WhatsApp now.' : 'Published. Switch the bot on to go live.'); q.reload();
    } catch (e) { setErr(friendly(e)); } finally { setBusy(false); }
  };
  const discard = async () => { if (!confirm('Throw away the draft and go back to the live version?')) return; setBusy(true); try { await api.del(`/api/bots/flows/${id}/draft`); toast('Draft discarded.'); q.reload(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const hasDraft = !!f.live_definition;
  const vars = ['name', 'org', ...steps.filter((s) => s.type === 'question').map((s) => s.save_as!), ...steps.filter((s) => s.type === 'buttons' || s.type === 'list').map((s) => `${s.id}_choice`)];
  return (
    <div className="rkf-admin">
      <div className="rk-toolbar" style={{ marginBottom: 10 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><Link className="rk-btn ghost sm" to="/bots">← Bots</Link>
          <input className="rk-input" style={{ fontWeight: 700, fontSize: 17, maxWidth: 320 }} value={f.name} onChange={(e) => set({ name: e.target.value })} disabled={!build} aria-label="Bot name" />
          <span className={`rk-chip ${f.active ? 'ok' : 'grey'}`}>{f.active ? '● Live' : 'Off'}</span>{dirty && <span className="rk-chip warn">Unsaved changes</span>}{hasDraft && !B && <span className="rk-chip" title={f.draft_updated_at ? `Saved ${new Date(f.draft_updated_at).toLocaleString()}` : ''}>📝 Draft (not live yet)</span>}
          {f.lang && f.lang !== 'en' && <span className="rk-chip">{LANG_LABEL[f.lang]}</span>}
          {f.ab_split > 0 && <div className="rk-filters" role="tablist" aria-label="Which version to edit"><button aria-pressed={!B} onClick={() => setEditB(false)}>Version A</button><button aria-pressed={B} onClick={() => setEditB(true)}>Version B 🧪</button></div>}
          <button className="rk-btn ghost xs" onClick={() => setShowTrigger(!showTrigger)}>⚡ {f.trigger_type === 'keyword' ? `Starts on: ${f.keywords.slice(0, 3).join(', ')}${f.keywords.length > 3 ? '…' : ''}` : TRIGGER_LABEL[f.trigger_type]} ▾</button></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div className="rk-filters" role="tablist"><button aria-pressed={view === 'canvas'} onClick={() => setView('canvas')}>🎨 Canvas</button><button aria-pressed={view === 'list'} onClick={() => setView('list')}>☰ List</button></div>
          <button className="rk-btn ghost sm" aria-pressed={panel === 'ab'} onClick={() => setPanel(panel === 'ab' ? '' : 'ab')}>🧪 A/B test{f.ab_split > 0 ? ' ●' : ''}</button>
          <button className="rk-btn ghost sm" aria-pressed={panel === 'options'} onClick={() => setPanel(panel === 'options' ? '' : 'options')}>📊 Results by option</button>
          <button className="rk-btn ghost sm" aria-pressed={panel === 'history'} onClick={() => setPanel(panel === 'history' ? '' : 'history')}>🕘 History</button>
          {build && (B ? <button className="rk-btn primary sm" disabled={busy} onClick={() => void save()}>Save version B</button>
            : <>{hasDraft && <button className="rk-btn ghost sm" disabled={busy} onClick={() => void discard()}>Discard draft</button>}<button className="rk-btn ghost sm" disabled={busy || (!dirty && hasDraft)} onClick={() => void saveDraft()}>Save draft</button><button className="rk-btn primary sm" disabled={busy || (!dirty && !hasDraft)} onClick={() => void publish()}>Publish</button>
              <button className="rk-btn ghost sm" disabled={busy || dirty || hasDraft} title={dirty || hasDraft ? 'Publish your changes first' : ''} onClick={() => void save(!f.active)}>{f.active ? 'Switch off' : 'Switch on'}</button></>)}
        </div>
      </div>
      {err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
      {showTrigger && <TriggerCard f={f} set={set} build={build} />}
      {panel === 'ab' && <AbPanel f={f} build={build} dirty={dirty} onChanged={(b?: boolean) => { if (b !== undefined) setEditB(b); q.reload(); }} />}
      {panel === 'options' && <OptionsPanel id={id} />}
      {panel === 'history' && <HistoryPanel id={id} build={build} dirty={dirty} onRestored={() => { setEditB(false); q.reload(); }} />}
      {B && <div className="rk-alert" style={{ marginBottom: 10, background: 'var(--rk-soft, #f3f0ff)' }}>🧪 You are editing <b>version B</b>. {f.ab_split}% of new conversations get it. Changes here do not touch version A.</div>}
      {view === 'canvas'
        ? <ReactFlowProvider key={B ? 'B' : 'A'}><Canvas steps={steps} setSteps={setSteps} build={build} vars={vars} definition={def} flows={flows} flowId={id} /></ReactFlowProvider>
        : <div className="rk-botedit"><ListView steps={steps} setSteps={setSteps} build={build} vars={vars} flows={flows} /><Simulator definition={def} /></div>}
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
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5, marginTop: 10 }}>Language <select className="rk-input rk-sm" style={{ width: 160 }} value={f.lang ?? 'en'} disabled={!build} onChange={(e) => set({ lang: e.target.value })}>{Object.entries(LANG_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select> <span style={{ color: 'var(--rk-muted)' }}>When bots share a keyword, people get the one in their language (from the script they write in, a voice note, or sending "Telugu" / "Hindi").</span></label>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5, marginTop: 10 }}>Priority <input className="rk-input rk-sm" style={{ width: 80 }} inputMode="numeric" value={f.priority} disabled={!build} onChange={(e) => set({ priority: e.target.value.replace(/[^\d-]/g, '') })} /> <span style={{ color: 'var(--rk-muted)' }}>If two bots match, the higher number wins.</span></label>
  </section>;
}


/** Phase 37: run version B for a share of new conversations and see which one gets more leads (or more finishes). */
function AbPanel({ f, build, dirty, onChanged }: { f: any; build: boolean; dirty: boolean; onChanged: (editB?: boolean) => void }) {
  const toast = useToast(); const [split, setSplit] = useState(50); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const r = useFetch(() => api.get(`/api/bots/flows/${f.id}/ab`).then((x) => x.data), [f.id, f.ab_split, f.ab_started_at]);
  const act = async (fn: () => Promise<unknown>, msg: string, b?: boolean) => { setBusy(true); setErr(''); try { await fn(); toast(msg); onChanged(b); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const d: any = r.data;
  return <section className="rk-card" style={{ marginBottom: 12 }}>
    <h2 style={{ margin: '0 0 6px' }}>🧪 A/B test</h2>
    {err && <div className="rk-alert bad" style={{ marginBottom: 8 }}>{err}</div>}
    {!f.ab_split ? <>
      <p className="rk-note" style={{ marginTop: 0 }}>Try a different welcome message or order of questions on some people and keep the one that works better. Version B starts as a copy of this bot; then change what you want to test. Each person always gets the same version.</p>
      {build && <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5 }}>Share that gets B <input type="range" min={10} max={90} step={5} value={split} onChange={(e) => setSplit(Number(e.target.value))} /> <b>{split}%</b></label>
        <button className="rk-btn primary sm" disabled={busy || dirty} title={dirty ? 'Save your changes first' : undefined} onClick={() => act(() => api.put(`/api/bots/flows/${f.id}/ab`, { definition: f.definition, split }), 'Test started. Now edit version B.', true)}>Start test</button>
        {dirty && <span className="rk-hint">Save your changes first.</span>}</div>}
    </> : !d?.running ? <p className="rk-note">Loading…</p> : <>
      <p className="rk-note" style={{ marginTop: 0 }}>{d.split}% of new conversations get B, since {new Date(d.started_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}. Judged on {d.metric === 'lead' ? 'leads (enquiry saved or workshop booked)' : 'people reaching the end'}.</p>
      <table className="rk-table" style={{ maxWidth: 640 }}><thead><tr><th /><th>Started</th><th>Finished</th>{d.metric === 'lead' && <th>Leads</th>}<th>Asked for a person</th><th>Success rate</th></tr></thead><tbody>
        {(['A', 'B'] as const).map((v) => { const x = d.variants[v]; return <tr key={v}><td><b>Version {v}</b></td><td>{x.started}</td><td>{x.finished}</td>{d.metric === 'lead' && <td>{x.leads}</td>}<td>{x.handoffs}</td><td><b>{x.rate == null ? '—' : `${x.rate}%`}</b>{d.verdict.leader === v && <span className={`rk-chip ${d.verdict.confident ? 'ok' : 'warn'}`} style={{ marginLeft: 6 }}>{d.verdict.confident ? 'Winner' : 'Ahead'}</span>}</td></tr>; })}
      </tbody></table>
      <p className="rk-note">{d.verdict.message}</p>
      {build && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="rk-btn ghost sm" disabled={busy} onClick={() => window.confirm('Keep version B? It replaces the bot (the old one stays in History).') && act(() => api.post(`/api/bots/flows/${f.id}/ab/winner`, { variant: 'B' }), 'Version B is now the bot.', false)}>✓ Keep B</button>
        <button className="rk-btn ghost sm" disabled={busy} onClick={() => window.confirm('Keep version A and end the test?') && act(() => api.post(`/api/bots/flows/${f.id}/ab/winner`, { variant: 'A' }), 'Kept version A. Test ended.', false)}>✓ Keep A</button>
        <button className="rk-btn ghost sm" disabled={busy} onClick={() => window.confirm('Stop the test without choosing? Version B is thrown away.') && act(() => api.del(`/api/bots/flows/${f.id}/ab`), 'Test stopped.', false)}>Stop test</button>
      </div>}
    </>}
  </section>;
}

/** Phase 37: every saved version of the bot, with undo and restore. */
/** Phase 45: what families chose at each menu, and what happened in the next 24 hours. These are estimates from timing, not WhatsApp statuses. */
function OptionsPanel({ id }: { id: string }) {
  const [days, setDays] = useState(30);
  const q = useFetch(() => api.get(`/api/bots/flows/${id}/options?days=${days}`).then((r) => r.data), [id, days]);
  const d: any = q.data;
  const groups: [string, any[]][] = [];
  for (const o of d?.options ?? []) { const g = groups.find((x) => x[0] === o.step_id); if (g) g[1].push(o); else groups.push([o.step_id, [o]]); }
  const pct = (n: number | null) => n == null ? '' : `${n}%`;
  return <section className="rk-card" style={{ marginBottom: 12 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}><h2 style={{ margin: 0 }}>📊 Results by option</h2>
      <div className="rk-filters" role="tablist" aria-label="Period">{[7, 30, 90].map((n) => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} days</button>)}</div></div>
    {q.error ? <div className="rk-alert bad" style={{ margin: '8px 0' }}>{friendly(q.error)}</div> : !d ? <p className="rk-note">Loading…</p>
      : !groups.length ? <p className="rk-note">This bot has no button or list steps, so there are no options to compare.</p>
      : <>{groups.map(([sid, opts]) => { const total = opts.reduce((a, o) => a + o.chosen, 0); return <div key={sid} style={{ marginTop: 12 }}>
          <h3 style={{ margin: '0 0 6px', fontSize: 15 }}>{opts[0].step_name} <span className="rk-hint">· {total} choice{total === 1 ? '' : 's'}</span></h3>
          <div style={{ overflowX: 'auto' }}><table className="rk-table"><thead><tr><th>Option</th><th>Chosen</th><th>People</th><th>Booked a demo</th><th>Handed to a person</th><th>Went quiet</th></tr></thead><tbody>
            {opts.map((o) => <tr key={o.option}><td><b>{o.label}</b>{total > 0 && <div style={{ height: 5, borderRadius: 3, marginTop: 4, background: 'var(--rk-soft, #eee)', maxWidth: 160 }}><div style={{ height: 5, borderRadius: 3, width: `${Math.round((o.chosen / total) * 100)}%`, background: 'var(--brand, #6c3fd1)' }} /></div>}</td>
              <td>{o.chosen}</td><td>{o.people}</td><td>{o.booked} <span className="rk-hint">{pct(o.booked_pct)}</span></td><td>{o.handed_over}</td><td>{o.went_quiet} <span className="rk-hint">{pct(o.quiet_pct)}</span></td></tr>)}
          </tbody></table></div></div>; })}
        <p className="rk-note" style={{ marginTop: 10 }}>ⓘ Estimated: {d.basis}</p></>}
  </section>;
}

function HistoryPanel({ id, build, dirty, onRestored }: { id: string; build: boolean; dirty: boolean; onRestored: () => void }) {
  const toast = useToast(); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const q = useFetch(() => api.get(`/api/bots/flows/${id}/versions`).then((r) => r.data), [id]);
  const act = async (fn: () => Promise<any>, msg: (r: any) => string) => { setBusy(true); setErr(''); try { const r = await fn(); toast(msg(r)); q.reload(); onRestored(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const d: any = q.data;
  return <section className="rk-card" style={{ marginBottom: 12 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}><h2 style={{ margin: 0 }}>🕘 History</h2>
      {build && <button className="rk-btn primary sm" disabled={busy || !d?.can_undo} onClick={() => (!dirty || window.confirm('You have unsaved changes. Undo the last saved change anyway? Unsaved changes are lost.')) && act(() => api.post(`/api/bots/flows/${id}/undo`), (r) => `Undone: back to version ${r.data.restored}.`)}>↶ Undo last change</button>}</div>
    {err && <div className="rk-alert bad" style={{ margin: '8px 0' }}>{err}</div>}
    <p className="rk-note">Each save keeps the version before it (the last 50). Undo steps back one change at a time; restoring a version keeps the current one in this list too.</p>
    {!d ? <p className="rk-note">Loading…</p> : !d.versions.length ? <p className="rk-note">No earlier versions yet. They appear after the first change you save.</p>
      : <table className="rk-table"><thead><tr><th>Version</th><th>Saved</th><th>By</th><th>Kept because</th><th>Steps</th><th /></tr></thead><tbody>
        {d.versions.map((v: any) => <tr key={v.id}><td><b>v{v.version}</b> <span className="rk-hint">{v.name}</span></td><td>{new Date(v.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td><td>{v.by_user ?? '—'}</td><td>{v.note === 'Undone change' ? <span className="rk-chip grey">Undone change</span> : v.note}</td><td>{v.steps}</td>
          <td>{build && <button className="rk-btn ghost xs" disabled={busy} onClick={() => window.confirm(`Restore version ${v.version}? The bot as it is now is kept in this list.`) && act(() => api.post(`/api/bots/flows/${id}/versions/${v.id}/restore`), () => `Restored version ${v.version}.`)}>Restore</button>}</td></tr>)}
      </tbody></table>}
  </section>;
}

/** The fields of one step (used by the list view and by the side panel of the canvas). */
function StepFields({ s, steps, upd, build, links = true, flows = [] }: { s: Step; steps: Step[]; upd: (p: Partial<Step>) => void; build: boolean; links?: boolean; flows?: { id: string; name: string }[] }) {
  const refs = useRefs();
  const nextSel = (value: string | null | undefined, onChange: (v: string | null) => void, empty = '🏁 End the chat here') => (
    <select className="rk-input rk-sm" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} disabled={!build} aria-label="Then go to">
      <option value="">{empty}</option>
      {steps.filter((x) => x.id !== s.id).map((x) => <option key={x.id} value={x.id}>{ICON[x.type]} {x.name || x.id}</option>)}
    </select>);
  return <div style={{ display: 'grid', gap: 8 }}>
    {s.type === 'action' && <select className="rk-input rk-sm" value={s.action} disabled={!build} onChange={(e) => upd({ action: e.target.value })}>{ACTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
    {['message', 'buttons', 'list', 'question', 'end', 'ai', 'form'].includes(s.type) || (s.type === 'action' && s.action !== 'booking' && s.action !== 'camps') ? <textarea className="rk-input" rows={s.type === 'message' ? 4 : 3} value={s.text ?? ''} disabled={!build} placeholder={s.type === 'ai' ? 'Question to answer (leave empty to answer their last message)' : s.type === 'end' || s.type === 'action' ? 'Message (optional)' : 'Message'} onChange={(e) => upd({ text: e.target.value })} /> : null}
    {s.type === 'form' && <FormFields s={s} upd={upd} build={build} />}
    {(NEW_TYPES as readonly string[]).includes(s.type) && <IntegrationFields s={s} upd={upd} build={build} refs={refs} nextSel={links ? nextSel : undefined} />}
    {s.type === 'ai' && <p className="rk-hint">Answers from the facts in Booking page settings → WhatsApp assistant (needs the AI key). If it is unsure, it hands over to your team.</p>}
    {s.type === 'media' && <div style={{ display: 'grid', gap: 6 }}>
      <select className="rk-input rk-sm" value={s.kind} disabled={!build} onChange={(e) => upd({ kind: e.target.value })}><option value="image">🖼 Image</option><option value="document">📄 Document (PDF)</option><option value="video">🎬 Video</option></select>
      <input className="rk-input rk-sm" value={s.url ?? ''} disabled={!build} placeholder="https://… (a public link to the file)" onChange={(e) => upd({ url: e.target.value })} />
      {s.kind === 'document' && <input className="rk-input rk-sm" value={s.filename ?? ''} disabled={!build} placeholder="File name shown, e.g. Robokalam-brochure.pdf" onChange={(e) => upd({ filename: e.target.value || null })} />}
      <input className="rk-input rk-sm" value={s.caption ?? ''} disabled={!build} placeholder="Caption (optional)" onChange={(e) => upd({ caption: e.target.value || null })} />
      {s.url !== 'https://' && <UrlPreview url={s.url} kind={s.kind ?? 'image'} name={s.filename} />}
      <p className="rk-hint">Tip: upload the file to your website or Google Drive (shared as "anyone with the link") and paste the direct link.</p></div>}
    {s.type === 'wait' && <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <span className="rk-mini">Wait</span><input className="rk-input rk-sm" style={{ width: 80 }} inputMode="numeric" disabled={!build} value={Math.round((s.seconds ?? 600) / (s.seconds! % 86400 === 0 ? 86400 : s.seconds! % 3600 === 0 ? 3600 : 60))}
        onChange={(e) => { const n = Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1); const unit = s.seconds! % 86400 === 0 ? 86400 : s.seconds! % 3600 === 0 ? 3600 : 60; upd({ seconds: Math.min(7 * 86400, n * unit) }); }} />
      <select className="rk-input rk-sm" style={{ width: 120 }} disabled={!build} value={s.seconds! % 86400 === 0 ? 86400 : s.seconds! % 3600 === 0 ? 3600 : 60} onChange={(e) => { const unit = Number(e.target.value); upd({ seconds: Math.min(7 * 86400, Math.max(1, Math.round((s.seconds ?? 600) / 60)) * unit) }); }}>
        <option value={60}>minutes</option><option value={3600}>hours</option><option value={86400}>days</option></select>
      <p className="rk-hint" style={{ width: '100%' }}>Then carries on by itself. It stops if the person has not written for 24 hours (WhatsApp only allows free replies within 24 hours of their last message).</p></div>}
    {s.type === 'jump' && <select className="rk-input rk-sm" value={s.flow_id ?? ''} disabled={!build} onChange={(e) => upd({ flow_id: e.target.value })}><option value="">Choose a bot…</option>{flows.map((f) => <option key={f.id} value={f.id}>↪ {f.name}</option>)}</select>}
    {s.type === 'jump' && <p className="rk-hint">The chat continues from the start of that bot (it must be switched on).</p>}
    {s.type === 'crm' && <div style={{ display: 'grid', gap: 6 }}>
      <label className="rk-mini">Lead status <select className="rk-input rk-sm" value={s.status ?? ''} disabled={!build} onChange={(e) => upd({ status: e.target.value || null })}><option value="">No change</option>{STATUSES.map((x) => <option key={x} value={x}>{x.replace(/_/g, ' ')}</option>)}</select></label>
      <label className="rk-mini"><input type="checkbox" checked={!!s.hot} disabled={!build} onChange={(e) => upd({ hot: e.target.checked })} /> Mark as hot lead</label>
      <input className="rk-input rk-sm" value={s.note ?? ''} disabled={!build} placeholder="Note for the timeline (optional, e.g. Interested in {interest_choice})" onChange={(e) => upd({ note: e.target.value || null })} />
      <p className="rk-hint">Updates the CRM records of the children registered to this WhatsApp number.</p></div>}
    {s.type === 'condition' && <div style={{ display: 'grid', gap: 6 }}>
      {(s.rules ?? []).map((r, k) => { const setR = (p: Partial<Rule>) => upd({ rules: s.rules!.map((x, j) => (j === k ? { ...x, ...p } : x)) }); return <div key={k} className="rk-rule">
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><b style={{ fontSize: 12.5 }}>{k === 0 ? 'If' : 'Else if'}</b>
          <select className="rk-input rk-sm" style={{ flex: 1, minWidth: 150 }} value={r.when} disabled={!build} onChange={(e) => setR({ when: e.target.value })}>{CONDS.map(([c, l]) => <option key={c} value={c}>{l}</option>)}</select>
          {build && s.rules!.length > 1 && <button className="rk-x" onClick={() => upd({ rules: s.rules!.filter((_, j) => j !== k) })} aria-label="Remove rule">×</button>}</div>
        {condNeedsVar(r.when) && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          <select className="rk-input rk-sm" style={{ flex: 1, minWidth: 120 }} value={r.var ?? ''} disabled={!build} onChange={(e) => setR({ var: e.target.value || null })}><option value="">Which answer?</option>
            {steps.filter((x) => x.type === 'question').map((x) => <option key={x.id} value={x.save_as}>{x.save_as}</option>)}{steps.filter((x) => x.type === 'buttons' || x.type === 'list').map((x) => <option key={x.id} value={`${x.id}_choice`}>{x.name || x.id} (choice)</option>)}</select>
          {r.when === 'grade_between' ? <><input className="rk-input rk-sm" style={{ width: 60 }} inputMode="numeric" value={r.from ?? ''} placeholder="from" disabled={!build} onChange={(e) => setR({ from: Number(e.target.value) || null })} /><input className="rk-input rk-sm" style={{ width: 60 }} inputMode="numeric" value={r.to ?? ''} placeholder="to" disabled={!build} onChange={(e) => setR({ to: Number(e.target.value) || null })} /></>
            : <input className="rk-input rk-sm" style={{ flex: 1, minWidth: 100 }} value={r.value ?? ''} placeholder="value" disabled={!build} onChange={(e) => setR({ value: e.target.value })} />}</div>}
        {links && <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}><span style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>→</span>{nextSel(r.next, (v) => setR({ next: v }))}</div>}
      </div>; })}
      {build && (s.rules ?? []).length < 8 && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => upd({ rules: [...(s.rules ?? []), { when: 'answer_is', var: null, value: '', next: null }] })}>+ Rule</button>}
      {links && <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span style={{ fontSize: 12.5, color: 'var(--rk-muted)', whiteSpace: 'nowrap' }}>Otherwise →</span>{nextSel(s.else_next, (v) => upd({ else_next: v }))}</div>}
    </div>}
    {s.type === 'action' && <p className="rk-hint">{s.action === 'workshop_dates' ? 'Looks up the free dates in the workshop calendar (Workshops → Settings) and keeps them as {wd1} … {wd9}. Put them as the options of the next list step; options with no date left are hidden.' : s.action === 'workshop_request' ? 'Saves a workshop request (Workshops) from the answers: school, contact_name, classes, students and the date picked in a list step named date. The date is then no longer offered to others.' : s.action === 'booking' ? "Shows the open workshop times as a list; the parent picks one, types the child's name and grade, and gets the payment link." : s.action === 'camps' ? 'Like workshop booking, but lists only the holiday camps (Demo classes → camp sessions). On Instagram/Facebook it sends the booking page link instead.' : s.action === 'refer' ? "Sends a registered family their own invite link, the friend's offer and their reward, with a one-tap WhatsApp share link. Unknown numbers are told to message from their registered number." : s.action === 'enquiry' ? 'Saves a CRM enquiry with the answers (child_name, grade, interest, email; other answers as notes) and alerts the team. On Instagram/Facebook, first ask a "mobile number" question saved as mobile.' : s.action === 'handoff' ? 'Pauses all bots for this chat for 24 hours, assigns it to a team member and alerts them. Reply from the WhatsApp inbox.' : 'Answers only about the children registered to this WhatsApp number. Unknown numbers are told to message from their registered number.'}</p>}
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

const FIELD_KINDS: [string, string][] = [...KINDS, ['choice', 'A choice (dropdown)'], ['date', 'A date']];
/** The fields of a form step, and publishing it as a native WhatsApp form. */
function FormFields({ s, upd, build }: { s: Step; upd: (p: Partial<Step>) => void; build: boolean }) {
  const { id = '' } = useParams(); const toast = useToast(); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const st = useFetch(() => api.get('/api/bots/forms-status').then((r) => r.data as { can_publish: boolean; sends_native: boolean }), []);
  const fields = s.fields ?? [];
  const setF = (k: number, p: Partial<Field>) => upd({ fields: fields.map((x, j) => (j === k ? { ...x, ...p } : x)), meta_flow_id: null });   // a published form cannot change: editing it un-publishes
  const publish = async () => {
    setBusy(true); setErr('');
    try { const r = await api.post(`/api/bots/flows/${id}/forms/${s.id}/publish`, {}); upd({ meta_flow_id: r.data.meta_flow_id }); toast('Published on WhatsApp. Save the bot to keep it.'); }
    catch (e) { setErr(friendly(e)); } finally { setBusy(false); }
  };
  return <div style={{ display: 'grid', gap: 6 }}>
    <label className="rk-mini">Button text <input className="rk-input rk-sm" maxLength={20} value={s.button ?? ''} disabled={!build} onChange={(e) => upd({ button: e.target.value })} /></label>
    {fields.map((f, k) => <div key={k} className="rk-rule">
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <input className="rk-input rk-sm" style={{ flex: '2 1 140px' }} maxLength={40} value={f.label} placeholder="Label shown" disabled={!build} onChange={(e) => setF(k, { label: e.target.value })} aria-label="Field label" />
        <select className="rk-input rk-sm" style={{ flex: '1 1 120px' }} value={f.kind} disabled={!build} onChange={(e) => setF(k, { kind: e.target.value, options: e.target.value === 'choice' && f.options.length < 2 ? ['Option 1', 'Option 2'] : f.options })}>{FIELD_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        {build && fields.length > 1 && <button className="rk-x" onClick={() => upd({ fields: fields.filter((_, j) => j !== k), meta_flow_id: null })} aria-label="Remove field">×</button>}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
        <label className="rk-mini">Save as <input className="rk-input rk-sm" style={{ width: 130 }} value={f.key} disabled={!build} onChange={(e) => setF(k, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></label>
        <label className="rk-mini"><input type="checkbox" checked={f.required} disabled={!build} onChange={(e) => setF(k, { required: e.target.checked })} /> Required</label>
      </div>
      {f.kind === 'choice' && <input className="rk-input rk-sm" style={{ marginTop: 6 }} value={f.options.join(', ')} disabled={!build} placeholder="Options, separated by commas" onChange={(e) => setF(k, { options: e.target.value.split(',').map((x) => x.trimStart()).slice(0, 10) })} onBlur={() => setF(k, { options: f.options.map((x) => x.trim()).filter(Boolean) })} />}
    </div>)}
    {build && fields.length < 8 && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => { let n = fields.length + 1; while (fields.some((x) => x.key === `field_${n}`)) n++; upd({ fields: [...fields, { key: `field_${n}`, label: `Field ${n}`, kind: 'text', options: [], required: true }], meta_flow_id: null }); }}>+ Field</button>}
    <p className="rk-hint">Each answer is saved under its name, e.g. <code>{`{${fields[0]?.key ?? 'child_name'}}`}</code>, for later steps (and the "Save enquiry" action).</p>
    <div className="rk-formpub">
      {s.meta_flow_id ? <span className="rk-chip ok">✅ Native WhatsApp form (#{s.meta_flow_id})</span> : <span className="rk-chip grey">Asked one field at a time</span>}
      {build && st.data?.can_publish && <button className="rk-btn ghost xs" disabled={busy} onClick={publish}>{busy ? 'Publishing…' : s.meta_flow_id ? '↻ Publish again' : '📝 Publish as WhatsApp form'}</button>}
      <p className="rk-hint" style={{ width: '100%' }}>{!st.data ? '' : !st.data.can_publish ? 'Native forms (one screen with all the fields) need the WhatsApp Cloud API with META_WABA_ID on the server. Until then the bot asks the fields one by one, which works everywhere.'
        : `Save the bot first: the saved version is published. ${st.data.sends_native ? '' : 'Native forms are sent only through the WhatsApp Cloud API; '}Instagram/Facebook chats always get the fields one by one.`}</p>
      {err && <div className="rk-alert bad" style={{ width: "100%" }}>{err}</div>}
    </div>
  </div>;
}

const removeStep = (steps: Step[], gone: string) => steps.filter((s) => s.id !== gone).map((s) => ({ ...s, ...(s.next === gone ? { next: null } : {}), ...(s.options ? { options: s.options.map((o) => (o.next === gone ? { ...o, next: null } : o)) } : {}), ...(s.rules ? { rules: s.rules.map((r) => (r.next === gone ? { ...r, next: null } : r)) } : {}), ...(s.else_next === gone ? { else_next: null } : {}), ...(s.error_next === gone ? { error_next: null } : {}) }));

function ListView({ steps, setSteps, build, vars, flows }: { steps: Step[]; setSteps: (fn: (s: Step[]) => Step[]) => void; build: boolean; vars: string[]; flows: { id: string; name: string }[] }) {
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
        <StepFields s={s} steps={steps} upd={(p) => upd(i, p)} build={build} flows={flows} />
      </div>))}</div>
    {build && <div className="rk-addstep">{TYPES.map(([t, ic, l]) => <button key={t} className="rk-btn ghost xs" onClick={() => setSteps((all) => [...all, newStep(t, all)])}>{ic} {l}</button>)}</div>}
  </section>;
}

// ------------------------------------------------------------------ the canvas
type NodeData = { step: Step; start: boolean; build: boolean; count: number | null; flowName: string | null; names?: { teams?: Record<string, string>; templates?: Record<string, string> } };
const condText = (r: Rule) => { const l = CONDS.find(([c]) => c === r.when)?.[1] ?? r.when; return r.when === 'grade_between' ? `Grade ${r.from ?? '?'}–${r.to ?? '?'}` : condNeedsVar(r.when) ? `${r.var ?? '?'} ${r.when === 'answer_is' ? '=' : '∋'} "${r.value ?? ''}"` : l; };
const setLink = (s: Step, h: string | null | undefined, to: string | null): Step => h === 'next' ? { ...s, next: to } : h === 'else' ? { ...s, else_next: to } : h === 'err' ? { ...s, error_next: to }
  : h?.startsWith('r') ? { ...s, rules: s.rules!.map((r, k) => (`r${k}` === h ? { ...r, next: to } : r)) } : { ...s, options: (s.options ?? []).map((o, k) => (`o${k}` === h ? { ...o, next: to } : o)) };
function StepNode({ data, selected }: NodeProps<Node<NodeData>>) {
  const s = data.step;
  const preview = s.type === 'action' ? (ACTIONS.find(([k]) => k === s.action)?.[1] ?? '') + (s.text && s.action !== 'booking' && s.action !== 'camps' ? `\n${s.text}` : '')
    : s.type === 'media' ? `${s.kind === 'document' ? '📄 PDF' : s.kind === 'video' ? '🎬 Video' : '🖼 Image'}${s.caption ? `\n${s.caption}` : ''}`
    : s.type === 'wait' ? `Waits ${waitLabel(s.seconds)}, then carries on`
    : s.type === 'jump' ? `Continues in “${data.flowName ?? 'choose a bot'}”`
    : s.type === 'crm' ? [s.status ? `Status → ${s.status.replace(/_/g, ' ')}` : '', s.hot ? '🔥 Hot lead' : '', s.note ? `Note: ${s.note}` : ''].filter(Boolean).join('\n') || 'No change yet'
    : s.type === 'ai' ? (s.text || 'Answers their last message from your facts')
    : s.type === 'form' ? `${s.text ?? ''}\n${(s.fields ?? []).map((x) => `• ${x.label}${x.required ? '' : ' (optional)'}`).join('\n')}`
    : (NEW_TYPES as readonly string[]).includes(s.type) ? integrationPreview(s, data.names ?? {})
    : s.type === 'condition' ? '' : s.text ?? '';
  return <div className={`rk-node t-${s.type} ${selected ? 'sel' : ''}`}>
    {!data.start && <Handle type="target" position={Position.Left} className="rk-h in" />}
    <div className="rk-node-head"><span>{ICON[s.type]}</span><b>{s.name || LABEL[s.type]}</b>{data.start && <span className="rk-node-start">▶ Start</span>}{data.count !== null && <span className="rk-node-count" title="People who reached this step">👥 {data.count}</span>}</div>
    {preview && <div className="rk-node-text">{preview}</div>}
    {s.type === 'form' && <div className="rk-node-meta">{s.meta_flow_id ? '✅ Native WhatsApp form' : 'Asks one field at a time'}</div>}
    {s.type === 'question' && <div className="rk-node-meta">Saves the answer as <code>{`{${s.save_as}}`}</code></div>}
    {(s.type === 'buttons' || s.type === 'list') && <div className="rk-node-opts">{s.type === 'list' && <div className="rk-node-meta">☰ {s.button}</div>}
      {s.options!.map((o, k) => <div key={k} className="rk-node-opt"><span>{o.label}</span><Handle type="source" id={`o${k}`} position={Position.Right} className={`rk-h out ${o.next ? 'linked' : ''}`} /></div>)}</div>}
    {linksNext(s) && <div className="rk-node-opt next"><span>Then</span><Handle type="source" id="next" position={Position.Right} className={`rk-h out ${s.next ? 'linked' : ''}`} /></div>}
    {s.type === 'condition' && <div className="rk-node-opts">{(s.rules ?? []).map((r, k) => <div key={k} className="rk-node-opt rule"><span>{k === 0 ? 'If' : 'Else if'} {condText(r)}</span><Handle type="source" id={`r${k}`} position={Position.Right} className={`rk-h out ${r.next ? 'linked' : ''}`} /></div>)}
      <div className="rk-node-opt next"><span>Otherwise</span><Handle type="source" id="else" position={Position.Right} className={`rk-h out ${s.else_next ? 'linked' : ''}`} /></div></div>}
    {s.type === 'api_request' && <div className="rk-node-opt next"><span>If it fails</span><Handle type="source" id="err" position={Position.Right} className={`rk-h out ${s.error_next ? 'linked' : ''}`} /></div>}
    {s.type === 'end' && <div className="rk-node-meta">🏁 The chat ends here</div>}
    {s.type === 'jump' && <div className="rk-node-meta">↪ This bot ends here</div>}
    {s.type === 'action' && (s.action === 'booking' || s.action === 'camps') && <div className="rk-node-meta">The {s.action === 'camps' ? 'camp' : 'workshop'} booking takes over</div>}
  </div>;
}
const nodeTypes = { step: StepNode };

function Canvas({ steps, setSteps, build, vars, definition, flows, flowId }: { steps: Step[]; setSteps: (fn: (s: Step[]) => Step[]) => void; build: boolean; vars: string[]; definition: any; flows: { id: string; name: string }[]; flowId: string }) {
  const [showStats, setShowStats] = useState(false); const [days, setDays] = useState(30);
  const st = useFetch(() => (showStats ? api.get(`/api/bots/flows/${flowId}/stats?days=${days}`).then((r) => r.data) : Promise.resolve(null)), [showStats, days, flowId]);
  const stats: any = showStats ? st.data : null;
  const rf = useReactFlow(); const [sel, setSel] = useState<string | null>(null); const wrap = useRef<HTMLDivElement>(null);
  const refs = useRefs(); const names = useMemo(() => ({ teams: Object.fromEntries(refs.teams.map((t) => [t.id, t.name])), templates: Object.fromEntries(refs.templates.map((t) => [t.id, t.name])) }), [refs.teams, refs.templates]);
  const [dims, setDims] = useState<Record<string, { width: number; height: number }>>({});   // measured sizes (React Flow needs them back in controlled mode)
  const auto = useMemo(() => autoLayout(steps), [steps.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const nodes: Node<NodeData>[] = steps.map((s, i) => ({ id: s.id, type: 'step', position: s.pos ?? auto[s.id] ?? { x: 0, y: 0 }, data: { step: s, start: i === 0, build, count: stats ? stats.steps[s.id] ?? 0 : null, flowName: s.type === 'jump' ? flows.find((x) => x.id === s.flow_id)?.name ?? null : null, names }, selected: s.id === sel, deletable: build && steps.length > 1, ...(dims[s.id] ? { measured: dims[s.id] } : {}) }));
  const edges: Edge[] = [];
  for (const s of steps) {
    if (s.next && linksNext(s)) edges.push({ id: `${s.id}>next`, source: s.id, sourceHandle: 'next', target: s.next, markerEnd: { type: MarkerType.ArrowClosed }, deletable: build });
    if (s.error_next) edges.push({ id: `${s.id}>err`, source: s.id, sourceHandle: 'err', target: s.error_next, markerEnd: { type: MarkerType.ArrowClosed }, deletable: build, style: { strokeWidth: 2, stroke: '#e5484d', strokeDasharray: '6 4' } });
    (s.options ?? []).forEach((o, k) => { if (o.next) edges.push({ id: `${s.id}>o${k}`, source: s.id, sourceHandle: `o${k}`, target: o.next, markerEnd: { type: MarkerType.ArrowClosed }, deletable: build }); });
    if (s.type === 'condition') {
      (s.rules ?? []).forEach((r, k) => { if (r.next) edges.push({ id: `${s.id}>r${k}`, source: s.id, sourceHandle: `r${k}`, target: r.next, markerEnd: { type: MarkerType.ArrowClosed }, deletable: build, style: { strokeWidth: 2, stroke: '#1fcf9a' } }); });
      if (s.else_next) edges.push({ id: `${s.id}>else`, source: s.id, sourceHandle: 'else', target: s.else_next, markerEnd: { type: MarkerType.ArrowClosed }, deletable: build, style: { strokeWidth: 2, stroke: '#ff9f1c', strokeDasharray: '6 4' } });
    }
  }
  const unlink = (edgeId: string) => { const [src, h] = edgeId.split('>'); setSteps((all) => all.map((s) => (s.id !== src ? s : setLink(s, h, null)))); };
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
    setSteps((all) => all.map((s) => (s.id !== c.source ? s : setLink(s, c.sourceHandle, c.target))));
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
        <div className="rk-flowstats">
        <label className="rk-mini"><input type="checkbox" checked={showStats} onChange={(e) => setShowStats(e.target.checked)} /> 📊 Show how many people reached each step</label>
        {showStats && <select className="rk-input rk-sm" style={{ width: 130 }} value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select>}
        {stats && <span className="rk-mini">Started <b>{stats.starts}</b> · Finished <b>{stats.finishes}</b>{Object.entries(stats.actions as Record<string, number>).map(([a, n]) => <span key={a}> · {ACTIONS.find(([k]) => k === a)?.[1] ?? a} <b>{n}</b></span>)}</span>}
      </div>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} onPaneClick={() => setSel(null)}
          nodesDraggable={build} nodesConnectable={build} elementsSelectable fitView fitViewOptions={{ padding: 0.15, minZoom: 0.7, maxZoom: 1, nodes: steps.slice(0, 4).map((s) => ({ id: s.id })) }} minZoom={0.2} maxZoom={1.5} deleteKeyCode={build ? ['Backspace', 'Delete'] : null} proOptions={{ hideAttribution: true }}
          defaultEdgeOptions={{ type: 'smoothstep', style: { strokeWidth: 2, stroke: '#7c5cff' } }}>
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.4} color="#cfc6ff" />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable nodeColor={(n) => ({ message: '#2bb3ff', buttons: '#7c5cff', list: '#9b5cff', question: '#ff9f1c', action: '#1fcf9a', end: '#ff5fa2', condition: '#f5b700', media: '#00b8d9', wait: '#8a94a6', jump: '#5c7cff', crm: '#ff7a59', ai: '#b05cff' } as Record<string, string>)[(n.data as NodeData).step.type] ?? '#ccc'} />
        </ReactFlow>
      </div>
      <aside className="rk-flowside">
        {cur ? <div className="rk-card" style={{ padding: 14 }}>
          <div className="rk-toolbar" style={{ margin: '0 0 8px' }}><b>{ICON[cur.type]} {LABEL[cur.type]}{idx === 0 ? ' · ▶ Start' : ''}</b><button className="rk-x" onClick={() => setSel(null)} aria-label="Close">✕</button></div>
          <input className="rk-input rk-sm" style={{ fontWeight: 700, marginBottom: 8 }} value={cur.name ?? ''} placeholder={cur.id} disabled={!build} onChange={(e) => upd({ name: e.target.value })} aria-label="Step name" />
          <StepFields s={cur} steps={steps} upd={upd} build={build} flows={flows} />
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
const actionNote = (a: any): string => {
  const v = a.vars ?? {}; const pa = a.params ?? {};
  switch (a.action) {
    case 'booking': return '📅 Here the workshop booking takes over (open times list → child name → grade → payment link).';
    case 'camps': return '🏕️ Here the camp booking takes over (open camp dates → child name → grade → payment link).';
    case 'refer': return "🎁 Sends the family's invite link, the friend's offer and their reward, with a WhatsApp share link.";
    case 'enquiry': return `🗂 Saves an enquiry in the CRM: ${Object.entries(v).filter(([k]) => !k.startsWith('_') && !['phone', 'org', 'last_message'].includes(k)).map(([k, x]) => `${k} = ${x}`).join(', ')}`;
    case 'handoff': return '🙋 Hands over: bots pause for 24 hours, the chat is assigned to a team member and they are alerted.';
    case 'fees': return '💰 Sends the fees due for their children with a payment link.';
    case 'next_class': return '📅 Sends the next class date, time and batch.';
    case 'attendance': return '✅ Sends the attendance of the last 30 days.';
    case 'progress': return '✨ Sends the latest progress note with a link.';
    case 'crm': return `🏷 Updates the CRM${pa.status ? `: status → ${String(pa.status).replace(/_/g, ' ')}` : ''}${pa.hot ? ', hot lead' : ''}${pa.note ? `, note “${pa.note}”` : ''}.`;
    case 'ai': return `🤖 The AI answers “${pa.question ?? v.last_message ?? ''}” from your facts (or hands over if unsure).`;
    case 'jump': return '↪ Continues in the other bot.';
    case 'http': return `🔌 Calls ${pa.method ?? 'POST'} ${pa.url ?? ''} (not called in the preview).`;
    case 'set_field': return `✏️ Sets the contact's ${pa.field} to “${pa.value ?? ''}”.`;
    case 'assign_team': return '🧑‍🤝‍🧑 Puts the chat with a team.';
    case 'email': return `✉️ Sends an e-mail: “${pa.subject ?? ''}”.`;
    case 'template': return '🧾 Sends a WhatsApp template.';
    case 'form': return `📝 Saves the answers in Form answers: ${Object.entries((pa.data ?? {}) as Record<string, string>).map(([k, x]) => `${k} = ${x}`).join(', ')}.`;
    default: return `⚡ ${a.action}`;
  }
};
type Bubble = { who: 'bot' | 'me' | 'note'; text: string; media?: { url: string; kind: string; name?: string | null }; buttons?: { id: string; title: string }[]; list?: { button: string; rows: { id: string; title: string }[] } };
function Simulator({ definition }: { definition: any }) {
  const [known, setKnown] = useState(false); const [office, setOffice] = useState(true);
  const [chat, setChat] = useState<Bubble[]>([]); const [state, setState] = useState<any>(null); const lastVars = useRef<Record<string, string>>({}); const [text, setText] = useState(''); const [err, setErr] = useState(''); const [openList, setOpenList] = useState<number | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [chat]);
  const sendIt = async (t: string, replyId?: string) => {
    setErr(''); setOpenList(null); const mine: Bubble[] = [...chat, { who: 'me', text: t }];
    try {
      // a tap on an older menu (or Main menu) after the bot finished is still answered, as on WhatsApp
      const tapAfterEnd = !state && chat.length > 0 && /^(opt|nav):/.test(replyId ?? '');
      const r = (await api.post('/api/bots/simulate', { definition, state: tapAfterEnd ? { step: '_ended', vars: lastVars.current, tries: 0 } : state, input: { text: t, replyId: replyId ?? null }, context: { known_parent: known, office_hours: office } })).data;
      const bubble = (o: any): Bubble => (o.type === 'text' ? { who: 'bot', text: o.text } : o.type === 'media' ? { who: 'bot', text: o.caption ?? '', media: { url: o.url, kind: o.kind, name: o.filename ?? null } }
        : o.type === 'buttons' ? { who: 'bot', text: o.body, buttons: o.buttons } : { who: 'bot', text: o.body, list: { button: o.button, rows: o.rows } });
      const add: Bubble[] = (r.timeline as any[]).map((t) => (t.kind === 'out' ? bubble(t.m) : t.kind === 'wait' ? { who: 'note', text: `⏱ Here the bot waits ${waitLabel(t.seconds)} (skipped in the simulator).` } : { who: 'note', text: actionNote(t.a) }));
      if (!r.state && !r.out.length && !r.actions.length) add.push({ who: 'note', text: 'The chat ended.' });
      setChat([...mine, ...add]); setState(r.state); lastVars.current = r.vars ?? {};
    } catch (e) { setChat(mine); setErr(friendly(e)); }
  };
  return (
    <aside className="rk-sim">
      <div className="rk-sim-head"><b>📱 Try it</b><button className="rk-btn ghost xs" onClick={() => { setChat([]); setState(null); setErr(''); lastVars.current = {}; }}>Restart</button></div>
      <div className="rk-sim-ctx"><span className="rk-sim-legend">Left: the parent · Right: your bot</span><label><input type="checkbox" checked={known} onChange={(e) => setKnown(e.target.checked)} /> Enrolled family</label><label><input type="checkbox" checked={office} onChange={(e) => setOffice(e.target.checked)} /> Office hours</label></div>
      <div className="rk-sim-body">
        {!chat.length && <p className="rk-sim-hint">Type any message (e.g. “hi”) to start this bot. Nothing is sent to WhatsApp. Buttons on older messages work too, as parents often scroll up and tap them. Click a step on the canvas to edit it.</p>}
        {chat.map((b, i) => <div key={i} className={`rk-bub ${b.who}`}>
          {b.media && <LinkMedia url={b.media.url} kind={b.media.kind} name={b.media.name} max={200} />}
          {(b.text || !b.media) && <div className="t">{b.text}</div>}
          {b.buttons && <div className="rk-bub-btns">{b.buttons.map((x) => <button key={x.id} onClick={() => void sendIt(x.title, x.id)}>{x.title}</button>)}</div>}
          {b.list && <div className="rk-bub-btns"><button onClick={() => setOpenList(openList === i ? null : i)}>☰ {b.list.button}</button>
            {openList === i && <div className="rk-bub-list">{b.list.rows.map((x) => <button key={x.id} onClick={() => void sendIt(x.title, x.id)}>{x.title}</button>)}</div>}</div>}
        </div>)}
        <div ref={end} />
      </div>
      {err && <div className="rk-alert bad" style={{ margin: 8 }}>{err}</div>}
      <form className="rk-sim-input" onSubmit={(e) => { e.preventDefault(); if (text.trim()) { void sendIt(text.trim()); setText(''); } }}><input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message" aria-label="Message" /><button aria-label="Send">➤</button></form>
    </aside>
  );
}
