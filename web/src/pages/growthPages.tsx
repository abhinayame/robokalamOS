import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Field, Modal, PageHead, useAction, useFetch, useToast } from '../components/ui';
import { fmtDate, fmtMoney } from '../format';

/** Phase 55 pages: school pipeline, expenses and profit, franchise centres, the public signing page, and two Platform cards. */
const thisMonth = () => new Date().toISOString().slice(0, 7);
const STAGE_LABEL: Record<string, string> = { prospect: 'Prospect', contacted: 'Contacted', workshop: 'Workshop done', proposal: 'Proposal sent', contract: 'Signed', lost: 'Lost' };

// ------------------------------------------------------------------ 4. school pipeline
export function SchoolPipeline() {
  const { can } = useAuth(); const manage = can('partner:manage');
  const q = useFetch(() => api.get('/api/ops/school-pipeline').then((r) => r.data), []);
  const [edit, setEdit] = useState<any>(null); const [filter, setFilter] = useState<string>('open');
  return <>
    <PageHead title="School pipeline" sub="Every school from first contact to a signed programme. A workshop or a signed programme moves a school along by itself." />
    <Async q={q}>{(d: any) => {
      const list = d.schools.filter((s: any) => filter === 'all' ? true : filter === 'due' ? s.followup_due : filter === 'open' ? !['lost', 'contract'].includes(s.stage) : s.stage === filter);
      return <div className="stack">
        <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>{d.stages.map((s: any) =>
          <button key={s.stage} className={filter === s.stage ? 'hl' : ''} style={{ textAlign: 'left', border: 0, background: 'none', cursor: 'pointer', padding: 0 }} onClick={() => setFilter(s.stage)}>
            <div><b>{s.count}</b><span>{STAGE_LABEL[s.stage]}{Number(s.value) > 0 && <> · {fmtMoney(s.value)}{s.stage === 'contract' ? '/yr' : ''}</>}</span></div></button>)}</div>
        <div className="row gap-s wrap">{[['open', 'Open'], ['due', `Follow-up due (${d.followups_due})`], ['all', 'All']].map(([k, l]) => <button key={k} className={`btn sm ${filter === k ? 'primary' : ''}`} onClick={() => setFilter(k)}>{l}</button>)}</div>
        <div className="card"><table className="t"><thead><tr><th>School</th><th>Stage</th><th>Value</th><th>Owner</th><th>Next follow-up</th><th>Last workshop</th><th /></tr></thead><tbody>
          {list.map((s: any) => <tr key={s.id}><td><b>{s.name}</b>{s.contact_name && <div className="muted small">{s.contact_name}{s.contact_phone ? ` · ${s.contact_phone}` : ''}</div>}{s.pipeline_note && <div className="small">{s.pipeline_note}</div>}</td>
            <td><Badge tone={s.stage === 'contract' ? 'ok' : s.stage === 'lost' ? 'bad' : 'info'}>{STAGE_LABEL[s.stage]}</Badge>{s.stage === 'lost' && s.lost_reason && <div className="muted small">{s.lost_reason}</div>}</td>
            <td>{s.stage === 'contract' && s.contract_year ? <>{fmtMoney(s.contract_year)}<span className="muted small">/yr</span></> : s.deal_value ? fmtMoney(s.deal_value) : <span className="muted">—</span>}</td>
            <td>{s.owner_name ?? <span className="muted">—</span>}</td>
            <td>{s.next_followup_on ? <Badge tone={s.followup_due ? 'warn' : ''}>{fmtDate(s.next_followup_on)}</Badge> : <span className="muted">—</span>}</td>
            <td>{s.last_workshop ? fmtDate(s.last_workshop) : <span className="muted">—</span>}</td>
            <td className="right">{manage && <button className="btn sm" onClick={() => setEdit(s)}>Update</button>}</td></tr>)}
          {!list.length && <tr><td colSpan={7} className="muted">No schools here. Schools come from Demo → School partners; add one there.</td></tr>}
        </tbody></table></div>
        {edit && <PipelineEdit s={edit} team={d.team} onClose={() => setEdit(null)} onDone={q.reload} />}
      </div>;
    }}</Async>
  </>;
}
function PipelineEdit({ s, team, onClose, onDone }: { s: any; team: any[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ stage: s.stage, deal_value: s.deal_value ?? '', owner_user_id: s.owner_user_id ?? '', next_followup_on: s.next_followup_on ?? '', lost_reason: s.lost_reason ?? '', pipeline_note: s.pipeline_note ?? '' });
  const { busy, run } = useAction();
  const save = () => run(async () => {
    await api.put(`/api/ops/school-pipeline/${s.id}`, { stage: f.stage, deal_value: f.deal_value === '' ? null : Number(f.deal_value), owner_user_id: f.owner_user_id || null, next_followup_on: f.next_followup_on || null, lost_reason: f.stage === 'lost' ? f.lost_reason : null, pipeline_note: f.pipeline_note || null });
    onDone(); onClose();
  }, 'Saved');
  return <Modal title={s.name} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || (f.stage === 'lost' && !f.lost_reason.trim())} onClick={() => void save()}>Save</button></>}>
    <div className="stack">
      <Field label="Stage"><select className="input" value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })}>{Object.entries(STAGE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      {f.stage === 'lost' && <Field label="Why was it lost?"><input className="input" maxLength={300} value={f.lost_reason} onChange={(e) => setF({ ...f, lost_reason: e.target.value })} placeholder="e.g. budget, chose another vendor" /></Field>}
      <Field label="Expected value per year (₹)" hint="Your estimate for the deal; signed programmes show their contract value instead."><input className="input" inputMode="decimal" value={f.deal_value} onChange={(e) => setF({ ...f, deal_value: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
      <Field label="Owner"><select className="input" value={f.owner_user_id} onChange={(e) => setF({ ...f, owner_user_id: e.target.value })}><option value="">Nobody (everyone who manages schools is reminded)</option>{team.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select></Field>
      <Field label="Next follow-up" hint="The owner gets a reminder that morning."><input className="input" type="date" value={f.next_followup_on} onChange={(e) => setF({ ...f, next_followup_on: e.target.value })} /></Field>
      <Field label="Note"><textarea className="input" rows={2} maxLength={1000} value={f.pipeline_note} onChange={(e) => setF({ ...f, pipeline_note: e.target.value })} /></Field>
    </div>
  </Modal>;
}

// ------------------------------------------------------------------ 5. expenses and profit
const CAT: Record<string, string> = { rent: 'Rent', salaries: 'Salaries (outside payroll)', kits: 'Kits and materials', marketing: 'Marketing', utilities: 'Electricity, internet, water', travel: 'Travel', repairs: 'Repairs', software: 'Software', other: 'Other' };
export function ExpensesProfit() {
  const { can } = useAuth(); const manage = can('expense:manage');
  const [month, setMonth] = useState(thisMonth());
  const ex = useFetch(() => api.get(`/api/ops/expenses?month=${month}`).then((r) => r.data), [month]);
  const pr = useFetch(() => api.get(`/api/ops/profit?month=${month}`).then((r) => r.data), [month]);
  const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  const reload = () => { ex.reload(); pr.reload(); };
  return <>
    <PageHead title="Expenses and profit" sub="What each branch spends and earns in a month. Every figure is a sum of records; nothing is estimated."
      actions={<div className="row gap-s"><input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value || thisMonth())} aria-label="Month" />{manage && <button className="btn primary" onClick={() => setEdit({})}>+ Expense</button>}</div>} />
    <Async q={pr}>{(p: any) => <div className="stack">
      <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}><div><b>{fmtMoney(p.totals.income)}</b><span>Income</span></div><div><b>{fmtMoney(p.totals.expenses)}</b><span>Expenses</span></div><div><b>{fmtMoney(p.totals.payroll)}</b><span>Trainer payroll</span></div><div className={Number(p.totals.profit) < 0 ? undefined : 'hl'} style={Number(p.totals.profit) < 0 ? { background: 'var(--bad-bg, #fdecea)' } : undefined}><b style={{ color: Number(p.totals.profit) < 0 ? 'var(--bad, #c0392b)' : undefined }}>{fmtMoney(p.totals.profit)}</b><span>Profit</span></div></div>
      <div className="card"><table className="t"><thead><tr><th>Branch</th><th className="right">Fees (after refunds, without GST)</th><th className="right">School programmes</th><th className="right">Expenses</th><th className="right">Payroll</th><th className="right">Profit</th><th className="right">Margin</th></tr></thead><tbody>
        {p.branches.map((b: any) => <tr key={b.branch_id ?? 'ho'}><td><b>{b.branch}</b>{b.by_category.length > 0 && <div className="muted small">{b.by_category.map((c: any) => `${CAT[c.category] ?? c.category} ${fmtMoney(c.amount)}`).join(' · ')}</div>}</td>
          <td className="right">{fmtMoney(b.fees)}{Number(b.gst_excluded) > 0 && <div className="muted small">GST {fmtMoney(b.gst_excluded)} left out</div>}</td><td className="right">{Number(b.school_programmes) ? fmtMoney(b.school_programmes) : '—'}</td>
          <td className="right">{fmtMoney(b.expenses)}</td><td className="right">{Number(b.payroll) ? fmtMoney(b.payroll) : '—'}</td>
          <td className="right"><b style={{ color: Number(b.profit) < 0 ? 'var(--bad, #c0392b)' : undefined }}>{fmtMoney(b.profit)}</b></td><td className="right">{b.margin_pct == null ? '—' : `${b.margin_pct}%`}</td></tr>)}
      </tbody></table></div>
      <p className="muted small" style={{ margin: 0 }}>Head office holds expenses entered without a branch, school programme invoices paid this month (without GST) and trainer payroll for the month (approved or paid). Fees count to the child's branch, or their first batch's branch.</p>
    </div>}</Async>
    <h2 style={{ marginTop: 20 }}>Expenses in {month}</h2>
    <Async q={ex}>{(d: any) => <div className="card"><table className="t"><thead><tr><th>Date</th><th>What</th><th>Branch</th><th>Paid from</th><th className="right">Amount</th><th /></tr></thead><tbody>
      {d.expenses.map((e: any) => <tr key={e.id}><td>{fmtDate(e.spent_on)}</td><td><b>{CAT[e.category] ?? e.category}</b>{(e.vendor || e.note) && <div className="muted small">{[e.vendor, e.note].filter(Boolean).join(' · ')}</div>}</td>
        <td>{e.branch_name ?? <span className="muted">Head office</span>}</td><td>{e.paid_from === 'cash' ? 'Cash' : 'Bank'}</td><td className="right">{fmtMoney(e.amount)}</td>
        <td className="right" style={{ whiteSpace: 'nowrap' }}>{e.receipt_file_id && <button className="btn sm" onClick={() => api.openFile(e.receipt_file_id, 'receipt', true)}>Receipt</button>} {manage && <><button className="btn sm" onClick={() => setEdit(e)}>Edit</button> <button className="btn sm" disabled={busy} onClick={() => { if (confirm('Delete this expense?')) run(async () => { await api.del(`/api/ops/expenses/${e.id}`); reload(); }, 'Deleted'); }}>Delete</button></>}</td></tr>)}
      {!d.expenses.length && <tr><td colSpan={6} className="muted">No expenses entered for this month.</td></tr>}
      {d.expenses.length > 0 && <tr><td colSpan={4}><b>Total</b></td><td className="right"><b>{fmtMoney(d.total)}</b></td><td /></tr>}
    </tbody></table></div>}</Async>
    {edit && ex.data && <ExpenseModal e={edit} branches={ex.data.branches} onClose={() => setEdit(null)} onDone={reload} />}
  </>;
}
function ExpenseModal({ e, branches, onClose, onDone }: { e: any; branches: any[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ category: e.category ?? 'rent', amount: e.amount ? String(Number(e.amount)) : '', spent_on: e.spent_on ?? new Date().toISOString().slice(0, 10), paid_from: e.paid_from ?? 'bank', branch_id: e.branch_id ?? '', vendor: e.vendor ?? '', note: e.note ?? '', receipt_file_id: e.receipt_file_id ?? null as string | null });
  const { busy, run } = useAction(); const [up, setUp] = useState(false); const toast = useToast();
  const save = () => run(async () => {
    const body = { ...f, amount: Number(f.amount), branch_id: f.branch_id || null, vendor: f.vendor || null, note: f.note || null };
    if (e.id) await api.put(`/api/ops/expenses/${e.id}`, body); else await api.post('/api/ops/expenses', body);
    onDone(); onClose();
  }, 'Saved');
  return <Modal title={e.id ? 'Edit expense' : 'New expense'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || up || !(Number(f.amount) > 0)} onClick={() => void save()}>Save</button></>}>
    <div className="stack">
      <div className="grid cols-2"><Field label="Category"><select className="input" value={f.category} onChange={(x) => setF({ ...f, category: x.target.value })}>{Object.entries(CAT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Amount (₹)"><input className="input" inputMode="decimal" value={f.amount} onChange={(x) => setF({ ...f, amount: x.target.value.replace(/[^\d.]/g, '') })} autoFocus /></Field></div>
      <div className="grid cols-2"><Field label="Date"><input className="input" type="date" value={f.spent_on} onChange={(x) => setF({ ...f, spent_on: x.target.value })} /></Field>
        <Field label="Paid from"><select className="input" value={f.paid_from} onChange={(x) => setF({ ...f, paid_from: x.target.value })}><option value="bank">Bank / UPI</option><option value="cash">Cash</option></select></Field></div>
      <Field label="Branch"><select className="input" value={f.branch_id} onChange={(x) => setF({ ...f, branch_id: x.target.value })}><option value="">Head office / not one branch</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
      <div className="grid cols-2"><Field label="Paid to"><input className="input" maxLength={120} value={f.vendor} onChange={(x) => setF({ ...f, vendor: x.target.value })} /></Field>
        <Field label="Note"><input className="input" maxLength={500} value={f.note} onChange={(x) => setF({ ...f, note: x.target.value })} /></Field></div>
      <Field label="Receipt (photo or PDF, optional)">
        <div className="row gap-s">{f.receipt_file_id ? <><Badge tone="ok">Attached</Badge><button type="button" className="btn sm" onClick={() => setF({ ...f, receipt_file_id: null })}>Remove</button></> :
          <input type="file" accept="image/*,application/pdf" disabled={up} onChange={async (x) => { const file = x.target.files?.[0]; if (!file) return; setUp(true); try { const r = await api.upload(file); setF((g) => ({ ...g, receipt_file_id: r.id })); } catch (err) { toast(friendly(err), 'err'); } finally { setUp(false); } }} />}</div>
      </Field>
    </div>
  </Modal>;
}

// ------------------------------------------------------------------ 10. franchise
export function FranchisePage() {
  const { can } = useAuth();
  const [month, setMonth] = useState(thisMonth());
  const hq = useFetch(() => (can('franchise:read') ? api.get(`/api/franchise?month=${month}`).then((r) => r.data) : Promise.resolve(null)), [month]);
  const mine = useFetch(() => api.get('/api/franchise/mine').then((r) => r.data).catch(() => null), []);
  const [rec, setRec] = useState<any>(null);
  const prevMonth = (() => { const [y, m] = thisMonth().split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; })();
  return <>
    <PageHead title="Franchise centres" sub="Each centre keeps its own children, families and staff. Here you see only totals per centre." actions={<input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value || thisMonth())} aria-label="Month" />} />
    {hq.data && <div className="stack">
      {hq.data.centres.length === 0 ? <div className="card card-pad muted">No centres are linked to your organization yet. The platform owner links a centre and its royalty percentage (Platform → Organizations).</div> : <>
        <div className="summary-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}><div><b>{hq.data.totals.active_students}</b><span>Active students</span></div><div><b>{hq.data.totals.new_admissions}</b><span>New admissions</span></div><div><b>{fmtMoney(hq.data.totals.collected)}</b><span>Fees collected</span></div><div className="hl"><b>{fmtMoney(hq.data.totals.royalty_due)}</b><span>Royalty due</span></div><div><b>{fmtMoney(hq.data.totals.received)}</b><span>Received</span></div></div>
        <div className="card"><table className="t"><thead><tr><th>Centre</th><th className="right">Active students</th><th className="right">New admissions</th><th className="right">Fees collected</th><th className="right">Royalty</th><th>Received</th></tr></thead><tbody>
          {hq.data.centres.map((c: any) => <tr key={c.org_id}><td><b>{c.name}</b></td><td className="right">{c.active_students}</td><td className="right">{c.new_admissions}</td><td className="right">{fmtMoney(c.collected)}</td>
            <td className="right">{fmtMoney(c.royalty_due)}<div className="muted small">{c.royalty_percent}%</div></td>
            <td>{c.received ? <Badge tone="ok">{fmtMoney(c.received.amount)} on {fmtDate(c.received.on)}{c.received.reference ? ` · ${c.received.reference}` : ''}</Badge> : month < thisMonth() && can('org:manage') ? <button className="btn sm" onClick={() => setRec(c)}>Record received</button> : <span className="muted small">{month < thisMonth() ? 'Not recorded' : 'Month not over'}</span>}</td></tr>)}
        </tbody></table></div>
        <p className="muted small" style={{ margin: 0 }}>Fees collected are payments recorded by the centre in the month, after refunds. Recording a royalty keeps a copy of the figures it was based on. {month === thisMonth() && <>Royalties are recorded once a month is over (for example {prevMonth}).</>}</p>
      </>}
    </div>}
    {mine.data?.is_centre && <div className="stack" style={{ marginTop: hq.data ? 24 : 0 }}>
      <h2 style={{ margin: 0 }}>Your statement to {mine.data.head_office} ({mine.data.royalty_percent}% royalty)</h2>
      <div className="card"><table className="t"><thead><tr><th>Month</th><th className="right">Fees collected</th><th className="right">Royalty</th><th>Received by head office</th></tr></thead><tbody>
        {mine.data.months.map((m: any) => <tr key={m.month}><td>{m.month}</td><td className="right">{fmtMoney(m.collected)}</td><td className="right">{fmtMoney(m.royalty_due)}</td><td>{m.received ? <Badge tone="ok">{fmtMoney(m.received.amount)} on {fmtDate(m.received.on)}</Badge> : <span className="muted">—</span>}</td></tr>)}
      </tbody></table></div>
    </div>}
    {!hq.data && !hq.loading && !mine.data?.is_centre && !mine.loading && <div className="card card-pad muted">Your organization is not part of a franchise.</div>}
    {rec && <RoyaltyModal c={rec} month={month} onClose={() => setRec(null)} onDone={hq.reload} />}
  </>;
}
function RoyaltyModal({ c, month, onClose, onDone }: { c: any; month: string; onClose: () => void; onDone: () => void }) {
  const [on, setOn] = useState(new Date().toISOString().slice(0, 10)); const [ref, setRef] = useState(''); const { busy, run } = useAction();
  return <Modal title={`Royalty from ${c.name} · ${month}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => run(async () => { await api.post('/api/franchise/royalties', { org_id: c.org_id, month, received_on: on, reference: ref || null }); onDone(); onClose(); }, 'Recorded')}>Record {fmtMoney(c.royalty_due)}</button></>}>
    <div className="stack"><p className="muted" style={{ margin: 0 }}>{c.royalty_percent}% of {fmtMoney(c.collected)} collected = <b>{fmtMoney(c.royalty_due)}</b>. Record it only once the money is in your account.</p>
      <Field label="Received on"><input className="input" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field>
      <Field label="Reference (UTR, cheque no.)"><input className="input" maxLength={120} value={ref} onChange={(e) => setRef(e.target.value)} /></Field></div>
  </Modal>;
}
/** Platform → Organizations: link a centre to its head office. */
export function FranchiseLinks() {
  const q = useFetch(() => api.get('/api/franchise/platform').then((r) => r.data.orgs as any[]), []);
  const { busy, run } = useAction();
  const [edit, setEdit] = useState<Record<string, { parent: string; pct: string }>>({});
  return <div className="card card-pad stack" style={{ marginTop: 16 }}>
    <h2 style={{ margin: 0 }}>Franchise links</h2>
    <p className="muted" style={{ margin: 0 }}>Link a centre to its head office with a royalty percentage. The head office then sees the centre's totals (never its children or families) under Finance → Franchise centres.</p>
    <Async q={q}>{(orgs) => <table className="t"><thead><tr><th>Organization</th><th>Head office</th><th>Royalty %</th><th /></tr></thead><tbody>
      {orgs.map((o) => { const e = edit[o.id] ?? { parent: o.franchise_parent_id ?? '', pct: o.royalty_percent == null ? '' : String(Number(o.royalty_percent)) };
        return <tr key={o.id}><td>{o.name}{Number(o.centres) > 0 && <div className="muted small">{o.centres} centre(s)</div>}</td>
          <td><select className="input" value={e.parent} disabled={Number(o.centres) > 0} onChange={(x) => setEdit({ ...edit, [o.id]: { ...e, parent: x.target.value } })}><option value="">— none —</option>{orgs.filter((p) => p.id !== o.id && !p.franchise_parent_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></td>
          <td><input className="input" style={{ maxWidth: 90 }} inputMode="decimal" value={e.pct} disabled={!e.parent} onChange={(x) => setEdit({ ...edit, [o.id]: { ...e, pct: x.target.value.replace(/[^\d.]/g, '') } })} /></td>
          <td className="right">{edit[o.id] && <button className="btn sm primary" disabled={busy} onClick={() => run(async () => { await api.put(`/api/franchise/platform/${o.id}`, { parent_org_id: e.parent || null, royalty_percent: e.parent ? Number(e.pct || 0) : null }); setEdit((x) => { const n = { ...x }; delete n[o.id]; return n; }); q.reload(); }, 'Saved')}>Save</button>}</td></tr>; })}
    </tbody></table>}</Async>
  </div>;
}

// ------------------------------------------------------------------ 7. restore check card (Platform → Health)
export function RestoreCheckCard({ status, onDone }: { status: any; onDone: () => void }) {
  const { busy, run } = useAction();
  const rc = status?.restore_check; if (!rc) return null;
  return <div className="stack-s" style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--line, #e5e8ef)' }}>
    <b>Monthly restore check</b>
    {!rc.configured ? <p className="muted small" style={{ margin: 0 }}>Off. Set <span className="mono">RESTORE_CHECK_DATABASE</span> on the server to a separate, empty scratch database; once a month the newest backup is then restored into it in full, every table's rows are counted, and it is emptied again.</p> : <>
      <div className="row gap-s wrap">{rc.last ? <Badge tone={rc.last.status === 'ok' ? 'ok' : rc.last.status === 'running' ? 'info' : 'bad'}>{rc.last.status === 'ok' ? `Restored ${rc.last.tables_count} tables, ${rc.last.rows_count?.toLocaleString()} rows` : rc.last.status === 'running' ? 'Running…' : 'Failed'} · {fmtDate(rc.last.started_at)}</Badge> : <Badge tone="warn">Not run yet</Badge>}
        <button className="btn sm" disabled={busy} onClick={() => run(async () => { await api.post('/api/platform/db-backup/restore-check'); onDone(); }, 'Restore check finished')}>{busy ? 'Restoring… (a few minutes)' : 'Run now'}</button></div>
      {rc.last?.status === 'failed' && <div className="badge bad" style={{ whiteSpace: 'normal' }}>{rc.last.error}</div>}
      <p className="muted small" style={{ margin: 0 }}>Into the scratch database <span className="mono">{rc.database}</span>; the app's own database is never touched.</p>
    </>}
  </div>;
}

// ------------------------------------------------------------------ 3. the public signing page
export function SignPage() {
  const { token = '' } = useParams();
  const [d, setD] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');
  const [f, setF] = useState({ signer_name: '', signer_title: '', code: '', agree: false }); const [sent, setSent] = useState(''); const [done, setDone] = useState(false);
  const load = () => api.get(`/api/public/sign/${token}`).then((r) => setD(r.data)).catch((e) => setErr(friendly(e)));
  useEffect(() => { void load(); }, [token]);
  const askCode = async () => { setBusy(true); setMsg(''); try { setSent((await api.post(`/api/public/sign/${token}/code`, {})).data.sent_to); } catch (e) { setMsg(friendly(e)); } finally { setBusy(false); } };
  const sign = async () => { setBusy(true); setMsg(''); try { await api.post(`/api/public/sign/${token}`, { ...f, signer_title: f.signer_title || null, terms_sha256: d.terms_sha256 }); setDone(true); await load(); } catch (e) { setMsg(friendly(e)); } finally { setBusy(false); } };
  const color = /^#[0-9a-f]{6}$/i.test(d?.color ?? '') ? d.color : '#12263f';
  return <div style={{ minHeight: '100vh', background: '#f5f7fb', padding: '24px 12px' }}><div style={{ maxWidth: 720, margin: '0 auto', background: '#fff', borderRadius: 14, boxShadow: '0 6px 24px rgba(0,0,0,.06)', overflow: 'hidden' }}>
    <div style={{ background: color, color: '#fff', padding: '18px 22px' }}><div style={{ fontSize: 13, opacity: 0.85 }}>{d?.org ?? ' '}</div><h1 style={{ margin: '4px 0 0', fontSize: 22 }}>{d ? `${d.title} · ${d.school}` : 'Programme to sign'}</h1></div>
    <div style={{ padding: 22, display: 'grid', gap: 14 }}>
      {err && <div className="badge bad" style={{ whiteSpace: 'normal', padding: '10px 12px' }}>{err}</div>}
      {d && <>
        <div><b>Terms</b><pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', background: '#f8f9fc', border: '1px solid #e6e9f0', borderRadius: 10, padding: 14, margin: '6px 0 0', lineHeight: 1.55 }}>{d.terms}</pre>
          <div className="muted small" style={{ marginTop: 4, wordBreak: 'break-all' }}>Fingerprint of these terms (SHA-256): <span className="mono">{d.terms_sha256}</span></div></div>
        {d.signed ? <div className="stack-s">
          <div className="badge ok" style={{ whiteSpace: 'normal', padding: '10px 12px' }}>✍️ {done ? 'Thank you. ' : ''}Signed by {d.signed.name}{d.signed.title ? `, ${d.signed.title}` : ''} on {new Date(d.signed.at).toLocaleString()} (code sent to {d.signed.via}).</div>
          <div><button className="btn primary" onClick={() => api.getFile(`/api/public/sign/${token}/pdf`, 'signed-programme.pdf', true)}>Download the signed copy (PDF)</button></div>
        </div> : <div className="stack-s">
          <div className="grid cols-2"><Field label="Your full name"><input className="input" maxLength={120} value={f.signer_name} onChange={(e) => setF({ ...f, signer_name: e.target.value })} autoComplete="name" /></Field>
            <Field label="Your role (optional)"><input className="input" maxLength={120} value={f.signer_title} onChange={(e) => setF({ ...f, signer_title: e.target.value })} placeholder="Principal, Correspondent…" /></Field></div>
          <label className="row gap-s" style={{ alignItems: 'flex-start' }}><input type="checkbox" checked={f.agree} onChange={(e) => setF({ ...f, agree: e.target.checked })} /><span>I have read these terms and agree to them on behalf of {d.school}.</span></label>
          {!d.code_goes_to ? <div className="badge warn" style={{ whiteSpace: 'normal', padding: '10px 12px' }}>The signing code cannot be sent: there is no contact e-mail or WhatsApp for the school on file. Please ask {d.org} to update it.</div> : !sent ?
            <div><button className="btn primary" disabled={busy || f.signer_name.trim().length < 2 || !f.agree} onClick={() => void askCode()}>Send me a signing code ({d.code_goes_to})</button></div> : <>
            <p className="small" style={{ margin: 0 }}>We sent a 6-digit code to the school's {sent}. It works for 10 minutes.</p>
            <div className="row gap-s wrap"><input className="input mono otp-input" style={{ maxWidth: 150 }} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.replace(/\D/g, '') })} aria-label="6-digit code" />
              <button className="btn primary" disabled={busy || f.code.length !== 6 || !f.agree || f.signer_name.trim().length < 2} onClick={() => void sign()}>{busy ? 'Signing…' : 'Sign'}</button>
              <button className="btn ghost sm" disabled={busy} onClick={() => void askCode()}>Send a new code</button></div></>}
          {msg && <div className="badge bad" style={{ whiteSpace: 'normal', padding: '10px 12px' }}>{msg}</div>}
          <p className="muted small" style={{ margin: 0 }}>When you sign, the time, your IP address and browser, and the fingerprint above are recorded with your name. Both sides can download the signed copy.</p>
        </div>}
      </>}
    </div>
  </div></div>;
}
