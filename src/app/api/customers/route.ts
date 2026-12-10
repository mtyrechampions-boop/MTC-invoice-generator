import { route, parseBody, parseQuery, ok } from '@/lib/api';
import { customerSchema, customerQuerySchema } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { createCustomer } from '@/features/customer/service';
import { listCustomers } from '@/features/customer/queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The customer directory.
 *
 * Paged and filtered in the database. The page size is capped by the schema, so
 * a caller cannot ask for the whole collection by putting a large number in the
 * query string, and the search term is escaped before it is ever used as a
 * pattern.
 */
export const GET = route(async (request) => {
  await requirePermission('customer:read');
  const query = parseQuery(request, customerQuerySchema);
  return ok(await listCustomers(query));
});

export const POST = route(async (request) => {
  const user = await requirePermission('customer:create');
  const input = await parseBody(request, customerSchema);
  const customer = await createCustomer(user, input);
  return ok({ id: String(customer._id) }, 201);
});
