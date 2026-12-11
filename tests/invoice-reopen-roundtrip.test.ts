import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { POST as createInvoice } from '@/app/api/invoices/route';
import { POST as calculateRoute } from '@/app/api/invoices/calculate/route';
import {
  resetDatabase, createTestUser, confirmCalculationRule,
  jsonRequest, readJson, draftPayload,
} from './helpers';
import { editorVatRatePercent, getVatOptions } from '@/features/invoice/service';
import { formatAmount, formatQuantity } from '@/lib/money';
import { toDateInputValue } from '@/lib/utils';

/**
 * REOPENING A DRAFT MUST PRODUCE A PAYLOAD THE SERVER ACCEPTS
 * ===========================================================
 *
 * The invoice editor recalculates on the server. Every keystroke posts the whole
 * form to /api/invoices/calculate, and that endpoint validates with
 * `invoiceDraftSchema` -- so a form field holding a value the schema refuses
 * does not fail once, it fails on every keystroke, and the editor can never show
 * a total or let the invoice be finalised.
 *
 * The dangerous direction is reopening. A new invoice is filled from blank
 * strings and whatever the user types, but a reopened draft is filled from the
 * DATABASE, through the edit page's mapping:
 *
 *   pricePence 123456  --formatAmount-->  "1,234.56"  --moneyString-->  ?
 *   quantity "4.5"     --formatQuantity-->  "4.5"     --quantityString-->  ?
 *   vatRateBasisPoints --editorVatRatePercent-->  "20"  --vatRateBasisPoints-->  ?
 *   invoiceDate (Date) --toDateInputValue-->  "2026-12-03"  --dateOnly-->  ?
 *
 * Each of those is a separate formatter with its own idea of what a number looks
 * like, and the schema that reads them back is written independently. Nothing
 * else in the suite pins the two together, so a value that survives being saved
 * but not being re-read would show up only as a 422 in production, on somebody's
 * real invoice, with the generic message the editor used to print.
 *
 * These tests drive the real create route, re-read the record exactly as the
 * edit page does, build the payload exactly as InvoiceEditor builds it, and post
 * it to the real calculate route. Anything other than 200 is the bug.
 */

async function signIn() {
  const user = await createTestUser({ role: 'superadmin', email: 'roundtrip@example.com' });
  await createSession(String(user._id));
  return user;
}

/**
 * The edit page's mapping and the editor's payload, together.
 *
 * Kept deliberately close to src/app/dashboard/invoices/[id]/edit/page.tsx and
 * the `payload` memo in InvoiceEditor: if either changes shape, this should be
 * changed with it, and that is the point -- the two have to agree.
 */
async function reopenAndBuildPayload(invoiceId: string, rule: { usesVatRate: boolean; grossIsManual: boolean }) {
  // .lean(), as the edit page reads it: a hydrated document would have applied
  // the schema default and hidden a genuinely absent rate.
  const invoice = await Invoice.findById(invoiceId).lean();
  if (!invoice) throw new Error('the draft was not saved');
  const vat = await getVatOptions();

  const items = (invoice.items ?? []).map((item) => ({
    partNumber: item.partNumber ?? '',
    description: item.description ?? '',
    quantity: formatQuantity(item.quantity ?? '0'),
    price: formatAmount(item.pricePence ?? 0),
    grossOverride: formatAmount(item.grossPence ?? 0),
    vatRatePercent: editorVatRatePercent(
      item.vatRateBasisPoints,
      invoice.calculationRuleId,
      vat.defaultVatRatePercent,
    ),
  }));

  return {
    invoiceDate: toDateInputValue(invoice.invoiceDate),
    vehicle: {
      registrationNumber: invoice.vehicleDetails?.registrationNumber ?? '',
      vehicleModel: invoice.vehicleDetails?.vehicleModel ?? '',
      colour: invoice.vehicleDetails?.colour ?? '',
    },
    customer: {
      name: invoice.customerDetails?.name ?? '',
      address: invoice.customerDetails?.address ?? '',
      email: invoice.customerDetails?.email ?? '',
    },
    items: items.map((i) => ({
      partNumber: i.partNumber,
      description: i.description,
      quantity: i.quantity,
      price: i.price,
      ...(rule.grossIsManual ? { grossOverride: i.grossOverride } : {}),
      ...(rule.usesVatRate ? { vatRateBasisPoints: i.vatRatePercent } : {}),
    })),
    amountPaid: formatAmount(invoice.amountPaidPence ?? 0),
    customerId: invoice.customerId ? String(invoice.customerId) : null,
    vehicleId: invoice.vehicleId ? String(invoice.vehicleId) : null,
  };
}

/** Post a payload to the real calculate route and report what came back. */
async function calculate(payload: unknown) {
  const res = await calculateRoute(jsonRequest('/api/invoices/calculate', payload));
  const body = await readJson<{ error?: string; fields?: Record<string, string>; totalAmountPence?: number }>(res);
  return { status: res.status, body };
}

afterAll(async () => {
  await disconnectFromDatabase();
});

describe('a draft reopened in the editor', () => {
  beforeEach(async () => {
    await resetDatabase();
    // The rule the live deployment uses, which carries a VAT number.
    await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
    await signIn();
  });

  const RULE = { usesVatRate: true, grossIsManual: false };

  /**
   * The case that matters most: an invoice over £1,000.
   *
   * formatAmount puts thousands separators in -- 123456 becomes "1,234.56" --
   * and moneyString has to accept its own application's formatting back.
   */
  it('recalculates when a line costs four figures', async () => {
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        items: [{ partNumber: 'ALLOY-20', description: '20" alloy wheel', quantity: '1', price: '1234.56' }],
        amountPaid: '0',
      })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    const payload = await reopenAndBuildPayload(id, RULE);
    // Proof the formatter really did group it, so this test is testing something.
    expect(payload.items[0].price).toBe('1,234.56');

    const { status, body } = await calculate(payload);
    expect(
      status,
      `calculate rejected a reopened draft: ${JSON.stringify(body.fields ?? body.error)}`,
    ).toBe(200);
  });

  it('recalculates when the invoice runs to five and six figures', async () => {
    for (const price of ['12345.67', '123456.78', '999999.99']) {
      await resetDatabase();
      await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
      await signIn();

      const created = await createInvoice(
        jsonRequest('/api/invoices', draftPayload({
          items: [{ partNumber: 'P', description: 'Big job', quantity: '1', price }],
          amountPaid: '0',
        })),
      );
      expect(created.status).toBe(201);
      const { id } = await readJson<{ id: string }>(created);

      const payload = await reopenAndBuildPayload(id, RULE);
      const { status, body } = await calculate(payload);
      expect(
        status,
        `price ${price} came back as ${payload.items[0].price} and was rejected: ${JSON.stringify(body.fields ?? body.error)}`,
      ).toBe(200);
    }
  });

  it('recalculates when a four-figure payment has already been taken', async () => {
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        items: [{ partNumber: 'P', description: 'Work', quantity: '1', price: '5000.00' }],
        amountPaid: '2500.00',
      })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    const payload = await reopenAndBuildPayload(id, RULE);
    expect(payload.amountPaid).toBe('2,500.00');

    const { status, body } = await calculate(payload);
    expect(
      status,
      `a reopened draft with a payment taken was rejected: ${JSON.stringify(body.fields ?? body.error)}`,
    ).toBe(200);
  });

  it('recalculates with a fractional quantity and a zero-rated line', async () => {
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        items: [
          { partNumber: 'OIL', description: 'Oil, by the litre', quantity: '4.5', price: '9.99', vatRateBasisPoints: '20' },
          { partNumber: 'BOOK', description: 'Zero-rated item', quantity: '1', price: '10.00', vatRateBasisPoints: '0' },
        ],
        amountPaid: '0',
      })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    const payload = await reopenAndBuildPayload(id, RULE);
    expect(payload.items[0].quantity).toBe('4.5');
    // A deliberate 0% must come back as "0", not as the configured default.
    expect(payload.items[1].vatRateBasisPoints).toBe('0');

    const { status, body } = await calculate(payload);
    expect(
      status,
      `a reopened draft with a fractional quantity was rejected: ${JSON.stringify(body.fields ?? body.error)}`,
    ).toBe(200);
  });

  it('recalculates when the draft carries no vehicle or customer details at all', async () => {
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        vehicle: { registrationNumber: '', vehicleModel: '', colour: '' },
        customer: { name: '', address: '', email: '' },
        items: [{ partNumber: 'P', description: 'Work', quantity: '1', price: '10.00' }],
        amountPaid: '0',
      })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    const { status, body } = await calculate(await reopenAndBuildPayload(id, RULE));
    expect(status, `${JSON.stringify(body.fields ?? body.error)}`).toBe(200);
  });

  /**
   * The same round trip under the rule where the employee types the Gross, so
   * grossOverride is in the payload and goes through formatAmount too.
   */
  it('recalculates a four-figure gross under the manual-gross rule', async () => {
    await resetDatabase();
    await confirmCalculationRule('gross-entered-manually', 2000);
    await signIn();

    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        items: [{ partNumber: 'P', description: 'Work', quantity: '2', price: '900.00', grossOverride: '1800.00' }],
        amountPaid: '0',
      })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    const payload = await reopenAndBuildPayload(id, { usesVatRate: false, grossIsManual: true });
    const { status, body } = await calculate(payload);
    expect(
      status,
      `gross ${payload.items[0].grossOverride} was rejected: ${JSON.stringify(body.fields ?? body.error)}`,
    ).toBe(200);
  });
});
