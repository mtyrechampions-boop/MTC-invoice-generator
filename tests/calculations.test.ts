import { describe, it, expect } from 'vitest';
import {
  calculateInvoice,
  calculateItem,
  paymentStatus,
  CALCULATION_RULES,
  DEFAULT_CALCULATION_CONFIG,
  CALCULATION_ENGINE_VERSION,
  CalculationError,
  type CalculationConfig,
} from '@/features/calculations/engine';
import { formatGBP, formatAmount, poundsToPence } from '@/lib/money';

const noVat: CalculationConfig = {
  ruleId: 'gross-equals-value',
  vatRateBasisPoints: 2000,
  ruleConfirmed: true,
};
const withVat: CalculationConfig = {
  ruleId: 'gross-is-value-plus-vat',
  vatRateBasisPoints: 2000,
  ruleConfirmed: true,
};
const manual: CalculationConfig = {
  ruleId: 'gross-entered-manually',
  vatRateBasisPoints: 0,
  ruleConfirmed: true,
};

const item = (quantity: string, price: string, grossOverride?: string) => ({
  partNumber: 'P1',
  description: 'Tyre',
  quantity,
  price,
  grossOverride,
});

describe('money', () => {
  it('converts pounds to pence without floating point drift', () => {
    expect(poundsToPence('0.1')).toBe(10);
    expect(poundsToPence('0.29')).toBe(29);
    expect(poundsToPence('1.005')).toBe(101); // half-up
    expect(poundsToPence('1234.56')).toBe(123456);
    expect(poundsToPence('£1,234.56')).toBe(123456);
  });

  it('formats GBP with thousands separators', () => {
    expect(formatGBP(0)).toBe('£0.00');
    expect(formatGBP(5)).toBe('£0.05');
    expect(formatGBP(123456)).toBe('£1,234.56');
    expect(formatGBP(100000000)).toBe('£1,000,000.00');
    expect(formatAmount(123456)).toBe('1,234.56');
  });

  it('survives the classic 0.1 + 0.2 case', () => {
    // 3 x 0.1 must be exactly 0.30, which plain floats get wrong.
    const r = calculateInvoice([item('3', '0.1')], '0', noVat);
    expect(r.items[0]!.valuePence).toBe(30);
    expect(formatGBP(r.totalAmountPence)).toBe('£0.30');
  });
});

describe('line calculation', () => {
  it('computes value as quantity x price', () => {
    const line = calculateItem(item('4', '87.50'), noVat);
    expect(line.valuePence).toBe(35000);
    expect(line.grossPence).toBe(35000);
  });

  it('supports decimal quantities', () => {
    const line = calculateItem(item('1.5', '20.00'), noVat);
    expect(line.quantity).toBe('1.5');
    expect(line.valuePence).toBe(3000);
  });

  it('rounds half-up to whole pence exactly once', () => {
    // 3 x 3.335 = 10.005 -> 10.01
    const line = calculateItem(item('3', '3.335'), noVat);
    expect(line.valuePence).toBe(1001);
  });

  it('rejects negative quantities and prices', () => {
    expect(() => calculateItem(item('-1', '10'), noVat)).toThrow(CalculationError);
    expect(() => calculateItem(item('1', '-10'), noVat)).toThrow(CalculationError);
  });
});

describe('gross rules', () => {
  it('gross-equals-value repeats the value', () => {
    const r = calculateInvoice([item('2', '100')], '0', noVat);
    expect(r.items[0]!.valuePence).toBe(20000);
    expect(r.items[0]!.grossPence).toBe(20000);
    expect(r.totalTaxPence).toBe(0);
  });

  it('gross-is-value-plus-vat adds the configured rate', () => {
    const r = calculateInvoice([item('2', '100')], '0', withVat);
    expect(r.items[0]!.valuePence).toBe(20000);
    expect(r.items[0]!.grossPence).toBe(24000);
    expect(r.totalAmountPence).toBe(24000);
    expect(r.totalTaxPence).toBe(4000);
  });

  it('gross-entered-manually takes the typed figure', () => {
    const r = calculateInvoice([item('2', '100', '185.00')], '0', manual);
    expect(r.items[0]!.valuePence).toBe(20000);
    expect(r.items[0]!.grossPence).toBe(18500);
    expect(r.totalAmountPence).toBe(18500);
  });

  it('ships the rule the business confirmed: Gross = VALUE, no VAT', () => {
    // Confirmed in writing on 3 December 2026. If this ever fails, the shipped
    // default has drifted from the stated business rule, which would change
    // what customers are billed.
    expect(DEFAULT_CALCULATION_CONFIG.ruleId).toBe('gross-equals-value');
    expect(DEFAULT_CALCULATION_CONFIG.ruleConfirmed).toBe(true);

    const rule = CALCULATION_RULES[DEFAULT_CALCULATION_CONFIG.ruleId];
    expect(rule).toBeDefined();
    expect(rule.usesVatRate).toBe(false);
    expect(rule.grossIsManual).toBe(false);
  });

  it('keeps the engine version at 1, because the arithmetic did not change', () => {
    // Confirming the rule was a records change, not a maths change. Bumping the
    // version would wrongly tell a future reader that stored figures came from
    // different arithmetic.
    expect(CALCULATION_ENGINE_VERSION).toBe(1);
  });

  describe('the confirmed rule, end to end', () => {
    const confirmed = { ...DEFAULT_CALCULATION_CONFIG };

    it('makes each line Gross equal its VALUE', () => {
      const r = calculateInvoice(
        [item('4', '55.00'), item('1', '20.00'), item('2.5', '12.34')],
        '0',
        confirmed,
      );
      for (const line of r.items) {
        expect(line.grossPence).toBe(line.valuePence);
      }
      expect(r.items.map((i) => i.valuePence)).toEqual([22000, 2000, 3085]);
    });

    it('totals the invoice from the sum of Gross', () => {
      const r = calculateInvoice([item('4', '55.00'), item('1', '20.00')], '0', confirmed);
      const grossSum = r.items.reduce((s, i) => s + i.grossPence, 0);
      expect(r.totalAmountPence).toBe(grossSum);
      expect(r.totalAmountPence).toBe(24000);
    });

    it('applies no VAT, so total Value equals total Amount and tax is nil', () => {
      const r = calculateInvoice([item('3', '19.99'), item('2', '0.01')], '0', confirmed);
      expect(r.totalTaxPence).toBe(0);
      expect(r.totalValuePence).toBe(r.totalAmountPence);
    });

    it('sets the amount due to total minus amount paid', () => {
      const r = calculateInvoice([item('4', '55.00')], '100.00', confirmed);
      expect(r.totalAmountPence).toBe(22000);
      expect(r.amountPaidPence).toBe(10000);
      expect(r.balanceDuePence).toBe(r.totalAmountPence - r.amountPaidPence);
      expect(r.balanceDuePence).toBe(12000);
    });

    it('leaves nothing due when the invoice is paid in full', () => {
      const r = calculateInvoice([item('4', '55.00')], '220.00', confirmed);
      expect(r.balanceDuePence).toBe(0);
    });

    it('ignores the VAT rate entirely, whatever it is set to', () => {
      const withRate = calculateInvoice([item('4', '55.00')], '0', {
        ...confirmed,
        vatRateBasisPoints: 2000,
      });
      const withoutRate = calculateInvoice([item('4', '55.00')], '0', {
        ...confirmed,
        vatRateBasisPoints: 0,
      });
      expect(withRate.totalAmountPence).toBe(withoutRate.totalAmountPence);
      expect(withRate.totalAmountPence).toBe(22000);
    });
  });
});

describe('invoice totals', () => {
  it('sums the rounded line figures so the column adds up to the printed total', () => {
    const items = [item('3', '3.335'), item('3', '3.335'), item('3', '3.335')];
    const r = calculateInvoice(items, '0', noVat);
    const columnSum = r.items.reduce((s, i) => s + i.grossPence, 0);
    expect(columnSum).toBe(r.totalAmountPence);
    expect(r.totalAmountPence).toBe(3003); // 3 x 10.01
  });

  it('computes balance due as total minus paid', () => {
    const r = calculateInvoice([item('1', '250')], '100', noVat);
    expect(r.totalAmountPence).toBe(25000);
    expect(r.amountPaidPence).toBe(10000);
    expect(r.balanceDuePence).toBe(15000);
  });

  it('handles an empty invoice', () => {
    const r = calculateInvoice([], '0', noVat);
    expect(r.totalAmountPence).toBe(0);
    expect(r.balanceDuePence).toBe(0);
  });

  it('rejects a negative amount paid', () => {
    expect(() => calculateInvoice([item('1', '10')], '-5', noVat)).toThrow(CalculationError);
  });
});

describe('payment status', () => {
  const s = (total: number, paid: number) =>
    paymentStatus({ totalAmountPence: total, amountPaidPence: paid });

  it('classifies every payment state', () => {
    expect(s(10000, 0)).toBe('unpaid');
    expect(s(10000, 4000)).toBe('partially-paid');
    expect(s(10000, 10000)).toBe('paid');
    expect(s(10000, 12000)).toBe('overpaid');
  });
});
