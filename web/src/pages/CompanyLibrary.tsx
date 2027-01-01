import { useMemo, useState } from 'react';
import { api, ApiError } from '../api';
import { Async, Badge, Empty, Field, Modal, PageHead, Tabs, useAction, useFetch, useToast } from '../components/ui';
import { fmtDate, fmtDateTime } from '../format';
import '../library.css';

/**
 * Company library: one place for the company's collateral (demo decks, company and founder profiles, pitch decks, brochures, videos).
 * Founders add and update material; every employee can download it after confirming a code e-mailed to their own address.
 * Downloads are logged with the person, version and purpose, and founders see that log here.
 */
type Meta = { categories: string[]; purposes: { value: string; label: string }[]; can_manage: boolean; code_goes_to: string; upload_max_mb: number; video: { enabled: boolean; max_mb: number }; doc_types: string[] };
type Item = { id: string; title: string; description: string | null; category: string; version: number; status: string; downloads?: number; updated_at: string; file_name: string; mime_type: string; size_bytes: number; kind: string; updated_by_name: string | null };

const KIND: Record<string, { label: string; color: string; bg: string }> = {
  pdf: { label: 'PDF', color: '#C62828', bg: '#FDECEA' }, ppt: { label: 'PPT', color: '#D9480F', bg: '#FFF0E6' },
  video: { label: 'VIDEO', color: '#6D28D9', bg: '#F1EAFE' }, doc: { label: 'DOC', color: '#1D4ED8', bg: '#E8EFFE' },
  sheet: { label: 'XLS', color: '#15803D', bg: '#E6F6EC' }, image: { label: 'IMG', color: '#0E7490', bg: '#E3F5F8' }, file: { label: 'FILE', color: '#475569', bg: '#EEF2F6' },
};
const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const isVideo = (f: File) => /^video\//.test(f.type) || /\.(mp4|m4v|mov|webm)$/i.test(f.name);

/** Upload a file for the library: documents go through the server, videos straight to the bucket through a short-lived link. */
async function uploadFile(file: File, onPct: (n: number) => void): Promise<string> {
  if (!isVideo(file)) return (await api.upload2(`/api/library/upload?name=${encodeURIComponent(file.name)}`, file)).id;
  const start = (await api.post('/api/library/upload/video', { name: file.name, size: file.size })).data as { id: string; upload_url: string; content_type: string };
  await new Promise<void>((resolve, reject) => {
    const x = new XMLHttpRequest(); x.open('PUT', start.upload_url); x.setRequestHeader('Content-Type', start.content_type);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onPct(Math.round((e.loaded / e.total) * 100)); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new ApiError(x.status, 'UPLOAD_FAILED', 'The video could not be uploaded. Try again.')));
    x.onerror = () => reject(new ApiError(0, 'NETWORK', 'Upload failed. Check your connection and try again.'));
    x.send(file);
  });
  await api.post(`/api/library/upload/${start.id}/complete`, {});
  return start.id;
}

export default function CompanyLibrary() {
  const meta = useFetch(() => api.get<Meta>('/api/library/meta').then((r) => r.data), []);
  const [tab, setTab] = useState<'library' | 'log' | 'retired'>('library');
  const [adding, setAdding] = useState(false);
  const [reload, setReload] = useState(0);
  return (
    <div className="library">
      <PageHead title="Company library" sub="Demo decks, company and founder profiles, pitch decks, brochures and videos: always the latest version, in one place."
        actions={meta.data?.can_manage ? <button className="btn primary" onClick={() => setAdding(true)}>+ Add material</button> : undefined} />
      <Async q={meta}>{(m) => <>
        {m.can_manage && <Tabs value={tab} onChange={setTab} tabs={[{ id: 'library', label: 'Library' }, { id: 'log', label: 'Who downloaded' }, { id: 'retired', label: 'Retired' }]} />}
        <div className="lib-note">🔒 For company use only. To download, you get a 6-digit code at <b>{m.code_goes_to}</b>. Every download is recorded with your name and what it is for. Please do not forward the files outside the company.</div>
        {tab === 'log' ? <DownloadLog /> : <Items meta={m} retired={tab === 'retired'} reloadKey={reload} onChanged={() => setReload((n) => n + 1)} />}
        {adding && <AddItem meta={m} onClose={() => setAdding(false)} onDone={() => { setAdding(false); setTab('library'); setReload((n) => n + 1); }} />}
      </>}</Async>
    </div>
  );
}

function Items({ meta, retired, reloadKey, onChanged }: { meta: Meta; retired: boolean; reloadKey: number; onChanged: () => void }) {
  const q = useFetch(() => api.get<Item[]>(`/api/library/items${retired ? '?retired=1' : ''}`).then((r) => r.data), [retired, reloadKey]);
  const [cat, setCat] = useState(''); const [search, setSearch] = useState('');
  const [dl, setDl] = useState<Item | null>(null); const [ver, setVer] = useState<Item | null>(null); const [edit, setEdit] = useState<Item | null>(null); const [hist, setHist] = useState<Item | null>(null);
  const { run } = useAction();
  const setStatus = (i: Item, status: 'active' | 'retired') => run(async () => { await api.patch(`/api/library/items/${i.id}`, { status }); onChanged(); }, status === 'retired' ? 'Retired: staff no longer see it.' : 'Back in the library.');
  return (
    <Async q={q}>{(items) => {
      const counts = items.reduce<Record<string, number>>((a, i) => ({ ...a, [i.category]: (a[i.category] ?? 0) + 1 }), {});
      const s = search.trim().toLowerCase();
      const shown = items.filter((i) => (!cat || i.category === cat) && (!s || `${i.title} ${i.description ?? ''} ${i.file_name}`.toLowerCase().includes(s)));
      return <>
        <div className="lib-bar">
          <div className="lib-chips">
            <button className={`lib-chip${!cat ? ' on' : ''}`} onClick={() => setCat('')}>All <span>{items.length}</span></button>
            {meta.categories.filter((c) => counts[c]).map((c) => <button key={c} className={`lib-chip${cat === c ? ' on' : ''}`} onClick={() => setCat(c)}>{c} <span>{counts[c]}</span></button>)}
          </div>
          <input className="input lib-search" placeholder="Search material" aria-label="Search material" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {!shown.length ? <Empty icon="📚" title={items.length ? 'Nothing matches' : retired ? 'No retired material' : 'The library is empty'}>{items.length ? 'Try another word or category.' : meta.can_manage && !retired ? 'Add the company profile, the demo deck and the founders\' profile first.' : 'Founders have not added material yet.'}</Empty>
          : <div className="lib-grid">{shown.map((i) => { const k = KIND[i.kind] ?? KIND.file; return (
            <article key={i.id} className="card lib-card">
              <div className="lib-top">
                <div className="lib-kind" style={{ color: k.color, background: k.bg }}>{k.label}</div>
                <div style={{ minWidth: 0 }}>
                  <h3 className="lib-title">{i.title}</h3>
                  <div className="lib-sub"><Badge>{i.category}</Badge> <span>v{i.version}</span></div>
                </div>
              </div>
              {i.description && <p className="lib-desc">{i.description}</p>}
              <div className="lib-facts">{i.file_name} · {size(i.size_bytes)}<br />Updated {fmtDate(i.updated_at)}{i.updated_by_name ? ` by ${i.updated_by_name}` : ''}{meta.can_manage ? ` · ${i.downloads ?? 0} download${i.downloads === 1 ? '' : 's'}` : ''}</div>
              <div className="lib-actions">
                {!retired && <button className="btn primary" onClick={() => setDl(i)}>⬇ Download</button>}
                {meta.can_manage && !retired && <button className="btn" onClick={() => setVer(i)}>New version</button>}
                {meta.can_manage && <button className="btn ghost" onClick={() => setEdit(i)}>Edit</button>}
                {meta.can_manage && <button className="btn ghost" onClick={() => setHist(i)}>History</button>}
                {meta.can_manage && (retired ? <button className="btn ghost" onClick={() => setStatus(i, 'active')}>Restore</button>
                  : <button className="btn ghost" onClick={() => { if (confirm(`Retire "${i.title}"? Staff will no longer see it; the download log is kept.`)) setStatus(i, 'retired'); }}>Retire</button>)}
              </div>
            </article>); })}</div>}
        {dl && <DownloadFlow item={dl} meta={meta} onClose={() => setDl(null)} onDone={() => { setDl(null); if (meta.can_manage) onChanged(); }} />}
        {ver && <NewVersion item={ver} meta={meta} onClose={() => setVer(null)} onDone={() => { setVer(null); onChanged(); }} />}
        {edit && <EditItem item={edit} meta={meta} onClose={() => setEdit(null)} onDone={() => { setEdit(null); onChanged(); }} />}
        {hist && <History item={hist} onClose={() => setHist(null)} />}
      </>;
    }}</Async>
  );
}

/** Purpose, then the e-mailed code, then the browser saves the file through a single-use link. */
function DownloadFlow({ item, meta, onClose, onDone }: { item: Item; meta: Meta; onClose: () => void; onDone: () => void }) {
  const [purpose, setPurpose] = useState('school'); const [note, setNote] = useState('');
  const [req, setReq] = useState<{ request_id: string; sent_to: string; minutes: number } | null>(null);
  const [code, setCode] = useState(''); const [err, setErr] = useState('');
  const { busy, run } = useAction(); const toast = useToast();
  const send = () => run(async () => { setErr(''); setCode(''); setReq((await api.post(`/api/library/items/${item.id}/code`, { purpose, note: note.trim() || null })).data); });
  const verify = async () => {
    setErr('');
    try {
      const r = (await api.post(`/api/library/items/${item.id}/verify`, { request_id: req!.request_id, code: code.trim() })).data as { url: string };
      const a = document.createElement('a'); a.href = r.url; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
      toast('Code confirmed. Your download has started.'); onDone();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Could not check the code. Try again.'); }
  };
  return (
    <Modal title={`Download: ${item.title}`} onClose={onClose}
      footer={!req ? <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || (purpose === 'other' && !note.trim())} onClick={send}>E-mail me a code</button></>
        : <><button className="btn" disabled={busy} onClick={send}>Send a new code</button><button className="btn primary" disabled={!/^\d{6}$/.test(code.trim())} onClick={verify}>Verify and download</button></>}>
      {!req ? <>
        <Field label="Where will you use it?">
          <select className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)}>{meta.purposes.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select>
        </Field>
        <Field label={purpose === 'other' ? 'Tell us where' : 'School, college or event name (optional)'}>
          <input className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Sri Chaitanya, Kukatpally" />
        </Field>
        <p className="muted" style={{ fontSize: 13 }}>We will e-mail a 6-digit code to <b>{meta.code_goes_to}</b>. It works for 10 minutes.</p>
      </> : <>
        <p>We sent a 6-digit code to <b>{req.sent_to}</b>. It works for {req.minutes} minutes.</p>
        <Field label="Code" error={err}>
          <input className="input lib-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter' && /^\d{6}$/.test(code)) verify(); }} />
        </Field>
        <p className="muted" style={{ fontSize: 13 }}>Cannot find it? Check spam, or send a new code.</p>
      </>}
    </Modal>
  );
}

function FilePick({ meta, file, setFile, pct }: { meta: Meta; file: File | null; setFile: (f: File | null) => void; pct: number | null }) {
  const accept = [...meta.doc_types.map((t) => `.${t}`), ...(meta.video.enabled ? ['.mp4', '.m4v', '.mov', '.webm'] : [])].join(',');
  return (
    <Field label="File" hint={`PDF, PowerPoint, Word, Excel or images up to ${meta.upload_max_mb} MB${meta.video.enabled ? `; videos up to ${meta.video.max_mb} MB` : '. Videos need file storage to be set up first'}.`}>
      <input className="input" type="file" accept={accept} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      {file && <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>{file.name} · {size(file.size)}{pct != null ? ` · uploading ${pct}%` : ''}</div>}
    </Field>
  );
}

function AddItem({ meta, onClose, onDone }: { meta: Meta; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(''); const [category, setCategory] = useState(meta.categories[0]); const [description, setDescription] = useState('');
  const [file, setFile] = useState<File | null>(null); const [pct, setPct] = useState<number | null>(null);
  const { busy, run } = useAction();
  const save = () => run(async () => {
    const file_id = await uploadFile(file!, setPct);
    await api.post('/api/library/items', { title: title.trim(), category, description: description.trim() || null, file_id }); onDone();
  }, 'Added to the library.').finally(() => setPct(null));
  return (
    <Modal title="Add material" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || title.trim().length < 2 || !file} onClick={save}>{busy ? 'Uploading…' : 'Add to library'}</button></>}>
      <Field label="Title"><input className="input" maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Company profile 2027" /></Field>
      <Field label="Category"><select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>{meta.categories.map((c) => <option key={c}>{c}</option>)}</select></Field>
      <Field label="When to use it (optional)"><textarea className="input" rows={3} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Show in the first 5 minutes of a school demo" /></Field>
      <FilePick meta={meta} file={file} setFile={setFile} pct={pct} />
    </Modal>
  );
}

function NewVersion({ item, meta, onClose, onDone }: { item: Item; meta: Meta; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null); const [note, setNote] = useState(''); const [pct, setPct] = useState<number | null>(null);
  const { busy, run } = useAction();
  const save = () => run(async () => { const file_id = await uploadFile(file!, setPct); await api.post(`/api/library/items/${item.id}/versions`, { file_id, note: note.trim() || null }); onDone(); },
    'New version saved. Staff now get this one.').finally(() => setPct(null));
  return (
    <Modal title={`New version: ${item.title}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !file} onClick={save}>{busy ? 'Uploading…' : `Save as v${item.version + 1}`}</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>Staff will download the new file from now on. The old version is kept in the history.</p>
      <FilePick meta={meta} file={file} setFile={setFile} pct={pct} />
      <Field label="What changed (optional)"><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Updated school count and founder photos" /></Field>
    </Modal>
  );
}

function EditItem({ item, meta, onClose, onDone }: { item: Item; meta: Meta; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(item.title); const [category, setCategory] = useState(item.category); const [description, setDescription] = useState(item.description ?? '');
  const { busy, run } = useAction();
  const save = () => run(async () => { await api.patch(`/api/library/items/${item.id}`, { title: title.trim(), category, description: description.trim() || null }); onDone(); }, 'Saved.');
  return (
    <Modal title="Edit details" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || title.trim().length < 2} onClick={save}>Save</button></>}>
      <Field label="Title"><input className="input" maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field label="Category"><select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>{meta.categories.map((c) => <option key={c}>{c}</option>)}</select></Field>
      <Field label="When to use it"><textarea className="input" rows={3} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
    </Modal>
  );
}

function History({ item, onClose }: { item: Item; onClose: () => void }) {
  const v = useFetch(() => api.get<any[]>(`/api/library/items/${item.id}/versions`).then((r) => r.data), [item.id]);
  const d = useFetch(() => api.get<any[]>(`/api/library/downloads?item_id=${item.id}`).then((r) => r.data), [item.id]);
  return (
    <Modal title={`History: ${item.title}`} onClose={onClose} wide>
      <h4 style={{ margin: '0 0 6px' }}>Versions</h4>
      <Async q={v}>{(rows) => <div className="table-wrap"><table className="t"><thead><tr><th>Version</th><th>File</th><th>Note</th><th>By</th><th>When</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.version}><td>v{r.version}</td><td>{r.file_name} · {size(Number(r.size_bytes))}</td><td>{r.note ?? '—'}</td><td>{r.by_name ?? '—'}</td><td>{fmtDateTime(r.created_at)}</td></tr>)}</tbody></table></div>}</Async>
      <h4 style={{ margin: '16px 0 6px' }}>Downloads</h4>
      <Async q={d} empty={(rows) => !rows.length}>{(rows) => <LogTable rows={rows} showTitle={false} />}</Async>
    </Modal>
  );
}

function LogTable({ rows, showTitle }: { rows: any[]; showTitle: boolean }) {
  return <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Who</th>{showTitle && <th>Material</th>}<th>Version</th><th>Used for</th></tr></thead>
    <tbody>{rows.map((r) => <tr key={r.id}><td>{fmtDateTime(r.created_at)}</td><td><b>{r.user_name ?? '—'}</b><div className="muted" style={{ fontSize: 12 }}>{r.user_email}</div></td>
      {showTitle && <td>{r.title}</td>}<td>v{r.version}</td><td>{r.purpose_label}{r.purpose_note ? <div className="muted" style={{ fontSize: 12 }}>{r.purpose_note}</div> : null}</td></tr>)}</tbody></table></div>;
}

function DownloadLog() {
  const q = useFetch(() => api.get<any[]>('/api/library/downloads').then((r) => r.data), []);
  const [who, setWho] = useState('');
  const people = useMemo(() => Array.from(new Set((q.data ?? []).map((r) => r.user_name).filter(Boolean))).sort(), [q.data]);
  return (
    <section className="card card-pad">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <div><h3 style={{ margin: 0 }}>Who downloaded what</h3><p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>The last 500 downloads, newest first. A download is logged when the file is actually saved.</p></div>
        {people.length > 1 && <select className="input" style={{ maxWidth: 220 }} value={who} onChange={(e) => setWho(e.target.value)} aria-label="Filter by person"><option value="">Everyone</option>{people.map((p) => <option key={p}>{p}</option>)}</select>}
      </div>
      <Async q={q} empty={(rows) => !rows.length}>{(rows) => <LogTable rows={rows.filter((r) => !who || r.user_name === who)} showTitle />}</Async>
    </section>
  );
}
