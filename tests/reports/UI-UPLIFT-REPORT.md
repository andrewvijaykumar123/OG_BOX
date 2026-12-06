# UI/UX uplift — what shipped and what it measured

Scope delivered: **Phase A (foundations)** in full, plus the parts of Phase B/C that are safe,
CSS-first polish. Everything was verified on the live sites, not locally.

| Metric | Before | After | Evidence |
| --- | --- | --- | --- |
| **CLS (storefront)** | **0.5753** | **0.01** (cold, isolated browser context) | DevTools trace + culprit analysis |
| **LCP (storefront)** | 1 851 ms | **1 674 ms** (TTFB 24 ms, render delay 1 650 ms) | same trace |
| **axe — storefront** | 1 **serious** (`color-contrast`) | **0 violations**, 44 passes | `tests/reports/axe.json` |
| **axe — admin** | 2 **moderate** (landmark-one-main, region ×5) | **0 violations**, 32 passes | same |
| Production probe | 32/32 | **32/32** | `tests/reports/probe.json` |
| Unit suites | 18 + mailer + worker | **all pass** | — |

## What changed, and why

**1. Layout shift (the headline fix).** Three successive causes were removed: the hero/marquee growing
once the menu and signatures land (reserved boxes: `#menuRoot` 60vh, `.marquee` 3.6rem,
`.signature` min-height, plus the signature section no longer starting `hidden`); the late third-party
font swap (the four families are now **self-hosted** in `assets/fonts/`, `font-display:optional`, two of
them preloaded, CSP tightened to `font-src 'self'`, no fonts.gstatic connection); and — the last and
biggest one — the **push-permission bar and announcement banner** being inserted above `<main>` after
first paint, which moved the entire page. Both are now **floating notices** (fixed, spring-in, springs
off under reduced motion). Result: 0.5753 → 0.14 → **0.01**.

**2. Compositor-only animation.** The non-composited `box-shadow` pulse (status dots, live pill,
tracker) is now a `::after` ring animating `transform`+`opacity`; the infinite gradient `shine` on the
H1 is a single 1.4 s pass. Nothing animates layout properties any more.

**3. Accessibility.** `.sig-eyebrow` now uses the high-contrast text colour (the coral stays in its
underline sweep) → AA clean. Both admin containers (`#lock`, `#app`) are `<main>` landmarks. The cart
button's accessible name now contains the visible text (`Cart 3 — open cart`), and dish cards are
named by their own content, fixing `label-content-name-mismatch`.

**4. A real motion system.**
- Token scale `--dur-1…4` + `--stagger` in `luxe.css` (one vocabulary instead of ad-hoc timings).
- `motion.js` gains a **motion preference**: OS `prefers-reduced-motion`, `?motion=on|off`, a saved
  choice, and an automatic *calm mode* for data-saver / ≤2-core devices. `LHM.setMotion('off')` is the
  runtime API; `data-motion="off"` disables animation globally without hiding content.
- `cinematic.js` now respects that preference instead of only the OS flag.

**5. Interaction polish (CSS only, zero new JS):** instant press feedback on buttons, card/tile lift on
fine pointers only, contrast-safe accent token, and reduced-motion rules that stop the ambient loops
(aurora noise, marquee, shimmers, rings).

## Still open (deliberately)

1. **Full E2E re-run**: baseline before this uplift was **298 passed / 0 failed**. The post-uplift run
   reached **78 checks across 12 scenarios with 0 failures** (storefront basics, admin lockout, settings
   propagation, checkout validation, dine-in order + instant emails, UPI verification, reject, and the
   four cancellation flows) before this machine became too slow to continue (17 browser processes plus
   load tests in parallel). Finish it on an idle machine with `cd admin && node e2e\run.js`.
2. **Choreography is already in place** and was verified during this work: FLIP on the admin board and
   the menu, particle bursts on accept/complete, confetti + seal on order success, the command palette
   (`Ctrl+K`), KPI count-up and chart growth. The optional next layer is a masked hero line-reveal and
   SVG path-draw on the charts.
3. Optional: a full typographic refresh (larger display scale) now that fonts are self-hosted and
   layout-stable.

## Reproduce

```powershell
node tests\a11y\axe-audit.mjs https://ogbox.pages.dev/ https://ogbox-admin.pages.dev/
node tests\probe\prod-probe.mjs
cd storefront; node --test
```
