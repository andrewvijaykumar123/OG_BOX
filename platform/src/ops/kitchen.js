import { conflict, validation } from '../kernel/errors.js';
import { newId } from '../kernel/util.js';
import { EVENTS } from '../kernel/events.js';
import { requirePerm } from '../iam/rbac.js';
import { businessDate } from '../tax/gst.js';
import { buildKot } from './print.js';
import { ORDER_NEXT } from './states.js';

/** Kitchen order tickets, station routing and the kitchen display with SLA timers. */
export class Kitchen {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('../org/org.js').Org} org @param {import('./print.js').Printing | null} printing */
  constructor(repo, org, printing = null) {
    this.repo = repo;
    this.org = org;
    this.printing = printing;
  }

  /**
   * Stage one KOT per station for `lines` into `tx`. Routing comes from each line's station, so a burger and a
   * dessert print at different stations. Returns the KOTs and a lineId -> kotId map.
   */
  async stage(tx, ctx, order, lines) {
    const outletId = /** @type {string} */ (order.outletId);
    const policy = await this.org.policy(ctx, outletId);
    const date = businessDate(ctx.now());
    const byStation = new Map();
    for (const l of lines) byStation.set(l.station, [...(byStation.get(l.station) ?? []), l]);
    const kots = [];
    const lineKot = new Map();
    for (const [station, ls] of byStation) {
      const number = await this.repo.nextSeq(ctx, `kot:${outletId}:${date}`);
      const data = {
        orderId: order.id,
        orderNumber: order.data.number,
        station,
        number,
        status: policy.kdsStatuses[0],
        businessDate: date,
        reprints: 0,
        slaMs: policy.kdsSlaMs[station] ?? policy.kdsSlaMs.default,
        items: ls.map((l) => ({ lineId: l.id, name: l.name, qty: l.qty, notes: l.notes ?? '', state: 'active' })),
      };
      const kot = tx.insert('kot', data, { id: newId('KOT'), outletId, audit: 'kot.create' });
      kots.push(kot);
      for (const l of ls) lineKot.set(l.id, kot.id);
      this.printing?.stage(tx, outletId, {
        printer: station,
        kind: 'kot',
        bytes: buildKot(data, {
          number: order.data.number,
          channel: order.data.channel,
          tableCode: order.data.tableCode,
        }),
        ref: kot.id,
      });
    }
    return { kots, lineKot };
  }

  /** Move a ticket along the configurable status list; keeps the order status in step. */
  async setStatus(ctx, kotId, to) {
    const kot = await this.repo.require(ctx, 'kot', kotId);
    const outletId = /** @type {string} */ (kot.outletId);
    requirePerm(ctx, 'kitchen.update', outletId);
    const { kdsStatuses: list } = await this.org.policy(ctx, outletId);
    const from = list.indexOf(kot.data.status);
    const next = list.indexOf(to);
    if (kot.data.status === 'cancelled') throw conflict('KOT is cancelled');
    if (next < 0) throw validation(`Unknown KDS status ${to}`);
    if (next <= from) throw conflict('KDS status can only move forward', { from: kot.data.status, to });
    const stamp = new Date(ctx.now()).toISOString();
    const tx = this.repo.tx(ctx);
    const patch = { status: to, [`${to}At`]: stamp };
    if (to === 'ready') patch.prepMs = ctx.now() - Date.parse(kot.createdAt);
    const updated = tx.update(kot, patch, { audit: `kot.${to}` });
    const order = await this.repo.require(ctx, 'order', kot.data.orderId);
    const readyIdx = list.indexOf('ready');
    if (readyIdx >= 0 && next >= readyIdx) {
      const siblings = await this.repo.listAll(ctx, 'kot', { outletId, where: { orderId: order.id } });
      const done = siblings.every(
        (k) => k.id === kot.id || k.data.status === 'cancelled' || list.indexOf(k.data.status) >= readyIdx,
      );
      if (done && (order.data.status === 'placed' || order.data.status === 'preparing')) {
        tx.update(order, { status: 'ready', readyAt: stamp }, { audit: 'order.ready' });
        tx.event(EVENTS.ORDER_READY, { orderId: order.id, channel: order.data.channel }, outletId);
      }
    } else if (to !== list[0] && order.data.status === 'placed' && ORDER_NEXT.placed.includes('preparing')) {
      tx.update(order, { status: 'preparing', startedAt: stamp }, { audit: 'order.preparing' });
      tx.event(EVENTS.ORDER_ACCEPTED, { orderId: order.id, channel: order.data.channel }, outletId);
    }
    await tx.commit();
    return updated;
  }

  /** Cancel a ticket (and its lines) before it is ready. */
  async cancel(ctx, kotId, reason) {
    const kot = await this.repo.require(ctx, 'kot', kotId);
    requirePerm(ctx, 'kitchen.update', kot.outletId ?? undefined);
    if (!reason) throw validation('A reason is required');
    const { kdsStatuses: list } = await this.org.policy(ctx, /** @type {string} */ (kot.outletId));
    if (list.indexOf(kot.data.status) >= list.indexOf('ready')) throw conflict('Ticket is already ready');
    const tx = this.repo.tx(ctx);
    tx.update(
      kot,
      (d) => ({
        ...d,
        status: 'cancelled',
        cancelReason: reason,
        items: d.items.map((i) => ({ ...i, state: 'void' })),
      }),
      { audit: 'kot.cancel' },
    );
    await tx.commit();
  }

  /** Reprint a ticket; the copy is marked DUPLICATE and counted. */
  async reprint(ctx, kotId) {
    const kot = await this.repo.require(ctx, 'kot', kotId);
    requirePerm(ctx, 'print.use', kot.outletId ?? undefined);
    if (!this.printing) throw conflict('Printing is not configured');
    const order = await this.repo.require(ctx, 'order', kot.data.orderId);
    const tx = this.repo.tx(ctx);
    tx.update(kot, { reprints: kot.data.reprints + 1 }, { audit: 'kot.reprint' });
    this.printing.stage(tx, /** @type {string} */ (kot.outletId), {
      printer: kot.data.station,
      kind: 'kot',
      bytes: buildKot(
        kot.data,
        { number: order.data.number, channel: order.data.channel, tableCode: order.data.tableCode },
        { duplicate: true },
      ),
      ref: kot.id,
    });
    await tx.commit();
  }

  /** Remove voided lines from an open ticket (used when a sent item is voided). */
  voidLines(tx, kot, lineIds) {
    tx.update(
      kot,
      (d) => {
        const items = d.items.map((i) => (lineIds.includes(i.lineId) ? { ...i, state: 'void' } : i));
        return { ...d, items, status: items.every((i) => i.state === 'void') ? 'cancelled' : d.status };
      },
      { audit: 'kot.void-lines' },
    );
  }

  /** Kitchen display: open tickets with elapsed time and SLA state (ok / warn / late). */
  async board(ctx, outletId, { station } = /** @type {any} */ ({})) {
    requirePerm(ctx, 'kitchen.read', outletId);
    const policy = await this.org.policy(ctx, outletId);
    const ready = policy.kdsStatuses.indexOf('ready');
    const all = await this.repo.listAll(ctx, 'kot', { outletId, where: station ? { station } : {} });
    const now = ctx.now();
    return all
      .filter(
        (k) =>
          k.data.status !== 'cancelled' &&
          policy.kdsStatuses.indexOf(k.data.status) < (ready < 0 ? policy.kdsStatuses.length : ready),
      )
      .map((k) => {
        const elapsedMs = now - Date.parse(k.createdAt);
        const ratio = elapsedMs / k.data.slaMs;
        return {
          id: k.id,
          number: k.data.number,
          station: k.data.station,
          status: k.data.status,
          items: k.data.items.filter((i) => i.state === 'active'),
          elapsedMs,
          slaMs: k.data.slaMs,
          sla: ratio >= 1 ? 'late' : ratio >= policy.kdsWarnRatio ? 'warn' : 'ok',
        };
      })
      .sort((a, b) => b.elapsedMs - a.elapsedMs);
  }
}
