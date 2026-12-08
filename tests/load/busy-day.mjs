#!/usr/bin/env node
'use strict';
/* Busy-day load test: a compressed trading day (lunch + dinner peaks and a burst) driven by virtual users with
   personas (customers, counter staff, kitchen, Ayini analysts, Firebase). Dependency-free (Node 20+).

   LT_API=https://...workers.dev LT_STORE=https://ogbox.pages.dev LT_AYINI=https://ayini-1q7.pages.dev \
   LT_CREDS=@loadtest.env.json node tests/load/busy-day.mjs --users 100 --minutes 30

   Safety: hard request and order budgets, automatic abort on a sustained error rate, only the isolated `loadtest`
   tenant is written (see platform/scripts/loadtest-setup.js). Exit code 1 when an SLO fails. */
import fs from 'node:fs';

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf('--' + n);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const DRY = argv.includes('--dry');
const PEAK = DRY ? 16 : Math.max(1, Math.min(300, Number(arg('users', 100))));
const MINUTES = DRY ? 1.5 : Number(arg('minutes', 30));
const MAX_REQ = Number(arg('max-requests', 45_000));
const MAX_ORDERS = Number(arg('max-orders', 800));
const THINK = Number(arg('think', 1));
const OUT = arg('out', 'tests/reports/busy-day');
const API = (process.env.LT_API ?? '').replace(/\/$/, '');
const STORE = (process.env.LT_STORE ?? '').replace(/\/$/, '');
const AYINI = (process.env.LT_AYINI ?? '').replace(/\/$/, '');
const rawCreds = process.env.LT_CREDS ?? '';
const creds = JSON.parse(rawCreds.startsWith('@') ? fs.readFileSync(rawCreds.slice(1), 'utf8') : rawCreds || '{}');
if (!API || !creds.keys) {
  console.error('LT_API and LT_CREDS (JSON or @file from loadtest-setup.js) are required');
  process.exit(2);
}

const RUN = Date.now().toString(36);
const SLO = {
  default: 600,
  storefront: 300,
  'order.create': 1500,
  payment: 1500,
  kot: 1500,
  order: 1500,
  'order.status': 600,
  'kitchen.board': 1000,
  ayini: 1500,
  firebase: 2500,
};
const sloFor = (step) => SLO[step] ?? SLO[step.split('.')[0]] ?? SLO.default;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const pct = (arr, q) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor((q / 100) * arr.length))] : 0);

const steps = new Map(); // step -> { lat: number[], n, err, statuses }
const timeline = []; // per 10 s: vus, requests, errors
const integrity = { orders: 0, uniqueIds: new Set(), replayMismatch: 0, replays: 0, orderCapHit: false };
let sent = 0;
let stop = false;
let stopReason = '';
let win = { n: 0, err: 0, lat: [] };
let bucket = { n: 0, err: 0 };
const t0 = Date.now();
const elapsed = () => (Date.now() - t0) / 1000;
const TOTAL = MINUTES * 60;

/** Busy-day curve as a share of peak concurrency over the run (0..1). */
function shape(f) {
  const pts = [
    [0, 0.1],
    [0.1, 0.3],
    [0.25, 1],
    [0.45, 1],
    [0.6, 0.4],
    [0.7, 1],
    [0.8, 1],
    [0.8, 1.2],
    [0.87, 1.2],
    [0.87, 1],
    [0.9, 1],
    [1, 0.05],
  ];
  for (let i = 1; i < pts.length; i++)
    if (f <= pts[i][0]) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      return x1 === x0 ? y1 : y0 + ((y1 - y0) * (f - x0)) / (x1 - x0);
    }
  return 0.05;
}
const targetVus = () => (DRY ? PEAK : Math.max(1, Math.round(PEAK * shape(elapsed() / TOTAL))));

function record(step, ms, ok, status) {
  const s = steps.get(step) ?? { lat: [], n: 0, err: 0, statuses: {} };
  steps.set(step, s);
  s.lat.push(ms);
  s.n++;
  s.statuses[status] = (s.statuses[status] ?? 0) + 1;
  if (!ok) s.err++;
  win.n++;
  bucket.n++;
  win.lat.push(ms);
  if (!ok) {
    win.err++;
    bucket.err++;
  }
  if (++sent >= MAX_REQ && !stop) {
    stop = true;
    stopReason = `request budget reached (${MAX_REQ})`;
  }
}

/** One HTTP call. `ok` lists the statuses that count as success for this step. */
async function call(step, method, url, { headers = {}, body, ok = [200, 201, 204] } = {}) {
  const t = performance.now();
  let status = 0;
  let json = null;
  try {
    const res = await fetch(url, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    status = res.status;
    const text = await res.text();
    if (text && text[0] === '{') json = JSON.parse(text);
    return { status, json, res };
  } catch {
    status = 0;
    return { status, json, res: null };
  } finally {
    record(step, performance.now() - t, ok.includes(status), status);
  }
}

/** Wrap work that is not plain HTTP (Firebase) so it shares the same metrics. */
async function measure(step, fn) {
  const t = performance.now();
  let ok = true;
  try {
    await fn();
  } catch {
    ok = false;
  }
  record(step, performance.now() - t, ok, ok ? 200 : 0);
}

const think = (a, b) => sleep(rnd(a, b) * 1000 * THINK);
const keyHdr = (k) => ({ 'x-api-key': creds.keys[k] });
const outlet = () => pick(creds.outlets);
let menuCache = null;

async function getMenu(vu) {
  const r = await call('menu', 'GET', `${API}/v1/outlets/${vu.outlet}/menu`, { headers: keyHdr('pos') });
  if (r.json?.items?.length) menuCache = r.json.items.filter((i) => i.available);
  return menuCache ?? [];
}

async function placeOrder(vu, menu, channel, payMethods) {
  if (!menu.length) return null;
  if (integrity.orders >= MAX_ORDERS) {
    integrity.orderCapHit = true;
    return null;
  }
  integrity.orders++;
  const items = Array.from({ length: 1 + Math.floor(Math.random() * 4) }, () => ({
    itemId: pick(menu).id,
    qty: 1 + Math.floor(Math.random() * 2),
  }));
  const body = { channel, items, clientId: `lt-${RUN}-${vu.id}-${vu.seq++}` };
  const headers = { ...keyHdr('pos'), 'idempotency-key': `${body.clientId}-c` };
  const r = await call('order.create', 'POST', `${API}/v1/outlets/${vu.outlet}/orders`, { headers, body, ok: [201] });
  const o = r.json;
  if (r.status !== 201 || !o?.id) return null;
  integrity.uniqueIds.add(o.id);
  if (Math.random() < 0.05) {
    // A client retry must return the same order, never a second one.
    const again = await call('order.replay', 'POST', `${API}/v1/outlets/${vu.outlet}/orders`, { headers, body, ok: [200] });
    integrity.replays++;
    if (again.json?.id !== o.id) integrity.replayMismatch++;
  }
  if (Math.random() < 0.85) {
    await think(1, 3);
    await call('payment', 'POST', `${API}/v1/orders/${o.id}/payments`, {
      headers: { ...keyHdr('pos'), 'idempotency-key': `${body.clientId}-p` },
      body: { method: pick(payMethods), amount: o.totals.payable, reference: `r-${body.clientId}`.slice(0, 60) },
      ok: [201],
    });
  }
  return o;
}

const personas = {
  async customer(vu) {
    await call('storefront', 'GET', `${STORE}${pick(['/', '/styles.css', '/app.js', '/core.js'])}`);
    await think(2, 6);
    const menu = await getMenu(vu);
    await think(4, 12);
    const o = await placeOrder(vu, menu, 'take', ['upi_qr', 'card']);
    for (let i = 0, n = o ? 1 + Math.floor(Math.random() * 3) : 1; i < n; i++) {
      await think(3, 7);
      if (o) await call('order.status', 'GET', `${API}/v1/orders/${o.id}`, { headers: keyHdr('pos') });
      else await call('storefront', 'GET', `${STORE}/`);
    }
    await think(5, 15);
  },
  async staff(vu) {
    const menu = await getMenu(vu);
    await think(1, 3);
    await placeOrder(vu, menu, 'take', ['card', 'counter', 'upi_qr']);
    await think(2, 5);
    const ready = await call('orders.list', 'GET', `${API}/v1/outlets/${vu.outlet}/orders?status=ready&limit=10`, {
      headers: keyHdr('pos'),
    });
    const o = ready.json?.items?.[0];
    if (o)
      await call('order.complete', 'POST', `${API}/v1/orders/${o.id}/transition`, {
        headers: keyHdr('pos'),
        body: { to: 'completed' },
        ok: [200, 409],
      });
    await think(4, 10);
  },
  async kitchen(vu) {
    const board = await call('kitchen.board', 'GET', `${API}/v1/outlets/${vu.outlet}/kitchen`, { headers: keyHdr('kitchen') });
    for (const k of (board.json?.items ?? []).slice(0, 3)) {
      await think(1, 3);
      await call('kot.status', 'POST', `${API}/v1/kots/${k.id}/status`, {
        headers: keyHdr('kitchen'),
        body: { status: k.status === 'new' ? 'preparing' : 'ready' },
        ok: [200, 409],
      });
    }
    await think(3, 8);
  },
  async ayini(vu) {
    if (!AYINI) return sleep(5000);
    const base = `${AYINI}/v1/console`;
    if (!vu.token) {
      const r = await call('ayini.login', 'POST', `${base}/auth/login`, {
        body: { username: creds.analyst.user, password: creds.analyst.password },
      });
      vu.token = r.json?.token;
      if (!vu.token) return sleep(10_000);
    }
    const h = { authorization: `Bearer ${vu.token}` };
    const r = await call('ayini.overview', 'GET', `${base}/overview`, { headers: h });
    if (r.status === 401) vu.token = null;
    await think(3, 8);
    const list = await call('ayini.brands', 'GET', `${base}/brands`, { headers: h });
    const ids = (list.json?.brands ?? []).map((b) => b.id);
    await think(2, 6);
    if (ids.length) await call('ayini.brand', 'GET', `${base}/brands/${pick(ids)}`, { headers: h });
    await think(2, 6);
    if (ids.length > 1) await call('ayini.compare', 'GET', `${base}/compare?ids=${ids.slice(0, 3).join(',')}`, { headers: h });
    await think(2, 5);
    await call('ayini.alerts', 'GET', `${base}/alerts`, { headers: h });
    await think(4, 10);
  },
};

let fb = null;
personas.firebase = async (vu) => {
  if (!fb) return sleep(5000);
  await fb.iterate(vu, measure);
  await think(4, 10);
};

// 3 Firebase, 5 Ayini, 12 kitchen, 20 staff, 60 customers, interleaved so any prefix of VUs is a fair mix.
const personaOf = (i) => {
  const slot = (i * 37) % 100;
  return slot < 3 ? 'firebase' : slot < 8 ? 'ayini' : slot < 20 ? 'kitchen' : slot < 40 ? 'staff' : 'customer';
};

async function vuLoop(i) {
  const vu = { id: i, persona: personaOf(i), outlet: outlet(), seq: 0, token: null };
  await sleep(rnd(0, 3000));
  while (!stop && elapsed() < TOTAL) {
    if (i >= targetVus()) {
      await sleep(1000);
      continue;
    }
    try {
      await personas[vu.persona](vu);
    } catch (e) {
      record('vu.error', 0, false, 0);
      console.error('vu error', vu.persona, e?.message);
      await sleep(1000);
    }
  }
}

function report() {
  const out = { config: { users: PEAK, minutes: MINUTES, dry: DRY, maxRequests: MAX_REQ, maxOrders: MAX_ORDERS }, steps: {}, totals: {} };
  let n = 0;
  let err = 0;
  let s5 = 0;
  const fails = [];
  for (const [name, s] of [...steps].sort()) {
    const lat = s.lat.sort((a, b) => a - b);
    const p95 = Math.round(pct(lat, 95));
    const e5 = Object.entries(s.statuses).filter(([c]) => Number(c) >= 500 || c === '0').reduce((a, [, v]) => a + v, 0);
    n += s.n;
    err += s.err;
    s5 += e5;
    out.steps[name] = {
      n: s.n,
      err: s.err,
      p50: Math.round(pct(lat, 50)),
      p90: Math.round(pct(lat, 90)),
      p95,
      p99: Math.round(pct(lat, 99)),
      max: Math.round(lat.at(-1) ?? 0),
      statuses: s.statuses,
      sloMs: sloFor(name),
    };
    if (!DRY && name !== 'vu.error' && s.n >= 5 && p95 > sloFor(name)) fails.push(`${name} p95 ${p95} ms > ${sloFor(name)} ms`);
  }
  const errPct = n ? (err / n) * 100 : 0;
  if (errPct > 1) fails.push(`error rate ${errPct.toFixed(2)}% > 1%`);
  if (s5) fails.push(`${s5} server/network errors`);
  if (integrity.replayMismatch) fails.push(`${integrity.replayMismatch} idempotent replays returned a different order`);
  if (stopReason.startsWith('aborted')) fails.push(stopReason);
  out.totals = {
    requests: n,
    errors: err,
    errorPct: Number(errPct.toFixed(2)),
    serverErrors: s5,
    rps: Number((n / Math.max(1, elapsed())).toFixed(1)),
    seconds: Math.round(elapsed()),
    ordersCreated: integrity.uniqueIds.size,
    orderCapHit: integrity.orderCapHit,
    replays: integrity.replays,
    stopReason: stopReason || 'completed',
  };
  out.timeline = timeline;
  out.failures = fails;
  out.pass = fails.length === 0;
  return out;
}

function markdown(r) {
  const rows = Object.entries(r.steps)
    .map(([k, v]) => `| ${k} | ${v.n} | ${v.err} | ${v.p50} | ${v.p95} | ${v.p99} | ${v.max} | ${v.sloMs} | ${v.p95 > v.sloMs && v.n >= 5 ? '❌' : '✅'} |`)
    .join('\n');
  const t = r.totals;
  return `# Busy-day load test — ${r.pass ? 'PASS ✅' : 'FAIL ❌'}\n\n${r.config.users} peak users, ${r.config.minutes} min${r.config.dry ? ' (dry run)' : ''}. ${t.requests} requests, ${t.rps} req/s, ${t.errors} errors (${t.errorPct}%), ${t.ordersCreated} orders created${t.orderCapHit ? ' (order cap reached, later traffic was read-only)' : ''}, ${t.replays} idempotent replays. Ended: ${t.stopReason}.\n\n| Step | Requests | Errors | p50 ms | p95 ms | p99 ms | max ms | SLO p95 | |\n|---|---|---|---|---|---|---|---|---|\n${rows}\n${r.failures.length ? `\n**Failures**\n${r.failures.map((f) => `- ${f}`).join('\n')}\n` : ''}`;
}

const ticker = setInterval(() => {
  const lat = [...win.lat].sort((a, b) => a - b);
  const errPct = win.n ? (win.err / win.n) * 100 : 0;
  console.log(
    `t=${Math.round(elapsed())}s vus=${targetVus()} req=${sent} win:${win.n} p95=${Math.round(pct(lat, 95))}ms err=${errPct.toFixed(1)}%`,
  );
  if (win.n >= 50 && errPct > 5) {
    badWindows++;
    if (badWindows >= 2 && !stop) {
      stop = true;
      stopReason = `aborted: error rate ${errPct.toFixed(1)}% for 60 s`;
    }
  } else badWindows = 0;
  win = { n: 0, err: 0, lat: [] };
}, 30_000);
let badWindows = 0;
const tl = setInterval(() => {
  timeline.push({ t: Math.round(elapsed()), vus: targetVus(), requests: bucket.n, errors: bucket.err });
  bucket = { n: 0, err: 0 };
}, 10_000);

if (process.env.FIREBASE_SERVICE_ACCOUNT && !argv.includes('--no-firebase')) {
  try {
    fb = await (await import('./firebase.mjs')).init();
  } catch (e) {
    console.error('Firebase persona disabled:', e?.message);
  }
}
console.log(`busy-day: peak ${PEAK} users, ${MINUTES} min, budgets ${MAX_REQ} requests / ${MAX_ORDERS} orders${fb ? ', firebase on' : ''}`);
await Promise.all(Array.from({ length: Math.ceil(PEAK * 1.2) }, (_, i) => vuLoop(i)));
clearInterval(ticker);
clearInterval(tl);
if (fb) await fb.cleanup().catch((e) => console.error('firebase cleanup:', e?.message));
const result = report();
fs.mkdirSync(OUT.replace(/[^/\\]+$/, '') || '.', { recursive: true });
fs.writeFileSync(`${OUT}.json`, JSON.stringify(result, null, 2));
const md = markdown(result);
fs.writeFileSync(`${OUT}.md`, md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
console.log(md);
process.exit(result.pass ? 0 : 1);
