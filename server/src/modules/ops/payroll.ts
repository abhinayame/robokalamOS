import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { fromPaise, rupees, toPaise } from '../fees/money.js';
import { summary } from '../payroll/routes.js';

/**
 * Phase 36: payroll runs. The Phase 18 estimate (completed classes × hourly rate) becomes a month's draft with one line per trainer,
 * plus adjustments (bonus, travel, deduction). Approving locks it; marking paid records the reference; each trainer gets a payslip PDF.
 */
export const payrollRuns = Router(); // mounted at /api/ops
payrollRuns.use(requireOrg);
const read = requirePerm('payroll:read'); const manage = requirePerm('payroll:manage');
const monthRe = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const adjOf = (v: unknown): { label: string; amount_paise: number }[] => (typeof v === 'string' ? JSON.parse(v || '[]') : (v as any[]) ?? []);
const money = (p: number) => Number(fromPaise(p));

async function ownRun(orgId: string, id: string, db?: Db) { const r = await queryOne(`SELECT * FROM payroll_runs WHERE id = $1 AND org_id = $2`, [id, orgId], db); if (!r) throw notFound('Payroll'); return r; }
async function retotal(db: Db, runId: string) {
  await exec(`UPDATE payroll_runs SET total_paise = (SELECT COALESCE(SUM(total_paise), 0) FROM payroll_lines WHERE run_id = $1) WHERE id = $1`, [runId], db);
}
/** Fill (or refresh) a draft from the classes held; adjustments typed by hand are kept. */
async function fill(db: Db, req: any, run: any) {
  const s = await summary(req, run.month);
  const keep = new Map((await query(`SELECT teacher_user_id, adjustments FROM payroll_lines WHERE run_id = $1`, [run.id], db)).map((l) => [l.teacher_user_id as string, adjOf(l.adjustments)]));
  // Update in place so a line keeps its id (payslip links stay valid). Trainers with no classes any more drop out unless they have adjustments.
  const ids = s.teachers.map((t) => t.teacher_id);
  await exec(`DELETE FROM payroll_lines WHERE run_id = $1 AND JSON_LENGTH(adjustments) = 0${ids.length ? ` AND teacher_user_id NOT IN (${ids.map((_, i) => `$${i + 2}`).join(',')})` : ''}`, [run.id, ...ids], db);
  for (const t of s.teachers) {
    const minutes = Math.round(t.hours * 60); const rate = t.rate_per_hour === null ? null : toPaise(t.rate_per_hour);
    const base = t.estimated_pay === null ? 0 : toPaise(t.estimated_pay); const adj = keep.get(t.teacher_id) ?? [];
    const wsPaise = (t as any).workshop_pay == null ? 0 : toPaise((t as any).workshop_pay);   // Phase 54: included in base (classes + workshops)
    await exec(`INSERT INTO payroll_lines (id, run_id, teacher_user_id, classes, minutes, rate_paise, base_paise, adjustments, total_paise, workshops, workshop_paise) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON DUPLICATE KEY UPDATE classes = VALUES(classes), minutes = VALUES(minutes), rate_paise = VALUES(rate_paise), base_paise = VALUES(base_paise), total_paise = VALUES(total_paise), workshops = VALUES(workshops), workshop_paise = VALUES(workshop_paise)`,
      [newId(), run.id, t.teacher_id, t.classes_held, minutes, rate, base, JSON.stringify(adj), Math.max(0, base + adj.reduce((x, a) => x + a.amount_paise, 0)), (t as any).workshops ?? 0, wsPaise], db);
  }
  await retotal(db, run.id);
}
async function runView(orgId: string, id: string) {
  const r = await ownRun(orgId, id);
  const lines = await query(`SELECT l.*, u.full_name, u.email FROM payroll_lines l JOIN users u ON u.id = l.teacher_user_id WHERE l.run_id = $1 ORDER BY u.full_name`, [id]);
  return { id: r.id, month: r.month, status: r.status, total: money(Number(r.total_paise)), approved_at: r.approved_at, paid_at: r.paid_at,
    lines: lines.map((l) => ({ id: l.id, teacher_id: l.teacher_user_id, name: l.full_name, email: l.email, classes: Number(l.classes), hours: Math.round((Number(l.minutes) / 60) * 100) / 100,
      rate_per_hour: l.rate_paise === null ? null : money(Number(l.rate_paise)), base: money(Number(l.base_paise)), adjustments: adjOf(l.adjustments).map((a) => ({ label: a.label, amount: money(a.amount_paise) })), workshops: Number(l.workshops ?? 0), workshop_pay: money(Number(l.workshop_paise ?? 0)), total: money(Number(l.total_paise)), paid_reference: l.paid_reference })),
    without_rate: lines.filter((l) => l.rate_paise === null && Number(l.classes) > 0).length };
}

payrollRuns.get('/payroll/runs', read, wrap(async (req, res) => {
  ok(res, (await query(`SELECT r.id, r.month, r.status, r.total_paise, r.approved_at, r.paid_at, (SELECT COUNT(*) FROM payroll_lines l WHERE l.run_id = r.id) AS trainers FROM payroll_runs r WHERE r.org_id = $1 ORDER BY r.month DESC LIMIT 36`, [orgIdOf(req)]))
    .map((r) => ({ id: r.id, month: r.month, status: r.status, total: money(Number(r.total_paise)), trainers: Number(r.trainers), approved_at: r.approved_at, paid_at: r.paid_at })));
}));
payrollRuns.get('/payroll/runs/:id', read, wrap(async (req, res) => ok(res, await runView(orgIdOf(req), parse(uuid, req.params.id)))));
payrollRuns.post('/payroll/runs', manage, wrap(async (req, res) => {
  const m = parse(z.object({ month: monthRe }), req.body).month; const orgId = orgIdOf(req);
  if (m > new Date().toISOString().slice(0, 7)) throw badRequest('That month has not started yet.');
  if (await queryOne(`SELECT 1 AS x FROM payroll_runs WHERE org_id = $1 AND month = $2`, [orgId, m])) throw conflict(`There is already a payroll for ${m}.`, 'DUPLICATE');
  const id = newId();
  await tx(async (db) => { await exec(`INSERT INTO payroll_runs (id, org_id, month, created_by) VALUES ($1,$2,$3,$4)`, [id, orgId, m, req.user!.id], db); await fill(db, req, { id, month: m }); });
  await audit({ orgId, actor: req.user, action: 'payroll.run_created', entityType: 'payroll_run', entityId: id, next: { month: m }, req });
  ok(res, await runView(orgId, id), undefined, 201);
}));
payrollRuns.post('/payroll/runs/:id/refresh', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r = await ownRun(orgId, parse(uuid, req.params.id));
  if (r.status !== 'draft') throw conflict('Only a draft can be refreshed. Move it back to draft first.', 'LOCKED');
  await tx((db) => fill(db, req, r)); ok(res, await runView(orgId, r.id));
}));
payrollRuns.put('/payroll/lines/:id', manage, wrap(async (req, res) => {
  const b = parse(z.object({ adjustments: z.array(z.object({ label: z.string().trim().min(1).max(60), amount: z.number().min(-1_000_000).max(1_000_000).refine((v) => v !== 0, 'Enter an amount.') })).max(10) }), req.body);
  const orgId = orgIdOf(req);
  const l = await queryOne(`SELECT l.*, r.status, r.org_id FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id WHERE l.id = $1 AND r.org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!l) throw notFound('Line');
  if (l.status !== 'draft') throw conflict('This payroll is approved. Move it back to draft to change it.', 'LOCKED');
  const adj = b.adjustments.map((a) => ({ label: a.label, amount_paise: toPaise(a.amount) }));
  const total = Number(l.base_paise) + adj.reduce((s, a) => s + a.amount_paise, 0);
  if (total < 0) throw badRequest('Deductions cannot be more than the pay.');
  await tx(async (db) => { await exec(`UPDATE payroll_lines SET adjustments = $2, total_paise = $3 WHERE id = $1`, [l.id, JSON.stringify(adj), total], db); await retotal(db, l.run_id); });
  await audit({ orgId, actor: req.user, action: 'payroll.line_adjusted', entityType: 'payroll_run', entityId: l.run_id, next: { teacher: l.teacher_user_id, adjustments: b.adjustments }, req });
  ok(res, await runView(orgId, l.run_id));
}));
payrollRuns.put('/payroll/runs/:id/status', manage, wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['draft', 'approved', 'paid']), reference: z.string().trim().max(100).nullish() }), req.body); const orgId = orgIdOf(req);
  const r = await ownRun(orgId, parse(uuid, req.params.id));
  const allowed: Record<string, string[]> = { draft: ['approved'], approved: ['draft', 'paid'], paid: [] };
  if (!allowed[r.status]!.includes(b.status)) throw conflict(r.status === 'paid' ? 'This payroll is already paid.' : `A ${r.status} payroll cannot be marked ${b.status}.`, 'BAD_STATUS');
  await tx(async (db) => {
    if (b.status === 'approved') await exec(`UPDATE payroll_runs SET status = 'approved', approved_by = $2, approved_at = NOW(3) WHERE id = $1`, [r.id, req.user!.id], db);
    if (b.status === 'draft') await exec(`UPDATE payroll_runs SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = $1`, [r.id], db);
    if (b.status === 'paid') { await exec(`UPDATE payroll_runs SET status = 'paid', paid_at = NOW(3) WHERE id = $1`, [r.id], db); if (b.reference) await exec(`UPDATE payroll_lines SET paid_reference = $2 WHERE run_id = $1`, [r.id, b.reference], db); }
  });
  await audit({ orgId, actor: req.user, action: `payroll.${b.status}`, entityType: 'payroll_run', entityId: r.id, previous: { status: r.status }, next: b, req });
  ok(res, await runView(orgId, r.id));
}));
payrollRuns.delete('/payroll/runs/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r = await ownRun(orgId, parse(uuid, req.params.id));
  if (r.status !== 'draft') throw conflict('Only a draft can be deleted.', 'LOCKED');
  await tx(async (db) => { await exec(`DELETE FROM payroll_lines WHERE run_id = $1`, [r.id], db); await exec(`DELETE FROM payroll_runs WHERE id = $1`, [r.id], db); });
  await audit({ orgId, actor: req.user, action: 'payroll.run_deleted', entityType: 'payroll_run', entityId: r.id, previous: { month: r.month }, req });
  ok(res, { deleted: true });
}));
payrollRuns.get('/payroll/lines/:id/payslip.pdf', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const l = await queryOne(`SELECT l.*, r.month, r.status, u.full_name, u.email, COALESCE(o.brand_app_name, o.name) AS org_name, o.brand_color FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id JOIN users u ON u.id = l.teacher_user_id JOIN organizations o ON o.id = r.org_id
     WHERE l.id = $1 AND r.org_id = $2`, [parse(uuid, req.params.id), orgId]);
  if (!l) throw notFound('Payslip');
  const color = /^#[0-9a-f]{6}$/i.test(l.brand_color ?? '') ? l.brand_color : '#12263f';
  const label = new Date(`${l.month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Payslip ${l.month} - ${l.full_name}` } });
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="payslip-${l.month}.pdf"`); res.setHeader('Cache-Control', 'private, no-store');
  doc.pipe(res);
  const W = doc.page.width - 96;
  doc.fillColor(color).font('Helvetica-Bold').fontSize(18).text(l.org_name, 48, 48); doc.fillColor('#555').font('Helvetica').fontSize(11).text(`Payslip · ${label}${l.status === 'draft' ? ' · DRAFT' : ''}`, 48, 72);
  doc.moveTo(48, 96).lineTo(48 + W, 96).lineWidth(2).strokeColor(color).stroke();
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(14).text(l.full_name, 48, 112); doc.font('Helvetica').fontSize(10).fillColor('#555').text(l.email ?? '', 48, 132);
  let y = 166; const row = (k: string, v: string, bold = false) => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(11).fillColor('#222').text(k, 58, y, { width: W - 160 }); doc.text(v, 48 + W - 140, y, { width: 130, align: 'right' }); y += 22; };
  row('Classes taught (completed)', String(l.classes)); row('Hours', String(Math.round((Number(l.minutes) / 60) * 100) / 100)); row('Rate per hour', l.rate_paise === null ? 'Not set' : rupees(Number(l.rate_paise)));
  row('Pay for classes', rupees(Number(l.base_paise)));
  for (const a of adjOf(l.adjustments)) row(a.label, `${a.amount_paise < 0 ? '−' : '+'} ${rupees(Math.abs(a.amount_paise))}`);
  doc.moveTo(58, y + 2).lineTo(48 + W - 10, y + 2).lineWidth(1).strokeColor('#ccc').stroke(); y += 10;
  row('Total', rupees(Number(l.total_paise)), true);
  if (l.paid_reference) row('Paid · reference', l.paid_reference);
  doc.fillColor('#888').fontSize(8).text('Hours come from the completed classes of the batches this trainer was assigned to on the class date.', 48, doc.page.height - 56, { width: W, align: 'center' });
  doc.end();
}));
