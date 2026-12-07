import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocate, divRound, formatINR, parseDecimal, percentOf } from '../../src/kernel/money.js';
import { computeLine, financialYear, summarize, totals, validGstin } from '../../src/tax/gst.js';

test('divRound rounds half away from zero with integers only', () => {
  assert.equal(divRound(5, 2), 3);
  assert.equal(divRound(-5, 2), -3);
  assert.equal(divRound(4, 3), 1);
  assert.equal(percentOf(10050, 500), 503); // 5% of 100.50 = 5.025 -> 5.03
});

test('allocate splits exactly using largest remainder', () => {
  const parts = allocate(100, [1, 1, 1]);
  assert.deepEqual(parts, [34, 33, 33]);
  assert.equal(
    allocate(1001, [3, 2, 5]).reduce((a, b) => a + b, 0),
    1001,
  );
});

test('formatINR groups Indian style and parseDecimal avoids floats', () => {
  assert.equal(formatINR(123456789), '₹12,34,567.89');
  assert.equal(formatINR(99), '₹0.99');
  assert.equal(formatINR(-250000), '-₹2,500.00');
  assert.equal(parseDecimal('199.9'), 19990);
  assert.throws(() => parseDecimal('1.234'));
});

test('GST exclusive pricing splits CGST/SGST equally', () => {
  const l = computeLine(
    { unitPrice: 10000, qty: 2, rateBps: 500, inclusive: false, hsn: '9963' },
    { intraState: true },
  );
  assert.deepEqual([l.taxable, l.cgst, l.sgst, l.igst, l.gross], [20000, 500, 500, 0, 21000]);
});

test('GST inclusive pricing keeps the gross and extracts tax', () => {
  const l = computeLine({ unitPrice: 10500, qty: 1, rateBps: 500, inclusive: true }, { intraState: true });
  assert.equal(l.gross, 10500);
  assert.equal(l.taxable + l.tax, 10500);
  assert.equal(l.cgst, l.sgst);
  assert.equal(l.tax, 500);
});

test('inter-state supply uses IGST and discounts reduce the taxable value', () => {
  const l = computeLine(
    { unitPrice: 20000, qty: 1, discount: 5000, rateBps: 1800, inclusive: false },
    { intraState: false },
  );
  assert.deepEqual([l.taxable, l.igst, l.cgst, l.sgst, l.gross], [15000, 2700, 0, 0, 17700]);
});

test('rejects unknown slabs and over-discounts', () => {
  assert.throws(() => computeLine({ unitPrice: 100, qty: 1, rateBps: 777, inclusive: false }, { intraState: true }));
  assert.throws(() =>
    computeLine({ unitPrice: 100, qty: 1, discount: 101, rateBps: 500, inclusive: false }, { intraState: true }),
  );
});

test('totals round off to the rupee and summary groups by HSN and rate', () => {
  const a = computeLine(
    { unitPrice: 12345, qty: 1, rateBps: 500, inclusive: false, hsn: '9963' },
    { intraState: true },
  );
  const b = computeLine({ unitPrice: 5000, qty: 1, rateBps: 500, inclusive: false, hsn: '9963' }, { intraState: true });
  const t = totals([a, b], { roundOff: true });
  assert.equal(t.payable % 100, 0);
  assert.equal(t.payable, t.gross + t.roundOff);
  assert.equal(summarize([a, b]).length, 1);
});

test('GSTIN check digit and financial year', () => {
  assert.equal(validGstin('27AAPFU0939F1ZV'), true);
  assert.equal(validGstin('27AAPFU0939F1ZX'), false);
  assert.equal(financialYear(Date.UTC(2027, 2, 31, 20, 0)), '2027-28'); // 1 Apr IST
  assert.equal(financialYear(Date.UTC(2026, 11, 7)), '2026-27');
});
