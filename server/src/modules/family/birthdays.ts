import { Params, exec, newId, pool, query, queryOne } from '../../db/pool.js';
import { tr } from '../../lib/familyLang.js';
import { logger } from '../../lib/logger.js';
import { recordActivity } from '../../lib/timeline.js';
import { todayIn } from '../fees/money.js';
import { addXp } from '../gamification/xp.js';
import { familyOf, reachFamily, trainerOf } from './reach.js';

/**
 * Phase 48: birthday wishes. On a child's birthday (in the school's time zone, from 8 am), when the school has turned it on:
 *  - a message to the family in the name of the child's trainer (WhatsApp inside the open window, else e-mail),
 *  - the "Birthday star" badge (once: a badge is held once) and the school's birthday XP (once a year),
 *  - and the list of today's birthdays on the trainer's desk, whether or not wishes are turned on.
 * Children born on 29 February celebrate on 1 March in other years. Only active children in an active batch count.
 */
export const BADGE = { name: 'Birthday star', icon: '🎂', description: 'Celebrated a birthday with the class.' };
const FROM_HOUR = 8;

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/** SQL: the child (alias l) has a birthday on this local date (Feb 29 birthdays fall on Mar 1 in other years). */
export function birthdayOn(date: string, p: Params, l = 'l') {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const leapCase = !isLeap(y) && m === 3 && d === 1 ? ` OR (MONTH(${l}.date_of_birth) = 2 AND DAY(${l}.date_of_birth) = 29)` : '';
  return `${l}.date_of_birth IS NOT NULL AND ((MONTH(${l}.date_of_birth) = ${p.add(m)} AND DAY(${l}.date_of_birth) = ${p.add(d)})${leapCase})`;
}
const ACTIVE = (l = 'l') => `${l}.deleted_at IS NULL AND ${l}.status = 'active' AND EXISTS (SELECT 1 FROM learner_batch_memberships bm JOIN batches bb ON bb.id = bm.batch_id AND bb.deleted_at IS NULL AND bb.status = 'active' WHERE bm.learner_id = ${l}.id AND bm.status = 'active')`;
export const ageOn = (dob: unknown, date: string) => {
  const b = String(dob instanceof Date ? dob.toISOString() : dob).slice(0, 10); const [by, bm, bd] = b.split('-').map(Number) as [number, number, number]; const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0) + (bm === 2 && bd === 29 && m === 3 && d === 1 && !isLeap(y) ? 1 : 0);
};
const localHour = (tz: string, at: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(at));

async function birthdayBadge(orgId: string, createdBy: string) {
  await exec(`INSERT IGNORE INTO badges (id, org_id, name, description, icon, category, xp_reward, status, created_by) VALUES ($1,$2,$3,$4,$5,'Celebration',0,'active',$6)`, [newId(), orgId, BADGE.name, BADGE.description, BADGE.icon, createdBy]);
  return (await queryOne(`SELECT id, status FROM badges WHERE org_id = $1 AND name = $2`, [orgId, BADGE.name]))!;
}

/** One child's birthday: record it, give the badge and XP the first time today, then try to reach the family (again later if not reached). */
export async function celebrate(org: { id: string; name: string; birthday_xp: number }, learnerId: string, year: number) {
  const f = await familyOf(org.id, learnerId); if (!f) return 'gone' as const;
  const trainer = await trainerOf(org.id, learnerId);
  const fresh = Number((await exec(`INSERT IGNORE INTO birthday_wishes (learner_id, year, org_id, trainer_user_id) VALUES ($1,$2,$3,$4)`, [learnerId, year, org.id, trainer?.id ?? null])).affectedRows) === 1;
  let badgeGiven = false; let xp = 0;
  if (fresh) {
    const by = trainer?.id ?? (await queryOne(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.org_id = $1 AND r.code = 'org_admin' AND u.deleted_at IS NULL ORDER BY u.created_at LIMIT 1`, [org.id]))?.id;
    if (by) {
      const badge = await birthdayBadge(org.id, by);
      if (badge.status === 'active') {
        try {
          await exec(`INSERT INTO learner_badges (id, org_id, learner_id, badge_id, batch_id, awarded_by, reason, xp_awarded) VALUES ($1,$2,$3,$4,NULL,$5,$6,0)`, [newId(), org.id, learnerId, badge.id, by, `Birthday ${year}`]);
          badgeGiven = true;
          await recordActivity(pool, { orgId: org.id, learnerId, type: 'badge.awarded', title: `${BADGE.icon} Earned the "${BADGE.name}" badge`, description: `Birthday ${year}`, actorUserId: by });
        } catch (e: any) { if (e?.errno !== 1062) throw e; }   // already holds it from an earlier birthday
      }
    }
    if (org.birthday_xp > 0 && await addXp(pool, { orgId: org.id, learnerId, batchId: trainer?.batch_id ?? null, points: org.birthday_xp, reason: 'Happy birthday! 🎂', sourceType: 'birthday', sourceId: null, userId: by ?? null, dedupeKey: `birthday:${learnerId}:${year}` } as any)) xp = org.birthday_xp;
    await exec(`UPDATE birthday_wishes SET xp_given = $3, badge_given = $4 WHERE learner_id = $1 AND year = $2`, [learnerId, year, xp, badgeGiven]);
  } else {
    const row = await queryOne(`SELECT xp_given, badge_given, channel FROM birthday_wishes WHERE learner_id = $1 AND year = $2`, [learnerId, year]);
    if (row?.channel !== 'none') return 'done' as const;
    xp = Number(row.xp_given); badgeGiven = !!row.badge_given;
  }
  const L = f.lang; const t = (s: string, v?: Record<string, string | number>) => tr(L, s, v);
  const lines = [t('Happy birthday, {child}! 🎂', { child: f.first }), t('Wishing you a wonderful year full of fun, curiosity and amazing builds.'),
    badgeGiven ? t('You have earned the {badge} badge today.', { badge: `${BADGE.icon} ${BADGE.name}` }) : '', xp ? t('Here are {xp} birthday XP for you.', { xp }) : '',
    trainer ? t('— {trainer}, your trainer at {org}', { trainer: String(trainer.full_name).split(/\s+/)[0]!, org: org.name }) : `— ${org.name}`].filter(Boolean);
  const channel = await reachFamily(org.id, f, { text: lines.join('\n'), subject: lines[0]!, paragraphs: lines.slice(1), dedupeKey: `birthday:${learnerId}:${year}` });
  if (channel !== 'none') await exec(`UPDATE birthday_wishes SET channel = $3, sent_at = NOW(3) WHERE learner_id = $1 AND year = $2`, [learnerId, year, channel]);
  return channel;
}

/** The pass (every 15 minutes on the worker): today's birthdays in every school that turned wishes on. */
export async function runBirthdays(at = new Date()) {
  const out = { schools: 0, children: 0, whatsapp: 0, email: 0, not_reached: 0 };
  const orgs = await query(`SELECT id, COALESCE(brand_app_name, name) AS name, timezone, birthday_xp FROM organizations WHERE birthday_wishes = TRUE AND status = 'active' AND deleted_at IS NULL`);
  for (const o of orgs) {
    const tz = o.timezone || 'Asia/Kolkata'; if (localHour(tz, at) < FROM_HOUR) continue;
    out.schools++;
    const date = todayIn(tz, at); const year = Number(date.slice(0, 4));
    const p = new Params();
    const kids = await query(`SELECT l.id FROM learners l WHERE l.org_id = ${p.add(o.id)} AND ${ACTIVE()} AND ${birthdayOn(date, p)}
        AND NOT EXISTS (SELECT 1 FROM birthday_wishes w WHERE w.learner_id = l.id AND w.year = ${p.add(year)} AND w.channel <> 'none') LIMIT 500`, p.values);
    for (const k of kids) {
      try {
        const r = await celebrate({ id: o.id, name: o.name, birthday_xp: Number(o.birthday_xp) }, k.id, year);
        if (r === 'whatsapp' || r === 'email') { out[r]++; out.children++; } else if (r === 'none') { out.not_reached++; out.children++; }
      } catch (e) { logger.warn({ err: e, learner: k.id }, 'birthday not celebrated'); }
    }
  }
  return out;
}

/** Today's and the coming week's birthdays of the children this user can see (the trainer's desk). */
export async function upcomingBirthdays(orgId: string, tz: string, scope: (p: Params) => string, days = 7) {
  const today = todayIn(tz); const out: any[] = [];
  for (let i = 0; i < days; i++) {
    const date = new Date(Date.parse(`${today}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    const p = new Params(); const sc = scope(p);
    const rows = await query(`SELECT l.id, l.full_name, l.date_of_birth,
        (SELECT GROUP_CONCAT(b.name ORDER BY b.name SEPARATOR ', ') FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id WHERE m.learner_id = l.id AND m.status = 'active' AND b.deleted_at IS NULL) AS batches,
        (SELECT w.channel FROM birthday_wishes w WHERE w.learner_id = l.id AND w.year = ${p.add(Number(date.slice(0, 4)))}) AS wished
      FROM learners l WHERE l.org_id = ${p.add(orgId)} AND ${ACTIVE()} AND ${birthdayOn(date, p)} ${sc ? `AND ${sc}` : ''} ORDER BY l.full_name LIMIT 100`, p.values);
    for (const r of rows) out.push({ learner_id: r.id, full_name: r.full_name, batches: r.batches, date, in_days: i, turns: ageOn(r.date_of_birth, date), wished: r.wished ?? null });
  }
  return out;
}

let timer: NodeJS.Timeout | null = null; let busy = false;
/** Every 15 minutes on the comms worker. Schools that have not turned wishes on are not touched. */
export function startBirthdayWorker() {
  if (process.env.NODE_ENV === 'test' || process.env.COMMS_WORKER === 'false' || timer) return;
  timer = setInterval(async () => {
    if (busy) return; busy = true;
    try { const r = await runBirthdays(); if (r.children) logger.info(r, 'birthday wishes'); } catch (e) { logger.warn({ err: e }, 'birthday pass failed'); } finally { busy = false; }
  }, 15 * 60_000);
  timer.unref();
}
export function stopBirthdayWorker() { if (timer) clearInterval(timer); timer = null; }
