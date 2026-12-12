import { conflict, notFound, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { istDate, newId, toIso } from '../kernel/util.js';
import { makeCtx } from '../iam/rbac.js';
import { PLANS, TRANSITIONS } from './plans.js';

export { PLANS };

const SLUG = /^[a-z0-9][a-z0-9-]{2,30}$/;
const onboardSchema = s.obj({
  name: s.str({ min: 2, max: 80 }),
  slug: s.opt(s.str({ re: SLUG })),
  plan: s.opt(s.enum(Object.keys(PLANS))),
  trialDays: s.opt(s.int({ min: 0, max: 90 })),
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
  trialEndsAt: r.trial_ends_at ?? null,
  stateNote: r.state_note ?? null,
  stateSince: r.state_since ?? null,
  allowed: TRANSITIONS[r.status] ?? [],
});

/** Tenant registry (one tenant per restaurant brand) and the suspension gate used by tenant authentication. */
export class Tenants {
  /** @param {any} p platform @param {(a: string, t: string | null, d?: any, actor?: string) => Promise<void>} audit */
  constructor(p, audit) {
    this.p = p;
    this.audit = audit;
    /** @type {Map<string, number>} */
    this.pending = new Map();
    this.pendingN = 0;
    /** @type {string | undefined} */
    this.actor = undefined;
    this.flushedAt = p.now();
  }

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
    const trial = d.trialDays ? toIso(this.p.now() + d.trialDays * 86_400_000) : null;
    await this.p.db.run(
      'INSERT INTO tenants (id, name, slug, status, plan, region, owner_email, demo, created_at, updated_at, trial_ends_at, state_since) VALUES (?,?,?,?,?,?,?,0,?,?,?,?)',
      [
        id,
        sanitizeText(d.name, 80),
        id,
        trial ? 'trial' : 'active',
        plan,
        d.region ?? null,
        d.ownerEmail.toLowerCase(),
        now,
        now,
        trial,
        now,
      ],
    );
    const owner = makeCtx({
      tenantId: id,
      now: this.p.now,
      actor: { id: `ayini-${actor}`, role: 'owner', outlets: '*', kind: 'system' },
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
    await this.audit('tenant.onboard', id, { plan, branches: outlets.length, owner: d.ownerEmail }, actor);
    return { tenant: view(await this.require(id)), brandId: brand.id, outlets, ownerEmail: d.ownerEmail };
  }

  /** Move a tenant through the lifecycle (see `TRANSITIONS`). `erased` is reached only through `erase`. */
  async setState(id, state, reason, actor = this.actor ?? 'console', note = null) {
    const t = await this.require(id);
    if (t.status === state) return view(t);
    if (state === 'erased' || !TRANSITIONS[t.status]?.includes(state))
      throw validation(`A tenant cannot move from ${t.status} to ${state}`);
    const ts = toIso(this.p.now());
    await this.p.db.run(
      "UPDATE tenants SET status = ?, state_note = ?, state_since = ?, updated_at = ?, trial_ends_at = CASE WHEN ? = 'active' THEN NULL ELSE trial_ends_at END WHERE id = ?",
      [state, note ?? sanitizeText(reason ?? '', 200) ?? null, ts, ts, state, id],
    );
    this.p.control.invalidate(id);
    const action =
      state === 'suspended' ? 'tenant.suspend' : state === 'active' ? 'tenant.reactivate' : `tenant.${state}`;
    await this.audit(action, id, { from: t.status, reason: sanitizeText(reason ?? '', 200), actor }, actor);
    await this.p.control.logForTenant(id, actor, `state.${state}`, { from: t.status });
    return view(await this.require(id));
  }

  async setPlan(id, plan, actor = 'console') {
    if (!PLANS[plan]) throw validation('Unknown plan');
    const t = await this.require(id);
    await this.p.db.run('UPDATE tenants SET plan = ?, updated_at = ? WHERE id = ?', [plan, toIso(this.p.now()), id]);
    this.p.control.invalidate(id);
    await this.audit('tenant.plan', id, { from: t.plan, to: plan }, actor);
    return view(await this.require(id));
  }

  /** Tenant-held data a brand can take with it: configuration, structure, menu, staff roster, rollups and invoices. */
  async exportData(id) {
    const t = await this.require(id);
    const ents = async (kind) =>
      (
        await this.p.db.all(
          'SELECT id, outlet_id, data FROM entities WHERE tenant_id = ? AND kind = ? AND deleted_at IS NULL LIMIT 5000',
          [id, kind],
        )
      ).map((r) => ({
        id: r.id,
        outletId: r.outlet_id,
        ...JSON.parse(r.data),
      }));
    await this.audit('tenant.export', id, {});
    return {
      exportedAt: toIso(this.p.now()),
      tenant: view(t),
      controls: await this.p.control.doc(id),
      outlets: await ents('outlet'),
      menu: await ents('menu_item'),
      staff: (await ents('staff')).map(({ name, role, status, outletId }) => ({ name, role, status, outletId })),
      daily: await this.p.db.all('SELECT * FROM metrics_daily WHERE tenant_id = ? ORDER BY business_date', [id]),
      invoices: await this.p.db.all('SELECT * FROM invoices_platform WHERE tenant_id = ? ORDER BY period', [id]),
    };
  }

  /**
   * Final erasure after the retention window. Deletes the tenant's operational data and analytics; the immutable
   * audit log and ledger rows stay (statutory retention) and the tenant row remains as a tombstone.
   */
  async erase(id, slug, retentionDays = 30, actor = 'console') {
    const t = await this.require(id);
    if (t.status !== 'archived') throw validation('Archive the tenant before erasing it');
    if (slug !== t.slug) throw validation('Type the brand slug to confirm erasure');
    if (this.p.now() - Date.parse(t.state_since ?? t.updated_at) < retentionDays * 86_400_000)
      throw validation(`Archived data is kept for ${retentionDays} days before it can be erased`);
    const tables = ['entities', 'unique_keys', 'counters', 'outbox', 'idempotency_keys'];
    const gone = {};
    for (const tb of tables) {
      const n = (await this.p.db.first(`SELECT COUNT(*) AS n FROM ${tb} WHERE tenant_id = ?`, [id]))?.n ?? 0;
      await this.p.db.run(`DELETE FROM ${tb} WHERE tenant_id = ?`, [id]);
      gone[tb] = n;
    }
    for (const tb of [
      'metrics_daily',
      'usage_daily',
      'alerts',
      'tenant_controls',
      'control_history',
      'policy_events',
      'announcements',
      'menu_publications',
      'support_grants',
      'support_log',
      'playbook_runs',
      'playbooks',
      'console_approvals',
    ])
      await this.p.db.run(`DELETE FROM ${tb} WHERE tenant_id = ?`, [id]);
    await this.p.db.run(
      `UPDATE tenants SET status = 'erased', owner_email = NULL, state_since = ?, updated_at = ? WHERE id = ?`,
      [toIso(this.p.now()), toIso(this.p.now()), id],
    );
    this.p.control.invalidate(id);
    await this.audit('tenant.erase', id, { removed: gone }, actor);
    return { erased: true, removed: gone };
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
    if (!this.pending.size) return;
    const day = istDate(this.p.now());
    const batch = [...this.pending];
    this.pending.clear();
    this.pendingN = 0;
    this.flushedAt = this.p.now();
    try {
      await this.p.db.batch(
        batch.map(([tenantId, n]) => ({
          sql: 'INSERT INTO usage_daily (tenant_id, day, api_calls) VALUES (?, ?, ?) ON CONFLICT (tenant_id, day) DO UPDATE SET api_calls = api_calls + excluded.api_calls',
          params: [tenantId, day, n],
        })),
      );
    } catch (e) {
      for (const [tenantId, n] of batch) {
        this.pending.set(tenantId, (this.pending.get(tenantId) ?? 0) + n);
        this.pendingN += n;
      }
      throw e;
    }
  }

  /** Plan limits against a month's usage for every tenant. @param {string} month YYYY-MM */
  async usage(month) {
    const from = `${month}-01`;
    const to = `${month}-31`;
    const rows = await this.p.db.all(
      `SELECT t.id, t.name, t.plan, t.status,
        COALESCE((SELECT SUM(orders) FROM metrics_daily m WHERE m.tenant_id = t.id AND m.business_date BETWEEN ? AND ?), 0) AS orders,
        COALESCE((SELECT SUM(api_calls) FROM usage_daily u WHERE u.tenant_id = t.id AND u.day BETWEEN ? AND ?), 0) AS api_calls,
        (SELECT COUNT(*) FROM entities e WHERE e.tenant_id = t.id AND e.kind = 'outlet' AND e.deleted_at IS NULL) AS outlets,
        (SELECT overrides FROM tenant_controls tc WHERE tc.tenant_id = t.id) AS ctrl_ov
       FROM tenants t ORDER BY orders DESC`,
      [from, to, from, to],
    );
    return rows.map((r) => {
      const plan = PLANS[r.plan] ?? PLANS.growth;
      let ov = {};
      if (r.ctrl_ov) {
        try {
          ov = JSON.parse(r.ctrl_ov)?.limits ?? {};
        } catch {
          ov = {};
        }
      }
      const outletLimit = ov.outlets ?? plan.outlets;
      const orderLimit = ov.ordersPerMonth ?? plan.ordersPerMonth;
      return {
        id: r.id,
        name: r.name,
        plan: r.plan,
        status: r.status,
        outlets: r.outlets,
        orders: r.orders,
        apiCalls: r.api_calls,
        outletLimit,
        orderLimit,
        orderUsageBps: orderLimit ? Math.round((r.orders * 10000) / orderLimit) : 0,
        mrrMinor: ['active', 'past_due', 'restricted'].includes(r.status) ? plan.priceMinor : 0,
      };
    });
  }
}
