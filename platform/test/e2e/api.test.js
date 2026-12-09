import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { createApi } from '../../src/api/router.js';
import { runMaintenance } from '../../src/worker/maintenance.js';
import { build } from '../../src/worker/index.js';
import { D1Db } from '../../src/kernel/db.js';
import { totp } from '../../src/iam/mfa.js';

const BASE = 'https://api.ogbox.test';
const idToken = (email) => btoa(JSON.stringify({ uid: email, email }));

async function setup() {
  const f = await seed();
  const logs = [];
  const errors = [];
  const api = createApi(f.p, {
    allowedOrigins: ['https://ogbox-admin.pages.dev'],
    logger: (l) => logs.push(l),
    onError: (e, i) => errors.push({ e, i }),
    userPerMinute: 1000,
    anonPerMinute: 5,
  });
  const call = (method, path, { body, headers = {}, raw } = {}) =>
    api(
      new Request(`${BASE}${path}`, {
        method,
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      }),
    );
  const secrets = new Map();
  const login = async (email) => {
    const post = (path, body, token) =>
      call('POST', path, { body, headers: token ? { authorization: `Bearer ${token}` } : {} }).then((r) => r.json());
    if (secrets.has(email)) f.w.tick(30_000); // each TOTP step can be used once
    const code = secrets.has(email) ? await totp(secrets.get(email), f.w.now()) : undefined;
    const s = await post('/v1/auth/session', {
      tenantId: f.tenantId,
      idToken: idToken(email),
      deviceId: 'dev-1',
      mfaCode: code,
    });
    if (s.mfaPending) {
      const { secret } = await post('/v1/auth/mfa/enrol', undefined, s.token);
      await post('/v1/auth/mfa/activate', { code: await totp(secret, f.w.now()) }, s.token);
      secrets.set(email, secret);
    }
    return s.token;
  };
  return { f, api, call, login, logs, errors };
}

test('API: health, readiness, security headers, request ids, structured logs', async () => {
  const { call, logs } = await setup();
  const r = await call('GET', '/v1/health', { headers: { 'x-request-id': 'abc-123' } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).status, 'ok');
  assert.equal(r.headers.get('x-request-id'), 'abc-123');
  for (const [h, v] of [
    ['x-content-type-options', 'nosniff'],
    ['cache-control', 'no-store'],
    ['referrer-policy', 'no-referrer'],
    ['x-api-version', '1'],
  ])
    assert.equal(r.headers.get(h), v);
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(r.headers.get('strict-transport-security'), /max-age=63072000/);
  assert.equal((await (await call('GET', '/v1/ready')).json()).status, 'ready');
  assert.deepEqual([logs[0].requestId, logs[0].status, logs[0].method], ['abc-123', 200, 'GET']);
  assert.equal((await call('GET', '/v1/nope')).status, 404);
  assert.equal((await call('GET', '/other')).status, 404);
  assert.equal((await call('PATCH', '/v1/health')).status, 405);
  assert.equal((await call('DELETE', '/v1/health')).status, 405);
});

test('API: CORS allow-list, preflight, no wildcard', async () => {
  const { call } = await setup();
  const ok = await call('GET', '/v1/health', { headers: { origin: 'https://ogbox-admin.pages.dev' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://ogbox-admin.pages.dev');
  assert.equal(ok.headers.get('vary'), 'Origin');
  assert.equal(ok.headers.get('access-control-allow-credentials'), null);
  assert.equal(
    (await call('GET', '/v1/health', { headers: { origin: 'https://evil.example' } })).headers.get(
      'access-control-allow-origin',
    ),
    null,
  );
  const pre = await call('OPTIONS', '/v1/orders', { headers: { origin: 'https://ogbox-admin.pages.dev' } });
  assert.deepEqual(
    [pre.status, pre.headers.get('access-control-allow-headers').includes('idempotency-key')],
    [204, true],
  );
  assert.equal((await call('OPTIONS', '/v1/orders', { headers: { origin: 'https://evil.example' } })).status, 403);
});

test('API: login, session auth, orders with idempotency, pagination, DTOs without personal data', async () => {
  const { f, call, login } = await setup();
  assert.equal((await call('GET', '/v1/me')).status, 401);
  assert.equal((await call('GET', '/v1/me', { headers: { authorization: 'Bearer garbage' } })).status, 401);
  const token = await login('cash1@example.com');
  const auth = { authorization: `Bearer ${token}` };
  const me = await (await call('GET', '/v1/me', { headers: auth })).json();
  assert.deepEqual([me.id, me.role, me.outlets], ['cash1', 'cashier', [f.o1.id]]);
  const menu = await (await call('GET', `/v1/outlets/${f.o1.id}/menu`, { headers: auth })).json();
  assert.equal(menu.items.length, 4);
  assert.deepEqual(Object.keys(menu.items[0]).sort(), [
    'available',
    'categoryId',
    'hsn',
    'id',
    'name',
    'price',
    'rateBps',
    'veg',
  ]);

  const body = { channel: 'take', items: [{ itemId: f.items.burger.id, qty: 2 }] };
  const noKey = await call('POST', `/v1/outlets/${f.o1.id}/orders`, { body, headers: auth });
  assert.equal(noKey.status, 400);
  const h = { ...auth, 'idempotency-key': 'api-order-0001' };
  const created = await call('POST', `/v1/outlets/${f.o1.id}/orders`, { body, headers: h });
  assert.equal(created.status, 201);
  const order = await created.json();
  assert.deepEqual([order.status, order.lines.length, order.totals.payable > 0], ['placed', 1, true]);
  const replay = await call('POST', `/v1/outlets/${f.o1.id}/orders`, { body, headers: h });
  assert.deepEqual(
    [replay.status, replay.headers.get('idempotent-replayed'), (await replay.json()).id],
    [200, 'true', order.id],
  );
  assert.equal(
    (
      await call('POST', `/v1/outlets/${f.o1.id}/orders`, {
        body: { ...body, items: [{ itemId: f.items.fries.id, qty: 1 }] },
        headers: h,
      })
    ).status,
    422,
    'same key, different payload',
  );
  assert.equal((await f.p.repo.listAll(f.owner, 'order', { outletId: f.o1.id })).length, 1);

  const list = await (
    await call('GET', `/v1/outlets/${f.o1.id}/orders?status=placed&limit=1`, { headers: auth })
  ).json();
  assert.deepEqual([list.items.length, list.nextCursor], [1, null]);
  assert.equal((await call('GET', `/v1/outlets/${f.o1.id}/orders?status=bogus`, { headers: auth })).status, 400);
  assert.equal((await call('GET', `/v1/outlets/${f.o2.id}/orders`, { headers: auth })).status, 403);
  const one = await (await call('GET', `/v1/orders/${order.id}`, { headers: auth })).json();
  assert.ok(!JSON.stringify(one).includes('Enc') && !('data' in one) && !('dest' in one));

  const pay = await call('POST', `/v1/orders/${order.id}/payments`, {
    body: { method: 'card', amount: order.totals.payable, reference: 'AUTH9' },
    headers: { ...auth, 'idempotency-key': 'api-pay-00001' },
  });
  assert.equal(pay.status, 201);
  assert.equal(
    (await (await call('GET', `/v1/orders/${order.id}/invoices`, { headers: auth })).json()).items.length,
    1,
  );
  assert.equal(
    (await call('GET', `/v1/outlets/${f.o1.id}/reports/sales?from=2026-12-07&to=2026-12-07`, { headers: auth })).status,
    403,
    'cashiers have no reports permission',
  );

  // pagination walks everything exactly once
  for (let i = 0; i < 4; i++)
    await call('POST', `/v1/outlets/${f.o1.id}/orders`, {
      body,
      headers: { ...auth, 'idempotency-key': `api-order-p${i}00000` },
    });
  const seen = [];
  let cursor = '';
  do {
    const pg = await (await call('GET', `/v1/outlets/${f.o1.id}/orders?limit=2${cursor}`, { headers: auth })).json();
    seen.push(...pg.items.map((o) => o.id));
    cursor = pg.nextCursor ? `&cursor=${pg.nextCursor}` : '';
  } while (cursor);
  assert.equal(new Set(seen).size, 5);

  // logout revokes the session
  assert.equal((await call('DELETE', '/v1/auth/session', { headers: auth })).status, 204);
  assert.equal((await call('GET', '/v1/me', { headers: auth })).status, 401);
});

test('API: validation, content type, body size, malformed JSON', async () => {
  const { f, call, login } = await setup();
  const auth = { authorization: `Bearer ${await login('cash1@example.com')}`, 'idempotency-key': 'api-val-000001' };
  assert.equal(
    (
      await call('POST', `/v1/outlets/${f.o1.id}/orders`, {
        headers: { ...auth, 'content-type': 'text/plain' },
        raw: '{}',
      })
    ).status,
    415,
  );
  assert.equal(
    (
      await call('POST', `/v1/outlets/${f.o1.id}/orders`, {
        headers: { ...auth, 'content-type': 'application/json' },
        raw: '{nope',
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call('POST', `/v1/outlets/${f.o1.id}/orders`, {
        headers: { ...auth, 'content-type': 'application/json' },
        raw: 'x'.repeat(300_000),
      })
    ).status,
    413,
  );
  const bad = await call('POST', `/v1/outlets/${f.o1.id}/orders`, {
    body: { channel: 'take', items: [{ itemId: f.items.burger.id, qty: 0 }] },
    headers: auth,
  });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, 'validation_failed');
  const extra = await call('POST', `/v1/outlets/${f.o1.id}/orders`, {
    body: { channel: 'take', items: [{ itemId: f.items.burger.id, qty: 1 }], totals: { payable: 1 } },
    headers: { ...auth, 'idempotency-key': 'api-val-000002' },
  });
  assert.equal(extra.status, 400, 'unknown fields cannot be smuggled in');
  const xss = await call('POST', `/v1/outlets/${f.o1.id}/orders`, {
    body: { channel: 'take', items: [{ itemId: f.items.burger.id, qty: 1, notes: '<script>alert(1)</script>' }] },
    headers: { ...auth, 'idempotency-key': 'api-val-000003' },
  });
  assert.equal(xss.status, 400);
});

test('API: rate limiting, API keys, tenant isolation, Tally export, internal errors are not leaked', async () => {
  const { f, call, errors, api } = await setup();
  for (let i = 0; i < 5; i++)
    assert.equal(
      (await call('POST', '/v1/auth/session', { body: { tenantId: 'T1', idToken: idToken('nobody@example.com') } }))
        .status,
      403,
    );
  const limited = await call('POST', '/v1/auth/session', {
    body: { tenantId: 'T1', idToken: idToken('nobody@example.com') },
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);

  const { key } = await f.p.apiKeys.create(f.owner, {
    name: 'reporting',
    scopes: ['reports.read', 'accounting.export', 'orders.read'],
    outlets: [f.o1.id],
  });
  const k = { 'x-api-key': key };
  assert.equal(
    (await call('GET', `/v1/outlets/${f.o1.id}/reports/sales?from=2026-12-01&to=2026-12-07`, { headers: k })).status,
    200,
  );
  assert.equal(
    (await call('GET', `/v1/outlets/${f.o2.id}/reports/sales?from=2026-12-01&to=2026-12-07`, { headers: k })).status,
    403,
  );
  const tally = await call('GET', `/v1/exports/tally?outletId=${f.o1.id}&from=2026-12-01&to=2026-12-07`, {
    headers: k,
  });
  assert.deepEqual([tally.status, tally.headers.get('content-type')], [200, 'application/xml; charset=utf-8']);
  assert.ok((await tally.text()).includes('<ENVELOPE>'));
  assert.equal(
    (await call('POST', '/v1/ai/query', { body: { question: 'sales yesterday' }, headers: k })).status,
    401,
    'AI endpoints need a person, not an API key',
  );
  assert.equal((await call('GET', '/v1/me', { headers: { 'x-api-key': key.replace(f.tenantId, 'T2') } })).status, 401);

  // a second tenant's key cannot read this tenant's orders
  const owner2 = f.w.ctx('T2', 'owner');
  const brand = await f.p.org.createBrand(owner2, { name: 'B2' });
  const out2 = await f.p.org.createOutlet(owner2, {
    brandId: brand.id,
    name: 'Other',
    code: 'OTH',
    tax: { legalName: 'Other', address: 'x street', stateCode: '27', inclusive: true },
  });
  const k2 = (await f.p.apiKeys.create(owner2, { name: 'k2', scopes: ['orders.read'] })).key;
  const o = await f.p.orders.create(f.staff.cap1, f.o1.id, {
    channel: 'take',
    items: [{ itemId: f.items.fries.id, qty: 1 }],
  });
  assert.equal((await call('GET', `/v1/orders/${o.id}`, { headers: { 'x-api-key': k2 } })).status, 404);
  assert.equal((await call('GET', `/v1/outlets/${f.o1.id}/orders`, { headers: { 'x-api-key': k2 } })).status, 404);
  void out2;

  // unexpected failures return a generic body and reach the error hook with the request id only
  const broken = createApi(
    {
      ...f.p,
      db: {
        first: async () => {
          throw new Error('secret db password leaked');
        },
        run: f.p.db.run.bind(f.p.db),
      },
    },
    { onError: (e, i) => errors.push({ e, i }) },
  );
  const res = await broken(new Request(`${BASE}/v1/ready`));
  const text = await res.text();
  assert.equal(res.status, 500);
  assert.ok(!text.includes('secret db password') && text.includes('internal_error'));
  assert.ok(errors.some((x) => x.i.requestId && String(x.e.message).includes('secret db password')));
  void api;
});

test('API: provider webhooks are verified before use and are idempotent', async () => {
  const { f, call } = await setup();
  const order = await f.p.orders.create(f.staff.cap1, f.o1.id, {
    channel: 'take',
    prepaid: true,
    items: [{ itemId: f.items.fries.id, qty: 1 }],
  });
  const { paymentId } = await f.p.payments.initiateOnline(f.staff.cap1, order.id, {
    provider: 'sandbox',
    returnUrl: 'https://ogbox.pages.dev/done',
  });
  const pay = await f.p.repo.require(f.owner, 'payment', paymentId);
  const signed = await f.sandbox.signedEvent({
    id: 'api-evt-1',
    type: 'payment.succeeded',
    providerRef: pay.data.providerRef,
    amount: pay.data.amount,
  });
  const post = (headers) =>
    call('POST', `/v1/webhooks/payments/sandbox/${f.tenantId}`, {
      raw: signed.rawBody,
      headers: { 'content-type': 'application/json', ...headers },
    });
  assert.equal((await post({ 'x-og-signature': 'bad' })).status, 403);
  assert.deepEqual(await (await post(signed.headers)).json(), { status: 'applied' });
  assert.deepEqual(await (await post(signed.headers)).json(), { status: 'duplicate' });
  assert.equal((await f.p.repo.require(f.owner, 'order', order.id)).data.paid, pay.data.amount);
  assert.equal(
    (await call('GET', `/v1/webhooks/whatsapp/${f.tenantId}?hub.mode=subscribe&hub.challenge=12345&hub.verify_token=x`))
      .status,
    200,
  );
  const wa = await f.wa.signed([{ type: 'inbound', from: '+919999999999', text: 'hello' }]);
  assert.equal(
    (await call('POST', `/v1/webhooks/whatsapp/${f.tenantId}`, { raw: wa.rawBody, headers: wa.headers })).status,
    200,
  );
  assert.equal(
    (
      await call('POST', `/v1/webhooks/whatsapp/${f.tenantId}`, {
        raw: wa.rawBody,
        headers: { 'x-hub-signature-256': 'sha256=00' },
      })
    ).status,
    403,
  );
});

test('AI endpoints and offline sync over HTTP', async () => {
  const { f, call, login } = await setup();
  const mgr = { authorization: `Bearer ${await login('mgr1@example.com')}` };
  const r = await call('POST', '/v1/ai/query', {
    body: { question: 'sales yesterday', outletId: f.o1.id },
    headers: mgr,
  });
  const j = await r.json();
  assert.deepEqual([r.status, j.tool, j.executed, !!j.evidence], [200, 'sales_summary', false, true]);
  const sync = await call('POST', `/v1/sync/${f.o1.id}`, {
    body: {
      deviceId: 'dev-9',
      ops: [
        {
          opId: 'http-op-00001',
          type: 'order.create',
          payload: { channel: 'take', items: [{ itemId: f.items.fries.id, qty: 1 }] },
        },
      ],
    },
    headers: mgr,
  });
  assert.equal((await sync.json()).results[0].status, 'applied');
});

test('maintenance job and Worker bindings', async () => {
  const f = await seed();
  const { p, owner, staff, o1, items } = f;
  const ep = await p.webhooks.createEndpoint(owner, { url: 'https://hooks.example.com/og', events: ['order.created'] });
  await p.orders.create(staff.cash1, o1.id, { channel: 'take', items: [{ itemId: items.fries.id, qty: 1 }] });
  const out = await runMaintenance(p);
  assert.equal(out.events.delivered >= 1, true);
  assert.deepEqual(out.webhooks, { delivered: 1, retried: 0, dead: 0 });
  assert.equal(f.net.calls.length, 1);
  void ep;
  assert.throws(() => build({}), /Missing required binding DB/);
  const prep = []; // a D1-shaped binding is wrapped by the adapter
  const fakeD1 = {
    prepare: (sql) => ({
      bind: (...a) => ({
        all: async () => ({ results: [] }),
        first: async () => ({ n: 1 }),
        run: async () => ({ meta: { changes: 1 } }),
        sql,
        a,
      }),
    }),
    batch: async (xs) => prep.push(xs.length),
  };
  const d1 = new D1Db(fakeD1);
  assert.deepEqual(await d1.all('SELECT 1'), []);
  assert.equal((await d1.run('DELETE FROM x')).changes, 1);
  await d1.batch([{ sql: 'SELECT 1' }, { sql: 'SELECT 2', params: [1] }]);
  assert.deepEqual(prep, [2]);
  const env = {
    DB: fakeD1,
    QR_SECRET: 'q',
    PUBLIC_BASE: 'https://x.example',
    PII_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(1))),
    PII_HASH_KEY: 'h',
    SESSION_SECRET: 's',
    FIREBASE_PROJECT_ID: 'proj',
    ALLOWED_ORIGINS: 'https://a.example, https://b.example',
  };
  const built = build(env);
  assert.equal(typeof built.api, 'function');
  assert.equal((await built.api(new Request('https://x.example/v1/health'))).status, 200);
});

test('API: kitchen board, ticket status and order transitions over HTTP', async () => {
  const { f, call, login } = await setup();
  const mgr = { authorization: `Bearer ${await login('mgr1@example.com')}`, 'idempotency-key': 'api-kds-000001' };
  const o = await (
    await call('POST', `/v1/outlets/${f.o1.id}/orders`, {
      body: { channel: 'take', items: [{ itemId: f.items.burger.id, qty: 1 }] },
      headers: mgr,
    })
  ).json();
  const board = await (await call('GET', `/v1/outlets/${f.o1.id}/kitchen`, { headers: mgr })).json();
  assert.equal(board.items.length, 1);
  const id = board.items[0].id;
  assert.equal(
    (await call('POST', `/v1/kots/${id}/status`, { body: { status: 'preparing' }, headers: mgr })).status,
    200,
  );
  assert.equal((await call('POST', `/v1/kots/${id}/status`, { body: { status: 'ready' }, headers: mgr })).status, 200);
  assert.equal((await (await call('GET', `/v1/orders/${o.id}`, { headers: mgr })).json()).status, 'ready');
  assert.equal(
    (await call('POST', `/v1/orders/${o.id}/transition`, { body: { to: 'bogus' }, headers: mgr })).status,
    400,
  );
  assert.equal(
    (await call('POST', `/v1/orders/${o.id}/transition`, { body: { to: 'completed' }, headers: mgr })).status,
    409,
    'unpaid orders cannot complete',
  );
});
