'use strict';
/* node admin/mailer/ayini-test.js - the Ayini bridge builds correct daily rollups from Firestore-shaped orders. */
const assert = require('assert');
const lib = require('./lib');
const { run } = require('./ayini-sync');

(async () => {
  const LH = lib.loadCore();
  const [itemId, item] = [...LH.ITEMS.entries()][0];
  const NOW = Date.parse('2026-12-07T10:00:00Z'); // 15:30 IST
  const unit = LH.priceAt(itemId, NOW);
  const day = lib.istDate(NOW);
  const at = (hh, mm = 0) => Date.parse(`${day}T00:00:00Z`) - 330 * 60000 + (hh * 60 + mm) * 60000;
  const mk = (hh, svc, phone, qty) => ({ id: LH.newOrderId(), ts: at(hh), data: { n: 'Asha', p: phone, nt: '', pay: 'upi', svc, tbl: svc === 'dine' ? '4' : '', it: [`${itemId}:${qty}`] } });
  const orders = [mk(13, 'take', '9876543210', 2), mk(13, 'take', '9876500000', 1), mk(20, 'dine', '9876543210', 3), mk(21, 'take', '9876511111', 1)];
  const old = { id: LH.newOrderId(), ts: at(10) - 5 * 86400000, data: { n: 'Old', p: '9876500000', nt: '', pay: 'upi', svc: 'take', tbl: '', it: [`${itemId}:1`] } };
  const status = { [orders[0].id]: 'completed', [orders[1].id]: 'completed', [orders[2].id]: 'completed', [orders[3].id]: 'rejected' };
  const store = {
    menu: async () => null,
    ordersBetween: async (a, b) => [...orders, old].filter((o) => o.ts >= a && o.ts < b),
    status: async (id) => ({ s: status[id] }),
  };
  const posted = [];
  const rows = await run({ store, days: 2, now: NOW, post: async (r) => posted.push(...r), log: () => {} });
  assert.strictEqual(rows.length, 2);
  const d = rows[1];
  assert.strictEqual(d.date, day);
  assert.strictEqual(d.orders, 3, 'completed only');
  assert.strictEqual(d.cancelled, 1, 'rejected counted as cancelled');
  assert.strictEqual(d.net, Math.round(unit * 100) * 6, '2+1+3 units, in paise');
  assert.deepStrictEqual(d.byChannel.take, { o: 2, n: Math.round(unit * 100) * 3 });
  assert.strictEqual(d.byHour[13], 2);
  assert.strictEqual(d.byHour[20], 1);
  assert.strictEqual(d.topItems[itemId][0], 6);
  assert.strictEqual(d.topItems[itemId][2], item.name);
  assert.strictEqual(d.custRepeat, 1, '9876500000 ordered 5 days ago');
  assert.strictEqual(d.custNew, 1, '9876543210 is new');
  assert.strictEqual(rows[0].orders, 0);
  assert.strictEqual(posted.length, 2);
  console.log('ayini-sync: ok');
})().catch((e) => { console.error(e); process.exit(1); });
