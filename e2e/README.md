# Browser tests (Playwright)

Tests for Robokalam OS that open a real Chrome window, click through the screens and check what appears.
They run against a **local copy** of the app with demo data, never the live site.

```bash
# app running first: npm run dev:server and npm run dev:web (see the main README)
cd e2e
npm install
npx playwright install chromium
npm test              # all tests, browser hidden
npm run test:headed   # watch Chrome do the steps
npm run test:ui       # step through a test
npm run report        # HTML report of the last run
npm run codegen       # record a new test by clicking
```

`server/.env` needs, for these tests: `LOGIN_RATE_LIMIT_MAX=1000`, `RATE_LIMIT_MAX=100000` and
`META_APP_SECRET=local-test-secret-123` (the inbox tests send pretend WhatsApp messages signed with it).
The demo data must come from `npm run seed:demo -w server`; it includes a pretend WhatsApp number that sends nothing.

| File | Checks |
| --- | --- |
| `tests/01-login.spec.ts` | sign in; wrong password refused |
| `tests/02-learners.spec.ts` | learner list and search |
| `tests/03-inbox-media.spec.ts` | parent messages (location, reaction, unsupported, photo) readable in the Team inbox |
| `tests/04-template-preview.spec.ts` | uploaded header photo shows in the template preview |
| `tests/05-permissions.spec.ts` | a learner can't see the learner list, on screen or through the API |

Settings: `BASE_URL` (default `http://localhost:5173`), `API_URL` for the pretend webhooks (default `http://localhost:4000`).
New test files: `tests/NN-feature.spec.ts`, one idea per test, always with an `expect`.
