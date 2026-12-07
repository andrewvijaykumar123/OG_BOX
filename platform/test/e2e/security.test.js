import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { makeCtx } from '../../src/iam/rbac.js';
import { base32Encode, totp, verifyTotp } from '../../src/iam/mfa.js';
import { verifyFirebaseIdToken } from '../../src/iam/auth.js';
import { RateLimiter } from '../../src/kernel/ratelimit.js';
import { Payments } from '../../src/pay/payments.js';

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
  const ctx = await p.auth.authenticate(first.token);
  assert.deepEqual([ctx.actor.id, ctx.actor.role, ctx.actor.outlets], ['mgr1', 'manager', [f.o1.id]]);
  assert.equal(ctx.actor.mfa, false);
  await assert.rejects(p.auth.authenticate(`${first.token}x`), /Session expired|Unauthor|Authentication/);

  // enrol TOTP, then login requires a valid code
  const { secret } = await p.mfa.enrol(staff.mgr1, 'mgr1');
  await assert.rejects(p.mfa.activate(staff.mgr1, 'mgr1', '000000'), /Invalid code/);
  await p.mfa.activate(staff.mgr1, 'mgr1', await totp(secret, w.now()));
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
  await p.auth.blockDevice(f.owner, 'mgr1', 'phone-1');
  assert.equal((await p.auth.listDevices(staff.mgr1))[0].status, 'blocked');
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
