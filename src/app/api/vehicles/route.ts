import { route, parseBody, parseQuery, ok } from '@/lib/api';
import { vehicleSchema, vehicleQuerySchema } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { createVehicle } from '@/features/customer/service';
import { searchVehicles } from '@/features/customer/queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Search vehicles by registration, across customers.
 *
 * A registration can legitimately belong to more than one customer over time,
 * so every match is returned with its owner rather than one being chosen here.
 */
export const GET = route(async (request) => {
  await requirePermission('customer:read');
  const query = parseQuery(request, vehicleQuerySchema);
  return ok(await searchVehicles(query));
});

export const POST = route(async (request) => {
  const user = await requirePermission('customer:create');
  const input = await parseBody(request, vehicleSchema);
  const vehicle = await createVehicle(user, input);
  return ok({ id: String(vehicle._id), customerId: String(vehicle.customerId) }, 201);
});
