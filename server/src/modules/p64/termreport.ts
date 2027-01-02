import { Router, type Request } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { Params, exec, query, queryOne } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { normalizeMobile } from '../../lib/phone.js';
import { learnerScope } from '../../lib/scope.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { limit } from '../../middleware/limits.js';
import { zonedToUtc } from '../attendance/time.js';
import { renewalUrl, termReportLink } from '../demo/growtokens.js';
import { queueMessage, validEmail } from '../email/outbox.js';
import { todayIn } from '../fees/money.js';
import { buildReport } from '../progress/report.js';
import { p64Settings, templateOf, waSend } from './shared.js';

/**
 * Phase 64 (7): the term report card. It builds on the monthly report card (same records: attendance, scores, assignments, badges,
 * teacher notes) over a range of months, adds the skills covered in class (class log topics), the projects handed in, the score trend
 * month by month and the trainer's term note, and ends with the renewal link. The PDF opens from a signed link; families get it on
 * WhatsApp (as a document inside the 24-hour window, else the chosen approved template with the link) or by e-mail.
 */
export const termReportRouter = Router();   // /api/term-reports
export const publicTermReport = Router();   // /api/public/term-report/:token
termReportRouter.use(requireOrg);
const view = requireAnyPerm('classroom:read', 'report:read');
const monthQ = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const months = (from: string, to: string) => { const out: string[] = []; let [y, m] = from.split('-').map(Number) as [number, number]; const [ty, tm] = to.split('-').map(Number) as [number, number]; while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } } return out; };
const range = (q: { from: string; to: string }) => { if (q.to < q.from) throw badRequest('"To" must be on or after "from".'); const ms = months(q.from, q.to); if (ms.length > 12) throw badRequest('A term can be at most 12 months.'); return ms; };
const label = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const r1 = (n: number) => Math.round(n * 10) / 10;

export async function buildTermReport(orgId: string, learnerId: string, from: string, to: string, tz: string) {
  const ms = months(from, to);
  const monthly = [] as NonNullable<Awaited<ReturnType<typeof buildReport>>>[];
  for (const m of ms) { const r = await buildReport(orgId, learnerId, m, tz); if (!r) return null; monthly.push(r); }
  const start = zonedToUtc(`${from}-01`, '00:00', tz); const endM = months(to, to)[0]!; const [ey, em] = endM.split('-').map(Number) as [number, number];
  const end = zonedToUtc(`${em === 12 ? ey + 1 : ey}-${String(em === 12 ? 1 : em + 1).padStart(2, '0')}-01`, '00:00', tz);
  const skills = await query(`SELECT DISTINCT ct.title FROM class_log_topics t JOIN course_topics ct ON ct.id = t.topic_id JOIN class_sessions s ON s.id = t.session_id
      JOIN attendance a ON a.session_id = s.id AND a.learner_id = $1 AND a.status IN ('present','late') WHERE s.org_id = $2 AND s.starts_at >= $3 AND s.starts_at < $4 ORDER BY ct.title LIMIT 40`, [learnerId, orgId, start, end]);
  const projects = await query(`SELECT a.title, sub.status FROM submissions sub JOIN assignments a ON a.id = sub.assignment_id AND a.deleted_at IS NULL
      WHERE sub.learner_id = $1 AND a.org_id = $2 AND sub.status IN ('submitted','late','evaluated') AND a.due_at >= $3 AND a.due_at < $4 ORDER BY a.due_at LIMIT 20`, [learnerId, orgId, start, end]);
  const note = await queryOne(`SELECT n.note, u.full_name AS author FROM term_report_notes n JOIN users u ON u.id = n.written_by WHERE n.learner_id = $1 AND n.from_month = $2 AND n.to_month = $3`, [learnerId, from, to]);
  let okN = 0, allN = 0; for (const r of monthly) for (const b of r.attendance.batches) { okN += b.present + b.late; allN += b.present + b.late + b.absent; }
  const scored = monthly.filter((r) => r.scores.average_pct !== null);
  return {
    learner: monthly[0]!.learner, from, to, months: ms,
    attendance_pct: allN ? r1((okN / allN) * 100) : null, classes_marked: allN,
    score_trend: monthly.map((r) => ({ month: r.month, average_pct: r.scores.average_pct, scores: r.scores.items.length })),
    average_pct: scored.length ? r1(scored.reduce((s, r) => s + r.scores.average_pct! * r.scores.items.length, 0) / scored.reduce((s, r) => s + r.scores.items.length, 0)) : null,
    assignments: { due: monthly.reduce((s, r) => s + r.assignments.due, 0), done: monthly.reduce((s, r) => s + r.assignments.done, 0) },
    xp_earned: monthly.reduce((s, r) => s + r.xp_earned, 0), badges: [...new Set(monthly.flatMap((r) => r.badges))],
    skills: skills.map((s: any) => s.title as string), projects: projects.map((p: any) => p.title as string),
    monthly_notes: monthly.flatMap((r) => r.notes.map((n: any) => ({ month: r.month, teacher: n.teacher, body: n.body }))).slice(-6),
    trainer_note: note ? { body: note.note as string, author: note.author as string } : null,
    has_data: monthly.some((r) => r.has_data),
  };
}
type Term = NonNullable<Awaited<ReturnType<typeof buildTermReport>>>;

function drawTerm(doc: PDFKit.PDFDocument, t: Term, orgName: string, color: string, renewUrl: string) {
  const W = doc.page.width - 96; let y = 44;
  doc.fillColor(color).font('Helvetica-Bold').fontSize(18).text(orgName, 48, y, { width: W }); y = doc.y + 2;
  doc.fillColor('#555').font('Helvetica').fontSize(11).text(`Term report · ${label(t.from)}${t.to !== t.from ? ` to ${label(t.to)}` : ''}`, 48, y, { width: W }); y = doc.y + 8;
  doc.moveTo(48, y).lineTo(48 + W, y).lineWidth(2).strokeColor(color).stroke(); y += 12;
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(20).text(t.learner.full_name, 48, y, { width: W }); y = doc.y + 2;
  doc.font('Helvetica').fontSize(10).fillColor('#777').text(String(t.learner.learner_code ?? ''), 48, y); y = doc.y + 10;
  const tile = (x: number, big: string, small: string) => { doc.roundedRect(x, y, 118, 54, 6).fillColor('#f3f6fa').fill(); doc.fillColor(color).font('Helvetica-Bold').fontSize(18).text(big, x, y + 9, { width: 118, align: 'center' }); doc.fillColor('#555').font('Helvetica').fontSize(9).text(small, x, y + 34, { width: 118, align: 'center' }); };
  tile(48, t.attendance_pct == null ? '—' : `${t.attendance_pct}%`, 'Attendance'); tile(176, t.average_pct == null ? '—' : `${t.average_pct}%`, 'Average score');
  tile(304, t.assignments.due ? `${t.assignments.done}/${t.assignments.due}` : '—', 'Projects handed in'); tile(432, String(t.badges.length), 'Badges'); y += 70;
  const h = (s: string) => { doc.fillColor(color).font('Helvetica-Bold').fontSize(13).text(s, 48, y, { width: W }); y = doc.y + 4; doc.fillColor('#222').font('Helvetica').fontSize(11); };
  const line = (s: string, bold = false) => { if (y > doc.page.height - 90) { doc.addPage(); y = 48; } doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(s, 58, y, { width: W - 20 }); y = doc.y + 3; };
  h('Score trend');
  const withScores = t.score_trend.filter((m) => m.average_pct !== null);
  if (!withScores.length) line('No scores were recorded this term.');
  else {
    const bw = Math.min(60, (W - 20) / t.score_trend.length - 8); const base = y + 70;
    t.score_trend.forEach((m, i) => { const x = 58 + i * (bw + 8); const hgt = m.average_pct == null ? 0 : (m.average_pct / 100) * 60;
      if (hgt) doc.rect(x, base - hgt, bw, hgt).fillColor(color).fill();
      doc.fillColor('#333').fontSize(8).text(m.average_pct == null ? '—' : `${Math.round(m.average_pct)}%`, x, base - hgt - 11, { width: bw, align: 'center' });
      doc.fillColor('#666').text(label(m.month), x - 4, base + 3, { width: bw + 8, align: 'center' }); });
    y = base + 18; doc.fontSize(11);
  }
  y += 4; h('Skills covered'); line(t.skills.length ? t.skills.join(' · ') : 'No class topics were logged for the classes attended.');
  y += 4; h('Projects'); line(t.projects.length ? t.projects.join(' · ') : 'No projects were handed in this term.');
  if (t.badges.length) { y += 4; h('Badges earned'); line(t.badges.join(', ')); }
  y += 4; h("Trainer's note");
  if (t.trainer_note) { line(t.trainer_note.body); line(`— ${t.trainer_note.author}`, true); }
  else if (t.monthly_notes.length) for (const n of t.monthly_notes.slice(-3)) { line(`${n.teacher} (${label(n.month)}):`, true); line(n.body); }
  else line('No notes from the trainer this term.');
  y += 8; if (y > doc.page.height - 120) { doc.addPage(); y = 48; }
  doc.roundedRect(48, y, W, 46, 6).fillColor('#eef7ee').fill();
  doc.fillColor('#1d6b2c').font('Helvetica-Bold').fontSize(11).text('Continue the journey next term', 60, y + 8, { width: W - 24 });
  doc.font('Helvetica').fontSize(9).fillColor('#1d6b2c').text(renewUrl, 60, y + 25, { width: W - 24, link: renewUrl, underline: true });
  doc.fillColor('#888').fontSize(8).text('Generated from the attendance, score, class log and activity records of the learning platform.', 48, doc.page.height - 56, { width: W, lineBreak: false });
}

async function visibleLearner(req: Request, id: string) {
  const p = new Params(); const sc = learnerScope(req.user!, p, 'l');
  const l = await queryOne(`SELECT l.id FROM learners l WHERE l.id = ${p.add(id)} AND l.org_id = ${p.add(orgIdOf(req))} AND l.deleted_at IS NULL ${sc ? `AND ${sc}` : ''}`, p.values);
  if (!l) throw notFound('Learner');
}
const orgOf = async (orgId: string) => queryOne(`SELECT COALESCE(brand_app_name, name) AS name, brand_color, timezone FROM organizations WHERE id = $1`, [orgId]);
const colorOf = (c: unknown) => (/^#[0-9a-f]{6}$/i.test(String(c ?? '')) ? String(c) : '#1f4e79');
export const termReportUrl = (learnerId: string, from: string, to: string) => `${appUrl()}/api/public/term-report/${termReportLink.token(`${learnerId}:${from}:${to}`)}`;

termReportRouter.get('/learners/:id', view, wrap(async (req, res) => {
  const q = parse(z.object({ from: monthQ, to: monthQ }), req.query); range(q); const id = parse(uuid, req.params.id); await visibleLearner(req, id);
  const o = await orgOf(orgIdOf(req)); const t = await buildTermReport(orgIdOf(req), id, q.from, q.to, o?.timezone || 'Asia/Kolkata'); if (!t) throw notFound('Learner');
  const sent = await queryOne(`SELECT channel, sent_at FROM term_report_sends WHERE learner_id = $1 AND from_month = $2 AND to_month = $3`, [id, q.from, q.to]);
  ok(res, { ...t, pdf_url: termReportUrl(id, q.from, q.to), sent: sent ?? null });
}));
termReportRouter.put('/learners/:id/note', requirePerm('classroom:manage'), limit('term note', 120), wrap(async (req, res) => {
  const b = parse(z.object({ from: monthQ, to: monthQ, note: z.string().trim().min(3).max(1500) }), req.body); range(b); const id = parse(uuid, req.params.id); await visibleLearner(req, id);
  await exec(`INSERT INTO term_report_notes (learner_id, from_month, to_month, org_id, note, written_by) VALUES ($1,$2,$3,$4,$5,$6) ON DUPLICATE KEY UPDATE note = VALUES(note), written_by = VALUES(written_by)`, [id, b.from, b.to, orgIdOf(req), b.note, req.user!.id]);
  ok(res, { saved: true });
}));

/** Send to families. Dry run first (who would get it, and how), then confirm. Each learner's term is sent once. */
termReportRouter.post('/send', requirePerm('comms:announce'), limit('term report send', 10), wrap(async (req, res) => {
  const b = parse(z.object({ from: monthQ, to: monthQ, learner_ids: z.array(uuid).min(1).max(300), dry_run: z.boolean().default(true), confirm: z.boolean().optional() }), req.body); range(b);
  if (!b.dry_run && b.confirm !== true) throw new AppError(400, 'CONFIRMATION_REQUIRED', 'Review who will get the report and confirm.');
  const orgId = orgIdOf(req); const o = await orgOf(orgId); const tz = o?.timezone || 'Asia/Kolkata';
  if (b.to > todayIn(tz).slice(0, 7)) throw badRequest('That term has not started yet.');
  const s = await p64Settings(orgId); const tpl = await templateOf(orgId, s.report_template_id);
  const out = { selected: b.learner_ids.length, to_send: 0, sent: 0, whatsapp: 0, template: 0, email: 0, no_activity: 0, no_contact: 0, already_sent: 0, opted_out: 0 };
  for (const id of b.learner_ids) {
    const p = new Params(); const sc = learnerScope(req.user!, p, 'l');
    const l = await queryOne(`SELECT l.id, l.full_name FROM learners l WHERE l.id = ${p.add(id)} AND l.org_id = ${p.add(orgId)} AND l.deleted_at IS NULL ${sc ? `AND ${sc}` : ''}`, p.values); if (!l) continue;
    if (await queryOne(`SELECT 1 AS x FROM term_report_sends WHERE learner_id = $1 AND from_month = $2 AND to_month = $3`, [id, b.from, b.to])) { out.already_sent++; continue; }
    const t = await buildTermReport(orgId, id, b.from, b.to, tz); if (!t || !t.has_data) { out.no_activity++; continue; }
    const pa = await queryOne(`SELECT pa.full_name, pa.mobile, pa.email FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $1 ORDER BY lp.is_primary DESC LIMIT 1`, [id]);
    const phone = normalizeMobile(pa?.mobile); const email = validEmail(pa?.email) ? String(pa!.email) : null;
    if (!phone && !email) { out.no_contact++; continue; }
    if (b.dry_run) { out.to_send++; continue; }
    const url = termReportUrl(id, b.from, b.to); const first = String(l.full_name).split(/\s+/)[0]!; const parentFirst = String(pa?.full_name ?? 'Parent').split(/\s+/)[0]!;
    const term = `${label(b.from)}${b.to !== b.from ? ` – ${label(b.to)}` : ''}`;
    let channel: string | null = null;
    if (phone) {
      if (!(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone]))) {
        const open = await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2 AND last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)`, [orgId, phone]);
        if (open) {
          const { send } = await import('../bots/runtime.js'); const { runWithCtx } = await import('../engage/context.js');
          const r = await runWithCtx({ orgId }, () => send(phone, { type: 'media', kind: 'document', url, caption: `${first}'s term report (${term}). Renew for next term: ${renewalUrl(id)}`, filename: `${first}-term-report.pdf` } as any, { orgId }));
          if (r.ok) channel = 'whatsapp';
        }
        if (!channel && tpl && (await waSend(orgId, phone, '', tpl, [parentFirst, first, url], pa?.full_name ?? '')) === 'template') channel = 'template';
      } else if (!email) { out.opted_out++; continue; }
    }
    if (!channel && email) {
      const q = await queueMessage({ orgId, orgName: o?.name ?? '', color: o?.brand_color ?? undefined, to: email, toName: pa?.full_name, learnerId: id, category: 'notification', dedupeKey: `term:${id}:${b.from}:${b.to}`,
        subject: `${first}'s term report (${term})`, title: `${first}'s term report`, paragraphs: [`Hi ${parentFirst}, here is ${first}'s report for ${term}.`, `Attendance ${t.attendance_pct ?? '—'}% · average score ${t.average_pct ?? '—'}% · ${t.assignments.done} projects handed in.`, `Renew for next term: ${renewalUrl(id)}`],
        button: { label: 'Open the report card', url } });
      if (q) channel = 'email'; else { out.opted_out++; continue; }
    }
    if (!channel) { out.no_contact++; continue; }
    await exec(`INSERT IGNORE INTO term_report_sends (learner_id, from_month, to_month, org_id, channel, sent_by) VALUES ($1,$2,$3,$4,$5,$6)`, [id, b.from, b.to, orgId, channel, req.user!.id]);
    out.sent++; (out as any)[channel]++;
  }
  if (!b.dry_run) await audit({ orgId, actor: req.user, action: 'term_reports.sent', entityType: 'organization', entityId: orgId, next: { from: b.from, to: b.to, ...out }, req });
  ok(res, { dry_run: b.dry_run, template_set: !!tpl, ...out }, undefined, b.dry_run ? 200 : 201);
}));

termReportRouter.get('/settings', view, wrap(async (req, res) => { const s = await p64Settings(orgIdOf(req)); ok(res, { report_template_id: s.report_template_id ?? null }); }));
termReportRouter.put('/settings', requirePerm('org:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ report_template_id: uuid.nullish() }), req.body); const orgId = orgIdOf(req);
  if (b.report_template_id && !(await templateOf(orgId, b.report_template_id))) throw badRequest('Choose an active WhatsApp template.');
  await p64Settings(orgId); await exec(`UPDATE org_p64_settings SET report_template_id = $2 WHERE org_id = $1`, [orgId, b.report_template_id ?? null]);
  ok(res, { saved: true });
}));

publicTermReport.get('/term-report/:token', limit('report card', 30), wrap(async (req, res) => {
  const id = termReportLink.parse(String(req.params.token)); if (!id) throw notFound('Report');
  const [learnerId, from, to] = id.split(':') as [string, string, string];
  if (!monthQ.safeParse(from).success || !monthQ.safeParse(to).success) throw notFound('Report');
  const l = await queryOne(`SELECT id, org_id FROM learners WHERE id = $1 AND deleted_at IS NULL`, [learnerId]); if (!l) throw notFound('Report');
  const o = await orgOf(l.org_id); const t = await buildTermReport(l.org_id, l.id, from, to, o?.timezone || 'Asia/Kolkata'); if (!t) throw notFound('Report');
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Term report ${from} to ${to} - ${t.learner.full_name}`, Author: o?.name ?? '' } });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="term-report-${from}-${to}-${t.learner.learner_code ?? 'learner'}.pdf"`); res.setHeader('Cache-Control', 'private, no-store');
  doc.pipe(res); drawTerm(doc, t, o?.name ?? '', colorOf(o?.brand_color), renewalUrl(l.id)); doc.end();
}));
