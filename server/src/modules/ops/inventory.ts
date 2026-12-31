import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { fromPaise, toPaise } from '../fees/money.js';

/**
 * Phase 36: kits, parts, tools and merchandise, counted per branch ('' = main store). Every change is a move, so the history explains
 * every number: receive, issue (to a child or a batch), return, adjust (count corrections), transfer between places.
 */
export const inventory = Router(); // mounted at /api/ops
inventory.use(requireOrg);
const read = requirePerm('inventory:read'); const manage = requirePerm('inventory:manage');
const place = z.string().uuid().or(z.literal('')).default('');

async function ownItem(orgId: string, id: string, db?: Db) { const i = await queryOne(`SELECT * FROM inventory_items WHERE id = $1 AND org_id = $2`, [id, orgId], db); if (!i) throw notFound('Item'); return i; }
async function ownBranch(orgId: string, branchId: string, db?: Db) {
  if (!branchId) return;
  if (!(await queryOne(`SELECT 1 AS x FROM branches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [branchId, orgId], db))) throw notFound('Branch');
}
/** Change the stock of one item at one place and record why. Never lets stock go below zero. */
export async function move(db: Db, a: { orgId: string; itemId: string; branchId: string; kind: string; qty: number; learnerId?: string | null; batchId?: string | null; note?: string | null; unitCost?: number | null; userId: string | null; workshopId?: string | null; visitId?: string | null }) {
  await exec(`INSERT INTO inventory_stock (item_id, branch_id, qty) VALUES ($1,$2,0) ON DUPLICATE KEY UPDATE qty = qty`, [a.itemId, a.branchId], db);
  const s = await queryOne(`SELECT qty FROM inventory_stock WHERE item_id = $1 AND branch_id = $2 FOR UPDATE`, [a.itemId, a.branchId], db);
  const now = Number(s?.qty ?? 0);
  if (now + a.qty < 0) throw conflict(`Only ${now} in stock there.`, 'NOT_ENOUGH_STOCK');
  await exec(`UPDATE inventory_stock SET qty = qty + $3 WHERE item_id = $1 AND branch_id = $2`, [a.itemId, a.branchId, a.qty], db);
  await exec(`INSERT INTO inventory_moves (id, org_id, item_id, branch_id, kind, qty_change, learner_id, batch_id, unit_cost_paise, note, created_by, workshop_id, visit_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [newId(), a.orgId, a.itemId, a.branchId, a.kind, a.qty, a.learnerId ?? null, a.batchId ?? null, a.unitCost ?? null, a.note ?? null, a.userId, a.workshopId ?? null, a.visitId ?? null], db);
  return now + a.qty;
}

inventory.get('/inventory', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const items = await query(`SELECT i.*, COALESCE((SELECT SUM(qty) FROM inventory_stock s WHERE s.item_id = i.id), 0) AS total,
      COALESCE((SELECT SUM(-m.qty_change) FROM inventory_moves m WHERE m.item_id = i.id AND m.kind = 'issue' AND m.created_at > DATE_SUB(NOW(3), INTERVAL 30 DAY)), 0) AS issued_30d
    FROM inventory_items i WHERE i.org_id = $1 ORDER BY i.active DESC, i.category, i.name`, [orgId]);
  const stock = await query(`SELECT s.item_id, s.branch_id, s.qty FROM inventory_stock s JOIN inventory_items i ON i.id = s.item_id AND i.org_id = $1`, [orgId]);
  const branches = await query(`SELECT id, name FROM branches WHERE org_id = $1 AND deleted_at IS NULL ORDER BY name`, [orgId]);
  const by = new Map<string, Record<string, number>>(); for (const s of stock) { const m = by.get(s.item_id) ?? {}; m[s.branch_id] = Number(s.qty); by.set(s.item_id, m); }
  const list = items.map((i) => { const total = Number(i.total); const out = Number(i.issued_30d);
    return { id: i.id, name: i.name, sku: i.sku, category: i.category, unit: i.unit, cost: Number(fromPaise(Number(i.cost_paise))), price: Number(fromPaise(Number(i.price_paise))), reorder_level: Number(i.reorder_level), active: !!i.active,
      total, by_place: by.get(i.id) ?? {}, issued_30d: out, low: !!i.active && total <= Number(i.reorder_level), days_left: out > 0 ? Math.floor(total / (out / 30)) : null, stock_value: Number(fromPaise(total * Number(i.cost_paise))) }; });
  ok(res, { places: [{ id: '', name: 'Main store' }, ...branches], items: list, totals: { items: list.filter((i) => i.active).length, low: list.filter((i) => i.low).length, value: Math.round(list.reduce((s, i) => s + i.stock_value, 0) * 100) / 100 } });
}));
const itemBody = z.object({ name: z.string().trim().min(2).max(120), sku: z.string().trim().toUpperCase().min(1).max(40).regex(/^[A-Z0-9._-]+$/, 'Use letters, digits, dot, dash or underscore.'),
  category: z.enum(['kit', 'component', 'tool', 'merch']).default('kit'), unit: z.string().trim().min(1).max(16).default('pcs'), cost: z.number().min(0).max(10_000_000).default(0), price: z.number().min(0).max(10_000_000).default(0),
  reorder_level: z.number().int().min(0).max(1_000_000).default(0), active: z.boolean().default(true) });
inventory.post('/inventory/items', manage, wrap(async (req, res) => {
  const b = parse(itemBody, req.body); const orgId = orgIdOf(req); const id = newId();
  await exec(`INSERT INTO inventory_items (id, org_id, name, sku, category, unit, cost_paise, price_paise, reorder_level, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, orgId, b.name, b.sku, b.category, b.unit, toPaise(b.cost), toPaise(b.price), b.reorder_level, b.active])
    .catch((e) => { if (e?.errno === 1062) throw conflict(`An item with code ${b.sku} already exists.`, 'DUPLICATE'); throw e; });
  await audit({ orgId, actor: req.user, action: 'inventory.item_created', entityType: 'inventory_item', entityId: id, next: b, req });
  ok(res, { id }, undefined, 201);
}));
inventory.put('/inventory/items/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const i = await ownItem(orgId, parse(uuid, req.params.id)); const b = parse(itemBody, req.body);
  await exec(`UPDATE inventory_items SET name = $2, sku = $3, category = $4, unit = $5, cost_paise = $6, price_paise = $7, reorder_level = $8, active = $9 WHERE id = $1`, [i.id, b.name, b.sku, b.category, b.unit, toPaise(b.cost), toPaise(b.price), b.reorder_level, b.active])
    .catch((e) => { if (e?.errno === 1062) throw conflict(`An item with code ${b.sku} already exists.`, 'DUPLICATE'); throw e; });
  await audit({ orgId, actor: req.user, action: 'inventory.item_updated', entityType: 'inventory_item', entityId: i.id, next: b, req });
  ok(res, { saved: true });
}));

const moveBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('receive'), item_id: uuid, branch_id: place, qty: z.number().int().min(1).max(100_000), unit_cost: z.number().min(0).max(10_000_000).nullish(), note: z.string().trim().max(300).nullish() }),
  z.object({ kind: z.literal('issue'), item_id: uuid, branch_id: place, qty: z.number().int().min(1).max(10_000), learner_id: uuid.nullish(), batch_id: uuid.nullish(), note: z.string().trim().max(300).nullish() }),
  z.object({ kind: z.literal('return'), item_id: uuid, branch_id: place, qty: z.number().int().min(1).max(10_000), learner_id: uuid.nullish(), note: z.string().trim().max(300).nullish() }),
  z.object({ kind: z.literal('adjust'), item_id: uuid, branch_id: place, counted: z.number().int().min(0).max(1_000_000), note: z.string().trim().min(2, 'Say why the count changed.').max(300) }),
  z.object({ kind: z.literal('transfer'), item_id: uuid, branch_id: place, to_branch_id: place, qty: z.number().int().min(1).max(100_000), note: z.string().trim().max(300).nullish() }),
]);
inventory.post('/inventory/moves', manage, wrap(async (req, res) => {
  const b = parse(moveBody, req.body); const orgId = orgIdOf(req); const uid = req.user!.id;
  const out = await tx(async (db) => {
    const i = await ownItem(orgId, b.item_id, db); await ownBranch(orgId, b.branch_id, db);
    if (b.kind === 'receive') {
      const left = await move(db, { orgId, itemId: i.id, branchId: b.branch_id, kind: 'receive', qty: b.qty, unitCost: b.unit_cost == null ? null : toPaise(b.unit_cost), note: b.note, userId: uid });
      if (b.unit_cost != null) await exec(`UPDATE inventory_items SET cost_paise = $2 WHERE id = $1`, [i.id, toPaise(b.unit_cost)], db);   // the latest purchase price
      return { qty: left };
    }
    if (b.kind === 'issue' || b.kind === 'return') {
      if (b.learner_id && !(await queryOne(`SELECT 1 AS x FROM learners WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.learner_id, orgId], db))) throw notFound('Learner');
      const batch = b.kind === 'issue' ? b.batch_id ?? null : null;
      if (batch && !(await queryOne(`SELECT 1 AS x FROM batches WHERE id = $1 AND org_id = $2`, [batch, orgId], db))) throw notFound('Batch');
      return { qty: await move(db, { orgId, itemId: i.id, branchId: b.branch_id, kind: b.kind, qty: b.kind === 'issue' ? -b.qty : b.qty, learnerId: b.learner_id ?? null, batchId: batch, note: b.note, userId: uid }) };
    }
    if (b.kind === 'adjust') {
      const now = Number((await queryOne(`SELECT qty FROM inventory_stock WHERE item_id = $1 AND branch_id = $2`, [i.id, b.branch_id], db))?.qty ?? 0);
      if (now === b.counted) return { qty: now };
      return { qty: await move(db, { orgId, itemId: i.id, branchId: b.branch_id, kind: 'adjust', qty: b.counted - now, note: b.note, userId: uid }) };
    }
    if (b.to_branch_id === b.branch_id) throw badRequest('Pick a different place to move it to.');
    await ownBranch(orgId, b.to_branch_id, db);
    await move(db, { orgId, itemId: i.id, branchId: b.branch_id, kind: 'transfer_out', qty: -b.qty, note: b.note, userId: uid });
    return { qty: await move(db, { orgId, itemId: i.id, branchId: b.to_branch_id, kind: 'transfer_in', qty: b.qty, note: b.note, userId: uid }) };
  });
  await audit({ orgId, actor: req.user, action: `inventory.${b.kind}`, entityType: 'inventory_item', entityId: b.item_id, next: b, req });
  ok(res, out, undefined, 201);
}));
inventory.get('/inventory/moves', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const item = req.query.item_id ? parse(uuid, req.query.item_id) : null; const learner = req.query.learner_id ? parse(uuid, req.query.learner_id) : null;
  const where = [`m.org_id = $1`]; const args: unknown[] = [orgId];
  if (item) { args.push(item); where.push(`m.item_id = $${args.length}`); }
  if (learner) { args.push(learner); where.push(`m.learner_id = $${args.length}`); }
  ok(res, await query(`SELECT m.id, m.kind, m.qty_change, m.branch_id, COALESCE(br.name, 'Main store') AS place, m.note, m.created_at, i.name AS item, i.sku, l.full_name AS learner, b.name AS batch, u.full_name AS by_name
    FROM inventory_moves m JOIN inventory_items i ON i.id = m.item_id LEFT JOIN branches br ON br.id = m.branch_id LEFT JOIN learners l ON l.id = m.learner_id LEFT JOIN batches b ON b.id = m.batch_id LEFT JOIN users u ON u.id = m.created_by
    WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC LIMIT 200`, args));
}));
