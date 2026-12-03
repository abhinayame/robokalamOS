import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { useFetch, useToast } from '../components/ui';
import { KIKO, whenLabel } from './demoStyle';

/** The WhatsApp team inbox: every chat with the business number, what the bots said, and replies by a person (which pause the bots). */
export default function BotInbox() {
  const { can } = useAuth(); const manage = can('crm:manage'); const toast = useToast();
  const list = useFetch(() => api.get('/api/bots/inbox').then((r) => r.data as any[]), []);
  const [phone, setPhone] = useState<string | null>(null);
  const thread = useFetch(() => (phone ? api.get(`/api/bots/inbox/${encodeURIComponent(phone)}`).then((r) => r.data) : Promise.resolve(null)), [phone]);
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [thread.data]);
  useEffect(() => { const t = setInterval(() => { list.reload(); if (phone) thread.reload(); }, 15_000); return () => clearInterval(t); }, [phone]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); try { await fn(); thread.reload(); list.reload(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const c = thread.data?.contact;
  return (
    <div className="rkf-admin">
      <div className="rk-toolbar" style={{ marginBottom: 12 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>💬 WhatsApp inbox</h1><Link className="rk-btn ghost sm" to="/bots">🤖 Bots</Link></div>
      <div className="rk-inbox">
        <div className="rk-card rk-inbox-list">
          {!(list.data ?? []).length ? <div className="rk-empty"><img src={KIKO} alt="" />No chats in the last 30 days.</div> : (list.data ?? []).map((r: any) => (
            <button key={r.phone} className={`rk-conv ${phone === r.phone ? 'on' : ''}`} onClick={() => setPhone(r.phone)}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}><b>{r.name || r.phone}</b><span className="muted" style={{ fontSize: 12 }}>{whenLabel(r.last_in_at)}</span></div>
              <div className="muted" style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.last_dir === 'out' ? '↩ ' : ''}{r.last_body}</div>
              <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>{r.unread > 0 && <span className="rk-chip warn">{r.unread} new</span>}{r.paused && <span className="rk-chip">🙋 Team</span>}{!r.open && <span className="rk-chip grey">24h closed</span>}</div>
            </button>))}
        </div>
        <div className="rk-card rk-inbox-thread">
          {!phone ? <div className="rk-empty"><img src={KIKO} alt="" />Choose a chat.</div> : !c ? <p className="rk-note">Loading…</p> : <>
            <div className="rk-toolbar" style={{ margin: 0, paddingBottom: 8, borderBottom: '1px solid var(--rk-line)' }}>
              <div><b>{c.name || c.phone}</b> <span className="muted" style={{ fontSize: 13 }}>{c.phone}</span><br /><span style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>{c.paused ? `Bots paused until ${whenLabel(c.paused_until)}` : 'Bots answer this chat'}</span></div>
              {manage && <div style={{ display: 'flex', gap: 6 }}>{c.paused ? <button className="rk-btn ghost xs" disabled={busy} onClick={() => void act(async () => { await api.post(`/api/bots/inbox/${encodeURIComponent(c.phone)}/pause`, { hours: 0 }); toast('Bots are back on for this chat.'); })}>▶ Resume bots</button>
                : <button className="rk-btn ghost xs" disabled={busy} onClick={() => void act(async () => { await api.post(`/api/bots/inbox/${encodeURIComponent(c.phone)}/pause`, { hours: 24 }); toast('Bots paused for 24 hours.'); })}>⏸ Pause bots 24h</button>}</div>}
            </div>
            <div className="rk-thread">{thread.data.messages.map((m: any) => <div key={m.id} className={`rk-bub ${m.direction === 'in' ? 'me' : 'bot'}`}>
              <div className="t">{m.body}</div><div className="meta">{whenLabel(m.created_at)}{m.direction === 'out' ? ` · ${m.by_user ? m.by_user : m.bot ? `🤖 ${m.bot}` : '🤖 bot'}` : ''}</div></div>)}<div ref={end} /></div>
            {err && <div className="rk-alert bad" style={{ margin: '8px 0' }}>{err}</div>}
            {manage && (c.open
              ? <form className="rk-sim-input" style={{ borderRadius: 16, border: '1px solid var(--rk-line)' }} onSubmit={(e) => { e.preventDefault(); const t = text.trim(); if (t) void act(async () => { await api.post(`/api/bots/inbox/${encodeURIComponent(c.phone)}/reply`, { text: t }); setText(''); }); }}>
                  <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Reply as the team (bots pause for 24 hours)" aria-label="Reply" /><button disabled={busy} aria-label="Send">➤</button></form>
              : <p className="rk-note" style={{ margin: '8px 0 0' }}>It has been more than 24 hours since they wrote. WhatsApp only allows approved templates now: use a campaign, or wait for them to write again.</p>)}
          </>}
        </div>
      </div>
    </div>
  );
}
