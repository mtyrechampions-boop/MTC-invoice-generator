import 'server-only';
import { storePdf, loadPdf, deletePdf } from '@/lib/gridfs';
import {
  isCloudinaryConfigured,
  invoicePublicId,
  uploadInvoicePdf,
  downloadInvoicePdf,
  deleteInvoicePdf,
  CloudinaryError,
  type CloudinaryUpload,
} from '@/lib/cloudinary';
import { compressInvoicePdf, validatePdf, type CompressionStatus } from './pdf-compress';
import { pdfFilename } from '@/lib/utils';

/**
 * Where an issued invoice's PDF is kept.
 *
 * Cloudinary is the primary store. GridFS is written as well, and is not a
 * legacy path being wound down: it is the copy that lives in the same database
 * as the invoice, under the same credential, with the same backup and the same
 * retention. An invoice is a financial record a business must be able to produce
 * for years, and making that depend on a single third-party account -- one
 * expired card, one deleted asset -- is a risk worth two copies of a 260 KB
 * file. Invoices issued before this change exist only in GridFS, and reading
 * falls back to it automatically, so nothing had to be migrated.
 *
 * The order of operations is the part that matters:
 *
 *   generate -> compress -> validate -> upload -> verify -> persist
 *
 * Nothing is recorded against the invoice until the upload has been confirmed,
 * and if persisting afterwards fails, the uploaded asset is deleted again. An
 * invoice never carries a URL that does not resolve, and a failed issue never
 * leaves a file behind with nothing pointing at it.
 */

export interface StoredPdf {
  gridFsFileId: import('mongoose').Types.ObjectId;
  cloudinary: {
    provider: 'cloudinary' | 'database';
    secureUrl: string | null;
    publicId: string | null;
    resourceType: string;
    format: 'pdf';
    originalSize: number;
    compressedSize: number;
    compressionSavedBytes: number;
    compressionPercentage: number;
    compressionStatus: CompressionStatus;
    etag: string | null;
    uploadedAt: Date;
  } | null;
  /** Set when Cloudinary was unavailable or refused; GridFS still succeeded. */
  cloudinaryError: string | null;
  compressionStatus: CompressionStatus;
  compressionDetail: string | null;
  originalSize: number;
  storedSize: number;
}

export interface StoreContext {
  invoiceId: string;
  invoiceNumber: number;
  generatedBy: string;
  calculationRuleId: string;
  calculationVersion: number;
  revision: number;
}

/**
 * Compress, validate, upload and record one invoice PDF.
 *
 * Throws only when the PDF itself cannot be stored at all. A Cloudinary outage
 * is reported on the result rather than thrown: refusing to issue an invoice
 * because an image CDN is down would be the wrong trade for a business that has
 * a customer waiting at the roadside, and the document is still safely in the
 * database. The invoice records that Cloudinary did not take it, so it can be
 * pushed up later.
 */
export async function storeInvoicePdf(pdf: Buffer, context: StoreContext): Promise<StoredPdf> {
  const compression = await compressInvoicePdf(pdf);
  const toStore = compression.pdf;

  // Whatever we are about to keep has to be a readable invoice, whether it came
  // from the optimiser or straight from Chromium.
  const check = await validatePdf(toStore);
  if (!check.ok) {
    throw new Error(`Refusing to store an invalid invoice PDF: ${check.reason}`);
  }

  // GridFS first: it is in the same database and the same transaction scope as
  // the invoice, so it is the copy least likely to be left inconsistent.
  const gridFsFileId = await storePdf(pdfFilename(context.invoiceNumber), toStore, {
    invoiceNumber: context.invoiceNumber,
    invoiceId: context.invoiceId,
    generatedBy: context.generatedBy,
    generatedAt: new Date().toISOString(),
    calculationRuleId: context.calculationRuleId,
    calculationVersion: context.calculationVersion,
    revision: context.revision,
  });

  /**
   * The record written when the file is in the database only. It carries the
   * same sizes and the same compression result as a Cloudinary record, so the
   * invoice page shows the figures either way -- what differs is that there is
   * no URL and no public id, because there is no remote asset.
   */
  const databaseOnly = () => ({
    provider: 'database' as const,
    secureUrl: null,
    publicId: null,
    resourceType: 'gridfs',
    format: 'pdf' as const,
    originalSize: compression.originalSize,
    compressedSize: toStore.length,
    compressionSavedBytes: compression.savedBytes,
    compressionPercentage: compression.percentage,
    compressionStatus: compression.status,
    etag: null,
    uploadedAt: new Date(),
  });

  if (!isCloudinaryConfigured()) {
    return {
      gridFsFileId,
      cloudinary: databaseOnly(),
      cloudinaryError: 'Cloudinary is not configured, so the PDF was stored in the database only.',
      compressionStatus: compression.status,
      compressionDetail: compression.detail,
      originalSize: compression.originalSize,
      storedSize: toStore.length,
    };
  }

  let upload: CloudinaryUpload;
  const publicId = invoicePublicId(context.invoiceNumber, context.invoiceId, context.revision);
  try {
    upload = await uploadInvoicePdf(publicId, toStore, {
      invoice_number: context.invoiceNumber,
      invoice_id: context.invoiceId,
      revision: context.revision,
      calculation_rule: context.calculationRuleId,
    });
  } catch (err) {
    // GridFS already holds the document, so the invoice is still issuable, and
    // the compression figures are still true -- only the upload failed.
    return {
      gridFsFileId,
      cloudinary: databaseOnly(),
      cloudinaryError: err instanceof Error ? err.message : String(err),
      compressionStatus: compression.status,
      compressionDetail: compression.detail,
      originalSize: compression.originalSize,
      storedSize: toStore.length,
    };
  }

  return {
    gridFsFileId,
    cloudinary: {
      provider: 'cloudinary',
      secureUrl: upload.secureUrl,
      publicId: upload.publicId,
      resourceType: upload.resourceType,
      format: 'pdf',
      originalSize: compression.originalSize,
      compressedSize: toStore.length,
      compressionSavedBytes: compression.savedBytes,
      compressionPercentage: compression.percentage,
      compressionStatus: compression.status,
      etag: upload.etag,
      uploadedAt: new Date(),
    },
    cloudinaryError: null,
    compressionStatus: compression.status,
    compressionDetail: compression.detail,
    originalSize: compression.originalSize,
    storedSize: toStore.length,
  };
}

/**
 * Undo a store that could not be recorded.
 *
 * Called when saving the invoice fails after the upload succeeded. Both copies
 * go, because neither is referenced by anything any more. Failures are reported
 * to the caller to be logged rather than thrown: this runs on an error path, and
 * masking the original error with a cleanup error helps nobody.
 */
export async function rollbackStoredPdf(stored: StoredPdf): Promise<string[]> {
  const problems: string[] = [];

  if (stored.cloudinary?.publicId) {
    try {
      await deleteInvoicePdf(stored.cloudinary.publicId);
    } catch (err) {
      problems.push(
        `the Cloudinary asset ${stored.cloudinary.publicId} could not be removed and may be orphaned: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  try {
    await deletePdf(stored.gridFsFileId);
  } catch (err) {
    problems.push(
      `the stored PDF ${String(stored.gridFsFileId)} could not be removed from the database: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  return problems;
}

/**
 * Read an issued PDF back for download.
 *
 * Cloudinary first, since it is the primary store, then the database copy. The
 * fallback is what makes an invoice issued before this change -- or one issued
 * while Cloudinary was unreachable -- download exactly like any other. Nothing
 * is ever re-rendered here: a PDF that has been sent to a customer is a fixed
 * document, and regenerating it would risk handing them a second, different
 * copy of the same invoice number.
 */
export async function readInvoicePdf(source: {
  publicId?: string | null;
  gridFsFileId?: unknown;
}): Promise<{ pdf: Buffer; from: 'cloudinary' | 'gridfs' }> {
  if (source.publicId) {
    try {
      const fromCloud = await downloadInvoicePdf(source.publicId);
      if (fromCloud) return { pdf: fromCloud, from: 'cloudinary' };
    } catch (err) {
      if (!(err instanceof CloudinaryError)) throw err;
      // Fall through to the database copy, which is the point of keeping it.
    }
  }

  if (source.gridFsFileId) {
    return { pdf: await loadPdf(source.gridFsFileId as never), from: 'gridfs' };
  }

  throw new Error('This invoice has no stored PDF.');
}

/**
 * Remove an invoice's stored PDF from both stores.
 *
 * Used when a draft that somehow carries a PDF is deleted. Returns the problems
 * rather than throwing, so a deletion is not blocked by a storage hiccup -- but
 * the caller records them, because an asset nobody can see is still an asset
 * holding customer data.
 */
export async function purgeInvoicePdf(source: {
  publicId?: string | null;
  gridFsFileId?: unknown;
  excludeInvoiceId?: string;
}): Promise<string[]> {
  const problems: string[] = [];

  if (source.publicId) {
    try {
      await deleteInvoicePdf(source.publicId);
    } catch (err) {
      problems.push(
        `Cloudinary asset ${source.publicId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (source.gridFsFileId) {
    try {
      await deletePdf(source.gridFsFileId as never, {
        excludeInvoiceId: source.excludeInvoiceId,
      });
    } catch (err) {
      problems.push(
        `stored file ${String(source.gridFsFileId)}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return problems;
}
