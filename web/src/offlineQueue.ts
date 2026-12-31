import { api, ApiError } from './api';

/**
 * Phase 55: attendance marked without a connection is kept on this phone and uploaded when the connection is back.
 * - Only attendance saves and (Phase 59) class logs are queued (the same request the Save button makes; saving again sets the same values, so a repeat is harmless).
 * - The queue is per signed-in user, so a shared phone never uploads one trainer's marks as another; it is cleared on sign-out.
 * - It holds the marks (learner ids and present/absent), the class title and when it was marked. Nothing is sent anywhere else.
 * - A save the server refuses (for example, the class was cancelled meanwhile) is dropped from the queue and reported, never retried forever.
 */
export type Queued = { id: string; url: string; body: unknown; label: string; at: string };
const key = (userId: string) => `rk-offline-${userId}`;
let current: string | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

export function setQueueUser(userId: string | null) { current = userId; changed(); if (userId && navigator.onLine) void flushQueue(); }
export function queued(): Queued[] { if (!current) return []; try { return JSON.parse(localStorage.getItem(key(current)) || '[]'); } catch { return []; } }
function write(list: Queued[]) { if (!current) return; try { list.length ? localStorage.setItem(key(current), JSON.stringify(list)) : localStorage.removeItem(key(current)); } catch { /* storage full or private mode */ } changed(); }
export function clearQueue(userId: string | null) { if (userId) try { localStorage.removeItem(key(userId)); } catch { /* ignore */ } changed(); }
export function onQueueChange(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }

/** Try the save now; when there is no connection, keep it on the phone. Returns 'sent' with the server's answer, or 'queued'. */
export async function putOrQueue<T = any>(url: string, body: unknown, label: string): Promise<{ status: 'sent'; data: T } | { status: 'queued' }> {
  if (navigator.onLine) {
    try { return { status: 'sent', data: (await api.put<T>(url, body)).data }; }
    catch (e) { if (!(e instanceof ApiError) || e.code !== 'NETWORK') throw e; }
  }
  if (!current) throw new ApiError(0, 'NETWORK', 'You are offline. Sign in again when you are back online.');
  // one entry per class: a later save of the same class replaces the earlier one
  write([...queued().filter((q) => q.url !== url), { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, url, body, label, at: new Date().toISOString() }]);
  return { status: 'queued' };
}

let flushing = false;
export type FlushResult = { sent: number; refused: { label: string; reason: string }[]; left: number };
export async function flushQueue(): Promise<FlushResult> {
  const out: FlushResult = { sent: 0, refused: [], left: 0 };
  if (flushing || !current || !navigator.onLine) return { ...out, left: queued().length };
  flushing = true;
  try {
    for (const q of queued()) {
      try { await api.put(q.url, q.body); out.sent++; write(queued().filter((x) => x.id !== q.id)); }
      catch (e) {
        if (e instanceof ApiError && (e.code === 'NETWORK' || e.status === 401 || e.status >= 500)) break;   // still offline or signed out: keep it, try later
        out.refused.push({ label: q.label, reason: e instanceof Error ? e.message : 'Refused' }); write(queued().filter((x) => x.id !== q.id));
      }
    }
  } finally { flushing = false; }
  out.left = queued().length;
  if (out.sent || out.refused.length) window.dispatchEvent(new CustomEvent('rk-offline-flushed', { detail: out }));
  return out;
}
if (typeof window !== 'undefined') window.addEventListener('online', () => { void flushQueue(); });
