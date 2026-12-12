#!/usr/bin/env node
import { TursoDb } from '../src/kernel/db.js';
import { migrate } from '../src/kernel/migrate.js';
import { MIGRATIONS } from '../src/migrations/index.js';

const url = (process.env.TURSO_DATABASE_URL || '').trim();
const authToken = (process.env.TURSO_AUTH_TOKEN || '').trim();

if (!url) {
  console.log('TURSO_DATABASE_URL is not set; skipping Turso migrations.');
  process.exit(0);
}

const db = new TursoDb({ url, authToken });
const applied = await migrate(db, MIGRATIONS);
console.log(JSON.stringify({ ok: true, applied: applied.length, migrations: applied }));
