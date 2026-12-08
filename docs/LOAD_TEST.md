# Busy-day load test

Simulates a compressed trading day (default **100 peak users, 30 minutes**: lunch ramp and hold, afternoon lull, dinner
peak with a 120 % burst, close) against the live stack. It writes only the isolated `loadtest` tenant and the
`loadtest_orders` Firestore collection; OG Box and the demo brands are not touched.

| Persona (share of users) | What it does |
| --- | --- |
| Customers (60 %) | storefront page/asset, menu, place order (idempotent), pay, poll status |
| Counter staff (20 %) | menu, walk-in order and payment, complete ready orders |
| Kitchen (12 %) | kitchen board, advance tickets (races give expected `409`s) |
| Ayini analysts (5 %) | console login, overview, brands, brand detail, compare, alerts |
| Firebase (3 %) | write/read/update/query in `loadtest_orders` (Admin SDK), cleaned up at the end |

Safety: hard request budget (45 000) and order budget (800; afterwards traffic is read-only), automatic abort when the
error rate stays above 5 % for 60 s. Each order costs roughly 20 D1 writes and every API call one rate-limit write, so
keep the budgets inside your plan's daily D1 allowance.

## SLOs (exit code 1 when missed)

p95 per step, measured from a GitHub runner over the internet (so it includes ~150-250 ms of network time): storefront
300 ms, plain API reads 600 ms, order create / payment / ticket and order updates 1.5 s, kitchen board 1 s, Ayini 1.5 s,
Firebase 2.5 s; overall error rate < 1 %; zero 5xx/network errors; every idempotent replay returns the original order.

## Run

1. Provision (needs `wrangler` login; the credentials file is written outside the repo):
   `node platform/scripts/loadtest-setup.js --out %TEMP%\loadtest`, then
   `wrangler d1 execute ogbox-platform --remote --file %TEMP%\loadtest\loadtest.sql`.
2. Add repository secrets `LT_API` (Worker URL), `LT_AYINI` (Ayini site URL) and `LT_CREDS` (contents of `loadtest.env.json`).
   `FIREBASE_SERVICE_ACCOUNT` is reused for the Firebase persona.
3. Actions → **Load test - busy day** → Run workflow (a 90 s dry run always goes first; tick *dryOnly* to stop there).
   The report (`busy-day.md/.json`) is in the run summary and the `busy-day-report` artifact.
4. Tear down: `wrangler d1 execute ogbox-platform --remote --file %TEMP%\loadtest\loadtest-teardown.sql`, delete the
   three `LT_*` secrets. Append-only audit/ledger rows remain by design.

Local check of the harness (timings are meaningless, only correctness): start
`node platform/scripts/loadtest-local.js <loadtest.sql> 8790`, then run
`LT_API=http://localhost:8790 LT_STORE=… LT_AYINI=… LT_CREDS=@loadtest.env.json node tests/load/busy-day.mjs --dry`.
