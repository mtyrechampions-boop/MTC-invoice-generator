import { route, parseBody, ok } from '@/lib/api';
import { invoiceFinaliseSchema, objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { finaliseInvoice } from '@/features/invoice/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// PDF rendering launches Chromium, so a cold start needs real headroom.
// 60s is the ceiling on Vercel's Hobby plan -- a larger number is silently
// clamped, which makes the declaration misleading rather than generous. On a
// paid plan this can go up to 300.
export const maxDuration = 60;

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
    invoiceNumberFormatted: invoice.invoiceNumberFormatted ?? null,
    status: invoice.status,
  });
});
