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
 * The invoice-level VAT rate: the control in Payment Information that every
 * line follows unless it has been given a rate of its own.
 *
 * The thing worth being careful about here is that it is a FALLBACK and not a
 * second charge. VAT is applied once, per line. The invoice rate decides what a
 * line without its own rate is charged at; it never adds anything on top of the
 * lines, and the invoice VAT total is the sum of the line VAT amounts and
 * nothing else. Several of these tests exist only to pin that down, because
 * "invoice-level VAT" is exactly the phrase under which VAT gets charged twice.
 */

async function signIn() {
  const user = await createTestUser({ role: 'superadmin', email: 'vat@example.com' });
  await createSession(String(user._id));
  return user;
}

/** One line, £100, so the arithmetic is readable at a glance. */
function oneHundred(overrides?: Record<string, unknown>) {
  return draftPayload({
    items: [{ partNumber: 'P', description: 'One hundred pounds', quantity: '1', price: '100.00' }],
    ...overrides,
  });
}

interface Figures {
  items: Array<{ valuePence: number; vatPence: number; grossPence: number; vatRateBasisPoints: number }>;
  totalValuePence: number;
  totalVatPence: number;
  totalAmountPence: number;
  amountPaidPence: number;
  balanceDuePence: number;
  vatRateBasisPoints: number;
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

describe('the invoice-level rate', () => {
  it('is what a line without its own rate is charged at', async () => {
    await signIn();
    const figures = await calculate(oneHundred({ vatRateBasisPoints: '15' }));
    expect(figures.items[0]!.vatRateBasisPoints).toBe(1500);
    expect(figures.items[0]!.valuePence).toBe(10_000);
    expect(figures.items[0]!.vatPence).toBe(1_500);
    expect(figures.items[0]!.grossPence).toBe(11_500);
  });

  it('falls back to the Settings default when the invoice does not send one', async () => {
    await signIn();
    const figures = await calculate(oneHundred());
    expect(figures.items[0]!.vatRateBasisPoints).toBe(2000);
    expect(figures.items[0]!.grossPence).toBe(12_000);
  });

  it('accepts a decimal rate and zero', async () => {
    await signIn();
    expect((await calculate(oneHundred({ vatRateBasisPoints: '17.5' }))).items[0]!.vatPence).toBe(
      1_750,
    );
    expect((await calculate(oneHundred({ vatRateBasisPoints: '0' }))).items[0]!.vatPence).toBe(0);
    expect((await calculate(oneHundred({ vatRateBasisPoints: '0' }))).items[0]!.grossPence).toBe(
      10_000,
    );
  });

  it('is refused when it is not a rate', async () => {
    await signIn();
    for (const bad of ['-5', '101', 'twenty']) {
      const res = await calculateRoute(
        jsonRequest('/api/invoices/calculate', oneHundred({ vatRateBasisPoints: bad })),
      );
      // 422, the application's code for a request that parsed but did not validate.
      expect(res.status, bad).toBe(422);
    }
  });

  it('never charges on top of the lines: the VAT total IS the sum of the lines', async () => {
    await signIn();
    const figures = await calculate(
      draftPayload({
        vatRateBasisPoints: '20',
        items: [
          { partNumber: 'A', description: 'A', quantity: '1', price: '100.00' },
          { partNumber: 'B', description: 'B', quantity: '2', price: '50.00' },
          { partNumber: 'C', description: 'C', quantity: '1', price: '33.33' },
        ],
      }),
    );
    const sumVat = figures.items.reduce((n, i) => n + i.vatPence, 0);
    const sumValue = figures.items.reduce((n, i) => n + i.valuePence, 0);
    const sumGross = figures.items.reduce((n, i) => n + i.grossPence, 0);

    expect(figures.totalVatPence).toBe(sumVat);
    expect(figures.totalValuePence).toBe(sumValue);
    expect(figures.totalAmountPence).toBe(sumGross);
    // And the identity that would break if anything were applied twice.
    expect(figures.totalAmountPence).toBe(figures.totalValuePence + figures.totalVatPence);
  });

  it('is overridden by a line that carries its own rate', async () => {
    await signIn();
    const figures = await calculate(
      draftPayload({
        vatRateBasisPoints: '15',
        items: [
          { partNumber: 'A', description: 'follows the invoice', quantity: '1', price: '100.00' },
          {
            partNumber: 'B',
            description: 'its own rate',
            quantity: '1',
            price: '100.00',
            vatRateBasisPoints: '20',
          },
          {
            partNumber: 'C',
            description: 'zero rated on purpose',
            quantity: '1',
            price: '100.00',
            vatRateBasisPoints: '0',
          },
        ],
      }),
    );
    expect(figures.items.map((i) => i.vatRateBasisPoints)).toEqual([1500, 2000, 0]);
    expect(figures.items.map((i) => i.vatPence)).toEqual([1_500, 2_000, 0]);
    expect(figures.totalVatPence).toBe(3_500);
    expect(figures.totalAmountPence).toBe(33_500);
  });

  it('changes the balance due when the amount paid changes, and nothing else', async () => {
    await signIn();
    const unpaid = await calculate(oneHundred({ vatRateBasisPoints: '20', amountPaid: '0' }));
    const part = await calculate(oneHundred({ vatRateBasisPoints: '20', amountPaid: '50.00' }));

    expect(unpaid.balanceDuePence).toBe(12_000);
    expect(part.balanceDuePence).toBe(7_000);
    expect(part.amountPaidPence).toBe(5_000);
    // The figures a payment must not move.
    expect(part.totalValuePence).toBe(unpaid.totalValuePence);
    expect(part.totalVatPence).toBe(unpaid.totalVatPence);
    expect(part.totalAmountPence).toBe(unpaid.totalAmountPence);
  });
});

describe('a saved draft', () => {
  it('records the invoice rate, and gives it back unchanged when the default moves', async () => {
    await signIn();

    const created = await createInvoice(
      jsonRequest('/api/invoices', oneHundred({ vatRateBasisPoints: '15' })),
    );
    const { id } = await readJson<{ id: string }>(created);

    const saved = await Invoice.findById(id).lean();
    expect(saved!.calculationVatRateBasisPoints).toBe(1500);
    expect(saved!.items[0]!.vatRateBasisPoints).toBe(1500);
    expect(saved!.items[0]!.vatPence).toBe(1_500);
    expect(saved!.totalVatPence).toBe(1_500);
    expect(saved!.totalAmountPence).toBe(11_500);

    // The business changes its default afterwards. The draft must not move.
    await confirmCalculationRule('gross-is-value-plus-line-vat', 500);
    const reread = await Invoice.findById(id).lean();
    expect(reread!.calculationVatRateBasisPoints).toBe(1500);
    expect(reread!.items[0]!.vatRateBasisPoints).toBe(1500);
    expect(reread!.totalAmountPence).toBe(11_500);
  });

  it('keeps a per-line override through a save and an edit', async () => {
    await signIn();

    const payload = draftPayload({
      vatRateBasisPoints: '20',
      items: [
        { partNumber: 'A', description: 'inherits', quantity: '1', price: '100.00' },
        {
          partNumber: 'B',
          description: 'overridden',
          quantity: '1',
          price: '100.00',
          vatRateBasisPoints: '5',
        },
      ],
    });
    const created = await createInvoice(jsonRequest('/api/invoices', payload));
    const { id } = await readJson<{ id: string }>(created);

    // The invoice rate moves to 15; the editor sends the inherited line at the
    // new rate and the overridden line at its own, which is what the user sees.
    const edited = {
      ...payload,
      vatRateBasisPoints: '15',
      items: [
        {
          partNumber: 'A',
          description: 'inherits',
          quantity: '1',
          price: '100.00',
          vatRateBasisPoints: '15',
        },
        {
          partNumber: 'B',
          description: 'overridden',
          quantity: '1',
          price: '100.00',
          vatRateBasisPoints: '5',
        },
      ],
    };
    const res = await updateInvoice(jsonRequest(`/api/invoices/${id}`, edited, 'PUT'), ctx({ id }));
    expect(res.status).toBe(200);

    const saved = await Invoice.findById(id).lean();
    expect(saved!.calculationVatRateBasisPoints).toBe(1500);
    expect(saved!.items.map((i) => i.vatRateBasisPoints)).toEqual([1500, 500]);
    expect(saved!.items.map((i) => i.vatPence)).toEqual([1_500, 500]);
    expect(saved!.totalVatPence).toBe(2_000);
    expect(saved!.totalAmountPence).toBe(22_000);
  });
});

describe('invoices already issued', () => {
  it('are not re-rated when the invoice rate of a later draft differs', async () => {
    await signIn();

    const first = await createInvoice(
      jsonRequest('/api/invoices', oneHundred({ vatRateBasisPoints: '20' })),
    );
    const { id: firstId } = await readJson<{ id: string }>(first);

    const second = await createInvoice(
      jsonRequest('/api/invoices', oneHundred({ vatRateBasisPoints: '5' })),
    );
    const { id: secondId } = await readJson<{ id: string }>(second);

    const a = await Invoice.findById(firstId).lean();
    const b = await Invoice.findById(secondId).lean();
    expect(a!.calculationVatRateBasisPoints).toBe(2000);
    expect(a!.totalAmountPence).toBe(12_000);
    expect(b!.calculationVatRateBasisPoints).toBe(500);
    expect(b!.totalAmountPence).toBe(10_500);
  });
});
