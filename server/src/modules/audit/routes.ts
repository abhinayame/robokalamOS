import { Router } from 'express';
import { z } from 'zod';
import { Params, query, queryOne } from '../../db/pool.js';
import { badRequest } from '../../lib/errors.js';
import { ok, paging, parse, wrap } from '../../lib/http.js';
import { csvCell } from '../../lib/security.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';

const router = Router();
router.use(requireOrg);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const like = (s: string) => `%${s.replace(/[%_\\]/g, '\\$&')}%`;

/** Phase 59: the filters the audit viewer uses (dates in the organization's time zone, free-text search, CSV export). */
async function filters(req: any) {
  const q = parse(paging.extend({ entity_type: z.string().max(40).optional(), entity_id: z.string().max(80).optional(), action: z.string().max(60).optional(), actor_user_id: z.string().uuid().optional(),
    from: date.optional(), to: date.optional(), q: z.string().trim().max(100).optional(), format: z.enum(['json', 'csv']).default('json') }), req.query);
  const orgId = orgIdOf(req); const p = new Params();
  const where = [`a.org_id = ${p.add(orgId)}`];
  if (q.entity_type) where.push(`a.entity_type = ${p.add(q.entity_type)}`);
  if (q.entity_id) where.push(`a.entity_id = ${p.add(q.entity_id)}`);
  if (q.action) where.push(`a.action LIKE ${p.add(`${q.action.replace(/[%_\\]/g, '\\$&')}%`)}`);
  if (q.actor_user_id) where.push(`a.actor_user_id = ${p.add(q.actor_user_id)}`);
  if (q.from || q.to) {
    if (q.from && q.to && q.to < q.from) throw badRequest('The end date is before the start date.');
    const tz = (await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone || 'Asia/Kolkata';
    if (q.from) where.push(`a.created_at >= ${p.add(zonedToUtc(q.from, '00:00', tz))}`);
    if (q.to) { const d = new Date(`${q.to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); where.push(`a.created_at < ${p.add(zonedToUtc(d.toISOString().slice(0, 10), '00:00', tz))}`); }
  }
  if (q.q) { const t = p.add(like(q.q)); where.push(`(a.action LIKE ${t} OR a.entity_type LIKE ${t} OR a.entity_id LIKE ${t} OR a.actor_email LIKE ${t} OR a.ip LIKE ${t} OR CAST(a.new_data AS CHAR) LIKE ${t})`); }
  return { q, p, where: where.join(' AND ') };
}

router.get('/', requirePerm('audit:read'), wrap(async (req, res) => {
  const { q, p, where } = await filters(req);
  if (q.format === 'csv') {
    const rows = await query(`SELECT a.created_at, a.actor_email, a.action, a.entity_type, a.entity_id, a.ip, a.previous_data, a.new_data FROM audit_logs a WHERE ${where} ORDER BY a.id DESC LIMIT 10000`, p.values);
    const head = ['When (UTC)', 'Who', 'Action', 'Record type', 'Record id', 'IP', 'Before', 'After'];
    const js = (v: unknown) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 2000);
    const body = rows.map((r: any) => [new Date(r.created_at).toISOString(), r.actor_email ?? '', r.action, r.entity_type ?? '', r.entity_id ?? '', r.ip ?? '', js(r.previous_data), js(r.new_data)].map(csvCell).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="audit-log${q.from ? `-${q.from}` : ''}${q.to ? `-to-${q.to}` : ''}.csv"`);
    return res.send(`\ufeff${[head.join(','), ...body].join('\r\n')}`);
  }
  const total = (await queryOne(`SELECT count(*) AS n FROM audit_logs a WHERE ${where}`, p.values))!.n;
  const rows = await query(
    `SELECT a.id, a.action, a.entity_type, a.entity_id, a.previous_data, a.new_data, a.actor_user_id, a.actor_email, a.ip, a.created_at
       FROM audit_logs a WHERE ${where} ORDER BY a.id DESC LIMIT ${q.page_size} OFFSET ${(q.page - 1) * q.page_size}`, p.values);
  ok(res, rows, { page: q.page, page_size: q.page_size, total });
}));
/** What to offer in the viewer's drop-downs: the action areas, record types and people that appear in this organization's log. */
router.get('/facets', requirePerm('audit:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const areas = await query(`SELECT SUBSTRING_INDEX(action, '.', 1) AS area, COUNT(*) AS n FROM audit_logs WHERE org_id = $1 GROUP BY SUBSTRING_INDEX(action, '.', 1) ORDER BY n DESC LIMIT 60`, [orgId]);
  const types = await query(`SELECT entity_type, COUNT(*) AS n FROM audit_logs WHERE org_id = $1 AND entity_type IS NOT NULL GROUP BY entity_type ORDER BY n DESC LIMIT 80`, [orgId]);
  const actors = await query(`SELECT a.actor_user_id AS id, MAX(a.actor_email) AS email, COUNT(*) AS n FROM audit_logs a WHERE a.org_id = $1 AND a.actor_user_id IS NOT NULL GROUP BY a.actor_user_id ORDER BY n DESC LIMIT 100`, [orgId]);
  ok(res, { areas: areas.map((a: any) => ({ area: a.area, n: Number(a.n) })), types: types.map((t: any) => ({ type: t.entity_type, n: Number(t.n) })), actors: actors.map((a: any) => ({ ...a, n: Number(a.n) })) });
}));

export default router;
