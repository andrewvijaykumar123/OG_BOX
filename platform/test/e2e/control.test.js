import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { createApi } from '../../src/api/router.js';
import { createConsoleApi } from '../../src/console/api.js';
import { hashPassword } from '../../src/console/auth.js';
import { ipAllowed } from '../../src/console/control.js';
import { totp } from '../../src/iam/mfa.js';

const PASSWORD = 'Test-Only-Passw0rd!';
const ORIGIN = 'https://ayini.test';

async function setup() {
  const admin = { u: 'cornerstoneadmin', ...(await hashPassword(PASSWORD)) };
  const f = await seed('ogbox', { consoleAdmin: admin });
  const api = createConsoleApi(f.p, { allowedOrigins: [ORIGIN] });
  const call = async (method, path, body, token) => {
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
    const text = await res.text();
    return { status: res.status, json: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  const login = async (username = 'cornerstoneadmin', password = PASSWORD) =>
    (await call('POST', '/auth/login', { username, password })).json.token;
  const t = f.w.now();
  await f.p.db.run(
    "INSERT INTO tenants (id, name, slug, plan, created_at, updated_at, state_since) VALUES ('ogbox','OG Box','ogbox','growth',?,?,?)",
    [new Date(t).toISOString(), new Date(t).toISOString(), new Date(t).toISOString()],
  );
  f.w.tick(11_000); // the seed ran before registration; let the cached "unregistered" snapshot expire
  const order = (ctx = f.staff.cash1, outlet = f.o1, channel = 'take') =>
    f.p.orders.create(ctx, outlet.id, { channel, items: [{ itemId: f.items.burger.id, qty: 1 }] });
  const controls = (patch) => f.p.control.update('ogbox', patch, { actor: 'tester', reason: 'test' });
  return { ...f, call, login, order, controls, confirm: { password: PASSWORD } };
}

const code = async (promise) =>
  promise.then(
    () => 'ok',
    (e) => e.code ?? e.message,
  );

test('entitlements and quotas: features by plan, grace allowance, then a hard stop', async () => {
  const f = await setup();
  const ctx = f.owner;
  await f.p.control.admit(ctx, { method: 'GET', path: '/v1/outlets/x/menu', ip: '1.1.1.1', viaKey: false });
  assert.equal(
    await code(f.p.control.admit(ctx, { method: 'POST', path: '/v1/ai/query', ip: '1.1.1.1' })),
    'feature_not_in_plan',
  );
  await f.controls({ overrides: { features: { add: ['assistant'] } } });
  f.w.tick(11_000);
  await f.p.control.admit(ctx, { method: 'POST', path: '/v1/ai/query', ip: '1.1.1.1' });

  await f.controls({ overrides: { limits: { ordersPerMonth: 10 }, graceBps: 1000 } });
  const day = new Date(f.w.now()).toISOString().slice(0, 10);
  const put = (n) =>
    f.p.db.run(
      `INSERT INTO metrics_daily (tenant_id, outlet_id, business_date, orders, updated_at) VALUES ('ogbox', ?, ?, ?, 'x')
       ON CONFLICT (tenant_id, outlet_id, business_date) DO UPDATE SET orders = excluded.orders`,
      [f.o1.id, day, n],
    );
  await put(10);
  f.w.tick(61_000);
  assert.equal(await code(f.order()), 'ok', 'between the limit and the grace allowance orders still go through');
  assert.ok(await f.p.db.first("SELECT 1 AS x FROM alerts WHERE kind = 'quota_orders'"), 'soft limit raises an alert');
  await put(11);
  f.w.tick(61_000);
  assert.equal(await code(f.order()), 'quota_exceeded');

  await f.controls({ overrides: { limits: { outlets: 2, staff: 3 } } });
  f.w.tick(11_000);
  assert.equal(
    await code(
      f.p.org.createOutlet(f.owner, {
        brandId: f.brand.id,
        name: 'Third',
        code: 'OG3',
        tax: { legalName: 'x', address: 'a', stateCode: '33', inclusive: true },
      }),
    ),
    'quota_exceeded',
  );
});

test('lifecycle: read-only mode, scoped suspension, network rules and kill switches', async () => {
  const f = await setup();
  await f.p.tenants.setState('ogbox', 'restricted', 'Overdue', 'tester');
  f.w.tick(11_000);
  assert.equal(await code(f.order()), 'read_only');
  assert.equal(
    await code(f.p.control.admit(f.owner, { method: 'POST', path: '/v1/outlets/x/orders', ip: 'x' })),
    'read_only',
  );
  assert.equal(await code(f.p.control.admit(f.owner, { method: 'GET', path: '/v1/outlets/x/orders', ip: 'x' })), 'ok');
  assert.equal(await code(f.p.tenants.setState('ogbox', 'erased', 'x', 't')), 'validation_failed');
  await f.p.tenants.setState('ogbox', 'active', 'Paid', 'tester');

  await f.controls({ disabledOutlets: [f.o1.id] });
  f.w.tick(11_000);
  assert.equal(await code(f.order()), 'outlet_suspended');
  assert.equal(
    await code(
      f.p.control.admit(f.owner, { method: 'POST', path: '/v1/outlets/x/orders', ip: 'x', outletId: f.o1.id }),
    ),
    'outlet_suspended',
  );
  await f.controls({ disabledOutlets: [] });

  await f.controls({
    config: {
      flags: { new_menu: true },
      values: { banner: 'Hi' },
      kill: { channels: ['take'] },
      branches: { [f.o2.id]: { flags: { kds: true }, kill: {} } },
    },
  });
  f.w.tick(11_000);
  assert.equal(await code(f.order()), 'channel_disabled');
  const cfg = await f.p.control.remoteConfig('ogbox', f.o2.id);
  assert.deepEqual([cfg.flags.new_menu, cfg.flags.kds, cfg.killedChannels], [true, true, ['take']]);
  await f.controls({ config: {} });

  await f.controls({ security: { ipAllow: ['10.1.2.0/24', '203.0.113.9'] } });
  f.w.tick(11_000);
  assert.equal(await code(f.p.control.admit(f.owner, { method: 'GET', path: '/v1/me', ip: '8.8.8.8' })), 'forbidden');
  assert.equal(await code(f.p.control.admit(f.owner, { method: 'GET', path: '/v1/me', ip: '10.1.2.77' })), 'ok');
  assert.ok(ipAllowed('203.0.113.9', ['203.0.113.9']) && !ipAllowed('10.1.3.1', ['10.1.2.0/24']));

  await f.p.tenants.setState('ogbox', 'suspended', 'x', 'tester');
  f.w.tick(11_000);
  assert.equal(await code(f.p.control.gate('ogbox')), 'forbidden');
  assert.equal(await code(f.p.tenants.setState('ogbox', 'restricted', 'x', 't')), 'ok');
});

test('guardrails run in observe mode first, then enforce; every change is versioned and reversible', async () => {
  const f = await setup();
  const o = await f.order();
  await f.controls({ policies: { maxDiscountBps: { mode: 'observe', value: 500 } } });
  f.w.tick(11_000);
  assert.equal(
    (await f.p.orders.applyDiscount(f.owner, o.id, { kind: 'pct', value: 2000, reason: 'test' })).applied,
    true,
  );
  const seen = await f.p.db.first(
    "SELECT COUNT(*) n FROM policy_events WHERE rule = 'maxDiscountBps' AND mode = 'observe'",
  );
  assert.equal(seen.n, 1);
  assert.ok(await f.p.db.first("SELECT 1 AS x FROM alerts WHERE kind = 'policy_maxDiscountBps'"));
  const v2 = await f.controls({
    policies: { maxDiscountBps: { mode: 'enforce', value: 500 }, channels: { mode: 'enforce', value: ['dine'] } },
  });
  f.w.tick(11_000);
  const o2 = await f.p.orders
    .create(f.staff.cash1, f.o1.id, {
      channel: 'dine',
      tableSessionId: undefined,
      items: [{ itemId: f.items.fries.id, qty: 1 }],
    })
    .catch((e) => e);
  assert.notEqual(o2.code, 'policy_violation', 'dine is allowed');
  assert.equal(await code(f.order()), 'policy_violation', 'take-away is not');
  assert.equal(
    await code(f.p.orders.applyDiscount(f.owner, o.id, { kind: 'pct', value: 3000, reason: 'again' })),
    'policy_violation',
  );
  assert.equal(v2.doc.version, 2);
  await f.p.control.rollback('ogbox', 1, { actor: 'tester', reason: 'undo' });
  f.w.tick(11_000);
  const view = await f.p.control.view('ogbox');
  assert.equal(view.doc.version, 3);
  assert.equal(view.doc.policies.channels, undefined);
  assert.equal(view.history.length, 3);
  assert.equal(
    await code(f.controls({ policies: { channels: { mode: 'sometimes', value: [] } } })),
    'validation_failed',
  );
  assert.equal(await code(f.controls({ config: { flags: { 'Bad Name': true } } })), 'validation_failed');
});

test('central menu publishing: canary, promote, rollback and the price band', async () => {
  const f = await setup();
  const id = f.items.burger.id;
  const price = async (outlet) => (await f.p.catalog.resolve(f.owner, outlet.id, id)).price;
  const pub = await f.p.menuPub.publish(
    'ogbox',
    { changes: [{ itemId: id, price: 21_900 }], canary: [f.o1.id] },
    'tester',
  );
  assert.equal(pub.status, 'canary');
  assert.deepEqual([await price(f.o1), await price(f.o2)], [21_900, 19_900]);
  await f.p.menuPub.promote('ogbox', pub.id, 'tester');
  assert.deepEqual([await price(f.o1), await price(f.o2)], [21_900, 21_900]);
  await f.p.menuPub.rollback('ogbox', pub.id, 'tester');
  assert.deepEqual([await price(f.o1), await price(f.o2)], [19_900, 19_900]);
  assert.equal(await code(f.p.menuPub.rollback('ogbox', pub.id, 'tester')), 'validation_failed');

  await f.controls({ policies: { priceBandBps: { mode: 'enforce', value: 1000 } } });
  f.w.tick(11_000);
  assert.equal(
    await code(f.p.menuPub.publish('ogbox', { changes: [{ itemId: id, price: 29_900 }] }, 'tester')),
    'policy_violation',
  );
  const added = await f.p.menuPub.publish(
    'ogbox',
    {
      changes: [{ price: 5000, item: { name: 'Chai', rateBps: 500, hsn: '996331', station: 'bar' } }],
      canary: [f.o1.id],
    },
    'tester',
  );
  const overview = await f.p.menuPub.overview('ogbox');
  assert.ok(overview.items.some((i) => i.name === 'Chai'));
  await f.p.menuPub.rollback('ogbox', added.id, 'tester');
  assert.ok(!(await f.p.menuPub.overview('ogbox')).items.some((i) => i.name === 'Chai'));
});

test('console roles, maker-checker approvals and support access', async () => {
  const f = await setup();
  const root = await f.login();
  const mk = (user) => f.call('POST', '/users', { user, confirm: f.confirm }, root);
  assert.equal((await mk({ username: 'analyst1', role: 'analyst', password: 'Analyst-Passw0rd!' })).status, 200);
  const created = await mk({ username: 'owner2', role: 'owner', password: 'Owner-Two-Passw0rd!' });
  assert.equal(created.status, 200);
  assert.ok(created.json.totpSecret, 'owners always get a TOTP secret');
  assert.equal((await mk({ username: 'short', role: 'analyst', password: 'x' })).status, 400);
  const analyst = await f.login('analyst1', 'Analyst-Passw0rd!');
  assert.equal((await f.call('GET', '/brands', null, analyst)).status, 200);
  assert.equal(
    (
      await f.call(
        'POST',
        '/brands/ogbox/state',
        { state: 'suspended', confirm: { password: 'Analyst-Passw0rd!' } },
        analyst,
      )
    ).status,
    403,
  );
  assert.equal((await f.call('GET', '/audit', null, analyst)).status, 403);
  assert.equal((await f.call('GET', '/users', null, analyst)).status, 403);

  assert.equal((await f.call('POST', '/settings/maker-checker', { on: true, confirm: f.confirm }, root)).status, 200);
  const req = await f.call(
    'POST',
    '/brands/ogbox/state',
    { state: 'suspended', reason: 'Fraud review', confirm: f.confirm },
    root,
  );
  assert.equal(req.json.pending, true, JSON.stringify(req.json));
  assert.equal((await f.p.db.first("SELECT status FROM tenants WHERE id = 'ogbox'")).status, 'active');
  const own = await f.call(
    'POST',
    `/approvals/${req.json.approvalId}/decide`,
    { approve: true, confirm: f.confirm },
    root,
  );
  assert.equal(own.status, 403, 'the requester cannot approve their own request');
  const o2code = async () => (f.w.tick(30_000), totp(created.json.totpSecret, f.w.now())); // each TOTP step is single-use
  const second = (
    await f.call('POST', '/auth/login', {
      username: 'owner2',
      password: 'Owner-Two-Passw0rd!',
      code: await o2code(),
    })
  ).json.token;
  const ok = await f.call(
    'POST',
    `/approvals/${req.json.approvalId}/decide`,
    { approve: true, confirm: { password: 'Owner-Two-Passw0rd!', code: await o2code() } },
    second,
  );
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal((await f.p.db.first("SELECT status FROM tenants WHERE id = 'ogbox'")).status, 'suspended');
  assert.equal(
    (
      await f.call(
        'POST',
        `/approvals/${req.json.approvalId}/decide`,
        { approve: true, confirm: { password: 'Owner-Two-Passw0rd!', code: await o2code() } },
        second,
      )
    ).status,
    400,
    'decided once',
  );

  // deactivating a user revokes their sessions at once
  const users = (await f.call('GET', '/users', null, root)).json.users;
  const a = users.find((u) => u.username === 'analyst1');
  await f.call('POST', `/users/${a.id}`, { user: { active: false }, confirm: f.confirm }, root);
  assert.equal((await f.call('GET', '/brands', null, analyst)).status, 401);

  // support access: reason required, time-boxed, visible to the tenant
  await f.p.tenants.setState('ogbox', 'active', 'x', 't');
  const view = await f.call('GET', '/brands/ogbox/support/view', null, root);
  assert.deepEqual(view.json, { active: false }, 'no grant yet');
  assert.equal(
    (await f.call('POST', '/brands/ogbox/support', { reason: 'short', confirm: f.confirm }, root)).status,
    400,
  );
  assert.equal(
    (
      await f.call(
        'POST',
        '/brands/ogbox/support',
        { reason: 'Investigating missing menu item', minutes: 120, confirm: f.confirm },
        root,
      )
    ).status,
    200,
  );
  const seen = await f.call('GET', '/brands/ogbox/support/view', null, root);
  assert.equal(seen.status, 200);
  assert.ok(seen.json.outlets.length === 2 && seen.json.staff.length >= 8);
  assert.ok(!JSON.stringify(seen.json).includes('@example.com'), 'no staff emails or customer data in the view');
  f.w.tick(31 * 60_000);
  assert.deepEqual(
    (await f.call('GET', '/brands/ogbox/support/view', null, await f.login())).json,
    { active: false },
    'grant expired',
  );
  const log = await f.p.support.tenantLog('ogbox');
  assert.ok(['support.access.start', 'support.view'].every((a) => log.some((l) => l.action === a)));
});

test('billing: monthly invoices with overage, dunning to past_due and restricted, payment restores access', async () => {
  const f = await setup();
  await f.controls({ overrides: { limits: { ordersPerMonth: 100 } } });
  await f.p.db.run(
    `INSERT INTO metrics_daily (tenant_id, outlet_id, business_date, orders, updated_at) VALUES ('ogbox', ?, '2026-01-10', 150, 'x')`,
    [f.o1.id],
  );
  const g1 = await f.p.pbilling.generate('2026-01');
  const g2 = await f.p.pbilling.generate('2026-01');
  assert.deepEqual([g1.created, g2.created], [1, 0]);
  const [inv] = await f.p.pbilling.list({});
  assert.equal(inv.lines.length, 2);
  assert.equal(inv.lines[1].qty, 50);
  assert.equal(inv.total, inv.subtotal + Math.round((inv.subtotal * 1800) / 10_000));
  f.w.tick(16 * 86_400_000);
  await f.p.pbilling.dunning();
  assert.equal((await f.p.db.first("SELECT status FROM tenants WHERE id = 'ogbox'")).status, 'past_due');
  f.w.tick(15 * 86_400_000);
  await f.p.pbilling.dunning();
  assert.equal((await f.p.db.first("SELECT status FROM tenants WHERE id = 'ogbox'")).status, 'restricted');
  f.w.tick(11_000);
  assert.equal(await code(f.order()), 'read_only');
  await f.p.pbilling.markPaid(inv.id, 'UTR123', 'tester');
  assert.equal((await f.p.db.first("SELECT status FROM tenants WHERE id = 'ogbox'")).status, 'active');
  assert.equal(await code(f.p.pbilling.markPaid(inv.id, 'again', 'tester')), 'validation_failed');
  assert.equal((await f.p.pbilling.receivables()).open, 0);
  assert.equal(await code(f.p.pbilling.generate('2026-13')), 'validation_failed');
});

test('announcements, maintenance windows and playbooks (dry-run first)', async () => {
  const f = await setup();
  const t = f.w.now();
  const iso = (ms) => new Date(t + ms).toISOString();
  const ann = await f.p.announcements.create(
    { tenantId: '*', kind: 'banner', severity: 'info', title: 'New reports', body: '', endsAt: iso(86_400_000) },
    'tester',
  );
  assert.equal((await f.p.announcements.forTenant('ogbox')).length, 1);
  assert.equal(
    await code(
      f.p.announcements.create(
        {
          tenantId: 'ogbox',
          kind: 'banner',
          severity: 'info',
          title: 'x y z',
          body: '',
          endsAt: iso(-1000),
          blocksWrites: true,
        },
        't',
      ),
    ),
    'validation_failed',
  );
  await f.p.announcements.cancel(ann.id, 'tester');
  assert.equal((await f.p.announcements.forTenant('ogbox')).length, 0);

  await f.p.announcements.create(
    {
      tenantId: 'ogbox',
      kind: 'maintenance',
      severity: 'warning',
      title: 'Database upgrade',
      body: '',
      endsAt: iso(3_600_000),
      blocksWrites: true,
    },
    'tester',
  );
  f.w.tick(11_000);
  assert.equal(await code(f.order()), 'maintenance');
  f.w.tick(2 * 3_600_000);
  assert.equal(await code(f.order()), 'ok', 'window over');

  const day = new Date(f.w.now()).toISOString().slice(0, 10);
  await f.p.db.run(
    "INSERT INTO alerts (id, tenant_id, outlet_id, kind, severity, day, message, created_at) VALUES ('ALT-T1','ogbox','','revenue_drop','critical',?, 'Sales fell 40%','x')",
    [day],
  );
  const pb = await f.p.playbooks.create(
    {
      name: 'Warn on critical alerts',
      trigger: { type: 'alert', severity: 'critical' },
      action: { type: 'announce', title: 'We noticed a sales drop' },
    },
    'tester',
  );
  assert.equal(pb.dryRun, true);
  assert.equal(await f.p.playbooks.run(), 1);
  assert.equal((await f.p.announcements.forTenant('ogbox')).length, 0, 'dry run does not act');
  assert.equal(await f.p.playbooks.run(), 0, 'at most once per day');
  await f.p.playbooks.update(pb.id, { dryRun: false }, 'tester');
  f.w.tick(86_400_000);
  await f.p.db.run('UPDATE alerts SET day = ?', [new Date(f.w.now()).toISOString().slice(0, 10)]);
  assert.equal(await f.p.playbooks.run(), 1);
  assert.equal((await f.p.announcements.forTenant('ogbox')).length, 1);
  assert.equal((await f.p.playbooks.runs()).length, 2);
});

test('HTTP router enforces the control plane and serves tenant config, announcements and the support log', async () => {
  const f = await setup();
  const api = createApi(f.p, { userPerMinute: 1000 });
  const idToken = (email) => btoa(JSON.stringify({ uid: email, email }));
  const sess = await f.p.auth.login('ogbox', idToken('mgr1@example.com'), { deviceId: 'd1' });
  const pending = await f.p.auth.authenticate(sess.token, { allowPending: true });
  const { secret } = await f.p.auth.enrolMfa(pending);
  await f.p.auth.activateMfa(pending, sess.token.split('.')[1], await totp(secret, f.w.now()));
  const call = (method, path, body) =>
    api(
      new Request(`https://api.test${path}`, {
        method,
        headers: { authorization: `Bearer ${sess.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  await f.controls({ config: { flags: { beta: true }, kill: {} } });
  f.w.tick(11_000);
  const cfg = await (await call('GET', '/v1/config')).json();
  assert.equal(cfg.flags.beta, true);
  assert.equal((await call('GET', '/v1/announcements')).status, 200);
  assert.equal((await call('GET', '/v1/support-access')).status, 403, 'managers cannot read the support log');
  assert.equal((await call('GET', `/v1/outlets/${f.o1.id}/menu`)).status, 200);

  await f.p.tenants.setState('ogbox', 'restricted', 'Overdue', 'tester');
  f.w.tick(11_000);
  assert.equal((await call('GET', `/v1/outlets/${f.o1.id}/menu`)).status, 200, 'reads still work');
  const w = await call('POST', `/v1/outlets/${f.o1.id}/shifts`, {});
  assert.equal(w.status, 403);
  assert.equal((await w.json()).error.code, 'read_only');

  await f.p.tenants.setState('ogbox', 'active', 'Paid', 'tester');
  await f.controls({ security: { ipAllow: ['198.51.100.7'] } });
  f.w.tick(11_000);
  assert.equal((await call('GET', '/v1/me')).status, 403, 'caller IP is not on the allow-list');
});

test('trial expiry restricts the tenant; archive, export and erasure respect the retention window', async () => {
  const f = await setup();
  await f.p.db.run("UPDATE tenants SET status = 'trial', trial_ends_at = ? WHERE id = 'ogbox'", [
    new Date(f.w.now() + 86_400_000).toISOString(),
  ]);
  assert.equal(await f.p.control.sweep(), 0);
  f.w.tick(2 * 86_400_000);
  assert.equal(await f.p.control.sweep(), 1);
  assert.equal((await f.p.db.first("SELECT status FROM tenants WHERE id = 'ogbox'")).status, 'restricted');

  await f.p.tenants.setState('ogbox', 'archived', 'Closed', 'tester');
  const data = await f.p.tenants.exportData('ogbox');
  assert.equal(data.outlets.length, 2);
  assert.ok(data.menu.length >= 4 && !JSON.stringify(data.staff).includes('@'));
  assert.equal(await code(f.p.tenants.erase('ogbox', 'wrong')), 'validation_failed');
  assert.equal(await code(f.p.tenants.erase('ogbox', 'ogbox')), 'validation_failed', 'inside retention window');
  f.w.tick(31 * 86_400_000);
  const out = await f.p.tenants.erase('ogbox', 'ogbox');
  assert.equal(out.erased, true);
  assert.equal((await f.p.db.first("SELECT COUNT(*) n FROM entities WHERE tenant_id = 'ogbox'")).n, 0);
  assert.equal((await f.p.db.first("SELECT status FROM tenants WHERE id = 'ogbox'")).status, 'erased');
  assert.ok((await f.p.console.verifyAudit()) === null, 'audit chain is intact after erasure');
  assert.equal(await code(f.p.tenants.setState('ogbox', 'active', 'x', 't')), 'validation_failed');
});
