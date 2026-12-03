import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, Tabs, useDebounced, useFetch, useToast } from '../components/ui';
import { KIKO, whenLabel } from './demoStyle';

type Tab = 'leave' | 'makeup' | 'links' | 'showcase' | 'settings';
const LEAVE: Record<string, [string, string]> = { pending: ['warn', '⏳ Waiting'], approved: ['ok', '✅ Approved'], declined: ['bad', '✖ Declined'], withdrawn: ['grey', '↩ Withdrawn'] };
const MK: Record<string, [string, string]> = { booked: ['warn', '📅 Booked'], attended: ['ok', '✅ Came'], missed: ['bad', '❌ Did not come'], cancelled: ['grey', 'Cancelled'] };
const day = (v: string) => new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

/** Phase 35: leave requests, make-up classes, family page links, the showcase and their settings. */
export default function FamilyDesk() {
  const [sp, setSp] = useSearchParams(); const tab = (sp.get('tab') as Tab) || 'leave';
  const { can } = useAuth();
  const tabs: { id: Tab; label: string }[] = [{ id: 'leave', label: '🗓️ Leave requests' }, { id: 'makeup', label: '🔁 Make-up classes' }, { id: 'links', label: '🏠 Family page links' },
    ...(can('portfolio:review') ? [{ id: 'showcase' as Tab, label: '🌟 Showcase' }] : []), { id: 'settings', label: '⚙ Settings' }];
  return <div className="rkf-admin">
    <div className="rk-toolbar" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>👨‍👩‍👧 Family desk</h1></div>
    <p className="rk-hint" style={{ marginTop: 0 }}>Each family has a private family page (a link, no password) with classes, attendance, fees, report cards, leave and make-up classes. Their requests come here.</p>
    <Tabs tabs={tabs} value={tab} onChange={(t) => setSp({ tab: t })} />
    <div style={{ marginTop: 14 }}>
      {tab === 'leave' && <Leaves />}{tab === 'makeup' && <Makeups />}{tab === 'links' && <Links />}{tab === 'showcase' && <Showcase />}{tab === 'settings' && <Settings />}
    </div>
  </div>;
}

function Leaves() {
  const { can } = useAuth(); const edit = can('attendance:manage'); const toast = useToast();
  const [st, setSt] = useState('pending'); const q = useFetch(() => api.get(`/api/family/leaves?status=${st}`).then((r) => r.data as any[]), [st]); const [err, setErr] = useState('');
  const decide = async (id: string, status: string) => { setErr(''); const note = status === 'declined' ? prompt('Reason for the family (optional)') ?? '' : ''; try { const r = await api.put(`/api/family/leaves/${id}`, { status, note: note || null }); toast(status === 'approved' ? `Approved. ${r.data.excused} class${r.data.excused === 1 ? '' : 'es'} marked as leave.` : 'Declined.'); q.reload(); } catch (e) { setErr(friendly(e)); } };
  return <>
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>{['pending', 'approved', 'declined', 'all'].map((s) => <button key={s} className={`rk-btn ${st === s ? 'primary' : 'ghost'} xs`} onClick={() => setSt(s)}>{s === 'all' ? 'All' : LEAVE[s]![1]}</button>)}</div>
    {err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
    <Async q={q}>{(rows) => !rows.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No leave requests here.</div></div> : <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}>
      <table className="rk-table"><thead><tr><th>Child</th><th>Dates</th><th>Reason</th><th>Batches</th><th>Status</th><th /></tr></thead><tbody>{rows.map((r) => <tr key={r.id}>
        <td><b>{r.learner}</b><div className="rk-hint">{r.parent}</div></td><td>{day(r.from_date)}{String(r.to_date) !== String(r.from_date) ? ` → ${day(r.to_date)}` : ''}</td><td>{r.reason ?? '—'}</td><td>{r.batches ?? '—'}</td>
        <td><span className={`rk-chip ${LEAVE[r.status]?.[0]}`}>{LEAVE[r.status]?.[1]}</span>{r.decided_by && <div className="rk-hint">{r.decided_by}</div>}</td>
        <td>{edit && r.status === 'pending' && <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}><button className="rk-btn primary xs" onClick={() => void decide(r.id, 'approved')}>Approve</button><button className="rk-btn ghost xs" onClick={() => void decide(r.id, 'declined')}>Decline</button></div>}</td></tr>)}</tbody></table></div>}</Async>
    <p className="rk-hint">Approving marks the child's classes in those dates as "excused" (leave), so they do not count as absent, and they can book make-up classes for them.</p>
  </>;
}

function Makeups() {
  const { can } = useAuth(); const edit = can('attendance:manage'); const toast = useToast(); const q = useFetch(() => api.get('/api/family/makeups').then((r) => r.data as any[]), []); const [err, setErr] = useState('');
  const set = async (id: string, status: string) => { setErr(''); try { await api.put(`/api/family/makeups/${id}`, { status }); toast('Saved.'); q.reload(); } catch (e) { setErr(friendly(e)); } };
  return <>{err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
    <Async q={q}>{(rows) => !rows.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No make-up classes booked. Families book them from their family page for classes they missed.</div></div> : <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}>
      <table className="rk-table"><thead><tr><th>Child</th><th>Make-up class</th><th>For the missed class</th><th>Status</th><th /></tr></thead><tbody>{rows.map((r) => <tr key={r.id}>
        <td><b>{r.learner}</b><div className="rk-hint">{r.booked_via === 'parent' ? 'Booked by the parent' : 'Booked by staff'}</div></td><td>{whenLabel(r.starts_at)}<div className="rk-hint">{r.batch}</div></td>
        <td>{r.missed_at ? <>{whenLabel(r.missed_at)}<div className="rk-hint">{r.missed_batch}</div></> : '—'}</td><td><span className={`rk-chip ${MK[r.status]?.[0]}`}>{MK[r.status]?.[1]}</span></td>
        <td>{edit && r.status === 'booked' && <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}><button className="rk-btn primary xs" onClick={() => void set(r.id, 'attended')}>Came</button><button className="rk-btn ghost xs" onClick={() => void set(r.id, 'missed')}>Did not come</button><button className="rk-btn ghost xs" onClick={() => void set(r.id, 'cancelled')}>Cancel</button></div>}</td></tr>)}</tbody></table></div>}</Async>
    <p className="rk-hint">Tell the trainer of the make-up batch who is visiting. Marking "Came" notes "Made up" on the missed class.</p></>;
}

function Links() {
  const toast = useToast(); const [q, setQ] = useState(''); const dq = useDebounced(q, 300);
  const list = useFetch(() => (dq.trim().length < 2 ? Promise.resolve([]) : api.get(`/api/family/parents?q=${encodeURIComponent(dq.trim())}`).then((r) => r.data as any[])), [dq]);
  const [links, setLinks] = useState<Record<string, any>>({});
  const get = async (id: string) => { const r = (await api.get(`/api/family/parents/${id}/home-link`)).data; setLinks({ ...links, [id]: r }); return r; };
  return <div className="rk-card" style={{ display: 'grid', gap: 10 }}>
    <input className="rk-input" placeholder="Search a parent, child or mobile number" value={q} onChange={(e) => setQ(e.target.value)} />
    <Async q={list}>{(rows) => !rows.length ? <p className="rk-hint" style={{ margin: 0 }}>{dq.trim().length < 2 ? 'Type at least 2 letters.' : 'Nobody found.'}</p> : <div style={{ display: 'grid', gap: 8 }}>{rows.map((p) => <div key={p.id} className="rk-rule" style={{ display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'center' }}>
      <div><b>{p.full_name}</b> <span className="rk-hint">{p.mobile}</span><div className="rk-hint">{p.children ?? 'No children linked'}</div></div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button className="rk-btn ghost xs" onClick={() => void get(p.id).then((r) => navigator.clipboard?.writeText(r.url)).then(() => toast('Link copied (works for 45 days).'))}>🔗 Copy link</button>
        <button className="rk-btn ghost xs" onClick={() => void get(p.id).then((r) => { if (r.whatsapp) window.open(r.whatsapp, '_blank', 'noopener'); else toast('No mobile number.'); })}>💬 Send on WhatsApp</button>
        {links[p.id] && <a className="rk-btn ghost xs" href={links[p.id].url} target="_blank" rel="noreferrer">👀 Open</a>}
      </div></div>)}</div>}</Async>
    <p className="rk-hint" style={{ margin: 0 }}>Families can also get their link any time by sending "home" or "family page" on WhatsApp (Parent help desk bot), and the Monthly report card message includes it.</p>
  </div>;
}

function Showcase() {
  const toast = useToast(); const q = useFetch(() => api.get('/api/family/showcase').then((r) => r.data as any[]), []); const s = useFetch(() => api.get('/api/family/settings').then((r) => r.data as any), []); const [err, setErr] = useState('');
  const set = async (id: string, featured: boolean) => { setErr(''); try { await api.put(`/api/family/showcase/${id}`, { featured }); toast(featured ? 'On the showcase.' : 'Removed.'); q.reload(); } catch (e) { setErr(friendly(e)); } };
  return <>
    <div className="rk-toolbar" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 8 }}><span className="rk-hint">Published portfolio projects. Only children whose parent agreed (on their family page) can be featured. The page shows first names only.</span>
      {s.data && <a className="rk-btn ghost sm" href={s.data.showcase_url} target="_blank" rel="noreferrer">↗ Open the showcase</a>}</div>
    {err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
    <Async q={q}>{(rows) => !rows.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No published projects yet (Portfolio review).</div></div> : <div className="rk-botgrid">{rows.map((p) => <div key={p.id} className={`rk-botcard ${p.featured ? 'on' : ''}`}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><b>{p.title}</b>{p.featured && <span className="rk-chip ok">🌟 Featured</span>}</div>
      <span className="rk-hint">{p.learner}</span>
      <span className={`rk-chip ${p.consent ? 'ok' : 'grey'}`} style={{ alignSelf: 'flex-start' }}>{p.consent ? '✔ Family agreed' : 'No consent yet'}</span>
      <div style={{ marginTop: 'auto' }}><button className="rk-btn ghost xs" disabled={!p.consent && !p.featured} onClick={() => void set(p.id, !p.featured)}>{p.featured ? 'Remove' : '🌟 Feature'}</button></div></div>)}</div>}</Async>
  </>;
}

function Settings() {
  const { can } = useAuth(); const edit = can('org:manage'); const toast = useToast(); const q = useFetch(() => api.get('/api/family/settings').then((r) => r.data as any), []);
  const [f, setF] = useState<any>(null); const [err, setErr] = useState('');
  useEffect(() => { if (q.data) setF(q.data); }, [q.data]);
  const save = async () => { setErr(''); try { await api.put('/api/family/settings', { makeup_enabled: f.makeup_enabled, makeup_per_month: Number(f.makeup_per_month), makeup_window_days: Number(f.makeup_window_days), leave_auto_approve: f.leave_auto_approve }); toast('Saved.'); q.reload(); } catch (e) { setErr(friendly(e)); } };
  if (!f) return <Async q={q}>{() => null}</Async>;
  return <div className="rk-card" style={{ display: 'grid', gap: 12, maxWidth: 620 }}>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}><input type="checkbox" checked={f.makeup_enabled} disabled={!edit} onChange={(e) => setF({ ...f, makeup_enabled: e.target.checked })} /> Families can book make-up classes for missed classes</label>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
      <label className="rk-field"><span>Make-ups per child per month</span><input className="rk-input" type="number" min={0} max={10} value={f.makeup_per_month} disabled={!edit} onChange={(e) => setF({ ...f, makeup_per_month: e.target.value })} /></label>
      <label className="rk-field"><span>Missed classes up to (days ago)</span><input className="rk-input" type="number" min={7} max={90} value={f.makeup_window_days} disabled={!edit} onChange={(e) => setF({ ...f, makeup_window_days: e.target.value })} /></label></div>
    <p className="rk-hint" style={{ margin: 0 }}>Families see open seats in other batches of the same course in the next 3 weeks (batch capacity counts current students and make-ups).</p>
    <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}><input type="checkbox" checked={f.leave_auto_approve} disabled={!edit} onChange={(e) => setF({ ...f, leave_auto_approve: e.target.checked })} /> Approve leave requests automatically</label>
    {err && <div className="rk-alert bad">{err}</div>}
    {edit && <div><button className="rk-btn primary sm" onClick={() => void save()}>Save</button></div>}
  </div>;
}
