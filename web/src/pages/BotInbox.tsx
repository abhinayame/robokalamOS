import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Modal, useFetch, useToast } from '../components/ui';
import { KIKO, LANG_LABEL, whenLabel } from './demoStyle';

const CHAN: Record<string, string> = { whatsapp: '🟢', instagram: '📸', facebook: '📘' };
const CHAN_NAME: Record<string, string> = { whatsapp: 'WhatsApp', instagram: 'Instagram', facebook: 'Facebook' };
const VIEWS: [string, string][] = [['all', 'All'], ['mine', 'Mine'], ['unassigned', 'Unassigned'], ['team', 'Waiting for team']];
const enc = encodeURIComponent;

const INTENT: Record<string, string> = { ready_to_book: '🎯 Ready to book', course_info: '📚 Course info', fees_question: '💰 Fees', schedule_question: '🕒 Timings', payment_issue: '⚠ Payment issue', complaint: '😟 Complaint', other: '💬 Other' };
/** The team inbox: WhatsApp, Instagram and Facebook chats, who owns each one, labels, private notes, quick replies and templates once the 24-hour window has closed. */
export default function BotInbox() {
  const { can, me } = useAuth(); const manage = can('crm:manage'); const toast = useToast();
  const [view, setView] = useState(() => { try { return localStorage.getItem('rk-inbox-view') || 'all'; } catch { return 'all'; } });
  const [label, setLabel] = useState('');
  useEffect(() => { try { localStorage.setItem('rk-inbox-view', view); } catch { /* private mode */ } }, [view]);
  const list = useFetch(() => api.get(`/api/bots/inbox?view=${view}${label ? `&label=${enc(label)}` : ''}`).then((r) => r.data as any[]), [view, label]);
  const team = useFetch(() => api.get('/api/bots/team').then((r) => r.data as { id: string; full_name: string }[]), []);
  const qr = useFetch(() => api.get('/api/bots/quick-replies').then((r) => r.data as { id: string; shortcut: string; body: string }[]), []);
  const [phone, setPhone] = useState<string | null>(null);
  const thread = useFetch(() => (phone ? api.get(`/api/bots/inbox/${enc(phone)}`).then((r) => r.data) : Promise.resolve(null)), [phone]);
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [pick, setPick] = useState(0); const [showQr, setShowQr] = useState(false); const [showTpl, setShowTpl] = useState(false);
  const [ai, setAi] = useState<{ phone: string; suggestions?: string[]; summary?: string; intent?: string; next_step?: string } | null>(null); const [aiBusy, setAiBusy] = useState('');
  const askAi = async (mode: 'suggest' | 'summary') => { if (!c) return; setAiBusy(mode); setErr(''); try { const r = await api.post(`/api/bots/inbox/${enc(c.phone)}/ai`, { mode }); setAi({ phone: c.phone, ...(ai?.phone === c.phone ? ai : {}), ...r.data }); if (mode === 'summary') { thread.reload(); list.reload(); } } catch (e) { setErr(friendly(e)); } finally { setAiBusy(''); } };
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [thread.data]);
  useEffect(() => { const t = setInterval(() => { list.reload(); if (phone) thread.reload(); }, 15_000); return () => clearInterval(t); }, [phone, view, label]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); try { await fn(); thread.reload(); list.reload(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const c = thread.data?.contact;
  const here = ai && c && ai.phone === c.phone ? ai : null;
  const allLabels = useMemo(() => [...new Set((list.data ?? []).flatMap((r: any) => r.labels as string[]))].sort(), [list.data]);
  // "/" opens the quick replies: "/fe" filters to shortcuts starting with fe
  const slash = text.startsWith('/') ? text.slice(1).toLowerCase() : null;
  const matches = slash === null ? [] : (qr.data ?? []).filter((x) => x.shortcut.startsWith(slash) || x.body.toLowerCase().includes(slash)).slice(0, 8);
  const fillQr = (body: string) => { setText(body.replace(/\{name\}/g, (c?.name || '').split(' ')[0] || 'there')); setPick(0); };
  const send = () => { const t = text.trim(); if (t && c) void act(async () => { await api.post(`/api/bots/inbox/${enc(c.phone)}/reply`, { text: t }); setText(''); }); };
  return (
    <div className="rkf-admin">
      <div className="rk-toolbar" style={{ marginBottom: 12 }}>
        <h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>💬 Team inbox</h1>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {manage && <button className="rk-btn ghost sm" onClick={() => setShowQr(true)}>⚡ Quick replies</button>}
          <Link className="rk-btn ghost sm" to="/bots/broadcasts">📣 Broadcasts</Link><Link className="rk-btn ghost sm" to="/bots">🤖 Bots</Link></div>
      </div>
      <div className={`rk-inbox ${c ? 'with-side' : ''}`}>
        <div className="rk-card rk-inbox-list">
          <div className="rk-filters" role="tablist" style={{ marginBottom: 6, flexWrap: 'wrap' }}>{VIEWS.map(([k, l]) => <button key={k} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>)}</div>
          {(allLabels.length > 0 || label) && <select className="rk-input rk-sm" style={{ marginBottom: 6 }} value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Filter by label"><option value="">All labels</option>{[...new Set([...allLabels, ...(label ? [label] : [])])].map((l) => <option key={l} value={l}>🏷 {l}</option>)}</select>}
          {!(list.data ?? []).length ? <div className="rk-empty"><img src={KIKO} alt="" />{view === 'all' && !label ? 'No chats in the last 30 days.' : 'No chats here.'}</div> : (list.data ?? []).map((r: any) => (
            <button key={r.phone} className={`rk-conv ${phone === r.phone ? 'on' : ''}`} onClick={() => { setPhone(r.phone); setText(''); setErr(''); }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}><b><span className="rk-chan" title={CHAN_NAME[r.channel]}>{CHAN[r.channel] ?? '🟢'}</span> {r.name || r.phone}</b><span className="muted" style={{ fontSize: 12 }}>{whenLabel(r.last_in_at)}</span></div>
              <div className="muted" style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.last_dir === 'out' ? '↩ ' : ''}{r.last_body}</div>
              <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                {r.unread > 0 && <span className="rk-chip warn">{r.unread} new</span>}{r.paused && <span className="rk-chip">🙋 Team</span>}{!r.open && <span className="rk-chip grey">24h closed</span>}
                {r.assignee ? <span className="rk-chip grey">👤 {r.assigned_to === me?.id ? 'You' : r.assignee.split(' ')[0]}</span> : null}
                {r.intent && <span className="rk-chip intent">{INTENT[r.intent] ?? r.intent}</span>}{(r.labels as string[]).map((l) => <span key={l} className="rk-chip label">{l}</span>)}</div>
            </button>))}
        </div>
        <div className="rk-card rk-inbox-thread">
          {!phone ? <div className="rk-empty"><img src={KIKO} alt="" />Choose a chat.</div> : !c ? <p className="rk-note">Loading…</p> : <>
            <div className="rk-toolbar" style={{ margin: 0, paddingBottom: 8, borderBottom: '1px solid var(--rk-line)' }}>
              <div><b>{CHAN[c.channel] ?? '🟢'} {c.name || c.phone}</b> <span className="muted" style={{ fontSize: 13 }}>{c.phone.includes(':') ? CHAN_NAME[c.channel] : c.phone}</span><br /><span style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>{c.paused ? `Bots paused until ${whenLabel(c.paused_until)}` : 'Bots answer this chat'}</span></div>
              {manage && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{c.intent && <span className="rk-chip intent" title="What the parent wants (AI)">{INTENT[c.intent] ?? c.intent}</span>}
                {c.open && <RunBot phone={c.phone} done={(name) => { thread.reload(); list.reload(); toast(`${name} started.`); }} />}
                <button className="rk-btn ghost xs" disabled={!!aiBusy} onClick={() => void askAi('summary')}>{aiBusy === 'summary' ? '…' : '📝 Summary'}</button>
                {c.paused ? <button className="rk-btn ghost xs" disabled={busy} onClick={() => void act(async () => { await api.post(`/api/bots/inbox/${enc(c.phone)}/pause`, { hours: 0 }); toast('Bots are back on for this chat.'); })}>▶ Resume bots</button>
                : <button className="rk-btn ghost xs" disabled={busy} onClick={() => void act(async () => { await api.post(`/api/bots/inbox/${enc(c.phone)}/pause`, { hours: 24 }); toast('Bots paused for 24 hours.'); })}>⏸ Pause bots 24h</button>}</div>}
            </div>
            <div className="rk-thread">{thread.data.messages.map((m: any) => <div key={m.id} className={`rk-bub ${m.direction === 'in' ? 'me' : 'bot'}`}>
              {m.media_id ? <MediaBody m={m} manage={manage} onChange={() => thread.reload()} /> : <div className="t">{m.body}</div>}<div className="meta">{whenLabel(m.created_at)}{m.direction === 'out' ? ` · ${m.by_user ? m.by_user : m.bot ? `🤖 ${m.bot}` : '🤖 bot'}` : ''}</div></div>)}<div ref={end} /></div>
            {here?.summary && <div className="rk-ai-sum"><b>📝 Summary</b> {here.summary}{here.next_step && <><br /><b>Next step:</b> {here.next_step}</>}<button className="rk-x" onClick={() => setAi({ ...here, summary: undefined })} aria-label="Close summary">×</button></div>}
            {err && <div className="rk-alert bad" style={{ margin: '8px 0' }}>{err}</div>}
            {manage && (c.open
              ? <div style={{ position: 'relative' }}>
                  <div className="rk-ai-row"><button className="rk-btn ghost xs" disabled={!!aiBusy} onClick={() => void askAi('suggest')}>{aiBusy === 'suggest' ? 'Thinking…' : '✨ Suggest replies'}</button>
                    {(here?.suggestions ?? []).map((x, i) => <button key={i} className="rk-ai-sug" title="Use this reply (you can edit it before sending)" onClick={() => setText(x)}>{x}</button>)}</div>
                  {slash !== null && matches.length > 0 && <div className="rk-qr-pop" role="listbox">{matches.map((x, i) => <button key={x.id} className={i === pick ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); fillQr(x.body); }}><b>/{x.shortcut}</b> <span className="muted">{x.body.slice(0, 80)}</span></button>)}</div>}
                  <form className="rk-sim-input" style={{ borderRadius: 16, border: '1px solid var(--rk-line)' }} onSubmit={(e) => { e.preventDefault(); if (slash !== null && matches[pick]) fillQr(matches[pick]!.body); else send(); }}>
                    <input value={text} onChange={(e) => { setText(e.target.value); setPick(0); }} placeholder="Reply as the team, or type / for quick replies" aria-label="Reply"
                      onKeyDown={(e) => { if (slash === null || !matches.length) return; if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => (p + 1) % matches.length); } if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => (p - 1 + matches.length) % matches.length); } if (e.key === 'Escape') setText(''); }} />
                    <button disabled={busy} aria-label="Send">➤</button></form>
                  <p className="rk-hint" style={{ marginTop: 4 }}>Replying pauses the bots for 24 hours and assigns the chat to you if nobody has it.</p>
                </div>
              : <div className="rk-alert warn" style={{ margin: '8px 0 0' }}>
                  More than 24 hours since they last wrote, so {c.phone.includes(':') ? `${CHAN_NAME[c.channel]} does not allow a new message until they write again.` : <>WhatsApp only allows an approved template. <button className="rk-btn primary xs" onClick={() => setShowTpl(true)}>📨 Send a template</button></>}
                </div>)}
          </>}
        </div>
        {c && <SidePanel c={c} notes={thread.data.notes} team={team.data ?? []} manage={manage} onChange={() => { thread.reload(); list.reload(); }} />}
      </div>
      {showQr && <QuickReplies list={qr.data ?? []} close={() => setShowQr(false)} reload={qr.reload} />}
      {showTpl && c && <TemplateSender phone={c.phone} name={c.name} close={() => setShowTpl(false)} done={() => { setShowTpl(false); thread.reload(); list.reload(); toast('Template sent.'); }} />}
    </div>
  );
}

function SidePanel({ c, notes, team, manage, onChange }: { c: any; notes: any[]; team: { id: string; full_name: string }[]; manage: boolean; onChange: () => void }) {
  const [note, setNote] = useState(''); const [lab, setLab] = useState(''); const [err, setErr] = useState(''); const toast = useToast();
  const go = async (fn: () => Promise<void>) => { setErr(''); try { await fn(); onChange(); } catch (e) { setErr(friendly(e)); } };
  const setLabels = (labels: string[]) => go(async () => { await api.put(`/api/bots/inbox/${enc(c.phone)}/labels`, { labels }); });
  return <aside className="rk-inbox-side">
    <div className="rk-card" style={{ padding: 14 }}>
      <h3>👤 Assigned to</h3>
      <select className="rk-input rk-sm" value={c.assigned_to ?? ''} disabled={!manage} onChange={(e) => void go(async () => { await api.put(`/api/bots/inbox/${enc(c.phone)}/assign`, { user_id: e.target.value || null }); toast(e.target.value ? 'Assigned. They have been alerted.' : 'Unassigned.'); })}>
        <option value="">Nobody</option>{team.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select>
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

function TemplateSender({ phone, name, close, done }: { phone: string; name: string | null; close: () => void; done: () => void }) {
  const t = useFetch(() => api.get('/api/bots/templates-active').then((r) => r.data as any[]), []);
  const [id, setId] = useState(''); const [params, setParams] = useState<string[]>([]); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const cur = (t.data ?? []).find((x) => x.id === id);
  useEffect(() => { if (cur) setParams(cur.variable_names.map((v: string) => (/name/i.test(v) && name ? name.split(' ')[0]! : ''))); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Modal title="📨 Send a template" onClose={close}><div className="rkf-admin">
    <p className="rk-hint" style={{ marginBottom: 10 }}>Approved templates can be sent at any time. When they reply, the 24-hour window opens again for normal replies.</p>
    {t.data && !t.data.length && <div className="rk-alert warn">No active templates. Add and approve one under Communication → WhatsApp templates.</div>}
    {!!t.data?.length && <select className="rk-input" value={id} onChange={(e) => setId(e.target.value)}><option value="">Choose a template…</option>{t.data.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
    {cur && <div style={{ display: 'grid', gap: 6, marginTop: 10 }}>
      {cur.body_preview && <div className="rk-note-item" style={{ background: '#d9fdd3' }}>{cur.body_preview}</div>}
      {cur.variable_names.map((v: string, k: number) => <label key={k} className="rk-mini" style={{ display: 'grid' }}>{`{{${k + 1}}}`} {v}<input className="rk-input rk-sm" value={params[k] ?? ''} onChange={(e) => setParams(params.map((p, j) => (j === k ? e.target.value : p)))} /></label>)}
    </div>}
    {err && <div className="rk-alert bad" style={{ marginTop: 8 }}>{err}</div>}
    <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><button className="rk-btn primary sm" disabled={!cur || busy || params.some((p) => !p.trim())} onClick={() => { setBusy(true); setErr(''); api.post(`/api/bots/inbox/${enc(phone)}/template`, { template_id: id, params }).then(done, (e) => setErr(friendly(e))).finally(() => setBusy(false)); }}>Send</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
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
