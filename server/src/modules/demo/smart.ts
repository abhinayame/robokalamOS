import { Router } from 'express';
import { z } from 'zod';
import { exec, query, queryOne } from '../../db/pool.js';
import { aiConfigured, runAi } from '../../lib/ai.js';
import { audit } from '../../lib/audit.js';
import { conflict, notFound } from '../../lib/errors.js';
import { ok, parse, uuid, wrap } from '../../lib/http.js';
import { limit } from '../../middleware/limits.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { isMeta, sessionReplies } from '../comms/aisensy.js';
import { manageUrl } from './funnel.js';

/**
 * Phase 29 (staff): the WhatsApp assistant settings (booking inside WhatsApp, AI answers), the AI-drafted follow-up for a family,
 * and trainer / branch performance. Everything here is read by counsellors (crm:read); changing settings needs comms:manage.
 */
export const staffSmart = Router();
staffSmart.use(requireOrg, requirePerm('crm:read'));

// ------------------------------------------------------------------ WhatsApp assistant settings
staffSmart.get('/assistant-settings', wrap(async (req, res) => {
  const o = await queryOne(`SELECT demo_wa_bot, demo_ai_replies, demo_ai_facts FROM organizations WHERE id = $1`, [orgIdOf(req)]);
  ok(res, { wa_bot: !!o?.demo_wa_bot, ai_replies: !!o?.demo_ai_replies, ai_facts: o?.demo_ai_facts ?? '', ai_configured: aiConfigured(), replies_possible: sessionReplies(), provider: isMeta() ? 'meta' : 'aisensy' });
}));
staffSmart.put('/assistant-settings', requirePerm('comms:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ wa_bot: z.boolean().optional(), ai_replies: z.boolean().optional(), ai_facts: z.string().max(6000).nullish() }), req.body); const orgId = orgIdOf(req);
  if (b.ai_replies && !aiConfigured()) throw conflict('Add ANTHROPIC_API_KEY on the server first.', 'AI_OFF');
  await exec(`UPDATE organizations SET demo_wa_bot = COALESCE($2, demo_wa_bot), demo_ai_replies = COALESCE($3, demo_ai_replies), demo_ai_facts = IF($4, $5, demo_ai_facts) WHERE id = $1`,
    [orgId, b.wa_bot ?? null, b.ai_replies ?? null, b.ai_facts !== undefined, b.ai_facts?.trim() || null]);
  await audit({ orgId, actor: req.user, action: 'demo.assistant_settings_updated', entityType: 'organization', entityId: orgId, next: { wa_bot: b.wa_bot, ai_replies: b.ai_replies, facts_changed: b.ai_facts !== undefined }, req });
  ok(res, { saved: true });
}));

// ------------------------------------------------------------------ AI-drafted follow-up
const Draft = z.object({ message: z.string().describe('The WhatsApp message to the parent, 40-90 words, ready to send.') });
const INTEREST: Record<string, string> = { robotics: 'robots', coding: 'coding', ai: 'AI', electronics: 'circuits', design: 'design' };
staffSmart.post('/bookings/:id/ai-draft', limit('ai draft', 30), wrap(async (req, res) => {
  const id = parse(uuid, req.params.id); const orgId = orgIdOf(req);
  if (!aiConfigured()) throw conflict('Add ANTHROPIC_API_KEY on the server to use AI drafts.', 'AI_OFF');
  const b = await queryOne(`SELECT b.id, b.status, b.grade, b.trainer_interests, b.trainer_note, b.feedback_score, b.feedback_comment, b.payment_status, s.title, s.starts_at, l.full_name AS child,
      c.name AS course, COALESCE(o.brand_app_name, o.name) AS org,
      (SELECT pa.full_name FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS parent,
      (SELECT pa.mobile FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id WHERE lp.learner_id = l.id ORDER BY lp.is_primary DESC LIMIT 1) AS mobile
    FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id JOIN organizations o ON o.id = b.org_id LEFT JOIN courses c ON c.id = b.recommended_course_id
    WHERE b.id = $1 AND b.org_id = $2`, [id, orgId]);
  if (!b) throw notFound('Booking');
  const batches = b.course ? await query(`SELECT bt.name, bt.start_date FROM batches bt JOIN courses c ON c.id = bt.course_id WHERE bt.org_id = $1 AND c.name = $2 AND bt.status IN ('upcoming','active') ORDER BY bt.start_date LIMIT 3`, [orgId, b.course]).catch(() => []) : [];
  const facts = [
    `Organisation: ${b.org}`, `Parent: ${b.parent ?? 'the parent'}`, `Child: ${String(b.child).split(/\s+/)[0]}${b.grade ? `, grade ${b.grade}` : ''}`,
    `Workshop: ${b.title} (${b.status === 'attended' ? 'attended' : b.status === 'no_show' ? 'missed it' : b.status})`,
    b.trainer_interests ? `Enjoyed: ${String(b.trainer_interests).split(',').map((x) => INTEREST[x] ?? x).join(', ')}` : '',
    b.trainer_note ? `Trainer's note: ${b.trainer_note}` : '',
    b.feedback_score != null ? `Parent's rating: ${b.feedback_score}/10${b.feedback_comment ? `, said: "${b.feedback_comment}"` : ''}` : '',
    b.course ? `Recommended course: ${b.course}` : 'No course recommended yet: invite them to talk about the right course.',
    batches.length ? `Upcoming batches: ${batches.map((x: any) => x.name).join('; ')}` : '',
    `Their booking page (course plan, enrolment): ${manageUrl(b.id)}`,
  ].filter(Boolean).join('\n');
  const out = await runAi({
    system: `You write short WhatsApp follow-up messages from a counsellor at a children's robotics and coding school to a parent after a workshop.
Warm, specific and honest: mention one concrete thing the child enjoyed or did when the facts give one. Suggest the recommended course (or a quick call to choose one) and include the booking page link once.
40-90 words, simple English, no markdown, at most one emoji. Never invent fees, dates, discounts or claims that are not in the facts. If the child missed the workshop, kindly offer to help find another time instead.`,
    user: `<facts>\n${facts}\n</facts>`, schema: Draft, maxTokens: 2000,
  });
  if (!out?.message) throw conflict('The AI could not write a draft right now. Please try again.', 'AI_FAILED');
  await audit({ orgId, actor: req.user, action: 'demo.ai_draft', entityType: 'demo_booking', entityId: id, req });
  const digits = String(b.mobile ?? '').replace(/\D/g, '');
  ok(res, { message: out.message.trim(), wa_url: digits ? `https://wa.me/${digits}?text=${encodeURIComponent(out.message.trim())}` : null });
}));

// ------------------------------------------------------------------ trainer and branch performance
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
function shape(r: any) {
  const seats = Number(r.seats ?? 0), attended = Number(r.attended ?? 0), rated = Number(r.rated ?? 0), enrolled = Number(r.enrolled ?? 0);
  const nps = rated ? Math.round(((Number(r.promoters ?? 0) - Number(r.detractors ?? 0)) / rated) * 100) : null;
  const flags: string[] = [];
  if (seats >= 5 && (pct(attended, seats) ?? 100) < 60) flags.push('Many no-shows: make sure families confirm the day before.');
  if (attended >= 5 && (pct(enrolled, attended) ?? 100) < 10) flags.push('Good turnout but few enrolments: review the follow-up after sessions.');
  if (rated >= 5 && nps != null && nps < 30) flags.push('Ratings are lower than they should be: sit in on a session.');
  if (attended >= 5 && (pct(enrolled, attended) ?? 0) >= 30) flags.push('Converts well: ask them to share what works.');
  return { id: r.id ?? null, name: r.name ?? 'Unassigned', sessions: Number(r.sessions ?? 0), seats, attended, no_show: Number(r.no_show ?? 0), attendance_rate: pct(attended, seats),
    rated, nps, enrolled, conversion_rate: pct(enrolled, attended), revenue: (Number(r.demo_paise ?? 0) + Number(r.enrol_paise ?? 0)) / 100, revenue_per_session: Number(r.sessions) ? Math.round((Number(r.demo_paise ?? 0) + Number(r.enrol_paise ?? 0)) / 100 / Number(r.sessions)) : 0, flags };
}
const AGG = `COUNT(DISTINCT s.id) AS sessions, SUM(b.status IN ('attended','no_show')) AS seats, SUM(b.status = 'attended') AS attended, SUM(b.status = 'no_show') AS no_show,
  SUM(b.feedback_score >= 9) AS promoters, SUM(b.feedback_score <= 6) AS detractors, COUNT(b.feedback_score) AS rated,
  COUNT(DISTINCT CASE WHEN b.status = 'attended' AND cl.lead_status = 'converted' THEN b.learner_id END) AS enrolled,
  COALESCE(SUM(CASE WHEN b.payment_status = 'paid' THEN b.amount_paise END), 0) AS demo_paise,
  COALESCE(SUM(en.paise), 0) AS enrol_paise`;
const FROM = `FROM demo_slots s LEFT JOIN demo_bookings b ON b.slot_id = s.id LEFT JOIN crm_leads cl ON cl.learner_id = b.learner_id
  LEFT JOIN (SELECT booking_id, SUM(amount_paise) AS paise FROM demo_enrolments WHERE status = 'enrolled' AND booking_id IS NOT NULL GROUP BY booking_id) en ON en.booking_id = b.id
  WHERE s.org_id = $1 AND s.status <> 'cancelled' AND s.starts_at < NOW(3) AND s.starts_at >= DATE_SUB(NOW(3), INTERVAL $2 DAY)`;
staffSmart.get('/performance', wrap(async (req, res) => {
  const orgId = orgIdOf(req); const days = [30, 90, 180, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 90;
  const trainers = await query(`SELECT x.*, u.full_name AS name FROM (SELECT s.host_user_id AS id, ${AGG} ${FROM} GROUP BY s.host_user_id) x LEFT JOIN users u ON u.id = x.id ORDER BY x.sessions DESC`, [orgId, days]);
  const branches = await query(`SELECT x.*, br.name AS name FROM (SELECT s.branch_id AS id, ${AGG} ${FROM} GROUP BY s.branch_id) x LEFT JOIN branches br ON br.id = x.id ORDER BY x.sessions DESC`, [orgId, days]);
  const total = await queryOne(`SELECT ${AGG} ${FROM}`, [orgId, days]);
  // best days and times: attendance and conversion by weekday + start hour, in the organization's time zone
  const tz = (await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId]))?.timezone || 'Asia/Kolkata';
  const slots = await query(`SELECT s.id, s.starts_at, SUM(b.status IN ('attended','no_show')) AS seats, SUM(b.status = 'attended') AS attended,
      COUNT(DISTINCT CASE WHEN b.status = 'attended' AND cl.lead_status = 'converted' THEN b.learner_id END) AS enrolled ${FROM} GROUP BY s.id, s.starts_at`, [orgId, days]);
  const buckets = new Map<string, { label: string; sessions: number; seats: number; attended: number; enrolled: number }>();
  const fmt = new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', hour: 'numeric', hour12: true });
  for (const s of slots) {
    const label = fmt.format(new Date(String(s.starts_at))); const k = buckets.get(label) ?? { label, sessions: 0, seats: 0, attended: 0, enrolled: 0 };
    k.sessions++; k.seats += Number(s.seats ?? 0); k.attended += Number(s.attended ?? 0); k.enrolled += Number(s.enrolled ?? 0); buckets.set(label, k);
  }
  const times = [...buckets.values()].filter((b) => b.seats >= 3).map((b) => ({ ...b, attendance_rate: pct(b.attended, b.seats), conversion_rate: pct(b.enrolled, b.attended) }))
    .sort((a, b) => (b.attended + b.enrolled * 3) / b.sessions - (a.attended + a.enrolled * 3) / a.sessions).slice(0, 8);
  ok(res, { days, total: shape({ ...total, name: 'All' }), trainers: trainers.map(shape), branches: branches.map((r: any) => shape({ ...r, name: r.name ?? 'No branch' })), best_times: times });
}));
