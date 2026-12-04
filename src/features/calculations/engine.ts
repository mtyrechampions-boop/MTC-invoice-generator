import { Decimal, normaliseQuantity, poundsToPence, toDecimal, type Pence } from '@/lib/money';

/**
 * CENTRALISED INVOICE CALCULATION SERVICE
 * =======================================
 *
 * Every monetary figure shown in the UI, written to the database, or printed on
 * a PDF is produced here. Nothing else in the codebase multiplies or sums money.
 *
 * WHY THIS IS CONFIGURABLE
 * ------------------------
 * The supplied Word template has both a `VALUE` and a `Gross` column but every
 * cell is blank, so the document does not define how the two relate. No completed
 * historical MTC invoice was supplied. Inventing a rule here would risk mis-billing
 * real customers, so the relationship is expressed as a named, versioned rule that
 * an administrator selects in Company Settings, and the choice is recorded on every
 * invoice it was used for.
 *
 * `VALUE` is NOT in doubt: quantity x unit price is the only sensible reading and is
 * universal across trade invoicing. Only the `Gross` relationship is configurable.
 *
 * ADDING A RULE
 * -------------
 * Add a new entry to CALCULATION_RULES with a new id. Never edit an existing rule's
 * behaviour: finalised invoices store the rule id they were calculated with, so
 * changing one retroactively would alter historical documents.
 */

export type CalculationRuleId =
  | 'gross-equals-value'
  | 'gross-is-value-plus-vat'
  | 'gross-entered-manually';

export interface CalculationRule {
  id: CalculationRuleId;
  label: string;
  description: string;
  /** True when the Gross column is typed in by the employee rather than derived. */
  grossIsManual: boolean;
  /** True when the rule consumes the configured VAT rate. */
  usesVatRate: boolean;
}

export const CALCULATION_RULES: Record<CalculationRuleId, CalculationRule> = {
  'gross-equals-value': {
    id: 'gross-equals-value',
    label: 'Gross = Value (no VAT applied)',
    description:
      'The Gross column repeats the line Value. Appropriate when Mobile Tyre Champions is not VAT registered, or when prices are quoted VAT-inclusive. The invoice total is the sum of the Gross column.',
    grossIsManual: false,
    usesVatRate: false,
  },
  'gross-is-value-plus-vat': {
    id: 'gross-is-value-plus-vat',
    label: 'Gross = Value + VAT',
    description:
      'The Gross column is the line Value plus VAT at the configured rate. Only select this if MTC is VAT registered; a VAT registration number must then also be shown on the invoice, which the current template does not include.',
    grossIsManual: false,
    usesVatRate: true,
  },
  'gross-entered-manually': {
    id: 'gross-entered-manually',
    label: 'Gross typed in per line',
    description:
      'Value is calculated as quantity x price, but the employee types the Gross figure for each line. Use when Gross follows a rule the application does not model.',
    grossIsManual: true,
    usesVatRate: false,
  },
};

/**
 * Bumped whenever the arithmetic in this file changes in a way that could produce a
 * different number for the same input. Stored on every invoice alongside the rule id.
 */
export const CALCULATION_ENGINE_VERSION = 1;

export interface CalculationConfig {
  ruleId: CalculationRuleId;
  /** VAT rate in basis points (2000 = 20.00%). Only read when the rule uses it. */
  vatRateBasisPoints: number;
  /**
   * False until an administrator has confirmed the rule with the business.
   * Finalisation is blocked while this is false — see docs/OPEN-QUESTIONS.md.
   */
  ruleConfirmed: boolean;
}

export const DEFAULT_CALCULATION_CONFIG: CalculationConfig = {
  /**
   * CONFIRMED BY THE BUSINESS, 3 December 2026.
   *
   * Mobile Tyre Champions confirmed in writing: Gross = VALUE, with no
   * additional VAT applicable; each line's Gross equals its VALUE; the invoice
   * total is the sum of the Gross column; and the amount due is the total minus
   * the amount paid. That is exactly what 'gross-equals-value' does.
   *
   * It matches what the template itself implied -- it carries a company
   * registration number but no VAT registration number, and a UK VAT-registered
   * business must show its VAT number on every invoice -- but it is now a stated
   * business rule rather than an inference.
   *
   * `ruleConfirmed` is therefore true. It was false while the rule was unknown,
   * to block finalisation rather than guess at a customer's bill; that gate has
   * served its purpose. A fresh installation now starts with the confirmed rule
   * instead of blocking finalisation until someone clicks the same answer.
   *
   * The engine version is NOT bumped: no arithmetic changed, so every figure
   * already stored is still reproducible from the rule and version it records.
   * Settings still lets an administrator change and re-confirm the rule, and the
   * choice is stamped on every invoice it was used for.
   */
  ruleId: 'gross-equals-value',
  // Unused by this rule (usesVatRate is false). Kept at the UK standard rate so
  // the field is sane if a VAT rule is ever selected deliberately.
  vatRateBasisPoints: 2000,
  ruleConfirmed: true,
};

/** A line as the employee typed it. */
export interface RawInvoiceItem {
  partNumber: string;
  description: string;
  quantity: string | number;
  /** Unit price in pounds, as typed. */
  price: string | number;
  /** Gross in pounds, only used when the rule is `gross-entered-manually`. */
  grossOverride?: string | number | null;
}

/** A line after calculation. All money is whole pence. */
export interface CalculatedInvoiceItem {
  partNumber: string;
  description: string;
  /** Quantity as a canonical decimal string, e.g. "2" or "1.5". */
  quantity: string;
  pricePence: Pence;
  valuePence: Pence;
  grossPence: Pence;
}

export interface CalculatedTotals {
  /** Sum of the Gross column — the figure printed as TOTAL AMOUNT. */
  totalAmountPence: Pence;
  /** Sum of the Value column, retained for reporting and VAT reconciliation. */
  totalValuePence: Pence;
  /** totalAmount - totalValue. Zero unless a VAT rule is active. */
  totalTaxPence: Pence;
  amountPaidPence: Pence;
  balanceDuePence: Pence;
}

export interface CalculationResult extends CalculatedTotals {
  items: CalculatedInvoiceItem[];
  ruleId: CalculationRuleId;
  vatRateBasisPoints: number;
  engineVersion: number;
}

export class CalculationError extends Error {}

function assertNonNegative(d: Decimal, field: string, index: number): void {
  if (d.isNegative()) {
    throw new CalculationError(`Line ${index + 1}: ${field} cannot be negative.`);
  }
}

/**
 * Calculate a single line.
 *
 * value = quantity x unit price, rounded half-up to whole pence once.
 * gross  = per the configured rule, also rounded once.
 */
export function calculateItem(
  raw: RawInvoiceItem,
  config: CalculationConfig,
  index = 0,
): CalculatedInvoiceItem {
  const rule = CALCULATION_RULES[config.ruleId];
  if (!rule) throw new CalculationError(`Unknown calculation rule: ${config.ruleId}`);

  const quantity = normaliseQuantity(raw.quantity);
  assertNonNegative(quantity, 'quantity', index);

  const price = toDecimal(raw.price);
  assertNonNegative(price, 'price', index);

  // Keep full precision through the multiplication, round once at the end.
  const valueExact = quantity.times(price);
  const valuePence = poundsToPence(valueExact);

  let grossPence: Pence;
  if (rule.grossIsManual) {
    const gross = toDecimal(raw.grossOverride ?? 0);
    assertNonNegative(gross, 'gross', index);
    grossPence = poundsToPence(gross);
  } else if (rule.usesVatRate) {
    const multiplier = new Decimal(config.vatRateBasisPoints).dividedBy(10000).plus(1);
    grossPence = poundsToPence(valueExact.times(multiplier));
  } else {
    grossPence = valuePence;
  }

  return {
    partNumber: raw.partNumber.trim(),
    description: raw.description.trim(),
    quantity: quantity.toString(),
    pricePence: poundsToPence(price),
    valuePence,
    grossPence,
  };
}

/**
 * Calculate a whole invoice.
 *
 * Totals are summed from the already-rounded line figures so that the printed
 * column always adds up to the printed total — an invoice whose column does not
 * sum to its own total is indefensible to a customer, even when it is "more
 * accurate" against the unrounded figures.
 */
export function calculateInvoice(
  rawItems: RawInvoiceItem[],
  amountPaid: string | number,
  config: CalculationConfig,
): CalculationResult {
  const items = rawItems.map((raw, i) => calculateItem(raw, config, i));

  const totalAmountPence = items.reduce((sum, i) => sum + i.grossPence, 0);
  const totalValuePence = items.reduce((sum, i) => sum + i.valuePence, 0);

  const paid = toDecimal(amountPaid);
  if (paid.isNegative()) throw new CalculationError('Amount paid cannot be negative.');
  const amountPaidPence = poundsToPence(paid);

  return {
    items,
    totalAmountPence,
    totalValuePence,
    totalTaxPence: totalAmountPence - totalValuePence,
    amountPaidPence,
    balanceDuePence: totalAmountPence - amountPaidPence,
    ruleId: config.ruleId,
    vatRateBasisPoints: config.vatRateBasisPoints,
    engineVersion: CALCULATION_ENGINE_VERSION,
  };
}

export type PaymentStatus = 'unpaid' | 'partially-paid' | 'paid' | 'overpaid';

export function paymentStatus(totals: Pick<CalculatedTotals, 'totalAmountPence' | 'amountPaidPence'>): PaymentStatus {
  const { totalAmountPence, amountPaidPence } = totals;
  if (amountPaidPence <= 0) return 'unpaid';
  if (amountPaidPence > totalAmountPence) return 'overpaid';
  if (amountPaidPence === totalAmountPence) return 'paid';
  return 'partially-paid';
}
