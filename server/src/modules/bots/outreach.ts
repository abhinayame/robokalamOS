import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne, tx } from '../../db/pool.js';
import { aiConfigured, runAi } from '../../lib/ai.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requirePerm } from '../../middleware/auth.js';
import { sendTemplateMessage, isConfigured as waConfigured } from '../comms/aisensy.js';
import { runWithCtx } from '../engage/context.js';
import { logOut, send, templateLogMessage } from './runtime.js';

/**
 * Phase 52–53: reaching people the team met in person.
 *  - New chat: message any number with an approved template (the only first message WhatsApp allows), consent recorded,
 *    STOP and Meta's limits respected, chat assigned to the sender. Who may do it is a permission plus a per-person switch,
 *    and an organization can set a daily limit per person (protects the number's quality rating with Meta).
 *  - Follow-up: "remind me in N days if they have not replied" — a notification and a Follow up folder, never an automatic message.
 *  - Pinned templates per person, a visiting-card reader (AI reads the photo; nothing is sent until the person checks and sends).
 *  - Scheduled messages: a normal reply only if the 24-hour window is open when it is due; otherwise an approved template.
 *  - Results per team member: Meta's own delivered/read, our own reply log, and workshop bookings as an estimate (labelled so).
 */
export const outreachRouter = Router();
const manageInbox = requirePerm('crm:manage');
const settingsAdmin = requirePerm('engage:manage');
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };
const enc = encodeURIComponent;

// ------------------------------------------------------------------ templates and what they need
/** What a template needs filled in before it can be sent: body values, a header photo/video/document link, the end of a link button. */
export function needsOf(t: any) {
  const comps = j(t.components, []) as any[]; const h = comps.find((x) => String(x?.type).toUpperCase() === 'HEADER');
  const btns = (comps.find((x) => String(x?.type).toUpperCase() === 'BUTTONS')?.buttons ?? []) as any[];
  const body = comps.find((x) => String(x?.type).toUpperCase() === 'BODY')?.text as string | undefined;
  return {
    variable_names: j(t.variable_names, []) as string[],
    header_media: t.connection_id && h && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(h.format).toUpperCase()) ? String(h.format).toLowerCase() : null,
    url_buttons: t.connection_id ? btns.filter((b) => String(b.type).toUpperCase() === 'URL' && /\{\{1\}\}/.test(String(b.url ?? ''))).map((b) => ({ text: String(b.text ?? ''), url: String(b.url ?? '') })) : [],
    preview: (t.body_preview as string | null) ?? body ?? null,
  };
}
const TPL_COLS = 'id, name, category, language, status, meta_status, connection_id, aisensy_campaign_name, variable_names, body_preview, components';
const sendable = (t: any) => !!t && t.status === 'active' && (t.connection_id ? (!t.meta_status || t.meta_status === 'APPROVED') : !!t.aisensy_campaign_name);
export async function sendableTemplate(orgId: string, id: string) {
  const t = await queryOne(`SELECT ${TPL_COLS} FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [id, orgId]);
  return sendable(t) ? t : null;
}
type TplInput = { params: string[]; header_url?: string | null; button_suffix?: string[] | null };
/** Checks the values against what the template needs. Returns an error message, or null when it can be sent. */
export function checkValues(t: any, v: TplInput): string | null {
  const need = needsOf(t);
  if (v.params.length !== need.variable_names.length || v.params.some((x) => !x)) return `Fill in all ${need.variable_names.length} value${need.variable_names.length === 1 ? '' : 's'} of the template.`;
  if (need.header_media && !v.header_url) return `This template starts with a ${need.header_media}: give an https link to it.`;
  if (need.url_buttons.length && (v.button_suffix ?? []).filter(Boolean).length < need.url_buttons.length) return 'Fill in the end of the link for each button.';
  return null;
}
/** Marketing to this number is held back by Meta's own limit or the organization's frequency cap. Returns why, or null. */
export async function marketingHold(orgId: string, phone: string, category: string | null): Promise<{ code: string; message: string } | null> {
  const { isMarketing, restingPhones } = await import('../engage/sendrules.js');
  if (!isMarketing(category)) return null;
  const r = await restingPhones(orgId);
  if (r.meta.has(phone)) return { code: 'META_LIMITED', message: `Meta held back a marketing message to this number in the last ${r.settings.meta_rest_days} days because of its own limit. Try again later or use a utility template.` };
  if (r.cap.has(phone)) return { code: 'FREQUENCY_CAP', message: `This number already got ${r.settings.freq_cap} marketing message(s) in the last ${r.settings.freq_days} days (your frequency cap in Sending rules).` };
  return null;
}
export const optedOut = async (orgId: string, phone: string) => !!(await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone]));
/** Sends an approved template (Cloud API, or the older provider) and logs it in the chat with who sent it. */
export async function sendAnyTemplate(orgId: string, phone: string, t: any, v: TplInput, userId: string | null): Promise<{ ok: true; providerId: string | null } | { ok: false; message: string }> {
  const need = needsOf(t);
  if (t.connection_id) {
    const { sendTemplateTo } = await import('../engage/campaigns.js');
    const r = await sendTemplateTo(orgId, phone, t.id, v.params, { header_url: v.header_url ?? null, button_suffix: need.url_buttons.length ? v.button_suffix ?? [] : null, userId });
    return r.ok ? { ok: true, providerId: r.providerId ?? null } : { ok: false, message: r.message };
  }
  if (!waConfigured()) return { ok: false, message: 'WhatsApp is not connected on the server.' };
  const name = (await queryOne(`SELECT name FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]))?.name ?? 'there';
  const r = await sendTemplateMessage({ destination: phone.slice(1), campaignName: t.aisensy_campaign_name, userName: name, templateParams: v.params });
  if (!r.ok) return { ok: false, message: `the provider answered ${r.code}` };
  await logOut(phone, templateLogMessage(t, v.params, { headerUrl: v.header_url ?? null }), { orgId, userId, result: r as any });
  return { ok: true, providerId: (r as any).providerId ?? null };
}

// ------------------------------------------------------------------ who may start chats, and how many a day
/** Start of today in the organization's time zone, as a UTC Date. */
export function dayStart(tz: string, now = new Date()): Date {
  let zone = tz; try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = 'Asia/Kolkata'; }
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
  const offset = asUtc - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(+p.year!, +p.month! - 1, +p.day!) - offset);
}
export async function startRules(orgId: string, user: { id: string; permissions?: Set<string>; isSuperAdmin?: boolean }) {
  const has = !!user.isSuperAdmin || !!user.permissions?.has('inbox:start_chat');
  const r = await queryOne(`SELECT can_start, daily_cap FROM inbox_member_rules WHERE org_id = $1 AND user_id = $2`, [orgId, user.id]);
  const s = await queryOne(`SELECT s.new_chat_daily_cap, o.timezone FROM organizations o LEFT JOIN wa_engage_settings s ON s.org_id = o.id WHERE o.id = $1`, [orgId]);
  const cap = r?.daily_cap != null ? Number(r.daily_cap) : s?.new_chat_daily_cap != null ? Number(s.new_chat_daily_cap) : null;
  const used = Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_chat_starts WHERE org_id = $1 AND user_id = $2 AND created_at >= $3`, [orgId, user.id, dayStart(s?.timezone ?? 'Asia/Kolkata')]))?.n ?? 0);
  return { has_permission: has, switched_off: r ? !r.can_start : false, can_start: has && (r ? !!r.can_start : true), daily_cap: cap, used_today: used };
}
outreachRouter.get('/new-chat/me', manageInbox, wrap(async (req, res) => ok(res, await startRules(orgIdOf(req), req.user as any))));

outreachRouter.get('/new-chat/rules', manageInbox, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const s = await queryOne(`SELECT s.new_chat_daily_cap, o.timezone FROM organizations o LEFT JOIN wa_engage_settings s ON s.org_id = o.id WHERE o.id = $1`, [orgId]);
  const members = await query(`SELECT u.id AS user_id, u.full_name,
      EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'inbox:start_chat' WHERE ur.user_id = u.id) AS has_permission,
      r.can_start, r.daily_cap,
      (SELECT COUNT(*) FROM wa_chat_starts s WHERE s.org_id = u.org_id AND s.user_id = u.id AND s.created_at >= $2) AS today
    FROM users u LEFT JOIN inbox_member_rules r ON r.org_id = u.org_id AND r.user_id = u.id
    WHERE u.org_id = $1 AND u.status = 'active' AND EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'crm:manage' WHERE ur.user_id = u.id)
    ORDER BY u.full_name`, [orgId, dayStart(s?.timezone ?? 'Asia/Kolkata')]);
  ok(res, { daily_cap: s?.new_chat_daily_cap == null ? null : Number(s.new_chat_daily_cap), members: members.map((m: any) => ({ user_id: m.user_id, full_name: m.full_name, has_permission: !!m.has_permission, can_start: m.can_start == null ? true : !!m.can_start, daily_cap: m.daily_cap == null ? null : Number(m.daily_cap), today: Number(m.today) })) });
}));
outreachRouter.put('/new-chat/rules', settingsAdmin, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const b = parse(z.object({
    daily_cap: z.number().int().min(1).max(1000).nullable(),
    members: z.array(z.object({ user_id: uuid, can_start: z.boolean(), daily_cap: z.number().int().min(1).max(1000).nullable() })).max(500).default([]),
  }), req.body);
  await exec(`INSERT INTO wa_engage_settings (org_id, new_chat_daily_cap, updated_by) VALUES ($1,$2,$3) ON DUPLICATE KEY UPDATE new_chat_daily_cap = VALUES(new_chat_daily_cap), updated_by = VALUES(updated_by)`, [orgId, b.daily_cap, req.user!.id]);
  for (const m of b.members) {
    if (!(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2`, [m.user_id, orgId]))) throw badRequest('Unknown team member.');
    await exec(`INSERT INTO inbox_member_rules (org_id, user_id, can_start, daily_cap, updated_by) VALUES ($1,$2,$3,$4,$5) ON DUPLICATE KEY UPDATE can_start = VALUES(can_start), daily_cap = VALUES(daily_cap), updated_by = VALUES(updated_by)`,
      [orgId, m.user_id, m.can_start ? 1 : 0, m.daily_cap, req.user!.id]);
  }
  await audit({ orgId, actor: req.user, action: 'inbox.new_chat_rules_saved', entityType: 'wa_engage_settings', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ templates (pinned first)
outreachRouter.get('/new-chat/templates', manageInbox, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT ${TPL_COLS}, (p.template_id IS NOT NULL) AS pinned FROM whatsapp_templates t LEFT JOIN wa_template_pins p ON p.template_id = t.id AND p.user_id = $2
    WHERE t.org_id = $1 AND t.status = 'active' AND ((t.connection_id IS NOT NULL AND (t.meta_status IS NULL OR t.meta_status = 'APPROVED')) OR (t.connection_id IS NULL AND t.aisensy_campaign_name IS NOT NULL))
    ORDER BY pinned DESC, t.name`, [orgId, req.user!.id]);
  ok(res, rows.map((t: any) => ({ id: t.id, name: t.name, category: t.category ?? null, language: t.language ?? null, pinned: !!t.pinned, ...needsOf(t) })));
}));
outreachRouter.put('/new-chat/templates/:id/pin', manageInbox, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id); const b = parse(z.object({ pinned: z.boolean() }), req.body);
  if (!(await queryOne(`SELECT 1 AS x FROM whatsapp_templates WHERE id = $1 AND org_id = $2`, [id, orgId]))) throw notFound('Template');
  if (b.pinned) {
    const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM wa_template_pins WHERE org_id = $1 AND user_id = $2 AND template_id <> $3`, [orgId, req.user!.id, id]))?.n ?? 0);
    if (n >= 3) throw conflict('You can pin up to 3 templates. Unpin one first.', 'TOO_MANY_PINS');
    await exec(`INSERT IGNORE INTO wa_template_pins (user_id, org_id, template_id) VALUES ($1,$2,$3)`, [req.user!.id, orgId, id]);
  } else await exec(`DELETE FROM wa_template_pins WHERE user_id = $1 AND org_id = $2 AND template_id = $3`, [req.user!.id, orgId, id]);
  ok(res, { pinned: b.pinned });
}));

// ------------------------------------------------------------------ visiting card
const cardSchema = z.object({
  is_card: z.boolean().describe('true only if the picture is a visiting / business card'),
  name: z.string().nullable().describe('the person\'s name exactly as printed, or null'),
  title: z.string().nullable().describe('job title as printed, e.g. Principal, or null'),
  organization: z.string().nullable().describe('school or organization name as printed, or null'),
  city: z.string().nullable().describe('town or city as printed in the address, or null'),
  phones: z.array(z.string()).describe('every phone or mobile number exactly as printed, mobiles first'),
  email: z.string().nullable().describe('email as printed, or null'),
});
/**
 * Reads a visiting card photo so the New chat form fills itself in. The photo is not stored and nothing is sent: the person checks
 * the details and presses Send. Only what is printed is returned; a number is offered only if it reads as a valid mobile.
 */
outreachRouter.post('/new-chat/scan', manageInbox, limit('card scan', 30), express.raw({ type: () => true, limit: '6mb' }), wrap(async (req, res) => {
  const data = req.body as Buffer;
  if (!Buffer.isBuffer(data) || !data.length) throw badRequest('Choose a photo of the card.');
  // the type is read from the file itself, not from what the browser says
  const mime = data[0] === 0xff && data[1] === 0xd8 ? 'image/jpeg' : data.subarray(0, 4).toString('hex') === '89504e47' ? 'image/png'
    : data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : '';
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) throw badRequest('Use a JPG, PNG or WebP photo.');
  if (data.length > 5_000_000) throw badRequest('The photo is too large (5 MB at most).');
  if (!aiConfigured()) throw conflict('Reading cards needs AI to be set up on the server (ANTHROPIC_API_KEY). Type the details instead.', 'AI_OFF');
  const r = await runAi({ fast: true,
    system: 'You read visiting cards for an education company in India. Report only what is printed on the card. Never guess, complete or correct a value. If something is not printed, return null.',
    user: 'Read this visiting card: the person\'s name, job title, school or organization, town or city, every phone number and the email.',
    schema: cardSchema, maxTokens: 600, image: { data, mime },
  }).catch(() => null);
  if (!r) throw conflict('The card could not be read. Try a sharper photo in good light, or type the details.', 'NOT_READ');
  if (!r.is_card) throw badRequest('That does not look like a visiting card.');
  const { toE164 } = await import('../engage/contacts.js');
  const numbers = r.phones.map((p) => ({ printed: p, e164: toE164(p) })).filter((x) => x.e164);
  await audit({ orgId: orgIdOf(req), actor: req.user, action: 'inbox.card_scanned', entityType: 'wa_contact', entityId: numbers[0]?.e164 ?? null, next: { found_number: !!numbers.length }, req });
  ok(res, { name: r.name, title: r.title, organization: r.organization, city: r.city, email: r.email, numbers });
}));

// ------------------------------------------------------------------ start a chat (or send a template inside one)
const tplBody = {
  template_id: uuid,
  params: z.array(z.string().trim().max(1000)).max(10).default([]),
  header_url: z.string().trim().url('Give a full link to the file.').max(1000).refine((u) => /^https:\/\//i.test(u), 'Use a link that starts with https://').nullish(),
  button_suffix: z.array(z.string().trim().max(200)).max(3).nullish(),
};
/**
 * Start a WhatsApp chat with a number that may not be a contact yet (a principal met today, a parent who called), or — with
 * mode "existing" — send a template inside a chat whose 24-hour window has closed. WhatsApp allows only an approved template as
 * the first message. The contact is created if new (never duplicated), the team member confirms the person agreed to get
 * WhatsApp messages (recorded as consent), the chat is assigned to them and shows in the inbox before any reply.
 * A number that replied STOP is never messaged, and marketing respects the frequency cap and Meta's own limit (Sending rules).
 */
outreachRouter.post('/new-chat', manageInbox, limit('inbox new chat', 30), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const userId = req.user!.id;
  const b = parse(z.object({
    mode: z.enum(['new', 'existing']).default('new'),
    phone: z.string().trim().min(8, 'Enter the mobile number.').max(24),
    name: z.string().trim().max(80).nullish(),
    ...tplBody,
    consent: z.literal(true, { error: 'Confirm that they agreed to get WhatsApp messages from you.' }),
    follow_up_days: z.number().int().min(1).max(14).nullish(),
  }), req.body);
  const { toE164 } = await import('../engage/contacts.js');
  const phone = toE164(b.phone); if (!phone) throw badRequest('Enter a mobile number: 10 digits for India, or + and the country code (e.g. +971 50 123 4567).');
  const existing = await queryOne(`SELECT phone, name, opted_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  if (b.mode === 'existing' && !existing) throw notFound('Chat');
  if (b.mode === 'new') {
    const rules = await startRules(orgId, req.user as any);
    if (!rules.can_start) throw forbidden(rules.has_permission ? 'Starting new chats is switched off for you. Ask an admin (Team inbox → New chat rules).' : 'Your role cannot start new chats.');
    if (rules.daily_cap != null && rules.used_today >= rules.daily_cap) throw conflict(`You have started ${rules.used_today} new chats today, your daily limit. This protects your WhatsApp number's quality rating with Meta. Try again tomorrow.`, 'DAILY_LIMIT');
  }
  const t = await sendableTemplate(orgId, b.template_id); if (!t) throw badRequest('Choose an approved template.');
  const bad = checkValues(t, b); if (bad) throw badRequest(bad);
  if (await optedOut(orgId, phone)) throw conflict('This number replied STOP earlier, so WhatsApp messages to it are switched off. They can message you to start again.', 'OPTED_OUT');
  const hold = await marketingHold(orgId, phone, t.category); if (hold) throw conflict(hold.message, hold.code);
  if (!t.connection_id && !waConfigured()) throw conflict('WhatsApp is not connected on the server.', 'NOT_CONFIGURED');
  // the contact: created if new, never a duplicate; a name typed here fills an empty name only
  if (!existing) {
    const { assertWithin } = await import('../billing/plans.js'); await assertWithin(orgId, 'contacts');
    await exec(`INSERT IGNORE INTO wa_contacts (org_id, phone, name, channel, source) VALUES ($1,$2,$3,'whatsapp','inbox')`, [orgId, phone, b.name || null]);
  } else if (b.name && !existing.name) await exec(`UPDATE wa_contacts SET name = $3 WHERE org_id = $1 AND phone = $2`, [orgId, phone, b.name]);
  if (!existing?.opted_in_at) await (await import('../engage/overview.js')).recordConsent(orgId, phone, 'opt_in', 'staff', 'Agreed to WhatsApp messages from the team', b.mode === 'new' ? 'Chat started from the team inbox' : 'Template sent from the team inbox', userId);
  const r = await sendAnyTemplate(orgId, phone, t, b, userId);
  if (!r.ok) throw conflict(`WhatsApp did not accept the message: ${r.message}`, 'SEND_FAILED');
  // any follow-up this number was waiting for is done: a template just went out
  await exec(`UPDATE wa_chat_starts SET follow_up_state = 'done' WHERE org_id = $1 AND phone = $2 AND follow_up_state IN ('waiting','due')`, [orgId, phone]);
  if (b.mode === 'new') {
    await exec(`UPDATE wa_contacts SET started_at = NOW(3), started_by = $3, assigned_to = COALESCE(assigned_to, $3), conv_status = 'open', resolved_at = NULL WHERE org_id = $1 AND phone = $2`, [orgId, phone, userId]);
    await exec(`INSERT INTO wa_chat_starts (id, org_id, phone, user_id, template_id, provider_message_id, created_contact, follow_up_at, follow_up_state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [newId(), orgId, phone, userId, t.id, r.providerId, existing ? 0 : 1, b.follow_up_days ? new Date(Date.now() + b.follow_up_days * 86_400_000) : null, b.follow_up_days ? 'waiting' : null]);
  }
  await audit({ orgId, actor: req.user, action: b.mode === 'new' ? 'inbox.new_chat' : 'inbox.template_sent', entityType: 'wa_contact', entityId: phone, next: { template: t.name, created: !existing, follow_up_days: b.follow_up_days ?? null }, req });
  if (!existing) await (await import('../engage/workflows.js')).emit(orgId, 'contact.created', phone, { source: 'inbox' });
  ok(res, { phone, created: !existing }, undefined, 201);
}));

// ------------------------------------------------------------------ follow-ups
/** Their reply ends any follow-up waiting on them, and counts as a reply for the results. Called for every incoming message. */
export async function noteReplyToStart(orgId: string, phone: string) {
  await exec(`UPDATE wa_chat_starts SET replied_at = NOW(3), follow_up_state = IF(follow_up_state IN ('waiting','due'), 'replied', follow_up_state) WHERE org_id = $1 AND phone = $2 AND replied_at IS NULL`, [orgId, phone]);
}
/** Follow-ups that fell due: tell the person who started the chat (a notification only: nothing is sent to the contact). */
export async function runFollowUpsOnce(now = new Date()) {
  const due = await query(`SELECT s.id, s.org_id, s.phone, s.user_id, c.name FROM wa_chat_starts s LEFT JOIN wa_contacts c ON c.org_id = s.org_id AND c.phone = s.phone
    WHERE s.follow_up_state = 'waiting' AND s.follow_up_at <= $1 ORDER BY s.follow_up_at LIMIT 200`, [now]);
  let n = 0;
  for (const s of due) {
    const r: any = await exec(`UPDATE wa_chat_starts SET follow_up_state = 'due' WHERE id = $1 AND follow_up_state = 'waiting'`, [s.id]);
    if (!Number(r?.affectedRows)) continue;
    n++;
    await tx((db) => notifyUsers(db, { orgId: s.org_id, userIds: [s.user_id], kind: 'inbox.follow_up', title: `⏰ Follow up: ${s.name ?? s.phone} has not replied`, body: 'Open the chat to send a follow-up template, or mark it done.', link: `/bots/inbox?c=${enc(s.phone)}&view=follow_up` })).catch((e) => logger.warn({ err: e }, 'follow-up notice failed'));
  }
  return n;
}
outreachRouter.post('/follow-ups/:phone/done', manageInbox, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = String(req.params.phone);
  const r: any = await exec(`UPDATE wa_chat_starts SET follow_up_state = 'done' WHERE org_id = $1 AND phone = $2 AND follow_up_state IN ('waiting','due')`, [orgId, phone]);
  ok(res, { done: Number(r?.affectedRows ?? 0) });
}));
outreachRouter.get('/follow-ups/:phone', manageInbox, wrap(async (req, res) => {
  ok(res, await queryOne(`SELECT s.follow_up_at, s.follow_up_state, u.full_name AS by_user FROM wa_chat_starts s JOIN users u ON u.id = s.user_id WHERE s.org_id = $1 AND s.phone = $2 AND s.follow_up_state IN ('waiting','due') ORDER BY s.created_at DESC LIMIT 1`, [orgIdOf(req), String(req.params.phone)]));
}));

// ------------------------------------------------------------------ scheduled messages
const scheduleBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), body: z.string().trim().min(1, 'Type the message.').max(4000), send_at: z.coerce.date() }),
  z.object({ kind: z.literal('template'), ...tplBody, send_at: z.coerce.date() }),
]);
const contactFor = async (req: Request) => {
  const c = await queryOne(`SELECT phone, last_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgIdOf(req), String(req.params.phone)]);
  if (!c) throw notFound('Chat'); if (String(c.phone).includes(':')) throw badRequest('Scheduling is for WhatsApp chats.');
  return c;
};
outreachRouter.post('/scheduled/:phone', manageInbox, limit('schedule', 60), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const c = await contactFor(req); const b = parse(scheduleBody, req.body);
  const at = b.send_at.getTime();
  if (at < Date.now() + 60_000) throw badRequest('Choose a time at least a minute from now.');
  if (at > Date.now() + 30 * 86_400_000) throw badRequest('Choose a time within the next 30 days.');
  if (await optedOut(orgId, c.phone)) throw conflict('This number replied STOP, so WhatsApp messages to it are switched off.', 'OPTED_OUT');
  if (b.kind === 'text') {
    const closes = c.last_in_at ? new Date(c.last_in_at).getTime() + 24 * 3600_000 : 0;
    if (at >= closes) throw conflict(closes > Date.now() ? `The 24-hour window closes at ${new Date(closes).toISOString()}. Choose an earlier time, or schedule an approved template.` : 'The 24-hour window is closed, so only an approved template can be scheduled.', 'WINDOW_CLOSES');
  } else {
    const t = await sendableTemplate(orgId, b.template_id); if (!t) throw badRequest('Choose an approved template.');
    const bad = checkValues(t, b); if (bad) throw badRequest(bad);
  }
  const id = newId();
  await exec(`INSERT INTO wa_scheduled_messages (id, org_id, phone, user_id, kind, body, template_id, params, header_url, button_suffix, send_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, orgId, c.phone, req.user!.id, b.kind, b.kind === 'text' ? b.body : null, b.kind === 'template' ? b.template_id : null, b.kind === 'template' ? JSON.stringify(b.params) : null,
      b.kind === 'template' ? b.header_url ?? null : null, b.kind === 'template' && b.button_suffix ? JSON.stringify(b.button_suffix) : null, b.send_at]);
  await audit({ orgId, actor: req.user, action: 'inbox.message_scheduled', entityType: 'wa_contact', entityId: c.phone, next: { id, kind: b.kind, send_at: b.send_at }, req });
  ok(res, { id }, undefined, 201);
}));
outreachRouter.get('/scheduled/:phone', manageInbox, wrap(async (req, res) => {
  const rows = await query(`SELECT m.id, m.kind, m.body, m.send_at, m.status, m.error, m.sent_at, t.name AS template, m.params, u.full_name AS by_user, m.user_id
    FROM wa_scheduled_messages m JOIN users u ON u.id = m.user_id LEFT JOIN whatsapp_templates t ON t.id = m.template_id
    WHERE m.org_id = $1 AND m.phone = $2 AND (m.status IN ('scheduled','sending') OR m.created_at > DATE_SUB(NOW(3), INTERVAL 7 DAY)) ORDER BY m.send_at DESC LIMIT 30`, [orgIdOf(req), String(req.params.phone)]);
  ok(res, rows.map((r: any) => ({ ...r, params: j(r.params, []) })));
}));
outreachRouter.delete('/scheduled/item/:id', manageInbox, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  const r: any = await exec(`UPDATE wa_scheduled_messages SET status = 'cancelled' WHERE id = $1 AND org_id = $2 AND status = 'scheduled'`, [id, orgId]);
  if (!Number(r?.affectedRows)) throw conflict('It was already sent or cancelled.', 'NOT_SCHEDULED');
  await audit({ orgId, actor: req.user, action: 'inbox.scheduled_cancelled', entityType: 'wa_scheduled_message', entityId: id, req });
  ok(res, { cancelled: true });
}));
/** Sends what is due. Each message is checked again when it goes: STOP, the 24-hour window, the template and Meta's limits. */
export async function runScheduledOnce(now = new Date()) {
  const due = await query(`SELECT * FROM wa_scheduled_messages WHERE status = 'scheduled' AND send_at <= $1 ORDER BY send_at LIMIT 50`, [now]);
  let sent = 0;
  for (const m of due) {
    const claim: any = await exec(`UPDATE wa_scheduled_messages SET status = 'sending' WHERE id = $1 AND status = 'scheduled'`, [m.id]);
    if (!Number(claim?.affectedRows)) continue;
    const fail = async (why: string) => {
      await exec(`UPDATE wa_scheduled_messages SET status = 'failed', error = $2 WHERE id = $1`, [m.id, why.slice(0, 300)]);
      await tx((db) => notifyUsers(db, { orgId: m.org_id, userIds: [m.user_id], kind: 'inbox.scheduled_failed', title: '⚠️ A scheduled WhatsApp message was not sent', body: why.slice(0, 300), link: `/bots/inbox?c=${enc(m.phone)}` })).catch(() => undefined);
    };
    try {
      if (await optedOut(m.org_id, m.phone)) { await fail('They replied STOP before it was due.'); continue; }
      const c = await queryOne(`SELECT last_in_at, connection_id FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [m.org_id, m.phone]);
      if (m.kind === 'text') {
        if (!c?.last_in_at || new Date(c.last_in_at).getTime() < Date.now() - 24 * 3600_000) { await fail('The 24-hour window had closed, so WhatsApp does not allow a normal message. Send an approved template instead.'); continue; }
        const r = await runWithCtx({ orgId: m.org_id, connectionId: c.connection_id ?? undefined }, () => send(m.phone, { type: 'text', text: m.body }, { orgId: m.org_id, userId: m.user_id }));
        if (!r.ok) { await fail(`WhatsApp did not accept it: ${r.message}`); continue; }
      } else {
        const t = await sendableTemplate(m.org_id, m.template_id);
        if (!t) { await fail('The template is no longer approved.'); continue; }
        const hold = await marketingHold(m.org_id, m.phone, t.category); if (hold) { await fail(hold.message); continue; }
        const r = await sendAnyTemplate(m.org_id, m.phone, t, { params: j(m.params, []), header_url: m.header_url, button_suffix: j(m.button_suffix, null) }, m.user_id);
        if (!r.ok) { await fail(`WhatsApp did not accept it: ${r.message}`); continue; }
        await exec(`UPDATE wa_chat_starts SET follow_up_state = 'done' WHERE org_id = $1 AND phone = $2 AND follow_up_state IN ('waiting','due')`, [m.org_id, m.phone]);
      }
      await exec(`UPDATE wa_scheduled_messages SET status = 'sent', sent_at = NOW(3), error = NULL WHERE id = $1`, [m.id]);
      sent++;
    } catch (e) { logger.warn({ err: e }, 'scheduled message failed'); await fail('Something went wrong while sending.').catch(() => undefined); }
  }
  return sent;
}

// ------------------------------------------------------------------ results per team member
/**
 * For each team member, chats they started in the period and what happened. Kinds are kept apart:
 * Meta = delivered / read as WhatsApp reported them; ours = replies we received (our own message log);
 * estimate = workshop requests from those numbers after the chat started (they may have come for another reason).
 */
outreachRouter.get('/outreach/results', manageInbox, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await query(`SELECT u.id AS user_id, u.full_name, COUNT(*) AS started, SUM(s.created_contact) AS new_contacts,
      SUM(w.status IN ('delivered','read')) AS delivered, SUM(w.status = 'read') AS seen, SUM(w.status = 'failed') AS failed,
      SUM(s.replied_at IS NOT NULL) AS replied, SUM(s.follow_up_state = 'due') AS follow_ups_due,
      SUM(EXISTS (SELECT 1 FROM school_workshops sw WHERE sw.org_id = s.org_id AND sw.phone = s.phone AND sw.created_at >= s.created_at AND sw.status <> 'cancelled')) AS workshops
    FROM wa_chat_starts s JOIN users u ON u.id = s.user_id
    LEFT JOIN wa_conversation w ON w.org_id = s.org_id AND w.provider_message_id = s.provider_message_id AND s.provider_message_id IS NOT NULL
    WHERE s.org_id = $1 AND s.created_at >= $2 GROUP BY u.id, u.full_name ORDER BY started DESC`, [orgId, since]);
  const n = (v: unknown) => Number(v ?? 0);
  ok(res, {
    days,
    people: rows.map((r: any) => ({ user_id: r.user_id, full_name: r.full_name, started: n(r.started), new_contacts: n(r.new_contacts), delivered: n(r.delivered), read: n(r.seen), failed: n(r.failed), replied: n(r.replied), follow_ups_due: n(r.follow_ups_due), workshops: n(r.workshops) })),
    sources: { delivered: 'meta', read: 'meta', failed: 'meta', started: 'ours', new_contacts: 'ours', replied: 'ours', follow_ups_due: 'ours', workshops: 'estimate' },
  });
}));

// ------------------------------------------------------------------ the school a chat belongs to
outreachRouter.get('/school/:phone', manageInbox, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = String(req.params.phone);
  const c = await queryOne(`SELECT c.partner_id, p.name AS partner_name, p.code AS partner_code FROM wa_contacts c LEFT JOIN demo_partners p ON p.id = c.partner_id AND p.org_id = c.org_id WHERE c.org_id = $1 AND c.phone = $2`, [orgId, phone]);
  if (!c) throw notFound('Chat');
  const workshops = await query(`SELECT id, school_name, workshop_date, status, pay_status, quote_total_paise, report_sent_at FROM school_workshops WHERE org_id = $1 AND (phone = $2 OR (partner_id IS NOT NULL AND partner_id = $3)) ORDER BY created_at DESC LIMIT 10`, [orgId, phone, c.partner_id ?? null]);
  ok(res, { partner: c.partner_id ? { id: c.partner_id, name: c.partner_name, code: c.partner_code } : null, workshops });
}));
outreachRouter.put('/school/:phone', manageInbox, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = String(req.params.phone);
  const b = parse(z.object({ partner_id: uuid.nullable() }), req.body);
  if (b.partner_id && !(await queryOne(`SELECT 1 AS x FROM demo_partners WHERE id = $1 AND org_id = $2`, [b.partner_id, orgId]))) throw notFound('School');
  const r: any = await exec(`UPDATE wa_contacts SET partner_id = $3 WHERE org_id = $1 AND phone = $2`, [orgId, phone, b.partner_id]);
  if (!Number(r?.affectedRows)) throw notFound('Chat');
  if (b.partner_id) await exec(`UPDATE school_workshops SET partner_id = $3 WHERE org_id = $1 AND phone = $2 AND partner_id IS NULL`, [orgId, phone, b.partner_id]);
  await audit({ orgId, actor: req.user, action: 'inbox.school_linked', entityType: 'wa_contact', entityId: phone, next: b, req });
  ok(res, { partner_id: b.partner_id });
}));
outreachRouter.get('/schools', manageInbox, wrap(async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 60);
  ok(res, await query(`SELECT id, name, code FROM demo_partners WHERE org_id = $1 AND active = TRUE ${q ? 'AND name LIKE $2' : ''} ORDER BY name LIMIT 30`, q ? [orgIdOf(req), `%${q.replace(/[%_\\]/g, '\\$&')}%`] : [orgIdOf(req)]));
}));

// ------------------------------------------------------------------ background passes
let timer: NodeJS.Timeout | null = null; let busy = false;
export function startOutreachWorker(everyMs = 30_000) {
  if (timer) return;
  timer = setInterval(() => {
    if (busy) return; busy = true;
    Promise.all([runScheduledOnce(), runFollowUpsOnce()]).catch((e) => logger.warn({ err: e }, 'outreach pass failed')).finally(() => { busy = false; });
  }, everyMs); timer.unref?.();
}
export function stopOutreachWorker() { if (timer) clearInterval(timer); timer = null; }
