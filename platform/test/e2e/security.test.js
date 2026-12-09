import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { makeCtx, requireMfa } from '../../src/iam/rbac.js';
import { base32Encode, newTotpSecret, totp, verifyTotp } from '../../src/iam/mfa.js';
import { verifyFirebaseIdToken } from '../../src/iam/auth.js';
import { RateLimiter } from '../../src/kernel/ratelimit.js';
import { Payments } from '../../src/pay/payments.js';
import { createApi } from '../../src/api/router.js';
import { hashPassword } from '../../src/console/auth.js';
import { clientIp } from '../../src/kernel/security.js';
import { hmacHex } from '../../src/kernel/util.js';

const idToken = (email) => btoa(JSON.stringify({ uid: email, email }));
const b64u = (o) =>
  btoa(typeof o === 'string' ? o : JSON.stringify(o))
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

test('TOTP matches the RFC 6238 SHA-1 vectors and tolerates one step of drift', async () => {
  const secret = base32Encode(new TextEncoder().encode('12345678901234567890'));
  assert.equal(await totp(secret, 59_000), '287082');
  assert.equal(await totp(secret, 1_111_111_109_000), '081804');
  assert.equal(await totp(secret, 1_234_567_890_000), '005924');
  assert.equal(await verifyTotp(secret, '287082', 59_000 + 25_000), true, 'next step still accepted');
  assert.equal(await verifyTotp(secret, '287082', 59_000 + 120_000), false);
  assert.equal(await verifyTotp(secret, 'abcdef', 59_000), false);
});

test('Firebase ID tokens: signature, issuer, audience, expiry and verified email are all enforced', async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
  const now = Date.now();
  const mint = async (over = {}, kid = 'k1') => {
    const h = b64u({ alg: 'RS256', kid, typ: 'JWT' });
    const p = b64u({
      iss: 'https://securetoken.google.com/ogbox-test',
      aud: 'ogbox-test',
      sub: 'u1',
      email: 'A@Example.com',
      email_verified: true,
      iat: Math.floor(now / 1000) - 10,
      exp: Math.floor(now / 1000) + 3000,
      firebase: { sign_in_provider: 'password' },
      ...over,
    });
    const sig = new Uint8Array(
      await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${h}.${p}`)),
    );
    return `${h}.${p}.${btoa(String.fromCharCode(...sig))
      .replace(/=+$/, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')}`;
  };
  const o = { projectId: 'ogbox-test', jwks: async () => ({ keys: [jwk] }), now };
  assert.deepEqual(await verifyFirebaseIdToken(await mint(), o), {
    uid: 'u1',
    email: 'a@example.com',
    provider: 'password',
  });
  await assert.rejects(verifyFirebaseIdToken(await mint({ exp: Math.floor(now / 1000) - 5 }), o), /expired/);
  await assert.rejects(verifyFirebaseIdToken(await mint({ aud: 'other' }), o), /audience/);
  await assert.rejects(verifyFirebaseIdToken(await mint({ email_verified: false }), o), /not verified/);
  await assert.rejects(verifyFirebaseIdToken(await mint({}, 'unknown'), o), /signing key/);
  const t = await mint();
  const [h, p, s] = t.split('.');
  await assert.rejects(
    verifyFirebaseIdToken(
      `${h}.${b64u({ ...JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/'))), email: 'evil@example.com' })}.${s}`,
      o,
    ),
    /signature/,
  );
  await assert.rejects(verifyFirebaseIdToken('not.a.jwt', o), /Malformed|Unsupported/);
  await assert.rejects(verifyFirebaseIdToken(`${b64u({ alg: 'none', kid: 'k1' })}.${p}.`, o), /Unsupported|Malformed/);
});

test('login: sessions, MFA enrolment and enforcement, brute-force lock-out, revocation', async () => {
  const f = await seed();
  const { p, w, staff } = f;
  const login = (email, extra = {}) =>
    p.auth.login(f.tenantId, idToken(email), {
      deviceId: 'phone-1',
      userAgent: 'Mozilla/5.0',
      ip: '10.0.0.1',
      ...extra,
    });
  await assert.rejects(login('stranger@example.com'), /No active staff account/);
  const first = await login('mgr1@example.com');
  assert.deepEqual(
    [first.mfa, first.mfaPending],
    [false, true],
    'managers must enrol; until then sensitive actions stay blocked',
  );
  const ctx = await p.auth.authenticate(first.token, { allowPending: true });
  assert.deepEqual([ctx.actor.id, ctx.actor.role, ctx.actor.outlets], ['mgr1', 'manager', [f.o1.id]]);
  assert.equal(ctx.actor.mfa, false);
  await assert.rejects(p.auth.authenticate(first.token), /MFA enrolment/);
  await assert.rejects(p.auth.authenticate(`${first.token}x`), /Session expired|Unauthor|Authentication/);

  // enrol TOTP, then login requires a valid code
  const { secret } = await p.mfa.enrol(staff.mgr1, 'mgr1');
  await assert.rejects(p.mfa.activate(staff.mgr1, 'mgr1', '000000'), /Invalid code/);
  await p.mfa.activate(staff.mgr1, 'mgr1', await totp(secret, w.now()));
  w.tick(30_000); // the activation code's time step is spent
  await assert.rejects(login('mgr1@example.com'), /MFA code required/);
  const good = await login('mgr1@example.com', { mfaCode: await totp(secret, w.now()) });
  assert.equal((await p.auth.authenticate(good.token)).actor.mfa, true);

  // five wrong codes lock the account even when the next one is correct
  for (let i = 0; i < 5; i++)
    await assert.rejects(login('mgr1@example.com', { mfaCode: '111111' }), /Invalid MFA code|Too many/);
  await assert.rejects(login('mgr1@example.com', { mfaCode: await totp(secret, w.now()) }), /Too many failed attempts/);
  w.tick(16 * 60_000);
  assert.equal((await login('mgr1@example.com', { mfaCode: await totp(secret, w.now()) })).mfa, true);

  // sessions and devices
  const list = await p.auth.listSessions(staff.mgr1, 'mgr1');
  assert.ok(list.length >= 3);
  await p.auth.revoke(staff.mgr1, list[0].id);
  assert.equal((await p.auth.revokeAll(staff.mgr1, 'mgr1')) >= 1, true);
  await assert.rejects(p.auth.authenticate(good.token), /revoked/);
  await assert.rejects(p.auth.listSessions(staff.cash1, 'mgr1'), /Missing permission/);
  await p.auth.blockDevice(f.owner, 'mgr1', good.deviceId);
  assert.equal((await p.auth.listDevices(staff.mgr1)).find((d) => d.deviceId === good.deviceId).status, 'blocked');
  await assert.rejects(
    login('mgr1@example.com', { deviceId: good.deviceId, deviceSig: good.deviceSig }),
    /device is blocked/,
  );
  // sessions expire after 12 hours
  const s2 = await login('cash1@example.com');
  w.tick(13 * 3_600_000);
  await assert.rejects(p.auth.authenticate(s2.token), /expired/);
});

test('API keys: scoped to permissions and outlets, shown once, revocable, cannot escalate', async () => {
  const f = await seed();
  const { p, staff, owner, o1, o2 } = f;
  await assert.rejects(p.apiKeys.create(staff.mgr1, { name: 'x', scopes: ['orders.read'] }), /Missing permission/);
  await assert.rejects(p.apiKeys.create(owner, { name: 'x', scopes: ['*'] }), /Unknown or forbidden/);
  await assert.rejects(p.apiKeys.create(owner, { name: 'x', scopes: ['made.up'] }), /Unknown or forbidden/);
  const { key, id } = await p.apiKeys.create(owner, {
    name: 'POS integration',
    scopes: ['orders.read', 'menu.read'],
    outlets: [o1.id],
  });
  assert.ok(
    !JSON.stringify(await p.db.all("SELECT data FROM entities WHERE kind = 'api_key'")).includes(key.split('.')[3]),
    'secret is never stored',
  );
  const { ctx } = await p.apiKeys.authenticate(key);
  assert.deepEqual([...ctx.actor.perms], ['orders.read', 'menu.read']);
  const order = await p.orders.create(staff.cap1, o1.id, {
    channel: 'take',
    items: [{ itemId: f.items.fries.id, qty: 1 }],
  });
  assert.equal((await p.orders.list(ctx, o1.id)).items.length, 1);
  assert.throws(() => p.orders.list(ctx, o2.id), /Outlet not in scope/);
  await assert.rejects(
    p.orders.create(ctx, o1.id, { channel: 'take', items: [{ itemId: f.items.fries.id, qty: 1 }] }),
    /Missing permission/,
  );
  await assert.rejects(p.apiKeys.authenticate(key.replace(/.$/, 'x')), /Invalid API key/);
  await assert.rejects(
    p.apiKeys.authenticate(key.replace('.T1.', '.T2.')),
    /Invalid API key/,
    'a key cannot be replayed against another tenant',
  );
  await assert.rejects(p.apiKeys.authenticate('garbage'), /Invalid API key/);
  await p.apiKeys.revoke(owner, id);
  await assert.rejects(p.apiKeys.authenticate(key), /not active/);
  void order;
});

test('SECURITY: no tenant-crossing access through any service', async () => {
  const f = await seed('T1');
  const { p, w, o1, staff, items } = f;
  // second tenant in the same database
  const t2owner = w.ctx('T2', 'owner');
  const brand2 = await p.org.createBrand(t2owner, { name: 'Other Brand' });
  const outlet2 = await p.org.createOutlet(t2owner, {
    brandId: brand2.id,
    name: 'Other',
    code: 'OTH',
    tax: { legalName: 'Other Pvt', address: 'x street', stateCode: '27', inclusive: true },
  });
  const t2item = await p.catalog.saveItem(t2owner, {
    name: 'Secret dish',
    price: 10000,
    rateBps: 500,
    hsn: '996331',
    station: 'main',
  });
  const order1 = await p.orders.create(staff.cap1, o1.id, {
    channel: 'take',
    items: [{ itemId: items.fries.id, qty: 1 }],
  });

  assert.equal(await p.repo.get(t2owner, 'order', order1.id), null);
  assert.equal(await p.repo.get(t2owner, 'outlet', o1.id), null);
  assert.equal((await p.repo.list(t2owner, 'menu_item')).items.length, 1);
  assert.equal(
    (await p.repo.list(f.owner, 'menu_item')).items.some((i) => i.id === t2item.id),
    false,
  );
  await assert.rejects(p.orders.addItems(t2owner, order1.id, [{ itemId: t2item.id, qty: 1 }]), /not found/);
  await assert.rejects(p.orders.cancel(t2owner, order1.id, 'sabotage'), /not found/);
  await assert.rejects(
    p.payments.pay(t2owner, order1.id, { method: 'card', amount: 100 }, 'cross-tenant-1'),
    /not found/,
  );
  await assert.rejects(
    p.orders.create(t2owner, o1.id, { channel: 'take', items: [{ itemId: items.fries.id, qty: 1 }] }),
    /not found|Outlet/,
  );
  await assert.rejects(
    p.orders.create(f.owner, o1.id, { channel: 'take', items: [{ itemId: t2item.id, qty: 1 }] }),
    /not found/,
  );
  await assert.rejects(
    p.stock.record(t2owner, o1.id, { ingredientId: 'ING-X', type: 'opening', qty: 1, value: 1 }),
    /not found/,
  );
  assert.deepEqual(await p.repo.auditFor(t2owner, { kind: 'order', id: order1.id }), []);
  assert.deepEqual(await p.repo.ledgerBalance(t2owner, 'stock', 'anything'), { qty: 0, amount: 0 });
  assert.equal((await p.bus.deadLetters(t2owner)).length, 0);
  assert.equal(await p.repo.count(t2owner, 'order', {}), 0);
  void outlet2;
});

test("SECURITY: customers cannot touch other customers' orders; staff-only operations are refused", async () => {
  const f = await seed();
  const { p, staff, items, o1 } = f;
  const mkGuest = (id) =>
    makeCtx({
      tenantId: f.tenantId,
      now: f.w.now,
      actor: { id, role: 'customer', kind: 'customer', outlets: [o1.id], perms: new Set(['orders.create']) },
    });
  const a = await p.customers.upsert(staff.mkt1, { name: 'A', phone: '9000011111' });
  const b = await p.customers.upsert(staff.mkt1, { name: 'B', phone: '9000022222' });
  const order = await p.orders.create(mkGuest(a.id), o1.id, {
    channel: 'take',
    prepaid: true,
    customerId: a.id,
    items: [{ itemId: items.fries.id, qty: 1 }],
  });
  await assert.rejects(
    p.payments.initiateOnline(mkGuest(b.id), order.id, { provider: 'sandbox', returnUrl: 'https://x.example/ok' }),
    /Not your order/,
  );
  await p.payments.initiateOnline(mkGuest(a.id), order.id, { provider: 'sandbox', returnUrl: 'https://x.example/ok' });
  await assert.rejects(p.orders.cancel(mkGuest(a.id), order.id, 'trying'), /Missing permission/);
  await assert.rejects(
    p.orders.applyDiscount(mkGuest(a.id), order.id, { kind: 'pct', value: 5000, reason: 'free money' }),
    /Missing permission/,
  );
  await assert.rejects(
    p.stock.record(mkGuest(a.id), o1.id, { ingredientId: 'x', type: 'wastage', qty: -1, reason: 'x' }),
    /Missing permission/,
  );
  await assert.rejects(
    p.payments.requestRefund(mkGuest(a.id), 'PAY-X', { amount: 1, reason: 'abc' }),
    /not found|Missing permission/,
  );
  assert.equal(Payments.assertOwner(staff.cash1, order), undefined);
});

const bearer = (token) => (token ? { authorization: `Bearer ${token}` } : {});
const apiCaller =
  (api) =>
  async (method, path, body, token, headers = {}) => {
    const res = await api(
      new Request(`https://api.test${path}`, {
        method,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...bearer(token), ...headers },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: res.status, json: await res.json().catch(() => null) };
  };

test('SECURITY: MFA-pending sessions only reach the enrolment routes; enrolling unlocks the session', async () => {
  const f = await seed();
  const { p, w } = f;
  const call = apiCaller(createApi(p, { userPerMinute: 1000 }));
  const login = (email) => call('POST', '/v1/auth/session', { tenantId: 'T1', idToken: idToken(email), deviceId: 'x' });
  const first = (await login('mgr1@example.com')).json;
  assert.equal(first.mfaPending, true);
  assert.equal((await call('GET', '/v1/me', null, first.token)).status, 403);
  assert.equal((await call('GET', `/v1/outlets/${f.o1.id}/menu`, null, first.token)).status, 403);
  assert.equal((await call('POST', '/v1/auth/mfa/verify', { code: '123456' }, first.token)).status, 401);
  const enrol = (await call('POST', '/v1/auth/mfa/enrol', null, first.token)).json;
  assert.match(enrol.secret, /^[A-Z2-7]{32}$/);
  assert.equal((await call('POST', '/v1/auth/mfa/activate', { code: '000000' }, first.token)).status, 401);
  assert.equal((await call('GET', '/v1/me', null, first.token)).status, 403, 'a wrong code does not unlock');
  const ok = await call('POST', '/v1/auth/mfa/activate', { code: await totp(enrol.secret, w.now()) }, first.token);
  assert.equal(ok.status, 200);
  assert.equal((await call('GET', '/v1/me', null, first.token)).json.mfa, true);
  // non-MFA roles are unaffected; a stolen password cannot swap an active factor
  assert.equal((await login('cash1@example.com')).json.mfaPending, false);
  const nomfa = makeCtx({ tenantId: 'T1', actor: { id: 'mgr1', role: 'manager', outlets: '*', mfa: false } });
  await assert.rejects(p.mfa.enrol(nomfa, 'mgr1'), /already enrolled/);
  assert.throws(() => requireMfa(nomfa, undefined, 'refund.approve'), /MFA required/);
  assert.doesNotThrow(() => requireMfa(nomfa, undefined, 'menu.write'));
});

test('SECURITY: a TOTP code cannot be replayed (tenant staff and console operators)', async () => {
  const consoleSecret = newTotpSecret();
  const admin = { u: 'cornerstoneadmin', ...(await hashPassword('Test-Only-Passw0rd!')), totp: consoleSecret };
  const f = await seed('T1', { consoleAdmin: admin });
  const { p, w, staff } = f;
  const { secret } = await p.mfa.enrol(staff.mgr1, 'mgr1');
  const c1 = await totp(secret, w.now());
  await p.mfa.activate(staff.mgr1, 'mgr1', c1);
  assert.equal(await p.mfa.verify(staff.mgr1, 'mgr1', c1), false, 'the activation code is spent');
  w.tick(30_000);
  const c2 = await totp(secret, w.now());
  assert.equal(await p.mfa.verify(staff.mgr1, 'mgr1', c2), true);
  assert.equal(await p.mfa.verify(staff.mgr1, 'mgr1', c2), false, 'replay');
  assert.equal(await p.mfa.verify(staff.mgr1, 'mgr1', c1), false, 'older step inside the drift window');

  const login = async () =>
    p.console.login(
      { username: 'cornerstoneadmin', password: 'Test-Only-Passw0rd!', code: await totp(consoleSecret, w.now()) },
      '10.0.0.9',
    );
  const first = await login();
  assert.ok(first.token);
  await assert.rejects(login(), /Invalid credentials/);
  w.tick(30_000);
  assert.ok((await login()).token);
});

test('SECURITY: console owners must have MFA configured', async () => {
  const admin = { u: 'cornerstoneadmin', ...(await hashPassword('Test-Only-Passw0rd!')) };
  const f = await seed('T1', { consoleAdmin: admin, consoleOwnerMfa: true });
  await assert.rejects(
    f.p.console.login({ username: 'cornerstoneadmin', password: 'Test-Only-Passw0rd!' }, '10.0.0.9'),
    /MFA is mandatory/,
  );
});

test('SECURITY: blocked devices cannot sign in and device ids are bound to the user by the server', async () => {
  const f = await seed();
  const { p } = f;
  const login = (email, extra = {}) =>
    p.auth.login('T1', idToken(email), { userAgent: 'UA', ip: '10.0.0.2', ...extra });
  const s1 = await login('cash1@example.com', { deviceId: 'phone-1' });
  assert.notEqual(s1.deviceId, 'phone-1', 'a client-chosen id is not trusted without our signature');
  const s2 = await login('cash1@example.com', { deviceId: s1.deviceId, deviceSig: s1.deviceSig });
  assert.equal(s2.deviceId, s1.deviceId);
  const forged = await login('cash1@example.com', { deviceId: s1.deviceId, deviceSig: 'a'.repeat(64) });
  assert.notEqual(forged.deviceId, s1.deviceId);
  const other = await login('cash2@example.com', { deviceId: s1.deviceId, deviceSig: s1.deviceSig });
  assert.notEqual(other.deviceId, s1.deviceId, "another user cannot reuse cash1's device binding");
  await p.auth.blockDevice(f.owner, 'cash1', s1.deviceId);
  await assert.rejects(login('cash1@example.com', { deviceId: s1.deviceId, deviceSig: s1.deviceSig }), /blocked/);
  await assert.rejects(p.auth.authenticate(s2.token), /revoked/);
});

test('SECURITY: disabling maker-checker or creating an owner needs a different owner', async () => {
  const admin = { u: 'cornerstoneadmin', ...(await hashPassword('Test-Only-Passw0rd!')) };
  const f = await seed('T1', { consoleAdmin: admin });
  const { p } = f;
  const root = { actor: 'cornerstoneadmin' };
  const o2 = { actor: 'owner2' };
  const newUser = (username, role = 'owner') => ({ username, role, password: 'Another-Passw0rd!' });
  const exists = async (u) => !!(await p.db.first('SELECT 1 AS x FROM console_users WHERE username = ?', [u]));

  // the sole owner can bootstrap a second one
  const created = await p.users.create(newUser('owner2'), root);
  assert.ok(created.totpSecret, 'owners always get TOTP');
  await p.approvals2.setMakerChecker(true, root);
  assert.equal(await p.approvals2.setting(), true);

  // turning it off is parked, not applied
  const off = await p.approvals2.setMakerChecker(false, root);
  assert.equal(off.pending, true);
  assert.equal(await p.approvals2.setting(), true);
  // creating another owner is parked too, and the approval list never exposes hashes or TOTP secrets
  const mk3 = await p.users.create(newUser('owner3'), root);
  assert.equal(mk3.pending, true);
  assert.equal(await exists('owner3'), false);
  const listed = JSON.stringify(await p.approvals2.list());
  assert.doesNotMatch(listed, /"(hash|salt|totp)"/);
  await assert.rejects(p.approvals2.decide(mk3.approvalId, true, root), /different owner/);
  await p.approvals2.decide(mk3.approvalId, true, o2);
  assert.equal(await exists('owner3'), true);
  await p.approvals2.decide(off.approvalId, true, o2);
  assert.equal(await p.approvals2.setting(), false);

  // even with maker-checker off, owner grants stay checked; other roles are unaffected
  assert.equal((await p.users.create(newUser('owner4'), root)).pending, true);
  assert.equal((await p.users.create(newUser('analyst1', 'analyst'), root)).username, 'analyst1');
  const a = await p.db.first("SELECT id FROM console_users WHERE username = 'analyst1'");
  assert.equal((await p.users.update(a.id, { role: 'owner' }, root)).pending, true);
  assert.equal((await p.db.first('SELECT role FROM console_users WHERE id = ?', [a.id])).role, 'analyst');
});

test('SECURITY: addStaff grants stay inside the catalogue and the caller’s own permissions and outlets', async () => {
  const f = await seed();
  const { p, w, o1, o2 } = f;
  const caller = makeCtx({
    tenantId: 'T1',
    now: w.now,
    grants: ['staff.manage', 'print.use'],
    actor: { id: 'mgr1', role: 'manager', outlets: [o1.id] },
  });
  const add = (over) =>
    p.org.addStaff(caller, {
      userId: `n-${Math.random().toString(36).slice(2, 8)}`,
      name: 'N',
      email: `${Math.random().toString(36).slice(2, 8)}@example.com`,
      role: 'cashier',
      outlets: [o1.id],
      ...over,
    });
  await assert.rejects(add({ grants: ['*'] }), /Unknown or forbidden grant/);
  await assert.rejects(add({ grants: ['not.a.permission'] }), /Unknown or forbidden grant/);
  await assert.rejects(add({ grants: ['api.manage'] }), /cannot grant/);
  await assert.rejects(add({ grants: ['settlements.*'] }), /cannot grant/);
  await assert.rejects(add({ role: 'accountant' }), /cannot assign a role/);
  await assert.rejects(add({ outlets: [o2.id] }), /Outlet outside your scope/);
  await assert.rejects(add({ outlets: [], allOutlets: true }), /Outlet outside your scope/);
  const ok = await add({ grants: ['crm.read', 'menu.*'] });
  assert.deepEqual(ok.data.grants, ['crm.read', 'menu.*']);
  // owners keep full power, including the wildcard
  const star = await p.org.addStaff(f.owner, {
    userId: 'star',
    name: 'S',
    email: 'star@example.com',
    role: 'cashier',
    outlets: [o1.id],
    grants: ['*'],
  });
  assert.deepEqual(star.data.grants, ['*']);
});

test('SECURITY: order customerId must be a real customer in the tenant, attached with crm.write or as oneself', async () => {
  const f = await seed();
  const { p, staff, items, o1, w } = f;
  const mine = await p.customers.upsert(staff.mkt1, { name: 'Mine', phone: '9000033333' });
  const theirs = await p.customers.upsert(staff.mkt1, { name: 'Theirs', phone: '9000044444' });
  const t2owner = w.ctx('T2', 'owner');
  const foreign = await p.customers.upsert(t2owner, { name: 'Elsewhere', phone: '9000055555' });
  const body = (customerId) => ({ channel: 'take', customerId, items: [{ itemId: items.fries.id, qty: 1 }] });
  await assert.rejects(p.orders.create(staff.cash2, o1.id, body(mine.id)), /Missing permission crm.write/);
  await assert.rejects(p.orders.create(staff.cash1, o1.id, body('CUS-NOSUCHONE')), /not found/);
  await assert.rejects(p.orders.create(staff.cash1, o1.id, body(foreign.id)), /not found/);
  assert.equal((await p.orders.create(staff.cash1, o1.id, body(mine.id))).data.customerId, mine.id);
  const guest = (id) =>
    makeCtx({
      tenantId: 'T1',
      now: w.now,
      actor: {
        id,
        role: 'customer',
        kind: 'customer',
        outlets: [o1.id],
        perms: new Set(['orders.create', 'orders.update']),
      },
    });
  await assert.rejects(p.orders.create(guest(mine.id), o1.id, body(theirs.id)), /for yourself/);
  assert.equal((await p.orders.create(guest(mine.id), o1.id, { ...body(undefined) })).data.customerId, mine.id);
  assert.equal((await p.orders.create(guest('anon-guest'), o1.id, body(undefined))).data.customerId, null);
  // coupons and redemptions cannot be driven for somebody else's customer id
  const order = await p.orders.create(staff.cash1, o1.id, body(mine.id));
  await assert.rejects(p.loyalty.redeem(staff.cash1, order.id, theirs.id, 10), /another customer/);
  await assert.rejects(p.loyalty.redeem(guest(theirs.id), order.id, mine.id, 10), /Not your order/);
});

test('SECURITY: loyalty points and wallet balance cannot be double-spent', async () => {
  const f = await seed();
  const { p, staff, items, o1, owner } = f;
  const c = await p.customers.upsert(staff.mkt1, { name: 'Dbl', phone: '9811100000' });
  const credit = p.repo.tx(owner);
  credit.ledger('loyalty', { subject: c.id, qty: 100 });
  credit.ledger('wallet', { subject: c.id, amount: 5000 });
  await credit.commit();
  const mk = () =>
    p.orders.create(staff.cash1, o1.id, {
      channel: 'take',
      customerId: c.id,
      items: [{ itemId: items.burger.id, qty: 1 }],
    });
  const [a, b] = [await mk(), await mk()];
  const settled = await Promise.allSettled([
    p.loyalty.redeem(staff.cash1, a.id, c.id, 100),
    p.loyalty.redeem(staff.cash1, b.id, c.id, 100),
  ]);
  assert.equal(settled.filter((r) => r.status === 'fulfilled').length, 1, 'only one redemption succeeds');
  assert.equal((await p.repo.ledgerBalance(owner, 'loyalty', c.id)).qty, 0);
  const wallet = await Promise.allSettled([
    p.loyalty.redeemWallet(staff.cash1, a.id, c.id, 5000),
    p.loyalty.redeemWallet(staff.cash1, b.id, c.id, 5000),
  ]);
  assert.equal(wallet.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await p.repo.ledgerBalance(owner, 'wallet', c.id)).amount, 0);
  const discounts = async (o) => (await p.repo.require(owner, 'order', o.id)).data.discounts.length;
  assert.equal((await discounts(a)) + (await discounts(b)), 2, 'one loyalty + one wallet discount in total');

  // the guard itself: a debit beyond the balance rolls the whole transaction back, whatever the callers checked
  const tx = p.repo.tx(owner);
  tx.ledgerDebit('wallet', { subject: c.id, amount: -1 });
  tx.ledger('wallet', { subject: c.id, amount: 999, ref: 'must-not-land' });
  await assert.rejects(tx.commit(), /concurrently|conflict/i);
  assert.equal((await p.repo.ledgerBalance(owner, 'wallet', c.id)).amount, 0);
});

test('SECURITY: the discount approval threshold applies to the cumulative order discount', async () => {
  const f = await seed();
  const { p, staff, items, o1 } = f;
  const order = await p.orders.create(staff.cash1, o1.id, {
    channel: 'take',
    items: [{ itemId: items.burger.id, qty: 2 }],
  });
  const d = { kind: 'pct', value: 600, reason: 'regular guest' };
  assert.deepEqual(await p.orders.applyDiscount(staff.cash1, order.id, d), { applied: true });
  const second = await p.orders.applyDiscount(staff.cash1, order.id, d);
  assert.equal(second.applied, false, '6% + 6% is over the 10% limit');
  assert.ok(second.approvalId);
  assert.equal((await p.repo.require(f.owner, 'order', order.id)).data.discounts.length, 1);
  // flat amounts count too
  const o2 = await p.orders.create(staff.cash1, o1.id, {
    channel: 'take',
    items: [{ itemId: items.burger.id, qty: 1 }],
  });
  assert.equal(
    (await p.orders.applyDiscount(staff.cash1, o2.id, { kind: 'amount', value: 1000, reason: 'oops' })).applied,
    true,
  );
  assert.equal(
    (await p.orders.applyDiscount(staff.cash1, o2.id, { kind: 'amount', value: 1000, reason: 'oops' })).applied,
    false,
  );
});

test('SECURITY: the price-band guard covers saveItem and setOverride; only system contexts are exempt', async () => {
  const f = await seed();
  const { p, w, owner, items, o1 } = f;
  const at = new Date(w.now()).toISOString();
  await p.db.run(
    "INSERT INTO tenants (id, name, slug, plan, created_at, updated_at, state_since) VALUES ('T1','OG Box','t1','growth',?,?,?)",
    [at, at, at],
  );
  w.tick(11_000);
  await p.control.update(
    'T1',
    { policies: { priceBandBps: { mode: 'enforce', value: 1000 } } },
    { actor: 'tester', reason: 'test' },
  );
  w.tick(11_000);
  const burger = items.burger.data;
  const save = (price) => p.catalog.saveItem(owner, { ...burger, price }, items.burger.id);
  await assert.rejects(save(29_900), /price band/);
  await assert.rejects(p.catalog.setOverride(owner, o1.id, items.burger.id, { price: 29_900 }), /price band/);
  await assert.rejects(p.catalog.setPrice(owner, items.burger.id, 29_900), /price band/);
  const fakeAyini = makeCtx({ tenantId: 'T1', now: w.now, actor: { id: 'ayini-x', role: 'owner', outlets: '*' } });
  await assert.rejects(
    p.catalog.setPrice(fakeAyini, items.burger.id, 29_900),
    /price band/,
    'an id prefix is not trust',
  );
  assert.equal((await save(20_900)).data.price, 20_900);
  await p.catalog.setOverride(owner, o1.id, items.burger.id, { price: 21_000 });
  const system = makeCtx({
    tenantId: 'T1',
    now: w.now,
    actor: { id: 'ayini-x', role: 'owner', outlets: '*', kind: 'system' },
  });
  await p.catalog.setPrice(system, items.burger.id, 29_900);
});

test('SECURITY: structured security events and signed client-IP headers', async () => {
  const events = [];
  const f = await seed('T1', { onSecurity: (l) => events.push(l) });
  const secret = 'ip-secret-for-tests';
  const call = apiCaller(
    createApi(f.p, { onSecurity: (l) => events.push(l), trustedIpSecret: secret, anonPerMinute: 100 }),
  );
  const plain = apiCaller(createApi(f.p, { onSecurity: (l) => events.push(l), anonPerMinute: 100 }));
  const ip = '203.0.113.9';
  const signed = {
    'cf-connecting-ip': '198.51.100.1',
    'x-og-client-ip': ip,
    'x-og-client-ip-sig': await hmacHex(secret, ip),
  };
  const bad = (await call('GET', '/v1/me', null, 'tenant.sess.123.sig', signed)).status;
  assert.equal(bad, 401);
  const last = () => events.at(-1);
  assert.deepEqual([last().type, last().event, last().ip], ['security', 'auth.unauthorized', ip]);
  await call('GET', '/v1/me', null, 'x.y.1.z', { ...signed, 'x-og-client-ip-sig': await hmacHex('wrong', ip) });
  assert.equal(last().ip, '198.51.100.1', 'a bad signature falls back to cf-connecting-ip');
  await plain('GET', '/v1/me', null, 'x.y.1.z', signed);
  assert.equal(last().ip, '198.51.100.1', 'without TRUSTED_IP_SECRET the header is ignored');

  const stranger = idToken('stranger@example.com');
  const res = await call('POST', '/v1/auth/session', { tenantId: 'T1', idToken: stranger }, null, signed);
  assert.equal(res.status, 403);
  const failed = events.find((e) => e.event === 'login.failed');
  assert.deepEqual([failed.reason, failed.tenantId, failed.ip], ['no_active_staff', 'T1', ip]);
  const text = JSON.stringify(events);
  assert.doesNotMatch(text, new RegExp(stranger.slice(0, 20)), 'tokens never reach the log');

  assert.equal(await clientIp(new Request('https://x.test', { headers: signed })), '198.51.100.1');
  assert.equal(await clientIp(new Request('https://x.test', { headers: signed }), secret), ip);
  assert.equal(await clientIp(new Request('https://x.test')), 'unknown');
});

test('rate limiter: fixed windows, per-bucket isolation, purge', async () => {
  const f = await seed();
  const rl = new RateLimiter(f.w.db, f.w.now);
  for (let i = 0; i < 3; i++) await rl.hit('api:T1:k1', 3, 60);
  await assert.rejects(rl.hit('api:T1:k1', 3, 60), (e) => e.status === 429 && e.details.retryAfterSec >= 1);
  assert.equal(await rl.hit('api:T1:k2', 3, 60), 2, 'other buckets are unaffected');
  f.w.tick(61_000);
  assert.equal(await rl.hit('api:T1:k1', 3, 60), 2, 'new window');
  f.w.tick(10 * 60_000);
  assert.ok((await rl.purge(60)) >= 1);
});
