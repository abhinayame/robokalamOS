import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, Stat, useAction, useToast } from '../components/ui';
import { useFetch } from '../components/ui';
import { fmtDateTime, fmtNum } from '../format';
import { GROUPS, TEMPLATE_EXAMPLES, groupOf, type ExampleGroup, type TemplateExample } from './templateExamples';
import '../templates.css';

/**
 * Phase 45: the Templates screen. Your templates (live from Meta: status, category, quality) as cards with a phone-style preview, and a
 * gallery of ready-made wording grouped by where it is used. A gallery card only fills the New template form; nothing reaches Meta until
 * "Submit to Meta", and nothing is sent to anyone until the template is approved and used.
 */
const TSTATUS: Record<string, string> = { APPROVED: 'ok', PENDING: 'warn', IN_APPEAL: 'warn', REJECTED: 'bad', PAUSED: 'warn', DISABLED: 'bad', DELETED: '' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const LANGS: [string, string][] = [['en', 'English'], ['en_US', 'English (US)'], ['hi', 'Hindi'], ['te', 'Telugu'], ['ta', 'Tamil'], ['kn', 'Kannada'], ['ml', 'Malayalam'], ['mr', 'Marathi'], ['gu', 'Gujarati'], ['bn', 'Bengali'], ['pa', 'Punjabi'], ['ur', 'Urdu']];
const langName = (c?: string | null) => LANGS.find(([v]) => v === c)?.[1] ?? c ?? '—';
const CAT: Record<string, { label: string; cls: string }> = { UTILITY: { label: 'Utility', cls: 'tp-cat u' }, MARKETING: { label: 'Marketing', cls: 'tp-cat m' }, AUTHENTICATION: { label: 'Sign-in code', cls: 'tp-cat a' } };
const statusOf = (t: any): 'approved' | 'pending' | 'rejected' | 'other' => t.meta_status === 'APPROVED' || (!t.meta_status && t.status === 'active') ? 'approved'
  : ['PENDING', 'IN_APPEAL'].includes(t.meta_status) ? 'pending' : ['REJECTED', 'DISABLED', 'PAUSED'].includes(t.meta_status) ? 'rejected' : 'other';

export function TemplatesTab() {
  const { canAny } = useAuth(); const manage = canAny('engage:manage', 'engage:marketing');
  const q = useFetch(() => api.get('/api/engage/templates').then((r) => r.data as any[]), []);
  const conns = useFetch(() => api.get('/api/engage/connections').then((r) => (r.data.connections as any[]).filter((c) => c.provider === 'meta')), []);
  const [view, setView] = useState<'mine' | 'gallery'>('mine');
  const [creating, setCreating] = useState<{ example?: string } | null>(null); const [sending, setSending] = useState<any>(null); const [viewing, setViewing] = useState<any>(null);
  const { busy, run } = useAction(); const toast = useToast();
  const sync = (id: string) => run(async () => { const r = await api.post('/api/engage/templates/sync', { connection_id: id }); q.reload(); return r; })
    .then((r: any) => r && toast(`Synced ${r.data.total} templates: ${r.data.added} new, ${r.data.updated} updated${r.data.removed ? `, ${r.data.removed} removed at Meta` : ''}.`));
  const all = q.data ?? [];
  const waiting = all.some((t: any) => statusOf(t) === 'pending');
  useEffect(() => { if (!waiting) return; const id = setInterval(() => q.reload(), 30_000); return () => clearInterval(id); }, [waiting]);   // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => ({ approved: all.filter((t) => statusOf(t) === 'approved').length, pending: all.filter((t) => statusOf(t) === 'pending').length, rejected: all.filter((t) => statusOf(t) === 'rejected').length, sent: all.reduce((s, t) => s + (t.sent_in_campaigns ?? 0), 0) }), [all]);
  const canCreate = manage && !!(conns.data ?? []).length;
  const start = (example?: string) => setCreating({ example });

  return <div className="tp">
    <section className="tp-hero">
      <div className="tp-hero-text">
        <span className="tp-eyebrow">WhatsApp message templates</span>
        <h2>Messages Meta has approved for you to start a conversation</h2>
        <p>Use templates for reminders, receipts and news outside the 24-hour reply window. Start from {TEMPLATE_EXAMPLES.length} ready-made examples written to Meta's rules, in English and Indian languages.</p>
        <div className="row wrap" style={{ gap: 8 }}>
          {manage && <button className="btn primary" disabled={!canCreate} onClick={() => start()}>＋ New template</button>}
          <button className="btn" onClick={() => setView('gallery')}>✨ Browse examples</button>
          {manage && (conns.data ?? []).map((c: any) => <button key={c.id} className="btn ghost" disabled={busy} onClick={() => void sync(c.id)}>⟳ Sync {conns.data!.length > 1 ? c.label : 'from Meta'}</button>)}
        </div>
      </div>
      <div className="tp-hero-phone" aria-hidden><Phone><Bubble body={'Hi Ravi, Aarav\'s robotics class on Saturday has moved to Sunday at 11:00 AM.\n\nReply here if the new time does not work for you.'} header="Class time changed" footer="Robokalam" buttons={[{ type: 'QUICK_REPLY', text: 'Works for us' }, { type: 'QUICK_REPLY', text: 'Does not work' }]} /></Phone></div>
    </section>

    <div className="grid tp-stats">
      <Stat label="Approved" value={counts.approved} icon="check" hue="mint" sub="Ready to send" />
      <Stat label="In review at Meta" value={counts.pending} icon="clock" hue="butter" sub={counts.pending ? 'Updates by itself' : 'Nothing waiting'} />
      <Stat label="Rejected or paused" value={counts.rejected} icon="alert" hue="rose" sub={counts.rejected ? 'See the reason on the card' : 'All good'} />
      <Stat label="Sent in campaigns" value={fmtNum(counts.sent)} icon="megaphone" hue="sky" sub="Messages accepted by Meta" />
    </div>

    {manage && conns.data && !conns.data.length && <div className="banner warn">Connect a Meta number (Numbers tab) to create and sync templates here. Templates registered by name for the server's number keep working in Communication.</div>}
    {waiting && <div className="banner">⏳ Templates in review update here by themselves when Meta decides (usually minutes, at most a day). You'll also get a notification.</div>}

    <div className="tp-switch" role="tablist" aria-label="Templates view">
      <button role="tab" aria-selected={view === 'mine'} className={view === 'mine' ? 'on' : ''} onClick={() => setView('mine')}>Your templates <span className="tp-count">{all.length}</span></button>
      <button role="tab" aria-selected={view === 'gallery'} className={view === 'gallery' ? 'on' : ''} onClick={() => setView('gallery')}>Example gallery <span className="tp-count">{TEMPLATE_EXAMPLES.length}</span></button>
    </div>

    {view === 'mine'
      ? <Async q={q}>{() => <Mine rows={all} manage={manage} busy={busy} onView={setViewing} onSend={setSending} onBrowse={() => setView('gallery')}
          onDelete={(t) => { if (confirm(`Delete "${t.name}" at Meta? Campaigns that used it keep their history.`)) void run(async () => { await api.del(`/api/engage/templates/${t.id}`); q.reload(); }, 'Template deleted.'); }} />}</Async>
      : <Gallery canUse={canCreate} existing={all} onUse={(k) => start(k)} />}

    {creating && <TemplateModal conns={conns.data ?? []} initial={creating.example} close={() => setCreating(null)} done={() => { setCreating(null); setView('mine'); q.reload(); }} />}
    {sending && <SendTest t={sending} close={() => setSending(null)} />}
    {viewing && <Modal title={viewing.name} onClose={() => setViewing(null)}>
      <div className="tp-detail"><Phone><Bubble comps={viewing.components} body={viewing.body_preview} /></Phone>
        <dl className="tp-meta">
          <dt>Category</dt><dd>{viewing.category ? <span className={CAT[viewing.category]?.cls ?? 'tp-cat'}>{CAT[viewing.category]?.label ?? cap(viewing.category)}</span> : viewing.use_case}</dd>
          <dt>Language</dt><dd>{langName(viewing.language)}</dd>
          <dt>Status</dt><dd><StatusPill t={viewing} /></dd>
          {viewing.quality && <><dt>Quality</dt><dd>{cap(String(viewing.quality))}</dd></>}
          <dt>Number</dt><dd>{viewing.number_label ?? 'Server number'}</dd>
          <dt>Values</dt><dd>{viewing.variable_names?.length ? viewing.variable_names.length : 'None'}</dd>
          {viewing.synced_at && <><dt>Last synced</dt><dd>{fmtDateTime(viewing.synced_at)}</dd></>}
        </dl></div>
    </Modal>}
  </div>;
}

function StatusPill({ t }: { t: any }) {
  return <>{t.meta_status ? <Badge tone={TSTATUS[t.meta_status] ?? ''}>{cap(t.meta_status.replace(/_/g, ' '))}</Badge> : <Badge tone={t.status === 'active' ? 'ok' : ''}>{t.status === 'active' ? 'Active' : 'Inactive'}</Badge>}</>;
}

function Mine({ rows, manage, busy, onView, onSend, onDelete, onBrowse }: { rows: any[]; manage: boolean; busy: boolean; onView: (t: any) => void; onSend: (t: any) => void; onDelete: (t: any) => void; onBrowse: () => void }) {
  const [filter, setFilter] = useState<'all' | 'approved' | 'pending' | 'rejected'>('all'); const [cat, setCat] = useState(''); const [text, setText] = useState('');
  const shown = rows.filter((t) => (filter === 'all' || statusOf(t) === filter) && (!cat || t.category === cat)
    && (!text.trim() || `${t.name} ${t.body_preview ?? ''}`.toLowerCase().includes(text.trim().toLowerCase())));
  if (!rows.length) return <div className="card"><Empty icon="🧾" title="No templates yet" action={<button className="btn primary" onClick={onBrowse}>Browse ready-made examples</button>}>Create one from an example, or sync the ones you already made in WhatsApp Manager.</Empty></div>;
  return <>
    <div className="tp-tools">
      <input className="input tp-search" type="search" placeholder="Search by name or wording" aria-label="Search templates" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="tp-chips" role="group" aria-label="Status">{([['all', 'All'], ['approved', 'Approved'], ['pending', 'In review'], ['rejected', 'Rejected / paused']] as const).map(([v, l]) =>
        <button key={v} className={`tp-chip ${filter === v ? 'on' : ''}`} aria-pressed={filter === v} onClick={() => setFilter(v)}>{l}</button>)}</div>
      <select className="input tp-select" aria-label="Category" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option><option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option><option value="AUTHENTICATION">Sign-in code</option></select>
    </div>
    {!shown.length ? <div className="card"><Empty icon="🔎" title="Nothing matches" compact>Try another filter or search word.</Empty></div>
      : <div className="tp-grid">{shown.map((t) => <article key={t.id} className={`tp-card s-${statusOf(t)}`}>
        <header><div className="tp-name" title={t.name}>{t.name}</div><StatusPill t={t} /></header>
        <div className="tp-tags">{t.category && <span className={CAT[t.category]?.cls ?? 'tp-cat'}>{CAT[t.category]?.label ?? cap(t.category)}</span>}<span className="tp-tag">{langName(t.language)}</span>{t.number_label && <span className="tp-tag">{t.number_label}</span>}</div>
        <button className="tp-mini" onClick={() => onView(t)} aria-label={`Preview ${t.name}`}><Bubble comps={t.components} body={t.body_preview} compact /></button>
        {t.rejection_reason && <p className="tp-reason">Meta: {cap(t.rejection_reason.replace(/_/g, ' '))}</p>}
        <footer><span className="muted small">{t.sent_in_campaigns ? `${fmtNum(t.sent_in_campaigns)} sent in campaigns` : 'Not used in a campaign yet'}</span>
          <span className="row" style={{ gap: 6 }}>
            {manage && t.status === 'active' && t.connection_id && <button className="btn sm" onClick={() => onSend(t)}>Send test</button>}
            {manage && t.meta_status !== 'DELETED' && t.meta_template_id && <button className="btn sm ghost danger" disabled={busy} onClick={() => onDelete(t)} aria-label={`Delete ${t.name}`}>Delete</button>}
          </span></footer>
      </article>)}</div>}
  </>;
}

function Gallery({ canUse, existing, onUse }: { canUse: boolean; existing: any[]; onUse: (key: string) => void }) {
  const [group, setGroup] = useState<ExampleGroup | 'all'>('all'); const [lang, setLang] = useState(''); const [text, setText] = useState('');
  const have = new Set(existing.map((t) => `${t.meta_name ?? t.name}:${t.language ?? 'en'}`));
  const langs = [...new Set(TEMPLATE_EXAMPLES.map((e) => e.language))];
  const list = TEMPLATE_EXAMPLES.filter((e) => (group === 'all' || groupOf(e) === group) && (!lang || e.language === lang)
    && (!text.trim() || `${e.title} ${e.when} ${e.body}`.toLowerCase().includes(text.trim().toLowerCase())));
  return <>
    <div className="tp-groups" role="group" aria-label="Where it is used">
      <button className={`tp-group ${group === 'all' ? 'on' : ''}`} aria-pressed={group === 'all'} onClick={() => setGroup('all')}><span className="tp-gi">🗂️</span><span><b>All</b><small>{TEMPLATE_EXAMPLES.length} examples</small></span></button>
      {GROUPS.map((g) => <button key={g.id} className={`tp-group g-${g.id} ${group === g.id ? 'on' : ''}`} aria-pressed={group === g.id} title={g.blurb} onClick={() => setGroup(g.id)}>
        <span className="tp-gi">{g.icon}</span><span><b>{g.label}</b><small>{((n) => `${n} example${n === 1 ? '' : 's'}`)(TEMPLATE_EXAMPLES.filter((e) => groupOf(e) === g.id).length)}</small></span></button>)}
    </div>
    {group !== 'all' && <p className="muted small tp-note">{GROUPS.find((g) => g.id === group)!.blurb}.</p>}
    <div className="tp-tools">
      <input className="input tp-search" type="search" placeholder="Search examples, e.g. fee, holiday, demo" aria-label="Search examples" value={text} onChange={(e) => setText(e.target.value)} />
      <select className="input tp-select" aria-label="Language" value={lang} onChange={(e) => setLang(e.target.value)}><option value="">All languages</option>{langs.map((l) => <option key={l} value={l}>{langName(l)}</option>)}</select>
    </div>
    {!list.length ? <div className="card"><Empty icon="🔎" title="No example matches" compact>Try another group or word.</Empty></div>
      : <div className="tp-grid gallery">{list.map((e) => <ExampleCard key={e.key} e={e} canUse={canUse} made={have.has(`${e.name}:${e.language}`)} onUse={() => onUse(e.key)} />)}</div>}
    <p className="muted small tp-note">Examples follow Meta's template rules (no value at the very start or end, realistic samples, Utility free of offers, Marketing with a way to stop). Meta still reviews each one. Marketing templates need the family's opt-in and are charged at Meta's marketing rate.</p>
  </>;
}

function ExampleCard({ e, canUse, made, onUse }: { e: TemplateExample; canUse: boolean; made: boolean; onUse: () => void }) {
  const fill = (s: string) => s.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, i) => e.examples[Number(i) - 1] ?? `{{${i}}}`);
  return <article className={`tp-card ex g-${groupOf(e)}`}>
    <header><div><div className="tp-name">{e.title}</div><div className="muted small">{e.when}</div></div></header>
    <div className="tp-tags"><span className={CAT[e.category]!.cls}>{CAT[e.category]!.label}</span><span className="tp-tag">{langName(e.language)}</span>{e.usedBy && <span className="tp-tag used">Used by: {e.usedBy}</span>}{made && <span className="tp-tag done">✓ You have it</span>}</div>
    <div className="tp-mini static"><Bubble compact header={e.header.kind === 'TEXT' ? e.header.text : e.header.kind !== 'NONE' ? `[${e.header.kind === 'IMAGE' ? 'photo' : e.header.kind.toLowerCase()}]` : undefined} body={fill(e.body)} footer={e.footer} buttons={e.category === 'AUTHENTICATION' ? [{ type: 'OTP', text: 'Copy code' }] : e.buttons} /></div>
    <footer><code className="tp-code">{e.name}</code>{canUse ? <button className="btn sm primary" onClick={onUse}>Use this</button> : <span className="muted small">Connect a Meta number to use</span>}</footer>
  </article>;
}

// ------------------------------------------------------------------ the phone preview
type PBtn = { type: string; text: string };
export function Phone({ children }: { children: ReactNode }) {
  return <div className="tp-phone"><div className="tp-phone-bar"><span className="tp-avatar">🤖</span><span><b>Your academy</b><small>Business account</small></span></div><div className="tp-wall">{children}</div></div>;
}
const BTN_ICON: Record<string, string> = { URL: '↗', PHONE_NUMBER: '📞', QUICK_REPLY: '↩', OTP: '⧉', COPY_CODE: '⧉' };
export function Bubble({ comps, body, header, footer, buttons, compact, mediaSrc }: { comps?: any[] | null; body?: string; header?: string; footer?: string; buttons?: PBtn[]; compact?: boolean; mediaSrc?: string | null }) {
  const h = header ?? comps?.find((c) => c.type === 'HEADER'); const f = footer ?? comps?.find((c) => c.type === 'FOOTER')?.text;
  const b: string = String(body ?? comps?.find((c) => c.type === 'BODY')?.text ?? '');
  const btns: PBtn[] = buttons ?? (comps?.find((c) => c.type === 'BUTTONS')?.buttons ?? []).map((x: any) => ({ type: x.type, text: x.text }));
  const head: ReactNode = typeof h === 'string' ? h : h?.format === 'TEXT' ? h.text : h ? `[${String(h.format).toLowerCase()}]` : null;
  const media = typeof head === 'string' && /^\[(photo|image|video|document)\]$/.test(head);
  // the photo / video itself: the file just chosen in the editor, or the sample Meta keeps with the template
  const sample: unknown = mediaSrc ?? (typeof h === 'object' ? h?.example?.header_handle?.[0] ?? h?.example?.header_url?.[0] : null);
  const src = typeof sample === 'string' && /^(https:\/\/|data:(image|video)\/)/.test(sample) ? sample : null;
  const [broken, setBroken] = useState(false);
  return <div className={`tp-bubble-wrap ${compact ? 'compact' : ''}`}>
    <div className="tp-bubble">
      {media ? (src && !broken && head !== '[document]'
        ? (head === '[video]' ? <video className="tp-media-img" src={src} controls={!compact} muted preload="metadata" onError={() => setBroken(true)} style={{ width: '100%', borderRadius: 6, display: 'block' }} />
          : <img className="tp-media-img" src={src} alt="Header photo" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} style={{ width: '100%', borderRadius: 6, display: 'block', maxHeight: compact ? 120 : 260, objectFit: 'cover' }} />)
        : <div className="tp-media">{head === '[document]' ? '📄 Document' : head === '[video]' ? '▶ Video' : '🖼 Photo'}</div>) : head && <div className="tp-head">{head}</div>}
      <div className="tp-body">{b ? b.split(/(\{\{\d+\}\})/g).map((p, i) => /^\{\{\d+\}\}$/.test(p) ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>) : <span style={{ opacity: .5 }}>Message text</span>}</div>
      {f && <div className="tp-foot">{f}</div>}
      <div className="tp-time">10:24</div>
    </div>
    {btns.length > 0 && <div className="tp-btns">{btns.map((x, i) => <div key={i} className="tp-btn"><span aria-hidden>{BTN_ICON[x.type] ?? '↩'}</span> {x.text || 'Button'}</div>)}</div>}
  </div>;
}

// ------------------------------------------------------------------ new template
type Btn = { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; url?: string; phone_number?: string };
function TemplateModal({ conns, initial, close, done }: { conns: any[]; initial?: string; close: () => void; done: () => void }) {
  const [f, setF] = useState({ connection_id: conns.find((c) => c.is_default)?.id ?? conns[0]?.id ?? '', name: '', language: 'en', category: 'UTILITY', hkind: 'NONE', header: '', body: '', footer: '' });
  const [media, setMedia] = useState<{ name: string; mime: string; b64: string } | null>(null);
  const [auth, setAuth] = useState({ security_note: true, code_expiry_minutes: 10 as number | null, copy_button_text: 'Copy code' });
  const pick = (file: File | undefined) => { if (!file) return setMedia(null); if (file.size > 5 * 1024 * 1024) { setErr('The sample file must be 5 MB or smaller.'); return; } const r = new FileReader(); r.onload = () => setMedia({ name: file.name, mime: file.type || 'application/octet-stream', b64: String(r.result).split(',')[1] ?? '' }); r.readAsDataURL(file); };
  const headerBody = f.hkind === 'TEXT' && f.header.trim() ? { format: 'TEXT', text: f.header.trim() } : f.hkind !== 'NONE' && f.hkind !== 'TEXT' && media ? { format: f.hkind, sample_base64: media.b64, mime: media.mime } : null;
  const [ex, setEx] = useState<string[]>([]); const [btns, setBtns] = useState<Btn[]>([]); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  const isAuth = f.category === 'AUTHENTICATION';
  const need = useMemo(() => { const n = [...f.body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])); return n.length ? Math.max(...n) : 0; }, [f.body]);
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const [exKey, setExKey] = useState('');
  const applyExample = (key: string) => {
    setExKey(key); const e = TEMPLATE_EXAMPLES.find((x) => x.key === key); if (!e) return;
    setF((cur) => ({ ...cur, name: e.name, language: e.language, category: e.category, hkind: e.header.kind, header: e.header.text ?? '', body: e.body, footer: e.footer ?? '' }));
    setEx([...e.examples]); setBtns(e.category === 'AUTHENTICATION' ? [] : (e.buttons ?? []).map((b) => ({ ...b }))); setMedia(null); setErr('');
    if (e.auth) setAuth((a) => ({ ...a, ...e.auth }));
  };
  useEffect(() => { if (initial) applyExample(initial); }, [initial]);   // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = TEMPLATE_EXAMPLES.find((x) => x.key === exKey);
  // Phase 51: a first draft written by AI (prices, dates and offers stay as {{n}} for you to fill in)
  const [ai, setAi] = useState<{ open: boolean; goal: string; facts: string; tone: string; busy: boolean; err: string; checks: { problems: string[]; warnings: string[] } | null }>({ open: false, goal: '', facts: '', tone: 'friendly', busy: false, err: '', checks: null });
  const writeWithAi = async () => { setAi((a) => ({ ...a, busy: true, err: '' })); try {
    const r = await api.post('/api/engage/templates/ai-draft', { goal: ai.goal, facts: ai.facts || null, tone: ai.tone, category: f.category === 'UTILITY' ? 'UTILITY' : 'MARKETING', language: f.language });
    const d = r.data.draft; setExKey('');
    setF((cur) => ({ ...cur, name: d.name, category: d.category, hkind: 'NONE', header: '', body: d.body, footer: d.footer ?? '' }));
    setEx(d.variables.map((v: any) => v.example)); setBtns((d.quick_replies ?? []).map((t: string) => ({ type: 'QUICK_REPLY' as const, text: t }))); setMedia(null);
    setAi((a) => ({ ...a, open: false, busy: false, checks: { problems: r.data.problems, warnings: r.data.warnings } }));
  } catch (e: any) { setAi((a) => ({ ...a, busy: false, err: e?.message ?? 'The AI writer could not write a draft.' })); } };
  const filled = (s: string) => s.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, i) => ex[Number(i) - 1] || `{{${i}}}`);
  const authBody = `{{1}} is your verification code.${auth.security_note ? ' For your security, do not share this code.' : ''}`;
  const save = async () => { setBusy(true); setErr(''); try {
    const payload = isAuth
      ? { connection_id: f.connection_id, name: f.name, language: f.language, category: f.category, security_note: auth.security_note, code_expiry_minutes: auth.code_expiry_minutes || null, copy_button_text: auth.copy_button_text }
      : { connection_id: f.connection_id, name: f.name, language: f.language, category: f.category, header: headerBody, body: f.body, examples: ex.slice(0, need), footer: f.footer.trim() || null, buttons: btns.filter((b) => b.text.trim()) };
    const r = await api.post('/api/engage/templates', payload);
    toast(`Submitted to Meta: ${cap(r.data.status)}. Approval usually takes minutes to a day.`); done();
  } catch (e: any) { setErr(e?.message ?? 'Could not submit.'); } finally { setBusy(false); } };
  const invalid = !f.name || (isAuth ? false : !f.body.trim() || (f.hkind !== 'NONE' && f.hkind !== 'TEXT' && !media) || ex.slice(0, need).some((x) => !x?.trim()) || ex.length < need);
  return <Modal wide title={chosen ? `New template: ${chosen.title}` : 'New message template'} onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || invalid} onClick={() => void save()}>{busy ? 'Submitting…' : 'Submit to Meta'}</button></>}>
    <div className="tp-editor">
      <div style={{ display: 'grid', gap: 10 }}>
        <Field label="Start from an example (optional)" hint={chosen ? `When to use: ${chosen.when.charAt(0).toLowerCase()}${chosen.when.slice(1)}. Edit anything before submitting.` : 'Ready-made wording that follows Meta’s rules. Everything stays editable.'}>
          <select className="input" value={exKey} onChange={(e) => applyExample(e.target.value)}>
            <option value="">— Write my own —</option>
            {GROUPS.map((g) => <optgroup key={g.id} label={`${g.icon} ${g.label}`}>
              {TEMPLATE_EXAMPLES.filter((x) => groupOf(x) === g.id).map((x) => <option key={x.key} value={x.key}>{x.title}{x.category === 'MARKETING' ? ' · marketing' : ''}</option>)}</optgroup>)}
          </select></Field>
        {!isAuth && <div className="card card-pad" style={{ background: 'var(--surface-2, #f7f7fb)' }}>
          {!ai.open ? <div className="row wrap" style={{ gap: 8, justifyContent: 'space-between' }}><span className="small">Not sure what to write? Describe the message and get a first draft.</span><button type="button" className="btn sm" onClick={() => setAi({ ...ai, open: true })}>✨ Write with AI</button></div>
            : <div style={{ display: 'grid', gap: 8 }}>
              <Field label="What is the message for?"><textarea className="input" rows={2} maxLength={600} value={ai.goal} onChange={(e) => setAi({ ...ai, goal: e.target.value })} placeholder="e.g. Invite parents of grade 5–8 students to a weekend robotics workshop" /></Field>
              <Field label="Facts it may use (optional)" hint="Only what you write here is used. Prices, dates and offers you leave out become {{n}} placeholders. The draft uses the category and language chosen below."><textarea className="input" rows={2} maxLength={1500} value={ai.facts} onChange={(e) => setAi({ ...ai, facts: e.target.value })} placeholder="e.g. Saturday and Sunday, 10 am–1 pm, at our Kukatpally centre" /></Field>
              <div className="row wrap" style={{ gap: 8 }}>
                <select className="input" style={{ width: 150 }} aria-label="Tone" value={ai.tone} onChange={(e) => setAi({ ...ai, tone: e.target.value })}><option value="friendly">Friendly</option><option value="formal">Formal</option><option value="short">Short</option></select>
                <span style={{ flex: 1 }} />
                <button type="button" className="btn" onClick={() => setAi({ ...ai, open: false })}>Close</button>
                <button type="button" className="btn primary" disabled={ai.busy || ai.goal.trim().length < 10} onClick={() => void writeWithAi()}>{ai.busy ? 'Writing…' : 'Write draft'}</button>
              </div>
              {ai.err && <div className="err small">{ai.err}</div>}
            </div>}
          {ai.checks && <div style={{ display: 'grid', gap: 4, marginTop: 8 }}>
            <div className="small muted">A first draft written by AI. Read it and change anything that is not right before submitting.</div>
            {ai.checks.problems.map((p) => <div key={p} className="err small">⚠ {p}</div>)}
            {ai.checks.warnings.map((p) => <div key={p} className="banner warn small">{p}</div>)}
          </div>}
        </div>}
        {conns.length > 1 && <Field label="Number"><select className="input" value={f.connection_id} onChange={(e) => set({ connection_id: e.target.value })}>{conns.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></Field>}
        <Field label="Name" hint="Lowercase, digits and _ (e.g. fee_reminder). Cannot be changed later."><input className="input" value={f.name} onChange={(e) => set({ name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} /></Field>
        <div className="row" style={{ gap: 8 }}>
          <Field label="Category"><select className="input" value={f.category} onChange={(e) => set({ category: e.target.value })}><option value="UTILITY">Utility (updates, reminders)</option><option value="MARKETING">Marketing (offers, news)</option><option value="AUTHENTICATION">Sign-in code (OTP)</option></select></Field>
          <Field label="Language"><select className="input" value={f.language} onChange={(e) => set({ language: e.target.value })}>{LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        </div>
        {isAuth ? <>
          <div className="banner">Meta writes the wording of sign-in code templates itself, in the language you choose. You pick the options below. Use it in Settings → Sign-in with WhatsApp once approved.</div>
          <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={auth.security_note} onChange={(e) => setAuth({ ...auth, security_note: e.target.checked })} /> Add “For your security, do not share this code.”</label>
          <Field label="Code expiry line (minutes, optional)" hint="Shown as “This code expires in N minutes.” Robokalam OS codes last 10 minutes."><input className="input" type="number" min={1} max={90} value={auth.code_expiry_minutes ?? ''} onChange={(e) => setAuth({ ...auth, code_expiry_minutes: e.target.value ? Math.max(1, Math.min(90, Number(e.target.value))) : null })} /></Field>
          <Field label="Copy button text"><input className="input" maxLength={25} value={auth.copy_button_text} onChange={(e) => setAuth({ ...auth, copy_button_text: e.target.value })} /></Field>
        </> : <>
          <Field label="Header (optional)"><select className="input" value={f.hkind} onChange={(e) => { set({ hkind: e.target.value }); setMedia(null); }}><option value="NONE">None</option><option value="TEXT">Text</option><option value="IMAGE">Photo</option><option value="VIDEO">Video</option><option value="DOCUMENT">Document (PDF)</option></select></Field>
          {f.hkind === 'TEXT' && <Field label="Header text" hint="Bold first line, up to 60 characters."><input className="input" maxLength={60} value={f.header} onChange={(e) => set({ header: e.target.value })} /></Field>}
          {f.hkind !== 'NONE' && f.hkind !== 'TEXT' && <Field label="Sample file for Meta's review" hint="Meta only uses it to review the template. When you send, you choose the actual file. Up to 5 MB."><input className="input" type="file" accept={f.hkind === 'IMAGE' ? 'image/jpeg,image/png' : f.hkind === 'VIDEO' ? 'video/mp4' : 'application/pdf'} onChange={(e) => pick(e.target.files?.[0])} />{media && <span className="small muted">{media.name}</span>}</Field>}
          <Field label="Message" hint="Use {{1}}, {{2}} … for values filled in when sending."><textarea className="input" rows={5} maxLength={1024} value={f.body} onChange={(e) => set({ body: e.target.value })} /></Field>
          {need > 0 && <div style={{ display: 'grid', gap: 6 }}><span className="small"><b>Sample values</b> <span className="muted">(Meta needs them to review)</span></span>
            {Array.from({ length: need }, (_, i) => <input key={i} className="input" aria-label={`Sample for {{${i + 1}}}`} placeholder={`{{${i + 1}}} e.g. ${i === 0 ? 'Ravi' : 'Saturday 10 am'}`} value={ex[i] ?? ''} onChange={(e) => { const c = [...ex]; c[i] = e.target.value; setEx(c); }} />)}</div>}
          <Field label="Footer (optional)"><input className="input" maxLength={60} value={f.footer} onChange={(e) => set({ footer: e.target.value })} /></Field>
          <div style={{ display: 'grid', gap: 6 }}><span className="small"><b>Buttons</b> <span className="muted">(up to 3)</span></span>
            {btns.map((b, i) => <div key={i} className="row wrap" style={{ gap: 6 }}>
              <select className="input" style={{ width: 130 }} aria-label="Button type" value={b.type} onChange={(e) => { const c = [...btns]; c[i] = { type: e.target.value as Btn['type'], text: b.text }; setBtns(c); }}><option value="QUICK_REPLY">Quick reply</option><option value="URL">Website</option><option value="PHONE_NUMBER">Call</option></select>
              <input className="input" style={{ flex: 1, minWidth: 100 }} maxLength={25} placeholder="Button text" aria-label="Button text" value={b.text} onChange={(e) => { const c = [...btns]; c[i] = { ...b, text: e.target.value }; setBtns(c); }} />
              {b.type === 'URL' && <input className="input" style={{ flex: 2, minWidth: 140 }} placeholder="https://…" aria-label="Link" value={b.url ?? ''} onChange={(e) => { const c = [...btns]; c[i] = { ...b, url: e.target.value }; setBtns(c); }} />}
              {b.type === 'PHONE_NUMBER' && <input className="input" style={{ flex: 2, minWidth: 140 }} placeholder="+91…" aria-label="Phone number" value={b.phone_number ?? ''} onChange={(e) => { const c = [...btns]; c[i] = { ...b, phone_number: e.target.value }; setBtns(c); }} />}
              <button className="btn sm" aria-label="Remove button" onClick={() => setBtns(btns.filter((_, j) => j !== i))}>×</button></div>)}
            {btns.length < 3 && <button className="btn sm" style={{ justifySelf: 'start' }} onClick={() => setBtns([...btns, { type: 'QUICK_REPLY', text: '' }])}>＋ Add button</button>}</div>
        </>}
        {err && <div className="err">{err}</div>}
      </div>
      <div className="tp-editor-preview"><span className="small"><b>Preview</b> <span className="muted">· as the family sees it</span></span>
        <Phone>{isAuth
          ? <Bubble body={authBody.replace('{{1}}', '482913')} footer={auth.code_expiry_minutes ? `This code expires in ${auth.code_expiry_minutes} minutes.` : undefined} buttons={[{ type: 'OTP', text: auth.copy_button_text || 'Copy code' }]} />
          : <Bubble body={filled(f.body)} header={f.hkind === 'TEXT' ? f.header || undefined : f.hkind !== 'NONE' ? `[${f.hkind === 'IMAGE' ? 'photo' : f.hkind.toLowerCase()}]` : undefined} footer={f.footer || undefined} buttons={btns} mediaSrc={media && (f.hkind === 'IMAGE' || f.hkind === 'VIDEO') ? `data:${media.mime};base64,${media.b64}` : null} />}</Phone>
        <p className="muted small">Marketing templates cost more and need opt-in. Utility templates must be about something the person already asked for or bought. Meta can move a template to Marketing if the wording reads like an offer.</p></div>
    </div>
  </Modal>;
}

function SendTest({ t, close }: { t: any; close: () => void }) {
  const [to, setTo] = useState(''); const [params, setParams] = useState<string[]>(t.variable_names.map(() => '')); const { busy, run } = useAction();
  return <Modal title={`Send "${t.name}"`} onClose={close} footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || to.trim().length < 10 || params.some((p) => !p.trim())} onClick={() => void run(async () => { await api.post(`/api/engage/templates/${t.id}/send`, { to, params }); close(); }, 'Sent.')}>Send</button></>}>
    <Field label="To (with country code)"><input className="input" inputMode="tel" placeholder="+91 98765 43210" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
    {params.map((p, i) => <Field key={i} label={`Value {{${i + 1}}}`}><input className="input" value={p} onChange={(e) => { const c = [...params]; c[i] = e.target.value; setParams(c); }} /></Field>)}
    <p className="muted small">Numbers that opted out are refused.</p>
  </Modal>;
}
