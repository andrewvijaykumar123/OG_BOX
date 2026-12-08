-- 0004_control
-- Generated from src/migrations/index.js by scripts/export-migrations.js. Do not edit.

ALTER TABLE console_sessions ADD COLUMN role TEXT NOT NULL DEFAULT 'owner';

ALTER TABLE console_sessions ADD COLUMN user_id TEXT;

ALTER TABLE tenants ADD COLUMN state_note TEXT;

ALTER TABLE tenants ADD COLUMN state_since TEXT;

ALTER TABLE tenants ADD COLUMN trial_ends_at TEXT;

CREATE TABLE IF NOT EXISTS tenant_controls (
         tenant_id        TEXT PRIMARY KEY,
         version          INTEGER NOT NULL DEFAULT 1,
         overrides        TEXT NOT NULL DEFAULT '{}',
         policies         TEXT NOT NULL DEFAULT '{}',
         config           TEXT NOT NULL DEFAULT '{}',
         security         TEXT NOT NULL DEFAULT '{}',
         disabled_outlets TEXT NOT NULL DEFAULT '[]',
         updated_at       TEXT NOT NULL,
         updated_by       TEXT NOT NULL
       ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS control_history (
         seq       INTEGER PRIMARY KEY AUTOINCREMENT,
         tenant_id TEXT NOT NULL,
         version   INTEGER NOT NULL,
         doc       TEXT NOT NULL,
         actor     TEXT NOT NULL,
         reason    TEXT,
         ts        TEXT NOT NULL
       );

CREATE INDEX IF NOT EXISTS ix_control_history ON control_history (tenant_id, seq);

CREATE TABLE IF NOT EXISTS policy_events (
         seq       INTEGER PRIMARY KEY AUTOINCREMENT,
         tenant_id TEXT NOT NULL,
         outlet_id TEXT NOT NULL DEFAULT '',
         rule      TEXT NOT NULL,
         mode      TEXT NOT NULL,
         detail    TEXT NOT NULL DEFAULT '{}',
         ts        TEXT NOT NULL
       );

CREATE INDEX IF NOT EXISTS ix_policy_events ON policy_events (tenant_id, seq);

CREATE TABLE IF NOT EXISTS console_users (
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
       ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS console_settings (
         key   TEXT PRIMARY KEY,
         value TEXT NOT NULL
       ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS console_approvals (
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
       ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS support_grants (
         id         TEXT PRIMARY KEY,
         tenant_id  TEXT NOT NULL,
         actor      TEXT NOT NULL,
         reason     TEXT NOT NULL,
         started_at TEXT NOT NULL,
         expires_at TEXT NOT NULL,
         revoked    INTEGER NOT NULL DEFAULT 0
       ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS support_log (
         seq       INTEGER PRIMARY KEY AUTOINCREMENT,
         tenant_id TEXT NOT NULL,
         ts        TEXT NOT NULL,
         actor     TEXT NOT NULL,
         action    TEXT NOT NULL,
         detail    TEXT NOT NULL DEFAULT '{}'
       );

CREATE INDEX IF NOT EXISTS ix_support_log ON support_log (tenant_id, seq);

CREATE TABLE IF NOT EXISTS invoices_platform (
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
       ) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS ix_invoices_status ON invoices_platform (status, due_at);

CREATE TABLE IF NOT EXISTS announcements (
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
       ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS playbooks (
         id         TEXT PRIMARY KEY,
         name       TEXT NOT NULL,
         tenant_id  TEXT NOT NULL DEFAULT '*',
         trigger    TEXT NOT NULL,
         action     TEXT NOT NULL,
         dry_run    INTEGER NOT NULL DEFAULT 1,
         enabled    INTEGER NOT NULL DEFAULT 1,
         created_by TEXT NOT NULL,
         created_at TEXT NOT NULL
       ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS playbook_runs (
         id          TEXT PRIMARY KEY,
         playbook_id TEXT NOT NULL,
         tenant_id   TEXT NOT NULL,
         day         TEXT NOT NULL,
         dry_run     INTEGER NOT NULL,
         result      TEXT NOT NULL,
         ts          TEXT NOT NULL,
         UNIQUE (playbook_id, tenant_id, day)
       ) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS menu_publications (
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
       ) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS ix_menu_pub ON menu_publications (tenant_id, created_at);
