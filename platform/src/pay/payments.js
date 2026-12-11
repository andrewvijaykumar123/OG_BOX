import { conflict, forbidden, notFound, validation } from '../kernel/errors.js';
import { parse, s } from '../kernel/validate.js';
import { idempotent } from '../kernel/idempotency.js';
import { newId } from '../kernel/util.js';
import { EVENTS, systemCtx } from '../kernel/events.js';
import { requirePerm } from '../iam/rbac.js';
import { businessDate } from '../tax/gst.js';
import { Billing } from '../ops/billing.js';
import { buildReceipt } from '../ops/print.js';

const MANUAL = ['cash', 'card', 'upi_qr', 'counter'];
const paySchema = s.obj({
  billId: s.opt(s.str({ max: 40 })),
  method: s.enum([...MANUAL, 'cod']),
  amount: s.int({ min: 1, max: 100_000_000 }),
  tendered: s.opt(s.int({ min: 1, max: 100_000_000 })),
  reference: s.opt(s.str({ max: 60 })),
  buyer: s.opt(s.obj({ name: s.opt(s.str({ max: 80 })), gstin: s.opt(s.str({ re: /^[0-9A-Z]{15}$/ })) })),
});
const STALE_MS = 10 * 60_000;

/**
 * Payments: manual tenders (cash, card terminal, UPI QR, pay-at-counter), COD, online providers with signed
 * webhooks, refunds with approval, failed-payment recovery and provider reconciliation.
 */
export class Payments {
  /**
   * @param {import('../kernel/repo.js').Repo} repo
   * @param {{ orders: import('../ops/orders.js').Orders, invoices: import('./invoices.js').Invoices, shifts: import('../ops/shifts.js').Shifts, approvals: import('../ops/approvals.js').Approvals, printing?: import('../ops/print.js').Printing | null,
   *   guard?: (ctx: any, action: string, data: any) => Promise<void>, provider: (tenantId: string, name: string) => Promise<any>, db: import('../kernel/db.js').Db, now?: () => number, bus?: import('../kernel/events.js').EventBus }} deps
   */
  constructor(repo, deps) {
    this.repo = repo;
    this.d = deps;
    /** @type {Map<string, { onSucceeded: (ctx: any, payment: any, tx: any) => Promise<void> }>} */
    this.purposes = new Map();
    deps.approvals.register('refund', async (ctx, a, tx) => {
      await this.#approveRefundTx(ctx, a.data.payload.paymentId, a.data.payload.amount, a.data.reason, tx, a.id);
    });
    deps.bus?.on(EVENTS.PAYMENT_SUCCEEDED, async (e, ctx) => {
      if (e.payload.orderId) await this.d.orders.markPaidAndPlace(ctx, e.payload.orderId);
    });
    deps.bus?.on('refund.approved', async (e, ctx) => {
      await this.processRefund(ctx, e.payload.refundId);
    });
  }

  /** Take a payment at the counter/table. Idempotent per `idempotencyKey`. */
  async pay(ctx, orderId, input, idempotencyKey) {
    const body = parse(paySchema, input);
    return idempotent(this.d.db, ctx, 'payment.pay', idempotencyKey, { orderId, ...body }, async () => {
      const order = await this.repo.require(ctx, 'order', orderId);
      const outletId = /** @type {string} */ (order.outletId);
      requirePerm(ctx, 'payments.take', outletId);
      await this.d.guard?.(ctx, 'payment.take', { outletId, method: body.method });
      if (['cancelled', 'pending_payment'].includes(order.data.status)) throw conflict(`Order is ${order.data.status}`);
      if (!order.data.taxLines) throw conflict('Order has no priced lines');
      const bill = body.billId ? order.data.bills?.find((b) => b.id === body.billId) : null;
      if (body.billId && !bill) throw validation('Unknown bill');
      if (bill?.status === 'paid') throw conflict('Bill is already paid');
      const due = Billing.due(order, body.billId);
      if (due <= 0) throw conflict('Nothing is due');
      if (body.method === 'cod') return this.#cod(ctx, order, body, due);
      const applied = Math.min(body.amount, due);
      if (body.method === 'cash' && body.tendered !== undefined && body.tendered < applied)
        throw validation('Tendered cash is less than the amount');
      if (body.method !== 'cash' && body.amount > due) throw validation('Amount exceeds the amount due', { due });
      const shift =
        body.method === 'cash'
          ? await this.d.shifts.requireOpen(ctx, outletId)
          : ((
              await this.repo.list(ctx, 'shift', {
                outletId,
                where: { status: 'open', cashierId: ctx.actor.id },
                limit: 1,
              })
            ).items[0] ?? null);
      const tx = this.repo.tx(ctx);
      const payment = tx.insert(
        'payment',
        {
          orderId,
          billId: body.billId ?? null,
          method: body.method,
          provider: null,
          providerRef: body.reference ?? null,
          amount: applied,
          tendered: body.tendered ?? applied,
          change: body.method === 'cash' ? Math.max(0, (body.tendered ?? applied) - applied) : 0,
          status: 'succeeded',
          shiftId: shift?.id ?? null,
          businessDate: businessDate(ctx.now()),
          refunded: 0,
          attempt: 1,
          createdBy: ctx.actor.id,
          capturedAt: new Date(ctx.now()).toISOString(),
        },
        { id: newId('PAY'), outletId, audit: 'payment.take' },
      );
      if (body.method === 'cash' && shift)
        tx.ledger('cash', {
          outletId,
          subject: shift.id,
          amount: applied,
          ref: payment.id,
          data: { type: 'sale', orderId },
        });
      const res = await this.#applyToOrder(tx, ctx, order, payment, body.buyer);
      await tx.commit();
      return {
        paymentId: payment.id,
        applied,
        change: payment.data.change,
        fullyPaid: res.fullyPaid,
        invoiceIds: res.invoiceIds,
      };
    });
  }

  /** Cash on delivery: the payment waits as `cod_pending` until the rider collects it. */
  async #cod(ctx, order, body, due) {
    if (order.data.channel !== 'deliver') throw validation('COD is only for delivery orders');
    if (body.amount !== due) throw validation('COD must cover the full amount due', { due });
    const tx = this.repo.tx(ctx);
    const payment = tx.insert(
      'payment',
      {
        orderId: order.id,
        billId: null,
        method: 'cod',
        provider: null,
        providerRef: null,
        amount: due,
        status: 'cod_pending',
        businessDate: businessDate(ctx.now()),
        refunded: 0,
        attempt: 1,
        createdBy: ctx.actor.id,
      },
      { id: newId('PAY'), outletId: order.outletId, audit: 'payment.cod.create' },
    );
    tx.update(order, { codPending: true });
    await tx.commit();
    return { paymentId: payment.id, applied: 0, change: 0, fullyPaid: false, invoiceIds: [] };
  }

  /** Rider (or manager) collects COD; the money enters the rider's settlement ledger, not the cash drawer. */
  async collectCod(ctx, paymentId, riderId) {
    const p = await this.repo.require(ctx, 'payment', paymentId);
    requirePerm(ctx, 'delivery.rider', p.outletId ?? undefined);
    if (p.data.status !== 'cod_pending') throw conflict('COD is not pending');
    const order = await this.repo.require(ctx, 'order', p.data.orderId);
    const tx = this.repo.tx(ctx);
    const payment = tx.update(
      p,
      { status: 'succeeded', capturedAt: new Date(ctx.now()).toISOString(), collectedBy: riderId },
      { audit: 'payment.cod.collect' },
    );
    tx.ledger('cod', {
      outletId: p.outletId,
      subject: riderId,
      amount: p.data.amount,
      ref: p.id,
      data: { orderId: order.id },
    });
    const res = await this.#applyToOrder(tx, ctx, order, payment, undefined, { codCollected: true });
    await tx.commit();
    return res;
  }

  /**
   * Record a succeeded payment on the order (and bill) and issue GST invoices when a bill becomes fully paid.
   * Stages everything into `tx`.
   */
  async #applyToOrder(tx, ctx, order, payment, buyer, extra = /** @type {any} */ ({})) {
    const outlet = await this.repo.require(ctx, 'outlet', /** @type {string} */ (order.outletId));
    const amount = payment.data.amount;
    const invoiceIds = [];
    let bills = order.data.bills;
    if (payment.data.billId && bills)
      bills = bills.map((b) =>
        b.id === payment.data.billId
          ? { ...b, paid: b.paid + amount, status: b.paid + amount >= b.totals.payable ? 'paid' : 'due' }
          : b,
      );
    const paid = order.data.paid + amount;
    const fullyPaid = paid >= order.data.totals.payable;
    const before = order.data.bills ?? [];
    tx.update(
      order,
      {
        paid,
        bills: bills ?? order.data.bills,
        codPending: extra.codCollected ? false : order.data.codPending,
        fullyPaidAt: fullyPaid ? new Date(ctx.now()).toISOString() : null,
      },
      { audit: 'order.payment' },
    );
    // One invoice per fully paid bill, or a single invoice for an unsplit order.
    if (bills && bills.length && order.data.splitMode !== 'equal') {
      for (const b of bills) {
        const prev = before.find((x) => x.id === b.id);
        if (b.status === 'paid' && prev?.status !== 'paid')
          invoiceIds.push((await this.d.invoices.stage(tx, ctx, order, outlet, b, buyer)).id);
      }
    } else if (fullyPaid) invoiceIds.push((await this.d.invoices.stage(tx, ctx, order, outlet, null, buyer)).id);
    tx.event(
      EVENTS.PAYMENT_SUCCEEDED,
      {
        orderId: order.id,
        paymentId: payment.id,
        amount,
        method: payment.data.method,
        customerId: order.data.customerId,
        fullyPaid,
      },
      order.outletId,
    );
    return { fullyPaid, invoiceIds };
  }

  /** Queue the 58/80 mm receipt for an invoice. */
  async printReceipt(ctx, invoiceId, width = 80) {
    const inv = await this.repo.require(ctx, 'invoice', invoiceId);
    requirePerm(ctx, 'print.use', inv.outletId ?? undefined);
    if (!this.d.printing) throw conflict('Printing is not configured');
    const order = await this.repo.require(ctx, 'order', inv.data.orderId);
    const outlet = await this.repo.require(ctx, 'outlet', /** @type {string} */ (inv.outletId));
    const tx = this.repo.tx(ctx);
    this.d.printing.stage(tx, /** @type {string} */ (inv.outletId), {
      printer: 'receipt',
      kind: 'receipt',
      width,
      bytes: buildReceipt(outlet.data, order.data, inv.data, width),
      ref: inv.id,
    });
    await tx.commit();
  }

  // ---- online payments -------------------------------------------------------------------------

  /** Start an online payment attempt (UPI, card or netbanking through the tenant's provider). */
  async initiateOnline(ctx, orderId, { provider, returnUrl, callbackUrl, billId }) {
    const order = await this.repo.require(ctx, 'order', orderId);
    requirePerm(ctx, 'orders.create', order.outletId ?? undefined);
    Payments.assertOwner(ctx, order);
    if (['cancelled', 'completed'].includes(order.data.status)) throw conflict('Order is closed');
    const due = Billing.due(order, billId);
    if (due <= 0) throw conflict('Nothing is due');
    const attempts = await this.repo.listAll(ctx, 'payment', {
      outletId: /** @type {string} */ (order.outletId),
      where: { orderId },
    });
    if (attempts.some((p) => p.data.status === 'succeeded' && !billId && p.data.amount >= due))
      throw conflict('Order is already paid');
    const adapter = await this.d.provider(ctx.tenantId, provider);
    const tx = this.repo.tx(ctx);
    const payment = tx.insert(
      'payment',
      {
        orderId,
        billId: billId ?? null,
        method: 'online',
        provider,
        providerRef: null,
        amount: due,
        status: 'initiating',
        businessDate: businessDate(ctx.now()),
        refunded: 0,
        attempt: attempts.length + 1,
        createdBy: ctx.actor.id,
      },
      { id: newId('PAY'), outletId: order.outletId, audit: 'payment.online.create' },
    );
    await tx.commit();
    const charge = await adapter.createCharge({
      payment: { id: payment.id, amount: due, currency: 'INR' },
      tenantId: ctx.tenantId,
      returnUrl,
      callbackUrl,
    });
    const tx2 = this.repo.tx(ctx);
    tx2.update(payment, { status: 'pending', providerRef: charge.providerRef });
    await tx2.commit();
    return { paymentId: payment.id, checkout: charge.checkout };
  }

  /**
   * Provider webhook. Signature is verified before anything is read; each provider event id is processed once.
   * @param {{ tenantId: string, provider: string, rawBody: string, headers: Record<string, string> }} req
   */
  async handleWebhook({ tenantId, provider, rawBody, headers }) {
    const ctx = systemCtx(tenantId, this.d.now);
    const adapter = await this.d.provider(tenantId, provider);
    const ev = await adapter.verifyWebhook({ rawBody, headers, now: ctx.now() });
    if (ev.type === 'ignored') return { status: 'ignored' };
    if (!ev.eventId) throw validation('Webhook has no event id');
    const log = this.repo.tx(ctx);
    log.insert(
      'webhook_event',
      { provider, eventId: ev.eventId, type: ev.type, providerRef: ev.providerRef, status: 'received' },
      { id: newId('WHK'), unique: [['webhook-event', `${provider}:${ev.eventId}`]] },
    );
    try {
      await log.commit();
    } catch (e) {
      if (e.code === 'conflict') return { status: 'duplicate' };
      throw e;
    }
    return { status: await this.#applyEvent(ctx, provider, ev) };
  }

  async #applyEvent(ctx, provider, ev) {
    if (ev.type.startsWith('refund')) return this.#applyRefundEvent(ctx, ev);
    const found = await this.repo.listAll(ctx, 'payment', { where: { providerRef: ev.providerRef, provider } });
    const payment = found[0];
    if (!payment) return 'unmatched';
    if (payment.data.status === 'succeeded') return 'already_applied';
    if (ev.type === 'payment.succeeded') {
      if (ev.amount !== payment.data.amount) {
        const tx = this.repo.tx(ctx);
        tx.update(
          payment,
          { status: 'amount_mismatch', reportedAmount: ev.amount },
          { audit: 'payment.amount_mismatch' },
        );
        await tx.commit();
        return 'amount_mismatch';
      }
      const tx = this.repo.tx(ctx);
      if (payment.data.purpose) {
        const dep = tx.update(
          payment,
          {
            status: 'succeeded',
            capturedAt: new Date(ctx.now()).toISOString(),
            paymentRef: ev.paymentRef ?? payment.data.paymentRef ?? null,
          },
          { audit: 'payment.deposit.succeeded' },
        );
        await this.purposes.get(payment.data.purpose)?.onSucceeded(ctx, dep, tx);
        tx.event(
          EVENTS.PAYMENT_SUCCEEDED,
          {
            paymentId: payment.id,
            amount: payment.data.amount,
            method: 'online',
            purpose: payment.data.purpose,
            refId: payment.data.refId,
          },
          payment.outletId,
        );
        await tx.commit();
        return 'applied';
      }
      const order = await this.repo.require(ctx, 'order', payment.data.orderId);
      const next = tx.update(
        payment,
        {
          status: 'succeeded',
          capturedAt: new Date(ctx.now()).toISOString(),
          paymentRef: ev.paymentRef ?? payment.data.paymentRef ?? null,
        },
        { audit: 'payment.online.succeeded' },
      );
      await this.#applyToOrder(tx, ctx, order, next);
      await tx.commit();
      return 'applied';
    }
    const tx = this.repo.tx(ctx);
    tx.update(
      payment,
      { status: 'failed', failedAt: new Date(ctx.now()).toISOString() },
      { audit: 'payment.online.failed' },
    );
    tx.event(
      EVENTS.PAYMENT_FAILED,
      { orderId: payment.data.orderId, paymentId: payment.id, customerId: null },
      payment.outletId,
    );
    await tx.commit();
    return 'failed';
  }

  // ---- deposits (reservations, events): payments that are not tied to an order ---------------------------

  registerPurpose(name, handler) {
    this.purposes.set(name, handler);
  }

  /** Online deposit through the tenant's provider; the purpose handler runs when the webhook confirms it. */
  async initiateDeposit(ctx, outletId, { purpose, refId, amount, provider, returnUrl, callbackUrl }) {
    requirePerm(ctx, 'orders.create', outletId);
    if (!this.purposes.has(purpose)) throw validation('Unknown payment purpose');
    if (!Number.isInteger(amount) || amount <= 0) throw validation('Invalid deposit amount');
    const adapter = await this.d.provider(ctx.tenantId, provider);
    const tx = this.repo.tx(ctx);
    const payment = tx.insert(
      'payment',
      {
        orderId: null,
        purpose,
        refId,
        method: 'online',
        provider,
        providerRef: null,
        amount,
        status: 'initiating',
        businessDate: businessDate(ctx.now()),
        refunded: 0,
        attempt: 1,
        createdBy: ctx.actor.id,
      },
      { id: newId('PAY'), outletId, audit: 'payment.deposit.create' },
    );
    await tx.commit();
    const charge = await adapter.createCharge({
      payment: { id: payment.id, amount, currency: 'INR' },
      tenantId: ctx.tenantId,
      returnUrl,
      callbackUrl,
    });
    const tx2 = this.repo.tx(ctx);
    tx2.update(payment, { status: 'pending', providerRef: charge.providerRef });
    await tx2.commit();
    return { paymentId: payment.id, checkout: charge.checkout };
  }

  /** Deposit taken in person (cash, card terminal, UPI QR). */
  async takeDeposit(ctx, outletId, { purpose, refId, amount, method, reference }) {
    requirePerm(ctx, 'payments.take', outletId);
    const handler = this.purposes.get(purpose);
    if (!handler || !MANUAL.includes(method) || !Number.isInteger(amount) || amount <= 0)
      throw validation('Invalid deposit');
    const shift = method === 'cash' ? await this.d.shifts.requireOpen(ctx, outletId) : null;
    const tx = this.repo.tx(ctx);
    const payment = tx.insert(
      'payment',
      {
        orderId: null,
        purpose,
        refId,
        method,
        provider: null,
        providerRef: reference ?? null,
        amount,
        status: 'succeeded',
        shiftId: shift?.id ?? null,
        businessDate: businessDate(ctx.now()),
        refunded: 0,
        attempt: 1,
        createdBy: ctx.actor.id,
        capturedAt: new Date(ctx.now()).toISOString(),
      },
      { id: newId('PAY'), outletId, audit: 'payment.deposit.take' },
    );
    if (shift)
      tx.ledger('cash', {
        outletId,
        subject: shift.id,
        amount,
        ref: payment.id,
        data: { type: 'deposit', purpose, refId },
      });
    await handler.onSucceeded(ctx, payment, tx);
    tx.event(EVENTS.PAYMENT_SUCCEEDED, { paymentId: payment.id, amount, method, purpose, refId }, outletId);
    await tx.commit();
    return payment;
  }

  /** Refund decided by a documented policy (e.g. cancellation terms): no per-case approval, fully audited. */
  async refundByPolicy(ctx, paymentId, amount, reason) {
    const p = await this.repo.require(ctx, 'payment', paymentId);
    if (
      p.data.status !== 'succeeded' ||
      !Number.isInteger(amount) ||
      amount <= 0 ||
      amount > p.data.amount - p.data.refunded
    )
      throw validation('Refund exceeds the refundable amount');
    const tx = this.repo.tx(ctx);
    const refundId = await this.#approveRefundTx(ctx, paymentId, amount, reason, tx, null);
    await tx.commit();
    return this.processRefund(ctx, refundId);
  }

  /** Failed-payment recovery: open a fresh attempt for the same order. */
  async retry(ctx, paymentId, urls) {
    const p = await this.repo.require(ctx, 'payment', paymentId);
    if (!['failed', 'expired'].includes(p.data.status)) throw conflict('Only failed payments can be retried');
    return this.initiateOnline(ctx, p.data.orderId, {
      provider: p.data.provider,
      billId: p.data.billId ?? undefined,
      ...urls,
    });
  }

  /** Poll the provider for payments stuck in `pending` (lost webhook) and reconcile them. */
  async recoverStale(ctx, outletId) {
    requirePerm(ctx, 'payments.take', outletId);
    const out = { recovered: 0, failed: 0, pending: 0 };
    for (const p of await this.repo.listAll(ctx, 'payment', { outletId, where: { status: 'pending' } })) {
      if (ctx.now() - Date.parse(p.createdAt) < STALE_MS) continue;
      const adapter = await this.d.provider(ctx.tenantId, p.data.provider);
      const st = await adapter.fetchStatus(p.data.providerRef);
      if (st.status === 'succeeded') {
        out.recovered +=
          (await this.#applyEvent(ctx, p.data.provider, {
            type: 'payment.succeeded',
            providerRef: p.data.providerRef,
            amount: st.amount,
          })) === 'applied'
            ? 1
            : 0;
      } else if (st.status === 'failed') {
        await this.#applyEvent(ctx, p.data.provider, {
          type: 'payment.failed',
          providerRef: p.data.providerRef,
          amount: 0,
        });
        out.failed++;
      } else out.pending++;
    }
    return out;
  }

  // ---- refunds ---------------------------------------------------------------------------------

  /** Request a full or partial refund. A different user must approve unless the actor holds refund.approve. */
  async requestRefund(ctx, paymentId, { amount, reason }) {
    const p = await this.repo.require(ctx, 'payment', paymentId);
    const outletId = /** @type {string} */ (p.outletId);
    requirePerm(ctx, 'refund.request', outletId);
    if (p.data.status !== 'succeeded') throw conflict('Only succeeded payments can be refunded');
    if (!Number.isInteger(amount) || amount <= 0 || amount > p.data.amount - p.data.refunded)
      throw validation('Refund exceeds the refundable amount', { refundable: p.data.amount - p.data.refunded });
    if (!reason || reason.length < 3) throw validation('A reason is required');
    await this.d.guard?.(ctx, 'refund.request', { outletId, amount });
    if (!this.d.approvals.selfApprove(ctx, 'refund', outletId)) {
      const a = await this.d.approvals.request(ctx, outletId, {
        type: 'refund',
        orderId: p.data.orderId,
        amount,
        reason,
        payload: { paymentId, amount },
      });
      return { status: 'pending_approval', approvalId: a.id };
    }
    const tx = this.repo.tx(ctx);
    const refundId = await this.#approveRefundTx(ctx, paymentId, amount, reason, tx, null);
    await tx.commit();
    const r = await this.processRefund(ctx, refundId);
    return { status: r.data.status, refundId };
  }

  async #approveRefundTx(ctx, paymentId, amount, reason, tx, approvalId) {
    const p = await this.repo.require(ctx, 'payment', paymentId);
    if (amount > p.data.amount - p.data.refunded) throw conflict('Refund exceeds the refundable amount');
    const order = p.data.orderId ? await this.repo.require(ctx, 'order', p.data.orderId) : null;
    const refundId = newId('RFD');
    let creditNoteId = null;
    if (order) {
      tx.update(order, { refunded: order.data.refunded + amount });
      const invs = (
        await this.repo.listAll(ctx, 'invoice', {
          outletId: /** @type {string} */ (p.outletId),
          where: { orderId: order.id },
        })
      ).filter((i) => !p.data.billId || i.data.billId === p.data.billId);
      const inv = invs.find((i) => i.data.totals.payable - i.data.creditedTotal >= amount);
      if (inv) creditNoteId = (await this.d.invoices.stageCreditNote(tx, ctx, inv, amount, reason)).id;
    }
    const refRow = tx.insert(
      'refund',
      {
        paymentId,
        orderId: order?.id ?? null,
        invoiceId: creditNoteId ? undefined : null,
        creditNoteId,
        amount,
        reason,
        status: 'approved',
        method: p.data.method,
        shiftId: null,
        approvalId,
        requestedBy: ctx.actor.id,
        businessDate: businessDate(ctx.now()),
      },
      { id: refundId, outletId: p.outletId, audit: 'refund.approve' },
    );
    void refRow;
    tx.update(p, { refunded: p.data.refunded + amount }, { audit: 'payment.refund.reserve' });
    tx.event('refund.approved', { refundId, paymentId, amount }, p.outletId);
    return refundId;
  }

  /** Move money back: manual methods complete immediately; online refunds go to the provider. */
  async processRefund(ctx, refundId) {
    const r = await this.repo.require(ctx, 'refund', refundId);
    if (r.data.status !== 'approved') return r;
    const p = await this.repo.require(ctx, 'payment', r.data.paymentId);
    const outletId = /** @type {string} */ (r.outletId);
    if (p.data.method === 'online') {
      const adapter = await this.d.provider(ctx.tenantId, p.data.provider);
      try {
        const res = await adapter.refund({
          providerRef: p.data.providerRef,
          paymentRef: p.data.paymentRef ?? undefined,
          amount: r.data.amount,
          refundId: r.id,
        });
        const tx = this.repo.tx(ctx);
        const next = tx.update(
          r,
          { status: res.status === 'completed' ? 'completed' : 'pending', providerRefundRef: res.refundRef },
          { audit: 'refund.provider' },
        );
        if (res.status === 'completed')
          tx.event(EVENTS.REFUND_COMPLETED, { refundId, orderId: r.data.orderId, amount: r.data.amount }, outletId);
        await tx.commit();
        return next;
      } catch {
        return this.#failRefund(ctx, r, p);
      }
    }
    const shift = p.data.method === 'cash' ? await this.d.shifts.requireOpen(ctx, outletId) : null;
    const tx = this.repo.tx(ctx);
    const next = tx.update(r, { status: 'completed', shiftId: shift?.id ?? null }, { audit: 'refund.complete' });
    if (shift)
      tx.ledger('cash', {
        outletId,
        subject: shift.id,
        amount: -r.data.amount,
        ref: r.id,
        data: { type: 'refund', paymentId: p.id },
      });
    tx.event(EVENTS.REFUND_COMPLETED, { refundId, orderId: r.data.orderId, amount: r.data.amount }, outletId);
    await tx.commit();
    return next;
  }

  async #failRefund(ctx, r, p) {
    const order = r.data.orderId ? await this.repo.require(ctx, 'order', r.data.orderId) : null;
    const pay = await this.repo.require(ctx, 'payment', p.id);
    const cn = r.data.creditNoteId ? await this.repo.get(ctx, 'credit_note', r.data.creditNoteId) : null;
    const inv = cn?.data.invoiceId ? await this.repo.get(ctx, 'invoice', cn.data.invoiceId) : null;
    const tx = this.repo.tx(ctx);
    const next = tx.update(r, { status: 'failed' }, { audit: 'refund.failed' });
    tx.update(pay, { refunded: Math.max(0, pay.data.refunded - r.data.amount) });
    if (order) tx.update(order, { refunded: Math.max(0, order.data.refunded - r.data.amount) });
    if (cn && cn.data.status !== 'voided') {
      tx.update(cn, { status: 'voided' }, { audit: 'credit_note.void' });
      if (inv) {
        const creditedTotal = Math.max(0, inv.data.creditedTotal - r.data.amount);
        tx.update(
          inv,
          { creditedTotal, status: creditedTotal === 0 ? 'issued' : 'partially_credited' },
          { audit: 'invoice.credit.revert' },
        );
      }
    }
    await tx.commit();
    return next;
  }

  async #applyRefundEvent(ctx, ev) {
    const refunds = await this.repo.listAll(ctx, 'refund', {});
    const r = refunds.find((x) => x.data.providerRefundRef === ev.refundRef);
    if (!r) return 'unmatched';
    if (r.data.status === 'completed') return 'already_applied';
    if (ev.type === 'refund.processed') {
      const tx = this.repo.tx(ctx);
      tx.update(r, { status: 'completed' }, { audit: 'refund.complete' });
      tx.event(EVENTS.REFUND_COMPLETED, { refundId: r.id, orderId: r.data.orderId, amount: r.data.amount }, r.outletId);
      await tx.commit();
      return 'applied';
    }
    const p = await this.repo.require(ctx, 'payment', r.data.paymentId);
    await this.#failRefund(ctx, r, p);
    return 'failed';
  }

  // ---- reconciliation --------------------------------------------------------------------------

  /**
   * Match a provider settlement report against recorded payments.
   * @param {{ providerRef: string, amount: number, fee: number, settledAt: string, settlementRef: string }[]} rows
   */
  async reconcile(ctx, outletId, provider, rows) {
    requirePerm(ctx, 'settlements.manage', outletId);
    const pays = await this.repo.listAll(ctx, 'payment', { outletId, where: { provider } });
    const byRef = new Map(pays.map((p) => [p.data.providerRef, p]));
    const matched = [];
    const mismatched = [];
    const missingInSystem = [];
    const tx = this.repo.tx(ctx);
    const seen = new Set();
    for (const row of rows) {
      const p = byRef.get(row.providerRef);
      if (!p || p.data.status !== 'succeeded') missingInSystem.push(row);
      else if (p.data.amount !== row.amount) mismatched.push({ ...row, expected: p.data.amount });
      else if (!seen.has(row.providerRef)) matched.push({ row, p });
      seen.add(row.providerRef);
    }
    const missingInReport = pays
      .filter((p) => p.data.status === 'succeeded' && !p.data.settlementId && !seen.has(p.data.providerRef))
      .map((p) => ({ providerRef: p.data.providerRef, amount: p.data.amount }));
    const gross = matched.reduce((a, m) => a + m.row.amount, 0);
    const fees = matched.reduce((a, m) => a + m.row.fee, 0);
    const status = mismatched.length || missingInSystem.length ? 'discrepancy' : 'reconciled';
    const st = tx.insert(
      'settlement',
      {
        provider,
        status,
        gross,
        fees,
        net: gross - fees,
        matchedCount: matched.length,
        mismatched,
        missingInSystem,
        missingInReport,
        settlementRefs: [...new Set(rows.map((r) => r.settlementRef))],
      },
      { id: newId('STL'), outletId, audit: 'settlement.reconcile' },
    );
    for (const m of matched) tx.update(m.p, { settlementId: st.id, settledAt: m.row.settledAt, fee: m.row.fee });
    await tx.commit();
    return st;
  }

  /** Cash reconciliation across a date: expected cash from the ledger vs counted at close, per shift. */
  async cashReconciliation(ctx, outletId, date) {
    requirePerm(ctx, 'settlements.manage', outletId);
    const shifts = await this.repo.listAll(ctx, 'shift', { outletId, where: { businessDate: date, status: 'closed' } });
    const rows = shifts.map((sh) => ({
      shiftId: sh.id,
      cashierId: sh.data.cashierId,
      expected: sh.data.expectedCash,
      counted: sh.data.countedCash,
      variance: sh.data.variance,
    }));
    return {
      date,
      rows,
      totalVariance: rows.reduce((a, r) => a + r.variance, 0),
      balanced: rows.every((r) => r.variance === 0),
    };
  }

  async get(ctx, paymentId) {
    const p = await this.repo.get(ctx, 'payment', paymentId);
    if (!p) throw notFound('Payment');
    if (!ctx.actor.perms.has('*')) requirePerm(ctx, 'payments.read', p.outletId ?? undefined);
    return p;
  }

  /** Guard used by customer-facing routes: a customer only sees their own order. */
  static assertOwner(ctx, order) {
    if (ctx.actor.kind === 'customer' && order.data.customerId !== ctx.actor.id) throw forbidden('Not your order');
  }
}
