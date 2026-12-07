import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { makeCtx } from '../../src/iam/rbac.js';

const customerCtx = (f, id = 'cust-1') =>
  makeCtx({
    tenantId: f.tenantId,
    now: f.w.now,
    actor: {
      id,
      role: 'customer',
      kind: 'customer',
      outlets: [f.o1.id],
      perms: new Set(['orders.create', 'menu.read']),
    },
  });

test('E2E 1: QR dine-in -> KOT routing -> split bill -> payments -> invoices', async () => {
  const f = await seed();
  const { p, staff, items, o1 } = f;
  // 1. guest scans the table QR; signature is verified and a session opens
  const url = new URL(await p.tables.qrUrl(f.owner, f.tables[0]));
  const [, , , outletId, tableId] = url.pathname.split('/');
  const guest = customerCtx(f);
  await assert.rejects(p.tables.resolveQr(guest, outletId, tableId, 'deadbeef'), /Invalid table QR/);
  const table = await p.tables.resolveQr(guest, outletId, tableId, url.searchParams.get('s'));
  const session = await p.tables.openSession(guest, table.id, { guests: 2, source: 'qr' });
  assert.equal(
    (await p.tables.openSession(guest, table.id, { source: 'qr' })).id,
    session.id,
    're-scan returns the same session',
  );

  // 2. guest orders; prices come from the catalog, never the client
  const order = await p.orders.create(guest, o1.id, {
    channel: 'qr',
    tableSessionId: session.id,
    items: [
      { itemId: items.burger.id, qty: 2 },
      { itemId: items.fries.id, qty: 1 },
      { itemId: items.shake.id, qty: 1, notes: 'less ice' },
    ],
  });
  assert.equal(order.data.status, 'placed');
  assert.equal(order.data.totals.gross, 2 * 19900 + 9900 + 14900);
  assert.equal(order.data.totals.payable % 100, 0, 'round-off to rupee');

  // 3. KOTs are split per station
  const kots = (await p.repo.listAll(staff.kit1, 'kot', { outletId: o1.id })).sort(
    (a, b) => a.data.number - b.data.number,
  );
  assert.deepEqual(kots.map((k) => k.data.station).sort(), ['bar', 'fry', 'grill']);
  assert.equal(kots.find((k) => k.data.station === 'bar').data.items[0].notes, 'less ice');
  const board = await p.kitchen.board(staff.kit1, o1.id, { station: 'grill' });
  assert.equal(board.length, 1);
  assert.equal(board[0].sla, 'ok');
  f.w.tick(12 * 60_000);
  assert.equal((await p.kitchen.board(staff.kit1, o1.id))[0].sla, 'warn');
  f.w.tick(5 * 60_000);
  assert.equal((await p.kitchen.board(staff.kit1, o1.id))[0].sla, 'late');

  // 4. kitchen works the tickets; order follows
  for (const k of kots) {
    await p.kitchen.setStatus(staff.kit1, k.id, 'preparing');
    await p.kitchen.setStatus(staff.kit1, k.id, 'ready');
  }
  assert.equal((await p.repo.require(f.owner, 'order', order.id)).data.status, 'ready');
  await assert.rejects(p.kitchen.setStatus(staff.kit1, kots[0].id, 'preparing'), /only move forward/);
  await p.orders.transition(staff.cap1, order.id, 'served');

  // 5. split by item: burgers vs the rest
  const lines = order.data.lines;
  const split = await p.billing.split(staff.cap1, order.id, {
    mode: 'item',
    groups: [
      { label: 'Asha', lineIds: [lines[0].id] },
      { label: 'Ravi', lineIds: [lines[1].id, lines[2].id] },
    ],
  });
  assert.equal(split.bills.length, 2);
  const after = await p.repo.require(f.owner, 'order', order.id);
  assert.equal(after.data.totals.payable, split.bills[0].totals.payable + split.bills[1].totals.payable);

  // 6. cash needs a shift; card does not
  await assert.rejects(
    p.payments.pay(
      staff.cash1,
      order.id,
      { billId: split.bills[0].id, method: 'cash', amount: split.bills[0].totals.payable },
      'pay-key-0001',
    ),
    /Open a shift/,
  );
  const shift = await p.shifts.open(staff.cash1, o1.id, { openingDenoms: { 500: 2 } });
  const r1 = await p.payments.pay(
    staff.cash1,
    order.id,
    { billId: split.bills[0].id, method: 'cash', amount: split.bills[0].totals.payable, tendered: 50000 },
    'pay-key-0002',
  );
  assert.equal(r1.result.fullyPaid, false);
  assert.equal(r1.result.invoiceIds.length, 1);
  assert.equal(r1.result.change, 50000 - split.bills[0].totals.payable);
  const replay = await p.payments.pay(
    staff.cash1,
    order.id,
    { billId: split.bills[0].id, method: 'cash', amount: split.bills[0].totals.payable, tendered: 50000 },
    'pay-key-0002',
  );
  assert.equal(replay.replayed, true);
  const r2 = await p.payments.pay(
    staff.cash1,
    order.id,
    { billId: split.bills[1].id, method: 'card', amount: split.bills[1].totals.payable, reference: 'AUTH123' },
    'pay-key-0003',
  );
  assert.equal(r2.result.fullyPaid, true);

  // 7. two GST invoices, numbered sequentially, with CGST = SGST and a tax summary
  const invs = await p.invoices.forOrder(staff.cash1, order.id);
  assert.equal(invs.length, 2);
  assert.deepEqual(invs.map((i) => i.data.number).sort(), ['OGC-2627-000001', 'OGC-2627-000002']);
  for (const i of invs) {
    assert.equal(i.data.totals.cgst, i.data.totals.sgst);
    assert.equal(i.data.intraState, true);
    assert.equal(i.data.seller.stateCode, '33');
  }
  assert.equal(
    invs.reduce((a, i) => a + i.data.totals.payable, 0),
    after.data.totals.payable,
  );

  // 8. close the order and the session; the drawer count reconciles
  await p.orders.transition(staff.cap1, order.id, 'completed');
  await p.tables.closeSession(staff.cap1, session.id);
  assert.equal((await p.repo.require(f.owner, 'table', table.id)).data.status, 'free');
  const closed = await p.shifts.close(staff.cash1, shift.id, { countedDenoms: { 500: 2, 100: 3 } });
  const expected = 100000 + split.bills[0].totals.payable;
  assert.equal(closed.data.expectedCash, expected);
  assert.equal(closed.data.z.byMethod.cash, split.bills[0].totals.payable);
  assert.equal(closed.data.z.byMethod.card, split.bills[1].totals.payable);
});

test('POS: hold/resume, discounts need approval above policy, comps and voids are audited', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner } = f;
  const session = await p.tables.openSession(staff.cap1, f.tables[1].id, { guests: 2 });
  const order = await p.orders.create(staff.cap1, o1.id, {
    channel: 'dine',
    tableSessionId: session.id,
    hold: true,
    items: [
      { itemId: items.burger.id, qty: 2 },
      { itemId: items.cake.id, qty: 1 },
    ],
  });
  assert.equal(order.data.status, 'held');
  assert.equal((await p.repo.listAll(owner, 'kot', { outletId: o1.id })).length, 0, 'nothing is sent while held');
  assert.equal((await p.orders.resume(staff.cap1, order.id)).data.status, 'open');
  await p.orders.place(staff.cap1, order.id);
  assert.equal((await p.repo.listAll(owner, 'kot', { outletId: o1.id })).length, 2);

  // 5% is within policy; 30% needs a manager who is not the requester
  const small = await p.orders.applyDiscount(staff.cash1, order.id, {
    kind: 'pct',
    value: 500,
    reason: 'Regular guest',
  });
  assert.equal(small.applied, true);
  const big = await p.orders.applyDiscount(staff.cash1, order.id, {
    kind: 'pct',
    value: 3000,
    reason: 'Service delay',
  });
  assert.equal(big.applied, false);
  await assert.rejects(p.approvals.decide(staff.cash1, big.approvalId, { approve: true }), /Missing permission/);
  const before = (await p.repo.require(owner, 'order', order.id)).data.totals.payable;
  await p.approvals.decide(staff.mgr1, big.approvalId, { approve: true });
  const afterDiscount = await p.repo.require(owner, 'order', order.id);
  assert.ok(afterDiscount.data.totals.payable < before);
  assert.equal(afterDiscount.data.discounts.length, 2);
  await assert.rejects(p.approvals.decide(staff.mgr1, big.approvalId, { approve: true }), /already decided/);

  // a manager cannot approve a request they made themselves
  const own = await p.approvals.request(staff.mgr1, o1.id, {
    type: 'discount',
    orderId: order.id,
    amount: 1,
    reason: 'self service',
    payload: { kind: 'pct', value: 100, reason: 'x' },
  });
  await assert.rejects(p.approvals.decide(staff.mgr1, own.id, { approve: true }), /Requester cannot approve/);

  // comp requires approval for cashiers; manager does it directly; voiding a sent line needs approval too
  const cake = afterDiscount.data.lines.find((l) => l.name === 'Lava Cake');
  const v = await p.orders.voidLine(staff.cash1, order.id, cake.id, 'Guest changed mind');
  assert.equal(v.applied, false);
  await p.approvals.decide(staff.mgr1, v.approvalId, { approve: true });
  const voided = await p.repo.require(owner, 'order', order.id);
  assert.equal(voided.data.lines.find((l) => l.id === cake.id).state, 'void');
  const burger = voided.data.lines.find((l) => l.name === 'Dragon Burger');
  assert.equal((await p.orders.comp(staff.mgr1, order.id, burger.id, 'Birthday treat')).applied, true);
  assert.equal((await p.repo.require(owner, 'order', order.id)).data.totals.payable, 0);

  // every consequential action is in the immutable audit trail with actor and before/after
  const log = await p.repo.auditFor(owner, { kind: 'order', id: order.id });
  const actions = log.map((l) => l.action);
  for (const a of ['order.create', 'order.resume', 'order.discount', 'order.void', 'order.comp'])
    assert.ok(actions.includes(a), a);
  const comp = log.find((l) => l.action === 'order.comp');
  assert.equal(comp.actor_id, 'mgr1');
  assert.notEqual(JSON.stringify(comp.before), JSON.stringify(comp.after));
  assert.deepEqual(await p.repo.verifyAudit(owner), []);
});

test('table merge, transfer and session conflicts', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner, tables } = f;
  const a = await p.tables.openSession(staff.cap1, tables[0].id, { guests: 2 });
  const b = await p.tables.openSession(staff.cap1, tables[1].id, { guests: 3 });
  const ob = await p.orders.create(staff.cap1, o1.id, {
    channel: 'dine',
    tableSessionId: b.id,
    items: [{ itemId: items.fries.id, qty: 1 }],
  });
  await p.tables.merge(staff.cap1, a.id, b.id);
  const merged = await p.repo.require(owner, 'table_session', a.id);
  assert.deepEqual(merged.data.tableIds.sort(), [tables[0].id, tables[1].id].sort());
  assert.equal(merged.data.guests, 5);
  assert.equal((await p.repo.require(owner, 'order', ob.id)).data.tableSessionId, a.id);
  await assert.rejects(p.tables.openSession(staff.cap1, tables[1].id), /merged|not free/);
  await p.tables.transfer(staff.cap1, a.id, tables[2].id);
  assert.equal((await p.repo.require(owner, 'table', tables[0].id)).data.status, 'free');
  assert.equal((await p.repo.require(owner, 'table', tables[2].id)).data.status, 'occupied');
});
