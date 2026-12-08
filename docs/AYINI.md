# Ayini - A Cornerstone Tech Product

Ayini is the multi-brand console for the platform in [`platform/`](../platform). **One tenant is one restaurant brand; its branches are
that tenant's outlets.** Cornerstone Tech operates Ayini as a single super-admin and sees every brand and branch in one place.
It lives at its own URL (`https://ayini-1q7.pages.dev`) and has its own login, separate from the OG Box storefront and kitchen console.

## What it does

| Area | Detail |
| --- | --- |
| Portfolio overview | Net sales, orders, average bill, repeat customers, kitchen on-time rate, MRR; trend against the previous period with a 14-day outlook band; brand league; branch leaderboard and map; channel and payment mix; weekday x hour heat map; auto-written highlights |
| Brand and branch pages | The same metrics per brand and per branch, rank within the brand, comparison with the brand average, top dishes, a 0-100 **health score** (growth 35, kitchen speed 25, leakage 20, loyalty 20) shown as a ring and radar |
| Compare | 2-6 brands side by side with a multi-line chart and a table that highlights the best value per metric |
| Alerts | Robust anomaly detection (median/MAD against the same weekday of the last 8 weeks): sales drops and surges, days with no sales, refund spikes, slow kitchens, heavy discounting. De-duplicated, acknowledgeable, scanned hourly by the cron |
| Onboarding | 3-step wizard: brand and owner, branches, review. Creates the tenant, brand, branches and an owner invite. Needs password (and TOTP) confirmation |
| Suspend / reactivate | Suspended brands cannot sign in or use API keys within about 10 seconds; data is kept |
| Plans and usage | Starter, Growth, Enterprise limits against monthly orders and branches; approximate API-call metering; MRR |
| Exports | CSV (brands, branches, daily) and print-to-PDF of the current screen |
| Audit log | Hash-chained, tamper-evident record of every sign-in, failed attempt, onboarding, suspension, plan change, export and ingest |

## Architecture

```
ayini/ (Pages: static site + _worker.js proxy)  ->  /v1/console/*  ->  platform Worker (src/console/*)  ->  D1
                                                                          ^
admin/mailer/ayini-sync.js (GitHub Action, every 30 min)  ->  POST /v1/console/ingest (x-ingest-key)
```

* `metrics_daily` holds one row per tenant, branch and day. Order and refund events recompute the affected day
  (`src/console/rollups.js`), so the console reads a few thousand small rows instead of scanning orders. `POST /v1/console/brands/:id/rebuild`
  repairs any range.
* The console has its own principal and routes (`/v1/console/*`) and never builds a tenant request context. Tenant staff tokens and
  API keys are rejected there; the suspension gate runs inside tenant authentication.
* The site is a static ES-module app with no build step and no third-party scripts (strict CSP in `ayini/_headers`). Charts are
  hand-written SVG. Everything respects `prefers-reduced-motion`.
* `ayini/_worker.js` forwards `/v1/console/*` to the platform Worker (`API_ORIGIN`), so the browser talks to one origin.

## Security model

* Credentials: the break-glass account is `cornerstoneadmin`. The password is **never stored in the repository**; only a salted PBKDF2-SHA256
  hash lives in the Worker secret `CONSOLE_ADMIN` (`scripts/console-admin.js`). Further operators (and their roles) are managed in the Team
  screen and stored the same way in `console_users`. Cloudflare Workers cap PBKDF2 at 100,000 iterations, so
  brute-force resistance also relies on the lock-out (5 failures per 15 minutes per username) and per-IP rate limits.
* Optional TOTP second factor: generate the secret with `--mfa`. When set, sign-in and every consequential action require the code.
* Sessions: random 256-bit bearer tokens stored only as SHA-256 hashes, 30 minutes idle / 8 hours absolute, held in `sessionStorage`
  (not cookies, because the API is reached through the same-origin proxy and never needs ambient credentials).
* Consequential actions (onboard, suspend, reactivate, plan change) require the password again, plus TOTP if enabled.
* The ingest endpoint accepts only validated numeric rollups for branches that already exist, authenticated by `INGEST_KEY`.
* CSV output neutralises spreadsheet formulas. Every response is `no-store`.

## Tenant control plane

Ayini publishes **policy**; the tenant apps enforce it at two choke points, so every control is cheap (one cached snapshot per tenant,
10 s), audited and reversible. Tenants missing from the registry are never restricted. Code: `platform/src/console/control.js`
(enforcement), `plans.js`, `access.js`, `menu.js`, `billing.js`, `comms.js`; screens: `ayini/control.js`.

| Control | What it does | Enforced at |
| --- | --- | --- |
| Lifecycle | trial → active → past_due → restricted (read-only) → suspended → archived → erased. Trials that end become read-only; dunning moves unpaid tenants to past_due, then restricted | sign-in, API keys, router, order/payment/staff/outlet operations |
| Entitlements | Plan features (`pos`, `kitchen`, `reports`, `exports`, `delivery`, `api`, `assistant`, …) with per-brand add/remove | router (`admit`) |
| Quotas | Branches, staff, orders/month, API calls/day. Warn at the limit (alert), hard stop after a grace allowance (default 20 %) | `guard` and `admit` |
| Guardrails | Max discount, largest refund, price-change band, allowed channels, allowed payment modes, operating hours. Each rule is `off`, `observe` (log and alert) or `enforce` | `guard` in orders, payments, catalog |
| Remote config and kill switches | Versioned flags and values (brand and branch level); instantly disable a feature or order channel. Tenant apps read `GET /v1/config` | router, `guard`, `/v1/config` |
| Branch suspension | Suspend one branch only | router, order creation |
| Security policy | IP allow-list (exact or IPv4 CIDR), API-key maximum age, session length, roles that must use MFA | router, tenant sign-in |
| Central menu publishing | Publish prices or new items to every branch, or to canary branches first; promote or roll back (prior prices are stored) | `menu.js` |
| Console roles | `owner`, `support`, `finance`, `analyst`, `auditor`; each operator has their own login (optional TOTP); the secret account stays as break-glass | `console/api.js` |
| Maker-checker | When on, lifecycle, plan, erasure and control changes wait for a different owner | `access.js` |
| Support access | Read-only, 5-30 minute, reason-required view of a brand's setup (no orders or customers); the brand sees every grant at `GET /v1/support-access` | `access.js` |
| Billing and dunning | Monthly invoices (plan fee + per-order overage + 18 % GST), mark paid/void, receivables; overdue → past_due → restricted; payment restores access | `billing.js`, cron |
| Announcements and maintenance | Banners (`GET /v1/announcements`) and maintenance windows that can pause writes | `comms.js`, `guard` |
| Playbooks | Trigger (alert, health score, overdue invoice, quota) + action (banner, read-only, note). New playbooks are dry runs; one run per brand per day | cron (hourly) |
| Data export and erasure | JSON export; erasure only after 30 days archived, typed slug, step-up (and approval); audit log and ledger are kept | `tenants.js` |

Rollout advice: leave new guardrails in **observe** for a week, read the breaches on the Guardrails tab, then switch to **enforce**.
Every change is stored as a policy version and can be restored from the Lifecycle tab. Cron jobs run hourly (alerts, trial expiry,
playbooks), daily at 02:00 UTC (dunning) and on the 1st at 01:00 UTC (invoices for the previous month).

## Token and cost efficiency

* Insight text is generated from templates (`narrate`), so there are no model calls and no token spend.
* GET responses are cached for 30 seconds in the browser and de-duplicated in flight; the server sends `private, max-age=30`.
* Cross-brand reads touch only `metrics_daily`; API-call metering is batched (25 calls or 30 seconds per write).
* Daily rollups use one upsert per branch-day, and the hourly alert scan reads only the last 8 weeks of rollups.

## Run it locally

```powershell
cd platform
$env:AYINI_PASSWORD = '<any password>'   # local only
node scripts/dev-server.js 8788          # in-memory platform + demo data + the site on http://localhost:8788
```

UI smoke (sign in, all screens, 3 viewports, 2 themes, axe WCAG 2.1 A/AA): `AYINI_PASSWORD=... node tests/ayini/smoke.mjs`.
UI flow (real clicks through guardrails, lifecycle, announcements, playbooks, operators; restart the dev server first because its data
is in memory): `AYINI_PASSWORD=... node tests/ayini/flow.mjs`.

## Deploy

Run `deploy-ayini.ps1 -WorkerUrl https://ogbox-platform.<account>.workers.dev` (add `-Demo` to load the demo portfolio). It runs the
quality gate, applies migration `0003_console`, sets `CONSOLE_ADMIN` and `INGEST_KEY`, deploys the Worker and the `ayini` Pages project and
sets `API_ORIGIN`. `ci/cloudflare-deploy.yml` also deploys the site on every push to `main`.

To feed the OG Box cafe into Ayini: tenant `ogbox` and its outlet (`OUT-VSLEKDDPDV`) already exist in D1 (from `platform/scripts/bootstrap-tenant.js`).
The workflow `.github/workflows/ayini-sync.yml` runs every 30 minutes with the repository secrets `AYINI_URL`, `AYINI_INGEST_KEY` and
`AYINI_OUTLET` (set) plus `FIREBASE_SERVICE_ACCOUNT` (a Firebase service-account JSON key; until it exists the job skips quietly).
Run it once from the Actions tab with `backfill` set (for example 365) to load history. Demo data is flagged `demo` and removable with
`node scripts/seed-demo.js --purge-sql`.

## Known limits

* The owner invite creates the staff record; the owner still needs a Firebase sign-in for that email before using the tenant apps.
* Kitchen-time metrics need `placedAt`/`readyAt` on orders, so the OG Box bridge reports revenue, mix and customers but not prep time.
* PBKDF2 iterations are capped by the Workers runtime (see above); WebAuthn would be the next hardening step.
