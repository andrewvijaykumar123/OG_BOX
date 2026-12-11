import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATIONS } from '../src/migrations/index.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const check = process.argv.includes('--check');
let bad = 0;

mkdirSync(dir, { recursive: true });
for (const m of MIGRATIONS) {
  const sql = `-- ${m.id}\n-- Generated from src/migrations/index.js by scripts/export-migrations.js. Do not edit.\n\n${m.statements.map((s) => `${s.trim()};`).join('\n\n')}\n`;
  const file = join(dir, `${m.id}.sql`);
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== sql) {
      console.error(`migrations/${m.id}.sql is out of date; run npm run migrations:export`);
      bad++;
    }
  } else writeFileSync(file, sql);
}
if (check) process.exit(bad ? 1 : 0);
console.log(`exported ${MIGRATIONS.length} migrations to ${dir}`);
