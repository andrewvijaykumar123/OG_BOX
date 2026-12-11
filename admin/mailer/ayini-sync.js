'use strict';
/* OG Box -> Ayini bridge. Aggregates the cafe's Firestore orders into daily rollups (IST calendar days, the same days the
   owner's nightly report uses) and posts them to the Ayini ingest endpoint. Recomputing a whole day each run makes it
   idempotent, so overlapping runs and retries are harmless.

   Secrets / env: FIREBASE_SERVICE_ACCOUNT, AYINI_URL (e.g. https://ayini-1q7.pages.dev), AYINI_INGEST_KEY,
   AYINI_TENANT (default ogbox), AYINI_OUTLET (the outlet id created by platform/scripts/bootstrap-tenant.js).
   node ayini-sync.js [--days 3]            recent days (the scheduled run)
   node ayini-sync.js --backfill 365        first load of history */
const lib = require('./lib');

const IST_MS = 330 * 60000;
const HOUR_OF = (ts) => new Date(ts + IST_MS).getUTCHours();
const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

/** Pure: build one day's rollup from [{ o: order, s: status }] and the set of phone numbers that ordered before that day. */
function buildDay(LH, day, rows, seenBefore) {
  const paise = (rupees) => Math.round(rupees * 100);
  const r = { date: day, orders: 0, cancelled: 0, net: 0, items: 0, custNew: 0, custRepeat: 0, byChannel: {}, byHour: {}, byMethod: {}, topItems: {} };
  const phones = new Set();
  for (const { o, s } of rows) {
    if (s === 'rejected') { r.cancelled++; continue; }
    if (s !== 'completed') continue;
    const total = paise(o.total);
    r.orders++;
    r.net += total;
    const ch = (r.byChannel[o.svc] ||= { o: 0, n: 0 });
    ch.o++;
    ch.n += total;
    bump(r.byHour, HOUR_OF(o.ts));
    bump(r.byMethod, o.src === 'counter' ? (o.pm === 'upi' ? 'upi_qr' : o.pm) : o.pay === 'counter' ? 'counter' : 'upi_qr', total);
    for (const [id, qty] of o.it) {
      const price = paise(LH.priceAt(id, o.ts));
      const t = (r.topItems[id] ||= [0, 0, ((LH.ITEMS.get && LH.ITEMS.get(id)) || {}).name || id]);
      t[0] += qty;
      t[1] += price * qty;
      r.items += qty;
    }
    if (o.p) phones.add(o.p);
  }
  for (const p of phones) seenBefore.has(p) ? r.custRepeat++ : r.custNew++;
  for (const p of phones) seenBefore.add(p);
  r.gross = r.net;
  return r;
}

async function run({ store, days, now = Date.now(), post, log = console.log }) {
  const LH = lib.loadCore();
  if (store.menu) LH.applyMenu(await store.menu());
  const today = lib.istDate(now);
  const list = [];
  for (let i = days - 1; i >= 0; i--) list.push(lib.istDate(Date.parse(`${today}T12:00:00Z`) - i * 86400000));
  const first = lib.dayBounds(list[0]).start;
  const seen = new Set();
  const prevRaw = store.phonesBetween ? await store.phonesBetween(first - 120 * 86400000, first) : await store.ordersBetween(first - 120 * 86400000, first);
  for (const x of prevRaw) if (x.data.p) seen.add(String(x.data.p).replace(/[^\d+]/g, '').slice(0, 15));
  const rows = [];
  for (const day of list) {
    const { start, end } = lib.dayBounds(day);
    const raw = await store.ordersBetween(start, end);
    const orders = raw.map((x) => lib.toOrder(LH, x.id, x.data, x.ts)).filter(Boolean);
    const stMap = store.statusesFor ? await store.statusesFor(orders.map((o) => o.id)) : null;
    const entries = [];
    for (const o of orders) {
      const st = stMap ? stMap.get(o.id) : await store.status(o.id);
      entries.push({ o, s: (st && st.s) || 'pending' });
    }
    rows.push(buildDay(LH, day, entries, seen));
  }
  for (let i = 0; i < rows.length; i += 100) await post(rows.slice(i, i + 100));
  log(`ayini-sync: ${rows.length} day(s), ${rows.reduce((a, r) => a + r.orders, 0)} completed order(s)`);
  return rows;
}
module.exports = { buildDay, run };

if (require.main === module) {
  const need = (k) => { if (!process.env[k]) { console.error(`Missing ${k}`); process.exit(1); } return process.env[k]; };
  const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? Number(process.argv[i + 1]) : dflt; };
  const url = need('AYINI_URL').replace(/\/$/, '');
  const key = need('AYINI_INGEST_KEY');
  const tenantId = process.env.AYINI_TENANT || 'ogbox';
  const outletId = need('AYINI_OUTLET');
  const days = Math.min(400, process.argv.includes('--backfill') ? arg('--backfill', 365) : arg('--days', 3));
  const post = async (rows) => {
    const res = await fetch(`${url}/v1/console/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ingest-key': key },
      body: JSON.stringify({ tenantId, outletId, rows }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`Ayini ingest failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  };
  run({ store: require('./io').connect(), days, post }).then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
}
