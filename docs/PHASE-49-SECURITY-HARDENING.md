# Phase 49 — Security hardening

Fixes for four findings from the security review. No feature is removed and no existing record is changed. One migration adds two nullable columns.

## 1. Outbound calls cannot reach the private network (`server/src/lib/outbound.ts`)

Bot and workflow "API request" steps, developer webhooks, store connections and AI knowledge-base web pages call addresses entered by users.

- **Before:** the private-network check compared address text. An IPv4 address written in IPv6 form, such as `https://[::ffff:127.0.0.1]/` (which the URL parser turns into `::ffff:7f00:1`), passed the check and connected to the server itself. The address was also looked up twice, once to check it and once to connect, so a name could answer with a public address for the check and a private one for the connection (DNS rebinding).
- **Now:**
  - Addresses are checked with Node's `net.BlockList`, which understands every IPv6 spelling of an IPv4 address. Besides the standard private, loopback, link-local and multicast ranges, the list now also blocks benchmarking addresses (198.18/15), documentation and reserved ranges, NAT64 (`64:ff9b::/96`), 6to4, Teredo, and site-local IPv6. `*.localhost` names are refused too.
  - Calls are made with `http`/`https.request` and a `lookup` hook, so the address actually used for the connection is checked again.
  - Redirects are still not followed, there is still a 10-second total timeout, and at most 256 KB of the answer is read.

## 2. The access token is no longer in sign-in answers by default (`server/src/modules/auth/routes.ts`)

The browser app signs in with httpOnly cookies and never read `access_token` from the JSON.

- **Login and WhatsApp-code sign-in:** the token is now in the body only when the request sends `X-Token-Delivery: body`. Scripts, Postman and future mobile apps use that header. The Postman collection sends it on its login requests.
- **Refresh:** the token comes back in the body only for clients that sent their refresh token in the body, not for cookie clients.
- **Why:** a script injected into a page can no longer lift a reusable bearer token out of a sign-in or refresh answer.

## 3. Refresh-token reuse signs the session out (migration `055_refresh_reuse.sql`)

- **What's stored:** each session keeps the refresh token it last replaced (`prev_refresh_hash`) and when (`rotated_at`).
- **Within 30 seconds of the rotation:** presenting that old token again is treated as a second tab refreshing at the same moment. The request gets a 401, and the other tab's new cookies are left alone. Previously the response cleared them.
- **After 30 seconds:** someone else holds a copy, so the whole session is revoked (owner and thief are both signed out), an `auth.refresh_reused` audit entry is written, and a warning is logged.
- **Limit:** only the token replaced last is remembered, so a token copied two or more rotations ago is simply rejected (as before) rather than detected.

## 4. JWT algorithm pinned (`server/src/lib/security.ts`)

Access tokens are signed with `HS256`, and verification accepts only `HS256`.

## Tests

`server/tests/security49.test.ts` has 8 tests:
- address classification;
- the bypass URLs from the review;
- a simulated DNS-rebinding answer;
- token delivery for login and for cookie refresh;
- HS512 tokens rejected;
- the two-tab race;
- reuse after the grace period, which revokes the session and writes the audit entry.

The full server suite passes: 58 files, 651 tests.

## Still open from the review (not in this change)

- Expiry and a separate secret for signed public links.
- Two-step sign-in for owners and super admins, plus auditing of tenant switches.
- Lockout per account and IP rather than per account only.
- Confirming `TRUST_PROXY` and `ENGAGE_SECRET_KEY` in production.
- Narrowing the CSP's `https:` sources.
