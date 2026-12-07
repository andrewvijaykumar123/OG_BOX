# Architecture decisions

1. **New `platform/` package, existing apps untouched.** The storefront and admin are static Firebase/Cloudflare Pages apps with
   client-side Firestore rules and no server tier. A multi-tenant, transactional platform needs a server-side data model, so it was
   built beside them (Cloudflare Worker + D1) rather than rewriting working code. Wiring the UIs to the platform is future work.
2. **Pure JavaScript with JSDoc**, no runtime dependencies. Matches the repo (no build step), runs unchanged on Workers and Node.
3. **Database port with two adapters** (`node:sqlite`, Cloudflare D1). All business code goes through `Repo`; nothing else issues SQL
   against business tables. Tenant id is part of every primary key and every query; outlet scope is enforced on reads, writes and ledgers.
4. **Generic entity table plus append-only tables.** Entities are JSON documents with versioned compare-and-set; stock, loyalty, consent,
   cash and communication history live in an append-only `ledger`; `audit_log` is immutable by trigger and carries a checksum per row.
   Filters are limited to indexed fields declared in `kinds.js`.
5. **Atomic units of work.** A `Tx` stages inserts, updates, ledger rows, audit rows and outbox events and commits them in one batch.
   Version checks use `changes()` plus a guarded insert so a stale write rolls back the whole batch on both SQLite and D1.
6. **Transactional outbox.** Domain events are written with the state change and delivered at-least-once with backoff and a dead-letter
   state. All event handlers are idempotent (unique keys, state checks).
7. **Money and tax as integers.** Paise and basis points everywhere; quantities as milli base units; no floating point in money paths.
8. **Idempotency everywhere it matters.** Client idempotency keys (API, offline sync), provider event ids (webhooks), unique keys (invoice
   numbers, slot holds, consumption per order).
9. **Authentication reuses Firebase** (existing admin users) via verified ID tokens, exchanged for revocable server sessions with MFA hooks.
10. **AI is advisory.** The assistant runs read-only tools and returns evidence; consequential actions are proposals that a person approves, executed with the approver's permissions.
11. **External services behind adapters** (payments, WhatsApp, printers, forecasting, accounting) with sandbox implementations and signed replay fixtures.
12. **Personal data is encrypted at field level** (AES-GCM, key in a secret) and looked up through keyed hashes; audit snapshots redact it.

Layout: `src/kernel` (db, repo, events, idempotency, validation), `src/iam`, `src/org`, `src/catalog`, `src/ops`, `src/pay`, `src/tax`,
`src/inventory`, `src/engage`, `src/delivery`, `src/guest`, `src/insights`, `src/intelligence`, `src/integrations`, `src/privacy`,
`src/api`, `src/worker`, `src/client`, with `src/platform.js` as the composition root.
