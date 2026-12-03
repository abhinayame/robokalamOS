import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Field, Modal, useAction, useFetch, useToast } from '../components/ui';
import { cap } from '../format';
import { KIKO, KIKO_HEAD, bandOf, dayParts, rupee, whenLabel } from './demoStyle';
import { GrowthSettings, PlanModal, PromosTab, ReferralsTab, WaitlistTab } from './DemoGrowth';
import { EnrolSettings, EnrolmentsTab, FeedbackTab, RoiTab, SchoolsTab } from './DemoConvert';
import { AssistantSettings, CapacityCard, DeskSettings, KitAndPath, OwnerReportTab, PerformanceTab, WeeklySummaryCard, WhatsAppJourney, WinbackTab } from './DemoOps';

const TONE: Record<string, string> = { pending_payment: 'warn', booked: '', attended: 'ok', no_show: 'warn', cancelled: 'grey', expired: 'grey' };
const LABEL: Record<string, string> = { pending_payment: 'Awaiting payment', expired: 'Released (unpaid)' };
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

const AV = ['#6d4aff', '#ff5fa2', '#2bb3ff', '#1fcf9a', '#ff9f5a', '#9b5cff'];
const avColor = (s: string) => AV[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join('');
const FILTERS: [string, string][] = [['all', 'All'], ['pending_payment', 'Paying now'], ['booked', 'Booked'], ['attended', 'Attended'], ['no_show', 'Missed'], ['cancelled', 'Cancelled'], ['expired', 'Unpaid']];
function countdown(iso: string) {
  const ms = new Date(iso).getTime() - Date.now(); if (ms <= 0) return 'now';
  const d = Math.floor(ms / 86_400_000), h = Math.floor((ms % 86_400_000) / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000);
  return d ? `in ${d}d ${h}h` : h ? `in ${h}h ${m}m` : `in ${m}m`;
}
function SeatRing({ taken, cap: total }: { taken: number; cap: number }) {
  const r = 40, c = 2 * Math.PI * r, p = total ? Math.min(taken / total, 1) : 0;
  return <div className="rk-ring"><svg width="96" height="96" viewBox="0 0 96 96" aria-hidden><circle cx="48" cy="48" r={r} stroke="rgba(255,255,255,.16)" strokeWidth="9" fill="none" /><circle cx="48" cy="48" r={r} stroke="url(#rkg)" strokeWidth="9" fill="none" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - p)} /><defs><linearGradient id="rkg" x1="0" x2="1"><stop offset="0" stopColor="#ffd43b" /><stop offset="1" stopColor="#ff5fa2" /></linearGradient></defs></svg><span>{taken}/{total}<small>seats</small></span></div>;
}

export default function Demo() {
  const { can } = useAuth(); const manage = can('crm:manage'); const comms = can('comms:manage'); const canTest = can('system:test'); const canSystem = can('system:read'); const toast = useToast(); const { busy, run } = useAction();
  const [tab, setTab] = useState<'slots' | 'bookings' | 'waitlist' | 'promos' | 'referrals' | 'enrolments' | 'roi' | 'feedback' | 'schools' | 'team' | 'winback' | 'report'>('bookings'); const [planFor, setPlanFor] = useState<any>(null); const [modal, setModal] = useState(false);
  const [filter, setFilter] = useState('all'); const [search, setSearch] = useState('');
  const settings = useFetch(() => api.get('/api/demo/settings').then((r) => r.data), []);
  const slots = useFetch(() => api.get('/api/demo/slots').then((r) => r.data as any[]), []);
  const bookings = useFetch(() => api.get('/api/demo/bookings').then((r) => r.data as any[]), []);
  const funnel = useFetch(() => api.get('/api/demo/funnel?days=30').then((r) => r.data), []);
  const mail = useFetch(() => (can('comms:read') ? api.get('/api/email/status').then((r) => r.data) : Promise.resolve(null)), []);
  const reload = () => { slots.reload(); bookings.reload(); funnel.reload(); settings.reload(); };
  const [team, setTeam] = useState<{ alert_emails: string; hold_minutes: string } | null>(null);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; detail: string } | null>(null);
  const status = (b: any, to: string, ok: string) => run(async () => { await api.post(`/api/demo/bookings/${b.id}/status`, { status: to }); reload(); }, ok);
  const f: any = funnel.data; const s: any = settings.data; const m: any = mail.data;
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '—');
  const upcoming = (slots.data ?? []).filter((x) => x.status === 'open' && new Date(x.starts_at).getTime() > Date.now());
  const next = upcoming[0];
  const all = bookings.data ?? [];
  const counts: Record<string, number> = {}; for (const b of all) counts[b.status] = (counts[b.status] ?? 0) + 1;
  const shown = all.filter((b) => (filter === 'all' || b.status === filter) && (!search || `${b.full_name} ${b.parent_name ?? ''} ${b.parent_mobile ?? ''}`.toLowerCase().includes(search.toLowerCase())));
  const steps: [string, string, number][] = f ? [['🎯', 'Enquiries', f.enquiries], ['📝', 'Booking started', f.bookings], ['🎟️', 'Seat confirmed', f.confirmed], ['🤖', 'Attended', f.attended], ['🎓', 'Enrolled in a course', f.converted]] : [];
  const top = Math.max(1, ...steps.map((x) => x[2]));
  const sendTest = () => run(async () => { setTestMsg(null); const d = (await api.post('/api/system/selftest/email', {})).data; setTestMsg({ ok: !!d.ok, detail: d.detail }); mail.reload(); });
  const health: { ic: string; bg: string; name: string; d: string; st: 'ok' | 'warn' | 'off'; label: string; act?: ReactNode }[] = s ? [
    { ic: '✉️', bg: '#e3f5ff', name: 'E-mail (SMTP)', d: s.email_configured ? `Sending through your SMTP server${m?.last_7_days ? ` · last 7 days: ${m.last_7_days.sent ?? 0} sent${m.last_7_days.failed ? `, ${m.last_7_days.failed} failed` : ''}` : ''}` : 'SMTP_HOST and SMTP_FROM are not set on the server yet.', st: s.email_configured ? (m?.last_7_days?.failed ? 'warn' : 'ok') : 'off', label: s.email_configured ? (m?.last_7_days?.failed ? 'Check failures' : 'Connected') : 'Not set',
      act: s.email_configured && canTest ? <button className="rk-btn ghost sm" disabled={busy} onClick={sendTest}>Send test</button> : undefined },
    { ic: '💬', bg: '#ddf8ee', name: 'WhatsApp (AiSensy)', d: s.whatsapp_configured ? `${s.journey.whatsapp} WhatsApp journey rule${s.journey.whatsapp === 1 ? '' : 's'} on` : 'Not connected: journeys go by e-mail only.', st: s.whatsapp_configured ? 'ok' : 'off', label: s.whatsapp_configured ? 'Connected' : 'Not set' },
    { ic: '💳', bg: '#fff6d6', name: 'Razorpay payments', d: s.payments_configured ? (s.webhook_configured ? 'Payment links and the webhook are set' : 'Keys set, but RAZORPAY_WEBHOOK_SECRET is missing: payments are confirmed by the 1-minute check only') : 'Not connected: paid slots are hidden from the booking page.', st: s.payments_configured ? (s.webhook_configured ? 'ok' : 'warn') : 'off', label: s.payments_configured ? (s.webhook_configured ? 'Connected' : 'No webhook') : 'Not set' },
    { ic: '⚡', bg: '#f0ebff', name: 'Automatic journey', d: s.journey.total ? `${s.journey.enabled} of ${s.journey.total} demo-journey rules switched on` : 'Not set up yet: one click creates the 7 e-mail rules.', st: s.journey.enabled ? 'ok' : 'off', label: s.journey.enabled ? 'On' : 'Off',
      act: comms ? (s.journey.total ? <Link className="rk-btn ghost sm" to="/settings/reminders">Edit</Link> : <button className="rk-btn primary sm" disabled={busy} onClick={() => run(async () => { const r = (await api.post('/api/demo/journey', {})).data; settings.reload(); toast(r.created.length ? `${r.created.length} rules created.` : 'Already set up.'); })}>Set up</button>) : undefined },
    { ic: '📈', bg: '#e3f5ff', name: 'Ad conversion tracking', d: s.ads?.meta || s.ads?.ga4 ? `Sending booked, paid and enrolled events to ${[s.ads.meta && 'Meta', s.ads.ga4 && 'Google Analytics'].filter(Boolean).join(' and ')} (no contact details)` : 'Off: set META_PIXEL_ID + META_CAPI_TOKEN and/or GA4_MEASUREMENT_ID + GA4_API_SECRET on the server.', st: s.ads?.meta || s.ads?.ga4 ? 'ok' : 'off', label: s.ads?.meta || s.ads?.ga4 ? 'On' : 'Not set' },
    { ic: '🔔', bg: '#ffe8f2', name: 'Team alerts', d: s.alert_emails ? `New enquiries and payments go to ${s.alert_emails}` : 'No team inbox yet: add one under Booking page settings below.', st: s.alert_emails && s.email_configured ? 'ok' : 'off', label: s.alert_emails ? 'On' : 'Not set' },
  ] : [];

  return (
    <div className="rkf-admin">
      <section className="rk-hq">
        <div className="rk-hq-top">
          <div>
            <span className="tag">🤖 Lead engine · last 30 days</span>
            <h1><img src={KIKO} alt="" /> ₹299 Workshops & demos</h1>
            <p className="lead">Every family starts with the first-robot workshop. Bookings, payments, reminders and follow-ups run by themselves; this is where you watch them and step in.</p>
            <div className="rk-actions">
              {manage && <button className="rk-btn sun sm" onClick={() => setModal(true)}>+ New workshop slot</button>}
              <Link className="rk-btn glass sm" to="/demo/calls">📞 Call queue</Link>
              <Link className="rk-btn glass sm" to="/demo/hours">🗓️ Demo hours</Link>
              <Link className="rk-btn glass sm" to="/demo/my">👩‍🏫 Trainer desk</Link>
              {s?.enabled && <a className="rk-btn glass sm" href={s.public_url} target="_blank" rel="noreferrer noopener">Open booking page ↗</a>}
              {s?.enabled && <button className="rk-btn glass sm" onClick={() => { navigator.clipboard?.writeText(s.public_url); toast('Booking link copied.'); }}>Copy link</button>}
            </div>
          </div>
          <div className="rk-next">
            {next ? <><SeatRing taken={Number(next.booked)} cap={Number(next.capacity)} />
              <div><div className="k">Next workshop · {countdown(next.starts_at)}</div><b>{whenLabel(next.starts_at)}</b><div className="m">{next.title}</div><div className="m">{next.meeting_url ? 'Online' : next.location || 'At the centre'}{Number(next.awaiting_payment) ? ` · ${next.awaiting_payment} paying now` : ''}</div><Link to={`/demo/run/${next.id}`} style={{ color: '#ffd43b', fontWeight: 800, fontSize: 13 }}>🎬 Run this session →</Link></div></>
              : <><img src={KIKO_HEAD} alt="" style={{ width: 80 }} /><div><div className="k">Next workshop</div><b>Nothing scheduled</b><div className="m">{manage ? <button className="rk-link" style={{ color: '#ffd43b', padding: 0 }} onClick={() => setModal(true)}>Create a slot</button> : 'Ask an admin to add slots.'}</div></div></>}
          </div>
        </div>
        {f && <div className="rk-hq-kpis">
          <div className="rk-glass"><div className="l">🎯 Enquiries</div><div className="v">{f.enquiries}</div><div className="s">from the website</div></div>
          <div className="rk-glass"><div className="l">🎟️ Seats booked</div><div className="v">{f.confirmed}</div><div className="s">{f.bookings} started</div></div>
          <div className="rk-glass hi"><div className="l">💳 Workshop fees</div><div className="v">{rupee(f.revenue)}</div><div className="s">paid online</div></div>
          <div className="rk-glass"><div className="l">🤖 Attended</div><div className="v">{f.attended}</div><div className="s">{pct(f.attended, f.attended + f.no_show)} show-up</div></div>
          <div className="rk-glass"><div className="l">🎓 Enrolled</div><div className="v">{f.converted}</div><div className="s">{pct(f.converted, f.attended)} of attendees</div></div>
          <div className="rk-glass"><div className="l">⏳ Unpaid / missed</div><div className="v">{f.unpaid_released + f.no_show}</div><div className="s">{f.unpaid_released} unpaid · {f.no_show} missed</div></div>
        </div>}
      </section>

      <div className="rk-two">
        <section className="rk-card"><h2>Conversion funnel</h2><p style={{ color: 'var(--rk-muted)', margin: '0 0 6px', fontSize: 13.5 }}>Where families are in the last 30 days, and how many move to the next step.</p>
          {f ? <div className="rk-flow">{steps.map(([ic, l, v], i) => <div key={l}>
            {i > 1 && <div className="conv">{pct(v, steps[i - 1][2])} continue</div>}{i === 1 && <div className="conv" style={{ opacity: .7 }}>bookings also come straight from the link</div>}
            <div className="row"><span className="ic">{ic}</span><div><div className="nm">{l}</div><div className="track"><div className="fill" style={{ width: `${Math.max(3, (100 * v) / top)}%` }} /></div></div><span className="val">{v}</span></div>
          </div>)}</div> : <p className="rk-note">Loading…</p>}
        </section>
        <section className="rk-card"><h2>Automations status</h2><p style={{ color: 'var(--rk-muted)', margin: '0 0 4px', fontSize: 13.5 }}>What is connected on the server. Keys live in the server's environment settings, never here.</p>
          <ul className="rk-health">{health.map((h) => <li key={h.name}><span className="ic" style={{ background: h.bg }}>{h.ic}</span><div><b>{h.name}</b><span className="d">{h.d}</span></div><div className="rk-actions" style={{ alignItems: 'center' }}>{h.act}<span className={`rk-state ${h.st}`}>{h.label}</span></div></li>)}</ul>
          {testMsg && <div className={`rk-alert ${testMsg.ok ? 'ok' : 'bad'}`} style={{ marginTop: 8 }}>{testMsg.detail}</div>}
          {canSystem && <p style={{ margin: '8px 0 0', fontSize: 13 }}><Link to="/settings/system" style={{ color: 'var(--rk-violet)', fontWeight: 700 }}>All integrations and self-tests →</Link></p>}
        </section>
      </div>

      <div className="rk-two"><WeeklySummaryCard manage={manage} /><CapacityCard /></div>
      {upcoming.length > 0 && <section className="rk-card" style={{ marginBottom: 18 }}>
        <div className="rk-toolbar"><h2 style={{ margin: 0 }}>Upcoming workshops</h2>{manage && <button className="rk-btn ghost sm" onClick={() => setModal(true)}>+ Add slot</button>}</div>
        <div className="rk-wk">{upcoming.slice(0, 8).map((x) => { const p = dayParts(x.starts_at); const paidN = Number(x.booked) - Number(x.awaiting_payment); return (
          <div className="rk-wkc" key={x.id}>
            <div className="top"><span className="date"><span>{p.wk}</span><b>{p.day}</b><span>{p.mon}</span></span><div style={{ minWidth: 0 }}><div className="t">{x.title}</div><div className="m">{p.time} · {x.meeting_url ? 'Online' : x.location || 'At the centre'}</div></div></div>
            <div className="rk-chips" style={{ marginTop: 0 }}>{Number(x.price) > 0 ? <span className="rk-chip price">{rupee(x.price)}</span> : <span className="rk-chip free">Free</span>}{bandOf(x) && <span className="rk-chip">{bandOf(x)}</span>}</div>
            <div className="rk-seatbar" title={`${paidN} confirmed, ${x.awaiting_payment} paying`}><i className="p" style={{ width: `${(100 * paidN) / x.capacity}%` }} /><i className="h" style={{ width: `${(100 * Number(x.awaiting_payment)) / x.capacity}%` }} /></div>
            <div className="m" style={{ display: 'flex', justifyContent: 'space-between' }}><span><b style={{ color: 'var(--rk-ink)' }}>{x.booked}</b> of {x.capacity} seats{Number(x.awaiting_payment) ? ` · ${x.awaiting_payment} paying` : ''}{Number(x.waiting) ? ` · ${x.waiting} waiting` : ''}</span><span>{countdown(x.starts_at)}</span></div>
            <Link className="rk-btn ghost xs" to={`/demo/run/${x.id}`} style={{ alignSelf: 'flex-start' }}>🎬 Run session</Link>
          </div>); })}</div>
      </section>}

      <div className="rk-tabs" role="tablist">{([['bookings', `Bookings (${all.length})`], ['slots', 'All slots'], ['enrolments', 'Enrolments'], ['roi', 'Ads & ROI'], ['feedback', 'Feedback'], ['schools', 'Schools'], ['waitlist', 'Waitlist'], ['promos', 'Promo codes'], ['referrals', 'Referrals'], ['team', 'Team performance'], ['winback', 'Win back'], ['report', 'Monthly report']] as const).map(([id, l]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{l}</button>)}</div>
      {tab === 'bookings' && <section className="rk-card">
        <div className="rk-toolbar">
          <div className="rk-filters">{FILTERS.filter(([k]) => k === 'all' || counts[k]).map(([k, l]) => <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}<span>{k === 'all' ? all.length : counts[k]}</span></button>)}</div>
          <input className="rk-input" style={{ maxWidth: 260 }} placeholder="Search child, parent or phone" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search bookings" />
        </div>
        <Async q={bookings}>{() => !shown.length ? <div className="rk-empty"><img src={KIKO} alt="" />{all.length ? 'Nothing matches this filter.' : 'No bookings yet. Share the booking link to get the first one.'}</div> : (
          <div className="table-wrap"><table className="rk-table"><thead><tr><th>Child</th><th>Parent</th><th>Workshop</th><th>Payment</th><th>Status</th><th /></tr></thead><tbody>
            {shown.map((b) => <tr key={b.id}>
              <td><div className="rk-who"><span className="rk-av" style={{ background: avColor(b.full_name) }}>{initials(b.full_name)}</span><div><Link to={`/learners/${b.learner_id}`} style={{ fontWeight: 700, color: 'var(--rk-violet)' }}>{b.full_name}</Link><div className="muted">{b.grade ? `Grade ${b.grade} · ` : ''}{b.booked_via === 'public' ? 'online' : 'by staff'}{b.source ? ` · ${b.source}${b.campaign ? ` / ${b.campaign}` : ''}` : ''}{b.reschedule_count ? ` · moved ${b.reschedule_count}×` : ''}</div></div></div></td>
              <td>{b.parent_name ?? '—'}<div className="muted">{b.parent_mobile ?? ''}</div></td>
              <td>{b.slot_title}<div className="muted">{whenLabel(b.starts_at)}</div></td>
              <td>{Number(b.amount) > 0 ? <><b>{rupee(b.amount)}</b><div className="muted">{b.payment_status === 'paid' ? `paid ${whenLabel(b.paid_at)}` : b.payment_status === 'pending' ? 'waiting for payment' : b.payment_status === 'refunded' ? 'refunded' : 'not paid'}</div></> : <span className="muted">Free</span>}</td>
              <td><span className={`rk-chip ${TONE[b.status] ?? 'grey'}`}>{LABEL[b.status] ?? cap(b.status)}</span>{b.status === 'booked' && b.confirmed ? <div className="muted">👍 confirmed</div> : null}</td>
              <td><div className="rk-actions" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>{manage && b.status === 'booked' && <><button className="rk-btn ghost xs" disabled={busy} onClick={() => status(b, 'attended', 'Marked as attended.')}>✓ Attended</button><button className="rk-btn ghost xs" disabled={busy} onClick={() => status(b, 'no_show', 'Marked as no-show.')}>No-show</button><button className="rk-btn ghost xs" title="Cancel booking" aria-label="Cancel booking" disabled={busy} onClick={() => status(b, 'cancelled', 'Booking cancelled.')}>✕</button></>}{b.status === 'attended' && <button className="rk-btn primary xs" onClick={() => setPlanFor(b)}>✨ Plan & photo</button>}{manage && b.status === 'pending_payment' && <button className="rk-btn ghost xs" disabled={busy} onClick={() => status(b, 'cancelled', 'Seat released.')}>Release seat</button>}</div></td></tr>)}
          </tbody></table></div>)}</Async>
      </section>}
      {tab === 'slots' && <section className="rk-card"><Async q={slots}>{(list: any[]) => !list.length ? <div className="rk-empty"><img src={KIKO} alt="" />No workshop slots yet. Create one, switch the booking page on, and share the link on WhatsApp or Instagram.</div> : (
        <ul className="rk-list">{list.map((x) => (
          <li key={x.id}>
            <div><span className="rk-display" style={{ fontWeight: 600, fontSize: 16 }}>{x.title}</span> {x.status === 'cancelled' && <span className="rk-chip grey">Cancelled</span>}<br />
              <span style={{ color: 'var(--rk-muted)', fontSize: 13.5 }}>{whenLabel(x.starts_at)} · {x.meeting_url ? 'online' : x.location || 'at the centre'}</span>
              <div className="rk-chips">{Number(x.price) > 0 ? <span className="rk-chip price">{rupee(x.price)}</span> : <span className="rk-chip free">Free</span>}{bandOf(x) && <span className="rk-chip">{bandOf(x)}</span>}<span className="rk-chip">{x.booked} of {x.capacity} seats</span>{Number(x.awaiting_payment) > 0 && <span className="rk-chip warn">{x.awaiting_payment} paying now</span>}{Number(x.paid) > 0 && <span className="rk-chip ok">{x.paid} paid</span>}</div></div>
            {manage && x.status === 'open' && <button className="rk-btn ghost sm" disabled={busy} onClick={() => { if (confirm(`Cancel “${x.title}”? Everyone booked on it is released and a note is added to their lead.`)) run(async () => { await api.patch(`/api/demo/slots/${x.id}`, { status: 'cancelled' }); reload(); }, 'Slot cancelled.'); }}>Cancel slot</button>}
          </li>))}</ul>)}</Async></section>}

      {tab === 'enrolments' && <EnrolmentsTab />}
      {tab === 'roi' && <RoiTab manage={manage} />}
      {tab === 'feedback' && <FeedbackTab manage={manage} />}
      {tab === 'schools' && <SchoolsTab manage={manage} />}
      {tab === 'waitlist' && <WaitlistTab manage={manage} />}
      {tab === 'promos' && <PromosTab manage={manage} />}
      {tab === 'referrals' && <ReferralsTab manage={manage} />}
      {tab === 'team' && <PerformanceTab />}
      {tab === 'winback' && <WinbackTab manage={manage} />}
      {tab === 'report' && <OwnerReportTab manage={manage} />}
      {planFor && <PlanModal booking={planFor} onClose={() => setPlanFor(null)} onDone={reload} />}
      {s && <section className="rk-card" style={{ marginTop: 18 }}><details className="rk-more" open={!s.enabled || undefined}>
        <summary><div><h2 style={{ margin: 0 }}>Booking page settings <span className={`rk-chip ${s.enabled ? 'ok' : 'grey'}`}>{s.enabled ? 'Page on' : 'Page off'}</span></h2><span style={{ color: 'var(--rk-muted)', fontSize: 13.5 }}>Public link, team inboxes, seat hold time and tracking links</span></div><span className="chev">›</span></summary>
        <div style={{ marginTop: 16 }}>
          {manage && <label className="rk-switch"><input type="checkbox" checked={s.enabled} disabled={busy} onChange={(e) => run(async () => { await api.put('/api/demo/settings', { enabled: e.target.checked }); settings.reload(); }, e.target.checked ? 'Booking page is on.' : 'Booking page is off.')} /> Accept online bookings</label>}
          {s.enabled && <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}><input className="rk-input" style={{ flex: 1, minWidth: 220 }} readOnly value={s.public_url} aria-label="Booking page link" onFocus={(e) => e.currentTarget.select()} /><button className="rk-btn ghost sm" onClick={() => { navigator.clipboard?.writeText(s.public_url); toast('Link copied.'); }}>Copy link</button></div>}
          {s.enabled && <p style={{ margin: '8px 0 0', color: 'var(--rk-muted)', fontSize: 13 }}>Track where families come from: add <code>?utm_source=instagram&amp;utm_campaign=…</code> or <code>?ref=school-name</code> to the link.</p>}
          {manage && <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 150px auto', gap: 10, alignItems: 'end', marginTop: 16 }}>
            <label><span style={{ fontWeight: 700, fontSize: 13.5 }}>Team inboxes for enquiries & payments</span><input className="rk-input" value={team?.alert_emails ?? s.alert_emails} onChange={(e) => setTeam({ alert_emails: e.target.value, hold_minutes: team?.hold_minutes ?? String(s.hold_minutes) })} placeholder="admissions@robokalam.in, owner@…" /></label>
            <label><span style={{ fontWeight: 700, fontSize: 13.5 }}>Hold a paid seat (min)</span><input className="rk-input" inputMode="numeric" value={team?.hold_minutes ?? String(s.hold_minutes)} onChange={(e) => setTeam({ alert_emails: team?.alert_emails ?? s.alert_emails, hold_minutes: e.target.value.replace(/\D/g, '') })} /></label>
            <button className="rk-btn primary sm" disabled={busy || !team} onClick={() => run(async () => { await api.put('/api/demo/settings', { alert_emails: team!.alert_emails, hold_minutes: Number(team!.hold_minutes) }); setTeam(null); settings.reload(); }, 'Saved.')}>Save</button>
          </div>}
          <GrowthSettings manage={manage} />
          <EnrolSettings manage={manage} />
          <DeskSettings manage={manage} />
          <WhatsAppJourney comms={comms} />
          <AssistantSettings comms={comms} />
          <KitAndPath manage={manage} />
        </div>
      </details></section>}
      {modal && <SlotModal defaultPrice={s?.default_price ?? 299} onClose={() => setModal(false)} onDone={reload} />}
    </div>
  );
}

function SlotModal({ onClose, onDone, defaultPrice }: { onClose: () => void; onDone: () => void; defaultPrice: number }) {
  const toast = useToast(); const { busy, run } = useAction(); const [err, setErr] = useState('');
  const tomorrow = new Date(Date.now() + 24 * 3600_000); tomorrow.setHours(11, 0, 0, 0);
  const [f, setF] = useState({ title: 'Build Your First Robot', starts: localInput(tomorrow), minutes: '60', capacity: '10', meeting_url: '', location: '', price: String(defaultPrice), grade_min: '3', grade_max: '8', kind: 'demo', days: '5', sibling: '0' });
  const valid = f.title.trim().length >= 2 && Number(f.minutes) >= 15 && Number(f.capacity) >= 1 && (!f.grade_min || !f.grade_max || Number(f.grade_max) >= Number(f.grade_min));
  const grades = Array.from({ length: 12 }, (_, i) => i + 1);
  return (
    <Modal wide title="New workshop slot" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !valid} onClick={() => run(async () => {
      setErr(''); const start = new Date(f.starts);
      const camp = f.kind === 'camp'; const days = Math.max(1, Number(f.days) || 1);
      try { await api.post('/api/demo/slots', { title: f.title, kind: f.kind, camp_days: camp ? days : null, sibling_discount: camp ? Number(f.sibling) || 0 : 0, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + (camp ? (days - 1) * 86_400_000 : 0) + Number(f.minutes) * 60_000).toISOString(), capacity: Number(f.capacity), meeting_url: f.meeting_url || null, location: f.location || null, price: Number(f.price) || 0, grade_min: f.grade_min ? Number(f.grade_min) : null, grade_max: f.grade_max ? Number(f.grade_max) : null }); toast('Slot created.'); onDone(); onClose(); }
      catch (e: any) { setErr(e?.message ?? 'Could not save.'); throw e; } })}>{busy ? 'Saving…' : 'Create slot'}</button></>}>
      <div className="stack">
        <div className="rk-filters" role="radiogroup" aria-label="Type">{([['demo', '🎈 Workshop'], ['camp', '🏕️ Holiday camp']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={f.kind === k} onClick={() => setF({ ...f, kind: k, title: k === 'camp' && f.title === 'Build Your First Robot' ? 'Summer Robotics Camp' : k === 'demo' && f.title === 'Summer Robotics Camp' ? 'Build Your First Robot' : f.title, minutes: k === 'camp' && f.minutes === '60' ? '120' : f.minutes })}>{l}</button>)}</div>
        <Field label="Title"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} autoFocus /></Field>
        <div className="row wrap"><Field label="Starts"><input className="input" type="datetime-local" value={f.starts} onChange={(e) => setF({ ...f, starts: e.target.value })} /></Field><Field label="Minutes"><input className="input" style={{ width: 90 }} inputMode="numeric" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value.replace(/\D/g, '') })} /></Field><Field label="Seats"><input className="input" style={{ width: 90 }} inputMode="numeric" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value.replace(/\D/g, '') })} /></Field></div>
        <div className="row wrap">
          {f.kind === 'camp' && <><Field label="Days" hint="Runs at the same time every day."><input className="input" style={{ width: 80 }} inputMode="numeric" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field>
            <Field label="Sibling discount (₹)" hint="Off for a brother or sister booked by the same parent."><input className="input" style={{ width: 110 }} inputMode="numeric" value={f.sibling} onChange={(e) => setF({ ...f, sibling: e.target.value.replace(/\D/g, '') })} /></Field></>}
          <Field label="Fee (₹)" hint="0 = free. Paid seats are paid online with Razorpay and kept as credit toward the course."><input className="input" style={{ width: 110 }} inputMode="numeric" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="From grade"><select className="input" value={f.grade_min} onChange={(e) => setF({ ...f, grade_min: e.target.value })}><option value="">Any</option>{grades.map((g) => <option key={g} value={g}>{g}</option>)}</select></Field>
          <Field label="To grade"><select className="input" value={f.grade_max} onChange={(e) => setF({ ...f, grade_max: e.target.value })}><option value="">Any</option>{grades.map((g) => <option key={g} value={g}>{g}</option>)}</select></Field>
        </div>
        <Field label="Online link (optional)" hint="Shown only to people who booked."><input className="input" value={f.meeting_url} onChange={(e) => setF({ ...f, meeting_url: e.target.value })} placeholder="https://meet.google.com/…" /></Field>
        <Field label="Or the place (optional)"><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="Robokalam Lab, Hanamkonda" /></Field>
        {err && <p className="err" role="alert">{err}</p>}
      </div>
    </Modal>
  );
}
