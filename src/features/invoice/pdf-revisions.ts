import 'server-only';
import mongoose from 'mongoose';
import { getPdfFileInfo, listPdfsForInvoice } from '@/lib/gridfs';
import { Invoice } from '@/models/Invoice';

export interface PdfRevisionRecord {
  revision: number;
  gridFsFileId: mongoose.Types.ObjectId;
  cloudinaryPublicId: string | null;
  generatedAt: Date;
  generatedBy: mongoose.Types.ObjectId | null;
  invoiceId: mongoose.Types.ObjectId;
}

export class DuplicatePdfRevisionError extends Error {
  readonly status = 409;
  constructor(revision: number) {
    super(`PDF revision ${revision} already exists for this invoice.`);
    this.name = 'DuplicatePdfRevisionError';
  }
}

export function toObjectIdOrNull(value: unknown): mongoose.Types.ObjectId | null {
  if (!value) return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  const str = String(value);
  return mongoose.Types.ObjectId.isValid(str) ? new mongoose.Types.ObjectId(str) : null;
}

function toObjectId(value: unknown): mongoose.Types.ObjectId {
  const oid = toObjectIdOrNull(value);
  if (!oid) throw new Error(`Invalid ObjectId value: ${String(value)}`);
  return oid;
}

/**
 * Append a new revision entry immutably, rejecting duplicate revision numbers
 * and returning revisions ordered by ascending revision number.
 */
export function appendPdfRevision(
  existing: ReadonlyArray<{
    revision: number;
    gridFsFileId: unknown;
    cloudinaryPublicId?: string | null;
    generatedAt: Date;
    generatedBy?: unknown;
    invoiceId: unknown;
  }>,
  entry: {
    revision: number;
    gridFsFileId: unknown;
    cloudinaryPublicId?: string | null;
    generatedAt: Date;
    generatedBy?: unknown;
    invoiceId: unknown;
  },
): PdfRevisionRecord[] {
  const normalizedEntry: PdfRevisionRecord = {
    revision: Number(entry.revision),
    gridFsFileId: toObjectId(entry.gridFsFileId),
    cloudinaryPublicId: entry.cloudinaryPublicId ?? null,
    generatedAt: new Date(entry.generatedAt),
    generatedBy: toObjectIdOrNull(entry.generatedBy),
    invoiceId: toObjectId(entry.invoiceId),
  };

  const normalized: PdfRevisionRecord[] = existing.map((r) => ({
    revision: Number(r.revision),
    gridFsFileId: toObjectId(r.gridFsFileId),
    cloudinaryPublicId: r.cloudinaryPublicId ?? null,
    generatedAt: new Date(r.generatedAt),
    generatedBy: toObjectIdOrNull(r.generatedBy),
    invoiceId: toObjectId(r.invoiceId),
  }));

  if (normalized.some((r) => r.revision === normalizedEntry.revision)) {
    throw new DuplicatePdfRevisionError(normalizedEntry.revision);
  }

  return [...normalized, normalizedEntry].sort((a, b) => a.revision - b.revision);
}

/**
 * Compute the next strictly increasing PDF revision number from tracked
 * revisions and any legacy GridFS file metadata.
 */
export function nextPdfRevisionNumber(
  existingRevisions: ReadonlyArray<{ revision: number }>,
  previousGridFsRevision?: unknown,
  hasCurrentPdfFileId = false,
): number {
  let highest = hasCurrentPdfFileId ? 1 : 0;
  for (const r of existingRevisions) {
    if (Number.isFinite(r.revision) && r.revision > highest) highest = r.revision;
  }
  const metaRev = Number(previousGridFsRevision);
  if (Number.isInteger(metaRev) && metaRev > highest) highest = metaRev;
  return highest + 1;
}

/**
 * Ensure the invoice's existing active PDF is preserved in `pdfRevisions` before
 * appending a newly regenerated revision (handles pre-phase-2 invoices on the fly).
 */
export async function buildBaseRevisionsForRegeneration(invoice: {
  _id: unknown;
  pdfFileId?: unknown;
  pdfGeneratedAt?: Date | null;
  pdfStorage?: { publicId?: string | null } | null;
  finalisedBy?: unknown;
  finalisedAt?: Date | null;
  createdBy?: unknown;
  pdfRevisions?: ReadonlyArray<{
    revision: number;
    gridFsFileId: unknown;
    cloudinaryPublicId?: string | null;
    generatedAt: Date;
    generatedBy?: unknown;
    invoiceId: unknown;
  }>;
}): Promise<{ baseRevisions: PdfRevisionRecord[]; nextRevision: number }> {
  const invoiceOid = toObjectId(invoice._id);
  const currentRevisions: PdfRevisionRecord[] = (invoice.pdfRevisions ?? []).map((r) => ({
    revision: Number(r.revision),
    gridFsFileId: toObjectId(r.gridFsFileId),
    cloudinaryPublicId: r.cloudinaryPublicId ?? null,
    generatedAt: new Date(r.generatedAt),
    generatedBy: toObjectIdOrNull(r.generatedBy),
    invoiceId: toObjectId(r.invoiceId),
  }));

  const currentFileOid = toObjectIdOrNull(invoice.pdfFileId);
  const previousInfo = currentFileOid ? await getPdfFileInfo(currentFileOid) : null;
  const previousMeta = (previousInfo?.metadata ?? {}) as {
    revision?: number;
    generatedAt?: string;
    generatedBy?: string;
  };

  let baseRevisions = currentRevisions;
  if (
    currentFileOid &&
    !baseRevisions.some((r) => String(r.gridFsFileId) === String(currentFileOid))
  ) {
    const inferredRev =
      Number.isInteger(Number(previousMeta.revision)) && Number(previousMeta.revision) >= 1
        ? Number(previousMeta.revision)
        : nextPdfRevisionNumber(baseRevisions, undefined, false);

    if (!baseRevisions.some((r) => r.revision === inferredRev)) {
      baseRevisions = appendPdfRevision(baseRevisions, {
        revision: inferredRev,
        gridFsFileId: currentFileOid,
        cloudinaryPublicId: invoice.pdfStorage?.publicId ?? null,
        generatedAt: previousMeta.generatedAt
          ? new Date(previousMeta.generatedAt)
          : invoice.pdfGeneratedAt ?? previousInfo?.uploadDate ?? invoice.finalisedAt ?? new Date(),
        generatedBy:
          toObjectIdOrNull(previousMeta.generatedBy) ??
          toObjectIdOrNull(invoice.finalisedBy) ??
          toObjectIdOrNull(invoice.createdBy),
        invoiceId: invoiceOid,
      });
    }
  }

  const nextRevision = nextPdfRevisionNumber(
    baseRevisions,
    previousMeta.revision,
    Boolean(currentFileOid),
  );
  return { baseRevisions, nextRevision };
}

export interface BackfillInvoiceSummary {
  invoiceId: string;
  invoiceNumber: number | null;
  addedRevisions: number[];
  skippedConflicts: string[];
}

export interface BackfillResult {
  dryRun: boolean;
  invoicesScanned: number;
  invoicesUpdated: number;
  revisionsAdded: number;
  skippedFiles: number;
  conflicts: string[];
  details: BackfillInvoiceSummary[];
}

/**
 * Safely backfill historical `pdfRevisions` from existing GridFS metadata
 * (`metadata.invoiceId`, `metadata.revision`, `metadata.generatedAt`, `metadata.generatedBy`)
 * and each invoice's own `pdfFileId` / `pdfStorage`.
 *
 * Idempotent: never overwrites existing entries in `pdfRevisions`, verifies
 * metadata references match before attaching, and supports `dryRun` mode.
 */
export async function backfillInvoicePdfRevisions(options?: {
  dryRun?: boolean;
}): Promise<BackfillResult> {
  const dryRun = options?.dryRun ?? false;
  const invoices = await Invoice.find({
    $or: [{ pdfFileId: { $ne: null } }, { 'pdfRevisions.0': { $exists: true } }],
  }).lean();

  let invoicesUpdated = 0;
  let revisionsAdded = 0;
  let skippedFiles = 0;
  const conflicts: string[] = [];
  const details: BackfillInvoiceSummary[] = [];

  for (const inv of invoices) {
    const invoiceId = String(inv._id);
    const invoiceOid = toObjectId(inv._id);
    const existing: PdfRevisionRecord[] = (inv.pdfRevisions ?? []).map((r) => ({
      revision: Number(r.revision),
      gridFsFileId: toObjectId(r.gridFsFileId),
      cloudinaryPublicId: r.cloudinaryPublicId ?? null,
      generatedAt: new Date(r.generatedAt),
      generatedBy: toObjectIdOrNull(r.generatedBy),
      invoiceId: toObjectId(r.invoiceId),
    }));

    const byRev = new Map<number, PdfRevisionRecord>(existing.map((r) => [r.revision, r]));
    const byFileId = new Set<string>(existing.map((r) => String(r.gridFsFileId)));
    const addedRevisions: number[] = [];
    const skippedConflicts: string[] = [];

    const metadataMatches = await listPdfsForInvoice(invoiceId);
    const candidates = [...metadataMatches];

    const currentFileOid = toObjectIdOrNull(inv.pdfFileId);
    if (currentFileOid && !candidates.some((f) => String(f._id) === String(currentFileOid))) {
      const currentInfo = await getPdfFileInfo(currentFileOid);
      if (currentInfo) candidates.push(currentInfo);
    }

    // Oldest first so revision numbers resolve deterministically
    candidates.sort((a, b) => {
      const ra = Number((a.metadata as { revision?: number } | undefined)?.revision ?? 0);
      const rb = Number((b.metadata as { revision?: number } | undefined)?.revision ?? 0);
      if (ra !== rb) return ra - rb;
      return new Date(a.uploadDate).getTime() - new Date(b.uploadDate).getTime();
    });

    for (const file of candidates) {
      const fileOid = toObjectId(file._id);
      const meta = (file.metadata ?? {}) as {
        invoiceId?: string;
        invoiceNumber?: number;
        revision?: number;
        generatedAt?: string;
        generatedBy?: string;
      };

      // Validate metadata identity unless matched directly by inv.pdfFileId
      const isCurrentPointer = currentFileOid && String(currentFileOid) === String(fileOid);
      if (meta.invoiceId && String(meta.invoiceId) !== invoiceId) {
        skippedFiles += 1;
        const msg = `File ${String(fileOid)} metadata.invoiceId (${meta.invoiceId}) mismatches invoice ${invoiceId}.`;
        skippedConflicts.push(msg);
        conflicts.push(msg);
        continue;
      }
      if (!meta.invoiceId && !isCurrentPointer) {
        skippedFiles += 1;
        continue;
      }
      if (
        meta.invoiceNumber !== undefined &&
        inv.invoiceNumber !== null &&
        Number(meta.invoiceNumber) !== Number(inv.invoiceNumber)
      ) {
        skippedFiles += 1;
        const msg = `File ${String(fileOid)} metadata.invoiceNumber (${meta.invoiceNumber}) mismatches invoice #${inv.invoiceNumber}.`;
        skippedConflicts.push(msg);
        conflicts.push(msg);
        continue;
      }

      if (byFileId.has(String(fileOid))) continue;

      const revNum =
        Number.isInteger(Number(meta.revision)) && Number(meta.revision) >= 1
          ? Number(meta.revision)
          : isCurrentPointer && byRev.size === 0
            ? 1
            : null;

      if (!revNum) {
        skippedFiles += 1;
        const msg = `File ${String(fileOid)} lacks a valid revision number and cannot be safely inferred.`;
        skippedConflicts.push(msg);
        conflicts.push(msg);
        continue;
      }

      const conflictExisting = byRev.get(revNum);
      if (conflictExisting) {
        skippedFiles += 1;
        const msg = `Invoice ${invoiceId} already tracks revision ${revNum} (${String(conflictExisting.gridFsFileId)}); refusing to overwrite with ${String(fileOid)}.`;
        skippedConflicts.push(msg);
        conflicts.push(msg);
        continue;
      }

      const record: PdfRevisionRecord = {
        revision: revNum,
        gridFsFileId: fileOid,
        cloudinaryPublicId: isCurrentPointer ? (inv.pdfStorage?.publicId ?? null) : null,
        generatedAt: meta.generatedAt
          ? new Date(meta.generatedAt)
          : isCurrentPointer && inv.pdfGeneratedAt
            ? new Date(inv.pdfGeneratedAt)
            : new Date(file.uploadDate),
        generatedBy:
          toObjectIdOrNull(meta.generatedBy) ??
          toObjectIdOrNull(inv.finalisedBy) ??
          toObjectIdOrNull(inv.createdBy),
        invoiceId: invoiceOid,
      };

      byRev.set(revNum, record);
      byFileId.add(String(fileOid));
      addedRevisions.push(revNum);
      revisionsAdded += 1;
    }

    if (addedRevisions.length > 0) {
      invoicesUpdated += 1;
      const merged = [...byRev.values()].sort((a, b) => a.revision - b.revision);
      if (!dryRun) {
        await Invoice.updateOne({ _id: invoiceOid }, { $set: { pdfRevisions: merged } });
      }
      details.push({
        invoiceId,
        invoiceNumber: inv.invoiceNumber ?? null,
        addedRevisions,
        skippedConflicts,
      });
    } else if (skippedConflicts.length > 0) {
      details.push({
        invoiceId,
        invoiceNumber: inv.invoiceNumber ?? null,
        addedRevisions: [],
        skippedConflicts,
      });
    }
  }

  return {
    dryRun,
    invoicesScanned: invoices.length,
    invoicesUpdated,
    revisionsAdded,
    skippedFiles,
    conflicts,
    details,
  };
}
