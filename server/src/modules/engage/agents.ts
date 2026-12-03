import express, { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { DocError, chunk, docxText, htmlText, pdfText } from '../../lib/doctext.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { callLlm, PROVIDERS, type Provider } from '../../lib/llm.js';
import { logger } from '../../lib/logger.js';
import { callOut, OutboundError } from '../../lib/outbound.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { currentCtx } from './context.js';
import { hint, open, seal } from './secrets.js';
import { within } from '../billing/plans.js';

/**
 * Phase 42: AI agents for WhatsApp. An agent (per number, or a default for all numbers) answers a customer's question only from the
 * organization's knowledge base (FAQs, text, web pages, PDF and Word files), found with MySQL full-text search. The model must cite the
 * passages it used and say how sure it is. The answer is sent only if it is answerable from the passages, the confidence is at or above
 * the agent's threshold, every citation is real, and every number in it (prices, dates, times, phone numbers) appears in the cited
 * passages. Otherwise the chat goes to a person. The agent never confirms orders, payments or anything it cannot see. Replies follow the
 * customer's language (English, Hindi, Telugu, Urdu) when the agent allows it. Every call is metered (tokens, outcome, reason).
 */
export const agentsRouter = Router();
const read = requirePerm('engage:read'); const manage = requireAnyPerm('engage:manage', 'engage:support');
const uuid = z.string().uuid();
const LANGS = ['en', 'hi', 'te', 'ur'] as const; type Lang = (typeof LANGS)[number];
const LANG_NAME: Record<Lang, string> = { en: 'English', hi: 'Hindi', te: 'Telugu', ur: 'Urdu' };
const HANDOVER: Record<Lang, string> = {
  en: 'Thanks for your message! Let me connect you with someone from our team who can help. They will reply here shortly.',
  hi: 'आपके संदेश के लिए धन्यवाद! मैं आपको हमारी टीम से जोड़ रहा हूँ। वे जल्द ही यहाँ जवाब देंगे।',
  te: 'మీ సందేశానికి ధన్యవాదాలు! మా టీమ్‌లో ఒకరు త్వరలో ఇక్కడ మీకు సమాధానం ఇస్తారు.',
  ur: 'آپ کے پیغام کا شکریہ! میں آپ کو ہماری ٹیم سے جوڑ رہا ہوں۔ وہ جلد یہاں جواب دیں گے۔',
};
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };

/** The language of a message from its script (Latin text counts as English). */
export function detectLanguage(text: string): Lang {
  const letters = [...text].filter((c) => /\p{L}/u.test(c)); if (!letters.length) return 'en';
  const n = (re: RegExp) => letters.filter((c) => re.test(c)).length;
  const te = n(/[ఀ-౿]/u); const hi = n(/[ऀ-ॿ]/u); const ur = n(/[؀-ۿݐ-ݿ]/u);
  const best = Math.max(te, hi, ur); if (best < letters.length / 3) return 'en';
  return best === te ? 'te' : best === hi ? 'hi' : 'ur';
}

// ------------------------------------------------------------------ keys
const ENV_KEY: Record<Provider, () => string | undefined> = { claude: () => env.ANTHROPIC_API_KEY, openai: () => env.OPENAI_API_KEY, gemini: () => (env as any).GEMINI_API_KEY };
async function keyFor(orgId: string, provider: Provider): Promise<string | null> {
  const r = await queryOne(`SELECT key_enc FROM ai_provider_keys WHERE org_id = $1 AND provider = $2`, [orgId, provider]);
  return (r ? open(r.key_enc) : null) ?? ENV_KEY[provider]() ?? null;
}

// ------------------------------------------------------------------ retrieval
const STOP = new Set('the a an and or of to in on for is are was be it this that with what when where how which who your you our can do does i me my we please tell about have has from at by'.split(' '));
export async function retrieve(orgId: string, agentId: string | null, question: string, k = 6) {
  const scope = `s.org_id = $1 AND s.status = 'ready' AND (s.agent_id IS NULL OR s.agent_id = $2)`;
  let rows = await query(`SELECT c.id, c.heading, c.body, s.title, MATCH(c.heading, c.body) AGAINST ($3 IN NATURAL LANGUAGE MODE) AS score
      FROM kb_chunks c JOIN kb_sources s ON s.id = c.source_id WHERE ${scope} AND MATCH(c.heading, c.body) AGAINST ($3 IN NATURAL LANGUAGE MODE) ORDER BY score DESC LIMIT ${k}`, [orgId, agentId, question.slice(0, 500)]);
  if (!rows.length) {   // short words, or scripts the full-text parser splits differently: fall back to plain matching on the longest words
    const words = [...new Set(question.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w)))].sort((a, b) => b.length - a.length).slice(0, 4);
    if (words.length) rows = await query(`SELECT c.id, c.heading, c.body, s.title, 0 AS score FROM kb_chunks c JOIN kb_sources s ON s.id = c.source_id WHERE ${scope} AND (${words.map((_, i) => `c.body LIKE $${i + 3}`).join(' OR ')}) LIMIT ${k}`, [orgId, agentId, ...words.map((w) => `%${w}%`)]);
  }
  return rows.map((r: any) => ({ id: Number(r.id), title: r.heading || r.title, body: String(r.body) }));
}

// ------------------------------------------------------------------ answering
const answerSchema = z.object({
  answerable: z.boolean().describe('true only if the excerpts contain the answer'),
  answer: z.string().describe('the reply to send, in the requested language; empty if not answerable'),
  confidence: z.number().describe('0 to 1: how sure you are that the answer is fully supported by the excerpts'),
  citations: z.array(z.number().int()).describe('numbers of the excerpts the answer uses'),
});
const RULES = `You answer customers on WhatsApp for a business, using ONLY the numbered knowledge excerpts you are given.
Rules:
- If the excerpts do not clearly contain the answer, set answerable to false and leave answer empty. Do not guess.
- Never invent or estimate prices, fees, discounts, product details, stock, delivery dates, order status, payment status or confirmations, refunds, or business policies. Use such facts only exactly as written in the excerpts.
- You cannot see orders, payments, bookings or accounts. If asked to check, confirm or change one, set answerable to false.
- Cite every excerpt you used in citations. Copy numbers (amounts, dates, times, phone numbers) exactly as the excerpts write them.
- Keep the answer short and friendly (at most about 80 words), plain text suitable for WhatsApp, in the language you are asked to use.
- Set confidence honestly: below 0.5 if any part is uncertain.`;
const digits = (s: string) => (s.match(/\d[\d,.:/]*\d|\d/g) ?? []).map((x) => x.replace(/[,]/g, '').replace(/[.:]$/, ''));
/** Every number in the answer must appear in the cited passages (so a price or date can only come from the knowledge). */
export function ungroundedNumbers(answer: string, cited: string[]): string[] {
  const pool = new Set(cited.flatMap(digits)); const poolText = cited.join(' ').replace(/,/g, '');
  return digits(answer).filter((n) => n.length >= 2 && !pool.has(n) && !poolText.includes(n));
}

export type AgentRow = { id: string; org_id: string; name: string; provider: Provider; model: string; instructions: string | null; languages: Lang[]; confidence_threshold: number; handover_message: string | null; monthly_answer_limit: number | null };
export interface AgentOutcome { outcome: 'answered' | 'handover' | 'error'; reason: string | null; answer: string | null; language: Lang; confidence: number | null; citations: { id: number; title: string; body: string }[]; usage: { input: number; output: number }; ms: number }
const shapeAgent = (r: any): AgentRow => ({ ...r, languages: j<Lang[]>(r.languages, ['en']), confidence_threshold: Number(r.confidence_threshold), active: !!r.active } as any);

export async function answerQuestion(agent: AgentRow, question: string, opts: { phone?: string | null; kind?: 'answer' | 'test' } = {}): Promise<AgentOutcome> {
  const detected = detectLanguage(question); const lang: Lang = agent.languages.includes(detected) ? detected : agent.languages[0] ?? 'en';
  const base = { language: lang, citations: [] as AgentOutcome['citations'], usage: { input: 0, output: 0 }, ms: 0, confidence: null as number | null, answer: null as string | null };
  const done = async (o: AgentOutcome) => {
    await exec(`INSERT INTO ai_usage (org_id, agent_id, provider, model, kind, phone, question, outcome, reason, confidence, language, input_tokens, output_tokens, ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [agent.org_id, agent.id, agent.provider, agent.model, opts.kind ?? 'answer', opts.phone ?? null, question.slice(0, 500), o.outcome, o.reason, o.confidence == null ? null : Math.max(0, Math.min(1, o.confidence)), o.language, o.usage.input, o.usage.output, o.ms]).catch((e) => logger.warn({ err: e }, 'AI usage not recorded'));
    return o;
  };
  if (agent.monthly_answer_limit != null && (opts.kind ?? 'answer') === 'answer') {
    const used = Number((await queryOne(`SELECT COUNT(*) AS n FROM ai_usage WHERE agent_id = $1 AND kind = 'answer' AND created_at >= DATE_FORMAT(NOW(), '%Y-%m-01')`, [agent.id]))?.n ?? 0);
    if (used >= agent.monthly_answer_limit) return done({ ...base, outcome: 'handover', reason: 'limit' });
  }
  const passages = await retrieve(agent.org_id, agent.id, question);
  if (!passages.length) return done({ ...base, outcome: 'handover', reason: 'not_in_knowledge' });
  const apiKey = await keyFor(agent.org_id, agent.provider);
  if (!apiKey) return done({ ...base, outcome: 'error', reason: 'no_key' });
  const system = `${RULES}\n\nAbout this business and how to reply (from the business; facts still come only from the excerpts):\n${(agent.instructions ?? '').slice(0, 3000) || '(none)'}`;
  const user = `Knowledge excerpts:\n${passages.map((p, i) => `[${i + 1}] ${p.title ? `${p.title}: ` : ''}${p.body}`).join('\n\n')}\n\nReply in ${LANG_NAME[lang]}.\nCustomer's message:\n${question.slice(0, 1000)}`;
  const r = await callLlm({ provider: agent.provider, model: agent.model, apiKey, system, user, schema: answerSchema, maxTokens: 1500 });
  const o = { ...base, usage: r.usage, ms: r.ms };
  if (!r.data) return done({ ...o, outcome: r.refused ? 'handover' : 'error', reason: r.refused ? 'refused' : 'provider_error', answer: r.error ?? null });
  const cited = [...new Set(r.data.citations)].filter((n) => n >= 1 && n <= passages.length).map((n) => passages[n - 1]!);
  const out = { ...o, confidence: r.data.confidence, citations: cited, answer: r.data.answer.trim() || null };
  if (!r.data.answerable || !out.answer) return done({ ...out, outcome: 'handover', reason: 'not_in_knowledge' });
  if (r.data.confidence < agent.confidence_threshold) return done({ ...out, outcome: 'handover', reason: 'low_confidence' });
  if (!cited.length) return done({ ...out, outcome: 'handover', reason: 'no_citation' });
  if (ungroundedNumbers(out.answer, cited.map((c) => `${c.title} ${c.body}`)).length) return done({ ...out, outcome: 'handover', reason: 'ungrounded' });
  return done({ ...out, outcome: 'answered', reason: null, answer: out.answer.slice(0, 1500) });
}

/** For an incoming WhatsApp message nothing else answered: the number's agent (or the default one) answers or hands over. */
export async function agentHandle(o: { id: string; name: string }, phone: string, text: string): Promise<boolean> {
  const t = text.trim(); if (!t || t === '[media]' || t.length > 1000) return false;
  const conn = currentCtx().connectionId ?? null;
  const a = await queryOne(`SELECT * FROM ai_agents WHERE org_id = $1 AND active = TRUE AND (connection_id = $2 OR connection_id IS NULL) ORDER BY connection_id IS NULL LIMIT 1`, [o.id, conn]);
  if (!a) return false;
  const agent = shapeAgent(a);
  const today = Number((await queryOne(`SELECT COUNT(*) AS n FROM ai_usage WHERE agent_id = $1 AND phone = $2 AND outcome = 'answered' AND created_at > DATE_SUB(NOW(3), INTERVAL 1 DAY)`, [agent.id, phone]))?.n ?? 0);
  const planOk = today >= 15 || await within(o.id, 'ai_answers');   // Phase 44: over the plan's monthly AI answers, the team takes over (no model call)
  const res = today >= 15 ? { outcome: 'handover' as const, reason: 'chat_limit', answer: null, language: detectLanguage(t) }
    : !planOk ? { outcome: 'handover' as const, reason: 'plan_limit', answer: null, language: detectLanguage(t) } : await answerQuestion(agent, t, { phone });
  const bots = await import('../bots/runtime.js');
  if (res.outcome === 'answered' && res.answer) { await bots.send(phone, { type: 'text', text: res.answer }, { orgId: o.id }); return true; }
  if (res.outcome === 'error') return false;            // no key or the provider failed: the normal flow (fallback bot, team) carries on
  await bots.send(phone, { type: 'text', text: agent.handover_message?.trim() || HANDOVER[res.language] }, { orgId: o.id });
  await bots.handOff(o as any, phone, `AI agent ${agent.name}: ${res.reason}`);
  return true;
}

// ------------------------------------------------------------------ knowledge ingestion
async function saveSource(orgId: string, s: { agent_id: string | null; kind: string; title: string; url?: string | null }, text: string, userId: string, sections?: { heading: string | null; body: string }[]) {
  const pieces = sections ?? chunk(text).map((b) => ({ heading: null, body: b }));
  if (!pieces.length) throw badRequest('No text was found.');
  if (pieces.length > 2000) throw badRequest('This source is too large (more than 2000 passages). Split it up.');
  const id = newId();
  await tx(async (db) => {
    await exec(`INSERT INTO kb_sources (id, org_id, agent_id, kind, title, url, status, chars, chunks, created_by) VALUES ($1,$2,$3,$4,$5,$6,'ready',$7,$8,$9)`, [id, orgId, s.agent_id, s.kind, s.title.slice(0, 200), s.url ?? null, text.length, pieces.length, userId], db);
    for (let i = 0; i < pieces.length; i++) await exec(`INSERT INTO kb_chunks (source_id, org_id, ord, heading, body) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, i, pieces[i]!.heading?.slice(0, 200) ?? null, pieces[i]!.body.slice(0, 4000)], db);
  });
  return { id, chunks: pieces.length, chars: text.length };
}
async function ownAgentOrNull(orgId: string, agentId: string | null | undefined) { if (!agentId) return null; if (!(await queryOne(`SELECT 1 AS x FROM ai_agents WHERE id = $1 AND org_id = $2`, [agentId, orgId]))) throw badRequest('Unknown agent.'); return agentId; }
async function fetchPage(url: string) {
  try {
    const r = await callOut(url, { method: 'GET', headers: { Accept: 'text/html,text/plain' } });
    if (r.status >= 300 && r.status < 400) throw badRequest('That address redirects. Use the final address.');
    if (!r.ok) throw badRequest(`The page answered ${r.status}.`);
    const h = /<html|<body|<p\b/i.test(r.text) ? htmlText(r.text) : { title: null, text: r.text.trim() };
    if (h.text.length < 40) throw badRequest('No readable text was found on that page.');
    return h;
  } catch (e) { if (e instanceof OutboundError) throw badRequest(e.message); throw e; }
}

// ------------------------------------------------------------------ API: agents
const agentBody = z.object({
  name: z.string().trim().min(2).max(80), connection_id: uuid.nullable().default(null), provider: z.enum(['claude', 'openai', 'gemini']).default('claude'),
  model: z.string().trim().regex(/^[A-Za-z0-9._:/-]{2,80}$/, 'Enter the model name exactly as the provider writes it.'),
  instructions: z.string().trim().max(3000).nullish(), languages: z.array(z.enum(LANGS)).min(1, 'Pick at least one language.').max(4),
  confidence_threshold: z.number().min(0.3).max(0.99).default(0.7), handover_message: z.string().trim().max(500).nullish(), monthly_answer_limit: z.number().int().min(1).max(1_000_000).nullish(), active: z.boolean().default(false),
});
async function checkAgent(orgId: string, b: z.infer<typeof agentBody>, self: string | null) {
  if (b.connection_id && !(await queryOne(`SELECT 1 AS x FROM wa_connections WHERE id = $1 AND org_id = $2`, [b.connection_id, orgId]))) throw badRequest('Unknown WhatsApp number.');
  if (b.active) {
    const clash = await queryOne(`SELECT name FROM ai_agents WHERE org_id = $1 AND active = TRUE AND id <> $2 AND ${b.connection_id ? 'connection_id = $3' : 'connection_id IS NULL'}`, b.connection_id ? [orgId, self ?? '', b.connection_id] : [orgId, self ?? '']);
    if (clash) throw conflict(`"${clash.name}" is already the live agent for ${b.connection_id ? 'this number' : 'all numbers'}. Switch it off first.`, 'AGENT_CLASH');
  }
}
agentsRouter.get('/ai-agents', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT a.*, w.label AS number_label, (SELECT COUNT(*) FROM kb_sources s WHERE s.org_id = a.org_id AND (s.agent_id IS NULL OR s.agent_id = a.id)) AS sources,
      (SELECT COUNT(*) FROM ai_usage u WHERE u.agent_id = a.id AND u.kind = 'answer' AND u.created_at >= DATE_FORMAT(NOW(), '%Y-%m-01')) AS month_calls,
      (SELECT COUNT(*) FROM ai_usage u WHERE u.agent_id = a.id AND u.kind = 'answer' AND u.outcome = 'answered' AND u.created_at >= DATE_FORMAT(NOW(), '%Y-%m-01')) AS month_answered
      FROM ai_agents a LEFT JOIN wa_connections w ON w.id = a.connection_id WHERE a.org_id = $1 ORDER BY a.active DESC, a.name`, [orgId]);
  const keys = await keyStatus(orgId);
  ok(res, rows.map((r: any) => ({ ...shapeAgent(r), number_label: r.number_label, sources: Number(r.sources), month_calls: Number(r.month_calls), month_answered: Number(r.month_answered), key_ready: !!keys.find((k) => k.provider === r.provider)?.source })));
}));
agentsRouter.post('/ai-agents', manage, wrap(async (req, res) => {
  const b = parse(agentBody, req.body); const orgId = orgIdOf(req); await checkAgent(orgId, b, null); const id = newId();
  await exec(`INSERT INTO ai_agents (id, org_id, name, connection_id, provider, model, instructions, languages, confidence_threshold, handover_message, monthly_answer_limit, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [id, orgId, b.name, b.connection_id, b.provider, b.model, b.instructions ?? null, JSON.stringify(b.languages), b.confidence_threshold, b.handover_message ?? null, b.monthly_answer_limit ?? null, b.active, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.ai_agent_created', entityType: 'ai_agent', entityId: id, next: { name: b.name, provider: b.provider, model: b.model, active: b.active }, req });
  ok(res, { id }, undefined, 201);
}));
async function ownAgent(req: any) { const a = await queryOne(`SELECT * FROM ai_agents WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!a) throw notFound('Agent'); return shapeAgent(a) as AgentRow & { active: boolean; connection_id: string | null }; }
agentsRouter.get('/ai-agents/:id', read, wrap(async (req, res) => ok(res, await ownAgent(req))));
agentsRouter.put('/ai-agents/:id', manage, wrap(async (req, res) => {
  const a = await ownAgent(req); const b = parse(agentBody, req.body); await checkAgent(a.org_id, b, a.id);
  await exec(`UPDATE ai_agents SET name = $2, connection_id = $3, provider = $4, model = $5, instructions = $6, languages = $7, confidence_threshold = $8, handover_message = $9, monthly_answer_limit = $10, active = $11 WHERE id = $1`,
    [a.id, b.name, b.connection_id, b.provider, b.model, b.instructions ?? null, JSON.stringify(b.languages), b.confidence_threshold, b.handover_message ?? null, b.monthly_answer_limit ?? null, b.active]);
  await audit({ orgId: a.org_id, actor: req.user, action: 'engage.ai_agent_updated', entityType: 'ai_agent', entityId: a.id, next: { provider: b.provider, model: b.model, active: b.active, threshold: b.confidence_threshold }, req });
  ok(res, { saved: true });
}));
agentsRouter.delete('/ai-agents/:id', manage, wrap(async (req, res) => {
  const a = await ownAgent(req); if (a.active) throw conflict('Switch the agent off before deleting it.', 'ACTIVE');
  await exec(`DELETE FROM ai_agents WHERE id = $1`, [a.id]);
  await audit({ orgId: a.org_id, actor: req.user, action: 'engage.ai_agent_deleted', entityType: 'ai_agent', entityId: a.id, next: { name: a.name }, req });
  ok(res, { deleted: true });
}));
/** Ask the agent a question without sending anything: shows the answer (or why it would hand over), the passages used and the tokens. */
agentsRouter.post('/ai-agents/:id/test', manage, limit('ai test', 30), wrap(async (req, res) => {
  const a = await ownAgent(req); const b = parse(z.object({ question: z.string().trim().min(2).max(1000) }), req.body);
  ok(res, await answerQuestion(a, b.question, { kind: 'test' }));
}));

// ------------------------------------------------------------------ API: knowledge
agentsRouter.get('/ai-sources', read, wrap(async (req, res) => {
  const q = parse(z.object({ agent_id: uuid.optional() }), req.query); const p: unknown[] = [orgIdOf(req)]; let w = 's.org_id = $1';
  if (q.agent_id) { p.push(q.agent_id); w += ` AND (s.agent_id IS NULL OR s.agent_id = $2)`; }
  ok(res, await query(`SELECT s.id, s.agent_id, a.name AS agent, s.kind, s.title, s.url, s.status, s.error, s.chars, s.chunks, s.created_at, s.updated_at FROM kb_sources s LEFT JOIN ai_agents a ON a.id = s.agent_id WHERE ${w} ORDER BY s.created_at DESC`, p));
}));
const sourceBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('faq'), agent_id: uuid.nullish(), title: z.string().trim().min(2).max(200), faqs: z.array(z.object({ q: z.string().trim().min(3).max(500), a: z.string().trim().min(1).max(3000) })).min(1).max(500) }),
  z.object({ kind: z.literal('text'), agent_id: uuid.nullish(), title: z.string().trim().min(2).max(200), text: z.string().trim().min(20, 'Add some text.').max(500_000) }),
  z.object({ kind: z.literal('url'), agent_id: uuid.nullish(), title: z.string().trim().max(200).nullish(), url: z.string().trim().url().max(1000) }),
]);
agentsRouter.post('/ai-sources', manage, limit('kb source', 30), wrap(async (req, res) => {
  const b = parse(sourceBody, req.body); const orgId = orgIdOf(req); const agentId = await ownAgentOrNull(orgId, b.agent_id);
  let out;
  if (b.kind === 'faq') out = await saveSource(orgId, { agent_id: agentId, kind: 'faq', title: b.title }, b.faqs.map((f) => `${f.q}\n${f.a}`).join('\n\n'), req.user!.id, b.faqs.map((f) => ({ heading: f.q, body: `Q: ${f.q}\nA: ${f.a}` })));
  else if (b.kind === 'text') out = await saveSource(orgId, { agent_id: agentId, kind: 'text', title: b.title }, b.text, req.user!.id);
  else { const page = await fetchPage(b.url); out = await saveSource(orgId, { agent_id: agentId, kind: 'url', title: b.title || page.title || new URL(b.url).host, url: b.url }, page.text, req.user!.id); }
  await audit({ orgId, actor: req.user, action: 'engage.kb_source_added', entityType: 'kb_source', entityId: out.id, next: { kind: b.kind, chunks: out.chunks }, req });
  ok(res, out, undefined, 201);
}));
/** A PDF or Word file, sent as the raw request body (Content-Type: application/octet-stream), up to 15 MB. */
agentsRouter.post('/ai-sources/upload', manage, limit('kb upload', 20), express.raw({ type: 'application/octet-stream', limit: '15mb' }), wrap(async (req, res) => {
  const q = parse(z.object({ agent_id: uuid.optional(), title: z.string().trim().min(1).max(200), kind: z.enum(['pdf', 'docx']) }), req.query);
  const orgId = orgIdOf(req); const agentId = await ownAgentOrNull(orgId, q.agent_id ?? null);
  const buf = req.body as Buffer; if (!Buffer.isBuffer(buf) || buf.length < 50) throw badRequest('Choose a file to upload.');
  let text: string;
  try { text = q.kind === 'pdf' ? pdfText(buf) : docxText(buf); } catch (e) { if (e instanceof DocError) throw badRequest(e.message); throw badRequest(`The ${q.kind.toUpperCase()} file could not be read.`); }
  const out = await saveSource(orgId, { agent_id: agentId, kind: q.kind, title: q.title }, text, req.user!.id);
  await audit({ orgId, actor: req.user, action: 'engage.kb_source_added', entityType: 'kb_source', entityId: out.id, next: { kind: q.kind, chunks: out.chunks }, req });
  ok(res, out, undefined, 201);
}));
agentsRouter.get('/ai-sources/:id', read, wrap(async (req, res) => {
  const s = await queryOne(`SELECT * FROM kb_sources WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!s) throw notFound('Source');
  ok(res, { ...s, passages: await query(`SELECT id, ord, heading, body FROM kb_chunks WHERE source_id = $1 ORDER BY ord LIMIT 200`, [s.id]) });
}));
/** A web page again (its text may have changed): replaces the passages. */
agentsRouter.post('/ai-sources/:id/refresh', manage, limit('kb source', 30), wrap(async (req, res) => {
  const s = await queryOne(`SELECT * FROM kb_sources WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!s) throw notFound('Source');
  if (s.kind !== 'url') throw badRequest('Only web pages can be fetched again. Upload the file again instead.');
  const page = await fetchPage(s.url); const pieces = chunk(page.text);
  await tx(async (db) => {
    await exec(`DELETE FROM kb_chunks WHERE source_id = $1`, [s.id], db);
    for (let i = 0; i < pieces.length; i++) await exec(`INSERT INTO kb_chunks (source_id, org_id, ord, body) VALUES ($1,$2,$3,$4)`, [s.id, s.org_id, i, pieces[i]!.slice(0, 4000)], db);
    await exec(`UPDATE kb_sources SET chars = $2, chunks = $3, status = 'ready', error = NULL WHERE id = $1`, [s.id, page.text.length, pieces.length], db);
  });
  ok(res, { chunks: pieces.length });
}));
agentsRouter.delete('/ai-sources/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await queryOne(`SELECT id, title FROM kb_sources WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!s) throw notFound('Source');
  await exec(`DELETE FROM kb_sources WHERE id = $1`, [s.id]);
  await audit({ orgId, actor: req.user, action: 'engage.kb_source_deleted', entityType: 'kb_source', entityId: s.id, next: { title: s.title }, req });
  ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ API: usage and keys
agentsRouter.get('/ai-usage', read, wrap(async (req, res) => {
  const q = parse(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }), req.query); const orgId = orgIdOf(req);
  const month = q.month ?? new Date().toISOString().slice(0, 7); const from = `${month}-01`;
  const rows = await query(`SELECT u.agent_id, a.name AS agent, u.provider, u.model, u.kind, u.outcome, u.reason, COUNT(*) AS calls, SUM(u.input_tokens) AS input_tokens, SUM(u.output_tokens) AS output_tokens, AVG(u.confidence) AS avg_confidence
      FROM ai_usage u LEFT JOIN ai_agents a ON a.id = u.agent_id WHERE u.org_id = $1 AND u.created_at >= $2 AND u.created_at < DATE_ADD($2, INTERVAL 1 MONTH)
      GROUP BY u.agent_id, a.name, u.provider, u.model, u.kind, u.outcome, u.reason`, [orgId, from]);
  const recent = await query(`SELECT u.id, a.name AS agent, u.kind, u.phone, u.question, u.outcome, u.reason, u.confidence, u.language, u.input_tokens, u.output_tokens, u.created_at FROM ai_usage u LEFT JOIN ai_agents a ON a.id = u.agent_id
      WHERE u.org_id = $1 AND u.created_at >= $2 AND u.created_at < DATE_ADD($2, INTERVAL 1 MONTH) ORDER BY u.id DESC LIMIT 50`, [orgId, from]);
  const n = (v: unknown) => Number(v ?? 0);
  const total = rows.reduce((t: any, r: any) => ({ calls: t.calls + n(r.calls), answered: t.answered + (r.outcome === 'answered' ? n(r.calls) : 0), handover: t.handover + (r.outcome === 'handover' ? n(r.calls) : 0), errors: t.errors + (r.outcome === 'error' ? n(r.calls) : 0), input_tokens: t.input_tokens + n(r.input_tokens), output_tokens: t.output_tokens + n(r.output_tokens) }), { calls: 0, answered: 0, handover: 0, errors: 0, input_tokens: 0, output_tokens: 0 });
  ok(res, { month, total, rows: rows.map((r: any) => ({ ...r, calls: n(r.calls), input_tokens: n(r.input_tokens), output_tokens: n(r.output_tokens), avg_confidence: r.avg_confidence == null ? null : Math.round(Number(r.avg_confidence) * 100) / 100 })), recent: recent.map((r: any) => ({ ...r, phone: r.phone ? String(r.phone).replace(/\d(?=\d{4})/g, '•') : null })) });
}));
async function keyStatus(orgId: string) {
  const saved = new Map((await query(`SELECT provider, key_enc, updated_at FROM ai_provider_keys WHERE org_id = $1`, [orgId])).map((r: any) => [r.provider, r]));
  return PROVIDERS.map((p) => { const s = saved.get(p); return { provider: p, source: s ? 'organization' : ENV_KEY[p]() ? 'server' : null, hint: s ? hint(open(s.key_enc)) : null, updated_at: s?.updated_at ?? null }; });
}
agentsRouter.get('/ai-keys', read, wrap(async (req, res) => ok(res, await keyStatus(orgIdOf(req)))));
agentsRouter.put('/ai-keys', manage, wrap(async (req, res) => {
  const b = parse(z.object({ provider: z.enum(['claude', 'openai', 'gemini']), key: z.string().trim().min(10).max(400).regex(/^\S+$/, 'A key has no spaces.') }), req.body); const orgId = orgIdOf(req);
  await exec(`INSERT INTO ai_provider_keys (org_id, provider, key_enc, updated_by) VALUES ($1,$2,$3,$4) ON DUPLICATE KEY UPDATE key_enc = VALUES(key_enc), updated_by = VALUES(updated_by)`, [orgId, b.provider, seal(b.key), req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.ai_key_saved', entityType: 'ai_provider_key', entityId: b.provider, req });
  ok(res, { provider: b.provider, hint: hint(b.key) });
}));
agentsRouter.delete('/ai-keys/:provider', manage, wrap(async (req, res) => {
  const p = parse(z.enum(['claude', 'openai', 'gemini']), req.params.provider); const orgId = orgIdOf(req);
  const r: any = await exec(`DELETE FROM ai_provider_keys WHERE org_id = $1 AND provider = $2`, [orgId, p]); if (!r.affectedRows) throw notFound('Key');
  await audit({ orgId, actor: req.user, action: 'engage.ai_key_deleted', entityType: 'ai_provider_key', entityId: p, req });
  ok(res, { deleted: true });
}));
