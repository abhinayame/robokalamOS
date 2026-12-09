import { Router } from 'express';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { todayIn } from '../fees/money.js';

/**
 * Phase 46: school grades. Every learner can carry the grade they are in at school (0 = KG, 1–12, 13 = finished school), and once a
 * year — from the month the school year starts (June by default) — an admin moves everyone up by one with a preview first and an undo
 * after. A grade set or changed on or after the first day of the new school year already counts for that year and is not moved again.
 */
export const gradesRouter = Router();
gradesRouter.use(requireOrg);
const read = requirePerm('learner:read');
const manage = requirePerm('learner:update');

export const gradeLabel = (g: number | null | undefined) => g == null ? null : g === 0 ? 'KG' : g === 13 ? 'Finished school' : `Grade ${g}`;

/** The school year the organization is in today: its label (2026-27) and first day (YYYY-MM-01). */
export function schoolYear(today: string, startMonth: number) {
  const [y, m] = today.split('-').map(Number);
  const startYear = m >= startMonth ? y : y - 1;
  return { label: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`, starts: `${startYear}-${String(startMonth).padStart(2, '0')}-01` };
}

async function context(orgId: string) {
  const org = await queryOne(`SELECT timezone, school_year_month FROM organizations WHERE id = $1`, [orgId]);
  const today = todayIn(org?.timezone || 'Asia/Kolkata');
  return { today, month: Number(org?.school_year_month ?? 6), ...schoolYear(today, Number(org?.school_year_month ?? 6)) };
}

/** Learners the move-up for this school year would change (not deleted, not archived, grade known, below "finished", set before the year began). */
const dueWhere = `l.org_id = $1 AND l.deleted_at IS NULL AND l.status <> 'archived' AND l.grade IS NOT NULL AND l.grade < 13
  AND (l.grade_as_of IS NULL OR l.grade_as_of < $2)`;

gradesRouter.get('/', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const c = await context(orgId);
  const [dist, unknown, due, active, history] = await Promise.all([
    query(`SELECT grade, count(*) AS n FROM learners WHERE org_id = $1 AND deleted_at IS NULL AND status <> 'archived' AND grade IS NOT NULL GROUP BY grade ORDER BY grade`, [orgId]),
    queryOne(`SELECT count(*) AS n FROM learners WHERE org_id = $1 AND deleted_at IS NULL AND status <> 'archived' AND grade IS NULL`, [orgId]),
    queryOne(`SELECT count(*) AS n FROM learners l WHERE ${dueWhere}`, [orgId, c.starts]),
    queryOne(`SELECT id, moved, run_at FROM grade_promotions WHERE org_id = $1 AND school_year = $2 AND undone_at IS NULL`, [orgId, c.label]),
    query(`SELECT g.id, g.school_year, g.moved, g.run_at, g.undone_at, u.full_name AS run_by_name, v.full_name AS undone_by_name
             FROM grade_promotions g LEFT JOIN users u ON u.id = g.run_by LEFT JOIN users v ON v.id = g.undone_by
            WHERE g.org_id = $1 ORDER BY g.run_at DESC LIMIT 20`, [orgId]),
  ]);
  ok(res, {
    school_year: c.label, year_starts: c.starts, start_month: c.month,
    distribution: dist.map((d: any) => ({ grade: Number(d.grade), label: gradeLabel(Number(d.grade)), learners: Number(d.n) })),
    no_grade: Number(unknown!.n),
    due: Number(due!.n),
    done_this_year: active ? { id: active.id, moved: Number(active.moved), run_at: active.run_at } : null,
    history,
  });
}));

/** Change the month the school year starts. */
gradesRouter.put('/settings', manage, wrap(async (req, res) => {
  const b = parse(z.object({ start_month: z.number().int().min(1).max(12) }), req.body);
  const orgId = orgIdOf(req);
  await exec(`UPDATE organizations SET school_year_month = $2 WHERE id = $1`, [orgId, b.start_month]);
  await audit({ orgId, actor: req.user, action: 'grades.settings', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { start_month: b.start_month });
}));

/** What the move-up would do: counts per grade and a sample of names. Changes nothing. */
gradesRouter.get('/preview', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const c = await context(orgId);
  const groups = await query(`SELECT l.grade, count(*) AS n FROM learners l WHERE ${dueWhere} GROUP BY l.grade ORDER BY l.grade`, [orgId, c.starts]);
  const sample = await query(`SELECT l.id, l.full_name, l.learner_code, l.grade FROM learners l WHERE ${dueWhere} ORDER BY l.grade, l.full_name LIMIT 50`, [orgId, c.starts]);
  const already = await queryOne(`SELECT count(*) AS n FROM learners l WHERE l.org_id = $1 AND l.deleted_at IS NULL AND l.status <> 'archived' AND l.grade IS NOT NULL AND l.grade_as_of >= $2`, [orgId, c.starts]);
  ok(res, {
    school_year: c.label, year_starts: c.starts,
    moves: groups.map((g: any) => ({ from: Number(g.grade), from_label: gradeLabel(Number(g.grade)), to: Number(g.grade) + 1, to_label: gradeLabel(Number(g.grade) + 1), learners: Number(g.n) })),
    total: groups.reduce((s: number, g: any) => s + Number(g.n), 0),
    already_current: Number(already!.n),
    sample: sample.map((s: any) => ({ ...s, grade: Number(s.grade), label: gradeLabel(Number(s.grade)), next_label: gradeLabel(Number(s.grade) + 1) })),
  });
}));

/** Move everyone up by one for this school year. Runs once per school year (undo first to run again). */
gradesRouter.post('/promote', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const c = await context(orgId);
  const id = newId();
  const moved = await tx(async (db) => {
    const exists = await queryOne(`SELECT id FROM grade_promotions WHERE org_id = $1 AND school_year = $2 AND undone_at IS NULL FOR UPDATE`, [orgId, c.label], db);
    if (exists) throw conflict(`Grades were already moved up for ${c.label}. Undo that first if you need to run it again.`, 'ALREADY_PROMOTED');
    const rows = await query(`SELECT l.id, l.grade FROM learners l WHERE ${dueWhere} FOR UPDATE`, [orgId, c.starts], db);
    try {
      await exec(`INSERT INTO grade_promotions (id, org_id, school_year, moved, run_by) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, c.label, rows.length, req.user!.id], db);
    } catch (e: any) {
      if (e?.code === 'ER_DUP_ENTRY') throw conflict(`Grades were already moved up for ${c.label}.`, 'ALREADY_PROMOTED');
      throw e;
    }
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const p = new Params();
      await exec(`INSERT INTO grade_promotion_items (promotion_id, learner_id, from_grade, to_grade) VALUES ${chunk.map((r: any) =>
        `(${p.add(id)}, ${p.add(r.id)}, ${p.add(Number(r.grade))}, ${p.add(Number(r.grade) + 1)})`).join(', ')}`, p.values, db);
    }
    await exec(`UPDATE learners l JOIN grade_promotion_items i ON i.learner_id = l.id AND i.promotion_id = $1
                   SET l.grade = i.to_grade, l.grade_as_of = $2, l.grade_source = 'promotion' WHERE l.org_id = $3`, [id, c.today, orgId], db);
    await audit({ orgId, actor: req.user, action: 'grades.promoted', entityType: 'grade_promotion', entityId: id, next: { school_year: c.label, moved: rows.length }, req }, db);
    return rows.length;
  });
  ok(res, { id, school_year: c.label, moved }, undefined, 201);
}));

/** Undo a move-up: learners still at the grade it gave them go back; anyone changed by hand since then is left alone. */
gradesRouter.post('/promotions/:id/undo', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id);
  const orgId = orgIdOf(req);
  const out = await tx(async (db) => {
    const g = await queryOne(`SELECT * FROM grade_promotions WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db);
    if (!g) throw notFound('Grade move-up');
    if (g.undone_at) throw conflict('This move-up was already undone.', 'ALREADY_UNDONE');
    const r = await exec(`UPDATE learners l JOIN grade_promotion_items i ON i.learner_id = l.id AND i.promotion_id = $1
                             SET l.grade = i.from_grade, l.grade_source = 'promotion'
                           WHERE l.org_id = $2 AND l.grade = i.to_grade AND l.grade_source = 'promotion'`, [id, orgId], db);
    const restored = Number((r as any)?.affectedRows ?? (r as any)?.rowCount ?? 0);
    // Put the "as of" date back to before the year started so the next run picks them up again.
    await exec(`UPDATE learners l JOIN grade_promotion_items i ON i.learner_id = l.id AND i.promotion_id = $1
                   SET l.grade_as_of = DATE_SUB(l.grade_as_of, INTERVAL 1 YEAR)
                 WHERE l.org_id = $2 AND l.grade = i.from_grade AND l.grade_source = 'promotion'`, [id, orgId], db);
    await exec(`UPDATE grade_promotions SET undone_at = NOW(3), undone_by = $2 WHERE id = $1`, [id, req.user!.id], db);
    await audit({ orgId, actor: req.user, action: 'grades.promotion_undone', entityType: 'grade_promotion', entityId: id, next: { restored, skipped: Number(g.moved) - restored }, req }, db);
    return { restored, skipped: Number(g.moved) - restored };
  });
  ok(res, out);
}));
