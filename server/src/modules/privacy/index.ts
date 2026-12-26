import type { Request } from 'express';
import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { orgIdOf, requireAnyPerm, requireOrg, requirePerm } from '../../middleware/auth.js';

/**
 * Phase 54: children's personal data, as India's Digital Personal Data Protection Act 2023 expects.
 * - Requests from families (download the data, erase it, correct it) are logged with a due date and closed with a note.
 * - Download: everything held about one child, from every table that refers to them, as one JSON file. Passwords, tokens and
 *   other secrets are never included; file contents are listed, not embedded.
 * - Erase: the child's name and contact details are replaced, their files removed, their certificates revoked, their sign-in
 *   switched off, and a parent with no other child here is anonymised too. Fee receipts and invoices stay (tax law requires keeping
 *   them), shown as "Erased learner". It needs the child's name typed exactly and cannot be undone.
 * - Access log: who opened a child's profile, downloaded or exported their data, or erased it.
 * - Retention: enquiries that never joined and children who left long ago are listed for review. Nothing is erased automatically.
 */
export const privacyRouter = Router();   // mounted at /api/privacy
privacyRouter.use(requireOrg, requirePerm('privacy:manage'));

/** Record that someone looked at or took a child's data. Never fails the request it belongs to. */
export async function logAccess(req: Request, learnerId: string | null, action: string, detail?: string | null) {
  try {
    if (!req.user) return; let orgId: string; try { orgId = orgIdOf(req); } catch { return; }
    await exec(`INSERT INTO data_access_log (org_id, user_id, learner_id, action, detail, ip) VALUES ($1,$2,$3,$4,$5,$6)`, [orgId, req.user.id, learnerId, action, detail?.slice(0, 300) ?? null, String(req.ip ?? '').slice(0, 64)]);
  } catch (e) { logger.warn({ err: e }, 'access log failed'); }
}

const SECRET = /(password|token|secret|_enc$|hash|otp|api_key|private)/i;
const SKIP_COLS = new Set(['data']);              // file bytes: listed, not embedded
/** Every row about one child, table by table. */
export async function childData(orgId: string, learnerId: string) {
  const l = await queryOne(`SELECT * FROM learners WHERE id = $1 AND org_id = $2`, [learnerId, orgId]); if (!l) throw notFound('Learner');
  const clean = (r: any) => Object.fromEntries(Object.entries(r).filter(([k]) => !SECRET.test(k) && !SKIP_COLS.has(k)));
  const out: Record<string, unknown[]> = { learner: [clean(l)] };
  const tables = await query(`SELECT c.table_name AS t, MAX(c2.column_name = 'org_id') AS has_org FROM information_schema.columns c
      LEFT JOIN information_schema.columns c2 ON c2.table_schema = c.table_schema AND c2.table_name = c.table_name AND c2.column_name = 'org_id'
      WHERE c.table_schema = DATABASE() AND c.column_name = 'learner_id' GROUP BY c.table_name ORDER BY c.table_name`);
  for (const { t, has_org } of tables) {
    if (!/^[a-z0-9_]+$/.test(t) || t === 'data_access_log') continue;
    const rows = await query(`SELECT * FROM \`${t}\` WHERE learner_id = $1${Number(has_org) ? ' AND org_id = $2' : ''} LIMIT 5000`, Number(has_org) ? [learnerId, orgId] : [learnerId]);
    if (rows.length) out[t] = rows.map(clean);
  }
  out.parents = (await query(`SELECT p.*, lp.relationship, lp.is_primary FROM learner_parents lp JOIN parents p ON p.id = lp.parent_id WHERE lp.learner_id = $1 AND lp.org_id = $2`, [learnerId, orgId])).map(clean);
  if (l.user_id) out.sign_in = (await query(`SELECT id, email, mobile, full_name, status, last_login_at, created_at FROM users WHERE id = $1`, [l.user_id]));
  out.files = await query(`SELECT id, original_name, mime_type, size_bytes, owner_type, created_at FROM files WHERE org_id = $1 AND deleted_at IS NULL AND (owner_id = $2 OR uploader_user_id = $3)`, [orgId, learnerId, l.user_id ?? '-']).catch(() => []);
  out.data_access_log = await query(`SELECT d.action, d.detail, d.created_at, u.full_name AS by_user FROM data_access_log d LEFT JOIN users u ON u.id = d.user_id WHERE d.org_id = $1 AND d.learner_id = $2 ORDER BY d.created_at DESC LIMIT 500`, [orgId, learnerId]);
  return out;
}

/** Erase one child's personal data. Financial records stay, with the name replaced. */
export async function eraseChild(db: Db, orgId: string, learnerId: string, actorId: string) {
  const l = await queryOne(`SELECT id, full_name, user_id, erased_at FROM learners WHERE id = $1 AND org_id = $2 FOR UPDATE`, [learnerId, orgId], db);
  if (!l) throw notFound('Learner'); if (l.erased_at) throw conflict('This child\'s data was already erased.', 'ALREADY_ERASED');
  const label = 'Erased learner';
  await exec(`UPDATE learners SET full_name = $3, mobile = NULL, email = NULL, date_of_birth = NULL, gender = NULL, school = NULL, location = NULL, photo_url = NULL,
      mobile_key = NULL, email_key = NULL, showcase_consent = 0, erased_at = NOW(3), deleted_at = COALESCE(deleted_at, NOW(3)) WHERE id = $1 AND org_id = $2`, [learnerId, orgId, label], db);
  if (l.user_id) await exec(`UPDATE users SET full_name = $2, email = CONCAT('erased-', id, '@invalid.local'), email_key = NULL, mobile = NULL, status = 'disabled', deleted_at = COALESCE(deleted_at, NOW(3)) WHERE id = $1`, [l.user_id, label], db);
  // parents with no other child here are anonymised; a parent of a sibling keeps their details
  const parents = await query(`SELECT p.id, p.user_id, p.mobile, (SELECT COUNT(*) FROM learner_parents x JOIN learners y ON y.id = x.learner_id AND y.erased_at IS NULL WHERE x.parent_id = p.id AND x.learner_id <> $1) AS others
    FROM learner_parents lp JOIN parents p ON p.id = lp.parent_id WHERE lp.learner_id = $1 AND lp.org_id = $2`, [learnerId, orgId], db);
  let parentsErased = 0;
  for (const p of parents) {
    if (Number(p.others) > 0) continue;
    await exec(`UPDATE parents SET full_name = 'Erased parent', mobile = NULL, email = NULL, mobile_key = NULL, deleted_at = COALESCE(deleted_at, NOW(3)) WHERE id = $1`, [p.id], db);
    if (p.user_id) await exec(`UPDATE users SET full_name = 'Erased parent', email = CONCAT('erased-', id, '@invalid.local'), email_key = NULL, mobile = NULL, status = 'disabled', deleted_at = COALESCE(deleted_at, NOW(3)) WHERE id = $1`, [p.user_id], db);
    if (p.mobile) await exec(`UPDATE wa_contacts SET name = NULL, labels = '[]' WHERE org_id = $1 AND phone = $2`, [orgId, String(p.mobile).startsWith('+') ? p.mobile : `+91${String(p.mobile).replace(/\D/g, '').slice(-10)}`], db).catch(() => undefined);
    parentsErased++;
  }
  const files: any = await exec(`UPDATE files SET deleted_at = NOW(3), data = '' WHERE org_id = $1 AND deleted_at IS NULL AND (owner_id = $2${l.user_id ? ' OR uploader_user_id = $3' : ''})`, l.user_id ? [orgId, learnerId, l.user_id] : [orgId, learnerId], db);
  const certs: any = await exec(`UPDATE certificates SET recipient_name = $3, revoked_at = COALESCE(revoked_at, NOW(3)), revoked_by = COALESCE(revoked_by, $4), revoke_reason = COALESCE(revoke_reason, 'Erased on request') WHERE learner_id = $1 AND org_id = $2`, [learnerId, orgId, label, actorId], db);
  await exec(`UPDATE crm_activities SET description = '[erased]' WHERE learner_id = $1 AND org_id = $2`, [learnerId, orgId], db).catch(() => undefined);
  return { parents_erased: parentsErased, files_removed: Number(files?.affectedRows ?? 0), certificates_revoked: Number(certs?.affectedRows ?? 0) };
}

// ------------------------------------------------------------------ requests
const reqBody = z.object({ learner_id: uuid.nullish(), kind: z.enum(['export', 'erase', 'correct']), source: z.enum(['staff', 'parent']).default('parent'),
  requester_name: z.string().trim().max(120).nullish(), requester_phone: z.string().trim().max(24).nullish(), note: z.string().trim().max(1000).nullish() });
privacyRouter.get('/requests', wrap(async (req, res) => {
  const rows = await query(`SELECT r.*, l.full_name AS learner, l.learner_code, u.full_name AS done_by_name, r.due_at < NOW(3) AND r.status = 'open' AS overdue
    FROM privacy_requests r LEFT JOIN learners l ON l.id = r.learner_id LEFT JOIN users u ON u.id = r.done_by WHERE r.org_id = $1 ORDER BY r.status = 'open' DESC, r.due_at LIMIT 300`, [orgIdOf(req)]);
  ok(res, rows.map((r: any) => ({ ...r, overdue: !!r.overdue })));
}));
privacyRouter.post('/requests', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(reqBody, req.body);
  if (b.learner_id && !(await queryOne(`SELECT 1 AS x FROM learners WHERE id = $1 AND org_id = $2`, [b.learner_id, orgId]))) throw notFound('Learner');
  const id = newId();
  await exec(`INSERT INTO privacy_requests (id, org_id, learner_id, kind, source, requester_name, requester_phone, note, due_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8, DATE_ADD(NOW(3), INTERVAL 30 DAY), $9)`,
    [id, orgId, b.learner_id ?? null, b.kind, b.source, b.requester_name ?? null, b.requester_phone ?? null, b.note ?? null, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'privacy.request_logged', entityType: 'privacy_request', entityId: id, next: { kind: b.kind, learner_id: b.learner_id ?? null }, req });
  ok(res, { id }, undefined, 201);
}));
privacyRouter.put('/requests/:id', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ status: z.enum(['open', 'done', 'rejected']), result_note: z.string().trim().max(1000).nullish() }), req.body);
  if (b.status === 'rejected' && !b.result_note) throw badRequest('Say why the request is refused (the family must be told).');
  const r: any = await exec(`UPDATE privacy_requests SET status = $3, result_note = $4, done_at = IF($3 = 'open', NULL, NOW(3)), done_by = IF($3 = 'open', NULL, $5) WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId, b.status, b.result_note ?? null, req.user!.id]);
  if (!Number(r?.affectedRows)) throw notFound('Request');
  await audit({ orgId, actor: req.user, action: `privacy.request_${b.status}`, entityType: 'privacy_request', entityId: String(req.params.id), next: b, req });
  ok(res, { status: b.status });
}));

// ------------------------------------------------------------------ download and erase
privacyRouter.get('/learners/:id/download', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const data = await childData(orgId, id);
  await logAccess(req, id, 'data_download', 'Full data download (privacy request)');
  await audit({ orgId, actor: req.user, action: 'privacy.data_downloaded', entityType: 'learner', entityId: id, req });
  const code = String((data.learner[0] as any)?.learner_code ?? id).replace(/[^\w-]/g, '');
  res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="child-data-${code}.json"`, 'Cache-Control': 'no-store' })
    .send(JSON.stringify({ generated_at: new Date().toISOString(), note: 'Everything this organization holds about the child. Secrets such as passwords are never included; file contents are listed, not embedded.', data }, null, 2));
}));
privacyRouter.post('/learners/:id/erase', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const b = parse(z.object({ confirm_name: z.string().trim().min(1, 'Type the child\'s name to confirm.'), request_id: uuid.nullish() }), req.body);
  const l = await queryOne(`SELECT full_name, erased_at FROM learners WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!l) throw notFound('Learner');
  if (l.erased_at) throw conflict('This child\'s data was already erased.', 'ALREADY_ERASED');
  if (b.confirm_name.toLowerCase() !== String(l.full_name).trim().toLowerCase()) throw badRequest('The name does not match. Type the child\'s full name exactly as shown.');
  const r = await tx(async (db) => {
    const out = await eraseChild(db, orgId, id, req.user!.id);
    if (b.request_id) await exec(`UPDATE privacy_requests SET status = 'done', done_at = NOW(3), done_by = $3, result_note = COALESCE(result_note, 'Erased.') WHERE id = $1 AND org_id = $2`, [b.request_id, orgId, req.user!.id], db);
    return out;
  });
  await logAccess(req, id, 'erase', `Erased: ${r.files_removed} files, ${r.parents_erased} parents, ${r.certificates_revoked} certificates`);
  // the audit entry keeps who and when, not the erased name
  await audit({ orgId, actor: req.user, action: 'privacy.child_erased', entityType: 'learner', entityId: id, next: r, req });
  ok(res, r);
}));

// ------------------------------------------------------------------ who looked at the data
privacyRouter.get('/access-log', wrap(async (req, res) => {
  const q = parse(z.object({ learner_id: uuid.optional(), days: z.coerce.number().int().min(1).max(365).default(30) }), req.query);
  const p: unknown[] = [orgIdOf(req), q.days]; let extra = ''; if (q.learner_id) { p.push(q.learner_id); extra = ' AND d.learner_id = $3'; }
  ok(res, await query(`SELECT d.id, d.action, d.detail, d.created_at, d.learner_id, l.full_name AS learner, u.full_name AS by_user FROM data_access_log d LEFT JOIN learners l ON l.id = d.learner_id LEFT JOIN users u ON u.id = d.user_id
    WHERE d.org_id = $1 AND d.created_at > DATE_SUB(NOW(3), INTERVAL $2 DAY)${extra} ORDER BY d.created_at DESC LIMIT 500`, p));
}));

// ------------------------------------------------------------------ retention review (never automatic)
privacyRouter.get('/retention', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const o = await queryOne(`SELECT retention_lead_months, retention_left_years FROM organizations WHERE id = $1`, [orgId]);
  const leads = o?.retention_lead_months ? await query(`SELECT l.id, l.full_name, l.learner_code, cl.lead_status, l.created_at FROM learners l JOIN crm_leads cl ON cl.learner_id = l.id
      WHERE l.org_id = $1 AND l.erased_at IS NULL AND cl.lead_status IN ('new','contacted','follow_up','lost','not_interested') AND l.created_at < DATE_SUB(NOW(3), INTERVAL $2 MONTH)
      AND NOT EXISTS (SELECT 1 FROM learner_batch_memberships m WHERE m.learner_id = l.id) ORDER BY l.created_at LIMIT 300`, [orgId, o.retention_lead_months]) : [];
  const left = o?.retention_left_years ? await query(`SELECT l.id, l.full_name, l.learner_code, l.status, l.updated_at FROM learners l
      WHERE l.org_id = $1 AND l.erased_at IS NULL AND l.status IN ('inactive','archived') AND l.updated_at < DATE_SUB(NOW(3), INTERVAL $2 YEAR) ORDER BY l.updated_at LIMIT 300`, [orgId, o.retention_left_years]) : [];
  ok(res, { settings: { lead_months: o?.retention_lead_months ?? null, left_years: o?.retention_left_years ?? null }, leads, left });
}));
privacyRouter.put('/retention', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ lead_months: z.number().int().min(3).max(120).nullable(), left_years: z.number().int().min(1).max(20).nullable() }), req.body);
  await exec(`UPDATE organizations SET retention_lead_months = $2, retention_left_years = $3 WHERE id = $1`, [orgId, b.lead_months, b.left_years]);
  await audit({ orgId, actor: req.user, action: 'privacy.retention_saved', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ families: their own child's data (parent portal)
export const privacyFamilyRouter = Router();   // mounted at /api/privacy/family
privacyFamilyRouter.use(requireOrg, requirePerm('portal:parent'));
const ownChild = (req: Request, id: string) => { if (!req.user!.access.ownLearnerIds.includes(id)) throw notFound('Learner'); };
privacyFamilyRouter.get('/:id/download', wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); ownChild(req, id);
  const data = await childData(orgIdOf(req), id);
  await logAccess(req, id, 'data_download', 'Downloaded by the parent');
  res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="my-child-data.json"`, 'Cache-Control': 'no-store' })
    .send(JSON.stringify({ generated_at: new Date().toISOString(), data }, null, 2));
}));
privacyFamilyRouter.post('/:id/request', wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); ownChild(req, id); const orgId = orgIdOf(req);
  const b = parse(z.object({ kind: z.enum(['erase', 'correct']), note: z.string().trim().max(1000).nullish() }), req.body);
  if (await queryOne(`SELECT 1 AS x FROM privacy_requests WHERE org_id = $1 AND learner_id = $2 AND kind = $3 AND status = 'open'`, [orgId, id, b.kind])) throw conflict('You already asked for this. The team will reply soon.', 'ALREADY_OPEN');
  const rid = newId();
  await exec(`INSERT INTO privacy_requests (id, org_id, learner_id, kind, source, requester_name, note, due_at, created_by) VALUES ($1,$2,$3,$4,'parent',$5,$6, DATE_ADD(NOW(3), INTERVAL 30 DAY), $7)`, [rid, orgId, id, b.kind, req.user!.fullName ?? null, b.note ?? null, req.user!.id]);
  const admins = (await query(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'privacy:manage' WHERE u.org_id = $1 AND u.status = 'active'`, [orgId])).map((r: any) => r.id);
  if (admins.length) await tx(async (db) => (await import('../../lib/notify.js')).notifyUsers(db, { orgId, userIds: admins, kind: 'privacy.request', title: `A parent asked to ${b.kind === 'erase' ? 'erase' : 'correct'} their child's data`, body: 'Reply within 30 days.', link: '/settings/privacy' }));
  await audit({ orgId, actor: req.user, action: 'privacy.request_by_parent', entityType: 'privacy_request', entityId: rid, next: { kind: b.kind }, req });
  ok(res, { id: rid }, undefined, 201);
}));

// ------------------------------------------------------------------ Phase 55: photo consent
/**
 * May the child appear in photos the centre shares? 'unknown' until the family answers (admission form, their own page, or the team
 * recording what the family said). Only 'yes' puts a child's photo on a share card; trainers are told which children said 'no'
 * before a class photo is posted to families.
 */
export const CONSENTS = ['yes', 'no', 'unknown'] as const;
async function setPhotoConsent(req: Request, learnerId: string, consent: string, source: 'parent' | 'staff') {
  const orgId = orgIdOf(req);
  const prev = await queryOne(`SELECT photo_consent FROM learners WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [learnerId, orgId]);
  if (!prev) throw notFound('Learner');
  await exec(`UPDATE learners SET photo_consent = $3, photo_consent_at = NOW(3), photo_consent_source = $4, photo_consent_by = $5 WHERE id = $1 AND org_id = $2`, [learnerId, orgId, consent, source, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'learner.photo_consent', entityType: 'learner', entityId: learnerId, previous: { consent: prev.photo_consent }, next: { consent, source }, req });
}
privacyFamilyRouter.get('/:id/photo-consent', wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); ownChild(req, id);
  const l = await queryOne(`SELECT photo_consent, photo_consent_at, photo_consent_source FROM learners WHERE id = $1 AND org_id = $2`, [id, orgIdOf(req)]);
  ok(res, { consent: l?.photo_consent ?? 'unknown', at: l?.photo_consent_at ?? null, source: l?.photo_consent_source ?? null });
}));
privacyFamilyRouter.put('/:id/photo-consent', wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); ownChild(req, id);
  const b = parse(z.object({ consent: z.enum(['yes', 'no']) }), req.body);
  await setPhotoConsent(req, id, b.consent, 'parent');
  ok(res, { consent: b.consent });
}));
export const photoConsentRouter = Router();   // mounted at /api/photo-consent
photoConsentRouter.use(requireOrg);
photoConsentRouter.put('/learners/:id', requirePerm('learner:update'), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const b = parse(z.object({ consent: z.enum(CONSENTS) }), req.body);
  await setPhotoConsent(req, id, b.consent, 'staff');
  ok(res, { consent: b.consent });
}));
/** Children in a batch who must not be in a shared photo ('no'), and how many families have not answered yet. */
export async function batchPhotoConsent(orgId: string, batchId: string) {
  const rows = await query(`SELECT l.id, l.full_name, l.photo_consent FROM learner_batch_memberships m JOIN learners l ON l.id = m.learner_id AND l.deleted_at IS NULL
      WHERE m.org_id = $1 AND m.batch_id = $2 AND m.status = 'active' ORDER BY l.full_name`, [orgId, batchId]);
  return { no_photo: rows.filter((r: any) => r.photo_consent === 'no').map((r: any) => ({ id: r.id, full_name: r.full_name })),
    unknown: rows.filter((r: any) => r.photo_consent === 'unknown').length, yes: rows.filter((r: any) => r.photo_consent === 'yes').length };
}
photoConsentRouter.get('/batches/:id', requireAnyPerm('classroom:read', 'attendance:manage', 'learner:read'), wrap(async (req, res) => {
  ok(res, await batchPhotoConsent(orgIdOf(req), parse(uuid, req.params.id)));
}));
