import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { generateInvoicePdf, closeBrowser } from '@/lib/pdf';
import { renderInvoiceHtml } from '@/features/invoice/render-html';
import { invoiceToRenderModel } from '@/features/invoice/service';
import { POST as createInvoice } from '@/app/api/invoices/route';
import { GET as getInvoice, PUT as updateInvoice } from '@/app/api/invoices/[id]/route';
import { POST as finaliseRoute } from '@/app/api/invoices/[id]/finalise/route';
import {
  resetDatabase, createTestUser, confirmCalculationRule,
  jsonRequest, getRequest, ctx, readJson, draftPayload,
} from './helpers';

/**
 * Vehicle and customer details are optional -- all five of them.
 *
 * Registration number, vehicle model, colour, customer name and customer
 * address can each be left blank, in any combination, and the invoice must
 * still save, finalise and produce its PDF. The business bills work where
 * there is no vehicle on the forecourt and no address to deliver to, and the
 * schema that refused those invoices stopped real jobs from being billed.
 *
 * What is NOT relaxed is everything else. The last block here holds the gates
 * that must still close, because the risk in making five fields optional is
 * relaxing a sixth by accident.
 */

const BLANK_VEHICLE = { registrationNumber: '', vehicleModel: '', colour: '' };
const BLANK_CUSTOMER = { name: '', address: '' };
const FULL_VEHICLE = { registrationNumber: 'AB12 CDE', vehicleModel: 'Ford Transit', colour: 'White' };
const FULL_CUSTOMER = { name: 'A Customer Ltd.', address: '1 Example Street\nAldershot\nGU11 1AA' };

/** The rule a fresh installation ships with, so the VAT template is in use. */
const SHIPPED_RULE = 'gross-is-value-plus-line-vat' as const;

async function signIn() {
  const user = await createTestUser({ role: 'employee', email: 'employee@example.com' });
  await createSession(String(user._id));
  return user;
}

/** Create a draft, finalise it with the given details, return the record. */
async function issue(details: Record<string, unknown>) {
  const created = await createInvoice(
    jsonRequest('/api/invoices', draftPayload(details)),
  );
  expect(created.status).toBe(201);
  const { id } = await readJson<{ id: string }>(created);

  const res = await finaliseRoute(
    jsonRequest(`/api/invoices/${id}/finalise`, {
      ...draftPayload(details),
      confirmed: true,
    }),
    ctx({ id }),
  );
  return { id, res, invoice: await Invoice.findById(id).lean() };
}

/**
 * Create a VALID draft, then try to finalise it with the given body.
 *
 * The draft routes validate too, so a deliberately invalid payload is refused
 * at creation and never reaches finalisation. The gates below are about
 * finalisation, so the draft they start from has to be a good one.
 */
async function finaliseWith(details: Record<string, unknown>) {
  const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
  expect(created.status).toBe(201);
  const { id } = await readJson<{ id: string }>(created);

  const res = await finaliseRoute(
    jsonRequest(`/api/invoices/${id}/finalise`, {
      ...draftPayload(details),
      confirmed: true,
    }),
    ctx({ id }),
  );
  return { id, res };
}

beforeEach(async () => {
  await resetDatabase();
  // The shipped rule, so these run on the template new invoices are issued on.
  await confirmCalculationRule(SHIPPED_RULE);
  await signIn();
});

afterAll(async () => {
  await closeBrowser();
  await disconnectFromDatabase();
});

describe('finalising with optional details blank', () => {
  it('finalises with all five populated, and stores every one of them', async () => {
    const { res, invoice } = await issue({ vehicle: FULL_VEHICLE, customer: FULL_CUSTOMER });

    expect(res.status).toBe(200);
    expect(invoice!.status).toBe('finalised');
    expect(invoice!.vehicleDetails!.registrationNumber).toBe('AB12 CDE');
    expect(invoice!.vehicleDetails!.vehicleModel).toBe('Ford Transit');
    expect(invoice!.vehicleDetails!.colour).toBe('White');
    expect(invoice!.customerDetails!.name).toBe('A Customer Ltd.');
    expect(invoice!.customerDetails!.address).toContain('Aldershot');
  }, 60_000);

  it('finalises with all five blank, and allocates a real invoice number', async () => {
    const { res, invoice } = await issue({ vehicle: BLANK_VEHICLE, customer: BLANK_CUSTOMER });

    expect(res.status).toBe(200);
    expect(invoice!.status).toBe('finalised');
    // A number was issued, so this is a real invoice and not a half-saved draft.
    expect(typeof invoice!.invoiceNumber).toBe('number');
    // Blank is stored as the empty string, never as null or undefined: the
    // render model and the PDF read these without a fallback of their own.
    expect(invoice!.vehicleDetails!.registrationNumber).toBe('');
    expect(invoice!.vehicleDetails!.vehicleModel).toBe('');
    expect(invoice!.vehicleDetails!.colour).toBe('');
    expect(invoice!.customerDetails!.name).toBe('');
    expect(invoice!.customerDetails!.address).toBe('');
  }, 60_000);

  /**
   * One field blank at a time.
   *
   * All five together passing does not prove each is independently optional:
   * a rule of the form "a registration OR a customer name" would pass the
   * all-populated and all-blank cases and fail exactly here.
   */
  const oneBlank: Array<[string, Record<string, unknown>]> = [
    ['registration number', { vehicle: { ...FULL_VEHICLE, registrationNumber: '' }, customer: FULL_CUSTOMER }],
    ['vehicle model', { vehicle: { ...FULL_VEHICLE, vehicleModel: '' }, customer: FULL_CUSTOMER }],
    ['colour', { vehicle: { ...FULL_VEHICLE, colour: '' }, customer: FULL_CUSTOMER }],
    ['customer name', { vehicle: FULL_VEHICLE, customer: { ...FULL_CUSTOMER, name: '' } }],
    ['customer address', { vehicle: FULL_VEHICLE, customer: { ...FULL_CUSTOMER, address: '' } }],
  ];

  it.each(oneBlank)('finalises with only the %s blank', async (_label, details) => {
    const { res, invoice } = await issue(details);
    expect(res.status).toBe(200);
    expect(invoice!.status).toBe('finalised');
  }, 60_000);

  it('keeps the figures exactly as they would be with the details filled in', async () => {
    // Making fields optional must not touch the arithmetic.
    const withDetails = await issue({ vehicle: FULL_VEHICLE, customer: FULL_CUSTOMER });
    // A clean database for the second invoice, on the same rule as the first:
    // comparing figures across two different rules would prove nothing.
    await resetDatabase();
    await confirmCalculationRule(SHIPPED_RULE);
    await signIn();
    const without = await issue({ vehicle: BLANK_VEHICLE, customer: BLANK_CUSTOMER });

    expect(without.invoice!.totalValuePence).toBe(withDetails.invoice!.totalValuePence);
    expect(without.invoice!.totalVatPence).toBe(withDetails.invoice!.totalVatPence);
    expect(without.invoice!.totalAmountPence).toBe(withDetails.invoice!.totalAmountPence);
    expect(without.invoice!.balanceDuePence).toBe(withDetails.invoice!.balanceDuePence);
    // And the columns still reconcile line by line.
    for (const line of without.invoice!.items) {
      expect(line.valuePence + line.vatPence).toBe(line.grossPence);
    }
  }, 120_000);
});

describe('drafts with optional details blank', () => {
  it('saves, reopens and re-saves a draft with all five blank', async () => {
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({ vehicle: BLANK_VEHICLE, customer: BLANK_CUSTOMER })),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);

    // Reopen it: the editor loads a draft through this route.
    const reopened = await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }));
    expect(reopened.status).toBe(200);
    // The route hands the editor a render model, so the blanks must survive
    // invoiceToRenderModel as empty strings rather than becoming undefined.
    const body = await readJson<{
      model: {
        vehicle: { registrationNumber: string; vehicleModel: string; colour: string };
        customer: { name: string; address: string };
      };
    }>(reopened);
    expect(body.model.vehicle.registrationNumber).toBe('');
    expect(body.model.vehicle.vehicleModel).toBe('');
    expect(body.model.vehicle.colour).toBe('');
    expect(body.model.customer.name).toBe('');
    expect(body.model.customer.address).toBe('');

    // Save it again, still blank, and then fill one field in.
    const resaved = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ vehicle: BLANK_VEHICLE, customer: BLANK_CUSTOMER }), 'PUT'),
      ctx({ id }),
    );
    expect(resaved.status).toBe(200);

    const filled = await updateInvoice(
      jsonRequest(
        `/api/invoices/${id}`,
        draftPayload({ vehicle: { ...BLANK_VEHICLE, registrationNumber: 'XY99 ZZZ' }, customer: BLANK_CUSTOMER }),
        'PUT',
      ),
      ctx({ id }),
    );
    expect(filled.status).toBe(200);
    const after = await Invoice.findById(id).lean();
    expect(after!.vehicleDetails!.registrationNumber).toBe('XY99 ZZZ');
    expect(after!.status).toBe('draft');
  }, 60_000);
});

describe('the PDF with optional details missing', () => {
  /**
   * The words that must never reach a customer's invoice.
   *
   * The embedded typeface and the logo are base64 data URIs, and a short string
   * occurs inside them by chance -- an earlier version of this check failed on
   * an 'N/A' within the font. So the scripts, the styles and the data URIs come
   * out first, and what is left is the markup that actually prints.
   */
  function assertNoPlaceholders(html: string) {
    const printed = html
      .replace(/<script[\s\S]*?<\/script>/g, '')
      .replace(/<style[\s\S]*?<\/style>/g, '')
      .replace(/data:[a-z/+;-]*base64,[A-Za-z0-9+/=]+/g, 'DATA_URI');

    for (const word of ['undefined', 'null', 'N/A', 'NaN', '[object Object]']) {
      expect(printed).not.toContain(word);
    }
  }

  /**
   * Both templates, because both still render.
   *
   * The current template is the one new invoices are issued on; the pre-VAT one
   * is what an invoice issued before 3 December re-renders as, for ever. They
   * caption these fields differently, so each is checked against its own
   * captions.
   *
   * The captions are matched with the angle brackets around them -- '>Name:<'
   * rather than 'Name:' -- because the bank block prints 'Account Name:' in the
   * same document and a bare substring finds that instead. An earlier version
   * of this test did exactly that and passed for the wrong reason.
   */
  const TEMPLATES = [
    {
      name: 'the current VAT template',
      rule: 'gross-is-value-plus-line-vat' as const,
      registration: '>Registration Number:<',
      model: '>Vehicle Model:<',
      customerName: '>Name:<',
      address: '>Address:<',
    },
    {
      name: 'the pre-VAT template',
      rule: 'gross-equals-value' as const,
      registration: '>REGISTRATION NO.:<',
      model: '>VEHICLE MODEL:<',
      customerName: '>NAME:<',
      address: '>ADDRESS:<',
    },
  ];

  for (const t of TEMPLATES) {
    it(`prints no caption it has nothing to follow, on ${t.name}`, async () => {
      await confirmCalculationRule(t.rule);
      const { invoice } = await issue({ vehicle: BLANK_VEHICLE, customer: BLANK_CUSTOMER });
      const model = await invoiceToRenderModel(invoice!);
      const html = await renderInvoiceHtml(model);

      assertNoPlaceholders(html);
      // Every caption belongs to a value that is not there, so none is printed.
      expect(html).not.toContain(t.registration);
      expect(html).not.toContain(t.model);
      expect(html).not.toContain(t.customerName);
      expect(html).not.toContain(t.address);

      // The rest of the document is untouched: the table and the figures.
      expect(html).toContain('205/55R16 Budget tyre');
      expect(html).toContain('Mobile fitting');

      const pdf = await generateInvoicePdf(model);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.subarray(-6).toString()).toContain('EOF');
      expect(pdf.length).toBeGreaterThan(10_000);
    }, 120_000);

    it(`prints the details that ARE given, and only those, on ${t.name}`, async () => {
      await confirmCalculationRule(t.rule);
      const { invoice } = await issue({
        vehicle: { registrationNumber: 'AB12 CDE', vehicleModel: '', colour: '' },
        customer: { name: '', address: FULL_CUSTOMER.address },
      });
      const model = await invoiceToRenderModel(invoice!);
      const html = await renderInvoiceHtml(model);

      assertNoPlaceholders(html);
      // The two values given are printed, with their captions.
      expect(html).toContain('AB12 CDE');
      expect(html).toContain('Aldershot');
      expect(html).toContain(t.registration);
      expect(html).toContain(t.address);
      // The two that are blank print nothing at all.
      expect(html).not.toContain(t.model);
      expect(html).not.toContain(t.customerName);

      const pdf = await generateInvoicePdf(model);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    }, 120_000);
  }
});

describe('what is still required', () => {
  /**
   * The gates that must not have been loosened along the way. Five fields
   * became optional; nothing else did.
   */
  it('still refuses an invoice with no lines', async () => {
    const { res } = await finaliseWith({ items: [] });
    expect(res.status).toBe(422);
  }, 60_000);

  it('still refuses a line with neither a part number nor a description', async () => {
    const { res } = await finaliseWith({
      items: [{ partNumber: '', description: '', quantity: '1', price: '10.00' }],
    });
    expect(res.status).toBe(422);
  }, 60_000);

  it('still refuses an unconfirmed finalisation', async () => {
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    const res = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: false }),
      ctx({ id }),
    );
    expect(res.status).toBe(422);
  }, 60_000);

  it('still refuses a missing or malformed invoice date', async () => {
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    for (const invoiceDate of ['', 'not-a-date', '2026-13-45']) {
      const res = await finaliseRoute(
        jsonRequest(`/api/invoices/${id}/finalise`, {
          ...draftPayload({ invoiceDate }),
          confirmed: true,
        }),
        ctx({ id }),
      );
      expect(res.status).toBe(422);
    }
  }, 60_000);

  it('still refuses a negative amount paid', async () => {
    const { res } = await finaliseWith({ amountPaid: '-5.00' });
    expect(res.status).toBe(422);
  }, 60_000);

  it('still enforces the maximum length of an optional field', async () => {
    // Optional is not unbounded: these are printed on a fixed-width document,
    // and the draft route refuses an over-long value as well.
    const { res } = await finaliseWith({
      vehicle: { ...FULL_VEHICLE, registrationNumber: 'A'.repeat(21) },
      customer: FULL_CUSTOMER,
    });
    expect(res.status).toBe(422);

    const draft = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        vehicle: { ...FULL_VEHICLE, registrationNumber: 'A'.repeat(21) },
        customer: FULL_CUSTOMER,
      })),
    );
    expect(draft.status).toBe(422);
  }, 60_000);
});
