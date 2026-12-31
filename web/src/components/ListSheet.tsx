import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, qs } from '../api';
import { fmtDate, fmtDateTime, fmtMoney } from '../format';
import { downloadSampleCsv } from '../sampleCsv';
import { Async, Modal, useFetch } from './ui';

/**
 * Click a number, see the records behind it. The list comes from /api/owner/list (same permission as the number), each row
 * opens its record, and the sheet links to the full page. Used on the owner page, the HR dashboard and wherever a count is shown.
 */
type Sheet = { key: string; filter?: string; extra?: Record<string, string | number> };
const show = (v: unknown, kind?: string) => v === null || v === undefined || v === '' ? '—' : kind === 'money' ? fmtMoney(Number(v)) : kind === 'datetime' ? fmtDateTime(String(v)) : kind === 'date' ? fmtDate(String(v)) : String(v);

export function ListSheet({ listKey, filter, extra, onClose }: { listKey: string; filter?: string; extra?: Record<string, string | number>; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/owner/list${qs({ key: listKey, filter, ...extra })}`).then((r) => r.data), [listKey, filter, JSON.stringify(extra ?? {})]); const nav = useNavigate();
  return <Modal wide title={q.data?.title ?? 'Loading…'} onClose={onClose} footer={<>
    {q.data?.rows?.length > 0 && <button className="btn" onClick={() => downloadSampleCsv(`${listKey}.csv`, q.data.columns.map((c: any) => c.label), q.data.rows.map((r: any) => q.data.columns.map((c: any) => show(r.cells[c.key], c.kind === 'money' ? undefined : c.kind))))}>⬇ CSV</button>}
    {q.data?.link && <Link className="btn" to={q.data.link} onClick={onClose}>Open the full page</Link>}
    <button className="btn primary" onClick={onClose}>Close</button></>}>
    <Async q={q}>{(d: any) => !d.rows.length ? <p className="muted" style={{ margin: 0 }}>Nothing here right now.</p> : <div style={{ maxHeight: '60vh', overflow: 'auto' }}>
      <p className="small muted" style={{ marginTop: 0 }}>{d.rows.length}{d.truncated ? '+' : ''} {d.rows.length === 1 ? 'record' : 'records'}{d.rows.some((r: any) => r.to) ? '. Click a row to open it.' : '.'}</p>
      <table className="t"><thead><tr>{d.columns.map((c: any) => <th key={c.key} className={c.kind === 'money' ? 'right' : undefined}>{c.label}</th>)}</tr></thead><tbody>
        {d.rows.map((r: any, i: number) => <tr key={i} style={{ cursor: r.to ? 'pointer' : undefined }} onClick={() => { if (r.to) { onClose(); nav(r.to); } }}>
          {d.columns.map((c: any, j: number) => <td key={c.key} className={c.kind === 'money' ? 'right' : undefined}>{j === 0 ? <b>{show(r.cells[c.key], c.kind)}</b> : show(r.cells[c.key], c.kind)}</td>)}</tr>)}
      </tbody></table></div>}</Async>
  </Modal>;
}

/** const [open, sheet] = useListSheet(); … onClick={() => open('staff_not_in')} … {sheet} */
export function useListSheet(): [(key: string, filter?: string, extra?: Record<string, string | number>) => void, ReactNode] {
  const [s, setS] = useState<Sheet | null>(null);
  return [(key, filter, extra) => setS({ key, filter, extra }), s ? <ListSheet listKey={s.key} filter={s.filter} extra={s.extra} onClose={() => setS(null)} /> : null];
}

/** A number card you can click. Looks like the other cards; shows it is clickable on hover and with the keyboard. */
export function StatTile({ value, label, sub, onClick, to, tone, accent }: { value: ReactNode; label: ReactNode; sub?: ReactNode; onClick?: () => void; to?: string; tone?: string; accent?: string }) {
  const body = <><div className="muted small">{label}</div><div style={{ fontSize: 26, fontWeight: 800, lineHeight: 1.2, color: tone }}>{value}</div>{sub && <div className="small muted">{sub}</div>}
    {(onClick || to) && <div className="stat-tile-more small">{to ? 'Open →' : 'View list →'}</div>}</>;
  if (to) return <Link to={to} className="card card-pad stat-tile" style={{ padding: 14, borderLeft: `4px solid ${accent ?? '#e2e8f0'}`, display: 'block', color: 'inherit', textDecoration: 'none' }}>{body}</Link>;
  return onClick
    ? <button type="button" className="card card-pad stat-tile" onClick={onClick} style={{ padding: 14, borderLeft: `4px solid ${accent ?? '#e2e8f0'}`, textAlign: 'left', width: '100%', cursor: 'pointer', font: 'inherit', color: 'inherit' }}>{body}</button>
    : <div className="card card-pad" style={{ padding: 14, borderLeft: `4px solid ${accent ?? '#e2e8f0'}` }}>{body}</div>;
}
