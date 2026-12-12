# OG Box — motion system v2

**One runtime, one owner per property.** `motion.js` (identical in `storefront/` and `admin/`)
is the only animation engine. `brand.css` holds every brand motion rule. There are no other
motion layers: `motion-extra.js/css` and `cinematic.js/css` were removed and folded in.

## Rules

1. **CSS owns states** (hover, focus, active, `:popover-open`, scroll-timeline where supported).
2. **`LHM` owns events** (add to cart, order success, new order, tab change, toasts).
3. **One writer per element + property.** Long-lived effects call `LHM.own(el, prop)` first;
   a second caller gets `false` and must back off. Never animate a property that CSS is
   already transitioning on the same element.
4. **Compositor only.** `transform`, `opacity`, `clip-path`, `filter`. No layout properties,
   no `box-shadow` tweening, no infinite `requestAnimationFrame` loops.
5. **Reduced motion is not optional.** Every effect checks `LHM.reduce`; `brand.css` mirrors it
   for `prefers-reduced-motion` and `[data-motion="off"]`, and content is never left hidden.

## Registry

| Effect | Owner | Trigger | Properties | Token |
|---|---|---|---|---|
| Reveal (cards, categories, signature, hero mask) | `LHM.reveal` | IntersectionObserver + MutationObserver (debounced) | opacity, transform, clip-path | `--expo` |
| Card tilt + spotlight | `LHM.tilt` | pointermove (fine pointers) | `--mx/--my/--rx/--ry` | `.25s` |
| Scroll progress | `LHM.progress` → `#ogprogress` | CSS scroll-timeline, else rAF | transform | — |
| Count-up | `LHM.count` | IO + rAF once per element | text | 1100 ms |
| Fly to cart | `LHM.fly` | add to cart | transform, opacity | 620–950 ms |
| Cart land | `LHM.sequence('cart-land')` | fly finished | transform | 700 ms |
| Order success | `LHM.sequence('celebrate')` | confirmation dialog opens | transform, canvas particles | ~1.4 s |
| New order (console) | `LHM.sequence('arrive')` | board render, once per id | transform, opacity | spring |
| Board reorder | `LHM.flip` | render | transform (composite add) | `--spring-glide` |
| Tab change | `LHM.sequence('tab')` | nav | transform, opacity | `--spring-snap` |
| Toasts | `LHM.dismiss` + `LHM.flip` | timeout / close | transform, opacity | 300 ms |
| Press feedback | ink ripple (pointerdown) + `:active` scale | pointerdown | transform, opacity | 650 ms |
| Theme + console wipe | `LHM.wipe` | theme toggle, unlock | clip-path | 700 ms |
| Splash | `LHM` (once per session) | first load | opacity | 800 ms |
| Hero levitation | `LHM.parallax` | pointermove + scroll (rAF-throttled) | transform, opacity | — |
| Status pulse / tracker flow | `brand.css` | CSS | transform, opacity, background-position | 1.8–2.4 s |
| Overlay exits (modal, sheet, track view, cart bar, banner, push prompt) | `LHM.hide` | close actions | transform, opacity | 220–260 ms |
| KPI number tween | `LHM.num` | value re-render | text (tabular-nums) | 700 ms |
| Category chip ink | `moveChipInk` + `styles.css` | scroll spy, chip click, filter | transform, width/height¹ | `--spring` |
| Admin tab morph | View Transitions, named `og-main` | `showTab` | cross-fade snapshots | 320 ms |
| Sparkline draw-in | `brand.css` (`ogSparkDraw`) | KPI render (`pathLength="100"`) | stroke-dashoffset | 900 ms |
| Meter / bar fills | `brand.css` (`ogFill`) + width/height transitions¹ | analytics render | transform, width, height | `--spring-soft` |
| Board drag lift + drop settle | `luxe.css` `.ocard.dragging` + `LHM.pop` | HTML5 drag & drop | transform, opacity | spring |
| Empty column breathing | `brand.css` (`ogBreath`) | CSS | transform | 2.8 s loop |
| Order-tracker step pop | `LHM.pop` + `LHM.haptic` | status change while the orders drawer is open | transform | 520 ms |
| Celebrate veil + second volley | `LHM.play(#ogflash)` + delayed `M.confetti` | `celebrate` | opacity, canvas | 700 ms |
| Segmented filter gliders (`.diet`, `.seg`) | `LHM.glider` + `luxe.css` | filter click, tab switch, resize | transform, width/height¹ | `--spring` |
| 3D hero prism core & orbital rings | `box.js` + `editorial.css` | continuous + pointer 3D tilt | transform, opacity | 4.6–22 s |
| Signature & KPI spotlight / tilt | `LHM.tilt` + `luxe.css` | pointermove (fine pointers) | `--mx/--my/--rx/--ry` | `.25s` |
| Cart-land shockwave ring | `LHM.sequence('cart-land')` + `brand.css` | fly finished | transform, opacity | 650 ms |
| Lock screen conic rim & field stagger | `luxe.css` + `LHM.stagger` | console lock open | `--ang`, transform, opacity | `--spring-snap` |

¹ Layout-property transitions (ink and meter/bar width/height) are the documented exception, following the existing `nav-ink` precedent: one small, low-frequency element each, never on scroll or pointer paths.

## Removed duplicates (why v2 exists)

| Duplicate | Was |
|---|---|
| Two fly-to-cart animations | `app.js flyTo` + `cinematic.js flyToCart` → two glyphs per add |
| Two count-ups | `app.js` rAF + `cinematic.js` IO writing the same `[data-count]` |
| Two tilt writers | `app.js` (px) + `motion-extra.js` (%) on the same custom properties |
| Two scroll progress drivers | `box.js` rAF + `luxe.css` scroll-timeline |
| Five reveal systems | `.reveal/.in`, `.cat/.og-in`, `.signature/.og-in`, `.card.reveal` timeline, hero wipe |
| Four pulse loops | `pulse`, `pulse2`, `ogBreath`, `cxBeat` |
| Four sheens | button sweep, `og-shimmer`, `cxSheen`, board `.arrive` sweep |
| Tracker rule conflict | `cinematic.css` vs `luxe.css` on `.tracker .st.done::before` |
| Triple tab enter | `.tab.on` keyframe + `LHM.rise` + `LHM.stagger` |
| Quadruple celebration | modal transition + `og-pop` + cube spin + confetti |
| Four pointer followers | cursor box (forever rAF), magnetic pull, hero parallax, tilt ×2 |

## Verifying

```powershell
node tests\motion\smoke.mjs        # local: one progress bar, one fly per add, brand tokens, reduced motion
node admin\mailer\test.js          # unit
node admin\worker\test.js          # worker
node tests\a11y\axe-audit.mjs https://ogbox.pages.dev/ https://ogbox-admin.pages.dev/
```
