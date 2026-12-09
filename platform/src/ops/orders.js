import { conflict, forbidden, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { EVENTS } from '../kernel/events.js';
import { inScope, requirePerm } from '../iam/rbac.js';
import { businessDate } from '../tax/gst.js';
import { priceOrder } from './pricing.js';
import { assertMove, ORDER_NEXT, TERMINAL } from './states.js';
import { percentOf } from '../kernel/money.js';

const createSchema = s.obj({
  channel: s.enum(['dine', 'take', 'deliver', 'qr']),
  items: s.arr(
    s.obj({ itemId: s.str({ max: 40 }), qty: s.int({ min: 1, max: 99 }), notes: s.opt(s.str({ max: 120 })) }),
    { min: 1, max: 80 },
  ),
  tableSessionId: s.opt(s.str({ max: 40 })),
  customerId: s.opt(s.str({ max: 40 })),
  clientId: s.opt(s.str({ min: 8, max: 64 })),
  expectedTotal: s.opt(s.int({ min: 0 })),
  prepaid: s.opt(s.bool()),
  hold: s.opt(s.bool()),
  supplyState: s.opt(s.str({ re: /^\d{2}$/ })),
  dest: s.opt(
    s.obj({
      latE6: s.int({ min: -90_000_000, max: 90_000_000 }),
      lngE6: s.int({ min: -180_000_000, max: 180_000_000 }),
      line: s.str({ min: 5, max: 250 }),
      stateCode: s.opt(s.str({ re: /^\d{2}$/ })),
    }),
  ),
  charges: s.opt(
    s.arr(
      s.obj({
        name: s.str({ max: 40 }),
        amount: s.int({ min: 0, max: 1_000_000 }),
        rateBps: s.opt(s.int({ min: 0, max: 2800 })),
      }),
      { max: 5 },
    ),
  ),
});

const lineSchema = s.arr(
  s.obj({ itemId: s.str({ max: 40 }), qty: s.int({ min: 1, max: 99 }), notes: s.opt(s.str({ max: 120 })) }),
  { min: 1, max: 80 },
);
const discountSchema = s.obj({
  kind: s.enum(['pct', 'amount']),
  value: s.int({ min: 1, max: 100_000_000 }),
  reason: s.str({ min: 3, max: 120 }),
});

const EDITABLE = new Set(['open', 'held', 'placed', 'preparing', 'pending_payment']);

/** Order lifecycle: create, edit, hold/resume, kitchen hand-off, discounts, comps, voids and cancellation. */
export class Orders {
  /**
   * @param {import('../kernel/repo.js').Repo} repo
   * @param {{ catalog: import('../catalog/catalog.js').Catalog, org: import('../org/org.js').Org, kitchen: import('./kitchen.js').Kitchen, approvals: import('./approvals.js').Approvals, stockGuard?: (ctx: any, outletId: string, lines: any[]) => Promise<void>, guard?: (ctx: any, action: string, data: any) => Promise<void>, deliveryQuote?: (ctx: any, outletId: string, dest: any) => Promise<{ fee: number, etaMin: number, km10: number }>, encrypt?: (plain: string) => Promise<string> }} deps
   */
  constructor(repo, deps) {
    this.repo = repo;
    this.d = deps;
    deps.approvals.register('discount', (ctx, a, tx) =>
      this.#applyDiscountTx(ctx, a.data.orderId, a.data.payload, tx, a.data.requestedBy),
    );
    deps.approvals.register('comp', (ctx, a, tx) =>
      this.#compTx(ctx, a.data.orderId, a.data.payload.lineId, a.data.reason, tx),
    );
    deps.approvals.register('void', (ctx, a, tx) =>
      this.#voidTx(ctx, a.data.orderId, a.data.payload.lineId, a.data.reason, tx),
    );
  }

  async create(ctx, outletId, input) {
    requirePerm(ctx, 'orders.create', outletId);
    const o = parse(createSchema, input);
    let customerId = o.customerId ?? null;
    if (ctx.actor.kind === 'customer') {
      // Customers can only order as themselves; anonymous QR guests have no CRM record and stay unlinked.
      const own = (await this.repo.get(ctx, 'customer', ctx.actor.id)) ? ctx.actor.id : null;
      if (customerId && customerId !== own) throw forbidden('Orders can only be placed for yourself');
      customerId = own;
    } else if (customerId) {
      requirePerm(ctx, 'crm.write');
      await this.repo.require(ctx, 'customer', customerId);
    }
    const outlet = await this.repo.require(ctx, 'outlet', outletId);
    if (outlet.data.status !== 'active') throw conflict('Outlet is not accepting orders');
    const now = ctx.now();
    const minute =
      new Date(now + outlet.data.utcOffsetMin * 60_000).getUTCHours() * 60 +
      new Date(now + outlet.data.utcOffsetMin * 60_000).getUTCMinutes();
    await this.d.guard?.(ctx, 'order.create', { outletId, channel: o.channel, minute });
    const lines = [];
    for (const [i, it] of o.items.entries()) {
      const m = await this.d.catalog.resolve(ctx, outletId, it.itemId, minute);
      if (!m.available) throw conflict(`${m.name} is not available right now`, { itemId: m.id });
      lines.push({
        id: `L${i + 1}`,
        itemId: m.id,
        name: m.name,
        qty: it.qty,
        unitPrice: m.price,
        rateBps: m.rateBps,
        hsn: m.hsn,
        station: m.station,
        notes: sanitizeText(it.notes ?? '', 120),
        state: 'active',
        sent: false,
      });
    }
    let session = null;
    let tableCode = null;
    await this.d.stockGuard?.(ctx, outletId, lines);
    if (o.tableSessionId) {
      session = await this.repo.require(ctx, 'table_session', o.tableSessionId);
      if (session.outletId !== outletId || session.data.status !== 'open') throw conflict('Table session is not open');
      tableCode = (await this.repo.require(ctx, 'table', session.data.tableId)).data.code;
    }
    if (o.channel === 'dine' && !session && ctx.actor.kind !== 'customer')
      throw validation('Dine-in orders need a table session');
    const date = businessDate(now, outlet.data.utcOffsetMin);
    const seq = await this.repo.nextSeq(ctx, `order:${outletId}:${date}`);
    const number = `${outlet.data.code}-${date.slice(2).replace(/-/g, '')}-${String(seq).padStart(4, '0')}`;
    if (o.channel === 'deliver' && (!o.dest || !this.d.deliveryQuote))
      throw validation('Delivery orders need a destination');
    const quote = o.channel === 'deliver' ? await this.d.deliveryQuote(ctx, outletId, o.dest) : null;
    const charges = [
      ...(ctx.actor.kind === 'customer' ? [] : (o.charges ?? [])),
      ...(quote ? [{ name: 'Delivery fee', amount: quote.fee, rateBps: 1800, hsn: '9965' }] : []),
    ];
    let data = {
      number,
      channel: o.channel,
      status: o.prepaid ? 'pending_payment' : 'open',
      tableSessionId: o.tableSessionId ?? null,
      tableId: session?.data.tableId ?? null,
      tableCode,
      customerId,
      clientId: o.clientId ?? null,
      businessDate: date,
      supplyState: o.dest?.stateCode ?? o.supplyState ?? null,
      lines,
      discounts: [],
      charges,
      dest: o.dest
        ? {
            latE6: o.dest.latE6,
            lngE6: o.dest.lngE6,
            stateCode: o.dest.stateCode ?? null,
            addressEnc: (await this.d.encrypt?.(o.dest.line)) ?? null,
          }
        : null,
      etaMin: quote?.etaMin ?? null,
      distKm10: quote?.km10 ?? null,
      paid: 0,
      refunded: 0,
      createdBy: ctx.actor.id,
      expectedTotal: o.expectedTotal ?? null,
    };
    data = this.#price(data, outlet);
    if (o.expectedTotal !== undefined && o.expectedTotal !== data.totals.payable)
      data.priceDrift = { expected: o.expectedTotal, actual: data.totals.payable };
    const tx = this.repo.tx(ctx);
    const order = tx.insert('order', data, {
      id: newId('ORD'),
      outletId,
      unique: o.clientId ? [['order-client', `${outletId}:${o.clientId}`]] : [],
      audit: 'order.create',
    });
    if (session) tx.update(session, (d) => ({ ...d, orderIds: [...d.orderIds, order.id] }));
    let result = order;
    if (!o.prepaid && !o.hold) result = await this.#place(tx, ctx, order);
    else if (o.hold) result = tx.update(order, { status: 'held' });
    await tx.commit();
    return result;
  }

  /** Reprice from the catalog-resolved lines; totals are always derived, never accepted from clients. */
  #price(data, outlet) {
    const priced = priceOrder(data, outlet.data.tax, { supplyState: data.supplyState });
    return {
      ...data,
      discounts: priced.discounts,
      totals: priced.totals,
      taxLines: priced.lines,
      bills: null,
      splitMode: null,
      shares: null,
    };
  }

  async #place(tx, ctx, order) {
    const unsent = order.data.lines.filter((l) => l.state === 'active' && !l.sent);
    const { lineKot } = await this.d.kitchen.stage(tx, ctx, order, unsent);
    const next = tx.update(
      order,
      (d) => ({
        ...d,
        status: d.status === 'placed' || d.status === 'preparing' ? d.status : 'placed',
        placedAt: d.placedAt ?? new Date(ctx.now()).toISOString(),
        lines: d.lines.map((l) => (lineKot.has(l.id) ? { ...l, sent: true, kotId: lineKot.get(l.id) } : l)),
      }),
      { audit: 'order.place' },
    );
    if (order.data.status === 'open' || order.data.status === 'pending_payment' || order.data.status === 'held')
      tx.event(
        EVENTS.ORDER_CREATED,
        {
          orderId: order.id,
          channel: order.data.channel,
          total: order.data.totals.payable,
          customerId: order.data.customerId,
        },
        order.outletId,
      );
    return next;
  }

  async #editable(ctx, orderId) {
    const order = await this.repo.require(ctx, 'order', orderId);
    requirePerm(ctx, 'orders.update', order.outletId ?? undefined);
    if (!EDITABLE.has(order.data.status)) throw conflict(`Order is ${order.data.status} and cannot be edited`);
    if (order.data.paid > 0) throw conflict('Order has payments; cancel or refund before editing');
    const outlet = await this.repo.require(ctx, 'outlet', /** @type {string} */ (order.outletId));
    return { order, outlet };
  }

  /** Send the open order (or any unsent lines) to the kitchen. */
  async place(ctx, orderId) {
    const { order } = await this.#editable(ctx, orderId);
    if (!['open', 'held', 'placed', 'preparing'].includes(order.data.status))
      throw conflict('Order cannot be placed from this state');
    const tx = this.repo.tx(ctx);
    const next = await this.#place(tx, ctx, order);
    await tx.commit();
    return next;
  }

  async addItems(ctx, orderId, input) {
    const items = parse(lineSchema, input);
    const { order, outlet } = await this.#editable(ctx, orderId);
    const now = ctx.now() + outlet.data.utcOffsetMin * 60_000;
    const minute = new Date(now).getUTCHours() * 60 + new Date(now).getUTCMinutes();
    const start = order.data.lines.length;
    const add = [];
    for (const [i, it] of items.entries()) {
      const m = await this.d.catalog.resolve(ctx, /** @type {string} */ (order.outletId), it.itemId, minute);
      if (!m.available) throw conflict(`${m.name} is not available right now`, { itemId: m.id });
      add.push({
        id: `L${start + i + 1}`,
        itemId: m.id,
        name: m.name,
        qty: it.qty,
        unitPrice: m.price,
        rateBps: m.rateBps,
        hsn: m.hsn,
        station: m.station,
        notes: sanitizeText(it.notes ?? '', 120),
        state: 'active',
        sent: false,
      });
    }
    const tx = this.repo.tx(ctx);
    const next = tx.update(order, (d) => this.#price({ ...d, lines: [...d.lines, ...add] }, outlet), {
      audit: 'order.items.add',
    });
    const result = ['placed', 'preparing'].includes(order.data.status) ? await this.#place(tx, ctx, next) : next;
    await tx.commit();
    return result;
  }

  async hold(ctx, orderId) {
    const { order } = await this.#editable(ctx, orderId);
    assertMove(order.data.status, 'held');
    const tx = this.repo.tx(ctx);
    const next = tx.update(
      order,
      { status: 'held', heldAt: new Date(ctx.now()).toISOString() },
      { audit: 'order.hold' },
    );
    await tx.commit();
    return next;
  }

  async resume(ctx, orderId) {
    const { order } = await this.#editable(ctx, orderId);
    assertMove(order.data.status, 'open');
    const tx = this.repo.tx(ctx);
    const next = tx.update(order, { status: 'open' }, { audit: 'order.resume' });
    await tx.commit();
    return next;
  }

  /** Online payment confirmed: prepaid orders enter the kitchen. */
  async markPaidAndPlace(ctx, orderId) {
    const order = await this.repo.require(ctx, 'order', orderId);
    if (order.data.status !== 'pending_payment') return order;
    const tx = this.repo.tx(ctx);
    const next = await this.#place(tx, ctx, order);
    await tx.commit();
    return next;
  }

  /** Generic forward move (accept, serve, dispatch, complete). Completion requires the bill to be settled. */
  async transition(ctx, orderId, to) {
    const order = await this.repo.require(ctx, 'order', orderId);
    requirePerm(ctx, 'orders.update', order.outletId ?? undefined);
    assertMove(order.data.status, to);
    if (to === 'cancelled') return this.cancel(ctx, orderId, 'Cancelled');
    if (
      to === 'completed' &&
      order.data.paid - order.data.refunded < order.data.totals.payable &&
      !order.data.codPending
    )
      throw conflict('Order is not fully paid', { due: order.data.totals.payable - order.data.paid });
    const tx = this.repo.tx(ctx);
    const stamp = new Date(ctx.now()).toISOString();
    const next = tx.update(order, { status: to, [`${to}At`]: stamp }, { audit: `order.${to}` });
    if (to === 'preparing')
      tx.event(EVENTS.ORDER_ACCEPTED, { orderId: order.id, channel: order.data.channel }, order.outletId);
    if (to === 'completed') tx.event(EVENTS.ORDER_COMPLETED, this.#completedPayload(order), order.outletId);
    await tx.commit();
    return next;
  }

  #completedPayload(order) {
    return {
      orderId: order.id,
      channel: order.data.channel,
      customerId: order.data.customerId,
      total: order.data.totals.payable,
      businessDate: order.data.businessDate,
      lines: order.data.lines
        .filter((l) => l.state === 'active' || l.state === 'comp')
        .map((l) => ({ itemId: l.itemId, qty: l.qty })),
    };
  }

  /** Cancel an order. Anything already being prepared is reported as wasted so inventory stays honest. */
  async cancel(ctx, orderId, reason) {
    const order = await this.repo.require(ctx, 'order', orderId);
    requirePerm(ctx, 'orders.update', order.outletId ?? undefined);
    if (TERMINAL.has(order.data.status)) throw conflict('Order is already closed');
    if (!reason || reason.length < 3) throw validation('A reason is required');
    const started = ['preparing', 'ready', 'served', 'out_for_delivery'].includes(order.data.status);
    if (started && !this.d.approvals.selfApprove(ctx, 'void', order.outletId ?? undefined))
      throw forbidden('Cancelling an order in preparation needs void approval');
    const tx = this.repo.tx(ctx);
    const next = tx.update(
      order,
      { status: 'cancelled', cancelReason: sanitizeText(reason, 120), cancelledAt: new Date(ctx.now()).toISOString() },
      { audit: 'order.cancel' },
    );
    for (const k of await this.repo.listAll(ctx, 'kot', {
      outletId: /** @type {string} */ (order.outletId),
      where: { orderId },
    })) {
      if (k.data.status !== 'cancelled')
        tx.update(
          k,
          (d) => ({
            ...d,
            status: 'cancelled',
            cancelReason: reason,
            items: d.items.map((i) => ({ ...i, state: 'void' })),
          }),
          { audit: 'kot.cancel' },
        );
    }
    tx.event(EVENTS.ORDER_CANCELLED, { ...this.#completedPayload(order), started, reason }, order.outletId);
    await tx.commit();
    return next;
  }

  // ---- discounts, complimentary items, voids (all audited; approval where policy or role requires) ----

  async applyDiscount(ctx, orderId, input) {
    const d = parse(discountSchema, input);
    const { order, outlet } = await this.#editable(ctx, orderId);
    requirePerm(ctx, 'discount.apply', order.outletId ?? undefined);
    const eligible = order.data.lines.filter((l) => l.state === 'active').reduce((a, l) => a + l.unitPrice * l.qty, 0);
    if (d.kind === 'pct' && d.value > 10000) throw validation('Percentage cannot exceed 100%');
    if (d.kind === 'amount' && d.value > eligible) throw validation('Discount exceeds the order value');
    const policy = await this.d.org.policy(ctx, /** @type {string} */ (order.outletId));
    // The approval threshold applies to the cumulative manual discount so small discounts cannot be stacked past it.
    const amountOf = (x) => (x.kind === 'pct' ? percentOf(eligible, x.value) : x.value);
    const cumulative = order.data.discounts.filter((x) => !x.source).reduce((a, x) => a + amountOf(x), 0) + amountOf(d);
    if (cumulative > eligible) throw validation('Discounts exceed the order value');
    const bps = eligible ? Math.floor((cumulative * 10000) / eligible) : 0;
    await this.d.guard?.(ctx, 'discount.apply', { outletId: order.outletId, bps });
    if (
      this.d.approvals.selfApprove(ctx, 'discount', order.outletId ?? undefined) ||
      bps <= policy.discountPctNoApprovalBps
    ) {
      const tx = this.repo.tx(ctx);
      await this.#applyDiscountTx(ctx, orderId, d, tx, ctx.actor.id, { order, outlet });
      await tx.commit();
      return { applied: true };
    }
    const a = await this.d.approvals.request(ctx, /** @type {string} */ (order.outletId), {
      type: 'discount',
      orderId,
      amount: d.kind === 'pct' ? percentOf(eligible, d.value) : d.value,
      reason: d.reason,
      payload: d,
    });
    return { applied: false, approvalId: a.id };
  }

  async #applyDiscountTx(ctx, orderId, d, tx, by, loaded) {
    const { order, outlet } = loaded ?? (await this.#editable(ctx, orderId));
    tx.update(
      order,
      (data) =>
        this.#price(
          {
            ...data,
            discounts: [...data.discounts, { id: newId('DSC', 6), kind: d.kind, value: d.value, reason: d.reason, by }],
          },
          outlet,
        ),
      { audit: 'order.discount' },
    );
  }

  /** System-applied promotion (coupon, loyalty redemption): a fixed amount discount that never needs approval. */
  async applyPromotion(ctx, orderId, { amount, source, ref, label, stage = undefined }) {
    const { order, outlet } = await this.#editable(ctx, orderId);
    requirePerm(ctx, 'orders.update', order.outletId ?? undefined);
    if (!Number.isInteger(amount) || amount <= 0) throw validation('Promotion amount must be positive');
    const tx = this.repo.tx(ctx);
    tx.update(
      order,
      (d) =>
        this.#price(
          {
            ...d,
            discounts: [
              ...d.discounts,
              {
                id: newId('DSC', 6),
                kind: 'amount',
                value: amount,
                reason: sanitizeText(label, 80),
                source,
                ref,
                by: ctx.actor.id,
              },
            ],
          },
          outlet,
        ),
      { audit: `order.promo.${source}` },
    );
    stage?.(tx); // e.g. a guarded ledger debit that must commit or roll back together with the discount
    await tx.commit();
  }

  async removePromotion(ctx, orderId, ref) {
    const { order, outlet } = await this.#editable(ctx, orderId);
    const tx = this.repo.tx(ctx);
    tx.update(order, (d) => this.#price({ ...d, discounts: d.discounts.filter((x) => x.ref !== ref) }, outlet), {
      audit: 'order.promo.remove',
    });
    await tx.commit();
  }

  async comp(ctx, orderId, lineId, reason) {
    const { order } = await this.#editable(ctx, orderId);
    requirePerm(ctx, 'discount.apply', order.outletId ?? undefined);
    this.#line(order, lineId);
    if (this.d.approvals.selfApprove(ctx, 'comp', order.outletId ?? undefined)) {
      const tx = this.repo.tx(ctx);
      await this.#compTx(ctx, orderId, lineId, reason, tx);
      await tx.commit();
      return { applied: true };
    }
    const a = await this.d.approvals.request(ctx, /** @type {string} */ (order.outletId), {
      type: 'comp',
      orderId,
      reason,
      payload: { lineId },
    });
    return { applied: false, approvalId: a.id };
  }

  async #compTx(ctx, orderId, lineId, reason, tx) {
    const { order, outlet } = await this.#editable(ctx, orderId);
    this.#line(order, lineId);
    tx.update(
      order,
      (d) =>
        this.#price(
          { ...d, lines: d.lines.map((l) => (l.id === lineId ? { ...l, state: 'comp', compReason: reason } : l)) },
          outlet,
        ),
      { audit: 'order.comp' },
    );
  }

  async voidLine(ctx, orderId, lineId, reason) {
    const { order } = await this.#editable(ctx, orderId);
    const line = this.#line(order, lineId);
    requirePerm(ctx, 'void.request', order.outletId ?? undefined);
    const policy = await this.d.org.policy(ctx, /** @type {string} */ (order.outletId));
    if (
      !line.sent ||
      !policy.requireApprovalForVoidAfterKot ||
      this.d.approvals.selfApprove(ctx, 'void', order.outletId ?? undefined)
    ) {
      const tx = this.repo.tx(ctx);
      await this.#voidTx(ctx, orderId, lineId, reason, tx);
      await tx.commit();
      return { applied: true };
    }
    const a = await this.d.approvals.request(ctx, /** @type {string} */ (order.outletId), {
      type: 'void',
      orderId,
      reason,
      amount: line.unitPrice * line.qty,
      payload: { lineId },
    });
    return { applied: false, approvalId: a.id };
  }

  async #voidTx(ctx, orderId, lineId, reason, tx) {
    const { order, outlet } = await this.#editable(ctx, orderId);
    const line = this.#line(order, lineId);
    if (order.data.lines.filter((l) => l.state !== 'void').length <= 1)
      throw conflict('Cancel the order instead of voiding its last item');
    tx.update(
      order,
      (d) =>
        this.#price(
          {
            ...d,
            lines: d.lines.map((l) =>
              l.id === lineId ? { ...l, state: 'void', voidReason: sanitizeText(reason, 120) } : l,
            ),
          },
          outlet,
        ),
      { audit: 'order.void' },
    );
    if (line.kotId) {
      const kot = await this.repo.get(ctx, 'kot', line.kotId);
      if (kot) this.d.kitchen.voidLines(tx, kot, [lineId]);
    }
  }

  #line(order, lineId) {
    const l = order.data.lines.find((x) => x.id === lineId && x.state === 'active');
    if (!l) throw validation('Line not found or already changed', { lineId });
    return l;
  }

  /** Orders for the actor's outlets by status. */
  async get(ctx, orderId) {
    const order = await this.repo.require(ctx, 'order', orderId);
    requirePerm(ctx, 'orders.read', order.outletId ?? undefined);
    if (ctx.actor.kind === 'customer' && order.data.customerId !== ctx.actor.id) throw forbidden('Not your order');
    return order;
  }

  /** Orders for the actor's outlets by status. */
  list(ctx, outletId, where = /** @type {any} */ ({}), page = /** @type {any} */ ({})) {
    if (outletId && !inScope(ctx, outletId)) throw forbidden('Outlet not in scope');
    requirePerm(ctx, 'orders.read', outletId);
    return this.repo.list(ctx, 'order', { outletId, where, ...page });
  }

  /** Valid next statuses for UI buttons. */
  static next(status) {
    return ORDER_NEXT[status] ?? [];
  }
}
