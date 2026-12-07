import { validation } from '../kernel/errors.js';
import { divRound, parseDecimal } from '../kernel/money.js';

/**
 * Inventory quantities are integers in milli base units: 250 g is stored as 250000 (g * 1000). Base units
 * are g (mass), ml (volume) and pcs (count). Unit factors are exact integers relative to the base unit.
 */
export const BASE_UNITS = ['g', 'ml', 'pcs'];
export const UNITS = {
  g: { base: 'g', factor: 1 },
  kg: { base: 'g', factor: 1000 },
  ml: { base: 'ml', factor: 1 },
  l: { base: 'ml', factor: 1000 },
  pcs: { base: 'pcs', factor: 1 },
  dozen: { base: 'pcs', factor: 12 },
};

/** Look up a unit for an ingredient: standard units first, then the ingredient's own (e.g. 1 cup = 240 ml). */
function unitDef(ingredient, unit) {
  const std = UNITS[unit];
  if (std) {
    if (std.base !== ingredient.baseUnit) throw validation(`${unit} cannot be converted to ${ingredient.baseUnit}`);
    return { num: std.factor, den: 1 };
  }
  const c = ingredient.conversions?.[unit];
  if (!c) throw validation(`Unknown unit ${unit} for ${ingredient.name}`);
  return { num: c.num, den: c.den ?? 1 };
}

/** Convert a decimal quantity in `unit` (string or number) to milli base units, exactly. */
export function toBase(ingredient, amount, unit = ingredient.baseUnit) {
  const scaled = parseDecimal(String(amount), 3); // thousandths of `unit`
  const { num, den } = unitDef(ingredient, unit);
  return divRound(scaled * num, den);
}

/** Convert milli base units to a decimal string in `unit` (for display only). */
export function fromBase(ingredient, milli, unit = ingredient.baseUnit) {
  const { num, den } = unitDef(ingredient, unit);
  const thousandths = divRound(milli * den, num);
  const neg = thousandths < 0 ? '-' : '';
  const abs = Math.abs(thousandths);
  return `${neg}${Math.floor(abs / 1000)}.${String(abs % 1000).padStart(3, '0')}`.replace(/\.?0+$/, '');
}
