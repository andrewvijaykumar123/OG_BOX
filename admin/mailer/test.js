'use strict';
/* Offline tests: no network, no Gmail, no Firestore. Run with `npm test`. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lib = require('./lib');

const LH = lib.loadCore();
const T0 = Date.parse('2026-10-28T10:00:00Z'); // 15:30 IST
const doc = (id, extra = {}) => ({ id, n: 'Anita <b>', p: '9876543210', em: 'anita@example.com', it: ['lemon-tea:2', 'veg-sandwich:1'], total: 160, pay: 'upi', svc: 'dine', tbl: '4', nt: '', ...extra });

function fake(orders, statuses = {}, mails = {}) {
  return {
    config: async () => ({ prep: 12 }),
    recentOrders: async () => orders,
    ordersBetween: async (a, b) => orders.filter((o) => o.ts >= a && o.ts < b),
    status: async (id) => statuses[id] || null,
    mail: async (id) => mails[id] || null,
    setMail: async (id, p) => { mails[id] = { ...(mails[id] || {}), ...p }; }
  };
}
const outbox = [];
const send = async (m) => { outbox.push(m); };

(async () => {
  // validation: email accepted, bad email dropped
  assert.strictEqual(LH.validateOrder({ id: 'LH-ABC234', n: 'A', p: '9876543210', em: 'A@B.CO', it: [['lemon-tea', 1]] }).em, 'a@b.co');
  assert.strictEqual(LH.validateOrder({ id: 'LH-ABC234', n: 'A', p: '9876543210', em: 'nope', it: [['lemon-tea', 1]] }).em, '');

  // event bookings: Rs 1000/hour + Rs 500 cleaning + optional Rs 500 decoration
  assert.strictEqual(LH.eventQuote(3, true).total, 4000);
  assert.strictEqual(LH.eventQuote(3, false).total, 3500);
  assert.strictEqual(LH.eventQuote(1, false).total, 1500);
  const tomorrow = LH.dateKey(new Date(Date.now() + 86400000));
  const ev = (x = {}) => LH.validateEvent({ id: 'EV-ABC234', n: 'Meera <b>', p: '98765 01234', ty: 'bday', g: 20, d: tomorrow, st: 1080, h: 3, dec: true, nt: 'Cake <i>', total: 1, ...x });
  assert.strictEqual(ev().total, 4000, 'the total is recomputed, never trusted');
  assert.ok(!/[<>]/.test(ev().n + ev().nt), 'markup is stripped');
  assert.strictEqual(ev({ st: 1260, h: 4 }), null, 'must end by midnight');
  assert.strictEqual(ev({ st: 1090 }), null, 'start is on a half hour');
  assert.strictEqual(ev({ st: 420 }), null, 'not before opening');
  assert.strictEqual(ev({ h: 13 }), null); assert.strictEqual(ev({ h: 0 }), null);
  assert.strictEqual(ev({ g: 101 }), null); assert.strictEqual(ev({ p: '123' }), null);
  assert.strictEqual(ev({ ty: 'nope' }), null); assert.strictEqual(ev({ d: '2026-13-40' }), null);
  assert.strictEqual(ev({ id: 'LH-ABC234' }), null);
  assert.ok(LH.inEventWindow(tomorrow) && !LH.inEventWindow('2001-01-01'));
  assert.ok(LH.slotsClash(1140, 2, [[1080, 1260]]) && !LH.slotsClash(1260, 2, [[1080, 1260]]) && !LH.slotsClash(960, 2, [[1080, 1260]]));
  assert.strictEqual(LH.eventRange(1080, 3), '6:00 PM - 9:00 PM');
  const mv = LH.validMove({ d: tomorrow, st: 1140, h: 2, od: tomorrow, os: 1080, oh: 3 });
  assert.ok(mv && mv.os === 1080 && LH.moveEvent(ev(), mv).total === 3000, 'a moved booking is requoted');
  assert.strictEqual(LH.validMove({ d: tomorrow, st: 1260, h: 4 }), null, 'a move must still end by midnight');

  // menu changes: an order keeps the price it was placed at; hidden and added items work
  const T1 = Date.parse('2026-10-20T10:00:00Z'); const T2 = Date.parse('2026-10-25T10:00:00Z');
  const base = LH.ITEMS.get('lemon-tea').price;
  LH.applyMenu({ v: 3, ts: T2, px: { 'lemon-tea': [`0:${base}`, `${T2}:99`], 'rasmalai-cup': [`${T2}:120`] }, hid: ['veg-sandwich'], cats: [{ id: 'desserts', name: 'Desserts', icon: '🍰', hue: 300, tagline: 'Sweet' }], items: [{ id: 'rasmalai-cup', name: 'Rasmalai Cup', cat: 'desserts', diet: 'v', icon: '' }] });
  assert.strictEqual(LH.priceAt('lemon-tea', T1), base, 'before the change');
  assert.strictEqual(LH.priceAt('lemon-tea', T2 + 1), 99, 'after the change');
  assert.strictEqual(LH.validateOrder({ id: 'LH-ABC234', n: 'A', p: '9876543210', ts: T1, it: [['lemon-tea', 2]] }).total, base * 2);
  assert.strictEqual(LH.validateOrder({ id: 'LH-ABC234', n: 'A', p: '9876543210', ts: T2 + 5, it: [['lemon-tea', 2], ['rasmalai-cup', 1]] }).total, 198 + 120);
  assert.ok(LH.ITEMS.get('veg-sandwich').hide && !LH.MENU.some((c) => c.items.some((i) => i.id === 'veg-sandwich')) && LH.HIDDEN.length === 1, 'hidden items stay readable but are off the menu');
  assert.strictEqual(LH.MENU.find((c) => c.id === 'desserts').items[0].price, 120);
  LH.applyMenu({ v: 3, px: { 'lemon-tea': ['0:0', 'x:y', '5:-3'], 'ghost': ['0:50'] }, items: [{ id: 'lemon-tea', name: 'dup', cat: 'desserts' }, { id: 'no-cat', name: 'x', cat: 'nope' }], hid: ['ghost'] });
  assert.strictEqual(LH.ITEMS.get('lemon-tea').price, base, 'invalid price history is ignored');
  assert.ok(!LH.ITEMS.has('ghost') && !LH.ITEMS.has('no-cat'), 'unknown or invalid entries are ignored');
  LH.applyMenu({ v: 3, ts: 1, px: { 'evil-item': ['1:50'] }, cats: [{ id: 'evil', name: 'Evil', icon: '<img src=x onerror=1>"\'`=&🍰', hue: 10, tagline: 'x' }], items: [{ id: 'evil-item', name: 'E', cat: 'evil', diet: 'v', icon: '"onmouseover="x' }] });
  assert.ok(!/[<>"'`=&]/.test(LH.MENU.find((c) => c.id === 'evil').icon + LH.ITEMS.get('evil-item').icon), 'menu icons cannot carry markup or attribute breakers');
  LH.applyMenu({ v: 3, ts: 3, del: ['veg-sandwich', 'nope'], hid: ['veg-sandwich'] });
  assert.ok(LH.ITEMS.get('veg-sandwich').gone && !LH.MENU.some((c) => c.items.some((i) => i.id === 'veg-sandwich')) && LH.HIDDEN.length === 0, 'deleted items stay readable for old orders but are on neither list');
  assert.strictEqual(LH.validateOrder({ id: 'LH-ABC234', n: 'A', p: '9876543210', ts: T1, it: [['veg-sandwich', 1]] }).it.length, 1, 'an old order with a deleted item still validates');
  LH.applyMenu(null);
  assert.strictEqual(LH.HIDDEN.length, 0);

  // pending: nothing; accepted: confirmation; cooking/ready: nothing; completed: invoice
  const orders = [{ id: 'LH-AAAAAA', data: doc('LH-AAAAAA'), ts: T0 - 600000 }];
  const statuses = {}; const mails = {};
  const run = () => lib.sweep({ store: fake(orders, statuses, mails), send, LH, now: T0, log: () => {} });
  await run(); assert.strictEqual(outbox.length, 0, 'pending sends no email');
  statuses['LH-AAAAAA'] = { s: 'accepted' };
  await run(); assert.strictEqual(outbox.length, 1); assert.match(outbox[0].subject, /confirmed/);
  assert.ok(!outbox[0].html.includes('<b>Anita') && !outbox[0].html.includes('Anita <b>'), 'markup in names is neutralised');
  await run(); assert.strictEqual(outbox.length, 1, 'no duplicate confirmation');
  for (const s of ['cooking', 'ready']) { statuses['LH-AAAAAA'] = { s }; await run(); }
  assert.strictEqual(outbox.length, 1, 'nothing between confirmation and completion');
  statuses['LH-AAAAAA'] = { s: 'completed' };
  await run(); assert.strictEqual(outbox.length, 2); assert.match(outbox[1].subject, /complete/);
  await run(); assert.strictEqual(outbox.length, 2, 'two emails per order at most');
  // an email another device is already sending (claimed) is left alone
  outbox.length = 0;
  const claimedStore = { ...fake([{ id: 'LH-GGGGGG', data: doc('LH-GGGGGG'), ts: T0 }], { 'LH-GGGGGG': { s: 'accepted' } }, {}), claimed: async () => true };
  const cs = await lib.sweep({ store: claimedStore, send, LH, now: T0, log: () => {} });
  assert.strictEqual(outbox.length, 0); assert.strictEqual(cs.skipped, 1);

  // the shared planner (also used by the admin console) never repeats an email
  const po = lib.toOrder(LH, 'LH-HHHHHH', doc('LH-HHHHHH'), T0);
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'pending' }, {}).map((j) => j[0]), []);
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'accepted' }, {}).map((j) => j[0]), ['c']);
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'out' }, { c: 1 }).map((j) => j[0]), []);
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'completed' }, {}).map((j) => j[0]), ['r']);
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'completed' }, { c: 1 }).map((j) => j[0]), ['r']);
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'completed' }, { c: 1, r: 1 }).map((j) => j[0]), []);
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'completed' }, { c: 1, r: -1 }).map((j) => j[0]), ['r'], 'an earlier skip marker is retried');
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'rejected', r: 'x' }, {}).map((j) => j[0]), ['x']);
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'rejected', r: 'x' }, { c: 1, x: 1 }).map((j) => j[0]), []);
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'rejected', r: LH.CANCEL.REASON }, {}).map((j) => j[0]), ['x'], 'a customer cancellation is acknowledged once');
  assert.deepStrictEqual(lib.plan(LH, po, { s: 'rejected', r: LH.CANCEL.REASON }, { x: 1 }).map((j) => j[0]), [], 'and never repeated');
  const cj = lib.plan(LH, po, { s: 'rejected', r: LH.CANCEL.REASON }, {})[0][1];
  assert.ok(/cancelled/.test(cj.subject) && !/could not be accepted/.test(cj.subject) && /Nothing will be prepared/.test(cj.text) && cj.html.includes(po.id), 'cancellation email wording');
  assert.strictEqual(LH.statusLabel(po, 'rejected', LH.CANCEL.REASON), 'Cancelled');
  assert.strictEqual(LH.statusLabel(po, 'rejected', 'Item out of stock'), 'Rejected');
  assert.strictEqual(LH.cancelLeft({ ts: Date.now() - 1000 }) > 290000 && LH.cancelLeft({ ts: Date.now() - 1000 }) <= 299000, true);
  assert.strictEqual(LH.cancelLeft({ ts: Date.now() - 301000 }), 0);
  assert.deepStrictEqual(lib.plan(LH, { ...po, em: '' }, { s: 'accepted' }, {}), []);

  // jumped straight to completed: just the invoice, once
  outbox.length = 0;
  const m3 = {};
  const s3 = fake([{ id: 'LH-CCCCCC', data: doc('LH-CCCCCC'), ts: T0 }], { 'LH-CCCCCC': { s: 'completed' } }, m3);
  await lib.sweep({ store: s3, send, LH, now: T0, log: () => {} });
  assert.strictEqual(outbox.length, 1); assert.match(outbox[0].subject, /complete/); assert.ok(m3['LH-CCCCCC'].r > 0);
  await lib.sweep({ store: s3, send, LH, now: T0, log: () => {} });
  assert.strictEqual(outbox.length, 1, 'no repeat');

  // rejected: one apology, reason included, no confirmation
  outbox.length = 0;
  await lib.sweep({ store: fake([{ id: 'LH-DDDDDD', data: doc('LH-DDDDDD'), ts: T0 }], { 'LH-DDDDDD': { s: 'rejected', r: 'Item out of stock' } }, {}), send, LH, now: T0, log: () => {} });
  assert.strictEqual(outbox.length, 1); assert.ok(outbox[0].html.includes('Item out of stock'));

  // orders without an email are ignored; failures stop after 3 tries
  outbox.length = 0;
  const noMail = doc('LH-EEEEEE'); delete noMail.em;
  await lib.sweep({ store: fake([{ id: 'LH-EEEEEE', data: noMail, ts: T0 }], { 'LH-EEEEEE': { s: 'accepted' } }, {}), send, LH, now: T0, log: () => {} });
  assert.strictEqual(outbox.length, 0);
  let tries = 0; const m5 = {};
  const bad = async () => { tries++; throw Object.assign(new Error('x'), { code: 'EAUTH' }); };
  for (let i = 0; i < 6; i++) await lib.sweep({ store: fake([{ id: 'LH-FFFFFF', data: doc('LH-FFFFFF'), ts: T0 }], { 'LH-FFFFFF': { s: 'accepted' } }, m5), send: bad, LH, now: T0, log: () => {} });
  assert.strictEqual(tries, 3, 'gives up after 3 failures');

  // daily report
  assert.strictEqual(lib.targetDay(Date.parse('2026-10-28T18:29:00Z')), '2026-10-28'); // 23:59 IST
  assert.strictEqual(lib.targetDay(Date.parse('2026-10-28T19:10:00Z')), '2026-10-28'); // 00:40 IST next day: delayed run => still the day just ended
  const day = '2026-10-28'; const { start } = lib.dayBounds(day);
  const rep = [
    { id: 'LH-R00001', data: doc('LH-R00001', { it: ['tea:2'], total: 50 }), ts: start + 3600000 * 9 },
    { id: 'LH-R00002', data: doc('LH-R00002', { it: ['veg-momos:3'], total: 267, pay: 'counter', svc: 'take', p: '9000000001', em: undefined }), ts: start + 3600000 * 13 },
    { id: 'LH-R00003', data: doc('LH-R00003', { it: ['mango:1'], total: 159 }), ts: start + 3600000 * 13 },
    { id: 'LH-R00004', data: doc('LH-R00004', { it: ['mango:1'], total: 159, p: '9000000002' }), ts: start + 3600000 * 20 }
  ];
  delete rep[1].data.em;
  const st = { 'LH-R00001': { s: 'completed', v: true }, 'LH-R00002': { s: 'completed' }, 'LH-R00003': { s: 'rejected', r: 'Kitchen is too busy' }, 'LH-R00004': { s: 'cooking' } };
  outbox.length = 0;
  const stats = await lib.dailyReport({ store: fake(rep, st), send, LH, to: 'owner@example.com', day, log: () => {} });
  assert.strictEqual(stats.placed, 4); assert.strictEqual(stats.rejected, 1); assert.strictEqual(stats.completed, 2);
  assert.strictEqual(stats.sales, 50 + 267 + 159); assert.strictEqual(stats.validCount, 3);
  assert.strictEqual(stats.upiUnverified.length, 1); assert.strictEqual(stats.open.length, 1);
  assert.strictEqual(stats.hours[9], 1); assert.strictEqual(stats.hours[13], 1);
  assert.strictEqual(outbox[0].to, 'owner@example.com'); assert.ok(outbox[0].attachments[0].content.includes('LH-R00001'));
  assert.strictEqual(outbox.length, 1, 'no extra recipients: only the owner is emailed');

  // extra report recipients (added by the owner only): validated again here, sales summary without customer details
  assert.deepStrictEqual(lib.cleanRecipients(['A@B.co', 'a@b.co', ' c@d.org ', 'owner@example.com', 'nope', 42, null, 'x@y', 'e'.repeat(90) + '@z.com', '<s>@x.com'], 'OWNER@example.com'), ['a@b.co', 'c@d.org']);
  assert.strictEqual(lib.cleanRecipients(Array.from({ length: 30 }, (_, i) => `p${i}@x.com`), 'o@x.com').length, 10, 'capped at 10');
  assert.deepStrictEqual(lib.cleanRecipients('a@b.co', 'o@x.com'), [], 'not a list');
  outbox.length = 0;
  const withRecipients = { ...fake(rep, st), recipients: async () => ['Partner@Example.com', 'owner@example.com', 'bad', 'partner@example.com', 'ca@example.com'] };
  await lib.dailyReport({ store: withRecipients, send, LH, to: 'owner@example.com', day, log: () => {} });
  assert.deepStrictEqual(outbox.map((m) => m.to), ['owner@example.com', 'partner@example.com', 'ca@example.com'], 'owner first, then each valid recipient once');
  assert.ok(outbox[0].attachments.length === 1 && outbox[0].html.includes('9000000002'), 'the owner copy has the full CSV and customer details');
  outbox.slice(1).forEach((m) => {
    assert.strictEqual(m.attachments.length, 0, 'no CSV for extra recipients');
    assert.ok(!/9000000002|9876543210|Anita/.test(m.html + m.text), 'no customer names or phone numbers for extra recipients');
    assert.ok(m.html.includes('LH-R00004') && /sales summary/i.test(m.html) && m.subject === outbox[0].subject, 'still a full sales summary');
  });
  assert.ok(!outbox.slice(1).some((m) => m.bcc || m.cc), 'recipients never see each other');
  outbox.length = 0;
  const flaky = async (m) => { if (m.to === 'partner@example.com') throw Object.assign(new Error('x'), { code: 'EENVELOPE' }); outbox.push(m); };
  await lib.dailyReport({ store: withRecipients, send: flaky, LH, to: 'owner@example.com', day, log: () => {} });
  assert.deepStrictEqual(outbox.map((m) => m.to), ['owner@example.com', 'ca@example.com'], 'one failing recipient does not block the others');
  outbox.length = 0;
  await lib.dailyReport({ store: { ...fake(rep, st), recipients: async () => { throw new Error('firestore down'); } }, send, LH, to: 'owner@example.com', day, log: () => {} });
  assert.deepStrictEqual(outbox.map((m) => m.to), ['owner@example.com'], 'an unreadable list never blocks the owner report');
  const ownerFail = async () => { throw Object.assign(new Error('x'), { code: 'EAUTH' }); };
  await assert.rejects(() => lib.dailyReport({ store: withRecipients, send: ownerFail, LH, to: 'owner@example.com', day, log: () => {} }), 'the owner send failing still fails the run');

  // delivery: confirmation, then the invoice on delivery (ready and out add nothing), address carried through
  const dd = (id, extra = {}) => doc(id, { svc: 'deliver', tbl: '', pay: 'counter', addr: '12 Test Street, Kelambakkam', lat: LH.SHOP.lat, lng: LH.SHOP.lng, ...extra });
  outbox.length = 0;
  const dOrders = [{ id: 'LH-DELIV1', data: dd('LH-DELIV1'), ts: T0 }];
  const dSt = { 'LH-DELIV1': { s: 'accepted' } }; const dMail = {};
  const dRun = () => lib.sweep({ store: fake(dOrders, dSt, dMail), send, LH, now: T0, log: () => {} });
  await dRun(); assert.strictEqual(outbox.length, 1); assert.match(outbox[0].text, /Delivery to 12 Test Street/); assert.match(outbox[0].text, /Cash on delivery/);
  dSt['LH-DELIV1'] = { s: 'ready' };
  await dRun(); assert.strictEqual(outbox.length, 1, 'no ready email for delivery');
  dSt['LH-DELIV1'] = { s: 'out' };
  await dRun(); assert.strictEqual(outbox.length, 1, 'no on-the-way email');
  dSt['LH-DELIV1'] = { s: 'completed' };
  await dRun(); assert.strictEqual(outbox.length, 2); assert.match(outbox[1].subject, /delivered/);
  await dRun(); assert.strictEqual(outbox.length, 2, 'delivered sent once');
  assert.strictEqual(lib.toOrder(LH, 'LH-DELIV2', dd('LH-DELIV2', { lat: 13.5, lng: 80.2 }), T0), null, 'out of range rejected');
  // fee: free to 5 km, Rs 15/km to 10 km, Rs 20/km beyond; nothing past 15 km
  assert.deepStrictEqual([0, 4.9, 5, 6, 7.5, 10, 12, 15].map(LH.deliveryFee), [0, 0, 0, 15, 38, 75, 115, 175]);
  const at = (km) => dd('LH-DELIV6', { lat: LH.SHOP.lat + km / 110.57, lng: LH.SHOP.lng });
  const o7 = lib.toOrder(LH, 'LH-DELIV6', at(7.5), T0);
  assert.ok(o7 && o7.fee >= 36 && o7.fee <= 39, 'fee added for 7.5 km');
  const v7 = LH.validateOrder({ ...at(7.5), ts: T0, it: [['tea', 2], ['veg-momos', 1]] }), v0 = LH.validateOrder({ ...dd('LH-DELIV6'), ts: T0, it: [['tea', 2], ['veg-momos', 1]] });
  assert.strictEqual(v7.total - v0.total, v7.fee, 'fee is added to the total');
  assert.match(lib.confirmEmail(LH, o7).text, new RegExp(`Delivery  ₹${o7.fee}`));
  assert.ok(lib.toOrder(LH, 'LH-DELIV7', at(14.5), T0), '14.5 km accepted');
  assert.strictEqual(lib.toOrder(LH, 'LH-DELIV8', at(16), T0), null, '16 km rejected');
  assert.match(lib.confirmEmail(LH, lib.toOrder(LH, 'LH-DELIV1', dd('LH-DELIV1'), T0)).text, /Delivery  Free/);
  assert.strictEqual(lib.toOrder(LH, 'LH-DELIV3', dd('LH-DELIV3', { addr: 'x' }), T0), null, 'short address rejected');
  assert.strictEqual(lib.toOrder(LH, 'LH-DELIV4', dd('LH-DELIV4', { lat: undefined }), T0), null, 'missing coordinates rejected');
  assert.strictEqual(lib.toOrder(LH, 'LH-DELIV5', dd('LH-DELIV5', { p: '12345' }), T0), null, 'short phone rejected for delivery');
  const dRows = [{ o: lib.toOrder(LH, 'LH-DELIV1', dOrders[0].data, T0), s: 'completed', v: false, r: '' }];
  const dRep = lib.buildReport(LH, dRows);
  assert.strictEqual(dRep.deliver, 1); assert.strictEqual(dRep.take, 0); assert.strictEqual(dRep.dine, 0);
  assert.ok(lib.reportEmail(LH, day, dRows, null).attachments[0].content.includes('12 Test Street'));
  // deliveries are reported separately: fees, distance bands, rejected ones excluded from sales
  const mixed = [...dRows, { o: o7, s: 'completed', v: false, r: '' }, { o: lib.toOrder(LH, 'LH-DELIV9', at(12), T0), s: 'rejected', v: false, r: 'x' }];
  const ds = LH.deliveryStats(mixed);
  assert.strictEqual(ds.n, 2); assert.strictEqual(ds.rejected, 1); assert.strictEqual(ds.fees, o7.fee);
  assert.strictEqual(ds.bands.free.n, 1); assert.strictEqual(ds.bands.mid.n, 1); assert.strictEqual(ds.bands.far.n, 0);
  assert.strictEqual(ds.sales, dRows[0].o.total + o7.total);
  const dm = lib.reportEmail(LH, day, mixed, null);
  assert.match(dm.html, /Home delivery/); assert.match(dm.text, /Home delivery 2 orders/);
  assert.match(lib.reportEmail(LH, day, [], null).html, /No home deliveries/);

  // delivery code: generated as 4 digits, kept only on delivery orders, shown in the confirmation email
  for (let i = 0; i < 200; i++) assert.match(LH.newOtp(), /^\d{4}$/);
  assert.ok(LH.validOtp('0042') && !LH.validOtp('42') && !LH.validOtp('12345') && !LH.validOtp('12a4') && !LH.validOtp(1234) && !LH.validOtp(undefined));
  const withCode = lib.toOrder(LH, 'LH-DELIV1', dd('LH-DELIV1', { otp: '4827' }), T0);
  assert.strictEqual(withCode.otp, '4827', 'code is carried from the stored order');
  assert.strictEqual(lib.toOrder(LH, 'LH-DELIV1', dd('LH-DELIV1', { otp: '48x7' }), T0).otp, undefined, 'malformed code is dropped');
  assert.strictEqual(lib.toOrder(LH, 'LH-DELIV1', dd('LH-DELIV1'), T0).otp, undefined, 'older orders have no code');
  assert.strictEqual(lib.toOrder(LH, 'LH-TAKE01', doc('LH-TAKE01', { otp: '4827' }), T0).otp, undefined, 'non-delivery orders never carry a code');
  {
    const m = lib.confirmEmail(LH, withCode, {});
    assert.ok(m.html.includes('4827') && m.text.includes('Your delivery code: 4827'), 'confirmation email shows the code');
  }
  assert.ok(!lib.doneEmail(LH, withCode).html.includes('4827') && !lib.doneEmail(LH, withCode).text.includes('4827'), 'invoice email does not repeat the code');
  assert.ok(!lib.confirmEmail(LH, lib.toOrder(LH, 'LH-DELIV1', dd('LH-DELIV1'), T0), {}).html.includes('delivery code'), 'no code block without a code');
  assert.ok(!lib.confirmEmail(LH, lib.toOrder(LH, 'LH-TAKE01', doc('LH-TAKE01'), T0), {}).html.includes('delivery code'), 'no code block for takeaway');
  // the scheduled mailer includes the code too
  outbox.length = 0;
  await lib.sweep({ store: fake([{ id: 'LH-DELIV1', data: dd('LH-DELIV1', { otp: '4827' }), ts: T0 }], { 'LH-DELIV1': { s: 'accepted' } }, {}), send, LH, now: T0, log: () => {} });
  assert.strictEqual(outbox.length, 1); assert.match(outbox[0].subject, /confirmed/); assert.ok(outbox[0].text.includes('4827'), 'fallback mailer sends the code');
  // the daily report CSV never contains the code
  const csvMail = lib.reportEmail(LH, day, [{ o: withCode, s: 'completed', v: false, r: '' }], null);
  assert.ok(!csvMail.attachments[0].content.includes('4827') && !csvMail.html.includes('4827'), 'report has no code');
  // a delivery can only be closed from "out"; other services are unchanged
  assert.deepStrictEqual([...LH.nextFor({ svc: 'deliver' }, 'ready')], ['out']);
  assert.deepStrictEqual([...LH.nextFor({ svc: 'deliver' }, 'out')], ['completed']);
  assert.deepStrictEqual([...LH.nextFor({ svc: 'take' }, 'ready')], ['completed']);

  // invoice: cafe details, no GST, arithmetic, words, escaping
  const tpl = require('../mailtpl');
  const P = require('../print');
  assert.strictEqual(tpl.rupeesInWords(0), 'Zero Rupees Only');
  assert.strictEqual(tpl.rupeesInWords(45), 'Forty Five Rupees Only');
  assert.strictEqual(tpl.rupeesInWords(1250), 'One Thousand Two Hundred Fifty Rupees Only');
  assert.strictEqual(tpl.rupeesInWords(100000), 'One Lakh Rupees Only');
  assert.strictEqual(tpl.rupeesInWords(123456), 'One Lakh Twenty Three Thousand Four Hundred Fifty Six Rupees Only');
  const inv = lib.toOrder(LH, 'LH-AAAAAA', doc('LH-AAAAAA'), T0);
  const ih = tpl.invoiceHtml(LH, inv, { paid: true });
  for (const s of ["OG Box".replace("'", '&#39;'), '9876543210', 'https://maps.app.goo.gl/36px4sbtBqw1UN1F6', 'INVOICE', 'GST', 'Not applicable', 'PAID', 'LH-AAAAAA', 'Amount in words']) {
    assert.ok(ih.includes(s) || ih.includes(s.replace('&#39;', "'")), `invoice html has ${s}`);
  }
  assert.ok(ih.includes(LH.fmt(inv.total)), 'invoice shows the total');
  assert.ok(!/delivery code|GSTIN/i.test(ih), 'no delivery code or GSTIN on the invoice');
  assert.ok(tpl.invoiceHtml(LH, inv, { paid: false }).includes('PAYMENT PENDING') || tpl.invoiceHtml(LH, inv, { paid: false }).includes('PAYMENT DUE'));
  const xs = tpl.invoiceHtml(LH, { ...inv, n: '<img src=x onerror=1>', nt: '<b>hi</b>' }, {});
  assert.ok(!xs.includes('<img') && !xs.includes('<b>hi</b>'), 'invoice escapes customer text');
  const it = tpl.invoiceText(LH, inv, { paid: true });
  assert.ok(/9876543210/.test(it) && /maps\.app\.goo\.gl/.test(it) && /GST: Not applicable/.test(it) && it.includes(LH.fmt(inv.total)));
  const done = lib.doneEmail(LH, inv);
  assert.ok(done.html.includes('INVOICE') && done.text.includes('Invoice no: LH-AAAAAA'), 'completed email carries the invoice');
  const dinv = { ...inv, svc: 'deliver', addr: '12 Lake View Road, near the temple', fee: 30, total: inv.total + 30 };
  const dh = tpl.invoiceHtml(LH, dinv, { paid: false });
  assert.ok(dh.includes('Delivery charge') && dh.includes('12 Lake View Road'), 'delivery invoice lists the charge and address');

  // Counter billing: GST maths, validation, bill numbers, invoice, ESC/POS receipt
  const cT = LH.counterTotals;
  assert.deepStrictEqual([cT(200, 0, 0, false).total, cT(200, 20, 0, false).total, cT(200, 999, 0, false).total], [200, 180, 1], 'discount is capped below the subtotal');
  const gi = cT(210, 0, 5, false);
  assert.ok(gi.total === 210 && gi.cgst === gi.sgst && Math.abs(gi.base + gi.cgst + gi.sgst - 210) < 0.011 && gi.cgst === 5, `inclusive GST ${JSON.stringify(gi)}`);
  const ge = cT(200, 0, 5, true);
  assert.ok(ge.total === 210 && ge.cgst === 5 && ge.sgst === 5 && ge.base === 200, 'exclusive GST adds on top');
  const ge2 = cT(333, 0, 18, true);
  assert.ok(Number.isInteger(ge2.total) && ge2.cgst === ge2.sgst, 'exclusive total is whole rupees with equal CGST and SGST');
  assert.strictEqual(LH.fyOf(Date.parse('2026-12-09T00:00:00Z')), '2627');
  assert.strictEqual(LH.fyOf(Date.parse('2027-03-31T18:30:00Z')), '2728', '1 April IST starts the next financial year');
  assert.strictEqual(LH.billNo(2627000012), 'OGC/2627/000012');
  const cd = { id: 'OG-CNTR234AB', ts: T0, src: 'counter', bn: 'OGC/2627/000001', n: '', p: '', pm: 'card', disc: 10, gr: 5, gx: false, gs: 'ab12', it: [['lemon-tea', 2], ['veg-momos', 1]] };
  const co = LH.validateOrder(cd);
  assert.ok(co && co.n === 'Walk-in' && co.p === '' && co.pay === 'counter' && co.pm === 'card' && co.src === 'counter' && co.gs === 'AB12', 'walk-in counter bill is valid without name or phone');
  const csub = co.it.reduce((s, [id, q]) => s + LH.unit(co, id) * q, 0);
  assert.strictEqual(co.total, csub - 10, 'inclusive GST keeps the total; discount applied');
  assert.strictEqual(LH.validateOrder({ ...cd, p: '123' }), null, 'a short phone is still rejected');
  assert.strictEqual(LH.validateOrder({ ...cd, svc: 'deliver', addr: 'x'.repeat(20), lat: 12.89, lng: 80.17 }).svc, 'dine', 'counter bills are never deliveries');
  assert.strictEqual(LH.validateOrder({ ...cd, pm: 'bitcoin' }).pm, 'cash');
  assert.strictEqual(LH.validateOrder({ ...cd, pm: 'upi' }).pay, 'upi');
  assert.ok(LH.validateOrder({ ...cd, pm: 'cash', tn: 5000 }).tn === 5000 && !LH.validateOrder({ ...cd, pm: 'cash', tn: 5 }).tn, 'cash tendered must cover the bill');
  assert.strictEqual(LH.validateOrder({ ...cd, src: undefined, n: '', p: '' }), null, 'online orders still need name and phone');
  const cinv = tpl.invoiceHtml(LH, { ...co, tn: undefined }, { paid: true, biz: { name: 'OG Box', ph: '111', addr: 'Main Rd', gstin: '33ABCDE1234F1Z5', fssai: '12345678901234' } });
  for (const s of ['TAX INVOICE', 'OGC/2627/000001', 'CGST @ 2.5%', 'SGST @ 2.5%', 'Discount', '33ABCDE1234F1Z5', 'GST is included', 'Card']) assert.ok(cinv.includes(s), `counter invoice has ${s}`);
  assert.ok(/CGST 2\.5%/.test(P.toText(P.receiptOps(LH, co, { biz: { name: 'OG Box' }, cfg: { paper: 80 } }))), 'thermal bill shows the GST split');
  // coupons: a counter bill carries the claimed code, an online order the discount the relay wrote
  const cc = LH.validateOrder({ ...cd, cp: 'SAVE10' });
  assert.strictEqual(cc.cp, 'SAVE10');
  assert.ok(tpl.invoiceHtml(LH, cc, { paid: true, biz: { name: 'OG Box' } }).includes('Coupon SAVE10'), 'counter invoice names the coupon');
  assert.ok(/Coupon SAVE10/.test(P.toText(P.receiptOps(LH, cc, { biz: { name: 'OG Box' }, cfg: { paper: 80 } }))), 'thermal bill names the coupon');
  assert.strictEqual(LH.validateOrder({ ...cd, cp: 'bad code' }).cp, undefined, 'a malformed code is dropped');
  const on = LH.validateOrder({ id: 'OG-ONLN234AB', ts: T0, n: 'Anita', p: '9876543210', pay: 'upi', svc: 'take', it: [['lemon-tea', 4]], cp: 'save10', disc: 15 });
  assert.strictEqual(on.total, LH.unit(on, 'lemon-tea') * 4 - 15, 'an online order applies the discount from its document');
  assert.ok(/Coupon SAVE10 {2}-/.test(tpl.invoiceText(LH, on)), 'online invoice lists the coupon');

  // Thermal layouts: every line fits the column count of each paper/font/layout
  for (const paper of [58, 80]) for (const font of ['a', 'b']) for (const layout of ['compact', 'standard', 'detailed']) {
    const cfg = { paper, font, layout, cut: 'partial' };
    const cols = P.colsOf(P.normCfg(cfg));
    assert.strictEqual(cols, P.PAPER[paper][font]);
    const long = { ...co, nt: 'Less sugar, no ice, pack separately please', it: [['lemon-tea', 2], [LH.MENU[1].items[0].id, 3]] };
    for (const x of P.receiptOps(LH, long, { cfg, kind: 'escpos', biz: { name: 'OG Box Cafe & Kitchen', addr: 'Plot 12, Some Long Street Name, Chennai 600001', ph: '9876543210', gstin: '33ABCDE1234F1Z5', ft: 'Thank you! Visit again.' } })) {
      if (x.k === 't') assert.ok(x.s.length <= (x.z === 2 ? Math.floor(cols / 2) : cols), `${paper}mm ${font} ${layout}: "${x.s}" exceeds ${cols}`);
    }
  }
  assert.strictEqual(P.colsOf(P.normCfg({ paper: 58, cols: 30 })), 30, 'manual column override');
  assert.deepStrictEqual(P.wrap('Peri Peri French Fries', 10), ['Peri Peri', 'French', 'Fries']);
  assert.strictEqual(P.wrap('Supercalifragilistic', 8).join('|'), 'Supercal|ifragili|stic');
  const bytes = await P.toEscPos([{ k: 't', s: 'Total \u20B9 \u00E9\u0BA4', a: 'c', b: true, z: 2 }, { k: 'qr', d: 'upi://pay?pa=a@b' }, { k: 'feed', n: 3 }, { k: 'cut', full: false }, { k: 'drawer' }], { paper: 58, font: 'b', codepage: 'pc437' });
  const hex = Buffer.from(bytes).toString('hex');
  assert.ok(hex.startsWith('1b40' + '1b7400' + '1b4d01'), 'init, codepage, font B');
  assert.ok(hex.includes('1b6101') && hex.includes('1b4501') && hex.includes('1d2111'), 'centre, bold, double size');
  assert.ok(Buffer.from(bytes).includes(Buffer.from('Total Rs. e?')), 'rupee folded to Rs., accents folded, unsupported glyph becomes ?');
  assert.ok(hex.includes('1d286b0300314351' ) || hex.includes('1d286b030031430'), 'QR module size command');
  assert.ok(hex.includes('1b6403') && hex.includes('1d564200') && hex.endsWith('1b7000' + '19fa'), 'feed, partial cut, drawer pulse');
  assert.ok(P.toHtml(P.receiptOps(LH, co, { cfg: { paper: 80 }, biz: { name: 'A<b>' } }), { paper: 80 }).includes('A&lt;b&gt;'), 'html receipt escapes text');
  const kt = P.toText(P.kitchenOps(LH, co, { cfg: { paper: 58 } }));
  assert.ok(/KITCHEN ORDER/.test(kt) && /2 x Lemon Tea/i.test(kt) && !/Rs\./.test(kt), 'kitchen ticket has items and no prices');

  // Customer feedback: ratings are clamped to whole 1-5 stars, unknown items and duplicates are dropped, comments are cleaned.
  const item0 = LH.MENU[0].items[0].id, item1 = LH.MENU[0].items[1].id;
  const fb = LH.validateFeedback({ id: 'LH-AAAAAA', n: 'Ravi', svc: 'take', sr: 4, ir: [[item0, 5], [item1, 9], ['nope', 3], [item0, 1]], c: '  Great <b>food</b>\n' });
  assert.ok(fb && fb.sr === 4 && fb.ir.length === 1 && fb.ir[0][0] === item0 && fb.ir[0][1] === 5, 'feedback keeps valid product ratings only');
  assert.ok(!/[<>\n]/.test(fb.c) && fb.c.startsWith('Great'), 'feedback comment is cleaned');
  assert.strictEqual(LH.validateFeedback({ id: 'LH-AAAAAA', sr: 0, ir: [] }), null, 'a service rating is required');
  assert.strictEqual(LH.validateFeedback({ id: 'bad', sr: 5, ir: [] }), null, 'feedback needs a valid order id');

  // write samples for a visual check
  const dir = path.join(__dirname, 'out'); fs.mkdirSync(dir, { recursive: true });
  const o = lib.toOrder(LH, 'LH-AAAAAA', doc('LH-AAAAAA'), T0);
  fs.writeFileSync(path.join(dir, 'invoice.html'), tpl.shell(LH, 'Invoice', tpl.invoiceHtml(LH, dinv, { paid: true })));
  fs.writeFileSync(path.join(dir, 'confirm.html'), lib.confirmEmail(LH, o, { prep: 12 }).html);
  fs.writeFileSync(path.join(dir, 'report.html'), outbox[0].html);
  console.log('all tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
