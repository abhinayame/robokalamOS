import { open } from '../engage/secrets.js';

/**
 * Tata Tele Business Smartflo: the API calls the OS makes (click to call, call records), kept apart from the routes.
 *
 * - Base URL: https://api-smartflo.tatateleservices.com/v1 (SMARTFLO_API_BASE points tests at a stand-in).
 * - Auth: the API token made in the Smartflo portal (API Connect). Smartflo's own guides show it as "Bearer <token>"
 *   and older integrations send the bare token, so the OS tries Bearer first and, on 401/403, the bare token once.
 * - Click to call: POST /click_to_call { agent_number, destination_number, caller_id, async, get_call_id, custom_identifier }.
 *   Smartflo rings the agent first, then the family, who see the DID. With get_call_id it answers with a call_id.
 * - The hangup webhook is set up in the portal with a payload template (see webhookTemplate below).
 */
export const smartfloBase = () => (process.env.SMARTFLO_API_BASE || 'https://api-smartflo.tatateleservices.com/v1').replace(/\/$/, '');
export const smartfloHost = () => new URL(smartfloBase()).host;

/** Smartflo takes Indian numbers as 10 digits; the OS stores +91XXXXXXXXXX. */
export const national = (e164: string) => e164.replace(/^\+91/, '').replace(/\D/g, '');

async function call(s: any, path: string, init: { method: string; body?: unknown }) {
  const token = open(s.api_token_sealed) ?? '';
  const send = (auth: string) => fetch(`${smartfloBase()}${path}`, {
    method: init.method, signal: AbortSignal.timeout(15_000),
    headers: { Authorization: auth, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  let r = await send(`Bearer ${token}`);
  if (r.status === 401 || r.status === 403) r = await send(token);
  const j: any = await r.json().catch(() => null);
  return { r, j };
}

export async function smartfloClickToCall(s: any, o: { agent: string; customer: string; ref: string }): Promise<{ sid: string | null; why: string | null }> {
  try {
    const { r, j } = await call(s, '/click_to_call', { method: 'POST', body: {
      agent_number: national(o.agent), destination_number: national(o.customer), caller_id: String(s.caller_id).replace(/\D/g, ''),
      async: 1, get_call_id: 1, custom_identifier: o.ref,
    } });
    const sid = j?.call_id ?? j?.data?.call_id ?? null;
    if (r.ok && j?.success !== false && sid) return { sid: String(sid), why: null };
    if (r.ok && j?.success !== false) return { sid: `ref:${o.ref}`, why: null };   // accepted without an id: the webhook is matched by our reference
    return { sid: null, why: String(j?.message ?? j?.error ?? `Smartflo answered ${r.status}`).slice(0, 200) };
  } catch (e: any) {
    return { sid: null, why: e?.name === 'TimeoutError' ? 'Smartflo did not answer in time.' : 'Could not reach Smartflo.' };
  }
}

/** The recording link from Smartflo's call records, when the hangup webhook did not carry one. */
export async function smartfloRecordingUrl(s: any, callId: string): Promise<string | null> {
  const { r, j } = await call(s, `/call/records?call_id=${encodeURIComponent(callId)}&limit=1`, { method: 'GET' });
  if (!r.ok) return null;
  const rows = j?.results ?? j?.data ?? j?.records ?? (Array.isArray(j) ? j : []);
  const row = Array.isArray(rows) ? rows[0] : null;
  const url = row?.recording_url ?? row?.recording ?? null;
  return typeof url === 'string' && /^https?:\/\//.test(url) ? url : null;
}

/** Authorization header for downloading a recording, only when it is served by the Smartflo API host itself. */
export function smartfloAuthFor(s: any, u: URL): Record<string, string> {
  if (u.host !== smartfloHost()) return {};
  return { Authorization: `Bearer ${open(s.api_token_sealed) ?? ''}` };
}

/** The payload template to paste into Smartflo → Webhooks (Call hangup, missed or answered). Unknown variables are ignored. */
export const webhookTemplate = JSON.stringify({
  call_id: '$call_id', uuid: '$uuid', ref_id: '$ref_id', custom_identifier: '$custom_identifier', direction: '$direction', call_status: '$call_status',
  caller_id_number: '$caller_id_number', call_to_number: '$call_to_number', answered_agent_number: '$answered_agent_number',
  billsec: '$billsec', duration: '$duration', recording_url: '$recording_url', hangup_cause: '$hangup_cause',
}, null, 2);
