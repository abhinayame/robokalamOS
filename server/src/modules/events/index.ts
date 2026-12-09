import { Router } from 'express';
import { z } from 'zod';
import { Params, exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { normalizeMobile } from '../../lib/phone.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { toPaise } from '../fees/money.js';
import { getPaymentProvider, isConfigured as paymentsConfigured } from '../fees/razorpay.js';
import { applyPayment } from '../fees/service.js';

/**
 * Phase 45: competitions and events (robotics league, science fair, hackathon, open house). Staff create an event, families register a
 * team (one child or several) on a public page or staff add one; a fee is paid through a Razorpay link and recorded in Fees only when
 * Razorpay's signed webhook confirms it. The day before, teams get a reminder; afterwards staff record results and issue participation
 * certificates from an existing design. Children are matched to existing learners by the parent's mobile and the child's name, so
 * registering never makes a second copy of a family.
 */
export const eventsRouter = Router();        // /api/events (staff)
export const publicEvents = Router();        // mounted at /api/public
eventsRouter.use(requireOrg);
const manage = requirePerm('events:manage');

const HOLD_MIN = 30;                          // an unpaid public registration keeps its place this long
const LIVE_TEAMS = `(t.status = 'registered' OR (t.status = 'pending_payment' AND t.created_at > DATE_SUB(NOW(3), INTERVAL ${HOLD_MIN} MINUTE)))`;
const dt = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Enter a valid date and time.');
const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'event';

const eventBody = z.object({
  title: z.string().trim().min(3, 'Give the event a name.').max(160),
  kind: z.enum(['competition', 'event', 'workshop', 'exhibition']).default('competition'),
  description: z.string().trim().max(5000).nullish(),
  venue: z.string().trim().max(255).nullish(),
  starts_at: dt, ends_at: dt.nullish(), register_by: dt.nullish(),
  fee: z.number().min(0, 'The fee cannot be negative.').max(100_000).default(0),
  team_min: z.number().int().min(1).max(10).default(1), team_max: z.number().int().min(1).max(10).default(1),
  capacity: z.number().int().min(1).max(10_000).nullish(),
  grade_min: z.number().int().min(0).max(12).nullish(), grade_max: z.number().int().min(0).max(12).nullish(),
  open_to_public: z.boolean().default(true),
  certificate_design_id: uuid.nullish(), branch_id: uuid.nullish(),
  status: z.enum(['draft', 'open', 'closed', 'done', 'cancelled']).default('draft'),
}).superRefine((v, c) => {
  if (v.team_max < v.team_min) c.addIssue({ code: 'custom', path: ['team_max'], message: 'Must be at least the smallest team size.' });
  if (v.ends_at && Date.parse(v.ends_at) <= Date.parse(v.starts_at)) c.addIssue({ code: 'custom', path: ['ends_at'], message: 'Must be after the start.' });
  if (v.register_by && Date.parse(v.register_by) > Date.parse(v.starts_at)) c.addIssue({ code: 'custom', path: ['register_by'], message: 'Registration must close before the event starts.' });
});

const shapeEvent = (e: any) => ({
  id: e.id, slug: e.slug, title: e.title, kind: e.kind, description: e.description, venue: e.venue, starts_at: e.starts_at, ends_at: e.ends_at, register_by: e.register_by,
  fee: Number(e.fee_paise) / 100, team_min: Number(e.team_min), team_max: Number(e.team_max), capacity: e.capacity == null ? null : Number(e.capacity),
  grade_min: e.grade_min, grade_max: e.grade_max, open_to_public: !!e.open_to_public, certificate_design_id: e.certificate_design_id, branch_id: e.branch_id, status: e.status,
  teams: e.teams != null ? Number(e.teams) : undefined, children: e.children != null ? Number(e.children) : undefined, collected: e.collected != null ? Number(e.collected) : undefined,
  reminded_at: e.reminded_at, created_at: e.created_at,
});
async function checkRefs(orgId: string, b: { certificate_design_id?: string | null; branch_id?: string | null }) {
  if (b.certificate_design_id && !(await queryOne(`SELECT 1 AS x FROM certificate_designs WHERE id = $1 AND org_id = $2 AND status = 'active'`, [b.certificate_design_id, orgId]))) throw badRequest('Choose an active certificate design.', [{ field: 'certificate_design_id', message: 'Not found.' }]);
  if (b.branch_id && !(await queryOne(`SELECT 1 AS x FROM branches WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`, [b.branch_id, orgId]))) throw badRequest('Choose a branch.', [{ field: 'branch_id', message: 'Not found.' }]);
}
async function eventOf(orgId: string, id: string, db?: Db, lock = false) {
  const e = await queryOne(`SELECT * FROM comp_events WHERE id = $1 AND org_id = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, orgId], db); if (!e) throw notFound('Event'); return e;
}

eventsRouter.get('/', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT e.*, (SELECT COUNT(*) FROM comp_teams t WHERE t.event_id = e.id AND ${LIVE_TEAMS}) AS teams,
      (SELECT COUNT(*) FROM comp_members m JOIN comp_teams t ON t.id = m.team_id WHERE m.event_id = e.id AND t.status = 'registered') AS children,
      (SELECT COALESCE(SUM(t.amount_paise), 0) FROM comp_teams t WHERE t.event_id = e.id AND t.payment_status = 'paid') / 100 AS collected
    FROM comp_events e WHERE e.org_id = $1 ORDER BY e.status IN ('done','cancelled'), e.starts_at DESC LIMIT 300`, [orgId]);
  const slug = (await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [orgId]))?.slug;
  ok(res, { payments: paymentsConfigured(), public_base: `${appUrl()}/events/${slug}`, items: rows.map(shapeEvent) });
}));

eventsRouter.post('/', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(eventBody, req.body); await checkRefs(orgId, b);
  if (b.fee > 0 && b.open_to_public && !paymentsConfigured() && b.status === 'open') throw conflict('Online payments are not set up, so a paid event cannot take registrations online yet. Set the fee to 0, or set up Razorpay first.', 'PAYMENTS_OFF');
  const id = newId(); let slug = slugify(b.title);
  if (await queryOne(`SELECT 1 AS x FROM comp_events WHERE org_id = $1 AND slug = $2`, [orgId, slug])) slug = `${slug.slice(0, 52)}-${id.slice(0, 6)}`;
  await exec(`INSERT INTO comp_events (id, org_id, branch_id, slug, title, kind, description, venue, starts_at, ends_at, register_by, fee_paise, team_min, team_max, capacity, grade_min, grade_max, open_to_public, certificate_design_id, status, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`, [id, orgId, b.branch_id ?? null, slug, b.title, b.kind, b.description ?? null, b.venue ?? null, new Date(b.starts_at), b.ends_at ? new Date(b.ends_at) : null,
    b.register_by ? new Date(b.register_by) : null, toPaise(b.fee), b.team_min, b.team_max, b.capacity ?? null, b.grade_min ?? null, b.grade_max ?? null, b.open_to_public, b.certificate_design_id ?? null, b.status, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'event.created', entityType: 'comp_event', entityId: id, next: { title: b.title, fee: b.fee, status: b.status }, req });
  ok(res, shapeEvent(await eventOf(orgId, id)), undefined, 201);
}));

eventsRouter.put('/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const b = parse(eventBody, req.body); await checkRefs(orgId, b);
  const e = await eventOf(orgId, id);
  if (toPaise(b.fee) !== Number(e.fee_paise) && await queryOne(`SELECT 1 AS x FROM comp_teams WHERE event_id = $1 AND payment_status IN ('pending','paid')`, [id])) throw conflict('Teams have already paid or are paying, so the fee cannot change now.', 'FEE_LOCKED', [{ field: 'fee', message: 'Locked: teams have paid.' }]);
  await exec(`UPDATE comp_events SET branch_id = $3, title = $4, kind = $5, description = $6, venue = $7, starts_at = $8, ends_at = $9, register_by = $10, fee_paise = $11, team_min = $12, team_max = $13, capacity = $14,
      grade_min = $15, grade_max = $16, open_to_public = $17, certificate_design_id = $18, status = $19, reminded_at = IF(starts_at <> $8, NULL, reminded_at) WHERE id = $1 AND org_id = $2`,
    [id, orgId, b.branch_id ?? null, b.title, b.kind, b.description ?? null, b.venue ?? null, new Date(b.starts_at), b.ends_at ? new Date(b.ends_at) : null, b.register_by ? new Date(b.register_by) : null, toPaise(b.fee), b.team_min, b.team_max, b.capacity ?? null,
      b.grade_min ?? null, b.grade_max ?? null, b.open_to_public, b.certificate_design_id ?? null, b.status]);
  await audit({ orgId, actor: req.user, action: 'event.updated', entityType: 'comp_event', entityId: id, previous: shapeEvent(e), next: b, req });
  ok(res, shapeEvent(await eventOf(orgId, id)));
}));

async function teamsOf(eventId: string) {
  const teams = await query(`SELECT t.*, ${LIVE_TEAMS} AS live FROM comp_teams t WHERE t.event_id = $1 ORDER BY t.status = 'cancelled', t.created_at`, [eventId]);
  const members = await query(`SELECT m.team_id, m.learner_id, m.certificate_id, l.full_name, l.learner_code, c.code AS certificate_code FROM comp_members m JOIN learners l ON l.id = m.learner_id LEFT JOIN certificates c ON c.id = m.certificate_id
      WHERE m.event_id = $1 ORDER BY l.full_name`, [eventId]);
  return teams.map((t) => ({ id: t.id, name: t.name, contact_name: t.contact_name, contact_phone: t.contact_phone, contact_email: t.contact_email, status: t.status, held: !!t.live,
    amount: Number(t.amount_paise) / 100, payment_status: t.payment_status, pay_url: t.status === 'pending_payment' && t.live ? t.pay_url : null, paid_at: t.paid_at, result: t.result, created_via: t.created_via, created_at: t.created_at,
    members: members.filter((m) => m.team_id === t.id).map((m) => ({ learner_id: m.learner_id, full_name: m.full_name, learner_code: m.learner_code, certificate_id: m.certificate_id, certificate_code: m.certificate_code })) }));
}
eventsRouter.get('/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const e = await eventOf(orgId, parse(uuid, req.params.id));
  const slug = (await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [orgId]))?.slug;
  ok(res, { event: shapeEvent(e), public_url: `${appUrl()}/events/${slug}/${e.slug}`, teams: await teamsOf(e.id) });
}));

/** Register a team (staff or public) inside the caller's transaction: checks the window, seats, team size and that no child is in two teams. */
async function registerTeam(db: Db, e: any, a: { name: string; learnerIds: string[]; contact: { name: string | null; phone: string | null; email: string | null }; via: 'staff' | 'public'; payNow: boolean }) {
  if (e.status !== 'open') throw conflict('Registration for this event is not open.', 'NOT_OPEN');
  if (e.register_by && new Date(e.register_by).getTime() < Date.now()) throw conflict('Registration has closed.', 'CLOSED');
  if (new Date(e.starts_at).getTime() < Date.now()) throw conflict('This event has already started.', 'STARTED');
  const ids = [...new Set(a.learnerIds)];
  if (ids.length < e.team_min || ids.length > e.team_max) throw badRequest(e.team_min === e.team_max ? `A team has ${e.team_min} member${e.team_min === 1 ? '' : 's'}.` : `A team has ${e.team_min} to ${e.team_max} members.`, [{ field: 'members', message: 'Check the team size.' }]);
  if (e.capacity != null) {
    const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM comp_teams t WHERE t.event_id = $1 AND ${LIVE_TEAMS}`, [e.id], db))!.n);
    if (n >= Number(e.capacity)) throw conflict('This event is full.', 'FULL');
  }
  const paid = Number(e.fee_paise) > 0;
  const status = paid && a.payNow ? 'pending_payment' : 'registered';
  const id = newId();
  try {
    await exec(`INSERT INTO comp_teams (id, org_id, event_id, name, contact_name, contact_phone, contact_email, status, amount_paise, payment_status, created_via) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, e.org_id, e.id, a.name, a.contact.name, a.contact.phone, a.contact.email, status, Number(e.fee_paise), paid ? 'pending' : 'none', a.via], db);
  } catch (err: any) { if (err?.errno === 1062) throw conflict('A team with this name is already registered. Choose another name.', 'TEAM_NAME', [{ field: 'name', message: 'Already taken.' }]); throw err; }
  for (const l of ids) {
    try { await exec(`INSERT INTO comp_members (id, org_id, event_id, team_id, learner_id, live_key) VALUES ($1,$2,$3,$4,$5,$5)`, [newId(), e.org_id, e.id, id, l], db); }
    catch (err: any) { if (err?.errno === 1062) throw conflict('One of these children is already in another team for this event.', 'ALREADY_IN_TEAM', [{ field: 'members', message: 'Already registered.' }]); throw err; }
  }
  return { id, status };
}
async function freeTeam(db: Db, teamId: string, why: 'cancelled' | 'expired') {
  await exec(`UPDATE comp_teams SET status = 'cancelled', payment_status = IF(payment_status = 'paid', 'paid', 'none') WHERE id = $1 AND status <> 'cancelled'`, [teamId], db);
  await exec(`UPDATE comp_members SET live_key = NULL WHERE team_id = $1`, [teamId], db);
  logger.debug({ teamId, why }, 'event team freed');
}

async function teamLink(teamId: string) {
  const t = await queryOne(`SELECT t.id, t.amount_paise, t.contact_name, t.contact_phone, t.contact_email, t.name, e.title FROM comp_teams t JOIN comp_events e ON e.id = t.event_id WHERE t.id = $1`, [teamId]);
  const r = await getPaymentProvider().createLink({ amountPaise: Number(t.amount_paise), referenceId: `evt-${t.id.replace(/-/g, '').slice(0, 30)}`, description: `${t.title} — ${t.name}`.slice(0, 200), expiresAt: new Date(Date.now() + (HOLD_MIN + 20) * 60_000),
    customer: { name: t.contact_name ?? t.name, contact: t.contact_phone, email: t.contact_email }, callbackUrl: null });
  if (!r.ok) return null;
  await exec(`UPDATE comp_teams SET provider_link_id = $2, pay_url = $3 WHERE id = $1`, [t.id, r.id, r.shortUrl]);
  return r.shortUrl;
}

eventsRouter.post('/:id/teams', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const b = parse(z.object({ name: z.string().trim().min(2, 'Name the team.').max(120), learner_ids: z.array(uuid).min(1, 'Add at least one child.').max(10), pay_link: z.boolean().default(false),
    contact_name: z.string().trim().max(160).nullish(), contact_phone: z.string().trim().max(20).nullish(), contact_email: z.string().trim().email().max(190).nullish() }), req.body);
  const pp = new Params();
  const found = await query(`SELECT id, full_name, grade FROM learners WHERE org_id = ${pp.add(orgId)} AND deleted_at IS NULL AND id IN ${pp.in(b.learner_ids)}`, pp.values);
  if (found.length !== new Set(b.learner_ids).size) throw badRequest('One of the children was not found.', [{ field: 'members', message: 'Check the list.' }]);
  // Phase 46: the learner's school grade is checked against the event's grade range (children with no grade recorded are let through).
  const ev = await queryOne(`SELECT grade_min, grade_max FROM comp_events WHERE id = $1 AND org_id = $2`, [id, orgId]);
  const outside = ev ? found.filter((l: any) => l.grade != null && ((ev.grade_min != null && l.grade < ev.grade_min) || (ev.grade_max != null && l.grade > ev.grade_max))) : [];
  if (outside.length) throw badRequest(`${outside.map((l: any) => l.full_name).join(', ')} ${outside.length > 1 ? 'are' : 'is'} outside this event's grades.`, [{ field: 'members', message: 'Grade outside the range.' }]);
  const phone = b.contact_phone ? normalizeMobile(b.contact_phone) : null;
  if (b.pay_link && !paymentsConfigured()) throw conflict('Online payments are not set up.', 'PAYMENTS_OFF');
  const t = await tx(async (db) => registerTeam(db, await eventOf(orgId, id, db, true), { name: b.name, learnerIds: b.learner_ids, contact: { name: b.contact_name ?? null, phone, email: b.contact_email ?? null }, via: 'staff', payNow: b.pay_link }));
  const url = t.status === 'pending_payment' ? await teamLink(t.id) : null;
  if (t.status === 'pending_payment' && !url) { await tx((db) => freeTeam(db, t.id, 'cancelled')); throw conflict('Razorpay did not create the payment link. Please try again.', 'PAYMENT_UNAVAILABLE'); }
  await audit({ orgId, actor: req.user, action: 'event.team_registered', entityType: 'comp_event', entityId: id, next: { team: b.name, members: b.learner_ids.length }, req });
  ok(res, { id: t.id, status: t.status, pay_url: url }, undefined, 201);
}));

/** Money handed over at the desk: recorded in Fees (kept as the event fee, not used for course dues). */
eventsRouter.post('/teams/:teamId/paid', requirePerm('payment:record'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const teamId = parse(uuid, req.params.teamId);
  const b = parse(z.object({ method: z.enum(['cash', 'upi', 'card', 'bank_transfer', 'cheque', 'other']), reference: z.string().trim().max(100).nullish() }), req.body);
  const out = await tx(async (db) => {
    const t = await queryOne(`SELECT t.*, e.title FROM comp_teams t JOIN comp_events e ON e.id = t.event_id WHERE t.id = $1 AND t.org_id = $2 FOR UPDATE`, [teamId, orgId], db); if (!t) throw notFound('Team');
    if (t.payment_status === 'paid') throw conflict('This team has already paid.', 'ALREADY_PAID');
    if (t.status === 'cancelled' || Number(t.amount_paise) <= 0) throw conflict('Nothing to pay for this team.', 'NOTHING_DUE');
    return markPaid(db, t, { method: b.method, provider: 'manual', providerPaymentId: null, reference: b.reference ?? null, recordedBy: req.user!.id, actor: req.user });
  });
  ok(res, out);
}));

async function markPaid(db: Db, t: any, p: { method: any; provider: 'manual' | 'razorpay'; providerPaymentId: string | null; reference: string | null; recordedBy: string | null; actor?: any; amountPaise?: number }) {
  const captain = await queryOne(`SELECT learner_id FROM comp_members WHERE team_id = $1 ORDER BY created_at LIMIT 1`, [t.id], db);
  const pay = await applyPayment(db, t.org_id, { learnerId: captain!.learner_id, amountPaise: p.amountPaise || Number(t.amount_paise), method: p.method, provider: p.provider, providerPaymentId: p.providerPaymentId,
    paidAt: new Date(), reference: p.reference, note: `Event: ${t.title} (team ${t.name})`, creditOnly: true, recordedBy: p.recordedBy, actor: p.actor ?? null });
  await exec(`UPDATE comp_teams SET status = 'registered', payment_status = 'paid', paid_at = NOW(3), payment_id = $2 WHERE id = $1`, [t.id, pay.payment.id], db);
  await exec(`UPDATE comp_members SET live_key = learner_id WHERE team_id = $1`, [t.id], db);       // a late payment brings the team back
  return { team_id: t.id, receipt_no: (pay.payment as any).receipt_no, duplicate: pay.duplicate };
}

/** Razorpay webhook: a paid event link. Null when the link is not an event's. */
export async function applyEventPayment(db: Db, linkId: string, pay: { id: string; amount: number; method?: string | null }): Promise<string | null> {
  const t = await queryOne(`SELECT t.*, e.title FROM comp_teams t JOIN comp_events e ON e.id = t.event_id WHERE t.provider_link_id = $1 FOR UPDATE`, [linkId], db);
  if (!t) return null;
  if (t.payment_status === 'paid') return 'duplicate';
  const method = ({ upi: 'upi', card: 'card', netbanking: 'bank_transfer' } as Record<string, string>)[String(pay.method)] ?? 'online';
  try {
    await markPaid(db, t, { method, provider: 'razorpay', providerPaymentId: pay.id, reference: pay.id, recordedBy: null, amountPaise: pay.amount });
  } catch (e: any) {
    // the team's place was taken again while the family paid (a child re-registered elsewhere): the money is still recorded, the team needs a person
    if (e?.code === 'ALREADY_IN_TEAM' || e?.errno === 1062) { logger.warn({ team: t.id }, 'event paid but a member is in another team'); return 'event_paid_conflict'; }
    throw e;
  }
  return 'event_paid';
}
export async function expireEventLink(db: Db, linkId: string) {
  const t = await queryOne(`SELECT id FROM comp_teams WHERE provider_link_id = $1 AND status = 'pending_payment' FOR UPDATE`, [linkId], db);
  if (t) await freeTeam(db, t.id, 'expired');
}

eventsRouter.post('/teams/:teamId/cancel', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const teamId = parse(uuid, req.params.teamId);
  const t = await queryOne(`SELECT * FROM comp_teams WHERE id = $1 AND org_id = $2`, [teamId, orgId]); if (!t) throw notFound('Team');
  if (t.status === 'cancelled') throw conflict('This team is already cancelled.', 'CANCELLED');
  await tx((db) => freeTeam(db, teamId, 'cancelled'));
  if (t.provider_link_id && t.payment_status !== 'paid') await getPaymentProvider().cancelLink(t.provider_link_id);
  await audit({ orgId, actor: req.user, action: 'event.team_cancelled', entityType: 'comp_team', entityId: teamId, req });
  ok(res, { cancelled: true, refund_needed: t.payment_status === 'paid' });
}));

eventsRouter.put('/teams/:teamId/result', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const teamId = parse(uuid, req.params.teamId);
  const b = parse(z.object({ result: z.string().trim().max(60).nullable() }), req.body);
  const r = await exec(`UPDATE comp_teams SET result = $3 WHERE id = $1 AND org_id = $2 AND status = 'registered'`, [teamId, orgId, b.result || null]);
  if (!r.affectedRows) throw notFound('Team');
  ok(res, { result: b.result || null });
}));

/** Participation certificates for every child in a registered team (a paid event: paid teams only). Safe to repeat. */
eventsRouter.post('/:id/certificates', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const out = await tx(async (db) => {
    const e = await eventOf(orgId, id, db, true);
    if (!e.certificate_design_id) throw conflict('Choose a certificate design for this event first.', 'NO_DESIGN', [{ field: 'certificate_design_id', message: 'Choose a design.' }]);
    const design = await queryOne(`SELECT * FROM certificate_designs WHERE id = $1 AND org_id = $2 AND status = 'active'`, [e.certificate_design_id, orgId], db);
    if (!design) throw conflict('The chosen certificate design is archived. Pick another.', 'NO_DESIGN');
    const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name FROM organizations WHERE id = $1`, [orgId], db);
    const members = await query(`SELECT m.id, m.learner_id, l.full_name FROM comp_members m JOIN comp_teams t ON t.id = m.team_id JOIN learners l ON l.id = m.learner_id AND l.deleted_at IS NULL
        WHERE m.event_id = $1 AND t.status = 'registered' AND (t.amount_paise = 0 OR t.payment_status = 'paid') AND m.certificate_id IS NULL`, [id], db);
    const { issueCertificate } = await import('../certificates/service.js');
    const date = new Date(e.ends_at ?? e.starts_at).toISOString().slice(0, 10); let issued = 0;
    for (const m of members) {
      const cid = await issueCertificate(db, { orgId, orgName: org?.name ?? '', design, learner: { id: m.learner_id, full_name: m.full_name }, date, issuedBy: req.user!.id, courseName: e.title, eventId: e.id });
      if (cid) { await exec(`UPDATE comp_members SET certificate_id = $2 WHERE id = $1`, [m.id, cid], db); issued++; }
    }
    if (e.status === 'open' || e.status === 'closed') await exec(`UPDATE comp_events SET status = 'done' WHERE id = $1`, [id], db);
    return { issued };
  });
  await audit({ orgId, actor: req.user, action: 'event.certificates_issued', entityType: 'comp_event', entityId: id, next: out, req });
  ok(res, out);
}));

// ------------------------------------------------------------------ public registration
const orgOf = (slug: string) => /^[a-z0-9][a-z0-9-]{1,48}$/.test(slug) ? queryOne(`SELECT id, name, brand_app_name, brand_color, support_phone FROM organizations WHERE slug = $1 AND status = 'active' AND deleted_at IS NULL`, [slug]) : Promise.resolve(null);
const publicShape = async (e: any) => {
  const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM comp_teams t WHERE t.event_id = $1 AND ${LIVE_TEAMS}`, [e.id]))!.n);
  const open = e.status === 'open' && (!e.register_by || new Date(e.register_by).getTime() > Date.now()) && new Date(e.starts_at).getTime() > Date.now() && (e.capacity == null || n < Number(e.capacity));
  return { slug: e.slug, title: e.title, kind: e.kind, description: e.description, venue: e.venue, starts_at: e.starts_at, ends_at: e.ends_at, register_by: e.register_by, fee: Number(e.fee_paise) / 100,
    team_min: Number(e.team_min), team_max: Number(e.team_max), grade_min: e.grade_min, grade_max: e.grade_max, places_left: e.capacity == null ? null : Math.max(0, Number(e.capacity) - n), open };
};
publicEvents.get('/events/:org', limit('public events', 60), wrap(async (req, res) => {
  const o = await orgOf(String(req.params.org)); if (!o) throw notFound('Events');
  const rows = await query(`SELECT * FROM comp_events WHERE org_id = $1 AND open_to_public = TRUE AND status IN ('open','closed') AND starts_at > NOW(3) ORDER BY starts_at LIMIT 50`, [o.id]);
  res.set('Cache-Control', 'no-store');
  ok(res, { organization: o.brand_app_name || o.name, brand_color: o.brand_color, events: await Promise.all(rows.map(publicShape)) });
}));
publicEvents.get('/events/:org/:slug', limit('public events', 60), wrap(async (req, res) => {
  const o = await orgOf(String(req.params.org)); if (!o) throw notFound('Event');
  const e = await queryOne(`SELECT * FROM comp_events WHERE org_id = $1 AND slug = $2 AND open_to_public = TRUE AND status <> 'draft'`, [o.id, String(req.params.slug)]); if (!e) throw notFound('Event');
  res.set('Cache-Control', 'no-store');
  const { whatsappNumber } = await import('../../lib/waNumber.js');
  ok(res, { organization: o.brand_app_name || o.name, brand_color: o.brand_color, whatsapp_phone: await whatsappNumber(o.id, o.support_phone), payments: paymentsConfigured(), event: await publicShape(e) });
}));
publicEvents.post('/events/:org/:slug/register', limit('public events', 60), limit('event registration', 6), wrap(async (req, res) => {
  const o = await orgOf(String(req.params.org)); if (!o) throw notFound('Event');
  const e0 = await queryOne(`SELECT * FROM comp_events WHERE org_id = $1 AND slug = $2 AND open_to_public = TRUE`, [o.id, String(req.params.slug)]); if (!e0) throw notFound('Event');
  const b = parse(z.object({
    team_name: z.string().trim().min(2, 'Name the team.').max(120),
    parent_name: z.string().trim().min(2, 'Enter your name.').max(160),
    mobile: z.string().trim().min(8, 'Enter your mobile number.').max(20),
    email: z.string().trim().email('Enter a valid e-mail.').max(190).nullish().or(z.literal('').transform(() => null)),
    members: z.array(z.object({ name: z.string().trim().min(2, 'Enter the child\'s name.').max(160), grade: z.number().int().min(0).max(12).nullish() })).min(1).max(10),
    website: z.string().max(0).optional(),                                       // honeypot
  }), req.body);
  if (b.website) return void ok(res, { received: true }, undefined, 201);
  const mobile = normalizeMobile(b.mobile); if (!mobile) throw badRequest('Enter a valid mobile number.', [{ field: 'mobile', message: 'Invalid mobile number.' }]);
  if (Number(e0.fee_paise) > 0 && !paymentsConfigured()) throw conflict('Online payment is not available right now. Please call us to register.', 'PAYMENTS_OFF');
  if (e0.grade_min != null || e0.grade_max != null) for (const m of b.members) if (m.grade != null && ((e0.grade_min != null && m.grade < e0.grade_min) || (e0.grade_max != null && m.grade > e0.grade_max))) throw badRequest(`This event is for grades ${e0.grade_min ?? ''}–${e0.grade_max ?? ''}.`, [{ field: 'members', message: 'Check the grades.' }]);
  const { actingAdmin, asActor, findOrCreateChild } = await import('../demo/funnel.js');
  const admin = await actingAdmin(o.id); if (!admin) throw conflict('Registration is not available right now. Please call us.', 'UNAVAILABLE');
  const t = await tx(async (db) => {
    const e = await eventOf(o.id, e0.id, db, true);
    const ids: string[] = [];
    for (const m of b.members) ids.push(await findOrCreateChild(db, o.id, asActor(admin, o.id), { child_name: m.name, parent_name: b.parent_name, mobile, email: b.email ?? null, branch_id: e.branch_id }));
    return registerTeam(db, e, { name: b.team_name, learnerIds: ids, contact: { name: b.parent_name, phone: mobile, email: b.email ?? null }, via: 'public', payNow: true });
  });
  let url: string | null = null;
  if (t.status === 'pending_payment') {
    url = await teamLink(t.id);
    if (!url) { await tx((db) => freeTeam(db, t.id, 'cancelled')); throw conflict('Online payment is not available right now. Please try again in a few minutes or call us.', 'PAYMENT_UNAVAILABLE'); }
  }
  await audit({ orgId: o.id, actor: null, action: 'event.team_registered', entityType: 'comp_event', entityId: e0.id, next: { team: b.team_name, members: b.members.length, via: 'public' } } as any);
  ok(res, { status: t.status, pay_url: url, amount: Number(e0.fee_paise) / 100, hold_minutes: t.status === 'pending_payment' ? HOLD_MIN : null }, undefined, 201);
}));

// ------------------------------------------------------------------ worker: release unpaid places, remind the day before
export async function runEventsOnce() {
  const stale = await query(`SELECT id, provider_link_id FROM comp_teams WHERE status = 'pending_payment' AND created_at < DATE_SUB(NOW(3), INTERVAL ${HOLD_MIN + 15} MINUTE) LIMIT 100`);
  for (const t of stale) {
    const st = t.provider_link_id && getPaymentProvider().getLink ? await getPaymentProvider().getLink!(t.provider_link_id).catch(() => null) : null;
    const captured = st?.payments.find((p) => p.status === 'captured');
    if (st && (st.status === 'paid' || captured)) { await tx((db) => applyEventPayment(db, t.provider_link_id, { id: captured?.id ?? `link:${t.provider_link_id}`, amount: captured?.amount ?? 0, method: captured?.method })).catch((e) => logger.warn({ err: e }, 'event payment check failed')); continue; }
    await tx((db) => freeTeam(db, t.id, 'expired'));
    if (t.provider_link_id) await getPaymentProvider().cancelLink(t.provider_link_id);
  }
  const due = await query(`SELECT e.*, o.timezone, COALESCE(o.brand_app_name, o.name) AS org_name, o.brand_color FROM comp_events e JOIN organizations o ON o.id = e.org_id
      WHERE e.status IN ('open','closed') AND e.reminded_at IS NULL AND e.starts_at > NOW(3) AND e.starts_at < DATE_ADD(NOW(3), INTERVAL 26 HOUR) LIMIT 20`);
  let reminded = 0;
  for (const e of due) {
    const claimed = await exec(`UPDATE comp_events SET reminded_at = NOW(3) WHERE id = $1 AND reminded_at IS NULL`, [e.id]); if (!claimed.affectedRows) continue;
    const teams = await query(`SELECT t.id, t.name, t.contact_name, t.contact_phone, t.contact_email FROM comp_teams t WHERE t.event_id = $1 AND t.status = 'registered'`, [e.id]);
    const when = new Intl.DateTimeFormat('en-IN', { timeZone: e.timezone || 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(e.starts_at));
    for (const t of teams) {
      const text = `Reminder: team ${t.name} is registered for ${e.title} on ${when}${e.venue ? ` at ${e.venue}` : ''}. Please arrive 15 minutes early. All the best! 🤖`;
      let sent = false;
      if (t.contact_phone && await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2 AND last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)`, [e.org_id, t.contact_phone])) {
        const { runWithCtx } = await import('../engage/context.js'); const { send } = await import('../bots/runtime.js');
        sent = (await runWithCtx({ orgId: e.org_id }, () => send(t.contact_phone, { type: 'text', text }, { orgId: e.org_id })).catch(() => ({ ok: false }))).ok;
      }
      if (!sent && t.contact_email) {
        const { isConfigured } = await import('../email/provider.js'); const { queueMessage } = await import('../email/outbox.js');
        if (isConfigured()) { await queueMessage({ orgId: e.org_id, orgName: e.org_name, color: e.brand_color ?? undefined, to: t.contact_email, toName: t.contact_name, subject: `Tomorrow: ${e.title}`, category: 'transactional', dedupeKey: `event-remind:${t.id}`, paragraphs: [text] } as any); sent = true; }
      }
      if (sent) reminded++;
    }
  }
  return { released: stale.length, reminded };
}

