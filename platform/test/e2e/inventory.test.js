import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { foodCost } from '../../src/inventory/reports.js';
import { fromBase, toBase } from '../../src/inventory/units.js';

async function setup(f) {
  const { p, owner, o1 } = f;
  const ing = {};
  for (const [k, name, baseUnit, conv] of [
    ['chicken', 'Chicken', 'g'],
    ['bun', 'Bun', 'pcs'],
    ['mayo', 'Mayo', 'ml', { cup: { num: 240 } }],
    ['chili', 'Chilli sauce', 'ml'],
  ])
    ing[k] = await p.stock.saveIngredient(owner, { name, baseUnit, conversions: conv });
  await p.recipes.save(owner, {
    subKey: 'dragon-sauce',
    name: 'Dragon sauce',
    yieldQty: 1000_000,
    components: [
      { ingredientId: ing.mayo.id, qty: 600_000 },
      { ingredientId: ing.chili.id, qty: 400_000 },
    ],
  });
  await p.recipes.save(owner, {
    itemId: f.items.burger.id,
    name: 'Dragon Burger',
    components: [
      { ingredientId: ing.bun.id, qty: 1000 },
      { ingredientId: ing.chicken.id, qty: 150_000, yieldBps: 9000 },
      { subRecipe: 'dragon-sauce', qty: 20_000 },
    ],
  });
  for (const id of [ing.chicken.id, ing.bun.id, ing.mayo.id, ing.chili.id])
    await p.stock.setConfig(owner, o1.id, id, {
      minStock: 0,
      reorderPoint: id === ing.chicken.id ? 3_000_000 : 0,
      reorderQty: 10_000_000,
    });
  return ing;
}

test('unit conversion is exact', async () => {
  const mayo = { name: 'Mayo', baseUnit: 'ml', conversions: { cup: { num: 240 } } };
  assert.equal(toBase(mayo, '0.25', 'l'), 250_000);
  assert.equal(toBase(mayo, '1.5', 'cup'), 360_000);
  assert.equal(fromBase(mayo, 360_000, 'cup'), '1.5');
  assert.equal(fromBase(mayo, 250_000, 'l'), '0.25');
  assert.throws(() => toBase(mayo, '1', 'kg'), /cannot be converted/);
  assert.throws(() => toBase(mayo, '1.0001', 'l'));
});

test('E2E 3: purchase order -> goods receipt -> stock -> recipe consumption -> food cost', async () => {
  const f = await seed();
  const { p, owner, staff, o1, items } = f;
  const ing = await setup(f);
  const sup = await p.procurement.saveSupplier(owner, { name: 'Fresh Poultry Co', paymentTermsDays: 7 });
  const po = await p.procurement.createPO(staff.mgr1, o1.id, {
    supplierId: sup.id,
    lines: [
      { ingredientId: ing.chicken.id, qty: '10', unit: 'kg', unitPrice: 24000 },
      { ingredientId: ing.bun.id, qty: '100', unit: 'pcs', unitPrice: 1000 },
      { ingredientId: ing.mayo.id, qty: '5', unit: 'l', unitPrice: 20000 },
      { ingredientId: ing.chili.id, qty: '3', unit: 'l', unitPrice: 30000 },
    ],
  });
  assert.equal(po.data.total, 240000 + 100000 + 100000 + 90000);
  await assert.rejects(
    p.procurement.receive(staff.mgr1, po.id, [{ ingredientId: ing.bun.id, received: '1', unit: 'pcs' }]),
    /is draft/,
  );
  await p.procurement.sendPO(staff.mgr1, po.id);

  // first delivery: 6 kg of chicken arrives, 1 kg is rejected; the rest is complete
  const grn = await p.procurement.receive(staff.mgr1, po.id, [
    { ingredientId: ing.chicken.id, received: '6', rejected: '1', unit: 'kg', batch: 'B-17', expiry: '2026-12-12' },
    { ingredientId: ing.bun.id, received: '100', unit: 'pcs' },
    { ingredientId: ing.mayo.id, received: '5', unit: 'l' },
    { ingredientId: ing.chili.id, received: '3', unit: 'l' },
  ]);
  assert.equal(grn.data.lines[0].outstanding, 5_000_000, 'ordered 10 kg, accepted 5 kg, 5 kg still short');
  let levels = new Map((await p.stock.levels(staff.mgr1, o1.id)).map((l) => [l.ingredientId, l]));
  assert.deepEqual([levels.get(ing.chicken.id).onHand, levels.get(ing.chicken.id).value], [5_000_000, 120000]);
  assert.equal((await p.repo.require(owner, 'purchase_order', po.id)).data.status, 'partial');
  await assert.rejects(
    p.procurement.receive(staff.mgr1, po.id, [{ ingredientId: ing.chicken.id, received: '6', unit: 'kg' }]),
    /exceeds the ordered/,
  );

  // second delivery at the same PO price completes the order; price history and invoice match
  await p.procurement.receive(staff.mgr1, po.id, [{ ingredientId: ing.chicken.id, received: '5', unit: 'kg' }]);
  assert.equal((await p.repo.require(owner, 'purchase_order', po.id)).data.status, 'received');
  const hist = await p.procurement.priceHistory(staff.mgr1, sup.id, ing.chicken.id);
  assert.deepEqual(
    hist.map((h) => h.unitPrice),
    [24000, 24000],
  );
  const inv = await p.procurement.recordInvoice(staff.mgr1, po.id, {
    invoiceNo: 'SUP-INV-9',
    lines: [
      { ingredientId: ing.chicken.id, amount: 240000 },
      { ingredientId: ing.bun.id, amount: 105000 },
    ],
  });
  assert.equal(inv.data.status, 'variance');
  assert.equal(inv.data.variances[0].ingredientId, ing.bun.id);
  await assert.rejects(
    p.procurement.recordInvoice(staff.mgr1, po.id, { invoiceNo: 'SUP-INV-9', lines: [] }),
    /Duplicate/,
  );

  // sell and complete 2 burgers -> stock is consumed from the recipe with yield and sub-recipe expansion
  await p.shifts.open(staff.cash1, o1.id, { openingDenoms: {} });
  const order = await p.orders.create(staff.cash1, o1.id, {
    channel: 'take',
    items: [{ itemId: items.burger.id, qty: 2 }],
  });
  const k = (await p.repo.listAll(owner, 'kot', { outletId: o1.id }))[0];
  await p.kitchen.setStatus(staff.kit1, k.id, 'preparing');
  await p.kitchen.setStatus(staff.kit1, k.id, 'ready');
  await p.payments.pay(
    staff.cash1,
    order.id,
    { method: 'card', amount: order.data.totals.payable, reference: 'A1' },
    'card-key-0001',
  );
  await p.orders.transition(staff.cash1, order.id, 'completed');
  await p.bus.drainAll();
  await p.bus.drainAll();
  levels = new Map((await p.stock.levels(staff.mgr1, o1.id)).map((l) => [l.ingredientId, l]));
  assert.equal(levels.get(ing.chicken.id).onHand, 10_000_000 - 333_333, '2 x 150 g / 90% yield');
  assert.equal(levels.get(ing.bun.id).onHand, 100_000 - 2000);
  assert.equal(levels.get(ing.mayo.id).onHand, 5_000_000 - 24_000, '2 x 20 ml sauce x 60% mayo');
  assert.equal(levels.get(ing.chili.id).onHand, 3_000_000 - 16_000);

  // replaying the completion event does not consume twice
  const again = await p.stock.consumeOrder(f.owner, o1.id, {
    orderId: order.id,
    lines: [{ itemId: items.burger.id, qty: 2 }],
  });
  assert.equal(again.duplicate, true);
  assert.equal((await p.stock.levels(staff.mgr1, o1.id)).find((l) => l.ingredientId === ing.bun.id).onHand, 98_000);

  // food cost: weighted average cost x consumption against net sales
  const fc = await foodCost(p.repo, staff.acct1, o1.id, '2026-12-07', '2026-12-07');
  assert.equal(fc.orders, 1);
  assert.equal(fc.sales, order.data.totals.taxable);
  assert.equal(
    fc.consumption,
    fc.byIngredient.reduce((a, x) => a + x.cost, 0),
  );
  assert.ok(
    Math.abs(fc.consumption - 10960) <= 3,
    `2 x (bun 10 + chicken 40 + sauce 4.80) = 10960 paise, got ${fc.consumption}`,
  );
  assert.equal(fc.foodCostBps, Math.round((fc.consumption * 10000) / fc.sales));
  assert.ok(
    Math.abs((await p.stock.plateCost(staff.mgr1, o1.id, items.burger.id)) - 5480) <= 2,
    'plate cost at current average prices',
  );
});

test('WAC, wastage, transfer, count variance, low-stock alert and negative-stock prevention', async () => {
  const f = await seed();
  const { p, owner, staff, o1, o2 } = f;
  const rice = await p.stock.saveIngredient(owner, { name: 'Rice', baseUnit: 'g' });
  await p.stock.setConfig(owner, o1.id, rice.id, { minStock: 0, reorderPoint: 2_000_000, reorderQty: 20_000_000 });
  await p.stock.record(owner, o1.id, { ingredientId: rice.id, type: 'opening', qty: 10_000_000, value: 600000 }); // 10 kg at Rs 60
  await p.stock.record(owner, o1.id, { ingredientId: rice.id, type: 'purchase', qty: 10_000_000, value: 800000 }); // 10 kg at Rs 80
  assert.deepEqual(await p.repo.ledgerBalance(owner, 'stock', rice.id, { outletId: o1.id }), {
    qty: 20_000_000,
    amount: 1_400_000,
  });
  await p.stock.record(owner, o1.id, { ingredientId: rice.id, type: 'wastage', qty: -2_000_000, reason: 'Spoiled' });
  let lv = (await p.stock.levels(owner, o1.id))[0];
  assert.deepEqual([lv.onHand, lv.value], [18_000_000, 1_260_000], 'wasted at the 70/kg average');
  await assert.rejects(
    p.stock.record(owner, o1.id, { ingredientId: rice.id, type: 'wastage', qty: -1_000_000 }),
    /reason/,
  );
  await assert.rejects(
    p.stock.record(owner, o1.id, { ingredientId: rice.id, type: 'wastage', qty: -99_000_000, reason: 'oops' }),
    /Insufficient stock/,
  );

  // transfer carries cost with it
  await p.stock.transfer(owner, o1.id, o2.id, [{ ingredientId: rice.id, qty: 4_000_000 }]);
  const o2lv = (await p.stock.levels(owner, o2.id))[0];
  assert.deepEqual([o2lv.onHand, o2lv.value], [4_000_000, 280000]);
  lv = (await p.stock.levels(owner, o1.id))[0];
  assert.deepEqual([lv.onHand, lv.value], [14_000_000, 980000]);
  await assert.rejects(
    p.stock.transfer(staff.mgr1, o1.id, o2.id, [{ ingredientId: rice.id, qty: 1 }]),
    /Outlet not in scope/,
  );

  // count -> variance adjustment, then crossing the reorder point raises one low-stock event
  const [v] = await p.stock.count(owner, o1.id, [{ ingredientId: rice.id, counted: 13_500_000 }]);
  assert.equal(v.variance, -500_000);
  await p.stock.record(owner, o1.id, { ingredientId: rice.id, type: 'wastage', qty: -11_800_000, reason: 'Flood' });
  const events = await p.db.all("SELECT type FROM outbox WHERE type = 'stock.low'");
  assert.equal(events.length, 1);
  assert.equal((await p.stock.lowStock(owner, o1.id)).length, 1);
  assert.equal((await p.stock.valuation(owner, o1.id)) > 0, true);

  // stock never goes negative from sales: orders that cannot be made are refused
  const burger = f.items.burger;
  const chicken = await p.stock.saveIngredient(owner, { name: 'Patty', baseUnit: 'pcs' });
  await p.recipes.save(owner, {
    itemId: burger.id,
    name: 'Burger',
    components: [{ ingredientId: chicken.id, qty: 1000 }],
  });
  await p.stock.record(owner, o1.id, { ingredientId: chicken.id, type: 'opening', qty: 1000, value: 2000 });
  await p.orders.create(staff.cash1, o1.id, { channel: 'take', items: [{ itemId: burger.id, qty: 1 }] });
  await assert.rejects(
    p.orders.create(staff.cash1, o1.id, { channel: 'take', items: [{ itemId: burger.id, qty: 2 }] }),
    /Not enough stock/,
  );
});

test('recipes are versioned, reject cycles and unknown components', async () => {
  const f = await seed();
  const { p, owner } = f;
  const a = await p.stock.saveIngredient(owner, { name: 'Salt', baseUnit: 'g' });
  const v1 = await p.recipes.save(owner, {
    subKey: 'brine',
    name: 'Brine',
    yieldQty: 1000,
    components: [{ ingredientId: a.id, qty: 100 }],
  });
  const v2 = await p.recipes.save(owner, {
    subKey: 'brine',
    name: 'Brine',
    yieldQty: 1000,
    components: [{ ingredientId: a.id, qty: 120 }],
  });
  assert.equal(v2.data.version, 2);
  assert.equal((await p.repo.require(owner, 'recipe', v1.id)).data.status, 'archived');
  await p.recipes.save(owner, {
    subKey: 'marinade',
    name: 'Marinade',
    yieldQty: 1000,
    components: [{ subRecipe: 'brine', qty: 500 }],
  });
  await assert.rejects(
    p.recipes.save(owner, {
      subKey: 'brine',
      name: 'Brine',
      yieldQty: 1000,
      components: [{ subRecipe: 'marinade', qty: 1 }],
    }),
    /contain itself/,
  );
  await assert.rejects(
    p.recipes.save(owner, { subKey: 'x', name: 'X', components: [{ subRecipe: 'ghost', qty: 1 }] }),
    /Unknown sub-recipe/,
  );
  await assert.rejects(
    p.recipes.save(owner, {
      itemId: f.items.cake.id,
      subKey: 'x',
      name: 'Bad',
      components: [{ ingredientId: a.id, qty: 1 }],
    }),
    /exactly one/,
  );
  const { needs } = await p.recipes.flatten(owner, 'sub:marinade', 1000);
  assert.equal(needs.get(a.id), 60, '500/1000 of the marinade needs 500/1000 of brine = 60 salt');
});
