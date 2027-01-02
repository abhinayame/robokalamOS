import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { limit } from '../../middleware/limits.js';
import { p64Settings } from './shared.js';

/**
 * Phase 64 (4): EMI on course fees, through the existing Razorpay payment links (Razorpay checkout already offers card EMI,
 * cardless EMI and pay-later where the account has them switched on). The OS does not lend money or approve EMIs:
 * - the school sets up the offers it wants to show ("No-cost EMI, 3 months"), and families see an INDICATIVE monthly figure,
 *   always labelled as such; the bank / lender shows the final terms at checkout.
 * - a payment counts only when Razorpay's signed webhook says it is paid (unchanged); the gateway method is stored so the
 *   school can see how many families used EMI or pay-later.
 */
export const emiRouter = Router();   // /api/emi
emiRouter.use(requireOrg);
const read = requirePerm('fee:read'); const manage = requirePerm('fee:manage');

/** Indicative monthly instalment (reducing balance). No-cost EMI = the amount split evenly. Paise in, paise out. */
export function emiMonthly(amountPaise: number, months: number, annualRatePct: number) {
  if (!(amountPaise > 0) || months < 1) return 0;
  const r = annualRatePct / 1200;
  if (r <= 0) return Math.ceil(amountPaise / months);
  const f = Math.pow(1 + r, months);
  return Math.ceil((amountPaise * r * f) / (f - 1));
}
export async function emiOptions(orgId: string, amountPaise: number) {
  const s = await p64Settings(orgId); if (!s.emi_on || !(amountPaise > 0)) return { available: false, options: [] as any[], note: null };
  const offers = await query(`SELECT * FROM emi_offers WHERE org_id = $1 AND active = 1 ORDER BY months`, [orgId]);
  const options = offers.filter((o: any) => amountPaise >= Math.round(Number(o.min_amount) * 100)).map((o: any) => {
    const monthly = emiMonthly(amountPaise, Number(o.months), Number(o.annual_rate_pct));
    return { id: o.id, label: o.label, months: Number(o.months), no_cost: Number(o.annual_rate_pct) === 0, annual_rate_pct: Number(o.annual_rate_pct),
      monthly_paise: monthly, total_paise: monthly * Number(o.months) + Math.round(Number(o.processing_fee) * 100), processing_fee_paise: Math.round(Number(o.processing_fee) * 100) };
  });
  return { available: options.length > 0, options, note: s.emi_note || 'Indicative figures. Your bank or lender shows the final EMI and charges at checkout, and may approve or decline it.' };
}

const offerBody = z.object({
  label: z.string().trim().min(3).max(80), months: z.number().int().min(2).max(60), annual_rate_pct: z.number().min(0).max(60),
  processing_fee: z.number().min(0).max(100000).default(0), min_amount: z.number().min(0).max(10_000_000).default(0), active: z.boolean().default(true),
});
emiRouter.get('/', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await p64Settings(orgId);
  const offers = await query(`SELECT * FROM emi_offers WHERE org_id = $1 ORDER BY active DESC, months`, [orgId]);
  const uptake = await query(`SELECT COALESCE(gateway_method, 'not recorded') AS method, COUNT(*) AS n, SUM(amount) AS amount FROM payments
      WHERE org_id = $1 AND provider = 'razorpay' AND status <> 'voided' AND paid_at >= DATE_SUB(NOW(3), INTERVAL 90 DAY) GROUP BY COALESCE(gateway_method, 'not recorded') ORDER BY n DESC`, [orgId]);
  ok(res, {
    emi_on: !!s.emi_on, emi_note: s.emi_note ?? '',
    offers: offers.map((o: any) => ({ id: o.id, label: o.label, months: Number(o.months), annual_rate_pct: Number(o.annual_rate_pct), processing_fee: Number(o.processing_fee), min_amount: Number(o.min_amount), active: !!o.active })),
    uptake_90d: uptake.map((u: any) => ({ method: u.method, payments: Number(u.n), amount: Number(u.amount) })),
  });
}));
emiRouter.put('/settings', manage, wrap(async (req, res) => {
  const b = parse(z.object({ emi_on: z.boolean(), emi_note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req);
  await p64Settings(orgId);
  await exec(`UPDATE org_p64_settings SET emi_on = $2, emi_note = $3 WHERE org_id = $1`, [orgId, b.emi_on ? 1 : 0, b.emi_note || null]);
  await audit({ orgId, actor: req.user, action: 'emi.settings_updated', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));
emiRouter.post('/offers', manage, limit('emi offer', 60), wrap(async (req, res) => {
  const b = parse(offerBody, req.body); const orgId = orgIdOf(req); const id = newId();
  await exec(`INSERT INTO emi_offers (id, org_id, label, months, annual_rate_pct, processing_fee, min_amount, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, orgId, b.label, b.months, b.annual_rate_pct, b.processing_fee, b.min_amount, b.active ? 1 : 0]);
  await audit({ orgId, actor: req.user, action: 'emi.offer_created', entityType: 'emi_offer', entityId: id, next: b, req });
  ok(res, { id }, undefined, 201);
}));
emiRouter.put('/offers/:id', manage, wrap(async (req, res) => {
  const b = parse(offerBody, req.body); const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const r: any = await exec(`UPDATE emi_offers SET label = $3, months = $4, annual_rate_pct = $5, processing_fee = $6, min_amount = $7, active = $8 WHERE id = $1 AND org_id = $2`, [id, orgId, b.label, b.months, b.annual_rate_pct, b.processing_fee, b.min_amount, b.active ? 1 : 0]);
  if (!r?.affectedRows) throw notFound('Offer');
  await audit({ orgId, actor: req.user, action: 'emi.offer_updated', entityType: 'emi_offer', entityId: id, next: b, req });
  ok(res, { saved: true });
}));
/** Preview for staff: what a family would see for this amount. */
emiRouter.get('/preview', read, wrap(async (req, res) => {
  const q = parse(z.object({ amount: z.coerce.number().positive().max(10_000_000) }), req.query);
  ok(res, await emiOptions(orgIdOf(req), Math.round(q.amount * 100)));
}));
/** For the learner's current dues (staff view on the fee page). */
emiRouter.get('/learners/:id', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const due = await queryOne(`SELECT COALESCE(SUM(i.amount - i.paid_amount), 0) AS due FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active' WHERE i.org_id = $1 AND i.learner_id = $2 AND i.status IN ('pending','partial')`, [orgId, id]);
  ok(res, { due: Number(due?.due ?? 0), ...(await emiOptions(orgId, Math.round(Number(due?.due ?? 0) * 100))) });
}));

/** Families: indicative EMI on what they owe today, on the parent home page. */
export const publicEmi = Router();   // /api/public/home/:token/emi
publicEmi.get('/home/:token/emi', limit('parent home', 60), wrap(async (req, res) => {
  const { family } = await import('../family/routes.js'); const f = await family(String(req.params.token));
  const ids = f.kids.map((k: any) => k.id as string); if (!ids.length) return void ok(res, { due: 0, available: false, options: [], note: null });
  const { Params } = await import('../../db/pool.js'); const p = new Params();
  const due = await queryOne(`SELECT COALESCE(SUM(i.amount - i.paid_amount), 0) AS due FROM fee_installments i JOIN learner_fees lf ON lf.id = i.learner_fee_id AND lf.status = 'active' WHERE i.org_id = ${p.add(f.org_id)} AND i.learner_id IN ${p.in(ids)} AND i.status IN ('pending','partial')`, p.values);
  ok(res, { due: Number(due?.due ?? 0), ...(await emiOptions(f.org_id, Math.round(Number(due?.due ?? 0) * 100))) });
}));
