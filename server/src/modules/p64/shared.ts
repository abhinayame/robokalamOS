import { exec, queryOne, type Db } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';

/** Phase 64 settings, one row per organization (created on first read). */
export async function p64Settings(orgId: string, db?: Db) {
  let s = await queryOne(`SELECT * FROM org_p64_settings WHERE org_id = $1`, [orgId], db);
  if (!s) { await exec(`INSERT IGNORE INTO org_p64_settings (org_id) VALUES ($1)`, [orgId], db); s = await queryOne(`SELECT * FROM org_p64_settings WHERE org_id = $1`, [orgId], db); }
  return s as Record<string, any>;
}

/** An active WhatsApp template of this organization (for messages outside the 24-hour window). */
export async function templateOf(orgId: string, id: string | null | undefined, db?: Db) {
  if (!id) return null;
  return queryOne(`SELECT id, name, aisensy_campaign_name, language FROM whatsapp_templates WHERE id = $1 AND org_id = $2 AND status = 'active'`, [id, orgId], db);
}

export type WaOutcome = 'session' | 'template' | 'opted_out' | 'not_sent';
/**
 * WhatsApp to one number, the honest way: a free-form message only inside the 24-hour window the person opened, otherwise the approved
 * template (if one is set), never to someone who opted out. Returns how (or whether) it went.
 */
export async function waSend(orgId: string, phone: string, text: string, tpl: { aisensy_campaign_name: string; language?: string | null } | null, params: string[], name = ''): Promise<WaOutcome> {
  try {
    if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone])) return 'opted_out';
    const { runWithCtx } = await import('../engage/context.js');
    const open = !!(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2 AND last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)`, [orgId, phone]));
    if (open) {
      const { send } = await import('../bots/runtime.js');
      if ((await runWithCtx({ orgId }, () => send(phone, { type: 'text', text }, { orgId }))).ok) return 'session';
    }
    if (tpl) {
      const { sendTemplateMessage } = await import('../comms/aisensy.js');
      const r = await runWithCtx({ orgId }, () => sendTemplateMessage({ destination: phone.replace(/^\+/, ''), campaignName: tpl.aisensy_campaign_name, userName: name, templateParams: params, language: tpl.language ?? null }));
      if (r.ok) return 'template';
    }
  } catch (e) { logger.warn({ err: (e as Error)?.message }, 'phase 64 WhatsApp not sent'); }
  return 'not_sent';
}

/** Admins of an organization (org_admin role), for notifications. */
export async function orgAdmins(orgId: string, db?: Db): Promise<string[]> {
  const { query } = await import('../../db/pool.js');
  return (await query(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id AND r.code = 'org_admin'
     WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL`, [orgId], db)).map((r: any) => r.id as string);
}
