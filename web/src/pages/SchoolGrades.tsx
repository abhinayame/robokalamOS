import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Stat, useAction, useFetch, useToast } from '../components/ui';
import { fmtDate, fmtDateTime } from '../format';

/**
 * Phase 46: school grades. Shows how many children are in each grade, and once a year — from the month the school year starts — moves
 * everyone up by one after a preview. The move-up can be undone; children whose grade was changed by hand since then are left alone.
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export default function SchoolGrades() {
  const { can } = useAuth(); const manage = can('learner:update');
  const q = useFetch(() => api.get('/api/grades').then((r) => r.data as any), []);
  const [preview, setPreview] = useState(false);
  const { busy, run } = useAction();
  const undo = (h: any) => { if (confirm(`Undo the ${h.school_year} move-up? Children still at the grade it gave them go back one grade. Anyone changed by hand since then is left alone.`))
    void run(async () => { const r = await api.post(`/api/grades/promotions/${h.id}/undo`); q.reload(); return r; }, 'Move-up undone.'); };
  const setMonth = (m: number) => void run(async () => { const r = await api.put('/api/grades/settings', { start_month: m }); q.reload(); return r; }, 'Saved.');
  return <>
    <PageHead title="School grades" sub="Each child's grade at school, used for batches, events, campaigns and course suggestions. Move everyone up once a year." />
    <Async q={q}>{(d) => {
      const max = Math.max(1, ...d.distribution.map((x: any) => x.learners));
      const total = d.distribution.reduce((s: number, x: any) => s + x.learners, 0);
      return <div className="stack">
        <div className="grid cols-3">
          <Stat label="Children with a grade" value={total} icon="🎒" hue="sky" />
          <Stat label="Grade not known" value={d.no_grade} icon="❔" hue="butter" sub={d.no_grade ? <Link to="/learners?no_grade=true">Fill them in</Link> : 'All recorded'} />
          <Stat label={`Due to move up for ${d.school_year}`} value={d.due} icon="⬆️" hue="mint" sub={d.done_this_year ? `Done ${fmtDate(d.done_this_year.run_at)}` : `School year starts ${fmtDate(d.year_starts)}`} />
        </div>
        <div className="card"><div className="card-head"><h2>Children by grade</h2>
          {manage && <button className="btn primary" disabled={busy || !!d.done_this_year || !d.due} onClick={() => setPreview(true)}>{d.done_this_year ? `Moved up for ${d.school_year}` : 'Move everyone up a grade…'}</button>}</div>
          {!d.distribution.length ? <Empty icon="🎒" title="No grades recorded yet">Add a grade when you create or edit a learner. Grades from demo bookings are filled in for you.</Empty>
            : <div className="card-pad grade-bars">{d.distribution.map((x: any) => <div key={x.grade} className="grade-bar">
              <span className="grade-bar-label">{x.label}</span><span className="grade-bar-track"><span style={{ width: `${Math.round((x.learners / max) * 100)}%` }} /></span><b>{x.learners}</b></div>)}</div>}
        </div>
        <div className="grid cols-2">
          <div className="card"><div className="card-head"><h2>Move-ups</h2></div>
            {!d.history.length ? <Empty icon="📅" title="No move-ups yet">The first one is offered when the school year starts.</Empty> : d.history.map((h: any) => <div key={h.id} className="m-card" style={{ alignItems: 'center' }}>
              <div className="grow"><b>{h.school_year}</b> · {h.moved} moved up<div className="muted small">{fmtDateTime(h.run_at)}{h.run_by_name ? ` by ${h.run_by_name}` : ''}{h.undone_at ? ` · undone ${fmtDateTime(h.undone_at)}${h.undone_by_name ? ` by ${h.undone_by_name}` : ''}` : ''}</div></div>
              {h.undone_at ? <Badge>Undone</Badge> : manage ? <button className="btn sm" disabled={busy} onClick={() => undo(h)}>Undo</button> : <Badge tone="ok">Done</Badge>}</div>)}</div>
          <div className="card card-pad"><h2 style={{ marginTop: 0 }}>School year</h2>
            <Field label="The school year starts in" hint="The move-up is offered from the first day of this month. A grade set on or after that day already counts for the new year.">
              <select className="select" disabled={!manage || busy} value={d.start_month} onChange={(e) => setMonth(Number(e.target.value))}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></Field></div>
        </div>
      </div>;
    }}</Async>
    {preview && <PreviewModal close={() => setPreview(false)} done={() => { setPreview(false); q.reload(); }} />}
  </>;
}

function PreviewModal({ close, done }: { close: () => void; done: () => void }) {
  const p = useFetch(() => api.get('/api/grades/preview').then((r) => r.data as any), []);
  const { busy, run } = useAction(); const toast = useToast();
  const go = () => run(async () => { const r = await api.post('/api/grades/promote'); toast(`${r.data.moved} children moved up for ${r.data.school_year}.`); done(); });
  return <Modal wide title="Move everyone up a grade" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button>
    <button className="btn primary" disabled={busy || !p.data?.total} onClick={() => void go()}>{busy ? 'Moving…' : `Move ${p.data?.total ?? ''} children up`}</button></>}>
    <Async q={p}>{(d) => !d.total ? <Empty icon="✅" title="Nobody to move">Everyone's grade already counts for {d.school_year}.</Empty> : <div className="stack" style={{ gap: 10 }}>
      <p className="muted" style={{ margin: 0 }}>For the {d.school_year} school year (from {fmtDate(d.year_starts)}). Archived children and grades set since the year began are not changed{d.already_current ? ` (${d.already_current} already current)` : ''}. You can undo this afterwards.</p>
      <div className="table-wrap"><table className="t"><thead><tr><th>From</th><th>To</th><th className="right">Children</th></tr></thead><tbody>
        {d.moves.map((m: any) => <tr key={m.from}><td>{m.from_label}</td><td><b>{m.to_label}</b></td><td className="right">{m.learners}</td></tr>)}</tbody></table></div>
      <details><summary className="small">See some of the children ({Math.min(d.sample.length, d.total)} of {d.total})</summary>
        <div className="chips" style={{ marginTop: 8 }}>{d.sample.map((s: any) => <Badge key={s.id}>{s.full_name}: {s.label} → {s.next_label}</Badge>)}</div></details>
    </div>}</Async>
  </Modal>;
}
