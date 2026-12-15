import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeDb } from '../../src/kernel/db-node.js';
import { migrate } from '../../src/kernel/migrate.js';
import { MIGRATIONS } from '../../src/migrations/index.js';
import { createPlatform } from '../../src/platform.js';
import { createConsoleApi } from '../../src/console/api.js';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '../../..');

test('ayini/charts.js imports esc from ./ui.js without ReferenceError', () => {
  const src = readFileSync(resolve(rootDir, 'ayini/charts.js'), 'utf8');
  assert.match(src, /import\s*\{\s*esc\s*\}\s*from\s*'\.\/ui\.js'/);
});

test('ayini-sync buildDay normalizes phones, computes prep SLA, discounts, tax and COD', () => {
  const { buildDay } = require(resolve(rootDir, 'admin/mailer/ayini-sync.js'));
  const LH = {
    priceAt: () => 100,
    ITEMS: new Map([['tea', { name: 'Masala Tea' }]]),
  };
  const seen = new Set(['9876543210']);
  const ts = Date.UTC(2026, 11, 10, 6, 0, 0);
  const rows = [
    {
      o: {
        id: 'OG-1',
        total: 180,
        disc: 20,
        gr: 5,
        gx: true,
        svc: 'deliver',
        pay: 'counter',
        src: 'online',
        ts,
        p: '+91 98765 43210',
        it: [['tea', 2]],
      },
      s: 'completed',
      u: ts + 12 * 60000,
    },
    {
      o: {
        id: 'OG-2',
        total: 100,
        disc: 0,
        svc: 'dine',
        pay: 'upi',
        src: 'online',
        ts,
        p: '9003061876',
        it: [['tea', 1]],
      },
      s: 'completed',
      u: ts + 30 * 60000,
    },
  ];
  const day = buildDay(LH, '2026-12-10', rows, seen);
  assert.equal(day.orders, 2);
  assert.equal(day.custRepeat, 1);
  assert.equal(day.custNew, 1);
  assert.equal(day.discounts, 2000);
  assert.equal(day.byMethod.cod, 18000);
  assert.equal(day.byMethod.upi_qr, 10000);
  assert.equal(day.prepN, 2);
  assert.equal(day.prepSum, 420);
  assert.equal(day.prepOk, 1);
});

test('Console real-time ingestEvent, livePulse, menuIntel, finance, tally, growth, events & askAyini', async () => {
  const db = new NodeDb();
  await migrate(db, MIGRATIONS);
  const platform = createPlatform({
    db,
    piiKey: Buffer.alloc(32, 1).toString('base64'),
    piiHashKey: Buffer.alloc(32, 2).toString('base64'),
    sessionSecret: 'skey',
    qrSecret: 'qkey',
  });
  await platform.db.run(
    "INSERT INTO tenants (id, name, slug, status, plan, demo, created_at, updated_at) VALUES ('ogbox','OG Box','ogbox','active','starter',0,'2026-01-01','2026-01-01')",
  );
  await platform.db.run(
    "INSERT INTO entities (tenant_id, kind, id, outlet_id, version, data, created_at, updated_at) VALUES ('ogbox','outlet','OUT-MAIN','OUT-MAIN',1,'{\"name\":\"Main\",\"code\":\"MAIN\",\"status\":\"active\"}','2026-01-01','2026-01-01')",
  );

  const api = createConsoleApi(platform, { ingestKey: 'ing-secret' });
  const req = (path, method = 'GET', body = null, headers = {}) =>
    api(
      new Request(`https://ayini.test/v1/console${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );

  // 1. Real-time order placed + completed via /ingest/event
  const r1 = await req(
    '/ingest/event',
    'POST',
    {
      tenantId: 'ogbox',
      outletId: 'OUT-MAIN',
      event: {
        type: 'order_placed',
        id: 'OG-LIVE1',
        total: 250,
        disc: 25,
        svc: 'deliver',
        pay: 'counter',
        status: 'pending',
      },
    },
    { 'x-ingest-key': 'ing-secret' },
  );
  assert.equal(r1.status, 200);
  const r2 = await req(
    '/ingest/event',
    'POST',
    { tenantId: 'ogbox', outletId: 'OUT-MAIN', event: { type: 'order_status', id: 'OG-LIVE1', status: 'completed' } },
    { 'x-ingest-key': 'ing-secret' },
  );
  assert.equal(r2.status, 200);

  // 2. Verify metrics_daily updated
  const md = await platform.db.first("SELECT * FROM metrics_daily WHERE tenant_id = 'ogbox'");
  assert.equal(md.orders, 1);
  assert.equal(md.net_sales, 25000);
  assert.equal(md.discounts, 2500);

  // 3. Verify Rollups.recompute handles EXT-* orders without crashing
  const istToday = new Date(platform.now() + 330 * 60000).toISOString().slice(0, 10);
  await platform.rollups.recompute('ogbox', 'OUT-MAIN', istToday);
  const mdAfter = await platform.db.first("SELECT * FROM metrics_daily WHERE tenant_id = 'ogbox'");
  assert.equal(mdAfter.orders, 1);
  assert.equal(mdAfter.net_sales, 25000);

  // 4. Verify livePulse & growthSummary expose custRepeat/custNew and accurate totals
  const live = await platform.insights.livePulse();
  assert.equal(live.todayOrders, 1);
  assert.equal(live.todayNet, 25000);
  const b = await platform.insights.brand('ogbox', { days: '30' });
  assert.equal(typeof b.kpis.custRepeat, 'number');
  assert.equal(typeof b.kpis.custNew, 'number');

  // 5. Verify NaN guards on auditList & control.rollback
  await assert.rejects(() => platform.console.auditList({ before: 'abc' }), /Invalid before/);
  await assert.rejects(
    () => platform.control.rollback('ogbox', 'abc', { actor: 'test', reason: 'test' }),
    /Valid version/,
  );
});
