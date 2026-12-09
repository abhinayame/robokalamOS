import { useEffect, useState } from 'react';
import { api, qs } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, useAction, useDebounced, useFetch, useToast } from '../components/ui';
import { fmtDate, fmtDateTime, fmtMobile, fmtMoney } from '../format';

/**
 * Phase 45: payment screenshots families sent on WhatsApp. The AI only suggests the amount and UTR it could read; a person checks the bank
 * or UPI statement and then records the payment, links it to one already recorded (for example a Razorpay payment), or rejects it.
 */
const READ: Record<string, [string, string]> = { read: ['info', 'AI read it'], unclear: ['warn', 'AI unsure'], off: ['', 'AI reading off'], none: ['', 'Not read'] };
const STATUS: Record<string, [string, string]> = { new: ['warn', 'To check'], recorded: ['ok', 'Recorded'], matched: ['ok', 'Linked'], rejected: ['bad', 'Rejected'] };

export function ProofsTab({ onChanged }: { onChanged?: () => void }) {
  const { can } = useAuth(); const canRecord = can('payment:record');
  const [status, setStatus] = useState('new');
  const q = useFetch(() => api.get(`/api/fees/proofs${qs({ status })}`).then((r) => r.data as { ai: boolean; counts: Record<string, number>; items: any[] }), [status]);
  const [open, setOpen] = useState<any>(null);
  return <div className="stack">
    <div className="card card-pad row wrap" style={{ justifyContent: 'space-between', gap: 10 }}>
      <div className="row wrap" style={{ gap: 6 }} role="group" aria-label="Show">
        {(['new', 'recorded', 'matched', 'rejected', 'all'] as const).map((s) => <button key={s} className={`btn sm ${status === s ? 'primary' : ''}`} aria-pressed={status === s} onClick={() => setStatus(s)}>
          {s === 'all' ? 'All' : STATUS[s]![1]}{s !== 'all' && q.data?.counts?.[s] ? ` · ${q.data.counts[s]}` : ''}</button>)}
      </div>
      <span className="muted small">{q.data && !q.data.ai ? 'AI reading is not set up, so amounts are typed in by hand.' : 'The AI suggests the amount and UTR. Always check the bank or UPI statement before recording.'}</span>
    </div>
    <Async q={q}>{(d) => !d.items.length ? <div className="card"><Empty icon="🧾" title={status === 'new' ? 'No screenshots to check' : 'Nothing here'}>When a family sends a payment screenshot on WhatsApp, it appears here for the team to check.</Empty></div>
      : <div className="proof-grid">{d.items.map((p) => <button key={p.id} className="card proof-card" onClick={() => setOpen(p)}>
          <ProofThumb p={p} />
          <div className="proof-info">
            <div className="row wrap" style={{ gap: 6 }}><Badge tone={STATUS[p.status]?.[0] ?? ''}>{STATUS[p.status]?.[1] ?? p.status}</Badge><Badge tone={READ[p.read_status]?.[0] ?? ''}>{READ[p.read_status]?.[1] ?? p.read_status}</Badge></div>
            <b>{p.read_amount != null ? fmtMoney(p.read_amount) : 'Amount not read'}</b>
            <span className="small">{p.learner_name ? `${p.learner_name} · ${p.learner_code}` : fmtMobile(p.phone)}</span>
            {p.read_reference && <span className="small mono">UTR {p.read_reference}</span>}
            <span className="muted small">Received {fmtDateTime(p.created_at)}{p.receipt_no ? ` · ${p.receipt_no}` : ''}</span>
          </div></button>)}</div>}</Async>
    {open && <ProofModal p={open} canRecord={canRecord} close={() => setOpen(null)} done={() => { setOpen(null); q.reload(); onChanged?.(); }} />}
  </div>;
}

function ProofThumb({ p, big }: { p: any; big?: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { if (!p.has_image) return; let u: string | null = null; let live = true;
    api.blobUrl(`/api/fees/proofs/${p.id}/image`).then((x) => { u = x; if (live) setUrl(x); else URL.revokeObjectURL(x); }).catch(() => undefined);
    return () => { live = false; if (u) URL.revokeObjectURL(u); }; }, [p.id, p.has_image]);
  return <div className={`proof-thumb ${big ? 'big' : ''}`}>{url ? <img src={url} alt="Payment screenshot sent by the family" /> : <span>{p.has_image ? 'Loading…' : 'No picture'}</span>}</div>;
}

function ProofModal({ p, canRecord, close, done }: { p: any; canRecord: boolean; close: () => void; done: () => void }) {
  const matches = useFetch(() => api.get(`/api/fees/proofs/${p.id}/matches`).then((r) => r.data as any[]), [p.id]);
  const [mode, setMode] = useState<'record' | 'reject' | null>(null);
  const [learner, setLearner] = useState<{ id: string; name: string } | null>(p.learner_id ? { id: p.learner_id, name: `${p.learner_name} · ${p.learner_code}` } : null);
  const [f, setF] = useState({ amount: p.read_amount != null ? String(Number(p.read_amount)) : '', reference: p.read_reference ?? '', paid_on: p.read_paid_at ? String(p.read_paid_at).slice(0, 10) : new Intl.DateTimeFormat('en-CA').format(new Date(p.created_at)), method: 'upi', checked: false, note: '', tell: true });
  const { busy, run } = useAction(); const toast = useToast();
  const isNew = p.status === 'new' && canRecord;
  const record = () => run(async () => { const r = await api.post(`/api/fees/proofs/${p.id}/record`, { learner_id: learner!.id, amount: Number(f.amount), reference: f.reference, paid_on: f.paid_on, method: f.method, checked_with_bank: f.checked });
    toast(`Recorded as receipt ${r.data.receipt_no ?? ''}.${r.data.whatsapp_sent ? ' The family was told on WhatsApp.' : ''}`); done(); });
  const match = (pid: string) => run(async () => { await api.post(`/api/fees/proofs/${p.id}/match`, { payment_id: pid }); toast('Linked to the payment.'); done(); });
  const reject = () => run(async () => { await api.post(`/api/fees/proofs/${p.id}/reject`, { note: f.note, tell_family: f.tell }); toast('Marked as rejected.'); done(); });
  return <Modal wide title="Payment screenshot" onClose={close} footer={mode === 'record'
      ? <><button className="btn" onClick={() => setMode(null)}>Back</button><button className="btn primary" disabled={busy || !learner || !(Number(f.amount) > 0) || f.reference.trim().length < 4 || !f.checked} onClick={() => void record()}>{busy ? 'Recording…' : 'Record payment'}</button></>
      : mode === 'reject' ? <><button className="btn" onClick={() => setMode(null)}>Back</button><button className="btn danger" disabled={busy || f.note.trim().length < 3} onClick={() => void reject()}>Reject</button></>
      : <button className="btn" onClick={close}>Close</button>}>
    <div className="proof-detail">
      <ProofThumb p={p} big />
      <div className="stack" style={{ gap: 10 }}>
        <dl className="kv">
          <dt>From</dt><dd>{fmtMobile(p.phone)}{p.learner_name ? ` · ${p.learner_name}` : ''}</dd>
          <dt>AI read</dt><dd>{p.read_status === 'read' || p.read_status === 'unclear' ? <>{p.read_amount != null ? fmtMoney(p.read_amount) : 'no amount'}{p.read_reference ? ` · UTR ${p.read_reference}` : ''}{p.read_paid_at ? ` · ${fmtDate(p.read_paid_at)}` : ''}{p.read_payee ? ` · to ${p.read_payee}` : ''}{p.read_status === 'unclear' && <span className="muted"> (unsure)</span>}</> : <span className="muted">Not read</span>}</dd>
          <dt>Status</dt><dd><Badge tone={STATUS[p.status]?.[0] ?? ''}>{STATUS[p.status]?.[1]}</Badge>{p.decided_by_name ? <span className="muted small"> by {p.decided_by_name} · {fmtDateTime(p.decided_at)}</span> : null}{p.note ? <div className="small">{p.note}</div> : null}</dd>
        </dl>
        {isNew && !mode && <>
          <div><b className="small">Already recorded?</b>
            <Async q={matches}>{(m) => !m.length ? <p className="muted small" style={{ margin: '4px 0 0' }}>No payment with this UTR or amount in the last few days.</p>
              : <div className="stack" style={{ gap: 6, marginTop: 6 }}>{m.map((x) => <div key={x.id} className="row wrap proof-match" style={{ justifyContent: 'space-between' }}>
                  <span className="small"><b>{fmtMoney(x.amount)}</b> · {x.learner_name} · {x.receipt_no} · {fmtDate(x.paid_at)}{x.reference ? ` · ${x.reference}` : ''} <span className="muted">({x.confirmed_by})</span>{x.same_reference && <Badge tone="ok">Same UTR</Badge>}</span>
                  <button className="btn sm" disabled={busy} onClick={() => void match(x.id)}>It is this payment</button></div>)}</div>}</Async></div>
          <div className="row wrap" style={{ gap: 8 }}><button className="btn primary" onClick={() => setMode('record')}>Record as a new payment</button><button className="btn" onClick={() => setMode('reject')}>Reject</button></div>
        </>}
        {mode === 'record' && <>
          <Field label="Learner">{learner ? <div className="row" style={{ gap: 8 }}><b>{learner.name}</b><button className="btn sm ghost" onClick={() => setLearner(null)}>Change</button></div> : <LearnerFind onPick={setLearner} />}</Field>
          <div className="row"><Field label="Amount (₹)"><input className="input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
            <Field label="Paid on"><input className="input" type="date" value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} /></Field></div>
          <div className="row"><Field label="UTR / reference"><input className="input mono" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value.trim() })} /></Field>
            <Field label="Method"><select className="input" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option value="upi">UPI</option><option value="bank_transfer">Bank transfer</option><option value="card">Card</option><option value="cheque">Cheque</option><option value="other">Other</option></select></Field></div>
          <label className="row proof-check"><input type="checkbox" checked={f.checked} onChange={(e) => setF({ ...f, checked: e.target.checked })} /> I saw this money arrive in our bank or UPI statement.</label>
          <p className="muted small" style={{ margin: 0 }}>A screenshot alone is not proof of payment. The same UTR cannot be recorded twice.</p>
        </>}
        {mode === 'reject' && <>
          <Field label="Why?" hint="For example: not found in the bank statement, wrong amount, not our account."><input className="input" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} autoFocus /></Field>
          <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={f.tell} onChange={(e) => setF({ ...f, tell: e.target.checked })} /> Tell the family on WhatsApp that we could not confirm it yet</label>
        </>}
      </div>
    </div>
  </Modal>;
}

export function LearnerFind({ onPick }: { onPick: (l: { id: string; name: string }) => void }) {
  const [text, setText] = useState(''); const d = useDebounced(text);
  const q = useFetch(() => d.trim().length < 2 ? Promise.resolve([] as any[]) : api.get(`/api/learners${qs({ search: d.trim(), page_size: 8 })}`).then((r) => r.data as any[]), [d]);
  return <div className="stack" style={{ gap: 4 }}>
    <input className="input" placeholder="Type a name, ID or mobile" aria-label="Find learner" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
    {(q.data ?? []).map((l: any) => <button key={l.id} className="btn sm ghost" style={{ justifyContent: 'flex-start' }} onClick={() => onPick({ id: l.id, name: `${l.full_name} · ${l.learner_code}` })}>{l.full_name} <span className="muted small">{l.learner_code}</span></button>)}
  </div>;
}
