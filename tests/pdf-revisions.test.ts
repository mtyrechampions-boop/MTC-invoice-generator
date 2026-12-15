import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import mongoose from 'mongoose';

const cloud = vi.hoisted(() => ({
  assets: new Map<string, Buffer>(),
  failUpload: false,
  failDestroy: false,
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
            if (cloud.failUpload) {
              callback(new Error('Simulated Cloudinary upload failure'), null);
              return;
            }
            const publicId = String(options.public_id);
            if (options.overwrite === false && cloud.assets.has(publicId)) {
              callback(new Error('Public ID already exists'), null);
              return;
            }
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
        if (cloud.failDestroy) return Promise.resolve({ result: 'error' });
        const existed = cloud.assets.delete(publicId);
        return Promise.resolve({ result: existed ? 'ok' : 'not found' });
      },
    },
  };
  return { v2, default: { v2 } };
});

const { createSession } = await import('@/lib/auth');
const { connectToDatabase, disconnectFromDatabase } = await import('@/lib/db');
const { storePdf, deletePdf, loadPdf, PDF_BUCKET } = await import('@/lib/gridfs');
const {
  appendPdfRevision,
  backfillInvoicePdfRevisions,
  DuplicatePdfRevisionError,
} = await import('@/features/invoice/pdf-revisions');
const { detectGridFsOrphans } = await import('@/features/invoice/pdf-orphans');
const { Invoice } = await import('@/models/Invoice');
const { AuditLog } = await import('@/models/AuditLog');
const { POST: createInvoice } = await import('@/app/api/invoices/route');
const { POST: finaliseRoute } = await import('@/app/api/invoices/[id]/finalise/route');
const { POST: regeneratePdfRoute, GET: pdfGetRoute } = await import('@/app/api/invoices/[id]/pdf/route');
const { GET: downloadRoute } = await import('@/app/api/invoices/[id]/download/route');
const pdfModule = await import('@/lib/pdf');
const { closeBrowser } = pdfModule;
const {
  resetDatabase,
  createTestUser,
  confirmCalculationRule,
  jsonRequest,
  getRequest,
  ctx,
  readJson,
  draftPayload,
} = await import('./helpers');

async function gridFsDb() {
  const conn = await connectToDatabase();
  const db = conn.connection.db!;
  return {
    files: db.collection(`${PDF_BUCKET}.files`),
    chunks: db.collection(`${PDF_BUCKET}.chunks`),
  };
}

beforeEach(async () => {
  await resetDatabase();
  await confirmCalculationRule('gross-is-value-plus-line-vat', 2000);
  const { files, chunks } = await gridFsDb();
  await Promise.all([files.deleteMany({}), chunks.deleteMany({})]);
  cloud.assets.clear();
  cloud.failUpload = false;
  cloud.failDestroy = false;
  process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
  process.env.CLOUDINARY_API_KEY = 'test-key';
  process.env.CLOUDINARY_API_SECRET = 'test-secret';
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const match = /^https:\/\/cloudinary\.test\/(.+)\?sig=/.exec(url);
    if (!match) throw new Error(`unexpected fetch to ${url}`);
    const asset = cloud.assets.get(decodeURIComponent(match[1]!));
    if (!asset) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(asset), { status: 200 });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await closeBrowser();
  await disconnectFromDatabase();
});

describe('Phase 2: PDF Revision Tracking & Safe Backfill', () => {
  it('records revision 1 on finalisation and preserves all subsequent revisions on regeneration', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin@rev.test' });
    await createSession(String(admin._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);

    const finRes = await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    expect(finRes.status).toBe(200);

    const afterFin = await Invoice.findById(id).lean();
    expect(afterFin!.pdfRevisions).toHaveLength(1);
    expect(afterFin!.pdfRevisions[0]).toMatchObject({
      revision: 1,
      gridFsFileId: afterFin!.pdfFileId,
      cloudinaryPublicId: afterFin!.pdfStorage!.publicId,
      generatedBy: admin._id,
      invoiceId: afterFin!._id,
    });

    // Regenerate revision 2 and revision 3
    const regen2 = await regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(regen2.status).toBe(200);
    expect(await readJson<{ revision: number }>(regen2)).toMatchObject({ revision: 2 });

    const regen3 = await regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(regen3.status).toBe(200);
    expect(await readJson<{ revision: number }>(regen3)).toMatchObject({ revision: 3 });

    const afterRegen = await Invoice.findById(id).lean();
    expect(afterRegen!.pdfRevisions).toHaveLength(3);
    expect(afterRegen!.pdfRevisions.map((r) => r.revision)).toEqual([1, 2, 3]);
    // Current pointers reflect revision 3 while revisions 1 and 2 remain preserved in GridFS & Cloudinary
    expect(String(afterRegen!.pdfFileId)).toBe(String(afterRegen!.pdfRevisions[2]!.gridFsFileId));
    expect(afterRegen!.pdfStorage!.publicId).toBe(afterRegen!.pdfRevisions[2]!.cloudinaryPublicId);

    for (const rev of afterRegen!.pdfRevisions) {
      expect(cloud.assets.has(rev.cloudinaryPublicId!)).toBe(true);
      const bytes = await loadPdf(rev.gridFsFileId as never);
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    }

    // Current download & historical revision downloads both work cleanly
    const currentDl = await downloadRoute(getRequest(`/api/invoices/${id}/download`), ctx({ id }));
    expect(currentDl.status).toBe(200);
    expect(currentDl.headers.get('content-disposition')).toMatch(
      /MTC-Invoice-\d{2}-\d{2}-\d{2}-1021\.pdf/,
    );

    const rev1Dl = await downloadRoute(
      getRequest(`/api/invoices/${id}/download?revision=1`),
      ctx({ id }),
    );
    expect(rev1Dl.status).toBe(200);
    expect(rev1Dl.headers.get('content-disposition')).toMatch(
      /MTC-Invoice-\d{2}-\d{2}-\d{2}-1021-r1\.pdf/,
    );

    const missingRev = await pdfGetRoute(
      getRequest(`/api/invoices/${id}/pdf?revision=99`),
      ctx({ id }),
    );
    expect(missingRev.status).toBe(404);

    const badRev = await pdfGetRoute(
      getRequest(`/api/invoices/${id}/pdf?revision=abc`),
      ctx({ id }),
    );
    expect(badRev.status).toBe(422);

    // deletePdf protects tracked historical revisions as shared references
    const rev1Id = afterRegen!.pdfRevisions[0]!.gridFsFileId;
    const delResult = await deletePdf(rev1Id as never);
    expect(delResult).toEqual({
      status: 'skipped-shared-reference',
      referencingInvoiceId: id,
    });
  }, 60_000);

  it('prevents duplicate revision numbers and rolls back newly stored PDFs if upload or save fails', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin-dup@rev.test' });
    await createSession(String(admin._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );

    const inv = await Invoice.findById(id).lean();
    // Helper prevents duplicate revision numbers
    expect(() =>
      appendPdfRevision(inv!.pdfRevisions, {
        revision: 1,
        gridFsFileId: new mongoose.Types.ObjectId(),
        cloudinaryPublicId: null,
        generatedAt: new Date(),
        generatedBy: admin._id as never,
        invoiceId: inv!._id as never,
      }),
    ).toThrow(DuplicatePdfRevisionError);

    // Failed Cloudinary upload during regeneration falls back to GridFS cleanly and still tracks rev 2
    cloud.failUpload = true;
    const regenCloudDown = await regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(regenCloudDown.status).toBe(200);
    cloud.failUpload = false;

    const afterRev2 = await Invoice.findById(id).lean();
    expect(afterRev2!.pdfRevisions.map((r) => r.revision)).toEqual([1, 2]);
    expect(afterRev2!.pdfRevisions[1]!.cloudinaryPublicId).toBeNull();

    // Failed invoice.save() on revision 3 rolls back BOTH GridFS and Cloudinary so zero untracked files remain
    const { files } = await gridFsDb();
    const filesBefore = await files.countDocuments({});
    const assetsBefore = new Set(cloud.assets.keys());

    const saveSpy = vi
      .spyOn(Invoice, 'findOneAndUpdate')
      .mockRejectedValueOnce(new Error('Simulated DB save failure'));
    const failedRegen = await regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    saveSpy.mockRestore();
    expect(failedRegen.status).toBe(500);

    expect(await files.countDocuments({})).toBe(filesBefore);
    expect(new Set(cloud.assets.keys())).toEqual(assetsBefore);
    const afterFailure = await Invoice.findById(id).lean();
    expect(afterFailure!.pdfRevisions.map((r) => r.revision)).toEqual([1, 2]);
  }, 60_000);

  it('pre-seeds legacy un-tracked revisions on regeneration, runs idempotent metadata-verified backfill, and distinguishes tracked vs genuine orphans', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin-backfill@rev.test' });
    await createSession(String(admin._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );
    const inv = await Invoice.findById(id).lean();
    const rev1FileId = inv!.pdfFileId!;

    // Simulate pre-phase-2 legacy state: rev 1 in GridFS + invoice, pdfRevisions cleared
    await Invoice.updateOne({ _id: id }, { $set: { pdfRevisions: [] } });

    // Regenerating a legacy invoice preserves rev 1 and creates rev 2 cleanly
    const regenRes = await regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(regenRes.status).toBe(200);
    const afterRegen = await Invoice.findById(id).lean();
    expect(afterRegen!.pdfRevisions.map((r) => r.revision)).toEqual([1, 2]);
    expect(String(afterRegen!.pdfRevisions[0]!.gridFsFileId)).toBe(String(rev1FileId));

    // Create a second legacy invoice with untracked GridFS rev 1 & rev 2 (current pointer = rev 2)
    const created2 = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id: id2 } = await readJson<{ id: string }>(created2);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id2}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id: id2 }),
    );
    await regeneratePdfRoute(jsonRequest(`/api/invoices/${id2}/pdf`), ctx({ id: id2 }));
    const inv2Before = await Invoice.findById(id2).lean();
    const inv2Rev1Id = inv2Before!.pdfRevisions[0]!.gridFsFileId;
    const inv2Rev2Id = inv2Before!.pdfRevisions[1]!.gridFsFileId;
    await Invoice.updateOne({ _id: id2 }, { $set: { pdfRevisions: [] } });

    // Create a mismatched file claiming id2 but wrong invoiceNumber + a genuine orphan with deleted invoiceId
    const wrongNumFileId = await storePdf('MTC-WrongNum.pdf', Buffer.from('%PDF-1.4\nWrong'), {
      invoiceNumber: 9999,
      invoiceId: id2,
      generatedBy: String(admin._id),
      generatedAt: new Date().toISOString(),
      calculationRuleId: 'gross-is-value-plus-line-vat',
      calculationVersion: 1,
      revision: 3,
    });
    const genuineOrphanId = await storePdf('MTC-Orphan.pdf', Buffer.from('%PDF-1.4\nOrphan'), {
      invoiceNumber: 8888,
      invoiceId: new mongoose.Types.ObjectId().toHexString(),
      generatedBy: String(admin._id),
      generatedAt: new Date().toISOString(),
      calculationRuleId: 'gross-is-value-plus-line-vat',
      calculationVersion: 1,
      revision: 1,
    });

    // Dry run reports planned changes without mutating database
    const dryRun = await backfillInvoicePdfRevisions({ dryRun: true });
    expect(dryRun.invoicesUpdated).toBe(1);
    expect(dryRun.revisionsAdded).toBe(2);
    expect(dryRun.conflicts.length).toBeGreaterThanOrEqual(1);
    expect((await Invoice.findById(id2).lean())!.pdfRevisions).toHaveLength(0);

    // Apply backfill -> populates rev 1 & rev 2 on id2 without overwriting id1 or adding wrongNumFileId
    const applied = await backfillInvoicePdfRevisions({ dryRun: false });
    expect(applied.invoicesUpdated).toBe(1);
    expect(applied.revisionsAdded).toBe(2);
    const inv2After = await Invoice.findById(id2).lean();
    expect(inv2After!.pdfRevisions.map((r) => r.revision)).toEqual([1, 2]);
    expect(String(inv2After!.pdfRevisions[0]!.gridFsFileId)).toBe(String(inv2Rev1Id));
    expect(String(inv2After!.pdfRevisions[1]!.gridFsFileId)).toBe(String(inv2Rev2Id));
    expect(inv2After!.pdfRevisions.some((r) => String(r.gridFsFileId) === String(wrongNumFileId))).toBe(
      false,
    );

    // Re-running backfill is completely idempotent (0 updates)
    const rerun = await backfillInvoicePdfRevisions({ dryRun: false });
    expect(rerun.invoicesUpdated).toBe(0);
    expect(rerun.revisionsAdded).toBe(0);

    // Read-only orphan detector distinguishes active files, tracked historical revisions, legacy untracked files, and genuine orphans
    const orphanReport = await detectGridFsOrphans();
    expect(orphanReport.activeFiles.map((f) => f.fileId)).toContain(String(inv2Rev2Id));
    expect(orphanReport.trackedHistoricalFiles.map((f) => f.fileId)).toContain(String(inv2Rev1Id));
    expect(orphanReport.legacyUntrackedInvoiceFiles.map((f) => f.fileId)).toContain(
      String(wrongNumFileId),
    );
    expect(orphanReport.genuineOrphanedFiles.map((f) => f.fileId)).toEqual([
      String(genuineOrphanId),
    ]);
    expect(orphanReport.brokenInvoiceRefs).toHaveLength(0);
    expect(await AuditLog.countDocuments({ action: 'invoice.pdf-regenerate' })).toBeGreaterThanOrEqual(2);
  }, 90_000);

  it('prevents concurrent PDF regenerations from overwriting each other, rolls back loser assets, and allows subsequent retry', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin-race@rev.test' });
    await createSession(String(admin._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );

    const initial = await Invoice.findById(id).lean();
    const rev1FileId = initial!.pdfFileId!;
    const rev1PublicId = initial!.pdfStorage!.publicId!;

    // Barrier forces both concurrent requests to read identical initial invoice state
    // (__v and rev 1) before either uploads or writes to MongoDB.
    let entered = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const origGenerate = pdfModule.generateInvoicePdf;
    const genSpy = vi.spyOn(pdfModule, 'generateInvoicePdf').mockImplementation(async (model) => {
      entered += 1;
      if (entered === 2) release();
      await gate;
      return origGenerate(model);
    });

    const [res1, res2] = await Promise.all([
      regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id })),
      regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id })),
    ]);
    genSpy.mockRestore();

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const loserRes = res1.status === 409 ? res1 : res2;
    const loserBody = await readJson<{ error: string }>(loserRes);
    expect(loserBody.error).toContain('Another PDF regeneration completed before this request');

    // Only revision 1 and winning revision 2 exist in pdfRevisions and in GridFS
    const afterRace = await Invoice.findById(id).lean();
    expect(afterRace!.pdfRevisions.map((r) => r.revision)).toEqual([1, 2]);
    expect(String(afterRace!.pdfRevisions[0]!.gridFsFileId)).toBe(String(rev1FileId));
    expect(String(afterRace!.pdfFileId)).toBe(String(afterRace!.pdfRevisions[1]!.gridFsFileId));
    expect(String(afterRace!.pdfFileId)).not.toBe(String(rev1FileId));

    const { files } = await gridFsDb();
    expect(await files.countDocuments({})).toBe(2);
    expect(cloud.assets.has(rev1PublicId)).toBe(true);
    const winningPublicId = afterRace!.pdfRevisions[1]!.cloudinaryPublicId;
    if (winningPublicId) {
      expect(cloud.assets.has(winningPublicId)).toBe(true);
    }

    // Winner PDF and historical rev 1 PDF are both intact and downloadable
    const dlCurrent = await downloadRoute(getRequest(`/api/invoices/${id}/download`), ctx({ id }));
    expect(dlCurrent.status).toBe(200);
    const dlRev1 = await downloadRoute(
      getRequest(`/api/invoices/${id}/download?revision=1`),
      ctx({ id }),
    );
    expect(dlRev1.status).toBe(200);

    // Reloading & retrying cleanly produces revision 3
    const retryRes = await regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    expect(retryRes.status).toBe(200);
    expect(await readJson<{ revision: number }>(retryRes)).toMatchObject({ revision: 3 });

    const afterRetry = await Invoice.findById(id).lean();
    expect(afterRetry!.pdfRevisions.map((r) => r.revision)).toEqual([1, 2, 3]);
    expect(await files.countDocuments({})).toBe(3);
  }, 60_000);

  it('logs cleanup failure without hiding HTTP 409 conflict when loser rollback fails', async () => {
    const admin = await createTestUser({ role: 'superadmin', email: 'admin-race2@rev.test' });
    await createSession(String(admin._id));

    const created = await createInvoice(jsonRequest('/api/invoices', draftPayload()));
    const { id } = await readJson<{ id: string }>(created);
    await finaliseRoute(
      jsonRequest(`/api/invoices/${id}/finalise`, { ...draftPayload(), confirmed: true }),
      ctx({ id }),
    );

    // Simulate another request winning right before findOneAndUpdate commits
    const conflictSpy = vi.spyOn(Invoice, 'findOneAndUpdate').mockResolvedValueOnce(null as never);
    cloud.failDestroy = true;

    const res = await regeneratePdfRoute(jsonRequest(`/api/invoices/${id}/pdf`), ctx({ id }));
    conflictSpy.mockRestore();

    expect(res.status).toBe(409);
    const body = await readJson<{ error: string }>(res);
    expect(body.error).toContain('Another PDF regeneration completed before this request');
    expect(await AuditLog.countDocuments({ invoiceId: id, action: 'invoice.pdf-cleanup-failed' })).toBe(1);
  }, 60_000);
});
