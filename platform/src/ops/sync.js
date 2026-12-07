import { AppError } from '../kernel/errors.js';
import { idempotent } from '../kernel/idempotency.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';

const OPS = new Set(['order.create', 'order.add_items', 'order.cancel', 'payment.take']);

/**
 * Server side of offline POS sync. A device queues operations while offline and replays them in order after
 * reconnecting. Every op carries a client-generated `opId`, used as the idempotency key, so a retry after a lost
 * response can never duplicate an order or a payment. Business problems never drop a sale: they are recorded
 * as `sync_conflict` entities for a manager to resolve.
 */
export class Sync {
  /** @param {import('../kernel/repo.js').Repo} repo @param {{ orders: import('./orders.js').Orders, payments: import('../pay/payments.js').Payments, db: import('../kernel/db.js').Db }} deps */
  constructor(repo, deps) {
    this.repo = repo;
    this.d = deps;
  }

  /**
   * @param {import('../iam/rbac.js').Ctx} ctx
   * @param {{ opId: string, type: string, payload: any, clientTs?: number }[]} ops
   * @returns {Promise<{ opId: string, status: string, result?: any, error?: string }[]>}
   */
  async apply(ctx, outletId, deviceId, ops) {
    requirePerm(ctx, 'orders.create', outletId);
    if (!Array.isArray(ops) || ops.length > 100)
      throw new AppError('validation_failed', 400, 'A sync batch holds up to 100 operations');
    const out = [];
    for (const op of ops) {
      try {
        if (!OPS.has(op.type)) throw new AppError('validation_failed', 400, `Unsupported operation ${op.type}`);
        const r = await idempotent(this.d.db, ctx, 'sync', op.opId, { type: op.type, payload: op.payload }, () =>
          this.#run(ctx, outletId, deviceId, op),
        );
        out.push({
          opId: op.opId,
          status: r.replayed ? 'duplicate' : r.result.status,
          result: r.result.result,
          error: r.result.error,
        });
      } catch (e) {
        if (e instanceof AppError && e.status < 500) {
          await this.#conflict(ctx, outletId, deviceId, op, e.code, e.message);
          out.push({ opId: op.opId, status: 'rejected', error: e.code });
        } else out.push({ opId: op.opId, status: 'error', error: 'internal_error' });
      }
    }
    return out;
  }

  async #run(ctx, outletId, deviceId, op) {
    const p = op.payload ?? {};
    switch (op.type) {
      case 'order.create': {
        // `clientId` is also a unique key on the order, a second guard against duplicates.
        const existing = await this.#byClientId(ctx, outletId, op.opId);
        if (existing) return { status: 'applied', result: { orderId: existing.id } };
        const order = await this.d.orders.create(ctx, outletId, { ...p, clientId: op.opId });
        if (order.data.priceDrift)
          await this.#conflict(
            ctx,
            outletId,
            deviceId,
            op,
            'price_drift',
            `Quoted ${order.data.priceDrift.expected}, server price ${order.data.priceDrift.actual}`,
            order.id,
          );
        return {
          status: 'applied',
          result: { orderId: order.id, number: order.data.number, total: order.data.totals.payable },
        };
      }
      case 'order.add_items': {
        const order = await this.#resolve(ctx, outletId, p);
        if (['ready', 'served', 'completed', 'cancelled', 'out_for_delivery'].includes(order.data.status)) {
          await this.#conflict(
            ctx,
            outletId,
            deviceId,
            op,
            'late_edit',
            `Order is already ${order.data.status}`,
            order.id,
          );
          return { status: 'conflict', error: 'late_edit' };
        }
        await this.d.orders.addItems(ctx, order.id, p.items);
        return { status: 'applied', result: { orderId: order.id } };
      }
      case 'order.cancel': {
        const order = await this.#resolve(ctx, outletId, p);
        await this.d.orders.cancel(ctx, order.id, p.reason ?? 'Cancelled offline');
        return { status: 'applied', result: { orderId: order.id } };
      }
      default: {
        const order = await this.#resolve(ctx, outletId, p);
        if (order.data.status === 'cancelled') {
          await this.#conflict(
            ctx,
            outletId,
            deviceId,
            op,
            'payment_on_cancelled',
            'Payment recorded offline for an order that was cancelled',
            order.id,
          );
          return { status: 'conflict', error: 'payment_on_cancelled' };
        }
        const r = await this.d.payments.pay(
          ctx,
          order.id,
          { method: p.method, amount: p.amount, tendered: p.tendered, reference: p.reference, billId: p.billId },
          `sync-${op.opId}`.slice(0, 80),
        );
        return { status: 'applied', result: r.result };
      }
    }
  }

  async #byClientId(ctx, outletId, clientId) {
    return (await this.repo.list(ctx, 'order', { outletId, where: { clientId }, limit: 1 })).items[0] ?? null;
  }

  /** Orders are referenced by server id or by the opId of the op that created them. */
  async #resolve(ctx, outletId, p) {
    const order = p.orderId
      ? await this.repo.require(ctx, 'order', p.orderId)
      : await this.#byClientId(ctx, outletId, p.clientId);
    if (!order) throw new AppError('not_found', 404, 'Referenced order was not found');
    return order;
  }

  async #conflict(ctx, outletId, deviceId, op, reason, message, orderId = null) {
    const tx = this.repo.tx(ctx);
    tx.insert(
      'sync_conflict',
      {
        status: 'open',
        reason,
        message: message.slice(0, 200),
        opId: op.opId,
        opType: op.type,
        deviceId,
        orderId,
        clientId: op.opId,
        payload: op.payload ?? null,
        clientTs: op.clientTs ?? null,
      },
      { id: newId('SYN'), outletId, audit: 'sync.conflict' },
    );
    await tx.commit();
  }

  /** Manager decision on a conflict; recorded for audit. */
  async resolve(ctx, conflictId, { action, note = '' }) {
    const c = await this.repo.require(ctx, 'sync_conflict', conflictId);
    requirePerm(ctx, 'sync.resolve', c.outletId ?? undefined);
    if (!['accept', 'discard'].includes(action))
      throw new AppError('validation_failed', 400, 'action must be accept or discard');
    if (c.data.status !== 'open') throw new AppError('conflict', 409, 'Conflict already resolved');
    const tx = this.repo.tx(ctx);
    tx.update(
      c,
      { status: action === 'accept' ? 'accepted' : 'discarded', note, resolvedBy: ctx.actor.id },
      { audit: `sync.conflict.${action}` },
    );
    await tx.commit();
  }
}
