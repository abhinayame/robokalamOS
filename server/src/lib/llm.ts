import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { logger } from './logger.js';

/**
 * Phase 42: one interface over AI providers (Claude, OpenAI, Gemini) for the WhatsApp AI agents. Every call asks for JSON matching a zod
 * schema and returns the token usage, so callers can meter it. Keys are passed in by the caller (per organization, or the server's own);
 * they are only sent to the provider and never logged. Claude goes through the official Anthropic SDK; OpenAI and Gemini through their
 * REST APIs. Model names are configured per agent: nothing here assumes a particular model or price.
 */
export type Provider = 'claude' | 'openai' | 'gemini';
export const PROVIDERS: Provider[] = ['claude', 'openai', 'gemini'];
export interface LlmCall<S extends z.ZodType> { provider: Provider; model: string; apiKey: string; system: string; user: string; schema: S; maxTokens?: number }
export interface LlmResult<T> { data: T | null; usage: { input: number; output: number }; ms: number; error?: string; refused?: boolean }
type Transport = <S extends z.ZodType>(c: LlmCall<S>) => Promise<LlmResult<z.infer<S>>>;

const strictJsonSchema = (schema: z.ZodType) => {
  const s: any = z.toJSONSchema(schema);
  const walk = (n: any) => { if (n && typeof n === 'object') { if (n.type === 'object') { n.additionalProperties = false; n.required = Object.keys(n.properties ?? {}); } for (const v of Object.values(n)) walk(v); } };
  walk(s); delete s.$schema; return s;
};
const geminiSchema = (schema: z.ZodType) => {
  const s: any = z.toJSONSchema(schema);
  const walk = (n: any): any => { if (Array.isArray(n)) return n.map(walk); if (!n || typeof n !== 'object') return n; const o: any = {}; for (const [k, v] of Object.entries(n)) { if (['$schema', 'additionalProperties', 'minimum', 'maximum', 'maxLength', 'minLength', 'maxItems'].includes(k)) continue; o[k] = walk(v); } return o; };
  return walk(s);
};
const parseJson = <S extends z.ZodType>(schema: S, text: string): z.infer<S> | null => { try { const r = schema.safeParse(JSON.parse(text)); return r.success ? r.data : null; } catch { return null; } };

const clients = new Map<string, Anthropic>();
async function claude<S extends z.ZodType>(c: LlmCall<S>): Promise<LlmResult<z.infer<S>>> {
  const t0 = Date.now();
  let client = clients.get(c.apiKey); if (!client) { client = new Anthropic({ apiKey: c.apiKey, timeout: 30_000, maxRetries: 1 }); clients.set(c.apiKey, client); }
  try {
    const res = await client.beta.messages.parse({
      model: c.model, max_tokens: c.maxTokens ?? 2000,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',            // a declined request is retried on a suitable model inside the call
      output_config: { effort: 'low', format: betaZodOutputFormat(c.schema) },     // short, grounded answers
      system: [{ type: 'text', text: c.system, cache_control: { type: 'ephemeral' } }],   // the agent's instructions are the same for every question
      messages: [{ role: 'user', content: c.user }],
    });
    const usage = { input: (res.usage.input_tokens ?? 0) + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0), output: res.usage.output_tokens ?? 0 };
    if (res.stop_reason === 'refusal') return { data: null, usage, ms: Date.now() - t0, refused: true, error: 'The model declined to answer.' };
    return { data: (res.parsed_output ?? null) as z.infer<S> | null, usage, ms: Date.now() - t0, error: res.parsed_output ? undefined : 'The answer was not in the expected form.' };
  } catch (e) {
    const msg = e instanceof Anthropic.AuthenticationError ? 'The Claude API key was rejected.' : e instanceof Anthropic.RateLimitError ? 'Claude is rate limiting requests.' : e instanceof Anthropic.APIError ? `Claude answered ${e.status}.` : 'Could not reach Claude.';
    logger.warn({ provider: 'claude', status: (e as any)?.status }, 'AI request failed');
    return { data: null, usage: { input: 0, output: 0 }, ms: Date.now() - t0, error: msg };
  }
}

async function http(url: string, headers: Record<string, string>, body: unknown) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json };
}
async function openai<S extends z.ZodType>(c: LlmCall<S>): Promise<LlmResult<z.infer<S>>> {
  const t0 = Date.now();
  try {
    const r = await http('https://api.openai.com/v1/chat/completions', { Authorization: `Bearer ${c.apiKey}` }, {
      model: c.model, max_completion_tokens: c.maxTokens ?? 2000,
      messages: [{ role: 'system', content: c.system }, { role: 'user', content: c.user }],
      response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: strictJsonSchema(c.schema) } },
    });
    const usage = { input: Number(r.json?.usage?.prompt_tokens ?? 0), output: Number(r.json?.usage?.completion_tokens ?? 0) };
    if (r.status !== 200) return { data: null, usage, ms: Date.now() - t0, error: r.status === 401 ? 'The OpenAI API key was rejected.' : `OpenAI answered ${r.status}.` };
    const msg = r.json?.choices?.[0]?.message;
    if (msg?.refusal) return { data: null, usage, ms: Date.now() - t0, refused: true, error: 'The model declined to answer.' };
    const data = parseJson(c.schema, String(msg?.content ?? ''));
    return { data, usage, ms: Date.now() - t0, error: data ? undefined : 'The answer was not in the expected form.' };
  } catch { return { data: null, usage: { input: 0, output: 0 }, ms: Date.now() - t0, error: 'Could not reach OpenAI.' }; }
}
async function gemini<S extends z.ZodType>(c: LlmCall<S>): Promise<LlmResult<z.infer<S>>> {
  const t0 = Date.now();
  try {
    const r = await http(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(c.model)}:generateContent`, { 'x-goog-api-key': c.apiKey }, {
      systemInstruction: { parts: [{ text: c.system }] }, contents: [{ role: 'user', parts: [{ text: c.user }] }],
      generationConfig: { maxOutputTokens: c.maxTokens ?? 2000, responseMimeType: 'application/json', responseSchema: geminiSchema(c.schema) },
    });
    const usage = { input: Number(r.json?.usageMetadata?.promptTokenCount ?? 0), output: Number(r.json?.usageMetadata?.candidatesTokenCount ?? 0) };
    if (r.status !== 200) return { data: null, usage, ms: Date.now() - t0, error: r.status === 400 || r.status === 403 ? `Gemini refused the request (${r.status}); check the key and model name.` : `Gemini answered ${r.status}.` };
    const cand = r.json?.candidates?.[0];
    if (!cand || cand.finishReason === 'SAFETY') return { data: null, usage, ms: Date.now() - t0, refused: true, error: 'The model declined to answer.' };
    const data = parseJson(c.schema, (cand.content?.parts ?? []).map((p: any) => p.text ?? '').join(''));
    return { data, usage, ms: Date.now() - t0, error: data ? undefined : 'The answer was not in the expected form.' };
  } catch { return { data: null, usage: { input: 0, output: 0 }, ms: Date.now() - t0, error: 'Could not reach Gemini.' }; }
}

const real: Transport = (c) => (c.provider === 'claude' ? claude(c) : c.provider === 'openai' ? openai(c) : gemini(c));
let transport: Transport = real;
export const callLlm: Transport = (c) => transport(c);
/** Tests replace the network call; production never calls this. */
export function setLlmTransport(t: Transport | null) { transport = t ?? real; }
