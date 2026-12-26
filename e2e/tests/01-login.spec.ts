import { test, expect } from '@playwright/test';
import { loginAs, USERS } from '../helpers/login';

// TEST FILE 01 — signing in. Read this one first: every other test starts the same way.

test('admin can sign in and sees the dashboard', async ({ page }) => {
  await loginAs(page, 'admin');                                              // 1. do what a person does
  await expect(page.getByRole('link', { name: 'Dashboard' })).toBeVisible(); // 2. check what they should see
  await expect(page.getByText('Demo Admin').first()).toBeVisible();
});

test('a wrong password is refused with a clear message', async ({ page }) => {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(USERS.admin);
  await page.locator('input[type=password]').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Incorrect email or password.');
  await expect(page).toHaveURL(/\/login/);                                    // still on the sign-in page
});
