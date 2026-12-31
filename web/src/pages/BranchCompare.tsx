import { useState } from 'react';
import { api } from '../api';
import { Async, Empty, PageHead, useFetch } from '../components/ui';
import { fmtMoney, fmtNum } from '../format';

/** Phase 59: branches side by side over up to 12 months: income, costs, profit, HRMS salaries on each branch, leads and enrolments, all from recorded data. */
const thisMonth = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);
const back = (m: string, n: number) => { const [y, mm] = m.split('-').map(Number); const t = y! * 12 + (mm! - 1) - n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
const METRIC: Record<string, string> = { income: 'Income', costs: 'Costs', profit: 'Profit', hr_salaries: 'HRMS salaries', profit_after_hr: 'Profit after HRMS salaries', leads: 'Leads', enrolments: 'Enrolments' };
const money = new Set(['income', 'costs', 'profit', 'hr_salaries', 'profit_after_hr']);
export function BranchCompare() {
  const [f, setF] = useState({ from: back(thisMonth(), 2), to: thisMonth() }); const [metric, setMetric] = useState('profit_after_hr');
  const q = useFetch(() => api.get(`/api/ops/branch-compare?from=${f.from}&to=${f.to}`).then((r) => r.data), [f.from, f.to]);
  const show = (k: string, v: number) => (money.has(k) ? fmtMoney(v) : fmtNum(v));
  return <>
    <PageHead title="Branch comparison" sub="Each branch side by side. Income and costs come from payments and expenses; HRMS salaries are put on the employee's branch (set in HRMS → Field setup → People)." actions={
      <button className="btn" onClick={() => void api.getFile(`/api/ops/branch-compare?from=${f.from}&to=${f.to}&format=csv`, `branches-${f.from}-${f.to}.csv`)}>Download CSV</button>} />
    <div className="row gap-s wrap" style={{ marginBottom: 8 }}><input type="month" className="input" style={{ width: 160 }} value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="From month" />
      <input type="month" className="input" style={{ width: 160 }} value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="To month" />
      <select className="input" style={{ width: 230 }} value={metric} onChange={(e) => setMetric(e.target.value)} aria-label="Show by month">{Object.entries(METRIC).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <span className="muted small">At most 12 months.</span></div>
    <Async q={q}>{(d: any) => !d.branches.length ? <Empty icon="🏢" title="Nothing recorded in these months" /> : <div className="stack">
      <div className="card" style={{ overflow: 'auto' }}><table className="t"><thead><tr><th>Branch</th>{Object.values(METRIC).map((l) => <th key={l} className="right">{l}</th>)}<th className="right">Margin</th><th className="right">Income per enrolment</th></tr></thead><tbody>
        {d.branches.map((b: any) => <tr key={b.branch_id ?? 'none'}><td><b>{b.branch}</b></td>{Object.keys(METRIC).map((k) => <td key={k} className="right" style={k.startsWith('profit') && b.totals[k] < 0 ? { color: '#dc2626' } : undefined}>{show(k, b.totals[k])}</td>)}
          <td className="right">{b.totals.margin_pct == null ? '—' : `${b.totals.margin_pct}%`}</td><td className="right">{b.totals.per_enrolment_income == null ? '—' : fmtMoney(b.totals.per_enrolment_income)}</td></tr>)}</tbody></table></div>
      <div className="card" style={{ overflow: 'auto' }}><h3 style={{ margin: '12px 12px 0' }}>{METRIC[metric]} by month</h3><table className="t"><thead><tr><th>Branch</th>{d.months.map((m: string) => <th key={m} className="right">{m}</th>)}</tr></thead><tbody>
        {d.branches.map((b: any) => { const max = Math.max(1, ...d.branches.flatMap((x: any) => d.months.map((m: string) => Math.abs(Number(x.months[m]?.[metric] ?? 0)))));
          return <tr key={b.branch_id ?? 'none'}><td>{b.branch}</td>{d.months.map((m: string) => { const v = Number(b.months[m]?.[metric] ?? 0);
            return <td key={m} className="right"><div>{show(metric, v)}</div><div style={{ height: 4, marginLeft: 'auto', width: `${Math.round(Math.abs(v) / max * 100)}%`, background: v < 0 ? '#dc2626' : '#2563eb', borderRadius: 2 }} /></td>; })}</tr>; })}</tbody></table></div>
      <p className="muted small">Costs include branch expenses and the older Operations payroll runs; “HRMS salaries” is salary sent or paid through HRMS (gross after loss of pay, plus overtime, bonus and employer ESI). If you pay staff through both, count each person in one only.</p>
    </div>}</Async>
  </>;
}
