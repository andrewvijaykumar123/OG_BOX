import { rateLimited } from './errors.js';

/**
 * Fixed-window counter in the `rate_limits` table. Used for API throttling and brute-force protection.
 * The bucket string should include the tenant (or IP) and the action, e.g. `api:T1:key_ab12`.
 */
export class RateLimiter {
  /** @param {import('./db.js').Db} db @param {() => number} [now] */
  constructor(db, now = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Count a hit; throws a 429 once `limit` is exceeded within `windowSec`. Returns remaining hits. */
  async hit(bucket, limit, windowSec) {
    const window = Math.floor(this.now() / (windowSec * 1000));
    const expiresAt = (window + 2) * windowSec * 1000;
    const row = await this.db.first(
      'INSERT INTO rate_limits (bucket, window, count, expires_at) VALUES (?, ?, 1, ?) ON CONFLICT (bucket, window) DO UPDATE SET count = count + 1, expires_at = excluded.expires_at RETURNING count',
      [bucket, window, expiresAt],
    );
    if (row.count > limit) throw rateLimited(Math.max(1, windowSec - Math.floor((this.now() / 1000) % windowSec)));
    return limit - row.count;
  }

  /** Current count without incrementing (used to check lock-outs before verifying credentials). */
  async peek(bucket, windowSec) {
    const row = await this.db.first('SELECT count FROM rate_limits WHERE bucket = ? AND window = ?', [
      bucket,
      Math.floor(this.now() / (windowSec * 1000)),
    ]);
    return row?.count ?? 0;
  }

  /** Remove windows older than `keepWindows` to keep the table small (run from a scheduled job). */
  async purge(windowSec, keepWindows = 2) {
    const cutoff = Math.floor(this.now() / (windowSec * 1000)) - keepWindows;
    const now = this.now();
    const r = await this.db.run(
      'DELETE FROM rate_limits WHERE (expires_at > 0 AND expires_at < ?) OR (expires_at = 0 AND window < ?)',
      [now, cutoff],
    );
    return r.changes;
  }
}
