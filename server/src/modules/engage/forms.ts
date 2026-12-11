import { Router } from 'express';
import { z } from 'zod';
import { exec, query, queryOne } from '../../db/pool.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';
import { emit } from './workflows.js';

/**
 * Phase 43: WhatsApp forms (Meta Flows published from a bot's form step, Phase 33). Every submitted form is kept exactly as answered,
 * listed per form, exportable as CSV, and raised as the "form.submitted" event for workflows and outgoing webhooks.
 */
export const formsRouter = Router();
const read = requirePerm('engage:read');
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };

/** The bot form step with this id, among the organization's bots (live or draft). */
async function findStep(orgId: string, stepId: string) {
  for (const f of await query(`SELECT id, name, definition, draft_definition FROM wa_flows WHERE org_id = $1`, [orgId])) {
    for (const d of [f.definition, f.draft_definition]) { const s = j<any>(d, {})?.steps?.find?.((x: any) => x?.id === stepId && x?.type === 'form'); if (s) return { flowId: f.id as string, flow: f.name as string, step: s }; }
  }
  return null;
}
export async function recordForm(orgId: string, phone: string, replyId: string, text: string) {
  try {
    const stepId = replyId.slice(5, 45); let data: Record<string, unknown>; try { data = JSON.parse(text); } catch { return; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    delete data.flow_token;
    const found = await findStep(orgId, stepId);
    const name = found ? `${found.flow} · ${found.step.name || 'Form'}` : 'Form';
    // choice fields come back as the option's index: keep the option text as well
    if (found) for (const f of found.step.fields ?? []) if (f.kind === 'choice' && data[f.key] != null && f.options?.[Number(data[f.key])] != null) data[f.key] = f.options[Number(data[f.key])];
    await saveForm(orgId, phone, found?.flowId ?? null, stepId, name, data);
  } catch (e) { logger.warn({ err: e }, 'form response not recorded'); }
}
/** Keep one set of answers (from a native form, or a bot form answered field by field in the chat) and raise "form.submitted". */
export async function saveForm(orgId: string, phone: string, flowId: string | null, stepId: string, name: string, data: Record<string, unknown>) {
  await exec(`INSERT INTO wa_form_responses (org_id, phone, flow_id, step_id, form_name, data) VALUES ($1,$2,$3,$4,$5,$6)`, [orgId, phone, flowId, stepId.slice(0, 40), name.slice(0, 120), JSON.stringify(data).slice(0, 16000)]);
  await emit(orgId, 'form.submitted', phone, { form: name, step_id: stepId, ...Object.fromEntries(Object.entries(data).slice(0, 30).map(([k, v]) => [k, String(v).slice(0, 300)])) });
}

/** The forms that have answers, with counts. */
formsRouter.get('/form-responses', read, wrap(async (req, res) => {
  const q = parse(z.object({ step_id: z.string().max(40).optional(), page: z.coerce.number().int().min(1).default(1) }), req.query); const orgId = orgIdOf(req);
  const forms = await query(`SELECT step_id, MAX(form_name) AS form_name, COUNT(*) AS responses, MAX(created_at) AS last_at FROM wa_form_responses WHERE org_id = $1 GROUP BY step_id ORDER BY last_at DESC`, [orgId]);
  const step = q.step_id ?? forms[0]?.step_id;
  const rows = step ? await query(`SELECT r.id, r.phone, c.name, r.data, r.created_at FROM wa_form_responses r LEFT JOIN wa_contacts c ON c.org_id = r.org_id AND c.phone = r.phone WHERE r.org_id = $1 AND r.step_id = $2 ORDER BY r.id DESC LIMIT 100 OFFSET ${(q.page - 1) * 100}`, [orgId, step]) : [];
  const found = step ? await findStep(orgId, step) : null;
  const keys = found?.step.fields?.map((f: any) => ({ key: f.key, label: f.label })) ?? [...new Set(rows.flatMap((r: any) => Object.keys(j(r.data, {}))))].map((k) => ({ key: k, label: k }));
  ok(res, { forms: forms.map((f: any) => ({ ...f, responses: Number(f.responses) })), step_id: step ?? null, fields: keys, rows: rows.map((r: any) => ({ ...r, data: j(r.data, {}) })) });
}));
const csvCell = (v: unknown) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
formsRouter.get('/form-responses/export', read, wrap(async (req, res) => {
  const q = parse(z.object({ step_id: z.string().min(1).max(40) }), req.query); const orgId = orgIdOf(req);
  const rows = await query(`SELECT r.phone, c.name, r.data, r.created_at FROM wa_form_responses r LEFT JOIN wa_contacts c ON c.org_id = r.org_id AND c.phone = r.phone WHERE r.org_id = $1 AND r.step_id = $2 ORDER BY r.id LIMIT 50000`, [orgId, q.step_id]);
  const found = await findStep(orgId, q.step_id);
  const keys: string[] = found?.step.fields?.map((f: any) => f.key) ?? [...new Set(rows.flatMap((r: any) => Object.keys(j(r.data, {}))))];
  const labels = found?.step.fields?.map((f: any) => f.label) ?? keys;
  const lines = [['Submitted at', 'Phone', 'Name', ...labels].map(csvCell).join(','), ...rows.map((r: any) => { const d = j<Record<string, unknown>>(r.data, {}); return [new Date(r.created_at).toISOString(), r.phone, r.name ?? '', ...keys.map((k) => d[k] ?? '')].map(csvCell).join(','); })];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="form-responses-${q.step_id}.csv"`);
  res.send(`﻿${lines.join('\r\n')}\r\n`);
}));
