import { exec, query, queryOne } from '../../db/pool.js';
import { appUrl } from '../../lib/appurl.js';
import { logger } from '../../lib/logger.js';

/**
 * Phase 46: dunning. When Razorpay reports that it could not collect a plan payment (subscription "pending", our past_due) or has given up
 * retrying ("halted"), the organization's billing contact and owners get a short series of e-mails. Every step is driven by the status
 * Razorpay itself reported through its signed webhook or API; nothing here decides that a payment failed or succeeded.
 *
 *   failed    at once, when the subscription first becomes past_due (Razorpay keeps retrying the card / mandate)
 *   reminder  3 days later, if it is still past_due
 *   halted    at once, when Razorpay stops retrying
 *   final     7 days after halting, if nothing changed
 *   recovered when Razorpay reports the subscription active again after any of the above
 */
export const REMINDER_AFTER_DAYS = 3;
export const FINAL_AFTER_DAYS = 7;
type Step = 'failed' | 'reminder' | 'halted' | 'final' | 'recovered';

/** Called after a status change that Razorpay reported; starts or ends a dunning episode. */
export async function onSubscriptionStatus(orgId: string, prev: string, next: string) {
  if (prev === next) return;
  if (next === 'past_due' || next === 'halted') {
    await exec(`UPDATE org_subscriptions SET dunning_started_at = COALESCE(dunning_started_at, NOW(3)), halted_at = IF($2 = 'halted', COALESCE(halted_at, NOW(3)), halted_at) WHERE org_id = $1`, [orgId, next]);
  } else if (next === 'active') {
    const s = await queryOne(`SELECT dunning_started_at FROM org_subscriptions WHERE org_id = $1`, [orgId]);
    if (s?.dunning_started_at) await sendStep(orgId, s.dunning_started_at, 'recovered');
    await exec(`UPDATE org_subscriptions SET dunning_started_at = NULL, halted_at = NULL WHERE org_id = $1`, [orgId]);
    return;
  } else if (next === 'cancelled' || next === 'expired') {
    await exec(`UPDATE org_subscriptions SET dunning_started_at = NULL, halted_at = NULL WHERE org_id = $1`, [orgId]);
    return;
  }
  await runDunningOnce(orgId);
}

/** Send whatever step is due (hourly from the billing worker, and right after a status change). */
export async function runDunningOnce(onlyOrg?: string) {
  const subs = await query(`SELECT org_id, status, dunning_started_at, halted_at FROM org_subscriptions
     WHERE status IN ('past_due','halted') AND dunning_started_at IS NOT NULL AND manual = FALSE ${onlyOrg ? 'AND org_id = $1' : ''} LIMIT 1000`, onlyOrg ? [onlyOrg] : []);
  let sent = 0;
  for (const s of subs) {
    try {
      const since = (d: any) => (Date.now() - new Date(d).getTime()) / 86400_000;
      const steps: Step[] = s.status === 'past_due'
        ? ['failed', ...(since(s.dunning_started_at) >= REMINDER_AFTER_DAYS ? ['reminder' as Step] : [])]
        : ['halted', ...(s.halted_at && since(s.halted_at) >= FINAL_AFTER_DAYS ? ['final' as Step] : [])];
      for (const step of steps) if (await sendStep(s.org_id, s.dunning_started_at, step)) sent++;
    } catch (e) { logger.warn({ err: e, org: s.org_id }, 'dunning step failed'); }
  }
  return sent;
}

const COPY: Record<Step, { subject: string; lines: (plan: string) => string[]; button: string }> = {
  failed: { subject: 'We could not collect your plan payment', button: 'Check billing',
    lines: (p) => [`Razorpay could not collect the payment for your ${p} plan. It will try again automatically over the next few days.`,
      'To avoid any interruption, check that the card or UPI mandate on the subscription is still valid and has enough balance, or pay from the billing page.'] },
  reminder: { subject: 'Reminder: your plan payment is still due', button: 'Pay now',
    lines: (p) => [`The payment for your ${p} plan is still due: Razorpay has not been able to collect it yet.`, 'Please update the payment method or pay from the billing page so your team keeps full access.'] },
  halted: { subject: 'Your plan is paused: payment could not be collected', button: 'Restore my plan',
    lines: (p) => [`Razorpay stopped retrying the payment for your ${p} plan, so the subscription is paused.`, 'Your data is safe. Pay from the billing page to restore the plan.'] },
  final: { subject: 'Last reminder: your plan is still paused', button: 'Restore my plan',
    lines: (p) => [`Your ${p} plan has been paused for a week because the payment could not be collected.`, 'Your data is kept. Pay from the billing page whenever you are ready, or reply to this e-mail if you need help.'] },
  recovered: { subject: 'Your plan payment went through', button: 'Open billing',
    lines: (p) => [`Razorpay has confirmed the payment for your ${p} plan. The subscription is active again.`, 'Thank you. No further action is needed.'] },
};

async function sendStep(orgId: string, episodeIn: Date | string, step: Step): Promise<boolean> {
  const episode = new Date(episodeIn);                     // datetimes are read back as strings: always write a Date
  if (await queryOne(`SELECT 1 AS x FROM saas_dunning WHERE org_id = $1 AND episode = $2 AND step = $3`, [orgId, episode, step])) return false;
  const o = await queryOne(`SELECT o.name, o.brand_color, s.billing_email, p.name AS plan FROM organizations o JOIN org_subscriptions s ON s.org_id = o.id LEFT JOIN saas_plans p ON p.code = s.plan_code WHERE o.id = $1`, [orgId]);
  if (!o) return false;
  const owners = await query(`SELECT DISTINCT u.email, u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE u.org_id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND r.code IN ('owner','org_admin') ORDER BY u.email LIMIT 5`, [orgId]);
  const to = new Map<string, string | null>();
  if (o.billing_email) to.set(String(o.billing_email).toLowerCase(), null);
  for (const u of owners) if (u.email) to.set(String(u.email).toLowerCase(), u.full_name);
  // Claim the step first, so two workers never send it twice.
  try { await exec(`INSERT INTO saas_dunning (org_id, episode, step, recipients) VALUES ($1,$2,$3,$4)`, [orgId, episode, step, to.size]); }
  catch (e: any) { if (e?.errno === 1062) return false; throw e; }
  const { isConfigured } = await import('../email/provider.js'); const { queueMessage } = await import('../email/outbox.js');
  const c = COPY[step]; const plan = o.plan ?? 'current';
  if (isConfigured()) for (const [email, name] of to) {
    await queueMessage({ orgId, orgName: 'Robokalam OS', to: email, toName: name, subject: c.subject, category: 'transactional', dedupeKey: `dunning:${orgId}:${new Date(episode).getTime()}:${step}:${email}`,
      paragraphs: [`Hello${name ? ` ${String(name).split(/\s+/)[0]}` : ''},`, ...c.lines(plan), `Organisation: ${o.name}`], button: { label: c.button, url: `${appUrl()}/settings/billing` } } as any);
  }
  await exec(`INSERT INTO saas_events (org_id, kind, detail) VALUES ($1, 'dunning', $2)`, [orgId, `${step}: ${isConfigured() ? `e-mailed ${to.size} contact${to.size === 1 ? '' : 's'}` : 'e-mail is not set up, nothing sent'}`]);
  return true;
}
