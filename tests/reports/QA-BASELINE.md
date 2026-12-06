# QA baseline — end-to-end validation

Run date: 2026-12-08 · local Edge (Chromium) · static apps served from the repo, live checks against production.

## Suites and results

| Suite | Command | Result |
|---|---|---|
| Mailer unit | `node admin/mailer/test.js` | **pass** |
| Worker unit | `node admin/worker/test.js` | **pass** |
| Motion + design + uniformity | `node tests/motion/smoke.mjs` | **41 / 41** |
| **Layout matrix** (new) | `node tests/layout/audit.mjs` | **244 / 244** |
| Accessibility | `node tests/a11y/axe-audit.mjs <storefront> <console>` | **0 violations** · 44 / 32 passes |
| Production probe | `node tests/probe/prod-probe.mjs` | **32 / 32** |
| Live storefront add flow | `node tests/e2e/add-item.mjs` | 3 adds → 1/2/3, no toasts, no errors |
| Live console boot | `node tests/e2e/admin-load.mjs` | lock, theme wipe, no errors |
| Functional E2E (fake Firebase) | `cd admin && node e2e/run.js` | **298 / 298 checks** (full run) + **122 / 122** (tail group) — **0 failures** |

Tail scenarios (the ones after the point where the suite used to abort) are run separately with
`ONLY="fallback|events: the owner|menu:|push:|storage:|clear all|report recipients|signed in as the owner"`.
That group now completes and prints its own summary (`122 passed, 0 failed`) instead of crashing.

## Final tally

| Suite | Checks | Failures |
|---|---|---|
| Layout matrix (6 viewports × 2 themes × 2 apps) | 244 | **0** |
| Functional E2E — full | 298 | **0** |
| Functional E2E — tail group | 122 | **0** |
| Motion + design + uniformity | 41 | **0** |
| Production probe | 32 | **0** (and the CSP medium finding is gone) |
| axe WCAG 2.1 AA | 0 violations (44 + 32 passes) | **0** |
| Mailer + Worker units | 18 | **0** |
| Live add-item / console E2E | all assertions | **0** |


## Fixes made during this QA pass

### Product

| # | Issue | Fix |
|---|---|---|
| 1 | Ticker showed text only (icons `display:none`) | ribbon rebuilt as chips with art + price |
| 2 | `d` in “boxed” clipped | padding bleed on the italic gradient box |
| 3 | “Something went wrong” on every add | `land()` used a renamed variable |
| 4 | Two different palettes | one palette; `components.css` shared layer |
| 5 | Off-scale radii 2/4/6px | tokenised `--r-*` |
| 6 | **No CSP/security headers on the wire** (probe CSP-1, MEDIUM) | `_headers` on both Pages projects: CSP (with `worker-src`, `frame-ancestors`), HSTS, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, COOP. Probe now reports **no CSP note**, and the live app still loads Firestore + adds to cart with **zero CSP violations**. |

### Test harness

| # | Issue | Fix |
|---|---|---|
| 7 | E2E aborted with `TargetClosedError` after closing every console context | `world.ensureBrowser()` relaunches on demand; `open()` retries a detached browser; `scenario()` retries infra failures once; teardown is now exception-safe. The previously crashing scenario re-runs **4/4**. |
| 8 | No layout coverage at all | new `tests/layout/audit.mjs` (244 checks) |


## Layout matrix — what it proves

12 page runs: **2 apps × 6 viewports (360, 390, 768, 1024, 1280, 1440)**, each audited in **dark and light**:

- no horizontal overflow
- no interactive element occluded (hit-test at its centre returns the element or its descendant)
- no clipped content inside cards/panels/hero
- touch targets ≥ 40px on phone viewports
- console/JS error free
- storefront invariants: hero cube centred in its column, chips rail vertical ≥1280 / horizontal below, ribbon art visible, headline italic-bleed present, skeleton replaced, cards rendered, drawer is a bottom sheet ≤720, ribbon mouth masked
- console invariants: lock card on-screen, inputs exactly 48px

Screenshots: `tests/reports/layout/<app>-<viewport>.png` (12 files).

## Defects found and fixed during this QA pass

| Defect | Cause | Fix | Guard added |
|---|---|---|---|
| Ticker showed text only, no art | `.marquee span b{display:none}` | ribbon rebuilt as chips; art restored | `ribbon art visible` (layout) + smoke |
| `d` in “boxed” clipped | italic overhang outside a `background-clip:text` box | `.18em` padding bleed with matching negative margin | `headline bleeds for italic overhang` (layout + smoke) |
| Every add showed “Something went wrong” | `land()` referenced the renamed `toEl` | use `to` | smoke asserts the fly lands without a page error |
| Mixed palettes between apps | `[data-app=console]` colour branch | one palette, `components.css` shared layer | cross-app token/component equality assertions |
| Control radii 2/4/6px off-scale | hardcoded literals in `luxe.css` | tokenised `--r-*` | `.card 16px`, `.toast 10px`, `.drawer 24px` probes |

## Known limits (documented, not hidden)

- Automated runs use **Edge/Chromium only**; Safari/Firefox are not exercised.
- The console's authenticated screens are covered by the fake-Firebase suite, not by the live smoke (which sees the lock screen).
- Automated checks can prove absence of *known* defect classes; they cannot prove absence of every possible bug. Any new defect gets a repro + permanent assertion.
