import { NodeDb } from '../src/kernel/db-node.js';
import { migrate } from '../src/kernel/migrate.js';
import { MIGRATIONS } from '../src/migrations/index.js';
import { Repo } from '../src/kernel/repo.js';
import { EventBus } from '../src/kernel/events.js';
import { makeCtx } from '../src/iam/rbac.js';

/** Fresh database (in-memory unless `file` is given) with a controllable clock. */
/** @param {{ file?: string, realClock?: boolean }} [opts] */
export async function world({ file, realClock = false } = {}) {
  const clock = { t: realClock ? Date.now() : Date.UTC(2026, 11, 7, 6, 30) }; // default: 2026-12-07 12:00 IST
  const now = realClock ? () => Date.now() : () => clock.t;
  const db = new NodeDb(file);
  await migrate(db, MIGRATIONS);
  const repo = new Repo(db);
  const bus = new EventBus(db, { now });
  const tick = (ms) => {
    clock.t += ms;
  };
  /** @param {string} tenantId @param {string} role @param {string[]|'*'} outlets @param {string} [id] */
  const ctx = (tenantId, role, outlets = '*', id = `${role}-${tenantId}`) =>
    makeCtx({
      tenantId,
      actor: { id, role, outlets },
      now,
      requestId: `REQ-${Math.random().toString(36).slice(2, 8)}`,
    });
  return { db, repo, bus, clock, now, tick, ctx };
}
