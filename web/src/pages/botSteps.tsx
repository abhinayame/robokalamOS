import type { ReactElement } from 'react';
import { api } from '../api';
import { useFetch } from '../components/ui';

/**
 * Phase 41: the bot steps that reach outside the chat (API request, webhook, contact field, team, e-mail, template). Also used by the
 * workflow builder. Secrets are referenced as {{secret.NAME}} and kept on the server (Workflows → Secrets); they are never shown here.
 */
export const NEW_TYPES = ['api_request', 'webhook', 'set_field', 'assign_team', 'email', 'template'] as const;
export const NEW_PALETTE: [string, string, string, string][] = [
  ['api_request', '🔌', 'API request', 'Call another system, save the answer'], ['webhook', '📡', 'Webhook', 'Tell another system (signed)'],
  ['set_field', '✏️', 'Update contact', 'Name, e-mail, city or a custom field'], ['assign_team', '🧑‍🤝‍🧑', 'Assign team', 'Route the chat to a team'],
  ['email', '✉️', 'E-mail', 'To the contact, the assignee or an address'], ['template', '🧾', 'Template', 'Send an approved WhatsApp template'],
];
export const newIntegrationStep = (type: string, id: string, pos: any): any => {
  if (type === 'api_request') return { id, type, name: 'API request', method: 'GET', url: 'https://', headers: [], body: null, save: [], next: null, error_next: null, pos };
  if (type === 'webhook') return { id, type, name: 'Webhook', url: 'https://', sign_with: null, next: null, pos };
  if (type === 'set_field') return { id, type, name: 'Update contact', field: 'name', value: '', next: null, pos };
  if (type === 'assign_team') return { id, type, name: 'Assign team', team_id: '', auto: true, next: null, pos };
  if (type === 'email') return { id, type, name: 'E-mail', to: 'assignee', subject: 'New WhatsApp lead: {name}', body: '{name} ({phone}) needs a reply.', next: null, pos };
  return { id, type, name: 'Template', template_id: '', params: [], next: null, pos };
};
export const integrationPreview = (s: any, names: { teams?: Record<string, string>; templates?: Record<string, string> } = {}): string => {
  switch (s.type) {
    case 'api_request': case 'http': return `${s.method ?? 'POST'} ${short(s.url)}${(s.save ?? []).length ? `\nSaves ${(s.save as any[]).map((x) => `{${x.var}}`).join(', ')}` : ''}`;
    case 'webhook': return `POST ${short(s.url)}${s.sign_with ? '\n🔏 Signed' : ''}`;
    case 'set_field': return `${s.field} = ${s.value || '(empty)'}`;
    case 'assign_team': return `→ ${names.teams?.[s.team_id] ?? 'choose a team'}${s.auto ? ', next free member' : ''}`;
    case 'email': return `To ${s.to === 'assignee' ? 'the assigned person' : s.to === 'contact' ? 'the contact' : s.to}\n${s.subject ?? ''}`;
    case 'template': case 'send_template': return `🧾 ${names.templates?.[s.template_id] ?? 'choose a template'}`;
    default: return '';
  }
};
const short = (u = '') => { try { const x = new URL(u); return `${x.host}${x.pathname.length > 1 ? x.pathname.slice(0, 24) : ''}`; } catch { return u || '(no address)'; } };

export function useRefs() {
  const teams = useFetch(() => api.get('/api/engage/inbox-teams').then((r) => r.data as any[]).catch(() => [] as any[]), []);
  const tpls = useFetch(() => api.get('/api/engage/templates').then((r) => (r.data as any[]).filter((t) => t.meta_status === 'APPROVED' && t.status === 'active')).catch(() => [] as any[]), []);
  return { teams: teams.data ?? [], templates: tpls.data ?? [] };
}

/** The form for one of these steps. `nextSel` draws a "go to" picker; `vars` lists the variables the step may use. */
export function IntegrationFields({ s, upd, build, nextSel, refs, workflow = false }: { s: any; upd: (p: any) => void; build: boolean; nextSel?: (v: string | null | undefined, on: (v: string | null) => void, empty?: string) => ReactElement; refs: { teams: any[]; templates: any[] }; workflow?: boolean }) {
  const dis = !build;
  const http = s.type === 'api_request' || s.type === 'http';
  const tpl = s.type === 'template' || s.type === 'send_template';
  const t = tpl ? refs.templates.find((x) => x.id === s.template_id) : null;
  const need = t ? (t.variable_names?.length ?? 0) : 0;
  return <div style={{ display: 'grid', gap: 6 }}>
    {(http || s.type === 'webhook') && <>
      <div style={{ display: 'flex', gap: 6 }}>
        {http && <select className="rk-input rk-sm" style={{ width: 92 }} value={s.method} disabled={dis} onChange={(e) => upd({ method: e.target.value })} aria-label="Method">{['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => <option key={m}>{m}</option>)}</select>}
        <input className="rk-input rk-sm" style={{ flex: 1 }} value={s.url ?? ''} disabled={dis} placeholder="https://api.example.com/leads?phone={phone}" onChange={(e) => upd({ url: e.target.value.trim() })} aria-label="Address" />
      </div>
      {http && <>
        <b className="rk-mini">Headers</b>
        {(s.headers ?? []).map((h: any, k: number) => <div key={k} style={{ display: 'flex', gap: 6 }}>
          <input className="rk-input rk-sm" style={{ width: 130 }} value={h.name} disabled={dis} placeholder="Authorization" onChange={(e) => upd({ headers: s.headers.map((x: any, j: number) => (j === k ? { ...x, name: e.target.value.replace(/[^A-Za-z0-9-]/g, '') } : x)) })} aria-label="Header name" />
          <input className="rk-input rk-sm" style={{ flex: 1 }} value={h.value} disabled={dis} placeholder="Bearer {{secret.CRM_TOKEN}}" onChange={(e) => upd({ headers: s.headers.map((x: any, j: number) => (j === k ? { ...x, value: e.target.value } : x)) })} aria-label="Header value" />
          {build && <button className="rk-x" onClick={() => upd({ headers: s.headers.filter((_: any, j: number) => j !== k) })} aria-label="Remove header">×</button>}</div>)}
        {build && (s.headers ?? []).length < 10 && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => upd({ headers: [...(s.headers ?? []), { name: '', value: '' }] })}>+ Header</button>}
        {s.method !== 'GET' && s.method !== 'DELETE' && <textarea className="rk-input" rows={3} value={s.body ?? ''} disabled={dis} placeholder={'{"phone": "{phone}", "name": "{name}"}  (empty: sends all answers as JSON)'} onChange={(e) => upd({ body: e.target.value || null })} aria-label="Body" />}
        <b className="rk-mini">Save from the answer</b>
        {(s.save ?? []).map((x: any, k: number) => <div key={k} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input className="rk-input rk-sm" style={{ flex: 1 }} value={x.path} disabled={dis} placeholder="lead.owner.name" onChange={(e) => upd({ save: s.save.map((y: any, j: number) => (j === k ? { ...y, path: e.target.value } : y)) })} aria-label="Path in the answer" />
          <span className="rk-mini">as</span>
          <input className="rk-input rk-sm" style={{ width: 110 }} value={x.var} disabled={dis} placeholder="owner" onChange={(e) => upd({ save: s.save.map((y: any, j: number) => (j === k ? { ...y, var: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') } : y)) })} aria-label="Variable" />
          {build && <button className="rk-x" onClick={() => upd({ save: s.save.filter((_: any, j: number) => j !== k) })} aria-label="Remove">×</button>}</div>)}
        {build && (s.save ?? []).length < 10 && <button className="rk-btn ghost xs" style={{ justifySelf: 'start' }} onClick={() => upd({ save: [...(s.save ?? []), { var: '', path: '' }] })}>+ Save a value</button>}
      </>}
      {(s.type === 'webhook' || workflow) && <label className="rk-mini">Sign with secret <input className="rk-input rk-sm" style={{ width: 140 }} value={s.sign_with ?? ''} disabled={dis} placeholder="(optional)" onChange={(e) => upd({ sign_with: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') || null })} /></label>}
      <p className="rk-hint">Only public https:// addresses. 10 second limit. Use {'{{secret.NAME}}'} in headers for keys (add them under Workflows → Secrets). {s.type === 'webhook' ? 'Sends the answers so far as JSON; with a secret, adds X-Robokalam-Signature (HMAC-SHA256 of "timestamp.body").' : 'A failed call goes to "If it fails" when set.'}</p>
      {http && nextSel && <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span className="rk-mini" style={{ whiteSpace: 'nowrap' }}>If it fails →</span>{nextSel(s.error_next, (v) => upd({ error_next: v }), workflow ? '⛔ Stop (dead-letter list)' : 'Carry on as normal')}</div>}
    </>}
    {s.type === 'set_field' && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      <select className="rk-input rk-sm" style={{ width: 150 }} value={s.field.startsWith('custom.') ? 'custom' : s.field} disabled={dis} onChange={(e) => upd({ field: e.target.value === 'custom' ? 'custom.field' : e.target.value })} aria-label="Field">
        <option value="name">Name</option><option value="email">E-mail</option><option value="city">City</option><option value="custom">Custom field…</option></select>
      {s.field.startsWith('custom.') && <input className="rk-input rk-sm" style={{ width: 130 }} value={s.field.slice(7)} disabled={dis} placeholder="field key" onChange={(e) => upd({ field: `custom.${e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_')}` })} aria-label="Custom field key" />}
      <input className="rk-input rk-sm" style={{ flex: 1, minWidth: 140 }} value={s.value} disabled={dis} placeholder="{child_name}" onChange={(e) => upd({ value: e.target.value })} aria-label="Value" /></div>}
    {s.type === 'assign_team' && <>
      <select className="rk-input rk-sm" value={s.team_id ?? ''} disabled={dis} onChange={(e) => upd({ team_id: e.target.value })} aria-label="Team"><option value="">Choose a team…</option>{refs.teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      <label className="rk-mini"><input type="checkbox" checked={!!s.auto} disabled={dis} onChange={(e) => upd({ auto: e.target.checked })} /> Also assign to the team member with the fewest open chats</label>
      {!refs.teams.length && <p className="rk-hint">No teams yet: add them under WhatsApp Engage → Teams.</p>}</>}
    {s.type === 'email' && <>
      <select className="rk-input rk-sm" value={['contact', 'assignee'].includes(s.to) ? s.to : 'address'} disabled={dis} onChange={(e) => upd({ to: e.target.value === 'address' ? '' : e.target.value })} aria-label="Send to">
        <option value="assignee">The person the chat is assigned to</option><option value="contact">The contact (their saved e-mail)</option><option value="address">An address…</option></select>
      {!['contact', 'assignee'].includes(s.to) && <input className="rk-input rk-sm" type="email" value={s.to} disabled={dis} placeholder="sales@yourcompany.com" onChange={(e) => upd({ to: e.target.value.trim() })} aria-label="E-mail address" />}
      <input className="rk-input rk-sm" value={s.subject} disabled={dis} placeholder="Subject" onChange={(e) => upd({ subject: e.target.value })} aria-label="Subject" />
      <textarea className="rk-input" rows={3} value={s.body} disabled={dis} onChange={(e) => upd({ body: e.target.value })} aria-label="E-mail text" /></>}
    {tpl && <>
      <select className="rk-input rk-sm" value={s.template_id ?? ''} disabled={dis} onChange={(e) => upd({ template_id: e.target.value, params: [] })} aria-label="Template"><option value="">Choose an approved template…</option>{refs.templates.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.category} · {x.language}</option>)}</select>
      {!refs.templates.length && <p className="rk-hint">No approved templates you can use. Templates are managed under WhatsApp Engage → Templates.</p>}
      {t && <p className="rk-hint" style={{ whiteSpace: 'pre-wrap' }}>{t.body_preview}</p>}
      {Array.from({ length: need }, (_, k) => { const p = s.params?.[k] ?? { type: 'text', value: '' }; const setP = (x: any) => { const all = [...(s.params ?? [])]; while (all.length < need) all.push({ type: 'text', value: '' }); all[k] = { ...p, ...x }; upd({ params: all.slice(0, need) }); };
        return <div key={k} style={{ display: 'flex', gap: 6, alignItems: 'center' }}><code>{`{{${k + 1}}}`}</code>
          <select className="rk-input rk-sm" style={{ width: 110 }} value={p.type} disabled={dis} onChange={(e) => setP({ type: e.target.value })}><option value="text">Text</option><option value="var">Variable</option></select>
          <input className="rk-input rk-sm" style={{ flex: 1 }} value={p.value} disabled={dis} placeholder={p.type === 'var' ? (workflow ? 'contact.first_name' : 'child_name') : 'Text, may use {name}'} onChange={(e) => setP({ value: e.target.value })} /></div>; })}
      <p className="rk-hint">Templates can be sent any time (outside the 24-hour window too) to people who have not opted out. {workflow ? 'A failed send goes to "If it fails" when set.' : ''}</p>
      {workflow && nextSel && <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span className="rk-mini" style={{ whiteSpace: 'nowrap' }}>If it fails →</span>{nextSel(s.error_next, (v) => upd({ error_next: v }), '⛔ Stop (dead-letter list)')}</div>}</>}
  </div>;
}
