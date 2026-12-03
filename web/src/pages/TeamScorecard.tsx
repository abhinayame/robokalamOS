import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, useFetch, useToast } from '../components/ui';
import { KIKO } from './demoStyle';

/** How fast the team answers parents: a reply target with alerts, and a scorecard per counsellor. */
export default function TeamScorecard() {
  const { can } = useAuth(); const edit = can('comms:manage'); const toast = useToast();
  const [days, setDays] = useState(30);
  const q = useFetch(() => api.get(`/api/bots/scorecard?days=${days}`).then((r) => r.data), [days]);
  const sla = useFetch(() => api.get('/api/bots/sla').then((r) => r.data as { minutes: number; ai_intent: boolean; ai_available: boolean }), []);
  const [mins, setMins] = useState('15'); const [intent, setIntent] = useState(false); const [err, setErr] = useState('');
  useEffect(() => { if (sla.data) { setMins(String(sla.data.minutes)); setIntent(sla.data.ai_intent); } }, [sla.data]);
  const save = async () => {
    setErr('');
    try { await api.put('/api/bots/sla', { minutes: Math.min(1440, Math.max(0, Number(mins) || 0)), ai_intent: intent }); toast('Saved.'); sla.reload(); q.reload(); }
    catch (e) { setErr(friendly(e)); }
  };
  const fmt = (m: number | null) => (m === null ? '–' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`);
  return (
    <div className="rkf-admin">
      <div className="rk-toolbar" style={{ marginBottom: 12 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>⏱ Team scorecard</h1>
        <div style={{ display: 'flex', gap: 6 }}><Link className="rk-btn ghost sm" to="/bots/inbox">💬 Inbox</Link><Link className="rk-btn ghost sm" to="/bots">🤖 Bots</Link></div></div>
      <section className="rk-card" style={{ marginBottom: 16 }}>
        <h2 style={{ margin: '0 0 6px' }}>Reply target</h2>
        <p className="rk-hint" style={{ marginTop: 0 }}>When a parent has waited longer than this (inside office hours), the person who owns the chat gets an alert. Nobody owns it? All counsellors get it. 0 switches alerts off.</p>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input className="rk-input rk-sm" style={{ width: 90 }} inputMode="numeric" value={mins} disabled={!edit} onChange={(e) => setMins(e.target.value.replace(/\D/g, ''))} aria-label="Minutes" /><span className="rk-mini">minutes</span>
          <label className="rk-mini" style={{ marginLeft: 12 }}><input type="checkbox" checked={intent} disabled={!edit || !sla.data?.ai_available} onChange={(e) => setIntent(e.target.checked)} /> 🤖 Tag what each new chat is about (AI){!sla.data?.ai_available && ' – needs the AI key'}</label>
          {edit && <button className="rk-btn primary sm" onClick={() => void save()}>Save</button>}</div>
        {err && <div className="rk-alert bad" style={{ marginTop: 8 }}>{err}</div>}
      </section>
      <div className="rk-toolbar" style={{ marginBottom: 8 }}><h2 className="rk-display" style={{ margin: 0 }}>Scorecard</h2>
        <div className="rk-filters">{[7, 30, 90].map((d) => <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>{d} days</button>)}</div></div>
      <Async q={q}>{(d: any) => <>
        <div className="rk-kpis" style={{ marginBottom: 12 }}>
          <div className="rk-kpi"><span>Median first reply</span><b>{fmt(d.overall.median_first_response_min)}</b></div>
          <div className="rk-kpi"><span>Within {d.sla_minutes} min</span><b>{d.overall.within_target_pct === null ? '–' : `${d.overall.within_target_pct}%`}</b></div>
          <div className="rk-kpi"><span>Late alerts, nobody assigned</span><b>{d.overall.unassigned_late_alerts}</b></div></div>
        {!d.team.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No counsellors yet.</div></div> : (
          <div className="rk-card" style={{ overflowX: 'auto' }}><table className="rk-table"><thead><tr><th>Team member</th><th>Chats assigned</th><th>Chats answered</th><th>Replies</th><th>Median first reply</th><th>Within target</th><th>Late alerts</th><th>Joined a batch</th></tr></thead>
            <tbody>{d.team.map((u: any) => <tr key={u.user_id}><td><b>{u.name}</b></td><td>{u.chats_assigned}</td><td>{u.chats_replied}</td><td>{u.replies}</td>
              <td>{fmt(u.median_first_response_min)}</td><td>{u.within_target_pct === null ? '–' : <span className={`rk-chip ${u.within_target_pct >= 80 ? 'ok' : u.within_target_pct >= 50 ? 'warn' : 'bad'}`}>{u.within_target_pct}%</span>}</td>
              <td>{u.late_alerts}</td><td>{u.converted}</td></tr>)}</tbody></table>
            <p className="rk-hint">First reply: from the parent's first unanswered message to the next reply by a person (bot replies reset the clock). "Joined a batch": leads converted from chats the person owns.</p></div>)}
      </>}</Async>
    </div>
  );
}
