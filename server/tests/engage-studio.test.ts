import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { exec } from '../src/db/pool.js';
import { buildWorld, client, login, type World } from './helpers.js';

/** The Studio Engage dashboard: its latest-campaign card and 24-hour chat count come from real rows, for this organization only. */
let w: World; let other: World;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offset * 86400_000));
async function campaign(orgId: string, name: string, hoursAgo: number, statuses: string[]) {
  const id = randomUUID();
  await exec(`INSERT INTO wa_campaigns (id, org_id, name, status, launched_at, finished_at, total_recipients) VALUES ($1,$2,$3,'completed', NOW(3) - INTERVAL ${hoursAgo} HOUR, NOW(3) - INTERVAL ${hoursAgo} HOUR + INTERVAL 10 MINUTE, $4)`, [id, orgId, name, statuses.length]);
  for (const [i, st] of statuses.entries()) await exec(`INSERT INTO wa_campaign_recipients (org_id, campaign_id, phone, status, sent_at) VALUES ($1,$2,$3,$4,NOW(3))`, [orgId, id, `+9170${String(Date.now()).slice(-6)}${String(i).padStart(2, '0')}`, st]);
  return id;
}
beforeAll(async () => { w = await buildWorld(); other = await buildWorld(); });

describe('Engage dashboard figures', () => {
  it('shows the latest campaign started in the range with WhatsApp statuses, never another organization\'s', async () => {
    await campaign(w.orgId, 'Older camp', 30, ['read']);
    const latest = await campaign(w.orgId, 'Summer camp', 2, ['read', 'read', 'delivered', 'sent', 'failed']);
    await campaign(other.orgId, 'Someone else', 1, ['read']);
    const d = (await w.admin.get(`/api/engage/overview?from=${day(-3)}&to=${today()}`)).body.data;
    expect(d.latest_campaign).toMatchObject({ id: latest, name: 'Summer camp', people: 5, sent: 4, delivered: 3, read: 2, failed: 1 });
    // a range before the campaigns started has none
    expect((await w.admin.get(`/api/engage/overview?from=${day(-30)}&to=${day(-20)}`)).body.data.latest_campaign).toBeNull();
    expect((await other.admin.get(`/api/engage/overview?from=${day(-3)}&to=${today()}`)).body.data.latest_campaign.name).toBe('Someone else');
  });

  it('counts people who wrote in during the last 24 hours once each, and teachers cannot read the dashboard', async () => {
    const ph = `+9171${String(Date.now()).slice(-8)}`;
    await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body) VALUES ($1,$2,'in','hi'), ($1,$2,'in','hello')`, [w.orgId, ph]);
    await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body, created_at) VALUES ($1,$2,'in','old', NOW(3) - INTERVAL 3 DAY)`, [w.orgId, `${ph.slice(0, -1)}9`]);
    const d = (await w.admin.get(`/api/engage/overview?from=${day(-6)}&to=${today()}`)).body.data;
    expect(d.chats_24h).toBe(1);
    const teacher = client(await login(w.teachers.t1.email));
    expect((await teacher.get(`/api/engage/overview?from=${today()}&to=${today()}`)).status).toBe(403);
  });
});
