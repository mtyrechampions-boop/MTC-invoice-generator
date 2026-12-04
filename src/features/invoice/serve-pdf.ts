import 'server-only';
import { NextResponse } from 'next/server';
import { fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { readInvoicePdf } from './pdf-storage';
import { recordAudit } from '@/lib/audit';
import { pdfFilename } from '@/lib/utils';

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

export async function serveStoredInvoicePdf(
  invoiceId: string,
  disposition: Disposition,
): Promise<NextResponse> {
  const user = await requirePermission('invoice:download');
  objectId.parse(invoiceId);

  await connectToDatabase();
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) return fail('Invoice not found.', 404);

  const publicId = invoice.pdfStorage?.publicId ?? null;
  if (!publicId && !invoice.pdfFileId) {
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
    ({ pdf, from } = await readInvoicePdf({ publicId, gridFsFileId: invoice.pdfFileId }));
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

  const filename = pdfFilename(invoice.invoiceNumber ?? 0);

  await recordAudit({
    action: 'invoice.pdf-download',
    user,
    invoiceId,
    metadata: { invoiceNumber: invoice.invoiceNumber, servedFrom: from, disposition },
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
