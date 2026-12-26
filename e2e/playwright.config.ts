import { defineConfig, devices } from '@playwright/test';

// Where the app runs. Default: the Vite dev site (npm run dev:web). Change with BASE_URL=http://localhost:4000
const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173';

// Safety: these tests create chats, templates and bots. Never point them at the live site.
if (/robokalam\.(in|com)/i.test(BASE_URL)) throw new Error(`Refusing to run tests against ${BASE_URL}. Use your local copy.`);

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,                    // one test at a time: easier to follow while learning
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    viewport: { width: 1400, height: 900 },
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } } }],
});
