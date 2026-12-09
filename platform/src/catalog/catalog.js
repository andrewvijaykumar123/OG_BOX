import { notFound, validation } from '../kernel/errors.js';
import { parse, s } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';
import { DEFAULT_SLABS } from '../tax/gst.js';

const itemSchema = s.obj({
  name: s.str({ min: 1, max: 80 }),
  categoryId: s.opt(s.str({ max: 40 })),
  brandId: s.opt(s.str({ max: 40 })),
  sku: s.opt(s.str({ max: 40 })),
  price: s.int({ min: 0, max: 100_000_000 }),
  rateBps: s.int({ min: 0, max: 2800 }),
  hsn: s.str({ min: 4, max: 8, re: /^\d{4,8}$/ }),
  station: s.str({ min: 1, max: 30 }),
  veg: s.opt(s.bool()),
  status: s.opt(s.enum(['active', 'inactive'])),
});

const overrideSchema = s.obj({
  price: s.opt(s.int({ min: 0, max: 100_000_000 })),
  rateBps: s.opt(s.int({ min: 0, max: 2800 })),
  available: s.opt(s.bool()),
  hours: s.opt(s.obj({ from: s.str({ re: /^\d{2}:\d{2}$/ }), to: s.str({ re: /^\d{2}:\d{2}$/ }) })),
});

/** Central menu with per-outlet overrides for price, tax, availability and hours. */
export class Catalog {
  /** @param {import('../kernel/repo.js').Repo} repo */
  constructor(repo) {
    this.repo = repo;
    /** @type {((ctx: any, action: string, data: any) => Promise<void>) | undefined} */
    this.guard = undefined;
  }

  /** @param {import('../iam/rbac.js').Ctx} ctx @param {unknown} input */
  async saveItem(ctx, input, id) {
    requirePerm(ctx, 'menu.write');
    const data = { status: 'active', ...parse(itemSchema, input) };
    check(DEFAULT_SLABS.includes(data.rateBps), 'GST rate is not an allowed slab');
    const tx = this.repo.tx(ctx);
    let item;
    if (id) {
      const cur = await this.repo.require(ctx, 'menu_item', id);
      await this.#guardPrice(ctx, cur.data.price, data.price);
      item = tx.update(cur, data, { audit: 'menu.item.update' });
    } else item = tx.insert('menu_item', data, { id: newId('ITM'), audit: 'menu.item.create' });
    await tx.commit();
    return item;
  }

  /** Price-band guard for every price write; only trusted platform-operator contexts (kind 'system') are exempt. */
  async #guardPrice(ctx, from, to) {
    if (ctx.actor.kind === 'system' || to === undefined || to === from) return;
    await this.guard?.(ctx, 'price.change', { from, to });
  }

  /** Change the central price of an item (audited). */
  async setPrice(ctx, itemId, price) {
    requirePerm(ctx, 'menu.write');
    check(Number.isInteger(price) && price >= 0 && price <= 100_000_000, 'Invalid price');
    const cur = await this.repo.require(ctx, 'menu_item', itemId);
    await this.#guardPrice(ctx, cur.data.price, price);
    const tx = this.repo.tx(ctx);
    tx.update(cur, { price }, { audit: 'menu.price.change' });
    await tx.commit();
  }

  /** @param {import('../iam/rbac.js').Ctx} ctx @param {string} outletId @param {string} itemId @param {unknown} input */
  async setOverride(ctx, outletId, itemId, input) {
    requirePerm(ctx, 'menu.write', outletId);
    const item = await this.repo.require(ctx, 'menu_item', itemId);
    const data = { itemId, ...parse(overrideSchema, input) };
    const id = `OVR-${outletId}-${itemId}`;
    const tx = this.repo.tx(ctx);
    const cur = await this.repo.get(ctx, 'outlet_override', id);
    if (data.price !== undefined) await this.#guardPrice(ctx, cur?.data.price ?? item.data.price, data.price);
    if (cur) tx.update(cur, data, { audit: 'menu.override.update' });
    else tx.insert('outlet_override', data, { id, outletId, audit: 'menu.override.create' });
    await tx.commit();
  }

  /** Effective item for an outlet, or throws. Orders always price from here, never from client input. */
  async resolve(ctx, outletId, itemId, atMinute) {
    const item = await this.repo.get(ctx, 'menu_item', itemId);
    if (!item || item.data.status !== 'active') throw notFound('Menu item');
    const ov = await this.repo.get(ctx, 'outlet_override', `OVR-${outletId}-${itemId}`);
    return effective(item, ov, atMinute);
  }

  /** @param {import('../iam/rbac.js').Ctx} ctx @param {string} outletId */
  async menuFor(ctx, outletId, atMinute) {
    const items = await this.repo.listAll(ctx, 'menu_item', { where: { status: 'active' } });
    const ovs = new Map((await this.repo.listAll(ctx, 'outlet_override', { outletId })).map((o) => [o.data.itemId, o]));
    return items.map((i) => effective(i, ovs.get(i.id), atMinute));
  }
}

const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** @param {import('../kernel/repo.js').Entity} item @param {import('../kernel/repo.js').Entity | null | undefined} ov */
export function effective(item, ov, atMinute) {
  const o = ov?.data ?? {};
  let available = o.available !== false;
  if (available && o.hours && atMinute !== undefined) {
    const [a, b] = [toMin(o.hours.from), toMin(o.hours.to)];
    available = a <= b ? atMinute >= a && atMinute < b : atMinute >= a || atMinute < b;
  }
  const d = item.data;
  return {
    id: item.id,
    name: d.name,
    categoryId: d.categoryId ?? null,
    price: o.price ?? d.price,
    rateBps: o.rateBps ?? d.rateBps,
    hsn: d.hsn,
    station: d.station,
    veg: d.veg ?? null,
    available,
    overridden: Boolean(ov),
  };
}

function check(c, m) {
  if (!c) throw validation(m);
}
