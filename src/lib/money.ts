import Decimal from 'decimal.js';

/**
 * All monetary arithmetic in this application goes through this module.
 *
 * Money is stored in the database as an integer number of **pence** so that no
 * binary floating-point value ever represents a currency amount. Decimal.js is
 * used for the intermediate arithmetic (quantity x price can produce fractional
 * pence) and the result is rounded half-up to whole pence exactly once, at the
 * point a value becomes a stored amount.
 */

// 20 significant digits is far more than any invoice line needs, and ROUND_HALF_UP
// is the rounding convention used for UK invoicing.
Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

export type Pence = number;

export class MoneyError extends Error {}

/** Parse a user-supplied string/number into a Decimal, rejecting anything non-finite. */
export function toDecimal(value: unknown): Decimal {
  if (value instanceof Decimal) return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new MoneyError(`Not a finite number: ${value}`);
    return new Decimal(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(/[£,\s]/g, '');
    if (trimmed === '') return new Decimal(0);
    if (!/^-?\d*(\.\d*)?$/.test(trimmed)) {
      throw new MoneyError(`Not a valid number: ${JSON.stringify(value)}`);
    }
    const d = new Decimal(trimmed === '.' ? 0 : trimmed);
    if (!d.isFinite()) throw new MoneyError(`Not a finite number: ${value}`);
    return d;
  }
  if (value === null || value === undefined) return new Decimal(0);
  throw new MoneyError(`Cannot interpret as a number: ${typeof value}`);
}

/** Convert a pounds value (string, number or Decimal) to whole pence. */
export function poundsToPence(value: unknown): Pence {
  const pence = toDecimal(value).times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  if (!pence.isInteger()) throw new MoneyError('Rounding to pence failed');
  const n = pence.toNumber();
  if (!Number.isSafeInteger(n)) throw new MoneyError('Amount out of safe range');
  return n;
}

/** Convert whole pence back to a Decimal number of pounds. */
export function penceToDecimal(pence: Pence): Decimal {
  return new Decimal(pence).dividedBy(100);
}

/** Format whole pence as a plain amount, e.g. 123456 -> "1,234.56" (no symbol). */
export function formatAmount(pence: Pence): string {
  const negative = pence < 0;
  const abs = Math.abs(pence);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const grouped = whole.toLocaleString('en-GB');
  return `${negative ? '-' : ''}${grouped}.${frac}`;
}

/** Format whole pence as GBP, e.g. 123456 -> "£1,234.56". */
export function formatGBP(pence: Pence): string {
  const negative = pence < 0;
  return `${negative ? '-' : ''}£${formatAmount(Math.abs(pence))}`;
}

/** Quantities keep up to 3 decimal places (e.g. 0.5 hours, 2.25 litres). */
export const QUANTITY_DP = 3;

export function normaliseQuantity(value: unknown): Decimal {
  return toDecimal(value).toDecimalPlaces(QUANTITY_DP, Decimal.ROUND_HALF_UP);
}

/** Render a quantity without trailing zeroes: 2 -> "2", 2.5 -> "2.5". */
export function formatQuantity(value: unknown): string {
  const d = normaliseQuantity(value);
  return d.toDecimalPlaces(QUANTITY_DP).toString();
}

export { Decimal };
