import { EVENTS, systemCtx } from '../kernel/events.js';
import { toIso } from '../kernel/util.js';

const PREP_TARGET_MIN = 15;
const bump = (o, k, n = 1) => {
  o[k] = (o[k] ?? 0) + n;
};

/**
 * Daily per-branch metric rollups. Console insights read only this table, so cross-brand views stay cheap no matter how
 * many orders exist. Each day is recomputed from the source orders (never incremented), which keeps the rollup
 * idempotent under event retries and lets `backfill` repair any gap.
 */
export class Rollups {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
  }

  attach(bus) {
    const day = (e) => this.recompute(e.tenantId, e.outletId, e.payload.businessDate);
    bus.on(EVENTS.ORDER_COMPLETED, (e) => day(e));
    bus.on(EVENTS.ORDER_CANCELLED, (e) => day(e));
    bus.on(EVENTS.REFUND_COMPLETED, async (e) => {
      const ctx = systemCtx(e.tenantId, this.p.now);
      const o = await this.p.repo.get(ctx, 'order', e.payload.orderId);
      if (o) await this.recompute(e.tenantId, e.outletId, o.data.businessDate);
    });
  }

  async recompute(tenantId, outletId, date) {
    if (!tenantId || !outletId || !date) return;
    const { repo, db } = this.p;
    const ctx = systemCtx(tenantId, this.p.now);
    const outlet = await repo.get(ctx, 'outlet', outletId);
    if (!outlet) return;
    const off = (outlet.data.utcOffsetMin ?? 330) * 60_000;
    const base = { outletId, where: { businessDate: date } };
    const orders = await repo.listAll(ctx, 'order', { ...base, where: { businessDate: date, status: 'completed' } });
    const cancelled =
      (await repo.count(ctx, 'order', { ...base, where: { businessDate: date, status: 'cancelled' } })) +
      (await repo.count(ctx, 'order', { ...base, where: { businessDate: date, status: 'rejected' } }));
    const refunds = (await repo.listAll(ctx, 'refund', base)).filter((r) => r.data.status !== 'failed');
    const payments = await repo.listAll(ctx, 'payment', {
      ...base,
      where: { businessDate: date, status: 'succeeded' },
    });
    const m = { orders: orders.length, gross: 0, discounts: 0, net: 0, tax: 0, takings: 0, items: 0 };
    const byChannel = {};
    const byHour = {};
    const topItems = {};
    const prep = { n: 0, sum: 0, ok: 0 };
    const customers = new Set();
    for (const o of orders) {
      const isExt = !Array.isArray(o.data.lines);
      const live = isExt ? (o.data.items ?? []) : o.data.lines.filter((l) => l.state !== 'void');
      const t = isExt
        ? {
            discount: Number(o.data.discount ?? 0) || 0,
            taxable: Number(o.data.total ?? 0) || 0,
            tax: 0,
            payable: Number(o.data.total ?? 0) || 0,
          }
        : o.data.totals;
      const gross = isExt
        ? t.taxable + t.discount
        : live.reduce((a, l) => a + l.unitPrice * l.qty, 0) + (o.data.charges ?? []).reduce((a, c) => a + c.amount, 0);
      m.gross += gross;
      m.discounts += t.discount;
      m.net += t.taxable;
      m.tax += t.tax;
      m.takings += t.payable;
      const c = (byChannel[o.data.channel || 'dine'] ??= { o: 0, n: 0 });
      c.o++;
      c.n += t.taxable;
      const at = o.data.placedAt ?? o.createdAt;
      const atMs = typeof at === 'number' ? at : Date.parse(at);
      if (Number.isFinite(atMs)) bump(byHour, new Date(atMs + off).getUTCHours());
      for (const l of live) {
        const qty = Number(l.qty ?? l.q ?? 1) || 0;
        const unitPrice = Number(l.unitPrice ?? l.p ?? 0) || 0;
        const itemId = l.itemId || l.id || l.name || 'unknown';
        m.items += qty;
        const x = (topItems[itemId] ??= [0, 0]);
        x[0] += qty;
        x[1] += unitPrice * qty;
      }
      if (o.data.placedAt && o.data.readyAt) {
        const readyMs = typeof o.data.readyAt === 'number' ? o.data.readyAt : Date.parse(o.data.readyAt);
        const mins = Number.isFinite(atMs) && Number.isFinite(readyMs) ? (readyMs - atMs) / 60_000 : NaN;
        if (Number.isFinite(mins) && mins >= 0) {
          prep.n++;
          prep.sum += Math.round(mins * 10);
          if (mins <= PREP_TARGET_MIN) prep.ok++;
        }
      }
      if (o.data.customerId) customers.add(o.data.customerId);
    }
    let repeat = 0;
    if (customers.size) {
      const cids = [...customers];
      for (let i = 0; i < cids.length; i += 90) {
        const chunk = cids.slice(i, i + 90);
        const ph = chunk.map(() => '?').join(',');
        const prevRows = await db.all(
          `SELECT DISTINCT json_extract(data, '$.customerId') AS cid FROM entities
           WHERE tenant_id = ? AND kind = 'order' AND deleted_at IS NULL
             AND json_extract(data, '$.status') = 'completed'
             AND json_extract(data, '$.businessDate') < ?
             AND json_extract(data, '$.customerId') IN (${ph})`,
          [tenantId, date, ...chunk],
        );
        repeat += prevRows.length;
      }
    }
    const byMethod = {};
    for (const p of payments) bump(byMethod, p.data.method, p.data.amount);
    await db.run(
      `INSERT INTO metrics_daily (tenant_id, outlet_id, business_date, orders, cancelled, gross, discounts, net_sales, tax, takings,
         refunds, items, cust_new, cust_repeat, prep_n, prep_sum, prep_ok, by_channel, by_hour, by_method, top_items, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (tenant_id, outlet_id, business_date) DO UPDATE SET orders=excluded.orders, cancelled=excluded.cancelled,
         gross=excluded.gross, discounts=excluded.discounts, net_sales=excluded.net_sales, tax=excluded.tax, takings=excluded.takings,
         refunds=excluded.refunds, items=excluded.items, cust_new=excluded.cust_new, cust_repeat=excluded.cust_repeat,
         prep_n=excluded.prep_n, prep_sum=excluded.prep_sum, prep_ok=excluded.prep_ok, by_channel=excluded.by_channel,
         by_hour=excluded.by_hour, by_method=excluded.by_method, top_items=excluded.top_items, updated_at=excluded.updated_at`,
      [
        tenantId,
        outletId,
        date,
        m.orders,
        cancelled,
        m.gross,
        m.discounts,
        m.net,
        m.tax,
        m.takings,
        refunds.reduce((a, r) => a + r.data.amount, 0),
        m.items,
        customers.size - repeat,
        repeat,
        prep.n,
        prep.sum,
        prep.ok,
        JSON.stringify(byChannel),
        JSON.stringify(byHour),
        JSON.stringify(byMethod),
        JSON.stringify(topItems),
        toIso(this.p.now()),
      ],
    );
  }

  /** Rebuild every branch of a tenant for a date range (repair or first load of a historic tenant). */
  async backfill(tenantId, from, to) {
    const ctx = systemCtx(tenantId, this.p.now);
    let days = 0;
    for (const o of await this.p.repo.listAll(ctx, 'outlet', {})) {
      for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
        await this.recompute(tenantId, o.id, new Date(t).toISOString().slice(0, 10));
        days++;
      }
    }
    return days;
  }
}
