import { route, parseBody, ok, fail } from '@/lib/api';
import { invoiceDraftSchema, objectId } from '@/lib/validation';
import {
  requirePermission, requireUser, userHas, canEditDraft, canReadInvoice,
} from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import {
  updateDraft, deleteDraft, softDeleteInvoice, invoiceToRenderModel,
} from '@/features/invoice/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_request, ctx: Ctx) => {
  const user = await requirePermission('invoice:read-own');
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const invoice = await Invoice.findById(id);
  if (!invoice) return fail('Invoice not found.', 404);

  /**
   * Holding invoice:read-own is permission to read an invoice, not to read THIS
   * one. The ownership rule lives in canReadInvoice; the refusal says nothing
   * about the invoice beyond the fact that this viewer may not have it.
   */
  if (!canReadInvoice(user, String(invoice.createdBy))) {
    return fail('This invoice belongs to another employee.', 403);
  }

  return ok({
    id: String(invoice._id),
    status: invoice.status,
    invoiceNumber: invoice.invoiceNumber,
    hasPdf: Boolean(invoice.pdfFileId),
    createdBy: String(invoice.createdBy),
    finalisedAt: invoice.finalisedAt,
    voidedAt: invoice.voidedAt,
    voidReason: invoice.voidReason,
    model: await invoiceToRenderModel(invoice),
  });
});

export const PUT = route(async (request, ctx: Ctx) => {
  const user = await requirePermission('invoice:update-draft');
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const existing = await Invoice.findById(id).select('createdBy status').lean();
  if (!existing) return fail('Invoice not found.', 404);
  if (!canEditDraft(user, String(existing.createdBy))) {
    return fail('This draft belongs to another employee.', 403);
  }

  const input = await parseBody(request, invoiceDraftSchema);
  const invoice = await updateDraft(user, id, input);
  return ok({ id: String(invoice._id) });
});

/**
 * Delete an invoice.
 *
 * Two different operations behind one verb, because they are the same intent on
 * two different kinds of thing:
 *
 *   draft     removed outright. It has no number and is not part of the
 *             invoice record, so there is nothing to preserve.
 *   issued    soft-deleted. The number was given to a customer, so the record
 *             and its audit trail stay and a superadmin can restore it.
 *
 * The permission differs to match: an employee may delete their own draft, but
 * only a superadmin may take an issued invoice out of the books.
 */
export const DELETE = route(async (request, ctx: Ctx) => {
  const user = await requireUser();
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const existing = await Invoice.findById(id).select('createdBy status deletedAt').lean();
  if (!existing) return fail('Invoice not found.', 404);

  if (existing.status === 'draft') {
    if (!userHas(user, 'invoice:delete-draft')) {
      return fail('You do not have permission to delete a draft.', 403);
    }
    if (!canEditDraft(user, String(existing.createdBy))) {
      return fail('This draft belongs to another employee.', 403);
    }
    await deleteDraft(user, id);
    return ok({ ok: true, deleted: 'draft' });
  }

  if (!userHas(user, 'invoice:delete')) {
    return fail('Only a superadmin can delete an issued invoice.', 403);
  }

  // A reason is optional here, unlike voiding: deletion keeps the record, so the
  // audit trail already says who and when.
  const body = await request
    .json()
    .catch(() => ({}) as Record<string, unknown>);
  const reason = typeof (body as { reason?: unknown }).reason === 'string'
    ? (body as { reason: string }).reason
    : undefined;

  await softDeleteInvoice(user, id, reason);
  return ok({ ok: true, deleted: 'invoice' });
});
