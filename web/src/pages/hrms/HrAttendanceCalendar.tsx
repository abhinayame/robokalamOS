import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, qs } from '../../api';
import { useAuth } from '../../auth';
import { Async, Field, Modal, useAction, useFetch, useToast } from '../../components/ui';
import { AUTO_TONE, MARK_TONE, toneOf } from './attTones';
import { HR_RED, HrBand, LEAVE_LABEL, hm, thisMonth } from './HrSelf';

const WD = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const key = (u: string, d: string) => `${u}|${d}`;
const niceDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * HRMS → Attendance calendar. Every employee × every day of the month, one coloured box per day.
 * Click a box to set the day (present, absent, half day, left early, permission, paid holiday...), or select several
 * boxes (a whole day column or a person's row) and set them together. Solid colours are HR's choices; light colours
 * come from check-ins, approved leave and holidays. Payroll uses what is shown here.
 */
export function HrAttendanceCalendar() {
  const { can } = useAuth(); const manage = can('hr:manage'); const nav = useNavigate();
  const [month, setMonth] = useState(thisMonth()); const [dept, setDept] = useState('');
  const settings = useFetch(() => api.get('/api/hr/settings').then((r) => r.data), []);
  const q = useFetch(() => api.get(`/api/hr/attendance/grid${qs({ month, department: dept })}`).then((r) => r.data), [month, dept]);
  const [multi, setMulti] = useState(false); const [sel, setSel] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<{ row: any; day: any } | null>(null);
  const [bulk, setBulk] = useState(false);
  const toggle = (keys: string[]) => setSel((s) => { const n = new Set(s); const allOn = keys.every((k) => n.has(k)); keys.forEach((k) => (allOn ? n.delete(k) : n.add(k))); return n; });
  const clear = () => setSel(new Set());

  return <>
    <HrBand title="Attendance calendar" sub="Each box is one day. Click a box to change it. Solid colours were set by HR; light colours come from check-ins, approved leave and holidays. Payroll uses what you see here."
      actions={<div className="row gap-s wrap" style={{ alignItems: 'center' }}>
        <input className="input" type="month" style={{ width: 170 }} value={month} onChange={(e) => { setMonth(e.target.value || thisMonth()); clear(); }} aria-label="Month" />
        <select className="input" style={{ width: 200 }} value={dept} onChange={(e) => { setDept(e.target.value); clear(); }} aria-label="Department"><option value="">All departments</option>{(settings.data?.departments ?? []).map((d: string) => <option key={d}>{d}</option>)}</select>
        {manage && <label className="btn" style={{ gap: 6 }}><input type="checkbox" checked={multi} onChange={(e) => { setMulti(e.target.checked); clear(); }} /> Select several</label>}
      </div>} />
    <Legend />
    {multi && <div className="card card-pad row wrap gap-s" style={{ position: 'sticky', top: 64, zIndex: 3, alignItems: 'center', borderColor: HR_RED }}>
      <b>{sel.size} day{sel.size === 1 ? '' : 's'} selected.</b>
      <span className="small muted">Click boxes, a date at the top (whole day for everyone) or a name (their whole month).</span>
      <div style={{ flex: 1 }} />
      <button className="btn sm" disabled={!sel.size} onClick={clear}>Clear</button>
      <button className="btn sm primary" style={{ background: HR_RED, borderColor: HR_RED }} disabled={!sel.size} onClick={() => setBulk(true)}>Set status…</button>
    </div>}
    <Async q={q} empty={(d: any) => !d.rows.length}>{(d: any) => {
      const days: string[] = d.rows[0].days.map((x: any) => x.date);
      return <div className="card" style={{ overflow: 'auto', maxHeight: '72vh' }}>
        <table className="att-cal" style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: 12, minWidth: '100%' }}>
          <thead><tr>
            <th style={th({ left: 0, zIndex: 3, minWidth: 190, textAlign: 'left' })}>Employee</th>
            {days.map((dt) => { const wd = new Date(`${dt}T00:00:00Z`).getUTCDay(); const isToday = dt === d.today;
              return <th key={dt} style={th({ cursor: multi ? 'pointer' : 'default', color: wd === 0 ? HR_RED : undefined, background: isToday ? '#fff1f2' : '#fff' })}
                title={multi ? 'Select this day for everyone' : niceDate(dt)} onClick={() => multi && toggle(d.rows.filter((r: any) => !r.locked).map((r: any) => key(r.user_id, dt)))}>
                <div style={{ fontWeight: 700 }}>{Number(dt.slice(8))}</div><div className="muted" style={{ fontWeight: 400 }}>{WD[wd]}</div></th>; })}
            {['P', 'HD', 'L', 'A', 'Late'].map((h) => <th key={h} style={th({ background: '#f8fafc' })} title={{ P: 'Present + work from home', HD: 'Half days', L: 'Leave days', A: 'Absent', Late: 'Late check-ins' }[h]}>{h}</th>)}
          </tr></thead>
          <tbody>{d.rows.map((r: any) => <tr key={r.user_id}>
            <td style={td({ position: 'sticky', left: 0, zIndex: 2, background: '#fff', textAlign: 'left', cursor: 'pointer', minWidth: 190 })}
              onClick={() => (multi ? !r.locked && toggle(r.days.filter((x: any) => x.status !== 'upcoming' || x.mark).map((x: any) => key(r.user_id, x.date))) : nav(`/hrms/employees/${r.user_id}`))}
              title={multi ? 'Select this person\'s whole month' : 'Open the employee'}>
              <b>{r.full_name}</b>{r.locked && <span title="Salary for this month is paid: days are locked"> 🔒</span>}
              <div className="muted small">{[r.employee_code, r.department].filter(Boolean).join(' · ')}</div></td>
            {r.days.map((x: any) => { const t = toneOf(x); const k = key(r.user_id, x.date); const on = sel.has(k);
              return <td key={x.date} style={td({ padding: 2 })}>
                <button type="button" disabled={r.locked && multi} aria-label={`${r.full_name}, ${x.date}: ${t.label}`}
                  title={`${niceDate(x.date)}\n${t.label}${x.mark ? ' (set by HR)' : ''}${x.holiday ? `: ${x.holiday}` : ''}${x.leave_type ? ` · ${LEAVE_LABEL[x.leave_type] ?? x.leave_type}` : ''}${x.first_in ? `\nIn ${x.first_in}, out ${x.last_out ?? '—'}` : ''}${x.late ? '\nLate' : ''}${x.mark_note ? `\nNote: ${x.mark_note}` : ''}`}
                  onClick={() => (multi ? !r.locked && toggle([k]) : setOpen({ row: r, day: x }))}
                  style={{ width: 30, height: 30, borderRadius: 6, border: on ? `2px solid #0f172a` : x.late ? `2px solid ${HR_RED}` : '1px solid rgba(15,23,42,.08)', background: t.bg, color: t.fg,
                    fontWeight: 700, fontSize: 10, cursor: 'pointer', position: 'relative', boxShadow: on ? '0 0 0 2px #fff inset' : undefined, padding: 0 }}>
                  {t.code}{x.mark_note && <span style={{ position: 'absolute', top: 1, right: 2, fontSize: 7 }}>●</span>}
                </button></td>; })}
            {[r.totals.present + r.totals.wfh, r.totals.half_day ?? 0, r.totals.leave, r.totals.absent, r.totals.late].map((n: number, i: number) =>
              <td key={i} style={td({ background: '#f8fafc', fontWeight: 700, color: i === 3 && n ? '#b91c1c' : undefined })}>{n || '·'}</td>)}
          </tr>)}</tbody>
        </table>
      </div>;
    }}</Async>
    {open && <DayEditor row={open.row} day={open.day} manage={manage} onClose={() => setOpen(null)} onDone={() => { setOpen(null); q.reload(); }} />}
    {bulk && <BulkSet cells={[...sel]} onClose={() => setBulk(false)} onDone={() => { setBulk(false); clear(); q.reload(); }} />}
  </>;
}

const th = (x: React.CSSProperties): React.CSSProperties => ({ position: 'sticky', top: 0, zIndex: 2, background: '#fff', padding: '6px 2px', borderBottom: '1px solid #e2e8f0', textAlign: 'center', fontSize: 11, ...x });
const td = (x: React.CSSProperties): React.CSSProperties => ({ padding: '4px 6px', borderBottom: '1px solid #f1f5f9', textAlign: 'center', ...x });

function Legend() {
  return <div className="card card-pad" style={{ marginBottom: 12 }}>
    <div className="row wrap gap-s small" style={{ alignItems: 'center' }}>
      <b style={{ marginRight: 4 }}>Set by HR:</b>
      {Object.values(MARK_TONE).map((t) => <span key={t.code} className="row" style={{ gap: 4 }}><Chip t={t} />{t.label}</span>)}
    </div>
    <div className="row wrap gap-s small" style={{ alignItems: 'center', marginTop: 6 }}>
      <b style={{ marginRight: 4 }}>Automatic:</b>
      {(['present', 'wfh', 'leave', 'holiday', 'weekoff', 'absent'] as const).map((k) => <span key={k} className="row" style={{ gap: 4 }}><Chip t={AUTO_TONE[k]!} />{AUTO_TONE[k]!.label}</span>)}
      <span className="row" style={{ gap: 4 }}><span style={{ width: 18, height: 18, borderRadius: 4, border: `2px solid ${HR_RED}`, display: 'inline-block' }} />Late</span>
      <span className="row" style={{ gap: 4 }}>● has a note</span>
    </div>
  </div>;
}
const Chip = ({ t }: { t: { code: string; bg: string; fg: string } }) => <span style={{ minWidth: 22, height: 18, borderRadius: 4, background: t.bg, color: t.fg, fontSize: 9, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '0 3px' }}>{t.code}</span>;

function StatusButtons({ current, busy, onPick }: { current?: string | null; busy: boolean; onPick: (m: string) => void }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 6 }}>
    {Object.entries(MARK_TONE).map(([m, t]) => <button key={m} type="button" disabled={busy} onClick={() => onPick(m)} className="btn"
      style={{ justifyContent: 'flex-start', gap: 8, borderColor: current === m ? '#0f172a' : undefined, borderWidth: current === m ? 2 : 1 }}>
      <Chip t={t} /> {t.label}</button>)}
  </div>;
}

function DayEditor({ row, day, manage, onClose, onDone }: { row: any; day: any; manage: boolean; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState(day.mark_note ?? ''); const { busy, run } = useAction(); const t = toneOf(day);
  const save = (mark: string | null) => void run(async () => {
    const r = await api.put('/api/hr/attendance/marks', { user_ids: [row.user_id], dates: [day.date], mark, note: note.trim() || null });
    onDone(); return r;
  }, mark ? `Marked ${MARK_TONE[mark]!.label}${''}` : 'Back to automatic');
  return <Modal title={`${row.full_name} · ${niceDate(day.date)}`} onClose={onClose} footer={<>
    {manage && day.mark && <button className="btn" disabled={busy || row.locked} onClick={() => save(null)}>Back to automatic</button>}
    <button className="btn" onClick={onClose}>Close</button></>}>
    <div style={{ display: 'grid', gap: 10 }}>
      <div className="row gap-s" style={{ alignItems: 'center' }}><Chip t={t} /><b>{t.label}</b>{day.mark && <span className="small muted">(set by HR)</span>}</div>
      <div className="small muted">
        {day.first_in ? <>Checked in {day.first_in}, out {day.last_out ?? '—'}{day.minutes ? ` · ${hm(day.minutes)}` : ''}{day.late ? ' · late' : ''}. </> : 'No check-in. '}
        {day.leave_type && <>Leave: {LEAVE_LABEL[day.leave_type] ?? day.leave_type}. </>}{day.holiday && <>Holiday: {day.holiday}. </>}
      </div>
      {row.locked && <div className="err">Salary for this month is already paid, so this day is locked.</div>}
      {manage && !row.locked && <>
        <Field label="Note (optional)" hint="Shown to the employee and kept in their timeline."><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Left at 3 pm for a family function" /></Field>
        <div className="small muted">Tap the day's status (it saves straight away):</div>
        <StatusButtons current={day.mark} busy={busy} onPick={(m) => save(m)} />
      </>}
      {!manage && <p className="small muted">Your role can see attendance but not change it.</p>}
    </div>
  </Modal>;
}

function BulkSet({ cells, onClose, onDone }: { cells: string[]; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState(''); const { busy, run } = useAction();
  // group by the set of dates so each request is "these people × these dates" (one request per distinct date set)
  const groups = useMemo(() => { const byUser = new Map<string, string[]>(); cells.forEach((c) => { const [u, d] = c.split('|') as [string, string]; byUser.set(u, [...(byUser.get(u) ?? []), d]); });
    const byDates = new Map<string, string[]>(); for (const [u, ds] of byUser) { const k = ds.sort().join(','); byDates.set(k, [...(byDates.get(k) ?? []), u]); }
    return [...byDates].map(([ds, users]) => ({ dates: ds.split(','), users })); }, [cells]);
  const people = new Set(cells.map((c) => c.split('|')[0])).size;
  const toast = useToast();
  const save = (mark: string | null) => void run(async () => {
    let n = 0; let skipped = 0;
    for (const g of groups) for (let i = 0; i < g.users.length; i += 300) {
      const r = await api.put('/api/hr/attendance/marks', { user_ids: g.users.slice(i, i + 300), dates: g.dates, mark, note: note.trim() || null });
      n += r.data.cells; skipped += r.data.skipped_before_joining ?? 0;
    }
    toast(`${n} day${n === 1 ? '' : 's'} ${mark ? `marked ${MARK_TONE[mark]!.label}` : 'back to automatic'}${skipped ? `; ${skipped} skipped (before the person joined)` : ''}.`);
    onDone();
  });
  return <Modal title={`Set ${cells.length} day${cells.length === 1 ? '' : 's'} for ${people} ${people === 1 ? 'person' : 'people'}`} onClose={onClose}
    footer={<><button className="btn" disabled={busy} onClick={() => save(null)}>Back to automatic</button><button className="btn" onClick={onClose}>Cancel</button></>}>
    <div style={{ display: 'grid', gap: 10 }}>
      <Field label="Note (optional)"><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Office closed for Sankranti" /></Field>
      <StatusButtons busy={busy} onPick={(m) => save(m)} />
      <p className="small muted" style={{ margin: 0 }}>Everyone affected gets a notification. If a draft payroll exists for the month, run it again so pay follows these days.</p>
    </div>
  </Modal>;
}
