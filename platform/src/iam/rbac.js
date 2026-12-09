import { forbidden, unauthorized } from '../kernel/errors.js';
import { newId } from '../kernel/util.js';

/**
 * Role -> permission sets. A permission is `<domain>.<action>`; `*` and `<domain>.*` are wildcards.
 * Tenants can extend or restrict via per-user `grants` / `denies` stored on the membership.
 */
export const ROLES = {
  owner: ['*'],
  manager: [
    'menu.*',
    'orders.*',
    'tables.*',
    'kitchen.*',
    'shift.*',
    'payments.*',
    'refund.request',
    'refund.approve',
    'discount.apply',
    'discount.approve',
    'void.request',
    'void.approve',
    'inventory.*',
    'purchasing.*',
    'crm.*',
    'promo.*',
    'delivery.*',
    'reservations.*',
    'events.*',
    'reports.read',
    'staff.read',
    'audit.read',
    'privacy.manage',
    'invoices.*',
    'ai.query',
    'sync.resolve',
    'notifications.*',
    'feedback.*',
  ],
  cashier: [
    'menu.read',
    'orders.create',
    'orders.read',
    'orders.update',
    'tables.read',
    'payments.take',
    'payments.read',
    'refund.request',
    'discount.apply',
    'void.request',
    'shift.own',
    'invoices.read',
    'invoices.create',
    'crm.read',
    'print.use',
  ],
  captain: [
    'menu.read',
    'orders.create',
    'orders.read',
    'orders.update',
    'tables.*',
    'kitchen.read',
    'print.use',
    'crm.read',
  ],
  kitchen: ['menu.read', 'orders.read', 'kitchen.*', 'inventory.read', 'inventory.waste', 'print.use'],
  rider: ['delivery.rider', 'orders.read.assigned'],
  accountant: [
    'reports.read',
    'invoices.read',
    'payments.read',
    'accounting.*',
    'purchasing.read',
    'inventory.read',
    'audit.read',
    'settlements.*',
  ],
  marketing: ['crm.*', 'promo.*', 'reports.read', 'menu.read', 'notifications.*', 'feedback.*'],
};

/** Every permission the code checks. API-key scopes and custom grants must come from this catalogue. */
export const PERMISSIONS = [
  'accounting.export',
  'ai.query',
  'api.manage',
  'audit.read',
  'crm.read',
  'crm.write',
  'delivery.manage',
  'delivery.rider',
  'discount.apply',
  'discount.approve',
  'events.approve',
  'events.manage',
  'feedback.manage',
  'inventory.adjust',
  'inventory.manage',
  'inventory.read',
  'inventory.recipes',
  'inventory.transfer',
  'inventory.waste',
  'invoices.create',
  'invoices.read',
  'kitchen.read',
  'kitchen.update',
  'menu.read',
  'menu.write',
  'notifications.manage',
  'orders.create',
  'orders.read',
  'orders.read.assigned',
  'orders.update',
  'org.manage',
  'payments.read',
  'payments.take',
  'print.use',
  'privacy.manage',
  'promo.manage',
  'purchasing.manage',
  'purchasing.order',
  'purchasing.read',
  'purchasing.receive',
  'purchasing.request',
  'refund.approve',
  'refund.request',
  'reports.read',
  'reservations.manage',
  'settlements.manage',
  'shift.manage',
  'shift.own',
  'staff.manage',
  'staff.read',
  'sync.resolve',
  'tables.manage',
  'tables.read',
  'tables.update',
  'void.approve',
  'void.request',
];
export const ALL_PERMISSIONS = new Set(PERMISSIONS);

/** Actions that must be approved by a different user holding the matching approve permission. */
export const APPROVAL_PERMS = {
  refund: 'refund.approve',
  discount: 'discount.approve',
  comp: 'discount.approve',
  void: 'void.approve',
};

/** @param {string} role @param {{ grants?: string[], denies?: string[] }} [m] */
export function permissionsFor(role, m = {}) {
  const base = ROLES[/** @type {keyof typeof ROLES} */ (role)];
  if (!base) throw forbidden(`Unknown role ${role}`);
  const set = new Set([...base, ...(m.grants ?? [])]);
  for (const d of m.denies ?? []) set.delete(d);
  return set;
}

/** @param {Set<string>|string[]} perms @param {string} perm */
export function permits(perms, perm) {
  const set = perms instanceof Set ? perms : new Set(perms);
  if (set.has('*') || set.has(perm)) return true;
  const parts = perm.split('.');
  for (let i = parts.length - 1; i >= 1; i--) if (set.has(`${parts.slice(0, i).join('.')}.*`)) return true;
  return false;
}

/**
 * @typedef {{
 *   id: string, role: string, perms: Set<string>, outlets: '*' | string[],
 *   kind: 'user'|'api_key'|'system'|'customer'|'rider', mfa?: boolean, deviceId?: string,
 * }} Actor
 * @typedef {{ tenantId: string, actor: Actor, now: () => number, requestId: string, ip?: string }} Ctx
 */

/**
 * Build a request context. Everything downstream (repository, services, audit) derives tenant and
 * outlet scope from it, never from request input.
 * @param {{ tenantId: string, actor: Partial<Actor> & { id: string, role: string }, now?: () => number, requestId?: string, ip?: string, grants?: string[], denies?: string[] }} o
 * @returns {Ctx}
 */
export function makeCtx(o) {
  if (!o.tenantId) throw unauthorized('Missing tenant');
  const actor = {
    kind: 'user',
    outlets: /** @type {'*' | string[]} */ ([]),
    ...o.actor,
    perms: o.actor.perms ?? permissionsFor(o.actor.role, { grants: o.grants, denies: o.denies }),
  };
  return {
    tenantId: o.tenantId,
    actor: /** @type {Actor} */ (actor),
    now: o.now ?? Date.now,
    requestId: o.requestId ?? newId('REQ'),
    ip: o.ip,
  };
}

/** @param {Ctx} ctx @param {string|null|undefined} outletId */
export const inScope = (ctx, outletId) =>
  !outletId || ctx.actor.outlets === '*' || ctx.actor.outlets.includes(outletId);

/** Throws unless the actor holds `perm` for `outletId` (tenant-wide permission when outletId omitted). */
export function requirePerm(ctx, perm, outletId) {
  if (!permits(ctx.actor.perms, perm)) throw forbidden(`Missing permission ${perm}`, { perm });
  if (outletId && !inScope(ctx, outletId)) throw forbidden('Outlet not in scope', { outletId });
}

/** True when the actor holds `perm` (optionally for an outlet). */
export const can = (ctx, perm, outletId) => permits(ctx.actor.perms, perm) && (!outletId || inScope(ctx, outletId));

/** Roles that must hold a verified second factor; tenants can add roles but never remove these. */
export const MFA_ROLES = ['owner', 'manager', 'accountant'];
/** Permissions guarding money, access and personal data; these demand a verified MFA session from MFA roles. */
export const MFA_SENSITIVE_PERMS = [
  'staff.manage',
  'api.manage',
  'refund.approve',
  'discount.approve',
  'void.approve',
  'privacy.manage',
  'settlements.manage',
  'accounting.export',
];

/**
 * Sensitive actions require MFA when the tenant turned it on for the permission, and always for MFA roles on
 * `MFA_SENSITIVE_PERMS`. Contexts built without a session (`mfa` undefined: system, tests) are not challenged.
 */
export function requireMfa(ctx, tenantPolicy = { mfaRequiredFor: [] }, perm = '') {
  const a = ctx.actor;
  if (tenantPolicy.mfaRequiredFor.includes(perm) && !a.mfa) throw forbidden('MFA required', { perm });
  if (a.kind === 'user' && a.mfa === false && MFA_ROLES.includes(a.role) && MFA_SENSITIVE_PERMS.includes(perm))
    throw forbidden('MFA required', { perm, mfa: 'required' });
}
