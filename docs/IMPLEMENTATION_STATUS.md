# OG Box platform: implementation status

Last updated: 2026-12-07. Everything below lives in [`platform/`](../platform) and runs alongside the existing storefront and
admin console (`storefront/`, `admin/`), which were left untouched. Status values: **DONE** (code + tests), **PARTIAL**,
**BLOCKED** (needs credentials or hardware that were not available), **NOT STARTED**.

## Quality gate (run from `platform/`)

| Gate | Command | Result |
| --- | --- | --- |
| Dependency install | `npm ci` | pass |
| Formatting | `npm run format` | pass |
| Lint | `npm run lint` | pass (0 findings) |
| Type-check | `npm run typecheck` | pass for `src/` and `scripts/` (JSDoc + `checkJs`; `strictNullChecks` is off, tests are not type-checked) |
| Unit + integration + E2E | `npm test` | 81 tests pass |
| Migration from a clean database | `test/unit/kernel.test.js` | pass |
| Migration from the previous schema | same test (`0001` then `0002`, data preserved) | pass |
| Production Worker bundle | `npm run build` | pass (no Node-only modules in the bundle) |
| Dependency audit | `npm audit --audit-level=high` | 0 vulnerabilities |
| Secret scan | `npm run secrets` | clean (public Firebase web key allow-listed by path) |
| Tenant-crossing security tests | `test/e2e/security.test.js` | pass |

Not run: live-provider checks, a real D1 database, browser/UI tests for the new domains (see Blocked and Risks).

## Dependency-aware build order (as implemented)

1. Kernel: money/GST types, errors, validation, DB port (node:sqlite + D1), migrations, tenant/outlet-scoped repository
   with compare-and-set, audit, ledger, outbox, idempotency.
2. IAM: roles, permissions, request context, approvals (maker-checker).
3. Catalogue and organisation (brand, outlet, tax profile, policy).
4. Operations: tables, orders, KOT/KDS, billing, shifts, printing, offline sync.
5. Payments and GST invoicing, refunds, reconciliation, deposits.
6. Inventory (recipes, stock, procurement), then CRM/loyalty/promotions/WhatsApp, delivery, reservations/events/amenities.
7. Insights, forecasting, AI assistant, accounting exports, webhooks, privacy, auth/sessions/API keys, REST API and Worker.

## Requirement matrix

Tests are in `platform/test/`: `unit/` (kernel, money, tax) and `e2e/` (pos, payments, offline, inventory, engage, delivery,
guest, security, insights, api, extras).

### A. POS, tables and kitchen

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| A1 | Floor/table map, QR per table, table sessions | DONE | `src/ops/tables.js` | pos | Signed QR (HMAC over tenant, outlet, table); table x/y stored, no drawing UI |
| A2 | Captain ordering | DONE | `src/ops/orders.js`, `src/iam/rbac.js` | pos | `captain` role; service/API level, no captain UI |
| A3 | Hold/resume, merge/transfer/split tables | PARTIAL | `orders.js`, `tables.js` | pos | Hold, resume, merge, transfer done; un-merging a merged table group is not implemented |
| A4 | Split bill by item, quantity, customer | DONE | `src/ops/billing.js` | pos | Also equal shares; one GST invoice per bill |
| A5 | KOT create/reprint/cancel, station routing | DONE | `src/ops/kitchen.js` | pos | Reprints are marked DUPLICATE |
| A6 | Kitchen display, configurable statuses, SLA timers | DONE | `kitchen.js`, `org.js` policy | pos | `board()` data and statuses; no KDS screen |
| A7 | Discounts, comps, voids, refunds with approval | DONE | `approvals.js`, `orders.js`, `payments.js` | pos, payments, insights | Requester can never approve own request |
| A8 | Cash drawer, shifts, denominations, Z-report | DONE | `src/ops/shifts.js` | pos, payments | Expected vs counted cash per shift |
| A9 | 58/80 mm ESC/POS through an adapter | DONE | `escpos.js`, `print.js` | pos | Memory and HTTP-bridge adapters; printing on real hardware is BLOCKED (no printer) |
| A10 | Offline queue, idempotent sync, conflicts | DONE | `src/client/queue.js`, `src/ops/sync.js` | offline | Browser storage adapter (IndexedDB) is not included; `MemoryStorage` is the reference |

### B. Payments and India tax

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| B1 | UPI, cash, card, COD, pay-at-counter | DONE | `src/pay/payments.js` | payments | |
| B2 | Razorpay/Cashfree/PhonePe adapter pattern | DONE / BLOCKED | `src/pay/providers.js` | payments | Contract, request signing and webhook verification tested; live-credential verification BLOCKED |
| B3 | Webhook signatures, idempotency, reconciliation | DONE | `payments.js` | payments, api | Event ids de-duplicated; amount mismatch quarantined |
| B4 | Partial/full refunds, failed-payment recovery | DONE | `payments.js` | payments | Stale-pending polling and retry |
| B5 | GST invoices: CGST/SGST/IGST, HSN/SAC, inclusive/exclusive | DONE | `src/tax/gst.js`, `src/pay/invoices.js` | unit, pos | Integer paise, basis points, 16-char invoice numbers |
| B6 | Credit notes, settlements, tax summaries, cash reconciliation | DONE | `invoices.js`, `payments.js` | payments, insights | |
| B7 | Configurable rules, professional-review note | DONE | `docs/TAX.md` | unit | |

### C. Inventory, recipes, procurement

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| C1 | Ingredients, units, conversions | DONE | `src/inventory/units.js` | inventory | Exact integer conversion |
| C2 | Recipes, sub-recipes, yield, versioning | DONE | `recipes.js` | inventory | Cycle detection |
| C3 | Consumption from completed/cancelled orders | DONE | `stock.js`, `platform.js` | inventory | Idempotent per order; started-then-cancelled is written off |
| C4 | Opening, purchase, transfer, wastage, adjustment, closing | DONE | `stock.js` | inventory | Closing via physical count |
| C5 | Weighted-average valuation, food cost | DONE | `stock.js`, `reports.js` | inventory | |
| C6 | Min/reorder points, low-stock alerts | DONE | `stock.js` | inventory | `stock.low` event once per crossing |
| C7 | Suppliers, requisitions, PO, GRN, purchase invoice | PARTIAL | `procurement.js` | inventory | Requisitions are recorded; converting them to a PO is manual |
| C8 | Short/rejected quantities, price history | DONE | `procurement.js` | inventory | Three-way invoice match |
| C9 | Prevent negative stock | DONE | `stock.js`, `orders.js` | inventory | Policy `allowNegativeStock` |

### D. CRM, loyalty, engagement

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| D1 | Customer 360 | DONE | `src/engage/customers.js` | engage | Contact data AES-GCM encrypted; keyed-hash lookups |
| D2 | Segments | DONE | `customers.js` | engage | new, repeat, VIP, dormant, birthday, high-value |
| D3 | Points, tiers, cashback, referrals, coupons, BOGO, happy hour | DONE | `promotions.js` | engage, extras | |
| D4 | Validity, outlet/channel limits, stacking, abuse prevention | DONE | `promotions.js` | engage | Per-customer, global and daily-velocity limits |
| D5 | WhatsApp adapter, approved-template workflow | DONE / BLOCKED | `notifications.js` | engage | Meta Cloud API shapes; live verification BLOCKED |
| D6 | Transactional notifications, opt-in/out, consent log, history | DONE | `notifications.js`, `customers.js` | engage | Quiet hours and weekly cap for marketing |
| D7 | Feedback categories, cases, resolution, reputation | DONE | `feedback.js` | engage | |

### E. Delivery

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| E1 | Rider authentication, availability | DONE | `src/delivery/delivery.js`, `src/iam/auth.js` | delivery | Riders sign in like staff (`rider` role) |
| E2 | Assignment/reassignment, accept/reject | DONE | `delivery.js` | delivery | Offer expiry moves to the next rider |
| E3 | GPS, navigation link, ETA, live tracking | DONE | `delivery.js` | delivery, extras | |
| E4 | OTP and proof of delivery | DONE | `delivery.js` | delivery | Lock-out and manager override with reason |
| E5 | COD collection, rider settlement | DONE | `payments.js`, `delivery.js` | delivery | |
| E6 | Failed-delivery reasons, SLA alerts, heatmaps | DONE | `delivery.js` | delivery | |
| E7 | Pluggable assignment strategy | DONE | `delivery.js` (`strategies`) | delivery | nearest, balanced, least_loaded |
| E8 | Permission denial, stale GPS, intermittent connectivity | DONE | `delivery.js` | delivery | Buffered, out-of-order points handled |

### F. Reservations, events, guest services

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| F1 | Reservations, waitlist, capacity, deposits, reminders, no-shows | DONE | `src/guest/reservations.js` | guest | Slot holds are DB unique keys |
| F2 | Packages, add-ons, guest limits, quotation, approval | DONE | `src/guest/events.js` | guest | GST on quotation |
| F3 | Conflict prevention, terms, cancellation, refunds | DONE | `events.js`, `reservations.js` | guest | Refund % by policy |
| F4 | Calendar export | DONE | `reservations.js` (`toIcs`) | guest | RFC 5545 |
| F5 | Parking tokens, kids' play sessions, timers, audit | DONE | `amenities.js` | guest | |

### G. Multi-outlet platform

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| G1 | Organisation, brand, outlet | DONE | `src/org/org.js` | security | Tenant = organisation |
| G2 | Central menu with outlet overrides (price, tax, hours, availability) | DONE | `src/catalog/catalog.js` | insights | |
| G3 | Consolidated and outlet dashboards | DONE (API) | `src/insights/analytics.js` | insights | No dashboard UI |
| G4 | Central customer profile with isolation | DONE | `customers.js`, `repo.js` | security | |
| G5 | RBAC roles, fine-grained permissions, MFA hooks, sessions, devices | DONE | `rbac.js`, `auth.js`, `mfa.js` | security | Firebase sign-in, TOTP, revocable sessions |
| G6 | Immutable audit trail | DONE | `repo.js`, migration 0001 | kernel, insights | Triggers + per-row checksum; PII redacted |

### H. Analytics and intelligence

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| H1 | Sales, tax, discounts, refunds, channel performance | DONE | `analytics.js` | insights | |
| H2 | AOV, retention, cohorts, LTV, frequency | DONE | `analytics.js` | insights | |
| H3 | Food cost, contribution margin, delivery profitability | DONE | `analytics.js`, `reports.js` | insights | Fees appear after settlement reconciliation |
| H4 | Preparation, dispatch, delivery SLA metrics | DONE | `analytics.js` | insights | |
| H5 | Menu engineering | DONE | `analytics.js` | insights | |
| H6 | Forecast abstraction with events and promotions | DONE | `src/insights/forecast.js` | insights | Seasonal model + HTTP adapter |
| H7 | Demand and reorder recommendations with ranges | DONE | `forecast.js` | insights | |
| H8 | Tool-based assistant, evidence, uncertainty, no unapproved actions | DONE | `src/intelligence/assistant.js` | insights | Rule planner; LLM planner is an interface only |

### I. Accounting and integrations

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| I1 | TallyPrime export | DONE | `src/integrations/accounting.js` | insights, api | Import in Tally not verified (BLOCKED, no Tally) |
| I2 | Zoho Books adapter | DONE / BLOCKED | `accounting.js` | insights | Live verification BLOCKED |
| I3 | Public versioned REST API | PARTIAL | `src/api/router.js` | api | 21 routes (orders, payments, invoices, menu, reports, export, sync, AI, privacy, webhooks); not every domain has HTTP routes yet |
| I4 | Signed webhooks, retries, dead-letter | DONE | `webhooks.js` | insights | |
| I5 | Events | DONE | `kernel/events.js` | insights | order.created/accepted/ready/delivered, payment.succeeded/failed, stock.low |
| I6 | Tenant/outlet/permission-scoped API keys | DONE | `auth.js` | security, api | |

### J. Security, privacy, reliability

| ID | Requirement | Status | Files | Tests | Notes |
| --- | --- | --- | --- | --- | --- |
| J1 | DPDP workflows | DONE | `src/privacy/dpdp.js` | insights | Access, correction, erasure, withdrawal, grievance, retention |
| J2 | Encryption in transit/at rest | DONE | `vault.js`, D1 | insights | TLS by Cloudflare; AES-GCM field encryption |
| J3 | Secrets, least privilege, sanitisation | DONE | `.env.example`, `validate.js` | api | |
| J4 | CSRF/CORS/CSP | DONE | `router.js` | api | Bearer tokens only (no cookies) so CSRF does not apply |
| J5 | Rate limiting, brute-force protection | DONE | `ratelimit.js`, `auth.js` | security, api | |
| J6 | Secure file handling | N/A | | | No file uploads exist |
| J7 | Backup/restore runbook, health, logs, monitoring hooks | DONE / BLOCKED | `docs/RUNBOOK.md`, `router.js` | api | Restore drill BLOCKED (needs D1) |
| J8 | RPO <= 15 min, RTO <= 2 h | DONE (config + runbook) | `org.js` policy | | Targets configurable; achieving them needs D1 time travel |
| J9 | CI: dependency, secret, static analysis | DONE | `ci/platform-ci.yml` | | CodeQL included |
| J10 | WCAG 2.1 AA | NOT STARTED for new screens | | | No new UI was built |

### Mandatory E2E scenarios

| # | Scenario | Test |
| --- | --- | --- |
| 1 | QR dine-in, KOT, split bill, payment, stock, invoice | `pos.test.js` (invoice, KOT) + `inventory.test.js` (stock) |
| 2 | Delivery, online payment, rider, tracking, OTP, settlement | `delivery.test.js` |
| 3 | PO, GRN, stock, recipe consumption, food cost | `inventory.test.js` |
| 4 | Loyalty, coupon, WhatsApp | `engage.test.js` |
| 5 | Reservation/event deposit, confirmation, refund | `guest.test.js` |
| 6 | Multi-outlet owner view with strict permissions | `insights.test.js` |
| 7 | Offline order, reconnect, idempotent sync | `offline.test.js` |
| 8 | Refund/void/discount audit trail | `insights.test.js` |
| 9 | Accounting export reconciles | `insights.test.js` |
| 10 | AI evidence and no unapproved action | `insights.test.js` |

## Ayini (multi-brand console)

Added after the matrix above. Code in `platform/src/console/`, site in `ayini/`, guide in [AYINI.md](AYINI.md).

| Item | Status | Evidence |
| --- | --- | --- |
| Tenant registry, onboarding, suspend/reactivate (blocks tenant sessions, login and API keys) | DONE | `console.test.js` |
| Super-admin sign-in: salted PBKDF2 secret, TOTP option, lock-out, idle/absolute sessions, step-up confirmation, hash-chained audit | DONE | `console.test.js` |
| Daily rollups from order/refund events; equal to `Analytics.sales` | DONE | `console.test.js` |
| Portfolio, brand, branch, compare insights; health score; 14-day outlook; heat map; mixes | DONE | `console.test.js` (demo portfolio) |
| Anomaly alerts, templated narrative, plans and usage, CSV export | DONE | `console.test.js` |
| Demo portfolio (4 brands, 15 branches, 400 days) and removal script | DONE | `scripts/seed-demo.js` |
| OG Box Firestore bridge (`admin/mailer/ayini-sync.js`) and validated ingest endpoint | DONE (live run BLOCKED: needs the Firebase service account and deployed Worker) | `admin/mailer/ayini-test.js`, `console.test.js` |
| Ayini UI: login, overview, brands, brand, branch, compare, alerts, plans, audit, settings, wizard, command palette | DONE | `tests/ayini/smoke.mjs` (8 screens x 3 viewports x 2 themes, axe WCAG 2.1 A/AA, no console errors) |
| Deploy to Cloudflare (`ayini-1q7.pages.dev`, secrets, migration) | DONE (live check blocked from this network) | `deploy-ayini.ps1` |
| Control plane: lifecycle state machine, entitlements and quotas, observe/enforce guardrails, remote config and kill switches, branch suspension, security policy | DONE | `control.test.js` |
| Central menu publishing with canary, promote, rollback and price band | DONE | `control.test.js` |
| Console roles, maker-checker approvals, time-boxed tenant-visible support access | DONE | `control.test.js` |
| Platform billing, dunning, announcements, maintenance windows, playbooks (dry run first), data export and erasure | DONE | `control.test.js` |
| Control-plane UI: control centre (8 tabs), billing, communications, team and approvals | DONE | `tests/ayini/smoke.mjs` (19 screens), `tests/ayini/flow.mjs` |

## Blocked (exact reason)

- Cloudflare D1 creation, `wrangler deploy`, cron and secrets: no Cloudflare API token in this environment (account id was provided; ids are not enough).
- Live Razorpay/Cashfree/PhonePe, WhatsApp Cloud API, Zoho Books and Tally import: no credentials or sandbox access.
- Thermal printing on real 58/80 mm hardware: no printer.
- Firebase custom-claims or Admin SDK work: no service-account key; sign-in is verified through Google's public keys instead.
- Backup/restore drill: needs the D1 database above.

## Remaining risks and gaps

- No screens for the new domains (POS, KDS, rider app, dashboards, reservation desk, console for API keys/webhooks). Everything is reachable through services and the REST API only; the existing storefront/admin do not call the platform yet.
- The platform has its own data store (D1). The existing Firestore data is not migrated or synchronised.
- D1 behaviour of the compare-and-set guard (`changes()`) and batch atomicity is tested on SQLite only.
- Type-check runs with `strictNullChecks` off and tests excluded.
- Rule-based AI planner only recognises a fixed set of phrasings; an LLM planner must implement the same `{ tool, params }` contract.
- GST treatment (rates, HSN/SAC, composition scheme, advance receipts for deposits, tax on complimentary items) is configuration that needs professional review.
