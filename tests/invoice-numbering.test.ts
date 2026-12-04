import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { connectToDatabase, disconnectFromDatabase, supportsTransactions } from '@/lib/db';
import { InvoiceCounter, INVOICE_NUMBER_COUNTER } from '@/models/InvoiceCounter';
import { Invoice } from '@/models/Invoice';
import { allocateInvoiceNumber, peekNextInvoiceNumber } from '@/features/invoice/service';

/**
 * Invoice numbering is the single place where a bug would be most damaging: two
 * customers holding invoices with the same number is not recoverable after the
 * fact. These tests run against a real MongoDB replica set.
 */

beforeEach(async () => {
  await connectToDatabase();
  await InvoiceCounter.deleteMany({});
  await Invoice.deleteMany({});
});

afterAll(async () => {
  await disconnectFromDatabase();
});

describe('invoice numbering', () => {
  it('runs against a replica set, so transactions are available', async () => {
    expect(await supportsTransactions()).toBe(true);
  });

  it('issues #1021 first, then 1022, then 1023', async () => {
    expect(await peekNextInvoiceNumber()).toBe(1021);
    expect(await allocateInvoiceNumber()).toBe(1021);
    expect(await allocateInvoiceNumber()).toBe(1022);
    expect(await allocateInvoiceNumber()).toBe(1023);
    expect(await peekNextInvoiceNumber()).toBe(1024);
  });

  it('seeds the counter at 1020', async () => {
    await allocateInvoiceNumber();
    const counter = await InvoiceCounter.findOne({ counterName: INVOICE_NUMBER_COUNTER }).lean();
    expect(counter?.currentValue).toBe(1021);
  });

  it('never issues a duplicate under concurrent allocation', async () => {
    const CONCURRENCY = 60;
    const numbers = await Promise.all(
      Array.from({ length: CONCURRENCY }, () => allocateInvoiceNumber()),
    );

    const unique = new Set(numbers);
    expect(unique.size).toBe(CONCURRENCY);

    const sorted = [...numbers].sort((a, b) => a - b);
    expect(sorted[0]).toBe(1021);
    expect(sorted[sorted.length - 1]).toBe(1020 + CONCURRENCY);
    // The sequence is contiguous: no gaps and no repeats.
    for (let i = 0; i < sorted.length; i++) {
      expect(sorted[i]).toBe(1021 + i);
    }
  });

  it('refuses to store two invoices with the same number', async () => {
    const base = {
      invoiceDate: new Date(),
      status: 'finalised' as const,
      createdBy: '507f1f77bcf86cd799439011',
      totalAmountPence: 0,
      totalValuePence: 0,
      totalTaxPence: 0,
      amountPaidPence: 0,
      balanceDuePence: 0,
    };
    await Invoice.create({ ...base, invoiceNumber: 1021 });
    await expect(Invoice.create({ ...base, invoiceNumber: 1021 })).rejects.toThrow();
  });

  it('allows many drafts to coexist with no number', async () => {
    const base = {
      invoiceDate: new Date(),
      status: 'draft' as const,
      invoiceNumber: null,
      createdBy: '507f1f77bcf86cd799439011',
      totalAmountPence: 0,
      totalValuePence: 0,
      totalTaxPence: 0,
      amountPaidPence: 0,
      balanceDuePence: 0,
    };
    await Invoice.create(base);
    await Invoice.create(base);
    await Invoice.create(base);
    expect(await Invoice.countDocuments({ invoiceNumber: null })).toBe(3);
  });

  it('does not reuse the number of a voided invoice', async () => {
    const n1 = await allocateInvoiceNumber();
    await Invoice.create({
      invoiceNumber: n1,
      invoiceDate: new Date(),
      status: 'void',
      createdBy: '507f1f77bcf86cd799439011',
      totalAmountPence: 0,
      totalValuePence: 0,
      totalTaxPence: 0,
      amountPaidPence: 0,
      balanceDuePence: 0,
    });
    const n2 = await allocateInvoiceNumber();
    expect(n2).toBe(n1 + 1);
  });
});
