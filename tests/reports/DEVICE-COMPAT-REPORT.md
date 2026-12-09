# Device compatibility report

Local run against the static sites, the fake-Firebase e2e world and the Ayini dev server (`platform/scripts/dev-server.js`). Emulation only (Playwright viewports, touch, DPR, colour scheme, reduced motion); no real-device cloud.

## Results

| Gate | Chromium | WebKit (iOS/iPadOS Safari engine) | Firefox |
|---|---|---|---|
| Layout matrix: storefront, admin, Ayini (19 views) × viewports × dark/light | pass | pass (phone, tablet) | pass (laptop, desktop) |
| TV 720p / 1080p / 4K (text, focus ring, no focus trap, overscan, overflow) | 105 pass | n/a | n/a |
| Behaviours: rotate, reduced motion, 200% text, colour scheme, print, safe-area | 36 pass | 36 pass | 36 pass |
| axe WCAG 2.1 A/AA at phone, tablet, laptop, TV | 24 pass | n/a | n/a |
| Ayini flow at 390, 820, 1440, 1920 px | pass | n/a | n/a |
| Platform `npm run check` (format, lint, types, 110 tests, migrations, secrets, build) | pass | n/a | n/a |
| Functional e2e (fake Firebase) incl. all 11 admin tabs × 8 viewports, storefront × 7 viewports | 5 pre-existing failures* | not supported** | 5 pre-existing failures* |

\* The same 5 checks fail on the untouched baseline (`persistence, clear board and lock` scenario: "clear board empties every card", "every storefront collection is emptied", "customer device forgets its saved orders", "customer order list shows nothing", "admin board is empty"). Not caused by this work; left alone.
\*\* Cause found and fixed: WebKit crashed on the View Transitions API (tab and theme switches). `compat.js` now disables that API outside Chromium; 0 of 4 crashes after the fix, 4 of 4 before. Re-run the WebKit e2e to confirm the full suite.

## Bugs found and fixed

- Ayini: icon buttons, buttons and chips under 40 px on touch; heat map overflowed phones; alert rows and wide cards clipped at 280 px; bottom nav ignored notch/home-bar safe areas; no larger-screen scaling for TVs/4K; sidebar and top bar inside the TV overscan margin.
- Storefront: looping animations ignored reduced motion; 200% text overflowed (hero grid, headline, stats, search, diet filter, category header, top bar); top bar and parking nudge inside TV overscan.
- Admin: counter (billing) tab overflowed 1200–1700 px on phones and tablets; decorative 3D cube could intercept clicks on the sign-in form; text too small at 1080p.

## Known limits

- TV: remote key codes and OEM browsers (Tizen, webOS, Fire TV) can't be emulated. Real sets overscanning more than 2.5% may still crop edges.
- Ayini on 4K monitors at 100% scale uses CSS `zoom` (Chromium, Safari, Firefox 126+).
- Real-device testing (physical iOS Safari, Android, TVs) remains a manual step.

## Run it

`powershell tests\run-devices.ps1` (add `-Quick` for the inner loop). Logs go to `tests/reports/devices/`.
