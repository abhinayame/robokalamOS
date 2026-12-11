import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { aiConfigured, runAi } from '../../lib/ai.js';
import { audit } from '../../lib/audit.js';
import { badRequest } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';
import { ungroundedNumbers } from './agents.js';

/**
 * Phase 51: features other WhatsApp platforms offer, done within Meta's rules.
 *  - Quiet hours: marketing campaigns do not send at night; sending waits and continues in the morning.
 *  - Frequency cap: at most N marketing campaign messages to one person in D days (the organization's own rule).
 *  - Meta's marketing limit: when Meta declines a marketing message to someone (error 131049, Meta's limit on how many marketing
 *    messages one person gets), that person is left out of marketing campaigns for a rest period. We never retry around it.
 *  - Satisfaction survey: "How did we do?" with three buttons when a chat is resolved, only while the 24-hour window is open.
 *  - AI template writer: a first draft of a template. Prices, dates and offers are left as {{n}} placeholders; it is never sent
 *    by itself: the person edits it and submits it to Meta for review as usual.
 */
export const sendRulesRouter = Router();
const read = requirePerm('engage:read'); const admin = requirePerm('engage:manage'); const manage = requirePerm('comms:campaign');

// ------------------------------------------------------------------ settings
export type EngageSettings = { quiet_on: boolean; quiet_from: string; quiet_to: string; quiet_tz: string; freq_cap: number | null; freq_days: number; meta_rest_days: number; csat_on: boolean; csat_question: string | null };
export const DEFAULT_SETTINGS: EngageSettings = { quiet_on: false, quiet_from: '21:00', quiet_to: '09:00', quiet_tz: 'Asia/Kolkata', freq_cap: null, freq_days: 7, meta_rest_days: 7, csat_on: false, csat_question: null };
export const DEFAULT_CSAT_QUESTION = 'Thanks for chatting with us. How did we do?';

export async function settingsOf(orgId: string): Promise<EngageSettings> {
  const r = await queryOne(`SELECT * FROM wa_engage_settings WHERE org_id = $1`, [orgId]);
  if (!r) return { ...DEFAULT_SETTINGS };
  return { quiet_on: !!r.quiet_on, quiet_from: r.quiet_from, quiet_to: r.quiet_to, quiet_tz: r.quiet_tz, freq_cap: r.freq_cap == null ? null : Number(r.freq_cap), freq_days: Number(r.freq_days), meta_rest_days: Number(r.meta_rest_days), csat_on: !!r.csat_on, csat_question: r.csat_question ?? null };
}
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 21:00.');
const validTz = (tz: string) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
const settingsBody = z.object({
  quiet_on: z.boolean(), quiet_from: hhmm, quiet_to: hhmm, quiet_tz: z.string().trim().min(3).max(40).refine(validTz, 'Unknown time zone.'),
  freq_cap: z.number().int().min(1).max(50).nullable(), freq_days: z.number().int().min(1).max(60), meta_rest_days: z.number().int().min(1).max(60),
  csat_on: z.boolean(), csat_question: z.string().trim().max(300).nullable().optional(),
}).refine((b) => !b.quiet_on || b.quiet_from !== b.quiet_to, { message: 'Quiet hours need a different start and end.', path: ['quiet_to'] });

sendRulesRouter.get('/send-settings', read, wrap(async (req, res) => ok(res, { ...(await settingsOf(orgIdOf(req))), default_csat_question: DEFAULT_CSAT_QUESTION })));
sendRulesRouter.put('/send-settings', admin, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(settingsBody, req.body); const prev = await settingsOf(orgId);
  await exec(`INSERT INTO wa_engage_settings (org_id, quiet_on, quiet_from, quiet_to, quiet_tz, freq_cap, freq_days, meta_rest_days, csat_on, csat_question, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON DUPLICATE KEY UPDATE quiet_on = VALUES(quiet_on), quiet_from = VALUES(quiet_from), quiet_to = VALUES(quiet_to), quiet_tz = VALUES(quiet_tz), freq_cap = VALUES(freq_cap), freq_days = VALUES(freq_days),
        meta_rest_days = VALUES(meta_rest_days), csat_on = VALUES(csat_on), csat_question = VALUES(csat_question), updated_by = VALUES(updated_by)`,
    [orgId, b.quiet_on ? 1 : 0, b.quiet_from, b.quiet_to, b.quiet_tz, b.freq_cap, b.freq_days, b.meta_rest_days, b.csat_on ? 1 : 0, b.csat_question || null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.send_settings_saved', entityType: 'wa_engage_settings', entityId: orgId, previous: prev, next: b, req });
  ok(res, await settingsOf(orgId));
}));

// ------------------------------------------------------------------ quiet hours
const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Whether `now` falls in the quiet hours (which may run past midnight, e.g. 21:00 to 09:00) in the organization's time zone. */
export function inQuietHours(s: Pick<EngageSettings, 'quiet_on' | 'quiet_from' | 'quiet_to' | 'quiet_tz'>, now = new Date()): boolean {
  if (!s.quiet_on || s.quiet_from === s.quiet_to) return false;
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: s.quiet_tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const m = Number(f.find((p) => p.type === 'hour')!.value) * 60 + Number(f.find((p) => p.type === 'minute')!.value);
  const a = minutesOf(s.quiet_from); const b = minutesOf(s.quiet_to);
  return a < b ? m >= a && m < b : m >= a || m < b;
}

// ------------------------------------------------------------------ who should not get marketing right now
export const isMarketing = (category: string | null | undefined) => String(category ?? '').toUpperCase() === 'MARKETING';
/**
 * People who should not get another marketing campaign message now: those who reached the organization's frequency cap, and those
 * Meta recently declined a marketing message to (131049). Counted over the organization's marketing campaigns only.
 */
export async function restingPhones(orgId: string, s?: EngageSettings) {
  const st = s ?? (await settingsOf(orgId));
  const cap = new Set<string>(); const meta = new Set<string>();
  if (st.freq_cap) {
    for (const r of await query(`SELECT r.phone FROM wa_campaign_recipients r JOIN wa_campaigns c ON c.id = r.campaign_id JOIN whatsapp_templates t ON t.id = c.template_id
        WHERE r.org_id = $1 AND UPPER(t.category) = 'MARKETING' AND r.status IN ('sent','delivered','read') AND r.sent_at > DATE_SUB(NOW(3), INTERVAL ${st.freq_days} DAY)
        GROUP BY r.phone HAVING COUNT(*) >= $2`, [orgId, st.freq_cap])) cap.add(r.phone);
  }
  for (const r of await query(`SELECT DISTINCT r.phone FROM wa_campaign_recipients r JOIN wa_campaigns c ON c.id = r.campaign_id JOIN whatsapp_templates t ON t.id = c.template_id
      WHERE r.org_id = $1 AND UPPER(t.category) = 'MARKETING' AND r.status = 'failed' AND r.error LIKE '%131049%' AND COALESCE(r.sent_at, r.claimed_at) > DATE_SUB(NOW(3), INTERVAL ${st.meta_rest_days} DAY)`, [orgId])) meta.add(r.phone);
  return { cap, meta, settings: st };
}

// ------------------------------------------------------------------ satisfaction survey (CSAT)
const SCORES: Record<number, string> = { 3: '😀 Great', 2: '🙂 Okay', 1: '🙁 Not good' };
/**
 * When a chat is resolved: ask "How did we do?" with three buttons. Only when switched on, only on WhatsApp, only while the 24-hour
 * window is open (a free-form message is not allowed after it), never to an opted-out number, and at most once a day per person.
 */
export async function askCsat(orgId: string, phone: string, resolvedBy: string | null): Promise<{ asked: boolean; reason?: string }> {
  const s = await settingsOf(orgId); if (!s.csat_on) return { asked: false, reason: 'off' };
  if (!/^\+\d{10,15}$/.test(phone)) return { asked: false, reason: 'not_whatsapp' };
  const c = await queryOne(`SELECT last_in_at, assigned_to FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  if (!c?.last_in_at || new Date(c.last_in_at).getTime() < Date.now() - 24 * 3600_000) return { asked: false, reason: 'window_closed' };
  if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone])) return { asked: false, reason: 'opted_out' };
  if (await queryOne(`SELECT 1 AS x FROM wa_csat WHERE org_id = $1 AND phone = $2 AND asked_at > DATE_SUB(NOW(3), INTERVAL 24 HOUR)`, [orgId, phone])) return { asked: false, reason: 'asked_recently' };
  const { sessionReplies } = await import('../comms/aisensy.js'); if (!sessionReplies()) return { asked: false, reason: 'not_configured' };
  const id = newId();
  await exec(`INSERT INTO wa_csat (id, org_id, phone, agent_id, resolved_by) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, phone, c.assigned_to ?? resolvedBy, resolvedBy]);
  const { send } = await import('../bots/runtime.js');
  const r = await send(phone, { type: 'buttons', body: s.csat_question || DEFAULT_CSAT_QUESTION, buttons: [3, 2, 1].map((n) => ({ id: `csat:${id}:${n}`, title: SCORES[n]! })) }, { orgId, userId: resolvedBy });
  if (!r.ok) { await exec(`DELETE FROM wa_csat WHERE id = $1`, [id]); logger.warn({ code: r.code }, 'satisfaction survey not sent'); return { asked: false, reason: 'send_failed' }; }
  return { asked: true };
}
/** A tap on one of the survey buttons. Returns true when it was a survey answer (handled here, not by the bots). */
export async function answerCsat(phone: string, replyId: string, orgHint: string | null): Promise<boolean> {
  const m = /^csat:([0-9a-f-]{36}):([123])$/.exec(replyId); if (!m) return false;
  const row = await queryOne(`SELECT id, org_id, answered_at FROM wa_csat WHERE id = $1 AND phone = $2`, [m[1], phone]);
  if (!row || (orgHint && row.org_id !== orgHint)) return false;
  const score = Number(m[2]);
  // the latest answer counts if they tap again within a day
  await exec(`UPDATE wa_csat SET score = $2, answered_at = NOW(3) WHERE id = $1 AND asked_at > DATE_SUB(NOW(3), INTERVAL 7 DAY)`, [row.id, score]);
  // shown in the chat, but it does not reopen a resolved chat
  await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body) VALUES ($1,$2,'in',$3)`, [row.org_id, phone, `[survey answer] ${SCORES[score]}`]);
  await exec(`UPDATE wa_contacts SET last_in_at = NOW(3) WHERE org_id = $1 AND phone = $2`, [row.org_id, phone]);
  if (!row.answered_at) {
    const { send } = await import('../bots/runtime.js');
    await send(phone, { type: 'text', text: score === 1 ? 'Thank you for telling us. We are sorry it was not better. A team member will look at this chat.' : 'Thank you for your feedback!' }, { orgId: row.org_id });
    if (score === 1) await exec(`UPDATE wa_contacts SET conv_status = 'open', resolved_at = NULL WHERE org_id = $1 AND phone = $2`, [row.org_id, phone]);   // a poor score goes back to the team
  }
  return true;
}
sendRulesRouter.get('/csat', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), req.query);
  const w = `s.org_id = $1 AND s.asked_at > DATE_SUB(NOW(3), INTERVAL ${q.days} DAY)`;
  const tot = await queryOne(`SELECT COUNT(*) AS asked, SUM(score IS NOT NULL) AS answered, SUM(score = 3) AS great, SUM(score = 2) AS okay, SUM(score = 1) AS poor FROM wa_csat s WHERE ${w}`, [orgId]);
  const by = await query(`SELECT s.agent_id, u.full_name, COUNT(*) AS asked, SUM(score IS NOT NULL) AS answered, SUM(score = 3) AS great, SUM(score = 2) AS okay, SUM(score = 1) AS poor
      FROM wa_csat s LEFT JOIN users u ON u.id = s.agent_id WHERE ${w} GROUP BY s.agent_id, u.full_name ORDER BY answered DESC, asked DESC LIMIT 100`, [orgId]);
  const recent = await query(`SELECT s.phone, c.name, s.score, s.answered_at, u.full_name AS agent FROM wa_csat s LEFT JOIN wa_contacts c ON c.org_id = s.org_id AND c.phone = s.phone LEFT JOIN users u ON u.id = s.agent_id
      WHERE ${w} AND s.score IS NOT NULL ORDER BY s.answered_at DESC LIMIT 20`, [orgId]);
  const shape = (r: any) => { const answered = Number(r?.answered ?? 0); const great = Number(r?.great ?? 0); return { asked: Number(r?.asked ?? 0), answered, great, okay: Number(r?.okay ?? 0), poor: Number(r?.poor ?? 0), satisfied_pct: answered ? Math.round((great / answered) * 100) : null }; };
  ok(res, { days: q.days, total: shape(tot), by_agent: by.map((r: any) => ({ agent_id: r.agent_id, name: r.full_name ?? 'Not assigned', ...shape(r) })), recent,
    note: 'Satisfied = answered "Great". Only people who answered are counted in the percentage.' });
}));

// ------------------------------------------------------------------ AI template writer
const draftBody = z.object({
  goal: z.string().trim().min(10, 'Say in a sentence what the message is for.').max(600),
  category: z.enum(['MARKETING', 'UTILITY']).default('MARKETING'),
  language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/).default('en'),
  tone: z.enum(['friendly', 'formal', 'short']).default('friendly'),
  facts: z.string().trim().max(1500).nullish(),
});
const draftSchema = z.object({
  name: z.string().max(80), body: z.string().max(1100), footer: z.string().max(80).nullish(),
  variables: z.array(z.object({ meaning: z.string().max(80), example: z.string().max(120) })).max(10),
  quick_replies: z.array(z.string().max(30)).max(3).nullish(),
});
const LANGS: Record<string, string> = { en: 'English', hi: 'Hindi', te: 'Telugu', ta: 'Tamil', kn: 'Kannada', ml: 'Malayalam', mr: 'Marathi', bn: 'Bengali', gu: 'Gujarati' };
const DRAFT_SYSTEM = `You write first drafts of WhatsApp message templates that a business will submit to Meta for approval.
Rules:
- Use {{1}}, {{2}} … (in order, starting at 1) for anything that changes per person or per send: the person's name, dates, times, amounts, prices, discounts, links, codes, course or batch names.
- Never invent prices, discounts, dates, offers, deadlines, policies or results. A number may appear only if it is in the facts you are given; otherwise use a placeholder.
- Do not start or end the body with a placeholder, and never put two placeholders next to each other (Meta rejects these).
- Body at most 600 characters, plain text, at most 2 emojis, no ALL CAPS shouting, no misleading urgency.
- MARKETING: end with a gentle call to action. UTILITY: only information about something the person already asked for or bought; no promotion.
- name: lowercase letters, digits and _ only, at most 40 characters, describing the message (e.g. weekend_workshop_invite).
- variables: one entry per placeholder in order, with what it means and a realistic sample value (samples are only for Meta's review).
- footer (optional, at most 60 characters): for MARKETING suggest "Reply STOP to opt out".
- quick_replies (optional): up to 3 short button labels, each at most 20 characters.
Reply only with JSON matching the schema.`;
/** Checks a draft against Meta's template rules so the person sees problems before submitting. */
export function checkDraft(d: z.infer<typeof draftSchema>, facts: string[]) {
  const problems: string[] = []; const warnings: string[] = [];
  const nums = [...d.body.matchAll(/\{\{(\d+)\}\}/g)].map((x) => Number(x[1]));
  const max = nums.length ? Math.max(...nums) : 0;
  for (let i = 1; i <= max; i++) if (!nums.includes(i)) problems.push(`Placeholder {{${i}}} is missing; they must run 1, 2, 3 … without gaps.`);
  if (max !== d.variables.length) problems.push(`The draft has ${max} placeholder(s) but ${d.variables.length} sample value(s).`);
  if (/^\s*\{\{\d+\}\}/.test(d.body) || /\{\{\d+\}\}[\s.!]*$/.test(d.body)) problems.push('Meta rejects a body that starts or ends with a placeholder.');
  if (/\}\}\s*\{\{/.test(d.body)) problems.push('Two placeholders are next to each other; Meta rejects this.');
  if (d.body.length > 1024) problems.push('The body is longer than Meta allows (1024 characters).');
  const loose = ungroundedNumbers(d.body.replace(/\{\{\d+\}\}/g, ''), facts);
  if (loose.length) warnings.push(`Check these numbers; they were not in what you gave: ${loose.join(', ')}. Replace them with a placeholder or the real value.`);
  return { problems, warnings };
}
sendRulesRouter.post('/templates/ai-draft', manage, limit('template ai draft', 30), wrap(async (req, res) => {
  const b = parse(draftBody, req.body);
  if (!aiConfigured()) throw badRequest('The AI writer needs ANTHROPIC_API_KEY set on the server.');
  const lang = LANGS[b.language.slice(0, 2)] ?? b.language;
  const out = await runAi({ system: DRAFT_SYSTEM, schema: draftSchema, maxTokens: 900,
    user: `Category: ${b.category}\nLanguage: ${lang} (write the body in this language)\nTone: ${b.tone}\nWhat the message is for: ${b.goal}\nFacts you may use (nothing else): ${b.facts || '(none)'}` });
  if (!out) throw badRequest('The AI writer could not write a draft just now. Try again, or write the template yourself.');
  const name = out.name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'new_template';
  const footer = out.footer ? out.footer.trim().slice(0, 60) : null;
  const quick = (out.quick_replies ?? []).map((x) => x.trim().slice(0, 20)).filter(Boolean).slice(0, 3);
  const draft = { ...out, name, footer, quick_replies: quick, body: out.body.trim() };
  const check = checkDraft(draft, [b.goal, b.facts ?? '']);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'engage.template_ai_draft', entityType: 'whatsapp_template', entityId: name, next: { category: b.category, language: b.language }, req });
  ok(res, { draft: { name, category: b.category, language: b.language, body: draft.body, footer, variables: draft.variables, quick_replies: quick }, ...check,
    note: 'A first draft written by AI. Read it, change anything that is not right, then submit it to Meta for review.' });
}));
