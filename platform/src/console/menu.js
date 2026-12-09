import { notFound, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId, toIso } from '../kernel/util.js';
import { makeCtx } from '../iam/rbac.js';

const ID = /^[A-Za-z0-9_-]{1,60}$/;
const PRICE = s.int({ min: 0, max: 100_000_000 });
const publishSchema = s.obj({
  changes: s.arr(
    s.obj({
      itemId: s.opt(s.str({ re: ID })),
      price: PRICE,
      item: s.opt(
        s.obj({
          name: s.str({ min: 1, max: 80 }),
          rateBps: s.int({ min: 0, max: 2800 }),
          hsn: s.str({ min: 4, max: 8, re: /^\d{4,8}$/ }),
          station: s.str({ min: 1, max: 30 }),
          veg: s.opt(s.bool()),
        }),
      ),
    }),
    { min: 1, max: 100 },
  ),
  canary: s.opt(s.arr(s.str({ re: ID }), { max: 50 })),
  note: s.opt(s.str({ max: 200 })),
});

/**
 * Central menu and price publishing for a brand. A publication changes prices (or adds items) for every branch, or
 * first for a canary set of branches that can later be promoted to all. The prior state is stored so a publication can be
 * rolled back. Price changes outside the brand price band are refused in `enforce` mode and recorded in `observe` mode.
 */
export class MenuPublisher {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
  }

  #ctx(tenantId, actor) {
    return makeCtx({
      tenantId,
      now: this.p.now,
      actor: { id: `ayini-${actor}`, role: 'owner', outlets: '*', kind: 'system' },
    });
  }

  async overview(tenantId) {
    await this.p.tenants.require(tenantId);
    const ctx = this.#ctx(tenantId, 'view');
    const items = await this.p.repo.listAll(ctx, 'menu_item', { where: { status: 'active' } });
    const outlets = await this.p.repo.listAll(ctx, 'outlet', {});
    const overrides = {};
    for (const o of await this.p.repo.listAll(ctx, 'outlet_override', {}))
      if (o.data.price !== undefined) (overrides[o.outletId] ??= {})[o.data.itemId] = o.data.price;
    const pubs = await this.p.db.all(
      'SELECT id, status, note, changes, canary, created_by, created_at FROM menu_publications WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 20',
      [tenantId],
    );
    return {
      items: items.map((i) => ({ id: i.id, name: i.data.name, price: i.data.price, rateBps: i.data.rateBps })),
      outlets: outlets
        .filter((o) => o.data.status !== 'closed')
        .map((o) => ({ id: o.id, name: o.data.name, code: o.data.code })),
      overrides,
      publications: pubs.map((r) => ({
        id: r.id,
        status: r.status,
        note: r.note,
        changes: JSON.parse(r.changes).length,
        canary: JSON.parse(r.canary),
        createdBy: r.created_by,
        createdAt: r.created_at,
      })),
    };
  }

  async #outletIds(ctx) {
    return (await this.p.repo.listAll(ctx, 'outlet', {})).filter((o) => o.data.status !== 'closed').map((o) => o.id);
  }

  /** Item price an outlet currently charges (its override, else the central price). */
  async #effective(ctx, itemId, outletId) {
    const ov = await this.p.repo.get(ctx, 'outlet_override', `OVR-${outletId}-${itemId}`);
    if (ov?.data.price !== undefined) return ov.data.price;
    return (await this.p.repo.require(ctx, 'menu_item', itemId)).data.price;
  }

  async #apply(ctx, change, outletIds, central) {
    for (const o of outletIds) await this.p.catalog.setOverride(ctx, o, change.itemId, { price: change.price });
    if (central) await this.p.catalog.setPrice(ctx, change.itemId, change.price);
  }

  async publish(tenantId, input, actor) {
    const d = parse(publishSchema, input);
    await this.p.tenants.require(tenantId);
    const ctx = this.#ctx(tenantId, actor);
    const outlets = await this.#outletIds(ctx);
    const canary = d.canary ?? [];
    if (canary.some((o) => !outlets.includes(o))) throw validation('Canary contains unknown branches');
    const before = { items: {}, created: [] };
    const changes = [];
    for (const c of d.changes) {
      let itemId = c.itemId;
      if (!itemId) {
        if (!c.item) throw validation('Each change needs an itemId or a new item');
        itemId = (await this.p.catalog.saveItem(ctx, { ...c.item, price: c.price })).id;
        before.created.push(itemId);
      } else {
        const cur = await this.p.repo.require(ctx, 'menu_item', itemId);
        await this.p.control.guard(ctx, 'price.change', { from: cur.data.price, to: c.price });
        before.items[itemId] = {
          central: cur.data.price,
          outlets: Object.fromEntries(
            await Promise.all(outlets.map(async (o) => [o, await this.#effective(ctx, itemId, o)])),
          ),
        };
      }
      changes.push({ itemId, price: c.price });
    }
    const canaryRun = canary.length > 0;
    for (const c of changes) {
      if (before.created.includes(c.itemId)) {
        // New items in a canary stay unavailable at the other branches until promoted.
        if (canaryRun)
          for (const o of outlets.filter((x) => !canary.includes(x)))
            await this.p.catalog.setOverride(ctx, o, c.itemId, { available: false });
      } else await this.#apply(ctx, c, canaryRun ? canary : outlets, !canaryRun);
    }
    const id = newId('PUB', 8);
    const status = canaryRun ? 'canary' : 'published';
    const ts = toIso(this.p.now());
    await this.p.db.run(
      'INSERT INTO menu_publications (id, tenant_id, status, note, changes, canary, before, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [
        id,
        tenantId,
        status,
        sanitizeText(d.note ?? '', 200),
        JSON.stringify(changes),
        JSON.stringify(canary),
        JSON.stringify(before),
        actor,
        ts,
        ts,
      ],
    );
    const branches = canaryRun ? canary.length : outlets.length;
    await this.p.tenants.audit('menu.publish', tenantId, { id, items: changes.length, status, branches });
    return { id, status, branches };
  }

  async #load(tenantId, id) {
    const r = await this.p.db.first('SELECT * FROM menu_publications WHERE id = ? AND tenant_id = ?', [id, tenantId]);
    if (!r) throw notFound('Publication');
    return { ...r, changes: JSON.parse(r.changes), canary: JSON.parse(r.canary), before: JSON.parse(r.before) };
  }

  /** Roll a canary out to the remaining branches and make the new price central. */
  async promote(tenantId, id, actor) {
    const pub = await this.#load(tenantId, id);
    if (pub.status !== 'canary') throw validation('Only a canary publication can be promoted');
    const ctx = this.#ctx(tenantId, actor);
    const rest = (await this.#outletIds(ctx)).filter((o) => !pub.canary.includes(o));
    for (const c of pub.changes) {
      if (pub.before.created.includes(c.itemId))
        for (const o of rest) await this.p.catalog.setOverride(ctx, o, c.itemId, { available: true });
      else await this.#apply(ctx, c, rest, true);
    }
    await this.p.db.run(`UPDATE menu_publications SET status = 'published', updated_at = ? WHERE id = ?`, [
      toIso(this.p.now()),
      id,
    ]);
    await this.p.tenants.audit('menu.promote', tenantId, { id, branches: rest.length });
    return { id, status: 'published', branches: rest.length };
  }

  /** Restore every price to what it was before the publication; items it created are switched off. */
  async rollback(tenantId, id, actor) {
    const pub = await this.#load(tenantId, id);
    if (!['canary', 'published'].includes(pub.status))
      throw validation(`A ${pub.status} publication cannot be rolled back`);
    const ctx = this.#ctx(tenantId, actor);
    for (const [itemId, b] of Object.entries(pub.before.items)) {
      for (const [o, price] of Object.entries(b.outlets)) await this.p.catalog.setOverride(ctx, o, itemId, { price });
      await this.p.catalog.setPrice(ctx, itemId, b.central);
    }
    for (const itemId of pub.before.created) {
      const item = await this.p.repo.require(ctx, 'menu_item', itemId);
      const tx = this.p.repo.tx(ctx);
      tx.update(item, { status: 'inactive' }, { audit: 'menu.item.update' });
      await tx.commit();
    }
    await this.p.db.run(`UPDATE menu_publications SET status = 'rolled_back', updated_at = ? WHERE id = ?`, [
      toIso(this.p.now()),
      id,
    ]);
    await this.p.tenants.audit('menu.rollback', tenantId, { id });
    return { id, status: 'rolled_back' };
  }
}
