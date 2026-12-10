/**
 * Invoices linked to a saved customer and vehicle.
 *
 * THE PROPERTY THESE TESTS EXIST TO PROTECT
 *
 * An invoice carries its own copy of the customer and vehicle details. The
 * link records only where that copy came from. So editing a customer today must
 * leave every invoice ever prepared from them exactly as it was -- the document
 * has gone to that customer and into their accounts, and this application may
 * not quietly rewrite it. Most of what follows is that one property, approached
 * from several directions.
 *
 * The rest is the boundary: a vehicle belongs to one customer, and no
 * combination of ids from outside may pair one person's name with another
 * person's van.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  resetDatabase,
  createTestUser,
  confirmCalculationRule,
  jsonRequest,
  getRequest,
  ctx,
  readJson,
  draftPayload,
} from './helpers';
import { createSession } from '@/lib/auth';
import { Invoice } from '@/models/Invoice';
import { Customer } from '@/models/Customer';

import { POST as createInvoice } from '@/app/api/invoices/route';
import { PUT as updateInvoice } from '@/app/api/invoices/[id]/route';
import { POST as finaliseRoute } from '@/app/api/invoices/[id]/finalise/route';
import { POST as voidRoute } from '@/app/api/invoices/[id]/void/route';
import { POST as createCustomer } from '@/app/api/customers/route';
import { PUT as updateCustomer } from '@/app/api/customers/[id]/route';
import { POST as createVehicleRoute } from '@/app/api/vehicles/route';
import { GET as customerInvoicesRoute } from '@/app/api/customers/[id]/invoices/route';
import { invoiceToRenderModel } from '@/features/invoice/service';
import { renderInvoiceHtml } from '@/lib/pdf';

const SHIPPED_RULE = 'gross-is-value-plus-line-vat';

beforeEach(async () => {
  await resetDatabase();
});

async function signIn() {
  await confirmCalculationRule(SHIPPED_RULE);
  const user = await createTestUser({ role: 'superadmin' });
  await createSession(String(user._id));
  return user;
}

async function newCustomer(name: string, extra: Record<string, unknown> = {}) {
  const res = await createCustomer(
    jsonRequest('/api/customers', { name, phone: '07700 900123', address: '1 Old Road', ...extra }),
  );
  expect(res.status).toBe(201);
  return (await readJson<{ id: string }>(res)).id;
}

async function newVehicle(customerId: string, registration = 'AB12 CDE') {
  const res = await createVehicleRoute(
    jsonRequest('/api/vehicles', {
      customerId,
      registrationNumber: registration,
      vehicleModel: 'Ford Transit',
      colour: 'White',
    }),
  );
  expect(res.status).toBe(201);
  return (await readJson<{ id: string }>(res)).id;
}

/** Create a draft with whatever payload, returning the response. */
async function draft(payload: Record<string, unknown>) {
  return createInvoice(jsonRequest('/api/invoices', payload));
}

async function finalise(id: string, payload: Record<string, unknown>) {
  return finaliseRoute(jsonRequest(`/api/invoices/${id}/finalise`, { ...payload, confirmed: true }), ctx({ id }));
}

describe('linking an invoice to a saved customer', () => {
  it('stores the references beside the details, not instead of them', async () => {
    await signIn();
    const customerId = await newCustomer('Alice Baker');
    const vehicleId = await newVehicle(customerId);

    const res = await draft(draftPayload({ customerId, vehicleId }));
    expect(res.status).toBe(201);
    const { id } = await readJson<{ id: string }>(res);

    const invoice = await Invoice.findById(id).lean();
    expect(String(invoice!.customerId)).toBe(customerId);
    expect(String(invoice!.vehicleId)).toBe(vehicleId);
    // The typed details are still there and still authoritative.
    expect(invoice!.customerDetails!.name).toBe('A Customer Ltd.');
    expect(invoice!.vehicleDetails!.registrationNumber).toBe('AB12 CDE');
  });

  it('still accepts an invoice with no customer at all', async () => {
    await signIn();
    const res = await draft(draftPayload());
    expect(res.status).toBe(201);

    const { id } = await readJson<{ id: string }>(res);
    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.customerId).toBeNull();
    expect(invoice!.vehicleId).toBeNull();
  });

  it('keeps the references when the draft is saved again, so reopening restores them', async () => {
    await signIn();
    const customerId = await newCustomer('Alice Baker');
    const vehicleId = await newVehicle(customerId);

    const created = await draft(draftPayload({ customerId, vehicleId }));
    const { id } = await readJson<{ id: string }>(created);

    const saved = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ customerId, vehicleId }), 'PUT'),
      ctx({ id }),
    );
    expect(saved.status).toBe(200);

    const invoice = await Invoice.findById(id).lean();
    expect(String(invoice!.customerId)).toBe(customerId);
    expect(String(invoice!.vehicleId)).toBe(vehicleId);
  });

  it('lets a customer be removed from a draft again', async () => {
    await signIn();
    const customerId = await newCustomer('Alice Baker');
    const created = await draft(draftPayload({ customerId }));
    const { id } = await readJson<{ id: string }>(created);

    const cleared = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ customerId: null, vehicleId: null }), 'PUT'),
      ctx({ id }),
    );
    expect(cleared.status).toBe(200);

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.customerId).toBeNull();
  });
});

describe('the boundary between customers', () => {
  it('refuses a vehicle that belongs to a different customer', async () => {
    /**
     * The error this prevents is a stale selection: the user picks a customer,
     * picks their van, then changes the customer and the van is left behind.
     * The form clears it, but the form is a convenience; this is the control.
     */
    await signIn();
    const alice = await newCustomer('Alice Baker');
    const bob = await newCustomer('Bob Stone');
    const alicesVan = await newVehicle(alice);

    const res = await draft(draftPayload({ customerId: bob, vehicleId: alicesVan }));
    expect(res.status).toBe(400);
    const body = await readJson<{ error: string }>(res);
    expect(body.error).toMatch(/different customer/i);
  });

  it('refuses a vehicle sent with no customer', async () => {
    await signIn();
    const alice = await newCustomer('Alice Baker');
    const vehicleId = await newVehicle(alice);

    const res = await draft(draftPayload({ vehicleId }));
    expect(res.status).toBe(400);
  });

  it('refuses a customer that does not exist', async () => {
    await signIn();
    const res = await draft(draftPayload({ customerId: '507f1f77bcf86cd799439011' }));
    expect(res.status).toBe(400);
  });

  it('refuses an id that is not an id', async () => {
    await signIn();
    const res = await draft(draftPayload({ customerId: 'nonsense' }));
    expect(res.status).toBe(422);
  });

  it('refuses the mismatch at finalisation too, not only on the draft', async () => {
    await signIn();
    const alice = await newCustomer('Alice Baker');
    const bob = await newCustomer('Bob Stone');
    const alicesVan = await newVehicle(alice);

    const created = await draft(draftPayload({ customerId: alice, vehicleId: alicesVan }));
    const { id } = await readJson<{ id: string }>(created);

    const res = await finalise(id, draftPayload({ customerId: bob, vehicleId: alicesVan }));
    expect(res.status).toBe(400);

    // And the invoice was not issued.
    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('draft');
    expect(invoice!.invoiceNumber).toBeNull();
  });
});

describe('an issued invoice does not follow the customer record', () => {
  it('keeps the details it was issued with when the customer is later edited', async () => {
    await signIn();
    const customerId = await newCustomer('Alice Baker');
    const vehicleId = await newVehicle(customerId);

    const created = await draft(draftPayload({ customerId, vehicleId }));
    const { id } = await readJson<{ id: string }>(created);
    const issued = await finalise(id, draftPayload({ customerId, vehicleId }));
    expect(issued.status).toBe(200);

    const before = await Invoice.findById(id).lean();
    const nameAsIssued = before!.customerDetails!.name;
    const addressAsIssued = before!.customerDetails!.address;

    // The customer moves house and changes their name.
    const edited = await updateCustomer(
      jsonRequest(
        `/api/customers/${customerId}`,
        {
          name: 'Alice Carter',
          phone: '07700 900999',
          email: '',
          address: '99 New Road\nSomewhere Else',
          notes: '',
        },
        'PUT',
      ),
      ctx({ id: customerId }),
    );
    expect(edited.status).toBe(200);

    const after = await Invoice.findById(id).lean();
    expect(after!.customerDetails!.name).toBe(nameAsIssued);
    expect(after!.customerDetails!.address).toBe(addressAsIssued);
    expect(after!.customerDetails!.name).not.toBe('Alice Carter');

    // And the rendered document says the same thing it always said.
    const html = await renderInvoiceHtml(await invoiceToRenderModel((await Invoice.findById(id))!));
    expect(html).toContain('A Customer Ltd.');
    expect(html).not.toContain('Alice Carter');
    expect(html).not.toContain('99 New Road');
  });

  it('renders an invoice that has no customer record at all', async () => {
    // Every invoice issued before this module existed is in this state.
    await signIn();
    const created = await draft(draftPayload());
    const { id } = await readJson<{ id: string }>(created);
    expect((await finalise(id, draftPayload())).status).toBe(200);

    const invoice = await Invoice.findById(id);
    expect(invoice!.customerId).toBeNull();

    const html = await renderInvoiceHtml(await invoiceToRenderModel(invoice!));
    expect(html).toContain('A Customer Ltd.');
    expect(html).toContain('AB12 CDE');
  });

  it('issues normally with a customer but no vehicle chosen', async () => {
    await signIn();
    const customerId = await newCustomer('Alice Baker');
    const created = await draft(draftPayload({ customerId }));
    const { id } = await readJson<{ id: string }>(created);

    const res = await finalise(id, draftPayload({ customerId }));
    expect(res.status).toBe(200);

    const invoice = await Invoice.findById(id).lean();
    expect(String(invoice!.customerId)).toBe(customerId);
    expect(invoice!.vehicleId).toBeNull();
    expect(invoice!.status).toBe('finalised');
  });
});

describe('a customer’s figures', () => {
  /** Issue an invoice for `customerId` with a given total and payment. */
  async function issueFor(customerId: string | null, price: string, paid: string) {
    const payload = draftPayload({
      items: [{ partNumber: '', description: 'Work', quantity: '1', price }],
      amountPaid: paid,
      ...(customerId ? { customerId } : {}),
    });
    const created = await draft(payload);
    const { id } = await readJson<{ id: string }>(created);
    const res = await finalise(id, payload);
    expect(res.status).toBe(200);
    return id;
  }

  it('totals only the invoices actually linked to that customer', async () => {
    await signIn();
    const alice = await newCustomer('Alice Baker');
    const bob = await newCustomer('Bob Stone');

    await issueFor(alice, '100.00', '40.00');
    await issueFor(alice, '50.00', '0');
    await issueFor(bob, '999.00', '0');
    await issueFor(null, '777.00', '0'); // freehand, linked to nobody

    const res = await customerInvoicesRoute(
      getRequest(`/api/customers/${alice}/invoices`),
      ctx({ id: alice }),
    );
    const body = await readJson<{
      total: number;
      financials: {
        invoiceCount: number;
        totalInvoicedPence: number;
        totalReceivedPence: number;
        totalOutstandingPence: number;
      };
    }>(res);

    expect(body.financials.invoiceCount).toBe(2);
    // 100.00 + 50.00 with VAT at the shipped rule's rate; the figures are
    // whatever the engine produced, so they are compared to the stored
    // invoices rather than to a number typed here.
    const stored = await Invoice.find({ customerId: alice, status: 'finalised' }).lean();
    const invoiced = stored.reduce((n, i) => n + i.totalAmountPence, 0);
    const received = stored.reduce((n, i) => n + i.amountPaidPence, 0);
    expect(body.financials.totalInvoicedPence).toBe(invoiced);
    expect(body.financials.totalReceivedPence).toBe(received);
    expect(body.financials.totalOutstandingPence).toBe(invoiced - received);
  });

  it('counts each invoice once', async () => {
    await signIn();
    const alice = await newCustomer('Alice Baker');
    await issueFor(alice, '100.00', '0');

    const res = await customerInvoicesRoute(
      getRequest(`/api/customers/${alice}/invoices`),
      ctx({ id: alice }),
    );
    const body = await readJson<{ rows: unknown[]; financials: { invoiceCount: number } }>(res);
    expect(body.rows).toHaveLength(1);
    expect(body.financials.invoiceCount).toBe(1);
  });

  it('drops a voided invoice from the money but keeps it in the history', async () => {
    await signIn();
    const alice = await newCustomer('Alice Baker');
    const keep = await issueFor(alice, '100.00', '0');
    const kill = await issueFor(alice, '500.00', '0');

    const voided = await voidRoute(
      jsonRequest(`/api/invoices/${kill}/void`, { reason: 'Issued in error, replaced.' }),
      ctx({ id: kill }),
    );
    expect(voided.status).toBe(200);

    const res = await customerInvoicesRoute(
      getRequest(`/api/customers/${alice}/invoices`),
      ctx({ id: alice }),
    );
    const body = await readJson<{
      rows: Array<{ id: string; status: string }>;
      financials: { invoiceCount: number; totalInvoicedPence: number };
    }>(res);

    // Counted once, and only the surviving invoice.
    expect(body.financials.invoiceCount).toBe(1);
    const kept = await Invoice.findById(keep).lean();
    expect(body.financials.totalInvoicedPence).toBe(kept!.totalAmountPence);

    // Still visible in the list, labelled for what it is.
    const statuses = Object.fromEntries(body.rows.map((r) => [r.id, r.status]));
    expect(statuses[kill]).toBe('void');
    expect(statuses[keep]).toBe('finalised');
  });

  it('does not count a draft as money owed', async () => {
    await signIn();
    const alice = await newCustomer('Alice Baker');
    await draft(draftPayload({ customerId: alice }));

    const res = await customerInvoicesRoute(
      getRequest(`/api/customers/${alice}/invoices`),
      ctx({ id: alice }),
    );
    const body = await readJson<{
      rows: unknown[];
      financials: { invoiceCount: number; totalInvoicedPence: number };
    }>(res);

    expect(body.rows).toHaveLength(1); // listed
    expect(body.financials.invoiceCount).toBe(0); // not counted
    expect(body.financials.totalInvoicedPence).toBe(0);
  });

  it('reports a payment as one figure per invoice, inventing no transactions', async () => {
    /**
     * This application records an amount received against an invoice and
     * nothing else -- no dates, no methods, no instalments. A history that
     * presented that single figure as a list of payments would be inventing
     * records the business does not hold.
     */
    await signIn();
    const alice = await newCustomer('Alice Baker');
    const id = await issueFor(alice, '100.00', '40.00');

    const res = await customerInvoicesRoute(
      getRequest(`/api/customers/${alice}/invoices`),
      ctx({ id: alice }),
    );
    const body = await readJson<{ rows: Array<Record<string, unknown>> }>(res);

    expect(body.rows).toHaveLength(1);
    const row = body.rows[0]!;
    const stored = await Invoice.findById(id).lean();
    expect(row.amountPaidPence).toBe(stored!.amountPaidPence);
    for (const invented of ['payments', 'paymentDate', 'paymentMethod', 'transactions']) {
      expect(row).not.toHaveProperty(invented);
    }
  });

  it('is empty, not broken, for a customer with no invoices', async () => {
    await signIn();
    const fresh = await newCustomer('Nobody Yet');
    const res = await customerInvoicesRoute(
      getRequest(`/api/customers/${fresh}/invoices`),
      ctx({ id: fresh }),
    );
    const body = await readJson<{
      rows: unknown[];
      financials: { invoiceCount: number; totalOutstandingPence: number };
    }>(res);
    expect(body.rows).toEqual([]);
    expect(body.financials.invoiceCount).toBe(0);
    expect(body.financials.totalOutstandingPence).toBe(0);
  });
});

describe('archiving a customer', () => {
  it('leaves their invoices in the books untouched', async () => {
    await signIn();
    const alice = await newCustomer('Alice Baker');
    const payload = draftPayload({ customerId: alice });
    const created = await draft(payload);
    const { id } = await readJson<{ id: string }>(created);
    expect((await finalise(id, payload)).status).toBe(200);

    const before = await Invoice.findById(id).lean();

    await Customer.findByIdAndUpdate(alice, { $set: { isActive: false } });

    const after = await Invoice.findById(id).lean();
    expect(after!.status).toBe(before!.status);
    expect(after!.invoiceNumber).toBe(before!.invoiceNumber);
    expect(after!.totalAmountPence).toBe(before!.totalAmountPence);
    expect(String(after!.customerId)).toBe(alice);
  });
});
