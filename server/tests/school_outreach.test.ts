import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, query, queryOne } from '../src/db/pool.js';
import { buildWorld, mobile, uniq, type World } from './helpers.js';
import { processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { TEMPLATES } from '../src/modules/bots/templates.js';
import { definitionSchema } from '../src/modules/bots/engine.js';

/** School outreach kit: the bots that answer principals who tap the school workshop templates. */
let w: World; const sent: { to: string; m: SessionMessage }[] = [];
const last = (ph: string) => sent.filter((x) => x.to === ph).at(-1)?.m as any;
const wa = (ph: string, text: string, replyId?: string) => processInbound([{ providerId: `wamid.${uniq()}`, phone: ph.slice(1), text, replyId: replyId ?? null, name: 'Lakshmi Reddy', orgId: w.orgId } as any]);
const install = async (key: string) => {
  const cr = await w.admin.post("/api/bots/flows", { template_key: key }); if (!cr.body.data) throw new Error(JSON.stringify(cr.body)); const id = cr.body.data.id as string;
  const f = (await w.admin.get(`/api/bots/flows/${id}`)).body.data;
  const def = JSON.parse(JSON.stringify(f.definition).replace(/\[Edit:[^\]]*\]/g, 'Filled in by the school.'));
  const r = await w.admin.put(`/api/bots/flows/${id}`, { ...f, definition: def, active: true }); if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return id;
};
/** Answer the booking: only the name and the school are typed, the rest are taps. */
const tapThrough = async (ph: string, students = 2) => {
  await wa(ph, 'Principal', 'fld:book:0:0');
  expect(last(ph).text).toMatch(/Your name\?/);
  await wa(ph, 'Lakshmi Reddy');
  await wa(ph, 'Abhyas High School, Miryalaguda');
  expect(last(ph)).toMatchObject({ type: 'list' }); expect(last(ph).body).toMatch(/Which classes\?/);
  await wa(ph, '3rd to 10th (all)', 'fld:book:3:0');
  await wa(ph, '200 to 400', `fld:book:4:${students}`);
  await wa(ph, '₹300 to ₹500', 'fld:book:5:1');
  expect(last(ph)).toMatchObject({ type: 'buttons' });          // three choices show as buttons
  await wa(ph, 'Yes', 'fld:book:6:0');
  // Phase 53: real free dates from the workshop calendar, and "call me" when none suits
  const dates = last(ph);
  expect(dates).toMatchObject({ type: 'list' }); expect(dates.body).toMatch(/Pick a date/);
  expect(dates.rows.at(-1).title).toBe('Other date: call me');
  expect(dates.rows.length).toBeGreaterThan(1);
  picked = dates.rows[0].title as string;
  await wa(ph, picked, dates.rows[0].id);
  expect(last(ph).body).toMatch(/best time to call/);
  await wa(ph, 'Evening 4–7', 'opt:calltime:2');
};
let picked = '';
beforeAll(async () => {
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: `wamid.s.${uniq()}` } as any; });
  w = await buildWorld();
});
afterAll(async () => { setSessionSender(null); await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('school workshop bots', () => {
  it('are valid bots, and cannot be switched on while the fee, dates or venue still say [Edit: …]', async () => {
    for (const k of ['school_workshop', 'school_not_now', 'school_workshop_booking']) expect(definitionSchema.safeParse(TEMPLATES.find((t) => t.key === k)!.definition).success, k).toBe(true);
    const id = (await w.admin.post('/api/bots/flows', { template_key: 'school_workshop' })).body.data.id;
    expect((await w.admin.post(`/api/bots/flows/${id}/active`, { active: true })).status).toBe(409);
    await exec(`DELETE FROM wa_flows WHERE id = $1`, [id]);
  });
  it('answers a principal who taps "Interested", shows the details, takes the booking form and alerts the team', async () => {
    await install('school_workshop');
    const ph = `+91${mobile()}`;
    await wa(ph, 'Interested');
    expect(last(ph)).toMatchObject({ type: 'buttons' }); expect(last(ph).body).toMatch(/one-day, hands-on School Robotics Workshop/);
    await wa(ph, 'Workshop details', 'opt:hi:0');
    expect(last(ph)).toMatchObject({ type: 'list' });
    await wa(ph, 'What students learn', 'opt:details:0');
    expect(sent.filter((x) => x.to === ph).some((x) => x.m.type === 'text' && /line following/.test((x.m as any).text))).toBe(true);
    expect(last(ph)).toMatchObject({ type: 'buttons' });
    await wa(ph, 'Book for my school', 'opt:more:0');
    expect(last(ph)).toMatchObject({ type: 'list' }); expect(last(ph).body).toMatch(/You are the/);   // the same tap-first booking
    await tapThrough(ph);
    await wa(ph, '✅ Confirm', 'opt:check:0');
    expect(last(ph).text).toMatch(/Thank you, Lakshmi Reddy! 🎉 Your workshop request is booked/);
    expect(last(ph).text).toMatch(/99492 79869/);
    const c = await queryOne(`SELECT paused_until > NOW(3) AS paused FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    expect(Number(c!.paused)).toBe(1);                         // handed to the team: bots step back for 24 hours
  });
  it('replies politely to "Not now"', async () => {
    await install('school_not_now');
    const ph = `+91${mobile()}`;
    await wa(ph, 'Not now');
    expect(last(ph).text).toMatch(/No problem, thank you for your time/);
  });
});

describe('school workshop booking bot (book in a few taps)', () => {
  it('books the workshop from start to end with taps, shows a summary, saves the answers and hands over with the phone number', async () => {
    await install('school_workshop_booking');
    const ph = `+91${mobile()}`;
    await wa(ph, 'Book for my school');
    expect(last(ph)).toMatchObject({ type: 'buttons' }); expect(last(ph).body).toMatch(/Just tap the options/);
    await wa(ph, 'Book the workshop', 'opt:hi:0');
    expect(last(ph)).toMatchObject({ type: 'list' });
    expect(last(ph).rows.map((r: any) => r.title)).toEqual(['Principal', 'Owner / Correspondent', 'Director', 'Coordinator', 'Other']);
    await tapThrough(ph);
    const sum = last(ph);
    expect(sum).toMatchObject({ type: 'buttons' });
    expect(sum.body).toContain(`👤 Lakshmi Reddy (Principal)\n🏫 Abhyas High School, Miryalaguda\n🎒 Classes 3rd to 10th (all), 200 to 400 students\n📅 ${picked}\n💰 ₹300 to ₹500 per student\n🎤 Hall & projector: Yes\n📞 Call: Evening 4–7`);
    // "Change" asks again from the start
    await wa(ph, '✏️ Change', 'opt:check:1');
    expect(last(ph).body).toMatch(/You are the/);
    await tapThrough(ph, 3);
    expect(last(ph).body).toContain('400 to 700 students');
    await wa(ph, '✅ Confirm', 'opt:check:0');
    expect(last(ph).text).toBe(`Thank you, Lakshmi Reddy! 🎉 Your workshop request is booked.\nOur team will call you (Evening 4–7) to confirm ${picked}.\n\n📞 Or call us now: 99492 79869`);
    // the request is saved with the date picked, which is then no longer offered (one workshop a day by default)
    const ws = await queryOne(`SELECT school_name, contact_name, classes, students_est, workshop_date, status, source, notes FROM school_workshops WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    expect(ws).toMatchObject({ school_name: 'Abhyas High School, Miryalaguda', contact_name: 'Lakshmi Reddy', classes: '3rd to 10th (all)', students_est: '400 to 700', status: 'requested', source: 'bot' });
    expect(ws!.workshop_date).not.toBeNull(); expect(ws!.notes).toContain('Budget per student: ₹300 to ₹500');
    const free = (await w.admin.get('/api/workshops/free-dates')).body.data.map((d: any) => d.label);
    expect(free).not.toContain(picked);
    const c = await queryOne(`SELECT paused_until > NOW(3) AS paused FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, ph]);
    expect(Number(c!.paused)).toBe(1);
    const rows = await query(`SELECT form_name, step_id, data FROM wa_form_responses WHERE org_id = $1 AND phone = $2 ORDER BY id`, [w.orgId, ph]);
    expect(rows).toHaveLength(2);                              // the first answers, then the changed ones (the newest is the booking)
    const f = rows[1]!;
    expect(f.form_name).toBe('School workshop: book in a few taps · Workshop booking'); expect(f.step_id).toBe('book');
    expect(typeof f!.data === 'string' ? JSON.parse(f!.data) : f!.data).toMatchObject({ role: 'Principal', contact_name: 'Lakshmi Reddy', school: 'Abhyas High School, Miryalaguda', classes: '3rd to 10th (all)', students: '400 to 700', budget: '₹300 to ₹500', hall: 'Yes' });
  });
  it('takes a call-back time when the principal taps "Call me", and is polite on "Not now"', async () => {
    const ph = `+91${mobile()}`;
    await wa(ph, 'book school workshop');
    await wa(ph, 'Call me', 'opt:hi:1');
    await wa(ph, 'Morning', 'opt:call:0');
    expect(last(ph).text).toBe('Done ✅ We will call you (Morning).\n\n📞 Or call us now: 99492 79869');
    const ph2 = `+91${mobile()}`;
    await wa(ph2, 'school workshop booking');
    await wa(ph2, 'Not now', 'opt:hi:2');
    expect(last(ph2).text).toMatch(/No problem! 🙏 Reply "book school workshop" anytime/);
  });
  it('the matching template follows Meta\'s rules and its first button opens this bot', async () => {
    const { TEMPLATE_EXAMPLES } = await import('../../web/src/pages/templateExamples.js' as any);
    const t = TEMPLATE_EXAMPLES.find((x: any) => x.key === 'school_workshop_book');
    expect(t.body.length).toBeLessThanOrEqual(1024);
    expect(t.buttons.every((b: any) => b.text.length <= 25)).toBe(true);
    expect(TEMPLATES.find((x) => x.key === 'school_workshop_booking')!.keywords).toContain(t.buttons[0].text.toLowerCase());
  });
});
