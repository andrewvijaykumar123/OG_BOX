import { validation } from '../kernel/errors.js';
import { hmacHex } from '../kernel/util.js';

const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * Field-level encryption for personal data (AES-256-GCM) and keyed hashing for lookups. The key comes from the
 * `PII_KEY` secret (32 random bytes, base64) and never lives in the database. Cloudflare D1 additionally encrypts
 * data at rest; this layer keeps phone numbers, emails and addresses unreadable to anyone with a DB export.
 */
export class Vault {
  /** @param {{ key: string, hashKey: string }} cfg base64 AES key and a separate secret for lookup hashes */
  constructor(cfg) {
    const raw = unb64(cfg.key);
    if (raw.length !== 32) throw new Error('PII key must be 32 bytes (base64)');
    this.raw = raw;
    this.hashKey = cfg.hashKey;
    /** @type {Promise<any> | null} */
    this.key = null;
  }

  #k() {
    this.key ??= crypto.subtle.importKey('raw', this.raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return this.key;
  }

  async encrypt(plain) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.#k(), new TextEncoder().encode(plain)),
    );
    return `v1.${b64(iv)}.${b64(ct)}`;
  }

  async decrypt(token) {
    const [v, iv, ct] = String(token).split('.');
    if (v !== 'v1' || !iv || !ct) throw validation('Unrecognised encrypted value');
    return new TextDecoder().decode(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await this.#k(), unb64(ct)),
    );
  }

  /** Deterministic keyed hash for equality lookups (phone/email) without storing them in the clear. */
  hash(value) {
    return hmacHex(this.hashKey, String(value));
  }
}

/** Normalise an Indian mobile number to E.164 (+91XXXXXXXXXX); other countries pass through when they start with +. */
export function normalizePhone(raw) {
  const digits = String(raw).replace(/[^\d+]/g, '');
  if (/^\+\d{8,15}$/.test(digits)) return digits;
  const d = digits.replace(/^\+/, '');
  if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
  if (/^0[6-9]\d{9}$/.test(d)) return `+91${d.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(d)) return `+${d}`;
  throw validation('Invalid phone number');
}

export const normalizeEmail = (e) => String(e).trim().toLowerCase();
