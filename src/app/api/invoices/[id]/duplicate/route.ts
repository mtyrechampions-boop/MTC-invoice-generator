import { route, ok } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { duplicateInvoice } from '@/features/invoice/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (_request, ctx: Ctx) => {
  const user = await requirePermission('invoice:duplicate');
  const { id } = await ctx.params;
  objectId.parse(id);
  const copy = await duplicateInvoice(user, id);
  return ok({ id: String(copy._id) }, 201);
});
