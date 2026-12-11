import { emit } from './workflows.js';
import express, { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';
import { resolveSender } from './connections.js';
import { publish, stream } from './events.js';
import { sendRaw, uploadMedia, type Creds } from './providers.js';

/**
 * Phase 39: inbox v2 on top of the Phase 32 team inbox (/api/bots/inbox stays the place to read and reply):
 * conversation status and priority, teams with keyword routing, a short "someone is replying" lock so two people do not
 * answer at once, live updates over Server-Sent Events, agent availability, and sending photos and files.
 */
export const inboxRouter = Router();
const manage = requirePerm('crm:manage'); const admin = requirePerm('engage:manage');
const uuid = z.string().uuid();
const phoneRe = /^(\+\d{10,15}|(ig|fb):\d{5,30})$/;
const phoneOf = (v: unknown) => parse(z.string().regex(phoneRe, 'Unknown chat.'), String(v));
const LOCK_SECONDS = 90;
async function chat(orgId: string, phone: string) { const c = await queryOne(`SELECT phone, name, last_in_at, conv_status, locked_by, locked_until FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]); if (!c) throw notFound('Conversation'); return c; }

inboxRouter.get('/stream', requireAnyPerm('crm:read', 'engage:read'), (req, res) => stream(req, res));

// ------------------------------------------------------------------ status, priority, team
inboxRouter.put('/inbox/:phone/state', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = phoneOf(req.params.phone); const before = await chat(orgId, phone);
  const b = parse(z.object({ status: z.enum(['open', 'pending', 'resolved']).optional(), priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(), team_id: uuid.nullable().optional() }), req.body);
  if (b.team_id && !(await queryOne(`SELECT 1 AS x FROM inbox_teams WHERE id = $1 AND org_id = $2`, [b.team_id, orgId]))) throw badRequest('Unknown team.');
  const sets: string[] = []; const p: unknown[] = [orgId, phone];
  if (b.status) { p.push(b.status); sets.push(`conv_status = $${p.length}`, `resolved_at = IF($${p.length} = 'resolved', NOW(3), NULL)`); if (b.status === 'resolved') sets.push('unread = 0', 'locked_by = NULL', 'locked_until = NULL'); }
  if (b.priority) { p.push(b.priority); sets.push(`priority = $${p.length}`); }
  if (b.team_id !== undefined) { p.push(b.team_id); sets.push(`team_id = $${p.length}`); }
  if (!sets.length) throw badRequest('Nothing to change.');
  await exec(`UPDATE wa_contacts SET ${sets.join(', ')} WHERE org_id = $1 AND phone = $2`, p);
  if (b.status === 'resolved') await audit({ orgId, actor: req.user, action: 'inbox.resolved', entityType: 'wa_contact', entityId: phone, req });
  publish(orgId, { type: 'chat', phone, by: req.user!.id, detail: b.status ?? b.priority ?? 'team' });
  if (b.status) await emit(orgId, 'conversation.status_changed', phone, { status: b.status });
  // Phase 51: "How did we do?" when the chat is resolved (only if switched on and the 24-hour window is open)
  let survey: { asked: boolean; reason?: string } | null = null;
  if (b.status === 'resolved' && before.conv_status !== 'resolved') survey = await (await import('./sendrules.js')).askCsat(orgId, phone, req.user!.id).catch(() => ({ asked: false, reason: 'error' }));
  ok(res, { saved: true, survey });
}));

// ------------------------------------------------------------------ collision lock: "Ravi is replying"
inboxRouter.post('/inbox/:phone/lock', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = phoneOf(req.params.phone); await chat(orgId, phone); const me = req.user!.id;
  const r: any = await exec(`UPDATE wa_contacts SET locked_by = $3, locked_until = DATE_ADD(NOW(3), INTERVAL ${LOCK_SECONDS} SECOND) WHERE org_id = $1 AND phone = $2 AND (locked_by IS NULL OR locked_by = $3 OR locked_until < NOW(3))`, [orgId, phone, me]);
  const now = await queryOne(`SELECT c.locked_by, c.locked_until, u.full_name FROM wa_contacts c LEFT JOIN users u ON u.id = c.locked_by WHERE c.org_id = $1 AND c.phone = $2`, [orgId, phone]);
  if (Number(r?.affectedRows ?? 0) && now?.locked_by === me) publish(orgId, { type: 'lock', phone, by: me, detail: 'on' });
  ok(res, { mine: now?.locked_by === me, locked_by: now?.locked_by ?? null, locked_by_name: now?.locked_by === me ? null : now?.full_name ?? null, until: now?.locked_until ?? null });
}));
inboxRouter.delete('/inbox/:phone/lock', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = phoneOf(req.params.phone);
  const r: any = await exec(`UPDATE wa_contacts SET locked_by = NULL, locked_until = NULL WHERE org_id = $1 AND phone = $2 AND locked_by = $3`, [orgId, phone, req.user!.id]);
  if (Number(r?.affectedRows ?? 0)) publish(orgId, { type: 'lock', phone, by: req.user!.id, detail: 'off' });
  ok(res, { released: true });
}));

// ------------------------------------------------------------------ teams
inboxRouter.get('/inbox-teams', requireAnyPerm('crm:read', 'engage:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const teams = await query(`SELECT t.id, t.name, t.keywords, (SELECT COUNT(*) FROM wa_contacts c WHERE c.org_id = t.org_id AND c.team_id = t.id AND c.conv_status <> 'resolved' AND c.last_in_at > DATE_SUB(NOW(3), INTERVAL 30 DAY)) AS open_chats FROM inbox_teams t WHERE t.org_id = $1 ORDER BY t.name`, [orgId]);
  const members = await query(`SELECT m.team_id, u.id, u.full_name FROM inbox_team_members m JOIN inbox_teams t ON t.id = m.team_id JOIN users u ON u.id = m.user_id WHERE t.org_id = $1 ORDER BY u.full_name`, [orgId]);
  ok(res, teams.map((t: any) => ({ ...t, open_chats: Number(t.open_chats), keywords: t.keywords ? String(t.keywords).split(',') : [], members: members.filter((m: any) => m.team_id === t.id).map((m: any) => ({ id: m.id, full_name: m.full_name })) })));
}));
const teamBody = z.object({ name: z.string().trim().min(2).max(60), keywords: z.array(z.string().trim().toLowerCase().min(2).max(30)).max(20).default([]), member_ids: z.array(uuid).max(100).default([]) });
async function saveMembers(orgId: string, teamId: string, ids: string[]) {
  const uniq = [...new Set(ids)];
  if (uniq.length) { const n = Number((await queryOne(`SELECT COUNT(*) AS n FROM users WHERE org_id = $1 AND status = 'active' AND deleted_at IS NULL AND id IN (${uniq.map((_, i) => `$${i + 2}`).join(',')})`, [orgId, ...uniq]))?.n ?? 0); if (n !== uniq.length) throw badRequest('Unknown team member.'); }
  await exec(`DELETE FROM inbox_team_members WHERE team_id = $1`, [teamId]);
  for (const u of uniq) await exec(`INSERT INTO inbox_team_members (team_id, user_id) VALUES ($1,$2)`, [teamId, u]);
}
const kw = (k: string[]) => (k.length ? [...new Set(k.map((x) => x.replace(/,/g, ' ')))].join(',').slice(0, 300) : null);
inboxRouter.post('/inbox-teams', admin, wrap(async (req, res) => {
  const b = parse(teamBody, req.body); const orgId = orgIdOf(req); const id = newId();
  try { await exec(`INSERT INTO inbox_teams (id, org_id, name, keywords) VALUES ($1,$2,$3,$4)`, [id, orgId, b.name, kw(b.keywords)]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict(`There is already a team called "${b.name}".`, 'DUPLICATE'); throw e; }
  await saveMembers(orgId, id, b.member_ids);
  ok(res, { id }, undefined, 201);
}));
inboxRouter.put('/inbox-teams/:id', admin, wrap(async (req, res) => {
  const b = parse(teamBody, req.body); const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  if (!(await queryOne(`SELECT 1 AS x FROM inbox_teams WHERE id = $1 AND org_id = $2`, [id, orgId]))) throw notFound('Team');
  try { await exec(`UPDATE inbox_teams SET name = $3, keywords = $4 WHERE id = $1 AND org_id = $2`, [id, orgId, b.name, kw(b.keywords)]); }
  catch (e: any) { if (e?.errno === 1062) throw conflict(`There is already a team called "${b.name}".`, 'DUPLICATE'); throw e; }
  await saveMembers(orgId, id, b.member_ids);
  ok(res, { saved: true });
}));
/** Deletes the team; its chats stay, without a team. */
inboxRouter.delete('/inbox-teams/:id', admin, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const id = parse(uuid, req.params.id);
  await exec(`UPDATE wa_contacts SET team_id = NULL WHERE org_id = $1 AND team_id = $2`, [orgId, id]);
  const r: any = await exec(`DELETE FROM inbox_teams WHERE id = $1 AND org_id = $2`, [id, orgId]); if (!r?.affectedRows) throw notFound('Team');
  ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ availability
inboxRouter.get('/inbox-agents', requireAnyPerm('crm:read', 'engage:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  ok(res, (await query(`SELECT u.id, u.full_name, COALESCE(st.status, 'available') AS status, st.updated_at,
      (SELECT COUNT(*) FROM wa_contacts c WHERE c.org_id = $1 AND c.assigned_to = u.id AND c.conv_status <> 'resolved' AND c.last_in_at > DATE_SUB(NOW(3), INTERVAL 7 DAY)) AS open_chats
    FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN role_permissions rp ON rp.role_id = ur.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'crm:manage'
    LEFT JOIN inbox_agent_status st ON st.org_id = $1 AND st.user_id = u.id
    WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL GROUP BY u.id, u.full_name, st.status, st.updated_at ORDER BY u.full_name`, [orgId])).map((a: any) => ({ ...a, open_chats: Number(a.open_chats) })));
}));
inboxRouter.put('/inbox-agents/me', manage, wrap(async (req, res) => {
  const b = parse(z.object({ status: z.enum(['available', 'busy', 'away']) }), req.body); const orgId = orgIdOf(req);
  await exec(`INSERT INTO inbox_agent_status (org_id, user_id, status) VALUES ($1,$2,$3) ON DUPLICATE KEY UPDATE status = VALUES(status)`, [orgId, req.user!.id, b.status]);
  ok(res, { status: b.status });
}));

// ------------------------------------------------------------------ photos and files
const KINDS: { kind: 'image' | 'video' | 'audio' | 'document'; mime: string; ext: string[]; max: number; sniff: (b: Buffer) => boolean }[] = [
  { kind: 'image', mime: 'image/jpeg', ext: ['jpg', 'jpeg'], max: 5, sniff: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { kind: 'image', mime: 'image/png', ext: ['png'], max: 5, sniff: (b) => b.subarray(0, 4).toString('hex') === '89504e47' },
  { kind: 'video', mime: 'video/mp4', ext: ['mp4'], max: 16, sniff: (b) => b.subarray(4, 8).toString() === 'ftyp' },
  { kind: 'audio', mime: 'audio/mpeg', ext: ['mp3'], max: 16, sniff: (b) => b.subarray(0, 3).toString() === 'ID3' || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0) },
  { kind: 'audio', mime: 'audio/ogg', ext: ['ogg', 'opus'], max: 16, sniff: (b) => b.subarray(0, 4).toString() === 'OggS' },
  { kind: 'document', mime: 'application/pdf', ext: ['pdf'], max: 16, sniff: (b) => b.subarray(0, 4).toString() === '%PDF' },
  { kind: 'document', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: ['docx'], max: 16, sniff: (b) => b.subarray(0, 2).toString() === 'PK' },
  { kind: 'document', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: ['xlsx'], max: 16, sniff: (b) => b.subarray(0, 2).toString() === 'PK' },
];
/** Send a photo, video, voice/audio or document in the 24-hour window. The file is checked by its content, uploaded to Meta (never made public) and kept with the chat. */
inboxRouter.post('/inbox/:phone/media', manage, limit('inbox media', 60), express.raw({ type: () => true, limit: '16mb' }), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const phone = phoneOf(req.params.phone); const c = await chat(orgId, phone);
  if (phone.includes(':')) throw badRequest('Files can be sent on WhatsApp chats.');
  if (!c.last_in_at || new Date(c.last_in_at).getTime() < Date.now() - 24 * 3600_000) throw conflict('More than 24 hours since they last wrote. WhatsApp only allows an approved template now.', 'WINDOW_CLOSED');
  if (c.locked_by && c.locked_by !== req.user!.id && c.locked_until && new Date(c.locked_until).getTime() > Date.now() && req.query.force !== '1') throw conflict('A colleague is replying to this chat right now.', 'LOCKED');
  const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0); if (data.length < 8) throw badRequest('Choose a file to send.');
  const name = String(req.query.name ?? 'file').replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) || 'file'; const ext = name.split('.').pop()!.toLowerCase();
  const k = KINDS.find((x) => x.ext.includes(ext) && x.sniff(data));
  if (!k) throw badRequest('Send a JPG or PNG photo, MP4 video, MP3/OGG audio, or a PDF, Word or Excel file.');
  if (data.length > k.max * 1024 * 1024) throw badRequest(`WhatsApp allows ${k.kind === 'image' ? 'photos' : 'files'} up to ${k.max} MB.`);
  const caption = String(req.query.caption ?? '').trim().slice(0, 1000);
  const creds: Creds | null = (await resolveSender(phone, true)) ?? (env.META_WA_TOKEN && env.META_PHONE_NUMBER_ID ? { id: '', orgId, provider: 'meta', phoneNumberId: env.META_PHONE_NUMBER_ID, wabaId: null, token: env.META_WA_TOKEN } : null);
  if (!creds) throw conflict('Sending files needs a WhatsApp Cloud API number (Engage → Numbers).', 'NOT_CONFIGURED');
  const up = await uploadMedia(creds, data, k.mime, name); if (!up.ok) throw conflict(`WhatsApp did not accept the file: ${up.error}`, 'UPLOAD_FAILED');
  const r = await sendRaw(creds, phone, { type: k.kind, [k.kind]: { id: up.id, ...(caption && k.kind !== 'audio' ? { caption } : {}), ...(k.kind === 'document' ? { filename: name } : {}) } });
  const mediaId = newId();
  const { placeBytes } = await import('../files/store.js');
  let at: { data: Buffer | null; storage: string; storage_key: string | null } = { data, storage: 'db', storage_key: null };
  try { at = await placeBytes(orgId, 'wa_media', mediaId, data, k.mime); } catch { /* bucket unreachable: keep the bytes in the database */ }
  await exec(`INSERT INTO wa_media (id, org_id, phone, kind, mime_type, size_bytes, file_name, data, storage, storage_key, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'stored')`, [mediaId, orgId, phone, k.kind, k.mime, data.length, name, at.data, at.storage, at.storage_key]);
  await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body, by_user_id, media_id, connection_id, provider_message_id, status, status_at, error) VALUES ($1,$2,'out',$3,$4,$5,$6,$7,$8,NOW(3),$9)`,
    [orgId, phone, caption || `📎 ${name}`, req.user!.id, mediaId, creds.id || null, r.ok ? r.providerId : null, r.ok ? 'sent' : 'failed', r.ok ? null : `${r.code}: ${r.message}`.slice(0, 300)]);
  publish(orgId, { type: 'message', phone, by: req.user!.id, detail: 'out' });
  if (!r.ok) throw conflict(`WhatsApp did not accept the file (${r.code}).`, 'SEND_FAILED');
  await exec(`UPDATE wa_contacts SET paused_until = GREATEST(COALESCE(paused_until, NOW(3)), DATE_ADD(NOW(3), INTERVAL 24 HOUR)), assigned_to = COALESCE(assigned_to, $3), locked_by = IF(locked_by = $3, NULL, locked_by) WHERE org_id = $1 AND phone = $2`, [orgId, phone, req.user!.id]);
  ok(res, { sent: true, media_id: mediaId, kind: k.kind }, undefined, 201);
}));
