import { Router } from 'express';
import { z } from 'zod';
import { exec, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';

/**
 * Phase 54: alerts for an organization's own admins (Platform health stays for the platform owner). Every five minutes, each rule
 * is checked against the organization's own records. When a rule starts or stops firing, the chosen people get an in-app
 * notification and an e-mail, and, if an approved WhatsApp template with one value is chosen, a WhatsApp message.
 */
export interface OrgRule { rule: string; firing: boolean; detail: string; link: string }
const LABEL: Record<string, string> = {
  whatsapp_connection: 'WhatsApp number disconnected', whatsapp_failing: 'WhatsApp messages failing', kits_low: 'Kits running low',
  scheduled_failed: 'Scheduled WhatsApp messages not sent', school_invoices_overdue: 'School invoices overdue',
};
export async function evaluateOrg(orgId: string): Promise<OrgRule[]> {
  const conn = await query(`SELECT label, last_error FROM wa_connections WHERE org_id = $1 AND status = 'error'`, [orgId]);
  const wa = await queryOne(`SELECT COUNT(*) AS n, SUM(status = 'failed') AS failed FROM wa_conversation WHERE org_id = $1 AND direction = 'out' AND created_at > DATE_SUB(NOW(3), INTERVAL 1 HOUR)`, [orgId]);
  const sent = Number(wa?.n ?? 0); const failed = Number(wa?.failed ?? 0);
  const low = await query(`SELECT name, total FROM (SELECT i.name, i.reorder_level, COALESCE((SELECT SUM(qty) FROM inventory_stock s WHERE s.item_id = i.id), 0) AS total FROM inventory_items i
    WHERE i.org_id = $1 AND i.active = TRUE AND i.reorder_level > 0) x WHERE total <= reorder_level ORDER BY name LIMIT 20`, [orgId]);
  const sched = Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_scheduled_messages WHERE org_id = $1 AND status = 'failed' AND send_at > DATE_SUB(NOW(3), INTERVAL 1 DAY)`, [orgId]))?.n ?? 0);
  const overdue = await queryOne(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_paise), 0) AS amt FROM partner_invoices WHERE org_id = $1 AND status = 'unpaid' AND due_date < DATE_SUB(CURDATE(), INTERVAL 7 DAY)`, [orgId]);
  const rupees = (p: number) => `₹${Math.round(p / 100).toLocaleString('en-IN')}`;
  return [
    { rule: 'whatsapp_connection', firing: conn.length > 0, link: '/engage/numbers', detail: conn.length ? `WhatsApp number ${conn.map((c: any) => `"${c.label}"`).join(', ')} has a problem: ${conn[0].last_error ?? 'the token no longer works'}. Messages cannot be sent until it is fixed.` : 'All WhatsApp numbers are working.' },
    { rule: 'whatsapp_failing', firing: sent >= 10 && failed / sent > 0.2, link: '/engage/reports', detail: `${failed} of ${sent} WhatsApp messages sent in the last hour were not delivered (as WhatsApp reported).` },
    { rule: 'kits_low', firing: low.length > 0, link: '/ops', detail: low.length ? `At or below the reorder level: ${low.map((l: any) => `${l.name} (${Number(l.total)} left)`).join(', ')}.` : 'No kits are below their reorder level.' },
    { rule: 'scheduled_failed', firing: sched > 0, link: '/bots/inbox', detail: `${sched} scheduled WhatsApp message(s) could not be sent in the last day.` },
    { rule: 'school_invoices_overdue', firing: Number(overdue?.n ?? 0) > 0, link: '/ops', detail: `${Number(overdue?.n ?? 0)} school invoice(s) are more than a week overdue (${rupees(Number(overdue?.amt ?? 0))}).` },
  ];
}
async function recipients(orgId: string) {
  const s = await queryOne(`SELECT * FROM org_alert_settings WHERE org_id = $1`, [orgId]);
  let ids: string[] = []; try { ids = JSON.parse(s?.user_ids || '[]'); } catch { ids = []; }
  if (!ids.length) ids = (await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id AND r.code = 'org_admin' WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL`, [orgId])).map((r: any) => r.id);
  const users = ids.length ? await query(`SELECT id, email, full_name FROM users WHERE org_id = $1 AND status = 'active' AND deleted_at IS NULL AND id IN (${ids.map((_, i) => `$${i + 2}`).join(',')})`, [orgId, ...ids]) : [];
  return { enabled: s ? !!s.enabled : true, users, template: s?.whatsapp_template_id ?? null, phones: String(s?.whatsapp_phones ?? '').split(/[,\s]+/).filter(Boolean) };
}
/** Check every active organization's rules; tell its people about each change. */
export async function runOrgAlertsOnce(onlyOrg?: string) {
  const orgs = onlyOrg ? [{ id: onlyOrg, name: '' }] : await query(`SELECT id, name FROM organizations WHERE deleted_at IS NULL AND status = 'active'`);
  let changes = 0;
  for (const o of orgs) {
    try {
      const results = await evaluateOrg(o.id);
      for (const r of results) {
        const open = await queryOne(`SELECT id FROM org_alerts WHERE org_id = $1 AND rule = $2 AND status = 'firing' ORDER BY id DESC LIMIT 1`, [o.id, r.rule]);
        let to: 'firing' | 'resolved' | null = null;
        if (r.firing && !open) { await exec(`INSERT INTO org_alerts (org_id, rule, detail) VALUES ($1,$2,$3)`, [o.id, r.rule, r.detail.slice(0, 500)]); to = 'firing'; }
        else if (r.firing && open) await exec(`UPDATE org_alerts SET detail = $2 WHERE id = $1`, [open.id, r.detail.slice(0, 500)]);
        else if (!r.firing && open) { await exec(`UPDATE org_alerts SET status = 'resolved', resolved_at = NOW(3) WHERE id = $1`, [open.id]); to = 'resolved'; }
        if (to) { changes++; await tell(o.id, r, to); }
      }
    } catch (e) { logger.warn({ err: e, org: o.id }, 'organization alerts failed'); }
  }
  return changes;
}
async function tell(orgId: string, r: OrgRule, to: 'firing' | 'resolved') {
  const who = await recipients(orgId); if (!who.enabled) return;
  const title = `${to === 'firing' ? '🔴' : '✅'} ${LABEL[r.rule] ?? r.rule}${to === 'resolved' ? ': fixed' : ''}`;
  if (who.users.length) await tx((db) => notifyUsers(db, { orgId, userIds: who.users.map((u: any) => u.id), kind: 'org.alert', title, body: r.detail, link: r.link }));
  const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name FROM organizations WHERE id = $1`, [orgId]);
  const { queueMessage } = await import('../email/outbox.js');
  for (const u of who.users) if (u.email) await queueMessage({ orgId, orgName: org?.name ?? 'Robokalam OS', to: u.email, subject: title, title, paragraphs: [r.detail, 'Open Robokalam OS to see more.'], category: 'transactional', dedupeKey: `orgalert:${orgId}:${r.rule}:${to}:${u.id}:${Date.now()}` } as any).catch(() => undefined);
  if (who.template && to === 'firing') {
    const { sendTemplateTo } = await import('../engage/campaigns.js'); const { toE164 } = await import('../engage/contacts.js');
    for (const p of who.phones) { const ph = toE164(p); if (ph) await sendTemplateTo(orgId, ph, who.template, [`${LABEL[r.rule] ?? r.rule}: ${r.detail}`.slice(0, 900)]).catch(() => undefined); }
  }
}

// ------------------------------------------------------------------ Settings → Alerts (org admins)
export const orgAlertsRouter = Router();   // mounted at /api/alerts
orgAlertsRouter.use(requireOrg, requirePerm('org:manage'));
orgAlertsRouter.get('/', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await queryOne(`SELECT * FROM org_alert_settings WHERE org_id = $1`, [orgId]);
  ok(res, {
    settings: { enabled: s ? !!s.enabled : true, user_ids: s?.user_ids ? JSON.parse(s.user_ids) : [], whatsapp_template_id: s?.whatsapp_template_id ?? null, whatsapp_phones: s?.whatsapp_phones ?? '' },
    rules: Object.entries(LABEL).map(([rule, label]) => ({ rule, label })),
    firing: await query(`SELECT id, rule, detail, fired_at FROM org_alerts WHERE org_id = $1 AND status = 'firing' ORDER BY fired_at DESC`, [orgId]),
    recent: await query(`SELECT id, rule, detail, fired_at, resolved_at FROM org_alerts WHERE org_id = $1 AND status = 'resolved' ORDER BY resolved_at DESC LIMIT 20`, [orgId]),
    people: await query(`SELECT u.id, u.full_name FROM users u WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code NOT IN ('learner','parent')) ORDER BY u.full_name`, [orgId]),
    templates: await query(`SELECT id, name FROM whatsapp_templates WHERE org_id = $1 AND status = 'active' AND (meta_status IS NULL OR meta_status = 'APPROVED') AND JSON_LENGTH(COALESCE(variable_names, '[]')) = 1 ORDER BY name`, [orgId]),
  });
}));
orgAlertsRouter.put('/', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const b = parse(z.object({ enabled: z.boolean(), user_ids: z.array(uuid).max(50).default([]), whatsapp_template_id: uuid.nullish(), whatsapp_phones: z.string().trim().max(200).nullish() }), req.body);
  if (b.user_ids.length) { const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM users WHERE org_id = $1 AND id IN (${b.user_ids.map((_, i) => `$${i + 2}`).join(',')})`, [orgId, ...b.user_ids]))?.n ?? 0); if (n !== new Set(b.user_ids).size) throw badRequest('Unknown team member.'); }
  if (b.whatsapp_template_id) {
    const t = await queryOne(`SELECT variable_names FROM whatsapp_templates WHERE id = $1 AND org_id = $2 AND status = 'active' AND (meta_status IS NULL OR meta_status = 'APPROVED')`, [b.whatsapp_template_id, orgId]);
    if (!t) throw badRequest('Choose an approved template.');
    if (JSON.parse(t.variable_names || '[]').length !== 1) throw badRequest('Choose a template with exactly one value (the alert text goes there).');
    if (!b.whatsapp_phones?.trim()) throw badRequest('Add the WhatsApp numbers that should get alerts.');
  }
  await exec(`INSERT INTO org_alert_settings (org_id, enabled, user_ids, whatsapp_template_id, whatsapp_phones, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
    ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), user_ids = VALUES(user_ids), whatsapp_template_id = VALUES(whatsapp_template_id), whatsapp_phones = VALUES(whatsapp_phones), updated_by = VALUES(updated_by)`,
    [orgId, b.enabled ? 1 : 0, JSON.stringify(b.user_ids), b.whatsapp_template_id ?? null, b.whatsapp_phones || null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'alerts.settings_saved', entityType: 'org_alert_settings', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));
orgAlertsRouter.post('/check', wrap(async (req, res) => { const orgId = orgIdOf(req); await runOrgAlertsOnce(orgId); ok(res, await evaluateOrg(orgId)); }));
