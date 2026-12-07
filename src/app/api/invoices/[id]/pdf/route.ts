import { route, ok, fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { generateInvoicePdf } from '@/lib/pdf';
import { invoiceToRenderModel } from '@/features/invoice/service';
import { storeInvoicePdf, rollbackStoredPdf } from '@/features/invoice/pdf-storage';
import {
  appendPdfRevision,
  buildBaseRevisionsForRegeneration,
  DuplicatePdfRevisionError,
  toObjectIdOrNull,
} from '@/features/invoice/pdf-revisions';
import { serveStoredInvoicePdf, parseRevisionQueryParam } from '@/features/invoice/serve-pdf';
import { recordAudit } from '@/lib/audit';
import { assertProductionWritesAllowed } from '@/lib/write-guard';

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
  const url = new URL(request.url);
  const inline = url.searchParams.get('inline') === '1';
  const revision = parseRevisionQueryParam(request.url);
  return serveStoredInvoicePdf(id, inline ? 'inline' : 'attachment', revision);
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
 *
 * Governed by invoice:pdf-regenerate, which only a superadmin holds. Reading a
 * stored PDF is a different and much wider right (invoice:download), checked in
 * serveStoredInvoicePdf, so an employee can still download every invoice while
 * being unable to replace the document on one.
 */
class ConcurrentRegenerationError extends Error {
  readonly status = 409;
  constructor() {
    super('Another PDF regeneration completed before this request. Please reload and try again.');
    this.name = 'ConcurrentRegenerationError';
  }
}

export const POST = route(async (_request, ctx: Ctx) => {
  const user = await requirePermission('invoice:pdf-regenerate');
  assertProductionWritesAllowed('invoice:pdf-regenerate');
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const invoice = await Invoice.findById(id);
  if (!invoice) return fail('Invoice not found.', 404);
  if (invoice.status !== 'finalised') {
    return fail('Only a finalised invoice has a PDF to regenerate.', 409);
  }

  const expectedVersion = typeof invoice.__v === 'number' ? invoice.__v : null;
  const expectedPdfFileId = invoice.pdfFileId ?? null;

  const { baseRevisions, nextRevision: revision } = await buildBaseRevisionsForRegeneration(invoice);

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

  const generatedAt = new Date();
  let updatedRevisions;
  try {
    updatedRevisions = appendPdfRevision(baseRevisions, {
      revision,
      gridFsFileId: stored.gridFsFileId,
      cloudinaryPublicId: stored.cloudinary?.publicId ?? null,
      generatedAt,
      generatedBy: toObjectIdOrNull(user.id),
      invoiceId: invoice._id,
    });

    const versionFilter =
      expectedVersion === null
        ? { __v: { $exists: false } }
        : { __v: expectedVersion };

    const committed = await Invoice.findOneAndUpdate(
      {
        _id: id,
        status: 'finalised',
        pdfFileId: expectedPdfFileId,
        'pdfRevisions.revision': { $ne: revision },
        ...versionFilter,
      },
      {
        $set: {
          pdfFileId: stored.gridFsFileId,
          pdfGeneratedAt: generatedAt,
          pdfStorage: stored.cloudinary,
          pdfStorageError: stored.cloudinaryError,
          pdfRevisions: updatedRevisions,
          updatedBy: user.id,
        },
        $inc: { __v: 1 },
      },
      { new: true, runValidators: true },
    );

    if (!committed) {
      throw new ConcurrentRegenerationError();
    }
  } catch (err) {
    // Only roll back newly stored assets that are NOT referenced on the current
    // database invoice (protects a concurrent winner if it committed first).
    const latest = await Invoice.findById(id)
      .select('pdfStorage.publicId pdfRevisions.cloudinaryPublicId')
      .lean()
      .catch(() => null);
    const candidatePublicId = stored.cloudinary?.publicId ?? null;
    const publicIdInUse = Boolean(
      candidatePublicId &&
        latest &&
        (latest.pdfStorage?.publicId === candidatePublicId ||
          (latest.pdfRevisions ?? []).some((r) => r.cloudinaryPublicId === candidatePublicId)),
    );

    const safeToRollback = publicIdInUse ? { ...stored, cloudinary: null } : stored;
    const problems = await rollbackStoredPdf(safeToRollback);
    for (const problem of problems) {
      await recordAudit({
        action: 'invoice.pdf-cleanup-failed',
        user,
        invoiceId: id,
        metadata: { problem },
      }).catch(() => undefined);
    }
    if (err instanceof ConcurrentRegenerationError || err instanceof DuplicatePdfRevisionError) {
      return fail(err.message, 409);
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
      previousRevisionsCount: baseRevisions.length,
      totalRevisions: updatedRevisions.length,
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
