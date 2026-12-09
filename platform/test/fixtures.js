import { createPlatform } from '../src/platform.js';
import { SandboxProvider } from '../src/pay/providers.js';
import { SandboxWhatsApp } from '../src/engage/notifications.js';
import { MemoryPrinter } from '../src/ops/print.js';
import { gstinCheckChar } from '../src/tax/gst.js';
import { world } from './helpers.js';
import { makeCtx } from '../src/iam/rbac.js';

export const gstin = (state, pan = 'AAPFU0939F') => {
  const first14 = `${state}${pan}1Z`.slice(0, 14);
  return `${first14}${gstinCheckChar(first14)}`;
};

/** A complete tenant: brand, two outlets (different GST states), menu, tables and staff for every role. */
export async function seed(tenantId = 'T1', opts = {}) {
  const w = await world(opts);
  const sandbox = new SandboxProvider({ webhookSecret: 'whsec_test_only' });
  const printer = new MemoryPrinter();
  const wa = new SandboxWhatsApp();
  const net = { calls: [], respond: /** @type {(url: any, init: any) => any} */ (() => ({ ok: true, status: 200 })) };
  // test-only constants, not secrets
  const piiKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  const p = createPlatform({
    db: w.db,
    now: w.now,
    consoleAdmin: opts.consoleAdmin,
    consoleOwnerMfa: opts.consoleOwnerMfa ?? false,
    onSecurity: opts.onSecurity,
    qrSecret: 'qr-secret-test',
    publicBase: 'https://ogbox.pages.dev',
    piiKey,
    piiHashKey: 'hash-key-test',
    sessionSecret: 'session-secret-test',
    firebaseProjectId: 'ogbox-test',
    verifyIdToken: async (t) => JSON.parse(atob(t)),
    providers: async () => sandbox,
    printers: { default: printer },
    whatsapp: async () => wa,
    reviewTemplate: 'review_request',
    fetch: /** @type {any} */ (
      async (url, init) => {
        net.calls.push({ url, init });
        return net.respond(url, init);
      }
    ),
  });
  const owner = w.ctx(tenantId, 'owner');
  const brand = await p.org.createBrand(owner, { name: 'OG Box' });
  const mk = (name, code, state) => ({
    brandId: brand.id,
    name,
    code,
    location: { latE6: 12_890_400, lngE6: 80_174_260 },
    zones: [
      { name: 'Near', maxKm: 5, feeMinor: 3000 },
      { name: 'Mid', maxKm: 10, feeMinor: 6000 },
      { name: 'Far', maxKm: 15, feeMinor: 9000 },
    ],
    tax: {
      gstin: gstin(state),
      legalName: `${name} Foods Pvt Ltd`,
      address: '1 Test Street',
      stateCode: state,
      inclusive: true,
      roundOff: true,
    },
  });
  const o1 = await p.org.createOutlet(owner, mk('OG Box Chennai', 'OGC', '33'));
  const o2 = await p.org.createOutlet(owner, mk('OG Box Bengaluru', 'OGB', '29'));
  const items = {};
  for (const [key, name, price, station] of [
    ['burger', 'Dragon Burger', 19900, 'grill'],
    ['fries', 'Peri Fries', 9900, 'fry'],
    ['shake', 'Oreo Shake', 14900, 'bar'],
    ['cake', 'Lava Cake', 17900, 'dessert'],
  ]) {
    items[key] = await p.catalog.saveItem(owner, { name, price, rateBps: 500, hsn: '996331', station });
  }
  const staff = {};
  const add = async (key, role, outlets, extra = {}) => {
    await p.org.addStaff(owner, { userId: key, name: key, email: `${key}@example.com`, role, outlets, ...extra });
    staff[key] = makeCtx({ tenantId, now: w.now, grants: extra.grants, actor: { id: key, role, outlets } });
  };
  await add('mgr1', 'manager', [o1.id]);
  await add('cash1', 'cashier', [o1.id], { grants: ['crm.write'] }); // POS cashiers tag customers on orders
  await add('cash2', 'cashier', [o1.id]);
  await add('cap1', 'captain', [o1.id]);
  await add('kit1', 'kitchen', [o1.id]);
  await add('acct1', 'accountant', [o1.id, o2.id]);
  await add('mkt1', 'marketing', [o1.id, o2.id]);
  await add('cash-b', 'cashier', [o2.id]);
  const tables = [];
  for (const code of ['T1', 'T2', 'T3'])
    tables.push(await p.tables.create(owner, o1.id, { code, area: 'main', seats: 4 }));
  return { w, p, owner, brand, o1, o2, items, staff, tables, sandbox, printer, wa, net, tenantId };
}
