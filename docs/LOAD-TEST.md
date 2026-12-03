# Load test (Phase 44)

`server/scripts/loadtest.mjs` signs in once as a staff user. It then keeps N workers busy for a set time, reading the screens a team keeps open all day:

- health
- `auth/me`
- Engage overview
- contacts
- campaigns
- lists
- billing
- notifications

Every request is a read, so nothing is created or changed. Run it against a staging copy, never against production:

```bash
BASE=https://staging.example.com EMAIL=admin@example.com PASSWORD='…' CONCURRENCY=25 DURATION=30 node server/scripts/loadtest.mjs
```

It prints:
- requests per second;
- p50, p95, p99 and maximum latency;
- each HTTP status;
- p50 and p95 for each path.

It exits with code 1 when more than `MAX_ERROR_PCT` (default 1%) of requests are not 2xx.

## Results, 4 December 2026

**Set-up**
- one Node process (`app.listen`, the same code as production) and MariaDB 10.11 on the same 4-vCPU container;
- an organization with 7 team logins, 120 contacts and 3 invoices;
- 20 seconds for each run.

**Caveat:** the general per-IP limit (300 requests a minute) is switched off in the test environment. Otherwise every request after the first 300 would be a 429. These numbers measure the app itself, not the limiter.

| Concurrent users | Requests | Req/s | p50 | p95 | p99 | Max | Errors |
|---|---|---|---|---|---|---|---|
| 10 | 8,958 | 448 | 23 ms | 37 ms | 47 ms | 83 ms | 0% |
| 25 | 9,494 | 474 | 54 ms | 85 ms | 102 ms | 151 ms | 0% |
| 50 | 9,174 | 457 | 115 ms | 162 ms | 189 ms | 217 ms | 0% |
| 100 | 9,623 | 478 | 221 ms | 314 ms | 358 ms | 401 ms | 0% |

p95 for each path at 50 users:

| Path | p95 |
|---|---|
| health | 30 ms |
| campaigns | 135 ms |
| lists | 135 ms |
| billing | 146 ms |
| overview | 157 ms |
| contacts | 164 ms |
| notifications | 176 ms |
| `auth/me` | 184 ms |

## What it shows

- **No errors at any level**: no 5xx, no timeouts, no dropped connections.
- **Throughput levels off at about 470 requests a second.** Beyond about 10 users, latency grows in step with the number of users, so the one Node process is CPU-bound. The database was not measured separately during the runs. For more capacity, run more Node processes (Hostinger's Node app with several instances, or `pm2 -i max` on a VPS). The app keeps no state in memory that would stop this, except:
  - per-process rate-limit counters;
  - the live inbox stream, whose clients reconnect to any process.
- **One change came out of the test.** `GET /api/billing` ran about 15 queries one after another and was the slowest route: p50 126 ms at 25 users. Its independent reads now run in parallel, bringing p50 down to 54 ms at 25 users, in line with the other pages.
- A real school of 5–40 staff generates a few requests a second, far below these figures.

## Not covered

- **Write-heavy load.** Campaign sending is throttled by the WhatsApp provider's own rate limits and runs in the background worker, not in web requests.
- **A large dataset.** Run it again on a staging copy of production data before a big launch.
- **Hostinger's shared-hosting limits** (CPU and process caps). Run the script against the staging site to measure those.
