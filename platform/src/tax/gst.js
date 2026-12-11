import { check } from '../kernel/errors.js';
import { assertMinor, divRound, percentOf } from '../kernel/money.js';

/**
 * GST computation. All amounts are integer paise and all rates are basis points; every rule here is
 * configuration, not law. Rates, HSN/SAC codes, composition status and place-of-supply handling MUST be
 * reviewed by a qualified tax professional before production use (see docs/TAX.md).
 */
export const DEFAULT_SLABS = [0, 250, 300, 500, 1200, 1800, 2800];

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Check character for the first 14 characters of a GSTIN. */
export function gstinCheckChar(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36];
}

/** Validate GSTIN format and check character. */
export function validGstin(g) {
  if (typeof g !== 'string' || !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  return gstinCheckChar(g.slice(0, 14)) === g[14];
}

/**
 * @typedef {{ unitPrice: number, qty: number, discount?: number, rateBps: number, inclusive: boolean, hsn?: string, name?: string }} LineIn
 * @typedef {{ taxable: number, cgst: number, sgst: number, igst: number, tax: number, gross: number, rateBps: number, hsn: string, name: string, qty: number, unitPrice: number, discount: number }} LineOut
 */

/**
 * @param {LineIn} l @param {{ intraState: boolean, slabs?: number[] }} o
 * @returns {LineOut}
 */
export function computeLine(l, o) {
  assertMinor(l.unitPrice, 'unitPrice');
  check(Number.isSafeInteger(l.qty) && l.qty > 0, 'qty must be a positive integer');
  const discount = l.discount ?? 0;
  assertMinor(discount, 'discount');
  const base = l.unitPrice * l.qty;
  check(discount >= 0 && discount <= base, 'discount exceeds line value');
  check((o.slabs ?? DEFAULT_SLABS).includes(l.rateBps), `GST rate ${l.rateBps} is not an allowed slab`);
  const net = base - discount; // value after discount
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  const approx = l.inclusive ? divRound(net * 10000, 10000 + l.rateBps) : net;
  if (o.intraState) {
    if (l.rateBps % 2 === 0) {
      cgst = percentOf(approx, l.rateBps / 2);
      sgst = cgst;
    } else {
      const split = percentOf(approx, l.rateBps);
      cgst = divRound(split, 2);
      sgst = split - cgst;
    }
  } else igst = percentOf(approx, l.rateBps);
  const tax = cgst + sgst + igst;
  const taxable = l.inclusive ? net - tax : net;
  const gross = taxable + tax;
  return {
    taxable,
    cgst,
    sgst,
    igst,
    tax,
    gross,
    rateBps: l.rateBps,
    hsn: l.hsn ?? '',
    name: l.name ?? '',
    qty: l.qty,
    unitPrice: l.unitPrice,
    discount,
  };
}

/**
 * Totals for a document. `roundOff` rounds the payable total to the nearest rupee and records the adjustment.
 * @param {LineOut[]} lines @param {{ roundOff?: boolean, extraCharges?: { name: string, amount: number }[] }} [o]
 */
export function totals(lines, o = /** @type {any} */ ({})) {
  const t = { taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, gross: 0, discount: 0 };
  for (const l of lines) for (const k of Object.keys(t)) t[k] += l[k];
  const extra = (o.extraCharges ?? []).reduce((a, c) => a + assertMinor(c.amount), 0);
  const exact = t.gross + extra;
  let roundOff = 0;
  if (o.roundOff) roundOff = divRound(exact, 100) * 100 - exact;
  return { ...t, extra, roundOff, payable: exact + roundOff };
}

/** Tax summary grouped by HSN/SAC and rate, as required on GST invoices and returns. @param {LineOut[]} lines */
export function summarize(lines) {
  const m = new Map();
  for (const l of lines) {
    const key = `${l.hsn}|${l.rateBps}`;
    const r = m.get(key) ?? { hsn: l.hsn, rateBps: l.rateBps, taxable: 0, cgst: 0, sgst: 0, igst: 0, tax: 0 };
    r.taxable += l.taxable;
    r.cgst += l.cgst;
    r.sgst += l.sgst;
    r.igst += l.igst;
    r.tax += l.tax;
    m.set(key, r);
  }
  return [...m.values()].sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rateBps - b.rateBps);
}

/** Intra-state when the place of supply equals the outlet's state code (2-digit GST state code). */
export const isIntraState = (outletState, supplyState) => !supplyState || outletState === supplyState;

/** Indian financial year label for a UTC timestamp (Apr-Mar, evaluated in IST), e.g. "2026-27". */
export function financialYear(ms) {
  const ist = new Date(ms + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Business date (YYYY-MM-DD) in the outlet's fixed offset (default IST +05:30). */
export function businessDate(ms, offsetMin = 330) {
  return new Date(ms + offsetMin * 60_000).toISOString().slice(0, 10);
}
