# OG Box test harness

Phase 1 of the intensive test plan: everything that runs **without new credentials**, against
local code, Cloudflare preview/production (read-only), and the deployed Worker (401 path only).

| Folder | What it does |
| --- | --- |
| `load/` | dependency-free HTTP load generator (latency percentiles, status histogram) |
| `security/` | secret/credential scanner for the working tree **and** full git history |
| `probe/` | read-only production checks: headers, auth gates, CORS, rules, cache, deployed assets |
| `reports/` | generated JSON + the human-readable Phase 1 report |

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

## Phase 2 / 3 (needs credentials)

- Separate `ogbox-test` Firebase project + test relay for real-rule and full E2E runs.
- k6 scenarios (scripted ramp/soak) once a staging Worker exists.
- DMARC/SPF/DKIM and one controlled real-email smoke with a domain.
