import 'server-only';
import { connectToDatabase } from '@/lib/db';
import { Customer, type CustomerDoc } from '@/models/Customer';
import { Vehicle, type VehicleDoc } from '@/models/Vehicle';
import { recordAudit } from '@/lib/audit';
import { assertProductionWritesAllowed } from '@/lib/write-guard';
import type { SessionUser } from '@/lib/auth';
import type { CustomerInput, VehicleInput } from '@/lib/validation';

/**
 * Writes to the customer and vehicle records.
 *
 * Two rules run through all of it.
 *
 * Every write goes through `save()` rather than `findOneAndUpdate`, because the
 * normalised search mirrors are maintained by a `pre('save')` hook. An update
 * that bypassed the document would leave `searchName` or
 * `registrationNormalised` describing the previous value, and the record would
 * quietly stop being findable by the thing it was just renamed to. The same
 * device, and the same hazard, as the invoice's own search mirrors.
 *
 * Nothing here ever touches an invoice. Editing a customer does not reach into
 * the invoices that were prepared from it: those hold their own copy of the
 * details and are, once issued, immutable. That is the whole basis on which
 * this module can be added to a live system.
 */

export class CustomerServiceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409,
  ) {
    super(message);
  }
}

/** Mongo's duplicate-key error, whatever driver version raised it. */
function isDuplicateKey(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as { code: unknown }).code === 11000);
}

export async function createCustomer(user: SessionUser, input: CustomerInput) {
  assertProductionWritesAllowed('customer:create');
  await connectToDatabase();

  const customer = await Customer.create({
    name: input.name,
    phone: input.phone,
    email: input.email,
    address: input.address,
    notes: input.notes,
    isActive: true,
    createdBy: user.id,
    updatedBy: user.id,
  });

  await recordAudit({
    action: 'customer.create',
    user,
    metadata: { customerId: String(customer._id), name: customer.name },
  });
  return customer;
}

export async function updateCustomer(user: SessionUser, customerId: string, input: CustomerInput) {
  assertProductionWritesAllowed('customer:update');
  await connectToDatabase();

  const customer = await Customer.findById(customerId);
  if (!customer) throw new CustomerServiceError('Customer not found.', 404);

  customer.set({
    name: input.name,
    phone: input.phone,
    email: input.email,
    address: input.address,
    notes: input.notes,
    updatedBy: user.id,
  });
  await customer.save();

  await recordAudit({
    action: 'customer.update',
    user,
    metadata: { customerId: String(customer._id) },
  });
  return customer;
}

/**
 * Archive or restore a customer.
 *
 * Archiving hides the record from the directory by default. It does not touch
 * the customer's invoices, which remain in the history and in every financial
 * figure exactly as before -- they are records of account, and a tidy-up in a
 * customer list is not a reason to alter the books.
 */
export async function setCustomerArchived(
  user: SessionUser,
  customerId: string,
  archived: boolean,
) {
  assertProductionWritesAllowed('customer:archive');
  await connectToDatabase();

  const customer = await Customer.findById(customerId);
  if (!customer) throw new CustomerServiceError('Customer not found.', 404);

  customer.set({ isActive: !archived, updatedBy: user.id });
  await customer.save();

  await recordAudit({
    action: archived ? 'customer.archive' : 'customer.restore',
    user,
    metadata: { customerId: String(customer._id) },
  });
  return customer;
}

export async function createVehicle(user: SessionUser, input: VehicleInput) {
  assertProductionWritesAllowed('vehicle:create');
  await connectToDatabase();

  const customer = await Customer.findById(input.customerId).select('_id').lean();
  if (!customer) throw new CustomerServiceError('That customer does not exist.', 404);

  try {
    const vehicle = await Vehicle.create({
      customerId: input.customerId,
      registrationNumber: input.registrationNumber,
      vehicleModel: input.vehicleModel,
      colour: input.colour,
      createdBy: user.id,
      updatedBy: user.id,
    });

    await recordAudit({
      action: 'vehicle.create',
      user,
      metadata: {
        vehicleId: String(vehicle._id),
        customerId: String(vehicle.customerId),
        registration: vehicle.registrationNormalised,
      },
    });
    return vehicle;
  } catch (err) {
    if (isDuplicateKey(err)) {
      throw new CustomerServiceError(
        'That registration is already recorded against this customer.',
        409,
      );
    }
    throw err;
  }
}

/**
 * Edit a vehicle's own details.
 *
 * `customerId` is not editable, and that is deliberate rather than an omission.
 * Moving a vehicle to another customer would move its entire invoice history
 * with it, attributing work to somebody who never had it done -- and it is
 * exactly what an impatient user would reach for when a van changes hands.
 * Record the change the way it actually happened instead: archive this one and
 * add the vehicle under its new owner, so each customer keeps the history they
 * really generated.
 */
export async function updateVehicle(
  user: SessionUser,
  vehicleId: string,
  input: Omit<VehicleInput, 'customerId'>,
) {
  assertProductionWritesAllowed('vehicle:update');
  await connectToDatabase();

  const vehicle = await Vehicle.findById(vehicleId);
  if (!vehicle) throw new CustomerServiceError('Vehicle not found.', 404);

  vehicle.set({
    registrationNumber: input.registrationNumber,
    vehicleModel: input.vehicleModel,
    colour: input.colour,
    updatedBy: user.id,
  });

  try {
    await vehicle.save();
  } catch (err) {
    if (isDuplicateKey(err)) {
      throw new CustomerServiceError(
        'That registration is already recorded against this customer.',
        409,
      );
    }
    throw err;
  }

  await recordAudit({
    action: 'vehicle.update',
    user,
    metadata: { vehicleId: String(vehicle._id), customerId: String(vehicle.customerId) },
  });
  return vehicle;
}

export async function setVehicleArchived(user: SessionUser, vehicleId: string, archived: boolean) {
  assertProductionWritesAllowed('vehicle:archive');
  await connectToDatabase();

  const vehicle = await Vehicle.findById(vehicleId);
  if (!vehicle) throw new CustomerServiceError('Vehicle not found.', 404);

  vehicle.set({ archivedAt: archived ? new Date() : null, updatedBy: user.id });
  await vehicle.save();

  await recordAudit({
    action: 'vehicle.archive',
    user,
    metadata: { vehicleId: String(vehicle._id), archived },
  });
  return vehicle;
}

/**
 * Does this vehicle belong to this customer?
 *
 * The check that stops an invoice, or a request with a hand-edited body, from
 * pairing one customer's name with another customer's van. Called wherever the
 * two ids arrive together from outside.
 */
export function vehicleBelongsTo(vehicle: Pick<VehicleDoc, 'customerId'>, customerId: string) {
  return String(vehicle.customerId) === String(customerId);
}

export type { CustomerDoc, VehicleDoc };
