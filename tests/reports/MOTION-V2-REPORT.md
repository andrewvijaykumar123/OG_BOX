# OG Box — Motion System v2 (one owner per animation)

**Shipped:** 2026-12-07 · commits on `main` · deployed to `ogbox.pages.dev` and `ogbox-admin.pages.dev`.

## 1. What the logo dictated

The mark is an isometric **cube** with the letters punched out, an **orange→green** gradient across
the faces, a **levitating cup** with **splash droplets and steam**, on warm **cream** with heavy black
geometric type. That reads as four motion motifs: assembly/open, levitation, splash+steam, and flow.

The app was animating a different story: its second brand colour was **pink** (`#ff3d77`), its cube
only spun in a corner, and its particles were generic gold sparks. v2 corrects the language:

| Logo element | Motion rule now |
|---|---|
| Cube with punched letters | the cube assembles on launch, **opens** on order success, spins idle in the console |
| Orange → green gradient | `--og-flow` drives progress, tracker light, sheen, KPI underlines, confetti |
| Splash droplets | `LHM.splashAt()` on adds and confirmations |
| Steam | `LHM.steamAt()` for hot states |
| Levitating cup | hero box levitates (pointer + scroll parallax, one loop) |

## 2. Duplicate register — all 14 resolved

| # | Duplicate | Resolution |
|---|---|---|
| D1 | Two fly-to-cart (`app.js flyTo` + `cinematic.js flyToCart`) | one `LHM.fly`; **verified 1 fly per add** |
| D2 | Two count-ups writing `[data-count]` | one `LHM.count` (IO + rAF, once per element) |
| D3 | Two tilt writers on `--mx/--my/--rx/--ry` | one `LHM.tilt` pointer writer |
| D4 | Two scroll-progress drivers (`box.js` rAF + `luxe.css` timeline) | one `#ogprogress`: CSS timeline where supported, else `LHM.progress` |
| D5 | Five reveal systems | one `LHM.reveal` (`.reveal`, `.cat`, `.signature`, `[data-reveal]`, hero mask) |
| D6 | Four pulse loops (`pulse`, `pulse2`, `ogBreath`, `cxBeat`) | `pulse2` and `ogBreath` deleted; one pulse + one beat remain |
| D7 | Four sheens (button sweep, `og-shimmer`, `cxSheen`, board sweep) | `og-shimmer` deleted; one `.og-sweep`, board sweep kept as its own sequence |
| D8 | `.tracker .st.done::before` defined in two layers | single rule with `--og-flow` |
| D9 | Triple tab enter (keyframe + rise + stagger) | one `LHM.sequence('tab')` |
| D10 | Quadruple celebration | one `LHM.sequence('celebrate')` (cube open + confetti + seal spark + haptic) |
| D11 | Four pointer followers (cursor box, magnetic, parallax, tilt ×2) | cursor box deleted; magnetic + tilt + parallax each single-owner |
| D12 | Two circle-wipe idioms | one `LHM.wipe` (theme toggle and console unlock) |
| D13 | Triple press feedback | ink ripple (one) + `:active` scale (one) |
| D14 | Two number idioms (`og-tick` vs count-up) | `og-tick` deleted; `LHM.count` everywhere |

Also removed: the untracked `_source/`/`_deploy/` mirrors are out of the edit path, and the shared files
(`motion.js`, `brand.css`, `box.js`) are **byte-identical** in both apps (hash-verified).

## 3. Architecture

```
fonts.css → styles.css (structure/state) → luxe.css → editorial.css (theme) → brand.css (brand motion)
                                                  5 layers, down from 7

motion.js  (the only engine: registry, springs, FLIP, particles, fly, reveal, count,
            progress, wipe, sequences, splash, tilt, parallax, press)
box.js     (cube mount + topbar state)
app.js     (app logic; calls LHM primitives)
```

**The registry is the guarantee.** Long-lived effects claim an element+property
(`LHM.own(el, 'transform')`); a second claimant gets `false` and backs off. So a future feature
that tries to animate the same property on the same element cannot double-fire — it simply
doesn't run. The full table is in `tests/motion/MOTION.md`.

Added primitives: `LHM.fly`, `LHM.reveal`, `LHM.count`, `LHM.progress`, `LHM.wipe`,
`LHM.sequence`, `LHM.splashAt` / `LHM.steamAt` (droplet and steam particle kinds), and
`LHM.own` / `LHM.release`.

## 4. Gates

| Gate | Result |
|---|---|
| Local motion smoke (`node tests/motion/smoke.mjs`) | **20 / 20** |
| Mailer unit | pass |
| Worker unit | pass |
| Production probe | **32 / 32** (incl. `lh-shell-v8`) |
| axe WCAG 2.1 AA — storefront | **0 violations**, 44 passes |
| axe WCAG 2.1 AA — console | **0 violations**, 32 passes |
| Shared-file parity (`motion.js`, `brand.css`, `box.js`) | identical in both apps |
| Deleted layers | `cinematic.js/css`, `motion-extra.js/css` → 404 on cache-bust |

The smoke test asserts what used to be broken: exactly **one** `#ogprogress`, exactly **one**
`.og-fly` per add, **nothing left hidden** above the fold after reveal, brand tokens applied,
and reduced motion never hides content or shows the splash.

## 5. Extending it safely

1. Add the row to `tests/motion/MOTION.md` **first** (owner, trigger, properties, token).
2. If it is long-lived, claim with `LHM.own(el, prop)`.
3. If it is event-driven, write it as a `LHM.sequence` name rather than an ad-hoc animation.
4. Animate `transform` / `opacity` / `clip-path` only, and check `LHM.reduce`.
5. Run `node tests/motion/smoke.mjs` before deploying.

## 6. Regression caught by live E2E (fixed)

**Symptom:** adding an item showed *"Something went wrong. Please reload the page if it misbehaves."*

**Cause:** when `LHM.fly` was rewritten to accept an element *or* a rect, the parameter was renamed
`toEl` → `to`, but the landing callback still called `M.sequence('cart-land', toEl)`. The flight
started, the item left the card, then the landing threw `ReferenceError: toEl is not defined` — an
unhandled rejection, which the storefront's error watchdog turns into that toast.

**Why the gates missed it:** the smoke test counted `.og-fly` 400 ms after the click and asserted
"no page errors" *before* interacting. The flight lands after ~650–950 ms, so the failing line never
ran inside the assertion window.

**Fix and guard:**
- `land` now uses `to`; both apps redeployed (`motion.js?v=20261207c`).
- The smoke test waits past the flight and asserts three things: one fly, **the landing runs without a
  page error**, and the cart count increments (22 checks).
- New live E2E: `tests/e2e/add-item.mjs` (three adds, drawer, totals, toast + stack capture) and
  `tests/e2e/admin-load.mjs` (lock screen, theme wipe, runtime, no errors).

**Live verification after the fix**

| Check | Result |
|---|---|
| Storefront: 3 adds | count 0→1→2→3, one fly each, **no toasts, no errors** |
| Storefront: cart drawer | opens with `Chai ₹25 each − 3 + = ₹75` |
| Console: lock screen + fields, `LHM v2`, one bar, no legacy scripts | pass |
| Console: theme toggle through `LHM.wipe` | `dark → light` |
| Console: page errors | none |
