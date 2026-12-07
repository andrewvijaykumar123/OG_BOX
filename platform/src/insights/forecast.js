import { validation } from '../kernel/errors.js';
import { requirePerm } from '../iam/rbac.js';

const DAY = 86_400_000;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const stdev = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
export const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/**
 * Forecaster contract: `forecast({ history, dates, uplifts })` returns one row per date with a point estimate and a
 * range (`low`/`high` are roughly the 10th and 90th percentile). `history` is `[{ date, value }]` of daily values.
 */
export class SeasonalForecaster {
  name = 'seasonal_weekday_v1';

  /** @param {{ weeks?: number, z?: number }} [o] */
  constructor(o = /** @type {any} */ ({})) {
    this.weeks = o.weeks ?? 8;
    this.z = o.z ?? 1.2816;
  }

  forecast({ history, dates, uplifts = {} }) {
    const byDate = new Map(history.map((h) => [h.date, h.value]));
    const last = history
      .map((h) => h.date)
      .sort()
      .at(-1);
    const first = history.map((h) => h.date).sort()[0];
    return dates.map((date) => {
      const samples = [];
      if (last)
        for (let w = 1; w <= this.weeks; w++) {
          const d = addDays(date, -7 * w);
          if (d >= first && d <= last) samples.push(byDate.get(d) ?? 0);
        }
      const all = history.map((h) => h.value);
      const base = samples.length >= 2 ? mean(samples) : mean(all);
      const recent = history.slice(-28).map((h) => h.value);
      const prior = history.slice(-56, -28).map((h) => h.value);
      const trend =
        prior.length >= 28 && mean(prior) > 0 ? Math.min(1.3, Math.max(0.7, mean(recent) / mean(prior))) : 1;
      const uplift = uplifts[date] ?? 1;
      const point = base * trend * uplift;
      const spread = (samples.length >= 2 ? stdev(samples) : stdev(all)) * this.z * Math.sqrt(trend * uplift);
      const cv = base > 0 ? stdev(samples) / base : 1;
      const confidence = samples.length >= 6 && cv < 0.25 ? 'high' : samples.length >= 3 && cv < 0.6 ? 'medium' : 'low';
      return {
        date,
        point: Math.max(0, Math.round(point)),
        low: Math.max(0, Math.round(point - spread)),
        high: Math.max(0, Math.round(point + spread)),
        confidence,
        samples: samples.length,
      };
    });
  }
}

/** Calls an external forecasting service (for example a hosted ML model) and validates what comes back. */
export class HttpForecaster {
  name = 'http_forecaster';

  /** @param {{ url: string, token: string, fetch?: typeof fetch }} o */
  constructor(o) {
    this.o = o;
  }

  async forecast({ history, dates, uplifts }) {
    const res = await (this.o.fetch ?? fetch)(this.o.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.o.token}` },
      body: JSON.stringify({ history, dates, uplifts }),
    });
    if (!res.ok) throw new Error(`forecast service responded ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length !== dates.length)
      throw validation('Forecast service returned the wrong number of rows');
    return rows.map((r, i) => {
      if (
        r.date !== dates[i] ||
        ![r.point, r.low, r.high].every((n) => Number.isFinite(n) && n >= 0) ||
        r.low > r.point ||
        r.point > r.high
      )
        throw validation('Forecast service returned an invalid row');
      return {
        date: r.date,
        point: Math.round(r.point),
        low: Math.round(r.low),
        high: Math.round(r.high),
        confidence: ['high', 'medium', 'low'].includes(r.confidence) ? r.confidence : 'low',
        samples: r.samples ?? 0,
      };
    });
  }
}

/** Mean absolute percentage error over the last `folds` days, forecasting each day from the history before it. */
export function backtest(forecaster, history, folds = 14) {
  const h = [...history].sort((a, b) => a.date.localeCompare(b.date));
  let err = 0;
  let n = 0;
  for (let i = Math.max(14, h.length - folds); i < h.length; i++) {
    const [row] = forecaster.forecast({ history: h.slice(0, i), dates: [h[i].date] });
    if (h[i].value > 0) {
      err += Math.abs(row.point - h[i].value) / h[i].value;
      n++;
    }
  }
  return n ? err / n : null;
}

const CONF_RANK = { low: 0, medium: 1, high: 2 };
const worst = (a, b) => (CONF_RANK[a] <= CONF_RANK[b] ? a : b);

/** Demand forecasts per dish and ingredient reorder recommendations, with ranges, confidence and evidence. */
export class Planning {
  /**
   * @param {import('../kernel/repo.js').Repo} repo @param {import('../inventory/recipes.js').Recipes} recipes @param {import('../inventory/stock.js').Stock} stock
   * @param {{ forecaster?: { name: string, forecast: Function }, eventUplift?: number, promoUplift?: number }} [o]
   */
  constructor(repo, recipes, stock, o = /** @type {any} */ ({})) {
    this.repo = repo;
    this.recipes = recipes;
    this.stock = stock;
    this.forecaster = o.forecaster ?? new SeasonalForecaster();
    this.eventUplift = o.eventUplift ?? 1.25;
    this.promoUplift = o.promoUplift ?? 1.1;
  }

  /** Date features: confirmed event bookings and active promotions raise expected demand. */
  async uplifts(ctx, outletId, dates) {
    const out = {};
    const events = await this.repo.listAll(ctx, 'event_booking', { outletId, where: { status: 'confirmed' } });
    const promos = (await this.repo.listAll(ctx, 'coupon', { where: { status: 'active' } })).filter(
      (c) => c.data.auto || c.data.type === 'happy_hour',
    );
    for (const d of dates) {
      let u = 1;
      if (events.some((e) => e.data.date === d)) u *= this.eventUplift;
      if (
        promos.some(
          (c) =>
            d >= c.data.validFrom &&
            d <= c.data.validTo &&
            (c.data.outlets.includes('*') || c.data.outlets.includes(outletId)),
        )
      )
        u *= this.promoUplift;
      if (u !== 1) out[d] = u;
    }
    return out;
  }

  /** Daily units sold per item for the lookback window (zero-filled). */
  async #history(ctx, outletId, today, lookbackDays) {
    const from = addDays(today, -lookbackDays);
    const orders = await this.repo.listAll(ctx, 'order', {
      outletId,
      where: { status: 'completed', businessDate: { gte: from, lte: addDays(today, -1) } },
    });
    const perItem = new Map();
    for (const o of orders)
      for (const l of o.data.lines) {
        if (l.state === 'void') continue;
        const m = perItem.get(l.itemId) ?? new Map();
        m.set(o.data.businessDate, (m.get(o.data.businessDate) ?? 0) + l.qty);
        perItem.set(l.itemId, m);
      }
    const days = Array.from({ length: lookbackDays }, (_, i) => addDays(from, i));
    return { days, perItem, orders: orders.length, from, to: addDays(today, -1) };
  }

  /** Expected units per dish for the next `horizonDays`, with ranges. */
  async demand(ctx, outletId, { today, horizonDays = 7, lookbackDays = 56 }) {
    requirePerm(ctx, 'reports.read', outletId);
    const h = await this.#history(ctx, outletId, today, lookbackDays);
    const dates = Array.from({ length: horizonDays }, (_, i) => addDays(today, i));
    const uplifts = await this.uplifts(ctx, outletId, dates);
    const items = [];
    for (const [itemId, m] of h.perItem) {
      const history = h.days.map((date) => ({ date, value: m.get(date) ?? 0 }));
      const rows = this.forecaster.forecast({ history, dates, uplifts });
      items.push({
        itemId,
        daily: rows,
        total: {
          point: rows.reduce((a, r) => a + r.point, 0),
          low: rows.reduce((a, r) => a + r.low, 0),
          high: rows.reduce((a, r) => a + r.high, 0),
        },
        confidence: rows.map((r) => r.confidence).reduce(worst, 'high'),
      });
    }
    return {
      outletId,
      model: this.forecaster.name,
      evidence: { source: 'completed orders', from: h.from, to: h.to, orders: h.orders, lookbackDays },
      assumptions: { uplifts },
      items,
    };
  }

  /**
   * Ingredient requirements for the horizon from the dish demand and recipes, compared with stock on hand and open
   * purchase orders. Recommendations are advisory: nothing is ordered without a person creating the purchase order.
   */
  async reorderRecommendations(ctx, outletId, opts) {
    requirePerm(ctx, 'purchasing.read', outletId);
    const dem = await this.demand(ctx, outletId, opts);
    const need = new Map();
    const unmapped = [];
    for (const it of dem.items) {
      for (const [k, key] of [
        ['point', 'point'],
        ['low', 'low'],
        ['high', 'high'],
      ]) {
        const { needs, found } = await this.recipes.flatten(ctx, it.itemId, it.total[key]);
        if (!found) {
          if (k === 'point') unmapped.push(it.itemId);
          continue;
        }
        for (const [ing, qty] of needs) {
          const n = need.get(ing) ?? { point: 0, low: 0, high: 0, confidence: 'high' };
          n[key] += qty;
          if (k === 'point') n.confidence = worst(n.confidence, it.confidence);
          need.set(ing, n);
        }
      }
    }
    const levels = new Map((await this.stock.levels(ctx, outletId)).map((l) => [l.ingredientId, l]));
    const open = new Map();
    for (const po of await this.repo.listAll(ctx, 'purchase_order', {
      outletId,
      where: { status: ['sent', 'partial'] },
    }))
      for (const l of po.data.lines)
        open.set(l.ingredientId, (open.get(l.ingredientId) ?? 0) + Math.max(0, l.qty - l.received));
    const recs = [];
    for (const [ingredientId, n] of need) {
      const onHand = levels.get(ingredientId)?.onHand ?? 0;
      const onOrder = open.get(ingredientId) ?? 0;
      const gap = (x) => Math.max(0, x - onHand - onOrder);
      if (gap(n.high) === 0) continue;
      recs.push({
        ingredientId,
        onHand,
        onOrder,
        expectedNeed: n.point,
        needRange: { low: n.low, high: n.high },
        recommendedQty: gap(n.point),
        safetyQty: gap(n.high),
        confidence: n.confidence,
      });
    }
    return {
      outletId,
      horizonDays: opts.horizonDays ?? 7,
      model: dem.model,
      evidence: dem.evidence,
      uncertainty:
        'Quantities are expected values; the range reflects the 10th-90th percentile of recent weekday demand.',
      unmappedItems: unmapped,
      recommendations: recs.sort((a, b) => b.safetyQty - a.safetyQty),
    };
  }
}
