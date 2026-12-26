import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx, type Db } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { runWithCtx } from '../engage/context.js';
import { getPaymentProvider, isConfigured as paymentsConfigured } from '../fees/razorpay.js';

/**
 * Phase 53: school workshops, from the first chat to the report afterwards.
 *  - Free dates: the days the team runs workshops (settings), minus whole-organization closures (holiday calendar), minus days
 *    already holding as many requested or confirmed workshops as the team can run in a day. The booking bot offers these dates.
 *  - Quote: the team types the price and student count (nothing is invented); a Razorpay payment link is made and sent in the
 *    chat. A workshop shows as paid only when Razorpay's signed webhook says so.
 *  - Report: students, certificates, a note and photos, sent to the school in the chat, with an invitation to book again.
 * WhatsApp messages here are normal replies, so they go only while the school's 24-hour window is open; otherwise the screen
 * says so and the team sends an approved template first.
 */
export const workshopsRouter = Router();
workshopsRouter.use(requireOrg, requirePerm('crm:read'));
const manage = requirePerm('crm:manage');
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

// ------------------------------------------------------------------ settings and free dates
type WsSettings = { days: number[]; per_day: number; lead_days: number; horizon_days: number };
const DEFAULTS: WsSettings = { days: [1, 2, 3, 4, 5, 6], per_day: 1, lead_days: 3, horizon_days: 45 };
export async function workshopSettings(orgId: string): Promise<WsSettings> {
  const r = await queryOne(`SELECT * FROM workshop_settings WHERE org_id = $1`, [orgId]);
  if (!r) return { ...DEFAULTS };
  return { days: String(r.days).split(',').filter((x) => x !== '').map(Number), per_day: Number(r.per_day), lead_days: Number(r.lead_days), horizon_days: Number(r.horizon_days) };
}
/** Today's date in the organization's time zone (YYYY-MM-DD). */
async function todayIn(orgId: string) {
  const tz = (await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone ?? 'Asia/Kolkata';
  let zone = tz; try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = 'Asia/Kolkata'; }
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
const label = (d: Date) => d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
/** Dates a new workshop can be booked on, earliest first. */
export async function freeDates(orgId: string, max = 9): Promise<{ date: string; label: string; booked: number }[]> {
  const s = await workshopSettings(orgId);
  const today = new Date(`${await todayIn(orgId)}T00:00:00Z`);
  const from = new Date(today.getTime() + s.lead_days * 86_400_000); const to = new Date(today.getTime() + s.horizon_days * 86_400_000);
  const closed = await query(`SELECT from_date, to_date FROM closures WHERE org_id = $1 AND status = 'active' AND branch_id IS NULL AND to_date >= $2 AND from_date <= $3`, [orgId, isoDay(from), isoDay(to)]);
  const ranges = closed.map((c: any) => [isoDay(new Date(c.from_date)), isoDay(new Date(c.to_date))] as const);
  const counts = new Map((await query(`SELECT workshop_date AS d, COUNT(*) AS n FROM school_workshops WHERE org_id = $1 AND status IN ('requested','confirmed') AND workshop_date BETWEEN $2 AND $3 GROUP BY workshop_date`, [orgId, isoDay(from), isoDay(to)]))
    .map((r: any) => [isoDay(new Date(r.d)), Number(r.n)]));
  const out: { date: string; label: string; booked: number }[] = [];
  for (let d = from; d <= to && out.length < max; d = new Date(d.getTime() + 86_400_000)) {
    const day = isoDay(d);
    if (!s.days.includes(d.getUTCDay())) continue;
    if (ranges.some(([a, b]) => day >= a && day <= b)) continue;
    const booked = counts.get(day) ?? 0; if (booked >= s.per_day) continue;
    out.push({ date: day, label: label(d), booked });
  }
  return out;
}
workshopsRouter.get('/settings', wrap(async (req, res) => ok(res, await workshopSettings(orgIdOf(req)))));
workshopsRouter.put('/settings', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const b = parse(z.object({ days: z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one day.').max(7), per_day: z.number().int().min(1).max(50), lead_days: z.number().int().min(0).max(60), horizon_days: z.number().int().min(7).max(180) })
    .refine((x) => x.horizon_days > x.lead_days, { message: 'The last date must be after the first.', path: ['horizon_days'] }), req.body);
  await exec(`INSERT INTO workshop_settings (org_id, days, per_day, lead_days, horizon_days, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
      ON DUPLICATE KEY UPDATE days = VALUES(days), per_day = VALUES(per_day), lead_days = VALUES(lead_days), horizon_days = VALUES(horizon_days), updated_by = VALUES(updated_by)`,
    [orgId, [...new Set(b.days)].sort().join(','), b.per_day, b.lead_days, b.horizon_days, req.user!.id]);
  await audit({ orgId, actor: req.user, action: 'workshop.settings_saved', entityType: 'workshop_settings', entityId: orgId, next: b, req });
  ok(res, await workshopSettings(orgId));
}));
workshopsRouter.get('/free-dates', wrap(async (req, res) => ok(res, await freeDates(orgIdOf(req), Math.min(Number(req.query.max) || 20, 60)))));

// ------------------------------------------------------------------ workshops
const shape = (r: any) => ({ ...r, report_photos: j(r.report_photos, []), workshop_date: r.workshop_date ? isoDay(new Date(r.workshop_date)) : null,
  price_per_student_paise: r.price_per_student_paise == null ? null : Number(r.price_per_student_paise), quote_total_paise: r.quote_total_paise == null ? null : Number(r.quote_total_paise), paid_paise: r.paid_paise == null ? null : Number(r.paid_paise), trainer_travel: r.trainer_travel_paise == null ? null : (Number(r.trainer_travel_paise) / 100).toFixed(2) });
const COLS = `w.*, p.name AS partner_name, u.full_name AS trainer_name, cb.full_name AS created_by_name`;
const FROM = `FROM school_workshops w LEFT JOIN demo_partners p ON p.id = w.partner_id LEFT JOIN users u ON u.id = w.trainer_id LEFT JOIN users cb ON cb.id = w.created_by`;
workshopsRouter.get('/', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const st = String(req.query.status ?? '');
  const p: unknown[] = [orgId]; let extra = '';
  if (['requested', 'confirmed', 'done', 'cancelled'].includes(st)) { p.push(st); extra = ` AND w.status = $${p.length}`; }
  if (req.query.upcoming === '1') extra += ` AND w.status IN ('requested','confirmed')`;
  const rows = await query(`SELECT ${COLS} ${FROM} WHERE w.org_id = $1${extra} ORDER BY w.workshop_date IS NULL, w.workshop_date, w.created_at DESC LIMIT 300`, p);
  ok(res, rows.map(shape));
}));
const own = async (orgId: string, id: string) => { const w = await queryOne(`SELECT ${COLS} ${FROM} WHERE w.id = $1 AND w.org_id = $2`, [id, orgId]); if (!w) throw notFound('Workshop'); return w; };
workshopsRouter.get('/:id', wrap(async (req, res) => ok(res, shape(await own(orgIdOf(req), parse(uuid, req.params.id))))));

const wsBody = z.object({
  school_name: z.string().trim().min(2, 'Type the school name.').max(200),
  partner_id: uuid.nullish(), phone: z.string().trim().max(24).nullish(), contact_name: z.string().trim().max(120).nullish(),
  classes: z.string().trim().max(60).nullish(), students_est: z.string().trim().max(40).nullish(),
  workshop_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-15.').nullish(), trainer_id: uuid.nullish(),
  status: z.enum(['requested', 'confirmed', 'done', 'cancelled']).optional(), notes: z.string().trim().max(1000).nullish(),
  force: z.boolean().optional(),
  trainer_travel: z.number().min(0).max(100000).nullish(),   // Phase 54: travel paid to the trainer, in rupees
  location: z.string().trim().max(1000).nullish(),            // Phase 55: a Google Maps link or "lat, lng" when the workshop is not at the school on file
});
/** Phase 55: where the workshop happens, read from a pasted map link. undefined = leave as it is. */
async function setPlace(id: string, location: string | null | undefined) {
  if (location === undefined) return;
  let at: { lat: number; lng: number } | null = null;
  if (location) { const g = await import('../../lib/geo.js'); if (g.isShortLink(location)) throw badRequest(`That is a short link, which hides the place. ${g.SHORT_LINK_HINT}`); at = g.parseLocation(location); if (!at) throw badRequest(`Could not find the place in that. ${g.SHORT_LINK_HINT}`); }
  await exec(`UPDATE school_workshops SET lat = $2, lng = $3 WHERE id = $1`, [id, at?.lat ?? null, at?.lng ?? null]);
}
async function checkRefs(orgId: string, b: z.infer<typeof wsBody>) {
  if (b.partner_id && !(await queryOne(`SELECT 1 AS x FROM demo_partners WHERE id = $1 AND org_id = $2`, [b.partner_id, orgId]))) throw notFound('School');
  if (b.trainer_id && !(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2 AND status = 'active'`, [b.trainer_id, orgId]))) throw badRequest('Unknown trainer.');
  let phone: string | null = null;
  if (b.phone) { const { toE164 } = await import('../engage/contacts.js'); phone = toE164(b.phone); if (!phone) throw badRequest('Enter the school\'s WhatsApp number: 10 digits for India, or + and the country code.'); }
  return phone;
}
/** A day already holding as many workshops as the team can run: refused unless the person confirms (force). */
async function checkDay(orgId: string, date: string | null | undefined, status: string, exceptId: string | null, force?: boolean, trainerId?: string | null) {
  if (!date || !['requested', 'confirmed'].includes(status) || force) return;
  // Phase 54: the trainer is away that day, or already at another workshop
  if (trainerId) {
    const t = await (await import('./workshopextras.js')).trainerCheck(orgId, trainerId, date, exceptId);
    if (t.blocks.length) throw conflict(`The trainer is ${t.blocks.join(' and ')} on ${date}. Choose another trainer or date, or confirm to book anyway.`, 'TRAINER_CLASH');
  }
  const s = await workshopSettings(orgId);
  const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM school_workshops WHERE org_id = $1 AND workshop_date = $2 AND status IN ('requested','confirmed') AND id <> $3`, [orgId, date, exceptId ?? '']))?.n ?? 0);
  if (n >= s.per_day) throw conflict(`${date} already has ${n} workshop${n === 1 ? '' : 's'} (you run ${s.per_day} a day). Choose another date, or confirm to book it anyway.`, 'DAY_FULL');
}
workshopsRouter.post('/', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(wsBody, req.body); const phone = await checkRefs(orgId, b);
  const status = b.status ?? 'requested'; await checkDay(orgId, b.workshop_date, status, null, b.force, b.trainer_id);
  const id = newId();
  await exec(`INSERT INTO school_workshops (id, org_id, partner_id, phone, contact_name, school_name, classes, students_est, workshop_date, trainer_id, status, source, notes, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'staff',$12,$13)`,
    [id, orgId, b.partner_id ?? null, phone, b.contact_name ?? null, b.school_name, b.classes ?? null, b.students_est ?? null, b.workshop_date ?? null, b.trainer_id ?? null, status, b.notes ?? null, req.user!.id]);
  if (phone && b.partner_id) await exec(`UPDATE wa_contacts SET partner_id = COALESCE(partner_id, $3) WHERE org_id = $1 AND phone = $2`, [orgId, phone, b.partner_id]);
  if (b.trainer_travel != null) await exec(`UPDATE school_workshops SET trainer_travel_paise = $2 WHERE id = $1`, [id, Math.round(b.trainer_travel * 100)]);
  await setPlace(id, b.location);
  // Phase 55: a workshop moves the school along the sales pipeline
  if (b.partner_id) await (await import('./schoolpipeline.js')).advanceStage(orgId, b.partner_id, 'workshop');
  await audit({ orgId, actor: req.user, action: 'workshop.created', entityType: 'school_workshop', entityId: id, next: { school: b.school_name, date: b.workshop_date ?? null }, req });
  ok(res, shape(await own(orgId, id)), undefined, 201);
}));
workshopsRouter.put('/:id', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const w = await own(orgId, id);
  const b = parse(wsBody, req.body); const phone = await checkRefs(orgId, b);
  const status = b.status ?? w.status;
  const date = b.workshop_date === undefined ? (w.workshop_date ? isoDay(new Date(w.workshop_date)) : null) : b.workshop_date;
  await checkDay(orgId, date, status, id, b.force, b.trainer_id === undefined ? w.trainer_id : b.trainer_id);
  await exec(`UPDATE school_workshops SET school_name = $3, partner_id = $4, phone = $5, contact_name = $6, classes = $7, students_est = $8, workshop_date = $9, trainer_id = $10, status = $11, notes = $12 WHERE id = $1 AND org_id = $2`,
    [id, orgId, b.school_name, b.partner_id ?? null, phone, b.contact_name ?? null, b.classes ?? null, b.students_est ?? null, date, b.trainer_id ?? null, status, b.notes ?? null]);
  await setPlace(id, b.location);
  if (b.partner_id && status !== 'cancelled') await (await import('./schoolpipeline.js')).advanceStage(orgId, b.partner_id, 'workshop');
  if (b.trainer_travel !== undefined) await exec(`UPDATE school_workshops SET trainer_travel_paise = $2 WHERE id = $1`, [id, b.trainer_travel == null ? null : Math.round(b.trainer_travel * 100)]);
  if (status === 'cancelled' && w.provider_link_id && w.pay_status === 'link_sent') { await getPaymentProvider().cancelLink(w.provider_link_id); await exec(`UPDATE school_workshops SET pay_status = 'expired' WHERE id = $1`, [id]); }
  await audit({ orgId, actor: req.user, action: 'workshop.updated', entityType: 'school_workshop', entityId: id, previous: { status: w.status, date: w.workshop_date }, next: { status, date }, req });
  ok(res, shape(await own(orgId, id)));
}));

// ------------------------------------------------------------------ WhatsApp to the school (normal replies: 24-hour window)
type ChatOut = { sent: boolean; reason?: 'no_phone' | 'window_closed' | 'opted_out' | 'failed'; message?: string };
async function tellSchool(orgId: string, phone: string | null, msgs: ({ type: 'text'; text: string } | { type: 'media'; kind: 'image'; url: string; caption?: string })[], userId: string | null): Promise<ChatOut> {
  if (!phone) return { sent: false, reason: 'no_phone', message: 'Add the school\'s WhatsApp number to send it in the chat.' };
  if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone])) return { sent: false, reason: 'opted_out', message: 'This number replied STOP, so WhatsApp messages to it are switched off.' };
  const c = await queryOne(`SELECT last_in_at, connection_id FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  if (!c?.last_in_at || new Date(c.last_in_at).getTime() < Date.now() - 24 * 3600_000) return { sent: false, reason: 'window_closed', message: 'The school has not written in the last 24 hours, so WhatsApp allows only an approved template. Send one from the team inbox; when they reply, send this again.' };
  const { send } = await import('../bots/runtime.js');
  for (const m of msgs) {
    const r = await runWithCtx({ orgId, connectionId: c.connection_id ?? undefined }, () => send(phone, m as any, { orgId, userId }));
    if (!r.ok) return { sent: false, reason: 'failed', message: `WhatsApp did not accept it: ${r.message}` };
  }
  return { sent: true };
}

// ------------------------------------------------------------------ quote with a Razorpay link
workshopsRouter.post('/:id/quote', manage, limit('workshop quote', 30), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const w = await own(orgId, id);
  const b = parse(z.object({ price_per_student: z.number().positive('Enter the price per student.').max(100_000), students: z.number().int().min(1).max(10_000), note: z.string().trim().max(500).nullish(), send: z.boolean().default(true) }), req.body);
  if (w.status === 'cancelled') throw conflict('This workshop is cancelled.', 'CANCELLED');
  if (w.pay_status === 'paid') throw conflict('This workshop is already paid.', 'PAID');
  if (!paymentsConfigured()) throw conflict('Online payments are not set up (Razorpay keys). The quote was not sent.', 'NOT_CONFIGURED');
  const per = Math.round(b.price_per_student * 100); const total = per * b.students;
  if (w.provider_link_id && w.pay_status === 'link_sent') await getPaymentProvider().cancelLink(w.provider_link_id);
  const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name FROM organizations WHERE id = $1`, [orgId]);
  const link = await getPaymentProvider().createLink({
    amountPaise: total, referenceId: `ws_${id.replace(/-/g, '').slice(0, 30)}`, description: `Robotics workshop at ${w.school_name}: ${b.students} students × ${rupees(per)}`,
    expiresAt: new Date(Date.now() + 14 * 86_400_000), customer: { name: (w.contact_name || w.school_name).slice(0, 100), contact: w.phone ? String(w.phone).replace(/^\+/, '') : null },
    callbackUrl: `${appUrl()}/paid`,
  });
  if (!link.ok) throw conflict(`Razorpay did not create the payment link: ${link.message}`, 'LINK_FAILED');
  await exec(`UPDATE school_workshops SET price_per_student_paise = $3, students_quoted = $4, quote_total_paise = $5, quote_note = $6, quote_sent_at = NOW(3), provider_link_id = $7, pay_url = $8, pay_status = 'link_sent' WHERE id = $1 AND org_id = $2`,
    [id, orgId, per, b.students, total, b.note ?? null, link.id, link.shortUrl]);
  const text = [`📄 Quote from ${org?.name ?? 'us'} for the robotics workshop at ${w.school_name}`,
    `${w.workshop_date ? `📅 ${label(new Date(w.workshop_date))}\n` : ''}🎒 ${b.students} students × ${rupees(per)} = *${rupees(total)}*`,
    b.note ? b.note : null, `Pay securely on Razorpay: ${link.shortUrl}`, 'We confirm the booking as soon as Razorpay tells us the payment went through.'].filter(Boolean).join('\n\n');
  const chat = b.send ? await tellSchool(orgId, w.phone, [{ type: 'text', text }], req.user!.id) : { sent: false };
  await audit({ orgId, actor: req.user, action: 'workshop.quote_sent', entityType: 'school_workshop', entityId: id, next: { per_student_paise: per, students: b.students, total_paise: total, whatsapp: chat.sent }, req });
  ok(res, { pay_url: link.shortUrl, total_paise: total, message: text, whatsapp: chat });
}));
/** Razorpay's signed webhook: the only way a workshop becomes paid. Same event twice changes nothing. */
export async function applyWorkshopPayment(db: Db, linkId: string, pay: { id: string; amount: number }): Promise<string | null> {
  const w = await queryOne(`SELECT id, pay_status FROM school_workshops WHERE provider_link_id = $1 FOR UPDATE`, [linkId], db);
  if (!w) return null;
  if (w.pay_status === 'paid') return 'duplicate';
  await exec(`UPDATE school_workshops SET pay_status = 'paid', paid_paise = $2, provider_payment_id = $3, paid_at = NOW(3), status = IF(status = 'requested', 'confirmed', status) WHERE id = $1`, [w.id, pay.amount, pay.id], db);
  return 'workshop_paid';
}
export async function expireWorkshopLink(db: Db, linkId: string) {
  await exec(`UPDATE school_workshops SET pay_status = 'expired' WHERE provider_link_id = $1 AND pay_status = 'link_sent'`, [linkId], db);
}
/** After the webhook's commit: thank the school in the chat (if the window is open) and tell whoever sent the quote. */
export async function tellWorkshopPaid(linkId: string) {
  const w = await queryOne(`SELECT id, org_id, phone, school_name, paid_paise, created_by FROM school_workshops WHERE provider_link_id = $1 AND pay_status = 'paid'`, [linkId]);
  if (!w) return;
  await tellSchool(w.org_id, w.phone, [{ type: 'text', text: `✅ Payment of ${rupees(Number(w.paid_paise))} received for the workshop at ${w.school_name}. Thank you! Your booking is confirmed.` }], null).catch(() => undefined);
  const who = w.created_by ? [w.created_by] : (await query(`SELECT DISTINCT user_id FROM audit_logs WHERE entity_id = $1 AND action = 'workshop.quote_sent'`, [w.id])).map((r: any) => r.user_id).filter(Boolean);
  if (who.length) await tx((db) => notifyUsers(db, { orgId: w.org_id, userIds: who, kind: 'workshop.paid', title: `💰 ${w.school_name} paid ${rupees(Number(w.paid_paise))}`, body: 'Confirmed by Razorpay.', link: `/workshops?w=${w.id}` })).catch(() => undefined);
}

// ------------------------------------------------------------------ report after the workshop
workshopsRouter.post('/:id/report', manage, limit('workshop report', 30), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const w = await own(orgId, id);
  const b = parse(z.object({
    students_attended: z.number().int().min(0).max(10_000), certificates_issued: z.number().int().min(0).max(10_000),
    note: z.string().trim().max(1000).nullish(),
    photos: z.array(z.string().trim().url().max(1000).refine((u) => /^https:\/\//i.test(u), 'Photo links must start with https://')).max(6).default([]),
    send: z.boolean().default(true),
  }), req.body);
  if (w.status === 'cancelled') throw conflict('This workshop is cancelled.', 'CANCELLED');
  await exec(`UPDATE school_workshops SET students_attended = $3, certificates_issued = $4, report_note = $5, report_photos = $6, status = 'done' WHERE id = $1 AND org_id = $2`,
    [id, orgId, b.students_attended, b.certificates_issued, b.note ?? null, JSON.stringify(b.photos)]);
  const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name FROM organizations WHERE id = $1`, [orgId]);
  const text = [`🤖 Workshop report: ${w.school_name}${w.workshop_date ? `, ${label(new Date(w.workshop_date))}` : ''}`,
    `👩‍🎓 ${b.students_attended} students took part\n🏅 ${b.certificates_issued} certificates issued`,
    b.note ?? null,
    `Thank you for hosting ${org?.name ?? 'us'}! Would you like to book the next workshop, or recommend us to another school? Just reply here.`].filter(Boolean).join('\n\n');
  let chat: ChatOut = { sent: false };
  if (b.send) {
    chat = await tellSchool(orgId, w.phone, [{ type: 'text', text }, ...b.photos.map((url, i) => ({ type: 'media' as const, kind: 'image' as const, url, ...(i === 0 ? { caption: w.school_name } : {}) }))], req.user!.id);
    if (chat.sent) await exec(`UPDATE school_workshops SET report_sent_at = NOW(3) WHERE id = $1`, [id]);
  }
  await audit({ orgId, actor: req.user, action: 'workshop.report_saved', entityType: 'school_workshop', entityId: id, next: { students: b.students_attended, certificates: b.certificates_issued, photos: b.photos.length, whatsapp: chat.sent }, req });
  ok(res, { message: text, whatsapp: chat });
}));

// ------------------------------------------------------------------ the booking bot
/** For the bot: free dates as chat variables wd1…wd9 (label) and wd1_date… (YYYY-MM-DD). Empty when there are fewer. */
export async function datesForBot(orgId: string): Promise<Record<string, string>> {
  const dates = await freeDates(orgId, 9); const v: Record<string, string> = { wd_count: String(dates.length) };
  for (let i = 1; i <= 9; i++) { v[`wd${i}`] = dates[i - 1]?.label ?? ''; v[`wd${i}_date`] = dates[i - 1]?.date ?? ''; }
  return v;
}
/** For the bot: the principal confirmed. A workshop request is saved with the date they picked (or none: "call me to fix a date"). */
export async function requestFromBot(orgId: string, phone: string, vars: Record<string, string>) {
  const picked = vars.date_choice ?? '';
  let date: string | null = null;
  for (let i = 1; i <= 9; i++) if (vars[`wd${i}`] && vars[`wd${i}`] === picked) { date = vars[`wd${i}_date`] || null; break; }
  const notes = [vars.role && `Role: ${vars.role}`, vars.budget && `Budget per student: ${vars.budget}`, vars.hall && `Hall with projector: ${vars.hall}`, vars.calltime_choice && `Call: ${vars.calltime_choice}`, !date && picked && `Date: ${picked}`].filter(Boolean).join(' · ');
  const id = newId();
  const partner = await queryOne(`SELECT partner_id FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  await exec(`INSERT INTO school_workshops (id, org_id, partner_id, phone, contact_name, school_name, classes, students_est, workshop_date, status, source, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'requested','bot',$10)`,
    [id, orgId, partner?.partner_id ?? null, phone, (vars.contact_name || '').slice(0, 120) || null, (vars.school || 'School (name not given)').slice(0, 200), (vars.classes || '').slice(0, 60) || null, (vars.students || '').slice(0, 40) || null, date, notes.slice(0, 1000) || null]);
  logger.info({ workshop: id }, 'workshop requested from the bot');
  return id;
}
