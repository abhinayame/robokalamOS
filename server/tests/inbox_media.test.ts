import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, newId, queryOne } from '../src/db/pool.js';
import { buildWorld, client, login, mobile, uniq, type World } from './helpers.js';
import { describeOther, parseMetaInbound, processInbound } from '../src/modules/comms/inbound.js';
import { setSessionSender, type SessionMessage } from '../src/modules/comms/aisensy.js';
import { mediaTokenFor, setMediaFetcher } from '../src/modules/bots/media.js';
import { send, templateLogMessage } from '../src/modules/bots/runtime.js';
import { runWithCtx } from '../src/modules/engage/context.js';
import { seal } from '../src/modules/engage/secrets.js';

/** Photos, videos and documents in the team inbox: received and sent, template headers, and messages that are not text or a file. */
let w: World; let connId = '';
const sent: { to: string; m: SessionMessage }[] = [];
const files: Record<string, { data: Buffer; mime: string } | null> = { 'pic-ok': { data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]), mime: 'image/jpeg' } };
const asked: { id: string; conn: string | null | undefined }[] = [];
const enc = encodeURIComponent;
const wa = (digits: string, extra: Record<string, unknown>) => processInbound([{ providerId: `wamid.${uniq()}`, phone: `91${digits}`, text: '', replyId: null, name: 'Asha', orgId: w.orgId, ...extra } as any]);
const thread = async (digits: string) => (await w.admin.get(`/api/bots/inbox/${enc(`+91${digits}`)}`)).body.data.messages as any[];

beforeAll(async () => {
  setSessionSender(async (to, m) => { sent.push({ to, m }); return { ok: true, providerId: `wamid.out.${uniq()}` }; });
  setMediaFetcher(async (id, conn) => { asked.push({ id, conn }); return files[id] ?? null; });
  w = await buildWorld();
  await w.admin.put('/api/demo/settings', { enabled: true });
  connId = newId();
  await exec(`INSERT INTO wa_connections (id, org_id, provider, label, phone_number_id, waba_id, token_enc, status) VALUES ($1,$2,'meta','Main',$3,'555000111',$4,'connected')`, [connId, w.orgId, `77${Date.now()}`.slice(0, 15), seal('EAAG-connection-token-123')]);
});
afterAll(async () => { setSessionSender(null); setMediaFetcher(null); await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE id = $1`, [connId]); });

describe('messages that are not text or a file', () => {
  it('says what they are instead of a bare [media], and keeps them for the team', () => {
    const got = parseMetaInbound({ entry: [{ changes: [{ value: { messages: [
      { from: '919000000002', id: 'wamid.u', type: 'unsupported', errors: [{ code: 131051, title: 'Message type unknown' }] },
      { from: '919000000002', id: 'wamid.l', type: 'location', location: { latitude: 17.385, longitude: 78.4867, name: 'Abhyas School', address: 'Miryalaguda' } },
      { from: '919000000002', id: 'wamid.c', type: 'contacts', contacts: [{ name: { formatted_name: 'Ravi Kumar' }, phones: [{ phone: '+91 98480 22338' }] }] },
      { from: '919000000002', id: 'wamid.r', type: 'reaction', reaction: { message_id: 'wamid.x', emoji: '👍' } },
      { from: '919000000002', id: 'wamid.i', type: 'image', image: { id: 'pic-ok', mime_type: 'image/jpeg' } },
    ] } }] }] });
    expect(got[0]).toMatchObject({ teamOnly: true, media: null }); expect(got[0]!.text).toMatch(/^⚠️ WhatsApp did not pass this message on to the app \(Message type unknown\)/);
    expect(got[1]!.text).toBe('📍 Location: Abhyas School, Miryalaguda\nhttps://maps.google.com/?q=17.385,78.4867');
    expect(got[2]!.text).toBe('👤 Shared contact: Ravi Kumar +91 98480 22338');
    expect(got[3]!.text).toBe('Reacted 👍 to a message');
    expect(got[4]!.teamOnly).toBeUndefined(); expect(got[4]!.text).toBe('📷 Photo');
    expect(got.slice(0, 4).every((m) => m.text !== '[media]')).toBe(true);
    expect(describeOther({ type: 'sticker_pack' })).toMatch(/\(type: sticker_pack\)/);
  });
  it('shows them in the inbox and the bots stay quiet', async () => {
    const d = mobile().slice(0, 10); const before = sent.length;
    await wa(d, { text: describeOther({ type: 'unsupported' }), teamOnly: true });
    const ins = (await thread(d)).filter((m) => m.direction === 'in');
    expect(ins.at(-1)!.body).toMatch(/^⚠️ WhatsApp did not pass this message on/);
    expect(sent.filter((x) => x.to === `+91${d}`).length).toBe(0); expect(sent.length).toBe(before);
  });
});

describe('photos people send', () => {
  it('downloads with the number\'s own connection token, not only the server token', async () => {
    expect(await mediaTokenFor(connId)).toBe('EAAG-connection-token-123');
    const saved = env.META_WA_TOKEN; (env as any).META_WA_TOKEN = 'server-token';
    try { expect(await mediaTokenFor(null)).toBe('server-token'); expect(await mediaTokenFor(newId())).toBe('server-token'); } finally { (env as any).META_WA_TOKEN = saved; }
    const d = mobile().slice(0, 10);
    await wa(d, { connectionId: connId, media: { kind: 'image', id: 'pic-ok', mime: 'image/jpeg' } });
    expect(asked.at(-1)).toEqual({ id: 'pic-ok', conn: connId });
    const img = (await thread(d)).find((m) => m.media_kind === 'image');
    expect(img).toMatchObject({ body: '📷 Photo', media_status: 'stored' });
    const pic = await w.admin.get(`/api/bots/inbox/media/${img.media_id}`); expect(pic.status).toBe(200); expect(pic.headers['content-type']).toBe('image/jpeg');
  });
  it('a failed download can be tried again', async () => {
    const d = mobile().slice(0, 10); const id = `pic-late-${uniq()}`;
    files[id] = null;
    await wa(d, { connectionId: connId, media: { kind: 'image', id, mime: 'image/jpeg' } });
    const m = (await thread(d)).find((x) => x.media_kind === 'image');
    expect(m).toMatchObject({ media_status: 'failed' }); expect(Number(m.media_retry)).toBe(1);
    expect((await w.admin.get(`/api/bots/inbox/media/${m.media_id}`)).status).toBe(404);
    const no = await w.admin.post(`/api/bots/inbox/media/${m.media_id}/retry`); expect(no.status).toBe(409); expect(no.body.error.code).toBe('MEDIA_UNAVAILABLE');
    files[id] = { data: Buffer.from([0xff, 0xd8, 0xff, 1]), mime: 'image/jpeg' };
    const yes = await w.admin.post(`/api/bots/inbox/media/${m.media_id}/retry`); expect(yes.status).toBe(200); expect(yes.body.data.status).toBe('stored');
    expect(asked.at(-1)).toEqual({ id, conn: connId });
    expect((await w.admin.get(`/api/bots/inbox/media/${m.media_id}`)).status).toBe(200);
    expect((await client(await login(w.teachers.t1.email)).post(`/api/bots/inbox/media/${m.media_id}/retry`)).status).toBe(403);   // only people who handle chats
  });
});

describe('what the team and the bots send', () => {
  it('keeps the photo / video / document link with the message so the chat shows it', async () => {
    const d = mobile().slice(0, 10); const phone = `+91${d}`;
    await wa(d, { text: 'hi' });
    await runWithCtx({ orgId: w.orgId }, () => send(phone, { type: 'media', kind: 'image', url: 'https://cdn.example.com/poster.jpg', caption: 'Our weekend workshop' }, { orgId: w.orgId }));
    await runWithCtx({ orgId: w.orgId }, () => send(phone, { type: 'media', kind: 'document', url: 'https://cdn.example.com/brochure.pdf', filename: 'brochure.pdf' }, { orgId: w.orgId }));
    const outs = (await thread(d)).filter((m) => m.direction === 'out' && m.media_url);
    expect(outs.map((m) => [m.media_type, m.media_url, m.body])).toEqual([['image', 'https://cdn.example.com/poster.jpg', 'Our weekend workshop'], ['document', 'https://cdn.example.com/brochure.pdf', '📄 brochure.pdf']]);
    expect(outs.every((m) => !/^\[image\]|^\[document\]/.test(m.body))).toBe(true);
  });
  it('logs a template as its text with the values filled in, and its header photo', () => {
    const t = { name: 'workshop_invite', variable_names: ['school', 'date'], components: JSON.stringify([{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Dear {{1}}, our workshop is on {{2}}.' }]) };
    expect(templateLogMessage(t, ['Abhyas School', '5 Jan'], { headerUrl: 'https://cdn.example.com/poster.jpg' }))
      .toEqual({ type: 'media', kind: 'image', url: 'https://cdn.example.com/poster.jpg', caption: '[template: workshop_invite]\nDear Abhyas School, our workshop is on 5 Jan.' });
    const named = { name: 'n', variable_names: ['parent_name'], components: [{ type: 'HEADER', format: 'TEXT', text: 'Hello {{parent_name}}' }, { type: 'BODY', text: 'Hi {{parent_name}}, fees are due.' }] };
    expect(templateLogMessage(named, ['Kavya'], { label: 'campaign "Fees" · template: n' })).toEqual({ type: 'text', text: '[campaign "Fees" · template: n]\n*Hello Kavya*\nHi Kavya, fees are due.' });
    expect(templateLogMessage({ name: 'old' }, ['a', 'b'])).toEqual({ type: 'text', text: '[template: old]\na · b' });
    expect(templateLogMessage(t, ['x', 'y'], { headerUrl: 'http://not-https.example/p.jpg' }).type).toBe('text');
  });
});
