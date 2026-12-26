import { test, expect } from '@playwright/test';
import { loginAs } from '../helpers/login';
import { newParentNumber, receiveWhatsApp } from '../helpers/whatsapp';

// TEST FILE 03 — what a parent sends on WhatsApp must be readable in the Team inbox (never a bare "[media]").
// Uses a pretend webhook from "Meta" (helpers/whatsapp.ts). Needs META_APP_SECRET in server/.env.

test('text, location, reaction and unsupported messages are readable', async ({ page }) => {
  const from = newParentNumber();
  await receiveWhatsApp(from, { type: 'text', text: { body: 'Hi, sending our location' } });
  await receiveWhatsApp(from, { type: 'location', location: { latitude: 17.4401, longitude: 78.3489, name: 'Kukatpally', address: 'Hyderabad' } });
  await receiveWhatsApp(from, { type: 'reaction', reaction: { message_id: 'wamid.x', emoji: '👍' } });
  await receiveWhatsApp(from, { type: 'unsupported', errors: [{ code: 131051, title: 'Message type unknown' }] });

  await loginAs(page, 'admin');
  await page.goto(`/bots/inbox?c=${encodeURIComponent('+' + from)}`);
  const chat = page.locator('.rk-thread');
  await expect(chat.getByText('Hi, sending our location')).toBeVisible();
  await expect(chat.getByText('Location: Kukatpally, Hyderabad')).toBeVisible();
  await expect(chat.getByText('Reacted 👍 to a message')).toBeVisible();
  await expect(chat.getByText(/WhatsApp did not pass this message on/)).toBeVisible();
  await expect(chat.getByText('[media]', { exact: true })).toHaveCount(0);
});

test('a photo that cannot be downloaded offers "Try again"', async ({ page }) => {
  // The demo number has no real Meta key, so the download fails on purpose.
  const from = newParentNumber();
  await receiveWhatsApp(from, { type: 'image', image: { id: 'meta-media-123', mime_type: 'image/jpeg', caption: 'Fee receipt' } });
  await loginAs(page, 'admin');
  await page.goto(`/bots/inbox?c=${encodeURIComponent('+' + from)}`);
  const chat = page.locator('.rk-thread');
  await expect(chat.getByText(/could not be downloaded/)).toBeVisible({ timeout: 30_000 });
  await expect(chat.getByRole('button', { name: /Try again/ })).toBeVisible();
});
