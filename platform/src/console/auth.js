import { forbidden, unauthorized } from '../kernel/errors.js';
import { newId, newSecret, safeEqual, sha256Hex, toIso } from '../kernel/util.js';
import { verifyTotp } from '../iam/mfa.js';

export const IDLE_MS = 30 * 60_000;
export const ABSOLUTE_MS = 8 * 3_600_000;
// Cloudflare Workers caps PBKDF2 at 100,000 iterations, so brute-force resistance also relies on lock-outs and rate limits.
export const PBKDF2_ITERATIONS = 100_000;

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Derive the stored form of a password. Used by `scripts/console-admin.js`; the clear password is never stored. */
export async function hashPassword(password, saltB64, iter = PBKDF2_ITERATIONS) {
  const salt = saltB64 ? unb64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
  return { salt: b64(salt), hash: b64(new Uint8Array(bits)), iter };
}

/**
 * Super-admin authentication for the Ayini console. A single operator account is configured through the
 * `CONSOLE_ADMIN` secret (salted PBKDF2 hash, optional TOTP secret). Sessions are random bearer tokens stored only as
 * SHA-256 hashes, with an idle and an absolute lifetime, and every sign-in and action lands in a hash-chained audit log.
 */
export class ConsoleAuth {
  /** @param {any} db @param {any} limiter @param {() => number} now @param {{ u: string, salt: string, hash: string, iter?: number, totp?: string } | null} admin */
  constructor(db, limiter, now, admin) {
    this.db = db;
    this.limiter = limiter;
    this.now = now;
    this.admin = admin;
  }

  get enabled() {
    return !!this.admin;
  }

  async login({ username, password, code }, ip) {
    if (!this.admin) throw forbidden('The Ayini console is not configured');
    await this.limiter.hit(`console:ip:${ip}`, 20, 900);
    const lock = 'console:acct';
    if ((await this.limiter.peek(lock, 900)) >= 5) {
      await this.audit('system', 'login.locked', null, {}, ip);
      throw forbidden('Too many failed attempts; try again in a few minutes');
    }
    const { hash } = await hashPassword(
      String(password ?? '').slice(0, 200),
      this.admin.salt,
      this.admin.iter ?? PBKDF2_ITERATIONS,
    );
    const ok = safeEqual(hash, this.admin.hash) && safeEqual(String(username ?? ''), this.admin.u);
    const fail = async (why) => {
      await this.limiter.hit(lock, 1_000_000, 900);
      await this.audit(String(username ?? '?').slice(0, 40), 'login.failed', null, { why }, ip);
      throw unauthorized('Invalid credentials');
    };
    if (!ok) return fail('password');
    if (this.admin.totp) {
      if (!code) return { mfaRequired: true };
      if (!(await verifyTotp(this.admin.totp, code, this.now()))) return fail('mfa');
    }
    const token = newSecret(32);
    const id = newId('CSS', 10);
    const t = this.now();
    await this.db.run(
      'INSERT INTO console_sessions (id, token_hash, actor, ip, created_at, last_seen, expires_at) VALUES (?,?,?,?,?,?,?)',
      [id, await sha256Hex(token), this.admin.u, ip, toIso(t), toIso(t), toIso(t + ABSOLUTE_MS)],
    );
    await this.audit(this.admin.u, 'login', null, { mfa: !!this.admin.totp }, ip);
    return {
      token,
      expiresAt: toIso(t + ABSOLUTE_MS),
      idleMinutes: IDLE_MS / 60_000,
      actor: this.admin.u,
      mfa: !!this.admin.totp,
    };
  }

  async authenticate(token) {
    if (!this.admin || !token) throw unauthorized();
    const s = await this.db.first('SELECT * FROM console_sessions WHERE token_hash = ?', [await sha256Hex(token)]);
    const t = this.now();
    if (!s || s.revoked || Date.parse(s.expires_at) < t || t - Date.parse(s.last_seen) > IDLE_MS)
      throw unauthorized('Session expired');
    if (t - Date.parse(s.last_seen) > 60_000)
      await this.db.run('UPDATE console_sessions SET last_seen = ? WHERE id = ?', [toIso(t), s.id]);
    return { id: s.id, actor: s.actor };
  }

  /** Step-up check for consequential actions: the password again, plus a TOTP code when MFA is on. */
  async confirm({ password, code }, ip) {
    const lock = 'console:acct';
    if ((await this.limiter.peek(lock, 900)) >= 5)
      throw forbidden('Too many failed attempts; try again in a few minutes');
    const { hash } = await hashPassword(
      String(password ?? '').slice(0, 200),
      this.admin.salt,
      this.admin.iter ?? PBKDF2_ITERATIONS,
    );
    const ok =
      safeEqual(hash, this.admin.hash) && (!this.admin.totp || (await verifyTotp(this.admin.totp, code, this.now())));
    if (!ok) {
      await this.limiter.hit(lock, 1_000_000, 900);
      await this.audit(this.admin.u, 'confirm.failed', null, {}, ip);
      throw forbidden('Confirmation failed');
    }
  }

  async logout(session, ip) {
    await this.db.run('UPDATE console_sessions SET revoked = 1 WHERE id = ?', [session.id]);
    await this.audit(session.actor, 'logout', null, {}, ip);
  }

  /** Append to the hash-chained audit log (each row's checksum covers the previous one). */
  async audit(actor, action, target, detail = {}, ip = null) {
    const prev = (await this.db.first('SELECT checksum FROM console_audit ORDER BY seq DESC LIMIT 1'))?.checksum ?? '';
    const ts = toIso(this.now());
    const d = JSON.stringify(detail);
    const checksum = await sha256Hex([prev, ts, actor, action, target ?? '', d].join('|'));
    await this.db.run(
      'INSERT INTO console_audit (ts, actor, action, target, detail, ip, checksum) VALUES (?,?,?,?,?,?,?)',
      [ts, actor, action, target, d, ip, checksum],
    );
  }

  async auditList({ limit = 100, before } = /** @type {any} */ ({})) {
    const rows = await this.db.all(
      `SELECT seq, ts, actor, action, target, detail, ip FROM console_audit ${before ? 'WHERE seq < ?' : ''} ORDER BY seq DESC LIMIT ?`,
      before ? [Number(before), Math.min(500, limit)] : [Math.min(500, limit)],
    );
    return rows.map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
  }

  /** Recompute the chain; returns the first broken sequence number or null. */
  async verifyAudit() {
    let prev = '';
    for (const r of await this.db.all('SELECT * FROM console_audit ORDER BY seq')) {
      const sum = await sha256Hex([prev, r.ts, r.actor, r.action, r.target ?? '', r.detail].join('|'));
      if (sum !== r.checksum) return r.seq;
      prev = r.checksum;
    }
    return null;
  }
}
