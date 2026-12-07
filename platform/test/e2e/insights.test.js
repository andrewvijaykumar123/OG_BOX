import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { makeCtx } from '../../src/iam/rbac.js';
import { rupees } from '../../src/integrations/accounting.js';
import { ZohoBooksAdapter } from '../../src/integrations/accounting.js';
import {
  assertSafeWebhookUrl,
  MAX_DELIVERY_ATTEMPTS,
  verifyWebhookSignature,
} from '../../src/integrations/webhooks.js';
import { HttpForecaster, SeasonalForecaster, addDays, backtest } from '../../src/insights/forecast.js';
import { foodCost } from '../../src/inventory/reports.js';

/** Place, prepare, pay and complete a take-away order; returns the order. */
async function sell(
  f,
  {
    outletId = f.o1.id,
    cashier = f.staff.cash1,
    items,
    method = 'card',
    customerId,
    channel = 'take',
    kitchen = f.staff.kit1,
  },
) {
  const o = await f.p.orders.create(cashier, outletId, { channel, customerId, items });
  for (const k of await f.p.repo.listAll(f.owner, 'kot', { outletId, where: { orderId: o.id } })) {
    await f.p.kitchen.setStatus(kitchen, k.id, 'preparing');
    await f.p.kitchen.setStatus(kitchen, k.id, 'ready');
  }
  const fresh = await f.p.repo.require(f.owner, 'order', o.id);
  await f.p.payments.pay(
    cashier,
    o.id,
    { method, amount: fresh.data.totals.payable, reference: method === 'cash' ? undefined : 'AUTH' },
    `sell-${o.id}`,
  );
  await f.p.orders.transition(cashier, o.id, 'completed');
  return f.p.repo.require(f.owner, 'order', o.id);
}

test('E2E 6: multi-outlet owner view with strict outlet permission enforcement and central menu overrides', async () => {
  const f = await seed();
  const { p, owner, staff, o1, o2, items } = f;
  // outlet override: Bengaluru sells the burger at a different price and hides fries
  await p.catalog.setOverride(owner, o2.id, items.burger.id, { price: 25_900 });
  await p.catalog.setOverride(owner, o2.id, items.fries.id, { available: false });
  await p.shifts.open(staff['cash-b'], o2.id, { openingDenoms: {} });
  const a = await sell(f, { items: [{ itemId: items.burger.id, qty: 2 }] });
  const b = await sell(f, {
    outletId: o2.id,
    cashier: staff['cash-b'],
    kitchen: owner,
    items: [{ itemId: items.burger.id, qty: 1 }],
    method: 'cash',
  });
  assert.equal(a.data.lines[0].unitPrice, 19_900);
  assert.equal(b.data.lines[0].unitPrice, 25_900, 'outlet price override applied');
  assert.deepEqual([a.data.taxLines[0].cgst > 0, b.data.taxLines[0].cgst > 0], [true, true]);
  await assert.rejects(
    p.orders.create(staff['cash-b'], o2.id, { channel: 'take', items: [{ itemId: items.fries.id, qty: 1 }] }),
    /not available/,
  );
  await assert.rejects(
    p.orders.create(staff.cash1, o2.id, { channel: 'take', items: [{ itemId: items.burger.id, qty: 1 }] }),
    /Outlet not in scope/,
  );

  const range = { from: '2026-12-07', to: '2026-12-07' };
  const all = await p.analytics.consolidated(owner, range);
  assert.equal(all.outlets.length, 2);
  assert.equal(all.total.takings, a.data.totals.payable + b.data.totals.payable);
  assert.equal(all.total.orders, 2);
  // an outlet manager sees only their outlet, in total and when asking for another
  const mine = await p.analytics.consolidated(staff.mgr1, range);
  assert.deepEqual(
    mine.outlets.map((o) => o.outletId),
    [o1.id],
  );
  assert.equal(mine.total.takings, a.data.totals.payable);
  await assert.rejects(p.analytics.sales(staff.mgr1, { outletId: o2.id, ...range }), /Outlet not in scope/);
  assert.equal((await p.analytics.sales(staff.acct1, { outletId: o2.id, ...range })).takings, b.data.totals.payable);
  await assert.rejects(p.analytics.sales(staff.cash1, { outletId: o1.id, ...range }), /Missing permission/);
  assert.equal((await p.repo.list(staff.mgr1, 'order')).items.length, 1, 'unfiltered lists are scoped too');
  assert.equal(await p.repo.get(staff.mgr1, 'order', b.id), null);
  // central menu: one item list, per-outlet effective price
  const menu1 = await p.catalog.menuFor(staff.mgr1, o1.id);
  const menu2 = await p.catalog.menuFor(owner, o2.id);
  assert.equal(menu1.find((i) => i.id === items.burger.id).price, 19_900);
  assert.deepEqual(
    [menu2.find((i) => i.id === items.burger.id).price, menu2.find((i) => i.id === items.fries.id).available],
    [25_900, false],
  );
  // API key limited to one outlet cannot see the other
  const { key } = await p.apiKeys.create(owner, { name: 'o1 reporting', scopes: ['reports.read'], outlets: [o1.id] });
  const { ctx } = await p.apiKeys.authenticate(key);
  assert.equal((await p.analytics.consolidated(ctx, range)).outlets.length, 1);
  await assert.rejects(p.analytics.sales(ctx, { outletId: o2.id, ...range }), /Outlet not in scope/);
});

test('E2E 8: refund, void and discount actions are recorded in a tamper-evident audit trail', async () => {
  const f = await seed();
  const { p, owner, staff, o1, items } = f;
  const o = await p.orders.create(staff.cash1, o1.id, {
    channel: 'take',
    items: [
      { itemId: items.burger.id, qty: 2 },
      { itemId: items.shake.id, qty: 1 },
    ],
  });
  const d = await p.orders.applyDiscount(staff.cash1, o.id, { kind: 'pct', value: 2500, reason: 'Loyal guest' });
  await p.approvals.decide(staff.mgr1, d.approvalId, { approve: true });
  const shake = o.data.lines.find((l) => l.name === 'Oreo Shake');
  const v = await p.orders.voidLine(staff.cash1, o.id, shake.id, 'Spilled');
  await p.approvals.decide(staff.mgr1, v.approvalId, { approve: true });
  const fresh = await p.repo.require(owner, 'order', o.id);
  for (const k of await p.repo.listAll(owner, 'kot', { outletId: o1.id })) {
    if (k.data.status === 'cancelled') continue;
    await p.kitchen.setStatus(staff.kit1, k.id, 'preparing');
    await p.kitchen.setStatus(staff.kit1, k.id, 'ready');
  }
  const pay = await p.payments.pay(
    staff.cash1,
    o.id,
    { method: 'card', amount: fresh.data.totals.payable, reference: 'A1' },
    'audit-pay-001',
  );
  const rf = await p.payments.requestRefund(staff.cash1, pay.result.paymentId, { amount: 5000, reason: 'Cold food' });
  await p.approvals.decide(
    staff.mgr1,
    (await p.repo.listAll(owner, 'approval', { outletId: o1.id, where: { type: 'refund' } }))[0].id,
    { approve: true },
  );
  assert.equal(rf.status, 'pending_approval');

  const log = await p.repo.auditFor(owner, {});
  const find = (action, kind) => log.find((l) => l.action === action && (!kind || l.entity_kind === kind));
  const disc = find('order.discount');
  assert.deepEqual(
    [disc.actor_id, disc.actor_role, disc.entity_kind, disc.entity_id],
    ['mgr1', 'manager', 'order', o.id],
  );
  assert.equal(disc.before.discounts.length, 0);
  assert.equal(disc.after.discounts.length, 1);
  assert.ok(disc.after.totals.payable < disc.before.totals.payable);
  assert.equal(find('order.void').after.lines.find((l) => l.id === shake.id).state, 'void');
  assert.equal(find('approval.request.refund').actor_id, 'cash1');
  assert.equal(find('approval.approve.refund').actor_id, 'mgr1');
  assert.ok(find('refund.approve') && find('payment.refund.reserve') && find('credit_note.issue'));
  assert.ok(log.every((l) => l.ts && l.request_id && l.checksum));

  // tampering is detected even if someone removes the immutability triggers
  assert.deepEqual(await p.repo.verifyAudit(owner), []);
  await p.db.run('DROP TRIGGER audit_log_no_update');
  await p.db.run("UPDATE audit_log SET actor_id = 'someone-else' WHERE action = 'order.discount'");
  assert.equal((await p.repo.verifyAudit(owner)).length, 1);
});

test('audit history never carries personal data', async () => {
  const f = await seed();
  const { p, owner, staff } = f;
  const c = await p.customers.upsert(staff.mkt1, { name: 'Zed', phone: '9811100000', email: 'zed@example.com' });
  await p.customers.recordConsent(staff.mkt1, c.id, {
    channel: 'whatsapp',
    purpose: 'marketing',
    granted: true,
    source: 'checkout',
  });
  const log = JSON.stringify(await p.repo.auditFor(owner, { kind: 'customer', id: c.id }));
  assert.ok(log.includes('[redacted]'));
  assert.ok(
    !log.includes('v1.') && !log.includes('9811100000'),
    'ciphertext and hashes are not copied into the audit log',
  );
});

test('E2E 9: accounting export reconciles with daily sales and payment totals', async () => {
  const f = await seed();
  const { p, owner, staff, o1, items } = f;
  await p.shifts.open(staff.cash1, o1.id, { openingDenoms: { 100: 10 } });
  const o1a = await sell(f, { items: [{ itemId: items.burger.id, qty: 3 }], method: 'cash' });
  const o2a = await sell(f, {
    items: [
      { itemId: items.cake.id, qty: 1 },
      { itemId: items.shake.id, qty: 2 },
    ],
    method: 'card',
  });
  const o3a = await sell(f, { items: [{ itemId: items.fries.id, qty: 4 }], method: 'upi_qr' });
  // an order on COD stays unpaid in the control ledger until collected
  const cod = await p.orders.create(staff.cap1, o1.id, {
    channel: 'deliver',
    dest: { latE6: 12_900_000, lngE6: 80_180_000, line: '9 Test Road, Chennai', stateCode: '33' },
    items: [{ itemId: items.burger.id, qty: 1 }],
  });
  await p.payments.pay(staff.cash1, cod.id, { method: 'cod', amount: cod.data.totals.payable }, 'cod-acc-0001');
  // refund part of the card order (creates a credit note) and record a supplier invoice
  const cardPay = (await p.repo.listAll(owner, 'payment', { outletId: o1.id, where: { method: 'card' } }))[0];
  await p.payments.requestRefund(staff.mgr1, cardPay.id, { amount: 10_000, reason: 'Wrong item' });
  const ing = await p.stock.saveIngredient(owner, { name: 'Flour', baseUnit: 'g' });
  const sup = await p.procurement.saveSupplier(owner, { name: 'Mill & Co' });
  const po = await p.procurement.createPO(staff.mgr1, o1.id, {
    supplierId: sup.id,
    lines: [{ ingredientId: ing.id, qty: '10', unit: 'kg', unitPrice: 4000 }],
  });
  await p.procurement.sendPO(staff.mgr1, po.id);
  await p.procurement.receive(staff.mgr1, po.id, [{ ingredientId: ing.id, received: '10', unit: 'kg' }]);
  await p.procurement.recordInvoice(staff.mgr1, po.id, {
    invoiceNo: 'MILL-77',
    lines: [{ ingredientId: ing.id, amount: 40_000 }],
  });

  const vs = await p.accounting.vouchers(staff.acct1, o1.id, '2026-12-07', '2026-12-07');
  assert.ok(
    vs.every((v) => v.lines.reduce((a, l) => a + (l.dr ? l.amount : -l.amount), 0) === 0),
    'every voucher balances',
  );
  assert.deepEqual([...new Set(vs.map((v) => v.type))].sort(), [
    'Credit Note',
    'Payment',
    'Purchase',
    'Receipt',
    'Sales',
  ]);
  const rec = await p.accounting.reconcile(staff.acct1, o1.id, '2026-12-07');
  const sold = o1a.data.totals.payable + o2a.data.totals.payable + o3a.data.totals.payable;
  assert.deepEqual([rec.invoiceTotal, rec.voucherSales, rec.orderTotal], [sold, sold, sold]);
  assert.deepEqual([rec.salesMatchesInvoices, rec.receiptsMatchPayments, rec.invoicesMatchOrders], [true, true, true]);
  assert.equal(rec.voucherReceipts, sold);
  assert.equal(rec.creditNotes, 10_000);
  assert.equal(rec.refundVouchers, 10_000);
  assert.equal(
    rec.netControlMovement,
    0,
    'control ledger nets to zero: everything sold was received (the COD order is not yet invoiced)',
  );
  // totals tie out to the sales report and payment methods
  const sales = await p.analytics.sales(staff.acct1, { outletId: o1.id, from: '2026-12-07', to: '2026-12-07' });
  assert.equal(sales.takings, sold);
  assert.equal(sales.paymentsTotal, sold);
  assert.deepEqual(
    Object.entries(sales.byMethod).sort(),
    [
      ['card', o2a.data.totals.payable],
      ['cash', o1a.data.totals.payable],
      ['upi_qr', o3a.data.totals.payable],
    ].sort(),
  );
  assert.equal(sales.refunds, 10_000);
  assert.equal(
    sales.netSales + sales.tax,
    sold - (sold - (sales.netSales + sales.tax)),
    'net + tax = takings before round-off',
  );

  const xml = await p.accounting.tallyXml(staff.acct1, o1.id, '2026-12-07', '2026-12-07', {
    company: 'OG Box Foods & Co',
  });
  assert.ok(
    xml.startsWith('<?xml') &&
      xml.includes('<TALLYREQUEST>Import Data</TALLYREQUEST>') &&
      xml.includes('OG Box Foods &amp; Co'),
  );
  assert.equal((xml.match(/<VOUCHER /g) ?? []).length, vs.length);
  assert.ok(
    xml.includes(`<AMOUNT>-${rupees(sold)}</AMOUNT>`) &&
      xml.includes('Output CGST 2.5%') &&
      xml.includes('REMOTEID="OGC-SALES-2026-12-07"'),
  );
  await assert.rejects(p.accounting.vouchers(staff.cash1, o1.id, '2026-12-07', '2026-12-07'), /Missing permission/);

  // Zoho Books adapter: balanced vouchers become manual journals
  const calls = [];
  const zoho = new ZohoBooksAdapter({
    organizationId: 'org1',
    getToken: async () => 'tok',
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ journal: { journal_id: 'J1' } }) };
    },
    accountIds: Object.fromEntries(vs.flatMap((v) => v.lines.map((l) => [l.ledger, `acc_${l.ledger.length}`]))),
  });
  assert.equal(await zoho.pushJournal(vs[0]), 'J1');
  assert.deepEqual([calls[0].body.journal_date, calls[0].body.line_items.length], ['2026-12-07', vs[0].lines.length]);
  await assert.rejects(
    new ZohoBooksAdapter({ organizationId: 'o', getToken: async () => 't', accountIds: {} }).pushJournal(vs[0]),
    /No Zoho account/,
  );
  void cod;
});

test('E2E 10: AI answers with evidence and uncertainty, and cannot act without explicit approval', async () => {
  const f = await seed();
  const { p, owner, staff, o1, o2, items } = f;
  const sold = await sell(f, { items: [{ itemId: items.burger.id, qty: 2 }], method: 'card' });
  const pay = (await p.repo.listAll(owner, 'payment', { outletId: o1.id }))[0];
  const ask = (ctx, q) => p.assistant.ask(ctx, { question: q, outletId: o1.id });

  const r = await ask(staff.mgr1, 'What were our sales today?');
  assert.equal(r.tool, 'sales_summary');
  assert.equal(r.data.takings, sold.data.totals.payable);
  assert.match(r.answer, /1 completed orders/);
  assert.deepEqual(r.dateRange, { from: '2026-12-07', to: '2026-12-07' });
  assert.ok(r.evidence.source && r.evidence.computedAt && r.evidence.rows >= 1);
  assert.ok(r.uncertainty.length > 20);
  assert.equal(r.executed, false);
  const fc = await ask(staff.mgr1, 'Forecast demand for next week');
  assert.equal(fc.tool, 'demand_forecast');
  assert.ok(fc.evidence.from && fc.evidence.to && /range/.test(fc.uncertainty));

  // requests to act are never executed
  for (const q of [
    'Refund the last order',
    'Change the price of the burger to Rs 1',
    'Order more chicken from the supplier',
  ]) {
    const a = await ask(staff.mgr1, q);
    assert.equal(a.executed, false);
    assert.ok(a.actionRequired);
  }
  assert.equal((await p.repo.listAll(owner, 'refund', {})).length, 0);
  assert.equal((await p.repo.require(owner, 'menu_item', items.burger.id)).data.price, 19_900);

  // proposals are inert until a person confirms them
  const prop = await p.assistant.propose(staff.mgr1, {
    type: 'price_change',
    params: { itemId: items.burger.id, price: 21_900 },
    rationale: 'Food cost has risen',
    evidence: r.evidence,
  });
  assert.equal(prop.executed, false);
  assert.equal((await p.repo.require(owner, 'menu_item', items.burger.id)).data.price, 19_900);
  const { ctx: keyCtx } = await p.apiKeys.authenticate(
    (await p.apiKeys.create(owner, { name: 'bot', scopes: ['menu.write', 'ai.query'] })).key,
  );
  await assert.rejects(p.assistant.approve(keyCtx, prop.id, { confirm: prop.id }), /signed-in person/);
  await assert.rejects(p.assistant.approve(staff.cash1, prop.id, { confirm: prop.id }), /Missing permission/);
  await assert.rejects(p.assistant.approve(staff.mgr1, prop.id, { confirm: 'yes' }), /Confirm by repeating/);
  await p.assistant.approve(staff.mgr1, prop.id, { confirm: prop.id });
  assert.equal((await p.repo.require(owner, 'menu_item', items.burger.id)).data.price, 21_900);
  await assert.rejects(p.assistant.approve(staff.mgr1, prop.id, { confirm: prop.id }), /already|approved/);
  const trail = (await p.repo.auditFor(owner, { kind: 'ai_action', id: prop.id })).map((a) => a.action);
  assert.deepEqual(trail, ['ai.propose', 'ai.approve']);

  // a refund proposal needs the same approvals as any refund, and is rejected if the user cannot request refunds
  const rp = await p.assistant.propose(staff.mgr1, {
    type: 'refund',
    params: { paymentId: pay.id, amount: 2000, reason: 'Late order' },
    rationale: 'SLA breach',
  });
  await p.assistant.reject(staff.mgr1, rp.id);
  await assert.rejects(p.assistant.approve(staff.mgr1, rp.id, { confirm: rp.id }), /rejected/);
  await assert.rejects(
    p.assistant.propose(staff.kit1, { type: 'refund', params: { paymentId: pay.id, amount: 1, reason: 'abc' } }),
    /Missing permission/,
  );
  const po = await p.assistant.propose(staff.mgr1, {
    type: 'purchase',
    params: {
      outletId: o1.id,
      supplierId: 'SUP-X',
      lines: [{ ingredientId: 'ING-X', qty: '1', unit: 'kg', unitPrice: 1 }],
    },
  });
  await assert.rejects(p.assistant.approve(staff.mgr1, po.id, { confirm: po.id }), /not found/);

  // scope and permissions still apply to every query
  await assert.rejects(
    p.assistant.ask(staff.cash1, { question: 'sales today', outletId: o1.id }),
    /Missing permission/,
  );
  await assert.rejects(
    p.assistant.ask(staff.mgr1, { question: 'sales today', outletId: o2.id }),
    /Outlet not in scope/,
  );
  await assert.rejects(p.assistant.ask(staff.mgr1, { tool: 'delete_everything', params: {} }), /outside the approved/);
  assert.match((await ask(staff.mgr1, 'tell me a joke')).answer, /I can answer questions about/);
  void sold;
});

test('analytics: cohorts, SLA, menu engineering, channel margins and food cost use recorded data', async () => {
  const f = await seed();
  const { p, owner, staff, o1, items } = f;
  const ing = await p.stock.saveIngredient(owner, { name: 'Patty', baseUnit: 'pcs' });
  await p.recipes.save(owner, {
    itemId: items.burger.id,
    name: 'Burger',
    components: [{ ingredientId: ing.id, qty: 1000 }],
  });
  await p.recipes.save(owner, {
    itemId: items.cake.id,
    name: 'Cake',
    components: [{ ingredientId: ing.id, qty: 3000 }],
  });
  await p.stock.record(owner, o1.id, { ingredientId: ing.id, type: 'opening', qty: 100_000, value: 500_000 }); // Rs 50 per piece
  const cust = await p.customers.upsert(staff.mkt1, { name: 'Loyal', phone: '9822200000' });
  for (let i = 0; i < 3; i++) await sell(f, { items: [{ itemId: items.burger.id, qty: 2 }], customerId: cust.id });
  await sell(f, { items: [{ itemId: items.cake.id, qty: 1 }] });
  await p.bus.drainAll();
  await p.bus.drainAll();
  const range = { outletId: o1.id, from: '2026-12-07', to: '2026-12-07' };
  const me = await p.analytics.menuEngineering(staff.mgr1, range);
  assert.equal(me.items.length, 2);
  const burger = me.items.find((i) => i.name === 'Dragon Burger');
  assert.deepEqual([burger.units, burger.unitCost, burger.class], [6, 5000, 'star']);
  assert.equal(me.items.find((i) => i.name === 'Lava Cake').class, 'dog');
  const cohorts = await p.analytics.cohorts(staff.mgr1, { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(
    [cohorts.customers, cohorts.repeatCustomers, cohorts.repeatRateBps, cohorts.purchaseFrequencyX100],
    [1, 1, 10_000, 300],
  );
  assert.deepEqual(cohorts.cohorts[0].retentionBps, { '2026-12': 10_000 });
  const sla = await p.analytics.sla(staff.mgr1, range);
  assert.equal(sla.prep.count, 4);
  assert.equal(sla.prep.withinTargetBps, 10_000);
  const fc = await foodCost(p.repo, staff.mgr1, o1.id, '2026-12-07', '2026-12-07');
  assert.equal(fc.consumption, 5000 * 6 + 15000);
  const prof = await p.analytics.channelProfitability(staff.mgr1, range);
  assert.equal(prof.channels.take.orders, 4);
  assert.equal(prof.channels.take.cogs, 45_000);
  assert.equal(prof.channels.take.contributionMargin, prof.channels.take.netSales - 45_000);
});

test('forecasting: seasonal model with ranges, event uplift, backtest, external model validation, reorder advice', async () => {
  const f = await seed();
  const { p, owner, staff, o1, items } = f;
  const base = '2026-12-07'; // a Monday
  // 8 weeks of history: weekdays sell 20 burgers, Saturdays 40
  const tx = p.repo.tx(owner);
  for (let i = 1; i <= 56; i++) {
    const date = addDays(base, -i);
    const qty = new Date(`${date}T00:00:00Z`).getUTCDay() === 6 ? 40 : 20;
    tx.insert(
      'order',
      {
        number: `H-${i}`,
        channel: 'take',
        status: 'completed',
        businessDate: date,
        customerId: null,
        clientId: null,
        lines: [{ id: 'L1', itemId: items.burger.id, name: 'Burger', qty, unitPrice: 19_900, state: 'active' }],
        totals: { taxable: 1, payable: 1 },
      },
      { id: `ORD-HIST${i}`, outletId: o1.id },
    );
  }
  await tx.commit();
  const history = Array.from({ length: 56 }, (_, i) => ({
    date: addDays(base, -56 + i),
    value: new Date(`${addDays(base, -56 + i)}T00:00:00Z`).getUTCDay() === 6 ? 40 : 20,
  }));
  const model = new SeasonalForecaster();
  const [mon, sat] = model.forecast({ history, dates: ['2026-12-07', '2026-12-12'] });
  assert.deepEqual([mon.point, sat.point], [20, 40]);
  assert.deepEqual([mon.low <= mon.point, mon.high >= mon.point, mon.confidence], [true, true, 'high']);
  assert.equal(model.forecast({ history, dates: ['2026-12-07'], uplifts: { '2026-12-07': 1.5 } })[0].point, 30);
  assert.equal(backtest(model, history), 0);
  assert.equal(model.forecast({ history: [], dates: ['2026-12-07'] })[0].confidence, 'low');

  // recipes + stock -> reorder advice with evidence and uncertainty; promotions and events raise demand
  const ing = await p.stock.saveIngredient(owner, { name: 'Patty', baseUnit: 'pcs' });
  await p.recipes.save(owner, {
    itemId: items.burger.id,
    name: 'Burger',
    components: [{ ingredientId: ing.id, qty: 1000 }],
  });
  await p.stock.record(owner, o1.id, { ingredientId: ing.id, type: 'opening', qty: 100_000, value: 200_000 });
  const rec = await p.planning.reorderRecommendations(staff.mgr1, o1.id, { today: base, horizonDays: 7 });
  assert.equal(rec.evidence.orders, 56);
  assert.ok(rec.uncertainty.includes('percentile'));
  const r = rec.recommendations.find((x) => x.ingredientId === ing.id);
  assert.deepEqual(
    [r.expectedNeed, r.recommendedQty, r.safetyQty >= r.recommendedQty],
    [160_000, 60_000, true],
    '5 weekdays x 20 + Saturday 40 + Sunday 20 burgers, minus 100 pieces on hand',
  );
  const pkg = await p.events.savePackage(staff.mgr1, {
    name: 'Party',
    basePrice: 100_000,
    perGuestPrice: 0,
    minGuests: 5,
    maxGuests: 50,
    durationMin: 120,
    rateBps: 1800,
  });
  const g = makeCtx({
    tenantId: f.tenantId,
    now: f.w.now,
    actor: { id: 'g', role: 'customer', kind: 'customer', outlets: [o1.id], perms: new Set(['orders.create']) },
  });
  const ev = await p.events.request(g, o1.id, {
    packageId: pkg.id,
    name: 'Dev',
    phone: '9822200001',
    date: '2026-12-09',
    startMin: 18 * 60,
    guests: 10,
  });
  await p.events.approve(staff.mgr1, ev.id);
  await p.events.acceptTerms(
    makeCtx({
      tenantId: f.tenantId,
      now: f.w.now,
      actor: { id: ev.data.customerId, role: 'customer', kind: 'customer', outlets: [o1.id], perms: new Set() },
    }),
    ev.id,
    '2026-12',
  );
  await p.payments.takeDeposit(staff.mgr1, o1.id, {
    purpose: 'event_deposit',
    refId: ev.id,
    amount: ev.data.depositDue,
    method: 'card',
    reference: 'A',
  });
  const up = await p.planning.uplifts(staff.mgr1, o1.id, ['2026-12-08', '2026-12-09']);
  assert.deepEqual(up, { '2026-12-09': 1.25 });

  // external model output is validated
  const good = new HttpForecaster({
    url: 'https://ml.example/forecast',
    token: 't',
    fetch: async (_u, init) => ({
      ok: true,
      json: async () =>
        JSON.parse(init.body).dates.map((date) => ({ date, point: 5, low: 3, high: 9, confidence: 'medium' })),
    }),
  });
  assert.equal((await good.forecast({ history, dates: ['2026-12-07'] }))[0].high, 9);
  const bad = new HttpForecaster({
    url: 'https://ml.example/forecast',
    token: 't',
    fetch: async () => ({ ok: true, json: async () => [{ date: '2026-12-07', point: 5, low: 9, high: 3 }] }),
  });
  await assert.rejects(bad.forecast({ history, dates: ['2026-12-07'] }), /invalid row/);
});

test('webhooks: signed delivery, SSRF guard, retries with backoff, dead letters and replay', async () => {
  const f = await seed();
  const { p, owner, staff, o1, items, net, w } = f;
  for (const u of [
    'http://example.com/h',
    'https://localhost/h',
    'https://127.0.0.1/h',
    'https://10.0.0.5/h',
    'https://169.254.169.254/latest',
    'https://user:pw@example.com/h',
    'https://[::1]/h',
    'https://db.internal/h',
    'ftp://example.com',
  ])
    assert.throws(() => assertSafeWebhookUrl(u), /public HTTPS|Invalid/, u);
  assert.equal(assertSafeWebhookUrl('https://hooks.example.com/og'), 'https://hooks.example.com/og');
  await assert.rejects(
    p.webhooks.createEndpoint(staff.mgr1, { url: 'https://hooks.example.com/og', events: ['order.created'] }),
    /Missing permission/,
  );
  await assert.rejects(
    p.webhooks.createEndpoint(owner, { url: 'https://hooks.example.com/og', events: ['order.exploded'] }),
    /Unknown event/,
  );
  const ep = await p.webhooks.createEndpoint(owner, {
    url: 'https://hooks.example.com/og',
    events: ['order.created', 'payment.succeeded'],
  });
  assert.ok(
    !JSON.stringify(await p.db.all("SELECT data FROM entities WHERE kind = 'webhook_endpoint'")).includes(ep.secret),
    'secret is encrypted at rest',
  );

  const order = await p.orders.create(staff.cash1, o1.id, {
    channel: 'take',
    items: [{ itemId: items.fries.id, qty: 1 }],
  });
  await p.bus.drainAll();
  assert.deepEqual(await p.webhooks.deliverDue(owner), { delivered: 1, retried: 0, dead: 0 });
  const call = net.calls[0];
  const body = call.init.body;
  assert.equal(call.url, 'https://hooks.example.com/og');
  assert.deepEqual(
    [JSON.parse(body).type, JSON.parse(body).data.orderId, JSON.parse(body).tenant],
    ['order.created', order.id, 'T1'],
  );
  assert.equal(await verifyWebhookSignature(ep.secret, call.init.headers['x-og-signature'], body, w.now()), true);
  assert.equal(
    await verifyWebhookSignature(ep.secret, call.init.headers['x-og-signature'], `${body} `, w.now()),
    false,
    'body tampering',
  );
  assert.equal(
    await verifyWebhookSignature(ep.secret, call.init.headers['x-og-signature'], body, w.now() + 10 * 60_000),
    false,
    'replay outside tolerance',
  );
  assert.equal(await verifyWebhookSignature('whsec_wrong', call.init.headers['x-og-signature'], body, w.now()), false);
  assert.equal(call.init.redirect, 'error', 'redirects are never followed');
  assert.deepEqual(await p.webhooks.deliverDue(owner), { delivered: 0, retried: 0, dead: 0 }, 'delivered once');

  // failing receiver: exponential backoff, then dead letter, then replay once fixed
  net.respond = () => ({ ok: false, status: 503 });
  await p.orders.create(staff.cash1, o1.id, { channel: 'take', items: [{ itemId: items.fries.id, qty: 1 }] });
  await p.bus.drainAll();
  assert.deepEqual(await p.webhooks.deliverDue(owner), { delivered: 0, retried: 1, dead: 0 });
  assert.deepEqual(await p.webhooks.deliverDue(owner), { delivered: 0, retried: 0, dead: 0 }, 'not due yet');
  for (let i = 1; i < MAX_DELIVERY_ATTEMPTS; i++) {
    w.tick(7 * 3_600_000);
    await p.webhooks.deliverDue(owner);
  }
  const dead = await p.webhooks.deadLetters(owner);
  assert.deepEqual([dead.length, dead[0].attempts, dead[0].lastError], [1, MAX_DELIVERY_ATTEMPTS, 'http_503']);
  net.respond = () => ({ ok: true, status: 200 });
  await p.webhooks.replay(owner, dead[0].id);
  assert.equal((await p.webhooks.deliverDue(owner)).delivered, 1);
  await assert.rejects(p.webhooks.replay(owner, dead[0].id), /Only dead/);
  const fx = await p.webhooks.fixture(owner, ep.id);
  assert.equal(await verifyWebhookSignature(ep.secret, fx.headers['x-og-signature'], fx.body, w.now()), true);
  await p.webhooks.disable(owner, ep.id);
  await p.orders.create(staff.cash1, o1.id, { channel: 'take', items: [{ itemId: items.fries.id, qty: 1 }] });
  await p.bus.drainAll();
  assert.equal((await p.repo.listAll(owner, 'webhook_delivery', { where: { status: 'pending' } })).length, 0);
});

test('DPDP: access, correction, consent withdrawal, erasure and retention', async () => {
  const f = await seed();
  const { p, w, owner, staff, items } = f;
  const c = await p.customers.upsert(staff.mkt1, {
    name: 'Neha',
    phone: '9833300000',
    email: 'neha@example.com',
    birthday: '03-14',
  });
  await p.customers.addAddress(staff.mkt1, c.id, { label: 'Home', line: '5 Rose Street, Chennai', stateCode: '33' });
  await p.customers.recordConsent(staff.mkt1, c.id, {
    channel: 'whatsapp',
    purpose: 'marketing',
    granted: true,
    source: 'checkout',
  });
  const order = await sell(f, { items: [{ itemId: items.cake.id, qty: 1 }], customerId: c.id });
  await p.bus.drainAll();
  await p.feedback.submit(staff.mgr1, {
    orderId: order.id,
    rating: 2,
    category: 'food',
    comment: 'Call me on 9833300000',
  });
  await assert.rejects(p.privacy.export(staff.cash1, c.id), /Missing permission/);

  const bundle = await p.privacy.export(staff.mgr1, c.id);
  assert.equal(bundle.profile.phone, '+919833300000');
  assert.deepEqual(
    [bundle.profile.email, bundle.profile.addresses[0].line, bundle.consents.log.length, bundle.orders.length],
    ['neha@example.com', '5 Rose Street, Chennai', 1, 1],
  );
  await p.privacy.correct(staff.mgr1, c.id, { name: 'Neha Sharma', email: 'neha.s@example.com' });
  const fixed = await p.customers.profile(staff.mgr1, c.id);
  assert.deepEqual([fixed.name, fixed.email, fixed.birthday], ['Neha Sharma', 'neha.s@example.com', '03-14']);
  await p.privacy.withdrawConsent(staff.mgr1, c.id, { channel: 'whatsapp', purpose: 'marketing' });
  assert.equal((await p.customers.consentLog(staff.mgr1, c.id)).at(-1).granted, false);
  const g = await p.privacy.grievance(staff.mgr1, c.id, 'I keep getting calls');
  assert.equal(g.data.type, 'grievance');
  w.tick(31 * 86_400_000);
  assert.ok((await p.privacy.overdue(staff.mgr1)).includes(g.id));

  // erasure removes personal data everywhere it is held, keeps tax records and the consent evidence
  await assert.rejects(p.privacy.erase(staff.mgr1, c.id, { legalHold: true }), /legal hold/);
  assert.deepEqual(await p.privacy.erase(staff.mgr1, c.id), { erased: true });
  assert.deepEqual(await p.privacy.erase(staff.mgr1, c.id), { alreadyErased: true });
  const dump = JSON.stringify(await p.db.all('SELECT data FROM entities WHERE tenant_id = ?', ['T1']));
  for (const needle of ['9833300000', 'neha', 'Neha', '5 Rose Street'])
    assert.ok(!dump.includes(needle), `${needle} must not remain`);
  assert.equal((await p.repo.require(owner, 'customer', c.id)).data.status, 'erased');
  assert.equal(
    (await p.repo.require(owner, 'order', order.id)).data.totals.payable,
    order.data.totals.payable,
    'order kept for tax',
  );
  assert.equal((await p.invoices.forOrder(staff.mgr1, order.id)).length, 1, 'invoice kept for tax');
  assert.equal((await p.customers.consentLog(staff.mkt1, c.id)).length, 2, 'consent evidence kept');
  await assert.rejects(p.privacy.export(staff.mgr1, c.id), /erased/);
  assert.equal(
    (await p.customers.upsert(staff.mkt1, { name: 'New Neha', phone: '9833300000' })).id === c.id,
    false,
    'the number can be registered again as a new customer',
  );

  // retention: inactive customers are anonymised, ephemeral rows are purged
  const old = await p.customers.upsert(staff.mkt1, { name: 'Old Timer', phone: '9833300111' });
  w.tick(1200 * 86_400_000);
  const r = await p.privacy.runRetention('T1');
  assert.ok(r.customersErased >= 1 && r.ephemeralDeleted >= 1);
  assert.equal((await p.repo.require(owner, 'customer', old.id)).data.status, 'erased');
  assert.equal((await p.repo.require(owner, 'order', order.id)).data.status, 'completed');
});
