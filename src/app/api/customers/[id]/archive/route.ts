import { route, parseBody, ok, fail } from '@/lib/api';
import { objectId } from '@/lib/validation';
import { z } from 'zod';
import { requirePermission } from '@/lib/permissions';
import { setCustomerArchived } from '@/features/customer/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * Archive or restore a customer. Superadmin only, matching invoice:delete:
 * this is the action that takes a record out of everybody else's view.
 *
 * It does not touch the customer's invoices. They stay in the history and in
 * every total, because they are records of account and tidying a list is not a
 * reason to alter the books.
 */
export const POST = route(async (request, ctx: Ctx) => {
  const user = await requirePermission('customer:archive');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Customer not found.', 404);

  const { archived } = await parseBody(request, z.object({ archived: z.boolean() }));
  const customer = await setCustomerArchived(user, id, archived);
  return ok({ id: String(customer._id), isActive: customer.isActive });
});
