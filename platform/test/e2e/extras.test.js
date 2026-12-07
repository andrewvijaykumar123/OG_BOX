import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { makeCtx } from '../../src/iam/rbac.js';

test('wallet cashback is redeemable once, within balance, and the ledger stays consistent', async () => {
  const f = await seed();
  const { p, owner, staff, o1, items } = f;
  const cust = await p.customers.upsert(staff.mkt1, { name: 'Cash Back', phone: '9844400000' });
  const credit = p.repo.tx(owner);
  credit.ledger('wallet', { subject: cust.id, amount: 5000, ref: 'seed', data: { type: 'cashback' } });
  await credit.commit();
  const order = await p.orders.create(staff.cash1, o1.id, {
    channel: 'take',
    customerId: cust.id,
    items: [{ itemId: items.burger.id, qty: 1 }],
  });
  await assert.rejects(p.loyalty.redeemWallet(staff.cash1, order.id, cust.id, 9000), /Not enough wallet balance/);
  await p.loyalty.redeemWallet(staff.cash1, order.id, cust.id, 3000);
  assert.equal(await p.loyalty.walletBalance(owner, cust.id), 2000);
  await assert.rejects(p.loyalty.redeemWallet(staff.cash1, order.id, cust.id, 100), /already used/);
  const priced = await p.repo.require(owner, 'order', order.id);
  assert.ok(priced.data.totals.payable < order.data.totals.payable);
});

test('rider gets a navigation link only for their own active delivery', async () => {
  const f = await seed();
  const { p, staff, o1, items, owner } = f;
  await p.delivery.registerRider(staff.mgr1, o1.id, { userId: 'rider1', name: 'Rider One' });
  const rider = makeCtx({
    tenantId: f.tenantId,
    now: f.w.now,
    actor: { id: 'rider1', role: 'rider', outlets: [o1.id] },
  });
  const order = await p.orders.create(staff.cap1, o1.id, {
    channel: 'deliver',
    dest: { latE6: 12_900_000, lngE6: 80_180_000, line: '12 Test Lane, Chennai', stateCode: '33' },
    items: [{ itemId: items.fries.id, qty: 1 }],
  });
  await p.bus.drainAll();
  const d = await p.delivery.forOrder(owner, order.id);
  await p.delivery.setAvailability(rider, o1.id, true);
  await assert.rejects(p.delivery.navigationLink(rider, d.id), /Delivery is pending_assignment/);
  await p.delivery.assign(staff.mgr1, d.id, { riderId: 'RDR-rider1' });
  await p.delivery.accept(rider, d.id);
  assert.equal(
    await p.delivery.navigationLink(rider, d.id),
    'https://www.google.com/maps/dir/?api=1&destination=12.900000,80.180000&travelmode=two-wheeler',
  );
});
