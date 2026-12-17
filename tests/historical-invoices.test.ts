import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';

import { connectToDatabase, disconnectFromDatabase } from '@/lib/db';
import { createSession } from '@/lib/auth';
import { HISTORICAL_PDF_BUCKET, loadHistoricalPdf, PDF_BUCKET } from '@/lib/gridfs';
import { generateInvoicePdf, closeBrowser } from '@/lib/pdf';
import { TEMPLATE_DEFAULTS } from '@/models/CompanySettings';
import { HistoricalInvoice } from '@/models/HistoricalInvoice';
import { Invoice } from '@/models/Invoice';
import { InvoiceCounter, INVOICE_NUMBER_COUNTER } from '@/models/InvoiceCounter';
import { AuditLog } from '@/models/AuditLog';
import { extractTextFromPdfBuffer } from '@/features/historical-invoice/pdf-extract';
import { parseHistoricalInvoiceText } from '@/features/historical-invoice/parser';

import { GET as listHistoricalRoute } from '@/app/api/historical-invoices/route';
import { POST as uploadHistoricalRoute } from '@/app/api/historical-invoices/upload/route';
import { POST as importHistoricalRoute } from '@/app/api/historical-invoices/import/route';
import {
  GET as getHistoricalRoute,
  PATCH as patchHistoricalRoute,
  DELETE as deleteHistoricalRoute,
} from '@/app/api/historical-invoices/[id]/route';
import { GET as downloadHistoricalRoute } from '@/app/api/historical-invoices/[id]/download/route';

import { POST as createInvoiceRoute } from '@/app/api/invoices/route';
import { POST as finaliseInvoiceRoute } from '@/app/api/invoices/[id]/finalise/route';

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

function uploadRequest(files: Array<{ name: string; bytes: Buffer; type?: string }>) {
  const form = new FormData();
  for (const f of files) {
    const file = new File([new Uint8Array(f.bytes)], f.name, {
      type: f.type ?? 'application/pdf',
    });
    form.append('file', file, f.name);
  }
  return new Request('http://localhost:3000/api/historical-invoices/upload', {
    method: 'POST',
    body: form,
  });
}

async function resetHistoricalStorage() {
  const conn = await connectToDatabase();
  const db = conn.connection.db!;
  await HistoricalInvoice.deleteMany({});
  await db.collection(`${HISTORICAL_PDF_BUCKET}.files`).deleteMany({});
  await db.collection(`${HISTORICAL_PDF_BUCKET}.chunks`).deleteMany({});
}

beforeEach(async () => {
  await resetDatabase();
  await resetHistoricalStorage();
  delete process.env.HISTORICAL_MAX_PDF_BYTES;
});

afterAll(async () => {
  await closeBrowser();
  await disconnectFromDatabase();
});

describe('Historical Invoice Archive & Bulk PDF Import', () => {
  describe('PDF extraction & parser accuracy', () => {
    it('extracts invoice details from an MTC Chromium-rendered #1036 sample PDF', async () => {
      const pdfBytes = await generateInvoicePdf({
        invoiceNumber: 1036,
        invoiceNumberLabel: '#1036',
        invoiceDateISO: '2026-10-26T00:00:00.000Z',
        company: { ...TEMPLATE_DEFAULTS },
        vehicle: { registrationNumber: 'GF26UGR', vehicleModel: 'PEUGEOT', colour: '' },
        customer: {
          name: 'Mobile Tyre FItter LTD',
          address: '10 High Street\nLondon SW1 1AA',
        },
        items: [
          {
            partNumber: 'NT-1',
            description: 'New tyre + Mobile Tyre Fitting Callout',
            quantity: '1',
            pricePence: 33333,
            valuePence: 33333,
            vatRateBasisPoints: 2000,
            vatPence: 6667,
            grossPence: 40000,
          },
        ],
        totalValuePence: 33333,
        totalVatPence: 6667,
        totalAmountPence: 40000,
        amountPaidPence: 40000,
        balanceDuePence: 0,
        status: 'finalised',
        calculationRuleId: 'gross-is-value-plus-line-vat',
        showsVat: true,
      });

      const extracted = await extractTextFromPdfBuffer(pdfBytes);
      expect(extracted.status).toBe('extracted');

      const parsed = parseHistoricalInvoiceText(
        extracted.text,
        extracted.status,
        extracted.pagesSegments[0],
      );
      expect(parsed.invoiceNumber).toBe('#1036');
      expect(parsed.invoiceNumberNumeric).toBe(1036);
      expect(parsed.invoiceDate?.toISOString().slice(0, 10)).toBe('2026-10-26');
      expect(parsed.customerName).toBe('Mobile Tyre FItter LTD');
      expect(parsed.vehicleRegistration).toBe('GF26UGR');
      expect(parsed.vehicleModel).toBe('PEUGEOT');
      expect(parsed.description).toBe('New tyre + Mobile Tyre Fitting Callout');
      expect(parsed.totalAmount).toBe(400);
      expect(parsed.amountPaid).toBe(400);
      expect(parsed.balanceDue).toBe(0);
      expect(parsed.currency).toBe('GBP');
      expect(parsed.missingFields).toEqual([]);
      expect(parsed.extractionStatus).toBe('extracted');
    }, 60_000);

    it('marks missing fields cleanly and flags empty/scanned PDFs for manual review without inventing values', async () => {
      const blankPdfDoc = await PDFDocument.create();
      blankPdfDoc.addPage([595, 842]);
      const blankPdf = Buffer.from(await blankPdfDoc.save());

      const extracted = await extractTextFromPdfBuffer(blankPdf);
      expect(extracted.status).toBe('manual-review-required');

      const parsed = parseHistoricalInvoiceText(extracted.text, extracted.status);
      expect(parsed.invoiceNumber).toBeNull();
      expect(parsed.invoiceDate).toBeNull();
      expect(parsed.customerName).toBe('');
      expect(parsed.totalAmount).toBeNull();
      expect(parsed.extractionStatus).toBe('manual-review-required');
      expect(parsed.missingFields).toContain('invoiceNumber');
      expect(parsed.missingFields).toContain('totalAmount');

      const partialPdf = await buildSimplePdf([
        'Invoice Number: #1090',
        'TOTAL AMOUNT 150.00',
      ]);
      const partialExt = await extractTextFromPdfBuffer(partialPdf);
      const partialParsed = parseHistoricalInvoiceText(partialExt.text, partialExt.status);
      expect(partialParsed.invoiceNumber).toBe('#1090');
      expect(partialParsed.totalAmount).toBe(150);
      expect(partialParsed.extractionStatus).toBe('partial');
      expect(partialParsed.missingFields).toEqual(
        expect.arrayContaining(['invoiceDate', 'customerName', 'vehicleRegistration']),
      );
    });
  });

  describe('Upload validation & security', () => {
    it('rejects unauthenticated uploads, invalid signatures, non-PDF types, empty files, corrupted PDFs, and oversized files', async () => {
      const fakePdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');

      // Anonymous request -> 401
      const anonRes = await uploadHistoricalRoute(
        uploadRequest([{ name: 'test.pdf', bytes: fakePdf }]),
      );
      expect(anonRes.status).toBe(401);

      const user = await createTestUser({ role: 'superadmin' });
      await createSession(String(user._id));

      // Empty upload -> 422
      const emptyForm = new FormData();
      const emptyRes = await uploadHistoricalRoute(
        new Request('http://localhost:3000/api/historical-invoices/upload', {
          method: 'POST',
          body: emptyForm,
        }),
      );
      expect(emptyRes.status).toBe(422);

      // Invalid file type -> 422
      const txtRes = await uploadHistoricalRoute(
        uploadRequest([
          { name: 'notes.txt', bytes: Buffer.from('not a pdf document at all '.repeat(5)), type: 'text/plain' },
        ]),
      );
      expect(txtRes.status).toBe(422);

      // Invalid PDF signature -> 422
      const badSigRes = await uploadHistoricalRoute(
        uploadRequest([
          { name: 'fake.pdf', bytes: Buffer.from('HELLO THIS IS NOT A PDF '.repeat(10)) },
        ]),
      );
      expect(badSigRes.status).toBe(422);

      // Corrupted PDF body (valid header & EOF, corrupted objects) -> 422
      const corruptRes = await uploadHistoricalRoute(
        uploadRequest([
          {
            name: 'corrupt.pdf',
            bytes: Buffer.from('%PDF-1.7\n' + 'corrupted-garbage-bytes-'.repeat(10) + '\n%%EOF'),
          },
        ]),
      );
      expect(corruptRes.status).toBe(422);

      // Oversized file -> 413
      const validPdf = await buildSimplePdf(['Invoice Number: #1099']);
      process.env.HISTORICAL_MAX_PDF_BYTES = '1024';
      const bigPdf = Buffer.concat([validPdf, Buffer.alloc(1024, 0x20)]);
      const bigRes = await uploadHistoricalRoute(
        uploadRequest([{ name: 'oversized.pdf', bytes: bigPdf }]),
      );
      expect(bigRes.status).toBe(413);
    });

    it('rejects duplicate PDF file hashes without storing a duplicate record or GridFS file', async () => {
      const user = await createTestUser({ role: 'superadmin' });
      await createSession(String(user._id));

      const pdf = await buildSimplePdf([
        'Invoice Number: #1050',
        'Date: 01/11/2026',
        'Name: Alpha Fleet Ltd',
        'Registration Number: AB12CDE',
        'TOTAL AMOUNT £120.00',
        'BALANCE PAID £120.00',
        'BALANCE DUE £0.00',
      ]);

      const first = await uploadHistoricalRoute(
        uploadRequest([{ name: 'inv-1050.pdf', bytes: pdf }]),
      );
      expect(first.status).toBe(201);

      const second = await uploadHistoricalRoute(
        uploadRequest([{ name: 'inv-1050-copy.pdf', bytes: pdf }]),
      );
      expect(second.status).toBe(409);
      const dupBody = await readJson<{ error: string; duplicateFileHash?: boolean }>(second);
      expect(dupBody.duplicateFileHash).toBe(true);

      expect(await HistoricalInvoice.countDocuments({})).toBe(1);
    });
  });

  describe('Batch import, review, duplicates, concurrency & data isolation', () => {
    it('supports a 16-PDF batch upload, review metadata edit, confirm import, retry/concurrency safety, and archive filtering', async () => {
      const admin = await createTestUser({ role: 'superadmin' });
      await createSession(String(admin._id));

      // Seed 16 unique historical invoice PDFs sequentially (same pattern as the UI upload queue).
      const stagedIds: string[] = [];
      for (let i = 1; i <= 16; i += 1) {
        const invNum = 900 + i;
        const pdf = await buildSimplePdf([
          `Invoice Number: #${invNum}`,
          `Date: ${String(i).padStart(2, '0')}/09/2026`,
          `Name: Historical Customer ${i}`,
          `Registration Number: MT${String(i).padStart(2, '0')}ABC`,
          'Vehicle Model: Ford Transit',
          `TOTAL AMOUNT £${100 + i}.00`,
          i % 2 === 0 ? `BALANCE PAID £${100 + i}.00` : 'BALANCE PAID £50.00',
          i % 2 === 0 ? 'BALANCE DUE £0.00' : `BALANCE DUE £${50 + i}.00`,
        ]);
        const upRes = await uploadHistoricalRoute(
          uploadRequest([{ name: `invoice-${invNum}.pdf`, bytes: pdf }]),
        );
        expect(upRes.status).toBe(201);
        const { record } = await readJson<{ record: { id: string; reviewStatus: string } }>(upRes);
        expect(record.reviewStatus).toBe('ready');
        stagedIds.push(record.id);
      }

      // Edit record 1 before import to verify metadata editing works cleanly.
      const patchRes = await patchHistoricalRoute(
        jsonRequest(
          `/api/historical-invoices/${stagedIds[0]}`,
          { customerEmail: 'fleet1@example.com', description: 'Mobile tyre fitment' },
          'PATCH',
        ),
        ctx({ id: stagedIds[0]! }),
      );
      expect(patchRes.status).toBe(200);

      // Concurrent import requests on the exact same batch: one commits all 16, the racing one skips safely.
      const [imp1, imp2] = await Promise.all([
        importHistoricalRoute(
          jsonRequest('/api/historical-invoices/import', { ids: stagedIds }),
        ),
        importHistoricalRoute(
          jsonRequest('/api/historical-invoices/import', { ids: stagedIds }),
        ),
      ]);
      expect(imp1.status).toBe(200);
      expect(imp2.status).toBe(200);

      const s1 = await readJson<{ successfullyImported: number; skipped: unknown[] }>(imp1);
      const s2 = await readJson<{ successfullyImported: number; skipped: unknown[] }>(imp2);
      expect(s1.successfullyImported + s2.successfullyImported).toBe(16);
      expect(await HistoricalInvoice.countDocuments({ reviewStatus: 'imported' })).toBe(16);

      // Retry after completion must never create duplicates.
      const retryRes = await importHistoricalRoute(
        jsonRequest('/api/historical-invoices/import', { ids: stagedIds.slice(0, 5) }),
      );
      expect(retryRes.status).toBe(200);
      const retrySummary = await readJson<{ successfullyImported: number; skipped: unknown[] }>(
        retryRes,
      );
      expect(retrySummary.successfullyImported).toBe(0);
      expect(retrySummary.skipped.length).toBe(5);

      // Search & payment filters work on imported records.
      const searchRes = await listHistoricalRoute(
        getRequest('/api/historical-invoices?search=MT04ABC&payment=paid'),
      );
      expect(searchRes.status).toBe(200);
      const searchJson = await readJson<{
        overview: { totalImported: number };
        archive: { rows: Array<{ invoiceNumber: string; vehicleRegistration: string }> };
      }>(searchRes);
      expect(searchJson.overview.totalImported).toBe(16);
      expect(searchJson.archive.rows.length).toBe(1);
      expect(searchJson.archive.rows[0]!.invoiceNumber).toBe('#904');

      // Live Invoice collection & InvoiceCounter must remain completely untouched.
      expect(await Invoice.countDocuments({})).toBe(0);
      expect(await InvoiceCounter.findOne({ counterName: INVOICE_NUMBER_COUNTER })).toBeNull();
    });

    it('flags duplicate invoice numbers against live generated invoices without touching the live record or counter', async () => {
      await confirmCalculationRule('gross-is-value-plus-line-vat');
      const admin = await createTestUser({ role: 'superadmin' });
      await createSession(String(admin._id));

      // Create & finalise a real generated invoice (#1021).
      const createdRes = await createInvoiceRoute(jsonRequest('/api/invoices', draftPayload()));
      const { id: liveId } = await readJson<{ id: string }>(createdRes);
      const finRes = await finaliseInvoiceRoute(
        jsonRequest(`/api/invoices/${liveId}/finalise`, { ...draftPayload(), confirmed: true }),
        ctx({ id: liveId }),
      );
      expect(finRes.status).toBe(200);

      const liveBefore = await Invoice.findById(liveId).lean();
      const counterBefore = await InvoiceCounter.findOne({ counterName: INVOICE_NUMBER_COUNTER }).lean();
      expect(liveBefore?.invoiceNumber).toBe(1021);

      // Upload a historical PDF that happens to share #1021.
      const collidingPdf = await buildSimplePdf([
        'Invoice Number: #1021',
        'Date: 01/10/2025',
        'Name: Legacy Customer',
        'Registration Number: LG25XYZ',
        'TOTAL AMOUNT £200.00',
        'BALANCE PAID £200.00',
        'BALANCE DUE £0.00',
      ]);

      const upRes = await uploadHistoricalRoute(
        uploadRequest([{ name: 'legacy-1021.pdf', bytes: collidingPdf }]),
      );
      expect(upRes.status).toBe(201);
      const { record } = await readJson<{
        record: {
          id: string;
          reviewStatus: string;
          duplicateConflict: { hasDuplicateInvoiceNumber: boolean; matchingGeneratedInvoiceId: string | null };
        };
      }>(upRes);

      expect(record.reviewStatus).toBe('duplicate');
      expect(record.duplicateConflict.hasDuplicateInvoiceNumber).toBe(true);
      expect(record.duplicateConflict.matchingGeneratedInvoiceId).toBe(liveId);

      // Confirming import WITHOUT confirmDuplicates keeps it pending cleanly.
      const blockedImport = await importHistoricalRoute(
        jsonRequest('/api/historical-invoices/import', { ids: [record.id] }),
      );
      const blockedSummary = await readJson<{
        successfullyImported: number;
        duplicatesDetected: number;
        awaitingManualReview: number;
      }>(blockedImport);
      expect(blockedSummary.successfullyImported).toBe(0);
      expect(blockedSummary.duplicatesDetected).toBe(1);
      expect(blockedSummary.awaitingManualReview).toBe(1);

      // Confirm live invoice & counter remain completely untouched.
      const liveAfter = await Invoice.findById(liveId).lean();
      const counterAfter = await InvoiceCounter.findOne({ counterName: INVOICE_NUMBER_COUNTER }).lean();
      expect(liveAfter?.totalAmountPence).toBe(liveBefore?.totalAmountPence);
      expect(counterAfter?.currentValue).toBe(counterBefore?.currentValue);
    }, 60_000);
  });

  describe('Download, permissions, GridFS isolation & deletion safety', () => {
    it('serves original untouched PDF bytes, enforces RBAC, isolates GridFS buckets, and cleans up safely on Superadmin delete', async () => {
      const admin = await createTestUser({ email: 'admin@example.com', role: 'superadmin' });
      const employee = await createTestUser({ email: 'emp@example.com', role: 'employee' });

      // Anonymous access denied everywhere.
      const unauthList = await listHistoricalRoute(getRequest('/api/historical-invoices'));
      expect(unauthList.status).toBe(401);

      // Employee uploads & reviews PDF.
      await createSession(String(employee._id));
      const rawPdf = await buildSimplePdf([
        'Invoice Number: #880',
        'Date: 12/08/2025',
        'Name: Roadside Tyres Ltd',
        'Registration Number: RS25TYR',
        'TOTAL AMOUNT £95.00',
        'BALANCE PAID £95.00',
        'BALANCE DUE £0.00',
      ]);
      const expectedHash = createHash('sha256').update(rawPdf).digest('hex');

      const upRes = await uploadHistoricalRoute(
        uploadRequest([{ name: '../../evil\\path/hist 880.pdf', bytes: rawPdf }]),
      );
      expect(upRes.status).toBe(201);
      const { record } = await readJson<{ record: { id: string; originalFilename: string; fileHash: string } }>(upRes);
      // Filename path traversal stripped cleanly.
      expect(record.originalFilename).toBe('hist 880.pdf');
      expect(record.fileHash).toBe(expectedHash);

      // Confirm import as employee.
      const impRes = await importHistoricalRoute(
        jsonRequest('/api/historical-invoices/import', { ids: [record.id] }),
      );
      expect(impRes.status).toBe(200);

      // Employee CANNOT edit or delete an already-imported archive record (403).
      const empEdit = await patchHistoricalRoute(
        jsonRequest(`/api/historical-invoices/${record.id}`, { customerName: 'Changed' }, 'PATCH'),
        ctx({ id: record.id }),
      );
      expect(empEdit.status).toBe(403);

      const empDelete = await deleteHistoricalRoute(
        new Request(`http://localhost:3000/api/historical-invoices/${record.id}`, { method: 'DELETE' }),
        ctx({ id: record.id }),
      );
      expect(empDelete.status).toBe(403);

      // Invalid ID rejected cleanly (422).
      const badIdDownload = await downloadHistoricalRoute(
        getRequest('/api/historical-invoices/not-an-id/download'),
        ctx({ id: 'not-an-id' }),
      );
      expect(badIdDownload.status).toBe(422);

      // Download original PDF bytes and verify byte-for-byte fidelity + headers.
      const dlRes = await downloadHistoricalRoute(
        getRequest(`/api/historical-invoices/${record.id}/download`),
        ctx({ id: record.id }),
      );
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get('content-type')).toBe('application/pdf');
      expect(dlRes.headers.get('content-disposition')).toContain('attachment; filename="hist 880.pdf"');
      const dlBytes = Buffer.from(await dlRes.arrayBuffer());
      expect(createHash('sha256').update(dlBytes).digest('hex')).toBe(expectedHash);

      // Inline preview header check.
      const previewRes = await downloadHistoricalRoute(
        getRequest(`/api/historical-invoices/${record.id}/download?inline=1`),
        ctx({ id: record.id }),
      );
      expect(previewRes.status).toBe(200);
      expect(previewRes.headers.get('content-disposition')).toContain('inline; filename="hist 880.pdf"');

      // GridFS separation check: historical file lives in `historicalInvoicePdfs`, leaving `invoicePdfs` untouched.
      const conn = await connectToDatabase();
      const db = conn.connection.db!;
      const liveBucketCountBefore = await db.collection(`${PDF_BUCKET}.files`).countDocuments({});
      expect(await db.collection(`${HISTORICAL_PDF_BUCKET}.files`).countDocuments({})).toBe(1);
      expect(await db.collection(`${PDF_BUCKET}.files`).countDocuments({})).toBe(liveBucketCountBefore);

      // Stored PDF loads back verbatim from historical bucket.
      const doc = await HistoricalInvoice.findById(record.id).lean();
      const loaded = await loadHistoricalPdf(doc!.gridFsFileId as unknown as mongoose.mongo.ObjectId);
      expect(loaded.equals(rawPdf)).toBe(true);

      // Superadmin deletes record -> GridFS files + chunks removed, audit logged.
      await createSession(String(admin._id));
      const adminGet = await getHistoricalRoute(
        getRequest(`/api/historical-invoices/${record.id}`),
        ctx({ id: record.id }),
      );
      expect(adminGet.status).toBe(200);

      const adminDelete = await deleteHistoricalRoute(
        new Request(`http://localhost:3000/api/historical-invoices/${record.id}`, { method: 'DELETE' }),
        ctx({ id: record.id }),
      );
      expect(adminDelete.status).toBe(200);

      expect(await HistoricalInvoice.countDocuments({})).toBe(0);
      expect(await db.collection(`${HISTORICAL_PDF_BUCKET}.files`).countDocuments({})).toBe(0);
      expect(await db.collection(`${HISTORICAL_PDF_BUCKET}.chunks`).countDocuments({})).toBe(0);

      const deleteAudit = await AuditLog.findOne({ action: 'historical-invoice.delete' }).lean();
      expect(deleteAudit).toBeTruthy();
    });
  });
});
