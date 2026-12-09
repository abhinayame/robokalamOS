import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { env } from '../config/env.js';
import { logger } from './logger.js';

/**
 * Claude for the AI counsellor (Phase 29). The API key is read from the environment, sent only to Anthropic and never logged.
 * Every call asks for a JSON answer that matches a schema, so callers never parse free text. Tests swap the runner with setAiRunner.
 */

export type AiRunner = <S extends z.ZodType>(req: { system: string; user: string; schema: S; maxTokens?: number; image?: { data: Buffer; mime: string } | null }) => Promise<z.infer<S> | null>;

let client: Anthropic | null = null;
const claude: AiRunner = async ({ system, user, schema, maxTokens, image }) => {
  if (!env.ANTHROPIC_API_KEY) return null;
  client ??= new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 30_000, maxRetries: 1 });
  try {
    const res = await client.beta.messages.parse({
      model: env.AI_MODEL,
      max_tokens: maxTokens ?? 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                       // a declined request is retried on a suitable model inside the same call
      output_config: { effort: 'low', format: betaZodOutputFormat(schema) },   // short, factual messages: low effort is enough
      system,
      // Phase 45: a picture (a payment screenshot) goes first, then the question about it
      messages: [{ role: 'user', content: image ? [{ type: 'image', source: { type: 'base64', media_type: image.mime as 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif', data: image.data.toString('base64') } }, { type: 'text', text: user }] : user }],
    });
    if (res.stop_reason === 'refusal') return null;
    return (res.parsed_output ?? null) as z.infer<typeof schema> | null;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) logger.error('AI: the Anthropic API key was rejected');
    else if (e instanceof Anthropic.RateLimitError) logger.warn('AI: rate limited');
    else if (e instanceof Anthropic.APIError) logger.warn({ status: e.status }, 'AI request failed');
    else logger.warn({ err: (e as Error)?.message }, 'AI request failed');
    return null;
  }
};

let runner: AiRunner = claude;
export const aiConfigured = () => !!env.ANTHROPIC_API_KEY || runner !== claude;
export const runAi: AiRunner = (req) => runner(req);
/** Tests inject a fake; production never calls this. */
export function setAiRunner(r: AiRunner | null) { runner = r ?? claude; }
