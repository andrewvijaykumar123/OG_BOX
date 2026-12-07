import { conflict, validation } from '../kernel/errors.js';
import { allocate } from '../kernel/money.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';
import { computeLine, totals } from '../tax/gst.js';

/** @returns {any} */
const addTotals = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] + b[k]]));

/** Split a bill by item, quantity, customer or equal shares. Each bill is a separate GST document. */
export class Billing {
  /** @param {import('../kernel/repo.js').Repo} repo */
  constructor(repo) {
    this.repo = repo;
  }

  /**
   * @param {import('../iam/rbac.js').Ctx} ctx
   * @param {{ mode: 'item'|'quantity'|'customer'|'equal', groups?: { label: string, lineIds?: string[], lines?: { lineId: string, qty: number }[] }[], count?: number }} plan
   */
  async split(ctx, orderId, plan) {
    const order = await this.repo.require(ctx, 'order', orderId);
    requirePerm(ctx, 'orders.update', order.outletId ?? undefined);
    if (['completed', 'cancelled'].includes(order.data.status)) throw conflict('Order is closed');
    if (order.data.paid > 0) throw conflict('Order already has payments; split before taking payment');
    const outlet = await this.repo.require(ctx, 'outlet', /** @type {string} */ (order.outletId));
    const tax = outlet.data.tax;
    const priced = order.data.taxLines;
    const orderLines = priced.filter((l) => !String(l.lineId).startsWith('CHG'));
    const charges = priced.filter((l) => String(l.lineId).startsWith('CHG'));
    const intraState = !order.data.supplyState || order.data.supplyState === tax.stateCode;

    let bills;
    let shares = null;
    if (plan.mode === 'equal') {
      if (
        !Number.isInteger(plan.count) ||
        /** @type {number} */ (plan.count) < 2 ||
        /** @type {number} */ (plan.count) > 20
      )
        throw validation('count must be 2-20');
      shares = allocate(order.data.totals.payable, Array(/** @type {number} */ (plan.count)).fill(1));
      bills = null;
    } else {
      const groups = (plan.groups ?? []).map((g) => ({
        label: g.label,
        lines:
          plan.mode === 'quantity'
            ? (g.lines ?? [])
            : (g.lineIds ?? []).map((id) => ({ lineId: id, qty: orderLines.find((l) => l.lineId === id)?.qty ?? 0 })),
      }));
      if (groups.length < 2) throw validation('At least two groups are required');
      const used = new Map();
      for (const g of groups)
        for (const l of g.lines) {
          const src = orderLines.find((x) => x.lineId === l.lineId);
          if (!src) throw validation('Unknown line in split', { lineId: l.lineId });
          if (!Number.isInteger(l.qty) || l.qty < 1) throw validation('Invalid quantity in split');
          used.set(l.lineId, (used.get(l.lineId) ?? 0) + l.qty);
        }
      for (const l of orderLines)
        if (used.get(l.lineId) !== l.qty)
          throw validation('Every item unit must be assigned exactly once', { lineId: l.lineId });
      bills = groups.map((g) => ({
        id: newId('BIL', 6),
        label: g.label,
        parts: g.lines,
        lines: /** @type {any[]} */ ([]),
      }));
      for (const l of orderLines) {
        const holders = bills.map((b) => b.parts.filter((p) => p.lineId === l.lineId).reduce((a, p) => a + p.qty, 0));
        const disc = allocate(l.discount, holders.some((h) => h > 0) ? holders : [1]);
        bills.forEach((b, i) => {
          if (!holders[i]) return;
          b.lines.push({
            ...computeLine(
              {
                unitPrice: l.unitPrice,
                qty: holders[i],
                discount: disc[i],
                rateBps: l.rateBps,
                inclusive: tax.inclusive,
                hsn: l.hsn,
                name: l.name,
              },
              { intraState, slabs: tax.slabs },
            ),
            lineId: l.lineId,
          });
        });
      }
      bills[0].lines.push(...charges);
    }
    const tx = this.repo.tx(ctx);
    const final = bills?.map((b) => ({
      id: b.id,
      label: b.label,
      lines: b.lines,
      totals: totals(b.lines, { roundOff: tax.roundOff }),
      status: 'due',
      paid: 0,
    }));
    tx.update(
      order,
      (d) => {
        const agg = final ? final.map((b) => b.totals).reduce((a, b) => addTotals(a, b)) : d.totals;
        return {
          ...d,
          splitMode: plan.mode,
          bills: final ?? [
            { id: newId('BIL', 6), label: 'Table', lines: d.taxLines, totals: d.totals, status: 'due', paid: 0 },
          ],
          shares,
          totals: /** @type {any} */ (agg),
        };
      },
      { audit: 'order.split' },
    );
    await tx.commit();
    return { bills: final, shares };
  }

  /** Amount still due on a bill (or the whole order when not split). */
  static due(order, billId) {
    const bill = billId ? order.data.bills?.find((b) => b.id === billId) : null;
    if (billId && !bill) throw validation('Unknown bill');
    return bill ? bill.totals.payable - bill.paid : order.data.totals.payable - order.data.paid;
  }
}
