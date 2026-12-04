import { describe, it, expect } from 'vitest';
import {
  calculateInvoice,
  allocateVatToPayment,
  type CalculationConfig,
} from '@/features/calculations/engine';

/**
 * Splitting VAT between what has been paid and what has not.
 *
 * The single thing these tests exist to defend: the payment is a deduction, not
 * an item. No rate is ever applied to it. The two figures here divide VAT that
 * the lines have already been charged, and they must always add back up to it.
 */

const config: CalculationConfig = {
  ruleId: 'gross-is-value-plus-line-vat',
  vatRateBasisPoints: 2000,
  ruleConfirmed: true,
};

/** The specification's worked invoice: 2 x £163.14 and 1 x £75.00, both at 20%. */
const SPEC_ITEMS = [
  { partNumber: 'A', description: 'Item 1', quantity: '2', price: '163.14', vatRateBasisPoints: 2000 },
  { partNumber: 'B', description: 'Item 2', quantity: '1', price: '75.00', vatRateBasisPoints: 2000 },
];

const run = (paid: string, items = SPEC_ITEMS) => calculateInvoice(items, paid, config);

describe("the specification's worked invoice", () => {
  it('produces the stated line figures', () => {
    const r = run('0');
    expect(r.items[0]!.valuePence).toBe(32_628);
    expect(r.items[0]!.vatPence).toBe(6_526);
    expect(r.items[0]!.grossPence).toBe(39_154);
    expect(r.items[1]!.valuePence).toBe(7_500);
    expect(r.items[1]!.vatPence).toBe(1_500);
    expect(r.items[1]!.grossPence).toBe(9_000);
  });

  it('produces the stated totals: 401.28 + 80.26 = 481.54', () => {
    const r = run('0');
    expect(r.totalValuePence).toBe(40_128);
    expect(r.totalVatPence).toBe(8_026);
    expect(r.totalAmountPence).toBe(48_154);
    expect(r.totalValuePence + r.totalVatPence).toBe(r.totalAmountPence);
  });

  it('deducts a £100.00 payment to leave £381.54, charging nothing further', () => {
    const r = run('100.00');
    expect(r.amountPaidPence).toBe(10_000);
    expect(r.balanceDuePence).toBe(38_154);
    // The payment changed the balance and nothing else.
    const unpaid = run('0');
    expect(r.totalValuePence).toBe(unpaid.totalValuePence);
    expect(r.totalVatPence).toBe(unpaid.totalVatPence);
    expect(r.totalAmountPence).toBe(unpaid.totalAmountPence);
    expect(r.items).toEqual(unpaid.items);
  });

  it('splits the £80.26 of VAT across the payment and the balance', () => {
    const r = run('100.00');
    // 100.00 / 481.54 of 80.26 = 16.6698..., so 16.67 to the penny. The
    // specification says "approximately £16.66"; that is the same figure
    // rounded the other way, and 16.67 is the nearer penny. What is not
    // approximate is that the two parts reconcile exactly.
    expect(r.vatInAmountPaidPence).toBe(1_667);
    expect(r.vatInBalanceDuePence).toBe(6_359);
    expect(r.vatInAmountPaidPence + r.vatInBalanceDuePence).toBe(r.totalVatPence);
  });
});

describe('the allocation, at the edges', () => {
  it('allocates nothing when nothing has been paid', () => {
    const r = run('0');
    expect(r.vatInAmountPaidPence).toBe(0);
    expect(r.vatInBalanceDuePence).toBe(8_026);
  });

  it('allocates all of it when the invoice is paid in full', () => {
    const r = run('481.54');
    expect(r.vatInAmountPaidPence).toBe(8_026);
    expect(r.vatInBalanceDuePence).toBe(0);
    expect(r.balanceDuePence).toBe(0);
  });

  it('never allocates more VAT than was charged, however large the overpayment', () => {
    const r = run('1000.00');
    expect(r.vatInAmountPaidPence).toBe(8_026);
    expect(r.vatInBalanceDuePence).toBe(0);
    expect(r.balanceDuePence).toBeLessThan(0);
  });

  it('allocates nothing on an invoice with no lines', () => {
    const r = calculateInvoice([], '50.00', config);
    expect(r.totalVatPence).toBe(0);
    expect(r.vatInAmountPaidPence).toBe(0);
    expect(r.vatInBalanceDuePence).toBe(0);
  });

  it('allocates nothing when every line is zero-rated', () => {
    const r = calculateInvoice(
      [{ partNumber: 'Z', description: 'Zero', quantity: '1', price: '100.00', vatRateBasisPoints: 0 }],
      '50.00',
      config,
    );
    expect(r.totalVatPence).toBe(0);
    expect(r.vatInAmountPaidPence).toBe(0);
    expect(r.vatInBalanceDuePence).toBe(0);
  });
});

describe('mixed rates', () => {
  it('respects each line’s own rate and still reconciles', () => {
    const r = calculateInvoice(
      [
        { partNumber: 'A', description: 'standard', quantity: '1', price: '100.00', vatRateBasisPoints: 2000 },
        { partNumber: 'B', description: 'reduced', quantity: '1', price: '100.00', vatRateBasisPoints: 500 },
        { partNumber: 'C', description: 'zero', quantity: '1', price: '100.00', vatRateBasisPoints: 0 },
        { partNumber: 'D', description: 'decimal', quantity: '1', price: '100.00', vatRateBasisPoints: 1750 },
      ],
      '200.00',
      config,
    );
    expect(r.items.map((i) => i.vatPence)).toEqual([2_000, 500, 0, 1_750]);
    expect(r.totalVatPence).toBe(4_250);
    expect(r.vatInAmountPaidPence + r.vatInBalanceDuePence).toBe(r.totalVatPence);
    // A payment of 200 against 425.00 is under half, so under half the VAT.
    expect(r.vatInAmountPaidPence).toBeLessThan(r.totalVatPence / 2);
  });

  it('reconciles exactly at every payment from nothing to the full total', () => {
    // The rounding is where an allocation goes wrong, so walk every penny of a
    // deliberately awkward invoice rather than sampling.
    const items = [
      { partNumber: 'A', description: 'a', quantity: '3', price: '33.33', vatRateBasisPoints: 2000 },
      { partNumber: 'B', description: 'b', quantity: '1', price: '19.99', vatRateBasisPoints: 500 },
      { partNumber: 'C', description: 'c', quantity: '7', price: '1.07', vatRateBasisPoints: 1750 },
    ];
    const total = calculateInvoice(items, '0', config).totalAmountPence;
    const totalVat = calculateInvoice(items, '0', config).totalVatPence;
    expect(total).toBeGreaterThan(100);

    for (let paid = 0; paid <= total; paid += 1) {
      const calculated = calculateInvoice(items, (paid / 100).toFixed(2), config);
      expect(
        calculated.vatInAmountPaidPence + calculated.vatInBalanceDuePence,
        `paid ${paid}p`,
      ).toBe(totalVat);
      expect(calculated.vatInAmountPaidPence, `paid ${paid}p`).toBeGreaterThanOrEqual(0);
      expect(calculated.vatInBalanceDuePence, `paid ${paid}p`).toBeGreaterThanOrEqual(0);
    }
  });

  it('is monotonic: paying more never allocates less VAT to the payment', () => {
    const items = SPEC_ITEMS;
    let previous = -1;
    for (let paid = 0; paid <= 48_154; paid += 37) {
      const r = calculateInvoice(items, (paid / 100).toFixed(2), config);
      expect(r.vatInAmountPaidPence, `paid ${paid}p`).toBeGreaterThanOrEqual(previous);
      previous = r.vatInAmountPaidPence;
    }
  });
});

describe('allocateVatToPayment on its own', () => {
  it('apportions against the VAT-inclusive totals', () => {
    // Half of a £120 invoice carrying £20 of VAT covers half the VAT.
    const split = allocateVatToPayment([{ grossPence: 12_000, vatPence: 2_000 }], 6_000);
    expect(split).toEqual({ vatInAmountPaidPence: 1_000, vatInBalanceDuePence: 1_000 });
  });

  it('treats a negative payment as none rather than allocating backwards', () => {
    const split = allocateVatToPayment([{ grossPence: 12_000, vatPence: 2_000 }], -500);
    expect(split).toEqual({ vatInAmountPaidPence: 0, vatInBalanceDuePence: 2_000 });
  });
});
