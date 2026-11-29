import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { Async, Modal, useAction, useFetch, useToast } from '../components/ui';
import { KIKO, rupee, whenLabel } from './demoStyle';

const INTEREST_LABEL: Record<string, string> = { robotics: '🤖 Robotics', coding: '💻 Coding', ai: '🧠 AI', electronics: '🔌 Electronics', design: '🎨 Design' };

/** After the workshop: the trainer's notes, recommended course, robot photo and certificate for one child. */
export function PlanModal({ booking, onClose, onDone }: { booking: { id: string; full_name: string }; onClose: () => void; onDone: () => void }) {
  const q = useFetch(() => api.get(`/api/demo/bookings/${booking.id}/plan`).then((r) => r.data), [booking.id]);
  const toast = useToast(); const { busy, run } = useAction();
  type PlanForm = { interests: string[]; note: string; course: string };
  const [f, setF] = useState<PlanForm | null>(null);
  const [v, setV] = useState(0); const [err, setErr] = useState('');
  const d: any = q.data; const form: PlanForm | null = f ?? (d ? { interests: d.interests as string[], note: d.note ?? '', course: d.recommended_course_id ?? '' } : null);
  const upload = (file: File) => run(async () => {
    setErr('');
    try { await api.upload2(`/api/demo/bookings/${booking.id}/photo?name=${encodeURIComponent(file.name)}`, file); setV(v + 1); q.reload(); toast('Photo saved.'); }
    catch (e) { setErr(friendly(e)); throw e; }
  });
  return (
    <Modal wide title={`After the workshop: ${booking.full_name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button><button className="btn primary" disabled={busy || !form} onClick={() => run(async () => { await api.put(`/api/demo/bookings/${booking.id}/plan`, { interests: form!.interests, note: form!.note || null, recommended_course_id: form!.course || null }); onDone(); onClose(); }, 'Plan saved. The family sees it on their booking page.')}>Save plan</button></>}>
      <div className="rkf-admin">
        <Async q={q}>{() => form && <div className="stack">
          <div><b>What did {booking.full_name.split(' ')[0]} enjoy?</b>
            <div className="rk-chips" style={{ marginTop: 8 }}>{d.interest_options.map((k: string) => <label key={k} className="rk-chk"><input type="checkbox" checked={form.interests.includes(k)} onChange={(e) => setF({ ...form, interests: e.target.checked ? [...form.interests, k] : form.interests.filter((x) => x !== k) })} />{INTEREST_LABEL[k] ?? k}</label>)}</div></div>
          <label><b>Trainer's note for the parent</b><textarea className="rk-input" style={{ height: 'auto', minHeight: 80, borderRadius: 18, padding: '10px 16px', marginTop: 6 }} maxLength={500} value={form.note} onChange={(e) => setF({ ...form, note: e.target.value })} placeholder="e.g. Built the line-follower fastest and asked great questions about sensors." /></label>
          <label><b>Recommended course</b><select className="rk-input" style={{ marginTop: 6 }} value={form.course} onChange={(e) => setF({ ...form, course: e.target.value })}><option value="">Let the counsellor decide</option>{d.courses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 14 }}>
            <div><b>Robot photo</b><p className="muted small" style={{ margin: '2px 0 8px' }}>The robot only: no faces. Shown on the family's page only if they switch it on.</p>
              {d.has_photo && <img className="rk-photo-prev" src={`${d.photo_url}?v=${v}`} alt="Robot" />}
              <label className="rk-btn ghost sm" style={{ marginTop: 8, cursor: 'pointer' }}>{d.has_photo ? 'Replace photo' : '📷 Add photo'}<input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { const file = e.target.files?.[0]; if (file) void upload(file); e.target.value = ''; }} /></label>
              {d.has_photo && <button className="rk-btn ghost sm" style={{ marginLeft: 6 }} disabled={busy} onClick={() => run(async () => { await api.del(`/api/demo/bookings/${booking.id}/photo`); q.reload(); }, 'Photo removed.')}>Remove</button>}
              {err && <div className="rk-alert bad" style={{ marginTop: 8 }}>{err}</div>}</div>
            <div><b>Certificate & share page</b>
              <p className="muted small" style={{ margin: '2px 0 8px' }}>{d.has_certificate ? '✓ Certificate issued.' : 'No certificate yet.'} {d.share_enabled ? '✓ The family switched their page on.' : 'The family has not switched their page on.'}</p>
              {!d.has_certificate && <button className="rk-btn ghost sm" disabled={busy} onClick={() => run(async () => { await api.post(`/api/demo/bookings/${booking.id}/certificate`); q.reload(); }, 'Certificate issued.')}>Issue certificate</button>}
              {d.share_enabled && <a className="rk-btn ghost sm" style={{ marginLeft: 6 }} href={d.share_url} target="_blank" rel="noreferrer noopener">Open their page ↗</a>}</div>
          </div>
        </div>}</Async>
      </div>
    </Modal>
  );
}

export function WaitlistTab({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/waitlist').then((r) => r.data as any[]), []);
  const { busy, run } = useAction();
  return <section className="rk-card"><Async q={q}>{(list: any[]) => !list.length ? <div className="rk-empty"><img src={KIKO} alt="" />Nobody is waiting. When a session fills up, families can join its waitlist from the booking page, and freed seats are offered to them in turn.</div> : (
    <div className="table-wrap"><table className="rk-table"><thead><tr><th>Child</th><th>Session</th><th>Status</th><th /></tr></thead><tbody>
      {list.map((x) => <tr key={x.id}><td><Link to={`/learners/${x.learner_id}`} style={{ fontWeight: 700, color: 'var(--rk-violet)' }}>{x.full_name}</Link><div className="muted">{x.parent_mobile ?? ''} · joined {whenLabel(x.created_at)}</div></td><td>{x.title}<div className="muted">{whenLabel(x.starts_at)}</div></td>
        <td>{x.status === 'offered' ? <span className="rk-chip warn">Seat offered until {whenLabel(x.offer_expires_at).split(' · ')[1]}</span> : <span className="rk-chip">Waiting</span>}</td>
        <td>{manage && <button className="rk-btn ghost xs" disabled={busy} onClick={() => run(async () => { await api.del(`/api/demo/waitlist/${x.id}`); q.reload(); }, 'Removed from the waitlist.')}>Remove</button>}</td></tr>)}
    </tbody></table></div>)}</Async></section>;
}

export function PromosTab({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/promos').then((r) => r.data as any[]), []);
  const { busy, run } = useAction(); const [err, setErr] = useState('');
  const [f, setF] = useState({ code: '', kind: 'percent', value: '', max_uses: '', valid_until: '', note: '' });
  const create = () => run(async () => {
    setErr('');
    try { await api.post('/api/demo/promos', { code: f.code, kind: f.kind, value: Number(f.value) || 0, max_uses: f.max_uses ? Number(f.max_uses) : null, valid_until: f.valid_until ? new Date(f.valid_until).toISOString() : null, note: f.note || null }); setF({ code: '', kind: 'percent', value: '', max_uses: '', valid_until: '', note: '' }); q.reload(); }
    catch (e) { setErr(friendly(e)); throw e; }
  }, 'Code created.');
  return <section className="rk-card">
    {manage && <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr .8fr .8fr 1.2fr auto', gap: 8, alignItems: 'end', marginBottom: 16 }}>
      <label><b style={{ fontSize: 13 }}>Code</b><input className="rk-input" style={{ textTransform: 'uppercase' }} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="EARLYBIRD" /></label>
      <label><b style={{ fontSize: 13 }}>Type</b><select className="rk-input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="percent">% off</option><option value="flat">₹ off</option><option value="free">Free seat</option></select></label>
      <label><b style={{ fontSize: 13 }}>{f.kind === 'percent' ? '%' : '₹'}</b><input className="rk-input" inputMode="numeric" disabled={f.kind === 'free'} value={f.kind === 'free' ? '' : f.value} onChange={(e) => setF({ ...f, value: e.target.value.replace(/[^\d.]/g, '') })} /></label>
      <label><b style={{ fontSize: 13 }}>Max uses</b><input className="rk-input" inputMode="numeric" value={f.max_uses} onChange={(e) => setF({ ...f, max_uses: e.target.value.replace(/\D/g, '') })} placeholder="∞" /></label>
      <label><b style={{ fontSize: 13 }}>Valid until</b><input className="rk-input" type="datetime-local" value={f.valid_until} onChange={(e) => setF({ ...f, valid_until: e.target.value })} /></label>
      <button className="rk-btn primary sm" disabled={busy || f.code.trim().length < 3 || (f.kind !== 'free' && !Number(f.value))} onClick={create}>Create</button>
    </div>}
    {err && <div className="rk-alert bad" style={{ marginBottom: 12 }}>{err}</div>}
    <Async q={q}>{(list: any[]) => !list.length ? <div className="rk-empty"><img src={KIKO} alt="" />No codes yet. Make one for an early-bird offer, a partner school, or a few free scholarship seats.</div> : (
      <div className="table-wrap"><table className="rk-table"><thead><tr><th>Code</th><th>Offer</th><th>Used</th><th>Valid until</th><th /></tr></thead><tbody>
        {list.map((p) => <tr key={p.id} style={{ opacity: p.active ? 1 : .55 }}><td><b style={{ fontFamily: 'var(--rk-display)', fontSize: 16 }}>{p.code}</b>{p.note && <div className="muted">{p.note}</div>}</td><td><span className="rk-chip price">{p.label}</span></td><td>{p.used_count}{p.max_uses ? ` / ${p.max_uses}` : ''}</td><td>{p.valid_until ? whenLabel(p.valid_until) : '—'}</td>
          <td>{manage && <button className="rk-btn ghost xs" disabled={busy} onClick={() => run(async () => { await api.patch(`/api/demo/promos/${p.id}`, { active: !p.active }); q.reload(); }, p.active ? 'Code switched off.' : 'Code switched on.')}>{p.active ? 'Switch off' : 'Switch on'}</button>}</td></tr>)}
      </tbody></table></div>)}</Async>
  </section>;
}

export function ReferralsTab({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/referrals').then((r) => r.data), []);
  const { busy, run } = useAction();
  const label: Record<string, string> = { converted: 'Enrolled', demo_attended: 'Attended', demo_scheduled: 'Booked' };
  return <section className="rk-card"><Async q={q}>{(d: any) => <>
    <p style={{ margin: '0 0 12px', color: 'var(--rk-muted)', fontSize: 14 }}>Every family gets an invite link on their booking page. {d.friend_discount > 0 ? `Friends get ${rupee(d.friend_discount)} off a paid seat. ` : 'No friend discount is set. '}{d.reward > 0 ? `Referrers earn ${rupee(d.reward)} off their course fee when a friend enrols: give it in Fees, then mark it given here.` : 'No referrer reward is set.'} Change these in Booking page settings below.</p>
    {!d.referrers.length ? <div className="rk-empty"><img src={KIKO} alt="" />No referrals yet.</div> : d.referrers.map((r: any, i: number) => (
      <div key={r.referrer_id} className="rk-wkc" style={{ marginBottom: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <div><span className="rk-display" style={{ fontWeight: 700, fontSize: 17 }}>{i < 3 ? ['🥇', '🥈', '🥉'][i] : '⭐'} <Link to={`/learners/${r.referrer_id}`} style={{ color: 'var(--rk-ink)' }}>{r.referrer_name}</Link></span><span className="m"> · {r.referrer_parent ?? ''} · code {r.code}</span></div>
          <div className="rk-chips" style={{ marginTop: 0 }}><span className="rk-chip">{r.invited} invited</span><span className="rk-chip ok">{r.enrolled} enrolled</span>{r.rewards_due > 0 && <span className="rk-chip warn">{r.rewards_due} reward{r.rewards_due === 1 ? '' : 's'} to give</span>}</div>
        </div>
        <ul className="rk-list">{r.friends.map((x: any) => <li key={x.learner_id}><span><Link to={`/learners/${x.learner_id}`} style={{ fontWeight: 700, color: 'var(--rk-violet)' }}>{x.name}</Link> <span className="rk-chip grey">{label[x.status] ?? String(x.status).replace(/_/g, ' ')}</span></span>
          {x.status === 'converted' && (x.reward_given_at ? <span className="rk-chip ok">Reward given</span> : manage ? <button className="rk-btn primary xs" disabled={busy} onClick={() => run(async () => { await api.post(`/api/demo/referrals/${x.learner_id}/reward`); q.reload(); }, 'Marked as given.')}>Mark reward given</button> : null)}</li>)}</ul>
      </div>))}
  </>}</Async></section>;
}

export function GrowthSettings({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/growth-settings').then((r) => r.data), []);
  const { busy, run } = useAction(); const [f, setF] = useState<any>(null);
  const d: any = q.data; const v = f ?? (d ? { credit_days: String(d.credit_days), referral_discount: String(d.referral_discount), referral_reward: String(d.referral_reward), certificate_design_id: d.certificate_design_id ?? '' } : null);
  if (!v || !manage) return null;
  return <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--rk-line)' }}>
    <b className="rk-display" style={{ fontSize: 16 }}>🚀 Growth settings</b>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginTop: 10, alignItems: 'end' }}>
      <label><span style={{ fontWeight: 700, fontSize: 13 }}>Fee-credit window (days)</span><input className="rk-input" inputMode="numeric" value={v.credit_days} onChange={(e) => setF({ ...v, credit_days: e.target.value.replace(/\D/g, '') })} /></label>
      <label><span style={{ fontWeight: 700, fontSize: 13 }}>Friend discount (₹)</span><input className="rk-input" inputMode="numeric" value={v.referral_discount} onChange={(e) => setF({ ...v, referral_discount: e.target.value.replace(/[^\d.]/g, '') })} /></label>
      <label><span style={{ fontWeight: 700, fontSize: 13 }}>Referrer reward (₹)</span><input className="rk-input" inputMode="numeric" value={v.referral_reward} onChange={(e) => setF({ ...v, referral_reward: e.target.value.replace(/[^\d.]/g, '') })} /></label>
      <label><span style={{ fontWeight: 700, fontSize: 13 }}>Certificate on attendance</span><select className="rk-input" value={v.certificate_design_id} onChange={(e) => setF({ ...v, certificate_design_id: e.target.value })}><option value="">None</option>{d.designs.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <button className="rk-btn primary sm" disabled={busy || !f} onClick={() => run(async () => { await api.put('/api/demo/growth-settings', { credit_days: Number(v.credit_days) || 0, referral_discount: Number(v.referral_discount) || 0, referral_reward: Number(v.referral_reward) || 0, certificate_design_id: v.certificate_design_id || null }); setF(null); q.reload(); }, 'Saved.')}>Save</button>
    </div>
    <p style={{ margin: '8px 0 0', color: 'var(--rk-muted)', fontSize: 12.5 }}>0 switches a setting off. The credit window is shown to paid families after the workshop ("enrol within N days and the fee is adjusted"). Certificate designs are made in Certificates.</p>
  </div>;
}
