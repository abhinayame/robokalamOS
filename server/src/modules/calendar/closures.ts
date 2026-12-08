import { Router } from 'express';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { addDays, zonedToUtc } from '../attendance/time.js';
import { todayIn } from '../fees/money.js';

/**
 * Phase 45: the holiday calendar. Closing a branch (or the whole centre) for some days can cancel its classes or move each one to the same
 * weekday and time after the closure, sends ONE notice per family (WhatsApp inside the 24-hour window, else an approved template the admin
 * picks, else e-mail) and pauses reminders for those families while it lasts. Removing the closure puts the classes back.
 */
export const closuresRouter = Router();
closuresRouter.use(requireOrg);
const manage = requirePerm('calendar:manage');
const read = requireAnyPerm('calendar:manage', 'attendance:read', 'attendance:manage');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

const body = z.object({
  title: z.string().trim().min(2, 'Name the holiday, e.g. "Diwali break".').max(160),
  branch_id: uuid.nullable().default(null),
  from_date: date, to_date: date,
  class_action: z.enum(['cancel', 'shift', 'none']).default('cancel'),
  notify: z.boolean().default(true),
  notice_text: z.string().trim().max(900).nullish(),
  template_id: uuid.nullish(),                       // an approved template with one variable, for families outside the 24-hour window
}).superRefine((v, c) => {
  if (v.to_date < v.from_date) c.addIssue({ code: 'custom', path: ['to_date'], message: 'Must be on or after the first day.' });
  if (addDays(v.from_date, 62) < v.to_date) c.addIssue({ code: 'custom', path: ['to_date'], message: 'Close for at most two months at a time.' });
});

async function scope(orgId: string, branchId: string | null, from: string, to: string, tz: string, db?: Db) {
  const p = new Params();
  const rows = await query(`SELECT s.id, s.batch_id, s.starts_at, s.ends_at, b.name AS batch FROM class_sessions s JOIN batches b ON b.id = s.batch_id AND b.deleted_at IS NULL
      WHERE s.org_id = ${p.add(orgId)} AND s.status = 'scheduled' AND s.starts_at >= ${p.add(zonedToUtc(from, '00:00', tz))} AND s.starts_at < ${p.add(zonedToUtc(addDays(to, 1), '00:00', tz))}
      ${branchId ? `AND b.branch_id = ${p.add(branchId)}` : ''} ORDER BY s.starts_at LIMIT 5000`, p.values, db);
  return rows;
}
/** One row per family number (a parent's mobile, else the learner's own) for the learners of a branch (or all). */
async function families(orgId: string, branchId: string | null) {
  const p = new Params();
  return query(`SELECT COALESCE(pa.mobile, l.mobile) AS phone, MAX(pa.email) AS email, MAX(COALESCE(pa.full_name, l.full_name)) AS name, MIN(l.id) AS learner_id
      FROM learners l JOIN learner_batch_memberships m ON m.learner_id = l.id AND m.status = 'active' JOIN batches b ON b.id = m.batch_id AND b.deleted_at IS NULL
      LEFT JOIN learner_parents lp ON lp.learner_id = l.id AND lp.is_primary = TRUE LEFT JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL
     WHERE l.org_id = ${p.add(orgId)} AND l.deleted_at IS NULL ${branchId ? `AND b.branch_id = ${p.add(branchId)}` : ''} AND COALESCE(pa.mobile, l.mobile) IS NOT NULL
     GROUP BY COALESCE(pa.mobile, l.mobile) LIMIT 20000`, p.values);
}
const orgTz = async (orgId: string) => (await queryOne(`SELECT timezone, COALESCE(brand_app_name, name) AS name, brand_color FROM organizations WHERE id = $1`, [orgId]))!;
const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const defaultNotice = (b: z.infer<typeof body>, branch: string | null) =>
  `${b.title}: ${branch ? `our ${branch} centre` : 'our centre'} is closed ${b.from_date === b.to_date ? `on ${fmtDay(b.from_date)}` : `from ${fmtDay(b.from_date)} to ${fmtDay(b.to_date)}`}. ${b.class_action === 'shift' ? 'Classes on these days move to the same day and time the week after.' : b.class_action === 'cancel' ? 'There are no classes on these days.' : ''} Reminders are paused till we reopen.`.replace(/\s+/g, ' ').trim();

closuresRouter.get('/', read, wrap(async (req, res) => {
  ok(res, await query(`SELECT c.*, b.name AS branch_name, u.full_name AS created_by_name FROM closures c LEFT JOIN branches b ON b.id = c.branch_id LEFT JOIN users u ON u.id = c.created_by
      WHERE c.org_id = $1 AND c.status = 'active' ORDER BY c.from_date DESC LIMIT 200`, [orgIdOf(req)]));
}));

/** What closing would do, before anything changes. */
closuresRouter.post('/preview', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(body, req.body); const o = await orgTz(orgId);
  const branch = b.branch_id ? await queryOne(`SELECT name FROM branches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.branch_id, orgId]) : null;
  if (b.branch_id && !branch) throw badRequest('Choose a branch.', [{ field: 'branch_id', message: 'Not found.' }]);
  const s = await scope(orgId, b.branch_id, b.from_date, b.to_date, o.timezone || 'Asia/Kolkata');
  const fams = b.notify ? await families(orgId, b.branch_id) : [];
  ok(res, { sessions: s.length, batches: [...new Set(s.map((x) => x.batch))].slice(0, 30), families: fams.length, notice: b.notice_text || defaultNotice(b, branch?.name ?? null) });
}));

closuresRouter.post('/', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(body, req.body); const o = await orgTz(orgId); const tz = o.timezone || 'Asia/Kolkata';
  const branch = b.branch_id ? await queryOne(`SELECT name FROM branches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.branch_id, orgId]) : null;
  if (b.branch_id && !branch) throw badRequest('Choose a branch.', [{ field: 'branch_id', message: 'Not found.' }]);
  if (b.to_date < todayIn(tz)) throw badRequest('These days are already over.', [{ field: 'to_date', message: 'Choose today or later.' }]);
  const tpl = b.template_id ? await queryOne(`SELECT id, aisensy_campaign_name, language, variable_names, status FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [b.template_id, orgId]) : null;
  if (b.template_id) {
    const vars = tpl ? (typeof tpl.variable_names === 'string' ? JSON.parse(tpl.variable_names || '[]') : tpl.variable_names ?? []) : [];
    if (!tpl || tpl.status !== 'active' || vars.length !== 1) throw badRequest('Choose an approved template with exactly one variable (the notice).', [{ field: 'template_id', message: 'Needs one variable.' }]);
  }
  const overlap = await queryOne(`SELECT title FROM closures WHERE org_id = $1 AND status = 'active' AND from_date <= $3 AND to_date >= $2 AND (branch_id <=> $4 OR branch_id IS NULL OR $4 IS NULL)`, [orgId, b.from_date, b.to_date, b.branch_id]);
  if (overlap) throw conflict(`These days overlap "${overlap.title}". Remove that one first or pick other days.`, 'OVERLAP', [{ field: 'from_date', message: 'Overlaps another closure.' }]);
  const notice = b.notice_text || defaultNotice(b, branch?.name ?? null);
  const id = newId();
  const counts = await tx(async (db) => {
    await exec(`INSERT INTO closures (id, org_id, branch_id, title, from_date, to_date, class_action, notice_text, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, orgId, b.branch_id, b.title, b.from_date, b.to_date, b.class_action, b.notify ? notice : null, req.user!.id], db);
    let cancelled = 0; let moved = 0;
    if (b.class_action !== 'none') for (const s of await scope(orgId, b.branch_id, b.from_date, b.to_date, tz, db)) {
      if (b.class_action === 'shift') {
        // same weekday and time, the first week after the closure
        let start = new Date(s.starts_at); const len = s.ends_at ? new Date(s.ends_at).getTime() - start.getTime() : null;
        const after = zonedToUtc(addDays(b.to_date, 1), '00:00', tz).getTime();
        while (start.getTime() < after) start = new Date(start.getTime() + 7 * 86_400_000);
        try {
          await exec(`UPDATE class_sessions SET moved_from = starts_at, starts_at = $2, ends_at = $3, closure_id = $4 WHERE id = $1`, [s.id, start, len != null ? new Date(start.getTime() + len) : null, id], db);
          moved++; continue;
        } catch (e: any) { if (e?.errno !== 1062) throw e; }        // the batch already has a class then: cancel this one instead
      }
      await exec(`UPDATE class_sessions SET status = 'cancelled', cancel_reason = $2, closure_id = $3 WHERE id = $1`, [s.id, `Closed: ${b.title}`.slice(0, 255), id], db);
      cancelled++;
    }
    await exec(`UPDATE closures SET sessions_cancelled = $2, sessions_moved = $3 WHERE id = $1`, [id, cancelled, moved], db);
    return { cancelled, moved };
  });
  const sent = b.notify ? await sendNotice(orgId, id, b.branch_id, notice, tpl, o) : { whatsapp: 0, template: 0, email: 0, not_reached: 0 };
  await audit({ orgId, actor: req.user, action: 'calendar.closed', entityType: 'closure', entityId: id, next: { ...b, ...counts, sent }, req });
  ok(res, { id, ...counts, sent, notice: b.notify ? notice : null }, undefined, 201);
}));

/** One notice per family, by the cheapest honest way that reaches them; families who opted out of WhatsApp get e-mail only. */
async function sendNotice(orgId: string, closureId: string, branchId: string | null, text: string, tpl: any, o: { name: string; brand_color?: string | null }) {
  const out = { whatsapp: 0, template: 0, email: 0, not_reached: 0 };
  const { runWithCtx } = await import('../engage/context.js'); const { send } = await import('../bots/runtime.js');
  const { sendTemplateMessage } = await import('../comms/aisensy.js');
  const { isConfigured: emailOn } = await import('../email/provider.js'); const { queueMessage } = await import('../email/outbox.js');
  for (const f of await families(orgId, branchId)) {
    try {
      const optedOut = !!(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, f.phone]));
      const open = !optedOut && !!(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2 AND last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)`, [orgId, f.phone]));
      if (open && (await runWithCtx({ orgId }, () => send(f.phone, { type: 'text', text }, { orgId }))).ok) { out.whatsapp++; continue; }
      if (!optedOut && tpl && (await runWithCtx({ orgId }, () => sendTemplateMessage({ destination: f.phone, campaignName: tpl.aisensy_campaign_name, userName: f.name ?? '', templateParams: [text], language: tpl.language }))).ok) { out.template++; continue; }
      if (f.email && emailOn()) { await queueMessage({ orgId, orgName: o.name, color: o.brand_color ?? undefined, to: f.email, toName: f.name, subject: 'Centre closed: classes update', category: 'transactional', learnerId: f.learner_id, dedupeKey: `closure:${closureId}:${f.phone}`, paragraphs: [text] } as any); out.email++; continue; }
      out.not_reached++;
    } catch (e) { logger.warn({ err: e }, 'closure notice not sent'); out.not_reached++; }
  }
  await exec(`UPDATE closures SET notice_sent_at = NOW(3), notice_count = $2 WHERE id = $1`, [closureId, out.whatsapp + out.template + out.email]);
  return out;
}

/** Remove a closure: cancelled classes come back, moved classes go back to their day (when that time is still free). */
closuresRouter.delete('/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const out = await tx(async (db) => {
    const c = await queryOne(`SELECT * FROM closures WHERE id = $1 AND org_id = $2 AND status = 'active' FOR UPDATE`, [id, orgId], db); if (!c) throw notFound('Closure');
    const r1 = await exec(`UPDATE class_sessions SET status = 'scheduled', cancel_reason = NULL, closure_id = NULL WHERE closure_id = $1 AND status = 'cancelled' AND starts_at > NOW(3)`, [id], db);
    let back = 0;
    for (const s of await query(`SELECT id, starts_at, ends_at, moved_from FROM class_sessions WHERE closure_id = $1 AND moved_from IS NOT NULL AND status = 'scheduled'`, [id], db)) {
      const len = s.ends_at ? new Date(s.ends_at).getTime() - new Date(s.starts_at).getTime() : null;
      try { await exec(`UPDATE class_sessions SET starts_at = moved_from, ends_at = $2, moved_from = NULL, closure_id = NULL WHERE id = $1`, [s.id, len != null ? new Date(new Date(s.moved_from).getTime() + len) : null], db); back++; }
      catch (e: any) { if (e?.errno !== 1062) throw e; }
    }
    await exec(`UPDATE closures SET status = 'removed' WHERE id = $1`, [id], db);
    return { restored: r1.affectedRows, moved_back: back };
  });
  await audit({ orgId, actor: req.user, action: 'calendar.reopened', entityType: 'closure', entityId: id, next: out, req });
  ok(res, out);
}));

/**
 * Reminders pause for families of a closed branch (or every family when the whole centre is closed) while the closure lasts.
 * A receipt for money just paid still goes out. What is held back is not marked as sent, so it can go after the reopening.
 */
export async function withoutClosed<T extends { learner_id: string }>(orgId: string, kind: string, items: T[], today: string): Promise<T[]> {
  if (!items.length || kind === 'fee_paid') return items;
  const closed = await query(`SELECT branch_id FROM closures WHERE org_id = $1 AND status = 'active' AND from_date <= $2 AND to_date >= $2`, [orgId, today]);
  if (!closed.length) return items;
  if (closed.some((c) => c.branch_id == null)) return [];
  const p = new Params();
  const held = new Set((await query(`SELECT DISTINCT m.learner_id FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id WHERE m.status = 'active' AND b.org_id = ${p.add(orgId)} AND b.branch_id IN ${p.in(closed.map((c) => c.branch_id))}
      UNION SELECT l.id FROM learners l WHERE l.org_id = ${p.add(orgId)} AND l.branch_id IN ${p.in(closed.map((c) => c.branch_id))}`, p.values)).map((r) => r.learner_id as string));
  return items.filter((i) => !held.has(i.learner_id));
}
