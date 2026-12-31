import { Fragment, useState } from 'react';
import { api, qs } from '../api';
import { Async, Empty, PageHead, Pager, useFetch } from '../components/ui';
import { fmtDateTime } from '../format';

const AREA: Record<string, string> = { auth: 'Sign-ins', learner: 'Learners', batch: 'Batches', permission: 'Permission changes', user: 'Users', organization: 'Organization', hr: 'HRMS', fee: 'Fees', crm: 'CRM', inventory: 'Stock' };
/** Phase 59: the audit viewer: by area, record type, person, date range and free text, with CSV export of what is shown. */
export default function Audit() {
  const [page, setPage] = useState(1);
  const [f, setF] = useState({ action: '', entity_type: '', actor_user_id: '', from: '', to: '', q: '' }); const [text, setText] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const facets = useFetch(() => api.get('/api/audit/facets').then((r) => r.data), []);
  const set = (k: keyof typeof f, v: string) => { setF({ ...f, [k]: v }); setPage(1); };
  const filt = { ...f, action: f.action ? `${f.action}.` : '' };
  const q = useFetch(() => api.get(`/api/audit${qs({ page, page_size: 30, ...filt })}`), [page, f.action, f.entity_type, f.actor_user_id, f.from, f.to, f.q]);
  return (
    <>
      <PageHead title="Audit log" sub="Who did what, and what changed. Entries cannot be edited." actions={<button className="btn" onClick={() => void api.getFile(`/api/audit${qs({ ...filt, format: 'csv' })}`, `audit-log${f.from ? `-${f.from}` : ''}.csv`)}>Download CSV</button>} />
      <div className="card">
        <form className="row gap-s wrap" style={{ padding: 12 }} onSubmit={(e) => { e.preventDefault(); set('q', text.trim()); }}>
          <select className="select" style={{ maxWidth: 200 }} value={f.action} onChange={(e) => set('action', e.target.value)} aria-label="Area">
            <option value="">All areas</option>{(facets.data?.areas ?? []).map((a: any) => <option key={a.area} value={a.area}>{AREA[a.area] ?? a.area} ({a.n})</option>)}</select>
          <select className="select" style={{ maxWidth: 200 }} value={f.entity_type} onChange={(e) => set('entity_type', e.target.value)} aria-label="Record type">
            <option value="">All record types</option>{(facets.data?.types ?? []).map((t: any) => <option key={t.type} value={t.type}>{t.type.replace(/_/g, ' ')} ({t.n})</option>)}</select>
          <select className="select" style={{ maxWidth: 220 }} value={f.actor_user_id} onChange={(e) => set('actor_user_id', e.target.value)} aria-label="Who">
            <option value="">Everyone</option>{(facets.data?.actors ?? []).map((a: any) => <option key={a.id} value={a.id}>{a.email ?? a.id} ({a.n})</option>)}</select>
          <input type="date" className="input" style={{ width: 160 }} value={f.from} onChange={(e) => set('from', e.target.value)} aria-label="From" />
          <input type="date" className="input" style={{ width: 160 }} value={f.to} onChange={(e) => set('to', e.target.value)} aria-label="To" />
          <input className="input" style={{ width: 220 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="Search action, email, IP, details" aria-label="Search" />
          <button className="btn" type="submit">Search</button>
          {Object.values(f).some(Boolean) && <button className="btn ghost" type="button" onClick={() => { setF({ action: '', entity_type: '', actor_user_id: '', from: '', to: '', q: '' }); setText(''); setPage(1); }}>Clear</button>}
        </form>
        <Async q={q}>{(r: any) => !r.data.length ? <Empty icon="🧾" title="Nothing matches" /> : (
          <>
            <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th><th /></tr></thead><tbody>
              {r.data.map((a: any) => <Fragment key={a.id}>
                <tr key={a.id}><td className="small nowrap">{fmtDateTime(a.created_at)}</td><td>{a.actor_email ?? 'System'}</td><td className="mono">{a.action}</td><td className="small">{a.entity_type}{a.entity_id ? <span className="muted mono"> {String(a.entity_id).slice(0, 8)}</span> : ''}</td>
                  <td className="right">{(a.previous_data || a.new_data) && <button className="btn sm ghost" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? 'Hide' : 'Details'}</button>}</td></tr>
                {open === a.id && <tr key={`${a.id}d`}><td colSpan={5}><div className="grid cols-2"><div><b className="small">Before</b><pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(a.previous_data, null, 2) ?? '—'}</pre></div><div><b className="small">After</b><pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(a.new_data, null, 2) ?? '—'}</pre></div></div></td></tr>}</Fragment>)}</tbody></table></div>
            <Pager meta={r.meta} onPage={setPage} />
          </>)}</Async>
      </div>
    </>
  );
}
