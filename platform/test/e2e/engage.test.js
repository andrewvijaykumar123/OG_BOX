import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { segmentsOf } from '../../src/engage/customers.js';
import { normalizePhone } from '../../src/privacy/vault.js';

async function approvedTemplates(f) {
  const { p, staff, wa } = f;
  for (const t of [
    {
      name: 'order_confirmation',
      language: 'en',
      category: 'utility',
      body: 'Hi! Order {{1}} is confirmed. Total Rs {{2}}.',
    },
    { name: 'order_ready', language: 'en', category: 'utility', body: 'Order {{1}} is ready.' },
    { name: 'festive_offer', language: 'en', category: 'marketing', body: 'Get {{1}} off this weekend at OG Box!' },
    {
      name: 'review_request',
      language: 'en',
      category: 'utility',
      body: 'Thanks for ordering {{1}}! Tell us how we did.',
    },
  ]) {
    const tpl = await p.notifications.saveTemplate(staff.mkt1, t);
    await p.notifications.submitTemplate(staff.mkt1, tpl.id);
    const hook = await wa.signed([{ type: 'template_status', name: t.name, status: 'approved' }]);
    await p.notifications.handleWebhook({ tenantId: f.tenantId, ...hook });
  }
}

async function completeOrder(f, orderId, method = 'card') {
  const { p, staff, o1, owner } = f;
  for (const k of await p.repo.listAll(owner, 'kot', { outletId: o1.id, where: { orderId } })) {
    await p.kitchen.setStatus(staff.kit1, k.id, 'preparing');
    await p.kitchen.setStatus(staff.kit1, k.id, 'ready');
  }
  const o = await p.repo.require(owner, 'order', orderId);
  await p.payments.pay(
    staff.cash1,
    orderId,
    { method, amount: o.data.totals.payable, reference: 'T1' },
    `pay-${orderId}`,
  );
  await p.orders.transition(staff.cash1, orderId, 'completed');
  await p.bus.drainAll();
}

test('E2E 4: order -> loyalty accrual -> coupon redemption -> WhatsApp notification', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner, wa } = f;
  await approvedTemplates(f);
  const cust = await p.customers.upsert(staff.mkt1, {
    name: 'Asha Rao',
    phone: '98765 43210',
    email: 'Asha@Example.com',
    birthday: '12-10',
  });
  assert.equal(
    (await p.customers.upsert(staff.mkt1, { name: 'Asha R', phone: '+91 9876543210' })).id,
    cust.id,
    'same phone -> same central profile',
  );
  const raw = JSON.stringify(await p.db.all("SELECT data FROM entities WHERE kind = 'customer'"));
  assert.ok(
    !raw.includes('9876543210') && !raw.toLowerCase().includes('asha@example.com'),
    'contact data is encrypted at rest',
  );

  await p.customers.recordConsent(staff.mkt1, cust.id, {
    channel: 'whatsapp',
    purpose: 'marketing',
    granted: true,
    source: 'checkout',
  });
  await p.promotions.create(staff.mkt1, {
    code: 'WELCOME10',
    type: 'pct',
    value: 1000,
    maxDiscount: 5000,
    validFrom: '2026-12-01',
    validTo: '2026-12-31',
    firstOrderOnly: true,
    perCustomer: 1,
  });

  const o = await p.orders.create(staff.cash1, o1.id, {
    channel: 'take',
    customerId: cust.id,
    items: [
      { itemId: items.burger.id, qty: 2 },
      { itemId: items.shake.id, qty: 1 },
    ],
  });
  const before = o.data.totals.payable;
  const applied = await p.promotions.apply(staff.cash1, o.id, 'WELCOME10', cust.id);
  assert.equal(applied.amount, 5000, 'capped by maxDiscount');
  const priced = await p.repo.require(owner, 'order', o.id);
  assert.ok(priced.data.totals.payable < before);
  await assert.rejects(p.promotions.apply(staff.cash1, o.id, 'WELCOME10', cust.id), /already_applied/);

  await completeOrder(f, o.id);
  // transactional confirmation + ready messages went out; history shows them
  assert.deepEqual(
    wa.sent.map((m) => m.template),
    ['order_confirmation', 'order_ready'],
  );
  assert.equal(wa.sent[0].to, '+919876543210');
  assert.deepEqual(wa.sent[0].params, [o.data.number, String(Math.floor(priced.data.totals.payable / 100))]);

  // loyalty accrual and CRM stats
  const profile = await p.customers.profile(staff.mkt1, cust.id);
  const net = priced.data.totals.payable;
  assert.equal(profile.points, Math.floor(net / 10_000) * 5);
  assert.deepEqual([profile.orders, profile.spend, profile.aov, profile.phone], [1, net, net, '+919876543210']);
  assert.equal(profile.communications.length, 2);
  assert.ok(profile.segments.includes('new') && profile.segments.includes('birthday'));

  // coupon is single use per customer and first-order-only
  const o2 = await p.orders.create(staff.cash1, o1.id, {
    channel: 'take',
    customerId: cust.id,
    items: [{ itemId: items.fries.id, qty: 1 }],
  });
  await assert.rejects(
    p.promotions.apply(staff.cash1, o2.id, 'WELCOME10', cust.id),
    /customer_limit_reached|first_order_only/,
  );

  // redeem points on the second order, then cancelling gives them back
  const pts = profile.points;
  const r = await p.loyalty.redeem(staff.cash1, o2.id, cust.id, 10);
  assert.equal(r.amount, 250);
  assert.equal((await p.customers.profile(staff.mkt1, cust.id)).points, pts - 10);
  await p.orders.cancel(staff.cash1, o2.id, 'Changed mind');
  await p.bus.drainAll();
  assert.equal((await p.customers.profile(staff.mkt1, cust.id)).points, pts);
  const coup = (await p.repo.listAll(owner, 'coupon', {}))[0];
  assert.equal(coup.data.used, 1);
});

test('messaging policy: marketing needs consent, quiet hours defer, STOP opts out, unapproved templates are blocked', async () => {
  const f = await seed();
  const { p, staff, wa, w } = f;
  await approvedTemplates(f);
  const c = await p.customers.upsert(staff.mkt1, { name: 'Ravi', phone: '9812345678' });
  const send = (template, params) => p.notifications.send(staff.mkt1, { customerId: c.id, template, params });
  assert.equal((await send('festive_offer', ['20%'])).data.reason, 'no_consent');
  await p.customers.recordConsent(staff.mkt1, c.id, {
    channel: 'whatsapp',
    purpose: 'marketing',
    granted: true,
    source: 'checkout',
  });
  // 12:00 IST: allowed
  assert.equal((await send('festive_offer', ['20%'])).data.status, 'sent');
  assert.equal((await send('festive_offer', ['20%'])).data.status, 'sent');
  assert.equal((await send('festive_offer', ['20%'])).data.reason, 'frequency_cap');
  assert.equal((await send('festive_offer', [])).data.reason, 'param_mismatch');
  assert.equal((await send('ghost_template', [])).data.reason, 'template_not_approved');
  // quiet hours: 22:00 IST
  w.tick(10 * 3_600_000 + 8 * 86_400_000);
  const quiet = await send('festive_offer', ['10%']);
  assert.equal(quiet.data.status, 'deferred');
  w.tick(11 * 3_600_000);
  assert.equal(await p.notifications.flushDeferred(staff.mkt1), 1);
  // STOP from the customer revokes marketing consent, recorded in the consent log
  const stop = await wa.signed([{ type: 'inbound', from: '+919812345678', text: 'STOP' }]);
  assert.deepEqual(await p.notifications.handleWebhook({ tenantId: f.tenantId, ...stop }), { applied: 1 });
  assert.equal((await send('festive_offer', ['5%'])).data.reason, 'no_consent');
  const log = await p.customers.consentLog(staff.mkt1, c.id);
  assert.deepEqual(
    log.map((l) => [l.purpose, l.granted, l.source]),
    [
      ['marketing', true, 'checkout'],
      ['marketing', false, 'inbound_stop'],
    ],
  );
  // transactional continues unless explicitly opted out
  await p.customers.recordConsent(staff.mkt1, c.id, {
    channel: 'whatsapp',
    purpose: 'transactional',
    granted: false,
    source: 'settings',
  });
  assert.equal((await send('order_ready', ['X-1'])).data.reason, 'no_consent');
  await assert.rejects(
    p.notifications.handleWebhook({
      tenantId: f.tenantId,
      rawBody: '{"events":[]}',
      headers: { 'x-hub-signature-256': 'sha256=bad' },
    }),
    /Invalid webhook signature/,
  );
});

test('promotions: BOGO, happy hour, minimum order, channel/outlet limits and exhaustion', async () => {
  const f = await seed();
  const { p, staff, items, o1, o2 } = f;
  await p.promotions.create(staff.mkt1, {
    code: 'BOGOBURGER',
    type: 'bogo',
    validFrom: '2026-12-01',
    validTo: '2026-12-31',
    bogo: { buyItemId: items.burger.id, buyQty: 1, getQty: 1 },
    outlets: [o1.id],
    maxRedemptions: 1,
  });
  await p.promotions.create(staff.mkt1, {
    code: 'HAPPY20',
    type: 'happy_hour',
    value: 2000,
    validFrom: '2026-12-01',
    validTo: '2026-12-31',
    hours: { from: '15:00', to: '18:00' },
    minOrder: 30000,
    channels: ['dine'],
    auto: true,
  });
  const mk = (qty = 3, channel = 'take') =>
    p.orders.create(staff.cash1, o1.id, { channel, items: [{ itemId: items.burger.id, qty }] });
  const a = await mk(3);
  assert.equal(
    (await p.promotions.apply(staff.cash1, a.id, 'BOGOBURGER')).amount,
    19900,
    '3 burgers: 1 set of buy1+get1 -> one free',
  );
  const b = await mk(2);
  await assert.rejects(p.promotions.apply(staff.cash1, b.id, 'BOGOBURGER'), /exhausted/);
  await p.orders.cancel(staff.cash1, a.id, 'Test cancel');
  await p.bus.drainAll();
  assert.equal(
    (await p.promotions.apply(staff.cash1, b.id, 'BOGOBURGER')).amount,
    19900,
    'cancelled order released the use',
  );
  const c = await mk(1);
  await assert.rejects(p.promotions.apply(staff.cash1, c.id, 'HAPPY20'), /channel_not_eligible/);
  await assert.rejects(p.promotions.apply(staff.cash1, c.id, 'NOPE'), /Unknown coupon/);
  // happy hour is 15:00-18:00 IST; at 12:00 it is outside the window
  const s = await p.orders.create(staff.cap1, o1.id, {
    channel: 'dine',
    tableSessionId: (await p.tables.openSession(staff.cap1, f.tables[0].id)).id,
    items: [{ itemId: items.burger.id, qty: 2 }],
  });
  assert.equal(await p.promotions.autoApply(staff.cash1, s.id), null);
  f.w.tick(3.5 * 3_600_000);
  assert.deepEqual(await p.promotions.autoApply(staff.cash1, s.id), { code: 'HAPPY20', amount: 7960 });
  void o2;
});

test('segments, referrals and tiers', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner } = f;
  const a = await p.customers.upsert(staff.mkt1, { name: 'Referrer', phone: '9000000001' });
  const b = await p.customers.upsert(staff.mkt1, { name: 'Friend', phone: '9000000002' });
  const code = (await p.repo.require(owner, 'customer', a.id)).data.referralCode;
  await assert.rejects(p.loyalty.refer(staff.mkt1, a.id, code), /yourself/);
  await p.loyalty.refer(staff.mkt1, b.id, code);
  const o = await p.orders.create(staff.cash1, o1.id, {
    channel: 'take',
    customerId: b.id,
    items: [{ itemId: items.cake.id, qty: 1 }],
  });
  await completeOrder(f, o.id, 'counter');
  assert.equal((await p.customers.profile(staff.mkt1, a.id)).points, 100);
  assert.equal((await p.customers.profile(staff.mkt1, b.id)).points >= 100, true);
  await assert.rejects(p.loyalty.refer(staff.mkt1, b.id, code), /new customers only/);
  // segments over time
  const cust = await p.repo.require(owner, 'customer', b.id);
  assert.ok(segmentsOf(cust, f.w.now()).includes('new'));
  assert.ok(segmentsOf(cust, f.w.now() + 70 * 86_400_000).includes('dormant'));
  assert.deepEqual(
    await p.customers.segment(staff.mkt1, 'dormant'),
    [a.id].filter(() => false),
  );
  assert.equal(normalizePhone('09876543210'), '+919876543210');
  assert.throws(() => normalizePhone('123'), /Invalid phone/);
});

test('feedback: low ratings open a case with SLA, assignment and resolution; good ratings request a review', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner, wa } = f;
  await approvedTemplates(f);
  const cust = await p.customers.upsert(staff.mkt1, { name: 'Meera', phone: '9100000001' });
  const mk = async () => {
    const o = await p.orders.create(staff.cash1, o1.id, {
      channel: 'take',
      customerId: cust.id,
      items: [{ itemId: items.fries.id, qty: 1 }],
    });
    await completeOrder(f, o.id);
    return o;
  };
  const bad = await mk();
  const good = await mk();
  const ctx = staff.mgr1;
  const low = await p.feedback.submit(ctx, { orderId: bad.id, rating: 2, category: 'food', comment: 'Cold fries' });
  assert.equal(low.data.status, 'open');
  await assert.rejects(p.feedback.submit(ctx, { orderId: bad.id, rating: 5, category: 'food' }), /Duplicate/);
  const sentBefore = wa.sent.length;
  await p.feedback.submit(ctx, { orderId: good.id, rating: 5, category: 'service' });
  assert.equal(wa.sent.length, sentBefore + 1);
  assert.equal(wa.sent.at(-1).template, 'review_request');
  assert.deepEqual(await p.feedback.overdue(ctx, o1.id), []);
  f.w.tick(25 * 3_600_000);
  assert.deepEqual(await p.feedback.overdue(ctx, o1.id), [low.id]);
  await p.feedback.assign(ctx, low.id, 'mgr1');
  await assert.rejects(p.feedback.resolve(ctx, low.id, { resolution: 'x' }), /resolution note/);
  await p.feedback.resolve(ctx, low.id, { resolution: 'Apologised and refunded fries', compensationCoupon: 'SORRY50' });
  const rep = await p.feedback.reputation(staff.acct1, o1.id);
  assert.deepEqual([rep.count, rep.avgRatingX100, rep.openCases, rep.byCategory.food], [2, 350, 0, 1]);
  assert.ok(rep.avgResolutionMs > 24 * 3_600_000);
  void owner;
});
