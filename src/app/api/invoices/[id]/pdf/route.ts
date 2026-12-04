import { route, ok, fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { getPdfFileInfo } from '@/lib/gridfs';
import { generateInvoicePdf } from '@/lib/pdf';
import { invoiceToRenderModel } from '@/features/invoice/service';
import { storeInvoicePdf, rollbackStoredPdf } from '@/features/invoice/pdf-storage';
import { serveStoredInvoicePdf } from '@/features/invoice/serve-pdf';
import { recordAudit } from '@/lib/audit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// PDF rendering launches Chromium, so a cold start needs real headroom.
// 60s is the ceiling on Vercel's Hobby plan -- a larger number is silently
// clamped, which makes the declaration misleading rather than generous. On a
// paid plan this can go up to 300.
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * View or download the stored invoice PDF.
 *
 * `?inline=1` serves it for viewing in the browser; anything else serves it as a
 * download. `/api/invoices/[id]/download` is the same thing with the attachment
 * disposition fixed, for links and buttons.
 *
 * The browser is never given a storage URL of any kind — not a database id, and
 * not a Cloudinary link — because a URL that works without a session can be
 * forwarded, logged by a proxy or pasted into a ticket. The bytes are fetched
 * server-side and streamed through this handler, which re-checks the session and
 * permission on every request.
 *
 * Nothing is rendered here. An issued invoice is a fixed document that has been
 * sent to someone; re-rendering it on download would risk handing out a second,
 * subtly different copy under the same invoice number.
 */
export const GET = route(async (request, ctx: Ctx) => {
  const { id } = await ctx.params;
  const inline = new URL(request.url).searchParams.get('inline') === '1';
  return serveStoredInvoicePdf(id, inline ? 'inline' : 'attachment');
});

/**
 * Regenerate the PDF for a finalised invoice.
 *
 * The previous file is deliberately kept in both stores: the revision counter
 * goes up and the invoice points at the new PDF, but the document that was
 * already sent to a customer is never destroyed or overwritten. That is why a
 * regenerated PDF gets its own Cloudinary public id rather than replacing the
 * old asset -- so a failed regeneration cannot leave the invoice pointing at a
 * half-written file, and the superseded copy is still there to produce.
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

  // compress -> validate -> store -> upload -> verify, before the invoice is
  // touched at all.
  const stored = await storeInvoicePdf(pdf, {
    invoiceId: id,
    invoiceNumber: invoice.invoiceNumber ?? 0,
    generatedBy: user.id,
    calculationRuleId: invoice.calculationRuleId,
    calculationVersion: invoice.calculationVersion,
    revision,
  });

  try {
    invoice.set({
      pdfFileId: stored.gridFsFileId,
      pdfGeneratedAt: new Date(),
      pdfStorage: stored.cloudinary,
      pdfStorageError: stored.cloudinaryError,
      updatedBy: user.id,
    });
    await invoice.save();
  } catch (err) {
    // The new PDF is uploaded but nothing references it. Take it back out, or
    // the storage account accumulates files no invoice points at. The previous
    // revision is untouched, so the invoice still downloads as it did before.
    const problems = await rollbackStoredPdf(stored);
    for (const problem of problems) {
      await recordAudit({
        action: 'invoice.pdf-cleanup-failed',
        user,
        invoiceId: id,
        metadata: { problem },
      }).catch(() => undefined);
    }
    throw err;
  }

  await recordAudit({
    action: 'invoice.pdf-regenerate',
    user,
    invoiceId: id,
    metadata: {
      invoiceNumber: invoice.invoiceNumber,
      revision,
      compression: stored.compressionStatus,
      storedBytes: stored.storedSize,
    },
  });

  return ok({
    ok: true,
    revision,
    compression: {
      status: stored.compressionStatus,
      detail: stored.compressionDetail,
      originalSize: stored.originalSize,
      storedSize: stored.storedSize,
    },
    cloudinary: stored.cloudinary ? { publicId: stored.cloudinary.publicId } : null,
    cloudinaryError: stored.cloudinaryError,
  });
});
