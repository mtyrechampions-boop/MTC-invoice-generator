import { route, parseBody, ok, fail } from '@/lib/api';
import { vehicleUpdateSchema, objectId } from '@/lib/validation';
import { requirePermission } from '@/lib/permissions';
import { connectToDatabase } from '@/lib/db';
import { Vehicle } from '@/models/Vehicle';
import { Customer } from '@/models/Customer';
import { updateVehicle } from '@/features/customer/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_request, ctx: Ctx) => {
  await requirePermission('customer:read');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Vehicle not found.', 404);

  await connectToDatabase();
  const vehicle = await Vehicle.findById(id)
    .select('customerId registrationNumber vehicleModel colour archivedAt createdAt updatedAt')
    .lean();
  if (!vehicle) return fail('Vehicle not found.', 404);

  const owner = await Customer.findById(vehicle.customerId).select('name').lean();

  return ok({
    vehicle: {
      id: String(vehicle._id),
      customerId: String(vehicle.customerId),
      customerName: owner?.name ?? '',
      registrationNumber: vehicle.registrationNumber,
      vehicleModel: vehicle.vehicleModel,
      colour: vehicle.colour,
      archivedAt: vehicle.archivedAt,
    },
  });
});

/**
 * Edit a vehicle's own details.
 *
 * The body schema has no `customerId`, so a request cannot move a vehicle to
 * another customer even by sending one -- the field is not read. Moving a
 * vehicle would carry its whole invoice history to somebody who never had the
 * work done; a change of owner is recorded by archiving this record and adding
 * the vehicle under its new one.
 */
export const PUT = route(async (request, ctx: Ctx) => {
  const user = await requirePermission('customer:update');
  const { id } = await ctx.params;
  if (!objectId.safeParse(id).success) return fail('Vehicle not found.', 404);

  const input = await parseBody(request, vehicleUpdateSchema);
  const vehicle = await updateVehicle(user, id, input);
  return ok({ id: String(vehicle._id), customerId: String(vehicle.customerId) });
});
