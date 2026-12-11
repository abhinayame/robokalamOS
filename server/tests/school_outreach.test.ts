import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, queryOne } from '../src/db/pool.js';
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
  const id = (await w.admin.post('/api/bots/flows', { template_key: key })).body.data.id as string;
  const f = (await w.admin.get(`/api/bots/flows/${id}`)).body.data;
  const def = JSON.parse(JSON.stringify(f.definition).replace(/\[Edit:[^\]]*\]/g, 'Filled in by the school.'));
  const r = await w.admin.put(`/api/bots/flows/${id}`, { ...f, definition: def, active: true }); if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return id;
};
beforeAll(async () => {
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: `wamid.s.${uniq()}` } as any; });
  w = await buildWorld();
});
afterAll(async () => { setSessionSender(null); await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('school workshop bots', () => {
  it('are valid bots, and cannot be switched on while the fee, dates or venue still say [Edit: …]', async () => {
    for (const k of ['school_workshop', 'school_not_now']) expect(definitionSchema.safeParse(TEMPLATES.find((t) => t.key === k)!.definition).success, k).toBe(true);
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
    expect(last(ph).text ?? last(ph).body).toMatch(/School name/);
    await wa(ph, 'Abhyas High School');
    await wa(ph, 'Lakshmi Reddy');
    expect(last(ph)).toMatchObject({ type: 'list' });          // the role is a choice
    await wa(ph, 'Principal', 'fld:book:2:0');
    await wa(ph, 'Miryalaguda');
    const before = sent.length; await wa(ph, 'two hundred');
    expect(sent.slice(before).some((x) => /Please reply with a number/.test((x.m as any).text ?? ''))).toBe(true);   // checked, then asked again
    await wa(ph, '220');
    await wa(ph, '6 to 9');
    await wa(ph, '16/01/2027');
    expect(last(ph).text).toMatch(/Thank you, Lakshmi Reddy! ✅ Our team will call you within one working day to fix a date for Abhyas High School/);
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
