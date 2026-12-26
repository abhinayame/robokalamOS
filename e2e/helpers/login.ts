import { expect, type Page } from '@playwright/test';

// Demo accounts made by `npm run seed:demo -w server` (local copy only).
export const USERS = {
  admin: 'admin@demo.robokalam.test',
  teacher: 'teacher1@demo.robokalam.test',
  learner: 'aarav@demo.robokalam.test',
  parent: 'parent@demo.robokalam.test',
} as const;
export const PASSWORD = 'Demo-Pass-12345';

/** Opens the sign-in page, signs in and waits until the app has left the sign-in page. */
export async function loginAs(page: Page, who: keyof typeof USERS) {
  await page.goto('/login');
  await page.locator('input[type=email]').fill(USERS[who]);
  await page.locator('input[type=password]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** Calls the app's API from inside the signed-in browser (it carries the sign-in cookie and the CSRF token). */
export async function api(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(async ({ method, path, body }) => {
    const csrf = document.cookie.split('; ').find((c) => c.startsWith('rk_csrf='))?.split('=')[1] ?? '';
    const res = await fetch(path, { method, credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  }, { method, path, body });
}
