-- 0003_console
-- Generated from src/migrations/index.js by scripts/export-migrations.js. Do not edit.

CREATE TABLE IF NOT EXISTS tenants (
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
      ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS metrics_daily (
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
      ) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS ix_metrics_date ON metrics_daily (business_date, tenant_id);

CREATE TABLE IF NOT EXISTS usage_daily (
        tenant_id TEXT NOT NULL,
        day       TEXT NOT NULL,
        api_calls INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (tenant_id, day)
      ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS alerts (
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
      ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS console_sessions (
        id         TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        actor      TEXT NOT NULL,
        ip         TEXT,
        created_at TEXT NOT NULL,
        last_seen  TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked    INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS console_audit (
        seq      INTEGER PRIMARY KEY AUTOINCREMENT,
        ts       TEXT NOT NULL,
        actor    TEXT NOT NULL,
        action   TEXT NOT NULL,
        target   TEXT,
        detail   TEXT NOT NULL DEFAULT '{}',
        ip       TEXT,
        checksum TEXT NOT NULL
      );

CREATE TRIGGER IF NOT EXISTS console_audit_no_update BEFORE UPDATE ON console_audit BEGIN SELECT RAISE(ABORT, 'console_audit is immutable'); END;

CREATE TRIGGER IF NOT EXISTS console_audit_no_delete BEFORE DELETE ON console_audit BEGIN SELECT RAISE(ABORT, 'console_audit is immutable'); END;
