/**
 * Database port. Two adapters exist: node:sqlite (tests, local) and Cloudflare D1 (production).
 * All business code talks only to this interface.
 *
 * @typedef {{ sql: string, params?: unknown[] }} Stmt
 * @typedef {{
 *   all(sql: string, params?: unknown[]): Promise<any[]>,
 *   first(sql: string, params?: unknown[]): Promise<any | null>,
 *   run(sql: string, params?: unknown[]): Promise<{ changes: number }>,
 *   batch(stmts: Stmt[]): Promise<void>,
 * }} Db
 */

/** Adapter over a Cloudflare D1 binding. D1 batches are atomic: any failing statement rolls all back. */
export class D1Db {
  /** @param {any} d1 */
  constructor(d1) {
    this.d1 = d1;
  }

  async all(sql, params = []) {
    const r = await this.d1
      .prepare(sql)
      .bind(...params)
      .all();
    return r.results ?? [];
  }

  async first(sql, params = []) {
    return (
      (await this.d1
        .prepare(sql)
        .bind(...params)
        .first()) ?? null
    );
  }

  async run(sql, params = []) {
    const r = await this.d1
      .prepare(sql)
      .bind(...params)
      .run();
    return { changes: r.meta?.changes ?? 0 };
  }

  /** @param {Stmt[]} stmts */
  async batch(stmts) {
    if (!stmts.length) return;
    await this.d1.batch(stmts.map((s) => this.d1.prepare(s.sql).bind(...(s.params ?? []))));
  }
}
