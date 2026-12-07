import { check } from './errors.js';

/**
 * Money is an integer count of minor units (paise). Floating point is never used for amounts.
 * Quantities and rates that need fractions use scaled integers: percentages are basis points (1800 = 18%).
 */

/** @param {unknown} v @param {string} [label] */
export function assertMinor(v, label = 'amount') {
  check(typeof v === 'number' && Number.isSafeInteger(v), `${label} must be an integer in minor units`, { value: v });
  return /** @type {number} */ (v);
}

/** Round-half-up integer division for non-negative or negative numerators (half away from zero). */
export function divRound(num, den) {
  check(Number.isSafeInteger(num) && Number.isSafeInteger(den) && den !== 0, 'divRound needs safe integers');
  const sign = num < 0 !== den < 0 ? -1 : 1;
  const n = Math.abs(num);
  const d = Math.abs(den);
  const q = Math.floor(n / d);
  const r = n - q * d;
  return sign * (r * 2 >= d ? q + 1 : q);
}

/** amount * bps / 10000 rounded half-up. */
export const percentOf = (amount, bps) => divRound(assertMinor(amount) * assertMinor(bps, 'bps'), 10000);

/** amount * qty / scale, where qty is a scaled integer (default milli-units). */
export const mulQty = (amount, qty, scale = 1000) => divRound(assertMinor(amount) * qty, scale);

/** Sum of integer amounts. */
export const sum = (xs) => xs.reduce((a, b) => a + assertMinor(b), 0);

/**
 * Split `total` across weights so the parts add up exactly (largest remainder method).
 * @param {number} total @param {number[]} weights
 */
export function allocate(total, weights) {
  assertMinor(total);
  const w = weights.reduce((a, b) => a + b, 0);
  check(weights.length > 0 && w > 0 && weights.every((x) => Number.isSafeInteger(x) && x >= 0), 'invalid weights');
  const base = weights.map((x) => Math.floor((total * x) / w));
  let rest = total - base.reduce((a, b) => a + b, 0);
  const order = weights.map((x, i) => ({ i, frac: (total * x) % w })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    base[i] += 1;
    rest -= 1;
  }
  return base;
}

/** Format minor units as a display string, e.g. 12345 -> "₹123.45". Display only. */
export function formatINR(minor) {
  const neg = minor < 0;
  const abs = Math.abs(assertMinor(minor));
  const digits = String(Math.floor(abs / 100));
  const head = digits.slice(0, -3).replace(/\B(?=(\d\d)+$)/g, ',');
  const rupees = digits.length > 3 ? `${head},${digits.slice(-3)}` : digits;
  return `${neg ? '-' : ''}₹${rupees}.${String(abs % 100).padStart(2, '0')}`;
}

/** Parse a decimal string like "123.45" to minor units without floating point. */
export function parseDecimal(str, decimals = 2) {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(str).trim());
  check(m !== null, 'invalid decimal', { value: str });
  const [, sign, whole, frac = ''] = /** @type {RegExpExecArray} */ (m);
  check(frac.length <= decimals, `at most ${decimals} decimal places`, { value: str });
  const n = Number(whole) * 10 ** decimals + Number(frac.padEnd(decimals, '0'));
  return sign ? -n : n;
}
