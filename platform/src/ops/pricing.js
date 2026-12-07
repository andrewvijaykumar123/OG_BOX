import { allocate, percentOf } from '../kernel/money.js';
import { computeLine, isIntraState, totals } from '../tax/gst.js';

/**
 * Pure order pricing. Lines carry the unit price from the catalog (inclusive or exclusive of GST according to
 * the outlet's tax profile). Discounts stack in order on the remaining eligible value and are then allocated to
 * lines proportionally (largest remainder) so line discounts always add up to the discount total.
 *
 * @param {{ lines: any[], discounts?: any[], charges?: any[] }} order
 * @param {{ inclusive: boolean, slabs?: number[], roundOff?: boolean, stateCode: string }} tax
 * @param {{ supplyState?: string | null }} [o]
 */
export function priceOrder(order, tax, o = /** @type {any} */ ({})) {
  const intraState = isIntraState(tax.stateCode, o.supplyState);
  const active = order.lines.filter((l) => l.state !== 'void');
  const paying = active.filter((l) => l.state !== 'comp');
  const base = (l) => l.unitPrice * l.qty;
  const eligible = paying.reduce((a, l) => a + base(l), 0);

  let remaining = eligible;
  const discounts = (order.discounts ?? []).map((d) => {
    const amount = Math.min(d.kind === 'pct' ? percentOf(remaining, d.value) : d.value, remaining);
    remaining -= amount;
    return { ...d, amount };
  });
  const discountTotal = eligible - remaining;
  const shares = paying.length && eligible > 0 ? allocate(discountTotal, paying.map(base)) : paying.map(() => 0);
  const shareOf = new Map(paying.map((l, i) => [l.id, shares[i]]));

  const lines = active.map((l) => {
    const comp = l.state === 'comp';
    const out = computeLine(
      {
        unitPrice: l.unitPrice,
        qty: l.qty,
        discount: comp ? base(l) : (shareOf.get(l.id) ?? 0),
        rateBps: l.rateBps,
        inclusive: tax.inclusive,
        hsn: l.hsn,
        name: l.name,
      },
      { intraState, slabs: tax.slabs },
    );
    return { ...out, lineId: l.id, comp };
  });
  const charges = (order.charges ?? []).map((c, i) => ({
    ...computeLine(
      {
        unitPrice: c.amount,
        qty: 1,
        rateBps: c.rateBps ?? 0,
        inclusive: tax.inclusive,
        hsn: c.hsn ?? '9965',
        name: c.name,
      },
      { intraState, slabs: tax.slabs },
    ),
    lineId: `CHG${i}`,
    comp: false,
  }));
  const all = [...lines, ...charges];
  return { lines: all, discounts, discountTotal, intraState, totals: totals(all, { roundOff: tax.roundOff }) };
}
