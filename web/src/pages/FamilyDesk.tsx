import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, Tabs, useDebounced, useFetch, useToast } from '../components/ui';
import { KIKO, whenLabel } from './demoStyle';

type Tab = 'leave' | 'makeup' | 'links' | 'showcase' | 'birthdays' | 'challenges' | 'admissions' | 'settings';
const LEAVE: Record<string, [string, string]> = { pending: ['warn', '⏳ Waiting'], approved: ['ok', '✅ Approved'], declined: ['bad', '✖ Declined'], withdrawn: ['grey', '↩ Withdrawn'] };
const MK: Record<string, [string, string]> = { booked: ['warn', '📅 Booked'], attended: ['ok', '✅ Came'], missed: ['bad', '❌ Did not come'], cancelled: ['grey', 'Cancelled'] };
const day = (v: string) => new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

/** Phase 35: leave requests, make-up classes, family page links, the showcase and their settings. */
export default function FamilyDesk() {
  const [sp, setSp] = useSearchParams(); const tab = (sp.get('tab') as Tab) || 'leave';
  const { can } = useAuth();
  const tabs: { id: Tab; label: string }[] = [{ id: 'leave', label: '🗓️ Leave requests' }, { id: 'makeup', label: '🔁 Make-up classes' }, { id: 'links', label: '🏠 Family page links' },
    ...(can('portfolio:review') ? [{ id: 'showcase' as Tab, label: '🌟 Showcase' }] : []), { id: 'birthdays', label: '🎂 Birthdays' },
    ...(can('classroom:manage') ? [{ id: 'challenges' as Tab, label: '🛠️ Challenges' }] : []), ...(can('crm:read') || can('org:manage') ? [{ id: 'admissions' as Tab, label: '📝 Admissions' }] : []), { id: 'settings', label: '⚙ Settings' }];
  return <div className="rkf-admin">
    <div className="rk-toolbar" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>👨‍👩‍👧 Family desk</h1></div>
    <p className="rk-hint" style={{ marginTop: 0 }}>Each family has a private family page (a link, no password) with classes, attendance, fees, report cards, leave and make-up classes. Their requests come here.</p>
    <Tabs tabs={tabs} value={tab} onChange={(t) => setSp({ tab: t })} />
    <div style={{ marginTop: 14 }}>
      {tab === 'leave' && <Leaves />}{tab === 'makeup' && <Makeups />}{tab === 'links' && <Links />}{tab === 'showcase' && <Showcase />}{tab === 'birthdays' && <Birthdays />}{tab === 'challenges' && <Challenges />}{tab === 'admissions' && <Admissions />}{tab === 'settings' && <Settings />}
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

const CH_CHANNEL: Record<string, string> = { whatsapp: '💬 WhatsApp', email: '✉️ E-mail', none: 'Not reached' };

/** Phase 48: today's and this week's birthdays, and the birthday wish settings. */
function Birthdays() {
  const { can } = useAuth(); const edit = can('org:manage'); const toast = useToast();
  const q = useFetch(() => api.get('/api/family/birthdays').then((r) => r.data as any), []);
  const st = useFetch(() => api.get('/api/family/settings').then((r) => r.data as any), []);
  const [xp, setXp] = useState<string>(''); const [err, setErr] = useState('');
  useEffect(() => { if (st.data) setXp(String(st.data.birthday_xp ?? 25)); }, [st.data]);
  const save = async (on: boolean) => { setErr(''); try { const c = st.data; await api.put('/api/family/settings', { makeup_enabled: c.makeup_enabled, makeup_per_month: c.makeup_per_month, makeup_window_days: c.makeup_window_days, leave_auto_approve: c.leave_auto_approve, birthday_wishes: on, birthday_xp: Number(xp) || 0 }); toast(on ? 'Birthday wishes are on.' : 'Saved.'); st.reload(); q.reload(); } catch (e) { setErr(friendly(e)); } };
  return <div style={{ display: 'grid', gap: 14 }}>
    <Async q={q}>{(d) => !d.birthdays.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No birthdays in the next 7 days.</div></div> : <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}>
      <table className="rk-table"><thead><tr><th>Child</th><th>Birthday</th><th>Batch</th><th>Wish</th></tr></thead><tbody>{d.birthdays.map((b: any) => <tr key={`${b.learner_id}-${b.date}`}>
        <td><b>{b.in_days === 0 ? '🎂 ' : ''}{b.full_name}</b>{b.turns ? <div className="rk-hint">turns {b.turns}</div> : null}</td>
        <td>{b.in_days === 0 ? <b>Today</b> : b.in_days === 1 ? 'Tomorrow' : day(b.date)}</td><td>{b.batches ?? '—'}</td>
        <td>{b.wished ? <span className={`rk-chip ${b.wished === 'none' ? 'warn' : 'ok'}`}>{b.wished === 'none' ? 'Badge given · family not reached' : `Sent · ${CH_CHANNEL[b.wished]}`}</span> : b.in_days === 0 && d.wishes_on ? <span className="rk-chip">Goes out after 8 am</span> : <span className="rk-hint">—</span>}</td></tr>)}</tbody></table></div>}</Async>
    {st.data && <div className="rk-card" style={{ display: 'grid', gap: 10, maxWidth: 620 }}>
      <b>Birthday wishes</b>
      <p className="rk-hint" style={{ margin: 0 }}>On the child's birthday (after 8 am) the family gets a wish from the child's trainer, in the family's language, on WhatsApp when the chat is open, else by e-mail. The child gets the 🎂 Birthday star badge and the XP below, once a year.</p>
      <label className="rk-field" style={{ maxWidth: 220 }}><span>Birthday XP</span><input className="rk-input" type="number" min={0} max={500} value={xp} disabled={!edit} onChange={(e) => setXp(e.target.value)} /></label>
      {err && <div className="rk-alert bad">{err}</div>}
      {edit && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{st.data.birthday_wishes ? <><button className="rk-btn primary sm" onClick={() => void save(true)}>Save</button><button className="rk-btn ghost sm" onClick={() => void save(false)}>Turn off birthday wishes</button></> : <button className="rk-btn primary sm" onClick={() => void save(true)}>Turn on birthday wishes</button>}</div>}
      {!st.data.birthday_wishes && <p className="rk-hint" style={{ margin: 0 }}>Birthday wishes are off. Children need a date of birth on their profile.</p>}
    </div>}
  </div>;
}

/** Phase 48: build-at-home challenges for a batch, and the photos and videos children send back. */
function Challenges() {
  const toast = useToast(); const [err, setErr] = useState('');
  const q = useFetch(() => api.get('/api/challenges').then((r) => r.data as any), []);
  const [st, setSt] = useState('pending'); const ent = useFetch(() => api.get(`/api/challenges/entries?status=${st}`).then((r) => r.data as any[]), [st]);
  const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const blank = { batch_id: '', title: '', brief: '', xp: '30', due_date: nextWeek };
  const [f, setF] = useState<any>(null);
  const run = async (fn: () => Promise<any>, msg: (r: any) => string) => { setErr(''); try { const r = await fn(); toast(msg(r)); q.reload(); ent.reload(); return true; } catch (e) { setErr(friendly(e)); return false; } };
  const saveDraft = async () => { const b = { batch_id: f.batch_id, title: f.title, brief: f.brief, xp: Number(f.xp) || 0, due_date: f.due_date };
    if (await run(() => (f.id ? api.put(`/api/challenges/${f.id}`, b) : api.post('/api/challenges', b)), () => 'Draft saved.')) setF(null); };
  const send = (c: any) => { if (confirm(`Send "${c.title}" to the families of ${c.batch}?`)) void run(() => api.post(`/api/challenges/${c.id}/send`, {}), (r) => `Sent: ${r.data.whatsapp} on WhatsApp, ${r.data.email} by e-mail${r.data.not_reached ? `, ${r.data.not_reached} not reached (no open WhatsApp chat or e-mail)` : ''}.`); };
  return <div style={{ display: 'grid', gap: 14 }}>
    {err && <div className="rk-alert bad">{err}</div>}
    <div className="rk-toolbar" style={{ justifyContent: 'space-between' }}><b>Challenges</b>{!f && <button className="rk-btn primary sm" onClick={() => setF({ ...blank, batch_id: q.data?.batches?.[0]?.id ?? '' })}>＋ New challenge</button>}</div>
    {f && <div className="rk-card" style={{ display: 'grid', gap: 10, maxWidth: 680 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
        <label className="rk-field"><span>Batch</span><select className="rk-input" value={f.batch_id} disabled={!!f.id} onChange={(e) => setF({ ...f, batch_id: e.target.value })}><option value="">Choose</option>{(q.data?.batches ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label className="rk-field"><span>Do it by</span><input className="rk-input" type="date" value={f.due_date} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></label>
        <label className="rk-field"><span>XP for an approved entry</span><input className="rk-input" type="number" min={0} max={500} value={f.xp} onChange={(e) => setF({ ...f, xp: e.target.value })} /></label></div>
      <label className="rk-field"><span>Title</span><input className="rk-input" value={f.title} maxLength={120} placeholder="Build a paper-cup speaker" onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label className="rk-field"><span>What to build (sent to families as written)</span><textarea className="rk-input" rows={4} maxLength={1000} value={f.brief} onChange={(e) => setF({ ...f, brief: e.target.value })} /></label>
      <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" disabled={!f.batch_id} onClick={() => void saveDraft()}>Save draft</button><button className="rk-btn ghost sm" onClick={() => setF(null)}>Cancel</button></div>
    </div>}
    <Async q={q}>{(d) => !d.challenges.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No challenges yet. Make one for a batch and send it to the families.</div></div> : <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}>
      <table className="rk-table"><thead><tr><th>Challenge</th><th>Batch</th><th>Due</th><th>Families told</th><th>Entries</th><th /></tr></thead><tbody>{d.challenges.map((c: any) => <tr key={c.id}>
        <td><b>{c.title}</b><div className="rk-hint">{c.status === 'draft' ? 'Draft' : c.status === 'closed' ? 'Closed' : 'Sent'} · +{c.xp} XP</div></td><td>{c.batch}</td><td>{day(c.due_date)}</td>
        <td>{c.told} of {c.members}</td><td>{c.entries}{c.waiting ? <span className="rk-chip warn" style={{ marginLeft: 6 }}>{c.waiting} to check</span> : null}{c.approved ? <span className="rk-chip ok" style={{ marginLeft: 6 }}>{c.approved} approved</span> : null}</td>
        <td><div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {c.status === 'draft' && <><button className="rk-btn primary xs" onClick={() => send(c)}>Send</button><button className="rk-btn ghost xs" onClick={() => setF({ ...c, xp: String(c.xp) })}>Edit</button><button className="rk-btn ghost xs" onClick={() => { if (confirm('Delete this draft?')) void run(() => api.del(`/api/challenges/${c.id}`), () => 'Deleted.'); }}>Delete</button></>}
          {c.status === 'sent' && <>{c.told < c.members && <button className="rk-btn ghost xs" title="Families not reached before (for example, their WhatsApp chat was closed)" onClick={() => send(c)}>Send to the rest</button>}<button className="rk-btn ghost xs" onClick={() => void run(() => api.post(`/api/challenges/${c.id}/close`, {}), () => 'Closed.')}>Close</button></>}
        </div></td></tr>)}</tbody></table></div>}</Async>
    <p className="rk-hint" style={{ margin: 0 }}>Families get the challenge on WhatsApp when their chat is open (else by e-mail) and see it on their family page. Children send a photo or a short video back on WhatsApp or from the family page.</p>
    <div className="rk-toolbar" style={{ justifyContent: 'space-between', marginTop: 6 }}><b>Entries</b>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{[['pending', '⏳ To check'], ['approved', '⭐ Approved'], ['returned', '↩ Not yet'], ['all', 'All']].map(([k, l]) => <button key={k} className={`rk-btn ${st === k ? 'primary' : 'ghost'} xs`} onClick={() => setSt(k)}>{l}</button>)}</div></div>
    <Async q={ent}>{(rows) => !rows.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />Nothing here.</div></div>
      : <div className="rk-entries">{rows.map((e) => <Entry key={e.id} e={e} onDone={(r) => { toast(r); ent.reload(); q.reload(); }} onErr={setErr} />)}</div>}</Async>
  </div>;
}

function Entry({ e, onDone, onErr }: { e: any; onDone: (msg: string) => void; onErr: (m: string) => void }) {
  const [src, setSrc] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { let u: string | null = null; api.blobUrl(`/api/challenges/entries/${e.id}/media`).then((x) => { u = x; setSrc(x); }).catch(() => setSrc(null)); return () => { if (u) URL.revokeObjectURL(u); }; }, [e.id, e.updated_at]);
  const decide = async (status: 'approved' | 'returned') => {
    const note = status === 'returned' ? prompt('What should the child try again? (sent to the family)') : null; if (status === 'returned' && note === null) return;
    setBusy(true); onErr('');
    try { const r = await api.post(`/api/challenges/entries/${e.id}/decide`, { status, note: note || null }); onDone(status === 'approved' ? `Approved: ${r.data.xp_awarded} XP to ${e.learner}.` : 'Sent back to the family.'); } catch (x) { onErr(friendly(x)); } finally { setBusy(false); }
  };
  return <div className="rk-card rk-entry">
    {src ? (e.kind === 'video' ? <video src={src} controls preload="metadata" /> : <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={`${e.learner}: ${e.title}`} /></a>) : <div className="rk-entry-ph">Loading…</div>}
    <div><b>{e.learner}</b><div className="rk-hint">{e.title} · {e.batch} · {e.source === 'whatsapp' ? 'on WhatsApp' : 'from the family page'}</div>
      {e.caption && <p style={{ margin: '6px 0' }}>“{e.caption}”</p>}
      {e.status === 'approved' && <span className="rk-chip ok">⭐ Approved · +{e.xp_awarded} XP{e.decided_by ? ` · ${e.decided_by}` : ''}</span>}
      {e.status === 'returned' && <span className="rk-chip warn">↩ Not yet{e.note ? `: ${e.note}` : ''}</span>}
      {e.status === 'pending' && <div style={{ display: 'flex', gap: 6, marginTop: 8 }}><button className="rk-btn primary sm" disabled={busy} onClick={() => void decide('approved')}>⭐ Approve (+{e.xp} XP)</button><button className="rk-btn ghost sm" disabled={busy} onClick={() => void decide('returned')}>Not yet</button></div>}
    </div>
  </div>;
}

const ADM: Record<string, [string, string]> = { new: ['warn', '🆕 New'], admitted: ['ok', '✅ Admitted'], closed: ['grey', 'Closed'] };
const CP: Record<string, string> = { whatsapp: 'Copy sent on WhatsApp', email: 'Copy sent by e-mail', none: 'Copy not sent (family downloaded it)' };

/** Phase 48: online admission forms with the terms the parent accepted, and the terms themselves (each change is a new version). */
function Admissions() {
  const { can } = useAuth(); const admin = can('org:manage'); const manage = can('crm:manage'); const toast = useToast();
  const [st, setSt] = useState('new'); const q = useFetch(() => api.get(`/api/admission-forms?status=${st}`).then((r) => r.data as any), [st]);
  const [terms, setTerms] = useState<string | null>(null); const [err, setErr] = useState('');
  const run = async (fn: () => Promise<any>, msg: (r: any) => string) => { setErr(''); try { const r = await fn(); toast(msg(r)); q.reload(); return true; } catch (e) { setErr(friendly(e)); return false; } };
  return <Async q={q}>{(d) => <div style={{ display: 'grid', gap: 14 }}>
    {err && <div className="rk-alert bad">{err}</div>}
    <div className="rk-card" style={{ display: 'grid', gap: 8 }}>
      <b>Online admission form {d.enabled ? <span className="rk-chip ok">On</span> : <span className="rk-chip grey">Off</span>}</b>
      <p className="rk-hint" style={{ margin: 0 }}>Parents fill it in on a phone, read your terms and sign by typing their name. We keep the server time of acceptance, the exact terms version and its fingerprint, the IP and the browser, and the parent gets a PDF copy: proof if a fee or refund is ever disputed.</p>
      {d.enabled && <div className="rk-toolbar" style={{ gap: 6, flexWrap: 'wrap' }}><code style={{ wordBreak: 'break-all' }}>{d.public_url}</code><button className="rk-btn ghost xs" onClick={() => { void navigator.clipboard?.writeText(d.public_url); toast('Link copied.'); }}>Copy link</button><a className="rk-btn ghost xs" href={d.public_url} target="_blank" rel="noreferrer">Open</a></div>}
      {admin && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="rk-btn ghost sm" onClick={() => setTerms(terms === null ? (d.terms?.body ?? '') : null)}>{d.terms ? `Edit the terms (now version ${d.terms.version})` : 'Write the terms'}</button>
        {d.terms && <button className={`rk-btn ${d.enabled ? 'ghost' : 'primary'} sm`} onClick={() => void run(() => api.put('/api/admission-forms/settings', { enabled: !d.enabled }), (r) => (r.data.enabled ? 'The admission form is on.' : 'The admission form is off.'))}>{d.enabled ? 'Turn off' : 'Turn on the form'}</button>}
      </div>}
      {terms !== null && <div style={{ display: 'grid', gap: 8 }}>
        <textarea className="rk-input" rows={12} value={terms} maxLength={60000} onChange={(e) => setTerms(e.target.value)} placeholder="Fees and when they are due, the refund policy, attendance, photos and videos, safety, …" />
        <p className="rk-hint" style={{ margin: 0 }}>Saving makes a new version. Forms already signed keep the version the parent accepted.</p>
        <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" onClick={() => void run(() => api.post('/api/admission-forms/terms', { body: terms }), (r) => (r.data.unchanged ? 'No change: still version ' + r.data.version + '.' : `Saved as version ${r.data.version}.`)).then((ok) => ok && setTerms(null))}>Save as a new version</button><button className="rk-btn ghost sm" onClick={() => setTerms(null)}>Cancel</button></div>
      </div>}
    </div>
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{['new', 'admitted', 'closed', 'all'].map((s) => <button key={s} className={`rk-btn ${st === s ? 'primary' : 'ghost'} xs`} onClick={() => setSt(s)}>{s === 'all' ? 'All' : ADM[s]![1]}</button>)}</div>
    {!d.forms.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No forms here.</div></div> : <div className="rk-card" style={{ padding: 0, overflowX: 'auto' }}>
      <table className="rk-table"><thead><tr><th>Form</th><th>Child</th><th>Parent</th><th>Accepted</th><th>Status</th><th /></tr></thead><tbody>{d.forms.map((f: any) => <tr key={f.id}>
        <td><b>{f.form_no}</b><div className="rk-hint">{CP[f.copy_sent] ?? ''}</div></td>
        <td>{f.answers.child_name}<div className="rk-hint">{f.answers.grade != null ? (Number(f.answers.grade) === 0 ? 'KG' : `Grade ${f.answers.grade}`) : ''}{f.answers.course ? ` · ${f.answers.course}` : ''}</div></td>
        <td>{f.answers.parent_name}<div className="rk-hint">{f.answers.mobile}</div></td>
        <td>{whenLabel(f.accepted_at)}<div className="rk-hint">Terms v{f.terms_version} · signed “{f.signed_name}”</div></td>
        <td><span className={`rk-chip ${ADM[f.status]?.[0]}`}>{ADM[f.status]?.[1]}</span>{f.reviewed_by && <div className="rk-hint">{f.reviewed_by}</div>}</td>
        <td><div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}><button className="rk-btn ghost xs" onClick={() => void api.getFile(`/api/admission-forms/${f.id}/pdf`, `${f.form_no}.pdf`, true).catch((e) => setErr(friendly(e)))}>PDF</button>
          {manage && f.status !== 'admitted' && <button className="rk-btn primary xs" onClick={() => void run(() => api.put(`/api/admission-forms/${f.id}`, { status: 'admitted' }), () => 'Marked as admitted.')}>Admitted</button>}
          {manage && f.status === 'new' && <button className="rk-btn ghost xs" onClick={() => void run(() => api.put(`/api/admission-forms/${f.id}`, { status: 'closed' }), () => 'Closed.')}>Close</button>}</div></td></tr>)}</tbody></table></div>}
    <p className="rk-hint" style={{ margin: 0 }}>Each form also opens a lead in Leads (source “Admission form”) and adds the child, so nothing is typed twice. Enrol the child in a batch as usual.</p>
  </div>}</Async>;
}
