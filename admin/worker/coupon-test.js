'use strict';
/* Coupon rules and the Worker's coupon/order handlers against an in-memory Firestore. Run: node worker/coupon-test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const nodeCrypto = require('crypto');
const { pathToFileURL } = require('url');
const { basePrices } = require('./gen-prices.js');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lhcoupon-'));
  fs.writeFileSync(path.join(dir, 'coupons.mjs'), fs.readFileSync(path.join(__dirname, 'coupons.js'), 'utf8').replace("'./baseprices.js'", "'./baseprices.mjs'"));
  fs.copyFileSync(path.join(__dirname, 'baseprices.js'), path.join(dir, 'baseprices.mjs'));
  const C = await import(pathToFileURL(path.join(dir, 'coupons.mjs')).href);
  const { BASE_PRICES } = await import(pathToFileURL(path.join(dir, 'baseprices.mjs')).href);

  // the generated price table must match the storefront menu (run node worker/gen-prices.js after menu edits)
  assert.deepStrictEqual(BASE_PRICES, basePrices(), 'worker/baseprices.js is stale: run node worker/gen-prices.js');
  const ids = Object.keys(BASE_PRICES);
  const A = 'abc', B = 'black-tea';
  assert.ok(BASE_PRICES[A] > 0 && BASE_PRICES[B] > 0);

  /* ---------- evaluate ---------- */
  const NOW = Date.UTC(2026, 11, 9);
  const qty = (o) => new Map(Object.entries(o));
  const x = (o = {}) => ({ now: NOW, ch: 'on', svc: 'take', sub: 300, fee: 0, qty: qty({ [A]: 1 }), price: (id) => BASE_PRICES[id], phone: '9876543210', uses: 0, hasOrder: false, ...o });
  const pct = { on: true, t: 'pct', v: 10, cap: 20, ch: 'both' };
  assert.deepStrictEqual(C.evaluate(pct, x()), { ok: true, disc: 20 }, 'percent is capped');
  assert.strictEqual(C.evaluate({ ...pct, cap: 0 }, x()).disc, 30, 'no cap');
  assert.strictEqual(C.evaluate({ on: true, t: 'flat', v: 500, ch: 'both' }, x({ sub: 100 })).disc, 99, 'flat never takes the bill below Rs 1');
  assert.strictEqual(C.evaluate({ ...pct, on: false }, x()).ok, false);
  assert.strictEqual(C.evaluate({ ...pct, from: NOW + 1 }, x()).ok, false, 'not valid yet');
  assert.strictEqual(C.evaluate({ ...pct, to: NOW - 1 }, x()).ok, false, 'expired');
  assert.strictEqual(C.evaluate({ ...pct, min: 301 }, x()).ok, false, 'minimum order');
  assert.strictEqual(C.evaluate({ ...pct, ch: 'ctr' }, x()).ok, false, 'counter-only coupon online');
  assert.strictEqual(C.evaluate({ ...pct, ch: 'on' }, x({ ch: 'ctr' })).ok, false, 'online-only coupon at the counter');
  assert.strictEqual(C.evaluate({ ...pct, svc: ['deliver'] }, x()).ok, false, 'service filter');
  assert.strictEqual(C.evaluate({ ...pct, lim: 5, used: 5 }, x()).ok, false, 'fully used');
  assert.strictEqual(C.evaluate({ ...pct, pp: 1 }, x({ uses: 1 })).ok, false, 'per-customer limit');
  assert.strictEqual(C.evaluate({ ...pct, pp: 1 }, x({ phone: '' })).ok, false, 'per-customer limit needs a phone');
  assert.strictEqual(C.evaluate({ ...pct, first: true }, x({ hasOrder: true })).ok, false, 'first order only');
  assert.strictEqual(C.evaluate({ ...pct, first: true }, x()).ok, true);
  const ship = { on: true, t: 'ship', ch: 'both' };
  assert.strictEqual(C.evaluate(ship, x({ svc: 'deliver', fee: 45 })).disc, 45, 'free delivery waives the fee');
  assert.strictEqual(C.evaluate(ship, x({ svc: 'take', fee: 0 })).ok, false, 'free delivery needs delivery');
  const bx = { on: true, t: 'bxgy', buy: `${A}:2`, get: `${B}:1`, ch: 'both' };
  assert.strictEqual(C.evaluate(bx, x({ qty: qty({ [A]: 2, [B]: 1 }) })).disc, BASE_PRICES[B], 'buy 2 get 1 free');
  assert.strictEqual(C.evaluate(bx, x({ qty: qty({ [A]: 1, [B]: 1 }) })).ok, false, 'buy quantity not met');
  assert.strictEqual(C.evaluate({ ...bx, buy: `${A}:1`, get: `${A}:1` }, x({ qty: qty({ [A]: 1 }) })).ok, false, 'same item needs buy + get');
  assert.strictEqual(C.evaluate({ ...bx, buy: `${A}:1`, get: `${A}:1` }, x({ qty: qty({ [A]: 2 }) })).disc, BASE_PRICES[A], 'buy 1 get 1 of the same item');

  /* ---------- menu pricing ---------- */
  const price = C.menuPricer({ px: { [A]: ['0:100', '5000:150'] }, hid: [B], del: [] }, ['abc-oos']);
  assert.strictEqual(price(A, 4000), 100);
  assert.strictEqual(price(A, 9000), 150, 'price history is read at the order time');
  assert.strictEqual(price(B, 1), 0, 'hidden items cannot be ordered');
  assert.strictEqual(price('no-such-item', 1), 0);
  assert.strictEqual(C.menuPricer({}, [A])(A, 1), 0, 'sold out items cannot be ordered');
  assert.strictEqual(C.menuPricer(null)(B, 1), BASE_PRICES[B], 'built-in price without an override');
  assert.strictEqual(C.deliveryFee(3), 0);
  assert.strictEqual(C.deliveryFee(8), 45);
  assert.strictEqual(C.deliveryFee(12), 115);

  /* ---------- an in-memory Firestore that understands the writes the handlers send ---------- */
  const store = new Map();
  let ver = 1;
  const put = (p, data) => store.set(p, { data, ver: ++ver });
  const memFs = {
    async get(p) { const d = store.get(p); return d ? { data: JSON.parse(JSON.stringify(d.data)), updateTime: String(d.ver) } : null; },
    async hasOrder(phones) { return [...store].some(([k, v]) => k.startsWith('orders/') && phones.includes(v.data.p)); },
    async commit(writes) {
      const at = (w) => w.update.name.split('/documents/')[1];
      for (const w of writes) {
        const cur = store.get(at(w));
        const pre = w.currentDocument || {};
        if (pre.exists === false && cur) return false;
        if (pre.updateTime && (!cur || String(cur.ver) !== pre.updateTime)) return false;
      }
      for (const w of writes) {
        const p = at(w);
        const cur = store.get(p) ? store.get(p).data : {};
        const fields = Object.fromEntries(Object.entries(w.update.fields || {}).map(([k, v]) => [k, C.fromFs(v)]));
        const keep = w.updateMask ? Object.fromEntries(Object.entries(fields).filter(([k]) => w.updateMask.fieldPaths.includes(k))) : fields;
        const next = w.updateMask ? { ...cur, ...keep } : { ...keep };
        for (const t of w.updateTransforms || []) {
          if (t.setToServerValue) next[t.fieldPath] = 1000;
          if (t.increment) next[t.fieldPath] = (next[t.fieldPath] || 0) + Number(t.increment.integerValue);
        }
        store.set(p, { data: next, ver: ++ver });
      }
      return true;
    }
  };
  const logs = [];
  const deps = { fs: memFs, now: NOW, log: (e, d) => logs.push([e, d]) };
  const cust = { claims: { sub: 'cust-1' }, admin: false };
  const adm = { claims: { sub: 'admin-1' }, admin: true };
  const env = {};
  const coupon = (code, o) => put(`coupons/${code}`, { on: true, t: 'pct', v: 10, cap: 50, min: 100, ch: 'both', used: 0, ...o });
  const order = (id, o = {}) => ({ id, n: 'Anita', p: '9876543210', it: [[A, 2]], svc: 'take', pay: 'upi', total: 1, ...o });
  const run = (p, b, who = cust) => C.handleCoupon(p, b, who, env, deps);

  put('config/menu', { px: {}, hid: [], del: [] });
  put('config/store', { open: true, oos: [], del: true });

  // a customer's order is priced by the Worker; the client's total is ignored
  coupon('SAVE10', { pp: 1 });
  let [s, r] = await run('/order', order('OG-AAAAAA', { cp: 'save10' }));
  assert.strictEqual(s, 200, JSON.stringify(r));
  const sub = BASE_PRICES[A] * 2, disc = Math.min(50, Math.floor(sub / 10));
  assert.deepStrictEqual([r.sub, r.disc, r.total], [sub, disc, sub - disc]);
  let o = store.get('orders/OG-AAAAAA').data;
  assert.deepStrictEqual([o.cp, o.disc, o.total, o.uid, o.at], ['SAVE10', disc, sub - disc, 'cust-1', 1000]);
  assert.strictEqual(store.get('coupons/SAVE10').data.used, 1);
  assert.strictEqual(store.get('redemptions/OG-AAAAAA').data.disc, disc);
  assert.strictEqual([...store.keys()].filter((k) => k.startsWith('couponUse/')).length, 1);
  assert.ok(logs.some(([e]) => e === 'coupon_redeemed'));

  // one use per phone number, and the same order id cannot be placed twice
  [s, r] = await run('/order', order('OG-BBBBBB', { cp: 'SAVE10', p: '+919876543210' }));
  assert.strictEqual(s, 409); assert.match(r.reason, /already used/);
  assert.strictEqual(store.get('coupons/SAVE10').data.used, 1);
  [s, r] = await run('/order', order('OG-AAAAAA', { p: '9000000001', cp: 'SAVE10' }));
  assert.deepStrictEqual([s, r.existing, r.disc, r.total], [200, true, disc, sub - disc], 'the same customer retrying gets the order already placed');
  assert.strictEqual(store.get('coupons/SAVE10').data.used, 1, 'a retry never uses the coupon twice');
  [s] = await C.handleCoupon('/order', order('OG-AAAAAA', { p: '9000000001' }), { claims: { sub: 'cust-9' }, admin: false }, env, deps);
  assert.strictEqual(s, 409, 'another customer cannot take over an existing order id');

  // bad input and closed shop
  assert.strictEqual((await run('/order', order('bad-id')))[0], 400);
  assert.strictEqual((await run('/order', order('OG-CCCCCC', { it: [['no-such-item', 1]] })))[0], 400);
  assert.strictEqual((await run('/order', order('OG-CCCCCC', { n: '<b>', p: '12' })))[0], 400);
  assert.strictEqual((await run('/order', order('OG-CCCCCC', { cp: 'NOPE99' })))[0], 409);
  assert.strictEqual((await run('/order', order('OG-CCCCCC', { cp: 'a b' })))[0], 409);
  put('config/store', { open: false });
  assert.strictEqual((await run('/order', order('OG-CCCCCC')))[0], 403, 'store closed');
  put('config/store', { open: true, oos: [A], del: false });
  assert.strictEqual((await run('/order', order('OG-CCCCCC')))[0], 400, 'sold out item');
  assert.strictEqual((await run('/order', order('OG-CCCCCC', { it: [[B, 1]], svc: 'deliver', addr: 'Some road 12', lat: 12.9, lng: 80.17 })))[0], 403, 'delivery off');
  put('config/store', { open: true, oos: [], del: true });

  // total usage limit holds under concurrent orders
  coupon('ONLY1', { lim: 1, min: 0 });
  const both = await Promise.all([run('/order', order('OG-DDDDDD', { cp: 'ONLY1', p: '9000000002' })), run('/order', order('OG-EEEEEE', { cp: 'ONLY1', p: '9000000003' }))]);
  assert.deepStrictEqual(both.map(([st]) => st).sort(), [200, 409]);
  assert.strictEqual(store.get('coupons/ONLY1').data.used, 1);

  // free delivery waives the computed fee, which the Worker (not the client) works out from the location
  coupon('FREESHIP', { t: 'ship', min: 0 });
  const far = { svc: 'deliver', addr: 'Some road 12, Chennai', lat: 12.9704, lng: 80.2, otp: '1234', it: [[A, 1]] };
  [s, r] = await run('/order', order('OG-FFFFFF', { ...far, cp: 'FREESHIP', p: '9000000004', fee: 0 }));
  assert.strictEqual(s, 200, JSON.stringify(r));
  assert.ok(r.fee > 0 && r.disc === r.fee && r.total === BASE_PRICES[A]);
  o = store.get('orders/OG-FFFFFF').data;
  assert.deepStrictEqual([o.fee, o.otp, o.addr], [r.fee, '1234', 'Some road 12, Chennai']);
  assert.strictEqual((await run('/order', order('OG-GGGGGG', { ...far, lat: 20, lng: 80 })))[0], 400, 'outside the delivery area');

  // first-order coupons look at earlier orders by phone number
  coupon('WELCOME', { first: true, min: 0 });
  [s, r] = await run('/order', order('OG-HHHHHH', { cp: 'WELCOME', p: '9876543210' }));
  assert.strictEqual(s, 409); assert.match(r.reason, /first order/);
  assert.strictEqual((await run('/order', order('OG-HHHHHH', { cp: 'WELCOME', p: '9111111111' })))[0], 200);

  // check shows the discount without writing anything
  const used = store.get('coupons/SAVE10').data.used;
  coupon('CHK10', { min: 0 });
  [s, r] = await run('/coupon/check', { cp: 'chk10', it: [[A, 2]], svc: 'take', p: '9222222222' });
  assert.deepStrictEqual([s, r.ok, r.disc], [200, true, disc]);
  assert.strictEqual(store.get('coupons/CHK10').data.used, 0);
  assert.strictEqual(store.get('coupons/SAVE10').data.used, used);
  assert.strictEqual((await run('/coupon/check', { cp: 'ZZZZZZ', it: [[A, 1]] }))[1].ok, false);
  coupon('CTRONLY', { ch: 'ctr', min: 0 });
  assert.strictEqual((await run('/coupon/check', { cp: 'CTRONLY', it: [[A, 1]], ch: 'ctr' }))[1].ok, false, 'a customer cannot ask for the counter channel');
  assert.strictEqual((await run('/coupon/check', { cp: 'CTRONLY', it: [[A, 2]], ch: 'ctr' }, adm))[1].ok, true);

  // counter: claim reserves the coupon, release (admin, order never written) gives it back, and only once
  [s, r] = await run('/coupon/claim', { cp: 'CTRONLY', id: 'OG-IIIIII', it: [[A, 2]], svc: 'dine', p: '9333333333' }, adm);
  assert.strictEqual(s, 200, JSON.stringify(r));
  assert.strictEqual(store.get('coupons/CTRONLY').data.used, 1);
  assert.strictEqual((await run('/coupon/claim', { cp: 'CTRONLY', id: 'OG-IIIIII', it: [[A, 2]], svc: 'dine' }, adm))[0], 409, 'one coupon per bill');
  assert.strictEqual((await run('/coupon/claim', { cp: 'SAVE10', id: 'OG-JJJJJJ', it: [[A, 2]], svc: 'dine' }, cust))[0], 401, 'claim is admin only');
  assert.strictEqual((await C.releaseCoupon({ id: 'OG-IIIIII' }, cust, env, deps))[0], 403, 'a customer cannot release a bill that is not theirs');
  assert.deepStrictEqual((await C.releaseCoupon({ id: 'OG-IIIIII' }, adm, env, deps))[1], { ok: true, released: true });
  assert.strictEqual(store.get('coupons/CTRONLY').data.used, 0);
  assert.deepStrictEqual((await C.releaseCoupon({ id: 'OG-IIIIII' }, adm, env, deps))[1], { ok: true, released: false }, 'releasing twice gives back once');

  // an online order's coupon returns only after it is rejected, and only for its customer (or an admin)
  assert.strictEqual((await C.releaseCoupon({ id: 'OG-AAAAAA' }, cust, env, deps))[0], 403, 'not rejected yet');
  put('status/OG-AAAAAA', { s: 'rejected', r: 'Cancelled by customer' });
  assert.strictEqual((await C.releaseCoupon({ id: 'OG-AAAAAA' }, { claims: { sub: 'cust-2' }, admin: false }, env, deps))[0], 403, 'someone else');
  assert.strictEqual((await C.releaseCoupon({ id: 'OG-AAAAAA' }, cust, env, deps))[1].released, true);
  assert.strictEqual(store.get('coupons/SAVE10').data.used, 0);
  [s] = await run('/order', order('OG-KKKKKK', { cp: 'SAVE10' }));
  assert.strictEqual(s, 200, 'the phone can use the coupon again after the cancelled order');

  // not configured
  assert.strictEqual((await C.handleCoupon('/order', {}, cust, {}))[0], 501);

  /* ---------- service account auth and the REST layer ---------- */
  const { privateKey } = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sa = { client_email: 'relay@ogbox-d0c4d.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), init });
    if (String(url).startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 'tok-1', expires_in: 3600 });
    if (String(url).endsWith(':commit')) return Response.json({ error: { status: 'ABORTED' } }, { status: 409 });
    if (String(url).endsWith(':runQuery')) return Response.json([{ document: { name: 'x' } }]);
    return new Response('{}', { status: 404 });
  };
  try {
    const real = C.makeFs({ FB_SA_JSON: JSON.stringify(sa) });
    assert.strictEqual(await real.get('config/store'), null);
    assert.strictEqual(seen[1].init.headers.Authorization, 'Bearer tok-1');
    const jwt = /assertion=([^&]+)/.exec(seen[0].init.body)[1].split('.');
    assert.ok(nodeCrypto.verify('sha256', Buffer.from(`${jwt[0]}.${jwt[1]}`), privateKey, Buffer.from(jwt[2], 'base64url')), 'the assertion is signed with the service account key');
    assert.strictEqual(JSON.parse(Buffer.from(jwt[1], 'base64url')).scope, 'https://www.googleapis.com/auth/datastore');
    assert.strictEqual(await real.commit([{}]), false, 'a precondition failure asks for a retry');
    assert.strictEqual(await real.hasOrder(['9876543210']), true);
    assert.strictEqual(seen.filter((c) => c.url.startsWith('https://oauth2.')).length, 1, 'the access token is cached');
  } finally { globalThis.fetch = realFetch; }

  console.log(`coupon tests passed (${ids.length} menu prices checked)`);
})().catch((e) => { console.error(e); process.exit(1); });
