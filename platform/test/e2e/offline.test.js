import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { MemoryStorage, OfflineQueue } from '../../src/client/queue.js';

test('E2E 7: offline order creation -> reconnect -> idempotent sync with no duplicates', async () => {
  const f = await seed();
  const { p, staff, items, o1 } = f;
  await p.shifts.open(staff.cash1, o1.id, { openingDenoms: { 100: 5 } });
  let online = false;
  let dropResponse = false;
  let serverCalls = 0;
  const transport = async (ops) => {
    if (!online) throw new Error('network down');
    serverCalls++;
    const res = await p.sync.apply(staff.cash1, o1.id, 'device-1', ops);
    if (dropResponse) {
      dropResponse = false;
      throw new Error('response lost'); // server applied everything but the device never heard back
    }
    return res;
  };
  let n = 0;
  const q = new OfflineQueue({
    storage: new MemoryStorage(),
    transport,
    uuid: () => `op-${String(++n).padStart(8, '0')}`,
    now: f.w.now,
  });

  // while offline: create an order, add items, take cash
  const createId = await q.enqueue('order.create', {
    channel: 'take',
    items: [{ itemId: items.burger.id, qty: 1 }],
    expectedTotal: 20800,
  });
  await q.enqueue('order.add_items', { clientId: createId, items: [{ itemId: items.fries.id, qty: 2 }] });
  assert.equal(await q.pending(), 2);
  assert.deepEqual(await q.flush(), { sent: 0, waiting: true });
  assert.equal(await q.pending(), 2, 'nothing lost while offline');
  assert.equal(await q.flush().then((r) => r.waiting), true, 'backoff: not retried immediately');

  // reconnect, but the first response is lost: the device retries the same opIds
  online = true;
  dropResponse = true;
  f.w.tick(3000);
  assert.equal((await q.flush()).waiting, true);
  f.w.tick(5000);
  assert.deepEqual(await q.flush(), { sent: 2, waiting: false });
  assert.equal(serverCalls, 2);

  const orders = await p.repo.listAll(f.owner, 'order', { outletId: o1.id });
  assert.equal(orders.length, 1, 'exactly one order despite the retry');
  assert.equal(orders[0].data.lines.length, 2);
  assert.equal(orders[0].data.clientId, createId);
  assert.equal(orders[0].data.priceDrift.expected, 20800, 'price drift between quote and server price is recorded');
  const conflicts = await p.repo.listAll(f.owner, 'sync_conflict', { outletId: o1.id });
  assert.deepEqual(
    conflicts.map((c) => c.data.reason),
    ['price_drift'],
  );

  // a payment queued offline, replayed twice, charges once
  const payId = await q.enqueue('payment.take', {
    clientId: createId,
    method: 'cash',
    amount: orders[0].data.totals.payable,
    tendered: 50000,
  });
  assert.equal((await q.flush()).sent, 1);
  const again = await p.sync.apply(staff.cash1, o1.id, 'device-1', [
    {
      opId: payId,
      type: 'payment.take',
      payload: { clientId: createId, method: 'cash', amount: orders[0].data.totals.payable, tendered: 50000 },
    },
  ]);
  assert.equal(again[0].status, 'duplicate');
  assert.equal((await p.repo.listAll(f.owner, 'payment', { outletId: o1.id })).length, 1);
  assert.equal((await p.repo.require(f.owner, 'order', orders[0].id)).data.paid, orders[0].data.totals.payable);
});

test('offline conflicts are recorded, never silently dropped, and managers resolve them', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner } = f;
  const created = await p.sync.apply(staff.cash1, o1.id, 'dev', [
    {
      opId: 'op-create-0001',
      type: 'order.create',
      payload: { channel: 'take', items: [{ itemId: items.burger.id, qty: 1 }] },
    },
  ]);
  assert.equal(created[0].status, 'applied');
  const orderId = created[0].result.orderId;
  const k = (await p.repo.listAll(owner, 'kot', { outletId: o1.id }))[0];
  await p.kitchen.setStatus(staff.kit1, k.id, 'preparing');
  await p.kitchen.setStatus(staff.kit1, k.id, 'ready');
  const late = await p.sync.apply(staff.cash1, o1.id, 'dev', [
    {
      opId: 'op-add-late-01',
      type: 'order.add_items',
      payload: { orderId, items: [{ itemId: items.shake.id, qty: 1 }] },
    },
  ]);
  assert.equal(late[0].status, 'conflict');
  const bad = await p.sync.apply(staff.cash1, o1.id, 'dev', [
    {
      opId: 'op-bad-item-01',
      type: 'order.create',
      payload: { channel: 'take', items: [{ itemId: 'ITM-NOPE', qty: 1 }] },
    },
  ]);
  assert.equal(bad[0].status, 'rejected');
  const open = await p.repo.listAll(owner, 'sync_conflict', { outletId: o1.id, where: { status: 'open' } });
  assert.deepEqual(open.map((c) => c.data.reason).sort(), ['late_edit', 'not_found']);
  await assert.rejects(p.sync.resolve(staff.cash1, open[0].id, { action: 'accept' }), /Missing permission/);
  await p.sync.resolve(staff.mgr1, open[0].id, { action: 'accept', note: 'honoured' });
  assert.equal((await p.repo.require(owner, 'sync_conflict', open[0].id)).data.status, 'accepted');
});
