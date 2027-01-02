import { leadScore } from './score.js';
import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { appUrl } from '../../lib/appurl.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { inspectFile, placeBytes, sha256, withBytes } from '../files/store.js';
import { issueCertificate } from '../certificates/service.js';
import { brandFor, sendPdf } from '../certificates/routes.js';
import { CLOSED_STATUSES, createFollowUp, logCrmActivity, syncNextFollowUp } from '../crm/service.js';
import { changeStatus } from '../crm/routes.js';
import { rupees } from '../fees/money.js';
import { manageToken, parseManageToken } from './funnel.js';
const trackLink = (id: string, what: 'kit' | 'review') => `${appUrl()}/api/public/demo/manage/${manageToken(id)}/${what}`;
import { referralSummary } from './growth.js';

/**
 * Phase 25 (part 2): what happens after the workshop.
 *  • the course plan (trainer notes, a recommended course, open batches, the fee-credit window) on the parent's booking page
 *  • the robot photo and a public "my child's robot" page the parent switches on, with the completion certificate
 *  • the counsellor call queue
 */
export const INTERESTS = ['robotics', 'coding', 'ai', 'electronics', 'design'] as const;

// ------------------------------------------------------------------ share links (separate from the manage link: this one is public)
const signShare = (id: string) => crypto.createHmac('sha256', env.JWT_SECRET).update(`demo-share|${id}`).digest('base64url').slice(0, 16);
export const shareToken = (bookingId: string) => `${bookingId}.${signShare(bookingId)}`;
export const shareUrl = (bookingId: string) => `${appUrl()}/robot/${shareToken(bookingId)}`;
export function parseShareToken(token: string): string | null {
  const [id, s] = String(token).split('.');
  if (!id || !s || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const want = signShare(id);
  return s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)) ? id : null;
}

// ------------------------------------------------------------------ certificate
/** When the school chose a certificate design for demos, the child gets one on being marked attended (once). */
export async function issueDemoCertificate(db: Db, orgId: string, bookingId: string, issuedBy: string | null) {
  const o = await queryOne(`SELECT name, demo_certificate_design_id FROM organizations WHERE id = $1`, [orgId], db);
  if (!o?.demo_certificate_design_id) return null;
  const design = await queryOne(`SELECT * FROM certificate_designs WHERE id = $1 AND org_id = $2 AND status = 'active'`, [o.demo_certificate_design_id, orgId], db);
  if (!design) return null;
  const b = await queryOne(`SELECT b.learner_id, b.certificate_id, s.title, s.starts_at, l.full_name FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id WHERE b.id = $1`, [bookingId], db);
  if (!b || b.certificate_id) return b?.certificate_id ?? null;
  let certId = await issueCertificate(db, { orgId, orgName: o.name, design, learner: { id: b.learner_id, full_name: b.full_name }, date: new Date(b.starts_at).toISOString().slice(0, 10), issuedBy, batch: null, courseName: b.title });
  if (!certId) certId = (await queryOne(`SELECT id FROM certificates WHERE learner_id = $1 AND design_id = $2 AND batch_id IS NULL AND revoked_at IS NULL`, [b.learner_id, design.id], db))?.id ?? null;
  if (certId) await exec(`UPDATE demo_bookings SET certificate_id = $2 WHERE id = $1`, [bookingId, certId], db);
  return certId;
}
async function certOf(bookingId: string) {
  return queryOne(`SELECT c.* FROM demo_bookings b JOIN certificates c ON c.id = b.certificate_id WHERE b.id = $1 AND c.revoked_at IS NULL`, [bookingId]);
}
async function sendCertPdf(res: any, c: any, orgId: string) {
  const design = await queryOne(`SELECT show_logo FROM certificate_designs WHERE id = $1`, [c.design_id]);
  await sendPdf(res, c, await brandFor(orgId, !!design?.show_logo), `${c.code}.pdf`);
}

// ------------------------------------------------------------------ what the parent's booking page adds after the workshop
/** Extra blocks for the manage page (called by funnel.ts). */
export async function afterBlocks(b: { id: string; org_id: string; learner_id: string; status: string; payment_status: string; amount_paise: number; starts_at: string }) {
  const out: Record<string, unknown> = {};
  if (['booked', 'attended'].includes(b.status)) out.referral = await referralSummary(b.org_id, b.learner_id);
  if (b.status !== 'attended') return out;
  const x = await queryOne(`SELECT b.trainer_interests, b.trainer_note, b.recommended_course_id, b.requested_batch_id, b.robot_photo_id, b.share_enabled, b.certificate_id, s.course_id AS slot_course_id, o.demo_credit_days
      FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN organizations o ON o.id = b.org_id WHERE b.id = $1`, [b.id]);
  const courseId = x?.recommended_course_id ?? x?.slot_course_id ?? null;
  const course = courseId ? await queryOne(`SELECT id, name, description FROM courses WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [courseId, b.org_id]) : null;
  const batches = await query(`SELECT bt.id, bt.name, bt.start_date, bt.schedule, bt.capacity, bt.course_id, c.name AS course_name, br.name AS branch_name,
        bt.capacity - (SELECT COUNT(*) FROM learner_batch_memberships m WHERE m.batch_id = bt.id AND m.status = 'active') AS seats_left
      FROM batches bt JOIN courses c ON c.id = bt.course_id LEFT JOIN branches br ON br.id = bt.branch_id
      WHERE bt.org_id = $1 AND bt.deleted_at IS NULL AND bt.status IN ('upcoming','active') ${course ? 'AND bt.course_id = $2' : ''}
      ORDER BY bt.status = 'upcoming' DESC, bt.start_date LIMIT 12`, course ? [b.org_id, course.id] : [b.org_id]);
  const creditDays = Number(x?.demo_credit_days ?? 0);
  const paid = b.payment_status === 'paid' && Number(b.amount_paise) > 0;
  const cert = x?.certificate_id ? await queryOne(`SELECT code FROM certificates WHERE id = $1 AND revoked_at IS NULL`, [x.certificate_id]) : null;
  out.plan = {
    interests: String(x?.trainer_interests ?? '').split(',').filter(Boolean), trainer_note: x?.trainer_note ?? null,
    course: course ? { id: course.id, name: course.name, description: course.description } : null,
    batches: batches.map((r) => ({ id: r.id, course_id: r.course_id, name: r.name, course_name: r.course_name, branch: r.branch_name, start_date: r.start_date, schedule: typeof r.schedule === 'string' ? JSON.parse(r.schedule) : r.schedule, seats_left: r.capacity == null ? null : Math.max(0, Number(r.seats_left)) })),
    requested_batch_id: x?.requested_batch_id ?? null,
    credit: paid && creditDays > 0 ? { amount: Number(b.amount_paise) / 100, until: new Date(new Date(b.starts_at).getTime() + creditDays * 86_400_000).toISOString() } : null,
  };
  { // Phase 26: enrol and pay online, and the feedback question
    const { enrolOffers } = await import('./enrol.js');
    const planOut = out.plan as any;
    const e = await enrolOffers(b.org_id, b.id, planOut.batches);
    planOut.enrol = e.offers; planOut.enrolment = e.enrolment;
    const fb = await queryOne(`SELECT b.feedback_score, o.google_review_url FROM demo_bookings b JOIN organizations o ON o.id = b.org_id WHERE b.id = $1`, [b.id]);
    out.feedback = { score: fb?.feedback_score ?? null, review_url: fb?.feedback_score != null && Number(fb.feedback_score) >= 9 && fb?.google_review_url ? trackLink(b.id, 'review') : null };
  }
  // Phase 30: the kit the child used, so they can keep building at home (opened through a counted link)
  const kit = await queryOne(`SELECT demo_kit_name, demo_kit_url, demo_kit_price FROM organizations WHERE id = $1`, [b.org_id]);
  out.kit = kit?.demo_kit_url ? { name: kit.demo_kit_name || 'The robot kit', price: kit.demo_kit_price != null ? Number(kit.demo_kit_price) / 100 : null, url: trackLink(b.id, 'kit') } : null;
  out.share = { enabled: !!x?.share_enabled, url: shareUrl(b.id), has_photo: !!x?.robot_photo_id, certificate: cert ? { code: cert.code, verify_url: `${appUrl()}/verify/${cert.code}` } : null };
  return out;
}

// ------------------------------------------------------------------ public routes (mounted at /api/public)
export const publicAfter = Router();
publicAfter.use('/demo', limit('public demo after', 60));

publicAfter.post('/demo/manage/:token/share', limit('demo change', 10), wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  const b = parse(z.object({ enabled: z.boolean() }), req.body);
  const r = await exec(`UPDATE demo_bookings SET share_enabled = $2 WHERE id = $1 AND status = 'attended'`, [id, b.enabled]);
  if (!r.affectedRows) throw conflict('This is available after the workshop.', 'NOT_ATTENDED');
  const bk = await queryOne(`SELECT org_id, learner_id FROM demo_bookings WHERE id = $1`, [id]);
  await audit({ orgId: bk!.org_id, actor: null, action: b.enabled ? 'demo.share_enabled_by_parent' : 'demo.share_disabled_by_parent', entityType: 'demo_booking', entityId: id });
  ok(res, { enabled: b.enabled, url: shareUrl(id) });
}));
publicAfter.get('/demo/manage/:token/certificate.pdf', wrap(async (req, res) => {
  const id = parseManageToken(String(req.params.token)); if (!id) throw notFound('Booking');
  const c = await certOf(id); if (!c) throw notFound('Certificate');
  await sendCertPdf(res, c, c.org_id);
}));

async function sharedBooking(token: string) {
  const id = parseShareToken(token); if (!id) return null;
  const b = await queryOne(`SELECT b.id, b.org_id, b.learner_id, b.robot_photo_id, b.certificate_id, s.title, s.starts_at, l.full_name, o.slug, COALESCE(o.brand_app_name, o.name) AS org_name
      FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id JOIN organizations o ON o.id = b.org_id
      WHERE b.id = $1 AND b.status = 'attended' AND b.share_enabled = TRUE AND o.status = 'active'`, [id]);
  return b;
}
/** The public "my child's robot" page: first name only, the robot photo, the workshop, the certificate code and an invite link. */
publicAfter.get('/demo/share/:token', wrap(async (req, res) => {
  const b = await sharedBooking(String(req.params.token)); if (!b) throw notFound('Page');
  const cert = b.certificate_id ? await queryOne(`SELECT code FROM certificates WHERE id = $1 AND revoked_at IS NULL`, [b.certificate_id]) : null;
  const ref = await referralSummary(b.org_id, b.learner_id);
  res.set('Cache-Control', 'no-store');
  ok(res, { organization: b.org_name, slug: b.slug, child_first_name: String(b.full_name).split(/\s+/)[0], title: b.title, date: b.starts_at,
    photo_url: b.robot_photo_id ? `/api/public/demo/share/${encodeURIComponent(String(req.params.token))}/photo` : null,
    certificate: cert ? { code: cert.code, verify_url: `${appUrl()}/verify/${cert.code}`, pdf_url: `/api/public/demo/share/${encodeURIComponent(String(req.params.token))}/certificate.pdf` } : null,
    invite: { link: ref.link, friend_discount: ref.friend_discount } });
}));
publicAfter.get('/demo/share/:token/photo', wrap(async (req, res) => {
  const b = await sharedBooking(String(req.params.token)); if (!b?.robot_photo_id) throw notFound('Photo');
  const f = await withBytes(await queryOne(`SELECT mime_type, data, storage_key FROM files WHERE id = $1 AND org_id = $2 AND owner_type = 'demo_photo' AND deleted_at IS NULL`, [b.robot_photo_id, b.org_id]));
  if (!f) throw notFound('Photo');
  res.set({ 'Content-Type': f.mime_type, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }).send(f.data);
}));
publicAfter.get('/demo/share/:token/certificate.pdf', wrap(async (req, res) => {
  const b = await sharedBooking(String(req.params.token)); if (!b) throw notFound('Certificate');
  const c = await certOf(b.id); if (!c) throw notFound('Certificate');
  await sendCertPdf(res, c, b.org_id);
}));

/** HTML for /robot/:token with Open Graph tags, so a link pasted in WhatsApp shows the robot photo. */
export async function shareHtml(indexHtml: string, token: string) {
  const b = await sharedBooking(token);
  if (!b) return indexHtml;
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]!);
  const title = esc(`${String(b.full_name).split(/\s+/)[0]} built a robot at ${b.org_name}!`);
  const img = b.robot_photo_id ? `${appUrl()}/api/public/demo/share/${token}/photo` : `${appUrl()}/brand/kiko-600.webp`;
  const tags = `<meta property="og:title" content="${title}"><meta property="og:description" content="${esc(`${b.title} · Book your child's workshop too.`)}"><meta property="og:image" content="${esc(img)}"><meta property="og:url" content="${esc(shareUrl(b.id))}"><meta name="twitter:card" content="summary_large_image">`;
  return indexHtml.replace('</head>', `${tags}</head>`);
}

// ------------------------------------------------------------------ staff routes (mounted at /api/demo)
export const staffAfter = Router();
staffAfter.use(requireOrg, requirePerm('crm:read'));
const manage = requirePerm('crm:manage');

staffAfter.get('/bookings/:id/plan', wrap(async (req, res) => {
  const b = await queryOne(`SELECT b.id, b.status, b.trainer_interests, b.trainer_note, b.recommended_course_id, b.requested_batch_id, b.robot_photo_id, b.share_enabled, b.certificate_id, s.course_id AS slot_course_id
      FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id WHERE b.id = $1 AND b.org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!b) throw notFound('Booking');
  const courses = await query(`SELECT id, name FROM courses WHERE org_id = $1 AND deleted_at IS NULL AND status = 'active' ORDER BY name`, [orgIdOf(req)]);
  ok(res, { status: b.status, interests: String(b.trainer_interests ?? '').split(',').filter(Boolean), note: b.trainer_note, recommended_course_id: b.recommended_course_id ?? b.slot_course_id ?? null, requested_batch_id: b.requested_batch_id,
    has_photo: !!b.robot_photo_id, photo_url: b.robot_photo_id ? `/api/demo/bookings/${b.id}/photo` : null, share_enabled: !!b.share_enabled, share_url: shareUrl(b.id), has_certificate: !!b.certificate_id, courses, interest_options: INTERESTS });
}));
staffAfter.put('/bookings/:id/plan', manage, wrap(async (req, res) => { await savePlan(req, parse(uuid, req.params.id)); ok(res, { saved: true }); }));
/** Trainer notes for one attended child (staff route, and the teacher's own sessions). */
export async function savePlan(req: any, id: string) {
  const orgId = orgIdOf(req);
  const b = parse(z.object({ interests: z.array(z.enum(INTERESTS)).max(5).default([]), note: z.string().trim().max(500).nullish(), recommended_course_id: uuid.nullish() }), req.body);
  await tx(async (db) => {
    const bk = await queryOne(`SELECT id, status, learner_id FROM demo_bookings WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db);
    if (!bk) throw notFound('Booking');
    if (bk.status !== 'attended') throw conflict('Mark the child as attended first.', 'NOT_ATTENDED');
    if (b.recommended_course_id && !(await queryOne(`SELECT 1 FROM courses WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.recommended_course_id, orgId], db))) throw notFound('Course');
    await exec(`UPDATE demo_bookings SET trainer_interests = $2, trainer_note = $3, recommended_course_id = $4 WHERE id = $1`, [id, [...new Set(b.interests)].join(',') || null, b.note ?? null, b.recommended_course_id ?? null], db);
    if (b.recommended_course_id) await exec(`UPDATE crm_leads SET interested_course_id = COALESCE(interested_course_id, $2) WHERE learner_id = $1`, [bk.learner_id, b.recommended_course_id], db);
    await logCrmActivity(db, { orgId, learnerId: bk.learner_id, type: 'note', description: `Trainer notes after the workshop${b.interests.length ? ` · enjoyed ${b.interests.join(', ')}` : ''}${b.note ? ` · "${b.note}"` : ''}`, staffId: req.user!.id });
    await audit({ orgId, actor: req.user, action: 'demo.plan_saved', entityType: 'demo_booking', entityId: id, next: b, req }, db);
  });
}

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp'];
staffAfter.post('/bookings/:id/photo', manage, limit('demo photo', 30), express.raw({ type: () => true, limit: '6mb' }), wrap(async (req, res) => { await savePhoto(req, parse(uuid, req.params.id)); ok(res, { photo_url: `/api/demo/bookings/${req.params.id}/photo` }, undefined, 201); }));
/** The robot photo for one attended child (raw image body). */
export async function savePhoto(req: any, id: string) {
  const orgId = orgIdOf(req);
  const name = String(req.query.name ?? 'robot.jpg').slice(-100); const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || !buf.length) throw badRequest('Send the photo bytes as the request body.');
  const ext = name.split('.').pop()!.toLowerCase();
  if (!IMAGE_EXTS.includes(ext)) throw badRequest('Use a JPG, PNG or WebP photo.');
  const info = inspectFile(name, buf);
  const fileId = newId();
  const at = await placeBytes(orgId, 'files', fileId, buf, info.mime);
  await tx(async (db) => {
    const bk = await queryOne(`SELECT id, status, robot_photo_id FROM demo_bookings WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db);
    if (!bk) throw notFound('Booking');
    if (bk.status !== 'attended') throw conflict('Mark the child as attended first.', 'NOT_ATTENDED');
    await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key, owner_type, owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'demo_photo',$11)`,
      [fileId, orgId, req.user!.id, `robot.${ext}`, info.mime, buf.length, sha256(buf), at.data, at.storage, at.storage_key, id], db);
    if (bk.robot_photo_id) await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1`, [bk.robot_photo_id], db);
    await exec(`UPDATE demo_bookings SET robot_photo_id = $2 WHERE id = $1`, [id, fileId], db);
    await audit({ orgId, actor: req.user, action: 'demo.robot_photo_uploaded', entityType: 'demo_booking', entityId: id, next: { size: buf.length }, req }, db);
  });
}
staffAfter.get('/bookings/:id/photo', wrap(async (req, res) => {
  const f = await withBytes(await queryOne(`SELECT f.mime_type, f.data, f.storage_key FROM demo_bookings b JOIN files f ON f.id = b.robot_photo_id AND f.deleted_at IS NULL WHERE b.id = $1 AND b.org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]));
  if (!f) throw notFound('Photo');
  res.set({ 'Content-Type': f.mime_type, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' }).send(f.data);
}));
staffAfter.delete('/bookings/:id/photo', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const bk = await queryOne(`SELECT robot_photo_id FROM demo_bookings WHERE id = $1 AND org_id = $2`, [id, orgId]);
  if (!bk?.robot_photo_id) throw notFound('Photo');
  await exec(`UPDATE files SET deleted_at = NOW(3) WHERE id = $1`, [bk.robot_photo_id]);
  await exec(`UPDATE demo_bookings SET robot_photo_id = NULL WHERE id = $1`, [id]);
  await audit({ orgId, actor: req.user, action: 'demo.robot_photo_removed', entityType: 'demo_booking', entityId: id, req });
  ok(res, { removed: true });
}));
staffAfter.post('/bookings/:id/certificate', manage, wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  const certId = await tx(async (db) => {
    const bk = await queryOne(`SELECT status FROM demo_bookings WHERE id = $1 AND org_id = $2 FOR UPDATE`, [id, orgId], db);
    if (!bk) throw notFound('Booking');
    if (bk.status !== 'attended') throw conflict('Mark the child as attended first.', 'NOT_ATTENDED');
    const c = await issueDemoCertificate(db, orgId, id, req.user!.id);
    if (!c) throw conflict('Choose a certificate design for demos first (Demo classes → Growth settings).', 'NO_DESIGN');
    return c;
  });
  ok(res, { certificate_id: certId });
}));

// ------------------------------------------------------------------ the counsellor call queue
export const SCRIPTS: Record<string, string> = {
  next_step: 'They asked us to call. Thank them for coming, ask what their child enjoyed most, then suggest the recommended batch and timings. Offer to reserve a seat.',
  attended: 'Ask how their child liked the workshop and what they built. Share the course path for their grade and the batch timings. Mention the fee adjustment window if it applies.',
  new_enquiry: 'Introduce yourself, ask the child\'s grade and interests, and invite them to the next workshop. Send the booking link on WhatsApp.',
  no_show: 'Check if everything is fine, and offer another session. The family can also move the booking from their link.',
  unpaid: 'The seat was released because the payment did not go through. Ask if they had trouble paying and offer to send a fresh link.',
  upcoming: 'Confirm they are coming, share the address or link, and ask them to arrive 10 minutes early.',
  follow_up: 'Pick up from the last conversation (see the timeline).',
};
staffAfter.get('/queue', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const mine = req.query.mine === '1';
  const p: unknown[] = [orgId]; let mineSql = '';
  if (mine) { p.push(req.user!.id); mineSql = `AND cl.counsellor_user_id = $2`; }
  const rows = await query(`SELECT cl.learner_id, l.full_name, cl.lead_status, cl.temperature, cl.enquiry_at, cl.counsellor_user_id, cl.updated_at, u.full_name AS counsellor,
      (SELECT pa.full_name FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent_name,
      (SELECT pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent_mobile,
      (SELECT MIN(f.due_at) FROM follow_ups f WHERE f.learner_id = l.id AND f.status = 'open') AS follow_up_due,
      (SELECT MAX(a.occurred_at) FROM crm_activities a WHERE a.learner_id = l.id AND a.type IN ('called_parent','called_learner','whatsapp_sent')) AS last_contact,
      (SELECT MAX(a.occurred_at) FROM crm_activities a WHERE a.learner_id = l.id AND a.type = 'follow_up' AND a.description LIKE 'Asked for the next step%') AS asked_at,
      bk.id AS booking_id, bk.status AS booking_status, bk.payment_status, bk.amount_paise, bk.trainer_interests, bk.requested_batch_id, s.title AS slot_title, s.starts_at, s.ends_at, rb.name AS requested_batch, o.demo_credit_days,
      bk.source, bk.partner_id, bk.ad_ids IS NOT NULL AS has_ads, bk.grade, bk.feedback_score, bk.confirmed_at IS NOT NULL AS confirmed,
      EXISTS (SELECT 1 FROM crm_activities a WHERE a.learner_id = l.id AND a.type = 'whatsapp_reply') AS replied,
      EXISTS (SELECT 1 FROM demo_enrolments e WHERE e.learner_id = l.id AND e.status IN ('pending','failed','expired')) AS enrol_started
    FROM crm_leads cl JOIN learners l ON l.id = cl.learner_id AND l.deleted_at IS NULL JOIN organizations o ON o.id = cl.org_id LEFT JOIN users u ON u.id = cl.counsellor_user_id
    LEFT JOIN demo_bookings bk ON bk.id = (SELECT b2.id FROM demo_bookings b2 JOIN demo_slots s2 ON s2.id = b2.slot_id WHERE b2.learner_id = cl.learner_id ORDER BY s2.starts_at DESC LIMIT 1)
    LEFT JOIN demo_slots s ON s.id = bk.slot_id LEFT JOIN batches rb ON rb.id = bk.requested_batch_id
    WHERE cl.org_id = $1 ${mineSql} AND cl.lead_status NOT IN ('converted','not_interested','lost')
      AND (cl.enquiry_at > DATE_SUB(NOW(3), INTERVAL 30 DAY) OR s.starts_at > DATE_SUB(NOW(3), INTERVAL 30 DAY) OR EXISTS (SELECT 1 FROM follow_ups f WHERE f.learner_id = cl.learner_id AND f.status = 'open'))
    LIMIT 500`, p);
  const now = Date.now(); const day = 86_400_000;
  const out = rows.map((r) => {
    let score = 0; const why: string[] = []; let script = 'follow_up';
    const last = r.last_contact ? new Date(r.last_contact).getTime() : 0;
    const add = (n: number, w: string, sc?: string) => { score += n; why.push(w); if (sc && script === 'follow_up') script = sc; };
    if (r.asked_at && (!last || new Date(r.asked_at).getTime() > last)) add(60, r.requested_batch ? `Asked to join ${r.requested_batch}` : 'Asked for a call back', 'next_step');
    if (r.booking_status === 'attended' && r.ends_at) {
      const ago = Math.floor((now - new Date(r.ends_at).getTime()) / day);
      add(40 - Math.min(ago, 20), ago <= 0 ? 'Attended today' : `Attended ${ago} day${ago === 1 ? '' : 's'} ago`, 'attended');
      const credit = Number(r.demo_credit_days ?? 0);
      if (r.payment_status === 'paid' && credit > 0) { const left = Math.ceil((new Date(r.starts_at).getTime() + credit * day - now) / day); if (left >= 0) add(left <= 2 ? 25 : 10, `${rupees(Number(r.amount_paise)).replace(/\.00$/, '')} credit: ${left} day${left === 1 ? '' : 's'} left`); }
    }
    if (r.booking_status === 'no_show') add(20, 'Missed the workshop', 'no_show');
    if (r.booking_status === 'expired') add(15, 'Seat not paid', 'unpaid');
    if (r.lead_status === 'new' && !last) add(30, r.enquiry_at ? 'New enquiry, not called yet' : 'New lead, not called yet', 'new_enquiry');
    if (r.booking_status === 'booked' && r.starts_at && new Date(r.starts_at).getTime() - now < 2 * day && new Date(r.starts_at).getTime() > now) add(8, `Workshop ${new Date(r.starts_at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}`, 'upcoming');
    if (r.follow_up_due && new Date(r.follow_up_due).getTime() <= now) add(25, 'Follow-up due');
    if (r.temperature === 'hot') add(15, 'Hot lead');
    const interests = String(r.trainer_interests ?? '').split(',').filter(Boolean);
    if (last && now - last < day) score -= 40;                                 // called in the last day: let it rest
    const fit = leadScore({ source: r.source, partner_id: r.partner_id, has_ads: !!r.has_ads, grade: r.grade == null ? null : Number(r.grade), booking_status: r.booking_status, payment_status: r.payment_status,
      feedback_score: r.feedback_score == null ? null : Number(r.feedback_score), confirmed: !!r.confirmed, asked_next_step: !!r.asked_at, replied: !!r.replied, enrol_started: !!r.enrol_started, temperature: r.temperature });
    if (fit.hot) score += 10;                                                  // a likely family edges ahead of an equally urgent one
    return { lead_score: fit.score, hot: fit.hot, signals: fit.signals, booking_id: r.booking_id ?? null, learner_id: r.learner_id, child: r.full_name, parent_name: r.parent_name, parent_mobile: r.parent_mobile, lead_status: r.lead_status, temperature: r.temperature, counsellor: r.counsellor,
      score, reasons: why, script: SCRIPTS[script], workshop: r.slot_title ? { title: r.slot_title, starts_at: r.starts_at, status: r.booking_status } : null, interests, last_contact: r.last_contact, follow_up_due: r.follow_up_due };
  }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score || b.lead_score - a.lead_score).slice(0, 100);
  ok(res, out);
}));

const OUTCOMES = ['enrolling', 'interested', 'call_later', 'no_answer', 'not_interested'] as const;
staffAfter.post('/queue/:learnerId/outcome', manage, wrap(async (req, res) => {
  const learnerId = parse(uuid, req.params.learnerId); const orgId = orgIdOf(req);
  const b = parse(z.object({ outcome: z.enum(OUTCOMES), note: z.string().trim().max(500).nullish(), next_at: z.string().datetime({ offset: true }).nullish() }), req.body);
  await tx(async (db) => {
    const lead = await queryOne(`SELECT lead_status, counsellor_user_id FROM crm_leads WHERE learner_id = $1 AND org_id = $2 FOR UPDATE`, [learnerId, orgId], db);
    if (!lead) throw notFound('Lead');
    const label = { enrolling: 'Ready to enrol', interested: 'Interested', call_later: 'Call back later', no_answer: 'No answer', not_interested: 'Not interested' }[b.outcome];
    await logCrmActivity(db, { orgId, learnerId, type: 'called_parent', description: `Call: ${label}${b.note ? ` · ${b.note}` : ''}`, staffId: req.user!.id });
    // the call closes today's open follow-ups for this family; a new one is made when there is a next step
    await exec(`UPDATE follow_ups SET status = 'done', completed_at = NOW(3), completed_by = $2 WHERE learner_id = $1 AND status = 'open' AND due_at <= DATE_ADD(NOW(3), INTERVAL 1 DAY)`, [learnerId, req.user!.id], db);
    if (b.outcome === 'not_interested') { if (!CLOSED_STATUSES.includes(lead.lead_status)) await changeStatus(db, { orgId, learnerId, to: 'not_interested', actorId: req.user!.id }); }
    else {
      if (['new', 'contacted'].includes(lead.lead_status) && b.outcome !== 'no_answer') await changeStatus(db, { orgId, learnerId, to: b.outcome === 'interested' || b.outcome === 'enrolling' ? 'interested' : 'contacted', actorId: req.user!.id });
      else if (lead.lead_status === 'new') await changeStatus(db, { orgId, learnerId, to: 'contacted', actorId: req.user!.id });
      if (b.outcome === 'enrolling' || b.outcome === 'interested') await exec(`UPDATE crm_leads SET temperature = $2 WHERE learner_id = $1`, [learnerId, b.outcome === 'enrolling' ? 'hot' : 'warm'], db);
      const due = b.next_at ? new Date(b.next_at) : new Date(Date.now() + (b.outcome === 'no_answer' ? 4 : b.outcome === 'enrolling' ? 2 : 48) * 3600_000);
      const note = b.outcome === 'enrolling' ? 'Complete the admission (Learner 360 → Admit)' : b.outcome === 'no_answer' ? 'Try calling again' : b.note || 'Follow up';
      await createFollowUp(db, { orgId, learnerId, assignedTo: lead.counsellor_user_id ?? req.user!.id, dueAt: due, note, actorId: req.user!.id, quiet: true });
    }
    await syncNextFollowUp(db, learnerId);
    await audit({ orgId, actor: req.user, action: 'demo.call_logged', entityType: 'learner', entityId: learnerId, next: { outcome: b.outcome }, req }, db);
  });
  ok(res, { saved: true });
}));

