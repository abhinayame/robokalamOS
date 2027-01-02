import { whatsappNumber } from '../../lib/waNumber.js';
import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { notifyUsers } from '../../lib/notify.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { addDays, zonedToUtc } from '../attendance/time.js';
import { homeLink, progressUrl, reportLink } from '../demo/growtokens.js';
import { todayIn } from '../fees/money.js';
import { buildReport, prevMonth } from '../progress/report.js';
import { bytesOf, withBytes } from '../files/store.js';
import express from 'express';
import { asLang, familyLang } from '../../lib/familyLang.js';

/**
 * Phase 35: the parent home. One signed link per parent (no password) shows each child's classes, attendance, fees,
 * weekly notes and monthly report cards, and lets the parent ask for leave, book a make-up class and agree to the showcase.
 */
const DAY = 86_400_000;
const today = () => Math.floor(Date.now() / DAY);
export const homeUrl = (parentId: string, days = 45) => `${appUrl()}/home/${homeLink.token(`${parentId}:${today() + days}`)}`;
export const reportUrl = (learnerId: string, month: string) => `${appUrl()}/api/public/report/${reportLink.token(`${learnerId}:${month}`)}`;
const first = (n: unknown) => String(n ?? '').split(/\s+/)[0] ?? '';
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dateRe = /^\d{4}-\d{2}-\d{2}$/;

export async function admins(orgId: string, db?: Db) {
  return (await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'attendance:manage'
     WHERE u.org_id = $1 AND u.deleted_at IS NULL AND u.status = 'active' LIMIT 10`, [orgId], db)).map((u) => u.id as string);
}
export async function anAdmin(orgId: string, db?: Db) {
  const u = await queryOne(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.org_id = $1 AND r.code = 'org_admin' AND u.deleted_at IS NULL ORDER BY u.created_at LIMIT 1`, [orgId], db);
  if (!u) throw new AppError(409, 'NO_ADMIN', 'The school has no admin account yet.');
  return u.id as string;
}

// ------------------------------------------------------------------ who the link belongs to
export async function family(token: string) {
  const id = homeLink.parse(token); if (!id) throw notFound('Page');
  const [parentId, exp] = id.split(':'); if (!parentId || !exp) throw notFound('Page');
  if (Number(exp) < today()) throw new AppError(410, 'LINK_EXPIRED', 'This link has expired. Message us "home" on WhatsApp for a new one.');
  const p = await queryOne(`SELECT pa.id, pa.full_name, pa.org_id, pa.lang, pa.mobile, o.name AS org_name, o.brand_app_name, o.brand_logo_file_id, o.slug AS org_slug, o.support_phone, o.timezone, o.makeup_enabled, o.makeup_per_month, o.makeup_window_days, o.leave_auto_approve
      FROM parents pa JOIN organizations o ON o.id = pa.org_id AND o.status = 'active' AND o.deleted_at IS NULL WHERE pa.id = $1 AND pa.deleted_at IS NULL`, [parentId]);
  if (!p) throw notFound('Page');
  const kids = await query(`SELECT l.id, l.full_name, l.showcase_consent FROM learners l JOIN learner_parents lp ON lp.learner_id = l.id AND lp.parent_id = $1 WHERE l.deleted_at IS NULL AND l.org_id = $2 ORDER BY l.full_name LIMIT 8`, [p.id, p.org_id]);
  return { ...p, tz: (p.timezone as string) || 'Asia/Kolkata', kids };
}
export type Family = Awaited<ReturnType<typeof family>>;
export const kidOf = (f: Family, learnerId: string) => { const k = f.kids.find((x: any) => x.id === learnerId); if (!k) throw notFound('Child'); return k; };

/** Classes this child missed (absent or excused) in the make-up window that have no make-up yet. */
async function missedFor(orgId: string, learnerId: string, windowDays: number) {
  return query(`SELECT s.id, s.starts_at, s.title, b.name AS batch, a.status FROM attendance a JOIN class_sessions s ON s.id = a.session_id AND s.status <> 'cancelled' JOIN batches b ON b.id = s.batch_id
     WHERE a.org_id = $1 AND a.learner_id = $2 AND a.status IN ('absent','excused') AND s.starts_at < NOW(3) AND s.starts_at > DATE_SUB(NOW(3), INTERVAL $3 DAY)
       AND NOT EXISTS (SELECT 1 FROM makeup_bookings mb WHERE mb.learner_id = a.learner_id AND mb.missed_session_id = s.id AND mb.status <> 'cancelled')
     ORDER BY s.starts_at DESC LIMIT 10`, [orgId, learnerId, windowDays]);
}
/** Sessions of other batches of the same course with a free seat, in the next 3 weeks. */
export async function makeupOptions(orgId: string, learnerId: string, missedSessionId: string, onlySession?: string, db?: Db) {
  const m = await queryOne(`SELECT b.course_id FROM class_sessions s JOIN batches b ON b.id = s.batch_id WHERE s.id = $1 AND s.org_id = $2`, [missedSessionId, orgId], db);
  if (!m) return [];
  return query(`SELECT s.id, s.starts_at, s.ends_at, s.title, s.meeting_url IS NOT NULL AS online, b.name AS batch, b.capacity,
        (SELECT COUNT(*) FROM learner_batch_memberships x WHERE x.batch_id = b.id AND x.status = 'active') + (SELECT COUNT(*) FROM makeup_bookings y WHERE y.session_id = s.id AND y.status = 'booked') AS taken
      FROM class_sessions s JOIN batches b ON b.id = s.batch_id AND b.deleted_at IS NULL AND b.status IN ('active','upcoming')
     WHERE s.org_id = $1 AND b.course_id = $2 AND s.status = 'scheduled' AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 2 HOUR) AND s.starts_at < DATE_ADD(NOW(3), INTERVAL 21 DAY)
       AND NOT EXISTS (SELECT 1 FROM learner_batch_memberships mm WHERE mm.batch_id = b.id AND mm.learner_id = $3 AND mm.status = 'active')
       AND NOT EXISTS (SELECT 1 FROM makeup_bookings z WHERE z.session_id = s.id AND z.learner_id = $3 AND z.status <> 'cancelled')
       ${onlySession ? 'AND s.id = $4' : ''}
     ORDER BY s.starts_at LIMIT 12`, onlySession ? [orgId, m.course_id, learnerId, onlySession] : [orgId, m.course_id, learnerId], db)
    .then((rows) => rows.filter((r) => r.capacity === null || Number(r.taken) < Number(r.capacity)).map((r) => ({ id: r.id, starts_at: r.starts_at, ends_at: r.ends_at, title: r.title, batch: r.batch, online: !!r.online, seats_left: r.capacity === null ? null : Number(r.capacity) - Number(r.taken) })));
}
export async function makeupsThisMonth(orgId: string, learnerId: string, tz: string) {
  const from = zonedToUtc(`${todayIn(tz).slice(0, 7)}-01`, '00:00', tz);
  return Number((await queryOne(`SELECT COUNT(*) AS n FROM makeup_bookings WHERE org_id = $1 AND learner_id = $2 AND status <> 'cancelled' AND created_at >= $3`, [orgId, learnerId, from]))?.n ?? 0);
}

async function kidView(f: Family, k: any) {
  const o = f.org_id; const when = (d: unknown) => d;
  const batches = await query(`SELECT b.id, b.name FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id AND b.deleted_at IS NULL WHERE m.learner_id = $1 AND m.status = 'active' ORDER BY b.name`, [k.id]);
  const next = await query(`SELECT * FROM (
      SELECT s.id, s.title, s.starts_at, s.meeting_url, b.name AS batch, FALSE AS makeup, NULL AS makeup_id FROM class_sessions s JOIN learner_batch_memberships m ON m.batch_id = s.batch_id AND m.learner_id = $1 AND m.status = 'active' JOIN batches b ON b.id = s.batch_id
        WHERE s.org_id = $2 AND s.starts_at > NOW(3) AND s.status <> 'cancelled'
      UNION ALL SELECT s.id, s.title, s.starts_at, s.meeting_url, b.name, TRUE, mb.id FROM makeup_bookings mb JOIN class_sessions s ON s.id = mb.session_id JOIN batches b ON b.id = s.batch_id
        WHERE mb.learner_id = $1 AND mb.status = 'booked' AND s.starts_at > NOW(3)) x ORDER BY x.starts_at LIMIT 5`, [k.id, o]);
  const recent = await query(`SELECT s.starts_at, b.name AS batch, a.status FROM attendance a JOIN class_sessions s ON s.id = a.session_id JOIN batches b ON b.id = s.batch_id
     WHERE a.learner_id = $1 AND a.org_id = $2 AND s.starts_at < NOW(3) ORDER BY s.starts_at DESC LIMIT 8`, [k.id, o]);
  const att = await queryOne(`SELECT SUM(a.status IN ('present','late')) AS present, COUNT(*) AS total FROM attendance a JOIN class_sessions s ON s.id = a.session_id WHERE a.learner_id = $1 AND a.org_id = $2 AND s.starts_at < NOW(3) AND s.starts_at > DATE_SUB(NOW(3), INTERVAL 30 DAY)`, [k.id, o]);
  const due = await query(`SELECT i.id, i.label, i.amount - i.paid_amount AS left_amount, i.due_date, i.due_date < CURDATE() AS overdue FROM fee_installments i JOIN learner_fees lf ON lf.id = i.learner_fee_id AND lf.status = 'active'
     WHERE i.learner_id = $1 AND i.org_id = $2 AND i.status IN ('pending','partial') ORDER BY i.due_date LIMIT 6`, [k.id, o]);
  const h = await queryOne(`SELECT id, note, week_start FROM learner_highlights WHERE learner_id = $1 AND org_id = $2 AND status = 'ready' ORDER BY week_start DESC LIMIT 1`, [k.id, o]);
  const leaves = await query(`SELECT id, from_date, to_date, reason, status, decision_note FROM leave_requests WHERE learner_id = $1 ORDER BY created_at DESC LIMIT 5`, [k.id]);
  const missed = f.makeup_enabled ? await missedFor(o, k.id, Number(f.makeup_window_days)) : [];
  const used = await makeupsThisMonth(o, k.id, f.tz);
  const featured = Number((await queryOne(`SELECT COUNT(*) AS n FROM portfolio_items WHERE learner_id = $1 AND status = 'published' AND featured_at IS NOT NULL AND deleted_at IS NULL`, [k.id]))?.n ?? 0);
  // Phase 46: what each recent class covered (the family-facing note and topics; the team's note is never sent here).
  const { learnerLogs } = await import('../attendance/classlog.js');
  const classLog = await learnerLogs(k.id, 5, false);
  const { openFor } = await import('./challenges.js'); const challenges = await openFor(f.org_id, k.id);   // Phase 48
  const m0 = todayIn(f.tz).slice(0, 7); const months = [prevMonth(m0), prevMonth(prevMonth(m0)), prevMonth(prevMonth(prevMonth(m0)))];
  return {
    id: k.id, first_name: first(k.full_name), full_name: k.full_name, batches,
    next_classes: next.map((c) => ({ title: c.title || c.batch, batch: c.batch, starts_at: when(c.starts_at), join_url: c.meeting_url || null, makeup: !!Number(c.makeup), makeup_id: c.makeup_id })),
    attendance: { present: Number(att?.present ?? 0), total: Number(att?.total ?? 0), recent: recent.map((r) => ({ starts_at: r.starts_at, batch: r.batch, status: r.status })) },
    fees: { total: due.reduce((s, d) => s + Number(d.left_amount), 0), overdue: due.filter((d) => Number(d.overdue)).reduce((s, d) => s + Number(d.left_amount), 0), items: due.map((d) => ({ label: d.label, amount: Number(d.left_amount), due_date: d.due_date, overdue: !!Number(d.overdue) })) },
    highlight: h ? { note: h.note, week_start: h.week_start, url: progressUrl(h.id) } : null,
    reports: months.map((m) => ({ month: m, label: monthName(m), url: reportUrl(k.id, m) })),
    leaves, makeup: { enabled: !!f.makeup_enabled, left_this_month: Math.max(0, Number(f.makeup_per_month) - used), missed: missed.map((s) => ({ session_id: s.id, starts_at: s.starts_at, title: s.title || s.batch, batch: s.batch, status: s.status })) },
    showcase: { consent: !!k.showcase_consent, featured },
    challenges: challenges.map((c: any) => ({ id: c.id, title: c.title, brief: c.brief, xp: Number(c.xp), due_date: String(c.due_date).slice(0, 10), entry: c.entry_status ? { status: c.entry_status, note: c.entry_note, at: c.entry_at } : null })),
    class_log: classLog.map((c: any) => ({ session_id: c.session_id, starts_at: c.starts_at, batch: c.batch, topics: c.topics, summary: c.summary, has_photo: c.has_photo, was_there: c.my_status == null ? null : c.my_status !== 'absent' })),
  };
}

// ------------------------------------------------------------------ public (mounted at /api/public)
export const publicFamily = Router();
publicFamily.get('/home/:token', limit('parent home', 60), wrap(async (req, res) => {
  const f = await family(String(req.params.token));
  const phone = String((await whatsappNumber(f.org_id, f.support_phone)) ?? '').replace(/\D/g, '');
  const { isConfigured } = await import('../fees/razorpay.js');
  res.set('Cache-Control', 'no-store');
  ok(res, {
    org: { name: f.brand_app_name || f.org_name, slug: f.org_slug, logo_url: f.brand_logo_file_id ? `/api/public/orgs/${f.org_slug}/logo` : null, whatsapp: phone.length >= 10 ? `https://wa.me/${phone.length === 10 ? `91${phone}` : phone}` : null, timezone: f.tz, showcase_url: `${appUrl()}/showcase/${f.org_slug}` },
    parent: { first_name: first(f.full_name) }, lang: await familyLang({ orgId: f.org_id, parentId: f.id }), lang_chosen: !!f.lang, online_payments: isConfigured(), leave_auto_approve: !!f.leave_auto_approve,
    children: await Promise.all(f.kids.map((k: any) => kidView(f, k))),
  });
}));
publicFamily.post('/home/:token/pay', limit('parent pay', 10), wrap(async (req, res) => {
  const f = await family(String(req.params.token)); const k = kidOf(f, parse(z.object({ learner_id: uuid }), req.body).learner_id);
  const { isConfigured } = await import('../fees/razorpay.js'); if (!isConfigured()) throw new AppError(409, 'NOT_CONFIGURED', 'Online payment is not available. Please pay at the centre.');
  const due = await query(`SELECT i.id FROM fee_installments i JOIN learner_fees lf ON lf.id = i.learner_fee_id AND lf.status = 'active' WHERE i.learner_id = $1 AND i.status IN ('pending','partial') ORDER BY i.due_date LIMIT 6`, [k.id]);
  if (!due.length) throw badRequest('Nothing is due right now.');
  const { createPayLink } = await import('../fees/paylinks.js');
  ok(res, { url: (await createPayLink({ orgId: f.org_id, userId: null } as any, k.id, due.map((d) => d.id))).short_url });
}));

const leaveBody = z.object({ learner_id: uuid, from_date: z.string().regex(dateRe), to_date: z.string().regex(dateRe), reason: z.string().trim().max(300).nullish() });
publicFamily.post('/home/:token/leave', limit('leave request', 10), wrap(async (req, res) => {
  const f = await family(String(req.params.token)); const b = parse(leaveBody, req.body); const k = kidOf(f, b.learner_id);
  const t = todayIn(f.tz);
  if (b.from_date < addDays(t, -7)) throw badRequest('The leave can start at most a week ago.');
  if (b.to_date < b.from_date) throw badRequest('"To" must be on or after "from".');
  if (b.to_date > addDays(b.from_date, 60)) throw badRequest('Ask for at most 60 days at a time.');
  if (await queryOne(`SELECT 1 AS x FROM leave_requests WHERE learner_id = $1 AND status IN ('pending','approved') AND from_date <= $3 AND to_date >= $2`, [k.id, b.from_date, b.to_date])) throw conflict('There is already a leave request for these dates.', 'OVERLAP');
  const id = newId();
  await tx(async (db) => {
    await exec(`INSERT INTO leave_requests (id, org_id, learner_id, parent_id, from_date, to_date, reason) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, f.org_id, k.id, f.id, b.from_date, b.to_date, b.reason || null], db);
    if (f.leave_auto_approve) await decideLeave(db, { id, orgId: f.org_id, status: 'approved', actorId: await anAdmin(f.org_id, db), note: null, tz: f.tz });
    await notifyUsers(db, { orgId: f.org_id, userIds: await admins(f.org_id, db), kind: 'leave.requested', title: `🗓️ Leave ${f.leave_auto_approve ? 'noted' : 'requested'}: ${k.full_name}`, body: `${b.from_date} to ${b.to_date}${b.reason ? ` · ${b.reason}` : ''}`, link: '/family?tab=leave', learnerId: k.id }).catch(() => undefined);
  });
  ok(res, { id, status: f.leave_auto_approve ? 'approved' : 'pending' }, undefined, 201);
}));
publicFamily.delete('/home/:token/leave/:id', limit('leave request', 10), wrap(async (req, res) => {
  const f = await family(String(req.params.token));
  const l = await queryOne(`SELECT id, learner_id, status FROM leave_requests WHERE id = $1`, [parse(uuid, req.params.id)]);
  if (!l || !f.kids.some((k: any) => k.id === l.learner_id)) throw notFound('Leave');
  if (l.status !== 'pending') throw conflict('Only a leave that is still waiting can be withdrawn. Message the centre to change it.', 'NOT_PENDING');
  await exec(`UPDATE leave_requests SET status = 'withdrawn' WHERE id = $1`, [l.id]);
  ok(res, { withdrawn: true });
}));

publicFamily.get('/home/:token/makeup/:learnerId/:missedId', limit('makeup options', 60), wrap(async (req, res) => {
  const f = await family(String(req.params.token)); const k = kidOf(f, parse(uuid, req.params.learnerId));
  const missed = parse(uuid, req.params.missedId);
  if (!(await missedFor(f.org_id, k.id, Number(f.makeup_window_days))).some((s) => s.id === missed)) throw notFound('Missed class');
  ok(res, await makeupOptions(f.org_id, k.id, missed));
}));
publicFamily.post('/home/:token/makeup', limit('makeup booking', 10), wrap(async (req, res) => {
  const f = await family(String(req.params.token)); const b = parse(z.object({ learner_id: uuid, missed_session_id: uuid, session_id: uuid }), req.body); const k = kidOf(f, b.learner_id);
  ok(res, await bookMakeup({ orgId: f.org_id, learnerId: k.id, missed: b.missed_session_id, session: b.session_id, via: 'parent', tz: f.tz, perMonth: Number(f.makeup_per_month), window: Number(f.makeup_window_days), enabled: !!f.makeup_enabled }), undefined, 201);
}));
publicFamily.delete('/home/:token/makeup/:id', limit('makeup booking', 10), wrap(async (req, res) => {
  const f = await family(String(req.params.token));
  const m = await queryOne(`SELECT mb.id, mb.learner_id, mb.status, s.starts_at FROM makeup_bookings mb JOIN class_sessions s ON s.id = mb.session_id WHERE mb.id = $1`, [parse(uuid, req.params.id)]);
  if (!m || !f.kids.some((k: any) => k.id === m.learner_id)) throw notFound('Make-up');
  if (m.status !== 'booked') throw conflict('This make-up is not booked.', 'NOT_BOOKED');
  if (new Date(m.starts_at).getTime() < Date.now() + 2 * 3_600_000) throw conflict('It starts in less than 2 hours. Please message the centre.', 'TOO_LATE');
  await exec(`UPDATE makeup_bookings SET status = 'cancelled' WHERE id = $1`, [m.id]);
  ok(res, { cancelled: true });
}));
publicFamily.put('/home/:token/showcase', limit('showcase consent', 20), wrap(async (req, res) => {
  const f = await family(String(req.params.token)); const b = parse(z.object({ learner_id: uuid, consent: z.boolean() }), req.body); const k = kidOf(f, b.learner_id);
  await exec(`UPDATE learners SET showcase_consent = $2 WHERE id = $1`, [k.id, b.consent]);
  if (!b.consent) await exec(`UPDATE portfolio_items SET featured_at = NULL WHERE learner_id = $1`, [k.id]);   // taking consent back removes the child from the showcase at once
  await audit({ orgId: f.org_id, actor: null, action: b.consent ? 'showcase.consent_given' : 'showcase.consent_withdrawn', entityType: 'learner', entityId: k.id, next: { by_parent: f.id } } as any);
  ok(res, { consent: b.consent });
}));

/** Phase 48: the language the family reads their page, report cards, receipts and messages in. */
publicFamily.put('/home/:token/lang', limit('family lang', 20), wrap(async (req, res) => {
  const f = await family(String(req.params.token)); const b = parse(z.object({ lang: z.enum(['en', 'te', 'hi']) }), req.body);
  await exec(`UPDATE parents SET lang = $2 WHERE id = $1`, [f.id, b.lang]);
  ok(res, { lang: b.lang });
}));
/** Phase 48: the child's build-at-home challenge photo or video, uploaded on the family page (raw body, up to 16 MB). */
publicFamily.post('/home/:token/challenge/:challengeId', limit('challenge upload', 10), express.raw({ type: () => true, limit: '17mb' }), wrap(async (req, res) => {
  const f = await family(String(req.params.token)); const k = kidOf(f, parse(uuid, req.query.learner_id));
  const { uploadEntry } = await import('./challenges.js');
  const caption = typeof req.query.caption === 'string' ? req.query.caption.trim().slice(0, 300) || null : null;
  ok(res, { ...(await uploadEntry(f.org_id, k.id, parse(uuid, req.params.challengeId), f.mobile ?? null, req.body as Buffer, caption)), status: 'pending' }, undefined, 201);
}));

/** The monthly report card PDF (signed link, for WhatsApp and the parent home). */
publicFamily.get('/report/:token', limit('report card', 30), wrap(async (req, res) => {
  const id = reportLink.parse(String(req.params.token)); if (!id) throw notFound('Report');
  const [learnerId, month] = id.split(':') as [string, string];
  const l = await queryOne(`SELECT l.id, l.org_id, l.full_name, l.learner_code, o.timezone FROM learners l JOIN organizations o ON o.id = l.org_id WHERE l.id = $1 AND l.deleted_at IS NULL`, [learnerId]);
  if (!l) throw notFound('Report');
  const r = await buildReport(l.org_id, l.id, month, l.timezone || 'Asia/Kolkata'); if (!r) throw notFound('Report');
  const lang = req.query.lang ? asLang(req.query.lang) : await familyLang({ orgId: l.org_id, learnerId: l.id });   // Phase 48
  const brand = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name, brand_color, brand_logo_file_id FROM organizations WHERE id = $1`, [l.org_id]);
  const color = /^#[0-9a-f]{6}$/i.test(brand?.brand_color ?? '') ? brand!.brand_color : '#12263f';
  const logo = brand?.brand_logo_file_id ? (await bytesOf(await queryOne(`SELECT data, storage_key FROM files WHERE id = $1 AND org_id = $2 AND owner_type = 'branding' AND deleted_at IS NULL`, [brand.brand_logo_file_id, l.org_id]))) : null;
  const { pdfReport } = await import('../progress/routes.js');
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Report card ${month} - ${l.full_name}`, Author: brand?.name ?? '' } });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="report-${month}-${l.learner_code}.pdf"`); res.setHeader('Cache-Control', 'private, no-store');
  doc.pipe(res); pdfReport(doc, r, brand?.name ?? '', color, logo, monthName(month), lang); doc.end();
}));

/** The school's showcase: featured projects of children whose parents agreed. First names only. */
publicFamily.get('/showcase/:org', limit('showcase', 120), wrap(async (req, res) => {
  const o = await queryOne(`SELECT id, slug, COALESCE(brand_app_name, name) AS name, brand_logo_file_id FROM organizations WHERE slug = $1 AND status = 'active' AND deleted_at IS NULL`, [String(req.params.org)]);
  if (!o) throw notFound('Showcase');
  const items = await query(`SELECT p.id, p.title, p.description, p.video_url, p.featured_at, l.full_name, b.name AS batch,
        (SELECT f.id FROM files f WHERE f.owner_type = 'portfolio' AND f.owner_id = p.id AND f.deleted_at IS NULL AND f.mime_type LIKE 'image/%' ORDER BY f.created_at LIMIT 1) AS photo_id
      FROM portfolio_items p JOIN learners l ON l.id = p.learner_id AND l.deleted_at IS NULL AND l.showcase_consent = TRUE LEFT JOIN batches b ON b.id = p.batch_id
     WHERE p.org_id = $1 AND p.status = 'published' AND p.featured_at IS NOT NULL AND p.deleted_at IS NULL ORDER BY p.featured_at DESC LIMIT 60`, [o.id]);
  const yt = (u: string | null) => (u ? /^https:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/i.exec(u)?.[1] ?? null : null);
  res.set('Cache-Control', 'public, max-age=300');
  ok(res, { org: { name: o.name, slug: o.slug, logo_url: o.brand_logo_file_id ? `/api/public/orgs/${o.slug}/logo` : null, book_url: `/book-demo/${o.slug}?utm_source=showcase` },
    items: items.map((i) => ({ id: i.id, title: i.title, description: i.description, child: first(i.full_name), batch: i.batch, youtube_id: yt(i.video_url), photo_url: i.photo_id ? `/api/public/showcase/${o.slug}/photo/${i.photo_id}` : null })) });
}));
/** A class photo from a class log, for the family of a child in that batch. */
publicFamily.get('/home/:token/class-photo/:sessionId', limit('class photo', 120), wrap(async (req, res) => {
  const f = await family(String(req.params.token)); const sid = parse(uuid, req.params.sessionId);
  const p = new Params();
  const row = await withBytes(await queryOne(`SELECT fl.mime_type, fl.data, fl.storage_key FROM class_logs c JOIN files fl ON fl.id = c.photo_file_id AND fl.deleted_at IS NULL AND fl.mime_type LIKE 'image/%'
      JOIN class_sessions s ON s.id = c.session_id
     WHERE c.session_id = ${p.add(sid)} AND c.org_id = ${p.add(f.org_id)}
       AND EXISTS (SELECT 1 FROM learner_batch_memberships m WHERE m.batch_id = c.batch_id AND s.starts_at >= m.joined_at AND m.learner_id IN ${p.in(f.kids.map((k: any) => k.id).concat(['-']))})`, p.values));
  if (!row) throw notFound('Photo');
  res.set({ 'Content-Type': row.mime_type, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' }).send(row.data);
}));

publicFamily.get('/showcase/:org/photo/:fileId', limit('showcase photo', 300), wrap(async (req, res) => {
  const f = await withBytes(await queryOne(`SELECT f.mime_type, f.data, f.storage_key FROM files f JOIN portfolio_items p ON p.id = f.owner_id AND f.owner_type = 'portfolio' AND p.status = 'published' AND p.featured_at IS NOT NULL AND p.deleted_at IS NULL
      JOIN learners l ON l.id = p.learner_id AND l.showcase_consent = TRUE JOIN organizations o ON o.id = p.org_id AND o.slug = $2 WHERE f.id = $1 AND f.deleted_at IS NULL AND f.mime_type LIKE 'image/%'`, [parse(uuid, req.params.fileId), String(req.params.org)]));
  if (!f) throw notFound('Photo');
  res.set({ 'Content-Type': f.mime_type, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }).send(f.data);
}));

// ------------------------------------------------------------------ shared actions
export async function decideLeave(db: Db, a: { id: string; orgId: string; status: 'approved' | 'declined'; actorId: string; note: string | null; tz: string }) {
  const l = await queryOne(`SELECT * FROM leave_requests WHERE id = $1 AND org_id = $2 FOR UPDATE`, [a.id, a.orgId], db); if (!l) throw notFound('Leave');
  if (l.status !== 'pending') throw conflict('This leave has already been decided.', 'DECIDED');
  await exec(`UPDATE leave_requests SET status = $2, decided_by = $3, decided_at = NOW(3), decision_note = $4 WHERE id = $1`, [a.id, a.status, a.actorId, a.note], db);
  if (a.status !== 'approved') return { excused: 0 };
  const d = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
  const from = zonedToUtc(d(l.from_date), '00:00', a.tz); const to = zonedToUtc(addDays(d(l.to_date), 1), '00:00', a.tz);
  const sessions = await query(`SELECT s.id, s.batch_id FROM class_sessions s JOIN learner_batch_memberships m ON m.batch_id = s.batch_id AND m.learner_id = $1 AND m.status = 'active'
     WHERE s.org_id = $2 AND s.status <> 'cancelled' AND s.starts_at >= $3 AND s.starts_at < $4`, [l.learner_id, a.orgId, from, to], db);
  for (const s of sessions) {
    await exec(`INSERT INTO attendance (id, org_id, session_id, batch_id, learner_id, status, note, marked_by) VALUES ($1,$2,$3,$4,$5,'excused',$6,$7)
      ON DUPLICATE KEY UPDATE status = IF(status = 'absent', 'excused', status), note = COALESCE(note, VALUES(note))`, [newId(), a.orgId, s.id, s.batch_id, l.learner_id, `Leave${l.reason ? `: ${String(l.reason).slice(0, 180)}` : ''}`, a.actorId], db);
  }
  return { excused: sessions.length };
}
async function bookMakeup(a: { orgId: string; learnerId: string; missed: string; session: string; via: 'parent' | 'staff'; tz: string; perMonth: number; window: number; enabled: boolean }) {
  if (!a.enabled && a.via === 'parent') throw conflict('Make-up classes are not open for booking. Please message the centre.', 'MAKEUP_OFF');
  if (!(await missedFor(a.orgId, a.learnerId, a.window)).some((s) => s.id === a.missed)) throw badRequest('That class cannot be made up (it was attended, is too old, or already has a make-up).');
  if (a.via === 'parent' && (await makeupsThisMonth(a.orgId, a.learnerId, a.tz)) >= a.perMonth) throw conflict(`You have used this month's ${a.perMonth} make-up class${a.perMonth === 1 ? '' : 'es'}. Please message the centre.`, 'MAKEUP_LIMIT');
  return tx(async (db) => {
    const opt = (await makeupOptions(a.orgId, a.learnerId, a.missed, a.session, db))[0];
    if (!opt) throw conflict('That class is full or no longer open. Pick another time.', 'NOT_AVAILABLE');
    const id = newId();
    await exec(`INSERT INTO makeup_bookings (id, org_id, learner_id, missed_session_id, session_id, booked_via) VALUES ($1,$2,$3,$4,$5,$6)`, [id, a.orgId, a.learnerId, a.missed, a.session, a.via], db);
    await notifyUsers(db, { orgId: a.orgId, userIds: await admins(a.orgId, db), kind: 'makeup.booked', title: `🔁 Make-up booked: ${opt.batch}`, body: `${String(opt.starts_at)}`, link: '/family?tab=makeup', learnerId: a.learnerId }).catch(() => undefined);
    return { id, session: opt };
  });
}

// ------------------------------------------------------------------ staff (mounted at /api/family)
export const staffFamily = Router();
staffFamily.use(requireOrg);
const read = requireAnyPerm('attendance:read', 'attendance:manage', 'crm:read');
const manage = requirePerm('attendance:manage');
const tzOf = async (orgId: string) => (await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone || 'Asia/Kolkata';

staffFamily.get('/settings', read, wrap(async (req, res) => {
  const o = await queryOne(`SELECT makeup_enabled, makeup_per_month, makeup_window_days, leave_auto_approve, slug, birthday_wishes, birthday_xp FROM organizations WHERE id = $1`, [orgIdOf(req)]);
  ok(res, { makeup_enabled: !!o?.makeup_enabled, makeup_per_month: Number(o?.makeup_per_month), makeup_window_days: Number(o?.makeup_window_days), leave_auto_approve: !!o?.leave_auto_approve, showcase_url: `${appUrl()}/showcase/${o?.slug}`,
    birthday_wishes: !!o?.birthday_wishes, birthday_xp: Number(o?.birthday_xp ?? 25) });
}));
staffFamily.put('/settings', requirePerm('org:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ makeup_enabled: z.boolean(), makeup_per_month: z.number().int().min(0).max(10), makeup_window_days: z.number().int().min(7).max(90), leave_auto_approve: z.boolean(),
    birthday_wishes: z.boolean().optional(), birthday_xp: z.number().int().min(0).max(500).optional() }), req.body); const orgId = orgIdOf(req);
  await exec(`UPDATE organizations SET makeup_enabled = $2, makeup_per_month = $3, makeup_window_days = $4, leave_auto_approve = $5, birthday_wishes = COALESCE($6, birthday_wishes), birthday_xp = COALESCE($7, birthday_xp) WHERE id = $1`,
    [orgId, b.makeup_enabled, b.makeup_per_month, b.makeup_window_days, b.leave_auto_approve, b.birthday_wishes ?? null, b.birthday_xp ?? null]);
  await audit({ orgId, actor: req.user, action: 'family.settings', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

/** Phase 48: today's and this week's birthdays of the children this person teaches or manages (the trainer's desk). */
staffFamily.get('/birthdays', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const { upcomingBirthdays } = await import('./birthdays.js'); const { learnerScope } = await import('../../lib/scope.js');
  const o = await queryOne(`SELECT timezone, birthday_wishes FROM organizations WHERE id = $1`, [orgId]);
  ok(res, { wishes_on: !!o?.birthday_wishes, birthdays: await upcomingBirthdays(orgId, o?.timezone || 'Asia/Kolkata', (p) => learnerScope(req.user!, p, 'l'), 7) });
}));

staffFamily.get('/leaves', read, wrap(async (req, res) => {
  const st = parse(z.enum(['pending', 'approved', 'declined', 'withdrawn', 'all']).default('pending'), req.query.status);
  ok(res, await query(`SELECT r.id, r.learner_id, l.full_name AS learner, pa.full_name AS parent, r.from_date, r.to_date, r.reason, r.status, r.decision_note, r.created_at, r.decided_at, u.full_name AS decided_by,
      (SELECT GROUP_CONCAT(b.name ORDER BY b.name SEPARATOR ', ') FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id WHERE m.learner_id = r.learner_id AND m.status = 'active') AS batches
    FROM leave_requests r JOIN learners l ON l.id = r.learner_id LEFT JOIN parents pa ON pa.id = r.parent_id LEFT JOIN users u ON u.id = r.decided_by
    WHERE r.org_id = $1 ${st === 'all' ? '' : 'AND r.status = $2'} ORDER BY r.status = 'pending' DESC, r.from_date DESC LIMIT 200`, st === 'all' ? [orgIdOf(req)] : [orgIdOf(req), st]));
}));
staffFamily.put('/leaves/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['approved', 'declined']), note: z.string().trim().max(300).nullish() }), req.body); const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const tz = await tzOf(orgId);
  const r = await tx((db) => decideLeave(db, { id, orgId, status: b.status, actorId: req.user!.id, note: b.note || null, tz }));
  await audit({ orgId, actor: req.user, action: `leave.${b.status}`, entityType: 'leave_request', entityId: id, next: { ...b, ...r }, req });
  ok(res, { status: b.status, ...r });
}));

staffFamily.get('/makeups', read, wrap(async (req, res) => {
  ok(res, await query(`SELECT mb.id, mb.status, mb.booked_via, mb.created_at, l.full_name AS learner, s.starts_at, s.title, b.name AS batch, ms.starts_at AS missed_at, mbat.name AS missed_batch
    FROM makeup_bookings mb JOIN learners l ON l.id = mb.learner_id JOIN class_sessions s ON s.id = mb.session_id JOIN batches b ON b.id = s.batch_id
      LEFT JOIN class_sessions ms ON ms.id = mb.missed_session_id LEFT JOIN batches mbat ON mbat.id = ms.batch_id
    WHERE mb.org_id = $1 AND (mb.status = 'booked' OR s.starts_at > DATE_SUB(NOW(3), INTERVAL 14 DAY)) ORDER BY mb.status = 'booked' DESC, s.starts_at LIMIT 200`, [orgIdOf(req)]));
}));
staffFamily.put('/makeups/:id', manage, wrap(async (req, res) => {
  const st = parse(z.object({ status: z.enum(['attended', 'missed', 'cancelled']) }), req.body).status; const orgId = orgIdOf(req);
  const m = await queryOne(`SELECT mb.*, s.batch_id FROM makeup_bookings mb JOIN class_sessions s ON s.id = mb.session_id WHERE mb.id = $1 AND mb.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!m) throw notFound('Make-up');
  await tx(async (db) => {
    await exec(`UPDATE makeup_bookings SET status = $2 WHERE id = $1`, [m.id, st], db);
    // attending a make-up counts as making up the missed class
    if (st === 'attended' && m.missed_session_id) await exec(`UPDATE attendance SET note = LEFT(CONCAT(COALESCE(note, ''), IF(note IS NULL OR note = '', '', ' · '), 'Made up'), 255) WHERE session_id = $1 AND learner_id = $2`, [m.missed_session_id, m.learner_id], db);
  });
  await audit({ orgId, actor: req.user, action: `makeup.${st}`, entityType: 'makeup_booking', entityId: m.id, next: { status: st }, req });
  ok(res, { status: st });
}));

/** The family page link for one parent (to copy into WhatsApp). */
staffFamily.get('/parents/:id/home-link', requireAnyPerm('parent:read', 'crm:read'), wrap(async (req, res) => {
  const p = await queryOne(`SELECT id, full_name, mobile FROM parents WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!p) throw notFound('Parent');
  const url = homeUrl(p.id);
  ok(res, { url, whatsapp: p.mobile ? `https://wa.me/${String(p.mobile).replace(/\D/g, '')}?text=${encodeURIComponent(`Hi ${first(p.full_name)}, here is your family page: classes, attendance, fees, report cards, leave and make-up classes. ${url}`)}` : null });
}));
staffFamily.get('/parents', requireAnyPerm('parent:read', 'crm:read'), wrap(async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 60);
  if (q.length < 2) return ok(res, []);
  ok(res, await query(`SELECT pa.id, pa.full_name, pa.mobile, (SELECT GROUP_CONCAT(l.full_name SEPARATOR ', ') FROM learner_parents lp JOIN learners l ON l.id = lp.learner_id AND l.deleted_at IS NULL WHERE lp.parent_id = pa.id) AS children
    FROM parents pa WHERE pa.org_id = $1 AND pa.deleted_at IS NULL AND (pa.full_name LIKE $2 OR pa.mobile LIKE $2 OR EXISTS (SELECT 1 FROM learner_parents lp2 JOIN learners l2 ON l2.id = lp2.learner_id WHERE lp2.parent_id = pa.id AND l2.full_name LIKE $2))
    ORDER BY pa.full_name LIMIT 20`, [orgIdOf(req), `%${q}%`]));
}));

/** Showcase: published projects, whether the family agreed, and which are featured. */
staffFamily.get('/showcase', requirePerm('portfolio:review'), wrap(async (req, res) => {
  ok(res, await query(`SELECT p.id, p.title, p.video_url, p.featured_at IS NOT NULL AS featured, p.created_at, l.full_name AS learner, l.showcase_consent AS consent,
      (SELECT f.id FROM files f WHERE f.owner_type = 'portfolio' AND f.owner_id = p.id AND f.deleted_at IS NULL AND f.mime_type LIKE 'image/%' ORDER BY f.created_at LIMIT 1) AS photo_id
    FROM portfolio_items p JOIN learners l ON l.id = p.learner_id AND l.deleted_at IS NULL WHERE p.org_id = $1 AND p.status = 'published' AND p.deleted_at IS NULL ORDER BY p.featured_at IS NULL, p.created_at DESC LIMIT 200`, [orgIdOf(req)])
    .then((rows) => rows.map((r) => ({ ...r, featured: !!Number(r.featured), consent: !!Number(r.consent) }))));
}));
staffFamily.put('/showcase/:id', requirePerm('portfolio:review'), wrap(async (req, res) => {
  const featured = parse(z.object({ featured: z.boolean() }), req.body).featured; const orgId = orgIdOf(req);
  const p = await queryOne(`SELECT p.id, l.showcase_consent FROM portfolio_items p JOIN learners l ON l.id = p.learner_id WHERE p.id = $1 AND p.org_id = $2 AND p.status = 'published' AND p.deleted_at IS NULL`, [parse(uuid, req.params.id), orgId]);
  if (!p) throw notFound('Project');
  if (featured && !p.showcase_consent) throw conflict('The family has not agreed to the showcase yet. They can agree on their family page.', 'NO_CONSENT');
  await exec(`UPDATE portfolio_items SET featured_at = IF($2, COALESCE(featured_at, NOW(3)), NULL) WHERE id = $1`, [p.id, featured]);
  await audit({ orgId, actor: req.user, action: featured ? 'showcase.featured' : 'showcase.unfeatured', entityType: 'portfolio_item', entityId: p.id, req });
  ok(res, { featured });
}));

// ------------------------------------------------------------------ reminders: the monthly report card on WhatsApp
type RuleLike = { org_id: string; kind: string; offset_value: number };
export async function familyCandidates(rule: RuleLike, tz: string, base: Record<string, string>, db?: Db) {
  const t = todayIn(tz); const day = Number(t.slice(8, 10));
  if (day < Math.max(1, Math.min(28, Number(rule.offset_value) || 1))) return [];                   // from this day of the month
  const month = prevMonth(t.slice(0, 7));
  const kids = await query(`SELECT DISTINCT l.id FROM learners l JOIN learner_batch_memberships m ON m.learner_id = l.id AND m.status = 'active' WHERE l.org_id = $1 AND l.deleted_at IS NULL AND l.status = 'active' LIMIT 5000`, [rule.org_id], db);
  const out: { key: string; learner_id: string; ctx: Record<string, string> }[] = [];
  for (const k of kids) {
    const r = await buildReport(rule.org_id, k.id, month, tz, db); if (!r?.has_data) continue;
    const parent = await queryOne(`SELECT pa.id FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $1 ORDER BY lp.is_primary DESC LIMIT 1`, [k.id], db);
    out.push({ key: `monthly_report:${k.id}:${month}`, learner_id: k.id, ctx: { ...base, batch_name: r.attendance.batches[0]?.batch_name ?? '', month_name: monthName(month), report_link: reportUrl(k.id, month),
      attendance_pct: r.attendance.overall_pct === null ? '—' : `${r.attendance.overall_pct}%`, home_link: parent ? homeUrl(parent.id) : '' } });
  }
  return out;
}

/** For the WhatsApp "home" bot action: the family page link for a registered number. */
export async function homeMessage(orgId: string, phone: string) {
  const p = await queryOne(`SELECT pa.id, pa.full_name FROM parents pa WHERE pa.org_id = $1 AND pa.mobile = $2 AND pa.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM learner_parents lp JOIN learners l ON l.id = lp.learner_id AND l.deleted_at IS NULL WHERE lp.parent_id = pa.id) LIMIT 1`, [orgId, phone])
    // the learner's own number counts too: the page of that learner's main parent
    ?? await queryOne(`SELECT pa.id, pa.full_name FROM learners l JOIN learner_parents lp ON lp.learner_id = l.id JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL
      WHERE l.org_id = $1 AND l.mobile = $2 AND l.deleted_at IS NULL ORDER BY lp.is_primary DESC, pa.id LIMIT 1`, [orgId, phone]);
  if (!p) return null;
  return `🏠 Hi ${first(p.full_name)}! Your family page has classes, attendance, fees, report cards, leave and make-up classes:\n\n${homeUrl(p.id)}\n\nThe link is just for you and works for 45 days. Message "home" any time for a fresh one.`;
}
