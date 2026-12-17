import { connectToDatabase } from '@/lib/db';
import { User } from '@/models/User';
import { Invoice } from '@/models/Invoice';
import { InvoiceCounter } from '@/models/InvoiceCounter';
import { CompanySettings } from '@/models/CompanySettings';
import { AuditLog } from '@/models/AuditLog';
import { Session } from '@/models/Session';
import { LoginAttempt } from '@/models/LoginAttempt';
import { Customer } from '@/models/Customer';
import { Vehicle } from '@/models/Vehicle';
import { EmailDelivery } from '@/models/EmailDelivery';
import { HistoricalInvoice } from '@/models/HistoricalInvoice';
import type { CalculationRuleId } from '@/features/calculations/engine';
import { InitialSetup } from '@/models/InitialSetup';
import { hashPassword } from '@/lib/auth';
import { resetRequestContext } from './stubs/next-headers';

export const TEST_PASSWORD = 'TestPassword123';

/** Wipe every collection and the cookie jar: each test starts from nothing. */
export async function resetDatabase(): Promise<void> {
  await connectToDatabase();
  await Promise.all([
    User.deleteMany({}),
    Invoice.deleteMany({}),
    InvoiceCounter.deleteMany({}),
    CompanySettings.deleteMany({}),
    AuditLog.deleteMany({}),
    Session.deleteMany({}),
    LoginAttempt.deleteMany({}),
    Customer.deleteMany({}),
    Vehicle.deleteMany({}),
    EmailDelivery.deleteMany({}),
    HistoricalInvoice.deleteMany({}),
    // The setup latch has to go too, or registration would stay closed for
    // every test after the first one that completes it.
    InitialSetup.deleteMany({}),
  ]);
  resetRequestContext();
}

export async function createTestUser(options?: {
  name?: string;
  email?: string;
  role?: 'superadmin' | 'employee';
  password?: string;
  isActive?: boolean;
  mustChangePassword?: boolean;
}) {
  await connectToDatabase();
  return User.create({
    name: options?.name ?? 'Test Employee',
    email: options?.email ?? 'employee@example.com',
    passwordHash: await hashPassword(options?.password ?? TEST_PASSWORD),
    role: options?.role ?? 'employee',
    isActive: options?.isActive ?? true,
    mustChangePassword: options?.mustChangePassword ?? false,
  });
}

/** Settings with the calculation rule confirmed, so invoices can be finalised. */
export async function confirmCalculationRule(
  // Taken from the engine, so a rule added there is usable here without
  // this list quietly falling behind it.
  ruleId: CalculationRuleId = 'gross-equals-value',
  vatRateBasisPoints = 2000,
): Promise<void> {
  await connectToDatabase();
  await CompanySettings.findOneAndUpdate(
    { singleton: 'company' },
    {
      $set: {
        calculationRuleId: ruleId,
        vatRateBasisPoints,
        calculationRuleConfirmed: true,
        calculationRuleConfirmedAt: new Date(),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}

/**
 * Put the calculation rule back into the unconfirmed state.
 *
 * The shipped default is now confirmed (the business stated the rule), so a test
 * of the finalisation gate has to ask for the unconfirmed state explicitly
 * rather than rely on a default. The gate itself is unchanged and still has to
 * work: an installation whose settings say the rule is unconfirmed must not be
 * able to issue invoices.
 */
export async function unconfirmCalculationRule(): Promise<void> {
  await connectToDatabase();
  await CompanySettings.findOneAndUpdate(
    { singleton: 'company' },
    {
      $set: {
        calculationRuleConfirmed: false,
        calculationRuleConfirmedAt: null,
        calculationRuleConfirmedBy: null,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}

/** A JSON Request shaped like the one a browser would send. */
export function jsonRequest(
  url: string,
  body?: unknown,
  method = 'POST',
): Request {
  return new Request(`http://localhost:3000${url}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function getRequest(url: string): Request {
  return new Request(`http://localhost:3000${url}`, { method: 'GET' });
}

/** Route context for a dynamic segment, matching Next 15's promise-based params. */
export function ctx<T extends Record<string, string>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

export async function readJson<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/** A minimal valid draft payload. */
export function draftPayload(overrides?: Record<string, unknown>) {
  return {
    invoiceDate: '2026-12-03',
    vehicle: { registrationNumber: 'AB12 CDE', vehicleModel: 'Ford Transit', colour: 'White' },
    customer: { name: 'A Customer Ltd.', address: '1 Example Street\nAldershot\nGU11 1AA' },
    items: [
      { partNumber: 'TYRE-205', description: '205/55R16 Budget tyre', quantity: '4', price: '55.00' },
      { partNumber: '', description: 'Mobile fitting', quantity: '1', price: '20.00' },
    ],
    amountPaid: '0',
    ...overrides,
  };
}
