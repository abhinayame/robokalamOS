import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, Modal, useFetch, useToast } from '../components/ui';
import { KIKO, whenLabel } from './demoStyle';

const TRIGGERS: [string, string, string][] = [
  ['new_enquiry', '🎯 New enquiry', 'Someone enquires (website, WhatsApp, ads)'],
  ['demo_no_show', '🚪 Missed the workshop', 'Marked as no-show'],
  ['demo_attended', '🤖 Came to the workshop', 'Attended, not yet joined a batch'],
  ['manual', '✋ Added by hand', 'You add families yourself'],
];
const TOKENS = ['{parent_name}', '{learner_first_name}', '{learner_name}', '{org_name}', '{booking_link}', '{next_demo}'];
const REASON: Record<string, string> = { booked: '📅 booked', enrolled: '🎒 joined', replied: '💬 replied', closed: '✖ closed', opted_out: '🔕 STOP', no_phone: 'no number', failed: '⚠ failed', manual: 'stopped' };
type St = { day: number; hour: number; template_id: string; variables: string[] };
type Seq = { id?: string; name: string; trigger_type: string; stop_on_reply: boolean; steps: St[] };

/** Drip sequences: a few approved WhatsApp templates on set days after a trigger. Each family stops as soon as they book, join, reply or opt out. */
export default function Sequences() {
  const { can } = useAuth(); const edit = can('comms:manage'); const toast = useToast();
  const list = useFetch(() => api.get('/api/bots/sequences').then((r) => r.data as any[]), []);
  const tpls = useFetch(() => api.get('/api/bots/templates-active').then((r) => r.data as any[]), []);
  const [ed, setEd] = useState<Seq | null>(null); const [open, setOpen] = useState<string | null>(null); const [err, setErr] = useState('');
  const act = async (fn: () => Promise<unknown>, msg: string) => { setErr(''); try { await fn(); toast(msg); list.reload(); } catch (e) { setErr(friendly(e)); } };
  return (
    <div className="rkf-admin">
      <div className="rk-toolbar" style={{ marginBottom: 12 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>💧 Drip sequences</h1>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{edit && <button className="rk-btn primary sm" onClick={() => setEd({ name: '', trigger_type: 'new_enquiry', stop_on_reply: true, steps: [{ day: 0, hour: 10, template_id: '', variables: [] }] })}>+ New sequence</button>}
          <Link className="rk-btn ghost sm" to="/bots/broadcasts">📣 Broadcasts</Link><Link className="rk-btn ghost sm" to="/bots">🤖 Bots</Link></div></div>
      <p className="rk-hint" style={{ marginTop: 0 }}>Only families who trigger a sequence after you switch it on get it. Each family stops getting it as soon as they book a workshop, join a batch, are marked lost, reply STOP, or (if you choose) reply at all.</p>
      {err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
      <Async q={list}>{(rows: any[]) => !rows.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No sequences yet. A good first one: 3 messages over a week to new enquiries who have not booked.</div></div> : (
        <div className="rk-botgrid">{rows.map((s) => <div key={s.id} className={`rk-botcard ${s.active ? 'on' : ''}`}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><b>{s.name}</b><span className={`rk-chip ${s.active ? 'ok' : 'grey'}`}>{s.active ? '● On' : 'Off'}</span></div>
          <span className="rk-hint">{TRIGGERS.find(([k]) => k === s.trigger_type)?.[1]} · {s.steps.length} message{s.steps.length === 1 ? '' : 's'} over {s.steps.at(-1).day} day{s.steps.at(-1).day === 1 ? '' : 's'}</span>
          <div className="rk-chips" style={{ marginTop: 0 }}><span className="rk-chip grey">▶ {s.stats.running} in progress</span><span className="rk-chip grey">📨 {s.stats.sent} sent</span><span className="rk-chip ok">📅 {s.stats.booked} booked</span><span className="rk-chip ok">🎒 {s.stats.enrolled} joined</span>{s.stats.replied > 0 && <span className="rk-chip grey">💬 {s.stats.replied} replied</span>}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto' }}>
            <button className="rk-btn ghost xs" onClick={() => setOpen(s.id)}>👥 Families</button>
            {edit && <><button className="rk-btn ghost xs" onClick={() => setEd({ id: s.id, name: s.name, trigger_type: s.trigger_type, stop_on_reply: s.stop_on_reply, steps: s.steps })}>✏ Edit</button>
              <button className="rk-btn ghost xs" onClick={() => void act(() => api.put(`/api/bots/sequences/${s.id}/active`, { active: !s.active }), s.active ? 'Paused.' : 'Switched on: new families from now on get it.')}>{s.active ? '⏸ Pause' : '▶ Switch on'}</button>
              <button className="rk-btn ghost xs" onClick={() => { if (confirm(`Delete "${s.name}"? Families in it stop getting messages.`)) void act(() => api.del(`/api/bots/sequences/${s.id}`), 'Deleted.'); }}>🗑</button></>}
          </div></div>)}</div>)}</Async>
      {ed && <Editor seq={ed} tpls={tpls.data ?? []} close={() => setEd(null)} done={() => { setEd(null); list.reload(); toast('Saved. Switch it on when ready.'); }} />}
      {open && <Families id={open} edit={edit} close={() => setOpen(null)} />}
    </div>
  );
}

function Editor({ seq, tpls, close, done }: { seq: Seq; tpls: any[]; close: () => void; done: () => void }) {
  const [s, setS] = useState<Seq>(seq); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const setStep = (k: number, p: Partial<St>) => setS({ ...s, steps: s.steps.map((x, j) => (j === k ? { ...x, ...p } : x)) });
  const save = async () => {
    setBusy(true); setErr('');
    try { const body = { name: s.name, trigger_type: s.trigger_type, stop_on_reply: s.stop_on_reply, steps: s.steps }; if (s.id) await api.put(`/api/bots/sequences/${s.id}`, body); else await api.post('/api/bots/sequences', body); done(); }
    catch (e) { setErr(friendly(e)); } finally { setBusy(false); }
  };
  return <Modal title={s.id ? 'Edit sequence' : 'New sequence'} onClose={close} wide footer={<><button className="rk-btn ghost sm" onClick={close}>Cancel</button><button className="rk-btn primary sm" disabled={busy || !s.name.trim() || s.steps.some((x) => !x.template_id)} onClick={() => void save()}>Save</button></>}>
    <div style={{ display: 'grid', gap: 10 }}>
      <input className="rk-input" placeholder="Name, e.g. New enquiry follow-up" value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} />
      <div className="rk-botgrid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))' }}>{TRIGGERS.map(([k, l, d]) => <button key={k} className={`rk-botcard seg ${s.trigger_type === k ? 'on' : ''}`} style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit' }} aria-pressed={s.trigger_type === k} onClick={() => setS({ ...s, trigger_type: k })}><b>{l}</b><span style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>{d}</span></button>)}</div>
      <label className="rk-mini"><input type="checkbox" checked={s.stop_on_reply} onChange={(e) => setS({ ...s, stop_on_reply: e.target.checked })} /> Stop when they reply on WhatsApp (your team takes over in the inbox)</label>
      {!tpls.length && <div className="rk-alert warn">No active WhatsApp templates. Add one under Communication → WhatsApp templates first (Meta must approve it).</div>}
      {s.steps.map((st, k) => { const t = tpls.find((x) => x.id === st.template_id); return <div key={k} className="rk-rule">
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><b>Message {k + 1}</b><span className="rk-mini">on day</span>
          <input className="rk-input rk-sm" style={{ width: 64 }} inputMode="numeric" value={st.day} onChange={(e) => setStep(k, { day: Math.min(90, Number(e.target.value.replace(/\D/g, '')) || 0) })} aria-label="Day" />
          <span className="rk-mini">at</span><select className="rk-input rk-sm" style={{ width: 100 }} value={st.hour} onChange={(e) => setStep(k, { hour: Number(e.target.value) })}>{Array.from({ length: 16 }, (_, i) => i + 6).map((h) => <option key={h} value={h}>{`${h % 12 || 12}:00 ${h < 12 ? 'am' : 'pm'}`}</option>)}</select>
          {s.steps.length > 1 && <button className="rk-x" onClick={() => setS({ ...s, steps: s.steps.filter((_, j) => j !== k) })} aria-label="Remove message">×</button>}</div>
        <select className="rk-input rk-sm" style={{ marginTop: 6 }} value={st.template_id} onChange={(e) => { const nt = tpls.find((x) => x.id === e.target.value); setStep(k, { template_id: e.target.value, variables: (nt?.variable_names ?? []).map((v: string) => (/parent|name/i.test(v) ? '{parent_name}' : '')) }); }}><option value="">Choose an approved template…</option>{tpls.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        {t?.body_preview && <div className="rk-note-item" style={{ background: '#d9fdd3', marginTop: 6 }}>{t.body_preview}</div>}
        {t && t.variable_names.map((v: string, j: number) => <label key={j} className="rk-mini" style={{ display: 'grid', marginTop: 6 }}>{`{{${j + 1}}}`} {v}
          <input className="rk-input rk-sm" value={st.variables[j] ?? ''} onChange={(e) => setStep(k, { variables: t.variable_names.map((_: string, i: number) => (i === j ? e.target.value : st.variables[i] ?? '')) })} />
          <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{TOKENS.map((tk) => <button key={tk} type="button" className="rk-chip grey" onClick={() => setStep(k, { variables: t.variable_names.map((_: string, i: number) => (i === j ? `${st.variables[i] ?? ''}${tk}` : st.variables[i] ?? '')) })}>{tk}</button>)}</span></label>)}
      </div>; })}
      {s.steps.length < 10 && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => setS({ ...s, steps: [...s.steps, { day: (s.steps.at(-1)?.day ?? 0) + 2, hour: 10, template_id: '', variables: [] }] })}>+ Message</button>}
      <p className="rk-hint">Day 0 is the day they trigger it. Times are in your school's time zone; if the time has passed on day 0 it goes straight away.</p>
      {err && <div className="rk-alert bad">{err}</div>}
    </div>
  </Modal>;
}

function Families({ id, edit, close }: { id: string; edit: boolean; close: () => void }) {
  const q = useFetch(() => api.get(`/api/bots/sequences/${id}`).then((r) => r.data), [id]);
  return <Modal title={q.data ? `👥 ${q.data.name}` : 'Families'} onClose={close} wide>
    <Async q={q}>{(d: any) => !d.runs.length ? <div className="rk-empty"><img src={KIKO} alt="" />No families yet.</div> : (
      <div style={{ overflowX: 'auto' }}><table className="rk-table"><thead><tr><th>Child</th><th>Sent</th><th>Status</th><th>Next message</th><th /></tr></thead>
        <tbody>{d.runs.map((r: any) => <tr key={r.id}><td><Link to={`/learners/${r.learner_id}`}>{r.learner}</Link><div className="rk-hint">started {whenLabel(r.started_at)}</div></td><td>{r.sent} / {d.steps.length}</td>
          <td><span className={`rk-chip ${r.status === 'active' ? 'grey' : r.stop_reason === 'booked' || r.stop_reason === 'enrolled' ? 'ok' : r.status === 'done' ? 'ok' : 'warn'}`}>{r.status === 'active' ? 'in progress' : r.status === 'done' ? '✓ all sent' : REASON[r.stop_reason] ?? r.stop_reason}</span></td>
          <td>{r.next_at ? new Date(r.next_at).toLocaleString() : '–'}</td>
          <td>{edit && r.status === 'active' && <button className="rk-btn ghost xs" onClick={() => void api.post(`/api/bots/sequences/${id}/runs/${r.id}/stop`).then(q.reload)}>Stop</button>}</td></tr>)}</tbody></table></div>)}</Async>
  </Modal>;
}
