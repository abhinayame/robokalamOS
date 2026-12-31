import type { Request } from 'express';
import { exec, newId, query, queryOne, type Db } from '../../db/pool.js';
import { conflict, forbidden } from '../../lib/errors.js';
import { confirmers, hrPeople, tell } from './common.js';

/**
 * Phase 61: multi-step approvals. HR sets rules per request type (leave, expense claim, travel, attendance request), e.g.
 * "leave of 3 days or more: reporting manager, then HR" or "claims of ₹5,000 or more: HR, then the owner".
 * Without a matching rule nothing changes: the old single decision applies. With one, each step is decided in order and
 * only the last approval (or the first rejection) runs the real decision.
 */
export type ChainKind = 'leave' | 'claim' | 'travel' | 'request';
export type Approver = 'manager' | 'hr' | 'owner';
export const APPROVER_LABEL: Record<Approver, string> = { manager: 'reporting manager', hr: 'HR', owner: 'owner / admin' };
const KIND_LINK: Record<ChainKind, string> = { leave: '/hrms/approval-inbox', claim: '/hrms/approval-inbox', travel: '/hrms/approval-inbox', request: '/hrms/approval-inbox' };
export interface Measure { amount_paise?: number | null; days?: number | null }

const jsonOf = <T>(v: unknown, d: T): T => { if (v == null) return d; if (typeof v !== 'string') return v as T; try { return JSON.parse(v) as T; } catch { return d; } };

/** The rule for this request: the active rule of the kind with the highest threshold the request reaches. */
export async function ruleFor(orgId: string, kind: ChainKind, m: Measure, db?: Db) {
  const rules = await query(`SELECT * FROM hr_approval_rules WHERE org_id = $1 AND kind = $2 AND active = TRUE`, [orgId, kind], db);
  const measure = kind === 'leave' ? Number(m.days ?? 0) : Number(m.amount_paise ?? 0);
  const fits = rules.map((r: any) => ({ r, t: kind === 'leave' ? Number(r.min_days ?? 0) : Number(r.min_amount_paise ?? 0) })).filter((x) => measure >= x.t).sort((a, b) => b.t - a.t);
  return fits[0]?.r ?? null;
}
/** The steps of a request, made from its rule the first time they are needed. No rule: an empty list. */
export async function stepsOf(orgId: string, kind: ChainKind, refId: string, ownerId: string, m: Measure, db?: Db) {
  let steps = await query(`SELECT * FROM hr_approval_steps WHERE kind = $1 AND ref_id = $2 ORDER BY step_no`, [kind, refId], db);
  if (steps.length) return steps;
  const rule = await ruleFor(orgId, kind, m, db); if (!rule) return [];
  const list = jsonOf<Approver[]>(rule.steps, []);
  const mgr = (await queryOne(`SELECT reporting_manager_id FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, ownerId], db))?.reporting_manager_id ?? null;
  let n = 0;
  for (const a of list) {
    n++;
    // no reporting manager (or the manager is the person themselves): that step is skipped
    const skip = a === 'manager' && (!mgr || mgr === ownerId);
    await exec(`INSERT IGNORE INTO hr_approval_steps (id, org_id, kind, ref_id, rule_id, step_no, approver, status, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [newId(), orgId, kind, refId, rule.id, n, a, skip ? 'skipped' : 'pending', skip ? 'No reporting manager set' : null], db);
  }
  steps = await query(`SELECT * FROM hr_approval_steps WHERE kind = $1 AND ref_id = $2 ORDER BY step_no`, [kind, refId], db);
  // every step skipped: nothing left to wait for, the request is decided the old way
  return steps.some((s: any) => s.status === 'pending') ? steps : [];
}
/** Can this user decide this step? The owner / admin (who confirms payroll) may decide any step. */
export async function mayDecideStep(req: Request, orgId: string, approver: Approver, ownerId: string, db?: Db) {
  const p = req.user!.permissions; const me = req.user!.id;
  if (req.user!.isSuperAdmin || p.has('hr:payroll_confirm')) return true;
  if (ownerId === me) return false;
  if (approver === 'hr') return p.has('hr:manage');
  if (approver === 'manager') return (await queryOne(`SELECT reporting_manager_id FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, ownerId], db))?.reporting_manager_id === me;
  return false;
}
export const shapeSteps = (steps: any[]) => steps.map((s: any) => ({ step_no: s.step_no, approver: s.approver, label: APPROVER_LABEL[s.approver as Approver], status: s.status, decided_at: s.decided_at, decided_by: s.decided_by, note: s.note }));
export function currentStep(steps: any[]) { return steps.find((s: any) => s.status === 'pending') ?? null; }

/**
 * Record a decision on a request that may have a chain.
 *  - no chain: { chain: false, final: true } and the caller decides as before (with its own permission checks);
 *  - a step approved and more remain: { chain: true, final: false, waiting_for } (the next approvers are told);
 *  - the last step approved, or any step rejected: { chain: true, final: true } and the caller runs the decision.
 */
export async function chainGate(req: Request, orgId: string, kind: ChainKind, refId: string, ownerId: string, m: Measure, decision: 'approved' | 'rejected', note: string | null | undefined, title: string) {
  const steps = await stepsOf(orgId, kind, refId, ownerId, m);
  if (!steps.length) return { chain: false as const, final: true as const };
  const cur = currentStep(steps);
  if (!cur) return { chain: true as const, final: true as const };
  if (!(await mayDecideStep(req, orgId, cur.approver as Approver, ownerId))) {
    if (ownerId === req.user!.id) throw forbidden('You cannot decide your own request.');
    throw forbidden(`Step ${cur.step_no} of ${steps.length} is for the ${APPROVER_LABEL[cur.approver as Approver]}.`);
  }
  const r: any = await exec(`UPDATE hr_approval_steps SET status = $2, decided_by = $3, decided_at = NOW(3), note = $4 WHERE id = $1 AND status = 'pending'`, [cur.id, decision, req.user!.id, note || null]);
  if (!r.affectedRows) throw conflict('Someone decided this step a moment ago. Refresh the page.', 'DECIDED');
  if (decision === 'rejected') {
    await exec(`UPDATE hr_approval_steps SET status = 'skipped' WHERE kind = $1 AND ref_id = $2 AND status = 'pending'`, [kind, refId]);
    return { chain: true as const, final: true as const };
  }
  const next = steps.find((s: any) => s.step_no > cur.step_no && s.status === 'pending');
  if (!next) return { chain: true as const, final: true as const };
  await tell(orgId, await approversOf(orgId, next.approver as Approver, ownerId), `Waiting for your approval: ${title}`, `Step ${next.step_no} of ${steps.length}. ${req.user!.fullName ?? 'Someone'} approved step ${cur.step_no}.`, KIND_LINK[kind]);
  return { chain: true as const, final: false as const, waiting_for: APPROVER_LABEL[next.approver as Approver], step_no: next.step_no, of: steps.length };
}
export async function approversOf(orgId: string, a: Approver, ownerId: string) {
  if (a === 'owner') return (await confirmers(orgId)).filter((u) => u !== ownerId);
  if (a === 'hr') return (await hrPeople(orgId)).filter((u) => u !== ownerId);
  const m = (await queryOne(`SELECT reporting_manager_id FROM hr_employees WHERE org_id = $1 AND user_id = $2`, [orgId, ownerId]))?.reporting_manager_id;
  return m ? [m] : [];
}
/** The steps of many requests of a kind, for showing "step 2 of 3: waiting for HR" next to them. */
export async function chainStatus(kind: ChainKind, ids: string[]) {
  if (!ids.length) return {};
  const rows = await query(`SELECT * FROM hr_approval_steps WHERE kind = $1 AND ref_id IN (${ids.map((_, i) => `$${i + 2}`).join(',')}) ORDER BY ref_id, step_no`, [kind, ...ids]);
  const out: Record<string, { steps: ReturnType<typeof shapeSteps>; waiting_for: string | null; step_no: number | null; of: number }> = {};
  for (const id of ids) {
    const st = rows.filter((r: any) => r.ref_id === id); if (!st.length) continue;
    const c = currentStep(st);
    out[id] = { steps: shapeSteps(st), waiting_for: c ? APPROVER_LABEL[c.approver as Approver] : null, step_no: c?.step_no ?? null, of: st.length };
  }
  return out;
}
