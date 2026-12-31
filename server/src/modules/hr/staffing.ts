import { query, queryOne } from '../../db/pool.js';

/**
 * Phase 61: who can take a class or a workshop. Shared by the substitute finder (when a trainer's leave is approved) and the
 * "suggest a trainer for this batch" list. Everything comes from records: approved leave, days marked away, the person's other
 * classes and workshops, and their skills and certificates against what the course needs.
 */
export async function trainers(orgId: string) {
  return query(`SELECT u.id, u.full_name FROM users u WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code = 'teacher') ORDER BY u.full_name`, [orgId]);
}

export interface Fit { needed: number; met: number; missing: string[]; expired: string[]; score: number }
/** How well each person's skills meet the course's needs on a date (a certificate that has expired by then does not count). */
export async function skillFit(orgId: string, courseId: string | null, userIds: string[], onDate: string) {
  const out = new Map<string, Fit>();
  const needs = courseId ? await query(`SELECT cs.skill_id, cs.min_level, s.name FROM hr_course_skills cs JOIN hr_skills s ON s.id = cs.skill_id WHERE cs.org_id = $1 AND cs.course_id = $2`, [orgId, courseId]) : [];
  const have = userIds.length ? await query(`SELECT user_id, skill_id, level, DATE_FORMAT(expires_on, '%Y-%m-%d') AS exp FROM hr_person_skills WHERE org_id = $1 AND user_id IN (${userIds.map((_, i) => `$${i + 2}`).join(',')})`, [orgId, ...userIds]) : [];
  for (const u of userIds) {
    const mine = have.filter((h: any) => h.user_id === u); let met = 0; const missing: string[] = []; const expired: string[] = []; let extra = 0;
    for (const n of needs) {
      const h = mine.find((x: any) => x.skill_id === n.skill_id);
      if (!h || Number(h.level) < Number(n.min_level)) { missing.push(n.name); continue; }
      if (h.exp && h.exp < onDate) { expired.push(n.name); continue; }
      met++; extra += Number(h.level) - Number(n.min_level);
    }
    out.set(u, { needed: needs.length, met, missing, expired, score: needs.length ? Math.round(met / needs.length * 100) + extra : 0 });
  }
  return out;
}

/** Why a person is not free in that time (empty: free). Times are UTC; ymd is the local date. */
export async function busyReasons(orgId: string, userId: string, start: Date, end: Date, ymd: string, except?: { sessionId?: string | null; workshopId?: string | null }) {
  const why: string[] = [];
  if (await queryOne(`SELECT 1 AS x FROM hr_leaves WHERE org_id = $1 AND user_id = $2 AND status IN ('approved','pending') AND $3 BETWEEN from_date AND to_date LIMIT 1`, [orgId, userId, ymd])) why.push('on leave (or asked for it)');
  if (await queryOne(`SELECT 1 AS x FROM trainer_unavailable WHERE org_id = $1 AND user_id = $2 AND $3 BETWEEN from_date AND to_date LIMIT 1`, [orgId, userId, ymd])) why.push('marked away');
  const cls = await queryOne(`SELECT b.name FROM class_sessions s JOIN batches b ON b.id = s.batch_id
     WHERE s.org_id = $1 AND s.status <> 'cancelled' AND s.id <> $5 AND s.starts_at < $4 AND COALESCE(s.ends_at, DATE_ADD(s.starts_at, INTERVAL 1 HOUR)) > $3
       AND (s.substitute_user_id = $2 OR (s.substitute_user_id IS NULL AND EXISTS (SELECT 1 FROM teacher_batch_memberships t WHERE t.batch_id = s.batch_id AND t.teacher_user_id = $2 AND t.status = 'active'))) LIMIT 1`,
    [orgId, userId, start, end, except?.sessionId ?? '']);
  if (cls) why.push(`teaching ${cls.name} then`);
  const ws = await queryOne(`SELECT school_name FROM school_workshops WHERE org_id = $1 AND trainer_id = $2 AND workshop_date = $3 AND status IN ('requested','confirmed') AND id <> $4 LIMIT 1`, [orgId, userId, ymd, except?.workshopId ?? '']);
  if (ws) why.push(`workshop at ${ws.school_name} that day`);
  return why;
}
/** Classes the person already has in the 7 days around a date: fewer is better for a fair share of extra work. */
export async function loadAround(orgId: string, userId: string, ymd: string) {
  return Number((await queryOne(`SELECT COUNT(DISTINCT s.id) AS n FROM class_sessions s JOIN teacher_batch_memberships t ON t.batch_id = s.batch_id AND t.teacher_user_id = $2 AND t.status = 'active'
     WHERE s.org_id = $1 AND s.status <> 'cancelled' AND s.starts_at BETWEEN DATE_SUB($3, INTERVAL 3 DAY) AND DATE_ADD($3, INTERVAL 4 DAY)`, [orgId, userId, ymd])).n);
}
