import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import type { Step } from './engine.js';

/**
 * Phase 33: a bot "form" step published as a native WhatsApp form (a Meta "Flow"): one screen with all the fields and a submit button.
 * Publishing creates the Flow on the WhatsApp Business Account, uploads its JSON and publishes it. A published Flow cannot be changed,
 * so publishing again after an edit makes a new one. The answers come back as one message (nfm_reply), handled by the bot engine.
 */
type FormStep = Extract<Step, { type: 'form' }>;

/** The Flow JSON for one form step. Every field's answer is returned under its key; choices return the option index. */
export function flowJson(s: FormStep) {
  const field = (f: FormStep['fields'][number]) => {
    const label = f.label.slice(0, 20); const base = { name: f.key, label, required: f.required };
    if (f.kind === 'choice') return { type: 'Dropdown', ...base, 'data-source': f.options.map((o, k) => ({ id: String(k), title: o.slice(0, 30) })) };
    if (f.kind === 'date') return { type: 'DatePicker', ...base };
    const input = f.kind === 'email' ? 'email' : f.kind === 'phone' ? 'phone' : f.kind === 'number' || f.kind === 'grade' ? 'number' : 'text';
    return { type: 'TextInput', ...base, 'input-type': input, ...(f.kind === 'grade' ? { 'helper-text': '1 to 12' } : {}) };
  };
  return {
    version: '6.0',
    screens: [{
      id: 'FORM', title: (s.name || 'Your details').slice(0, 30), terminal: true, success: true, data: {},
      layout: { type: 'SingleColumnLayout', children: [{ type: 'Form', name: 'form', children: [
        { type: 'TextBody', text: s.text.replace(/\{[a-z_]+\}/g, '').trim().slice(0, 4000) || 'Please fill in:' },
        ...s.fields.map(field),
        { type: 'Footer', label: s.button.slice(0, 30), 'on-click-action': { name: 'complete', payload: Object.fromEntries(s.fields.map((f) => [f.key, `\${form.${f.key}}`])) } },
      ] }] },
    }],
  };
}

type Graph = (url: string, init: RequestInit) => Promise<Response>;
let graph: Graph = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
/** Tests swap the Graph API; production never calls this. */
export function setGraphFetch(f: Graph | null) { graph = f ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) })); }
export const formsConfigured = () => !!(env.META_WA_TOKEN && env.META_WABA_ID);

export class FormPublishError extends Error {}
/** Creates, uploads and publishes the form. Returns the Meta Flow id. */
export async function publishForm(s: FormStep, name: string): Promise<string> {
  if (!formsConfigured()) throw new FormPublishError('Publishing WhatsApp forms needs META_WA_TOKEN and META_WABA_ID on the server.');
  const base = `${env.META_API_BASE}/${env.META_API_VERSION}`; const auth = { Authorization: `Bearer ${env.META_WA_TOKEN}` };
  const call = async (url: string, init: RequestInit) => {
    const r = await graph(url, { ...init, headers: { ...auth, ...(init.headers ?? {}) } }); const j: any = await r.json().catch(() => null);
    if (!r.ok || j?.error) { logger.warn({ status: r.status, code: j?.error?.code }, 'Meta rejected a WhatsApp form'); throw new FormPublishError(`Meta: ${String(j?.error?.error_user_msg ?? j?.error?.message ?? `HTTP ${r.status}`).replace(env.META_WA_TOKEN ?? '\u0000', '[redacted]').slice(0, 300)}`); }
    return j;
  };
  const created = await call(`${base}/${env.META_WABA_ID}/flows`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: `${name} · ${s.id} · ${Date.now()}`.slice(0, 120), categories: ['LEAD_GENERATION'] }) });
  const flowId = String(created?.id ?? ''); if (!/^\d{5,25}$/.test(flowId)) throw new FormPublishError('Meta did not return a form id.');
  const fd = new FormData();
  fd.append('file', new Blob([JSON.stringify(flowJson(s))], { type: 'application/json' }), 'flow.json'); fd.append('name', 'flow.json'); fd.append('asset_type', 'FLOW_JSON');
  const up = await call(`${base}/${flowId}/assets`, { method: 'POST', body: fd });
  const errs = Array.isArray(up?.validation_errors) ? up.validation_errors : [];
  if (errs.length) throw new FormPublishError(`Meta found a problem in the form: ${String(errs[0]?.message ?? errs[0]?.error ?? 'validation error').slice(0, 200)}`);
  await call(`${base}/${flowId}/publish`, { method: 'POST' });
  return flowId;
}
