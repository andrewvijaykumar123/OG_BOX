import { AppError, forbidden, notFound, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { istDate, newId, toIso } from '../kernel/util.js';
import { BLOCKED_STATES, CHANNELS, FEATURES, PAY_MODES, PLANS } from './plans.js';

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const MODE = s.enum(['off', 'observe', 'enforce']);
const HHMM = s.str({ re: /^([01]\d|2[0-3]):[0-5]\d$/ });
const rule = (shape) => s.obj({ mode: MODE, ...shape });

const policiesSchema = s.obj({
  maxDiscountBps: s.opt(rule({ value: s.int({ min: 0, max: 10_000 }) })),
  maxRefundMinor: s.opt(rule({ value: s.int({ min: 0, max: 100_000_000 }) })),
  priceBandBps: s.opt(rule({ value: s.int({ min: 0, max: 100_000 }) })),
  channels: s.opt(rule({ value: s.arr(s.enum(CHANNELS), { max: 4 }) })),
  paymentModes: s.opt(rule({ value: s.arr(s.enum(PAY_MODES), { max: 8 }) })),
  hours: s.opt(rule({ from: HHMM, to: HHMM })),
});
const overridesSchema = s.obj({
  features: s.opt(
    s.obj({ add: s.opt(s.arr(s.enum(FEATURES), { max: 20 })), remove: s.opt(s.arr(s.enum(FEATURES), { max: 20 })) }),
  ),
  limits: s.opt(
    s.obj({
      outlets: s.opt(s.int({ min: 0, max: 5000 })),
      staff: s.opt(s.int({ min: 0, max: 100_000 })),
      ordersPerMonth: s.opt(s.int({ min: 0, max: 100_000_000 })),
      apiPerDay: s.opt(s.int({ min: 0, max: 100_000_000 })),
    }),
  ),
  graceBps: s.opt(s.int({ min: 0, max: 10_000 })),
});
const securitySchema = s.obj({
  ipAllow: s.opt(s.arr(s.str({ max: 45, re: /^[0-9a-fA-F:.]+(\/\d{1,3})?$/ }), { max: 50 })),
  apiKeyMaxAgeDays: s.opt(s.int({ min: 0, max: 730 })),
  mfaRoles: s.opt(s.arr(s.str({ max: 20, re: /^[a-z_]+$/ }), { max: 12 })),
  sessionHours: s.opt(s.int({ min: 1, max: 72 })),
});
const killSchema = s.obj({
  features: s.opt(s.arr(s.enum(FEATURES), { max: 20 })),
  channels: s.opt(s.arr(s.enum(CHANNELS), { max: 4 })),
});
const FLAG = /^[a-z][a-z0-9_.-]{0,40}$/;

/** Validates the free-form config section (flags and values are maps, which the declarative validator cannot express). */
function parseConfig(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw validation('config must be an object');
  for (const k of Object.keys(v))
    if (!['flags', 'values', 'kill', 'branches'].includes(k)) throw validation(`config.${k} is not allowed`);
  const flags = (o, path) => {
    const out = {};
    const keys = Object.keys(o ?? {});
    if (keys.length > 50) throw validation(`${path} has too many entries`);
    for (const k of keys) {
      if (!FLAG.test(k)) throw validation(`${path}.${k} is not a valid flag name`);
      if (typeof o[k] !== 'boolean') throw validation(`${path}.${k} must be true or false`);
      out[k] = o[k];
    }
    return out;
  };
  const out = {
    flags: flags(v.flags, 'config.flags'),
    values: {},
    kill: parse(killSchema, v.kill ?? {}),
    branches: {},
  };
  const vals = Object.entries(v.values ?? {});
  if (vals.length > 50) throw validation('config.values has too many entries');
  for (const [k, x] of vals) {
    if (!FLAG.test(k)) throw validation(`config.values.${k} is not a valid name`);
    if (typeof x !== 'string' && typeof x !== 'number') throw validation(`config.values.${k} must be text or a number`);
    out.values[k] = typeof x === 'number' ? x : sanitizeText(x, 120);
  }
  const br = Object.entries(v.branches ?? {});
  if (br.length > 500) throw validation('config.branches has too many entries');
  for (const [id, b] of br) {
    if (!ID.test(id)) throw validation('config.branches has an invalid branch id');
    out.branches[id] = {
      flags: flags(b?.flags, `config.branches.${id}.flags`),
      kill: parse(s.obj({ channels: s.opt(s.arr(s.enum(CHANNELS), { max: 4 })) }), b?.kill ?? {}),
    };
  }
  return out;
}

const EMPTY = () => ({ overrides: {}, policies: {}, config: {}, security: {}, disabledOutlets: [] });
const SECTIONS = {
  overrides: (v) => parse(overridesSchema, v),
  policies: (v) => parse(policiesSchema, v),
  config: parseConfig,
  security: (v) => parse(securitySchema, v),
  disabledOutlets: (v) => parse(s.arr(s.str({ re: ID }), { max: 500 }), v),
};

const READ_ONLY_STATES = new Set(['restricted']);

/** Entitlements for a plan after per-tenant overrides. */
export function effectiveEntitlements(planKey, ov = {}) {
  const plan = PLANS[planKey] ?? PLANS.growth;
  const features = new Set(plan.features);
  for (const f of ov.features?.add ?? []) features.add(f);
  for (const f of ov.features?.remove ?? []) features.delete(f);
  const limits = {
    outlets: plan.outlets,
    staff: plan.staff,
    ordersPerMonth: plan.ordersPerMonth,
    apiPerDay: plan.apiPerDay,
    ...ov.limits,
  };
  return { features, limits, graceBps: ov.graceBps ?? 2000 };
}

/** @type {[RegExp, string][]} */
const ROUTE_FEATURES = [
  [/^\/v1\/outlets\/[^/]+\/kitchen/, 'kitchen'],
  [/^\/v1\/outlets\/[^/]+\/reports\//, 'reports'],
  [/^\/v1\/exports\//, 'exports'],
  [/^\/v1\/sync\//, 'sync'],
  [/^\/v1\/ai\//, 'assistant'],
  [/^\/v1\/outlets\/[^/]+\/(shifts|menu|orders)/, 'pos'],
];
const WRITE_EXEMPT = /^\/v1\/auth\//;

const ipv4 = (a) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(a) ? a.split('.').reduce((n, x) => n * 256 + Number(x), 0) : null);
/** Exact match, or IPv4 CIDR. */
export function ipAllowed(ip, list) {
  for (const entry of list) {
    if (entry.toLowerCase() === String(ip).toLowerCase()) return true;
    const [base, bits] = entry.split('/');
    const [a, b] = [ipv4(ip), ipv4(base)];
    if (bits && a !== null && b !== null && Number(bits) <= 32) {
      const size = 2 ** (32 - Number(bits));
      if (Math.floor(a / size) === Math.floor(b / size)) return true;
    }
  }
  return false;
}

/**
 * Control plane for tenant businesses. Ayini publishes policy (lifecycle, entitlements, quotas, guardrails, remote
 * config, security rules); the data plane enforces it at two choke points: the HTTP router (`admit`) and the business
 * operations (`guard`). Both read one cached snapshot per tenant, so enforcement costs no extra query on a warm path.
 * Tenants missing from the registry are never restricted.
 */
export class Control {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
    /** @type {Map<string, { at: number, v: any }>} */
    this.cache = new Map();
    /** @type {Map<string, { at: number, orders: number, api: number }>} */
    this.use = new Map();
    /** @type {Map<string, number>} */
    this.events = new Map();
  }

  invalidate(tenantId) {
    this.cache.delete(tenantId);
    this.use.delete(tenantId);
  }

  async doc(tenantId) {
    const r = await this.p.db.first('SELECT * FROM tenant_controls WHERE tenant_id = ?', [tenantId]);
    if (!r) return { version: 0, ...EMPTY(), updatedAt: null, updatedBy: null };
    return {
      version: r.version,
      overrides: JSON.parse(r.overrides),
      policies: JSON.parse(r.policies),
      config: JSON.parse(r.config),
      security: JSON.parse(r.security),
      disabledOutlets: JSON.parse(r.disabled_outlets),
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
    };
  }

  /** Everything the data plane needs for one tenant. Cached for 10 s. */
  async snapshot(tenantId) {
    const hit = this.cache.get(tenantId);
    const t = this.p.now();
    if (hit && t - hit.at < 10_000) return hit.v;
    const row = await this.p.db.first('SELECT status, plan, trial_ends_at FROM tenants WHERE id = ?', [tenantId]);
    let v = { registered: false };
    if (row) {
      const d = await this.doc(tenantId);
      const maint = await this.p.db.first(
        `SELECT 1 AS x FROM announcements WHERE kind = 'maintenance' AND blocks_writes = 1 AND cancelled = 0
           AND starts_at <= ? AND ends_at > ? AND tenant_id IN (?, '*') LIMIT 1`,
        [toIso(t), toIso(t), tenantId],
      );
      const e = effectiveEntitlements(row.plan, d.overrides);
      v = {
        registered: true,
        status: row.status,
        plan: row.plan,
        doc: d,
        ...e,
        killFeatures: new Set(d.config.kill?.features ?? []),
        killChannels: new Set(d.config.kill?.channels ?? []),
        disabled: new Set(d.disabledOutlets),
        maintenance: !!maint,
      };
    }
    this.cache.set(tenantId, { at: t, v });
    if (this.cache.size > 500) this.cache.clear();
    return v;
  }

  /** Throws for suspended, archived or erased tenants (used by tenant sign-in and API-key authentication). */
  gate = async (tenantId) => {
    const sn = await this.snapshot(tenantId);
    if (sn.registered && BLOCKED_STATES.has(sn.status))
      throw forbidden('This account is suspended. Contact Cornerstone Tech.');
  };

  async securityFor(tenantId) {
    const sn = await this.snapshot(tenantId);
    return sn.registered ? sn.doc.security : {};
  }

  #writable(sn, why = 'write') {
    if (READ_ONLY_STATES.has(sn.status))
      throw new AppError('read_only', 403, 'This account is read-only. Contact Cornerstone Tech to restore access.', {
        why,
      });
    if (sn.maintenance)
      throw new AppError('maintenance', 503, 'Scheduled maintenance is in progress; changes are paused.', { why });
  }

  /** Router choke point: network rules, feature entitlements, kill switches, read-only mode, quotas. */
  async admit(ctx, { method, path, ip, viaKey, outletId }) {
    const sn = await this.snapshot(ctx.tenantId);
    if (!sn.registered) return;
    const ipAllow = sn.doc.security.ipAllow ?? [];
    if (ipAllow.length && !ipAllowed(ip, ipAllow))
      throw forbidden('Access from this network is not allowed for this account');
    const needs = [ROUTE_FEATURES.find(([re]) => re.test(path))?.[1], viaKey ? 'api' : null].filter(Boolean);
    for (const f of needs) {
      if (sn.killFeatures.has(f)) throw new AppError('feature_disabled', 503, 'This feature is temporarily disabled');
      if (!sn.features.has(f))
        throw new AppError('feature_not_in_plan', 403, 'This feature is not included in your plan', { feature: f });
    }
    if (method !== 'GET' && !WRITE_EXEMPT.test(path)) {
      this.#writable(sn);
      if (outletId && sn.disabled.has(outletId))
        throw new AppError('outlet_suspended', 403, 'This branch is suspended. Contact Cornerstone Tech.');
    }
    if (viaKey) {
      const u = await this.#usage(ctx.tenantId);
      const pending = this.p.tenants.pending.get(ctx.tenantId) ?? 0;
      if (this.#over(sn.limits.apiPerDay, u.api + pending, sn.graceBps))
        throw new AppError('quota_exceeded', 429, 'Daily API quota exhausted for your plan');
    }
  }

  /** API keys older than the tenant's configured maximum age are refused. */
  async checkKey(tenantId, key) {
    const sn = await this.snapshot(tenantId);
    const max = sn.registered ? (sn.doc.security.apiKeyMaxAgeDays ?? 0) : 0;
    if (max && this.p.now() - Date.parse(key.createdAt) > max * 86_400_000)
      throw forbidden('This API key has expired; create a new one');
  }

  #over(limit, used, graceBps) {
    return limit > 0 ? used >= Math.ceil(limit * (1 + graceBps / 10_000)) : false;
  }

  async #usage(tenantId) {
    const t = this.p.now();
    const hit = this.use.get(tenantId);
    if (hit && t - hit.at < 60_000) return hit;
    const day = toIso(t).slice(0, 10);
    const month = day.slice(0, 7);
    const o = await this.p.db.first(
      'SELECT COALESCE(SUM(orders), 0) AS n FROM metrics_daily WHERE tenant_id = ? AND business_date BETWEEN ? AND ?',
      [tenantId, `${month}-01`, `${month}-31`],
    );
    const a = await this.p.db.first('SELECT api_calls AS n FROM usage_daily WHERE tenant_id = ? AND day = ?', [
      tenantId,
      day,
    ]);
    const v = { at: t, orders: o?.n ?? 0, api: a?.n ?? 0 };
    this.use.set(tenantId, v);
    if (this.use.size > 500) this.use.clear();
    return v;
  }

  /**
   * Business-operation checks. Rules in `observe` mode record a breach and alert; rules in `enforce` mode also refuse
   * the operation. Quotas stop only after the grace allowance, and warn beyond the plan limit.
   */
  async guard(ctx, action, d = {}) {
    const sn = await this.snapshot(ctx.tenantId);
    if (!sn.registered) return;
    const pol = sn.doc.policies;
    const check = async (name, bad, message, detail) => {
      const r = pol[name];
      if (r && r.mode !== 'off' && bad(r)) await this.#breach(ctx, name, r.mode, message, detail, d.outletId);
    };
    if (action === 'order.create') {
      this.#writable(sn, 'order');
      if (d.outletId && sn.disabled.has(d.outletId))
        throw new AppError('outlet_suspended', 403, 'This branch is suspended. Contact Cornerstone Tech.');
      if (sn.killChannels.has(d.channel) || sn.doc.config.branches?.[d.outletId]?.kill?.channels?.includes(d.channel))
        throw new AppError('channel_disabled', 503, `${d.channel} orders are temporarily disabled`);
      if (d.channel === 'deliver' && !sn.features.has('delivery'))
        throw new AppError('feature_not_in_plan', 403, 'Delivery is not included in your plan');
      await check(
        'channels',
        (r) => !r.value.includes(d.channel),
        `Channel ${d.channel} is not allowed by brand policy`,
        {
          channel: d.channel,
        },
      );
      await check(
        'hours',
        (r) => {
          const m = d.minute;
          const [a, b] = [
            Number(r.from.slice(0, 2)) * 60 + Number(r.from.slice(3)),
            Number(r.to.slice(0, 2)) * 60 + Number(r.to.slice(3)),
          ];
          return a <= b ? m < a || m >= b : m < a && m >= b;
        },
        'Orders are outside the brand operating hours',
        { minute: d.minute },
      );
      const u = await this.#usage(ctx.tenantId);
      if (this.#over(sn.limits.ordersPerMonth, u.orders, sn.graceBps))
        throw new AppError('quota_exceeded', 402, 'Monthly order quota exhausted; upgrade your plan', {
          used: u.orders,
          limit: sn.limits.ordersPerMonth,
        });
      if (sn.limits.ordersPerMonth > 0 && u.orders >= sn.limits.ordersPerMonth)
        await this.#note(
          ctx.tenantId,
          'quota_orders',
          'warning',
          `Monthly order limit reached (${u.orders}/${sn.limits.ordersPerMonth})`,
          d.outletId,
        );
    } else if (action === 'discount.apply') {
      await check('maxDiscountBps', (r) => d.bps > r.value, `Discount ${d.bps / 100}% exceeds the brand cap`, {
        bps: d.bps,
      });
    } else if (action === 'refund.request') {
      await check('maxRefundMinor', (r) => d.amount > r.value, 'Refund exceeds the brand limit', { amount: d.amount });
    } else if (action === 'payment.take') {
      this.#writable(sn, 'payment');
      await check(
        'paymentModes',
        (r) => !r.value.includes(d.method),
        `Payment mode ${d.method} is not allowed by brand policy`,
        {
          method: d.method,
        },
      );
    } else if (action === 'price.change') {
      if (d.from > 0)
        await check(
          'priceBandBps',
          (r) => (Math.abs(d.to - d.from) * 10_000) / d.from > r.value,
          'Price change is outside the brand price band',
          { from: d.from, to: d.to },
        );
    } else if (action === 'outlet.create' || action === 'staff.add') {
      this.#writable(sn, action);
      const kind = action === 'outlet.create' ? 'outlet' : 'staff';
      const limit = sn.limits[kind === 'outlet' ? 'outlets' : 'staff'];
      const n = (
        await this.p.db.first(
          `SELECT COUNT(*) AS n FROM entities WHERE tenant_id = ? AND kind = ? AND deleted_at IS NULL`,
          [ctx.tenantId, kind],
        )
      )?.n;
      if (limit > 0 && n >= limit)
        throw new AppError(
          'quota_exceeded',
          402,
          `Your plan allows ${limit} ${kind === 'outlet' ? 'branches' : 'staff'}`,
          {
            limit,
          },
        );
    }
  }

  async #note(tenantId, kind, severity, message, outletId = '', detail = {}) {
    const day = istDate(this.p.now());
    await this.p.db
      .run(
        'INSERT OR IGNORE INTO alerts (id, tenant_id, outlet_id, kind, severity, day, message, data, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [
          newId('ALT', 10),
          tenantId,
          outletId ?? '',
          kind,
          severity,
          day,
          message,
          JSON.stringify(detail),
          toIso(this.p.now()),
        ],
      )
      .catch(() => undefined);
  }

  async #breach(ctx, name, mode, message, detail, outletId = '') {
    const day = istDate(this.p.now());
    const key = `${ctx.tenantId}:${name}:${day}`;
    const n = (this.events.get(key) ?? 0) + 1;
    this.events.set(key, n);
    if (this.events.size > 2000) this.events.clear();
    if (n <= 25) {
      await this.p.db
        .run('INSERT INTO policy_events (tenant_id, outlet_id, rule, mode, detail, ts) VALUES (?,?,?,?,?,?)', [
          ctx.tenantId,
          outletId ?? '',
          name,
          mode,
          JSON.stringify({ ...detail, actor: ctx.actor?.id }),
          toIso(this.p.now()),
        ])
        .catch(() => undefined);
      await this.#note(
        ctx.tenantId,
        `policy_${name}`,
        mode === 'enforce' ? 'warning' : 'info',
        `${message} (${mode})`,
        outletId,
        detail,
      );
    }
    if (mode === 'enforce') throw new AppError('policy_violation', 422, message, { rule: name });
  }

  // ---- control documents ----

  /** Replace the sections in `patch` (each section is validated and replaced whole); keeps a versioned history. */
  async update(tenantId, patch, { actor, reason }) {
    await this.p.tenants.require(tenantId);
    const keys = Object.keys(patch ?? {});
    if (!keys.length) throw validation('Nothing to change');
    const cur = await this.doc(tenantId);
    const next = { ...cur };
    for (const k of keys) {
      if (!SECTIONS[k]) throw validation(`${k} is not a control section`);
      next[k] = SECTIONS[k](patch[k]);
    }
    return this.#save(tenantId, next, cur.version + 1, actor, sanitizeText(reason ?? '', 200), keys);
  }

  async #save(tenantId, d, version, actor, reason, sections) {
    const ts = toIso(this.p.now());
    const doc = JSON.stringify({
      overrides: d.overrides,
      policies: d.policies,
      config: d.config,
      security: d.security,
      disabledOutlets: d.disabledOutlets,
    });
    await this.p.db.batch([
      {
        sql: `INSERT INTO tenant_controls (tenant_id, version, overrides, policies, config, security, disabled_outlets, updated_at, updated_by)
              VALUES (?,?,?,?,?,?,?,?,?)
              ON CONFLICT (tenant_id) DO UPDATE SET version = excluded.version, overrides = excluded.overrides, policies = excluded.policies,
                config = excluded.config, security = excluded.security, disabled_outlets = excluded.disabled_outlets,
                updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        params: [
          tenantId,
          version,
          JSON.stringify(d.overrides),
          JSON.stringify(d.policies),
          JSON.stringify(d.config),
          JSON.stringify(d.security),
          JSON.stringify(d.disabledOutlets),
          ts,
          actor,
        ],
      },
      {
        sql: 'INSERT INTO control_history (tenant_id, version, doc, actor, reason, ts) VALUES (?,?,?,?,?,?)',
        params: [tenantId, version, doc, actor, reason, ts],
      },
    ]);
    this.invalidate(tenantId);
    await this.p.tenants.audit('control.update', tenantId, { version, sections, reason }, actor);
    await this.logForTenant(tenantId, actor, 'control.update', { version, sections });
    return this.view(tenantId);
  }

  async rollback(tenantId, version, { actor, reason }) {
    const v = Number(version);
    if (!Number.isSafeInteger(v) || v < 1) throw validation('Valid version is required');
    const h = await this.p.db.first('SELECT doc FROM control_history WHERE tenant_id = ? AND version = ?', [
      tenantId,
      v,
    ]);
    if (!h) throw notFound('Control version');
    const cur = await this.doc(tenantId);
    return this.#save(
      tenantId,
      { ...EMPTY(), ...JSON.parse(h.doc) },
      cur.version + 1,
      actor,
      sanitizeText(reason || `Rolled back to v${version}`, 200),
      ['rollback'],
    );
  }

  /** Control document, effective entitlements, usage against limits, recent history and policy events. */
  async view(tenantId) {
    const t = await this.p.tenants.require(tenantId);
    const d = await this.doc(tenantId);
    const e = effectiveEntitlements(t.plan, d.overrides);
    const u = await this.#usage(tenantId);
    const outlets =
      (
        await this.p.db.first(
          `SELECT COUNT(*) AS n FROM entities WHERE tenant_id = ? AND kind = 'outlet' AND deleted_at IS NULL`,
          [tenantId],
        )
      )?.n ?? 0;
    const staff =
      (
        await this.p.db.first(
          `SELECT COUNT(*) AS n FROM entities WHERE tenant_id = ? AND kind = 'staff' AND deleted_at IS NULL`,
          [tenantId],
        )
      )?.n ?? 0;
    return {
      doc: d,
      effective: {
        features: [...e.features],
        limits: e.limits,
        graceBps: e.graceBps,
        usage: { orders: u.orders, api: u.api, outlets, staff },
      },
      catalog: { features: FEATURES, channels: CHANNELS, payModes: PAY_MODES },
      history: await this.p.db.all(
        'SELECT version, actor, reason, ts FROM control_history WHERE tenant_id = ? ORDER BY seq DESC LIMIT 15',
        [tenantId],
      ),
      events: await this.p.db.all(
        'SELECT rule, mode, COUNT(*) AS n, MAX(ts) AS last FROM policy_events WHERE tenant_id = ? GROUP BY rule, mode ORDER BY last DESC LIMIT 20',
        [tenantId],
      ),
    };
  }

  /** Remote config for tenant apps: flags and values, with branch-level flags layered over brand flags. */
  async remoteConfig(tenantId, outletId) {
    const sn = await this.snapshot(tenantId);
    if (!sn.registered) return { version: 0, flags: {}, values: {}, features: [], killed: [] };
    const c = sn.doc.config;
    const b = outletId ? c.branches?.[outletId] : undefined;
    return {
      version: sn.doc.version,
      flags: { ...c.flags, ...b?.flags },
      values: c.values ?? {},
      features: [...sn.features].filter((f) => !sn.killFeatures.has(f)),
      killed: [...sn.killFeatures],
      killedChannels: [...new Set([...sn.killChannels, ...(b?.kill?.channels ?? [])])],
      branchSuspended: outletId ? sn.disabled.has(outletId) : false,
      readOnly: READ_ONLY_STATES.has(sn.status) || sn.maintenance,
    };
  }

  async logForTenant(tenantId, actor, action, detail = {}) {
    await this.p.db.run('INSERT INTO support_log (tenant_id, ts, actor, action, detail) VALUES (?,?,?,?,?)', [
      tenantId,
      toIso(this.p.now()),
      actor,
      action,
      JSON.stringify(detail),
    ]);
  }

  /** Marks expired trials read-only. Runs from the cron. */
  async sweep() {
    const now = toIso(this.p.now());
    const due = await this.p.db.all(
      `SELECT id FROM tenants WHERE status = 'trial' AND trial_ends_at IS NOT NULL AND trial_ends_at < ?`,
      [now],
    );
    for (const { id } of due) await this.p.tenants.setState(id, 'restricted', 'Trial ended', 'system');
    return due.length;
  }
}
