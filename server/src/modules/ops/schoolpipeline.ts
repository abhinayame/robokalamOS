import crypto from 'node:crypto';
import { Router } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { randomToken, sha256 } from '../../lib/security.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';
import { rupees } from '../fees/money.js';

/**
 * Phase 55, schools:
 *  4. A sales pipeline on the existing school records (no second list): stage, value, owner, next follow-up. A workshop or a signed
 *     programme moves the school along by itself; staff move it by hand otherwise. Follow-ups due today notify the owner.
 *  3. A yearly programme is signed online: the school opens a link, reads the exact terms (frozen when sent), and signs with its name
 *     and a one-time code sent to the school's contact on file (e-mail, or WhatsApp with the organization's approved code template).
 *     The time, IP address, browser and a SHA-256 of the terms are kept; the signed copy is a PDF either side can download.
 */
export const schoolPipeline = Router(); // mounted at /api/ops
schoolPipeline.use(requireOrg);
const read = requireAnyPerm('partner:manage', 'ops:read', 'crm:read'); const manage = requirePerm('partner:manage');
export const STAGES = ['prospect', 'contacted', 'workshop', 'proposal', 'contract', 'lost'] as const;
const ORDER: Record<string, number> = { prospect: 0, contacted: 1, workshop: 2, proposal: 3, contract: 4 };
const d10 = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const money = (p: unknown) => (p == null ? null : (Number(p) / 100).toFixed(2));

// ------------------------------------------------------------------ 4. pipeline
/** Moves a school forward (never back); a school marked lost comes back when it books a workshop or signs. */
export async function advanceStage(orgId: string, partnerId: string, to: 'workshop' | 'contract') {
  const p = await queryOne(`SELECT stage FROM demo_partners WHERE id = $1 AND org_id = $2`, [partnerId, orgId]);
  if (!p) return;
  if (p.stage === 'lost' || (ORDER[p.stage] ?? 0) < ORDER[to]!) await exec(`UPDATE demo_partners SET stage = $3, stage_changed_at = NOW(3), lost_reason = NULL WHERE id = $1 AND org_id = $2`, [partnerId, orgId, to]);
}
schoolPipeline.get('/school-pipeline', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT p.id, p.name, p.contact_name, p.contact_phone, p.contact_email, p.stage, p.stage_changed_at, p.deal_value_paise, p.owner_user_id, u.full_name AS owner_name,
      p.next_followup_on, p.lost_reason, p.pipeline_note, p.active,
      (SELECT MAX(w.workshop_date) FROM school_workshops w WHERE w.partner_id = p.id AND w.status <> 'cancelled') AS last_workshop,
      (SELECT COUNT(*) FROM partner_agreements a WHERE a.partner_id = p.id AND a.status = 'active') AS programmes,
      (SELECT COALESCE(SUM(a.students * a.rate_paise * CASE a.billing WHEN 'monthly' THEN 12 WHEN 'term' THEN 3 ELSE 1 END), 0) FROM partner_agreements a WHERE a.partner_id = p.id AND a.status = 'active') AS contract_year_paise
    FROM demo_partners p LEFT JOIN users u ON u.id = p.owner_user_id WHERE p.org_id = $1 AND p.active = TRUE ORDER BY p.next_followup_on IS NULL, p.next_followup_on, p.name`, [orgId]);
  const today = new Date().toISOString().slice(0, 10);
  const schools = rows.map((r: any) => ({ ...r, stage_changed_at: r.stage_changed_at, next_followup_on: d10(r.next_followup_on), last_workshop: d10(r.last_workshop), programmes: Number(r.programmes),
    deal_value: money(r.deal_value_paise), contract_year: money(r.contract_year_paise), deal_value_paise: undefined, contract_year_paise: undefined,
    followup_due: !!r.next_followup_on && d10(r.next_followup_on)! <= today && r.stage !== 'lost' && r.stage !== 'contract' }));
  const stages = STAGES.map((s) => { const in_ = schools.filter((x: any) => x.stage === s);
    return { stage: s, count: in_.length, value: (in_.reduce((a: number, x: any) => a + Number(s === 'contract' ? x.contract_year ?? 0 : x.deal_value ?? 0), 0)).toFixed(2) }; });
  const team = await query(`SELECT DISTINCT u.id, u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions pm ON pm.id = rp.permission_id
      WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND pm.code IN ('partner:manage','crm:manage') ORDER BY u.full_name`, [orgId]);
  ok(res, { stages, schools, team, followups_due: schools.filter((s: any) => s.followup_due).length });
}));
schoolPipeline.put('/school-pipeline/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const b = parse(z.object({ stage: z.enum(STAGES).optional(), deal_value: z.number().min(0).max(100_000_000).nullish(), owner_user_id: uuid.nullish(),
    next_followup_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), lost_reason: z.string().trim().max(300).nullish(), pipeline_note: z.string().trim().max(1000).nullish() })
    .refine((x) => x.stage !== 'lost' || !!x.lost_reason, { message: 'Say why the school was lost (it helps next year).', path: ['lost_reason'] }), req.body);
  const p = await queryOne(`SELECT stage FROM demo_partners WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!p) throw notFound('School');
  if (b.owner_user_id && !(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.owner_user_id, orgId]))) throw badRequest('Unknown team member.');
  const sets: string[] = []; const args: unknown[] = [id, orgId];
  const set = (col: string, v: unknown) => { args.push(v); sets.push(`${col} = $${args.length}`); };
  if (b.stage !== undefined && b.stage !== p.stage) { set('stage', b.stage); sets.push('stage_changed_at = NOW(3)'); if (b.stage !== 'lost') set('lost_reason', null); }
  if (b.lost_reason !== undefined && (b.stage ?? p.stage) === 'lost') set('lost_reason', b.lost_reason);
  if (b.deal_value !== undefined) set('deal_value_paise', b.deal_value == null ? null : Math.round(b.deal_value * 100));
  if (b.owner_user_id !== undefined) set('owner_user_id', b.owner_user_id);
  if (b.next_followup_on !== undefined) { set('next_followup_on', b.next_followup_on); set('followup_notified_on', null); }
  if (b.pipeline_note !== undefined) set('pipeline_note', b.pipeline_note);
  if (sets.length) await exec(`UPDATE demo_partners SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2`, args);
  await audit({ orgId, actor: req.user, action: 'school.pipeline_updated', entityType: 'demo_partner', entityId: id, previous: { stage: p.stage }, next: b, req });
  ok(res, { saved: true });
}));
/** Daily: schools whose follow-up is due get one notification to their owner (or to everyone who manages schools when nobody owns it). */
export async function followupRemindersOnce() {
  const rows = await query(`SELECT id, org_id, name, owner_user_id, next_followup_on FROM demo_partners WHERE active = TRUE AND stage NOT IN ('lost','contract') AND next_followup_on IS NOT NULL
      AND next_followup_on <= CURDATE() AND (followup_notified_on IS NULL OR followup_notified_on < CURDATE())`);
  let sent = 0;
  for (const p of rows) {
    const who = p.owner_user_id ? [p.owner_user_id] : (await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions pm ON pm.id = rp.permission_id AND pm.code = 'partner:manage'
        WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL`, [p.org_id])).map((u: any) => u.id);
    await exec(`UPDATE demo_partners SET followup_notified_on = CURDATE() WHERE id = $1`, [p.id]);
    if (who.length) { await tx((db) => notifyUsers(db, { orgId: p.org_id, userIds: who, kind: 'school.followup', title: `📞 Follow up with ${p.name} today`, body: 'From the school pipeline.', link: '/schools-pipeline' })); sent++; }
  }
  return { sent };
}

// ------------------------------------------------------------------ 3. signing online
const BILL: Record<string, string> = { monthly: 'month', term: 'term', annual: 'year' };
const mask = (v: string) => (v.includes('@') ? v.replace(/^(.).*?(@.*)$/, '$1***$2') : `${v.slice(0, 3)}******${v.slice(-4)}`);
const fmtDay = (d: unknown) => new Date(`${d10(d)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
async function agreementFor(orgId: string, id: string) {
  const a = await queryOne(`SELECT a.*, p.name AS school, p.contact_name, p.contact_email, p.contact_phone, p.gstin AS school_gstin, COALESCE(o.gst_legal_name, o.brand_app_name, o.name) AS org_legal,
      COALESCE(o.brand_app_name, o.name) AS org_name, o.brand_color, o.gst_enabled, o.gst_rate, o.wa_otp_template, o.wa_otp_language, o.receipt_tax_id AS org_gstin
    FROM partner_agreements a JOIN demo_partners p ON p.id = a.partner_id JOIN organizations o ON o.id = a.org_id WHERE a.id = $1 AND a.org_id = $2`, [id, orgId]);
  if (!a) throw notFound('Programme'); return a;
}
/** The terms as written from the programme record. Frozen into the agreement when it is sent, so what is signed never changes. */
export function termsText(a: any, extra?: string | null) {
  const per = Number(a.students) * Number(a.rate_paise);
  return [
    `Programme: ${a.title}`,
    `Between ${a.org_legal}${a.org_gstin ? ` (GSTIN ${a.org_gstin})` : ''} and ${a.school}${a.school_gstin ? ` (GSTIN ${a.school_gstin})` : ''}.`,
    `Period: ${fmtDay(a.start_date)} to ${fmtDay(a.end_date)}.`,
    `Students: ${a.students}. Fee: ${rupees(Number(a.rate_paise))} per student per ${BILL[a.billing] ?? a.billing}, that is ${rupees(per)} per ${BILL[a.billing] ?? a.billing}${a.gst_enabled ? `, plus GST at ${Number(a.gst_rate)}%` : ''}.`,
    'Invoices are raised each billing period and are payable by the due date shown on each invoice.',
    ...(a.notes ? [`Notes: ${a.notes}`] : []),
    ...(extra ? [extra] : []),
  ].join('\n');
}
schoolPipeline.post('/agreements/:id/send-for-signing', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const b = parse(z.object({ extra_terms: z.string().trim().max(4000).nullish() }), req.body ?? {});
  const a = await agreementFor(orgId, id);
  if (a.signed_at) throw conflict('This programme is already signed. Make a new programme (Renew) for changed terms.', 'ALREADY_SIGNED');
  if (!a.contact_email && !a.contact_phone) throw badRequest('Add the school\'s contact e-mail or WhatsApp number first (School partners). The signing code goes there.');
  const token = randomToken(32); const terms = termsText(a, b.extra_terms);
  await exec(`UPDATE partner_agreements SET sign_token_hash = $2, sign_sent_at = NOW(3), sign_expires_at = DATE_ADD(NOW(3), INTERVAL 30 DAY), sign_terms = $3, sign_terms_sha256 = $4 WHERE id = $1`,
    [id, sha256(token), terms, sha256(terms)]);
  const url = `${appUrl()}/sign/${token}`;
  let emailed = false;
  const { isConfigured } = await import('../email/provider.js');
  if (a.contact_email && isConfigured()) {
    const { queueMessage } = await import('../email/outbox.js');
    await queueMessage({ orgId, orgName: a.org_name, color: a.brand_color ?? undefined, to: a.contact_email, toName: a.contact_name, subject: `Please sign: ${a.title}`, category: 'transactional',
      paragraphs: [`${a.org_name} has sent the programme "${a.title}" for ${a.school} to sign online.`, 'Read the terms, then sign with your name and a one-time code. The link works for 30 days.'], button: { label: 'Read and sign', url } });
    emailed = true;
  }
  await audit({ orgId, actor: req.user, action: 'agreement.sent_for_signing', entityType: 'partner_agreement', entityId: id, next: { terms_sha256: sha256(terms) }, req });
  ok(res, { url, emailed, message: `Please read and sign the programme "${a.title}" for ${a.school}: ${url}` });
}));
async function byToken(token: string) {
  if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) return null;
  return queryOne(`SELECT a.id, a.org_id FROM partner_agreements a WHERE a.sign_token_hash = $1`, [sha256(token)]);
}
export const publicSign = Router(); // mounted at /api/public
const expired = new AppError(404, 'NOT_FOUND', 'This signing link is not valid any more. Ask the team for a new one.');
publicSign.get('/sign/:token', limit('signing page', 60), wrap(async (req, res) => {
  const r = await byToken(String(req.params.token)); if (!r) throw expired;
  const a = await agreementFor(r.org_id, r.id);
  if (!a.signed_at && (!a.sign_expires_at || new Date(a.sign_expires_at) < new Date())) throw expired;
  const to = a.contact_email ? `e-mail ${mask(a.contact_email)}` : a.contact_phone && a.wa_otp_template ? `WhatsApp ${mask(a.contact_phone)}` : null;
  ok(res, { org: a.org_name, color: a.brand_color, school: a.school, title: a.title, terms: a.sign_terms, terms_sha256: a.sign_terms_sha256, code_goes_to: to,
    signed: a.signed_at ? { at: a.signed_at, name: a.signer_name, title: a.signer_title, via: a.signed_via } : null });
}));
const CODE_MIN = 10; const CODE_TRIES = 5;
publicSign.post('/sign/:token/code', limit('signing code', 5), wrap(async (req, res) => {
  const r = await byToken(String(req.params.token)); if (!r) throw expired;
  const a = await agreementFor(r.org_id, r.id);
  if (a.signed_at) throw conflict('Already signed.', 'ALREADY_SIGNED');
  if (!a.sign_expires_at || new Date(a.sign_expires_at) < new Date()) throw expired;
  const recent = Number((await queryOne(`SELECT COUNT(*) AS n FROM agreement_sign_codes WHERE agreement_id = $1 AND created_at > DATE_SUB(NOW(3), INTERVAL 15 MINUTE)`, [a.id]))?.n ?? 0);
  if (recent >= 3) throw new AppError(429, 'RATE_LIMITED', 'Three codes were sent in the last 15 minutes. Please wait, then try again.');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'); const cid = newId();
  let sentTo: string | null = null;
  const { isConfigured } = await import('../email/provider.js');
  if (a.contact_email && isConfigured()) {
    const { queueMessage } = await import('../email/outbox.js');
    await queueMessage({ orgId: a.org_id, orgName: a.org_name, color: a.brand_color ?? undefined, to: a.contact_email, toName: a.contact_name, subject: `Your signing code: ${code}`, category: 'transactional',
      paragraphs: [`Your code to sign "${a.title}" is ${code}. It works for ${CODE_MIN} minutes.`, 'If you did not ask for it, ignore this e-mail.'] });
    sentTo = `e-mail ${mask(a.contact_email)}`;
  } else if (a.contact_phone && a.wa_otp_template) {
    const { sendTemplateMessage } = await import('../comms/aisensy.js'); const { runWithCtx } = await import('../engage/context.js');
    const s = await runWithCtx({ orgId: a.org_id }, () => sendTemplateMessage({ destination: a.contact_phone, campaignName: a.wa_otp_template, userName: a.contact_name ?? '', templateParams: [code], language: a.wa_otp_language || 'en', codeButton: code }));
    if (!s.ok) { logger.warn({ code: (s as any).code }, 'signing code not delivered'); throw new AppError(502, 'NOT_SENT', 'WhatsApp did not take the code. Please try again in a minute, or ask the team.'); }
    sentTo = `WhatsApp ${mask(a.contact_phone)}`;
  }
  if (!sentTo) throw new AppError(409, 'NO_CHANNEL', 'The code cannot be sent: the team has no e-mail set up and no WhatsApp code template. Ask them to send it another way.');
  await exec(`INSERT INTO agreement_sign_codes (id, agreement_id, code_hash, sent_to, expires_at) VALUES ($1,$2,$3,$4, DATE_ADD(NOW(3), INTERVAL ${CODE_MIN} MINUTE))`, [cid, a.id, sha256(`${cid}:${code}`), sentTo]);
  ok(res, { sent_to: sentTo });
}));
publicSign.post('/sign/:token', limit('signing', 10), wrap(async (req, res) => {
  const r = await byToken(String(req.params.token)); if (!r) throw expired;
  const b = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.'), signer_name: z.string().trim().min(2, 'Type your full name.').max(120), signer_title: z.string().trim().max(120).nullish(),
    agree: z.literal(true, { message: 'Tick the box to agree to the terms.' }), terms_sha256: z.string().length(64) }), req.body);
  const out = await tx(async (db) => {
    const a = await queryOne(`SELECT id, org_id, title, signed_at, sign_expires_at, sign_terms_sha256, created_by FROM partner_agreements WHERE id = $1 FOR UPDATE`, [r.id], db);
    if (a.signed_at) throw conflict('Already signed.', 'ALREADY_SIGNED');
    if (!a.sign_expires_at || new Date(a.sign_expires_at) < new Date()) throw expired;
    if (b.terms_sha256 !== a.sign_terms_sha256) throw conflict('The terms changed after you opened the page. Please reload and read them again.', 'TERMS_CHANGED');
    const c = await queryOne(`SELECT id, code_hash, attempts, sent_to FROM agreement_sign_codes WHERE agreement_id = $1 AND used_at IS NULL AND expires_at > NOW(3) ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [a.id], db);
    const bad = new AppError(401, 'INVALID_CODE', 'That code is not right or has expired. Ask for a new one.');
    if (!c || c.attempts >= CODE_TRIES) throw bad;
    await exec(`UPDATE agreement_sign_codes SET attempts = attempts + 1 WHERE id = $1`, [c.id], db);
    const want = Buffer.from(c.code_hash); const got = Buffer.from(sha256(`${c.id}:${b.code}`));
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { wrong: true } as const;
    await exec(`UPDATE agreement_sign_codes SET used_at = NOW(3) WHERE id = $1`, [c.id], db);
    await exec(`UPDATE partner_agreements SET signed_at = NOW(3), signer_name = $2, signer_title = $3, signed_via = $4, signed_ip = $5, signed_user_agent = $6 WHERE id = $1`,
      [a.id, b.signer_name, b.signer_title ?? null, c.sent_to, req.ip ?? null, req.get('user-agent')?.slice(0, 300) ?? null], db);
    return { wrong: false, a } as const;
  });
  // a wrong code still counts as a try (outside the rolled-back work)
  if (out.wrong) throw new AppError(401, 'INVALID_CODE', 'That code is not right or has expired. Ask for a new one.');
  const a = out.a!;
  await advanceStage(a.org_id, (await queryOne(`SELECT partner_id FROM partner_agreements WHERE id = $1`, [a.id])).partner_id, 'contract');
  await audit({ orgId: a.org_id, action: 'agreement.signed', entityType: 'partner_agreement', entityId: a.id, next: { signer: b.signer_name, terms_sha256: a.sign_terms_sha256 }, req });
  if (a.created_by) await tx((db) => notifyUsers(db, { orgId: a.org_id, userIds: [a.created_by], kind: 'agreement.signed', title: `✍️ "${a.title}" was signed by ${b.signer_name}`, body: 'The signed copy is on the programme.', link: '/ops?tab=schools' }));
  ok(res, { signed: true });
}));

// ------------------------------------------------------------------ the signed copy (PDF)
async function signedPdf(orgId: string, id: string) {
  const a = await agreementFor(orgId, id);
  if (!a.signed_at) throw conflict('Not signed yet.', 'NOT_SIGNED');
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `${a.title} (signed)` } });
  const chunks: Buffer[] = []; doc.on('data', (c) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  const color = /^#[0-9a-f]{6}$/i.test(a.brand_color ?? '') ? a.brand_color : '#12263f';
  doc.fillColor(color).font('Helvetica-Bold').fontSize(18).text(a.org_name);
  doc.moveDown(0.3).fillColor('#111').fontSize(14).text(`Signed programme: ${a.title}`);
  doc.moveDown(0.8).font('Helvetica').fontSize(11).fillColor('#222').text(a.sign_terms ?? '', { lineGap: 3 });
  doc.moveDown(1.2).font('Helvetica-Bold').text('Signed');
  doc.font('Helvetica').fontSize(10).fillColor('#333').text([
    `By: ${a.signer_name}${a.signer_title ? `, ${a.signer_title}` : ''}, for ${a.school}`,
    `On: ${new Date(a.signed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'long', timeStyle: 'short' })} (India time)`,
    `Confirmed with a one-time code sent to the school's ${a.signed_via}`,
    `From IP address ${a.signed_ip ?? 'unknown'}`,
    `Terms fingerprint (SHA-256): ${a.sign_terms_sha256}`,
  ].join('\n'), { lineGap: 2 });
  doc.end(); return done;
}
const sendPdf = (res: any, pdf: Buffer, name: string) => res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'private, no-store' }).send(pdf);
schoolPipeline.get('/agreements/:id/signed.pdf', read, wrap(async (req, res) => sendPdf(res, await signedPdf(orgIdOf(req), parse(uuid, req.params.id)), 'signed-programme.pdf')));
publicSign.get('/sign/:token/pdf', limit('signed copy', 20), wrap(async (req, res) => {
  const r = await byToken(String(req.params.token)); if (!r) throw expired;
  sendPdf(res, await signedPdf(r.org_id, r.id), 'signed-programme.pdf');
}));
