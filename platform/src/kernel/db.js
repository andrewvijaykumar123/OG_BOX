import { createClient } from '@libsql/client/web';

/**
 * Database port. Adapters exist for node:sqlite (tests, local), Cloudflare D1, and Turso/libSQL.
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

const normParams = (params = []) =>
  /** @type {any[]} */ (
    params.map((p) =>
      p === undefined || (typeof p === 'number' && !Number.isFinite(p))
        ? null
        : typeof p === 'boolean'
          ? p
            ? 1
            : 0
          : p,
    )
  );

/** Adapter over a Turso / libSQL database via HTTP (`@libsql/client/web`). */
export class TursoDb {
  /** @param {{ url: string, authToken?: string }} opts */
  constructor(opts) {
    this.client = createClient(opts);
  }

  async all(sql, params = []) {
    const r = await this.client.execute({ sql, args: normParams(params) });
    return r.rows.map((row) => ({ ...row }));
  }

  async first(sql, params = []) {
    const r = await this.client.execute({ sql, args: normParams(params) });
    return r.rows[0] ? { ...r.rows[0] } : null;
  }

  async run(sql, params = []) {
    const r = await this.client.execute({ sql, args: normParams(params) });
    return { changes: Number(r.rowsAffected ?? 0) };
  }

  /** @param {Stmt[]} stmts */
  async batch(stmts) {
    if (!stmts.length) return;
    await this.client.batch(
      stmts.map((s) => ({ sql: s.sql, args: normParams(s.params) })),
      'write',
    );
  }
}
