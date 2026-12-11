import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world } from '../helpers.js';
import { NodeDb } from '../../src/kernel/db-node.js';
import { migrate } from '../../src/kernel/migrate.js';
import { MIGRATIONS } from '../../src/migrations/index.js';
import { idempotent } from '../../src/kernel/idempotency.js';
import { can, permits, permissionsFor, requirePerm } from '../../src/iam/rbac.js';
import { MAX_ATTEMPTS } from '../../src/kernel/events.js';

test('migrations apply from clean, are idempotent, and upgrade from the first schema', async () => {
  const db = new NodeDb();
  assert.deepEqual(await migrate(db, MIGRATIONS.slice(0, 1)), ['0001_foundation']);
  await db.run(
    "INSERT INTO entities (tenant_id, kind, id, data, created_at, updated_at) VALUES ('t','brand','B1','{}','x','x')",
  );
  assert.deepEqual(await migrate(db, MIGRATIONS), [
    '0002_rate_limits_and_search',
    '0003_console',
    '0004_control',
    '0005_security',
    '0006_indexes_and_cleanup',
  ]);
  assert.deepEqual(await migrate(db, MIGRATIONS), []);
  assert.equal((await db.first('SELECT COUNT(*) n FROM entities')).n, 1);
  // every statement except ALTER TABLE ... ADD COLUMN is IF NOT EXISTS, so replaying SQL directly is harmless too
  for (const m of MIGRATIONS) for (const s of m.statements) if (!/^ALTER TABLE/.test(s)) await db.run(s);
  const bad = [{ ...MIGRATIONS[0], statements: [...MIGRATIONS[0].statements, 'SELECT 1'] }];
  await assert.rejects(migrate(db, bad), /modified after being applied/);
});

test('tenant isolation: another tenant can never read, list, count or update', async () => {
  const w = await world();
  const a = w.ctx('A', 'owner');
  const b = w.ctx('B', 'owner');
  const tx = w.repo.tx(a);
  const o = tx.insert('outlet', { name: 'A1', status: 'active' }, { id: 'OUT-A1' });
  await tx.commit();
  assert.equal(await w.repo.get(b, 'outlet', 'OUT-A1'), null);
  assert.equal((await w.repo.list(b, 'outlet')).items.length, 0);
  assert.equal(await w.repo.count(b, 'outlet'), 0);
  assert.throws(() => w.repo.tx(b).update(o, { name: 'hacked' }), /Cross-tenant/);
  assert.equal((await w.repo.require(a, 'outlet', 'OUT-A1')).data.name, 'A1');
});

test('outlet scoping filters reads and blocks writes outside scope', async () => {
  const w = await world();
  const owner = w.ctx('A', 'owner');
  const tx = w.repo.tx(owner);
  tx.insert('table', { code: 'T1', status: 'free' }, { id: 'TB1', outletId: 'O1' });
  tx.insert('table', { code: 'T2', status: 'free' }, { id: 'TB2', outletId: 'O2' });
  await tx.commit();
  const cashier = w.ctx('A', 'cashier', ['O1']);
  assert.deepEqual(
    (await w.repo.list(cashier, 'table')).items.map((x) => x.id),
    ['TB1'],
  );
  assert.equal(await w.repo.get(cashier, 'table', 'TB2'), null);
  await assert.rejects(w.repo.list(cashier, 'table', { outletId: 'O2' }), /Outlet not in scope/);
  assert.throws(() => w.repo.tx(cashier).insert('table', { code: 'X' }, { outletId: 'O2' }), /Outlet not in scope/);
  const none = w.ctx('A', 'cashier', []);
  assert.equal((await w.repo.list(none, 'table')).items.length, 0);
});

test('filters only allow indexed fields (no SQL injection through keys)', async () => {
  const w = await world();
  const c = w.ctx('A', 'owner');
  await assert.rejects(
    w.repo.list(c, 'table', { outletId: 'O1', where: { "status') OR 1=1 --": 'x' } }),
    /Cannot filter/,
  );
  await assert.rejects(w.repo.list(c, 'table', { outletId: 'O1', where: { secretField: 'x' } }), /Cannot filter/);
});

test('optimistic concurrency: stale versions conflict and roll back the whole batch', async () => {
  const w = await world();
  const c = w.ctx('A', 'owner');
  const t0 = w.repo.tx(c);
  t0.insert('table', { code: 'T1', status: 'free' }, { id: 'TB1', outletId: 'O1' });
  await t0.commit();
  const e = await w.repo.require(c, 'table', 'TB1');
  const t1 = w.repo.tx(c);
  t1.update(e, { status: 'busy' }, { audit: 'table.update' });
  await t1.commit();
  const t2 = w.repo.tx(c);
  t2.insert('table', { code: 'T9', status: 'free' }, { id: 'TB9', outletId: 'O1' });
  t2.update(e, { status: 'free' }); // stale version
  await assert.rejects(t2.commit(), (err) => err.code === 'conflict');
  assert.equal(await w.repo.get(c, 'table', 'TB9'), null, 'insert in the same batch was rolled back');
  assert.equal((await w.repo.require(c, 'table', 'TB1')).data.status, 'busy');
});

test('unique keys prevent duplicates', async () => {
  const w = await world();
  const c = w.ctx('A', 'owner');
  const t1 = w.repo.tx(c);
  t1.insert('invoice', { number: 'INV1' }, { id: 'I1', outletId: 'O1', unique: [['invoice-no', 'O1:2026-27:1']] });
  await t1.commit();
  const t2 = w.repo.tx(c);
  t2.insert('invoice', { number: 'INV1' }, { id: 'I2', outletId: 'O1', unique: [['invoice-no', 'O1:2026-27:1']] });
  await assert.rejects(t2.commit(), (err) => err.code === 'conflict');
});

test('cursor pagination walks every row exactly once', async () => {
  const w = await world();
  const c = w.ctx('A', 'owner');
  for (let i = 0; i < 7; i++) {
    const t = w.repo.tx(c);
    t.insert('table', { code: `T${i}`, status: 'free' }, { id: `TB${i}`, outletId: 'O1' });
    await t.commit();
    w.tick(1000);
  }
  const seen = [];
  let cursor;
  do {
    const p = await w.repo.list(c, 'table', { outletId: 'O1', limit: 3, cursor });
    seen.push(...p.items.map((x) => x.id));
    cursor = p.nextCursor ?? undefined;
  } while (cursor);
  assert.deepEqual(seen, ['TB6', 'TB5', 'TB4', 'TB3', 'TB2', 'TB1', 'TB0']);
});

test('audit log is immutable, tamper evident and records before/after', async () => {
  const w = await world();
  const c = w.ctx('A', 'manager', '*', 'u-1');
  const t = w.repo.tx(c);
  const e = t.insert('table', { code: 'T1', status: 'free' }, { id: 'TB1', outletId: 'O1', audit: 'table.create' });
  await t.commit();
  const t2 = w.repo.tx(c);
  t2.update(e, { status: 'busy' }, { audit: 'table.update' });
  await t2.commit();
  const log = await w.repo.auditFor(c, { kind: 'table', id: 'TB1' });
  assert.equal(log.length, 2);
  assert.deepEqual([log[1].before.status, log[1].after.status, log[1].actor_id], ['free', 'busy', 'u-1']);
  await assert.rejects(w.db.run("UPDATE audit_log SET action = 'x'"), /immutable/);
  await assert.rejects(w.db.run('DELETE FROM audit_log'), /immutable/);
  assert.deepEqual(await w.repo.verifyAudit(c), []);
});

test('ledger is append-only and balances sum per subject', async () => {
  const w = await world();
  const c = w.ctx('A', 'owner');
  const t = w.repo.tx(c);
  t.ledger('stock', { outletId: 'O1', subject: 'ING1', qty: 5000, amount: 25000 });
  t.ledger('stock', { outletId: 'O1', subject: 'ING1', qty: -2000, amount: -10000 });
  await t.commit();
  assert.deepEqual(await w.repo.ledgerBalance(c, 'stock', 'ING1', { outletId: 'O1' }), { qty: 3000, amount: 15000 });
  await assert.rejects(w.db.run('DELETE FROM ledger'), /append-only/);
  assert.deepEqual(await w.repo.ledgerBalance(w.ctx('B', 'owner'), 'stock', 'ING1'), { qty: 0, amount: 0 });
});

test('idempotency replays the first result and rejects payload drift', async () => {
  const w = await world();
  const c = w.ctx('A', 'cashier');
  let runs = 0;
  const run = (payload) => idempotent(w.db, c, 'order.create', 'key-12345678', payload, async () => ({ n: ++runs }));
  assert.deepEqual(await run({ a: 1 }), { replayed: false, result: { n: 1 } });
  assert.deepEqual(await run({ a: 1 }), { replayed: true, result: { n: 1 } });
  await assert.rejects(run({ a: 2 }), /different request/);
  assert.equal(runs, 1);
  await assert.rejects(
    idempotent(w.db, c, 's', 'k', {}, async () => 1),
    /8-80/,
  );
  // failed handlers release the key so the client can retry
  await assert.rejects(
    idempotent(w.db, c, 's', 'fail-1234567', {}, async () => {
      throw new Error('boom');
    }),
  );
  assert.equal((await idempotent(w.db, c, 's', 'fail-1234567', {}, async () => 7)).result, 7);
  // another tenant may reuse the same key independently
  const b = w.ctx('B', 'cashier');
  assert.equal((await idempotent(w.db, b, 'order.create', 'key-12345678', { a: 1 }, async () => 'b')).result, 'b');
});

test('outbox retries with backoff and dead-letters after the max attempts, then replays', async () => {
  const w = await world();
  const c = w.ctx('A', 'owner');
  const t = w.repo.tx(c);
  t.event('order.created', { orderId: 'O1' }, 'OUT1');
  await t.commit();
  let fail = true;
  const seen = [];
  w.bus.on('order.created', async (e) => {
    if (fail) throw new Error('downstream down');
    seen.push(e.payload.orderId);
  });
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    await w.bus.drain();
    w.tick(2 * 3_600_000);
  }
  const dead = await w.bus.deadLetters(c);
  assert.equal(dead.length, 1);
  assert.match(dead[0].lastError, /downstream down/);
  assert.equal((await w.bus.deadLetters(w.ctx('B', 'owner'))).length, 0);
  fail = false;
  assert.equal(await w.bus.replay(c, dead[0].id), true);
  assert.equal((await w.bus.drain()).delivered, 1);
  assert.deepEqual(seen, ['O1']);
});

test('RBAC: wildcard matching, per-user denies/grants, outlet scope', () => {
  assert.equal(permits(['orders.*'], 'orders.create'), true);
  assert.equal(permits(['*'], 'anything.at.all'), true);
  assert.equal(permits(['orders.read'], 'orders.create'), false);
  assert.equal(permissionsFor('cashier', { denies: ['void.request'] }).has('void.request'), false);
  assert.equal(permissionsFor('kitchen', { grants: ['inventory.count'] }).has('inventory.count'), true);
  const w = { ctx: null };
  void w;
});

test('requirePerm enforces permission and outlet scope', async () => {
  const w = await world();
  const cashier = w.ctx('A', 'cashier', ['O1']);
  assert.doesNotThrow(() => requirePerm(cashier, 'orders.create', 'O1'));
  assert.throws(() => requirePerm(cashier, 'orders.create', 'O2'), /Outlet not in scope/);
  assert.throws(() => requirePerm(cashier, 'refund.approve', 'O1'), /Missing permission/);
  assert.equal(can(w.ctx('A', 'rider', ['O1']), 'orders.create'), false);
  assert.equal(can(w.ctx('A', 'owner'), 'refund.approve', 'ANY'), true);
});
