export const CHANNELS = ['dine', 'take', 'deliver', 'qr'];
export const PAY_MODES = ['cash', 'card', 'upi_qr', 'counter', 'cod'];
export const FEATURES = [
  'pos',
  'kitchen',
  'reports',
  'sync',
  'exports',
  'delivery',
  'reservations',
  'loyalty',
  'api',
  'assistant',
];
const CORE = ['pos', 'kitchen', 'reports', 'sync'];

/**
 * Plans, their entitlements and limits. Limits are enforced by `Control` (soft limit, then a grace allowance, then a
 * hard stop); `overageMinor` is the per-order charge above the monthly allowance, billed on the invoice.
 */
export const PLANS = {
  starter: {
    name: 'Starter',
    outlets: 3,
    staff: 20,
    ordersPerMonth: 6000,
    apiPerDay: 2000,
    overageMinor: 60,
    priceMinor: 249_900,
    features: CORE,
  },
  growth: {
    name: 'Growth',
    outlets: 15,
    staff: 150,
    ordersPerMonth: 60_000,
    apiPerDay: 20_000,
    overageMinor: 30,
    priceMinor: 999_900,
    features: [...CORE, 'exports', 'delivery', 'reservations', 'loyalty', 'api'],
  },
  enterprise: {
    name: 'Enterprise',
    outlets: 500,
    staff: 2000,
    ordersPerMonth: 5_000_000,
    apiPerDay: 500_000,
    overageMinor: 15,
    priceMinor: 4_999_900,
    features: FEATURES,
  },
};

/** Lifecycle: which states may follow which. `erased` is final and reached only through erasure. */
export const TRANSITIONS = {
  trial: ['active', 'past_due', 'restricted', 'suspended', 'archived'],
  active: ['past_due', 'restricted', 'suspended', 'archived'],
  past_due: ['active', 'restricted', 'suspended', 'archived'],
  restricted: ['active', 'past_due', 'suspended', 'archived'],
  suspended: ['active', 'restricted', 'archived'],
  archived: ['active', 'erased'],
  erased: [],
};
export const BLOCKED_STATES = new Set(['suspended', 'archived', 'erased']);
