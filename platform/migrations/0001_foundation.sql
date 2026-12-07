-- 0001_foundation
-- Generated from src/migrations/index.js by scripts/export-migrations.js. Do not edit.

CREATE TABLE IF NOT EXISTS entities (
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
      ) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS ix_entities_outlet ON entities (tenant_id, kind, outlet_id, created_at, id);

CREATE INDEX IF NOT EXISTS ix_entities_created ON entities (tenant_id, kind, created_at, id);

CREATE TABLE IF NOT EXISTS unique_keys (
        tenant_id TEXT NOT NULL,
        scope     TEXT NOT NULL,
        key       TEXT NOT NULL,
        ref       TEXT,
        PRIMARY KEY (tenant_id, scope, key)
      ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS counters (
        tenant_id TEXT NOT NULL,
        name      TEXT NOT NULL,
        value     INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, name)
      ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS cas_guard (ok INTEGER NOT NULL);

CREATE TRIGGER IF NOT EXISTS cas_guard_clean AFTER INSERT ON cas_guard BEGIN DELETE FROM cas_guard; END;

CREATE TABLE IF NOT EXISTS audit_log (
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
      );

CREATE INDEX IF NOT EXISTS ix_audit_entity ON audit_log (tenant_id, entity_kind, entity_id, seq);

CREATE INDEX IF NOT EXISTS ix_audit_ts ON audit_log (tenant_id, ts);

CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is immutable'); END;

CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is immutable'); END;

CREATE TABLE IF NOT EXISTS ledger (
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
      );

CREATE INDEX IF NOT EXISTS ix_ledger_subject ON ledger (tenant_id, stream, subject, seq);

CREATE INDEX IF NOT EXISTS ix_ledger_outlet ON ledger (tenant_id, stream, outlet_id, ts);

CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;

CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;

CREATE TABLE IF NOT EXISTS outbox (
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
      );

CREATE INDEX IF NOT EXISTS ix_outbox_due ON outbox (status, next_at);

CREATE INDEX IF NOT EXISTS ix_outbox_tenant ON outbox (tenant_id, created_at);

CREATE TABLE IF NOT EXISTS idempotency_keys (
        tenant_id    TEXT NOT NULL,
        scope        TEXT NOT NULL,
        key          TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status       TEXT NOT NULL,
        response     TEXT,
        created_at   TEXT NOT NULL,
        PRIMARY KEY (tenant_id, scope, key)
      ) WITHOUT ROWID;
