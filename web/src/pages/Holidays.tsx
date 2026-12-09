import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, useAction, useFetch, useToast } from '../components/ui';
import { fmtDate } from '../format';

/**
 * Phase 45: the holiday calendar. Closing a branch (or every branch) for some days pauses class and fee reminders for its families, sends
 * ONE notice per family, and cancels the classes in those days or moves them a week on. Reopening undoes the class changes still ahead.
 */
const ACTION: Record<string, string> = { cancel: 'Classes cancelled', shift: 'Classes moved a week on', none: 'Classes unchanged' };
const today = () => new Intl.DateTimeFormat('en-CA').format(new Date());

export default function Holidays() {
  const { can } = useAuth(); const manage = can('calendar:manage');
  const q = useFetch(() => api.get('/api/closures').then((r) => r.data as any[]), []);
  const [adding, setAdding] = useState(false);
  const { busy, run } = useAction();
  const t = today();
  const upcoming = (q.data ?? []).filter((c) => String(c.to_date).slice(0, 10) >= t); const past = (q.data ?? []).filter((c) => String(c.to_date).slice(0, 10) < t);
  const reopen = (c: any) => { if (confirm(`Reopen for "${c.title}"? Cancelled classes still ahead come back, and moved classes go back to their first time. No new message is sent.`))
    void run(async () => { const r = await api.del(`/api/closures/${c.id}`); q.reload(); return r; }, 'Reopened. Classes still ahead are back.'); };
  const Row = ({ c }: { c: any }) => <div className="card holiday-row">
    <div className="holiday-date"><b>{fmtDate(c.from_date)}</b>{String(c.from_date).slice(0, 10) !== String(c.to_date).slice(0, 10) && <span>to {fmtDate(c.to_date)}</span>}</div>
    <div className="holiday-main"><b>{c.title}</b>
      <div className="row wrap" style={{ gap: 6 }}><Badge>{c.branch_name ?? 'All branches'}</Badge><Badge tone="info">{ACTION[c.class_action] ?? c.class_action}</Badge>
        {(c.sessions_cancelled > 0 || c.sessions_moved > 0) && <span className="muted small">{c.sessions_cancelled ? `${c.sessions_cancelled} cancelled` : ''}{c.sessions_cancelled && c.sessions_moved ? ' · ' : ''}{c.sessions_moved ? `${c.sessions_moved} moved` : ''}</span>}
        {c.notice_sent_at ? <span className="muted small">Notice sent to {c.notice_count} famil{c.notice_count === 1 ? 'y' : 'ies'}</span> : <span className="muted small">No notice sent</span>}</div>
      {c.notice_text && <p className="small muted holiday-notice">“{c.notice_text}”</p>}</div>
    {manage && String(c.to_date).slice(0, 10) >= t && <button className="btn sm" disabled={busy} onClick={() => reopen(c)}>Reopen</button>}
  </div>;
  return <>
    <PageHead title="Holiday calendar" sub="Close a branch for holidays or events: reminders pause, each family gets one notice, and classes are cancelled or moved a week on." actions={manage ? <button className="btn primary" onClick={() => setAdding(true)}>＋ Add a closure</button> : undefined} />
    <Async q={q}>{() => <div className="stack">
      {!upcoming.length ? <div className="card"><Empty icon="🏖️" title="No closures coming up">{manage ? 'Add a holiday or event closure, and the families of that branch hear about it once.' : 'Nothing is closed in the coming days.'}</Empty></div>
        : <><h2 className="section-h">Coming up</h2>{upcoming.map((c) => <Row key={c.id} c={c} />)}</>}
      {past.length > 0 && <><h2 className="section-h">Past</h2>{past.slice(0, 20).map((c) => <Row key={c.id} c={c} />)}</>}
    </div>}</Async>
    {adding && <ClosureModal close={() => setAdding(false)} done={() => { setAdding(false); q.reload(); }} />}
  </>;
}

function ClosureModal({ close, done }: { close: () => void; done: () => void }) {
  const branches = useFetch(() => api.get('/api/branches').then((r) => r.data as any[]), []);
  const tpls = useFetch(() => api.get('/api/engage/templates').then((r) => (r.data as any[]).filter((x) => x.status === 'active' && x.variable_names?.length === 1)).catch(() => [] as any[]), []);
  const [f, setF] = useState({ title: '', branch_id: '', from_date: today(), to_date: today(), class_action: 'cancel', notify: true, notice_text: '', template_id: '' });
  const [preview, setPreview] = useState<any>(null);
  const { busy, run } = useAction(); const toast = useToast();
  const payload = () => ({ ...f, branch_id: f.branch_id || null, notice_text: f.notice_text.trim() || null, template_id: f.template_id || null });
  const check = () => run(async () => { const r = await api.post('/api/closures/preview', payload()); setPreview(r.data); if (!f.notice_text) setF((x) => ({ ...x, notice_text: r.data.notice })); });
  const save = () => run(async () => { const r = await api.post('/api/closures', payload()); const s = r.data.sent ?? {};
    toast(`Closed. ${r.data.cancelled} class${r.data.cancelled === 1 ? '' : 'es'} cancelled, ${r.data.moved} moved.${f.notify ? ` Notice: ${s.whatsapp} on WhatsApp, ${s.template} by template, ${s.email} by e-mail${s.not_reached ? `, ${s.not_reached} not reached` : ''}.` : ''}`); done(); });
  const set = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setPreview(null); };
  return <Modal wide title="Add a closure" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button>
    {!preview ? <button className="btn primary" disabled={busy || f.title.trim().length < 2 || f.to_date < f.from_date} onClick={() => void check()}>Check what changes</button>
      : <button className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? 'Closing…' : `Close${f.notify ? ' and notify' : ''}`}</button>}</>}>
    <div className="stack" style={{ gap: 10 }}>
      <Field label="What is it?"><input className="input" value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder="Sankranti holidays, annual day…" autoFocus /></Field>
      <div className="row wrap" style={{ gap: 10 }}>
        <Field label="Branch"><select className="input" value={f.branch_id} onChange={(e) => set({ branch_id: e.target.value })}><option value="">All branches</option>{(branches.data ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="From"><input className="input" type="date" min={today()} value={f.from_date} onChange={(e) => set({ from_date: e.target.value, to_date: e.target.value > f.to_date ? e.target.value : f.to_date })} /></Field>
        <Field label="To (inclusive)"><input className="input" type="date" min={f.from_date} value={f.to_date} onChange={(e) => set({ to_date: e.target.value })} /></Field>
      </div>
      <Field label="Classes on these days"><div className="row wrap" style={{ gap: 6 }} role="radiogroup" aria-label="Classes on these days">
        {([['cancel', 'Cancel them'], ['shift', 'Move each a week on'], ['none', 'Leave as they are']] as const).map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={f.class_action === v} className={`btn sm ${f.class_action === v ? 'primary' : ''}`} onClick={() => set({ class_action: v })}>{l}</button>)}</div></Field>
      {f.class_action === 'shift' && <p className="muted small" style={{ margin: 0 }}>A class moves to the same weekday and time in the first week after the closure. If that time is already taken, the class is cancelled instead.</p>}
      <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={f.notify} onChange={(e) => set({ notify: e.target.checked })} /> Send one notice to each family</label>
      {f.notify && <>
        <Field label="Notice" hint="Leave empty to use the suggested wording. Sent on WhatsApp to families who wrote in the last day; others get the template below or an e-mail."><textarea className="input" rows={3} maxLength={900} value={f.notice_text} onChange={(e) => setF({ ...f, notice_text: e.target.value })} /></Field>
        <Field label="Template for families outside WhatsApp's 24-hour window (optional)" hint="An approved template with one value, e.g. “centre_closure_notice” from the Templates gallery. Without one, those families get e-mail.">
          <select className="input" value={f.template_id} onChange={(e) => set({ template_id: e.target.value })}><option value="">E-mail them instead</option>{(tpls.data ?? []).map((x: any) => <option key={x.id} value={x.id}>{x.name} ({x.language})</option>)}</select></Field>
      </>}
      {preview && <div className="banner">
        <b>{preview.sessions} class{preview.sessions === 1 ? '' : 'es'}</b> fall in these days{preview.batches.length ? ` (${preview.batches.slice(0, 6).join(', ')}${preview.batches.length > 6 ? '…' : ''})` : ''}. {f.notify ? <><b>{preview.families} famil{preview.families === 1 ? 'y' : 'ies'}</b> will get the notice.</> : 'No notice will be sent.'} Class and fee reminders pause for these families while closed; receipts still go out.
      </div>}
    </div>
  </Modal>;
}
