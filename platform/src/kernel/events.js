import { newId, toIso } from './util.js';
import { makeCtx } from '../iam/rbac.js';

/** Domain event names published through the transactional outbox. */
export const EVENTS = {
  ORDER_CREATED: 'order.created',
  ORDER_ACCEPTED: 'order.accepted',
  ORDER_READY: 'order.ready',
  ORDER_DELIVERED: 'order.delivered',
  ORDER_COMPLETED: 'order.completed',
  ORDER_CANCELLED: 'order.cancelled',
  PAYMENT_SUCCEEDED: 'payment.succeeded',
  PAYMENT_FAILED: 'payment.failed',
  REFUND_COMPLETED: 'refund.completed',
  STOCK_LOW: 'stock.low',
  RESERVATION_CONFIRMED: 'reservation.confirmed',
  DELIVERY_ASSIGNED: 'delivery.assigned',
};

export const MAX_ATTEMPTS = 8;
export const backoffMs = (attempts) => Math.min(30_000 * 2 ** (attempts - 1), 3_600_000);

/** A system actor used by background handlers; scoped to the event's tenant only. */
export const systemCtx = (tenantId, now = Date.now) =>
  makeCtx({
    tenantId,
    actor: { id: 'system', role: 'owner', kind: 'system', outlets: '*' },
    now,
    requestId: newId('SYS'),
  });

/**
 * At-least-once dispatcher for the outbox. Handlers must be idempotent. Failed events retry with exponential
 * backoff and move to the `dead` state (the dead-letter queue) after MAX_ATTEMPTS.
 */
export class EventBus {
  /** @param {import('./db.js').Db} db @param {{ now?: () => number }} [o] */
  constructor(db, o = /** @type {any} */ ({})) {
    this.db = db;
    this.now = o.now ?? Date.now;
    /** @type {Map<string, ((e: any, ctx: import('../iam/rbac.js').Ctx) => Promise<void>)[]>} */
    this.handlers = new Map();
  }

  /** @param {string} type  '*' subscribes to everything */
  on(type, fn) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
    return this;
  }

  async drain({ limit = 100 } = /** @type {any} */ ({})) {
    const stats = { delivered: 0, retried: 0, dead: 0 };
    const nowIso = toIso(this.now());
    const staleIso = toIso(this.now() - 120_000);
    await this.db.run(
      "UPDATE outbox SET status = 'pending', next_at = ? WHERE status = 'processing' AND next_at <= ?",
      [nowIso, staleIso],
    );
    const due = await this.db.all(
      "SELECT * FROM outbox WHERE status = 'pending' AND next_at <= ? ORDER BY created_at, rowid LIMIT ?",
      [nowIso, limit],
    );
    for (const row of due) {
      const claim = await this.db.run(
        "UPDATE outbox SET status = 'processing', attempts = attempts + 1, next_at = ? WHERE id = ? AND status = 'pending'",
        [nowIso, row.id],
      );
      if (claim.changes !== 1) continue;
      const event = {
        id: row.id,
        tenantId: row.tenant_id,
        outletId: row.outlet_id,
        type: row.type,
        payload: JSON.parse(row.payload),
        createdAt: row.created_at,
      };
      const ctx = systemCtx(row.tenant_id, this.now);
      const fns = [...(this.handlers.get(row.type) ?? []), ...(this.handlers.get('*') ?? [])];
      try {
        for (const fn of fns) await fn(event, ctx);
        await this.db.run("UPDATE outbox SET status = 'done', last_error = NULL WHERE id = ?", [row.id]);
        stats.delivered++;
      } catch (e) {
        const attempts = row.attempts + 1;
        const dead = attempts >= MAX_ATTEMPTS;
        await this.db.run('UPDATE outbox SET status = ?, next_at = ?, last_error = ? WHERE id = ?', [
          dead ? 'dead' : 'pending',
          toIso(this.now() + backoffMs(attempts)),
          String(e?.message ?? e).slice(0, 500),
          row.id,
        ]);
        stats[dead ? 'dead' : 'retried']++;
      }
    }
    return stats;
  }

  /** Drain repeatedly until nothing is due (handlers may enqueue follow-up events). */
  async drainAll(max = 20) {
    const total = { delivered: 0, retried: 0, dead: 0 };
    for (let i = 0; i < max; i++) {
      const s = await this.drain();
      total.delivered += s.delivered;
      total.retried += s.retried;
      total.dead += s.dead;
      if (!s.delivered && !s.dead) break;
    }
    return total;
  }

  /** Dead-letter queue for a tenant. @param {import('../iam/rbac.js').Ctx} ctx */
  async deadLetters(ctx) {
    const rows = await this.db.all("SELECT * FROM outbox WHERE tenant_id = ? AND status = 'dead' ORDER BY created_at", [
      ctx.tenantId,
    ]);
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      payload: JSON.parse(r.payload),
      attempts: r.attempts,
      lastError: r.last_error,
    }));
  }

  /** Put a dead event back in the queue. @param {import('../iam/rbac.js').Ctx} ctx */
  async replay(ctx, id) {
    const r = await this.db.run(
      "UPDATE outbox SET status = 'pending', attempts = 0, next_at = ? WHERE id = ? AND tenant_id = ? AND status = 'dead'",
      [toIso(this.now()), id, ctx.tenantId],
    );
    return r.changes === 1;
  }
}
