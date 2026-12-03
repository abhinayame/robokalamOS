import { emit } from './workflows.js';
import { Router } from 'express';
import { parse as parseCsv } from 'csv-parse/sync';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { normalizeMobile } from '../../lib/phone.js';
import { csvCell } from '../../lib/security.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';
import { recordConsent } from './overview.js';
import { assertWithin } from '../billing/plans.js';

/**
 * Phase 39: contacts. wa_contacts stays the one contact record (the inbox, bots and campaigns already use it); this adds a profile
 * (email, city, custom fields), saved lists, import / export, and linking duplicate records as one person without deleting anything.
 * Labels on a contact are the inbox labels (one set of tags everywhere).
 */
export const contactsRouter = Router();
const read = requirePerm('crm:read'); const manage = requirePerm('crm:manage'); const admin = requirePerm('engage:manage');
const uuid = z.string().uuid();
const phoneRe = /^(\+\d{10,15}|(ig|fb):\d{5,30})$/;
const phoneOf = (v: unknown) => parse(z.string().regex(phoneRe, 'Unknown contact.'), String(v));
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };

/** A mobile in E.164: Indian numbers in any common format, or any +<country><number>. */
export function toE164(v: unknown): string | null {
  const s = String(v ?? '').trim(); if (!s) return null;
  const india = normalizeMobile(s); if (india) return india;
  const d = s.replace(/[\s\-().]/g, '');
  if (/^\+\d{10,15}$/.test(d) && !d.startsWith('+91')) return d;
  if (/^00\d{10,15}$/.test(d)) return `+${d.slice(2)}`;
  return null;
}

// ------------------------------------------------------------------ custom fields
type Field = { id: string; field_key: string; label: string; type: 'text' | 'number' | 'date' | 'select' | 'yesno'; options: string[] | null; position: number };
const fieldsOf = async (orgId: string): Promise<Field[]> => (await query(`SELECT id, field_key, label, type, options, position FROM wa_contact_fields WHERE org_id = $1 ORDER BY position, created_at`, [orgId]))
  .map((f: any) => ({ ...f, options: j<string[] | null>(f.options, null) }));
/** Checks values against the organization's fields; returns the cleaned object or throws a plain-English 400. */
function cleanCustom(fields: Field[], input: Record<string, unknown>, strict = true): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, raw] of Object.entries(input)) {
    const f = fields.find((x) => x.field_key === k); if (!f) { if (strict) throw badRequest(`Unknown field "${k}".`); continue; }
    if (raw === null || raw === '') { out[k] = null; continue; }
    const v = String(raw).trim().slice(0, 200);
    if (f.type === 'number') { const n = Number(v.replace(/,/g, '')); if (!Number.isFinite(n)) throw badRequest(`${f.label} must be a number.`); out[k] = n; }
    else if (f.type === 'date') { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) ?? /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(v); if (!m) throw badRequest(`${f.label} must be a date (YYYY-MM-DD).`);
      const iso = m[1]!.length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`; if (Number.isNaN(Date.parse(iso))) throw badRequest(`${f.label} is not a real date.`); out[k] = iso; }
    else if (f.type === 'select') { const o = (f.options ?? []).find((x) => x.toLowerCase() === v.toLowerCase()); if (!o) throw badRequest(`${f.label} must be one of: ${(f.options ?? []).join(', ')}.`); out[k] = o; }
    else if (f.type === 'yesno') { const y = /^(y|yes|true|1|haan|ha)$/i.test(v); const n = /^(n|no|false|0|nahi)$/i.test(v); if (!y && !n) throw badRequest(`${f.label} must be yes or no.`); out[k] = y; }
    else out[k] = v;
  }
  return out;
}
contactsRouter.get('/contact-fields', read, wrap(async (req, res) => ok(res, await fieldsOf(orgIdOf(req)))));
const fieldBody = z.object({ label: z.string().trim().min(2).max(60), type: z.enum(['text', 'number', 'date', 'select', 'yesno']).default('text'), options: z.array(z.string().trim().min(1).max(40)).max(30).nullish() })
  .refine((f) => f.type !== 'select' || (f.options?.length ?? 0) >= 2, { message: 'A choice field needs at least two choices.', path: ['options'] });
contactsRouter.post('/contact-fields', admin, wrap(async (req, res) => {
  const b = parse(fieldBody.and(z.object({ key: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{1,39}$/, 'Key: lowercase letters, digits and _ (e.g. grade).').optional() })), req.body);
  const orgId = orgIdOf(req); const key = b.key ?? b.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) throw badRequest('Give the field a key made of letters (e.g. grade).');
  if (['phone', 'name', 'email', 'city', 'labels', 'lists'].includes(key)) throw badRequest(`"${key}" is already a built-in field.`);
  const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_contact_fields WHERE org_id = $1`, [orgId]))?.n ?? 0); if (n >= 30) throw badRequest('At most 30 custom fields.');
  const id = newId();
  try { await exec(`INSERT INTO wa_contact_fields (id, org_id, field_key, label, type, options, position) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, orgId, key, b.label, b.type, b.type === 'select' ? JSON.stringify(b.options) : null, n]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict(`A field with the key "${key}" already exists.`, 'DUPLICATE'); throw e; }
  ok(res, { id, field_key: key }, undefined, 201);
}));
contactsRouter.put('/contact-fields/:id', admin, wrap(async (req, res) => {
  const b = parse(fieldBody, req.body); const id = parse(uuid, req.params.id);
  const r: any = await exec(`UPDATE wa_contact_fields SET label = $3, type = $4, options = $5 WHERE id = $1 AND org_id = $2`, [id, orgIdOf(req), b.label, b.type, b.type === 'select' ? JSON.stringify(b.options) : null]);
  if (!r?.affectedRows) throw notFound('Field'); ok(res, { saved: true });
}));
/** Removes the field from forms and exports; values already saved stay on the contacts (nothing is lost if it is added back). */
contactsRouter.delete('/contact-fields/:id', admin, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM wa_contact_fields WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r?.affectedRows) throw notFound('Field'); ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ lists
contactsRouter.get('/lists', read, wrap(async (req, res) => {
  ok(res, (await query(`SELECT l.id, l.name, l.description, l.created_at, COUNT(m.phone) AS members FROM wa_lists l LEFT JOIN wa_list_members m ON m.list_id = l.id WHERE l.org_id = $1 GROUP BY l.id, l.name, l.description, l.created_at ORDER BY l.name`, [orgIdOf(req)]))
    .map((l: any) => ({ ...l, members: Number(l.members) })));
}));
const listBody = z.object({ name: z.string().trim().min(2).max(80), description: z.string().trim().max(200).nullish() });
contactsRouter.post('/lists', manage, wrap(async (req, res) => {
  const b = parse(listBody, req.body); const id = newId();
  try { await exec(`INSERT INTO wa_lists (id, org_id, name, description, created_by) VALUES ($1,$2,$3,$4,$5)`, [id, orgIdOf(req), b.name, b.description ?? null, req.user!.id]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict(`There is already a list called "${b.name}".`, 'DUPLICATE'); throw e; }
  ok(res, { id }, undefined, 201);
}));
contactsRouter.put('/lists/:id', manage, wrap(async (req, res) => {
  const b = parse(listBody, req.body);
  try { const r: any = await exec(`UPDATE wa_lists SET name = $3, description = $4 WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req), b.name, b.description ?? null]); if (!r?.affectedRows) throw notFound('List'); }
  catch (e: any) { if (e?.errno === 1062) throw conflict(`There is already a list called "${b.name}".`, 'DUPLICATE'); throw e; }
  ok(res, { saved: true });
}));
/** Deletes the list only; the contacts in it stay. */
contactsRouter.delete('/lists/:id', manage, wrap(async (req, res) => {
  const r: any = await exec(`DELETE FROM wa_lists WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]);
  if (!r?.affectedRows) throw notFound('List'); ok(res, { deleted: true });
}));
const ownList = async (orgId: string, id: string) => { const l = await queryOne(`SELECT id, name FROM wa_lists WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!l) throw badRequest('Unknown list.'); return l; };

// ------------------------------------------------------------------ contact list, search, export
const filterSchema = z.object({
  q: z.string().trim().max(80).optional(), label: z.string().trim().max(30).optional(), list: uuid.optional(), channel: z.enum(['whatsapp', 'instagram', 'facebook']).optional(),
  consent: z.enum(['subscribed', 'opted_out', 'opted_in']).optional(), source: z.string().max(20).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1), size: z.coerce.number().int().min(10).max(200).default(50),
});
function where(orgId: string, f: z.infer<typeof filterSchema>) {
  const p: unknown[] = [orgId]; let w = 'c.org_id = $1 AND c.merged_into IS NULL';
  if (f.q) { p.push(`%${f.q.replace(/[%_\\]/g, '\\$&')}%`); const n = p.length; const digits = f.q.replace(/\D/g, ''); w += ` AND (c.name LIKE $${n} OR c.email LIKE $${n}${digits.length >= 4 ? ` OR c.phone LIKE $${p.push(`%${digits}%`)}` : ''})`; }
  if (f.label) { p.push(`%${JSON.stringify(f.label).slice(1, -1)}%`); w += ` AND c.labels LIKE $${p.length}`; }
  if (f.list) { p.push(f.list); w += ` AND EXISTS (SELECT 1 FROM wa_list_members m WHERE m.list_id = $${p.length} AND m.phone = c.phone)`; }
  if (f.channel) { p.push(f.channel); w += ` AND c.channel = $${p.length}`; }
  if (f.source) { p.push(f.source); w += ` AND c.source = $${p.length}`; }
  if (f.consent === 'opted_out') w += ` AND EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = c.org_id AND o.phone = c.phone)`;
  if (f.consent === 'subscribed') w += ` AND NOT EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = c.org_id AND o.phone = c.phone)`;
  if (f.consent === 'opted_in') w += ` AND c.opted_in_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = c.org_id AND o.phone = c.phone)`;
  return { w, p };
}
const COLS = `c.phone, c.name, c.email, c.city, c.channel, c.source, c.labels, c.custom, c.first_seen_at, c.last_in_at, c.opted_in_at, c.assigned_to,
  EXISTS (SELECT 1 FROM whatsapp_optouts o WHERE o.org_id = c.org_id AND o.phone = c.phone) AS opted_out`;
const shape = (r: any) => ({ ...r, labels: j<string[]>(r.labels, []), custom: j<Record<string, unknown>>(r.custom, {}), opted_out: !!Number(r.opted_out) });
contactsRouter.get('/contacts', read, wrap(async (req, res) => {
  const f = parse(filterSchema, req.query); const { w, p } = where(orgIdOf(req), f);
  const total = Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_contacts c WHERE ${w}`, p))?.n ?? 0);
  const rows = await query(`SELECT ${COLS}, (SELECT COUNT(*) FROM wa_list_members m WHERE m.org_id = c.org_id AND m.phone = c.phone) AS lists
      FROM wa_contacts c WHERE ${w} ORDER BY COALESCE(c.last_in_at, c.first_seen_at) DESC LIMIT ${f.size} OFFSET ${(f.page - 1) * f.size}`, p);
  ok(res, rows.map((r: any) => ({ ...shape(r), lists: Number(r.lists) })), { total, page: f.page, size: f.size });
}));
contactsRouter.get('/contacts/export.csv', manage, limit('contacts export', 30), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const f = parse(filterSchema, req.query); const { w, p } = where(orgId, f); const fields = await fieldsOf(orgId);
  const rows = await query(`SELECT ${COLS}, (SELECT GROUP_CONCAT(l.name ORDER BY l.name SEPARATOR '|') FROM wa_list_members m JOIN wa_lists l ON l.id = m.list_id WHERE m.org_id = c.org_id AND m.phone = c.phone) AS list_names
      FROM wa_contacts c WHERE ${w} ORDER BY c.first_seen_at LIMIT 50000`, p);
  const head = ['phone', 'name', 'email', 'city', 'channel', 'source', 'labels', 'lists', 'opted_out', 'opted_in_at', 'first_seen_at', 'last_message_at', ...fields.map((x) => x.field_key)];
  const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : '');
  const lines = rows.map((r0: any) => { const r = shape(r0); return [r.phone, r.name, r.email, r.city, r.channel, r.source, r.labels.join('|'), r0.list_names ?? '', r.opted_out ? 'yes' : 'no', iso(r.opted_in_at), iso(r.first_seen_at), iso(r.last_in_at),
    ...fields.map((x) => { const v = r.custom[x.field_key]; return typeof v === 'boolean' ? (v ? 'yes' : 'no') : v ?? ''; })].map(csvCell).join(','); });
  await audit({ orgId, actor: req.user, action: 'engage.contacts_exported', entityType: 'wa_contacts', entityId: null, next: { rows: rows.length, filters: { ...f, page: undefined, size: undefined } }, req });
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`, 'Cache-Control': 'no-store' })
    .send('﻿' + [head.join(','), ...lines].join('\r\n') + '\r\n');
}));

// ------------------------------------------------------------------ one contact
async function loadContact(orgId: string, phone: string) {
  const c = await queryOne(`SELECT ${COLS}, c.merged_into, c.lang, c.conv_status, c.priority, c.team_id, c.connection_id, u.full_name AS assignee FROM wa_contacts c LEFT JOIN users u ON u.id = c.assigned_to WHERE c.org_id = $1 AND c.phone = $2`, [orgId, phone]);
  if (!c) throw notFound('Contact'); return c;
}
contactsRouter.get('/contacts/:phone', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = phoneOf(req.params.phone); const c = await loadContact(orgId, phone);
  const main = c.merged_into ?? phone;   // a linked record shows the whole person
  const linked = await query(`SELECT phone, name, channel, last_in_at FROM wa_contacts WHERE org_id = $1 AND (merged_into = $2 OR phone = $2) AND phone <> $3 ORDER BY first_seen_at`, [orgId, main, phone]);
  const all = [phone, ...linked.map((x: any) => x.phone)]; const mobiles = all.filter((x) => x.startsWith('+'));
  const ph = mobiles.length ? mobiles.map((_, i) => `$${i + 2}`).join(',') : 'NULL';
  const [parents, learners, lists, consents, stats] = await Promise.all([
    mobiles.length ? query(`SELECT id, full_name, mobile, email FROM parents WHERE org_id = $1 AND deleted_at IS NULL AND mobile IN (${ph})`, [orgId, ...mobiles]) : [],
    mobiles.length ? query(`SELECT DISTINCT l.id, l.full_name, l.status, cl.id AS lead_id, cl.lead_status FROM learners l LEFT JOIN crm_leads cl ON cl.learner_id = l.id
        WHERE l.org_id = $1 AND l.deleted_at IS NULL AND (l.mobile IN (${ph}) OR l.id IN (SELECT lp.learner_id FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE pa.org_id = $1 AND pa.deleted_at IS NULL AND pa.mobile IN (${ph})))`, [orgId, ...mobiles]) : [],
    query(`SELECT l.id, l.name FROM wa_list_members m JOIN wa_lists l ON l.id = m.list_id WHERE m.org_id = $1 AND m.phone = $2 ORDER BY l.name`, [orgId, phone]),
    query(`SELECT status, source, purpose, created_at FROM wa_consents WHERE org_id = $1 AND phone = $2 ORDER BY id DESC LIMIT 5`, [orgId, phone]),
    queryOne(`SELECT SUM(direction = 'in') AS received, SUM(direction = 'out') AS sent, MIN(created_at) AS first_at, MAX(created_at) AS last_at FROM wa_conversation WHERE org_id = $1 AND phone = $2`, [orgId, phone]),
  ]);
  ok(res, {
    contact: shape(c), fields: await fieldsOf(orgId), linked, main: c.merged_into ? main : null, lists, consents,
    links: { parents, learners: (learners as any[]).map((l) => ({ id: l.id, name: l.full_name, status: l.status, lead: l.lead_id ? { id: l.lead_id, status: l.lead_status } : null })) },
    stats: { received: Number(stats?.received ?? 0), sent: Number(stats?.sent ?? 0), first_at: stats?.first_at ?? null, last_at: stats?.last_at ?? null },
  });
}));
const contactBody = z.object({
  name: z.string().trim().min(1).max(80).nullish(), email: z.string().trim().max(160).nullish().refine((v) => !v || EMAIL.test(v), 'That email does not look right.'),
  city: z.string().trim().max(80).nullish(), labels: z.array(z.string().trim().min(1).max(30)).max(8).optional(), custom: z.record(z.string(), z.unknown()).optional(),
});
contactsRouter.post('/contacts', manage, wrap(async (req, res) => {
  const b = parse(contactBody.extend({ phone: z.string().trim().min(8).max(24), opt_in_purpose: z.string().trim().min(2).max(120).nullish() }), req.body);
  const orgId = orgIdOf(req); const phone = toE164(b.phone); if (!phone) throw badRequest('Enter a mobile number with the country code (e.g. +91 98765 43210).');
  if (await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone])) throw conflict('This number is already a contact.', 'DUPLICATE', { phone });
  await assertWithin(orgId, 'contacts');
  const custom = b.custom ? cleanCustom(await fieldsOf(orgId), b.custom) : null;
  await exec(`INSERT INTO wa_contacts (org_id, phone, name, email, city, labels, custom, channel, source) VALUES ($1,$2,$3,$4,$5,$6,$7,'whatsapp','manual')`,
    [orgId, phone, b.name ?? null, b.email || null, b.city || null, b.labels?.length ? JSON.stringify([...new Set(b.labels)]) : null, custom && Object.keys(custom).length ? JSON.stringify(custom) : null]);
  if (b.opt_in_purpose) await recordConsent(orgId, phone, 'opt_in', 'staff', b.opt_in_purpose, 'Added by hand', req.user!.id);
  await audit({ orgId, actor: req.user, action: 'engage.contact_created', entityType: 'wa_contact', entityId: phone, req });
  await emit(orgId, 'contact.created', phone, { source: 'manual' });
  for (const l of new Set(b.labels ?? [])) await emit(orgId, 'contact.label_added', phone, { label: l });
  ok(res, { phone }, undefined, 201);
}));
contactsRouter.put('/contacts/:phone', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = phoneOf(req.params.phone); const b = parse(contactBody, req.body); const c = await loadContact(orgId, phone);
  const custom = b.custom ? { ...j<Record<string, unknown>>(c.custom, {}), ...cleanCustom(await fieldsOf(orgId), b.custom) } : undefined;
  const sets: string[] = []; const p: unknown[] = [orgId, phone];
  const set = (col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); };
  if (b.name !== undefined) set('name', b.name || null);
  if (b.email !== undefined) set('email', b.email || null);
  if (b.city !== undefined) set('city', b.city || null);
  if (b.labels !== undefined) set('labels', b.labels.length ? JSON.stringify([...new Set(b.labels)]) : null);
  if (custom) set('custom', JSON.stringify(Object.fromEntries(Object.entries(custom).filter(([, v]) => v !== null))));
  if (sets.length) await exec(`UPDATE wa_contacts SET ${sets.join(', ')} WHERE org_id = $1 AND phone = $2`, p);
  if (b.labels !== undefined) { const had = new Set(j<string[]>(c.labels, []).map((x) => x.toLowerCase())); for (const l of new Set(b.labels)) if (!had.has(l.toLowerCase())) await emit(orgId, 'contact.label_added', phone, { label: l }); }
  ok(res, { saved: true });
}));
/** Labels and lists for many contacts at once. */
contactsRouter.post('/contacts/bulk', manage, limit('contacts bulk', 60), wrap(async (req, res) => {
  const b = parse(z.object({ phones: z.array(z.string().regex(phoneRe)).min(1).max(1000), action: z.enum(['add_label', 'remove_label', 'add_to_list', 'remove_from_list']), value: z.string().trim().min(1).max(80) }), req.body);
  const orgId = orgIdOf(req); let changed = 0;
  const rows = await query(`SELECT phone, labels FROM wa_contacts WHERE org_id = $1 AND phone IN (${b.phones.map((_, i) => `$${i + 2}`).join(',')})`, [orgId, ...b.phones]);
  if (b.action === 'add_to_list' || b.action === 'remove_from_list') {
    const l = await ownList(orgId, parse(uuid, b.value));
    for (const r of rows as any[]) { const x: any = b.action === 'add_to_list' ? await exec(`INSERT IGNORE INTO wa_list_members (list_id, org_id, phone) VALUES ($1,$2,$3)`, [l.id, orgId, r.phone]) : await exec(`DELETE FROM wa_list_members WHERE list_id = $1 AND phone = $2`, [l.id, r.phone]); changed += Number(x?.affectedRows ?? 0); }
  } else {
    const lab = b.value.slice(0, 30);
    for (const r of rows as any[]) {
      const cur = j<string[]>(r.labels, []); const next = b.action === 'add_label' ? (cur.includes(lab) || cur.length >= 8 ? cur : [...cur, lab]) : cur.filter((x) => x !== lab);
      if (next.length !== cur.length) { await exec(`UPDATE wa_contacts SET labels = $3 WHERE org_id = $1 AND phone = $2`, [orgId, r.phone, next.length ? JSON.stringify(next) : null]); changed++; if (b.action === 'add_label') await emit(orgId, 'contact.label_added', r.phone, { label: lab }); }
    }
  }
  ok(res, { changed, found: rows.length });
}));

// ------------------------------------------------------------------ import
const HEAD: Record<string, string[]> = {
  phone: ['phone', 'mobile', 'whatsapp', 'number', 'phone number', 'mobile number', 'contact'], name: ['name', 'full name', 'full_name', 'parent name', 'contact name'],
  email: ['email', 'e-mail', 'email address'], city: ['city', 'location', 'area'], labels: ['labels', 'tags', 'label', 'tag'],
};
/**
 * CSV in, one contact per number. Numbers are normalised, so "98765 43210", "+91-98765-43210" and "919876543210" are the same contact
 * (also within the file). Existing contacts are updated only when asked, and then only fill or add (they never lose labels or fields).
 * Opt-in is recorded only when the person importing confirms the people in the file agreed, with the purpose.
 */
contactsRouter.post('/contacts/import', manage, limit('contacts import', 20), wrap(async (req, res) => {
  const b = parse(z.object({
    csv: z.string().min(5).max(900_000), update_existing: z.boolean().default(false), dry_run: z.boolean().default(false),
    list_id: uuid.nullish(), label: z.string().trim().min(1).max(30).nullish(), consent: z.object({ confirmed: z.literal(true), purpose: z.string().trim().min(2).max(120) }).nullish(),
  }), req.body);
  const orgId = orgIdOf(req); const fields = await fieldsOf(orgId); const list = b.list_id ? await ownList(orgId, b.list_id) : null;
  let table: string[][];
  try { table = parseCsv(b.csv, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true, relax_quotes: true }) as string[][]; }
  catch (e: any) { throw badRequest(`That file could not be read as CSV (${String(e?.message ?? e).slice(0, 100)}). Save it as "CSV UTF-8" and try again.`); }
  if (table.length < 2) throw badRequest('The file has no data rows: one header row, then one contact per row.');
  if (table.length - 1 > 5000) throw badRequest('Import at most 5,000 contacts at a time.');
  const sq = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  const cols = new Map<number, string>(); const ignored: string[] = [];
  table[0]!.forEach((h, i) => {
    const key = Object.keys(HEAD).find((k) => HEAD[k]!.includes(sq(h))) ?? fields.find((f) => sq(f.field_key) === sq(h) || sq(f.label) === sq(h))?.field_key;
    if (key && ![...cols.values()].includes(key)) cols.set(i, key); else if (h.trim()) ignored.push(h);
  });
  if (![...cols.values()].includes('phone')) throw badRequest('The header row needs a "phone" (or "mobile") column.');
  const existing = new Set((await query(`SELECT phone FROM wa_contacts WHERE org_id = $1`, [orgId])).map((r: any) => r.phone));
  const out = { created: 0, updated: 0, unchanged: 0, duplicates_in_file: 0, invalid: [] as { row: number; reason: string }[], ignored_columns: ignored };
  const seen = new Set<string>(); const todo: { phone: string; name: string | null; email: string | null; city: string | null; labels: string[]; custom: Record<string, unknown>; isNew: boolean }[] = [];
  table.slice(1).forEach((r, k) => {
    const row = k + 2; const cell: Record<string, string> = {}; for (const [i, key] of cols) cell[key] = (r[i] ?? '').trim();
    if (Object.values(cell).every((v) => !v)) return;
    const phone = toE164(cell.phone); if (!phone) { out.invalid.push({ row, reason: `"${(cell.phone ?? '').slice(0, 20)}" is not a mobile number` }); return; }
    if (seen.has(phone)) { out.duplicates_in_file++; return; } seen.add(phone);
    const email = cell.email && EMAIL.test(cell.email) ? cell.email.slice(0, 160) : null;
    if (cell.email && !email) { out.invalid.push({ row, reason: `"${cell.email.slice(0, 40)}" is not an email` }); return; }
    let custom: Record<string, unknown> = {};
    try { custom = cleanCustom(fields, Object.fromEntries(fields.filter((f) => cell[f.field_key]).map((f) => [f.field_key, cell[f.field_key]])), false); }
    catch (e: any) { out.invalid.push({ row, reason: String(e?.message ?? e) }); return; }
    const labels = [...new Set([...(cell.labels ?? '').split(/[|;]/).map((x) => x.trim().slice(0, 30)).filter(Boolean), ...(b.label ? [b.label] : [])])].slice(0, 8);
    const isNew = !existing.has(phone);
    if (!isNew && !b.update_existing) { out.unchanged++; if (list || b.consent) todo.push({ phone, name: null, email: null, city: null, labels: [], custom: {}, isNew: false }); return; }
    todo.push({ phone, name: cell.name ? cell.name.slice(0, 80) : null, email, city: cell.city ? cell.city.slice(0, 80) : null, labels, custom, isNew });
  });
  if (!b.dry_run) {
    await assertWithin(orgId, 'contacts', todo.filter((t) => t.isNew).length);   // Phase 44: the whole file fits the plan, or nothing is imported
    for (const t of todo) {
      if (t.isNew) {
        await exec(`INSERT INTO wa_contacts (org_id, phone, name, email, city, labels, custom, channel, source) VALUES ($1,$2,$3,$4,$5,$6,$7,'whatsapp','import')`,
          [orgId, t.phone, t.name, t.email, t.city, t.labels.length ? JSON.stringify(t.labels) : null, Object.keys(t.custom).length ? JSON.stringify(t.custom) : null]);
        out.created++;
      } else if (b.update_existing) {
        const cur = await queryOne(`SELECT labels, custom FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, t.phone]);
        const labels = [...new Set([...j<string[]>(cur?.labels, []), ...t.labels])].slice(0, 8); const custom = { ...j<Record<string, unknown>>(cur?.custom, {}), ...t.custom };
        await exec(`UPDATE wa_contacts SET name = COALESCE(name, $3), email = COALESCE(email, $4), city = COALESCE(city, $5), labels = $6, custom = $7 WHERE org_id = $1 AND phone = $2`,
          [orgId, t.phone, t.name, t.email, t.city, labels.length ? JSON.stringify(labels) : null, Object.keys(custom).length ? JSON.stringify(custom) : null]);
        out.updated++;
      }
      if (list) await exec(`INSERT IGNORE INTO wa_list_members (list_id, org_id, phone) VALUES ($1,$2,$3)`, [list.id, orgId, t.phone]);
      // consent from a file never overrides an opt-out the person sent themselves
      if (b.consent && !(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, t.phone]))) await recordConsent(orgId, t.phone, 'opt_in', 'import', b.consent.purpose, 'Confirmed by the person importing', req.user!.id);
    }
    await audit({ orgId, actor: req.user, action: 'engage.contacts_imported', entityType: 'wa_contacts', entityId: null, next: { created: out.created, updated: out.updated, invalid: out.invalid.length, list: list?.name ?? null, consent: !!b.consent }, req });
  } else { out.created = todo.filter((t) => t.isNew).length; out.updated = b.update_existing ? todo.filter((t) => !t.isNew).length : 0; }
  ok(res, { ...out, dry_run: b.dry_run, invalid: out.invalid.slice(0, 200), invalid_count: out.invalid.length });
}));

// ------------------------------------------------------------------ duplicates: link records that are the same person
/** Possible duplicates: the same email on two records, or a WhatsApp contact and an Instagram / Facebook contact with the same name. */
contactsRouter.get('/contacts-duplicates', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const byEmail = await query(`SELECT LOWER(email) AS k, GROUP_CONCAT(phone ORDER BY first_seen_at SEPARATOR ' ') AS phones FROM wa_contacts WHERE org_id = $1 AND merged_into IS NULL AND email IS NOT NULL GROUP BY LOWER(email) HAVING COUNT(*) > 1 LIMIT 50`, [orgId]);
  const byName = await query(`SELECT LOWER(TRIM(name)) AS k, GROUP_CONCAT(phone ORDER BY first_seen_at SEPARATOR ' ') AS phones FROM wa_contacts WHERE org_id = $1 AND merged_into IS NULL AND name IS NOT NULL AND CHAR_LENGTH(TRIM(name)) >= 4
      GROUP BY LOWER(TRIM(name)) HAVING COUNT(*) > 1 AND SUM(channel = 'whatsapp') >= 1 AND SUM(channel <> 'whatsapp') >= 1 LIMIT 50`, [orgId]);
  const groups = [...byEmail.map((g: any) => ({ reason: 'Same email', key: g.k, phones: String(g.phones).split(' ') })), ...byName.map((g: any) => ({ reason: 'Same name on WhatsApp and Instagram / Facebook', key: g.k, phones: String(g.phones).split(' ') }))];
  const all = [...new Set(groups.flatMap((g) => g.phones))];
  const info = all.length ? await query(`SELECT phone, name, email, channel, first_seen_at, last_in_at FROM wa_contacts WHERE org_id = $1 AND phone IN (${all.map((_, i) => `$${i + 2}`).join(',')})`, [orgId, ...all]) : [];
  const by = new Map(info.map((r: any) => [r.phone, r]));
  ok(res, groups.map((g) => ({ reason: g.reason, contacts: g.phones.map((p) => by.get(p)).filter(Boolean) })));
}));
/**
 * Link records as one person. Nothing is deleted or moved: each record keeps its own chat (a WhatsApp number and an Instagram account
 * are answered on their own channel). The main record gets the others' labels, list memberships and any profile fields it was missing,
 * and the others are hidden from the contact list and shown on the main profile. Unlinking puts them back.
 */
contactsRouter.post('/contacts/merge', manage, wrap(async (req, res) => {
  const b = parse(z.object({ main: z.string().regex(phoneRe), others: z.array(z.string().regex(phoneRe)).min(1).max(10) }), req.body);
  const orgId = orgIdOf(req); if (b.others.includes(b.main)) throw badRequest('Choose a different main record.');
  await tx(async (db) => {
    const main = await queryOne(`SELECT * FROM wa_contacts WHERE org_id = $1 AND phone = $2 FOR UPDATE`, [orgId, b.main], db); if (!main) throw notFound('Contact');
    if (main.merged_into) throw badRequest('The main record is itself linked to another one.');
    const others = await query(`SELECT * FROM wa_contacts WHERE org_id = $1 AND phone IN (${b.others.map((_, i) => `$${i + 2}`).join(',')}) FOR UPDATE`, [orgId, ...b.others], db);
    if (others.length !== b.others.length) throw notFound('Contact');
    let labels = j<string[]>(main.labels, []); let custom = j<Record<string, unknown>>(main.custom, {}); let { name, email, city } = main;
    for (const o of others as any[]) {
      labels = [...new Set([...labels, ...j<string[]>(o.labels, [])])].slice(0, 8); custom = { ...j<Record<string, unknown>>(o.custom, {}), ...custom };
      name ??= o.name; email ??= o.email; city ??= o.city;
      await exec(`INSERT IGNORE INTO wa_list_members (list_id, org_id, phone) SELECT list_id, org_id, $2 FROM wa_list_members WHERE org_id = $1 AND phone = $3`, [orgId, b.main, o.phone], db);
      await exec(`UPDATE wa_contacts SET merged_into = $3 WHERE org_id = $1 AND (phone = $2 OR merged_into = $2)`, [orgId, o.phone, b.main], db);    // records linked to it follow
    }
    await exec(`UPDATE wa_contacts SET labels = $3, custom = $4, name = $5, email = $6, city = $7 WHERE org_id = $1 AND phone = $2`, [orgId, b.main, labels.length ? JSON.stringify(labels) : null, Object.keys(custom).length ? JSON.stringify(custom) : null, name, email, city], db);
  });
  await audit({ orgId, actor: req.user, action: 'engage.contacts_linked', entityType: 'wa_contact', entityId: b.main, next: { linked: b.others }, req });
  ok(res, { main: b.main, linked: b.others });
}));
contactsRouter.post('/contacts/:phone/unlink', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = phoneOf(req.params.phone);
  const r: any = await exec(`UPDATE wa_contacts SET merged_into = NULL WHERE org_id = $1 AND phone = $2 AND merged_into IS NOT NULL`, [orgId, phone]);
  if (!r?.affectedRows) throw badRequest('This record is not linked to another one.');
  await audit({ orgId, actor: req.user, action: 'engage.contact_unlinked', entityType: 'wa_contact', entityId: phone, req });
  ok(res, { unlinked: true });
}));
