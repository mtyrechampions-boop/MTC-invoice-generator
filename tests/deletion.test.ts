import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

/**
 * Deleting invoices and drafts.
 *
 * The interesting question is not "does the row disappear" but "what is left
 * behind". An issued invoice has a number a customer has seen, so these tests
 * check that deleting one removes it from the books while keeping the record,
 * the audit trail, the document and the number — and that a storage failure
 * leaves the invoice exactly as it was rather than half deleted.
 *
 * Cloudinary is a double, so deletion failure can be made to happen on demand.
 */

const cloud = vi.hoisted(() => ({
  assets: new Map<string, Buffer>(),
  state: { failDestroy: false },
  calls: { destroys: [] as string[] },
}));

vi.mock('cloudinary', async () => {
  const { createHash } = await import('node:crypto');
  const v2 = {
    config: () => undefined,
    utils: {
      private_download_url: (publicId: string) => `https://cloudinary.test/${publicId}?sig=x`,
    },
    uploader: {
      upload_stream(
        options: Record<string, unknown>,
        callback: (error: Error | null, result: unknown) => void,
      ) {
        return {
          end(bytes: Buffer) {
            const publicId = String(options.public_id);
            cloud.assets.set(publicId, Buffer.from(bytes));
            callback(null, {
              public_id: publicId,
              secure_url: `https://res.cloudinary.test/raw/authenticated/${publicId}`,
              resource_type: 'raw',
              bytes: bytes.length,
              etag: createHash('md5').update(bytes).digest('hex'),
              version: 1,
            });
          },
        };
      },
      destroy(publicId: string) {
        cloud.calls.destroys.push(publicId);
        if (cloud.state.failDestroy) return Promise.resolve({ result: 'error' });
        const existed = cloud.assets.delete(publicId);
        return Promise.resolve({ result: existed ? 'ok' : 'not found' });
      },
    },
  };
  return { v2, default: { v2 } };
});

const { createSession } = await import('@/lib/auth');
const { disconnectFromDatabase } = await import('@/lib/db');
const { Invoice } = await import('@/models/Invoice');
const { AuditLog } = await import('@/models/AuditLog');
const { InvoiceCounter, INVOICE_NUMBER_COUNTER } = await import('@/models/InvoiceCounter');
const { closeBrowser } = await import('@/lib/pdf');
const { dashboardStats, listInvoices } = await import('@/features/invoice/queries');
const { resetCloudinaryConfigForTests } = await import('@/lib/cloudinary');
const { POST: createInvoice } = await import('@/app/api/invoices/route');
const { POST: finaliseRoute } = await import('@/app/api/invoices/[id]/finalise/route');
const { DELETE: deleteRoute, GET: getInvoice } = await import('@/app/api/invoices/[id]/route');
const { POST: restoreRoute } = await import('@/app/api/invoices/[id]/restore/route');
const { GET: downloadRoute } = await import('@/app/api/invoices/[id]/download/route');
const {
  resetDatabase, createTestUser, confirmCalculationRule, jsonRequest, getRequest,
  ctx, readJson, draftPayload,
} = await import('./helpers');

beforeEach(async () => {
  await resetDatabase();
  cloud.assets.clear();
  cloud.calls.destroys.length = 0;
  cloud.state.failDestroy = false;

  process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
  process.env.CLOUDINARY_API_KEY = '123456789';
  process.env.CLOUDINARY_API_SECRET = 'test-secret';
  resetCloudinaryConfigForTests();

  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const match = /^https:\/\/cloudinary\.test\/(.+)\?sig=/.exec(url);
    if (!match) throw new Error(`unexpected fetch to ${url}`);
    const asset = cloud.assets.get(decodeURIComponent(match[1]));
    if (!asset) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(asset), { status: 200 });
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await closeBrowser();
  await disconnectFromDatabase();
});

async function signIn(role: 'superadmin' | 'employee', email: string) {
  const user = await createTestUser({ role, email });
  await createSession(String(user._id));
  return user;
}

/** Issue one invoice as an employee, and return to a superadmin session. */
async function issueAsEmployeeThenSignInAsAdmin(email = 'emp@example.com') {
  await confirmCalculationRule();
  await signIn('employee', email);

  const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
  const { id } = await readJson<{ id: string }>(created);
  await finaliseRoute(
    jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
    ctx({ id }),
  );

  await signIn('superadmin', `admin-${email}`);
  return id;
}

const del = (id: string) =>
  deleteRoute(jsonRequest(`/api/invoices/${id}`, {}, 'DELETE'), ctx({ id }));

// ---------------------------------------------------------------------------

describe('deleting an issued invoice', () => {
  it('removes it from the books but keeps the record, the number and the trail', async () => {
    const id = await issueAsEmployeeThenSignInAsAdmin();
    const before = await Invoice.findById(id).lean();
    const publicId = before!.pdfStorage!.publicId!;
    expect(cloud.assets.has(publicId)).toBe(true);

    const res = await del(id);
    expect(res.status).toBe(200);
    expect((await readJson<{ deleted: string }>(res)).deleted).toBe('invoice');

    // The record is still there, marked.
    const after = await Invoice.findById(id).lean();
    expect(after).not.toBeNull();
    expect(after!.deletedAt).toBeInstanceOf(Date);
    expect(String(after!.deletedBy)).toBeTruthy();
    // Its figures are untouched: this is a financial record, not a draft.
    expect(after!.invoiceNumber).toBe(before!.invoiceNumber);
    expect(after!.totalAmountPence).toBe(before!.totalAmountPence);
    expect(after!.status).toBe('finalised');

    // The Cloudinary copy is gone; the database copy is kept, which is what
    // makes this recoverable.
    expect(cloud.assets.has(publicId)).toBe(false);
    expect(after!.pdfStorage).toBeNull();
    expect(after!.pdfFileId).not.toBeNull();

    // And it is recorded.
    const audit = await AuditLog.findOne({ action: 'invoice.delete' }).lean();
    expect(audit).toBeTruthy();
    expect((audit!.metadata as { invoiceNumber: number }).invoiceNumber).toBe(
      before!.invoiceNumber,
    );
  }, 240_000);

  it('disappears from the invoice history and from every dashboard figure', async () => {
    const id = await issueAsEmployeeThenSignInAsAdmin();

    const query = { status: 'all', payment: 'all', page: 1, pageSize: 50, mine: false } as const;
    const listedBefore = await listInvoices(query);
    const statsBefore = await dashboardStats();
    expect(listedBefore.rows.some((row) => row.id === id)).toBe(true);
    expect(statsBefore.totalInvoices).toBe(1);

    await del(id);

    const listedAfter = await listInvoices(query);
    const statsAfter = await dashboardStats();
    expect(listedAfter.rows.some((row) => row.id === id)).toBe(false);
    expect(listedAfter.total).toBe(listedBefore.total - 1);

    // The dashboard and the list agree, which is the point of scoping both.
    expect(statsAfter.totalInvoices).toBe(0);
    expect(statsAfter.totalRecords).toBe(0);
    expect(statsAfter.totalInvoicedPence).toBe(0);
    expect(statsAfter.monthly.reduce((sum, m) => sum + m.count, 0)).toBe(0);
  }, 240_000);

  it('never lets the number be reused', async () => {
    const id = await issueAsEmployeeThenSignInAsAdmin();
    const deleted = await Invoice.findById(id).lean();
    const deletedNumber = deleted!.invoiceNumber!;

    await del(id);

    // Issue another one. It must not take the deleted invoice's number.
    await confirmCalculationRule();
    await signIn('employee', 'emp2@example.com');
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: nextId } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${nextId}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id: nextId }),
    );

    const next = await Invoice.findById(nextId).lean();
    expect(next!.invoiceNumber).toBe(deletedNumber + 1);

    // The counter itself never went backwards.
    const counter = await InvoiceCounter.findOne({
      counterName: INVOICE_NUMBER_COUNTER,
    }).lean();
    expect(counter!.currentValue).toBe(deletedNumber + 1);
  }, 300_000);

  it('can be restored, document and all', async () => {
    const id = await issueAsEmployeeThenSignInAsAdmin();
    const before = await Invoice.findById(id).lean();
    await del(id);

    const res = await restoreRoute(jsonRequest(`/api/invoices/${id}/restore`), ctx({ id }));
    expect(res.status).toBe(200);

    const restored = await Invoice.findById(id).lean();
    expect(restored!.deletedAt).toBeNull();
    expect(restored!.deletedBy).toBeNull();
    expect(restored!.invoiceNumber).toBe(before!.invoiceNumber);

    // It is back in the history, and its PDF still downloads from the database
    // copy even though the Cloudinary asset was removed.
    const listed = await listInvoices({
      status: 'all', payment: 'all', page: 1, pageSize: 50, mine: false,
    });
    expect(listed.rows.some((row) => row.id === id)).toBe(true);

    const download = await downloadRoute(getRequest(`/api/invoices/${id}/download`), ctx({ id }));
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');

    expect(await AuditLog.findOne({ action: 'invoice.restore' }).lean()).toBeTruthy();
  }, 240_000);

  it('refuses a second deletion rather than overwriting the first', async () => {
    const id = await issueAsEmployeeThenSignInAsAdmin();
    await del(id);

    const again = await del(id);
    expect(again.status).toBe(409);
    expect((await readJson<{ error: string }>(again)).error).toMatch(/already been deleted/i);
  }, 240_000);
});

// ---------------------------------------------------------------------------

describe('when storage will not release the PDF', () => {
  it('leaves the invoice exactly as it was, and allows a retry', async () => {
    const id = await issueAsEmployeeThenSignInAsAdmin();
    const before = await Invoice.findById(id).lean();
    const publicId = before!.pdfStorage!.publicId!;

    cloud.state.failDestroy = true;
    const refused = await del(id);
    expect(refused.status).toBe(503);

    // Not half deleted: the record is intact and still in the history.
    const during = await Invoice.findById(id).lean();
    expect(during!.deletedAt).toBeNull();
    expect(during!.pdfStorage!.publicId).toBe(publicId);
    const listed = await listInvoices({
      status: 'all', payment: 'all', page: 1, pageSize: 50, mine: false,
    });
    expect(listed.rows.some((row) => row.id === id)).toBe(true);

    // The failure is recorded rather than swallowed.
    expect(await AuditLog.findOne({ action: 'invoice.pdf-cleanup-failed' }).lean()).toBeTruthy();
    expect(await AuditLog.findOne({ action: 'invoice.delete' }).lean()).toBeNull();

    // And once storage recovers, the same action works.
    cloud.state.failDestroy = false;
    const retried = await del(id);
    expect(retried.status).toBe(200);
    expect((await Invoice.findById(id).lean())!.deletedAt).toBeInstanceOf(Date);
    expect(cloud.assets.has(publicId)).toBe(false);
  }, 300_000);
});

// ---------------------------------------------------------------------------

describe('permissions', () => {
  it('lets an employee delete their own draft but not an issued invoice', async () => {
    await confirmCalculationRule();
    await signIn('employee', 'emp@example.com');

    // Their own draft: allowed, and removed outright.
    const draft = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftId } = await readJson<{ id: string }>(draft);
    const draftRes = await del(draftId);
    expect(draftRes.status).toBe(200);
    expect((await readJson<{ deleted: string }>(draftRes)).deleted).toBe('draft');
    expect(await Invoice.findById(draftId)).toBeNull();

    // An issued invoice: refused.
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );

    const refused = await del(id);
    expect(refused.status).toBe(403);
    expect((await Invoice.findById(id).lean())!.deletedAt).toBeNull();
  }, 300_000);

  it('refuses another employee\'s draft', async () => {
    await confirmCalculationRule();
    await signIn('employee', 'owner@example.com');
    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    await signIn('employee', 'other@example.com');
    const res = await del(id);
    expect(res.status).toBe(403);
    expect(await Invoice.findById(id)).not.toBeNull();
  }, 180_000);

  it('refuses an anonymous deletion', async () => {
    const id = await issueAsEmployeeThenSignInAsAdmin();
    const { resetRequestContext } = await import('./stubs/next-headers');
    resetRequestContext();

    const res = await del(id);
    expect(res.status).toBe(401);
    expect((await Invoice.findById(id).lean())!.deletedAt).toBeNull();
  }, 240_000);

  it('only lets a superadmin restore', async () => {
    const id = await issueAsEmployeeThenSignInAsAdmin();
    await del(id);

    await signIn('employee', 'nosy@example.com');
    const res = await restoreRoute(jsonRequest(`/api/invoices/${id}/restore`), ctx({ id }));
    expect(res.status).toBe(403);
    expect((await Invoice.findById(id).lean())!.deletedAt).toBeInstanceOf(Date);
  }, 240_000);
});

// ---------------------------------------------------------------------------

describe('deletion is never collateral', () => {
  it('leaves every other invoice, draft and stored PDF untouched', async () => {
    await confirmCalculationRule();
    await signIn('employee', 'emp@example.com');

    // Two issued invoices and one draft.
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
      const { id } = await readJson<{ id: string }>(created);
      await finaliseRoute(
        jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
        ctx({ id }),
      );
      ids.push(id);
    }
    const draft = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: draftId } = await readJson<{ id: string }>(draft);

    expect(cloud.assets.size).toBe(2);
    const survivor = await Invoice.findById(ids[1]).lean();
    const survivorPublicId = survivor!.pdfStorage!.publicId!;

    await signIn('superadmin', 'admin@example.com');
    await del(ids[0]);

    // Exactly one asset removed, and it was the right one.
    expect(cloud.calls.destroys).toHaveLength(1);
    expect(cloud.assets.has(survivorPublicId)).toBe(true);
    expect(cloud.assets.size).toBe(1);

    // The other invoice and the draft are untouched and still listed.
    const other = await Invoice.findById(ids[1]).lean();
    expect(other!.deletedAt).toBeNull();
    expect(await Invoice.findById(draftId)).not.toBeNull();

    const listed = await listInvoices({
      status: 'all', payment: 'all', page: 1, pageSize: 50, mine: false,
    });
    expect(listed.rows.some((row) => row.id === ids[0])).toBe(false);
    expect(listed.rows.some((row) => row.id === ids[1])).toBe(true);
    expect(listed.rows.some((row) => row.id === draftId)).toBe(true);
  }, 300_000);

  it('still serves a deleted invoice to a direct request, so nothing is lost', async () => {
    // A deleted invoice leaves the lists, not the database. An administrator
    // following an old link still sees it, marked as deleted, with its figures
    // and its document -- otherwise "recoverable" would not mean much.
    const id = await issueAsEmployeeThenSignInAsAdmin();
    await del(id);

    const res = await getInvoice(getRequest(`/api/invoices/${id}`), ctx({ id }));
    expect(res.status).toBe(200);

    const download = await downloadRoute(getRequest(`/api/invoices/${id}/download`), ctx({ id }));
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
  }, 240_000);
});

// ---------------------------------------------------------------------------

describe('the row capability sent to the browser', () => {
  it('offers delete on an issued invoice only to a superadmin', async () => {
    const id = await issueAsEmployeeThenSignInAsAdmin();

    const asAdmin = await listInvoices(
      { status: 'all', payment: 'all', page: 1, pageSize: 50, mine: false },
      undefined,
      { id: 'x', role: 'superadmin' },
    );
    expect(asAdmin.rows.find((row) => row.id === id)!.canDelete).toBe(true);

    const asEmployee = await listInvoices(
      { status: 'all', payment: 'all', page: 1, pageSize: 50, mine: false },
      undefined,
      { id: 'x', role: 'employee' },
    );
    expect(asEmployee.rows.find((row) => row.id === id)!.canDelete).toBe(false);

    // And with no viewer at all, nothing is deletable: a missing session must
    // never read as permission.
    const anonymous = await listInvoices({
      status: 'all', payment: 'all', page: 1, pageSize: 50, mine: false,
    });
    expect(anonymous.rows.every((row) => row.canDelete === false)).toBe(true);
  }, 240_000);
});
