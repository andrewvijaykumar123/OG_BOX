import { forbidden, unauthorized, validation } from '../kernel/errors.js';
import { safeEqual } from '../kernel/util.js';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of str.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(ch);
    if (i < 0) throw validation('Invalid base32 secret');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

/** RFC 6238 TOTP (HMAC-SHA1, 30 s step, 6 digits). */
export async function totp(secretB32, nowMs, { step = 30, digits = 6, offset = 0 } = /** @type {any} */ ({})) {
  const counter = Math.floor(nowMs / 1000 / step) + offset;
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey('raw', base32Decode(secretB32), { name: 'HMAC', hash: 'SHA-1' }, false, [
    'sign',
  ]);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** Accept the current code and one step either side to tolerate clock drift. */
export async function verifyTotp(secretB32, code, nowMs) {
  return (await matchTotpStep(secretB32, code, nowMs)) !== null;
}

/** The time step the code belongs to (within one step of drift), or null. */
export async function matchTotpStep(secretB32, code, nowMs) {
  if (!/^\d{6}$/.test(String(code))) return null;
  let hit = null;
  for (const offset of [-1, 0, 1])
    if (safeEqual(await totp(secretB32, nowMs, { offset }), String(code))) hit = Math.floor(nowMs / 30_000) + offset;
  return hit;
}

/**
 * Verify a code and burn its time step for `subject`, so a code that was already used (or any older one) is rejected.
 * The upsert only advances the stored step, which makes concurrent replays lose atomically.
 * @param {import('../kernel/db.js').Db} db
 */
export async function consumeTotp(db, subject, secretB32, code, nowMs) {
  const step = await matchTotpStep(secretB32, code, nowMs);
  if (step === null) return false;
  const r = await db.run(
    'INSERT INTO totp_steps (subject, step) VALUES (?, ?) ON CONFLICT (subject) DO UPDATE SET step = excluded.step WHERE excluded.step > totp_steps.step',
    [subject, step],
  );
  return r.changes === 1;
}

export const newTotpSecret = () => base32Encode(crypto.getRandomValues(new Uint8Array(20)));

/**
 * MFA hook. Implementations decide whether a second factor is valid for a user. The default is TOTP with secrets
 * encrypted by the PII vault; swap in WebAuthn or SMS providers by implementing `verify` and `enrol`.
 */
export class TotpMfa {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('../privacy/vault.js').Vault} vault @param {() => number} now */
  constructor(repo, vault, now = Date.now) {
    this.repo = repo;
    this.vault = vault;
    this.now = now;
  }

  async enrol(ctx, userId) {
    const staff = await this.repo.require(ctx, 'staff', `STF-${userId}`);
    // Replacing an active factor needs a session that already passed MFA, so a stolen password cannot swap it.
    if (staff.data.totpActive && ctx.actor.mfa === false) throw forbidden('MFA is already enrolled');
    const secret = newTotpSecret();
    const tx = this.repo.tx(ctx);
    tx.update(staff, { totpEnc: await this.vault.encrypt(secret), totpActive: false }, { audit: 'mfa.enrol' });
    await tx.commit();
    return {
      secret,
      uri: `otpauth://totp/OG%20Box:${encodeURIComponent(staff.data.email)}?secret=${secret}&issuer=OG%20Box`,
    };
  }

  #subject = (ctx, userId) => `t:${ctx.tenantId}:${userId}`;

  /** First valid code activates the factor. */
  async activate(ctx, userId, code) {
    const staff = await this.repo.require(ctx, 'staff', `STF-${userId}`);
    if (
      !staff.data.totpEnc ||
      !(await consumeTotp(
        this.repo.db,
        this.#subject(ctx, userId),
        await this.vault.decrypt(staff.data.totpEnc),
        code,
        this.now(),
      ))
    )
      throw unauthorized('Invalid code');
    const tx = this.repo.tx(ctx);
    tx.update(staff, { totpActive: true }, { audit: 'mfa.activate' });
    await tx.commit();
  }

  async enrolled(ctx, userId) {
    return (await this.repo.get(ctx, 'staff', `STF-${userId}`))?.data.totpActive === true;
  }

  async verify(ctx, userId, code) {
    const staff = await this.repo.get(ctx, 'staff', `STF-${userId}`);
    if (!staff?.data.totpActive) return false;
    return consumeTotp(
      this.repo.db,
      this.#subject(ctx, userId),
      await this.vault.decrypt(staff.data.totpEnc),
      code,
      this.now(),
    );
  }
}
