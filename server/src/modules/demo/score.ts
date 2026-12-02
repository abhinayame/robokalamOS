/**
 * Phase 29: how likely a family is to join a course (0-100), from signals the OS already has. The call queue sorts by urgency (who to
 * call now); this score says who is most worth the call. Simple, explainable rules: each signal adds or removes points, with a reason.
 */
export interface ScoreInput {
  source?: string | null; partner_id?: string | null; has_ads?: boolean; grade?: number | null; booking_status?: string | null; payment_status?: string | null;
  feedback_score?: number | null; confirmed?: boolean; asked_next_step?: boolean; replied?: boolean; enrol_started?: boolean; temperature?: string | null;
}
export function leadScore(r: ScoreInput): { score: number; hot: boolean; signals: string[] } {
  let s = 20; const sig: string[] = [];
  const add = (n: number, why: string) => { s += n; sig.push(`${n > 0 ? '+' : ''}${n} ${why}`); };
  const src = String(r.source ?? '').toLowerCase();
  if (src === 'referral') add(15, 'referred by a family');
  else if (r.partner_id || src.startsWith('school:')) add(10, 'came through a partner school');
  else if (src === 'whatsapp') add(5, 'booked on WhatsApp');
  else if (r.has_ads) add(5, 'came from an ad');
  if (r.grade != null) { if (r.grade >= 3 && r.grade <= 9) add(10, `grade ${r.grade}`); else add(3, `grade ${r.grade}`); }
  if (r.booking_status === 'attended') add(25, 'attended the workshop');
  else if (r.booking_status === 'booked') add(r.confirmed ? 10 : 5, r.confirmed ? 'booked and confirmed' : 'booked');
  else if (r.booking_status === 'no_show') add(-10, 'missed the workshop');
  else if (r.booking_status === 'expired') add(-5, 'did not pay for the seat');
  if (r.payment_status === 'paid') add(10, 'paid for the workshop');
  if (r.feedback_score != null) { if (r.feedback_score >= 9) add(15, `rated it ${r.feedback_score}/10`); else if (r.feedback_score >= 7) add(5, `rated it ${r.feedback_score}/10`); else add(-10, `rated it ${r.feedback_score}/10`); }
  if (r.asked_next_step) add(15, 'asked about the next step');
  if (r.replied) add(10, 'replied on WhatsApp');
  if (r.enrol_started) add(15, 'started enrolling');
  if (r.temperature === 'hot') add(5, 'marked hot');
  else if (r.temperature === 'cold') add(-5, 'marked cold');
  const score = Math.max(0, Math.min(100, s));
  return { score, hot: score >= 70, signals: sig };
}
