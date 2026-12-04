import { route, ok } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { restoreInvoice } from '@/features/invoice/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * Put a deleted invoice back into the books.
 *
 * This is what makes deletion recoverable rather than final, and it is why
 * deleting an issued invoice is safe enough to offer as a button at all. The
 * document comes back with it: the database copy of the PDF was never removed.
 *
 * Superadmin only, same as deletion.
 */
export const POST = route(async (_request, ctx: Ctx) => {
  const user = await requirePermission('invoice:delete');
  const { id } = await ctx.params;
  objectId.parse(id);

  const invoice = await restoreInvoice(user, id);
  return ok({ ok: true, invoiceNumber: invoice.invoiceNumber });
});
