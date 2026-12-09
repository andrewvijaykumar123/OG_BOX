'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadCore } = require('./dom.js');

const LH = loadCore();

test('menu builds with unique ids and the PDF menu', () => {
  assert.equal(LH.MENU.length, 22, 'twenty-two sections');
  assert.equal(LH.MENU.flatMap((c) => c.items).length, 203, 'every product on the PDF menu');
  const ids = [...LH.ITEMS.keys()];
  assert.equal(new Set(ids).size, ids.length, 'every item id is unique');
  assert.equal(LH.ITEMS.get('black-coffee').price, 20);
  assert.equal(LH.ITEMS.get('og-karupatti-coffee-parcel-thermal-pack-4-servings').price, 160);
  assert.ok(LH.ITEMS.get('dragon-fire-chicken').retired, 'products from the previous menu are retired');
});

test('retired products stay readable but cannot be ordered or edited', () => {
  const old = LH.ITEMS.get('masala-tea');
  assert.ok(old.retired && old.gone && old.hide);
  assert.equal(old.price, 25);
  assert.ok(!LH.MENU.some((c) => c.items.some((i) => i.id === 'masala-tea')));
  assert.throws(() => LH.menuAfter({ op: 'price', id: 'masala-tea', price: 30 }), /price/);
  assert.throws(() => LH.menuAfter({ op: 'hide', id: 'masala-tea', hide: true }), /Unknown item/);
  assert.throws(() => LH.menuAfter({ op: 'edit', id: 'masala-tea', name: 'x' }), /Unknown item/);
  assert.throws(() => LH.menuAfter({ op: 'restore', id: 'masala-tea' }), /Unknown item/);
  const o = LH.validateOrder({ id: 'LH-ABCDEFGHIJ', ts: Date.now(), n: 'A', p: '9876543210', it: [['masala-tea', 2]], svc: 'dine' });
  assert.equal(o.total, 50, 'an old order still reads at its original price');
});

test('an older config/menu is reset to the built-in menu and keeps its price history', () => {
  const T = 1795269508873;
  LH.applyMenu({
    ts: T, px: { 'black-coffee': [`${T}:25`], 'lemon-tea': [`${T}:25`], 'chocolate-shake-2': [`${T}:169`] },
    cats: [{ id: 'desserts', name: 'Desserts' }], items: [{ id: 'chocolate-shake-2', name: 'x', cat: 'desserts', diet: 'v' }],
    hid: ['mango-lassi'], del: ['sweet-lassi'], cov: { sandwiches: { name: 'Gone' } }, ov: { 'mango-lassi': { name: 'Gone' } }, dcat: ['rolls'], ord: ['madurai-og']
  });
  assert.equal(LH.MENU.length, 22);
  assert.equal(LH.MENU.flatMap((c) => c.items).length, 203, 'layout edits are dropped');
  assert.equal(LH.ITEMS.get('mango-lassi').name, 'Mango Lassi');
  assert.equal(LH.getMenuDoc().v, 3);
  assert.equal(LH.ITEMS.get('black-coffee').price, 20, 'the PDF price applies from now on');
  assert.equal(LH.priceAt('black-coffee', T + 1), 25, 'an order placed before keeps its price');
  assert.equal(LH.priceAt('black-coffee', 1796700000000), 20);
  assert.equal(LH.priceAt('veg-sandwich', 1000), 59, 'built-in price history is seeded from the old menu');
  assert.equal(LH.ITEMS.get('veg-sandwich').price, 110);
  assert.equal(LH.ITEMS.get('chocolate-shake-2').price, 169, 'a retired product keeps its last price');
  assert.ok(LH.ITEMS.get('chocolate-shake-2').retired);
  assert.equal(LH.ITEMS.get('lemon-tea').price, 25, 'an unchanged price adds no history');
  assert.ok(!LH.ITEMS.has('desserts'));
  LH.applyMenu(null);
});

test('fmt formats Indian rupees', () => {
  assert.equal(LH.fmt(0), '₹0');
  assert.equal(LH.fmt(1234), '₹1,234');
  assert.equal(LH.fmt(1234567), '₹12,34,567');
});

test('deliveryFee matches the published bands', () => {
  assert.equal(LH.deliveryFee(0), 0);
  assert.equal(LH.deliveryFee(3), 0);
  assert.equal(LH.deliveryFee(5), 0);
  assert.equal(LH.deliveryFee(7), 30);   // Rs 15/km over 5 km
  assert.equal(LH.deliveryFee(10), 75);  // 5 km * Rs 15
  assert.equal(LH.deliveryFee(15), 175); // Rs 75 + 5 km * Rs 20
});

test('eventQuote adds rent, cleaning and optional decoration', () => {
  assert.deepEqual(LH.eventQuote(3, false), { hours: 3, rent: 3000, clean: 500, decor: 0, total: 3500 });
  assert.deepEqual(LH.eventQuote(2, true), { hours: 2, rent: 2000, clean: 500, decor: 500, total: 3000 });
  assert.equal(LH.eventQuote(2.9, false).hours, 2, 'hours are whole');
});

test('validateOrder accepts a good order and rejects bad input', () => {
  const id = 'LH-ABCDEFGHIJ';
  const ts = Date.now();
  const ok = LH.validateOrder({ id, ts, n: 'Anita', p: '9876543210', it: [['tea', 2]], pay: 'upi', svc: 'dine', tbl: '4' });
  assert.ok(ok);
  assert.equal(ok.total, 50, '2 x Rs 25');
  assert.equal(ok.svc, 'dine');
  assert.equal(ok.tbl, '4');

  assert.equal(LH.validateOrder({ id, ts, n: '', p: '9876543210', it: [['tea', 1]], svc: 'dine' }), null, 'name required');
  assert.equal(LH.validateOrder({ id, ts, n: 'A', p: '9876543210', it: [], svc: 'dine' }), null, 'cart required');
  assert.equal(LH.validateOrder({ id: 'nope', ts, n: 'A', p: '9876543210', it: [['tea', 1]], svc: 'dine' }), null, 'id shape required');
});

test('order ids (invoice numbers) are OG Box branded; legacy LH- ids still read', () => {
  const id = LH.newOrderId();
  assert.match(id, /^OG-[A-Z0-9]{10}$/, 'new orders get an OG- invoice number');
  const ts = Date.now();
  const base = { ts, n: 'A', p: '9876543210', it: [['tea', 1]], svc: 'take' };
  assert.equal(LH.validateOrder({ ...base, id }).id, id);
  assert.equal(LH.validateOrder({ ...base, id: 'LH-ABCDEFGHIJ' }).id, 'LH-ABCDEFGHIJ', "Laural's Haven ids still open");
  assert.equal(LH.validateOrder({ ...base, id: 'OGB-ABCDEFGHIJ' }), null, 'unknown prefixes are rejected');
  assert.equal(LH.validateOrder({ ...base, id: 'OG-ABC' }), null, 'too short');
});

test('validateFeedback needs a 1-5 service rating', () => {
  assert.ok(LH.validateFeedback({ id: 'LH-ABCDEFGHIJ', sr: 5, n: 'Anita', svc: 'dine', ir: [] }));
  assert.equal(LH.validateFeedback({ id: 'LH-ABCDEFGHIJ', sr: 0 }), null);
  assert.equal(LH.validateFeedback({ id: 'LH-ABCDEFGHIJ', sr: 6 }), null);
});

test('clock and event-date helpers', () => {
  assert.equal(LH.clock(0), '12:00 AM');
  assert.equal(LH.clock(480), '8:00 AM');
  assert.equal(LH.clock(720), '12:00 PM');
  assert.equal(LH.clock(1380), '11:00 PM');
  assert.equal(LH.validDateKey('2026-01-01'), true);
  assert.equal(LH.validDateKey('2026-13-01'), false);
  assert.equal(LH.validDateKey('2026-02-30'), false);
});

/* ---------- menu management ---------- */
const edit = (op) => { const next = LH.menuAfter(op); if (next) LH.applyMenu(next); return next; };
const fresh = () => LH.applyMenu(null);

test('built-in products can be fully edited and reset', () => {
  fresh();
  edit({ op: 'edit', id: 'black-tea', name: 'Kadak Chai', diet: 'v', icon: '🫖', desc: 'Strong, spiced, sweet', best: false, cat: 'sandwiches' });
  const it = LH.ITEMS.get('black-tea');
  assert.equal(it.name, 'Kadak Chai');
  assert.equal(it.icon, '🫖');
  assert.equal(it.desc, 'Strong, spiced, sweet');
  assert.equal(it.best, false);
  assert.equal(it.cat, 'sandwiches');
  assert.ok(LH.MENU.find((c) => c.id === 'sandwiches').items.includes(it));
  assert.equal(it.price, 20, 'price is untouched');
  edit({ op: 'edit', id: 'black-tea', name: 'Black Tea', icon: '', desc: '', best: false, cat: 'tea-and-coffee' });
  assert.deepEqual(LH.getMenuDoc().ov, {}, 'resetting to the built-in values leaves no override');
  fresh();
});

test('custom products take every edit in place', () => {
  fresh();
  edit({ op: 'add', name: 'Rasmalai Cup', cat: 'lassi', price: 120, desc: 'Cold and creamy', best: true });
  edit({ op: 'edit', id: 'rasmalai-cup', name: 'Rasmalai Jar', cat: 'smoothies', diet: 'e', best: false });
  const it = LH.ITEMS.get('rasmalai-jar') || LH.ITEMS.get('rasmalai-cup');
  assert.equal(it.name, 'Rasmalai Jar');
  assert.equal(it.cat, 'smoothies');
  assert.equal(it.best, false);
  assert.equal(it.desc, 'Cold and creamy');
  assert.equal(LH.getMenuDoc().items.length, 1);
  fresh();
});

test('sections can be renamed, reordered and deleted with their products moved', () => {
  fresh();
  edit({ op: 'editcat', id: 'sandwiches', name: 'Greens', icon: '🥗', tagline: 'Fresh' });
  assert.equal(LH.MENU.find((c) => c.id === 'sandwiches').name, 'Greens');
  const order = LH.MENU.map((c) => c.id).reverse();
  edit({ op: 'ordcat', ids: order });
  assert.deepEqual(LH.MENU.map((c) => c.id), order);
  assert.equal(LH.menuAfter({ op: 'ordcat', ids: order }), null, 'same order is not a change');
  const n = LH.MENU.find((c) => c.id === 'extras').items.length;
  const before = LH.MENU.find((c) => c.id === 'rolls').items.length;
  edit({ op: 'delcat', id: 'extras', moveTo: 'rolls' });
  assert.ok(!LH.MENU.some((c) => c.id === 'extras'));
  assert.equal(LH.MENU.find((c) => c.id === 'rolls').items.length, before + n);
  assert.equal(LH.GONE_CATS.length, 1);
  fresh();
});

test('deleting a section without moving hides its products until restored', () => {
  fresh();
  const ids = LH.MENU.find((c) => c.id === 'madurai-og').items.map((i) => i.id);
  edit({ op: 'delcat', id: 'madurai-og' });
  assert.ok(ids.every((id) => LH.ITEMS.get(id).gone && LH.ITEMS.get(id).hide), 'products are gone and not orderable with their section');
  assert.throws(() => LH.menuAfter({ op: 'restore', id: ids[0] }), /Unknown item/, 'a product is only restored through its section');
  edit({ op: 'restorecat', id: 'madurai-og' });
  assert.ok(ids.every((id) => !LH.ITEMS.get(id).gone));
  assert.equal(LH.MENU.find((c) => c.id === 'madurai-og').items.length, ids.length);
  fresh();
});

test('deleted products can be restored, and orders keep their prices', () => {
  fresh();
  const ts = Date.now() - 1000;
  edit({ op: 'remove', id: 'black-tea' });
  assert.ok(LH.ITEMS.get('black-tea').gone);
  assert.equal(LH.priceAt('black-tea', ts), 20);
  edit({ op: 'restore', id: 'black-tea' });
  assert.ok(!LH.ITEMS.get('black-tea').gone);
  edit({ op: 'price', id: 'black-tea', price: 40 });
  assert.equal(LH.priceAt('black-tea', ts), 20, 'an old order keeps the old price');
  fresh();
});

test('bad menu input is refused or cleaned', () => {
  fresh();
  assert.throws(() => LH.menuAfter({ op: 'edit', id: 'nope', name: 'X' }), /Unknown item/);
  assert.throws(() => LH.menuAfter({ op: 'edit', id: 'black-tea', name: '  ' }), /name/);
  assert.throws(() => LH.menuAfter({ op: 'edit', id: 'black-tea', cat: 'nope' }), /section/);
  assert.throws(() => LH.menuAfter({ op: 'delcat', id: 'sandwiches', moveTo: 'sandwiches' }), /another section/);
  assert.throws(() => LH.menuAfter({ op: 'ordcat', ids: ['sandwiches'] }), /order/);
  LH.applyMenu({ v: 3, ts: 1, px: {}, ov: { 'black-tea': { name: '<b>Chai</b>', cat: 'nope', diet: 'x', best: 'yes' }, ghost: { name: 'Boo' } }, cov: { sandwiches: { name: '' }, ghost: { name: 'x' } }, dcat: ['ghost', 'sandwiches'], ord: ['sandwiches', 'sandwiches', 'zzz'] });
  assert.equal(LH.ITEMS.get('black-tea').name, 'b Chai /b');
  assert.ok(!LH.ITEMS.get('black-tea').name.includes('<'));
  assert.equal(LH.ITEMS.get('black-tea').cat, 'tea-and-coffee');
  assert.ok(!('ghost' in LH.getMenuDoc().ov));
  assert.deepEqual(LH.getMenuDoc().dcat, ['sandwiches']);
  fresh();
});

test('parking tokens validate their shape', () => {
  const ok = LH.validateParking({ id: 'PK-ABCDEF1234', ts: Date.now(), n: 'Anita', p: '9876543210', veh: 'TN 09 AB 1234' });
  assert.ok(ok && ok.veh === 'TN 09 AB 1234');
  assert.equal(LH.validateParking({ id: 'PK-ABCDEF1234', n: 'Anita', p: '98' }), null, 'phone too short');
  assert.equal(LH.validateParking({ id: 'EV-ABCDEF1234', n: 'Anita', p: '9876543210' }), null, 'wrong prefix');
  assert.equal(LH.validateParking({ id: 'PK-ABCDEF1234', p: '9876543210' }), null, 'name required');
  assert.ok(!LH.validateParking({ id: 'PK-ABCDEF1234', n: '<b>X</b>', p: '9876543210' }).n.includes('<'), 'tags are stripped');
  assert.ok(LH.validParkingId('PK-ABCDEF1234') && !LH.validParkingId('PK-X'));
});

test('play-area tokens validate and the play time is measurable', () => {
  const k = LH.validateKids({ id: 'KD-ABCDEF1234', ts: Date.now(), n: 'Anita', p: '9876543210', g: 2, nt: 'Arjun' });
  assert.ok(k && k.g === 2 && k.nt === 'Arjun');
  assert.equal(LH.validateKids({ id: 'KD-ABCDEF1234', n: 'Anita', p: '9876543210', g: 0 }), null, 'at least one child');
  assert.equal(LH.validateKids({ id: 'KD-ABCDEF1234', n: 'Anita', p: '9876543210', g: LH.KIDS_MAX + 1 }), null, 'too many children');
  const ps = 1795600000000, pe = ps + 83 * 60000;
  assert.equal(LH.playMs({ ps, pe }, pe + 3600000), 83 * 60000, 'an ended session uses pe - ps');
  assert.equal(LH.playMs({}), 0, 'no start, no time');
  assert.ok(LH.playMs({ ps }, ps + 60000) === 60000, 'a running session measures up to now');
  assert.equal(LH.durStr(0), 'under a minute');
  assert.equal(LH.durStr(83 * 60000), '1 h 23 min');
  assert.equal(LH.durStr(5 * 60000), '5 min');
});

test('token statuses only move along the allowed paths', () => {
  assert.deepEqual(LH.KIDS_NEXT.pending, ['approved', 'declined', 'cancelled']);
  assert.deepEqual(LH.KIDS_NEXT.approved, ['playing', 'cancelled']);
  assert.deepEqual(LH.KIDS_NEXT.playing, ['done']);
  assert.deepEqual(LH.PARK_NEXT.active, ['out']);
  assert.deepEqual(LH.PARK_NEXT.out, ['active']);
  assert.ok(Object.hasOwn(LH.KIDS_STATUS, 'done') && Object.hasOwn(LH.PARK_STATUS, 'active'));
});
test('a coupon discount is read back from the order, never invented', () => {
  const base = { id: 'OG-ABCDEFGHIJ', ts: Date.now(), n: 'A', p: '9876543210', it: [['black-coffee', 5]], svc: 'take' };
  assert.equal(LH.validateOrder(base).total, 100);
  const c = LH.validateOrder({ ...base, cp: 'save10', disc: 10 });
  assert.deepEqual([c.cp, c.disc, c.total], ['SAVE10', 10, 90]);
  assert.equal(LH.validateOrder({ ...base, cp: 'save10', disc: 5000 }).total, 1, 'the bill never drops below Rs 1');
  assert.equal(LH.validateOrder({ ...base, cp: 'x y', disc: 10 }).total, 100, 'a malformed code is ignored');
  assert.equal(LH.validateOrder({ ...base, disc: 10 }).total, 100, 'a discount without a coupon code is ignored');
  const d = LH.validateOrder({ ...base, svc: 'deliver', addr: '12 Some Road, Chennai', lat: 12.9704, lng: 80.2, cp: 'FREESHIP', disc: 40 });
  assert.equal(d.total, 100 + d.fee - d.disc);
});

test('the invoice shows the coupon', () => {
  const Mail = require('../mailtpl.js');
  const base = { id: 'OG-ABCDEFGHIJ', ts: Date.now(), n: 'A', p: '9876543210', it: [['black-coffee', 5]], svc: 'take', cp: 'SAVE10', disc: 10 };
  const o = LH.validateOrder(base);
  const text = Mail.invoiceText(LH, o);
  assert.match(text, /Subtotal {2}₹100/);
  assert.match(text, /Coupon SAVE10 {2}-₹10/);
  assert.match(text, /TOTAL {2}₹90/);
  assert.match(Mail.invoiceHtml(LH, o), /Coupon SAVE10/);
});