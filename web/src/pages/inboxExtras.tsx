import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { Modal, useFetch, useToast } from '../components/ui';
import { whenLabel } from './demoStyle';
import { UrlPreview } from '../components/MediaPreview';
import { WorkshopForm, PAY, WS_STATUS, dayLabel } from './Workshops';

/** Phase 52–53: the team inbox's tools for reaching people met in person. */
const enc = encodeURIComponent;
type Tpl = { id: string; name: string; category: string | null; pinned: boolean; variable_names: string[]; header_media: string | null; url_buttons: { text: string; url: string }[]; preview: string | null };
export type StartRules = { has_permission: boolean; switched_off: boolean; can_start: boolean; daily_cap: number | null; used_today: number };
export const useStartRules = () => useFetch(() => api.get('/api/bots/new-chat/me').then((r) => r.data as StartRules), []);

// ------------------------------------------------------------------ template picker + values (shared by New chat and Schedule)
type TplVals = { id: string; params: string[]; header_url: string; suffix: string[] };
const emptyVals: TplVals = { id: '', params: [], header_url: '', suffix: [] };
export const valsReady = (cur: Tpl | undefined, v: TplVals) => !!cur && v.params.every((p) => p.trim()) && (!cur.header_media || /^https:\/\//i.test(v.header_url.trim())) && v.suffix.every((x) => x.trim());
export const valsBody = (cur: Tpl | undefined, v: TplVals) => ({ template_id: v.id, params: v.params.map((p) => p.trim()), header_url: cur?.header_media ? v.header_url.trim() : null, button_suffix: cur?.url_buttons.length ? v.suffix.map((x) => x.trim()) : null });
function TemplateFields({ list, reload, v, setV, hints }: { list: Tpl[]; reload: () => void; v: TplVals; setV: (v: TplVals) => void; hints: { name?: string; school?: string } }) {
  const cur = list.find((x) => x.id === v.id); const [err, setErr] = useState(''); const toast = useToast();
  useEffect(() => {
    if (!cur) return;
    const guess = (name: string) => (/name/i.test(name) && hints.name ? hints.name.trim() : /school|organi[sz]ation|institut|college/i.test(name) && hints.school ? hints.school.trim() : '');
    setV({ ...v, params: cur.variable_names.map((n, k) => v.params[k] || guess(n)), suffix: cur.url_buttons.map((_, k) => v.suffix[k] ?? '') });
  }, [v.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const pin = async () => { if (!cur) return; setErr(''); try { await api.put(`/api/bots/new-chat/templates/${cur.id}/pin`, { pinned: !cur.pinned }); reload(); toast(cur.pinned ? 'Unpinned.' : 'Pinned: it now shows first.'); } catch (e) { setErr(friendly(e)); } };
  const preview = cur?.preview ? cur.preview.replace(/\{\{(\d+)\}\}/g, (m: string, n: string) => v.params[Number(n) - 1]?.trim() || m) : '';
  if (!list.length) return <div className="rk-alert warn">No approved templates yet. Add one under Engage → Templates and wait for Meta to approve it.</div>;
  return <>
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Template
      <span style={{ display: 'flex', gap: 6 }}>
        <select className="rk-input" value={v.id} onChange={(e) => setV({ ...v, id: e.target.value })}><option value="">Choose a template…</option>
          {list.map((x) => <option key={x.id} value={x.id}>{x.pinned ? '⭐ ' : ''}{x.name}{x.category ? ` · ${x.category.toLowerCase()}` : ''}</option>)}</select>
        {cur && <button type="button" className="rk-btn ghost xs" title={cur.pinned ? 'Unpin' : 'Pin: show it first (up to 3)'} aria-label={cur.pinned ? 'Unpin template' : 'Pin template'} onClick={() => void pin()}>{cur.pinned ? '★' : '☆'}</button>}
      </span></label>
    {err && <div className="rk-alert bad">{err}</div>}
    {cur && <>
      {cur.variable_names.map((n, k) => <label key={k} className="rk-mini" style={{ display: 'grid', gap: 4 }}>{`{{${k + 1}}}`} {n}<input className="rk-input rk-sm" value={v.params[k] ?? ''} maxLength={1000} onChange={(e) => setV({ ...v, params: v.params.map((p, j) => (j === k ? e.target.value : p)) })} /></label>)}
      {cur.header_media && <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Header {cur.header_media} (https link)<input className="rk-input rk-sm" value={v.header_url} placeholder="https://…" onChange={(e) => setV({ ...v, header_url: e.target.value })} /><span className="rk-hint">For example your workshop poster, uploaded somewhere public.</span><UrlPreview url={v.header_url} kind={cur.header_media} /></label>}
      {cur.url_buttons.map((b, k) => <label key={k} className="rk-mini" style={{ display: 'grid', gap: 4 }}>Button “{b.text}”: end of the link<input className="rk-input rk-sm" value={v.suffix[k] ?? ''} placeholder={b.url} onChange={(e) => setV({ ...v, suffix: v.suffix.map((x, j) => (j === k ? e.target.value : x)) })} /></label>)}
      {preview && <div className="rk-note-item" style={{ background: '#d9fdd3', whiteSpace: 'pre-wrap' }}>{preview}</div>}
    </>}
  </>;
}

// ------------------------------------------------------------------ New chat (or a template inside a chat)
/** Message any number. WhatsApp allows only an approved template as the first message; replies then come into the inbox. */
export function NewChat({ close, done, fixed }: { close: () => void; done: (phone: string, created: boolean) => void; fixed?: { phone: string; name: string | null } }) {
  const t = useFetch(() => api.get('/api/bots/new-chat/templates').then((r) => r.data as Tpl[]), []);
  const rules = useStartRules();
  const [f, setF] = useState({ phone: fixed?.phone ?? '', name: fixed?.name ?? '', school: '', consent: false, follow: '' });
  const [v, setV] = useState<TplVals>(emptyVals);
  const [card, setCard] = useState<{ title: string | null; organization: string | null; city: string | null; email: string | null; numbers: { printed: string; e164: string }[] } | null>(null);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(''); const fileRef = useRef<HTMLInputElement>(null);
  const cur = (t.data ?? []).find((x) => x.id === v.id);
  const digits = f.phone.replace(/\D/g, '');
  const phoneOk = !!fixed || (/^\+?\d[\d\s\-().]{7,}$/.test(f.phone.trim()) && (f.phone.trim().startsWith('+') ? digits.length >= 10 && digits.length <= 15 : digits.length === 10 || (digits.length === 12 && digits.startsWith('91')) || (digits.length === 11 && digits.startsWith('0'))));
  const r = rules.data; const atCap = !fixed && !!r && r.daily_cap != null && r.used_today >= r.daily_cap;
  const ready = phoneOk && f.consent && valsReady(cur, v) && !atCap && (fixed || r?.can_start);
  const scan = async (file: File) => { setBusy('scan'); setErr(''); try {
    const d = await api.upload2('/api/bots/new-chat/scan', file);
    setF((x) => ({ ...x, phone: d.numbers[0]?.e164 ?? x.phone, name: d.name ?? x.name, school: d.organization ?? x.school })); setCard(d);
  } catch (e) { setErr(friendly(e)); } finally { setBusy(''); } };
  const send = async () => { setBusy('send'); setErr(''); try {
    const res = await api.post('/api/bots/new-chat', { mode: fixed ? 'existing' : 'new', phone: f.phone, name: f.name.trim() || null, ...valsBody(cur, v), consent: f.consent, follow_up_days: !fixed && f.follow ? Number(f.follow) : null });
    done(res.data.phone, res.data.created); } catch (e) { setErr(friendly(e)); } finally { setBusy(''); } };
  return <Modal title={fixed ? '📨 Send a template' : '✏️ New WhatsApp chat'} onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    {fixed ? <p className="rk-hint" style={{ margin: 0 }}>To <b>{fixed.name || fixed.phone}</b>. Approved templates can be sent at any time; when they reply, the 24-hour window opens again for normal replies.</p> : <>
      <p className="rk-hint" style={{ margin: 0 }}>Message someone who is not in your contacts yet, such as a principal you met today. WhatsApp allows only an approved template as the first message; when they reply, the chat continues here as usual.</p>
      {r && !r.can_start && <div className="rk-alert warn">{r.has_permission ? 'Starting new chats is switched off for you. Ask an admin (Team inbox → ⚙ New chat rules).' : 'Your role cannot start new chats.'}</div>}
      {r?.daily_cap != null && <div className={`rk-alert ${atCap ? 'bad' : 'info'}`} style={{ padding: '6px 10px' }}>{atCap ? `You have started ${r.used_today} new chats today, your daily limit. Try again tomorrow.` : `New chats today: ${r.used_today} of ${r.daily_cap}.`}</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="rk-btn ghost sm" disabled={!!busy} onClick={() => fileRef.current?.click()}>{busy === 'scan' ? 'Reading the card…' : '📷 Scan a visiting card'}</button>
        <input ref={fileRef} type="file" hidden accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (x) void scan(x); }} />
        <span className="rk-hint">Fills in the number and name. Check them before sending; the photo is not kept.</span></div>
      {card && <div className="rk-note-item">📇 From the card: <b>{[f.name, card.title].filter(Boolean).join(', ') || '—'}</b>{card.organization ? ` · ${card.organization}` : ''}{card.city ? ` · ${card.city}` : ''}{card.email ? ` · ${card.email}` : ''}
        {card.numbers.length > 1 && <div style={{ marginTop: 4, display: 'flex', gap: 4, flexWrap: 'wrap' }}>Other numbers: {card.numbers.map((n) => <button key={n.e164} type="button" className="rk-chip grey" onClick={() => setF({ ...f, phone: n.e164 })}>{n.printed}</button>)}</div>}
        {!card.numbers.length && <div className="rk-hint">No mobile number could be read: type it below.</div>}</div>}
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Mobile number<input className="rk-input" type="tel" inputMode="tel" autoFocus value={f.phone} placeholder="98765 43210, or +971 50 123 4567" onChange={(e) => setF({ ...f, phone: e.target.value })} />
        <span className="rk-hint">10 digits for India (+91 is added), or + and the country code.</span></label>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Name (optional)<input className="rk-input" value={f.name} maxLength={80} placeholder="e.g. Mrs. Lakshmi Reddy" onChange={(e) => setF({ ...f, name: e.target.value })} /></label></>}
    {t.data && <TemplateFields list={t.data} reload={t.reload} v={v} setV={setV} hints={{ name: f.name, school: f.school }} />}
    {!fixed && <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>⏰ Remind me if they have not replied in
      <select className="rk-input rk-sm" value={f.follow} onChange={(e) => setF({ ...f, follow: e.target.value })}><option value="">No reminder</option>{[1, 2, 3, 5, 7, 10, 14].map((d) => <option key={d} value={d}>{d} day{d > 1 ? 's' : ''}</option>)}</select>
      <span className="rk-hint">You get a notification and the chat shows in ⏰ Follow up. Nothing is sent to them automatically.</span></label>}
    <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13.5 }}><input type="checkbox" checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} style={{ marginTop: 3 }} /><span>They agreed to get WhatsApp messages from us (for example, they gave us this number for it). Meta requires this; it is saved on the contact.</span></label>
    {err && <div className="rk-alert bad">{err}</div>}
    <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" disabled={!ready || !!busy} onClick={() => void send()}>{busy === 'send' ? 'Sending…' : 'Send'}</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
  </div></Modal>;
}

// ------------------------------------------------------------------ follow-up bar
export function FollowUpBar({ phone, onTemplate, reloadKey }: { phone: string; onTemplate: () => void; reloadKey: unknown }) {
  const f = useFetch(() => api.get(`/api/bots/follow-ups/${enc(phone)}`).then((r) => r.data as { follow_up_at: string; follow_up_state: string; by_user: string } | null), [phone, reloadKey]);
  const toast = useToast();
  if (!f.data) return null;
  const due = f.data.follow_up_state === 'due';
  return <div className={`rk-alert ${due ? 'warn' : 'info'}`} style={{ margin: '8px 0', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
    <span>⏰ {due ? 'Follow-up due: no reply yet.' : `Reminder for ${f.data.by_user} on ${whenLabel(f.data.follow_up_at)} if they have not replied.`}</span>
    {due && <button className="rk-btn primary xs" onClick={onTemplate}>📨 Send a follow-up template</button>}
    <button className="rk-btn ghost xs" onClick={() => void api.post(`/api/bots/follow-ups/${enc(phone)}/done`, {}).then(() => { f.reload(); toast('Follow-up marked done.'); }).catch(() => undefined)}>✓ Mark done</button>
  </div>;
}

// ------------------------------------------------------------------ scheduled messages
export function ScheduleModal({ phone, name, windowOpenUntil, text, close, done }: { phone: string; name: string | null; windowOpenUntil: number | null; text: string; close: () => void; done: () => void }) {
  const t = useFetch(() => api.get('/api/bots/new-chat/templates').then((r) => r.data as Tpl[]), []);
  const canText = !!windowOpenUntil && windowOpenUntil > Date.now() + 120_000;
  const [kind, setKind] = useState<'text' | 'template'>(canText ? 'text' : 'template');
  const pad = (n: number) => String(n).padStart(2, '0');
  const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const [at, setAt] = useState(() => local(new Date(Date.now() + 60 * 60_000)));
  const [body, setBody] = useState(text); const [v, setV] = useState<TplVals>(emptyVals);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const cur = (t.data ?? []).find((x) => x.id === v.id); const when = new Date(at).getTime();
  const late = kind === 'text' && !!windowOpenUntil && when >= windowOpenUntil;
  const ready = when > Date.now() + 60_000 && !late && (kind === 'text' ? !!body.trim() : valsReady(cur, v));
  const save = async () => { setBusy(true); setErr(''); try {
    await api.post(`/api/bots/scheduled/${enc(phone)}`, kind === 'text' ? { kind, body: body.trim(), send_at: new Date(at).toISOString() } : { kind, ...valsBody(cur, v), send_at: new Date(at).toISOString() });
    done(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  return <Modal title="⏰ Schedule a message" onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    <p className="rk-hint" style={{ margin: 0 }}>To <b>{name || phone}</b>. It is checked again when it is due: nothing goes to someone who replied STOP.</p>
    <div className="rk-filters" role="tablist"><button aria-pressed={kind === 'text'} disabled={!canText} onClick={() => setKind('text')}>Message</button><button aria-pressed={kind === 'template'} onClick={() => setKind('template')}>Approved template</button></div>
    {!canText && <p className="rk-hint" style={{ margin: 0 }}>The 24-hour window is closed, so only an approved template can be scheduled.</p>}
    <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Send at<input className="rk-input rk-sm" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>
    {kind === 'text' ? <>
      <textarea className="rk-input" rows={3} value={body} maxLength={4000} placeholder="Good morning! As promised…" onChange={(e) => setBody(e.target.value)} />
      {windowOpenUntil && <span className={late ? 'rk-alert bad' : 'rk-hint'}>{late ? 'That is after the 24-hour window closes' : 'The 24-hour window closes'} at {new Date(windowOpenUntil).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}. A normal message must go before then.</span>}
    </> : t.data && <TemplateFields list={t.data} reload={t.reload} v={v} setV={setV} hints={{ name: name ?? '' }} />}
    {err && <div className="rk-alert bad">{err}</div>}
    <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" disabled={!ready || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Schedule'}</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
  </div></Modal>;
}
const SCHED: Record<string, string> = { scheduled: '⏰ Scheduled', sending: 'Sending…', sent: '✓ Sent', failed: '⚠ Not sent', cancelled: 'Cancelled' };
export function ScheduledList({ phone, reloadKey }: { phone: string; reloadKey: unknown }) {
  const s = useFetch(() => api.get(`/api/bots/scheduled/${enc(phone)}`).then((r) => r.data as any[]), [phone, reloadKey]);
  const [err, setErr] = useState('');
  const rows = (s.data ?? []).filter((x) => x.status !== 'cancelled' && x.status !== 'sent');
  if (!rows.length) return null;
  return <div style={{ display: 'grid', gap: 4, margin: '8px 0' }}>{rows.map((x) => <div key={x.id} className="rk-note-item" style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
    <span><b>{SCHED[x.status]}</b> {whenLabel(x.send_at)} · {x.kind === 'text' ? `“${String(x.body).slice(0, 70)}”` : `template ${x.template}`} <span className="rk-hint">by {x.by_user}</span>{x.error && <span className="rk-hint" style={{ display: 'block', color: 'var(--rk-pink, #d33)' }}>{x.error}</span>}</span>
    {x.status === 'scheduled' && <button className="rk-btn ghost xs" onClick={() => void api.del(`/api/bots/scheduled/item/${x.id}`).then(() => s.reload()).catch((e) => setErr(friendly(e)))}>Cancel</button>}</div>)}
    {err && <div className="rk-alert bad">{err}</div>}</div>;
}

// ------------------------------------------------------------------ hand over with a note
export function HandOver({ c, team, manage, onDone }: { c: any; team: { id: string; full_name: string }[]; manage: boolean; onDone: () => void }) {
  const [to, setTo] = useState<string | null>(null); const [note, setNote] = useState(''); const [err, setErr] = useState(''); const toast = useToast();
  const save = async (userId: string, withNote: string) => { setErr(''); try { await api.put(`/api/bots/inbox/${enc(c.phone)}/assign`, { user_id: userId || null, note: withNote.trim() || null }); toast(userId ? 'Handed over. They have been alerted.' : 'Unassigned.'); setTo(null); setNote(''); onDone(); } catch (e) { setErr(friendly(e)); } };
  return <>
    <select className="rk-input rk-sm" value={to ?? c.assigned_to ?? ''} disabled={!manage} aria-label="Assigned to" onChange={(e) => { const v = e.target.value; if (!v || v === c.assigned_to) { setTo(null); if (!v && c.assigned_to) void save('', ''); } else setTo(v); }}>
      <option value="">Nobody</option>{team.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select>
    {to && <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
      <textarea className="rk-input" rows={2} maxLength={500} placeholder="Note for them (optional), e.g. Met her at the fair, wants the Grade 6–8 workshop" value={note} onChange={(e) => setNote(e.target.value)} />
      <span className="rk-hint">Saved in team notes and sent with their alert. Never sent to the contact.</span>
      <div style={{ display: 'flex', gap: 6 }}><button className="rk-btn primary xs" onClick={() => void save(to, note)}>🤝 Hand over</button><button className="rk-btn ghost xs" onClick={() => { setTo(null); setNote(''); }}>Cancel</button></div></div>}
    {err && <div className="rk-alert bad" style={{ marginTop: 6 }}>{err}</div>}
  </>;
}

// ------------------------------------------------------------------ the school this chat belongs to
export function SchoolCard({ c, manage }: { c: any; manage: boolean }) {
  const s = useFetch(() => api.get(`/api/bots/school/${enc(c.phone)}`).then((r) => r.data as { partner: { id: string; name: string } | null; workshops: any[] }), [c.phone]);
  const schools = useFetch(() => api.get('/api/bots/schools').then((r) => r.data as { id: string; name: string }[]), []);
  const [newName, setNewName] = useState<string | null>(null); const [form, setForm] = useState(false); const [err, setErr] = useState(''); const toast = useToast();
  const link = async (partner_id: string | null) => { setErr(''); try { await api.put(`/api/bots/school/${enc(c.phone)}`, { partner_id }); s.reload(); toast(partner_id ? 'Chat linked to the school.' : 'Unlinked.'); } catch (e) { setErr(friendly(e)); } };
  const create = async () => { const name = (newName ?? '').trim(); if (name.length < 2) return; setErr(''); try {
    const code = `${name.replace(/[^a-z0-9]/gi, '').slice(0, 14).toUpperCase() || 'SCHOOL'}${Math.floor(100 + Math.random() * 900)}`;
    const r = await api.post('/api/demo/partners', { name, code, contact_name: c.name || null, contact_phone: c.phone.startsWith('+91') ? c.phone.slice(3) : null });
    schools.reload(); setNewName(null); await link(r.data.id);
  } catch (e) { setErr(friendly(e)); } };
  if (c.phone.includes(':')) return null;
  return <div className="rk-card" style={{ padding: 14 }}>
    <h3>🏫 School</h3>
    <select className="rk-input rk-sm" aria-label="School" disabled={!manage} value={s.data?.partner?.id ?? ''} onChange={(e) => { if (e.target.value === '__new') setNewName(''); else void link(e.target.value || null); }}>
      <option value="">Not linked</option>{(schools.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}{manage && <option value="__new">+ New partner school…</option>}</select>
    {newName !== null && <form style={{ display: 'flex', gap: 6, marginTop: 6 }} onSubmit={(e) => { e.preventDefault(); void create(); }}><input className="rk-input rk-sm" autoFocus placeholder="School name and town" value={newName} onChange={(e) => setNewName(e.target.value)} /><button className="rk-btn ghost xs" disabled={newName.trim().length < 2}>Add</button></form>}
    <div style={{ display: 'grid', gap: 4, marginTop: 8 }}>{(s.data?.workshops ?? []).map((w) => <Link key={w.id} className="rk-note-item" to={`/workshops?w=${w.id}`} style={{ textDecoration: 'none' }}>
      <b>{w.workshop_date ? dayLabel(w.workshop_date) : 'Date not fixed'}</b> · {WS_STATUS[w.status]} {w.pay_status !== 'none' && <span className="rk-chip grey">{PAY[w.pay_status]}</span>}<div className="meta">{w.school_name}</div></Link>)}
      {s.data && !s.data.workshops.length && <span className="rk-hint">No workshops yet.</span>}</div>
    {manage && <button className="rk-btn ghost xs" style={{ marginTop: 8 }} onClick={() => setForm(true)}>+ New workshop</button>}
    {err && <div className="rk-alert bad" style={{ marginTop: 6 }}>{err}</div>}
    {/* drawn on the page, not inside the scrolling side panel, so nothing in the panel covers it */}
    {form && createPortal(<WorkshopForm init={{ school_name: s.data?.partner?.name ?? '', partner_id: s.data?.partner?.id ?? null, phone: c.phone, contact_name: c.name ?? '' }} close={() => setForm(false)} done={() => { setForm(false); s.reload(); toast('Workshop saved.'); }} />, document.body)}
  </div>;
}

// ------------------------------------------------------------------ results per team member
const SRC: Record<string, [string, string]> = { meta: ['Meta', 'As WhatsApp reported it'], ours: ['Our log', 'Counted from our own records'], estimate: ['Estimate', 'Workshop requests from these numbers after the chat started: they may have come for another reason'] };
export function ResultsModal({ close }: { close: () => void }) {
  const [days, setDays] = useState(30);
  const r = useFetch(() => api.get(`/api/bots/outreach/results?days=${days}`).then((x) => x.data as { people: any[]; sources: Record<string, string> }), [days]);
  const cols: [string, string][] = [['started', 'Chats started'], ['new_contacts', 'New contacts'], ['delivered', 'Delivered'], ['read', 'Read'], ['failed', 'Not delivered'], ['replied', 'Replied'], ['follow_ups_due', 'Follow-ups due'], ['workshops', 'Workshops booked']];
  return <Modal wide title="📊 New chats: results by team member" onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    <div className="rk-filters" role="tablist">{[7, 30, 90].map((d) => <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>Last {d} days</button>)}</div>
    <div style={{ overflowX: 'auto' }}><table className="rk-table"><thead><tr><th>Team member</th>{cols.map(([k, l]) => { const s = SRC[r.data?.sources?.[k] ?? 'ours']!; return <th key={k} title={s[1]}>{l}<div className="rk-hint" style={{ fontWeight: 400 }}>{s[0]}</div></th>; })}</tr></thead>
      <tbody>{(r.data?.people ?? []).map((p) => <tr key={p.user_id}><td>{p.full_name}</td>{cols.map(([k]) => <td key={k}>{p[k]}{k !== 'started' && k !== 'new_contacts' && p.started > 0 && ['delivered', 'read', 'replied', 'workshops'].includes(k) ? <span className="rk-hint"> ({Math.round((p[k] / p.started) * 100)}%)</span> : null}</td>)}</tr>)}
        {r.data && !r.data.people.length && <tr><td colSpan={cols.length + 1} className="rk-hint">No chats started in this period.</td></tr>}</tbody></table></div>
    <p className="rk-hint" style={{ margin: 0 }}><b>Meta</b>: delivered and read as WhatsApp reported them (people who turned off read receipts never show as read). <b>Our log</b>: counted from our own records. <b>Estimate</b>: workshop requests from those numbers after the chat started; they may have come for another reason.</p>
  </div></Modal>;
}

// ------------------------------------------------------------------ who may start chats, daily limit
export function RulesModal({ close }: { close: () => void }) {
  const r = useFetch(() => api.get('/api/bots/new-chat/rules').then((x) => x.data as { daily_cap: number | null; members: { user_id: string; full_name: string; has_permission: boolean; can_start: boolean; daily_cap: number | null; today: number }[] }), []);
  const [cap, setCap] = useState<string>(''); const [m, setM] = useState<Record<string, { can_start: boolean; daily_cap: string }>>({});
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const toast = useToast();
  useEffect(() => { if (r.data) { setCap(r.data.daily_cap == null ? '' : String(r.data.daily_cap)); setM(Object.fromEntries(r.data.members.map((x) => [x.user_id, { can_start: x.can_start, daily_cap: x.daily_cap == null ? '' : String(x.daily_cap) }]))); } }, [r.data]);
  const save = async () => { setBusy(true); setErr(''); try {
    await api.put('/api/bots/new-chat/rules', { daily_cap: cap ? Number(cap) : null, members: Object.entries(m).map(([user_id, x]) => ({ user_id, can_start: x.can_start, daily_cap: x.daily_cap ? Number(x.daily_cap) : null })) });
    toast('Saved.'); close(); } catch (e) { setErr(friendly(e)); } finally { setBusy(false); } };
  return <Modal wide title="⚙ New chat rules" onClose={close}><div className="rkf-admin" style={{ display: 'grid', gap: 10 }}>
    <p className="rk-hint" style={{ margin: 0 }}>Who can start chats with new numbers, and how many a day. A daily limit protects your WhatsApp number's quality rating with Meta. Replying in existing chats is not affected.</p>
    <label className="rk-mini" style={{ display: 'grid', gap: 4, maxWidth: 260 }}>New chats per person per day<input className="rk-input rk-sm" type="number" min={1} max={1000} placeholder="No limit" value={cap} onChange={(e) => setCap(e.target.value)} /></label>
    <table className="rk-table"><thead><tr><th>Team member</th><th>Can start new chats</th><th>Own daily limit</th><th>Today</th></tr></thead><tbody>
      {(r.data?.members ?? []).map((x) => <tr key={x.user_id}><td>{x.full_name}</td>
        <td>{x.has_permission ? <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={m[x.user_id]?.can_start ?? true} onChange={(e) => setM({ ...m, [x.user_id]: { ...m[x.user_id]!, can_start: e.target.checked } })} />{m[x.user_id]?.can_start ? 'Yes' : 'No'}</label> : <span className="rk-hint">Not with their role</span>}</td>
        <td><input className="rk-input rk-sm" style={{ width: 110 }} type="number" min={1} max={1000} placeholder={cap ? `${cap} (all)` : 'No limit'} value={m[x.user_id]?.daily_cap ?? ''} onChange={(e) => setM({ ...m, [x.user_id]: { ...m[x.user_id]!, daily_cap: e.target.value } })} /></td>
        <td>{x.today}</td></tr>)}</tbody></table>
    {err && <div className="rk-alert bad">{err}</div>}
    <div style={{ display: 'flex', gap: 8 }}><button className="rk-btn primary sm" disabled={busy || !r.data} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button><button className="rk-btn ghost sm" onClick={close}>Cancel</button></div>
  </div></Modal>;
}
