import { divRound } from '../kernel/money.js';
import { requirePerm } from '../iam/rbac.js';

/** UTC ISO instant at which a business date starts for an outlet with the given UTC offset. */
export const dayStart = (date, offsetMin) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - offsetMin * 60_000).toISOString();

/**
 * Food cost for a business-date range: cost of ingredients consumed (weighted average, from the stock ledger)
 * against net sales (taxable value of completed orders). Wastage is reported separately.
 * Percentages are basis points.
 */
export async function foodCost(repo, ctx, outletId, from, to) {
  requirePerm(ctx, 'reports.read', outletId);
  const outlet = await repo.require(ctx, 'outlet', outletId);
  const off = outlet.data.utcOffsetMin;
  const a = dayStart(from, off);
  const b = dayStart(new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), off);
  const rows = await repo.ledgerRows(ctx, 'stock', { outletId, from: a, to: b, limit: 100_000 });
  let consumption = 0;
  let wastage = 0;
  const byIngredient = new Map();
  for (const r of rows) {
    if (r.data.type === 'consumption') consumption += -r.amount;
    else if (r.data.type === 'wastage') wastage += -r.amount;
    else continue;
    byIngredient.set(r.subject, (byIngredient.get(r.subject) ?? 0) - r.amount);
  }
  const orders = await repo.listAll(ctx, 'order', {
    outletId,
    where: { status: 'completed', businessDate: { gte: from, lte: to } },
  });
  const sales = orders.reduce((s, o) => s + o.data.totals.taxable, 0);
  return {
    from,
    to,
    sales,
    consumption,
    wastage,
    orders: orders.length,
    foodCostBps: sales ? divRound(consumption * 10000, sales) : 0,
    grossMargin: sales - consumption,
    byIngredient: [...byIngredient]
      .map(([ingredientId, cost]) => ({ ingredientId, cost }))
      .sort((x, y) => y.cost - x.cost),
  };
}
