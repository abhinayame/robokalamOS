import { Router } from 'express';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { brandFor } from '../certificates/routes.js';
import { drawCertificate } from '../certificates/render.js';
import { fillBody, fmtDate, newCode } from '../certificates/service.js';

/**
 * Phase 54, around school workshops:
 *  3. The class list (pasted from a spreadsheet), a real certificate for every student with a QR code anyone can check on the
 *     verify page, and one PDF with a page per student to print.
 *  4. The certificate's verify page has a WhatsApp button for the parent. When the parent writes, the certificate code in their
 *     message makes them an enquiry (source "School workshop", the school as campaign) and the staff-written offer is sent back.
 *  6. Kits sent to a workshop come out of stock and go back in afterwards; damaged and lost ones are recorded.
 *  7. A trainer cannot be booked on a day they are away or already at another workshop (unless the person confirms); trainers
 *     see their own workshops and file the report from their phone.
 * Mounted at /api/workshops before the main workshops router (fixed paths such as /mine come first).
 */
export const workshopExtras = Router();
workshopExtras.use(requireOrg);
const read = requirePerm('crm:read'); const manage = requirePerm('crm:manage');
const isoDay = (d: any) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
async function ownWs(orgId: string, id: string) {
  const w = await queryOne(`SELECT w.*, u.full_name AS trainer_name FROM school_workshops w LEFT JOIN users u ON u.id = w.trainer_id WHERE w.id = $1 AND w.org_id = $2`, [id, orgId]);
  if (!w) throw notFound('Workshop'); return w;
}

// ------------------------------------------------------------------ settings: certificate design and the parents' offer
workshopExtras.get('/extras/settings', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await queryOne(`SELECT cert_design_id, parent_offer FROM workshop_settings WHERE org_id = $1`, [orgId]);
  ok(res, { cert_design_id: s?.cert_design_id ?? null, parent_offer: s?.parent_offer ?? '', designs: await query(`SELECT id, name, title_text FROM certificate_designs WHERE org_id = $1 AND status = 'active' ORDER BY name`, [orgId]) });
}));
workshopExtras.put('/extras/settings', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ cert_design_id: uuid.nullable(), parent_offer: z.string().trim().max(1000).nullable() }), req.body);
  if (b.cert_design_id && !(await queryOne(`SELECT 1 AS x FROM certificate_designs WHERE id = $1 AND org_id = $2 AND status = 'active'`, [b.cert_design_id, orgId]))) throw notFound('Design');
  await exec(`INSERT INTO workshop_settings (org_id, days, per_day, lead_days, horizon_days, cert_design_id, parent_offer, updated_by) VALUES ($1,'1,2,3,4,5,6',1,3,45,$2,$3,$4)
      ON DUPLICATE KEY UPDATE cert_design_id = VALUES(cert_design_id), parent_offer = VALUES(parent_offer), updated_by = VALUES(updated_by)`, [orgId, b.cert_design_id, b.parent_offer || null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'workshop.extras_saved', entityType: 'workshop_settings', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ 7. trainers: the team, days away, clashes, their own workshops
/** People who can run a workshop: active users with the teacher role. */
workshopExtras.get('/extras/trainers', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, {
    trainers: await query(`SELECT u.id, u.full_name FROM users u WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code = 'teacher') ORDER BY u.full_name`, [orgId]),
    away: await query(`SELECT t.id, t.user_id, u.full_name, t.from_date, t.to_date, t.reason FROM trainer_unavailable t JOIN users u ON u.id = t.user_id WHERE t.org_id = $1 AND t.to_date >= CURDATE() ORDER BY t.from_date`, [orgId]),
  });
}));
workshopExtras.post('/extras/away', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const b = parse(z.object({ user_id: uuid, from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().trim().max(200).nullish() })
    .refine((x) => x.to_date >= x.from_date, { message: 'The last day must be on or after the first.', path: ['to_date'] }), req.body);
  if (!(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2`, [b.user_id, orgId]))) throw notFound('Trainer');
  const id = newId();
  await exec(`INSERT INTO trainer_unavailable (id, org_id, user_id, from_date, to_date, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, b.user_id, b.from_date, b.to_date, b.reason ?? null, req.user!.id]);
  const clash = await query(`SELECT id, school_name, workshop_date FROM school_workshops WHERE org_id = $1 AND trainer_id = $2 AND status IN ('requested','confirmed') AND workshop_date BETWEEN $3 AND $4`, [orgId, b.user_id, b.from_date, b.to_date]);
  await audit({ orgId, actor: req.user, action: 'workshop.trainer_away', entityType: 'user', entityId: b.user_id, next: b, req });
  ok(res, { id, booked_on_those_days: clash.map((c: any) => ({ ...c, workshop_date: isoDay(c.workshop_date) })) }, undefined, 201);
}));
workshopExtras.delete('/extras/away/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM trainer_unavailable WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!Number(r?.affectedRows)) throw notFound('Entry'); ok(res, { deleted: true });
}));
/** Why this trainer cannot (or should not) be on this date. Used by the workshop form before saving. */
export async function trainerCheck(orgId: string, trainerId: string, date: string, exceptWorkshop: string | null) {
  const away = await queryOne(`SELECT reason FROM trainer_unavailable WHERE org_id = $1 AND user_id = $2 AND $3 BETWEEN from_date AND to_date LIMIT 1`, [orgId, trainerId, date]);
  const other = await query(`SELECT school_name FROM school_workshops WHERE org_id = $1 AND trainer_id = $2 AND workshop_date = $3 AND status IN ('requested','confirmed','done') AND id <> $4`, [orgId, trainerId, date, exceptWorkshop ?? '']);
  const classes = Number((await queryOne(`SELECT COUNT(DISTINCT s.id) AS n FROM class_sessions s JOIN teacher_batch_memberships t ON t.batch_id = s.batch_id AND t.teacher_user_id = $2 AND t.removed_at IS NULL
      WHERE s.org_id = $1 AND DATE(CONVERT_TZ(s.starts_at, '+00:00', '+05:30')) = $3 AND s.status <> 'cancelled'`, [orgId, trainerId, date]))?.n ?? 0);
  const blocks = [away ? `away${away.reason ? ` (${away.reason})` : ''}` : null, ...other.map((o: any) => `already at ${o.school_name}`)].filter(Boolean) as string[];
  return { blocks, warning: classes ? `has ${classes} class${classes === 1 ? '' : 'es'} that day` : null };
}
workshopExtras.get('/extras/trainer-check', read, wrap(async (req, res) => {
  const q = parse(z.object({ trainer_id: uuid, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), workshop_id: uuid.optional() }), req.query);
  ok(res, await trainerCheck(orgIdOf(req), q.trainer_id, q.date, q.workshop_id ?? null));
}));
/** A trainer's own workshops (no fees or school payment shown). */
workshopExtras.get('/mine', requireAnyPerm('crm:read', 'attendance:manage', 'classroom:read'), wrap(async (req, res) => {
  const rows = await query(`SELECT w.id, w.school_name, w.contact_name, w.classes, w.students_est, w.workshop_date, w.status, w.notes, w.students_attended, w.report_note, w.report_sent_at,
      (SELECT COUNT(*) FROM workshop_students s WHERE s.workshop_id = w.id) AS students_listed
    FROM school_workshops w WHERE w.org_id = $1 AND w.trainer_id = $2 AND w.status IN ('requested','confirmed','done') AND (w.workshop_date IS NULL OR w.workshop_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY))
    ORDER BY w.status = 'done', w.workshop_date LIMIT 100`, [orgIdOf(req), req.user!.id]);
  ok(res, rows.map((r: any) => ({ ...r, workshop_date: r.workshop_date ? isoDay(r.workshop_date) : null, students_listed: Number(r.students_listed) })));
}));
/** The trainer files the report from their phone; the office sends it to the school from the workshop page. */
workshopExtras.post('/:id/trainer-report', requireAnyPerm('crm:read', 'attendance:manage', 'classroom:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const w = await ownWs(orgId, parse(uuid, req.params.id));
  if (w.trainer_id !== req.user!.id && !req.user!.permissions.has('crm:manage')) throw notFound('Workshop');
  if (w.status === 'cancelled') throw conflict('This workshop is cancelled.', 'CANCELLED');
  const b = parse(z.object({ students_attended: z.number().int().min(0).max(10_000), note: z.string().trim().max(1000).nullish() }), req.body);
  await exec(`UPDATE school_workshops SET students_attended = $3, report_note = $4, status = 'done' WHERE id = $1 AND org_id = $2`, [w.id, orgId, b.students_attended, b.note ?? null]);
  if (w.created_by && w.created_by !== req.user!.id) await tx((db) => notifyUsers(db, { orgId, userIds: [w.created_by], kind: 'workshop.trainer_report', title: `📝 ${req.user!.fullName} filed the report for ${w.school_name}`, body: `${b.students_attended} students. Send it to the school from the workshop page.`, link: `/workshops?w=${w.id}` }));
  await audit({ orgId, actor: req.user, action: 'workshop.trainer_report', entityType: 'school_workshop', entityId: w.id, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ 3. students and certificates
workshopExtras.get('/:id/students', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const w = await ownWs(orgId, parse(uuid, req.params.id));
  const rows = await query(`SELECT s.id, s.full_name, s.class_name, s.certificate_id, c.code, c.revoked_at FROM workshop_students s LEFT JOIN certificates c ON c.id = s.certificate_id WHERE s.workshop_id = $1 AND s.org_id = $2 ORDER BY s.class_name, s.full_name`, [w.id, orgId]);
  const chats = Number((await queryOne(`SELECT COUNT(*) AS n FROM workshop_parent_chats WHERE workshop_id = $1`, [w.id]))?.n ?? 0);
  const leads = Number((await queryOne(`SELECT COUNT(DISTINCT lead_learner_id) AS n FROM workshop_parent_chats WHERE workshop_id = $1 AND lead_learner_id IS NOT NULL`, [w.id]))?.n ?? 0);
  ok(res, { students: rows, certificates: rows.filter((r: any) => r.certificate_id && !r.revoked_at).length, parent_chats: chats, leads });
}));
/** Paste the class list: one student per line, "Name" or "Name, Class" (or tab-separated, straight from a spreadsheet). */
workshopExtras.post('/:id/students', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const w = await ownWs(orgId, parse(uuid, req.params.id));
  const b = parse(z.object({ text: z.string().max(200_000), class_name: z.string().trim().max(40).nullish() }), req.body);
  const lines = b.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 2000) throw badRequest('Up to 2000 students at a time.');
  let added = 0; let skipped = 0; const bad: string[] = [];
  for (const line of lines) {
    const [rawName, rawClass] = line.split(/\t|,|;/).map((x) => x.trim());
    const name = (rawName ?? '').replace(/^\d+[.)]\s*/, '').replace(/\s+/g, ' ');
    if (!/^[\p{L}][\p{L}\p{M} .'-]{1,118}$/u.test(name) || /^(name|student|student name)$/i.test(name)) { bad.push(line.slice(0, 60)); continue; }
    const cls = (rawClass || b.class_name || '').slice(0, 40) || null;
    const r: any = await exec(`INSERT IGNORE INTO workshop_students (id, org_id, workshop_id, full_name, class_name) VALUES ($1,$2,$3,$4,$5)`, [newId(), orgId, w.id, name, cls]);
    if (Number(r?.affectedRows)) added++; else skipped++;
  }
  await audit({ orgId, actor: req.user, action: 'workshop.students_added', entityType: 'school_workshop', entityId: w.id, next: { added, skipped }, req });
  ok(res, { added, already_listed: skipped, not_understood: bad.slice(0, 20) }, undefined, 201);
}));
workshopExtras.delete('/:id/students/:sid', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await queryOne(`SELECT certificate_id FROM workshop_students WHERE id = $1 AND workshop_id = $2 AND org_id = $3`, [parse(uuid, req.params.sid), parse(uuid, req.params.id), orgId]);
  if (!s) throw notFound('Student');
  if (s.certificate_id) throw conflict('This student already has a certificate. Revoke it from the list first if it was a mistake.', 'HAS_CERTIFICATE');
  await exec(`DELETE FROM workshop_students WHERE id = $1`, [req.params.sid]); ok(res, { deleted: true });
}));
workshopExtras.post('/:id/students/:sid/revoke', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ reason: z.string().trim().min(3, 'Give a reason.').max(200) }), req.body);
  const s = await queryOne(`SELECT id, certificate_id FROM workshop_students WHERE id = $1 AND workshop_id = $2 AND org_id = $3`, [parse(uuid, req.params.sid), parse(uuid, req.params.id), orgId]);
  if (!s?.certificate_id) throw notFound('Certificate');
  await exec(`UPDATE certificates SET revoked_at = NOW(3), revoked_by = $2, revoke_reason = $3 WHERE id = $1 AND revoked_at IS NULL`, [s.certificate_id, req.user!.id, b.reason]);
  await exec(`UPDATE workshop_students SET certificate_id = NULL WHERE id = $1`, [s.id]);
  await audit({ orgId, actor: req.user, action: 'workshop.certificate_revoked', entityType: 'certificate', entityId: s.certificate_id, next: b, req });
  ok(res, { revoked: true });
}));
/** Give every listed student without one a certificate (frozen wording, unique code). Safe to repeat. */
workshopExtras.post('/:id/certificates', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const w = await ownWs(orgId, parse(uuid, req.params.id));
  const b = parse(z.object({ design_id: uuid.nullish(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), course_name: z.string().trim().max(120).nullish() }), req.body);
  if (w.status === 'cancelled') throw conflict('This workshop is cancelled.', 'CANCELLED');
  const designId = b.design_id ?? (await queryOne(`SELECT cert_design_id FROM workshop_settings WHERE org_id = $1`, [orgId]))?.cert_design_id;
  if (!designId) throw badRequest('Choose a certificate design (Settings → Certificates), or set the default for workshops.');
  const design = await queryOne(`SELECT * FROM certificate_designs WHERE id = $1 AND org_id = $2 AND status = 'active'`, [designId, orgId]); if (!design) throw notFound('Design');
  const students = await query(`SELECT id, full_name, class_name FROM workshop_students WHERE workshop_id = $1 AND certificate_id IS NULL ORDER BY class_name, full_name`, [w.id]);
  if (!students.length) throw conflict('Everyone listed already has a certificate. Add the class list first if it is empty.', 'NOTHING_TO_ISSUE');
  const org = await queryOne(`SELECT name FROM organizations WHERE id = $1`, [orgId]);
  const date = b.date ?? (w.workshop_date ? isoDay(w.workshop_date) : new Date().toISOString().slice(0, 10));
  const course = b.course_name || `Robotics workshop at ${w.school_name}`;
  let issued = 0;
  await tx(async (db) => {
    for (const s of students) {
      const id = newId();
      const body = fillBody(design.body_text, { name: s.full_name, course_name: course, batch_name: s.class_name ?? '', date: fmtDate(date), org_name: org?.name ?? '' });
      for (let attempt = 0; ; attempt++) {
        try {
          await exec(`INSERT INTO certificates (id, org_id, learner_id, batch_id, design_id, code, title, recipient_name, body, course_name, batch_name, signatory_name, signatory_title, issued_on, issued_by, template, accent, workshop_id, workshop_student_id)
            VALUES ($1,$2,NULL,NULL,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
            [id, orgId, design.id, newCode(), design.title_text, s.full_name, body, course, s.class_name ?? w.school_name, design.signatory_name, design.signatory_title, date, req.user!.id, design.template ?? 'classic', design.accent ?? null, w.id, s.id], db);
          break;
        } catch (e: any) { if (e?.errno === 1062 && String(e.message).includes('uq_cert_code') && attempt < 5) continue; throw e; }
      }
      await exec(`UPDATE workshop_students SET certificate_id = $2 WHERE id = $1`, [s.id, id], db); issued++;
    }
    await exec(`UPDATE school_workshops SET certificates_issued = (SELECT COUNT(*) FROM workshop_students WHERE workshop_id = $1 AND certificate_id IS NOT NULL) WHERE id = $1`, [w.id], db);
  });
  await audit({ orgId, actor: req.user, action: 'workshop.certificates_issued', entityType: 'school_workshop', entityId: w.id, next: { issued, design: design.name }, req });
  ok(res, { issued });
}));
/** All the workshop's certificates in one PDF, a page per student, ready to print. */
workshopExtras.get('/:id/certificates.pdf', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const w = await ownWs(orgId, parse(uuid, req.params.id));
  const certs = await query(`SELECT c.*, d.show_logo FROM certificates c JOIN workshop_students s ON s.certificate_id = c.id JOIN certificate_designs d ON d.id = c.design_id WHERE c.workshop_id = $1 AND c.org_id = $2 AND c.revoked_at IS NULL ORDER BY s.class_name, s.full_name`, [w.id, orgId]);
  if (!certs.length) throw notFound('Certificates');
  const brand = await brandFor(orgId, !!certs[0].show_logo);
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', autoFirstPage: false, margins: { top: 50, left: 50, right: 50, bottom: 0 }, info: { Title: `Certificates - ${w.school_name}`, Author: brand.name } });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="certificates-${String(w.school_name).replace(/[^\w-]+/g, '-').slice(0, 40)}.pdf"`); res.setHeader('Cache-Control', 'private, no-store');
  doc.pipe(res);
  for (const c of certs) {
    doc.addPage();
    const qr = await QRCode.toBuffer(`${appUrl()}/verify/${c.code}`, { margin: 1, width: 220 });
    drawCertificate(doc, { title: c.title, recipient_name: c.recipient_name, body: c.body, signatory_name: c.signatory_name, signatory_title: c.signatory_title, code: c.code, issued_on: isoDay(c.issued_on), template: c.template ?? 'classic', accent: c.accent ?? null } as any,
      brand, qr, fmtDate(isoDay(c.issued_on)));
  }
  doc.end();
  await audit({ orgId, actor: req.user, action: 'workshop.certificates_printed', entityType: 'school_workshop', entityId: w.id, next: { pages: certs.length }, req });
}));

// ------------------------------------------------------------------ 6. kits sent to the workshop
workshopExtras.get('/:id/kits', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const w = await ownWs(orgId, parse(uuid, req.params.id));
  const moves = await query(`SELECT m.item_id, i.name, i.sku, m.kind, SUM(m.qty_change) AS qty FROM inventory_moves m JOIN inventory_items i ON i.id = m.item_id WHERE m.org_id = $1 AND m.workshop_id = $2 GROUP BY m.item_id, i.name, i.sku, m.kind`, [orgId, w.id]);
  const by = new Map<string, any>();
  for (const m of moves) {
    const r = by.get(m.item_id) ?? { item_id: m.item_id, name: m.name, sku: m.sku, sent: 0, returned: 0, damaged: 0, lost: 0 };
    const q = Math.abs(Number(m.qty));
    if (m.kind === 'to_workshop') r.sent += q; else if (m.kind === 'from_workshop') r.returned += q; else if (m.kind === 'damaged') r.damaged += q; else if (m.kind === 'lost') r.lost += q;
    by.set(m.item_id, r);
  }
  const items = [...by.values()].map((r) => ({ ...r, still_out: r.sent - r.returned - r.damaged - r.lost }));
  ok(res, { items, places: [{ id: '', name: 'Main store' }, ...(await query(`SELECT id, name FROM branches WHERE org_id = $1 AND deleted_at IS NULL ORDER BY name`, [orgId]))],
    stock: await query(`SELECT i.id, i.name, i.sku, i.category, COALESCE((SELECT SUM(qty) FROM inventory_stock s WHERE s.item_id = i.id), 0) AS total FROM inventory_items i WHERE i.org_id = $1 AND i.active = TRUE ORDER BY i.category, i.name`, [orgId]),
    // how many of each item each place holds, so the screen sends kits from a place that has them
    at: await query(`SELECT s.item_id, COALESCE(s.branch_id, '') AS branch_id, s.qty FROM inventory_stock s JOIN inventory_items i ON i.id = s.item_id WHERE i.org_id = $1 AND s.qty <> 0`, [orgId]) });
}));
/** Send kits out (from a store), bring them back, or record damaged / lost ones. Damaged and lost kits do not come back into stock. */
workshopExtras.post('/:id/kits', requirePerm('inventory:manage'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const w = await ownWs(orgId, parse(uuid, req.params.id));
  const b = parse(z.object({ kind: z.enum(['to_workshop', 'from_workshop', 'damaged', 'lost']), item_id: uuid, branch_id: z.string().uuid().or(z.literal('')).default(''), qty: z.number().int().min(1).max(10_000), note: z.string().trim().max(300).nullish() }), req.body);
  const { move } = await import('./inventory.js');
  const left = await tx(async (db) => {
    const item = await queryOne(`SELECT id, name FROM inventory_items WHERE id = $1 AND org_id = $2`, [b.item_id, orgId], db); if (!item) throw notFound('Item');
    if (b.branch_id && !(await queryOne(`SELECT 1 AS x FROM branches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.branch_id, orgId], db))) throw notFound('Branch');
    if (b.kind !== 'to_workshop') {
      const o = await queryOne(`SELECT COALESCE(SUM(CASE WHEN kind = 'to_workshop' THEN -qty_change ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN kind IN ('from_workshop','damaged','lost') THEN ABS(qty_change) ELSE 0 END), 0) AS out_now
        FROM inventory_moves WHERE workshop_id = $1 AND item_id = $2 FOR UPDATE`, [w.id, b.item_id], db);
      if (b.qty > Number(o?.out_now ?? 0)) throw conflict(`Only ${Number(o?.out_now ?? 0)} of these are out at this workshop.`, 'NOT_OUT');
    }
    const note = `${w.school_name}${b.note ? `: ${b.note}` : ''}`.slice(0, 300);
    if (b.kind === 'to_workshop') return move(db, { orgId, itemId: b.item_id, branchId: b.branch_id, kind: 'to_workshop', qty: -b.qty, note, userId: req.user!.id, workshopId: w.id });
    if (b.kind === 'from_workshop') return move(db, { orgId, itemId: b.item_id, branchId: b.branch_id, kind: 'from_workshop', qty: b.qty, note, userId: req.user!.id, workshopId: w.id });
    // damaged / lost: recorded against the workshop, no change to stock (it already left with the kit-out)
    await exec(`INSERT INTO inventory_moves (id, org_id, item_id, branch_id, kind, qty_change, note, created_by, workshop_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [newId(), orgId, b.item_id, b.branch_id, b.kind, -b.qty, note, req.user!.id, w.id], db);
    return null;
  });
  await audit({ orgId, actor: req.user, action: `workshop.kits_${b.kind}`, entityType: 'school_workshop', entityId: w.id, next: { item: b.item_id, qty: b.qty }, req });
  ok(res, { stock_left_there: left }, undefined, 201);
}));

/** Once a day: people who manage stock hear about items at or below their reorder level (again only after it was restocked). */
export async function lowStockOnce() {
  const rows = await query(`SELECT * FROM (SELECT i.id, i.org_id, i.name, i.reorder_level, i.low_notified_at, COALESCE((SELECT SUM(qty) FROM inventory_stock s WHERE s.item_id = i.id), 0) AS total
    FROM inventory_items i WHERE i.active = TRUE AND i.reorder_level > 0) x`);
  const low = rows.filter((r: any) => Number(r.total) <= Number(r.reorder_level));
  const fresh = low.filter((r: any) => !r.low_notified_at);
  // restocked items can warn again later
  const okIds = rows.filter((r: any) => Number(r.total) > Number(r.reorder_level) && r.low_notified_at).map((r: any) => r.id);
  if (okIds.length) await exec(`UPDATE inventory_items SET low_notified_at = NULL WHERE id IN (${okIds.map((_, i) => `$${i + 1}`).join(',')})`, okIds);
  const byOrg = new Map<string, any[]>(); for (const r of fresh) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r]);
  for (const [orgId, items] of byOrg) {
    const who = (await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'inventory:manage' WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL`, [orgId])).map((r: any) => r.id);
    if (who.length) await tx((db) => notifyUsers(db, { orgId, userIds: who, kind: 'inventory.low', title: `📦 ${items.length} item${items.length === 1 ? '' : 's'} running low`, body: items.map((i: any) => `${i.name}: ${Number(i.total)} left (reorder at ${i.reorder_level})`).join('\n').slice(0, 1000), link: '/ops' }));
    await exec(`UPDATE inventory_items SET low_notified_at = NOW(3) WHERE id IN (${items.map((_, i) => `$${i + 1}`).join(',')})`, items.map((i: any) => i.id));
  }
  return fresh.length;
}

// ------------------------------------------------------------------ 4. parents who write from a certificate
const CERT_RE = /\(cert (RKC-[A-Z0-9]{4}-[A-Z0-9]{4})\)/i;
/** For the verify page: a "Message us on WhatsApp" button on workshop certificates, with the code in the first message. */
export async function verifyExtras(code: string) {
  const c = await queryOne(`SELECT c.org_id, c.workshop_id, c.revoked_at, o.support_phone FROM certificates c JOIN organizations o ON o.id = c.org_id WHERE c.code = $1`, [code]);
  if (!c?.workshop_id || c.revoked_at) return null;
  const { whatsappNumber } = await import('../../lib/waNumber.js');
  const num = String((await whatsappNumber(c.org_id, c.support_phone)) ?? '').replace(/\D/g, '');
  if (num.length < 10) return null;
  const digits = num.length === 10 ? `91${num}` : num;
  const text = `Hi! My child got a certificate at the robotics workshop. I'd like to know about your classes. (cert ${code})`;
  return { whatsapp_url: `https://wa.me/${digits}?text=${encodeURIComponent(text)}` };
}
/** Called for every incoming WhatsApp message: a certificate code makes the parent an enquiry and gets the offer the team wrote. */
export async function noteCertificateChat(orgId: string, phone: string, text: string, name: string | null) {
  const code = CERT_RE.exec(text)?.[1]?.toUpperCase(); if (!code) return false;
  const c = await queryOne(`SELECT c.id, c.workshop_id, c.workshop_student_id, c.recipient_name, c.revoked_at, w.school_name FROM certificates c JOIN school_workshops w ON w.id = c.workshop_id WHERE c.code = $1 AND c.org_id = $2`, [code, orgId]);
  if (!c?.workshop_student_id || c.revoked_at) return false;
  const r: any = await exec(`INSERT IGNORE INTO workshop_parent_chats (id, org_id, workshop_id, student_id, phone) VALUES ($1,$2,$3,$4,$5)`, [newId(), orgId, c.workshop_id, c.workshop_student_id, phone]);
  if (!Number(r?.affectedRows)) return false;           // the same parent again: already an enquiry
  const label = `Workshop: ${c.school_name}`.slice(0, 40);
  const ct = await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  let labels: string[] = []; try { labels = JSON.parse(ct?.labels || '[]'); } catch { labels = []; }
  if (!labels.includes(label) && labels.length < 8) await exec(`UPDATE wa_contacts SET labels = $3 WHERE org_id = $1 AND phone = $2`, [orgId, phone, JSON.stringify([...labels, label])]);
  // the enquiry, through the same path as the website form and the bots (deduplicated, assigned to a counsellor)
  try {
    const o = await queryOne(`SELECT id, name, brand_app_name FROM organizations WHERE id = $1`, [orgId]);
    const { publicEnquiry } = await import('../demo/funnel.js');
    await publicEnquiry(o as any, { child_name: String(c.recipient_name).slice(0, 80), parent_name: (name || 'Parent').replace(/[^\p{L} .'-]/gu, '').trim().slice(0, 80) || 'Parent', mobile: phone,
      message: `Wrote on WhatsApp from the workshop certificate ${code}`, source: 'School workshop', campaign: String(c.school_name).replace(/[^\w .:/@-]/g, '').slice(0, 80) || null } as any);
    const lead = await queryOne(`SELECT cl.learner_id FROM crm_leads cl JOIN learner_parents lp ON lp.learner_id = cl.learner_id JOIN parents pa ON pa.id = lp.parent_id WHERE cl.org_id = $1 AND pa.mobile IN ($2, $3) ORDER BY cl.enquiry_at DESC LIMIT 1`, [orgId, phone, phone.replace(/^\+91/, '')]);
    if (lead) await exec(`UPDATE workshop_parent_chats SET lead_learner_id = $3 WHERE student_id = $1 AND phone = $2`, [c.workshop_student_id, phone, lead.learner_id]);
  } catch (e: any) { if (e?.code !== 'RATE_LIMITED') logger.warn({ err: e }, 'workshop parent enquiry not saved'); }
  // the offer, exactly as the team wrote it (never made up); the parent just wrote, so the 24-hour window is open
  const offer = (await queryOne(`SELECT parent_offer FROM workshop_settings WHERE org_id = $1`, [orgId]))?.parent_offer;
  if (offer) {
    const { send } = await import('../bots/runtime.js');
    const s = await send(phone, { type: 'text', text: String(offer).replace(/\{child\}/g, String(c.recipient_name).split(' ')[0] ?? '').replace(/\{school\}/g, c.school_name) } as any, { orgId, userId: null }).catch(() => null);
    if (s?.ok) await exec(`UPDATE workshop_parent_chats SET offer_sent = 1 WHERE student_id = $1 AND phone = $2`, [c.workshop_student_id, phone]);
  }
  return true;
}
