import crypto from 'node:crypto';
import { exec, query, queryOne } from '../../db/pool.js';
import { callOut, OutboundError, pick } from '../../lib/outbound.js';
import { open } from './secrets.js';
import { publish } from './events.js';

/**
 * Phase 41: the steps bots and workflows share: call another system's API (or send it a webhook), update a contact, put a chat with a
 * team, send an e-mail, send a WhatsApp template. Each returns {ok, retriable, error} instead of throwing, so the caller decides whether to
 * retry, branch or stop. Secrets ({{secret.NAME}}) are filled in only here, on the server, and never logged.
 */
export type StepResult = { ok: true; saved?: Record<string, string>; detail?: string } | { ok: false; retriable: boolean; error: string };
const KEY = /(?<!\{)\{([a-z_][a-z0-9_.]*)\}(?!\})/gi;   // {name}, but not {{secret.NAME}}
/** {name}, {email}, {child_name}, {contact.city}, {event.label} … from the variables; unknown ones become empty. */
export const fillVars = (t: string, vars: Record<string, string>, enc?: (s: string) => string) => t.replace(KEY, (_m, k: string) => { const v = vars[k] ?? vars[k.toLowerCase()] ?? ''; return enc ? enc(v) : v; });

async function secrets(orgId: string) {
  const m = new Map<string, string>();
  for (const r of await query(`SELECT name, value_enc FROM wf_secrets WHERE org_id = $1`, [orgId])) { const v = open(r.value_enc); if (v != null) m.set(String(r.name).toUpperCase(), v); }
  return m;
}
export interface HttpSpec { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; headers?: { name: string; value: string }[]; body?: string | null; save?: { var: string; path: string }[]; sign_with?: string | null }
/** One API request. The address and body take {variables}; headers may use {{secret.NAME}}. A POST with no body sends the variables as JSON. */
export async function httpStep(orgId: string, s: HttpSpec, vars: Record<string, string>): Promise<StepResult> {
  const sec = await secrets(orgId);
  const missing: string[] = [];
  const withSecrets = (v: string) => v.replace(/\{\{secret\.([A-Za-z0-9_]{1,40})\}\}/g, (_m, n: string) => { const x = sec.get(n.toUpperCase()); if (x == null) missing.push(n); return x ?? ''; });
  const headers: Record<string, string> = {};
  for (const h of s.headers ?? []) { if (!/^[A-Za-z0-9-]{1,60}$/.test(h.name) || /^(host|content-length|connection|transfer-encoding)$/i.test(h.name)) return { ok: false, retriable: false, error: `The header "${h.name}" cannot be set.` }; headers[h.name] = withSecrets(fillVars(h.value, vars)).replace(/[\r\n]/g, ''); }
  if (missing.length) return { ok: false, retriable: false, error: `No secret called ${missing[0]}. Add it under Workflows → Secrets.` };
  const url = fillVars(s.url, vars, encodeURIComponent);
  const publicVars = Object.fromEntries(Object.entries(vars).filter(([k]) => !k.startsWith('_')));
  const body = s.method === 'GET' || s.method === 'DELETE' ? undefined : s.body ? fillVars(s.body, vars, (v) => JSON.stringify(v).slice(1, -1)) : JSON.stringify(publicVars);
  if (body !== undefined && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
  if (s.sign_with) {
    const key = sec.get(s.sign_with.toUpperCase()); if (!key) return { ok: false, retriable: false, error: `No secret called ${s.sign_with} to sign with.` };
    const ts = String(Math.floor(Date.now() / 1000));
    headers['X-Robokalam-Timestamp'] = ts; headers['X-Robokalam-Signature'] = `sha256=${crypto.createHmac('sha256', key).update(`${ts}.${body ?? ''}`).digest('hex')}`;
  }
  try {
    const r = await callOut(url, { method: s.method, headers, body });
    if (!r.ok) return { ok: false, retriable: r.status === 429 || r.status >= 500, error: `${s.method} ${new URL(url).host} answered ${r.status}` };
    const saved: Record<string, string> = {};
    for (const x of s.save ?? []) { const v = pick(r.json, x.path); saved[x.var] = v == null ? '' : typeof v === 'object' ? JSON.stringify(v).slice(0, 1000) : String(v).slice(0, 1000); }
    saved.http_status = String(r.status);
    return { ok: true, saved, detail: `${s.method} ${new URL(url).host} → ${r.status} in ${r.ms} ms` };
  } catch (e) {
    if (e instanceof OutboundError) return { ok: false, retriable: e.retriable, error: e.message };
    return { ok: false, retriable: true, error: 'The request failed.' };
  }
}

const CONTACT_FIELD = /^(name|email|city|custom\.[a-z][a-z0-9_]{0,39})$/;
/** Updates one contact field (name, email, city or a custom field). Values are checked by the field's type. */
export async function setContactField(orgId: string, phone: string, field: string, value: string): Promise<StepResult> {
  if (!CONTACT_FIELD.test(field)) return { ok: false, retriable: false, error: `Unknown contact field "${field}".` };
  const v = value.trim().slice(0, 200);
  if (field === 'email' && v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return { ok: false, retriable: false, error: `"${v}" is not an e-mail address.` };
  await exec(`INSERT IGNORE INTO wa_contacts (org_id, phone, channel, source) VALUES ($1,$2,'whatsapp','workflow')`, [orgId, phone]);
  if (!field.startsWith('custom.')) { await exec(`UPDATE wa_contacts SET ${field} = $3 WHERE org_id = $1 AND phone = $2`, [orgId, phone, v || null]); return { ok: true, detail: `${field} = ${v || '(empty)'}` }; }
  const key = field.slice(7);
  const f = await queryOne(`SELECT type, options FROM wa_contact_fields WHERE org_id = $1 AND field_key = $2`, [orgId, key]);
  if (!f) return { ok: false, retriable: false, error: `There is no custom field "${key}".` };
  let val: unknown = v || null;
  if (v && f.type === 'number') { const n = Number(v); if (!Number.isFinite(n)) return { ok: false, retriable: false, error: `"${v}" is not a number.` }; val = n; }
  if (v && f.type === 'yesno') val = /^(y|yes|true|1|haan|అవును)$/i.test(v);
  if (v && f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return { ok: false, retriable: false, error: `"${v}" is not a date (YYYY-MM-DD).` };
  if (v && f.type === 'select') { const opts = (typeof f.options === 'string' ? JSON.parse(f.options) : f.options) ?? []; const hit = opts.find((o: string) => o.toLowerCase() === v.toLowerCase()); if (!hit) return { ok: false, retriable: false, error: `"${v}" is not one of the choices.` }; val = hit; }
  await exec(`UPDATE wa_contacts SET custom = JSON_SET(COALESCE(custom, JSON_OBJECT()), $3, CAST($4 AS JSON)) WHERE org_id = $1 AND phone = $2`, [orgId, phone, `$.${key}`, JSON.stringify(val)]);
  return { ok: true, detail: `${key} = ${String(val)}` };
}

/** Adds and removes labels (the inbox labels). Emits contact.label_added for each new one. */
export async function changeLabels(orgId: string, phone: string, add: string[], remove: string[]): Promise<StepResult> {
  const c = await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  const have: string[] = (typeof c?.labels === 'string' ? JSON.parse(c.labels || '[]') : c?.labels) ?? [];
  const lower = new Set(have.map((l) => l.toLowerCase()));
  const added = add.map((l) => l.trim().slice(0, 30)).filter((l) => l && !lower.has(l.toLowerCase()));
  const next = [...have.filter((l) => !remove.some((r) => r.toLowerCase() === l.toLowerCase())), ...added].slice(0, 20);
  if (!c) await exec(`INSERT INTO wa_contacts (org_id, phone, channel, source, labels) VALUES ($1,$2,'whatsapp','workflow',$3)`, [orgId, phone, JSON.stringify(next)]);
  else await exec(`UPDATE wa_contacts SET labels = $3 WHERE org_id = $1 AND phone = $2`, [orgId, phone, JSON.stringify(next)]);
  const { emit } = await import('./workflows.js');
  for (const l of added) await emit(orgId, 'contact.label_added', phone, { label: l });
  publish(orgId, { type: 'chat', phone, detail: 'labels' });
  return { ok: true, detail: `labels: ${next.join(', ') || 'none'}` };
}

/** Puts the chat with a team; with auto, also with its available member who has the fewest open chats. */
export async function assignTeam(orgId: string, phone: string, teamId: string, auto: boolean): Promise<StepResult> {
  const t = await queryOne(`SELECT id, name FROM inbox_teams WHERE id = $1 AND org_id = $2`, [teamId, orgId]);
  if (!t) return { ok: false, retriable: false, error: 'That team no longer exists.' };
  await exec(`UPDATE wa_contacts SET team_id = $3 WHERE org_id = $1 AND phone = $2`, [orgId, phone, t.id]);
  let who = '';
  if (auto) { const { nextAgent, assign } = await import('../bots/runtime.js'); const a = await nextAgent(orgId, t.id); if (a) { await assign(orgId, phone, a, { why: `Routed to ${t.name}` }); who = ' and assigned'; } }
  publish(orgId, { type: 'chat', phone, detail: 'team' });
  return { ok: true, detail: `team ${t.name}${who}` };
}

/** E-mail to the contact (their saved e-mail), to whoever the chat is assigned to, or to a fixed address. */
export async function emailStep(orgId: string, phone: string, s: { to: string; subject: string; body: string }, vars: Record<string, string>): Promise<StepResult> {
  let to = s.to.trim();
  if (to === 'contact') to = (await queryOne(`SELECT email FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]))?.email ?? '';
  else if (to === 'assignee') to = (await queryOne(`SELECT u.email FROM wa_contacts c JOIN users u ON u.id = c.assigned_to WHERE c.org_id = $1 AND c.phone = $2`, [orgId, phone]))?.email ?? '';
  if (!to) return { ok: false, retriable: false, error: s.to === 'contact' ? 'The contact has no e-mail address.' : 'Nobody is assigned to the chat.' };
  const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name, brand_color FROM organizations WHERE id = $1`, [orgId]);
  const { queueMessage } = await import('../email/outbox.js');
  const id = await queueMessage({ orgId, orgName: org?.name ?? 'Robokalam', color: org?.brand_color ?? undefined, to, subject: fillVars(s.subject, vars).slice(0, 200), paragraphs: fillVars(s.body, vars).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).slice(0, 20), category: s.to === 'assignee' ? 'transactional' : 'notification' });
  return id ? { ok: true, detail: `e-mail queued to ${to.replace(/^(.).*(@.*)$/, '$1…$2')}` } : { ok: false, retriable: false, error: 'The address is not valid or has unsubscribed.' };
}

export type TplParam = { type: 'text' | 'var'; value: string };
export async function templateStep(orgId: string, phone: string, templateId: string, params: TplParam[], vars: Record<string, string>): Promise<StepResult> {
  const { sendTemplateTo } = await import('./campaigns.js');
  const r = await sendTemplateTo(orgId, phone, templateId, params.map((p) => (p.type === 'var' ? vars[p.value] ?? '' : fillVars(p.value, vars))));
  return r.ok ? { ok: true, detail: `template sent (${r.providerId ?? 'no id'})` } : { ok: false, retriable: r.retriable, error: `${r.code}: ${r.message}` };
}
