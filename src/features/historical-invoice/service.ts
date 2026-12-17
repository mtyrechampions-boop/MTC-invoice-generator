import 'server-only';
import { createHash } from 'node:crypto';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import {
  HistoricalInvoice,
  type HistoricalExtractionStatus,
  type HistoricalInvoiceDoc,
  type HistoricalReviewStatus,
} from '@/models/HistoricalInvoice';
import {
  deleteHistoricalPdf,
  GridFsDeletionError,
  storeHistoricalPdf,
} from '@/lib/gridfs';
import { recordAudit } from '@/lib/audit';
import { roleHas } from '@/lib/permissions';
import type { SessionUser } from '@/lib/auth';
import { validateHistoricalPdfUpload } from './pdf-validate';
import { extractTextFromPdfBuffer } from './pdf-extract';
import { parseHistoricalInvoiceText } from './parser';
import { serializeHistoricalInvoices } from './queries';
import type { BatchImportSummary, HistoricalInvoiceDto } from './types';

export class HistoricalInvoiceServiceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 | 500 | 503 = 400,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HistoricalInvoiceServiceError';
  }
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseNumericInvoiceNumber(invoiceNumber: string | null): number | null {
  if (!invoiceNumber) return null;
  const m = /(?:^|#|-)(\d+)$/.exec(invoiceNumber.trim());
  if (!m) return null;
  const parsed = Number(m[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Read-only check against BOTH existing HistoricalInvoice records and live
 * generated `Invoice` documents. Never mutates live invoices or counters.
 */
export async function detectInvoiceNumberCollision(input: {
  invoiceNumber: string | null;
  invoiceNumberNumeric: number | null;
  excludeHistoricalId?: string;
}): Promise<{
  hasDuplicateInvoiceNumber: boolean;
  matchingHistoricalId: string | null;
  matchingGeneratedInvoiceId: string | null;
  reason: string | null;
}> {
  const numStr = input.invoiceNumber?.trim() || null;
  const numInt = input.invoiceNumberNumeric ?? parseNumericInvoiceNumber(numStr);

  if (!numStr && !numInt) {
    return {
      hasDuplicateInvoiceNumber: false,
      matchingHistoricalId: null,
      matchingGeneratedInvoiceId: null,
      reason: null,
    };
  }

  // 1. Check existing HistoricalInvoice archive (and pending batch)
  const histOr: Record<string, unknown>[] = [];
  if (numStr) {
    const bare = numStr.replace(/^#/, '').toLowerCase();
    histOr.push({ searchInvoiceNumber: bare });
    histOr.push({ invoiceNumber: new RegExp(`^#?${escapeRegex(bare)}$`, 'i') });
  }
  if (numInt) {
    histOr.push({ invoiceNumberNumeric: numInt });
  }

  const histFilter: Record<string, unknown> = { $or: histOr };
  if (input.excludeHistoricalId) {
    histFilter._id = { $ne: input.excludeHistoricalId };
  }

  const existingHistorical = await HistoricalInvoice.findOne(histFilter, {
    _id: 1,
    invoiceNumber: 1,
    reviewStatus: 1,
  }).lean();

  // 2. Read-only check against live generated Invoice collection
  const liveOr: Record<string, unknown>[] = [];
  if (numStr) {
    const bare = numStr.replace(/^#/, '');
    liveOr.push({ invoiceNumberFormatted: bare });
    liveOr.push({ invoiceNumberFormatted: numStr });
  }
  if (numInt) {
    liveOr.push({ invoiceNumber: numInt });
  }

  const existingLive = liveOr.length
    ? await Invoice.findOne({ $or: liveOr }, { _id: 1, invoiceNumber: 1, invoiceNumberFormatted: 1 }).lean()
    : null;

  if (existingHistorical && existingLive) {
    return {
      hasDuplicateInvoiceNumber: true,
      matchingHistoricalId: String(existingHistorical._id),
      matchingGeneratedInvoiceId: String(existingLive._id),
      reason: `Invoice number matches both an archived record (${existingHistorical.invoiceNumber ?? ''}) and live generated invoice #${existingLive.invoiceNumber ?? ''}.`,
    };
  }
  if (existingHistorical) {
    return {
      hasDuplicateInvoiceNumber: true,
      matchingHistoricalId: String(existingHistorical._id),
      matchingGeneratedInvoiceId: null,
      reason: `Duplicate historical invoice number (${existingHistorical.invoiceNumber ?? numStr}).`,
    };
  }
  if (existingLive) {
    return {
      hasDuplicateInvoiceNumber: true,
      matchingHistoricalId: null,
      matchingGeneratedInvoiceId: String(existingLive._id),
      reason: `Invoice number already exists in generated invoices (${existingLive.invoiceNumberFormatted ?? `#${existingLive.invoiceNumber}`}). Manual review required — live record will never be overwritten.`,
    };
  }

  return {
    hasDuplicateInvoiceNumber: false,
    matchingHistoricalId: null,
    matchingGeneratedInvoiceId: null,
    reason: null,
  };
}

function evaluateReviewState(params: {
  invoiceNumber: string | null;
  invoiceDate: Date | null;
  customerName: string;
  vehicleRegistration: string;
  totalAmountPence: number | null;
  amountPaidPence: number | null;
  balanceDuePence: number | null;
  extractionStatus: HistoricalExtractionStatus;
  hasDuplicateInvoiceNumber: boolean;
  hasDuplicateFileHash: boolean;
}): {
  missingFields: string[];
  suspiciousReasons: string[];
  reviewStatus: Exclude<HistoricalReviewStatus, 'imported'>;
} {
  const missingFields: string[] = [];
  if (!params.invoiceNumber) missingFields.push('invoiceNumber');
  if (!params.invoiceDate) missingFields.push('invoiceDate');
  if (!params.customerName.trim()) missingFields.push('customerName');
  if (!params.vehicleRegistration.trim()) missingFields.push('vehicleRegistration');
  if (params.totalAmountPence === null) missingFields.push('totalAmount');

  const suspiciousReasons: string[] = [];
  if (params.extractionStatus === 'manual-review-required') {
    suspiciousReasons.push('No readable text layer detected; verify manually.');
  } else if (params.extractionStatus === 'failed') {
    suspiciousReasons.push('Automatic PDF text extraction failed; fill metadata manually.');
  }
  if (params.totalAmountPence !== null && params.totalAmountPence < 0) {
    suspiciousReasons.push('Total amount cannot be negative.');
  }
  if (
    params.totalAmountPence !== null &&
    params.amountPaidPence !== null &&
    params.amountPaidPence > params.totalAmountPence
  ) {
    suspiciousReasons.push('Amount paid exceeds total amount.');
  }
  if (
    params.totalAmountPence !== null &&
    params.amountPaidPence !== null &&
    params.balanceDuePence !== null &&
    Math.abs(params.totalAmountPence - params.amountPaidPence - params.balanceDuePence) > 2
  ) {
    suspiciousReasons.push('Balance due does not match Total minus Amount Paid.');
  }

  let reviewStatus: Exclude<HistoricalReviewStatus, 'imported'> = 'ready';
  if (params.hasDuplicateFileHash || params.hasDuplicateInvoiceNumber) {
    reviewStatus = 'duplicate';
  } else if (missingFields.length > 0 || suspiciousReasons.length > 0) {
    reviewStatus = 'review-required';
  }

  return { missingFields, suspiciousReasons, reviewStatus };
}

export async function uploadAndStageHistoricalPdf(input: {
  buffer: Buffer;
  originalFilename: string;
  mimeType?: string;
  user: SessionUser;
}): Promise<HistoricalInvoiceDto> {
  await connectToDatabase();

  const validation = await validateHistoricalPdfUpload({
    buffer: input.buffer,
    filename: input.originalFilename,
    mimeType: input.mimeType,
  });
  if (!validation.ok) {
    throw new HistoricalInvoiceServiceError(validation.reason, 422);
  }

  const fileHash = createHash('sha256').update(input.buffer).digest('hex');

  const existingByHash = await HistoricalInvoice.findOne(
    { fileHash },
    { _id: 1, originalFilename: 1, invoiceNumber: 1, reviewStatus: 1 },
  ).lean();

  if (existingByHash) {
    const label = existingByHash.invoiceNumber
      ? ` (${existingByHash.invoiceNumber})`
      : '';
    throw new HistoricalInvoiceServiceError(
      `Duplicate document detected: identical PDF "${existingByHash.originalFilename}"${label} has already been uploaded.`,
      409,
      {
        duplicateFileHash: true,
        existingId: String(existingByHash._id),
        existingReviewStatus: existingByHash.reviewStatus,
      },
    );
  }

  const extracted = await extractTextFromPdfBuffer(input.buffer);
  const parsed = parseHistoricalInvoiceText(
    extracted.text,
    extracted.status,
    extracted.pagesSegments[0],
  );

  const collision = await detectInvoiceNumberCollision({
    invoiceNumber: parsed.invoiceNumber,
    invoiceNumberNumeric: parsed.invoiceNumberNumeric,
  });

  const evaluation = evaluateReviewState({
    invoiceNumber: parsed.invoiceNumber,
    invoiceDate: parsed.invoiceDate,
    customerName: parsed.customerName,
    vehicleRegistration: parsed.vehicleRegistration,
    totalAmountPence: parsed.totalAmountPence,
    amountPaidPence: parsed.amountPaidPence,
    balanceDuePence: parsed.balanceDuePence,
    extractionStatus: parsed.extractionStatus,
    hasDuplicateInvoiceNumber: collision.hasDuplicateInvoiceNumber,
    hasDuplicateFileHash: false,
  });

  const uploadedAt = new Date();
  const gridFsFileId = await storeHistoricalPdf(validation.filename, input.buffer, {
    originalFilename: validation.filename,
    fileHash,
    fileSize: input.buffer.length,
    uploadedBy: input.user.id,
    uploadedAt: uploadedAt.toISOString(),
    invoiceNumber: parsed.invoiceNumber,
  });

  let created: HistoricalInvoiceDoc;
  try {
    created = await HistoricalInvoice.create({
      invoiceNumber: parsed.invoiceNumber,
      invoiceNumberNumeric: parsed.invoiceNumberNumeric,
      invoiceDate: parsed.invoiceDate,
      customerName: parsed.customerName,
      customerEmail: parsed.customerEmail,
      customerAddress: parsed.customerAddress,
      vehicleRegistration: parsed.vehicleRegistration,
      vehicleModel: parsed.vehicleModel,
      description: parsed.description,
      totalAmount: parsed.totalAmount,
      amountPaid: parsed.amountPaid,
      balanceDue: parsed.balanceDue,
      totalAmountPence: parsed.totalAmountPence,
      amountPaidPence: parsed.amountPaidPence,
      balanceDuePence: parsed.balanceDuePence,
      currency: parsed.currency,
      originalFilename: validation.filename,
      fileHash,
      gridFsFileId,
      fileSize: input.buffer.length,
      uploadedBy: input.user.id,
      uploadedAt,
      extractionStatus: parsed.extractionStatus,
      reviewStatus: evaluation.reviewStatus,
      missingFields: evaluation.missingFields,
      suspiciousReasons: evaluation.suspiciousReasons,
      duplicateConflict: {
        hasDuplicateInvoiceNumber: collision.hasDuplicateInvoiceNumber,
        hasDuplicateFileHash: false,
        matchingHistoricalId: collision.matchingHistoricalId,
        matchingGeneratedInvoiceId: collision.matchingGeneratedInvoiceId,
        reason: collision.reason,
      },
    });
  } catch (err) {
    // Roll back newly stored GridFS file so failed/concurrent duplicate writes leave zero orphans.
    await deleteHistoricalPdf(gridFsFileId).catch(() => undefined);
    if (err && typeof err === 'object' && (err as { code?: number }).code === 11000) {
      throw new HistoricalInvoiceServiceError(
        'Duplicate document detected: an identical PDF is already stored.',
        409,
        { duplicateFileHash: true },
      );
    }
    throw err;
  }

  await recordAudit({
    action: 'historical-invoice.upload',
    user: input.user,
    metadata: {
      historicalInvoiceId: String(created._id),
      originalFilename: validation.filename,
      invoiceNumber: created.invoiceNumber,
      extractionStatus: created.extractionStatus,
      reviewStatus: created.reviewStatus,
      fileSize: created.fileSize,
    },
  });

  const [dto] = await serializeHistoricalInvoices([created]);
  return dto!;
}

export async function updateHistoricalInvoiceMetadata(
  id: string,
  patch: {
    invoiceNumber?: string | null;
    invoiceDate?: Date | null;
    customerName?: string;
    customerEmail?: string;
    customerAddress?: string;
    vehicleRegistration?: string;
    vehicleModel?: string;
    description?: string;
    totalAmount?: number | null;
    amountPaid?: number | null;
    balanceDue?: number | null;
    currency?: string;
    notes?: string;
  },
  user: SessionUser,
): Promise<HistoricalInvoiceDto> {
  await connectToDatabase();
  const doc = await HistoricalInvoice.findById(id);
  if (!doc) {
    throw new HistoricalInvoiceServiceError('Historical invoice not found.', 404);
  }

  const isImported = doc.reviewStatus === 'imported';
  const canSuperadminUpdate = roleHas(user.role, 'historical-invoice:update');
  const canPendingUploaderEdit =
    !isImported &&
    roleHas(user.role, 'historical-invoice:upload') &&
    String(doc.uploadedBy) === user.id;

  if (!canSuperadminUpdate && !canPendingUploaderEdit) {
    throw new HistoricalInvoiceServiceError(
      'You do not have permission to edit this historical invoice.',
      403,
    );
  }

  if (patch.invoiceNumber !== undefined) doc.invoiceNumber = patch.invoiceNumber;
  if (patch.invoiceDate !== undefined) doc.invoiceDate = patch.invoiceDate;
  if (patch.customerName !== undefined) doc.customerName = patch.customerName;
  if (patch.customerEmail !== undefined) doc.customerEmail = patch.customerEmail;
  if (patch.customerAddress !== undefined) doc.customerAddress = patch.customerAddress;
  if (patch.vehicleRegistration !== undefined) {
    doc.vehicleRegistration = patch.vehicleRegistration;
  }
  if (patch.vehicleModel !== undefined) doc.vehicleModel = patch.vehicleModel;
  if (patch.description !== undefined) doc.description = patch.description;
  if (patch.currency !== undefined) doc.currency = patch.currency;
  if (patch.notes !== undefined) doc.notes = patch.notes;

  if (patch.totalAmount !== undefined) {
    doc.totalAmountPence = patch.totalAmount;
    doc.totalAmount =
      patch.totalAmount !== null ? Number((patch.totalAmount / 100).toFixed(2)) : null;
  }
  if (patch.amountPaid !== undefined) {
    doc.amountPaidPence = patch.amountPaid;
    doc.amountPaid =
      patch.amountPaid !== null ? Number((patch.amountPaid / 100).toFixed(2)) : null;
  }
  if (patch.balanceDue !== undefined) {
    doc.balanceDuePence = patch.balanceDue;
    doc.balanceDue =
      patch.balanceDue !== null ? Number((patch.balanceDue / 100).toFixed(2)) : null;
  }

  doc.invoiceNumberNumeric = parseNumericInvoiceNumber(doc.invoiceNumber ?? null);

  const collision = await detectInvoiceNumberCollision({
    invoiceNumber: doc.invoiceNumber ?? null,
    invoiceNumberNumeric: doc.invoiceNumberNumeric ?? null,
    excludeHistoricalId: String(doc._id),
  });

  const evaluation = evaluateReviewState({
    invoiceNumber: doc.invoiceNumber ?? null,
    invoiceDate: doc.invoiceDate ?? null,
    customerName: doc.customerName ?? '',
    vehicleRegistration: doc.vehicleRegistration ?? '',
    totalAmountPence: doc.totalAmountPence ?? null,
    amountPaidPence: doc.amountPaidPence ?? null,
    balanceDuePence: doc.balanceDuePence ?? null,
    extractionStatus: doc.extractionStatus,
    hasDuplicateInvoiceNumber: collision.hasDuplicateInvoiceNumber,
    hasDuplicateFileHash: Boolean(doc.duplicateConflict?.hasDuplicateFileHash),
  });

  doc.missingFields = evaluation.missingFields;
  doc.suspiciousReasons = evaluation.suspiciousReasons;
  doc.set('duplicateConflict', {
    hasDuplicateInvoiceNumber: collision.hasDuplicateInvoiceNumber,
    hasDuplicateFileHash: Boolean(doc.duplicateConflict?.hasDuplicateFileHash),
    matchingHistoricalId: collision.matchingHistoricalId,
    matchingGeneratedInvoiceId: collision.matchingGeneratedInvoiceId,
    reason: collision.reason,
  });

  if (!isImported) {
    doc.reviewStatus = evaluation.reviewStatus;
  }

  await doc.save();

  await recordAudit({
    action: 'historical-invoice.update',
    user,
    metadata: {
      historicalInvoiceId: String(doc._id),
      invoiceNumber: doc.invoiceNumber,
      reviewStatus: doc.reviewStatus,
      fields: Object.keys(patch),
    },
  });

  const [dto] = await serializeHistoricalInvoices([doc]);
  return dto!;
}

/**
 * Finalise reviewed records into the historical archive atomically so retries
 * and concurrent requests never duplicate an already-imported document.
 */
export async function importReviewedHistoricalInvoices(input: {
  ids: string[];
  confirmDuplicates: string[];
  user: SessionUser;
}): Promise<BatchImportSummary> {
  await connectToDatabase();
  const uniqueIds = Array.from(new Set(input.ids));
  const confirmSet = new Set(input.confirmDuplicates);
  const canSuperadminManage = roleHas(input.user.role, 'historical-invoice:update');

  const docs = await HistoricalInvoice.find({ _id: { $in: uniqueIds } });
  const docById = new Map(docs.map((d) => [String(d._id), d]));

  const importedIds: string[] = [];
  const skipped: BatchImportSummary['skipped'] = [];
  let duplicatesDetected = 0;
  let awaitingManualReview = 0;

  for (const id of uniqueIds) {
    const doc = docById.get(id);
    if (!doc) {
      skipped.push({
        id,
        filename: 'Unknown file',
        reason: 'Record was not found or was discarded.',
        status: 'review-required',
      });
      continue;
    }

    if (doc.reviewStatus === 'imported') {
      // Idempotent retry: already imported earlier, count cleanly without duplicating.
      skipped.push({
        id,
        filename: doc.originalFilename,
        reason: 'Already imported previously.',
        status: 'imported',
      });
      continue;
    }

    if (!canSuperadminManage && String(doc.uploadedBy) !== input.user.id) {
      skipped.push({
        id,
        filename: doc.originalFilename,
        reason: 'Only an administrator can import another user’s uploaded batch.',
        status: doc.reviewStatus,
      });
      continue;
    }

    // Re-evaluate live & historical collision right at import confirmation time.
    const collision = await detectInvoiceNumberCollision({
      invoiceNumber: doc.invoiceNumber ?? null,
      invoiceNumberNumeric: doc.invoiceNumberNumeric ?? null,
      excludeHistoricalId: String(doc._id),
    });

    if (collision.hasDuplicateInvoiceNumber && !confirmSet.has(id)) {
      duplicatesDetected += 1;
      awaitingManualReview += 1;
      await HistoricalInvoice.updateOne(
        { _id: doc._id, reviewStatus: { $ne: 'imported' } },
        {
          $set: {
            reviewStatus: 'duplicate',
            'duplicateConflict.hasDuplicateInvoiceNumber': true,
            'duplicateConflict.matchingHistoricalId': collision.matchingHistoricalId,
            'duplicateConflict.matchingGeneratedInvoiceId': collision.matchingGeneratedInvoiceId,
            'duplicateConflict.reason': collision.reason,
          },
        },
      );
      skipped.push({
        id,
        filename: doc.originalFilename,
        reason: collision.reason ?? 'Duplicate invoice number requires confirmation.',
        status: 'duplicate',
      });
      continue;
    }

    const updated = await HistoricalInvoice.findOneAndUpdate(
      { _id: doc._id, reviewStatus: { $ne: 'imported' } },
      {
        $set: {
          reviewStatus: 'imported',
          importedBy: input.user.id,
          importedAt: new Date(),
        },
      },
      { new: true },
    );

    if (!updated) {
      skipped.push({
        id,
        filename: doc.originalFilename,
        reason: 'Already imported by a concurrent request.',
        status: 'imported',
      });
      continue;
    }

    importedIds.push(String(updated._id));
  }

  await recordAudit({
    action: 'historical-invoice.import',
    user: input.user,
    metadata: {
      requestedCount: uniqueIds.length,
      importedCount: importedIds.length,
      skippedCount: skipped.length,
    },
  });

  return {
    totalSelected: uniqueIds.length,
    successfullyExtracted: docs.filter((d) => d.extractionStatus !== 'failed').length,
    successfullyImported: importedIds.length,
    duplicatesDetected,
    failedUploads: 0,
    awaitingManualReview,
    importedIds,
    skipped,
  };
}

export async function deleteHistoricalInvoiceRecord(
  id: string,
  user: SessionUser,
): Promise<{ deletedId: string }> {
  await connectToDatabase();
  const doc = await HistoricalInvoice.findById(id);
  if (!doc) {
    throw new HistoricalInvoiceServiceError('Historical invoice not found.', 404);
  }

  const isImported = doc.reviewStatus === 'imported';
  const canSuperadminDelete = roleHas(user.role, 'historical-invoice:delete');
  const canDiscardPending =
    !isImported &&
    roleHas(user.role, 'historical-invoice:upload') &&
    String(doc.uploadedBy) === user.id;

  if (!canSuperadminDelete && !canDiscardPending) {
    throw new HistoricalInvoiceServiceError(
      'You do not have permission to delete this historical invoice.',
      403,
    );
  }

  try {
    await deleteHistoricalPdf(doc.gridFsFileId, { excludeHistoricalInvoiceId: String(doc._id) });
  } catch (err) {
    await recordAudit({
      action: 'historical-invoice.pdf-cleanup-failed',
      user,
      metadata: {
        historicalInvoiceId: String(doc._id),
        gridFsFileId: String(doc.gridFsFileId),
        category: err instanceof GridFsDeletionError ? err.category : 'unexpected-failure',
        reason: err instanceof Error ? err.message : String(err),
      },
    });
    throw new HistoricalInvoiceServiceError(
      'Could not remove stored historical PDF from GridFS. The record has been preserved so you can retry.',
      503,
    );
  }

  await HistoricalInvoice.deleteOne({ _id: doc._id });

  await recordAudit({
    action: 'historical-invoice.delete',
    user,
    metadata: {
      historicalInvoiceId: String(doc._id),
      originalFilename: doc.originalFilename,
      invoiceNumber: doc.invoiceNumber,
      wasImported: isImported,
    },
  });

  return { deletedId: String(doc._id) };
}
