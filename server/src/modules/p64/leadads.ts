import { env } from '../../config/env.js';
import { Router } from 'express';
import { z } from 'zod';
import { exec, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { logger } from '../../lib/logger.js';
import { normalizeMobile } from '../../lib/phone.js';
import { p64Settings, templateOf, waSend } from './shared.js';

/**
 * Phase 64 (3): Meta Lead Ads. Meta posts a "leadgen" change to the existing signed /api/webhooks/meta endpoint; we fetch the
 * answers from the Graph API with the Page token (META_PAGE_TOKEN), then create the lead through the same path as a website
 * enquiry (no duplicate parents or children, counsellor assigned, team alerted). Each lead id is handled once.
 * The welcome message is the organization's chosen APPROVED WhatsApp template: a new lead has not messaged us, so a free-form
 * message is not allowed. With no template chosen, nothing is sent and the counsellor calls instead.
 */
type Change = { leadgen_id: string; page_id: string | null; form_id: string | null; ad_id: string | null; adgroup_id: string | null };
export function parseLeadgen(body: any): Change[] {
  if (body?.object !== 'page' || !Array.isArray(body.entry)) return [];
  const out: Change[] = [];
  for (const e of body.entry) for (const c of e?.changes ?? []) {
    if (c?.field !== 'leadgen' || !c.value?.leadgen_id) continue;
    const v = c.value; const id = String(v.leadgen_id);
    if (!/^\d{5,40}$/.test(id)) continue;
    out.push({ leadgen_id: id, page_id: v.page_id ? String(v.page_id) : e.id ? String(e.id) : null, form_id: v.form_id ? String(v.form_id) : null, ad_id: v.ad_id ? String(v.ad_id) : null, adgroup_id: v.adgroup_id ? String(v.adgroup_id) : null });
  }
  return out;
}

async function orgFor(pageId: string | null) {
  if (pageId) { const o = await queryOne(`SELECT o.id, o.name, o.brand_app_name FROM organizations o JOIN org_p64_settings s ON s.org_id = o.id AND s.lead_ads_on = 1 AND s.lead_ads_page_id = $1 WHERE o.deleted_at IS NULL LIMIT 1`, [pageId]); if (o) return o; }
  if (env.META_PAGE_ORG) return queryOne(`SELECT o.id, o.name, o.brand_app_name FROM organizations o JOIN org_p64_settings s ON s.org_id = o.id AND s.lead_ads_on = 1 WHERE o.slug = $1 AND o.deleted_at IS NULL`, [env.META_PAGE_ORG]);
  return queryOne(`SELECT o.id, o.name, o.brand_app_name FROM organizations o JOIN org_p64_settings s ON s.org_id = o.id AND s.lead_ads_on = 1 AND s.lead_ads_page_id IS NULL WHERE o.deleted_at IS NULL ORDER BY o.created_at LIMIT 1`);
}

/** Map the form's answers (standard and custom questions) to an enquiry. */
export function mapFields(fields: Array<{ name: string; values?: string[] }>) {
  const get = (...re: RegExp[]) => { for (const r of re) { const f = fields.find((x) => r.test(String(x.name).toLowerCase())); const v = f?.values?.[0]; if (v != null && String(v).trim()) return String(v).trim(); } return null; };
  const parent = get(/^full_name$/, /parent/, /^name$/, /first_name/);
  const child = get(/child|kid|student|son|daughter/);
  const gradeRaw = get(/grade|class|standard/);
  const g = gradeRaw ? Number(String(gradeRaw).match(/\d{1,2}/)?.[0]) : NaN;
  return {
    parent_name: parent, child_name: child, mobile: get(/phone/, /mobile/, /whatsapp/), email: get(/^email$/, /mail/),
    grade: Number.isInteger(g) && g >= 1 && g <= 12 ? g : null, interest: get(/course|interest|program/), city: get(/city/),
  };
}

/** Handles the leadgen changes in a Page webhook body. Returns a short result (for the webhook reply and tests). */
export async function handleLeadgen(body: any) {
  const changes = parseLeadgen(body); if (!changes.length) return null;
  const out = { received: changes.length, created: 0, duplicate: 0, failed: 0, skipped: 0 };
  for (const c of changes) {
    const o = await orgFor(c.page_id); if (!o) { out.skipped++; continue; }
    const ins: any = await exec(`INSERT IGNORE INTO lead_ad_events (leadgen_id, org_id, page_id, form_id, ad_id) VALUES ($1,$2,$3,$4,$5)`, [c.leadgen_id, o.id, c.page_id, c.form_id, c.ad_id]);
    if (!ins?.affectedRows) { out.duplicate++; continue; }
    const fail = async (why: string, status = 'failed') => { await exec(`UPDATE lead_ad_events SET status = $2, error = $3 WHERE leadgen_id = $1`, [c.leadgen_id, status, why.slice(0, 300)]); status === 'failed' ? out.failed++ : out.skipped++; };
    try {
      if (!env.META_PAGE_TOKEN) { await fail('META_PAGE_TOKEN is not set on the server, so the answers cannot be fetched.'); continue; }
      const r = await fetch(`${env.META_API_BASE}/${env.META_API_VERSION}/${c.leadgen_id}?fields=field_data,created_time,ad_id,form_id,campaign_name,ad_name`, { headers: { Authorization: `Bearer ${env.META_PAGE_TOKEN}` }, signal: AbortSignal.timeout(15_000) });
      const j: any = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(j?.field_data)) { await fail(`Meta answered ${r.status}${j?.error?.message ? `: ${j.error.message}` : ''}`); continue; }
      const f = mapFields(j.field_data);
      const mobile = normalizeMobile(f.mobile);
      if (!mobile) { await fail('The lead has no valid Indian mobile number.', 'skipped'); continue; }
      const parentName = (f.parent_name || 'Parent').slice(0, 80);
      const childName = (f.child_name || `Child of ${parentName}`).slice(0, 80);
      const { publicEnquiry } = await import('../demo/funnel.js');
      const learnerId = await publicEnquiry(o as any, {
        child_name: childName.length >= 2 ? childName : 'Child', parent_name: parentName.length >= 2 ? parentName : 'Parent', mobile, email: f.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email) ? f.email.toLowerCase().slice(0, 160) : null,
        grade: f.grade, interest: f.interest ? f.interest.slice(0, 60) : null, message: f.city ? `City: ${f.city}`.slice(0, 500) : null,
        source: 'Meta Lead Ads', campaign: j.campaign_name ? String(j.campaign_name).replace(/[^\w .:/@-]/g, '').slice(0, 80) || null : null, school: null,
        ad: { ad_id: c.ad_id ?? (j.ad_id ? String(j.ad_id) : undefined) },
      } as any).catch(async (e: any) => { await fail(String(e?.message ?? 'Could not create the lead')); return null; });
      if (!learnerId) continue;
      await exec(`UPDATE lead_ad_events SET status = 'created', learner_id = $2 WHERE leadgen_id = $1`, [c.leadgen_id, learnerId]);
      out.created++;
      const s = await p64Settings(o.id); const tpl = await templateOf(o.id, s.lead_ads_template_id);
      if (tpl) {
        const how = await waSend(o.id, mobile, '', tpl, [parentName.split(/\s+/)[0]!], parentName);
        if (how === 'template') {
          const { logCrmActivity } = await import('../crm/service.js');
          await logCrmActivity(undefined as any, { orgId: o.id, learnerId, type: 'whatsapp_sent', description: `Welcome sent on WhatsApp (template "${tpl.name}") after the Meta Lead Ads form.` });
        }
      }
    } catch (e: any) { logger.warn({ err: e?.message }, 'lead ads lead failed'); await fail(String(e?.message ?? 'Failed')); }
  }
  return out;
}

// ------------------------------------------------------------------ settings and the recent leads (staff)
export const leadAdsRouter = Router();   // /api/lead-ads
leadAdsRouter.use(requireOrg);
leadAdsRouter.get('/', requirePerm('crm:read'), wrap(async (req, res) => {
  const orgId = orgIdOf(req); const s = await p64Settings(orgId);
  const recent = await query(`SELECT e.leadgen_id, e.status, e.error, e.form_id, e.created_at, e.learner_id, l.full_name AS learner FROM lead_ad_events e LEFT JOIN learners l ON l.id = e.learner_id WHERE e.org_id = $1 ORDER BY e.created_at DESC LIMIT 50`, [orgId]);
  ok(res, { lead_ads_on: !!s.lead_ads_on, page_id: s.lead_ads_page_id ?? '', template_id: s.lead_ads_template_id ?? null, page_token_set: !!env.META_PAGE_TOKEN, app_secret_set: !!env.META_APP_SECRET, recent });
}));
leadAdsRouter.put('/', requirePerm('org:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ lead_ads_on: z.boolean(), page_id: z.string().trim().regex(/^\d{5,40}$/, 'The Page id is a number (Facebook Page → About → Page transparency).').nullish().or(z.literal('').transform(() => null)), template_id: uuid.nullish() }), req.body);
  const orgId = orgIdOf(req);
  if (b.template_id && !(await templateOf(orgId, b.template_id))) throw badRequest('Choose an active WhatsApp template.');
  if (b.page_id) { const taken = await queryOne(`SELECT org_id FROM org_p64_settings WHERE lead_ads_page_id = $1 AND org_id <> $2`, [b.page_id, orgId]); if (taken) throw badRequest('That Page is already connected to another organization.'); }
  await p64Settings(orgId);
  await exec(`UPDATE org_p64_settings SET lead_ads_on = $2, lead_ads_page_id = $3, lead_ads_template_id = $4 WHERE org_id = $1`, [orgId, b.lead_ads_on ? 1 : 0, b.page_id ?? null, b.template_id ?? null]);
  await audit({ orgId, actor: req.user, action: 'lead_ads.settings_updated', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));
