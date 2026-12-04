import { route, parseBody, ok } from '@/lib/api';
import { voidInvoiceSchema, objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { voidInvoice } from '@/features/invoice/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (request, ctx: Ctx) => {
  const user = await requirePermission('invoice:void');
  const { id } = await ctx.params;
  objectId.parse(id);
  const { reason } = await parseBody(request, voidInvoiceSchema);
  const invoice = await voidInvoice(user, id, reason);
  return ok({ id: String(invoice._id), status: invoice.status });
});
