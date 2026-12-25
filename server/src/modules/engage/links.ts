import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { orgIdOf, requireAnyPerm, requirePerm } from '../../middleware/auth.js';

/**
 * Phase 43: click-to-chat. A link opens WhatsApp with the business number and a ready message (wa.me), through our short address so
 * clicks can be counted; the same link as a QR code (counted as "qr") and as a chat button for a website (counted as "widget").
 * These are clicks on our link, counted by us — not WhatsApp message statuses, and not proof that a message was sent.
 */
export const linksRouter = Router();
const read = requirePerm('engage:read'); const manage = requireAnyPerm('engage:manage', 'engage:marketing');
const uuid = z.string().uuid();
const j = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };
const ABC = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const code = () => Array.from(crypto.randomBytes(7), (b) => ABC[b % ABC.length]).join('');
export const waMe = (phone: string, prefill: string | null) => `https://wa.me/${phone}${prefill ? `?text=${encodeURIComponent(prefill)}` : ''}`;
const shortUrl = (c: string) => `${appUrl()}/w/${c}`;
const widgetSchema = z.object({ color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#25D366'), position: z.enum(['right', 'left']).default('right'), greeting: z.string().trim().max(120).nullish() });
const body = z.object({ name: z.string().trim().min(2).max(120), phone: z.string().trim().min(8).max(20), prefill: z.string().trim().max(480).nullish(), widget: widgetSchema.nullish(), active: z.boolean().default(true),
  // Phase 53: count the chats a poster or QR code starts, label those contacts, and (only if the poster says so) record their first message as consent
  track: z.boolean().default(false), opt_in: z.boolean().default(false), label: z.string().trim().max(30).nullish() });
const refTag = () => Array.from(crypto.randomBytes(5), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
/** The ready message, with "(ref XXXXX)" at the end when chats from this link are counted. */
export const prefillOf = (l: { prefill: string | null; ref_tag?: string | null }) => (l.ref_tag ? `${l.prefill || 'Hi!'} (ref ${l.ref_tag})` : l.prefill);
const digits = (p: string) => { const d = p.replace(/\D/g, ''); if (d.length < 10 || d.length > 15) throw badRequest('Enter the WhatsApp number with the country code, e.g. 91 98765 43210.'); return d; };
const shape = (r: any) => ({ ...r, active: !!r.active, opt_in: !!r.opt_in, track: !!r.ref_tag, widget: j(r.widget, null), short_url: shortUrl(r.code), wa_url: waMe(r.phone, prefillOf(r)), widget_snippet: `<script src="${shortUrl(r.code)}/widget.js" async></script>` });

linksRouter.get('/wa-links', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const rows = await query(`SELECT l.*, (SELECT COUNT(*) FROM chat_link_clicks c WHERE c.link_id = l.id) AS clicks,
      (SELECT COUNT(*) FROM chat_link_clicks c WHERE c.link_id = l.id AND c.at >= DATE_SUB(NOW(3), INTERVAL 30 DAY)) AS clicks_30d,
      (SELECT COUNT(*) FROM chat_link_clicks c WHERE c.link_id = l.id AND c.via = 'qr') AS qr, (SELECT COUNT(*) FROM chat_link_clicks c WHERE c.link_id = l.id AND c.via = 'widget') AS widget_clicks,
      (SELECT COUNT(*) FROM chat_link_starts s WHERE s.link_id = l.id) AS chats
      FROM chat_links l WHERE l.org_id = $1 ORDER BY l.created_at DESC`, [orgId]);
  const numbers = await query(`SELECT label, display_phone FROM wa_connections WHERE org_id = $1 AND status <> 'disconnected' AND display_phone IS NOT NULL`, [orgId]);
  ok(res, { links: rows.map((r: any) => ({ ...shape(r), clicks: Number(r.clicks), clicks_30d: Number(r.clicks_30d), qr: Number(r.qr), widget_clicks: Number(r.widget_clicks), chats: Number(r.chats) })), numbers });
}));
linksRouter.post('/wa-links', manage, wrap(async (req, res) => {
  const b = parse(body, req.body); const orgId = orgIdOf(req); const id = newId(); const c = code();
  await exec(`INSERT INTO chat_links (id, org_id, code, name, phone, prefill, widget, active, created_by, ref_tag, opt_in, label) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [id, orgId, c, b.name, digits(b.phone), b.prefill || null, b.widget ? JSON.stringify(b.widget) : null, b.active, req.user!.id, b.track ? refTag() : null, b.opt_in && b.track ? 1 : 0, b.label || null]);
  await audit({ orgId, actor: req.user, action: 'engage.wa_link_created', entityType: 'wa_link', entityId: id, next: { name: b.name }, req });
  ok(res, shape(await queryOne(`SELECT * FROM chat_links WHERE id = $1`, [id])), undefined, 201);
}));
async function own(req: Request) { const l = await queryOne(`SELECT * FROM chat_links WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!l) throw notFound('Link'); return l; }
linksRouter.put('/wa-links/:id', manage, wrap(async (req, res) => {
  const l = await own(req); const b = parse(body, req.body);
  const tag = b.track ? l.ref_tag ?? refTag() : null;   // the same tag stays, so printed posters keep working
  await exec(`UPDATE chat_links SET name = $2, phone = $3, prefill = $4, widget = $5, active = $6, ref_tag = $7, opt_in = $8, label = $9 WHERE id = $1`, [l.id, b.name, digits(b.phone), b.prefill || null, b.widget ? JSON.stringify(b.widget) : null, b.active, tag, b.opt_in && tag ? 1 : 0, b.label || null]);
  ok(res, shape(await queryOne(`SELECT * FROM chat_links WHERE id = $1`, [l.id])));
}));
linksRouter.delete('/wa-links/:id', manage, wrap(async (req, res) => {
  const l = await own(req); await exec(`DELETE FROM chat_links WHERE id = $1`, [l.id]);
  await audit({ orgId: l.org_id, actor: req.user, action: 'engage.wa_link_deleted', entityType: 'wa_link', entityId: l.id, next: { name: l.name }, req });
  ok(res, { deleted: true });
}));
linksRouter.get('/wa-links/:id/stats', read, wrap(async (req, res) => {
  const l = await own(req);
  const days = await query(`SELECT DATE(at) AS day, via, COUNT(*) AS n FROM chat_link_clicks WHERE link_id = $1 AND at >= DATE_SUB(NOW(3), INTERVAL 30 DAY) GROUP BY DATE(at), via ORDER BY day`, [l.id]);
  ok(res, days.map((d: any) => ({ day: String(d.day instanceof Date ? d.day.toISOString() : d.day).slice(0, 10), via: d.via, clicks: Number(d.n) })));
}));
/** The QR code (PNG) opens the short link marked as a QR scan. */
linksRouter.get('/wa-links/:id/qr.png', read, wrap(async (req, res) => {
  const l = await own(req); const size = Math.min(1200, Math.max(200, Number(req.query.size) || 600));
  const png = await QRCode.toBuffer(`${shortUrl(l.code)}?via=qr`, { width: size, margin: 2, errorCorrectionLevel: 'M' });
  res.setHeader('Content-Type', 'image/png'); res.setHeader('Content-Disposition', `inline; filename="whatsapp-${l.code}.png"`); res.send(png);
}));

// ------------------------------------------------------------------ public: /w/:code and /w/:code/widget.js
export async function linkOpen(req: Request, res: Response) {
  const l = await queryOne(`SELECT id, phone, prefill, ref_tag, active FROM chat_links WHERE code = $1`, [String(req.params.code).slice(0, 12)]);
  if (!l || !l.active) return void res.status(404).type('text/plain').send('This WhatsApp link is no longer active.');
  const via = req.query.via === 'qr' ? 'qr' : req.query.via === 'widget' ? 'widget' : 'link';
  if (!/bot|crawl|spider|preview|facebookexternalhit|whatsapp/i.test(req.get('user-agent') ?? '')) await exec(`INSERT INTO chat_link_clicks (link_id, via) VALUES ($1,$2)`, [l.id, via]);
  res.setHeader('Cache-Control', 'no-store'); res.redirect(302, waMe(l.phone, prefillOf(l)));
}
export async function widgetJs(req: Request, res: Response) {
  const l = await queryOne(`SELECT code, widget, active FROM chat_links WHERE code = $1`, [String(req.params.code).slice(0, 12)]);
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8'); res.setHeader('Cache-Control', 'public, max-age=300'); res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (!l || !l.active) return void res.send('/* WhatsApp chat button: this link is not active */');
  const w = widgetSchema.parse(j(l.widget, {}) ?? {});
  const cfg = JSON.stringify({ href: `${shortUrl(l.code)}?via=widget`, color: w.color, side: w.position, greeting: w.greeting ?? null });
  res.send(`(function(){if(window.__rkWa)return;window.__rkWa=1;var c=${cfg};var d=document,b=d.createElement('a');b.href=c.href;b.target='_blank';b.rel='noopener';b.setAttribute('aria-label','Chat on WhatsApp');
b.style.cssText='position:fixed;bottom:20px;'+c.side+':20px;z-index:2147483000;width:56px;height:56px;border-radius:50%;background:'+c.color+';box-shadow:0 4px 14px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center';
b.innerHTML='<svg width="30" height="30" viewBox="0 0 32 32" fill="#fff" aria-hidden="true"><path d="M16 3a13 13 0 0 0-11.2 19.6L3 29l6.6-1.7A13 13 0 1 0 16 3zm0 23.6c-2 0-4-.6-5.7-1.6l-.4-.2-3.9 1 1-3.8-.3-.4A10.6 10.6 0 1 1 16 26.6zm5.8-7.9c-.3-.2-1.9-.9-2.2-1s-.5-.2-.7.2-.8 1-1 1.2-.4.2-.7 0a8.7 8.7 0 0 1-4.3-3.8c-.3-.6.3-.5 1-1.7.1-.2 0-.4 0-.6l-1-2.4c-.3-.6-.5-.5-.7-.5h-.6a1.2 1.2 0 0 0-.9.4 3.6 3.6 0 0 0-1.1 2.7 6.3 6.3 0 0 0 1.3 3.3 14.4 14.4 0 0 0 5.5 4.9c2 .9 2.8 1 3.9.8a3.3 3.3 0 0 0 2.1-1.5 2.7 2.7 0 0 0 .2-1.5c-.1-.2-.3-.3-.6-.5z"/></svg>';
if(c.greeting){var g=d.createElement('div');g.textContent=c.greeting;g.style.cssText='position:fixed;bottom:86px;'+c.side+':20px;z-index:2147483000;max-width:240px;background:#fff;color:#111;font:14px/1.4 system-ui,sans-serif;padding:10px 12px;border-radius:12px;box-shadow:0 4px 14px rgba(0,0,0,.18);cursor:pointer';g.onclick=function(){window.open(c.href,'_blank','noopener');};d.body.appendChild(g);setTimeout(function(){g.remove();},15000);}
(d.body?d.body.appendChild(b):d.addEventListener('DOMContentLoaded',function(){d.body.appendChild(b);}));})();`);
}

/**
 * Phase 53: someone messaged us with a link's "(ref XXXXX)": count the chat once per number, put the link's label on the contact and,
 * only when the link is marked as asking for consent (the poster says people will get updates on WhatsApp), record their first
 * message as an opt-in. A number that replied STOP is not opted back in this way: they must send START.
 */
export async function noteLinkStart(orgId: string, phone: string, text: string) {
  const tag = /\(ref ([A-Za-z0-9]{4,8})\)/.exec(text)?.[1]?.toUpperCase(); if (!tag) return false;
  const l = await queryOne(`SELECT id, name, opt_in, label FROM chat_links WHERE org_id = $1 AND ref_tag = $2`, [orgId, tag]); if (!l) return false;
  const r: any = await exec(`INSERT IGNORE INTO chat_link_starts (link_id, org_id, phone) VALUES ($1,$2,$3)`, [l.id, orgId, phone]);
  if (!Number(r?.affectedRows)) return false;
  if (l.label) {
    const c = await queryOne(`SELECT labels FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
    const labels = j<string[]>(c?.labels, []);
    if (!labels.includes(l.label) && labels.length < 8) await exec(`UPDATE wa_contacts SET labels = $3 WHERE org_id = $1 AND phone = $2`, [orgId, phone, JSON.stringify([...labels, l.label])]);
  }
  const c = await queryOne(`SELECT opted_in_at FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  const stopped = await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone]);
  if (l.opt_in && !c?.opted_in_at && !stopped) await (await import('./overview.js')).recordConsent(orgId, phone, 'opt_in', 'qr', `QR / chat link: ${l.name}`.slice(0, 200), 'Messaged us from the QR code or chat link', null);
  return true;
}
