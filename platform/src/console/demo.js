import { makeCtx } from '../iam/rbac.js';
import { toIso } from '../kernel/util.js';

/** Small deterministic PRNG so every demo load produces identical numbers. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HOURS = {
  dining: { 12: 6, 13: 10, 14: 7, 15: 2, 19: 9, 20: 14, 21: 12, 22: 5 },
  cafe: { 8: 6, 9: 9, 10: 8, 11: 6, 12: 5, 15: 7, 16: 10, 17: 11, 18: 8, 19: 4 },
  qsr: { 12: 8, 13: 10, 14: 6, 19: 11, 20: 14, 21: 12, 22: 8, 23: 3 },
  healthy: { 8: 5, 9: 7, 12: 14, 13: 12, 14: 5, 18: 6, 19: 7 },
};

const BRANDS = /** @type {any[]} */ ([
  {
    id: 'spice-route',
    name: 'Spice Route Kitchen',
    type: 'dining',
    plan: 'growth',
    region: 'South & West India',
    owner: 'owner@spiceroute.demo',
    aov: 61000,
    growth: 0.018,
    chan: { dine: 55, qr: 12, take: 8, deliver: 25 },
    prep: [13.5, 0.82],
    repeat: 0.34,
    items: [
      ['Chettinad Chicken', 42000],
      ['Malabar Parotta', 7000],
      ['Butter Naan', 6500],
      ['Paneer Tikka', 32000],
      ['Hyderabadi Biryani', 38000],
      ['Gulab Jamun', 12000],
      ['Masala Soda', 9000],
      ['Dal Makhani', 28000],
    ],
    branches: [
      ['Chennai OMR', 'Chennai', '33', 12.9, 80.24, 190],
      ['Bengaluru Indiranagar', 'Bengaluru', '29', 12.97, 77.64, 210],
      ['Hyderabad Jubilee Hills', 'Hyderabad', '36', 17.43, 78.41, 170],
      ['Mumbai Bandra', 'Mumbai', '27', 19.06, 72.83, 230],
      ['Pune Koregaon Park', 'Pune', '27', 18.54, 73.89, 140],
    ],
  },
  {
    id: 'brew-and-bun',
    name: 'Brew & Bun Café',
    type: 'cafe',
    plan: 'growth',
    region: 'South India',
    owner: 'owner@brewandbun.demo',
    aov: 33000,
    growth: 0.01,
    chan: { dine: 48, qr: 10, take: 30, deliver: 12 },
    prep: [7.5, 0.93],
    repeat: 0.46,
    items: [
      ['Filter Coffee', 9000],
      ['Cold Brew', 17000],
      ['Butter Croissant', 14000],
      ['Bun Maska', 8000],
      ['Avocado Toast', 29000],
      ['Blueberry Muffin', 12000],
      ['Chicken Sandwich', 22000],
    ],
    branches: [
      ['Chennai Nungambakkam', 'Chennai', '33', 13.06, 80.24, 260],
      ['Chennai Adyar', 'Chennai', '33', 13.0, 80.26, 220],
      ['Kochi Marine Drive', 'Kochi', '32', 9.98, 76.28, 180],
      ['Coimbatore RS Puram', 'Coimbatore', '33', 11.01, 76.95, 150],
    ],
  },
  {
    id: 'tandoor-tales',
    name: 'Tandoor Tales',
    type: 'qsr',
    plan: 'growth',
    region: 'North India',
    owner: 'owner@tandoortales.demo',
    aov: 45000,
    growth: 0.035,
    chan: { dine: 22, qr: 6, take: 14, deliver: 58 },
    prep: [11, 0.78],
    repeat: 0.41,
    items: [
      ['Tandoori Chicken', 36000],
      ['Butter Chicken', 34000],
      ['Garlic Naan', 6000],
      ['Veg Biryani', 24000],
      ['Seekh Kebab', 28000],
      ['Lassi', 8000],
      ['Kulfi', 11000],
    ],
    branches: [
      ['Delhi Connaught Place', 'Delhi', '07', 28.63, 77.22, 240],
      ['Gurugram Cyber Hub', 'Gurugram', '06', 28.49, 77.09, 200],
      ['Jaipur MI Road', 'Jaipur', '08', 26.91, 75.8, 130],
    ],
  },
  {
    id: 'green-bowl',
    name: 'Green Bowl Co.',
    type: 'healthy',
    plan: 'starter',
    region: 'Metro India',
    owner: 'owner@greenbowl.demo',
    aov: 38000,
    growth: -0.012,
    chan: { dine: 30, qr: 10, take: 36, deliver: 24 },
    prep: [9, 0.86],
    repeat: 0.3,
    items: [
      ['Quinoa Power Bowl', 32000],
      ['Grilled Paneer Salad', 29000],
      ['Cold-Pressed Juice', 16000],
      ['Protein Wrap', 25000],
      ['Berry Smoothie', 18000],
      ['Millet Khichdi', 26000],
    ],
    branches: [
      ['Bengaluru HSR', 'Bengaluru', '29', 12.91, 77.64, 150],
      ['Mumbai Powai', 'Mumbai', '27', 19.12, 72.9, 130],
      ['Chennai Velachery', 'Chennai', '33', 12.98, 80.22, 110],
    ],
  },
]);

const WEEK = [1.18, 0.86, 0.88, 0.9, 0.97, 1.22, 1.3]; // Sunday first
const FESTIVALS = {
  '2026-01-14': 1.25,
  '2026-03-04': 1.2,
  '2026-04-14': 1.2,
  '2026-08-15': 1.25,
  '2026-10-20': 1.3,
  '2026-11-08': 1.45,
  '2026-12-25': 1.4,
  '2026-12-31': 1.5,
};
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Spread `total` over weighted keys as integers that sum exactly to `total`. */
function split(total, weights, rand, jitter = 0.18) {
  const keys = Object.keys(weights);
  const w = keys.map((k) => weights[k] * (1 + (rand() - 0.5) * jitter));
  const sum = w.reduce((a, b) => a + b, 0);
  const out = {};
  let left = total;
  keys.forEach((k, i) => {
    const v = i === keys.length - 1 ? left : Math.min(left, Math.round((total * w[i]) / sum));
    out[k] = v;
    left -= v;
  });
  return out;
}

/**
 * Four demo brands and fifteen branches with `days` of realistic daily rollups. The brands, branches and menus are real
 * platform entities (created through the services); the daily numbers are written straight to `metrics_daily`.
 * Everything is flagged `demo` in the tenant registry. Planted incidents in the last three days exercise the alerts.
 * @param {any} p platform @param {{ asOf?: string, days?: number }} [o]
 */
export async function seedDemo(p, { asOf, days = 400 } = {}) {
  const last = asOf ?? addDays(toIso(p.now()).slice(0, 10), -1);
  const rows = [];
  let seed = 7;
  for (const b of BRANDS) {
    const stamp = toIso(p.now());
    await p.db.run(
      'INSERT OR IGNORE INTO tenants (id, name, slug, status, plan, region, owner_email, demo, created_at, updated_at) VALUES (?,?,?,?,?,?,?,1,?,?)',
      [b.id, b.name, b.id, 'active', b.plan, b.region, b.owner, stamp, stamp],
    );
    const owner = makeCtx({
      tenantId: b.id,
      now: p.now,
      actor: { id: 'ayini-demo', role: 'owner', outlets: '*', kind: 'system' },
    });
    const brand = await p.org.createBrand(owner, { name: b.name });
    const itemIds = [];
    for (const [name, price] of b.items) {
      const it = await p.catalog.saveItem(owner, { name, price, rateBps: 500, hsn: '996331', station: 'kitchen' });
      itemIds.push({ id: it.id, price });
    }
    for (const [i, br] of b.branches.entries()) {
      const [name, city, stateCode, lat, lng, base] = br;
      const o = await p.org.createOutlet(owner, {
        brandId: brand.id,
        name,
        code: `${b.id.slice(0, 2).toUpperCase()}${i + 1}`,
        location: { latE6: Math.round(lat * 1e6), lngE6: Math.round(lng * 1e6) },
        tax: { legalName: b.name, address: city, stateCode, inclusive: true, roundOff: true },
      });
      const rand = rng((seed += 101));
      const quality = 0.9 + rand() * 0.2; // branch execution quality
      for (let i2 = days - 1; i2 >= 0; i2--) {
        const date = addDays(last, -i2);
        const wk = new Date(`${date}T00:00:00Z`).getUTCDay();
        const month = Number(date.slice(5, 7));
        const age = days - 1 - i2;
        const season = 1 + 0.03 * Math.sin(((month - 3) / 12) * Math.PI * 2);
        const trend = Math.pow(1 + b.growth, age / 30);
        const ramp = Math.min(1, 0.55 + age / 120);
        const noise = 0.92 + rand() * 0.16;
        const orders = Math.max(
          0,
          Math.round(base * WEEK[wk] * season * trend * ramp * (FESTIVALS[date] ?? 1) * noise * quality),
        );
        const aov = Math.round(b.aov * (0.95 + rand() * 0.1) * (1 + (WEEK[wk] - 1) * 0.15));
        const incident = { sales: 1, refund: 0, onTime: 1, disc: 0 };
        const fromEnd = i2;
        if (b.id === 'spice-route' && name.includes('Bandra') && fromEnd === 1) incident.sales = 0.38;
        if (b.id === 'brew-and-bun' && name.includes('Kochi') && fromEnd === 0) incident.refund = 0.09;
        if (b.id === 'green-bowl' && name.includes('Velachery') && fromEnd <= 1) incident.onTime = 0.45;
        if (b.id === 'tandoor-tales' && name.includes('Gurugram') && fromEnd === 2) incident.disc = 0.24;
        const n = Math.round(orders * incident.sales);
        const takings = n * aov;
        const tax = Math.round((takings * 5) / 105);
        const net = takings - tax;
        const discRate = incident.disc || 0.015 + rand() * 0.05;
        const gross = Math.round(net / (1 - discRate));
        const refunds = Math.round(takings * (incident.refund || 0.002 + rand() * 0.008));
        const cancelled = Math.round(n * (0.02 + rand() * 0.04));
        const itemsSold = Math.round(n * (2.1 + rand() * 0.9));
        const cust = Math.round(n * 0.72);
        const repeat = Math.round(cust * Math.min(0.7, b.repeat * (0.9 + rand() * 0.2) * (1 + age / 4000)));
        const prepN = Math.round(n * 0.92);
        const prepAvg = (b.prep[0] * (0.9 + rand() * 0.2)) / quality;
        const onTime = Math.min(0.99, b.prep[1] * (0.93 + rand() * 0.1) * quality) * incident.onTime;
        const chan = split(n, b.chan, rand);
        const byChannel = Object.fromEntries(
          Object.entries(chan).map(([k, v]) => [k, { o: v, n: Math.round((net * v) / (n || 1)) }]),
        );
        const byHour = split(n, HOURS[b.type], rand, 0.3);
        const byMethod = split(takings, { upi_qr: 38, upi: 30, card: 17, cash: 12, cod: b.chan.deliver / 10 }, rand);
        const qty = split(itemsSold, Object.fromEntries(itemIds.map((x, k) => [x.id, 1 / (k + 1.3)])), rand, 0.3);
        const top = Object.fromEntries(itemIds.map((x) => [x.id, [qty[x.id], qty[x.id] * x.price]]));
        rows.push([
          b.id,
          o.id,
          date,
          n,
          cancelled,
          gross,
          gross - net,
          net,
          tax,
          takings,
          refunds,
          itemsSold,
          cust - repeat,
          repeat,
          prepN,
          Math.round(prepN * prepAvg * 10),
          Math.round(prepN * onTime),
          JSON.stringify(byChannel),
          JSON.stringify(byHour),
          JSON.stringify(byMethod),
          JSON.stringify(top),
          toIso(p.now()),
        ]);
      }
    }
  }
  const sql = `INSERT OR REPLACE INTO metrics_daily (tenant_id, outlet_id, business_date, orders, cancelled, gross, discounts, net_sales, tax, takings, refunds, items, cust_new, cust_repeat, prep_n, prep_sum, prep_ok, by_channel, by_hour, by_method, top_items, updated_at) VALUES (${'?,'.repeat(21)}?)`;
  for (let i = 0; i < rows.length; i += 100)
    await p.db.batch(rows.slice(i, i + 100).map((params) => ({ sql, params })));
  const alerts = await p.anomalies.scan({ lookbackDays: 4 });
  return {
    brands: BRANDS.length,
    branches: BRANDS.reduce((a, b) => a + b.branches.length, 0),
    days,
    rows: rows.length,
    alerts,
    asOf: last,
  };
}
