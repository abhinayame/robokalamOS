import { test, expect } from '@playwright/test';
import { loginAs, api } from '../helpers/login';

// TEST FILE 05 — people only reach what their role allows. Bugs here are the most serious kind.

test('a learner cannot open the learner list', async ({ page }) => {
  await loginAs(page, 'learner');
  await page.goto('/learners');
  await expect(page.getByText('Your role does not include this area.')).toBeVisible();
  await expect(page.getByText('Ananya Iyer')).toHaveCount(0);
});

test('a learner is refused by the API too, not only hidden on screen', async ({ page }) => {
  await loginAs(page, 'learner');
  const res = await api(page, 'GET', '/api/learners');
  expect(res.status).toBe(403);
});
