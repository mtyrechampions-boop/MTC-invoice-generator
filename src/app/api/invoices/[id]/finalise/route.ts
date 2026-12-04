import { route, parseBody, ok } from '@/lib/api';
import { invoiceFinaliseSchema, objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { finaliseInvoice } from '@/features/invoice/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// PDF rendering launches Chromium; allow generous headroom on a cold start.
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (request, ctx: Ctx) => {
  const user = await requirePermission('invoice:finalise');
  const { id } = await ctx.params;
  objectId.parse(id);

  const body = await parseBody(request, invoiceFinaliseSchema);
  const invoice = await finaliseInvoice(user, id, body, {
    allowOverpayment: body.allowOverpayment,
  });

  return ok({
    id: String(invoice._id),
    invoiceNumber: invoice.invoiceNumber,
    status: invoice.status,
  });
});
