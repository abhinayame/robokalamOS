import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { env } from '../config/env.js';
import { logger } from './logger.js';

/**
 * Claude for the AI counsellor (Phase 29). The API key is read from the environment, sent only to Anthropic and never logged.
 * Every call asks for a JSON answer that matches a schema, so callers never parse free text. Tests swap the runner with setAiRunner.
 */

/** `fast: true` marks a reading job (extract fields, pick a label): it runs on AI_FAST_MODEL and falls back to AI_MODEL if that model declines or fails. */
export type AiRunner = <S extends z.ZodType>(req: { system: string; user: string; schema: S; maxTokens?: number; image?: { data: Buffer; mime: string } | null; fast?: boolean }) => Promise<z.infer<S> | null>;

let client: Anthropic | null = null;
const claude: AiRunner = async (req) => {
  const fastModel = req.fast && env.AI_FAST_MODEL !== env.AI_MODEL ? env.AI_FAST_MODEL : null;
  if (!fastModel) return ask(req, env.AI_MODEL);
  const r = await ask(req, fastModel);
  return r.ok ? r.data : (logger.info({ model: fastModel, reason: r.reason }, 'AI: reading job retried on the main model'), (await ask(req, env.AI_MODEL)).data);
};

type Asked = { ok: true; data: any } | { ok: false; data: null; reason: string };
async function ask<S extends z.ZodType>({ system, user, schema, maxTokens, image, fast }: Parameters<AiRunner>[0] & { schema: S }, model: string): Promise<Asked> {
  if (!env.ANTHROPIC_API_KEY) return { ok: false, data: null, reason: 'no key' };
  client ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 30_000, maxRetries: 1 });
  try {
    const res = await client.beta.messages.parse({
      model,
      max_tokens: fast ? Math.max(maxTokens ?? 4000, 2000) : (maxTokens ?? 4000),   // a Haiku reply can start with a little thinking: leave room
      // a declined request is retried on a suitable model inside the same call; Haiku has no server-side fallback (we retry on AI_MODEL instead)
      ...(model.startsWith('claude-haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
      output_config: { effort: 'low', format: betaZodOutputFormat(schema) },   // short, factual messages: low effort is enough
      system,
      // Phase 45: a picture (a payment screenshot) goes first, then the question about it
      messages: [{ role: 'user', content: image ? [{ type: 'image', source: { type: 'base64', media_type: image.mime as 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif', data: image.data.toString('base64') } }, { type: 'text', text: user }] : user }],
    });
    if (res.stop_reason === 'refusal') return { ok: false, data: null, reason: 'refusal' };
    return res.parsed_output == null ? { ok: false, data: null, reason: String(res.stop_reason) } : { ok: true, data: res.parsed_output as z.infer<S> };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) logger.error('AI: the Anthropic API key was rejected');
    else if (e instanceof Anthropic.RateLimitError) logger.warn('AI: rate limited');
    else if (e instanceof Anthropic.APIError) logger.warn({ status: e.status }, 'AI request failed');
    else logger.warn({ err: (e as Error)?.message }, 'AI request failed');
    return { ok: false, data: null, reason: 'error' };
  }
}

let runner: AiRunner = claude;
export const aiConfigured = () => !!env.ANTHROPIC_API_KEY || runner !== claude;
export const runAi: AiRunner = (req) => runner(req);
/** Tests inject a fake; production never calls this. */
export function setAiRunner(r: AiRunner | null) { runner = r ?? claude; }
