import { Repo } from './kernel/repo.js';
import { EventBus } from './kernel/events.js';
import { Org } from './org/org.js';
import { Catalog } from './catalog/catalog.js';
import { Tables } from './ops/tables.js';
import { Printing } from './ops/print.js';
import { Kitchen } from './ops/kitchen.js';
import { Approvals } from './ops/approvals.js';
import { Orders } from './ops/orders.js';
import { Billing } from './ops/billing.js';
import { Shifts } from './ops/shifts.js';
import { Invoices } from './pay/invoices.js';
import { Payments } from './pay/payments.js';
import { Sync } from './ops/sync.js';
import { Recipes } from './inventory/recipes.js';
import { Stock } from './inventory/stock.js';
import { Procurement } from './inventory/procurement.js';
import { EVENTS } from './kernel/events.js';
import { Vault } from './privacy/vault.js';
import { Customers } from './engage/customers.js';
import { Loyalty, Promotions } from './engage/promotions.js';
import { Notifications } from './engage/notifications.js';
import { Feedback } from './engage/feedback.js';
import { Delivery } from './delivery/delivery.js';
import { Reservations } from './guest/reservations.js';
import { Events } from './guest/events.js';
import { Amenities } from './guest/amenities.js';
import { RateLimiter } from './kernel/ratelimit.js';
import { TotpMfa } from './iam/mfa.js';
import { ApiKeys, Auth, googleJwks, verifyFirebaseIdToken } from './iam/auth.js';
import { Analytics } from './insights/analytics.js';
import { Planning } from './insights/forecast.js';
import { Accounting } from './integrations/accounting.js';
import { Webhooks } from './integrations/webhooks.js';
import { Privacy } from './privacy/dpdp.js';
import { Assistant } from './intelligence/assistant.js';
import { Tenants } from './console/tenants.js';
import { ConsoleAuth } from './console/auth.js';
import { Rollups } from './console/rollups.js';
import { Insights } from './console/insights.js';
import { Anomalies } from './console/anomaly.js';
import { Control } from './console/control.js';
import { ConsoleApprovals, ConsoleUsers, Support } from './console/access.js';
import { PlatformBilling } from './console/billing.js';
import { Announcements, Playbooks } from './console/comms.js';
import { MenuPublisher } from './console/menu.js';

/**
 * Composition root. Every service receives its collaborators explicitly; nothing is a global singleton, so
 * tests and the Worker can build isolated instances over any `Db` adapter.
 *
 * @param {{ db: import('./kernel/db.js').Db, now?: () => number, qrSecret: string, publicBase: string, piiKey: string, piiHashKey: string,
 *   providers?: (tenantId: string, name: string) => Promise<any>, printers?: Record<string, any>,
 *   whatsapp?: (tenantId: string) => Promise<any>, reviewTemplate?: string, sessionSecret: string, firebaseProjectId?: string,
 *   jwks?: () => Promise<{ keys: any[] }>, verifyIdToken?: (token: string) => Promise<{ uid: string, email: string }>,
 *   forecaster?: { name: string, forecast: Function }, fetch?: typeof fetch, planner?: { plan: Function },
 *   consoleAdmin?: { u: string, salt: string, hash: string, iter?: number, totp?: string } | null,
 *   consoleOwnerMfa?: boolean, onSecurity?: (line: Record<string, unknown>) => void }} cfg
 */
export function createPlatform(cfg) {
  const now = cfg.now ?? Date.now;
  const repo = new Repo(cfg.db);
  const bus = new EventBus(cfg.db, { now });
  const org = new Org(repo);
  const catalog = new Catalog(repo);
  const printing = new Printing(repo, cfg.printers ?? {});
  const kitchen = new Kitchen(repo, org, printing);
  const approvals = new Approvals(repo);
  const recipes = new Recipes(repo);
  const stock = new Stock(repo, org, recipes);
  const procurement = new Procurement(repo, stock);
  const orderDeps = {
    catalog,
    org,
    kitchen,
    approvals,
    stockGuard: (ctx, outletId, lines) => stock.guard(ctx, outletId, lines),
  };
  const orders = new Orders(repo, orderDeps);
  const billing = new Billing(repo);
  const tables = new Tables(repo, { qrSecret: cfg.qrSecret, publicBase: cfg.publicBase });
  const shifts = new Shifts(repo, org, printing);
  const invoices = new Invoices(repo);
  const payments = new Payments(repo, {
    orders,
    invoices,
    shifts,
    approvals,
    printing,
    db: cfg.db,
    bus,
    now,
    guard: (ctx, action, data) => p.control.guard(ctx, action, data),
    provider:
      cfg.providers ??
      (async (_t, name) => {
        throw new Error(`No provider configured for ${name}`);
      }),
  });
  const sync = new Sync(repo, { orders, payments, db: cfg.db });
  const vault = new Vault({ key: cfg.piiKey, hashKey: cfg.piiHashKey });
  const customers = new Customers(repo, vault);
  const promotions = new Promotions(repo, orders);
  const loyalty = new Loyalty(repo, orders);
  const notifications = new Notifications(
    repo,
    customers,
    now,
    cfg.whatsapp ??
      (async () => {
        throw new Error('No WhatsApp provider configured');
      }),
  );
  const feedback = new Feedback(repo, notifications, { reviewTemplate: cfg.reviewTemplate });
  const delivery = new Delivery(repo, { orders, payments, vault, org });
  const reservations = new Reservations(repo, { customers, payments, tables, notifications });
  const events = new Events(repo, { customers, payments });
  const amenities = new Amenities(repo);
  const limiter = new RateLimiter(cfg.db, now);
  const mfa = new TotpMfa(repo, vault, now);
  const jwks = cfg.jwks ?? googleJwks(undefined, now);
  const tenantGate = (tenantId) => p.control.gate(tenantId);
  const auth = new Auth(repo, {
    tenantGate,
    mfaRolesFor: async (tenantId) => (await p.control.securityFor(tenantId)).mfaRoles,
    sessionHoursFor: async (tenantId) => (await p.control.securityFor(tenantId)).sessionHours,
    sessionSecret: cfg.sessionSecret,
    limiter,
    mfa,
    now,
    onSecurity: cfg.onSecurity,
    verifyIdToken:
      cfg.verifyIdToken ?? ((t) => verifyFirebaseIdToken(t, { projectId: cfg.firebaseProjectId, jwks, now: now() })),
  });
  const apiKeys = new ApiKeys(repo, now, tenantGate);
  const analytics = new Analytics(repo, stock);
  const planning = new Planning(repo, recipes, stock, { forecaster: cfg.forecaster });
  const accounting = new Accounting(repo);
  const webhooks = new Webhooks(repo, vault, { fetch: cfg.fetch, now });
  const privacy = new Privacy(repo, { customers, db: cfg.db, now });
  const assistant = new Assistant(repo, {
    analytics,
    planning,
    feedback,
    payments,
    procurement,
    catalog,
    planner: cfg.planner,
  });
  bus.on('*', (e, ctx) => webhooks.enqueue(ctx, e));
  orderDeps.deliveryQuote = (ctx, outletId, dest) => delivery.quote(ctx, outletId, dest);
  orderDeps.encrypt = (plain) => vault.encrypt(plain);
  bus.on(EVENTS.ORDER_CREATED, (e, ctx) => delivery.onOrderCreated(ctx, e));
  bus.on(EVENTS.ORDER_COMPLETED, (e, ctx) => customers.onOrderCompleted(ctx, e));
  bus.on(EVENTS.ORDER_COMPLETED, (e, ctx) => loyalty.onOrderCompleted(ctx, e));
  bus.on(EVENTS.ORDER_COMPLETED, (e, ctx) => loyalty.onFirstOrder(ctx, e));
  bus.on(EVENTS.ORDER_COMPLETED, (e, ctx) => promotions.onOrderCompleted(ctx, e));
  bus.on(EVENTS.ORDER_CANCELLED, (e, ctx) => promotions.onOrderCancelled(ctx, e));
  bus.on(EVENTS.ORDER_CANCELLED, (e, ctx) => loyalty.onOrderCancelled(ctx, e));
  bus.on(EVENTS.REFUND_COMPLETED, (e, ctx) => customers.onRefund(ctx, e));
  for (const type of [EVENTS.ORDER_ACCEPTED, EVENTS.ORDER_READY, EVENTS.ORDER_DELIVERED])
    bus.on(type, (e, ctx) => notifications.onOrderEvent(ctx, { ...e, type }));
  bus.on(EVENTS.ORDER_COMPLETED, (e, ctx) => stock.consumeOrder(ctx, e.outletId, e.payload).then(() => undefined));
  bus.on(EVENTS.ORDER_CANCELLED, (e, ctx) =>
    e.payload.started ? stock.consumeOrder(ctx, e.outletId, e.payload, 'wastage').then(() => undefined) : undefined,
  );
  const p = {
    db: cfg.db,
    now,
    repo,
    bus,
    org,
    catalog,
    printing,
    kitchen,
    approvals,
    orders,
    billing,
    tables,
    shifts,
    invoices,
    payments,
    sync,
    recipes,
    stock,
    procurement,
    vault,
    customers,
    promotions,
    loyalty,
    notifications,
    feedback,
    delivery,
    reservations,
    events,
    amenities,
    limiter,
    mfa,
    auth,
    apiKeys,
    analytics,
    planning,
    accounting,
    webhooks,
    privacy,
    assistant,
  };
  p.tenants = new Tenants(p, (action, target, detail) =>
    p.console.audit(p.tenants.actor ?? 'console', action, target, detail),
  );
  p.console = new ConsoleAuth(cfg.db, limiter, now, cfg.consoleAdmin ?? null, {
    requireOwnerMfa: cfg.consoleOwnerMfa !== false,
    onSecurity: cfg.onSecurity,
  });
  p.control = new Control(p);
  p.users = new ConsoleUsers(p);
  p.approvals2 = new ConsoleApprovals(p);
  p.approvals2.register('user.create', async (d, who) => p.users.insert(d, who.requestedBy));
  p.approvals2.register('user.owner', async (d, who) => p.users.applyOwner(d, who.requestedBy));
  p.approvals2.register('settings.makerChecker', async (d, who) =>
    p.approvals2.applyMakerChecker(d.on, who.requestedBy),
  );
  p.support = new Support(p);
  p.pbilling = new PlatformBilling(p);
  p.announcements = new Announcements(p);
  p.playbooks = new Playbooks(p);
  p.menuPub = new MenuPublisher(p);
  const guard = (ctx, action, data) => p.control.guard(ctx, action, data);
  orderDeps.guard = guard;
  org.guard = guard;
  catalog.guard = guard;
  p.rollups = new Rollups(p);
  p.insights = new Insights(p);
  p.anomalies = new Anomalies(p);
  p.rollups.attach(bus);
  return p;
}
