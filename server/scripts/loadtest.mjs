#!/usr/bin/env node
/**
 * Phase 44 load test. Logs in once, then keeps CONCURRENCY workers busy for DURATION seconds against a mix of read-heavy staff
 * endpoints (the screens people keep open all day). Reports throughput, p50/p95/p99/max latency and every non-2xx status.
 *
 *   BASE=http://localhost:4000 EMAIL=admin@example.com PASSWORD=... CONCURRENCY=25 DURATION=30 node scripts/loadtest.mjs
 *
 * Point it at a staging copy, never at production: it is real traffic. Requests are reads only; nothing is created or changed.
 */
const BASE = (process.env.BASE ?? 'http://localhost:4000').replace(/\/$/, '');
const C = Number(process.env.CONCURRENCY ?? 25); const SECS = Number(process.env.DURATION ?? 30);
const day = (d) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
const PATHS = (process.env.PATHS ?? `/api/health,/api/auth/me,/api/engage/overview?from=${day(29)}&to=${day(0)},/api/engage/contacts?limit=50,/api/engage/campaigns,/api/engage/lists,/api/billing,/api/notifications`).split(',');

async function main() {
  if (!process.env.EMAIL || !process.env.PASSWORD) throw new Error('Set EMAIL and PASSWORD for a staff login.');
  const lr = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.EMAIL, password: process.env.PASSWORD }) });
  const lb = await lr.json(); if (lr.status !== 200) throw new Error(`login failed: ${lr.status} ${JSON.stringify(lb)}`);
  const headers = { authorization: `Bearer ${lb.data.access_token}`, ...(process.env.ORG_ID ? { 'x-org-id': process.env.ORG_ID } : {}) };
  const lat = []; const statuses = {}; const perPath = {}; let failed = 0; const end = Date.now() + SECS * 1000; let i = 0;
  async function worker() {
    while (Date.now() < end) {
      const p = PATHS[i++ % PATHS.length]; const t = performance.now(); let st = 0;
      try { const r = await fetch(BASE + p, { headers }); st = r.status; await r.arrayBuffer(); } catch { failed++; }
      const ms = performance.now() - t; lat.push(ms); statuses[st] = (statuses[st] ?? 0) + 1;
      (perPath[p] ??= []).push(ms);
    }
  }
  const t0 = Date.now(); await Promise.all(Array.from({ length: C }, worker)); const took = (Date.now() - t0) / 1000;
  const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]) : null; };
  const ok2 = Object.entries(statuses).filter(([k]) => k.startsWith('2')).reduce((n, [, v]) => n + v, 0);
  const out = {
    base: BASE, concurrency: C, seconds: Math.round(took), requests: lat.length, per_second: Math.round(lat.length / took),
    latency_ms: { p50: pct(lat, 0.5), p95: pct(lat, 0.95), p99: pct(lat, 0.99), max: Math.round(Math.max(...lat)) },
    statuses, network_failures: failed, error_rate_pct: Math.round(((lat.length - ok2) / lat.length) * 1000) / 10,
    by_path: Object.fromEntries(Object.entries(perPath).map(([p, a]) => [p, { n: a.length, p50: pct(a, 0.5), p95: pct(a, 0.95) }])),
  };
  console.log(JSON.stringify(out, null, 2));
  if (out.error_rate_pct > Number(process.env.MAX_ERROR_PCT ?? 1)) process.exitCode = 1;
}
main().catch((e) => { console.error(e.message); process.exit(2); });
