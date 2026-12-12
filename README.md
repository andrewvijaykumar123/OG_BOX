# OG Box — Storefront + Admin Console + Cloudflare Worker

A single repository for the **OG Box** ordering platform: a customer storefront, a
kitchen/admin console, and a Cloudflare Worker that sends order email and Web Push
notifications. Built as a separate, rebranded application for OG Box — it does **not**
touch the Laural's Haven deployment (different Firebase project, Worker, KV namespace,
repo and domains).

## What's inside

```
og-box/
├─ storefront/         Customer PWA (menu, cart, UPI, live tracking, events, free perks, feedback)
│  ├─ index.html       App shell (brand, meta, manifest, icons)
│  ├─ app.js           Storefront logic (Firebase realtime orders)
│  ├─ core.js          Shared menu + Firebase layer (identical in admin)
│  ├─ mailtpl.js       Email + invoice templates (shared)
│  ├─ map.js / map.css Live delivery map (Leaflet, bundled in vendor/)
│  ├─ motion.js        Motion kit: springs, FLIP, particles, haptics
│  ├─ styles.css / luxe.css  Layout + design system
│  ├─ fb-config.js     Firebase + push config (FILL THIS IN — see below)
│  ├─ manifest.webmanifest, sw.js, pwa.js, assets/  PWA + icons
├─ admin/              Kitchen/admin console (same shared files + worker)
│  ├─ index.html, app.js  Kanban board, analytics, menu & stock, perks, settings
│  ├─ firestore.rules  Security rules (update ADMIN UIDs for OG Box)
│  ├─ wrangler.toml    Cloudflare Worker config (name: ogbox)
│  ├─ worker/relay.js  Email relay + Web Push
│  ├─ mailer/, tools/, e2e/  Scheduled mailer, VAPID keygen, tests
└─ .github/workflows/  CI, gated deployment, scheduled mailer and daily report
```

## Ayini (multi-brand platform console)

`ayini/` is a separate site, **Ayini - A Cornerstone Tech Product** (`https://ayini-1q7.pages.dev`), for operating many restaurant brands
(one tenant each, with their branches), reading cross-brand and per-branch business insights, and controlling each tenant: lifecycle,
plans and quotas, guardrails, central menu publishing, remote config, billing and support access. It runs on the `platform/` Worker.
See [docs/AYINI.md](docs/AYINI.md); deploy with `deploy-ayini.ps1`.

## Branding

- Name: **OG Box** • palette: electric coral → magenta on cool charcoal • fonts:
  Bricolage Grotesque / Sora / Space Grotesk • responsive dark & light themes •
  animation-rich (springs, scroll reveals, marquee, hover tilt, confetti) • installable PWA.

## 1. Firebase (new project, keep Laural's Haven separate)

1. Create the Firebase project **`ogbox-d0c4d`** (keep Laural's Haven separate).
2. Enable **Authentication → Email/Password** and create the OG Box admin user(s).
3. Create **Firestore** (production mode) and publish `admin/firestore.rules`. The allowlist is by
   email in `isAdmin()`/`isOwner()`; keep it identical to `ADMIN_EMAILS` in `admin/wrangler.toml`.
4. Copy the web app config into **both** `storefront/fb-config.js` and `admin/fb-config.js`.
5. Authorise `ogbox.pages.dev` and `ogbox-admin.pages.dev` under Authentication → Settings → Authorized domains.

## 2. Cloudflare Worker (email + push)

```bash
cd admin
npx wrangler kv namespace create PUSH      # copy the id into wrangler.toml
node tools/gen-vapid.mjs                   # keep the private key safe; put public key in fb-config.js
npx wrangler secret put GMAIL_APP_PASSWORD # sender Gmail app password — this is what turns emails on
npx wrangler secret put GH_TOKEN           # fine-grained token for this repo (mailer workflows)
npx wrangler secret put VAPID_PRIVATE_JWK  # the private JWK from gen-vapid
npx wrangler deploy                        # -> https://ogbox.<account>.workers.dev
```
Update `ADMIN_EMAILS`, `ADMIN_ORIGINS` and `SHOP_ORIGINS` in `wrangler.toml`, and `LH_PUSH.url` /
`LH_PUSH.key` in `fb-config.js`. Origins are allowlisted per route; never use `*`. `GET /health`
reports the deployed version and which integrations are configured without exposing secrets.

### Emails (same setup as Laural's Haven, separate credentials)

Emails are sent from the mailbox in `SENDER` (`worker/relay.js`, `mailer/io.js`), today
`andrewvijaykumar123@gmail.com`. To use another mailbox, set `GMAIL_USER` too (the Worker and
both workflows read it). Two independent paths, both required for the full feature:

| Path | What it sends | Needs |
| --- | --- | --- |
| Instant (`POST /send`, admin console open) | confirmation, invoice, rejection, cancellation within seconds | Worker secret `GMAIL_APP_PASSWORD` + published `mail`/`mailq` rules |
| Scheduled (`.github/workflows/mailer.yml`, `daily-report.yml`) | safety net every 15 min + nightly owner report | repo secrets `GMAIL_APP_PASSWORD` and `FIREBASE_SERVICE_ACCOUNT` (the service-account JSON key) |

`GMAIL_APP_PASSWORD` is a Google **app password** (Google Account → Security → 2-Step
Verification → App passwords), not the account password. Settings → Email notifications in the
admin console shows which path is live on that device.

## 3. Host on Cloudflare Pages (fully on Cloudflare)

Static site, no build step:

```bash
npx wrangler pages deploy storefront --project-name ogbox       # customer site
npx wrangler pages deploy admin      --project-name ogbox-admin # console
```

Or connect this repo in the Cloudflare dashboard with two Pages projects:
- **ogbox** → build command empty, output directory `storefront`
- **ogbox-admin** → build command empty, output directory `admin`

## 4. Invoice

The invoice + order emails live in `admin/mailtpl.js` (shared into the storefront at build
copy). Edit the `SHOP`, `BRAND`, and `CAFE` constants (name, phone, map link) and `TAX_NOTE`
there to change the invoice. Keep `core.js`, `mailtpl.js`, `map.js`, `motion.js`, `pwa.js`,
`sw.js`, `styles.css`, `luxe.css` identical between `storefront/` and `admin/`.

The invoice number **is** the order id, and OG Box order ids start with `OG-` (for example
`OG-7KQ2M9XPR4`), so every bill, email subject and PDF is branded `OG-…`. Ids created before
the rebrand still start with `LH-`; new orders never use that prefix, but the old ones keep
opening (bill, history, feedback) because validation accepts both.

## 5. Free perks: parking and kids play-area tokens

Both are free amenities, advertised on the storefront (hero strip, marquee and footer), and switched on/off
per feature in the admin console → **Perks** tab. The switches live in `config/perks` (public read, admin
write; a missing or older document reads as off, and the rules refuse token writes while a switch is off).

| Feature | Customer flow | Admin flow |
| --- | --- | --- |
| Parking token — `parking` + `pstatus`, ids `PK-…` | Get a token instantly from **Perks & tokens** and show it at the parking area | See every token; **Mark car out** when the car leaves |
| Kids play area — `kids` + `kstatus`, ids `KD-…` | Request a token (parent, phone, 1–6 children, optional note) and follow approval, the live play timer and the total time played | **Approve** or decline, then **Start play** / **End play**; the parent sees how long their children played (`ps`/`pe` on the status document) |

Publish the updated `admin/firestore.rules` before switching either on (the console copy says so too).

## 6. Tests

```bash
npm test                    # syntax + storefront + mailer + Worker suites
npm run test:ci             # exactly what GitHub Actions runs
cd admin && node e2e/run.js # full browser suite (needs playwright-core and Microsoft Edge)
```

CI runs on every push and pull request. Deployment to Cloudflare runs only after the same checks
pass on `main`. The scheduled mailer has a 15-minute safety net and the report runs at 23:59 IST.

> Note: `firebase config`, Gmail credential, VAPID keys and Cloudflare/GitHub tokens are
> **placeholders/secrets** and must be set for the live app; the UI, PWA, menu and design
> work without them.

## 7. Platform (multi-tenant backend)

A server-side platform for POS/KOT, payments and GST, inventory, CRM, delivery, reservations, analytics, an AI assistant,
accounting exports and a public API lives in [platform/](platform) (Cloudflare Worker + D1). It runs alongside the storefront
and console above without changing them. Start with [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md), then
[docs/SETUP.md](docs/SETUP.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/API.md](docs/API.md), [docs/TAX.md](docs/TAX.md) and [docs/RUNBOOK.md](docs/RUNBOOK.md).
