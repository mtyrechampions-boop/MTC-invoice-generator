import { route, parseQuery, ok, fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { z } from 'zod';
import { requirePermission } from '@/lib/permissions';
import { customerInvoices, customerFinancials } from '@/features/customer/queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});

/**
 * A customer's invoice history and their figures.
 *
 * Guarded by invoice:read-own as well as customer:read, because this is invoice
 * data reached by another route: a permission set that let someone see invoices
 * here but not on the history page would be a way around the invoice guard.
 */
export const GET = route(async (request, ctx: Ctx) => {
  await requirePermission('customer:read');
  await requirePermission('invoice:read-own');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Customer not found.', 404);

  const query = parseQuery(request, pageQuery);
  const [history, financials] = await Promise.all([
    customerInvoices(id, query),
    customerFinancials(id),
  ]);
  return ok({ ...history, financials });
});
