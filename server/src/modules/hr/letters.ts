import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { randomToken, sha256 } from '../../lib/security.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { placeBytes, sha256 as fileSha } from '../files/store.js';
import { FONT } from '../fees/receipt.js';
import { act, hrPeople, settingsOf, tell, today } from './common.js';

/**
 * Phase 57, item 12: letters from templates, signed online.
 * HR keeps templates with {{placeholders}} (a starter set is added the first time; every word can be changed). A letter is filled in for an
 * employee or a candidate, frozen (its text and a SHA-256 of it are kept) and issued as a PDF. A letter that needs a signature is signed by
 *  - an employee inside OS while signed in (typed name + tick), or
 *  - a candidate through a private link with a one-time code e-mailed to them (same pattern as school programmes).
 * The time, IP address, browser and the text fingerprint are kept and printed on the signed copy.
 * Mounted at /api/hr/letters; the candidate's page at /api/public/hr-letter/:token.
 */
export const lettersRouter = Router();
lettersRouter.use(requireOrg);
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage'); const self = requirePerm('hr:self');

export const LETTER_KINDS = ['offer', 'appointment', 'salary_certificate', 'experience', 'relieving', 'address_proof', 'increment', 'confirmation', 'other'] as const;
export const KIND_LABEL: Record<(typeof LETTER_KINDS)[number], string> = { offer: 'Offer letter', appointment: 'Appointment letter', salary_certificate: 'Salary certificate', experience: 'Experience letter',
  relieving: 'Relieving letter', address_proof: 'Address proof letter', increment: 'Increment letter', confirmation: 'Confirmation letter', other: 'Letter' };
/** Which letter kind answers a document request. */
export const KIND_FOR_DOC: Record<string, (typeof LETTER_KINDS)[number]> = { 'Experience letter': 'experience', 'Salary certificate': 'salary_certificate', 'Relieving letter': 'relieving',
  'Address proof letter': 'address_proof', 'Employment verification letter': 'experience', 'Offer letter copy': 'offer' };

/** A starter set, written plainly. HR should read and adapt them (and have anything legal checked) before use. */
const STARTERS: { kind: (typeof LETTER_KINDS)[number]; name: string; sign: boolean; body: string }[] = [
  { kind: 'offer', name: 'Offer letter', sign: true, body: `Dear {{name}},

We are pleased to offer you the position of {{designation}} in the {{department}} team at {{company}}.

Your monthly salary will be: basic ₹{{basic}}, house rent allowance ₹{{hra}} and other allowances ₹{{allowances}}, a total of ₹{{gross_monthly}} a month (₹{{gross_yearly}} a year), before deductions required by law.

Your expected joining date is {{join_date}}. Please bring your identity proof, address proof, educational certificates and a cancelled cheque or bank details on your first day.

This offer depends on the details you gave us being correct. Please sign this letter to accept it.

We look forward to working with you.

For {{company}}` },
  { kind: 'appointment', name: 'Appointment letter', sign: true, body: `Dear {{name}},

Further to your acceptance of our offer, you are appointed as {{designation}} in the {{department}} team at {{company}} from {{join_date}}. Your employee code is {{employee_code}}.

You will report to {{manager}}. Your working hours are {{shift}}, and your weekly off days are as set by HR.

Your salary is ₹{{gross_monthly}} a month as set out in your offer letter. Leave, attendance and other policies are as published in HRMS SJ and may be updated from time to time.

Please sign this letter to confirm that you accept these terms.

For {{company}}` },
  { kind: 'salary_certificate', name: 'Salary certificate', sign: false, body: `TO WHOM IT MAY CONCERN

This is to certify that {{name}} (employee code {{employee_code}}) has been working with {{company}} as {{designation}} since {{join_date}}.

Their current monthly gross salary is ₹{{gross_monthly}} (basic ₹{{basic}}, house rent allowance ₹{{hra}}, other allowances ₹{{allowances}}).

This certificate is issued at their request{{purpose_text}}.

For {{company}}` },
  { kind: 'experience', name: 'Experience letter', sign: false, body: `TO WHOM IT MAY CONCERN

This is to certify that {{name}} worked with {{company}} as {{designation}} in the {{department}} team from {{join_date}} to {{exit_date}}.

During this time we found them sincere and hard-working. We wish them the very best.

For {{company}}` },
  { kind: 'relieving', name: 'Relieving letter', sign: false, body: `Dear {{name}},

This is to confirm that you have been relieved of your duties as {{designation}} at {{company}} at the close of working hours on {{exit_date}}. You joined us on {{join_date}}.

Your full and final settlement has been completed. Thank you for your contribution, and we wish you success in the future.

For {{company}}` },
  { kind: 'address_proof', name: 'Address proof letter', sign: false, body: `TO WHOM IT MAY CONCERN

This is to certify that {{name}} (employee code {{employee_code}}) is employed with {{company}} as {{designation}} since {{join_date}}. As per our records, their residential address is:

{{address}}

This letter is issued at their request.

For {{company}}` },
  { kind: 'increment', name: 'Increment letter', sign: false, body: `Dear {{name}},

We are happy to inform you that your salary has been revised with effect from {{effective_from}}. Your new monthly salary is: basic ₹{{basic}}, house rent allowance ₹{{hra}} and other allowances ₹{{allowances}}, a total of ₹{{gross_monthly}} a month.

Thank you for your work. We look forward to your continued contribution.

For {{company}}` },
];

export async function ensureTemplates(orgId: string) {
  if (await queryOne(`SELECT 1 AS x FROM hr_letter_templates WHERE org_id = $1 LIMIT 1`, [orgId])) return;
  for (const t of STARTERS) await exec(`INSERT INTO hr_letter_templates (id, org_id, kind, name, body, needs_signature) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, t.kind, t.name, t.body, t.sign]);
}

const inr = (paise: number) => (paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
export const fmtDate = (v: unknown) => { if (!v) return ''; const s = String(v instanceof Date ? v.toISOString() : v).slice(0, 10); const d = new Date(`${s}T00:00:00Z`); return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); };

/** Everything a template can use for an employee or a candidate. */
export async function letterValues(orgId: string, who: { user_id?: string | null; candidate_id?: string | null }) {
  const s = await settingsOf(orgId); const org = await queryOne(`SELECT name FROM organizations WHERE id = $1`, [orgId]);
  const base: Record<string, string> = { company: s.company_name || org?.name || '', company_address: s.company_address ?? '', date: fmtDate(await today(orgId)), purpose_text: '' };
  if (who.user_id) {
    const e = await queryOne(`SELECT e.*, u.full_name, u.email, m.full_name AS manager_name FROM hr_employees e JOIN users u ON u.id = e.user_id LEFT JOIN users m ON m.id = e.reporting_manager_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, who.user_id]);
    if (!e) throw notFound('Employee profile');
    const gross = Number(e.basic_paise) + Number(e.hra_paise) + Number(e.allowances_paise);
    return { ...base, name: e.full_name, email: e.email, employee_code: e.employee_code, designation: e.designation ?? '', department: e.department ?? '', join_date: fmtDate(e.join_date), exit_date: fmtDate(e.exit_date),
      manager: e.manager_name ?? 'your reporting manager', address: e.address ?? '', shift: `${String(e.shift_start).slice(0, 5)} to ${String(e.shift_end).slice(0, 5)}`,
      basic: inr(Number(e.basic_paise)), hra: inr(Number(e.hra_paise)), allowances: inr(Number(e.allowances_paise)), gross_monthly: inr(gross), gross_yearly: inr(gross * 12) } as Record<string, string>;
  }
  const c = await queryOne(`SELECT c.*, j.title AS job_title, j.department AS job_department FROM hr_candidates c JOIN hr_jobs j ON j.id = c.job_id WHERE c.org_id = $1 AND c.id = $2`, [orgId, who.candidate_id]);
  if (!c) throw notFound('Candidate');
  const basic = Number(c.offer_basic_paise ?? 0); const hra = Number(c.offer_hra_paise ?? 0); const al = Number(c.offer_allow_paise ?? 0);
  return { ...base, name: c.full_name, email: c.email ?? '', designation: c.job_title, department: c.job_department ?? '', join_date: fmtDate(c.offer_join_date),
    basic: inr(basic), hra: inr(hra), allowances: inr(al), gross_monthly: inr(basic + hra + al), gross_yearly: inr((basic + hra + al) * 12) } as Record<string, string>;
}
/** Fill a template. Placeholders still empty are listed so HR can type them in. */
export function fill(body: string, values: Record<string, string>) {
  const missing = new Set<string>();
  const text = body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => { const v = values[k]; if (v == null || v === '') { if (k !== 'purpose_text') missing.add(k); return ''; } return v; });
  return { text, missing: [...missing] };
}

// ------------------------------------------------------------------ PDF
function pdfDoc(title: string) {
  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: title } });
  doc.registerFont('R', FONT.r); doc.registerFont('B', FONT.b);
  const chunks: Buffer[] = []; doc.on('data', (c) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  return { doc, done };
}
export async function letterPdf(orgId: string, l: { title: string; body: string; body_sha256: string; signed_name?: string | null; signed_at?: Date | string | null; signed_ip?: string | null; via?: string }) {
  const s = await settingsOf(orgId); const org = await queryOne(`SELECT name FROM organizations WHERE id = $1`, [orgId]);
  const { doc, done } = pdfDoc(l.title);
  doc.fillColor('#E8352A').font('B').fontSize(16).text(s.company_name || org?.name || '');
  const contact = [s.company_address, s.company_phone, s.company_email, s.company_website].filter(Boolean).join(' · ');
  if (contact) doc.fillColor('#555').font('R').fontSize(9).text(contact);
  doc.moveDown(0.4).strokeColor('#E8352A').lineWidth(1).moveTo(56, doc.y).lineTo(539, doc.y).stroke();
  doc.moveDown(1).fillColor('#111').font('B').fontSize(13).text(l.title);
  doc.moveDown(0.8).font('R').fontSize(11).fillColor('#222').text(l.body, { lineGap: 3 });
  if (l.signed_name && l.signed_at) {
    doc.moveDown(1.5).font('B').fontSize(11).fillColor('#111').text('Accepted and signed');
    doc.font('R').fontSize(9.5).fillColor('#333').text([
      `By: ${l.signed_name}`,
      `On: ${new Date(l.signed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'long', timeStyle: 'short' })} (India time)`,
      l.via ?? '', `From IP address ${l.signed_ip ?? 'unknown'}`, `Text fingerprint (SHA-256): ${l.body_sha256}`,
    ].filter(Boolean).join('\n'), { lineGap: 2 });
  } else doc.moveDown(2).font('R').fontSize(8.5).fillColor('#777').text(`Issued electronically through HRMS SJ. Text fingerprint (SHA-256): ${l.body_sha256}`);
  doc.end(); return done;
}
/** Save generated bytes in the files store as an HR document of the owner (an employee's user id, or a candidate id). */
export async function storeGenerated(orgId: string, ownerId: string, name: string, buf: Buffer, uploaderId: string | null, db?: Db, mime = 'application/pdf') {
  const id = newId(); const at = await placeBytes(orgId, 'files', id, buf, mime);
  await exec(`INSERT INTO files (id, org_id, uploader_user_id, original_name, mime_type, size_bytes, sha256, data, storage, storage_key, owner_type, owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'hr_document',$11)`,
    [id, orgId, uploaderId, name.slice(0, 200), mime, buf.length, fileSha(buf), at.data, at.storage, at.storage_key, ownerId], db);
  return id;
}

// ------------------------------------------------------------------ templates
const tplBody = z.object({ kind: z.enum(LETTER_KINDS), name: z.string().trim().min(2).max(120), body: z.string().trim().min(20).max(20000), needs_signature: z.boolean().default(false), active: z.boolean().default(true) });
lettersRouter.get('/templates', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); await ensureTemplates(orgId);
  ok(res, { templates: await query(`SELECT id, kind, name, body, needs_signature, active, updated_at FROM hr_letter_templates WHERE org_id = $1 ORDER BY active DESC, kind, name`, [orgId]),
    placeholders: ['company', 'company_address', 'date', 'name', 'email', 'employee_code', 'designation', 'department', 'join_date', 'exit_date', 'manager', 'address', 'shift', 'basic', 'hra', 'allowances', 'gross_monthly', 'gross_yearly', 'purpose_text', 'effective_from'],
    note: 'These starter letters are plain examples. Read them and change them to match your policies; have offer and appointment letters checked by your adviser.' });
}));
lettersRouter.post('/templates', manage, wrap(async (req, res) => {
  const b = parse(tplBody, req.body); const id = newId(); const orgId = orgIdOf(req);
  await exec(`INSERT INTO hr_letter_templates (id, org_id, kind, name, body, needs_signature, active) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, b.kind, b.name, b.body, b.needs_signature, b.active]);
  await audit({ orgId, actor: req.user, action: 'hr.letter_template_added', entityType: 'hr_letter_template', entityId: id, next: { kind: b.kind, name: b.name }, req });
  ok(res, { id }, undefined, 201);
}));
lettersRouter.put('/templates/:id', manage, wrap(async (req, res) => {
  const b = parse(tplBody, req.body); const orgId = orgIdOf(req);
  const r: any = await exec(`UPDATE hr_letter_templates SET kind = $3, name = $4, body = $5, needs_signature = $6, active = $7 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId, b.kind, b.name, b.body, b.needs_signature, b.active]);
  if (!r.affectedRows) throw notFound('Template');
  await audit({ orgId, actor: req.user, action: 'hr.letter_template_changed', entityType: 'hr_letter_template', entityId: String(req.params.id), next: { kind: b.kind, name: b.name }, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ letters
const who = z.object({ user_id: uuid.nullish(), candidate_id: uuid.nullish() }).refine((w) => !!w.user_id !== !!w.candidate_id, 'Choose an employee or a candidate.');
const issueBody = z.object({ template_id: uuid, values: z.record(z.string(), z.string().max(2000)).default({}), title: z.string().trim().max(160).nullish(), doc_request_id: uuid.nullish() }).and(who);
async function prepare(orgId: string, b: z.infer<typeof issueBody>) {
  const t = await queryOne(`SELECT * FROM hr_letter_templates WHERE id = $1 AND org_id = $2 AND active = TRUE`, [b.template_id, orgId]); if (!t) throw notFound('Template');
  const vals = { ...(await letterValues(orgId, b)), ...Object.fromEntries(Object.entries(b.values).map(([k, v]) => [k, String(v).trim()])) };
  if (vals.purpose && !vals.purpose_text) vals.purpose_text = ` for ${vals.purpose}`;
  return { t, ...fill(t.body, vals) };
}
lettersRouter.get('/', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const q = parse(z.object({ user_id: uuid.optional(), candidate_id: uuid.optional() }), req.query);
  ok(res, await query(`SELECT l.id, l.user_id, l.candidate_id, l.kind, l.title, l.status, l.needs_signature, l.signed_name, l.signed_at, l.file_id, l.created_at, COALESCE(u.full_name, c.full_name) AS person
     FROM hr_letters l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN hr_candidates c ON c.id = l.candidate_id
     WHERE l.org_id = $1 ${q.user_id ? 'AND l.user_id = $2' : q.candidate_id ? 'AND l.candidate_id = $2' : ''} ORDER BY l.created_at DESC LIMIT 300`, [orgId, ...(q.user_id ? [q.user_id] : q.candidate_id ? [q.candidate_id] : [])]));
}));
lettersRouter.post('/preview', read, wrap(async (req, res) => {
  const b = parse(issueBody, req.body); const p = await prepare(orgIdOf(req), b);
  ok(res, { title: b.title || p.t.name, text: p.text, missing: p.missing, needs_signature: !!p.t.needs_signature });
}));
/** Issue a letter: freeze the text, make the PDF, file it under the person's documents, and ask for a signature if the template needs one. */
lettersRouter.post('/', manage, wrap(async (req, res) => {
  const b = parse(issueBody, req.body); const orgId = orgIdOf(req); const p = await prepare(orgId, b);
  if (p.missing.length) throw badRequest(`Fill in: ${p.missing.join(', ')}.`, { missing: p.missing });
  if (p.t.kind === 'offer' && b.candidate_id) {     // phase 60: offers may need an owner/admin approval first
    const { offerCleared } = await import('./hiring.js'); const c = await queryOne(`SELECT id, offer_status FROM hr_candidates WHERE id = $1 AND org_id = $2`, [b.candidate_id, orgId]);
    if (c) await offerCleared(req, orgId, c);
  }
  const out = await issueLetter(req, orgId, { kind: p.t.kind, title: b.title || p.t.name, text: p.text, template_id: p.t.id, needs_signature: !!p.t.needs_signature, user_id: b.user_id ?? null, candidate_id: b.candidate_id ?? null, doc_request_id: b.doc_request_id ?? null });
  ok(res, out, undefined, 201);
}));
export async function issueLetter(req: Request, orgId: string, l: { kind: string; title: string; text: string; template_id: string | null; needs_signature: boolean; user_id: string | null; candidate_id: string | null; doc_request_id?: string | null }) {
  const id = newId(); const hash = sha256(l.text); const actor = req.user!.id;
  let link: string | null = null; let token: string | null = null;
  if (l.candidate_id && l.needs_signature) token = randomToken(24);
  await tx(async (db) => {
    if (l.doc_request_id) {
      const r = await queryOne(`SELECT * FROM hr_doc_requests WHERE id = $1 AND org_id = $2 FOR UPDATE`, [l.doc_request_id, orgId], db);
      if (!r || r.user_id !== l.user_id) throw notFound('Document request'); if (!['pending', 'approved'].includes(r.status)) throw conflict('This request is closed.', 'DECIDED');
    }
    const pdf = await letterPdf(orgId, { title: l.title, body: l.text, body_sha256: hash });
    const fileId = await storeGenerated(orgId, (l.user_id ?? l.candidate_id)!, `${l.title}.pdf`, pdf, actor, db);
    await exec(`INSERT INTO hr_letters (id, org_id, user_id, candidate_id, template_id, kind, title, body, body_sha256, needs_signature, sign_token_hash, sign_expires_at, file_id, doc_request_id, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, ${token ? 'DATE_ADD(NOW(3), INTERVAL 30 DAY)' : 'NULL'}, $12,$13,$14)`,
      [id, orgId, l.user_id, l.candidate_id, l.template_id, l.kind, l.title, l.text, hash, l.needs_signature, token ? sha256(token) : null, fileId, l.doc_request_id ?? null, actor], db);
    if (l.user_id) {
      await exec(`INSERT INTO hr_documents (id, org_id, user_id, category, file_id, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)`, [newId(), orgId, l.user_id, l.title.slice(0, 40), fileId, actor], db);
      await act(orgId, l.user_id, actor, 'letter_issued', `${l.title}${l.needs_signature ? ' (to sign)' : ''}`, db);
      if (l.doc_request_id) await exec(`UPDATE hr_doc_requests SET status = 'issued', file_id = $2, decided_by = $3, decided_at = NOW(3) WHERE id = $1`, [l.doc_request_id, fileId, actor], db);
    }
  });
  if (l.user_id) await tell(orgId, [l.user_id], l.needs_signature ? `Please sign: ${l.title}` : `Your ${l.title} is ready`, l.needs_signature ? 'Open HRMS SJ → My documents to read and sign it.' : 'Download it under HRMS SJ → My documents.', '/hrms/me/documents');
  if (token) {
    link = `${appUrl()}/hr-letter/${token}`;
    const c = await queryOne(`SELECT full_name, email FROM hr_candidates WHERE id = $1`, [l.candidate_id]);
    const { isConfigured } = await import('../email/provider.js');
    if (c?.email && isConfigured()) {
      const s = await settingsOf(orgId); const org = await queryOne(`SELECT name FROM organizations WHERE id = $1`, [orgId]); const { queueMessage } = await import('../email/outbox.js');
      await queueMessage({ orgId, orgName: s.company_name || org?.name, to: c.email, toName: c.full_name, subject: `${l.title} from ${s.company_name || org?.name}`, category: 'transactional',
        title: l.title, paragraphs: [`Dear ${c.full_name},`, `Please read your ${l.title.toLowerCase()} and sign it online. The link works for 30 days.`], button: { label: 'Read and sign', url: link } });
    }
  }
  await audit({ orgId, actor: req.user, action: 'hr.letter_issued', entityType: 'hr_letter', entityId: id, next: { title: l.title, user_id: l.user_id, candidate_id: l.candidate_id, sha256: hash }, req });
  return { id, link, note: link ? 'The signing link was e-mailed to the candidate if e-mail is set up. You can also copy it from here; it is shown only now.' : null };
}
lettersRouter.post('/:id/withdraw', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const r: any = await exec(`UPDATE hr_letters SET status = 'withdrawn', sign_token_hash = NULL WHERE id = $1 AND org_id = $2 AND status = 'issued'`, [parse(uuid, req.params.id), orgId]);
  if (!r.affectedRows) throw conflict('Only a letter that is not signed yet can be withdrawn.', 'NOT_ISSUED'); ok(res, { saved: true });
}));

// ------------------------------------------------------------------ the employee signs inside OS
lettersRouter.get('/mine/list', self, wrap(async (req, res) => {
  ok(res, await query(`SELECT id, kind, title, body, body_sha256, needs_signature, status, signed_name, signed_at, file_id, created_at FROM hr_letters WHERE org_id = $1 AND user_id = $2 AND status <> 'withdrawn' ORDER BY created_at DESC LIMIT 100`, [orgIdOf(req), req.user!.id]));
}));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z\u0900-\u0DFF]+/g, '');
lettersRouter.post('/mine/:id/sign', self, limit('signing', 10), wrap(async (req, res) => {
  const b = parse(z.object({ signed_name: z.string().trim().min(2).max(120), agree: z.literal(true, { message: 'Tick the box to agree.' }), body_sha256: z.string().length(64) }), req.body);
  const orgId = orgIdOf(req); let l: any;
  await tx(async (db) => {
    l = await queryOne(`SELECT l.*, u.full_name FROM hr_letters l JOIN users u ON u.id = l.user_id WHERE l.id = $1 AND l.org_id = $2 AND l.user_id = $3 FOR UPDATE`, [parse(uuid, req.params.id), orgId, req.user!.id], db);
    if (!l) throw notFound('Letter'); if (!l.needs_signature) throw badRequest('This letter does not need a signature.');
    if (l.status !== 'issued') throw conflict('This letter is already signed or closed.', 'NOT_ISSUED');
    if (b.body_sha256 !== l.body_sha256) throw conflict('The letter changed after you opened it. Reload and read it again.', 'TEXT_CHANGED');
    if (norm(b.signed_name) !== norm(l.full_name)) throw badRequest(`Type your name as it is on your account: ${l.full_name}.`);
    const at = new Date(); const ip = req.ip ?? null;
    const pdf = await letterPdf(orgId, { title: l.title, body: l.body, body_sha256: l.body_sha256, signed_name: b.signed_name, signed_at: at, signed_ip: ip, via: 'Signed while signed in to Robokalam OS' });
    const fileId = await storeGenerated(orgId, l.user_id, `${l.title} (signed).pdf`, pdf, req.user!.id, db);
    await exec(`UPDATE hr_letters SET status = 'signed', signed_name = $2, signed_at = $3, signed_ip = $4, signed_ua = $5, file_id = $6 WHERE id = $1`, [l.id, b.signed_name, at, ip, req.get('user-agent')?.slice(0, 300) ?? null, fileId], db);
    await exec(`UPDATE hr_documents SET file_id = $3, category = $4 WHERE org_id = $1 AND file_id = $2`, [orgId, l.file_id, fileId, `${l.title} (signed)`.slice(0, 40)], db);
    await act(orgId, l.user_id, req.user!.id, 'letter_signed', l.title, db);
  });
  await tell(orgId, [l.created_by], `${l.full_name} signed: ${l.title}`, null, `/hrms/employees/${l.user_id}`);
  await audit({ orgId, actor: req.user, action: 'hr.letter_signed', entityType: 'hr_letter', entityId: l.id, next: { sha256: l.body_sha256 }, req });
  ok(res, { signed: true });
}));
lettersRouter.post('/mine/:id/decline', self, wrap(async (req, res) => {
  const b = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body); const orgId = orgIdOf(req);
  const l = await queryOne(`SELECT * FROM hr_letters WHERE id = $1 AND org_id = $2 AND user_id = $3 AND status = 'issued' AND needs_signature = TRUE`, [parse(uuid, req.params.id), orgId, req.user!.id]); if (!l) throw notFound('Letter to sign');
  await exec(`UPDATE hr_letters SET status = 'declined' WHERE id = $1`, [l.id]); await act(orgId, l.user_id, req.user!.id, 'letter_declined', `${l.title}: ${b.reason}`);
  await tell(orgId, [l.created_by, ...(await hrPeople(orgId))].filter((x, i, a) => a.indexOf(x) === i), `A letter was declined: ${l.title}`, b.reason, `/hrms/employees/${l.user_id}`);
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ the candidate signs through a link
export const publicHrLetters = Router();
const expired = new AppError(404, 'NOT_FOUND', 'This link is not valid any more. Ask the company to send it again.');
async function byToken(token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const l = await queryOne(`SELECT l.*, c.full_name AS cand_name, c.email AS cand_email, o.name AS org_name FROM hr_letters l JOIN hr_candidates c ON c.id = l.candidate_id JOIN organizations o ON o.id = l.org_id WHERE l.sign_token_hash = $1`, [sha256(token)]);
  if (!l) return null; return l;
}
const maskEmail = (e: string) => e.replace(/^(.)(.*)(@.*)$/, (_, a, m, d) => `${a}${'•'.repeat(Math.min(m.length, 6))}${d}`);
publicHrLetters.get('/hr-letter/:token', limit('letter page', 60), wrap(async (req, res) => {
  const l = await byToken(String(req.params.token)); if (!l) throw expired;
  if (l.status === 'issued' && (!l.sign_expires_at || new Date(l.sign_expires_at) < new Date())) throw expired;
  const s = await settingsOf(l.org_id);
  ok(res, { company: s.company_name || l.org_name, title: l.title, body: l.body, body_sha256: l.body_sha256, name: l.cand_name, status: l.status, code_goes_to: l.cand_email ? maskEmail(l.cand_email) : null,
    signed: l.signed_at ? { at: l.signed_at, name: l.signed_name } : null });
}));
const CODE_MIN = 10;
publicHrLetters.post('/hr-letter/:token/code', limit('signing code', 5), wrap(async (req, res) => {
  const l = await byToken(String(req.params.token)); if (!l) throw expired;
  if (l.status !== 'issued') throw conflict('This letter is already signed or closed.', 'NOT_ISSUED');
  if (!l.sign_expires_at || new Date(l.sign_expires_at) < new Date()) throw expired;
  const { isConfigured } = await import('../email/provider.js');
  if (!l.cand_email || !isConfigured()) throw new AppError(409, 'NO_CHANNEL', 'The code cannot be e-mailed (no e-mail address or e-mail is not set up). Ask the company to help.');
  const recent = Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_sign_codes WHERE letter_id = $1 AND created_at > DATE_SUB(NOW(3), INTERVAL 15 MINUTE)`, [l.id]))?.n ?? 0);
  if (recent >= 3) throw new AppError(429, 'RATE_LIMITED', 'Three codes were sent in the last 15 minutes. Please wait, then try again.');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'); const cid = newId();
  const s = await settingsOf(l.org_id); const { queueMessage } = await import('../email/outbox.js');
  await queueMessage({ orgId: l.org_id, orgName: s.company_name || l.org_name, to: l.cand_email, toName: l.cand_name, subject: `Your signing code: ${code}`, category: 'transactional',
    paragraphs: [`Your code to sign "${l.title}" is ${code}. It works for ${CODE_MIN} minutes.`, 'If you did not ask for it, ignore this e-mail.'] });
  await exec(`INSERT INTO hr_sign_codes (id, letter_id, code_hash, expires_at) VALUES ($1,$2,$3, DATE_ADD(NOW(3), INTERVAL ${CODE_MIN} MINUTE))`, [cid, l.id, sha256(`${cid}:${code}`)]);
  ok(res, { sent_to: maskEmail(l.cand_email) });
}));
publicHrLetters.post('/hr-letter/:token', limit('signing', 10), wrap(async (req, res) => {
  const b = parse(z.object({ signed_name: z.string().trim().min(2).max(120), code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.'), agree: z.literal(true, { message: 'Tick the box to agree.' }), body_sha256: z.string().length(64) }), req.body);
  const t = await byToken(String(req.params.token)); if (!t) throw expired; let l: any; let wrongCode: string | null = null;
  await tx(async (db) => {
    l = await queryOne(`SELECT * FROM hr_letters WHERE id = $1 FOR UPDATE`, [t.id], db);
    if (l.status !== 'issued') throw conflict('This letter is already signed or closed.', 'NOT_ISSUED');
    if (!l.sign_expires_at || new Date(l.sign_expires_at) < new Date()) throw expired;
    if (b.body_sha256 !== l.body_sha256) throw conflict('The letter changed after you opened it. Reload and read it again.', 'TEXT_CHANGED');
    const c = await queryOne(`SELECT id, code_hash, attempts FROM hr_sign_codes WHERE letter_id = $1 AND used_at IS NULL AND expires_at > NOW(3) ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [l.id], db);
    if (!c) throw badRequest('Ask for a new code: the last one has expired.');
    if (c.attempts >= 5) throw badRequest('Too many wrong tries. Ask for a new code.');
    const want = Buffer.from(c.code_hash); const got = Buffer.from(sha256(`${c.id}:${b.code}`));
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) { wrongCode = c.id; return; }      // counted after the transaction, so the count is kept
    await exec(`UPDATE hr_sign_codes SET used_at = NOW(3) WHERE id = $1`, [c.id], db);
    const at = new Date(); const ip = req.ip ?? null;
    const pdf = await letterPdf(l.org_id, { title: l.title, body: l.body, body_sha256: l.body_sha256, signed_name: b.signed_name, signed_at: at, signed_ip: ip, via: `Confirmed with a one-time code sent to ${maskEmail(t.cand_email)}` });
    const fileId = await storeGenerated(l.org_id, l.candidate_id, `${l.title} (signed).pdf`, pdf, l.created_by, db);   // files need an uploader: the HR person who sent it
    await exec(`UPDATE hr_letters SET status = 'signed', signed_name = $2, signed_at = $3, signed_ip = $4, signed_ua = $5, file_id = $6 WHERE id = $1`, [l.id, b.signed_name, at, ip, req.get('user-agent')?.slice(0, 300) ?? null, fileId], db);
  });
  if (wrongCode) { await exec(`UPDATE hr_sign_codes SET attempts = attempts + 1 WHERE id = $1`, [wrongCode]); throw badRequest('That code is not right.'); }
  await tell(l.org_id, [l.created_by], `${t.cand_name} signed: ${l.title}`, 'Open Hiring to complete the hire.', '/hrms/hiring');
  await audit({ orgId: l.org_id, action: 'hr.letter_signed', entityType: 'hr_letter', entityId: l.id, next: { by: b.signed_name, sha256: l.body_sha256 }, req });
  ok(res, { signed: true });
}));
publicHrLetters.post('/hr-letter/:token/decline', limit('signing', 10), wrap(async (req, res) => {
  const t = await byToken(String(req.params.token)); if (!t) throw expired; if (t.status !== 'issued') throw conflict('This letter is already signed or closed.', 'NOT_ISSUED');
  await exec(`UPDATE hr_letters SET status = 'declined' WHERE id = $1`, [t.id]);
  await tell(t.org_id, [t.created_by], `${t.cand_name} declined: ${t.title}`, null, '/hrms/hiring');
  ok(res, { saved: true });
}));
publicHrLetters.get('/hr-letter/:token/pdf', limit('signed copy', 20), wrap(async (req, res) => {
  const t = await byToken(String(req.params.token)); if (!t) throw expired;
  const f = await queryOne(`SELECT data, storage_key, storage, original_name FROM files WHERE id = $1`, [t.file_id]); const { bytesOf } = await import('../files/store.js');
  const buf = f ? await bytesOf(f) : null; if (!buf) throw notFound('Letter');
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="letter.pdf"`, 'Cache-Control': 'private, no-store' }).send(buf);
}));
