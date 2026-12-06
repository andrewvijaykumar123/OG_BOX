# OG Box — design system

One source of truth: **`tokens.css`** (loaded first, identical in both apps). No other file declares a
raw colour, radius, shadow or font size.

## Load order

```
tokens.css   palette + shape + space + elevation + type + motion scales
fonts.css    self-hosted WOFF2 faces + metric-compatible fallbacks
styles.css   structure and component layout
luxe.css     editorial surface treatment
editorial.css theme extras (aurora, numerals, glass)
brand.css    brand motion (reveal, tilt, flow, sweep, progress) + reduced-motion rules
```

## Shape

| Token | Value | Use |
|---|---|---|
| `--r-xs` | 6px | badges, tags, count bubbles |
| `--r-sm` | 10px | buttons, inputs, icon buttons, list rows |
| `--r-md` | 16px | cards, panels, KPIs, board columns (`--radius` alias) |
| `--r-lg` | 24px | drawers, modals, lock card |
| `--r-full` | 999px | pills (live status, chips, eyebrows) |

## Space

`--sp-1 .25rem · --sp-2 .5rem · --sp-3 .75rem · --sp-4 1rem · --sp-5 1.5rem · --sp-6 2rem · --sp-7 2.5rem · --sp-8 3rem`

## Elevation

`--shadow-sm` (rows) · `--shadow-md` (hover) · `--shadow-lg` (dialogs, `--shadow` alias) · `--ring` hairline.

## Type

Families: `--serif` Bricolage Grotesque (display) · `--font` Sora (UI) · `--caps` Space Grotesk
(eyebrows) · `--mono` numerals/IDs.
Sizes: `--fs-caption .72 · --fs-sm .85 · --fs-md 1 · --fs-lg 1.25 · --fs-xl 1.75 ·
--fs-2xl clamp(2rem,4.2vw,2.75) · --fs-display clamp(2.5rem,8vw,5.2vw)`.
Line heights `--lh-tight 1.05`, `--lh-body 1.55`.

## Brand flow

`--og-flow` is orange→green and is the **only** energy gradient (progress, tracker, sweep, KPI).
Pink is gone from the palette; red/amber are reserved for alerts.
`--gold` is the orange edge gradient used by primary buttons.

## Motion

`--dur-1..4` (120/200/320/480ms), `--stagger 45ms`, `--ease`, `--expo`, `--spring*`.
`motion.js` overwrites the spring values at runtime; the registry in `tests/motion/MOTION.md`
decides who may animate what.

## Composition (P2)

- **Hero** is a two-column bento: copy left (eyebrow, display headline, lead, CTAs, stats), the isometric cube right as the hero object (`.float-layer`), with a radial halo and a slow ambient drift (`.hero::after`). Below 1080px it stacks, cube first-class at 140–200px.
- **Dish cards are media-first**: a full-width `.emoji` tile (16/10, 21/9 for bestsellers), then name + diet/bestseller chips, description, then price + stepper. Bestsellers span two grid columns at ≥1300px (`.card.is-best`).
- **Category rail**: at ≥1280px the chip bar becomes a sticky vertical rail in a 13.5rem column, menu content in the second column.
- **Signature** stays a scroll-snap rail, now with a right-edge fade so it reads as continuing.
- **Drawers** are side sheets on desktop and bottom sheets (grab handle, 88dvh cap) below 720px.

## Console (P3)

- **KPI sparklines**: each of *Orders today* and *Sales today* carries a 7-day inline SVG area+line (`last7()` → `spark()`), rendered from the same live order map.
- **Prep timer ring**: every order card shows a ring whose dash offset is elapsed ÷ target prep time (`LH.getCfg().prep`), coloured by the column status.
- **Board drag**: picked-up cards lift (scale, rotate, shadow) and columns highlight on hover.
- Charts stay bar-based with the `ogBarGrow` scale-Y draw; an area chart is the next increment.

## First paint & empty state

- `#menuRoot` ships a `.skeleton-grid` (six shimmer tiles) that is replaced the moment the menu renders — no blank shell.
- `.empty` carries the box mark above the "nothing matches" message.

## Kitchen ribbon (the menu ticker)

`.marquee` is a 4.4rem reserved lane (no CLS) with:
- a **masked mouth** (`linear-gradient` mask so chips fade at both edges),
- a 2px **brand-flow underline** animated with `ogFlow`,
- chips: `.mq-item` = emoji tile + name (Sora) + price (mono, accent), tinted by the section's ramp hue,
- speed derived from width (~85px/s → `--mq-dur`), so menu edits never change the feel,
- pause on hover **and** focus-within; reduced motion swaps to a native horizontal scroll lane.

## Animated backdrop

`.aurora` is `var(--bg)` plus **three drifting blobs** (`.aurora i`): brand accent, secondary accent and ember, blurred, transform-only, 34–42 s alternate. Static under reduced motion; the grain overlay stays on `.aurora::after`.

## Two colour identities

`<html data-app="storefront">` (kitchen) vs `<html data-app="console">` (control room), branched in `tokens.css`:

| Role | Storefront | Console |
|---|---|---|
| Surface / card | ink `#07070c` / `#12121c` | graphite `#0b0e14` / `#121826` |
| Light | cream `#faf8f4` | cool paper `#f5f8fb` |
| Accent | orange `#ff6a3d` | teal `#4cc9f0` (light `#0e7490`) |
| Secondary | leaf `#2fd465` | violet `#8b8ff7` (light `#6366f1`) |
| Flow | orange→green | teal→violet |

Status colours stay semantic in both apps, and `.logo span`/`.brand-mark` are pinned to `--gold` so the console still carries the OG Box orange mark. Both palettes were axe-checked: **0 violations, 44/32 passes**.

## Rules

1. New component? Take size, radius, shadow and colour from tokens — never literals.
2. One radius per role (small controls, medium surfaces, large overlays, pills).
3. Only `transform` / `opacity` / `clip-path` animate; reduce-motion fallbacks live in `brand.css`.
4. Shared files (`tokens.css`, `luxe.css`, `editorial.css`, `brand.css`, `motion.js`, `box.js`) are
   byte-identical in both apps — verify with the hash check before committing.
