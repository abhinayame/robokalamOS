import { exec, newId, pool, query, queryOne, tx } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { notifyUsers } from '../../lib/notify.js';
import { ownsNumber } from '../../lib/phone.js';
import type { SessionMessage } from '../comms/aisensy.js';

/**
 * Phase 45: changing plans on WhatsApp. "Reschedule" / "change the time" for a demo booking lists other open sessions at the same price
 * and moves it on a tap. "Can't come" / "leave" / "absent" for a regular class lists the next classes; a tap marks that class as leave
 * (approved at once when the centre auto-approves leave) and offers make-up classes in other batches of the same course.
 * Every change is a normal booking / leave / make-up row (the same ones the parent page and the staff screens use), the team is
 * notified, and the whole exchange stays in the inbox conversation.
 */
const norm = (s: string) => s.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim();
const RESCHEDULE = /\b(reschedule|re schedule|change (the )?(time|slot|date|day|timing)|another (time|slot|day|date)|different (time|slot|day)|postpone|prepone|move (the |my )?(demo|class|session|booking))\b|సమయం మార్చ|టైమ్ మార్చ|समय बदल|टाइम बदल/;
const SKIP = /\b(cant come|cannot come|can not come|will not come|wont come|not coming|unable to (come|attend)|cant attend|cannot attend|leave (for|on|today|tomorrow)|on leave|need leave|absent|skip (the |todays |tomorrows )?class|miss (the |todays |tomorrows )?class|reschedule)\b|రాలేను|రావడం లేదు|సెలవు|नहीं आ (पाएगा|पाएगी|पाएंगे|सकता|सकती)|छुट्टी/;

export const wantsReschedule = (text: string) => RESCHEDULE.test(norm(text));
export const wantsSkip = (text: string) => SKIP.test(norm(text));

const fmt = (d: unknown, tz: string, o: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: tz || 'Asia/Kolkata', ...o }).format(new Date(String(d)));
const first = (n: unknown) => String(n ?? '').split(/\s+/)[0] || 'your child';

type Send = (m: SessionMessage) => Promise<unknown>;
interface Org { id: string; timezone?: string | null }

/** A demo booking this number may move (booked, starts later than 2 hours from now, within 30 days). */
async function movableDemo(orgId: string, phone: string) {
  return queryOne(`SELECT b.id, b.org_id, b.learner_id, b.status, b.payment_status, b.amount_paise, b.reschedule_count, b.slot_id, s.title, s.starts_at, s.price_paise, l.full_name AS child
      FROM demo_bookings b JOIN demo_slots s ON s.id = b.slot_id JOIN learners l ON l.id = b.learner_id
     WHERE b.org_id = $1 AND ${ownsNumber('$2')} AND b.status = 'booked' AND s.starts_at > NOW(3) AND s.starts_at < DATE_ADD(NOW(3), INTERVAL 30 DAY) ORDER BY s.starts_at LIMIT 1`, [orgId, phone]);
}
/** The family's next regular classes (all children), for "which class can't they come to?". */
async function nextClasses(orgId: string, phone: string) {
  return query(`SELECT s.id, s.starts_at, b.name AS batch, l.id AS learner_id, l.full_name AS child FROM learners l
      JOIN learner_batch_memberships m ON m.learner_id = l.id AND m.status = 'active' JOIN batches b ON b.id = m.batch_id AND b.deleted_at IS NULL
      JOIN class_sessions s ON s.batch_id = b.id AND s.status = 'scheduled' AND s.starts_at > NOW(3) AND s.starts_at < DATE_ADD(NOW(3), INTERVAL 10 DAY)
     WHERE l.org_id = $1 AND l.deleted_at IS NULL AND ${ownsNumber('$2')}
       AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.session_id = s.id AND a.learner_id = l.id AND a.status = 'excused')
     ORDER BY s.starts_at LIMIT 8`, [orgId, phone]);
}
async function owns(orgId: string, phone: string, learnerId: string) {
  return queryOne(`SELECT l.id, l.full_name FROM learners l WHERE l.id = $1 AND l.org_id = $2 AND l.deleted_at IS NULL AND ${ownsNumber('$3')}`, [learnerId, orgId, phone]);
}
async function tellTeam(orgId: string, learnerId: string, title: string, body: string, link: string) {
  const { admins } = await import('./routes.js');
  await notifyUsers(pool, { orgId, userIds: await admins(orgId), kind: 'reschedule', title, body, link, learnerId }).catch((e) => logger.warn({ err: e }, 'reschedule: team not told'));
}

/** Handles "reschedule" / "can't come" texts and the taps on the lists this sends. True when it answered. */
export async function rescheduleHandle(o: Org, phone: string, text: string, replyId: string | null, send: Send): Promise<boolean> {
  const tz = o.timezone || 'Asia/Kolkata';
  try {
    if (replyId?.startsWith('rs:')) return await onTap(o, tz, phone, replyId, send);
    if (replyId) return false;
    const t = String(text ?? '').slice(0, 300);
    const resched = wantsReschedule(t); const skip = wantsSkip(t);
    if (!resched && !skip) return false;
    if (resched) {
      const b = await movableDemo(o.id, phone);
      if (b) return await offerDemoTimes(o, tz, phone, b, send);
    }
    const cls = await nextClasses(o.id, phone);
    if (!cls.length) return false;
    await send({ type: 'list', body: 'No problem. Which class can\'t they come to? We will mark it as leave and show you make-up classes.', button: 'Choose the class',
      rows: [...cls.map((c) => ({ id: `rs:skip:${c.learner_id}:${c.id}`, title: fmt(c.starts_at, tz, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).slice(0, 24), description: `${first(c.child)} · ${c.batch}`.slice(0, 72) })).slice(0, 9),
        { id: 'rs:human', title: 'Talk to a person' }] });
    return true;
  } catch (e) { logger.warn({ err: e }, 'reschedule on WhatsApp failed'); return false; }
}

async function offerDemoTimes(o: Org, tz: string, phone: string, b: any, send: Send) {
  const { otherSlots } = await import('../demo/funnel.js');
  const slots = (await otherSlots({ ...b, org_id: o.id })).slice(0, 8);
  if (!slots.length) {
    await send({ type: 'text', text: `We don't have another open time for ${first(b.child)}'s ${b.title} right now. Our team will message you with options.` });
    await tellTeam(o.id, b.learner_id, `🔁 Wants another demo time: ${b.child}`, `No other open session at this price. Booked for ${fmt(b.starts_at, tz)}.`, '/demo');
    return true;
  }
  await send({ type: 'list', body: `${first(b.child)} is booked for ${b.title} on ${fmt(b.starts_at, tz)}. Pick a new time:`, button: 'See times',
    rows: [...slots.map((s: any) => ({ id: `rs:demo:${b.id}:${s.id}`, title: fmt(s.starts_at, tz).slice(0, 24), description: `${s.title}${s.online ? ' · online' : ''} · ${Number(s.seats_left)} seat${Number(s.seats_left) === 1 ? '' : 's'} left`.slice(0, 72) })), { id: 'rs:human', title: 'Talk to a person' }] });
  return true;
}

async function onTap(o: Org, tz: string, phone: string, id: string, send: Send): Promise<boolean> {
  const [, kind, a, b, c] = id.split(':');
  if (kind === 'demo' && a && b) {
    const own = await queryOne(`SELECT b.id, b.learner_id, l.full_name AS child FROM demo_bookings b JOIN learners l ON l.id = b.learner_id WHERE b.id = $1 AND b.org_id = $2 AND ${ownsNumber('$3')}`, [a, o.id, phone]);
    if (!own) return false;
    const { moveBooking } = await import('../demo/funnel.js');
    try {
      const r = await moveBooking(a, b, 'whatsapp');
      await send({ type: 'text', text: `Done ✅ ${first(own.child)} is now booked for ${r.title} on ${fmt(r.starts_at, tz)}. See you then!` });
      await tellTeam(o.id, own.learner_id, `🔁 Demo moved on WhatsApp: ${own.child}`, `Now ${r.title}, ${fmt(r.starts_at, tz)}`, '/demo');
    } catch (e: any) {
      await send({ type: 'text', text: `${e?.message ?? 'That time is no longer available.'} Reply "reschedule" to see the open times again.` });
    }
    return true;
  }
  if (kind === 'skip' && a && b) return skipClass(o, tz, phone, a, b, send);
  if (kind === 'mk' && a && b && c) return bookMakeupTap(o, tz, phone, a, b, c, send);
  if (kind === 'human') { const { handOff } = await import('../bots/runtime.js'); await handOff(o as any, phone, 'Asked to change a class or demo time'); await send({ type: 'text', text: 'Sure 🙂 Someone from our team will reply here shortly.' }); return true; }
  if (kind === 'nomk') { await send({ type: 'text', text: 'Okay 👍 The class is marked as leave. See you at the next one!' }); return true; }
  return false;
}

async function skipClass(o: Org, tz: string, phone: string, learnerId: string, sessionId: string, send: Send) {
  const kid = await owns(o.id, phone, learnerId); if (!kid) return false;
  const s = await queryOne(`SELECT s.id, s.starts_at, b.name AS batch FROM class_sessions s JOIN batches b ON b.id = s.batch_id JOIN learner_batch_memberships m ON m.batch_id = s.batch_id AND m.learner_id = $1 AND m.status = 'active'
      WHERE s.id = $2 AND s.org_id = $3 AND s.status = 'scheduled' AND s.starts_at > NOW(3)`, [learnerId, sessionId, o.id]);
  if (!s) { await send({ type: 'text', text: 'That class has already started or changed. Please message us and our team will help.' }); return true; }
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(String(s.starts_at)));   // YYYY-MM-DD
  const org = await queryOne(`SELECT leave_auto_approve, makeup_enabled, makeup_per_month FROM organizations WHERE id = $1`, [o.id]);
  const parent = await queryOne(`SELECT pa.id FROM learner_parents lp JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE lp.learner_id = $1 AND pa.mobile = $2 LIMIT 1`, [learnerId, phone]);
  const existing = await queryOne(`SELECT id, status FROM leave_requests WHERE learner_id = $1 AND status IN ('pending','approved') AND from_date <= $2 AND to_date >= $2`, [learnerId, day]);
  let status = existing?.status as string | undefined;
  if (!existing) {
    const id = newId();
    const { anAdmin, decideLeave } = await import('./routes.js');
    await tx(async (db) => {
      await exec(`INSERT INTO leave_requests (id, org_id, learner_id, parent_id, from_date, to_date, reason) VALUES ($1,$2,$3,$4,$5,$5,$6)`, [id, o.id, learnerId, parent?.id ?? null, day, 'Asked on WhatsApp'], db);
      if (org?.leave_auto_approve) await decideLeave(db, { id, orgId: o.id, status: 'approved', actorId: await anAdmin(o.id, db), note: 'Asked on WhatsApp', tz });
    });
    status = org?.leave_auto_approve ? 'approved' : 'pending';
    await tellTeam(o.id, learnerId, `🗓️ Leave ${status === 'approved' ? 'noted' : 'requested'} on WhatsApp: ${kid.full_name}`, `${s.batch} · ${fmt(s.starts_at, tz)}`, '/family?tab=leave');
  }
  const head = `Noted 👍 ${first(kid.full_name)} will miss ${s.batch} on ${fmt(s.starts_at, tz)}${status === 'approved' ? '' : ' (the team will confirm the leave)'}.`;
  const { makeupOptions, makeupsThisMonth } = await import('./routes.js');
  const used = await makeupsThisMonth(o.id, learnerId, tz);
  const opts = org?.makeup_enabled && used < Number(org.makeup_per_month) ? (await makeupOptions(o.id, learnerId, sessionId)).slice(0, 8) : [];
  if (!opts.length) { await send({ type: 'text', text: `${head} ${org?.makeup_enabled ? 'There is no make-up class open right now; our team will help you catch up.' : ''}`.trim() }); return true; }
  await send({ type: 'list', body: `${head}\nWould ${first(kid.full_name)} like a make-up class in another batch?`, button: 'Make-up classes',
    rows: [...opts.map((x: any) => ({ id: `rs:mk:${learnerId}:${sessionId}:${x.id}`, title: fmt(x.starts_at, tz).slice(0, 24), description: `${x.batch}${x.online ? ' · online' : ''}${x.seats_left != null ? ` · ${x.seats_left} left` : ''}`.slice(0, 72) })),
      { id: 'rs:nomk', title: 'No make-up needed' }] });
  return true;
}

async function bookMakeupTap(o: Org, tz: string, phone: string, learnerId: string, missedId: string, sessionId: string, send: Send) {
  const kid = await owns(o.id, phone, learnerId); if (!kid) return false;
  const org = await queryOne(`SELECT makeup_enabled, makeup_per_month FROM organizations WHERE id = $1`, [o.id]);
  const { makeupOptions, makeupsThisMonth } = await import('./routes.js');
  if (!org?.makeup_enabled) { await send({ type: 'text', text: 'Make-up classes are not open for booking right now. Our team will help you.' }); return true; }
  if (await makeupsThisMonth(o.id, learnerId, tz) >= Number(org.makeup_per_month)) { await send({ type: 'text', text: `This month's ${org.makeup_per_month} make-up class${Number(org.makeup_per_month) === 1 ? ' is' : 'es are'} already used. Our team will help you catch up.` }); return true; }
  if (await queryOne(`SELECT 1 AS x FROM makeup_bookings WHERE learner_id = $1 AND missed_session_id = $2 AND status <> 'cancelled'`, [learnerId, missedId])) { await send({ type: 'text', text: 'A make-up for this class is already booked. 👍' }); return true; }
  const r = await tx(async (db) => {
    const opt = (await makeupOptions(o.id, learnerId, missedId, sessionId, db))[0];
    if (!opt) return null;
    await exec(`INSERT INTO makeup_bookings (id, org_id, learner_id, missed_session_id, session_id, booked_via) VALUES ($1,$2,$3,$4,$5,'parent')`, [newId(), o.id, learnerId, missedId, sessionId], db);
    return opt;
  }).catch((e: any) => { if (e?.errno === 1062) return null; throw e; });
  if (!r) { await send({ type: 'text', text: 'That class just filled up or is no longer open. Reply "can\'t come" to see the other times.' }); return true; }
  await send({ type: 'text', text: `Booked ✅ ${first(kid.full_name)}'s make-up class: ${r.batch} on ${fmt(r.starts_at, tz)}. See you there!` });
  await tellTeam(o.id, learnerId, `🔁 Make-up booked on WhatsApp: ${kid.full_name}`, `${r.batch} · ${fmt(r.starts_at, tz)}`, '/family?tab=makeup');
  return true;
}
