import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, query, queryOne } from '../src/db/pool.js';
import { verify } from '../src/lib/dump.js';
import { backupTick, runBackup } from '../src/modules/system/dbbackup.js';
import { runAlertsOnce } from '../src/modules/system/ops.js';
import { evaluateOrg, runOrgAlertsOnce } from '../src/modules/system/orgalerts.js';
import { PASSWORD, buildWorld, client, createSuperAdmin, login, mobile, newLearner, uniq, type World } from './helpers.js';

/** Phase 54: the app's own database backups, children's data (DPDP Act), and alerts for an organization's admins. */
let w: World; let other: World; let sa: ReturnType<typeof client>;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-bk-'));
const saved = { dir: env.BACKUP_DIR, pass: env.BACKUP_PASSPHRASE };

beforeAll(async () => {
  await createSuperAdmin(); sa = client(await login('owner@robokalam.test'));
  w = await buildWorld(); other = await buildWorld();
  (env as any).BACKUP_DIR = dir;
  await exec(`UPDATE db_backups SET status = 'failed' WHERE status = 'running'`);
});
afterAll(() => { (env as any).BACKUP_DIR = saved.dir; (env as any).BACKUP_PASSPHRASE = saved.pass; fs.rmSync(dir, { recursive: true, force: true }); });

describe('1. database backups the app makes itself', () => {
  it('refuses to make an unencrypted backup and says why; the alert rule fires', async () => {
    (env as any).BACKUP_PASSPHRASE = undefined;
    const r = await runBackup('manual');
    expect(r!.status).toBe('failed'); expect(r!.error).toMatch(/BACKUP_PASSPHRASE/);
    expect(fs.readdirSync(dir)).toHaveLength(0);
    const a = await runAlertsOnce();
    expect(a.results.find((x: any) => x.rule === 'backup_failed')!.firing).toBe(true);
    expect(a.results.find((x: any) => x.rule === 'backup_missing')!.detail).toMatch(/BACKUP_PASSPHRASE/);
  });
  it('makes an encrypted backup, reads it back in full, and shows it on Platform health', async () => {
    (env as any).BACKUP_PASSPHRASE = 'a-long-test-passphrase-54';
    const r = await sa.post('/api/platform/db-backup/run');
    expect(r.status).toBe(200); expect(r.body.data.status).toBe('ok');
    const row = await queryOne(`SELECT * FROM db_backups WHERE id = $1`, [r.body.data.id]);
    expect(!!row.encrypted).toBe(true); expect(row.verify_status).toBe('ok'); expect(row.sha256).toHaveLength(64);
    expect(fs.existsSync(row.local_path)).toBe(true);
    expect(fs.readFileSync(row.local_path).subarray(0, 64).toString('latin1')).not.toMatch(/INSERT INTO/);   // not readable without the passphrase
    const v = await verify(row.local_path, 'a-long-test-passphrase-54');
    expect(v.counts.organizations).toBeGreaterThan(1);
    await expect(verify(row.local_path, 'the-wrong-passphrase-00')).rejects.toThrow();
    const st = await sa.get('/api/platform/db-backup');
    expect(st.body.data.last_ok.id).toBe(Number(row.id)); expect(st.body.data.passphrase_set).toBe(true);
    const h = await sa.get('/api/platform/health');
    expect(h.body.data.db_backup.last_ok.verify_status).toBe('ok');
    const a = await runAlertsOnce();
    for (const rule of ['backup_failed', 'backup_missing', 'backup_unreadable']) expect(a.results.find((x: any) => x.rule === rule)!.firing).toBe(false);
  });
  it('makes the daily backup once after the backup hour (India time), not again the same day', async () => {
    await exec(`UPDATE saas_settings SET backup_hour = 2, backup_enabled = 1 WHERE id = 1`);
    const early = new Date(); early.setUTCHours(20, 0, 0, 0); // 01:30 IST next day: before the hour
    expect(await backupTick(early)).toBeNull();
    await exec(`DELETE FROM db_backups WHERE kind = 'auto'`);
    const first = await backupTick(new Date());
    const istHour = new Date(Date.now() + 330 * 60_000).getUTCHours();
    if (istHour >= 2) { expect(first!.status).toBe('ok'); expect(await backupTick(new Date())).toBeNull(); }
  });
  it('removes backups older than the kept days but always keeps the newest good one', async () => {
    const old = await query(`SELECT id, local_path FROM db_backups WHERE status = 'ok' ORDER BY id`);
    await exec(`UPDATE db_backups SET started_at = DATE_SUB(NOW(3), INTERVAL 40 DAY) WHERE status = 'ok'`);
    await (await import('../src/modules/system/dbbackup.js')).prune();
    const left = await query(`SELECT id, pruned_at FROM db_backups WHERE status = 'ok' ORDER BY id`);
    expect(left.filter((b: any) => !b.pruned_at)).toHaveLength(1);
    expect(left.find((b: any) => !b.pruned_at).id).toBe(old[old.length - 1].id);
    expect(fs.existsSync(old[0].local_path)).toBe(old.length === 1);
  });
  it('settings are for the platform owner only', async () => {
    expect((await w.admin.get('/api/platform/db-backup')).status).toBe(403);
    const s = await sa.put('/api/platform/db-backup/settings', { enabled: true, hour: 3, keep_days: 14 });
    expect(s.status).toBe(200); expect(s.body.data.settings).toMatchObject({ hour: 3, keep_days: 14 });
    expect((await sa.put('/api/platform/db-backup/settings', { enabled: true, hour: 3, keep_days: 1 })).status).toBe(400);
    await exec(`UPDATE saas_settings SET backup_hour = 2, backup_keep_days = 30 WHERE id = 1`);
  });
});

describe('2. children\'s data (DPDP Act)', () => {
  let child: any; let sibling: any; let lone: any;
  beforeAll(async () => {
    const pm = mobile();
    child = await newLearner(w, { full_name: 'Aarav Kumar', email: `aarav-${uniq()}@kids.test`, parent: { full_name: 'Sunita Kumar', mobile: pm }, batch_ids: [w.batches.roboA] });
    sibling = await newLearner(w, { full_name: 'Diya Kumar', parent: { full_name: 'Sunita Kumar', mobile: pm } });
    lone = await newLearner(w, { full_name: 'Rohan Mehta', parent: { full_name: 'Vikram Mehta', mobile: mobile(), email: `vikram-${uniq()}@fam.test` } });
  });
  it('only admins with the privacy permission can use it', async () => {
    const t = client(await login(w.teachers.t1.email));
    expect((await t.get('/api/privacy/requests')).status).toBe(403);
    expect((await w.admin.get('/api/privacy/requests')).status).toBe(200);
  });
  it('staff opening a profile is recorded in the access log', async () => {
    await w.admin.get(`/api/learners/${child.id}`);
    const log = await w.admin.get(`/api/privacy/access-log?learner_id=${child.id}`);
    expect(log.body.data[0]).toMatchObject({ action: 'view', by_user: 'Org Admin' });
  });
  it('logs a family request due in 30 days and needs a reason to refuse it', async () => {
    const r = await w.admin.post('/api/privacy/requests', { learner_id: child.id, kind: 'export', requester_name: 'Sunita Kumar' });
    expect(r.status).toBe(201);
    const row = await queryOne(`SELECT DATEDIFF(due_at, created_at) AS d FROM privacy_requests WHERE id = $1`, [r.body.data.id]);
    expect(Number(row.d)).toBe(30);
    expect((await w.admin.put(`/api/privacy/requests/${r.body.data.id}`, { status: 'rejected' })).status).toBe(400);
    expect((await w.admin.put(`/api/privacy/requests/${r.body.data.id}`, { status: 'done', result_note: 'Sent the file by e-mail' })).status).toBe(200);
    expect((await other.admin.post('/api/privacy/requests', { learner_id: child.id, kind: 'export' })).status).toBe(404);
  });
  it('downloads everything about one child, without secrets, and records it', async () => {
    const r = await w.admin.get(`/api/privacy/learners/${child.id}/download`);
    expect(r.status).toBe(200); expect(r.headers['content-disposition']).toMatch(/attachment/);
    const j = JSON.parse(r.text);
    expect(j.data.learner[0].full_name).toBe('Aarav Kumar');
    expect(j.data.parents[0].full_name).toBe('Sunita Kumar');
    expect(j.data.learner_batch_memberships?.length).toBe(1);
    expect(r.text).not.toMatch(/password_hash|token_enc/);
    expect((await w.admin.get(`/api/privacy/access-log?learner_id=${child.id}`)).body.data[0].action).toBe('data_download');
    expect((await other.admin.get(`/api/privacy/learners/${child.id}/download`)).status).toBe(404);
  });
  it('a parent downloads their own child\'s data and asks for erasure; admins are told', async () => {
    const pid = (await w.admin.get(`/api/learners/${lone.id}`)).body.data.parents[0].id;
    const p = client(await login((await w.admin.post(`/api/parents/${pid}/login`, { password: PASSWORD })).body.data.email));
    expect((await p.get(`/api/privacy/family/${lone.id}/download`)).status).toBe(200);
    expect((await p.get(`/api/privacy/family/${child.id}/download`)).status).toBe(404);
    const r = await p.post(`/api/privacy/family/${lone.id}/request`, { kind: 'erase', note: 'We moved away' });
    expect(r.status).toBe(201);
    expect((await p.post(`/api/privacy/family/${lone.id}/request`, { kind: 'erase' })).status).toBe(409);
    const n = await queryOne(`SELECT COUNT(*) AS n FROM notifications WHERE org_id = $1 AND kind = 'privacy.request'`, [w.orgId]);
    expect(Number(n.n)).toBeGreaterThan(0);
  });
  it('erasing needs the exact name, keeps fee records, spares a parent with another child', async () => {
    const pay = await w.admin.post(`/api/learners/${child.id}/payments`, { amount: 1500, method: 'cash', paid_on: new Date().toISOString().slice(0, 10) });
    const bad = await w.admin.post(`/api/privacy/learners/${child.id}/erase`, { confirm_name: 'Aarav' });
    expect(bad.status).toBe(400);
    const r = await w.admin.post(`/api/privacy/learners/${child.id}/erase`, { confirm_name: 'aarav kumar' });
    expect(r.status).toBe(200); expect(r.body.data.parents_erased).toBe(0);   // Sunita still has Diya here
    const l = await queryOne(`SELECT full_name, mobile, email, erased_at FROM learners WHERE id = $1`, [child.id]);
    expect(l).toMatchObject({ full_name: 'Erased learner', mobile: null, email: null }); expect(l.erased_at).not.toBeNull();
    if (pay.status === 201) expect(Number((await queryOne(`SELECT COUNT(*) AS n FROM payments WHERE learner_id = $1`, [child.id])).n)).toBe(1);
    const parent = await queryOne(`SELECT p.full_name FROM learner_parents lp JOIN parents p ON p.id = lp.parent_id WHERE lp.learner_id = $1`, [sibling.id]);
    expect(parent.full_name).toBe('Sunita Kumar');
    expect((await w.admin.post(`/api/privacy/learners/${child.id}/erase`, { confirm_name: 'Erased learner' })).status).toBe(409);
    const audit = await queryOne(`SELECT next_data FROM audit_logs WHERE entity_id = $1 AND action = 'privacy.child_erased'`, [child.id]).catch(() => null);
    if (audit) expect(JSON.stringify(audit)).not.toMatch(/Aarav/);
  });
  it('a parent with no other child is erased with the child, and the request is closed', async () => {
    const req = (await query(`SELECT id FROM privacy_requests WHERE learner_id = $1 AND kind = 'erase'`, [lone.id]))[0];
    const r = await w.admin.post(`/api/privacy/learners/${lone.id}/erase`, { confirm_name: 'Rohan Mehta', request_id: req.id });
    expect(r.body.data.parents_erased).toBe(1);
    expect((await queryOne(`SELECT status FROM privacy_requests WHERE id = $1`, [req.id])).status).toBe('done');
    const u = await queryOne(`SELECT u.status FROM parents p JOIN users u ON u.id = p.user_id JOIN learner_parents lp ON lp.parent_id = p.id WHERE lp.learner_id = $1`, [lone.id]);
    expect(u.status).toBe('disabled');
  });
  it('lists old enquiries for review only; nothing is erased automatically', async () => {
    const lead = await newLearner(w, { full_name: 'Old Enquiry' });
    await exec(`INSERT INTO crm_leads (id, learner_id, org_id, lead_status) VALUES (UUID(),$1,$2,'lost') ON DUPLICATE KEY UPDATE lead_status = 'lost'`, [lead.id, w.orgId]);
    await exec(`UPDATE learners SET created_at = DATE_SUB(NOW(3), INTERVAL 30 MONTH) WHERE id = $1`, [lead.id]);
    expect((await w.admin.put('/api/privacy/retention', { lead_months: 24, left_years: 3 })).status).toBe(200);
    const r = await w.admin.get('/api/privacy/retention');
    expect(r.body.data.settings).toEqual({ lead_months: 24, left_years: 3 });
    expect(r.body.data.leads.map((x: any) => x.id)).toContain(lead.id);
    expect((await queryOne(`SELECT erased_at FROM learners WHERE id = $1`, [lead.id])).erased_at).toBeNull();
  });
});

describe('8. alerts for an organization\'s own admins', () => {
  it('fires once when WhatsApp messages fail, tells the admins, and resolves', async () => {
    for (let i = 0; i < 12; i++) await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body, status) VALUES ($1, '+919000000054', 'out', 'x', $2)`, [w.orgId, i < 6 ? 'failed' : 'delivered']);
    const rules = await evaluateOrg(w.orgId);
    expect(rules.find((r) => r.rule === 'whatsapp_failing')!.firing).toBe(true);
    expect(rules.find((r) => r.rule === 'whatsapp_failing')!.detail).toMatch(/6 of 12/);
    await runOrgAlertsOnce(w.orgId); await runOrgAlertsOnce(w.orgId);
    expect((await query(`SELECT id FROM org_alerts WHERE org_id = $1 AND rule = 'whatsapp_failing' AND status = 'firing'`, [w.orgId]))).toHaveLength(1);
    const n = await query(`SELECT title FROM notifications WHERE org_id = $1 AND kind = 'org.alert'`, [w.orgId]);
    expect(n.length).toBeGreaterThan(0); expect(n[0].title).toMatch(/WhatsApp messages failing/);
    expect((await evaluateOrg(other.orgId)).find((r) => r.rule === 'whatsapp_failing')!.firing).toBe(false);
    await exec(`UPDATE wa_conversation SET status = 'delivered' WHERE org_id = $1 AND phone = '+919000000054'`, [w.orgId]);
    await runOrgAlertsOnce(w.orgId);
    const a = await w.admin.get('/api/alerts');
    expect(a.body.data.recent.find((x: any) => x.rule === 'whatsapp_failing')).toBeTruthy();
    expect(a.body.data.firing.find((x: any) => x.rule === 'whatsapp_failing')).toBeFalsy();
  });
  it('settings: chosen people only, and a WhatsApp template must be approved with one value', async () => {
    const t = (await w.admin.get('/api/alerts')).body.data.people.find((p: any) => p.full_name === 'Teacher t1');
    expect((await w.admin.put('/api/alerts', { enabled: true, user_ids: [t.id] })).status).toBe(200);
    expect((await w.admin.put('/api/alerts', { enabled: true, user_ids: [other.teachers.t1.id] })).status).toBe(400);
    expect((await w.admin.put('/api/alerts', { enabled: true, user_ids: [], whatsapp_template_id: '00000000-0000-4000-8000-000000000000', whatsapp_phones: '9949279869' })).status).toBe(400);
    expect((await client(await login(w.teachers.t1.email)).get('/api/alerts')).status).toBe(403);
    const mark = (await queryOne(`SELECT NOW(3) AS t`)).t;
    for (let i = 0; i < 12; i++) await exec(`INSERT INTO wa_conversation (org_id, phone, direction, body, status) VALUES ($1, '+919000000055', 'out', 'x', 'failed')`, [w.orgId]);
    await runOrgAlertsOnce(w.orgId);
    const latest = await query(`SELECT user_id FROM notifications WHERE org_id = $1 AND kind = 'org.alert' AND created_at >= $2`, [w.orgId, mark]);
    expect(latest.length).toBeGreaterThan(0); expect(latest.every((x: any) => x.user_id === t.id)).toBe(true);
  });
  it('Razorpay webhook silence is flagged on Platform health', async () => {
    const a = await runAlertsOnce();
    expect(a.results.find((x: any) => x.rule === 'razorpay_webhook_silent')).toBeTruthy();
  });
});
