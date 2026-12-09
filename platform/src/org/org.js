import { check, forbidden, validation } from '../kernel/errors.js';
import { parse, s } from '../kernel/validate.js';
import { newId, sha256Hex } from '../kernel/util.js';
import {
  ALL_PERMISSIONS,
  inScope,
  PERMISSIONS,
  permissionsFor,
  permits,
  requireMfa,
  requirePerm,
  ROLES,
} from '../iam/rbac.js';
import { DEFAULT_SLABS, validGstin } from '../tax/gst.js';

const taxSchema = s.obj({
  gstin: s.opt(s.str({ re: /^[0-9A-Z]{15}$/ })),
  legalName: s.str({ min: 1, max: 100 }),
  address: s.str({ min: 1, max: 250 }),
  stateCode: s.str({ re: /^\d{2}$/ }),
  inclusive: s.bool(),
  roundOff: s.opt(s.bool()),
  composition: s.opt(s.bool()),
  slabs: s.opt(s.arr(s.int({ min: 0, max: 2800 }), { max: 12 })),
});

const outletSchema = s.obj({
  brandId: s.str({ max: 40 }),
  name: s.str({ min: 1, max: 80 }),
  code: s.str({ min: 2, max: 4, re: /^[A-Z0-9]+$/ }),
  tax: taxSchema,
  utcOffsetMin: s.opt(s.int({ min: -720, max: 840 })),
  location: s.opt(
    s.obj({
      latE6: s.int({ min: -90_000_000, max: 90_000_000 }),
      lngE6: s.int({ min: -180_000_000, max: 180_000_000 }),
    }),
  ),
  hours: s.opt(
    s.arr(
      s.obj({
        day: s.int({ min: 0, max: 6 }),
        open: s.str({ re: /^\d{2}:\d{2}$/ }),
        close: s.str({ re: /^\d{2}:\d{2}$/ }),
      }),
      { max: 14 },
    ),
  ),
  zones: s.opt(
    s.arr(
      s.obj({ name: s.str({ max: 40 }), maxKm: s.int({ min: 1, max: 100 }), feeMinor: s.int({ min: 0, max: 100000 }) }),
      { max: 20 },
    ),
  ),
  policy: s.opt(s.any()),
});

/** Default operational policy; tenants override per outlet. All thresholds are configurable. */
export const DEFAULT_POLICY = {
  discountPctNoApprovalBps: 1000,
  requireApprovalForVoidAfterKot: true,
  allowNegativeStock: false,
  requireOpenShiftForCash: true,
  kdsStatuses: ['new', 'preparing', 'ready', 'served'],
  kdsSlaMs: { default: 15 * 60_000 },
  kdsWarnRatio: 0.7,
  mfaRequiredFor: [],
  rpoMinutes: 15,
  rtoMinutes: 120,
};

/** Organisation (tenant) -> brand -> outlet hierarchy and staff memberships. */
export class Org {
  /** @param {import('../kernel/repo.js').Repo} repo */
  constructor(repo) {
    this.repo = repo;
    /** @type {((ctx: any, action: string, data: any) => Promise<void>) | undefined} */
    this.guard = undefined;
  }

  async createBrand(ctx, input) {
    requirePerm(ctx, 'org.manage');
    const data = parse(s.obj({ name: s.str({ min: 1, max: 80 }) }), input);
    const tx = this.repo.tx(ctx);
    const e = tx.insert('brand', data, { id: newId('BRD'), audit: 'brand.create' });
    await tx.commit();
    return e;
  }

  async createOutlet(ctx, input) {
    requirePerm(ctx, 'org.manage');
    const data = parse(outletSchema, input);
    await this.repo.require(ctx, 'brand', data.brandId);
    if (data.tax.gstin)
      check(
        validGstin(data.tax.gstin) && data.tax.gstin.slice(0, 2) === data.tax.stateCode,
        'GSTIN is invalid or does not match the state code',
      );
    const slabs = data.tax.slabs ?? DEFAULT_SLABS;
    const code = await this.repo.list(ctx, 'outlet', { where: { code: data.code }, limit: 1 });
    if (code.items.length) throw validation('Outlet code already exists');
    await this.guard?.(ctx, 'outlet.create', {});
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'outlet',
      {
        ...data,
        tax: { ...data.tax, slabs },
        utcOffsetMin: data.utcOffsetMin ?? 330,
        status: 'active',
        policy: { ...DEFAULT_POLICY, ...(data.policy ?? {}) },
      },
      { id: newId('OUT'), audit: 'outlet.create' },
    );
    await tx.commit();
    return e;
  }

  /** Link a user to a role and outlet scope. Stores the email hash only for lookup; no secrets. */
  async addStaff(ctx, input) {
    requirePerm(ctx, 'staff.manage');
    const d = parse(
      s.obj({
        userId: s.str({ max: 80 }),
        name: s.str({ max: 80 }),
        email: s.str({ max: 120, re: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ }),
        role: s.enum(Object.keys(ROLES)),
        outlets: s.arr(s.str({ max: 40 }), { max: 100 }),
        allOutlets: s.opt(s.bool()),
        grants: s.opt(s.arr(s.str({ max: 60 }), { max: 50 })),
        denies: s.opt(s.arr(s.str({ max: 60 }), { max: 50 })),
      }),
      input,
    );
    if (d.role === 'owner' && !ctx.actor.perms.has('*')) throw validation('Only an owner can add owners');
    requireMfa(ctx, undefined, 'staff.manage');
    const callerAll = ctx.actor.perms.has('*');
    for (const g of d.grants ?? []) {
      const known =
        ALL_PERMISSIONS.has(g) || (g.endsWith('.*') && PERMISSIONS.some((p) => p.startsWith(g.slice(0, -1))));
      if (g === '*' ? !callerAll : !known) throw validation(`Unknown or forbidden grant ${g}`);
      if (!permits(ctx.actor.perms, g)) throw forbidden(`You cannot grant ${g}`);
    }
    for (const p of ROLES[/** @type {keyof typeof ROLES} */ (d.role)] ?? [])
      if (!permits(ctx.actor.perms, p)) throw forbidden(`You cannot assign a role with ${p}`);
    if (d.allOutlets && ctx.actor.outlets !== '*') throw forbidden('Outlet outside your scope');
    for (const o of d.outlets) if (!inScope(ctx, o)) throw forbidden('Outlet outside your scope', { outletId: o });
    await this.guard?.(ctx, 'staff.add', {});
    for (const o of d.outlets) await this.repo.require(ctx, 'outlet', o);
    permissionsFor(d.role, d);
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'staff',
      { ...d, email: d.email.toLowerCase(), emailHash: await sha256Hex(d.email.toLowerCase()), status: 'active' },
      { id: `STF-${d.userId}`, unique: [['staff-user', d.userId]], audit: 'staff.add' },
    );
    await tx.commit();
    return e;
  }

  /** Resolve a signed-in user to a request context (permissions and outlet scope come from the membership). */
  async contextFor(tenantId, userId, base = {}) {
    const { makeCtx } = await import('../iam/rbac.js');
    const sys = makeCtx({ tenantId, actor: { id: 'system', role: 'owner', outlets: '*', kind: 'system' } });
    const m = await this.repo.get(sys, 'staff', `STF-${userId}`);
    if (!m || m.data.status !== 'active') throw validation('No active membership');
    return makeCtx({
      tenantId,
      ...base,
      grants: m.data.grants,
      denies: m.data.denies,
      actor: {
        id: userId,
        role: m.data.role,
        outlets: m.data.allOutlets ? '*' : m.data.outlets,
        ...(base.actor ?? {}),
      },
    });
  }

  /** Effective policy for an outlet. */
  async policy(ctx, outletId) {
    const o = await this.repo.require(ctx, 'outlet', outletId);
    return { ...DEFAULT_POLICY, ...(o.data.policy ?? {}) };
  }
}
