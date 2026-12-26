import { test, expect } from '@playwright/test';
import path from 'node:path';
import { loginAs } from '../helpers/login';

// TEST FILE 04 — a photo uploaded while writing a WhatsApp template shows in the phone preview.
// The test cancels at the end: nothing is sent to Meta.

test('uploaded header photo appears in the template preview', async ({ page }) => {
  await loginAs(page, 'admin');
  await page.goto('/engage/templates');
  await page.getByRole('button', { name: /New template/ }).first().click();
  const form = page.getByRole('dialog');

  await form.locator('select').filter({ has: page.locator('option[value=IMAGE]') }).selectOption('IMAGE');
  await form.locator('input[type=file]').setInputFiles(path.join(__dirname, '..', 'fixtures', 'sample-photo.png'));
  await form.locator('textarea').first().fill('Hi {{1}}, our robotics open day is this Sunday at 11 am.');

  const preview = form.locator('.tp-editor-preview');
  await expect(preview.getByRole('img', { name: 'Header photo' })).toBeVisible();
  await expect(preview.getByText('our robotics open day is this Sunday')).toBeVisible();

  await form.getByRole('button', { name: 'Cancel' }).click();               // leave without submitting to Meta
});
