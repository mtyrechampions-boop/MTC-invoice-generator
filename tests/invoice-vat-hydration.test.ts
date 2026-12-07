import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { createSession } from '@/lib/auth';
import { connectToDatabase, disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { editorVatRatePercent, getVatOptions } from '@/features/invoice/service';
import { POST as createInvoice, } from '@/app/api/invoices/route';
import { PUT as updateInvoice } from '@/app/api/invoices/[id]/route';
import {
  resetDatabase, createTestUser, confirmCalculationRule,
  jsonRequest, ctx, readJson, draftPayload,
} from './helpers';

/**
 * RE-OPENING A SAVED DRAFT WITHOUT CHANGING ITS VAT
 * ================================================
 *
 * The editor's VAT box used to be filled with
 *
 *     item.vatRateBasisPoints && item.vatRateBasisPoints > 0 ? stored : default
 *
 * which reads a deliberate 0% as "nothing stored" and offers the default in its
 * place. The editor then resubmits whatever is in the box, so simply opening a
 * draft with a zero-rated line and pressing Save added VAT to it -- silently,
 * and on a document the business may already have quoted from.
 *
 * These tests drive the real path: a draft is created through the API, read
 * back exactly as the edit page reads it (.lean(), so the schema's default of 0
 * is not applied over an absent field), and put through
 * `editorVatRatePercent`. Where a save is involved, the hydrated values are
 * sent back through the PUT route the Save button calls.
 */

const VAT_RULE = 'gross-is-value-plus-line-vat';

let userId: string;

beforeEach(async () => {
  await resetDatabase();
  await confirmCalculationRule(VAT_RULE, 2000);
  const user = await createTestUser({ role: 'superadmin', email: 'vat-hydration@example.com' });
  userId = String(user._id);
  await createSession(userId);
});

afterAll(async () => {
  await disconnectFromDatabase();
});

/** Create a draft through the API and return its id. */
async function createDraft(items: Array<Record<string, unknown>>, amountPaid = '0'): Promise<string> {
  const res = await createInvoice(jsonRequest('/api/invoices', draftPayload({ items, amountPaid })));
  expect(res.status).toBe(201);
  return (await readJson<{ id: string }>(res)).id;
}

/**
 * What the edit page would put in each VAT box, reproduced through the same
 * read and the same function the page uses.
 */
async function boxesFor(id: string): Promise<string[]> {
  const invoice = await Invoice.findById(id).lean();
  const vat = await getVatOptions();
  return (invoice!.items ?? []).map((item) =>
    editorVatRatePercent(item.vatRateBasisPoints, invoice!.calculationRuleId, vat.defaultVatRatePercent));
}

/** Press Save on a re-opened draft without touching anything. */
async function saveUnchanged(id: string): Promise<Response> {
  const invoice = await Invoice.findById(id).lean();
  const boxes = await boxesFor(id);
  const items = invoice!.items.map((item, i) => ({
    partNumber: item.partNumber ?? '',
    description: item.description ?? '',
    quantity: item.quantity,
    price: (item.pricePence / 100).toFixed(2),
    // Exactly what the editor resubmits: the contents of the VAT box.
    vatRateBasisPoints: boxes[i],
  }));
  return updateInvoice(
    jsonRequest(`/api/invoices/${id}`, draftPayload({ items, amountPaid: '0' }), 'PUT'),
    ctx({ id }),
  );
}

describe('a saved rate comes back as itself', () => {
  it('keeps an explicit 0% as 0%', async () => {
    const id = await createDraft([
      { partNumber: 'Z', description: 'zero rated', quantity: '1', price: '100.00', vatRateBasisPoints: '0' },
    ]);
    const saved = await Invoice.findById(id).lean();
    expect(saved!.items[0]!.vatRateBasisPoints).toBe(0);
    expect(await boxesFor(id)).toEqual(['0']);
  });

  it('keeps 20% as 20%', async () => {
    const id = await createDraft([
      { partNumber: 'S', description: 'standard', quantity: '1', price: '100.00', vatRateBasisPoints: '20' },
    ]);
    expect((await Invoice.findById(id).lean())!.items[0]!.vatRateBasisPoints).toBe(2000);
    expect(await boxesFor(id)).toEqual(['20']);
  });

  it('keeps 17.5% as 17.5%, not 17 or 1750', async () => {
    const id = await createDraft([
      { partNumber: 'D', description: 'decimal rate', quantity: '1', price: '100.00', vatRateBasisPoints: '17.5' },
    ]);
    expect((await Invoice.findById(id).lean())!.items[0]!.vatRateBasisPoints).toBe(1750);
    expect(await boxesFor(id)).toEqual(['17.5']);
  });

  it('keeps 5% as 5%', async () => {
    const id = await createDraft([
      { partNumber: 'R', description: 'reduced', quantity: '1', price: '100.00', vatRateBasisPoints: '5' },
    ]);
    expect((await Invoice.findById(id).lean())!.items[0]!.vatRateBasisPoints).toBe(500);
    expect(await boxesFor(id)).toEqual(['5']);
  });

  it('gives each line its own rate back, not the first line\'s', async () => {
    const id = await createDraft([
      { partNumber: 'A', description: 'a', quantity: '1', price: '100.00', vatRateBasisPoints: '20' },
      { partNumber: 'B', description: 'b', quantity: '1', price: '100.00', vatRateBasisPoints: '0' },
      { partNumber: 'C', description: 'c', quantity: '1', price: '100.00', vatRateBasisPoints: '5' },
      { partNumber: 'D', description: 'd', quantity: '1', price: '100.00', vatRateBasisPoints: '17.5' },
    ]);
    expect(await boxesFor(id)).toEqual(['20', '0', '5', '17.5']);
  });
});

describe('a line that never recorded a rate', () => {
  it('takes the current default when the field is absent', async () => {
    /**
     * Written straight through the driver, so the line really has no
     * vatRateBasisPoints at all -- the shape of a line stored before the field
     * existed. The invoice itself is recorded under the VAT rule, which is the
     * only case where the box is shown.
     */
    await connectToDatabase();
    const inserted = await mongoose.connection.db!.collection('invoices').insertOne({
      invoiceNumber: null,
      invoiceDate: new Date('2026-12-03T00:00:00.000Z'),
      status: 'draft',
      customerDetails: { name: 'No rate recorded', address: '1 Street' },
      vehicleDetails: { registrationNumber: 'AB12 CDE', vehicleModel: '', colour: '' },
      items: [{ partNumber: 'L', description: 'no rate', quantity: '1', pricePence: 10_000, valuePence: 10_000, grossPence: 10_000 }],
      totalValuePence: 10_000, totalVatPence: 0, totalAmountPence: 10_000,
      amountPaidPence: 0, balanceDuePence: 10_000,
      calculationRuleId: VAT_RULE,
      calculationVatRateBasisPoints: 2000,
      calculationVersion: 2,
      createdBy: new mongoose.Types.ObjectId(userId),
      createdAt: new Date(), updatedAt: new Date(),
    });

    const id = String(inserted.insertedId);
    // The distinction the fix rests on: absent through .lean(), and only then.
    const lean = await Invoice.findById(id).lean();
    expect(lean!.items[0]!.vatRateBasisPoints).toBeUndefined();

    expect(await boxesFor(id)).toEqual(['20']);
  });

  it('is told apart from a deliberate 0% on the same read', () => {
    expect(editorVatRatePercent(undefined, VAT_RULE, '20')).toBe('20');
    expect(editorVatRatePercent(null, VAT_RULE, '20')).toBe('20');
    expect(editorVatRatePercent(0, VAT_RULE, '20')).toBe('0');
  });
});

describe('an invoice whose own rule does not use per-line VAT', () => {
  it('is left exactly as it was, because its zeroes were never rate decisions', async () => {
    /**
     * This is live data, not a hypothetical: production invoice #1023 is
     * recorded under `gross-equals-value` with a line storing 0. That 0 is the
     * schema's default, written by a rule that charges no VAT -- reading it as
     * "zero-rated" would be reinterpreting history. The invoice's own recorded
     * rule is what separates the two, so this invoice still offers the default.
     *
     * The editor does not draw the VAT column for such an invoice at all, so
     * the value is neither shown nor resubmitted; this pins the behaviour
     * anyway, in case the rule is changed in Settings while the draft is open.
     */
    await confirmCalculationRule('gross-equals-value', 2000);
    const id = await createDraft([
      { partNumber: 'P', description: 'pre-VAT', quantity: '1', price: '100.00' },
    ]);

    const saved = await Invoice.findById(id).lean();
    expect(saved!.calculationRuleId).toBe('gross-equals-value');
    expect(saved!.items[0]!.vatRateBasisPoints).toBe(0);
    expect(saved!.totalVatPence).toBe(0);

    // The default, not "0%" -- unchanged from the behaviour before the fix.
    expect(await boxesFor(id)).toEqual(['20']);
    expect(editorVatRatePercent(0, 'gross-equals-value', '20')).toBe('20');
    expect(editorVatRatePercent(0, 'gross-entered-manually', '20')).toBe('20');
    expect(editorVatRatePercent(0, undefined, '20')).toBe('20');
  });
});

describe('re-opening a zero-rated draft and pressing Save', () => {
  it('leaves the rate at zero and the totals untouched', async () => {
    const id = await createDraft([
      { partNumber: 'Z', description: 'zero rated', quantity: '1', price: '100.00', vatRateBasisPoints: '0' },
      { partNumber: 'S', description: 'standard', quantity: '1', price: '100.00', vatRateBasisPoints: '20' },
    ]);

    const before = await Invoice.findById(id).lean();
    expect(before!.items.map((i) => i.vatRateBasisPoints)).toEqual([0, 2000]);
    expect(before!.totalValuePence).toBe(20_000);
    expect(before!.totalVatPence).toBe(2_000);
    expect(before!.totalAmountPence).toBe(22_000);

    const res = await saveUnchanged(id);
    expect(res.status).toBe(200);

    const after = await Invoice.findById(id).lean();
    // 1. The zero-rated line is still zero-rated, and its neighbour kept 20%.
    expect(after!.items.map((i) => i.vatRateBasisPoints)).toEqual([0, 2000]);
    expect(after!.items.map((i) => i.vatPence)).toEqual([0, 2_000]);
    // 2. No VAT appeared, and nothing was added to the total.
    expect(after!.totalVatPence).toBe(before!.totalVatPence);
    expect(after!.totalAmountPence).toBe(before!.totalAmountPence);
    expect(after!.totalValuePence).toBe(before!.totalValuePence);
    expect(after!.balanceDuePence).toBe(before!.balanceDuePence);
    // 3. And it is still the same draft, with no number allocated.
    expect(after!.status).toBe('draft');
    expect(after!.invoiceNumber).toBeNull();
  });

  it('would have added VAT before the fix, which is what makes this worth testing', async () => {
    /**
     * The old expression, applied to the same saved line. It is kept here as a
     * statement of the defect: if this ever matches what the page does again,
     * the test above is the one that fails.
     */
    const id = await createDraft([
      { partNumber: 'Z', description: 'zero rated', quantity: '1', price: '100.00', vatRateBasisPoints: '0' },
    ]);
    const saved = await Invoice.findById(id).lean();
    const stored = saved!.items[0]!.vatRateBasisPoints;

    const oldWay = stored && stored > 0 ? String(stored / 100) : '20';
    const nowWay = (await boxesFor(id))[0];

    expect(oldWay).toBe('20');
    expect(nowWay).toBe('0');
  });
});

describe('decimals survive the round trip', () => {
  it('keeps fractional quantities and fractional rates through save and re-open', async () => {
    const id = await createDraft([
      { partNumber: 'Q', description: 'half hours', quantity: '2.5', price: '10.50', vatRateBasisPoints: '17.5' },
      { partNumber: 'Z', description: 'zero rated', quantity: '1.25', price: '8.40', vatRateBasisPoints: '0' },
    ]);

    const before = await Invoice.findById(id).lean();
    expect(before!.items.map((i) => i.quantity)).toEqual(['2.5', '1.25']);
    expect(before!.items.map((i) => i.vatRateBasisPoints)).toEqual([1750, 0]);
    expect(await boxesFor(id)).toEqual(['17.5', '0']);

    expect((await saveUnchanged(id)).status).toBe(200);

    const after = await Invoice.findById(id).lean();
    expect(after!.items.map((i) => i.quantity)).toEqual(['2.5', '1.25']);
    expect(after!.items.map((i) => i.vatRateBasisPoints)).toEqual([1750, 0]);
    expect(after!.totalValuePence).toBe(before!.totalValuePence);
    expect(after!.totalVatPence).toBe(before!.totalVatPence);
    expect(after!.totalAmountPence).toBe(before!.totalAmountPence);
  });
});

describe('the edit page uses this rule rather than its own', () => {
  const PAGE = 'src/app/dashboard/invoices/[id]/edit/page.tsx';
  const source = () => readFileSync(PAGE, 'utf8');

  it('fills the box through editorVatRatePercent', () => {
    expect(source()).toContain('vatRatePercent: editorVatRatePercent(');
  });

  it('never decides a stored rate exists by truthiness', () => {
    // The exact shape of the defect, pinned so it cannot come back unnoticed.
    expect(source()).not.toContain('item.vatRateBasisPoints && item.vatRateBasisPoints > 0');
  });

  it('reads the invoice with .lean(), without which an absent rate reads as 0', () => {
    expect(source()).toContain('Invoice.findById(id).lean()');
  });
});
