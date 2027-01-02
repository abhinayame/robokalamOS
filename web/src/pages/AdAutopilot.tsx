import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, useAction, useFetch } from '../components/ui';
import { KIKO, rupee } from './demoStyle';

/**
 * Ad Autopilot: Meta ads for weekend batches (grades 3–12) around Hanamkonda–Warangal. Every number shown comes from Meta's
 * reports (spend, impressions, clicks, Meta leads) or from the OS itself (leads, demos, enrolments) — they are labelled apart.
 */
const STATUS: Record<string, string> = { draft: 'Draft', ready: 'In Meta · paused', live: 'Running', paused: 'Paused', ended: 'Ended', failed: 'Failed' };
const num = (v: any) => Number(v ?? 0).toLocaleString('en-IN');
const today = () => new Date().toISOString().slice(0, 10);

export function AdAutopilotPage() {
  const { can } = useAuth(); const admin = can('org:manage'); const manage = can('crm:manage');
  const [tab, setTab] = useState<'campaigns' | 'new' | 'audiences' | 'agent' | 'setup'>('campaigns');
  const st = useFetch(() => api.get('/api/ad-autopilot/settings').then((r) => r.data as any), []);
  return <div className="rkf-admin p64 ap">
    <section className="rk-hq" style={{ paddingBottom: 18 }}><span className="tag">🎯 Ads</span><h1><img src={KIKO} alt="" /> Ad Autopilot · weekend batches</h1>
      <p className="lead">Meta ads for parents of grades 3–12 around Hanamkonda, Warangal and Kazipet. The AI writes ads in English and Telugu from your real weekend batches; you approve them; the autopilot pauses what wastes money, stops when batches are full and keeps to your monthly cap.</p></section>
    <Async q={st}>{(s: any) => <>
      {!s.meta_ready && <div className="rk-alert" style={{ marginBottom: 12 }}>Connect your Meta ad account in <b>Setup</b> to create ads. {admin ? '' : 'Ask an admin.'}</div>}
      {s.meta_ready && <p className="rk-hint">This month: <b>{rupee(s.month_spend)}</b> spent of the <b>{rupee(s.monthly_cap)}</b> cap (Meta's reported spend, updated every 3 hours).</p>}
    </>}</Async>
    <div className="rk-filters" style={{ margin: '12px 0' }}>
      <button aria-pressed={tab === 'campaigns'} onClick={() => setTab('campaigns')}>Campaigns</button>
      {manage && <button aria-pressed={tab === 'new'} onClick={() => setTab('new')}>New campaign</button>}
      <button aria-pressed={tab === 'audiences'} onClick={() => setTab('audiences')}>Audiences</button>
      <button aria-pressed={tab === 'agent'} onClick={() => setTab('agent')}>Autopilot &amp; AI agent</button>
      {admin && <button aria-pressed={tab === 'setup'} onClick={() => setTab('setup')}>Setup</button>}
    </div>
    {tab === 'campaigns' && <Campaigns admin={admin} manage={manage} />}
    {tab === 'new' && manage && <NewCampaign done={() => setTab('campaigns')} />}
    {tab === 'audiences' && <Audiences manage={manage} metaReady={!!st.data?.meta_ready} />}
    {tab === 'agent' && <Agent admin={admin} manage={manage} />}
    {tab === 'setup' && admin && <Setup onSaved={st.reload} />}
  </div>;
}

// ------------------------------------------------------------------ campaigns
function Stats({ t }: { t: any }) {
  return <dl className="p64-kv ap-kv">
    <div><dt>Spend (Meta)</dt><dd>{rupee(t.spend)}</dd></div>
    <div><dt>Impressions</dt><dd>{num(t.impressions)}</dd></div>
    <div><dt>Clicks · CTR</dt><dd>{num(t.clicks)}{t.ctr != null && <small> · {t.ctr}%</small>}</dd></div>
    <div><dt>Leads (Meta)</dt><dd>{num(t.meta_leads)}</dd></div>
    <div><dt>Leads in OS</dt><dd>{num(t.leads)}</dd></div>
    <div><dt>Demos booked</dt><dd>{num(t.booked)}</dd></div>
    <div><dt>Enrolled</dt><dd>{num(t.enrolled)}</dd></div>
    <div><dt>Cost / lead</dt><dd>{t.cost_per_lead != null ? rupee(t.cost_per_lead) : '—'}</dd></div>
    <div><dt>Cost / enrolment</dt><dd>{t.cost_per_enrolment != null ? rupee(t.cost_per_enrolment) : '—'}</dd></div>
  </dl>;
}
function Campaigns({ admin, manage }: { admin: boolean; manage: boolean }) {
  const q = useFetch(() => api.get('/api/ad-autopilot/campaigns').then((r) => r.data as any[]), []);
  const { busy, run } = useAction();
  return <Async q={q}>{(list: any[]) => <>
    {manage && list.some((c) => c.meta_adset_id) && <div style={{ marginBottom: 10 }}><button className="rk-btn sm" disabled={busy} onClick={() => void run(async () => { await api.post('/api/ad-autopilot/sync', {}); q.reload(); }, 'Results updated from Meta.')}>↻ Update results from Meta</button></div>}
    {!list.length && <section className="rk-card"><p>No campaigns yet. {manage ? 'Start with “New campaign”.' : ''}</p></section>}
    <div className="p64-list">{list.map((c) => <CampaignCard key={c.id} c={c} admin={admin} manage={manage} reload={q.reload} />)}</div>
  </>}</Async>;
}
function CampaignCard({ c, admin, manage, reload }: { c: any; admin: boolean; manage: boolean; reload: () => void }) {
  const { busy, run } = useAction(); const [open, setOpen] = useState(c.status === 'draft' || c.status === 'failed');
  const [note, setNote] = useState(''); const [confirm, setConfirm] = useState(''); const [own, setOwn] = useState<any>(null);
  const p = (path: string, body: any = {}, msg?: string) => run(async () => { await api.post(`/api/ad-autopilot/campaigns/${c.id}/${path}`, body); reload(); }, msg);
  const inMeta = !!c.meta_adset_id; const approved = c.creatives.filter((x: any) => x.status === 'approved' && !x.meta_ad_id).length;
  return <section className="rk-card ap-camp">
    <header className="ap-head"><h2 className="rk-display" style={{ margin: 0 }}>{c.name}</h2><span className={`ap-chip s-${c.status}`}>{STATUS[c.status] ?? c.status}</span>
      <span className="rk-hint">{c.audience?.name} · {rupee(c.daily_budget)}/day · {c.destination === 'whatsapp' ? 'WhatsApp chat' : 'Instant form'} · from {String(c.start_date).slice(0, 10)}{c.end_date ? ` to ${String(c.end_date).slice(0, 10)}` : ''}</span>
      <button className="rk-btn sm" style={{ marginLeft: 'auto' }} onClick={() => setOpen(!open)}>{open ? 'Hide ads' : `Ads (${c.creatives.length})`}</button></header>
    {c.paused_reason && c.status === 'paused' && <p className="rk-hint">⏸️ {c.paused_reason}</p>}
    {c.error && <div className="rk-alert" style={{ margin: '8px 0' }}>Meta: {c.error}</div>}
    {inMeta && <Stats t={c.totals} />}
    <div className="ap-actions">
      {c.status === 'live' && manage && <button className="rk-btn sm" disabled={busy} onClick={() => void p('pause', {}, 'Campaign paused.')}>⏸ Pause</button>}
      {['ready', 'paused'].includes(c.status) && admin && <span className="ap-start"><input className="rk-input" style={{ width: 120 }} inputMode="decimal" placeholder={`Type ${c.daily_budget}`} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <button className="rk-btn primary sm" disabled={busy || Number(confirm) !== Number(c.daily_budget)} onClick={() => void p('start', { confirm_daily_budget: Number(confirm) }, 'Ads are running.')}>▶ Start ads · {rupee(c.daily_budget)}/day</button></span>}
      {c.destination === 'lead_form' && !c.lead_form_id && admin && <button className="rk-btn sm" disabled={busy} onClick={() => void p('lead-form', {}, 'Instant form created in Meta.')}>Create instant form</button>}
      {c.lead_form_id && <span className="rk-hint">Form {c.lead_form_id}</span>}
      {admin && c.status !== 'ended' && approved > 0 && <button className="rk-btn primary sm" disabled={busy} onClick={() => void p('create-in-meta', {}, 'Created in Meta, paused. Nothing is spent until you start it.')}>Create {approved} ad{approved > 1 ? 's' : ''} in Meta (paused)</button>}
    </div>
    {open && <div className="ap-ads">
      {manage && c.status !== 'ended' && <div className="ap-write">
        <input className="rk-input" placeholder="Optional direction for the AI, e.g. focus on the Kazipet branch" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
        <button className="rk-btn primary sm" disabled={busy} onClick={() => void run(async () => {
          const r = await api.post(`/api/ad-autopilot/campaigns/${c.id}/write`, { languages: ['en', 'te'], per: 2, note: note || null }); reload();
          const d = r.data as any; if (d.rejected?.length) alert(`${d.created} ad(s) written. ${d.rejected.length} dropped by the fact check:\n\n${d.rejected.map((x: any) => `• ${x.headline}: ${x.why.join(' ')}`).join('\n')}`);
        }, 'New ads written — review and approve them.')}>✨ Write ads with AI (English + Telugu)</button>
        <button className="rk-btn sm" onClick={() => setOwn(own ? null : { language: 'en', headline: '', primary_text: '', description: '' })}>Write my own</button>
      </div>}
      {own && <div className="p64-form ap-own">
        <div className="p64-grid">
          <label className="p64-f">Language<select className="rk-input" value={own.language} onChange={(e) => setOwn({ ...own, language: e.target.value })}><option value="en">English</option><option value="te">Telugu</option></select></label>
          <label className="p64-f">Headline <small>(40)</small><input className="rk-input" maxLength={40} value={own.headline} onChange={(e) => setOwn({ ...own, headline: e.target.value })} /></label>
          <label className="p64-f">Description <small>(30)</small><input className="rk-input" maxLength={30} value={own.description} onChange={(e) => setOwn({ ...own, description: e.target.value })} /></label>
        </div>
        <label className="p64-f">Text <small>(300; numbers and prices must match the batch facts)</small><textarea className="rk-input" rows={3} maxLength={300} value={own.primary_text} onChange={(e) => setOwn({ ...own, primary_text: e.target.value })} /></label>
        <button className="rk-btn primary sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/ad-autopilot/campaigns/${c.id}/creatives`, own); setOwn(null); reload(); }, 'Ad added.')}>Add ad</button>
      </div>}
      {c.creatives.map((x: any) => <Creative key={x.id} x={x} manage={manage} reload={reload} />)}
    </div>}
  </section>;
}
function Creative({ x, manage, reload }: { x: any; manage: boolean; reload: () => void }) {
  const { busy, run } = useAction();
  const set = (status: string) => run(async () => { await api.put(`/api/ad-autopilot/creatives/${x.id}`, { status }); reload(); });
  return <article className={`ap-ad st-${x.status}`}>
    <div className="ap-preview" lang={x.language}><b>{x.headline}</b><p>{x.primary_text}</p>{x.description && <small>{x.description}</small>}</div>
    <div className="ap-meta">
      <span className={`ap-chip s-${x.status}`}>{x.status}</span> <span className="rk-hint">{x.language === 'te' ? 'Telugu' : 'English'} · {x.angle ?? ''} · {x.source === 'ai' ? 'AI' : 'team'}</span>
      {x.paused_reason && <div className="rk-hint">⏸️ {x.paused_reason}</div>}
      {x.meta_ad_id && <div className="rk-hint">{rupee(x.stats.spend)} · {num(x.stats.impressions)} impr. · {num(x.stats.clicks)} clicks · {num(x.stats.meta_leads)} Meta leads · {num(x.stats.leads)} in OS · {num(x.stats.enrolled)} enrolled</div>}
      {manage && !x.meta_ad_id && <div className="ap-actions">
        {x.status !== 'approved' && <button className="rk-btn primary sm" disabled={busy} onClick={() => void set('approved')}>Approve</button>}
        {x.status !== 'rejected' && <button className="rk-btn sm" disabled={busy} onClick={() => void set('rejected')}>Reject</button>}
      </div>}
    </div>
  </article>;
}

// ------------------------------------------------------------------ new campaign
function NewCampaign({ done }: { done: () => void }) {
  const auds = useFetch(() => api.get('/api/ad-autopilot/audiences').then((r) => r.data as any[]), []);
  const batches = useFetch(() => api.get('/api/ad-autopilot/weekend-batches').then((r) => r.data as any[]), []);
  const { busy, run } = useAction();
  const [f, setF] = useState<any>({ name: '', audience_id: '', batch_ids: [] as string[], destination: 'lead_form', image_url: '', daily_budget: 500, start_date: today(), end_date: '' });
  const aud = auds.data?.find((a) => a.id === f.audience_id);
  const fits = (b: any) => !aud || b.grade_min == null || (b.grade_min <= aud.grade_max && b.grade_max >= aud.grade_min);
  return <section className="rk-card p64-form">
    <h2 className="rk-display">New weekend-batch campaign</h2>
    <div className="p64-grid">
      <label className="p64-f">Name<input className="rk-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Weekend robotics · grades 6–8 · Feb" /></label>
      <label className="p64-f">Audience<select className="rk-input" value={f.audience_id} onChange={(e) => setF({ ...f, audience_id: e.target.value, batch_ids: [] })}><option value="">Choose…</option>{(auds.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      <label className="p64-f">Where parents respond<select className="rk-input" value={f.destination} onChange={(e) => setF({ ...f, destination: e.target.value })}><option value="lead_form">Instant form on Facebook/Instagram (asks the grade)</option><option value="whatsapp">Chat on WhatsApp</option></select></label>
      <label className="p64-f">Daily budget (₹)<input className="rk-input" type="number" min={1} value={f.daily_budget} onChange={(e) => setF({ ...f, daily_budget: Number(e.target.value) })} /></label>
      <label className="p64-f">Start<input className="rk-input" type="date" value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></label>
      <label className="p64-f">End <small>(optional)</small><input className="rk-input" type="date" value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} /></label>
    </div>
    <label className="p64-f">Picture address (https, JPG or PNG, 1080×1080 works everywhere)<input className="rk-input" value={f.image_url} onChange={(e) => setF({ ...f, image_url: e.target.value })} placeholder="https://…/weekend-robotics.jpg" /></label>
    <h3 style={{ margin: '14px 0 6px' }}>Weekend batches to fill</h3>
    <Async q={batches}>{(list: any[]) => list.length ? <div className="ap-batches">{list.filter(fits).map((b) => <label key={b.id} className="rk-check">
      <input type="checkbox" checked={f.batch_ids.includes(b.id)} onChange={(e) => setF({ ...f, batch_ids: e.target.checked ? [...f.batch_ids, b.id] : f.batch_ids.filter((x: string) => x !== b.id) })} />
      <span><b>{b.name}</b> · {b.course}{b.grade_min != null ? ` · grades ${b.grade_min}–${b.grade_max}` : ''} · {b.days.join(' & ')}{b.start ? ` ${b.start}–${b.end ?? ''}` : ''} · {b.branch ?? 'no branch'} · {b.seats_left == null ? 'seats not set' : `${b.seats_left} seats left`} · {b.fee != null ? rupee(b.fee) : 'no fee plan'}</span></label>)}</div>
      : <p className="rk-hint">No open batch meets only on Saturday/Sunday. Set a batch's days to Sat/Sun in Batches first.</p>}</Async>
    <p className="rk-hint">The AI uses only these batches' real details (days, times, branch, fee, seats). Set grades on the course and a fee plan on it for richer ads.</p>
    <button className="rk-btn primary" disabled={busy} onClick={() => void run(async () => { await api.post('/api/ad-autopilot/campaigns', { ...f, end_date: f.end_date || null }); done(); }, 'Campaign saved. Now write the ads.')}>Save campaign</button>
  </section>;
}

// ------------------------------------------------------------------ audiences
function Audiences({ manage, metaReady }: { manage: boolean; metaReady: boolean }) {
  const q = useFetch(() => api.get('/api/ad-autopilot/audiences').then((r) => r.data as any[]), []);
  return <>
    <p className="rk-hint">Meta does not allow ads aimed at children, so each audience is the <b>parents</b> (by age) living in or recently in the areas below. The instant form asks the child's grade. Check the map pins before the first campaign.</p>
    <Async q={q}>{(list: any[]) => <div className="p64-list">{list.map((a) => <AudienceCard key={a.id} a={a} manage={manage} metaReady={metaReady} reload={q.reload} />)}</div>}</Async>
  </>;
}
function AudienceCard({ a, manage, metaReady, reload }: { a: any; manage: boolean; metaReady: boolean; reload: () => void }) {
  const { busy, run } = useAction(); const [edit, setEdit] = useState<any>(null); const [iq, setIq] = useState(''); const [found, setFound] = useState<any[]>([]);
  const save = () => run(async () => { await api.put(`/api/ad-autopilot/audiences/${a.id}`, edit); setEdit(null); reload(); }, 'Audience saved.');
  return <section className="rk-card">
    <header className="ap-head"><h3 style={{ margin: 0 }}>{a.name}</h3><span className="rk-hint">Grades {a.grade_min}–{a.grade_max} · parents aged {a.age_min}–{a.age_max}</span>
      {a.reach_low != null && <span className="ap-chip s-live">Meta estimate: {num(a.reach_low)}–{num(a.reach_high)} people</span>}
      <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
        {manage && metaReady && <button className="rk-btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/ad-autopilot/audiences/${a.id}/reach`, {}); reload(); })}>Check reach</button>}
        {manage && <button className="rk-btn sm" onClick={() => setEdit(edit ? null : { name: a.name, grade_min: a.grade_min, grade_max: a.grade_max, age_min: a.age_min, age_max: a.age_max, places: a.places, interests: a.interests })}>{edit ? 'Close' : 'Edit'}</button>}
      </span></header>
    <p className="rk-hint">{a.places.map((p: any) => `${p.name} (${p.radius_km} km)`).join(' · ')}{a.interests.length ? ` · interests: ${a.interests.map((i: any) => i.name).join(', ')}` : ' · no interest filter (location + age only)'}</p>
    {edit && <div className="p64-form">
      <div className="p64-grid">
        <label className="p64-f">Name<input className="rk-input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
        <label className="p64-f">Grades from / to<span style={{ display: 'flex', gap: 6 }}><input className="rk-input" type="number" min={1} max={12} value={edit.grade_min} onChange={(e) => setEdit({ ...edit, grade_min: Number(e.target.value) })} /><input className="rk-input" type="number" min={1} max={12} value={edit.grade_max} onChange={(e) => setEdit({ ...edit, grade_max: Number(e.target.value) })} /></span></label>
        <label className="p64-f">Parent age from / to<span style={{ display: 'flex', gap: 6 }}><input className="rk-input" type="number" min={21} max={65} value={edit.age_min} onChange={(e) => setEdit({ ...edit, age_min: Number(e.target.value) })} /><input className="rk-input" type="number" min={21} max={65} value={edit.age_max} onChange={(e) => setEdit({ ...edit, age_max: Number(e.target.value) })} /></span></label>
      </div>
      <h4 style={{ margin: '8px 0 4px' }}>Areas</h4>
      {edit.places.map((p: any, i: number) => <div key={i} className="ap-place">
        {(['name', 'lat', 'lng', 'radius_km'] as const).map((k) => <input key={k} className="rk-input" aria-label={k} value={p[k]} onChange={(e) => { const places = [...edit.places]; places[i] = { ...p, [k]: k === 'name' ? e.target.value : Number(e.target.value) }; setEdit({ ...edit, places }); }} />)}
        <a className="rk-hint" href={`https://www.google.com/maps?q=${p.lat},${p.lng}`} target="_blank" rel="noreferrer">map</a>
        <button className="rk-btn sm" onClick={() => setEdit({ ...edit, places: edit.places.filter((_x: any, j: number) => j !== i) })}>✕</button></div>)}
      <button className="rk-btn sm" onClick={() => setEdit({ ...edit, places: [...edit.places, { name: 'New area', lat: 17.98, lng: 79.56, radius_km: 3 }] })}>+ Area</button>
      {metaReady && <><h4 style={{ margin: '10px 0 4px' }}>Interests (optional, from Meta)</h4>
        <div style={{ display: 'flex', gap: 6 }}><input className="rk-input" value={iq} onChange={(e) => setIq(e.target.value)} placeholder="e.g. Robotics, Parenting, STEM" /><button className="rk-btn sm" disabled={busy || iq.length < 2} onClick={() => void run(async () => setFound((await api.get(`/api/ad-autopilot/interests?q=${encodeURIComponent(iq)}`)).data as any[]))}>Search</button></div>
        <div className="ap-tags">{edit.interests.map((i: any) => <button key={i.id} className="ap-chip s-live" onClick={() => setEdit({ ...edit, interests: edit.interests.filter((x: any) => x.id !== i.id) })}>{i.name} ✕</button>)}
          {found.filter((f) => !edit.interests.some((i: any) => i.id === f.id)).map((f) => <button key={f.id} className="ap-chip" onClick={() => setEdit({ ...edit, interests: [...edit.interests, { id: f.id, name: f.name }] })}>+ {f.name}{f.size_low ? ` (${num(f.size_low)}+)` : ''}</button>)}</div></>}
      <div style={{ marginTop: 10 }}><button className="rk-btn primary sm" disabled={busy} onClick={() => void save()}>Save audience</button></div>
    </div>}
  </section>;
}

// ------------------------------------------------------------------ autopilot log + agent
const ACTION: Record<string, string> = { pause_ad: 'Pause ad', pause_campaign: 'Pause campaign', set_budget: 'Change budget', new_ads: 'Write new ads', keep: 'Keep as is', note: 'Review' };
function Agent({ admin, manage }: { admin: boolean; manage: boolean }) {
  const q = useFetch(() => api.get('/api/ad-autopilot/log').then((r) => r.data as any[]), []);
  const { busy, run } = useAction(); const [summary, setSummary] = useState<string | null>(null);
  const decide = (id: string, d: 'apply' | 'dismiss') => run(async () => { await api.post(`/api/ad-autopilot/log/${id}/${d}`, {}); q.reload(); }, d === 'apply' ? 'Done.' : 'Dismissed.');
  return <>
    <section className="rk-card">
      <h2 className="rk-display">AI ad agent</h2>
      <p className="rk-hint">Reads the real numbers — Meta's spend and leads, and the OS's own demos and enrolments — and suggests what to change. Nothing that spends more money happens without an admin pressing Apply. The rules below already run by themselves every 3 hours.</p>
      {manage && <button className="rk-btn primary sm" disabled={busy} onClick={() => void run(async () => { const r = await api.post('/api/ad-autopilot/agent', {}); setSummary((r.data as any).summary); q.reload(); })}>🤖 Review my ads now</button>}
      {summary && <div className="rk-alert" style={{ marginTop: 10, background: '#f0f9ff', color: '#0c4a6e' }}>{summary}</div>}
    </section>
    <Async q={q}>{(list: any[]) => <div className="p64-list" style={{ marginTop: 12 }}>
      {!list.length && <p className="rk-hint">No autopilot actions yet.</p>}
      {list.map((l) => <article key={l.id} className={`p64-call ap-log s-${l.state}`}>
        <header><b>{ACTION[l.action] ?? l.action}</b><span className={`ap-chip s-${l.state === 'suggested' ? 'ready' : l.state === 'done' || l.state === 'applied' ? 'live' : 'ended'}`}>{l.state === 'done' ? (l.source === 'rule' ? 'done by autopilot' : 'noted') : l.state}</span>
          <span className="rk-hint">{l.source === 'agent' ? 'AI agent' : l.source === 'rule' ? 'Rule' : 'Team'} · {l.campaign_name ?? ''} · {new Date(l.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span></header>
        <div className="p64-sum">{l.reason}{l.budget != null && <> <b>New daily budget: {rupee(l.budget)}</b></>}</div>
        {l.state === 'suggested' && <div className="ap-actions">
          {admin && l.action !== 'keep' && <button className="rk-btn primary sm" disabled={busy} onClick={() => void decide(l.id, 'apply')}>Apply</button>}
          {manage && <button className="rk-btn sm" disabled={busy} onClick={() => void decide(l.id, 'dismiss')}>Dismiss</button>}
        </div>}
      </article>)}
    </div>}</Async>
  </>;
}

// ------------------------------------------------------------------ setup
function Setup({ onSaved }: { onSaved: () => void }) {
  const q = useFetch(() => api.get('/api/ad-autopilot/settings').then((r) => r.data as any), []);
  const { busy, run } = useAction(); const [f, setF] = useState<any>(null); const [token, setToken] = useState('');
  return <Async q={q}>{(d: any) => { const v = f ?? d; const set = (k: string, x: unknown) => setF({ ...v, [k]: x });
    return <section className="rk-card p64-form">
      <h2 className="rk-display">Meta ad account</h2>
      <p className="rk-hint">In Meta Business Settings → Users → System users, create a system user with access to your ad account and Facebook Page, and generate a token with <b>ads_management, ads_read, pages_manage_ads, pages_read_engagement, leads_retrieval</b>. It is stored encrypted and never shown again.</p>
      <div className="p64-grid">
        <label className="p64-f">Ad account id<input className="rk-input" value={v.ad_account_id} onChange={(e) => set('ad_account_id', e.target.value)} placeholder="act_1234567890" /></label>
        <label className="p64-f">Facebook Page id<input className="rk-input" value={v.page_id} onChange={(e) => set('page_id', e.target.value)} /></label>
        <label className="p64-f">Instagram account id <small>(optional)</small><input className="rk-input" value={v.instagram_user_id} onChange={(e) => set('instagram_user_id', e.target.value)} /></label>
        <label className="p64-f">System-user token {d.token_set && <small>(saved — leave empty to keep)</small>}<input className="rk-input" type="password" autoComplete="new-password" value={token} onChange={(e) => setToken(e.target.value)} /></label>
        <label className="p64-f">WhatsApp number <small>(for chat ads)</small><input className="rk-input" value={v.wa_number} onChange={(e) => set('wa_number', e.target.value)} placeholder="+91…" /></label>
        <label className="p64-f">Privacy policy address <small>(needed on forms)</small><input className="rk-input" value={v.privacy_url} onChange={(e) => set('privacy_url', e.target.value)} placeholder="https://…" /></label>
      </div>
      <h3 style={{ margin: '8px 0 4px' }}>Money limits and autopilot</h3>
      <div className="p64-grid">
        <label className="p64-f">Monthly cap (₹) <small>all campaigns; 0 = no ads</small><input className="rk-input" type="number" min={0} value={v.monthly_cap} onChange={(e) => set('monthly_cap', Number(e.target.value))} /></label>
        <label className="p64-f">Highest daily budget (₹) <small>per campaign</small><input className="rk-input" type="number" min={0} value={v.max_daily} onChange={(e) => set('max_daily', Number(e.target.value))} /></label>
        <label className="p64-f">Cost-per-lead cap (₹) <small>0 = off</small><input className="rk-input" type="number" min={0} value={v.cpl_cap} onChange={(e) => set('cpl_cap', Number(e.target.value))} /></label>
        <label className="p64-f">Judge an ad after spending (₹)<input className="rk-input" type="number" min={50} value={v.judge_after} onChange={(e) => set('judge_after', Number(e.target.value))} /></label>
      </div>
      <label className="rk-check"><input type="checkbox" checked={v.auto_pause} onChange={(e) => set('auto_pause', e.target.checked)} /> Pause by itself: ads with no leads / above the cost-per-lead cap, campaigns whose batches are full</label>
      <label className="rk-check"><input type="checkbox" checked={v.auto_scale} onChange={(e) => set('auto_scale', e.target.checked)} /> Raise budgets by itself (+20% when leads are cheap; never above the limits). Off = it only suggests.</label>
      <p className="rk-hint">The monthly cap is always enforced: when Meta's reported spend reaches it, every campaign is paused.</p>
      <button className="rk-btn primary sm" disabled={busy} onClick={() => void run(async () => {
        await api.put('/api/ad-autopilot/settings', { ad_account_id: v.ad_account_id, page_id: v.page_id, instagram_user_id: v.instagram_user_id || '', token: token || undefined, wa_number: v.wa_number || '', privacy_url: v.privacy_url || '',
          monthly_cap: v.monthly_cap, max_daily: v.max_daily, cpl_cap: v.cpl_cap, judge_after: v.judge_after, auto_pause: v.auto_pause, auto_scale: v.auto_scale });
        setToken(''); setF(null); q.reload(); onSaved();
      }, 'Ad settings saved.')}>Save</button>
    </section>; }}</Async>;
}
