import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { connectToDatabase, disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { InvoiceCounter, INVOICE_NUMBER_COUNTER, INVOICE_NUMBER_SEED } from '@/models/InvoiceCounter';
import { allocateInvoiceNumber, peekNextInvoiceNumber } from '@/features/invoice/service';
import { listInvoices, buildInvoiceFilter } from '@/features/invoice/queries';
import { renderInvoiceHtml } from '@/features/invoice/render-html';
import { renderInvoiceEmail, invoiceEmailSubject } from '@/lib/email/invoice-template';
import { TEMPLATE_DEFAULTS } from '@/models/CompanySettings';
import { pdfDownloadFilename, pdfFilename } from '@/lib/utils';
import type { InvoiceRenderModel } from '@/features/invoice/types';
import {
  BUSINESS_TIME_ZONE,
  INVOICE_NUMBER_PATTERN,
  InvoiceNumberError,
  formatInvoiceNumber,
  invoiceNumberDatePart,
  invoiceNumberLabel,
  provisionalInvoiceNumber,
  sequenceFromInvoiceNumber,
} from '@/features/invoice/invoice-number';
import {
  resetDatabase, createTestUser, confirmCalculationRule, jsonRequest, getRequest,
  ctx, readJson, draftPayload,
} from './helpers';
import { POST as createInvoice } from '@/app/api/invoices/route';
import { PUT as updateInvoice } from '@/app/api/invoices/[id]/route';

/**
 * THE DATE-BASED INVOICE NUMBER
 * =============================
 *
 * The format is DD-MM-YY-SEQUENCE. The half of that which could go wrong
 * quietly is the sequence, and it is unchanged: these tests exist to prove that
 * adding a date in front of it changed nothing about how it is allocated, and
 * that the date itself is the business's date rather than the server's.
 *
 * Most of this is deliberately not an end-to-end finalisation. Finalising
 * renders a real PDF with Chromium and is covered where that is the point; here
 * the counter, the stored record and the strings the customer sees are what
 * matter, so they are exercised directly.
 */

const USER_ID = '507f1f77bcf86cd799439011';

function invoiceRecord(overrides: Record<string, unknown> = {}) {
  return {
    invoiceDate: new Date('2026-12-15T00:00:00.000Z'),
    status: 'finalised' as const,
    createdBy: USER_ID,
    totalAmountPence: 0,
    totalValuePence: 0,
    totalTaxPence: 0,
    amountPaidPence: 0,
    balanceDuePence: 0,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// The format itself. No database: these are the rules of the string.
// ---------------------------------------------------------------------------

describe('the DD-MM-YY-SEQUENCE format', () => {
  it('builds the number in the specification’s example', () => {
    // 15 December 2026, midday, so no zone can move the day.
    const at = new Date('2026-12-15T12:00:00.000Z');
    expect(formatInvoiceNumber(1035, at)).toBe('15-12-26-1035');
    expect(formatInvoiceNumber(1036, at)).toBe('15-12-26-1036');
    expect(formatInvoiceNumber(1037, new Date('2026-12-16T12:00:00.000Z'))).toBe('16-12-26-1037');
  });

  it('pads the day and the month and keeps two digits of the year', () => {
    expect(formatInvoiceNumber(1, new Date('2027-01-02T12:00:00.000Z'))).toBe('02-01-27-1');
    expect(formatInvoiceNumber(42, new Date('2030-09-09T12:00:00.000Z'))).toBe('09-09-30-42');
    // A year ending in 00 stays two zeroes rather than collapsing to one.
    expect(invoiceNumberDatePart(new Date('2100-03-04T12:00:00.000Z'))).toBe('04-03-00');
  });

  it('carries a sequence of any width, because the counter is not capped', () => {
    const at = new Date('2026-12-15T12:00:00.000Z');
    expect(formatInvoiceNumber(999, at)).toBe('15-12-26-999');
    expect(formatInvoiceNumber(1_000_000, at)).toBe('15-12-26-1000000');
  });

  it('matches its own pattern, and the pattern rejects what is not one', () => {
    expect(INVOICE_NUMBER_PATTERN.test(formatInvoiceNumber(1035, new Date()))).toBe(true);
    for (const bad of ['1035', '#1035', '15-12-2026-1035', '5-12-26-1035', '15-12-26-', 'a5-12-26-1']) {
      expect(INVOICE_NUMBER_PATTERN.test(bad)).toBe(false);
    }
  });

  it('reads the sequence back out of a formatted number', () => {
    expect(sequenceFromInvoiceNumber('15-12-26-1035')).toBe(1035);
    expect(sequenceFromInvoiceNumber('09-09-30-42')).toBe(42);
    expect(sequenceFromInvoiceNumber('#1024')).toBeNull();
    expect(sequenceFromInvoiceNumber('nonsense')).toBeNull();
  });

  it('refuses to build a number from anything that is not a positive whole sequence', () => {
    const at = new Date('2026-12-15T12:00:00.000Z');
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => formatInvoiceNumber(bad, at)).toThrow(InvoiceNumberError);
    }
    expect(() => formatInvoiceNumber(1035, new Date('not a date'))).toThrow(InvoiceNumberError);
  });
});

// ---------------------------------------------------------------------------
// Month, year and day boundaries, and the business time zone.
// ---------------------------------------------------------------------------

describe('date boundaries', () => {
  it('rolls the month and the year over correctly', () => {
    expect(formatInvoiceNumber(1, new Date('2026-12-31T12:00:00.000Z'))).toBe('31-12-26-1');
    expect(formatInvoiceNumber(2, new Date('2027-01-01T12:00:00.000Z'))).toBe('01-01-27-2');
    expect(formatInvoiceNumber(3, new Date('2026-01-31T12:00:00.000Z'))).toBe('31-01-26-3');
    expect(formatInvoiceNumber(4, new Date('2026-02-28T12:00:00.000Z'))).toBe('28-02-26-4');
    // 2028 is a leap year, so the 29th exists and must not become 01-03.
    expect(formatInvoiceNumber(5, new Date('2028-02-29T12:00:00.000Z'))).toBe('29-02-28-5');
  });

  /**
   * The reason the zone is named at all.
   *
   * Through British Summer Time the UK is an hour ahead of UTC, so the first
   * hour of a UK day is still the previous day in UTC. An invoice issued at
   * 00:30 on 1 July 2026 is a 1 July invoice to the business and a 30 June
   * instant to the server, and the number has to say what the business says.
   */
  it('uses the business day, not the server’s UTC day, through British Summer Time', () => {
    const justAfterMidnightInLondon = new Date('2026-06-30T23:30:00.000Z');
    expect(invoiceNumberDatePart(justAfterMidnightInLondon)).toBe('01-07-26');
    expect(justAfterMidnightInLondon.getUTCDate()).toBe(30); // what a naive build would use

    // And the last half-hour of the UK day is still that day.
    const justBeforeMidnightInLondon = new Date('2026-06-30T22:30:00.000Z');
    expect(invoiceNumberDatePart(justBeforeMidnightInLondon)).toBe('30-06-26');
  });

  it('agrees with UTC in winter, when London is on GMT', () => {
    expect(invoiceNumberDatePart(new Date('2026-12-15T23:30:00.000Z'))).toBe('15-12-26');
    expect(invoiceNumberDatePart(new Date('2026-12-16T00:30:00.000Z'))).toBe('16-12-26');
  });

  it('names one zone, so nothing can disagree about when a day starts', () => {
    expect(BUSINESS_TIME_ZONE).toBe('Europe/London');
  });
});

// ---------------------------------------------------------------------------
// What gets printed, for new invoices and for the ones already issued.
// ---------------------------------------------------------------------------

describe('what an invoice is called on screen', () => {
  it('prints the issued format for an invoice that has one', () => {
    expect(invoiceNumberLabel({ invoiceNumber: 1035, invoiceNumberFormatted: '15-12-26-1035' }))
      .toBe('15-12-26-1035');
  });

  it('prints a pre-format invoice exactly as it always was', () => {
    expect(invoiceNumberLabel({ invoiceNumber: 1024, invoiceNumberFormatted: null })).toBe('#1024');
    expect(invoiceNumberLabel({ invoiceNumber: 1024 })).toBe('#1024');
    expect(invoiceNumberLabel({ invoiceNumber: 1024, invoiceNumberFormatted: '   ' })).toBe('#1024');
  });

  it('has nothing to print for a draft', () => {
    expect(invoiceNumberLabel({ invoiceNumber: null, invoiceNumberFormatted: null })).toBeNull();
    expect(invoiceNumberLabel({})).toBeNull();
  });

  it('shows a draft what it would be issued as, without reserving it', async () => {
    await connectToDatabase();
    await InvoiceCounter.deleteMany({});
    const before = await peekNextInvoiceNumber();
    const preview = provisionalInvoiceNumber(before, new Date('2026-12-15T12:00:00.000Z'));
    expect(preview).toBe(`15-12-26-${before}`);
    // Looking does not consume: the counter is where it was.
    expect(await peekNextInvoiceNumber()).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// The filenames. One names stored bytes; the other names a download.
// ---------------------------------------------------------------------------

describe('file names', () => {
  it('names a download after the issued number and a stored file after the sequence', () => {
    expect(pdfDownloadFilename('15-12-26-1035')).toBe('MTC-Invoice-15-12-26-1035.pdf');
    expect(pdfFilename(1035)).toBe('MTC-Invoice-1035.pdf');
  });

  it('drops the hash from a pre-format label, so old downloads are named as before', () => {
    expect(pdfDownloadFilename('#1024')).toBe('MTC-Invoice-1024.pdf');
    expect(pdfFilename(1024)).toBe('MTC-Invoice-1024.pdf');
  });

  it('cannot carry a separator or a quote into a Content-Disposition header', () => {
    expect(pdfDownloadFilename('../../etc/passwd')).toBe('MTC-Invoice-etcpasswd.pdf');
    expect(pdfDownloadFilename('1035"; x="y')).toBe('MTC-Invoice-1035xy.pdf');
    expect(pdfDownloadFilename(null)).toBe('MTC-Invoice.pdf');
    expect(pdfDownloadFilename('')).toBe('MTC-Invoice.pdf');
  });
});

// ---------------------------------------------------------------------------
// The counter. Unchanged, and these tests are here to prove it stayed that way.
// ---------------------------------------------------------------------------

describe('the global sequence, with the date in front of it', () => {
  beforeEach(async () => {
    await connectToDatabase();
    await InvoiceCounter.deleteMany({});
    await Invoice.deleteMany({});
  });

  it('continues from whatever the existing production counter holds', async () => {
    // Exactly the shape of the live counter document, at the value the business
    // has reached. Nothing is reset and nothing starts again at 1001.
    await InvoiceCounter.create({ counterName: INVOICE_NUMBER_COUNTER, currentValue: 1034 });

    expect(await peekNextInvoiceNumber()).toBe(1035);
    const first = await allocateInvoiceNumber();
    expect(first).toBe(1035);
    expect(formatInvoiceNumber(first, new Date('2026-12-15T12:00:00.000Z'))).toBe('15-12-26-1035');

    const second = await allocateInvoiceNumber();
    expect(second).toBe(1036);
    expect(formatInvoiceNumber(second, new Date('2026-12-15T12:00:00.000Z'))).toBe('15-12-26-1036');

    // A new day does not restart the sequence.
    const third = await allocateInvoiceNumber();
    expect(formatInvoiceNumber(third, new Date('2026-12-16T12:00:00.000Z'))).toBe('16-12-26-1037');
  });

  it('does not reset daily, monthly or yearly', async () => {
    await InvoiceCounter.create({ counterName: INVOICE_NUMBER_COUNTER, currentValue: 1034 });
    const days = [
      '2026-12-31T12:00:00.000Z',
      '2027-01-01T12:00:00.000Z',
      '2027-02-01T12:00:00.000Z',
      '2028-01-01T12:00:00.000Z',
    ];
    const issued: string[] = [];
    for (const day of days) {
      issued.push(formatInvoiceNumber(await allocateInvoiceNumber(), new Date(day)));
    }
    expect(issued).toEqual([
      '31-12-26-1035',
      '01-01-27-1036',
      '01-02-27-1037',
      '01-01-28-1038',
    ]);
  });

  it('issues no duplicate under concurrent creation, formatted or otherwise', async () => {
    const CONCURRENCY = 40;
    const at = new Date('2026-12-15T12:00:00.000Z');
    const numbers = await Promise.all(
      Array.from({ length: CONCURRENCY }, () => allocateInvoiceNumber()),
    );
    const formatted = numbers.map((n) => formatInvoiceNumber(n, at));

    expect(new Set(numbers).size).toBe(CONCURRENCY);
    expect(new Set(formatted).size).toBe(CONCURRENCY);
    // Contiguous from the seed: nothing skipped, nothing handed out twice.
    expect([...numbers].sort((a, b) => a - b)).toEqual(
      Array.from({ length: CONCURRENCY }, (_, i) => INVOICE_NUMBER_SEED + 1 + i),
    );
  });

  it('refuses to store two invoices answering to the same issued number', async () => {
    await Invoice.create(invoiceRecord({ invoiceNumber: 1035, invoiceNumberFormatted: '15-12-26-1035' }));
    await expect(
      Invoice.create(invoiceRecord({ invoiceNumber: 1036, invoiceNumberFormatted: '15-12-26-1035' })),
    ).rejects.toThrow();
  });

  it('lets every draft and every pre-format invoice share a null', async () => {
    await Invoice.create(invoiceRecord({ status: 'draft', invoiceNumber: null }));
    await Invoice.create(invoiceRecord({ status: 'draft', invoiceNumber: null }));
    await Invoice.create(invoiceRecord({ invoiceNumber: 1024 }));
    await Invoice.create(invoiceRecord({ invoiceNumber: 1025 }));
    expect(await Invoice.countDocuments({ invoiceNumberFormatted: null })).toBe(4);
  });

  it('never reuses the number of a voided or deleted invoice', async () => {
    await InvoiceCounter.create({ counterName: INVOICE_NUMBER_COUNTER, currentValue: 1034 });

    const voided = await allocateInvoiceNumber();
    await Invoice.create(invoiceRecord({
      invoiceNumber: voided,
      invoiceNumberFormatted: formatInvoiceNumber(voided, new Date('2026-12-15T12:00:00.000Z')),
      status: 'void',
    }));

    const deleted = await allocateInvoiceNumber();
    await Invoice.create(invoiceRecord({
      invoiceNumber: deleted,
      invoiceNumberFormatted: formatInvoiceNumber(deleted, new Date('2026-12-15T12:00:00.000Z')),
      deletedAt: new Date(),
      deletedBy: USER_ID,
    }));

    const next = await allocateInvoiceNumber();
    expect(next).toBe(deleted + 1);
    expect([voided, deleted, next]).toEqual([1035, 1036, 1037]);

    // And the two that are out of the books still hold their numbers.
    expect(await Invoice.countDocuments({ invoiceNumberFormatted: '15-12-26-1035' })).toBe(1);
    expect(await Invoice.countDocuments({ invoiceNumberFormatted: '15-12-26-1036' })).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Invoices already in the business's books.
// ---------------------------------------------------------------------------

describe('invoices issued before the format existed', () => {
  beforeEach(async () => {
    await connectToDatabase();
    await Invoice.deleteMany({});
  });

  it('keeps its number, its display and its absence of a formatted field', async () => {
    const created = await Invoice.create(invoiceRecord({ invoiceNumber: 1024 }));

    const stored = await Invoice.findById(created._id).lean();
    expect(stored!.invoiceNumber).toBe(1024);
    // No default filled it in on the way to the database, and none on the way
    // back: this invoice was not issued with a formatted number and never will
    // be given one.
    expect(stored!.invoiceNumberFormatted ?? null).toBeNull();
    expect(invoiceNumberLabel(stored!)).toBe('#1024');
  });

  it('is unchanged by saving the document again', async () => {
    const created = await Invoice.create(invoiceRecord({ invoiceNumber: 1024 }));
    const reloaded = await Invoice.findById(created._id);
    reloaded!.set({ updatedBy: USER_ID });
    await reloaded!.save();

    const after = await Invoice.findById(created._id).lean();
    expect(after!.invoiceNumber).toBe(1024);
    expect(after!.invoiceNumberFormatted ?? null).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The documents the customer receives.
// ---------------------------------------------------------------------------

describe('the printed invoice and the e-mail', () => {
  function model(overrides: Partial<InvoiceRenderModel> = {}): InvoiceRenderModel {
    return {
      invoiceNumber: 1035,
      invoiceNumberLabel: '15-12-26-1035',
      invoiceDateISO: '2026-12-15T00:00:00.000Z',
      company: { ...TEMPLATE_DEFAULTS },
      vehicle: { registrationNumber: 'HV22 0ZJ', vehicleModel: 'Ford Transit', colour: 'White' },
      customer: { name: 'A Customer Ltd.', address: '1 Example Street\nAldershot' },
      items: [{
        partNumber: 'TYRE-205',
        description: '205/55R16 budget tyre',
        quantity: '1',
        pricePence: 10_000,
        valuePence: 10_000,
        grossPence: 12_000,
        vatRateBasisPoints: 2000,
        vatPence: 2_000,
      }],
      totalAmountPence: 12_000,
      totalValuePence: 10_000,
      totalVatPence: 2_000,
      amountPaidPence: 0,
      balanceDuePence: 12_000,
      status: 'finalised',
      calculationRuleId: 'gross-is-value-plus-line-vat',
      showsVat: true,
      ...overrides,
    };
  }

  it('prints the issued number on the document, and nothing it had to build itself', async () => {
    const html = await renderInvoiceHtml(model());
    expect(html).toContain('15-12-26-1035');
    expect(html).toContain('<title>MTC Invoice 15-12-26-1035</title>');
    // The sequence does not appear on its own anywhere a number is labelled.
    expect(html).not.toContain('>#1035<');
  });

  it('reprints a pre-format invoice exactly as it was issued', async () => {
    const html = await renderInvoiceHtml(
      model({ invoiceNumber: 1024, invoiceNumberLabel: '#1024' }),
    );
    expect(html).toContain('#1024');
    expect(html).toContain('<title>MTC Invoice 1024</title>');
    expect(html).not.toMatch(/\d{2}-\d{2}-\d{2}-1024/);
  });

  it('leaves the number blank on a draft preview', async () => {
    const html = await renderInvoiceHtml(
      model({ invoiceNumber: null, invoiceNumberLabel: null, status: 'draft' }),
    );
    expect(html).toContain('<title>MTC Invoice (draft)</title>');
  });

  it('names the invoice the same way in the e-mail as on the document', () => {
    expect(invoiceEmailSubject('15-12-26-1035')).toBe(
      'Your Mobile Tyre Champions Invoice 15-12-26-1035',
    );

    const { subject, html, text } = renderInvoiceEmail({
      invoiceNumberLabel: '15-12-26-1035',
      invoiceDateISO: '2026-12-15T00:00:00.000Z',
      customerName: 'A Customer Ltd.',
      registrationNumber: 'HV22 0ZJ',
      vehicleModel: 'Ford Transit',
      totalAmountPence: 12_000,
      amountPaidPence: 0,
      balanceDuePence: 12_000,
      company: {
        companyName: 'Mobile Tyre Champions',
        phoneNumber: '01234 567890',
        email: 'info@example.test',
        website: 'www.example.test',
        vatNumber: '534278677',
        companyRegistration: '17121937',
        logoPath: '/assets/mtc-logo.png',
      },
      publicOrigin: null,
      logoSrc: null,
      attachmentFilename: 'MTC-Invoice-15-12-26-1035.pdf',
    });

    expect(subject).toBe('Your Mobile Tyre Champions Invoice 15-12-26-1035');
    expect(html).toContain('15-12-26-1035');
    expect(text).toContain('Invoice number: 15-12-26-1035');
    expect(html).not.toContain('#1035');
  });

  it('names a pre-format invoice with its hash, in the e-mail too', () => {
    expect(invoiceEmailSubject('#1024')).toBe('Your Mobile Tyre Champions Invoice #1024');
  });
});

// ---------------------------------------------------------------------------
// Finding an invoice by what it is called.
// ---------------------------------------------------------------------------

describe('search and filtering', () => {
  beforeEach(async () => {
    await connectToDatabase();
    await Invoice.deleteMany({});
    await Invoice.create(invoiceRecord({
      invoiceNumber: 1035,
      invoiceNumberFormatted: '15-12-26-1035',
      customerDetails: { name: 'Hampshire Haulage', address: '', email: '' },
    }));
    await Invoice.create(invoiceRecord({
      invoiceNumber: 1036,
      invoiceNumberFormatted: '16-12-26-1036',
      customerDetails: { name: 'Lastmile Courier', address: '', email: '' },
    }));
    // One from before the format: findable only by its sequence, as always.
    await Invoice.create(invoiceRecord({
      invoiceNumber: 1024,
      customerDetails: { name: 'Old Customer', address: '', email: '' },
    }));
  });

  const search = (term: string) =>
    listInvoices({ status: 'all', search: term, mine: false, page: 1, perPage: 25 } as never);

  it('finds an invoice by its whole issued number', async () => {
    const page = await search('15-12-26-1035');
    expect(page.rows.map((r) => r.invoiceNumber)).toEqual([1035]);
    expect(page.rows[0]!.invoiceNumberLabel).toBe('15-12-26-1035');
  });

  it('finds an invoice by the sequence alone, with or without a hash', async () => {
    expect((await search('1035')).rows.map((r) => r.invoiceNumber)).toEqual([1035]);
    expect((await search('#1035')).rows.map((r) => r.invoiceNumber)).toEqual([1035]);
  });

  it('finds every invoice issued on a given day', async () => {
    const page = await search('15-12-26');
    expect(page.rows.map((r) => r.invoiceNumber)).toEqual([1035]);
  });

  it('still finds a pre-format invoice by its number', async () => {
    const page = await search('1024');
    expect(page.rows.map((r) => r.invoiceNumber)).toEqual([1024]);
    expect(page.rows[0]!.invoiceNumberLabel).toBe('#1024');
  });

  it('cannot be made to run a regular expression through the search box', () => {
    const filter = buildInvoiceFilter({
      status: 'all', search: '{"$ne":null}', mine: false, page: 1, perPage: 25,
    } as never);
    const keys = new Set<string>();
    (function walk(node: unknown) {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
          keys.add(key);
          walk(value);
        }
      }
    })(filter);
    // Every key is one this function writes itself; "$ne" only ever appears as
    // escaped literal text inside a $regex value.
    expect([...keys].sort()).toEqual([
      '$or',
      '$regex',
      'deletedAt',
      'invoiceNumberFormatted',
      'searchCustomerName',
      'searchRegistration',
    ]);
    expect(JSON.stringify(filter)).toContain('\\$ne');
  });
});

// ---------------------------------------------------------------------------
// The lifecycle: allocation at finalisation, and nothing before or after.
// ---------------------------------------------------------------------------

describe('drafts, edits and reopening', () => {
  beforeEach(async () => {
    await resetDatabase();
    await confirmCalculationRule();
    const user = await createTestUser({ role: 'employee', email: 'numbering@example.com' });
    await createSession(String(user._id));
  });

  afterAll(async () => {
    await disconnectFromDatabase();
  });

  it('gives a draft no number of either kind, and consumes none by existing', async () => {
    const before = await peekNextInvoiceNumber();

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    const draft = await Invoice.findById(id).lean();
    expect(draft!.invoiceNumber).toBeNull();
    expect(draft!.invoiceNumberFormatted ?? null).toBeNull();
    // The counter is exactly where it was: numbers are allocated at
    // finalisation, and a draft that is never issued consumes nothing.
    expect(await peekNextInvoiceNumber()).toBe(before);
  });

  it('still has no number after being edited and reopened many times', async () => {
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    for (const name of ['First Edit Ltd', 'Second Edit Ltd', 'Third Edit Ltd']) {
      const res = await updateInvoice(
        jsonRequest(`/api/invoices/${id}`, draftPayload({
          customer: { name, address: '1 Example Street', email: '' },
        }), 'PUT'),
        ctx({ id }),
      );
      expect(res.status).toBe(200);

      const reopened = await Invoice.findById(id).lean();
      expect(reopened!.customerDetails?.name).toBe(name);
      expect(reopened!.invoiceNumber).toBeNull();
      expect(reopened!.invoiceNumberFormatted ?? null).toBeNull();
    }
  });

  it('does not change the number of an invoice that already has one when it is saved again', async () => {
    const created = await Invoice.create(invoiceRecord({
      invoiceNumber: 1035,
      invoiceNumberFormatted: '15-12-26-1035',
    }));

    // Whatever else happens to the record -- a void, a soft delete, a restore,
    // a PDF regeneration -- the identifier it was issued under is not touched.
    const doc = await Invoice.findById(created._id);
    doc!.set({ status: 'void', voidedAt: new Date(), voidReason: 'Corrected' });
    await doc!.save();

    const after = await Invoice.findById(created._id).lean();
    expect(after!.status).toBe('void');
    expect(after!.invoiceNumber).toBe(1035);
    expect(after!.invoiceNumberFormatted).toBe('15-12-26-1035');
  });
});
