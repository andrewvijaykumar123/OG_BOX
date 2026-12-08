import { conflict, forbidden, notFound, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId, toIso } from '../kernel/util.js';
import { makeCtx } from '../iam/rbac.js';

/** Plans and their limits. Limits are reported against usage; enforcement is a policy decision for later. */
export const PLANS = {
  starter: { name: 'Starter', outlets: 3, ordersPerMonth: 6000, priceMinor: 249_900 },
  growth: { name: 'Growth', outlets: 15, ordersPerMonth: 60_000, priceMinor: 999_900 },
  enterprise: { name: 'Enterprise', outlets: 500, ordersPerMonth: 5_000_000, priceMinor: 4_999_900 },
};

const SLUG = /^[a-z0-9][a-z0-9-]{2,30}$/;
const onboardSchema = s.obj({
  name: s.str({ min: 2, max: 80 }),
  slug: s.opt(s.str({ re: SLUG })),
  plan: s.opt(s.enum(Object.keys(PLANS))),
  region: s.opt(s.str({ max: 60 })),
  ownerName: s.str({ min: 1, max: 80 }),
  ownerEmail: s.str({ max: 120, re: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }),
  branches: s.arr(
    s.obj({
      name: s.str({ min: 1, max: 80 }),
      code: s.str({ min: 2, max: 4, re: /^[A-Z0-9]+$/ }),
      city: s.str({ min: 1, max: 80 }),
      stateCode: s.opt(s.str({ re: /^\d{2}$/ })),
      latE6: s.opt(s.int({ min: -90_000_000, max: 90_000_000 })),
      lngE6: s.opt(s.int({ min: -180_000_000, max: 180_000_000 })),
    }),
    { max: 200 },
  ),
});

const slugify = (v) =>
  String(v)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);

const view = (r) => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  status: r.status,
  plan: r.plan,
  region: r.region,
  ownerEmail: r.owner_email,
  demo: !!r.demo,
  createdAt: r.created_at,
});

/** Tenant registry (one tenant per restaurant brand) and the suspension gate used by tenant authentication. */
export class Tenants {
  /** @param {any} p platform @param {(a: string, t: string | null, d?: any) => Promise<void>} audit */
  constructor(p, audit) {
    this.p = p;
    this.audit = audit;
    /** @type {Map<string, { ok: boolean, at: number }>} */
    this.cache = new Map();
    /** @type {Map<string, number>} */
    this.pending = new Map();
    this.pendingN = 0;
    /** @type {string | undefined} */
    this.actor = undefined;
    this.flushedAt = p.now();
  }

  /** Throws for suspended tenants. Tenants not in the registry (created before Ayini) stay active. Cached for 10 s. */
  gate = async (tenantId) => {
    const hit = this.cache.get(tenantId);
    if (!hit || this.p.now() - hit.at > 10_000) {
      const row = await this.p.db.first('SELECT status FROM tenants WHERE id = ?', [tenantId]);
      this.cache.set(tenantId, { ok: !row || row.status === 'active', at: this.p.now() });
    }
    if (!this.cache.get(tenantId)?.ok) throw forbidden('This account is suspended. Contact Cornerstone Tech.');
  };

  async list() {
    const rows = await this.p.db.all(
      `SELECT t.*, (SELECT COUNT(*) FROM entities e WHERE e.tenant_id = t.id AND e.kind = 'outlet' AND e.deleted_at IS NULL) AS outlets
       FROM tenants t ORDER BY t.name`,
    );
    return rows.map((r) => ({ ...view(r), outlets: r.outlets }));
  }

  async require(id) {
    const r = await this.p.db.first('SELECT * FROM tenants WHERE id = ?', [id]);
    if (!r) throw notFound('Tenant');
    return r;
  }

  /** Brand, branches and owner invite for a new restaurant brand, in one call. */
  async onboard(input, actor) {
    const d = parse(onboardSchema, input);
    const id = d.slug ?? slugify(d.name);
    if (!SLUG.test(id)) throw validation('Choose a brand slug of 3-31 letters, digits or hyphens');
    if (await this.p.db.first('SELECT 1 AS x FROM tenants WHERE id = ? OR slug = ?', [id, id]))
      throw conflict('A tenant with this slug already exists');
    const plan = d.plan ?? 'growth';
    if (d.branches.length > PLANS[plan].outlets)
      throw validation(`The ${PLANS[plan].name} plan allows ${PLANS[plan].outlets} branches`);
    if (new Set(d.branches.map((b) => b.code)).size !== d.branches.length)
      throw validation('Branch codes must be unique');
    const now = toIso(this.p.now());
    await this.p.db.run(
      'INSERT INTO tenants (id, name, slug, status, plan, region, owner_email, demo, created_at, updated_at) VALUES (?,?,?,?,?,?,?,0,?,?)',
      [id, sanitizeText(d.name, 80), id, 'active', plan, d.region ?? null, d.ownerEmail.toLowerCase(), now, now],
    );
    const owner = makeCtx({
      tenantId: id,
      now: this.p.now,
      actor: { id: `ayini-${actor}`, role: 'owner', outlets: '*' },
    });
    const brand = await this.p.org.createBrand(owner, { name: d.name });
    const outlets = [];
    for (const b of d.branches) {
      const o = await this.p.org.createOutlet(owner, {
        brandId: brand.id,
        name: b.name,
        code: b.code,
        tax: { legalName: d.name, address: b.city, stateCode: b.stateCode ?? '33', inclusive: true, roundOff: true },
        ...(b.latE6 !== undefined && b.lngE6 !== undefined ? { location: { latE6: b.latE6, lngE6: b.lngE6 } } : {}),
      });
      outlets.push({ id: o.id, name: b.name, code: b.code });
    }
    await this.p.org.addStaff(owner, {
      userId: newId('INV', 12).toLowerCase(),
      name: d.ownerName,
      email: d.ownerEmail,
      role: 'owner',
      outlets: [],
      allOutlets: true,
    });
    await this.audit('tenant.onboard', id, { plan, branches: outlets.length, owner: d.ownerEmail });
    return { tenant: view(await this.require(id)), brandId: brand.id, outlets, ownerEmail: d.ownerEmail };
  }

  async setStatus(id, status, reason) {
    if (!['active', 'suspended'].includes(status)) throw validation('Status must be active or suspended');
    const t = await this.require(id);
    if (t.status === status) return view(t);
    await this.p.db.run('UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?', [
      status,
      toIso(this.p.now()),
      id,
    ]);
    this.cache.delete(id);
    await this.audit(status === 'suspended' ? 'tenant.suspend' : 'tenant.reactivate', id, {
      reason: sanitizeText(reason ?? '', 200),
    });
    return view(await this.require(id));
  }

  async setPlan(id, plan) {
    if (!PLANS[plan]) throw validation('Unknown plan');
    const t = await this.require(id);
    await this.p.db.run('UPDATE tenants SET plan = ?, updated_at = ? WHERE id = ?', [plan, toIso(this.p.now()), id]);
    await this.audit('tenant.plan', id, { from: t.plan, to: plan });
    return view(await this.require(id));
  }

  /**
   * Approximate API-call metering: counts accumulate in memory and are written in batches (every 25 calls or 30 s) so
   * the request path pays for a D1 write only occasionally. A recycled Worker instance can lose a few counts.
   */
  async meter(tenantId) {
    this.pending.set(tenantId, (this.pending.get(tenantId) ?? 0) + 1);
    this.pendingN++;
    if (this.pendingN < 25 && this.p.now() - this.flushedAt < 30_000) return;
    await this.flush();
  }

  async flush() {
    const day = toIso(this.p.now()).slice(0, 10);
    const batch = [...this.pending];
    this.pending.clear();
    this.pendingN = 0;
    this.flushedAt = this.p.now();
    await this.p.db.batch(
      batch.map(([tenantId, n]) => ({
        sql: 'INSERT INTO usage_daily (tenant_id, day, api_calls) VALUES (?, ?, ?) ON CONFLICT (tenant_id, day) DO UPDATE SET api_calls = api_calls + excluded.api_calls',
        params: [tenantId, day, n],
      })),
    );
  }

  /** Plan limits against a month's usage for every tenant. @param {string} month YYYY-MM */
  async usage(month) {
    const from = `${month}-01`;
    const to = `${month}-31`;
    const rows = await this.p.db.all(
      `SELECT t.id, t.name, t.plan, t.status,
        COALESCE((SELECT SUM(orders) FROM metrics_daily m WHERE m.tenant_id = t.id AND m.business_date BETWEEN ? AND ?), 0) AS orders,
        COALESCE((SELECT SUM(api_calls) FROM usage_daily u WHERE u.tenant_id = t.id AND u.day BETWEEN ? AND ?), 0) AS api_calls,
        (SELECT COUNT(*) FROM entities e WHERE e.tenant_id = t.id AND e.kind = 'outlet' AND e.deleted_at IS NULL) AS outlets
       FROM tenants t ORDER BY orders DESC`,
      [from, to, from, to],
    );
    return rows.map((r) => {
      const plan = PLANS[r.plan] ?? PLANS.growth;
      return {
        id: r.id,
        name: r.name,
        plan: r.plan,
        status: r.status,
        outlets: r.outlets,
        orders: r.orders,
        apiCalls: r.api_calls,
        outletLimit: plan.outlets,
        orderLimit: plan.ordersPerMonth,
        orderUsageBps: Math.round((r.orders * 10000) / plan.ordersPerMonth),
        mrrMinor: r.status === 'active' ? plan.priceMinor : 0,
      };
    });
  }
}
