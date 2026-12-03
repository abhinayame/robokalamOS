import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, useAction, useFetch } from '../components/ui';
import { KIKO, whenLabel } from './demoStyle';

const tel = (m?: string | null) => (m ? `tel:${m.replace(/[^\d+]/g, '')}` : undefined);
const wa = (m?: string | null) => (m ? `https://wa.me/${m.replace(/\D/g, '').replace(/^(\d{10})$/, '91$1')}` : undefined);
const OUTCOMES: [string, string][] = [['renewing', '🎉 Will continue'], ['thinking', '🤔 Thinking'], ['no_answer', '📵 No answer'], ['leaving', '👋 Leaving']];

/** Keep families: children at risk of leaving, and batches ending soon with no next batch yet. One tap to log the call. */
export default function DemoKeep() {
  const { can } = useAuth(); const manage = can('crm:manage');
  const q = useFetch(() => api.get('/api/demo/retention').then((r) => r.data), []);
  const { busy, run } = useAction(); const [open, setOpen] = useState<string | null>(null); const [note, setNote] = useState('');
  const log = (id: string, outcome: string) => run(async () => { await api.post(`/api/demo/retention/${id}/log`, { outcome, note: note || null }); setOpen(null); setNote(''); q.reload(); }, 'Saved.');
  const card = (r: any, kind: 'risk' | 'renew') => (
    <div className="rk-q" key={`${kind}${r.learner_id}${r.batch}`}>
      <span className="rk-score" style={{ background: kind === 'risk' ? 'linear-gradient(135deg,#ff6b35,#ff5fa2)' : 'linear-gradient(135deg,#6d4aff,#9b5cff)' }} title={kind === 'risk' ? 'Risk' : 'Days left'}>{kind === 'risk' ? r.risk : r.ends_in_days}</span>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Link to={`/learners/${r.learner_id}`} className="rk-display" style={{ fontWeight: 600, fontSize: 18, color: 'var(--rk-ink)' }}>{r.child}</Link>
          <span className="rk-chip grey">{r.batch}</span>
          {kind === 'renew' && r.requested_at && <span className="rk-chip ok">✓ Asked to continue {whenLabel(r.requested_at)}</span>}
        </div>
        <div style={{ color: 'var(--rk-muted)', fontSize: 13.5, marginTop: 2 }}>{r.parent_name ?? 'Parent'} · {r.parent_mobile ?? 'no number'}{r.last_contact ? ` · last call ${whenLabel(r.last_contact)}` : ' · not called yet'}</div>
        <div className="rk-chips">{kind === 'risk' ? r.reasons.map((x: string) => <span key={x} className="rk-chip warn">{x}</span>)
          : <><span className="rk-chip warn">Batch ends in {r.ends_in_days} day{r.ends_in_days === 1 ? '' : 's'}</span><span className="rk-chip ok">Next: {r.next_course ?? 'set the course path'}</span></>}</div>
        <div className="rk-script">💬 {kind === 'risk' ? 'Ask how things are going, mention what you noticed kindly, and offer help: a catch-up class, a fee plan, or a different batch time.' : `Share what ${String(r.child).split(' ')[0]} has achieved, then offer ${r.next_course ?? 'the next course'} and a batch time that suits them. The renewal message has a link to keep the seat.`}</div>
        {manage && open === r.learner_id && <div style={{ marginTop: 10 }}>
          <input className="rk-input" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="rk-outcomes">{OUTCOMES.map(([k, l]) => <button key={k} className={`rk-btn ${k === 'renewing' ? 'primary' : 'ghost'} xs`} disabled={busy} onClick={() => log(r.learner_id, k)}>{l}</button>)}<button className="rk-btn ghost xs" onClick={() => setOpen(null)}>Close</button></div>
        </div>}
      </div>
      <div className="rk-actions" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {r.parent_mobile && <a className="rk-btn primary xs" href={tel(r.parent_mobile)}>📞 Call</a>}
        {r.parent_mobile && <a className="rk-btn ghost xs" href={wa(r.parent_mobile)} target="_blank" rel="noreferrer noopener">💬 WhatsApp</a>}
        {manage && open !== r.learner_id && <button className="rk-btn ghost xs" onClick={() => { setOpen(r.learner_id); setNote(''); }}>✍️ Log call</button>}
      </div>
    </div>);
  return (
    <div className="rkf-admin">
      <section className="rk-hq" style={{ paddingBottom: 22 }}>
        <span className="tag">🔁 Keep families</span>
        <h1><img src={KIKO} alt="" /> Renewals & at-risk</h1>
        <p className="lead">Children who may be about to leave (missed classes, overdue fees, no work handed in), and batches ending soon with no next batch booked. Families also get the renewal message with a link to keep their seat.</p>
        <div className="rk-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><Link className="rk-btn glass sm" to="/demo/calls">📞 Call queue</Link><Link className="rk-btn glass sm" to="/demo">← Workshops & demos</Link></div>
      </section>
      <Async q={q}>{(d: any) => <>
        <h2 className="rk-display" style={{ margin: '6px 0 10px' }}>⚠️ At risk ({d.at_risk.length})</h2>
        {!d.at_risk.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />Nobody looks at risk right now. 🎉</div></div> : d.at_risk.map((r: any) => card(r, 'risk'))}
        <h2 className="rk-display" style={{ margin: '22px 0 10px' }}>🔁 Ending in the next {d.days_before_end} days ({d.renewals.length})</h2>
        {!d.renewals.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No batches end soon without a next batch.</div></div> : d.renewals.map((r: any) => card(r, 'renew'))}
      </>}</Async>
    </div>
  );
}
