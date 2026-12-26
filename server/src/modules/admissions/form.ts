import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { asLang, tr, type Lang } from '../../lib/familyLang.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { withLang } from '../../lib/pdflang.js';
import { normalizeMobile } from '../../lib/phone.js';
import { sha256 } from '../../lib/security.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { ensureLead } from '../crm/service.js';
import { admissionLink } from '../demo/growtokens.js';
import { bytesOf } from '../files/store.js';

/**
 * Phase 48: the online admission form. A parent fills it in on their phone, reads the school's terms and accepts them by
 * ticking the box and typing their name. We keep what they typed, the server time it arrived, their IP and browser, and the
 * exact version of the terms (its full text is kept and never edited: a change is a new version, with a SHA-256 fingerprint).
 * The parent gets a PDF copy with all of it, which is the record to point to if fees or a refund are ever disputed.
 * The child and parent are found or created the same way as an enquiry (no duplicates by mobile), and a CRM lead is opened.
 */
export const copyUrl = (formId: string) => `${appUrl()}/api/public/admission-copy/${admissionLink.token(formId)}`;
const dateRe = /^\d{4}-\d{2}-\d{2}$/;

async function currentTerms(orgId: string) {
  return queryOne(`SELECT id, version, body, body_sha256, created_at FROM admission_terms WHERE org_id = $1 ORDER BY version DESC LIMIT 1`, [orgId]);
}
async function openOrg(slug: string) {
  const o = await queryOne(`SELECT id, slug, COALESCE(brand_app_name, name) AS name, brand_logo_file_id, brand_color, timezone, admission_form_enabled FROM organizations WHERE slug = $1 AND status = 'active' AND deleted_at IS NULL`, [slug]);
  if (!o || !o.admission_form_enabled) throw notFound('Admission form');
  return o;
}

// ------------------------------------------------------------------ public (mounted at /api/public)
export const publicAdmission = Router();

publicAdmission.get('/admission/:slug', limit('admission form', 60), wrap(async (req, res) => {
  const o = await openOrg(String(req.params.slug));
  const t = await currentTerms(o.id); if (!t) throw notFound('Admission form');
  const courses = await query(`SELECT id, name FROM courses WHERE org_id = $1 AND deleted_at IS NULL AND status = 'active' ORDER BY name LIMIT 60`, [o.id]);
  res.set('Cache-Control', 'no-store');
  ok(res, { org: { name: o.name, slug: o.slug, logo_url: o.brand_logo_file_id ? `/api/public/orgs/${o.slug}/logo` : null, color: o.brand_color ?? null }, terms: { version: Number(t.version), body: t.body }, courses });
}));

const formBody = z.object({
  child_name: z.string().trim().min(2, 'Enter the child\'s full name.').max(80), date_of_birth: z.string().regex(dateRe, 'Pick the date of birth.'),
  grade: z.number().int().min(0).max(12).nullish(), school: z.string().trim().max(120).nullish(),
  parent_name: z.string().trim().min(2, 'Enter the parent\'s full name.').max(80), mobile: z.string().trim().min(10, 'Enter a 10 digit mobile number.').max(20),
  email: z.string().trim().toLowerCase().email('Enter a valid e-mail.').max(160).nullish().or(z.literal('').transform(() => null)),
  address: z.string().trim().max(400).nullish(), course_id: uuid.nullish(), notes: z.string().trim().max(500).nullish(),
  terms_version: z.number().int().min(1), accept_terms: z.literal(true, { message: 'Tick the box to accept the terms.' }),
  photo_consent: z.enum(['yes', 'no']).nullish(),   // Phase 55: may the child appear in photos the centre shares
  signed_name: z.string().trim().min(2, 'Type your full name to sign.').max(120), lang: z.enum(['en', 'te', 'hi']).default('en'), website: z.string().max(200).optional(),
});

publicAdmission.post('/admission/:slug', limit('admission submit', 5), wrap(async (req, res) => {
  const o = await openOrg(String(req.params.slug));
  const b = parse(formBody, req.body);
  if (b.website) return void ok(res, { received: true }, undefined, 201);                           // honeypot
  const mobile = normalizeMobile(b.mobile); if (!mobile) throw badRequest('Enter a valid 10 digit mobile number.', [{ field: 'mobile', message: 'Invalid mobile number.' }]);
  const dob = new Date(`${b.date_of_birth}T00:00:00Z`); const age = (Date.now() - dob.getTime()) / (365.25 * 86_400_000);
  if (Number.isNaN(dob.getTime()) || age < 2 || age > 25) throw badRequest('Check the date of birth.', [{ field: 'date_of_birth', message: 'This does not look right.' }]);
  if (b.signed_name.toLowerCase().replace(/\s+/g, ' ') !== b.parent_name.toLowerCase().replace(/\s+/g, ' '))
    throw badRequest('Type your name exactly as in "Parent / guardian name" to sign.', [{ field: 'signed_name', message: 'Does not match the parent\'s name.' }]);
  const recent = await queryOne(`SELECT COUNT(*) AS n FROM admission_forms f JOIN parents pa ON pa.id = f.parent_id WHERE f.org_id = $1 AND pa.mobile = $2 AND f.created_at > DATE_SUB(NOW(3), INTERVAL 1 DAY)`, [o.id, mobile]);
  if (Number(recent?.n ?? 0) >= 5) throw conflict('We already have your forms. Our team will call you soon.', 'RATE_LIMITED');
  const { actingAdmin, asActor, findOrCreateChild } = await import('../demo/funnel.js');
  const admin = await actingAdmin(o.id); if (!admin) throw conflict('Admissions are not open right now. Please call us.', 'UNAVAILABLE');
  const ip = String(req.ip ?? '').slice(0, 64) || null; const ua = String(req.get('user-agent') ?? '').slice(0, 300) || null;
  const answers = { child_name: b.child_name, date_of_birth: b.date_of_birth, grade: b.grade ?? null, school: b.school || null, parent_name: b.parent_name, mobile, email: b.email ?? null, address: b.address || null, notes: b.notes || null, photo_consent: b.photo_consent ?? null };
  const out = await tx(async (db) => {
    const t = await queryOne(`SELECT id, version, body_sha256 FROM admission_terms WHERE org_id = $1 ORDER BY version DESC LIMIT 1 FOR UPDATE`, [o.id], db);
    if (!t) throw notFound('Admission form');
    if (Number(t.version) !== b.terms_version) throw new AppError(409, 'TERMS_CHANGED', 'The terms were updated while you were filling the form. Please read the new terms and accept them again.');
    const course = b.course_id ? await queryOne(`SELECT id, name FROM courses WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.course_id, o.id], db) : null;
    const learnerId = await findOrCreateChild(db, o.id, asActor(admin, o.id), { child_name: b.child_name, parent_name: b.parent_name, mobile, email: b.email ?? null });
    // fill in what we did not know yet (never overwrite what the school already has)
    await exec(`UPDATE learners SET date_of_birth = COALESCE(date_of_birth, $2), grade = COALESCE(grade, $3), grade_as_of = IF(grade IS NULL AND $3 IS NOT NULL, CURDATE(), grade_as_of),
        grade_source = IF(grade IS NULL AND $3 IS NOT NULL, 'family', grade_source) WHERE id = $1`, [learnerId, b.date_of_birth, b.grade ?? null], db);
    if (b.photo_consent) await exec(`UPDATE learners SET photo_consent = $2, photo_consent_at = NOW(3), photo_consent_source = 'admission', photo_consent_by = NULL WHERE id = $1`, [learnerId, b.photo_consent], db);
    const parent = (await queryOne(`SELECT pa.id FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $1 AND pa.mobile = $2 LIMIT 1`, [learnerId, mobile], db))
      ?? (await queryOne(`SELECT pa.id FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $1 ORDER BY lp.is_primary DESC LIMIT 1`, [learnerId], db));
    if (!parent) throw conflict('Something went wrong saving the parent. Please call us.', 'NO_PARENT');
    await exec(`UPDATE parents SET email = COALESCE(email, $2), lang = COALESCE(lang, $3) WHERE id = $1`, [parent.id, b.email ?? null, b.lang === 'en' ? null : b.lang], db);
    await ensureLead(db, { orgId: o.id, learnerId, actorId: admin.id, fields: { lead_status: 'new', lead_source: 'Admission form' } });
    const year = new Date().getUTCFullYear(); const id = newId(); let formNo = '';
    for (let i = 0; i < 5 && !formNo; i++) {
      const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM admission_forms WHERE org_id = $1 AND form_no LIKE $2`, [o.id, `ADM-${year}-%`], db))!.n) + 1 + i;
      const tryNo = `ADM-${year}-${String(n).padStart(4, '0')}`;
      try {
        await exec(`INSERT INTO admission_forms (id, org_id, form_no, learner_id, parent_id, answers, course_id, terms_id, terms_version, terms_sha256, signed_name, accepted_at, ip, user_agent, lang)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW(3),$12,$13,$14)`, [id, o.id, tryNo, learnerId, parent.id, JSON.stringify({ ...answers, course: course?.name ?? null }), course?.id ?? null, t.id, t.version, t.body_sha256, b.signed_name, ip, ua, b.lang], db);
        formNo = tryNo;
      } catch (e: any) { if (e?.errno !== 1062) throw e; }
    }
    if (!formNo) throw conflict('Please try again in a moment.', 'BUSY');
    await audit({ orgId: o.id, actor: null, action: 'admission_form.submitted', entityType: 'admission_form', entityId: id, next: { form_no: formNo, learner_id: learnerId, terms_version: Number(t.version), ip }, req } as any, db);
    const staff = await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'crm:manage'
        WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL LIMIT 20`, [o.id], db);
    if (staff.length) await notifyUsers(db, { orgId: o.id, userIds: staff.map((s) => s.id), kind: 'admission.form', title: `📝 Admission form: ${b.child_name}`, body: `${formNo} · ${b.parent_name} · ${mobile}`, link: '/family?tab=admissions', learnerId });
    return { id, formNo, learnerId, parentId: parent.id as string };
  });
  // the parent's copy: WhatsApp inside an open window, else e-mail; it is also offered for download on the thank-you screen
  const url = copyUrl(out.id); const L = asLang(b.lang);
  const { familyOf, reachFamily } = await import('../family/reach.js');
  const f = await familyOf(o.id, out.learnerId);
  let sent: string = 'none';
  if (f) {
    const head = tr(L, 'Thank you! We received the admission form for {child} (form {no}).', { child: f.first, no: out.formNo });
    sent = await reachFamily(o.id, { ...f, phone: mobile, email: b.email ?? f.email, lang: L }, { text: `${head}\n${tr(L, 'Your copy, with the terms you accepted: {url}', { url })}`, subject: tr(L, 'Admission form {no}', { no: out.formNo }),
      paragraphs: [head], button: { label: tr(L, 'Download your copy (PDF)'), url }, dedupeKey: `admission:${out.id}`, category: 'transactional' });
    if (sent !== 'none') await exec(`UPDATE admission_forms SET copy_sent = $2 WHERE id = $1`, [out.id, sent]).catch((e) => logger.warn({ err: e }, 'copy_sent not saved'));
  }
  ok(res, { form_no: out.formNo, pdf_url: url, copy_sent: sent }, undefined, 201);
}));

publicAdmission.get('/admission-copy/:token', limit('admission copy', 30), wrap(async (req, res) => {
  const id = admissionLink.parse(String(req.params.token)); if (!id) throw notFound('Form');
  await sendPdf(res, id, null);
}));

// ------------------------------------------------------------------ the PDF
export async function loadForm(id: string, orgId: string | null) {
  return queryOne(`SELECT f.*, t.body AS terms_body, o.timezone, COALESCE(o.brand_app_name, o.name) AS org_name, o.brand_color, o.brand_logo_file_id, l.learner_code
      FROM admission_forms f JOIN admission_terms t ON t.id = f.terms_id JOIN organizations o ON o.id = f.org_id JOIN learners l ON l.id = f.learner_id WHERE f.id = $1 ${orgId ? 'AND f.org_id = $2' : ''}`, orgId ? [id, orgId] : [id]);
}
async function sendPdf(res: any, id: string, orgId: string | null) {
  const f = await loadForm(id, orgId); if (!f) throw notFound('Form');
  const logo = f.brand_logo_file_id ? await bytesOf(await queryOne(`SELECT data, storage_key FROM files WHERE id = $1 AND org_id = $2 AND owner_type = 'branding' AND deleted_at IS NULL`, [f.brand_logo_file_id, f.org_id])) : null;
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Admission form ${f.form_no}`, Author: f.org_name } });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="admission-${f.form_no}.pdf"`); res.setHeader('Cache-Control', 'private, no-store');
  doc.pipe(res); drawForm(doc, f, logo); doc.end();
}

export function drawForm(doc: PDFKit.PDFDocument, f: any, logo: Buffer | null) {
  const lang: Lang = asLang(f.lang); withLang(doc, lang); const t = (s: string, v?: Record<string, string | number>) => tr(lang, s, v);
  const a = typeof f.answers === 'string' ? JSON.parse(f.answers) : f.answers;
  const color = /^#[0-9a-f]{6}$/i.test(f.brand_color ?? '') ? f.brand_color : '#12263f'; const W = doc.page.width - 96; const tz = f.timezone || 'Asia/Kolkata';
  if (logo) { try { doc.image(logo, 48, 40, { fit: [44, 44] }); } catch { /* skip an unreadable logo */ } }
  doc.fillColor(color).font('Helvetica-Bold').fontSize(18).text(f.org_name, logo ? 100 : 48, 44, { width: W - 60 });
  doc.fillColor('#555').font('Helvetica').fontSize(11).text(`${t('Admission form')} · ${f.form_no}`, logo ? 100 : 48, 68);
  doc.moveTo(48, 96).lineTo(48 + W, 96).lineWidth(2).strokeColor(color).stroke();
  let y = 108;
  const row = (k: string, v: unknown) => { if (v == null || v === '') return; doc.fillColor('#666').font('Helvetica').fontSize(9).text(k, 48, y, { width: 150 }); doc.fillColor('#111').font('Helvetica').fontSize(10.5).text(String(v), 200, y, { width: W - 152 }); y = Math.max(doc.y, y + 12) + 5; };
  const grade = a.grade == null ? null : Number(a.grade) === 0 ? 'KG' : `Grade ${a.grade}`;
  row(t('Child'), `${a.child_name}${f.learner_code ? `  (${f.learner_code})` : ''}`); row(t('Date of birth'), a.date_of_birth); row(t('Class / grade'), grade); row(t('School'), a.school);
  row(t('Parent / guardian'), a.parent_name); row(t('Mobile'), a.mobile); row(t('E-mail'), a.email); row(t('Address'), a.address); row(t('Course'), a.course); row(t('Notes'), a.notes);
  y += 8; doc.fillColor(color).font('Helvetica-Bold').fontSize(13).text(t('Terms accepted (version {v})', { v: f.terms_version }), 48, y); y = doc.y + 6;
  doc.fillColor('#222').font('Helvetica').fontSize(9.5).text(String(f.terms_body), 48, y, { width: W, lineGap: 1.5 }); y = doc.y + 14;
  if (y > doc.page.height - 170) { doc.addPage(); y = 48; }
  doc.roundedRect(48, y, W, 108, 6).fillColor('#f3f6fa').fill(); let yy = y + 10;
  const acc = (k: string, v: string) => { doc.fillColor('#666').font('Helvetica').fontSize(9).text(k, 60, yy, { width: 170 }); doc.fillColor('#111').font('Helvetica-Bold').fontSize(10).text(v, 236, yy, { width: W - 200 }); yy = Math.max(doc.y, yy + 12) + 4; };
  const at = new Date(String(f.accepted_at).replace(' ', 'T') + (String(f.accepted_at).endsWith('Z') ? '' : 'Z'));
  const local = new Intl.DateTimeFormat('en-IN', { timeZone: tz, dateStyle: 'medium', timeStyle: 'medium' }).format(at);
  acc(t('Signed by typing the name'), f.signed_name); acc(t('Accepted at'), `${local} (${tz}) · ${at.toISOString()}`); acc(t('From'), [f.ip, f.user_agent ? String(f.user_agent).slice(0, 90) : null].filter(Boolean).join(' · ') || '—');
  doc.fillColor('#666').font('Helvetica').fontSize(9).text(t('Fingerprint of the terms (SHA-256)'), 60, yy, { width: 170 }); doc.fillColor('#111').font('Courier').fontSize(8).text(f.terms_sha256, 236, yy, { width: W - 200 });
  doc.fillColor('#888').font('Helvetica').fontSize(8).text(t('This copy was made by the school\'s system when the form was submitted. The terms above are the exact words that were shown and accepted.'), 48, doc.page.height - 66, { width: W, align: 'center' });
}

// ------------------------------------------------------------------ staff (mounted at /api/admission-forms)
export const admissionFormsRouter = Router();
admissionFormsRouter.use(requireOrg, requireAnyPerm('crm:read', 'org:manage'));

admissionFormsRouter.get('/', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const st = parse(z.enum(['new', 'admitted', 'closed', 'all']).default('new'), req.query.status);
  const p = new Params();
  const rows = await query(`SELECT f.id, f.form_no, f.learner_id, f.answers, f.terms_version, f.signed_name, f.accepted_at, f.status, f.copy_sent, f.lang, f.created_at, u.full_name AS reviewed_by, f.reviewed_at
      FROM admission_forms f LEFT JOIN users u ON u.id = f.reviewed_by WHERE f.org_id = ${p.add(orgId)} ${st === 'all' ? '' : `AND f.status = ${p.add(st)}`} ORDER BY f.created_at DESC LIMIT 200`, p.values);
  const o = await queryOne(`SELECT slug, admission_form_enabled FROM organizations WHERE id = $1`, [orgId]);
  const t = await currentTerms(orgId);
  ok(res, { enabled: !!o?.admission_form_enabled, public_url: `${appUrl()}/admission/${o?.slug}`, terms: t ? { version: Number(t.version), body: t.body, created_at: t.created_at } : null,
    forms: rows.map((r) => ({ ...r, answers: typeof r.answers === 'string' ? JSON.parse(r.answers) : r.answers })) });
}));

admissionFormsRouter.get('/:id/pdf', wrap(async (req, res) => { await sendPdf(res, parse(uuid, req.params.id), orgIdOf(req)); }));

// before '/:id', which would take '/settings' as an id
admissionFormsRouter.put('/settings', requirePerm('org:manage'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ enabled: z.boolean() }), req.body);
  if (b.enabled && !(await currentTerms(orgId))) throw badRequest('Write the admission terms first, so parents have something to accept.');
  await exec(`UPDATE organizations SET admission_form_enabled = $2 WHERE id = $1`, [orgId, b.enabled]);
  await audit({ orgId, actor: req.user, action: 'admission_form.settings', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { enabled: b.enabled });
}));

admissionFormsRouter.put('/:id', requirePerm('crm:manage'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req); const b = parse(z.object({ status: z.enum(['new', 'admitted', 'closed']) }), req.body);
  const f = await queryOne(`SELECT status FROM admission_forms WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!f) throw notFound('Form');
  await exec(`UPDATE admission_forms SET status = $3, reviewed_by = $4, reviewed_at = NOW(3) WHERE id = $1 AND org_id = $2`, [id, orgId, b.status, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'admission_form.status', entityType: 'admission_form', entityId: id, previous: { status: f.status }, next: b, req });
  ok(res, { saved: true });
}));

/** A change of terms is always a new version; forms already signed keep pointing at the words they accepted. */
admissionFormsRouter.post('/terms', requirePerm('org:manage'), limit('admission terms', 20), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ body: z.string().trim().min(50, 'Write the terms in full (at least a few sentences).').max(60_000) }), req.body);
  const out = await tx(async (db) => {
    const last = await queryOne(`SELECT version, body_sha256 FROM admission_terms WHERE org_id = $1 ORDER BY version DESC LIMIT 1 FOR UPDATE`, [orgId], db);
    const hash = sha256(b.body);
    if (last?.body_sha256 === hash) return { version: Number(last.version), unchanged: true };
    const version = Number(last?.version ?? 0) + 1;
    await exec(`INSERT INTO admission_terms (id, org_id, version, body, body_sha256, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, version, b.body, hash, req.user!.id], db);
    await audit({ orgId, actor: req.user, action: 'admission_terms.new_version', entityType: 'organization', entityId: orgId, next: { version, sha256: hash }, req }, db);
    return { version, unchanged: false };
  });
  ok(res, out, undefined, out.unchanged ? 200 : 201);
}));

