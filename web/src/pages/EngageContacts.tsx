import { Fragment, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, friendly, qs } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, PageHead, Tabs, useAction, useFetch, useToast } from '../components/ui';
import { fmtDate, fmtDateTime, fmtNum } from '../format';
import { SAMPLE_HINT, downloadSampleCsv } from '../sampleCsv';

/** Phase 39: contacts. The one contact record the inbox, bots and campaigns use, with profiles, custom fields, lists, import / export and linked duplicates. */
type FieldDef = { id: string; field_key: string; label: string; type: 'text' | 'number' | 'date' | 'select' | 'yesno'; options: string[] | null };
const CHAN: Record<string, string> = { whatsapp: '🟢 WhatsApp', instagram: '📸 Instagram', facebook: '📘 Facebook' };
const enc = encodeURIComponent;
const show = (f: FieldDef, v: unknown) => (v == null || v === '' ? '—' : f.type === 'yesno' ? (v ? 'Yes' : 'No') : f.type === 'date' ? fmtDate(String(v)) : String(v));

export function ContactsTab() {
  const [tab, setTab] = useState<'all' | 'lists' | 'fields' | 'dups'>('all');
  const { can } = useAuth();
  return <>
    <Tabs tabs={[{ id: 'all' as const, label: 'All contacts' }, { id: 'lists' as const, label: 'Lists' }, { id: 'fields' as const, label: 'Custom fields' }, ...(can('crm:manage') ? [{ id: 'dups' as const, label: 'Possible duplicates' }] : [])]} value={tab} onChange={setTab} />
    <div style={{ marginTop: 12 }}>{tab === 'all' && <ContactList />}{tab === 'lists' && <Lists />}{tab === 'fields' && <Fields />}{tab === 'dups' && <Duplicates />}</div>
  </>;
}

function ContactList() {
  const { can } = useAuth(); const manage = can('crm:manage'); const nav = useNavigate(); const toast = useToast();
  const [f, setF] = useState(() => ({ q: '', label: new URLSearchParams(window.location.search).get('label') ?? '', list: '', consent: '', page: 1 })); const [q, setQ] = useState('');
  const lists = useFetch(() => api.get('/api/engage/lists').then((r) => r.data as any[]), []);
  const rows = useFetch(() => api.get(`/api/engage/contacts${qs({ ...f, size: 50 })}`), [f.q, f.label, f.list, f.consent, f.page]);
  const [sel, setSel] = useState<string[]>([]); const [adding, setAdding] = useState(false); const [importing, setImporting] = useState(false); const [bulk, setBulk] = useState<'' | 'label' | 'list'>('');
  const { busy, run } = useAction();
  const data = (rows.data?.data ?? []) as any[]; const total = rows.data?.meta?.total ?? 0;
  const set = (p: Partial<typeof f>) => { setF({ ...f, page: 1, ...p }); setSel([]); };
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12, alignItems: 'end' }}>
      <form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); set({ q: q.trim() }); }}><input className="input" style={{ width: 240 }} placeholder="Search name, email or number" aria-label="Search contacts" value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn">Search</button></form>
      <select className="input" style={{ width: 170 }} aria-label="List" value={f.list} onChange={(e) => set({ list: e.target.value })}><option value="">All lists</option>{(lists.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.name} ({l.members})</option>)}</select>
      <select className="input" style={{ width: 170 }} aria-label="Consent" value={f.consent} onChange={(e) => set({ consent: e.target.value })}><option value="">Anyone</option><option value="opted_in">Opted in</option><option value="subscribed">Not opted out</option><option value="opted_out">Opted out</option></select>
      {f.label && <button className="btn sm" onClick={() => set({ label: '' })}>🏷 {f.label} ×</button>}
      <div style={{ flex: 1 }} />
      {manage && <><button className="btn" disabled={busy} onClick={() => void run(() => api.getFile(`/api/engage/contacts/export.csv${qs({ q: f.q, label: f.label, list: f.list, consent: f.consent })}`, `contacts-${new Date().toISOString().slice(0, 10)}.csv`))}>⬇ Export CSV</button>
        <button className="btn" onClick={() => setImporting(true)}>⬆ Import CSV</button><button className="btn primary" onClick={() => setAdding(true)}>＋ Add contact</button></>}
    </div>
    {sel.length > 0 && manage && <div className="banner" style={{ marginBottom: 10, borderRadius: 10 }}><b>{sel.length} selected</b>
      <button className="btn sm" onClick={() => setBulk('label')}>🏷 Add label</button><button className="btn sm" onClick={() => setBulk('list')}>📋 Add to list</button>
      {f.list && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post('/api/engage/contacts/bulk', { phones: sel, action: 'remove_from_list', value: f.list }); setSel([]); rows.reload(); lists.reload(); }, 'Removed from the list.')}>Remove from this list</button>}
      <button className="btn sm" onClick={() => setSel([])}>Clear</button></div>}
    <Async q={rows}>{() => !data.length ? <div className="card"><Empty icon="👥" title={f.q || f.list || f.consent ? 'No contacts match' : 'No contacts yet'}>People who message you on WhatsApp appear here. You can also add or import contacts.</Empty></div> : <div className="card"><div className="table-wrap"><table className="t">
      <thead><tr>{manage && <th style={{ width: 32 }}><input type="checkbox" aria-label="Select all on this page" checked={sel.length === data.length} onChange={(e) => setSel(e.target.checked ? data.map((r) => r.phone) : [])} /></th>}<th>Contact</th><th>Number</th><th>Labels</th><th>Source</th><th>Consent</th><th className="right">Last message</th></tr></thead>
      <tbody>{data.map((r) => <tr key={r.phone}>
        {manage && <td><input type="checkbox" aria-label={`Select ${r.name ?? r.phone}`} checked={sel.includes(r.phone)} onChange={(e) => setSel(e.target.checked ? [...sel, r.phone] : sel.filter((x) => x !== r.phone))} /></td>}
        <td><Link to={`/engage/contacts/${enc(r.phone)}`}><b>{r.name || 'No name'}</b></Link>{r.email && <><br /><span className="muted small">{r.email}</span></>}</td>
        <td>{r.phone.includes(':') ? CHAN[r.channel] : r.phone}</td>
        <td>{r.labels.map((l: string) => <button key={l} className="badge" style={{ border: 0, cursor: 'pointer', marginRight: 4 }} onClick={() => set({ label: l })}>{l}</button>)}{r.lists > 0 && <span className="muted small">{r.lists} list{r.lists > 1 ? 's' : ''}</span>}</td>
        <td className="small">{r.source ?? '—'}</td>
        <td>{r.opted_out ? <Badge tone="bad">Opted out</Badge> : r.opted_in_at ? <Badge tone="ok">Opted in</Badge> : <span className="muted small">Not recorded</span>}</td>
        <td className="right small">{r.last_in_at ? fmtDateTime(r.last_in_at) : '—'}</td></tr>)}</tbody></table></div>
      <div className="row" style={{ justifyContent: 'space-between', padding: 12 }}><span className="muted small">{fmtNum(total)} contacts</span>
        <span className="row" style={{ gap: 6 }}><button className="btn sm" disabled={f.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>‹ Previous</button><button className="btn sm" disabled={f.page * 50 >= total} onClick={() => setF({ ...f, page: f.page + 1 })}>Next ›</button></span></div>
    </div>}</Async>
    {adding && <AddContact close={() => setAdding(false)} done={(p) => { setAdding(false); nav(`/engage/contacts/${enc(p)}`); }} />}
    {importing && <ImportModal lists={lists.data ?? []} close={() => setImporting(false)} done={() => { setImporting(false); rows.reload(); lists.reload(); }} />}
    {bulk && <BulkModal kind={bulk} lists={lists.data ?? []} close={() => setBulk('')} apply={async (value) => {
      const r = await api.post('/api/engage/contacts/bulk', { phones: sel, action: bulk === 'label' ? 'add_label' : 'add_to_list', value }); toast(`${r.data.changed} contacts updated.`); setBulk(''); setSel([]); rows.reload(); lists.reload(); }} />}
  </>;
}
function BulkModal({ kind, lists, close, apply }: { kind: 'label' | 'list'; lists: any[]; close: () => void; apply: (v: string) => Promise<void> }) {
  const [v, setV] = useState(kind === 'list' ? lists[0]?.id ?? '' : ''); const { busy, run } = useAction();
  return <Modal title={kind === 'label' ? 'Add a label' : 'Add to a list'} onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || !v.trim()} onClick={() => void run(() => apply(v.trim()))}>Apply</button></>}>
    {kind === 'label' ? <Field label="Label"><input className="input" maxLength={30} value={v} onChange={(e) => setV(e.target.value)} placeholder="e.g. Summer camp" /></Field>
      : !lists.length ? <p className="muted">Create a list first (Lists tab).</p> : <Field label="List"><select className="input" value={v} onChange={(e) => setV(e.target.value)}>{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>}
  </Modal>;
}
function AddContact({ close, done }: { close: () => void; done: (phone: string) => void }) {
  const [f, setF] = useState({ phone: '', name: '', email: '', city: '', opt: false, purpose: '' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr(''); try { const r = await api.post('/api/engage/contacts', { phone: f.phone, name: f.name || null, email: f.email || null, city: f.city || null, opt_in_purpose: f.opt ? f.purpose : null }); done(r.data.phone); }
    catch (e: any) { if (e?.code === 'DUPLICATE' && e?.details?.phone) done(e.details.phone); else setErr(friendly(e)); } finally { setBusy(false); } };
  return <Modal title="Add a contact" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || f.phone.trim().length < 10 || (f.opt && f.purpose.trim().length < 2)} onClick={() => void save()}>Add</button></>}>
    <div style={{ display: 'grid', gap: 10 }}>
      <Field label="Mobile number" hint="Indian numbers in any format; others with + and the country code."><input className="input" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <div className="row" style={{ gap: 8 }}><Field label="Email"><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field><Field label="City"><input className="input" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field></div>
      <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.opt} onChange={(e) => setF({ ...f, opt: e.target.checked })} /> This person agreed to get WhatsApp messages from us</label>
      {f.opt && <Field label="What they agreed to"><input className="input" placeholder="e.g. Class updates and offers" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>}
      {err && <div className="err">{err}</div>}
    </div>
  </Modal>;
}
function ImportModal({ lists, close, done }: { lists: any[]; close: () => void; done: () => void }) {
  const [csv, setCsv] = useState(''); const [name, setName] = useState(''); const [o, setO] = useState({ update_existing: false, list_id: '', label: '', consent: false, purpose: '' });
  const [res, setRes] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  const go = async (dry: boolean) => { setBusy(true); setErr(''); try {
    const r = await api.post('/api/engage/contacts/import', { csv, dry_run: dry, update_existing: o.update_existing, list_id: o.list_id || null, label: o.label.trim() || null, consent: o.consent ? { confirmed: true, purpose: o.purpose } : null });
    if (dry) setRes(r.data); else { toast(`${r.data.created} added, ${r.data.updated} updated.`); done(); }
  } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  const sample = async () => {
    // Your own custom fields become extra columns, so the sample matches what this import reads.
    const fields: any[] = await api.get('/api/engage/contact-fields').then((r) => r.data).catch(() => []);
    const ex = (f: any, i: number) => f.type === 'number' ? (i ? 7 : 5) : f.type === 'date' ? (i ? '2015-11-02' : '2016-08-14') : f.type === 'yesno' ? (i ? 'no' : 'yes') : f.type === 'select' ? (f.options?.[i] ?? f.options?.[0] ?? '') : (i ? 'Example B' : 'Example A');
    downloadSampleCsv('contacts-import-sample.csv', ['phone', 'name', 'email', 'city', 'labels', ...fields.map((f) => f.field_key)],
      [['9876543210', 'Anitha Reddy', 'anitha@example.com', 'Hyderabad', 'School fair|Grade 5', ...fields.map((f) => ex(f, 0))],
       ['+91 91234 56789', 'Rahul Verma', '', 'Secunderabad', 'Website', ...fields.map((f) => ex(f, 1))]]);
  };
  return <Modal wide title="Import contacts from a CSV file" onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn" disabled={busy || !csv} onClick={() => void go(true)}>Check the file</button><button className="btn primary" disabled={busy || !res || (o.consent && o.purpose.trim().length < 2)} onClick={() => void go(false)}>Import</button></>}>
    <div style={{ display: 'grid', gap: 10 }}>
      <p className="muted" style={{ margin: 0 }}>One row per person. Columns: <code>phone</code> (required), <code>name</code>, <code>email</code>, <code>city</code>, <code>labels</code> (separate with |), and any custom field by its name. A number appears once, whatever its format.</p>
      <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}><button type="button" className="btn" onClick={() => void sample()}>⬇ Download sample file</button><span className="small muted">{SAMPLE_HINT}</span></div>
      <label className="btn" style={{ justifySelf: 'start' }}>📄 {name || 'Choose a CSV file'}<input type="file" accept=".csv,text/csv" hidden onChange={async (e) => { const fl = e.target.files?.[0]; if (!fl) return; if (fl.size > 850_000) { setErr('The file is too big: split it into files under 800 KB (about 5,000 rows).'); return; } setName(fl.name); setCsv(await fl.text()); setRes(null); }} /></label>
      <div className="row wrap" style={{ gap: 8 }}>
        <Field label="Add everyone to a list"><select className="input" value={o.list_id} onChange={(e) => setO({ ...o, list_id: e.target.value })}><option value="">No list</option>{lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
        <Field label="Add a label"><input className="input" maxLength={30} value={o.label} onChange={(e) => setO({ ...o, label: e.target.value })} placeholder="e.g. School fair" /></Field>
      </div>
      <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={o.update_existing} onChange={(e) => { setO({ ...o, update_existing: e.target.checked }); setRes(null); }} /> Fill in details of people who are already contacts (nothing they have is removed)</label>
      <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={o.consent} onChange={(e) => setO({ ...o, consent: e.target.checked })} /> Everyone in this file agreed to get WhatsApp messages from us</label>
      {o.consent && <Field label="What they agreed to" hint="Recorded on each contact. People who opted out stay opted out."><input className="input" value={o.purpose} onChange={(e) => setO({ ...o, purpose: e.target.value })} placeholder="e.g. Signed up at the school fair for course news" /></Field>}
      {err && <div className="err">{err}</div>}
      {res && <div className="card card-pad" style={{ background: 'var(--surface-2, #f7f7fb)' }}>
        <b>The file has:</b> {res.created} new contacts, {res.updated} to fill in, {res.unchanged} already contacts{!o.update_existing && res.unchanged ? ' (left as they are)' : ''}, {res.duplicates_in_file} repeated in the file, {res.invalid_count} rows with problems.
        {res.ignored_columns.length > 0 && <p className="small muted">Columns not used: {res.ignored_columns.join(', ')}. Add a custom field with that name to keep them.</p>}
        {res.invalid.length > 0 && <ul className="small" style={{ maxHeight: 140, overflow: 'auto', margin: '6px 0 0' }}>{res.invalid.map((x: any) => <li key={x.row}>Row {x.row}: {x.reason}</li>)}</ul>}
      </div>}
    </div>
  </Modal>;
}

function Lists() {
  const { can } = useAuth(); const manage = can('crm:manage');
  const q = useFetch(() => api.get('/api/engage/lists').then((r) => r.data as any[]), []); const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  return <>
    {manage && <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 12 }}><button className="btn primary" onClick={() => setEdit({ name: '', description: '' })}>＋ New list</button></div>}
    <Async q={q}>{(d: any[]) => !d.length ? <div className="card"><Empty icon="📋" title="No lists yet">Group contacts (e.g. "Summer camp 2026") to send campaigns to them.</Empty></div> : <div className="card"><div className="table-wrap"><table className="t">
      <thead><tr><th>List</th><th className="right">Contacts</th><th>Created</th><th /></tr></thead>
      <tbody>{d.map((l) => <tr key={l.id}><td><b>{l.name}</b>{l.description && <><br /><span className="muted small">{l.description}</span></>}</td><td className="right">{fmtNum(l.members)}</td><td>{fmtDate(l.created_at)}</td>
        <td className="right">{manage && <><button className="btn sm" onClick={() => setEdit(l)}>Rename</button> <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete the list "${l.name}"? Its contacts stay.`)) void run(async () => { await api.del(`/api/engage/lists/${l.id}`); q.reload(); }, 'List deleted.'); }}>Delete</button></>}</td></tr>)}</tbody></table></div></div>}</Async>
    {edit && <Modal title={edit.id ? 'Rename list' : 'New list'} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={busy || edit.name.trim().length < 2} onClick={() => void run(async () => { const b = { name: edit.name, description: edit.description || null }; if (edit.id) await api.put(`/api/engage/lists/${edit.id}`, b); else await api.post('/api/engage/lists', b); setEdit(null); q.reload(); }, 'Saved.')}>Save</button></>}>
      <Field label="Name"><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
      <Field label="Description (optional)"><input className="input" value={edit.description ?? ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field></Modal>}
  </>;
}

const TYPES: Record<string, string> = { text: 'Text', number: 'Number', date: 'Date', select: 'Choice', yesno: 'Yes / no' };
function Fields() {
  const { can } = useAuth(); const manage = can('engage:manage');
  const q = useFetch(() => api.get('/api/engage/contact-fields').then((r) => r.data as FieldDef[]), []); const [edit, setEdit] = useState<any>(null); const { busy, run } = useAction();
  return <>
    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12, gap: 8 }}><p className="muted" style={{ margin: 0 }}>Extra details you keep about each contact, such as grade, school or preferred batch. They can be filled in on the profile or imported from a CSV column with the same name.</p>
      {manage && <button className="btn primary" onClick={() => setEdit({ label: '', type: 'text', options: '' })}>＋ New field</button>}</div>
    <Async q={q}>{(d: FieldDef[]) => !d.length ? <div className="card"><Empty icon="🧩" title="No custom fields yet" /></div> : <div className="card"><div className="table-wrap"><table className="t">
      <thead><tr><th>Field</th><th>Column name</th><th>Type</th><th>Choices</th><th /></tr></thead>
      <tbody>{d.map((f) => <tr key={f.id}><td><b>{f.label}</b></td><td><code>{f.field_key}</code></td><td>{TYPES[f.type]}</td><td className="small">{f.options?.join(', ') ?? '—'}</td>
        <td className="right">{manage && <><button className="btn sm" onClick={() => setEdit({ ...f, options: f.options?.join(', ') ?? '' })}>Edit</button> <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Remove "${f.label}"? Values already saved are kept and come back if you add it again.`)) void run(async () => { await api.del(`/api/engage/contact-fields/${f.id}`); q.reload(); }, 'Field removed.'); }}>Remove</button></>}</td></tr>)}</tbody></table></div></div>}</Async>
    {edit && <Modal title={edit.id ? `Edit ${edit.label}` : 'New field'} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={busy || edit.label.trim().length < 2} onClick={() => void run(async () => {
      const b = { label: edit.label, type: edit.type, options: edit.type === 'select' ? String(edit.options).split(',').map((x: string) => x.trim()).filter(Boolean) : null };
      if (edit.id) await api.put(`/api/engage/contact-fields/${edit.id}`, b); else await api.post('/api/engage/contact-fields', b); setEdit(null); q.reload(); }, 'Saved.')}>Save</button></>}>
      <div style={{ display: 'grid', gap: 10 }}>
        <Field label="Name"><input className="input" value={edit.label} onChange={(e) => setEdit({ ...edit, label: e.target.value })} placeholder="e.g. Grade" /></Field>
        <Field label="Type"><select className="input" value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value })}>{Object.entries(TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        {edit.type === 'select' && <Field label="Choices" hint="Separate with commas."><input className="input" value={edit.options} onChange={(e) => setEdit({ ...edit, options: e.target.value })} placeholder="Grade 3, Grade 4, Grade 5" /></Field>}
      </div></Modal>}
  </>;
}

function Duplicates() {
  const q = useFetch(() => api.get('/api/engage/contacts-duplicates').then((r) => r.data as any[]), []); const [main, setMain] = useState<Record<number, string>>({}); const { busy, run } = useAction();
  return <>
    <p className="muted" style={{ marginTop: 0 }}>Records that may be the same person. Linking keeps every record and its chat (an Instagram account is still answered on Instagram); the main record gets their labels, lists and missing details, and the others are listed on its profile. You can unlink later.</p>
    <Async q={q}>{(d: any[]) => !d.length ? <div className="card"><Empty icon="✨" title="No possible duplicates found" /></div> : <div style={{ display: 'grid', gap: 12 }}>{d.map((g, i) => {
      const m = main[i] ?? g.contacts[0].phone;
      return <div key={i} className="card card-pad"><div className="row" style={{ justifyContent: 'space-between', gap: 8 }}><b>{g.reason}</b>
        <button className="btn primary sm" disabled={busy} onClick={() => void run(async () => { await api.post('/api/engage/contacts/merge', { main: m, others: g.contacts.map((c: any) => c.phone).filter((p: string) => p !== m) }); q.reload(); }, 'Linked as one person.')}>Link as one person</button></div>
        <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>{g.contacts.map((c: any) => <label key={c.phone} className="row" style={{ gap: 8 }}><input type="radio" name={`main-${i}`} checked={m === c.phone} onChange={() => setMain({ ...main, [i]: c.phone })} />
          <span><b>{c.name ?? 'No name'}</b> <span className="muted">{c.phone.includes(':') ? CHAN[c.channel] : c.phone}{c.email ? ` · ${c.email}` : ''} · first seen {fmtDate(c.first_seen_at)}</span></span>{m === c.phone && <Badge tone="info">Main record</Badge>}</label>)}</div></div>;
    })}</div>}</Async>
  </>;
}

// ------------------------------------------------------------------ profile
export function ContactProfile() {
  const { phone = '' } = useParams(); const { can } = useAuth(); const manage = can('crm:manage');
  const q = useFetch(() => api.get(`/api/engage/contacts/${enc(phone)}`).then((r) => r.data), [phone]);
  const lists = useFetch(() => api.get('/api/engage/lists').then((r) => r.data as any[]), []);
  const [edit, setEdit] = useState<any>(null); const [err, setErr] = useState(''); const { busy, run } = useAction(); const [lab, setLab] = useState(''); const [addList, setAddList] = useState('');
  return <Async q={q}>{(d: any) => { const c = d.contact; const fields = d.fields as FieldDef[];
    const setLabels = (labels: string[]) => run(async () => { await api.put(`/api/engage/contacts/${enc(phone)}`, { labels }); q.reload(); });
    return <>
      <PageHead title={c.name || c.phone} sub={<>{c.phone.includes(':') ? CHAN[c.channel] : c.phone}{c.email ? ` · ${c.email}` : ''}{c.city ? ` · ${c.city}` : ''}</>}
        actions={<div className="row wrap" style={{ gap: 6 }}><Link className="btn" to="/engage/contacts">‹ Contacts</Link>{d.stats.received + d.stats.sent > 0 && <Link className="btn" to={`/bots/inbox?c=${enc(c.phone)}`}>💬 Open chat</Link>}{manage && <button className="btn primary" onClick={() => setEdit({ name: c.name ?? '', email: c.email ?? '', city: c.city ?? '', custom: { ...c.custom } })}>✏ Edit</button>}</div>} />
      {d.main && <div className="banner" style={{ borderRadius: 10, marginBottom: 12 }}>This record is linked to <Link to={`/engage/contacts/${enc(d.main)}`}>its main record</Link>.{manage && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post(`/api/engage/contacts/${enc(phone)}/unlink`, {}); q.reload(); }, 'Unlinked.')}>Unlink</button>}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Details</h3>
          <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 14px', margin: 0 }}>
            <dt className="muted">Source</dt><dd style={{ margin: 0 }}>{c.source ?? '—'}</dd><dt className="muted">First seen</dt><dd style={{ margin: 0 }}>{fmtDateTime(c.first_seen_at)}</dd>
            <dt className="muted">Messages</dt><dd style={{ margin: 0 }}>{fmtNum(d.stats.received)} received · {fmtNum(d.stats.sent)} sent{d.stats.last_at ? ` · last ${fmtDateTime(d.stats.last_at)}` : ''}</dd>
            {fields.map((f) => <Fragment key={f.id}><dt className="muted">{f.label}</dt><dd style={{ margin: 0 }}>{show(f, c.custom[f.field_key])}</dd></Fragment>)}
          </dl>
          {!fields.length && <p className="muted small">Add custom fields (grade, school…) in Contacts → Custom fields.</p>}
        </div>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Consent</h3>
          <p style={{ marginTop: 0 }}>{c.opted_out ? <Badge tone="bad">Opted out</Badge> : c.opted_in_at ? <Badge tone="ok">Opted in on {fmtDate(c.opted_in_at)}</Badge> : <Badge>Not recorded</Badge>}</p>
          {d.consents.map((x: any, i: number) => <div key={i} className="small" style={{ padding: '3px 0' }}>{x.status === 'opt_in' ? '✅' : '⛔'} {fmtDateTime(x.created_at)} · {x.source.replace(/_/g, ' ')}{x.purpose ? ` · ${x.purpose}` : ''}</div>)}
          <Link className="small" to={`/engage/consent?phone=${enc(c.phone)}`}>Consent history →</Link>
        </div>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>Labels and lists</h3>
          <div className="row wrap" style={{ gap: 4 }}>{c.labels.map((l: string) => <span key={l} className="badge">{l}{manage && <button aria-label={`Remove ${l}`} style={{ border: 0, background: 'none', cursor: 'pointer' }} onClick={() => void setLabels(c.labels.filter((x: string) => x !== l))}>×</button>}</span>)}{!c.labels.length && <span className="muted small">No labels.</span>}</div>
          {manage && c.labels.length < 8 && <form className="row" style={{ gap: 6, marginTop: 6 }} onSubmit={(e) => { e.preventDefault(); const v = lab.trim().slice(0, 30); if (v && !c.labels.includes(v)) void setLabels([...c.labels, v]); setLab(''); }}><input className="input" style={{ maxWidth: 180 }} placeholder="Add a label" value={lab} onChange={(e) => setLab(e.target.value)} /><button className="btn sm">Add</button></form>}
          <div style={{ marginTop: 10 }}>{d.lists.map((l: any) => <div key={l.id} className="row" style={{ justifyContent: 'space-between' }}><span>📋 {l.name}</span>{manage && <button className="btn sm" disabled={busy} onClick={() => void run(async () => { await api.post('/api/engage/contacts/bulk', { phones: [c.phone], action: 'remove_from_list', value: l.id }); q.reload(); })}>Remove</button>}</div>)}{!d.lists.length && <span className="muted small">In no list.</span>}</div>
          {manage && (lists.data ?? []).length > 0 && <div className="row" style={{ gap: 6, marginTop: 6 }}><select className="input" style={{ maxWidth: 200 }} aria-label="Add to list" value={addList} onChange={(e) => setAddList(e.target.value)}><option value="">Add to a list…</option>{(lists.data ?? []).filter((l) => !d.lists.some((x: any) => x.id === l.id)).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
            <button className="btn sm" disabled={!addList || busy} onClick={() => void run(async () => { await api.post('/api/engage/contacts/bulk', { phones: [c.phone], action: 'add_to_list', value: addList }); setAddList(''); q.reload(); })}>Add</button></div>}
        </div>
        <div className="card card-pad"><h3 style={{ marginTop: 0 }}>In Robokalam</h3>
          {!d.links.parents.length && !d.links.learners.length && <p className="muted small" style={{ margin: 0 }}>No learner or parent has this number yet.</p>}
          {d.links.parents.map((p: any) => <div key={p.id}>👪 Parent: <b>{p.full_name}</b>{p.email ? <span className="muted small"> · {p.email}</span> : null}</div>)}
          {d.links.learners.map((l: any) => <div key={l.id}>🎒 Learner: <Link to={`/learners/${l.id}`}>{l.name}</Link> <span className="muted small">{l.status}</span>{l.lead && <> · <Badge tone="info">Lead: {l.lead.status.replace(/_/g, ' ')}</Badge></>}</div>)}
          {d.linked.length > 0 && <><h4 style={{ margin: '12px 0 4px' }}>Same person</h4>{d.linked.map((x: any) => <div key={x.phone}><Link to={`/engage/contacts/${enc(x.phone)}`}>{x.name ?? x.phone}</Link> <span className="muted small">{x.phone.includes(':') ? CHAN[x.channel] : x.phone}</span></div>)}</>}
        </div>
      </div>
      {edit && <Modal title="Edit contact" onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" disabled={busy} onClick={() => { setErr(''); void api.put(`/api/engage/contacts/${enc(phone)}`, { name: edit.name || null, email: edit.email || null, city: edit.city || null, custom: edit.custom }).then(() => { setEdit(null); q.reload(); }).catch((e) => setErr(friendly(e))); }}>Save</button></>}>
        <div style={{ display: 'grid', gap: 10 }}>
          <Field label="Name"><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <div className="row" style={{ gap: 8 }}><Field label="Email"><input className="input" type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></Field><Field label="City"><input className="input" value={edit.city} onChange={(e) => setEdit({ ...edit, city: e.target.value })} /></Field></div>
          {fields.map((f) => { const v = edit.custom[f.field_key]; const setV = (x: unknown) => setEdit({ ...edit, custom: { ...edit.custom, [f.field_key]: x } });
            return <Field key={f.id} label={f.label}>{f.type === 'select' ? <select className="input" value={v ?? ''} onChange={(e) => setV(e.target.value || null)}><option value="">—</option>{(f.options ?? []).map((o) => <option key={o}>{o}</option>)}</select>
              : f.type === 'yesno' ? <select className="input" value={v == null ? '' : v ? 'yes' : 'no'} onChange={(e) => setV(e.target.value || null)}><option value="">—</option><option value="yes">Yes</option><option value="no">No</option></select>
              : <input className="input" type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'} value={v ?? ''} onChange={(e) => setV(e.target.value || null)} />}</Field>; })}
          {err && <div className="err">{err}</div>}
        </div></Modal>}
    </>; }}</Async>;
}
