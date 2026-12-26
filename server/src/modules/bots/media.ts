import { env } from '../../config/env.js';
import { exec, newId } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';

/**
 * Phase 37: photos, voice notes, videos and documents that people send on WhatsApp. The file is fetched from Meta (it is only kept there
 * for a short time), stored with the conversation, and voice notes are written out as text so the team can read them and the bots can
 * understand them (in Telugu, Hindi or English). Telugu / Hindi are also recognised from the script people type in.
 */
export type MediaKind = 'image' | 'audio' | 'video' | 'document' | 'sticker';
export interface InboundMedia { kind: MediaKind; id: string; mime?: string | null; caption?: string | null; filename?: string | null; voice?: boolean }
export interface PreparedMedia { kind: MediaKind; mime: string; size: number; data: Buffer | null; fileName: string | null; transcript: string | null; transcriptLang: string | null; status: 'stored' | 'transcribed' | 'failed' | 'too_big'; providerMediaId?: string | null; connectionId?: string | null }

/** Types we keep and show. Anything else is kept as a download only. */
const SAFE: Record<string, MediaKind[]> = {
  'image/jpeg': ['image', 'sticker'], 'image/png': ['image', 'sticker'], 'image/webp': ['image', 'sticker'],
  'audio/ogg': ['audio'], 'audio/mpeg': ['audio'], 'audio/mp4': ['audio'], 'audio/aac': ['audio'], 'audio/amr': ['audio'],
  'video/mp4': ['video'], 'video/3gpp': ['video'],
  'application/pdf': ['document'],
};
export const baseMime = (m: string | null | undefined) => String(m ?? '').split(';')[0]!.trim().toLowerCase();
export const inlineSafe = (mime: string, kind: string) => (SAFE[baseMime(mime)] ?? []).includes(kind as MediaKind) && kind !== 'document';
export const placeholder = (kind: MediaKind, voice?: boolean) => ({ image: '📷 Photo', audio: voice ? '🎤 Voice note' : '🎵 Audio', video: '🎬 Video', document: '📄 Document', sticker: '🙂 Sticker' })[kind];

// ------------------------------------------------------------------ fetching from Meta (replaceable in tests)
type Fetcher = (mediaId: string, connectionId?: string | null) => Promise<{ data: Buffer; mime: string } | null>;
let fetcher: Fetcher | null = null;
export const setMediaFetcher = (f: Fetcher | null) => { fetcher = f; };
/** The token that can read a file sent to this number: the organization's own connection (Phase 38) first, else the server's. */
export async function mediaTokenFor(connectionId: string | null | undefined): Promise<string | null> {
  if (connectionId) {
    const { loadConn, credsOf } = await import('../engage/connections.js');
    const c = await loadConn(connectionId).catch(() => null); const cr = c && c.provider === 'meta' ? credsOf(c) : null;
    if (cr?.token) return cr.token;
  }
  return env.META_WA_TOKEN || null;
}
async function fetchMeta(mediaId: string, maxBytes: number, connectionId?: string | null) {
  const token = await mediaTokenFor(connectionId);
  if (!token || !/^[\w.-]{1,128}$/.test(mediaId)) return null;
  const auth = { Authorization: `Bearer ${token}` };
  const meta = await fetch(`${env.META_API_BASE}/${env.META_API_VERSION}/${encodeURIComponent(mediaId)}`, { headers: auth, signal: AbortSignal.timeout(10_000) });
  if (!meta.ok) return null;
  const j: any = await meta.json();
  if (Number(j?.file_size) > maxBytes) throw Object.assign(new Error('too big'), { tooBig: true, size: Number(j.file_size) });
  const url = String(j?.url ?? '');
  if (!/^https:\/\//.test(url)) return null;
  const r = await fetch(url, { headers: auth, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  return { data: buf, mime: String(j?.mime_type ?? r.headers.get('content-type') ?? 'application/octet-stream') };
}

// ------------------------------------------------------------------ voice notes to text (replaceable in tests)
type Transcriber = (audio: Buffer, mime: string, hint: string | null) => Promise<{ text: string; lang: string | null } | null>;
let transcriber: Transcriber | null = null;
export const setTranscriber = (t: Transcriber | null) => { transcriber = t; };
export const transcribeConfigured = () => !!transcriber || (env.TRANSCRIBE_PROVIDER === 'sarvam' && !!env.SARVAM_API_KEY) || (env.TRANSCRIBE_PROVIDER === 'openai' && !!env.OPENAI_API_KEY);
const ext = (mime: string) => ({ 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr' } as Record<string, string>)[baseMime(mime)] ?? 'ogg';
async function transcribeWithProvider(audio: Buffer, mime: string, hint: string | null): Promise<{ text: string; lang: string | null } | null> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type: baseMime(mime) || 'audio/ogg' }), `voice.${ext(mime)}`);
  if (env.TRANSCRIBE_PROVIDER === 'sarvam' && env.SARVAM_API_KEY) {
    form.append('model', 'saarika:v2.5');
    form.append('language_code', hint === 'te' ? 'te-IN' : hint === 'hi' ? 'hi-IN' : 'unknown');
    const r = await fetch('https://api.sarvam.ai/speech-to-text', { method: 'POST', headers: { 'api-subscription-key': env.SARVAM_API_KEY }, body: form, signal: AbortSignal.timeout(45_000) });
    if (!r.ok) { logger.warn({ status: r.status }, 'sarvam transcription failed'); return null; }
    const j: any = await r.json();
    return j?.transcript ? { text: String(j.transcript), lang: j.language_code ? String(j.language_code).slice(0, 2) : null } : null;
  }
  if (env.TRANSCRIBE_PROVIDER === 'openai' && env.OPENAI_API_KEY) {
    form.append('model', 'gpt-4o-mini-transcribe');
    if (hint) form.append('language', hint);
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` }, body: form, signal: AbortSignal.timeout(45_000) });
    if (!r.ok) { logger.warn({ status: r.status }, 'openai transcription failed'); return null; }
    const j: any = await r.json();
    return j?.text ? { text: String(j.text), lang: null } : null;
  }
  return null;
}
export async function transcribe(audio: Buffer, mime: string, hint: string | null = null) {
  try {
    const r = await (transcriber ?? transcribeWithProvider)(audio, mime, hint);
    if (!r?.text?.trim()) return null;
    const text = r.text.trim().slice(0, 4000);
    return { text, lang: r.lang ?? detectLang(text) };
  } catch (e) { logger.warn({ err: e }, 'transcription failed'); return null; }
}

/** Fetch the file (and write out a voice note). Never throws: a failed download still leaves the message in the inbox. */
export async function prepareMedia(m: InboundMedia, connectionId: string | null = null): Promise<PreparedMedia> {
  const max = env.WA_MEDIA_MAX_MB * 1024 * 1024;
  const out: PreparedMedia = { kind: m.kind, mime: baseMime(m.mime) || 'application/octet-stream', size: 0, data: null, fileName: m.filename ? String(m.filename).replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(0, 200) : null, transcript: null, transcriptLang: null, status: 'failed', providerMediaId: m.id, connectionId };
  try {
    const got = fetcher ? await fetcher(m.id, connectionId) : await fetchMeta(m.id, max, connectionId);
    if (!got) return out;
    if (got.data.length > max) return { ...out, size: got.data.length, status: 'too_big' };
    out.data = got.data; out.size = got.data.length; out.mime = baseMime(got.mime) || out.mime; out.status = 'stored';
  } catch (e: any) {
    if (e?.tooBig) return { ...out, size: e.size, status: 'too_big' };
    logger.warn({ err: e }, 'WhatsApp media download failed'); return out;
  }
  if (m.kind === 'audio' && out.data && transcribeConfigured()) {
    const t = await transcribe(out.data, out.mime);
    if (t) { out.transcript = t.text; out.transcriptLang = t.lang; out.status = 'transcribed'; }
  }
  return out;
}
export async function saveMedia(orgId: string, phone: string, p: PreparedMedia) {
  const id = newId();
  const { placeBytes } = await import('../files/store.js');
  let at: { data: Buffer | null; storage: string; storage_key: string | null } = { data: p.data, storage: 'db', storage_key: null };
  try { at = await placeBytes(orgId, 'wa_media', id, p.data, p.mime); } catch { /* bucket unreachable: keep the bytes in the database so nothing is lost */ }
  await exec(`INSERT INTO wa_media (id, org_id, phone, kind, mime_type, size_bytes, file_name, data, storage, storage_key, transcript, transcript_lang, status, provider_media_id, connection_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [id, orgId, phone, p.kind, p.mime.slice(0, 100), p.size, p.fileName, at.data, at.storage, at.storage_key, p.transcript, p.transcriptLang, p.status, p.providerMediaId ?? null, p.connectionId ?? null]);
  return id;
}
/** Try a failed download again (Meta keeps a file for about 30 days). Returns the new status. */
export async function retryMedia(orgId: string, mediaId: string): Promise<string | null> {
  const { queryOne } = await import('../../db/pool.js');
  const r = await queryOne(`SELECT id, kind, mime_type, file_name, status, provider_media_id, connection_id FROM wa_media WHERE id = $1 AND org_id = $2`, [mediaId, orgId]);
  if (!r) return null;
  if (!r.provider_media_id || !['failed'].includes(r.status)) return r.status;
  const p = await prepareMedia({ kind: r.kind, id: r.provider_media_id, mime: r.mime_type, filename: r.file_name }, r.connection_id);
  if (!p.data) { if (p.status === 'too_big') await exec(`UPDATE wa_media SET status = 'too_big', size_bytes = $2 WHERE id = $1`, [r.id, p.size]); return p.status; }
  const { placeBytes } = await import('../files/store.js');
  let at: { data: Buffer | null; storage: string; storage_key: string | null } = { data: p.data, storage: 'db', storage_key: null };
  try { at = await placeBytes(orgId, 'wa_media', r.id, p.data, p.mime); } catch { /* bucket unreachable: keep the bytes in the database */ }
  await exec(`UPDATE wa_media SET data = $2, storage = $3, storage_key = $4, mime_type = $5, size_bytes = $6, status = $7, transcript = COALESCE($8, transcript), transcript_lang = COALESCE($9, transcript_lang) WHERE id = $1`,
    [r.id, at.data, at.storage, at.storage_key, p.mime.slice(0, 100), p.size, p.status, p.transcript, p.transcriptLang]);
  return p.status;
}
/** What the conversation shows (and the bots read) for a media message: the transcript, the caption, or what kind of file it is. */
export const mediaText = (m: InboundMedia, p: PreparedMedia | null) => (p?.transcript ?? m.caption?.trim()) || placeholder(m.kind, m.voice);

// ------------------------------------------------------------------ languages
export const LANGS = ['en', 'te', 'hi'] as const;
export type Lang = (typeof LANGS)[number];
/** Telugu or Hindi from the script (at least a third of the letters); null for Latin text, which could be any language. */
export function detectLang(text: string): Lang | null {
  const letters = [...String(text)].filter((c) => /\p{L}|\p{M}/u.test(c)); if (!letters.length) return null;
  const te = letters.filter((c) => /[ఀ-౿]/.test(c)).length; const hi = letters.filter((c) => /[ऀ-ॿ]/.test(c)).length;
  if (te >= letters.length / 3 && te >= hi) return 'te';
  if (hi >= letters.length / 3) return 'hi';
  return null;
}
/** A message that only names a language switches to it ("Telugu", "తెలుగు", "Hindi", "हिंदी", "English"). */
export function langCommand(text: string): Lang | null {
  const t = String(text).trim().toLowerCase().replace(/[.!?\s]+$/g, '');
  if (['telugu', 'తెలుగు', 'telugulo', 'తెలుగులో'].includes(t)) return 'te';
  if (['hindi', 'हिंदी', 'हिन्दी', 'hindi me', 'हिंदी में'].includes(t)) return 'hi';
  if (['english', 'eng', 'इंग्लिश', 'ఇంగ్లీష్'].includes(t)) return 'en';
  return null;
}
