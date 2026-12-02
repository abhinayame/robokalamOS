import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, useFetch, useToast } from '../components/ui';
import { KIKO, whenLabel } from './demoStyle';

const INTERESTS: [string, string][] = [['robotics', '🤖 Robots'], ['coding', '💻 Coding'], ['ai', '🧠 AI'], ['electronics', '🔌 Circuits'], ['design', '🎨 Design']];

/** Workshop-day mode for the trainer's phone: attendance, interests, a note and the robot photo, child by child. */
export default function DemoRun() {
  const { slotId = '' } = useParams(); const { can } = useAuth(); const toast = useToast();
  const q = useFetch(() => api.get(`/api/demo/host/slots/${slotId}/roster`).then((r) => r.data), [slotId]);
  const [edit, setEdit] = useState<Record<string, { interests: string[]; note: string; course: string }>>({});
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const go = async (id: string, fn: () => Promise<unknown>, ok?: string) => { setBusy(id); setErr(''); try { await fn(); if (ok) toast(ok); q.reload(); } catch (e) { setErr(friendly(e)); } finally { setBusy(''); } };
  const d: any = q.data; const manage = !!d?.can_manage;
  if (!can('crm:read') && !can('demo:host')) return <div className="rkf-admin"><div className="rk-card"><div className="rk-alert bad">Your role does not include demo sessions.</div></div></div>;
  const kids: any[] = d?.children ?? [];
  const done = kids.filter((k) => k.status === 'attended').length;
  return (
    <div className="rkf-admin rk-run">
      <section className="rk-hq" style={{ padding: 20 }}>
        <span className="tag">🎬 Workshop-day mode</span>
        <h1 style={{ fontSize: 26 }}><img src={KIKO} alt="" style={{ width: 44 }} /> {d?.slot.title ?? 'Session'}</h1>
        {d && <p className="lead">{whenLabel(d.slot.starts_at)} · {d.slot.online ? 'Online' : d.slot.location || 'At the centre'} · {done} of {kids.length} marked present</p>}
        <div className="rk-actions" style={{ display: 'flex', gap: 8, marginTop: 12 }}><Link className="rk-btn glass sm" to={can('crm:read') ? '/demo' : '/demo/my'}>← Back</Link></div>
      </section>
      {err && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
      <Async q={q}>{() => !kids.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />Nobody is booked on this session.</div></div> : (
        <div>{kids.map((k) => {
          const e = edit[k.id] ?? { interests: k.interests, note: k.trainer_note ?? '', course: d.slot.course_id ?? '' };
          const set = (v: Partial<typeof e>) => setEdit({ ...edit, [k.id]: { ...e, ...v } });
          const present = k.status === 'attended'; const absent = k.status === 'no_show';
          return (
            <div key={k.id} className={`rk-kid ${present ? 'done' : ''}`}>
              <div className="top"><div><div className="name">{k.full_name}</div><div style={{ color: 'var(--rk-muted)', fontSize: 13 }}>{k.grade ? `Grade ${k.grade} · ` : ''}{k.parent_name ?? ''}{k.parent_mobile ? ` · ${k.parent_mobile}` : ''}</div></div>
                {present && <span className="rk-chip ok">✓ Present</span>}{absent && <span className="rk-chip warn">Absent</span>}{!present && !absent && k.confirmed && <span className="rk-chip ok">👍 Confirmed coming</span>}</div>
              {manage && <div className="rk-big">
                <button className={present ? 'on yes' : ''} disabled={!!busy || present} onClick={() => void go(k.id, () => api.post(`/api/demo/host/bookings/${k.id}/status`, { status: 'attended' }))}>✓ Present</button>
                <button className={absent ? 'on no' : ''} disabled={!!busy || absent || present} onClick={() => void go(k.id, () => api.post(`/api/demo/host/bookings/${k.id}/status`, { status: 'no_show' }))}>✕ Absent</button>
              </div>}
              {manage && present && <div style={{ marginTop: 12 }}>
                <div className="rk-chips" style={{ marginTop: 0 }}>{INTERESTS.map(([v, l]) => <label key={v} className="rk-chk"><input type="checkbox" checked={e.interests.includes(v)} onChange={(x) => set({ interests: x.target.checked ? [...e.interests, v] : e.interests.filter((i) => i !== v) })} />{l}</label>)}</div>
                <textarea className="rk-input" style={{ height: 'auto', minHeight: 64, borderRadius: 16, padding: '10px 14px', marginTop: 8 }} placeholder="One line for the parent: what did they build or enjoy?" maxLength={500} value={e.note} onChange={(x) => set({ note: x.target.value })} />
                <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <select className="rk-input" style={{ flex: 1, minWidth: 160 }} value={e.course} onChange={(x) => set({ course: x.target.value })} aria-label="Recommended course"><option value="">Course: counsellor decides</option>{d.courses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  <label className="rk-btn ghost sm" style={{ cursor: 'pointer' }}>{k.has_photo ? '📷 Retake' : '📷 Robot photo'}<input type="file" accept="image/*" capture="environment" hidden onChange={(x) => { const file = x.target.files?.[0]; x.target.value = ''; if (file) void go(k.id, () => api.upload2(`/api/demo/host/bookings/${k.id}/photo?name=${encodeURIComponent(file.name || 'robot.jpg')}`, file), 'Photo saved.'); }} /></label>
                  <button className="rk-btn primary sm" disabled={busy === k.id} onClick={() => void go(k.id, () => api.put(`/api/demo/host/bookings/${k.id}/plan`, { interests: e.interests, note: e.note || null, recommended_course_id: e.course || null }), 'Saved: the parent sees it now.')}>Save</button>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--rk-muted)', marginTop: 6 }}>{k.has_photo ? '✓ photo' : 'no photo yet'} · {k.has_certificate ? '✓ certificate' : 'no certificate'} · photos of the robot only, no faces</div>
              </div>}
            </div>);
        })}</div>)}</Async>
    </div>
  );
}
