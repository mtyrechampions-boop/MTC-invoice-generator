import { route, parseBody, ok, fail } from '@/lib/api';
import { invoiceDraftSchema, objectId } from '@/lib/validation';
import { requirePermission, canEditDraft } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { updateDraft, deleteDraft, invoiceToRenderModel } from '@/features/invoice/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_request, ctx: Ctx) => {
  await requirePermission('invoice:read-own');
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const invoice = await Invoice.findById(id);
  if (!invoice) return fail('Invoice not found.', 404);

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

export const DELETE = route(async (_request, ctx: Ctx) => {
  const user = await requirePermission('invoice:delete-draft');
  const { id } = await ctx.params;
  objectId.parse(id);

  await connectToDatabase();
  const existing = await Invoice.findById(id).select('createdBy status').lean();
  if (!existing) return fail('Invoice not found.', 404);
  if (!canEditDraft(user, String(existing.createdBy))) {
    return fail('This draft belongs to another employee.', 403);
  }

  await deleteDraft(user, id);
  return ok({ ok: true });
});
