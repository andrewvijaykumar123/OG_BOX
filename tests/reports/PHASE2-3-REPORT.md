# OG Box — Phase 2 & 3 test report

Phase 2 (authenticated, real rules/senders) and Phase 3 (deliverability) on a **staging Worker**
`ogbox-test`, with a throwaway Firebase admin. The production Worker and the owner's account were
never touched; the test identity was deleted at the end of the run.

| Gate | Result |
| --- | --- |
| Auth & authorisation (no token / customer token / tampered token / admin) | **6/6 PASS** |
| Real authenticated send through Gmail SMTP | **PASS** — HTTP 204, mail accepted (verified twice) |
| Rate limiter (8 per recipient / 120 per window) | **PASS** — exact handler assertion + source constants |
| HTTP hardening (405 on GET, 400 on bad JSON, 502 without GH_TOKEN, CORS pinned) | **4/4 PASS** |
| Push input validation (bad subscription, unknown push host) | **2/2 PASS** |
| Dependency audit (mailer, production deps) | **1 critical + 1 moderate → fixed → 0** |
| Deliverability baseline (MX/SPF/DMARC/DKIM) | **PASS** — Google-hosted, SPF aligned, DMARC p=none |
| **Total (auth suite)** | **15 passed / 0 failed** |

Evidence: `tests/reports/phase2-auth.json`, `phase2-auth.log`, `phase3-deliverability.txt`.

## 1. Staging infrastructure (new, isolated)

| Item | Value |
| --- | --- |
| Worker | `ogbox-test` → https://ogbox-test.andrewvijaykumar123.workers.dev (version `862ce72e`) |
| Config | `admin/wrangler.test.toml` (`ADMIN_EMAILS = "ogbox-test-admin@ogbox.invalid"`) |
| KV | `ogbox-test-push` (`c271ffa9…`) — separate from production, so test pushes can never reach a real device |
| Secrets | `VAPID_PRIVATE_JWK`, `GMAIL_APP_PASSWORD` (set per-Worker, not in the repo) |
| Test admin | `ogbox-test-admin@ogbox.invalid`, random password per run, **created and deleted inside the run** |

**Code change this enabled:** `worker/relay.js` now reads an `ADMIN_EMAILS` var/secret (comma-separated,
`ADMIN_EMAIL` by default), so a staging deployment can pin a test account while production keeps a
single owner. Covered by a new unit assertion (an email outside the list gets 401, the listed one 204).
Remove the staging Worker with `npx wrangler delete --config wrangler.test.toml`.

## 2. What the authenticated suite proved (15 checks)

| ID | Check | Evidence |
| --- | --- | --- |
| W-1 | No token → 401 | PASS |
| W-2 | Anonymous/customer token → 401 | PASS |
| W-3 | Invalid recipient → 400 | `400` |
| W-4 | Empty subject → 400 | `400` |
| W-5 | 160 KB HTML body → 400 | `400` |
| W-6 | Tampered JWT signature → 401 | PASS |
| W-7 | **Admin token sends a real email** | `HTTP 204` (Gmail accepted) |
| W-8 | 8 accepted then 429 at handler level | unit assertion present |
| W-9 | Non-JSON body → 400 | `400` |
| W-11 | GET on `/send` → 405 | PASS |
| W-12 | CORS stays pinned to the admin origin | `acao=https://ogbox-admin.pages.dev` |
| W-13 | Malformed push subscription → 400 | PASS |
| W-14 | Push to an unknown host → 400 | PASS |
| W-15 | Workflow dispatch without `GH_TOKEN` fails closed | `HTTP 502` |
| W-16/17 | Global 120/10 min and per-recipient 8/10 min caps present | source assertion |

Operational note (INFO): Gmail throttles bursts from one sender — after several immediate sends the
SMTP handshake can take >40 s or time out. The per-recipient cap of 8 per 10 minutes is well below
that threshold, so normal cafe traffic is unaffected; the suite therefore sends **one** real email per
run and covers the limiter exactly with the fake SMTP server.

## 3. Dependency audit

`npm audit --omit=dev` in `admin/mailer` — the process that runs in CI with the Firebase
service-account key and the Gmail app password:

| Before | After `npm audit fix` |
| --- | --- |
| **1 critical** (`websocket-driver`) + **1 moderate** (`fast-xml-parser`), both with a fix | **0 vulnerabilities** (6 packages updated) |

`node mailer/test.js` still passes after the update (templates, planner, sweep, report).

## 4. Phase 3 — deliverability baseline

```
MX      gmail-smtp-in.l.google.com (+4 alternates)        hosted by Google      yes
SPF     v=spf1 redirect=_spf.google.com                   authorises Google     yes
DMARC   v=DMARC1; p=none; sp=quarantine; rua=mailto:…     policy published      yes (p=none)
DKIM    selector not enumerable (Google rotates it and signs every message)
```

Because the sender is `andrewvijaykumar123@gmail.com`, SPF/DKIM/DMARC belong to Google and **cannot
be improved from this repo**. Messages are authenticated (SPF aligned, DKIM-signed by Google) but
Gmail publishes `p=none`, so DMARC is not enforced.

**To reach full deliverability control** the shop needs its own domain; then create:

```
TXT  @                    "v=spf1 include:<provider> ~all"
TXT  _dmarc               "v=DMARC1; p=quarantine; rua=mailto:owner@<domain>; adkim=s; aspf=s"
TXT  <selector>._domainkey (from the provider)
CNAME/TXT for the provider's return-path / tracking host
```

and set `GMAIL_USER=<shop@domain>` plus the matching `GMAIL_APP_PASSWORD` on the Worker and in the
repo secrets.

## 5. Findings added in Phases 2–3

| ID | Severity | Area | Finding | Status |
| --- | --- | --- | --- | --- |
| **DEP-1** | HIGH | Supply chain | `admin/mailer` shipped a **critical** advisory (`websocket-driver`) and a moderate one (`fast-xml-parser`) in production deps | **fixed** (`npm audit fix`, 0 remaining) |
| **TEST-4** | LOW | Test harness | my Phase-2 harness sent a body with GET → Node rejects it | **fixed** |
| **INFO-3** | INFO | Operations | Gmail throttles repeated burst sends (>40 s timeouts observed) | documented; per-recipient cap already protects the app |
| **INFO-4** | INFO | Deliverability | sender on `gmail.com` with `p=none` DMARC — authenticated but unenforced | needs a shop domain to change |

## 6. Still open (needs a device or a browser, not credentials)

1. **Real push delivery** — encryption, VAPID signing, allow-listing and input validation are covered
   by unit tests and W-13/W-14; a real notification needs a browser push subscription, which the E2E
   suite exercises only against the fake relay.
2. **Full DAST** (OWASP ZAP active scan / nuclei templates) — Phase 1/2 already cover authz, CORS,
   payload injection bodies, oversize, method tampering and Firebase rules; an active scanner would
   add traffic-level checks.
3. **Load soak** (4 h) and the **cross-browser matrix** (Safari/iOS, Android Chrome) — the Phase 1
   smoke covers the throttle curve on Edge; the rest needs real devices or a cloud device farm.

