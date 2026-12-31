import { queryOne } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { act, settingsOf, type WaEvent } from './common.js';

/**
 * Phase 57: HR alerts on WhatsApp. Sent only when HR picked a Meta-approved template for the event in HR settings AND the employee
 * switched alerts on themselves (consent with a time stamp). Uses the existing template sender, which refuses unapproved templates,
 * numbers that opted out and wrong variable counts. Never blocks the action that triggered it; the result is written to the timeline.
 */
export async function hrAlert(orgId: string, userId: string, event: WaEvent, values: string[]) {
  try {
    const s = await settingsOf(orgId); const templateId = s.wa_alerts[event]; if (!templateId) return { sent: false, reason: 'off' };
    const e = await queryOne(`SELECT wa_phone, wa_opt_in_at FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId]);
    if (!e?.wa_phone || !e.wa_opt_in_at) return { sent: false, reason: 'not_opted_in' };
    const { sendTemplateTo } = await import('../engage/campaigns.js');
    const r: any = await sendTemplateTo(orgId, e.wa_phone, templateId, values);
    await act(orgId, userId, null, r.ok ? 'whatsapp_alert_sent' : 'whatsapp_alert_failed', `${event.replace(/_/g, ' ')}${r.ok ? '' : `: ${r.message}`}`);
    return { sent: !!r.ok, reason: r.ok ? null : r.message };
  } catch (err: any) {
    logger.warn({ err: err?.message, event }, 'HR WhatsApp alert failed');
    return { sent: false, reason: 'error' };
  }
}
