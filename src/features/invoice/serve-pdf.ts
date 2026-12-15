import 'server-only';
import { NextResponse } from 'next/server';
import { fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { getPdfFileInfo } from '@/lib/gridfs';
import { readInvoicePdf } from './pdf-storage';
import { recordAudit } from '@/lib/audit';
import { pdfDownloadFilename } from '@/lib/utils';
import { invoiceNumberLabel } from './invoice-number';

/**
 * Serving a stored invoice PDF, for both the download and the preview routes.
 *
 * There is one copy of this because the two routes differ by a single header,
 * and the thing they share is the part that matters: the permission check, the
 * audit entry, and the headers that decide whether the browser treats the
 * response as a PDF at all. Two near-copies of that would drift, and the first
 * thing to drift would be the authorisation.
 *
 * THE HEADERS ARE THE FEATURE. A browser decides what a download is from
 * `Content-Type` and the filename in `Content-Disposition`, not from the bytes.
 * Cloudinary's own download URL labels a raw asset `application/octet-stream`
 * with a generic `file.pdf` — correct bytes, useless name. So the application
 * never sends the browser to Cloudinary: it fetches the bytes server-side and
 * labels them itself, with the real invoice number in the filename.
 */

export type Disposition = 'attachment' | 'inline';

export function parseRevisionQueryParam(url: string): number | undefined {
  const raw = new URL(url).searchParams.get('revision');
  if (raw === null || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return -1;
  }
  return parsed;
}

export async function serveStoredInvoicePdf(
  invoiceId: string,
  disposition: Disposition,
  requestedRevision?: number,
): Promise<NextResponse> {
  const user = await requirePermission('invoice:download');
  objectId.parse(invoiceId);
  if (requestedRevision !== undefined && (!Number.isInteger(requestedRevision) || requestedRevision < 1)) {
    return fail('PDF revision must be a positive whole number.', 422);
  }

  await connectToDatabase();
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) return fail('Invoice not found.', 404);

  let publicId: string | null = invoice.pdfStorage?.publicId ?? null;
  let gridFsFileId: unknown = invoice.pdfFileId;
  let servedRevision: number | undefined = requestedRevision;

  if (requestedRevision !== undefined) {
    const tracked = (invoice.pdfRevisions ?? []).find((r) => r.revision === requestedRevision);
    if (tracked) {
      gridFsFileId = tracked.gridFsFileId;
      publicId = tracked.cloudinaryPublicId ?? null;
    } else if (invoice.pdfFileId) {
      const info = await getPdfFileInfo(invoice.pdfFileId);
      const currentRev = Number((info?.metadata as { revision?: number } | undefined)?.revision ?? 1);
      if (currentRev === requestedRevision) {
        gridFsFileId = invoice.pdfFileId;
        publicId = invoice.pdfStorage?.publicId ?? null;
      } else {
        return fail(`PDF revision ${requestedRevision} was not found for this invoice.`, 404);
      }
    } else {
      return fail(`PDF revision ${requestedRevision} was not found for this invoice.`, 404);
    }
  } else {
    const trackedCurrent =
      invoice.pdfFileId &&
      (invoice.pdfRevisions ?? []).find((r) => String(r.gridFsFileId) === String(invoice.pdfFileId));
    if (trackedCurrent) servedRevision = trackedCurrent.revision;
  }

  if (!publicId && !gridFsFileId) {
    return fail(
      invoice.status === 'draft'
        ? 'This invoice is still a draft, so no PDF has been issued yet.'
        : 'No PDF is stored for this invoice.',
      404,
    );
  }

  let pdf: Buffer;
  let from: 'cloudinary' | 'gridfs';
  try {
    ({ pdf, from } = await readInvoicePdf({ publicId, gridFsFileId }));
  } catch {
    // Both stores were asked and neither produced the file. The invoice itself
    // is intact, so this is a storage fault, not a missing invoice.
    return fail('The stored PDF could not be retrieved. Please try again shortly.', 503);
  }

  /**
   * Last line of defence. Everything upstream validates, but this is the byte
   * that reaches the customer: if what came back is not a PDF, sending it with
   * a PDF label would produce exactly the "file will not open" report this
   * endpoint exists to prevent. Better a clear error than a broken download.
   */
  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return fail('The stored file is not a valid PDF, so it was not served.', 502);
  }

  // Named for what the invoice was issued as, not for its storage key: this is
  // the name that lands in the customer’s Downloads folder.
  const baseFilename = pdfDownloadFilename(invoiceNumberLabel(invoice));
  const filename =
    requestedRevision !== undefined
      ? baseFilename.replace(/\.pdf$/i, `-r${requestedRevision}.pdf`)
      : baseFilename;

  await recordAudit({
    action: 'invoice.pdf-download',
    user,
    invoiceId,
    metadata: {
      invoiceNumber: invoice.invoiceNumber,
      servedFrom: from,
      disposition,
      ...(servedRevision !== undefined ? { revision: servedRevision } : {}),
    },
  });

  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': String(pdf.length),
      // The filename carries the real invoice number, which is what makes a
      // folder of downloads navigable. Quoted, because it contains no spaces
      // but a quoted value is what every browser parses most reliably.
      'Content-Disposition': `${disposition}; filename="${filename}"`,
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
