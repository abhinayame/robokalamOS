import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';

/**
 * Phase 39: live inbox updates. Anything that changes a chat (a message in or out, a delivery status, an assignment,
 * a status change, someone starting to type) is published here, and open inboxes get it over Server-Sent Events.
 * One process (as deployed); the event only says *what* changed, and the page reloads that chat with its normal permissions.
 */
export type InboxEvent = { type: 'message' | 'status' | 'chat' | 'lock'; phone: string; by?: string | null; detail?: string };
const bus = new EventEmitter(); bus.setMaxListeners(0);

export function publish(orgId: string | null | undefined, e: InboxEvent) { if (orgId) bus.emit(orgId, e); }

/** GET /api/engage/stream: a text/event-stream of InboxEvents for the caller's organization, with a heartbeat. */
export function stream(req: Request, res: Response) {
  const orgId = req.orgId!;
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const put = (t: string) => { res.write(t); (res as any).flush?.(); };       // compression buffers otherwise
  put('retry: 5000\n\n');
  const on = (e: InboxEvent) => put(`event: inbox\ndata: ${JSON.stringify(e)}\n\n`);
  bus.on(orgId, on);
  const beat = setInterval(() => put(': ping\n\n'), 25_000); beat.unref();
  const done = () => { clearInterval(beat); bus.off(orgId, on); };
  req.on('close', done); res.on('error', done);
}
export const listenerCount = (orgId: string) => bus.listenerCount(orgId);
