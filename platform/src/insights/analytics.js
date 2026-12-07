import { divRound } from '../kernel/money.js';
import { requirePerm } from '../iam/rbac.js';
import { dayStart } from '../inventory/reports.js';

const bps = (num, den) => (den ? divRound(num * 10000, den) : 0);
const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

/** Reporting over completed orders. Every query goes through the scoped repository, so outlet permissions always apply. */
export class Analytics {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('../inventory/stock.js').Stock} stock */
  constructor(repo, stock) {
    this.repo = repo;
    this.stock = stock;
  }

  /** @param {import('../iam/rbac.js').Ctx} ctx @param {{ outletId?: string, from: string, to: string }} q */
  /** @param {import('../iam/rbac.js').Ctx} ctx @param {{ outletId?: string, from: string, to: string }} q */
  #orders(ctx, { outletId, from, to }) {
    return this.repo.listAll(ctx, 'order', {
      outletId,
      where: { status: 'completed', businessDate: { gte: from, lte: to } },
    });
  }

  /**
   * Gross/net sales, tax, discounts, refunds and channel performance. `grossSales` is menu value before discounts;
   * `netSales` is the taxable value after discounts; `takings` is what customers paid including tax.
   */
  async sales(ctx, { outletId, from, to }) {
    requirePerm(ctx, 'reports.read', outletId);
    const orders = await this.#orders(ctx, { outletId, from, to });
    const refunds = (
      await this.repo.listAll(ctx, 'refund', { outletId, where: { businessDate: { gte: from, lte: to } } })
    ).filter((r) => r.data.status !== 'failed');
    const payments = await this.repo.listAll(ctx, 'payment', {
      outletId,
      where: { status: 'succeeded', businessDate: { gte: from, lte: to } },
    });
    const t = {
      orders: orders.length,
      grossSales: 0,
      discounts: 0,
      netSales: 0,
      tax: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      takings: 0,
      refunds: refunds.reduce((a, r) => a + r.data.amount, 0),
    };
    const byChannel = {};
    for (const o of orders) {
      const gross =
        o.data.lines.filter((l) => l.state !== 'void').reduce((a, l) => a + l.unitPrice * l.qty, 0) +
        (o.data.charges ?? []).reduce((a, c) => a + c.amount, 0);
      const x = o.data.totals;
      t.grossSales += gross;
      t.discounts += x.discount;
      t.netSales += x.taxable;
      t.tax += x.tax;
      t.cgst += x.cgst;
      t.sgst += x.sgst;
      t.igst += x.igst;
      t.takings += x.payable;
      const c = (byChannel[o.data.channel] ??= { orders: 0, netSales: 0, takings: 0 });
      c.orders++;
      c.netSales += x.taxable;
      c.takings += x.payable;
    }
    const byMethod = {};
    for (const p of payments) byMethod[p.data.method] = (byMethod[p.data.method] ?? 0) + p.data.amount;
    for (const c of Object.values(byChannel)) c.shareBps = bps(c.netSales, t.netSales);
    return {
      from,
      to,
      ...t,
      aovGross: orders.length ? divRound(t.takings, orders.length) : 0,
      discountRateBps: bps(t.discounts, t.grossSales),
      refundRateBps: bps(t.refunds, t.takings),
      byChannel,
      byMethod,
      paymentsTotal: payments.reduce((a, p) => a + p.data.amount, 0),
    };
  }

  /** Owner view across every outlet the actor may see, with a per-outlet breakdown. */
  async consolidated(ctx, { from, to }) {
    requirePerm(ctx, 'reports.read');
    const outlets = await this.repo.listAll(ctx, 'outlet', {});
    const rows = [];
    for (const o of outlets) {
      if (ctx.actor.outlets !== '*' && !ctx.actor.outlets.includes(o.id)) continue;
      rows.push({ outletId: o.id, name: o.data.name, ...(await this.sales(ctx, { outletId: o.id, from, to })) });
    }
    const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
    return {
      from,
      to,
      outlets: rows.map(({ outletId, name, orders, netSales, takings, tax, discounts, refunds }) => ({
        outletId,
        name,
        orders,
        netSales,
        takings,
        tax,
        discounts,
        refunds,
      })),
      total: {
        orders: sum('orders'),
        netSales: sum('netSales'),
        takings: sum('takings'),
        tax: sum('tax'),
        discounts: sum('discounts'),
        refunds: sum('refunds'),
      },
    };
  }

  /** Retention cohorts by first-order month, repeat rate, purchase frequency and average lifetime value. */
  async cohorts(ctx, { from, to }) {
    requirePerm(ctx, 'crm.read');
    const orders = (await this.#orders(ctx, { from, to })).filter((o) => o.data.customerId);
    const byCust = new Map();
    for (const o of orders) byCust.set(o.data.customerId, [...(byCust.get(o.data.customerId) ?? []), o]);
    const monthOf = (o) => o.data.businessDate.slice(0, 7);
    const cohorts = new Map();
    let repeat = 0;
    let spend = 0;
    for (const list of byCust.values()) {
      list.sort((a, b) => a.data.businessDate.localeCompare(b.data.businessDate));
      const first = monthOf(list[0]);
      const c = cohorts.get(first) ?? { month: first, customers: 0, active: {} };
      c.customers++;
      for (const m of new Set(list.map(monthOf))) c.active[m] = (c.active[m] ?? 0) + 1;
      cohorts.set(first, c);
      if (list.length > 1) repeat++;
      spend += list.reduce((a, o) => a + o.data.totals.payable, 0);
    }
    const n = byCust.size;
    return {
      customers: n,
      repeatCustomers: repeat,
      repeatRateBps: bps(repeat, n),
      purchaseFrequencyX100: n ? Math.round((orders.length * 100) / n) : 0,
      avgLtv: n ? divRound(spend, n) : 0,
      cohorts: [...cohorts.values()]
        .sort((a, b) => a.month.localeCompare(b.month))
        .map((c) => ({
          month: c.month,
          customers: c.customers,
          retentionBps: Object.fromEntries(
            Object.entries(c.active)
              .sort()
              .map(([m, k]) => [m, bps(k, c.customers)]),
          ),
        })),
    };
  }

  /** Preparation, dispatch and delivery times against targets. Durations in minutes. */
  async sla(ctx, { outletId, from, to, targets = { prepMin: 15, deliveryMin: 45 } }) {
    requirePerm(ctx, 'reports.read', outletId);
    const orders = await this.#orders(ctx, { outletId, from, to });
    const prep = [];
    const dispatch = [];
    const delivery = [];
    const ms = (a, b) => (a && b ? (Date.parse(b) - Date.parse(a)) / 60_000 : null);
    const deliveries = new Map(
      (await this.repo.listAll(ctx, 'delivery', { outletId, where: { businessDate: { gte: from, lte: to } } })).map(
        (d) => [d.data.orderId, d],
      ),
    );
    for (const o of orders) {
      const p = ms(o.data.placedAt, o.data.readyAt);
      if (p !== null) prep.push(p);
      const d = deliveries.get(o.id);
      if (d?.data.status === 'delivered') {
        const dp = ms(o.data.readyAt, d.data.pickedUpAt);
        if (dp !== null) dispatch.push(dp);
        const dl = ms(o.data.placedAt, d.data.deliveredAt);
        if (dl !== null) delivery.push(dl);
      }
    }
    const stat = (xs, target) => ({
      count: xs.length,
      avgMin: avg(xs),
      p50Min: pct(xs, 50) === null ? null : Math.round(pct(xs, 50)),
      p90Min: pct(xs, 90) === null ? null : Math.round(pct(xs, 90)),
      withinTargetBps: xs.length ? bps(xs.filter((x) => x <= target).length, xs.length) : null,
    });
    return {
      from,
      to,
      prep: stat(prep, targets.prepMin),
      dispatch: stat(dispatch, 10),
      delivery: stat(delivery, targets.deliveryMin),
    };
  }

  /**
   * Menu engineering (Kasavana-Smith): popularity = share of units sold against 70% of an even share; profitability
   * = unit contribution margin against the sales-weighted average. Items without a recipe are listed separately.
   */
  async menuEngineering(ctx, { outletId, from, to }) {
    requirePerm(ctx, 'reports.read', outletId);
    const orders = await this.#orders(ctx, { outletId, from, to });
    const items = new Map();
    for (const o of orders) {
      const taxable = new Map(o.data.taxLines.map((l) => [l.lineId, l.taxable]));
      for (const l of o.data.lines) {
        if (l.state === 'void') continue;
        const it = items.get(l.itemId) ?? { itemId: l.itemId, name: l.name, units: 0, revenue: 0 };
        it.units += l.qty;
        it.revenue += taxable.get(l.id) ?? 0;
        items.set(l.itemId, it);
      }
    }
    const rows = [];
    const unmapped = [];
    for (const it of items.values()) {
      const cost = await this.stock.plateCost(ctx, outletId, it.itemId);
      if (cost === null) unmapped.push({ itemId: it.itemId, name: it.name, units: it.units });
      else rows.push({ ...it, unitCost: cost, unitMargin: divRound(it.revenue, it.units) - cost });
    }
    const units = rows.reduce((a, r) => a + r.units, 0);
    const totalMargin = rows.reduce((a, r) => a + r.unitMargin * r.units, 0);
    const popCut = units ? (0.7 * units) / rows.length : 0;
    const marginCut = units ? totalMargin / units : 0;
    return {
      from,
      to,
      popularityCutoffUnits: Math.round(popCut),
      marginCutoff: Math.round(marginCut),
      unmapped,
      items: rows
        .map((r) => ({
          ...r,
          class:
            r.units >= popCut
              ? r.unitMargin >= marginCut
                ? 'star'
                : 'plow_horse'
              : r.unitMargin >= marginCut
                ? 'puzzle'
                : 'dog',
        }))
        .sort((a, b) => b.units - a.units),
    };
  }

  /** Contribution margin by channel, with delivery profitability after rider cost and payment fees. */
  async channelProfitability(ctx, { outletId, from, to }) {
    requirePerm(ctx, 'reports.read', outletId);
    const orders = await this.#orders(ctx, { outletId, from, to });
    const a = dayStart(from, 0);
    const b = dayStart(new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), 0);
    const cogsRows = await this.repo.ledgerRows(ctx, 'stock', {
      outletId,
      from: new Date(Date.parse(a) - 24 * 3_600_000).toISOString(),
      to: new Date(Date.parse(b) + 24 * 3_600_000).toISOString(),
      limit: 100_000,
    });
    const cogs = new Map();
    for (const r of cogsRows)
      if (r.data.type === 'consumption' && r.ref) cogs.set(r.ref, (cogs.get(r.ref) ?? 0) - r.amount);
    const deliveries = new Map(
      (await this.repo.listAll(ctx, 'delivery', { outletId, where: { businessDate: { gte: from, lte: to } } })).map(
        (d) => [d.data.orderId, d],
      ),
    );
    const payments = await this.repo.listAll(ctx, 'payment', { outletId, where: { status: 'succeeded' } });
    const fees = new Map();
    for (const p of payments)
      if (p.data.orderId) fees.set(p.data.orderId, (fees.get(p.data.orderId) ?? 0) + (p.data.fee ?? 0));
    const out = {};
    for (const o of orders) {
      const c = (out[o.data.channel] ??= {
        orders: 0,
        netSales: 0,
        cogs: 0,
        riderCost: 0,
        paymentFees: 0,
        deliveryFeeIncome: 0,
      });
      c.orders++;
      c.netSales += o.data.totals.taxable;
      c.cogs += cogs.get(o.id) ?? 0;
      c.paymentFees += fees.get(o.id) ?? 0;
      c.riderCost += deliveries.get(o.id)?.data.earning ?? 0;
      c.deliveryFeeIncome += o.data.taxLines
        .filter((l) => String(l.lineId).startsWith('CHG'))
        .reduce((x, l) => x + l.taxable, 0);
    }
    for (const c of Object.values(out)) {
      c.contributionMargin = c.netSales - c.cogs - c.riderCost - c.paymentFees;
      c.marginBps = bps(c.contributionMargin, c.netSales);
    }
    return {
      from,
      to,
      channels: out,
      note: 'Payment fees come from provider settlement reconciliation; orders not yet reconciled show 0.',
    };
  }
}
