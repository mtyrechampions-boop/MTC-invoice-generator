import 'server-only';
import mongoose from 'mongoose';
import { Readable } from 'node:stream';
import { connectToDatabase } from '@/lib/db';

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

async function bucket(): Promise<GridFSBucket> {
  const conn = await connectToDatabase();
  const db = conn.connection.db;
  if (!db) throw new Error('MongoDB connection has no database handle.');
  return new GridFSBucket(db, { bucketName: PDF_BUCKET });
}

/** Store a PDF and return its GridFS file id. */
export async function storePdf(
  filename: string,
  data: Buffer,
  metadata: PdfFileMetadata,
): Promise<ObjectId> {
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

/**
 * Delete a stored PDF.
 *
 * Only ever used to clean up after a failed finalisation, so that a PDF cannot be
 * orphaned in GridFS without a matching invoice record. Issued PDFs are retained
 * permanently -- a correction is made by voiding and reissuing, never by deleting.
 */
export async function deletePdf(fileId: ObjectId | string): Promise<void> {
  const gfs = await bucket();
  const id = typeof fileId === 'string' ? new ObjectId(fileId) : fileId;
  await gfs.delete(id).catch(() => undefined);
}
