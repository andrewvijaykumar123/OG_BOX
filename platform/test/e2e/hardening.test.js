import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { world } from '../helpers.js';
import { seed } from '../fixtures.js';
import { createPlatform } from '../../src/platform.js';
import { RateLimiter } from '../../src/kernel/ratelimit.js';
import { RazorpayProvider } from '../../src/pay/providers.js';
import { createConsoleApi } from '../../src/console/api.js';
import { hashPassword } from '../../src/console/auth.js';
import { ingestRollups } from '../../src/console/ingest.js';
import { computeLine } from '../../src/tax/gst.js';
import { EVENTS } from '../../src/kernel/events.js';
import { newTotpSecret, totp } from '../../src/iam/mfa.js';

const signRazorpay = (secret, body) => createHmac('sha256', secret).update(body).digest('hex');

test('hardening: rate_limits purge(60) preserves active 900s login/MFA lockouts', async () => {
  const w = await world();
  const limiter = new RateLimiter(w.db, w.now);
  await limiter.hit('lockout:login:t1:u1', 5, 900);
  await limiter.hit('req:t1:k1', 10, 60);
  w.tick(3 * 60_000);
  await limiter.purge(60);
  assert.equal(await limiter.peek('lockout:login:t1:u1', 900), 1);
  assert.equal(await limiter.peek('req:t1:k1', 60), 0);
});

test('hardening: outbox reclaims stale processing rows after eviction', async () => {
  const w = await world();
  let seen = 0;
  w.bus.on('test.ping', () => {
    seen++;
  });
  await w.db.run(
    "INSERT INTO outbox (id, tenant_id, outlet_id, type, payload, status, attempts, next_at, created_at) VALUES ('EVT-STALE','t1',NULL,'test.ping','{}','processing',1,?,?)",
    [new Date(w.now() - 180_000).toISOString(), new Date(w.now() - 180_000).toISOString()],
  );
  const res = await w.bus.drain();
  assert.equal(res.delivered, 1);
  assert.equal(seen, 1);
});

test('hardening: odd GST slab rate splits CGST/SGST without throwing', () => {
  const line = computeLine(
    { name: 'Tea', qty: 1, unitPrice: 10000, rateBps: 25, inclusive: false },
    { intraState: true, slabs: [0, 25, 500] },
  );
  assert.equal(line.tax, 25);
  assert.equal(line.cgst + line.sgst, 25);
});

test('hardening: razorpay refund uses paymentRef and failed refund voids credit note', async () => {
  const f = await seed();
  let refundUrl = '';
  const fakeFetch = async (u) => {
    const s = String(u);
    if (s.endsWith('/v1/orders')) return new Response(JSON.stringify({ id: 'order_rzp_1' }), { status: 200 });
    if (s.includes('/refund')) {
      refundUrl = s;
      return new Response(JSON.stringify({ error: { description: 'gateway down' } }), { status: 500 });
    }
    throw new Error(`Unexpected fetch ${s}`);
  };
  f.p.payments.d.provider = async () =>
    new RazorpayProvider({ keyId: 'rzp_test', keySecret: 'sec_test', webhookSecret: 'wh_sec', fetch: fakeFetch });
  const o = await f.p.orders.create(f.staff.mgr1, f.o1.id, {
    channel: 'take',
    items: [{ itemId: f.items.burger.id, qty: 1 }],
  });
  await f.p.orders.place(f.staff.mgr1, o.id);
  {
    const payInit = await f.p.payments.initiateOnline(f.staff.mgr1, o.id, {
      provider: 'razorpay',
    });
    const amt = payInit.checkout.amount;
    const payload = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_rzp_99', order_id: 'order_rzp_1', amount: amt } } },
    });
    const wh = await f.p.payments.handleWebhook({
      tenantId: f.tenantId,
      provider: 'razorpay',
      rawBody: payload,
      headers: {
        'x-razorpay-signature': signRazorpay('wh_sec', payload),
        'x-razorpay-event-id': 'evt_1',
      },
    });
    assert.equal(wh.status, 'applied');

    const failed = await f.p.payments.requestRefund(f.staff.mgr1, payInit.paymentId, {
      amount: amt,
      reason: 'Customer cancelled',
    });
    assert.equal(failed.status, 'failed');
    assert.match(refundUrl, /\/v1\/payments\/pay_rzp_99\/refund$/);

    const cns = await f.p.repo.listAll(f.owner, 'credit_note', { outletId: f.o1.id });
    assert.equal(cns[0].data.status, 'voided');
    const invs = await f.p.invoices.forOrder(f.owner, o.id);
    assert.equal(invs[0].data.creditedTotal, 0);
    assert.equal(invs[0].data.status, 'issued');
  }
});

test('hardening: console GET /me reports operator MFA status and 7D forecast is positive', async () => {
  const w = await world();
  const admin = { u: 'cornerstoneadmin', ...(await hashPassword('Super-Passw0rd!')), totp: newTotpSecret() };
  const p = createPlatform({
    db: w.db,
    now: w.now,
    qrSecret: 'q',
    publicBase: 'https://ayini.test',
    piiKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(5))),
    piiHashKey: 'h',
    sessionSecret: 's',
    consoleAdmin: admin,
    consoleOwnerMfa: true,
  });
  const t = await p.tenants.onboard(
    {
      name: 'Gamma Eats',
      slug: 'gamma-eats',
      plan: 'growth',
      ownerEmail: 'owner@gamma.test',
      ownerName: 'Gamma',
      branches: [{ name: 'Gamma HQ', code: 'GHQ', city: 'Chennai' }],
    },
    'test',
  );
  const day = (n) => new Date(p.now() - n * 86_400_000).toISOString().slice(0, 10);
  await ingestRollups(p, {
    tenantId: 'gamma-eats',
    outletId: t.outlets[0].id,
    rows: Array.from({ length: 60 }, (_, i) => ({
      date: day(59 - i),
      orders: 20,
      cancelled: 0,
      gross: 200_000,
      discounts: 0,
      net: 200_000,
      tax: 10_000,
      takings: 210_000,
      refunds: 0,
      items: 40,
      custNew: 5,
      custRepeat: 15,
      prepN: 20,
      prepSumMin: 180,
      prepOk: 19,
      byChannel: { dine_in: { o: 20, n: 200_000 } },
      byHour: { 12: 20 },
      byMethod: { upi_qr: 200_000 },
      topItems: {},
    })),
  });
  const api = createConsoleApi(p, { allowedOrigins: ['https://ayini.test'] });
  const call = async (path, token, method = 'GET', body) => {
    const res = await api(
      new Request(`https://api.test/v1/console${path}`, {
        method,
        headers: {
          origin: 'https://ayini.test',
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: res.status, json: JSON.parse(await res.text()) };
  };
  const loginRes = await call('/auth/login', null, 'POST', {
    username: 'cornerstoneadmin',
    password: 'Super-Passw0rd!',
    code: await totp(admin.totp, w.now()),
  });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.json));
  const rootTok = loginRes.json.token;

  w.tick(30_000);
  const op = await call(
    '/users',
    rootTok,
    'POST',
    {
      user: {
        username: 'ops.lead',
        role: 'analyst',
        password: 'Operator-Passw0rd!',
        mfa: true,
      },
      confirm: { password: 'Super-Passw0rd!', code: await totp(admin.totp, w.now()) },
    },
  );
  assert.equal(op.status, 200, JSON.stringify(op.json));
  const opTok = (
    await call('/auth/login', null, 'POST', {
      username: 'ops.lead',
      password: 'Operator-Passw0rd!',
      code: await totp(op.json.totpSecret, w.now()),
    })
  ).json.token;
  const me = await call('/me', opTok);
  assert.equal(me.json.mfa, true);

  const ov7 = await call('/overview?days=7', opTok);
  assert.equal(ov7.json.forecast.length, 14);
  assert.ok(ov7.json.forecast.every((x) => x.net > 0), '7D view must still compute non-zero 56-day forecast');
  assert.ok(EVENTS.ORDER_COMPLETED);
});
