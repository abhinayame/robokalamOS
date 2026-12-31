import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api';
import { putOrQueue } from '../offlineQueue';
import { fmtDate, fmtDateTime } from '../format';
import { Async, Badge, Empty, Field, Modal, useAction, useFetch, useToast } from './ui';

/**
 * Phase 46: the class log. What was taught in each class (topics from the course syllabus, a note for families, a note for the team and a
 * photo), how far a batch has got through its syllabus, the "what you missed" message for absent children, and the syllabus editor.
 */

/** Progress through the syllabus, the next topic and the last few logs: what a cover trainer needs before taking the class. */
export function CoveragePanel({ batchId, version = 0 }: { batchId: string; version?: number }) {
  const q = useFetch(() => api.get(`/api/classrooms/${batchId}/coverage`).then((r) => r.data as any), [batchId, version]);
  if (!q.data) return null;
  const c = q.data;
  if (!c.has_syllabus) return <div className="card card-pad muted small">This course has no syllabus yet. Add one under Programs &amp; courses to tick topics in the class log and track progress.</div>;
  const pct = c.total ? Math.round((c.covered / c.total) * 100) : 0;
  return <div className="card"><div className="card-head"><h2>Syllabus progress</h2>
    {c.behind ? <Badge tone="bad">{c.behind_by} topics behind</Badge> : c.behind_by ? <Badge tone="warn">{c.behind_by} topic behind</Badge> : <Badge tone="ok">On track</Badge>}</div>
    <div className="card-pad stack" style={{ gap: 10 }}>
      <div className="syllabus-track" aria-label={`${c.covered} of ${c.total} topics covered`}><span style={{ width: `${pct}%` }} /></div>
      <div className="muted small">{c.covered} of {c.total} topics covered · {c.held} classes held{c.unlogged ? ` · ${c.unlogged} without a log` : ''}</div>
      {c.next_topic && <div><b>Next up:</b> {c.next_topic.title}{c.next_topic.objectives ? <span className="muted small"> — {c.next_topic.objectives}</span> : null}</div>}
      {c.recent.length > 0 && <details><summary className="small">Last {c.recent.length} classes (with team notes)</summary>
        <div className="stack" style={{ gap: 8, marginTop: 8 }}>{c.recent.map((r: any) => <LogLine key={r.session_id} r={r} team />)}</div></details>}
    </div></div>;
}

function LogLine({ r, team }: { r: any; team?: boolean }) {
  return <div className="classlog-line">
    <div className="muted small">{fmtDateTime(r.starts_at)}{r.batch ? ` · ${r.batch}` : ''}{r.logged_by ? ` · by ${r.logged_by}` : ''}
      {r.my_status && <> · <Badge tone={r.my_status === 'absent' ? 'bad' : r.my_status === 'present' ? 'ok' : 'warn'}>{r.my_status}</Badge></>}</div>
    {r.topics.length > 0 && <div className="chips">{r.topics.map((t: string) => <Badge key={t} tone="info">{t}</Badge>)}</div>}
    {r.summary && <div>{r.summary}</div>}
    {team && r.staff_note && <div className="small"><b>Team note:</b> {r.staff_note}</div>}
    {team && r.photo_file_id && <button className="btn ghost sm" onClick={() => void api.openFile(r.photo_file_id, 'class-photo', true)}>View photo</button>}
  </div>;
}

/** The log of one class: tick topics, write the notes, add a photo, then send "what you missed" to absent children's families. */
export function ClassLogModal({ batchId, sessionId, onClose, onDone }: { batchId: string; sessionId: string; onClose: () => void; onDone: () => void }) {
  const q = useFetch(() => api.get(`/api/classrooms/${batchId}/sessions/${sessionId}/log`).then((r) => r.data as any), [sessionId]);
  return <Modal wide title="Class log" onClose={onClose}><Async q={q}>{(d) => <LogForm batchId={batchId} sessionId={sessionId} d={d} reload={q.reload} onClose={onClose} onDone={onDone} />}</Async></Modal>;
}

function LogForm({ batchId, sessionId, d, reload, onClose, onDone }: { batchId: string; sessionId: string; d: any; reload: () => void; onClose: () => void; onDone: () => void }) {
  const [ticked, setTicked] = useState<string[]>(d.log?.topic_ids ?? []);
  const [summary, setSummary] = useState(d.log?.summary ?? ''); const [note, setNote] = useState(d.log?.staff_note ?? '');
  const [photo, setPhoto] = useState<string | null>(d.log?.photo_file_id ?? null); const [uploading, setUploading] = useState(false);
  const { busy, run } = useAction(); const toast = useToast();
  const save = () => run(async () => {
    const body = { topic_ids: ticked, summary: summary.trim() || null, staff_note: note.trim() || null, photo_file_id: photo };
    let r;
    try {
      // Phase 59: with no connection, the log is kept on this phone and sent when the connection is back (the same queue as offline attendance)
      const out = await putOrQueue(`/api/classrooms/${batchId}/sessions/${sessionId}/log`, body, `Class log: ${d.session.title || 'class'}`);
      if (out.status === 'queued') { toast(photo && photo !== d.log?.photo_file_id ? 'No connection. The log is saved on this phone and will be sent when you are back online.' : 'No connection. The class log is saved on this phone and will be sent when you are back online.'); onDone(); return; }
      r = { data: out.data };
    }
    catch (e) {
      // Phase 55: families see class photos; children whose families said "no photos" must not be in it
      if (!(e instanceof ApiError) || e.code !== 'PHOTO_CONSENT') throw e;
      if (!confirm(`${e.message}\n\nPress OK to confirm none of them is in the photo, or Cancel to choose another photo.`)) return;
      r = await api.put(`/api/classrooms/${batchId}/sessions/${sessionId}/log`, { ...body, photo_consent_checked: true });
    }
    toast(r.data.coverage.behind ? `Saved. The batch is ${r.data.coverage.behind_by} topics behind the syllabus.` : 'Class log saved.'); reload(); onDone();
  });
  const missed = () => run(async () => { const r = await api.post(`/api/classrooms/${batchId}/sessions/${sessionId}/log/missed`); const x = r.data;
    toast(`Sent: ${x.whatsapp} on WhatsApp, ${x.email} by e-mail${x.not_reached ? `, ${x.not_reached} not reached (no open WhatsApp chat or e-mail)` : ''}${x.already ? `, ${x.already} already told` : ''}.`); reload(); });
  const pick = async (f?: File) => { if (!f) return; setUploading(true); try { setPhoto((await api.upload(f)).id); } catch (e) { toast(String((e as any)?.message ?? 'Upload failed')); } finally { setUploading(false); } };
  const pending = d.absent.filter((a: any) => !a.sent);
  return <div className="stack" style={{ gap: 12 }}>
    <div className="muted small">{d.session.title || 'Class'} · {fmtDateTime(d.session.starts_at)}{d.log ? ` · last saved by ${d.log.logged_by}` : ''}</div>
    {!d.topics.length ? <div className="muted small">This course has no syllabus yet, so there are no topics to tick. You can still write what the class did.</div>
      : <Field label="Topics covered in this class"><div className="topic-ticks">{d.topics.map((t: any) => <label key={t.id} className={`topic-tick${t.covered_on && !t.here ? ' done' : ''}${t.overdue && !ticked.includes(t.id) ? ' overdue' : ''}`}>
        <input type="checkbox" checked={ticked.includes(t.id)} onChange={(e) => setTicked(e.target.checked ? [...ticked, t.id] : ticked.filter((x) => x !== t.id))} />
        <span><b>{t.position}. {t.title}</b>{t.objectives && <span className="muted small"> — {t.objectives}</span>}
          <span className="muted small">{t.covered_on && !t.here ? ` · covered ${fmtDate(t.covered_on)}` : t.overdue ? ' · overdue' : ''}</span></span></label>)}</div></Field>}
    <Field label="For families: what the class did" hint="Shown on the family page and in the “what you missed” message."><textarea className="input" rows={3} maxLength={1000} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Built a line-following robot and tuned its sensors." /></Field>
    <Field label="For the team only" hint="For a cover trainer: what to pick up next, kit issues, who needs help. Never sent to families."><textarea className="input" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    <Field label="Photo (optional)"><div className="row wrap" style={{ gap: 8 }}>
      <input type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading || busy} onChange={(e) => void pick(e.target.files?.[0])} />
      {uploading && <span className="muted small">Uploading…</span>}
      {photo && <><Badge tone="ok">Photo added</Badge><button className="btn ghost sm" onClick={() => void api.openFile(photo, 'class-photo', true)}>View</button><button className="btn ghost sm" onClick={() => setPhoto(null)}>Remove</button></>}</div></Field>
    <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}><button className="btn" onClick={onClose}>Close</button>
      <button className="btn primary" disabled={busy || uploading || (!ticked.length && !summary.trim() && !note.trim())} onClick={() => void save()}>{busy ? 'Saving…' : 'Save class log'}</button></div>
    {d.absent.length > 0 && <div className="card card-pad"><b>Absent from this class</b>
      <div className="chips" style={{ margin: '6px 0' }}>{d.absent.map((a: any) => <Badge key={a.learner_id} tone={a.sent ? 'ok' : ''}>{a.full_name}{a.sent ? ` · told by ${a.sent === 'whatsapp' ? 'WhatsApp' : 'e-mail'}` : ''}</Badge>)}</div>
      {pending.length > 0 ? <><p className="muted small" style={{ margin: '4px 0 8px' }}>Their families get one message with the topics and your note for families, plus a make-up booking link when a make-up class is open. WhatsApp is used only inside the 24-hour chat window; otherwise e-mail.</p>
        <button className="btn sm" disabled={busy || !d.log} onClick={() => void missed()}>{d.log ? `Send “what you missed” (${pending.length})` : 'Save the log first'}</button></>
        : <p className="muted small" style={{ margin: 0 }}>Every family here has been told.</p>}</div>}
  </div>;
}

/** Edit a course's syllabus: ordered topics, what each covers and the class it should be done by. */
export function SyllabusModal({ course, onClose }: { course: { id: string; name: string }; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/syllabus/${course.id}`).then((r) => r.data.topics as any[]), [course.id]);
  return <Modal wide title={`Syllabus: ${course.name}`} onClose={onClose}><Async q={q}>{(topics) => <SyllabusForm courseId={course.id} initial={topics} onClose={onClose} />}</Async></Modal>;
}
function SyllabusForm({ courseId, initial, onClose }: { courseId: string; initial: any[]; onClose: () => void }) {
  const [rows, setRows] = useState<any[]>(initial.map((t) => ({ ...t, planned_session: String(t.planned_session) })));
  const { busy, run } = useAction(); const toast = useToast();
  const set = (i: number, p: object) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= rows.length) return; const n = [...rows]; [n[i], n[j]] = [n[j], n[i]]; setRows(n); };
  const save = () => run(async () => {
    const r = await api.put(`/api/syllabus/${courseId}`, { topics: rows.filter((t) => t.title.trim()).map((t) => ({ id: t.id ?? null, title: t.title.trim(), objectives: t.objectives?.trim() || null, planned_session: t.planned_session ? Number(t.planned_session) : null })) });
    toast(`Syllabus saved: ${r.data.topics} topics.`); onClose();
  });
  return <div className="stack" style={{ gap: 10 }}>
    <p className="muted small" style={{ margin: 0 }}>Trainers tick these topics in each class log. “By class” is the class number by which the topic should be done; a batch that has held that many classes without covering it is flagged as behind. Removing a topic keeps it in old class logs.</p>
    {!rows.length && <Empty icon="📘" title="No topics yet">Add the topics of this course in teaching order.</Empty>}
    {rows.map((t, i) => <div key={t.id ?? `new-${i}`} className="syllabus-row">
      <span className="muted">{i + 1}.</span>
      <input className="input" value={t.title} maxLength={200} placeholder="Topic" onChange={(e) => set(i, { title: e.target.value })} />
      <input className="input" value={t.objectives ?? ''} maxLength={1000} placeholder="What the children learn (optional)" onChange={(e) => set(i, { objectives: e.target.value })} />
      <input className="input" inputMode="numeric" title="By class number" aria-label="By class number" value={t.planned_session} placeholder={String(i + 1)} onChange={(e) => set(i, { planned_session: e.target.value.replace(/\D/g, '').slice(0, 3) })} />
      <span className="row" style={{ gap: 2 }}><button className="btn ghost sm" aria-label="Move up" onClick={() => move(i, -1)}>↑</button><button className="btn ghost sm" aria-label="Move down" onClick={() => move(i, 1)}>↓</button>
        <button className="btn ghost sm danger" aria-label="Remove" onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button></span>
    </div>)}
    <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}><button className="btn" onClick={() => setRows([...rows, { title: '', objectives: '', planned_session: '' }])}>＋ Add topic</button>
      <span className="row" style={{ gap: 8 }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || rows.some((t) => t.title.trim().length === 1)} onClick={() => void save()}>{busy ? 'Saving…' : 'Save syllabus'}</button></span></div>
  </div>;
}

/** The classes of a learner's batches with what was covered and whether they were there (Learner 360). */
export function LearnerClassLog({ learnerId }: { learnerId: string }) {
  const q = useFetch(() => api.get(`/api/class-log/learners/${learnerId}`).then((r) => r.data as any[]), [learnerId]);
  return <div className="card"><div className="card-head"><h2>What was taught</h2></div><Async q={q}>{(rows) => !rows.length
    ? <Empty icon="📘" title="No class logs yet">Trainers log the topics of each class from the classroom’s Attendance tab.</Empty>
    : <div className="card-pad stack" style={{ gap: 10 }}>{rows.map((r) => <LogLine key={r.session_id} r={r} team />)}</div>}</Async></div>;
}

/** Every active batch with a syllabus, worst first. */
export function SyllabusProgressList() {
  const q = useFetch(() => api.get('/api/class-log/batches').then((r) => r.data as any[]), []);
  return <Async q={q}>{(rows) => !rows.length ? <div className="card"><Empty icon="📘" title="No syllabus yet">Add a syllabus to a course under Programs &amp; courses, and its batches show here.</Empty></div>
    : <div className="card"><div className="table-wrap"><table className="t"><thead><tr><th>Batch</th><th>Progress</th><th>Classes held</th><th>Not logged</th><th>Next topic</th><th /></tr></thead><tbody>
      {rows.map((r) => <tr key={r.batch.id}><td><Link to={`/classroom/${r.batch.id}?tab=attendance`}><b>{r.batch.name}</b></Link></td>
        <td>{r.covered} / {r.total}</td><td>{r.held}</td><td>{r.unlogged || '—'}</td><td>{r.next_topic ?? 'All done'}</td>
        <td>{r.behind ? <Badge tone="bad">{r.behind_by} behind</Badge> : r.behind_by ? <Badge tone="warn">{r.behind_by} behind</Badge> : <Badge tone="ok">On track</Badge>}</td></tr>)}</tbody></table></div></div>}</Async>;
}
