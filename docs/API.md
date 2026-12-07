# REST API v1

Base path `/v1`. JSON in and out. Errors: `{ "error": { "code", "message", "details" } }` with 400 validation, 401, 403, 404, 405, 409 conflict,
413, 415, 422 (idempotency payload mismatch), 429 (`Retry-After`), 500. Every response carries `x-request-id`, `x-api-version: 1`,
`x-ratelimit-remaining` and security headers (`CSP default-src 'none'`, HSTS, nosniff, no-store).

Authentication: `Authorization: Bearer <session token>` (from `POST /v1/auth/session`) or `X-API-Key: ogk.<tenant>.<id>.<secret>`
(routes marked "key ok"). Permissions and outlet scope come from the staff membership or the key. Cookies are never used, so CSRF is not applicable.
CORS is allow-list only (`ALLOWED_ORIGINS`), no credentials, no wildcard. Pagination: `?limit=` (max 200) and `?cursor=`; responses return `nextCursor`.
Mutating order and payment calls require an `Idempotency-Key` (8-80 characters); replays return the original result with `idempotent-replayed: true`.

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /health`, `GET /ready` | none | liveness, database and migrations |
| `POST /auth/session` | none | `{ tenantId, idToken, deviceId?, mfaCode? }` -> `{ token, expiresAt, mfa, mfaPending }` |
| `DELETE /auth/session` | session | sign out |
| `GET /me` | session, key ok | identity, role, outlets, permissions |
| `GET /outlets/{outlet}/menu` | key ok | effective menu with outlet overrides |
| `GET /outlets/{outlet}/orders?status=` | key ok | paginated orders |
| `POST /outlets/{outlet}/orders` | key ok | create order (prices come from the menu, never the client) |
| `GET /orders/{id}` | key ok | one order |
| `POST /orders/{id}/payments` | key ok | take a payment (`cash`, `card`, `upi_qr`, `counter`, `cod`) |
| `GET /orders/{id}/invoices` | key ok | GST invoices |
| `GET /outlets/{outlet}/reports/sales?from=&to=` | key ok | sales summary |
| `GET /exports/tally?outletId=&from=&to=` | key ok | TallyPrime XML |
| `POST /sync/{outlet}` | session, key ok | offline operations `{ deviceId, ops: [{ opId, type, payload }] }` |
| `POST /ai/query` | session | `{ question, outletId? }` -> answer with evidence, date range, uncertainty |
| `POST /ai/proposals`, `POST /ai/proposals/{id}/approve` | session | propose and approve an action (`{ confirm: id }`) |
| `POST /privacy/customers/{id}/export` | session | data-subject access export |
| `POST /webhooks/payments/{provider}/{tenant}` | provider signature | payment and refund events |
| `GET|POST /webhooks/whatsapp/{tenant}` | Meta signature | handshake, receipts, template status, STOP |

Outbound webhooks (managed with `Webhooks.createEndpoint`): POST with `x-og-event`, `x-og-delivery`, `x-og-signature: t=<unix>,v1=<hmac-sha256(secret, "t.body")>`.
Verify with `verifyWebhookSignature` and reject timestamps older than 5 minutes. Retries back off from 1 minute up to 6 hours, 6 attempts, then dead-letter.
Events: `order.created`, `order.accepted`, `order.ready`, `order.delivered`, `payment.succeeded`, `payment.failed`, `stock.low`.
