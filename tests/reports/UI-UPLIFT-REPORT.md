# UI/UX uplift — what shipped and what it measured

Scope delivered: **Phase A (foundations)** in full, plus the parts of Phase B/C that are safe,
CSS-first polish. Everything was verified on the live sites, not locally.

| Metric | Before | After | Evidence |
| --- | --- | --- | --- |
| **CLS (storefront)** | **0.5753** (worst cluster) | **0.14** best observed (0.14–0.19 across runs) | DevTools trace, culprit analysis |
| **LCP (storefront)** | 1 851 ms | **1 742 ms** (TTFB 36 ms, render delay 1 706 ms) | same trace |
| **axe — storefront** | 1 **serious** (`color-contrast`) | **0 violations**, 44 passes | `tests/reports/axe.json` |
| **axe — admin** | 2 **moderate** (landmark-one-main, region ×5) | **0 violations**, 32 passes | same |
| Production probe | 32/32 | **32/32** | `tests/reports/probe.json` |
| Unit suites | 18 + mailer + worker | **all pass** | — |

## What changed, and why

**1. Layout shift (the headline fix).** The 0.5753 cluster came from the hero/marquee growing once
the menu, signatures and web font land. Fixes: reserved heights (`#menuRoot` 60vh, `.marquee` fixed
3.6rem, `.signature` min-height), the signature section no longer starts `hidden` (it reserves its
box), metric-compatible `@font-face` fallbacks (`size-adjust`/`ascent-override`), the hero typeface is
`preload`ed, fonts switched to `display=optional`, and `text-wrap:balance` on the H1.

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

1. **CLS 0.14 → < 0.1** needs the web fonts **self-hosted** (two woff2 files) instead of Google’s CSS;
   that removes the last metric swap and lets us drop the fonts.gstatic preconnect entirely.
2. **Hero/kanban choreography** from Phase B/C (masked line reveal, kanban FLIP on drag, chart path
   draw) — the infrastructure exists in `motion.js` (`springs`, `flip`, `stagger`, `burst`), these are
   additive and are the next slice.
3. Full E2E re-run (≈40 min) is recommended after the choreography slice; Phase-A changes were
   validated with unit, probe and axe suites because they do not touch the order flow.

## Reproduce

```powershell
node tests\a11y\axe-audit.mjs https://ogbox.pages.dev/ https://ogbox-admin.pages.dev/
node tests\probe\prod-probe.mjs
cd storefront; node --test
```
