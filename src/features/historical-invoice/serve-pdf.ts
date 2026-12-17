import 'server-only';
import { NextResponse } from 'next/server';
import { fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { HistoricalInvoice } from '@/models/HistoricalInvoice';
import { loadHistoricalPdf } from '@/lib/gridfs';
import { recordAudit } from '@/lib/audit';
import type { Disposition } from '@/features/invoice/serve-pdf';
import { sanitiseOriginalFilename } from './pdf-validate';

export async function serveHistoricalInvoicePdf(
  historicalInvoiceId: string,
  disposition: Disposition,
): Promise<NextResponse> {
  const user = await requirePermission('historical-invoice:download');
  objectId.parse(historicalInvoiceId);

  await connectToDatabase();
  const doc = await HistoricalInvoice.findById(historicalInvoiceId);
  if (!doc) {
    return fail('Historical invoice not found.', 404);
  }

  let pdf: Buffer;
  try {
    pdf = await loadHistoricalPdf(doc.gridFsFileId);
  } catch {
    return fail('The stored historical PDF could not be retrieved. Please try again shortly.', 503);
  }

  if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return fail('The stored file is not a valid PDF, so it was not served.', 502);
  }

  const downloadName = sanitiseOriginalFilename(doc.originalFilename || 'historical-invoice.pdf');

  await recordAudit({
    action: 'historical-invoice.pdf-download',
    user,
    metadata: {
      historicalInvoiceId,
      invoiceNumber: doc.invoiceNumber,
      disposition,
      fileHash: doc.fileHash,
    },
  });

  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': String(pdf.length),
      'Content-Disposition': `${disposition}; filename="${downloadName}"`,
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
