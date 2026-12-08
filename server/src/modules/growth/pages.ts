import { whatsappNumber } from '../../lib/waNumber.js';
import { Router } from 'express';
import { z } from 'zod';
import { exec, newId, query, queryOne } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { audit } from '../../lib/audit.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';

/**
 * Phase 34: landing pages. A page is a list of blocks (no HTML is ever stored or rendered: only plain text and https links).
 * Published pages live at /l/<school>/<page>. Their buttons go to the booking page tagged utm_source=landing&utm_campaign=<page>,
 * and their enquiry form is tagged the same way, so every family is counted against the page that brought them.
 */
const https = z.string().trim().max(500).url().refine((u) => /^https:\/\//i.test(u), 'Use an https:// link.');
const opt = (n: number) => z.string().trim().max(n).nullish().transform((v) => v || null);
const CTAS = ['book', 'enquire', 'whatsapp', 'camps'] as const;
const bid = z.string().regex(/^[a-z0-9]{4,12}$/);
export const blockSchema = z.discriminatedUnion('type', [
  z.object({ id: bid, type: z.literal('hero'), headline: z.string().trim().min(1, 'Write a headline.').max(120), sub: opt(300), image_url: https.nullish(), cta_label: z.string().trim().min(1).max(30).default('Book a free workshop'), cta: z.enum(CTAS).default('book') }),
  z.object({ id: bid, type: z.literal('text'), heading: opt(120), body: z.string().trim().min(1, 'Write some text.').max(3000) }),
  z.object({ id: bid, type: z.literal('features'), heading: opt(120), items: z.array(z.object({ icon: z.string().trim().max(8).default('⭐'), title: z.string().trim().min(1).max(60), text: z.string().trim().max(200).default('') })).min(1).max(6) }),
  z.object({ id: bid, type: z.literal('image'), url: https, caption: opt(200) }),
  z.object({ id: bid, type: z.literal('video'), url: z.string().trim().max(300).refine((u) => !!youtubeId(u), 'Paste a YouTube link.') }),
  z.object({ id: bid, type: z.literal('testimonials'), heading: opt(120), items: z.array(z.object({ quote: z.string().trim().min(1).max(400), name: z.string().trim().min(1).max(60) })).min(1).max(6) }),
  z.object({ id: bid, type: z.literal('faq'), heading: opt(120), items: z.array(z.object({ q: z.string().trim().min(1).max(150), a: z.string().trim().min(1).max(600) })).min(1).max(10) }),
  z.object({ id: bid, type: z.literal('sessions'), heading: opt(120), kind: z.enum(['all', 'demo', 'camp']).default('all') }),
  z.object({ id: bid, type: z.literal('enquiry'), heading: opt(120), button: z.string().trim().min(1).max(30).default('Call me back') }),
  z.object({ id: bid, type: z.literal('cta'), heading: z.string().trim().min(1).max(120), label: z.string().trim().min(1).max(30), cta: z.enum(CTAS).default('book') }),
]);
export type Block = z.infer<typeof blockSchema>;
export function youtubeId(u: string) { const m = /^https:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/i.exec(u.trim()); return m ? m[1]! : null; }
const slugRe = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
const pageSchema = z.object({
  title: z.string().trim().min(2).max(120), slug: z.string().trim().toLowerCase().regex(slugRe, 'Use lower-case letters, digits and dashes (e.g. summer-camp).'),
  description: opt(300), image_url: https.nullish().transform((v) => v || null), accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullish().transform((v) => v || null),
  blocks: z.array(blockSchema).min(1, 'Add at least one block.').max(30),
});
const blocksOf = (v: unknown): Block[] => (typeof v === 'string' ? JSON.parse(v || '[]') : (v as Block[]) ?? []);
const rid = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');

/** Ready-made starting points. */
export const STARTERS: Record<string, { title: string; slug: string; description: string; blocks: Omit<Block, 'id'>[] }> = {
  workshop: { title: 'Free robot workshop for kids', slug: 'robot-workshop', description: 'A hands-on robotics workshop for children in grades 1–10. Book a seat in a minute.', blocks: [
    { type: 'hero', headline: 'Your child builds a real robot in 90 minutes', sub: 'A hands-on robotics workshop for grades 1–10. Small groups, friendly trainers, and a robot to show off at home.', image_url: null, cta_label: 'Book a seat', cta: 'book' },
    { type: 'features', heading: 'What happens in the workshop', items: [{ icon: '🔧', title: 'Build', text: 'Assemble motors, sensors and wheels.' }, { icon: '💻', title: 'Code', text: 'Make it move with simple block coding.' }, { icon: '🏆', title: 'Take home a certificate', text: 'And a photo of their robot to share.' }] },
    { type: 'sessions', heading: 'Upcoming workshops', kind: 'demo' },
    { type: 'testimonials', heading: 'What parents say', items: [{ quote: 'My son has not stopped talking about his robot!', name: 'A happy parent' }] },
    { type: 'faq', heading: 'Questions', items: [{ q: 'Does my child need any experience?', a: 'No. We start from the basics.' }, { q: 'What should we bring?', a: 'Just your curiosity. We provide all the kits.' }] },
    { type: 'enquiry', heading: 'Have a question? We will call you.', button: 'Call me back' },
  ] as any },
  camp: { title: 'Holiday robotics camp', slug: 'holiday-camp', description: 'A multi-day robotics and coding camp for the holidays. Limited seats.', blocks: [
    { type: 'hero', headline: 'Holiday robotics camp', sub: 'Days of building, coding and fun. Sibling discount available.', image_url: null, cta_label: 'See camp dates', cta: 'camps' },
    { type: 'text', heading: 'Why parents love it', body: 'Children learn to build and code robots in small groups, make friends, and show what they built on the last day.' },
    { type: 'sessions', heading: 'Camp dates', kind: 'camp' },
    { type: 'faq', heading: 'Questions', items: [{ q: 'What are the timings?', a: 'The same time each day. See the dates above.' }] },
    { type: 'cta', heading: 'Seats are limited', label: 'Book now', cta: 'camps' },
  ] as any },
  blank: { title: 'New page', slug: 'new-page', description: '', blocks: [{ type: 'hero', headline: 'Your headline', sub: null, image_url: null, cta_label: 'Book a free workshop', cta: 'book' }] as any },
};

// ------------------------------------------------------------------ staff API (mounted at /api/growth)
export const staffPages = Router();
staffPages.use(requireOrg, requirePerm('crm:read'));
const manage = requirePerm('crm:manage');
const own = async (req: any) => { const p = await queryOne(`SELECT * FROM landing_pages WHERE id = $1 AND org_id = $2`, [parse(uuid, req.params.id), orgIdOf(req)]); if (!p) throw notFound('Page'); return { ...p, blocks: blocksOf(p.blocks) }; };
const tag = (slug: string) => `landing · ${slug}`;
/** Families each page brought: enquiries (and bookings) tagged with the page, and how many of them joined. */
async function pageStats(orgId: string, slugs: string[]) {
  const out = new Map<string, { families: number; bookings: number; enrolled: number }>();
  if (!slugs.length) return out;
  const rows = await query(`SELECT x.slug, COUNT(DISTINCT x.learner_id) AS families, COUNT(DISTINCT IF(x.booked, x.learner_id, NULL)) AS bookings, COUNT(DISTINCT IF(cl.lead_status = 'converted', x.learner_id, NULL)) AS enrolled
      FROM (SELECT b.campaign AS slug, b.learner_id, TRUE AS booked FROM demo_bookings b WHERE b.org_id = $1 AND b.source = 'landing' AND b.campaign IS NOT NULL
            UNION ALL SELECT TRIM(SUBSTRING_INDEX(cl2.lead_source, '·', -1)) AS slug, cl2.learner_id, FALSE AS booked FROM crm_leads cl2 WHERE cl2.org_id = $1 AND cl2.lead_source LIKE 'Enquiry: landing · %') x
      LEFT JOIN crm_leads cl ON cl.learner_id = x.learner_id GROUP BY x.slug`, [orgId]);
  for (const r of rows) out.set(String(r.slug), { families: Number(r.families), bookings: Number(r.bookings), enrolled: Number(r.enrolled) });
  return out;
}
staffPages.get('/pages', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const org = await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [orgId]);
  const rows = await query(`SELECT id, slug, title, status, views, published_at, updated_at FROM landing_pages WHERE org_id = $1 ORDER BY updated_at DESC`, [orgId]);
  const st = await pageStats(orgId, rows.map((r: any) => r.slug));
  ok(res, { org_slug: org?.slug, starters: Object.entries(STARTERS).map(([k, s]) => ({ key: k, title: s.title })), pages: rows.map((r: any) => ({ ...r, url: `${appUrl()}/l/${org?.slug}/${r.slug}`, ...(st.get(r.slug) ?? { families: 0, bookings: 0, enrolled: 0 }) })) });
}));
staffPages.get('/pages/:id', wrap(async (req, res) => {
  const p = await own(req); const org = await queryOne(`SELECT slug FROM organizations WHERE id = $1`, [p.org_id]);
  const days = await query(`SELECT day, views FROM landing_page_days WHERE page_id = $1 AND day > DATE_SUB(CURDATE(), INTERVAL 30 DAY) ORDER BY day`, [p.id]);
  ok(res, { ...p, url: `${appUrl()}/l/${org?.slug}/${p.slug}`, days, stats: (await pageStats(p.org_id, [p.slug])).get(p.slug) ?? { families: 0, bookings: 0, enrolled: 0 } });
}));
const dupSlug = (e: any, slug: string) => { if (e?.errno === 1062) throw conflict(`A page called "${slug}" already exists. Choose another link name.`, 'DUPLICATE'); throw e; };
staffPages.post('/pages', manage, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const b = parse(z.object({ starter: z.enum(['workshop', 'camp', 'blank']).default('workshop') }).merge(pageSchema.partial()), req.body);
  const s = STARTERS[b.starter]!; const id = newId();
  let slug = b.slug ?? s.slug; for (let i = 2; await queryOne(`SELECT 1 AS x FROM landing_pages WHERE org_id = $1 AND slug = $2`, [orgId, slug]); i++) slug = `${b.slug ?? s.slug}-${i}`;
  const blocks = b.blocks ?? s.blocks.map((x) => ({ ...x, id: rid() }));
  await exec(`INSERT INTO landing_pages (id, org_id, slug, title, description, image_url, accent, blocks, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, orgId, slug, b.title ?? s.title, b.description ?? s.description ?? null, b.image_url ?? null, b.accent ?? null, JSON.stringify(blocks), req.user!.id]).catch((e) => dupSlug(e, slug));
  await audit({ orgId, actor: req.user, action: 'landing.created', entityType: 'landing_page', entityId: id, next: { slug }, req });
  ok(res, { id, slug }, undefined, 201);
}));
staffPages.put('/pages/:id', manage, wrap(async (req, res) => {
  const p = await own(req); const b = parse(pageSchema, req.body);
  if (new Set(b.blocks.map((x) => x.id)).size !== b.blocks.length) throw badRequest('Two blocks have the same id.');
  await exec(`UPDATE landing_pages SET title = $2, slug = $3, description = $4, image_url = $5, accent = $6, blocks = $7 WHERE id = $1`, [p.id, b.title, b.slug, b.description, b.image_url, b.accent, JSON.stringify(b.blocks)]).catch((e) => dupSlug(e, b.slug));
  await audit({ orgId: p.org_id, actor: req.user, action: 'landing.updated', entityType: 'landing_page', entityId: p.id, next: { slug: b.slug, blocks: b.blocks.length }, req });
  ok(res, { saved: true });
}));
staffPages.put('/pages/:id/status', manage, wrap(async (req, res) => {
  const p = await own(req); const st = parse(z.object({ status: z.enum(['draft', 'published']) }), req.body).status;
  if (st === 'published' && !(await queryOne(`SELECT demo_booking_enabled FROM organizations WHERE id = $1`, [p.org_id]))?.demo_booking_enabled) throw conflict('Switch on the booking page (Demo classes → Settings) first: the page\'s buttons and form use it.', 'BOOKING_OFF');
  await exec(`UPDATE landing_pages SET status = $2, published_at = IF($2 = 'published', COALESCE(published_at, NOW(3)), published_at) WHERE id = $1`, [p.id, st]);
  await audit({ orgId: p.org_id, actor: req.user, action: `landing.${st}`, entityType: 'landing_page', entityId: p.id, req });
  ok(res, { status: st });
}));
staffPages.post('/pages/:id/duplicate', manage, wrap(async (req, res) => {
  const p = await own(req); const id = newId(); let slug = `${p.slug}-copy`.slice(0, 60);
  for (let i = 2; await queryOne(`SELECT 1 AS x FROM landing_pages WHERE org_id = $1 AND slug = $2`, [p.org_id, slug]); i++) slug = `${p.slug}-copy-${i}`.slice(0, 60);
  await exec(`INSERT INTO landing_pages (id, org_id, slug, title, description, image_url, accent, blocks, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, p.org_id, slug, `${p.title} (copy)`.slice(0, 120), p.description, p.image_url, p.accent, JSON.stringify(p.blocks), req.user!.id]);
  ok(res, { id, slug }, undefined, 201);
}));
staffPages.delete('/pages/:id', manage, wrap(async (req, res) => {
  const p = await own(req);
  await exec(`DELETE FROM landing_page_days WHERE page_id = $1`, [p.id]); await exec(`DELETE FROM landing_pages WHERE id = $1`, [p.id]);
  await audit({ orgId: p.org_id, actor: req.user, action: 'landing.deleted', entityType: 'landing_page', entityId: p.id, previous: { slug: p.slug }, req });
  ok(res, { deleted: true });
}));

// ------------------------------------------------------------------ public page (mounted at /api/public)
export const publicPages = Router();
async function loadPublic(orgSlug: string, pageSlug: string) {
  if (!slugRe.test(orgSlug) || !slugRe.test(pageSlug)) return null;
  const p = await queryOne(`SELECT p.*, o.name AS org_name, o.brand_app_name, o.brand_color, o.brand_logo_file_id, o.support_phone, o.timezone, o.id AS oid FROM landing_pages p JOIN organizations o ON o.id = p.org_id
     WHERE o.slug = $1 AND p.slug = $2 AND p.status = 'published' AND o.status = 'active' AND o.deleted_at IS NULL AND o.demo_booking_enabled = TRUE`, [orgSlug, pageSlug]);
  return p ? { ...p, blocks: blocksOf(p.blocks) } : null;
}
publicPages.get('/landing/:org/:page', limit('landing page', 120), wrap(async (req, res) => {
  const orgSlug = String(req.params.org); const p = await loadPublic(orgSlug, String(req.params.page)); if (!p) throw notFound('Page');
  if (req.query.preview !== '1') {
    await exec(`UPDATE landing_pages SET views = views + 1 WHERE id = $1`, [p.id]);
    await exec(`INSERT INTO landing_page_days (page_id, day, views) VALUES ($1, CURDATE(), 1) ON DUPLICATE KEY UPDATE views = views + 1`, [p.id]);
  }
  const kinds = new Set(p.blocks.filter((b: any) => b.type === 'sessions').map((b: any) => b.kind as string));
  const wantsCamps = p.blocks.some((b: any) => b.cta === 'camps');
  const sessions = kinds.size || wantsCamps ? await query(`SELECT s.id, s.title, s.starts_at, s.ends_at, s.kind, s.camp_days, s.price_paise, s.location, s.meeting_url IS NOT NULL AS online, s.grade_min, s.grade_max,
      s.capacity - (SELECT COUNT(*) FROM demo_bookings x WHERE x.slot_id = s.id AND x.status IN ('pending_payment','booked','attended')) AS seats_left
      FROM demo_slots s WHERE s.org_id = $1 AND s.status = 'open' AND s.starts_at > DATE_ADD(NOW(3), INTERVAL 1 HOUR) AND s.starts_at < DATE_ADD(NOW(3), INTERVAL 60 DAY) ORDER BY s.starts_at LIMIT 30`, [p.oid]) : [];
  const q = `utm_source=landing&utm_campaign=${encodeURIComponent(p.slug)}`;
  const phone = String((await whatsappNumber(p.oid, p.support_phone)) ?? '').replace(/\D/g, '');
  ok(res, {
    title: p.title, description: p.description, image_url: p.image_url, accent: p.accent || p.brand_color || '#6c5ce7', slug: p.slug, blocks: p.blocks,
    org: { name: p.brand_app_name || p.org_name, slug: orgSlug, logo_url: p.brand_logo_file_id ? `/api/public/orgs/${orgSlug}/logo` : null, timezone: p.timezone || 'Asia/Kolkata' },
    links: { book: `/book-demo/${orgSlug}?${q}`, whatsapp: phone.length >= 10 ? `https://wa.me/${phone.length === 10 ? `91${phone}` : phone}?text=${encodeURIComponent(`Hi! I saw "${p.title}" and want to know more.`)}` : null },
    enquiry: { endpoint: `/api/public/demo/${orgSlug}/enquire`, source: 'landing', campaign: p.slug },
    sessions: sessions.map((s: any) => ({ id: s.id, title: s.title, starts_at: s.starts_at, kind: s.kind, camp_days: s.camp_days, price: Number(s.price_paise) / 100, location: s.location, online: !!s.online, grade_min: s.grade_min, grade_max: s.grade_max, seats_left: Math.max(0, Number(s.seats_left)), book: `/book-demo/${orgSlug}?${q}&slot=${s.id}` })),
  });
}));

/** Open Graph tags for a shared page link, so WhatsApp and social apps show its title, text and image. */
export async function landingHtml(indexHtml: string, orgSlug: string, pageSlug: string) {
  const p = await loadPublic(orgSlug, pageSlug).catch(() => null);
  if (!p) return indexHtml;
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]!);
  const hero: any = p.blocks.find((b: any) => b.type === 'hero');
  const img = p.image_url || hero?.image_url || `${appUrl()}/brand/kiko-600.webp`;
  const tags = `<meta property="og:title" content="${esc(p.title)}"><meta property="og:description" content="${esc(p.description || hero?.sub || p.brand_app_name || p.org_name)}"><meta property="og:image" content="${esc(img)}"><meta property="og:url" content="${esc(`${appUrl()}/l/${orgSlug}/${p.slug}`)}"><meta name="twitter:card" content="summary_large_image">`;
  return indexHtml.replace(/<title>[^<]*<\/title>/, `<title>${esc(p.title)}</title>`).replace('</head>', `${tags}</head>`);
}

// ------------------------------------------------------------------ campaign attribution (mounted at /api/growth)
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** The campaign a family came from: the first booking's utm_campaign, else the part after "·" in the enquiry source. */
const campaignSql = `COALESCE(
  (SELECT b.campaign FROM demo_bookings b WHERE b.learner_id = cl.learner_id AND b.campaign IS NOT NULL ORDER BY b.created_at LIMIT 1),
  IF(cl.lead_source LIKE 'Enquiry: % · %', NULLIF(TRIM(SUBSTRING_INDEX(cl.lead_source, '·', -1)), ''), NULL), '')`;
staffPages.get('/attribution', wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const to = parse(day.default(new Date().toISOString().slice(0, 10)), req.query.to); const from = parse(day.default(new Date(Date.now() - 89 * 86_400_000).toISOString().slice(0, 10)), req.query.from);
  if (from > to) throw badRequest('"From" must be before "to".');
  const { channelSql } = await import('../demo/ads.js');
  const rows = await query(`SELECT x.channel, x.campaign, COUNT(*) AS leads, SUM(x.booked) AS booked, SUM(x.attended) AS attended, SUM(x.enrolled) AS enrolled, COALESCE(SUM(x.collected), 0) AS collected, AVG(x.days_to_join) AS days_to_join
    FROM (SELECT LEFT(${channelSql}, 40) AS channel, LEFT(${campaignSql}, 80) AS campaign,
        EXISTS (SELECT 1 FROM demo_bookings b WHERE b.learner_id = cl.learner_id AND b.status IN ('booked','attended','no_show')) AS booked,
        EXISTS (SELECT 1 FROM demo_bookings b WHERE b.learner_id = cl.learner_id AND b.status = 'attended') AS attended,
        cl.lead_status = 'converted' AS enrolled,
        IF(cl.converted_at IS NOT NULL, DATEDIFF(cl.converted_at, cl.created_at), NULL) AS days_to_join,
        (SELECT SUM(p.amount) FROM payments p WHERE p.learner_id = cl.learner_id AND p.status = 'captured' AND p.voided_at IS NULL AND p.created_at >= cl.created_at) AS collected
      FROM crm_leads cl WHERE cl.org_id = $1 AND cl.created_at >= $2 AND cl.created_at < DATE_ADD($3, INTERVAL 1 DAY)) x
    GROUP BY x.channel, x.campaign`, [orgId, from, to]);
  const spend = await query(`SELECT channel, campaign, SUM(amount_paise) AS paise FROM ad_campaign_spend WHERE org_id = $1 AND month >= LEFT($2, 7) AND month <= LEFT($3, 7) GROUP BY channel, campaign`, [orgId, from, to]);
  const key = (c: string, k: string) => `${c}\u0000${k}`;
  const by = new Map<string, any>();
  for (const r of rows) by.set(key(r.channel, r.campaign), { channel: r.channel, campaign: r.campaign || null, leads: Number(r.leads), booked: Number(r.booked), attended: Number(r.attended), enrolled: Number(r.enrolled), collected: Number(r.collected), days_to_join: r.days_to_join === null ? null : Math.round(Number(r.days_to_join)), spend: 0 });
  for (const s of spend) { const k = key(s.channel, s.campaign); const x = by.get(k) ?? { channel: s.channel, campaign: s.campaign, leads: 0, booked: 0, attended: 0, enrolled: 0, collected: 0, days_to_join: null, spend: 0 }; x.spend = Number(s.paise) / 100; by.set(k, x); }
  const list = [...by.values()].map((x) => ({ ...x, cost_per_lead: x.spend && x.leads ? Math.round(x.spend / x.leads) : null, cost_per_enrolment: x.spend && x.enrolled ? Math.round(x.spend / x.enrolled) : null, return_per_rupee: x.spend ? Math.round((x.collected / x.spend) * 100) / 100 : null }))
    .sort((a, b) => b.collected - a.collected || b.leads - a.leads);
  const t = list.reduce((a, x) => ({ leads: a.leads + x.leads, booked: a.booked + x.booked, enrolled: a.enrolled + x.enrolled, collected: a.collected + x.collected, spend: a.spend + x.spend }), { leads: 0, booked: 0, enrolled: 0, collected: 0, spend: 0 });
  ok(res, { from, to, rows: list, totals: { ...t, return_per_rupee: t.spend ? Math.round((t.collected / t.spend) * 100) / 100 : null } });
}));
staffPages.put('/campaign-spend', manage, wrap(async (req, res) => {
  const b = parse(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.'), channel: z.string().trim().toLowerCase().min(2).max(40).regex(/^[\w .:/@-]+$/), campaign: z.string().trim().min(1).max(80).regex(/^[\w .:/@-]+$/), amount: z.number().min(0).max(100_000_000) }), req.body);
  const orgId = orgIdOf(req);
  await exec(`INSERT INTO ad_campaign_spend (org_id, month, channel, campaign, amount_paise) VALUES ($1,$2,$3,$4,$5) ON DUPLICATE KEY UPDATE amount_paise = VALUES(amount_paise)`, [orgId, b.month, b.channel, b.campaign, Math.round(b.amount * 100)]);
  await audit({ orgId, actor: req.user, action: 'growth.campaign_spend_set', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));
