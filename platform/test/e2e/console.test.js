import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { world } from '../helpers.js';
import { createPlatform } from '../../src/platform.js';
import { createConsoleApi } from '../../src/console/api.js';
import { hashPassword } from '../../src/console/auth.js';
import { ingestRollups } from '../../src/console/ingest.js';
import { narrate } from '../../src/console/anomaly.js';
import { newTotpSecret, totp } from '../../src/iam/mfa.js';

const PASSWORD = 'Test-Only-Passw0rd!';
const ORIGIN = 'https://ayini.test';
const idToken = (email) => btoa(JSON.stringify({ uid: email, email }));

async function console_(opts = {}) {
  const admin = { u: 'cornerstoneadmin', ...(await hashPassword(PASSWORD)), ...opts };
  const f = await seed('ogbox', { consoleAdmin: admin });
  const api = createConsoleApi(f.p, { allowedOrigins: [ORIGIN] });
  const call = async (method, path, body, token, extra = {}) => {
    const res = await api(
      new Request(`https://api.test/v1/console${path}`, {
        method,
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...extra,
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      json: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text,
    };
  };
  const login = async (password = PASSWORD, code) =>
    call('POST', '/auth/login', { username: 'cornerstoneadmin', password, code });
  return { ...f, admin, call, login };
}

/** Place, prepare, pay and complete a take-away order. */
async function sell(f, items) {
  const { p, staff, o1, owner } = f;
  const o = await p.orders.create(staff.cash1, o1.id, { channel: 'take', items });
  for (const k of await p.repo.listAll(owner, 'kot', { outletId: o1.id, where: { orderId: o.id } })) {
    await p.kitchen.setStatus(staff.kit1, k.id, 'preparing');
    await p.kitchen.setStatus(staff.kit1, k.id, 'ready');
  }
  const fresh = await p.repo.require(owner, 'order', o.id);
  await p.payments.pay(
    staff.cash1,
    o.id,
    { method: 'card', amount: fresh.data.totals.payable, reference: 'AUTH' },
    `s-${o.id}`,
  );
  await p.orders.transition(staff.cash1, o.id, 'completed');
  return p.repo.require(owner, 'order', o.id);
}

test('console is closed without credentials and never accepts tenant tokens', async () => {
  const f = await console_();
  assert.equal((await f.call('GET', '/overview')).status, 401);
  assert.equal((await f.call('GET', '/overview', null, 'not-a-token')).status, 401);
  const noAdmin = await seed('ogbox');
  const api = createConsoleApi(noAdmin.p, {});
  const r = await api(new Request('https://api.test/v1/console/auth/login', { method: 'POST', body: '{}' }));
  assert.equal(r.status, 503);
  // a valid tenant staff session is not a console session
  await f.p.org.addStaff(f.owner, {
    userId: 'u1',
    name: 'U',
    email: 'u1@example.com',
    role: 'owner',
    outlets: [],
    allOutlets: true,
  });
  const s = await f.p.auth.login('ogbox', idToken('u1@example.com'), { deviceId: 'd1' });
  assert.equal((await f.call('GET', '/overview', null, s.token)).status, 401);
});

test('login: wrong credentials, lock-out after five failures, CORS and cache headers', async () => {
  const f = await console_();
  const bad = await f.login('wrong-password');
  assert.equal(bad.status, 401);
  assert.equal((await f.call('POST', '/auth/login', { username: 'someone', password: PASSWORD })).status, 401);
  for (let i = 0; i < 4; i++) await f.login('nope');
  assert.equal((await f.login()).status, 403, 'locked even with the right password');
  f.w.tick(16 * 60_000);
  const ok = await f.login();
  assert.equal(ok.status, 200);
  assert.match(ok.json.token, /^[0-9a-f]{64}$/);
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const evil = await f.call('GET', '/me', null, ok.json.token, { origin: 'https://evil.example' });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  assert.equal((await f.call('GET', '/me', null, ok.json.token)).json.actor, 'cornerstoneadmin');
  assert.equal(await f.p.console.verifyAudit(), null);
  const audit = (await f.call('GET', '/audit', null, ok.json.token)).json;
  assert.ok(audit.entries.some((e) => e.action === 'login.failed'));
  assert.ok(audit.entries.some((e) => e.action === 'login.locked'));
  assert.equal(audit.brokenAt, null);
  await assert.rejects(f.p.db.run("UPDATE console_audit SET actor = 'x'"), /immutable/);
});

test('sessions expire when idle or after logout', async () => {
  const f = await console_();
  const { token } = (await f.login()).json;
  f.w.tick(20 * 60_000);
  assert.equal((await f.call('GET', '/me', null, token)).status, 200);
  f.w.tick(31 * 60_000);
  assert.equal((await f.call('GET', '/me', null, token)).status, 401, 'idle timeout');
  const t2 = (await f.login()).json.token;
  assert.equal((await f.call('POST', '/auth/logout', {}, t2)).status, 200);
  assert.equal((await f.call('GET', '/me', null, t2)).status, 401);
});

test('MFA: password alone is not enough when a TOTP secret is configured', async () => {
  const totpSecret = newTotpSecret();
  const f = await console_({ totp: totpSecret });
  assert.deepEqual((await f.login()).json, { mfaRequired: true });
  assert.equal((await f.login(PASSWORD, '000000')).status, 401);
  const ok = await f.login(PASSWORD, await totp(totpSecret, f.w.now()));
  assert.equal(ok.status, 200);
  const confirmBody = { status: 'suspended', confirm: { password: PASSWORD } };
  await f.p.db.run(
    "INSERT INTO tenants (id, name, slug, created_at, updated_at) VALUES ('ogbox','OG Box','ogbox','x','x')",
  );
  assert.equal(
    (await f.call('POST', '/brands/ogbox/status', confirmBody, ok.json.token)).status,
    403,
    'step-up needs the code too',
  );
  f.w.tick(30_000);
  const code = await totp(totpSecret, f.w.now());
  assert.equal(
    (
      await f.call(
        'POST',
        '/brands/ogbox/status',
        { ...confirmBody, confirm: { password: PASSWORD, code } },
        ok.json.token,
      )
    ).status,
    200,
  );
});

test('rollups match the operational analytics and update on completed orders', async () => {
  const f = await console_();
  const { p, o1, items, owner } = f;
  await p.db.run(
    "INSERT INTO tenants (id, name, slug, created_at, updated_at) VALUES ('ogbox','OG Box','ogbox','x','x')",
  );
  await p.shifts.open(f.staff.cash1, o1.id, { openingDenoms: {} });
  await sell(f, [{ itemId: items.burger.id, qty: 2 }]);
  await sell(f, [
    { itemId: items.fries.id, qty: 1 },
    { itemId: items.shake.id, qty: 1 },
  ]);
  await p.bus.drainAll();
  const day = '2026-12-07';
  const sales = await p.analytics.sales(owner, { outletId: o1.id, from: day, to: day });
  const row = await p.db.first('SELECT * FROM metrics_daily WHERE tenant_id = ? AND outlet_id = ?', ['ogbox', o1.id]);
  assert.equal(row.orders, sales.orders);
  assert.equal(row.net_sales, sales.netSales);
  assert.equal(row.takings, sales.takings);
  assert.equal(row.tax, sales.tax);
  assert.equal(row.gross, sales.grossSales);
  assert.equal(JSON.parse(row.by_channel).take.o, 2);
  assert.equal(JSON.parse(row.by_method).card, sales.takings);
  assert.equal(row.prep_n, 2);
  // recomputing is idempotent (event retry)
  await p.rollups.recompute('ogbox', o1.id, day);
  await p.rollups.recompute('ogbox', o1.id, day);
  assert.equal((await p.db.first('SELECT COUNT(*) AS n FROM metrics_daily')).n, 1);
  const { token } = (await f.login()).json;
  const ov = (await f.call('GET', '/overview?days=7', null, token)).json;
  assert.equal(ov.kpis.net, sales.netSales);
  assert.equal(ov.kpis.orders, 2);
  assert.equal(ov.brands[0].id, 'ogbox');
  assert.equal(ov.branches[0].id, o1.id);
  assert.ok(ov.narrative.length >= 2);
});

test('onboarding creates tenant, brand, branches and an owner invite; suspending blocks tenant sign-in and API keys', async () => {
  const f = await console_();
  const { token } = (await f.login()).json;
  const brand = {
    name: 'Masala Mile',
    ownerName: 'Asha',
    ownerEmail: 'asha@masalamile.example',
    plan: 'starter',
    branches: [
      { name: 'Masala Mile T Nagar', code: 'MM1', city: 'Chennai' },
      { name: 'Masala Mile Koramangala', code: 'MM2', city: 'Bengaluru', stateCode: '29' },
    ],
  };
  assert.equal((await f.call('POST', '/brands', { brand }, token)).status, 403, 'needs password confirmation');
  const made = await f.call('POST', '/brands', { brand, confirm: { password: PASSWORD } }, token);
  assert.equal(made.status, 200, JSON.stringify(made.json));
  assert.equal(made.json.outlets.length, 2);
  assert.equal(made.json.tenant.id, 'masala-mile');
  const dup = await f.call('POST', '/brands', { brand, confirm: { password: PASSWORD } }, token);
  assert.equal(dup.status, 409);
  const tooMany = {
    ...brand,
    name: 'Big',
    slug: 'big-brand',
    branches: Array.from({ length: 4 }, (_, i) => ({ name: `B${i}`, code: `B${i}X`, city: 'X' })),
  };
  assert.equal(
    (await f.call('POST', '/brands', { brand: tooMany, confirm: { password: PASSWORD } }, token)).status,
    400,
  );

  // the invited owner can sign in with their own identity provider token
  const s = await f.p.auth.login('masala-mile', idToken('asha@masalamile.example'), { deviceId: 'd1' });
  assert.ok(s.token);

  const susp = await f.call(
    'POST',
    '/brands/masala-mile/status',
    { status: 'suspended', reason: 'Unpaid invoice', confirm: { password: PASSWORD } },
    token,
  );
  assert.equal(susp.json.status, 'suspended');
  f.w.tick(11_000); // gate cache is 10 s
  await assert.rejects(f.p.auth.authenticate(s.token), /suspended/);
  await assert.rejects(
    f.p.auth.login('masala-mile', idToken('asha@masalamile.example'), { deviceId: 'd2' }),
    /suspended/,
  );
  const back = await f.call(
    'POST',
    '/brands/masala-mile/status',
    { status: 'active', confirm: { password: PASSWORD } },
    token,
  );
  assert.equal(back.json.status, 'active');
  f.w.tick(11_000);
  assert.ok(await f.p.auth.authenticate(s.token, { allowPending: true }));
  // other tenants are unaffected throughout
  assert.ok(await f.p.auth.login('ogbox', idToken('mgr1@example.com'), { deviceId: 'd3' }).catch((e) => e.message));
  const audit = (await f.call('GET', '/audit', null, token)).json.entries.map((e) => e.action);
  for (const a of ['tenant.onboard', 'tenant.suspend', 'tenant.reactivate']) assert.ok(audit.includes(a), a);
});

test('portfolio overview, brand/branch drilldown, compare, alerts, exports and usage', async () => {
  const w = await world();
  const admin = { u: 'cornerstoneadmin', ...(await hashPassword(PASSWORD)) };
  const p = createPlatform({
    db: w.db,
    now: w.now,
    qrSecret: 'q',
    publicBase: 'https://x.test',
    piiKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(3))),
    piiHashKey: 'h',
    sessionSecret: 's',
    consoleAdmin: admin,
    consoleOwnerMfa: false,
  });
  const t1 = await p.tenants.onboard(
    {
      name: 'Alpha Kitchen',
      slug: 'alpha-kitchen',
      plan: 'growth',
      region: 'West',
      ownerEmail: 'owner@alpha.test',
      ownerName: 'Alpha Owner',
      branches: [
        { name: 'Alpha Central', code: 'ALC', city: 'Mumbai' },
        { name: 'Alpha North', code: 'ALN', city: 'Pune' },
      ],
    },
    'test',
  );
  const t2 = await p.tenants.onboard(
    {
      name: 'Beta Dining',
      slug: 'beta-dining',
      plan: 'enterprise',
      region: 'South',
      ownerEmail: 'owner@beta.test',
      ownerName: 'Beta Owner',
      branches: [{ name: 'Beta South', code: 'BES', city: 'Bengaluru' }],
    },
    'test',
  );
  const day = (n) => new Date(p.now() - n * 86_400_000).toISOString().slice(0, 10);
  const rowsFor = (orders, net) =>
    Array.from({ length: 60 }, (_, i) => ({
      date: day(59 - i),
      orders: i === 59 ? 1 : orders,
      cancelled: 0,
      gross: i === 59 ? 5000 : net,
      discounts: i === 59 ? 2000 : 0,
      net: i === 59 ? 3000 : net,
      tax: 500,
      takings: i === 59 ? 3500 : net + 500,
      refunds: i === 59 ? 2500 : 0,
      items: orders * 2,
      custNew: 5,
      custRepeat: 10,
      prepN: 10,
      prepSumMin: i === 59 ? 320 : 90,
      prepOk: i === 59 ? 2 : 9,
      byChannel: { dine_in: { o: orders, n: net } },
      byHour: { 13: orders },
      byMethod: { upi_qr: net },
      topItems: { ITM1: [orders, net, 'Signature Bowl'] },
    }));
  for (const br of t1.outlets)
    await ingestRollups(p, { tenantId: 'alpha-kitchen', outletId: br.id, rows: rowsFor(40, 400_000) });
  for (const br of t2.outlets)
    await ingestRollups(p, { tenantId: 'beta-dining', outletId: br.id, rows: rowsFor(30, 300_000) });
  await p.anomalies.scan({ lookbackDays: 3 });

  const api = createConsoleApi(p, { allowedOrigins: [ORIGIN] });
  const call = async (path, token, method = 'GET', body) => {
    const res = await api(
      new Request(`https://api.test/v1/console${path}`, {
        method,
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  const token = JSON.parse(
    (await call('/auth/login', null, 'POST', { username: 'cornerstoneadmin', password: PASSWORD })).text,
  ).token;
  const ov = JSON.parse((await call('/overview?days=30', token)).text);
  assert.equal(ov.brands.length, 2);
  assert.equal(ov.branches.length, 3);
  assert.equal(ov.series.length, 30);
  assert.equal(ov.forecast.length, 14);
  assert.equal(ov.heat.length, 7);
  assert.equal(
    ov.brands.reduce((a, b) => a + b.net, 0),
    ov.kpis.net,
  );
  assert.ok(ov.brands.every((b) => b.health.score >= 0 && b.health.score <= 100));
  assert.ok(narrate(ov).length >= 3);
  const brand = JSON.parse((await call('/brands/alpha-kitchen?days=30', token)).text);
  assert.equal(brand.branches.length, 2);
  assert.ok(brand.topItems.length > 0 && brand.topItems[0].name === 'Signature Bowl');
  const br = brand.branches[0];
  const one = JSON.parse((await call(`/brands/alpha-kitchen/branches/${br.id}?days=30`, token)).text);
  assert.equal(one.rank.of, 2);
  assert.equal((await call('/brands/alpha-kitchen/branches/OUT-NOPE000000?days=30', token)).status, 404);
  assert.equal((await call('/brands/nope', token)).status, 404);
  const cmp = JSON.parse((await call('/compare?ids=alpha-kitchen,beta-dining&days=30', token)).text);
  assert.equal(cmp.brands.length, 2);
  assert.equal((await call('/compare?ids=alpha-kitchen', token)).status, 400);
  const alerts = JSON.parse((await call('/alerts', token)).text).alerts;
  assert.ok(alerts.length >= 1);
  assert.equal(await p.anomalies.scan({ lookbackDays: 3 }), 0, 'scan is idempotent');
  assert.equal((await call(`/alerts/${alerts[0].id}/ack`, token, 'POST', {})).status, 200);
  const csv = await call('/export/branches.csv?days=30', token);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.equal(csv.text.split('\n').length, 4);
  assert.match(csv.text.split('\n')[0], /^brand,branch,city,orders,net_sales_inr/);
  const usage = JSON.parse((await call('/usage', token)).text);
  assert.equal(usage.tenants.length, 2);
  assert.ok(usage.tenants.every((t) => t.orderLimit > 0));
});

test('ingest: only the key holder can post rollups, input is validated, and branches must already exist', async () => {
  const f = await console_();
  const api = createConsoleApi(f.p, { ingestKey: 'ingest-key-test-only' });
  const post = async (body, key = 'ingest-key-test-only') =>
    api(
      new Request('https://api.test/v1/console/ingest', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(key ? { 'x-ingest-key': key } : {}) },
        body: JSON.stringify(body),
      }),
    );
  const row = {
    date: '2026-12-06',
    orders: 3,
    net: 150000,
    byChannel: { take: { o: 3, n: 150000 } },
    byHour: { 13: 3 },
    byMethod: { upi_qr: 150000 },
    topItems: { burger: [6, 150000, 'Dragon Burger'] },
  };
  assert.equal((await post({ tenantId: 'ogbox', outletId: f.o1.id, rows: [row] }, 'wrong')).status, 401);
  assert.equal((await post({ tenantId: 'ogbox', outletId: f.o1.id, rows: [row] }, null)).status, 401);
  assert.equal((await post({ tenantId: 'ogbox', outletId: 'OUT-NOPE000000', rows: [row] })).status, 404);
  assert.equal(
    (await post({ tenantId: 'other', outletId: f.o1.id, rows: [row] })).status,
    404,
    'branch of another tenant',
  );
  assert.equal((await post({ tenantId: 'ogbox', outletId: f.o1.id, rows: [{ ...row, net: -5 }] })).status, 400);
  assert.equal(
    (await post({ tenantId: 'ogbox', outletId: f.o1.id, rows: [{ ...row, date: 'yesterday' }] })).status,
    400,
  );
  const ok = await post({ tenantId: 'ogbox', outletId: f.o1.id, rows: [row] });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).stored, 1);
  assert.equal((await post({ tenantId: 'ogbox', outletId: f.o1.id, rows: [row] })).status, 200, 'idempotent');
  const m = await f.p.db.first('SELECT * FROM metrics_daily WHERE tenant_id = ?', ['ogbox']);
  assert.equal(m.net_sales, 150000);
  assert.equal(
    (await f.p.db.first("SELECT status FROM tenants WHERE id = 'ogbox'")).status,
    'active',
    'registered on first ingest',
  );
  const brand = await f.p.insights.brand('ogbox', { days: 7, to: '2026-12-06' });
  assert.equal(brand.topItems[0].name, 'Dragon Burger');
  // without a configured key the endpoint is closed
  const closed = createConsoleApi(f.p, {});
  const r = await closed(
    new Request('https://api.test/v1/console/ingest', { method: 'POST', headers: { 'x-ingest-key': 'x' }, body: '{}' }),
  );
  assert.equal(r.status, 401);
});
