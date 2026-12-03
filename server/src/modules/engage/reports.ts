import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import PDFDocument from 'pdfkit';
import writeXlsx from 'write-excel-file/node';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { queueMessage, validEmail } from '../email/outbox.js';
import { dayStart } from './overview.js';
import { beat } from '../system/ops.js';

/**
 * Phase 43: one report across WhatsApp Engage — messages by WhatsApp's own delivery statuses, contacts and consent, campaigns,
 * automations, AI agents, orders and verified payments, click-to-chat clicks and forms — as CSV, Excel or PDF, and on a schedule by e-mail.
 * Every number is counted from our own records. Message statuses are the ones Meta reported; clicks are counted by our links (not Meta);
 * revenue counts only payments a provider confirmed (or cash recorded as collected).
 */
export const reportsRouter = Router();
const read = requirePerm('engage:read'); const manage = requireAnyPerm('engage:manage', 'engage:marketing');
const dayRe = /^\d{4}-\d{2}-\d{2}$/;
type Row = [string, string | number, string?];
export interface Report { org: string; from: string; to: string; tz: string; sections: { title: string; note?: string; rows: Row[] }[]; tables: { title: string; head: string[]; rows: (string | number)[][] }[] }

const n = (v: unknown) => Number(v ?? 0);
const money = (v: unknown) => `₹${n(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export async function buildReport(orgId: string, fromDay: string, toDay: string): Promise<Report> {
  const org = await queryOne(`SELECT name, timezone FROM organizations WHERE id = $1`, [orgId]); const tz = org?.timezone ?? 'Asia/Kolkata';
  const from = dayStart(fromDay, tz); const to = new Date(dayStart(toDay, tz).getTime() + 86_400_000); const P = [orgId, from, to];
  const [conv, st, contacts, consent, camp, campRows, wf, ai, orders, links, linkRows, forms, fees] = await Promise.all([
    queryOne(`SELECT COUNT(DISTINCT phone) AS chats, SUM(direction = 'in') AS received, SUM(direction = 'out') AS sent FROM wa_conversation WHERE org_id = $1 AND created_at >= $2 AND created_at < $3 AND phone LIKE '+%'`, P),
    query(`SELECT COALESCE(status, 'unknown') AS status, COUNT(*) AS n FROM wa_conversation WHERE org_id = $1 AND direction = 'out' AND created_at >= $2 AND created_at < $3 AND phone LIKE '+%' GROUP BY status`, P),
    queryOne(`SELECT COUNT(*) AS total, SUM(first_seen_at >= $2 AND first_seen_at < $3) AS new_n FROM wa_contacts WHERE org_id = $1 AND phone LIKE '+%'`, P),
    queryOne(`SELECT SUM(status = 'opt_in') AS ins, SUM(status = 'opt_out') AS outs FROM wa_consents WHERE org_id = $1 AND created_at >= $2 AND created_at < $3`, P),
    queryOne(`SELECT COUNT(DISTINCT c.id) AS campaigns, COUNT(r.id) AS audience, SUM(r.status IN ('sent','delivered','read')) AS sent, SUM(r.status IN ('delivered','read')) AS delivered, SUM(r.status = 'read') AS read_n, SUM(r.status = 'failed') AS failed
      FROM whatsapp_campaigns c LEFT JOIN whatsapp_recipients r ON r.campaign_id = c.id WHERE c.org_id = $1 AND c.created_at >= $2 AND c.created_at < $3`, P),
    query(`SELECT c.name, COUNT(r.id) AS audience, SUM(r.status IN ('sent','delivered','read')) AS sent, SUM(r.status IN ('delivered','read')) AS delivered, SUM(r.status = 'read') AS read_n, SUM(r.status = 'failed') AS failed
      FROM whatsapp_campaigns c LEFT JOIN whatsapp_recipients r ON r.campaign_id = c.id WHERE c.org_id = $1 AND c.created_at >= $2 AND c.created_at < $3 GROUP BY c.id, c.name ORDER BY MIN(c.created_at) LIMIT 100`, P),
    queryOne(`SELECT COUNT(*) AS runs, SUM(status = 'completed') AS done, SUM(status IN ('failed','dead')) AS failed FROM wf_runs WHERE org_id = $1 AND started_at >= $2 AND started_at < $3`, P),
    queryOne(`SELECT SUM(kind = 'answer') AS calls, SUM(kind = 'answer' AND outcome = 'answered') AS answered, SUM(kind = 'answer' AND outcome = 'handover') AS handover, SUM(input_tokens) AS tin, SUM(output_tokens) AS tout FROM ai_usage WHERE org_id = $1 AND created_at >= $2 AND created_at < $3`, P),
    queryOne(`SELECT COUNT(*) AS created, SUM(status IN ('paid','fulfilled') AND paid_at IS NOT NULL) AS paid, COALESCE(SUM(CASE WHEN status IN ('paid','fulfilled') AND paid_at IS NOT NULL THEN paid_amount END), 0) AS revenue,
        SUM(status = 'awaiting_payment') AS awaiting, SUM(status = 'cod') AS cod_open, SUM(status IN ('cancelled','expired')) AS lost FROM shop_orders WHERE org_id = $1 AND created_at >= $2 AND created_at < $3`, P),
    queryOne(`SELECT COUNT(*) AS clicks, SUM(c.via = 'qr') AS qr, SUM(c.via = 'widget') AS widget FROM chat_link_clicks c JOIN chat_links l ON l.id = c.link_id WHERE l.org_id = $1 AND c.at >= $2 AND c.at < $3`, P),
    query(`SELECT l.name, COUNT(*) AS clicks FROM chat_link_clicks c JOIN chat_links l ON l.id = c.link_id WHERE l.org_id = $1 AND c.at >= $2 AND c.at < $3 GROUP BY l.id, l.name ORDER BY clicks DESC LIMIT 50`, P),
    queryOne(`SELECT COUNT(*) AS n FROM wa_form_responses WHERE org_id = $1 AND created_at >= $2 AND created_at < $3`, P),
    queryOne(`SELECT COUNT(*) AS n, COALESCE(SUM(amount - refunded_amount), 0) AS amount FROM payments WHERE org_id = $1 AND paid_at >= $2 AND paid_at < $3 AND status <> 'voided'`, P),
  ]);
  const s = Object.fromEntries(st.map((r: any) => [r.status, n(r.n)])) as Record<string, number>;
  return {
    org: org?.name ?? '', from: fromDay, to: toDay, tz,
    sections: [
      { title: 'WhatsApp messages', note: 'Delivery statuses as reported by WhatsApp (Meta). "Unknown": messages without a status report.', rows: [
        ['Conversations (people)', n(conv?.chats)], ['Messages received', n(conv?.received)], ['Messages sent', n(conv?.sent)],
        ['Sent (accepted by WhatsApp)', (s.sent ?? 0) + (s.delivered ?? 0) + (s.read ?? 0)], ['Delivered', (s.delivered ?? 0) + (s.read ?? 0)], ['Read', s.read ?? 0], ['Failed', s.failed ?? 0], ['Unknown status', s.unknown ?? 0]] },
      { title: 'Contacts and consent', rows: [['Contacts (all time)', n(contacts?.total)], ['New contacts', n(contacts?.new_n)], ['Opt-ins recorded', n(consent?.ins)], ['Opt-outs recorded', n(consent?.outs)]] },
      { title: 'Campaigns', note: 'Recipient statuses as reported by WhatsApp (Meta).', rows: [['Campaigns created', n(camp?.campaigns)], ['Recipients', n(camp?.audience)], ['Sent', n(camp?.sent)], ['Delivered', n(camp?.delivered)], ['Read', n(camp?.read_n)], ['Failed', n(camp?.failed)]] },
      { title: 'Automations', rows: [['Workflow runs started', n(wf?.runs)], ['Completed', n(wf?.done)], ['Failed', n(wf?.failed)], ['Form responses', n(forms?.n)]] },
      { title: 'AI agents', note: 'Tokens as reported by the AI provider.', rows: [['Questions handled', n(ai?.calls)], ['Answered', n(ai?.answered)], ['Handed to the team', n(ai?.handover)], ['Tokens in', n(ai?.tin)], ['Tokens out', n(ai?.tout)]] },
      { title: 'Orders and payments', note: 'Revenue counts only payments confirmed by the payment provider or store, or cash recorded as collected.', rows: [
        ['Orders created', n(orders?.created)], ['Orders paid', n(orders?.paid)], ['Revenue from orders', money(orders?.revenue)], ['Awaiting online payment', n(orders?.awaiting)], ['Cash on delivery, not yet collected', n(orders?.cod_open)], ['Cancelled or expired', n(orders?.lost)],
        ['Fee payments recorded', n(fees?.n)], ['Fee amount recorded', money(fees?.amount)]] },
      { title: 'Click-to-chat links', note: 'Clicks counted by our links, not by WhatsApp. A click does not mean a message was sent.', rows: [['Clicks', n(links?.clicks)], ['From QR codes', n(links?.qr)], ['From the website button', n(links?.widget)]] },
    ],
    tables: [
      { title: 'Campaigns', head: ['Campaign', 'Recipients', 'Sent', 'Delivered', 'Read', 'Failed'], rows: campRows.map((c: any) => [c.name, n(c.audience), n(c.sent), n(c.delivered), n(c.read_n), n(c.failed)]) },
      { title: 'Click-to-chat links', head: ['Link', 'Clicks'], rows: linkRows.map((l: any) => [l.name, n(l.clicks)]) },
    ].filter((t) => t.rows.length),
  };
}

const csvCell = (v: unknown) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function toCsv(r: Report) {
  const L: unknown[][] = [[`WhatsApp Engage report — ${r.org}`], ['From', r.from], ['To', r.to], ['Time zone', r.tz], [], ['Section', 'Metric', 'Value', 'Note']];
  for (const s of r.sections) s.rows.forEach((row, i) => L.push([s.title, row[0], row[1], i === 0 ? s.note ?? '' : '']));
  for (const t of r.tables) { L.push([], [t.title], t.head); for (const row of t.rows) L.push(row); }
  return `﻿${L.map((l) => l.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
export async function toXlsx(r: Report) {
  const cell = (v: unknown, bold = false) => (typeof v === 'number' ? { value: v, type: Number, fontWeight: bold ? 'bold' : undefined } : { value: String(v ?? ''), type: String, fontWeight: bold ? 'bold' : undefined });
  const rows: unknown[][] = [[cell(`WhatsApp Engage report — ${r.org}`, true)], [cell('From'), cell(r.from)], [cell('To'), cell(r.to)], [], ['Section', 'Metric', 'Value', 'Note'].map((h) => cell(h, true))];
  for (const s of r.sections) s.rows.forEach((row, i) => rows.push([cell(s.title), cell(row[0]), cell(row[1]), cell(i === 0 ? s.note ?? '' : '')]));
  for (const t of r.tables) { rows.push([], [cell(t.title, true)], t.head.map((h) => cell(h, true))); for (const row of t.rows) rows.push(row.map((v) => cell(v))); }
  return Buffer.from(await writeXlsx(rows as never, { sheet: 'Report', columns: [{ width: 30 }, { width: 36 }, { width: 16 }, { width: 70 }] } as never).toBuffer());
}
export function toPdf(r: Report): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 46, info: { Title: `WhatsApp Engage report ${r.from} to ${r.to}`, Author: r.org } }); const parts: Buffer[] = [];
    doc.on('data', (b: Buffer) => parts.push(b)); doc.on('end', () => resolve(Buffer.concat(parts))); doc.on('error', reject);
    const rs = (s: string) => s.replace(/₹/g, 'Rs ');                 // the built-in PDF fonts have no rupee sign
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#111').text('WhatsApp Engage report'); doc.font('Helvetica').fontSize(10).fillColor('#555').text(`${r.org} · ${r.from} to ${r.to} (${r.tz})`); doc.moveDown(0.8);
    const W = doc.page.width - 92;
    for (const s of r.sections) {
      if (doc.y > doc.page.height - 160) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#111').text(s.title); if (s.note) doc.font('Helvetica').fontSize(8).fillColor('#666').text(s.note, { width: W });
      doc.moveDown(0.2);
      for (const [k, v] of s.rows) { const y = doc.y; doc.font('Helvetica').fontSize(10).fillColor('#222').text(k, 46, y, { width: W - 140 }); doc.text(rs(typeof v === 'number' ? v.toLocaleString('en-IN') : String(v)), 46 + W - 140, y, { width: 140, align: 'right' }); doc.moveDown(0.15); }
      doc.moveDown(0.6);
    }
    for (const t of r.tables) {
      if (doc.y > doc.page.height - 140) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#111').text(t.title, 46); doc.moveDown(0.2);
      const cw = [W - (t.head.length - 1) * 62, ...Array(t.head.length - 1).fill(62)];
      const line = (cells: (string | number)[], bold: boolean) => { if (doc.y > doc.page.height - 70) doc.addPage(); const y = doc.y; let x = 46; cells.forEach((c, i) => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#222').text(rs(String(c)), x, y, { width: cw[i]! - 4, align: i ? 'right' : 'left', lineBreak: false, ellipsis: true }); x += cw[i]!; }); doc.moveDown(0.35); };
      line(t.head, true); for (const row of t.rows) line(row, false); doc.moveDown(0.6);
    }
    doc.font('Helvetica').fontSize(7).fillColor('#888').text(`Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC from Robokalam OS records.`, 46);
    doc.end();
  });
}
async function send(res: Response, r: Report, format: 'csv' | 'xlsx' | 'pdf') {
  const name = `engage-report-${r.from}-to-${r.to}`;
  if (format === 'csv') { res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`); return void res.send(toCsv(r)); }
  if (format === 'xlsx') { res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`); return void res.send(await toXlsx(r)); }
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`); res.send(await toPdf(r));
}
const range = z.object({ from: z.string().regex(dayRe), to: z.string().regex(dayRe) }).refine((r) => r.from <= r.to, 'The start date is after the end date.').refine((r) => Date.parse(r.to) - Date.parse(r.from) <= 400 * 86_400_000, 'Choose at most about a year.');
reportsRouter.get('/report', read, wrap(async (req, res) => { const q = parse(range, req.query); ok(res, await buildReport(orgIdOf(req), q.from, q.to)); }));
reportsRouter.get('/report/export', read, wrap(async (req, res) => {
  const q = parse(range.and(z.object({ format: z.enum(['csv', 'xlsx', 'pdf']) })), req.query);
  await send(res, await buildReport(orgIdOf(req), q.from, q.to), q.format);
}));

// ------------------------------------------------------------------ schedules
const key = () => crypto.createHmac('sha256', env.JWT_SECRET).update('engage-report-link').digest();
export function reportToken(t: { s: string; o: string; f: string; t: string; fm: string }, days = 14) {
  const body = Buffer.from(JSON.stringify({ ...t, x: Date.now() + days * 86_400_000 })).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', key()).update(body).digest('base64url')}`;
}
function readToken(tok: string) {
  const [body, sig] = tok.split('.'); if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', key()).update(body).digest('base64url');
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try { const t = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); return t.x > Date.now() ? t : null; } catch { return null; }
}
/** The report the e-mail link points at (signed, expires after 14 days; the schedule must still exist and be on). */
export async function publicReport(req: Request, res: Response) {
  const t = readToken(String(req.params.token ?? ''));
  const s = t ? await queryOne(`SELECT id, active FROM report_schedules WHERE id = $1 AND org_id = $2`, [t.s, t.o]) : null;
  if (!t || !s?.active) return void res.status(404).type('text/plain').send('This report link has expired or the schedule was switched off. Open Robokalam OS → WhatsApp Engage → Reports.');
  await send(res, await buildReport(t.o, t.f, t.t), t.fm);
}
const ymd = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
/** The next send time (08:00 in the organization's time zone): Mondays for weekly, the 1st for monthly. */
export function nextRun(freq: 'weekly' | 'monthly', tz: string, after = new Date()) {
  for (let i = 1; i <= 40; i++) {
    const day = ymd(new Date(after.getTime() + i * 86_400_000), tz); const d = new Date(`${day}T00:00:00Z`);
    if (freq === 'weekly' ? d.getUTCDay() === 1 : d.getUTCDate() === 1) return new Date(dayStart(day, tz).getTime() + 8 * 3600_000);
  }
  return new Date(after.getTime() + 7 * 86_400_000);
}
/** The period a report sent at `at` covers: the 7 days before (weekly) or the previous calendar month (monthly). */
export function periodFor(freq: 'weekly' | 'monthly', tz: string, at: Date) {
  const today = ymd(at, tz); const t = new Date(`${today}T00:00:00Z`);
  if (freq === 'weekly') return { from: new Date(t.getTime() - 7 * 86_400_000).toISOString().slice(0, 10), to: new Date(t.getTime() - 86_400_000).toISOString().slice(0, 10) };
  const first = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}
const schedBody = z.object({ name: z.string().trim().min(2).max(120), frequency: z.enum(['weekly', 'monthly']), format: z.enum(['csv', 'xlsx', 'pdf']), recipients: z.array(z.string().trim().toLowerCase()).min(1).max(10), active: z.boolean().default(true) });
const tzOf = async (orgId: string) => (await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone ?? 'Asia/Kolkata';
reportsRouter.get('/report-schedules', read, wrap(async (req, res) => ok(res, (await query(`SELECT * FROM report_schedules WHERE org_id = $1 ORDER BY created_at`, [orgIdOf(req)])).map((s: any) => ({ ...s, active: !!s.active, recipients: typeof s.recipients === 'string' ? JSON.parse(s.recipients) : s.recipients })))));
reportsRouter.post('/report-schedules', manage, wrap(async (req, res) => {
  const b = parse(schedBody, req.body); const bad = b.recipients.filter((e) => !validEmail(e)); if (bad.length) throw badRequest(`Not an e-mail address: ${bad.join(', ')}`);
  const orgId = orgIdOf(req); const id = newId();
  await exec(`INSERT INTO report_schedules (id, org_id, name, frequency, format, recipients, active, next_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, orgId, b.name, b.frequency, b.format, JSON.stringify([...new Set(b.recipients)]), b.active, nextRun(b.frequency, await tzOf(orgId)), req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'engage.report_schedule_created', entityType: 'report_schedule', entityId: id, next: { frequency: b.frequency, recipients: b.recipients.length }, req });
  ok(res, { id }, undefined, 201);
}));
reportsRouter.put('/report-schedules/:id', manage, wrap(async (req, res) => {
  const b = parse(schedBody, req.body); const bad = b.recipients.filter((e) => !validEmail(e)); if (bad.length) throw badRequest(`Not an e-mail address: ${bad.join(', ')}`);
  const orgId = orgIdOf(req); const s = await queryOne(`SELECT id FROM report_schedules WHERE id = $1 AND org_id = $2`, [parse(z.string().uuid(), req.params.id), orgId]); if (!s) throw notFound('Schedule');
  await exec(`UPDATE report_schedules SET name = $2, frequency = $3, format = $4, recipients = $5, active = $6, next_at = $7 WHERE id = $1`, [s.id, b.name, b.frequency, b.format, JSON.stringify([...new Set(b.recipients)]), b.active, nextRun(b.frequency, await tzOf(orgId))]);
  ok(res, { saved: true });
}));
reportsRouter.delete('/report-schedules/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM report_schedules WHERE id = $1 AND org_id = $2`, [parse(z.string().uuid(), req.params.id), orgIdOf(req)]); if (!r.affectedRows) throw notFound('Schedule');
  ok(res, { deleted: true });
}));
reportsRouter.post('/report-schedules/:id/send', manage, wrap(async (req, res) => {
  const s = await queryOne(`SELECT * FROM report_schedules WHERE id = $1 AND org_id = $2`, [parse(z.string().uuid(), req.params.id), orgIdOf(req)]); if (!s) throw notFound('Schedule');
  ok(res, { sent_to: await sendSchedule(s, new Date(), false) });
}));
async function sendSchedule(s: any, at: Date, advance = true) {
  const org = await queryOne(`SELECT name, timezone FROM organizations WHERE id = $1`, [s.org_id]); const tz = org?.timezone ?? 'Asia/Kolkata';
  const p = periodFor(s.frequency, tz, at); const recips: string[] = typeof s.recipients === 'string' ? JSON.parse(s.recipients) : s.recipients;
  const url = `${appUrl()}/api/engage-report/${reportToken({ s: s.id, o: s.org_id, f: p.from, t: p.to, fm: s.format })}`;
  for (const to of recips) await queueMessage({ orgId: s.org_id, orgName: org?.name ?? 'Robokalam OS', to, subject: `${s.name}: WhatsApp report ${p.from} to ${p.to}`, title: s.name,
    paragraphs: [`Your ${s.frequency} WhatsApp Engage report for ${p.from} to ${p.to} (${s.format.toUpperCase()}) is ready.`, 'The link works for 14 days. Message statuses are as reported by WhatsApp; revenue counts only confirmed payments.'],
    button: { label: 'Download the report', url }, category: 'notification', dedupeKey: `engage-report:${s.id}:${p.from}:${p.to}:${advance ? 'auto' : Date.now()}` });
  await exec(`UPDATE report_schedules SET last_sent_at = NOW(3)${advance ? ', next_at = $2' : ''} WHERE id = $1`, advance ? [s.id, nextRun(s.frequency, tz, at)] : [s.id]);
  return recips;
}
export async function runReportSchedulesOnce(now = new Date()) {
  let sent = 0;
  for (const s of await query(`SELECT * FROM report_schedules WHERE active = TRUE AND next_at <= $1 ORDER BY next_at LIMIT 20`, [now])) {
    try { await sendSchedule(s, now); sent++; } catch (e) { logger.warn({ err: e, schedule: s.id }, 'scheduled report not sent'); }
  }
  return sent;
}
let timer: NodeJS.Timeout | null = null;
export function startReportWorker() { if (!timer) timer = setInterval(() => { void runReportSchedulesOnce().then(() => beat('reports')).catch((e) => logger.warn({ err: e }, 'report pass failed')); }, 10 * 60_000); }
export function stopReportWorker() { if (timer) clearInterval(timer); timer = null; }
