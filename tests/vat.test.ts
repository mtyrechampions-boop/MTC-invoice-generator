import { describe, it, expect } from 'vitest';
import {
  calculateInvoice,
  calculateItem,
  CALCULATION_RULES,
  DEFAULT_CALCULATION_CONFIG,
  CALCULATION_ENGINE_VERSION,
  assertValidVatRate,
  CalculationError,
  type CalculationConfig,
} from '@/features/calculations/engine';
import { vatRateBasisPoints } from '@/lib/validation';

/**
 * The VAT system, against the worked examples in the specification and in the
 * supplied Word template.
 *
 * These are the numbers the business itself wrote down, so they are the only
 * acceptable answers. The £166.67 case is the one that matters: 20% of it is
 * £33.334, and whether you round before or after adding decides whether the
 * line prints £33.33 + £166.67 = £200.00 (right) or a VAT figure that does not
 * reconcile with its own Gross (wrong).
 */

const config: CalculationConfig = {
  ruleId: 'gross-is-value-plus-line-vat',
  vatRateBasisPoints: 2000,
  ruleConfirmed: true,
};

const line = (quantity: string, price: string, vatRateBasisPoints?: number) =>
  calculateItem({ partNumber: 'P', description: 'D', quantity, price, vatRateBasisPoints }, config);

describe('the default configuration', () => {
  it('charges 20% VAT per line, because the template carries a VAT number', () => {
    expect(DEFAULT_CALCULATION_CONFIG.ruleId).toBe('gross-is-value-plus-line-vat');
    expect(DEFAULT_CALCULATION_CONFIG.vatRateBasisPoints).toBe(2000);
    const rule = CALCULATION_RULES[DEFAULT_CALCULATION_CONFIG.ruleId];
    expect(rule.usesVatRate).toBe(true);
    expect(rule.perLineVatRate).toBe(true);
    expect(rule.grossIsManual).toBe(false);
  });

  it('records engine version 2', () => {
    expect(CALCULATION_ENGINE_VERSION).toBe(2);
  });
});

describe('the specification worked examples', () => {
  it('test 1: 1 x £166.67 at 20% -> value 166.67, VAT 33.33, gross 200.00', () => {
    const r = line('1', '166.67');
    expect(r.valuePence).toBe(16_667);
    expect(r.vatPence).toBe(3_333);
    expect(r.grossPence).toBe(20_000);
    expect(r.vatRateBasisPoints).toBe(2000);
  });

  it('test 2: 2 x £50.00 at 20% -> value 100.00, VAT 20.00, gross 120.00', () => {
    const r = line('2', '50.00');
    expect(r.valuePence).toBe(10_000);
    expect(r.vatPence).toBe(2_000);
    expect(r.grossPence).toBe(12_000);
  });

  it('test 3: 1 x £100.00 at 0% -> value 100.00, VAT 0.00, gross 100.00', () => {
    const r = line('1', '100.00', 0);
    expect(r.valuePence).toBe(10_000);
    expect(r.vatPence).toBe(0);
    expect(r.grossPence).toBe(10_000);
    expect(r.vatRateBasisPoints).toBe(0);
  });

  it('test 4: mixed rates on one invoice, each line independent', () => {
    // From section 2.2: a 20% tyre, a 20% callout and a 0% service.
    const r = calculateInvoice(
      [
        { partNumber: '', description: 'New Tyre', quantity: '1', price: '166.67' },
        { partNumber: '', description: 'Callout', quantity: '1', price: '50.00' },
        { partNumber: '', description: 'Additional Service', quantity: '1', price: '100.00', vatRateBasisPoints: 0 },
      ],
      '0',
      config,
    );
    expect(r.items.map((i) => i.valuePence)).toEqual([16_667, 5_000, 10_000]);
    expect(r.items.map((i) => i.vatPence)).toEqual([3_333, 1_000, 0]);
    expect(r.items.map((i) => i.grossPence)).toEqual([20_000, 6_000, 10_000]);
    expect(r.totalValuePence).toBe(31_667);
    expect(r.totalVatPence).toBe(4_333);
    expect(r.totalAmountPence).toBe(36_000);
  });

  it('test 5: no payment, partial payment, full payment and a zero balance', () => {
    const items = [{ partNumber: '', description: 'D', quantity: '1', price: '166.67' }];
    expect(calculateInvoice(items, '0', config).balanceDuePence).toBe(20_000);
    expect(calculateInvoice(items, '50.00', config).balanceDuePence).toBe(15_000);
    expect(calculateInvoice(items, '200.00', config).balanceDuePence).toBe(0);
  });
});

describe('the manual VAT percentage table', () => {
  /**
   * The table in the specification, verbatim: quantity, price, the percentage
   * typed into the VAT box, and the Gross the invoice must print.
   *
   * These go through the engine as basis points, which is what the form's
   * percentage string becomes at the API edge. 17.5 is the interesting row --
   * it is why the box is free text rather than a list, and why the rate is held
   * as an integer number of basis points instead of a float percentage.
   */
  const table: Array<[string, string, number, number, number, number]> = [
    // qty, price, rate bp, expected value, expected VAT, expected gross (pence)
    ['1', '100.00', 2000, 10_000, 2_000, 12_000],
    ['2', '50.00', 1500, 10_000, 1_500, 11_500],
    ['1', '100.00', 0, 10_000, 0, 10_000],
    ['1', '100.00', 500, 10_000, 500, 10_500],
    ['1', '100.00', 1750, 10_000, 1_750, 11_750],
    ['1', '166.67', 2000, 16_667, 3_333, 20_000],
  ];

  for (const [quantity, price, rate, value, vat, gross] of table) {
    it(`${quantity} x £${price} at ${rate / 100}% -> gross £${(gross / 100).toFixed(2)}`, () => {
      const r = line(quantity, price, rate);
      expect(r.valuePence).toBe(value);
      expect(r.vatPence).toBe(vat);
      expect(r.grossPence).toBe(gross);
      expect(r.vatRateBasisPoints).toBe(rate);
    });
  }

  it('leaves each row alone when another row changes rate', () => {
    // Part 4: "Changing one row's VAT must not change other rows."
    const rows = (rateA: number) => [
      { partNumber: 'A', description: 'A', quantity: '1', price: '100.00', vatRateBasisPoints: rateA },
      { partNumber: 'B', description: 'B', quantity: '1', price: '100.00', vatRateBasisPoints: 2000 },
    ];
    const base = calculateInvoice(rows(2000), '0', config);
    const changed = calculateInvoice(rows(1750), '0', config);
    expect(changed.items[0].grossPence).toBe(11_750);
    expect(changed.items[1]).toEqual(base.items[1]);
  });
});

describe('the percentage a user types', () => {
  /**
   * The form sends a string. These assert the conversion at the API edge, which
   * is the only place a percentage exists: everything behind it is basis points.
   *
   * This block exists because the conversion's own regex was once written with
   * its backslashes stripped by a shell heredoc -- /^d{1,3}(.d{1,2})?$/ -- which
   * matched the letter d and rejected "20". The engine tests all passed, because
   * they pass basis points directly and never touch this path.
   */
  const parse = (input: string) => vatRateBasisPoints.safeParse(input);

  it('accepts the percentages the table uses', () => {
    for (const [text, expected] of [
      ['0', 0],
      ['5', 500],
      ['12', 1200],
      ['15', 1500],
      ['17.5', 1750],
      ['20', 2000],
      ['20.00', 2000],
      ['25', 2500],
      ['100', 10_000],
    ] as Array<[string, number]>) {
      const r = parse(text);
      expect(r.success, text).toBe(true);
      if (r.success) expect(r.data, text).toBe(expected);
    }
  });

  it('accepts a percentage sign and surrounding space, because people type them', () => {
    expect(parse(' 17.5% ')).toMatchObject({ success: true, data: 1750 });
  });

  it('refuses what is not a percentage', () => {
    for (const text of ['-5', 'abc', '20.005', '101', '1e2', '']) {
      if (text === '') continue;
      expect(parse(text).success, text).toBe(false);
    }
  });

  it('reads an empty box as "use the invoice default", not as 0%', () => {
    // These are different invoices, and conflating them would zero-rate a line
    // nobody meant to zero-rate.
    expect(parse('')).toMatchObject({ success: true, data: undefined });
    expect(parse('0')).toMatchObject({ success: true, data: 0 });
  });
});

describe('arithmetic the business can defend', () => {
  it('makes value + VAT equal gross on every line, exactly as printed', () => {
    // Prices chosen to land on halfway cases: x.x25, x.x75 and repeating VAT.
    for (const price of ['166.67', '0.01', '9.99', '12.34', '83.33', '41.67', '7.77']) {
      for (const rate of [0, 500, 2000]) {
        const r = line('3', price, rate);
        expect(r.valuePence + r.vatPence).toBe(r.grossPence);
      }
    }
  });

  it('sums the printed columns to the printed totals', () => {
    const r = calculateInvoice(
      Array.from({ length: 17 }, (_, i) => ({
        partNumber: '',
        description: `line ${i}`,
        quantity: '3',
        price: '9.99',
        vatRateBasisPoints: i % 2 === 0 ? 2000 : 500,
      })),
      '0',
      config,
    );
    expect(r.items.reduce((s, i) => s + i.valuePence, 0)).toBe(r.totalValuePence);
    expect(r.items.reduce((s, i) => s + i.vatPence, 0)).toBe(r.totalVatPence);
    expect(r.items.reduce((s, i) => s + i.grossPence, 0)).toBe(r.totalAmountPence);
    expect(r.totalValuePence + r.totalVatPence).toBe(r.totalAmountPence);
  });

  it('falls back to the invoice default when a line sends no rate', () => {
    expect(line('1', '100.00').vatRateBasisPoints).toBe(2000);
  });

  it('treats a 0 rate as a real rate, not as "unset"', () => {
    // The distinction that matters: zero-rated is a decision, absent is not.
    expect(line('1', '100.00', 0).vatPence).toBe(0);
    expect(line('1', '100.00', undefined).vatPence).toBe(2_000);
  });
});

describe('VAT rate validation', () => {
  it('accepts the rates the business may charge', () => {
    for (const bp of [0, 500, 2000, 10_000]) {
      expect(() => assertValidVatRate(bp)).not.toThrow();
    }
  });

  it('refuses negative, over-100%, fractional and non-numeric rates', () => {
    for (const bad of [-1, -2000, 10_001, 20_000, 20.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => assertValidVatRate(bad)).toThrow(CalculationError);
    }
  });

  it('refuses a bad rate on a line rather than billing it', () => {
    expect(() =>
      calculateItem(
        { partNumber: '', description: '', quantity: '1', price: '10.00', vatRateBasisPoints: -2000 },
        config,
      ),
    ).toThrow(CalculationError);
  });
});

describe('invoices already issued', () => {
  /**
   * The guarantee in PART 12: the new VAT system applies to new invoices and
   * must not touch one already issued. An old invoice records
   * 'gross-equals-value', so recalculating it with its OWN rule must still give
   * Gross = Value, whatever the default is now.
   */
  const legacy: CalculationConfig = {
    ruleId: 'gross-equals-value',
    vatRateBasisPoints: 2000,
    ruleConfirmed: true,
  };

  it('still produces Gross = Value under the rule it recorded', () => {
    const r = calculateInvoice(
      [{ partNumber: '', description: 'Tyre', quantity: '4', price: '55.00' }],
      '0',
      legacy,
    );
    expect(r.items[0]!.valuePence).toBe(22_000);
    expect(r.items[0]!.grossPence).toBe(22_000);
    expect(r.items[0]!.vatPence).toBe(0);
    expect(r.totalVatPence).toBe(0);
    expect(r.totalAmountPence).toBe(22_000);
  });

  it('records no rate on its lines, because none was applied', () => {
    const r = calculateItem({ partNumber: '', description: '', quantity: '1', price: '10.00' }, legacy);
    expect(r.vatRateBasisPoints).toBe(0);
    expect(r.vatPence).toBe(0);
  });

  it("leaves the single-rate rule's arithmetic exactly as it was", () => {
    // Multiply once, round once -- NOT the new round-then-add. Kept so that any
    // invoice stamped with this rule stays reproducible.
    const single: CalculationConfig = {
      ruleId: 'gross-is-value-plus-vat',
      vatRateBasisPoints: 2000,
      ruleConfirmed: true,
    };
    const r = calculateItem({ partNumber: '', description: '', quantity: '1', price: '166.67' }, single);
    expect(r.valuePence).toBe(16_667);
    expect(r.grossPence).toBe(20_000);
  });
});
