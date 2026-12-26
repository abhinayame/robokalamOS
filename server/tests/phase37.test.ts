import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exec, queryOne } from '../src/db/pool.js';
import { buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { parseMetaInbound, processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { detectLang, langCommand, setMediaFetcher, setTranscriber } from '../src/modules/bots/media.js';
import { definitionSchema, run } from '../src/modules/bots/engine.js';
import { TEMPLATES } from '../src/modules/bots/templates.js';

let w: World; let other: World; let admin: ReturnType<typeof client>; let t1: ReturnType<typeof client>;
const sent: { to: string; m: SessionMessage }[] = [];
const msgs = (d: string) => sent.filter((x) => x.to === `+91${d}`).map((x) => x.m as any);
const textOf = (m: any) => m?.text ?? m?.body ?? '';
const wa = (d: string, text: string, extra: Record<string, unknown> = {}) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${d}`, text, replyId: null, name: 'Kavya Rao', ...extra } as any]);
const enc = (p: string) => encodeURIComponent(p);
const step = (text: string) => ({ steps: [{ id: 's', type: 'message', text, next: null }] });
async function bot(body: Record<string, unknown>) {
  const r = await admin.post('/api/bots/flows', { name: `Bot ${uniq()}`, trigger_type: 'keyword', match_mode: 'exact', ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  expect((await admin.post(`/api/bots/flows/${r.body.data.id}/active`, { active: true })).status).toBe(200);
  return r.body.data.id as string;
}
const files: Record<string, { data: Buffer; mime: string }> = {
  'img-1': { data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mime: 'image/jpeg' },
  'voice-1': { data: Buffer.from('OggS-fake-voice'), mime: 'audio/ogg; codecs=opus' },
  'voice-2': { data: Buffer.from('OggS-fake-voice-2'), mime: 'audio/ogg; codecs=opus' },
  'doc-1': { data: Buffer.from('%PDF-1.4 fake'), mime: 'application/pdf' },
};
const said: Record<string, string> = { 'OggS-fake-voice': 'ఫీజు ఎంత?', 'OggS-fake-voice-2': 'next class kab hai' };

beforeAll(async () => {
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: 'x' }; });
  setMediaFetcher(async (id) => files[id] ?? null);
  setTranscriber(async (audio) => ({ text: said[audio.toString()] ?? 'hello', lang: null }));
  w = await buildWorld(); other = await buildWorld(); admin = w.admin;
  t1 = client(await login(w.teachers.t1.email));
  await admin.put('/api/demo/settings', { enabled: true, alert_emails: 'owner@robo.test' });
});
afterAll(async () => { setSessionSender(null); setMediaFetcher(null); setTranscriber(null); await exec(`UPDATE wa_flows SET active = FALSE WHERE org_id = $1`, [w.orgId]); });

describe('photos and voice notes', () => {
  it('reads media from the Meta webhook', () => {
    const got = parseMetaInbound({ entry: [{ changes: [{ value: { messages: [
      { from: '919000000001', id: 'wamid.a', type: 'audio', audio: { id: 'voice-1', mime_type: 'audio/ogg; codecs=opus', voice: true } },
      { from: '919000000001', id: 'wamid.b', type: 'image', image: { id: 'img-1', mime_type: 'image/jpeg', caption: 'Fee receipt' } },
    ] } }] }] });
    expect(got[0]!.media).toMatchObject({ kind: 'audio', id: 'voice-1', voice: true }); expect(got[0]!.text).toBe('🎤 Voice note');
    expect(got[1]!.media).toMatchObject({ kind: 'image', id: 'img-1', caption: 'Fee receipt' }); expect(got[1]!.text).toBe('Fee receipt');
  });

  it('writes out a voice note, lets a Telugu bot answer it, and keeps photos for the team only', async () => {
    await bot({ name: 'Telugu fees', lang: 'te', keywords: ['ఫీజు'], match_mode: 'contains', definition: step('ఫీజు వివరాలు త్వరలో పంపుతాం 🙏') });
    const d = mobile().slice(0, 10);
    await wa(d, '[media]', { media: { kind: 'audio', id: 'voice-1', mime: 'audio/ogg', voice: true } });
    expect(msgs(d).map(textOf)).toContain('ఫీజు వివరాలు త్వరలో పంపుతాం 🙏');
    const before = msgs(d).length;
    await wa(d, '[media]', { media: { kind: 'image', id: 'img-1', mime: 'image/jpeg' } });          // a photo with no words: no bot reply
    await wa(d, '[media]', { media: { kind: 'document', id: 'doc-1', mime: 'application/pdf', filename: 'receipt.pdf' } });
    expect(msgs(d).length).toBe(before);
    const chat = (await admin.get(`/api/bots/inbox/${enc(`+91${d}`)}`)).body.data;
    expect(chat.contact.lang).toBe('te');
    const ins = chat.messages.filter((m: any) => m.direction === 'in');
    const voice = ins.find((m: any) => m.media_kind === 'audio'); const img = ins.find((m: any) => m.media_kind === 'image'); const doc = ins.find((m: any) => m.media_kind === 'document');
    expect(voice).toMatchObject({ body: 'ఫీజు ఎంత?', transcript: 'ఫీజు ఎంత?', media_status: 'transcribed' });
    expect(img.body).toBe('📷 Photo');
    const pic = await admin.get(`/api/bots/inbox/media/${img.media_id}`); expect(pic.status).toBe(200); expect(pic.headers['content-type']).toBe('image/jpeg');
    expect(pic.headers['x-content-type-options']).toBe('nosniff');
    const pdf = await admin.get(`/api/bots/inbox/media/${doc.media_id}`); expect(pdf.headers['content-disposition']).toMatch(/^attachment; filename="receipt.pdf"/); expect(pdf.headers['content-type']).toBe('application/octet-stream');
    expect((await other.admin.get(`/api/bots/inbox/media/${img.media_id}`)).status).toBe(404);
    // write it out again (e.g. after the key was added)
    expect((await admin.post(`/api/bots/inbox/media/${img.media_id}/transcribe`)).status).toBe(400);
    const again = await admin.post(`/api/bots/inbox/media/${voice.media_id}/transcribe`); expect(again.status).toBe(200); expect(again.body.data.lang).toBe('te');
    setTranscriber(null);
    expect((await admin.post(`/api/bots/inbox/media/${voice.media_id}/transcribe`)).body.error.code).toBe('NOT_CONFIGURED');
    setTranscriber(async (audio) => ({ text: said[audio.toString()] ?? 'hello', lang: null }));
  });
});

describe('Telugu and Hindi', () => {
  it('detects the language from the script or a language name', () => {
    expect(detectLang('ఫీజు ఎంత?')).toBe('te'); expect(detectLang('फीस कितनी है')).toBe('hi'); expect(detectLang('hello there')).toBeNull(); expect(detectLang('ok 👍')).toBeNull();
    expect(langCommand('Telugu')).toBe('te'); expect(langCommand('हिंदी')).toBe('hi'); expect(langCommand('English.')).toBe('en'); expect(langCommand('telugu class')).toBeNull();
  });
  it('picks the bot in the person\'s language and speaks to them in it', async () => {
    const kw = `hey${uniq()}`;
    await bot({ name: 'EN', lang: 'en', keywords: [kw], definition: step('Hello in English') });
    await bot({ name: 'TE', lang: 'te', keywords: [kw], definition: step('తెలుగులో నమస్కారం') });
    await bot({ name: 'HI', lang: 'hi', keywords: [kw], definition: { steps: [{ id: 'g', type: 'question', text: 'बच्चे की कक्षा?', save_as: 'grade', kind: 'grade', next: null }] } });
    const d = mobile().slice(0, 10);
    await wa(d, kw); expect(textOf(msgs(d).at(-1))).toBe('Hello in English');
    await wa(d, 'Telugu'); await wa(d, kw); expect(textOf(msgs(d).at(-1))).toBe('తెలుగులో నమస్కారం');
    await wa(d, 'नमस्ते'); await wa(d, kw); expect(textOf(msgs(d).at(-1))).toBe('बच्चे की कक्षा?');
    await wa(d, 'abc'); expect(textOf(msgs(d).at(-2))).toBe('कृपया कक्षा 1 से 12 के बीच संख्या में लिखें।');   // the retry is in Hindi too
    expect((await t1.put(`/api/bots/inbox/${enc(`+91${d}`)}/lang`, { lang: 'en' })).status).toBe(403);
    expect((await admin.put(`/api/bots/inbox/${enc(`+91${d}`)}/lang`, { lang: 'en' })).status).toBe(200);
    await exec(`DELETE FROM wa_flow_sessions WHERE phone = $1`, [`+91${d}`]);
    await wa(d, kw); expect(textOf(msgs(d).at(-1))).toBe('Hello in English');
  });
  it('ships Telugu and Hindi templates that are valid and keep their language', async () => {
    for (const k of ['welcome_menu_te', 'welcome_menu_hi', 'parent_help_te', 'parent_help_hi', 'fee_reminder_manual']) {
      const t = TEMPLATES.find((x) => x.key === k)!; expect(definitionSchema.safeParse(t.definition).success, k).toBe(true);
    }
    const r = await admin.post('/api/bots/flows', { template_key: 'parent_help_te' }); expect(r.status).toBe(201);
    expect((await admin.get(`/api/bots/flows/${r.body.data.id}`)).body.data.lang).toBe('te');
    // Telugu names pass the name check (vowel signs are part of the letters)
    const def = definitionSchema.parse({ steps: [{ id: 'n', type: 'question', text: 'పేరు?', save_as: 'child_name', kind: 'name', next: null }] });
    const s1 = run(def, null, { text: '' }, { _lang: 'te' }); const s2 = run(def, s1.state, { text: 'శ్రీనివాస్' }, { _lang: 'te' });
    expect(s2.state).toBeNull(); expect(s2.out).toHaveLength(0);
  });
});

describe('versions and undo', () => {
  it('keeps each version, undoes step by step and restores any version', async () => {
    const id = (await admin.post('/api/bots/flows', { name: 'Versioned', trigger_type: 'keyword', keywords: ['v1'], definition: step('one') })).body.data.id;
    const save = (text: string) => admin.put(`/api/bots/flows/${id}`, { name: 'Versioned', trigger_type: 'keyword', keywords: ['v1'], definition: step(text) });
    expect((await admin.post(`/api/bots/flows/${id}/undo`)).status).toBe(409);
    await save('two'); await save('three'); await save('three');           // saving with no change keeps no version
    let v = (await admin.get(`/api/bots/flows/${id}/versions`)).body.data; expect(v.versions).toHaveLength(2); expect(v.can_undo).toBe(true);
    const textNow = async () => (await admin.get(`/api/bots/flows/${id}`)).body.data.definition.steps[0].text;
    expect((await t1.post(`/api/bots/flows/${id}/undo`)).status).toBe(403);
    await admin.post(`/api/bots/flows/${id}/undo`); expect(await textNow()).toBe('two');
    await admin.post(`/api/bots/flows/${id}/undo`); expect(await textNow()).toBe('one');
    expect((await admin.post(`/api/bots/flows/${id}/undo`)).status).toBe(409);
    v = (await admin.get(`/api/bots/flows/${id}/versions`)).body.data; const three = v.versions.find((x: any) => x.note === 'Undone change' && x.steps === 1);
    const detail = (await admin.get(`/api/bots/flows/${id}/versions/${v.versions[0].id}`)).body.data; expect(detail.definition.steps[0].text).toBe('two');
    expect((await admin.post(`/api/bots/flows/${id}/versions/${v.versions[0].id}/restore`)).status).toBe(200); expect(await textNow()).toBe('two');
    expect(three).toBeTruthy();
    expect((await other.admin.get(`/api/bots/flows/${id}/versions`)).status).toBe(404);
  });
});

describe('A/B tests', () => {
  it('splits new conversations, counts each version and makes the winner the bot', async () => {
    const kw = `ab${uniq()}`;
    const id = await bot({ name: 'Welcome AB', keywords: [kw], definition: step('Version A') });
    expect((await admin.get(`/api/bots/flows/${id}/ab`)).body.data.running).toBe(false);
    expect((await admin.put(`/api/bots/flows/${id}/ab`, { definition: step('Version B'), split: 2 })).status).toBe(400);
    expect((await t1.put(`/api/bots/flows/${id}/ab`, { definition: step('Version B'), split: 50 })).status).toBe(403);
    expect((await admin.put(`/api/bots/flows/${id}/ab`, { definition: step('Version B'), split: 50 })).status).toBe(200);
    const got: Record<string, number> = { 'Version A': 0, 'Version B': 0 };
    for (let i = 0; i < 24; i++) { const d = mobile().slice(0, 10); await wa(d, kw); got[textOf(msgs(d).at(-1))]!++; await wa(d, kw); expect(textOf(msgs(d).at(-1))).toBe(textOf(msgs(d).at(-2))); }   // the same person keeps their version
    expect(got['Version A']).toBeGreaterThan(0); expect(got['Version B']).toBeGreaterThan(0);
    const r = (await admin.get(`/api/bots/flows/${id}/ab`)).body.data;
    expect(r.running).toBe(true); expect(r.metric).toBe('finish'); expect(r.variants.A.started + r.variants.B.started).toBe(24);
    expect(r.variants.A.finished).toBe(r.variants.A.started); expect(r.verdict.confident).toBe(false);
    expect((await admin.post(`/api/bots/flows/${id}/ab/winner`, { variant: 'B' })).status).toBe(200);
    const f = (await admin.get(`/api/bots/flows/${id}`)).body.data; expect(f.definition.steps[0].text).toBe('Version B'); expect(f.ab_split).toBe(0);
    expect((await admin.get(`/api/bots/flows/${id}/versions`)).body.data.versions[0].note).toBe('Before A/B winner');
    expect((await admin.post(`/api/bots/flows/${id}/ab/winner`, { variant: 'A' })).status).toBe(409);
    const d = mobile().slice(0, 10); await wa(d, kw); expect(textOf(msgs(d).at(-1))).toBe('Version B');
  });
});

describe('bots started by staff', () => {
  it('runs a staff-only bot for one person while the chat window is open', async () => {
    const id = await bot({ name: 'Survey', trigger_type: 'manual', keywords: [], definition: { steps: [{ id: 'q', type: 'buttons', text: 'How was the class?', options: [{ label: 'Great', next: 't' }, { label: 'Okay', next: 't' }] }, { id: 't', type: 'end', text: 'Thanks for telling us!' }] } });
    const d = mobile().slice(0, 10); const p = enc(`+91${d}`);
    await wa(d, 'Survey');                                           // the keyword does not start a manual bot
    expect(msgs(d).map(textOf)).not.toContain('How was the class?');
    await admin.post(`/api/bots/inbox/${p}/pause`, { hours: 24 });
    expect((await t1.post(`/api/bots/inbox/${p}/run-bot`, { flow_id: id })).status).toBe(403);
    const r = await admin.post(`/api/bots/inbox/${p}/run-bot`, { flow_id: id }); expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(textOf(msgs(d).at(-1))).toBe('How was the class?');
    await wa(d, 'Great'); expect(textOf(msgs(d).at(-1))).toBe('Thanks for telling us!');      // the pause was lifted so the bot hears the answer
    const off = (await admin.post('/api/bots/flows', { name: 'Off', trigger_type: 'manual', keywords: [], definition: step('x') })).body.data.id;
    expect((await admin.post(`/api/bots/inbox/${p}/run-bot`, { flow_id: off })).body.error.code).toBe('NOT_ACTIVE');
    await exec(`UPDATE wa_contacts SET last_in_at = DATE_SUB(NOW(3), INTERVAL 2 DAY) WHERE org_id = $1 AND phone = $2`, [w.orgId, `+91${d}`]);
    expect((await admin.post(`/api/bots/inbox/${p}/run-bot`, { flow_id: id })).body.error.code).toBe('WINDOW_CLOSED');
    expect((await other.admin.post(`/api/bots/inbox/${p}/run-bot`, { flow_id: id })).status).toBe(404);
    expect(await queryOne(`SELECT 1 AS x FROM audit_logs WHERE action = 'bot.started_by_staff' AND entity_id = $1`, [id])).toBeTruthy();
  });
});
