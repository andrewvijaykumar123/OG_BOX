-- 0002_rate_limits_and_search
-- Generated from src/migrations/index.js by scripts/export-migrations.js. Do not edit.

CREATE TABLE IF NOT EXISTS rate_limits (
        bucket  TEXT NOT NULL,
        window  INTEGER NOT NULL,
        count   INTEGER NOT NULL,
        PRIMARY KEY (bucket, window)
      ) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS ix_entities_status ON entities (tenant_id, kind, json_extract(data, '$.status'), created_at);
