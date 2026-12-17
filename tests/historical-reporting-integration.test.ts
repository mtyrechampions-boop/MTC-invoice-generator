import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

import { connectToDatabase, disconnectFromDatabase } from '@/lib/db';
import { createSession } from '@/lib/auth';
import { HISTORICAL_PDF_BUCKET } from '@/lib/gridfs';
import { closeBrowser } from '@/lib/pdf';
import { HistoricalInvoice } from '@/models/HistoricalInvoice';
import { Invoice } from '@/models/Invoice';
import { InvoiceCounter, INVOICE_NUMBER_COUNTER } from '@/models/InvoiceCounter';
import {
  dashboardStats,
  listUnifiedInvoices,
} from '@/features/invoice/queries';
import { invoiceQuerySchema } from '@/lib/validation';
import { monthKeyUTC, monthLabelUTC } from '@/features/reporting/historical-reporting';

import { GET as dashboardApiRoute } from '@/app/api/dashboard/route';
import { GET as invoicesApiRoute, POST as createInvoiceRoute } from '@/app/api/invoices/route';
import { POST as finaliseInvoiceRoute } from '@/app/api/invoices/[id]/finalise/route';
import { POST as uploadHistoricalRoute } from '@/app/api/historical-invoices/upload/route';
import { POST as importHistoricalRoute } from '@/app/api/historical-invoices/import/route';
import { PATCH as patchHistoricalRoute } from '@/app/api/historical-invoices/[id]/route';

import {
  resetDatabase,
  createTestUser,
  confirmCalculationRule,
  getRequest,
  jsonRequest,
  ctx,
  readJson,
  draftPayload,
} from './helpers';

async function buildSimplePdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  let y = 780;
  for (const line of lines) {
    page.drawText(line, { x: 50, y, size: 11, font, color: rgb(0, 0, 0) });
    y -= 20;
  }
  return Buffer.from(await doc.save());
}

function uploadRequest(name: string, bytes: Buffer) {
  const form = new FormData();
  const file = new File([new Uint8Array(bytes)], name, { type: 'application/pdf' });
  form.append('file', file, name);
  return new Request('http://localhost:3000/api/historical-invoices/upload', {
    method: 'POST',
    body: form,
  });
}

async function seedImportedHistoricalDirect(input: {
  invoiceNumber: string | null;
  invoiceNumberNumeric?: number | null;
  invoiceDate: Date | null;
  customerName: string;
  vehicleRegistration: string;
  totalAmountPence: number | null;
  amountPaidPence: number | null;
  balanceDuePence: number | null;
  uploadedAt?: Date;
  userId: string;
  duplicateConflict?: {
    hasDuplicateInvoiceNumber?: boolean;
    hasDuplicateFileHash?: boolean;
    matchingGeneratedInvoiceId?: string | null;
    reason?: string | null;
  };
}) {
  const oid = new mongoose.Types.ObjectId();
  return HistoricalInvoice.create({
    invoiceNumber: input.invoiceNumber,
    invoiceNumberNumeric: input.invoiceNumberNumeric ?? null,
    invoiceDate: input.invoiceDate,
    customerName: input.customerName,
    vehicleRegistration: input.vehicleRegistration,
    totalAmountPence: input.totalAmountPence,
    amountPaidPence: input.amountPaidPence,
    balanceDuePence: input.balanceDuePence,
    originalFilename: `hist-${oid.toHexString()}.pdf`,
    fileHash: oid.toHexString().padEnd(64, 'a'),
    gridFsFileId: oid,
    fileSize: 1200,
    uploadedBy: input.userId,
    uploadedAt: input.uploadedAt ?? new Date('2026-12-17T10:00:00.000Z'),
    importedBy: input.userId,
    importedAt: input.uploadedAt ?? new Date('2026-12-17T10:05:00.000Z'),
    extractionStatus: 'extracted',
    reviewStatus: 'imported',
    ...(input.duplicateConflict ? { duplicateConflict: input.duplicateConflict } : {}),
  });
}

beforeEach(async () => {
  await resetDatabase();
  const conn = await connectToDatabase();
  const db = conn.connection.db!;
  await HistoricalInvoice.deleteMany({});
  await db.collection(`${HISTORICAL_PDF_BUCKET}.files`).deleteMany({});
  await db.collection(`${HISTORICAL_PDF_BUCKET}.chunks`).deleteMany({});
});

afterAll(async () => {
  await closeBrowser();
  await disconnectFromDatabase();
});

describe('Historical Invoice integration with Invoice History & Dashboard', () => {
  it('combines generated and imported historical invoices in unified history grouped accurately across month/year boundaries', async () => {
    await confirmCalculationRule('gross-is-value-plus-line-vat');
    const admin = await createTestUser({ role: 'superadmin' });
    await createSession(String(admin._id));

    // Seed 1 finalised generated invoice in December 2026 (#1021).
    const payload = draftPayload({
      invoiceDate: '2026-12-10',
      customer: { name: 'Generated Dec Customer', address: '1 High St', email: '' },
      vehicle: { registrationNumber: 'GEN26AA', vehicleModel: 'Focus', colour: '' },
      items: [{ partNumber: 'P1', description: 'Tyre', quantity: '1', price: '100.00', vatRateBasisPoints: '20' }],
      amountPaid: '120.00',
    });
    const created = await createInvoiceRoute(jsonRequest('/api/invoices', payload));
    expect(created.status).toBe(201);
    const { id: genId } = await readJson<{ id: string }>(created);
    const finRes = await finaliseInvoiceRoute(
      jsonRequest(`/api/invoices/${genId}/finalise`, { ...payload, confirmed: true }),
      ctx({ id: genId }),
    );
    expect(finRes.status).toBe(200);

    // Seed historical invoices dated across Dec 2026 / Nov 2026 / Oct 2026 / Jan 2026 / Dec 2025,
    // ALL uploaded on 2026-12-17 so we prove ordering & grouping follow invoiceDate, not uploadedAt!
    await Promise.all([
      seedImportedHistoricalDirect({
        invoiceNumber: '#950',
        invoiceNumberNumeric: 950,
        invoiceDate: new Date('2026-10-26T00:00:00.000Z'),
        customerName: 'Mobile Tyre FItter LTD',
        vehicleRegistration: 'GF26UGR',
        totalAmountPence: 40_000,
        amountPaidPence: 40_000,
        balanceDuePence: 0,
        userId: String(admin._id),
      }),
      seedImportedHistoricalDirect({
        invoiceNumber: '#940',
        invoiceNumberNumeric: 940,
        invoiceDate: new Date('2026-01-01T00:00:00.000Z'),
        customerName: 'New Year Motors',
        vehicleRegistration: 'JAN26AA',
        totalAmountPence: 20_000,
        amountPaidPence: 5_000,
        balanceDuePence: 15_000,
        userId: String(admin._id),
      }),
      seedImportedHistoricalDirect({
        invoiceNumber: '#930',
        invoiceNumberNumeric: 930,
        invoiceDate: new Date('2025-12-31T23:59:59.000Z'),
        customerName: 'Year End Garage',
        vehicleRegistration: 'DEC25BB',
        totalAmountPence: 30_000,
        amountPaidPence: 0,
        balanceDuePence: 30_000,
        userId: String(admin._id),
      }),
    ]);

    // Verify year-boundary month keys & labels never mix December and January.
    expect(monthKeyUTC(new Date('2025-12-31T23:59:59.000Z'))).toBe('2025-12');
    expect(monthLabelUTC('2025-12')).toBe('December 2025');
    expect(monthKeyUTC(new Date('2026-01-01T00:00:00.000Z'))).toBe('2026-01');
    expect(monthLabelUTC('2026-01')).toBe('January 2026');

    const unified = await listUnifiedInvoices(invoiceQuerySchema.parse({}), String(admin._id), {
      id: String(admin._id),
      role: 'superadmin',
    });

    expect(unified.total).toBe(4);
    expect(unified.rows.map((r) => ({
      num: r.invoiceNumberLabel,
      src: r.source,
      month: monthKeyUTC(new Date(r.invoiceDateISO)),
    }))).toEqual([
      { num: expect.stringMatching(/1021$/), src: 'generated', month: '2026-12' },
      { num: '#950', src: 'historical', month: '2026-10' },
      { num: '#940', src: 'historical', month: '2026-01' },
      { num: '#930', src: 'historical', month: '2025-12' },
    ]);

    // Date filter for October 2026 matches only the October historical invoice, not December uploads.
    const octOnly = await listUnifiedInvoices(
      invoiceQuerySchema.parse({ year: 2026, month: 10 }),
      String(admin._id),
      { id: String(admin._id), role: 'superadmin' },
    );
    expect(octOnly.total).toBe(1);
    expect(octOnly.rows[0]!.invoiceNumberLabel).toBe('#950');

    // Search, source filter, and cross-collection pagination work cleanly.
    const regSearch = await listUnifiedInvoices(
      invoiceQuerySchema.parse({ search: 'JAN26AA' }),
      String(admin._id),
      { id: String(admin._id), role: 'superadmin' },
    );
    expect(regSearch.total).toBe(1);
    expect(regSearch.rows[0]!.source).toBe('historical');

    const histOnly = await listUnifiedInvoices(
      invoiceQuerySchema.parse({ source: 'historical', page: 1, pageSize: 5 }),
      String(admin._id),
      { id: String(admin._id), role: 'superadmin' },
    );
    expect(histOnly.total).toBe(3);
    expect(histOnly.rows.every((r) => r.source === 'historical')).toBe(true);

    // Unified GET /api/invoices?includeHistorical=1 returns both sources cleanly.
    const apiRes = await invoicesApiRoute(getRequest('/api/invoices?includeHistorical=1'));
    expect(apiRes.status).toBe(200);
    const apiJson = await readJson<{ total: number }>(apiRes);
    expect(apiJson.total).toBe(4);
  }, 60_000);

  it('includes verified historical amounts in dashboard totals, monthly chart, and status chart (without forcing missing financials to unpaid)', async () => {
    await confirmCalculationRule('gross-is-value-plus-line-vat');
    const admin = await createTestUser({ role: 'superadmin' });
    await createSession(String(admin._id));

    // Create 1 generated invoice (Paid: £120.00) dated in the current month so it falls in every window.
    const todayISO = new Date().toISOString().slice(0, 10);
    const payload = draftPayload({
      invoiceDate: todayISO,
      items: [{ partNumber: 'P1', description: 'Tyre', quantity: '1', price: '100.00', vatRateBasisPoints: '20' }],
      amountPaid: '120.00',
    });
    const cRes = await createInvoiceRoute(jsonRequest('/api/invoices', payload));
    expect(cRes.status).toBe(201);
    const { id: genId } = await readJson<{ id: string }>(cRes);
    const finRes = await finaliseInvoiceRoute(
      jsonRequest(`/api/invoices/${genId}/finalise`, { ...payload, confirmed: true }),
      ctx({ id: genId }),
    );
    expect(finRes.status).toBe(200);

    const before = await dashboardStats('all');
    expect(before.totalInvoices).toBe(1);
    expect(before.generatedInvoices).toBe(1);
    expect(before.historicalInvoices).toBe(0);
    expect(before.totalInvoicedPence).toBe(12_000);
    expect(before.totalPaidPence).toBe(12_000);
    expect(before.totalOutstandingPence).toBe(0);

    // Now seed historical invoices:
    // 1) Paid historical dated 2 months ago: Total £300, Paid £300, Due £0
    const twoMonthsAgo = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 2, 15));
    const twoMonthsAgoKey = monthKeyUTC(twoMonthsAgo);
    await seedImportedHistoricalDirect({
      invoiceNumber: '#801',
      invoiceNumberNumeric: 801,
      invoiceDate: twoMonthsAgo,
      customerName: 'Hist Paid',
      vehicleRegistration: 'HP801',
      totalAmountPence: 30_000,
      amountPaidPence: 30_000,
      balanceDuePence: 0,
      userId: String(admin._id),
    });
    // 2) Partially paid historical dated 1 month ago: Total £200, Paid £50, Due £150
    const oneMonthAgo = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 10));
    const oneMonthAgoKey = monthKeyUTC(oneMonthAgo);
    await seedImportedHistoricalDirect({
      invoiceNumber: '#802',
      invoiceNumberNumeric: 802,
      invoiceDate: oneMonthAgo,
      customerName: 'Hist Partial',
      vehicleRegistration: 'HP802',
      totalAmountPence: 20_000,
      amountPaidPence: 5_000,
      balanceDuePence: 15_000,
      userId: String(admin._id),
    });
    // 3) Unpaid historical: Total £100, Paid £0, Due £100
    await seedImportedHistoricalDirect({
      invoiceNumber: '#803',
      invoiceNumberNumeric: 803,
      invoiceDate: oneMonthAgo,
      customerName: 'Hist Unpaid',
      vehicleRegistration: 'HU803',
      totalAmountPence: 10_000,
      amountPaidPence: 0,
      balanceDuePence: 10_000,
      userId: String(admin._id),
    });
    // 4) Historical missing payment metadata: Total £95, Paid null, Due null -> Unknown status, 0 outstanding!
    await seedImportedHistoricalDirect({
      invoiceNumber: '#804',
      invoiceNumberNumeric: 804,
      invoiceDate: oneMonthAgo,
      customerName: 'Hist Missing Pay',
      vehicleRegistration: 'HM804',
      totalAmountPence: 9_500,
      amountPaidPence: null,
      balanceDuePence: null,
      userId: String(admin._id),
    });
    // 5) Historical colliding with generated #1021 -> excluded from dashboard money totals & never double-counted!
    await seedImportedHistoricalDirect({
      invoiceNumber: '#1021',
      invoiceNumberNumeric: 1021,
      invoiceDate: oneMonthAgo,
      customerName: 'Collision Invoice',
      vehicleRegistration: 'COL21',
      totalAmountPence: 99_900,
      amountPaidPence: 99_900,
      balanceDuePence: 0,
      userId: String(admin._id),
      duplicateConflict: { hasDuplicateInvoiceNumber: true, matchingGeneratedInvoiceId: genId },
    });

    const after = await dashboardStats('all');

    // Delta over generated-only totals must match verified non-conflicting historical sums:
    // + (300 + 200 + 100 + 95 = £695 invoiced), + (300 + 50 + 0 = £350 paid), + (0 + 150 + 100 = £250 due)
    expect(after.generatedInvoices).toBe(1);
    expect(after.historicalInvoices).toBe(4);
    expect(after.historicalConflictCount).toBe(1);
    expect(after.totalInvoices).toBe(5);
    expect(after.totalInvoicedPence - before.totalInvoicedPence).toBe(69_500);
    expect(after.totalPaidPence - before.totalPaidPence).toBe(35_000);
    expect(after.totalOutstandingPence - before.totalOutstandingPence).toBe(25_000);

    // Status distribution: 2 paid (1 gen + 1 hist), 1 partial, 1 unpaid, 1 unknown = 5 totalInvoices!
    expect(after.paidCount).toBe(2);
    expect(after.partiallyPaidCount).toBe(1);
    expect(after.unpaidCount).toBe(1);
    expect(after.unknownStatusCount).toBe(1);
    expect(
      after.paidCount + after.partiallyPaidCount + after.unpaidCount + after.unknownStatusCount,
    ).toBe(after.totalInvoices);

    // Monthly chart attributes historical totals strictly to invoiceDate months:
    const bucket2 = after.monthly.find((m) => m.month === twoMonthsAgoKey);
    expect(bucket2?.count).toBe(1);
    expect(bucket2?.invoicedPence).toBe(30_000);
    expect(bucket2?.paidPence).toBe(30_000);

    const bucket1 = after.monthly.find((m) => m.month === oneMonthAgoKey);
    expect(bucket1?.count).toBe(3); // #802, #803, #804 (collision #1021 excluded!)
    expect(bucket1?.invoicedPence).toBe(39_500);
    expect(bucket1?.paidPence).toBe(5_000);

    // Live invoice & counter untouched.
    const counter = await InvoiceCounter.findOne({ counterName: INVOICE_NUMBER_COUNTER }).lean();
    expect(counter?.currentValue).toBe(1021);
    expect((await Invoice.findById(genId).lean())?.totalAmountPence).toBe(12_000);
  }, 60_000);

  it('refreshes /api/dashboard immediately after historical import and metadata updates', async () => {
    const admin = await createTestUser({ role: 'superadmin' });
    await createSession(String(admin._id));

    const initialDash = await readJson<{
      stats: { totalInvoices: number; totalInvoicedPence: number; totalPaidPence: number };
    }>(await dashboardApiRoute(getRequest('/api/dashboard?range=all')));
    expect(initialDash.stats.totalInvoices).toBe(0);

    // Upload & extract a historical PDF via API.
    const pdf = await buildSimplePdf([
      'Invoice Number: #1042',
      `Date: 15/11/${new Date().getUTCFullYear()}`,
      'Name: Refresh Garage Ltd',
      'Registration Number: RF26GAR',
      'TOTAL AMOUNT £500.00',
      'BALANCE PAID £200.00',
      'BALANCE DUE £300.00',
    ]);
    const upRes = await uploadHistoricalRoute(uploadRequest('hist-1042.pdf', pdf));
    expect(upRes.status).toBe(201);
    const { record } = await readJson<{ record: { id: string } }>(upRes);

    // Staged (not yet imported) record must NOT alter dashboard totals!
    const beforeImportDash = await readJson<{
      stats: { totalInvoices: number; totalInvoicedPence: number };
    }>(await dashboardApiRoute(getRequest('/api/dashboard?range=all')));
    expect(beforeImportDash.stats.totalInvoices).toBe(0);

    // Confirm import -> dashboard API reflects new values immediately!
    const impRes = await importHistoricalRoute(
      jsonRequest('/api/historical-invoices/import', { ids: [record.id] }),
    );
    expect(impRes.status).toBe(200);

    const afterImportDash = await readJson<{
      stats: {
        totalInvoices: number;
        totalInvoicedPence: number;
        totalPaidPence: number;
        totalOutstandingPence: number;
      };
    }>(await dashboardApiRoute(getRequest('/api/dashboard?range=all')));
    expect(afterImportDash.stats.totalInvoices).toBe(1);
    expect(afterImportDash.stats.totalInvoicedPence).toBe(50_000);
    expect(afterImportDash.stats.totalPaidPence).toBe(20_000);
    expect(afterImportDash.stats.totalOutstandingPence).toBe(30_000);

    // Superadmin updates metadata (full payment received) -> dashboard API & unified history update immediately!
    const editRes = await patchHistoricalRoute(
      jsonRequest(
        `/api/historical-invoices/${record.id}`,
        { amountPaid: '500.00', balanceDue: '0.00' },
        'PATCH',
      ),
      ctx({ id: record.id }),
    );
    expect(editRes.status).toBe(200);

    const afterEditDash = await readJson<{
      stats: {
        paidCount: number;
        totalPaidPence: number;
        totalOutstandingPence: number;
      };
    }>(await dashboardApiRoute(getRequest('/api/dashboard?range=all')));
    expect(afterEditDash.stats.paidCount).toBe(1);
    expect(afterEditDash.stats.totalPaidPence).toBe(50_000);
    expect(afterEditDash.stats.totalOutstandingPence).toBe(0);
  });
});
