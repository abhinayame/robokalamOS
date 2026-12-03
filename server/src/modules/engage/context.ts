import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Phase 38: which organization (and which of its WhatsApp numbers) the current work is for. Set by requireOrg for staff requests and by the
 * webhook for incoming messages, so every reply goes out from the right number without threading an org id through every call.
 */
export interface WaCtx { orgId?: string; connectionId?: string }
export const waCtx = new AsyncLocalStorage<WaCtx>();
export const currentCtx = (): WaCtx => waCtx.getStore() ?? {};
export const runWithCtx = <T>(ctx: WaCtx, fn: () => Promise<T>) => waCtx.run({ ...currentCtx(), ...ctx }, fn);
