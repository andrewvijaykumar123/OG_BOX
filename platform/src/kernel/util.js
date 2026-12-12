const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** IST calendar date (`YYYY-MM-DD`) for the given epoch ms. */
export const istDate = (ms = Date.now()) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);

/** Random id without ambiguous characters, e.g. `ORD-7KQ2M9XPR4`. Uses the platform CSPRNG. */
export function newId(prefix, len = 10) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return `${prefix}-${s}`;
}

/** Cryptographically random token (hex) for secrets, OTPs excluded. */
export function newSecret(bytes = 24) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Numeric OTP of `digits` digits (uniform, no modulo bias for 4-8 digits). */
export function newOtp(digits = 4) {
  const max = 10 ** digits;
  const limit = Math.floor(0x100000000 / max) * max;
  let n;
  do n = crypto.getRandomValues(new Uint32Array(1))[0];
  while (n >= limit);
  return String(n % max).padStart(digits, '0');
}

/** All timestamps are stored as UTC ISO-8601 with millisecond precision. */
export const toIso = (ms) => new Date(ms).toISOString();

/** @param {string} s */
export const parseIso = (s) => {
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new TypeError(`invalid timestamp: ${s}`);
  return t;
};

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** @param {string} secret @param {string} text */
export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time string comparison. */
export function safeEqual(a, b) {
  const x = String(a);
  const y = String(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

/** Deterministic JSON (sorted keys) for hashing and signatures. */
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v)
    .sort()
    .filter((k) => v[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
    .join(',')}}`;
}
