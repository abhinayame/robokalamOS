import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { normalizeMobile } from '../../lib/phone.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { orgAdmins, p64Settings, templateOf, waSend } from './shared.js';

/**
 * Phase 64 (9): owner alerts for unusual events, from the OS's own records:
 * - a single refund above the set amount;
 * - a branch whose payments in the last 7 days fell below its 4-week weekly average by the set percentage;
 * - a trainer with the set number of cancelled classes in 7 days;
 * - the set number of inbox chats tagged "complaint" (by the inbox AI intent) in 24 hours.
 * Each event is raised once (dedupe key), shown in the app to admins, and sent on WhatsApp to the owner numbers: as a normal message
 * inside the 24-hour window, else with the chosen approved template ([title, details]); without a template only the in-app alert is made.
 */
export const alertsRouter = Router();   // /api/owner-alerts
alertsRouter.use(requireOrg);
const manage = requirePerm('org:manage');

const week = (d = new Date()) => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return `${t.getUTCFullYear()}-W${String(Math.ceil(((+t - +y) / 86_400_000 + 1) / 7)).padStart(2, '0')}`; };
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

alertsRouter.get('/', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await p64Settings(orgId);
  const recent = await query(`SELECT id, kind, title, body, link, whatsapp, created_at FROM owner_alerts WHERE org_id = $1 ORDER BY created_at DESC LIMIT 50`, [orgId]);
  ok(res, { settings: { alerts_on: !!s.alerts_on, refund_over: s.alert_refund_over == null ? null : Number(s.alert_refund_over), collection_drop: s.alert_collection_drop == null ? null : Number(s.alert_collection_drop),
    cancels: s.alert_cancels == null ? null : Number(s.alert_cancels), complaints: s.alert_complaints == null ? null : Number(s.alert_complaints), phones: s.alert_phones ?? '', template_id: s.alert_template_id ?? null }, recent });
}));
alertsRouter.put('/settings', manage, wrap(async (req, res) => {
  const b = parse(z.object({
    alerts_on: z.boolean(), refund_over: z.number().min(1).max(10_000_000).nullish(), collection_drop: z.number().int().min(10).max(95).nullish(),
    cancels: z.number().int().min(1).max(50).nullish(), complaints: z.number().int().min(1).max(100).nullish(), phones: z.string().trim().max(300).nullish(), template_id: uuid.nullish(),
  }), req.body);
  const orgId = orgIdOf(req);
  const phones = String(b.phones ?? '').split(/[,\s]+/).filter(Boolean).map((p) => { const n = normalizeMobile(p); if (!n) throw badRequest(`"${p}" is not a valid Indian mobile number.`); return n; });
  if (b.template_id && !(await templateOf(orgId, b.template_id))) throw badRequest('Choose an active WhatsApp template.');
  await p64Settings(orgId);
  await exec(`UPDATE org_p64_settings SET alerts_on = $2, alert_refund_over = $3, alert_collection_drop = $4, alert_cancels = $5, alert_complaints = $6, alert_phones = $7, alert_template_id = $8 WHERE org_id = $1`,
    [orgId, b.alerts_on ? 1 : 0, b.refund_over ?? null, b.collection_drop ?? null, b.cancels ?? null, b.complaints ?? null, phones.join(',') || null, b.template_id ?? null]);
  await audit({ orgId, actor: req.user, action: 'owner_alerts.settings_updated', entityType: 'organization', entityId: orgId, next: { ...b, phones: phones.length }, req });
  ok(res, { saved: true });
}));
alertsRouter.post('/check', manage, wrap(async (req, res) => { ok(res, await checkOrg(orgIdOf(req))); }));

async function raise(orgId: string, s: any, a: { kind: string; key: string; title: string; body: string; link: string }) {
  const id = newId();
  const ins: any = await exec(`INSERT IGNORE INTO owner_alerts (id, org_id, kind, dedupe_key, title, body, link) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, a.kind, a.key.slice(0, 190), a.title.slice(0, 200), a.body.slice(0, 1000), a.link]);
  if (!ins?.affectedRows) return false;
  await notifyUsers(undefined as any, { orgId, userIds: await orgAdmins(orgId), kind: `owner_alert.${a.kind}`, title: a.title, body: a.body, link: a.link });
  const tpl = await templateOf(orgId, s.alert_template_id);
  let best = 'none';
  for (const p of String(s.alert_phones ?? '').split(',').filter(Boolean)) {
    const how = await waSend(orgId, p, `${a.title}\n${a.body}`, tpl, [a.title.slice(0, 200), a.body.replace(/\s*\n+\s*/g, ' ').slice(0, 900)]);
    if (how === 'session' || (how === 'template' && best !== 'session')) best = how;
  }
  await exec(`UPDATE owner_alerts SET whatsapp = $2 WHERE id = $1`, [id, best]);
  return true;
}

export async function checkOrg(orgId: string) {
  const s = await p64Settings(orgId); const out = { raised: 0 };
  if (!s.alerts_on) return out;
  if (s.alert_refund_over != null) {
    const rows = await query(`SELECT r.id, r.amount, r.reason, l.full_name FROM fee_refunds r JOIN payments p ON p.id = r.payment_id JOIN learners l ON l.id = p.learner_id
        WHERE r.org_id = $1 AND r.created_at >= DATE_SUB(NOW(3), INTERVAL 2 DAY) AND r.amount > $2 LIMIT 20`, [orgId, s.alert_refund_over]);
    for (const r of rows) if (await raise(orgId, s, { kind: 'refund', key: `refund:${r.id}`, title: `💸 Large refund: ${inr(Number(r.amount))}`, body: `${r.full_name}: ${r.reason}`, link: `/fees` })) out.raised++;
  }
  if (s.alert_collection_drop != null) {
    const rows = await query(`SELECT b.id, b.name,
        COALESCE(SUM(CASE WHEN p.paid_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) THEN p.amount END), 0) AS last7,
        COALESCE(SUM(CASE WHEN p.paid_at < DATE_SUB(NOW(3), INTERVAL 7 DAY) THEN p.amount END), 0) / 4 AS avg7
        FROM branches b JOIN learners l ON l.branch_id = b.id JOIN payments p ON p.learner_id = l.id AND p.status <> 'voided' AND p.paid_at >= DATE_SUB(NOW(3), INTERVAL 35 DAY)
        WHERE b.org_id = $1 GROUP BY b.id, b.name`, [orgId]);
    for (const r of rows) {
      const avg = Number(r.avg7), last = Number(r.last7);
      if (avg < 1000 || last >= avg * (1 - Number(s.alert_collection_drop) / 100)) continue;
      const drop = Math.round((1 - last / avg) * 100);
      if (await raise(orgId, s, { kind: 'collections', key: `collections:${r.id}:${week()}`, title: `📉 ${r.name}: collections down ${drop}%`, body: `Last 7 days ${inr(last)} against a 4-week average of ${inr(avg)} a week.`, link: '/fees' })) out.raised++;
    }
  }
  if (s.alert_cancels != null) {
    const rows = await query(`SELECT t.teacher_user_id, u.full_name, COUNT(DISTINCT cs.id) AS n FROM class_sessions cs
        JOIN teacher_batch_memberships t ON t.batch_id = cs.batch_id AND t.role = 'lead' AND t.status = 'active' JOIN users u ON u.id = t.teacher_user_id
        WHERE cs.org_id = $1 AND cs.status = 'cancelled' AND cs.updated_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) GROUP BY t.teacher_user_id, u.full_name HAVING COUNT(DISTINCT cs.id) >= $2`, [orgId, s.alert_cancels]);
    for (const r of rows) if (await raise(orgId, s, { kind: 'cancels', key: `cancels:${r.teacher_user_id}:${week()}`, title: `🚫 ${r.full_name}: ${Number(r.n)} classes cancelled`, body: `${Number(r.n)} of their classes were cancelled in the last 7 days.`, link: '/attendance' })) out.raised++;
  }
  if (s.alert_complaints != null) {
    const r = await queryOne(`SELECT COUNT(*) AS n FROM wa_contacts WHERE org_id = $1 AND intent = 'complaint' AND intent_at >= DATE_SUB(NOW(3), INTERVAL 1 DAY)`, [orgId]);
    if (Number(r?.n ?? 0) >= Number(s.alert_complaints)) {
      const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      if (await raise(orgId, s, { kind: 'complaints', key: `complaints:${day}`, title: `😟 ${Number(r!.n)} complaints in the inbox today`, body: `${Number(r!.n)} WhatsApp chats were tagged "complaint" in the last 24 hours.`, link: '/inbox' })) out.raised++;
    }
  }
  return out;
}

/** Every 15 minutes from the background loop. */
let lastRun = 0;
export async function ownerAlertsTick() {
  if (Date.now() - lastRun < 15 * 60_000) return null; lastRun = Date.now();
  const orgs = await query(`SELECT s.org_id FROM org_p64_settings s JOIN organizations o ON o.id = s.org_id AND o.deleted_at IS NULL WHERE s.alerts_on = 1 LIMIT 500`);
  let raised = 0;
  for (const o of orgs) { try { raised += (await checkOrg(o.org_id)).raised; } catch (e) { logger.warn({ org: o.org_id, err: (e as Error)?.message }, 'owner alerts failed'); } }
  return { raised };
}
