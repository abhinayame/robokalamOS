import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, useAction, useFetch } from '../components/ui';
import { KIKO, whenLabel } from './demoStyle';

const OUTCOMES: [string, string, string][] = [['enrolling', '🎉 Ready to enrol', 'primary'], ['interested', '👍 Interested', 'ghost'], ['call_later', '⏰ Call later', 'ghost'], ['no_answer', '📵 No answer', 'ghost'], ['not_interested', '✋ Not interested', 'ghost']];
const scoreColor = (n: number) => (n >= 60 ? 'linear-gradient(135deg,#ff6b35,#ff5fa2)' : n >= 35 ? 'linear-gradient(135deg,#6d4aff,#9b5cff)' : 'linear-gradient(135deg,#2bb3ff,#1fcf9a)');
const tel = (m?: string | null) => (m ? `tel:${m.replace(/[^\d+]/g, '')}` : undefined);
const wa = (m?: string | null) => (m ? `https://wa.me/${m.replace(/\D/g, '').replace(/^(\d{10})$/, '91$1')}` : undefined);

/** The counsellor's list for today: who needs a call most, why, what to say, and one tap to log how it went. */
export default function DemoCalls() {
  const { can } = useAuth(); const manage = can('crm:manage');
  const [mine, setMine] = useState(false);
  const q = useFetch(() => api.get(`/api/demo/queue${mine ? '?mine=1' : ''}`).then((r) => r.data as any[]), [mine]);
  const { busy, run } = useAction();
  const [open, setOpen] = useState<string | null>(null); const [note, setNote] = useState(''); const [later, setLater] = useState('');
  const log = (id: string, outcome: string) => run(async () => {
    await api.post(`/api/demo/queue/${id}/outcome`, { outcome, note: note || null, next_at: outcome === 'call_later' && later ? new Date(later).toISOString() : null });
    setOpen(null); setNote(''); setLater(''); q.reload();
  }, 'Saved. Next follow-up is on the list.');
  return (
    <div className="rkf-admin">
      <section className="rk-hq" style={{ paddingBottom: 22 }}>
        <span className="tag">📞 Counsellor desk</span>
        <h1><img src={KIKO} alt="" /> Call queue</h1>
        <p className="lead">Families ranked by who needs a call most: people who asked for a call, attended recently, missed the workshop, or enquired and were never called. Log each call in one tap; the next follow-up is scheduled for you.</p>
        <div className="rk-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className={`rk-btn ${!mine ? 'sun' : 'glass'} sm`} onClick={() => setMine(false)}>Everyone</button>
          <button className={`rk-btn ${mine ? 'sun' : 'glass'} sm`} onClick={() => setMine(true)}>Assigned to me</button>
          <Link className="rk-btn glass sm" to="/demo">← Workshops & demos</Link>
        </div>
      </section>
      <Async q={q}>{(list: any[]) => !list.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />Nobody needs a call right now. 🎉</div></div> : (
        <div>{list.map((r) => (
          <div className="rk-q" key={r.learner_id}>
            <span className="rk-score" style={{ background: scoreColor(r.score) }} title="Priority">{r.score}</span>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Link to={`/learners/${r.learner_id}`} className="rk-display" style={{ fontWeight: 600, fontSize: 18, color: 'var(--rk-ink)' }}>{r.child}</Link>
                {r.temperature === 'hot' && <span className="rk-chip rk-hot">🔥 Hot</span>}
                <span className="rk-chip grey">{String(r.lead_status).replace(/_/g, ' ')}</span>
                {r.counsellor && <span className="rk-chip">{r.counsellor}</span>}
              </div>
              <div style={{ color: 'var(--rk-muted)', fontSize: 13.5, marginTop: 2 }}>{r.parent_name ?? 'Parent'} · {r.parent_mobile ?? 'no number'}{r.workshop ? ` · ${r.workshop.title}, ${whenLabel(r.workshop.starts_at)}` : ''}{r.last_contact ? ` · last call ${whenLabel(r.last_contact)}` : ' · never called'}</div>
              <div className="rk-chips">{r.reasons.map((x: string) => <span key={x} className="rk-chip warn">{x}</span>)}{r.interests.map((x: string) => <span key={x} className="rk-chip ok">enjoyed {x}</span>)}</div>
              <div className="rk-script">💬 {r.script}</div>
              {manage && open === r.learner_id && <div style={{ marginTop: 10 }}>
                <input className="rk-input" placeholder="Note (optional): what did the parent say?" value={note} onChange={(e) => setNote(e.target.value)} />
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}><span style={{ fontSize: 13, fontWeight: 700 }}>Call back at</span><input className="rk-input" style={{ maxWidth: 230 }} type="datetime-local" value={later} onChange={(e) => setLater(e.target.value)} /><span style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>(for "Call later")</span></div>
                <div className="rk-outcomes">{OUTCOMES.map(([k, l, tone]) => <button key={k} className={`rk-btn ${tone} xs`} disabled={busy} onClick={() => log(r.learner_id, k)}>{l}</button>)}<button className="rk-btn ghost xs" onClick={() => setOpen(null)}>Close</button></div>
              </div>}
            </div>
            <div className="rk-actions" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {r.parent_mobile && <a className="rk-btn primary xs" href={tel(r.parent_mobile)}>📞 Call</a>}
              {r.parent_mobile && <a className="rk-btn ghost xs" href={wa(r.parent_mobile)} target="_blank" rel="noreferrer noopener">💬 WhatsApp</a>}
              {manage && open !== r.learner_id && <button className="rk-btn ghost xs" onClick={() => { setOpen(r.learner_id); setNote(''); setLater(''); }}>✍️ Log call</button>}
            </div>
          </div>))}</div>)}</Async>
    </div>
  );
}
