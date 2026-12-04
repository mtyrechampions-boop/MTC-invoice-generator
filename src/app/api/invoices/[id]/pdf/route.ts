import { NextResponse } from 'next/server';
import { route, ok, fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { loadPdf, storePdf, getPdfFileInfo } from '@/lib/gridfs';
import { generateInvoicePdf } from '@/lib/pdf';
import { invoiceToRenderModel } from '@/features/invoice/service';
import { recordAudit } from '@/lib/audit';
import { pdfFilename } from '@/lib/utils';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// PDF rendering launches Chromium, so a cold start needs real headroom.
// 60s is the ceiling on Vercel's Hobby plan -- a larger number is silently
// clamped, which makes the declaration misleading rather than generous. On a
// paid plan this can go up to 300.
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * Authenticated PDF download.
 *
 * GridFS files have no public URL: the only way to the bytes is through this
 * handler, which re-checks the session and permission on every request. The
 * response is explicitly marked private and no-store so a shared proxy or the
 * browser's disk cache cannot retain a customer's invoice.
 */
export const GET = route(async (request, ctx: Ctx) => {
  const user = await requirePermission('invoice:download');
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const invoice = await Invoice.findById(id);
  if (!invoice) return fail('Invoice not found.', 404);

  if (!invoice.pdfFileId) {
    return fail(
      invoice.status === 'draft'
        ? 'This invoice is still a draft, so no PDF has been issued yet.'
        : 'No PDF is stored for this invoice.',
      404,
    );
  }

  const info = await getPdfFileInfo(invoice.pdfFileId);
  if (!info) return fail('The stored PDF could not be found.', 404);

  const pdf = await loadPdf(invoice.pdfFileId);
  const filename = pdfFilename(invoice.invoiceNumber ?? 0);

  await recordAudit({
    action: 'invoice.pdf-download',
    user,
    invoiceId: id,
    metadata: { invoiceNumber: invoice.invoiceNumber },
  });

  const disposition = new URL(request.url).searchParams.get('inline') === '1'
    ? 'inline'
    : 'attachment';

  return new NextResponse(new Uint8Array(pdf), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': String(pdf.length),
      'Content-Disposition': `${disposition}; filename="${filename}"`,
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

/**
 * Regenerate the PDF for a finalised invoice.
 *
 * The previous file is deliberately left in GridFS: the revision counter goes up
 * and the invoice points at the new file, but the document that was already sent
 * to a customer is never destroyed.
 */
export const POST = route(async (_request, ctx: Ctx) => {
  const user = await requirePermission('invoice:void'); // superadmin-only capability
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const invoice = await Invoice.findById(id);
  if (!invoice) return fail('Invoice not found.', 404);
  if (invoice.status !== 'finalised') {
    return fail('Only a finalised invoice has a PDF to regenerate.', 409);
  }

  const previous = invoice.pdfFileId ? await getPdfFileInfo(invoice.pdfFileId) : null;
  const revision = Number((previous?.metadata as { revision?: number })?.revision ?? 1) + 1;

  const model = await invoiceToRenderModel(invoice);
  const pdf = await generateInvoicePdf(model);
  const fileId = await storePdf(pdfFilename(invoice.invoiceNumber ?? 0), pdf, {
    invoiceNumber: invoice.invoiceNumber ?? 0,
    invoiceId: id,
    generatedBy: user.id,
    generatedAt: new Date().toISOString(),
    calculationRuleId: invoice.calculationRuleId,
    calculationVersion: invoice.calculationVersion,
    revision,
  });

  invoice.set({ pdfFileId: fileId, pdfGeneratedAt: new Date(), updatedBy: user.id });
  await invoice.save();

  await recordAudit({
    action: 'invoice.pdf-regenerate',
    user,
    invoiceId: id,
    metadata: { invoiceNumber: invoice.invoiceNumber, revision },
  });

  return ok({ ok: true, revision });
});
