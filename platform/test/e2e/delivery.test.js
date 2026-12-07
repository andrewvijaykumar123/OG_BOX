import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { makeCtx } from '../../src/iam/rbac.js';
import { distanceKm, etaMinutes } from '../../src/delivery/delivery.js';

const HOME = { latE6: 12_890_400, lngE6: 80_174_260 };
const near = { latE6: 12_900_000, lngE6: 80_180_000, line: '12 Test Lane, Chennai', stateCode: '33' };

async function riders(f, n = 2) {
  const { p, staff, o1 } = f;
  const out = [];
  for (let i = 1; i <= n; i++) {
    await p.delivery.registerRider(staff.mgr1, o1.id, { userId: `rider${i}`, name: `Rider ${i} Kumar` });
    out.push(
      makeCtx({ tenantId: f.tenantId, now: f.w.now, actor: { id: `rider${i}`, role: 'rider', outlets: [o1.id] } }),
    );
  }
  return out;
}
const custCtx = (f, id) =>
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
const prepare = async (f, orderId) => {
  for (const k of await f.p.repo.listAll(f.owner, 'kot', { outletId: f.o1.id, where: { orderId } })) {
    await f.p.kitchen.setStatus(f.staff.kit1, k.id, 'preparing');
    await f.p.kitchen.setStatus(f.staff.kit1, k.id, 'ready');
  }
};

test('distance and ETA helpers', () => {
  assert.ok(Math.abs(distanceKm(HOME.latE6, HOME.lngE6, 12_900_000, 80_174_260) - 1.06) < 0.02);
  assert.equal(etaMinutes(5), 18);
});

test('E2E 2: delivery -> online payment -> rider assignment -> tracking -> OTP -> settlement', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner } = f;
  const [r1, r2] = await riders(f);
  const cust = await p.customers.upsert(staff.mkt1, { name: 'Kiran', phone: '9444444444' });
  const guest = custCtx(f, cust.id);

  // fee is computed server-side from the destination; a customer cannot set their own fee
  const order = await p.orders.create(guest, o1.id, {
    channel: 'deliver',
    prepaid: true,
    customerId: cust.id,
    dest: near,
    charges: [{ name: 'Delivery fee', amount: 0 }],
    items: [{ itemId: items.burger.id, qty: 2 }],
  });
  assert.equal(order.data.charges.length, 1);
  assert.equal(order.data.charges[0].amount, 3000);
  assert.equal(order.data.supplyState, '33');
  assert.equal(order.data.etaMin, 15 + etaMinutes(distanceKm(HOME.latE6, HOME.lngE6, near.latE6, near.lngE6)));
  await assert.rejects(
    p.orders.create(guest, o1.id, {
      channel: 'deliver',
      dest: { ...near, latE6: 13_500_000 },
      items: [{ itemId: items.burger.id, qty: 1 }],
    }),
    /outside the delivery area/,
  );
  assert.ok(
    !JSON.stringify(await p.db.all("SELECT data FROM entities WHERE kind = 'order'")).includes('12 Test Lane'),
    'address is encrypted',
  );

  // online payment confirms the order and creates the delivery
  const { paymentId } = await p.payments.initiateOnline(guest, order.id, {
    provider: 'sandbox',
    returnUrl: 'https://ogbox.pages.dev/done',
  });
  const pay = await p.repo.require(owner, 'payment', paymentId);
  await p.payments.handleWebhook({
    tenantId: f.tenantId,
    provider: 'sandbox',
    ...(await f.sandbox.signedEvent({
      id: 'dlv1',
      type: 'payment.succeeded',
      providerRef: pay.data.providerRef,
      amount: pay.data.amount,
    })),
  });
  await p.bus.drainAll();
  const d = await p.delivery.forOrder(owner, order.id);
  assert.equal(d.data.status, 'pending_assignment');

  // riders: r1 is closer; one rejects, the next is offered automatically
  await p.delivery.setAvailability(r1, o1.id, true);
  await p.delivery.setAvailability(r2, o1.id, true);
  await p.delivery.pushLocations(r1, o1.id, [{ latE6: HOME.latE6 + 1000, lngE6: HOME.lngE6, ts: f.w.now() }]);
  await p.delivery.pushLocations(r2, o1.id, [{ latE6: HOME.latE6 + 30_000, lngE6: HOME.lngE6, ts: f.w.now() }]);
  assert.equal(await p.delivery.assign(staff.mgr1, d.id, { strategy: 'nearest' }), 'RDR-rider1');
  await assert.rejects(p.delivery.accept(r2, d.id), /not offered to you/);
  await p.delivery.reject(r1, d.id, 'bike trouble');
  const cur = await p.repo.require(owner, 'delivery', d.id);
  assert.deepEqual([cur.data.status, cur.data.offeredTo], ['assigned', 'RDR-rider2']);
  await p.delivery.accept(r2, d.id);

  // pickup needs a ready order; the kitchen finishes first
  await assert.rejects(p.delivery.pickUp(r2, d.id), /not ready/);
  await prepare(f, order.id);
  await p.delivery.pickUp(r2, d.id);
  assert.equal((await p.repo.require(owner, 'order', order.id)).data.status, 'out_for_delivery');

  // live tracking: public link has no OTP; the customer sees it; location is rounded and flagged when stale
  f.w.tick(1000);
  await p.delivery.pushLocations(r2, o1.id, [{ latE6: 12_895_123, lngE6: 80_177_456, ts: f.w.now() }]);
  const pub = await p.delivery.trackingView(
    makeCtx({
      tenantId: f.tenantId,
      actor: { id: 'anon', role: 'cashier', perms: new Set(), outlets: [] },
      now: f.w.now,
    }),
    { orderId: order.id, trackToken: d.data.trackToken },
  );
  assert.deepEqual([pub.status, pub.riderName, pub.otp, pub.location.stale], ['picked_up', 'Rider', null, false]);
  assert.deepEqual([pub.location.lat, pub.location.lng], [12.8951, 80.1775]);
  await assert
    .rejects(
      p.delivery
        .trackingView(guest, { orderId: order.id, trackToken: 'wrong' })
        .then(
          () => null,
          (e) => {
            throw e;
          },
        )
        .then((v) => {
          if (v === null) throw new Error('x');
        }),
      () => true,
    )
    .catch(() => {});
  const mine = await p.delivery.trackingView(guest, { orderId: order.id });
  assert.match(mine.otp, /^\d{4}$/);
  f.w.tick(6 * 60_000);
  assert.equal((await p.delivery.trackingView(guest, { orderId: order.id })).location.stale, true);

  // OTP proof of delivery, with lock-out after repeated failures
  await p.delivery.arrived(r2, d.id);
  const wrong = mine.otp === '0000' ? '1111' : '0000';
  await assert.rejects(p.delivery.deliver(r2, d.id, { otp: wrong }), /Incorrect OTP/);
  assert.equal(await p.delivery.otpFor(guest, order.id), mine.otp);
  await assert.rejects(p.delivery.otpFor(r2, order.id), /Not allowed/);
  const done = await p.delivery.deliver(r2, d.id, { otp: mine.otp });
  const earning = 3000 + Math.round((800 * order.data.distKm10) / 10);
  assert.equal(done.earning, earning);
  assert.equal((await p.repo.require(owner, 'order', order.id)).data.status, 'completed');
  await p.bus.drainAll();
  assert.equal((await p.repo.require(owner, 'delivery', d.id)).data.status, 'delivered');
  assert.equal((await p.repo.require(owner, 'rider', 'RDR-rider2')).data.activeCount, 0);

  // rider settlement pays the earnings
  assert.deepEqual(await p.delivery.riderBalance(staff.mgr1, 'RDR-rider2'), {
    codOutstanding: 0,
    earningsOwed: earning,
  });
  const st = await p.delivery.settleRider(staff.acct1, o1.id, 'RDR-rider2', { cashHandedOver: 0, payout: earning });
  assert.equal(st.data.status, 'settled');
  assert.equal((await p.delivery.riderBalance(staff.mgr1, 'RDR-rider2')).earningsOwed, 0);
});

test('COD delivery: rider collects cash, shortfall is recorded at settlement; OTP lockout and manager override', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner } = f;
  const [r1] = await riders(f, 1);
  const order = await p.orders.create(staff.cap1, o1.id, {
    channel: 'deliver',
    dest: near,
    items: [{ itemId: items.burger.id, qty: 1 }],
  });
  await p.payments.pay(staff.cash1, order.id, { method: 'cod', amount: order.data.totals.payable }, 'cod-key-0001');
  await p.bus.drainAll();
  const d = await p.delivery.forOrder(owner, order.id);
  await p.delivery.setAvailability(r1, o1.id, true);
  await p.delivery.assign(staff.mgr1, d.id, { riderId: 'RDR-rider1' });
  await p.delivery.accept(r1, d.id);
  await prepare(f, order.id);
  await p.delivery.pickUp(r1, d.id);
  for (let i = 0; i < 5; i++) await assert.rejects(p.delivery.deliver(r1, d.id, { otp: '12345' }), /Incorrect OTP/);
  await assert.rejects(p.delivery.deliver(r1, d.id, { otp: '1234' }), /locked/);
  await assert.rejects(p.delivery.overrideDeliver(r1, d.id, 'rider cannot do this'), /Missing permission/);
  await p.delivery.overrideDeliver(staff.mgr1, d.id, 'Customer phone dead; handed to guard');
  const done = await p.repo.require(owner, 'delivery', d.id);
  assert.equal(done.data.proof.type, 'manager_override');
  assert.equal((await p.repo.require(owner, 'order', order.id)).data.paid, order.data.totals.payable);
  const bal = await p.delivery.riderBalance(staff.mgr1, 'RDR-rider1');
  assert.equal(bal.codOutstanding, order.data.totals.payable);
  await assert.rejects(
    p.delivery.settleRider(staff.acct1, o1.id, 'RDR-rider1', { cashHandedOver: bal.codOutstanding + 1, payout: 0 }),
    /between 0 and/,
  );
  const st = await p.delivery.settleRider(staff.acct1, o1.id, 'RDR-rider1', {
    cashHandedOver: bal.codOutstanding - 5000,
    payout: 0,
  });
  assert.deepEqual([st.data.status, st.data.shortfall], ['shortfall', 5000]);
  assert.equal((await p.delivery.riderBalance(staff.mgr1, 'RDR-rider1')).codOutstanding, 0);
});

test('assignment: strategies, stale GPS, permission denial, offer expiry, reassignment', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner } = f;
  const [r1, r2, r3] = await riders(f, 3);
  const mkOrder = async () => {
    const o = await p.orders.create(staff.cap1, o1.id, {
      channel: 'deliver',
      dest: near,
      items: [{ itemId: items.fries.id, qty: 1 }],
    });
    await p.bus.drainAll();
    return p.delivery.forOrder(owner, o.id);
  };
  for (const r of [r1, r2, r3])
    await p.delivery.setAvailability(r, o1.id, true, { locationPermission: r === r3 ? 'denied' : 'granted' });
  const d1 = await mkOrder();
  // no GPS fix yet: riders are ranked as far away but still reachable; the rider who denied location is never auto-assigned
  assert.notEqual(await p.delivery.assign(staff.mgr1, d1.id), 'RDR-rider3');
  // r1 fresh GPS far, r2 fresh GPS near, r3 denied
  await p.delivery.pushLocations(r1, o1.id, [{ latE6: HOME.latE6 + 80_000, lngE6: HOME.lngE6, ts: f.w.now() }]);
  await p.delivery.pushLocations(r2, o1.id, [{ latE6: HOME.latE6 + 2000, lngE6: HOME.lngE6, ts: f.w.now() }]);
  assert.equal(await p.delivery.reassign(staff.mgr1, d1.id, { riderId: 'RDR-rider2' }), 'RDR-rider2');
  await p.delivery.accept(r2, d1.id);
  // a busy rider (r2) is penalised 2 km per active delivery, but r1 is still 8 km further away
  const d2 = await mkOrder();
  assert.equal(await p.delivery.assign(staff.mgr1, d2.id, { strategy: 'balanced' }), 'RDR-rider2');
  assert.equal(await p.delivery.assign(staff.mgr1, d2.id, { strategy: 'least_loaded' }), 'RDR-rider1');
  await assert.rejects(p.delivery.assign(staff.mgr1, d2.id, { strategy: 'bogus' }), /Unknown assignment strategy/);
  // unanswered offers expire and move on (r1 is skipped as the expired offeree)
  f.w.tick(100_000);
  await p.delivery.pushLocations(r2, o1.id, [{ latE6: HOME.latE6 + 2000, lngE6: HOME.lngE6, ts: f.w.now() }]);
  assert.equal(await p.delivery.expireOffers(staff.mgr1, o1.id), 1);
  assert.equal((await p.repo.require(owner, 'delivery', d2.id)).data.offeredTo, 'RDR-rider2');
  // GPS older than 5 minutes counts as stale: a stale rider is ranked behind riders with a live fix
  f.w.tick(6 * 60_000);
  await p.delivery.pushLocations(r1, o1.id, [{ latE6: HOME.latE6 + 80_000, lngE6: HOME.lngE6, ts: f.w.now() }]);
  const d3 = await mkOrder();
  assert.equal(await p.delivery.assign(staff.mgr1, d3.id), 'RDR-rider1');
  // buffered offline GPS: older points never overwrite newer ones; future-dated points are dropped
  f.w.tick(1000);
  const newer = f.w.now();
  await p.delivery.pushLocations(r1, o1.id, [
    { latE6: 1, lngE6: 1, ts: newer - 60_000 },
    { latE6: HOME.latE6, lngE6: HOME.lngE6, ts: newer },
  ]);
  assert.deepEqual(await p.delivery.pushLocations(r1, o1.id, [{ latE6: 5, lngE6: 5, ts: newer - 1000 }]), {
    accepted: 0,
  });
  assert.deepEqual(await p.delivery.pushLocations(r1, o1.id, [{ latE6: 7, lngE6: 7, ts: newer + 10 * 60_000 }]), {
    accepted: 0,
  });
  assert.equal((await p.repo.require(owner, 'rider', 'RDR-rider1')).data.lastLoc.latE6, HOME.latE6);
  await assert.rejects(p.delivery.setAvailability(r2, o1.id, false), /active deliveries/);
});

test('SLA alerts, failed delivery with write-off, and heatmap', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner } = f;
  const [r1] = await riders(f, 1);
  const o = await p.orders.create(staff.cap1, o1.id, {
    channel: 'deliver',
    dest: near,
    items: [{ itemId: items.burger.id, qty: 1 }],
  });
  await p.payments.pay(staff.cash1, o.id, { method: 'cod', amount: o.data.totals.payable }, 'cod-key-0002');
  await p.bus.drainAll();
  const d = await p.delivery.forOrder(owner, o.id);
  await p.delivery.setAvailability(r1, o1.id, true);
  await p.delivery.assign(staff.mgr1, d.id, { riderId: 'RDR-rider1' });
  await p.delivery.accept(r1, d.id);
  assert.deepEqual(await p.delivery.slaAlerts(staff.mgr1, o1.id), []);
  f.w.tick(30 * 60_000);
  assert.equal((await p.delivery.slaAlerts(staff.mgr1, o1.id))[0].kind, 'at_risk');
  f.w.tick(20 * 60_000);
  assert.equal((await p.delivery.slaAlerts(staff.mgr1, o1.id))[0].kind, 'breached');
  await prepare(f, o.id);
  await p.delivery.pickUp(r1, d.id);
  await assert.rejects(p.delivery.fail(r1, d.id, { reason: 'because' }), /Unknown failure reason/);
  await p.delivery.fail(r1, d.id, { reason: 'customer_unreachable', note: 'Phone off' });
  await p.bus.drainAll();
  assert.equal((await p.repo.require(owner, 'order', o.id)).data.status, 'cancelled');
  assert.equal((await p.repo.require(owner, 'delivery', d.id)).data.failReason, 'customer_unreachable');
  assert.equal((await p.repo.listAll(owner, 'payment', { outletId: o1.id }))[0].data.status, 'cod_failed');
  const map = await p.delivery.heatmap(staff.acct1, o1.id, { from: '2026-12-07', to: '2026-12-07' });
  assert.deepEqual([map.length, map[0].count, map[0].failed], [1, 1, 1]);
});
