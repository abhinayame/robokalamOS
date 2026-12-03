import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, useFetch, useToast } from '../components/ui';
import { KIKO, whenLabel } from './demoStyle';

const GROUPS: [string, string, string][] = [
  ['active_learners', '🎒 Active students', 'Families with a child in a batch now'],
  ['leads', '🎯 Open leads', 'Enquiries not yet enrolled (filter by status below)'],
  ['reengage_enquired', '💤 Enquired, never booked', 'Asked about classes but never booked a workshop'],
  ['reengage_no_show', '🚪 Booked, did not come', 'Booked a workshop and missed it'],
  ['reengage_attended', '🤖 Came to a workshop, did not join', 'Attended but never enrolled'],
  ['reengage_alumni', '🎓 Past students', 'Finished or left a course'],
];
const LEAD_STATUSES = ['new', 'contacted', 'interested', 'follow_up', 'demo_scheduled', 'demo_attended'];
type Seg = { group: string; lead_status: string[]; grade_min: number | null; grade_max: number | null; branch_ids: string[]; course_ids: string[]; label: string };

/** Smarter broadcasts: pick a group, filter it, see the count live, then send an approved template now or later. Results show read, replied and booked. */
export default function Broadcasts() {
  const { can } = useAuth(); const send = can('comms:campaign'); const nav = useNavigate(); const toast = useToast();
  const [seg, setSeg] = useState<Seg>({ group: 'leads', lead_status: [], grade_min: null, grade_max: null, branch_ids: [], course_ids: [], label: '' });
  const [count, setCount] = useState<number | null>(null); const [counting, setCounting] = useState(false);
  const [name, setName] = useState(''); const [tplId, setTplId] = useState(''); const [vars, setVars] = useState<string[]>([]); const [when, setWhen] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const tpls = useFetch(() => api.get('/api/bots/templates-active').then((r) => r.data as any[]), []);
  const branches = useFetch(() => api.get('/api/branches').then((r) => r.data as any[]), []);
  const courses = useFetch(() => api.get('/api/courses').then((r) => r.data as any[]), []);
  const list = useFetch(() => api.get('/api/bots/broadcasts').then((r) => r.data as any[]), []);
  const body = () => ({ ...seg, label: seg.label.trim() || null, lead_status: seg.group === 'leads' ? seg.lead_status : [] });
  useEffect(() => {
    setCounting(true); const t = setTimeout(() => { api.post('/api/bots/segments/count', body()).then((r) => setCount(r.data.learners), () => setCount(null)).finally(() => setCounting(false)); }, 350);
    return () => clearTimeout(t);
  }, [JSON.stringify(seg)]); // eslint-disable-line react-hooks/exhaustive-deps
  const tpl = (tpls.data ?? []).find((x) => x.id === tplId);
  useEffect(() => { setVars(tpl ? tpl.variable_names.map(() => '') : []); }, [tplId]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (k: 'lead_status' | 'branch_ids' | 'course_ids', v: string) => setSeg((s) => ({ ...s, [k]: s[k].includes(v) ? s[k].filter((x) => x !== v) : [...s[k], v] }));
  const create = async () => {
    setBusy(true); setErr('');
    try {
      const r = (await api.post('/api/bots/broadcasts', { name: name.trim() || `${GROUPS.find(([k]) => k === seg.group)?.[1].slice(2) ?? 'Broadcast'} · ${new Date().toLocaleDateString()}`, template_id: tplId, variables: vars, scheduled_at: when ? new Date(when).toISOString() : null, segment: body() })).data;
      toast(`Draft ready for ${r.learners} families. Check the preview and confirm.`); nav(`/communication/campaigns/${r.campaign_id}`);
    } catch (e) { setErr(friendly(e)); } finally { setBusy(false); }
  };
  const resend = async (id: string) => {
    setErr('');
    try { const r = (await api.post(`/api/bots/broadcasts/${id}/resend-unread`)).data; toast(`Draft for ${r.learners} families who did not read it.`); nav(`/communication/campaigns/${r.campaign_id}`); }
    catch (e) { setErr(friendly(e)); }
  };
  const pct = (n: number, of: number) => (of ? `${Math.round((n * 100) / of)}%` : '–');
  return (
    <div className="rkf-admin">
      <div className="rk-toolbar" style={{ marginBottom: 12 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>📣 Broadcasts</h1>
        <div style={{ display: 'flex', gap: 6 }}><Link className="rk-btn ghost sm" to="/bots/inbox">💬 Inbox</Link><Link className="rk-btn ghost sm" to="/bots">🤖 Bots</Link></div></div>
      {err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
      {send && <section className="rk-card" style={{ marginBottom: 16 }}>
        <h2 style={{ margin: '0 0 8px' }}>1. Who gets it?</h2>
        <div className="rk-botgrid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}>{GROUPS.map(([k, l, d]) => <button key={k} className={`rk-botcard seg ${seg.group === k ? 'on' : ''}`} style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit' }} onClick={() => setSeg({ ...seg, group: k })} aria-pressed={seg.group === k}>
          <b>{l}</b><span style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>{d}</span></button>)}</div>
        <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
          {seg.group === 'leads' && <div><span className="rk-mini">Lead status (none = all open):</span><div className="rk-chips">{LEAD_STATUSES.map((x) => <button key={x} className={`rk-chip ${seg.lead_status.includes(x) ? 'ok' : 'grey'}`} onClick={() => toggle('lead_status', x)}>{x.replace(/_/g, ' ')}</button>)}</div></div>}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><span className="rk-mini">Grade</span>
            <select className="rk-input rk-sm" style={{ width: 90 }} value={seg.grade_min ?? ''} onChange={(e) => setSeg({ ...seg, grade_min: Number(e.target.value) || null })}><option value="">any</option>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select>
            <span className="rk-mini">to</span>
            <select className="rk-input rk-sm" style={{ width: 90 }} value={seg.grade_max ?? ''} onChange={(e) => setSeg({ ...seg, grade_max: Number(e.target.value) || null })}><option value="">any</option>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select>
            <span className="rk-mini" style={{ marginLeft: 12 }}>Inbox label</span><input className="rk-input rk-sm" style={{ width: 150 }} placeholder="e.g. Hot" value={seg.label} onChange={(e) => setSeg({ ...seg, label: e.target.value })} /></div>
          {!!branches.data?.length && branches.data.length > 1 && <div><span className="rk-mini">Branches (none = all):</span><div className="rk-chips">{branches.data.map((b: any) => <button key={b.id} className={`rk-chip ${seg.branch_ids.includes(b.id) ? 'ok' : 'grey'}`} onClick={() => toggle('branch_ids', b.id)}>{b.name}</button>)}</div></div>}
          {seg.group === 'active_learners' && !!courses.data?.length && <div><span className="rk-mini">Courses (none = all):</span><div className="rk-chips">{courses.data.map((c: any) => <button key={c.id} className={`rk-chip ${seg.course_ids.includes(c.id) ? 'ok' : 'grey'}`} onClick={() => toggle('course_ids', c.id)}>{c.name}</button>)}</div></div>}
          <div className="rk-alert" style={{ background: 'var(--rk-mint-soft)', color: 'var(--rk-leaf)' }}>👥 {counting ? 'Counting…' : count === null ? '–' : <><b>{count}</b> famil{count === 1 ? 'y' : 'ies'} match. People who replied STOP are skipped when it sends.</>}</div>
        </div>
        <h2 style={{ margin: '16px 0 8px' }}>2. What do they get?</h2>
        {tpls.data && !tpls.data.length ? <div className="rk-alert warn">No active WhatsApp templates. Add one under Communication → WhatsApp templates and get it approved by Meta first.</div> : <>
          <select className="rk-input" value={tplId} onChange={(e) => setTplId(e.target.value)}><option value="">Choose an approved template…</option>{(tpls.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          {tpl && <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>{tpl.body_preview && <div className="rk-note-item" style={{ background: '#d9fdd3' }}>{tpl.body_preview}</div>}
            {tpl.variable_names.map((v: string, k: number) => <label key={k} className="rk-mini" style={{ display: 'grid' }}>{`{{${k + 1}}}`} {v}<input className="rk-input rk-sm" value={vars[k] ?? ''} placeholder={/name/i.test(v) ? '{parent_name}' : ''} onChange={(e) => setVars(vars.map((x, j) => (j === k ? e.target.value : x)))} />
              <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{['{parent_name}', '{learner_first_name}', '{org_name}'].map((t) => <button key={t} type="button" className="rk-chip grey" onClick={() => setVars(vars.map((x, j) => (j === k ? `${x}${t}` : x)))}>{t}</button>)}</span></label>)}
            <p className="rk-hint">Tokens like {'{parent_name}'} are filled in for each family.</p></div>}</>}
        <h2 style={{ margin: '16px 0 8px' }}>3. When?</h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="rk-input rk-sm" style={{ width: 230 }} type="datetime-local" value={when} min={new Date(Date.now() + 5 * 60_000).toISOString().slice(0, 16)} onChange={(e) => setWhen(e.target.value)} aria-label="Send at" />
          <span className="rk-hint">{when ? `Sends at ${new Date(when).toLocaleString()}` : 'Leave empty to send as soon as you confirm.'}</span></div>
        <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="rk-input rk-sm" style={{ maxWidth: 300 }} placeholder="Broadcast name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="rk-btn primary sm" disabled={busy || !tpl || !count || vars.some((v) => !v.trim())} onClick={() => void create()}>Review and confirm →</button>
          <span className="rk-hint">Opens the campaign preview; nothing is sent until you confirm there.</span></div>
      </section>}
      <h2 className="rk-display" style={{ margin: '6px 0 10px' }}>Results</h2>
      <Async q={list}>{(rows: any[]) => !rows.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No broadcasts yet.</div></div> : (
        <div className="rk-card" style={{ overflowX: 'auto' }}><table className="rk-table"><thead><tr><th>Broadcast</th><th>Status</th><th>Sent</th><th>Read</th><th>Replied (3 days)</th><th>Booked (7 days)</th><th /></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}>
            <td><Link to={`/communication/campaigns/${r.id}`}><b>{r.name}</b></Link><div className="rk-hint">{r.template} · {r.started_at ? whenLabel(r.started_at) : r.scheduled_at ? `⏰ ${new Date(r.scheduled_at).toLocaleString()}` : 'draft'}</div></td>
            <td><span className={`rk-chip ${r.status === 'completed' ? 'ok' : r.status === 'failed' ? 'bad' : 'grey'}`}>{r.status}</span></td>
            <td>{r.sent}</td><td>{r.read} <span className="rk-hint">{pct(r.read, r.sent)}</span></td><td>{r.replied} <span className="rk-hint">{pct(r.replied, r.sent)}</span></td><td>{r.booked}</td>
            <td>{send && r.started_at && r.sent > r.read && <button className="rk-btn ghost xs" onClick={() => void resend(r.id)}>↻ Resend to {r.sent - r.read} unread</button>}</td>
          </tr>)}</tbody></table></div>)}</Async>
    </div>
  );
}
