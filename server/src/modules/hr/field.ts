import { Router, type Request } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { haversineKm } from '../../lib/geo.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';
import { hrAlert } from './alerts.js';
import { act, addDays, selfOf, settingsOf, tell, today, tzOf, VEHICLES } from './common.js';
import { PURPOSES, analyzeDay, dayBounds, dayDetail, liveOf, pointsOf, type FormField } from './tracking.js';

/**
 * Phase 59, field staff:
 *  1 beat plans (who visits which schools, families or places on a day), 2 "you are at a saved place, check in?" prompt,
 *  3 visits linked to a school or family in the CRM, 4 a short form per visit purpose, 5 kits on visits (see tracking.ts),
 *  6 travel rate by vehicle (tracking.ts), 7 a day summary on WhatsApp at check-out, 8 areas with an outside-area alert (tracking.ts),
 *  9 a team view for reporting managers (only their own direct reports).
 */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const me = (req: Request) => req.user!.id;
const read = requirePerm('hr:read'); const manage = requirePerm('hr:manage');
const json = <T>(v: unknown, d: T): T => (v == null ? d : typeof v === 'string' ? JSON.parse(v) : (v as T));
const ymd = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

// ------------------------------------------------------------------ beats
async function beatOf(orgId: string, where: string, vals: unknown[]) {
  const beats = await query(`SELECT b.id, b.user_id, u.full_name, DATE_FORMAT(b.beat_date, '%Y-%m-%d') AS beat_date, b.note FROM hr_beats b JOIN users u ON u.id = b.user_id WHERE b.org_id = $1 AND ${where} ORDER BY u.full_name`, [orgId, ...vals]);
  if (!beats.length) return [];
  const stops = await query(`SELECT s.*, v.started_at AS visit_started_at, v.outcome AS visit_outcome FROM hr_beat_stops s LEFT JOIN hr_visits v ON v.id = s.visit_id WHERE s.beat_id IN (${beats.map((_, i) => `$${i + 1}`).join(',')}) ORDER BY s.seq`, beats.map((b: any) => b.id));
  return beats.map((b: any) => {
    const st = stops.filter((s: any) => s.beat_id === b.id).map((s: any) => ({ id: s.id, seq: s.seq, title: s.title, purpose: s.purpose, partner_id: s.partner_id, learner_id: s.learner_id, location_id: s.location_id,
      lat: s.lat == null ? null : Number(s.lat), lng: s.lng == null ? null : Number(s.lng), visit_id: s.visit_id, done_at: s.done_at, skipped_reason: s.skipped_reason, visit_outcome: s.visit_outcome ?? null,
      status: s.done_at ? 'done' : s.skipped_reason ? 'skipped' : s.visit_id ? 'in_progress' : 'planned' }));
    return { ...b, stops: st, done: st.filter((s) => s.status === 'done').length, skipped: st.filter((s) => s.status === 'skipped').length, total: st.length };
  });
}
const stopIn = z.object({ partner_id: uuid.nullish(), learner_id: uuid.nullish(), location_id: uuid.nullish(), title: z.string().trim().max(160).nullish(),
  lat: z.coerce.number().min(-90).max(90).nullish(), lng: z.coerce.number().min(-180).max(180).nullish(), purpose: z.enum(PURPOSES).default('meeting') });
/** Work out a stop's name and position from what it points to. */
async function resolveStop(orgId: string, s: z.infer<typeof stopIn>) {
  let title = s.title || ''; let lat = s.lat ?? null; let lng = s.lng ?? null;
  if (s.partner_id) {
    const p = await queryOne(`SELECT name, lat, lng FROM demo_partners WHERE id = $1 AND org_id = $2`, [s.partner_id, orgId]); if (!p) throw notFound('School');
    title ||= p.name; if (lat == null && p.lat != null) { lat = Number(p.lat); lng = Number(p.lng); }
  }
  if (s.learner_id) {
    const l = await queryOne(`SELECT full_name FROM learners WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [s.learner_id, orgId]); if (!l) throw notFound('Family');
    title ||= l.full_name;
  }
  if (s.location_id) {
    const l = await queryOne(`SELECT name, lat, lng FROM hr_locations WHERE id = $1 AND org_id = $2`, [s.location_id, orgId]); if (!l) throw notFound('Work location');
    title ||= l.name; if (lat == null) { lat = Number(l.lat); lng = Number(l.lng); }
  }
  if (!title || title.length < 2) throw badRequest('Give each stop a name, or pick a school, family or saved place.');
  return { title, lat, lng };
}

export const fieldRouter = Router();
fieldRouter.use(requireOrg);
fieldRouter.get('/beats', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const d = parse(z.object({ date: date.optional() }), req.query).date ?? await today(orgId);
  ok(res, { date: d, beats: await beatOf(orgId, 'b.beat_date = $2', [d]) });
}));
/** Plan (or re-plan) one person's day. Stops already visited or skipped are kept; the rest are replaced in the order given. */
fieldRouter.put('/beats', manage, wrap(async (req, res) => {
  const b = parse(z.object({ user_id: uuid, beat_date: date, note: z.string().trim().max(500).nullish(), stops: z.array(stopIn).max(40) }), req.body); const orgId = orgIdOf(req);
  if (!(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND user_id = $2 AND status <> 'exited'`, [orgId, b.user_id]))) throw notFound('Employee');
  if (b.beat_date < addDays(await today(orgId), -1)) throw badRequest('Plan today or a later day.');
  const resolved: (z.infer<typeof stopIn> & { title: string; lat: number | null; lng: number | null })[] = []; for (const s of b.stops) resolved.push({ ...s, ...(await resolveStop(orgId, s)) });
  const id = await tx(async (db) => {
    let beat = await queryOne(`SELECT id FROM hr_beats WHERE org_id = $1 AND user_id = $2 AND beat_date = $3 FOR UPDATE`, [orgId, b.user_id, b.beat_date], db);
    if (!beat) { beat = { id: newId() }; await exec(`INSERT INTO hr_beats (id, org_id, user_id, beat_date, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [beat.id, orgId, b.user_id, b.beat_date, b.note || null, me(req)], db); }
    else await exec(`UPDATE hr_beats SET note = $2 WHERE id = $1`, [beat.id, b.note || null], db);
    await exec(`DELETE FROM hr_beat_stops WHERE beat_id = $1 AND done_at IS NULL AND skipped_reason IS NULL AND visit_id IS NULL`, [beat.id], db);
    const kept = Number((await queryOne(`SELECT COALESCE(MAX(seq),0) AS n FROM hr_beat_stops WHERE beat_id = $1`, [beat.id], db)).n);
    let seq = kept;
    for (const s of resolved) {
      seq++;
      await exec(`INSERT INTO hr_beat_stops (id, org_id, beat_id, seq, partner_id, learner_id, location_id, title, lat, lng, purpose) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [newId(), orgId, beat.id, seq, s.partner_id ?? null, s.learner_id ?? null, s.location_id ?? null, s.title, s.lat, s.lng, s.purpose], db);
    }
    return beat.id as string;
  });
  await tell(orgId, [b.user_id], `Your plan for ${b.beat_date}`, `${resolved.length} stop(s): ${resolved.map((s) => s.title).slice(0, 5).join(', ')}${resolved.length > 5 ? '…' : ''}`, '/hrms/me/plan');
  await audit({ orgId, actor: req.user, action: 'hr.beat_planned', entityType: 'hr_beat', entityId: id, next: { user_id: b.user_id, date: b.beat_date, stops: resolved.length }, req });
  ok(res, (await beatOf(orgId, 'b.id = $2', [id]))[0]);
}));
/** Copy a plan to other days (for a weekly round). Days that already have a plan are left alone. */
fieldRouter.post('/beats/:id/copy', manage, wrap(async (req, res) => {
  const b = parse(z.object({ dates: z.array(date).min(1).max(31) }), req.body); const orgId = orgIdOf(req);
  const src = await queryOne(`SELECT * FROM hr_beats WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgId]); if (!src) throw notFound('Plan');
  const stops = await query(`SELECT * FROM hr_beat_stops WHERE beat_id = $1 ORDER BY seq`, [src.id]); const d = await today(orgId);
  const made: string[] = []; const skipped: string[] = [];
  for (const day of [...new Set(b.dates)]) {
    if (day < d || await queryOne(`SELECT 1 AS x FROM hr_beats WHERE org_id = $1 AND user_id = $2 AND beat_date = $3`, [orgId, src.user_id, day])) { skipped.push(day); continue; }
    await tx(async (db) => {
      const id = newId(); await exec(`INSERT INTO hr_beats (id, org_id, user_id, beat_date, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [id, orgId, src.user_id, day, src.note, me(req)], db);
      for (const s of stops) await exec(`INSERT INTO hr_beat_stops (id, org_id, beat_id, seq, partner_id, learner_id, location_id, title, lat, lng, purpose) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [newId(), orgId, id, s.seq, s.partner_id, s.learner_id, s.location_id, s.title, s.lat, s.lng, s.purpose], db);
    });
    made.push(day);
  }
  await audit({ orgId, actor: req.user, action: 'hr.beat_copied', entityType: 'hr_beat', entityId: src.id, next: { made }, req });
  ok(res, { made, skipped });
}));
fieldRouter.delete('/beats/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const b = await queryOne(`SELECT id FROM hr_beats WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!b) throw notFound('Plan');
  if (await queryOne(`SELECT 1 AS x FROM hr_beat_stops WHERE beat_id = $1 AND (done_at IS NOT NULL OR visit_id IS NOT NULL OR skipped_reason IS NOT NULL)`, [id])) throw conflict('Some stops were already visited or skipped. Edit the plan instead.', 'BEAT_STARTED');
  await exec(`DELETE FROM hr_beats WHERE id = $1`, [id]);
  await audit({ orgId, actor: req.user, action: 'hr.beat_deleted', entityType: 'hr_beat', entityId: id, req });
  ok(res, { deleted: true });
}));
/** Planned against done, per person, for a date range. */
fieldRouter.get('/beats/report', read, wrap(async (req, res) => {
  const q = parse(z.object({ from: date, to: date }), req.query); const orgId = orgIdOf(req);
  if (q.to < q.from) throw badRequest('The end date is before the start date.');
  ok(res, (await query(`SELECT b.user_id, u.full_name, COUNT(DISTINCT b.id) AS days, COUNT(s.id) AS planned, SUM(s.done_at IS NOT NULL) AS done, SUM(s.skipped_reason IS NOT NULL) AS skipped
     FROM hr_beats b JOIN users u ON u.id = b.user_id LEFT JOIN hr_beat_stops s ON s.beat_id = b.id WHERE b.org_id = $1 AND b.beat_date BETWEEN $2 AND $3 GROUP BY b.user_id, u.full_name ORDER BY u.full_name`, [orgId, q.from, q.to]))
    .map((r: any) => ({ ...r, days: Number(r.days), planned: Number(r.planned), done: Number(r.done ?? 0), skipped: Number(r.skipped ?? 0),
      missed: Number(r.planned) - Number(r.done ?? 0) - Number(r.skipped ?? 0), done_pct: Number(r.planned) ? Math.round(Number(r.done ?? 0) / Number(r.planned) * 100) : null })));
}));
/** Schools and families to pick for a plan (HR sees all of them). */
fieldRouter.get('/pickers', read, wrap(async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(80).default('') }), req.query); ok(res, await pickers(orgIdOf(req), q.q, null));
}));
async function pickers(orgId: string, q: string, onlyFor: string | null) {
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const schools = await query(`SELECT id, name, address, lat, lng, stage FROM demo_partners WHERE org_id = $1 AND name LIKE $2 ORDER BY name LIMIT 20`, [orgId, like]);
  // staff see only families they look after (their leads or follow-ups); HR sees all
  const families = await query(`SELECT l.id, l.full_name FROM learners l WHERE l.org_id = $1 AND l.deleted_at IS NULL AND l.full_name LIKE $2
     ${onlyFor ? `AND (EXISTS (SELECT 1 FROM crm_leads c WHERE c.learner_id = l.id AND c.counsellor_user_id = $3) OR EXISTS (SELECT 1 FROM follow_ups f WHERE f.learner_id = l.id AND f.assigned_to = $3 AND f.status = 'open'))` : ''}
     ORDER BY l.full_name LIMIT 20`, [orgId, like, ...(onlyFor ? [onlyFor] : [])]);
  return { schools: schools.map((s: any) => ({ ...s, lat: s.lat == null ? null : Number(s.lat), lng: s.lng == null ? null : Number(s.lng) })), families };
}

// ------------------------------------------------------------------ visit forms
const fieldIn = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Keys use small letters, digits and _.'), label: z.string().trim().min(1).max(120),
  type: z.enum(['text', 'number', 'yesno', 'choice']), options: z.array(z.string().trim().min(1).max(60)).max(12).optional(), required: z.boolean().default(false) });
fieldRouter.get('/forms', read, wrap(async (req, res) => {
  ok(res, (await query(`SELECT purpose, fields, active, updated_at FROM hr_visit_forms WHERE org_id = $1 ORDER BY purpose`, [orgIdOf(req)])).map((f: any) => ({ ...f, fields: json(f.fields, []), active: !!f.active })));
}));
fieldRouter.put('/forms/:purpose', manage, wrap(async (req, res) => {
  const purpose = parse(z.enum(PURPOSES), req.params.purpose);
  const b = parse(z.object({ fields: z.array(fieldIn).max(20), active: z.boolean().default(true) }), req.body); const orgId = orgIdOf(req);
  if (new Set(b.fields.map((f) => f.key)).size !== b.fields.length) throw badRequest('Each question needs its own key.');
  for (const f of b.fields) if (f.type === 'choice' && (f.options?.length ?? 0) < 2) throw badRequest(`Give at least two choices for "${f.label}".`);
  await exec(`INSERT INTO hr_visit_forms (id, org_id, purpose, fields, active, updated_by) VALUES ($1,$2,$3,$4,$5,$6) ON DUPLICATE KEY UPDATE fields = VALUES(fields), active = VALUES(active), updated_by = VALUES(updated_by)`,
    [newId(), orgId, purpose, JSON.stringify(b.fields), b.active, me(req)]);
  await audit({ orgId, actor: req.user, action: 'hr.visit_form_saved', entityType: 'hr_visit_form', entityId: purpose, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ areas (territories)
const poly = z.array(z.tuple([z.coerce.number().min(-90).max(90), z.coerce.number().min(-180).max(180)])).min(3, 'Mark at least three corners.').max(200);
const areaIn = z.object({ name: z.string().trim().min(2).max(80), polygon: poly, color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#2563eb') });
fieldRouter.get('/areas', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, (await query(`SELECT t.id, t.name, t.polygon, t.color, (SELECT COUNT(*) FROM hr_employees e WHERE e.territory_id = t.id AND e.status <> 'exited') AS people FROM hr_territories t WHERE t.org_id = $1 ORDER BY t.name`, [orgId]))
    .map((t: any) => ({ ...t, polygon: json(t.polygon, []), people: Number(t.people) })));
}));
fieldRouter.post('/areas', manage, wrap(async (req, res) => {
  const b = parse(areaIn, req.body); const orgId = orgIdOf(req); const id = newId();
  if (await queryOne(`SELECT 1 AS x FROM hr_territories WHERE org_id = $1 AND name = $2`, [orgId, b.name])) throw conflict('An area with this name exists.', 'DUPLICATE');
  await exec(`INSERT INTO hr_territories (id, org_id, name, polygon, color) VALUES ($1,$2,$3,$4,$5)`, [id, orgId, b.name, JSON.stringify(b.polygon), b.color]);
  await audit({ orgId, actor: req.user, action: 'hr.area_created', entityType: 'hr_territory', entityId: id, next: { name: b.name }, req });
  ok(res, { id }, undefined, 201);
}));
fieldRouter.put('/areas/:id', manage, wrap(async (req, res) => {
  const b = parse(areaIn, req.body); const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  if (await queryOne(`SELECT 1 AS x FROM hr_territories WHERE org_id = $1 AND name = $2 AND id <> $3`, [orgId, b.name, id])) throw conflict('An area with this name exists.', 'DUPLICATE');
  const r = await exec(`UPDATE hr_territories SET name = $3, polygon = $4, color = $5 WHERE id = $1 AND org_id = $2`, [id, orgId, b.name, JSON.stringify(b.polygon), b.color]);
  if (!r.affectedRows) throw notFound('Area');
  await audit({ orgId, actor: req.user, action: 'hr.area_updated', entityType: 'hr_territory', entityId: id, next: { name: b.name }, req });
  ok(res, { saved: true });
}));
fieldRouter.delete('/areas/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  if (!(await queryOne(`SELECT 1 AS x FROM hr_territories WHERE id = $1 AND org_id = $2`, [id, orgId]))) throw notFound('Area');
  await exec(`UPDATE hr_employees SET territory_id = NULL WHERE org_id = $1 AND territory_id = $2`, [orgId, id]);
  await exec(`DELETE FROM hr_territories WHERE id = $1`, [id]);
  await audit({ orgId, actor: req.user, action: 'hr.area_deleted', entityType: 'hr_territory', entityId: id, req });
  ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ employee extras (vehicle, area, branch, UAN, PAN, contract end)
const panRe = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
fieldRouter.put('/employees/:userId', manage, wrap(async (req, res) => {
  const b = parse(z.object({ vehicle_type: z.enum([...VEHICLES, 'none']).nullish(), territory_id: uuid.nullish(), branch_id: z.string().max(36).nullish(),
    uan: z.string().regex(/^\d{12}$/, 'The UAN has 12 digits.').nullish().or(z.literal('')), pan: z.string().trim().toUpperCase().regex(panRe, 'Enter a valid PAN, like ABCDE1234F.').nullish().or(z.literal('')),
    contract_end: date.nullish().or(z.literal('')) }).partial(), req.body);
  const orgId = orgIdOf(req); const userId = parse(uuid, req.params.userId);
  if (!(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, userId]))) throw notFound('Employee');
  if (b.territory_id && !(await queryOne(`SELECT 1 AS x FROM hr_territories WHERE id = $1 AND org_id = $2`, [b.territory_id, orgId]))) throw notFound('Area');
  if (b.branch_id && !(await queryOne(`SELECT 1 AS x FROM branches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.branch_id, orgId]))) throw notFound('Branch');
  const sets: string[] = []; const vals: unknown[] = [orgId, userId];
  for (const k of ['vehicle_type', 'territory_id', 'branch_id', 'uan', 'pan', 'contract_end'] as const) {
    if (!(k in b)) continue; vals.push(b[k] === '' ? null : b[k] ?? null); sets.push(`${k} = $${vals.length}`);
    if (k === 'contract_end') sets.push('contract_reminded_stage = NULL');
  }
  if (sets.length) await exec(`UPDATE hr_employees SET ${sets.join(', ')} WHERE org_id = $1 AND user_id = $2`, vals);
  await audit({ orgId, actor: req.user, action: 'hr.employee_extras', entityType: 'user', entityId: userId, next: { ...b, pan: b.pan ? 'set' : b.pan, uan: b.uan ? 'set' : b.uan }, req });
  ok(res, { saved: true });
}));
fieldRouter.get('/employees', read, wrap(async (req, res) => {
  ok(res, await query(`SELECT e.user_id, u.full_name, e.employee_code, e.vehicle_type, e.territory_id, e.branch_id, e.uan, e.pan, DATE_FORMAT(e.contract_end, '%Y-%m-%d') AS contract_end, e.reporting_manager_id
     FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.status <> 'exited' ORDER BY u.full_name`, [orgIdOf(req)]));
}));

// ------------------------------------------------------------------ the employee: today's plan, forms, nearby place, team
export const fieldSelfRouter = Router();
fieldSelfRouter.use(requireOrg, requirePerm('hr:self'));
fieldSelfRouter.get('/beat', wrap(async (req, res) => {
  const orgId = orgIdOf(req); await selfOf(orgId, me(req)); const d = parse(z.object({ date: date.optional() }), req.query).date ?? await today(orgId);
  ok(res, { date: d, beat: (await beatOf(orgId, 'b.user_id = $2 AND b.beat_date = $3', [me(req), d]))[0] ?? null });
}));
fieldSelfRouter.post('/beat/stops/:id/skip', wrap(async (req, res) => {
  const b = parse(z.object({ reason: z.string().trim().min(3, 'Say why.').max(300) }), req.body); const orgId = orgIdOf(req);
  const s = await queryOne(`SELECT s.id, s.title, s.done_at, s.visit_id FROM hr_beat_stops s JOIN hr_beats t ON t.id = s.beat_id WHERE s.id = $1 AND t.org_id = $2 AND t.user_id = $3`, [parse(uuid, req.params.id), orgId, me(req)]);
  if (!s) throw notFound('Planned stop'); if (s.done_at || s.visit_id) throw conflict('This stop was already visited.', 'STOP_DONE');
  await exec(`UPDATE hr_beat_stops SET skipped_reason = $2 WHERE id = $1`, [s.id, b.reason]);
  await act(orgId, me(req), me(req), 'beat_stop_skipped', `${s.title}: ${b.reason}`);
  ok(res, { saved: true });
}));
fieldSelfRouter.get('/forms', wrap(async (req, res) => {
  ok(res, Object.fromEntries((await query(`SELECT purpose, fields FROM hr_visit_forms WHERE org_id = $1 AND active = TRUE`, [orgIdOf(req)])).map((f: any) => [f.purpose, json<FormField[]>(f.fields, [])])));
}));
fieldSelfRouter.get('/pickers', wrap(async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(80).default('') }), req.query); ok(res, await pickers(orgIdOf(req), q.q, me(req)));
}));
/** "You are at X": a saved work place whose circle you are in, or one of today's planned stops within 200 m. Used only while the page is open. */
fieldSelfRouter.get('/nearby', wrap(async (req, res) => {
  const q = parse(z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180), accuracy: z.coerce.number().min(0).max(100000).optional() }), req.query);
  const orgId = orgIdOf(req); await selfOf(orgId, me(req));
  if ((q.accuracy ?? 0) > 300) return ok(res, { place: null, stop: null, reason: 'rough_location' });
  const here = { lat: q.lat, lng: q.lng };
  let place: any = null;
  for (const l of await query(`SELECT id, name, lat, lng, radius_m FROM hr_locations WHERE org_id = $1 AND active = TRUE`, [orgId])) {
    const m = haversineKm(here, { lat: Number(l.lat), lng: Number(l.lng) }) * 1000;
    if (m <= Number(l.radius_m) && (!place || m < place.distance_m)) place = { id: l.id, name: l.name, distance_m: Math.round(m) };
  }
  const beat = (await beatOf(orgId, 'b.user_id = $2 AND b.beat_date = $3', [me(req), await today(orgId)]))[0];
  let stop: any = null;
  for (const s of beat?.stops ?? []) {
    if (s.status !== 'planned' || s.lat == null || s.lng == null) continue;
    const m = haversineKm(here, { lat: s.lat, lng: s.lng }) * 1000;
    if (m <= 200 && (!stop || m < stop.distance_m)) stop = { ...s, distance_m: Math.round(m) };
  }
  const open = await queryOne(`SELECT id, kind FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND check_out_at IS NULL LIMIT 1`, [orgId, me(req)]);
  ok(res, { place, stop, checked_in: !!open });
}));
async function myReport(orgId: string, managerId: string, userId: string) {
  if (!(await queryOne(`SELECT 1 AS x FROM hr_employees WHERE org_id = $1 AND user_id = $2 AND reporting_manager_id = $3`, [orgId, userId, managerId]))) throw forbidden('This person does not report to you.');
}
/** Team view: a reporting manager sees only their own direct reports (the same data HR sees for them). */
fieldSelfRouter.get('/team', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const live = await liveOf(orgId, me(req));
  const d = live.date; const beats = await beatOf(orgId, `b.beat_date = $2 AND b.user_id IN (SELECT user_id FROM hr_employees WHERE org_id = $1 AND reporting_manager_id = $3)`, [d, me(req)]);
  ok(res, { ...live, beats });
}));
fieldSelfRouter.get('/team/day/:userId', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const userId = parse(uuid, req.params.userId); await myReport(orgId, me(req), userId);
  const d = parse(z.object({ date: date.optional() }), req.query).date ?? await today(orgId);
  const e = await queryOne(`SELECT u.full_name, e.employee_code, e.department FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, userId]);
  await audit({ orgId, actor: req.user, action: 'hr.team_route_viewed', entityType: 'user', entityId: userId, next: { date: d }, req });
  ok(res, { employee: e, ...(await dayDetail(orgId, userId, d)) });
}));

// ------------------------------------------------------------------ 7. the day summary at check-out
/** In the app (always) and on WhatsApp (only with an approved template and the person's opt-in). Never blocks the check-out. */
export async function daySummary(orgId: string, userId: string) {
  try {
    const d = await today(orgId); const { from, to } = await dayBounds(orgId, d); const tz = await tzOf(orgId);
    const e = await queryOne(`SELECT u.full_name, e.reporting_manager_id, e.track_on FROM hr_employees e JOIN users u ON u.id = e.user_id WHERE e.org_id = $1 AND e.user_id = $2`, [orgId, userId]);
    if (!e) return null;
    const mins = Number((await queryOne(`SELECT COALESCE(SUM(minutes),0) AS m FROM hr_attendance WHERE org_id = $1 AND user_id = $2 AND work_date = $3 AND check_out_at IS NOT NULL`, [orgId, userId, d])).m);
    const visits = Number((await queryOne(`SELECT COUNT(*) AS n FROM hr_visits WHERE org_id = $1 AND user_id = $2 AND started_at >= $3 AND started_at < $4`, [orgId, userId, from, to])).n);
    const km = e.track_on ? analyzeDay(await pointsOf(orgId, userId, from, to)).km : 0;
    const hours = `${Math.floor(mins / 60)}h ${mins % 60}m`;
    const pretty = new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }).format(zonedToUtc(d, '12:00', tz));
    const values = [e.full_name, pretty, `${km}`, `${visits}`, hours];
    await tell(orgId, [userId], `Your day: ${hours}`, `${visits} visit(s), ${km} km (GPS estimate).`, '/hrms/me/tracking');
    const mine = await hrAlert(orgId, userId, 'daily_summary', values);
    const s = await settingsOf(orgId);
    if (s.daily_summary_manager && e.reporting_manager_id) {
      await tell(orgId, [e.reporting_manager_id], `${e.full_name} checked out: ${hours}`, `${visits} visit(s), ${km} km (GPS estimate).`, '/hrms/me/team');
      await hrAlert(orgId, e.reporting_manager_id, 'daily_summary', values);
    }
    return { values, whatsapp: mine };
  } catch (err: any) { logger.warn({ err: err?.message }, 'day summary failed'); return null; }
}
