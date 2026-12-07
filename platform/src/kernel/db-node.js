import { DatabaseSync } from 'node:sqlite';

/** node:sqlite adapter (Node 22.5+). Batches run in one IMMEDIATE transaction and roll back on any error. */
export class NodeDb {
  /** @param {string} [file] */
  constructor(file = ':memory:') {
    this.sql = new DatabaseSync(file);
    this.sql.exec('PRAGMA foreign_keys = ON');
  }

  async all(sql, params = []) {
    return this.sql.prepare(sql).all(...norm(params));
  }

  async first(sql, params = []) {
    return this.sql.prepare(sql).get(...norm(params)) ?? null;
  }

  async run(sql, params = []) {
    const r = this.sql.prepare(sql).run(...norm(params));
    return { changes: Number(r.changes) };
  }

  /** @param {import('./db.js').Stmt[]} stmts */
  async batch(stmts) {
    if (!stmts.length) return;
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      for (const st of stmts) this.sql.prepare(st.sql).run(...norm(st.params ?? []));
      this.sql.exec('COMMIT');
    } catch (e) {
      this.sql.exec('ROLLBACK');
      throw e;
    }
  }

  close() {
    this.sql.close();
  }
}

const norm = (params) => params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? Number(p) : p));
