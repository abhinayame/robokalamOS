import { useState } from 'react';
import { api, friendly } from '../api';
import { Async, useAction, useFetch, useToast } from '../components/ui';
import { rupee } from './demoStyle';

export function WeeklySummaryCard({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/weekly-summary').then((r) => r.data), []);
  const toast = useToast(); const { busy, run } = useAction();
  return <section className="rk-card"><Async q={q} rows={3}>{(s: any) => <>
    <div className="rk-toolbar" style={{ marginBottom: 6 }}><h2 style={{ margin: 0 }}>📊 This week</h2>{manage && <button className="rk-btn ghost xs" disabled={busy} onClick={() => run(async () => { const r = (await api.post('/api/demo/weekly-summary/send')).data; toast(r.sent ? `Summary e-mailed to ${r.sent} inbox${r.sent === 1 ? '' : 'es'}.` : r.note); })}>E-mail it now</button>}</div>
    <p style={{ margin: '0 0 10px', color: 'var(--rk-muted)', fontSize: 13 }}>Last 7 days. The team inboxes get this every Monday morning.</p>
    <div className="rk-tiles" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))', margin: 0 }}>
      <div className="rk-tile sky"><div className="l">🎯 New families</div><div className="v">{s.families}</div><div className="s">{s.enquiries} enquiries</div></div>
      <div className="rk-tile iris"><div className="l">🤖 Attended</div><div className="v">{s.attended}</div><div className="s">{s.booked} booked · {s.missed} missed</div></div>
      <div className="rk-tile mint"><div className="l">🎓 Enrolled</div><div className="v">{s.enrolled}</div><div className="s">{rupee(s.revenue)} in</div></div>
    </div>
    <ul className="rk-list" style={{ marginTop: 8 }}>
      {s.never_called > 0 ? <li><span>⚠️ <b>{s.never_called}</b> new famil{s.never_called === 1 ? 'y has' : 'ies have'} not been called</span></li> : <li><span>✅ Every new family has been called</span></li>}
      <li><span>💬 Feedback: <b>{s.happy}</b> happy · <b>{s.unhappy}</b> unhappy</span></li>
      {s.top_school && <li><span>🏫 Top school: <b>{s.top_school.name}</b> ({s.top_school.families})</span></li>}
      {s.top_referrer && <li><span>🎁 Top referrer: <b>{s.top_referrer.name}</b>'s family ({s.top_referrer.families})</span></li>}
      <li><span>🗓️ Coming week: <b>{s.next_week.sessions}</b> sessions open, <b>{s.next_week.booked}</b> seats booked</span></li>
    </ul>
  </>}</Async></section>;
}

export function CapacityCard() {
  const q = useFetch(() => api.get('/api/demo/capacity').then((r) => r.data), []);
  return <section className="rk-card"><Async q={q} rows={3}>{(c: any) => <>
    <h2 style={{ margin: '0 0 6px' }}>🧠 Smart capacity</h2>
    <p style={{ margin: '0 0 8px', color: 'var(--rk-muted)', fontSize: 13 }}>Where demand is high, sessions nobody booked yet, and trainers double-booked with their classes.</p>
    {!c.busy.length && !c.empty_soon.length && !c.clashes.length && <p className="rk-note">All good: no busy hours, empty sessions or clashes right now.</p>}
    <ul className="rk-list">
      {c.busy.map((b: any, i: number) => <li key={`b${i}`}><span>🔥 {b.text}</span></li>)}
      {c.clashes.map((x: any) => <li key={`c${x.id}${x.class_starts}`}><span>⚠️ {x.text}</span></li>)}
      {c.empty_soon.slice(0, 6).map((e: any) => <li key={`e${e.id}`}><span style={{ color: 'var(--rk-muted)' }}>💤 {e.text}</span></li>)}
      {c.empty_soon.length > 6 && <li><span style={{ color: 'var(--rk-muted)' }}>…and {c.empty_soon.length - 6} more empty sessions in the next 30 hours</span></li>}
    </ul>
  </>}</Async></section>;
}

export function DeskSettings({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/desk-settings').then((r) => r.data), []);
  const { busy, run } = useAction();
  if (!q.data || !manage) return null; const d: any = q.data;
  const toggle = (k: string, v: boolean) => run(async () => { await api.put('/api/demo/desk-settings', { [k]: v }); q.reload(); }, 'Saved.');
  return <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--rk-line)' }}>
    <b className="rk-display" style={{ fontSize: 16 }}>👩‍🏫 Trainers and summaries</b>
    <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
      <label className="rk-switch"><input type="checkbox" checked={d.share_phone_with_host} disabled={busy} onChange={(e) => toggle('share_phone_with_host', e.target.checked)} /> Show parents' names and phone numbers to the trainer who runs the session</label>
      <label className="rk-switch"><input type="checkbox" checked={d.host_digest} disabled={busy} onChange={(e) => toggle('host_digest', e.target.checked)} /> E-mail each trainer the evening before about tomorrow's sessions</label>
      <label className="rk-switch"><input type="checkbox" checked={d.weekly_summary} disabled={busy} onChange={(e) => toggle('weekly_summary', e.target.checked)} /> Monday summary to the team inboxes</label>
    </div>
  </div>;
}

export function WhatsAppJourney({ comms }: { comms: boolean }) {
  const q = useFetch(() => api.get('/api/demo/whatsapp-journey').then((r) => r.data), []);
  const toast = useToast(); const { busy, run } = useAction();
  const [names, setNames] = useState<Record<string, string>>({}); const [err, setErr] = useState(''); const [open, setOpen] = useState(false);
  const d: any = q.data; if (!d) return null;
  const done = d.messages.filter((m: any) => m.set_up).length;
  return <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--rk-line)' }}>
    <div className="rk-toolbar" style={{ margin: 0 }}>
      <div><b className="rk-display" style={{ fontSize: 16 }}>💬 WhatsApp journey</b> <span className={`rk-chip ${done ? 'ok' : 'grey'}`}>{done}/{d.messages.length} set up</span><br /><span style={{ color: 'var(--rk-muted)', fontSize: 13 }}>Confirmation, reminders (the day before and 2 hours before, with a map link), thank-you, missed demo, unpaid seat and feedback on WhatsApp. {d.whatsapp_configured ? '' : 'WhatsApp is not connected on the server yet.'}</span></div>
      <button className="rk-btn ghost xs" onClick={() => setOpen(!open)}>{open ? 'Close' : 'Set up'}</button>
    </div>
    {open && <div style={{ marginTop: 12 }}>
      <ol style={{ margin: '0 0 12px', paddingLeft: 18, color: 'var(--rk-ink-soft)', fontSize: 13.5 }}>
        <li>In WhatsApp Manager (or AiSensy), create a <b>Utility</b> template in <b>English</b> for each message below, with the suggested name and exactly this text, and submit it for approval.</li>
        <li>Once it is approved, enter its name here. With AiSensy, enter the name of the API campaign you made for it instead.</li>
        <li>Save. The OS switches that WhatsApp message on (sent 8 am to 9 pm).</li>
      </ol>
      <div style={{ display: 'grid', gap: 10 }}>{d.messages.map((m: any) => (
        <div key={m.key} className="rk-wkc" style={{ gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}><span><b>{m.label}</b> <code style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>{m.template}</code></span><span>{m.set_up && <span className="rk-chip ok">✓ {m.campaign}</span>}{m.update && <span className="rk-chip warn" title={`Submit ${m.template} with the text below, then save its name here.`}>New version</span>}</span></div>
          <div style={{ fontSize: 13.5, background: '#f7f5ff', borderRadius: 12, padding: '8px 10px', fontFamily: 'ui-monospace, Menlo, monospace' }}>{m.body}</div>
          <div style={{ fontSize: 12, color: 'var(--rk-muted)' }}>{m.variables.map((v: string, i: number) => `{{${i + 1}}} ${v}`).join(' · ')}</div>
          {m.buttons?.length > 0 && <div style={{ fontSize: 12.5 }}>Add <b>Quick reply</b> buttons, exactly: {m.buttons.map((x: string) => <code key={x} style={{ marginRight: 6 }}>{x}</code>)}. A tap confirms the booking or frees the seat automatically.</div>}
          <div style={{ display: 'flex', gap: 6 }}><button type="button" className="rk-btn ghost xs" onClick={() => { navigator.clipboard?.writeText(m.body); toast('Template text copied.'); }}>Copy text</button>
            {comms && <input className="rk-input" style={{ height: 34, flex: 1 }} placeholder={m.campaign ?? m.template} value={names[m.key] ?? ''} onChange={(e) => setNames({ ...names, [m.key]: e.target.value })} />}</div>
        </div>))}</div>
      {err && <div className="rk-alert bad" style={{ marginTop: 10 }}>{err}</div>}
      {comms && <button type="button" className="rk-btn ghost sm" style={{ marginTop: 10, marginRight: 8 }} onClick={() => setNames(Object.fromEntries(d.messages.filter((m: any) => !m.set_up).map((m: any) => [m.key, m.template])))}>Fill in suggested names</button>}
      {comms && <button className="rk-btn primary sm" style={{ marginTop: 10 }} disabled={busy || !Object.values(names).some((v) => v.trim())} onClick={() => run(async () => {
        setErr(''); try { const r = (await api.post('/api/demo/whatsapp-journey', { items: Object.entries(names).filter(([, v]) => v.trim()).map(([key, campaign]) => ({ key, campaign: campaign.trim() })) })).data; setNames({}); q.reload(); toast(`${r.set_up.length} WhatsApp message${r.set_up.length === 1 ? '' : 's'} switched on.`); } catch (e) { setErr(friendly(e)); throw e; } })}>Save campaign names</button>}
    </div>}
  </div>;
}

export function AssistantSettings({ comms }: { comms: boolean }) {
  const q = useFetch(() => api.get('/api/demo/assistant-settings').then((r) => r.data), []);
  const { busy, run } = useAction(); const [facts, setFacts] = useState<string | null>(null);
  const d: any = q.data; if (!d) return null;
  const save = (b: object, msg: string) => run(async () => { await api.put('/api/demo/assistant-settings', b); q.reload(); }, msg);
  const off = !d.replies_possible;
  return <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--rk-line)' }}>
    <b className="rk-display" style={{ fontSize: 16 }}>🤖 WhatsApp assistant</b>
    <p style={{ margin: '4px 0 8px', color: 'var(--rk-muted)', fontSize: 13 }}>{off ? 'Needs the WhatsApp Cloud API (Meta) on the server. With AiSensy these stay off.' : 'Replies go out from your WhatsApp number, inside the 24 hours after a parent messages you.'}</p>
    <div style={{ display: 'grid', gap: 8 }}>
      <label className="rk-switch"><input type="checkbox" checked={d.wa_bot} disabled={busy || !comms || off} onChange={(e) => save({ wa_bot: e.target.checked }, 'Saved.')} /> Parents can book a workshop inside WhatsApp (they message "Hi" or "Book", pick a time, type the child's name and grade, and get the payment link)</label>
      <label className="rk-switch"><input type="checkbox" checked={d.ai_replies} disabled={busy || !comms || off || !d.ai_configured} onChange={(e) => save({ ai_replies: e.target.checked }, 'Saved.')} /> AI answers parents' questions from the facts below, and hands over to your team when it is unsure{!d.ai_configured ? ' (add ANTHROPIC_API_KEY on the server first)' : ''}</label>
    </div>
    {d.ai_configured && comms && <div style={{ marginTop: 10 }}>
      <label className="rk-field"><span>What the assistant may say <small>(fees, timings, address, courses, age groups, policies)</small></span>
        <textarea className="rk-input" rows={6} maxLength={6000} style={{ height: 'auto', borderRadius: 16, padding: '10px 14px' }} value={facts ?? d.ai_facts} onChange={(e) => setFacts(e.target.value)} placeholder={'Workshop: Build Your First Robot, 90 minutes, ₹299, ages 7-14.\nCentre: T-Hub Phase 2, Hitec City, Hyderabad. Open Mon-Sat 9:00-19:00.\nCourses: Robotics Level 1 (Grades 3-6), 12 weeks ...'} /></label>
      <button className="rk-btn primary sm" style={{ marginTop: 6 }} disabled={busy || facts == null} onClick={() => save({ ai_facts: facts ?? '' }, 'Facts saved.').then(() => setFacts(null))}>Save facts</button>
      <span style={{ marginLeft: 8, fontSize: 12.5, color: 'var(--rk-muted)' }}>It never invents fees or dates, and answers at most 6 messages a day per number.</span>
    </div>}
  </div>;
}

export function PerformanceTab() {
  const [days, setDays] = useState(90);
  const q = useFetch(() => api.get(`/api/demo/performance?days=${days}`).then((r) => r.data), [days]);
  const pctT = (v: number | null) => (v == null ? '—' : `${v}%`);
  const table = (rows: any[], who: string) => !rows.length ? <p className="rk-note">No sessions in this period.</p> : <div className="table-wrap"><table className="rk-table"><thead><tr><th>{who}</th><th>Sessions</th><th>Attendance</th><th>Rating (NPS)</th><th>Enrolled</th><th>Revenue</th><th /></tr></thead><tbody>
    {rows.map((r) => <tr key={r.id ?? r.name}><td><b>{r.name}</b></td><td>{r.sessions}</td><td>{pctT(r.attendance_rate)}<div className="muted">{r.attended} of {r.seats}</div></td><td>{r.nps == null ? '—' : r.nps}<div className="muted">{r.rated} rated</div></td>
      <td>{pctT(r.conversion_rate)}<div className="muted">{r.enrolled} famil{r.enrolled === 1 ? 'y' : 'ies'}</div></td><td>{rupee(r.revenue)}<div className="muted">{rupee(r.revenue_per_session)} / session</div></td>
      <td style={{ maxWidth: 260 }}>{r.flags.map((f: string) => <div key={f} style={{ fontSize: 12.5 }}>{f.startsWith('Converts') ? '⭐' : '⚠️'} {f}</div>)}</td></tr>)}</tbody></table></div>;
  return <section className="rk-card"><Async q={q}>{(d: any) => <>
    <div className="rk-toolbar" style={{ marginBottom: 6 }}><h2 style={{ margin: 0 }}>👩‍🏫 Team performance</h2>
      <div className="rk-filters">{[30, 90, 180, 365].map((n) => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n === 365 ? '1 year' : `${n} days`}</button>)}</div></div>
    <div className="rk-tiles" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))', margin: '8px 0 14px' }}>
      <div className="rk-tile sky"><div className="l">🤖 Attendance</div><div className="v">{pctT(d.total.attendance_rate)}</div><div className="s">{d.total.attended} of {d.total.seats} seats</div></div>
      <div className="rk-tile iris"><div className="l">💬 Rating (NPS)</div><div className="v">{d.total.nps ?? '—'}</div><div className="s">{d.total.rated} families rated</div></div>
      <div className="rk-tile mint"><div className="l">🎓 Enrolled</div><div className="v">{pctT(d.total.conversion_rate)}</div><div className="s">{d.total.enrolled} families</div></div>
      <div className="rk-tile butter"><div className="l">💰 Revenue</div><div className="v">{rupee(d.total.revenue)}</div><div className="s">{d.total.sessions} sessions</div></div>
    </div>
    <h3 style={{ margin: '6px 0' }}>Trainers</h3>{table(d.trainers, 'Trainer')}
    <h3 style={{ margin: '16px 0 6px' }}>Branches</h3>{table(d.branches, 'Branch')}
    <h3 style={{ margin: '16px 0 6px' }}>Best days and times</h3>
    {!d.best_times.length ? <p className="rk-note">Shows up once a few sessions have run at the same day and time.</p> : <ul className="rk-list">{d.best_times.map((t: any) => <li key={t.label}><span><b>{t.label}</b> · attendance {pctT(t.attendance_rate)} · enrolled {pctT(t.conversion_rate)} · {t.sessions} session{t.sessions === 1 ? '' : 's'}</span></li>)}</ul>}
  </>}</Async></section>;
}

const WINBACK: [string, string, string][] = [['reengage_enquired', '🎯 Enquired, never booked', 'Asked about a workshop over 2 weeks ago and never booked.'], ['reengage_no_show', '😴 Missed or did not pay', 'Missed the workshop or did not pay for the seat, and have nothing booked.'], ['reengage_attended', '🤖 Attended, did not join', 'Came to a workshop over a week ago but did not join a course.'], ['reengage_alumni', '🎓 Past students', 'Finished or left a batch and are not in one now.']];
export function WinbackTab({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/demo/winback').then((r) => r.data), []);
  const { busy, run } = useAction(); const toast = useToast();
  return <section className="rk-card"><Async q={q}>{(d: any) => <>
    <h2 style={{ margin: '0 0 4px' }}>🔄 Win back families</h2>
    <p style={{ margin: '0 0 12px', color: 'var(--rk-muted)', fontSize: 13.5 }}>Families you can invite back. A family hears from you at most once every 2 weeks across all these groups, and people who replied STOP or unsubscribed are always left out.</p>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>{WINBACK.map(([k, l, help]) => {
      const rules = d.rules.filter((r: any) => r.kind === k);
      return <div key={k} className="rk-wkc" style={{ gap: 6 }}>
        <b>{l}</b><div className="rk-display" style={{ fontSize: 30 }}>{d.groups[k]}</div><div style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>{help}</div>
        {rules.length ? rules.map((r: any) => <div key={r.id} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><span className={`rk-chip ${r.enabled ? 'ok' : 'grey'}`}>{r.channel === 'whatsapp' ? 'WhatsApp' : 'E-mail'}{r.enabled ? ' · repeats' : ''}</span>
          {manage && <button className="rk-btn primary xs" disabled={busy || !d.groups[k]} onClick={() => { if (confirm(`Send this message to up to ${d.groups[k]} families now?`)) void run(async () => { const x = (await api.post(`/api/reminders/rules/${r.id}/run`, {})).data; toast(x.skipped_reason ? `Not sent: ${x.skipped_reason}` : `${x.queued} message${x.queued === 1 ? '' : 's'} on the way.`); q.reload(); }); }}>Send now</button>}</div>)
          : <span style={{ fontSize: 12.5 }}>Set up the message in <b>Booking page settings</b> (e-mail journey or WhatsApp journey).</span>}
      </div>; })}</div>
  </>}</Async></section>;
}

export function OwnerReportTab({ manage }: { manage: boolean }) {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const q = useFetch(() => api.get(`/api/demo/owner-report?month=${month}`).then((r) => r.data), [month]);
  const { busy, run } = useAction(); const toast = useToast();
  return <section className="rk-card"><Async q={q}>{(d: any) => <>
    <div className="rk-toolbar" style={{ marginBottom: 6 }}><h2 style={{ margin: 0 }}>📈 Monthly report</h2>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><input className="rk-input" type="month" style={{ height: 36, width: 170 }} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="Month" />
        <button className="rk-btn ghost xs" onClick={() => { navigator.clipboard?.writeText(d.share_url); toast('Share link copied: anyone with it can see this month\'s numbers (no names).'); }}>🔗 Copy share link</button>
        {manage && <button className="rk-btn ghost xs" disabled={busy} onClick={() => run(async () => { const r = (await api.post('/api/demo/owner-report/send', { month })).data; toast(`E-mailed to ${r.sent} inbox${r.sent === 1 ? '' : 'es'}.`); })}>E-mail it</button>}</div></div>
    <div className="rk-tiles" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))', margin: '8px 0' }}>
      <div className="rk-tile sky"><div className="l">🎯 New families</div><div className="v">{d.new_families}</div><div className="s">{d.bookings} bookings · {d.whatsapp_bookings} on WhatsApp</div></div>
      <div className="rk-tile iris"><div className="l">🤖 Attended</div><div className="v">{d.attended}</div><div className="s">{d.camp_children} at camps</div></div>
      <div className="rk-tile mint"><div className="l">🎓 Joined / renewing</div><div className="v">{d.converted}</div><div className="s">{d.renewals} asked to renew</div></div>
      <div className="rk-tile butter"><div className="l">💰 Collected</div><div className="v">{rupee(d.collected)}</div><div className="s">{rupee(d.workshop_revenue)} from workshops</div></div>
    </div>
    <ul className="rk-list">
      <li><span>💬 Rating (NPS) <b>{d.nps ?? '—'}</b> from {d.rated} families · ⭐ {d.review_clicks} opened the Google review link</span></li>
      <li><span>✨ {d.progress_notes} weekly progress notes sent · 🧰 {d.kit_clicks} opened the kit link</span></li>
      <li><span>⚠️ Right now: <b>{d.at_risk_now}</b> children at risk, <b>{d.renewals_due_now}</b> batches ending soon without a next batch</span></li>
      {d.top_channels.length > 0 && <li><span>📣 Top sources: {d.top_channels.map((c: any) => `${c.channel} (${c.bookings})`).join(' · ')}</span></li>}
    </ul>
  </>}</Async></section>;
}

export function KitAndPath({ manage }: { manage: boolean }) {
  const kit = useFetch(() => api.get('/api/demo/kit-settings').then((r) => r.data), []);
  const path = useFetch(() => api.get('/api/demo/course-path').then((r) => r.data as any[]), []);
  const { busy, run } = useAction(); const [k, setK] = useState<any>(null); const [p, setP] = useState<Record<string, string>>({});
  if (!kit.data || !path.data || !manage) return null; const kv = k ?? kit.data;
  return <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--rk-line)' }}>
    <b className="rk-display" style={{ fontSize: 16 }}>🧰 Robot kit and 🔁 course path</b>
    <p style={{ margin: '4px 0 8px', color: 'var(--rk-muted)', fontSize: 13 }}>The kit appears on the family's page after the workshop (opens are counted). The course path decides which course a family is offered when a batch ends.</p>
    <div className="rk-two" style={{ gap: 10 }}>
      <input className="rk-input" placeholder="Kit name (e.g. Robokalam Starter Kit)" value={kv.kit_name ?? ''} onChange={(e) => setK({ ...kv, kit_name: e.target.value })} />
      <input className="rk-input" placeholder="Shop link (https://shop.robokalam.com/…)" value={kv.kit_url ?? ''} onChange={(e) => setK({ ...kv, kit_url: e.target.value })} />
      <input className="rk-input" placeholder="Kit price ₹ (optional)" inputMode="numeric" value={kv.kit_price ?? ''} onChange={(e) => setK({ ...kv, kit_price: e.target.value.replace(/\D/g, '') })} />
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5 }}>Talk about renewal <input className="rk-input" style={{ width: 70 }} inputMode="numeric" value={kv.retention_days_before_end ?? 21} onChange={(e) => setK({ ...kv, retention_days_before_end: e.target.value.replace(/\D/g, '') })} /> days before a batch ends</label>
    </div>
    <div style={{ display: 'grid', gap: 6, marginTop: 10 }}>{path.data.map((c: any) => <label key={c.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5, flexWrap: 'wrap' }}><span style={{ minWidth: 180 }}>After <b>{c.name}</b> comes</span>
      <select className="rk-input" style={{ height: 34, maxWidth: 260 }} value={p[c.id] ?? c.next_course_id ?? ''} onChange={(e) => setP({ ...p, [c.id]: e.target.value })}><option value="">Nothing set</option>{(path.data ?? []).filter((x: any) => x.id !== c.id).map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>)}</div>
    <button className="rk-btn primary sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => run(async () => {
      if (k) await api.put('/api/demo/kit-settings', { kit_name: kv.kit_name || null, kit_url: kv.kit_url || null, kit_price: kv.kit_price === '' || kv.kit_price == null ? null : Number(kv.kit_price), retention_days_before_end: Number(kv.retention_days_before_end) || 21 });
      const items = Object.entries(p).map(([course_id, v]) => ({ course_id, next_course_id: v || null })); if (items.length) await api.put('/api/demo/course-path', { items });
      setK(null); setP({}); kit.reload(); path.reload(); }, 'Saved.')}>Save</button>
  </div>;
}
