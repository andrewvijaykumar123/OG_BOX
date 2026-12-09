# OG Box test harness

Phase 1 of the intensive test plan: everything that runs **without new credentials**, against
local code, Cloudflare preview/production (read-only), and the deployed Worker (401 path only).

| Folder | What it does |
| --- | --- |
| `load/` | dependency-free HTTP load generator (latency percentiles, status histogram) |
| `security/` | secret/credential scanner for the working tree **and** full git history |
| `probe/` | read-only production checks: headers, auth gates, CORS, rules, cache, deployed assets |
| `motion/` | motion runtime, brand design system and **cross-app uniformity** (41 checks) |
| `layout/` | **layout/visual matrix** — storefront, admin and Ayini × 19 viewports (phone, tablet, laptop, desktop, TV) × 2 themes × 3 engines (`--engine chromium|webkit|firefox`, `--class phone|tablet|laptop|desktop|tv`, `--apps`, `--quick`) |
| `tv/` | **smart-TV suite** — 720p/1080p/4K, keyboard-only: readable text, focus ring, no focus trap, 2.5% overscan |
| `behaviour/` | **device behaviours** — rotate, reduced motion, 200% text, colour scheme, print, safe-area; `find-overflow.mjs` pinpoints an overflowing element |
| `devices.mjs`, `static.mjs` | shared device matrix / engine launcher and static server + Ayini sign-in helper |
| `run-devices.ps1` | one command for every cross-device gate (`-Quick` for the inner loop) |
| `e2e/` | live interaction flows (add to cart, console boot) + the headline screenshot tool |
| `reports/` | generated JSON + human reports, layout screenshots |

## Every gate, in order

```powershell
cd admin; node e2e\run.js                                  # functional suite (fake Firebase)
cd ..; node tests\motion\smoke.mjs                          # motion + design + uniformity
node tests\layout\audit.mjs                                 # layout matrix (--quick for 2 viewports; --engine webkit|firefox)
node tests\tv\tv.mjs ; node tests\behaviour\behaviour.mjs   # TV + device behaviours
powershell tests\run-devices.ps1 -Quick                     # all cross-device gates, Chromium only
$env:E2E_ENGINE='firefox'; cd admin; node e2e\run.js        # functional suite on another engine (webkit: see Known limits)
node tests\a11y\axe-audit.mjs https://ogbox.pages.dev/ https://ogbox-admin.pages.dev/
node tests\probe\prod-probe.mjs
node admin\mailer\test.js ; node admin\worker\test.js       # units
node tests\e2e\add-item.mjs ; node tests\e2e\admin-load.mjs # live flows
```

`tests/reports/QA-BASELINE.md` records the current pass/fail numbers for all of the above.

## Run everything

```powershell
powershell -ExecutionPolicy Bypass -File .\tests\run-phase1.ps1
```

## Run one part

```powershell
node tests\security\secret-scan.mjs                    # exit 1 if a secret is found
node tests\probe\prod-probe.mjs                        # read-only, writes tests/reports/probe.json
node tests\load\load-smoke.mjs --url https://ogbox.pages.dev/ --connections 20 --seconds 8
```

## Safety rules baked into these tools

- **No writes to production.** The probe only issues GET/HEAD/OPTIONS, plus unauthenticated POSTs
  that the Worker must reject with 401 (no account, no side effects).
- **Load is capped** at low concurrency by default (20 connections, 8 s) and refuses to run against
  the Worker's authenticated endpoints, so no email or push is ever triggered.
- **Secret scanner never prints a secret**, only the file/line and a masked fingerprint.

## Phase 2 / 3 (needs credentials, never touches production accounts)

| Command | What it does |
| --- | --- |
| `node tests\phase2\auth-and-limits.mjs --sa <key.json> --worker https://ogbox-test.….workers.dev --key <web api key> --skip-send --cleanup` | creates a throwaway Firebase admin, signs in with a real password token, runs 15 auth/limit/hardening checks against the **staging** Worker, then deletes the identity |
| `node tests\phase3\deliverability.mjs` | MX/SPF/DMARC/DKIM baseline for the sender domain and the checklist for a shop-owned domain |

Staging Worker: `admin/wrangler.test.toml` (`ogbox-test`, own KV, `ADMIN_EMAILS` = test account).

- **Never** point these at `ogbox` (production) or at the owner's account.
- The suite sends **one** real email per run; Gmail throttles bursts, so the 8-per-recipient limiter
  is proven by `admin/worker/test.js` against a fake SMTP server instead.
- `--cleanup` deletes the test admin and the anonymous user it created.


- Separate `ogbox-test` Firebase project + test relay for real-rule and full E2E runs.
- k6 scenarios (scripted ramp/soak) once a staging Worker exists.
- DMARC/SPF/DKIM and one controlled real-email smoke with a domain.
