import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import QRCode from 'qrcode';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { appUrl } from '../../lib/appurl.js';
import { conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { notifyUsers } from '../../lib/notify.js';
import { normalizeMobile } from '../../lib/phone.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { createFollowUp, logCrmActivity } from '../crm/service.js';
import { actingAdmin, alertTeam, manageToken, parseManageToken } from './funnel.js';

/**
 * Phase 26 (part 2): parent feedback with Google reviews, partner schools, and the trainer's session roster.
 */

// ------------------------------------------------------------------ partner schools
const cleanCode = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24);
export async function partnerByCode(orgId: string, code: string | null | undefined, db?: Db) {
  if (!code) return null;
  return queryOne(`SELECT p.id, p.name, p.code, pr.code AS promo_code, pr.active AS promo_active FROM demo_partners p LEFT JOIN demo_promos pr ON pr.id = p.promo_id WHERE p.org_id = $1 AND p.code = $2 AND p.active = TRUE`, [orgId, cleanCode(code)], db) as Promise<{ id: string; name: string; code: string; promo_code: string | null; promo_active: number | null } | null>;
}
const signReport = (id: string) => crypto.createHmac('sha256', env.JWT_SECRET).update(`partner-report|${id}`).digest('base64url').slice(0, 16);
export const partnerReportUrl = (id: string) => `${appUrl()}/partner/${id}.${signReport(id)}`;
const parseReport = (t: string) => { const [id, s] = String(t).split('.'); if (!id || !s || !/^[0-9a-f-]{36}$/i.test(id)) return null; const w = signReport(id); return s.length === w.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(w)) ? id : null; };
async function partnerStats(partnerId: string) {
  const r = await queryOne(`SELECT
      (SELECT COUNT(*) FROM crm_leads WHERE partner_id = $1) AS families,
      (SELECT COUNT(DISTINCT learner_id) FROM demo_bookings WHERE partner_id = $1 AND status IN ('booked','attended','no_show')) AS booked,
      (SELECT COUNT(DISTINCT learner_id) FROM demo_bookings WHERE partner_id = $1 AND status = 'attended') AS attended,
      (SELECT COUNT(*) FROM crm_leads WHERE partner_id = $1 AND lead_status = 'converted') AS enrolled,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM demo_bookings WHERE partner_id = $1 AND payment_status = 'paid') AS paid_paise`, [partnerId]);
  return { families: Number(r!.families), booked: Number(r!.booked), attended: Number(r!.attended), enrolled: Number(r!.enrolled), demo_fees: Number(r!.paid_paise) / 100 };
}
const linkFor = async (orgId: string, code: string) => { const o = await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [orgId]); return `${appUrl()}/book-demo/${o?.slug}?school=${code}`; };

// ------------------------------------------------------------------ public (mounted at /api/public)
export const publicMore = Router();
publicMore.use('/demo', limit('public demo more', 60));

publicMore.get('/demo/:slug/partner/:code', wrap(async (req, res) => {
  const o = /^[a-z0-9][a-z0-9-]{1,48}$/.test(String(req.params.slug)) ? await queryOne(`SELECT id FROM organizations WHERE slug = $1 AND status = 'active' AND demo_booking_enabled = TRUE`, [req.params.slug]) : null;
  if (!o) throw notFound('Demo page');
  const p = await partnerByCode(o.id, String(req.params.code)); if (!p) throw notFound('School');
  ok(res, { name: p.name, code: p.code, promo_code: p.promo_active ? p.promo_code : null });
}));

publicMore.post('/demo/manage/:token/feedback', limit('demo feedback', 10), wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  const b = parse(z.object({ score: z.number().int().min(0).max(10), comment: z.string().trim().max(500).nullish() }), req.body);
  const out = await tx(async (db) => {
    const bk = await queryOne(`SELECT b.id, b.org_id, b.learner_id, b.status, b.feedback_at, s.title, l.full_name, o.google_review_url FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id JOIN organizations o ON o.id = b.org_id WHERE b.id = $1 FOR UPDATE`, [id], db);
    if (!bk || bk.status !== 'attended') throw conflict('Feedback opens after the workshop.', 'NOT_ATTENDED');
    const first = !bk.feedback_at;
    await exec(`UPDATE demo_bookings SET feedback_score = $2, feedback_comment = $3, feedback_at = NOW(3) WHERE id = $1`, [id, b.score, b.comment ?? null], db);
    await logCrmActivity(db, { orgId: bk.org_id, learnerId: bk.learner_id, type: 'note', description: `Workshop feedback: ${b.score}/10${b.comment ? ` · "${b.comment}"` : ''}`, staffId: null });
    if (b.score <= 6 && first) {
      // an unhappy family: the manager hears about it today
      const lead = await queryOne(`SELECT counsellor_user_id FROM crm_leads WHERE learner_id = $1`, [bk.learner_id], db);
      const owner = (await actingAdmin(bk.org_id, db))?.id ?? lead?.counsellor_user_id;
      if (owner) {
        await createFollowUp(db, { orgId: bk.org_id, learnerId: bk.learner_id, assignedTo: owner, dueAt: new Date(), note: `😟 Feedback ${b.score}/10 after "${bk.title}": call the family today`, actorId: owner, quiet: true });
        await notifyUsers(db, { orgId: bk.org_id, userIds: [...new Set([owner, lead?.counsellor_user_id].filter(Boolean) as string[])], kind: 'crm.feedback', title: `Unhappy feedback: ${bk.full_name} (${b.score}/10)`, body: b.comment ?? 'No comment', link: `/learners/${bk.learner_id}` });
      }
      await alertTeam(db, bk.org_id, { key: `feedback:${id}`, subject: `😟 Feedback ${b.score}/10: ${bk.full_name} — ${bk.title}`, paragraphs: [b.comment ? `"${b.comment}"` : 'No comment left.', 'Please call the family today.'], link: `${appUrl()}/learners/${bk.learner_id}` });
    }
    await audit({ orgId: bk.org_id, actor: null, action: 'demo.feedback_given', entityType: 'demo_booking', entityId: id, next: { score: b.score } }, db);
    return { review_url: b.score >= 9 && bk.google_review_url ? `${appUrl()}/api/public/demo/manage/${manageToken(id)}/review` : null };
  });
  ok(res, { saved: true, ...out });
}));

publicMore.get('/demo/partner-report/:token', wrap(async (req, res) => {
  const id = parseReport(String(req.params.token)); if (!id) throw notFound('Report');
  const p = await queryOne(`SELECT p.id, p.name, p.code, p.org_id, COALESCE(o.brand_app_name, o.name) AS org_name FROM demo_partners p JOIN organizations o ON o.id = p.org_id WHERE p.id = $1`, [id]);
  if (!p) throw notFound('Report');
  res.set('Cache-Control', 'no-store');
  ok(res, { school: p.name, organization: p.org_name, link: await linkFor(p.org_id, p.code), qr_url: `/api/public/demo/partner-report/${encodeURIComponent(String(req.params.token))}/qr.png`, stats: await partnerStats(p.id) });   // counts only: no names
}));
publicMore.get('/demo/partner-report/:token/qr.png', wrap(async (req, res) => {
  const id = parseReport(String(req.params.token)); if (!id) throw notFound('Report');
  const p = await queryOne(`SELECT org_id, code FROM demo_partners WHERE id = $1`, [id]); if (!p) throw notFound('Report');
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }).send(await QRCode.toBuffer(await linkFor(p.org_id, p.code), { margin: 2, width: 600 }));
}));

// ------------------------------------------------------------------ staff (mounted at /api/demo)
export const staffMore = Router();
staffMore.use(requireOrg, requirePerm('crm:read'));
const manage = requirePerm('crm:manage');

staffMore.get('/partners', wrap(async (req, res) => {
  const rows = await query(`SELECT p.id, p.name, p.code, p.contact_name, p.contact_phone, p.contact_email, p.active, p.promo_id, pr.code AS promo_code FROM demo_partners p LEFT JOIN demo_promos pr ON pr.id = p.promo_id WHERE p.org_id = $1 ORDER BY p.active DESC, p.name`, [orgIdOf(req)]);
  const out = [];
  for (const p of rows) out.push({ ...p, active: !!p.active, link: await linkFor(orgIdOf(req), p.code), report_url: partnerReportUrl(p.id), stats: await partnerStats(p.id) });
  ok(res, out);
}));
const partnerBody = z.object({
  name: z.string().trim().min(2).max(120), code: z.string().trim().min(2).max(24).transform(cleanCode).refine((c) => c.length >= 2, 'Use letters and numbers.'),
  contact_name: z.string().trim().max(120).nullish(), contact_phone: z.string().trim().max(20).nullish(), contact_email: z.string().trim().toLowerCase().email().max(160).nullish().or(z.literal('').transform(() => null)),
  promo_id: uuid.nullish(), active: z.boolean().default(true),
});
staffMore.post('/partners', manage, wrap(async (req, res) => {
  const b = parse(partnerBody, req.body); const orgId = orgIdOf(req); const id = newId();
  if (b.promo_id && !(await queryOne(`SELECT 1 FROM demo_promos WHERE id = $1 AND org_id = $2`, [b.promo_id, orgId]))) throw notFound('Promo code');
  const phone = b.contact_phone ? normalizeMobile(b.contact_phone) ?? b.contact_phone : null;
  try { await exec(`INSERT INTO demo_partners (id, org_id, name, code, contact_name, contact_phone, contact_email, promo_id, active, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, orgId, b.name, b.code, b.contact_name ?? null, phone, b.contact_email ?? null, b.promo_id ?? null, b.active, req.user!.id]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict('That school code is taken.', 'DUPLICATE'); throw e; }
  await audit({ orgId, actor: req.user, action: 'demo.partner_created', entityType: 'demo_partner', entityId: id, next: { name: b.name, code: b.code }, req });
  ok(res, { id, link: await linkFor(orgId, b.code) }, undefined, 201);
}));
staffMore.patch('/partners/:id', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const b = parse(partnerBody.partial(), req.body);
  if (b.promo_id && !(await queryOne(`SELECT 1 FROM demo_promos WHERE id = $1 AND org_id = $2`, [b.promo_id, orgId]))) throw notFound('Promo code');
  const sets: string[] = []; const vals: unknown[] = [id, orgId];
  for (const k of ['name', 'code', 'contact_name', 'contact_phone', 'contact_email', 'promo_id', 'active'] as const) if (b[k] !== undefined) { vals.push(b[k] ?? null); sets.push(`${k} = $${vals.length}`); }
  if (sets.length) { try { const r = await exec(`UPDATE demo_partners SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2`, vals); if (!r.affectedRows) throw notFound('School'); } catch (e: any) { if (e?.errno === 1062) throw conflict('That school code is taken.', 'DUPLICATE'); throw e; } }
  await audit({ orgId, actor: req.user, action: 'demo.partner_updated', entityType: 'demo_partner', entityId: id, next: b, req });
  ok(res, { saved: true });
}));
staffMore.get('/partners/:id/qr.png', wrap(async (req, res) => {
  const p = await queryOne(`SELECT code FROM demo_partners WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!p) throw notFound('School');
  res.set({ 'Content-Type': 'image/png', 'Content-Disposition': `inline; filename="${p.code}-qr.png"`, 'Cache-Control': 'private, max-age=300' }).send(await QRCode.toBuffer(await linkFor(orgIdOf(req), p.code), { margin: 2, width: 800 }));
}));

staffMore.get('/feedback', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT b.id, b.feedback_score AS score, b.feedback_comment AS comment, b.feedback_at, s.title, l.id AS learner_id, l.full_name FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id
    WHERE b.org_id = $1 AND b.feedback_at IS NOT NULL ORDER BY b.feedback_at DESC LIMIT 200`, [orgId]);
  const n = rows.length; const pro = rows.filter((r) => r.score >= 9).length; const det = rows.filter((r) => r.score <= 6).length;
  const o = await queryOne(`SELECT google_review_url FROM organizations WHERE id = $1`, [orgId]);
  ok(res, { count: n, nps: n ? Math.round(((pro - det) / n) * 100) : null, average: n ? Math.round((rows.reduce((s, r) => s + Number(r.score), 0) / n) * 10) / 10 : null, promoters: pro, detractors: det, google_review_url: o?.google_review_url ?? null, items: rows });
}));
staffMore.put('/review-link', manage, wrap(async (req, res) => {
  const b = parse(z.object({ url: z.string().trim().max(300).url().refine((u) => /^https:\/\//.test(u), 'Use an https:// link.').nullable().or(z.literal('').transform(() => null)) }), req.body);
  const orgId = orgIdOf(req);
  await exec(`UPDATE organizations SET google_review_url = $2 WHERE id = $1`, [orgId, b.url]);
  await audit({ orgId, actor: req.user, action: 'demo.review_link_set', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

/** Workshop-day roster for the trainer's phone: every child on the slot with what the trainer needs to fill in. */
staffMore.get('/slots/:id/roster', wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const s = await queryOne(`SELECT id, title, starts_at, ends_at, location, meeting_url IS NOT NULL AS online, capacity, course_id FROM demo_slots WHERE id = $1 AND org_id = $2`, [id, orgId]);
  if (!s) throw notFound('Demo slot');
  const kids = await query(`SELECT b.id, b.status, b.grade, b.trainer_interests, b.trainer_note, b.robot_photo_id IS NOT NULL AS has_photo, b.confirmed_at IS NOT NULL AS confirmed, b.certificate_id IS NOT NULL AS has_certificate, b.payment_status, l.id AS learner_id, l.full_name,
      (SELECT pa.full_name FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent_name,
      (SELECT pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent_mobile
    FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE b.slot_id = $1 AND b.status IN ('booked','attended','no_show') ORDER BY l.full_name`, [id]);
  const courses = await query(`SELECT id, name FROM courses WHERE org_id = $1 AND deleted_at IS NULL AND status = 'active' ORDER BY name`, [orgId]);
  ok(res, { slot: { ...s, online: !!s.online }, courses, children: kids.map((k) => ({ ...k, interests: String(k.trainer_interests ?? '').split(',').filter(Boolean), has_photo: !!k.has_photo, has_certificate: !!k.has_certificate, confirmed: !!k.confirmed })) });
}));
