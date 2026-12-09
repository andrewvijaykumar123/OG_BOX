# OG Box and Ayini: Product Capability Document

**Prepared for:** Cornerstone Tech Advisory LLP (business proposal)
**Products:** OG Box ordering suite (Storefront, Admin Console, Counter) and **Ayini** (multi-brand platform console, "A Cornerstone Tech Product")
**Basis:** end-to-end review of the code, tests and deployments in this repository. Items are marked **Live**, **Built** (complete and tested, not yet wired to a live provider or screen) or **Roadmap**. Commercial terms (pricing, SLA, support) are intentionally left for Cornerstone to add.

---

## 1. Executive summary

OG Box is a complete digital operating system for a restaurant or cafe, delivered as three connected products on one low-cost, serverless stack:

1. **Customer Storefront.** An installable web app (PWA) for ordering, live tracking, events, free perks, coupons and feedback.
2. **Admin Console and Counter.** The kitchen and owner console: live order board, counter billing with thermal printing, menu and stock, delivery, events, analytics, coupons and settings.
3. **Ayini.** A separate multi-brand console for the platform operator. It manages many restaurant brands and their branches, reads cross-brand business insights, and controls each tenant (plans, billing, guardrails, menu publishing, support access).

Behind them sits a **multi-tenant Platform** (Cloudflare Worker + D1 database, about 15,000 lines of JavaScript, 15 test suites). It provides POS and KOT, GST invoicing, payments, inventory and recipes, CRM and loyalty, delivery, reservations, analytics, an evidence-based AI assistant, accounting exports and a public API.

**Why it matters to a client**

- One system from the customer's phone to the kitchen, the counter, the books and the owner's dashboard.
- Very low running cost: static hosting, serverless functions and a managed database, with no servers to maintain.
- Built for India: UPI, GST (CGST/SGST/IGST), Tally export, DPDP privacy workflows, financial-year bill numbering, Rs and thermal 58/80 mm printers.
- Multi-brand ready: Ayini lets Cornerstone run many brands as a managed service.
- Security-reviewed and hardened (section 8).

---

## 2. Solution overview

| Layer | Product | Users | Where it runs |
| --- | --- | --- | --- |
| Customer | **Storefront** (PWA) | Diners, delivery and takeaway customers | Cloudflare Pages |
| Operations | **Admin Console** and **Counter** | Owner, manager, kitchen, rider, cashier | Cloudflare Pages |
| Edge services | **Relay Worker** | Email, Web Push, coupon and order enforcement | Cloudflare Worker |
| Back office | **Platform** (multi-tenant API) | POS, payments, inventory, CRM, analytics, integrations | Cloudflare Worker + D1 |
| Operator | **Ayini** | Cornerstone super-admin and team | Cloudflare Pages + Worker |

Data: Firebase (Authentication and Firestore) carries live order traffic with real-time sync; D1 carries the platform's ledger, rollups and tenant registry. A scheduled bridge feeds OG Box sales into Ayini every 30 minutes.

---

## 3. Customer Storefront

**Ordering**
- Full digital menu (200+ items, 22 categories) with category chips, search, and live sold-out and open/closed status.
- Dine-in, takeaway and **home delivery**, with a cart, customer notes and an order summary.
- Delivery by distance: free within 5 km, tiered per-km charge beyond, and a 15 km service limit. The fee and eligibility are computed from the customer's location.
- Payment by **UPI** (pay and confirm) or cash (pay at counter or cash on delivery).
- **Coupons** at checkout: type a code, or tap a live public offer. The server validates every coupon (section 6).
- Order-again shortcut, and "My orders" with the full history.

**Live tracking**
- Real-time status: received, confirmed, preparing, ready or out for delivery, delivered.
- **Live rider map** (OpenStreetMap) with rider and customer positions, ETA and a **4-digit delivery code** the customer gives the rider at the door.
- Web Push notifications on every status change, even with the app closed (including iPhone after Add to Home Screen).
- Instant order emails (received, confirmed, ready, delivered, rejected) and a downloadable PDF invoice.

**Free perks**
- **Parking token:** instant digital token (`PK-...`), with staff marking the car out.
- **Kids play area:** request, approval, live play timer and total time played (`KD-...`).
- Perks are switched on or off by the owner at any time.

**Events and parties**
- Customers request the cafe for birthdays, anniversaries, meetups, baby showers and corporate meetings. Pricing is rule-based (hourly rate, cleaning, optional decoration) and the rules recompute it, so it cannot be tampered with.
- Taken slots are hidden, so customers cannot double-book. The customer follows the status in "My bookings".

**Feedback**
- After delivery the customer rates the service and each product (1 to 5 stars) and adds a comment, once per order.

**Experience and platform**
- Installable PWA, offline-tolerant (writes queue and sync), light and dark themes, motion design, responsive on phones, tablets and desktops.
- Strict Content Security Policy and sanitised, escaped user content.

---

## 4. Admin Console and Counter

The console has 11 working areas.

| Tab | Capabilities |
| --- | --- |
| **Live orders** | Kanban board with drag and drop; accept or reject with reasons; payment verification; delivery filter; sound and desktop alerts; ticket and invoice printing; delivery-code entry to close an order |
| **Counter** | Fast point-of-sale: item grid with search (F2), categories, dine-in or takeaway, customer details, notes, discount or coupon; cash (with change), UPI QR or card; park and resume bills; Charge and print (F9) |
| **Deliveries** | Every home delivery on one map (customer, rider, cafe); rider "Share location"; OTP verification with lock-out after 5 wrong codes; manual close with an audit trail |
| **Analytics** | Sales, orders and average bill; channel and payment mix; delivery distance bands; Counter billing by Cash/UPI/Card |
| **Order history** | Search and filter; CSV export (formula-safe) with coupon column; reprint bill or invoice; download invoice file |
| **Menu and stock** | Edit prices (with price history), hide items, mark sold out, add categories; open/closed switch; prep-time and announcement banner; home delivery switch |
| **Coupons** | Owner-only coupon manager (section 6) |
| **Events** | Booking switch, summary, confirm or decline with reasons, conflict check, complete or cancel |
| **Perks** | Parking and kids-play switches; token lists; mark out; approve; start and end play |
| **Feedback** | Average ratings, rating distribution, products ranked by stars, searchable responses, alerts for 1 to 2 star ratings |
| **Settings** | Business and GST details, printing, email, notifications, daily-report recipients, security |

**Counter billing and printing**
- Bill numbers `OGC/<financial year>/<6 digits>`, consecutive per April-March year, claimed atomically so two devices can never share a number.
- Optional **GST**: TAX INVOICE with equal CGST/SGST split, rounded total, GSTIN and FSSAI on the bill, inclusive or exclusive pricing.
- **Thermal printing**: 58 mm and 80 mm presets, compact, standard or detailed layouts, Rs or the rupee symbol, cut, feed, copies, cash-drawer pulse, logo, UPI pay QR, amount in words, optional kitchen ticket, live preview, and a test page. Connects through Bluetooth, USB, the RawBT app or the browser print dialog (including LAN printers). Tamil and other Indian-script text prints correctly.
- Bills can be shared over WhatsApp; voiding goes through the usual reject flow.

**Notifications and reports**
- Instant customer emails sent by the open console through the relay, with a scheduled safety-net mailer every 15 minutes that avoids duplicates.
- Nightly owner sales report with a CSV. Up to 10 extra recipients (owner-only), who get a summary with no customer personal data.
- Web Push to every admin device for new orders, bookings and cancellations.

**Invoices**
- A branded invoice for every non-rejected order (invoice number is the order id, itemised bill, delivery charge, amount in words), printable or sent as PDF.

---

## 5. Ayini: multi-brand operator console

Ayini lets Cornerstone run **one tenant per restaurant brand, with branches as outlets**, from a single secure login.

**Insights**
- Portfolio overview: net sales, orders, average bill, repeat customers, kitchen on-time rate, MRR; trend against the previous period; 14-day outlook; brand league and branch leaderboard; channel and payment mix; weekday-by-hour heat map; auto-written highlights.
- Brand and branch pages with rank, comparison against the brand average, top dishes and a 0-100 **health score** (growth, kitchen speed, leakage, loyalty).
- Compare 2 to 6 brands side by side.
- **Anomaly alerts** (median and MAD against the same weekday over 8 weeks): sales drops and surges, no-sales days, refund spikes, slow kitchens, heavy discounting.
- Exports (CSV, print to PDF). Insight text is template-generated, so there is no model cost.

**Tenant control plane**
- Lifecycle: trial, active, past due, restricted (read-only), suspended, archived, erased.
- Plans and quotas (Starter, Growth, Enterprise): branches, staff, orders per month and API calls per day, with a warning, then a hard stop after a grace allowance. Feature entitlements per brand.
- **Guardrails**: max discount, largest refund, price-change band, allowed channels and payment modes, operating hours, each in off, observe or enforce mode.
- Remote config and kill switches, and branch-level suspension.
- **Central menu publishing** with canary branches, promote and rollback, and a price band.
- Billing and dunning: monthly invoices (plan fee, overage, 18% GST), receivables, automatic past-due and restricted states, and restore on payment.
- Announcements, maintenance windows and automated playbooks (dry run first).
- Roles (owner, support, finance, analyst, auditor), maker-checker approvals, and time-boxed, reason-required, tenant-visible support access.
- Onboarding wizard (brand, branches, owner invite), data export and controlled erasure.

**Evidence of quality**: UI smoke tests across 19 screens, 3 viewports and 2 themes, with accessibility checks (axe, WCAG 2.1 A/AA) and click-through flow tests.

---

## 6. Coupons and promotions

**OG Box (Firebase)**
- Coupon types: **percent off (with a Rs cap)**, **flat Rs off**, **free delivery**, **buy X get Y free**.
- Rules: minimum order, validity window, total usage limit, per-customer limit (by phone number), channel (online, counter, both), service type (dine, takeaway, deliver), first order only, and optional display to customers at checkout.
- Server-enforced: the relay Worker re-prices the cart from the live menu, evaluates the coupon and writes the order, the redemption and the usage counters in one atomic commit. Clients cannot forge a discount. Rejected, voided or cancelled orders release the coupon use.
- Coupons do not stack with the manual discount. Codes appear on the bill, the order, the CSV and the email.

**Platform:** loyalty points, tiers, cashback, referrals, coupons, BOGO and happy-hour pricing, with stacking rules and abuse prevention (per-customer, global and daily-velocity limits).

---

## 7. Platform: back-office modules (Built, API-first)

| Area | Highlights |
| --- | --- |
| **POS and kitchen** | Floor and table map, signed table QR, captain ordering, hold, resume, merge and transfer; split bills (item, quantity, equal); KOT with station routing and DUPLICATE reprints; kitchen display data with SLA timers; discounts, comps, voids and refunds with maker-checker approval; shifts, cash drawer, Z-report; ESC/POS printing; offline queue with idempotent sync and conflict handling |
| **Payments and tax** | UPI, cash, card, COD, pay at counter; Razorpay, Cashfree and PhonePe adapters with signed webhooks, idempotency and reconciliation; partial and full refunds; GST invoices (CGST, SGST, IGST, HSN/SAC, inclusive or exclusive), credit notes, settlements, tax summaries |
| **Inventory** | Ingredients and unit conversions; recipes and sub-recipes with yield and versions; automatic consumption on orders; opening, purchase, transfer, wastage and closing counts; weighted-average valuation and food cost; reorder alerts; suppliers, PO, GRN, three-way invoice match; negative-stock prevention |
| **CRM and engagement** | Customer 360 with encrypted contact data; segments (new, repeat, VIP, dormant, birthday); WhatsApp adapter with approved templates, consent log, quiet hours and weekly caps; feedback cases and reputation |
| **Delivery** | Rider sign-in and availability, assignment strategies (nearest, balanced, least loaded), accept or reject with expiry, GPS and ETA, OTP proof of delivery, COD settlement, failed-delivery reasons, SLA alerts and heat maps |
| **Reservations and events** | Table reservations, waitlist, capacity and deposits, no-show handling, calendar export (ICS), event packages and quotations with GST, cancellation refunds, parking and kids-play audit |
| **Multi-outlet** | Organisation, brand and outlet hierarchy; central menu with outlet overrides (price, tax, hours, availability); consolidated and per-outlet dashboards; strict tenant isolation |
| **Analytics and AI** | Sales, tax, discounts, refunds, channel performance; average bill, retention, cohorts and LTV; food cost and contribution margin; menu engineering; seasonal demand forecast with events and promotions; reorder recommendations; a tool-based assistant that cites evidence and states uncertainty and cannot take unapproved actions |
| **Integrations** | Public versioned REST API (21 routes) with scoped API keys; signed webhooks with retries and dead-letter; TallyPrime export; Zoho Books adapter |
| **Privacy and reliability** | DPDP workflows (access, correction, erasure, withdrawal, grievance, retention); AES-GCM field encryption; immutable audit trail; configurable RPO of 15 minutes and RTO of 2 hours (target) |

Quality gate: lint, type-check, 81 automated tests (unit, integration and end-to-end across 10 mandatory business scenarios), dependency audit with 0 vulnerabilities, secret scanning, CodeQL, and tenant-crossing security tests.

---

## 8. Security and compliance posture

A full security review was completed, with fixes deployed (1 high, 9 medium and 7 low findings).

- **Identity:** Firebase custom claims for admin and owner roles (not hard-coded emails); mandatory MFA for privileged platform roles; owner-only sensitive actions (coupons, daily-report recipients); idle and absolute session limits; revocable sessions.
- **Data protection:** deny-by-default Firestore rules with strict schema validation; private order documents; public status documents contain no personal data; PII redacted from audit logs; AES-GCM encryption of contact data; TLS everywhere.
- **Abuse protection:** rate limits and lock-outs on sign-in, ordering and coupon endpoints; server-side price and discount recomputation; idempotent order retries; tamper-evident hash-chained audit logs; formula-safe CSV exports.
- **Platform hardening:** signed internal headers between the Ayini proxy and the platform, maker-checker for high-risk changes, SHA-pinned CI actions, secret scanning in CI, strict CSP and security headers on every site.
- **Compliance alignment:** DPDP (India) workflows, GST invoice rules, an immutable audit trail, and documented backup, restore and incident runbooks. GST treatment is configuration that needs professional review per client.

---

## 9. Technology and cost profile

- **Frontend:** vanilla ES-module PWAs, no build step and no third-party scripts at runtime, self-hosted Firebase SDK and Leaflet maps.
- **Edge and backend:** Cloudflare Pages, Workers, KV and D1; Firebase Authentication and Firestore.
- **Messaging:** Gmail SMTP for transactional email, Web Push (VAPID), WhatsApp Cloud API adapter.
- **Delivery pipeline:** GitHub Actions for deploy, scheduled mailers, daily reports, the Ayini sync, CodeQL and load testing.
- **Cost profile:** serverless and pay-per-use, with no servers to patch. The storefront and console are designed to run on the free Firebase Spark tier for a single cafe (about 20,000 writes and 50,000 reads per day); confirm sizing for larger volumes.
- **Tests:** storefront (unit), admin (mailer, relay, coupon and end-to-end with 400+ checks), platform (81 tests), Ayini UI (accessibility and flow).

---

## 10. Delivery status

| Capability | Status |
| --- | --- |
| Storefront (menu, ordering, tracking, events, perks, feedback, coupons) | **Live** |
| Admin Console, Counter, thermal printing, GST bills | **Live** |
| Coupon module (online and counter) | **Live** |
| Instant email and Web Push | **Live** |
| Ayini console and OG Box sales bridge | **Live** (owner MFA enrolment pending) |
| Platform API (POS, payments, inventory, CRM, delivery, analytics) | **Built**, deployed, with no operator screens yet |
| Razorpay, Cashfree, PhonePe, WhatsApp Cloud, Zoho Books, Tally import | **Built**; live verification needs client credentials or sandbox access |
| Real-hardware thermal printing on every printer model | Presets provided; validate per printer |
| Firebase Cloud Messaging for native wrapper apps | **Roadmap** |
| WCAG 2.1 AA audit for the storefront and console | **Roadmap** (Ayini already tested) |

**Known limitations** (disclose to clients)
- The storefront and console run on Firestore. The platform uses D1. They are linked through the Ayini sync, not a single database.
- Coupons need an internet connection; counter billing needs one for bill-number safety.
- Web Push does not work inside native wrapper apps.
- Kitchen-time metrics in Ayini need prep timestamps from the source app.
- The platform's AI planner is rule-based and can be swapped for an LLM behind the same contract.

---

## 11. Proposed engagement model

**What Cornerstone can offer clients**

1. **Quick start (OG Box suite):** storefront, console and counter configured and branded for a single cafe or restaurant, including menu, GST, printers, UPI, email and push.
2. **Growth (multi-outlet):** platform POS, inventory, CRM and loyalty, with Ayini providing owner and operator visibility.
3. **Managed service:** Cornerstone runs Ayini for a portfolio of brands, with billing, plans, guardrails, support access and monthly insight reviews.
4. **Integrations:** payment gateway, WhatsApp, Tally or Zoho Books, and delivery-partner onboarding.

**Typical rollout:** discovery and menu import, then branding and configuration, then printers and payments, then staff training, then a pilot week with observe-mode guardrails, then go-live.

**Next steps**
1. Cornerstone to confirm packaging, pricing and SLA.
2. Pick the pilot brand or brands.
3. Complete the pending go-live items: both admins sign in again to pick up claims, replace the Firestore service-account key with a least-privilege one, enrol Ayini owner MFA, and commit the changes.

---

*Contact and legal details to be added by Cornerstone Tech Advisory LLP.*
