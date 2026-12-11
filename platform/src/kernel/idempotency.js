import { AppError, conflict, unprocessable } from './errors.js';
import { canonical, sha256Hex, toIso } from './util.js';

const STALE_MS = 120_000;

/**
 * Run `handler` at most once per (tenant, scope, key). A replay with the same payload returns the stored
 * response; the same key with a different payload is rejected.
 *
 * @template T
 * @param {import('./db.js').Db} db
 * @param {import('../iam/rbac.js').Ctx} ctx
 * @param {string} scope @param {string} key @param {unknown} payload
 * @param {() => Promise<T>} handler
 * @returns {Promise<{ replayed: boolean, result: T }>}
 */
export async function idempotent(db, ctx, scope, key, payload, handler) {
  if (typeof key !== 'string' || key.length < 8 || key.length > 80)
    throw new AppError('validation_failed', 400, 'Idempotency key must be 8-80 characters');
  const hash = await sha256Hex(canonical(payload));
  const now = ctx.now();
  const claim = await db.run(
    "INSERT INTO idempotency_keys (tenant_id, scope, key, request_hash, status, created_at) VALUES (?, ?, ?, ?, 'in_progress', ?) ON CONFLICT DO NOTHING",
    [ctx.tenantId, scope, key, hash, toIso(now)],
  );
  if (claim.changes !== 1) {
    const row = await db.first('SELECT * FROM idempotency_keys WHERE tenant_id = ? AND scope = ? AND key = ?', [
      ctx.tenantId,
      scope,
      key,
    ]);
    if (row.request_hash !== hash)
      throw unprocessable('Idempotency key was already used with a different request', { key });
    if (row.status === 'done') return { replayed: true, result: JSON.parse(row.response ?? 'null') };
    if (now - Date.parse(row.created_at) < STALE_MS)
      throw conflict('A request with this idempotency key is still in progress', { key });
    const take = await db.run(
      "UPDATE idempotency_keys SET created_at = ? WHERE tenant_id = ? AND scope = ? AND key = ? AND status = 'in_progress' AND created_at = ?",
      [toIso(now), ctx.tenantId, scope, key, row.created_at],
    );
    if (take.changes !== 1) throw conflict('A request with this idempotency key is still in progress', { key });
  }
  try {
    const result = await handler();
    await db.run(
      "UPDATE idempotency_keys SET status = 'done', response = ? WHERE tenant_id = ? AND scope = ? AND key = ?",
      [JSON.stringify(result ?? null), ctx.tenantId, scope, key],
    );
    return { replayed: false, result };
  } catch (e) {
    await db.run('DELETE FROM idempotency_keys WHERE tenant_id = ? AND scope = ? AND key = ? AND status = ?', [
      ctx.tenantId,
      scope,
      key,
      'in_progress',
    ]);
    throw e;
  }
}
