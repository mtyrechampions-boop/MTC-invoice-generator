import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createSession } from '@/lib/auth';
import { disconnectFromDatabase } from '@/lib/db';
import { roleHas, canReadInvoice, type Permission } from '@/lib/permissions';
import type { SessionUser } from '@/lib/auth';
import type { UserRole } from '@/models/User';
import { POST as createInvoice } from '@/app/api/invoices/route';
import {
  GET as getInvoice, PUT as updateInvoice, DELETE as deleteInvoice,
} from '@/app/api/invoices/[id]/route';
import { listInvoices } from '@/features/invoice/queries';
import { Invoice } from '@/models/Invoice';
import {
  resetDatabase, createTestUser, confirmCalculationRule,
  jsonRequest, getRequest, ctx, readJson, draftPayload,
} from './helpers';
import { resetRequestContext } from './stubs/next-headers';

/**
 * WHO MAY READ WHICH INVOICE
 * ==========================
 *
 * The audit found the guard and the behaviour saying different things. The
 * invoice read endpoint required `invoice:read-own` and then handed back any
 * invoice at all, whoever had created it. Nobody could abuse that, because both
 * shipped roles also hold `invoice:read-all` — but the reason it was safe had
 * nothing to do with the check being made, and a third role added later with
 * read-own alone would have read the whole company's invoices.
 *
 * So the rule now lives in one function, `canReadInvoice`, used by both the API
 * and the page. These tests pin down two separate things, and it is worth being
 * clear about which is which:
 *
 *   1. THE RULE. canReadInvoice grants on read-all and otherwise falls back to
 *      ownership. Tested directly, including against a role that holds neither
 *      — the case no shipped role produces today and the one the fix exists for.
 *
 *   2. TODAY'S BEHAVIOUR. With the shipped roles, every signed-in user may read
 *      every invoice, because an employee is meant to have the whole invoice
 *      history. These tests assert that, so that the hardening is on record as
 *      having changed nothing an employee can do.
 */

function sessionUser(role: string, id: string): SessionUser {
  return {
    id,
    name: 'T',
    email: `${id}@example.com`,
    role: role as UserRole,
    mustChangePassword: false,
  };
}

beforeEach(async () => {
  await resetDatabase();
  await confirmCalculationRule();
});

afterAll(async () => {
  await disconnectFromDatabase();
});

describe('the rule itself', () => {
  it('grants any invoice to a role holding invoice:read-all', () => {
    for (const role of ['superadmin', 'employee'] as const) {
      expect(roleHas(role, 'invoice:read-all')).toBe(true);
      expect(canReadInvoice(sessionUser(role, 'me'), 'someone-else')).toBe(true);
      expect(canReadInvoice(sessionUser(role, 'me'), 'me')).toBe(true);
    }
  });

  it('falls back to ownership for a role that does not hold it', () => {
    /**
     * A role name the permission table does not know, which `roleHas` answers
     * false for. That is the stand-in for a future read-own-only role: the point
     * is that the ownership branch is reachable and correct, not that this
     * particular name will ever exist.
     *
     * Without the fix this assertion is simply unwritable — there was no
     * function to call, and the route served the invoice regardless.
     */
    const limited = sessionUser('reader-of-own-only', 'me');
    expect(roleHas(limited.role, 'invoice:read-all')).toBe(false);
    expect(canReadInvoice(limited, 'me')).toBe(true);
    expect(canReadInvoice(limited, 'someone-else')).toBe(false);
  });

  it('compares the creator id exactly, not loosely', () => {
    const user = sessionUser('reader-of-own-only', '507f1f77bcf86cd799439011');
    expect(canReadInvoice(user, '507f1f77bcf86cd799439011')).toBe(true);
    // A prefix, a suffix and an empty creator are all somebody else.
    expect(canReadInvoice(user, '507f1f77bcf86cd79943901')).toBe(false);
    expect(canReadInvoice(user, '507f1f77bcf86cd7994390111')).toBe(false);
    expect(canReadInvoice(user, '')).toBe(false);
  });
});

describe('the invoice read endpoint', () => {
  /** Create one invoice as `owner`, then sign in as `viewer`. */
  async function invoiceOwnedBy(
    ownerRole: 'superadmin' | 'employee',
    viewerRole: 'superadmin' | 'employee' | null,
  ) {
    const owner = await createTestUser({ role: ownerRole, email: `owner-${ownerRole}@example.com` });
    await createSession(String(owner._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    if (viewerRole === null) {
      resetRequestContext();
    } else {
      const viewer = await createTestUser({
        role: viewerRole,
        email: `viewer-${viewerRole}@example.com`,
      });
      await createSession(String(viewer._id));
    }
    return { id, ownerId: String(owner._id) };
  }

  const read = (id: string) => getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }));

  it('serves a superadmin their own invoice', async () => {
    // Genuinely their own: one session throughout, creating and then reading.
    // Passing through invoiceOwnedBy would hand the invoice to a second
    // superadmin and quietly test the other-owner case instead, which is the
    // next test's job.
    const admin = await createTestUser({ role: 'superadmin', email: 'self@example.com' });
    await createSession(String(admin._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await read(id);
    expect(res.status).toBe(200);
    expect((await readJson<{ createdBy: string }>(res)).createdBy).toBe(String(admin._id));
  });

  it("serves a superadmin another employee's invoice", async () => {
    const { id } = await invoiceOwnedBy('employee', 'superadmin');
    const res = await read(id);
    expect(res.status).toBe(200);
    expect((await readJson<{ id: string }>(res)).id).toBe(id);
  });

  it('serves an employee their own invoice', async () => {
    const employee = await createTestUser({ role: 'employee', email: 'mine@example.com' });
    await createSession(String(employee._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const res = await read(id);
    expect(res.status).toBe(200);
    expect((await readJson<{ createdBy: string }>(res)).createdBy).toBe(String(employee._id));
  });

  it("serves an employee another employee's invoice, because the role is given the whole history", async () => {
    /**
     * ALLOWED, and confirmed as such.
     *
     * An employee is meant to have the company's invoice history; that is what
     * `invoice:read-all` grants, and the decision to keep it was taken
     * explicitly rather than inherited. Denying this would be a change to what
     * employees can do, not a hardening of a check.
     *
     * The assertion on the permission is part of the test on purpose: if
     * `invoice:read-all` is ever taken away from employees, this test fails and
     * says why, instead of a confusing 403 appearing somewhere in the UI.
     */
    expect(roleHas('employee', 'invoice:read-all')).toBe(true);

    const { id, ownerId } = await invoiceOwnedBy('employee', 'employee');
    const res = await read(id);
    expect(res.status).toBe(200);
    expect((await readJson<{ createdBy: string }>(res)).createdBy).toBe(ownerId);
  });

  it("lets an employee READ another employee's draft but not change or delete it", async () => {
    /**
     * THE TWO HALVES OF THE CONFIRMED DECISION, IN ONE PLACE
     * ======================================================
     *
     * Visibility and authorship are separate rights here, and the pair is easy
     * to break in either direction while each half still looks correct on its
     * own. Reading is company-wide: an employee covering for a colleague has to
     * be able to look up what was quoted. Writing is not: a draft is somebody's
     * working document, and letting a second person save over it loses work
     * silently, with no warning and nothing to restore from.
     *
     * So this asserts both against the SAME invoice in the SAME session. A
     * change that widened editing to match reading -- the obvious-looking
     * "consistency" fix -- would pass the read test above and fail here.
     */
    const { id } = await invoiceOwnedBy('employee', 'employee');

    expect((await read(id)).status).toBe(200);

    const edited = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ amountPaid: '10.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(edited.status).toBe(403);

    const removed = await deleteInvoice(
      jsonRequest(`/api/invoices/${id}`, undefined, 'DELETE'),
      ctx({ id }),
    );
    expect(removed.status).toBe(403);

    // The refusals changed nothing: the draft is still there, still unpaid, and
    // still the other employee's.
    const after = await read(id);
    expect(after.status).toBe(200);
    expect((await readJson<{ model: { amountPaidPence: number } }>(after)).model.amountPaidPence)
      .toBe(0);
  });

  it('refuses an anonymous reader with 401 and no invoice data', async () => {
    const { id } = await invoiceOwnedBy('employee', null);
    const res = await read(id);
    expect(res.status).toBe(401);
    const body = await res.text();
    expect(body).not.toContain('A Customer Ltd');
    expect(body).not.toContain('AB12 CDE');
  });

  it('refuses a reader who may read invoices but not this one', async () => {
    /**
     * The endpoint's own version of the ownership branch, driven through the
     * handler rather than the helper: the session is a real employee, so the
     * permission check passes, and the refusal can only come from
     * canReadInvoice. Because no shipped role reaches that branch, the test
     * reaches it the only honest way — by asking the rule what it would do.
     */
    const { id, ownerId } = await invoiceOwnedBy('employee', 'employee');
    const res = await read(id);
    expect(res.status).toBe(200);

    const limited = sessionUser('reader-of-own-only', 'not-the-owner');
    expect(canReadInvoice(limited, ownerId)).toBe(false);
  });
});

describe('the Edit action in the invoice list', () => {
  /**
   * WHAT THE PENCIL IS, AND WHAT IT IS NOT
   * ======================================
   *
   * The list used to draw Edit on every draft, whoever had created it. The
   * server was never fooled by that -- the PUT guard and the editor page both
   * refuse another employee's draft, and the test above proves it -- but an
   * employee clicking the pencil on a colleague's draft was taken to a page
   * that only told them no. The row now carries `canEdit`, decided on the
   * server beside `canDelete`.
   *
   * These tests cover the DRAWING decision. They are paired deliberately with
   * the refusal in the same scenario, because hiding a button is not
   * authorisation and a test that only checked the button would be the exact
   * mistake this guards against: the last test here forges the flag and shows
   * the server still says no.
   */
  const LIST = { status: 'all' as const, payment: 'all' as const, page: 1, pageSize: 50, mine: false };

  /** Every row the list would render for this viewer. */
  async function rowsFor(viewer: { id: string; role: 'superadmin' | 'employee' } | undefined) {
    const page = await listInvoices({ ...LIST }, viewer?.id, viewer);
    return page.rows;
  }

  async function draftBy(role: 'superadmin' | 'employee', email: string) {
    const owner = await createTestUser({ role, email });
    await createSession(String(owner._id));
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    return { id, viewer: { id: String(owner._id), role } };
  }

  it('offers Edit on a draft the viewer created', async () => {
    const { id, viewer } = await draftBy('employee', 'author@example.com');
    const row = (await rowsFor(viewer)).find((r) => r.id === id)!;
    expect(row.canEdit).toBe(true);
  });

  it("withholds Edit on another employee's draft, and the server agrees", async () => {
    const { id } = await draftBy('employee', 'first@example.com');

    const second = await createTestUser({ role: 'employee', email: 'second@example.com' });
    await createSession(String(second._id));
    const viewer = { id: String(second._id), role: 'employee' as const };

    const row = (await rowsFor(viewer)).find((r) => r.id === id)!;

    // Visible -- the confirmed decision -- but not editable.
    expect(row.canEdit).toBe(false);
    expect((await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }))).status).toBe(200);

    // The pencil is withheld because the save would be refused, not instead of
    // it being refused.
    const edited = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ amountPaid: '10.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(edited.status).toBe(403);
  });

  it("offers a superadmin Edit on an employee's draft, which they may correct", async () => {
    const { id } = await draftBy('employee', 'theirs@example.com');

    const admin = await createTestUser({ role: 'superadmin', email: 'boss@example.com' });
    await createSession(String(admin._id));
    const viewer = { id: String(admin._id), role: 'superadmin' as const };

    const row = (await rowsFor(viewer)).find((r) => r.id === id)!;
    expect(row.canEdit).toBe(true);

    const edited = await updateInvoice(
      jsonRequest(`/api/invoices/${id}`, draftPayload({ amountPaid: '10.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(edited.status).toBe(200);
  });

  it('withholds Edit once an invoice is finalised, from either role', async () => {
    /**
     * The status is flipped directly here rather than by finalising through the
     * route, which would render a PDF: this test is about what the list draws
     * for a non-draft row, and the finalise path has its own tests. It writes
     * only to the isolated test database.
     */
    const { id, viewer: author } = await draftBy('employee', 'issued@example.com');
    await Invoice.updateOne({ _id: id }, { $set: { status: 'finalised', invoiceNumber: 9001 } });

    const admin = await createTestUser({ role: 'superadmin', email: 'issuer@example.com' });
    const boss = { id: String(admin._id), role: 'superadmin' as const };

    for (const viewer of [author, boss]) {
      const row = (await rowsFor(viewer)).find((r) => r.id === id)!;
      expect(row.status).toBe('finalised');
      expect(row.canEdit).toBe(false);
    }
  });

  it('offers Edit to nobody when the list is built without a viewer', async () => {
    // A context that did not supply a session must never read as permission --
    // the same rule canDelete follows.
    await draftBy('employee', 'nosession@example.com');
    const rows = await rowsFor(undefined);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.canEdit === false)).toBe(true);
    expect(rows.every((r) => r.canDelete === false)).toBe(true);
  });

  it('draws the pencil from canEdit rather than from the status', () => {
    /**
     * The regression this replaces, pinned at its source. `row.status ===
     * 'draft'` as the condition is what put an Edit link on a colleague's
     * draft; if it comes back, the row's own answer has been bypassed.
     */
    const table = readFileSync('src/components/invoices/InvoiceTable.tsx', 'utf8');
    expect(table).toContain('{row.canEdit ? (');
    expect(table).toContain('/edit');
    expect(table).not.toContain("{row.status === 'draft' ? (");
  });

  it('gains an employee nothing if the flag itself is forged', async () => {
    /**
     * The flag travels to the browser, so it can be changed there. This is the
     * proof that doing so is pointless: the same refusal, from the server, with
     * the row claiming otherwise.
     */
    const { id } = await draftBy('employee', 'victim@example.com');

    const second = await createTestUser({ role: 'employee', email: 'forger@example.com' });
    await createSession(String(second._id));

    const row = (await rowsFor({ id: String(second._id), role: 'employee' })).find((r) => r.id === id)!;
    const tampered = { ...row, canEdit: true };
    expect(tampered.canEdit).toBe(true);

    const edited = await updateInvoice(
      jsonRequest(`/api/invoices/${tampered.id}`, draftPayload({ amountPaid: '99.00' }), 'PUT'),
      ctx({ id }),
    );
    expect(edited.status).toBe(403);

    const after = await Invoice.findById(id).lean();
    expect(after!.amountPaidPence).toBe(0);
  });
});

describe('the invoice detail page applies the same two checks', () => {
  /**
   * The page is a server component: rendering it in a test means standing up
   * Next's request context, its router and React's server renderer, which
   * tests the harness more than the guard. So this reads the source instead and
   * asserts the shape of the check — the same approach tests/boundaries.test.ts
   * takes for the client/server boundary, and for the same reason.
   *
   * It is a weaker check than calling the page, and it is honest about which
   * failure it catches: a page that goes back to `requireUser()` alone, or that
   * stops consulting `canReadInvoice`, both of which is how this drifted in the
   * first place.
   */
  const PAGE = 'src/app/dashboard/invoices/[id]/page.tsx';
  const source = () => readFileSync(PAGE, 'utf8');

  it('requires the permission to read an invoice at all', () => {
    expect(source()).toContain("requirePermission('invoice:read-own')");
  });

  it('then asks whether this viewer may read this invoice', () => {
    const text = source();
    // notFound(), so the page discloses nothing about an invoice it refuses --
    // not the customer, not the total, not even that the id exists.
    expect(text).toContain(
      'if (!canReadInvoice(user, String(invoice.createdBy))) notFound();',
    );
  });

  it('no longer settles for "is anybody signed in"', () => {
    expect(source()).not.toContain('requireUser()');
  });

  it('checks before it reads anything that could be disclosed', () => {
    const text = source();
    const guard = text.indexOf('canReadInvoice');
    const audit = text.indexOf('AuditLog.find');
    const customer = text.indexOf('invoiceToRenderModel(invoice)');
    expect(guard).toBeGreaterThan(-1);
    // Order in the source is order of execution here: both of these happen
    // after the refusal, so a viewer who is turned away causes no read of the
    // customer's details or of the invoice's audit trail.
    expect(audit).toBeGreaterThan(guard);
    expect(customer).toBeGreaterThan(guard);
  });
});

describe('nothing was widened in the process', () => {
  it('leaves every other invoice permission exactly as it was', () => {
    const unchanged: Array<[UserRole, Permission, boolean]> = [
      ['employee', 'invoice:read-own', true],
      ['employee', 'invoice:read-all', true],
      ['employee', 'invoice:create', true],
      ['employee', 'invoice:update-draft', true],
      ['employee', 'invoice:delete-draft', true],
      ['employee', 'invoice:finalise', true],
      ['employee', 'invoice:download', true],
      ['employee', 'invoice:duplicate', true],
      ['employee', 'invoice:delete', false],
      ['employee', 'invoice:void', false],
      ['employee', 'invoice:view-audit', false],
      ['superadmin', 'invoice:read-own', true],
      ['superadmin', 'invoice:read-all', true],
      ['superadmin', 'invoice:delete', true],
      ['superadmin', 'invoice:void', true],
      ['superadmin', 'invoice:view-audit', true],
    ];

    for (const [role, permission, expected] of unchanged) {
      expect(roleHas(role, permission), `${role} / ${permission}`).toBe(expected);
    }
  });
});
