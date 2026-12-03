import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { useFetch, useToast } from '../components/ui';
import { TRIGGER_LABEL } from './Bots';

type Opt = { label: string; next: string | null };
type Step = { id: string; type: 'message' | 'buttons' | 'list' | 'question' | 'action' | 'end'; name?: string | null; text?: string | null; next?: string | null; options?: Opt[]; button?: string; save_as?: string; kind?: string; action?: string };
const TYPES: [Step['type'], string, string][] = [['message', '💬', 'Message'], ['buttons', '🔘', 'Buttons (up to 3)'], ['list', '📋', 'List (up to 10)'], ['question', '❓', 'Question (saves the answer)'], ['action', '⚡', 'Action'], ['end', '🏁', 'End']];
const ICON = Object.fromEntries(TYPES.map(([t, i]) => [t, i]));
const ACTIONS: [string, string][] = [['booking', '📅 Start workshop booking'], ['enquiry', '🗂 Save enquiry in the CRM'], ['handoff', '🙋 Hand over to the team']];
const KINDS: [string, string][] = [['text', 'Any text'], ['name', 'A name'], ['grade', 'A grade (1-12)'], ['number', 'A number'], ['email', 'An e-mail']];

function newStep(type: Step['type'], steps: Step[]): Step {
  let n = steps.length + 1; while (steps.some((s) => s.id === `${type}_${n}`)) n++;
  const id = `${type}_${n}`;
  if (type === 'message') return { id, type, name: 'Message', text: 'Write your message…', next: null };
  if (type === 'buttons') return { id, type, name: 'Buttons', text: 'Choose one:', options: [{ label: 'Option 1', next: null }, { label: 'Option 2', next: null }] };
  if (type === 'list') return { id, type, name: 'List', text: 'Pick one:', button: 'Choose', options: [{ label: 'Option 1', next: null }, { label: 'Option 2', next: null }] };
  if (type === 'question') return { id, type, name: 'Question', text: 'What is your child\'s name?', save_as: `answer_${n}`, kind: 'text', next: null };
  if (type === 'action') return { id, type, name: 'Action', action: 'handoff', text: 'A counsellor will reply here shortly.', next: null };
  return { id, type, name: 'End', text: 'Thank you!' };
}

/** The bot editor: trigger, steps (top to bottom; the first step runs first) and a phone simulator that runs the bot as you edit it. */
export default function BotEditor() {
  const { id = '' } = useParams(); const { can } = useAuth(); const build = can('comms:manage'); const toast = useToast();
  const q = useFetch(() => api.get(`/api/bots/flows/${id}`).then((r) => r.data), [id]);
  const [f, setF] = useState<any>(null); const [kw, setKw] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [dirty, setDirty] = useState(false);
  useEffect(() => { if (q.data) { setF(q.data); setDirty(false); } }, [q.data]);
  if (!f) return <div className="rkf-admin"><div className="rk-card"><p className="rk-note">{q.error ? friendly(q.error) : 'Loading…'}</p></div></div>;
  const steps: Step[] = f.definition.steps;
  const set = (patch: any) => { setF({ ...f, ...patch }); setDirty(true); };
  const setSteps = (s: Step[]) => set({ definition: { steps: s } });
  const upd = (i: number, patch: Partial<Step>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, d: number) => { const s = [...steps]; const [x] = s.splice(i, 1); s.splice(i + d, 0, x!); setSteps(s); };
  const remove = (i: number) => { const gone = steps[i]!.id; setSteps(steps.filter((_, j) => j !== i).map((s) => ({ ...s, ...(s.next === gone ? { next: null } : {}), ...(s.options ? { options: s.options.map((o) => (o.next === gone ? { ...o, next: null } : o)) } : {}) }))); };
  const save = async (active?: boolean) => {
    setBusy(true); setErr('');
    try {
      await api.put(`/api/bots/flows/${id}`, { name: f.name, description: f.description, trigger_type: f.trigger_type, keywords: f.keywords, match_mode: f.match_mode, priority: Number(f.priority) || 0, definition: f.definition });
      if (active !== undefined) await api.post(`/api/bots/flows/${id}/active`, { active });
      toast(active === true ? 'Saved and live on WhatsApp.' : active === false ? 'Saved and switched off.' : 'Saved.'); q.reload();
    } catch (e) { setErr(friendly(e)); } finally { setBusy(false); }
  };
  const nextSel = (value: string | null | undefined, onChange: (v: string | null) => void, self: string) => (
    <select className="rk-input rk-sm" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} disabled={!build} aria-label="Then go to">
      <option value="">🏁 End the chat here</option>
      {steps.filter((s) => s.id !== self).map((s) => <option key={s.id} value={s.id}>{ICON[s.type]} {s.name || s.id}</option>)}
    </select>);
  const vars = ['name', 'org', ...steps.filter((s) => s.type === 'question').map((s) => s.save_as!), ...steps.filter((s) => s.type === 'buttons' || s.type === 'list').map((s) => `${s.id}_choice`)];
  return (
    <div className="rkf-admin">
      <div className="rk-toolbar" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><Link className="rk-btn ghost sm" to="/bots">← Bots</Link>
          <input className="rk-input" style={{ fontWeight: 700, fontSize: 18, maxWidth: 360 }} value={f.name} onChange={(e) => set({ name: e.target.value })} disabled={!build} aria-label="Bot name" />
          <span className={`rk-chip ${f.active ? 'ok' : 'grey'}`}>{f.active ? '● Live' : 'Off'}</span>{dirty && <span className="rk-chip warn">Unsaved changes</span>}</div>
        {build && <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn ghost sm" disabled={busy} onClick={() => void save()}>Save</button>
          <button className="rk-btn primary sm" disabled={busy} onClick={() => void save(!f.active)}>{f.active ? 'Save & switch off' : 'Save & switch on'}</button></div>}
      </div>
      {err && <div className="rk-alert bad" style={{ marginBottom: 12 }}>{err}</div>}
      <div className="rk-botedit">
        <div>
          <section className="rk-card" style={{ marginBottom: 14 }}>
            <h2 style={{ margin: '0 0 8px' }}>⚡ When does this bot start?</h2>
            <select className="rk-input" value={f.trigger_type} onChange={(e) => set({ trigger_type: e.target.value })} disabled={!build}>{Object.entries(TRIGGER_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {f.trigger_type === 'keyword' && <div style={{ marginTop: 10 }}>
              <div className="rk-chips" style={{ marginTop: 0 }}>{f.keywords.map((k: string) => <span key={k} className="rk-chip">{k}{build && <button className="rk-x" onClick={() => set({ keywords: f.keywords.filter((x: string) => x !== k) })} aria-label={`Remove ${k}`}>×</button>}</span>)}</div>
              {build && <form style={{ display: 'flex', gap: 8, marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); const v = kw.trim().toLowerCase(); if (v && !f.keywords.includes(v)) set({ keywords: [...f.keywords, v] }); setKw(''); }}><input className="rk-input rk-sm" placeholder="Add a keyword, e.g. fees" value={kw} onChange={(e) => setKw(e.target.value)} /><button className="rk-btn ghost xs">Add</button></form>}
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5, marginTop: 8 }}><input type="checkbox" checked={f.match_mode === 'contains'} disabled={!build} onChange={(e) => set({ match_mode: e.target.checked ? 'contains' : 'exact' })} /> Also start when the keyword is inside a longer message ("what are the <b>fees</b>?")</label>
            </div>}
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5, marginTop: 10 }}>Priority <input className="rk-input rk-sm" style={{ width: 80 }} inputMode="numeric" value={f.priority} disabled={!build} onChange={(e) => set({ priority: e.target.value.replace(/[^\d-]/g, '') })} /> <span style={{ color: 'var(--rk-muted)' }}>If two bots match, the higher number wins.</span></label>
          </section>
          <section className="rk-card">
            <h2 style={{ margin: '0 0 4px' }}>🧩 Steps</h2>
            <p style={{ margin: '0 0 10px', color: 'var(--rk-muted)', fontSize: 13 }}>The first step runs first. Use these in messages: {vars.map((v) => <code key={v} style={{ marginRight: 6 }}>{`{${v}}`}</code>)}</p>
            <div style={{ display: 'grid', gap: 10 }}>{steps.map((s, i) => (
              <div key={s.id} className="rk-step">
                <div className="rk-step-head">
                  <span className="rk-step-no">{i + 1}</span><span title={s.type}>{ICON[s.type]}</span>
                  <input className="rk-input rk-sm" style={{ flex: 1, fontWeight: 700 }} value={s.name ?? ''} placeholder={s.id} onChange={(e) => upd(i, { name: e.target.value })} disabled={!build} aria-label="Step name" />
                  {build && <><button className="rk-x" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</button><button className="rk-x" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</button><button className="rk-x" disabled={steps.length === 1} onClick={() => remove(i)} aria-label="Delete step">🗑</button></>}
                </div>
                {s.type === 'action' && <select className="rk-input rk-sm" value={s.action} disabled={!build} onChange={(e) => upd(i, { action: e.target.value })}>{ACTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
                {(s.type !== 'action' || s.action !== 'booking') && <textarea className="rk-input" rows={s.type === 'message' ? 3 : 2} value={s.text ?? ''} disabled={!build} placeholder={s.type === 'end' || s.type === 'action' ? 'Message (optional)' : 'Message'} onChange={(e) => upd(i, { text: e.target.value })} />}
                {s.type === 'action' && <p className="rk-hint">{s.action === 'booking' ? 'Shows the open workshop times as a list; the parent picks one, types the child\'s name and grade, and gets the payment link.' : s.action === 'enquiry' ? 'Saves a CRM enquiry with the answers (child_name, grade, interest, email, and any other answers as notes) and alerts the team.' : 'Pauses all bots for this number for 24 hours and e-mails your team. Reply from the WhatsApp inbox.'}</p>}
                {s.type === 'question' && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <label className="rk-mini">Save as <input className="rk-input rk-sm" value={s.save_as} disabled={!build} onChange={(e) => upd(i, { save_as: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></label>
                  <label className="rk-mini">Expect <select className="rk-input rk-sm" value={s.kind} disabled={!build} onChange={(e) => upd(i, { kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label></div>}
                {s.type === 'list' && <label className="rk-mini">Button text <input className="rk-input rk-sm" maxLength={20} value={s.button} disabled={!build} onChange={(e) => upd(i, { button: e.target.value })} /></label>}
                {(s.type === 'buttons' || s.type === 'list') && <div style={{ display: 'grid', gap: 6 }}>
                  {s.options!.map((o, k) => <div key={k} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input className="rk-input rk-sm" style={{ flex: '1 1 160px' }} maxLength={s.type === 'buttons' ? 20 : 24} value={o.label} disabled={!build} onChange={(e) => upd(i, { options: s.options!.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} aria-label="Option" />
                    <span style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>→</span>
                    <div style={{ flex: '1 1 180px' }}>{nextSel(o.next, (v) => upd(i, { options: s.options!.map((x, j) => (j === k ? { ...x, next: v } : x)) }), s.id)}</div>
                    {build && s.options!.length > 1 && <button className="rk-x" onClick={() => upd(i, { options: s.options!.filter((_, j) => j !== k) })} aria-label="Remove option">×</button>}
                  </div>)}
                  {build && s.options!.length < (s.type === 'buttons' ? 3 : 10) && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => upd(i, { options: [...s.options!, { label: `Option ${s.options!.length + 1}`, next: null }] })}>+ Option</button>}
                </div>}
                {(s.type === 'message' || s.type === 'question' || (s.type === 'action' && s.action !== 'booking')) && <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span style={{ fontSize: 12.5, color: 'var(--rk-muted)', whiteSpace: 'nowrap' }}>Then →</span>{nextSel(s.next, (v) => upd(i, { next: v }), s.id)}</div>}
              </div>))}</div>
            {build && <div className="rk-addstep">{TYPES.map(([t, ic, l]) => <button key={t} className="rk-btn ghost xs" onClick={() => setSteps([...steps, newStep(t, steps)])}>{ic} {l}</button>)}</div>}
          </section>
        </div>
        <Simulator definition={f.definition} />
      </div>
    </div>
  );
}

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
        {!chat.length && <p className="rk-sim-hint">Type any message (e.g. “hi”) to start this bot. Nothing is sent to WhatsApp.</p>}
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
