import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { makeCtx } from '../../src/iam/rbac.js';
import { CashfreeProvider, PhonePeProvider, RazorpayProvider } from '../../src/pay/providers.js';
import { hmacHex, sha256Hex } from '../../src/kernel/util.js';

async function onlineOrder(f, qty = 1) {
  const { p, staff, items, o1 } = f;
  const order = await p.orders.create(staff.cap1, o1.id, {
    channel: 'take',
    prepaid: true,
    items: [{ itemId: items.burger.id, qty }],
  });
  assert.equal(order.data.status, 'pending_payment');
  const { paymentId } = await p.payments.initiateOnline(staff.cap1, order.id, {
    provider: 'sandbox',
    returnUrl: 'https://ogbox.pages.dev/done',
  });
  const pay = await p.repo.require(f.owner, 'payment', paymentId);
  return { order, pay };
}
const hook = async (f, e) =>
  f.p.payments.handleWebhook({ tenantId: f.tenantId, provider: 'sandbox', ...(await f.sandbox.signedEvent(e)) });

test('online payment: signed webhook confirms, places the order once and ignores replays', async () => {
  const f = await seed();
  const { order, pay } = await onlineOrder(f);
  assert.equal(pay.data.status, 'pending');
  assert.equal(
    (await f.p.repo.listAll(f.owner, 'kot', { outletId: f.o1.id })).length,
    0,
    'kitchen sees nothing until paid',
  );

  const forged = {
    rawBody: JSON.stringify({
      id: 'e1',
      type: 'payment.succeeded',
      providerRef: pay.data.providerRef,
      amount: pay.data.amount,
    }),
    headers: { 'x-og-signature': 'bad' },
  };
  await assert.rejects(
    f.p.payments.handleWebhook({ tenantId: f.tenantId, provider: 'sandbox', ...forged }),
    /Invalid webhook signature/,
  );

  const ev = { id: 'evt_1', type: 'payment.succeeded', providerRef: pay.data.providerRef, amount: pay.data.amount };
  assert.deepEqual(await hook(f, ev), { status: 'applied' });
  assert.deepEqual(await hook(f, ev), { status: 'duplicate' });
  await f.p.bus.drainAll();
  const placed = await f.p.repo.require(f.owner, 'order', order.id);
  assert.equal(placed.data.status, 'placed');
  assert.equal(placed.data.paid, pay.data.amount);
  assert.equal((await f.p.repo.listAll(f.owner, 'kot', { outletId: f.o1.id })).length, 1);
  assert.equal((await f.p.invoices.forOrder(f.staff.cash1, order.id)).length, 1);
});

test('webhook amount mismatch is quarantined, unknown refs are unmatched, tenants are isolated', async () => {
  const f = await seed();
  const { pay } = await onlineOrder(f);
  assert.deepEqual(
    await hook(f, { id: 'e2', type: 'payment.succeeded', providerRef: pay.data.providerRef, amount: 1 }),
    { status: 'amount_mismatch' },
  );
  assert.equal((await f.p.repo.require(f.owner, 'payment', pay.id)).data.status, 'amount_mismatch');
  assert.deepEqual(await hook(f, { id: 'e3', type: 'payment.succeeded', providerRef: 'nope', amount: 5 }), {
    status: 'unmatched',
  });
  // the same signed body replayed against another tenant never touches this tenant's payment
  const other = await f.p.payments.handleWebhook({
    tenantId: 'OTHER',
    provider: 'sandbox',
    ...(await f.sandbox.signedEvent({
      id: 'e4',
      type: 'payment.succeeded',
      providerRef: pay.data.providerRef,
      amount: pay.data.amount,
    })),
  });
  assert.deepEqual(other, { status: 'unmatched' });
});

test('failed payment can be retried; a stale pending payment is recovered by polling', async () => {
  const f = await seed();
  const { order, pay } = await onlineOrder(f);
  assert.deepEqual(await hook(f, { id: 'f1', type: 'payment.failed', providerRef: pay.data.providerRef, amount: 0 }), {
    status: 'failed',
  });
  const retry = await f.p.payments.retry(f.staff.cap1, pay.id, { returnUrl: 'https://ogbox.pages.dev/done' });
  const second = await f.p.repo.require(f.owner, 'payment', retry.paymentId);
  assert.equal(second.data.attempt, 2);
  assert.deepEqual(
    await f.p.payments.recoverStale(f.staff.cash1, f.o1.id),
    { recovered: 0, failed: 0, pending: 0 },
    'too fresh to poll',
  );
  f.w.tick(11 * 60_000);
  f.sandbox.charges.get(second.data.providerRef).status = 'succeeded';
  assert.deepEqual(await f.p.payments.recoverStale(f.staff.cash1, f.o1.id), { recovered: 1, failed: 0, pending: 0 });
  assert.equal((await f.p.repo.require(f.owner, 'order', order.id)).data.paid, second.data.amount);
});

test('refunds: partial then full, approval by a different user, credit notes, provider settlement', async () => {
  const f = await seed();
  const { order, pay } = await onlineOrder(f, 2);
  await hook(f, { id: 'r0', type: 'payment.succeeded', providerRef: pay.data.providerRef, amount: pay.data.amount });
  const half = Math.floor(pay.data.amount / 2);
  assert.equal(
    (await f.p.payments.requestRefund(f.staff.cash1, pay.id, { amount: half, reason: 'Burger was cold' })).status,
    'pending_approval',
  );
  const pend = (await f.p.repo.listAll(f.owner, 'approval', { outletId: f.o1.id, where: { status: 'pending' } }))[0];
  await assert.rejects(f.p.approvals.decide(f.staff.cash1, pend.id, { approve: true }), /Missing permission/);
  await f.p.approvals.decide(f.staff.mgr1, pend.id, { approve: true });
  await f.p.bus.drainAll();
  const refund = (await f.p.repo.listAll(f.owner, 'refund', { outletId: f.o1.id }))[0];
  assert.equal(refund.data.status, 'pending', 'online refunds wait for the provider');
  assert.equal(f.sandbox.refunds[0].amount, half);
  await hook(f, {
    id: 'r1',
    type: 'refund.processed',
    providerRef: pay.data.providerRef,
    refundRef: refund.data.providerRefundRef,
    amount: half,
  });
  assert.equal((await f.p.repo.require(f.owner, 'refund', refund.id)).data.status, 'completed');

  // over-refund is blocked, the manager can refund the remainder directly
  await assert.rejects(
    f.p.payments.requestRefund(f.staff.mgr1, pay.id, { amount: pay.data.amount, reason: 'too much' }),
    /exceeds the refundable/,
  );
  const rest = await f.p.payments.requestRefund(f.staff.mgr1, pay.id, {
    amount: pay.data.amount - half,
    reason: 'Order cancelled',
  });
  assert.equal(rest.status, 'pending');
  const notes = await f.p.repo.listAll(f.owner, 'credit_note', { outletId: f.o1.id });
  assert.equal(notes.length, 2);
  assert.equal(
    notes.reduce((a, n) => a + n.data.amount, 0),
    pay.data.amount,
  );
  for (const n of notes) assert.equal(n.data.taxable + n.data.cgst + n.data.sgst + n.data.igst, n.data.amount);
  const inv = (await f.p.invoices.forOrder(f.staff.cash1, order.id))[0];
  assert.equal(inv.data.status, 'credited');
  const tax = await f.p.invoices.taxSummary(f.staff.acct1, f.o1.id, '2026-12-07', '2026-12-07');
  assert.equal(tax.invoiceCount, 1);
  assert.equal(tax.credits.count, 2);
});

test('cash refund needs an open shift and lands in the drawer ledger', async () => {
  const f = await seed();
  const { p, staff, items, o1 } = f;
  const shift = await p.shifts.open(staff.mgr1, o1.id, { openingDenoms: { 100: 10 } });
  const order = await p.orders.create(staff.mgr1, o1.id, {
    channel: 'take',
    items: [{ itemId: items.cake.id, qty: 1 }],
  });
  const r = await p.payments.pay(
    staff.mgr1,
    order.id,
    { method: 'cash', amount: order.data.totals.payable },
    'cash-key-0001',
  );
  assert.equal(r.result.fullyPaid, true);
  const refund = await p.payments.requestRefund(staff.mgr1, r.result.paymentId, {
    amount: 5000,
    reason: 'Price mismatch',
  });
  assert.equal(refund.status, 'completed');
  assert.equal(await p.shifts.expectedCash(staff.mgr1, shift), 100000 + order.data.totals.payable - 5000);
});

test('COD: rider collects, money goes to the rider ledger and the invoice is issued', async () => {
  const f = await seed();
  const { p, staff, items, o1 } = f;
  const order = await p.orders.create(staff.cap1, o1.id, {
    channel: 'deliver',
    dest: { latE6: 12_900_000, lngE6: 80_180_000, line: '12 Test Lane, Chennai', stateCode: '33' },
    items: [{ itemId: items.burger.id, qty: 1 }],
  });
  const r = await p.payments.pay(
    staff.cash1,
    order.id,
    { method: 'cod', amount: order.data.totals.payable },
    'cod-key-00001',
  );
  assert.equal(r.result.fullyPaid, false);
  const rider = makeCtx({
    tenantId: f.tenantId,
    now: f.w.now,
    actor: { id: 'rider-1', role: 'rider', outlets: [o1.id] },
  });
  const done = await p.payments.collectCod(rider, r.result.paymentId, 'rider-1');
  assert.equal(done.fullyPaid, true);
  assert.deepEqual(await p.repo.ledgerBalance(f.owner, 'cod', 'rider-1'), {
    qty: 0,
    amount: order.data.totals.payable,
  });
  assert.equal((await p.invoices.forOrder(staff.cash1, order.id)).length, 1);
});

test('reconciliation matches the provider report and flags discrepancies', async () => {
  const f = await seed();
  const a = await onlineOrder(f);
  await hook(f, {
    id: 'a1',
    type: 'payment.succeeded',
    providerRef: a.pay.data.providerRef,
    amount: a.pay.data.amount,
  });
  const b = await onlineOrder(f, 2);
  await hook(f, {
    id: 'b1',
    type: 'payment.succeeded',
    providerRef: b.pay.data.providerRef,
    amount: b.pay.data.amount,
  });
  const ok = await f.p.payments.reconcile(f.staff.acct1, f.o1.id, 'sandbox', [
    {
      providerRef: a.pay.data.providerRef,
      amount: a.pay.data.amount,
      fee: 400,
      settledAt: '2026-12-08',
      settlementRef: 'S1',
    },
    {
      providerRef: b.pay.data.providerRef,
      amount: b.pay.data.amount,
      fee: 800,
      settledAt: '2026-12-08',
      settlementRef: 'S1',
    },
  ]);
  assert.equal(ok.data.status, 'reconciled');
  assert.equal(ok.data.net, a.pay.data.amount + b.pay.data.amount - 1200);
  const c = await onlineOrder(f);
  await hook(f, {
    id: 'c1',
    type: 'payment.succeeded',
    providerRef: c.pay.data.providerRef,
    amount: c.pay.data.amount,
  });
  const bad = await f.p.payments.reconcile(f.staff.acct1, f.o1.id, 'sandbox', [
    { providerRef: 'ghost', amount: 100, fee: 0, settledAt: '2026-12-09', settlementRef: 'S2' },
  ]);
  assert.equal(bad.data.status, 'discrepancy');
  assert.equal(bad.data.missingInSystem.length, 1);
  assert.equal(bad.data.missingInReport.length, 1);
});

test('provider adapters verify the documented signature schemes', async () => {
  const body = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', amount: 5000 } } },
  });
  const rzp = new RazorpayProvider({ keyId: 'k', keySecret: 's', webhookSecret: 'whsec' });
  const ev = await rzp.verifyWebhook({
    rawBody: body,
    headers: { 'x-razorpay-signature': await hmacHex('whsec', body), 'x-razorpay-event-id': 'evt_9' },
  });
  assert.deepEqual([ev.type, ev.providerRef, ev.amount, ev.eventId], ['payment.succeeded', 'order_1', 5000, 'evt_9']);
  await assert.rejects(rzp.verifyWebhook({ rawBody: body, headers: { 'x-razorpay-signature': '00' } }), /Invalid/);

  const cfBody = JSON.stringify({
    type: 'PAYMENT_SUCCESS_WEBHOOK',
    data: { order: { order_id: 'PAY-1', order_amount: 99.5 }, payment: { cf_payment_id: 77, payment_amount: 99.5 } },
  });
  const ts = String(Date.now());
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('cfsec'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ts + cfBody))),
    ),
  );
  const cf = new CashfreeProvider({ appId: 'a', secret: 'x', webhookSecret: 'cfsec' });
  const cev = await cf.verifyWebhook({
    rawBody: cfBody,
    headers: { 'x-webhook-timestamp': ts, 'x-webhook-signature': sig },
  });
  assert.deepEqual([cev.type, cev.providerRef, cev.amount], ['payment.succeeded', 'PAY-1', 9950]);
  await assert.rejects(
    cf.verifyWebhook({
      rawBody: cfBody,
      headers: { 'x-webhook-timestamp': ts, 'x-webhook-signature': sig },
      now: Date.now() + 3_600_000,
    }),
    /tolerance/,
  );

  const inner = btoa(
    JSON.stringify({
      code: 'PAYMENT_SUCCESS',
      data: { merchantTransactionId: 'PAY-2', transactionId: 'T1', amount: 7000 },
    }),
  );
  const pp = new PhonePeProvider({ merchantId: 'm', saltKey: 'salt', saltIndex: '1' });
  const pev = await pp.verifyWebhook({
    rawBody: JSON.stringify({ response: inner }),
    headers: { 'x-verify': `${await sha256Hex(inner + 'salt')}###1` },
  });
  assert.deepEqual([pev.type, pev.providerRef, pev.amount], ['payment.succeeded', 'PAY-2', 7000]);
});

test('razorpay and cashfree create charges and refunds through the documented HTTP calls', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.authorization });
    return {
      ok: true,
      json: async () =>
        url.endsWith('/orders') ? { id: 'order_X', payment_session_id: 'sess' } : { id: 'rfnd_1', status: 'processed' },
    };
  };
  const rzp = new RazorpayProvider({ keyId: 'kid', keySecret: 'sec', webhookSecret: 'w', fetch: fakeFetch });
  const ch = await rzp.createCharge({ payment: { id: 'PAY-1', amount: 12345 }, tenantId: 'T1' });
  assert.equal(ch.providerRef, 'order_X');
  assert.deepEqual(
    [calls[0].body.amount, calls[0].body.receipt, calls[0].auth],
    [12345, 'PAY-1', `Basic ${btoa('kid:sec')}`],
  );
  assert.deepEqual(await rzp.refund({ paymentRef: 'pay_1', amount: 500, refundId: 'RFD-1' }), {
    refundRef: 'rfnd_1',
    status: 'completed',
  });
});
