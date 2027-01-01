import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { normalizeMobile } from '../../lib/phone.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';

/**
 * Phase 38: the Engage overview (one screen for WhatsApp across the organization) and consent records.
 * Every figure is counted from stored events. Delivered / read come only from WhatsApp's own status callbacks (people can switch read receipts
 * off, so "read" is a lower bound); nothing is estimated.
 */
const read = requirePerm('engage:read');
export const overviewRouter = Router();

/** Midnight at the start of a calendar day in a time zone, as a UTC Date. */
export function dayStart(day: string, tz: string) {
  const guess = new Date(`${day}T00:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(guess).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(parts); const off = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
  return new Date(guess.getTime() - off * 60_000);
}
const dayRe = /^\d{4}-\d{2}-\d{2}$/;

overviewRouter.get('/overview', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const q = parse(z.object({ from: z.string().regex(dayRe), to: z.string().regex(dayRe) }), req.query);
  if (q.from > q.to) throw badRequest('The start date is after the end date.');
  const tz = (await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone ?? 'Asia/Kolkata';
  const from = dayStart(q.from, tz); const to = new Date(dayStart(q.to, tz).getTime() + 86400_000);
  if (to.getTime() - from.getTime() > 400 * 86400_000) throw badRequest('Choose at most about a year.');
  const P = [orgId, from, to];
  const [contacts, conv, out, inbox, camp, flows, leads, pay, agents, series, conns, recent, latest] = await Promise.all([
    queryOne(`SELECT COUNT(*) AS total, SUM(first_seen_at >= $2 AND first_seen_at < $3) AS new_in_period,
        SUM(NOT EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = c.org_id AND o.phone = c.phone)) AS subscribed
      FROM wa_contacts c WHERE c.org_id = $1 AND c.phone LIKE '+%'`, P),
    queryOne(`SELECT COUNT(DISTINCT phone) AS conversations, SUM(direction = 'in') AS received, SUM(direction = 'out') AS sent FROM wa_conversation WHERE org_id = $1 AND created_at >= $2 AND created_at < $3 AND phone LIKE '+%'`, P),
    query(`SELECT COALESCE(status, 'unknown') AS status, COUNT(*) AS n FROM wa_conversation WHERE org_id = $1 AND direction = 'out' AND created_at >= $2 AND created_at < $3 AND phone LIKE '+%' GROUP BY status`, P),
    queryOne(`SELECT SUM(unread > 0) AS waiting, SUM(unread > 0 AND assigned_to IS NULL) AS unassigned, SUM(paused_until > NOW(3)) AS with_team FROM wa_contacts WHERE org_id = $1`, [orgId]),
    query(`SELECT c.id, c.name, c.created_at, COUNT(r.id) AS audience, SUM(r.status IN ('sent','delivered','read')) AS sent, SUM(r.status IN ('delivered','read')) AS delivered, SUM(r.status = 'read') AS read_n, SUM(r.status = 'failed') AS failed
      FROM whatsapp_campaigns c LEFT JOIN whatsapp_recipients r ON r.campaign_id = c.id WHERE c.org_id = $1 AND c.created_at >= $2 AND c.created_at < $3 GROUP BY c.id, c.name, c.created_at ORDER BY c.created_at DESC LIMIT 8`, P),
    queryOne(`SELECT (SELECT COUNT(*) FROM wa_flows WHERE org_id = $1 AND active = TRUE) AS bots, (SELECT COUNT(*) FROM wa_sequences WHERE org_id = $1 AND active = TRUE) AS sequences, (SELECT COUNT(*) FROM wa_workflows WHERE org_id = $1 AND status = 'active') AS workflows`, [orgId]),
    queryOne(`SELECT COUNT(*) AS n FROM crm_leads WHERE org_id = $1 AND created_at >= $2 AND created_at < $3`, P),
    queryOne(`SELECT COUNT(*) AS n, COALESCE(SUM(amount - refunded_amount), 0) AS amount FROM payments WHERE org_id = $1 AND paid_at >= $2 AND paid_at < $3 AND status <> 'voided'`, P),
    query(`SELECT u.id, u.full_name, COUNT(*) AS replies, COUNT(DISTINCT w.phone) AS chats FROM wa_conversation w JOIN users u ON u.id = w.by_user_id WHERE w.org_id = $1 AND w.direction = 'out' AND w.created_at >= $2 AND w.created_at < $3 GROUP BY u.id, u.full_name ORDER BY replies DESC LIMIT 10`, P),
    query(`SELECT DATE(CONVERT_TZ(created_at, '+00:00', $4)) AS day, SUM(direction = 'in') AS received, SUM(direction = 'out') AS sent FROM wa_conversation WHERE org_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY day ORDER BY day`, [...P, offsetOf(tz)]),
    query(`SELECT id, label, display_phone, verified_name, status, quality_rating, messaging_tier, name_status, token_expires_at, last_webhook_at, last_check_at, last_error, is_default FROM wa_connections WHERE org_id = $1 AND status <> 'disconnected' ORDER BY is_default DESC, created_at`, [orgId]),
    // people who wrote in during the last 24 hours (the chats whose free reply window is open), whatever range is chosen
    queryOne(`SELECT COUNT(DISTINCT phone) AS n FROM wa_conversation WHERE org_id = $1 AND direction = 'in' AND created_at >= NOW(3) - INTERVAL 24 HOUR AND phone LIKE '+%'`, [orgId]),
    // the latest WhatsApp campaign started in the range, with WhatsApp's own statuses for its people
    queryOne(`SELECT c.id, c.name, c.status, c.launched_at, c.finished_at, COUNT(r.id) AS people, SUM(r.status IN ('sent','delivered','read')) AS sent, SUM(r.status IN ('delivered','read')) AS delivered, SUM(r.status = 'read') AS read_n, SUM(r.status = 'failed') AS failed
      FROM wa_campaigns c LEFT JOIN wa_campaign_recipients r ON r.campaign_id = c.id WHERE c.org_id = $1 AND c.launched_at >= $2 AND c.launched_at < $3 GROUP BY c.id, c.name, c.status, c.launched_at, c.finished_at ORDER BY c.launched_at DESC LIMIT 1`, P),
  ]);
  const st = Object.fromEntries(out.map((r: any) => [r.status, Number(r.n)])) as Record<string, number>;
  const n = (v: unknown) => Number(v ?? 0);
  ok(res, {
    range: { from: q.from, to: q.to, timezone: tz },
    contacts: { total: n(contacts?.total), new_in_period: n(contacts?.new_in_period), subscribed: n(contacts?.subscribed), opted_out: n(contacts?.total) - n(contacts?.subscribed) },
    conversations: { total: n(conv?.conversations), messages_received: n(conv?.received), messages_sent: n(conv?.sent) },
    // chat messages the team and the bots sent, by WhatsApp's own status (messages from before Phase 38 have no status: "unknown")
    delivery: { sent: (st.sent ?? 0) + (st.delivered ?? 0) + (st.read ?? 0), delivered: (st.delivered ?? 0) + (st.read ?? 0), read: st.read ?? 0, failed: st.failed ?? 0, unknown: st.unknown ?? 0 },
    inbox: { waiting: n(inbox?.waiting), unassigned: n(inbox?.unassigned), with_team: n(inbox?.with_team) },
    campaigns: camp.map((c: any) => ({ id: c.id, name: c.name, created_at: c.created_at, audience: n(c.audience), sent: n(c.sent), delivered: n(c.delivered), read: n(c.read_n), failed: n(c.failed) })),
    automations: { bots: n(flows?.bots), sequences: n(flows?.sequences), workflows: n(flows?.workflows) },
    chats_24h: n(recent?.n),
    latest_campaign: latest ? { id: latest.id, name: latest.name, status: latest.status, launched_at: latest.launched_at, finished_at: latest.finished_at, people: n(latest.people), sent: n(latest.sent), delivered: n(latest.delivered), read: n(latest.read_n), failed: n(latest.failed) } : null,
    leads: n(leads?.n),
    payments: { count: n(pay?.n), amount: Number(pay?.amount ?? 0) },
    agents: agents.map((a: any) => ({ id: a.id, name: a.full_name, replies: n(a.replies), chats: n(a.chats) })),
    series: series.map((s: any) => ({ day: String(s.day instanceof Date ? s.day.toISOString().slice(0, 10) : s.day).slice(0, 10), received: n(s.received), sent: n(s.sent) })),
    numbers: conns,
  });
}));
function offsetOf(tz: string) {
  const v = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+00:00';
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(v); return m ? `${m[1]}:${m[2] ?? '00'}` : '+00:00';
}

// ------------------------------------------------------------------ consent (opt-in / opt-out with source, time and purpose)
overviewRouter.get('/consent', read, wrap(async (req, res) => {
  const phone = normalizeMobile(String(req.query.phone ?? '')); if (!phone) throw badRequest('Enter a valid mobile number.');
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT k.id, k.status, k.source, k.purpose, k.note, k.created_at, u.full_name AS by_user FROM wa_consents k LEFT JOIN users u ON u.id = k.by_user_id WHERE k.org_id = $1 AND k.phone = $2 ORDER BY k.id DESC LIMIT 50`, [orgId, phone]);
  const out = await queryOne(`SELECT reason, created_at FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  ok(res, { phone, opted_out: !!out, opted_out_reason: out?.reason ?? null, history: rows });
}));
overviewRouter.post('/consent', requirePerm('crm:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ phone: z.string().trim().min(8).max(20), status: z.enum(['opt_in', 'opt_out']), source: z.enum(['website_form', 'import', 'staff', 'ad', 'api', 'paper_form', 'whatsapp_keyword']).default('staff'), purpose: z.string().trim().min(2).max(120), note: z.string().trim().max(300).optional().nullable() }), req.body);
  const phone = normalizeMobile(b.phone); if (!phone) throw badRequest('Enter a valid mobile number.');
  const orgId = orgIdOf(req);
  await recordConsent(orgId, phone, b.status, b.source, b.purpose, b.note ?? null, req.user!.id);
  await audit({ orgId, actor: req.user, action: b.status === 'opt_in' ? 'engage.opt_in' : 'engage.opt_out', entityType: 'wa_contact', entityId: phone.replace(/\d(?=\d{4})/g, '•'), next: { source: b.source, purpose: b.purpose }, req });
  ok(res, { phone, status: b.status }, undefined, 201);
}));
/** One place that changes consent: the history row, the suppression list, and the contact's opt-in time. */
export async function recordConsent(orgId: string, phone: string, status: 'opt_in' | 'opt_out', source: string, purpose: string | null, note: string | null, userId: string | null) {
  await tx(async (db) => {
    await exec(`INSERT INTO wa_consents (org_id, phone, status, source, purpose, note, by_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [orgId, phone, status, source, purpose, note, userId], db);
    if (status === 'opt_out') await exec(`INSERT IGNORE INTO whatsapp_optouts (id, org_id, phone, reason) VALUES ($1,$2,$3,$4)`, [newId(), orgId, phone, `Opted out (${source})`.slice(0, 200)], db);
    else {
      await exec(`DELETE FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone], db);
      await exec(`INSERT INTO wa_contacts (org_id, phone, opted_in_at, channel) VALUES ($1,$2,NOW(3),'whatsapp') ON DUPLICATE KEY UPDATE opted_in_at = NOW(3)`, [orgId, phone], db);
    }
  });
  const { emit } = await import('./workflows.js');   // Phase 41
  await emit(orgId, status === 'opt_in' ? 'contact.opted_in' : 'contact.opted_out', phone, { source });
}
