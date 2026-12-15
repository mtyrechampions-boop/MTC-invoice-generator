import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts } from 'pdf-lib';

/**
 * Cloudinary PDF storage.
 *
 * Cloudinary is replaced by an in-memory double so these tests can assert on
 * what was uploaded -- the folder, the public id, the exact bytes, the privacy
 * flags -- and can make uploads and deletes fail on demand. A test that needs a
 * live account is not a test that can run in CI, and the failure paths are the
 * half of this feature most worth covering.
 *
 * What a double cannot prove is that the real service accepts these calls. That
 * is stated plainly in the report rather than implied by a green suite.
 */

const cloud = vi.hoisted(() => ({
  assets: new Map<string, { bytes: Buffer; options: Record<string, unknown> }>(),
  state: { failUpload: false, failDestroy: false, shortBytes: false, wrongEtag: false },
  calls: { uploads: [] as Record<string, unknown>[], destroys: [] as string[] },
}));

vi.mock('cloudinary', async () => {
  const { createHash: hash } = await import('node:crypto');
  const v2 = {
    config: () => undefined,
    utils: {
      private_download_url: (publicId: string) => `https://cloudinary.test/${publicId}?sig=x`,
    },
    uploader: {
      upload_stream(
        options: Record<string, unknown>,
        callback: (error: Error | null, result: unknown) => void,
      ) {
        return {
          end(bytes: Buffer) {
            cloud.calls.uploads.push(options);
            if (cloud.state.failUpload) {
              callback(new Error('Cloudinary is unavailable (simulated).'), null);
              return;
            }
            const publicId = String(options.public_id);
            cloud.assets.set(publicId, { bytes: Buffer.from(bytes), options });
            callback(null, {
              public_id: publicId,
              secure_url: `https://res.cloudinary.test/raw/authenticated/${publicId}.pdf`,
              resource_type: 'raw',
              bytes: cloud.state.shortBytes ? bytes.length - 10 : bytes.length,
              etag: cloud.state.wrongEtag ? 'deadbeef' : hash('md5').update(bytes).digest('hex'),
              version: 1,
            });
          },
        };
      },
      destroy(publicId: string) {
        cloud.calls.destroys.push(publicId);
        if (cloud.state.failDestroy) {
          return Promise.resolve({ result: 'error' });
        }
        const existed = cloud.assets.delete(publicId);
        return Promise.resolve({ result: existed ? 'ok' : 'not found' });
      },
    },
  };
  return { v2, default: { v2 } };
});

const { createSession } = await import('@/lib/auth');
const { disconnectFromDatabase } = await import('@/lib/db');
const { Invoice } = await import('@/models/Invoice');
const { AuditLog } = await import('@/models/AuditLog');
const { generateInvoicePdf, closeBrowser } = await import('@/lib/pdf');
const { loadPdf } = await import('@/lib/gridfs');
const { TEMPLATE_DEFAULTS } = await import('@/models/CompanySettings');
const { PAGE } = await import('@/features/invoice/template-geometry');
const { POST: createInvoice } = await import('@/app/api/invoices/route');
const { POST: finaliseRoute } = await import('@/app/api/invoices/[id]/finalise/route');
const { DELETE: deleteInvoiceRoute } = await import('@/app/api/invoices/[id]/route');
const { GET: downloadPdf, POST: regeneratePdf } = await import('@/app/api/invoices/[id]/pdf/route');
const { GET: downloadRoute } = await import('@/app/api/invoices/[id]/download/route');
const {
  CLOUDINARY_FOLDER,
  invoicePublicId,
  assertOwnedPublicId,
  uploadInvoicePdf,
  deleteInvoicePdf,
  isCloudinaryConfigured,
  isLegacyPublicId,
  resetCloudinaryConfigForTests,
  CloudinaryError,
} = await import('@/lib/cloudinary');
const { compressInvoicePdf, validatePdf, MAX_PDF_BYTES } = await import(
  '@/features/invoice/pdf-compress'
);
const { storeInvoicePdf, readInvoicePdf, purgeInvoicePdf } = await import(
  '@/features/invoice/pdf-storage'
);
const {
  resetDatabase, createTestUser, confirmCalculationRule, jsonRequest, getRequest,
  ctx, readJson, draftPayload,
} = await import('./helpers');
const { resetRequestContext } = await import('./stubs/next-headers');

/** A real rendered invoice, generated once: Chromium is slow. */
let realPdf: Buffer;

beforeAll(async () => {
  realPdf = await generateInvoicePdf({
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
    calculationRuleId: 'gross-equals-value',
    showsVat: false,
  });
}, 180_000);

beforeEach(async () => {
  await resetDatabase();
  cloud.assets.clear();
  cloud.calls.uploads.length = 0;
  cloud.calls.destroys.length = 0;
  cloud.state.failUpload = false;
  cloud.state.failDestroy = false;
  cloud.state.shortBytes = false;
  cloud.state.wrongEtag = false;

  process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
  process.env.CLOUDINARY_API_KEY = '123456789';
  process.env.CLOUDINARY_API_SECRET = 'test-secret';
  resetCloudinaryConfigForTests();

  // The signed URL is fetched over HTTPS in production; here it is served from
  // the double, so no test touches the network.
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const match = /^https:\/\/cloudinary\.test\/(.+)\?sig=/.exec(url);
    if (!match) throw new Error(`unexpected fetch to ${url}`);
    const asset = cloud.assets.get(decodeURIComponent(match[1]));
    if (!asset) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(asset.bytes), { status: 200 });
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await closeBrowser();
  await disconnectFromDatabase();
});

async function issueInvoice() {
  await confirmCalculationRule();
  const user = await createTestUser({ role: 'employee' });
  await createSession(String(user._id));

  const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
  const { id } = await readJson<{ id: string }>(created);
  const res = await finaliseRoute(
    jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
    ctx({ id }),
  );
  return { id, user, res };
}

// ---------------------------------------------------------------------------
// The PDF is valid, and compression reports what it actually achieved.
// ---------------------------------------------------------------------------

describe('compression', () => {
  it('validates the generated invoice PDF before anything else happens', async () => {
    const check = await validatePdf(realPdf);
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.pageCount).toBe(1);
  });

  it('reports the true before and after sizes, and never an increase', async () => {
    const result = await compressInvoicePdf(realPdf);

    expect(result.originalSize).toBe(realPdf.length);
    expect(result.compressedSize).toBe(result.pdf.length);
    // The honesty requirement: whatever is returned is never larger than what
    // went in, and the percentage is never a fiction.
    expect(result.compressedSize).toBeLessThanOrEqual(result.originalSize);
    expect(result.savedBytes).toBe(result.originalSize - result.compressedSize);
    expect(result.percentage).toBeGreaterThanOrEqual(0);

    if (result.status === 'compressed') {
      expect(result.compressedSize).toBeLessThan(result.originalSize);
      expect(result.savedBytes).toBeGreaterThan(0);
    } else {
      // Not smaller: the original is handed back unchanged and said so.
      expect(result.pdf.equals(realPdf)).toBe(true);
      expect(result.savedBytes).toBe(0);
      expect(result.percentage).toBe(0);
      expect(result.detail).toBeTruthy();
    }
  }, 60_000);

  it('keeps the page count, the A4 page box, the fonts and the images', async () => {
    const result = await compressInvoicePdf(realPdf);

    const before = await PDFDocument.load(realPdf, { updateMetadata: false });
    const after = await PDFDocument.load(result.pdf, { updateMetadata: false });
    expect(after.getPageCount()).toBe(before.getPageCount());

    for (const page of after.getPages()) {
      expect(Math.abs(page.getSize().width - PAGE.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(page.getSize().height - PAGE.height)).toBeLessThanOrEqual(1);
    }

    // Nothing was rasterised away and no typeface was dropped: the embedded
    // font programmes and the image XObjects both survive.
    const count = (pdf: Buffer, pattern: RegExp) =>
      (pdf.toString('latin1').match(pattern) ?? []).length;
    expect(count(result.pdf, /\/FontFile\d?/g)).toBeGreaterThanOrEqual(
      count(realPdf, /\/FontFile\d?/g),
    );
    expect(count(result.pdf, /\/Subtype\s*\/Image/g)).toBeGreaterThanOrEqual(
      count(realPdf, /\/Subtype\s*\/Image/g),
    );
  }, 60_000);

  it('falls back to the original, and says so, when optimisation cannot shrink it', async () => {
    // A document whose structure is already folded into object streams: there
    // is nothing left for this pass to reclaim, so it must return the original
    // and report no reduction rather than claim a saving it did not make.
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let p = 0; p < 4; p += 1) {
      const page = doc.addPage([PAGE.width, PAGE.height]);
      for (let line = 0; line < 30; line += 1) {
        page.drawText(`Line ${line} of page ${p}, with enough text to take up room`, {
          x: PAGE.marginLeft,
          y: 800 - line * 20,
          size: 11,
          font,
        });
      }
    }
    const alreadyOptimised = Buffer.from(await doc.save({ useObjectStreams: true }));

    const result = await compressInvoicePdf(alreadyOptimised);
    expect(result.status).toBe('no-reduction');
    expect(result.pdf.equals(alreadyOptimised)).toBe(true);
    expect(result.savedBytes).toBe(0);
    expect(result.percentage).toBe(0);
    expect(result.detail).toMatch(/original was kept/);
  });

  it('reports failure, not success, when the input is not a usable PDF', async () => {
    const result = await compressInvoicePdf(Buffer.alloc(4000, 0x41));
    expect(result.status).toBe('failed');
    expect(result.savedBytes).toBe(0);
    expect(result.detail).toMatch(/did not validate/);
  });

  it('refuses a file larger than the size limit', async () => {
    const oversized = Buffer.concat([
      Buffer.from('%PDF-1.7\n'),
      Buffer.alloc(MAX_PDF_BYTES + 1, 0x20),
      Buffer.from('%%EOF\n'),
    ]);
    const check = await validatePdf(oversized);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toMatch(/larger than/);
  });

  it('refuses a truncated file even when it starts with a PDF signature', async () => {
    const truncated = realPdf.subarray(0, Math.floor(realPdf.length / 2));
    const check = await validatePdf(truncated);
    expect(check.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The upload lands in the right folder, privately, and is recorded.
// ---------------------------------------------------------------------------

describe('upload', () => {
  it('writes to the dedicated folder under a predictable, invoice-derived id', async () => {
    expect(CLOUDINARY_FOLDER).toBe('mobiletyrechampions/invoices');
    expect(isCloudinaryConfigured()).toBe(true);

    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();

    const expected = `${CLOUDINARY_FOLDER}/invoice-${invoice!.invoiceNumber}-${id.toLowerCase()}.pdf`;
    expect(invoice!.pdfStorage!.publicId).toBe(expected);
    expect([...cloud.assets.keys()]).toEqual([expected]);
    // Nothing was written outside the folder.
    for (const key of cloud.assets.keys()) {
      expect(key.startsWith(`${CLOUDINARY_FOLDER}/`)).toBe(true);
    }
  }, 180_000);

  it('uploads privately, as raw bytes, signed, and never overwriting', async () => {
    await issueInvoice();
    const options = cloud.calls.uploads.at(0)!;

    // Not publicly readable: a bare delivery URL will not serve an invoice.
    expect(options.type).toBe('authenticated');
    // Byte-exact storage rather than an image Cloudinary may re-encode.
    expect(options.resource_type).toBe('raw');
    expect(options.overwrite).toBe(false);
    expect(options.tags).toContain('mtc-invoice');
  }, 180_000);

  it('records the secure URL, public id and true sizes on the invoice', async () => {
    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();
    const storage = invoice!.pdfStorage!;
    const uploaded = cloud.assets.get(storage.publicId!)!;

    expect(storage.provider).toBe('cloudinary');
    expect(storage.secureUrl).toMatch(/^https:\/\//);
    expect(storage.format).toBe('pdf');
    expect(storage.resourceType).toBe('raw');
    // The recorded size is the size of the bytes that were actually stored.
    expect(storage.compressedSize).toBe(uploaded.bytes.length);
    expect(storage.compressionSavedBytes).toBe(storage.originalSize! - storage.compressedSize!);
    expect(storage.compressedSize!).toBeLessThanOrEqual(storage.originalSize!);
    expect(['compressed', 'no-reduction', 'failed', 'skipped']).toContain(
      storage.compressionStatus,
    );
    expect(invoice!.pdfStorageError).toBeNull();
  }, 180_000);

  it('stores the exact bytes it generated, and verifies them', async () => {
    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();

    const uploaded = cloud.assets.get(invoice!.pdfStorage!.publicId!)!.bytes;
    const inDatabase = await loadPdf(invoice!.pdfFileId!);
    expect(uploaded.equals(inDatabase)).toBe(true);
    expect(invoice!.pdfStorage!.etag).toBe(createHash('md5').update(uploaded).digest('hex'));
  }, 180_000);

  it('rejects an upload whose stored bytes do not match what was sent', async () => {
    cloud.state.shortBytes = true;
    const publicId = invoicePublicId(1021, '0123456789abcdef01234567');
    await expect(uploadInvoicePdf(publicId, realPdf, {})).rejects.toThrow(/bytes/i);

    cloud.state.shortBytes = false;
    cloud.state.wrongEtag = true;
    await expect(uploadInvoicePdf(publicId, realPdf, {})).rejects.toThrow(/different bytes/i);
  });
});

// ---------------------------------------------------------------------------
// The .pdf extension on the stored asset.
//
// Measured on the live account: a raw asset whose public id has no extension is
// served as application/octet-stream with an extensionless filename, which is
// what produced the download Windows could not open. The extension is the fix,
// so it is pinned here.
// ---------------------------------------------------------------------------

describe('the stored asset is labelled as a PDF', () => {
  it('ends the public id with .pdf, for every revision', () => {
    expect(invoicePublicId(1022, '0123456789abcdef01234567')).toMatch(/\.pdf$/);
    expect(invoicePublicId(1022, '0123456789abcdef01234567', 4)).toMatch(/-r4\.pdf$/);
    // And the invoice number is still legible in it, which is the point of a
    // predictable id: someone looking at the storage account can tell what a
    // file is without opening it.
    expect(invoicePublicId(1022, '0123456789abcdef01234567')).toContain('invoice-1022-');
  });

  it('stores an id ending .pdf when an invoice is issued', async () => {
    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.pdfStorage!.publicId).toMatch(/\.pdf$/);
    expect(invoice!.pdfStorage!.format).toBe('pdf');
    expect(isLegacyPublicId(invoice!.pdfStorage!.publicId!)).toBe(false);
  }, 180_000);

  it('still accepts, reads and deletes an asset stored before the fix', async () => {
    // An invoice issued by the previous version: no extension on its id.
    const legacyId = `${CLOUDINARY_FOLDER}/invoice-1001-0123456789abcdef01234567`;
    expect(() => assertOwnedPublicId(legacyId)).not.toThrow();
    expect(isLegacyPublicId(legacyId)).toBe(true);

    await uploadInvoicePdf(legacyId, realPdf, {});
    expect(cloud.assets.has(legacyId)).toBe(true);

    const read = await readInvoicePdf({ publicId: legacyId });
    expect(read.from).toBe('cloudinary');
    expect(read.pdf.equals(realPdf)).toBe(true);

    expect(await deleteInvoicePdf(legacyId)).toBe(true);
    expect(cloud.assets.has(legacyId)).toBe(false);
  }, 60_000);

  it('serves a legacy invoice through the download route with a correct filename', async () => {
    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();

    // Rewrite the stored asset to the old extensionless shape, exactly as an
    // invoice issued before this change looks.
    const legacyId = invoice!.pdfStorage!.publicId!.replace(/\.pdf$/, '');
    const asset = cloud.assets.get(invoice!.pdfStorage!.publicId!)!;
    cloud.assets.delete(invoice!.pdfStorage!.publicId!);
    cloud.assets.set(legacyId, asset);
    await Invoice.updateOne({ _id: id }, { $set: { 'pdfStorage.publicId': legacyId } });

    const res = await downloadRoute(getRequest(`/api/invoices/${id}/download`), ctx({ id }));
    expect(res.status).toBe(200);
    // The application names the file, so the old asset still downloads properly.
    expect(res.headers.get('content-disposition')).toContain(
      `MTC-Invoice-${invoice!.invoiceNumberFormatted}.pdf`,
    );
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
  }, 180_000);
});

// ---------------------------------------------------------------------------
// The response headers, which are what make a download a PDF.
// ---------------------------------------------------------------------------

describe('download headers', () => {
  it('labels the download as a PDF named after the invoice', async () => {
    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();

    const res = await downloadRoute(getRequest(`/api/invoices/${id}/download`), ctx({ id }));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="MTC-Invoice-${invoice!.invoiceNumberFormatted}.pdf"`,
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toContain('no-store');

    const bytes = Buffer.from(await res.arrayBuffer());
    // Not JSON, not HTML, not empty, not metadata.
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(1000);
    expect(Number(res.headers.get('content-length'))).toBe(bytes.length);
    const asText = bytes.toString('latin1');
    expect(asText.startsWith('{')).toBe(false);
    expect(asText.toLowerCase().startsWith('<!doctype')).toBe(false);
  }, 180_000);

  it('previews inline and downloads as an attachment, from the same stored bytes', async () => {
    const { id } = await issueInvoice();

    const preview = await downloadPdf(getRequest(`/api/invoices/${id}/pdf?inline=1`), ctx({ id }));
    const download = await downloadRoute(getRequest(`/api/invoices/${id}/download`), ctx({ id }));

    expect(preview.headers.get('content-disposition')).toContain('inline');
    expect(download.headers.get('content-disposition')).toContain('attachment');
    // Both say PDF, and both are the same document.
    expect(preview.headers.get('content-type')).toBe('application/pdf');
    expect(download.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await preview.arrayBuffer()).equals(Buffer.from(await download.arrayBuffer())))
      .toBe(true);
  }, 180_000);

  it('refuses to serve a stored file that is not a PDF', async () => {
    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();

    // Storage hands back something corrupt. Labelling it application/pdf would
    // produce exactly the "file will not open" report this guard prevents.
    cloud.assets.set(invoice!.pdfStorage!.publicId!, {
      bytes: Buffer.from('<!doctype html><html>an error page</html>'),
      options: {},
    });
    await Invoice.updateOne({ _id: id }, { $set: { pdfFileId: null } });

    const res = await downloadRoute(getRequest(`/api/invoices/${id}/download`), ctx({ id }));
    expect(res.status).toBe(502);
    expect(res.headers.get('content-type')).not.toBe('application/pdf');
  }, 180_000);

  it('refuses an anonymous request to the download route', async () => {
    const { id } = await issueInvoice();
    resetRequestContext();

    const res = await downloadRoute(getRequest(`/api/invoices/${id}/download`), ctx({ id }));
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain('%PDF-');
  }, 180_000);
});

// ---------------------------------------------------------------------------
// Download, and the invoice itself, unchanged.
// ---------------------------------------------------------------------------

describe('download', () => {
  it('serves the stored PDF from Cloudinary without regenerating it', async () => {
    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();
    const stored = cloud.assets.get(invoice!.pdfStorage!.publicId!)!.bytes;

    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');

    const bytes = Buffer.from(await res.arrayBuffer());
    // Byte-identical to what was stored: not a re-render, not a transformation.
    expect(bytes.equals(stored)).toBe(true);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');

    const audit = await AuditLog.findOne({ action: 'invoice.pdf-download' }).lean();
    expect((audit!.metadata as { servedFrom: string }).servedFrom).toBe('cloudinary');

    // The PDF was generated and uploaded exactly once, at finalisation.
    expect(cloud.calls.uploads).toHaveLength(1);
  }, 180_000);

  it('never hands a storage URL to the browser', async () => {
    const { id } = await issueInvoice();
    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));

    for (const [, value] of res.headers.entries()) {
      expect(value).not.toContain('cloudinary');
    }
    expect(res.headers.get('location')).toBeNull();
    expect(res.status).toBe(200); // Streamed, not redirected.
  }, 180_000);

  it('falls back to the database copy when Cloudinary cannot serve it', async () => {
    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();
    const expected = await loadPdf(invoice!.pdfFileId!);

    // The asset disappears from Cloudinary; the invoice still downloads.
    cloud.assets.clear();

    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(expected)).toBe(true);

    const audit = await AuditLog.findOne({ action: 'invoice.pdf-download' }).lean();
    expect((audit!.metadata as { servedFrom: string }).servedFrom).toBe('gridfs');
  }, 180_000);

  it('serves an invoice issued before Cloudinary existed, which has no public id', async () => {
    const { id } = await issueInvoice();
    await Invoice.updateOne({ _id: id }, { $set: { pdfStorage: null } });

    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
  }, 180_000);

  it('leaves the invoice figures and the Gross = VALUE rule untouched', async () => {
    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();

    // Storage must not have touched a single figure.
    for (const item of invoice!.items) {
      expect(item.grossPence).toBe(item.valuePence);
    }
    const sum = invoice!.items.reduce((total, item) => total + item.grossPence, 0);
    expect(invoice!.totalAmountPence).toBe(sum);
    expect(invoice!.balanceDuePence).toBe(invoice!.totalAmountPence - invoice!.amountPaidPence);

    // The settings carry a 20% rate and the rule ignores it. Storage must not
    // have become an excuse to start applying it.
    expect(invoice!.calculationRuleId).toBe('gross-equals-value');
    expect(invoice!.calculationVatRateBasisPoints).toBe(2000);
    const vatIfApplied = Math.round(invoice!.totalAmountPence * 1.2);
    expect(invoice!.totalAmountPence).not.toBe(vatIfApplied);

    // And the stored document is a plain, unencrypted PDF.
    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    const text = Buffer.from(await res.arrayBuffer()).toString('latin1');
    expect(text).not.toMatch(/\/Encrypt/);
    expect(text.startsWith('%PDF-')).toBe(true);
  }, 180_000);
});

// ---------------------------------------------------------------------------
// The failure paths.
// ---------------------------------------------------------------------------

describe('when storage fails', () => {
  it('still issues the invoice, with no URL and the failure recorded', async () => {
    cloud.state.failUpload = true;

    const { id, res } = await issueInvoice();
    expect(res.status).toBe(200);

    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.status).toBe('finalised');
    expect(invoice!.invoiceNumber).toBeGreaterThan(0);
    // The important part: no URL and no public id for a file that does not
    // exist. The record itself is still written, because the compression
    // figures are true whether or not the upload succeeded.
    expect(invoice!.pdfStorage!.provider).toBe('database');
    expect(invoice!.pdfStorage!.secureUrl).toBeNull();
    expect(invoice!.pdfStorage!.publicId).toBeNull();
    expect(invoice!.pdfStorage!.compressedSize).toBeGreaterThan(0);
    expect(invoice!.pdfStorageError).toMatch(/simulated/i);
    expect(cloud.assets.size).toBe(0);

    // And the PDF is still there, so the invoice still downloads.
    const download = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(download.status).toBe(200);
  }, 180_000);

  it('records that Cloudinary was not configured, rather than inventing a URL', async () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
    resetCloudinaryConfigForTests();

    const { id } = await issueInvoice();
    const invoice = await Invoice.findById(id).lean();
    expect(invoice!.pdfStorage!.provider).toBe('database');
    expect(invoice!.pdfStorage!.secureUrl).toBeNull();
    expect(invoice!.pdfStorage!.publicId).toBeNull();
    // The sizes are still recorded, so the invoice page can show them.
    expect(invoice!.pdfStorage!.originalSize).toBeGreaterThan(0);
    expect(invoice!.pdfStorageError).toMatch(/not configured/i);
    expect(cloud.calls.uploads).toHaveLength(0);
  }, 180_000);

  it('deletes the uploaded asset when the invoice cannot be saved afterwards', async () => {
    const { id } = await issueInvoice();
    const admin = await createTestUser({ role: 'superadmin', email: 'a@example.com' });
    await createSession(String(admin._id));

    const before = new Set(cloud.assets.keys());
    const save = vi
      .spyOn(Invoice, 'findOneAndUpdate')
      .mockRejectedValueOnce(new Error('simulated database failure'));

    const res = await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    save.mockRestore();
    expect(res.status).toBeGreaterThanOrEqual(500);

    // The orphan was taken back out, and only it.
    expect(new Set(cloud.assets.keys())).toEqual(before);
    expect(cloud.calls.destroys).toHaveLength(1);
    expect(cloud.calls.destroys[0]).toMatch(/-r2\.pdf$/);

    // The invoice still points at the PDF it had before.
    const invoice = await Invoice.findById(id).lean();
    expect(cloud.assets.has(invoice!.pdfStorage!.publicId!)).toBe(true);
    const download = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(download.status).toBe(200);
  }, 240_000);

  it('logs a cleanup it could not complete instead of swallowing it', async () => {
    const { id } = await issueInvoice();
    const admin = await createTestUser({ role: 'superadmin', email: 'a2@example.com' });
    await createSession(String(admin._id));

    cloud.state.failDestroy = true;
    const save = vi
      .spyOn(Invoice, 'findOneAndUpdate')
      .mockRejectedValueOnce(new Error('simulated database failure'));
    await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    save.mockRestore();

    const logged = await AuditLog.findOne({ action: 'invoice.pdf-cleanup-failed' }).lean();
    expect(logged).toBeTruthy();
    const problem = String((logged!.metadata as { problem: string }).problem);
    expect(problem).toMatch(/orphaned/i);
    // The credential must not be anywhere near the log line.
    expect(problem).not.toContain('test-secret');
  }, 240_000);
});

// ---------------------------------------------------------------------------
// Deletion.
// ---------------------------------------------------------------------------

describe('deletion', () => {
  it('removes a draft without touching any stored invoice PDF', async () => {
    const { id: issuedId } = await issueInvoice();
    const assetsBefore = new Set(cloud.assets.keys());

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftId } = await readJson<{ id: string }>(created);

    const res = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${draftId}`, {}, 'DELETE'),
      ctx({ id: draftId }),
    );
    expect(res.status).toBe(200);
    expect(await Invoice.findById(draftId)).toBeNull();

    // The issued invoice's PDF is untouched: deletion is never collateral.
    expect(new Set(cloud.assets.keys())).toEqual(assetsBefore);
    expect(await Invoice.findById(issuedId)).not.toBeNull();
  }, 180_000);

  it('deletes the stored PDF, and only it, when a draft somehow has one', async () => {
    const { id } = await issueInvoice();
    const issuedInvoice = await Invoice.findById(id).lean();

    // A second asset that must survive.
    const survivor = invoicePublicId(9999, '0123456789abcdef01234567');
    await uploadInvoicePdf(survivor, realPdf, {});

    // Force the issued invoice back to draft to exercise the purge path.
    await Invoice.updateOne({ _id: id }, { $set: { status: 'draft' } });

    const res = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${id}`, {}, 'DELETE'),
      ctx({ id }),
    );
    expect(res.status).toBe(200);

    expect(cloud.assets.has(issuedInvoice!.pdfStorage!.publicId!)).toBe(false);
    expect(cloud.assets.has(survivor)).toBe(true);
    expect(await Invoice.findById(id)).toBeNull();
  }, 180_000);

  it('keeps the record when storage will not release the file', async () => {
    const { id } = await issueInvoice();
    await Invoice.updateOne({ _id: id }, { $set: { status: 'draft' } });
    cloud.state.failDestroy = true;

    const res = await deleteInvoiceRoute(
      jsonRequest(`/api/invoices/${id}`, {}, 'DELETE'),
      ctx({ id }),
    );
    expect(res.status).toBe(503);
    // Not deleted: the record is the only pointer to the file.
    expect(await Invoice.findById(id)).not.toBeNull();
    expect(await AuditLog.findOne({ action: 'invoice.pdf-cleanup-failed' }).lean()).toBeTruthy();
  }, 180_000);

  it('reports a purge problem for each store rather than throwing', async () => {
    cloud.state.failDestroy = true;
    const publicId = invoicePublicId(1021, '0123456789abcdef01234567');
    const problems = await purgeInvoicePdf({ publicId });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(publicId);
  });
});

// ---------------------------------------------------------------------------
// Access control and the public-id boundary.
// ---------------------------------------------------------------------------

describe('access control', () => {
  it('refuses an anonymous download and leaks no PDF bytes', async () => {
    const { id } = await issueInvoice();
    resetRequestContext(); // Sign out.

    const res = await downloadPdf(getRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(401);
    const body = await res.text();
    expect(body).not.toContain('%PDF-');
    expect(body).not.toContain('cloudinary');
  }, 180_000);

  it('refuses regeneration by an employee', async () => {
    const { id } = await issueInvoice(); // Signed in as an employee.
    const res = await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(403);
    expect(cloud.calls.uploads).toHaveLength(1); // Nothing new was uploaded.
  }, 180_000);

  it('never acts on a public id it did not create', async () => {
    const legitimate = invoicePublicId(1021, '0123456789abcdef01234567');
    expect(() => assertOwnedPublicId(legitimate)).not.toThrow();
    expect(() =>
      assertOwnedPublicId(invoicePublicId(1021, '0123456789abcdef01234567', 3)),
    ).not.toThrow();

    for (const hostile of [
      'other-folder/invoice-1021-0123456789abcdef01234567',
      `${CLOUDINARY_FOLDER}/../../secrets`,
      `${CLOUDINARY_FOLDER}/invoice-1021-0123456789abcdef01234567/../../other`,
      `${CLOUDINARY_FOLDER}/invoice-abc-0123456789abcdef01234567`,
      `${CLOUDINARY_FOLDER}/customer-logo`,
      '',
      'mobiletyrechampions/invoices',
    ]) {
      expect(() => assertOwnedPublicId(hostile), hostile).toThrow(CloudinaryError);
    }

    // So a hostile id cannot reach the delete call at all.
    await expect(deleteInvoicePdf('some/other/asset')).rejects.toThrow(CloudinaryError);
    expect(cloud.calls.destroys).toHaveLength(0);
  });

  it('refuses to build a public id from anything but a real invoice identity', () => {
    expect(() => invoicePublicId(0, '0123456789abcdef01234567')).toThrow(CloudinaryError);
    expect(() => invoicePublicId(1.5, '0123456789abcdef01234567')).toThrow(CloudinaryError);
    expect(() => invoicePublicId(1021, '../../etc/passwd')).toThrow(CloudinaryError);
    expect(() => invoicePublicId(1021, 'not-an-object-id')).toThrow(CloudinaryError);
  });
});

// ---------------------------------------------------------------------------
// Regeneration keeps what was already sent to a customer.
// ---------------------------------------------------------------------------

describe('regeneration', () => {
  it('uploads a new asset and leaves the superseded one in place', async () => {
    const { id } = await issueInvoice();
    const first = await Invoice.findById(id).lean();
    const firstPublicId = first!.pdfStorage!.publicId!;

    const admin = await createTestUser({ role: 'superadmin', email: 'a3@example.com' });
    await createSession(String(admin._id));

    const res = await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(res.status).toBe(200);
    const body = await readJson<{ revision: number }>(res);
    expect(body.revision).toBe(2);

    const revised = `${firstPublicId.replace(/\.pdf$/, '')}-r2.pdf`;
    const second = await Invoice.findById(id).lean();
    expect(second!.pdfStorage!.publicId).toBe(revised);
    // Nothing was overwritten: the document the customer may already hold is
    // still retrievable.
    expect(cloud.assets.has(firstPublicId)).toBe(true);
    expect(cloud.assets.has(revised)).toBe(true);
    expect(cloud.calls.destroys).toHaveLength(0);
  }, 240_000);
});

// ---------------------------------------------------------------------------
// The storage layer itself, directly.
// ---------------------------------------------------------------------------

describe('storeInvoicePdf', () => {
  const context = {
    invoiceId: '0123456789abcdef01234567',
    invoiceNumber: 1021,
    generatedBy: '0123456789abcdef01234567',
    calculationRuleId: 'gross-equals-value',
    calculationVersion: 1,
    revision: 1,
  };

  it('refuses to store something that is not a valid invoice PDF', async () => {
    await expect(storeInvoicePdf(Buffer.alloc(4000, 0x41), context)).rejects.toThrow(
      /invalid invoice PDF/i,
    );
    expect(cloud.assets.size).toBe(0);
  });

  it('reads back exactly what it stored', async () => {
    const stored = await storeInvoicePdf(realPdf, context);

    expect(stored.cloudinary).not.toBeNull();
    expect(stored.cloudinaryError).toBeNull();

    const read = await readInvoicePdf({
      publicId: stored.cloudinary!.publicId,
      gridFsFileId: stored.gridFsFileId,
    });
    expect(read.from).toBe('cloudinary');
    expect(read.pdf.length).toBe(stored.storedSize);

    const check = await validatePdf(read.pdf);
    expect(check.ok).toBe(true);
  }, 60_000);

  it('throws rather than guessing when an invoice has no PDF at all', async () => {
    await expect(readInvoicePdf({})).rejects.toThrow(/no stored PDF/i);
  });
});
