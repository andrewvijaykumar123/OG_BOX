import { mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { seed } from '../test/fixtures.js';

/**
 * Demo data that walks through the whole product flow (DEMO fixtures only, not production data):
 *   node scripts/seed.js [path/to/demo.sqlite]
 * Creates a tenant with two outlets, a menu with recipes and stock, staff for every role, customers with loyalty,
 * a coupon, WhatsApp templates (sandbox), a day of dine-in / takeaway / delivery orders, a purchase, a reservation and an event.
 */
const file = resolve(process.argv[2] ?? 'demo.sqlite');
mkdirSync(dirname(file), { recursive: true });
rmSync(file, { force: true });
const f = await seed('DEMO', { file, realClock: true });
const { p, owner, staff, o1, items } = f;

const mkRecipe = async (key, parts) =>
  p.recipes.save(owner, { itemId: items[key].id, name: items[key].data.name, components: parts });
const ing = {};
for (const [k, name, unit] of [
  ['patty', 'Patty', 'pcs'],
  ['bun', 'Bun', 'pcs'],
  ['potato', 'Potato', 'g'],
  ['milk', 'Milk', 'ml'],
])
  ing[k] = await p.stock.saveIngredient(owner, { name, baseUnit: unit });
await mkRecipe('burger', [
  { ingredientId: ing.patty.id, qty: 1000 },
  { ingredientId: ing.bun.id, qty: 1000 },
]);
await mkRecipe('fries', [{ ingredientId: ing.potato.id, qty: 200_000 }]);
await mkRecipe('shake', [{ ingredientId: ing.milk.id, qty: 250_000 }]);
const sup = await p.procurement.saveSupplier(owner, { name: 'Demo Wholesale', paymentTermsDays: 7 });
const po = await p.procurement.createPO(staff.mgr1, o1.id, {
  supplierId: sup.id,
  lines: [
    { ingredientId: ing.patty.id, qty: '200', unit: 'pcs', unitPrice: 3500 },
    { ingredientId: ing.bun.id, qty: '200', unit: 'pcs', unitPrice: 800 },
    { ingredientId: ing.potato.id, qty: '30', unit: 'kg', unitPrice: 3000 },
    { ingredientId: ing.milk.id, qty: '40', unit: 'l', unitPrice: 6000 },
  ],
});
await p.procurement.sendPO(staff.mgr1, po.id);
await p.procurement.receive(
  staff.mgr1,
  po.id,
  po.data.lines.map((l) => ({
    ingredientId: l.ingredientId,
    received: l.unit === 'pcs' ? '200' : l.unit === 'kg' ? '30' : '40',
    unit: l.unit,
  })),
);

await p.shifts.open(staff.cash1, o1.id, { openingDenoms: { 500: 4, 100: 20 } });
const cust = await p.customers.upsert(staff.mkt1, {
  name: 'Demo Guest',
  phone: '9876543210',
  email: 'guest@example.com',
});
await p.customers.recordConsent(staff.mkt1, cust.id, {
  channel: 'whatsapp',
  purpose: 'marketing',
  granted: true,
  source: 'seed',
});
await p.promotions.create(staff.mkt1, {
  code: 'WELCOME10',
  type: 'pct',
  value: 1000,
  maxDiscount: 10_000,
  validFrom: '2020-01-01',
  validTo: '2099-12-31',
});

const session = await p.tables.openSession(staff.cap1, f.tables[0].id, { guests: 2 });
const dine = await p.orders.create(staff.cap1, o1.id, {
  channel: 'dine',
  tableSessionId: session.id,
  customerId: cust.id,
  items: [
    { itemId: items.burger.id, qty: 2 },
    { itemId: items.shake.id, qty: 1 },
  ],
});
const take = await p.orders.create(staff.cash1, o1.id, {
  channel: 'take',
  items: [{ itemId: items.fries.id, qty: 3 }],
});
for (const o of [dine, take]) {
  for (const k of await p.repo.listAll(owner, 'kot', { outletId: o1.id, where: { orderId: o.id } })) {
    await p.kitchen.setStatus(staff.kit1, k.id, 'preparing');
    await p.kitchen.setStatus(staff.kit1, k.id, 'ready');
  }
  const fresh = await p.repo.require(owner, 'order', o.id);
  await p.payments.pay(
    staff.cash1,
    o.id,
    {
      method: o === dine ? 'card' : 'cash',
      amount: fresh.data.totals.payable,
      reference: o === dine ? 'DEMO-AUTH' : undefined,
    },
    `seed-${o.id}`,
  );
  await p.orders.transition(staff.cash1, o.id, 'completed');
}
await p.tables.closeSession(staff.cap1, session.id);
await p.bus.drainAll();

const day = new Date().toISOString().slice(0, 10);
const sales = await p.analytics.sales(owner, { outletId: o1.id, from: day, to: day });
const stock = await p.stock.levels(owner, o1.id);
console.log(`Demo database written to ${file}
  tenant:           DEMO
  outlets:          ${o1.data.name} (${o1.id}), ${f.o2.data.name} (${f.o2.id})
  completed orders: ${sales.orders}, takings ${sales.takings / 100} INR, tax ${sales.tax / 100} INR
  loyalty points:   ${(await p.customers.profile(owner, cust.id)).points}
  stock lines:      ${stock.length}, inventory value ${stock.reduce((a, l) => a + l.value, 0) / 100} INR
Next: see docs/SETUP.md ("Run the demo end to end").`);
f.w.db.close();
