import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { appUrl } from '../../lib/appurl.js';

/**
 * Phase 30: signed links for parents and owners (no login). Each kind has its own purpose string, so a link of one kind never opens another.
 * Format: <id>.<signature>. Ids are UUIDs (or an org id + month for the owner report).
 */
const sig = (purpose: string, id: string) => crypto.createHmac('sha256', env.JWT_SECRET).update(`${purpose}|${id}`).digest('base64url').slice(0, 22);
const make = (purpose: string) => ({
  token: (id: string) => `${id}.${sig(purpose, id)}`,
  parse: (token: string): string | null => {
    const i = token.lastIndexOf('.'); if (i < 1) return null;
    const id = token.slice(0, i); const s = token.slice(i + 1); const want = sig(purpose, id);
    return s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)) ? id : null;
  },
});
export const renewalLink = make('renewal');        // id = learner id
export const progressLink = make('progress');      // id = highlight id
export const checkinLink = make('checkin');        // id = demo slot id
export const ownerLink = make('owner-report');     // id = `${orgId}:${YYYY-MM}`
export const receiptLink = make('receipt');        // id = payment id (Phase 33: the receipt PDF on WhatsApp)
export const reviewLink = make('student-review');  // id = learner id (Phase 34: the counted Google review link for current families)
export const homeLink = make('parent-home');       // id = `${parentId}:${expiry day number}` (Phase 35: the parent home page)
export const reportLink = make('report-card');     // id = `${learnerId}:${YYYY-MM}` (Phase 35: the monthly report card PDF)
export const admissionLink = make('admission-copy'); // id = admission form id (Phase 48: the parent's signed copy of the admission form)
export const termReportLink = make('term-report');   // id = `${learnerId}:${fromMonth}:${toMonth}` (Phase 64: the term report card PDF)
export const renewalUrl = (learnerId: string) => `${appUrl()}/renew/${renewalLink.token(learnerId)}`;
export const progressUrl = (highlightId: string) => `${appUrl()}/week/${progressLink.token(highlightId)}`;
export const checkinUrl = (slotId: string) => `${appUrl()}/checkin/${checkinLink.token(slotId)}`;
export const receiptUrl = (paymentId: string) => `${appUrl()}/api/public/receipt/${receiptLink.token(paymentId)}`;
export const ownerUrl = (orgId: string, month: string) => `${appUrl()}/owner-report/${ownerLink.token(`${orgId}:${month}`)}`;
