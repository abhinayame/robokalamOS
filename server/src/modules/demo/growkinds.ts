import { query, queryOne, type Db } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { progressUrl, renewalUrl } from './growtokens.js';

/** Phase 30 reminder candidates: course renewal, weekly progress notes and the four win-back groups. Same shape as the engine's. */
type Ctx = Record<string, string>;
interface Candidate { key: string; learner_id: string; ctx: Ctx }
interface RuleLike { id: string; org_id: string; kind: string; offset_value: number }
const LIMIT = 5000;
const dateLabel = (v: unknown, tz: string) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(String(v).length <= 10 ? `${v}T00:00:00Z` : String(v)));

/** Families already sent any win-back message recently are left alone, whichever group it was for. */
const WINBACK_GAP = (rule: RuleLike) => Math.max(14, Number(rule.offset_value) || 30);
const notRecentlyWon = (gap: number) => `NOT EXISTS (SELECT 1 FROM reminder_log rl JOIN reminder_rules rr ON rr.id = rl.rule_id WHERE rl.learner_id = l.id AND rl.outcome = 'queued' AND rr.kind LIKE 'reengage\\_%' AND rl.created_at > DATE_SUB(NOW(3), INTERVAL ${gap} DAY))`;
const noActiveBatch = `NOT EXISTS (SELECT 1 FROM learner_batch_memberships m WHERE m.learner_id = l.id AND m.status = 'active')`;
const nothingBooked = `NOT EXISTS (SELECT 1 FROM demo_bookings z JOIN demo_slots zs ON zs.id = z.slot_id WHERE z.learner_id = l.id AND z.status IN ('pending_payment','booked') AND zs.starts_at > NOW(3))`;

export async function growCandidates(rule: RuleLike, tz: string, base: Ctx, db?: Db): Promise<Candidate[]> {
  const o = rule.org_id; const off = Number(rule.offset_value);
  if (rule.kind === 'course_renewal') {
    const rows = await query(`SELECT m.learner_id, b.id AS batch_id, b.name AS batch_name, b.end_date, c.name AS course_name, nc.name AS next_course_name
        FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id JOIN courses c ON c.id = b.course_id LEFT JOIN courses nc ON nc.id = c.next_course_id
        JOIN learners l ON l.id = m.learner_id AND l.deleted_at IS NULL AND l.status = 'active'
       WHERE m.org_id = $1 AND m.status = 'active' AND b.end_date IS NOT NULL AND b.end_date >= CURDATE() AND b.end_date <= DATE_ADD(CURDATE(), INTERVAL $2 DAY)
         AND NOT EXISTS (SELECT 1 FROM learner_batch_memberships m2 JOIN batches b2 ON b2.id = m2.batch_id WHERE m2.learner_id = m.learner_id AND m2.status = 'active' AND m2.batch_id <> m.batch_id AND (b2.end_date IS NULL OR b2.end_date > b.end_date))
         AND NOT EXISTS (SELECT 1 FROM renewal_requests r WHERE r.learner_id = m.learner_id AND r.created_at > DATE_SUB(NOW(3), INTERVAL 60 DAY))
       ORDER BY b.end_date LIMIT ${LIMIT}`, [o, off || 21], db);
    return rows.map((r) => ({ key: `course_renewal:${r.batch_id}:${r.learner_id}`, learner_id: r.learner_id,
      ctx: { ...base, batch_name: r.batch_name, course_name: r.course_name, next_course_name: r.next_course_name ?? `the next level after ${r.course_name}`, batch_end_date: dateLabel(r.end_date, tz), renewal_link: renewalUrl(r.learner_id) } }));
  }
  if (rule.kind === 'weekly_progress') {
    const rows = await query(`SELECT h.id, h.learner_id, h.note, b.name AS batch_name FROM learner_highlights h JOIN batches b ON b.id = h.batch_id JOIN learners l ON l.id = h.learner_id AND l.deleted_at IS NULL
       WHERE h.org_id = $1 AND h.status = 'ready' AND h.updated_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY) ORDER BY h.updated_at LIMIT ${LIMIT}`, [o], db);
    return rows.map((r) => ({ key: `weekly_progress:h:${r.id}`, learner_id: r.learner_id, ctx: { ...base, batch_name: r.batch_name, progress_note: String(r.note).replace(/\s+/g, ' ').slice(0, 500), progress_link: progressUrl(r.id) } }));
  }
  // win-back groups
  const org = await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [o], db);
  const next = await queryOne(`SELECT s.starts_at FROM demo_slots s WHERE s.org_id = $1 AND s.status = 'open' AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 2 HOUR)
      AND s.capacity > (SELECT COUNT(*) FROM demo_bookings x WHERE x.slot_id = s.id AND x.status IN ('pending_payment','booked','attended')) ORDER BY s.starts_at LIMIT 1`, [o], db);
  const shared = { ...base, batch_name: '', booking_link: `${appUrl()}/book-demo/${org?.slug ?? ''}`, next_demo: next ? new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(String(next.starts_at))) : 'coming soon' };
  const gap = WINBACK_GAP(rule); const round = Math.floor(Date.now() / 86_400_000 / gap);
  const where = segmentSql(rule.kind);
  if (!where) return [];
  const rows = await query(`SELECT l.id AS learner_id FROM learners l LEFT JOIN crm_leads cl ON cl.learner_id = l.id
     WHERE l.org_id = $1 AND l.deleted_at IS NULL AND ${where} AND ${notRecentlyWon(gap)} ORDER BY l.created_at LIMIT ${LIMIT}`, [o], db);
  return rows.map((r) => ({ key: `${rule.kind}:${r.learner_id}:${round}`, learner_id: r.learner_id, ctx: { ...shared } }));
}

/** Who belongs to each win-back group (used by the reminders and by the counts on the win-back card). `l` = learners, `cl` = crm_leads. */
export function segmentSql(kind: string): string | null {
  const open = `(cl.lead_status IS NULL OR cl.lead_status NOT IN ('converted','not_interested','lost'))`;
  if (kind === 'reengage_enquired') return `cl.learner_id IS NOT NULL AND cl.lead_status IN ('new','contacted','interested','follow_up') AND COALESCE(cl.enquiry_at, cl.created_at) < DATE_SUB(NOW(3), INTERVAL 14 DAY)
    AND NOT EXISTS (SELECT 1 FROM demo_bookings z WHERE z.learner_id = l.id) AND ${noActiveBatch}`;
  if (kind === 'reengage_no_show') return `${open} AND EXISTS (SELECT 1 FROM demo_bookings z WHERE z.learner_id = l.id AND z.status IN ('no_show','expired','cancelled') AND COALESCE(z.status_changed_at, z.created_at) < DATE_SUB(NOW(3), INTERVAL 7 DAY))
    AND NOT EXISTS (SELECT 1 FROM demo_bookings z WHERE z.learner_id = l.id AND z.status = 'attended') AND ${nothingBooked} AND ${noActiveBatch}`;
  if (kind === 'reengage_attended') return `${open} AND EXISTS (SELECT 1 FROM demo_bookings z JOIN demo_slots zs ON zs.id = z.slot_id WHERE z.learner_id = l.id AND z.status = 'attended' AND zs.ends_at < DATE_SUB(NOW(3), INTERVAL 7 DAY))
    AND ${nothingBooked} AND ${noActiveBatch} AND NOT EXISTS (SELECT 1 FROM demo_enrolments e WHERE e.learner_id = l.id AND e.status = 'enrolled')`;
  if (kind === 'reengage_alumni') return `l.status = 'active' AND EXISTS (SELECT 1 FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id WHERE m.learner_id = l.id AND (m.status <> 'active' OR b.status = 'completed'))
    AND NOT EXISTS (SELECT 1 FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id WHERE m.learner_id = l.id AND m.status = 'active' AND b.status IN ('active','upcoming'))`;
  return null;
}
