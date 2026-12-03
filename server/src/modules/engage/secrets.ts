import crypto from 'node:crypto';
import { env } from '../../config/env.js';

/**
 * Phase 38: tokens and app secrets of connected WhatsApp numbers are encrypted at rest with AES-256-GCM. The key is ENGAGE_SECRET_KEY, or one
 * derived from JWT_SECRET when that is not set (so existing installs work; set ENGAGE_SECRET_KEY to rotate independently).
 */
const key = () => crypto.createHash('sha256').update(env.ENGAGE_SECRET_KEY ?? `engage:${env.JWT_SECRET}`).digest();
export function seal(plain: string): string {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${data.toString('base64url')}`;
}
export function open(sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  const [v, iv, tag, data] = sealed.split('.'); if (v !== 'v1' || !iv || !tag || !data) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url')); d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
  } catch { return null; }
}
/** "EAAG…x9Qz": enough to recognise a token, never enough to use it. */
export const hint = (s: string | null) => (s && s.length > 10 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s ? '••••' : null);
