import crypto from 'node:crypto';

// Pretends to be Meta: posts a signed WhatsApp webhook to the local server, the way a parent's message arrives.
// The server must run with the same META_APP_SECRET (put META_APP_SECRET=local-test-secret-123 in server/.env).
const SECRET = process.env.META_APP_SECRET ?? 'local-test-secret-123';
const API_URL = process.env.API_URL ?? 'http://localhost:4000';
const DEMO_NUMBER_ID = '100000000000001';   // the demo test number added by seed:demo

/** A new pretend parent number for each test, so tests never see each other's chats. */
export const newParentNumber = () => `9198${String(Date.now()).slice(-8)}`;

/** Sends one incoming WhatsApp message. `message` is the part Meta sends, e.g. { type: 'text', text: { body: 'Hi' } }. */
export async function receiveWhatsApp(from: string, message: Record<string, unknown>, name = 'Test Parent') {
  const raw = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'test', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '910000000000', phone_number_id: DEMO_NUMBER_ID },
      contacts: [{ profile: { name }, wa_id: from }],
      messages: [{ from, id: `wamid.test.${Date.now()}.${Math.random().toString(36).slice(2)}`, timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
    } }] }],
  });
  const signature = 'sha256=' + crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
  const res = await fetch(`${API_URL}/api/webhooks/meta`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, body: raw });
  if (res.status !== 200) throw new Error(`Webhook was refused (${res.status}). Is META_APP_SECRET the same in server/.env and here?`);
}
