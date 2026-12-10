/**
 * Customer and vehicle records.
 *
 * The module exists so details can be reused, so these tests are mostly about
 * finding things again: that a customer can be found by any of the three things
 * a person actually remembers -- a name, a phone number, a registration -- and
 * that the matching survives the way people really write those down.
 *
 * The other half is about the boundaries. A vehicle belongs to exactly one
 * customer, an id from outside is never trusted, and the permissions are the
 * application's existing ones rather than a second set invented here.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  resetDatabase,
  createTestUser,
  jsonRequest,
  getRequest,
  ctx,
  readJson,
} from './helpers';
import { createSession } from '@/lib/auth';
import { Customer } from '@/models/Customer';
import { Vehicle } from '@/models/Vehicle';

import { GET as listCustomers, POST as createCustomer } from '@/app/api/customers/route';
import { GET as getCustomer, PUT as updateCustomer } from '@/app/api/customers/[id]/route';
import { POST as archiveCustomer } from '@/app/api/customers/[id]/archive/route';
import { GET as customerVehiclesRoute } from '@/app/api/customers/[id]/vehicles/route';
import { GET as searchVehiclesRoute, POST as createVehicleRoute } from '@/app/api/vehicles/route';
import { GET as getVehicle, PUT as updateVehicleRoute } from '@/app/api/vehicles/[id]/route';

beforeEach(async () => {
  await resetDatabase();
});

async function signIn(role: 'superadmin' | 'employee' = 'superadmin', email?: string) {
  const user = await createTestUser({ role, email: email ?? `${role}@example.com` });
  await createSession(String(user._id));
  return user;
}

async function makeCustomer(overrides: Record<string, unknown> = {}) {
  const res = await createCustomer(
    jsonRequest('/api/customers', {
      name: 'Alice Baker',
      phone: '07700 900123',
      email: 'alice@example.com',
      address: '1 High Street',
      notes: '',
      ...overrides,
    }),
  );
  expect(res.status).toBe(201);
  const { id } = await readJson<{ id: string }>(res);
  return id;
}

async function makeVehicle(customerId: string, overrides: Record<string, unknown> = {}) {
  const res = await createVehicleRoute(
    jsonRequest('/api/vehicles', {
      customerId,
      registrationNumber: 'AB12 CDE',
      vehicleModel: 'Ford Transit',
      colour: 'White',
      ...overrides,
    }),
  );
  return res;
}

describe('creating and editing a customer', () => {
  it('stores the record and normalises what it will be searched by', async () => {
    await signIn();
    const id = await makeCustomer();

    const doc = await Customer.findById(id).lean();
    expect(doc!.name).toBe('Alice Baker');
    // The number is kept exactly as typed, because that is how its owner reads
    // it back; the digits-only mirror is what matching uses.
    expect(doc!.phone).toBe('07700 900123');
    expect(doc!.searchPhone).toBe('07700900123');
    expect(doc!.searchName).toBe('alice baker');
    expect(doc!.isActive).toBe(true);
  });

  it('keeps the search mirrors in step when the record is edited', async () => {
    await signIn();
    const id = await makeCustomer();

    const res = await updateCustomer(
      jsonRequest(
        `/api/customers/${id}`,
        { name: 'Alice Carter', phone: '+44 7700 900999', email: '', address: '', notes: '' },
        'PUT',
      ),
      ctx({ id }),
    );
    expect(res.status).toBe(200);

    const doc = await Customer.findById(id).lean();
    expect(doc!.searchName).toBe('alice carter');
    expect(doc!.searchPhone).toBe('447700900999');
  });

  it('refuses a customer with no name, and says which field', async () => {
    await signIn();
    const res = await createCustomer(jsonRequest('/api/customers', { name: '   ', phone: '' }));
    // 422 with a field map, the convention every other write route in this
    // application already uses for a body that fails its schema.
    expect(res.status).toBe(422);
    const body = await readJson<{ fields?: Record<string, string> }>(res);
    expect(body.fields?.name).toBeTruthy();
  });

  it('refuses a phone number that is not one, and an e-mail that is not one', async () => {
    await signIn();

    const badPhone = await createCustomer(
      jsonRequest('/api/customers', { name: 'X', phone: 'ring me' }),
    );
    expect(badPhone.status).toBe(422);

    const badEmail = await createCustomer(
      jsonRequest('/api/customers', { name: 'X', email: 'not-an-email' }),
    );
    expect(badEmail.status).toBe(422);
  });

  it('accepts a customer with a name and nothing else', async () => {
    // The invoice workflow does not require contact details, so neither does a
    // record created from it.
    await signIn();
    const res = await createCustomer(jsonRequest('/api/customers', { name: 'Cash Customer' }));
    expect(res.status).toBe(201);
  });
});

describe('finding a customer', () => {
  beforeEach(async () => {
    await signIn();
    const alice = await makeCustomer({ name: 'Alice Baker', phone: '07700 900123' });
    await makeVehicle(alice, { registrationNumber: 'AB12 CDE' });
    await makeCustomer({ name: 'Bob Stone', phone: '01204 555999', email: 'bob@example.com' });
  });

  it('matches part of a name, whatever the case', async () => {
    const res = await listCustomers(getRequest('/api/customers?search=BAK'));
    const body = await readJson<{ rows: Array<{ name: string }> }>(res);
    expect(body.rows.map((r) => r.name)).toEqual(['Alice Baker']);
  });

  it('matches a phone number however it was spaced', async () => {
    // Stored as "07700 900123"; searched without the space.
    const res = await listCustomers(getRequest('/api/customers?search=07700900'));
    const body = await readJson<{ rows: Array<{ name: string }> }>(res);
    expect(body.rows.map((r) => r.name)).toEqual(['Alice Baker']);
  });

  it('matches a registration, and returns the customer who owns it', async () => {
    const res = await listCustomers(getRequest('/api/customers?search=ab12cde'));
    const body = await readJson<{ rows: Array<{ name: string }> }>(res);
    expect(body.rows.map((r) => r.name)).toEqual(['Alice Baker']);
  });

  it('matches a registration typed with its usual space', async () => {
    const res = await listCustomers(getRequest('/api/customers?search=AB12%20CDE'));
    const body = await readJson<{ rows: Array<{ name: string }> }>(res);
    expect(body.rows.map((r) => r.name)).toEqual(['Alice Baker']);
  });

  it('returns nobody for a term that matches nobody', async () => {
    const res = await listCustomers(getRequest('/api/customers?search=zzzzz'));
    const body = await readJson<{ rows: unknown[] }>(res);
    expect(body.rows).toEqual([]);
  });

  it('treats a search term as text, never as a pattern', async () => {
    // An unescaped '.*' would match everybody.
    const res = await listCustomers(getRequest('/api/customers?search=.*'));
    const body = await readJson<{ rows: unknown[] }>(res);
    expect(body.rows).toEqual([]);
  });

  it('pages, and caps the page size whatever the caller asks for', async () => {
    for (let i = 0; i < 7; i += 1) await makeCustomer({ name: `Bulk ${i}`, phone: '' });

    const first = await listCustomers(getRequest('/api/customers?pageSize=5&page=1'));
    const one = await readJson<{ rows: unknown[]; total: number; pageCount: number }>(first);
    expect(one.rows).toHaveLength(5);
    expect(one.total).toBe(9);
    expect(one.pageCount).toBe(2);

    const second = await listCustomers(getRequest('/api/customers?pageSize=5&page=2'));
    const two = await readJson<{ rows: unknown[] }>(second);
    expect(two.rows).toHaveLength(4);

    /**
     * The whole collection cannot be requested in one go. A page size beyond
     * the schema's ceiling is refused outright rather than quietly clamped, so
     * a caller is told their request was not honoured instead of believing they
     * hold every customer.
     */
    const huge = await listCustomers(getRequest('/api/customers?pageSize=10000'));
    expect(huge.status).toBe(422);
  });

  it('hides archived customers unless they are asked for', async () => {
    const res = await listCustomers(getRequest('/api/customers?search=Stone'));
    const { rows } = await readJson<{ rows: Array<{ id: string }> }>(res);
    const id = rows[0]!.id;

    const archived = await archiveCustomer(
      jsonRequest(`/api/customers/${id}/archive`, { archived: true }),
      ctx({ id }),
    );
    expect(archived.status).toBe(200);

    const after = await listCustomers(getRequest('/api/customers?search=Stone'));
    expect((await readJson<{ rows: unknown[] }>(after)).rows).toEqual([]);

    const including = await listCustomers(
      getRequest('/api/customers?search=Stone&includeArchived=true'),
    );
    expect((await readJson<{ rows: unknown[] }>(including)).rows).toHaveLength(1);
  });
});

describe('vehicles', () => {
  it('records several vehicles against one customer', async () => {
    await signIn();
    const customerId = await makeCustomer();
    expect((await makeVehicle(customerId, { registrationNumber: 'AB12 CDE' })).status).toBe(201);
    expect((await makeVehicle(customerId, { registrationNumber: 'XY99 ZZZ' })).status).toBe(201);

    const res = await customerVehiclesRoute(
      getRequest(`/api/customers/${customerId}/vehicles`),
      ctx({ id: customerId }),
    );
    const body = await readJson<{ vehicles: Array<{ registrationNumber: string }> }>(res);
    expect(body.vehicles.map((v) => v.registrationNumber).sort()).toEqual(['AB12 CDE', 'XY99 ZZZ']);
  });

  it('refuses the same registration twice for one customer, however it is spaced', async () => {
    await signIn();
    const customerId = await makeCustomer();
    expect((await makeVehicle(customerId, { registrationNumber: 'AB12 CDE' })).status).toBe(201);

    const again = await makeVehicle(customerId, { registrationNumber: 'ab12cde' });
    expect(again.status).toBe(409);
  });

  it('allows the same registration under a different customer, because vehicles change hands', async () => {
    await signIn();
    const first = await makeCustomer({ name: 'First Owner' });
    const second = await makeCustomer({ name: 'Second Owner' });

    expect((await makeVehicle(first, { registrationNumber: 'AB12 CDE' })).status).toBe(201);
    expect((await makeVehicle(second, { registrationNumber: 'AB12 CDE' })).status).toBe(201);

    // And a search finds both, each with its owner, rather than picking one.
    const res = await searchVehiclesRoute(getRequest('/api/vehicles?search=AB12CDE'));
    const body = await readJson<{ rows: Array<{ customerName: string }> }>(res);
    expect(body.rows.map((r) => r.customerName).sort()).toEqual(['First Owner', 'Second Owner']);
  });

  it('allows several vehicles with no registration recorded at all', async () => {
    // The partial index must not collide them all on the empty string.
    await signIn();
    const customerId = await makeCustomer();
    expect((await makeVehicle(customerId, { registrationNumber: '' })).status).toBe(201);
    expect((await makeVehicle(customerId, { registrationNumber: '' })).status).toBe(201);
  });

  it('refuses a vehicle for a customer that does not exist', async () => {
    await signIn();
    const res = await makeVehicle('507f1f77bcf86cd799439011');
    expect(res.status).toBe(404);
  });

  it('refuses a vehicle whose customer id is not an id at all', async () => {
    await signIn();
    const res = await makeVehicle('not-an-object-id');
    expect(res.status).toBe(422);
  });

  it('cannot be moved to another customer by sending one', async () => {
    /**
     * The guard that matters. Moving a vehicle would carry its invoice history
     * to somebody who never had the work done, so the edit schema has no
     * customerId and the field is simply not read.
     */
    await signIn();
    const owner = await makeCustomer({ name: 'Rightful Owner' });
    const other = await makeCustomer({ name: 'Somebody Else' });
    const created = await makeVehicle(owner);
    const { id } = await readJson<{ id: string }>(created);

    const res = await updateVehicleRoute(
      jsonRequest(
        `/api/vehicles/${id}`,
        { customerId: other, registrationNumber: 'AB12 CDE', vehicleModel: 'Ford', colour: 'Red' },
        'PUT',
      ),
      ctx({ id }),
    );
    expect(res.status).toBe(200);

    const doc = await Vehicle.findById(id).lean();
    expect(String(doc!.customerId)).toBe(owner);
    expect(String(doc!.customerId)).not.toBe(other);
  });

  it('keeps the registration mirror in step when edited', async () => {
    await signIn();
    const customerId = await makeCustomer();
    const created = await makeVehicle(customerId, { registrationNumber: 'AB12 CDE' });
    const { id } = await readJson<{ id: string }>(created);

    await updateVehicleRoute(
      jsonRequest(
        `/api/vehicles/${id}`,
        { registrationNumber: 'zz99 yyy', vehicleModel: '', colour: '' },
        'PUT',
      ),
      ctx({ id }),
    );

    const doc = await Vehicle.findById(id).lean();
    expect(doc!.registrationNormalised).toBe('ZZ99YYY');
  });

  it('reads back one vehicle with the customer it belongs to', async () => {
    await signIn();
    const customerId = await makeCustomer({ name: 'Alice Baker' });
    const created = await makeVehicle(customerId);
    const { id } = await readJson<{ id: string }>(created);

    const res = await getVehicle(getRequest(`/api/vehicles/${id}`), ctx({ id }));
    const body = await readJson<{ vehicle: { customerName: string; customerId: string } }>(res);
    expect(body.vehicle.customerName).toBe('Alice Baker');
    expect(body.vehicle.customerId).toBe(customerId);
  });
});

describe('access control', () => {
  it('refuses an anonymous caller everywhere', async () => {
    const list = await listCustomers(getRequest('/api/customers'));
    expect(list.status).toBe(401);

    const create = await createCustomer(jsonRequest('/api/customers', { name: 'X' }));
    expect(create.status).toBe(401);

    const vehicles = await searchVehiclesRoute(getRequest('/api/vehicles'));
    expect(vehicles.status).toBe(401);
  });

  it('lets an employee read and create, because they prepare the invoices', async () => {
    await signIn('employee');
    expect((await listCustomers(getRequest('/api/customers'))).status).toBe(200);

    const created = await createCustomer(jsonRequest('/api/customers', { name: 'Employee Made' }));
    expect(created.status).toBe(201);
  });

  it('does not let an employee archive a customer', async () => {
    const superadmin = await createTestUser({ role: 'superadmin', email: 'boss@example.com' });
    await createSession(String(superadmin._id));
    const id = await makeCustomer();

    const employee = await createTestUser({ role: 'employee', email: 'staff@example.com' });
    await createSession(String(employee._id));

    const res = await archiveCustomer(
      jsonRequest(`/api/customers/${id}/archive`, { archived: true }),
      ctx({ id }),
    );
    expect(res.status).toBe(403);
  });

  it('treats a malformed id as not found rather than crashing on it', async () => {
    await signIn();
    for (const bad of ['not-an-id', '../../etc', '%24ne']) {
      const res = await getCustomer(getRequest(`/api/customers/${bad}`), ctx({ id: bad }));
      expect(res.status).toBe(404);
    }
  });

  it('does not return internal fields with a customer', async () => {
    await signIn();
    const id = await makeCustomer();
    const res = await getCustomer(getRequest(`/api/customers/${id}`), ctx({ id }));
    const body = await readJson<{ customer: Record<string, unknown> }>(res);

    for (const hidden of ['searchName', 'searchPhone', 'createdBy', 'updatedBy', '__v']) {
      expect(body.customer).not.toHaveProperty(hidden);
    }
  });
});
