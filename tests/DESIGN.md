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

## Rules

1. New component? Take size, radius, shadow and colour from tokens — never literals.
2. One radius per role (small controls, medium surfaces, large overlays, pills).
3. Only `transform` / `opacity` / `clip-path` animate; reduce-motion fallbacks live in `brand.css`.
4. Shared files (`tokens.css`, `luxe.css`, `editorial.css`, `brand.css`, `motion.js`, `box.js`) are
   byte-identical in both apps — verify with the hash check before committing.
