import { queryOne } from '../../db/pool.js';
import { familyLang, type Lang } from '../../lib/familyLang.js';
import { logger } from '../../lib/logger.js';

/**
 * Phase 48: one message to a child's family, the same way the class log's "what you missed" works (Phase 46):
 * WhatsApp only inside the 24-hour window the family opened by writing to us (no template is needed there, and none is
 * faked), otherwise e-mail, otherwise nothing. Numbers that opted out of WhatsApp get e-mail. Returns how it went out.
 */
export interface Family { learnerId: string; first: string; fullName: string; phone: string | null; email: string | null; parentId: string | null; parentName: string | null; lang: Lang }

export async function familyOf(orgId: string, learnerId: string): Promise<Family | null> {
  const k = await queryOne(`SELECT l.id, l.full_name, COALESCE(pa.mobile, l.mobile) AS phone, COALESCE(pa.email, l.email) AS email, pa.id AS parent_id, pa.full_name AS parent_name
      FROM learners l LEFT JOIN learner_parents lp ON lp.learner_id = l.id AND lp.is_primary = TRUE LEFT JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL
     WHERE l.id = $1 AND l.org_id = $2 AND l.deleted_at IS NULL`, [learnerId, orgId]);
  if (!k) return null;
  return { learnerId: k.id, first: String(k.full_name).split(/\s+/)[0] ?? '', fullName: k.full_name, phone: k.phone ?? null, email: k.email ?? null, parentId: k.parent_id ?? null, parentName: k.parent_name ?? null,
    lang: await familyLang({ orgId, parentId: k.parent_id, learnerId: k.id }) };
}

/** Is the family's WhatsApp window open (they wrote in the last 23 hours) and have they not opted out? */
export async function waOpen(orgId: string, phone: string | null) {
  if (!phone) return false;
  if (await queryOne(`SELECT 1 AS x FROM whatsapp_optouts WHERE org_id = $1 AND phone = $2`, [orgId, phone])) return false;
  return !!(await queryOne(`SELECT 1 AS x FROM wa_contacts WHERE org_id = $1 AND phone = $2 AND last_in_at > DATE_SUB(NOW(3), INTERVAL 23 HOUR)`, [orgId, phone]));
}

export async function reachFamily(orgId: string, f: Family, m: { text: string; subject: string; paragraphs: string[]; button?: { label: string; url: string } | null; dedupeKey: string; category?: 'transactional' | 'notification' }):
  Promise<'whatsapp' | 'email' | 'none'> {
  try {
    if (await waOpen(orgId, f.phone)) {
      const { runWithCtx } = await import('../engage/context.js'); const { send } = await import('../bots/runtime.js');
      if ((await runWithCtx({ orgId }, () => send(f.phone!, { type: 'text', text: m.text }, { orgId }))).ok) return 'whatsapp';
    }
    const { isConfigured } = await import('../email/provider.js');
    if (f.email && isConfigured()) {
      const org = await queryOne(`SELECT COALESCE(brand_app_name, name) AS name, brand_color FROM organizations WHERE id = $1`, [orgId]);
      const { queueMessage } = await import('../email/outbox.js');
      await queueMessage({ orgId, orgName: org?.name ?? '', color: org?.brand_color ?? undefined, to: f.email, toName: f.parentName ?? f.fullName, subject: m.subject, paragraphs: m.paragraphs,
        button: m.button ?? null, category: m.category ?? 'notification', learnerId: f.learnerId, dedupeKey: m.dedupeKey });
      return 'email';
    }
  } catch (e) { logger.warn({ err: e }, 'family message not sent'); }
  return 'none';
}

/** The lead trainer of a child's batches (the one a message is sent in the name of), with the batch. */
export async function trainerOf(orgId: string, learnerId: string) {
  return queryOne(`SELECT u.id, u.full_name, b.id AS batch_id FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id AND b.deleted_at IS NULL AND b.status = 'active'
      JOIN teacher_batch_memberships t ON t.batch_id = b.id AND t.status = 'active' JOIN users u ON u.id = t.teacher_user_id AND u.deleted_at IS NULL AND u.status = 'active'
     WHERE m.learner_id = $1 AND m.status = 'active' AND b.org_id = $2 ORDER BY t.role = 'lead' DESC, m.joined_at, t.assigned_at LIMIT 1`, [learnerId, orgId]);
}
