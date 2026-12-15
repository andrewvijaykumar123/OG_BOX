import { forbidden, unauthorized, validation } from '../kernel/errors.js';
import { newId, newSecret, safeEqual, sha256Hex, toIso } from '../kernel/util.js';
import { consumeTotp } from '../iam/mfa.js';
import { securityEvent } from '../kernel/security.js';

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
  /** @param {any} db @param {any} limiter @param {() => number} now @param {{ u: string, salt: string, hash: string, iter?: number, totp?: string } | null} admin @param {{ requireOwnerMfa?: boolean, onSecurity?: (l: any) => void }} [opts] */
  constructor(db, limiter, now, admin, opts = {}) {
    this.db = db;
    this._auditQueue = Promise.resolve();
    this.limiter = limiter;
    this.now = now;
    this.admin = admin;
    this.opts = opts;
  }

  get enabled() {
    return !!this.admin;
  }

  /** The break-glass account from the secret, or an operator stored in `console_users`. */
  async #principal(username) {
    if (this.admin && safeEqual(username, this.admin.u)) return { ...this.admin, role: 'owner', userId: null };
    if (!username) return null;
    const u = await this.db.first('SELECT * FROM console_users WHERE username = ? AND active = 1', [username]);
    return u
      ? { u: u.username, salt: u.salt, hash: u.hash, iter: u.iter, totp: u.totp, role: u.role, userId: u.id }
      : null;
  }

  async login({ username, password, code }, ip) {
    if (!this.admin) throw forbidden('The Ayini console is not configured');
    await this.limiter.hit(`console:ip:${ip}`, 20, 900);
    const uname = String(username ?? '')
      .trim()
      .slice(0, 40);
    const lock = `console:acct:${uname.toLowerCase()}:${ip || 'noip'}`;
    if ((await this.limiter.peek(lock, 900)) >= 5) {
      await this.audit('system', 'login.locked', null, { user: uname }, ip);
      throw forbidden('Too many failed attempts; try again in a few minutes');
    }
    const who = await this.#principal(uname);
    const ref = who ?? this.admin; // unknown users still pay for a hash, so timing does not reveal them
    const { hash } = await hashPassword(String(password ?? '').slice(0, 200), ref.salt, ref.iter ?? PBKDF2_ITERATIONS);
    const ok = !!who && safeEqual(hash, who.hash);
    const fail = async (why) => {
      await this.limiter.hit(lock, 1_000_000, 900);
      await this.audit(uname.slice(0, 40) || '?', 'login.failed', null, { why }, ip);
      securityEvent(this.opts.onSecurity, why === 'mfa' ? 'console.mfa_failed' : 'console.login_failed', {
        actorId: uname.slice(0, 40),
        ip,
        reason: why,
      });
      throw unauthorized('Invalid credentials');
    };
    if (!ok || !who) return fail('password');
    if (this.opts.requireOwnerMfa && who.role === 'owner' && !who.totp) {
      await this.audit(who.u, 'login.refused', null, { why: 'owner_mfa_missing' }, ip);
      securityEvent(this.opts.onSecurity, 'console.mfa_missing', { actorId: who.u, ip, reason: 'owner_mfa_missing' });
      throw forbidden('MFA is mandatory for owners; add a TOTP secret to this account first');
    }
    if (who.totp) {
      if (!code) return { mfaRequired: true };
      if (!(await consumeTotp(this.db, `c:${who.u}`, who.totp, code, this.now()))) return fail('mfa');
    }
    const token = newSecret(32);
    const id = newId('CSS', 10);
    const t = this.now();
    await this.db.run(
      'INSERT INTO console_sessions (id, token_hash, actor, ip, created_at, last_seen, expires_at, role, user_id) VALUES (?,?,?,?,?,?,?,?,?)',
      [id, await sha256Hex(token), who.u, ip, toIso(t), toIso(t), toIso(t + ABSOLUTE_MS), who.role, who.userId],
    );
    await this.audit(who.u, 'login', null, { mfa: !!who.totp, role: who.role }, ip);
    return {
      token,
      expiresAt: toIso(t + ABSOLUTE_MS),
      idleMinutes: IDLE_MS / 60_000,
      actor: who.u,
      role: who.role,
      mfa: !!who.totp,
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
    return { id: s.id, actor: s.actor, role: s.role ?? 'owner', userId: s.user_id ?? null };
  }

  /** Step-up check for consequential actions: the operator's password again, plus a TOTP code when MFA is on. */
  async confirm(session, { password, code }, ip) {
    const who = await this.#principal(session.actor);
    const lock = `console:acct:${String(session.actor).toLowerCase()}`;
    if ((await this.limiter.peek(lock, 900)) >= 5)
      throw forbidden('Too many failed attempts; try again in a few minutes');
    const ref = who ?? this.admin;
    const { hash } = await hashPassword(String(password ?? '').slice(0, 200), ref.salt, ref.iter ?? PBKDF2_ITERATIONS);
    const ok =
      !!who &&
      safeEqual(hash, who.hash) &&
      (!who.totp || (await consumeTotp(this.db, `c:${who.u}`, who.totp, code, this.now())));
    if (!ok) {
      await this.limiter.hit(lock, 1_000_000, 900);
      await this.audit(session.actor, 'confirm.failed', null, {}, ip);
      securityEvent(this.opts.onSecurity, 'console.confirm_failed', { actorId: session.actor, ip });
      throw forbidden('Confirmation failed');
    }
  }

  async logout(session, ip) {
    await this.db.run('UPDATE console_sessions SET revoked = 1 WHERE id = ?', [session.id]);
    await this.audit(session.actor, 'logout', null, {}, ip);
  }

  /** Append to the hash-chained audit log (each row's checksum covers the previous one). */
  audit(actor, action, target, detail = {}, ip = null) {
    const run = async () => {
      const prev =
        (await this.db.first('SELECT checksum FROM console_audit ORDER BY seq DESC LIMIT 1'))?.checksum ?? '';
      const ts = toIso(this.now());
      const d = JSON.stringify(detail);
      const checksum = await sha256Hex([prev, ts, actor, action, target ?? '', d].join('|'));
      await this.db.run(
        'INSERT INTO console_audit (ts, actor, action, target, detail, ip, checksum) VALUES (?,?,?,?,?,?,?)',
        [ts, actor, action, target, d, ip, checksum],
      );
    };
    const next = this._auditQueue.then(run, run);
    this._auditQueue = next.catch(() => undefined);
    return next;
  }

  async auditList({ limit = 100, before } = /** @type {any} */ ({})) {
    let beforeSeq;
    if (before !== undefined && before !== null && before !== '') {
      beforeSeq = Number(before);
      if (!Number.isSafeInteger(beforeSeq) || beforeSeq < 1) throw validation('Invalid before cursor');
    }
    const rows = await this.db.all(
      `SELECT seq, ts, actor, action, target, detail, ip FROM console_audit ${beforeSeq ? 'WHERE seq < ?' : ''} ORDER BY seq DESC LIMIT ?`,
      beforeSeq ? [beforeSeq, Math.min(500, limit)] : [Math.min(500, limit)],
    );
    return rows.map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
  }

  /** Recompute the chain in bounded chunks (capped at 2000 rows to protect request latency); returns broken seq or null. */
  async verifyAudit() {
    let prev = '';
    let lastSeq = 0;
    for (let pages = 0; pages < 4; pages++) {
      const rows = await this.db.all('SELECT * FROM console_audit WHERE seq > ? ORDER BY seq LIMIT 500', [lastSeq]);
      if (!rows.length) break;
      for (const r of rows) {
        const sum = await sha256Hex([prev, r.ts, r.actor, r.action, r.target ?? '', r.detail].join('|'));
        if (sum !== r.checksum) return r.seq;
        prev = r.checksum;
        lastSeq = r.seq;
      }
      if (rows.length < 500) break;
    }
    return null;
  }
}
