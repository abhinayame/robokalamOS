import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, Modal, useFetch, useToast } from '../components/ui';
import { KIKO, rupee } from './demoStyle';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const money = (v: number | null | undefined) => (v === null || v === undefined ? '—' : rupee(Math.round(v)));
const CH: Record<string, string> = { instagram: '📸 Instagram', facebook: '📘 Facebook', google: '🔎 Google', whatsapp: '💬 WhatsApp', landing: '🌐 Landing page', referral: '🎁 Referral', school: '🏫 School', website: '🖥 Website', walk_in: '🚶 Walk-in', direct: '➡️ Direct' };

/** Phase 34: from ad to enrolment. Each channel and campaign: enquiries → booked → attended → joined → fees collected, against what was spent. */
export default function CampaignResults() {
  const { can } = useAuth(); const edit = can('crm:manage'); const toast = useToast();
  const [range, setRange] = useState({ from: iso(new Date(Date.now() - 89 * 86_400_000)), to: iso(new Date()) });
  const q = useFetch(() => api.get(`/api/growth/attribution?from=${range.from}&to=${range.to}`).then((r) => r.data as any), [range.from, range.to]);
  const [spend, setSpend] = useState<{ channel: string; campaign: string; month: string; amount: string } | null>(null); const [err, setErr] = useState('');
  const saveSpend = async () => {
    if (!spend) return; setErr('');
    try { await api.put('/api/growth/campaign-spend', { ...spend, amount: Number(spend.amount) || 0 }); toast('Spend saved.'); setSpend(null); q.reload(); } catch (e) { setErr(friendly(e)); }
  };
  return <div className="rkf-admin">
    <div className="rk-toolbar" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>📈 Campaign results</h1>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <input className="rk-input" type="date" aria-label="From" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} style={{ width: 'auto' }} />
        <input className="rk-input" type="date" aria-label="To" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} style={{ width: 'auto' }} />
        {edit && <button className="rk-btn primary sm" onClick={() => setSpend({ channel: 'instagram', campaign: '', month: range.to.slice(0, 7), amount: '' })}>+ Ad spend</button>}
        <Link className="rk-btn ghost sm" to="/growth/pages">🌐 Landing pages</Link></div></div>
    <p className="rk-hint" style={{ marginTop: 0 }}>Every enquiry in these dates, by where it came from (the link's utm_source and utm_campaign, or the landing page). "Collected" is the fees those families have paid since they enquired. Add what you spent on each campaign to see the cost per family who joined and the return on each rupee.</p>
    {err && !spend && <div className="rk-alert bad" style={{ marginBottom: 10 }}>{err}</div>}
    <Async q={q}>{(d: any) => <>
      <div className="rk-tiles" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
        <div className="rk-tile sky"><div className="l">🎯 Enquiries</div><div className="v">{d.totals.leads}</div></div>
        <div className="rk-tile butter"><div className="l">📅 Booked</div><div className="v">{d.totals.booked}</div></div>
        <div className="rk-tile mint"><div className="l">🎒 Joined</div><div className="v">{d.totals.enrolled}</div><div className="s">{d.totals.leads ? Math.round((d.totals.enrolled / d.totals.leads) * 100) : 0}% of enquiries</div></div>
        <div className="rk-tile iris"><div className="l">💰 Collected</div><div className="v">{money(d.totals.collected)}</div></div>
        <div className="rk-tile pink"><div className="l">📣 Spent</div><div className="v">{money(d.totals.spend)}</div><div className="s">{d.totals.return_per_rupee !== null ? `₹${d.totals.return_per_rupee} back per ₹1` : 'Add your ad spend'}</div></div>
      </div>
      {!d.rows.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No enquiries in these dates.</div></div> : <div className="rk-card" style={{ overflowX: 'auto', padding: 0 }}>
        <table className="rk-table"><thead><tr><th>Source</th><th>Campaign</th><th>Enquiries</th><th>Booked</th><th>Came</th><th>Joined</th><th>Days to join</th><th>Collected</th><th>Spent</th><th>Per enquiry</th><th>Per joiner</th><th>Return</th>{edit && <th />}</tr></thead>
          <tbody>{d.rows.map((r: any) => <tr key={`${r.channel}|${r.campaign}`}>
            <td>{CH[r.channel] ?? r.channel}</td><td>{r.campaign ?? <span className="rk-hint">—</span>}</td><td>{r.leads}</td><td>{r.booked}</td><td>{r.attended}</td><td><b>{r.enrolled}</b></td><td>{r.days_to_join ?? '—'}</td>
            <td>{money(r.collected)}</td><td>{r.spend ? money(r.spend) : '—'}</td><td>{money(r.cost_per_lead)}</td><td>{money(r.cost_per_enrolment)}</td>
            <td>{r.return_per_rupee === null ? '—' : <span className={`rk-chip ${r.return_per_rupee >= 1 ? 'ok' : 'warn'}`}>₹{r.return_per_rupee} / ₹1</span>}</td>
            {edit && <td>{r.campaign && <button className="rk-btn ghost xs" onClick={() => setSpend({ channel: r.channel, campaign: r.campaign, month: range.to.slice(0, 7), amount: '' })}>₹ Spend</button>}</td>}</tr>)}</tbody></table></div>}
    </>}</Async>
    <ReferralCard edit={edit} />
    {spend && <Modal title="Ad spend for a campaign" onClose={() => { setSpend(null); setErr(''); }} footer={<><button className="rk-btn ghost sm" onClick={() => setSpend(null)}>Cancel</button><button className="rk-btn primary sm" disabled={!spend.campaign.trim() || !spend.channel.trim()} onClick={() => void saveSpend()}>Save</button></>}>
      <div style={{ display: 'grid', gap: 10 }}>
        <label className="rk-field"><span>Source</span><input className="rk-input" list="rk-channels" value={spend.channel} onChange={(e) => setSpend({ ...spend, channel: e.target.value })} /><datalist id="rk-channels">{Object.keys(CH).map((c) => <option key={c} value={c} />)}</datalist></label>
        <label className="rk-field"><span>Campaign (the utm_campaign in your ad link, or the landing page's link name)</span><input className="rk-input" value={spend.campaign} onChange={(e) => setSpend({ ...spend, campaign: e.target.value })} placeholder="e.g. diwali-reel" /></label>
        <div className="rk-lp-two" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <label className="rk-field"><span>Month</span><input className="rk-input" type="month" value={spend.month} onChange={(e) => setSpend({ ...spend, month: e.target.value })} /></label>
          <label className="rk-field"><span>Amount (₹)</span><input className="rk-input" type="number" min={0} inputMode="numeric" value={spend.amount} onChange={(e) => setSpend({ ...spend, amount: e.target.value })} /></label></div>
        <p className="rk-hint" style={{ margin: 0 }}>Saving again for the same month replaces the amount.</p>
        {err && <div className="rk-alert bad">{err}</div>}
      </div></Modal>}
  </div>;
}

function ReferralCard({ edit }: { edit: boolean }) {
  const toast = useToast(); const q = useFetch(() => api.get('/api/growth/referral-settings').then((r) => r.data as any), []);
  const [text, setText] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { if (q.data) setText(q.data.reward_text ?? ''); }, [q.data]);
  const save = async () => { setErr(''); try { await api.put('/api/growth/referral-settings', { reward_text: text }); toast('Saved.'); q.reload(); } catch (e) { setErr(friendly(e)); } };
  return <div className="rk-card" style={{ marginTop: 16 }}><Async q={q}>{(d: any) => <div style={{ display: 'grid', gap: 10 }}>
    <h2 style={{ margin: 0 }}>🎁 Referrals and reviews from current families</h2>
    <div className="rk-chips" style={{ marginTop: 0 }}><span className="rk-chip grey">Last 90 days:</span><span className="rk-chip grey">👪 {d.last_90_days.invited} friends invited</span><span className="rk-chip ok">🎒 {d.last_90_days.joined} joined</span><span className="rk-chip grey">⭐ {d.last_90_days.review_clicks} families opened the review link</span>{d.last_90_days.workshop_review_clicks > 0 && <span className="rk-chip grey">⭐ {d.last_90_days.workshop_review_clicks} from workshops</span>}</div>
    <label className="rk-field"><span>What a family gets when their friend joins (in words)</span><input className="rk-input" value={text} disabled={!edit} maxLength={120} placeholder={`e.g. ₹500 off your next term (now: "${d.words.reward}")`} onChange={(e) => setText(e.target.value)} /></label>
    <p className="rk-hint" style={{ margin: 0 }}>The friend gets: {d.words.friend_offer} (set in Demo classes → Growth). Used in the WhatsApp messages below and the “Invite a friend” bot.</p>
    {edit && <div><button className="rk-btn primary sm" disabled={text === (d.reward_text ?? '')} onClick={() => void save()}>Save</button></div>}
    {err && <div className="rk-alert bad">{err}</div>}
    <ul className="rk-hint" style={{ margin: 0, paddingLeft: 18 }}>
      <li><b>Invite friends</b> (Reminders → “Referral invite”): parents of students who joined a set number of days ago get their family's invite link, at most twice a year.</li>
      <li><b>Thank the referrer</b> (“Referral reward”): when an invited friend joins, the inviting family is told about their reward.</li>
      <li><b>Google review</b> (“Student review ask”): families whose child has come to enough classes get your review link once.{d.has_review_link ? '' : ' Add your Google review link in Demo classes → Growth first.'}</li>
      <li>Ready-made templates are in Reminders → WhatsApp journey. The <b>Refer a friend</b> and <b>Holiday camp sign-up</b> bots are in WhatsApp bots → New bot.</li>
    </ul>
  </div>}</Async></div>;
}
