import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';

// A stand-in for the Anthropic SDK that records each request and answers from a queue.
const h = vi.hoisted(() => { process.env.ANTHROPIC_API_KEY = 'sk-ant-test-key-0000000000'; return { calls: [] as any[], answers: [] as any[] }; });
vi.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error { status = 500; }
  class Anthropic {
    static APIError = APIError; static AuthenticationError = class extends APIError {}; static RateLimitError = class extends APIError {};
    beta = { messages: { parse: async (body: any) => { h.calls.push(body); const a = h.answers.shift(); if (a instanceof Error) throw a; return a; } } };
  }
  return { default: Anthropic };
});
vi.mock('@anthropic-ai/sdk/helpers/beta/zod', () => ({ betaZodOutputFormat: () => ({ type: 'json_schema' }) }));

const { runAi } = await import('../src/lib/ai.js');
const schema = z.object({ amount: z.number() });
const good = (v: number) => ({ stop_reason: 'end_turn', parsed_output: { amount: v } });

describe('reading jobs on the fast model', () => {
  beforeEach(() => { h.calls.length = 0; h.answers.length = 0; });

  it('runs a reading job on Haiku, without the server-side fallback that Haiku does not offer', async () => {
    h.answers.push(good(500));
    expect(await runAi({ fast: true, system: 's', user: 'u', schema, maxTokens: 300 })).toEqual({ amount: 500 });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 2000 });
    expect(h.calls[0].fallbacks).toBeUndefined(); expect(h.calls[0].betas).toBeUndefined();
  });

  it('keeps writing jobs on Sonnet with the fallback', async () => {
    h.answers.push(good(1));
    await runAi({ system: 's', user: 'u', schema, maxTokens: 300 });
    expect(h.calls[0]).toMatchObject({ model: 'claude-sonnet-5-6', max_tokens: 300, fallbacks: 'default' });
  });

  it('retries on Sonnet when Haiku declines, fails or gives no answer', async () => {
    h.answers.push({ stop_reason: 'refusal', parsed_output: null }, good(2));
    expect(await runAi({ fast: true, system: 's', user: 'u', schema })).toEqual({ amount: 2 });
    h.answers.push(new Error('boom'), good(3));
    expect(await runAi({ fast: true, system: 's', user: 'u', schema })).toEqual({ amount: 3 });
    h.answers.push({ stop_reason: 'max_tokens', parsed_output: null }, { stop_reason: 'refusal', parsed_output: null });
    expect(await runAi({ fast: true, system: 's', user: 'u', schema })).toBeNull();
    expect(h.calls.map((c) => c.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-sonnet-5-6']);
  });
});
