import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { appUrl } from '../../lib/appurl.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { normalizeMobile } from '../../lib/phone.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { queueMessage, validEmail } from '../email/outbox.js';
import { isConfigured as emailConfigured } from '../email/provider.js';
import { rupees } from '../fees/money.js';
import { ensureLead, logCrmActivity } from '../crm/service.js';
import { actingAdmin, alertTeam, asActor, findOrCreateChild } from './funnel.js';

/**
 * Phase 25 (part 1): promo codes, a waitlist for full slots, and referrals (invite links).
 */

// ------------------------------------------------------------------ promo codes
export function discountFor(p: { kind: string; value: number }, pricePaise: number) {
  if (pricePaise <= 0) return 0;
  if (p.kind === 'free') return pricePaise;
  if (p.kind === 'percent') return Math.min(pricePaise, Math.round((pricePaise * p.value) / 100));
  return Math.min(pricePaise, p.value);
}
const promoLabel = (p: { kind: string; value: number }) => (p.kind === 'free' ? 'Free seat' : p.kind === 'percent' ? `${p.value}% off` : `${rupees(p.value).replace(/\.00$/, '')} off`);
const cleanCode = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30);

/** A usable promo, locked for the transaction (so the last use cannot be taken twice). Throws a friendly 400 otherwise. */
export async function lockPromo(db: Db, orgId: string, code: string) {
  const p = await queryOne(`SELECT * FROM demo_promos WHERE org_id = $1 AND code = $2 FOR UPDATE`, [orgId, cleanCode(code)], db);
  if (!p || !p.active) throw badRequest('That code is not valid.', [{ field: 'promo_code', message: 'Check the code.' }]);
  if (p.valid_until && new Date(p.valid_until).getTime() < Date.now()) throw badRequest('That code has expired.', [{ field: 'promo_code', message: 'Expired.' }]);
  if (p.max_uses && p.used_count >= p.max_uses) throw badRequest('That code has been fully used.', [{ field: 'promo_code', message: 'No uses left.' }]);
  return p as { id: string; code: string; kind: string; value: number };
}
export const usePromo = (db: Db, promoId: string) => exec(`UPDATE demo_promos SET used_count = used_count + 1 WHERE id = $1`, [promoId], db);

// ------------------------------------------------------------------ referrals
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** The family's invite code (made once per child, e.g. AARAV7K3). */
export async function ensureReferrer(db: Db | undefined, orgId: string, learnerId: string): Promise<string> {
  const have = await queryOne(`SELECT code FROM demo_referrers WHERE learner_id = $1`, [learnerId], db);
  if (have) return have.code as string;
  const l = await queryOne(`SELECT full_name FROM learners WHERE id = $1 AND org_id = $2`, [learnerId, orgId], db);
  const stem = String(l?.full_name ?? 'RK').split(/\s+/)[0]!.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6) || 'RK';
  for (let i = 0; i < 8; i++) {
    const b = crypto.randomBytes(3); const code = `${stem}${[...b].map((x) => ALPHA[x % ALPHA.length]).join('')}`;
    try { await exec(`INSERT INTO demo_referrers (id, org_id, learner_id, code) VALUES ($1,$2,$3,$4)`, [newId(), orgId, learnerId, code], db); return code; }
    catch (e: any) { if (e?.errno !== 1062) throw e; const again = await queryOne(`SELECT code FROM demo_referrers WHERE learner_id = $1`, [learnerId], db); if (again) return again.code as string; }
  }
  throw new Error('Could not make an invite code');
}
export async function referrerOf(orgId: string, code: string | null | undefined, db?: Db) {
  if (!code) return null;
  const r = await queryOne(`SELECT r.learner_id, l.full_name FROM demo_referrers r JOIN learners l ON l.id = r.learner_id WHERE r.org_id = $1 AND r.code = $2`, [orgId, cleanCode(code)], db);
  return r as { learner_id: string; full_name: string } | null;
}
/** Remember who invited this family (first invite wins; nobody invites themselves). */
export async function recordReferral(db: Db, orgId: string, learnerId: string, ref: { learner_id: string; full_name: string } | null) {
  if (!ref || ref.learner_id === learnerId) return;
  const r = await exec(`UPDATE crm_leads SET referred_by_learner_id = $2 WHERE learner_id = $1 AND referred_by_learner_id IS NULL`, [learnerId, ref.learner_id], db);
  if (r.affectedRows) await logCrmActivity(db, { orgId, learnerId, type: 'note', description: `Invited by ${String(ref.full_name).split(/\s+/)[0]}'s family (referral link)`, staffId: null });
}
export async function referralSummary(orgId: string, learnerId: string) {
  const o = await queryOne(`SELECT slug, demo_referral_discount, demo_referral_reward FROM organizations WHERE id = $1`, [orgId]);
  const code = await ensureReferrer(undefined, orgId, learnerId);
  const c = await queryOne(`SELECT COUNT(*) AS invited, COALESCE(SUM(lead_status = 'converted'), 0) AS enrolled FROM crm_leads WHERE referred_by_learner_id = $1`, [learnerId]);
  return { code, link: `${appUrl()}/book-demo/${o?.slug}?invite=${code}`, friend_discount: Number(o?.demo_referral_discount ?? 0) / 100, reward: Number(o?.demo_referral_reward ?? 0) / 100, invited: Number(c?.invited ?? 0), enrolled: Number(c?.enrolled ?? 0) };
}

// ------------------------------------------------------------------ waitlist
/** Seats held by live waitlist offers for other families (they count against capacity while the offer is open). */
export const OFFERS = (slotExpr: string, exceptLearner?: string) =>
  `(SELECT COUNT(*) FROM demo_waitlist w WHERE w.slot_id = ${slotExpr} AND w.status = 'offered' AND w.offer_expires_at > NOW(3)${exceptLearner ? ` AND w.learner_id <> ${exceptLearner}` : ''})`;

/** One pass: expire old offers, then offer each freed seat to the next family in line (by e-mail; the team is told too). */
export async function runWaitlistOnce() {
  await exec(`UPDATE demo_waitlist SET status = 'expired' WHERE status = 'offered' AND offer_expires_at <= NOW(3)`);
  const slots = await query(`SELECT s.id, s.org_id, s.title, s.starts_at, s.capacity, o.slug, COALESCE(o.brand_app_name, o.name) AS org_name, o.brand_color,
        (SELECT COUNT(*) FROM demo_bookings b WHERE b.slot_id = s.id AND b.status IN ('pending_payment','booked','attended')) AS live, ${OFFERS('s.id')} AS offers
      FROM demo_slots s JOIN organizations o ON o.id = s.org_id
     WHERE s.status = 'open' AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 90 MINUTE) AND EXISTS (SELECT 1 FROM demo_waitlist w WHERE w.slot_id = s.id AND w.status = 'waiting') LIMIT 200`);
  let offered = 0;
  for (const s of slots) {
    const free = Number(s.capacity) - Number(s.live) - Number(s.offers);
    if (free <= 0) continue;
    try {
      offered += await tx(async (db) => {
        const next = await query(`SELECT w.id, w.learner_id FROM demo_waitlist w WHERE w.slot_id = $1 AND w.status = 'waiting' ORDER BY w.created_at LIMIT ${free} FOR UPDATE`, [s.id], db);
        const until = new Date(Math.min(Date.now() + 3 * 3600_000, new Date(s.starts_at).getTime() - 60 * 60_000));
        for (const w of next) {
          await exec(`UPDATE demo_waitlist SET status = 'offered', offered_at = NOW(3), offer_expires_at = $2 WHERE id = $1`, [w.id, until], db);
          const p = await queryOne(`SELECT pa.full_name, pa.email, l.full_name AS child FROM learners l LEFT JOIN learner_parents lp ON lp.learner_id = l.id LEFT JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE l.id = $1 ORDER BY lp.is_primary DESC LIMIT 1`, [w.learner_id], db);
          const link = `${appUrl()}/book-demo/${s.slug}?slot=${s.id}`;
          if (p?.email && validEmail(p.email) && emailConfigured()) {
            await queueMessage({ orgId: s.org_id, orgName: s.org_name, color: s.brand_color ?? undefined, to: p.email, toName: p.full_name, subject: `A seat opened up: ${s.title}`, category: 'transactional', learnerId: w.learner_id, dedupeKey: `wait-offer:${w.id}`,
              paragraphs: [`Hi ${p.full_name}, good news! A seat opened up in "${s.title}" for ${String(p.child).split(/\s+/)[0]}.`, `We are keeping it for you until ${until.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.`], button: { label: 'Book the seat', url: link } }, db);
          }
          await logCrmActivity(db, { orgId: s.org_id, learnerId: w.learner_id, type: 'note', description: `Waitlist: a seat in "${s.title}" was offered (held until ${until.toISOString().slice(0, 16).replace('T', ' ')} UTC)`, staffId: null });
          await alertTeam(db, s.org_id, { key: `wait:${w.id}`, subject: `Waitlist seat offered: ${p?.child ?? ''} — ${s.title}`, paragraphs: [`Call ${p?.full_name ?? 'the parent'} if they have not booked within an hour.`], link: `${appUrl()}/learners/${w.learner_id}` });
        }
        return next.length;
      });
    } catch (e) { logger.error({ err: e, slot: s.id }, 'waitlist: could not offer a seat'); }
  }
  return { offered };
}

// ------------------------------------------------------------------ public routes (mounted at /api/public)
export const publicGrowth = Router();
publicGrowth.use('/demo', limit('public demo growth', 60));
const slugRe = /^[a-z0-9][a-z0-9-]{1,48}$/;
async function openOrg(slug: string) {
  if (!slugRe.test(slug)) return null;
  return queryOne(`SELECT id, name, slug FROM organizations WHERE slug = $1 AND status = 'active' AND deleted_at IS NULL AND demo_booking_enabled = TRUE`, [slug]);
}

/** Check a promo or invite code before booking: shows the parent the price they will pay. */
publicGrowth.get('/demo/:slug/price', limit('demo price', 30), wrap(async (req, res) => {
  const o = await openOrg(String(req.params.slug)); if (!o) throw notFound('Demo page');
  const q = parse(z.object({ slot_id: uuid, promo_code: z.string().max(40).optional(), invite: z.string().max(40).optional() }), req.query);
  const s = await queryOne(`SELECT price_paise FROM demo_slots WHERE id = $1 AND org_id = $2 AND status = 'open'`, [q.slot_id, o.id]);
  if (!s) throw notFound('Demo slot');
  const price = Number(s.price_paise);
  if (q.promo_code) {
    const p = await tx((db) => lockPromo(db, o.id, q.promo_code!));
    const d = discountFor(p, price);
    return void ok(res, { valid: true, kind: 'promo', label: promoLabel(p), price: price / 100, discount: d / 100, total: (price - d) / 100 });
  }
  if (q.invite) {
    const r = await referrerOf(o.id, q.invite);
    const od = await queryOne(`SELECT demo_referral_discount FROM organizations WHERE id = $1`, [o.id]);
    const d = r ? Math.min(price, Number(od?.demo_referral_discount ?? 0)) : 0;
    return void ok(res, { valid: !!r, kind: 'invite', label: r ? `Invited by ${String(r.full_name).split(/\s+/)[0]}'s family` : 'Invite link not recognised', price: price / 100, discount: d / 100, total: (price - d) / 100 });
  }
  ok(res, { valid: true, kind: 'none', label: '', price: price / 100, discount: 0, total: price / 100 });
}));

const waitBody = z.object({
  slot_id: uuid, child_name: z.string().trim().min(2, 'Enter the child\'s name.').max(80), parent_name: z.string().trim().min(2, 'Enter the parent\'s name.').max(80),
  mobile: z.string().trim().min(10).max(20), email: z.string().trim().toLowerCase().email().max(160).nullish().or(z.literal('').transform(() => null)),
  grade: z.number().int().min(1).max(12).nullish(), invite: z.string().max(40).nullish(), website: z.string().max(200).optional(),
});
publicGrowth.post('/demo/:slug/waitlist', limit('demo waitlist', 6), wrap(async (req, res) => {
  const o = await openOrg(String(req.params.slug)); if (!o) throw notFound('Demo page');
  const b = parse(waitBody, req.body);
  if (b.website) return void ok(res, { waiting: true }, undefined, 201);
  const mobile = normalizeMobile(b.mobile); if (!mobile) throw badRequest('Enter a valid 10 digit mobile number.', [{ field: 'mobile', message: 'Invalid mobile number.' }]);
  const admin = await actingAdmin(o.id); if (!admin) throw conflict('The waitlist is not available right now. Please call us.', 'UNAVAILABLE');
  const position = await tx(async (db) => {
    const s = await queryOne(`SELECT id, title, status, starts_at, capacity, branch_id FROM demo_slots WHERE id = $1 AND org_id = $2 FOR UPDATE`, [b.slot_id, o.id], db);
    if (!s || s.status !== 'open' || new Date(s.starts_at).getTime() < Date.now() + 90 * 60_000) throw conflict('This session is closed. Please pick another one.', 'SLOT_CLOSED');
    const live = Number((await queryOne(`SELECT COUNT(*) AS n FROM demo_bookings WHERE slot_id = $1 AND status IN ('pending_payment','booked','attended')`, [s.id], db))!.n);
    if (live < s.capacity) throw conflict('Good news: this session has a free seat. Book it now.', 'SEATS_AVAILABLE');
    const waiting = Number((await queryOne(`SELECT COUNT(*) AS n FROM demo_waitlist WHERE slot_id = $1 AND status IN ('waiting','offered')`, [s.id], db))!.n);
    if (waiting >= 50) throw conflict('The waitlist for this session is full.', 'WAITLIST_FULL');
    const learnerId = await findOrCreateChild(db, o.id, asActor(admin, o.id), { child_name: b.child_name, parent_name: b.parent_name, mobile, email: b.email ?? null, branch_id: s.branch_id });
    await ensureLead(db, { orgId: o.id, learnerId, actorId: admin.id, fields: { lead_status: 'interested', lead_source: 'Demo waitlist' } });
    await recordReferral(db, o.id, learnerId, await referrerOf(o.id, b.invite, db));
    try { await exec(`INSERT INTO demo_waitlist (id, org_id, slot_id, learner_id) VALUES ($1,$2,$3,$4)`, [newId(), o.id, s.id, learnerId], db); }
    catch (e: any) { if (e?.errno !== 1062) throw e; await exec(`UPDATE demo_waitlist SET status = 'waiting', created_at = IF(status IN ('waiting','offered'), created_at, NOW(3)) WHERE slot_id = $1 AND learner_id = $2 AND status NOT IN ('waiting','offered','booked')`, [s.id, learnerId], db); }
    await logCrmActivity(db, { orgId: o.id, learnerId, type: 'note', description: `Joined the waitlist for "${s.title}"${b.grade ? ` (Grade ${b.grade})` : ''}`, staffId: null });
    await audit({ orgId: o.id, actor: admin as any, action: 'demo.waitlist_joined', entityType: 'demo_slot', entityId: s.id, next: { learner_id: learnerId } }, db);
    return Number((await queryOne(`SELECT COUNT(*) AS n FROM demo_waitlist WHERE slot_id = $1 AND status IN ('waiting','offered') AND created_at <= (SELECT created_at FROM demo_waitlist WHERE slot_id = $1 AND learner_id = $2)`, [s.id, learnerId], db))!.n);
  });
  ok(res, { waiting: true, position }, undefined, 201);
}));

// ------------------------------------------------------------------ staff routes (mounted at /api/demo)
export const staffGrowth = Router();
staffGrowth.use(requireOrg, requirePerm('crm:read'));
const manage = requirePerm('crm:manage');

staffGrowth.get('/promos', wrap(async (req, res) => {
  ok(res, (await query(`SELECT id, code, kind, value, max_uses, used_count, valid_until, note, active, created_at FROM demo_promos WHERE org_id = $1 ORDER BY active DESC, created_at DESC LIMIT 200`, [orgIdOf(req)]))
    .map((p) => ({ ...p, active: !!p.active, label: promoLabel(p) })));
}));
const promoBody = z.object({
  code: z.string().trim().min(3, 'At least 3 characters.').max(30).transform(cleanCode).refine((c) => c.length >= 3, 'Use letters and numbers.'),
  kind: z.enum(['percent', 'flat', 'free']), value: z.number().min(0).max(100000).default(0),
  max_uses: z.number().int().min(1).max(100000).nullish(), valid_until: z.string().datetime({ offset: true }).nullish(), note: z.string().trim().max(200).nullish(),
});
staffGrowth.post('/promos', manage, wrap(async (req, res) => {
  const b = parse(promoBody, req.body); const orgId = orgIdOf(req);
  const value = b.kind === 'free' ? 0 : b.kind === 'percent' ? Math.round(b.value) : Math.round(b.value * 100);
  if (b.kind === 'percent' && (value < 1 || value > 100)) throw badRequest('Use a percentage from 1 to 100.', [{ field: 'value', message: '1 to 100.' }]);
  if (b.kind === 'flat' && value <= 0) throw badRequest('Enter the amount off.', [{ field: 'value', message: 'Required.' }]);
  const id = newId();
  try { await exec(`INSERT INTO demo_promos (id, org_id, code, kind, value, max_uses, valid_until, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, orgId, b.code, b.kind, value, b.max_uses ?? null, b.valid_until ? new Date(b.valid_until) : null, b.note ?? null, req.user!.id]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict('That code already exists.', 'DUPLICATE'); throw e; }
  await audit({ orgId, actor: req.user, action: 'demo.promo_created', entityType: 'demo_promo', entityId: id, next: { code: b.code, kind: b.kind, value }, req });
  ok(res, { id, code: b.code }, undefined, 201);
}));
staffGrowth.patch('/promos/:id', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const b = parse(z.object({ active: z.boolean() }), req.body); const orgId = orgIdOf(req);
  const r = await exec(`UPDATE demo_promos SET active = $3 WHERE id = $1 AND org_id = $2`, [id, orgId, b.active]);
  if (!r.affectedRows) throw notFound('Promo code');
  await audit({ orgId, actor: req.user, action: b.active ? 'demo.promo_enabled' : 'demo.promo_disabled', entityType: 'demo_promo', entityId: id, req });
  ok(res, { id, active: b.active });
}));

staffGrowth.get('/waitlist', wrap(async (req, res) => {
  ok(res, await query(`SELECT w.id, w.slot_id, w.status, w.created_at, w.offer_expires_at, s.title, s.starts_at, l.id AS learner_id, l.full_name,
      (SELECT pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent_mobile
    FROM demo_waitlist w JOIN demo_slots s ON s.id = w.slot_id JOIN learners l ON l.id = w.learner_id
    WHERE w.org_id = $1 AND w.status IN ('waiting','offered') AND s.starts_at > NOW(3) ORDER BY s.starts_at, w.created_at LIMIT 300`, [orgIdOf(req)]));
}));
staffGrowth.delete('/waitlist/:id', manage, wrap(async (req, res) => {
  const r = await exec(`UPDATE demo_waitlist SET status = 'removed' WHERE id = $1 AND org_id = $2 AND status IN ('waiting','offered')`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r.affectedRows) throw notFound('Waitlist entry');
  ok(res, { removed: true });
}));

/** Families who invited others: who they brought, how far each got, and rewards to give. */
staffGrowth.get('/referrals', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT r.learner_id AS referrer_id, rl.full_name AS referrer_name, dr.code, f.learner_id AS friend_id, fl.full_name AS friend_name, f.lead_status, f.referral_reward_given_at, f.created_at,
      (SELECT pa.full_name FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = r.learner_id ORDER BY lp.is_primary DESC LIMIT 1) AS referrer_parent
    FROM crm_leads f JOIN crm_leads r ON r.learner_id = f.referred_by_learner_id JOIN learners rl ON rl.id = r.learner_id JOIN learners fl ON fl.id = f.learner_id LEFT JOIN demo_referrers dr ON dr.learner_id = r.learner_id
    WHERE f.org_id = $1 ORDER BY f.created_at DESC LIMIT 500`, [orgId]);
  const o = await queryOne(`SELECT demo_referral_discount, demo_referral_reward FROM organizations WHERE id = $1`, [orgId]);
  const by = new Map<string, any>();
  for (const r of rows) {
    const x = by.get(r.referrer_id) ?? { referrer_id: r.referrer_id, referrer_name: r.referrer_name, referrer_parent: r.referrer_parent, code: r.code, invited: 0, enrolled: 0, rewards_due: 0, friends: [] as any[] };
    x.invited++; if (r.lead_status === 'converted') { x.enrolled++; if (!r.referral_reward_given_at) x.rewards_due++; }
    x.friends.push({ learner_id: r.friend_id, name: r.friend_name, status: r.lead_status, reward_given_at: r.referral_reward_given_at });
    by.set(r.referrer_id, x);
  }
  ok(res, { friend_discount: Number(o?.demo_referral_discount ?? 0) / 100, reward: Number(o?.demo_referral_reward ?? 0) / 100, referrers: [...by.values()].sort((a, b) => b.enrolled - a.enrolled || b.invited - a.invited) });
}));
staffGrowth.post('/referrals/:friendId/reward', manage, wrap(async (req, res) => {
  const friendId = parse(uuid, req.params.friendId); const orgId = orgIdOf(req);
  await tx(async (db) => {
    const f = await queryOne(`SELECT f.learner_id, f.lead_status, f.referred_by_learner_id, f.referral_reward_given_at, l.full_name FROM crm_leads f JOIN learners l ON l.id = f.learner_id WHERE f.learner_id = $1 AND f.org_id = $2 FOR UPDATE`, [friendId, orgId], db);
    if (!f || !f.referred_by_learner_id) throw notFound('Referral');
    if (f.lead_status !== 'converted') throw conflict('The friend has not enrolled yet.', 'NOT_ENROLLED');
    if (f.referral_reward_given_at) throw conflict('This reward was already given.', 'ALREADY_GIVEN');
    await exec(`UPDATE crm_leads SET referral_reward_given_at = NOW(3) WHERE learner_id = $1`, [friendId], db);
    const o = await queryOne(`SELECT demo_referral_reward FROM organizations WHERE id = $1`, [orgId], db);
    await logCrmActivity(db, { orgId, learnerId: f.referred_by_learner_id, type: 'fee_discussion', description: `Referral reward given for inviting ${f.full_name}${Number(o?.demo_referral_reward) ? ` (${rupees(Number(o!.demo_referral_reward))})` : ''}`, staffId: req.user!.id });
    await audit({ orgId, actor: req.user, action: 'demo.referral_reward_given', entityType: 'learner', entityId: f.referred_by_learner_id, next: { friend: friendId }, req }, db);
    // Phase 63: when the school uses the family wallet, the reward is credited there and used on the next fee
    return (await import('../p63/growth.js')).creditReferral(db, orgId, f.referred_by_learner_id, friendId, f.full_name, Number(o?.demo_referral_reward ?? 0), req.user!);
  }).then((wallet) => ok(res, { given: true, ...(wallet ? { wallet: { used: wallet.used_paise / 100, fees: wallet.fees } } : {}) }));
}));

/** Phase 25 settings (credit window, referral amounts, certificate design). Phase 24 settings stay on PUT /settings. */
staffGrowth.get('/growth-settings', wrap(async (req, res) => {
  const o = await queryOne(`SELECT demo_credit_days, demo_referral_discount, demo_referral_reward, demo_certificate_design_id FROM organizations WHERE id = $1`, [orgIdOf(req)]);
  const designs = await query(`SELECT id, name FROM certificate_designs WHERE org_id = $1 AND status = 'active' ORDER BY name`, [orgIdOf(req)]);
  ok(res, { credit_days: Number(o?.demo_credit_days ?? 7), referral_discount: Number(o?.demo_referral_discount ?? 0) / 100, referral_reward: Number(o?.demo_referral_reward ?? 0) / 100, certificate_design_id: o?.demo_certificate_design_id ?? null, designs });
}));
staffGrowth.put('/growth-settings', manage, wrap(async (req, res) => {
  const b = parse(z.object({ credit_days: z.number().int().min(0).max(90).optional(), referral_discount: z.number().min(0).max(100000).optional(), referral_reward: z.number().min(0).max(100000).optional(), certificate_design_id: uuid.nullish() }), req.body);
  const orgId = orgIdOf(req);
  if (b.certificate_design_id && !(await queryOne(`SELECT 1 FROM certificate_designs WHERE id = $1 AND org_id = $2 AND status = 'active'`, [b.certificate_design_id, orgId]))) throw notFound('Certificate design');
  const sets: string[] = []; const vals: unknown[] = [orgId];
  const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if (b.credit_days !== undefined) add('demo_credit_days', b.credit_days);
  if (b.referral_discount !== undefined) add('demo_referral_discount', Math.round(b.referral_discount * 100));
  if (b.referral_reward !== undefined) add('demo_referral_reward', Math.round(b.referral_reward * 100));
  if (b.certificate_design_id !== undefined) add('demo_certificate_design_id', b.certificate_design_id ?? null);
  if (sets.length) await exec(`UPDATE organizations SET ${sets.join(', ')} WHERE id = $1`, vals);
  await audit({ orgId, actor: req.user, action: 'demo.growth_settings_updated', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

