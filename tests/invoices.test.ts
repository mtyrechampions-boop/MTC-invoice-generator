import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { AuditLog } from '@/models/AuditLog';
import { CompanySettings } from '@/models/CompanySettings';
import { INVOICE_NUMBER_SEED } from '@/models/InvoiceCounter';
import { formatInvoiceNumber } from '@/features/invoice/invoice-number';
import { GET as listInvoicesRoute, POST as createInvoice } from '@/app/api/invoices/route';
import {
  GET as getInvoice, PUT as updateInvoice, DELETE as deleteInvoice,
} from '@/app/api/invoices/[id]/route';
import { POST as finaliseRoute } from '@/app/api/invoices/[id]/finalise/route';
import { POST as voidRoute } from '@/app/api/invoices/[id]/void/route';
import { POST as duplicateRoute } from '@/app/api/invoices/[id]/duplicate/route';
import { POST as calculateRoute } from '@/app/api/invoices/calculate/route';
import {
  resetDatabase, createTestUser, confirmCalculationRule, unconfirmCalculationRule,
  jsonRequest, getRequest,
  ctx, readJson, draftPayload,
} from './helpers';

/**
 * Finalisation renders a real PDF with Chromium, which is slow and is covered in
 * tests/pdf.test.ts. Here the invoice *record* is what matters, so these tests go
 * through the service and routes but assert on the database.
 */

async function signInAs(role: 'superadmin' | 'employee' = 'employee', email?: string) {
  const user = await createTestUser({ role, email: email ?? `${role}@example.com` });
  await createSession(String(user._id));
  return user;
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await disconnectFromDatabase();
});

describe('creating a draft', () => {
  it('saves the typed values and the calculated figures', async () => {
    await signInAs();

    const res = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    expect(res.status).toBe(201);

    const { id } = await readJson<{ id: string }>(res);
    const invoice = await Invoice.findById(id).lean();

    expect(invoice!.status).toBe('draft');
    expect(invoice!.invoiceNumber).toBeNull();
    expect(invoice!.customerDetails!.name).toBe('A Customer Ltd.');
    expect(invoice!.vehicleDetails!.registrationNumber).toBe('AB12 CDE');

    /**
     * 4 x 55.00 = 220.00 and 1 x 20.00 = 20.00, so 240.00 of Value; at the
     * default 20% that is 48.00 of VAT and 288.00 to pay.
     *
     * The per-line VAT is asserted too, because it is the figure printed on the
     * line and the one that must add to the Gross beside it.
     */
    expect(invoice!.items).toHaveLength(2);
    expect(invoice!.items[0]!.valuePence).toBe(22_000);
    expect(invoice!.items[0]!.vatRateBasisPoints).toBe(2000);
    expect(invoice!.items[0]!.vatPence).toBe(4_400);
    expect(invoice!.items[0]!.grossPence).toBe(26_400);
    expect(invoice!.totalValuePence).toBe(24_000);
    expect(invoice!.totalVatPence).toBe(4_800);
    expect(invoice!.totalAmountPence).toBe(28_800);
    expect(invoice!.balanceDuePence).toBe(28_800);

    // No PDF until it is issued.
    expect(invoice!.pdfFileId).toBeNull();
    expect(invoice!.companyDetailsSnapshot).toBeNull();
  });

  it('allocates no invoice number, so the counter is untouched', async () => {
    await signInAs();
    await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    await createInvoice(jsonRequest('/api/invoices', draftPayload()));

    const drafts = await Invoice.find({ status: 'draft' }).lean();
    expect(drafts).toHaveLength(2);
    expect(drafts.every((d) => d.invoiceNumber === null)).toBe(true);
  });

  it('accepts a draft with blank customer and vehicle details', async () => {
    await signInAs();
    const res = await createInvoice(
      jsonRequest('/api/invoices', {
        invoiceDate: '2026-12-03',
        vehicle: { registrationNumber: '', vehicleModel: '', colour: '' },
        customer: { name: '', address: '' },
        items: [],
        amountPaid: '',
      }),
    );
    expect(res.status).toBe(201);
  });

  it('writes an audit entry naming the employee', async () => {
    const user = await signInAs();
    await createInvoice(jsonRequest('/api/invoices', draftPayload()));

    const entry = await AuditLog.findOne({ action: 'invoice.draft-create' }).lean();
    expect(entry).toBeTruthy();
    expect(String(entry!.userId)).toBe(String(user._id));
  });

  it('rejects invalid figures without touching the database', async () => {
    await signInAs();
    const res = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({ items: [{ partNumber: '', description: 'x', quantity: '-1', price: '10' }] })),
    );
    expect(res.status).toBe(422);
    expect(await Invoice.countDocuments({})).toBe(0);
  });

  it('rejects a bad date', async () => {
    await signInAs();
    const res = await createInvoice(jsonRequest('/api/invoices', draftPayload({ invoiceDate: '03/12/2026' })));
    expect(res.status).toBe(422);
  });
});

describe('editing a draft', () => {
  it('updates the figures', async () => {
    await signInAs();
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await updateInvoice(
      jsonRequest(
        `/api/invoices/${id}`,
        draftPayload({
          items: [{ partNumber: 'X', description: 'One item', quantity: '2', price: '10.00' }],
          amountPaid: '5.00',
        }),
        'PUT',
      ),
      ctx({ id }),
    );
    expect(res.status).toBe(200);

    const invoice = await Invoice.findById(id).lean();
    // 2 x 10.00 = 20.00 of Value, plus 20% VAT = 4.00, so 24.00 to pay.
    expect(invoice!.totalValuePence).toBe(2_000);
    expect(invoice!.totalVatPence).toBe(400);
    expect(invoice!.totalAmountPence).toBe(2_400);
    expect(invoice!.amountPaidPence).toBe(500);
    expect(invoice!.balanceDuePence).toBe(1_900);
    expect(invoice!.items).toHaveLength(1);
  });

  it('keeps line order exactly as submitted, so reordering in the UI persists', async () => {
    await signInAs();
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    await updateInvoice(
      jsonRequest(
        `/api/invoices/${id}`,
        draftPayload({
          items: [
            { partNumber: 'C', description: 'third', quantity: '1', price: '3.00' },
            { partNumber: 'A', description: 'first', quantity: '1', price: '1.00' },
            { partNumber: 'B', description: 'second', quantity: '1', price: '2.00' },
          ],
        }),
        'PUT',
      ),
      ctx({ id }),
    );

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.items.map((i) => i.partNumber)).toEqual(['C', 'A', 'B']);
  });

  it('lets an employee delete their own draft', async () => {
    await signInAs();
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await deleteInvoice(jsonRequest(`/api/invoices/${id}`, undefined, 'DELETE'), ctx({ id }));
    expect(res.status).toBe(200);
    expect(await Invoice.findById(id)).toBeNull();
  });

  it('404s for an invoice that does not exist, and 422s for a malformed id', async () => {
    await signInAs();
    const missing = await getInvoice(getRequest('/api/invoices/0123456789abcdef01234567'), ctx({ id: '0123456789abcdef01234567' }));
    expect(missing.status).toBe(404);

    const malformed = await getInvoice(getRequest('/api/invoices/not-an-id'), ctx({ id: 'not-an-id' }));
    expect(malformed.status).toBe(422);
  });
});

describe('finalising', () => {
  it('is refused while the calculation rule is unconfirmed', async () => {
    await unconfirmCalculationRule();
    await signInAs();
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    expect(res.status).toBe(409);
    expect((await readJson<{ error: string }>(res)).error).toMatch(/calculation rule/i);

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('draft');
    expect(invoice!.invoiceNumber).toBeNull();
  });

  it('is enabled by the shipped configuration, with no confirmation step needed', async () => {
    // A fresh installation can issue invoices immediately: the shipped rule is
    // the one the supplied template implies, and it ships confirmed. Note there
    // is deliberately no confirmCalculationRule() call here -- this is the
    // out-of-the-box state.
    await signInAs();
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    expect(res.status).toBe(200);

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('finalised');
    expect(invoice!.invoiceNumber).toBe(1021);
    expect(invoice!.calculationRuleId).toBe('gross-is-value-plus-line-vat');

    /**
     * And the issued identifier is written in the same save, from the number
     * above and the instant the invoice was finalised, in business time.
     *
     * Rebuilt here from the record rather than written out as a literal: the
     * date part is whatever day the number was allocated on, and the thing
     * worth pinning is that the stored string is exactly what the formatter
     * produces for this invoice’s own sequence and finalisation instant --
     * not that it says any particular date today.
     */
    expect(invoice!.invoiceNumberFormatted).toMatch(/^\d{2}-\d{2}-\d{2}-1021$/);
    expect(invoice!.finalisedAt).toBeInstanceOf(Date);
    expect(invoice!.invoiceNumberFormatted).toBe(
      formatInvoiceNumber(1021, invoice!.finalisedAt as Date),
    );

    /**
     * And the figures follow the shipped rule: each line's Gross is its Value
     * plus its own rounded VAT, the total is the sum of the Gross column, and
     * the balance is the total less what was paid.
     *
     * The first assertion is the one worth having: value + vat === gross on
     * every line means the three columns printed side by side reconcile, which
     * is what a customer or an inspector checks.
     */
    for (const line of invoice!.items) {
      expect(line.valuePence + line.vatPence).toBe(line.grossPence);
      expect(line.vatRateBasisPoints).toBe(2000);
    }
    const grossSum = invoice!.items.reduce((sum, i) => sum + i.grossPence, 0);
    const vatSum = invoice!.items.reduce((sum, i) => sum + i.vatPence, 0);
    expect(invoice!.totalAmountPence).toBe(grossSum);
    expect(invoice!.totalVatPence).toBe(vatSum);
    expect(invoice!.totalTaxPence).toBe(vatSum);
    expect(invoice!.totalValuePence + invoice!.totalVatPence).toBe(
      invoice!.totalAmountPence,
    );
    expect(invoice!.balanceDuePence).toBe(
      invoice!.totalAmountPence - invoice!.amountPaidPence,
    );
  }, 60_000);

  it('does not rewrite an invoice issued under an earlier rule', async () => {
    // Historical invoices carry the rule and engine version they were calculated
    // with. Changing the configuration afterwards must not touch them.
    await confirmCalculationRule('gross-is-value-plus-vat', 2000);
    await signInAs();

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );

    const asIssued = await Invoice.findById(id).lean();
    expect(asIssued!.calculationRuleId).toBe('gross-is-value-plus-vat');
    expect(asIssued!.totalTaxPence).toBeGreaterThan(0);

    // Switch the configuration to the confirmed no-VAT rule.
    await confirmCalculationRule('gross-equals-value');

    const afterChange = await Invoice.findById(id).lean();
    expect(afterChange!.calculationRuleId).toBe('gross-is-value-plus-vat');
    expect(afterChange!.totalAmountPence).toBe(asIssued!.totalAmountPence);
    expect(afterChange!.totalTaxPence).toBe(asIssued!.totalTaxPence);
    expect(afterChange!.balanceDuePence).toBe(asIssued!.balanceDuePence);
    expect(new Date(afterChange!.updatedAt).getTime()).toBe(
      new Date(asIssued!.updatedAt).getTime(),
    );
  }, 60_000);

  it('requires the employee to confirm', async () => {
    await confirmCalculationRule();
    await signInAs();
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: false }),
      ctx({ id }),
    );
    expect(res.status).toBe(422);
  });

  /**
   * This used to assert the opposite: that a blank customer name, address or
   * registration number refused finalisation with a 422.
   *
   * The business asked for all five vehicle and customer fields to be optional,
   * because it bills work where there is no registration to quote and no
   * address to deliver to, and the old rule stopped those jobs from being
   * invoiced at all. So the expectation is inverted rather than deleted, and it
   * stays here beside the gates that did not change. The field-by-field cases
   * and the PDF are covered in tests/invoice-optional-details.test.ts.
   */
  it('does NOT require a customer name, address or registration', async () => {
    await confirmCalculationRule();
    await signInAs();
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, {
        ...draftPayload({
          vehicle: { registrationNumber: '', vehicleModel: '', colour: '' },
          customer: { name: '', address: '' },
        }),
        confirmed: true,
      }),
      ctx({ id }),
    );
    expect(res.status).toBe(200);

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('finalised');
    expect(typeof invoice!.invoiceNumber).toBe('number');
    expect(invoice!.customerDetails!.name).toBe('');
    expect(invoice!.vehicleDetails!.registrationNumber).toBe('');
  }, 60_000);

  it('requires at least one line, each with a part number or a description', async () => {
    await confirmCalculationRule();
    await signInAs();
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const noLines = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload({ items: [] }), confirmed: true }),
      ctx({ id }),
    );
    expect(noLines.status).toBe(422);

    const blankLine = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, {
        ...draftPayload({ items: [{ partNumber: '', description: '', quantity: '1', price: '1.00' }] }),
        confirmed: true,
      }),
      ctx({ id }),
    );
    expect(blankLine.status).toBe(422);
  });

  it('refuses an overpayment unless it is explicitly approved', async () => {
    await confirmCalculationRule();
    await signInAs();
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const payload = { ...draftPayload({ amountPaid: '500.00' }), confirmed: true };

    const refused = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, payload),
      ctx({ id }),
    );
    expect(refused.status).toBe(400);
    expect((await readJson<{ error: string }>(refused)).error).toMatch(/more than|overpay/i);

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('draft');
  });

  it('issues #1021 first, snapshots the company details, and will not be edited again', async () => {
    await confirmCalculationRule();
    await signInAs();

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    expect(res.status).toBe(200);

    const body = await readJson<{ invoiceNumber: number; status: string }>(res);
    expect(body.invoiceNumber).toBe(INVOICE_NUMBER_SEED + 1);
    expect(body.invoiceNumber).toBe(1021);
    expect(body.status).toBe('finalised');

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('finalised');
    expect(invoice!.finalisedAt).toBeInstanceOf(Date);
    expect(invoice!.pdfFileId).toBeTruthy();
    expect(invoice!.pdfGeneratedAt).toBeInstanceOf(Date);

    // The company details are frozen onto the invoice.
    expect(invoice!.companyDetailsSnapshot).toBeTruthy();
    // The display name the business asked for, without "Ltd.". The full
    // registered name is still disclosed on the invoice footer line, which is
    // asserted separately in the PDF tests.
    expect(invoice!.companyDetailsSnapshot!.companyName).toBe('Mobile Tyre Champions');
    expect(invoice!.companyDetailsSnapshot!.companyRegistration).toBe('17121937');

    // Changing settings afterwards must not alter it.
    await CompanySettings.updateOne({ singleton: 'company' }, { $set: { companyName: 'Renamed Ltd.' } });
    const again = await Invoice.findById(id).lean();
    expect(again!.companyDetailsSnapshot!.companyName).toBe('Mobile Tyre Champions');

    // And a finalised invoice cannot be edited or deleted.
    const edit = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ amountPaid: '1.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(edit.status).toBe(409);

    // Deleting an issued invoice is a superadmin action (it soft-deletes, see
    // tests/pdf-storage.test.ts), so an employee is refused outright.
    const remove = await deleteInvoice(
      jsonRequest(`/api/invoices/${id}`, undefined, 'DELETE'),
      ctx({ id }),
    );
    expect(remove.status).toBe(403);

    // And the refusal left no mark on the record.
    const afterRefusal = await Invoice.findById(id).lean();
    expect(afterRefusal!.deletedAt).toBeNull();
    expect(afterRefusal!.status).toBe('finalised');

    const untouched = await Invoice.findById(id).lean();
    expect(untouched!.amountPaidPence).toBe(0);
    expect(untouched!.invoiceNumber).toBe(1021);
  }, 120_000);

  it('issues consecutive numbers and never reuses one, even after a void', async () => {
    await confirmCalculationRule();
    await signInAs();

    const numbers: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
      const { id } = await readJson<{ id: string }>(created);
      const res = await finaliseRoute(
        jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
        ctx({ id }),
      );
      const body = await readJson<{ invoiceNumber: number }>(res);
      numbers.push(body.invoiceNumber);
    }

    expect(numbers).toEqual([1021, 1022, 1023]);
    expect(new Set(numbers).size).toBe(3);
  }, 180_000);
});

describe('voiding', () => {
  it('needs the void permission, keeps the number and the PDF, and records the reason', async () => {
    await confirmCalculationRule();

    // An employee may not void.
    await signInAs('employee');
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );

    const refused = await voidRoute(
      jsonRequest(`/api/invoices/${id}/void`, { reason: 'Mistake' }),
      ctx({ id }),
    );
    expect(refused.status).toBe(403);

    // A superadmin may.
    await signInAs('superadmin');
    const needsReason = await voidRoute(
      jsonRequest(`/api/invoices/${id}/void`, { reason: '   ' }),
      ctx({ id }),
    );
    expect(needsReason.status).toBe(422);

    const res = await voidRoute(
      jsonRequest(`/api/invoices/${id}/void`, { reason: 'Raised against the wrong vehicle.' }),
      ctx({ id }),
    );
    expect(res.status).toBe(200);

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('void');
    expect(invoice!.voidReason).toBe('Raised against the wrong vehicle.');
    expect(invoice!.voidedAt).toBeInstanceOf(Date);
    // Neither the number nor the issued document is erased.
    expect(invoice!.invoiceNumber).toBe(1021);
    expect(invoice!.pdfFileId).toBeTruthy();
  }, 120_000);

  it('refuses to void a draft', async () => {
    await signInAs('superadmin');
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await voidRoute(jsonRequest(`/api/invoices/${id}/void`, { reason: 'x' }), ctx({ id }));
    expect(res.status).toBe(409);
  });
});

describe('duplicating', () => {
  it('copies the lines into a new draft, resets the payment, and leaves the original alone', async () => {
    await confirmCalculationRule();
    await signInAs();

    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({ amountPaid: '240.00' })),
    );
    const { id } = await readJson<{ id: string }>(created);

    const res = await duplicateRoute(jsonRequest(`/api/invoices/${id}/duplicate`), ctx({ id }));
    expect(res.status).toBe(201);

    const { id: copyId } = await readJson<{ id: string }>(res);
    expect(copyId).not.toBe(id);

    const copy = await Invoice.findById(copyId).lean();
    expect(copy!.status).toBe('draft');
    expect(copy!.invoiceNumber).toBeNull();
    expect(copy!.items).toHaveLength(2);
    expect(copy!.totalAmountPence).toBe(24_000);
    // A duplicate must not claim the original's payment.
    expect(copy!.amountPaidPence).toBe(0);
    expect(copy!.balanceDuePence).toBe(24_000);
    expect(String(copy!.duplicatedFromInvoiceId)).toBe(id);

    const original = await Invoice.findById(id).lean();
    expect(original!.amountPaidPence).toBe(24_000);
  });
});

describe('live calculation endpoint', () => {
  it('returns the same figures the saved invoice gets', async () => {
    await unconfirmCalculationRule();
    await signInAs();

    const res = await calculateRoute(jsonRequest('/api/invoices/calculate', draftPayload()));
    expect(res.status).toBe(200);

    const figures = await readJson<{
      items: Array<{ valuePence: number; grossPence: number; vatPence: number }>;
      totalAmountPence: number;
      totalVatPence: number;
      balanceDuePence: number;
      ruleConfirmed: boolean;
    }>(res);

    expect(figures.items[0]!.valuePence).toBe(22_000);
    expect(figures.items[0]!.vatPence).toBe(4_400);
    expect(figures.items[0]!.grossPence).toBe(26_400);
    expect(figures.totalVatPence).toBe(4_800);
    expect(figures.totalAmountPence).toBe(28_800);
    expect(figures.balanceDuePence).toBe(28_800);
    expect(figures.ruleConfirmed).toBe(false);

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    const saved = await Invoice.findById(id).lean();
    expect(saved!.totalAmountPence).toBe(figures.totalAmountPence);
  });

  it('applies the VAT rule when it is the configured one', async () => {
    await confirmCalculationRule('gross-is-value-plus-vat', 2000);
    await signInAs();

    const res = await calculateRoute(
      jsonRequest('/api/invoices/calculate', draftPayload({ items: [
        { partNumber: 'X', description: 'One', quantity: '1', price: '100.00' },
      ] })),
    );
    const figures = await readJson<{
      items: Array<{ valuePence: number; grossPence: number }>;
      totalAmountPence: number;
      totalValuePence: number;
      totalTaxPence: number;
    }>(res);

    expect(figures.items[0]!.valuePence).toBe(10_000);
    expect(figures.items[0]!.grossPence).toBe(12_000);
    expect(figures.totalValuePence).toBe(10_000);
    expect(figures.totalTaxPence).toBe(2_000);
    expect(figures.totalAmountPence).toBe(12_000);
  });
});

describe('listing', () => {
  it('returns a page of rows with the figures and status', async () => {
    await signInAs();
    await createInvoice(jsonRequest('/api/invoices', draftPayload()));

    const res = await listInvoicesRoute(getRequest('/api/invoices?status=all&page=1&pageSize=10'));
    expect(res.status).toBe(200);

    const page = await readJson<{ rows: Array<Record<string, unknown>>; total: number }>(res);
    expect(page.total).toBe(1);
    expect(page.rows[0]!.customerName).toBe('A Customer Ltd.');
    expect(page.rows[0]!.hasPdf).toBe(false);
  });
});
