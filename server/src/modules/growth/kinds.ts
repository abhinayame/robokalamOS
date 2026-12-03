import { Router } from 'express';
import { z } from 'zod';
import { exec, query, queryOne, type Db } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { reviewLink } from '../demo/growtokens.js';

/**
 * Phase 34: referral and review automations for current families.
 *  - referral_invite: parents of current students get their family's invite link (once every 6 months per child).
 *  - referral_reward: when an invited friend joins, the inviting family hears about their reward (once per friend).
 *  - student_review_ask: families whose child has come to enough classes are asked for a Google review (once per child).
 */
type Ctx = Record<string, string>;
type Candidate = { key: string; learner_id: string; ctx: Ctx };
type RuleLike = { org_id: string; kind: string; offset_value: number };
const LIMIT = 5000;
const rupee = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

/** What the inviting family gets, and what the friend gets, in words. */
export async function referralWords(orgId: string, db?: Db) {
  const o = await queryOne(`SELECT demo_referral_discount, demo_referral_reward, referral_reward_text FROM organizations WHERE id = $1`, [orgId], db);
  const reward = String(o?.referral_reward_text ?? '').trim() || (Number(o?.demo_referral_reward) ? `${rupee(Number(o!.demo_referral_reward))} as a thank-you` : 'our big thank-you');
  const friend = Number(o?.demo_referral_discount) ? `${rupee(Number(o!.demo_referral_discount))} off the robot workshop` : 'a seat at our robot workshop';
  return { reward, friend_offer: friend };
}
export const reviewUrl = (learnerId: string) => `${appUrl()}/api/public/review/${reviewLink.token(learnerId)}`;

export async function growthCandidates(rule: RuleLike, base: Ctx, db?: Db): Promise<Candidate[]> {
  const o = rule.org_id; const off = Number(rule.offset_value);
  if (rule.kind === 'referral_invite') {
    const { ensureReferrer } = await import('../demo/growth.js');
    const org = await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [o], db); const words = await referralWords(o, db);
    const half = `${new Date().getUTCFullYear()}H${new Date().getUTCMonth() < 6 ? 1 : 2}`;
    // one child per family is enough: the oldest membership per parent number
    const rows = await query(`SELECT m.learner_id, MIN(m.joined_at) AS joined FROM learner_batch_memberships m JOIN learners l ON l.id = m.learner_id AND l.deleted_at IS NULL AND l.status = 'active'
       WHERE m.org_id = $1 AND m.status = 'active' GROUP BY m.learner_id HAVING joined <= DATE_SUB(NOW(3), INTERVAL $2 DAY) ORDER BY joined LIMIT ${LIMIT}`, [o, off], db);
    const out: Candidate[] = [];
    for (const r of rows) {
      const code = await ensureReferrer(db, o, r.learner_id);
      out.push({ key: `referral_invite:${r.learner_id}:${half}`, learner_id: r.learner_id, ctx: { ...base, batch_name: '', referral_link: `${appUrl()}/book-demo/${org?.slug ?? ''}?invite=${code}`, referral_code: code, ...words } });
    }
    return out;
  }
  if (rule.kind === 'referral_reward') {
    const words = await referralWords(o, db);
    const rows = await query(`SELECT cl.learner_id AS friend_id, cl.referred_by_learner_id AS learner_id, f.full_name AS friend FROM crm_leads cl JOIN learners f ON f.id = cl.learner_id
        JOIN learners l ON l.id = cl.referred_by_learner_id AND l.deleted_at IS NULL
       WHERE cl.org_id = $1 AND cl.referred_by_learner_id IS NOT NULL AND cl.lead_status = 'converted' AND cl.converted_at <= DATE_SUB(NOW(3), INTERVAL $2 HOUR) AND cl.converted_at >= DATE_SUB(NOW(3), INTERVAL 7 DAY)
       ORDER BY cl.converted_at LIMIT ${LIMIT}`, [o, off], db);
    return rows.map((r) => ({ key: `referral_reward:${r.friend_id}`, learner_id: r.learner_id, ctx: { ...base, batch_name: '', friend_first_name: String(r.friend).split(/\s+/)[0] ?? 'your friend', reward: words.reward } }));
  }
  if (rule.kind === 'student_review_ask') {
    const org = await queryOne(`SELECT google_review_url FROM organizations WHERE id = $1`, [o], db);
    if (!org?.google_review_url) return [];                                          // nothing to ask for until the review link is set
    const rows = await query(`SELECT a.learner_id, COUNT(*) AS n FROM attendance a JOIN learners l ON l.id = a.learner_id AND l.deleted_at IS NULL AND l.status = 'active'
       WHERE a.org_id = $1 AND a.status = 'present'
         AND EXISTS (SELECT 1 FROM learner_batch_memberships m WHERE m.learner_id = a.learner_id AND m.status = 'active')
         AND NOT EXISTS (SELECT 1 FROM review_clicks rc WHERE rc.learner_id = a.learner_id)
         AND NOT EXISTS (SELECT 1 FROM demo_bookings b WHERE b.learner_id = a.learner_id AND (b.feedback_score <= 6 OR b.review_clicked_at IS NOT NULL))
       GROUP BY a.learner_id HAVING n >= $2 ORDER BY n DESC LIMIT ${LIMIT}`, [o, Math.max(1, off)], db);
    return rows.map((r) => ({ key: `student_review_ask:${r.learner_id}`, learner_id: r.learner_id, ctx: { ...base, batch_name: '', review_link: reviewUrl(r.learner_id), classes_attended: String(r.n) } }));
  }
  return [];
}

// ------------------------------------------------------------------ the counted review link (public)
export const publicReview = Router();
publicReview.get('/review/:token', limit('review link', 60), wrap(async (req, res) => {
  const id = reviewLink.parse(String(req.params.token)); if (!id) throw notFound('Link');
  const l = await queryOne(`SELECT l.id, l.org_id, o.google_review_url FROM learners l JOIN organizations o ON o.id = l.org_id WHERE l.id = $1`, [id]);
  if (!l?.google_review_url || !/^https:\/\//i.test(l.google_review_url)) throw notFound('Link');
  await exec(`INSERT INTO review_clicks (org_id, learner_id) VALUES ($1,$2)`, [l.org_id, l.id]);
  res.redirect(302, l.google_review_url);
}));

// ------------------------------------------------------------------ settings + numbers (mounted at /api/growth)
export const staffGrowthKinds = Router();
staffGrowthKinds.use(requireOrg, requirePerm('crm:read'));
staffGrowthKinds.get('/referral-settings', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const o = await queryOne(`SELECT referral_reward_text, google_review_url FROM organizations WHERE id = $1`, [orgId]);
  const n = await queryOne(`SELECT (SELECT COUNT(*) FROM crm_leads WHERE org_id = $1 AND referred_by_learner_id IS NOT NULL AND created_at > DATE_SUB(NOW(3), INTERVAL 90 DAY)) AS invited,
      (SELECT COUNT(*) FROM crm_leads WHERE org_id = $1 AND referred_by_learner_id IS NOT NULL AND lead_status = 'converted' AND converted_at > DATE_SUB(NOW(3), INTERVAL 90 DAY)) AS joined,
      (SELECT COUNT(DISTINCT learner_id) FROM review_clicks WHERE org_id = $1 AND created_at > DATE_SUB(NOW(3), INTERVAL 90 DAY)) AS review_clicks,
      (SELECT COUNT(*) FROM demo_bookings WHERE org_id = $1 AND review_clicked_at > DATE_SUB(NOW(3), INTERVAL 90 DAY)) AS workshop_review_clicks`, [orgId]);
  ok(res, { reward_text: o?.referral_reward_text ?? '', has_review_link: !!o?.google_review_url, words: await referralWords(orgId), last_90_days: { invited: Number(n?.invited ?? 0), joined: Number(n?.joined ?? 0), review_clicks: Number(n?.review_clicks ?? 0), workshop_review_clicks: Number(n?.workshop_review_clicks ?? 0) } });
}));
staffGrowthKinds.put('/referral-settings', requirePerm('crm:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ reward_text: z.string().trim().max(120) }), req.body); const orgId = orgIdOf(req);
  await exec(`UPDATE organizations SET referral_reward_text = $2 WHERE id = $1`, [orgId, b.reward_text || null]);
  await audit({ orgId, actor: req.user, action: 'growth.referral_settings', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ WhatsApp: "refer a friend" and "holiday camps" bot actions
/** The registered family's invite link and offer, for the "refer" bot action. Null when the number is not a registered family. */
export async function referralMessage(orgId: string, phone: string) {
  const kids = await query(`SELECT l.id, l.full_name FROM learners l JOIN learner_parents lp ON lp.learner_id = l.id JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL
     WHERE l.org_id = $1 AND pa.mobile = $2 AND l.deleted_at IS NULL ORDER BY l.created_at LIMIT 1`, [orgId, phone]);
  const k = kids[0]; if (!k) return null;
  const { referralSummary } = await import('../demo/growth.js'); const s = await referralSummary(orgId, k.id); const w = await referralWords(orgId);
  const share = `https://wa.me/?text=${encodeURIComponent(`Our child loves the robotics classes here! Book a workshop for your child with our invite (${w.friend_offer}): ${s.link}`)}`;
  return `🎁 Invite a friend!\n\nShare your family's link. Your friend gets ${w.friend_offer}, and when they join a course you get ${w.reward}.\n\nYour link: ${s.link}\n\nTap to share on WhatsApp: ${share}${s.invited ? `\n\nSo far: ${s.invited} invited, ${s.enrolled} joined. Thank you! 💙` : ''}`;
}
