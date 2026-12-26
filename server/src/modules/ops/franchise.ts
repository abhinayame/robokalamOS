import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireOrg, requirePerm, requireSuperAdmin } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';

/**
 * Phase 55: franchise centres. Each centre stays its own organization (its children, families and staff are separate and invisible to
 * the head office). The platform owner links a centre to its head-office organization with a royalty percentage. The head office then sees
 * per centre, for a month, only totals: active students, new admissions, fees collected (after refunds), the royalty due on that, and what
 * was received. Recording a receipt keeps a copy of the figures it was based on. A centre sees its own statement.
 * Mounted at /api/franchise.
 */
export const franchise = Router();
const monthRe = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const nextMonth = (m: string) => { const [y, mm] = m.split('-').map(Number); return mm === 12 ? `${y! + 1}-01` : `${y}-${String(mm! + 1).padStart(2, '0')}`; };
const p2 = (n: number) => n.toFixed(2);
const d10 = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

/** One centre's totals for a month. Fees are in rupees (payments keep rupees). */
export async function centreMonth(orgId: string, month: string) {
  const o = await queryOne(`SELECT id, name, timezone, royalty_percent, franchise_parent_id FROM organizations WHERE id = $1`, [orgId]);
  const tz = o?.timezone || 'Asia/Kolkata';
  const from = zonedToUtc(`${month}-01`, '00:00', tz); const to = zonedToUtc(`${nextMonth(month)}-01`, '00:00', tz);
  const fees = await queryOne(`SELECT COALESCE(SUM(amount - refunded_amount), 0) AS v FROM payments WHERE org_id = $1 AND status <> 'voided' AND paid_at >= $2 AND paid_at < $3`, [orgId, from, to]);
  const active = await queryOne(`SELECT COUNT(DISTINCT m.learner_id) AS n FROM learner_batch_memberships m JOIN learners l ON l.id = m.learner_id AND l.deleted_at IS NULL WHERE m.org_id = $1 AND m.status = 'active'`, [orgId]);
  const joined = await queryOne(`SELECT COUNT(DISTINCT m.learner_id) AS n FROM learner_batch_memberships m WHERE m.org_id = $1 AND m.joined_at >= $2 AND m.joined_at < $3
      AND NOT EXISTS (SELECT 1 FROM learner_batch_memberships x WHERE x.learner_id = m.learner_id AND x.joined_at < $2)`, [orgId, from, to]);
  const got = await queryOne(`SELECT collected_paise, percent, due_paise, received_on, reference FROM franchise_royalties WHERE org_id = $1 AND month = $2`, [orgId, month]);
  const collected = Number(fees?.v ?? 0); const pct = Number(o?.royalty_percent ?? 0);
  return { org_id: orgId, name: o?.name, royalty_percent: pct, active_students: Number(active?.n ?? 0), new_admissions: Number(joined?.n ?? 0), collected: p2(collected),
    royalty_due: p2(Math.round(collected * pct) / 100),
    received: got ? { amount: p2(Number(got.due_paise) / 100), on: d10(got.received_on), reference: got.reference, based_on_collected: p2(Number(got.collected_paise) / 100), percent: Number(got.percent) } : null };
}

// ---- head office
franchise.get('/', requireOrg, requirePerm('franchise:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ month: monthRe }), req.query);
  const kids = await query(`SELECT id FROM organizations WHERE franchise_parent_id = $1 ORDER BY name`, [orgId]);
  const centres: Awaited<ReturnType<typeof centreMonth>>[] = []; for (const k of kids) centres.push(await centreMonth(k.id, q.month));
  const sum = (f: (c: any) => number) => centres.reduce((a, c) => a + f(c), 0);
  ok(res, { month: q.month, centres, totals: { active_students: sum((c) => c.active_students), new_admissions: sum((c) => c.new_admissions), collected: p2(sum((c) => Number(c.collected))),
    royalty_due: p2(sum((c) => Number(c.royalty_due))), received: p2(sum((c) => Number(c.received?.amount ?? 0))) } });
}));
franchise.post('/royalties', requireOrg, requirePerm('franchise:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  if (!req.user!.isSuperAdmin && !req.user!.permissions.has('org:manage')) throw notFound('Page');
  const b = parse(z.object({ org_id: uuid, month: monthRe, received_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reference: z.string().trim().max(120).nullish() }), req.body);
  const c = await queryOne(`SELECT id FROM organizations WHERE id = $1 AND franchise_parent_id = $2`, [b.org_id, orgId]); if (!c) throw notFound('Centre');
  if (b.month >= new Date().toISOString().slice(0, 7)) throw badRequest('Record a royalty once the month has ended.');
  const m = await centreMonth(b.org_id, b.month);
  try {
    await exec(`INSERT INTO franchise_royalties (id, parent_org_id, org_id, month, collected_paise, percent, due_paise, received_on, reference, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [newId(), orgId, b.org_id, b.month, Math.round(Number(m.collected) * 100), m.royalty_percent, Math.round(Number(m.royalty_due) * 100), b.received_on, b.reference ?? null, req.user!.id]);
  } catch (e: any) { if (e?.errno === 1062) throw conflict('This month is already recorded for this centre.', 'DUPLICATE'); throw e; }
  await audit({ orgId, actor: req.user, action: 'franchise.royalty_received', entityType: 'organization', entityId: b.org_id, next: { month: b.month, due: m.royalty_due }, req });
  ok(res, { recorded: true, amount: m.royalty_due }, undefined, 201);
}));

// ---- a centre's own statement
franchise.get('/mine', requireOrg, requirePerm('ops:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const o = await queryOne(`SELECT o.franchise_parent_id, o.royalty_percent, p.name AS parent_name FROM organizations o LEFT JOIN organizations p ON p.id = o.franchise_parent_id WHERE o.id = $1`, [orgId]);
  if (!o?.franchise_parent_id) return void ok(res, { is_centre: false });
  const months: string[] = []; let m = new Date().toISOString().slice(0, 7);
  for (let i = 0; i < 6; i++) { months.push(m); const [y, mm] = m.split('-').map(Number); m = mm === 1 ? `${y! - 1}-12` : `${y}-${String(mm! - 1).padStart(2, '0')}`; }
  const rows: any[] = []; for (const mo of months) rows.push({ month: mo, ...(await centreMonth(orgId, mo)) });
  ok(res, { is_centre: true, head_office: o.parent_name, royalty_percent: Number(o.royalty_percent ?? 0), months: rows });
}));

// ---- platform owner: link centres to a head office
franchise.get('/platform', requireSuperAdmin, wrap(async (_req, res) => {
  ok(res, { orgs: await query(`SELECT o.id, o.name, o.franchise_parent_id, o.royalty_percent, p.name AS parent_name, (SELECT COUNT(*) FROM organizations k WHERE k.franchise_parent_id = o.id) AS centres
      FROM organizations o LEFT JOIN organizations p ON p.id = o.franchise_parent_id ORDER BY o.name`) });
}));
franchise.put('/platform/:id', requireSuperAdmin, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id);
  const b = parse(z.object({ parent_org_id: uuid.nullable(), royalty_percent: z.number().min(0).max(50).nullable() }), req.body);
  const o = await queryOne(`SELECT id, (SELECT COUNT(*) FROM organizations k WHERE k.franchise_parent_id = organizations.id) AS kids FROM organizations WHERE id = $1`, [id]); if (!o) throw notFound('Organization');
  if (b.parent_org_id) {
    if (b.parent_org_id === id) throw badRequest('An organization cannot be its own head office.');
    if (Number(o.kids) > 0) throw badRequest('This organization is itself a head office (it has centres), so it cannot be a centre.');
    const p = await queryOne(`SELECT franchise_parent_id FROM organizations WHERE id = $1`, [b.parent_org_id]);
    if (!p) throw notFound('Head office'); if (p.franchise_parent_id) throw badRequest('That organization is a centre itself. Pick the head office.');
  }
  await exec(`UPDATE organizations SET franchise_parent_id = $2, royalty_percent = $3 WHERE id = $1`, [id, b.parent_org_id, b.parent_org_id ? b.royalty_percent ?? 0 : null]);
  await audit({ orgId: id, actor: req.user, action: 'platform.franchise_link', entityType: 'organization', entityId: id, next: b, req });
  ok(res, { saved: true });
}));
