import { notFound, validation } from '../kernel/errors.js';
import { istDate } from '../kernel/util.js';
import { PLANS } from './tenants.js';

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d, n) => iso(Date.parse(`${d}T00:00:00Z`) + n * DAY);
const ratio = (a, b) => (b ? Math.round((a * 10000) / b) : 0); // basis points
const delta = (cur, prev) => (prev ? Math.round(((cur - prev) * 10000) / prev) : cur ? null : 0);
const jparse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
};
const median = (xs) => {
  if (!xs.length) return 0;
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
};

const ZERO = () => ({
  orders: 0,
  cancelled: 0,
  gross: 0,
  discounts: 0,
  net: 0,
  tax: 0,
  takings: 0,
  refunds: 0,
  items: 0,
  custNew: 0,
  custRepeat: 0,
  prepN: 0,
  prepSum: 0,
  prepOk: 0,
});

function add(t, r) {
  t.orders += r.orders;
  t.cancelled += r.cancelled;
  t.gross += r.gross;
  t.discounts += r.discounts;
  t.net += r.net_sales;
  t.tax += r.tax;
  t.takings += r.takings;
  t.refunds += r.refunds;
  t.items += r.items;
  t.custNew += r.cust_new;
  t.custRepeat += r.cust_repeat;
  t.prepN += r.prep_n;
  t.prepSum += r.prep_sum;
  t.prepOk += r.prep_ok;
  return t;
}

/** Turns summed counters into the KPI set shown everywhere in Ayini. Rates are basis points; money is paise. */
function kpis(t) {
  const cust = t.custNew + t.custRepeat;
  return {
    orders: t.orders,
    net: t.net,
    takings: t.takings,
    tax: t.tax,
    discounts: t.discounts,
    refunds: t.refunds,
    aov: t.orders ? Math.round(t.takings / t.orders) : 0,
    itemsPerOrder: t.orders ? Math.round((t.items * 100) / t.orders) / 100 : 0,
    discountBps: ratio(t.discounts, t.gross),
    refundBps: ratio(t.refunds, t.takings),
    cancelBps: ratio(t.cancelled, t.cancelled + t.orders),
    repeatBps: ratio(t.custRepeat, cust),
    customers: cust,
    custNew: t.custNew,
    custRepeat: t.custRepeat,
    prepAvgMin: t.prepN ? Math.round(t.prepSum / t.prepN) / 10 : null,
    prepOnTimeBps: t.prepN ? ratio(t.prepOk, t.prepN) : null,
  };
}

/** 0-100 branch health: growth 35, kitchen speed 25, leakage (refunds, cancels, discounts) 20, loyalty 20. */
export function health(k, growthBps) {
  const g = growthBps === null ? 0.5 : Math.max(0, Math.min(1, (growthBps + 2000) / 4000));
  const sp = k.prepOnTimeBps === null ? 0.5 : k.prepOnTimeBps / 10000;
  const leak = Math.max(0, 1 - (k.refundBps + k.cancelBps + k.discountBps / 2) / 1200);
  const loy = Math.min(1, k.repeatBps / 4500);
  const parts = {
    growth: Math.round(g * 35),
    speed: Math.round(sp * 25),
    leakage: Math.round(leak * 20),
    loyalty: Math.round(loy * 20),
  };
  return { score: parts.growth + parts.speed + parts.leakage + parts.loyalty, parts };
}

/** Seasonal-naive 14 day outlook: weekday medians of the last 8 weeks scaled by the 4-vs-4 week trend. */
function forecast(series, asOf, horizon = 14) {
  const by = new Map(series.map((s) => [s.d, s.net]));
  const recent = [];
  for (let i = 0; i < 56; i++) recent.push({ d: addDays(asOf, -i), v: by.get(addDays(asOf, -i)) ?? 0 });
  const wk = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const last4 = recent.slice(0, 28).reduce((a, x) => a + x.v, 0);
  const prev4 = recent.slice(28).reduce((a, x) => a + x.v, 0);
  const trend = prev4 ? Math.max(0.8, Math.min(1.25, last4 / prev4)) : 1;
  const out = [];
  for (let i = 1; i <= horizon; i++) {
    const d = addDays(asOf, i);
    const same = recent.filter((x) => wk(x.d) === wk(d)).map((x) => x.v);
    const base = median(same) * (1 + (trend - 1) / 2);
    const dev = median(same.map((v) => Math.abs(v - median(same))));
    out.push({
      d,
      net: Math.round(base),
      lo: Math.max(0, Math.round(base - 1.9 * dev)),
      hi: Math.round(base + 1.9 * dev),
    });
  }
  return out;
}

/** Cross-brand and cross-branch analytics. Reads `metrics_daily` only. */
export class Insights {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
  }

  async asOf() {
    return (await this.p.db.first('SELECT MAX(business_date) AS d FROM metrics_daily'))?.d ?? istDate(this.p.now());
  }

  #range(q, asOf) {
    const to = /^\d{4}-\d{2}-\d{2}$/.test(q.to ?? '') ? q.to : asOf;
    const validFrom = /^\d{4}-\d{2}-\d{2}$/.test(q.from ?? '') && q.from <= to ? q.from : null;
    const days = validFrom
      ? Math.max(
          1,
          Math.min(730, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${validFrom}T00:00:00Z`)) / DAY) + 1),
        )
      : Math.max(1, Math.min(730, Number(q.days) || 30));
    const from = validFrom ?? addDays(to, -(days - 1));
    return { days, from, to, prevFrom: addDays(from, -days), prevTo: addDays(from, -1) };
  }

  async #rows(r, tenantId, fromOverride) {
    const args = [fromOverride ?? r.prevFrom, r.to];
    let sql = 'SELECT * FROM metrics_daily WHERE business_date BETWEEN ? AND ?';
    if (tenantId) {
      sql += ' AND tenant_id = ?';
      args.push(tenantId);
    } else sql += " AND tenant_id IN (SELECT id FROM tenants WHERE status NOT IN ('archived', 'erased'))";
    return this.p.db.all(sql, args);
  }

  async #directory(tenantId) {
    const rows = await this.p.db.all(
      `SELECT tenant_id, id, data FROM entities WHERE kind = 'outlet' AND deleted_at IS NULL${tenantId ? ' AND tenant_id = ?' : ''}`,
      tenantId ? [tenantId] : [],
    );
    const dir = new Map();
    for (const r of rows) {
      const d = jparse(r.data);
      dir.set(r.id, {
        id: r.id,
        tenantId: r.tenant_id,
        name: d.name,
        code: d.code,
        city: d.tax?.address ?? '',
        lat: d.location ? d.location.latE6 / 1e6 : null,
        lng: d.location ? d.location.lngE6 / 1e6 : null,
        status: d.status,
      });
    }
    return dir;
  }

  async #tenants() {
    return new Map(
      (await this.p.db.all("SELECT * FROM tenants WHERE status NOT IN ('archived', 'erased')")).map((t) => [t.id, t]),
    );
  }

  /** Mixes and the weekday x hour heat map from the current-period rows only. */
  #mixes(rows) {
    const channel = {};
    const method = {};
    const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
    const items = {};
    for (const r of rows) {
      for (const [k, v] of Object.entries(jparse(r.by_channel))) {
        const c = (channel[k] ??= { orders: 0, net: 0 });
        c.orders += v.o;
        c.net += v.n;
      }
      for (const [k, v] of Object.entries(jparse(r.by_method))) method[k] = (method[k] ?? 0) + v;
      const wk = new Date(`${r.business_date}T00:00:00Z`).getUTCDay();
      for (const [h, n] of Object.entries(jparse(r.by_hour))) {
        const hh = Number(h);
        if (Number.isInteger(hh) && hh >= 0 && hh < 24) heat[wk][hh] += n;
      }
      for (const [id, [q, g, n]] of Object.entries(jparse(r.top_items))) {
        const x = (items[id] ??= { q: 0, g: 0, n });
        x.q += q;
        x.g += g;
      }
    }
    return { channel, method, heat, items };
  }

  #series(rows, from, to) {
    const by = new Map();
    for (const r of rows) {
      const x = by.get(r.business_date) ?? { d: r.business_date, net: 0, orders: 0, takings: 0 };
      x.net += r.net_sales;
      x.orders += r.orders;
      x.takings += r.takings;
      by.set(r.business_date, x);
    }
    const out = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(by.get(d) ?? { d, net: 0, orders: 0, takings: 0 });
    return out;
  }

  /** Brand-by-brand and branch-by-branch performance plus portfolio totals. */
  async portfolio(q = {}) {
    const asOf = await this.asOf();
    const r = this.#range(q, asOf);
    const fcFrom = addDays(r.to, -55);
    const fetchFrom = fcFrom < r.prevFrom ? fcFrom : r.prevFrom;
    const [rows, tenants, dir] = await Promise.all([
      this.#rows(r, undefined, fetchFrom),
      this.#tenants(),
      this.#directory(),
    ]);
    const cur = rows.filter((x) => x.business_date >= r.from);
    const prev = rows.filter((x) => x.business_date >= r.prevFrom && x.business_date < r.from);
    const fcRows = rows.filter((x) => x.business_date >= fcFrom);
    const group = (list, key) => {
      const m = new Map();
      for (const x of list) m.set(x[key], add(m.get(x[key]) ?? ZERO(), x));
      return m;
    };
    const byT = group(cur, 'tenant_id');
    const byTp = group(prev, 'tenant_id');
    const byO = group(cur, 'outlet_id');
    const byOp = group(prev, 'outlet_id');
    const total = cur.reduce((t, x) => add(t, x), ZERO());
    const totalPrev = prev.reduce((t, x) => add(t, x), ZERO());
    const k = kpis(total);
    const kp = kpis(totalPrev);
    const series = this.#series(cur, r.from, r.to);
    const brands = [...tenants.values()]
      .map((t) => {
        const c = byT.get(t.id) ?? ZERO();
        const kk = kpis(c);
        const g = delta(c.net, byTp.get(t.id)?.net ?? 0);
        const outlets = [...dir.values()].filter((o) => o.tenantId === t.id && o.status !== 'closed');
        return {
          id: t.id,
          name: t.name,
          status: t.status,
          plan: t.plan,
          demo: !!t.demo,
          region: t.region,
          outlets: outlets.length,
          ...kk,
          shareBps: ratio(c.net, total.net),
          growthBps: g,
          health: health(kk, g),
          spark: this.#series(
            cur.filter((x) => x.tenant_id === t.id),
            r.from,
            r.to,
          ).map((s) => s.net),
        };
      })
      .sort((a, b) => b.net - a.net);
    const branches = [...byO.entries()]
      .filter(([id]) => dir.has(id))
      .map(([id, c]) => {
        const o = dir.get(id);
        const kk = kpis(c);
        const g = delta(c.net, byOp.get(id)?.net ?? 0);
        return {
          id,
          tenantId: o.tenantId,
          brand: tenants.get(o.tenantId)?.name ?? '',
          name: o.name,
          city: o.city,
          lat: o.lat,
          lng: o.lng,
          ...kk,
          growthBps: g,
          health: health(kk, g),
        };
      })
      .sort((a, b) => b.net - a.net);
    const mix = this.#mixes(cur);
    const mrr = [...tenants.values()].reduce(
      (a, t) => a + (t.status === 'active' ? (PLANS[t.plan] ?? PLANS.growth).priceMinor : 0),
      0,
    );
    return {
      asOf,
      range: r,
      kpis: k,
      prev: kp,
      deltas: {
        net: delta(k.net, kp.net),
        orders: delta(k.orders, kp.orders),
        aov: delta(k.aov, kp.aov),
        takings: delta(k.takings, kp.takings),
        repeat: k.repeatBps - kp.repeatBps,
      },
      series,
      prevSeries: this.#series(prev, r.prevFrom, r.prevTo),
      forecast: forecast(this.#series(fcRows, fcFrom, r.to), r.to),
      brands,
      branches,
      channel: mix.channel,
      method: mix.method,
      heat: mix.heat,
      platform: {
        brands: tenants.size,
        activeBrands: [...tenants.values()].filter((t) => t.status === 'active').length,
        suspended: [...tenants.values()].filter((t) => t.status === 'suspended').length,
        branches: dir.size,
        mrrMinor: mrr,
      },
    };
  }

  async brand(tenantId, q = {}, opts = {}) {
    const t = (await this.#tenants()).get(tenantId);
    if (!t) throw notFound('Brand');
    const asOf = await this.asOf();
    const r = this.#range(q, asOf);
    const fcFrom = addDays(r.to, -55);
    const fetchFrom = fcFrom < r.prevFrom ? fcFrom : r.prevFrom;
    const [rows, dir, menu] = await Promise.all([
      this.#rows(r, tenantId, fetchFrom),
      this.#directory(tenantId),
      this.p.db.all("SELECT id, data FROM entities WHERE tenant_id = ? AND kind = 'menu_item'", [tenantId]),
    ]);
    const cur = rows.filter((x) => x.business_date >= r.from);
    const prev = rows.filter((x) => x.business_date >= r.prevFrom && x.business_date < r.from);
    const fcRows = rows.filter((x) => x.business_date >= fcFrom);
    const total = cur.reduce((a, x) => add(a, x), ZERO());
    const totalPrev = prev.reduce((a, x) => add(a, x), ZERO());
    const k = kpis(total);
    const kp = kpis(totalPrev);
    const names = new Map(menu.map((m) => [m.id, jparse(m.data).name ?? m.id]));
    const mix = this.#mixes(cur);
    const branches = [...dir.values()].map((o) => {
      const c = cur.filter((x) => x.outlet_id === o.id);
      const pr = prev.filter((x) => x.outlet_id === o.id);
      const kk = kpis(c.reduce((a, x) => add(a, x), ZERO()));
      const g = delta(kk.net, kpis(pr.reduce((a, x) => add(a, x), ZERO())).net);
      return {
        ...o,
        ...kk,
        growthBps: g,
        health: health(kk, g),
        spark: this.#series(c, r.from, r.to).map((s) => s.net),
      };
    });
    branches.sort((a, b) => b.net - a.net);
    const totalItemsNet = Object.values(mix.items).reduce((a, x) => a + x.g, 0);
    const allSortedItems = Object.entries(mix.items)
      .map(([id, x]) => ({
        id,
        name: names.get(id) ?? x.n ?? id,
        qty: x.q,
        gross: x.g,
        shareBps: ratio(x.g, totalItemsNet),
      }))
      .sort((a, b) => b.gross - a.gross);
    const topItems = opts.allItems ? allSortedItems : allSortedItems.slice(0, 12);
    const alerts = await this.p.db.all(
      "SELECT id, outlet_id, kind, severity, day, message FROM alerts WHERE tenant_id = ? AND status = 'open' ORDER BY day DESC LIMIT 20",
      [tenantId],
    );
    const series = this.#series(cur, r.from, r.to);
    const out = {
      asOf,
      range: r,
      brand: {
        id: t.id,
        name: t.name,
        status: t.status,
        plan: t.plan,
        region: t.region,
        ownerEmail: t.owner_email,
        demo: !!t.demo,
      },
      kpis: k,
      prev: kp,
      deltas: {
        net: delta(k.net, kp.net),
        orders: delta(k.orders, kp.orders),
        aov: delta(k.aov, kp.aov),
        repeat: k.repeatBps - kp.repeatBps,
      },
      health: health(k, delta(k.net, kp.net)),
      series,
      prevSeries: this.#series(prev, r.prevFrom, r.prevTo),
      forecast: forecast(this.#series(fcRows, fcFrom, r.to), r.to),
      branches,
      channel: mix.channel,
      method: mix.method,
      heat: mix.heat,
      topItems,
      alerts: alerts.map((a) => ({
        id: a.id,
        outletId: a.outlet_id,
        kind: a.kind,
        severity: a.severity,
        day: a.day,
        message: a.message,
      })),
    };
    Object.defineProperty(out, '_rows', { value: rows, enumerable: false });
    Object.defineProperty(out, '_names', { value: names, enumerable: false });
    return out;
  }

  async branch(tenantId, outletId, q = {}) {
    const b = await this.brand(tenantId, q);
    const me = b.branches.find((x) => x.id === outletId);
    if (!me) throw notFound('Branch');
    const r = b.range;
    const fcFrom = addDays(r.to, -55);
    const rows = (b._rows ?? (await this.#rows(r, tenantId, fcFrom < r.prevFrom ? fcFrom : r.prevFrom))).filter(
      (x) => x.outlet_id === outletId,
    );
    const cur = rows.filter((x) => x.business_date >= r.from);
    const prev = rows.filter((x) => x.business_date >= r.prevFrom && x.business_date < r.from);
    const fcRows = rows.filter((x) => x.business_date >= fcFrom);
    const mix = this.#mixes(cur);
    const names = b._names ?? new Map(b.topItems.map((i) => [i.id, i.name]));
    const gross = Object.values(mix.items).reduce((a, x) => a + x.g, 0);
    const avg = (key) => (b.branches.length ? b.branches.reduce((a, x) => a + x[key], 0) / b.branches.length : 0);
    return {
      asOf: b.asOf,
      range: r,
      brand: b.brand,
      branch: me,
      rank: { position: b.branches.findIndex((x) => x.id === outletId) + 1, of: b.branches.length },
      vsBrand: {
        netBps: delta(me.net, avg('net')),
        aovBps: delta(me.aov, avg('aov')),
        repeatBps: me.repeatBps - Math.round(avg('repeatBps')),
      },
      prev: kpis(prev.reduce((a, x) => add(a, x), ZERO())),
      series: this.#series(cur, r.from, r.to),
      prevSeries: this.#series(prev, r.prevFrom, r.prevTo),
      forecast: forecast(this.#series(fcRows, fcFrom, r.to), r.to),
      channel: mix.channel,
      method: mix.method,
      heat: mix.heat,
      topItems: Object.entries(mix.items)
        .map(([id, x]) => ({ id, name: names.get(id) ?? x.n ?? id, qty: x.q, gross: x.g, shareBps: ratio(x.g, gross) }))
        .sort((a, c) => c.gross - a.gross)
        .slice(0, 12),
    };
  }

  async compare(ids, q = {}) {
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 6)
      throw validation('Pick between 2 and 6 brands to compare');
    const asOf = await this.asOf();
    const r = this.#range(q, asOf);
    const tenants = await this.#tenants();
    for (const id of ids) if (!tenants.has(id)) throw notFound('Brand');
    const placeholders = ids.map(() => '?').join(',');
    const allRows = await this.p.db.all(
      `SELECT * FROM metrics_daily WHERE tenant_id IN (${placeholders}) AND business_date BETWEEN ? AND ?`,
      [...ids, r.prevFrom, r.to],
    );
    const byT = new Map();
    for (const row of allRows) {
      let arr = byT.get(row.tenant_id);
      if (!arr) byT.set(row.tenant_id, (arr = []));
      arr.push(row);
    }
    const out = ids.map((id) => {
      const rows = byT.get(id) ?? [];
      const cur = rows.filter((x) => x.business_date >= r.from);
      const kk = kpis(cur.reduce((a, x) => add(a, x), ZERO()));
      const g = delta(
        kk.net,
        kpis(rows.filter((x) => x.business_date < r.from).reduce((a, x) => add(a, x), ZERO())).net,
      );
      return {
        id,
        name: tenants.get(id).name,
        ...kk,
        growthBps: g,
        health: health(kk, g),
        series: this.#series(cur, r.from, r.to).map((s) => s.net),
      };
    });
    return { range: r, brands: out };
  }

  /** Real-time intraday operations pulse for today (IST), plus 4-week same-weekday baseline. */
  async livePulse() {
    const today = istDate(this.p.now());
    const liveRows = await this.p.db.all(
      "SELECT tenant_id, outlet_id, id, data, updated_at FROM entities WHERE kind = 'order' AND deleted_at IS NULL AND tenant_id IN (SELECT id FROM tenants WHERE status NOT IN ('archived', 'erased')) AND json_extract(data, '$.businessDate') = ? ORDER BY updated_at DESC LIMIT 200",
      [today],
    );
    const counts = { pending: 0, accepted: 0, cooking: 0, ready: 0, out: 0, completed: 0, rejected: 0 };
    const statusMap = {
      open: 'pending',
      placed: 'pending',
      pending: 'pending',
      accepted: 'accepted',
      preparing: 'cooking',
      cooking: 'cooking',
      ready: 'ready',
      served: 'ready',
      out_for_delivery: 'out',
      out: 'out',
      completed: 'completed',
      cancelled: 'rejected',
      rejected: 'rejected',
    };
    let net = 0;
    const orders = liveRows.map((r) => {
      const d = jparse(r.data);
      const rawSt = d.status || 'pending';
      const st = statusMap[rawSt] || 'pending';
      counts[st] = (counts[st] || 0) + 1;
      const amt = Number(d.total ?? d.totals?.payable ?? 0);
      if (st === 'completed') net += amt;
      return {
        id: d.externalId || r.id,
        tenantId: r.tenant_id,
        outletId: r.outlet_id,
        status: st,
        channel: d.channel || 'dine',
        payMode: d.payMode || 'counter',
        total: amt,
        placedAt: d.placedAt || Date.parse(r.updated_at),
        updatedAt: d.updatedAt || Date.parse(r.updated_at),
      };
    });
    const rollupToday = await this.p.db.first(
      "SELECT COALESCE(SUM(orders),0) AS orders, COALESCE(SUM(net_sales),0) AS net, COALESCE(SUM(cancelled),0) AS cancelled FROM metrics_daily WHERE business_date = ? AND tenant_id IN (SELECT id FROM tenants WHERE status NOT IN ('archived', 'erased'))",
      [today],
    );
    const baselineDays = [1, 2, 3, 4].map((w) => addDays(today, -7 * w));
    const base = await this.p.db.first(
      `SELECT COALESCE(AVG(dayNet),0) AS avgNet, COALESCE(AVG(dayOrders),0) AS avgOrders
       FROM (
         SELECT business_date, SUM(net_sales) AS dayNet, SUM(orders) AS dayOrders
         FROM metrics_daily
         WHERE business_date IN (?,?,?,?)
           AND tenant_id IN (SELECT id FROM tenants WHERE status NOT IN ('archived', 'erased'))
         GROUP BY business_date
       )`,
      baselineDays,
    );
    return {
      today,
      counts,
      activeCount: counts.pending + counts.accepted + counts.cooking + counts.ready + counts.out,
      todayNet: Math.max(net, Number(rollupToday?.net || 0)),
      todayOrders: Math.max(counts.completed, Number(rollupToday?.orders || 0)),
      todayCancelled: Math.max(counts.rejected, Number(rollupToday?.cancelled || 0)),
      baselineNet: Math.round(Number(base?.avgNet || 0)),
      baselineOrders: Math.round(Number(base?.avgOrders || 0)),
      orders: orders.slice(0, 30),
    };
  }
}
