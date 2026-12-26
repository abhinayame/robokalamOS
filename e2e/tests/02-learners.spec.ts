import { test, expect } from '@playwright/test';
import { loginAs } from '../helpers/login';

// TEST FILE 02 — the learner list and its search box.

test.beforeEach(async ({ page }) => { await loginAs(page, 'admin'); });

test('the learner list shows the demo learners', async ({ page }) => {
  await page.goto('/learners');
  await expect(page.getByText('Aarav Kumar').first()).toBeVisible();
});

test('searching by name finds the learner', async ({ page }) => {
  await page.goto('/learners');
  await page.getByPlaceholder('Search name, ID, mobile, email or parent…').fill('Aarav');
  await expect(page.getByText('Aarav Kumar').first()).toBeVisible();
  await expect(page.getByText('Ananya Iyer')).toHaveCount(0);               // someone else must disappear
});
