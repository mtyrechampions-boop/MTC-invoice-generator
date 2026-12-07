import 'server-only';
import { connectToDatabase } from '@/lib/db';
import { PDF_BUCKET } from '@/lib/gridfs';
import { Invoice } from '@/models/Invoice';

export interface GridFsOrphanReport {
  totalFiles: number;
  totalChunkGroups: number;
  activeFiles: Array<{ fileId: string; filename: string; invoiceId: string | null }>;
  trackedHistoricalFiles: Array<{
    fileId: string;
    filename: string;
    invoiceId: string | null;
    revision: number | null;
  }>;
  legacyUntrackedInvoiceFiles: Array<{
    fileId: string;
    filename: string;
    invoiceId: string;
    invoiceNumber: number | null;
    revision: number | null;
  }>;
  genuineOrphanedFiles: Array<{
    fileId: string;
    filename: string;
    length: number;
    metadataInvoiceId: string | null;
  }>;
  orphanedChunks: Array<{ filesId: string; chunkCount: number }>;
  brokenInvoiceRefs: Array<{
    invoiceId: string;
    source: 'pdfFileId' | 'pdfRevisions';
    missingFileId: string;
    revision?: number;
  }>;
}

/**
 * Read-only GridFS and PDF revision consistency inspection.
 *
 * Recognises references in both `Invoice.pdfFileId` and
 * `Invoice.pdfRevisions[].gridFsFileId`, distinguishing tracked historical
 * revisions from legacy untracked revisions and genuine orphans. Never deletes
 * any files or modifies any records.
 */
export async function detectGridFsOrphans(): Promise<GridFsOrphanReport> {
  const conn = await connectToDatabase();
  const db = conn.connection.db;
  if (!db) throw new Error('MongoDB connection has no database handle.');

  const invoices = await Invoice.find({})
    .select('_id invoiceNumber pdfFileId pdfRevisions')
    .lean();

  const files = await db
    .collection(`${PDF_BUCKET}.files`)
    .find({}, { projection: { _id: 1, filename: 1, length: 1, metadata: 1 } })
    .toArray();

  const chunkGroups = await db
    .collection(`${PDF_BUCKET}.chunks`)
    .aggregate<{ _id: unknown; chunkCount: number }>([
      { $group: { _id: '$files_id', chunkCount: { $sum: 1 } } },
    ])
    .toArray();

  const invoiceIdSet = new Set(invoices.map((i) => String(i._id)));
  const fileIdSet = new Set(files.map((f) => String(f._id)));

  const currentPointerOwners = new Map<string, string>();
  const trackedRevisionOwners = new Map<string, { invoiceId: string; revision: number }>();
  const brokenInvoiceRefs: GridFsOrphanReport['brokenInvoiceRefs'] = [];

  for (const inv of invoices) {
    const invId = String(inv._id);
    if (inv.pdfFileId) {
      const fid = String(inv.pdfFileId);
      currentPointerOwners.set(fid, invId);
      if (!fileIdSet.has(fid)) {
        brokenInvoiceRefs.push({ invoiceId: invId, source: 'pdfFileId', missingFileId: fid });
      }
    }
    for (const rev of inv.pdfRevisions ?? []) {
      const fid = String(rev.gridFsFileId);
      if (!trackedRevisionOwners.has(fid)) {
        trackedRevisionOwners.set(fid, { invoiceId: invId, revision: Number(rev.revision) });
      }
      if (!fileIdSet.has(fid)) {
        brokenInvoiceRefs.push({
          invoiceId: invId,
          source: 'pdfRevisions',
          missingFileId: fid,
          revision: Number(rev.revision),
        });
      }
    }
  }

  const activeFiles: GridFsOrphanReport['activeFiles'] = [];
  const trackedHistoricalFiles: GridFsOrphanReport['trackedHistoricalFiles'] = [];
  const legacyUntrackedInvoiceFiles: GridFsOrphanReport['legacyUntrackedInvoiceFiles'] = [];
  const genuineOrphanedFiles: GridFsOrphanReport['genuineOrphanedFiles'] = [];

  for (const f of files) {
    const fid = String(f._id);
    const filename = String(f.filename ?? '');
    const meta = (f.metadata ?? {}) as { invoiceId?: string; invoiceNumber?: number; revision?: number };
    const metaInvId = meta.invoiceId ? String(meta.invoiceId) : null;

    if (currentPointerOwners.has(fid)) {
      activeFiles.push({
        fileId: fid,
        filename,
        invoiceId: currentPointerOwners.get(fid) ?? null,
      });
      continue;
    }

    const trackedRev = trackedRevisionOwners.get(fid);
    if (trackedRev) {
      trackedHistoricalFiles.push({
        fileId: fid,
        filename,
        invoiceId: trackedRev.invoiceId,
        revision: trackedRev.revision,
      });
      continue;
    }

    if (metaInvId && invoiceIdSet.has(metaInvId)) {
      legacyUntrackedInvoiceFiles.push({
        fileId: fid,
        filename,
        invoiceId: metaInvId,
        invoiceNumber: meta.invoiceNumber ?? null,
        revision: meta.revision ?? null,
      });
      continue;
    }

    genuineOrphanedFiles.push({
      fileId: fid,
      filename,
      length: Number(f.length ?? 0),
      metadataInvoiceId: metaInvId,
    });
  }

  const orphanedChunks = chunkGroups
    .filter((c) => !fileIdSet.has(String(c._id)))
    .map((c) => ({ filesId: String(c._id), chunkCount: c.chunkCount }));

  return {
    totalFiles: files.length,
    totalChunkGroups: chunkGroups.length,
    activeFiles,
    trackedHistoricalFiles,
    legacyUntrackedInvoiceFiles,
    genuineOrphanedFiles,
    orphanedChunks,
    brokenInvoiceRefs,
  };
}
