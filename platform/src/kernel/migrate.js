import { sha256Hex, toIso } from './util.js';

/**
 * Apply pending migrations in order. Safe to run repeatedly and from any earlier schema version.
 * @param {import('./db.js').Db} db
 * @param {{ id: string, statements: string[] }[]} migrations
 * @returns {Promise<string[]>} ids applied by this call
 */
export async function migrate(db, migrations) {
  await db.run(
    `CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`,
  );
  const done = new Map((await db.all('SELECT id, checksum FROM schema_migrations')).map((r) => [r.id, r.checksum]));
  const applied = [];
  for (const m of migrations) {
    const checksum = await sha256Hex(m.statements.join(';\n'));
    if (done.has(m.id)) {
      if (done.get(m.id) !== checksum) throw new Error(`migration ${m.id} was modified after being applied`);
      continue;
    }
    await db.batch([
      ...m.statements.map((sql) => ({ sql })),
      {
        sql: 'INSERT INTO schema_migrations (id, checksum, applied_at) VALUES (?, ?, ?)',
        params: [m.id, checksum, toIso(Date.now())],
      },
    ]);
    applied.push(m.id);
  }
  return applied;
}
