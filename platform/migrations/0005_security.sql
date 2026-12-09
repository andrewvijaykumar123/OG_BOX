-- 0005_security
-- Generated from src/migrations/index.js by scripts/export-migrations.js. Do not edit.

CREATE TABLE IF NOT EXISTS totp_steps (
         subject TEXT PRIMARY KEY,
         step    INTEGER NOT NULL
       ) WITHOUT ROWID;
