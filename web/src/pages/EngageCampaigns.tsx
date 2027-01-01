import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, friendly, qs } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Pager, Stat, Tabs, useAction, useFetch, useToast } from '../components/ui';
import { fmtDate, fmtDateTime, fmtMoney, fmtNum } from '../format';
import { UrlPreview } from '../components/MediaPreview';
import { AreaChart, Donut, Kicker } from '../components/studio';

/** Phase 40: campaigns v2 (Engage → Campaigns): the list, segments, the rate card, the 6-step wizard and each campaign's report. */
type Cond = { field: string; op: string; value?: string | number | null };
type Rules = { match: 'all' | 'any'; conditions: Cond[] };
const STATUS: Record<string, [string, string]> = {
  draft: ['Draft', ''], scheduled: ['Scheduled', 'info'], repeating: ['Repeating', 'info'], running: ['Sending', 'warn'], paused: ['Paused', 'warn'],
  completed: ['Finished', 'ok'], cancelled: ['Cancelled', ''], failed: ['Failed', 'bad'],
};
const StatusChip = ({ s }: { s: string }) => <Badge tone={STATUS[s]?.[1] ?? ''}>{STATUS[s]?.[0] ?? s}</Badge>;
/** '2027-01-01 10:00' → '10:00' when every hour is on one day, else '01/01 10:00' */
const hourLabels = (hs: string[]) => { const one = new Set(hs.map((h) => h.slice(0, 10))).size === 1; return hs.map((h) => (one ? h.slice(11, 16) : `${h.slice(8, 10)}/${h.slice(5, 7)} ${h.slice(11, 16)}`)); };
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const money = (v: number | null | undefined, cur: string | null | undefined) => (v == null || !cur ? '—' : cur === 'INR' ? fmtMoney(v) : `${cur} ${v.toFixed(2)}`);

export function CampaignsTab() {
  const { can } = useAuth();
  const [tab, setTab] = useState<'list' | 'segments' | 'rates' | 'rules'>(() => { const t = new URLSearchParams(window.location.search).get('tab'); return t === 'segments' || t === 'rates' || t === 'rules' ? t : 'list'; });
  return <>
    <Tabs tabs={[{ id: 'list' as const, label: 'Campaigns' }, { id: 'segments' as const, label: 'Segments' }, { id: 'rates' as const, label: 'Rate card' }, { id: 'rules' as const, label: 'Sending rules' }]} value={tab} onChange={setTab} />
    <div style={{ marginTop: 12 }}>{tab === 'list' && <CampaignList manage={can('comms:campaign')} />}{tab === 'segments' && <Segments manage={can('comms:campaign')} />}{tab === 'rates' && <RateCard admin={can('engage:manage')} />}{tab === 'rules' && <SendingRules admin={can('engage:manage')} />}</div>
  </>;
}

function CampaignList({ manage }: { manage: boolean }) {
  const nav = useNavigate(); const [status, setStatus] = useState('');
  const q = useFetch(() => api.get(`/api/engage/campaigns${qs({ status })}`).then((r) => r.data as any[]), [status]);
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
      <select className="input" style={{ width: 180 }} aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Every status</option>{Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
      <div style={{ flex: 1 }} />
      {manage && <button className="btn primary" onClick={() => nav('/engage/campaigns/new')}>＋ New campaign</button>}
    </div>
    <div className="card"><Async q={q}>{(d) => !d.length ? <Empty icon="📣" title="No campaigns yet">A campaign sends an approved template to a segment of your contacts, from one of your numbers, at a pace your number's limit allows.</Empty> :
      <div className="table-wrap"><table className="t">
        <thead><tr><th>Campaign</th><th>Status</th><th>When</th><th className="right">People</th><th className="right">Delivered</th><th className="right">Read</th><th className="right">Clicked*</th><th className="right">Est. cost</th></tr></thead>
        <tbody>{d.map((c) => { const k = c.counts; const acc = k?.accepted ?? 0; return <tr key={c.id}>
          <td><Link to={`/engage/campaigns/${c.id}`}><b>{c.name}</b></Link><div className="muted small">{c.template ?? 'No template yet'}{c.number_label ? ` · ${c.number_label}` : ''}{c.runs ? ` · ${c.runs} run${c.runs === 1 ? '' : 's'}` : ''}</div>{c.waiting_reason && <div className="small" style={{ color: 'var(--warn, #b45309)' }}>{c.waiting_reason}</div>}</td>
          <td><StatusChip s={c.status} /></td>
          <td className="small">{c.status === 'repeating' ? <>Next {fmtDateTime(c.next_run_at)}<div className="muted">{c.recurrence}</div></> : c.send_at && ['draft', 'scheduled'].includes(c.status) ? fmtDateTime(c.send_at) : c.launched_at ? fmtDateTime(c.launched_at) : '—'}</td>
          <td className="right">{fmtNum(c.total_recipients)}{c.skipped ? <div className="muted small">{fmtNum(c.skipped)} skipped</div> : null}</td>
          <td className="right">{k ? <>{fmtNum(k.delivered_total)}<div className="muted small">{pct(k.delivered_total, acc)}</div></> : '—'}</td>
          <td className="right">{k ? <>{fmtNum(k.read)}<div className="muted small">{pct(k.read, acc)}</div></> : '—'}</td>
          <td className="right">{k ? fmtNum(k.clicked) : '—'}</td>
          <td className="right">{money(c.est_cost, c.est_currency)}</td>
        </tr>; })}</tbody></table></div>}</Async></div>
    <p className="muted small">Delivered and read are WhatsApp's own reports. *Clicks are an estimate from tracked links. Costs are estimates from your rate card; Meta bills you directly.</p>
    <MetaPricingNote />
  </>;
}

// ------------------------------------------------------------------ rules editor (segments and the wizard)
const FIELD_OPTS: [string, string][] = [['label', 'Label'], ['list', 'List'], ['city', 'City'], ['email', 'Email'], ['source', 'Source'], ['channel', 'Channel'], ['consent', 'Consent'], ['last_message', 'Last message from them'], ['added', 'Added'], ['campaign', 'An earlier campaign']];
const OPS: Record<string, [string, string][]> = {
  label: [['has', 'has'], ['not_has', 'does not have']], list: [['in', 'is in'], ['not_in', 'is not in']],
  text: [['is', 'is'], ['is_not', 'is not'], ['contains', 'contains'], ['is_set', 'is filled in'], ['not_set', 'is empty']],
  consent: [['is', 'is']], last_message: [['within_days', 'within the last … days'], ['older_than_days', 'more than … days ago'], ['never', 'never']],
  added: [['within_days', 'within the last … days'], ['older_than_days', 'more than … days ago']],
  campaign: [['got', 'received it'], ['not_read', 'received but did not read it'], ['read_no_reply', 'read but did not reply'], ['replied', 'replied to it*'], ['clicked', 'clicked a link in it*']],
  number: [['is', 'is'], ['gt', 'is more than'], ['lt', 'is less than'], ['is_set', 'is filled in'], ['not_set', 'is empty']],
};
const opsFor = (field: string, fields: any[]) => {
  if (field.startsWith('custom.')) { const f = fields.find((x) => `custom.${x.field_key}` === field); return f?.type === 'number' ? OPS.number : OPS.text; }
  return OPS[field] ?? OPS.text;
};
function RulesEditor({ value, onChange }: { value: Rules; onChange: (r: Rules) => void }) {
  const lists = useFetch(() => api.get('/api/engage/lists').then((r) => r.data as any[]), []);
  const fields = useFetch(() => api.get('/api/engage/contact-fields').then((r) => r.data as any[]), []);
  const fs = fields.data ?? [];
  const camps = useFetch(() => api.get('/api/engage/campaigns').then((r) => (r.data as any[]).filter((c) => !['draft', 'scheduled'].includes(c.status))), []);
  const set = (i: number, c: Partial<Cond>) => onChange({ ...value, conditions: value.conditions.map((x, k) => (k === i ? { ...x, ...c } : x)) });
  const noValue = (op: string) => ['is_set', 'not_set', 'never'].includes(op);
  return <div style={{ display: 'grid', gap: 8 }}>
    <div className="row wrap" style={{ gap: 6 }}><span className="small">Contacts who match</span>
      <select className="input" style={{ width: 90 }} aria-label="Match" value={value.match} onChange={(e) => onChange({ ...value, match: e.target.value as Rules['match'] })}><option value="all">all</option><option value="any">any</option></select><span className="small">of these:</span></div>
    {!value.conditions.length && <div className="muted small">No conditions: every WhatsApp contact.</div>}
    {value.conditions.map((c, i) => { const ops = opsFor(c.field, fs); return <div key={i} className="row wrap" style={{ gap: 6 }}>
      <select className="input" style={{ width: 180 }} aria-label="Field" value={c.field} onChange={(e) => { const o = opsFor(e.target.value, fs); set(i, { field: e.target.value, op: o[0][0], value: e.target.value === 'consent' ? 'opted_in' : '' }); }}>
        {FIELD_OPTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}{fs.map((f) => <option key={f.id} value={`custom.${f.field_key}`}>{f.label}</option>)}</select>
      <select className="input" style={{ width: 200 }} aria-label="Condition" value={c.op} onChange={(e) => set(i, { op: e.target.value })}>{ops.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      {!noValue(c.op) && (c.field === 'campaign' ? <select className="input" style={{ width: 240 }} aria-label="Campaign" value={String(c.value ?? '')} onChange={(e) => set(i, { value: e.target.value })}><option value="">Choose a campaign</option>{(camps.data ?? []).map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
        : c.field === 'list' ? <select className="input" style={{ width: 200 }} aria-label="List" value={String(c.value ?? '')} onChange={(e) => set(i, { value: e.target.value })}><option value="">Choose a list</option>{(lists.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.name} ({l.members})</option>)}</select>
        : c.field === 'consent' ? <select className="input" style={{ width: 200 }} aria-label="Consent" value={String(c.value ?? 'opted_in')} onChange={(e) => set(i, { value: e.target.value })}><option value="opted_in">opted in</option><option value="not_opted_out">not opted out</option><option value="opted_out">opted out</option></select>
        : c.field === 'channel' ? <select className="input" style={{ width: 160 }} aria-label="Channel" value={String(c.value ?? '')} onChange={(e) => set(i, { value: e.target.value })}><option value="">Choose</option><option value="whatsapp">WhatsApp</option></select>
        : <input className="input" style={{ width: 180 }} aria-label="Value" type={['within_days', 'older_than_days', 'gt', 'lt'].includes(c.op) ? 'number' : 'text'} value={String(c.value ?? '')} onChange={(e) => set(i, { value: ['within_days', 'older_than_days', 'gt', 'lt'].includes(c.op) ? Number(e.target.value) : e.target.value })} />)}
      <button className="btn sm" aria-label="Remove condition" onClick={() => onChange({ ...value, conditions: value.conditions.filter((_, k) => k !== i) })}>✕</button>
    </div>; })}
    {value.conditions.some((c) => c.field === 'campaign') && <div className="muted small">Received and read are WhatsApp's own reports. *Replies (within 3 days) and clicks are estimates.</div>}
    {value.conditions.length < 20 && <div><button className="btn sm" onClick={() => onChange({ ...value, conditions: [...value.conditions, { field: 'label', op: 'has', value: '' }] })}>＋ Add condition</button></div>}
  </div>;
}
function AudienceCount({ body }: { body: any }) {
  const [d, setD] = useState<any>(null); const [err, setErr] = useState('');
  const key = JSON.stringify(body);
  useEffect(() => { const t = setTimeout(() => { api.post('/api/engage/segments/preview', body).then((r) => { setD(r.data); setErr(''); }).catch((e) => { setD(null); setErr(friendly(e)); }); }, 400); return () => clearTimeout(t); }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div className="err small">{err}</div>;
  if (!d) return <div className="muted small">Counting…</div>;
  return <div className="card card-pad" style={{ background: 'var(--surface-2, #f7f7fb)' }}>
    <div><b>{fmtNum(d.eligible)}</b> can be messaged <span className="muted small">of {fmtNum(d.matched)} who match</span></div>
    <div className="muted small">{[d.skipped.opted_out && `${d.skipped.opted_out} opted out`, d.skipped.no_opt_in && `${d.skipped.no_opt_in} without a recorded opt-in`, d.skipped.invalid_number && `${d.skipped.invalid_number} with an invalid number`].filter(Boolean).join(' · ') || 'Nobody is skipped.'}</div>
    {d.sample.length > 0 && <div className="small" style={{ marginTop: 6 }}>e.g. {d.sample.map((s: any) => `${s.name ?? 'Unnamed'} (${s.phone})`).join(', ')}</div>}
  </div>;
}

function Segments({ manage }: { manage: boolean }) {
  const q = useFetch(() => api.get('/api/engage/segments').then((r) => r.data as any[]), []);
  const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  return <>
    <div className="row" style={{ marginBottom: 12, justifyContent: 'space-between' }}><span className="muted small">A segment is a saved set of rules. It is worked out again each time it is used, so it is always current.</span>
      {manage && <button className="btn primary" onClick={() => setEdit({ name: '', rules: { match: 'all', conditions: [{ field: 'consent', op: 'is', value: 'opted_in' }] } })}>＋ New segment</button>}</div>
    <div className="card"><Async q={q}>{(d) => !d.length ? <Empty compact icon="🎯" title="No segments yet">e.g. "Hyderabad parents, grade 5–8, opted in".</Empty> :
      <div className="table-wrap"><table className="t"><thead><tr><th>Segment</th><th>Rules</th><th>Updated</th><th /></tr></thead>
        <tbody>{d.map((s) => <tr key={s.id}><td><b>{s.name}</b></td><td className="small">{describe(s.rules)}</td><td className="small">{fmtDate(s.updated_at)}</td>
          <td className="right">{manage && <><button className="btn sm" onClick={() => setEdit(s)}>Edit</button> <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete the segment "${s.name}"?`)) void run(async () => { await api.del(`/api/engage/segments/${s.id}`); q.reload(); }, 'Deleted.'); }}>Delete</button></>}</td></tr>)}</tbody></table></div>}</Async></div>
    {edit && <Modal wide title={edit.id ? `Edit ${edit.name}` : 'New segment'} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={busy || edit.name.trim().length < 2} onClick={() => void run(async () => {
      if (edit.id) await api.put(`/api/engage/segments/${edit.id}`, { name: edit.name, rules: edit.rules }); else await api.post('/api/engage/segments', { name: edit.name, rules: edit.rules }); setEdit(null); q.reload(); }, 'Saved.')}>Save</button></>}>
      <div style={{ display: 'grid', gap: 12 }}>
        <Field label="Name"><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Hyderabad parents, opted in" /></Field>
        <RulesEditor value={edit.rules} onChange={(rules) => setEdit({ ...edit, rules })} />
        <AudienceCount body={{ rules: edit.rules, require_opt_in: false }} />
      </div></Modal>}
  </>;
}
function describe(r: Rules) {
  if (!r?.conditions?.length) return 'Every WhatsApp contact';
  return r.conditions.map((c) => c.field === 'campaign' ? `${(OPS.campaign.find(([k]) => k === c.op)?.[1] ?? c.op).replace('*', '')} a campaign` : `${c.field.replace('custom.', '').replace('_', ' ')} ${c.op.replace(/_/g, ' ')}${c.value != null && c.value !== '' ? ` ${String(c.value).length > 30 ? 'a list' : c.value}` : ''}`).join(r.match === 'any' ? ' or ' : ' and ');
}

/** Phase 50: the link to Meta's own pricing page and what the rates in use are based on. Shown wherever costs are. */
export function MetaPricingNote({ compact = false }: { compact?: boolean }) {
  const q = useFetch(() => api.get('/api/engage/pricing').then((r) => r.data as any), []);
  const d = q.data; if (!d) return null; const src = d.source;
  return <div className={compact ? 'small muted' : 'card card-pad small'} style={compact ? { marginTop: 8 } : { marginTop: 12 }}>
    💱 {src?.last_ok_at ? <>Prices are from <b>Meta's {src.currency} rate card</b>, in force from {fmtDate(src.effective_from)}{src.next_effective_from ? <> (Meta has announced new rates from {fmtDate(src.next_effective_from)}; they are used from that day)</> : null}. Last checked with Meta {fmtDateTime(src.last_ok_at)}.</>
      : <>Prices have not been read from Meta yet{d.rates ? '; the rates entered by hand are used' : ''}. Use <b>Rate card → Update from Meta</b>.</>}
    {' '}<a href={d.page_url} target="_blank" rel="noopener noreferrer"><b>Meta's current WhatsApp pricing ↗</b></a>
    <span className="muted"> · Meta charges only for delivered messages and bills you directly; these are estimates.</span>
  </div>;
}

const CAT_LABEL: Record<string, string> = { MARKETING: 'Marketing', UTILITY: 'Utility', AUTHENTICATION: 'Authentication' };
function RateCard({ admin }: { admin: boolean }) {
  const today = new Date().toISOString().slice(0, 10);
  const info = useFetch(() => api.get('/api/engage/pricing').then((r) => r.data as any), []);
  const q = useFetch(() => api.get('/api/engage/rate-cards').then((r) => r.data as any[]), []);
  const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction(); const toast = useToast();
  const [currency, setCurrency] = useState(''); const [find, setFind] = useState('IN'); const [upcoming, setUpcoming] = useState(false);
  const [calc, setCalc] = useState({ country: 'IN', category: 'MARKETING', people: '1000' });
  const cq = useFetch(() => (Number(calc.people) >= 1 ? api.get(`/api/engage/pricing/calc${qs({ country: calc.country, category: calc.category, people: Math.floor(Number(calc.people)) })}`).then((r) => r.data as any) : Promise.resolve(null)), [calc.country, calc.category, calc.people]);
  const src = info.data?.source; const cur = currency || src?.currency || 'INR';
  const names = useMemo(() => new Map<string, string>((info.data?.countries ?? []).map((c: any) => [c.country, c.name])), [info.data]);
  const label = (m: string) => (m === '*' ? 'All other countries' : names.get(m) ? `${names.get(m)} (${m})` : m);
  const sync = () => void run(async () => {
    const r = await api.post('/api/engage/pricing/sync', { currency: cur }); const x = r.data as any; const ind = x.examples?.India;
    toast(`Read Meta's ${x.currency} rate card (in force from ${fmtDate(x.effective_from)}): ${fmtNum(x.rows)} rates saved.${ind ? ` India marketing ${x.currency} ${ind.MARKETING}, utility ${ind.UTILITY} per message.` : ''}`);
    info.reload(); q.reload(); cq.reload();
  });
  const matchesFind = (m: string) => {
    const f = find.trim(); if (!f) return true; if (f === '*') return m === '*';
    if (/^[a-z]{2}$/i.test(f) && (names.has(f.toUpperCase()) || (q.data ?? []).some((r) => r.market === f.toUpperCase()))) return m === f.toUpperCase();
    return label(m).toLowerCase().includes(f.toLowerCase());
  };
  const rows = (q.data ?? []).filter((r) => (upcoming || r.effective_from <= today || r.source === 'manual') && matchesFind(r.market));
  return <>
    <div className="card card-pad" style={{ marginBottom: 12, display: 'grid', gap: 10 }}>
      <div className="row wrap" style={{ justifyContent: 'space-between', gap: 8 }}>
        <div><h3 style={{ margin: 0 }}>Meta's official rates</h3>
          <div className="small muted">Meta publishes its per-message prices as a rate card on its pricing page. Robokalam reads that rate card: no prices are typed into the app.</div></div>
        {admin && <div className="row wrap" style={{ gap: 6 }}>
          <select className="input" style={{ width: 100 }} aria-label="Billing currency" value={cur} onChange={(e) => setCurrency(e.target.value)}>{(info.data?.currencies ?? ['INR']).map((c: string) => <option key={c} value={c}>{c}</option>)}</select>
          <button className="btn primary" disabled={busy} onClick={sync}>⟳ Update from Meta now</button></div>}
      </div>
      {src?.last_error && <div className="banner bad">The last check with Meta ({fmtDateTime(src.last_checked_at)}) failed: {src.last_error} The rates already saved are still used.</div>}
      {src?.last_ok_at ? <div className="small">Using Meta's <b>{src.currency}</b> rate card <b>in force from {fmtDate(src.effective_from)}</b>{src.next_effective_from && <> · Meta has announced new rates from <b>{fmtDate(src.next_effective_from)}</b> (saved, and used automatically from that day)</>} · last read {fmtDateTime(src.last_ok_at)}{src.updated_by_name ? ` by ${src.updated_by_name}` : ' (automatic)'}.</div>
        : <div className="small">Not read from Meta yet. {admin ? 'Pick the currency your WhatsApp account is billed in (see Meta Business Suite → Billing) and click Update from Meta now.' : 'Ask an admin to update it.'}</div>}
      {admin && src && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={!!src.auto_update} onChange={(e) => void run(async () => { await api.put('/api/engage/pricing/settings', { auto_update: e.target.checked }); info.reload(); }, 'Saved.')} /> Check Meta's rate card every day and save any change</label>}
      {(info.data?.manual_overrides ?? []).length > 0 && <div className="banner warn">These rates were typed in by hand and are newer than Meta's, so they are used instead of Meta's: {info.data.manual_overrides.map((m: any) => `${label(m.market)} ${m.category.toLowerCase()} ${m.currency} ${Number(m.price)}`).join(', ')}. Delete them below to use Meta's rates.</div>}
      <div className="small"><a href={info.data?.page_url} target="_blank" rel="noopener noreferrer"><b>Open Meta's current WhatsApp pricing page ↗</b></a> <span className="muted">· Meta charges per delivered template message, by the person's country and the template's category. These are Meta's list rates; at very high monthly volumes Meta lowers utility and authentication rates (volume tiers).</span></div>
    </div>

    <div className="card card-pad" style={{ marginBottom: 12 }}>
      <h3 style={{ marginTop: 0 }}>What will it cost?</h3>
      <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
        <Field label="People"><input className="input" type="number" min="1" style={{ width: 130 }} value={calc.people} onChange={(e) => setCalc({ ...calc, people: e.target.value })} /></Field>
        <Field label="Their country"><select className="input" style={{ width: 230 }} value={calc.country} onChange={(e) => setCalc({ ...calc, country: e.target.value })}>
          {!names.has('IN') && <option value="IN">India (IN)</option>}{(info.data?.countries ?? []).map((c: any) => <option key={c.country} value={c.country}>{c.name} ({c.country})</option>)}<option value="*">Any other country</option></select></Field>
        <Field label="Template category"><select className="input" style={{ width: 160 }} value={calc.category} onChange={(e) => setCalc({ ...calc, category: e.target.value })}>{Object.entries(CAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <div style={{ paddingBottom: 6 }}>{cq.data?.rate != null ? <div><div style={{ fontSize: 24, fontWeight: 800 }}>{money(cq.data.amount, cq.data.currency)}</div>
          <div className="small muted">{fmtNum(cq.data.people)} × {cq.data.currency} {cq.data.rate} per delivered message{cq.data.effective_from ? ` · rate in force from ${fmtDate(cq.data.effective_from)}` : ''}{cq.data.source === 'manual' ? ' · typed in by hand' : cq.data.source === 'meta' ? " · Meta's rate card" : ''}</div></div>
          : cq.data ? <span className="muted small">No rate yet for that country and category.</span> : null}</div>
      </div>
    </div>

    <div className="card"><div className="card-pad row wrap" style={{ justifyContent: 'space-between', gap: 8, paddingBottom: 0 }}><h3 style={{ margin: 0 }}>Rates</h3>
      <div className="row wrap" style={{ gap: 8 }}>
        <input className="input" style={{ width: 200 }} placeholder="Country or code (IN, AE…)" aria-label="Find a country" value={find} onChange={(e) => setFind(e.target.value)} />
        <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={upcoming} onChange={(e) => setUpcoming(e.target.checked)} /> Show older and upcoming</label>
        {admin && <button className="btn sm" onClick={() => setEdit({ market: 'IN', category: 'MARKETING', price: '', currency: cur, effective_from: today, note: '' })}>＋ Add a rate by hand</button>}</div></div>
      <Async q={q}>{() => !rows.length ? <Empty compact icon="💱" title={q.data?.length ? 'No rates match' : 'No rates yet'}>{q.data?.length ? 'Clear the search to see every country.' : 'Click "Update from Meta now" to read Meta\'s rate card.'}</Empty> :
        <div className="table-wrap"><table className="t"><thead><tr><th>Country</th><th>Category</th><th className="right">Per delivered message</th><th>In force from</th><th>Source</th><th /></tr></thead>
          <tbody>{rows.slice(0, 150).map((r) => <tr key={r.id}><td>{label(r.market)}</td><td>{CAT_LABEL[r.category] ?? r.category.toLowerCase()}</td><td className="right">{r.currency} {Number(r.price).toFixed(4)}</td><td className="small">{fmtDate(r.effective_from)}{r.effective_from > today && <> <Badge tone="info">upcoming</Badge></>}</td>
            <td className="small muted">{r.source === 'meta' ? <Badge tone="ok">Meta</Badge> : <Badge>typed in</Badge>} {r.note ?? ''}</td>
            <td className="right">{admin && r.source !== 'meta' && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm('Delete this rate?')) void run(async () => { await api.del(`/api/engage/rate-cards/${r.id}`); q.reload(); info.reload(); }, 'Deleted.'); }}>Delete</button>}</td></tr>)}</tbody></table>
          {rows.length > 150 && <p className="small muted card-pad">Showing 150 of {fmtNum(rows.length)}. Search for a country to narrow it down.</p>}</div>}</Async></div>
    {edit && <Modal title="Add a rate by hand" onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={busy || edit.price === ''} onClick={() => void run(async () => { await api.post('/api/engage/rate-cards', { ...edit, price: Number(edit.price), note: edit.note || null }); setEdit(null); q.reload(); info.reload(); }, 'Saved.')}>Save</button></>}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div className="banner warn small">Only for a price Meta agreed with you separately, or a provider's price. A rate typed in here is used instead of Meta's from its date on.</div>
        <Field label="Country" hint="Two-letter code (IN, AE, US…), or * for every other country."><input className="input" value={edit.market} onChange={(e) => setEdit({ ...edit, market: e.target.value.toUpperCase() })} maxLength={2} /></Field>
        <Field label="Category"><select className="input" value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}><option value="MARKETING">Marketing</option><option value="UTILITY">Utility</option><option value="AUTHENTICATION">Authentication</option></select></Field>
        <div className="row" style={{ gap: 8 }}><Field label="Price per delivered message"><input className="input" type="number" step="0.0001" min="0" value={edit.price} onChange={(e) => setEdit({ ...edit, price: e.target.value })} /></Field>
          <Field label="Currency"><input className="input" value={edit.currency} maxLength={3} onChange={(e) => setEdit({ ...edit, currency: e.target.value.toUpperCase() })} /></Field></div>
        <Field label="In force from"><input className="input" type="date" value={edit.effective_from} onChange={(e) => setEdit({ ...edit, effective_from: e.target.value })} /></Field>
        <Field label="Note" hint="e.g. where the rate came from."><input className="input" value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field>
      </div></Modal>}
  </>;
}

// ------------------------------------------------------------------ the wizard
const STEPS = ['Basics', 'Audience', 'Message', 'Schedule', 'Review', 'Launch'] as const;
const toLocal = (iso: string | null, tz: string) => {
  if (!iso) return '';
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const g = (t: string) => f.find((p) => p.type === t)!.value; return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;
};
const TZS = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Riyadh', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney', 'UTC'];
const FIELD_CHOICES: [string, string][] = [['first_name', 'First name'], ['name', 'Full name'], ['city', 'City'], ['email', 'Email'], ['phone', 'Phone']];

export function CampaignWizard() {
  const { id } = useParams(); const nav = useNavigate(); const toast = useToast(); const { me } = useAuth(); const loc = useLocation();
  // The first save moves a new campaign to its own /edit address, which mounts this page afresh: the step to open on travels with it.
  const [step, setStep] = useState<number>(() => Math.min(5, Math.max(0, Number((loc.state as { step?: number } | null)?.step) || 0))); const [cid, setCid] = useState<string | null>(id ?? null);
  // Phase 51: "Follow up" on a report opens the wizard with the audience already set (e.g. read but did not reply)
  const [sp] = useSearchParams(); const rt = !id && /^[0-9a-f-]{36}$/.test(sp.get('retarget') ?? '') && OPS.campaign.some(([k]) => k === sp.get('who')) ? { id: sp.get('retarget')!, who: sp.get('who')! } : null;
  const [s, setS] = useState<any>({ name: rt ? `Follow-up: ${(sp.get('name') ?? '').slice(0, 100)}`.replace(/: $/, '') : '', connection_id: '', template_id: '', params: [], extra: {}, audience: { mode: 'rules', segment_id: '', rules: { match: 'all', conditions: [...(rt ? [{ field: 'campaign', op: rt.who, value: rt.id }] : []), { field: 'consent', op: 'is', value: 'opted_in' }] }, require_opt_in: true },
    when: 'now', send_at_local: '', timezone: (me as any)?.org?.timezone ?? 'Asia/Kolkata', recurrence: 'none', repeat_until_local: '', rate_per_minute: 60, track_links: true });
  const conns = useFetch(() => api.get('/api/engage/connections').then((r) => (r.data.connections as any[]).filter((c) => c.status !== 'disconnected')), []);
  const tpls = useFetch(() => api.get('/api/engage/templates').then((r) => r.data as any[]), []);
  const segs = useFetch(() => api.get('/api/engage/segments').then((r) => r.data as any[]), []);
  const fields = useFetch(() => api.get('/api/engage/contact-fields').then((r) => r.data as any[]), []);
  const [loaded, setLoaded] = useState(!id);
  useEffect(() => { if (!id) return; api.get(`/api/engage/campaigns/${id}`).then((r) => { const c = r.data;
    if (c.status !== 'draft') { nav(`/engage/campaigns/${id}`, { replace: true }); return; }
    const a = c.audience ?? {}; setS({ name: c.name, connection_id: c.connection_id ?? '', template_id: c.template_id ?? '', params: c.params ?? [], extra: c.extra ?? {},
      audience: { mode: a.segment_id ? 'segment' : 'rules', segment_id: a.segment_id ?? '', rules: a.rules ?? { match: 'all', conditions: [] }, require_opt_in: a.require_opt_in ?? true },
      when: c.send_at ? 'later' : 'now', send_at_local: toLocal(c.send_at, c.timezone), timezone: c.timezone, recurrence: c.recurrence, repeat_until_local: toLocal(c.repeat_until, c.timezone), rate_per_minute: c.rate_per_minute, track_links: !!c.track_links });
    setLoaded(true); }).catch((e) => toast(friendly(e), 'err')); }, [id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const conn = (conns.data ?? []).find((c) => c.id === s.connection_id);
  const usable = (tpls.data ?? []).filter((t) => t.status === 'active' && (!t.meta_status || t.meta_status === 'APPROVED') && t.connection_id && (!conn || t.connection_id === conn.id || (conns.data ?? []).find((c) => c.id === t.connection_id)?.waba_id === conn.waba_id));
  const tpl = (tpls.data ?? []).find((t) => t.id === s.template_id);
  const need = useMemo(() => {
    const comps: any[] = tpl?.components ?? []; const h = comps.find((x) => String(x.type).toUpperCase() === 'HEADER'); const btns = (comps.find((x) => String(x.type).toUpperCase() === 'BUTTONS')?.buttons ?? []) as any[];
    return { body: (tpl?.variable_names ?? []).length as number, media: h && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(h.format).toUpperCase()) ? String(h.format).toLowerCase() : null, buttons: btns.filter((b) => String(b.type).toUpperCase() === 'URL' && /\{\{1\}\}/.test(String(b.url ?? ''))) };
  }, [tpl]);
  useEffect(() => { if (tpl && s.params.length !== need.body) setS((x: any) => ({ ...x, params: Array.from({ length: need.body }, (_, i) => x.params[i] ?? { type: 'text', value: '' }) })); }, [tpl?.id, need.body]);   // eslint-disable-line react-hooks/exhaustive-deps
  const body = () => ({ name: s.name.trim(), connection_id: s.connection_id || null, template_id: s.template_id || null,
    params: s.params.map((p: any) => ({ type: p.type, value: String(p.value ?? '').trim(), ...(p.type === 'field' ? { fallback: p.fallback || null } : {}) })),
    extra: { header_url: s.extra?.header_url || null, button_suffix: need.buttons.length ? s.extra?.button_suffix ?? [] : null },
    audience: s.audience.mode === 'segment' ? { segment_id: s.audience.segment_id || null, require_opt_in: s.audience.require_opt_in } : { rules: s.audience.rules, require_opt_in: s.audience.require_opt_in },
    send_at_local: s.when === 'later' || s.recurrence !== 'none' ? s.send_at_local || null : null, timezone: s.timezone, recurrence: s.recurrence, repeat_until_local: s.recurrence !== 'none' ? s.repeat_until_local || null : null,
    rate_per_minute: Number(s.rate_per_minute) || 60, track_links: s.track_links });
  const { busy, run } = useAction();
  const save = async () => { if (cid) await api.put(`/api/engage/campaigns/${cid}`, body()); else { const r = await api.post('/api/engage/campaigns', body()); setCid(r.data.id); nav(`/engage/campaigns/${r.data.id}/edit`, { replace: true, state: { step: step + 1 } }); return r.data.id as string; } return cid; };
  const [rev, setRev] = useState<any>(null); const [testTo, setTestTo] = useState(''); const [agree, setAgree] = useState(false);
  const next = () => void run(async () => {
    if (step === 0 && (s.name.trim().length < 2 || !s.connection_id)) throw new Error('Give the campaign a name and choose a number.');
    if (step === 2 && !s.template_id) throw new Error('Choose a template.');
    const id2 = await save();
    if (step === 3) setRev((await api.post(`/api/engage/campaigns/${id2}/review`, {})).data);
    setStep(step + 1);
  });
  const preview = (tpl?.body_preview ?? '').replace(/\{\{(\d+)\}\}/g, (_: string, n: string) => { const p = s.params[Number(n) - 1]; if (!p || !p.value) return `{{${n}}}`; return p.type === 'field' ? `[${FIELD_CHOICES.find(([k]) => k === p.value)?.[1] ?? p.value.replace('custom.', '')}]` : p.value; });
  if (!loaded) return <div className="card card-pad muted">Loading…</div>;
  return <>
    <PageHead title={cid ? `Campaign: ${s.name || 'draft'}` : 'New campaign'} sub="Six steps. Nothing is sent until you launch it on the last step." actions={<Link className="btn" to="/engage/campaigns">Back to campaigns</Link>} />
    <ol className="row wrap" aria-label="Steps" style={{ gap: 6, listStyle: 'none', padding: 0, margin: '0 0 12px' }}>{STEPS.map((l, i) => <li key={l}><button className={`btn sm ${i === step ? 'primary' : ''}`} aria-current={i === step ? 'step' : undefined} disabled={i > step || busy} onClick={() => setStep(i)}>{i + 1}. {l}</button></li>)}</ol>
    <div className="card card-pad" style={{ display: 'grid', gap: 12 }}>
      {step === 0 && <>
        <Field label="Campaign name"><input className="input" value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} placeholder="e.g. Diwali robotics camp" maxLength={160} /></Field>
        <Field label="Send from" hint="One of your connected WhatsApp numbers. Its daily messaging limit decides how many people can be reached per day.">
          <select className="input" value={s.connection_id} onChange={(e) => setS({ ...s, connection_id: e.target.value, template_id: '' })}><option value="">Choose a number</option>{(conns.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.label} {c.display_phone ? `(${c.display_phone})` : ''} · {c.messaging_tier ? c.messaging_tier.replace('TIER_', '') + '/day' : 'limit not reported'}{c.quality_rating ? ` · ${c.quality_rating.toLowerCase()}` : ''}</option>)}</select></Field>
        {conns.data && !conns.data.length && <div className="banner warn">No number is connected. <Link to="/engage/numbers">Connect one in Numbers</Link>.</div>}
      </>}
      {step === 1 && <>
        <div className="row" style={{ gap: 12 }}><label className="row" style={{ gap: 6 }}><input type="radio" checked={s.audience.mode === 'rules'} onChange={() => setS({ ...s, audience: { ...s.audience, mode: 'rules' } })} />Pick with rules</label>
          <label className="row" style={{ gap: 6 }}><input type="radio" checked={s.audience.mode === 'segment'} onChange={() => setS({ ...s, audience: { ...s.audience, mode: 'segment' } })} disabled={!(segs.data ?? []).length} />A saved segment{!(segs.data ?? []).length && <span className="muted small"> (none yet)</span>}</label></div>
        {s.audience.mode === 'segment' ? <Field label="Segment"><select className="input" value={s.audience.segment_id} onChange={(e) => setS({ ...s, audience: { ...s.audience, segment_id: e.target.value } })}><option value="">Choose</option>{(segs.data ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
          : <RulesEditor value={s.audience.rules} onChange={(rules) => setS({ ...s, audience: { ...s.audience, rules } })} />}
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={s.audience.require_opt_in} onChange={(e) => setS({ ...s, audience: { ...s.audience, require_opt_in: e.target.checked } })} />Only people with a recorded opt-in <span className="muted small">(recommended; WhatsApp requires opt-in for business-initiated messages)</span></label>
        <AudienceCount body={s.audience.mode === 'segment' ? { segment_id: s.audience.segment_id || null, require_opt_in: s.audience.require_opt_in } : { rules: s.audience.rules, require_opt_in: s.audience.require_opt_in }} />
        <p className="muted small" style={{ margin: 0 }}>People who opted out are never messaged, whatever the rules say.</p>
      </>}
      {step === 2 && <>
        <Field label="Template" hint="Approved templates of this number's WhatsApp Business account."><select className="input" value={s.template_id} onChange={(e) => setS({ ...s, template_id: e.target.value, params: [] })}><option value="">Choose a template</option>{usable.map((t) => <option key={t.id} value={t.id}>{t.name} · {String(t.category ?? '').toLowerCase()} · {t.language}</option>)}</select></Field>
        {!usable.length && <div className="banner warn">No approved template for this number. <Link to="/engage/templates">Create or sync templates</Link>.</div>}
        {tpl && <>
          {s.params.map((p: any, i: number) => <div key={i} className="row wrap" style={{ gap: 6, alignItems: 'end' }}>
            <Field label={`{{${i + 1}}}`}><select className="input" style={{ width: 150 }} value={p.type} onChange={(e) => setS({ ...s, params: s.params.map((x: any, k: number) => (k === i ? { type: e.target.value, value: e.target.value === 'field' ? 'first_name' : '', fallback: e.target.value === 'field' ? 'there' : undefined } : x)) })}><option value="text">Fixed text</option><option value="field">Contact field</option><option value="link">Link (tracked)</option></select></Field>
            {p.type === 'field' ? <><select className="input" style={{ width: 170 }} aria-label="Field" value={p.value} onChange={(e) => setS({ ...s, params: s.params.map((x: any, k: number) => (k === i ? { ...x, value: e.target.value } : x)) })}>{FIELD_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}{(fields.data ?? []).map((f) => <option key={f.id} value={`custom.${f.field_key}`}>{f.label}</option>)}</select>
              <input className="input" style={{ width: 160 }} aria-label="If empty" placeholder="If empty, use…" value={p.fallback ?? ''} onChange={(e) => setS({ ...s, params: s.params.map((x: any, k: number) => (k === i ? { ...x, fallback: e.target.value } : x)) })} /></>
              : <input className="input" style={{ flex: 1, minWidth: 200 }} aria-label={`Value ${i + 1}`} placeholder={p.type === 'link' ? 'https://…' : 'Text'} value={p.value} onChange={(e) => setS({ ...s, params: s.params.map((x: any, k: number) => (k === i ? { ...x, value: e.target.value } : x)) })} />}
          </div>)}
          {need.media && <Field label={`Header ${need.media}`} hint={`A public https link to the ${need.media}.`}><input className="input" value={s.extra?.header_url ?? ''} onChange={(e) => setS({ ...s, extra: { ...s.extra, header_url: e.target.value } })} /><UrlPreview url={s.extra?.header_url} kind={need.media} /></Field>}
          {need.buttons.map((b: any, k: number) => <Field key={k} label={`Button "${b.text}": end of the link`} hint={b.url}><input className="input" value={s.extra?.button_suffix?.[k] ?? ''} onChange={(e) => { const a = [...(s.extra?.button_suffix ?? [])]; a[k] = e.target.value; setS({ ...s, extra: { ...s.extra, button_suffix: a } }); }} /></Field>)}
          <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={s.track_links} onChange={(e) => setS({ ...s, track_links: e.target.checked })} />Track clicks on links <span className="muted small">(each person gets their own short link; counts are an estimate)</span></label>
          <div><div className="small muted">Preview</div><div style={{ whiteSpace: 'pre-wrap', background: '#e7f8dc', borderRadius: 10, padding: '10px 12px', maxWidth: 420 }}>{preview}</div></div>
        </>}
      </>}
      {step === 3 && <>
        <div className="row wrap" style={{ gap: 12 }}><label className="row" style={{ gap: 6 }}><input type="radio" checked={s.when === 'now' && s.recurrence === 'none'} onChange={() => setS({ ...s, when: 'now', recurrence: 'none' })} />Send when I launch it</label>
          <label className="row" style={{ gap: 6 }}><input type="radio" checked={s.when === 'later' || s.recurrence !== 'none'} onChange={() => setS({ ...s, when: 'later' })} />At a set time</label></div>
        {(s.when === 'later' || s.recurrence !== 'none') && <div className="row wrap" style={{ gap: 8 }}>
          <Field label="Date and time"><input className="input" type="datetime-local" value={s.send_at_local} onChange={(e) => setS({ ...s, send_at_local: e.target.value })} /></Field>
          <Field label="Time zone"><select className="input" value={s.timezone} onChange={(e) => setS({ ...s, timezone: e.target.value })}>{[...new Set([s.timezone, ...TZS])].map((z) => <option key={z} value={z}>{z}</option>)}</select></Field>
          <Field label="Repeat"><select className="input" value={s.recurrence} onChange={(e) => setS({ ...s, recurrence: e.target.value, when: 'later' })}><option value="none">Once</option><option value="daily">Every day</option><option value="weekly">Every week</option><option value="monthly">Every month</option></select></Field>
          {s.recurrence !== 'none' && <Field label="Repeat until" hint="Optional."><input className="input" type="datetime-local" value={s.repeat_until_local} onChange={(e) => setS({ ...s, repeat_until_local: e.target.value })} /></Field>}
        </div>}
        {s.recurrence !== 'none' && <p className="muted small" style={{ margin: 0 }}>Each time it repeats, the audience is worked out again and the run gets its own report.</p>}
        <Field label="Messages per minute" hint="Slower sending is gentler on a new number. It never goes past the number's daily limit as Meta reports it; the rest waits for the next day automatically."><input className="input" type="number" min={1} max={6000} style={{ width: 140 }} value={s.rate_per_minute} onChange={(e) => setS({ ...s, rate_per_minute: e.target.value })} /></Field>
      </>}
      {step === 4 && rev && <ReviewPanel rev={rev} />}
      {step === 4 && <div className="row wrap" style={{ gap: 6, alignItems: 'end' }}><Field label="Send a test to" hint="Uses the template and values exactly as set (links untracked)."><input className="input" style={{ width: 200 }} value={testTo} placeholder="+91 98765 43210" onChange={(e) => setTestTo(e.target.value)} /></Field>
        <button className="btn" disabled={busy || testTo.trim().length < 8} onClick={() => void run(() => api.post(`/api/engage/campaigns/${cid}/test`, { phone: testTo }), 'Test sent. Check the phone.')}>Send test</button></div>}
      {step === 5 && rev && <>
        <div className="banner warn">This sends a WhatsApp template to <b>{fmtNum(rev.recipients)}</b> {rev.recipients === 1 ? 'person' : 'people'}{s.recurrence !== 'none' ? ` (${s.recurrence}, worked out again each time)` : ''}{s.when === 'later' && s.send_at_local ? ` from ${s.send_at_local.replace('T', ' ')} (${s.timezone})` : ' now'}. Estimated cost: {money(rev.cost.amount, rev.cost.currency)}.</div>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />I confirm these people agreed to hear from us on WhatsApp and the message follows WhatsApp's policies.</label>
        {rev.problems.length > 0 && <div className="err">{rev.problems[0]}</div>}
        <div><button className="btn primary" disabled={busy || !agree || rev.problems.length > 0} onClick={() => void run(async () => {
          const r = await api.post(`/api/engage/campaigns/${cid}/launch`, { confirm: true, expected_recipients: rev.recipients }); toast(r.data.status === 'running' ? 'Sending has started.' : r.data.status === 'scheduled' ? 'Scheduled.' : 'Repeating campaign set up.'); nav(`/engage/campaigns/${cid}`);
        })}>🚀 Launch</button></div>
      </>}
      <div className="row" style={{ justifyContent: 'space-between', borderTop: '1px solid var(--border, #eee)', paddingTop: 12 }}>
        <button className="btn" disabled={step === 0 || busy} onClick={() => setStep(step - 1)}>← Back</button>
        {step < 5 && <button className="btn primary" disabled={busy || (step === 4 && (!rev || rev.problems.length > 0))} onClick={step === 4 ? () => setStep(5) : next}>{step === 3 ? 'Save and review →' : step === 4 ? 'Continue →' : 'Save and continue →'}</button>}
      </div>
    </div>
  </>;
}
function ReviewPanel({ rev }: { rev: any }) {
  return <div style={{ display: 'grid', gap: 10 }}>
    {rev.problems.map((p: string) => <div key={p} className="err">⚠ {p}</div>)}
    {rev.warnings.map((p: string) => <div key={p} className="banner warn">{p}</div>)}
    <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
      <Stat label="Will receive it" value={fmtNum(rev.recipients)} sub={`${fmtNum(rev.matched)} match the audience`} icon="users" />
      <Stat label="Skipped" value={fmtNum((rev.skipped?.opted_out ?? 0) + (rev.skipped?.no_opt_in ?? 0) + (rev.skipped?.invalid_number ?? 0))} sub={rev.skipped ? `${rev.skipped.opted_out} opted out · ${rev.skipped.no_opt_in} no opt-in` : undefined} icon="shield" />
      <Stat label="Estimated cost" value={money(rev.cost.amount, rev.cost.currency)} sub={rev.cost.category ? rev.cost.category.toLowerCase() : undefined} icon="wallet" />
      <Stat label="Daily limit" value={rev.limit?.daily_limit ? fmtNum(rev.limit.daily_limit) : rev.limit ? 'Unlimited' : '—'} sub={rev.limit ? `${fmtNum(rev.limit.used_last_24h)} used in 24 h${rev.limit.assumed ? ' · assumed until Meta reports it' : ''}` : undefined} icon="clock" />
    </div>
    {rev.send_rules && (rev.send_rules.frequency_cap > 0 || rev.send_rules.meta_limited > 0) && <div className="small">
      <b>{fmtNum(rev.send_rules.will_send)}</b> will actually be sent: {[rev.send_rules.frequency_cap && `${fmtNum(rev.send_rules.frequency_cap)} at your limit of ${rev.send_rules.cap} marketing message(s) in ${rev.send_rules.cap_days} days`, rev.send_rules.meta_limited && `${fmtNum(rev.send_rules.meta_limited)} recently limited by Meta`].filter(Boolean).join(' · ')} are left out. The cost estimate covers only those sent.</div>}
    <div className="muted small">{rev.cost.note}</div>
    <MetaPricingNote compact />
    {rev.cost.by_market.length > 0 && <div className="table-wrap"><table className="t"><thead><tr><th>Country</th><th className="right">People</th><th className="right">Rate</th><th className="right">Cost</th></tr></thead><tbody>{rev.cost.by_market.map((m: any) => <tr key={m.market}><td>{m.market === '*' ? 'Other countries' : m.market}</td><td className="right">{fmtNum(m.people)}</td><td className="right">{m.rate == null ? 'no rate' : `${m.currency} ${m.rate} each`}</td><td className="right">{m.amount == null ? '—' : `${m.currency} ${m.amount}`}</td></tr>)}</tbody></table></div>}
    {rev.sample.length > 0 && <div><div className="small muted">How it reads for the first few people</div>{rev.sample.map((x: any) => <div key={x.phone} className="small">• {x.name ?? 'Unnamed'} ({x.phone}): {x.params.join(' · ') || '(no values)'}</div>)}</div>}
  </div>;
}

const SKIP_LABEL: Record<string, string> = { opted_out: 'opted out', frequency_cap: 'frequency cap reached', meta_limited: 'limited by Meta (marketing)' };
// ------------------------------------------------------------------ the report
export function CampaignReport() {
  const { id } = useParams(); const nav = useNavigate(); const { can } = useAuth(); const manage = can('comms:campaign');
  const q = useFetch(() => api.get(`/api/engage/campaigns/${id}`).then((r) => r.data), [id]);
  const [filter, setFilter] = useState(''); const [page, setPage] = useState(1); const [metric, setMetric] = useState('read');
  const rec = useFetch(() => api.get(`/api/engage/campaigns/${id}/recipients${qs({ status: filter, page })}`), [id, filter, page]);
  const { busy, run } = useAction();
  useEffect(() => { if (!q.data || !['running', 'scheduled'].includes(q.data.status)) return; const t = setInterval(() => { q.reload(); rec.reload(); }, 10_000); return () => clearInterval(t); }, [q.data?.status]);   // eslint-disable-line react-hooks/exhaustive-deps
  const act = (path: string, msg: string, ask?: string) => { if (ask && !confirm(ask)) return; void run(async () => { const r = await api.post(`/api/engage/campaigns/${id}/${path}`, {}); q.reload(); rec.reload(); return r; }, msg); };
  return <Async q={q}>{(c: any) => { const k = c.counts ?? { accepted: 0, delivered_total: 0, read: 0, failed: 0, pending: 0, sending: 0, sent: 0, skipped: 0, cancelled: 0, clicked: 0 }; const acc = k.accepted;
    return <>
      <PageHead title={c.name} sub={<><StatusChip s={c.status} /> {c.template?.name ?? ''}{c.number ? ` · from ${c.number.label}` : ''}{c.parent_id ? <> · <Link to={`/engage/campaigns/${c.parent_id}`}>part of a repeating campaign</Link></> : ''}</>}
        actions={<div className="row wrap" style={{ gap: 6 }}>
          <Link className="btn" to="/engage/campaigns">All campaigns</Link>
          {manage && c.status === 'draft' && <button className="btn primary" onClick={() => nav(`/engage/campaigns/${id}/edit`)}>Continue setting up</button>}
          {manage && ['running', 'scheduled', 'repeating'].includes(c.status) && <button className="btn" disabled={busy} onClick={() => act('pause', 'Paused.')}>⏸ Pause</button>}
          {manage && c.status === 'paused' && <button className="btn primary" disabled={busy} onClick={() => act('resume', 'Resumed.')}>▶ Resume</button>}
          {manage && ['running', 'scheduled', 'repeating', 'paused'].includes(c.status) && <button className="btn danger" disabled={busy} onClick={() => act('cancel', 'Cancelled.', 'Cancel this campaign? Messages not yet sent will not be sent.')}>Cancel</button>}
          {manage && ['completed', 'failed'].includes(c.status) && k.failed > 0 && <button className="btn" disabled={busy} onClick={() => act('retry-failed', 'Queued again.')}>↻ Retry failed</button>}
          {manage && <button className="btn" disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/engage/campaigns/${id}/duplicate`, {}); nav(`/engage/campaigns/${r.data.id}/edit`); })}>Duplicate</button>}
          {manage && c.status !== 'draft' && <button className="btn" disabled={busy} onClick={() => void run(() => api.getFile(`/api/engage/campaigns/${id}/export.csv`, `campaign-${String(id).slice(0, 8)}.csv`))}>⬇ Export CSV</button>}
        </div>} />
      {c.waiting_reason && <div className="banner warn" style={{ marginBottom: 12 }}>{c.waiting_reason}</div>}
      {c.status === 'scheduled' && <div className="banner warn" style={{ marginBottom: 12 }}>Starts {fmtDateTime(c.send_at)} ({c.timezone}). The audience is worked out at that moment.</div>}
      {c.status === 'repeating' && <div className="banner warn" style={{ marginBottom: 12 }}>Repeats {c.recurrence}. Next run {fmtDateTime(c.next_run_at)} ({c.timezone}){c.repeat_until ? `, until ${fmtDateTime(c.repeat_until)}` : ''}.</div>}
      {c.status !== 'draft' && (() => {
        const total = c.total_recipients || 0; const sentBase = acc + k.failed;
        // WhatsApp's own statuses first; clicked and replied are estimates and are marked so
        const steps: { id: string; label: string; icon: string; n: number; of: number; filter?: string; est?: boolean }[] = [
          { id: 'all', label: 'Overview', icon: '▦', n: total, of: total, filter: '' },
          { id: 'sent', label: 'Sent', icon: '✓', n: acc, of: total },
          { id: 'delivered', label: 'Delivered', icon: '✓✓', n: k.delivered_total, of: acc },
          { id: 'read', label: 'Read', icon: '✓✓', n: k.read, of: acc, filter: 'read' },
          { id: 'clicked', label: 'Clicked', icon: '👆', n: c.engagement.clicked, of: k.delivered_total, filter: 'clicked', est: true },
          { id: 'replied', label: 'Replied', icon: '↩', n: c.engagement.replied, of: acc, est: true },
          { id: 'failed', label: 'Failed', icon: '!', n: k.failed, of: sentBase, filter: 'failed' },
        ];
        const cur = steps.find((x) => x.id === metric) ?? steps[3]!;
        const share = (x: typeof cur) => (x.of ? x.n / x.of : null);
        const pick = (x: typeof cur) => { setMetric(x.id); if (x.filter !== undefined) { setFilter(x.filter); setPage(1); } };
        const secs = c.launched_at && c.finished_at ? Math.max(0, Math.round((new Date(c.finished_at).getTime() - new Date(c.launched_at).getTime()) / 1000)) : null;
        const dur = secs == null ? null : `${Math.floor(secs / 3600)}:${String(Math.floor((secs % 3600) / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
        return <>
          <div className="funnel-strip" role="tablist" aria-label="Campaign results">
            {steps.map((x) => <button key={x.id} type="button" role="tab" aria-selected={cur.id === x.id} className={cur.id === x.id ? 'on' : ''} onClick={() => pick(x)} title={x.filter !== undefined ? 'Show these people below' : undefined}>
              <b>{x.id === 'all' ? '100%' : share(x) == null ? '—' : `${Math.round(share(x)! * 100)}%`}<small>({fmtNum(x.n)})</small></b>
              <span className="lb"><span aria-hidden>{x.icon}</span>{x.label}{x.est && <span className="est">EST.</span>}</span></button>)}
          </div>
          <div className={`st-report-top${c.template?.body_preview ? '' : ' solo'}`}>
            {c.template?.body_preview && <div style={{ padding: '6px 4px' }}><div className="wa-bubble" aria-label="Message sent">{c.template.body_preview}<span className="time">{c.launched_at ? new Date(c.launched_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''}</span></div>
              <div className="muted small" style={{ marginTop: 8 }}>Template <b>{c.template.name}</b> · {String(c.template.category ?? '').toLowerCase()}{c.number ? ` · from ${c.number.label}` : ''}</div></div>}
            <div className="card st-track st-detail">
              <div className="st-facts" style={{ marginTop: 0 }}>
                <div><Kicker>Campaign name</Kicker><div>{c.name}</div></div>
                <div><Kicker>Sent on</Kicker><div>{c.launched_at ? fmtDateTime(c.launched_at) : '—'}</div></div>
                <div><Kicker>Estimated cost</Kicker><div>{money(c.cost.delivered_estimate ?? c.cost.estimated_at_launch, c.cost.delivered_currency ?? c.cost.currency)} <span className="muted small">{c.cost.delivered_estimate != null ? 'delivered' : 'at launch'}</span></div></div>
                <div><Kicker>Campaign duration</Kicker><div>{dur ?? (['running', 'scheduled'].includes(c.status) ? 'Still sending' : '—')}</div></div>
              </div>
              <div style={{ display: 'grid', justifyItems: 'center', gap: 6 }}><span className="callout">{cur.label}{cur.est ? ' (est.)' : ''}</span><Donut value={cur.id === 'all' ? (total ? 1 : null) : share(cur)} label={cur.id === 'all' ? 'of people' : `of ${cur.id === 'clicked' ? 'delivered' : cur.id === 'sent' ? 'people' : 'sent'}`} size={150} thickness={18} color={cur.id === 'failed' ? '#E5484D' : undefined} /></div>
            </div>
          </div>
          {c.delivery.timeline.length > 1 && <div className="card card-pad" style={{ marginBottom: 18 }}><h3 style={{ marginTop: 0 }}>Sent per hour</h3>
            <AreaChart ariaLabel="Messages sent per hour" height={220} labels={hourLabels(c.delivery.timeline.map((t: any) => String(t.hour)))} series={[{ key: 'sent', label: 'Sent', color: '#8B6FD6', values: c.delivery.timeline.map((t: any) => Number(t.sent)) }]} /></div>}
        </>;
      })()}
      {c.status === 'draft' && <p className="muted">Results appear here once the campaign starts.</p>}
      <p className="muted small">{c.engagement.note} {c.cost.note}</p>
      <MetaPricingNote compact />
      {manage && c.follow_up && Object.keys(c.follow_up.counts).length > 0 && <div className="card card-pad" style={{ marginTop: 12 }}>
        <b>Follow up</b> <span className="muted small">Send a new campaign to people based on what they did with this one{c.runs.length ? ' (all its runs)' : ''}.</span>
        <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>{OPS.campaign.map(([op, label]) => { const n = c.follow_up.counts[op] ?? 0;
          return <button key={op} className="btn sm" disabled={!n} onClick={() => nav(`/engage/campaigns/new${qs({ retarget: c.follow_up.campaign_id, who: op, name: c.name })}`)}>{label.charAt(0).toUpperCase() + label.slice(1)} <b>({fmtNum(n)})</b></button>; })}</div>
        <div className="muted small" style={{ marginTop: 6 }}>{c.follow_up.note}</div>
      </div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12, margin: '12px 0' }}>
        {c.delivery.errors.length > 0 && <div className="card card-pad"><b>Why messages were not delivered</b>{c.delivery.errors.map((e: any) => <div key={e.error} className="small row" style={{ justifyContent: 'space-between', gap: 8 }}><span>{e.error}</span><b>{fmtNum(e.count)}</b></div>)}</div>}
        {c.engagement.links.length > 0 && <div className="card card-pad"><b>Links</b>{c.engagement.links.map((l: any) => <div key={l.code} className="small row" style={{ justifyContent: 'space-between', gap: 8 }}><span style={{ wordBreak: 'break-all' }}>{l.url}</span><b>{fmtNum(l.clicks)} clicks</b></div>)}</div>}
        {c.runs.length > 0 && <div className="card card-pad"><b>Runs</b>{c.runs.map((r: any) => <div key={r.id} className="small row" style={{ justifyContent: 'space-between', gap: 8 }}><Link to={`/engage/campaigns/${r.id}`}>{r.name}</Link><span><StatusChip s={r.status} /> {fmtNum(r.total_recipients)}</span></div>)}</div>}
      </div>
      {c.status !== 'draft' && c.status !== 'repeating' && <div className="card">
        <div className="card-pad row wrap" style={{ gap: 8, paddingBottom: 0 }}><h3 style={{ margin: 0, flex: 1 }}>People</h3>
          <select className="input" style={{ width: 170 }} aria-label="Filter" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}><option value="">Everyone</option>{['pending', 'sent', 'delivered', 'read', 'failed', 'skipped', 'cancelled', 'clicked'].map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
        <Async q={rec}>{(r: any) => !r.data.length ? <Empty compact icon="👥" title="Nobody here" /> : <Fragment><div className="table-wrap"><table className="t"><thead><tr><th>Person</th><th>Status</th><th>Sent</th><th>Delivered</th><th>Read</th><th>Clicked*</th></tr></thead>
          <tbody>{r.data.map((x: any) => <tr key={x.id}><td><Link to={`/bots/inbox?c=${encodeURIComponent(x.phone)}`}>{x.name ?? x.phone}</Link><div className="muted small">{x.phone}</div></td>
            <td><Badge tone={x.status === 'failed' ? 'bad' : x.status === 'read' || x.status === 'delivered' ? 'ok' : x.status === 'skipped' || x.status === 'cancelled' ? '' : 'info'}>{x.status}</Badge>{x.skip_reason && <div className="muted small">{SKIP_LABEL[x.skip_reason] ?? x.skip_reason.replace(/_/g, ' ')}</div>}{x.error && <div className="small" style={{ color: 'var(--danger, #b91c1c)' }}>{x.error}</div>}</td>
            <td className="small">{x.sent_at ? fmtDateTime(x.sent_at) : '—'}</td><td className="small">{x.delivered_at ? fmtDateTime(x.delivered_at) : '—'}</td><td className="small">{x.read_at ? fmtDateTime(x.read_at) : '—'}</td><td className="small">{x.clicked_at ? `${fmtDateTime(x.clicked_at)}${x.clicks > 1 ? ` (${x.clicks}×)` : ''}` : '—'}</td></tr>)}</tbody></table></div>
          <Pager meta={r.meta} onPage={setPage} /></Fragment>}</Async></div>}
    </>; }}</Async>;
}

// ------------------------------------------------------------------ Phase 51: sending rules and satisfaction survey
function SendingRules({ admin }: { admin: boolean }) {
  const q = useFetch(() => api.get('/api/engage/send-settings').then((r) => r.data as any), []);
  const csat = useFetch(() => api.get('/api/engage/csat').then((r) => r.data as any), []);
  const [f, setF] = useState<any>(null); const { busy, run } = useAction();
  useEffect(() => { if (q.data) setF({ ...q.data }); }, [q.data]);
  if (!f) return <Async q={q}>{() => null}</Async>;
  const set = (p: any) => setF({ ...f, ...p }); const dis = !admin;
  const save = () => void run(async () => { const { default_csat_question: _x, ...body } = f; await api.put('/api/engage/send-settings', { ...body, csat_question: body.csat_question || null }); q.reload(); }, 'Saved.');
  const t = csat.data?.total;
  return <div style={{ display: 'grid', gap: 12 }}>
    {!admin && <div className="banner">Only someone who manages Engage can change these.</div>}
    <div className="card card-pad" style={{ display: 'grid', gap: 8 }}>
      <b>🌙 Quiet hours</b><span className="muted small">Marketing campaigns do not send during these hours; sending waits and continues by itself afterwards. Utility messages (reminders, receipts) are not affected.</span>
      <label className="row" style={{ gap: 6 }}><input type="checkbox" disabled={dis} checked={f.quiet_on} onChange={(e) => set({ quiet_on: e.target.checked })} />Do not send marketing between</label>
      <div className="row wrap" style={{ gap: 8 }}>
        <input className="input" style={{ width: 120 }} type="time" aria-label="Quiet from" disabled={dis || !f.quiet_on} value={f.quiet_from} onChange={(e) => set({ quiet_from: e.target.value })} /><span className="small">and</span>
        <input className="input" style={{ width: 120 }} type="time" aria-label="Quiet until" disabled={dis || !f.quiet_on} value={f.quiet_to} onChange={(e) => set({ quiet_to: e.target.value })} />
        <input className="input" style={{ width: 200 }} aria-label="Time zone" disabled={dis || !f.quiet_on} value={f.quiet_tz} onChange={(e) => set({ quiet_tz: e.target.value })} />
      </div>
    </div>
    <div className="card card-pad" style={{ display: 'grid', gap: 8 }}>
      <b>📉 How often one person gets marketing</b>
      <label className="row wrap" style={{ gap: 6 }}><input type="checkbox" disabled={dis} checked={f.freq_cap != null} onChange={(e) => set({ freq_cap: e.target.checked ? 2 : null })} />At most
        <input className="input" style={{ width: 70 }} type="number" min={1} max={50} aria-label="Messages" disabled={dis || f.freq_cap == null} value={f.freq_cap ?? ''} onChange={(e) => set({ freq_cap: Math.max(1, Number(e.target.value) || 1) })} />marketing campaign message(s) in
        <input className="input" style={{ width: 70 }} type="number" min={1} max={60} aria-label="Days" disabled={dis || f.freq_cap == null} value={f.freq_days} onChange={(e) => set({ freq_days: Math.max(1, Number(e.target.value) || 1) })} />days</label>
      <div className="row wrap" style={{ gap: 6 }}><span className="small">When Meta does not deliver a marketing message to someone because of its own limit (error 131049), leave them out of marketing for</span>
        <input className="input" style={{ width: 70 }} type="number" min={1} max={60} aria-label="Rest days" disabled={dis} value={f.meta_rest_days} onChange={(e) => set({ meta_rest_days: Math.max(1, Number(e.target.value) || 1) })} /><span className="small">days.</span></div>
      <span className="muted small">Meta limits how many marketing messages one person receives from all businesses. Messages it holds back are not charged. We never resend around that limit; people over your own cap are skipped and shown as skipped in the report.</span>
    </div>
    <div className="card card-pad" style={{ display: 'grid', gap: 8 }}>
      <b>⭐ Satisfaction survey</b><span className="muted small">When a chat is marked resolved, ask the person “How did we do?” with three buttons. Only sent while WhatsApp's 24-hour reply window is open, never to opted-out numbers, at most once a day per person. A “Not good” answer reopens the chat.</span>
      <label className="row" style={{ gap: 6 }}><input type="checkbox" disabled={dis} checked={f.csat_on} onChange={(e) => set({ csat_on: e.target.checked })} />Ask when a chat is resolved</label>
      <Field label="Question"><input className="input" maxLength={300} disabled={dis || !f.csat_on} placeholder={f.default_csat_question} value={f.csat_question ?? ''} onChange={(e) => set({ csat_question: e.target.value })} /></Field>
    </div>
    {admin && <div><button className="btn primary" disabled={busy} onClick={save}>Save</button></div>}
    <div className="card card-pad">
      <b>Survey results</b> <span className="muted small">last 30 days</span>
      {!t || !t.asked ? <div className="muted small" style={{ marginTop: 6 }}>No surveys sent yet.</div> : <>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10, marginTop: 8 }}>
          <Stat label="Asked" value={fmtNum(t.asked)} icon="chat" /><Stat label="Answered" value={fmtNum(t.answered)} sub={pct(t.answered, t.asked)} icon="check" />
          <Stat label="Satisfied" value={t.satisfied_pct == null ? '—' : `${t.satisfied_pct}%`} sub={`${t.great} great · ${t.okay} okay · ${t.poor} not good`} icon="star" />
        </div>
        <div className="table-wrap" style={{ marginTop: 8 }}><table className="t"><thead><tr><th>Team member</th><th className="right">Asked</th><th className="right">Answered</th><th className="right">😀</th><th className="right">🙂</th><th className="right">🙁</th><th className="right">Satisfied</th></tr></thead>
          <tbody>{csat.data.by_agent.map((a: any) => <tr key={a.agent_id ?? 'none'}><td>{a.name}</td><td className="right">{a.asked}</td><td className="right">{a.answered}</td><td className="right">{a.great}</td><td className="right">{a.okay}</td><td className="right">{a.poor}</td><td className="right">{a.satisfied_pct == null ? '—' : `${a.satisfied_pct}%`}</td></tr>)}</tbody></table></div>
        <div className="muted small">{csat.data.note}</div>
      </>}
    </div>
  </div>;
}
