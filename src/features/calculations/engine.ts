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
  | 'gross-is-value-plus-line-vat'
  | 'gross-entered-manually';

export interface CalculationRule {
  id: CalculationRuleId;
  label: string;
  description: string;
  /** True when the Gross column is typed in by the employee rather than derived. */
  grossIsManual: boolean;
  /** True when the rule consumes the configured VAT rate. */
  usesVatRate: boolean;
  /**
   * True when each line carries its own VAT rate, so the invoice shows a VAT
   * Rate column and the employee may override the default per line.
   */
  perLineVatRate?: boolean;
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
  /**
   * The rule the business now uses, from the template of 3 December 2026.
   *
   * It differs from 'gross-is-value-plus-vat' in two ways that matter, which is
   * why it is a new rule and not an edit to that one: the rate is per line
   * rather than one rate for the whole invoice, and the VAT amount is rounded to
   * the penny BEFORE it is added, so that the VAT figure printed on the line is
   * the figure that was actually added. The older rule multiplied by 1 + rate
   * and rounded once, which can disagree by a penny -- and a line whose printed
   * VAT does not reconcile with its printed Gross is indefensible to a customer
   * and to HMRC.
   *
   * Worked example from the supplied template: 1 x GBP 166.67 at 20% gives a
   * Value of GBP 166.67, VAT of GBP 33.33 (166.67 x 0.2 = 33.334, rounded) and
   * a Gross of GBP 200.00.
   */
  'gross-is-value-plus-line-vat': {
    id: 'gross-is-value-plus-line-vat',
    label: 'Gross = Value + VAT, at a rate per line',
    description:
      'Each line has its own VAT rate, defaulting to the configured rate. VAT is rounded to the penny per line and added to the line Value to give its Gross. The invoice total is the sum of the Gross column. This is the rule used by the MTC invoice template, which carries a VAT registration number.',
    grossIsManual: false,
    usesVatRate: true,
    perLineVatRate: true,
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
export const CALCULATION_ENGINE_VERSION = 2;
/**
 * Version 1: the three original rules. Still selectable, still produce exactly
 *   the figures they always did -- their code is untouched. Every invoice issued
 *   before 4 December 2026 carries this version.
 * Version 2: adds 'gross-is-value-plus-line-vat' (a rate per line, VAT rounded
 *   before it is added) and records vatRateBasisPoints and vatPence on every
 *   calculated line.
 *
 * Bumped because a line calculated by version 2 carries figures a version 1
 * reader would not find, and because the default rule changed. The number says
 * which engine produced a stored invoice; it never changes one.
 */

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
   * SUPERSEDED, 4 December 2026.
   *
   * The business previously confirmed, twice and in writing, that Gross = VALUE
   * with no VAT applicable, and this default was 'gross-equals-value'. The
   * invoice template supplied on 3 December 2026 supersedes that: it carries
   * `VAT NO.: 534278677`, a `Vat Rate` column, and a worked line at 20.00%
   * where Gross is Value plus VAT. A business showing a VAT registration number
   * on its invoices is charging VAT.
   *
   * So the default is now 20% VAT per line. This is a change of business rule,
   * not a correction of a mistake: the old rule was right for the old template.
   *
   * WHAT THIS DOES NOT DO: it does not touch an invoice already issued. Every
   * invoice stores the rule id, the rate and the engine version it was
   * calculated with, so #1022 remains a gross-equals-value invoice for ever and
   * its figures stay reproducible. Changing this constant changes only what a
   * NEW invoice starts from. See PART 12 of the specification and
   * tests/calculations.test.ts, which asserts exactly that.
   */
  ruleId: 'gross-is-value-plus-line-vat',
  /** The UK standard rate. The default for a new line; overridable per line. */
  vatRateBasisPoints: 2000,
  ruleConfirmed: true,
};

/**
 * The VAT rates offered in the dropdowns, in basis points.
 *
 * 0% (zero-rated or exempt supplies), 5% (the UK reduced rate) and 20% (the
 * standard rate). An administrator may add others in Settings; these are what a
 * fresh installation starts with.
 */
export const DEFAULT_VAT_RATES_BASIS_POINTS = [0, 500, 2000] as const;

/** The widest rate this application will accept, in basis points: 0% to 100%. */
export const MAX_VAT_RATE_BASIS_POINTS = 10_000;

/**
 * Validate a VAT rate in basis points.
 *
 * Rejects anything negative, over 100%, non-integer or not a number at all. A
 * rate arriving from a form or a database document goes through here before it
 * reaches the arithmetic, so a bad value cannot silently produce a wrong bill.
 */
export function assertValidVatRate(basisPoints: number, label = 'VAT rate'): void {
  if (!Number.isFinite(basisPoints) || !Number.isInteger(basisPoints)) {
    throw new CalculationError(`${label} must be a whole number of basis points.`);
  }
  if (basisPoints < 0) throw new CalculationError(`${label} cannot be negative.`);
  if (basisPoints > MAX_VAT_RATE_BASIS_POINTS) {
    throw new CalculationError(`${label} cannot exceed 100%.`);
  }
}

/** A line as the employee typed it. */
export interface RawInvoiceItem {
  partNumber: string;
  description: string;
  quantity: string | number;
  /** Unit price in pounds, as typed. */
  price: string | number;
  /** Gross in pounds, only used when the rule is `gross-entered-manually`. */
  grossOverride?: string | number | null;
  /**
   * This line's VAT rate in basis points, for a per-line rule. Omitted or null
   * means "use the invoice default", which is what a new row does; 0 is a real
   * rate and is NOT the same as omitted.
   */
  vatRateBasisPoints?: number | null;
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
  /**
   * The rate actually applied to this line, in basis points, and the VAT it
   * produced in pence.
   *
   * Always present, whatever the rule: a non-VAT rule records 0 and 0. That
   * keeps every stored line the same shape, so a reader never has to know which
   * rule produced it to read it, and the PDF can print the column without
   * asking. `vatPence` is the rounded figure that was added to Value to reach
   * Gross, so value + vat === gross on every line, exactly as printed.
   */
  vatRateBasisPoints: number;
  vatPence: Pence;
}

export interface CalculatedTotals {
  /** Sum of the Gross column — the figure printed as TOTAL AMOUNT. */
  totalAmountPence: Pence;
  /** Sum of the Value column, retained for reporting and VAT reconciliation. */
  totalValuePence: Pence;
  /**
   * totalAmount - totalValue. Zero unless a VAT rule is active.
   *
   * Retained under its original name because it is stored on every existing
   * invoice. For a per-line rule it equals the sum of the line VAT amounts, so
   * the two agree; it is derived from the totals rather than the lines so that
   * it still reconciles for the manual-gross rule.
   */
  totalTaxPence: Pence;
  /** Sum of the rounded per-line VAT amounts. */
  totalVatPence: Pence;
  amountPaidPence: Pence;
  balanceDuePence: Pence;
  /**
   * How much of the VAT already charged is covered by the payment received,
   * and how much is still outstanding.
   *
   * REPORTING ONLY. Neither figure charges anything. The VAT on this invoice is
   * the sum of the line VAT amounts and nothing else; these two split that one
   * number between what has been paid and what has not, which is what a VAT
   * return needs from a part-paid invoice. They always sum to totalVatPence
   * exactly -- see allocateVatToPayment.
   */
  vatInAmountPaidPence: Pence;
  vatInBalanceDuePence: Pence;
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
  let vatPence: Pence = 0;
  let appliedRate = 0;

  if (rule.grossIsManual) {
    const gross = toDecimal(raw.grossOverride ?? 0);
    assertNonNegative(gross, 'gross', index);
    grossPence = poundsToPence(gross);
    // The employee typed the Gross, so whatever sits between Value and Gross is
    // recorded as this line's tax without claiming a rate for it.
    vatPence = grossPence - valuePence;
  } else if (rule.perLineVatRate) {
    /**
     * Per-line VAT, rounded before it is added.
     *
     * The order matters and is the reason this rule exists. VAT is computed on
     * the line Value, rounded to the penny, and only then added -- so the VAT
     * figure printed on the line is the one that was actually added, and
     * Value + VAT = Gross holds exactly as printed. Multiplying by 1 + rate and
     * rounding once is a penny different on some lines and prints a VAT amount
     * that does not reconcile with its own Gross.
     */
    appliedRate = raw.vatRateBasisPoints ?? config.vatRateBasisPoints;
    assertValidVatRate(appliedRate, `Line ${index + 1}: VAT rate`);
    vatPence = poundsToPence(valueExact.times(new Decimal(appliedRate)).dividedBy(10000));
    grossPence = valuePence + vatPence;
  } else if (rule.usesVatRate) {
    // The original single-rate rule, unchanged: multiply once, round once. Kept
    // exactly as it was so any invoice stamped with it stays reproducible.
    appliedRate = config.vatRateBasisPoints;
    assertValidVatRate(appliedRate);
    const multiplier = new Decimal(appliedRate).dividedBy(10000).plus(1);
    grossPence = poundsToPence(valueExact.times(multiplier));
    vatPence = grossPence - valuePence;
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
    vatRateBasisPoints: appliedRate,
    vatPence,
  };
}

/**
 * Split the VAT already charged between the payment received and the balance.
 *
 * WHAT THIS IS NOT: a charge. Nothing here multiplies anything by a VAT rate.
 * Every penny it moves around has already been charged on a line, at that
 * line's own rate, by calculateItem. Apportioning a part payment is a reporting
 * question, not an arithmetic one, and getting that distinction wrong is how an
 * "invoice-level VAT" feature ends up taxing the customer's payment.
 *
 * HOW IT APPORTIONS: per line, against each line's VAT-inclusive Gross, so a
 * line's own rate decides its share. A payment of P against a total of G covers
 * the fraction P/G of each line, and therefore P/G of that line's VAT. (With
 * allocation proportional to Gross the per-line rates cancel and the result
 * equals P x totalVat / G -- the lines are still walked, because the rounding
 * below has to be settled line by line for the parts to add up.)
 *
 * HOW IT ROUNDS: largest remainder. The exact per-line shares are rounded down,
 * then the pennies left over are handed out to the lines with the largest
 * fractional parts. That makes the allocated pennies sum to the rounded total
 * exactly, and the balance is then whatever is left of the VAT -- so the two
 * figures always reconcile to totalVatPence with no rounding drift.
 *
 * Overpayment cannot allocate more VAT than was charged, and a zero or negative
 * total allocates nothing.
 */
export function allocateVatToPayment(
  items: ReadonlyArray<Pick<CalculatedInvoiceItem, 'grossPence' | 'vatPence'>>,
  amountPaidPence: Pence,
): { vatInAmountPaidPence: Pence; vatInBalanceDuePence: Pence } {
  const totalVatPence = items.reduce((sum, i) => sum + i.vatPence, 0);
  const totalGrossPence = items.reduce((sum, i) => sum + i.grossPence, 0);

  if (amountPaidPence <= 0 || totalGrossPence <= 0) {
    return { vatInAmountPaidPence: 0, vatInBalanceDuePence: totalVatPence };
  }
  // Paid in full, or more: all of the VAT is covered, and no further.
  if (amountPaidPence >= totalGrossPence) {
    return { vatInAmountPaidPence: totalVatPence, vatInBalanceDuePence: 0 };
  }

  const fraction = new Decimal(amountPaidPence).dividedBy(totalGrossPence);
  const exact = items.map((i) => new Decimal(i.vatPence).times(fraction));
  const floors = exact.map((d) => d.floor().toNumber());

  // The target: the whole invoice's VAT at the same fraction, rounded once.
  const target = new Decimal(totalVatPence).times(fraction).toDecimalPlaces(0).toNumber();
  let shortfall = target - floors.reduce((sum, n) => sum + n, 0);

  // Largest remainder: the pennies go to the lines that lost the most by being
  // rounded down, which is the standard way to apportion without drift.
  const order = exact
    .map((d, index) => ({ index, remainder: d.minus(d.floor()).toNumber() }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { index } of order) {
    if (shortfall <= 0) break;
    floors[index] += 1;
    shortfall -= 1;
  }

  const vatInAmountPaidPence = Math.min(
    floors.reduce((sum, n) => sum + n, 0),
    totalVatPence,
  );
  return {
    vatInAmountPaidPence,
    // By subtraction, never by a second rounding, so the two always sum to the
    // VAT that was actually charged.
    vatInBalanceDuePence: totalVatPence - vatInAmountPaidPence,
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
  // Summed from the rounded line figures, like the other totals, so the printed
  // VAT column adds up to the printed VAT total.
  const totalVatPence = items.reduce((sum, i) => sum + i.vatPence, 0);

  const paid = toDecimal(amountPaid);
  if (paid.isNegative()) throw new CalculationError('Amount paid cannot be negative.');
  const amountPaidPence = poundsToPence(paid);

  /**
   * The payment is a deduction, never an item.
   *
   * It is subtracted from the total AFTER the VAT has been charged on the
   * lines, and it is not passed to calculateItem, has no rate, and appears in
   * no VAT multiplication anywhere in this function. The only thing derived
   * from it is the reporting split below, which divides VAT already charged.
   */
  const allocation = allocateVatToPayment(items, amountPaidPence);

  return {
    items,
    totalAmountPence,
    totalValuePence,
    totalTaxPence: totalAmountPence - totalValuePence,
    totalVatPence,
    amountPaidPence,
    balanceDuePence: totalAmountPence - amountPaidPence,
    ...allocation,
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
