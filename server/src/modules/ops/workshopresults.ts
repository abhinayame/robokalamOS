import { Router } from 'express';
import { z } from 'zod';
import { exec, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { isShortLink, parseLocation, roadKm, SHORT_LINK_HINT } from '../../lib/geo.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { trainerCheck } from './workshopextras.js';

/**
 * Phase 55, around school workshops:
 *  1. Results per school: students listed → certificates → parents who wrote on WhatsApp → enquiries → children who joined.
 *     Every number is counted from records (no estimates). "Joined" means the enquiry was converted (enrolled in a batch).
 *  9. Trainer suggestions: free trainers for the day, nearest first, from the places staff saved (pasted map links). Distances are
 *     straight-line × 1.3, shown as an estimate; travel is estimated only with the organization's own per-km rate.
 * Mounted at /api/workshops before the other workshop routers.
 */
export const workshopResults = Router();
workshopResults.use(requireOrg);
const read = requirePerm('crm:read'); const manage = requirePerm('crm:manage');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-15.');
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const iso = (d: any) => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

// ------------------------------------------------------------------ 1. results
export async function workshopFunnel(orgId: string, from: string | null, to: string | null) {
  const p: unknown[] = [orgId]; let where = `w.org_id = $1 AND w.status <> 'cancelled'`;
  if (from) { p.push(from); where += ` AND w.workshop_date >= $${p.length}`; }
  if (to) { p.push(to); where += ` AND w.workshop_date <= $${p.length}`; }
  const rows = await query(`SELECT w.id, w.school_name, w.partner_id, w.workshop_date, w.status, p.name AS partner_name,
      (SELECT COUNT(*) FROM workshop_students s WHERE s.workshop_id = w.id) AS students,
      (SELECT COUNT(*) FROM certificates c WHERE c.workshop_id = w.id AND c.revoked_at IS NULL) AS certificates,
      (SELECT COUNT(DISTINCT pc.student_id) FROM workshop_parent_chats pc WHERE pc.workshop_id = w.id) AS parents_wrote,
      (SELECT COUNT(DISTINCT pc.lead_learner_id) FROM workshop_parent_chats pc WHERE pc.workshop_id = w.id AND pc.lead_learner_id IS NOT NULL) AS enquiries,
      (SELECT COUNT(DISTINCT pc.lead_learner_id) FROM workshop_parent_chats pc JOIN crm_leads cl ON cl.learner_id = pc.lead_learner_id
         WHERE pc.workshop_id = w.id AND (cl.lead_status = 'converted' OR cl.converted_at IS NOT NULL)) AS joined
    FROM school_workshops w LEFT JOIN demo_partners p ON p.id = w.partner_id WHERE ${where} ORDER BY w.workshop_date IS NULL, w.workshop_date DESC LIMIT 500`, p);
  const workshops = rows.map((r: any) => {
    const n = { students: Number(r.students), certificates: Number(r.certificates), parents_wrote: Number(r.parents_wrote), enquiries: Number(r.enquiries), joined: Number(r.joined) };
    return { id: r.id, school: r.partner_name ?? r.school_name, partner_id: r.partner_id, workshop_date: iso(r.workshop_date), status: r.status, ...n,
      reply_rate: pct(n.parents_wrote, n.certificates), join_rate: pct(n.joined, n.students) };
  }).filter((w: any) => w.students > 0 || w.status === 'done');
  // per school (a school with several workshops is one row)
  const by = new Map<string, any>();
  for (const w of workshops) {
    const k = w.partner_id ?? `name:${w.school.toLowerCase()}`;
    const s = by.get(k) ?? { school: w.school, partner_id: w.partner_id, workshops: 0, students: 0, certificates: 0, parents_wrote: 0, enquiries: 0, joined: 0, last_date: null as string | null };
    s.workshops++; for (const f of ['students', 'certificates', 'parents_wrote', 'enquiries', 'joined'] as const) s[f] += w[f];
    if (w.workshop_date && (!s.last_date || w.workshop_date > s.last_date)) s.last_date = w.workshop_date;
    by.set(k, s);
  }
  const schools = [...by.values()].map((s) => ({ ...s, reply_rate: pct(s.parents_wrote, s.certificates), join_rate: pct(s.joined, s.students) }))
    .sort((a, b) => b.joined - a.joined || (b.join_rate ?? 0) - (a.join_rate ?? 0) || b.students - a.students);
  const t = schools.reduce((a, s) => ({ students: a.students + s.students, certificates: a.certificates + s.certificates, parents_wrote: a.parents_wrote + s.parents_wrote, enquiries: a.enquiries + s.enquiries, joined: a.joined + s.joined }),
    { students: 0, certificates: 0, parents_wrote: 0, enquiries: 0, joined: 0 });
  return { totals: { ...t, workshops: workshops.length, reply_rate: pct(t.parents_wrote, t.certificates), join_rate: pct(t.joined, t.students) }, schools, workshops };
}
workshopResults.get('/extras/results', read, wrap(async (req, res) => {
  const q = parse(z.object({ from: day.optional(), to: day.optional() }), req.query);
  ok(res, await workshopFunnel(orgIdOf(req), q.from ?? null, q.to ?? null));
}));

// ------------------------------------------------------------------ 9. places and trainer suggestions
const placeBody = z.object({ location: z.string().trim().max(1000).nullish(), label: z.string().trim().max(160).nullish() });
function readPlace(input: string | null | undefined) {
  if (!input) return null;
  if (isShortLink(input)) throw badRequest(`That is a short link, which hides the place. ${SHORT_LINK_HINT}`, [{ field: 'location', message: 'Paste the full link or the two numbers.' }]);
  const at = parseLocation(input); if (!at) throw badRequest(`Could not find the place in that. ${SHORT_LINK_HINT}`, [{ field: 'location', message: 'Paste a Google Maps link or "17.3850, 78.4867".' }]);
  return at;
}
workshopResults.get('/extras/places', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const s = await queryOne(`SELECT travel_rate_paise_per_km FROM workshop_settings WHERE org_id = $1`, [orgId]);
  ok(res, {
    travel_rate_per_km: s?.travel_rate_paise_per_km == null ? null : (Number(s.travel_rate_paise_per_km) / 100).toFixed(2),
    trainers: await query(`SELECT u.id, u.full_name, t.label, t.lat, t.lng FROM users u LEFT JOIN trainer_locations t ON t.user_id = u.id
        WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code = 'teacher') ORDER BY u.full_name`, [orgId]),
    schools: await query(`SELECT id, name, address, lat, lng FROM demo_partners WHERE org_id = $1 AND active = TRUE ORDER BY name`, [orgId]),
  });
}));
workshopResults.put('/extras/places/rate', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ travel_rate_per_km: z.number().min(0).max(1000).nullable() }), req.body);
  await exec(`INSERT INTO workshop_settings (org_id, travel_rate_paise_per_km, updated_by) VALUES ($1,$2,$3) ON DUPLICATE KEY UPDATE travel_rate_paise_per_km = VALUES(travel_rate_paise_per_km), updated_by = VALUES(updated_by)`,
    [orgId, b.travel_rate_per_km == null ? null : Math.round(b.travel_rate_per_km * 100), req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'workshop.travel_rate', entityType: 'workshop_settings', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));
workshopResults.put('/extras/places/trainer/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const b = parse(placeBody, req.body);
  if (!(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [id, orgId]))) throw notFound('Trainer');
  const at = readPlace(b.location);
  if (!at) await exec(`DELETE FROM trainer_locations WHERE user_id = $1 AND org_id = $2`, [id, orgId]);
  else await exec(`INSERT INTO trainer_locations (user_id, org_id, label, lat, lng, updated_by) VALUES ($1,$2,$3,$4,$5,$6) ON DUPLICATE KEY UPDATE label = VALUES(label), lat = VALUES(lat), lng = VALUES(lng), updated_by = VALUES(updated_by)`,
    [id, orgId, b.label ?? null, at.lat, at.lng, req.user!.id]);
  ok(res, { lat: at?.lat ?? null, lng: at?.lng ?? null });
}));
workshopResults.put('/extras/places/school/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const b = parse(placeBody.extend({ address: z.string().trim().max(300).nullish() }), req.body);
  const at = readPlace(b.location);
  const r: any = await exec(`UPDATE demo_partners SET lat = $3, lng = $4, address = COALESCE($5, address) WHERE id = $1 AND org_id = $2`, [id, orgId, at?.lat ?? null, at?.lng ?? null, b.address ?? null]);
  if (!Number(r?.affectedRows)) throw notFound('School');
  ok(res, { lat: at?.lat ?? null, lng: at?.lng ?? null });
}));

/** Free trainers for a workshop day, nearest first. Trainers without a saved place come last (no distance). */
export async function suggestTrainers(orgId: string, opts: { date: string; at: { lat: number; lng: number } | null; exceptWorkshop: string | null }) {
  const s = await queryOne(`SELECT travel_rate_paise_per_km FROM workshop_settings WHERE org_id = $1`, [orgId]);
  const rate = s?.travel_rate_paise_per_km == null ? null : Number(s.travel_rate_paise_per_km);
  const trainers = await query(`SELECT u.id, u.full_name, t.lat, t.lng, t.label FROM users u LEFT JOIN trainer_locations t ON t.user_id = u.id
      WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code = 'teacher')`, [orgId]);
  const out = [];
  for (const t of trainers) {
    const c = await trainerCheck(orgId, t.id, opts.date, opts.exceptWorkshop);
    const here = t.lat == null ? null : { lat: Number(t.lat), lng: Number(t.lng) };
    const km = here && opts.at ? roadKm(here, opts.at) : null;
    out.push({ id: t.id, full_name: t.full_name, from: t.label, free: c.blocks.length === 0, blocks: c.blocks, warning: c.warning, km_estimate: km,
      travel_estimate: km != null && rate != null ? (Math.round(km * 2 * rate) / 100).toFixed(2) : null });   // there and back
  }
  out.sort((a, b) => Number(b.free) - Number(a.free) || (a.km_estimate ?? 1e9) - (b.km_estimate ?? 1e9) || a.full_name.localeCompare(b.full_name));
  return { travel_rate_per_km: rate == null ? null : (rate / 100).toFixed(2), place_known: !!opts.at, trainers: out };
}
workshopResults.get('/extras/suggest-trainers', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const q = parse(z.object({ date: day, workshop_id: uuid.optional(), partner_id: uuid.optional(), location: z.string().max(1000).optional() }), req.query);
  let at: { lat: number; lng: number } | null = q.location ? readPlace(q.location) : null;
  if (!at && q.workshop_id) {
    const w = await queryOne(`SELECT w.lat, w.lng, p.lat AS plat, p.lng AS plng FROM school_workshops w LEFT JOIN demo_partners p ON p.id = w.partner_id WHERE w.id = $1 AND w.org_id = $2`, [q.workshop_id, orgId]);
    if (!w) throw notFound('Workshop');
    at = w.lat != null ? { lat: Number(w.lat), lng: Number(w.lng) } : w.plat != null ? { lat: Number(w.plat), lng: Number(w.plng) } : null;
  }
  if (!at && q.partner_id) {
    const p = await queryOne(`SELECT lat, lng FROM demo_partners WHERE id = $1 AND org_id = $2`, [q.partner_id, orgId]);
    if (p?.lat != null) at = { lat: Number(p.lat), lng: Number(p.lng) };
  }
  ok(res, await suggestTrainers(orgId, { date: q.date, at, exceptWorkshop: q.workshop_id ?? null }));
}));
