import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { POST as createInvoice } from '@/app/api/invoices/route';
import { PUT as updateInvoice } from '@/app/api/invoices/[id]/route';
import { POST as calculateRoute } from '@/app/api/invoices/calculate/route';
import {
  resetDatabase, createTestUser, confirmCalculationRule,
  jsonRequest, ctx, readJson, draftPayload,
} from './helpers';

/**
 * VAT on the lines, and the payment as a plain deduction.
 *
 * The one thing these tests exist to defend: the amount paid is already
 * VAT-inclusive. It is the money the customer handed over. Nothing multiplies
 * it by a rate, grosses it up, or apportions VAT against it -- it is subtracted
 * from the total and that is all. Everything below is a way of pinning that
 * down from the outside, through the real routes and the real database.
 */

async function signIn() {
  const user = await createTestUser({ role: 'superadmin', email: 'vat@example.com' });
  await createSession(String(user._id));
  return user;
}

/** The specification's invoice: 2 x £163.14 at 20% -> £391.54. */
function specInvoice(overrides?: Record<string, unknown>) {
  return draftPayload({
    items: [
      {
        partNumber: 'TYRE-235',
        description: '235/65R16C fitted',
        quantity: '2',
        price: '163.14',
        vatRateBasisPoints: '20',
      },
    ],
    ...overrides,
  });
}

interface Figures {
  items: Array<{
    valuePence: number;
    vatPence: number;
    grossPence: number;
    vatRateBasisPoints: number;
  }>;
  totalValuePence: number;
  totalVatPence: number;
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
}

const calculate = async (payload: unknown) =>
  readJson<Figures>(await calculateRoute(jsonRequest('/api/invoices/calculate', payload)));

beforeEach(async () => {
  await resetDatabase();
  await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
});

afterAll(async () => {
  await disconnectFromDatabase();
});

describe("the specification's invoice", () => {
  it('charges £326.28 + £65.26 = £391.54', async () => {
    await signIn();
    const f = await calculate(specInvoice({ amountPaid: '0' }));
    expect(f.items[0]!.valuePence).toBe(32_628);
    expect(f.items[0]!.vatPence).toBe(6_526);
    expect(f.items[0]!.grossPence).toBe(39_154);
    expect(f.totalValuePence).toBe(32_628);
    expect(f.totalVatPence).toBe(6_526);
    expect(f.totalAmountPence).toBe(39_154);
  });

  /** The balance table from the specification, run end to end. */
  const balances: Array<[string, number]> = [
    ['75.00', 31_654],
    ['100.00', 29_154],
    ['391.54', 0],
    ['0', 39_154],
  ];

  for (const [paid, due] of balances) {
    it(`£391.54 less £${Number(paid).toFixed(2)} leaves £${(due / 100).toFixed(2)}`, async () => {
      await signIn();
      const f = await calculate(specInvoice({ amountPaid: paid }));
      expect(f.amountPaidPence).toBe(Math.round(Number(paid) * 100));
      expect(f.balanceDuePence).toBe(due);
      // The payment moved the balance and nothing else: no VAT was added to it,
      // and the charge is identical whatever has been paid.
      expect(f.totalValuePence).toBe(32_628);
      expect(f.totalVatPence).toBe(6_526);
      expect(f.totalAmountPence).toBe(39_154);
    });
  }

  it('is a plain subtraction, at every penny of payment', async () => {
    await signIn();
    // Sampled across the range rather than asserted once, because "no VAT on
    // the payment" has to hold everywhere, not at the four figures above.
    for (const pence of [1, 999, 7_500, 19_577, 39_153, 39_154, 50_000]) {
      const f = await calculate(specInvoice({ amountPaid: (pence / 100).toFixed(2) }));
      expect(f.balanceDuePence, `${pence}p`).toBe(39_154 - pence);
      expect(f.totalAmountPence, `${pence}p`).toBe(39_154);
      expect(f.totalVatPence, `${pence}p`).toBe(6_526);
    }
  });
});

describe('the amount paid', () => {
  it('is stored exactly as entered, and the balance with it', async () => {
    await signIn();
    const created = await createInvoice(
      jsonRequest('/api/invoices', specInvoice({ amountPaid: '75.00' })),
    );
    const { id } = await readJson<{ id: string }>(created);

    const saved = await Invoice.findById(id).lean();
    expect(saved!.amountPaidPence).toBe(7_500);
    expect(saved!.totalAmountPence).toBe(39_154);
    expect(saved!.balanceDuePence).toBe(31_654);
    expect(saved!.totalAmountPence - saved!.amountPaidPence).toBe(saved!.balanceDuePence);
  });

  it('is not grossed up by the VAT rate on the lines', async () => {
    await signIn();
    // £75.00 at 20% would be £90.00, and 75/1.2 would be £62.50. Neither may
    // appear anywhere: the figure stored is the figure entered.
    const f = await calculate(specInvoice({ amountPaid: '75.00' }));
    expect(f.amountPaidPence).toBe(7_500);
    expect(f.amountPaidPence).not.toBe(9_000);
    expect(f.amountPaidPence).not.toBe(6_250);
  });

  it('is kept by a draft across a save and a reopen', async () => {
    await signIn();
    const created = await createInvoice(
      jsonRequest('/api/invoices', specInvoice({ amountPaid: '75.00' })),
    );
    const { id } = await readJson<{ id: string }>(created);

    // Edited without touching the payment.
    const res = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, specInvoice({ amountPaid: '75.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(res.status).toBe(200);

    const saved = await Invoice.findById(id).lean();
    expect(saved!.amountPaidPence).toBe(7_500);
    expect(saved!.balanceDuePence).toBe(31_654);
  });

  it('carries no VAT field of its own on the stored record', async () => {
    await signIn();
    const created = await createInvoice(
      jsonRequest('/api/invoices', specInvoice({ amountPaid: '75.00' })),
    );
    const { id } = await readJson<{ id: string }>(created);
    const raw = (await Invoice.findById(id).lean()) as unknown as Record<string, unknown>;
    expect(raw.vatInAmountPaidPence).toBeUndefined();
    expect(raw.vatInBalanceDuePence).toBeUndefined();
  });
});

describe('the rate on each line', () => {
  it('is the line’s own where it has one, and the configured default otherwise', async () => {
    await signIn();
    const f = await calculate(
      draftPayload({
        amountPaid: '0',
        items: [
          { partNumber: 'A', description: 'no rate sent', quantity: '1', price: '100.00' },
          {
            partNumber: 'B',
            description: 'its own',
            quantity: '1',
            price: '100.00',
            vatRateBasisPoints: '5',
          },
          {
            partNumber: 'C',
            description: 'zero rated',
            quantity: '1',
            price: '100.00',
            vatRateBasisPoints: '0',
          },
          {
            partNumber: 'D',
            description: 'decimal',
            quantity: '1',
            price: '100.00',
            vatRateBasisPoints: '17.5',
          },
        ],
      }),
    );
    expect(f.items.map((i) => i.vatRateBasisPoints)).toEqual([2000, 500, 0, 1750]);
    expect(f.items.map((i) => i.vatPence)).toEqual([2_000, 500, 0, 1_750]);
    expect(f.totalVatPence).toBe(4_250);
    expect(f.totalValuePence).toBe(40_000);
    expect(f.totalAmountPence).toBe(44_250);
  });

  it('keeps its own rate through a save and an edit', async () => {
    await signIn();
    const payload = draftPayload({
      amountPaid: '0',
      items: [
        { partNumber: 'A', description: 'standard', quantity: '1', price: '100.00', vatRateBasisPoints: '20' },
        { partNumber: 'B', description: 'reduced', quantity: '1', price: '100.00', vatRateBasisPoints: '5' },
      ],
    });
    const created = await createInvoice(jsonRequest('/api/invoices', payload));
    const { id } = await readJson<{ id: string }>(created);

    // The Settings default moves. The saved lines must not.
    await confirmCalculationRule('gross-is-value-plus-line-vat', 1500);
    const reread = await Invoice.findById(id).lean();
    expect(reread!.items.map((i) => i.vatRateBasisPoints)).toEqual([2000, 500]);
    expect(reread!.totalVatPence).toBe(2_500);
    expect(reread!.totalAmountPence).toBe(22_500);
  });

  it('sums the lines to the invoice totals, with no invoice-level charge on top', async () => {
    await signIn();
    const f = await calculate(
      draftPayload({
        amountPaid: '40.00',
        items: [
          { partNumber: 'A', description: 'a', quantity: '2', price: '163.14', vatRateBasisPoints: '20' },
          { partNumber: 'B', description: 'b', quantity: '1', price: '75.00', vatRateBasisPoints: '20' },
          { partNumber: 'C', description: 'c', quantity: '1', price: '50.00', vatRateBasisPoints: '0' },
        ],
      }),
    );
    const sumValue = f.items.reduce((n, i) => n + i.valuePence, 0);
    const sumVat = f.items.reduce((n, i) => n + i.vatPence, 0);
    const sumGross = f.items.reduce((n, i) => n + i.grossPence, 0);
    expect(f.totalValuePence).toBe(sumValue);
    expect(f.totalVatPence).toBe(sumVat);
    expect(f.totalAmountPence).toBe(sumGross);
    expect(f.totalAmountPence).toBe(f.totalValuePence + f.totalVatPence);
    expect(f.balanceDuePence).toBe(f.totalAmountPence - 4_000);
  });
});

describe('invoices already issued', () => {
  it('keep their own figures when the configured default changes', async () => {
    await signIn();
    const created = await createInvoice(
      jsonRequest('/api/invoices', specInvoice({ amountPaid: '75.00' })),
    );
    const { id } = await readJson<{ id: string }>(created);
    const before = await Invoice.findById(id).lean();

    await confirmCalculationRule('gross-is-value-plus-line-vat', 500);

    const after = await Invoice.findById(id).lean();
    expect(after!.totalValuePence).toBe(before!.totalValuePence);
    expect(after!.totalVatPence).toBe(before!.totalVatPence);
    expect(after!.totalAmountPence).toBe(before!.totalAmountPence);
    expect(after!.amountPaidPence).toBe(before!.amountPaidPence);
    expect(after!.balanceDuePence).toBe(before!.balanceDuePence);
  });
});

/**
 * THE FIRST LINE OF A NEW INVOICE CARRIES THE CONFIGURED VAT RATE
 * ===============================================================
 *
 * `emptyItem(defaultVatRatePercent)` exists so a new line starts at the rate the
 * business configured. The editor called it with the argument for every row the
 * user adds, and WITHOUT it for the very first row -- so on a new invoice under
 * a per-line VAT rule, line 1 was blank while lines 2 and 3 read 20%.
 *
 * A blank rate is not cosmetic. The editor's own finalisation blockers reject it
 * ("Every line needs a VAT rate between 0 and 100"), which leaves the Finalise
 * Invoice button disabled on a perfectly ordinary one-line invoice until the
 * user spots the single empty cell. That is a production-only trap, because a
 * deployment whose rule does not use VAT has no VAT column to leave blank.
 *
 * This is a static check because the fault is in a `useState` initialiser: it
 * needs no database and no browser, only the guarantee that the argument is
 * still being passed.
 */
describe('the invoice editor', () => {
  it('seeds every new line with the configured VAT rate, the first one included', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/components/invoices/InvoiceEditor.tsx', 'utf8');

    // Comments explain the history; they are not calls.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

    const calls = code.match(/emptyItem\([^)]*\)/g) ?? [];
    // One is the `export function emptyItem(...)` declaration itself.
    const invocations = calls.filter((c) => !/^emptyItem\(defaultVatRatePercent/.test(c));

    expect(invocations.length).toBeGreaterThan(0);
    expect(
      invocations,
      'every emptyItem() call must pass the configured default rate',
    ).toEqual(invocations.map(() => 'emptyItem(initial.defaultVatRatePercent)'));
  });
});
