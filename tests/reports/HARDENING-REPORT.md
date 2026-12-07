# OG Box hardening execution report

Date: 2026-12-08 (IST)

## Outcome

The catalogue/test baseline is green, CI/deployment automation is active, owner-only destructive
actions are enforced in Firestore, status reads are ownership-bound, public configuration is
allowlisted, Worker boundaries are hardened, and the mailer no longer silently truncates or
serialises its reads. The full browser suite passes: **409 checks, 0 failures, 37 scenarios**.

The client remains the price calculator for orders. That is the one major architectural risk still
open (see Residual risk); the release notes and `DEPLOY.md` now state it explicitly.

## What changed

### Test baseline and release automation

- Rewrote storefront catalogue tests for the approved **203 products / 22 categories** menu:
  counts, unique IDs, v3 migration, retired-item readability, price history, built-in overrides,
  custom items, section rename/reorder/delete/restore, bad-input cleaning.
- Updated mailer fixtures from the retired v2 menu to v3 and retained legacy/retired item coverage.
- Fixed the browser suite’s last stale-menu scenario (`refreshers`, `salads`, `momos`, etc.) and
  aligned it with `tea-and-coffee`, `extras`, `lassi`, `falooda`, `tender-milk`, `madurai-og`.
- Added root commands: `npm test`, `npm run test:ci`, plus per-suite commands.
- Added Node 22 pin (`.nvmrc`, `engines`) and committed lockfiles.
- Added active workflows:
  - `ci.yml` on every push/PR.
  - `deploy.yml` only after the test job passes.
  - `mailer.yml` every 15 minutes and `daily-report.yml` at 23:59 IST.
- Removed the ambiguous inactive `ci/cloudflare-deploy.yml`.

### Worker

- Route-aware CORS allowlist:
  - admin origins may call every route;
  - storefront origins may only call `/push/sub` and `/push/notify`;
  - unknown origins are never reflected, and `*` is not used.
- `GET /health` returns service, environment, deployed version and integration status without
  secrets.
- Request bodies are capped at 256 KB with a streaming limit and 413 response.
- SMTP, JWKS, Firestore reads, GitHub dispatch and push-service calls have explicit timeouts.
- KV-backed rate counters supplement the in-memory limiters across isolates.
- Tests cover route-specific CORS, unknown origins, health and oversized bodies.

### Firestore rules and destructive actions

- Clear board / wipe / destructive deletes use the **owner’s own ID token** through Firestore REST;
  the current admin session is not reused.
- Rules now require `isOwner()` for destructive deletes of orders, feedback, bookings, tokens,
  mail records and clear/wipe fields.
- Status, booking-status and token-status reads are ownership-bound (`ownsParent`), while staff can
  list/read.
- Public `config/*` reads are allowlisted to `store`, `menu`, `events`, `perks`; future private
  config cannot leak just by living under `config`.
- E2E now exercises owner-token clear/wipe and the owner failure path.

### Mailer and data completeness

- Removed 1,000/2,000 hard caps: both recent-order and daily-report queries page to exhaustion.
- Status and mail records are loaded in batches instead of one request per order.
- Added deterministic `Message-ID` values for retries.
- Admin live listeners keep the newest page but backfill older orders, statuses, bookings,
  token records and feedback once, so history/analytics are not capped at 500.

### Frontend/PWA and operations

- Service-worker install is atomic for required assets; only feature-only scripts are optional.
- Cache version bumped to `v17`; fonts and `404.html` are part of the shell.
- Storefront shows “Order queued on this device” when the 8-second acknowledgement window expires
  instead of claiming “Order placed”.
- Admin lock clears all cached business data (orders, bookings, tokens, feedback, metadata, OTP,
  mail/ride state, clear/wipe markers) before purging IndexedDB.
- Admin dialogs now have a real focus trap, inert background, labelled title and focus restoration.
- Business day calculations use **Asia/Kolkata** for analytics, bookings and “today” counters.
- Documentation rewritten for current project IDs, workflows, secrets, staging and rollback.

## Verification

| Check | Result |
| --- | --- |
| `npm run test:ci` | PASS |
| Syntax checks | 14/14 files |
| Storefront unit suite | 21/21 |
| Mailer suite | all tests passed |
| Worker suite | passed, including CORS, health and body-limit checks |
| Browser E2E | **409 passed, 0 failed, 37 scenarios** |
| Shared file parity | 14/14 SHA-256 identical |
| Secret scan | PASS, no blocking secrets |
| `npm audit` (admin, mailer) | 0 vulnerabilities |
| `git diff --check` | no whitespace errors |

The pre-existing local report changes (`tests/reports/axe.json`, `tests/reports/probe.json`) were
preserved; they were dirty before this work.


## Residual risk / next phase

1. **Authoritative order pricing is not implemented.** Firestore rules validate shape, ownership,
   delivery distance/fee and total bounds, but not that each item’s line price matches the menu.
   A malicious client can bypass the UI and submit a false total. The next phase must create orders
   through an authenticated Worker command endpoint with a Firebase service account, recompute the
   total server-side, store immutable price/menu snapshots, and use transactions/idempotency keys.
2. **Real-rule emulator tests are not part of CI yet.** The E2E suite uses a faithful test double;
   add the Firebase Emulator + `@firebase/rules-unit-testing` before claiming rule-level proof.
3. **App Check is not enabled.** Enable after the Worker command endpoint and staging validation.
4. **Email exactly-once remains best-effort after a post-send write failure.** Deterministic
   Message-IDs reduce duplicates, but a durable outbox/state machine is still required for strict
   exactly-once delivery.
5. **Full history backfill grows with the business.** The current one-time backfill removes the hard
   cap but will eventually need windowed history/analytics instead of loading all records.

## Release order

1. Publish `admin/firestore.rules`.
2. Deploy the Worker with `--var VERSION:<commit-sha>`.
3. Deploy `storefront` and `admin` Pages projects.
4. Run `node tests/probe/prod-probe.mjs`; verify WK-1/WK-11/WK-12/WK-13 and the new `version`.
5. Smoke-test one dine-in order, one delivery code flow, one booking, one push notification and
   one owner clear/wipe on staging before production.


## Deployment record — 2026-12-08

Deployed from working tree `f07164a-dirty`:

| Component | Result |
| --- | --- |
| Firestore rules (`ogbox-d0c4d`) | Compiled and released successfully |
| Worker `ogbox` | Deployed; Cloudflare version `3c26f370-7140-407b-99a1-d45f215d1cc3`; `VERSION=f07164a-dirty` |
| Storefront Pages `ogbox` | Deployed; `https://ogbox.pages.dev` serves `core/app=20261212a`, service worker `v17` |
| Admin Pages `ogbox-admin` | Deployed; `https://ogbox-admin.pages.dev` serves `core/app=20261212a`, service worker `v17` |
| Production probe | **35 passed, 0 failed** |
| Worker health | `ok:true`, `environment:production`, `email:true`, `push:true`, `workflows:false` |
| Production evidence | `tests/reports/probe.deploy.json` |

CORS verified live: admin preflight is pinned to `https://ogbox-admin.pages.dev`, storefront
push preflight to `https://ogbox.pages.dev`, and the storefront receives no CORS grant for `/send`.

### Deployment blocker still open

- The Worker has no `GH_TOKEN` secret (`wrangler secret list` shows only
  `GMAIL_APP_PASSWORD`, `VAPID_PRIVATE_JWK`, `ZOHO_API_KEY`). Therefore `/health` reports
  `workflows:false` and the Worker cannot dispatch the mailer/daily-report workflows.
- The updated `.github/workflows/*` files are in the working tree but the changes have not been
  committed or pushed. Until that happens, the scheduled 15-minute mailer and nightly report are
  not active on GitHub.
- Instant email (`/send`) and Web Push are configured and live.

To finish the fallback automation:

1. Add a fine-grained GitHub token scoped to this repository with **Actions: read and write**:
   `cd admin; npx wrangler secret put GH_TOKEN`.
2. Commit and push the source/workflows to `main`.
3. Confirm `/health` returns `workflows:true`; trigger `mailer.yml` once with
   `workflow_dispatch`.

