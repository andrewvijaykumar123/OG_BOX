import { conflict, validation } from '../kernel/errors.js';
import { divRound } from '../kernel/money.js';
import { parse, s } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { EVENTS } from '../kernel/events.js';
import { requirePerm } from '../iam/rbac.js';
import { BASE_UNITS } from './units.js';

const ingredientSchema = s.obj({
  name: s.str({ min: 1, max: 80 }),
  baseUnit: s.enum(BASE_UNITS),
  conversions: s.opt(s.any()),
  defaultSupplierId: s.opt(s.str({ max: 40 })),
});
const configSchema = s.obj({
  minStock: s.int({ min: 0, max: 1_000_000_000_000 }),
  reorderPoint: s.int({ min: 0, max: 1_000_000_000_000 }),
  reorderQty: s.int({ min: 0, max: 1_000_000_000_000 }),
});

const K = 1_000_000;
export const levelId = (outletId, ingredientId) => `STK-${outletId}-${ingredientId}`;
/** Cost (paise) of `qty` milli-units at `costK` paise per 1000 base units. */
const costAt = (costK, qty) => divRound(costK * qty, K);

/**
 * Stock movements for one outlet staged into a caller's transaction. Each ingredient has a level entity
 * (`onHand`, `value`) that is the compare-and-set serialisation point for concurrent movements, plus an
 * append-only ledger row per movement. Valuation is weighted average.
 */
export class StockBatch {
  constructor(stock, ctx, outletId, policy, levels) {
    this.stock = stock;
    this.ctx = ctx;
    this.outletId = outletId;
    this.policy = policy;
    this.levels = levels; // Map<ingredientId, { entity|null, data }>
    this.rows = [];
    this.events = [];
  }

  #state(ingredientId) {
    const l = this.levels.get(ingredientId);
    if (!l) throw validation('Unknown ingredient in stock batch');
    return l;
  }

  /**
   * @param {{ ingredientId: string, type: string, qty: number, value?: number, ref?: string, reason?: string, capAtZero?: boolean, data?: any }} m
   * qty is signed milli base units. `value` (paise) is required for receipts; issues are costed at the average.
   * @returns {{ qty: number, amount: number, shortfall: number }} what was actually moved
   */
  add(m) {
    const l = this.#state(m.ingredientId);
    const d = l.data;
    let qty = m.qty;
    let shortfall = 0;
    let amount;
    if (!Number.isInteger(qty) || qty === 0) throw validation('Stock quantity must be a non-zero integer');
    if (qty > 0) {
      amount = m.value ?? (d.onHand > 0 ? divRound(d.value * qty, d.onHand) : costAt(d.lastCostK, qty));
      if (!Number.isInteger(amount) || amount < 0) throw validation('Invalid stock value');
      if (m.value !== undefined && ['purchase', 'opening'].includes(m.type) && qty > 0)
        d.lastCostK = divRound(amount * K, qty);
    } else {
      const need = -qty;
      if (d.onHand < need && !this.policy.allowNegativeStock) {
        if (!m.capAtZero)
          throw conflict('Insufficient stock', { ingredientId: m.ingredientId, onHand: d.onHand, needed: need });
        shortfall = need - Math.max(d.onHand, 0);
        qty = -Math.max(d.onHand, 0);
        if (qty === 0) {
          this.rows.push({
            ingredientId: m.ingredientId,
            type: m.type,
            qty: 0,
            amount: 0,
            ref: m.ref,
            shortfall,
            reason: m.reason,
            skipped: true,
          });
          return { qty: 0, amount: 0, shortfall };
        }
      }
      const take = -qty;
      if (d.onHand > 0 && take <= d.onHand) amount = -divRound(d.value * take, d.onHand);
      else amount = -((d.onHand > 0 ? d.value : 0) + costAt(d.lastCostK, take - Math.max(d.onHand, 0)));
    }
    const before = d.onHand;
    d.onHand += qty;
    d.value += amount;
    this.rows.push({
      ingredientId: m.ingredientId,
      type: m.type,
      qty,
      amount,
      ref: m.ref,
      shortfall,
      reason: m.reason,
      data: m.data,
    });
    if (qty < 0 && before > d.reorderPoint && d.onHand <= d.reorderPoint && d.reorderPoint > 0)
      this.events.push({
        ingredientId: m.ingredientId,
        onHand: d.onHand,
        reorderPoint: d.reorderPoint,
        reorderQty: d.reorderQty,
      });
    return { qty, amount, shortfall };
  }

  /** Write level updates, ledger rows and low-stock events into the transaction. */
  stage(tx) {
    for (const [ingredientId, l] of this.levels) {
      if (!this.rows.some((r) => r.ingredientId === ingredientId && !r.skipped)) continue;
      if (l.entity) tx.update(l.entity, l.data);
      else tx.insert('stock_config', l.data, { id: levelId(this.outletId, ingredientId), outletId: this.outletId });
    }
    for (const r of this.rows) {
      if (r.skipped) continue;
      tx.ledger('stock', {
        outletId: this.outletId,
        subject: r.ingredientId,
        qty: r.qty,
        amount: r.amount,
        ref: r.ref,
        data: { type: r.type, reason: r.reason, shortfall: r.shortfall || undefined, ...(r.data ?? {}) },
      });
    }
    for (const e of this.events) tx.event(EVENTS.STOCK_LOW, e, this.outletId);
  }
}

export class Stock {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('../org/org.js').Org} org @param {import('./recipes.js').Recipes} recipes */
  constructor(repo, org, recipes) {
    this.repo = repo;
    this.org = org;
    this.recipes = recipes;
  }

  async saveIngredient(ctx, input) {
    requirePerm(ctx, 'inventory.manage');
    const d = parse(ingredientSchema, input);
    for (const [k, c] of Object.entries(d.conversions ?? {}))
      if (
        !/^[a-z]{2,12}$/.test(k) ||
        !Number.isInteger(c.num) ||
        c.num < 1 ||
        (c.den !== undefined && (!Number.isInteger(c.den) || c.den < 1))
      )
        throw validation(`Invalid conversion ${k}`);
    const tx = this.repo.tx(ctx);
    const e = tx.insert('ingredient', { ...d, status: 'active' }, { id: newId('ING'), audit: 'ingredient.create' });
    await tx.commit();
    return e;
  }

  /** Per-outlet thresholds for low-stock alerts and reorder suggestions. */
  async setConfig(ctx, outletId, ingredientId, input) {
    requirePerm(ctx, 'inventory.manage', outletId);
    await this.repo.require(ctx, 'ingredient', ingredientId);
    const d = parse(configSchema, input);
    const batch = await this.batch(ctx, outletId, [ingredientId]);
    const l = batch.levels.get(ingredientId);
    Object.assign(l.data, d);
    const tx = this.repo.tx(ctx);
    if (l.entity) tx.update(l.entity, l.data, { audit: 'stock.config' });
    else tx.insert('stock_config', l.data, { id: levelId(outletId, ingredientId), outletId, audit: 'stock.config' });
    await tx.commit();
  }

  /** Load levels for the ingredients a batch touches. */
  async batch(ctx, outletId, ingredientIds) {
    const policy = await this.org.policy(ctx, outletId);
    const levels = new Map();
    for (const id of new Set(ingredientIds)) {
      const entity = await this.repo.get(ctx, 'stock_config', levelId(outletId, id));
      if (!entity) await this.repo.require(ctx, 'ingredient', id);
      levels.set(id, {
        entity,
        data: entity
          ? structuredClone(entity.data)
          : { ingredientId: id, onHand: 0, value: 0, lastCostK: 0, minStock: 0, reorderPoint: 0, reorderQty: 0 },
      });
    }
    return new StockBatch(this, ctx, outletId, policy, levels);
  }

  /** Opening stock, wastage, adjustments and other single-ingredient movements. */
  async record(ctx, outletId, { ingredientId, type, qty, value, reason }) {
    const perm = {
      opening: 'inventory.manage',
      purchase: 'purchasing.receive',
      wastage: 'inventory.waste',
      adjustment: 'inventory.adjust',
    }[type];
    if (!perm) throw validation('Unsupported movement type');
    requirePerm(ctx, perm, outletId);
    if (['wastage', 'adjustment'].includes(type) && !reason) throw validation('A reason is required');
    if (type === 'opening' && (!Number.isInteger(value) || qty <= 0))
      throw validation('Opening stock needs a positive quantity and its value');
    const b = await this.batch(ctx, outletId, [ingredientId]);
    b.add({ ingredientId, type, qty, value, reason, ref: `${type}:${ctx.requestId}` });
    const tx = this.repo.tx(ctx);
    b.stage(tx);
    tx.audit(`stock.${type}`, { kind: 'stock_config', id: levelId(outletId, ingredientId), outletId }, null, {
      qty,
      value,
      reason,
    });
    await tx.commit();
  }

  /** Move stock between two outlets at the source's average cost, atomically. */
  async transfer(ctx, fromOutlet, toOutlet, lines) {
    requirePerm(ctx, 'inventory.transfer', fromOutlet);
    requirePerm(ctx, 'inventory.transfer', toOutlet);
    if (fromOutlet === toOutlet) throw validation('Choose two different outlets');
    const ids = lines.map((l) => l.ingredientId);
    const out = await this.batch(ctx, fromOutlet, ids);
    const inn = await this.batch(ctx, toOutlet, ids);
    const ref = `transfer:${newId('TRF', 8)}`;
    for (const l of lines) {
      const moved = out.add({
        ingredientId: l.ingredientId,
        type: 'transfer_out',
        qty: -l.qty,
        ref,
        data: { to: toOutlet },
      });
      inn.add({
        ingredientId: l.ingredientId,
        type: 'transfer_in',
        qty: l.qty,
        value: -moved.amount,
        ref,
        data: { from: fromOutlet },
      });
    }
    const tx = this.repo.tx(ctx);
    out.stage(tx);
    inn.stage(tx);
    await tx.commit();
    return ref;
  }

  /** Physical count: posts variance adjustments and records the closing stock. */
  async count(ctx, outletId, counts) {
    requirePerm(ctx, 'inventory.adjust', outletId);
    const b = await this.batch(
      ctx,
      outletId,
      counts.map((c) => c.ingredientId),
    );
    const variances = [];
    for (const c of counts) {
      const cur = b.levels.get(c.ingredientId).data.onHand;
      const diff = c.counted - cur;
      if (diff !== 0)
        b.add({
          ingredientId: c.ingredientId,
          type: 'adjustment',
          qty: diff,
          reason: 'count variance',
          ref: `count:${ctx.requestId}`,
          data: { counted: c.counted, expected: cur, closing: true },
        });
      variances.push({ ingredientId: c.ingredientId, expected: cur, counted: c.counted, variance: diff });
    }
    const tx = this.repo.tx(ctx);
    b.stage(tx);
    await tx.commit();
    return variances;
  }

  /** Consume (or write off) the ingredients for an order's items. Idempotent per order and kind. */
  async consumeOrder(ctx, outletId, order, type = 'consumption') {
    const needs = new Map();
    const versions = {};
    const unmapped = [];
    for (const l of order.lines) {
      const r = await this.recipes.flatten(ctx, l.itemId, l.qty, [], needs, versions);
      if (!r.found) unmapped.push(l.itemId);
    }
    if (!needs.size) return { consumed: 0, unmapped, shortfall: 0 };
    const b = await this.batch(ctx, outletId, [...needs.keys()]);
    let shortfall = 0;
    for (const [ingredientId, qty] of needs)
      shortfall += b.add({
        ingredientId,
        type,
        qty: -qty,
        ref: order.orderId,
        capAtZero: true,
        data: { orderId: order.orderId, recipes: versions },
      }).shortfall;
    const tx = this.repo.tx(ctx);
    tx.raw({
      sql: 'INSERT INTO unique_keys (tenant_id, scope, key, ref) VALUES (?, ?, ?, ?)',
      params: [ctx.tenantId, 'stock-consume', `${order.orderId}:${type}`, order.orderId],
    });
    b.stage(tx);
    try {
      await tx.commit();
    } catch (e) {
      if (e.code === 'conflict' && e.details?.reason === 'duplicate')
        return { consumed: 0, unmapped, shortfall: 0, duplicate: true };
      throw e;
    }
    return { consumed: needs.size, unmapped, shortfall };
  }

  /** Reject an order that cannot be made from stock when negative stock is not allowed. */
  async guard(ctx, outletId, lines) {
    const policy = await this.org.policy(ctx, outletId);
    if (policy.allowNegativeStock) return;
    const needs = new Map();
    for (const l of lines) await this.recipes.flatten(ctx, l.itemId, l.qty, [], needs);
    for (const [ingredientId, qty] of needs) {
      const lvl = await this.repo.get(ctx, 'stock_config', levelId(outletId, ingredientId));
      if (lvl && lvl.data.onHand < qty)
        throw conflict('Not enough stock to prepare this order', {
          ingredientId,
          onHand: lvl.data.onHand,
          needed: qty,
        });
    }
  }

  async levels(ctx, outletId) {
    requirePerm(ctx, 'inventory.read', outletId);
    const rows = await this.repo.listAll(ctx, 'stock_config', { outletId });
    return rows.map((e) => ({
      ingredientId: e.data.ingredientId,
      onHand: e.data.onHand,
      value: e.data.value,
      avgCostK: e.data.onHand > 0 ? divRound(e.data.value * K, e.data.onHand) : e.data.lastCostK,
      reorderPoint: e.data.reorderPoint,
      minStock: e.data.minStock,
    }));
  }

  /** Low stock and reorder suggestions. */
  async lowStock(ctx, outletId) {
    return (await this.levels(ctx, outletId)).filter((l) => l.reorderPoint > 0 && l.onHand <= l.reorderPoint);
  }

  /** Total inventory value at weighted-average cost. */
  async valuation(ctx, outletId) {
    return (await this.levels(ctx, outletId)).reduce((a, l) => a + l.value, 0);
  }

  /** Theoretical plate cost of a dish at current average costs. */
  async plateCost(ctx, outletId, itemId) {
    const { needs, found } = await this.recipes.flatten(ctx, itemId, 1);
    if (!found) return null;
    const levels = new Map((await this.levels(ctx, outletId)).map((l) => [l.ingredientId, l]));
    let cost = 0;
    for (const [id, qty] of needs) cost += costAt(levels.get(id)?.avgCostK ?? 0, qty);
    return cost;
  }
}
