import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, useAction, useFetch } from '../components/ui';
import { fmtDateTime, fmtMoney, fmtNum } from '../format';

/** Phase 44: the organization's Robokalam OS plan, what it uses, paying through Razorpay, and invoices. WhatsApp (Meta) charges are separate. */
const STATUS: Record<string, [string, string]> = { trialing: ['Trial', 'info'], active: ['Active', 'ok'], past_due: ['Payment due', 'warn'], halted: ['Payment failed', 'bad'], cancelled: ['Cancelled', 'warn'], expired: ['Ended', 'bad'] };
const day = (v: string | null) => (v ? new Date(v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

export default function Billing() {
  const { can } = useAuth(); const manage = can('billing:manage');
  const q = useFetch(() => api.get('/api/billing').then((r) => r.data), []); const { run, busy } = useAction();
  const [details, setDetails] = useState(false); const [cycle, setCycle] = useState<'monthly' | 'yearly'>('monthly');
  return <>
    <PageHead title="Plan & billing" sub="Your Robokalam OS plan, what you use, and invoices. WhatsApp charges are billed by Meta separately." />
    <Async q={q}>{(b: any) => {
      const s = b.subscription; const st = STATUS[s.status];
      const daysLeft = s.status === 'trialing' && s.trial_ends_at ? Math.max(0, Math.ceil((new Date(s.trial_ends_at).getTime() - Date.now()) / 86_400_000)) : null;
      return <>
        <div className="card card-pad" style={{ marginBottom: 12 }}>
          {s.legacy ? <><b style={{ fontSize: 18 }}>No plan limits</b><p className="muted small" style={{ margin: '4px 0 0' }}>Your organization was set up before plans existed, so nothing is limited. You can still choose a plan below.</p></> : <>
            <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}><b style={{ fontSize: 20 }}>{b.plan?.name ?? s.plan_code}</b>{st && <Badge tone={st[1]}>{st[0]}</Badge>}{s.billing_cycle && <span className="muted">billed {s.billing_cycle}</span>}{s.manual && <Badge>Set by Robokalam</Badge>}</div>
            <div className="small" style={{ marginTop: 6 }}>
              {daysLeft != null && <>Trial ends {day(s.trial_ends_at)} — <b>{daysLeft} day{daysLeft === 1 ? '' : 's'} left</b>. </>}
              {s.status === 'expired' && <b>Your {s.plan_code === 'trial' ? 'trial' : 'plan'} has ended. Your data and chats keep working, but you can't add contacts, numbers, campaigns or workflows until you choose a plan. </b>}
              {s.current_end && ['active', 'past_due', 'cancelled'].includes(s.status) && <>{s.cancel_at_period_end || s.status === 'cancelled' ? 'Ends' : 'Renews'} {day(s.current_end)}. </>}
              {s.status === 'past_due' && <b>Razorpay could not take the last payment and will try again. </b>}
              {s.status === 'halted' && <b>Payments failed several times. Update your payment method on Razorpay or choose the plan again. </b>}
              {s.pending_plan && <>Waiting for Razorpay to confirm the change to <b>{s.pending_plan}</b> ({s.pending_cycle}). </>}
            </div>
            {s.checkout_url && s.pending_plan && <a className="btn primary sm" style={{ marginTop: 8 }} href={s.checkout_url} target="_blank" rel="noopener noreferrer">Finish payment on Razorpay</a>}
            {manage && <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
              {s.has_razorpay && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { const r = await api.post('/api/billing/refresh', {}); q.reload(); return r; }, 'Checked with Razorpay.')}>🔄 Check with Razorpay</button>}
              {s.has_razorpay && ['active', 'past_due', 'halted'].includes(s.status) && !s.cancel_at_period_end && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm('Cancel the subscription? It stays active until the end of the period you paid for, then stops.')) void run(async () => { await api.post('/api/billing/cancel', {}); q.reload(); }, 'Cancellation requested.'); }}>Cancel subscription</button>}
            </div>}</>}
        </div>

        <div className="card" style={{ marginBottom: 12 }}><div className="card-pad" style={{ paddingBottom: 0 }}><b>What you use</b><div className="small muted">Counted now from your records. Monthly figures restart on the 1st.</div></div>
          <div className="card-pad" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 260px), 1fr))', gap: 14 }}>
            {b.usage.map((u: any) => { const pct = u.limit ? Math.min(100, (u.used / u.limit) * 100) : 0; const tone = !u.limit ? 'var(--ok, #16a34a)' : pct >= 100 ? 'var(--bad, #dc2626)' : pct >= 80 ? 'var(--warn, #d97706)' : 'var(--brand, #6d28d9)';
              return <div key={u.metric}><div className="row" style={{ justifyContent: 'space-between' }}><span className="small">{u.label}</span><span className="small"><b>{fmtNum(u.used)}</b>{u.limit != null ? ` of ${fmtNum(u.limit)}` : ' · no limit'}</span></div>
                <div role="meter" aria-label={u.label} aria-valuenow={u.used} aria-valuemax={u.limit ?? undefined} style={{ height: 8, borderRadius: 8, background: 'var(--line, #e5e7eb)', marginTop: 4, overflow: 'hidden' }}><div style={{ width: `${u.limit ? pct : 100}%`, height: '100%', background: tone, opacity: u.limit ? 1 : 0.25 }} /></div></div>; })}
          </div></div>

        <div className="card card-pad" style={{ marginBottom: 12 }}>
          <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}><b style={{ flex: 1 }}>Plans</b>
            <div className="row" role="radiogroup" aria-label="Billing period" style={{ gap: 4 }}>{(['monthly', 'yearly'] as const).map((c) => <button key={c} role="radio" aria-checked={cycle === c} className={`btn sm ${cycle === c ? 'primary' : ''}`} onClick={() => setCycle(c)}>{c === 'monthly' ? 'Monthly' : 'Yearly'}</button>)}</div></div>
          <p className="small muted">Prices are before GST ({b.gst_percent}%). You pay on Razorpay's secure page; the plan changes once Razorpay confirms the payment.{!b.online_payment && ' Online payment is not set up yet — contact Robokalam to change plans.'}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 220px), 1fr))', gap: 12 }}>{b.plans.map((p: any) => {
            const price = cycle === 'monthly' ? p.price_monthly : p.price_yearly; const can = cycle === 'monthly' ? p.buy_monthly : p.buy_yearly; const current = !s.legacy && s.plan_code === p.code && s.billing_cycle === cycle && s.status === 'active';
            return <div key={p.code} className="card card-pad" style={{ border: current ? '2px solid var(--brand, #6d28d9)' : undefined }}>
              <b>{p.name}</b>{current && <> <Badge tone="ok">Your plan</Badge></>}
              <div style={{ fontSize: 22, fontWeight: 700, margin: '6px 0' }}>{price != null ? <>{fmtMoney(price)}<span className="small muted" style={{ fontWeight: 400 }}> /{cycle === 'monthly' ? 'month' : 'year'}</span></> : <span className="small muted">Price on request</span>}</div>
              <div className="small muted" style={{ minHeight: 34 }}>{p.description}</div>
              <ul className="small" style={{ paddingLeft: 18, margin: '8px 0' }}>{b.usage.map((u: any) => <li key={u.metric}>{p.limits[u.metric] == null ? 'Unlimited' : fmtNum(p.limits[u.metric])} {/^(AI|API|WhatsApp)\b/.test(u.label) ? u.label : u.label.charAt(0).toLowerCase() + u.label.slice(1)}</li>)}</ul>
              {manage && !current && (can ? <button className="btn sm primary" disabled={busy} onClick={() => void run(async () => { const r = await api.post('/api/billing/subscribe', { plan: p.code, cycle }); q.reload(); if (r.data.checkout_url) window.open(r.data.checkout_url, '_blank', 'noopener'); return r; }, s.has_razorpay && s.status === 'active' ? 'Change scheduled from your next billing date.' : 'Opening Razorpay…')}>Choose {p.name}</button>
                : <span className="small muted">Contact Robokalam</span>)}
            </div>; })}</div>
        </div>

        <div className="card card-pad" style={{ marginBottom: 12 }}>
          <b>WhatsApp charges (Meta)</b>
          <p className="small muted" style={{ margin: '4px 0 8px' }}>{b.meta_charges.note}</p>
          {!b.meta_charges.rate_card_entries ? <p className="small">Add Meta's current prices in <a href="/engage/campaigns">Campaigns → Rate card</a> to see estimates.</p>
            : !b.meta_charges.estimate.length ? <p className="small">No campaigns launched this month.</p>
            : b.meta_charges.estimate.map((e: any) => <div key={e.currency}><b>{e.currency} {Number(e.amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</b> <span className="small muted">estimated for {e.campaigns} campaign{e.campaigns === 1 ? '' : 's'} (not charged by Robokalam)</span></div>)}
        </div>

        <div className="card" style={{ marginBottom: 12 }}>
          <div className="card-pad row" style={{ gap: 8, paddingBottom: 0 }}><b style={{ flex: 1 }}>Invoices</b>{manage && <button className="btn sm" onClick={() => setDetails(true)}>Billing details</button>}</div>
          {!s.legacy && <div className="card-pad small muted" style={{ paddingTop: 4, paddingBottom: 0 }}>{s.billing_name ? <>Billed to {s.billing_name}{s.billing_gstin && <> · GSTIN {s.billing_gstin}</>}</> : 'Add your business name and GSTIN so they appear on invoices.'}</div>}
          {!b.invoices.length ? <Empty compact icon="🧾" title="No invoices yet">An invoice is made for each payment Razorpay confirms.</Empty> :
            <div className="table-wrap"><table className="t"><thead><tr><th>Invoice</th><th>Plan</th><th>Period</th><th className="right">Amount</th><th className="right">GST</th><th className="right">Total</th><th>Paid</th><th /></tr></thead>
              <tbody>{b.invoices.map((i: any) => <tr key={i.id}><td><b>{i.number}</b></td><td>{i.plan_code}{i.billing_cycle && <span className="muted small"> ({i.billing_cycle})</span>}</td><td className="small">{day(i.period_start)} – {day(i.period_end)}</td>
                <td className="right">{fmtMoney(i.amount)}</td><td className="right">{fmtMoney(i.tax)}</td><td className="right"><b>{fmtMoney(i.total)}</b></td><td className="small">{fmtDateTime(i.paid_at)}</td>
                <td className="right"><button className="btn sm" onClick={() => void api.getFile(`/api/billing/invoices/${i.id}/pdf`, `${i.number}.pdf`)}>⬇ PDF</button></td></tr>)}</tbody></table></div>}
        </div>

        {b.events.length > 0 && <div className="card card-pad"><b>History</b>{b.events.map((e: any, k: number) => <div key={k} className="small" style={{ padding: '3px 0' }}><span className="muted">{fmtDateTime(e.at)}</span> · {e.detail}</div>)}</div>}
        {details && <Details s={s} onClose={() => setDetails(false)} onSaved={() => { setDetails(false); q.reload(); }} />}
      </>;
    }}</Async>
  </>;
}
function Details({ s, onClose, onSaved }: { s: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ billing_name: s.billing_name ?? '', billing_email: s.billing_email ?? '', billing_gstin: s.billing_gstin ?? '', billing_address: s.billing_address ?? '' }); const { run, busy } = useAction();
  return <Modal title="Billing details" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.billing_name.trim().length < 2} onClick={() => void run(async () => { await api.put('/api/billing/details', { ...f, billing_email: f.billing_email || null }); onSaved(); }, 'Saved.')}>Save</button></>}>
    <Field label="Business name (on invoices)"><input className="input" value={f.billing_name} onChange={(e) => setF({ ...f, billing_name: e.target.value })} /></Field>
    <Field label="GSTIN (optional)" hint="15 characters, e.g. 36AABCR1234F1Z5."><input className="input" value={f.billing_gstin} onChange={(e) => setF({ ...f, billing_gstin: e.target.value.toUpperCase().trim() })} /></Field>
    <Field label="Billing e-mail (optional)"><input className="input" type="email" value={f.billing_email} onChange={(e) => setF({ ...f, billing_email: e.target.value })} /></Field>
    <Field label="Address (optional)"><textarea className="input" rows={2} value={f.billing_address} onChange={(e) => setF({ ...f, billing_address: e.target.value })} /></Field>
    <p className="small muted">New invoices use these details; past invoices keep what they had.</p>
  </Modal>;
}
