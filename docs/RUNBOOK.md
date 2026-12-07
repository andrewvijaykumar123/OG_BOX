# Runbook: backup, restore, monitoring, rollback

## Targets

RPO <= 15 minutes and RTO <= 2 hours are configurable policy values (`rpoMinutes`, `rtoMinutes`). Meeting them depends on
Cloudflare D1 Time Travel (point-in-time restore, last 30 days) plus the nightly export below. These targets have **not** been
drilled because no D1 database was available in the build environment; run the drill below before go-live.

## Backups

- Continuous: D1 Time Travel is on by default. Record the bookmark before risky changes: `npx wrangler d1 time-travel info ogbox-platform`.
- Nightly logical export (store in a separate account/bucket): `npx wrangler d1 export ogbox-platform --remote --output backup-$(date +%F).sql`.
- Secrets: keep sealed offline copies of `PII_KEY`, `PII_HASH_KEY`, `SESSION_SECRET`, `QR_SECRET`. Without `PII_KEY` encrypted contact data is unrecoverable.

## Restore drill (quarterly)

1. Create a scratch database: `npx wrangler d1 create ogbox-restore-test`.
2. Import the latest export: `npx wrangler d1 execute ogbox-restore-test --remote --file backup.sql`.
3. Verify: `SELECT COUNT(*) FROM entities;` and run the audit check (`Repo.verifyAudit` for each tenant) and `npm run migrations:check`.
4. Point a preview Worker at it and call `GET /v1/ready`.
5. Record elapsed time against the RTO.

Point-in-time restore of production: `npx wrangler d1 time-travel restore ogbox-platform --timestamp <ISO time>` (stop the cron first by removing `[triggers]`, deploy, restore, re-add).

## Rollback

- Code: redeploy the previous Worker version (`npx wrangler rollback`).
- Schema: migrations are additive and idempotent; never edit an applied migration (the runner rejects a changed checksum). To undo a schema change, add a new migration. Data written by a newer version stays valid for the older one because entity data is JSON.
- Data: use Time Travel, then replay the outbox for events after the restore point (events not yet delivered stay `pending`).

## Monitoring and logs

- Every request logs one JSON line: `requestId, tenant, actor, method, path template, status, ms`. 5xx errors go to `onError` (wire to Sentry/Logpush; error bodies never include internals).
- `GET /v1/health` (liveness) and `GET /v1/ready` (database + migrations) for uptime checks.
- Alerts to configure: 5xx rate, 429 rate, outbox `dead` rows (`EventBus.deadLetters`), webhook `dead` deliveries (`Webhooks.deadLetters`), `stock.low` backlog, DSR requests past `dueAt` (`Privacy.overdue`).
- Dead letters: inspect, fix the cause, then `EventBus.replay` / `Webhooks.replay`.

## Incident quick reference

| Symptom | Check | Action |
| --- | --- | --- |
| Orders not reaching the kitchen after online payment | Payment webhook delivery in provider console; `outbox` pending rows | Replay webhook (fixtures script), `EventBus.drainAll` |
| Duplicate payment complaints | `idempotency_keys` and `webhook_event` rows for the event id | Provider event ids are unique; refund via `Payments.requestRefund` |
| Staff locked out | `rate_limits` rows for `login:acct:<tenant>:<email>` | Wait 15 minutes or delete the row |
| Suspected data tampering | `Repo.verifyAudit` returns sequence numbers whose checksum fails | Restore from Time Travel; investigate by `actor_id` and `request_id` |
| Lost device | | `Auth.revokeAll(userId)` and `Auth.blockDevice` |

## Retention

`Privacy.runRetention(tenantId)` (cron, 06:00 UTC window) anonymises customers inactive for 3 years (configurable), and deletes
expired sessions, webhook deliveries, notifications, idempotency keys and delivered outbox rows. Invoices, credit notes, orders and
the audit log are kept for the statutory period.
