import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, useAction, useFetch, useToast } from '../components/ui';
import { KIKO, whenLabel } from './demoStyle';
import { CloudCallButton, LeadCalls } from './Phase64';

/**
 * Sales hub: the whole sales engine in one place. Seven parts (WhatsApp API, AI agent, instant response, self qualification,
 * automated follow-ups, call reminders, sales copilot) with their real state, who to call now, and the copilot for any lead.
 */
const ICON: Record<string, string> = { whatsapp: '🟢', ai_agent: '🤖', instant: '⚡', qualify: '📝', followups: '🔁', call_reminders: '⏰', copilot: '🧭' };
const STATE: Record<string, [string, string]> = { on: ['On', 'ok'], warn: ['Needs attention', 'warn'], off: ['Off', 'grey'] };
const tel = (m?: string | null) => (m ? `tel:${m.replace(/[^\d+]/g, '')}` : undefined);
const OUTCOMES: [string, string][] = [['enrolling', '🎉 Ready to enrol'], ['interested', '👍 Interested'], ['call_later', '⏰ Call later'], ['no_answer', '📵 No answer'], ['not_interested', '✋ Not interested']];

export default function Sales() {
  const { can } = useAuth(); const manage = can('crm:manage');
  const hub = useFetch(() => api.get('/api/sales/hub').then((r) => r.data), []);
  const [mine, setMine] = useState(false);
  const queue = useFetch(() => api.get(`/api/demo/queue${mine ? '?mine=1' : ''}`).then((r) => (r.data as any[]).slice(0, 25)), [mine]);
  const [params, setParams] = useSearchParams(); const lead = params.get('lead');
  const openLead = (id: string | null) => { const p = new URLSearchParams(params); if (id) p.set('lead', id); else p.delete('lead'); setParams(p, { replace: true }); };

  return (
    <div className="rkf-admin sales-hub">
      <section className="rk-hq" style={{ paddingBottom: 22 }}>
        <span className="tag">🚀 Sales hub</span>
        <h1><img src={KIKO} alt="" /> A complete sales engine</h1>
        <p className="lead">Everything that turns an enquiry into an admission, in one place: the official WhatsApp API, an AI agent, instant replies, families qualifying themselves, automatic follow-ups, reminders before every call, and a copilot for each lead.</p>
        {hub.data && <div className="sh-ready"><b>{hub.data.ready}</b> of 7 parts switched on</div>}
      </section>

      <Async q={hub}>{(d: any) => <>
        <section className="sh-engine" aria-label="The seven parts of the sales engine">
          <div className="sh-letter" aria-hidden="true">S</div>
          <div className="sh-grid">{d.parts.map((p: any) => (
            <article key={p.key} className={`sh-part is-${p.state}`}>
              <header><span className="sh-ico" aria-hidden="true">{ICON[p.key]}</span><h2>{p.title}</h2><span className={`rk-chip ${STATE[p.state]![1]}`}>{STATE[p.state]![0]}</span></header>
              <p>{p.summary}</p>
              <dl>{p.facts.map((f: any) => <div key={f.label}><dt>{f.label}{f.source === 'meta' && <small title="Reported by Meta"> · Meta</small>}</dt><dd>{f.value}</dd></div>)}</dl>
              {p.link.startsWith('#') ? <a className="rk-btn ghost xs" href={p.link}>{p.link_label} ↓</a> : <Link className="rk-btn ghost xs" to={p.link}>{p.link_label} →</Link>}
            </article>))}</div>
        </section>
        {manage && <ReminderSettings initial={d.settings} onSaved={hub.reload} />}
      </>}</Async>

      <section id="copilot" className="sh-calls">
        <div className="rk-toolbar" style={{ marginBottom: 8 }}>
          <h2 className="rk-display" style={{ margin: 0 }}>📞 Who to call now</h2>
          <div className="rk-filters"><button aria-pressed={!mine} onClick={() => setMine(false)}>Everyone</button><button aria-pressed={mine} onClick={() => setMine(true)}>Assigned to me</button></div>
        </div>
        <p className="rk-hint" style={{ marginTop: 0 }}>Ranked by who needs a call most. Open the copilot on any family for the next step, a call script and a WhatsApp draft.</p>
        <LeadFinder onPick={openLead} />
        <Async q={queue}>{(list: any[]) => !list.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />Nobody needs a call right now. 🎉</div></div> : (
          <div className="sh-list">{list.map((r) => (
            <div key={r.learner_id} className={`sh-row ${lead === r.learner_id ? 'is-open' : ''}`}>
              <span className="sh-pri" title="Priority">{r.score}</span>
              <div className="sh-who">
                <b>{r.child}</b>{r.hot && <span className="rk-chip rk-hot" title={r.signals.join('\n')}>🔥 Likely to join · {r.lead_score}</span>}
                <div className="sh-sub">{r.parent_name ?? 'Parent'} · {r.parent_mobile ?? 'no number'} · {r.last_contact ? `last call ${whenLabel(r.last_contact)}` : 'never called'}</div>
                <div className="rk-chips">{r.reasons.slice(0, 3).map((x: string) => <span key={x} className="rk-chip warn">{x}</span>)}</div>
              </div>
              <div className="sh-act">
                {r.parent_mobile && <a className="rk-btn ghost xs" href={tel(r.parent_mobile)}>📞 Call</a>}
                <button className="rk-btn primary xs" onClick={() => openLead(r.learner_id)}>🧭 Copilot</button>
              </div>
            </div>))}</div>)}</Async>
      </section>

      {lead && <Copilot id={lead} manage={manage} onClose={() => openLead(null)} onLogged={() => { queue.reload(); hub.reload(); }} />}
    </div>
  );
}

function ReminderSettings({ initial, onSaved }: { initial: { call_remind_on: boolean; call_remind_minutes: number }; onSaved: () => void }) {
  const [on, setOn] = useState(initial.call_remind_on); const [mins, setMins] = useState(String(initial.call_remind_minutes)); const { busy, run } = useAction();
  useEffect(() => { setOn(initial.call_remind_on); setMins(String(initial.call_remind_minutes)); }, [initial.call_remind_on, initial.call_remind_minutes]);
  return (
    <section className="rk-card sh-settings">
      <h2 style={{ margin: 0, fontSize: 18 }}>⏰ Call reminders</h2>
      <p className="rk-hint" style={{ margin: '4px 0 10px' }}>The counsellor a follow-up call is assigned to gets an alert (in the OS and on their phone) before it is due. Moving a call gives a fresh reminder.</p>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <label className="rk-mini"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Send call reminders</label>
        <input className="rk-input rk-sm" style={{ width: 80 }} inputMode="numeric" value={mins} disabled={!on} onChange={(e) => setMins(e.target.value.replace(/\D/g, ''))} aria-label="Minutes before the call" />
        <span className="rk-mini">minutes before the call</span>
        <button className="rk-btn primary sm" disabled={busy} onClick={() => void run(async () => { await api.put('/api/sales/settings', { call_remind_on: on, call_remind_minutes: Math.min(240, Number(mins) || 0) }); onSaved(); }, 'Call reminders saved.')}>Save</button>
      </div>
    </section>
  );
}

function Copilot({ id, manage, onClose, onLogged }: { id: string; manage: boolean; onClose: () => void; onLogged: () => void }) {
  const q = useFetch(() => api.get(`/api/sales/copilot/${id}`).then((r) => r.data), [id]);
  const toast = useToast(); const { busy, run } = useAction();
  const [draft, setDraft] = useState<any>(null); const [drafting, setDrafting] = useState(false); const [err, setErr] = useState(''); const [text, setText] = useState('');
  const [note, setNote] = useState(''); const [later, setLater] = useState('');
  useEffect(() => { setDraft(null); setErr(''); setText(''); setNote(''); setLater(''); }, [id]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const write = async () => {
    setDrafting(true); setErr('');
    try { const d = (await api.post(`/api/sales/copilot/${id}/draft`, {})).data; if (d.draft) { setDraft(d.draft); setText(d.draft.message); } else setErr(d.draft_error ?? 'No draft.'); }
    catch (e) { setErr(friendly(e)); } finally { setDrafting(false); }
  };
  const log = (outcome: string) => run(async () => {
    await api.post(`/api/demo/queue/${id}/outcome`, { outcome, note: note || null, next_at: outcome === 'call_later' && later ? new Date(later).toISOString() : null });
    onLogged(); q.reload(); setNote(''); setLater('');
  }, 'Call logged.');
  return (
    <div className="sh-drawer" role="dialog" aria-modal="true" aria-label="Sales copilot">
      <div className="sh-scrim" onClick={onClose} />
      <aside className="sh-panel">
        <div className="sh-panel-head"><span className="tag">🧭 Sales copilot</span><button className="rk-btn ghost xs" onClick={onClose} aria-label="Close">✕</button></div>
        <Async q={q}>{(d: any) => <>
          <h2 className="rk-display" style={{ margin: '4px 0 2px' }}>{d.learner.name}{d.learner.grade ? <small> · grade {d.learner.grade}</small> : null}</h2>
          <div className="sh-sub">{d.parent ? `${d.parent.name} · ${d.parent.mobile}` : 'No parent number'}{d.lead ? ` · ${String(d.lead.status).replace(/_/g, ' ')}` : ''}{d.lead?.counsellor ? ` · ${d.lead.counsellor}` : ''}</div>

          <div className="sh-next">
            <span>Next best step</span>
            <b>{d.next.action}</b>
            <p>{d.next.why}</p>
          </div>
          <div className="sh-block"><h3>💬 What to say</h3><p>{d.next.script}</p></div>
          <div className="sh-block"><h3>🎯 Fit score {d.score.score}{d.score.hot ? ' · likely to join' : ''}</h3>
            <div className="rk-chips">{d.score.signals.length ? d.score.signals.map((s: string) => <span key={s} className="rk-chip">{s}</span>) : <span className="rk-mini">Not enough signals yet.</span>}</div></div>

          <div className="sh-buttons">
            {d.parent?.mobile && <a className="rk-btn primary sm" href={tel(d.parent.mobile)}>📞 Call parent</a>}
            {manage && <CloudCallButton learnerId={id} />}
            {d.links.chat && <Link className="rk-btn ghost sm" to={d.links.chat}>💬 Open team chat</Link>}
            <Link className="rk-btn ghost sm" to={d.links.profile}>👤 Profile</Link>
            {d.ai_available && !draft && <button className="rk-btn ghost sm" disabled={drafting} onClick={() => void write()}>{drafting ? 'Writing…' : '✨ Draft WhatsApp message'}</button>}
          </div>
          <LeadCalls learnerId={id} />
          {!d.ai_available && <p className="rk-hint">AI drafts need an AI key on the server. The next step and script above work without it.</p>}
          {err && <div className="rk-alert bad" style={{ marginTop: 8 }}>{err}</div>}
          {draft && <div className="sh-block">
            <h3>✨ Draft message</h3>
            <textarea className="rk-input" rows={4} value={text} onChange={(e) => setText(e.target.value)} aria-label="Draft message" />
            {draft.talking_points?.length > 0 && <ul className="sh-points">{draft.talking_points.map((t: string) => <li key={t}>{t}</li>)}</ul>}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              <button className="rk-btn ghost xs" onClick={() => { void navigator.clipboard?.writeText(text); toast('Copied. Paste it in the team chat.'); }}>Copy</button>
              {d.links.chat && <Link className="rk-btn ghost xs" to={d.links.chat}>Open team chat</Link>}
              <button className="rk-btn ghost xs" disabled={drafting} onClick={() => void write()}>Try again</button>
            </div>
            <p className="rk-hint">Written by AI only from what the OS knows about this family. Check it before sending; it never adds fees or dates that are not in your approved facts.</p>
          </div>}

          {manage && <div className="sh-block"><h3>✍️ Log the call</h3>
            <input className="rk-input" placeholder="What did the parent say? (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '8px 0', flexWrap: 'wrap' }}><span className="rk-mini">Call back at</span><input className="rk-input rk-sm" style={{ maxWidth: 220 }} type="datetime-local" value={later} onChange={(e) => setLater(e.target.value)} aria-label="Call back at" /></div>
            <div className="sh-buttons">{OUTCOMES.map(([k, l]) => <button key={k} className={`rk-btn ${k === 'enrolling' ? 'primary' : 'ghost'} xs`} disabled={busy} onClick={() => log(k)}>{l}</button>)}</div>
          </div>}

          {d.chat.length > 0 && <div className="sh-block"><h3>WhatsApp</h3><div className="sh-chat">{d.chat.map((c: any, i: number) => <div key={i} className={`sh-msg ${c.direction}`}><p>{c.body}</p><small>{c.when}</small></div>)}</div></div>}
          {d.timeline.length > 0 && <div className="sh-block"><h3>Recent activity</h3><ul className="sh-tl">{d.timeline.map((a: any, i: number) => <li key={i}><b>{String(a.type).replace(/_/g, ' ')}</b>{a.description ? ` · ${a.description}` : ''} <small>{a.when}</small></li>)}</ul></div>}
        </>}</Async>
      </aside>
    </div>
  );
}

/** Open the copilot for any lead, not only those in the call list. */
function LeadFinder({ onPick }: { onPick: (id: string) => void }) {
  const [term, setTerm] = useState(''); const [hits, setHits] = useState<any[]>([]);
  useEffect(() => {
    const t = term.trim(); if (t.length < 2) { setHits([]); return; }
    const h = setTimeout(() => { api.get(`/api/crm/leads?q=${encodeURIComponent(t)}&page_size=8`).then((r) => setHits(r.data as any[])).catch(() => setHits([])); }, 250);
    return () => clearTimeout(h);
  }, [term]);
  return (
    <div className="sh-find">
      <input className="rk-input" placeholder="🔎 Find any lead by name, mobile or code to open the copilot" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Find a lead" />
      {hits.length > 0 && <ul>{hits.map((h) => <li key={h.learner_id}><button onClick={() => { onPick(h.learner_id); setTerm(''); }}><b>{h.full_name}</b> <span>{h.parent_name ? `${h.parent_name} · ` : ''}{String(h.lead_status ?? '').replace(/_/g, ' ')}</span></button></li>)}</ul>}
    </div>
  );
}
