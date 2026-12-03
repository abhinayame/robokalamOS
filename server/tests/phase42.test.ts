import crypto from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { exec, query, queryOne } from '../src/db/pool.js';
import { app, buildWorld, client, login, uniq, type World } from './helpers.js';
import { setLlmTransport, type LlmCall } from '../src/lib/llm.js';
import { chunk, docxText, htmlText, pdfText } from '../src/lib/doctext.js';
import { detectLanguage, ungroundedNumbers } from '../src/modules/engage/agents.js';

/** Phase 42: AI agents (grounded answers from the knowledge base, hand-over rules, languages, metering, limits, keys, ingestion, isolation). */
let srv: http.Server; let w: World; let other: World; let conn: any; let pnid = '';
const sends: any[] = []; const asked: LlmCall<any>[] = [];
type Reply = { answerable: boolean; answer: string; confidence: number; citations: number[] };
let reply: (c: LlmCall<any>) => Reply | 'error' | 'refuse' = () => ({ answerable: false, answer: '', confidence: 0, citations: [] });
const SECRET = 'agent-secret-1234567890';
beforeAll(async () => {
  process.env.OUTBOUND_ALLOW_LOCAL = '1';
  srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const send = (s: number, j: unknown, type = 'application/json') => { res.writeHead(s, { 'Content-Type': type }); res.end(typeof j === 'string' ? j : JSON.stringify(j)); };
      const path = new URL(req.url!, 'http://x').pathname;
      if (path === '/page') return send(200, '<html><head><title>Robo Academy timings</title><script>var x=1</script></head><body><nav>Home</nav><h1>Timings</h1><p>The centre is open Monday to Saturday, 10 am to 7 pm. Sunday is closed.</p></body></html>', 'text/html');
      const p = path.split('/').slice(2);
      if (p[0] === 'debug_token') return send(200, { data: { expires_at: 0 } });
      if (p[1] === 'subscribed_apps') return send(200, req.method === 'GET' ? { data: [{ whatsapp_business_api_data: { id: '1' } }] } : { success: true });
      if (p[1] === 'messages') { sends.push(JSON.parse(b)); return send(200, { messages: [{ id: `wamid.ai.${sends.length}` }] }); }
      if (p.length === 1) return send(200, { display_phone_number: '+91 90000 44444', verified_name: 'Robo Academy', quality_rating: 'GREEN', messaging_limit_tier: 'TIER_1K', name_status: 'APPROVED' });
      send(404, {});
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  (env as any).META_API_BASE = `http://127.0.0.1:${(srv.address() as any).port}`;
  setLlmTransport(async (c) => {
    asked.push(c); const r = reply(c);
    if (r === 'error') return { data: null, usage: { input: 0, output: 0 }, ms: 3, error: 'Claude answered 500.' };
    if (r === 'refuse') return { data: null, usage: { input: 50, output: 0 }, ms: 3, refused: true };
    return { data: c.schema.parse(r), usage: { input: 812, output: 64 }, ms: 9 };
  });
  w = await buildWorld(); other = await buildWorld();
  token = await login(w.adminEmail); teacher = client(await login(w.teachers.t1.email), w.orgId);
  pnid = String(7_000_000 + Math.floor(Math.random() * 2e6)) + String(Date.now()).slice(-5);
  const c = await w.admin.post('/api/engage/connections', { label: 'Admissions', waba_id: '777000444', phone_number_id: pnid, token: `EAAG${'e'.repeat(40)}`, app_secret: SECRET });
  if (c.status !== 201) throw new Error(JSON.stringify(c.body)); conn = c.body.data;
  await w.admin.put('/api/engage/ai-keys', { provider: 'claude', key: 'sk-ant-test-key-abcdef123456' });
});
afterAll(async () => {
  setLlmTransport(null); srv.close(); delete process.env.OUTBOUND_ALLOW_LOCAL;
  await exec(`UPDATE ai_agents SET active = FALSE WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]);
  await exec(`UPDATE wa_connections SET status = 'disconnected' WHERE org_id IN ($1,$2)`, [w.orgId, other.orgId]);
});

const sign = (raw: string) => `sha256=${crypto.createHmac('sha256', SECRET).update(raw).digest('hex')}`;
async function inbound(from: string, text: string) {
  const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: { metadata: { phone_number_id: pnid }, contacts: [{ wa_id: from, profile: { name: 'Kavya' } }], messages: [{ from, id: `wamid.in.${uniq()}`, type: 'text', text: { body: text } }] } }] }] });
  const r = await request(app).post(`/api/webhooks/meta/c/${conn.id}`).set('Content-Type', 'application/json').set('x-hub-signature-256', sign(raw)).send(raw);
  expect(r.status).toBe(200);
}
const phone = () => `9197${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
const sentTo = (to: string) => sends.filter((s) => s.to === to).map((s) => s.text?.body);
const passage = (c: LlmCall<any>, needle: string) => { const m = c.user.split(/\n\n(?=\[\d+\] )/).map((b) => /^\[(\d+)\] ([\s\S]*)$/.exec(b.replace(/^Knowledge excerpts:\n/, ''))).find((x) => x?.[2]!.includes(needle)); return m ? Number(m[1]) : 0; };
let token = ''; let teacher: ReturnType<typeof client>;
let agentId = '';

describe('knowledge base', () => {
  it('adds FAQs, text, web pages, PDF and Word files as searchable passages', async () => {
    const faq = await w.admin.post('/api/engage/ai-sources', { kind: 'faq', title: 'Fees FAQ', faqs: [
      { q: 'What is the fee for the Level 1 robotics course?', a: 'The Level 1 robotics course fee is Rs 12,000 for 12 weeks, payable in two instalments.' },
      { q: 'Do you offer a free demo class?', a: 'Yes, every new student can book one free 45 minute demo class.' }] });
    expect(faq.status, JSON.stringify(faq.body)).toBe(201); expect(faq.body.data.chunks).toBe(2);
    expect((await w.admin.post('/api/engage/ai-sources', { kind: 'text', title: 'Refunds', text: 'Refund policy: fees are refunded in full if you cancel within 7 days of the first class.' })).status).toBe(201);
    const page = await w.admin.post('/api/engage/ai-sources', { kind: 'url', url: `${(env as any).META_API_BASE}/page` });
    expect(page.status, JSON.stringify(page.body)).toBe(201);
    const pages = await w.admin.get('/api/engage/ai-sources');
    const url = pages.body.data.find((s: any) => s.kind === 'url'); expect(url.title).toBe('Robo Academy timings');
    const detail = await w.admin.get(`/api/engage/ai-sources/${url.id}`);
    expect(detail.body.data.passages[0].body).toContain('Monday to Saturday'); expect(detail.body.data.passages[0].body).not.toContain('var x');
    // a PDF (compressed content stream) and a Word file, uploaded as raw bytes
    const pdf = makePdf(['Batch timings', 'Weekend batches run on Saturday from 10 am to 12 noon.']);
    const up = await request(app).post('/api/engage/ai-sources/upload').query({ kind: 'pdf', title: 'Batches' }).set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/octet-stream').send(pdf);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const docx = makeDocx(['Kit policy', 'Every student gets a robotics kit on the first day.']);
    const up2 = await request(app).post('/api/engage/ai-sources/upload').query({ kind: 'docx', title: 'Kit' }).set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/octet-stream').send(docx);
    expect(up2.status, JSON.stringify(up2.body)).toBe(201);
    const kit = await queryOne(`SELECT body FROM kb_chunks WHERE source_id = $1`, [up2.body.data.id]); expect(kit.body).toContain('robotics kit on the first day');
    // unreadable files are refused with a reason, not stored
    const junk = await request(app).post('/api/engage/ai-sources/upload').query({ kind: 'pdf', title: 'Scan' }).set('Authorization', `Bearer ${token}`).set('Content-Type', 'application/octet-stream').send(Buffer.from(`%PDF-1.4\n${'x'.repeat(100)}`));
    expect(junk.status).toBe(400); expect(junk.body.error.message).toMatch(/No readable text/);
    expect((await w.admin.post('/api/engage/ai-sources', { kind: 'url', url: 'http://169.254.169.254/latest' })).status).toBe(400);
  });

  it('extracts text from documents and splits it into passages', () => {
    expect(pdfText(makePdf(['Hello world from a PDF file']))).toContain('Hello world from a PDF file');
    expect(docxText(makeDocx(['One', 'Two &amp; three']))).toBe('One\nTwo & three');
    expect(htmlText('<title>T</title><p>A&nbsp;b</p><style>x{}</style>')).toEqual({ title: 'T', text: 'A b' });
    const parts = chunk(Array.from({ length: 30 }, (_, i) => `Sentence number ${i} talks about robots and kits.`).join(' '), 300);
    expect(parts.length).toBeGreaterThan(3); expect(parts.every((p) => p.length <= 420)).toBe(true);
  });
});

describe('agents', () => {
  it('creates an agent for a number and allows one live agent per number', async () => {
    const r = await w.admin.post('/api/engage/ai-agents', { name: 'Admissions helper', connection_id: conn.id, provider: 'claude', model: 'claude-opus-5-5', languages: ['en', 'hi', 'te', 'ur'], confidence_threshold: 0.7, instructions: 'Friendly, short replies.', active: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201); agentId = r.body.data.id;
    const clash = await w.admin.post('/api/engage/ai-agents', { name: 'Second', connection_id: conn.id, model: 'claude-opus-5-5', languages: ['en'], active: true });
    expect(clash.status).toBe(409); expect(clash.body.error.code).toBe('AGENT_CLASH');
    expect((await w.admin.post('/api/engage/ai-agents', { name: 'Bad', connection_id: conn.id, model: 'claude opus', languages: ['en'] })).status).toBe(400);
    expect((await w.admin.post('/api/engage/ai-agents', { name: 'Theirs', connection_id: conn.id, model: 'm-1', languages: ['en'] }, )).status).toBe(201);   // inactive: fine
    expect((await other.admin.post('/api/engage/ai-agents', { name: 'Steal', connection_id: conn.id, model: 'm-1', languages: ['en'] })).status).toBe(400);
    const list = await w.admin.get('/api/engage/ai-agents');
    expect(list.body.data.find((a: any) => a.id === agentId)).toMatchObject({ active: true, key_ready: true, number_label: 'Admissions', languages: ['en', 'hi', 'te', 'ur'] });
  });

  it('answers a customer from the knowledge, citing the passage, and meters the call', async () => {
    reply = (c) => { const n = passage(c, 'Level 1 robotics course fee'); return { answerable: true, answer: 'The Level 1 course is Rs 12,000 for 12 weeks, in two instalments.', confidence: 0.92, citations: [n] }; };
    const from = phone(); await inbound(from, 'How much is the level 1 robotics course fee?');
    expect(sentTo(from)).toEqual(['The Level 1 course is Rs 12,000 for 12 weeks, in two instalments.']);
    const call = asked.at(-1)!;
    expect(call).toMatchObject({ provider: 'claude', model: 'claude-opus-5-5', apiKey: 'sk-ant-test-key-abcdef123456' });
    expect(call.system).toContain('Never invent'); expect(call.system).toContain('Friendly, short replies.'); expect(call.user).toContain('Reply in English');
    const u = await queryOne(`SELECT * FROM ai_usage WHERE agent_id = $1 ORDER BY id DESC LIMIT 1`, [agentId]);
    expect(u).toMatchObject({ kind: 'answer', outcome: 'answered', input_tokens: 812, output_tokens: 64, language: 'en', phone: `+${from}` });
    expect((await queryOne(`SELECT paused_until FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, `+${from}`])).paused_until).toBeNull();
  });

  it('hands the chat to a person when unsure, when the answer is not in the knowledge, or when a number is not grounded', async () => {
    const cases: [string, typeof reply, string][] = [
      ['Is there a discount for siblings on the fee?', () => ({ answerable: true, answer: 'Maybe, ask us.', confidence: 0.4, citations: [1] }), 'low_confidence'],
      ['Can you check if my fee payment went through?', () => ({ answerable: false, answer: '', confidence: 0.9, citations: [] }), 'not_in_knowledge'],
      ['What is the fee for the level 1 course?', () => ({ answerable: true, answer: 'It costs Rs 9,999 this month only.', confidence: 0.95, citations: [1] }), 'ungrounded'],
      ['Tell me the course fee please', () => ({ answerable: true, answer: 'Fees are listed on our page.', confidence: 0.9, citations: [] }), 'no_citation'],
      ['What is the fee?', () => 'refuse', 'refused'],
    ];
    for (const [q, r, why] of cases) {
      reply = r; const from = phone(); await inbound(from, q);
      expect(sentTo(from), why).toEqual(['Thanks for your message! Let me connect you with someone from our team who can help. They will reply here shortly.']);
      expect((await queryOne(`SELECT paused_until FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [w.orgId, `+${from}`])).paused_until, why).toBeTruthy();
      expect((await queryOne(`SELECT outcome, reason FROM ai_usage WHERE agent_id = $1 AND phone = $2`, [agentId, `+${from}`])), why).toMatchObject({ outcome: 'handover', reason: why });
    }
    // nothing in the knowledge matches: no AI call at all
    const before = asked.length; const from = phone(); await inbound(from, 'xylophone zebra quasar');
    expect(asked.length).toBe(before); expect((await queryOne(`SELECT reason FROM ai_usage WHERE phone = $1`, [`+${from}`])).reason).toBe('not_in_knowledge');
    // a provider failure leaves the chat to the normal flow (no hand-over message, no pause)
    reply = () => 'error'; const f2 = phone(); await inbound(f2, 'What is the fee for level 1?');
    expect(sentTo(f2)).toEqual([]); expect((await queryOne(`SELECT outcome, reason FROM ai_usage WHERE phone = $1`, [`+${f2}`]))).toMatchObject({ outcome: 'error', reason: 'provider_error' });
  });

  it('replies in the customer\'s language (Hindi, Telugu, Urdu) and hands over in that language too', async () => {
    expect([detectLanguage('फीस कितनी है?'), detectLanguage('ఫీజు ఎంత?'), detectLanguage('فیس کتنی ہے؟'), detectLanguage('fees kitni hai?')]).toEqual(['hi', 'te', 'ur', 'en']);
    await w.admin.post('/api/engage/ai-sources', { kind: 'text', title: 'हिंदी', text: 'लेवल 1 रोबोटिक्स कोर्स की फीस 12,000 रुपये है और यह 12 सप्ताह का है।' });
    reply = (c) => ({ answerable: true, answer: 'लेवल 1 कोर्स की फीस 12,000 रुपये है।', confidence: 0.9, citations: [passage(c, 'फीस') || 1] });
    const from = phone(); await inbound(from, 'रोबोटिक्स कोर्स की फीस कितनी है?');
    expect(asked.at(-1)!.user).toContain('Reply in Hindi'); expect(sentTo(from)).toEqual(['लेवल 1 कोर्स की फीस 12,000 रुपये है।']);
    reply = () => ({ answerable: false, answer: '', confidence: 0, citations: [] });
    const f2 = phone(); await inbound(f2, 'రోబోటిక్స్ course fee ఎంత? ఫీజు వివరాలు చెప్పండి');
    expect(sentTo(f2)[0]).toContain('మా టీమ్');
    // a language the agent does not offer falls back to its first language
    await w.admin.put(`/api/engage/ai-agents/${agentId}`, { name: 'Admissions helper', connection_id: conn.id, model: 'claude-opus-5-5', languages: ['en'], active: true });
    reply = (c) => ({ answerable: true, answer: 'The fee is Rs 12,000.', confidence: 0.9, citations: [passage(c, 'Level 1 robotics course fee') || 1] });
    const f3 = phone(); await inbound(f3, 'لیول 1 robotics course fee کتنی ہے؟ فیس بتائیں');
    expect(asked.at(-1)!.user).toContain('Reply in English');
  });

  it('enforces the monthly answer limit, and test questions do not send or count towards it', async () => {
    const t = await w.admin.post(`/api/engage/ai-agents/${agentId}/test`, { question: 'What is the Level 1 course fee?' });
    expect(t.status).toBe(200); expect(t.body.data).toMatchObject({ outcome: 'answered', answer: 'The fee is Rs 12,000.' });
    expect(t.body.data.citations[0].body).toContain('Rs 12,000');
    const used = Number((await queryOne(`SELECT COUNT(*) AS n FROM ai_usage WHERE agent_id = $1 AND kind = 'answer' AND created_at >= DATE_FORMAT(NOW(), '%Y-%m-01')`, [agentId])).n);
    await w.admin.put(`/api/engage/ai-agents/${agentId}`, { name: 'Admissions helper', connection_id: conn.id, model: 'claude-opus-5-5', languages: ['en'], active: true, monthly_answer_limit: used });
    const before = asked.length; const from = phone(); await inbound(from, 'What is the Level 1 course fee?');
    expect(asked.length).toBe(before); expect((await queryOne(`SELECT reason FROM ai_usage WHERE phone = $1`, [`+${from}`])).reason).toBe('limit');
    const usage = await w.admin.get('/api/engage/ai-usage');
    expect(usage.body.data.total.calls).toBeGreaterThanOrEqual(10); expect(usage.body.data.total.input_tokens).toBeGreaterThan(0);
    expect(usage.body.data.rows.some((r: any) => r.kind === 'test')).toBe(true);
    expect(usage.body.data.recent[0].phone).toMatch(/•+\d{4}$/);
    await w.admin.put(`/api/engage/ai-agents/${agentId}`, { name: 'Admissions helper', connection_id: conn.id, model: 'claude-opus-5-5', languages: ['en'], active: true });
  });

  it('checks every number in an answer against the cited passages', () => {
    expect(ungroundedNumbers('Rs 12,000 for 12 weeks', ['fee is Rs 12,000 for 12 weeks'])).toEqual([]);
    expect(ungroundedNumbers('Rs 12000 now', ['fee is Rs 12,000'])).toEqual([]);
    expect(ungroundedNumbers('Rs 9,999 now', ['fee is Rs 12,000'])).toEqual(['9999']);
    expect(ungroundedNumbers('Call 98765 43210', ['call us'])).toEqual(['98765', '43210']);
  });
});

describe('keys and access', () => {
  it('never returns keys, only a hint; other organizations and teachers cannot see or change anything', async () => {
    const k = await w.admin.get('/api/engage/ai-keys');
    expect(JSON.stringify(k.body)).not.toContain('sk-ant-test-key-abcdef123456');
    expect(k.body.data.find((x: any) => x.provider === 'claude')).toMatchObject({ source: 'organization', hint: expect.stringContaining('3456') });
    const row = await queryOne(`SELECT key_enc FROM ai_provider_keys WHERE org_id = $1`, [w.orgId]); expect(row.key_enc).not.toContain('sk-ant');
    expect((await other.admin.get(`/api/engage/ai-agents/${agentId}`)).status).toBe(404);
    expect((await other.admin.get('/api/engage/ai-sources')).body.data).toEqual([]);
    const src = (await w.admin.get('/api/engage/ai-sources')).body.data[0];
    expect((await other.admin.del(`/api/engage/ai-sources/${src.id}`)).status).toBe(404);
    expect((await teacher.put('/api/engage/ai-keys', { provider: 'openai', key: 'sk-teacher-0000000000' })).status).toBe(403);
    expect((await teacher.post('/api/engage/ai-agents', { name: 'T', model: 'm-1', languages: ['en'] })).status).toBe(403);
    // an agent in use cannot be deleted; deleting a source removes its passages
    expect((await w.admin.del(`/api/engage/ai-agents/${agentId}`)).status).toBe(409);
    expect((await w.admin.del(`/api/engage/ai-sources/${src.id}`)).status).toBe(200);
    expect(await query(`SELECT id FROM kb_chunks WHERE source_id = $1`, [src.id])).toEqual([]);
    // other organizations' knowledge is never retrieved
    await other.admin.post('/api/engage/ai-sources', { kind: 'text', title: 'Theirs', text: 'Secret pricing: the Level 1 robotics course fee is Rs 1 for insiders only.' });
    reply = (c) => { expect(c.user).not.toContain('insiders'); return { answerable: false, answer: '', confidence: 0, citations: [] }; };
    await w.admin.post(`/api/engage/ai-agents/${agentId}/test`, { question: 'Level 1 robotics course fee?' });
  });
});

// ------------------------------------------------------------------ tiny document builders
function makePdf(lines: string[]) {
  const content = `BT /F1 12 Tf 50 750 Td ${lines.map((l, i) => `${i ? '0 -16 Td ' : ''}(${l.replace(/[()\\]/g, '\\$&')}) Tj`).join(' ')} ET`;
  const z = zlib.deflateSync(Buffer.from(content, 'latin1'));
  return Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n4 0 obj << /Length ${z.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), z, Buffer.from('\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF', 'latin1')]);
}
function makeDocx(paras: string[]) {
  const xml = Buffer.from(`<?xml version="1.0"?><w:document><w:body>${paras.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`, 'utf8');
  const name = Buffer.from('word/document.xml'); const data = zlib.deflateRawSync(xml); const crc = 0;
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(xml.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(xml.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const cdOff = local.length + name.length + data.length; const cd = Buffer.concat([central, name]);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([local, name, data, cd, eocd]);
}
