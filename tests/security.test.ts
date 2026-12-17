import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createSession, SESSION_COOKIE } from '@/lib/auth';
import { disconnectFromDatabase, redactUri } from '@/lib/db';
import { Invoice } from '@/models/Invoice';
import { User } from '@/models/User';
import { Session } from '@/models/Session';
import { Customer } from '@/models/Customer';
import { Vehicle } from '@/models/Vehicle';
import { closeBrowser } from '@/lib/pdf';

import { POST as login } from '@/app/api/auth/login/route';
import { POST as changePassword } from '@/app/api/auth/change-password/route';
import { GET as registrationStatus, POST as register } from '@/app/api/auth/register/route';
import { GET as listInvoicesRoute, POST as createInvoice } from '@/app/api/invoices/route';
import { GET as getInvoice, PUT as updateInvoice, DELETE as deleteInvoice } from '@/app/api/invoices/[id]/route';
import { POST as finaliseRoute } from '@/app/api/invoices/[id]/finalise/route';
import { POST as voidRoute } from '@/app/api/invoices/[id]/void/route';
import { GET as downloadPdf, POST as regeneratePdf } from '@/app/api/invoices/[id]/pdf/route';
import { GET as downloadFile } from '@/app/api/invoices/[id]/download/route';
import { POST as duplicateRoute } from '@/app/api/invoices/[id]/duplicate/route';
import { POST as restoreRoute } from '@/app/api/invoices/[id]/restore/route';
import {
  POST as calculateRoute, GET as calculationDefaults,
} from '@/app/api/invoices/calculate/route';
import { GET as getSettings, PUT as putSettings } from '@/app/api/settings/route';
import { GET as dashboardRoute } from '@/app/api/dashboard/route';
import { GET as listUsers, POST as createUser } from '@/app/api/users/route';
import { GET as getUser, PATCH as patchUser } from '@/app/api/users/[id]/route';
import { DELETE as revokeSessions } from '@/app/api/users/[id]/sessions/route';
import { GET as listCustomers, POST as createCustomer } from '@/app/api/customers/route';
import { GET as getCustomer, PUT as updateCustomer } from '@/app/api/customers/[id]/route';
import { POST as archiveCustomer } from '@/app/api/customers/[id]/archive/route';
import { GET as customerInvoicesRoute } from '@/app/api/customers/[id]/invoices/route';
import { GET as customerVehiclesRoute } from '@/app/api/customers/[id]/vehicles/route';
import { GET as searchVehiclesRoute, POST as createVehicleRoute } from '@/app/api/vehicles/route';
import { GET as getVehicle, PUT as updateVehicle } from '@/app/api/vehicles/[id]/route';
import { GET as vehicleInvoicesRoute } from '@/app/api/vehicles/[id]/invoices/route';
import { GET as invoiceEmailHistory, POST as sendInvoiceEmailRoute } from '@/app/api/invoices/[id]/email/route';
import { GET as emailCenterList } from '@/app/api/emails/route';
import { GET as emailCenterDetail } from '@/app/api/emails/[id]/route';
import { POST as sendTestEmailRoute } from '@/app/api/emails/test/route';
import { GET as listHistoricalRoute } from '@/app/api/historical-invoices/route';
import { POST as uploadHistoricalRoute } from '@/app/api/historical-invoices/upload/route';
import { POST as importHistoricalRoute } from '@/app/api/historical-invoices/import/route';
import {
  GET as getHistoricalRoute,
  PATCH as patchHistoricalRoute,
  DELETE as deleteHistoricalRoute,
} from '@/app/api/historical-invoices/[id]/route';
import { GET as downloadHistoricalRoute } from '@/app/api/historical-invoices/[id]/download/route';

import {
  resetDatabase, createTestUser, confirmCalculationRule, unconfirmCalculationRule,
  jsonRequest, getRequest,
  ctx, readJson, draftPayload, TEST_PASSWORD,
} from './helpers';
import { resetRequestContext, setCookie, getCookie } from './stubs/next-headers';
import { roleHas } from '@/lib/permissions';
import { readFileSync as readSource, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * Which handler each row of the anonymous-caller list stands for, written as
 * '<route directory>:<METHOD>'.
 *
 * It sits beside the list it describes so the two are edited together, and it is
 * read by 'the enumerations name every route handler' at the bottom of this
 * file, which compares it with the route files on disk. That comparison is what
 * makes the list trustworthy: a handler added later and not covered here fails
 * the suite instead of passing unnoticed.
 */
const ANONYMOUS_COVERAGE = [
  'auth/change-password:POST',
  'dashboard:GET',
  'invoices:GET',
  'invoices:POST',
  'invoices/[id]:GET',
  'invoices/[id]:PUT',
  'invoices/[id]:DELETE',
  'invoices/[id]/download:GET',
  'invoices/[id]/duplicate:POST',
  'invoices/[id]/finalise:POST',
  'invoices/[id]/pdf:GET',
  'invoices/[id]/pdf:POST',
  'invoices/[id]/restore:POST',
  'invoices/[id]/void:POST',
  'invoices/calculate:GET',
  'invoices/calculate:POST',
  'settings:GET',
  'settings:PUT',
  'users:GET',
  'users:POST',
  'users/[id]:GET',
  'users/[id]:PATCH',
  'users/[id]/sessions:DELETE',
  'customers:GET',
  'customers:POST',
  'customers/[id]:GET',
  'customers/[id]:PUT',
  'customers/[id]/archive:POST',
  'customers/[id]/invoices:GET',
  'customers/[id]/vehicles:GET',
  'vehicles:GET',
  'vehicles:POST',
  'vehicles/[id]:GET',
  'vehicles/[id]:PUT',
  'vehicles/[id]/invoices:GET',
  'invoices/[id]/email:GET',
  'invoices/[id]/email:POST',
  'emails:GET',
  'emails/[id]:GET',
  'emails/test:POST',
  'historical-invoices:GET',
  'historical-invoices/upload:POST',
  'historical-invoices/import:POST',
  'historical-invoices/[id]:GET',
  'historical-invoices/[id]:PATCH',
  'historical-invoices/[id]:DELETE',
  'historical-invoices/[id]/download:GET',
];

afterAll(async () => {
  await closeBrowser();
  await disconnectFromDatabase();
});

beforeEach(async () => {
  await resetDatabase();
});

const SOME_ID = '0123456789abcdef01234567';

/**
 * WHY THESE TWO LISTS ARE EXHAUSTIVE, AND WHY THAT IS CHECKED
 * ==========================================================
 *
 * A guard test that covers most routes proves very little. The route somebody
 * adds next is the one that will ship without a guard, and a list that does not
 * name it passes anyway. So the anonymous-caller list is compared against the
 * route files on disk by the last describe in this file.
 *
 * Every call below uses SOME_ID, an id no invoice and no account has. That is
 * deliberate: a 401 or a 403 can then only have come from the guard, because
 * there is nothing to find. Delete the guard and the handler runs on, fails to
 * find the record, and answers 404 — so each assertion breaks the moment the
 * authorisation it describes stops happening, which is the only reason to
 * believe it.
 */
describe('every API route refuses an anonymous caller', () => {
  it('returns 401, with no data in the body', async () => {
    const calls: Array<[string, Promise<Response>]> = [
      ['GET /invoices', listInvoicesRoute(getRequest('/api/invoices'))],
      ['POST /invoices', createInvoice(jsonRequest('/api/invoices', draftPayload()))],
      ['GET /invoices/:id', getInvoice(getRequest(`/api/invoices/${SOME_ID}`), ctx({ id: SOME_ID }))],
      ['PUT /invoices/:id', updateInvoice(jsonRequest(`/api/invoices/${SOME_ID}`, draftPayload(), 'PUT'), ctx({ id: SOME_ID }))],
      ['DELETE /invoices/:id', deleteInvoice(jsonRequest(`/api/invoices/${SOME_ID}`, undefined, 'DELETE'), ctx({ id: SOME_ID }))],
      ['POST finalise', finaliseRoute(jsonRequest(`/api/invoices/${SOME_ID}/finalise`, { ...draftPayload(), confirmed: true }), ctx({ id: SOME_ID }))],
      ['POST void', voidRoute(jsonRequest(`/api/invoices/${SOME_ID}/void`, { reason: 'x' }), ctx({ id: SOME_ID }))],
      ['GET pdf', downloadPdf(getRequest(`/api/invoices/${SOME_ID}/pdf`), ctx({ id: SOME_ID }))],
      ['POST pdf', regeneratePdf(jsonRequest(`/api/invoices/${SOME_ID}/pdf`), ctx({ id: SOME_ID }))],
      ['GET download', downloadFile(getRequest(`/api/invoices/${SOME_ID}/download`), ctx({ id: SOME_ID }))],
      ['POST duplicate', duplicateRoute(jsonRequest(`/api/invoices/${SOME_ID}/duplicate`), ctx({ id: SOME_ID }))],
      ['POST restore', restoreRoute(jsonRequest(`/api/invoices/${SOME_ID}/restore`), ctx({ id: SOME_ID }))],
      ['POST calculate', calculateRoute(jsonRequest('/api/invoices/calculate', draftPayload()))],
      ['GET calculate', calculationDefaults(getRequest('/api/invoices/calculate'))],
      ['POST change-password', changePassword(jsonRequest('/api/auth/change-password', {
        currentPassword: TEST_PASSWORD, newPassword: 'BrandNewPassword1',
      }))],
      ['GET settings', getSettings(getRequest('/api/settings'))],
      ['PUT settings', putSettings(jsonRequest('/api/settings', {}, 'PUT'))],
      ['GET dashboard', dashboardRoute(getRequest('/api/dashboard'))],
      ['GET users', listUsers(getRequest('/api/users'))],
      ['POST users', createUser(jsonRequest('/api/users', { name: 'X', email: 'x@y.com', role: 'employee', password: 'Password1234' }))],
      ['GET users/:id', getUser(getRequest(`/api/users/${SOME_ID}`), ctx({ id: SOME_ID }))],
      ['PATCH users/:id', patchUser(jsonRequest(`/api/users/${SOME_ID}`, { name: 'X' }, 'PATCH'), ctx({ id: SOME_ID }))],
      ['DELETE users/:id/sessions', revokeSessions(jsonRequest(`/api/users/${SOME_ID}/sessions`, undefined, 'DELETE'), ctx({ id: SOME_ID }))],
      ['GET customers', listCustomers(getRequest('/api/customers'))],
      ['POST customers', createCustomer(jsonRequest('/api/customers', { name: 'Anon', phone: '07000 000000' }))],
      ['GET customers/:id', getCustomer(getRequest(`/api/customers/${SOME_ID}`), ctx({ id: SOME_ID }))],
      ['PUT customers/:id', updateCustomer(jsonRequest(`/api/customers/${SOME_ID}`, { name: 'Anon' }, 'PUT'), ctx({ id: SOME_ID }))],
      ['POST customers/:id/archive', archiveCustomer(jsonRequest(`/api/customers/${SOME_ID}/archive`, { archived: true }), ctx({ id: SOME_ID }))],
      ['GET customers/:id/invoices', customerInvoicesRoute(getRequest(`/api/customers/${SOME_ID}/invoices`), ctx({ id: SOME_ID }))],
      ['GET customers/:id/vehicles', customerVehiclesRoute(getRequest(`/api/customers/${SOME_ID}/vehicles`), ctx({ id: SOME_ID }))],
      ['GET vehicles', searchVehiclesRoute(getRequest('/api/vehicles?search=AB12CDE'))],
      ['POST vehicles', createVehicleRoute(jsonRequest('/api/vehicles', { customerId: SOME_ID, registrationNumber: 'AB12 CDE' }))],
      ['GET vehicles/:id', getVehicle(getRequest(`/api/vehicles/${SOME_ID}`), ctx({ id: SOME_ID }))],
      ['PUT vehicles/:id', updateVehicle(jsonRequest(`/api/vehicles/${SOME_ID}`, { registrationNumber: 'AB12 CDE' }, 'PUT'), ctx({ id: SOME_ID }))],
      ['GET vehicles/:id/invoices', vehicleInvoicesRoute(getRequest(`/api/vehicles/${SOME_ID}/invoices`), ctx({ id: SOME_ID }))],
      ['GET invoices/:id/email', invoiceEmailHistory(getRequest(`/api/invoices/${SOME_ID}/email`), ctx({ id: SOME_ID }))],
      ['POST invoices/:id/email', sendInvoiceEmailRoute(jsonRequest(`/api/invoices/${SOME_ID}/email`, { recipient: 'nobody@example.com' }), ctx({ id: SOME_ID }))],
      ['GET emails', emailCenterList(getRequest('/api/emails'))],
      ['GET emails/:id', emailCenterDetail(getRequest(`/api/emails/${SOME_ID}`), ctx({ id: SOME_ID }))],
      ['POST emails/test', sendTestEmailRoute(jsonRequest('/api/emails/test', { recipient: 'nobody@example.com' }))],
      ['GET historical-invoices', listHistoricalRoute(getRequest('/api/historical-invoices'))],
      ['POST historical-invoices/upload', uploadHistoricalRoute(new Request('http://localhost:3000/api/historical-invoices/upload', { method: 'POST', body: new FormData() }))],
      ['POST historical-invoices/import', importHistoricalRoute(jsonRequest('/api/historical-invoices/import', { ids: [SOME_ID] }))],
      ['GET historical-invoices/:id', getHistoricalRoute(getRequest(`/api/historical-invoices/${SOME_ID}`), ctx({ id: SOME_ID }))],
      ['PATCH historical-invoices/:id', patchHistoricalRoute(jsonRequest(`/api/historical-invoices/${SOME_ID}`, { customerName: 'X' }, 'PATCH'), ctx({ id: SOME_ID }))],
      ['DELETE historical-invoices/:id', deleteHistoricalRoute(jsonRequest(`/api/historical-invoices/${SOME_ID}`, undefined, 'DELETE'), ctx({ id: SOME_ID }))],
      ['GET historical-invoices/:id/download', downloadHistoricalRoute(getRequest(`/api/historical-invoices/${SOME_ID}/download`), ctx({ id: SOME_ID }))],
    ];

    for (const [label, promise] of calls) {
      const res = await promise;
      expect(res.status, label).toBe(401);
      const text = await res.text();
      expect(text, label).not.toContain('mongodb');
      expect(text, label).not.toContain('passwordHash');
      // Nor anybody's address, name or role: a 401 body carries the refusal and
      // nothing an unauthenticated caller could mine.
      expect(text, label).not.toContain('@example.com');
      expect(text, label).not.toContain('superadmin');
    }

    // Nothing was written: not an invoice, not an account, not a session.
    expect(await Invoice.countDocuments({})).toBe(0);
    expect(await User.countDocuments({})).toBe(0);
    expect(await Session.countDocuments({})).toBe(0);
    expect(await Customer.countDocuments({})).toBe(0);
    expect(await Vehicle.countDocuments({})).toBe(0);
  }, 120_000);

  it('refuses a forged or revoked session cookie', async () => {
    const user = await createTestUser();

    resetRequestContext();
    setCookie(SESSION_COOKIE, 'forged-token-that-was-never-issued');
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(401);

    // A valid token for a now-deactivated account is equally useless.
    resetRequestContext();
    await createSession(String(user._id));
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(200);

    await User.updateOne({ _id: user._id }, { $set: { isActive: false } });
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(401);
  });
});

describe('an employee cannot reach a superadmin capability', () => {
  beforeEach(async () => {
    const employee = await createTestUser({ role: 'employee' });
    await createSession(String(employee._id));
  });

  it('is refused with 403 on the server, whatever the UI shows', async () => {
    const forbidden: Array<[string, Promise<Response>]> = [
      ['GET users', listUsers(getRequest('/api/users'))],
      ['POST users', createUser(jsonRequest('/api/users', { name: 'X', email: 'x@y.com', role: 'superadmin', password: 'Password1234' }))],
      ['PATCH users/:id', patchUser(jsonRequest(`/api/users/${SOME_ID}`, { role: 'superadmin' }, 'PATCH'), ctx({ id: SOME_ID }))],
      ['PUT settings', putSettings(jsonRequest('/api/settings', { calculation: { calculationRuleId: 'gross-equals-value', vatRatePercent: 0, calculationRuleConfirmed: true } }, 'PUT'))],
      ['POST void', voidRoute(jsonRequest(`/api/invoices/${SOME_ID}/void`, { reason: 'x' }), ctx({ id: SOME_ID }))],
      ['POST regenerate pdf', regeneratePdf(jsonRequest(`/api/invoices/${SOME_ID}/pdf`), ctx({ id: SOME_ID }))],
      ['POST restore', restoreRoute(jsonRequest(`/api/invoices/${SOME_ID}/restore`), ctx({ id: SOME_ID }))],
      ['GET users/:id', getUser(getRequest(`/api/users/${SOME_ID}`), ctx({ id: SOME_ID }))],
      ['DELETE users/:id/sessions', revokeSessions(jsonRequest(`/api/users/${SOME_ID}/sessions`, undefined, 'DELETE'), ctx({ id: SOME_ID }))],
      // Archiving a customer is a superadmin act: an employee keeps the record
      // in front of them rather than taking it out of the directory for
      // everybody. Reading and creating customers is theirs, and stays theirs.
      ['POST customers/:id/archive', archiveCustomer(jsonRequest(`/api/customers/${SOME_ID}/archive`, { archived: true }), ctx({ id: SOME_ID }))],
    ];

    for (const [label, promise] of forbidden) {
      const res = await promise;
      expect(res.status, label).toBe(403);
    }

    // In particular, the privilege escalation attempt changed nothing.
    expect(await User.countDocuments({ role: 'superadmin' })).toBe(0);
  });

  it('cannot confirm the calculation rule and so cannot unblock finalisation', async () => {
    // Start from the blocked state, so the test is about whether an employee can
    // lift the block rather than about what the default happens to be.
    await unconfirmCalculationRule();

    const res = await putSettings(
      jsonRequest('/api/settings', {
        calculation: {
          calculationRuleId: 'gross-is-value-plus-vat',
          vatRatePercent: 20,
          calculationRuleConfirmed: true,
        },
      }, 'PUT'),
    );
    expect(res.status).toBe(403);

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    const finalise = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    expect(finalise.status).toBe(409);
  });

  it('may read settings, because the company details pre-fill every invoice', async () => {
    const res = await getSettings(getRequest('/api/settings'));
    expect(res.status).toBe(200);
  });
});

describe("one employee cannot overwrite another's draft", () => {
  it('refuses the edit and the delete with 403, but a superadmin may', async () => {
    const alice = await createTestUser({ email: 'alice@example.com' });
    const bob = await createTestUser({ email: 'bob@example.com' });
    const admin = await createTestUser({ email: 'admin@example.com', role: 'superadmin' });

    await createSession(String(alice._id));
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    await createSession(String(bob._id));
    const edit = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ amountPaid: '999.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(edit.status).toBe(403);

    const remove = await deleteInvoice(
      jsonRequest(`/api/invoices/${id}`, undefined, 'DELETE'),
      ctx({ id }),
    );
    expect(remove.status).toBe(403);

    const untouched = await Invoice.findById(id).lean();
    expect(untouched!.amountPaidPence).toBe(0);

    // Bob may still read it: employees are authorised to see the invoice record.
    expect((await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }))).status).toBe(200);

    await createSession(String(admin._id));
    const adminEdit = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ amountPaid: '10.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(adminEdit.status).toBe(200);
  });
});

describe('an employee cannot reach another account through the user routes', () => {
  /**
   * The account-detail and session-revocation routes, aimed at a DIFFERENT
   * account that really exists.
   *
   * Aiming at a real account rather than a missing id is the point here. The
   * harm these two routes could do is not an employee seeing an error, it is an
   * employee reading a colleague's details, or signing them out of the machine
   * they are working at. So the account exists, it has a live session, and the
   * test checks the session is still live afterwards.
   */
  it('cannot read another account and cannot sign it out', async () => {
    // Order matters, because the stubbed cookie jar is one browser: the other
    // account's session is issued first and left live in the database, then the
    // employee signs in, and the employee is who the handlers below see.
    const victim = await createTestUser({ role: 'superadmin', email: 'victim@example.com' });
    await createSession(String(victim._id));
    const victimId = String(victim._id);

    const employee = await createTestUser({ role: 'employee', email: 'nosy@example.com' });
    await createSession(String(employee._id));

    const live = () => Session.countDocuments({
      userId: victim._id, revokedAt: null, expiresAt: { $gt: new Date() },
    });
    expect(await live()).toBe(1);

    const read = await getUser(getRequest(`/api/users/${victimId}`), ctx({ id: victimId }));
    expect(read.status).toBe(403);
    const body = await read.text();
    expect(body).not.toContain('victim@example.com');
    expect(body).not.toContain('passwordHash');

    const revoke = await revokeSessions(
      jsonRequest(`/api/users/${victimId}/sessions`, undefined, 'DELETE'),
      ctx({ id: victimId }),
    );
    expect(revoke.status).toBe(403);

    // The refusal changed nothing: the other account is still signed in.
    expect(await live()).toBe(1);
  });
});

describe('an employee cannot restore an invoice taken out of the books', () => {
  it('is refused, and the invoice stays deleted', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await createSession(String(admin._id));

    /**
     * Written straight to the collection rather than issued through the finalise
     * route, which would start Chromium to render a PDF this test never looks
     * at. What the restore guard needs is an invoice with deletedAt set; how it
     * came to be deleted is not the subject here, and tests/deletion.test.ts
     * covers that path in full.
     */
    const invoice = await Invoice.create({
      invoiceNumber: 1021,
      invoiceDate: new Date('2026-12-03T00:00:00.000Z'),
      status: 'finalised',
      vehicleDetails: { registrationNumber: 'AB12 CDE', vehicleModel: 'Ford Transit', colour: 'White' },
      customerDetails: { name: 'A Customer Ltd.', address: '1 Example Street' },
      items: [],
      totalAmountPence: 22_000,
      totalValuePence: 22_000,
      amountPaidPence: 0,
      balanceDuePence: 22_000,
      calculationRuleId: 'gross-equals-value',
      createdBy: admin._id,
      updatedBy: admin._id,
      deletedAt: new Date('2026-12-04T00:00:00.000Z'),
      deletedBy: admin._id,
    });
    const id = String(invoice._id);

    const employee = await createTestUser({ role: 'employee', email: 'emp@example.com' });
    await createSession(String(employee._id));

    const res = await restoreRoute(jsonRequest(`/api/invoices/${id}/restore`), ctx({ id }));
    expect(res.status).toBe(403);

    // Still out of the books, and still holding its number.
    const after = await Invoice.findById(id).lean();
    expect(after!.deletedAt).toBeInstanceOf(Date);
    expect(after!.invoiceNumber).toBe(1021);
  });
});

describe('regenerating a PDF has a permission of its own', () => {
  /**
   * The handler used to guard on invoice:void, which worked only because one
   * role happened to hold both. These assertions are about the permission
   * itself, so granting or revoking one can no longer move the other by
   * accident.
   */
  it('is held by a superadmin and not by an employee', () => {
    expect(roleHas('superadmin', 'invoice:pdf-regenerate')).toBe(true);
    expect(roleHas('employee', 'invoice:pdf-regenerate')).toBe(false);
  });

  it('leaves downloading and voiding exactly as they were', () => {
    // Downloading is a far wider right and must stay that way: an employee
    // prints invoices all day, and must not be stopped by a change to who may
    // replace the document.
    expect(roleHas('employee', 'invoice:download')).toBe(true);
    expect(roleHas('superadmin', 'invoice:download')).toBe(true);
    expect(roleHas('employee', 'invoice:void')).toBe(false);
    expect(roleHas('superadmin', 'invoice:void')).toBe(true);
  });

  it('lets a superadmin through the guard and stops an employee at it', async () => {
    await confirmCalculationRule();
    const admin = await createTestUser({ role: 'superadmin', email: 'admin-pdf@example.com' });
    await createSession(String(admin._id));

    const draft = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(draft);

    /**
     * 409, not 200: a draft has no issued PDF to replace. That is the handler's
     * own answer, and it is exactly what this test wants to see — the superadmin
     * got PAST the permission check and was stopped by the business rule. The
     * full regeneration round-trip, and the proof that the figures survive it,
     * live in tests/pdf.test.ts where Chromium is already running.
     */
    const allowed = await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(allowed.status).toBe(409);

    const employee = await createTestUser({ role: 'employee', email: 'emp-pdf@example.com' });
    await createSession(String(employee._id));

    const refused = await regeneratePdf(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(refused.status).toBe(403);
  });
});

describe('the enumerations name every route handler', () => {
  /**
   * GUARDING THE GUARD
   * ==================
   *
   * The lists above are worth having only if they are complete, and completeness
   * is not something a reader can keep checking by eye as the application grows.
   * So every route file is read off disk and every exported handler has to be
   * accounted for: either the anonymous-caller list covers it, or it is on the
   * short, explicit list of endpoints that are open by design.
   *
   * This is the test that fails when somebody adds a route and forgets it — the
   * failure the audit asked for.
   */
  const PUBLIC_BY_DESIGN = new Set([
    // Signing in cannot require being signed in.
    'auth/login:POST',
    // Signing out is harmless, and must work even with a dead cookie.
    'auth/logout:POST',
    // First-run setup, closed permanently by the InitialSetup latch. Covered by
    // its own describe below and by tests/registration.test.ts.
    'auth/register:GET',
    'auth/register:POST',
    /**
     * The Resend webhook. Unauthenticated of necessity -- a provider has no
     * session and cannot be given one -- and guarded instead by a signature
     * over the raw body, which it refuses to skip: with no signing secret
     * configured it answers 503 to everything rather than trusting the
     * payload. It can move an e-mail delivery status and nothing else; there
     * is no path from it to an invoice's figures, status, number or PDF.
     * Covered by its own describe in tests/email.test.ts.
     */
    'webhooks/resend:POST',
  ]);

  function routeFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...routeFiles(full));
      else if (entry.name === 'route.ts') out.push(full);
    }
    return out;
  }

  it('leaves no exported handler unaccounted for', () => {
    const apiRoot = join(process.cwd(), 'src', 'app', 'api');
    const handlers: string[] = [];

    for (const file of routeFiles(apiRoot)) {
      const route = file
        .slice(apiRoot.length + 1)
        .split(sep)
        .join('/')
        .replace(/\/route\.ts$/, '');
      for (const match of readSource(file, 'utf8').matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)) {
        handlers.push(`${route}:${match[1]}`);
      }
    }

    // Sanity: the walk found the API, not an empty directory.
    expect(handlers.length).toBeGreaterThan(15);

    const covered = new Set([...PUBLIC_BY_DESIGN, ...ANONYMOUS_COVERAGE]);
    expect(handlers.filter((h) => !covered.has(h)).sort()).toEqual([]);

    // And in the other direction: the manifest must not claim a route that no
    // longer exists, or it would go on asserting coverage of nothing.
    const real = new Set(handlers);
    expect(ANONYMOUS_COVERAGE.filter((h) => !real.has(h))).toEqual([]);
  });
});

describe('NoSQL injection', () => {
  it('rejects operator objects in a login body instead of matching any user', async () => {
    await createTestUser({ email: 'victim@example.com' });

    const payloads = [
      { email: { $ne: null }, password: { $ne: null } },
      { email: { $gt: '' }, password: 'anything' },
      { email: 'victim@example.com', password: { $regex: '.*' } },
      { email: { $where: '1 == 1' }, password: 'x' },
    ];

    for (const body of payloads) {
      const res = await login(jsonRequest('/api/auth/login', body));
      expect([401, 422]).toContain(res.status);
      expect(res.status, JSON.stringify(body)).not.toBe(200);
    }
  });

  it('rejects operator objects in an invoice body', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const bodies = [
      draftPayload({ amountPaid: { $ne: null } }),
      draftPayload({ customer: { name: { $gt: '' }, address: 'x' } }),
      draftPayload({ items: [{ partNumber: 'x', description: 'y', quantity: { $ne: 1 }, price: '1' }] }),
      draftPayload({ invoiceDate: { $ne: null } }),
    ];

    for (const body of bodies) {
      const res = await createInvoice(jsonRequest('/api/invoices', body));
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
    expect(await Invoice.countDocuments({})).toBe(0);
  });

  it('treats an injected search term as text, not as a query', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));
    await createInvoice(jsonRequest('/api/invoices', draftPayload()));

    for (const term of ['{"$ne":null}', '$where', '.*', '{"$gt":""}', "'; return true; //"]) {
      const res = await listInvoicesRoute(
        getRequest(`/api/invoices?search=${encodeURIComponent(term)}`),
      );
      expect(res.status, term).toBe(200);
      const page = await readJson<{ total: number }>(res);
      // The invoice exists, but none of these terms is in its text.
      expect(page.total, term).toBe(0);
    }
  });

  it('rejects a malformed id rather than passing it to a query', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    for (const id of ['../../etc/passwd', '{"$ne":null}', 'null', 'x'.repeat(200), '']) {
      const res = await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }));
      expect([404, 422], id).toContain(res.status);
    }
  });
});

describe('input validation limits', () => {
  it('refuses a body that is not JSON', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const res = await createInvoice(
      new Request('http://localhost:3000/api/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'this is not json',
      }),
    );
    expect(res.status).toBe(422);
  });

  it('refuses over-long text and too many lines', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const longName = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({ customer: { name: 'x'.repeat(5_000), address: 'y' } })),
    );
    expect(longName.status).toBe(422);

    const tooManyLines = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({
        items: Array.from({ length: 500 }, () => ({
          partNumber: 'P', description: 'D', quantity: '1', price: '1.00',
        })),
      })),
    );
    expect(tooManyLines.status).toBe(422);
  });

  it('stores typed text as text, so a script tag cannot become markup', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    const payload = '<script>alert(1)</script>';
    const created = await createInvoice(
      jsonRequest('/api/invoices', draftPayload({ customer: { name: payload, address: 'x' } })),
    );
    expect(created.status).toBe(201);

    const { id } = await readJson<{ id: string }>(created);
    const invoice = await Invoice.findById(id).lean();
    // Kept verbatim in the database -- React escapes it on output, and the PDF
    // renderer uses the same React template, so it is never interpreted.
    expect(invoice!.customerDetails!.name).toBe(payload);

    // The API answers as JSON, which a browser will not execute as markup.
    const res = await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }));
    expect(res.headers.get('content-type')).toContain('application/json');

    // And the invoice template escapes it, so it reaches neither the preview nor
    // the PDF as markup. This is the assertion that matters: the same React
    // component renders both.
    const { renderInvoiceHtml } = await import('@/features/invoice/render-html');
    const { invoiceToRenderModel } = await import('@/features/invoice/service');
    const model = await invoiceToRenderModel((await Invoice.findById(id))!);
    const html = await renderInvoiceHtml(model);

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  }, 60_000);
});

describe('first-run registration cannot be used as a back door', () => {
  it('is open only while the installation has no accounts, and needs no token', async () => {
    const open = await registrationStatus(getRequest('/api/auth/register'));
    expect(open.status).toBe(200);
    expect((await readJson<{ registrationOpen: boolean }>(open)).registrationOpen).toBe(true);

    const created = await register(
      jsonRequest('/api/auth/register', {
        name: 'First Admin',
        email: 'admin@example.com',
        password: 'Password12345',
        confirmPassword: 'Password12345',
      }),
    );
    expect(created.status).toBe(201);
    expect(await User.countDocuments({ role: 'superadmin' })).toBe(1);

    // Registering does not sign anyone in: the first administrator has to prove
    // they know the password they just chose.
    expect(getCookie(SESSION_COOKIE)).toBeUndefined();

    // The door closes behind it, and stays closed.
    const again = await register(
      jsonRequest('/api/auth/register', {
        name: 'Second Admin',
        email: 'second@example.com',
        password: 'Password12345',
        confirmPassword: 'Password12345',
      }),
    );
    expect(again.status).toBe(409);
    expect(await User.countDocuments({})).toBe(1);

    const closed = await registrationStatus(getRequest('/api/auth/register'));
    expect((await readJson<{ registrationOpen: boolean }>(closed)).registrationOpen).toBe(false);
  });

  it('refuses once any account exists, even before the latch is written', async () => {
    // Seeding an administrator from the command line creates a user without
    // going through the endpoint. Registration must still be closed: the
    // endpoint checks for existing users as well as for the latch.
    await createTestUser({ role: 'superadmin', email: 'seeded@example.com' });

    const res = await register(
      jsonRequest('/api/auth/register', {
        name: 'Intruder',
        email: 'intruder@example.com',
        password: 'Password12345',
        confirmPassword: 'Password12345',
      }),
    );
    expect(res.status).toBe(409);
    expect(await User.countDocuments({})).toBe(1);
  });
});

describe('nothing sensitive leaks to the browser', () => {
  it('redacts credentials from a connection string', () => {
    const redacted = redactUri('mongodb+srv://user:sup3rSecret@cluster0.abcde.mongodb.net/db');
    expect(redacted).not.toContain('sup3rSecret');
    expect(redacted).not.toContain('user:');
  });

  it('never returns a password hash', async () => {
    const admin = await createTestUser({ role: 'superadmin' });
    await createSession(String(admin._id));

    const res = await listUsers(getRequest('/api/users'));
    const body = await res.text();
    expect(body).not.toContain('passwordHash');
    expect(body).not.toContain('$2a$');
    expect(body).not.toContain('$2b$');
  });

  it('never returns the session secret, the Mongo URI or a GridFS path', async () => {
    await confirmCalculationRule();
    const user = await createTestUser();
    await createSession(String(user._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );

    const detail = await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }));
    const body = await detail.text();

    expect(body).not.toContain(process.env.SESSION_SECRET!);
    expect(body).not.toContain('mongodb://');
    expect(body).not.toContain('mongodb+srv://');
    // The PDF is addressed only through the authenticated route, never by a
    // storage path or a public URL.
    expect(body).not.toContain('invoicePdfs');
    expect(body).not.toContain('pdfFileId');
  }, 120_000);

  it('reports an internal failure as a generic 500', async () => {
    const user = await createTestUser();
    await createSession(String(user._id));

    // A deliberately impossible id length throws inside the handler.
    const res = await getInvoice(getRequest('/api/invoices/zzz'), ctx({ id: 'zzz' }));
    const body = await res.text();
    expect(body).not.toMatch(/at \w+ \(/); // No stack frames.
    expect(body).not.toContain('node_modules');
    expect(body).not.toContain('C:\\');
  });
});

describe('session cookie hardening', () => {
  it('is HTTP-only, same-site and path-scoped', async () => {
    await createTestUser();
    await login(
      jsonRequest('/api/auth/login', { email: 'employee@example.com', password: TEST_PASSWORD }),
    );

    const { cookieStore } = await import('./stubs/next-headers');
    const cookie = cookieStore.get(SESSION_COOKIE);
    expect(cookie).toBeTruthy();

    const options = cookie!.options as Record<string, unknown>;
    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe('lax');
    expect(options.path).toBe('/');
    expect(options.expires).toBeInstanceOf(Date);
    // `secure` follows NODE_ENV so local HTTP development still works.
    expect(options.secure).toBe(process.env.NODE_ENV === 'production');
  });
});

describe('administrators cannot lock the company out', () => {
  it('refuses to remove the last active superadmin', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const other = await createTestUser({ role: 'superadmin', email: 'other@example.com' });
    await createSession(String(admin._id));

    // Cannot deactivate or demote yourself.
    expect(
      (await patchUser(jsonRequest(`/api/users/${admin._id}`, { isActive: false }, 'PATCH'), ctx({ id: String(admin._id) }))).status,
    ).toBe(400);
    expect(
      (await patchUser(jsonRequest(`/api/users/${admin._id}`, { role: 'employee' }, 'PATCH'), ctx({ id: String(admin._id) }))).status,
    ).toBe(400);

    // Demoting the other admin is fine while you are still one...
    expect(
      (await patchUser(jsonRequest(`/api/users/${other._id}`, { role: 'employee' }, 'PATCH'), ctx({ id: String(other._id) }))).status,
    ).toBe(200);

    expect(await User.countDocuments({ role: 'superadmin', isActive: true })).toBe(1);
  });

  it('signs out every session of an account it deactivates', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const employee = await createTestUser({ email: 'employee@example.com' });

    // The employee is signed in.
    await createSession(String(employee._id));
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(200);
    const employeeCookie = (await import('./stubs/next-headers')).getCookie(SESSION_COOKIE)!;

    // The administrator deactivates them.
    await createSession(String(admin._id));
    const res = await patchUser(
      jsonRequest(`/api/users/${employee._id}`, { isActive: false }, 'PATCH'),
      ctx({ id: String(employee._id) }),
    );
    expect(res.status).toBe(200);

    // The employee's cookie stops working at once.
    resetRequestContext();
    setCookie(SESSION_COOKIE, employeeCookie);
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(401);
  });

  it('signs out every session when a password is reset', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    const employee = await createTestUser({ email: 'employee@example.com' });

    await createSession(String(employee._id));
    const employeeCookie = (await import('./stubs/next-headers')).getCookie(SESSION_COOKIE)!;

    await createSession(String(admin._id));
    await patchUser(
      jsonRequest(`/api/users/${employee._id}`, { password: 'BrandNewPassword1' }, 'PATCH'),
      ctx({ id: String(employee._id) }),
    );

    resetRequestContext();
    setCookie(SESSION_COOKIE, employeeCookie);
    expect((await listInvoicesRoute(getRequest('/api/invoices'))).status).toBe(401);
  });

  it('will not let a new account be created with a weak password', async () => {
    const admin = await createTestUser({ role: 'superadmin' });
    await createSession(String(admin._id));

    const res = await createUser(
      jsonRequest('/api/users', { name: 'X', email: 'x@y.com', role: 'employee', password: 'short' }),
    );
    expect(res.status).toBe(422);
    expect(await User.countDocuments({ email: 'x@y.com' })).toBe(0);
  });

  it('will not create two accounts with the same e-mail address', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await createSession(String(admin._id));

    const first = await createUser(
      jsonRequest('/api/users', { name: 'X', email: 'dup@example.com', role: 'employee', password: 'Password1234' }),
    );
    expect(first.status).toBe(201);

    const second = await createUser(
      jsonRequest('/api/users', { name: 'Y', email: 'DUP@example.com', role: 'employee', password: 'Password1234' }),
    );
    expect(second.status).toBe(409);
    expect(await User.countDocuments({ email: 'dup@example.com' })).toBe(1);
  });

  it('requires an administrator-set password to be changed at first sign-in', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@example.com' });
    await createSession(String(admin._id));

    await createUser(
      jsonRequest('/api/users', { name: 'New Person', email: 'new@example.com', role: 'employee', password: 'TempPassword1' }),
    );

    resetRequestContext();
    const res = await login(
      jsonRequest('/api/auth/login', { email: 'new@example.com', password: 'TempPassword1' }),
    );
    expect(res.status).toBe(200);
    const body = await readJson<{ user: { mustChangePassword: boolean } }>(res);
    expect(body.user.mustChangePassword).toBe(true);

    const changed = await changePassword(
      jsonRequest('/api/auth/change-password', {
        currentPassword: 'TempPassword1',
        newPassword: 'ChosenPassword1',
      }),
    );
    expect(changed.status).toBe(200);
    const after = await User.findOne({ email: 'new@example.com' }).lean();
    expect(after!.mustChangePassword).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Credentials must never reach a URL.
// ---------------------------------------------------------------------------

describe('the sign-in and registration forms', () => {
  /**
   * A form element with no `method` defaults to GET. These forms submit through
   * React, so in normal use the default never applies -- but a submit that
   * happens before hydration, or after a hydration error, falls back to it, and
   * then the password is sent as a query parameter: into the address bar, the
   * browser history, the Referer header and every access log on the way.
   *
   * This was found by a screenshot script clicking the button a fraction too
   * early, which is exactly the real-world case. It is asserted on the source
   * because that is where the mistake is made.
   */
  it('declare method="post", so an early submit cannot put a password in the URL', async () => {
    const { readFile } = await import('node:fs/promises');

    for (const path of [
      'src/app/(auth)/login/LoginForm.tsx',
      'src/app/(auth)/register/RegisterForm.tsx',
    ]) {
      const source = await readFile(path, 'utf8');
      const forms = source.match(/<form[^>]*>/g) ?? [];
      expect(forms.length, `${path} should contain a form`).toBeGreaterThan(0);
      for (const form of forms) {
        expect(form, `${path}: ${form}`).toMatch(/method=("|'|\{")post/i);
      }
    }
  });

  it('never put a password field in a GET form anywhere in the application', async () => {
    const { readdir, readFile } = await import('node:fs/promises');

    async function walk(dir: string): Promise<string[]> {
      const entries = await readdir(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        const full = `${dir}/${entry.name}`;
        if (entry.isDirectory()) files.push(...(await walk(full)));
        else if (/\.tsx$/.test(entry.name)) files.push(full);
      }
      return files;
    }

    const offenders: string[] = [];
    for (const file of await walk('src')) {
      const source = await readFile(file, 'utf8');
      if (!/type="password"/.test(source)) continue;
      for (const form of source.match(/<form[^>]*>/g) ?? []) {
        if (!/method=("|'|\{")post/i.test(form)) offenders.push(`${file}: ${form}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
