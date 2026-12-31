import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, PageHead, useFetch } from '../components/ui';
import { fmtMoney, fmtNum } from '../format';

/**
 * Phase 59: the owner's phone page. One screen with today's money, sales, classes, staff and month profit, each shown only to people
 * allowed to see it. Figures come straight from the records (payments, leads, sessions, attendance, expenses); nothing is estimated.
 */
const tile = (label: string, value: React.ReactNode, sub?: React.ReactNode, to?: string, tone?: string) => {
  const body = <div className="card card-pad" style={{ padding: 14, borderLeft: `4px solid ${tone ?? '#e2e8f0'}` }}><div className="muted small">{label}</div><div style={{ fontSize: 26, fontWeight: 800, lineHeight: 1.2 }}>{value}</div>{sub && <div className="small muted">{sub}</div>}</div>;
  return to ? <Link to={to} style={{ color: 'inherit', textDecoration: 'none' }}>{body}</Link> : body;
};
export function OwnerToday() {
  const { can } = useAuth(); const q = useFetch(() => api.get('/api/owner/today').then((r) => r.data), []);
  const [at, setAt] = useState(new Date());
  useEffect(() => { const t = setInterval(() => { q.reload(); setAt(new Date()); }, 120_000); return () => clearInterval(t); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  return <div style={{ maxWidth: 720, margin: '0 auto' }}>
    <PageHead title="Today at a glance" sub={`Updated ${at.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}. Add this page to your phone's home screen for one-tap access.`} actions={<button className="btn" onClick={() => { q.reload(); setAt(new Date()); }}>Refresh</button>} />
    <Async q={q}>{(d: any) => <div className="stack">
      {d.money && <section><h3 style={{ margin: '4px 0 8px' }}>💰 Money</h3><div className="grid-2" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
        {tile('Collected today', fmtMoney(d.money.today), `${d.money.today_payments} payment(s)${d.money.today_online ? ` · ${fmtMoney(d.money.today_online)} online` : ''}`, can('fee:read') ? '/fees' : undefined, '#16a34a')}
        {tile('This month', fmtMoney(d.money.month), `${d.money.month_payments} payment(s)`, undefined, '#16a34a')}</div>
        <p className="muted small" style={{ margin: '4px 0 0' }}>Only payments recorded or confirmed by the payment provider count.</p></section>}
      {d.profit && <section><h3 style={{ margin: '4px 0 8px' }}>📊 Profit, {d.profit.month}</h3><div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
        {tile('Income', fmtMoney(d.profit.income))}{tile('Costs', fmtMoney(d.profit.costs))}{tile('Profit', fmtMoney(d.profit.profit), undefined, '/branch-compare', d.profit.profit >= 0 ? '#16a34a' : '#dc2626')}</div>
        <p className="muted small" style={{ margin: '4px 0 0' }}>{d.profit.note}</p></section>}
      {d.sales && <section><h3 style={{ margin: '4px 0 8px' }}>📞 Sales</h3><div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
        {tile('New enquiries today', fmtNum(d.sales.new_leads), undefined, '/crm')}
        {tile('Follow-ups due today', fmtNum(d.sales.follow_ups_today), d.sales.follow_ups_overdue ? <span style={{ color: '#dc2626' }}>{d.sales.follow_ups_overdue} overdue</span> : 'none overdue', '/crm', d.sales.follow_ups_overdue ? '#dc2626' : undefined)}
        {tile('Demo classes today', `${d.sales.demo_booked} booked`, `${d.sales.demo_attended} attended · ${d.sales.demo_no_show} no-show · ${d.sales.demo_slots} slot(s)`)}
        {tile('Enrolled today', fmtNum(d.sales.enrolled_today), undefined, undefined, '#2563eb')}</div></section>}
      {d.classes && <section><h3 style={{ margin: '4px 0 8px' }}>🧑‍🏫 Classes today</h3><div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
        {tile('Planned', fmtNum(d.classes.total))}{tile('Done', fmtNum(d.classes.done))}{tile('Live now', fmtNum(d.classes.live))}{tile('Cancelled', fmtNum(d.classes.cancelled), undefined, undefined, d.classes.cancelled ? '#f59e0b' : undefined)}</div></section>}
      {d.staff && <section><h3 style={{ margin: '4px 0 8px' }}>👥 Staff</h3><div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
        {tile('Checked in now', `${d.staff.checked_in_now} / ${d.staff.active}`, `${d.staff.came_today} came today · ${d.staff.on_leave} on leave`, '/hrms/attendance')}
        {tile('Waiting for approval', fmtNum(d.staff.approvals_waiting), 'leave and requests', '/hrms/approvals', d.staff.approvals_waiting ? '#f59e0b' : undefined)}
        {tile('Field visits today', fmtNum(d.staff.visits_today), undefined, '/hrms/tracking')}
        {tile('Tracking alerts today', fmtNum(Object.values(d.staff.tracking_alerts ?? {}).reduce((a: number, b: any) => a + Number(b), 0)), Object.entries(d.staff.tracking_alerts ?? {}).map(([k, n]) => `${String(k).replace('_', ' ')}: ${n}`).join(' · ') || 'none', '/hrms/tracking')}</div></section>}
      {!d.money && !d.sales && !d.classes && !d.staff && !d.profit && <p className="muted">Nothing to show for your role.</p>}
    </div>}</Async>
  </div>;
}
