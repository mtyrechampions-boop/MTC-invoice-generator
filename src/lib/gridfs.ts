import 'server-only';
import mongoose from 'mongoose';
import { Readable } from 'node:stream';
import { connectToDatabase } from '@/lib/db';
import { assertProductionWritesAllowed } from '@/lib/write-guard';

/**
 * The driver is taken from `mongoose.mongo` rather than imported from `mongodb`
 * directly. Mongoose bundles its own copy of the driver, so a direct import can
 * resolve to a *different* copy whose classes are structurally identical but
 * nominally incompatible -- passing mongoose's `db` to that copy's GridFSBucket
 * is then a type error, and at runtime the two would use separate connections.
 */
const { GridFSBucket, ObjectId } = mongoose.mongo;
type GridFSBucket = InstanceType<typeof mongoose.mongo.GridFSBucket>;
type ObjectId = InstanceType<typeof mongoose.mongo.ObjectId>;
type GridFSFile = mongoose.mongo.GridFSFile;

/**
 * PDF storage in MongoDB GridFS.
 *
 * Invoice PDFs are a few hundred kilobytes each -- well under the 16 MB document
 * limit -- but they are still stored in GridFS rather than inline so that the
 * invoice documents stay small and fast to query, and so downloads can be
 * streamed. Nothing is written to a temporary local file: a finalised invoice's
 * PDF lives only in the database.
 *
 * There is no public URL for a stored file. Every download goes through an
 * authenticated API route that re-checks permissions.
 */

export const PDF_BUCKET = 'invoicePdfs';
export const HISTORICAL_PDF_BUCKET = 'historicalInvoicePdfs';

export interface PdfFileMetadata {
  invoiceNumber: number;
  invoiceId: string;
  generatedBy: string;
  generatedAt: string;
  calculationRuleId: string;
  calculationVersion: number;
  /** Incremented when a PDF is regenerated; previous versions are retained. */
  revision: number;
}

export interface HistoricalPdfMetadata {
  originalFilename: string;
  fileHash: string;
  fileSize: number;
  uploadedBy: string;
  uploadedAt: string;
  invoiceNumber?: string | null;
}

async function bucket(bucketName: string = PDF_BUCKET): Promise<GridFSBucket> {
  const conn = await connectToDatabase();
  const db = conn.connection.db;
  if (!db) throw new Error('MongoDB connection has no database handle.');
  return new GridFSBucket(db, { bucketName });
}

/** Store a PDF and return its GridFS file id. */
export async function storePdf(
  filename: string,
  data: Buffer,
  metadata: PdfFileMetadata,
): Promise<ObjectId> {
  assertProductionWritesAllowed('gridfs:store-pdf');
  const gfs = await bucket();
  return new Promise<ObjectId>((resolve, reject) => {
    const upload = gfs.openUploadStream(filename, {
      contentType: 'application/pdf',
      metadata,
    });
    upload.on('error', reject);
    upload.on('finish', () => resolve(upload.id as ObjectId));
    Readable.from(data).pipe(upload);
  });
}

/** Read a stored PDF back into memory. */
export async function loadPdf(fileId: ObjectId | string): Promise<Buffer> {
  const gfs = await bucket();
  const id = typeof fileId === 'string' ? new ObjectId(fileId) : fileId;
  const chunks: Buffer[] = [];
  const stream = gfs.openDownloadStream(id);
  return new Promise<Buffer>((resolve, reject) => {
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

export async function getPdfFileInfo(fileId: ObjectId | string): Promise<GridFSFile | null> {
  const gfs = await bucket();
  const id = typeof fileId === 'string' ? new ObjectId(fileId) : fileId;
  const files = await gfs.find({ _id: id }, { limit: 1 }).toArray();
  return files[0] ?? null;
}

/** Every stored revision for an invoice, newest first. */
export async function listPdfsForInvoice(invoiceId: string): Promise<GridFSFile[]> {
  const gfs = await bucket();
  return gfs.find({ 'metadata.invoiceId': invoiceId }).sort({ uploadDate: -1 }).toArray();
}

export type GridFsDeleteOutcome =
  | { status: 'deleted'; orphanedChunksRemoved: number }
  | { status: 'already-missing' }
  | { status: 'orphaned-chunks-cleaned'; orphanedChunksRemoved: number }
  | { status: 'skipped-shared-reference'; referencingInvoiceId: string };

export type GridFsDeleteErrorCategory =
  | 'invalid-id'
  | 'connection-failure'
  | 'bucket-failure'
  | 'unexpected-failure';

export class GridFsDeletionError extends Error {
  readonly category: GridFsDeleteErrorCategory;

  constructor(category: GridFsDeleteErrorCategory, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GridFsDeletionError';
    this.category = category;
  }
}

function isFileNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (code === 'ENOENT') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /file\s*not\s*found/i.test(msg);
}

function isConnectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /Mongo(Network|ServerSelection|NotConnected|Topology|WaitQueue)/i.test(name) ||
    /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|connection|topology|not connected|no database handle|socket/i.test(
      msg,
    )
  );
}

function parseValidObjectId(fileId: ObjectId | string): ObjectId {
  if (typeof fileId === 'string') {
    const trimmed = fileId.trim();
    if (!ObjectId.isValid(trimmed)) {
      throw new GridFsDeletionError('invalid-id', `Invalid GridFS file ID: ${fileId}`);
    }
    const oid = new ObjectId(trimmed);
    if (oid.toHexString() !== trimmed.toLowerCase()) {
      throw new GridFsDeletionError('invalid-id', `Invalid GridFS file ID: ${fileId}`);
    }
    return oid;
  }
  const hex = String(fileId);
  if (!ObjectId.isValid(hex)) {
    throw new GridFsDeletionError('invalid-id', `Invalid GridFS file ID: ${hex}`);
  }
  return new ObjectId(hex);
}

function classifyGridFsError(err: unknown, context: string): GridFsDeletionError {
  if (err instanceof GridFsDeletionError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (isConnectionError(err)) {
    return new GridFsDeletionError('connection-failure', `${context}: ${msg}`, { cause: err });
  }
  if (err && typeof err === 'object' && /Mongo/i.test((err as Error).name ?? '')) {
    return new GridFsDeletionError('bucket-failure', `${context}: ${msg}`, { cause: err });
  }
  return new GridFsDeletionError('unexpected-failure', `${context}: ${msg}`, { cause: err });
}

/**
 * Safely delete a stored GridFS PDF and verify no orphaned chunks remain.
 *
 * Distinguishes:
 *   - successful deletion
 *   - file already missing (idempotent)
 *   - metadata missing while orphaned chunks exist (removes only exact matching chunks)
 *   - skipped deletion if another invoice still references the file ID
 *   - connection, bucket, invalid-id, and unexpected failures (propagated, never swallowed)
 */
export async function deletePdf(
  fileId: ObjectId | string,
  options?: { excludeInvoiceId?: string },
): Promise<GridFsDeleteOutcome> {
  assertProductionWritesAllowed('gridfs:delete-pdf');
  const id = parseValidObjectId(fileId);

  let conn: typeof mongoose;
  try {
    conn = await connectToDatabase();
  } catch (err) {
    throw classifyGridFsError(err, 'MongoDB connection failed during GridFS PDF deletion');
  }

  const db = conn.connection.db;
  if (!db) {
    throw new GridFsDeletionError(
      'connection-failure',
      'MongoDB connection has no database handle.',
    );
  }

  const excludeId =
    options?.excludeInvoiceId && ObjectId.isValid(options.excludeInvoiceId)
      ? new ObjectId(options.excludeInvoiceId)
      : null;

  let referencingInvoice: { _id: unknown } | null;
  try {
    const refMatch = {
      $or: [{ pdfFileId: id }, { 'pdfRevisions.gridFsFileId': id }],
    };
    referencingInvoice = await db
      .collection('invoices')
      .findOne(
        excludeId ? { ...refMatch, _id: { $ne: excludeId } } : refMatch,
        { projection: { _id: 1 } },
      );
  } catch (err) {
    throw classifyGridFsError(err, 'Failed to verify invoice references before GridFS deletion');
  }

  if (referencingInvoice) {
    console.info(
      '[mtc-invoice-generator] GridFS cleanup:',
      JSON.stringify({
        fileId: id.toHexString(),
        status: 'skipped-shared-reference',
        referencingInvoiceId: String(referencingInvoice._id),
      }),
    );
    return {
      status: 'skipped-shared-reference',
      referencingInvoiceId: String(referencingInvoice._id),
    };
  }

  const gfs = new GridFSBucket(db, { bucketName: PDF_BUCKET });
  let existingFiles: GridFSFile[];
  try {
    existingFiles = await gfs.find({ _id: id }, { limit: 1 }).toArray();
  } catch (err) {
    throw classifyGridFsError(err, 'Failed to look up GridFS file metadata');
  }

  if (existingFiles.length > 0) {
    try {
      await gfs.delete(id);
      console.info(
        '[mtc-invoice-generator] GridFS cleanup:',
        JSON.stringify({ fileId: id.toHexString(), status: 'deleted', orphanedChunksRemoved: 0 }),
      );
      return { status: 'deleted', orphanedChunksRemoved: 0 };
    } catch (err) {
      if (!isFileNotFoundError(err)) {
        const classified = classifyGridFsError(err, 'GridFS bucket deletion failed');
        console.error(
          '[mtc-invoice-generator] GridFS cleanup failed:',
          JSON.stringify({ fileId: id.toHexString(), category: classified.category }),
        );
        throw classified;
      }
      // Concurrent delete race removed metadata before gfs.delete completed; check for orphaned chunks below.
    }
  }

  const chunksCol = db.collection(`${PDF_BUCKET}.chunks`);
  try {
    const chunkCount = await chunksCol.countDocuments({ files_id: id });
    if (chunkCount === 0) {
      console.info(
        '[mtc-invoice-generator] GridFS cleanup:',
        JSON.stringify({ fileId: id.toHexString(), status: 'already-missing' }),
      );
      return { status: 'already-missing' };
    }

    const deleteResult = await chunksCol.deleteMany({ files_id: id });
    const removed = deleteResult.deletedCount ?? chunkCount;
    console.info(
      '[mtc-invoice-generator] GridFS cleanup:',
      JSON.stringify({
        fileId: id.toHexString(),
        status: 'orphaned-chunks-cleaned',
        orphanedChunksRemoved: removed,
      }),
    );
    return { status: 'orphaned-chunks-cleaned', orphanedChunksRemoved: removed };
  } catch (err) {
    const classified = classifyGridFsError(err, 'Failed to clean up orphaned GridFS chunks');
    console.error(
      '[mtc-invoice-generator] GridFS cleanup failed:',
      JSON.stringify({ fileId: id.toHexString(), category: classified.category }),
    );
    throw classified;
  }
}

/**
 * Store a historical invoice PDF in its dedicated `historicalInvoicePdfs` bucket.
 * Kept logically separate from `invoicePdfs` so historical uploads can never
 * collide with or overwrite live generated invoice revisions.
 */
export async function storeHistoricalPdf(
  filename: string,
  data: Buffer,
  metadata: HistoricalPdfMetadata,
): Promise<ObjectId> {
  assertProductionWritesAllowed('gridfs:store-historical-pdf');
  const gfs = await bucket(HISTORICAL_PDF_BUCKET);
  return new Promise<ObjectId>((resolve, reject) => {
    const upload = gfs.openUploadStream(filename, {
      contentType: 'application/pdf',
      metadata,
    });
    upload.on('error', reject);
    upload.on('finish', () => resolve(upload.id as ObjectId));
    Readable.from(data).pipe(upload);
  });
}

/** Load an original historical invoice PDF from `historicalInvoicePdfs`. */
export async function loadHistoricalPdf(fileId: ObjectId | string): Promise<Buffer> {
  const gfs = await bucket(HISTORICAL_PDF_BUCKET);
  const id = parseValidObjectId(fileId);
  const chunks: Buffer[] = [];
  const stream = gfs.openDownloadStream(id);
  return new Promise<Buffer>((resolve, reject) => {
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

export async function getHistoricalPdfFileInfo(fileId: ObjectId | string): Promise<GridFSFile | null> {
  const gfs = await bucket(HISTORICAL_PDF_BUCKET);
  const id = parseValidObjectId(fileId);
  const files = await gfs.find({ _id: id }, { limit: 1 }).toArray();
  return files[0] ?? null;
}

/**
 * Safely delete a historical PDF from `historicalInvoicePdfs` while verifying
 * no other `HistoricalInvoice` record still references it.
 */
export async function deleteHistoricalPdf(
  fileId: ObjectId | string,
  options?: { excludeHistoricalInvoiceId?: string },
): Promise<GridFsDeleteOutcome> {
  assertProductionWritesAllowed('gridfs:delete-historical-pdf');
  const id = parseValidObjectId(fileId);

  let conn: typeof mongoose;
  try {
    conn = await connectToDatabase();
  } catch (err) {
    throw classifyGridFsError(err, 'MongoDB connection failed during historical PDF deletion');
  }

  const db = conn.connection.db;
  if (!db) {
    throw new GridFsDeletionError(
      'connection-failure',
      'MongoDB connection has no database handle.',
    );
  }

  const excludeId =
    options?.excludeHistoricalInvoiceId && ObjectId.isValid(options.excludeHistoricalInvoiceId)
      ? new ObjectId(options.excludeHistoricalInvoiceId)
      : null;

  let referencingDoc: { _id: unknown } | null;
  try {
    referencingDoc = await db
      .collection('historicalinvoices')
      .findOne(
        excludeId ? { gridFsFileId: id, _id: { $ne: excludeId } } : { gridFsFileId: id },
        { projection: { _id: 1 } },
      );
  } catch (err) {
    throw classifyGridFsError(
      err,
      'Failed to verify historical invoice references before GridFS deletion',
    );
  }

  if (referencingDoc) {
    return {
      status: 'skipped-shared-reference',
      referencingInvoiceId: String(referencingDoc._id),
    };
  }

  const gfs = new GridFSBucket(db, { bucketName: HISTORICAL_PDF_BUCKET });
  let existingFiles: GridFSFile[];
  try {
    existingFiles = await gfs.find({ _id: id }, { limit: 1 }).toArray();
  } catch (err) {
    throw classifyGridFsError(err, 'Failed to look up historical GridFS file metadata');
  }

  if (existingFiles.length > 0) {
    try {
      await gfs.delete(id);
      return { status: 'deleted', orphanedChunksRemoved: 0 };
    } catch (err) {
      if (!isFileNotFoundError(err)) {
        throw classifyGridFsError(err, 'Historical GridFS bucket deletion failed');
      }
    }
  }

  const chunksCol = db.collection(`${HISTORICAL_PDF_BUCKET}.chunks`);
  try {
    const chunkCount = await chunksCol.countDocuments({ files_id: id });
    if (chunkCount === 0) return { status: 'already-missing' };

    const deleteResult = await chunksCol.deleteMany({ files_id: id });
    return {
      status: 'orphaned-chunks-cleaned',
      orphanedChunksRemoved: deleteResult.deletedCount ?? chunkCount,
    };
  } catch (err) {
    throw classifyGridFsError(err, 'Failed to clean up orphaned historical GridFS chunks');
  }
}
