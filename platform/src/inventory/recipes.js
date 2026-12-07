import { validation } from '../kernel/errors.js';
import { divRound } from '../kernel/money.js';
import { parse, s } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';

const compSchema = s.obj({
  ingredientId: s.opt(s.str({ max: 40 })),
  subRecipe: s.opt(s.str({ max: 40, re: /^[a-z0-9-]+$/ })),
  qty: s.int({ min: 1, max: 1_000_000_000 }),
  yieldBps: s.opt(s.int({ min: 1, max: 10000 })),
});
const recipeSchema = s.obj({
  itemId: s.opt(s.str({ max: 40 })),
  subKey: s.opt(s.str({ max: 40, re: /^[a-z0-9-]+$/ })),
  name: s.str({ min: 1, max: 80 }),
  yieldQty: s.opt(s.int({ min: 1, max: 1_000_000_000 })),
  components: s.arr(compSchema, { min: 1, max: 60 }),
});

const MAX_DEPTH = 5;

/** Recipes (bill of materials) with sub-recipes, yield percentages and versioning. */
export class Recipes {
  /** @param {import('../kernel/repo.js').Repo} repo */
  constructor(repo) {
    this.repo = repo;
  }

  /** Save a new version of a dish recipe (`itemId`) or a sub-recipe (`subKey`); the previous version is archived. */
  async save(ctx, input) {
    requirePerm(ctx, 'inventory.recipes');
    const d = parse(recipeSchema, input);
    if (!!d.itemId === !!d.subKey) throw validation('Provide exactly one of itemId or subKey');
    for (const c of d.components)
      if (!!c.ingredientId === !!c.subRecipe) throw validation('Each component needs an ingredientId or a subRecipe');
    const key = d.itemId ?? `sub:${d.subKey}`;
    if (d.itemId) await this.repo.require(ctx, 'menu_item', d.itemId);
    for (const c of d.components) {
      if (c.ingredientId) await this.repo.require(ctx, 'ingredient', c.ingredientId);
      else if (!(await this.active(ctx, `sub:${c.subRecipe}`))) throw validation(`Unknown sub-recipe ${c.subRecipe}`);
      else if (`sub:${c.subRecipe}` === key || (await this.#reaches(ctx, `sub:${c.subRecipe}`, key, 0)))
        throw validation('Recipe would contain itself');
    }
    const prev = await this.active(ctx, key);
    const tx = this.repo.tx(ctx);
    if (prev)
      tx.update(
        prev,
        { status: 'archived', archivedAt: new Date(ctx.now()).toISOString() },
        { audit: 'recipe.archive' },
      );
    const e = tx.insert(
      'recipe',
      {
        itemId: key,
        kind: d.itemId ? 'item' : 'sub',
        name: d.name,
        version: (prev?.data.version ?? 0) + 1,
        status: 'active',
        yieldQty: d.yieldQty ?? 1,
        components: d.components,
      },
      { id: newId('RCP'), audit: 'recipe.save' },
    );
    await tx.commit();
    return e;
  }

  async active(ctx, key) {
    return (
      (await this.repo.list(ctx, 'recipe', { where: { itemId: key, status: 'active' }, limit: 1 })).items[0] ?? null
    );
  }

  /** True when `from` (transitively) uses the sub-recipe `target`. */
  async #reaches(ctx, from, target, depth) {
    if (depth > MAX_DEPTH) return true;
    const r = await this.active(ctx, from);
    for (const c of r?.data.components ?? []) {
      if (!c.subRecipe) continue;
      const next = `sub:${c.subRecipe}`;
      if (next === target || (await this.#reaches(ctx, next, target, depth + 1))) return true;
    }
    return false;
  }

  /**
   * Ingredient needs for `qty` portions of a dish (or `qty` milli-units of a sub-recipe), with sub-recipes expanded
   * and yield losses applied. Returns Map<ingredientId, milli base units> and the versions used.
   */
  async flatten(ctx, key, qty, trail = [], out = new Map(), versions = {}) {
    if (trail.length >= MAX_DEPTH || trail.includes(key)) throw validation('Sub-recipe nesting is too deep or cyclic');
    const r = await this.active(ctx, key);
    if (!r) return { needs: out, versions, found: false };
    versions[key] = r.data.version;
    for (const c of r.data.components) {
      const amount = divRound(c.qty * qty, r.data.yieldQty);
      if (c.ingredientId)
        out.set(c.ingredientId, (out.get(c.ingredientId) ?? 0) + divRound(amount * 10000, c.yieldBps ?? 10000));
      else await this.flatten(ctx, `sub:${c.subRecipe}`, amount, [...trail, key], out, versions);
    }
    return { needs: out, versions, found: true };
  }
}
