/**
 * Phase 46: a short in-process cache for `authenticate`. Building the caller (session check, user, organization status, roles,
 * permissions, scope) costs about six queries; with this, a busy screen that fires many requests pays it once every few seconds.
 *
 * Safety: entries live AUTH_CACHE_SECONDS (default 10, 0 turns the cache off). Everything that can take access away drops the entry at once
 * on this server: signing out, ending other sessions, a password change or reset, disabling a user or changing their roles, suspending an
 * organization and unlinking a parent. With several app servers, another server can keep an entry until it expires (at most the TTL).
 */
import { env } from '../config/env.js';

export interface CachedAuth<T> { at: number; userId: string; orgId: string | null; value: T }
const entries = new Map<string, CachedAuth<any>>();
const MAX = 5000;
const ttlMs = () => Math.max(0, Number((env as any).AUTH_CACHE_SECONDS ?? 10)) * 1000;
const stats = { hits: 0, misses: 0 };

export function authCacheGet<T>(sessionId: string, userId: string): T | null {
  const ttl = ttlMs(); if (!ttl) return null;
  const e = entries.get(sessionId);
  if (!e || e.userId !== userId || Date.now() - e.at > ttl) { if (e) entries.delete(sessionId); stats.misses++; return null; }
  stats.hits++;
  return e.value as T;
}
export function authCacheSet<T>(sessionId: string, userId: string, orgId: string | null, value: T) {
  if (!ttlMs()) return;
  if (entries.size >= MAX) { const oldest = entries.keys().next().value; if (oldest) entries.delete(oldest); }
  entries.set(sessionId, { at: Date.now(), userId, orgId, value });
}
/** Drop one sign-in session (sign-out). */
export const forgetSession = (sessionId: string) => { entries.delete(sessionId); };
/** Drop every session of a user (password, status or role change, ending sessions). */
export function forgetUser(userId: string) { for (const [k, e] of entries) if (e.userId === userId) entries.delete(k); }
/** Drop every session of an organization's users (suspension). */
export function forgetOrg(orgId: string) { for (const [k, e] of entries) if (e.orgId === orgId) entries.delete(k); }
/** Drop everything (e.g. a parent unlinked from a child, which changes what that parent may see). */
export function forgetAllAuth() { entries.clear(); }
export const authCacheStats = () => ({ entries: entries.size, ttl_seconds: ttlMs() / 1000, ...stats });
