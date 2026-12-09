import { conflict, forbidden, notFound, validation } from './errors.js';
import { KINDS } from './kinds.js';
import { canonical, newId, sha256Hex, toIso } from './util.js';
import { inScope } from '../iam/rbac.js';

/**
 * @typedef {{ id: string, kind: string, tenantId: string, outletId: string | null, version: number,
 *   createdAt: string, updatedAt: string, deletedAt: string | null, data: Record<string, any> }} Entity
 * @typedef {import('../iam/rbac.js').Ctx} Ctx
 */

const ID_PREFIX = 'ENT';
const FIELD_RE = /^[A-Za-z][A-Za-z0-9]*$/;
const encodeCursor = (ts, id) => btoa(`${ts}|${id}`).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decodeCursor = (c) => {
  try {
    return atob(c.replace(/-/g, '+').replace(/_/g, '/')).split('|');
  } catch {
    throw validation('Invalid cursor');
  }
};

function rowToEntity(r) {
  return {
    id: r.id,
    kind: r.kind,
    tenantId: r.tenant_id,
    outletId: r.outlet_id,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
    data: JSON.parse(r.data),
  };
}

function kindDef(kind) {
  const def = KINDS[kind];
  if (!def) throw new Error(`Unknown entity kind: ${kind}`);
  return def;
}

function mapDbError(e) {
  const m = String(e?.message ?? e);
  if (m.includes('cas_guard'))
    return conflict('The record was modified concurrently; reload and retry', { reason: 'version_conflict' });
  if (m.includes('UNIQUE constraint') || m.includes('PRIMARY KEY'))
    return conflict('Duplicate record', { reason: 'duplicate' });
  return e;
}

/** Tenant- and outlet-scoped repository. No other module issues SQL against business tables. */
export class Repo {
  /** @param {import('./db.js').Db} db */
  constructor(db) {
    this.db = db;
  }

  /** @param {Ctx} ctx @param {string} kind @param {string} id @returns {Promise<Entity | null>} */
  async get(ctx, kind, id, { includeDeleted = false } = /** @type {any} */ ({})) {
    kindDef(kind);
    const r = await this.db.first('SELECT * FROM entities WHERE tenant_id = ? AND kind = ? AND id = ?', [
      ctx.tenantId,
      kind,
      id,
    ]);
    if (!r || (r.deleted_at && !includeDeleted)) return null;
    const e = rowToEntity(r);
    return inScope(ctx, e.outletId) ? e : null;
  }

  /** @param {Ctx} ctx @param {string} kind @param {string} id @returns {Promise<Entity>} */
  async require(ctx, kind, id) {
    const e = await this.get(ctx, kind, id);
    if (!e) throw notFound(kind.replace(/_/g, ' '));
    return e;
  }

  /**
   * @param {Ctx} ctx @param {string} kind
   * @param {{ outletId?: string, where?: Record<string, any>, limit?: number, cursor?: string, dir?: 'asc'|'desc', includeDeleted?: boolean }} [q]
   * @returns {Promise<{ items: Entity[], nextCursor: string | null }>}
   */
  async list(ctx, kind, q = /** @type {any} */ ({})) {
    const def = kindDef(kind);
    const { sql, params } = this.#filter(ctx, kind, def, q);
    const limit = Math.min(q.limit ?? 50, 500);
    const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
    let cond = sql;
    const p = [...params];
    if (q.cursor) {
      const [ts, id] = decodeCursor(q.cursor);
      if (!ts || !id) throw validation('Invalid cursor');
      cond +=
        dir === 'ASC'
          ? ' AND (created_at > ? OR (created_at = ? AND id > ?))'
          : ' AND (created_at < ? OR (created_at = ? AND id < ?))';
      p.push(ts, ts, id);
    }
    const rows = await this.db.all(
      `SELECT * FROM entities WHERE ${cond} ORDER BY created_at ${dir}, id ${dir} LIMIT ?`,
      [...p, limit + 1],
    );
    const items = rows.slice(0, limit).map(rowToEntity);
    const last = items[items.length - 1];
    return { items, nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null };
  }

  /** Every match, following cursors. Use for bounded reporting windows only. */
  async listAll(ctx, kind, q = /** @type {any} */ ({})) {
    const out = [];
    let cursor;
    do {
      const r = await this.list(ctx, kind, { ...q, limit: 500, cursor });
      out.push(...r.items);
      cursor = r.nextCursor ?? undefined;
    } while (cursor);
    return out;
  }

  async count(ctx, kind, q = /** @type {any} */ ({})) {
    const { sql, params } = this.#filter(ctx, kind, kindDef(kind), q);
    return (await this.db.first(`SELECT COUNT(*) AS n FROM entities WHERE ${sql}`, params)).n;
  }

  #filter(ctx, kind, def, q) {
    const conds = ['tenant_id = ?', 'kind = ?'];
    const params = [ctx.tenantId, kind];
    if (!q.includeDeleted) conds.push('deleted_at IS NULL');
    if (def.scope === 'outlet') {
      if (q.outletId) {
        if (!inScope(ctx, q.outletId)) throw forbidden('Outlet not in scope', { outletId: q.outletId });
        conds.push('outlet_id = ?');
        params.push(q.outletId);
      } else if (ctx.actor.outlets !== '*') {
        if (!ctx.actor.outlets.length) conds.push('0');
        else {
          conds.push(`outlet_id IN (${ctx.actor.outlets.map(() => '?').join(',')})`);
          params.push(...ctx.actor.outlets);
        }
      }
    }
    for (const [field, cond] of Object.entries(q.where ?? {})) {
      if (!FIELD_RE.test(field) || !def.indexed.includes(field)) throw validation(`Cannot filter ${kind} by ${field}`);
      const col = `json_extract(data, '$.${field}')`;
      if (cond !== null && typeof cond === 'object' && !Array.isArray(cond)) {
        for (const [op, v] of Object.entries(cond)) {
          const sym = { gte: '>=', lte: '<=', gt: '>', lt: '<', ne: '!=' }[op];
          if (!sym) throw validation(`Unsupported operator ${op}`);
          conds.push(`${col} ${sym} ?`);
          params.push(v);
        }
      } else if (Array.isArray(cond)) {
        if (!cond.length) conds.push('0');
        else {
          conds.push(`${col} IN (${cond.map(() => '?').join(',')})`);
          params.push(...cond);
        }
      } else {
        conds.push(`${col} = ?`);
        params.push(cond);
      }
    }
    return { sql: conds.join(' AND '), params };
  }

  /** Atomic per-tenant counter. Values are unique and increasing; a failed later step can leave a gap. */
  async nextSeq(ctx, name) {
    const r = await this.db.first(
      'INSERT INTO counters (tenant_id, name, value) VALUES (?, ?, 1) ON CONFLICT (tenant_id, name) DO UPDATE SET value = value + 1 RETURNING value',
      [ctx.tenantId, name],
    );
    return r.value;
  }

  /** Sum of qty and amount for a ledger subject. @param {Ctx} ctx */
  async ledgerBalance(ctx, stream, subject, { outletId } = /** @type {any} */ ({})) {
    const [sql, p] = ledgerScope(ctx, stream, outletId);
    const r = await this.db.first(
      `SELECT COALESCE(SUM(qty),0) AS qty, COALESCE(SUM(amount),0) AS amount FROM ledger WHERE ${sql} AND subject = ?`,
      [...p, subject],
    );
    return { qty: r.qty, amount: r.amount };
  }

  /** Balance per subject for a stream (e.g. all ingredients at an outlet). @param {Ctx} ctx */
  async ledgerBalances(ctx, stream, { outletId, from, to } = /** @type {any} */ ({})) {
    const [sql, p] = ledgerScope(ctx, stream, outletId);
    let cond = sql;
    if (from) {
      cond += ' AND ts >= ?';
      p.push(from);
    }
    if (to) {
      cond += ' AND ts < ?';
      p.push(to);
    }
    const rows = await this.db.all(
      `SELECT subject, SUM(qty) AS qty, SUM(amount) AS amount FROM ledger WHERE ${cond} GROUP BY subject`,
      p,
    );
    return new Map(rows.map((r) => [r.subject, { qty: r.qty, amount: r.amount }]));
  }

  /** @param {Ctx} ctx */
  async ledgerRows(ctx, stream, { subject, outletId, from, to, limit = 500 } = /** @type {any} */ ({})) {
    const [sql, p] = ledgerScope(ctx, stream, outletId);
    let cond = sql;
    if (subject) {
      cond += ' AND subject = ?';
      p.push(subject);
    }
    if (from) {
      cond += ' AND ts >= ?';
      p.push(from);
    }
    if (to) {
      cond += ' AND ts < ?';
      p.push(to);
    }
    const rows = await this.db.all(`SELECT * FROM ledger WHERE ${cond} ORDER BY seq ASC LIMIT ?`, [...p, limit]);
    return rows.map((r) => ({
      seq: r.seq,
      outletId: r.outlet_id,
      stream: r.stream,
      subject: r.subject,
      ts: r.ts,
      qty: r.qty,
      amount: r.amount,
      ref: r.ref,
      data: JSON.parse(r.data),
    }));
  }

  /** @param {Ctx} ctx */
  async auditFor(ctx, { kind, id, limit = 200 } = /** @type {any} */ ({})) {
    const rows = kind
      ? await this.db.all(
          'SELECT * FROM audit_log WHERE tenant_id = ? AND entity_kind = ? AND entity_id = ? ORDER BY seq ASC LIMIT ?',
          [ctx.tenantId, kind, id, limit],
        )
      : await this.db.all('SELECT * FROM audit_log WHERE tenant_id = ? ORDER BY seq ASC LIMIT ?', [
          ctx.tenantId,
          limit,
        ]);
    return rows.map((r) => ({
      ...r,
      before: r.before ? JSON.parse(r.before) : null,
      after: r.after ? JSON.parse(r.after) : null,
    }));
  }

  /** Recompute every audit checksum for the tenant; returns sequence numbers that fail. @param {Ctx} ctx */
  async verifyAudit(ctx) {
    const rows = await this.db.all('SELECT * FROM audit_log WHERE tenant_id = ? ORDER BY seq', [ctx.tenantId]);
    const bad = [];
    for (const r of rows) if ((await auditChecksum(r)) !== r.checksum) bad.push(r.seq);
    return bad;
  }

  /** @param {Ctx} ctx */
  tx(ctx) {
    return new Tx(this, ctx);
  }
}

/** @returns {[string, any[]]} */
/** @returns {[string, any[]]} */
function ledgerScope(ctx, stream, outletId) {
  const conds = ['tenant_id = ?', 'stream = ?'];
  const params = [ctx.tenantId, stream];
  if (outletId) {
    if (!inScope(ctx, outletId)) throw forbidden('Outlet not in scope', { outletId });
    conds.push('outlet_id = ?');
    params.push(outletId);
  } else if (ctx.actor.outlets !== '*') {
    // Outlet-less (tenant-level) rows stay visible; outlet rows only inside scope.
    const list = ctx.actor.outlets;
    conds.push(
      list.length ? `(outlet_id IS NULL OR outlet_id IN (${list.map(() => '?').join(',')}))` : 'outlet_id IS NULL',
    );
    params.push(...list);
  }
  return [conds.join(' AND '), params];
}

const SENSITIVE = /(Enc|Hash|Secret|Token|otp)$|^(secret|password)$/i;

/** Copy of a record with encrypted/hashed/secret fields replaced, so audit history never carries personal data. */
function redact(v) {
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, SENSITIVE.test(k) && x !== null ? '[redacted]' : redact(x)]),
    );
  return v;
}

const auditChecksum = (r) =>
  sha256Hex(
    canonical({
      t: r.tenant_id,
      o: r.outlet_id,
      ts: r.ts,
      a: r.actor_id,
      r: r.actor_role,
      ac: r.action,
      k: r.entity_kind,
      e: r.entity_id,
      b: r.before ? JSON.parse(r.before) : null,
      af: r.after ? JSON.parse(r.after) : null,
      q: r.request_id,
    }),
  );

/** Unit of work. Everything staged is committed in one atomic batch, or not at all. */
export class Tx {
  /** @param {Repo} repo @param {Ctx} ctx */
  constructor(repo, ctx) {
    this.repo = repo;
    this.ctx = ctx;
    /** @type {import('./db.js').Stmt[]} */
    this.stmts = [];
    /** @type {(() => Promise<import('./db.js').Stmt>)[]} */
    this.late = [];
    this.stamp = toIso(ctx.now());
  }

  /**
   * @param {string} kind @param {Record<string, any>} data
   * @param {{ id?: string, outletId?: string | null, unique?: [string, string][], audit?: string }} [o]
   * @returns {Entity}
   */
  insert(kind, data, o = /** @type {any} */ ({})) {
    const def = kindDef(kind);
    const outletId = o.outletId ?? null;
    if (def.scope === 'outlet' && !outletId) throw validation(`${kind} requires an outlet`);
    if (def.scope === 'tenant' && outletId) throw validation(`${kind} is tenant scoped`);
    if (outletId && !inScope(this.ctx, outletId)) throw forbidden('Outlet not in scope', { outletId });
    const id = o.id ?? newId(ID_PREFIX);
    const e = {
      id,
      kind,
      tenantId: this.ctx.tenantId,
      outletId,
      version: 1,
      createdAt: this.stamp,
      updatedAt: this.stamp,
      deletedAt: null,
      data: { ...data },
    };
    this.stmts.push({
      sql: 'INSERT INTO entities (tenant_id, kind, id, outlet_id, version, data, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
      params: [e.tenantId, kind, id, outletId, JSON.stringify(e.data), this.stamp, this.stamp],
    });
    for (const [scope, key] of o.unique ?? []) {
      this.stmts.push({
        sql: 'INSERT INTO unique_keys (tenant_id, scope, key, ref) VALUES (?, ?, ?, ?)',
        params: [e.tenantId, scope, key, id],
      });
    }
    if (o.audit) this.audit(o.audit, e, null, e.data);
    return e;
  }

  /**
   * Compare-and-set update using the entity's loaded version. Returns the new in-memory entity.
   * @param {Entity} e @param {Record<string, any> | ((d: Record<string, any>) => Record<string, any>)} patch
   * @param {{ audit?: string }} [o]
   * @returns {Entity}
   */
  update(e, patch, o = /** @type {any} */ ({})) {
    if (e.tenantId !== this.ctx.tenantId) throw forbidden('Cross-tenant access denied');
    if (!inScope(this.ctx, e.outletId)) throw forbidden('Outlet not in scope', { outletId: e.outletId });
    const data = typeof patch === 'function' ? patch(structuredClone(e.data)) : { ...e.data, ...patch };
    const next = { ...e, version: e.version + 1, updatedAt: this.stamp, data };
    this.stmts.push(
      {
        sql: 'UPDATE entities SET data = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND kind = ? AND id = ? AND version = ? AND deleted_at IS NULL',
        params: [JSON.stringify(data), this.stamp, e.tenantId, e.kind, e.id, e.version],
      },
      { sql: 'INSERT INTO cas_guard (ok) SELECT CASE WHEN changes() = 1 THEN 1 END' },
    );
    if (o.audit) this.audit(o.audit, next, e.data, data);
    return next;
  }

  /** Soft delete (kept for audit and retention workflows). @param {Entity} e */
  remove(e, o = /** @type {any} */ ({})) {
    if (e.tenantId !== this.ctx.tenantId) throw forbidden('Cross-tenant access denied');
    if (!inScope(this.ctx, e.outletId)) throw forbidden('Outlet not in scope', { outletId: e.outletId });
    this.stmts.push(
      {
        sql: 'UPDATE entities SET deleted_at = ?, version = version + 1, updated_at = ? WHERE tenant_id = ? AND kind = ? AND id = ? AND version = ? AND deleted_at IS NULL',
        params: [this.stamp, this.stamp, e.tenantId, e.kind, e.id, e.version],
      },
      { sql: 'INSERT INTO cas_guard (ok) SELECT CASE WHEN changes() = 1 THEN 1 END' },
    );
    if (o.audit) this.audit(o.audit, e, e.data, null);
  }

  /**
   * Append a debit only if the subject's running balance covers it, atomically with the rest of the batch: when the
   * guard fails the whole transaction (including the discount it pays for) rolls back, so concurrent spends cannot overdraw.
   * @param {string} stream @param {{ subject: string, qty?: number, amount?: number, ref?: string, data?: any }} row
   */
  ledgerDebit(stream, row) {
    const col = row.qty ? 'qty' : 'amount';
    const spend = Math.abs(row.qty ?? row.amount ?? 0);
    this.stmts.push(
      {
        sql: `INSERT INTO ledger (tenant_id, outlet_id, stream, subject, ts, qty, amount, ref, data)
          SELECT ?, NULL, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COALESCE(SUM(${col}), 0) FROM ledger WHERE tenant_id = ? AND stream = ? AND subject = ?) >= ?`,
        params: [
          this.ctx.tenantId,
          stream,
          row.subject,
          this.stamp,
          row.qty ?? 0,
          row.amount ?? 0,
          row.ref ?? null,
          JSON.stringify(row.data ?? {}),
          this.ctx.tenantId,
          stream,
          row.subject,
          spend,
        ],
      },
      { sql: 'INSERT INTO cas_guard (ok) SELECT CASE WHEN changes() = 1 THEN 1 END' },
    );
  }

  /** Append an immutable ledger row (stock, loyalty, consent, cash, communications). */
  ledger(stream, row) {
    if (row.outletId && !inScope(this.ctx, row.outletId))
      throw forbidden('Outlet not in scope', { outletId: row.outletId });
    this.stmts.push({
      sql: 'INSERT INTO ledger (tenant_id, outlet_id, stream, subject, ts, qty, amount, ref, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      params: [
        this.ctx.tenantId,
        row.outletId ?? null,
        stream,
        row.subject,
        row.ts ?? this.stamp,
        row.qty ?? 0,
        row.amount ?? 0,
        row.ref ?? null,
        JSON.stringify(row.data ?? {}),
      ],
    });
  }

  /** Stage an audit record with actor, action, entity, before and after. Encrypted and hashed personal data is redacted. */
  audit(action, entity, before, after) {
    const { ctx } = this;
    this.late.push(async () => {
      const rec = {
        tenant_id: ctx.tenantId,
        outlet_id: entity.outletId ?? null,
        ts: this.stamp,
        actor_id: ctx.actor.id,
        actor_role: ctx.actor.role,
        action,
        entity_kind: entity.kind,
        entity_id: entity.id,
        before: before ? JSON.stringify(redact(before)) : null,
        after: after ? JSON.stringify(redact(after)) : null,
        request_id: ctx.requestId,
      };
      return {
        sql: 'INSERT INTO audit_log (tenant_id, outlet_id, ts, actor_id, actor_role, action, entity_kind, entity_id, before, after, request_id, checksum) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        params: [
          rec.tenant_id,
          rec.outlet_id,
          rec.ts,
          rec.actor_id,
          rec.actor_role,
          rec.action,
          rec.entity_kind,
          rec.entity_id,
          rec.before,
          rec.after,
          rec.request_id,
          await auditChecksum(rec),
        ],
      };
    });
  }

  /** Stage a domain event in the transactional outbox. */
  event(type, payload, outletId = null) {
    this.stmts.push({
      sql: 'INSERT INTO outbox (id, tenant_id, outlet_id, type, payload, created_at, next_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      params: [newId('EVT', 14), this.ctx.tenantId, outletId, type, JSON.stringify(payload), this.stamp, this.stamp],
    });
  }

  /** Stage raw SQL (used by services that own special tables, e.g. idempotency). */
  raw(stmt) {
    this.stmts.push(stmt);
  }

  async commit() {
    const all = [...this.stmts];
    for (const f of this.late) all.push(await f());
    this.stmts = [];
    this.late = [];
    try {
      await this.repo.db.batch(all);
    } catch (e) {
      throw mapDbError(e);
    }
  }
}
