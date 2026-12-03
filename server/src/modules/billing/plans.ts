import { exec, query, queryOne, type Db } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';

/**
 * Phase 44: plans, usage and limits. Usage is counted from the real records each time (nothing is estimated). An organization without a
 * subscription row (one that existed before plans) has no limits. Limits are checked where a person adds something (a staff login, a
 * WhatsApp number, a contact, a campaign, an active workflow, an API key) and before an AI agent calls the model. Incoming messages, the
 * inbox and replies are never blocked by a plan, so no customer message is ever lost.
 */
export const METRICS = ['staff_users', 'wa_numbers', 'contacts', 'campaign_messages', 'ai_answers', 'workflows', 'api_keys'] as const;
export type Metric = (typeof METRICS)[number];
export const METRIC_LABEL: Record<Metric, string> = {
  staff_users: 'Team logins', wa_numbers: 'WhatsApp numbers', contacts: 'Contacts', campaign_messages: 'Campaign messages this month',
  ai_answers: 'AI agent answers this month', workflows: 'Active workflows', api_keys: 'API keys',
};
export const MONTHLY: Metric[] = ['campaign_messages', 'ai_answers'];
const COL: Record<Metric, string> = { staff_users: 'max_staff_users', wa_numbers: 'max_wa_numbers', contacts: 'max_contacts', campaign_messages: 'max_campaign_messages', ai_answers: 'max_ai_answers', workflows: 'max_workflows', api_keys: 'max_api_keys' };
export const STAFF_ROLE_CODES = ['owner', 'org_admin', 'branch_admin', 'teacher', 'counsellor', 'accountant', 'marketing_manager', 'sales_manager', 'support_manager', 'agent', 'analyst', 'developer'];

export const shapePlan = (p: any) => ({
  code: p.code, name: p.name, description: p.description, sort: Number(p.sort), public: !!p.public, active: !!p.active,
  price_monthly: p.price_monthly == null ? null : Number(p.price_monthly), price_yearly: p.price_yearly == null ? null : Number(p.price_yearly),
  rzp_plan_monthly: p.rzp_plan_monthly ?? null, rzp_plan_yearly: p.rzp_plan_yearly ?? null,
  limits: Object.fromEntries(METRICS.map((m) => [m, p[COL[m]] == null ? null : Number(p[COL[m]])])) as Record<Metric, number | null>,
});
export type Plan = ReturnType<typeof shapePlan>;
export const planColumn = (m: Metric) => COL[m];

export async function plans() { return (await query(`SELECT * FROM saas_plans ORDER BY sort`)).map(shapePlan); }
export async function planOf(code: string) { const p = await queryOne(`SELECT * FROM saas_plans WHERE code = $1`, [code]); return p ? shapePlan(p) : null; }

/** The organization's subscription; `legacy` when it has none (no limits). Expired trials and finished cancellations show as expired. */
export async function subscriptionOf(orgId: string, db?: Db) {
  const s = await queryOne(`SELECT * FROM org_subscriptions WHERE org_id = $1`, [orgId], db);
  if (!s) return { legacy: true as const, org_id: orgId, plan_code: null, status: 'active', usable: true };
  const now = Date.now();
  let status: string = s.status;
  if (status === 'trialing' && s.trial_ends_at && new Date(s.trial_ends_at).getTime() < now) status = 'expired';
  if (status === 'cancelled' && (!s.current_end || new Date(s.current_end).getTime() < now)) status = 'expired';
  return { ...s, legacy: false as const, status, cancel_at_period_end: !!s.cancel_at_period_end, manual: !!s.manual, usable: ['trialing', 'active', 'past_due', 'cancelled'].includes(status) };
}

const monthStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)); };
/** One metric, counted from the records. */
export async function usageOf(orgId: string, m: Metric, db?: Db): Promise<number> {
  const one = async (sql: string, p: unknown[] = [orgId]) => Number((await queryOne(sql, p, db))?.n ?? 0);
  switch (m) {
    case 'staff_users': return one(`SELECT COUNT(DISTINCT u.id) AS n FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE u.org_id = $1 AND u.deleted_at IS NULL AND u.status <> 'disabled' AND r.code IN (${STAFF_ROLE_CODES.map((c) => `'${c}'`).join(',')})`);
    case 'wa_numbers': return one(`SELECT COUNT(*) AS n FROM wa_connections WHERE org_id = $1 AND status <> 'disconnected'`);
    case 'contacts': return one(`SELECT COUNT(*) AS n FROM wa_contacts WHERE org_id = $1 AND phone LIKE '+%'`);
    case 'campaign_messages': return one(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE org_id = $1 AND sent_at >= $2`, [orgId, monthStart()]);
    case 'ai_answers': return one(`SELECT COUNT(*) AS n FROM ai_usage WHERE org_id = $1 AND kind = 'answer' AND created_at >= $2`, [orgId, monthStart()]);
    case 'workflows': return one(`SELECT COUNT(*) AS n FROM wa_workflows WHERE org_id = $1 AND status = 'active'`);
    case 'api_keys': return one(`SELECT COUNT(*) AS n FROM dev_api_keys WHERE org_id = $1 AND revoked_at IS NULL`);
  }
}
export async function usageAll(orgId: string) { const v = await Promise.all(METRICS.map((m) => usageOf(orgId, m))); return Object.fromEntries(METRICS.map((m, i) => [m, v[i]])) as Record<Metric, number>; }

export class PlanLimitError extends AppError {}
/**
 * Throws 402 when adding `adding` more of `m` would go over the plan (PLAN_LIMIT), or when the subscription can't be used (PLAN_INACTIVE).
 * Legacy organizations (no subscription row) are never limited.
 */
export async function assertWithin(orgId: string, m: Metric, adding = 1, db?: Db) {
  const s = await subscriptionOf(orgId, db); if (s.legacy) return;
  if (!s.usable) throw new PlanLimitError(402, 'PLAN_INACTIVE', s.status === 'expired' && s.plan_code === 'trial'
    ? 'Your trial has ended. Choose a plan in Settings → Billing to keep adding to Robokalam OS. Your existing data and chats keep working.'
    : 'Your subscription is not active. Choose or renew a plan in Settings → Billing. Your existing data and chats keep working.', { status: s.status });
  const p = await planOf(s.plan_code); const max = p?.limits[m];
  if (max == null) return;
  const used = await usageOf(orgId, m, db);
  if (used + adding > max) throw new PlanLimitError(402, 'PLAN_LIMIT', `Your ${p!.name} plan allows ${max.toLocaleString('en-IN')} ${METRIC_LABEL[m].toLowerCase()}; you have ${used.toLocaleString('en-IN')}${adding > 1 ? ` and this adds ${adding.toLocaleString('en-IN')}` : ''}. Choose a bigger plan in Settings → Billing.`, { metric: m, limit: max, used, adding });
}
/** For background paths that must not throw (the AI agent): true when there is room. */
export async function within(orgId: string, m: Metric, adding = 1) { try { await assertWithin(orgId, m, adding); return true; } catch (e) { if (e instanceof PlanLimitError) return false; throw e; } }

/** A new organization starts on the trial (when the platform has that switched on). */
export async function startTrial(orgId: string, db?: Db) {
  const st = await queryOne(`SELECT trial_days, trial_on_create FROM saas_settings WHERE id = 1`, [], db);
  if (!st?.trial_on_create) return false;
  await exec(`INSERT IGNORE INTO org_subscriptions (org_id, plan_code, status, trial_ends_at) VALUES ($1, 'trial', 'trialing', DATE_ADD(NOW(3), INTERVAL $2 DAY))`, [orgId, Number(st.trial_days)], db);
  await exec(`INSERT INTO saas_events (org_id, kind, detail) VALUES ($1, 'trial_started', $2)`, [orgId, `${st.trial_days}-day trial`], db);
  return true;
}

/** Hourly: record this month's usage for every organization on a plan (history for the billing page). */
export async function snapshotUsageOnce() {
  const period = new Date().toISOString().slice(0, 7); let n = 0;
  for (const s of await query(`SELECT org_id FROM org_subscriptions`)) {
    try {
      const u = await usageAll(s.org_id);
      for (const m of METRICS) await exec(`INSERT INTO usage_snapshots (org_id, period, metric, value) VALUES ($1,$2,$3,$4) ON DUPLICATE KEY UPDATE value = VALUES(value)`, [s.org_id, period, m, u[m]]);
      n++;
    } catch (e) { logger.warn({ err: e, org: s.org_id }, 'usage snapshot failed'); }
  }
  return n;
}
