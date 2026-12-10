import { route, parseBody, ok, fail } from '@/lib/api';
import { customerSchema, objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Customer } from '@/models/Customer';
import { updateCustomer } from '@/features/customer/service';
import { customerFinancials, customerVehicles } from '@/features/customer/queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * One customer, with their vehicles and their figures.
 *
 * The id is validated as an ObjectId before it reaches a query: an unchecked
 * string handed to Mongoose is both a crash and, with a crafted value, a way to
 * probe the shape of a filter. A malformed id is simply "not found" here, which
 * is also all a caller is entitled to learn from it.
 *
 * Only the fields the page needs are returned. `createdBy`, `updatedBy` and the
 * internal mirrors are not among them.
 */
export const GET = route(async (_request, ctx: Ctx) => {
  await requirePermission('customer:read');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Customer not found.', 404);

  await connectToDatabase();
  const customer = await Customer.findById(id)
    .select('name phone email address notes isActive createdAt updatedAt')
    .lean();
  if (!customer) return fail('Customer not found.', 404);

  const [financials, vehicles] = await Promise.all([
    customerFinancials(id),
    customerVehicles(id, { includeArchived: true }),
  ]);

  return ok({
    customer: {
      id: String(customer._id),
      name: customer.name,
      phone: customer.phone,
      email: customer.email,
      address: customer.address,
      notes: customer.notes,
      isActive: customer.isActive,
      createdAt: customer.createdAt,
      updatedAt: customer.updatedAt,
    },
    financials,
    vehicles,
  });
});

export const PUT = route(async (request, ctx: Ctx) => {
  const user = await requirePermission('customer:update');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Customer not found.', 404);

  const input = await parseBody(request, customerSchema);
  const customer = await updateCustomer(user, id, input);
  return ok({ id: String(customer._id) });
});
