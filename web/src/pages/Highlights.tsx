import { useState } from 'react';
import { api, friendly } from '../api';
import { Async, Empty, Field, PageHead, useFetch, useToast } from '../components/ui';

const monday = (d = new Date()) => { const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
const shift = (iso: string, days: number) => { const x = new Date(`${iso}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + days); return x.toISOString().slice(0, 10); };

/** Trainers write one short highlight per child each week (with a photo of what they built). "Ready" notes go to parents on WhatsApp / e-mail. */
export default function Highlights() {
  const batches = useFetch(() => api.get('/api/demo/highlights/batches').then((r) => r.data as any[]), []);
  const [batch, setBatch] = useState(''); const [week, setWeek] = useState(monday());
  const sheet = useFetch(() => (batch ? api.get(`/api/demo/highlights/batches/${batch}?week=${week}`).then((r) => r.data) : Promise.resolve(null)), [batch, week]);
  return (
    <>
      <PageHead title="Weekly highlights" sub="One line per child about what they built or learned this week, plus a photo of the robot. Mark it ready and the parent gets it on WhatsApp or e-mail, with a page showing the photo and attendance." />
      <div className="row wrap" style={{ marginBottom: 12 }}>
        <Field label="Batch"><select className="select" value={batch} onChange={(e) => setBatch(e.target.value)}><option value="">Choose a batch…</option>{(batches.data ?? []).map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Week starting"><div className="row" style={{ gap: 6 }}><button className="btn sm" onClick={() => setWeek(shift(week, -7))}>‹</button><input className="input" type="date" value={week} onChange={(e) => e.target.value && setWeek(monday(new Date(e.target.value)))} /><button className="btn sm" onClick={() => setWeek(shift(week, 7))}>›</button></div></Field>
      </div>
      {!batch ? <div className="card"><Empty icon="✨" title="Choose a batch">You will see each child with a box for this week's highlight.</Empty></div> : (
        <Async q={sheet}>{(d: any) => !d?.learners.length ? <div className="card"><Empty icon="👥" title="No learners in this batch" /></div> : (
          <div className="stack">{d.learners.map((l: any) => <Row key={`${l.learner_id}-${week}`} batch={batch} week={week} ai={d.ai} l={l} onSaved={sheet.reload} />)}</div>)}</Async>)}
    </>
  );
}

function Row({ batch, week, ai, l, onSaved }: { batch: string; week: string; ai: boolean; l: any; onSaved: () => void }) {
  const toast = useToast(); const [note, setNote] = useState<string>(l.note ?? ''); const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const go = async (what: string, fn: () => Promise<void>) => { setBusy(what); setErr(''); try { await fn(); } catch (e) { setErr(friendly(e)); } finally { setBusy(''); } };
  const save = (ready: boolean) => go(ready ? 'ready' : 'save', async () => { await api.put(`/api/demo/highlights/batches/${batch}/learners/${l.learner_id}`, { week, note, ready }); toast(ready ? 'Ready: it goes to the parent with the next send.' : 'Saved as draft.'); onSaved(); });
  return (
    <div className="card card-pad">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <b>{l.full_name}</b>
        <span className="muted small">{l.status === 'ready' ? '✅ Ready to send' : l.status === 'draft' ? '📝 Draft' : 'Not written yet'}{l.has_photo ? ' · 📷 photo added' : ''}</span>
      </div>
      <textarea className="input" rows={3} style={{ marginTop: 8, width: '100%', height: 'auto' }} maxLength={600} placeholder={`What did ${String(l.full_name).split(' ')[0]} build or learn this week?`} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
        {ai && <button className="btn sm" disabled={!!busy || note.trim().length < 3} onClick={() => go('ai', async () => { setNote((await api.post('/api/demo/highlights/polish', { note, child: l.full_name })).data.note); })}>{busy === 'ai' ? 'Writing…' : '✨ Make it parent-friendly'}</button>}
        {l.id && <label className="btn sm" style={{ cursor: 'pointer' }}>{l.has_photo ? '📷 Change photo' : '📷 Add photo'}<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void go('photo', async () => { await api.upload2(`/api/demo/highlights/${l.id}/photo?name=${encodeURIComponent(f.name || 'photo.jpg')}`, f); toast('Photo saved.'); onSaved(); }); }} /></label>}
        <span style={{ flex: 1 }} />
        <button className="btn sm" disabled={!!busy || note.trim().length < 5} onClick={() => void save(false)}>Save draft</button>
        <button className="btn primary sm" disabled={!!busy || note.trim().length < 5} onClick={() => void save(true)}>Ready to send</button>
      </div>
      {!l.id && <p className="muted small" style={{ margin: '6px 0 0' }}>Save the note first, then you can add a photo.</p>}
      {err && <p className="err" role="alert">{err}</p>}
    </div>
  );
}
