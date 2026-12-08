/**
 * Ordered, idempotent migrations. Every statement uses IF NOT EXISTS so re-running is harmless; the runner
 * additionally records applied ids with a checksum. Never edit an applied migration: add a new one.
 * `scripts/export-migrations.js` renders these to `migrations/*.sql` for `wrangler d1 migrations apply`.
 */
export const MIGRATIONS = [
  {
    id: '0001_foundation',
    statements: [
      `CREATE TABLE IF NOT EXISTS entities (
        tenant_id  TEXT NOT NULL,
        kind       TEXT NOT NULL,
        id         TEXT NOT NULL,
        outlet_id  TEXT,
        version    INTEGER NOT NULL DEFAULT 1,
        data       TEXT NOT NULL CHECK (json_valid(data)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        PRIMARY KEY (tenant_id, kind, id)
      ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS ix_entities_outlet ON entities (tenant_id, kind, outlet_id, created_at, id)`,
      `CREATE INDEX IF NOT EXISTS ix_entities_created ON entities (tenant_id, kind, created_at, id)`,
      `CREATE TABLE IF NOT EXISTS unique_keys (
        tenant_id TEXT NOT NULL,
        scope     TEXT NOT NULL,
        key       TEXT NOT NULL,
        ref       TEXT,
        PRIMARY KEY (tenant_id, scope, key)
      ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS counters (
        tenant_id TEXT NOT NULL,
        name      TEXT NOT NULL,
        value     INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, name)
      ) WITHOUT ROWID`,
      // Optimistic-concurrency guard: a NULL insert aborts (and rolls back) the whole batch.
      `CREATE TABLE IF NOT EXISTS cas_guard (ok INTEGER NOT NULL)`,
      `CREATE TRIGGER IF NOT EXISTS cas_guard_clean AFTER INSERT ON cas_guard BEGIN DELETE FROM cas_guard; END`,
      `CREATE TABLE IF NOT EXISTS audit_log (
        seq         INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id   TEXT NOT NULL,
        outlet_id   TEXT,
        ts          TEXT NOT NULL,
        actor_id    TEXT NOT NULL,
        actor_role  TEXT,
        action      TEXT NOT NULL,
        entity_kind TEXT NOT NULL,
        entity_id   TEXT NOT NULL,
        before      TEXT,
        after       TEXT,
        request_id  TEXT,
        checksum    TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS ix_audit_entity ON audit_log (tenant_id, entity_kind, entity_id, seq)`,
      `CREATE INDEX IF NOT EXISTS ix_audit_ts ON audit_log (tenant_id, ts)`,
      `CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is immutable'); END`,
      `CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is immutable'); END`,
      // Append-only ledger for stock movements, loyalty points, consent, cash and communication history.
      `CREATE TABLE IF NOT EXISTS ledger (
        seq        INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id  TEXT NOT NULL,
        outlet_id  TEXT,
        stream     TEXT NOT NULL,
        subject    TEXT NOT NULL,
        ts         TEXT NOT NULL,
        qty        INTEGER NOT NULL DEFAULT 0,
        amount     INTEGER NOT NULL DEFAULT 0,
        ref        TEXT,
        data       TEXT NOT NULL CHECK (json_valid(data))
      )`,
      `CREATE INDEX IF NOT EXISTS ix_ledger_subject ON ledger (tenant_id, stream, subject, seq)`,
      `CREATE INDEX IF NOT EXISTS ix_ledger_outlet ON ledger (tenant_id, stream, outlet_id, ts)`,
      `CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END`,
      `CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END`,
      `CREATE TABLE IF NOT EXISTS outbox (
        id         TEXT PRIMARY KEY,
        tenant_id  TEXT NOT NULL,
        outlet_id  TEXT,
        type       TEXT NOT NULL,
        payload    TEXT NOT NULL CHECK (json_valid(payload)),
        created_at TEXT NOT NULL,
        status     TEXT NOT NULL DEFAULT 'pending',
        attempts   INTEGER NOT NULL DEFAULT 0,
        next_at    TEXT NOT NULL,
        last_error TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS ix_outbox_due ON outbox (status, next_at)`,
      `CREATE INDEX IF NOT EXISTS ix_outbox_tenant ON outbox (tenant_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS idempotency_keys (
        tenant_id    TEXT NOT NULL,
        scope        TEXT NOT NULL,
        key          TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status       TEXT NOT NULL,
        response     TEXT,
        created_at   TEXT NOT NULL,
        PRIMARY KEY (tenant_id, scope, key)
      ) WITHOUT ROWID`,
    ],
  },
  {
    id: '0002_rate_limits_and_search',
    statements: [
      `CREATE TABLE IF NOT EXISTS rate_limits (
        bucket  TEXT NOT NULL,
        window  INTEGER NOT NULL,
        count   INTEGER NOT NULL,
        PRIMARY KEY (bucket, window)
      ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS ix_entities_status ON entities (tenant_id, kind, json_extract(data, '$.status'), created_at)`,
    ],
  },
  {
    id: '0003_console',
    statements: [
      `CREATE TABLE IF NOT EXISTS tenants (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        slug        TEXT NOT NULL UNIQUE,
        status      TEXT NOT NULL DEFAULT 'active',
        plan        TEXT NOT NULL DEFAULT 'growth',
        region      TEXT,
        owner_email TEXT,
        demo        INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS metrics_daily (
        tenant_id     TEXT NOT NULL,
        outlet_id     TEXT NOT NULL,
        business_date TEXT NOT NULL,
        orders        INTEGER NOT NULL DEFAULT 0,
        cancelled     INTEGER NOT NULL DEFAULT 0,
        gross         INTEGER NOT NULL DEFAULT 0,
        discounts     INTEGER NOT NULL DEFAULT 0,
        net_sales     INTEGER NOT NULL DEFAULT 0,
        tax           INTEGER NOT NULL DEFAULT 0,
        takings       INTEGER NOT NULL DEFAULT 0,
        refunds       INTEGER NOT NULL DEFAULT 0,
        items         INTEGER NOT NULL DEFAULT 0,
        cust_new      INTEGER NOT NULL DEFAULT 0,
        cust_repeat   INTEGER NOT NULL DEFAULT 0,
        prep_n        INTEGER NOT NULL DEFAULT 0,
        prep_sum      INTEGER NOT NULL DEFAULT 0,
        prep_ok       INTEGER NOT NULL DEFAULT 0,
        by_channel    TEXT NOT NULL DEFAULT '{}',
        by_hour       TEXT NOT NULL DEFAULT '{}',
        by_method     TEXT NOT NULL DEFAULT '{}',
        top_items     TEXT NOT NULL DEFAULT '{}',
        updated_at    TEXT NOT NULL,
        PRIMARY KEY (tenant_id, outlet_id, business_date)
      ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS ix_metrics_date ON metrics_daily (business_date, tenant_id)`,
      `CREATE TABLE IF NOT EXISTS usage_daily (
        tenant_id TEXT NOT NULL,
        day       TEXT NOT NULL,
        api_calls INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (tenant_id, day)
      ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS alerts (
        id         TEXT PRIMARY KEY,
        tenant_id  TEXT NOT NULL,
        outlet_id  TEXT NOT NULL DEFAULT '',
        kind       TEXT NOT NULL,
        severity   TEXT NOT NULL,
        day        TEXT NOT NULL,
        message    TEXT NOT NULL,
        data       TEXT NOT NULL DEFAULT '{}',
        status     TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        UNIQUE (tenant_id, outlet_id, kind, day)
      ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS console_sessions (
        id         TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        actor      TEXT NOT NULL,
        ip         TEXT,
        created_at TEXT NOT NULL,
        last_seen  TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked    INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS console_audit (
        seq      INTEGER PRIMARY KEY AUTOINCREMENT,
        ts       TEXT NOT NULL,
        actor    TEXT NOT NULL,
        action   TEXT NOT NULL,
        target   TEXT,
        detail   TEXT NOT NULL DEFAULT '{}',
        ip       TEXT,
        checksum TEXT NOT NULL
      )`,
      `CREATE TRIGGER IF NOT EXISTS console_audit_no_update BEFORE UPDATE ON console_audit BEGIN SELECT RAISE(ABORT, 'console_audit is immutable'); END`,
      `CREATE TRIGGER IF NOT EXISTS console_audit_no_delete BEFORE DELETE ON console_audit BEGIN SELECT RAISE(ABORT, 'console_audit is immutable'); END`,
    ],
  },
];
