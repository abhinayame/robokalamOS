import { queryOne } from '../db/pool.js';

/**
 * The number parents should message on WhatsApp: the organization's connected WhatsApp number (the one its chatbots answer on,
 * from WhatsApp Engage → Numbers), else its support phone. Read from the database, so changing the number there updates every
 * "WhatsApp us" link (booking page, landing pages, family page) without a code change.
 */
export async function whatsappNumber(orgId: string, fallback: string | null | undefined): Promise<string | null> {
  const c = await queryOne(`SELECT display_phone FROM wa_connections WHERE org_id = $1 AND status <> 'disconnected' AND display_phone IS NOT NULL AND display_phone <> ''
      ORDER BY is_default DESC, status = 'connected' DESC, created_at LIMIT 1`, [orgId]).catch(() => null);
  return (c?.display_phone as string | undefined) || fallback || null;
}
