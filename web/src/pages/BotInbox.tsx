import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Modal, useFetch, useToast } from '../components/ui';
import { KIKO, LANG_LABEL, whenLabel } from './demoStyle';

const CHAN: Record<string, string> = { whatsapp: '🟢', instagram: '📸', facebook: '📘' };
const CHAN_NAME: Record<string, string> = { whatsapp: 'WhatsApp', instagram: 'Instagram', facebook: 'Facebook' };
const VIEWS: [string, string][] = [['open', 'Open'], ['mine', 'Mine'], ['unassigned', 'Unassigned'], ['urgent', '🔥 Urgent'], ['my_teams', 'My teams'], ['pending', 'Pending'], ['resolved', 'Resolved'], ['team', 'Waiting for team'], ['all', 'All']];
const STATUS: Record<string, string> = { open: 'Open', pending: 'Pending', resolved: 'Resolved' };
const PRIO: Record<string, string> = { low: 'Low', normal: 'Normal', high: '⬆ High', urgent: '🔥 Urgent' };
/** WhatsApp's own delivery report for a message we sent. */
export function Tick({ s, err }: { s?: string | null; err?: string | null }) {
  if (!s) return null;
  if (s === 'failed') return <span title={err ?? 'Not delivered'} style={{ color: 'var(--rk-pink, #d33)' }}> ⚠ not delivered</span>;
  return <span title={s === 'read' ? 'Read' : s === 'delivered' ? 'Delivered' : 'Sent'} aria-label={s} style={{ color: s === 'read' ? '#34b7f1' : 'inherit', letterSpacing: -3, marginLeft: 4 }}>{s === 'sent' || s === 'queued' ? '✓' : '✓✓'}</span>;
}
const enc = encodeURIComponent;

const INTENT: Record<string, string> = { ready_to_book: '🎯 Ready to book', course_info: '📚 Course info', fees_question: '💰 Fees', schedule_question: '🕒 Timings', payment_issue: '⚠ Payment issue', complaint: '😟 Complaint', other: '💬 Other' };
/** The team inbox: WhatsApp, Instagram and Facebook chats, who owns each one, labels, private notes, quick replies and templates once the 24-hour window has closed. */
export default function BotInbox() {
  const { can, me } = useAuth(); const manage = can('crm:manage'); const toast = useToast();
  const [sp] = useSearchParams();
  const [view, setView] = useState(() => { const v = sp.get('view'); if (v) return v; try { const x = localStorage.getItem('rk-inbox-view'); return x && (VIEWS.some(([k]) => k === x) || x.startsWith('team:')) ? x : 'open'; } catch { return 'open'; } });
  const [label, setLabel] = useState('');
  useEffect(() => { try { localStorage.setItem('rk-inbox-view', view); } catch { /* private mode */ } }, [view]);
  const list = useFetch(() => api.get(`/api/bots/inbox?view=${view}${label ? `&label=${enc(label)}` : ''}`).then((r) => r.data as any[]), [view, label]);
  const team = useFetch(() => api.get('/api/bots/team').then((r) => r.data as { id: string; full_name: string }[]), []);
  const qr = useFetch(() => api.get('/api/bots/quick-replies').then((r) => r.data as { id: string; shortcut: string; body: string }[]), []);
  const [phone, setPhone] = useState<string | null>(() => sp.get('c'));
  const teams = useFetch(() => api.get('/api/engage/inbox-teams').then((r) => r.data as { id: string; name: string }[]).catch(() => []), []);
  const thread = useFetch(() => (phone ? api.get(`/api/bots/inbox/${enc(phone)}`).then((r) => r.data) : Promise.resolve(null)), [phone]);
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [pick, setPick] = useState(0); const [showQr, setShowQr] = useState(false); const [showTpl, setShowTpl] = useState(false); const [showNew, setShowNew] = useState(false);
  const [ai, setAi] = useState<{ phone: string; suggestions?: string[]; summary?: string; intent?: string; next_step?: string } | null>(null); const [aiBusy, setAiBusy] = useState('');
  const askAi = async (mode: 'suggest' | 'summary') => { if (!c) return; setAiBusy(mode); setErr(''); try { const r = await api.post(`/api/bots/inbox/${enc(c.phone)}/ai`, { mode }); setAi({ phone: c.phone, ...(ai?.phone === c.phone ? ai : {}), ...r.data }); if (mode === 'summary') { thread.reload(); list.reload(); } } catch (e) { setErr(friendly(e)); } finally { setAiBusy(''); } };
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [thread.data]);
  // Phase 39: live updates over Server-Sent Events; polling only as a fallback (every 15 s without them, every 60 s with them)
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let t: ReturnType<typeof setTimeout> | null = null; const es = new EventSource('/api/engage/stream', { withCredentials: true });
    es.onopen = () => setLive(true); es.onerror = () => setLive(false);
    es.addEventListener('inbox', (ev) => { let e: any = null; try { e = JSON.parse((ev as MessageEvent).data); } catch { return; }
      if (t) clearTimeout(t); t = setTimeout(() => { reloadRef.current.list(); if (e?.phone && e.phone === phoneRef.current) reloadRef.current.thread(); }, 250); });
    return () => { es.close(); if (t) clearTimeout(t); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const phoneRef = useRef<string | null>(phone); phoneRef.current = phone;
  // the live-update listener is set up once, so it must call the current reloads (an old one would load the chat that was open back then)
  const reloadRef = useRef({ list: list.reload, thread: thread.reload }); reloadRef.current = { list: list.reload, thread: thread.reload };
  useEffect(() => { const t = setInterval(() => { list.reload(); if (phone) thread.reload(); }, live ? 60_000 : 15_000); return () => clearInterval(t); }, [phone, view, label, live]); // eslint-disable-line react-hooks/exhaustive-deps
  // Phase 39: tell colleagues you are replying (renewed while you type), so two people do not answer at once
  const lockAt = useRef(0); const [lockedErr, setLockedErr] = useState(false);
  const typing = () => { if (!c || !manage || Date.now() - lockAt.current < 45_000) return; lockAt.current = Date.now(); void api.post(`/api/engage/inbox/${enc(c.phone)}/lock`, {}).then((r) => { if (!r.data.mine) thread.reload(); }).catch(() => undefined); };
  useEffect(() => { lockAt.current = 0; setLockedErr(false); }, [phone]);
  const fileRef = useRef<HTMLInputElement>(null);
  const sendFile = (f: File) => { if (!c) return; void act(async () => { await api.upload2(`/api/engage/inbox/${enc(c.phone)}/media?${new URLSearchParams({ name: f.name, caption: text.trim(), ...(lockedErr ? { force: '1' } : {}) })}`, f); setText(''); toast('Sent.'); }); };
  const setState = (b: Record<string, unknown>) => { if (c) void act(async () => { const r = await api.put(`/api/engage/inbox/${enc(c.phone)}/state`, b); if (r.data?.survey?.asked) toast('Resolved. The satisfaction survey was sent.'); }); };
  const act = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); try { await fn(); thread.reload(); list.reload(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const c = thread.data?.contact;
  const here = ai && c && ai.phone === c.phone ? ai : null;
  const allLabels = useMemo(() => [...new Set((list.data ?? []).flatMap((r: any) => r.labels as string[]))].sort(), [list.data]);
  // "/" opens the quick replies: "/fe" filters to shortcuts starting with fe
  const slash = text.startsWith('/') ? text.slice(1).toLowerCase() : null;
  const matches = slash === null ? [] : (qr.data ?? []).filter((x) => x.shortcut.startsWith(slash) || x.body.toLowerCase().includes(slash)).slice(0, 8);
  const fillQr = (body: string) => { setText(body.replace(/\{name\}/g, (c?.name || '').split(' ')[0] || 'there')); setPick(0); };
  const send = (force = false) => { const t = text.trim(); if (!t || !c) return; setBusy(true); setErr(''); setLockedErr(false);
    api.post(`/api/bots/inbox/${enc(c.phone)}/reply`, { text: t, force }).then(() => { setText(''); lockAt.current = 0; thread.reload(); list.reload(); })
      .catch((e: any) => { if (e?.code === 'LOCKED') setLockedErr(true); setErr(friendly(e)); }).finally(() => setBusy(false)); };
  return (
    <div className="rkf-admin">
      <div className="rk-toolbar" style={{ marginBottom: 12 }}>
        <h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>💬 Team inbox {live && <span className="rk-chip ok" title="New messages appear as they arrive" style={{ fontSize: 12, verticalAlign: 'middle' }}>● Live</span>}</h1>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {manage && <button className="rk-btn primary sm" onClick={() => setShowNew(true)}>✏️ New chat</button>}
          {manage && <button className="rk-btn ghost sm" onClick={() => setShowQr(true)}>⚡ Quick replies</button>}
          <Link className="rk-btn ghost sm" to="/bots/broadcasts">📣 Broadcasts</Link><Link className="rk-btn ghost sm" to="/bots">🤖 Bots</Link></div>
      </div>
      <div className={`rk-inbox ${c ? 'with-side' : ''}`}>
        <div className="rk-card rk-inbox-list">
          <div className="rk-filters" role="tablist" style={{ marginBottom: 6, flexWrap: 'wrap' }}>{VIEWS.map(([k, l]) => <button key={k} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>)}</div>
          {(teams.data ?? []).length > 0 && <select className="rk-input rk-sm" style={{ marginBottom: 6 }} aria-label="Team" value={view.startsWith('team:') ? view : ''} onChange={(e) => setView(e.target.value || 'open')}><option value="">All teams</option>{(teams.data ?? []).map((t) => <option key={t.id} value={`team:${t.id}`}>👥 {t.name}</option>)}</select>}
          {(allLabels.length > 0 || label) && <select className="rk-input rk-sm" style={{ marginBottom: 6 }} value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Filter by label"><option value="">All labels</option>{[...new Set([...allLabels, ...(label ? [label] : [])])].map((l) => <option key={l} value={l}>🏷 {l}</option>)}</select>}
          {!(list.data ?? []).length ? <div className="rk-empty"><img src={KIKO} alt="" />{view === 'all' && !label ? 'No chats in the last 30 days.' : view === 'open' ? 'No open chats. 🎉' : 'No chats here.'}</div> : (list.data ?? []).map((r: any) => (
            <button key={r.phone} className={`rk-conv ${phone === r.phone ? 'on' : ''}`} onClick={() => { setPhone(r.phone); setText(''); setErr(''); }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}><b><span className="rk-chan" title={CHAN_NAME[r.channel]}>{CHAN[r.channel] ?? '🟢'}</span> {r.name || r.phone}</b><span className="muted" style={{ fontSize: 12 }}>{whenLabel(r.last_in_at ?? r.started_at)}</span></div>
              <div className="muted" style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.last_dir === 'out' ? '↩ ' : ''}{r.last_body}{r.last_dir === 'out' && <Tick s={r.last_status} />}</div>
              <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                {r.unread > 0 && <span className="rk-chip warn">{r.unread} new</span>}{(r.priority === 'urgent' || r.priority === 'high') && <span className="rk-chip seats">{PRIO[r.priority]}</span>}{r.conv_status !== 'open' && <span className="rk-chip grey">{STATUS[r.conv_status]}</span>}{r.team && <span className="rk-chip grey">👥 {r.team}</span>}{r.locked_by && r.locked_by !== me?.id && <span className="rk-chip">✍ {String(r.locked_by_name ?? '').split(' ')[0]} replying</span>}{r.paused && <span className="rk-chip">🙋 Team</span>}{!r.open && <span className="rk-chip grey">24h closed</span>}
                {r.assignee ? <span className="rk-chip grey">👤 {r.assigned_to === me?.id ? 'You' : r.assignee.split(' ')[0]}</span> : null}
                {r.intent && <span className="rk-chip intent">{INTENT[r.intent] ?? r.intent}</span>}{(r.labels as string[]).map((l) => <span key={l} className="rk-chip label">{l}</span>)}</div>
            </button>))}
        </div>
        <div className="rk-card rk-inbox-thread">
          {!phone ? <div className="rk-empty"><img src={KIKO} alt="" />Choose a chat.</div> : !c ? <p className="rk-note">Loading…</p> : <>
            <div className="rk-toolbar" style={{ margin: 0, paddingBottom: 8, borderBottom: '1px solid var(--rk-line)' }}>
              <div><b>{CHAN[c.channel] ?? '🟢'} {c.name || c.phone}</b> <span className="muted" style={{ fontSize: 13 }}>{c.phone.includes(':') ? CHAN_NAME[c.channel] : c.phone}</span><br /><span style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>{c.paused ? `Bots paused until ${whenLabel(c.paused_until)}` : 'Bots answer this chat'}</span></div>
              {manage && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>{c.intent && <span className="rk-chip intent" title="What the parent wants (AI)">{INTENT[c.intent] ?? c.intent}</span>}
                <select className="rk-input rk-sm" style={{ width: 'auto' }} aria-label="Conversation status" value={c.conv_status} disabled={busy} onChange={(e) => setState({ status: e.target.value })}>{Object.entries(STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <select className="rk-input rk-sm" style={{ width: 'auto' }} aria-label="Priority" value={c.priority} disabled={busy} onChange={(e) => setState({ priority: e.target.value })}>{Object.entries(PRIO).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                {c.open && <RunBot phone={c.phone} done={(name) => { thread.reload(); list.reload(); toast(`${name} started.`); }} />}
                <button className="rk-btn ghost xs" disabled={!!aiBusy} onClick={() => void askAi('summary')}>{aiBusy === 'summary' ? '…' : '📝 Summary'}</button>
                {c.paused ? <button className="rk-btn ghost xs" disabled={busy} onClick={() => void act(async () => { await api.post(`/api/bots/inbox/${enc(c.phone)}/pause`, { hours: 0 }); toast('Bots are back on for this chat.'); })}>▶ Resume bots</button>
                : <button className="rk-btn ghost xs" disabled={busy} onClick={() => void act(async () => { await api.post(`/api/bots/inbox/${enc(c.phone)}/pause`, { hours: 24 }); toast('Bots paused for 24 hours.'); })}>⏸ Pause bots 24h</button>}</div>}
            </div>
            <div className="rk-thread">{thread.data.messages.map((m: any) => <div key={m.id} className={`rk-bub ${m.direction === 'in' ? 'me' : 'bot'}`}>
              {m.media_id ? <MediaBody m={m} manage={manage} onChange={() => thread.reload()} /> : <div className="t">{m.body}</div>}<div className="meta">{whenLabel(m.created_at)}{m.direction === 'out' ? ` · ${m.by_user ? m.by_user : m.bot ? `🤖 ${m.bot}` : '🤖 bot'}` : ''}{m.direction === 'out' && <Tick s={m.status} err={m.error} />}</div></div>)}<div ref={end} /></div>
            {here?.summary && <div className="rk-ai-sum"><b>📝 Summary</b> {here.summary}{here.next_step && <><br /><b>Next step:</b> {here.next_step}</>}<button className="rk-x" onClick={() => setAi({ ...here, summary: undefined })} aria-label="Close summary">×</button></div>}
            {c.locked_by && c.locked_by !== me?.id && <div className="rk-alert warn" style={{ margin: '8px 0' }}>✍ {c.locked_by_name ?? 'A colleague'} is replying to this chat right now.</div>}
            {err && <div className="rk-alert bad" style={{ margin: '8px 0' }}>{err}{lockedErr && <> <button className="rk-btn ghost xs" disabled={busy} onClick={() => send(true)}>Send anyway</button></>}</div>}
            {manage && (c.open
              ? <div style={{ position: 'relative' }}>
                  <div className="rk-ai-row"><button className="rk-btn ghost xs" disabled={!!aiBusy} onClick={() => void askAi('suggest')}>{aiBusy === 'suggest' ? 'Thinking…' : '✨ Suggest replies'}</button>
                    {(here?.suggestions ?? []).map((x, i) => <button key={i} className="rk-ai-sug" title="Use this reply (you can edit it before sending)" onClick={() => setText(x)}>{x}</button>)}</div>
                  {slash !== null && matches.length > 0 && <div className="rk-qr-pop" role="listbox">{matches.map((x, i) => <button key={x.id} className={i === pick ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); fillQr(x.body); }}><b>/{x.shortcut}</b> <span className="muted">{x.body.slice(0, 80)}</span></button>)}</div>}
                  <form className="rk-sim-input" style={{ borderRadius: 16, border: '1px solid var(--rk-line)' }} onSubmit={(e) => { e.preventDefault(); if (slash !== null && matches[pick]) fillQr(matches[pick]!.body); else send(); }}>
                    {!c.phone.includes(':') && <><button type="button" aria-label="Send a photo or file" title="Send a photo or file (JPG, PNG, MP4, MP3, PDF, Word, Excel)" disabled={busy} onClick={() => fileRef.current?.click()} style={{ background: 'none' }}>📎</button>
                      <input ref={fileRef} type="file" hidden accept="image/jpeg,image/png,video/mp4,audio/mpeg,audio/ogg,application/pdf,.docx,.xlsx" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) sendFile(f); }} /></>}
                    <input value={text} onChange={(e) => { setText(e.target.value); setPick(0); typing(); }} placeholder="Reply as the team, or type / for quick replies" aria-label="Reply"
                      onKeyDown={(e) => { if (slash === null || !matches.length) return; if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => (p + 1) % matches.length); } if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => (p - 1 + matches.length) % matches.length); } if (e.key === 'Escape') setText(''); }} />
                    <button disabled={busy} aria-label="Send">➤</button></form>
                  <p className="rk-hint" style={{ marginTop: 4 }}>Replying pauses the bots for 24 hours and assigns the chat to you if nobody has it. 📎 sends a photo or file (text in the box becomes its caption).</p>
                </div>
              : <div className="rk-alert warn" style={{ margin: '8px 0 0' }}>
                  {c.last_in_at ? 'More than 24 hours since they last wrote, so' : 'They have not written to you yet, so'} {c.phone.includes(':') ? `${CHAN_NAME[c.channel]} does not allow a new message until they write again.` : <>WhatsApp only allows an approved template. <button className="rk-btn primary xs" onClick={() => setShowTpl(true)}>📨 Send a template</button></>}
                </div>)}
          </>}
        </div>
        {c && <SidePanel c={c} notes={thread.data.notes} team={team.data ?? []} teams={teams.data ?? []} manage={manage} onChange={() => { thread.reload(); list.reload(); }} />}
      </div>
      {showQr && <QuickReplies list={qr.data ?? []} close={() => setShowQr(false)} reload={qr.reload} />}
      {showNew && <NewChat close={() => setShowNew(false)} done={(p, created) => { setShowNew(false); if (!['open', 'mine', 'all'].includes(view)) setView('open'); setPhone(p); setText(''); setErr(''); list.reload(); toast(created ? 'Sent. The new contact and chat are in your inbox.' : 'Sent. The chat is open.'); }} />}
      {showTpl && c && <NewChat fixed={{ phone: c.phone, name: c.name }} close={() => setShowTpl(false)} done={() => { setShowTpl(false); thread.reload(); list.reload(); toast('Template sent.'); }} />}
    </div>
  );
}

function SidePanel({ c, notes, team, teams, manage, onChange }: { c: any; notes: any[]; team: { id: string; full_name: string }[]; teams: { id: string; name: string }[]; manage: boolean; onChange: () => void }) {
  const [note, setNote] = useState(''); const [lab, setLab] = useState(''); const [err, setErr] = useState(''); const toast = useToast();
  const go = async (fn: () => Promise<void>) => { setErr(''); try { await fn(); onChange(); } catch (e) { setErr(friendly(e)); } };
  const setLabels = (labels: string[]) => go(async () => { await api.put(`/api/bots/inbox/${enc(c.phone)}/labels`, { labels }); });
  return <aside className="rk-inbox-side">
    <div className="rk-card" style={{ padding: 14 }}>
      <h3>👤 Assigned to</h3>
      <select className="rk-input rk-sm" value={c.assigned_to ?? ''} disabled={!manage} onChange={(e) => void go(async () => { await api.put(`/api/bots/inbox/${enc(c.phone)}/assign`, { user_id: e.target.value || null }); toast(e.target.value ? 'Assigned. They have been alerted.' : 'Unassigned.'); })}>
        <option value="">Nobody</option>{team.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select>
      {teams.length > 0 && <><h3 style={{ marginTop: 12 }}>👥 Team</h3>
        <select className="rk-input rk-sm" aria-label="Team" value={c.team_id ?? ''} disabled={!manage} onChange={(e) => void go(async () => { await api.put(`/api/engage/inbox/${enc(c.phone)}/state`, { team_id: e.target.value || null }); })}>
          <option value="">No team</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></>}
      <p style={{ margin: '10px 0 0' }}><Link to={`/engage/contacts/${enc(c.merged_into ?? c.phone)}`}>👤 Contact profile →</Link></p>
    </div>
    {!c.phone.includes(':') && <div className="rk-card" style={{ padding: 14 }}>
      <h3>🗣 Language</h3>
      <select className="rk-input rk-sm" value={c.lang ?? ''} disabled={!manage} aria-label="Language the bots use" onChange={(e) => void go(async () => { await api.put(`/api/bots/inbox/${enc(c.phone)}/lang`, { lang: e.target.value || null }); toast('Language saved. Bots in that language answer from now on.'); })}>
        <option value="">Not known yet</option>{Object.entries(LANG_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <p className="rk-hint" style={{ marginTop: 6 }}>Picked up from how they write or speak. Bots in this language answer first.</p>
    </div>}
    <div className="rk-card" style={{ padding: 14 }}>
      <h3>🏷 Labels</h3>
      <div className="rk-labels">{(c.labels as string[]).map((l) => <span key={l} className="rk-chip label">{l}{manage && <button className="rk-x" onClick={() => void setLabels(c.labels.filter((x: string) => x !== l))} aria-label={`Remove ${l}`}>×</button>}</span>)}{!c.labels.length && <span className="rk-hint">No labels yet.</span>}</div>
      {manage && c.labels.length < 8 && <form style={{ display: 'flex', gap: 6, marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); const v = lab.trim().slice(0, 30); if (v && !c.labels.includes(v)) void setLabels([...c.labels, v]); setLab(''); }}>
        <input className="rk-input rk-sm" list="rk-label-ideas" placeholder="e.g. Hot, Fees, Grade 5" value={lab} onChange={(e) => setLab(e.target.value)} /><button className="rk-btn ghost xs">Add</button>
        <datalist id="rk-label-ideas">{['Hot', 'Fees', 'Follow up', 'Demo booked', 'Complaint', 'Enrolled'].map((x) => <option key={x} value={x} />)}</datalist></form>}
    </div>
    <div className="rk-card" style={{ padding: 14 }}>
      <h3>📝 Team notes <span className="rk-hint">(never sent to the parent)</span></h3>
      {manage && <form style={{ display: 'grid', gap: 6, marginBottom: 8 }} onSubmit={(e) => { e.preventDefault(); const v = note.trim(); if (v) void go(async () => { await api.post(`/api/bots/inbox/${enc(c.phone)}/notes`, { body: v }); setNote(''); }); }}>
        <textarea className="rk-input" rows={2} placeholder="e.g. Called, prefers evening batch" value={note} onChange={(e) => setNote(e.target.value)} /><button className="rk-btn ghost xs" style={{ justifySelf: 'start' }}>Save note</button></form>}
      <div style={{ display: 'grid', gap: 6 }}>{notes.map((n) => <div key={n.id} className="rk-note-item">{n.body}<div className="meta">{n.by_user} · {whenLabel(n.created_at)}</div></div>)}{!notes.length && <span className="rk-hint">No notes yet.</span>}</div>
    </div>
    {err && <div className="rk-alert bad">{err}</div>}
  </aside>;
}

function QuickReplies({ list, close, reload }: { list: { id: string; shortcut: string; body: string }[]; close: () => void; reload: () => void }) {
  const [shortcut, setShortcut] = useState(''); const [body, setBody] = useState(''); const [err, setErr] = useState('');
  const go = async (fn: () => Promise<void>) => { setErr(''); try { await fn(); reload(); } catch (e) { setErr(friendly(e)); } };
  return <Modal title="⚡ Quick replies" onClose={close}><div className="rkf-admin">
    <p className="rk-hint" style={{ marginBottom: 10 }}>Type <code>/</code> in a reply to pick one. <code>{'{name}'}</code> becomes the parent's first name.</p>
    <form style={{ display: 'grid', gap: 6, marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); void go(async () => { await api.post('/api/bots/quick-replies', { shortcut, body }); setShortcut(''); setBody(''); }); }}>
      <input className="rk-input rk-sm" placeholder="Shortcut, e.g. fees" value={shortcut} onChange={(e) => setShortcut(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))} />
      <textarea className="rk-input" rows={3} placeholder="Hi {name}! Our course fee is …" value={body} onChange={(e) => setBody(e.target.value)} />
      <button className="rk-btn primary xs" style={{ justifySelf: 'start' }} disabled={!shortcut || !body.trim()}>+ Add quick reply</button></form>
    {err && <div className="rk-alert bad" style={{ marginBottom: 8 }}>{err}</div>}
    <div style={{ display: 'grid', gap: 6, maxHeight: 320, overflowY: 'auto' }}>{list.map((x) => <div key={x.id} className="rk-step" style={{ gridTemplateColumns: '1fr auto', alignItems: 'start' }}>
      <div><b>/{x.shortcut}</b><div style={{ fontSize: 13, whiteSpace: 'pre-wrap', color: 'var(--rk-ink-soft)' }}>{x.body}</div></div>
      <button className="rk-x" onClick={() => void go(async () => { await api.del(`/api/bots/quick-replies/${x.id}`); })} aria-label={`Delete /${x.shortcut}`}>🗑</button></div>)}
      {!list.length && <span className="rk-hint">No quick replies yet.</span>}</div>
  </div></Modal>;
}

/** Phase 52: message any number. WhatsApp allows only an approved template as the first message; replies then come into this inbox. */
function NewChat({ close, done, fixed }: { close: () => void; done: (phone: string, created: boolean) => void; fixed?: { phone: string; name: string | null } }) {
  const t = useFetch(() => api.get('/api/bots/new-chat/templates').then((r) => r.data as any[]), []);
  const [f, setF] = useState({ phone: fixed?.phone ?? '', name: fixed?.name ?? '', id: '', params: [] as string[], header_url: '', suffix: [] as string[], consent: false });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const cur = (t.data ?? []).find((x) => x.id === f.id);
  useEffect(() => { if (cur) setF((x) => ({ ...x, params: cur.variable_names.map((v: string, k: number) => x.params[k] || (/name/i.test(v) && x.name ? x.name.trim() : '')), suffix: cur.url_buttons.map((_: any, k: number) => x.suffix[k] ?? '') })); }, [f.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const digits = f.phone.replace(/\D/g, '');
  const phoneOk = !!fixed || /^\+?\d[\d\s\-().]{7,}$/.test(f.phone.trim()) && (f.phone.trim().startsWith('+') ? digits.length >= 10 && digits.length <= 15 : digits.length === 10 || (digits.length === 12 && digits.startsWith('91')) || (digits.length === 11 && digits.startsWith('0')));
  const preview = cur?.preview ? cur.preview.replace(/\{\{(\d+)\}\}/g, (m: string, n: string) => f.params[Number(n) - 1]?.trim() || m) : '';
  const ready = phoneOk && cur && f.consent && f.params.every((p) => p.trim()) && (!cur.header_media || /^https:\/\//i.test(f.header_url.trim())) && f.suffix.every((x) => x.trim());
  const send = async () => { setBusy(true); setErr(''); try {
    const r = await api.post('/api/bots/new-chat', { phone: f.phone, name: f.name.trim() || null, template_id: f.id, params: f.params.map((p) => p.trim()), header_url: cur?.header_media ? f.header_url.trim() : null, button_suffix: cur?.url_buttons.length ? f.suffix.map((x) => x.trim()) : null, consent: f.consent });
    done(r.data.phone, r.data.created); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  return <Modal title={fixed ? '📨 Send a template' : '✏️ New WhatsApp chat'} onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    {fixed ? <p className="rk-hint" style={{ margin: 0 }}>To <b>{fixed.name || fixed.phone}</b>. Approved templates can be sent at any time; when they reply, the 24-hour window opens again for normal replies.</p> : <>
    <p className="rk-hint" style={{ margin: 0 }}>Message someone who is not in your contacts yet, such as a principal you met today. WhatsApp allows only an approved template as the first message; when they reply, the chat continues here as usual.</p>
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Mobile number<input className="rk-input" type="tel" inputMode="tel" autoFocus value={f.phone} placeholder="98765 43210, or +971 50 123 4567" onChange={(e) => setF({ ...f, phone: e.target.value })} />
      <span className="rk-hint">10 digits for India (+91 is added), or + and the country code.</span></label>
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Name (optional)<input className="rk-input" value={f.name} maxLength={80} placeholder="e.g. Mrs. Lakshmi Reddy" onChange={(e) => setF({ ...f, name: e.target.value })} /></label></>}
    {t.data && !t.data.length && <div className="rk-alert warn">No approved templates yet. Add one under Engage → Templates and wait for Meta to approve it.</div>}
    {!!t.data?.length && <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Template<select className="rk-input" value={f.id} onChange={(e) => setF({ ...f, id: e.target.value })}><option value="">Choose a template…</option>{t.data.map((x) => <option key={x.id} value={x.id}>{x.name}{x.category ? ` · ${String(x.category).toLowerCase()}` : ''}</option>)}</select></label>}
    {cur && <>
      {cur.variable_names.map((v: string, k: number) => <label key={k} className="rk-mini" style={{ display: 'grid', gap: 4 }}>{`{{${k + 1}}}`} {v}<input className="rk-input rk-sm" value={f.params[k] ?? ''} maxLength={1000} onChange={(e) => setF({ ...f, params: f.params.map((p, j) => (j === k ? e.target.value : p)) })} /></label>)}
      {cur.header_media && <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Header {cur.header_media} (https link)<input className="rk-input rk-sm" value={f.header_url} placeholder="https://…" onChange={(e) => setF({ ...f, header_url: e.target.value })} /><span className="rk-hint">For example your workshop poster, uploaded somewhere public.</span></label>}
      {cur.url_buttons.map((b: any, k: number) => <label key={k} className="rk-mini" style={{ display: 'grid', gap: 4 }}>Button “{b.text}”: end of the link<input className="rk-input rk-sm" value={f.suffix[k] ?? ''} placeholder={b.url} onChange={(e) => setF({ ...f, suffix: f.suffix.map((x, j) => (j === k ? e.target.value : x)) })} /></label>)}
      {preview && <div className="rk-note-item" style={{ background: '#d9fdd3', whiteSpace: 'pre-wrap' }}>{preview}</div>}
    </>}
    <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13.5 }}><input type="checkbox" checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} style={{ marginTop: 3 }} /><span>They agreed to get WhatsApp messages from us (for example, they gave us this number for it). Meta requires this; it is saved on the contact.</span></label>
    {err && <div className="rk-alert bad">{err}</div>}
    <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" disabled={!ready || busy} onClick={() => void send()}>{busy ? 'Sending…' : 'Send'}</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
  </div></Modal>;
}

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
/** A photo, voice note, video or document someone sent, with the voice note written out underneath. */
function MediaBody({ m, manage, onChange }: { m: any; manage: boolean; onChange: () => void }) {
  const url = `/api/bots/inbox/media/${m.media_id}`;
  const inline = ['image', 'sticker', 'audio', 'video'].includes(m.media_kind) && m.media_status !== 'failed' && m.media_status !== 'too_big';
  const [src, setSrc] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const toast = useToast();
  useEffect(() => {
    if (!inline) return; let gone = false; let href = '';
    api.blobUrl(url).then((h) => { if (gone) URL.revokeObjectURL(h); else { href = h; setSrc(h); } }).catch(() => { if (!gone) setErr('Could not load the file.'); });
    return () => { gone = true; if (href) URL.revokeObjectURL(href); };
  }, [url, inline]);
  const writeOut = async () => { setBusy(true); setErr(''); try { await api.post(`${url}/transcribe`, {}); toast('Voice note written out.'); onChange(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const kind = m.media_kind as string; const caption = m.transcript ? null : m.body;
  return <div className="rk-media">
    {m.media_status === 'too_big' ? <div className="rk-hint">{caption} · too big to keep ({kb(m.media_size)}). Ask them to send it another way.</div>
      : m.media_status === 'failed' && !m.transcript && kind !== 'audio' ? <div className="rk-hint">{caption} · could not be downloaded from WhatsApp.</div>
      : kind === 'image' || kind === 'sticker' ? (src ? <button className="rk-media-img" onClick={() => void api.getFile(url, m.media_name || 'photo', true)} title="Open full size"><img src={src} alt={caption || 'Photo'} style={{ maxWidth: kind === 'sticker' ? 120 : 240 }} /></button> : <div className="rk-hint">{err || 'Loading photo…'}</div>)
      : kind === 'audio' ? (src ? <audio controls src={src} /> : <div className="rk-hint">{err || (m.media_status === 'failed' ? '🎤 Voice note (could not be downloaded)' : 'Loading…')}</div>)
      : kind === 'video' ? (src ? <video controls src={src} /> : <div className="rk-hint">{err || 'Loading video…'}</div>)
      : <button className="rk-btn ghost xs" onClick={() => void api.getFile(url, m.media_name || 'document').catch((e) => setErr(friendly(e)))}>📄 {m.media_name || 'Document'} · {kb(m.media_size)} ⬇</button>}
    {kind === 'audio' && (m.transcript
      ? <div className="t rk-transcript"><span className="rk-hint">✍ Written out:</span> {m.transcript}</div>
      : manage && m.media_status !== 'too_big' && <button className="rk-btn ghost xs" style={{ marginTop: 4 }} disabled={busy} onClick={() => void writeOut()}>{busy ? 'Writing out…' : '✍ Write out'}</button>)}
    {kind !== 'audio' && caption && !/^(📷|🎬|📄|🙂|🎵|🎤)/u.test(caption) && <div className="t">{caption}</div>}
    {err && src === '' && !inline && <div className="rk-hint" style={{ color: 'var(--rk-bad, #b42318)' }}>{err}</div>}
    {err && kind === 'audio' && <div className="rk-hint" style={{ color: 'var(--rk-bad, #b42318)' }}>{err}</div>}
  </div>;
}

/** Start a bot for this person (e.g. a fee reminder or a booking bot) instead of typing it all out. */
function RunBot({ phone, done }: { phone: string; done: (name: string) => void }) {
  const [open, setOpen] = useState(false); const [err, setErr] = useState(''); const [busy, setBusy] = useState('');
  const flows = useFetch(() => (open ? api.get('/api/bots/flows').then((r) => (r.data.flows as any[]).filter((f) => f.active)) : Promise.resolve([])), [open]);
  const sorted = [...(flows.data ?? [])].sort((a, b) => Number(b.trigger_type === 'manual') - Number(a.trigger_type === 'manual') || a.name.localeCompare(b.name));
  const run = async (f: any) => { setBusy(f.id); setErr(''); try { const r = await api.post(`/api/bots/inbox/${enc(phone)}/run-bot`, { flow_id: f.id }); setOpen(false); done(r.data.started); } catch (e) { setErr(friendly(e)); } finally { setBusy(''); } };
  return <>
    <button className="rk-btn ghost xs" onClick={() => setOpen(true)}>▶ Run a bot</button>
    {open && <Modal title="Run a bot for this chat" onClose={() => setOpen(false)}>
      <p className="rk-hint" style={{ marginTop: 0 }}>The bot starts now and talks to them as usual. Any bot already running in this chat stops.</p>
      {err && <div className="rk-alert bad" style={{ marginBottom: 8 }}>{err}</div>}
      {!flows.data ? <p className="rk-note">Loading…</p> : !sorted.length ? <p className="rk-note">No bots are switched on. <Link to="/bots">Open Bots</Link></p>
        : <div style={{ display: 'grid', gap: 6 }}>{sorted.map((f) => <button key={f.id} className="rk-conv" disabled={!!busy} onClick={() => void run(f)}>
            <b>{f.name}</b>{f.trigger_type === 'manual' && <span className="rk-chip" style={{ marginLeft: 6 }}>Staff only</span>}{f.lang && f.lang !== 'en' && <span className="rk-chip grey" style={{ marginLeft: 6 }}>{LANG_LABEL[f.lang]}</span>}
            {busy === f.id && <span className="muted"> · starting…</span>}</button>)}</div>}
    </Modal>}
  </>;
}
