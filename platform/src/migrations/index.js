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
  {
    id: '0004_control',
    statements: [
      `ALTER TABLE console_sessions ADD COLUMN role TEXT NOT NULL DEFAULT 'owner'`,
      `ALTER TABLE console_sessions ADD COLUMN user_id TEXT`,
      `ALTER TABLE tenants ADD COLUMN state_note TEXT`,
      `ALTER TABLE tenants ADD COLUMN state_since TEXT`,
      `ALTER TABLE tenants ADD COLUMN trial_ends_at TEXT`,
      `CREATE TABLE IF NOT EXISTS tenant_controls (
         tenant_id        TEXT PRIMARY KEY,
         version          INTEGER NOT NULL DEFAULT 1,
         overrides        TEXT NOT NULL DEFAULT '{}',
         policies         TEXT NOT NULL DEFAULT '{}',
         config           TEXT NOT NULL DEFAULT '{}',
         security         TEXT NOT NULL DEFAULT '{}',
         disabled_outlets TEXT NOT NULL DEFAULT '[]',
         updated_at       TEXT NOT NULL,
         updated_by       TEXT NOT NULL
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS control_history (
         seq       INTEGER PRIMARY KEY AUTOINCREMENT,
         tenant_id TEXT NOT NULL,
         version   INTEGER NOT NULL,
         doc       TEXT NOT NULL,
         actor     TEXT NOT NULL,
         reason    TEXT,
         ts        TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS ix_control_history ON control_history (tenant_id, seq)`,
      `CREATE TABLE IF NOT EXISTS policy_events (
         seq       INTEGER PRIMARY KEY AUTOINCREMENT,
         tenant_id TEXT NOT NULL,
         outlet_id TEXT NOT NULL DEFAULT '',
         rule      TEXT NOT NULL,
         mode      TEXT NOT NULL,
         detail    TEXT NOT NULL DEFAULT '{}',
         ts        TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS ix_policy_events ON policy_events (tenant_id, seq)`,
      `CREATE TABLE IF NOT EXISTS console_users (
         id         TEXT PRIMARY KEY,
         username   TEXT NOT NULL UNIQUE,
         role       TEXT NOT NULL,
         salt       TEXT NOT NULL,
         hash       TEXT NOT NULL,
         iter       INTEGER NOT NULL,
         totp       TEXT,
         active     INTEGER NOT NULL DEFAULT 1,
         created_by TEXT NOT NULL,
         created_at TEXT NOT NULL
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS console_settings (
         key   TEXT PRIMARY KEY,
         value TEXT NOT NULL
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS console_approvals (
         id           TEXT PRIMARY KEY,
         action       TEXT NOT NULL,
         tenant_id    TEXT,
         payload      TEXT NOT NULL,
         status       TEXT NOT NULL DEFAULT 'pending',
         requested_by TEXT NOT NULL,
         requested_at TEXT NOT NULL,
         expires_at   TEXT NOT NULL,
         decided_by   TEXT,
         decided_at   TEXT,
         note         TEXT
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS support_grants (
         id         TEXT PRIMARY KEY,
         tenant_id  TEXT NOT NULL,
         actor      TEXT NOT NULL,
         reason     TEXT NOT NULL,
         started_at TEXT NOT NULL,
         expires_at TEXT NOT NULL,
         revoked    INTEGER NOT NULL DEFAULT 0
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS support_log (
         seq       INTEGER PRIMARY KEY AUTOINCREMENT,
         tenant_id TEXT NOT NULL,
         ts        TEXT NOT NULL,
         actor     TEXT NOT NULL,
         action    TEXT NOT NULL,
         detail    TEXT NOT NULL DEFAULT '{}'
       )`,
      `CREATE INDEX IF NOT EXISTS ix_support_log ON support_log (tenant_id, seq)`,
      `CREATE TABLE IF NOT EXISTS invoices_platform (
         id        TEXT PRIMARY KEY,
         tenant_id TEXT NOT NULL,
         period    TEXT NOT NULL,
         lines     TEXT NOT NULL,
         subtotal  INTEGER NOT NULL,
         tax       INTEGER NOT NULL,
         total     INTEGER NOT NULL,
         status    TEXT NOT NULL DEFAULT 'issued',
         issued_at TEXT NOT NULL,
         due_at    TEXT NOT NULL,
         paid_at   TEXT,
         reference TEXT,
         UNIQUE (tenant_id, period)
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS ix_invoices_status ON invoices_platform (status, due_at)`,
      `CREATE TABLE IF NOT EXISTS announcements (
         id            TEXT PRIMARY KEY,
         tenant_id     TEXT NOT NULL,
         kind          TEXT NOT NULL,
         severity      TEXT NOT NULL,
         title         TEXT NOT NULL,
         body          TEXT NOT NULL,
         starts_at     TEXT NOT NULL,
         ends_at       TEXT NOT NULL,
         blocks_writes INTEGER NOT NULL DEFAULT 0,
         cancelled     INTEGER NOT NULL DEFAULT 0,
         created_by    TEXT NOT NULL,
         created_at    TEXT NOT NULL
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS playbooks (
         id         TEXT PRIMARY KEY,
         name       TEXT NOT NULL,
         tenant_id  TEXT NOT NULL DEFAULT '*',
         trigger    TEXT NOT NULL,
         action     TEXT NOT NULL,
         dry_run    INTEGER NOT NULL DEFAULT 1,
         enabled    INTEGER NOT NULL DEFAULT 1,
         created_by TEXT NOT NULL,
         created_at TEXT NOT NULL
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS playbook_runs (
         id          TEXT PRIMARY KEY,
         playbook_id TEXT NOT NULL,
         tenant_id   TEXT NOT NULL,
         day         TEXT NOT NULL,
         dry_run     INTEGER NOT NULL,
         result      TEXT NOT NULL,
         ts          TEXT NOT NULL,
         UNIQUE (playbook_id, tenant_id, day)
       ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS menu_publications (
         id         TEXT PRIMARY KEY,
         tenant_id  TEXT NOT NULL,
         status     TEXT NOT NULL,
         note       TEXT,
         changes    TEXT NOT NULL,
         canary     TEXT NOT NULL DEFAULT '[]',
         before     TEXT NOT NULL DEFAULT '{}',
         created_by TEXT NOT NULL,
         created_at TEXT NOT NULL,
         updated_at TEXT NOT NULL
       ) WITHOUT ROWID`,
      `CREATE INDEX IF NOT EXISTS ix_menu_pub ON menu_publications (tenant_id, created_at)`,
    ],
  },
  {
    id: '0005_security',
    statements: [
      // Last accepted TOTP time step per subject (tenant staff or console operator); rejects code replay.
      `CREATE TABLE IF NOT EXISTS totp_steps (
         subject TEXT PRIMARY KEY,
         step    INTEGER NOT NULL
       ) WITHOUT ROWID`,
    ],
  },
  {
    id: '0006_indexes_and_cleanup',
    statements: [
      `ALTER TABLE rate_limits ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0`,
      `CREATE INDEX IF NOT EXISTS ix_entities_kind_tenant ON entities (kind, tenant_id)`,
      `CREATE INDEX IF NOT EXISTS ix_entities_bdate ON entities (tenant_id, kind, json_extract(data, '$.businessDate'))`,
      `CREATE INDEX IF NOT EXISTS ix_entities_order_id ON entities (tenant_id, kind, json_extract(data, '$.orderId'))`,
      `CREATE INDEX IF NOT EXISTS ix_entities_cust_id ON entities (tenant_id, kind, json_extract(data, '$.customerId'))`,
      `CREATE INDEX IF NOT EXISTS ix_entities_provider_ref ON entities (tenant_id, kind, json_extract(data, '$.providerRef'))`,
      `CREATE INDEX IF NOT EXISTS ix_entities_email ON entities (tenant_id, kind, json_extract(data, '$.email'))`,
      `CREATE INDEX IF NOT EXISTS ix_entities_phone_hash ON entities (tenant_id, kind, json_extract(data, '$.phoneHash'))`,
      `CREATE INDEX IF NOT EXISTS ix_entities_code ON entities (tenant_id, kind, json_extract(data, '$.code'))`,
      `CREATE INDEX IF NOT EXISTS ix_alerts_status_sev ON alerts (status, severity, day)`,
      `CREATE INDEX IF NOT EXISTS ix_console_sessions_user ON console_sessions (user_id, expires_at)`,
      `CREATE INDEX IF NOT EXISTS ix_console_approvals_status ON console_approvals (status, requested_at)`,
      `CREATE INDEX IF NOT EXISTS ix_support_grants_lookup ON support_grants (tenant_id, actor, revoked, expires_at)`,
      // Clean up any historical demo tenants and their associated rows
      `DELETE FROM entities WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM unique_keys WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM metrics_daily WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM alerts WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM usage_daily WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM tenant_controls WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM control_history WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM policy_events WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM announcements WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM menu_publications WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM support_grants WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM invoices_platform WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM playbook_runs WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1)`,
      `DELETE FROM tenants WHERE demo = 1`,
    ],
  },
];
