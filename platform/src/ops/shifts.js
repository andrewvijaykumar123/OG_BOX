import { conflict, forbidden, validation } from '../kernel/errors.js';
import { newId } from '../kernel/util.js';
import { can, requirePerm } from '../iam/rbac.js';
import { businessDate } from '../tax/gst.js';
import { buildZReport } from './print.js';

export const DENOMINATIONS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 2000];

/** Total in paise for `{ "500": 3, "100": 2 }` style denomination counts. */
export function denomTotal(d) {
  let sum = 0;
  for (const [k, n] of Object.entries(d ?? {})) {
    if (!DENOMINATIONS.includes(Number(k)) || !Number.isInteger(n) || n < 0 || n > 100000)
      throw validation('Invalid denomination entry', { denomination: k });
    sum += Number(k) * n * 100;
  }
  return sum;
}

/** Cashier shifts, cash drawer movements and the Z-report. Cash is tracked in the append-only `cash` ledger. */
export class Shifts {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('../org/org.js').Org} org @param {import('./print.js').Printing | null} printing */
  constructor(repo, org, printing = null) {
    this.repo = repo;
    this.org = org;
    this.printing = printing;
  }

  async open(ctx, outletId, { openingDenoms = {} } = /** @type {any} */ ({})) {
    requirePerm(ctx, 'shift.own', outletId);
    const float = denomTotal(openingDenoms);
    const tx = this.repo.tx(ctx);
    const shift = tx.insert(
      'shift',
      {
        cashierId: ctx.actor.id,
        status: 'open',
        openingDenoms,
        openingFloat: float,
        openedAt: new Date(ctx.now()).toISOString(),
        businessDate: businessDate(ctx.now()),
      },
      {
        id: newId('SHF'),
        outletId,
        unique: [['shift-open', `${outletId}:${ctx.actor.id}`]],
        audit: 'shift.open',
      },
    );
    tx.ledger('cash', { outletId, subject: shift.id, amount: float, ref: 'opening', data: { type: 'opening' } });
    try {
      await tx.commit();
    } catch (e) {
      if (e.code === 'conflict') throw conflict('You already have an open shift at this outlet');
      throw e;
    }
    return shift;
  }

  /** The caller's open shift at the outlet, or an error when policy requires one. */
  async requireOpen(ctx, outletId) {
    const list = await this.repo.list(ctx, 'shift', {
      outletId,
      where: { status: 'open', cashierId: ctx.actor.id },
      limit: 1,
    });
    if (list.items[0]) return list.items[0];
    const policy = await this.org.policy(ctx, outletId);
    if (policy.requireOpenShiftForCash) throw conflict('Open a shift before taking cash');
    return null;
  }

  /** Paid-out, drop and pay-in movements. Positive amounts; the type decides the sign. */
  async cashMove(ctx, shiftId, { type, amount, reason }) {
    const shift = await this.repo.require(ctx, 'shift', shiftId);
    requirePerm(ctx, 'shift.own', shift.outletId ?? undefined);
    if (shift.data.status !== 'open') throw conflict('Shift is closed');
    if (shift.data.cashierId !== ctx.actor.id && !can(ctx, 'shift.manage')) throw forbidden('Not your shift');
    if (!['payout', 'drop', 'pay_in'].includes(type) || !Number.isInteger(amount) || amount <= 0 || !reason)
      throw validation('Invalid cash movement');
    const tx = this.repo.tx(ctx);
    tx.ledger('cash', {
      outletId: shift.outletId,
      subject: shiftId,
      amount: type === 'pay_in' ? amount : -amount,
      ref: type,
      data: { type, reason, by: ctx.actor.id },
    });
    tx.audit(`cash.${type}`, shift, null, { amount, reason });
    await tx.commit();
  }

  async expectedCash(ctx, shift) {
    return (await this.repo.ledgerBalance(ctx, 'cash', shift.id, { outletId: /** @type {string} */ (shift.outletId) }))
      .amount;
  }

  async close(ctx, shiftId, { countedDenoms }) {
    const shift = await this.repo.require(ctx, 'shift', shiftId);
    const outletId = /** @type {string} */ (shift.outletId);
    requirePerm(ctx, 'shift.own', outletId);
    if (shift.data.status !== 'open') throw conflict('Shift is already closed');
    if (shift.data.cashierId !== ctx.actor.id && !can(ctx, 'shift.manage')) throw forbidden('Not your shift');
    const counted = denomTotal(countedDenoms);
    const expected = await this.expectedCash(ctx, shift);
    const z = await this.zReport(ctx, shift, { counted, expected });
    const tx = this.repo.tx(ctx);
    const closed = tx.update(
      shift,
      {
        status: 'closed',
        closedAt: z.closedAt,
        countedDenoms,
        countedCash: counted,
        expectedCash: expected,
        variance: counted - expected,
        z,
      },
      { audit: 'shift.close' },
    );
    tx.raw({
      sql: "DELETE FROM unique_keys WHERE tenant_id = ? AND scope = 'shift-open' AND key = ?",
      params: [ctx.tenantId, `${outletId}:${shift.data.cashierId}`],
    });
    if (this.printing) {
      const outlet = await this.repo.require(ctx, 'outlet', outletId);
      this.printing.stage(tx, outletId, {
        printer: 'receipt',
        kind: 'zreport',
        bytes: buildZReport(outlet.data, z),
        ref: shift.id,
      });
    }
    await tx.commit();
    return closed;
  }

  /** Sales, tax, discounts, refunds and cash reconciliation for one shift. */
  async zReport(ctx, shift, { counted, expected }) {
    const outletId = /** @type {string} */ (shift.outletId);
    const pays = (await this.repo.listAll(ctx, 'payment', { outletId, where: { status: 'succeeded' } })).filter(
      (p) => p.data.shiftId === shift.id,
    );
    const refunds = (await this.repo.listAll(ctx, 'refund', { outletId })).filter(
      (r) => r.data.shiftId === shift.id && r.data.status !== 'failed',
    );
    const byMethod = {};
    for (const p of pays) byMethod[p.data.method] = (byMethod[p.data.method] ?? 0) + p.data.amount;
    const orderIds = [...new Set(pays.map((p) => p.data.orderId))];
    let discounts = 0;
    let tax = 0;
    for (const id of orderIds) {
      const o = await this.repo.get(ctx, 'order', id);
      if (o) {
        discounts += o.data.totals.discount;
        tax += o.data.totals.tax;
      }
    }
    return {
      shiftId: shift.id,
      cashierId: shift.data.cashierId,
      openedAt: shift.data.openedAt,
      closedAt: new Date(ctx.now()).toISOString(),
      orders: orderIds.length,
      gross: pays.reduce((a, p) => a + p.data.amount, 0),
      discounts,
      tax,
      refunds: refunds.reduce((a, r) => a + r.data.amount, 0),
      byMethod,
      openingFloat: shift.data.openingFloat,
      expectedCash: expected,
      countedCash: counted,
      variance: counted - expected,
    };
  }
}
