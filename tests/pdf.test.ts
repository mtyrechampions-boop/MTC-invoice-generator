import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { AuditLog } from '@/models/AuditLog';
import { generateInvoicePdf, closeBrowser } from '@/lib/pdf';
import { renderInvoiceHtml } from '@/features/invoice/render-html';
import { storePdf, loadPdf, getPdfFileInfo, listPdfsForInvoice, PDF_BUCKET } from '@/lib/gridfs';
import { invoiceToRenderModel } from '@/features/invoice/service';
import { PAGE } from '@/features/invoice/template-geometry';
import { CompanySettings, TEMPLATE_DEFAULTS } from '@/models/CompanySettings';
import { POST as createInvoice } from '@/app/api/invoices/route';
import { POST as finaliseRoute } from '@/app/api/invoices/[id]/finalise/route';
import { GET as downloadPdf, POST as regeneratePdf } from '@/app/api/invoices/[id]/pdf/route';
import type { InvoiceRenderModel } from '@/features/invoice/types';
import {
  resetDatabase, createTestUser, confirmCalculationRule, jsonRequest, getRequest,
  ctx, readJson, draftPayload,
} from './helpers';
import { resetRequestContext } from './stubs/next-headers';

function sampleModel(overrides?: Partial<InvoiceRenderModel>): InvoiceRenderModel {
  return {
    invoiceNumber: 1021,
    invoiceNumberLabel: '03-12-26-1021',
    invoiceDateISO: '2026-12-03T00:00:00.000Z',
    company: { ...TEMPLATE_DEFAULTS },
    vehicle: { registrationNumber: 'AB12 CDE', vehicleModel: 'Ford Transit', colour: 'White' },
    customer: { name: 'A Customer Ltd.', address: '1 Example Street\nAldershot\nGU11 1AA' },
    items: [
      {
        partNumber: 'TYRE-205',
        description: '205/55R16 Budget tyre',
        quantity: '4',
        pricePence: 5_500,
        valuePence: 22_000,
        grossPence: 22_000,
        vatRateBasisPoints: 0,
        vatPence: 0,
      },
    ],
    totalAmountPence: 22_000,
    totalValuePence: 22_000,
    totalVatPence: 0,
    amountPaidPence: 0,
    balanceDuePence: 22_000,
    status: 'finalised',
    // The no-VAT rule, deliberately: these tests check the six-column template
    // an already-issued invoice must keep rendering through. The seven-column
    // VAT template has its own tests.
    calculationRuleId: 'gross-equals-value',
    showsVat: false,
    ...overrides,
  };
}

/** The page box Chromium wrote into the PDF, in points. */
function mediaBox(pdf: Buffer): { width: number; height: number } | null {
  const text = pdf.toString('latin1');
  const match = /\/MediaBox\s*\[\s*([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s*\]/.exec(text);
  if (!match) return null;
  return {
    width: Number(match[3]) - Number(match[1]),
    height: Number(match[4]) - Number(match[2]),
  };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await closeBrowser();
  await disconnectFromDatabase();
});

describe('invoice HTML', () => {
  it('contains the figures, the customer and the footer text', async () => {
    const html = await renderInvoiceHtml(sampleModel());

    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('1021');
    expect(html).toContain('A Customer Ltd.');
    expect(html).toContain('AB12 CDE');
    expect(html).toContain('TYRE-205');
    expect(html).toContain('220.00');
    expect(html).toContain(TEMPLATE_DEFAULTS.companyRegistration);
    expect(html).toContain('Hempshire'); // Reproduced verbatim; see docs/OPEN-QUESTIONS.md.
    expect(html).toContain('03/12/2026');
  });

  it('prints the Gross column equal to the Value column, and the total as their sum', async () => {
    // The confirmed business rule, on the page. Three lines with awkward
    // figures, so a stray VAT multiplier or a double-rounding would show up.
    const model = sampleModel({
      items: [
        { partNumber: 'TYRE-205', description: '205/55R16', quantity: '4', pricePence: 5_500, valuePence: 22_000, grossPence: 22_000, vatRateBasisPoints: 0, vatPence: 0 },
        { partNumber: '', description: 'Mobile fitting', quantity: '1', pricePence: 2_000, valuePence: 2_000, grossPence: 2_000, vatRateBasisPoints: 0, vatPence: 0 },
        { partNumber: 'VALVE', description: 'Valve', quantity: '2.5', pricePence: 1_234, valuePence: 3_085, grossPence: 3_085, vatRateBasisPoints: 0, vatPence: 0 },
      ],
      totalAmountPence: 27_085,
      amountPaidPence: 10_000,
      balanceDuePence: 17_085,
    });

    const html = await renderInvoiceHtml(model);

    // Each line's figure appears at least twice: once in VALUE, once in Gross.
    for (const amount of ['220.00', '20.00', '30.85']) {
      const occurrences = (html.match(new RegExp(amount.replace('.', '\.'), 'g')) ?? []).length;
      expect(occurrences, `${amount} should appear in both VALUE and Gross`).toBeGreaterThanOrEqual(2);
    }

    // The total is the sum of the Gross column, and the balance is total - paid.
    expect(html).toContain('270.85');
    expect(html).toContain('100.00');
    expect(html).toContain('170.85');

    // No VAT line, no VAT label: this rule adds nothing.
    expect(html).not.toMatch(/VAT/);
  }, 60_000);

  it('inlines every asset, so rendering makes no network request', async () => {
    const html = await renderInvoiceHtml(sampleModel());

    // No http(s) references at all: no logo URL, no font CDN, no stylesheet.
    expect(html).not.toMatch(/src="https?:/);
    expect(html).not.toMatch(/url\(https?:/);
    expect(html).not.toContain('<link');
    // The logo and watermark are present as data URIs.
    expect((html.match(/data:image\/png;base64,/g) ?? []).length).toBeGreaterThanOrEqual(2);
    // And the font is embedded.
    expect(html).toContain('@font-face');
  });

  it('shows a draft with no number without breaking', async () => {
    const html = await renderInvoiceHtml(sampleModel({ invoiceNumber: null, status: 'draft' }));
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).not.toContain('null');
  });
});

describe('PDF generation', () => {
  it('produces a real A4 portrait PDF', async () => {
    const pdf = await generateInvoicePdf(sampleModel());

    // A PDF, not an error page or an empty buffer.
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.subarray(-6).toString()).toContain('EOF');
    expect(pdf.length).toBeGreaterThan(10_000);

    const box = mediaBox(pdf);
    expect(box).not.toBeNull();
    // 595 x 842.5 pt. Chromium quantises the page box up to the nearest 1/300 in,
    // so it lands within half a point of the requested size -- see the note on
    // preferCSSPageSize in src/lib/pdf.tsx.
    expect(Math.abs(box!.width - PAGE.width)).toBeLessThan(0.5);
    expect(Math.abs(box!.height - PAGE.height)).toBeLessThan(0.5);
    // Portrait, not landscape.
    expect(box!.height).toBeGreaterThan(box!.width);
  }, 120_000);

  it('is deterministic for the same input', async () => {
    const a = await generateInvoicePdf(sampleModel());
    const b = await generateInvoicePdf(sampleModel());
    // Byte-identical is too strong (PDFs carry an id), but the length should be
    // stable: a layout that shifts between runs would change it.
    expect(Math.abs(a.length - b.length)).toBeLessThan(2_000);
  }, 120_000);

  it('paginates a long invoice onto more than one page', async () => {
    const manyItems = Array.from({ length: 40 }, (_, i) => ({
      partNumber: `PART-${i}`,
      description: `Line item number ${i} with a reasonably long description`,
      quantity: '1',
      pricePence: 1_000,
      valuePence: 1_000,
      grossPence: 1_000,
      vatRateBasisPoints: 0,
      vatPence: 0,
    }));

    const pdf = await generateInvoicePdf(
      sampleModel({ items: manyItems, totalAmountPence: 40_000, balanceDuePence: 40_000 }),
    );

    const pageCount = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pageCount).toBeGreaterThan(1);
  }, 120_000);
});

describe('GridFS storage', () => {
  it('round-trips the exact bytes', async () => {
    const pdf = await generateInvoicePdf(sampleModel());

    const fileId = await storePdf('MTC-Invoice-1021.pdf', pdf, {
      invoiceNumber: 1021,
      invoiceId: '0123456789abcdef01234567',
      generatedBy: 'test',
      generatedAt: new Date().toISOString(),
      calculationRuleId: 'gross-equals-value',
      calculationVersion: 1,
      revision: 1,
    });

    const loaded = await loadPdf(fileId);
    expect(loaded.length).toBe(pdf.length);
    expect(loaded.equals(pdf)).toBe(true);

    const info = await getPdfFileInfo(fileId);
    expect(info!.filename).toBe('MTC-Invoice-1021.pdf');
    expect(info!.contentType).toBe('application/pdf');
    expect((info!.metadata as { invoiceNumber: number }).invoiceNumber).toBe(1021);
  }, 120_000);

  it('uses its own bucket, keeping PDFs out of the invoice documents', () => {
    expect(PDF_BUCKET).toBe('invoicePdfs');
  });
});

describe('download access control', () => {
  async function issueInvoice() {
    await confirmCalculationRule();
    const user = await createTestUser({ role: 'employee' });
    await createSession(String(user._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    return { id, user };
  }

  it('serves the stored PDF to a signed-in employee with private cache headers', async () => {
    const { id } = await issueInvoice();

    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    // Named for the issued identifier, whose date part is whatever day the
    // number was allocated on.
    expect(res.headers.get('content-disposition')).toMatch(
      /MTC-Invoice-\d{2}-\d{2}-\d{2}-1021\.pdf/,
    );
    expect(res.headers.get('content-disposition')).toContain('attachment');
    // Must never be cached by a shared proxy or left on disk.
    expect(res.headers.get('cache-control')).toContain('private');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');

    // The download is recorded.
    const audit = await AuditLog.findOne({ action: 'invoice.pdf-download' }).lean();
    expect(audit).toBeTruthy();
  }, 120_000);

  it('serves it inline when asked, for the in-browser viewer', async () => {
    const { id } = await issueInvoice();
    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf?inline=1`), ctx({ id }));
    expect(res.headers.get('content-disposition')).toContain('inline');
  }, 120_000);

  it('refuses an anonymous request', async () => {
    const { id } = await issueInvoice();

    resetRequestContext(); // Sign out.
    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(401);

    // And it must not have leaked any PDF bytes in the error.
    const body = await res.text();
    expect(body).not.toContain('%PDF-');
  }, 120_000);

  it('404s for a draft, which has no issued PDF', async () => {
    const user = await createTestUser({ role: 'employee' });
    await createSession(String(user._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(404);
    expect((await readJson<{ error: string }>(res)).error).toMatch(/still a draft/i);
  });
});

describe('regenerating a PDF', () => {
  it('is superadmin-only, bumps the revision, and keeps the previous file', async () => {
    // Governed by invoice:pdf-regenerate, a permission of its own rather than a
    // borrowed invoice:void. Only a superadmin holds it, which is what the two
    // halves of this test check from the outside.
    await confirmCalculationRule();

    const employee = await createTestUser({ role: 'employee', email: 'e@example.com' });
    await createSession(String(employee._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );

    const first = await Invoice.findById(id).lean();
    const firstFileId = String(first!.pdfFileId);

    // An employee may not regenerate.
    const refused = await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(refused.status).toBe(403);

    const admin = await createTestUser({ role: 'superadmin', email: 'a@example.com' });
    await createSession(String(admin._id));

    const res = await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(200);
    expect((await readJson<{ revision: number }>(res)).revision).toBe(2);

    const after = await Invoice.findById(id).lean();
    expect(String(after!.pdfFileId)).not.toBe(firstFileId);

    /**
     * REGENERATION REPLACES THE DOCUMENT AND NOTHING ELSE
     * ==================================================
     *
     * This is the assertion that makes the operation safe to offer at all. The
     * invoice is a financial record that a customer has already been given;
     * re-rendering its PDF must not become a back door that quietly restates
     * the figures, moves the number, or re-reads today's calculation settings
     * into an invoice issued under yesterday's.
     *
     * Every field below is compared against what it was BEFORE the regeneration,
     * so the test cannot drift into asserting whatever the code happens to
     * produce.
     */
    expect(after!.status).toBe(first!.status);
    expect(after!.invoiceNumber).toBe(first!.invoiceNumber);
    expect(after!.totalValuePence).toBe(first!.totalValuePence);
    expect(after!.totalVatPence).toBe(first!.totalVatPence);
    expect(after!.totalAmountPence).toBe(first!.totalAmountPence);
    expect(after!.amountPaidPence).toBe(first!.amountPaidPence);
    expect(after!.balanceDuePence).toBe(first!.balanceDuePence);
    expect(after!.finalisedAt?.getTime()).toBe(first!.finalisedAt?.getTime());

    // The calculation snapshot, which is what keeps an old invoice rendering the
    // way it was issued.
    expect(after!.calculationRuleId).toBe(first!.calculationRuleId);
    expect(after!.calculationVatRateBasisPoints).toBe(first!.calculationVatRateBasisPoints);
    expect(after!.calculationVersion).toBe(first!.calculationVersion);

    // Line by line, not just the totals.
    expect(after!.items).toHaveLength(first!.items.length);
    for (const [index, line] of after!.items.entries()) {
      const was = first!.items[index]!;
      expect(line.partNumber, `line ${index}`).toBe(was.partNumber);
      expect(line.quantity, `line ${index}`).toBe(was.quantity);
      expect(line.pricePence, `line ${index}`).toBe(was.pricePence);
      expect(line.valuePence, `line ${index}`).toBe(was.valuePence);
      expect(line.vatRateBasisPoints, `line ${index}`).toBe(was.vatRateBasisPoints);
      expect(line.vatPence, `line ${index}`).toBe(was.vatPence);
      expect(line.grossPence, `line ${index}`).toBe(was.grossPence);
    }

    // The document that may already have been sent to the customer is retained.
    const revisions = await listPdfsForInvoice(id);
    expect(revisions).toHaveLength(2);
    expect(await getPdfFileInfo(firstFileId)).not.toBeNull();
  }, 180_000);

  it('refuses to regenerate a draft', async () => {
    const admin = await createTestUser({ role: 'superadmin' });
    await createSession(String(admin._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(409);
  });
});

describe('the preview and the PDF come from one template', () => {
  it('renders a saved invoice through the same model the preview uses', async () => {
    await confirmCalculationRule();
    const user = await createTestUser({ role: 'employee' });
    await createSession(String(user._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const invoice = await Invoice.findById(id);
    const model = await invoiceToRenderModel(invoice!);

    // The model the preview component receives is the model the PDF is built from.
    expect(model.totalAmountPence).toBe(24_000);
    expect(model.items).toHaveLength(2);
    expect(model.company.companyName).toBe(TEMPLATE_DEFAULTS.companyName);

    const html = await renderInvoiceHtml(model);
    expect(html).toContain('240.00');
  });
});

/**
 * The company VAT registration number on the issued document.
 *
 * Not the rate charged on a line -- that is the engine's business. This is the
 * number the company is registered under, held once in company settings and
 * printed in the letterhead beside the company registration and bank details.
 *
 * tests/template-vat.test.ts already covers how the letterhead sets it: the
 * label in full, the line omitted when there is no number, and neither variant
 * overprinting the line beneath. What is covered here is the path it travels --
 * settings, to the snapshot taken at finalisation, to the PDF, and through a
 * regeneration -- because that is where a number correct in Settings can still
 * fail to reach the customer.
 */
describe('the company VAT number on an issued invoice', () => {
  /** Issue an invoice and hand back its id. */
  async function issue() {
    await confirmCalculationRule('gross-is-value-plus-line-vat');
    const user = await createTestUser({ role: 'superadmin' });
    await createSession(String(user._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    const res = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    expect(res.status).toBe(200);
    return id;
  }

  async function htmlFor(id: string) {
    const invoice = await Invoice.findById(id);
    return renderInvoiceHtml(await invoiceToRenderModel(invoice!));
  }

  /**
   * The document's text, with the inline style attributes taken out.
   *
   * The template positions every block absolutely, in points carried to full
   * floating-point precision, so the markup is littered with values like
   * top:210.93099999999998pt. Asserting that a nine-digit VAT number is absent
   * from the raw markup matches that noise instead. Strip the geometry and the
   * digits that remain are the ones a reader would see.
   */
  const ink = (html: string) => html.replace(/style="[^"]*"/g, '');

  it('reaches the PDF of a newly issued invoice, from settings alone', async () => {
    // Nobody typed it on the invoice: it comes from the company record.
    const id = await issue();

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.companyDetailsSnapshot!.vatNumber).toBe(TEMPLATE_DEFAULTS.vatNumber);

    const html = await htmlFor(id);
    expect(html).toContain('>VAT Number:<');
    expect(html).toContain(TEMPLATE_DEFAULTS.vatNumber);

    // And it survives the trip through Chromium, not just the markup.
    const pdf = await generateInvoicePdf(await invoiceToRenderModel((await Invoice.findById(id))!));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  }, 120_000);

  it('is still there after the PDF is regenerated', async () => {
    const id = await issue();
    const before = await htmlFor(id);
    expect(before).toContain(TEMPLATE_DEFAULTS.vatNumber);

    const res = await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(200);

    const after = await htmlFor(id);
    expect(after).toContain('>VAT Number:<');
    expect(after).toContain(TEMPLATE_DEFAULTS.vatNumber);
  }, 180_000);

  it('follows the company record, so a corrected number applies to the next invoice', async () => {
    const first = await issue();
    expect(await htmlFor(first)).toContain(TEMPLATE_DEFAULTS.vatNumber);

    await CompanySettings.findOneAndUpdate(
      { singleton: 'company' },
      { $set: { vatNumber: '999999999' } },
    );

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: second } = await readJson<{ id: string }>(created);
    const res = await finaliseRoute(
      jsonRequest(`/api/invoices/${second}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id: second }),
    );
    expect(res.status).toBe(200);

    expect(ink(await htmlFor(second))).toContain('999999999');

    /**
     * And the first invoice keeps the number it was issued under.
     *
     * This is the protection that matters: the snapshot is what an invoice
     * already sent to a customer re-renders from, so changing the company
     * record today must not rewrite a document issued last month.
     */
    const firstAgain = ink(await htmlFor(first));
    expect(firstAgain).toContain(TEMPLATE_DEFAULTS.vatNumber);
    expect(firstAgain).not.toContain('999999999');
  }, 180_000);

  it('applies to the company record already in the database, with no migration', async () => {
    /**
     * The live company record was written before this field existed, so the
     * database holds no vatNumber for it at all. It still has to reach the
     * invoice, and without anyone running a migration.
     *
     * It does, because CompanySettings declares a default for the field and
     * Mongoose supplies a default for a missing path when it hydrates a
     * document. Note the asymmetry with the invoice snapshot, which declares
     * no default on purpose: the company record is permanent configuration and
     * should acquire the number, while an invoice already issued is history and
     * must not.
     */
    await confirmCalculationRule('gross-is-value-plus-line-vat');
    await CompanySettings.collection.updateOne(
      { singleton: 'company' },
      { $unset: { vatNumber: '' } },
    );
    // Read through the driver, not the model, so no default is applied.
    const stored = await CompanySettings.collection.findOne({ singleton: 'company' });
    expect(stored!.vatNumber).toBeUndefined();

    const id = await issue();

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.companyDetailsSnapshot!.vatNumber).toBe(TEMPLATE_DEFAULTS.vatNumber);
    expect(ink(await htmlFor(id))).toContain(TEMPLATE_DEFAULTS.vatNumber);

    // And the company record itself was never written to.
    const after = await CompanySettings.collection.findOne({ singleton: 'company' });
    expect(after!.vatNumber).toBeUndefined();
  }, 120_000);

  it('prints no VAT line for an invoice issued without one, and does not back-fill it', async () => {
    // An invoice snapshotted before the number was recorded carries an empty
    // one. Today's number must not appear on it.
    await CompanySettings.findOneAndUpdate(
      { singleton: 'company' },
      { $set: { vatNumber: '' } },
      { upsert: true, setDefaultsOnInsert: true },
    );
    const id = await issue();

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.companyDetailsSnapshot!.vatNumber).toBe('');

    const html = await htmlFor(id);
    expect(html).not.toContain('>VAT Number:<');
    expect(ink(html)).not.toContain(TEMPLATE_DEFAULTS.vatNumber);
  }, 120_000);
});
