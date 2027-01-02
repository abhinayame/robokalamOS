import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, useAction, useFetch } from '../components/ui';
import { KIKO, rupee } from './demoStyle';

/**
 * Phase 64 screens: cloud calling (Exotel) with AI call summaries, Meta Lead Ads, parent–teacher meetings, AI lesson plans,
 * term report cards, EMI offers and owner alerts. Every figure here comes from the server; nothing is a placeholder.
 */
const dt = (s?: string | null) => (s ? new Date(s).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');
const mins = (s?: number | null) => (s == null ? '' : s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`);
const Hero = ({ tag, title, lead }: { tag: string; title: string; lead: string }) => (
  <section className="rk-hq" style={{ paddingBottom: 18 }}><span className="tag">{tag}</span><h1><img src={KIKO} alt="" /> {title}</h1><p className="lead">{lead}</p></section>
);
function useTemplates() { return useFetch(() => api.get('/api/whatsapp/templates').then((r) => (r.data as any[]).filter((t) => t.status === 'active')).catch(() => [] as any[]), []); }
const TemplatePick = ({ value, onChange, list, label }: { value: string | null; onChange: (v: string | null) => void; list: any[]; label: string }) => (
  <label className="p64-f">{label}<select className="rk-input" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}><option value="">— none (no WhatsApp outside the 24-hour window) —</option>{list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
);

// ------------------------------------------------------------------ calls + lead ads
export function CallsPage() {
  const { can } = useAuth(); const admin = can('org:manage');
  const [tab, setTab] = useState<'calls' | 'setup' | 'leadads'>('calls'); const [missed, setMissed] = useState(false);
  const calls = useFetch(() => api.get(`/api/calls${missed ? '?status=missed' : ''}`).then((r) => r.data as any[]), [missed]);
  return <div className="rkf-admin p64">
    <Hero tag="📞 Calling" title="Cloud calling and Lead Ads" lead="Click to call from the OS through Exotel or Tata Tele Smartflo: your phone rings first, then the family sees the centre's number. Every call lands on the lead's timeline, missed calls become follow-ups, and recorded calls can get a short AI summary." />
    <div className="rk-filters" style={{ marginBottom: 12 }}>
      <button aria-pressed={tab === 'calls'} onClick={() => setTab('calls')}>Calls</button>
      {admin && <button aria-pressed={tab === 'setup'} onClick={() => setTab('setup')}>Calling setup</button>}
      <button aria-pressed={tab === 'leadads'} onClick={() => setTab('leadads')}>Meta Lead Ads</button>
    </div>
    {tab === 'calls' && <section className="rk-card">
      <div className="rk-toolbar"><h2 className="rk-display" style={{ margin: 0 }}>Recent calls</h2><div className="rk-filters"><button aria-pressed={!missed} onClick={() => setMissed(false)}>All</button><button aria-pressed={missed} onClick={() => setMissed(true)}>Missed</button></div></div>
      <Async q={calls}>{(list: any[]) => !list.length ? <div className="rk-empty"><img src={KIKO} alt="" />No calls yet. Use “☁️ Cloud call” on a lead in the Sales hub.</div> : <div className="p64-list">{list.map((c) => <CallRow key={c.id} c={c} />)}</div>}</Async>
    </section>}
    {tab === 'setup' && admin && <CallingSetup />}
    {tab === 'leadads' && <LeadAds admin={admin} />}
  </div>;
}
function CallRow({ c }: { c: any }) {
  const [play, setPlay] = useState(false);
  const st = c.status === 'completed' ? 'ok' : c.status === 'missed' ? 'rk-hot' : c.status === 'in-progress' || c.status === 'queued' ? 'grey' : 'warn';
  return <article className="p64-call">
    <header><b>{c.direction === 'inbound' ? '📥' : '📤'} {c.learner ? <Link to={`/sales?lead=${c.learner_id}`}>{c.learner}</Link> : c.customer_phone}</b>
      <span className={`rk-chip ${st}`}>{c.status.replace('-', ' ')}</span><span className="rk-hint">{dt(c.created_at)} · {c.user ?? 'no counsellor'} {mins(c.duration_sec)}</span></header>
    {c.summary && <div className="p64-sum"><span className="rk-chip grey" title="Written by AI from the call recording">AI summary</span> {c.summary.summary}
      {c.summary.objection && <div><b>Objection:</b> {c.summary.objection}</div>}<div><b>Next step:</b> {c.summary.next_step}</div></div>}
    {c.summary_state === 'pending' && <p className="rk-hint">Summary being written…</p>}
    {(c.summary_state === 'failed' || c.summary_state === 'skipped') && c.summary_error && <p className="rk-hint">No summary: {c.summary_error}</p>}
    {c.has_recording && (play ? <audio controls autoPlay src={`/api/calls/${c.id}/recording`} style={{ width: '100%', marginTop: 6 }} /> : <button className="rk-btn ghost xs" onClick={() => setPlay(true)}>▶ Play recording</button>)}
  </article>;
}
function CallingSetup() {
  const q = useFetch(() => api.get('/api/calls/settings').then((r) => r.data as any), []);
  const { busy, run } = useAction(); const [f, setF] = useState<any>(null); const [token, setToken] = useState('');
  return <Async q={q}>{(d: any) => { const v = f ?? d; const set = (k: string, x: unknown) => setF({ ...v, [k]: x });
    const sf = v.provider === 'smartflo'; const sameProvider = v.provider === d.provider;
    const save = () => run(async () => {
      const common = { provider: v.provider, caller_id: v.caller_id, record_calls: v.record_calls, summaries_on: v.summaries_on, api_token: token || undefined };
      await api.put('/api/calls/settings', sf ? common : { ...common, account_sid: v.account_sid, api_key: v.api_key, subdomain: v.subdomain });
      setToken(''); q.reload(); setF(null);
    }, `${sf ? 'Smartflo' : 'Exotel'} settings saved.`);
    return <section className="rk-card p64-form">
      <h2 className="rk-display">Calling provider</h2>
      <div className="rk-filters" style={{ margin: '6px 0 4px' }}>
        <button aria-pressed={!sf} onClick={() => set('provider', 'exotel')}>Exotel</button>
        <button aria-pressed={sf} onClick={() => set('provider', 'smartflo')}>Tata Tele Smartflo</button>
      </div>
      <p className="rk-hint">One provider is active at a time. {d.configured && !sameProvider && <b>Saving switches all click-to-call to {sf ? 'Smartflo' : 'Exotel'}; past calls stay in the log.</b>}</p>
      {sf ? <>
        <p className="rk-hint">From the Smartflo portal → API Connect, create an API token. Each counsellor must be a Smartflo agent with the same mobile number as on their profile here. Turn call recording on in Smartflo itself.</p>
        <div className="p64-grid">
          <label className="p64-f">API token {d.api_token_set && sameProvider && <small>(saved — leave empty to keep)</small>}<input className="rk-input" type="password" autoComplete="new-password" value={token} onChange={(e) => setToken(e.target.value)} /></label>
          <label className="p64-f">DID / virtual number families see<input className="rk-input" value={v.caller_id} onChange={(e) => set('caller_id', e.target.value)} placeholder="e.g. 918047001234" /></label>
        </div>
      </> : <>
        <p className="rk-hint">From the Exotel dashboard → API settings. The token is stored encrypted and never shown again.</p>
        <div className="p64-grid">
          <label className="p64-f">Account SID<input className="rk-input" value={v.account_sid} onChange={(e) => set('account_sid', e.target.value)} /></label>
          <label className="p64-f">API key<input className="rk-input" value={v.api_key} onChange={(e) => set('api_key', e.target.value)} /></label>
          <label className="p64-f">API token {d.api_token_set && sameProvider && <small>(saved — leave empty to keep)</small>}<input className="rk-input" type="password" autoComplete="new-password" value={token} onChange={(e) => setToken(e.target.value)} /></label>
          <label className="p64-f">Region<select className="rk-input" value={v.subdomain} onChange={(e) => set('subdomain', e.target.value)}><option value="api.exotel.com">Singapore (api.exotel.com)</option><option value="api.in.exotel.com">Mumbai (api.in.exotel.com)</option></select></label>
          <label className="p64-f">ExoPhone (caller id families see)<input className="rk-input" value={v.caller_id} onChange={(e) => set('caller_id', e.target.value)} /></label>
        </div>
      </>}
      <label className="rk-check"><input type="checkbox" checked={v.record_calls} onChange={(e) => set('record_calls', e.target.checked)} /> {sf ? 'Calls are recorded in Smartflo' : 'Record calls'}</label>
      <label className="rk-check"><input type="checkbox" checked={v.summaries_on} onChange={(e) => set('summaries_on', e.target.checked)} /> AI summaries of recorded calls</label>
      {v.summaries_on && <div className="rk-alert" style={{ marginTop: 8 }}>Tell families the call is recorded: add a line such as “This call may be recorded for quality and training” to your {sf ? 'Smartflo' : 'ExoPhone'} greeting before switching this on.{!d.summaries_ready && <> The server also needs ANTHROPIC_API_KEY and OPENAI_API_KEY (speech to text) set.</>}</div>}
      <div style={{ marginTop: 12 }}><button className="rk-btn primary sm" disabled={busy} onClick={() => void save()}>Save</button></div>
      {d.provider === 'smartflo' && sf && d.smartflo_webhook_url && <div className="p64-urls"><p className="rk-hint">In Smartflo → Webhooks, add a webhook for <b>Call hangup (missed or answered)</b>, method POST, content type JSON, with this URL and payload:</p>
        <code>{d.smartflo_webhook_url}</code><code style={{ whiteSpace: 'pre' }}>{d.smartflo_payload}</code></div>}
      {d.provider !== 'smartflo' && !sf && d.status_url && <div className="p64-urls"><p className="rk-hint">In Exotel, set the status callback of your call flow, and add a Passthru applet after “Connect” in the incoming flow, with these addresses:</p>
        <code>{d.status_url}</code><code>{d.incoming_url}</code></div>}
    </section>; }}</Async>;
}
function LeadAds({ admin }: { admin: boolean }) {
  const q = useFetch(() => api.get('/api/lead-ads').then((r) => r.data as any), []); const tpl = useTemplates();
  const { busy, run } = useAction(); const [f, setF] = useState<any>(null);
  return <Async q={q}>{(d: any) => { const v = f ?? { lead_ads_on: d.lead_ads_on, page_id: d.page_id, template_id: d.template_id };
    return <>
      <section className="rk-card p64-form">
        <h2 className="rk-display">Meta Lead Ads</h2>
        <p className="rk-hint">Leads from Facebook and Instagram instant forms come straight into Leads (no duplicates: an existing parent's number is matched), a counsellor is assigned and the team is told. {!d.page_token_set && <b>The server needs META_PAGE_TOKEN (a Page token with leads_retrieval) to read the answers. </b>}Subscribe your app to the Page's <code>leadgen</code> field in Meta for Developers.</p>
        {admin ? <>
          <label className="rk-check"><input type="checkbox" checked={v.lead_ads_on} onChange={(e) => setF({ ...v, lead_ads_on: e.target.checked })} /> Take leads from Lead Ads</label>
          <div className="p64-grid">
            <label className="p64-f">Facebook Page id<input className="rk-input" inputMode="numeric" value={v.page_id ?? ''} onChange={(e) => setF({ ...v, page_id: e.target.value })} /></label>
            <TemplatePick label="Welcome on WhatsApp (approved template, first variable = parent's name)" value={v.template_id} onChange={(x) => setF({ ...v, template_id: x })} list={tpl.data ?? []} />
          </div>
          <button className="rk-btn primary sm" disabled={busy} onClick={() => void run(async () => { await api.put('/api/lead-ads', v); q.reload(); setF(null); }, 'Lead Ads settings saved.')}>Save</button>
        </> : <p>{d.lead_ads_on ? 'On' : 'Off'}</p>}
      </section>
      <section className="rk-card"><h2 className="rk-display">Recent Lead Ads leads</h2>
        {!d.recent.length ? <div className="rk-empty">No leads received yet.</div> : <table className="t"><thead><tr><th>When</th><th>Lead</th><th>Status</th></tr></thead><tbody>
          {d.recent.map((r: any) => <tr key={r.leadgen_id}><td>{dt(r.created_at)}</td><td>{r.learner_id ? <Link to={`/sales?lead=${r.learner_id}`}>{r.learner}</Link> : <span className="rk-hint">#{r.leadgen_id}</span>}</td>
            <td><span className={`rk-chip ${r.status === 'created' ? 'ok' : r.status === 'failed' ? 'warn' : 'grey'}`}>{r.status}</span>{r.error && <div className="rk-hint">{r.error}</div>}</td></tr>)}
        </tbody></table>}
      </section></>; }}</Async>;
}

/** The "☁️ Cloud call" button for a lead (used in the Sales hub copilot). Shown only when Exotel is set up. */
export function CloudCallButton({ learnerId }: { learnerId: string }) {
  const s = useFetch(() => api.get('/api/calls/status').then((r) => r.data as any).catch(() => null), []);
  const { busy, run } = useAction();
  if (!s.data?.configured) return null;
  return <button className="rk-btn ghost sm" disabled={busy || !s.data.my_mobile_set} title={s.data.my_mobile_set ? `${s.data.provider === 'smartflo' ? 'Smartflo' : 'Exotel'} rings your phone, then connects the family` : 'Add your mobile number to your profile first'}
    onClick={() => void run(async () => (await api.post(`/api/calls/learners/${learnerId}/call`, {})).data, 'Calling… your phone will ring first.')}>☁️ Cloud call</button>;
}

/** Calls with one lead (Sales hub copilot): status, length, AI summary and recording. Hidden when there are none. */
export function LeadCalls({ learnerId }: { learnerId: string }) {
  const q = useFetch(() => api.get(`/api/calls/learners/${learnerId}`).then((r) => r.data as any[]).catch(() => [] as any[]), [learnerId]);
  if (!q.data?.length) return null;
  return <div className="sh-block"><h3>☁️ Calls</h3><div className="p64-list">{q.data.slice(0, 5).map((c) => <CallRow key={c.id} c={c} />)}</div></div>;
}

// ------------------------------------------------------------------ parent–teacher meetings
export function PtmPage() {
  const { can } = useAuth(); const admin = can('batch:assign_teacher') || can('org:manage');
  const [past, setPast] = useState(false);
  const slots = useFetch(() => api.get(`/api/ptm/slots${past ? '?past=1' : ''}`).then((r) => r.data as any[]), [past]);
  const teachers = useFetch(() => (admin ? api.get('/api/teachers?page_size=100&status=active').then((r) => r.data as any[]) : Promise.resolve([] as any[])), [admin]);
  const courses = useFetch(() => api.get('/api/courses').then((r) => r.data as any[]).catch(() => [] as any[]), []);
  const { busy, run } = useAction();
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const [f, setF] = useState({ teacher_user_id: '', date: today, from: '16:00', to: '18:00', minutes: 15, mode: 'in_person', location: '', meeting_url: '' });
  return <div className="rkf-admin p64">
    <Hero tag="🤝 Meetings" title="Parent–teacher meetings" lead="Open meeting slots; families book one from their parent page, get a reminder the day before, and receive your progress note afterwards with a suggested next course." />
    <section className="rk-card p64-form"><h2 className="rk-display">Open slots</h2>
      <div className="p64-grid">
        {admin && <label className="p64-f">Trainer<select className="rk-input" value={f.teacher_user_id} onChange={(e) => setF({ ...f, teacher_user_id: e.target.value })}><option value="">Me</option>{(teachers.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.full_name}</option>)}</select></label>}
        <label className="p64-f">Date<input className="rk-input" type="date" min={today} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        <label className="p64-f">From<input className="rk-input" type="time" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="p64-f">To<input className="rk-input" type="time" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label className="p64-f">Minutes each<input className="rk-input" type="number" min={5} max={120} value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })} /></label>
        <label className="p64-f">Where<select className="rk-input" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option value="in_person">At the centre</option><option value="online">Online</option></select></label>
        {f.mode === 'online' ? <label className="p64-f">Meeting link<input className="rk-input" placeholder="https://meet.google.com/…" value={f.meeting_url} onChange={(e) => setF({ ...f, meeting_url: e.target.value })} /></label>
          : <label className="p64-f">Room / address<input className="rk-input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></label>}
      </div>
      <button className="rk-btn primary sm" disabled={busy} onClick={() => void run(async () => { const r = (await api.post('/api/ptm/slots', { ...f, teacher_user_id: f.teacher_user_id || undefined, location: f.location || null, meeting_url: f.meeting_url || null })).data; slots.reload(); return r; }, 'Slots opened.')}>Open slots</button>
    </section>
    <section className="rk-card">
      <div className="rk-toolbar"><h2 className="rk-display" style={{ margin: 0 }}>{past ? 'Past meetings' : 'Upcoming'}</h2><div className="rk-filters"><button aria-pressed={!past} onClick={() => setPast(false)}>Upcoming</button><button aria-pressed={past} onClick={() => setPast(true)}>Past</button></div></div>
      <Async q={slots}>{(list: any[]) => !list.length ? <div className="rk-empty">No slots {past ? 'in the last 30 days' : 'yet'}.</div> : <div className="p64-list">{list.map((s) => <Slot key={s.id} s={s} courses={courses.data ?? []} reload={slots.reload} />)}</div>}</Async>
    </section>
  </div>;
}
function Slot({ s, courses, reload }: { s: any; courses: any[]; reload: () => void }) {
  const { busy, run } = useAction(); const b = s.booking; const over = new Date(s.starts_at).getTime() < Date.now();
  const [note, setNote] = useState(b?.progress_note ?? ''); const [course, setCourse] = useState(b?.next_course_id ?? '');
  return <article className="p64-call">
    <header><b>{dt(s.starts_at)}</b><span className="rk-hint">{s.teacher} · {s.mode === 'online' ? 'online' : s.location || 'centre'}</span>
      {b ? <span className={`rk-chip ${b.status === 'done' ? 'ok' : b.status === 'no_show' ? 'warn' : 'rk-hot'}`}>{b.status === 'booked' ? `Booked: ${b.learner}` : `${b.status.replace('_', ' ')}: ${b.learner}`}</span> : <span className="rk-chip grey">Open</span>}
      {!over && <button className="rk-btn ghost xs" disabled={busy} onClick={() => { if (confirm(b ? 'Cancel this booked meeting? The family is told.' : 'Remove this slot?')) void run(async () => { await api.del(`/api/ptm/slots/${s.id}`); reload(); }, 'Cancelled.'); }}>Cancel</button>}</header>
    {b?.parent_note && <p className="rk-hint">Parent: “{b.parent_note}”</p>}
    {b && over && <div className="p64-outcome">
      <textarea className="rk-input" rows={3} maxLength={1500} placeholder="Progress note for the family" value={note} onChange={(e) => setNote(e.target.value)} />
      <select className="rk-input" value={course} onChange={(e) => setCourse(e.target.value)}><option value="">No next course</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <div className="rk-toolbar" style={{ gap: 6 }}>
        <button className="rk-btn ghost xs" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/ptm/bookings/${b.id}/outcome`, { status: 'no_show' }); reload(); }, 'Marked as not attended.')}>Did not come</button>
        <button className="rk-btn ghost xs" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/ptm/bookings/${b.id}/outcome`, { status: 'done', progress_note: note || null, next_course_id: course || null }); reload(); }, 'Saved.')}>Save</button>
        <button className="rk-btn primary xs" disabled={busy || b.summary_sent || !note} onClick={() => void run(async () => { const r = (await api.post(`/api/ptm/bookings/${b.id}/outcome`, { status: 'done', progress_note: note, next_course_id: course || null, send: true })).data; reload(); return r; }, 'Sent to the family.')}>{b.summary_sent ? 'Sent ✓' : 'Save and send to family'}</button>
      </div></div>}
  </article>;
}

// ------------------------------------------------------------------ lesson plans
export function LessonPlansPage() {
  const batches = useFetch(() => api.get('/api/batches?page_size=100&status=active,upcoming').then((r) => r.data as any[]), []);
  const [batch, setBatch] = useState(''); const [topicId, setTopicId] = useState(''); const [topic, setTopic] = useState(''); const [minutes, setMinutes] = useState(60); const [notes, setNotes] = useState('');
  const topics = useFetch(() => (batch ? api.get(`/api/lesson-plans/topics?batch_id=${batch}`).then((r) => r.data as any) : Promise.resolve(null)), [batch]);
  const plans = useFetch(() => (batch ? api.get(`/api/lesson-plans?batch_id=${batch}`).then((r) => r.data as any[]) : Promise.resolve([] as any[])), [batch]);
  const [open, setOpen] = useState<any>(null); const { busy, run } = useAction();
  const view = async (id: string) => setOpen((await api.get(`/api/lesson-plans/${id}`)).data);
  return <div className="rkf-admin p64">
    <Hero tag="🧑‍🏫 Lessons" title="AI lesson plans and worksheets" lead="Pick a batch and a syllabus topic: the AI drafts a class plan from the course and what the last classes covered, with a printable worksheet and a separate answer key. Check it before you teach." />
    <section className="rk-card p64-form">
      <div className="p64-grid">
        <label className="p64-f">Batch<select className="rk-input" value={batch} onChange={(e) => { setBatch(e.target.value); setTopicId(''); setOpen(null); }}><option value="">Choose…</option>{(batches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        {topics.data && <label className="p64-f">Syllabus topic<select className="rk-input" value={topicId} onChange={(e) => setTopicId(e.target.value)}><option value="">Type my own topic</option>{topics.data.topics.map((t: any) => <option key={t.id} value={t.id}>{t.planned_session}. {t.title}{t.done ? ' ✓' : ''}</option>)}</select></label>}
        {!topicId && <label className="p64-f">Topic<input className="rk-input" maxLength={200} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Line-following robot" /></label>}
        <label className="p64-f">Class minutes<input className="rk-input" type="number" min={20} max={180} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} /></label>
        <label className="p64-f" style={{ gridColumn: '1 / -1' }}>Notes for the AI (optional)<input className="rk-input" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. two learners missed last class" /></label>
      </div>
      {topics.data && !topics.data.ai_ready && <p className="rk-alert bad">AI is not set up on the server yet (ANTHROPIC_API_KEY).</p>}
      <button className="rk-btn primary sm" disabled={busy || !batch || (!topicId && topic.trim().length < 2)} onClick={() => void run(async () => { const r = (await api.post('/api/lesson-plans', { batch_id: batch, topic_id: topicId || null, topic: topicId ? null : topic, minutes, notes: notes || null })).data; plans.reload(); setOpen({ ...r, batch: '' }); }, 'Plan drafted. Please check it before use.')}>{busy ? 'Writing…' : '✨ Draft the plan'}</button>
    </section>
    {open && <PlanView p={open} />}
    {batch && <section className="rk-card"><h2 className="rk-display">Saved plans</h2>
      <Async q={plans}>{(list: any[]) => !list.length ? <div className="rk-empty">No plans for this batch yet.</div> : <ul className="p64-plain">{list.map((p) => <li key={p.id}><button className="rk-btn ghost xs" onClick={() => void view(p.id)}>{p.topic}</button> <span className="rk-hint">{dt(p.created_at)} · {p.author}</span></li>)}</ul>}</Async>
    </section>}
  </div>;
}
function PlanView({ p }: { p: any }) {
  const x = p.plan;
  return <section className="rk-card p64-plan">
    <div className="rk-toolbar"><h2 className="rk-display" style={{ margin: 0 }}>{x.title}</h2><span className="rk-chip grey">AI draft</span>
      <div className="rk-filters"><a className="rk-btn ghost xs" href={`/api/lesson-plans/${p.id}/pdf?part=plan`} target="_blank" rel="noreferrer">Plan PDF</a><a className="rk-btn ghost xs" href={`/api/lesson-plans/${p.id}/pdf?part=worksheet`} target="_blank" rel="noreferrer">Worksheet PDF</a><a className="rk-btn ghost xs" href={`/api/lesson-plans/${p.id}/pdf?part=key`} target="_blank" rel="noreferrer">Answer key</a></div></div>
    <h3>Objectives</h3><ul>{x.objectives.map((o: string, i: number) => <li key={i}>{o}</li>)}</ul>
    {x.materials.length > 0 && <><h3>Materials</h3><p>{x.materials.join(', ')}</p></>}
    <h3>Steps</h3><ol>{x.steps.map((s: any, i: number) => <li key={i}><b>{s.activity}</b> <span className="rk-hint">({s.minutes} min)</span><div className="rk-hint">{s.teacher_notes}</div></li>)}</ol>
    <h3>Support and challenge</h3><p>{x.differentiation}</p>
    {x.homework && <><h3>Homework</h3><p>{x.homework}</p></>}
    <h3>Worksheet: {x.worksheet.title}</h3><ol>{x.worksheet.questions.map((q: any, i: number) => <li key={i}>{q.q}{q.options && <span className="rk-hint"> ({q.options.join(' / ')})</span>}<div className="rk-hint">Answer: {q.answer}</div></li>)}</ol>
  </section>;
}

// ------------------------------------------------------------------ term report cards
const monthNow = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
const monthBack = (n: number) => { const d = new Date(Date.now() + 330 * 60_000); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 7); };
export function TermReportsPage() {
  const { can } = useAuth(); const canSend = can('comms:announce'); const admin = can('org:manage');
  const batches = useFetch(() => api.get('/api/batches?page_size=100&sort=name').then((r) => r.data as any[]), []);
  const [batch, setBatch] = useState(''); const [from, setFrom] = useState(monthBack(2)); const [to, setTo] = useState(monthNow());
  const learners = useFetch(() => (batch ? api.get(`/api/batches/${batch}/learners?page_size=100&status=active`).then((r) => r.data as any[]) : Promise.resolve([] as any[])), [batch]);
  const [pick, setPick] = useState<string[]>([]); const [dry, setDry] = useState<any>(null); const [open, setOpen] = useState<string | null>(null);
  const { busy, run } = useAction(); const tpl = useTemplates();
  const settings = useFetch(() => api.get('/api/term-reports/settings').then((r) => r.data as any), []);
  const send = (dryRun: boolean) => run(async () => { const r = (await api.post('/api/term-reports/send', { from, to, learner_ids: pick, dry_run: dryRun, confirm: dryRun ? undefined : true })).data; setDry(dryRun ? r : null); return r; }, dryRun ? undefined : 'Report cards sent.');
  return <div className="rkf-admin p64">
    <Hero tag="📄 Reports" title="Term report cards" lead="A report card for a whole term: attendance, skills covered in class, projects, the score trend month by month and the trainer's note, ending with the renewal link. Families get the PDF on WhatsApp or by e-mail." />
    <section className="rk-card p64-form"><div className="p64-grid">
      <label className="p64-f">Batch<select className="rk-input" value={batch} onChange={(e) => { setBatch(e.target.value); setPick([]); setDry(null); }}><option value="">Choose…</option>{(batches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
      <label className="p64-f">From<input className="rk-input" type="month" value={from} max={to} onChange={(e) => { setFrom(e.target.value); setDry(null); }} /></label>
      <label className="p64-f">To<input className="rk-input" type="month" value={to} max={monthNow()} onChange={(e) => { setTo(e.target.value); setDry(null); }} /></label>
      {admin && settings.data && <TemplatePick label="WhatsApp template outside the 24-hour window ([parent, child, link])" value={settings.data.report_template_id} list={tpl.data ?? []} onChange={(v) => void run(async () => { await api.put('/api/term-reports/settings', { report_template_id: v }); settings.reload(); }, 'Saved.')} />}
    </div></section>
    {batch && <section className="rk-card">
      <Async q={learners}>{(list: any[]) => !list.length ? <div className="rk-empty">No active learners in this batch.</div> : <>
        <div className="rk-toolbar"><label className="rk-check"><input type="checkbox" checked={pick.length === list.length} onChange={(e) => setPick(e.target.checked ? list.map((l) => l.id) : [])} /> Select all ({list.length})</label>
          {canSend && <div className="rk-filters"><button className="rk-btn ghost sm" disabled={busy || !pick.length} onClick={() => void send(true)}>Check who gets it</button>
            {dry && <button className="rk-btn primary sm" disabled={busy || !dry.to_send} onClick={() => { if (confirm(`Send ${dry.to_send} report card(s) now?`)) void send(false); }}>Send {dry.to_send}</button>}</div>}</div>
        {dry && <p className="rk-hint">{dry.to_send} ready to send · {dry.already_sent} already sent · {dry.no_activity} with no activity · {dry.no_contact} without a phone or e-mail.{!dry.template_set && ' Without a template, families outside the 24-hour WhatsApp window get it by e-mail.'}</p>}
        <div className="p64-list">{list.map((l) => <div key={l.id} className="p64-call">
          <header><label className="rk-check"><input type="checkbox" checked={pick.includes(l.id)} onChange={(e) => setPick(e.target.checked ? [...pick, l.id] : pick.filter((x) => x !== l.id))} /> <b>{l.full_name}</b></label>
            <button className="rk-btn ghost xs" onClick={() => setOpen(open === l.id ? null : l.id)}>{open === l.id ? 'Close' : 'Preview and note'}</button></header>
          {open === l.id && <TermPreview id={l.id} from={from} to={to} />}
        </div>)}</div></>}</Async>
    </section>}
  </div>;
}
function TermPreview({ id, from, to }: { id: string; from: string; to: string }) {
  const q = useFetch(() => api.get(`/api/term-reports/learners/${id}?from=${from}&to=${to}`).then((r) => r.data as any), [id, from, to]);
  const [note, setNote] = useState<string | null>(null); const { busy, run } = useAction(); const { can } = useAuth();
  return <Async q={q}>{(t: any) => <div className="p64-term">
    <dl className="p64-kv"><div><dt>Attendance</dt><dd>{t.attendance_pct ?? '—'}{t.attendance_pct != null && '%'}</dd></div><div><dt>Average score</dt><dd>{t.average_pct ?? '—'}{t.average_pct != null && '%'}</dd></div><div><dt>Projects</dt><dd>{t.assignments.done}/{t.assignments.due}</dd></div><div><dt>Badges</dt><dd>{t.badges.length}</dd></div></dl>
    <p className="rk-hint">Score trend: {t.score_trend.map((m: any) => `${m.month} ${m.average_pct ?? '—'}`).join(' · ')}</p>
    <p className="rk-hint">Skills: {t.skills.join(' · ') || 'none logged'}</p>
    {can('classroom:manage') && <><textarea className="rk-input" rows={3} maxLength={1500} placeholder="Trainer's note for the term" value={note ?? t.trainer_note?.body ?? ''} onChange={(e) => setNote(e.target.value)} />
      <button className="rk-btn ghost xs" disabled={busy || !(note ?? '').trim()} onClick={() => void run(async () => { await api.put(`/api/term-reports/learners/${id}/note`, { from, to, note }); q.reload(); }, 'Note saved.')}>Save note</button></>}
    <a className="rk-btn ghost xs" href={t.pdf_url} target="_blank" rel="noreferrer">Open PDF</a>
    {t.sent && <span className="rk-chip ok">Sent by {t.sent.channel}</span>}
  </div>}</Async>;
}

// ------------------------------------------------------------------ EMI
export function EmiPage() {
  const { can } = useAuth(); const manage = can('fee:manage');
  const q = useFetch(() => api.get('/api/emi').then((r) => r.data as any), []);
  const { busy, run } = useAction(); const [f, setF] = useState({ label: '', months: 3, annual_rate_pct: 0, processing_fee: 0, min_amount: 3000 });
  const [amt, setAmt] = useState(15000); const prev = useFetch(() => api.get(`/api/emi/preview?amount=${amt || 1}`).then((r) => r.data as any), [amt, q.data]);
  return <div className="rkf-admin p64">
    <Hero tag="💳 EMI" title="EMI on course fees" lead="Show families an indicative monthly figure for the EMI options you offer through Razorpay (card EMI, cardless EMI, pay later). The bank or lender shows the final terms at checkout; a fee counts as paid only when Razorpay confirms it." />
    <Async q={q}>{(d: any) => <>
      <section className="rk-card p64-form">
        <label className="rk-check"><input type="checkbox" disabled={!manage || busy} checked={d.emi_on} onChange={(e) => void run(async () => { await api.put('/api/emi/settings', { emi_on: e.target.checked, emi_note: d.emi_note || null }); q.reload(); }, 'Saved.')} /> Show EMI options to families</label>
        <p className="rk-hint">Switch EMI on in your Razorpay dashboard too: this page only shows the figures, Razorpay offers the options at checkout.</p>
        <h3>Offers</h3>
        {!d.offers.length ? <p className="rk-hint">No offers yet.</p> : <table className="t"><thead><tr><th>Offer</th><th>Months</th><th>Interest</th><th>Fee</th><th>From amount</th><th /></tr></thead><tbody>
          {d.offers.map((o: any) => <tr key={o.id}><td>{o.label}</td><td>{o.months}</td><td>{o.annual_rate_pct ? `${o.annual_rate_pct}% a year` : 'No-cost'}</td><td>{o.processing_fee ? rupee(o.processing_fee) : '—'}</td><td>{rupee(o.min_amount)}</td>
            <td>{manage && <button className="rk-btn ghost xs" disabled={busy} onClick={() => void run(async () => { await api.put(`/api/emi/offers/${o.id}`, { ...o, active: !o.active }); q.reload(); }, o.active ? 'Offer paused.' : 'Offer on.')}>{o.active ? 'Pause' : 'Turn on'}</button>}</td></tr>)}
        </tbody></table>}
        {manage && <div className="p64-grid" style={{ marginTop: 10 }}>
          <label className="p64-f">Label<input className="rk-input" maxLength={80} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="No-cost EMI on credit cards" /></label>
          <label className="p64-f">Months<input className="rk-input" type="number" min={2} max={60} value={f.months} onChange={(e) => setF({ ...f, months: Number(e.target.value) })} /></label>
          <label className="p64-f">Interest % a year (0 = no-cost)<input className="rk-input" type="number" min={0} max={60} step="0.01" value={f.annual_rate_pct} onChange={(e) => setF({ ...f, annual_rate_pct: Number(e.target.value) })} /></label>
          <label className="p64-f">Processing fee ₹<input className="rk-input" type="number" min={0} value={f.processing_fee} onChange={(e) => setF({ ...f, processing_fee: Number(e.target.value) })} /></label>
          <label className="p64-f">Minimum fee ₹<input className="rk-input" type="number" min={0} value={f.min_amount} onChange={(e) => setF({ ...f, min_amount: Number(e.target.value) })} /></label>
          <div><button className="rk-btn primary sm" disabled={busy || f.label.trim().length < 3} onClick={() => void run(async () => { await api.post('/api/emi/offers', f); q.reload(); setF({ ...f, label: '' }); }, 'Offer added.')}>Add offer</button></div>
        </div>}
      </section>
      <section className="rk-card"><h2 className="rk-display">What a family sees</h2>
        <label className="p64-f" style={{ maxWidth: 220 }}>Fee ₹<input className="rk-input" type="number" min={1} value={amt} onChange={(e) => setAmt(Number(e.target.value))} /></label>
        {prev.data && (!prev.data.available ? <p className="rk-hint">{d.emi_on ? 'No offer applies to this amount.' : 'EMI is switched off.'}</p> : <ul className="p64-plain">{prev.data.options.map((o: any) => <li key={o.id}><b>{rupee(o.monthly_paise / 100)}/month</b> × {o.months} · {o.label}{o.processing_fee_paise ? ` · fee ${rupee(o.processing_fee_paise / 100)}` : ''}</li>)}<li className="rk-hint">{prev.data.note}</li></ul>)}
      </section>
      <section className="rk-card"><h2 className="rk-display">How families paid online (last 90 days)</h2>
        <p className="rk-hint">From Razorpay's payment method on each verified payment. Payments from before this feature show as “not recorded”.</p>
        {!d.uptake_90d.length ? <div className="rk-empty">No online payments yet.</div> : <table className="t"><thead><tr><th>Method</th><th>Payments</th><th>Amount</th></tr></thead><tbody>{d.uptake_90d.map((u: any) => <tr key={u.method}><td>{u.method}</td><td>{u.payments}</td><td>{rupee(u.amount)}</td></tr>)}</tbody></table>}
      </section></>}</Async>
  </div>;
}

// ------------------------------------------------------------------ owner alerts
export function OwnerAlertsPage() {
  const q = useFetch(() => api.get('/api/owner-alerts').then((r) => r.data as any), []); const tpl = useTemplates();
  const { busy, run } = useAction(); const [f, setF] = useState<any>(null);
  return <div className="rkf-admin p64">
    <Hero tag="🚨 Alerts" title="Owner alerts" lead="Hear at once when something unusual happens: a large refund, a branch's collections falling, a trainer cancelling many classes, or a burst of complaints in the WhatsApp inbox. Alerts show in the app and go to your WhatsApp." />
    <Async q={q}>{(d: any) => { const v = f ?? { ...d.settings };
      const num = (k: string) => (e: any) => setF({ ...v, [k]: e.target.value === '' ? null : Number(e.target.value) });
      return <>
        <section className="rk-card p64-form">
          <label className="rk-check"><input type="checkbox" checked={v.alerts_on} onChange={(e) => setF({ ...v, alerts_on: e.target.checked })} /> Alerts on</label>
          <div className="p64-grid">
            <label className="p64-f">A refund above ₹<input className="rk-input" type="number" min={1} value={v.refund_over ?? ''} onChange={num('refund_over')} placeholder="off" /></label>
            <label className="p64-f">Branch collections down by % (last 7 days vs 4-week average)<input className="rk-input" type="number" min={10} max={95} value={v.collection_drop ?? ''} onChange={num('collection_drop')} placeholder="off" /></label>
            <label className="p64-f">Classes cancelled by one trainer in 7 days<input className="rk-input" type="number" min={1} max={50} value={v.cancels ?? ''} onChange={num('cancels')} placeholder="off" /></label>
            <label className="p64-f">Complaints in the inbox in 24 hours<input className="rk-input" type="number" min={1} max={100} value={v.complaints ?? ''} onChange={num('complaints')} placeholder="off" /></label>
            <label className="p64-f">Owner WhatsApp numbers (comma separated)<input className="rk-input" value={v.phones ?? ''} onChange={(e) => setF({ ...v, phones: e.target.value })} placeholder="98xxxxxxxx" /></label>
            <TemplatePick label="WhatsApp template outside the 24-hour window ([title, details])" value={v.template_id} onChange={(x) => setF({ ...v, template_id: x })} list={tpl.data ?? []} />
          </div>
          <p className="rk-hint">Complaints are counted from the inbox's AI intent tagging (Inbox settings → AI intent).</p>
          <div className="rk-toolbar" style={{ gap: 8 }}><button className="rk-btn primary sm" disabled={busy} onClick={() => void run(async () => { await api.put('/api/owner-alerts/settings', v); setF(null); q.reload(); }, 'Alert settings saved.')}>Save</button>
            <button className="rk-btn ghost sm" disabled={busy || !d.settings.alerts_on} onClick={() => void run(async () => { const r = (await api.post('/api/owner-alerts/check', {})).data; q.reload(); return r; }, 'Checked now.')}>Check now</button></div>
        </section>
        <section className="rk-card"><h2 className="rk-display">Recent alerts</h2>
          {!d.recent.length ? <div className="rk-empty">No alerts. 🎉</div> : <ul className="p64-plain">{d.recent.map((a: any) => <li key={a.id}><b>{a.title}</b> <span className="rk-hint">{dt(a.created_at)} · WhatsApp: {a.whatsapp ?? 'none'}</span><div>{a.body}</div>{a.link && <Link to={a.link} className="rk-hint">Open →</Link>}</li>)}</ul>}
        </section></>; }}</Async>
  </div>;
}
