# OG Box - Admin Console

Kitchen dashboard protected by Firebase sign-in, hosted on Cloudflare Pages: https://ogbox-admin.pages.dev/

Features: live kanban board with drag and drop, accept/reject with reasons, payment verification, sales analytics, order history with CSV export, sold-out and open/closed controls, prep-time and announcement banner for the storefront, sound and desktop alerts, ticket printing, 12-hour auto sign-out.

## Security model

The admin signs in with an Email/Password account from Firebase Authentication. `firestore.rules` allows only the listed **email addresses** to read orders or change status/config; customers (anonymous users) can only create valid orders while the store is open. The passwords live only in Firebase; they are set with the "set your password" email (Firebase → Authentication → Users → ⋮ → Reset password), never by the developer.

Current accounts (keep `isAdmin()` in `firestore.rules` and `ADMIN_EMAILS` in `wrangler.toml` in sync):

| Address | Role |
| --- | --- |
| `andrewvijaykumar123@gmail.com` | **owner** — full admin, plus daily-report recipients and the board-wipe password (`isOwner()`) |
| `ssdimmanuel@gmail.com` | admin — orders, menu, settings, email/push; owner-only actions still ask for the owner password |

The sign-in box also accepts a plain username: `ogboxadmin` signs in as `ogboxadmin@ogbox.invalid` (a reserved domain that cannot receive mail, so that account has no password-reset email).

To add or remove an admin: update both lists, publish the rules and redeploy the Worker (below), and use `node tests/tools/grant-admin.mjs --sa <key.json> --email <address>` to create the Firebase login and email the person a password-setup link.

## Firestore rules

Keep the admin addresses in `isAdmin()` (`firestore.rules`) and in `ADMIN_EMAILS` (`wrangler.toml`, or a Worker secret) identical and lowercase, then publish the rules (`firebase deploy --only firestore:rules`, or paste the file in Firebase Console → Firestore → Rules) and redeploy the Worker (`npx wrangler deploy`). The rules are the real gate for data; the Worker's `ADMIN_EMAILS` is the gate for sending email and dispatching workflows.

## Home delivery and live tracking

1. Publish the updated `firestore.rules` first (delivery orders are rejected until you do).
2. Menu & stock, turn on **Home delivery**. Customers up to 15 km from the cafe (straight line) can then order delivery; everyone else sees a polite "not available yet" message. Delivery is free within 5 km, then ₹15 per km from 5 to 10 km and ₹20 per km beyond 10 km (rounded to whole rupees, added to the bill). Payment is cash on delivery or UPI. The rates live in `core.js` (`DELIVERY_KM`, `FREE_KM`, `MID_KM`, `RATE_MID`, `RATE_FAR`) and in `firestore.rules` (`shopKm`, `minFee`, 15.1 limit); change both together.
3. Rider: sign in on the phone, mark the order **Out for delivery** and tap **Share location** (allow location, keep the screen on). Customers follow the rider on an OpenStreetMap map.
4. The **Deliveries** tab lists every home delivery and shows the customer's location, the rider and the cafe on one OpenStreetMap map (tap **Track** on any delivery card to jump to it). The Live orders board can be filtered to home deliveries, and **Analytics** and **Order history** have a Home delivery view; Analytics also has a separate delivery section (orders, fees, distance bands). The nightly email report has a Home delivery section.
5. **Delivery code (OTP).** Each home delivery order gets a 4-digit code that the customer sees in the app (order confirmation, My orders, tracking) and in the received, confirmed and on-the-way emails. The rider asks for it at the door. On the Live orders board, an order that is out for delivery shows **Enter code**: a correct code closes the order as delivered (`Code verified`). Five wrong codes lock the entry for 5 minutes. **Close manually** is always available (recorded as `Closed manually`), and is the only option for orders placed without a code (for example before the rules were republished). The code is stored only on the private order document, never on the public status, and is not shown in the admin console, CSV, print or reports. Republish `firestore.rules` so new orders can carry the code; until then orders are still accepted, just without one.

The rider's location is stored on the order's `status/{id}` document, which anyone holding the order id can read, and is erased when the order completes. `map.js`, `map.css` and `vendor/leaflet/` are copies of the storefront files and must stay identical. Map tiles come from the public OpenStreetMap servers; keep traffic light or switch to a tile provider for heavy use.

## Invoices

Every order that was not rejected has a professional invoice for OG Box (phone and Google Maps link, invoice number = order id (`OG-XXXXXXXXXX`; older `LH-…` ids still print), itemised bill, delivery charge, amount in words; no GST). Staff print it with the receipt button on an order card, the Deliveries panel or Order history; customers print or save it as PDF from **My orders**, and it is included in the delivered/complete email. The layout lives in `mailtpl.js` (`invoiceHtml`); the cafe details and GST note are the `CAFE` and `TAX_NOTE` constants at the top. `mailtpl.js` must be identical in both repos.

## Counter billing and printing

**Publish `firestore.rules` first** (counter bills and bill numbers are refused until you do). Then open **Counter** in the console:

1. Tap items (search with F2, categories on top, sold-out items are disabled), choose Dine-in/Takeaway, optionally add customer name/phone/email, a note and a flat ₹ discount. Pick **Cash** (enter cash given for the change), **UPI** (shows `PaymentQR/OG Box QR.jpeg` and waits for you to confirm receipt) or **Card**, then **Charge & print** (F9). Bills can be parked and resumed.
2. The bill is written by the signed-in admin as an order with `src: 'counter'`, already **Accepted** and paid, so it shows on the Live orders board (no new-order alert) and in Order history, CSV, the nightly report ("Counter billing" by Cash/UPI/Card) and the Ayini sync (`cash`, `card`, `upi_qr`). Walk-ins need no name or phone. Void a bill with **Void** (the usual reject flow).
3. Bill numbers are `OGC/<financial year>/<6 digits>` (for example `OGC/2627/000001`), consecutive per April-March year and claimed through create-only `counters/{yyssssss}` documents, so two devices never share a number. Billing needs an internet connection for this; offline it stops with a message instead of risking a duplicate.

**GST** is off by default: Settings, **Business & GST** (name, phone, address, GSTIN, FSSAI, footer, UPI ID, GST on/off, rate, included in prices or added on top). Bills snapshot the rate and GSTIN, print as **TAX INVOICE** with an equal CGST/SGST split and a rupee-rounded total. Online orders are never taxed by the console.

**Thermal printing** (`print.js`, saved per device in Settings, **Printing**). Pick a preset, then tune it: 58 mm (32 columns, or 42 with font B) for mobile printers, 80 mm (48 / 64 columns) for desk printers such as the RETSOL RTP-81; compact, standard or detailed item layouts; `Rs.` or `₹` (most printers lack the ₹ glyph, so `Rs.` is the default), code page, paper cut, feed, line spacing, copies, cash drawer pulse, logo, UPI pay QR on unpaid bills, amount in words, an optional kitchen ticket, and a live preview. **Print test page** shows a column ruler to pick the width and font. Output goes to:

- **Bluetooth** (Web Bluetooth, Chrome/Edge on Android or desktop, HTTPS): pair once in Settings; BLE printers only. Classic-Bluetooth-only printers need **RawBT**.
- **USB** (WebUSB): on Windows the printer needs the WinUSB driver (for example via Zadig); otherwise use the print dialog.
- **RawBT** (Android app, `rawbt:` link) for classic-Bluetooth printers.
- **Browser print dialog**, always the fallback: sets `@page` to the paper width. Ethernet printers (RTP-81 over LAN) print this way through the OS printer driver, because browsers cannot open a raw TCP connection.

Indian-script text (for example Tamil notes) is drawn as a bitmap on ESC/POS printers. Recent counter bills, Live orders cards and Order history offer **Bill** (thermal), **Invoice** (A4, or Save as PDF in the print dialog), **⬇** (self-contained HTML invoice file) and, on the Counter tab, WhatsApp share.

## Customer feedback

Once an order is completed, the customer sees **Rate your order** in My orders on the storefront: 1 to 5 stars for the service, optional stars for each product they ordered, and an optional comment (300 characters). The **Feedback** tab shows the average service and product ratings, how the service ratings are spread, every product ranked by average stars, and each response with the order, customer, comment and product ratings. Filter by rating, service type or comments, or search by order ID, name, phone or comment. Ratings of 1 or 2 stars are flagged as needing attention, and new feedback shows a badge and a toast.

Feedback is stored in `feedback/{orderId}` (one per order, created once by the customer who placed it, only after the order is completed; only the admin can read it). Republish `firestore.rules` for it to work; until then the customer sees a "could not save" message and the Feedback tab shows a note. Feedback is kept when you clear the board, but a customer can no longer rate an order once it has been cleared.

## Event bookings

Customers can request the cafe for birthday parties, anniversary celebrations, success meetups, get-togethers, baby showers, corporate meetings and other celebrations. Pricing: **Rs 1000 per hour + Rs 500 post-event cleaning + optional Rs 500 basic decoration**, paid at the cafe on the day. A booking is 1 to 12 hours, starts between 8:00 AM and 11:00 PM in 30-minute steps, ends by midnight, for 1 to 100 guests, from today up to 180 days ahead.

The **Events** tab has the on/off switch (**off by default**; the storefront shows the Events buttons only while it is on), a summary, and every request with Confirm / Decline, then Mark completed / Cancel booking. Declines and cancellations take a reason that the customer sees. New requests show a badge on the tab. Confirming is blocked when it overlaps another confirmed booking; confirmed slots are published to the storefront so customers cannot pick a taken time.

Data: `events/{EV-id}` (created by the customer while bookings are on; the rules recompute the price), `evstatus/{EV-id}` (admin only writes) and `config/events` (switch and taken slots). Republish `firestore.rules` for it to work; until then customers see "not available" and the Events tab shows a note.

Limits: no emails are sent for events, customers cannot cancel online (they are shown the cafe phone number), overlaps are enforced only when you confirm, and opening hours are assumed to be 8:00 AM to midnight (edit `EVENT` in `core.js` in both repos, plus the matching numbers in `firestore.rules`, to change this).

## Instant order emails

Customers get an email within a few seconds when their order is received, confirmed, ready (or out for delivery), delivered and when it cannot be accepted. The admin console that is open sends them: it plans the next email from the order status (mailtpl.js), claims it in Firestore (mailq/{order}_{key}, so two open consoles never send twice) and asks the Cloudflare Worker (worker/relay.js, POST /send) to deliver it through Gmail SMTP. If the Worker cannot send (not set up, offline, rules missing), the console falls back to the GitHub Actions mailer (mailer/, about a minute, plus a 15-minute schedule as a safety net) and the Settings tab says so.

One-time setup:

0. Fastest path: `powershell -ExecutionPolicy Bypass -File tools\enable-emails.ps1` (logs wrangler in, stores the app password, deploys the Worker and both sites, then prints the two browser steps below).
1. Republish `firestore.rules` (adds the mail and mailq collections).
2. In Cloudflare, redeploy the Worker with the contents of worker/relay.js and add the secret GMAIL_APP_PASSWORD (a Gmail app password for the sender account, `andrewvijaykumar123@gmail.com`). The existing GH_TOKEN secret stays for the fallback.
   `npx wrangler secret put GMAIL_APP_PASSWORD`, then `npx wrangler deploy`; add a `GMAIL_USER` secret too only if the shop sends from a different mailbox.
3. Keep the admin console open on at least one device while the cafe takes orders; emails are sent from there.
4. Safety net (recommended): add the repository secrets `GMAIL_APP_PASSWORD` and `FIREBASE_SERVICE_ACCOUNT` (the Firebase service-account JSON key for `ogbox-d0c4d`), so `.github/workflows/mailer.yml` (every 15 minutes) and `daily-report.yml` (nightly) pick up anything the open console missed.

`node mailer/test.js` and `node worker/test.js` cover the templates, planner, SMTP client and relay offline; they need no credentials.

## Daily sales report recipients (owner only)

The nightly report always goes to the owner (andrewvijaykumar123@gmail.com) with the full order list as a CSV. Only the owner can add other recipients: Settings, Email notifications, "Daily report recipients (owner only)", then enter the owner password. Up to 10 addresses. Extra recipients get a separate sales summary: no CSV, and no customer names, phone numbers or addresses.

How it is enforced:

- The list lives in `reportcfg/recipients`. The rules allow reading and writing it only for the owner's own password sign-in (`isOwner()`); a signed-in admin that is not the owner, or the public, is refused. The console signs in as the owner only for these calls and never changes who is signed in.
- The rules only bound the shape and size of the list, so the mailer checks every address again (format, length, duplicates, maximum 10, never the owner) before sending, and one failing address never stops the others or the owner copy.

One-time setup: republish `firestore.rules` (adds `isOwner()` and the `reportcfg` collection). Until then the manager shows "Could not load/save".

## Background notifications (Web Push)

New orders, bookings and customer cancellations reach every admin device that turned notifications on, and customers who tap "Turn on alerts" get a notification when their order or booking changes status, even when the app or browser tab is closed. It works in Chrome, Edge, Firefox and Safari (iPhone and iPad: only after Add to Home Screen, iOS 16.4 or later). It does not work inside the Android or iOS wrapper apps (their web view has no Web Push); those need Firebase Cloud Messaging, which is not set up.

How it works: the storefront tells the Worker (`POST /push/notify`) about a new order, booking or cancellation. The Worker reads that document from Firestore with the customer's own token (so a report cannot be faked) and sends an encrypted push to every registered admin device. When the admin changes a status, the console calls `POST /push/status` and the Worker pushes to the customer's device. Subscriptions live in a Cloudflare KV namespace; notifications carry no customer name or phone number.

Set up (done on 2026-11-20): the KV namespace `ogbox-push` is bound to the Worker as `PUSH` (see `wrangler.toml`), the secret `VAPID_PRIVATE_JWK` holds the contents of `tools/vapid-private.json` (made by `node tools/gen-vapid.mjs`; git-ignored, keep a backup, never regenerate or every registered device goes quiet), and `firestore.rules` is published. The public key is `LH_PUSH.key` in `fb-config.js` of both repos.

To redeploy the Worker after editing `worker/relay.js`: `npx wrangler deploy` from this folder (on the office network set `HTTPS_PROXY` to the system proxy and `NODE_OPTIONS=--use-system-ca` first). Secrets and the KV binding are kept. Rules: `npx firebase-tools deploy --only firestore:rules`.

Turning it on is per device, because browsers only allow a notification prompt from a tap: the console shows a "Turn on" banner (and Settings, Alerts, Background notifications), and the storefront shows one on first visit. Install both as apps (Add to Home Screen on iPhone and iPad) and allow notifications once; after that every order and booking registers itself.
Limits: the Worker removes a device when its push service says the subscription is gone; an admin device that stays unused for 90 days is forgotten (it re-registers on the next visit); a customer's subscription is kept 3 days for an order and 120 days for a booking.

## Coupons

Owners manage coupons in the console's **Coupons** tab: percent off (with a ₹ cap), flat ₹ off, free delivery, or buy X get Y free, with a minimum order, start and end dates, total uses, uses per customer (by mobile number), channel (online, counter or both), order type, first order only, and "show to customers at checkout".

- Data: `coupons/{CODE}` (limits and the usage counter; owner writes, admins read), `couponsPublic/{CODE}` (label and conditions of published coupons, readable by customers), `redemptions/{orderId}` and `couponUse/{CODE}_{phone hash}` (written only by the relay Worker).
- Online orders with a coupon are placed through the relay (`POST /order`): the Worker prices the cart from the live menu, evaluates the coupon and writes the order, the redemption and the usage counters in one atomic Firestore commit. The rules refuse `cp`/`disc` on customer-written orders, so a discount cannot be forged. Orders without a coupon use the direct path as before. Customers need the internet to use a coupon.
- Counter: the code is checked live (`POST /coupon/check`) and reserved while charging (`POST /coupon/claim`); the bill carries the code and the discount, which the rules compare with the reservation. A coupon replaces the manual discount.
- Rejecting, voiding or cancelling an order releases the coupon use (`POST /coupon/release`).
- Setup: create a Firebase service-account key (Cloud Datastore User), `npx wrangler secret put FB_SA_JSON`, publish `firestore.rules`, then `npx wrangler deploy`. Without the secret the coupon routes answer 501 and orders without a coupon are unaffected.
- After changing the built-in menu run `node worker/gen-prices.js` (the Worker's price table); `node worker/coupon-test.js` fails when it is stale.

## Tests

`powershell
node mailer/test.js    # email templates, planner and mailer
node worker/test.js    # relay SMTP client against a fake server
node worker/coupon-test.js  # coupon rules, order pricing and the Worker's coupon routes against an in-memory Firestore
node e2e/run.js        # both web apps in Edge with a fake Firebase and relay (needs playwright-core; SHOP_DIR=..\og-box)
`

The end-to-end suite checks ordering, delivery tiers, live tracking, admin actions, email timing and de-duplication, fallbacks, analytics, CSV, layout and console errors. It replaces Firebase and SMTP with test doubles, so it cannot prove the real security rules or real mail delivery.
## Rebuild the Firebase bundle

```powershell
cd tools/fb
npm install
npm run build   # writes fb.js; copy it to the root of both repos
```

## Deploy

Push to `main`; the GitHub Actions workflow publishes the site. `core.js` is a copy of the storefront's `core.js` and must stay identical.
